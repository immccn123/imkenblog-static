import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	ListObjectsV2Command,
	PutObjectCommand,
	S3Client,
} from "@aws-sdk/client-s3";

export const DEFAULT_ACCOUNT_ID = "1f757016696a9eaa7fbfd765fa4c4d1f";
export const DEFAULT_BUCKET = "imken-blog-static";
export const DEFAULT_MEDIA_BASE_URL = "https://blog-sa.imken.moe";

const MIME_TYPES = {
	".webp": "image/webp",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".avif": "image/avif",
	".ico": "image/x-icon",
	".bmp": "image/bmp",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mp3": "audio/mpeg",
	".ogg": "audio/ogg",
	".wav": "audio/wav",
	".pdf": "application/pdf",
	".txt": "text/plain; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".zip": "application/zip",
	".gz": "application/gzip",
};

export function guessContentType(filename) {
	const ext = path.extname(filename).toLowerCase();
	return MIME_TYPES[ext] || "application/octet-stream";
}

export function loadLocalEnvFiles(cwd = process.cwd()) {
	for (const file of [".dev.vars", ".env"]) {
		const fullPath = path.join(cwd, file);
		if (!fs.existsSync(fullPath)) continue;
		const content = fs.readFileSync(fullPath, "utf8");
		for (const line of content.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const eqIdx = trimmed.indexOf("=");
			if (eqIdx === -1) continue;
			const key = trimmed.slice(0, eqIdx).trim();
			let val = trimmed.slice(eqIdx + 1).trim();
			if (
				(val.startsWith('"') && val.endsWith('"')) ||
				(val.startsWith("'") && val.endsWith("'"))
			) {
				val = val.slice(1, -1);
			}
			if (process.env[key] === undefined) {
				process.env[key] = val;
			}
		}
	}
}

async function resolveR2Credentials(accountId) {
	if (process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY) {
		return {
			accessKeyId: process.env.R2_ACCESS_KEY_ID,
			secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
		};
	}

	const token = process.env.R2_KEY || process.env.CLOUDFLARE_API_TOKEN;
	if (!token) {
		throw new Error(
			"Missing R2 credentials: set R2_KEY (Cloudflare R2 API Token) or R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY."
		);
	}

	// Cloudflare official R2 S3 auth spec:
	// Access Key ID = token ID (retrieved from tokens/verify), Secret Access Key = SHA-256(token value)
	const endpoints = [
		`https://api.cloudflare.com/client/v4/accounts/${accountId}/tokens/verify`,
		"https://api.cloudflare.com/client/v4/user/tokens/verify",
	];

	let tokenId = null;
	let lastErr = "";
	for (const url of endpoints) {
		const res = await fetch(url, {
			headers: { Authorization: `Bearer ${token}` },
		});
		const data = await res.json().catch(() => null);
		if (res.ok && data?.success && data?.result?.id) {
			tokenId = data.result.id;
			break;
		}
		lastErr = `${res.status} ${JSON.stringify(data?.errors ?? data)}`;
	}

	if (!tokenId) {
		throw new Error(`Failed to verify R2_KEY via Cloudflare API: ${lastErr}`);
	}

	const secretAccessKey = crypto
		.createHash("sha256")
		.update(token)
		.digest("hex");

	return {
		accessKeyId: tokenId,
		secretAccessKey,
	};
}

export async function createR2Context() {
	loadLocalEnvFiles();

	const accountId = process.env.R2_ACCOUNT_ID || DEFAULT_ACCOUNT_ID;
	const bucket = process.env.R2_BUCKET || DEFAULT_BUCKET;
	const mediaBaseUrl = (
		process.env.PUBLIC_MEDIA_BASE_URL || DEFAULT_MEDIA_BASE_URL
	).replace(/\/+$/, "");

	const credentials = await resolveR2Credentials(accountId);
	const client = new S3Client({
		region: "auto",
		endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
		credentials,
	});

	return { client, accountId, bucket, mediaBaseUrl };
}

export async function listAllKeys(client, bucket, prefix = "") {
	const existing = new Map(); // key -> size
	let continuationToken = undefined;

	do {
		const res = await client.send(
			new ListObjectsV2Command({
				Bucket: bucket,
				Prefix: prefix || undefined,
				ContinuationToken: continuationToken,
			})
		);
		for (const item of res.Contents ?? []) {
			if (item.Key) existing.set(item.Key, item.Size ?? -1);
		}
		continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
	} while (continuationToken);

	return existing;
}

export async function uploadObject(client, bucket, key, body, contentType) {
	await client.send(
		new PutObjectCommand({
			Bucket: bucket,
			Key: key,
			Body: body,
			ContentType: contentType,
			CacheControl: "public, max-age=31536000, immutable",
		})
	);
}
