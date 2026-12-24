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

	let comments: PublicComment[] = [];
	let isAdmin = false;
	let adminLogin: string | null = null;

	// Composer state (Giscus-style Write / Preview tabs)
	let activeTab: "write" | "preview" = "write";
	let authorName = "";
	let authorEmail = "";
	let authorUrl = "";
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
			return new Intl.DateTimeFormat("zh-CN", {
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				hour12: false,
			}).format(new Date(ts));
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
		formEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
			comments = data.comments || [];
			isAdmin = Boolean(data.isAdmin);
			adminLogin = data.adminLogin ?? null;
			if (!isAdmin && turnstileSiteKey) {
				loadTurnstileScript();
			}
		} catch (err) {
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
	<!-- Giscus-style Header -->
	<div class="gsc-header">
		<h4 class="gsc-comments-count">
			{#if !activated}
				评论
			{:else if loading}
				正在加载评论……
			{:else}
				{comments.length} 条评论
			{/if}
		</h4>
		<div class="gsc-header-meta">
			{#if isAdmin}
				<span class="gsc-author-badge">站长 · {adminLogin}</span>
				<a class="gsc-muted-link" href="/admin">审核后台</a>
			{:else}
				<a class="gsc-muted-link" href="/admin">管理</a>
			{/if}
		</div>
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
					<article
						class="gsc-comment"
						class:gsc-comment-admin={item.is_admin}
						id="comment-{item.id}"
					>
						<div class="gsc-comment-header">
							<div class="gsc-comment-author">
								{#if item.avatar_url}
									<img
										src={item.avatar_url}
										alt=""
										width="30"
										height="30"
										loading="lazy"
										decoding="async"
										class="gsc-avatar"
									/>
								{:else}
									<span class="gsc-avatar gsc-avatar-fallback" aria-hidden="true">
										{initialChar(item.author_name)}
									</span>
								{/if}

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

								<a href="#comment-{item.id}" class="gsc-timestamp">
									{formatTime(item.created_at)}
								</a>
							</div>

							<button
								type="button"
								class="gsc-header-action"
								on:click={() => startReply(item)}
							>
								回复
							</button>
						</div>

						<div class="gsc-comment-content">
							{@html renderSafeComment(item.content)}
						</div>

						{#if item.replies.length > 0}
							<div class="gsc-replies">
								<div class="gsc-replies-count">{item.replies.length} 条回复</div>
								{#each item.replies as rep (rep.id)}
									<div class="gsc-reply" id="comment-{rep.id}">
										<div class="gsc-reply-header">
											<div class="gsc-comment-author">
												{#if rep.avatar_url}
													<img
														src={rep.avatar_url}
														alt=""
														width="24"
														height="24"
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

												{#if rep.parent_id && rep.parent_id !== item.id && authorNameById.get(rep.parent_id)}
													<span class="gsc-reply-mention">
														回复 @{authorNameById.get(rep.parent_id)}
													</span>
												{/if}

												<a href="#comment-{rep.id}" class="gsc-timestamp">
													{formatTime(rep.created_at)}
												</a>
											</div>

											<button
												type="button"
												class="gsc-header-action"
												on:click={() => startReply(rep)}
											>
												回复
											</button>
										</div>

										<div class="gsc-reply-content">
											{@html renderSafeComment(rep.content)}
										</div>
									</div>
								{/each}
							</div>
						{/if}
					</article>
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
	/* Exact color tokens ported from src/styles/giscus.css */
	.gsc-main {
		--color-btn-text: #402e30;
		--color-btn-bg: #fbeff0;
		--color-btn-border: #d3a7ae;
		--color-btn-shadow: 0 1px 0 #e8c9cd;
		--color-btn-inset-shadow: inset 0 1px 0 #ffffff40;
		--color-btn-hover-bg: #f2d4d8;
		--color-btn-hover-border: #c9969c;
		--color-btn-active-bg: #efd0d4;
		--color-btn-active-border: #c28990;
		--color-btn-primary-text: #fff;
		--color-btn-primary-bg: #cc9aa2;
		--color-btn-primary-border: #b77f87;
		--color-btn-primary-shadow: 0 1px 0 #b77f87;
		--color-btn-primary-inset-shadow: inset 0 1px 0 #ffffff4d;
		--color-btn-primary-hover-bg: #c28890;
		--color-btn-primary-hover-border: #a9737a;
		--color-btn-primary-disabled-text: #ffffffcc;
		--color-btn-primary-disabled-bg: #e2bbc0;
		--color-btn-primary-disabled-border: #d3a7ae;
		--color-fg-default: #402e30;
		--color-fg-muted: #7a5e61;
		--color-fg-subtle: #9b7e84;
		--color-canvas-default: #fff;
		--color-canvas-inset: #fbeff0;
		--color-canvas-subtle: #fbeff0;
		--color-border-default: #e2bbc0;
		--color-border-muted: #edd3d6;
		--color-neutral-muted: #e8c9cd;
		--color-accent-fg: #cc9aa2;
		--color-accent-emphasis: #cc9aa2;
		--color-accent-muted: #cc9aa266;
		--color-accent-subtle: #fbeff0;
		--color-success-fg: #a35b63;
		--color-danger-fg: #a0353f;
		--color-danger-muted: #cc9aa280;
		--color-danger-subtle: #fbeff0;

		color: var(--color-fg-default);
		font-family: var(--font-sans);
		font-size: 14px;
		line-height: 1.5;
	}

	@media (prefers-color-scheme: dark) {
		.gsc-main {
			--color-btn-text: #e6e2de;
			--color-btn-bg: #241f20;
			--color-btn-border: #523b40;
			--color-btn-shadow: 0 1px 0 #0d0b0b;
			--color-btn-inset-shadow: inset 0 1px 0 #ffffff0d;
			--color-btn-hover-bg: #2f2729;
			--color-btn-hover-border: #6c4d53;
			--color-btn-active-bg: #362c2e;
			--color-btn-active-border: #7d5960;
			--color-btn-primary-text: #141313;
			--color-btn-primary-bg: #d6a3ab;
			--color-btn-primary-border: #c48e96;
			--color-btn-primary-shadow: 0 1px 0 #0d0b0b;
			--color-btn-primary-inset-shadow: inset 0 1px 0 #ffffff33;
			--color-btn-primary-hover-bg: #e0b0b8;
			--color-btn-primary-hover-border: #d6a3ab;
			--color-btn-primary-disabled-text: #14131380;
			--color-btn-primary-disabled-bg: #6b4e53;
			--color-btn-primary-disabled-border: #583f44;
			--color-fg-default: #e6e2de;
			--color-fg-muted: #b09fa2;
			--color-fg-subtle: #8b7b7e;
			--color-canvas-default: #1a1818;
			--color-canvas-inset: #161414;
			--color-canvas-subtle: #211d1e;
			--color-border-default: #4a373b;
			--color-border-muted: #332629;
			--color-neutral-muted: #3a2c2f;
			--color-accent-fg: #d6a3ab;
			--color-accent-emphasis: #d6a3ab;
			--color-accent-muted: #d6a3ab4d;
			--color-accent-subtle: #261e20;
			--color-success-fg: #e2a3ad;
			--color-danger-fg: #f08a93;
			--color-danger-muted: #d6a3ab66;
			--color-danger-subtle: #291a1c;
		}
	}

	.gsc-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding-bottom: 0.75rem;
		margin-bottom: 1rem;
		border-bottom: 1px solid var(--color-border-muted);
	}

	.gsc-comments-count {
		margin: 0;
		font-size: 1rem;
		font-weight: 600;
		color: var(--color-fg-default);
	}

	.gsc-header-meta {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		font-size: 12px;
	}

	.gsc-muted-link {
		color: var(--color-fg-muted);
		text-decoration: none;
	}

	.gsc-muted-link:hover {
		color: var(--color-accent-fg);
		text-decoration: underline;
	}

	.gsc-placeholder-box,
	.gsc-empty-box {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.75rem;
		padding: 1.25rem;
		border: 1px solid var(--color-border-muted);
		border-radius: 6px;
		background: var(--color-canvas-subtle);
		color: var(--color-fg-muted);
		font-size: 13px;
		margin-bottom: 1rem;
	}

	/* Timeline & Discussion cards */
	.gsc-timeline {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		margin-bottom: 1rem;
	}

	.gsc-comment {
		border: 1px solid var(--color-border-default);
		border-radius: 6px;
		background: var(--color-canvas-default);
		overflow: hidden;
	}

	.gsc-comment-admin {
		border-color: var(--color-accent-emphasis);
	}

	.gsc-comment-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 8px 16px;
		background: var(--color-canvas-subtle);
		border-bottom: 1px solid var(--color-border-muted);
	}

	.gsc-comment-author {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
	}

	.gsc-avatar {
		width: 30px;
		height: 30px;
		border-radius: 999px;
		object-fit: cover;
		border: 1px solid var(--color-border-muted);
		flex-shrink: 0;
	}

	.gsc-avatar-sm {
		width: 24px;
		height: 24px;
		font-size: 11px;
	}

	.gsc-avatar-fallback {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		background: var(--color-canvas-default);
		color: var(--color-success-fg);
		font-weight: 700;
		font-size: 13px;
	}

	.gsc-author-name {
		font-weight: 600;
		color: var(--color-fg-default);
		text-decoration: none;
	}

	.gsc-author-link:hover {
		color: var(--color-accent-fg);
		text-decoration: underline;
	}

	.gsc-author-badge {
		display: inline-block;
		padding: 0 6px;
		font-size: 11px;
		font-weight: 500;
		letter-spacing: 0.06em;
		line-height: 18px;
		border-radius: 0;
		border: 1px solid var(--color-success-fg);
		color: var(--color-success-fg);
		background: var(--color-canvas-default);
	}

	.gsc-timestamp {
		font-size: 12px;
		color: var(--color-fg-muted);
		text-decoration: none;
	}

	.gsc-timestamp:hover {
		color: var(--color-accent-fg);
		text-decoration: underline;
	}

	.gsc-header-action {
		background: transparent;
		border: 1px solid transparent;
		border-radius: 6px;
		padding: 2px 8px;
		font-size: 12px;
		color: var(--color-fg-muted);
		cursor: pointer;
		flex-shrink: 0;
	}

	.gsc-header-action:hover {
		color: var(--color-fg-default);
		background: var(--color-btn-hover-bg);
		border-color: var(--color-btn-border);
	}

	.gsc-comment-content {
		padding: 16px;
		font-family: var(--font-serif);
		font-size: 14px;
		line-height: 1.65;
		word-break: break-word;
	}

	/* Nested Replies (Giscus inset style inside parent card) */
	.gsc-replies {
		background: var(--color-canvas-inset);
		border-top: 1px solid var(--color-border-muted);
		padding: 8px 16px 12px;
	}

	.gsc-replies-count {
		font-size: 12px;
		font-weight: 600;
		color: var(--color-fg-muted);
		margin-bottom: 6px;
	}

	.gsc-reply {
		padding: 10px 0 10px 12px;
		border-left: 2px solid var(--color-border-default);
		border-top: 1px solid var(--color-border-muted);
	}

	.gsc-reply:first-of-type {
		border-top: none;
	}

	.gsc-reply-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-bottom: 6px;
	}

	.gsc-reply-mention {
		font-size: 12px;
		color: var(--color-success-fg);
	}

	.gsc-reply-content {
		padding-left: 32px;
		font-family: var(--font-serif);
		font-size: 14px;
		line-height: 1.6;
		word-break: break-word;
	}

	@media (max-width: 640px) {
		.gsc-reply-content {
			padding-left: 0;
		}
	}

	/* Giscus-style Comment Box */
	.gsc-comment-box {
		border: 1px solid var(--color-border-default);
		border-radius: 6px;
		background: var(--color-canvas-default);
		overflow: hidden;
	}

	.gsc-comment-box-tabs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 8px 8px 0;
		background: var(--color-canvas-subtle);
		border-bottom: 1px solid var(--color-border-default);
	}

	.gsc-tab-group {
		display: flex;
		gap: 2px;
		margin-bottom: -1px;
	}

	.gsc-tab {
		padding: 6px 14px;
		font-size: 13px;
		color: var(--color-fg-muted);
		background: transparent;
		border: 1px solid transparent;
		border-bottom: none;
		border-radius: 6px 6px 0 0;
		cursor: pointer;
	}

	.gsc-tab:hover {
		color: var(--color-fg-default);
	}

	.gsc-tab-active {
		color: var(--color-fg-default);
		font-weight: 600;
		background: var(--color-canvas-default);
		border-color: var(--color-border-default);
		border-bottom: 1px solid var(--color-canvas-default);
	}

	.gsc-reply-indicator {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0 8px 6px;
		font-size: 12px;
		color: var(--color-fg-muted);
	}

	.gsc-cancel-btn {
		background: none;
		border: none;
		color: var(--color-success-fg);
		cursor: pointer;
		font-size: 12px;
		padding: 0;
	}

	.gsc-cancel-btn:hover {
		text-decoration: underline;
	}

	.gsc-comment-box-main {
		padding: 8px;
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
		border: 1px solid var(--color-border-default);
		border-radius: 6px;
		padding: 6px 10px;
		font-size: 13px;
		color: var(--color-fg-default);
		background: var(--color-canvas-subtle);
		transition: background-color 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
	}

	.gsc-input::placeholder,
	.gsc-textarea::placeholder {
		color: var(--color-fg-subtle);
	}

	.gsc-input:focus,
	.gsc-textarea:focus {
		outline: none;
		background: var(--color-canvas-default);
		border-color: var(--color-accent-emphasis);
		box-shadow: 0 0 0 3px var(--color-accent-muted);
	}

	.gsc-textarea {
		min-height: 108px;
		resize: vertical;
		font-family: var(--font-serif);
		font-size: 14px;
		line-height: 1.6;
		padding: 10px 12px;
	}

	.gsc-textarea::placeholder {
		font-family: var(--font-sans);
	}

	.gsc-preview-area {
		min-height: 108px;
		padding: 10px 12px;
		border: 1px solid var(--color-border-muted);
		border-radius: 6px;
		background: var(--color-canvas-default);
		font-family: var(--font-serif);
		font-size: 14px;
		line-height: 1.65;
		word-break: break-word;
	}

	.gsc-preview-empty {
		font-family: var(--font-sans);
		color: var(--color-fg-subtle);
	}

	.gsc-comment-box-bottom {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 0 8px 8px;
	}

	.gsc-markdown-hint {
		font-size: 12px;
		color: var(--color-fg-muted);
	}

	/* Primer Buttons matching giscus.css */
	.gsc-btn {
		padding: 5px 12px;
		font-size: 13px;
		font-weight: 500;
		color: var(--color-btn-text);
		background: var(--color-btn-bg);
		border: 1px solid var(--color-btn-border);
		border-radius: 6px;
		box-shadow: var(--color-btn-shadow), var(--color-btn-inset-shadow);
		cursor: pointer;
	}

	.gsc-btn:hover {
		background: var(--color-btn-hover-bg);
		border-color: var(--color-btn-hover-border);
	}

	.gsc-btn:active {
		background: var(--color-btn-active-bg);
		border-color: var(--color-btn-active-border);
		box-shadow: unset;
	}

	.gsc-btn-primary {
		padding: 5px 16px;
		font-size: 14px;
		font-weight: 500;
		color: var(--color-btn-primary-text);
		background: var(--color-btn-primary-bg);
		border: 1px solid var(--color-btn-primary-border);
		border-radius: 6px;
		box-shadow: var(--color-btn-primary-shadow), var(--color-btn-primary-inset-shadow);
		cursor: pointer;
		transition: background-color 0.12s ease, border-color 0.12s ease;
	}

	.gsc-btn-primary:hover:not(:disabled) {
		background: var(--color-btn-primary-hover-bg);
		border-color: var(--color-btn-primary-hover-border);
	}

	.gsc-btn-primary:active:not(:disabled) {
		box-shadow: unset;
	}

	.gsc-btn-primary:disabled {
		color: var(--color-btn-primary-disabled-text);
		background: var(--color-btn-primary-disabled-bg);
		border-color: var(--color-btn-primary-disabled-border);
		box-shadow: none;
		cursor: not-allowed;
	}

	.gsc-flash {
		margin: 0 8px 8px;
		padding: 8px 12px;
		border-radius: 6px;
		font-size: 13px;
	}

	.gsc-flash-error {
		background: var(--color-danger-subtle);
		border: 1px solid var(--color-danger-muted);
		color: var(--color-danger-fg);
	}

	.gsc-flash-success {
		background: var(--color-accent-subtle);
		border: 1px solid var(--color-border-default);
		color: var(--color-success-fg);
	}

	/* Rendered Markdown inside comments */
	:global(.gsc-link) {
		color: var(--color-success-fg);
		text-decoration: underline;
	}

	:global(.gsc-inline-code) {
		background: var(--color-canvas-subtle);
		color: var(--color-success-fg);
		padding: 0.15em 0.35em;
		border-radius: 4px;
		font-size: 85%;
	}

	:global(.gsc-pre) {
		background: var(--color-canvas-subtle);
		border: 1px solid var(--color-border-default);
		border-radius: 6px;
		padding: 10px 12px;
		overflow-x: auto;
		margin: 8px 0;
		font-size: 85%;
	}

	:global(.gsc-quote) {
		margin: 6px 0;
		padding: 0 12px;
		color: var(--color-fg-muted);
		border-left: 3px solid var(--color-border-default);
	}
</style>
