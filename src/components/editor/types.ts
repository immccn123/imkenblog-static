export type EditorTheme = "dark" | "light";
export type ViewMode = "split" | "editor" | "preview";

export interface GitHubConfig {
	token: string;
	owner: string;
	repo: string;
	branch: string;
	blogDir: string;
	uploadsDir: string;
}

export interface EditorPrefs {
	theme: EditorTheme;
	viewMode: ViewMode;
	sidebarOpen: boolean;
	wordWrap: boolean;
	minimap: boolean;
	fontSize: number;
	splitRatio: number;
}

export interface RepoFileItem {
	name: string;
	path: string;
	sha: string | null;
	size: number;
	postId: number | null;
	isNew?: boolean;
}

export type StaticAssetScope = "assets" | "public";

export interface RepoAssetItem {
	path: string;
	relPath: string;
	name: string;
	scope: StaticAssetScope;
	sha: string;
	size: number;
	isImage: boolean;
	publicUrl: string;
}

export interface StagedAsset {
	path: string;
	relPath: string;
	name: string;
	scope: StaticAssetScope;
	size: number;
	isImage: boolean;
	publicUrl: string;
	mimeType: string;
	contentBase64?: string;
	action: "upsert" | "delete";
	updatedAt: number;
}

export interface OpenTab {
	path: string;
	name: string;
	sha: string | null;
	remoteContent: string;
	content: string;
	isNew: boolean;
	loading: boolean;
	error?: string;
	/** Whether this post should be encrypted on commit */
	encryptionEnabled?: boolean;
	/** Current encryption password (kept in memory for active session) */
	encryptionPassword?: string;
	/** Whether to remember the password in local browser storage */
	rememberPassword?: boolean;
	/** True when remote file is encrypted and not yet unlocked in this tab */
	encryptedLocked?: boolean;
	/** Raw encrypted file content when unlocked from remote */
	remoteCipherContent?: string;
}

export interface LocalDraft {
	path: string;
	name: string;
	content: string;
	baseSha: string | null;
	isNew: boolean;
	updatedAt: number;
}

export interface ParsedFrontmatter {
	title?: string;
	description?: string;
	date?: string;
	updatedDate?: string;
	header?: string;
	priority?: number;
	tags: string[];
	categories: string[];
	draft: boolean;
	encrypted?: boolean;
	series?: {
		name?: string;
		description?: string;
		order?: number;
		slug?: string;
	};
	hasFrontmatter: boolean;
}

export interface ToastItem {
	id: number;
	type: "info" | "success" | "warning" | "error";
	message: string;
}

export interface AuthStatus {
	checked: boolean;
	valid: boolean;
	login?: string;
	avatarUrl?: string;
	canPush?: boolean;
	repoFullName?: string;
	error?: string;
}

export interface CursorPosition {
	lineNumber: number;
	column: number;
	selectionLength: number;
}
