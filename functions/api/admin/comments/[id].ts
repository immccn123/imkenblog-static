import { getAdminSession } from "../../../_lib/auth";
import { json } from "../../../_lib/http";
import type { CommentStatus, PagesContext } from "../../../_lib/types";

const ALLOWED_STATUS = new Set<CommentStatus>(["pending", "approved", "rejected"]);

export async function onRequestPatch(
	context: PagesContext<{ id: string }>
): Promise<Response> {
	const { request, env, params } = context;
	const session = await getAdminSession(request, env);
	if (!session) {
		return json({ error: "Unauthorized" }, 401);
	}

	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) {
		return json({ error: "Invalid comment id" }, 400);
	}

	let body: { status?: unknown };
	try {
		body = (await request.json()) as { status?: unknown };
	} catch {
		return json({ error: "Invalid JSON body" }, 400);
	}

	if (
		typeof body.status !== "string" ||
		!ALLOWED_STATUS.has(body.status as CommentStatus)
	) {
		return json({ error: "Invalid status value" }, 400);
	}

	const res = await env.DB.prepare("UPDATE comments SET status = ? WHERE id = ?")
		.bind(body.status, id)
		.run();

	if (!res.meta.changes) {
		return json({ error: "Comment not found" }, 404);
	}

	return json({ ok: true, id, status: body.status });
}

export async function onRequestDelete(
	context: PagesContext<{ id: string }>
): Promise<Response> {
	const { request, env, params } = context;
	const session = await getAdminSession(request, env);
	if (!session) {
		return json({ error: "Unauthorized" }, 401);
	}

	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) {
		return json({ error: "Invalid comment id" }, 400);
	}

	const res = await env.DB.prepare("DELETE FROM comments WHERE id = ?")
		.bind(id)
		.run();

	if (!res.meta.changes) {
		return json({ error: "Comment not found" }, 404);
	}

	return json({ ok: true, id });
}
