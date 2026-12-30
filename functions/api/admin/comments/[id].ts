import { getAdminSession, resolveSiteOrigin } from "../../../_lib/auth";
import {
	dispatchApprovalConfirmNotification,
	dispatchReplyNotification,
} from "../../../_lib/email";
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

	let body: {
		status?: unknown;
		skip_confirm_email?: unknown;
		notify_action?: unknown;
	};
	try {
		body = (await request.json()) as {
			status?: unknown;
			skip_confirm_email?: unknown;
			notify_action?: unknown;
		};
	} catch {
		return json({ error: "Invalid JSON body" }, 400);
	}

	if (body.notify_action === "cancel") {
		const res = await env.DB.prepare(
			"UPDATE comments SET notify_status = 'unsubscribed', notify_email_enc = '', notify_email_masked = '', notify_last_error = '' WHERE id = ?"
		)
			.bind(id)
			.run();
		if (!res.meta.changes) {
			return json({ error: "Comment not found" }, 404);
		}
		return json({ ok: true, id, notify_status: "unsubscribed" });
	}

	if (body.notify_action === "retry") {
		const row = await env.DB.prepare(
			`SELECT id, parent_id, status, notify_status, confirm_sent_at, reply_notified_at
			 FROM comments WHERE id = ?`
		)
			.bind(id)
			.first<{
				id: number;
				parent_id: number | null;
				status: CommentStatus;
				notify_status: string;
				confirm_sent_at: number | null;
				reply_notified_at: number | null;
			}>();
		if (!row) {
			return json({ error: "Comment not found" }, 404);
		}
		if (row.status !== "approved") {
			return json({ error: "仅支持对已通过审核的评论重发通知" }, 400);
		}

		const siteOrigin = resolveSiteOrigin(request, env);
		if (row.notify_status === "pending_confirm" && row.confirm_sent_at === null) {
			await dispatchApprovalConfirmNotification(env, siteOrigin, id);
		}
		if (row.parent_id !== null && row.reply_notified_at === null) {
			await dispatchReplyNotification(env, siteOrigin, id);
		}

		const after = await env.DB.prepare(
			"SELECT notify_last_error FROM comments WHERE id = ?"
		)
			.bind(id)
			.first<{ notify_last_error: string }>();

		return json({
			ok: true,
			id,
			notify_last_error: after?.notify_last_error || "",
		});
	}

	if (
		typeof body.status !== "string" ||
		!ALLOWED_STATUS.has(body.status as CommentStatus)
	) {
		return json({ error: "Invalid status value" }, 400);
	}

	const existing = await env.DB.prepare(
		"SELECT id, parent_id, status FROM comments WHERE id = ?"
	)
		.bind(id)
		.first<{ id: number; parent_id: number | null; status: CommentStatus }>();

	if (!existing) {
		return json({ error: "Comment not found" }, 404);
	}

	await env.DB.prepare("UPDATE comments SET status = ? WHERE id = ?")
		.bind(body.status, id)
		.run();

	if (body.status === "approved") {
		const siteOrigin = resolveSiteOrigin(request, env);
		const skipConfirm = body.skip_confirm_email === true;

		if (!skipConfirm) {
			context.waitUntil(dispatchApprovalConfirmNotification(env, siteOrigin, id));
		}
		if (existing.parent_id !== null) {
			context.waitUntil(dispatchReplyNotification(env, siteOrigin, id));
		}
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
