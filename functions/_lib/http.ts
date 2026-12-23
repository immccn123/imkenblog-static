export function json(
	data: unknown,
	status = 200,
	extraHeaders: Record<string, string> = {}
): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			...extraHeaders,
		},
	});
}

export function getClientIp(request: Request): string {
	return (
		request.headers.get("CF-Connecting-IP") ||
		request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
		"0.0.0.0"
	);
}

export function isValidSlug(slug: string): boolean {
	return /^\/[a-zA-Z0-9/_%-]{1,200}$/.test(slug);
}

export function sanitizeAuthorUrl(raw: unknown): string | null {
	if (typeof raw !== "string") return "";
	const trimmed = raw.trim();
	if (!trimmed) return "";
	if (trimmed.length > 200) return null;
	if (!/^https?:\/\//i.test(trimmed)) return null;
	try {
		const u = new URL(trimmed);
		if (u.protocol !== "http:" && u.protocol !== "https:") return null;
		return u.href;
	} catch {
		return null;
	}
}
