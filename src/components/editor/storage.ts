import type {
	EditorPrefs,
	GitHubConfig,
	LocalDraft,
	RepoFileItem,
	StagedAsset,
} from "./types";

const CONFIG_KEY = "imken_editor_github_config_v1";
const PREFS_KEY = "imken_editor_prefs_v1";
const DRAFTS_KEY = "imken_editor_drafts_v1";
const POST_PASSWORDS_KEY = "imken_editor_post_passwords_v1";
const STAGED_DB_NAME = "imken_editor_staged_assets_v1";
const STAGED_STORE_NAME = "assets";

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

export function loadSavedPostPasswords(): Record<string, string> {
	try {
		const raw = localStorage.getItem(POST_PASSWORDS_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		if (!parsed || typeof parsed !== "object") return {};
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === "string" && v) out[k] = v;
		}
		return out;
	} catch {
		return {};
	}
}

export function savePostPassword(
	postId: string,
	password: string,
): Record<string, string> {
	const all = loadSavedPostPasswords();
	if (password) {
		all[postId] = password;
	} else {
		delete all[postId];
	}
	try {
		localStorage.setItem(POST_PASSWORDS_KEY, JSON.stringify(all));
	} catch {
		// Ignore quota errors
	}
	return all;
}

export function removePostPassword(postId: string): Record<string, string> {
	const all = loadSavedPostPasswords();
	delete all[postId];
	try {
		localStorage.setItem(POST_PASSWORDS_KEY, JSON.stringify(all));
	} catch {
		// Ignore errors
	}
	return all;
}

function openStagedDb(): Promise<IDBDatabase | null> {
	if (typeof indexedDB === "undefined") return Promise.resolve(null);
	return new Promise((resolve) => {
		try {
			const req = indexedDB.open(STAGED_DB_NAME, 1);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (!db.objectStoreNames.contains(STAGED_STORE_NAME)) {
					db.createObjectStore(STAGED_STORE_NAME, { keyPath: "path" });
				}
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
}

export async function loadAllStagedAssets(): Promise<Record<string, StagedAsset>> {
	const db = await openStagedDb();
	if (!db) return {};
	return new Promise((resolve) => {
		try {
			const tx = db.transaction(STAGED_STORE_NAME, "readonly");
			const store = tx.objectStore(STAGED_STORE_NAME);
			const req = store.getAll();
			req.onsuccess = () => {
				const out: Record<string, StagedAsset> = {};
				for (const item of (req.result as StagedAsset[]) ?? []) {
					if (item && item.path) out[item.path] = item;
				}
				resolve(out);
			};
			req.onerror = () => resolve({});
		} catch {
			resolve({});
		}
	});
}

export async function saveStagedAsset(asset: StagedAsset): Promise<void> {
	const db = await openStagedDb();
	if (!db) return;
	return new Promise((resolve) => {
		try {
			const tx = db.transaction(STAGED_STORE_NAME, "readwrite");
			tx.objectStore(STAGED_STORE_NAME).put(asset);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
		} catch {
			resolve();
		}
	});
}

export async function removeStagedAsset(path: string): Promise<void> {
	const db = await openStagedDb();
	if (!db) return;
	return new Promise((resolve) => {
		try {
			const tx = db.transaction(STAGED_STORE_NAME, "readwrite");
			tx.objectStore(STAGED_STORE_NAME).delete(path);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
		} catch {
			resolve();
		}
	});
}

export async function clearAllStagedAssets(): Promise<void> {
	const db = await openStagedDb();
	if (!db) return;
	return new Promise((resolve) => {
		try {
			const tx = db.transaction(STAGED_STORE_NAME, "readwrite");
			tx.objectStore(STAGED_STORE_NAME).clear();
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
		} catch {
			resolve();
		}
	});
}

export function base64ToBlob(base64: string, mimeType = "application/octet-stream"): Blob {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return new Blob([bytes], { type: mimeType });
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
