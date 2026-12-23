import type { PagesContext } from "../../_lib/types";

const FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="32" fill="#fbeff0"/><circle cx="32" cy="24" r="11" fill="#cc9aa2"/><path d="M14 54c3-11 11-16 18-16s15 5 18 16" fill="#cc9aa2"/></svg>`;

function fallbackResponse(maxAge = 3600): Response {
	return new Response(FALLBACK_SVG, {
		status: 200,
		headers: {
			"Content-Type": "image/svg+xml; charset=utf-8",
			"Cache-Control": `public, max-age=${maxAge}`,
			"X-Content-Type-Options": "nosniff",
		},
	});
}

export async function onRequestGet(
	context: PagesContext<{ token: string }>
): Promise<Response> {
	const { request, env, params } = context;
	const token = (params.token || "").trim();

	if (!/^[0-9a-f]{16,64}$/.test(token)) {
		return fallbackResponse(86400);
	}

	// 1. Check Cloudflare Edge Cache first
	const cache = (caches as unknown as { default?: Cache }).default;
	const cacheUrl = new URL(request.url);
	cacheUrl.search = "";
	const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });

	if (cache) {
		const cached = await cache.match(cacheKey);
		if (cached) return cached;
	}

	// 2. Optional R2 persistent avatar cache
	const r2Key = `cache/avatars/${token}`;
	if (env.AVATAR_R2) {
		try {
			const obj = await env.AVATAR_R2.get(r2Key);
			if (obj) {
				const buf = await obj.arrayBuffer();
				const res = new Response(buf, {
					status: 200,
					headers: {
						"Content-Type": obj.httpMetadata?.contentType || "image/png",
						"Cache-Control": "public, max-age=86400, s-maxage=604800",
						"X-Content-Type-Options": "nosniff",
					},
				});
				if (cache) context.waitUntil(cache.put(cacheKey, res.clone()));
				return res;
			}
		} catch {
			// Fall through to D1 + Gravatar upstream
		}
	}

	// 3. Look up unsalted gravatar_hash internally in D1 (never exposed to clients)
	const row = await env.DB.prepare(
		"SELECT gravatar_hash FROM avatars WHERE token = ?"
	)
		.bind(token)
		.first<{ gravatar_hash: string }>();

	if (!row || !/^[0-9a-f]{32,64}$/.test(row.gravatar_hash)) {
		return fallbackResponse(86400);
	}

	const upstreamBase = (
		env.GRAVATAR_UPSTREAM || "https://www.gravatar.com/avatar"
	).replace(/\/+$/, "");
	const upstreamUrl = `${upstreamBase}/${row.gravatar_hash}?s=96&d=identicon`;

	try {
		const upstreamRes = await fetch(upstreamUrl, {
			headers: { "User-Agent": "ImkenBlog-AvatarProxy/1.0" },
		});
		const contentType = upstreamRes.headers.get("Content-Type") || "";
		if (!upstreamRes.ok || !contentType.startsWith("image/")) {
			return fallbackResponse(1800);
		}

		const buf = await upstreamRes.arrayBuffer();
		const res = new Response(buf, {
			status: 200,
			headers: {
				"Content-Type": contentType,
				"Cache-Control": "public, max-age=86400, s-maxage=604800",
				"X-Content-Type-Options": "nosniff",
			},
		});

		if (cache) {
			context.waitUntil(cache.put(cacheKey, res.clone()));
		}
		if (env.AVATAR_R2) {
			context.waitUntil(
				env.AVATAR_R2.put(r2Key, buf, {
					httpMetadata: {
						contentType,
						cacheControl: "public, max-age=604800",
					},
				})
			);
		}

		return res;
	} catch {
		return fallbackResponse(600);
	}
}
