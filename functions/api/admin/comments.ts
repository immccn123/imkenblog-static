import { getAdminSession } from "../../_lib/auth";
import { json } from "../../_lib/http";
import type { AdminComment, CommentStatus, PagesContext } from "../../_lib/types";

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
					`SELECT id, slug, parent_id, author_name, author_url, avatar_token, content, status, is_admin, user_agent, created_at
					 FROM comments
					 ORDER BY created_at DESC
					 LIMIT 200`
				)
			: env.DB.prepare(
					`SELECT id, slug, parent_id, author_name, author_url, avatar_token, content, status, is_admin, user_agent, created_at
					 FROM comments
					 WHERE status = ?
					 ORDER BY created_at DESC
					 LIMIT 200`
				).bind(statusFilter);

	const rowsRes = await query.all<DbAdminRow>();
	const comments: AdminComment[] = (rowsRes.results || []).map((r) => ({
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
	}));

	return json({ comments, counts });
}
