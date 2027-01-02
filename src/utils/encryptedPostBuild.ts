import fs from "node:fs";
import path from "node:path";
import { createMarkdownProcessor, type MarkdownRenderer } from "@astrojs/markdown-remark";
import rehypeShiki from "@shikijs/rehype";
import {
	transformerNotationDiff,
	transformerNotationHighlight,
} from "@shikijs/transformers";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import remarkMath from "remark-math";
import { rehypeRewriteUrl } from "../markdownPlugins";
import {
	decryptSourceWithBuildKey,
	encryptRenderedPost,
	parseDualEnvelopeBlock,
	type RenderedEncryptedEnvelope,
} from "./postCrypto";

let cachedPrivateKey: string | null | undefined;
let cachedProcessorPromise: Promise<MarkdownRenderer> | null = null;

function readEnvFileVar(filePath: string, key: string): string | null {
	if (!fs.existsSync(filePath)) return null;
	const raw = fs.readFileSync(filePath, "utf8");
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1) continue;
		if (trimmed.slice(0, eq).trim() !== key) continue;
		let val = trimmed.slice(eq + 1).trim();
		if (
			(val.startsWith('"') && val.endsWith('"')) ||
			(val.startsWith("'") && val.endsWith("'"))
		) {
			val = val.slice(1, -1);
		}
		return val.trim() || null;
	}
	return null;
}

function resolveBuildPrivateKey(): string | null {
	if (cachedPrivateKey !== undefined) return cachedPrivateKey;
	const fromEnv = process.env.POST_BUILD_PRIVATE_KEY?.trim();
	if (fromEnv) {
		cachedPrivateKey = fromEnv;
		return cachedPrivateKey;
	}
	const cwd = process.cwd();
	const fromDevVars =
		readEnvFileVar(path.join(cwd, ".dev.vars"), "POST_BUILD_PRIVATE_KEY") ??
		readEnvFileVar(path.join(cwd, ".env"), "POST_BUILD_PRIVATE_KEY");
	cachedPrivateKey = fromDevVars ?? null;
	return cachedPrivateKey;
}

function getMarkdownProcessor(): Promise<MarkdownRenderer> {
	if (!cachedProcessorPromise) {
		cachedProcessorPromise = createMarkdownProcessor({
			syntaxHighlight: false,
			remarkPlugins: [remarkMath],
			rehypePlugins: [
				[
					rehypeShiki,
					{
						themes: {
							light: "vitesse-light",
							dark: "vitesse-dark",
						},
						transformers: [
							transformerNotationDiff(),
							transformerNotationHighlight(),
						],
					},
				],
				rehypeKatex,
				rehypeRewriteUrl,
				rehypeSlug,
				[rehypeAutolinkHeadings, { behavior: "prepend" }],
			],
		});
	}
	return cachedProcessorPromise;
}

/**
 * Build-time pipeline for encrypted posts:
 * 1. Unwrap dual-envelope source with POST_BUILD_PRIVATE_KEY
 * 2. Compile Markdown via Astro's native Shiki/KaTeX/rehype processor
 * 3. Re-encrypt compiled `{ html, headings }` with Argon2id(password) + AES-256-GCM
 */
export async function compileEncryptedPostForBuild(
	postId: string,
	rawBody: string,
): Promise<RenderedEncryptedEnvelope | null> {
	const sourceEnvelope = parseDualEnvelopeBlock(rawBody);
	if (!sourceEnvelope) {
		console.warn(`[encrypted-post] ${postId}: 未检测到有效的加密块`);
		return null;
	}

	const privateKey = resolveBuildPrivateKey();
	if (!privateKey) {
		const msg = `[encrypted-post] ${postId}: 缺少 POST_BUILD_PRIVATE_KEY 环境变量，无法构建加密文章`;
		if (process.env.CF_PAGES || process.env.CI) {
			throw new Error(msg);
		}
		console.warn(msg);
		return null;
	}

	const { password, markdown } = await decryptSourceWithBuildKey(
		sourceEnvelope,
		privateKey,
		postId,
	);
	const processor = await getMarkdownProcessor();
	const { code: html, metadata } = await processor.render(markdown);
	const headings = (metadata.headings ?? []).map((h) => ({
		depth: h.depth,
		slug: h.slug,
		text: h.text,
	}));

	return encryptRenderedPost(html, headings, password, postId);
}
