import { getAdminSession } from "../../_lib/auth";
import { json } from "../../_lib/http";
import type { AdminComment, CommentStatus, NotifyStatus, PagesContext } from "../../_lib/types";

interface DbAdminRow {
	id: number;
	slug: string;
	parent_id: number | null;
	author_name: string;
	author_url: string;
	avatar_token: string;
	content: string;
	status: CommentStatus;
	is_admin: number;
	user_agent: string;
	created_at: number;
	notify_status: NotifyStatus;
	notify_email_masked: string;
	confirm_sent_at: number | null;
	reply_notified_at: number | null;
	notify_last_error: string;
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
	const { request, env } = context;
	const session = await getAdminSession(request, env);
	if (!session) {
		return json({ error: "Unauthorized" }, 401);
	}

	const url = new URL(request.url);
	const statusFilter = (url.searchParams.get("status") || "pending").trim();
	const allowed = new Set(["pending", "approved", "rejected", "all"]);
	if (!allowed.has(statusFilter)) {
		return json({ error: "Invalid status filter" }, 400);
	}

	const countsRes = await env.DB.prepare(
		"SELECT status, COUNT(*) as cnt FROM comments GROUP BY status"
	).all<{ status: CommentStatus; cnt: number }>();

	const counts = { pending: 0, approved: 0, rejected: 0 };
	for (const row of countsRes.results || []) {
		if (row.status in counts) {
			counts[row.status] = Number(row.cnt) || 0;
		}
	}

	const query =
		statusFilter === "all"
			? env.DB.prepare(
					`SELECT id, slug, parent_id, author_name, author_url, avatar_token, content, status, is_admin, user_agent, created_at,
					        notify_status, notify_email_masked, confirm_sent_at, reply_notified_at, notify_last_error
					 FROM comments
					 ORDER BY created_at DESC
					 LIMIT 200`
				)
			: env.DB.prepare(
					`SELECT id, slug, parent_id, author_name, author_url, avatar_token, content, status, is_admin, user_agent, created_at,
					        notify_status, notify_email_masked, confirm_sent_at, reply_notified_at, notify_last_error
					 FROM comments
					 WHERE status = ?
					 ORDER BY created_at DESC
					 LIMIT 200`
				).bind(statusFilter);

	const rowsRes = await query.all<DbAdminRow>();
	const comments: AdminComment[] = (rowsRes.results || []).map((r) => {
		const lastErr = r.notify_last_error || "";
		const canRetryConfirm =
			r.status === "approved" &&
			(r.notify_status || "none") === "pending_confirm" &&
			r.confirm_sent_at === null &&
			lastErr.startsWith("确认信失败");
		const canRetryReply =
			r.status === "approved" &&
			r.parent_id !== null &&
			r.reply_notified_at === null &&
			lastErr.startsWith("回复通知失败");

		return {
			id: r.id,
			slug: r.slug,
			parent_id: r.parent_id,
			author_name: r.author_name,
			author_url: r.author_url,
			avatar_url: r.avatar_token ? `/api/avatar/${r.avatar_token}` : null,
			content: r.content,
			status: r.status,
			is_admin: r.is_admin === 1,
			user_agent: r.user_agent,
			created_at: r.created_at,
			notify_status: r.notify_status || "none",
			notify_email_masked: r.notify_email_masked || "",
			notify_last_error: lastErr,
			can_retry_notify: canRetryConfirm || canRetryReply,
		};
	});

	return json({ comments, counts });
}
