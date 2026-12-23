<script lang="ts">
	import { verifyAuth } from "./githubApi";
	import { DEFAULT_EDITOR_PREFS, DEFAULT_GITHUB_CONFIG } from "./storage";
	import type { AuthStatus, EditorPrefs, GitHubConfig } from "./types";

	interface Props {
		open: boolean;
		config: GitHubConfig;
		prefs: EditorPrefs;
		draftCount: number;
		oauthLogin?: string | null;
		onclose: () => void;
		onsave: (config: GitHubConfig, prefs: EditorPrefs) => void;
		oncleardrafts: () => void;
		onoauthlogout?: () => void;
	}

	let {
		open,
		config,
		prefs,
		draftCount,
		oauthLogin = null,
		onclose,
		onsave,
		oncleardrafts,
		onoauthlogout,
	}: Props = $props();

	let formConfig = $state<GitHubConfig>({ ...DEFAULT_GITHUB_CONFIG });
	let formPrefs = $state<EditorPrefs>({ ...DEFAULT_EDITOR_PREFS });
	let showToken = $state(false);
	let testing = $state(false);
	let testResult = $state<AuthStatus | null>(null);
	let confirmClearDrafts = $state(false);

	$effect(() => {
		if (open) {
			formConfig = { ...config };
			formPrefs = { ...prefs };
			testResult = null;
			confirmClearDrafts = false;
		}
	});

	async function handleTest() {
		testing = true;
		testResult = null;
		testResult = await verifyAuth(formConfig);
		testing = false;
	}

	function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		onsave(
			{
				token: formConfig.token.trim(),
				owner: formConfig.owner.trim() || "immccn123",
				repo: formConfig.repo.trim() || "imkenblog-static",
				branch: formConfig.branch.trim() || "main",
				blogDir: formConfig.blogDir.trim().replace(/^\/+|\/+$/g, "") || "src/content/blog",
				uploadsDir: formConfig.uploadsDir.trim().replace(/^\/+|\/+$/g, "") || "_uploads",
			},
			{ ...formPrefs },
		);
		onclose();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === "Escape") onclose();
	}
</script>

{#if open}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
		role="dialog"
		aria-modal="true"
		aria-label="编辑器与 GitHub 设置"
		tabindex="-1"
		onkeydown={handleKeydown}
		onclick={(e) => {
			if (e.target === e.currentTarget) onclose();
		}}
	>
		<div
			class="vsc-scroll max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-lg border shadow-2xl"
			style="background: var(--vsc-sidebar); border-color: var(--vsc-border); color: var(--vsc-text);"
		>
			<div
				class="flex items-center justify-between border-b px-5 py-3.5"
				style="border-color: var(--vsc-border);"
			>
				<div class="flex items-center gap-2">
					<span class="h-2.5 w-2.5 rounded-full" style="background: var(--vsc-accent);"></span>
					<h2 class="text-sm font-semibold" style="color: var(--vsc-text-strong);">
						工作台与 GitHub 仓库设置
					</h2>
				</div>
				<button
					type="button"
					class="rounded px-2 py-1 text-xs transition-colors hover:opacity-80"
					style="color: var(--vsc-muted);"
					onclick={onclose}
					aria-label="关闭设置"
				>
					✕
				</button>
			</div>

			<form class="space-y-5 p-5" onsubmit={handleSubmit}>
				<!-- GitHub OAuth One-Click Login (reuses Pages Functions OAuth App) -->
				<section
					class="rounded-lg border p-3.5"
					style="background: var(--vsc-surface); border-color: var(--vsc-accent-border);"
				>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div>
							<div class="text-xs font-semibold" style="color: var(--vsc-text-strong);">
								GitHub OAuth 一键登录（推荐）
							</div>
							<p class="mt-0.5 text-[11px]" style="color: var(--vsc-muted);">
								{#if oauthLogin}
									当前已通过 OAuth 登录 <strong>@{oauthLogin}</strong>，令牌加密存于 HttpOnly Cookie，免手动贴 PAT。
								{:else}
									复用站点管理员 OAuth App，经本站同源 Pages Function 换取加密会话令牌，仅允许站长账号登录。
								{/if}
							</p>
						</div>

						{#if oauthLogin}
							<button
								type="button"
								class="rounded border px-3 py-1.5 text-xs font-medium"
								style="border-color: var(--vsc-border); color: var(--vsc-danger);"
								onclick={() => onoauthlogout?.()}
							>
								退出 OAuth
							</button>
						{:else}
							<a
								href="/api/auth/login?mode=editor&next=/editor"
								class="rounded px-3 py-1.5 text-xs font-semibold text-white no-underline"
								style="background: var(--vsc-accent-strong);"
							>
								GitHub 一键登录
							</a>
						{/if}
					</div>
				</section>

				<!-- GitHub Token Section (Fallback PAT) -->
				<section class="space-y-3">
					<div class="flex items-center justify-between">
						<label
							for="gh-pat-input"
							class="text-xs font-semibold uppercase tracking-wide"
							style="color: var(--vsc-text-strong);"
						>
							备选：手动填写 GitHub Fine-Grained PAT
						</label>
						<a
							href="https://github.com/settings/personal-access-tokens/new"
							target="_blank"
							rel="noreferrer noopener"
							class="text-xs underline"
							style="color: var(--vsc-accent);"
						>
							前往 GitHub 创建 Token ↗
						</a>
					</div>

					<div class="flex gap-2">
						<input
							id="gh-pat-input"
							type={showToken ? "text" : "password"}
							bind:value={formConfig.token}
							placeholder="github_pat_..."
							autocomplete="off"
							class="flex-1 rounded border px-3 py-1.5 font-mono text-xs outline-none"
							style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						/>
						<button
							type="button"
							class="rounded border px-2.5 py-1.5 text-xs"
							style="background: var(--vsc-surface); border-color: var(--vsc-border); color: var(--vsc-text);"
							onclick={() => (showToken = !showToken)}
						>
							{showToken ? "隐藏" : "显示"}
						</button>
					</div>

					<div
						class="rounded border px-3 py-2.5 text-xs leading-relaxed"
						style="background: var(--vsc-accent-soft); border-color: var(--vsc-accent-border); color: var(--vsc-text);"
					>
						<div class="font-medium" style="color: var(--vsc-text-strong);">
							所需权限说明（纯前端直连 GitHub REST API）
						</div>
						<ul class="mt-1 list-disc space-y-0.5 pl-4" style="color: var(--vsc-muted);">
							<li>
								Token 仅保存在当前浏览器的 <code class="font-mono">localStorage</code>，绝不经过第三方服务器。
							</li>
							<li>
								建议选择 <strong>Only select repositories</strong> →
								<code class="font-mono">{formConfig.owner}/{formConfig.repo}</code>。
							</li>
							<li>
								Repository permissions 仅需开启：
								<strong style="color: var(--vsc-accent);">Contents: Read and write</strong>。
							</li>
						</ul>
					</div>
				</section>

				<!-- Repository Config -->
				<section class="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<div>
						<label
							for="gh-owner"
							class="mb-1 block text-xs"
							style="color: var(--vsc-muted);"
						>
							仓库所有者 (Owner)
						</label>
						<input
							id="gh-owner"
							type="text"
							bind:value={formConfig.owner}
							class="w-full rounded border px-2.5 py-1.5 font-mono text-xs outline-none"
							style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						/>
					</div>

					<div>
						<label
							for="gh-repo"
							class="mb-1 block text-xs"
							style="color: var(--vsc-muted);"
						>
							仓库名 (Repo)
						</label>
						<input
							id="gh-repo"
							type="text"
							bind:value={formConfig.repo}
							class="w-full rounded border px-2.5 py-1.5 font-mono text-xs outline-none"
							style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						/>
					</div>

					<div>
						<label
							for="gh-branch"
							class="mb-1 block text-xs"
							style="color: var(--vsc-muted);"
						>
							分支 (Branch)
						</label>
						<input
							id="gh-branch"
							type="text"
							bind:value={formConfig.branch}
							class="w-full rounded border px-2.5 py-1.5 font-mono text-xs outline-none"
							style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						/>
					</div>

					<div>
						<label
							for="gh-blogdir"
							class="mb-1 block text-xs"
							style="color: var(--vsc-muted);"
						>
							文章目录
						</label>
						<input
							id="gh-blogdir"
							type="text"
							bind:value={formConfig.blogDir}
							class="w-full rounded border px-2.5 py-1.5 font-mono text-xs outline-none"
							style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						/>
					</div>
				</section>

				<!-- Connection Test -->
				<div class="flex flex-wrap items-center gap-3">
					<button
						type="button"
						disabled={testing}
						class="rounded border px-3 py-1.5 text-xs font-medium transition-opacity disabled:opacity-50"
						style="background: var(--vsc-surface); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						onclick={handleTest}
					>
						{testing ? "正在测试连接..." : "测试 Token 与仓库连接"}
					</button>

					{#if testResult}
						{#if testResult.valid}
							<span class="text-xs" style="color: var(--vsc-success);">
								✓ 已认证 @{testResult.login} · {testResult.repoFullName}
								{testResult.canPush ? "（可读写）" : "（仅只读，请检查 Contents 写权限）"}
							</span>
						{:else}
							<span class="text-xs" style="color: var(--vsc-danger);">
								✕ {testResult.error}
							</span>
						{/if}
					{/if}
				</div>

				<hr style="border-color: var(--vsc-border);" />

				<!-- Editor Preferences -->
				<section class="space-y-3">
					<div
						class="text-xs font-semibold uppercase tracking-wide"
						style="color: var(--vsc-text-strong);"
					>
						编辑器外观与行为
					</div>

					<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<div class="flex items-center justify-between rounded border px-3 py-2" style="border-color: var(--vsc-border); background: var(--vsc-surface);">
							<span class="text-xs">颜色主题</span>
							<select
								bind:value={formPrefs.theme}
								class="rounded border px-2 py-1 text-xs outline-none"
								style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
							>
								<option value="dark">VS Code Dark</option>
								<option value="light">VS Code Light</option>
							</select>
						</div>

						<div class="flex items-center justify-between rounded border px-3 py-2" style="border-color: var(--vsc-border); background: var(--vsc-surface);">
							<span class="text-xs">字号 ({formPrefs.fontSize}px)</span>
							<input
								type="range"
								min="12"
								max="20"
								step="1"
								bind:value={formPrefs.fontSize}
								class="w-24 accent-[#cc9aa2]"
							/>
						</div>

						<label class="flex cursor-pointer items-center justify-between rounded border px-3 py-2 text-xs" style="border-color: var(--vsc-border); background: var(--vsc-surface);">
							<span>自动换行 (Word Wrap)</span>
							<input type="checkbox" bind:checked={formPrefs.wordWrap} class="accent-[#cc9aa2]" />
						</label>

						<label class="flex cursor-pointer items-center justify-between rounded border px-3 py-2 text-xs" style="border-color: var(--vsc-border); background: var(--vsc-surface);">
							<span>代码缩略图 (Minimap)</span>
							<input type="checkbox" bind:checked={formPrefs.minimap} class="accent-[#cc9aa2]" />
						</label>
					</div>
				</section>

				<!-- Danger / Maintenance -->
				<div
					class="flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2.5 text-xs"
					style="border-color: var(--vsc-border); background: var(--vsc-bg);"
				>
					<span style="color: var(--vsc-muted);">
						本地缓存草稿：{draftCount} 份（刷新页面自动恢复）
					</span>
					{#if draftCount > 0}
						{#if !confirmClearDrafts}
							<button
								type="button"
								class="rounded px-2 py-1 text-xs"
								style="color: var(--vsc-danger);"
								onclick={() => (confirmClearDrafts = true)}
							>
								清空所有本地草稿
							</button>
						{:else}
							<div class="flex items-center gap-2">
								<button
									type="button"
									class="rounded px-2 py-1 text-xs font-medium text-white"
									style="background: var(--vsc-danger);"
									onclick={() => {
										oncleardrafts();
										confirmClearDrafts = false;
									}}
								>
									确认清空
								</button>
								<button
									type="button"
									class="text-xs"
									style="color: var(--vsc-muted);"
									onclick={() => (confirmClearDrafts = false)}
								>
									取消
								</button>
							</div>
						{/if}
					{/if}
				</div>

				<!-- Footer Buttons -->
				<div
					class="flex items-center justify-end gap-2 border-t pt-4"
					style="border-color: var(--vsc-border);"
				>
					<button
						type="button"
						class="rounded border px-3.5 py-1.5 text-xs"
						style="border-color: var(--vsc-border); color: var(--vsc-text);"
						onclick={onclose}
					>
						取消
					</button>
					<button
						type="submit"
						class="rounded px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
						style="background: var(--vsc-accent-strong);"
					>
						保存设置并刷新
					</button>
				</div>
			</form>
		</div>
	</div>
{/if}
