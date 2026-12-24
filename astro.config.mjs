// @ts-check
import { defineConfig } from "astro/config";

import { unified } from "@astrojs/markdown-remark";
import sitemap from "@astrojs/sitemap";
import svelte from "@astrojs/svelte";
import icons from "unplugin-icons/vite";
import tailwindcss from "@tailwindcss/vite";

import remarkFrontmatter from "remark-frontmatter";
import rehypeShiki from "@shikijs/rehype";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import rehypeSlug from "rehype-slug";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import { rehypeRewriteUrl } from "./src/markdownPlugins";

import { transformerNotationDiff, transformerNotationHighlight } from "@shikijs/transformers";

const icoAstro = /** @type {any} */ (icons({ compiler: "astro" }));
const icoSv = /** @type {any} */ (icons({ compiler: "svelte" }));

/**
 * Invoke either function-style or Vite 8 object-style (`{ filter, handler }`) load hook.
 * @param {any} plugin
 * @param {any} ctx
 * @param {string} id
 */
function invokeLoad(plugin, ctx, id) {
	const hook = plugin?.load;
	if (typeof hook === "function") return hook.call(ctx, id);
	if (hook && typeof hook.handler === "function") return hook.handler.call(ctx, id);
	return null;
}

// https://astro.build/config
export default defineConfig({
	site: "https://new-blog.imken.moe",
	integrations: [sitemap(), svelte()],
	markdown: {
		syntaxHighlight: false,
		processor: unified({
			remarkPlugins: [[remarkFrontmatter, ["toml", "yaml"]], remarkMath],
			rehypePlugins: [
				[
					rehypeShiki,
					{
						themes: {
							light: "vitesse-light",
							dark: "vitesse-dark",
						},
						transformers: [transformerNotationDiff(), transformerNotationHighlight()],
					},
				],
				rehypeKatex,
				rehypeRewriteUrl,
				rehypeSlug,
				[rehypeAutolinkHeadings, { behavior: "prepend" }],
			],
		}),
	},
	vite: {
		plugins: [
			tailwindcss(),
			{
				...icoSv,
				name: "unplugin-icon-autofit",
				load: {
					filter: icoSv?.load?.filter,
					/** @param {string} id */
					async handler(id) {
						return await invokeLoad(
							id.endsWith(".svelte") ? icoSv : icoAstro,
							this,
							id
						);
					},
				},
			},
		],
	},
});
