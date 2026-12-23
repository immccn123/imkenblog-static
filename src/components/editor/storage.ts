import type { EditorPrefs, GitHubConfig, LocalDraft, RepoFileItem } from "./types";

const CONFIG_KEY = "imken_editor_github_config_v1";
const PREFS_KEY = "imken_editor_prefs_v1";
const DRAFTS_KEY = "imken_editor_drafts_v1";

export const DEFAULT_GITHUB_CONFIG: GitHubConfig = {
	token: "",
	owner: "immccn123",
	repo: "imkenblog-static",
	branch: "main",
	blogDir: "src/content/blog",
	uploadsDir: "_uploads",
};

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
	theme: "dark",
	viewMode: "split",
	sidebarOpen: true,
	wordWrap: true,
	minimap: false,
	fontSize: 14,
	splitRatio: 0.52,
};

export function loadGitHubConfig(): GitHubConfig {
	try {
		const raw = localStorage.getItem(CONFIG_KEY);
		if (!raw) return { ...DEFAULT_GITHUB_CONFIG };
		const parsed = JSON.parse(raw) as Partial<GitHubConfig>;
		return {
			...DEFAULT_GITHUB_CONFIG,
			...parsed,
		};
	} catch {
		return { ...DEFAULT_GITHUB_CONFIG };
	}
}

export function saveGitHubConfig(config: GitHubConfig): void {
	try {
		localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
	} catch {
		// Ignore quota errors
	}
}

export function loadEditorPrefs(): EditorPrefs {
	try {
		const raw = localStorage.getItem(PREFS_KEY);
		if (!raw) return { ...DEFAULT_EDITOR_PREFS };
		const parsed = JSON.parse(raw) as Partial<EditorPrefs>;
		return {
			...DEFAULT_EDITOR_PREFS,
			...parsed,
		};
	} catch {
		return { ...DEFAULT_EDITOR_PREFS };
	}
}

export function saveEditorPrefs(prefs: EditorPrefs): void {
	try {
		localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
	} catch {
		// Ignore quota errors
	}
}

export function loadAllDrafts(): Record<string, LocalDraft> {
	try {
		const raw = localStorage.getItem(DRAFTS_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as Record<string, LocalDraft>;
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

export function saveDraft(draft: LocalDraft): Record<string, LocalDraft> {
	const all = loadAllDrafts();
	all[draft.path] = draft;
	try {
		localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
	} catch {
		// Ignore quota errors
	}
	return all;
}

export function removeDraft(path: string): Record<string, LocalDraft> {
	const all = loadAllDrafts();
	delete all[path];
	try {
		localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
	} catch {
		// Ignore quota errors
	}
	return all;
}

export function clearAllDrafts(): void {
	try {
		localStorage.removeItem(DRAFTS_KEY);
	} catch {
		// Ignore errors
	}
}

/**
 * Format a Date in Asia/Shanghai (UTC+8) as `YYYY-MM-DD HH:MM:SS+08:00`
 */
export function formatShanghaiDate(date: Date = new Date()): string {
	const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
	const yyyy = shifted.getUTCFullYear();
	const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
	const dd = String(shifted.getUTCDate()).padStart(2, "0");
	const hh = String(shifted.getUTCHours()).padStart(2, "0");
	const mi = String(shifted.getUTCMinutes()).padStart(2, "0");
	const ss = String(shifted.getUTCSeconds()).padStart(2, "0");
	return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}+08:00`;
}

export function computeNextPostId(
	files: RepoFileItem[],
	drafts: Record<string, LocalDraft> = {},
): number {
	let maxId = 0;
	for (const file of files) {
		if (file.postId !== null && file.postId > maxId) {
			maxId = file.postId;
		}
	}
	for (const draft of Object.values(drafts)) {
		const m = draft.name.match(/^(\d+)\.(?:md|mdx)$/i);
		if (m) {
			const id = Number.parseInt(m[1], 10);
			if (Number.isFinite(id) && id > maxId) maxId = id;
		}
	}
	return maxId > 0 ? maxId + 1 : 1000;
}

export function createNewPostTemplate(title = "未命名文章"): string {
	const dateStr = formatShanghaiDate();
	return `---
title: ${title}
date: ${dateStr}
tags: []
categories: []
draft: false
---

在这里开始写作...
`;
}

export function countContentStats(markdown: string): {
	words: number;
	chars: number;
	readMinutes: number;
} {
	const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
	if (!body) return { words: 0, chars: 0, readMinutes: 1 };

	const cjkMatches = body.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g);
	const cjkCount = cjkMatches ? cjkMatches.length : 0;
	const latinWords = body
		.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, " ")
		.replace(/[^\w'-]+/g, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean).length;

	const words = cjkCount + latinWords;
	const chars = body.replace(/\s+/g, "").length;
	const readMinutes = Math.max(1, Math.ceil(words / 350));
	return { words, chars, readMinutes };
}
