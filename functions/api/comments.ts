import { getAdminSession, resolveSiteOrigin } from "../_lib/auth";
import {
	computeAvatarKeys,
	computeEmailHash,
	computeIpHash,
	encryptString,
	maskEmail,
} from "../_lib/crypto";
import {
	dispatchReplyNotification,
	getEmailHashSalt,
	getNotifyEncryptionKey,
	sendNewCommentNotification,
} from "../_lib/email";
import { getClientIp, isValidSlug, json, sanitizeAuthorUrl } from "../_lib/http";
import type { NotifyStatus, PagesContext, PublicComment } from "../_lib/types";

interface DbPublicRow {
	id: number;
	slug: string;
	parent_id: number | null;
	author_name: string;
	author_url: string;
	avatar_token: string;
	content: string;
	is_admin: number;
	created_at: number;
}

async function verifyTurnstile(
	secret: string,
	token: string,
	ip: string
): Promise<boolean> {
	const form = new URLSearchParams();
	form.set("secret", secret);
	form.set("response", token);
	if (ip && ip !== "0.0.0.0") form.set("remoteip", ip);

	const res = await fetch(
		"https://challenges.cloudflare.com/turnstile/v0/siteverify",
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: form.toString(),
		}
	);
	if (!res.ok) return false;
	const data = (await res.json()) as { success?: boolean };
	return data.success === true;
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
	const { request, env } = context;
	const url = new URL(request.url);
	const slug = (url.searchParams.get("slug") || "").trim();

	if (!isValidSlug(slug)) {
		return json({ error: "Invalid slug parameter" }, 400);
	}

	const [rowsRes, adminSession] = await Promise.all([
		env.DB.prepare(
			`SELECT id, slug, parent_id, author_name, author_url, avatar_token, content, is_admin, created_at
			 FROM comments
			 WHERE slug = ? AND status = 'approved'
			 ORDER BY created_at ASC`
		)
			.bind(slug)
			.all<DbPublicRow>(),
		getAdminSession(request, env),
	]);

	const comments: PublicComment[] = (rowsRes.results || []).map((r) => ({
		id: r.id,
		slug: r.slug,
		parent_id: r.parent_id,
		author_name: r.author_name,
		author_url: r.author_url,
		avatar_url: r.avatar_token ? `/api/avatar/${r.avatar_token}` : null,
		content: r.content,
		is_admin: r.is_admin === 1,
		created_at: r.created_at,
	}));

	return json({
		comments,
		isAdmin: adminSession !== null,
		adminLogin: adminSession?.login ?? null,
	});
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
	const { request, env } = context;

	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return json({ error: "Invalid JSON body" }, 400);
	}

	const slug = typeof body.slug === "string" ? body.slug.trim() : "";
	if (!isValidSlug(slug)) {
		return json({ error: "无效的文章路径" }, 400);
	}

	const rawContent = typeof body.content === "string" ? body.content.trim() : "";
	if (!rawContent || rawContent.length > 3000) {
		return json({ error: "评论内容需在 1 ~ 3000 字之间" }, 400);
	}

	const rawAuthorName =
		typeof body.author_name === "string" ? body.author_name.trim() : "";
	if (rawAuthorName.length > 40) {
		return json({ error: "昵称不能超过 40 个字符" }, 400);
	}

	const authorUrl = sanitizeAuthorUrl(body.author_url);
	if (authorUrl === null) {
		return json({ error: "网址必须以 http:// 或 https:// 开头" }, 400);
	}

	const rawEmail =
		typeof body.author_email === "string" ? body.author_email.trim() : "";
	if (rawEmail && (rawEmail.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail))) {
		return json({ error: "邮箱格式不正确" }, 400);
	}

	const notifyRequested = body.notify_reply === true;

	let parentId: number | null = null;
	if (body.parent_id !== undefined && body.parent_id !== null && body.parent_id !== "") {
		const parsedParent = Number(body.parent_id);
		if (!Number.isInteger(parsedParent) || parsedParent <= 0) {
			return json({ error: "无效的回复目标" }, 400);
		}
		const parentRow = await env.DB.prepare(
			"SELECT id FROM comments WHERE id = ? AND slug = ? AND status = 'approved'"
		)
			.bind(parsedParent, slug)
			.first<{ id: number }>();
		if (!parentRow) {
			return json({ error: "回复目标不存在或未审核通过" }, 400);
		}
		parentId = parsedParent;
	}

	const adminSession = await getAdminSession(request, env);
	const isAdmin = adminSession !== null;
	if (!isAdmin && notifyRequested && !rawEmail) {
		return json({ error: "开启变动通知需要填写有效的邮箱地址" }, 400);
	}
	const authorName = rawAuthorName || (isAdmin ? adminSession.login || "Imken" : "匿名访客");
	const clientIp = getClientIp(request);
	const ipHash = env.IP_HASH_SALT
		? await computeIpHash(env.IP_HASH_SALT, clientIp)
		: "";
	const now = Date.now();

	if (!isAdmin) {
		// 1. Verify Cloudflare Turnstile
		if (!env.TURNSTILE_SECRET_KEY) {
			return json({ error: "服务端未配置 Turnstile 验证密钥" }, 500);
		}
		const turnstileToken =
			typeof body.turnstile_token === "string" ? body.turnstile_token.trim() : "";
		if (!turnstileToken) {
			return json({ error: "请先完成人机验证" }, 400);
		}
		const ok = await verifyTurnstile(
			env.TURNSTILE_SECRET_KEY,
			turnstileToken,
			clientIp
		);
		if (!ok) {
			return json({ error: "人机验证失败，请刷新重试" }, 403);
		}

		// 2. Per-IP salted-hash rate limiting (15s cooldown & max 3 per 10 minutes)
		if (ipHash) {
			const recent = await env.DB.prepare(
				"SELECT created_at FROM comments WHERE ip_hash = ? AND created_at > ? ORDER BY created_at DESC"
			)
				.bind(ipHash, now - 10 * 60 * 1000)
				.all<{ created_at: number }>();
			const list = recent.results || [];
			if (list.length > 0 && now - list[0].created_at < 15_000) {
				return json({ error: "发送太频繁啦，请稍等几秒再试" }, 429);
			}
			if (list.length >= 3) {
				return json({ error: "10 分钟内提交评论过多，请稍后再试" }, 429);
			}
		}
	}

	// 3. Privacy-preserving salted Gravatar token
	let avatarToken = "";
	if (rawEmail && env.AVATAR_HASH_SALT) {
		const { token, gravatarHash } = await computeAvatarKeys(
			env.AVATAR_HASH_SALT,
			rawEmail
		);
		avatarToken = token;
		await env.DB.prepare(
			"INSERT OR REPLACE INTO avatars (token, gravatar_hash, updated_at) VALUES (?, ?, ?)"
		)
			.bind(token, gravatarHash, now)
			.run();
	}

	// 4. Encrypted email storage (for admin visibility & optional post-approval notification)
	let notifyStatus: NotifyStatus = "none";
	let notifyEmailEnc = "";
	let notifyEmailHash = "";
	let notifyEmailMasked = "";

	if (rawEmail) {
		const emailHashSalt = getEmailHashSalt(env);
		const encKey = getNotifyEncryptionKey(env);
		if (emailHashSalt) {
			notifyEmailHash = await computeEmailHash(emailHashSalt, rawEmail);
		}
		if (encKey) {
			notifyEmailEnc = await encryptString(encKey, rawEmail.toLowerCase());
			notifyEmailMasked = maskEmail(rawEmail);
		}
		if (!isAdmin && notifyRequested && notifyEmailHash && notifyEmailEnc) {
			const prefRow = await env.DB.prepare(
				"SELECT status FROM email_preferences WHERE email_hash = ?"
			)
				.bind(notifyEmailHash)
				.first<{ status: "verified" | "opted_out" }>();

			if (prefRow?.status !== "opted_out") {
				notifyStatus = "pending_confirm";
			}
		}
	}

	const status = isAdmin ? "approved" : "pending";
	const userAgent = (request.headers.get("User-Agent") || "").slice(0, 255);

	const insertRes = await env.DB.prepare(
		`INSERT INTO comments (
			slug, parent_id, author_name, author_url, avatar_token, content,
			status, is_admin, ip_hash, user_agent, created_at,
			notify_status, notify_email_enc, notify_email_hash, notify_email_masked
		)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			slug,
			parentId,
			authorName,
			authorUrl,
			avatarToken,
			rawContent,
			status,
			isAdmin ? 1 : 0,
			ipHash,
			userAgent,
			now,
			notifyStatus,
			notifyEmailEnc,
			notifyEmailHash,
			notifyEmailMasked
		)
		.run();

	const newId = insertRes.meta.last_row_id ?? 0;
	const siteOrigin = resolveSiteOrigin(request, env);

	if (!isAdmin) {
		context.waitUntil(
			sendNewCommentNotification(env, {
				commentId: newId,
				slug,
				authorName,
				content: rawContent,
				siteOrigin,
			})
		);
	} else if (parentId !== null && newId > 0) {
		context.waitUntil(dispatchReplyNotification(env, siteOrigin, newId));
	}

	return json(
		{
			ok: true,
			id: newId,
			status,
			message: isAdmin
				? "评论已直接发布"
				: notifyRequested
					? "评论已提交，审核通过后显示（首次使用的邮箱届时将收到确认邮件）。"
					: "评论已提交，经博主人工审核后显示，感谢留言！",
		},
		201
	);
}
