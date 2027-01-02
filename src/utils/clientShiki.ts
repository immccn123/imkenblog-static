import type { HighlighterCore, LanguageInput } from "shiki/core";

const LANG_LOADERS: Record<string, () => Promise<{ default: LanguageInput }>> = {
	typescript: () => import("shiki/langs/typescript.mjs"),
	javascript: () => import("shiki/langs/javascript.mjs"),
	tsx: () => import("shiki/langs/tsx.mjs"),
	jsx: () => import("shiki/langs/jsx.mjs"),
	cpp: () => import("shiki/langs/cpp.mjs"),
	c: () => import("shiki/langs/c.mjs"),
	rust: () => import("shiki/langs/rust.mjs"),
	python: () => import("shiki/langs/python.mjs"),
	bash: () => import("shiki/langs/bash.mjs"),
	html: () => import("shiki/langs/html.mjs"),
	css: () => import("shiki/langs/css.mjs"),
	json: () => import("shiki/langs/json.mjs"),
	yaml: () => import("shiki/langs/yaml.mjs"),
	toml: () => import("shiki/langs/toml.mjs"),
	sql: () => import("shiki/langs/sql.mjs"),
	markdown: () => import("shiki/langs/markdown.mjs"),
	astro: () => import("shiki/langs/astro.mjs"),
	svelte: () => import("shiki/langs/svelte.mjs"),
	go: () => import("shiki/langs/go.mjs"),
	java: () => import("shiki/langs/java.mjs"),
	perl: () => import("shiki/langs/perl.mjs"),
	diff: () => import("shiki/langs/diff.mjs"),
	nginx: () => import("shiki/langs/nginx.mjs"),
	ini: () => import("shiki/langs/ini.mjs"),
	xml: () => import("shiki/langs/xml.mjs"),
	powershell: () => import("shiki/langs/powershell.mjs"),
	dockerfile: () => import("shiki/langs/docker.mjs"),
};

const LANG_ALIASES: Record<string, string> = {
	ts: "typescript",
	mts: "typescript",
	cts: "typescript",
	js: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	"c++": "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	h: "c",
	rs: "rust",
	py: "python",
	sh: "bash",
	shell: "bash",
	zsh: "bash",
	shellscript: "bash",
	yml: "yaml",
	md: "markdown",
	mdx: "markdown",
	ps1: "powershell",
	pwsh: "powershell",
	docker: "dockerfile",
	conf: "ini",
	cfg: "ini",
};

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();

async function getClientHighlighter(): Promise<HighlighterCore> {
	if (!highlighterPromise) {
		highlighterPromise = (async () => {
			const [
				{ createHighlighterCore },
				{ createJavaScriptRegexEngine },
				vitesseLight,
				vitesseDark,
			] = await Promise.all([
				import("shiki/core"),
				import("shiki/engine/javascript"),
				import("shiki/themes/vitesse-light.mjs"),
				import("shiki/themes/vitesse-dark.mjs"),
			]);

			return createHighlighterCore({
				themes: [vitesseLight.default, vitesseDark.default],
				langs: [],
				engine: createJavaScriptRegexEngine(),
			});
		})();
	}
	return highlighterPromise;
}

function resolveLang(raw: string): string {
	const key = raw.trim().toLowerCase();
	if (!key || key === "text" || key === "txt" || key === "plaintext") return "text";
	const canonical = LANG_ALIASES[key] ?? key;
	return canonical in LANG_LOADERS ? canonical : "text";
}

/**
 * Lazily highlight fenced code blocks inside a decrypted post container
 * using the exact same Shiki dual-theme config (`vitesse-light` / `vitesse-dark`)
 * and transformers as `astro.config.mjs`.
 */
export async function highlightCodeBlocksInContainer(
	container: HTMLElement,
): Promise<void> {
	const wraps = Array.from(
		container.querySelectorAll<HTMLElement>(".preview-code-wrap"),
	);
	if (wraps.length === 0) return;

	const [highlighter, { transformerNotationDiff, transformerNotationHighlight }] =
		await Promise.all([
			getClientHighlighter(),
			import("@shikijs/transformers"),
		]);

	const transformers = [
		transformerNotationDiff(),
		transformerNotationHighlight(),
	];

	// Resolve & load only the languages actually used in this post
	const tasks = wraps.map((wrap) => {
		const codeEl = wrap.querySelector("pre > code");
		const rawCode = codeEl?.textContent ?? "";
		const className = codeEl?.className || "";
		const langMatch = className.match(/\blanguage-([a-zA-Z0-9_+#.-]+)\b/);
		const lang = resolveLang(langMatch?.[1] || "text");
		return { wrap, codeEl, rawCode, lang };
	});

	const langsToLoad = Array.from(
		new Set(
			tasks
				.map((t) => t.lang)
				.filter((l) => l !== "text" && !loadedLangs.has(l)),
		),
	);

	await Promise.all(
		langsToLoad.map(async (lang) => {
			const loader = LANG_LOADERS[lang];
			if (!loader) return;
			try {
				const mod = await loader();
				await highlighter.loadLanguage(mod.default);
				loadedLangs.add(lang);
			} catch {
				// Fallback to plaintext if a grammar fails to load
			}
		}),
	);

	for (const { wrap, codeEl, rawCode, lang } of tasks) {
		if (!codeEl) continue;
		const effectiveLang = lang !== "text" && loadedLangs.has(lang) ? lang : "text";
		try {
			const html = highlighter.codeToHtml(rawCode, {
				lang: effectiveLang,
				themes: {
					light: "vitesse-light",
					dark: "vitesse-dark",
				},
				transformers,
			});
			const tpl = document.createElement("template");
			tpl.innerHTML = html.trim();
			const shikiPre = tpl.content.firstElementChild;
			if (shikiPre) {
				wrap.replaceWith(shikiPre);
			}
		} catch {
			// Leave fallback plain code block untouched
		}
	}
}
