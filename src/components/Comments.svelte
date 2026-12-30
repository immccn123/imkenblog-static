<script lang="ts">
	import { onMount, tick } from "svelte";

	export let slug: string;
	export let apiBase: string = "/api";
	export let turnstileSiteKey: string = "";

	interface PublicComment {
		id: number;
		slug: string;
		parent_id: number | null;
		author_name: string;
		author_url: string;
		avatar_url: string | null;
		content: string;
		is_admin: boolean;
		created_at: number;
	}

	interface CommentNode extends PublicComment {
		replies: PublicComment[];
	}

	let rootEl: HTMLElement | null = null;
	let formEl: HTMLFormElement | null = null;
	let textareaEl: HTMLTextAreaElement | null = null;
	let turnstileEl: HTMLElement | null = null;

	let activated = false;
	let loading = false;
	let loadError = "";
	let usingDevMock = false;

	let comments: PublicComment[] = [];
	let isAdmin = false;
	let adminLogin: string | null = null;

	function buildDevMockComments(targetSlug: string): PublicComment[] {
		const now = Date.now();
		const hour = 3600 * 1000;
		return [
			{
				id: 101,
				slug: targetSlug,
				parent_id: null,
				author_name: "User A",
				author_url: "https://example.com",
				avatar_url: null,
				content:
					"> Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n\n测试占位文本一二三四五六七八九十，`inline_code`，**加粗文本**，~~删除线~~，[示例链接](https://example.com)。",
				is_admin: false,
				created_at: now - 36 * hour,
			},
			{
				id: 102,
				slug: targetSlug,
				parent_id: 101,
				author_name: "Admin",
				author_url: "https://example.com",
				avatar_url: null,
				content: "站长回复占位文本。Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.",
				is_admin: true,
				created_at: now - 28 * hour,
			},
			{
				id: 103,
				slug: targetSlug,
				parent_id: 102,
				author_name: "User B",
				author_url: "",
				avatar_url: null,
				content: "楼中楼占位文本。Ut enim ad minim veniam, quis nostrud exercitation ullamco.",
				is_admin: false,
				created_at: now - 14 * hour,
			},
			{
				id: 104,
				slug: targetSlug,
				parent_id: null,
				author_name: "User C",
				author_url: "",
				avatar_url: null,
				content:
					"代码块占位：\n```ts\nconst foo = \"bar\";\nconsole.log(foo);\n```",
				is_admin: false,
				created_at: now - 3 * hour,
			},
		];
	}

	// Composer state (Giscus-style Write / Preview tabs)
	let activeTab: "write" | "preview" = "write";
	let authorName = "";
	let authorEmail = "";
	let authorUrl = "";
	let notifyReply = false;
	let content = "";
	let replyTo: PublicComment | null = null;
	let submitting = false;
	let submitError = "";
	let submitSuccess = "";

	let turnstileToken = "";
	let turnstileWidgetId: string | null = null;

	const cleanApiBase = apiBase.replace(/\/+$/, "");

	function formatTime(ts: number): string {
		try {
			const d = new Date(ts);
			const y = d.getFullYear();
			const m = d.getMonth() + 1;
			const day = d.getDate();
			const hh = String(d.getHours()).padStart(2, "0");
			const mm = String(d.getMinutes()).padStart(2, "0");
			return `${y}年${m}月${day}日 @ ${hh}:${mm}`;
		} catch {
			return new Date(ts).toISOString();
		}
	}

	function escapeHtml(raw: string): string {
		return raw
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;")
			.replace(/'/g, "&#39;");
	}

	// Safe Markdown-lite rendering: escapes ALL HTML first to eliminate XSS
	function renderSafeComment(raw: string): string {
		const codeBlocks: string[] = [];
		let text = raw.replace(/\r\n/g, "\n");
		text = text.replace(/```[\w-]*\n?([\s\S]*?)```/g, (_m, code) => {
			const idx = codeBlocks.length;
			codeBlocks.push(
				`<pre class="gsc-pre"><code>${escapeHtml(code.trimEnd())}</code></pre>`
			);
			return `\u0000BLOCK_${idx}\u0000`;
		});

		let safe = escapeHtml(text);

		// Blockquotes (> ...)
		safe = safe.replace(
			/(^|\n)&gt;\s?([^\n]+)/g,
			'$1<blockquote class="gsc-quote">$2</blockquote>'
		);
		// Inline code
		safe = safe.replace(
			/`([^`\n]+)`/g,
			'<code class="gsc-inline-code">$1</code>'
		);
		// Bold, italic, strikethrough
		safe = safe.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
		safe = safe.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
		safe = safe.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
		// Safe http(s) markdown links [label](https://...)
		safe = safe.replace(
			/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
			'<a class="gsc-link" href="$2" target="_blank" rel="noreferrer noopener nofollow">$1</a>'
		);
		// Line breaks
		safe = safe.replace(/\n/g, "<br />");

		for (let i = 0; i < codeBlocks.length; i++) {
			safe = safe.replace(`\u0000BLOCK_${i}\u0000`, codeBlocks[i]);
		}
		return safe;
	}

	function initialChar(name: string): string {
		const trimmed = name.trim();
		return trimmed ? Array.from(trimmed)[0].toUpperCase() : "匿";
	}

	function buildTree(flat: PublicComment[]): CommentNode[] {
		const byId = new Map<number, CommentNode>();
		const roots: CommentNode[] = [];
		for (const item of flat) {
			byId.set(item.id, { ...item, replies: [] });
		}
		for (const item of flat) {
			const node = byId.get(item.id)!;
			if (item.parent_id && byId.has(item.parent_id)) {
				let ancestorId = item.parent_id;
				const visited = new Set<number>([item.id]);
				while (ancestorId) {
					const parent = byId.get(ancestorId);
					if (!parent || !parent.parent_id || visited.has(parent.parent_id)) break;
					visited.add(parent.parent_id);
					ancestorId = parent.parent_id;
				}
				const rootTarget = byId.get(ancestorId);
				if (rootTarget) {
					rootTarget.replies.push(item);
				} else {
					roots.push(node);
				}
			} else {
				roots.push(node);
			}
		}
		return roots;
	}

	$: commentTree = buildTree(comments);
	$: authorNameById = new Map(comments.map((c) => [c.id, c.author_name]));

	async function startReply(target: PublicComment) {
		replyTo = target;
		activeTab = "write";
		await tick();
		formEl?.scrollIntoView({ behavior: "instant", block: "nearest" });
		textareaEl?.focus();
	}

	async function loadTurnstileScript(): Promise<void> {
		if (!turnstileSiteKey || isAdmin) return;
		const w = window as unknown as {
			turnstile?: {
				render: (el: HTMLElement, opts: Record<string, unknown>) => string;
				reset: (id?: string) => void;
			};
		};
		if (!w.turnstile) {
			await new Promise<void>((resolve, reject) => {
				const existing = document.querySelector<HTMLScriptElement>(
					'script[data-turnstile-script="1"]'
				);
				if (existing) {
					existing.addEventListener("load", () => resolve(), { once: true });
					existing.addEventListener("error", () => reject(), { once: true });
					return;
				}
				const script = document.createElement("script");
				script.src =
					"https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
				script.async = true;
				script.defer = true;
				script.dataset.turnstileScript = "1";
				script.onload = () => resolve();
				script.onerror = () => reject(new Error("Turnstile script load failed"));
				document.head.appendChild(script);
			}).catch(() => {});
		}

		await tick();
		if (w.turnstile && turnstileEl && !turnstileWidgetId) {
			turnstileWidgetId = w.turnstile.render(turnstileEl, {
				sitekey: turnstileSiteKey,
				theme: "auto",
				language: "zh-cn",
				callback: (token: string) => {
					turnstileToken = token;
				},
				"expired-callback": () => {
					turnstileToken = "";
				},
				"error-callback": () => {
					turnstileToken = "";
				},
			});
		}
	}

	async function fetchComments(): Promise<void> {
		loading = true;
		loadError = "";
		try {
			const res = await fetch(
				`${cleanApiBase}/comments?slug=${encodeURIComponent(slug)}`,
				{ credentials: "same-origin" }
			);
			if (!res.ok) {
				throw new Error(`HTTP ${res.status}`);
			}
			const data = (await res.json()) as {
				comments: PublicComment[];
				isAdmin?: boolean;
				adminLogin?: string | null;
			};
			usingDevMock = false;
			comments = data.comments || [];
			isAdmin = Boolean(data.isAdmin);
			adminLogin = data.adminLogin ?? null;
			if (!isAdmin && turnstileSiteKey) {
				loadTurnstileScript();
			}
		} catch (err) {
			if (import.meta.env.DEV) {
				usingDevMock = true;
				comments = buildDevMockComments(slug);
				isAdmin = false;
				adminLogin = null;
				loadError = "";
				return;
			}
			loadError = "评论区暂时无法加载，请稍后重试。";
			console.error(err);
		} finally {
			loading = false;
		}
	}

	function activate() {
		if (activated) return;
		activated = true;
		try {
			const saved = localStorage.getItem("imken_comment_profile");
			if (saved) {
				const parsed = JSON.parse(saved) as {
					authorName?: string;
					authorEmail?: string;
					authorUrl?: string;
				};
				authorName = parsed.authorName || "";
				authorEmail = parsed.authorEmail || "";
				authorUrl = parsed.authorUrl || "";
			}
		} catch {
			// ignore storage errors
		}
		fetchComments();
	}

	onMount(() => {
		if (!rootEl || typeof IntersectionObserver === "undefined") {
			activate();
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					observer.disconnect();
					activate();
				}
			},
			{ rootMargin: "240px 0px" }
		);
		observer.observe(rootEl);
		return () => observer.disconnect();
	});

	async function handleSubmit() {
		submitError = "";
		submitSuccess = "";

		if (!content.trim()) {
			submitError = "请输入评论内容";
			return;
		}
		if (
			!isAdmin &&
			notifyReply &&
			(!authorEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(authorEmail.trim()))
		) {
			submitError = "开启变动通知请填写有效的邮箱地址";
			return;
		}
		if (import.meta.env.DEV && usingDevMock) {
			const nextId = comments.reduce((m, c) => Math.max(m, c.id), 100) + 1;
			comments = [
				...comments,
				{
					id: nextId,
					slug,
					parent_id: replyTo ? replyTo.id : null,
					author_name: authorName.trim() || "匿名访客",
					author_url: authorUrl.trim(),
					avatar_url: null,
					content: content.trim(),
					is_admin: false,
					created_at: Date.now(),
				},
			];
			submitSuccess = notifyReply
				? "本地 Mock：评论已添加（已勾选变动通知）。"
				: "本地 Mock：评论已添加到当前页面。";
			content = "";
			replyTo = null;
			notifyReply = false;
			activeTab = "write";
			return;
		}
		if (!isAdmin && turnstileSiteKey && !turnstileToken) {
			submitError = "请先完成下方人机验证";
			return;
		}

		submitting = true;
		try {
			try {
				localStorage.setItem(
					"imken_comment_profile",
					JSON.stringify({ authorName, authorEmail, authorUrl })
				);
			} catch {
				// ignore
			}

			const res = await fetch(`${cleanApiBase}/comments`, {
				method: "POST",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					slug,
					parent_id: replyTo ? replyTo.id : null,
					author_name: authorName,
					author_email: authorEmail,
					author_url: authorUrl,
					notify_reply: !isAdmin && notifyReply,
					content,
					turnstile_token: turnstileToken,
				}),
			});

			const data = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				status?: string;
				message?: string;
				error?: string;
			};

			if (!res.ok || !data.ok) {
				submitError = data.error || `提交失败（HTTP ${res.status}）`;
			} else {
				submitSuccess =
					data.message || "评论已提交，审核后显示。";
				content = "";
				replyTo = null;
				notifyReply = false;
				activeTab = "write";
				if (data.status === "approved") {
					await fetchComments();
				}
			}
		} catch {
			submitError = "网络异常，提交失败，请稍后重试";
		} finally {
			submitting = false;
			const w = window as unknown as {
				turnstile?: { reset: (id?: string) => void };
			};
			if (w.turnstile && turnstileWidgetId) {
				turnstileToken = "";
				w.turnstile.reset(turnstileWidgetId);
			}
		}
	}
</script>

<section
	id="comments"
	bind:this={rootEl}
	class="gsc-main max-w-[1024px] mx-auto mb-8 mt-4"
	aria-label="评论区"
>
	<!-- Header -->
	<div class="gsc-header">
		<h4 class="gsc-comments-count">
			{#if !activated}
				评论
			{:else if loading}
				正在加载评论……
			{:else}
				<span class="gsc-count-num">{comments.length}</span> 条评论
			{/if}
		</h4>
		<div class="gsc-header-meta">
			{#if import.meta.env.DEV && usingDevMock}
				<span class="gsc-mock-tag">本地 Mock</span>
			{/if}
			{#if isAdmin}
				<span class="gsc-author-badge">站长 · {adminLogin}</span>
				<a class="gsc-muted-link" href="/admin">审核后台</a>
			{:else}
				<a class="gsc-muted-link" href="/admin">管理</a>
			{/if}
		</div>
	</div>
	<div aria-hidden="true" class="gsc-header-rule">
		<span class="gsc-header-rule-accent"></span>
		<span class="gsc-header-rule-line"></span>
	</div>

	{#if !activated}
		<div class="gsc-placeholder-box">
			<button type="button" class="gsc-btn" on:click={activate}>
				点击加载评论
			</button>
		</div>
	{:else}
		<!-- Giscus-style Timeline -->
		<div class="gsc-timeline">
			{#if loading}
				<div class="gsc-empty-box">正在加载评论……</div>
			{:else if loadError}
				<div class="gsc-empty-box">
					<span>{loadError}</span>
					<button type="button" class="gsc-btn" on:click={fetchComments}>
						重试
					</button>
				</div>
			{:else if commentTree.length === 0}
				<div class="gsc-empty-box">还没有评论，在下方写下第一条留言吧。</div>
			{:else}
				{#each commentTree as item (item.id)}
					<div class="gsc-thread">
						<article
							class="gsc-comment"
							class:gsc-comment-admin={item.is_admin}
							id="comment-{item.id}"
						>
							<div class="gsc-comment-header">
								<div class="gsc-comment-head-left">
									{#if item.avatar_url}
										<img
											src={item.avatar_url}
											alt=""
											width="44"
											height="44"
											loading="lazy"
											decoding="async"
											class="gsc-avatar"
										/>
									{:else}
										<span class="gsc-avatar gsc-avatar-fallback" aria-hidden="true">
											{initialChar(item.author_name)}
										</span>
									{/if}

									<div class="gsc-author-meta">
										<div class="gsc-author-row">
											<svg
												aria-hidden="true"
												class="gsc-bookmark-icon"
												viewBox="0 0 16 20"
												fill="none"
												stroke="currentColor"
												stroke-width="1.5"
												stroke-linejoin="miter"
											>
												<path d="M2 1.5H14V18.5L8 14.2L2 18.5V1.5Z" />
											</svg>

											{#if item.author_url}
												<a
													href={item.author_url}
													target="_blank"
													rel="noreferrer noopener nofollow"
													class="gsc-author-name gsc-author-link"
												>
													{item.author_name}
												</a>
											{:else}
												<span class="gsc-author-name">{item.author_name}</span>
											{/if}

											{#if item.is_admin}
												<span class="gsc-author-badge">站长</span>
											{/if}
										</div>

										<div class="gsc-time-row">
											<a href="#comment-{item.id}" class="gsc-timestamp">
												{formatTime(item.created_at)}
											</a>
										</div>
									</div>
								</div>

								<button
									type="button"
									class="gsc-header-action"
									on:click={() => startReply(item)}
								>
									REPLY
								</button>
							</div>

							<div class="gsc-comment-content">
								{@html renderSafeComment(item.content)}
							</div>
						</article>

						{#if item.replies.length > 0}
							<div class="gsc-replies">
								{#each item.replies as rep (rep.id)}
									<article
										class="gsc-comment gsc-reply"
										class:gsc-comment-admin={rep.is_admin}
										id="comment-{rep.id}"
									>
										<div class="gsc-comment-header">
											<div class="gsc-comment-head-left">
												{#if rep.avatar_url}
													<img
														src={rep.avatar_url}
														alt=""
														width="40"
														height="40"
														loading="lazy"
														decoding="async"
														class="gsc-avatar gsc-avatar-sm"
													/>
												{:else}
													<span
														class="gsc-avatar gsc-avatar-sm gsc-avatar-fallback"
														aria-hidden="true"
													>
														{initialChar(rep.author_name)}
													</span>
												{/if}

												<div class="gsc-author-meta">
													<div class="gsc-author-row">
														<svg
															aria-hidden="true"
															class="gsc-bookmark-icon"
															viewBox="0 0 16 20"
															fill="none"
															stroke="currentColor"
															stroke-width="1.5"
															stroke-linejoin="miter"
														>
															<path d="M2 1.5H14V18.5L8 14.2L2 18.5V1.5Z" />
														</svg>

														{#if rep.author_url}
															<a
																href={rep.author_url}
																target="_blank"
																rel="noreferrer noopener nofollow"
																class="gsc-author-name gsc-author-link"
															>
																{rep.author_name}
															</a>
														{:else}
															<span class="gsc-author-name">{rep.author_name}</span>
														{/if}

														{#if rep.is_admin}
															<span class="gsc-author-badge">站长</span>
														{/if}
													</div>

													<div class="gsc-time-row">
														<a href="#comment-{rep.id}" class="gsc-timestamp">
															{formatTime(rep.created_at)}
														</a>
														{#if rep.parent_id && rep.parent_id !== item.id && authorNameById.get(rep.parent_id)}
															<span class="gsc-reply-mention">
																回复 @{authorNameById.get(rep.parent_id)}
															</span>
														{/if}
													</div>
												</div>
											</div>

											<button
												type="button"
												class="gsc-header-action"
												on:click={() => startReply(rep)}
											>
												REPLY
											</button>
										</div>

										<div class="gsc-comment-content">
											{@html renderSafeComment(rep.content)}
										</div>
									</article>
								{/each}
							</div>
						{/if}
					</div>
				{/each}
			{/if}
		</div>

		<!-- Giscus-style Bottom Composer (data-input-position="bottom") -->
		<form
			bind:this={formEl}
			class="gsc-comment-box"
			on:submit|preventDefault={handleSubmit}
		>
			<div class="gsc-comment-box-tabs">
				<div class="gsc-tab-group" role="tablist">
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "write"}
						class="gsc-tab"
						class:gsc-tab-active={activeTab === "write"}
						on:click={() => (activeTab = "write")}
					>
						编写
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "preview"}
						class="gsc-tab"
						class:gsc-tab-active={activeTab === "preview"}
						on:click={() => (activeTab = "preview")}
					>
						预览
					</button>
				</div>

				{#if replyTo}
					<div class="gsc-reply-indicator">
						<span>正在回复 <strong>@{replyTo.author_name}</strong></span>
						<button
							type="button"
							class="gsc-cancel-btn"
							on:click={() => (replyTo = null)}
						>
							取消
						</button>
					</div>
				{/if}
			</div>

			<div class="gsc-comment-box-main">
				<div class="gsc-visitor-fields">
					<input
						type="text"
						bind:value={authorName}
						maxlength="40"
						placeholder="昵称（选填）"
						class="gsc-input"
					/>
					<input
						type="email"
						bind:value={authorEmail}
						maxlength="120"
						placeholder="邮箱（选填，不公开）"
						class="gsc-input"
					/>
					<input
						type="url"
						bind:value={authorUrl}
						maxlength="200"
						placeholder="网址（选填）"
						class="gsc-input"
					/>
				</div>

				{#if activeTab === "write"}
					<textarea
						bind:this={textareaEl}
						bind:value={content}
						rows="5"
						maxlength="3000"
						placeholder="写下你的评论……（支持 Markdown，审核后显示）"
						class="gsc-textarea"
					></textarea>
				{:else}
					<div class="gsc-preview-area">
						{#if content.trim()}
							{@html renderSafeComment(content)}
						{:else}
							<span class="gsc-preview-empty">暂无可预览内容</span>
						{/if}
					</div>
				{/if}
			</div>

			<div class="gsc-comment-box-bottom">
				<div class="gsc-bottom-left">
					{#if !isAdmin && turnstileSiteKey}
						<div bind:this={turnstileEl}></div>
					{:else if isAdmin}
						<span class="gsc-markdown-hint">站长已登录，评论直接发布</span>
					{:else}
						<span class="gsc-markdown-hint">支持 Markdown，审核后显示</span>
					{/if}
				</div>

				<div class="gsc-bottom-right">
					{#if !isAdmin}
						<label class="gsc-notify-opt">
							<input type="checkbox" bind:checked={notifyReply} />
							<span>评论有变动时通知我</span>
						</label>
					{/if}
					<button
						type="submit"
						class="gsc-btn-primary"
						disabled={submitting || !content.trim()}
					>
						{submitting ? "提交中..." : replyTo ? "发表回复" : "评论"}
					</button>
				</div>
			</div>

			{#if submitError}
				<div class="gsc-flash gsc-flash-error">{submitError}</div>
			{/if}
			{#if submitSuccess}
				<div class="gsc-flash gsc-flash-success">{submitSuccess}</div>
			{/if}
		</form>
	{/if}
</section>

<style>
	/* Harmonized with site warm-paper + ink + impink palette (zero gloss, zero transitions) */
	.gsc-main {
		--color-btn-text: #404040;
		--color-btn-bg: var(--color-paper);
		--color-btn-border: #d4d4d4;
		--color-btn-hover-bg: var(--color-surface);
		--color-btn-hover-border: #a3a3a3;
		--color-btn-active-bg: #171717;
		--color-btn-active-text: #ffffff;
		--color-btn-primary-text: #ffffff;
		--color-btn-primary-bg: #c9717e;
		--color-btn-primary-border: #c9717e;
		--color-btn-primary-hover-bg: #b8616e;
		--color-btn-primary-hover-border: #b8616e;
		--color-btn-primary-disabled-text: #a3a3a3;
		--color-btn-primary-disabled-bg: var(--color-surface);
		--color-btn-primary-disabled-border: #e5e5e5;
		--color-fg-default: #262626;
		--color-fg-muted: #737373;
		--color-fg-subtle: #a3a3a3;
		--color-canvas-default: var(--color-paper);
		--color-canvas-inset: var(--color-surface);
		--color-canvas-subtle: var(--color-surface);
		--color-border-default: #e5e5e5;
		--color-border-muted: #eceae6;
		--color-accent-fg: #c9717e;
		--color-accent-emphasis: var(--color-impink);
		--color-accent-muted: rgba(204, 154, 162, 0.28);
		--color-accent-subtle: var(--color-surface);
		--color-success-fg: #a35b63;
		--color-danger-fg: #a0353f;
		--color-danger-muted: rgba(160, 53, 63, 0.35);
		--color-danger-subtle: var(--color-surface);

		color: var(--color-fg-default);
		font-family: var(--font-sans);
		font-size: 14px;
		line-height: 1.5;
		margin-top: 2.25rem;
	}

	@media (prefers-color-scheme: dark) {
		.gsc-main {
			--color-btn-text: #d6d2ce;
			--color-btn-bg: var(--color-paper);
			--color-btn-border: #3a3534;
			--color-btn-hover-bg: var(--color-surface);
			--color-btn-hover-border: #5a5351;
			--color-btn-active-bg: #e6e2de;
			--color-btn-active-text: #141313;
			--color-btn-primary-text: #141313;
			--color-btn-primary-bg: #d6a3ab;
			--color-btn-primary-border: #d6a3ab;
			--color-btn-primary-hover-bg: #e2b5bc;
			--color-btn-primary-hover-border: #e2b5bc;
			--color-btn-primary-disabled-text: #6e6964;
			--color-btn-primary-disabled-bg: var(--color-surface);
			--color-btn-primary-disabled-border: #2c2928;
			--color-fg-default: #e6e2de;
			--color-fg-muted: #8f8983;
			--color-fg-subtle: #6e6964;
			--color-canvas-default: var(--color-paper);
			--color-canvas-inset: var(--color-surface);
			--color-canvas-subtle: var(--color-surface);
			--color-border-default: #2c2928;
			--color-border-muted: #242120;
			--color-accent-fg: #d6a3ab;
			--color-accent-emphasis: var(--color-impink);
			--color-accent-muted: rgba(214, 163, 171, 0.25);
			--color-accent-subtle: var(--color-surface);
			--color-success-fg: #e2a3ad;
			--color-danger-fg: #f08a93;
			--color-danger-muted: rgba(240, 138, 147, 0.35);
			--color-danger-subtle: var(--color-surface);
		}
	}

	.gsc-header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		padding-bottom: 0.5rem;
	}

	.gsc-header-rule {
		display: flex;
		align-items: flex-start;
		margin-bottom: 1.25rem;
	}

	.gsc-header-rule-accent {
		width: 36px;
		height: 2px;
		background-color: var(--color-impink);
		flex-shrink: 0;
	}

	.gsc-header-rule-line {
		flex: 1;
		height: 1px;
		background-color: var(--color-border-default);
	}

	.gsc-comments-count {
		margin: 0;
		font-size: 1rem;
		font-weight: 600;
		color: var(--color-fg-default);
	}

	.gsc-count-num {
		font-variant-numeric: tabular-nums;
	}

	.gsc-header-meta {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		font-size: 12px;
	}

	.gsc-mock-tag {
		font-size: 11px;
		color: var(--color-fg-subtle);
	}

	.gsc-muted-link {
		color: var(--color-fg-muted);
		text-decoration: none;
	}

	.gsc-muted-link:hover {
		color: var(--color-fg-default);
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.gsc-placeholder-box,
	.gsc-empty-box {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.75rem 0;
		color: var(--color-fg-muted);
		font-size: 13px;
		margin-bottom: 1rem;
	}

	/* Classical bookish comment list (square avatar, bookmark ribbon, single clean bottom hairline) */
	.gsc-timeline {
		display: flex;
		flex-direction: column;
		margin-bottom: 2.25rem;
	}

	.gsc-comment {
		padding: 1.35rem 0;
		border-bottom: 1px solid var(--color-border-muted);
		background: transparent;
	}

	.gsc-thread:first-child > .gsc-comment {
		padding-top: 0.35rem;
	}

	.gsc-comment-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.75rem;
	}

	.gsc-comment-head-left {
		display: flex;
		align-items: flex-start;
		gap: 0.85rem;
		min-width: 0;
	}

	.gsc-avatar {
		width: 44px;
		height: 44px;
		border-radius: 0;
		object-fit: cover;
		background: var(--color-surface);
		flex-shrink: 0;
	}

	.gsc-avatar-sm {
		width: 40px;
		height: 40px;
	}

	.gsc-avatar-fallback {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		background: var(--color-surface);
		color: var(--color-fg-muted);
		font-family: var(--font-serif);
		font-weight: 500;
		font-size: 16px;
	}

	.gsc-comment-admin .gsc-avatar-fallback {
		color: var(--color-accent-fg);
	}

	.gsc-author-meta {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
		padding-top: 1px;
	}

	.gsc-author-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.45rem;
		color: var(--color-fg-default);
	}

	.gsc-comment-admin .gsc-author-row {
		color: var(--color-accent-fg);
	}

	.gsc-bookmark-icon {
		width: 13px;
		height: 16px;
		flex-shrink: 0;
		opacity: 0.85;
	}

	.gsc-author-name {
		font-family: var(--font-serif);
		font-size: 1.2rem;
		font-weight: 400;
		line-height: 1.25;
		color: inherit;
		text-decoration: none;
	}

	.gsc-author-link:hover {
		color: var(--color-accent-fg);
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.gsc-author-badge {
		display: inline-block;
		padding: 0 5px;
		font-family: var(--font-sans);
		font-size: 10.5px;
		font-weight: 500;
		letter-spacing: 0.06em;
		line-height: 16px;
		border-radius: 0;
		border: 1px solid var(--color-success-fg);
		color: var(--color-success-fg);
		background: transparent;
	}

	.gsc-time-row {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.5rem;
	}

	.gsc-timestamp {
		font-family: var(--font-serif);
		font-size: 12.5px;
		color: var(--color-fg-muted);
		text-decoration: none;
		font-variant-numeric: tabular-nums;
	}

	.gsc-timestamp:hover {
		color: var(--color-fg-default);
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.gsc-reply-mention {
		font-family: var(--font-sans);
		font-size: 12px;
		color: var(--color-accent-fg);
	}

	.gsc-header-action {
		background: transparent;
		border: none;
		padding: 2px 4px;
		font-family: var(--font-sans);
		font-size: 11px;
		font-weight: 500;
		letter-spacing: 0.08em;
		color: var(--color-impink);
		cursor: pointer;
		flex-shrink: 0;
	}

	.gsc-header-action:hover {
		color: var(--color-accent-fg);
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.gsc-header-action:focus-visible,
	.gsc-header-action:active {
		background: var(--color-btn-primary-bg);
		color: var(--color-btn-primary-text);
		outline: none;
	}

	.gsc-comment-content {
		margin-top: 0.65rem;
		font-family: var(--font-serif);
		font-size: 15px;
		line-height: 1.75;
		word-break: break-word;
	}

	/* Clean indented replies (no vertical bar, no box) */
	.gsc-replies {
		margin-left: 3.5rem;
	}

	@media (max-width: 640px) {
		.gsc-replies {
			margin-left: 1.5rem;
		}
	}

	/* Open, border-free resting composer */
	.gsc-comment-box {
		background: transparent;
	}

	.gsc-comment-box-tabs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-bottom: 0.65rem;
	}

	.gsc-tab-group {
		display: flex;
		gap: 1rem;
	}

	.gsc-tab {
		padding: 2px 0;
		font-size: 13px;
		color: var(--color-fg-muted);
		background: transparent;
		border: none;
		cursor: pointer;
	}

	.gsc-tab:hover {
		color: var(--color-fg-default);
	}

	.gsc-tab-active {
		color: var(--color-fg-default);
		font-weight: 600;
	}

	.gsc-reply-indicator {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 12px;
		color: var(--color-fg-muted);
	}

	.gsc-cancel-btn {
		background: none;
		border: none;
		color: var(--color-accent-fg);
		cursor: pointer;
		font-size: 12px;
		padding: 0;
	}

	.gsc-cancel-btn:hover {
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.gsc-comment-box-main {
		padding: 0;
	}

	.gsc-visitor-fields {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
		margin-bottom: 8px;
	}

	@media (max-width: 720px) {
		.gsc-visitor-fields {
			grid-template-columns: 1fr;
		}
	}

	.gsc-input,
	.gsc-textarea {
		width: 100%;
		box-sizing: border-box;
		border: 1px solid transparent;
		border-radius: 0;
		color: var(--color-fg-default);
		background: var(--color-surface);
	}

	.gsc-input {
		padding: 7px 10px;
		font-size: 13px;
	}

	.gsc-textarea {
		min-height: 112px;
		resize: vertical;
		font-family: var(--font-serif);
		font-size: 15px;
		line-height: 1.7;
		padding: 10px 12px;
	}

	.gsc-input::placeholder,
	.gsc-textarea::placeholder {
		color: var(--color-fg-subtle);
	}

	.gsc-input:focus,
	.gsc-textarea:focus {
		outline: none;
		border-color: var(--color-impink);
	}

	.gsc-textarea::placeholder {
		font-family: var(--font-sans);
		font-size: 13px;
	}

	.gsc-preview-area {
		min-height: 112px;
		padding: 10px 12px;
		background: var(--color-surface);
		font-family: var(--font-serif);
		font-size: 15px;
		line-height: 1.7;
		word-break: break-word;
	}

	.gsc-preview-empty {
		font-family: var(--font-sans);
		font-size: 13px;
		color: var(--color-fg-subtle);
	}

	.gsc-comment-box-bottom {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: 10px;
	}

	.gsc-bottom-right {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px;
	}

	.gsc-notify-opt {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-family: var(--font-sans);
		font-size: 12.5px;
		color: var(--color-fg-muted);
		cursor: pointer;
		user-select: none;
	}

	.gsc-notify-opt input[type="checkbox"] {
		width: 14px;
		height: 14px;
		margin: 0;
		accent-color: var(--color-impink);
		cursor: pointer;
	}

	.gsc-markdown-hint {
		font-size: 12px;
		color: var(--color-fg-muted);
	}

	/* Flat crisp buttons */
	.gsc-btn {
		padding: 5px 12px;
		font-size: 13px;
		font-weight: 500;
		color: var(--color-btn-text);
		background: var(--color-surface);
		border: none;
		border-radius: 0;
		cursor: pointer;
	}

	.gsc-btn:hover {
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.gsc-btn:active {
		background: var(--color-btn-active-bg);
		color: var(--color-btn-active-text);
		outline: none;
	}

	.gsc-btn-primary {
		padding: 5px 16px;
		font-size: 13px;
		font-weight: 500;
		color: var(--color-btn-primary-text);
		background: var(--color-btn-primary-bg);
		border: none;
		border-radius: 0;
		cursor: pointer;
	}

	.gsc-btn-primary:hover:not(:disabled) {
		background: var(--color-btn-primary-hover-bg);
	}

	.gsc-btn-primary:disabled {
		color: var(--color-btn-primary-disabled-text);
		background: var(--color-surface);
		cursor: not-allowed;
	}

	.gsc-flash {
		margin-top: 10px;
		padding: 4px 10px;
		font-size: 13px;
		background: transparent;
	}

	.gsc-flash-error {
		border-left: 2px solid var(--color-danger-fg);
		color: var(--color-danger-fg);
	}

	.gsc-flash-success {
		border-left: 2px solid var(--color-impink);
		color: var(--color-success-fg);
	}

	/* Rendered Markdown inside comments */
	:global(.gsc-link) {
		color: var(--color-accent-fg);
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	:global(.gsc-link:hover) {
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	:global(.gsc-inline-code) {
		background: var(--color-surface);
		color: var(--color-fg-default);
		padding: 0.1em 0.35em;
		border-radius: 0;
		font-size: 86%;
	}

	:global(.gsc-pre) {
		background: var(--color-surface);
		border-radius: 0;
		padding: 10px 12px;
		overflow-x: auto;
		margin: 8px 0;
		font-size: 85%;
		line-height: 1.55;
	}

	:global(.gsc-quote) {
		margin: 6px 0;
		padding: 4px 12px;
		color: var(--color-fg-muted);
		background: var(--color-surface);
		border-left: 2px solid var(--color-impink);
	}
</style>
