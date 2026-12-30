export interface D1PreparedStatement {
	bind(...values: unknown[]): D1PreparedStatement;
	first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
	all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
	run(): Promise<{ success: boolean; meta: { last_row_id?: number; changes?: number } }>;
}

export interface D1Database {
	prepare(query: string): D1PreparedStatement;
}

export interface R2ObjectBody {
	body: ReadableStream;
	httpMetadata?: { contentType?: string };
	arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2Bucket {
	get(key: string): Promise<R2ObjectBody | null>;
	put(
		key: string,
		value: ArrayBuffer | Uint8Array | string | ReadableStream,
		options?: { httpMetadata?: { contentType?: string; cacheControl?: string } }
	): Promise<unknown>;
}

export interface SendEmailBinding {
	send(message: unknown): Promise<void>;
}

export interface Env {
	DB: D1Database;
	AVATAR_R2?: R2Bucket;
	EMAIL?: SendEmailBinding;
	SITE_ORIGIN?: string;
	TURNSTILE_SECRET_KEY?: string;
	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
	ADMIN_GITHUB_ID?: string;
	SESSION_SECRET?: string;
	AVATAR_HASH_SALT?: string;
	IP_HASH_SALT?: string;
	EMAIL_ENCRYPTION_KEY?: string;
	EMAIL_HASH_SALT?: string;
	GRAVATAR_UPSTREAM?: string;
	NOTIFY_EMAIL_TO?: string;
	NOTIFY_EMAIL_FROM?: string;
	RESEND_API_KEY?: string;
	RESEND_WEBHOOK_SECRET?: string;
}

export interface PagesContext<P extends Record<string, string> = Record<string, string>> {
	request: Request;
	env: Env;
	params: P;
	waitUntil(promise: Promise<unknown>): void;
	next(): Promise<Response>;
}

export type CommentStatus = "pending" | "approved" | "rejected";
export type NotifyStatus = "none" | "pending_confirm" | "active" | "unsubscribed";

export interface PublicComment {
	id: number;
	slug: string;
	parent_id: number | null;
	author_name: string;
	author_url: string;
	avatar_url: string | null;
	content: string;
	is_admin: boolean;
	created_at: number;
}

export interface AdminComment extends PublicComment {
	status: CommentStatus;
	user_agent: string;
	notify_status: NotifyStatus;
	notify_email: string;
	notify_email_masked: string;
	email_opted_out: boolean;
	notify_last_error: string;
	can_retry_notify: boolean;
}
