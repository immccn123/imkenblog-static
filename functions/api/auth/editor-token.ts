import { getAdminSession, readEditorTokenCookie } from "../../_lib/auth";
import { json } from "../../_lib/http";
import type { PagesContext } from "../../_lib/types";

export async function onRequestGet(context: PagesContext): Promise<Response> {
	const { request, env } = context;
	const session = await getAdminSession(request, env);
	if (!session) {
		return json({ authenticated: false });
	}

	const token = await readEditorTokenCookie(request, env);
	if (!token) {
		return json({
			authenticated: false,
			hasAdminSession: true,
			login: session.login,
		});
	}

	return json({
		authenticated: true,
		token,
		login: session.login,
		avatarUrl: session.avatarUrl,
	});
}
