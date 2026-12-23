import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
	createR2Context,
	guessContentType,
	listAllKeys,
	uploadObject,
} from "./r2-client.mjs";

const UPLOADS_DIR = path.resolve(process.cwd(), "_uploads");
const ASSETS_DIR = path.resolve(process.cwd(), "assets");
const BLOG_DIR = path.resolve(process.cwd(), "src/content/blog");
const IGNORE_FILES = new Set([".gitkeep", "README.md", ".DS_Store", "Thumbs.db"]);
const CONVERT_TO_WEBP_EXTS = new Set([
	".png",
	".jpg",
	".jpeg",
	".webp",
	".avif",
	".tiff",
	".tif",
	".bmp",
]);

function walkFiles(dir, baseDir = dir) {
	if (!fs.existsSync(dir)) return [];
	const out = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...walkFiles(fullPath, baseDir));
		} else if (entry.isFile() && !IGNORE_FILES.has(entry.name)) {
			const rel = path.relative(baseDir, fullPath).split(path.sep).join("/");
			out.push({ fullPath, rel });
		}
	}
	return out;
}

function pruneEmptyDirs(dir, keepRoot = true) {
	if (!fs.existsSync(dir)) return;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			pruneEmptyDirs(path.join(dir, entry.name), false);
		}
	}
	if (!keepRoot && fs.readdirSync(dir).length === 0) {
		fs.rmdirSync(dir);
	}
}

function getYearMonthShanghai() {
	const now = new Date(Date.now() + 8 * 3600 * 1000);
	const yyyy = String(now.getUTCFullYear());
	const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
	return { yyyy, mm };
}

function escapeRegExp(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildReplacementPatterns(relPath) {
	const encoded = relPath
		.split("/")
		.map((s) => encodeURIComponent(s))
		.join("/");
	const variants = new Set([relPath, encoded]);
	const regexes = [];
	for (const v of variants) {
		// Matches /_uploads/foo.png, ./_uploads/foo.png, ../../_uploads/foo.png, _uploads/foo.png
		regexes.push(
			new RegExp(`(?:(?:\\.\\.\\/)+|\\.\\/|\\/)?_uploads\\/${escapeRegExp(v)}`, "g")
		);
	}
	return regexes;
}

async function main() {
	const pending = walkFiles(UPLOADS_DIR);
	if (pending.length === 0) {
		console.log("No pending files in _uploads/. Nothing to do.");
		return;
	}

	console.log(`Processing ${pending.length} file(s) from _uploads/...`);
	const { client, bucket, mediaBaseUrl } = await createR2Context();
	const { yyyy, mm } = getYearMonthShanghai();
	const prefix = `uploads/${yyyy}/${mm}/`;
	const existingKeys = await listAllKeys(client, bucket, prefix);

	const replacements = []; // { rel, url, fullPath }

	for (const item of pending) {
		const origExt = path.extname(item.rel).toLowerCase();
		const rawBuf = fs.readFileSync(item.fullPath);

		let finalBuf = rawBuf;
		let finalExt = origExt || ".bin";

		if (CONVERT_TO_WEBP_EXTS.has(origExt)) {
			finalBuf = await sharp(rawBuf)
				.rotate()
				.webp({ quality: 84, effort: 5 })
				.toBuffer();
			finalExt = ".webp";
		}

		const hash = crypto
			.createHash("sha256")
			.update(finalBuf)
			.digest("hex")
			.slice(0, 12);
		const key = `${prefix}${hash}${finalExt}`;
		const publicUrl = `${mediaBaseUrl}/${key}`;

		if (existingKeys.has(key)) {
			console.log(`Already in R2 (dedup): ${item.rel} -> ${publicUrl}`);
		} else {
			await uploadObject(
				client,
				bucket,
				key,
				finalBuf,
				guessContentType(`file${finalExt}`)
			);
			existingKeys.set(key, finalBuf.length);
			console.log(
				`Uploaded: ${item.rel} (${rawBuf.length}B -> ${finalBuf.length}B) -> ${publicUrl}`
			);
		}

		// Keep repo assets/ in sync with R2
		const assetDest = path.join(ASSETS_DIR, key);
		fs.mkdirSync(path.dirname(assetDest), { recursive: true });
		fs.writeFileSync(assetDest, finalBuf);

		replacements.push({
			rel: item.rel,
			url: publicUrl,
			fullPath: item.fullPath,
		});
	}

	// Rewrite references across src/content/blog/**/*.{md,mdx}
	const mdFiles = walkFiles(BLOG_DIR).filter((f) => /\.(md|mdx)$/i.test(f.rel));
	let updatedPosts = 0;
	let totalUrlReplacements = 0;

	for (const md of mdFiles) {
		let content = fs.readFileSync(md.fullPath, "utf8");
		let changed = false;
		for (const rep of replacements) {
			for (const re of buildReplacementPatterns(rep.rel)) {
				const next = content.replace(re, () => {
					changed = true;
					totalUrlReplacements++;
					return rep.url;
				});
				content = next;
			}
		}
		if (changed) {
			fs.writeFileSync(md.fullPath, content, "utf8");
			updatedPosts++;
			console.log(`Updated Markdown references in ${md.rel}`);
		}
	}

	// Remove uploaded source files from _uploads/
	for (const rep of replacements) {
		fs.unlinkSync(rep.fullPath);
	}
	pruneEmptyDirs(UPLOADS_DIR, true);

	console.log(
		`Finished! Processed ${replacements.length} file(s), rewrote ${totalUrlReplacements} reference(s) across ${updatedPosts} post(s).`
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
