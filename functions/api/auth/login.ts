import {
	buildCookie,
	OAUTH_STATE_COOKIE_NAME,
	resolveSiteOrigin,
	sanitizeReturnTo,
	type OAuthStatePayload,
} from "../../_lib/auth";
import { randomHex, signToken } from "../../_lib/crypto";
import { json } from "../../_lib/http";
import type { PagesContext } from "../../_lib/types";

export async function onRequestGet(context: PagesContext): Promise<Response> {
	const { request, env } = context;

	if (!env.GITHUB_CLIENT_ID || !env.SESSION_SECRET) {
		return json({ error: "GitHub OAuth is not configured" }, 500);
	}

	const url = new URL(request.url);
	const mode = url.searchParams.get("mode") === "editor" ? "editor" : "admin";
	const next = sanitizeReturnTo(
		url.searchParams.get("next") || (mode === "editor" ? "/editor" : "/admin")
	);
	const state = randomHex(20);
	const ttlSeconds = 600;

	const signedState = await signToken<OAuthStatePayload>(env.SESSION_SECRET, {
		state,
		next,
		mode,
		exp: Date.now() + ttlSeconds * 1000,
	});

	const siteOrigin = resolveSiteOrigin(request, env);
	const redirectUri = `${siteOrigin}/api/auth/callback`;

	const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
	authorizeUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
	authorizeUrl.searchParams.set("redirect_uri", redirectUri);
	authorizeUrl.searchParams.set("scope", mode === "editor" ? "read:user repo" : "read:user");
	authorizeUrl.searchParams.set("state", state);

	return new Response(null, {
		status: 302,
		headers: {
			Location: authorizeUrl.toString(),
			"Set-Cookie": buildCookie(
				OAUTH_STATE_COOKIE_NAME,
				signedState,
				ttlSeconds,
				request
			),
			"Cache-Control": "no-store",
		},
	});
}
