import fs from "node:fs";
import path from "node:path";
import {
	createR2Context,
	guessContentType,
	listAllKeys,
	uploadObject,
} from "./r2-client.mjs";

const args = process.argv.slice(2);
const force = args.includes("--force");
const dryRun = args.includes("--dry-run");
const dirArg = args.find((a) => !a.startsWith("--")) || ".old/r2-uploads";
const rootDir = path.resolve(process.cwd(), dirArg);

if (!fs.existsSync(rootDir)) {
	console.error(`Source directory not found: ${rootDir}`);
	process.exit(1);
}

function walkFiles(dir, baseDir = dir) {
	const out = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...walkFiles(fullPath, baseDir));
		} else if (entry.isFile()) {
			const rel = path.relative(baseDir, fullPath).split(path.sep).join("/");
			out.push({ fullPath, key: rel, size: fs.statSync(fullPath).size });
		}
	}
	return out;
}

async function main() {
	const files = walkFiles(rootDir);
	console.log(`Found ${files.length} local files in ${rootDir}`);

	const { client, bucket, mediaBaseUrl } = await createR2Context();
	const existing = force ? new Map() : await listAllKeys(client, bucket);
	console.log(`Bucket "${bucket}" currently has ${existing.size} object(s).`);

	const toUpload = files.filter((f) => {
		if (force) return true;
		const remoteSize = existing.get(f.key);
		return remoteSize === undefined || remoteSize !== f.size;
	});

	const skipped = files.length - toUpload.length;
	console.log(
		`Plan: upload ${toUpload.length} file(s), skip ${skipped} unchanged file(s)${dryRun ? " [DRY RUN]" : ""}.`
	);

	if (dryRun || toUpload.length === 0) return;

	const concurrency = 8;
	let cursor = 0;
	let uploaded = 0;
	const failed = [];

	async function worker() {
		while (true) {
			const idx = cursor++;
			if (idx >= toUpload.length) break;
			const item = toUpload[idx];
			try {
				const body = fs.readFileSync(item.fullPath);
				const contentType = guessContentType(item.key);
				await uploadObject(client, bucket, item.key, body, contentType);
				uploaded++;
				if (uploaded % 50 === 0 || uploaded === toUpload.length) {
					console.log(`Uploaded ${uploaded}/${toUpload.length}...`);
				}
			} catch (err) {
				failed.push({ key: item.key, error: String(err) });
				console.error(`Failed ${item.key}:`, err?.message ?? err);
			}
		}
	}

	await Promise.all(Array.from({ length: concurrency }, () => worker()));

	console.log(
		`Done! Uploaded: ${uploaded}, Skipped: ${skipped}, Failed: ${failed.length}.`
	);
	console.log(`Public base URL: ${mediaBaseUrl}`);
	if (failed.length > 0) {
		process.exitCode = 1;
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
