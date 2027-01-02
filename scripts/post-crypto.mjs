import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { argon2id } from "hash-wasm";

const ENCRYPTED_BLOCK_MARKER = "IMKEN_ENCRYPTED_V1";
const ARGON2_DEFAULT_PARAMS = {
	memorySize: 65536,
	iterations: 3,
	parallelism: 1,
	hashLength: 32,
};

const ENCRYPTED_BLOCK_RE =
	/<!--\s*IMKEN_ENCRYPTED_V1\s*\r?\n([\s\S]*?)-----BEGIN ENCRYPTED POST-----\s*\r?\n([\s\S]*?)\r?\n-----END ENCRYPTED POST-----\s*\r?\n-->/;

function wrapBase64(b64, lineLength = 76) {
	const cleaned = b64.replace(/\s+/g, "");
	const lines = [];
	for (let i = 0; i < cleaned.length; i += lineLength) {
		lines.push(cleaned.slice(i, i + lineLength));
	}
	return lines.join("\n");
}

function splitFrontmatterAndBody(source) {
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	if (!match) {
		return { frontmatterBlock: null, frontmatterYaml: "", body: source, eol };
	}
	return {
		frontmatterBlock: match[0],
		frontmatterYaml: match[1],
		body: source.slice(match[0].length),
		eol,
	};
}

function applyEncryptedFrontmatter(source, encrypted) {
	const { frontmatterBlock, frontmatterYaml, body, eol } =
		splitFrontmatterAndBody(source);
	if (!frontmatterBlock) {
		if (!encrypted) return source;
		return `---${eol}encrypted: true${eol}---${eol}${eol}${body}`;
	}

	const rawLines = frontmatterYaml.split(/\r?\n/);
	const outLines = [];
	let skippingDescriptionBlock = false;
	let sawEncrypted = false;

	for (const line of rawLines) {
		const trimmed = line.trim();
		if (skippingDescriptionBlock) {
			if (!trimmed || /^\s+/.test(line)) continue;
			skippingDescriptionBlock = false;
		}
		if (encrypted && /^description\s*:/i.test(trimmed)) {
			const valPart = trimmed.slice(trimmed.indexOf(":") + 1).trim();
			if (valPart === "|" || valPart === ">" || valPart === "|-" || valPart === ">-" || valPart === "") {
				skippingDescriptionBlock = true;
			}
			continue;
		}
		if (/^encrypted\s*:/i.test(trimmed)) {
			sawEncrypted = true;
			if (encrypted) outLines.push("encrypted: true");
			continue;
		}
		outLines.push(line);
	}

	if (encrypted && !sawEncrypted) {
		outLines.push("encrypted: true");
	}

	const normalizedBody = body.replace(/^\r?\n+/, "");
	return `---${eol}${outLines.join(eol)}${eol}---${eol}${eol}${normalizedBody}`;
}

export async function encryptMarkdownFileContent(fullMarkdown, password, postId) {
	const { body } = splitFrontmatterAndBody(fullMarkdown);
	const salt = crypto.randomBytes(16);
	const iv = crypto.randomBytes(12);
	const keyBytes = await argon2id({
		password,
		salt,
		parallelism: ARGON2_DEFAULT_PARAMS.parallelism,
		iterations: ARGON2_DEFAULT_PARAMS.iterations,
		memorySize: ARGON2_DEFAULT_PARAMS.memorySize,
		hashLength: ARGON2_DEFAULT_PARAMS.hashLength,
		outputType: "binary",
	});

	const aad = Buffer.from(`imkenblog:e2ee:v1:${postId}`, "utf8");
	const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(keyBytes), iv);
	cipher.setAAD(aad);
	const payload = JSON.stringify({ v: 1, markdown: body.trimStart() });
	const ct = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
	const tag = cipher.getAuthTag();
	const combinedB64 = Buffer.concat([ct, tag]).toString("base64");

	const block = [
		`<!-- ${ENCRYPTED_BLOCK_MARKER}`,
		`kdf=argon2id;m=${ARGON2_DEFAULT_PARAMS.memorySize};t=${ARGON2_DEFAULT_PARAMS.iterations};p=${ARGON2_DEFAULT_PARAMS.parallelism}`,
		"cipher=aes-256-gcm",
		`postId=${postId}`,
		`salt=${salt.toString("base64")}`,
		`iv=${iv.toString("base64")}`,
		"-----BEGIN ENCRYPTED POST-----",
		wrapBase64(combinedB64, 76),
		"-----END ENCRYPTED POST-----",
		"-->",
	].join("\n");

	const updated = applyEncryptedFrontmatter(fullMarkdown, true);
	const { frontmatterBlock, eol } = splitFrontmatterAndBody(updated);
	if (!frontmatterBlock) return `${block}${eol}`;
	return `${frontmatterBlock.trimEnd()}${eol}${eol}${block}${eol}`;
}

export async function decryptMarkdownFileContent(encryptedMarkdown, password, expectedPostId) {
	const { frontmatterBlock, body, eol } = splitFrontmatterAndBody(encryptedMarkdown);
	const match = body.match(ENCRYPTED_BLOCK_RE);
	if (!match) throw new Error("未检测到有效的 IMKEN_ENCRYPTED_V1 加密块");

	const headers = {};
	for (const line of match[1].split(/\r?\n/)) {
		const trimmed = line.trim();
		const eq = trimmed.indexOf("=");
		if (eq !== -1) headers[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
	}

	const kdfParts = (headers.kdf || "").split(";");
	if (kdfParts[0] !== "argon2id") throw new Error("不支持的 KDF 算法");
	let memorySize = ARGON2_DEFAULT_PARAMS.memorySize;
	let iterations = ARGON2_DEFAULT_PARAMS.iterations;
	let parallelism = ARGON2_DEFAULT_PARAMS.parallelism;
	for (const part of kdfParts.slice(1)) {
		const [k, v] = part.split("=");
		const n = Number(v);
		if (!Number.isFinite(n) || n <= 0) continue;
		if (k === "m") memorySize = Math.floor(n);
		else if (k === "t") iterations = Math.floor(n);
		else if (k === "p") parallelism = Math.floor(n);
	}

	const postId = expectedPostId || headers.postId;
	if (expectedPostId && headers.postId !== expectedPostId) {
		throw new Error(`密文 postId (${headers.postId}) 与目标 (${expectedPostId}) 不匹配`);
	}

	const salt = Buffer.from(headers.salt, "base64");
	const iv = Buffer.from(headers.iv, "base64");
	const combined = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
	if (combined.length <= 16) throw new Error("密文长度无效");

	const ct = combined.subarray(0, combined.length - 16);
	const tag = combined.subarray(combined.length - 16);

	const keyBytes = await argon2id({
		password,
		salt,
		parallelism,
		iterations,
		memorySize,
		hashLength: 32,
		outputType: "binary",
	});

	const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(keyBytes), iv);
	decipher.setAAD(Buffer.from(`imkenblog:e2ee:v1:${postId}`, "utf8"));
	decipher.setAuthTag(tag);

	let plainJson;
	try {
		plainJson = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
	} catch {
		throw new Error("密码错误或密文校验失败");
	}

	const parsed = JSON.parse(plainJson);
	if (parsed.v !== 1 || typeof parsed.markdown !== "string") {
		throw new Error("不支持的密文载荷版本");
	}

	const cleanFrontmatter = applyEncryptedFrontmatter(
		`${frontmatterBlock ?? ""}${eol}`,
		false,
	);
	const { frontmatterBlock: restoredFm } = splitFrontmatterAndBody(cleanFrontmatter);
	if (!restoredFm) return parsed.markdown;
	return `${restoredFm.trimEnd()}${eol}${eol}${parsed.markdown.replace(/^\r?\n+/, "")}`;
}

async function promptPassword(promptText) {
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		return (await rl.question(promptText)).trim();
	} finally {
		rl.close();
	}
}

const isMain =
	process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isMain) {
	const args = process.argv.slice(2);
	const mode = args[0];
	const fileArg = args[1];
	const pwdIdx = args.indexOf("--password");
	let password = pwdIdx !== -1 ? args[pwdIdx + 1] : "";

	if ((mode !== "encrypt" && mode !== "decrypt") || !fileArg) {
		console.error(
			"Usage:\n  pnpm post:encrypt <path/to/post.md> [--password <pwd>]\n  pnpm post:decrypt <path/to/post.md> [--password <pwd>]",
		);
		process.exit(1);
	}

	const absPath = path.resolve(process.cwd(), fileArg);
	if (!fs.existsSync(absPath)) {
		console.error(`File not found: ${absPath}`);
		process.exit(1);
	}

	const postId = path.basename(absPath).replace(/\.(md|mdx)$/i, "");
	if (!password) {
		password = await promptPassword(
			mode === "encrypt" ? `请输入 ${postId} 的加密密码: ` : `请输入 ${postId} 的解密密码: `,
		);
	}
	if (!password) {
		console.error("密码不能为空");
		process.exit(1);
	}

	const raw = fs.readFileSync(absPath, "utf8");
	if (mode === "encrypt") {
		if (ENCRYPTED_BLOCK_RE.test(raw)) {
			console.error("该文件已包含加密块，如需改密请先 decrypt 再 encrypt。");
			process.exit(1);
		}
		const out = await encryptMarkdownFileContent(raw, password, postId);
		fs.writeFileSync(absPath, out, "utf8");
		console.log(`已加密 ${fileArg} (postId=${postId}, Argon2id + AES-256-GCM, 76字符分行 Base64)`);
	} else {
		const out = await decryptMarkdownFileContent(raw, password, postId);
		fs.writeFileSync(absPath, out, "utf8");
		console.log(`已解密 ${fileArg} (postId=${postId})`);
	}
}
