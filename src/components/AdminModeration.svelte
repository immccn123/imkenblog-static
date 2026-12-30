<script lang="ts">
	import { onMount } from "svelte";

	export let apiBase: string = "/api";
	const cleanApiBase = apiBase.replace(/\/+$/, "");

	type CommentStatus = "pending" | "approved" | "rejected";
	type NotifyStatus = "none" | "pending_confirm" | "active" | "unsubscribed";
	type FilterStatus = CommentStatus | "all";

	interface AdminComment {
		id: number;
		slug: string;
		parent_id: number | null;
		author_name: string;
		author_url: string;
		avatar_url: string | null;
		content: string;
		status: CommentStatus;
		is_admin: boolean;
		user_agent: string;
		created_at: number;
		notify_status: NotifyStatus;
		notify_email: string;
		notify_email_masked: string;
		email_opted_out: boolean;
		notify_last_error: string;
		can_retry_notify: boolean;
	}

	let checkingAuth = true;
	let authenticated = false;
	let adminLogin = "";
	let adminAvatar = "";

	let filter: FilterStatus = "pending";
	let comments: AdminComment[] = [];
	let counts = { pending: 0, approved: 0, rejected: 0 };
	let loading = false;
	let errorMsg = "";

	let replyingId: number | null = null;
	let replyText = "";
	let editingNotifyId: number | null = null;
	let editNotifyEmail = "";
	let editNotifyStatus: NotifyStatus = "none";
	let editClearOptOut = false;
	let busyId: number | null = null;

	function formatTime(ts: number): string {
		try {
			return new Intl.DateTimeFormat("zh-CN", {
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				second: "2-digit",
				hour12: false,
			}).format(new Date(ts));
		} catch {
			return new Date(ts).toISOString();
		}
	}

	async function checkSession() {
		checkingAuth = true;
		try {
			const res = await fetch(`${cleanApiBase}/auth/me`, {
				credentials: "same-origin",
			});
			const data = (await res.json()) as {
				authenticated?: boolean;
				login?: string;
				avatarUrl?: string;
			};
			authenticated = Boolean(data.authenticated);
			adminLogin = data.login || "";
			adminAvatar = data.avatarUrl || "";
			if (authenticated) {
				await loadComments();
			}
		} catch {
			errorMsg = "登录状态检查失败";
		} finally {
			checkingAuth = false;
		}
	}

	async function loadComments(targetFilter: FilterStatus = filter) {
		filter = targetFilter;
		loading = true;
		errorMsg = "";
		try {
			const res = await fetch(
				`${cleanApiBase}/admin/comments?status=${encodeURIComponent(filter)}`,
				{ credentials: "same-origin" }
			);
			if (res.status === 401) {
				authenticated = false;
				return;
			}
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as {
				comments: AdminComment[];
				counts: { pending: number; approved: number; rejected: number };
			};
			comments = data.comments || [];
			counts = data.counts || counts;
		} catch (err) {
			errorMsg = "加载评论失败";
			console.error(err);
		} finally {
			loading = false;
		}
	}

	async function setStatus(id: number, status: CommentStatus) {
		busyId = id;
		try {
			const res = await fetch(`${cleanApiBase}/admin/comments/${id}`, {
				method: "PATCH",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ status }),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			await loadComments();
		} catch {
			errorMsg = "更新状态失败";
		} finally {
			busyId = null;
		}
	}

	async function cancelNotification(id: number) {
		if (!confirm(`确定取消评论 #${id} 的邮件通知并清除已存邮箱吗？`)) return;
		busyId = id;
		try {
			const res = await fetch(`${cleanApiBase}/admin/comments/${id}`, {
				method: "PATCH",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ notify_action: "cancel" }),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			await loadComments();
		} catch {
			errorMsg = "取消邮件通知失败";
		} finally {
			busyId = null;
		}
	}

	function openNotifyEditor(c: AdminComment) {
		if (editingNotifyId === c.id) {
			editingNotifyId = null;
			return;
		}
		replyingId = null;
		editingNotifyId = c.id;
		editNotifyEmail = c.notify_email || "";
		editNotifyStatus = c.notify_status || "none";
		editClearOptOut = false;
	}

	async function saveNotifyEdit(id: number) {
		busyId = id;
		errorMsg = "";
		try {
			const res = await fetch(`${cleanApiBase}/admin/comments/${id}`, {
				method: "PATCH",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					notify_action: "update",
					notify_status: editNotifyStatus,
					notify_email: editNotifyEmail.trim(),
					clear_optout: editClearOptOut,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				error?: string;
			};
			if (!res.ok || !data.ok) {
				errorMsg = data.error || "保存订阅设置失败";
				return;
			}
			editingNotifyId = null;
			await loadComments();
		} catch {
			errorMsg = "保存订阅设置请求失败";
		} finally {
			busyId = null;
		}
	}

	async function retryNotification(id: number) {
		busyId = id;
		errorMsg = "";
		try {
			const res = await fetch(`${cleanApiBase}/admin/comments/${id}`, {
				method: "PATCH",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ notify_action: "retry" }),
			});
			const data = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				notify_last_error?: string;
				error?: string;
			};
			if (!res.ok || !data.ok) {
				errorMsg = data.error || "重发通知失败";
			} else if (data.notify_last_error) {
				errorMsg = `重发仍失败：${data.notify_last_error}`;
			}
			await loadComments();
		} catch {
			errorMsg = "重发通知请求失败";
		} finally {
			busyId = null;
		}
	}

	async function deleteComment(id: number) {
		if (!confirm(`确定彻底删除评论 #${id}（及其子回复）吗？`)) return;
		busyId = id;
		try {
			const res = await fetch(`${cleanApiBase}/admin/comments/${id}`, {
				method: "DELETE",
				credentials: "same-origin",
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			await loadComments();
		} catch {
			errorMsg = "删除失败";
		} finally {
			busyId = null;
		}
	}

	async function submitAdminReply(parent: AdminComment) {
		if (!replyText.trim()) return;
		busyId = parent.id;
		try {
			// Ensure parent is approved first if still pending; skip standalone confirm email
			// so the immediate reply sends a single merged approval+reply notification.
			if (parent.status !== "approved") {
				await fetch(`${cleanApiBase}/admin/comments/${parent.id}`, {
					method: "PATCH",
					credentials: "same-origin",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ status: "approved", skip_confirm_email: true }),
				});
			}
			const res = await fetch(`${cleanApiBase}/comments`, {
				method: "POST",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					slug: parent.slug,
					parent_id: parent.id,
					author_name: adminLogin || "Imken",
					content: replyText.trim(),
				}),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			replyingId = null;
			replyText = "";
			await loadComments();
		} catch {
			errorMsg = "回复失败";
		} finally {
			busyId = null;
		}
	}

	async function logout() {
		await fetch(`${cleanApiBase}/auth/logout`, {
			method: "POST",
			credentials: "same-origin",
		});
		authenticated = false;
		comments = [];
	}

	onMount(checkSession);
</script>

<div class="adm-wrap">
	<div class="adm-top">
		<h1 class="adm-title">评论审核后台</h1>
		<div class="adm-top-right">
			<a class="adm-link-btn" href="/editor">网页编辑器</a>
			<a class="adm-link-btn" href="/">返回首页</a>
			{#if authenticated}
				<span class="adm-user">
					{#if adminAvatar}
						<img src={adminAvatar} alt="" class="adm-avatar" />
					{/if}
					{adminLogin}
				</span>
				<button type="button" class="adm-btn" on:click={logout}>退出</button>
			{/if}
		</div>
	</div>

	{#if checkingAuth}
		<div class="adm-box">正在验证登录状态……</div>
	{:else if !authenticated}
		<div class="adm-box adm-login-box">
			<p>请使用管理员账号登录。</p>
			<a class="adm-btn-primary" href={`${cleanApiBase}/auth/login?next=/admin`}>
				使用 GitHub 登录
			</a>
		</div>
	{:else}
		<div class="adm-tabs">
			<button
				type="button"
				class:active={filter === "pending"}
				on:click={() => loadComments("pending")}
			>
				待审核 ({counts.pending})
			</button>
			<button
				type="button"
				class:active={filter === "approved"}
				on:click={() => loadComments("approved")}
			>
				已通过 ({counts.approved})
			</button>
			<button
				type="button"
				class:active={filter === "rejected"}
				on:click={() => loadComments("rejected")}
			>
				已拒绝 ({counts.rejected})
			</button>
			<button
				type="button"
				class:active={filter === "all"}
				on:click={() => loadComments("all")}
			>
				全部 ({counts.pending + counts.approved + counts.rejected})
			</button>
			<button type="button" class="adm-refresh" on:click={() => loadComments()}>
				刷新
			</button>
		</div>

		{#if errorMsg}
			<p class="adm-err">{errorMsg}</p>
		{/if}

		{#if loading}
			<div class="adm-box">加载中……</div>
		{:else if comments.length === 0}
			<div class="adm-box">当前分类下暂无评论。</div>
		{:else}
			<div class="adm-list">
				{#each comments as c (c.id)}
					<article class="adm-card">
						<div class="adm-card-meta">
							<span class="adm-id">#{c.id}</span>
							<strong>{c.author_name}</strong>
							{#if c.is_admin}
								<span class="adm-badge adm-badge-admin">站长</span>
							{/if}
							<span class="adm-badge adm-badge-{c.status}">
								{c.status === "pending"
									? "待审核"
									: c.status === "approved"
										? "已通过"
										: "已拒绝"}
							</span>
							<a class="adm-slug" href={c.slug} target="_blank">{c.slug}</a>
							{#if c.parent_id}
								<span class="adm-muted">回复 #{c.parent_id}</span>
							{/if}
							{#if c.notify_status && c.notify_status !== "none"}
								<span class="adm-badge adm-badge-notify-{c.notify_status}">
									{c.notify_status === "pending_confirm"
										? "待确认通知"
										: c.notify_status === "active"
											? "已订阅通知"
											: "已退订通知"}
								</span>
							{/if}
							{#if c.email_opted_out}
								<span class="adm-badge adm-badge-optout">整站拒收</span>
							{/if}
							<span class="adm-time">{formatTime(c.created_at)}</span>
						</div>

						<div class="adm-content">{c.content}</div>

						{#if c.notify_email || c.notify_email_masked || c.author_url}
							<div class="adm-extra">
								{#if c.notify_email || c.notify_email_masked}
									<span class="adm-extra-item">
										邮箱：<code>{c.notify_email || c.notify_email_masked}</code>
									</span>
								{/if}
								{#if c.author_url}
									<span class="adm-extra-item">
										网址：
										<a href={c.author_url} target="_blank" rel="noreferrer noopener">
											{c.author_url}
										</a>
									</span>
								{/if}
							</div>
						{/if}

						{#if c.notify_last_error}
							<div class="adm-notify-err">
								邮件异常：{c.notify_last_error}
							</div>
						{/if}

						<div class="adm-actions">
							{#if c.status !== "approved"}
								<button
									type="button"
									class="adm-btn-primary"
									disabled={busyId === c.id}
									on:click={() => setStatus(c.id, "approved")}
								>
									通过
								</button>
							{/if}
							{#if c.status !== "rejected"}
								<button
									type="button"
									class="adm-btn"
									disabled={busyId === c.id}
									on:click={() => setStatus(c.id, "rejected")}
								>
									拒绝
								</button>
							{/if}
							<button
								type="button"
								class="adm-btn"
								disabled={busyId === c.id}
								on:click={() => {
									editingNotifyId = null;
									replyingId = replyingId === c.id ? null : c.id;
									replyText = "";
								}}
							>
								回复
							</button>
							<button
								type="button"
								class="adm-btn"
								disabled={busyId === c.id}
								on:click={() => openNotifyEditor(c)}
							>
								编辑订阅
							</button>
							{#if c.can_retry_notify}
								<button
									type="button"
									class="adm-btn"
									disabled={busyId === c.id}
									on:click={() => retryNotification(c.id)}
								>
									{c.notify_last_error ? "重发通知" : "发送确认信"}
								</button>
							{/if}
							{#if c.notify_status === "pending_confirm" || c.notify_status === "active"}
								<button
									type="button"
									class="adm-btn"
									disabled={busyId === c.id}
									on:click={() => cancelNotification(c.id)}
								>
									取消通知
								</button>
							{/if}
							<button
								type="button"
								class="adm-btn adm-btn-danger"
								disabled={busyId === c.id}
								on:click={() => deleteComment(c.id)}
							>
								删除
							</button>
						</div>

						{#if editingNotifyId === c.id}
							<div class="adm-notify-editor">
								<div class="adm-notify-fields">
									<label class="adm-field">
										<span>邮箱地址</span>
										<input
											type="email"
											bind:value={editNotifyEmail}
											maxlength="120"
											placeholder="留空则清除已存邮箱"
										/>
									</label>
									<label class="adm-field">
										<span>订阅状态</span>
										<select bind:value={editNotifyStatus}>
											<option value="none">未开启（none）</option>
											<option value="pending_confirm">待确认（pending_confirm）</option>
											<option value="active">已订阅（active）</option>
											<option value="unsubscribed">已退订（unsubscribed，清空邮箱）</option>
										</select>
									</label>
								</div>
								{#if c.email_opted_out}
									<label class="adm-optout-check">
										<input type="checkbox" bind:checked={editClearOptOut} />
										<span>同时解除该邮箱的整站拒收状态</span>
									</label>
								{/if}
								<div class="adm-reply-actions">
									<button
										type="button"
										class="adm-btn-primary"
										disabled={busyId === c.id}
										on:click={() => saveNotifyEdit(c.id)}
									>
										保存订阅设置
									</button>
									<button
										type="button"
										class="adm-btn"
										on:click={() => (editingNotifyId = null)}
									>
										取消
									</button>
								</div>
							</div>
						{/if}

						{#if replyingId === c.id}
							<div class="adm-reply-box">
								<textarea
									bind:value={replyText}
									rows="3"
									placeholder="输入回复（待审核评论将一并通过）"
								></textarea>
								<div class="adm-reply-actions">
									<button
										type="button"
										class="adm-btn-primary"
										disabled={busyId === c.id || !replyText.trim()}
										on:click={() => submitAdminReply(c)}
									>
										发送回复
									</button>
									<button
										type="button"
										class="adm-btn"
										on:click={() => (replyingId = null)}
									>
										取消
									</button>
								</div>
							</div>
						{/if}
					</article>
				{/each}
			</div>
		{/if}
	{/if}
</div>

<style>
	.adm-wrap {
		max-width: 960px;
		margin: 0 auto;
		padding: 1.5rem 0;
		color: #402e30;
	}

	.adm-top {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 0.75rem;
		border-bottom: 2px solid #cc9aa2;
		padding-bottom: 0.75rem;
		margin-bottom: 1.25rem;
	}

	.adm-title {
		font-size: 1.5rem;
		font-weight: 700;
		margin: 0;
	}

	.adm-top-right {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		font-size: 0.88rem;
	}

	.adm-user {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		background: #fbeff0;
		padding: 0.2rem 0.6rem;
		border-radius: 999px;
		border: 1px solid #e2bbc0;
	}

	.adm-avatar {
		width: 20px;
		height: 20px;
		border-radius: 999px;
	}

	.adm-link-btn {
		color: #a35b63;
		text-decoration: none;
		padding: 0.25rem 0.55rem;
		border: 1px solid #e2bbc0;
		border-radius: 0.375rem;
	}

	.adm-link-btn:hover {
		background: #fbeff0;
	}

	.adm-box {
		background: #fbeff0;
		border: 1px solid #e2bbc0;
		border-radius: 0.5rem;
		padding: 2rem;
		text-align: center;
		color: #7a5e61;
	}

	.adm-login-box {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1rem;
	}

	.adm-tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-bottom: 1rem;
	}

	.adm-tabs button {
		background: #fff;
		border: 1px solid #e2bbc0;
		border-radius: 0.375rem;
		padding: 0.35rem 0.8rem;
		font-size: 0.88rem;
		cursor: pointer;
		color: #402e30;
	}

	.adm-tabs button.active {
		background: #cc9aa2;
		color: #fff;
		border-color: #b77f87;
	}

	.adm-refresh {
		margin-left: auto;
	}

	.adm-err {
		color: #a0353f;
		background: #fdf0f2;
		border: 1px solid #e2b1b5;
		padding: 0.5rem 0.75rem;
		border-radius: 0.375rem;
		margin-bottom: 1rem;
	}

	.adm-list {
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
	}

	.adm-card {
		background: #fff;
		border: 1px solid #e2bbc0;
		border-radius: 0.5rem;
		padding: 1rem;
	}

	.adm-card-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.85rem;
		margin-bottom: 0.6rem;
	}

	.adm-id,
	.adm-muted,
	.adm-time {
		color: #9b7e84;
	}

	.adm-time {
		margin-left: auto;
	}

	.adm-slug {
		color: #a35b63;
		text-decoration: underline;
	}

	.adm-badge {
		font-size: 0.72rem;
		padding: 0.08rem 0.45rem;
		border-radius: 0.25rem;
		font-weight: 600;
	}

	.adm-badge-admin {
		background: #cc9aa2;
		color: #fff;
	}

	.adm-badge-pending {
		background: #fdf0f2;
		color: #b0656c;
		border: 1px solid #e2b1b5;
	}

	.adm-badge-approved {
		background: #ecfdf5;
		color: #047857;
		border: 1px solid #a7f3d0;
	}

	.adm-badge-rejected {
		background: #f3f4f6;
		color: #6b7280;
		border: 1px solid #d1d5db;
	}

	.adm-badge-notify-pending_confirm {
		background: #fef9c3;
		color: #854d0e;
		border: 1px solid #fde047;
	}

	.adm-badge-notify-active {
		background: #eff6ff;
		color: #1d4ed8;
		border: 1px solid #bfdbfe;
	}

	.adm-badge-notify-unsubscribed {
		background: #f3f4f6;
		color: #6b7280;
		border: 1px solid #d1d5db;
	}

	.adm-badge-optout {
		background: #fdf0f2;
		color: #a0353f;
		border: 1px solid #e2b1b5;
	}

	.adm-content {
		white-space: pre-wrap;
		word-break: break-word;
		background: #fbeff066;
		border-left: 3px solid #cc9aa2;
		padding: 0.65rem 0.85rem;
		border-radius: 0.25rem;
		font-size: 0.92rem;
		line-height: 1.6;
		margin-bottom: 0.65rem;
	}

	.adm-extra {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1.25rem;
		font-size: 0.82rem;
		color: #7a5e61;
		margin-bottom: 0.65rem;
	}

	.adm-extra code {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		background: #fbeff0;
		padding: 0.05rem 0.35rem;
		color: #402e30;
	}

	.adm-notify-editor {
		margin-top: 0.75rem;
		padding: 0.75rem;
		background: #fbeff066;
		border: 1px solid #e2bbc0;
		border-radius: 0.375rem;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}

	.adm-notify-fields {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 0.6rem;
	}

	.adm-field {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.82rem;
		color: #7a5e61;
	}

	.adm-field input,
	.adm-field select {
		width: 100%;
		background: #fff;
		color: #402e30;
		border: 1px solid #e2bbc0;
		border-radius: 0.375rem;
		padding: 0.4rem 0.6rem;
		font-size: 0.88rem;
		box-sizing: border-box;
	}

	.adm-optout-check {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.84rem;
		color: #a0353f;
		cursor: pointer;
	}

	.adm-notify-err {
		font-size: 0.82rem;
		color: #a0353f;
		background: #fdf0f2;
		border-left: 3px solid #c94a58;
		padding: 0.35rem 0.6rem;
		margin-bottom: 0.65rem;
	}

	.adm-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.adm-btn,
	.adm-btn-primary {
		border-radius: 0.375rem;
		padding: 0.35rem 0.8rem;
		font-size: 0.85rem;
		cursor: pointer;
		text-decoration: none;
		display: inline-block;
	}

	.adm-btn {
		background: #fbeff0;
		color: #402e30;
		border: 1px solid #d3a7ae;
	}

	.adm-btn:hover:not(:disabled) {
		background: #f2d4d8;
	}

	.adm-btn-primary {
		background: #cc9aa2;
		color: #fff;
		border: 1px solid #b77f87;
	}

	.adm-btn-primary:hover:not(:disabled) {
		background: #c28890;
	}

	.adm-btn-danger {
		color: #a0353f;
	}

	.adm-reply-box {
		margin-top: 0.75rem;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.adm-reply-box textarea {
		width: 100%;
		border: 1px solid #e2bbc0;
		border-radius: 0.375rem;
		padding: 0.5rem 0.7rem;
		font-size: 0.9rem;
		box-sizing: border-box;
	}

	.adm-reply-actions {
		display: flex;
		gap: 0.5rem;
	}
</style>
