import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadLocalEnvFiles } from "./r2-client.mjs";

loadLocalEnvFiles();

const SQL_PATH = path.resolve(process.cwd(), ".old/u933163999_ILkho.sql");
const OUT_SQL = path.resolve(process.cwd(), ".old/wp-comments-seed.sql");

if (!fs.existsSync(SQL_PATH)) {
	console.error(`WP SQL dump not found: ${SQL_PATH}`);
	process.exit(1);
}

const avatarSalt = process.env.AVATAR_HASH_SALT;
const ipSalt = process.env.IP_HASH_SALT;
if (!avatarSalt || !ipSalt) {
	console.error("Missing AVATAR_HASH_SALT or IP_HASH_SALT in .dev.vars / env.");
	process.exit(1);
}

const sql = fs.readFileSync(SQL_PATH, "utf8");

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

const comments = parseTable("wp_comments").filter(
	(c) =>
		String(c.comment_approved) === "1" &&
		(c.comment_type === "comment" || !c.comment_type)
);

const lines = [
	"-- Generated from WordPress wp_comments",
	"-- Run: npx wrangler d1 execute imkenblog-comments --remote --file=.old/wp-comments-seed.sql",
	"",
];

const seenAvatars = new Set();
const validIds = new Set(comments.map((c) => Number(c.comment_ID)));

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
	const createdAt = c.comment_date_gmt
		? Date.parse(`${c.comment_date_gmt.replace(" ", "T")}Z`)
		: Date.now();
	const isAdmin = Number(c.user_id) === 1 ? 1 : 0;

	let avatarToken = "";
	if (email && email.includes("@")) {
		avatarToken = hmacHex(avatarSalt, email).slice(0, 32);
		const gravatarHash = sha256Hex(email);
		if (!seenAvatars.has(avatarToken)) {
			seenAvatars.add(avatarToken);
			lines.push(
				`INSERT OR REPLACE INTO avatars (token, gravatar_hash, updated_at) VALUES (${sqlStr(avatarToken)}, ${sqlStr(gravatarHash)}, ${createdAt});`
			);
		}
	}

	const ipHash = c.comment_author_IP
		? hmacHex(ipSalt, String(c.comment_author_IP)).slice(0, 32)
		: "";

	lines.push(
		`INSERT OR IGNORE INTO comments (id, slug, parent_id, author_name, author_url, avatar_token, content, status, is_admin, ip_hash, user_agent, created_at) VALUES (${id}, ${sqlStr(slug)}, ${parentId === null ? "NULL" : parentId}, ${sqlStr(authorName)}, ${sqlStr(authorUrl)}, ${sqlStr(avatarToken)}, ${sqlStr(String(c.comment_content || "").trim())}, 'approved', ${isAdmin}, ${sqlStr(ipHash)}, ${sqlStr(c.comment_agent || "")}, ${createdAt});`
	);
}

fs.writeFileSync(OUT_SQL, lines.join("\n") + "\n", "utf8");
console.log(
	`Generated ${OUT_SQL} with ${comments.length} approved WP comment(s) and ${seenAvatars.size} salted avatar mapping(s).`
);
