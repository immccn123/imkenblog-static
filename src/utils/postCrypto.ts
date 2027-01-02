export const ENCRYPTED_BLOCK_MARKER = "IMKEN_ENCRYPTED";
export const ARGON2_DEFAULT_PARAMS = {
	memorySize: 65536, // 64 MiB
	iterations: 3,
	parallelism: 1,
	hashLength: 32,
} as const;

export interface RenderedPostHeading {
	depth: number;
	slug: string;
	text: string;
}

export interface DualEnvelopeSource {
	kdf: "argon2id";
	memorySize: number;
	iterations: number;
	parallelism: number;
	kem: "x25519-hkdf-sha256";
	cipher: "aes-256-gcm";
	postId: string;
	buildEphPub: string;
	buildIv: string;
	buildKey: string;
	authorSalt: string;
	authorIv: string;
	authorKey: string;
	payloadIv: string;
	payloadCipher: string;
}

export interface RenderedEncryptedEnvelope {
	kdf: "argon2id";
	memorySize: number;
	iterations: number;
	parallelism: number;
	cipher: "aes-256-gcm";
	postId: string;
	salt: string;
	iv: string;
	ciphertext: string;
}

interface SourcePayload {
	password: string;
	markdown: string;
}

interface RenderedPayload {
	html: string;
	headings: RenderedPostHeading[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(new ArrayBuffer(bytes.length));
	out.set(bytes);
	return out;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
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

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(new ArrayBuffer(length));
	globalThis.crypto.getRandomValues(out);
	return out;
}

function utf8Bytes(str: string): Uint8Array<ArrayBuffer> {
	return toArrayBufferView(encoder.encode(str));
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

async function deriveArgon2Key(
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
	return toArrayBufferView(keyBytes);
}

async function aesGcmEncrypt(
	rawKey: Uint8Array<ArrayBuffer>,
	iv: Uint8Array<ArrayBuffer>,
	aad: Uint8Array<ArrayBuffer>,
	plaintext: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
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
		return toArrayBufferView(new Uint8Array(cipherBuf));
	}
	const { gcm } = await import("@noble/ciphers/aes.js");
	return toArrayBufferView(gcm(rawKey, iv, aad).encrypt(plaintext));
}

async function aesGcmDecrypt(
	rawKey: Uint8Array<ArrayBuffer>,
	iv: Uint8Array<ArrayBuffer>,
	aad: Uint8Array<ArrayBuffer>,
	ciphertext: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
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
		return toArrayBufferView(new Uint8Array(plainBuf));
	}
	const { gcm } = await import("@noble/ciphers/aes.js");
	return toArrayBufferView(gcm(rawKey, iv, aad).decrypt(ciphertext));
}

async function deriveX25519WrapKey(
	sharedSecret: Uint8Array,
	ephPub: Uint8Array,
	postId: string,
): Promise<Uint8Array<ArrayBuffer>> {
	const [{ hkdf }, { sha256 }] = await Promise.all([
		import("@noble/hashes/hkdf.js"),
		import("@noble/hashes/sha2.js"),
	]);
	const info = encoder.encode(`imkenblog:build-wrap:${postId}`);
	return toArrayBufferView(hkdf(sha256, sharedSecret, ephPub, info, 32));
}

export async function generateBuildKeypair(): Promise<{
	publicKey: string;
	privateKey: string;
}> {
	const { x25519 } = await import("@noble/curves/ed25519.js");
	const priv = randomBytes(32);
	const pub = x25519.getPublicKey(priv);
	return {
		publicKey: bytesToBase64(pub),
		privateKey: bytesToBase64(priv),
	};
}

export function formatDualEnvelopeBlock(env: DualEnvelopeSource): string {
	return [
		`<!-- ${ENCRYPTED_BLOCK_MARKER}`,
		`kdf=${env.kdf};m=${env.memorySize};t=${env.iterations};p=${env.parallelism}`,
		`kem=${env.kem}`,
		`cipher=${env.cipher}`,
		`postId=${env.postId}`,
		`buildEphPub=${env.buildEphPub}`,
		`buildIv=${env.buildIv}`,
		`buildKey=${env.buildKey}`,
		`authorSalt=${env.authorSalt}`,
		`authorIv=${env.authorIv}`,
		`authorKey=${env.authorKey}`,
		`payloadIv=${env.payloadIv}`,
		"-----BEGIN ENCRYPTED POST-----",
		wrapBase64Lines(env.payloadCipher, 76),
		"-----END ENCRYPTED POST-----",
		"-->",
	].join("\n");
}

const ENCRYPTED_BLOCK_RE =
	/<!--\s*IMKEN_ENCRYPTED\s*\r?\n([\s\S]*?)-----BEGIN ENCRYPTED POST-----\s*\r?\n([\s\S]*?)\r?\n-----END ENCRYPTED POST-----\s*\r?\n-->/;

export function hasEncryptedBlock(markdown: string): boolean {
	return ENCRYPTED_BLOCK_RE.test(markdown);
}

export function parseDualEnvelopeBlock(
	markdown: string,
): DualEnvelopeSource | null {
	const match = markdown.match(ENCRYPTED_BLOCK_RE);
	if (!match) return null;

	const headerText = match[1];
	const payloadCipher = match[2].replace(/\s+/g, "");
	if (!payloadCipher) return null;

	const headers: Record<string, string> = {};
	for (const line of headerText.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1) continue;
		headers[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
	}

	const kdfParts = (headers.kdf || "").split(";");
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

	if (headers.kem !== "x25519-hkdf-sha256" || headers.cipher !== "aes-256-gcm") {
		return null;
	}
	if (
		!headers.postId ||
		!headers.buildEphPub ||
		!headers.buildIv ||
		!headers.buildKey ||
		!headers.authorSalt ||
		!headers.authorIv ||
		!headers.authorKey ||
		!headers.payloadIv
	) {
		return null;
	}

	if (memorySize < 8192 || memorySize > 262144) return null;
	if (iterations < 1 || iterations > 20) return null;
	if (parallelism < 1 || parallelism > 8) return null;

	return {
		kdf: "argon2id",
		memorySize,
		iterations,
		parallelism,
		kem: "x25519-hkdf-sha256",
		cipher: "aes-256-gcm",
		postId: headers.postId,
		buildEphPub: headers.buildEphPub,
		buildIv: headers.buildIv,
		buildKey: headers.buildKey,
		authorSalt: headers.authorSalt,
		authorIv: headers.authorIv,
		authorKey: headers.authorKey,
		payloadIv: headers.payloadIv,
		payloadCipher,
	};
}

/**
 * Dual-envelope source encryption for Public Git storage:
 * - Random 256-bit DEK encrypts `{ password, markdown }`
 * - Envelope A wraps DEK with X25519 build public key (decrypted only by Cloudflare Pages build)
 * - Envelope B wraps DEK with Argon2id(password) (decrypted by /editor & CLI without build private key)
 */
export async function encryptSourceDualEnvelope(
	markdown: string,
	password: string,
	postId: string,
	buildPublicKeyB64: string,
): Promise<DualEnvelopeSource> {
	const normalizedId = postId.trim();
	if (!normalizedId) throw new Error("Missing postId");
	if (!password) throw new Error("密码不能为空");
	if (!buildPublicKeyB64.trim()) throw new Error("未配置构建公钥");

	const buildPubBytes = base64ToBytes(buildPublicKeyB64);
	if (buildPubBytes.length !== 32) {
		throw new Error("构建公钥格式无效");
	}

	const { x25519 } = await import("@noble/curves/ed25519.js");
	const dek = randomBytes(32);

	// Envelope A: X25519 ECIES for build server
	const ephPriv = randomBytes(32);
	const ephPub = toArrayBufferView(x25519.getPublicKey(ephPriv));
	const sharedSecret = x25519.getSharedSecret(ephPriv, buildPubBytes);
	const buildWrapKey = await deriveX25519WrapKey(sharedSecret, ephPub, normalizedId);
	const buildIv = randomBytes(12);
	const buildWrappedDek = await aesGcmEncrypt(
		buildWrapKey,
		buildIv,
		utf8Bytes(`imkenblog:build-wrap:${normalizedId}`),
		dek,
	);

	// Envelope B: Argon2id(password) for /editor & CLI re-editing
	const authorSalt = randomBytes(16);
	const authorIv = randomBytes(12);
	const authorWrapKey = await deriveArgon2Key(
		password,
		authorSalt,
		ARGON2_DEFAULT_PARAMS,
	);
	const authorWrappedDek = await aesGcmEncrypt(
		authorWrapKey,
		authorIv,
		utf8Bytes(`imkenblog:author-wrap:${normalizedId}`),
		dek,
	);

	// Source payload encrypted under DEK
	const payloadIv = randomBytes(12);
	const payload: SourcePayload = { password, markdown };
	const payloadCipher = await aesGcmEncrypt(
		dek,
		payloadIv,
		utf8Bytes(`imkenblog:source:${normalizedId}`),
		utf8Bytes(JSON.stringify(payload)),
	);

	return {
		kdf: "argon2id",
		memorySize: ARGON2_DEFAULT_PARAMS.memorySize,
		iterations: ARGON2_DEFAULT_PARAMS.iterations,
		parallelism: ARGON2_DEFAULT_PARAMS.parallelism,
		kem: "x25519-hkdf-sha256",
		cipher: "aes-256-gcm",
		postId: normalizedId,
		buildEphPub: bytesToBase64(ephPub),
		buildIv: bytesToBase64(buildIv),
		buildKey: bytesToBase64(buildWrappedDek),
		authorSalt: bytesToBase64(authorSalt),
		authorIv: bytesToBase64(authorIv),
		authorKey: bytesToBase64(authorWrappedDek),
		payloadIv: bytesToBase64(payloadIv),
		payloadCipher: bytesToBase64(payloadCipher),
	};
}

async function decryptSourcePayloadWithDek(
	env: DualEnvelopeSource,
	dek: Uint8Array<ArrayBuffer>,
	targetPostId: string,
): Promise<{ password: string; markdown: string }> {
	const payloadIv = base64ToBytes(env.payloadIv);
	const payloadCipher = base64ToBytes(env.payloadCipher);
	if (payloadIv.length !== 12 || payloadCipher.length <= 16) {
		throw new Error("密文格式损坏");
	}
	let plainBytes: Uint8Array<ArrayBuffer>;
	try {
		plainBytes = await aesGcmDecrypt(
			dek,
			payloadIv,
			utf8Bytes(`imkenblog:source:${targetPostId}`),
			payloadCipher,
		);
	} catch {
		throw new Error("正文密文校验失败");
	}

	let parsed: Partial<SourcePayload>;
	try {
		parsed = JSON.parse(decoder.decode(plainBytes)) as Partial<SourcePayload>;
	} catch {
		throw new Error("解密结果损坏");
	}
	if (typeof parsed.markdown !== "string" || typeof parsed.password !== "string") {
		throw new Error("密文载荷格式无效");
	}
	return { password: parsed.password, markdown: parsed.markdown };
}

/**
 * Unwrap Envelope B with the article password (used by /editor and CLI without needing build private key).
 */
export async function decryptSourceWithPassword(
	env: DualEnvelopeSource,
	password: string,
	expectedPostId?: string,
): Promise<{ password: string; markdown: string }> {
	if (!password) throw new Error("请输入密码");
	const targetPostId = expectedPostId ? expectedPostId.trim() : env.postId;
	if (expectedPostId && env.postId !== targetPostId) {
		throw new Error("密文与当前文章不匹配");
	}

	const authorSalt = base64ToBytes(env.authorSalt);
	const authorIv = base64ToBytes(env.authorIv);
	const authorKeyCipher = base64ToBytes(env.authorKey);
	if (authorSalt.length !== 16 || authorIv.length !== 12 || authorKeyCipher.length <= 16) {
		throw new Error("密文格式损坏");
	}

	const authorWrapKey = await deriveArgon2Key(password, authorSalt, {
		memorySize: env.memorySize,
		iterations: env.iterations,
		parallelism: env.parallelism,
	});

	let dek: Uint8Array<ArrayBuffer>;
	try {
		dek = await aesGcmDecrypt(
			authorWrapKey,
			authorIv,
			utf8Bytes(`imkenblog:author-wrap:${targetPostId}`),
			authorKeyCipher,
		);
	} catch {
		throw new Error("密码错误或内容校验失败");
	}

	return decryptSourcePayloadWithDek(env, dek, targetPostId);
}

/**
 * Unwrap Envelope A with the X25519 build private key (used at Astro build time & CLI recovery).
 */
export async function decryptSourceWithBuildKey(
	env: DualEnvelopeSource,
	buildPrivateKeyB64: string,
	expectedPostId?: string,
): Promise<{ password: string; markdown: string }> {
	const targetPostId = expectedPostId ? expectedPostId.trim() : env.postId;
	if (expectedPostId && env.postId !== targetPostId) {
		throw new Error("密文与当前文章不匹配");
	}

	const privBytes = base64ToBytes(buildPrivateKeyB64);
	const ephPubBytes = base64ToBytes(env.buildEphPub);
	const buildIv = base64ToBytes(env.buildIv);
	const buildKeyCipher = base64ToBytes(env.buildKey);

	if (
		privBytes.length !== 32 ||
		ephPubBytes.length !== 32 ||
		buildIv.length !== 12 ||
		buildKeyCipher.length <= 16
	) {
		throw new Error("构建密钥或密文头格式无效");
	}

	const { x25519 } = await import("@noble/curves/ed25519.js");
	const sharedSecret = x25519.getSharedSecret(privBytes, ephPubBytes);
	const buildWrapKey = await deriveX25519WrapKey(
		sharedSecret,
		ephPubBytes,
		targetPostId,
	);

	let dek: Uint8Array<ArrayBuffer>;
	try {
		dek = await aesGcmDecrypt(
			buildWrapKey,
			buildIv,
			utf8Bytes(`imkenblog:build-wrap:${targetPostId}`),
			buildKeyCipher,
		);
	} catch {
		throw new Error("构建私钥不匹配或密文校验失败");
	}

	return decryptSourcePayloadWithDek(env, dek, targetPostId);
}

/**
 * Encrypt Astro's build-time compiled `{ html, headings }` with the article password
 * for direct client-side decryption (no frontend Markdown/Shiki needed).
 */
export async function encryptRenderedPost(
	html: string,
	headings: RenderedPostHeading[],
	password: string,
	postId: string,
): Promise<RenderedEncryptedEnvelope> {
	const normalizedId = postId.trim();
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const rawKey = await deriveArgon2Key(password, salt, ARGON2_DEFAULT_PARAMS);
	const payload: RenderedPayload = { html, headings };
	const cipherBytes = await aesGcmEncrypt(
		rawKey,
		iv,
		utf8Bytes(`imkenblog:rendered:${normalizedId}`),
		utf8Bytes(JSON.stringify(payload)),
	);

	return {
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

/**
 * Decrypt build-time rendered `{ html, headings }` directly in the browser.
 */
export async function decryptRenderedPost(
	env: RenderedEncryptedEnvelope,
	password: string,
	expectedPostId?: string,
): Promise<{ html: string; headings: RenderedPostHeading[] }> {
	if (!password) throw new Error("请输入密码");
	const targetPostId = expectedPostId ? expectedPostId.trim() : env.postId;
	if (expectedPostId && env.postId !== targetPostId) {
		throw new Error("密文与当前文章不匹配");
	}

	const salt = base64ToBytes(env.salt);
	const iv = base64ToBytes(env.iv);
	const cipherBytes = base64ToBytes(env.ciphertext);
	if (salt.length !== 16 || iv.length !== 12 || cipherBytes.length <= 16) {
		throw new Error("密文格式损坏");
	}

	const rawKey = await deriveArgon2Key(password, salt, {
		memorySize: env.memorySize,
		iterations: env.iterations,
		parallelism: env.parallelism,
	});

	let plainBytes: Uint8Array<ArrayBuffer>;
	try {
		plainBytes = await aesGcmDecrypt(
			rawKey,
			iv,
			utf8Bytes(`imkenblog:rendered:${targetPostId}`),
			cipherBytes,
		);
	} catch {
		throw new Error("密码错误或内容校验失败");
	}

	let parsed: Partial<RenderedPayload>;
	try {
		parsed = JSON.parse(decoder.decode(plainBytes)) as Partial<RenderedPayload>;
	} catch {
		throw new Error("解密结果损坏");
	}

	if (typeof parsed.html !== "string" || !Array.isArray(parsed.headings)) {
		throw new Error("密文内容格式无效");
	}

	return { html: parsed.html, headings: parsed.headings };
}

export async function encryptFullDocument(
	fullMarkdown: string,
	password: string,
	postId: string,
	buildPublicKeyB64: string,
): Promise<string> {
	const { body } = splitFrontmatterAndBody(fullMarkdown);
	const envelope = await encryptSourceDualEnvelope(
		body.trimStart(),
		password,
		postId,
		buildPublicKeyB64,
	);
	const block = formatDualEnvelopeBlock(envelope);
	const updated = applyEncryptedFrontmatter(fullMarkdown, true);
	const { frontmatterBlock, eol } = splitFrontmatterAndBody(updated);
	if (!frontmatterBlock) {
		return `${block}${eol}`;
	}
	return `${frontmatterBlock.trimEnd()}${eol}${eol}${block}${eol}`;
}

export async function decryptFullDocument(
	encryptedMarkdown: string,
	password: string,
	expectedPostId?: string,
): Promise<string> {
	const { frontmatterBlock, body, eol } = splitFrontmatterAndBody(encryptedMarkdown);
	const envelope = parseDualEnvelopeBlock(body);
	if (!envelope) {
		throw new Error("未检测到有效的加密内容块");
	}
	const { markdown } = await decryptSourceWithPassword(
		envelope,
		password,
		expectedPostId,
	);
	if (!frontmatterBlock) {
		return markdown;
	}
	return `${frontmatterBlock.trimEnd()}${eol}${eol}${markdown.replace(/^\r?\n+/, "")}`;
}

export function generateRandomPassword(length = 16): string {
	const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	const bytes = randomBytes(length);
	let out = "";
	for (let i = 0; i < length; i++) {
		out += alphabet[bytes[i] % alphabet.length];
	}
	return out;
}
