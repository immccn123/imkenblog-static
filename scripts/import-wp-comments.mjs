import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadLocalEnvFiles } from "./r2-client.mjs";

loadLocalEnvFiles();

const SQL_PATH = path.resolve(process.cwd(), ".old/u933163999_ILkho.sql");
const OUT_SEED_SQL = path.resolve(process.cwd(), ".old/wp-comments-seed.sql");
const OUT_BACKFILL_SQL = path.resolve(process.cwd(), ".old/wp-notify-backfill.sql");

if (!fs.existsSync(SQL_PATH)) {
	console.error(`WP SQL dump not found: ${SQL_PATH}`);
	process.exit(1);
}

const avatarSalt = process.env.AVATAR_HASH_SALT?.trim();
const ipSalt = process.env.IP_HASH_SALT?.trim();
const emailHashSalt =
	process.env.EMAIL_HASH_SALT?.trim() ||
	avatarSalt ||
	process.env.SESSION_SECRET?.trim();
const emailEncKey =
	process.env.EMAIL_ENCRYPTION_KEY?.trim() || process.env.SESSION_SECRET?.trim();

if (!avatarSalt || !ipSalt) {
	console.error("Missing AVATAR_HASH_SALT or IP_HASH_SALT in .dev.vars / env.");
	process.exit(1);
}
if (!emailHashSalt || !emailEncKey) {
	console.error(
		"Missing EMAIL_ENCRYPTION_KEY (or SESSION_SECRET) in .dev.vars / env."
	);
	process.exit(1);
}

const sql = fs.readFileSync(SQL_PATH, "utf8");
const encoder = new TextEncoder();

function parseTable(tableName) {
	const rows = [];
	const createRe = new RegExp(
		`CREATE TABLE \`${tableName}\` \\(([\\s\\S]*?)\\) ENGINE=`,
		"m"
	);
	const cm = sql.match(createRe);
	const cols = [];
	if (cm) {
		for (const line of cm[1].split("\n")) {
			const m = line.match(/^\s*`([^`]+)`/);
			if (m) cols.push(m[1]);
		}
	}
	const insertPrefix = `INSERT INTO \`${tableName}\``;
	let pos = 0;
	while (true) {
		const idx = sql.indexOf(insertPrefix, pos);
		if (idx === -1) break;
		const valuesIdx = sql.indexOf("VALUES", idx);
		if (valuesIdx === -1) break;
		let i = valuesIdx + 6;
		const len = sql.length;
		while (i < len) {
			while (i < len && " \n\r\t,".includes(sql[i])) i++;
			if (sql[i] === ";" || sql[i] !== "(") {
				pos = i + 1;
				break;
			}
			i++;
			const row = [];
			while (i < len) {
				while (i < len && (sql[i] === " " || sql[i] === "\t")) i++;
				if (sql[i] === "'") {
					i++;
					let str = "";
					while (i < len) {
						if (sql[i] === "\\") {
							i++;
							const ch = sql[i++];
							str +=
								ch === "n"
									? "\n"
									: ch === "r"
										? "\r"
										: ch === "t"
											? "\t"
											: ch === "0"
												? "\0"
												: ch;
						} else if (sql[i] === "'") {
							if (sql[i + 1] === "'") {
								str += "'";
								i += 2;
							} else {
								i++;
								break;
							}
						} else {
							str += sql[i++];
						}
					}
					row.push(str);
				} else {
					let val = "";
					while (i < len && sql[i] !== "," && sql[i] !== ")") val += sql[i++];
					val = val.trim();
					row.push(
						val === "NULL"
							? null
							: val !== "" && !Number.isNaN(Number(val)) && !/^0\d/.test(val)
								? Number(val)
								: val
					);
				}
				while (i < len && (sql[i] === " " || sql[i] === "\t")) i++;
				if (sql[i] === ",") {
					i++;
					continue;
				}
				if (sql[i] === ")") {
					i++;
					break;
				}
			}
			const obj = {};
			for (let k = 0; k < cols.length; k++) obj[cols[k]] = row[k];
			rows.push(obj);
		}
	}
	return rows;
}

function sqlStr(v) {
	return `'${String(v ?? "").replace(/'/g, "''")}'`;
}

function hmacHex(secret, value) {
	return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

function sha256Hex(value) {
	return crypto.createHash("sha256").update(value).digest("hex");
}

function toBase64Url(bytes) {
	return Buffer.from(bytes)
		.toString("base64")
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function maskEmail(rawEmail) {
	const normalized = rawEmail.trim().toLowerCase();
	const at = normalized.indexOf("@");
	if (at <= 0) return "***";
	const local = normalized.slice(0, at);
	const domain = normalized.slice(at + 1);
	const maskedLocal =
		local.length <= 2
			? `${local[0]}***`
			: `${local[0]}***${local[local.length - 1]}`;
	return `${maskedLocal}@${domain}`;
}

async function deriveAesKey(secret) {
	const keyMaterial = await globalThis.crypto.subtle.digest(
		"SHA-256",
		encoder.encode(`aes-gcm-v1:${secret}`)
	);
	return globalThis.crypto.subtle.importKey(
		"raw",
		keyMaterial,
		{ name: "AES-GCM" },
		false,
		["encrypt"]
	);
}

async function encryptEmail(aesKey, plaintext) {
	const iv = new Uint8Array(12);
	globalThis.crypto.getRandomValues(iv);
	const cipherBuf = await globalThis.crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		aesKey,
		encoder.encode(plaintext)
	);
	return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipherBuf))}`;
}

const comments = parseTable("wp_comments").filter(
	(c) =>
		String(c.comment_approved) === "1" &&
		(c.comment_type === "comment" || !c.comment_type)
);

// Source 1: wp_commentmeta enable_mailnotice
const commentMeta = parseTable("wp_commentmeta");
const mailnoticeEnabledIds = new Set();
for (const m of commentMeta) {
	if (
		m.meta_key === "enable_mailnotice" &&
		(String(m.meta_value) === "true" || String(m.meta_value) === "1")
	) {
		mailnoticeEnabledIds.add(Number(m.comment_id));
	}
}

// Source 2: Subscribe to Comments Reloaded (wp_postmeta _stcr@_<email> -> date|R/Y/C/RC/YC)
const postMeta = parseTable("wp_postmeta");
const stcrStatusByPostEmail = new Map();
for (const m of postMeta) {
	const key = String(m.meta_key || "");
	if (!key.startsWith("_stcr@_")) continue;
	const email = key.slice("_stcr@_".length).trim().toLowerCase();
	const parts = String(m.meta_value || "").split("|");
	const statusCode = (parts[1] || "").trim().toUpperCase();
	if (email && statusCode) {
		stcrStatusByPostEmail.set(`${Number(m.post_id)}::${email}`, statusCode);
	}
}

const aesKey = await deriveAesKey(emailEncKey);

const seedLines = [
	"-- Generated from WordPress wp_comments + wp_commentmeta + wp_postmeta (_stcr@)",
	"-- Fresh DB: npx wrangler d1 execute imkenblog-comments --remote --file=.old/wp-comments-seed.sql",
	"",
];

const backfillLines = [
	"-- Backfill WP commenter emails & notification subscriptions onto existing D1 comments",
	"-- Apply 0002 migration first, then run:",
	"-- npx wrangler d1 execute imkenblog-comments --remote --file=.old/wp-notify-backfill.sql",
	"",
];

const seenAvatars = new Set();
const verifiedEmailHashes = new Map(); // emailHash -> updatedAt
const validIds = new Set(comments.map((c) => Number(c.comment_ID)));

let countWithEmail = 0;
let countActive = 0;
let countPendingConfirm = 0;

for (const c of comments) {
	const id = Number(c.comment_ID);
	const postId = Number(c.comment_post_ID);
	const slug = `/archives/${postId}`;
	const parentId =
		c.comment_parent && validIds.has(Number(c.comment_parent))
			? Number(c.comment_parent)
			: null;
	const authorName = String(c.comment_author || "匿名访客").trim() || "匿名访客";
	let authorUrl = String(c.comment_author_url || "").trim();
	if (authorUrl && !/^https?:\/\//i.test(authorUrl)) authorUrl = "";
	const email = String(c.comment_author_email || "").trim().toLowerCase();
	const hasValidEmail = Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
	const createdAt = c.comment_date_gmt
		? Date.parse(`${c.comment_date_gmt.replace(" ", "T")}Z`)
		: Date.now();
	const isAdmin = Number(c.user_id) === 1 ? 1 : 0;

	let avatarToken = "";
	if (hasValidEmail) {
		avatarToken = hmacHex(avatarSalt, email).slice(0, 32);
		const gravatarHash = sha256Hex(email);
		if (!seenAvatars.has(avatarToken)) {
			seenAvatars.add(avatarToken);
			seedLines.push(
				`INSERT OR REPLACE INTO avatars (token, gravatar_hash, updated_at) VALUES (${sqlStr(avatarToken)}, ${sqlStr(gravatarHash)}, ${createdAt});`
			);
		}
	}

	const ipHash = c.comment_author_IP
		? hmacHex(ipSalt, String(c.comment_author_IP)).slice(0, 32)
		: "";

	let notifyStatus = "none";
	let notifyEmailEnc = "";
	let notifyEmailHash = "";
	let notifyEmailMasked = "";
	let confirmSentAt = null;

	if (hasValidEmail) {
		countWithEmail++;
		notifyEmailEnc = await encryptEmail(aesKey, email);
		notifyEmailHash = hmacHex(emailHashSalt, `email-notify-v1:${email}`);
		notifyEmailMasked = maskEmail(email);

		if (!isAdmin) {
			const stcrCode = stcrStatusByPostEmail.get(`${postId}::${email}`) || "";
			const isActiveFromMeta = mailnoticeEnabledIds.has(id);
			const isActiveFromStcr = stcrCode === "R" || stcrCode === "Y";
			const isPendingFromStcr =
				stcrCode === "C" || stcrCode === "RC" || stcrCode === "YC";

			if (isActiveFromMeta || isActiveFromStcr) {
				notifyStatus = "active";
				confirmSentAt = createdAt;
				countActive++;
				const prevTs = verifiedEmailHashes.get(notifyEmailHash) || 0;
				if (createdAt > prevTs) {
					verifiedEmailHashes.set(notifyEmailHash, createdAt);
				}
			} else if (isPendingFromStcr) {
				notifyStatus = "pending_confirm";
				countPendingConfirm++;
			}
		}
	}

	seedLines.push(
		`INSERT OR IGNORE INTO comments (id, slug, parent_id, author_name, author_url, avatar_token, content, status, is_admin, ip_hash, user_agent, created_at, notify_status, notify_email_enc, notify_email_hash, notify_email_masked, confirm_sent_at) VALUES (${id}, ${sqlStr(slug)}, ${parentId === null ? "NULL" : parentId}, ${sqlStr(authorName)}, ${sqlStr(authorUrl)}, ${sqlStr(avatarToken)}, ${sqlStr(String(c.comment_content || "").trim())}, 'approved', ${isAdmin}, ${sqlStr(ipHash)}, ${sqlStr(c.comment_agent || "")}, ${createdAt}, ${sqlStr(notifyStatus)}, ${sqlStr(notifyEmailEnc)}, ${sqlStr(notifyEmailHash)}, ${sqlStr(notifyEmailMasked)}, ${confirmSentAt === null ? "NULL" : confirmSentAt});`
	);

	if (hasValidEmail) {
		backfillLines.push(
			`UPDATE comments SET notify_status = ${sqlStr(notifyStatus)}, notify_email_enc = ${sqlStr(notifyEmailEnc)}, notify_email_hash = ${sqlStr(notifyEmailHash)}, notify_email_masked = ${sqlStr(notifyEmailMasked)}, confirm_sent_at = ${confirmSentAt === null ? "NULL" : confirmSentAt} WHERE id = ${id} AND slug = ${sqlStr(slug)} AND notify_status = 'none' AND notify_email_enc = '';`
		);
	}
}

for (const [emailHash, updatedAt] of verifiedEmailHashes.entries()) {
	const prefSql = `INSERT OR IGNORE INTO email_preferences (email_hash, status, updated_at) VALUES (${sqlStr(emailHash)}, 'verified', ${updatedAt});`;
	seedLines.push(prefSql);
	backfillLines.push(prefSql);
}

fs.writeFileSync(OUT_SEED_SQL, seedLines.join("\n") + "\n", "utf8");
fs.writeFileSync(OUT_BACKFILL_SQL, backfillLines.join("\n") + "\n", "utf8");

console.log(
	`Generated ${OUT_SEED_SQL} and ${OUT_BACKFILL_SQL}:\n` +
		`  - ${comments.length} approved WP comment(s)\n` +
		`  - ${countWithEmail} encrypted email(s) stored\n` +
		`  - ${countActive} active subscription(s), ${countPendingConfirm} pending_confirm\n` +
		`  - ${verifiedEmailHashes.size} verified email_preferences record(s)\n` +
		`  - ${seenAvatars.size} salted avatar mapping(s)`
);
