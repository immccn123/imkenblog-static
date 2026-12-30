const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toHex(buf: ArrayBuffer | Uint8Array): string {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	let out = "";
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i].toString(16).padStart(2, "0");
	}
	return out;
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
	const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export function randomHex(bytesLen = 16): string {
	const bytes = new Uint8Array(bytesLen);
	crypto.getRandomValues(bytes);
	return toHex(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
	return toHex(digest);
}

export async function hmacSha256Hex(secret: string, input: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"]
	);
	const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(input));
	return toHex(sig);
}

export function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return diff === 0;
}

export async function signToken<T extends object>(
	secret: string,
	payload: T
): Promise<string> {
	const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
	const sig = await hmacSha256Hex(secret, body);
	return `${body}.${sig}`;
}

export async function verifyToken<T extends { exp?: number }>(
	secret: string,
	token: string
): Promise<T | null> {
	const dot = token.indexOf(".");
	if (dot === -1) return null;
	const body = token.slice(0, dot);
	const sig = token.slice(dot + 1);
	if (!body || !sig) return null;

	const expected = await hmacSha256Hex(secret, body);
	if (!timingSafeEqual(sig, expected)) return null;

	try {
		const parsed = JSON.parse(decoder.decode(fromBase64Url(body))) as T;
		if (typeof parsed.exp === "number" && Date.now() > parsed.exp) {
			return null;
		}
		return parsed;
	} catch {
		return null;
	}
}

export async function computeAvatarKeys(
	salt: string,
	rawEmail: string
): Promise<{ token: string; gravatarHash: string }> {
	const normalized = rawEmail.trim().toLowerCase();
	const [tokenFull, gravatarHash] = await Promise.all([
		hmacSha256Hex(salt, normalized),
		sha256Hex(normalized),
	]);
	return {
		token: tokenFull.slice(0, 32),
		gravatarHash,
	};
}

export async function computeIpHash(salt: string, ip: string): Promise<string> {
	return (await hmacSha256Hex(salt, ip.trim())).slice(0, 32);
}

export async function computeEmailHash(salt: string, rawEmail: string): Promise<string> {
	const normalized = rawEmail.trim().toLowerCase();
	return hmacSha256Hex(salt, `email-notify-v1:${normalized}`);
}

export function maskEmail(rawEmail: string): string {
	const normalized = rawEmail.trim().toLowerCase();
	const at = normalized.indexOf("@");
	if (at <= 0) return "***";
	const local = normalized.slice(0, at);
	const domain = normalized.slice(at + 1);
	const maskedLocal =
		local.length <= 1
			? `${local[0]}***`
			: local.length === 2
				? `${local[0]}***`
				: `${local[0]}***${local[local.length - 1]}`;
	return `${maskedLocal}@${domain}`;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
	const keyMaterial = await crypto.subtle.digest(
		"SHA-256",
		encoder.encode(`aes-gcm-v1:${secret}`)
	);
	return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, [
		"encrypt",
		"decrypt",
	]);
}

export async function encryptString(
	secret: string,
	plaintext: string
): Promise<string> {
	const key = await deriveAesKey(secret);
	const iv = new Uint8Array(12);
	crypto.getRandomValues(iv);
	const cipherBuf = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		key,
		encoder.encode(plaintext)
	);
	return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipherBuf))}`;
}

export async function decryptString(
	secret: string,
	payload: string
): Promise<string | null> {
	const dot = payload.indexOf(".");
	if (dot === -1) return null;
	try {
		const iv = fromBase64Url(payload.slice(0, dot));
		const data = fromBase64Url(payload.slice(dot + 1));
		if (iv.length !== 12 || data.length === 0) return null;
		const key = await deriveAesKey(secret);
		const plainBuf = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv },
			key,
			data
		);
		return decoder.decode(plainBuf);
	} catch {
		return null;
	}
}

function fromBase64(str: string): Uint8Array<ArrayBuffer> {
	const binary = atob(str);
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

/**
 * Verify Resend (Svix) webhook HMAC-SHA256 signature with 5-minute replay tolerance.
 */
export async function verifySvixSignature(
	rawSecret: string,
	headers: Headers,
	rawBody: string
): Promise<boolean> {
	const svixId = headers.get("svix-id")?.trim();
	const svixTimestamp = headers.get("svix-timestamp")?.trim();
	const svixSignature = headers.get("svix-signature")?.trim();
	if (!svixId || !svixTimestamp || !svixSignature) return false;

	const tsSec = Number(svixTimestamp);
	if (!Number.isFinite(tsSec)) return false;
	const nowSec = Math.floor(Date.now() / 1000);
	if (Math.abs(nowSec - tsSec) > 300) return false;

	const secretBody = rawSecret.startsWith("whsec_")
		? rawSecret.slice("whsec_".length)
		: rawSecret;
	if (!secretBody) return false;

	let keyBytes: Uint8Array<ArrayBuffer>;
	try {
		keyBytes = fromBase64(secretBody);
	} catch {
		return false;
	}

	const key = await crypto.subtle.importKey(
		"raw",
		keyBytes,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"]
	);
	const signedPayload = `${svixId}.${svixTimestamp}.${rawBody}`;
	const sigBuf = await crypto.subtle.sign(
		"HMAC",
		key,
		encoder.encode(signedPayload)
	);
	const expectedBase64 = toBase64(new Uint8Array(sigBuf));

	for (const part of svixSignature.split(/\s+/)) {
		const comma = part.indexOf(",");
		if (comma === -1) continue;
		const version = part.slice(0, comma);
		const sig = part.slice(comma + 1);
		if (version === "v1" && timingSafeEqual(sig, expectedBase64)) {
			return true;
		}
	}
	return false;
}
