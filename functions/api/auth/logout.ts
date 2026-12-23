import {
	ADMIN_COOKIE_NAME,
	buildCookie,
	EDITOR_TOKEN_COOKIE_NAME,
} from "../../_lib/auth";
import type { PagesContext } from "../../_lib/types";

export async function onRequestPost(context: PagesContext): Promise<Response> {
	const headers = new Headers({
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
	});
	headers.append(
		"Set-Cookie",
		buildCookie(ADMIN_COOKIE_NAME, "", 0, context.request)
	);
	headers.append(
		"Set-Cookie",
		buildCookie(EDITOR_TOKEN_COOKIE_NAME, "", 0, context.request)
	);
	return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}
