import { decryptString, signToken, verifyToken } from "./crypto";
import type { Env, NotifyStatus } from "./types";

function escapeHtml(str: string): string {
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function excerptText(str: string, maxLen = 400): string {
	const trimmed = str.trim();
	return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

export function getNotifyEncryptionKey(env: Env): string {
	return env.EMAIL_ENCRYPTION_KEY?.trim() || env.SESSION_SECRET?.trim() || "";
}

export function getEmailHashSalt(env: Env): string {
	return (
		env.EMAIL_HASH_SALT?.trim() ||
		env.AVATAR_HASH_SALT?.trim() ||
		env.SESSION_SECRET?.trim() ||
		""
	);
}

export interface NotifyTokenPayload {
	cid: number;
	eh: string;
	sc: "confirm" | "unsubscribe";
	exp: number;
}

export async function createNotifyToken(
	env: Env,
	commentId: number,
	emailHash: string,
	scope: "confirm" | "unsubscribe"
): Promise<string | null> {
	const secret = getNotifyEncryptionKey(env);
	if (!secret) return null;
	const ttlMs =
		scope === "confirm" ? 30 * 24 * 3600 * 1000 : 365 * 24 * 3600 * 1000;
	return signToken<NotifyTokenPayload>(secret, {
		cid: commentId,
		eh: emailHash,
		sc: scope,
		exp: Date.now() + ttlMs,
	});
}

export async function verifyNotifyToken(
	env: Env,
	token: string
): Promise<NotifyTokenPayload | null> {
	const secret = getNotifyEncryptionKey(env);
	if (!secret || !token) return null;
	const payload = await verifyToken<NotifyTokenPayload>(secret, token);
	if (!payload) return null;
	if (
		!Number.isInteger(payload.cid) ||
		payload.cid <= 0 ||
		typeof payload.eh !== "string" ||
		!payload.eh ||
		(payload.sc !== "confirm" && payload.sc !== "unsubscribe")
	) {
		return null;
	}
	return payload;
}

function renderEmailShell(options: {
	heading: string;
	bodyHtml: string;
	footerHtml?: string;
}): string {
	return `<!doctype html>
<html lang="zh-CN">
<body style="margin:0;padding:24px 16px;background:#f8f7f6;color:#2b2627;font-family:'Source Han Serif SC','Noto Serif SC','Songti SC',Georgia,serif;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border-top:3px solid #cc9aa2;padding:28px 28px 24px;">
    <div style="font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','PingFang SC','Microsoft YaHei',sans-serif;font-size:12px;letter-spacing:0.06em;color:#8a7f81;margin-bottom:8px;">
      Imken发电厂
    </div>
    <h1 style="margin:0 0 18px;font-size:19px;line-height:1.45;font-weight:600;color:#2b2627;">
      ${escapeHtml(options.heading)}
    </h1>
    <div style="font-size:15px;line-height:1.75;color:#332d2e;">
      ${options.bodyHtml}
    </div>
    ${
			options.footerHtml
				? `<div style="margin-top:26px;padding-top:14px;border-top:1px solid #ece7e8;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','PingFang SC','Microsoft YaHei',sans-serif;font-size:12px;line-height:1.65;color:#8a7f81;">${options.footerHtml}</div>`
				: ""
		}
  </div>
</body>
</html>`.trim();
}

interface SendEmailOptions {
	to: string;
	subject: string;
	text: string;
	html: string;
	headers?: Record<string, string>;
}

interface SendEmailResult {
	ok: boolean;
	error?: string;
}

function summarizeResendError(status: number, rawBody: string): string {
	let detail = rawBody.trim();
	try {
		const parsed = JSON.parse(rawBody) as { message?: unknown; name?: unknown };
		if (typeof parsed.message === "string" && parsed.message.trim()) {
			detail = parsed.message.trim();
		} else if (typeof parsed.name === "string" && parsed.name.trim()) {
			detail = parsed.name.trim();
		}
	} catch {
		// keep raw text fallback
	}
	const compact = detail.replace(/\s+/g, " ").slice(0, 140);
	return compact ? `Resend ${status}: ${compact}` : `Resend HTTP ${status}`;
}

async function sleepMs(ms: number): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendViaResend(
	env: Env,
	opts: SendEmailOptions
): Promise<SendEmailResult> {
	if (!env.RESEND_API_KEY) {
		return { ok: false, error: "未配置 RESEND_API_KEY" };
	}
	const from = env.NOTIFY_EMAIL_FROM?.trim() || "noreply@notify.imken.moe";
	const payload = JSON.stringify({
		from: `Imken发电厂 <${from}>`,
		to: [opts.to],
		subject: opts.subject,
		text: opts.text,
		html: opts.html,
		...(opts.headers ? { headers: opts.headers } : {}),
	});

	let lastError = "Resend 发送失败";
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const res = await fetch("https://api.resend.com/emails", {
				method: "POST",
				headers: {
					Authorization: `Bearer ${env.RESEND_API_KEY}`,
					"Content-Type": "application/json",
				},
				body: payload,
			});
			if (res.ok) {
				return { ok: true };
			}
			const rawBody = await res.text().catch(() => "");
			lastError = summarizeResendError(res.status, rawBody);
			console.error("Resend email failed:", lastError);

			// Only retry once on 5xx transient server errors; never blindly retry 4xx
			if (res.status >= 500 && res.status < 600 && attempt === 0) {
				await sleepMs(1000);
				continue;
			}
			return { ok: false, error: lastError };
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			lastError = `网络异常: ${msg.slice(0, 120)}`;
			console.error("Resend email error:", err);
			if (attempt === 0) {
				await sleepMs(1000);
				continue;
			}
			return { ok: false, error: lastError };
		}
	}

	return { ok: false, error: lastError };
}

async function recordNotifyError(
	env: Env,
	commentId: number,
	message: string
): Promise<void> {
	await env.DB.prepare("UPDATE comments SET notify_last_error = ? WHERE id = ?")
		.bind(message.slice(0, 240), commentId)
		.run();
}

export interface NewCommentNotification {
	commentId: number;
	slug: string;
	authorName: string;
	content: string;
	siteOrigin: string;
}

export async function sendNewCommentNotification(
	env: Env,
	info: NewCommentNotification
): Promise<void> {
	const to = env.NOTIFY_EMAIL_TO?.trim();
	const from = env.NOTIFY_EMAIL_FROM?.trim() || "noreply@notify.imken.moe";
	if (!to) return;

	const adminUrl = `${info.siteOrigin}/admin`;
	const postUrl = `${info.siteOrigin}${info.slug}`;
	const excerpt = excerptText(info.content, 500);

	const subject = `[新评论待审核] ${info.authorName} 评论了 ${info.slug}`;
	const text = [
		`文章：${postUrl}`,
		`评论者：${info.authorName}`,
		`评论 ID：#${info.commentId}`,
		"",
		excerpt,
		"",
		`前往审核后台：${adminUrl}`,
	].join("\n");

	const html = renderEmailShell({
		heading: "新评论待审核",
		bodyHtml: `
      <p style="margin:0 0 8px;">文章：<a href="${escapeHtml(postUrl)}" style="color:#a35b63;">${escapeHtml(info.slug)}</a></p>
      <p style="margin:0 0 14px;">评论者：${escapeHtml(info.authorName)}（#${info.commentId}）</p>
      <div style="border-left:3px solid #cc9aa2;padding:10px 14px;background:#faf7f8;white-space:pre-wrap;word-break:break-word;">${escapeHtml(excerpt)}</div>
      <p style="margin:18px 0 0;">
        <a href="${escapeHtml(adminUrl)}" style="display:inline-block;background:#cc9aa2;color:#ffffff;text-decoration:none;padding:8px 16px;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','PingFang SC',sans-serif;font-size:13px;">前往审核后台</a>
      </p>
    `,
	});

	if (env.RESEND_API_KEY) {
		const res = await sendViaResend(env, { to, subject, text, html });
		if (res.ok) return;
	}

	// Fallback to Cloudflare Native Email Sending binding if configured
	if (env.EMAIL && typeof env.EMAIL.send === "function") {
		try {
			await env.EMAIL.send({ from, to, subject, text, html });
		} catch (err) {
			console.error("Cloudflare Email Sending error:", err);
		}
	}
}

interface NotifyCommentRow {
	id: number;
	slug: string;
	parent_id: number | null;
	author_name: string;
	content: string;
	status: string;
	is_admin: number;
	avatar_token: string;
	notify_status: NotifyStatus;
	notify_email_enc: string;
	notify_email_hash: string;
	confirm_sent_at: number | null;
	reply_notified_at: number | null;
}

type EmailPreferenceStatus = "verified" | "opted_out" | null;

async function getEmailPreference(
	env: Env,
	emailHash: string
): Promise<EmailPreferenceStatus> {
	if (!emailHash) return null;
	const row = await env.DB.prepare(
		"SELECT status FROM email_preferences WHERE email_hash = ?"
	)
		.bind(emailHash)
		.first<{ status: "verified" | "opted_out" }>();
	return row?.status ?? null;
}

async function clearCommentNotification(env: Env, commentId: number): Promise<void> {
	await env.DB.prepare(
		"UPDATE comments SET notify_status = 'unsubscribed', notify_email_enc = '', notify_email_masked = '' WHERE id = ?"
	)
		.bind(commentId)
		.run();
}

/**
 * Handle notification activation after a comment is approved:
 * - If email_hash is opted_out: clear notification silently.
 * - If email_hash is already verified: activate directly without sending a repeat confirmation email.
 * - Otherwise (first-time email): send approval + subscription confirmation email once (guarded by confirm_sent_at).
 */
export async function dispatchApprovalConfirmNotification(
	env: Env,
	siteOrigin: string,
	commentId: number
): Promise<void> {
	const row = await env.DB.prepare(
		`SELECT id, slug, parent_id, author_name, content, status, is_admin, avatar_token,
		        notify_status, notify_email_enc, notify_email_hash, confirm_sent_at, reply_notified_at
		 FROM comments WHERE id = ?`
	)
		.bind(commentId)
		.first<NotifyCommentRow>();

	if (
		!row ||
		row.status !== "approved" ||
		row.notify_status !== "pending_confirm" ||
		row.confirm_sent_at !== null ||
		!row.notify_email_enc ||
		!row.notify_email_hash
	) {
		return;
	}

	const pref = await getEmailPreference(env, row.notify_email_hash);
	if (pref === "opted_out") {
		await clearCommentNotification(env, row.id);
		return;
	}

	if (pref === "verified") {
		await env.DB.prepare(
			"UPDATE comments SET notify_status = 'active', confirm_sent_at = ?, notify_last_error = '' WHERE id = ? AND notify_status = 'pending_confirm'"
		)
			.bind(Date.now(), row.id)
			.run();
		return;
	}

	const encKey = getNotifyEncryptionKey(env);
	if (!encKey) {
		await recordNotifyError(env, row.id, "确认信失败：未配置邮件加密密钥");
		return;
	}
	if (!env.RESEND_API_KEY) {
		await recordNotifyError(env, row.id, "确认信失败：未配置 RESEND_API_KEY");
		return;
	}

	const toEmail = await decryptString(encKey, row.notify_email_enc);
	if (!toEmail) {
		await recordNotifyError(env, row.id, "确认信失败：无法解密收件邮箱");
		return;
	}

	const [confirmToken, unsubToken] = await Promise.all([
		createNotifyToken(env, row.id, row.notify_email_hash, "confirm"),
		createNotifyToken(env, row.id, row.notify_email_hash, "unsubscribe"),
	]);
	if (!confirmToken || !unsubToken) return;

	const commentUrl = `${siteOrigin}${row.slug}#comment-${row.id}`;
	const confirmUrl = `${siteOrigin}/notify?action=confirm&token=${encodeURIComponent(confirmToken)}`;
	const unsubPageUrl = `${siteOrigin}/notify?action=unsubscribe&token=${encodeURIComponent(unsubToken)}`;
	const oneClickUnsubUrl = `${siteOrigin}/api/notify?action=unsubscribe&token=${encodeURIComponent(unsubToken)}`;
	const excerpt = excerptText(row.content, 300);

	const subject = "你的评论已通过审核 · 确认接收后续变动通知";
	const text = [
		`${row.author_name}，你好：`,
		"",
		`你在 ${siteOrigin}${row.slug} 的评论已通过审核并公开显示：`,
		commentUrl,
		"",
		excerpt,
		"",
		"如果你希望在有新回复时收到邮件提醒，请打开下方链接确认：",
		confirmUrl,
		"",
		"若非本人操作或不需要提醒，忽略此邮件即可，我们不会再向你发送任何邮件。",
		`退订 / 拒收本站邮件：${unsubPageUrl}`,
	].join("\n");

	const html = renderEmailShell({
		heading: "你的评论已通过审核",
		bodyHtml: `
      <p style="margin:0 0 12px;">${escapeHtml(row.author_name)}，你好：</p>
      <p style="margin:0 0 14px;">你在 <a href="${escapeHtml(commentUrl)}" style="color:#a35b63;">${escapeHtml(row.slug)}</a> 的评论已经通过审核并显示。</p>
      <div style="border-left:3px solid #cc9aa2;padding:10px 14px;background:#faf7f8;white-space:pre-wrap;word-break:break-word;margin-bottom:18px;">${escapeHtml(excerpt)}</div>
      <p style="margin:0 0 16px;">由于你在留言时勾选了「评论有变动时通知我」，请点击下方按钮确认开启该条评论的回复提醒：</p>
      <p style="margin:0 0 16px;">
        <a href="${escapeHtml(confirmUrl)}" style="display:inline-block;background:#cc9aa2;color:#ffffff;text-decoration:none;padding:9px 18px;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','PingFang SC',sans-serif;font-size:13px;">确认接收后续变动通知</a>
      </p>
      <p style="margin:0;font-size:13px;color:#7a7072;">如果你不点击确认（或这不是你本人留下的评论），系统不会再向此邮箱发送后续邮件。</p>
    `,
		footerHtml: `
      查看评论：<a href="${escapeHtml(commentUrl)}" style="color:#8a7f81;">${escapeHtml(commentUrl)}</a><br/>
      不再接收本站邮件：<a href="${escapeHtml(unsubPageUrl)}" style="color:#8a7f81;">点击退订或拒收</a>
    `,
	});

	const result = await sendViaResend(env, {
		to: toEmail,
		subject,
		text,
		html,
		headers: {
			"List-Unsubscribe": `<${oneClickUnsubUrl}>`,
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		},
	});

	if (result.ok) {
		await env.DB.prepare(
			"UPDATE comments SET confirm_sent_at = ?, notify_last_error = '' WHERE id = ? AND confirm_sent_at IS NULL"
		)
			.bind(Date.now(), row.id)
			.run();
	} else {
		await recordNotifyError(
			env,
			row.id,
			`确认信失败：${result.error || "发送失败"}`
		);
	}
}

/**
 * Send reply notification to the parent comment's author once a reply is approved.
 * - If parent is `active`: sends standard reply notification.
 * - If parent is `pending_confirm` with `confirm_sent_at IS NULL` (admin replied directly to a pending comment):
 *   sends a single merged "approved + reply + confirm future notifications" email.
 * - Otherwise (unconfirmed after confirm email was already sent, or unsubscribed): does not send.
 */
export async function dispatchReplyNotification(
	env: Env,
	siteOrigin: string,
	replyCommentId: number
): Promise<void> {
	const reply = await env.DB.prepare(
		`SELECT id, slug, parent_id, author_name, content, status, is_admin, avatar_token,
		        notify_status, notify_email_enc, notify_email_hash, confirm_sent_at, reply_notified_at
		 FROM comments WHERE id = ?`
	)
		.bind(replyCommentId)
		.first<NotifyCommentRow>();

	if (
		!reply ||
		reply.status !== "approved" ||
		reply.parent_id === null ||
		reply.reply_notified_at !== null
	) {
		return;
	}

	const parent = await env.DB.prepare(
		`SELECT id, slug, parent_id, author_name, content, status, is_admin, avatar_token,
		        notify_status, notify_email_enc, notify_email_hash, confirm_sent_at, reply_notified_at
		 FROM comments WHERE id = ?`
	)
		.bind(reply.parent_id)
		.first<NotifyCommentRow>();

	if (
		!parent ||
		parent.status !== "approved" ||
		!parent.notify_email_enc ||
		!parent.notify_email_hash
	) {
		return;
	}

	// Skip self-reply
	if (
		(parent.notify_email_hash &&
			reply.notify_email_hash &&
			parent.notify_email_hash === reply.notify_email_hash) ||
		(parent.avatar_token &&
			reply.avatar_token &&
			parent.avatar_token === reply.avatar_token)
	) {
		return;
	}

	const parentPref = await getEmailPreference(env, parent.notify_email_hash);
	if (parentPref === "opted_out") {
		await clearCommentNotification(env, parent.id);
		return;
	}

	const isPendingFirstTime =
		parent.notify_status === "pending_confirm" && parent.confirm_sent_at === null;
	const isAutoActivatedVerified = isPendingFirstTime && parentPref === "verified";
	const isMergedApprovalWithReply = isPendingFirstTime && !isAutoActivatedVerified;
	const isActiveSubscriber = parent.notify_status === "active" || isAutoActivatedVerified;

	if (!isMergedApprovalWithReply && !isActiveSubscriber) {
		return;
	}

	if (isAutoActivatedVerified) {
		await env.DB.prepare(
			"UPDATE comments SET notify_status = 'active', confirm_sent_at = ?, notify_last_error = '' WHERE id = ? AND notify_status = 'pending_confirm'"
		)
			.bind(Date.now(), parent.id)
			.run();
	}

	const encKey = getNotifyEncryptionKey(env);
	if (!encKey) {
		await recordNotifyError(env, reply.id, "回复通知失败：未配置邮件加密密钥");
		return;
	}
	if (!env.RESEND_API_KEY) {
		await recordNotifyError(env, reply.id, "回复通知失败：未配置 RESEND_API_KEY");
		return;
	}

	const toEmail = await decryptString(encKey, parent.notify_email_enc);
	if (!toEmail) {
		await recordNotifyError(env, reply.id, "回复通知失败：无法解密收件邮箱");
		return;
	}

	const unsubToken = await createNotifyToken(
		env,
		parent.id,
		parent.notify_email_hash,
		"unsubscribe"
	);
	if (!unsubToken) return;

	const confirmToken = isMergedApprovalWithReply
		? await createNotifyToken(env, parent.id, parent.notify_email_hash, "confirm")
		: null;

	const replyUrl = `${siteOrigin}${reply.slug}#comment-${reply.id}`;
	const unsubPageUrl = `${siteOrigin}/notify?action=unsubscribe&token=${encodeURIComponent(unsubToken)}`;
	const oneClickUnsubUrl = `${siteOrigin}/api/notify?action=unsubscribe&token=${encodeURIComponent(unsubToken)}`;
	const confirmUrl = confirmToken
		? `${siteOrigin}/notify?action=confirm&token=${encodeURIComponent(confirmToken)}`
		: "";

	const parentExcerpt = excerptText(parent.content, 200);
	const replyExcerpt = excerptText(reply.content, 400);
	const replierLabel = reply.is_admin ? `${reply.author_name}（站长）` : reply.author_name;

	const subject = isMergedApprovalWithReply
		? `你的评论已通过审核并收到 ${reply.author_name} 的回复`
		: `${reply.author_name} 回复了你的评论`;

	const textLines = [
		`${parent.author_name}，你好：`,
		"",
		isMergedApprovalWithReply
			? `你在 ${siteOrigin}${reply.slug} 的评论已通过审核，并收到了 ${replierLabel} 的回复：`
			: `${replierLabel} 回复了你在 ${siteOrigin}${reply.slug} 的评论：`,
		"",
		`> ${parentExcerpt}`,
		"",
		replyExcerpt,
		"",
		`查看回复：${replyUrl}`,
	];

	if (isMergedApprovalWithReply && confirmUrl) {
		textLines.push(
			"",
			"如需继续接收该条评论的后续变动通知，请点击确认：",
			confirmUrl,
			"若不点击确认，系统不会再发送后续提醒。"
		);
	}
	textLines.push("", `退订通知：${unsubPageUrl}`);

	const html = renderEmailShell({
		heading: isMergedApprovalWithReply
			? "你的评论已通过审核并收到回复"
			: `${reply.author_name} 回复了你的评论`,
		bodyHtml: `
      <p style="margin:0 0 12px;">${escapeHtml(parent.author_name)}，你好：</p>
      <p style="margin:0 0 14px;">${
				isMergedApprovalWithReply
					? `你在 <a href="${escapeHtml(replyUrl)}" style="color:#a35b63;">${escapeHtml(reply.slug)}</a> 的评论已通过审核，并收到 <strong>${escapeHtml(replierLabel)}</strong> 的回复：`
					: `<strong>${escapeHtml(replierLabel)}</strong> 回复了你在 <a href="${escapeHtml(replyUrl)}" style="color:#a35b63;">${escapeHtml(reply.slug)}</a> 的评论：`
			}</p>
      <div style="border-left:2px solid #dcd5d6;padding:6px 12px;color:#7a7072;font-size:13px;white-space:pre-wrap;word-break:break-word;margin-bottom:12px;">${escapeHtml(parentExcerpt)}</div>
      <div style="border-left:3px solid #cc9aa2;padding:10px 14px;background:#faf7f8;white-space:pre-wrap;word-break:break-word;margin-bottom:18px;">${escapeHtml(replyExcerpt)}</div>
      <p style="margin:0 0 16px;">
        <a href="${escapeHtml(replyUrl)}" style="display:inline-block;background:#cc9aa2;color:#ffffff;text-decoration:none;padding:9px 18px;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','PingFang SC',sans-serif;font-size:13px;">查看回复</a>
        ${
					isMergedApprovalWithReply && confirmUrl
						? `&nbsp;&nbsp;<a href="${escapeHtml(confirmUrl)}" style="display:inline-block;border:1px solid #cc9aa2;color:#a35b63;text-decoration:none;padding:8px 16px;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','PingFang SC',sans-serif;font-size:13px;">确认接收后续变动通知</a>`
						: ""
				}
      </p>
      ${
				isMergedApprovalWithReply
					? `<p style="margin:0;font-size:13px;color:#7a7072;">如果你不点击「确认接收后续变动通知」，之后有其他回复时将不再发信打扰。</p>`
					: ""
			}
    `,
		footerHtml: `
      退订本条评论或本站全部通知：<a href="${escapeHtml(unsubPageUrl)}" style="color:#8a7f81;">管理 / 退订</a>
    `,
	});

	const result = await sendViaResend(env, {
		to: toEmail,
		subject,
		text: textLines.join("\n"),
		html,
		headers: {
			"List-Unsubscribe": `<${oneClickUnsubUrl}>`,
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		},
	});

	if (result.ok) {
		const now = Date.now();
		await env.DB.prepare(
			"UPDATE comments SET reply_notified_at = ?, notify_last_error = '' WHERE id = ? AND reply_notified_at IS NULL"
		)
			.bind(now, reply.id)
			.run();
		if (isMergedApprovalWithReply) {
			await env.DB.prepare(
				"UPDATE comments SET confirm_sent_at = ?, notify_last_error = '' WHERE id = ? AND confirm_sent_at IS NULL"
			)
				.bind(now, parent.id)
				.run();
		}
	} else {
		await recordNotifyError(
			env,
			reply.id,
			`回复通知失败：${result.error || "发送失败"}`
		);
	}
}
