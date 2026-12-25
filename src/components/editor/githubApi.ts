import { MEDIA_BASE_URL } from "../../consts";
import type {
	AuthStatus,
	GitHubConfig,
	RepoAssetItem,
	RepoFileItem,
	StagedAsset,
	StaticAssetScope,
} from "./types";

const API_BASE = "https://api.github.com";
const CHUNK_SIZE = 0x8000;

export class GitHubApiError extends Error {
	status: number;
	rawMessage: string;

	constructor(status: number, message: string, rawMessage?: string) {
		super(message);
		this.name = "GitHubApiError";
		this.status = status;
		this.rawMessage = rawMessage ?? message;
	}
}

/**
 * Encode a UTF-8 string (including Chinese / emoji / astral chars) safely to Base64.
 */
export function utf8ToBase64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	return bytesToBase64(bytes);
}

/**
 * Encode raw binary bytes safely to Base64 without blowing the JS call stack.
 */
export function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
		const chunk = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
		binary += String.fromCharCode(...chunk);
	}
	return btoa(binary);
}

/**
 * Encode an ArrayBuffer safely to Base64.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
	return bytesToBase64(new Uint8Array(buffer));
}

/**
 * Decode a GitHub Base64 payload (which contains line breaks) safely into UTF-8 text.
 */
export function base64ToUtf8(base64: string): string {
	const cleaned = base64.replace(/\s+/g, "");
	const binary = atob(cleaned);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return new TextDecoder("utf-8").decode(bytes);
}

function encodeRepoPath(filePath: string): string {
	return filePath
		.replace(/^\/+/, "")
		.split("/")
		.map((segment) => encodeURIComponent(segment))
		.join("/");
}

function buildHeaders(token: string, hasBody = false): HeadersInit {
	const headers: Record<string, string> = {
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
	};
	if (token.trim()) {
		headers.Authorization = `Bearer ${token.trim()}`;
	}
	if (hasBody) {
		headers["Content-Type"] = "application/json";
	}
	return headers;
}

function friendlyErrorMessage(status: number, rawMsg: string): string {
	switch (status) {
		case 401:
			return "GitHub Token 无效或已过期，请在设置中检查 Fine-Grained PAT。";
		case 403:
			if (/rate limit/i.test(rawMsg)) {
				return "已触发 GitHub API 速率限制，请配置个人访问令牌 (PAT) 后重试。";
			}
			return "权限不足 (403)：请确认 Token 已授予该仓库的 Contents: Read and write 权限。";
		case 404:
			return `未找到目标资源 (404)：${rawMsg || "请检查仓库名、分支名或文件路径。"}`;
		case 409:
			return "文件版本冲突 (409)：远端文件已被更新，请先刷新或拉取最新版本后再提交。";
		case 422:
			return `请求参数无效 (422)：${rawMsg || "请检查文件名、分支或 SHA 是否正确。"}`;
		default:
			return rawMsg ? `GitHub API 错误 (${status}): ${rawMsg}` : `GitHub API 请求失败 (${status})`;
	}
}

async function githubFetch<T>(
	config: GitHubConfig,
	endpoint: string,
	init: RequestInit = {},
): Promise<T> {
	const hasBody = init.body !== undefined;
	const res = await fetch(`${API_BASE}${endpoint}`, {
		...init,
		cache: "no-store",
		headers: {
			...buildHeaders(config.token, hasBody),
			...(init.headers ?? {}),
		},
	});

	if (!res.ok) {
		let rawMsg = res.statusText;
		try {
			const data = (await res.json()) as { message?: string };
			if (data?.message) rawMsg = data.message;
		} catch {
			// Ignore non-JSON error body
		}
		throw new GitHubApiError(res.status, friendlyErrorMessage(res.status, rawMsg), rawMsg);
	}

	if (res.status === 204) {
		return undefined as T;
	}

	return (await res.json()) as T;
}

export function extractPostId(filename: string): number | null {
	const match = filename.match(/^(\d+)\.(?:md|mdx)$/i);
	if (!match) return null;
	const n = Number.parseInt(match[1], 10);
	return Number.isFinite(n) ? n : null;
}

export function sortRepoFiles(items: RepoFileItem[]): RepoFileItem[] {
	return [...items].sort((a, b) => {
		if (a.postId !== null && b.postId !== null) {
			return b.postId - a.postId;
		}
		if (a.postId !== null) return -1;
		if (b.postId !== null) return 1;
		return b.name.localeCompare(a.name, "zh-CN", { numeric: true });
	});
}

export async function verifyAuth(config: GitHubConfig): Promise<AuthStatus> {
	if (!config.token.trim()) {
		return {
			checked: true,
			valid: false,
			error: "尚未配置 GitHub PAT（只读模式下可浏览公开仓库，提交与上传需要 Token）。",
		};
	}

	try {
		const [user, repo] = await Promise.all([
			githubFetch<{ login: string; avatar_url: string }>(config, "/user"),
			githubFetch<{ full_name: string; permissions?: { push?: boolean } }>(
				config,
				`/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`,
			),
		]);

		return {
			checked: true,
			valid: true,
			login: user.login,
			avatarUrl: user.avatar_url,
			canPush: repo.permissions?.push ?? true,
			repoFullName: repo.full_name,
		};
	} catch (err) {
		return {
			checked: true,
			valid: false,
			error: err instanceof Error ? err.message : "验证失败",
		};
	}
}

interface GitHubContentListEntry {
	type: string;
	name: string;
	path: string;
	sha: string;
	size: number;
}

export async function listBlogFiles(config: GitHubConfig): Promise<RepoFileItem[]> {
	const dir = config.blogDir.replace(/^\/+|\/+$/g, "");
	const endpoint = `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodeRepoPath(dir)}?ref=${encodeURIComponent(config.branch)}`;
	const data = await githubFetch<GitHubContentListEntry[] | GitHubContentListEntry>(
		config,
		endpoint,
	);

	if (!Array.isArray(data)) {
		throw new GitHubApiError(400, `目标路径 ${dir} 不是一个目录。`);
	}

	const files: RepoFileItem[] = data
		.filter((entry) => entry.type === "file" && /\.(md|mdx)$/i.test(entry.name))
		.map((entry) => ({
			name: entry.name,
			path: entry.path,
			sha: entry.sha,
			size: entry.size,
			postId: extractPostId(entry.name),
		}));

	return sortRepoFiles(files);
}

interface GitHubContentFileResponse {
	sha: string;
	size: number;
	encoding?: string;
	content?: string;
	html_url?: string;
}

interface GitHubBlobResponse {
	sha: string;
	size: number;
	encoding: string;
	content: string;
}

export async function getFileContent(
	config: GitHubConfig,
	filePath: string,
): Promise<{ content: string; sha: string; size: number; htmlUrl?: string }> {
	const endpoint = `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodeRepoPath(filePath)}?ref=${encodeURIComponent(config.branch)}`;
	const data = await githubFetch<GitHubContentFileResponse>(config, endpoint);

	let decoded = "";
	if (data.content && data.encoding === "base64") {
		decoded = base64ToUtf8(data.content);
	} else if (data.sha) {
		// Files > 1MB return empty content in Contents API; fall back to Git Blobs API
		const blob = await githubFetch<GitHubBlobResponse>(
			config,
			`/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/git/blobs/${encodeURIComponent(data.sha)}`,
		);
		decoded = blob.encoding === "base64" ? base64ToUtf8(blob.content) : blob.content;
	}

	return {
		content: decoded,
		sha: data.sha,
		size: data.size,
		htmlUrl: data.html_url,
	};
}

interface GitHubPutResponse {
	content: {
		path: string;
		sha: string;
		html_url?: string;
	};
	commit: {
		sha: string;
		html_url?: string;
	};
}

export async function putFileContent(
	config: GitHubConfig,
	params: {
		path: string;
		content: string;
		message: string;
		sha?: string | null;
	},
): Promise<{ sha: string; commitSha: string; commitUrl?: string; htmlUrl?: string }> {
	if (!config.token.trim()) {
		throw new GitHubApiError(401, "请先在设置中填写具备 Contents: Read and write 权限的 GitHub PAT。");
	}

	const endpoint = `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodeRepoPath(params.path)}`;
	const payload: Record<string, string> = {
		message: params.message.trim() || `chore: update ${params.path}`,
		content: utf8ToBase64(params.content),
		branch: config.branch,
	};
	if (params.sha) {
		payload.sha = params.sha;
	}

	const data = await githubFetch<GitHubPutResponse>(config, endpoint, {
		method: "PUT",
		body: JSON.stringify(payload),
	});

	return {
		sha: data.content.sha,
		commitSha: data.commit.sha,
		commitUrl: data.commit.html_url,
		htmlUrl: data.content.html_url,
	};
}

export async function deleteRepoFile(
	config: GitHubConfig,
	params: {
		path: string;
		sha: string;
		message: string;
	},
): Promise<{ commitSha?: string }> {
	if (!config.token.trim()) {
		throw new GitHubApiError(401, "请先在设置中填写具备 Contents: Read and write 权限的 GitHub PAT。");
	}

	const endpoint = `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodeRepoPath(params.path)}`;
	const data = await githubFetch<{ commit?: { sha?: string } }>(config, endpoint, {
		method: "DELETE",
		body: JSON.stringify({
			message: params.message.trim() || `chore: delete ${params.path}`,
			sha: params.sha,
			branch: config.branch,
		}),
	});

	return {
		commitSha: data?.commit?.sha,
	};
}

export function buildUploadFilename(originalName: string, mimeType?: string): string {
	const now = new Date(Date.now() + 8 * 3600 * 1000);
	const stamp = [
		now.getUTCFullYear(),
		String(now.getUTCMonth() + 1).padStart(2, "0"),
		String(now.getUTCDate()).padStart(2, "0"),
		"-",
		String(now.getUTCHours()).padStart(2, "0"),
		String(now.getUTCMinutes()).padStart(2, "0"),
		String(now.getUTCSeconds()).padStart(2, "0"),
	].join("");

	const rand = Math.random().toString(36).slice(2, 6);

	const extMatch = originalName.match(/\.([a-zA-Z0-9]{1,8})$/);
	let ext = extMatch ? extMatch[1].toLowerCase() : "";
	if (!ext && mimeType) {
		const mimeMap: Record<string, string> = {
			"image/png": "png",
			"image/jpeg": "jpg",
			"image/webp": "webp",
			"image/gif": "gif",
			"image/svg+xml": "svg",
			"image/avif": "avif",
			"image/bmp": "bmp",
		};
		ext = mimeMap[mimeType] ?? "bin";
	}
	if (!ext) ext = "png";

	const rawBase = originalName
		.replace(/\.[^.]+$/, "")
		.replace(/[^a-zA-Z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);

	const base = rawBase && rawBase !== "image" ? `${stamp}-${rawBase}-${rand}` : `${stamp}-${rand}`;
	return `${base}.${ext}`;
}

export async function uploadBinaryFile(
	config: GitHubConfig,
	file: File,
	customFilename?: string,
): Promise<{
	filename: string;
	path: string;
	markdownUrl: string;
	sha: string;
	commitUrl?: string;
}> {
	if (!config.token.trim()) {
		throw new GitHubApiError(401, "上传附件需要先在设置中配置 GitHub PAT。");
	}

	const uploadsDir = config.uploadsDir.replace(/^\/+|\/+$/g, "") || "_uploads";
	const filename = customFilename ?? buildUploadFilename(file.name || "paste.png", file.type);
	const targetPath = `${uploadsDir}/${filename}`;
	const buffer = await file.arrayBuffer();
	const contentBase64 = arrayBufferToBase64(buffer);

	const endpoint = `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodeRepoPath(targetPath)}`;
	const data = await githubFetch<GitHubPutResponse>(config, endpoint, {
		method: "PUT",
		body: JSON.stringify({
			message: `chore(uploads): add ${filename}`,
			content: contentBase64,
			branch: config.branch,
		}),
	});

	return {
		filename,
		path: targetPath,
		markdownUrl: `/${uploadsDir}/${filename}`,
		sha: data.content.sha,
		commitUrl: data.commit.html_url,
	};
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i;
const WEBP_CONVERTIBLE_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/bmp",
	"image/webp",
]);

function encodeSegments(relPath: string): string {
	return relPath
		.replace(/^\/+/, "")
		.split("/")
		.filter(Boolean)
		.map((segment) => encodeURIComponent(segment))
		.join("/");
}

export function isImageFilename(name: string): boolean {
	return IMAGE_EXT_RE.test(name);
}

export function buildAssetPublicUrl(scope: StaticAssetScope, relPath: string): string {
	const encoded = encodeSegments(relPath);
	if (scope === "assets") {
		return `${MEDIA_BASE_URL.replace(/\/+$/, "")}/${encoded}`;
	}
	return `/${encoded}`;
}

export function sortRepoAssets(items: RepoAssetItem[]): RepoAssetItem[] {
	return [...items].sort((a, b) => {
		if (a.scope !== b.scope) {
			return a.scope === "assets" ? -1 : 1;
		}
		return b.relPath.localeCompare(a.relPath, "zh-CN", { numeric: true });
	});
}

interface GitHubTreeEntry {
	path: string;
	mode: string;
	type: string;
	sha: string;
	size?: number;
}

interface GitHubTreeResponse {
	sha: string;
	tree: GitHubTreeEntry[];
	truncated?: boolean;
}

export async function listStaticAssets(config: GitHubConfig): Promise<RepoAssetItem[]> {
	const endpoint = `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/git/trees/${encodeURIComponent(config.branch)}?recursive=1`;

	let data: GitHubTreeResponse;
	try {
		data = await githubFetch<GitHubTreeResponse>(config, endpoint);
	} catch (err) {
		if (err instanceof GitHubApiError && (err.status === 404 || err.status === 409)) {
			return [];
		}
		throw err;
	}

	const items: RepoAssetItem[] = [];
	for (const entry of data.tree ?? []) {
		if (entry.type !== "blob") continue;

		let scope: StaticAssetScope | null = null;
		let relPath = "";
		if (entry.path.startsWith("assets/")) {
			scope = "assets";
			relPath = entry.path.slice("assets/".length);
		} else if (entry.path.startsWith("public/")) {
			scope = "public";
			relPath = entry.path.slice("public/".length);
		} else {
			continue;
		}

		if (!relPath) continue;
		const name = relPath.split("/").pop() || relPath;
		const lowerName = name.toLowerCase();
		if (name === ".gitkeep" || lowerName === ".ds_store") continue;
		if (scope === "assets" && lowerName === "readme.md") continue;

		items.push({
			path: entry.path,
			relPath,
			name,
			scope,
			sha: entry.sha,
			size: entry.size ?? 0,
			isImage: isImageFilename(name),
			publicUrl: buildAssetPublicUrl(scope, relPath),
		});
	}

	return sortRepoAssets(items);
}

async function decodeImageForCanvas(file: File): Promise<{
	source: CanvasImageSource;
	width: number;
	height: number;
	cleanup: () => void;
} | null> {
	if (typeof createImageBitmap === "function") {
		try {
			const bitmap = await createImageBitmap(file);
			if (bitmap.width > 0 && bitmap.height > 0) {
				return {
					source: bitmap,
					width: bitmap.width,
					height: bitmap.height,
					cleanup: () => bitmap.close(),
				};
			}
			bitmap.close();
		} catch {
			// Fall back to HTMLImageElement below
		}
	}

	if (typeof Image === "undefined" || typeof URL === "undefined") {
		return null;
	}

	const objectUrl = URL.createObjectURL(file);
	try {
		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = new Image();
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error("Image decode failed"));
			el.src = objectUrl;
		});
		const width = img.naturalWidth || img.width;
		const height = img.naturalHeight || img.height;
		if (width <= 0 || height <= 0) {
			URL.revokeObjectURL(objectUrl);
			return null;
		}
		return {
			source: img,
			width,
			height,
			cleanup: () => URL.revokeObjectURL(objectUrl),
		};
	} catch {
		URL.revokeObjectURL(objectUrl);
		return null;
	}
}

async function tryConvertToWebp(
	file: File,
	quality = 0.85,
): Promise<{ blob: Blob; converted: boolean }> {
	if (typeof document === "undefined" || !WEBP_CONVERTIBLE_TYPES.has(file.type.toLowerCase())) {
		return { blob: file, converted: false };
	}

	const decoded = await decodeImageForCanvas(file);
	if (!decoded) {
		return { blob: file, converted: false };
	}

	try {
		const canvas = document.createElement("canvas");
		canvas.width = decoded.width;
		canvas.height = decoded.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) {
			return { blob: file, converted: false };
		}

		ctx.drawImage(decoded.source, 0, 0);
		const webpBlob = await new Promise<Blob | null>((resolve) => {
			canvas.toBlob((blob) => resolve(blob), "image/webp", quality);
		});

		if (
			webpBlob &&
			webpBlob.type === "image/webp" &&
			webpBlob.size > 0 &&
			webpBlob.size < file.size
		) {
			return { blob: webpBlob, converted: true };
		}

		return { blob: file, converted: false };
	} catch {
		return { blob: file, converted: false };
	} finally {
		decoded.cleanup();
	}
}

async function computeShortHash(buffer: ArrayBuffer): Promise<string> {
	if (typeof crypto !== "undefined" && crypto.subtle) {
		const digest = await crypto.subtle.digest("SHA-256", buffer);
		const bytes = new Uint8Array(digest);
		let hex = "";
		for (let i = 0; i < 6; i++) {
			hex += bytes[i].toString(16).padStart(2, "0");
		}
		return hex;
	}

	const bytes = new Uint8Array(buffer);
	let h1 = 0x811c9dc5;
	let h2 = 0x01000193;
	for (let i = 0; i < bytes.length; i++) {
		h1 = Math.imul(h1 ^ bytes[i], 0x01000193);
		h2 = Math.imul(h2 ^ bytes[i], 0x85ebca6b);
	}
	return (
		(h1 >>> 0).toString(16).padStart(8, "0") +
		(h2 >>> 0).toString(16).padStart(4, "0").slice(0, 4)
	);
}

function inferExtension(filename: string, mimeType: string, convertedWebp: boolean): string {
	if (convertedWebp) return "webp";
	const extMatch = filename.match(/\.([a-zA-Z0-9]{1,10})$/);
	if (extMatch) return extMatch[1].toLowerCase();

	const mimeMap: Record<string, string> = {
		"image/png": "png",
		"image/jpeg": "jpg",
		"image/webp": "webp",
		"image/gif": "gif",
		"image/svg+xml": "svg",
		"image/avif": "avif",
		"image/bmp": "bmp",
		"image/x-icon": "ico",
		"image/vnd.microsoft.icon": "ico",
		"application/pdf": "pdf",
		"application/zip": "zip",
		"text/plain": "txt",
	};
	return mimeMap[mimeType.toLowerCase()] ?? (mimeType.startsWith("image/") ? "png" : "bin");
}

function sanitizeAssetFilename(originalName: string, fallbackBase: string, ext: string): string {
	const rawBase = originalName
		.replace(/\.[^.]+$/, "")
		.trim()
		.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
		.replace(/\s+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80);

	const base = rawBase || fallbackBase;
	return ext ? `${base}.${ext}` : base;
}

export interface UploadStaticAssetOptions {
	scope?: StaticAssetScope;
	folder?: string;
	convertWebp?: boolean;
}

export interface BatchFileChange {
	path: string;
	action: "upsert" | "delete";
	encoding?: "utf-8" | "base64";
	content?: string;
}

/**
 * Prepare a static asset purely in the browser (optional WebP compression + SHA-256 hash path)
 * without making any GitHub API call, so it can be staged and committed atomically with a post.
 */
export async function prepareStaticAsset(
	file: File,
	options: UploadStaticAssetOptions = {},
): Promise<{ staged: StagedAsset; blob: Blob }> {
	const scope: StaticAssetScope = options.scope ?? "assets";
	const folder = (options.folder ?? "")
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.split("/")
		.filter((seg) => seg && seg !== "." && seg !== "..")
		.join("/");

	const shouldConvertWebp = options.convertWebp !== false;
	const { blob: finalBlob, converted } = shouldConvertWebp
		? await tryConvertToWebp(file, 0.85)
		: { blob: file, converted: false };

	const buffer = await finalBlob.arrayBuffer();
	const shortHash = await computeShortHash(buffer);
	const ext = inferExtension(file.name || "", file.type || "", converted);
	const safeName = sanitizeAssetFilename(file.name || "", shortHash, ext);

	let relPath: string;
	if (scope === "assets" && !folder) {
		const now = new Date(Date.now() + 8 * 3600 * 1000);
		const yyyy = String(now.getUTCFullYear());
		const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
		relPath = `uploads/${yyyy}/${mm}/${shortHash}.${ext}`;
	} else if (scope === "assets") {
		relPath = `${folder}/${safeName}`;
	} else {
		relPath = folder ? `${folder}/${safeName}` : safeName;
	}

	const targetPath = `${scope}/${relPath}`;
	const finalName = relPath.split("/").pop() || safeName;
	const mimeType = converted ? "image/webp" : file.type || "application/octet-stream";

	return {
		blob: finalBlob,
		staged: {
			path: targetPath,
			relPath,
			name: finalName,
			scope,
			size: buffer.byteLength,
			isImage: isImageFilename(finalName),
			publicUrl: buildAssetPublicUrl(scope, relPath),
			mimeType,
			contentBase64: arrayBufferToBase64(buffer),
			action: "upsert",
			updatedAt: Date.now(),
		},
	};
}

/**
 * Commit multiple file creations, updates, and deletions in ONE single atomic Git commit
 * via the GitHub Git Data API (ref -> commit -> blobs -> tree -> commit -> update ref).
 */
export async function commitBatchChanges(
	config: GitHubConfig,
	params: {
		message: string;
		changes: BatchFileChange[];
	},
): Promise<{ commitSha: string; commitUrl?: string; blobShas: Record<string, string> }> {
	if (!config.token.trim()) {
		throw new GitHubApiError(401, "请先登录 GitHub 或配置 Token。");
	}
	if (params.changes.length === 0) {
		throw new GitHubApiError(400, "没有需要提交的变更。");
	}

	const repoBase = `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
	const branchRef = `heads/${encodeRepoPath(config.branch)}`;

	// 1. Resolve current branch HEAD commit SHA
	const refData = await githubFetch<{ object: { sha: string } }>(
		config,
		`${repoBase}/git/ref/${branchRef}`,
	);
	const headCommitSha = refData.object.sha;

	// 2. Get base tree SHA from HEAD commit
	const commitData = await githubFetch<{ tree: { sha: string } }>(
		config,
		`${repoBase}/git/commits/${encodeURIComponent(headCommitSha)}`,
	);
	const baseTreeSha = commitData.tree.sha;

	// 3. Create Git blobs for all upsert changes (bounded concurrency)
	const blobShas: Record<string, string> = {};
	const upserts = params.changes.filter((c) => c.action === "upsert");
	let cursor = 0;
	const concurrency = Math.min(4, Math.max(1, upserts.length));

	async function blobWorker() {
		while (true) {
			const idx = cursor++;
			if (idx >= upserts.length) break;
			const item = upserts[idx];
			const encoding = item.encoding ?? "utf-8";
			const blob = await githubFetch<{ sha: string }>(config, `${repoBase}/git/blobs`, {
				method: "POST",
				body: JSON.stringify({
					content: item.content ?? "",
					encoding,
				}),
			});
			blobShas[item.path] = blob.sha;
		}
	}

	await Promise.all(Array.from({ length: concurrency }, () => blobWorker()));

	// 4. Create new Git tree
	const treeEntries = params.changes.map((c) =>
		c.action === "delete"
			? {
					path: c.path,
					mode: "100644" as const,
					type: "blob" as const,
					sha: null,
				}
			: {
					path: c.path,
					mode: "100644" as const,
					type: "blob" as const,
					sha: blobShas[c.path],
				},
	);

	const newTree = await githubFetch<{ sha: string }>(config, `${repoBase}/git/trees`, {
		method: "POST",
		body: JSON.stringify({
			base_tree: baseTreeSha,
			tree: treeEntries,
		}),
	});

	// 5. Create single commit pointing to new tree
	const newCommit = await githubFetch<{ sha: string; html_url?: string }>(
		config,
		`${repoBase}/git/commits`,
		{
			method: "POST",
			body: JSON.stringify({
				message: params.message.trim() || "upd",
				tree: newTree.sha,
				parents: [headCommitSha],
			}),
		},
	);

	// 6. Fast-forward branch ref to new commit
	try {
		await githubFetch(config, `${repoBase}/git/refs/${branchRef}`, {
			method: "PATCH",
			body: JSON.stringify({
				sha: newCommit.sha,
				force: false,
			}),
		});
	} catch (err) {
		if (err instanceof GitHubApiError && err.status === 422) {
			throw new GitHubApiError(
				409,
				"远端分支已有新提交（非快进），请刷新后重试提交。",
				err.rawMessage,
			);
		}
		throw err;
	}

	return {
		commitSha: newCommit.sha,
		commitUrl: newCommit.html_url,
		blobShas,
	};
}

export async function uploadStaticAsset(
	config: GitHubConfig,
	file: File,
	options: UploadStaticAssetOptions = {},
): Promise<RepoAssetItem> {
	if (!config.token.trim()) {
		throw new GitHubApiError(401, "上传静态资源需要先登录 GitHub 或配置 Token。");
	}

	const scope: StaticAssetScope = options.scope ?? "assets";
	const folder = (options.folder ?? "")
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.split("/")
		.filter((seg) => seg && seg !== "." && seg !== "..")
		.join("/");

	const shouldConvertWebp = options.convertWebp !== false;
	const { blob: finalBlob, converted } = shouldConvertWebp
		? await tryConvertToWebp(file, 0.85)
		: { blob: file, converted: false };

	const buffer = await finalBlob.arrayBuffer();
	const shortHash = await computeShortHash(buffer);
	const ext = inferExtension(file.name || "", file.type || "", converted);
	const safeName = sanitizeAssetFilename(file.name || "", shortHash, ext);

	let relPath: string;
	const isHashDedupPath = scope === "assets" && !folder;
	if (isHashDedupPath) {
		const now = new Date(Date.now() + 8 * 3600 * 1000);
		const yyyy = String(now.getUTCFullYear());
		const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
		relPath = `uploads/${yyyy}/${mm}/${shortHash}.${ext}`;
	} else if (scope === "assets") {
		relPath = `${folder}/${safeName}`;
	} else {
		relPath = folder ? `${folder}/${safeName}` : safeName;
	}

	const targetPath = `${scope}/${relPath}`;
	const finalName = relPath.split("/").pop() || safeName;
	const contentBase64 = arrayBufferToBase64(buffer);
	const endpoint = `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodeRepoPath(targetPath)}`;
	const commitMessage = `assets(${scope}): upload ${relPath}`;

	const doPut = async (existingSha?: string) => {
		const payload: Record<string, string> = {
			message: commitMessage,
			content: contentBase64,
			branch: config.branch,
		};
		if (existingSha) {
			payload.sha = existingSha;
		}
		return githubFetch<GitHubPutResponse>(config, endpoint, {
			method: "PUT",
			body: JSON.stringify(payload),
		});
	};

	let fileSha: string;
	let fileSize = buffer.byteLength;

	try {
		const res = await doPut();
		fileSha = res.content.sha;
	} catch (err) {
		// If file already exists (GitHub returns 422 when sha is omitted), fetch existing metadata
		if (err instanceof GitHubApiError && (err.status === 422 || err.status === 409)) {
			const existing = await githubFetch<GitHubContentFileResponse>(
				config,
				`${endpoint}?ref=${encodeURIComponent(config.branch)}`,
			);
			if (isHashDedupPath) {
				// Identical content hash already exists in repository — reuse without redundant commit
				fileSha = existing.sha;
				fileSize = existing.size || buffer.byteLength;
			} else {
				const overwritten = await doPut(existing.sha);
				fileSha = overwritten.content.sha;
			}
		} else {
			throw err;
		}
	}

	return {
		path: targetPath,
		relPath,
		name: finalName,
		scope,
		sha: fileSha,
		size: fileSize,
		isImage: isImageFilename(finalName),
		publicUrl: buildAssetPublicUrl(scope, relPath),
	};
}
