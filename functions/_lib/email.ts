import type { Env } from "./types";

function escapeHtml(str: string): string {
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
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
	const excerpt =
		info.content.length > 500 ? `${info.content.slice(0, 500)}...` : info.content;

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

	const html = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #402e30; max-width: 600px; margin: 0 auto; border: 1px solid #e2bbc0; border-radius: 8px; overflow: hidden;">
  <div style="background: #cc9aa2; color: #fff; padding: 14px 18px; font-weight: bold;">
    Imken发电厂 · 新评论待审核
  </div>
  <div style="padding: 18px; background: #fff;">
    <p style="margin: 0 0 8px;"><strong>文章：</strong><a href="${escapeHtml(postUrl)}" style="color: #a35b63;">${escapeHtml(info.slug)}</a></p>
    <p style="margin: 0 0 12px;"><strong>评论者：</strong>${escapeHtml(info.authorName)} (#${info.commentId})</p>
    <div style="background: #fbeff0; border-left: 4px solid #cc9aa2; padding: 12px 14px; white-space: pre-wrap; word-break: break-word;">${escapeHtml(excerpt)}</div>
    <p style="margin: 18px 0 0;">
      <a href="${escapeHtml(adminUrl)}" style="display: inline-block; background: #cc9aa2; color: #fff; text-decoration: none; padding: 8px 16px; border-radius: 6px;">前往审核后台</a>
    </p>
  </div>
</div>`.trim();

	// Strategy 1: Resend HTTP API
	if (env.RESEND_API_KEY) {
		try {
			const res = await fetch("https://api.resend.com/emails", {
				method: "POST",
				headers: {
					Authorization: `Bearer ${env.RESEND_API_KEY}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					from: `Imken发电厂 <${from}>`,
					to: [to],
					subject,
					text,
					html,
				}),
			});
			if (!res.ok) {
				console.error("Resend email failed:", res.status, await res.text());
			}
		} catch (err) {
			console.error("Resend email error:", err);
		}
		return;
	}

	// Strategy 2: Cloudflare Native Email Sending Binding (free for verified destination addresses)
	if (env.EMAIL && typeof env.EMAIL.send === "function") {
		try {
			await env.EMAIL.send({
				from,
				to,
				subject,
				text,
				html,
			});
		} catch (err) {
			console.error("Cloudflare Email Sending error:", err);
		}
	}
}
