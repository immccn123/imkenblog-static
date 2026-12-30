import { computeEmailHash, verifySvixSignature } from "../../_lib/crypto";
import { getEmailHashSalt } from "../../_lib/email";
import { json } from "../../_lib/http";
import type { PagesContext } from "../../_lib/types";

interface ResendWebhookEvent {
	type?: string;
	data?: {
		to?: string | string[];
		bounce?: {
			type?: string;
			subType?: string;
		};
	};
}

function extractRecipients(toField: unknown): string[] {
	const rawList = Array.isArray(toField)
		? toField
		: typeof toField === "string"
			? [toField]
			: [];
	const out: string[] = [];
	for (const item of rawList) {
		if (typeof item !== "string") continue;
		const match = item.match(/<([^<>]+)>/);
		const addr = (match ? match[1] : item).trim().toLowerCase();
		if (addr && addr.includes("@")) {
			out.push(addr);
		}
	}
	return out;
}

/**
 * Resend Webhook endpoint for automatic suppression on hard bounces & spam complaints.
 * Configure in Resend Dashboard -> Webhooks -> https://<your-domain>/api/webhooks/resend
 * Events: email.bounced, email.complained
 */
export async function onRequestPost(context: PagesContext): Promise<Response> {
	const { request, env } = context;

	const webhookSecret = env.RESEND_WEBHOOK_SECRET?.trim();
	if (!webhookSecret) {
		return json({ error: "RESEND_WEBHOOK_SECRET is not configured" }, 503);
	}

	const rawBody = await request.text();
	const valid = await verifySvixSignature(webhookSecret, request.headers, rawBody);
	if (!valid) {
		return json({ error: "Invalid webhook signature" }, 401);
	}

	let event: ResendWebhookEvent;
	try {
		event = JSON.parse(rawBody) as ResendWebhookEvent;
	} catch {
		return json({ error: "Invalid JSON payload" }, 400);
	}

	const type = event.type || "";
	if (type !== "email.bounced" && type !== "email.complained") {
		return json({ ok: true, ignored: true, type });
	}

	const salt = getEmailHashSalt(env);
	if (!salt) {
		return json({ error: "Email hash salt is not configured" }, 500);
	}

	const recipients = extractRecipients(event.data?.to);
	if (recipients.length === 0) {
		return json({ ok: true, handled: 0 });
	}

	// Ignore transient/soft bounces so temporary mailbox glitches don't permanently wipe subscriptions
	if (type === "email.bounced") {
		const bounceType = (event.data?.bounce?.type || "").toLowerCase();
		if (bounceType === "transient") {
			return json({ ok: true, ignored: true, reason: "transient_bounce" });
		}
	}

	const now = Date.now();
	let handled = 0;

	for (const addr of recipients) {
		const emailHash = await computeEmailHash(salt, addr);
		if (type === "email.complained") {
			await env.DB.prepare(
				`UPDATE comments
				 SET notify_status = 'unsubscribed',
				     notify_email_enc = '',
				     notify_email_masked = '',
				     notify_last_error = '垃圾邮件投诉（已自动拒收）'
				 WHERE notify_email_hash = ? AND notify_status IN ('pending_confirm', 'active')`
			)
				.bind(emailHash)
				.run();
			await env.DB.prepare(
				"INSERT OR REPLACE INTO email_preferences (email_hash, status, updated_at) VALUES (?, 'opted_out', ?)"
			)
				.bind(emailHash, now)
				.run();
		} else {
			// Hard / permanent bounce: cancel active & pending notifications and revoke verified status
			await env.DB.prepare(
				`UPDATE comments
				 SET notify_status = 'unsubscribed',
				     notify_email_enc = '',
				     notify_email_masked = '',
				     notify_last_error = '硬退信（已自动取消通知）'
				 WHERE notify_email_hash = ? AND notify_status IN ('pending_confirm', 'active')`
			)
				.bind(emailHash)
				.run();
			await env.DB.prepare(
				"DELETE FROM email_preferences WHERE email_hash = ? AND status = 'verified'"
			)
				.bind(emailHash)
				.run();
		}
		handled++;
	}

	return json({ ok: true, type, handled });
}
