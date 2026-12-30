<script lang="ts">
	import { onMount } from "svelte";

	export let apiBase: string = "/api";
	const cleanApiBase = apiBase.replace(/\/+$/, "");

	type PageAction = "confirm" | "unsubscribe";
	type NotifyStatus = "none" | "pending_confirm" | "active" | "unsubscribed";

	interface NotifyMeta {
		scope: PageAction;
		commentId: number;
		slug: string;
		authorName: string;
		commentStatus: string;
		notifyStatus: NotifyStatus;
		emailMasked: string;
		optedOut: boolean;
	}

	let token = "";
	let requestedAction: PageAction = "unsubscribe";
	let loading = true;
	let submitting = false;
	let meta: NotifyMeta | null = null;
	let errorMsg = "";
	let doneMessage = "";

	async function loadMeta() {
		loading = true;
		errorMsg = "";
		doneMessage = "";

		const params = new URLSearchParams(window.location.search);
		token = (params.get("token") || "").trim();
		const rawAction = (params.get("action") || "").trim();
		requestedAction = rawAction === "confirm" ? "confirm" : "unsubscribe";

		if (!token) {
			errorMsg = "缺少有效的验证参数，请从邮件中的链接重新打开。";
			loading = false;
			return;
		}

		try {
			const res = await fetch(
				`${cleanApiBase}/notify?token=${encodeURIComponent(token)}`,
				{ credentials: "same-origin" }
			);
			const data = (await res.json().catch(() => ({}))) as Partial<NotifyMeta> & {
				ok?: boolean;
				error?: string;
			};
			if (!res.ok || !data.ok) {
				errorMsg = data.error || "链接无效或已过期。";
				meta = null;
			} else {
				meta = data as NotifyMeta;
			}
		} catch {
			errorMsg = "无法连接服务器，请稍后重试。";
		} finally {
			loading = false;
		}
	}

	async function runAction(action: "confirm" | "unsubscribe" | "unsubscribe_all") {
		if (!token || submitting) return;
		submitting = true;
		errorMsg = "";
		doneMessage = "";

		try {
			const res = await fetch(`${cleanApiBase}/notify`, {
				method: "POST",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ token, action }),
			});
			const data = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				notifyStatus?: NotifyStatus;
				optedOut?: boolean;
				message?: string;
				error?: string;
			};
			if (!res.ok || !data.ok) {
				errorMsg = data.error || `操作失败（HTTP ${res.status}）`;
			} else {
				doneMessage = data.message || "操作已完成。";
				if (meta) {
					meta = {
						...meta,
						notifyStatus: data.notifyStatus ?? meta.notifyStatus,
						optedOut: data.optedOut ?? meta.optedOut,
						emailMasked:
							action === "unsubscribe" || action === "unsubscribe_all"
								? ""
								: meta.emailMasked,
					};
				}
			}
		} catch {
			errorMsg = "网络异常，请稍后重试。";
		} finally {
			submitting = false;
		}
	}

	onMount(loadMeta);
</script>

<section class="notify-wrap">
	<h1 class="notify-title">
		{requestedAction === "confirm" ? "确认评论变动通知" : "退订评论邮件通知"}
	</h1>

	{#if loading}
		<p class="notify-muted">正在检查链接状态……</p>
	{:else if errorMsg && !meta}
		<p class="notify-error">{errorMsg}</p>
		<p class="notify-links">
			<a class="text-link link-invert" href="/">返回首页</a>
		</p>
	{:else if meta}
		<div class="notify-meta">
			<p>
				评论文章：<a
					class="text-link link-invert"
					href={`${meta.slug}#comment-${meta.commentId}`}
				>
					{meta.slug}
				</a>（#{meta.commentId}）
			</p>
			{#if meta.emailMasked}
				<p>接收邮箱：<span class="notify-mono">{meta.emailMasked}</span></p>
			{/if}
			<p>
				当前状态：
				<strong>
					{#if meta.optedOut}
						已拒收本站全部邮件
					{:else if meta.notifyStatus === "active"}
						已开启通知
					{:else if meta.notifyStatus === "pending_confirm"}
						待确认
					{:else}
						已退订
					{/if}
				</strong>
			</p>
		</div>

		{#if doneMessage}
			<p class="notify-success">{doneMessage}</p>
		{/if}
		{#if errorMsg}
			<p class="notify-error">{errorMsg}</p>
		{/if}

		<div class="notify-actions">
			{#if requestedAction === "confirm" && meta.scope === "confirm"}
				{#if meta.notifyStatus === "pending_confirm" && !meta.optedOut}
					<button
						type="button"
						class="notify-btn-primary"
						disabled={submitting}
						on:click={() => runAction("confirm")}
					>
						{submitting ? "处理中..." : "确认接收后续变动通知"}
					</button>
					<button
						type="button"
						class="notify-btn"
						disabled={submitting}
						on:click={() => runAction("unsubscribe")}
					>
						不需要，取消本条通知
					</button>
				{:else if meta.notifyStatus === "active"}
					<button
						type="button"
						class="notify-btn"
						disabled={submitting}
						on:click={() => runAction("unsubscribe")}
					>
						退订本条评论通知
					</button>
				{/if}

				{#if !meta.optedOut}
					<button
						type="button"
						class="notify-btn-link"
						disabled={submitting}
						on:click={() => runAction("unsubscribe_all")}
					>
						非本人操作 / 不再接收本站任何评论邮件
					</button>
				{/if}
			{:else}
				{#if meta.notifyStatus === "active" || meta.notifyStatus === "pending_confirm"}
					<button
						type="button"
						class="notify-btn-primary"
						disabled={submitting}
						on:click={() => runAction("unsubscribe")}
					>
						{submitting ? "处理中..." : "退订本条评论的通知"}
					</button>
				{/if}
				{#if !meta.optedOut}
					<button
						type="button"
						class="notify-btn"
						disabled={submitting}
						on:click={() => runAction("unsubscribe_all")}
					>
						{submitting ? "处理中..." : "退订该邮箱在本站的全部通知"}
					</button>
				{/if}
			{/if}
		</div>

		<p class="notify-links">
			<a
				class="text-link link-invert"
				href={`${meta.slug}#comment-${meta.commentId}`}
			>
				查看原评论
			</a>
			<span class="notify-sep">/</span>
			<a class="text-link link-invert" href="/">返回首页</a>
		</p>
	{/if}
</section>

<style>
	.notify-wrap {
		max-width: 640px;
		padding: 1.5rem 0 2.5rem;
		font-family: var(--font-serif);
	}

	.notify-title {
		font-size: 1.6rem;
		font-weight: 700;
		margin: 0 0 1.25rem;
		padding-left: 0.75rem;
		border-left: 4px solid var(--color-impink);
	}

	.notify-meta {
		font-size: 0.96rem;
		line-height: 1.85;
		margin-bottom: 1.25rem;
	}

	.notify-meta p {
		margin: 0.25rem 0;
	}

	.notify-mono {
		font-family: var(--font-sans);
		font-size: 0.92rem;
	}

	.notify-muted {
		font-family: var(--font-sans);
		font-size: 0.9rem;
		color: #888;
	}

	.notify-success,
	.notify-error {
		margin: 1rem 0;
		padding: 6px 12px;
		font-family: var(--font-sans);
		font-size: 0.9rem;
	}

	.notify-success {
		border-left: 2px solid var(--color-impink);
		color: #a35b63;
	}

	.notify-error {
		border-left: 2px solid #c94a58;
		color: #c94a58;
	}

	.notify-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem;
		margin: 1.5rem 0;
		font-family: var(--font-sans);
	}

	.notify-btn-primary,
	.notify-btn {
		padding: 7px 16px;
		font-size: 0.88rem;
		border-radius: 0;
		border: none;
		cursor: pointer;
	}

	.notify-btn-primary {
		background: #c9717e;
		color: #fff;
	}

	.notify-btn-primary:hover:not(:disabled) {
		background: #b8616e;
	}

	.notify-btn {
		background: var(--color-surface);
		color: inherit;
	}

	.notify-btn:hover:not(:disabled) {
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.notify-btn-link {
		background: transparent;
		border: none;
		padding: 4px 2px;
		font-size: 0.82rem;
		color: #888;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.notify-btn-link:hover:not(:disabled) {
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.notify-btn-primary:disabled,
	.notify-btn:disabled,
	.notify-btn-link:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.notify-links {
		margin-top: 1.75rem;
		font-family: var(--font-sans);
		font-size: 0.88rem;
	}

	.notify-sep {
		margin: 0 0.5rem;
		color: #a3a3a3;
	}

	@media (prefers-color-scheme: dark) {
		.notify-success {
			color: #e2a3ad;
		}
		.notify-error {
			color: #f08892;
		}
	}
</style>
