import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { argon2id } from "hash-wasm";
import { loadLocalEnvFiles } from "./r2-client.mjs";

loadLocalEnvFiles();

const ENCRYPTED_BLOCK_MARKER = "IMKEN_ENCRYPTED";
const ARGON2_DEFAULT_PARAMS = {
	memorySize: 65536,
	iterations: 3,
	parallelism: 1,
	hashLength: 32,
};

const ENCRYPTED_BLOCK_RE =
	/<!--\s*IMKEN_ENCRYPTED\s*\r?\n([\s\S]*?)-----BEGIN ENCRYPTED POST-----\s*\r?\n([\s\S]*?)\r?\n-----END ENCRYPTED POST-----\s*\r?\n-->/;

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
			if (
				valPart === "|" ||
				valPart === ">" ||
				valPart === "|-" ||
				valPart === ">-" ||
				valPart === ""
			) {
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

function aesGcmEncryptNode(key, iv, aadStr, plaintextBuf) {
	const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(key), Buffer.from(iv));
	cipher.setAAD(Buffer.from(aadStr, "utf8"));
	const ct = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
	return Buffer.concat([ct, cipher.getAuthTag()]);
}

function aesGcmDecryptNode(key, iv, aadStr, combinedBuf) {
	const ct = combinedBuf.subarray(0, combinedBuf.length - 16);
	const tag = combinedBuf.subarray(combinedBuf.length - 16);
	const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key), Buffer.from(iv));
	decipher.setAAD(Buffer.from(aadStr, "utf8"));
	decipher.setAuthTag(tag);
	return Buffer.concat([decipher.update(ct), decipher.final()]);
}

function resolveDefaultPublicKey() {
	if (process.env.PUBLIC_POST_BUILD_PUBLIC_KEY?.trim()) {
		return process.env.PUBLIC_POST_BUILD_PUBLIC_KEY.trim();
	}
	const constsPath = path.resolve(process.cwd(), "src/consts.ts");
	if (fs.existsSync(constsPath)) {
		const m = fs
			.readFileSync(constsPath, "utf8")
			.match(/POST_BUILD_PUBLIC_KEY\s*=\s*['"]([^'"]+)['"]/);
		if (m) return m[1].trim();
	}
	return "";
}

export async function encryptMarkdownFileContent(
	fullMarkdown,
	password,
	postId,
	buildPublicKeyB64 = resolveDefaultPublicKey(),
) {
	if (!buildPublicKeyB64) {
		throw new Error("未找到构建公钥（POST_BUILD_PUBLIC_KEY）");
	}
	const buildPub = Buffer.from(buildPublicKeyB64, "base64");
	if (buildPub.length !== 32) throw new Error("构建公钥格式无效");

	const { body } = splitFrontmatterAndBody(fullMarkdown);
	const dek = crypto.randomBytes(32);

	// Envelope A: X25519 ECIES for build server
	const ephPriv = crypto.randomBytes(32);
	const ephPub = Buffer.from(x25519.getPublicKey(ephPriv));
	const shared = x25519.getSharedSecret(ephPriv, buildPub);
	const buildWrapKey = hkdf(
		sha256,
		shared,
		ephPub,
		Buffer.from(`imkenblog:build-wrap:${postId}`, "utf8"),
		32,
	);
	const buildIv = crypto.randomBytes(12);
	const buildKey = aesGcmEncryptNode(
		buildWrapKey,
		buildIv,
		`imkenblog:build-wrap:${postId}`,
		dek,
	);

	// Envelope B: Argon2id(password) for /editor & CLI
	const authorSalt = crypto.randomBytes(16);
	const authorIv = crypto.randomBytes(12);
	const authorWrapKey = await argon2id({
		password,
		salt: authorSalt,
		parallelism: ARGON2_DEFAULT_PARAMS.parallelism,
		iterations: ARGON2_DEFAULT_PARAMS.iterations,
		memorySize: ARGON2_DEFAULT_PARAMS.memorySize,
		hashLength: ARGON2_DEFAULT_PARAMS.hashLength,
		outputType: "binary",
	});
	const authorKey = aesGcmEncryptNode(
		authorWrapKey,
		authorIv,
		`imkenblog:author-wrap:${postId}`,
		dek,
	);

	// Payload encrypted under DEK
	const payloadIv = crypto.randomBytes(12);
	const payloadJson = JSON.stringify({ password, markdown: body.trimStart() });
	const payloadCipher = aesGcmEncryptNode(
		dek,
		payloadIv,
		`imkenblog:source:${postId}`,
		Buffer.from(payloadJson, "utf8"),
	);

	const block = [
		`<!-- ${ENCRYPTED_BLOCK_MARKER}`,
		`kdf=argon2id;m=${ARGON2_DEFAULT_PARAMS.memorySize};t=${ARGON2_DEFAULT_PARAMS.iterations};p=${ARGON2_DEFAULT_PARAMS.parallelism}`,
		"kem=x25519-hkdf-sha256",
		"cipher=aes-256-gcm",
		`postId=${postId}`,
		`buildEphPub=${ephPub.toString("base64")}`,
		`buildIv=${buildIv.toString("base64")}`,
		`buildKey=${buildKey.toString("base64")}`,
		`authorSalt=${authorSalt.toString("base64")}`,
		`authorIv=${authorIv.toString("base64")}`,
		`authorKey=${authorKey.toString("base64")}`,
		`payloadIv=${payloadIv.toString("base64")}`,
		"-----BEGIN ENCRYPTED POST-----",
		wrapBase64(payloadCipher.toString("base64"), 76),
		"-----END ENCRYPTED POST-----",
		"-->",
	].join("\n");

	const updated = applyEncryptedFrontmatter(fullMarkdown, true);
	const { frontmatterBlock, eol } = splitFrontmatterAndBody(updated);
	if (!frontmatterBlock) return `${block}${eol}`;
	return `${frontmatterBlock.trimEnd()}${eol}${eol}${block}${eol}`;
}

export async function decryptMarkdownFileContent(
	encryptedMarkdown,
	{ password = "", buildPrivateKey = "", expectedPostId = "" } = {},
) {
	const { frontmatterBlock, body, eol } = splitFrontmatterAndBody(encryptedMarkdown);
	const match = body.match(ENCRYPTED_BLOCK_RE);
	if (!match) throw new Error("未检测到有效的加密块");

	const headers = {};
	for (const line of match[1].split(/\r?\n/)) {
		const trimmed = line.trim();
		const eq = trimmed.indexOf("=");
		if (eq !== -1) headers[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
	}

	const postId = expectedPostId || headers.postId;
	if (expectedPostId && headers.postId !== expectedPostId) {
		throw new Error(`密文 postId (${headers.postId}) 与目标 (${expectedPostId}) 不匹配`);
	}

	let dek;
	if (buildPrivateKey) {
		const priv = Buffer.from(buildPrivateKey, "base64");
		const ephPub = Buffer.from(headers.buildEphPub, "base64");
		const shared = x25519.getSharedSecret(priv, ephPub);
		const buildWrapKey = hkdf(
			sha256,
			shared,
			ephPub,
			Buffer.from(`imkenblog:build-wrap:${postId}`, "utf8"),
			32,
		);
		dek = aesGcmDecryptNode(
			buildWrapKey,
			Buffer.from(headers.buildIv, "base64"),
			`imkenblog:build-wrap:${postId}`,
			Buffer.from(headers.buildKey, "base64"),
		);
	} else {
		const kdfParts = (headers.kdf || "").split(";");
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
		const authorWrapKey = await argon2id({
			password,
			salt: Buffer.from(headers.authorSalt, "base64"),
			parallelism,
			iterations,
			memorySize,
			hashLength: 32,
			outputType: "binary",
		});
		dek = aesGcmDecryptNode(
			authorWrapKey,
			Buffer.from(headers.authorIv, "base64"),
			`imkenblog:author-wrap:${postId}`,
			Buffer.from(headers.authorKey, "base64"),
		);
	}

	const plainBuf = aesGcmDecryptNode(
		dek,
		Buffer.from(headers.payloadIv, "base64"),
		`imkenblog:source:${postId}`,
		Buffer.from(match[2].replace(/\s+/g, ""), "base64"),
	);
	const parsed = JSON.parse(plainBuf.toString("utf8"));
	if (typeof parsed.markdown !== "string") {
		throw new Error("密文载荷格式无效");
	}

	const cleanFrontmatter = applyEncryptedFrontmatter(
		`${frontmatterBlock ?? ""}${eol}`,
		false,
	);
	const { frontmatterBlock: restoredFm } = splitFrontmatterAndBody(cleanFrontmatter);
	const full = restoredFm
		? `${restoredFm.trimEnd()}${eol}${eol}${parsed.markdown.replace(/^\r?\n+/, "")}`
		: parsed.markdown;
	return { content: full, password: parsed.password };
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
	process.argv[1] &&
	path.resolve(process.argv[1]) ===
		path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isMain) {
	const args = process.argv.slice(2);
	const mode = args[0];

	if (mode === "keygen") {
		const priv = crypto.randomBytes(32);
		const pub = Buffer.from(x25519.getPublicKey(priv));
		console.log(`POST_BUILD_PUBLIC_KEY=${pub.toString("base64")}`);
		console.log(`POST_BUILD_PRIVATE_KEY=${priv.toString("base64")}`);
		process.exit(0);
	}

	const fileArg = args[1];
	const pwdIdx = args.indexOf("--password");
	const useBuildKey = args.includes("--build-key");
	let password = pwdIdx !== -1 ? args[pwdIdx + 1] : "";

	if ((mode !== "encrypt" && mode !== "decrypt") || !fileArg) {
		console.error(
			"Usage:\n" +
				"  pnpm post:keygen\n" +
				"  pnpm post:encrypt <path/to/post.md> [--password <pwd>]\n" +
				"  pnpm post:decrypt <path/to/post.md> [--password <pwd> | --build-key]",
		);
		process.exit(1);
	}

	const absPath = path.resolve(process.cwd(), fileArg);
	if (!fs.existsSync(absPath)) {
		console.error(`File not found: ${absPath}`);
		process.exit(1);
	}

	const postId = path.basename(absPath).replace(/\.(md|mdx)$/i, "");
	const raw = fs.readFileSync(absPath, "utf8");

	if (mode === "encrypt") {
		if (ENCRYPTED_BLOCK_RE.test(raw)) {
			console.error("该文件已包含加密块，如需改密请先 decrypt 再 encrypt。");
			process.exit(1);
		}
		if (!password) {
			password = await promptPassword(`请输入 ${postId} 的加密密码: `);
		}
		if (!password) {
			console.error("密码不能为空");
			process.exit(1);
		}
		const out = await encryptMarkdownFileContent(raw, password, postId);
		fs.writeFileSync(absPath, out, "utf8");
		console.log(`已加密 ${fileArg} (postId=${postId}, X25519 + Argon2id + AES-256-GCM)`);
	} else {
		let res;
		if (useBuildKey) {
			const priv = process.env.POST_BUILD_PRIVATE_KEY?.trim();
			if (!priv) {
				console.error("缺少 POST_BUILD_PRIVATE_KEY（请在 .dev.vars 或环境变量中配置）");
				process.exit(1);
			}
			res = await decryptMarkdownFileContent(raw, {
				buildPrivateKey: priv,
				expectedPostId: postId,
			});
			console.log(`已通过构建私钥解密 ${fileArg}（原密码：${res.password}）`);
		} else {
			if (!password) {
				password = await promptPassword(`请输入 ${postId} 的解密密码: `);
			}
			if (!password) {
				console.error("密码不能为空");
				process.exit(1);
			}
			res = await decryptMarkdownFileContent(raw, {
				password,
				expectedPostId: postId,
			});
			console.log(`已解密 ${fileArg} (postId=${postId})`);
		}
		fs.writeFileSync(absPath, res.content, "utf8");
	}
}
