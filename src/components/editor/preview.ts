import katex from "katex";
import { MEDIA_BASE_URL } from "../../consts";
import type { ParsedFrontmatter } from "./types";

export interface RenderedMarkdown {
	frontmatter: ParsedFrontmatter;
	bodyStartLine: number;
	html: string;
}

export interface RenderedHeading {
	depth: number;
	slug: string;
	text: string;
}

function unquoteYaml(val: string): string {
	const trimmed = val.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'");
	}
	return trimmed;
}

function parseInlineYamlArray(val: string): string[] {
	const inner = val.trim().slice(1, -1).trim();
	if (!inner) return [];
	const items: string[] = [];
	let current = "";
	let quote: '"' | "'" | null = null;

	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i];
		if (quote) {
			if (ch === "\\" && i + 1 < inner.length) {
				current += inner[++i];
			} else if (ch === quote) {
				quote = null;
			} else {
				current += ch;
			}
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === ",") {
			if (current.trim()) items.push(unquoteYaml(current));
			current = "";
		} else {
			current += ch;
		}
	}
	if (current.trim()) items.push(unquoteYaml(current));
	return items;
}

export function parseFrontmatter(source: string): {
	frontmatter: ParsedFrontmatter;
	body: string;
	bodyStartLine: number;
} {
	const empty: ParsedFrontmatter = {
		tags: [],
		categories: [],
		draft: false,
		hasFrontmatter: false,
	};

	const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	if (!match) {
		return { frontmatter: empty, body: source, bodyStartLine: 1 };
	}

	const yamlBlock = match[1];
	const body = source.slice(match[0].length);
	const bodyStartLine = match[0].split(/\r?\n/).length;
	const fm: ParsedFrontmatter = {
		tags: [],
		categories: [],
		draft: false,
		hasFrontmatter: true,
	};

	const lines = yamlBlock.split(/\r?\n/);
	let currentListKey: "tags" | "categories" | null = null;
	let inSeries = false;

	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;

		// Nested series property
		if (inSeries && /^\s{2,}/.test(rawLine)) {
			const sub = trimmed.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
			if (sub) {
				fm.series ??= {};
				const [, k, v] = sub;
				if (k === "name") fm.series.name = unquoteYaml(v);
				else if (k === "description") fm.series.description = unquoteYaml(v);
				else if (k === "slug") fm.series.slug = unquoteYaml(v);
				else if (k === "order") fm.series.order = Number(v) || 0;
			}
			continue;
		}

		// Multi-line YAML array item
		if (currentListKey && /^-\s+/.test(trimmed)) {
			fm[currentListKey].push(unquoteYaml(trimmed.replace(/^-\s+/, "")));
			continue;
		}

		currentListKey = null;
		inSeries = false;

		const kv = trimmed.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
		if (!kv) continue;

		const key = kv[1];
		const val = kv[2].trim();

		switch (key) {
			case "title":
				fm.title = unquoteYaml(val);
				break;
			case "description":
				fm.description = unquoteYaml(val);
				break;
			case "date":
				fm.date = unquoteYaml(val);
				break;
			case "updatedDate":
				fm.updatedDate = unquoteYaml(val);
				break;
			case "header":
				fm.header = unquoteYaml(val);
				break;
			case "priority":
				fm.priority = Number(val) || 0;
				break;
			case "draft":
				fm.draft = val.toLowerCase() === "true";
				break;
			case "encrypted":
				fm.encrypted = val.toLowerCase() === "true";
				break;
			case "tags":
			case "categories":
				if (val.startsWith("[") && val.endsWith("]")) {
					fm[key] = parseInlineYamlArray(val);
				} else if (!val) {
					currentListKey = key;
				}
				break;
			case "series":
				inSeries = true;
				fm.series = {};
				break;
		}
	}

	return { frontmatter: fm, body, bodyStartLine };
}

export function resolvePreviewUrl(
	rawUrl: string,
	localAssetMap?: ReadonlyMap<string, string>,
): string {
	const url = rawUrl.trim();
	if (!url) return "";

	if (localAssetMap) {
		if (localAssetMap.has(url)) return localAssetMap.get(url)!;
		const normalized = url.replace(/^(?:\.\.\/|\.\/)+/, "/");
		if (localAssetMap.has(normalized)) return localAssetMap.get(normalized)!;
		const withLeadingSlash = url.startsWith("/") ? url : `/${url}`;
		if (localAssetMap.has(withLeadingSlash)) return localAssetMap.get(withLeadingSlash)!;
	}

	if (url.startsWith("media://")) {
		const path = url.slice("media://".length).replace(/^\/+/, "");
		return `${MEDIA_BASE_URL}/${path}`;
	}

	return url;
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function escapeAttr(text: string): string {
	return escapeHtml(text);
}

function renderKatexSafe(tex: string, displayMode: boolean): string {
	try {
		return katex.renderToString(tex.trim(), {
			displayMode,
			throwOnError: false,
			strict: false,
		});
	} catch {
		return `<code>${escapeHtml(tex)}</code>`;
	}
}

function slugify(text: string): string {
	return text
		.toLowerCase()
		.replace(/<[^>]+>/g, "")
		.replace(/[^\p{L}\p{N}\s-]/gu, "")
		.trim()
		.replace(/\s+/g, "-");
}

function renderInline(
	text: string,
	localAssetMap?: ReadonlyMap<string, string>,
): string {
	const tokens: string[] = [];
	const stash = (html: string): string => {
		const idx = tokens.length;
		tokens.push(html);
		return `\u0000T${idx}\u0000`;
	};

	let out = text;

	// 1. Protect inline code spans (`...` or ``...``)
	out = out.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _ticks, code: string) => {
		return stash(`<code>${escapeHtml(code.trim())}</code>`);
	});

	// 2. Protect display math $$...$$ inline
	out = out.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => {
		return stash(`<div class="katex-block">${renderKatexSafe(tex, true)}</div>`);
	});

	// 3. Protect inline math $...$ (avoid matching currency like $5 or trailing space)
	out = out.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g, (_m, tex: string) => {
		return stash(renderKatexSafe(tex, false));
	});

	// 4. Protect safe inline HTML tags (like <span class="spoiler">, <br>, <kbd>, <sub>, <sup>, <mark>, <del>, <ins>, <ruby>, <rt>, <rp>)
	out = out.replace(
		/<(\/?)(span|br|kbd|sub|sup|mark|del|ins|ruby|rt|rp|small|abbr|details|summary)(\s[^<>]*)?(\/?)>/gi,
		(match) => stash(match),
	);

	// 5. Images: ![alt](url "title")
	out = out.replace(
		/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"([^"]*)")?\s*\)/g,
		(_m, alt: string, url: string, title?: string) => {
			const resolved = resolvePreviewUrl(url, localAssetMap);
			const titleAttr = title ? ` title="${escapeAttr(title)}"` : "";
			return stash(
				`<img src="${escapeAttr(resolved)}" alt="${escapeAttr(alt)}" loading="lazy"${titleAttr} />`,
			);
		},
	);

	// 6. Links: [text](url "title")
	out = out.replace(
		/\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"([^"]*)")?\s*\)/g,
		(_m, label: string, url: string, title?: string) => {
			const resolved = resolvePreviewUrl(url, localAssetMap);
			const titleAttr = title ? ` title="${escapeAttr(title)}"` : "";
			const isExternal = /^https?:\/\//i.test(resolved);
			const extAttrs = isExternal ? ' target="_blank" rel="noreferrer noopener"' : "";
			return stash(
				`<a href="${escapeAttr(resolved)}"${titleAttr}${extAttrs}>${renderInline(label, localAssetMap)}</a>`,
			);
		},
	);

	// 7. Autolinks: <https://...>
	out = out.replace(/<(https?:\/\/[^\s<>]+)>/g, (_m, url: string) => {
		return stash(
			`<a href="${escapeAttr(url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(url)}</a>`,
		);
	});

	// 8. Escape any remaining raw HTML characters
	out = escapeHtml(out);

	// 9. Emphasis / Strong / Strikethrough
	out = out.replace(/\*\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*\*/g, "<strong><em>$1</em></strong>");
	out = out.replace(/\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*/g, "<strong>$1</strong>");
	out = out.replace(/__([^\s_](?:[\s\S]*?[^\s_])?)__/g, "<strong>$1</strong>");
	out = out.replace(/(?<!\*)\*([^\s*](?:[^*]*?[^\s*])?)\*(?!\*)/g, "<em>$1</em>");
	out = out.replace(/(?<!\w)_([^\s_](?:[^_]*?[^\s_])?)_(?!\w)/g, "<em>$1</em>");
	out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");

	// 10. Hard line breaks (two trailing spaces)
	out = out.replace(/  \n/g, "<br />\n");

	// Restore stashed tokens (potentially nested once)
	for (let pass = 0; pass < 3; pass++) {
		if (!out.includes("\u0000T")) break;
		out = out.replace(/\u0000T(\d+)\u0000/g, (_m, idxStr: string) => {
			return tokens[Number(idxStr)] ?? "";
		});
	}

	return out;
}

function splitTableRow(line: string): string[] {
	let trimmed = line.trim();
	if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
	if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
	return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.includes("-")) return false;
	const cells = splitTableRow(trimmed);
	return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function getColumnAlignments(line: string): Array<"left" | "center" | "right" | undefined> {
	return splitTableRow(line).map((cell) => {
		const left = cell.startsWith(":");
		const right = cell.endsWith(":");
		if (left && right) return "center";
		if (right) return "right";
		if (left) return "left";
		return undefined;
	});
}

function renderBlocks(
	markdown: string,
	localAssetMap?: ReadonlyMap<string, string>,
	baseLine = 1,
	emitLineAttrs = true,
): string {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const htmlParts: string[] = [];
	const lineAttr = (idx: number) =>
		emitLineAttrs ? ` data-source-line="${baseLine + idx}"` : "";
	let i = 0;

	while (i < lines.length) {
		const line = lines[i];

		// Blank line
		if (!line.trim()) {
			i++;
			continue;
		}

		const startIdx = i;

		// Fenced code block (``` or ~~~)
		const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
		if (fenceMatch) {
			const fenceChar = fenceMatch[2][0];
			const fenceLen = fenceMatch[2].length;
			const lang = fenceMatch[3].trim().split(/\s+/)[0] || "";
			const codeLines: string[] = [];
			i++;
			while (i < lines.length) {
				const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
				if (closeRe.test(lines[i])) {
					i++;
					break;
				}
				codeLines.push(lines[i]);
				i++;
			}
			const langBadge = lang
				? `<div class="preview-code-lang">${escapeHtml(lang)}</div>`
				: "";
			htmlParts.push(
				`<div class="preview-code-wrap"${lineAttr(startIdx)}>${langBadge}<pre><code class="${lang ? `language-${escapeAttr(lang)}` : ""}">${escapeHtml(codeLines.join("\n"))}</code></pre></div>`,
			);
			continue;
		}

		// Multi-line display math block $$ ... $$
		if (/^\s*\$\$\s*$/.test(line)) {
			const mathLines: string[] = [];
			i++;
			while (i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) {
				mathLines.push(lines[i]);
				i++;
			}
			if (i < lines.length) i++;
			htmlParts.push(`<div class="katex-block"${lineAttr(startIdx)}>${renderKatexSafe(mathLines.join("\n"), true)}</div>`);
			continue;
		}

		// Single-line display math $$ ... $$
		const singleMath = line.match(/^\s*\$\$(.+)\$\$\s*$/);
		if (singleMath) {
			htmlParts.push(`<div class="katex-block"${lineAttr(startIdx)}>${renderKatexSafe(singleMath[1], true)}</div>`);
			i++;
			continue;
		}

		// ATX Heading (# .. ######)
		const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
		if (headingMatch) {
			const level = headingMatch[1].length;
			const rawHeading = headingMatch[2];
			const id = slugify(rawHeading);
			htmlParts.push(
				`<h${level}${id ? ` id="${escapeAttr(id)}"` : ""}${lineAttr(startIdx)}>${renderInline(rawHeading, localAssetMap)}</h${level}>`,
			);
			i++;
			continue;
		}

		// Horizontal rule
		if (/^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
			htmlParts.push(`<hr${lineAttr(startIdx)} />`);
			i++;
			continue;
		}

		// Blockquote
		if (/^\s*>/.test(line)) {
			const quoteLines: string[] = [];
			while (i < lines.length && (/^\s*>/.test(lines[i]) || (lines[i].trim() !== "" && quoteLines.length > 0 && !/^(?:#{1,6}\s|```|~~~|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[i])))) {
				quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
				i++;
			}
			htmlParts.push(`<blockquote${lineAttr(startIdx)}>${renderBlocks(quoteLines.join("\n"), localAssetMap, baseLine + startIdx, false)}</blockquote>`);
			continue;
		}

		// GFM Table
		if (
			line.includes("|") &&
			i + 1 < lines.length &&
			isTableSeparator(lines[i + 1])
		) {
			const headers = splitTableRow(line);
			const aligns = getColumnAlignments(lines[i + 1]);
			i += 2;
			const bodyRows: string[][] = [];
			while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
				bodyRows.push(splitTableRow(lines[i]));
				i++;
			}

			const ths = headers
				.map((cell, idx) => {
					const align = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "";
					return `<th${align}>${renderInline(cell, localAssetMap)}</th>`;
				})
				.join("");

			const trs = bodyRows
				.map((row) => {
					const tds = headers
						.map((_h, idx) => {
							const align = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "";
							return `<td${align}>${renderInline(row[idx] ?? "", localAssetMap)}</td>`;
						})
						.join("");
					return `<tr>${tds}</tr>`;
				})
				.join("");

			htmlParts.push(
				`<div class="preview-table-wrap"${lineAttr(startIdx)}><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`,
			);
			continue;
		}

		// Unordered or ordered list
		const listStart = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
		if (listStart) {
			const isOrdered = /\d+\./.test(listStart[2]);
			const tag = isOrdered ? "ol" : "ul";
			const items: string[] = [];

			while (i < lines.length) {
				const itemLineIdx = i;
				const itemMatch = lines[i].match(
					isOrdered ? /^(\s*)\d+\.\s+(.*)$/ : /^(\s*)[-*+]\s+(.*)$/,
				);
				if (!itemMatch) break;

				let itemContent = itemMatch[2];
				i++;

				// Collect indented continuation lines
				while (
					i < lines.length &&
					lines[i].trim() !== "" &&
					!/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]) &&
					/^\s{2,}/.test(lines[i])
				) {
					itemContent += "\n" + lines[i].trim();
					i++;
				}

				// Task list support
				const taskMatch = itemContent.match(/^\[([ xX])\]\s+([\s\S]*)$/);
				if (taskMatch) {
					const checked = taskMatch[1].toLowerCase() === "x";
					items.push(
						`<li class="task-list-item"${lineAttr(itemLineIdx)}><input type="checkbox" disabled${checked ? " checked" : ""} /> <span>${renderInline(taskMatch[2], localAssetMap)}</span></li>`,
					);
				} else {
					items.push(`<li${lineAttr(itemLineIdx)}>${renderInline(itemContent, localAssetMap)}</li>`);
				}
			}

			htmlParts.push(`<${tag}${lineAttr(startIdx)}>${items.join("")}</${tag}>`);
			continue;
		}

		// Safe standalone HTML block like <details>...</details>
		if (/^\s*<\/?(?:details|summary|div|figure|figcaption)\b/i.test(line)) {
			htmlParts.push(line);
			i++;
			continue;
		}

		// Paragraph: gather until blank line or block starter
		const paraLines: string[] = [line];
		i++;
		while (
			i < lines.length &&
			lines[i].trim() !== "" &&
			!/^(?:#{1,6}\s|```|~~~|\s*>|\s*\$\$|\s*(?:[-*+]|\d+\.)\s+|\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$)/.test(
				lines[i],
			)
		) {
			// Stop if next line starts a table
			if (lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
				break;
			}
			paraLines.push(lines[i]);
			i++;
		}

		htmlParts.push(`<p${lineAttr(startIdx)}>${renderInline(paraLines.join("\n"), localAssetMap)}</p>`);
	}

	return htmlParts.join("\n");
}

const DISALLOWED_TAGS = new Set([
	"script",
	"iframe",
	"object",
	"embed",
	"form",
	"style",
	"link",
	"meta",
	"base",
	"template",
]);

function isSafeUrl(url: string): boolean {
	const trimmed = url.trim().toLowerCase().replace(/[\u0000-\u0020]+/g, "");
	if (
		trimmed.startsWith("javascript:") ||
		trimmed.startsWith("vbscript:") ||
		(trimmed.startsWith("data:") && !trimmed.startsWith("data:image/"))
	) {
		return false;
	}
	return true;
}

/**
 * DOM-based HTML sanitizer to ensure preview HTML can never execute scripts or event handlers.
 */
export function sanitizePreviewHtml(dirtyHtml: string): string {
	if (typeof window === "undefined" || typeof DOMParser === "undefined") {
		return dirtyHtml.replace(/<script[\s\S]*?<\/script>/gi, "");
	}

	const parser = new DOMParser();
	const doc = parser.parseFromString(dirtyHtml, "text/html");

	const walk = (node: Element) => {
		const children = Array.from(node.children);
		for (const el of children) {
			const tag = el.tagName.toLowerCase();
			if (DISALLOWED_TAGS.has(tag)) {
				el.remove();
				continue;
			}

			for (const attr of Array.from(el.attributes)) {
				const name = attr.name.toLowerCase();
				if (name.startsWith("on") || name === "srcdoc") {
					el.removeAttribute(attr.name);
					continue;
				}
				if ((name === "href" || name === "src" || name === "xlink:href") && !isSafeUrl(attr.value)) {
					el.removeAttribute(attr.name);
				}
			}

			walk(el);
		}
	};

	walk(doc.body);
	return doc.body.innerHTML;
}

export function renderMarkdownPreview(
	source: string,
	localAssetMap?: ReadonlyMap<string, string>,
): RenderedMarkdown {
	const { frontmatter, body, bodyStartLine } = parseFrontmatter(source);
	const rawHtml = renderBlocks(body, localAssetMap, bodyStartLine, true);
	const html = sanitizePreviewHtml(rawHtml);
	return { frontmatter, bodyStartLine, html };
}

/**
 * Render decrypted Markdown for the public blog article view:
 * - Sanitized HTML (KaTeX, media:// rewrite, tables, code blocks, links)
 * - Deduplicated heading IDs with blog-matching `#` anchor links
 * - Extracted TOC headings list for SideBar.svelte
 */
export function renderDecryptedPostHtml(markdown: string): {
	html: string;
	headings: RenderedHeading[];
} {
	const rawHtml = renderBlocks(markdown, undefined, 1, false);
	const cleanHtml = sanitizePreviewHtml(rawHtml);

	if (typeof window === "undefined" || typeof DOMParser === "undefined") {
		return { html: cleanHtml, headings: [] };
	}

	const parser = new DOMParser();
	const doc = parser.parseFromString(cleanHtml, "text/html");
	const headings: RenderedHeading[] = [];
	const usedSlugs = new Map<string, number>();

	for (const el of Array.from(doc.body.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
		const depth = Number(el.tagName.slice(1));
		const text = (el.textContent || "").trim();
		const baseSlug = el.getAttribute("id") || slugify(text) || `section-${headings.length + 1}`;
		const count = usedSlugs.get(baseSlug) || 0;
		usedSlugs.set(baseSlug, count + 1);
		const finalSlug = count === 0 ? baseSlug : `${baseSlug}-${count}`;

		el.setAttribute("id", finalSlug);
		headings.push({ depth, slug: finalSlug, text });

		// Prepend matching `#` autolink anchor (styled by BlogPost.astro .icon.icon-link)
		const anchor = doc.createElement("a");
		anchor.setAttribute("aria-hidden", "true");
		anchor.setAttribute("tabindex", "-1");
		anchor.setAttribute("href", `#${finalSlug}`);
		const icon = doc.createElement("span");
		icon.className = "icon icon-link";
		anchor.appendChild(icon);
		el.insertBefore(anchor, el.firstChild);
	}

	// Ensure external links open safely in new tab like rehypeRewriteUrl
	for (const a of Array.from(doc.body.querySelectorAll("a[href]"))) {
		const href = a.getAttribute("href") || "";
		if (/^https?:\/\//i.test(href)) {
			a.setAttribute("target", "_blank");
			a.setAttribute("rel", "noreferrer noopener");
		}
	}

	for (const img of Array.from(doc.body.querySelectorAll("img"))) {
		if (!img.hasAttribute("loading")) {
			img.setAttribute("loading", "lazy");
		}
	}

	return { html: doc.body.innerHTML, headings };
}
