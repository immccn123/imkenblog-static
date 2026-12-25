import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DeleteObjectsCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import {
	createR2Context,
	guessContentType,
	listAllKeys,
	uploadObject,
} from "./r2-client.mjs";

const ASSETS_DIR = path.resolve(process.cwd(), "assets");
const MANIFEST_KEY = ".sync/repo-assets-manifest.json";
const IGNORE_NAMES = new Set([".gitkeep", "README.md", ".DS_Store", "Thumbs.db"]);

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const force = args.includes("--force");
const prune = args.includes("--prune");

function walkAssets(dir, baseDir = dir) {
	if (!fs.existsSync(dir)) return [];
	const out = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...walkAssets(fullPath, baseDir));
		} else if (entry.isFile() && !IGNORE_NAMES.has(entry.name)) {
			const key = path.relative(baseDir, fullPath).split(path.sep).join("/");
			const buf = fs.readFileSync(fullPath);
			const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
			out.push({ fullPath, key, size: buf.length, sha256, buf });
		}
	}
	return out;
}

async function readRemoteManifest(client, bucket) {
	try {
		const res = await client.send(
			new GetObjectCommand({ Bucket: bucket, Key: MANIFEST_KEY })
		);
		const text = await res.Body.transformToString("utf8");
		const parsed = JSON.parse(text);
		if (parsed && typeof parsed.files === "object") {
			return parsed.files; // Record<key, { sha256: string, size: number }>
		}
	} catch (err) {
		if (err?.name !== "NoSuchKey" && err?.$metadata?.httpStatusCode !== 404) {
			console.warn("Could not read previous manifest, starting fresh:", err?.message ?? err);
		}
	}
	return {};
}

async function main() {
	const localFiles = walkAssets(ASSETS_DIR);
	console.log(`Found ${localFiles.length} managed static asset(s) in assets/.`);

	const { client, bucket, mediaBaseUrl } = await createR2Context();
	const [prevManifest, remoteKeys] = await Promise.all([
		readRemoteManifest(client, bucket),
		listAllKeys(client, bucket),
	]);

	const localByKey = new Map(localFiles.map((f) => [f.key, f]));

	// 1. Determine files to upload (new, sha256 changed, or missing in R2)
	const toUpload = localFiles.filter((f) => {
		if (force) return true;
		const remoteSize = remoteKeys.get(f.key);
		if (remoteSize === undefined || remoteSize !== f.size) return true;
		const prev = prevManifest[f.key];
		if (!prev || prev.sha256 !== f.sha256) return true;
		return false;
	});

	// 2. Determine files to delete:
	//    - Default: delete keys previously managed by assets/ that were removed locally
	//    - With --prune: also delete any legacy/unmanaged keys in R2 not present in assets/
	const toDeleteSet = new Set(
		Object.keys(prevManifest).filter((k) => !localByKey.has(k))
	);
	if (prune) {
		for (const key of remoteKeys.keys()) {
			if (key !== MANIFEST_KEY && !localByKey.has(key)) {
				toDeleteSet.add(key);
			}
		}
	}
	const toDelete = [...toDeleteSet];

	console.log(
		`Sync plan: upload ${toUpload.length}, delete ${toDelete.length}, unchanged ${localFiles.length - toUpload.length}${prune ? " [PRUNE]" : ""}${dryRun ? " [DRY RUN]" : ""}.`
	);

	if (dryRun) return;

	// Upload concurrently
	const concurrency = 8;
	let cursor = 0;
	let uploaded = 0;
	const failed = [];

	async function uploadWorker() {
		while (true) {
			const idx = cursor++;
			if (idx >= toUpload.length) break;
			const item = toUpload[idx];
			try {
				await uploadObject(
					client,
					bucket,
					item.key,
					item.buf,
					guessContentType(item.key)
				);
				uploaded++;
				console.log(`+ ${item.key}`);
			} catch (err) {
				failed.push({ op: "upload", key: item.key, error: String(err) });
				console.error(`Failed upload ${item.key}:`, err?.message ?? err);
			}
		}
	}

	await Promise.all(Array.from({ length: concurrency }, () => uploadWorker()));

	// Batch delete removed / pruned keys from R2 (up to 1000 keys per API call)
	let deleted = 0;
	const batchSize = 1000;
	for (let i = 0; i < toDelete.length; i += batchSize) {
		const chunk = toDelete.slice(i, i + batchSize);
		try {
			const res = await client.send(
				new DeleteObjectsCommand({
					Bucket: bucket,
					Delete: {
						Objects: chunk.map((Key) => ({ Key })),
						Quiet: false,
					},
				})
			);
			const deletedCount = res.Deleted?.length ?? 0;
			deleted += deletedCount;
			if (chunk.length <= 20) {
				for (const item of res.Deleted ?? []) {
					if (item.Key) console.log(`- ${item.Key}`);
				}
			} else {
				console.log(`- Batch deleted ${deletedCount} object(s) from R2.`);
			}
			for (const err of res.Errors ?? []) {
				failed.push({ op: "delete", key: err.Key, error: `${err.Code}: ${err.Message}` });
				console.error(`Failed delete ${err.Key}: ${err.Code} ${err.Message}`);
			}
		} catch (err) {
			for (const key of chunk) {
				failed.push({ op: "delete", key, error: String(err) });
			}
			console.error("Failed batch delete:", err?.message ?? err);
		}
	}

	if (failed.length > 0) {
		console.error(`Completed with ${failed.length} error(s). Manifest NOT updated.`);
		process.exit(1);
	}

	const manifestChanged =
		uploaded > 0 ||
		deleted > 0 ||
		Object.keys(prevManifest).length !== localFiles.length ||
		localFiles.some((f) => prevManifest[f.key]?.sha256 !== f.sha256);

	if (manifestChanged) {
		const nextManifest = {
			updatedAt: new Date().toISOString(),
			files: Object.fromEntries(
				localFiles.map((f) => [f.key, { sha256: f.sha256, size: f.size }])
			),
		};
		await uploadObject(
			client,
			bucket,
			MANIFEST_KEY,
			Buffer.from(JSON.stringify(nextManifest, null, 2), "utf8"),
			"application/json; charset=utf-8"
		);
	}

	console.log(
		`Synced assets/ -> R2 "${bucket}" (${mediaBaseUrl}): uploaded ${uploaded}, deleted ${deleted}, total managed ${localFiles.length}.`
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
