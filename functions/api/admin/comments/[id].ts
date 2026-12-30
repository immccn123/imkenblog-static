import { getAdminSession, resolveSiteOrigin } from "../../../_lib/auth";
import {
	computeEmailHash,
	decryptString,
	encryptString,
	maskEmail,
} from "../../../_lib/crypto";
import {
	dispatchApprovalConfirmNotification,
	dispatchReplyNotification,
	getEmailHashSalt,
	getNotifyEncryptionKey,
} from "../../../_lib/email";
import { json } from "../../../_lib/http";
import type { CommentStatus, NotifyStatus, PagesContext } from "../../../_lib/types";

const ALLOWED_STATUS = new Set<CommentStatus>(["pending", "approved", "rejected"]);
const ALLOWED_NOTIFY_STATUS = new Set<NotifyStatus>([
	"none",
	"pending_confirm",
	"active",
	"unsubscribed",
]);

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
		notify_status?: unknown;
		notify_email?: unknown;
		clear_optout?: unknown;
	};
	try {
		body = (await request.json()) as typeof body;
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

	if (body.notify_action === "update") {
		if (
			typeof body.notify_status !== "string" ||
			!ALLOWED_NOTIFY_STATUS.has(body.notify_status as NotifyStatus)
		) {
			return json({ error: "无效的订阅状态" }, 400);
		}
		const targetStatus = body.notify_status as NotifyStatus;
		const clearOptOut = body.clear_optout === true;

		const row = await env.DB.prepare(
			`SELECT id, notify_email_enc, notify_email_hash, notify_email_masked, confirm_sent_at
			 FROM comments WHERE id = ?`
		)
			.bind(id)
			.first<{
				id: number;
				notify_email_enc: string;
				notify_email_hash: string;
				notify_email_masked: string;
				confirm_sent_at: number | null;
			}>();

		if (!row) {
			return json({ error: "Comment not found" }, 404);
		}

		const encKey = getNotifyEncryptionKey(env);
		const emailHashSalt = getEmailHashSalt(env);

		let targetEmail = "";
		if (typeof body.notify_email === "string") {
			targetEmail = body.notify_email.trim().toLowerCase();
		} else if (encKey && row.notify_email_enc) {
			targetEmail = ((await decryptString(encKey, row.notify_email_enc)) || "")
				.trim()
				.toLowerCase();
		}

		if (
			targetEmail &&
			(targetEmail.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail))
		) {
			return json({ error: "邮箱格式不正确" }, 400);
		}

		if (targetStatus === "unsubscribed") {
			await env.DB.prepare(
				`UPDATE comments
				 SET notify_status = 'unsubscribed',
				     notify_email_enc = '',
				     notify_email_masked = '',
				     notify_last_error = ''
				 WHERE id = ?`
			)
				.bind(id)
				.run();
			if (clearOptOut && row.notify_email_hash) {
				await env.DB.prepare(
					"DELETE FROM email_preferences WHERE email_hash = ? AND status = 'opted_out'"
				)
					.bind(row.notify_email_hash)
					.run();
			}
			return json({ ok: true, id, notify_status: "unsubscribed" });
		}

		if (
			(targetStatus === "active" || targetStatus === "pending_confirm") &&
			!targetEmail
		) {
			return json({ error: "开启或待确认订阅必须填写有效的邮箱地址" }, 400);
		}

		if (targetEmail && (!encKey || !emailHashSalt)) {
			return json({ error: "服务端未配置邮件加密密钥或哈希盐" }, 500);
		}

		const nextEmailHash = targetEmail
			? await computeEmailHash(emailHashSalt, targetEmail)
			: row.notify_email_hash;

		if (clearOptOut && nextEmailHash) {
			await env.DB.prepare(
				"DELETE FROM email_preferences WHERE email_hash = ? AND status = 'opted_out'"
			)
				.bind(nextEmailHash)
				.run();
		}

		if (targetStatus === "active" && nextEmailHash) {
			const pref = await env.DB.prepare(
				"SELECT status FROM email_preferences WHERE email_hash = ?"
			)
				.bind(nextEmailHash)
				.first<{ status: "verified" | "opted_out" }>();

			if (pref?.status === "opted_out") {
				return json(
					{
						error:
							"该邮箱当前处于整站拒收状态，请勾选「解除该邮箱整站拒收」后再设为已订阅",
					},
					400
				);
			}

			await env.DB.prepare(
				"INSERT OR REPLACE INTO email_preferences (email_hash, status, updated_at) VALUES (?, 'verified', ?)"
			)
				.bind(nextEmailHash, Date.now())
				.run();
		}

		const nextEmailEnc = targetEmail
			? await encryptString(encKey, targetEmail)
			: "";
		const nextEmailMasked = targetEmail ? maskEmail(targetEmail) : "";
		const nextConfirmSentAt =
			targetStatus === "active"
				? (row.confirm_sent_at ?? Date.now())
				: targetStatus === "pending_confirm"
					? null
					: row.confirm_sent_at;

		await env.DB.prepare(
			`UPDATE comments
			 SET notify_status = ?,
			     notify_email_enc = ?,
			     notify_email_hash = ?,
			     notify_email_masked = ?,
			     confirm_sent_at = ?,
			     notify_last_error = ''
			 WHERE id = ?`
		)
			.bind(
				targetStatus,
				nextEmailEnc,
				nextEmailHash,
				nextEmailMasked,
				nextConfirmSentAt,
				id
			)
			.run();

		return json({
			ok: true,
			id,
			notify_status: targetStatus,
			notify_email: targetEmail,
		});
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
