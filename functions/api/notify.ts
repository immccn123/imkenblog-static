import { verifyNotifyToken } from "../_lib/email";
import { json } from "../_lib/http";
import type { CommentStatus, NotifyStatus, PagesContext } from "../_lib/types";

interface CommentNotifyMetaRow {
	id: number;
	slug: string;
	author_name: string;
	status: CommentStatus;
	notify_status: NotifyStatus;
	notify_email_enc: string;
	notify_email_hash: string;
	notify_email_masked: string;
}

/**
 * Read-only inspection endpoint so GET requests (including email security scanners)
 * never mutate subscription state.
 */
export async function onRequestGet(context: PagesContext): Promise<Response> {
	const { request, env } = context;
	const url = new URL(request.url);
	const token = (url.searchParams.get("token") || "").trim();

	const payload = await verifyNotifyToken(env, token);
	if (!payload) {
		return json({ error: "链接无效或已过期" }, 400);
	}

	const [row, prefRow] = await Promise.all([
		env.DB.prepare(
			`SELECT id, slug, author_name, status, notify_status, notify_email_enc, notify_email_hash, notify_email_masked
			 FROM comments WHERE id = ?`
		)
			.bind(payload.cid)
			.first<CommentNotifyMetaRow>(),
		env.DB.prepare("SELECT status FROM email_preferences WHERE email_hash = ?")
			.bind(payload.eh)
			.first<{ status: "verified" | "opted_out" }>(),
	]);

	if (!row) {
		return json({ error: "对应的评论不存在或已被删除" }, 404);
	}

	if (row.notify_email_hash && row.notify_email_hash !== payload.eh) {
		return json({ error: "链接与该评论不匹配" }, 400);
	}

	return json({
		ok: true,
		scope: payload.sc,
		commentId: row.id,
		slug: row.slug,
		authorName: row.author_name,
		commentStatus: row.status,
		notifyStatus: row.notify_status,
		emailMasked: row.notify_email_masked || "",
		optedOut: prefRow?.status === "opted_out",
	});
}

type NotifyAction = "confirm" | "unsubscribe" | "unsubscribe_all";

/**
 * Supports:
 * 1. JSON POST from /notify confirmation page: { token, action }
 * 2. RFC 8058 One-Click Unsubscribe POST from email clients:
 *    POST /api/notify?action=unsubscribe&token=... (form body List-Unsubscribe=One-Click)
 */
export async function onRequestPost(context: PagesContext): Promise<Response> {
	const { request, env } = context;
	const url = new URL(request.url);

	let token = (url.searchParams.get("token") || "").trim();
	let action = (url.searchParams.get("action") || "").trim() as NotifyAction | "";

	const contentType = (request.headers.get("Content-Type") || "").toLowerCase();
	if (contentType.includes("application/json")) {
		try {
			const body = (await request.json()) as { token?: unknown; action?: unknown };
			if (typeof body.token === "string" && body.token.trim()) {
				token = body.token.trim();
			}
			if (typeof body.action === "string" && body.action.trim()) {
				action = body.action.trim() as NotifyAction;
			}
		} catch {
			return json({ error: "无效的请求格式" }, 400);
		}
	} else if (!action && contentType.includes("application/x-www-form-urlencoded")) {
		const raw = await request.text();
		if (raw.includes("List-Unsubscribe=One-Click")) {
			action = "unsubscribe";
		}
	}

	if (action !== "confirm" && action !== "unsubscribe" && action !== "unsubscribe_all") {
		return json({ error: "无效的操作类型" }, 400);
	}

	const payload = await verifyNotifyToken(env, token);
	if (!payload) {
		return json({ error: "链接无效或已过期" }, 400);
	}

	const row = await env.DB.prepare(
		`SELECT id, slug, author_name, status, notify_status, notify_email_enc, notify_email_hash, notify_email_masked
		 FROM comments WHERE id = ?`
	)
		.bind(payload.cid)
		.first<CommentNotifyMetaRow>();

	if (action === "unsubscribe_all") {
		const now = Date.now();
		await env.DB.prepare(
			`UPDATE comments
			 SET notify_status = 'unsubscribed', notify_email_enc = '', notify_email_masked = '', notify_last_error = ''
			 WHERE notify_email_hash = ?`
		)
			.bind(payload.eh)
			.run();
		await env.DB.prepare(
			"INSERT OR REPLACE INTO email_preferences (email_hash, status, updated_at) VALUES (?, 'opted_out', ?)"
		)
			.bind(payload.eh, now)
			.run();

		return json({
			ok: true,
			notifyStatus: "unsubscribed",
			optedOut: true,
			message: "已退订该邮箱在本站的全部评论通知，后续不会再向此邮箱发信。",
		});
	}

	if (!row) {
		if (action === "unsubscribe") {
			return json({
				ok: true,
				notifyStatus: "unsubscribed",
				message: "对应的评论已不存在，不会再发送通知。",
			});
		}
		return json({ error: "对应的评论不存在或已被删除" }, 404);
	}

	if (row.notify_email_hash && row.notify_email_hash !== payload.eh) {
		return json({ error: "链接与该评论不匹配" }, 400);
	}

	if (action === "unsubscribe") {
		await env.DB.prepare(
			`UPDATE comments
			 SET notify_status = 'unsubscribed', notify_email_enc = '', notify_email_masked = '', notify_last_error = ''
			 WHERE id = ?`
		)
			.bind(row.id)
			.run();

		return json({
			ok: true,
			notifyStatus: "unsubscribed",
			message: "已退订本条评论的邮件通知，并清除已保存的邮箱信息。",
		});
	}

	// action === "confirm"
	if (payload.sc !== "confirm") {
		return json({ error: "该链接仅用于退订，不能用于确认订阅" }, 400);
	}

	const prefRow = await env.DB.prepare(
		"SELECT status FROM email_preferences WHERE email_hash = ?"
	)
		.bind(payload.eh)
		.first<{ status: "verified" | "opted_out" }>();
	if (prefRow?.status === "opted_out") {
		return json({ error: "该邮箱已设置拒收本站邮件，无法开启通知" }, 400);
	}

	if (row.status !== "approved") {
		return json({ error: "该评论尚未处于公开通过状态" }, 400);
	}

	if (row.notify_status === "active") {
		await env.DB.prepare(
			"INSERT OR REPLACE INTO email_preferences (email_hash, status, updated_at) VALUES (?, 'verified', ?)"
		)
			.bind(payload.eh, Date.now())
			.run();
		return json({
			ok: true,
			notifyStatus: "active",
			message: "你已确认接收该条评论的后续变动通知。",
		});
	}

	if (row.notify_status !== "pending_confirm" || !row.notify_email_enc) {
		return json({ error: "该条评论的通知已取消或已失效，无法确认" }, 400);
	}

	const now = Date.now();
	await env.DB.prepare(
		"UPDATE comments SET notify_status = 'active' WHERE id = ? AND notify_status = 'pending_confirm'"
	)
		.bind(row.id)
		.run();
	await env.DB.prepare(
		"INSERT OR REPLACE INTO email_preferences (email_hash, status, updated_at) VALUES (?, 'verified', ?)"
	)
		.bind(payload.eh, now)
		.run();

	return json({
		ok: true,
		notifyStatus: "active",
		message: "确认成功，该条评论后续有新回复时会向你发送邮件通知（同一邮箱后续评论勾选通知将自动生效，无需重复确认）。",
	});
}
