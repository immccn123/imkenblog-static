import {
	buildCookie,
	createAdminSessionCookie,
	createEditorTokenCookie,
	OAUTH_STATE_COOKIE_NAME,
	parseCookies,
	resolveSiteOrigin,
	sanitizeReturnTo,
	type OAuthStatePayload,
} from "../../_lib/auth";
import { timingSafeEqual, verifyToken } from "../../_lib/crypto";
import { json } from "../../_lib/http";
import type { PagesContext } from "../../_lib/types";

export async function onRequestGet(context: PagesContext): Promise<Response> {
	const { request, env } = context;

	if (
		!env.GITHUB_CLIENT_ID ||
		!env.GITHUB_CLIENT_SECRET ||
		!env.ADMIN_GITHUB_ID ||
		!env.SESSION_SECRET
	) {
		return json({ error: "GitHub OAuth is not configured" }, 500);
	}

	const url = new URL(request.url);
	const code = (url.searchParams.get("code") || "").trim();
	const state = (url.searchParams.get("state") || "").trim();
	if (!code || !state) {
		return json({ error: "Missing code or state" }, 400);
	}

	const cookies = parseCookies(request);
	const rawStateCookie = cookies[OAUTH_STATE_COOKIE_NAME];
	if (!rawStateCookie) {
		return json({ error: "Missing OAuth state cookie" }, 400);
	}

	const statePayload = await verifyToken<OAuthStatePayload>(
		env.SESSION_SECRET,
		rawStateCookie
	);
	if (!statePayload || !timingSafeEqual(statePayload.state, state)) {
		return json({ error: "Invalid or expired OAuth state" }, 403);
	}

	const siteOrigin = resolveSiteOrigin(request, env);
	const redirectUri = `${siteOrigin}/api/auth/callback`;

	// Exchange OAuth code for access token
	const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
		method: "POST",
		headers: {
			Accept: "application/json",
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			client_id: env.GITHUB_CLIENT_ID,
			client_secret: env.GITHUB_CLIENT_SECRET,
			code,
			redirect_uri: redirectUri,
		}),
	});

	if (!tokenRes.ok) {
		return json({ error: "Failed to exchange GitHub OAuth code" }, 502);
	}

	const tokenData = (await tokenRes.json()) as {
		access_token?: string;
		error?: string;
	};
	if (!tokenData.access_token) {
		return json(
			{ error: tokenData.error || "GitHub OAuth did not return an access token" },
			403
		);
	}

	// Fetch authenticated GitHub user identity
	const userRes = await fetch("https://api.github.com/user", {
		headers: {
			Authorization: `Bearer ${tokenData.access_token}`,
			Accept: "application/vnd.github+json",
			"User-Agent": "ImkenBlog-AdminAuth/1.0",
		},
	});

	if (!userRes.ok) {
		return json({ error: "Failed to fetch GitHub user profile" }, 502);
	}

	const user = (await userRes.json()) as {
		id?: number;
		login?: string;
		avatar_url?: string;
	};

	// Strictly verify numeric GitHub ID matches configured admin (no email merge!)
	if (!user.id || String(user.id) !== String(env.ADMIN_GITHUB_ID)) {
		return new Response("Forbidden: GitHub account is not authorized as admin.", {
			status: 403,
			headers: {
				"Content-Type": "text/plain; charset=utf-8",
				"Set-Cookie": buildCookie(OAUTH_STATE_COOKIE_NAME, "", 0, request),
			},
		});
	}

	const sessionCookie = await createAdminSessionCookie(request, env, {
		githubId: String(user.id),
		login: user.login || "admin",
		avatarUrl: user.avatar_url || "",
	});

	const headers = new Headers();
	headers.set("Location", sanitizeReturnTo(statePayload.next));
	headers.set("Cache-Control", "no-store");
	headers.append("Set-Cookie", sessionCookie);
	if (statePayload.mode === "editor") {
		const editorTokenCookie = await createEditorTokenCookie(
			request,
			env,
			tokenData.access_token
		);
		headers.append("Set-Cookie", editorTokenCookie);
	}
	headers.append(
		"Set-Cookie",
		buildCookie(OAUTH_STATE_COOKIE_NAME, "", 0, request)
	);

	return new Response(null, { status: 302, headers });
}
