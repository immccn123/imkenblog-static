import { getAdminSession } from "../../_lib/auth";
import { json } from "../../_lib/http";
import type { PagesContext } from "../../_lib/types";

export async function onRequestGet(context: PagesContext): Promise<Response> {
	const session = await getAdminSession(context.request, context.env);
	if (!session) {
		return json({ authenticated: false });
	}
	return json({
		authenticated: true,
		login: session.login,
		avatarUrl: session.avatarUrl,
	});
}
