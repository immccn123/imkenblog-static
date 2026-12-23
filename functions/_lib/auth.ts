import { decryptString, encryptString, signToken, verifyToken } from "./crypto";
import type { Env } from "./types";

export const ADMIN_COOKIE_NAME = "imken_admin_session";
export const EDITOR_TOKEN_COOKIE_NAME = "imken_editor_gh_token";
export const OAUTH_STATE_COOKIE_NAME = "imken_oauth_state";

export interface AdminSession {
	githubId: string;
	login: string;
	avatarUrl: string;
	exp: number;
}

export interface OAuthStatePayload {
	state: string;
	next: string;
	mode: "admin" | "editor";
	exp: number;
}

export function parseCookies(request: Request): Record<string, string> {
	const header = request.headers.get("Cookie");
	if (!header) return {};
	const result: Record<string, string> = {};
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		const key = part.slice(0, eq).trim();
		const val = part.slice(eq + 1).trim();
		if (key) result[key] = decodeURIComponent(val);
	}
	return result;
}

export function buildCookie(
	name: string,
	value: string,
	maxAgeSeconds: number,
	request: Request
): string {
	const isHttps = new URL(request.url).protocol === "https:";
	const attrs = [
		`${name}=${encodeURIComponent(value)}`,
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		`Max-Age=${maxAgeSeconds}`,
	];
	if (isHttps) attrs.push("Secure");
	return attrs.join("; ");
}

export function sanitizeReturnTo(raw: string | null | undefined): string {
	if (!raw) return "/admin";
	const trimmed = raw.trim();
	// Strictly allow relative same-origin paths only (prevent open redirects)
	if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
		return "/admin";
	}
	return trimmed;
}

export function resolveSiteOrigin(request: Request, env: Env): string {
	if (env.SITE_ORIGIN) {
		return env.SITE_ORIGIN.replace(/\/+$/, "");
	}
	return new URL(request.url).origin;
}

export async function getAdminSession(
	request: Request,
	env: Env
): Promise<AdminSession | null> {
	if (!env.SESSION_SECRET || !env.ADMIN_GITHUB_ID) return null;
	const cookies = parseCookies(request);
	const raw = cookies[ADMIN_COOKIE_NAME];
	if (!raw) return null;

	const session = await verifyToken<AdminSession>(env.SESSION_SECRET, raw);
	if (!session) return null;
	if (String(session.githubId) !== String(env.ADMIN_GITHUB_ID)) return null;
	return session;
}

export async function createAdminSessionCookie(
	request: Request,
	env: Env,
	session: Omit<AdminSession, "exp">
): Promise<string> {
	if (!env.SESSION_SECRET) {
		throw new Error("SESSION_SECRET is not configured");
	}
	const ttlSeconds = 7 * 24 * 3600;
	const token = await signToken<AdminSession>(env.SESSION_SECRET, {
		...session,
		exp: Date.now() + ttlSeconds * 1000,
	});
	return buildCookie(ADMIN_COOKIE_NAME, token, ttlSeconds, request);
}

export async function createEditorTokenCookie(
	request: Request,
	env: Env,
	githubAccessToken: string
): Promise<string> {
	if (!env.SESSION_SECRET) {
		throw new Error("SESSION_SECRET is not configured");
	}
	const ttlSeconds = 7 * 24 * 3600;
	const encrypted = await encryptString(env.SESSION_SECRET, githubAccessToken);
	return buildCookie(EDITOR_TOKEN_COOKIE_NAME, encrypted, ttlSeconds, request);
}

export async function readEditorTokenCookie(
	request: Request,
	env: Env
): Promise<string | null> {
	if (!env.SESSION_SECRET) return null;
	const cookies = parseCookies(request);
	const raw = cookies[EDITOR_TOKEN_COOKIE_NAME];
	if (!raw) return null;
	return decryptString(env.SESSION_SECRET, raw);
}
