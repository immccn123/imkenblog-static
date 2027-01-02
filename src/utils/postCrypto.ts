export const ENCRYPTED_BLOCK_MARKER = "IMKEN_ENCRYPTED_V1";
export const ARGON2_DEFAULT_PARAMS = {
	memorySize: 65536, // 64 MiB
	iterations: 3,
	parallelism: 1,
	hashLength: 32,
} as const;

export interface EncryptedPostEnvelope {
	version: 1;
	kdf: "argon2id";
	memorySize: number;
	iterations: number;
	parallelism: number;
	cipher: "aes-256-gcm";
	postId: string;
	salt: string; // base64
	iv: string; // base64
	ciphertext: string; // unwrapped base64 (ciphertext + 16-byte GCM tag)
}

interface EncryptedPostPayloadV1 {
	v: 1;
	markdown: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const slice = bytes.subarray(i, i + chunkSize);
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
	const cleaned = b64.replace(/\s+/g, "");
	const binary = atob(cleaned);
	const out = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

export function wrapBase64Lines(b64: string, lineLength = 76): string {
	const cleaned = b64.replace(/\s+/g, "");
	const lines: string[] = [];
	for (let i = 0; i < cleaned.length; i += lineLength) {
		lines.push(cleaned.slice(i, i + lineLength));
	}
	return lines.join("\n");
}

export function extractPostIdFromPath(pathOrName: string): string {
	const base = pathOrName.replace(/\\/g, "/").split("/").pop() || pathOrName;
	return base.replace(/\.(md|mdx)$/i, "").trim();
}

export function splitFrontmatterAndBody(source: string): {
	frontmatterBlock: string | null;
	frontmatterYaml: string;
	body: string;
	eol: string;
} {
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	if (!match) {
		return {
			frontmatterBlock: null,
			frontmatterYaml: "",
			body: source,
			eol,
		};
	}
	return {
		frontmatterBlock: match[0],
		frontmatterYaml: match[1],
		body: source.slice(match[0].length),
		eol,
	};
}

/**
 * Update `encrypted` flag in YAML frontmatter.
 * When `encrypted` is true, strips any plaintext `description` so summaries never leak in Public Git.
 */
export function applyEncryptedFrontmatter(
	source: string,
	encrypted: boolean,
): string {
	const { frontmatterBlock, frontmatterYaml, body, eol } =
		splitFrontmatterAndBody(source);

	if (!frontmatterBlock) {
		if (!encrypted) return source;
		return `---${eol}encrypted: true${eol}---${eol}${eol}${body}`;
	}

	const rawLines = frontmatterYaml.split(/\r?\n/);
	const outLines: string[] = [];
	let skippingDescriptionBlock = false;
	let sawEncrypted = false;

	for (let i = 0; i < rawLines.length; i++) {
		const line = rawLines[i];
		const trimmed = line.trim();

		if (skippingDescriptionBlock) {
			if (!trimmed || /^\s+/.test(line)) {
				continue;
			}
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
			if (encrypted) {
				outLines.push("encrypted: true");
			}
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

export function formatEncryptedBlock(envelope: EncryptedPostEnvelope): string {
	const wrappedCiphertext = wrapBase64Lines(envelope.ciphertext, 76);
	return [
		`<!-- ${ENCRYPTED_BLOCK_MARKER}`,
		`kdf=${envelope.kdf};m=${envelope.memorySize};t=${envelope.iterations};p=${envelope.parallelism}`,
		`cipher=${envelope.cipher}`,
		`postId=${envelope.postId}`,
		`salt=${envelope.salt}`,
		`iv=${envelope.iv}`,
		"-----BEGIN ENCRYPTED POST-----",
		wrappedCiphertext,
		"-----END ENCRYPTED POST-----",
		"-->",
	].join("\n");
}

const ENCRYPTED_BLOCK_RE =
	/<!--\s*IMKEN_ENCRYPTED_V1\s*\r?\n([\s\S]*?)-----BEGIN ENCRYPTED POST-----\s*\r?\n([\s\S]*?)\r?\n-----END ENCRYPTED POST-----\s*\r?\n-->/;

export function hasEncryptedBlock(markdown: string): boolean {
	return ENCRYPTED_BLOCK_RE.test(markdown);
}

export function parseEncryptedBlock(
	markdown: string,
): EncryptedPostEnvelope | null {
	const match = markdown.match(ENCRYPTED_BLOCK_RE);
	if (!match) return null;

	const headerText = match[1];
	const bodyB64 = match[2].replace(/\s+/g, "");
	if (!bodyB64) return null;

	const headers: Record<string, string> = {};
	for (const line of headerText.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1) continue;
		headers[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
	}

	const kdfRaw = headers.kdf || "";
	const kdfParts = kdfRaw.split(";");
	if (kdfParts[0] !== "argon2id") return null;

	let memorySize: number = ARGON2_DEFAULT_PARAMS.memorySize;
	let iterations: number = ARGON2_DEFAULT_PARAMS.iterations;
	let parallelism: number = ARGON2_DEFAULT_PARAMS.parallelism;

	for (const part of kdfParts.slice(1)) {
		const [k, v] = part.split("=");
		const num = Number(v);
		if (!Number.isFinite(num) || num <= 0) continue;
		if (k === "m") memorySize = Math.floor(num);
		else if (k === "t") iterations = Math.floor(num);
		else if (k === "p") parallelism = Math.floor(num);
	}

	if (headers.cipher !== "aes-256-gcm") return null;
	if (!headers.salt || !headers.iv || !headers.postId) return null;

	// Sanity bounds against tampered/DoS parameters
	if (memorySize < 8192 || memorySize > 262144) return null;
	if (iterations < 1 || iterations > 20) return null;
	if (parallelism < 1 || parallelism > 8) return null;

	return {
		version: 1,
		kdf: "argon2id",
		memorySize,
		iterations,
		parallelism,
		cipher: "aes-256-gcm",
		postId: headers.postId,
		salt: headers.salt,
		iv: headers.iv,
		ciphertext: bodyB64,
	};
}

async function deriveRawKeyArgon2id(
	password: string,
	salt: Uint8Array<ArrayBuffer>,
	params: { memorySize: number; iterations: number; parallelism: number },
): Promise<Uint8Array<ArrayBuffer>> {
	const { argon2id } = await import("hash-wasm");
	const keyBytes = await argon2id({
		password,
		salt,
		parallelism: params.parallelism,
		iterations: params.iterations,
		memorySize: params.memorySize,
		hashLength: ARGON2_DEFAULT_PARAMS.hashLength,
		outputType: "binary",
	});
	const keyBuffer = new Uint8Array(new ArrayBuffer(keyBytes.length));
	keyBuffer.set(keyBytes);
	return keyBuffer;
}

async function aesGcmEncrypt(
	rawKey: Uint8Array<ArrayBuffer>,
	iv: Uint8Array<ArrayBuffer>,
	aad: Uint8Array<ArrayBuffer>,
	plaintext: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array> {
	const subtle = globalThis.crypto?.subtle;
	if (subtle) {
		const aesKey = await subtle.importKey(
			"raw",
			rawKey,
			{ name: "AES-GCM" },
			false,
			["encrypt"],
		);
		const cipherBuf = await subtle.encrypt(
			{ name: "AES-GCM", iv, additionalData: aad },
			aesKey,
			plaintext,
		);
		return new Uint8Array(cipherBuf);
	}
	const { gcm } = await import("@noble/ciphers/aes.js");
	return gcm(rawKey, iv, aad).encrypt(plaintext);
}

async function aesGcmDecrypt(
	rawKey: Uint8Array<ArrayBuffer>,
	iv: Uint8Array<ArrayBuffer>,
	aad: Uint8Array<ArrayBuffer>,
	ciphertext: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array> {
	const subtle = globalThis.crypto?.subtle;
	if (subtle) {
		const aesKey = await subtle.importKey(
			"raw",
			rawKey,
			{ name: "AES-GCM" },
			false,
			["decrypt"],
		);
		const plainBuf = await subtle.decrypt(
			{ name: "AES-GCM", iv, additionalData: aad },
			aesKey,
			ciphertext,
		);
		return new Uint8Array(plainBuf);
	}
	const { gcm } = await import("@noble/ciphers/aes.js");
	return gcm(rawKey, iv, aad).decrypt(ciphertext);
}

function buildAad(postId: string): Uint8Array<ArrayBuffer> {
	const encoded = encoder.encode(`imkenblog:e2ee:v1:${postId}`);
	const out = new Uint8Array(new ArrayBuffer(encoded.length));
	out.set(encoded);
	return out;
}

export async function encryptPostMarkdown(
	markdown: string,
	password: string,
	postId: string,
): Promise<EncryptedPostEnvelope> {
	const normalizedId = postId.trim();
	if (!normalizedId) throw new Error("Missing postId for encryption");
	if (!password) throw new Error("密码不能为空");

	const salt = new Uint8Array(new ArrayBuffer(16));
	const iv = new Uint8Array(new ArrayBuffer(12));
	globalThis.crypto.getRandomValues(salt);
	globalThis.crypto.getRandomValues(iv);

	const rawKey = await deriveRawKeyArgon2id(password, salt, ARGON2_DEFAULT_PARAMS);
	const payload: EncryptedPostPayloadV1 = {
		v: 1,
		markdown,
	};
	const plaintextBytes = encoder.encode(JSON.stringify(payload));
	const plaintextBuf = new Uint8Array(new ArrayBuffer(plaintextBytes.length));
	plaintextBuf.set(plaintextBytes);

	const cipherBytes = await aesGcmEncrypt(
		rawKey,
		iv,
		buildAad(normalizedId),
		plaintextBuf,
	);

	return {
		version: 1,
		kdf: "argon2id",
		memorySize: ARGON2_DEFAULT_PARAMS.memorySize,
		iterations: ARGON2_DEFAULT_PARAMS.iterations,
		parallelism: ARGON2_DEFAULT_PARAMS.parallelism,
		cipher: "aes-256-gcm",
		postId: normalizedId,
		salt: bytesToBase64(salt),
		iv: bytesToBase64(iv),
		ciphertext: bytesToBase64(cipherBytes),
	};
}

export async function decryptPostMarkdown(
	envelope: EncryptedPostEnvelope,
	password: string,
	expectedPostId?: string,
): Promise<string> {
	if (!password) throw new Error("请输入密码");
	const targetPostId = expectedPostId ? expectedPostId.trim() : envelope.postId;
	if (expectedPostId && envelope.postId !== targetPostId) {
		throw new Error("密文与当前文章不匹配");
	}

	const salt = base64ToBytes(envelope.salt);
	const iv = base64ToBytes(envelope.iv);
	const cipherBytes = base64ToBytes(envelope.ciphertext);

	if (salt.length !== 16 || iv.length !== 12 || cipherBytes.length <= 16) {
		throw new Error("密文格式损坏");
	}

	const rawKey = await deriveRawKeyArgon2id(password, salt, {
		memorySize: envelope.memorySize,
		iterations: envelope.iterations,
		parallelism: envelope.parallelism,
	});

	let plainBytes: Uint8Array;
	try {
		plainBytes = await aesGcmDecrypt(
			rawKey,
			iv,
			buildAad(targetPostId),
			cipherBytes,
		);
	} catch {
		throw new Error("密码错误或内容校验失败");
	}

	let parsed: Partial<EncryptedPostPayloadV1>;
	try {
		parsed = JSON.parse(decoder.decode(plainBytes)) as Partial<EncryptedPostPayloadV1>;
	} catch {
		throw new Error("解密结果损坏");
	}

	if (parsed.v !== 1 || typeof parsed.markdown !== "string") {
		throw new Error("不支持的密文版本");
	}

	return parsed.markdown;
}

/**
 * Encrypt an entire `.md` document (preserving public frontmatter, stripping plaintext description,
 * adding `encrypted: true`, replacing body with formatted IMKEN_ENCRYPTED_V1 block).
 */
export async function encryptFullDocument(
	fullMarkdown: string,
	password: string,
	postId: string,
): Promise<string> {
	const { body } = splitFrontmatterAndBody(fullMarkdown);
	const envelope = await encryptPostMarkdown(body.trimStart(), password, postId);
	const block = formatEncryptedBlock(envelope);
	const updated = applyEncryptedFrontmatter(fullMarkdown, true);
	const { frontmatterBlock, eol } = splitFrontmatterAndBody(updated);
	if (!frontmatterBlock) {
		return `${block}${eol}`;
	}
	return `${frontmatterBlock.trimEnd()}${eol}${eol}${block}${eol}`;
}

/**
 * Decrypt an entire `.md` document back to editable plaintext Markdown (preserving frontmatter).
 */
export async function decryptFullDocument(
	encryptedMarkdown: string,
	password: string,
	expectedPostId?: string,
): Promise<string> {
	const { frontmatterBlock, body, eol } = splitFrontmatterAndBody(encryptedMarkdown);
	const envelope = parseEncryptedBlock(body);
	if (!envelope) {
		throw new Error("未检测到有效的加密内容块");
	}
	const plaintextBody = await decryptPostMarkdown(envelope, password, expectedPostId);
	if (!frontmatterBlock) {
		return plaintextBody;
	}
	return `${frontmatterBlock.trimEnd()}${eol}${eol}${plaintextBody.replace(/^\r?\n+/, "")}`;
}

export function generateRandomPassword(length = 16): string {
	const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	const bytes = new Uint8Array(length);
	globalThis.crypto.getRandomValues(bytes);
	let out = "";
	for (let i = 0; i < length; i++) {
		out += alphabet[bytes[i] % alphabet.length];
	}
	return out;
}
