import type { AuthStatus, GitHubConfig, RepoFileItem } from "./types";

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
