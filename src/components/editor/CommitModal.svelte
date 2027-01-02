<script lang="ts">
	import { parseFrontmatter } from "./preview";
	import type { OpenTab, StagedAsset } from "./types";

	interface Props {
		open: boolean;
		tab: OpenTab | null;
		tabDirty: boolean;
		stagedAssets: StagedAsset[];
		branch: string;
		repoFullName: string;
		committing: boolean;
		onclose: () => void;
		oncommit: (message: string) => void;
		onunstageasset?: (path: string) => void;
	}

	let {
		open,
		tab,
		tabDirty,
		stagedAssets,
		branch,
		repoFullName,
		committing,
		onclose,
		oncommit,
		onunstageasset,
	}: Props = $props();

	let commitMessage = $state("");

	const hasPostChange = $derived(Boolean(tab && tabDirty));
	const totalChanges = $derived((hasPostChange ? 1 : 0) + stagedAssets.length);

	const lineDiff = $derived.by(() => {
		if (!tab || !tabDirty) return { added: 0, removed: 0 };
		if (tab.isNew) {
			return { added: tab.content.split("\n").length, removed: 0 };
		}
		const oldLines = tab.remoteContent.split("\n");
		const newLines = tab.content.split("\n");
		const oldSet = new Map<string, number>();
		for (const l of oldLines) oldSet.set(l, (oldSet.get(l) ?? 0) + 1);
		let unchanged = 0;
		for (const l of newLines) {
			const c = oldSet.get(l) ?? 0;
			if (c > 0) {
				unchanged++;
				oldSet.set(l, c - 1);
			}
		}
		return {
			added: Math.max(0, newLines.length - unchanged),
			removed: Math.max(0, oldLines.length - unchanged),
		};
	});

	function formatSize(bytes: number): string {
		if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
	}

	function buildDefaultMessage(): string {
		const assetCount = stagedAssets.length;
		if (tab && tabDirty) {
			const { frontmatter } = parseFrontmatter(tab.content);
			const titleSuffix = frontmatter.title ? ` (${frontmatter.title})` : "";
			const base = tab.isNew ? `新增 ${tab.name}${titleSuffix}` : `更新 ${tab.name}${titleSuffix}`;
			return assetCount > 0 ? `${base}，附带 ${assetCount} 个资源` : base;
		}
		if (assetCount === 1) {
			const a = stagedAssets[0];
			return a.action === "delete" ? `删除资源 ${a.relPath}` : `上传资源 ${a.relPath}`;
		}
		return `更新 ${assetCount} 个静态资源`;
	}

	$effect(() => {
		if (open) {
			commitMessage = buildDefaultMessage();
		}
	});

	function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		if (!committing && totalChanges > 0) {
			oncommit(commitMessage.trim() || buildDefaultMessage());
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === "Escape" && !committing) onclose();
	}
</script>

{#if open && totalChanges > 0}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
		role="dialog"
		aria-modal="true"
		aria-label="合并提交更改到 GitHub"
		tabindex="-1"
		onkeydown={handleKeydown}
		onclick={(e) => {
			if (e.target === e.currentTarget && !committing) onclose();
		}}
	>
		<div
			class="w-full max-w-lg rounded-lg border shadow-2xl"
			style="background: var(--vsc-sidebar); border-color: var(--vsc-border); color: var(--vsc-text);"
		>
			<div
				class="flex items-center justify-between border-b px-4 py-3"
				style="border-color: var(--vsc-border);"
			>
				<div class="flex items-center gap-2">
					<span
						class="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase"
						style={hasPostChange && tab?.isNew
							? "background: rgba(78, 201, 176, 0.2); color: var(--vsc-success);"
							: "background: var(--vsc-accent-soft); color: var(--vsc-accent);"}
					>
						{totalChanges} 个文件
					</span>
					<h2 class="text-sm font-semibold" style="color: var(--vsc-text-strong);">
						合并提交更改
					</h2>
				</div>
				<button
					type="button"
					disabled={committing}
					class="rounded px-1.5 py-0.5 text-xs disabled:opacity-40"
					style="color: var(--vsc-muted);"
					onclick={onclose}
				>
					✕
				</button>
			</div>

			<form class="space-y-4 p-4" onsubmit={handleSubmit}>
				<div
					class="space-y-2 rounded border p-3 text-xs"
					style="background: var(--vsc-bg); border-color: var(--vsc-border);"
				>
					<div class="flex items-center justify-between">
						<span style="color: var(--vsc-muted);">目标仓库</span>
						<span class="font-mono" style="color: var(--vsc-text-strong);">
							{repoFullName} ({branch})
						</span>
					</div>

					{#if hasPostChange && tab}
						<div
							class="flex items-center justify-between gap-2 border-t pt-2"
							style="border-color: var(--vsc-border-subtle);"
						>
							<div class="flex min-w-0 items-center gap-1.5">
								<span
									class="shrink-0 font-mono text-[10px] font-bold"
									style={tab.isNew ? "color: var(--vsc-success);" : "color: var(--vsc-accent);"}
								>
									{tab.isNew ? "A" : "M"}
								</span>
								<span class="truncate font-mono" style="color: var(--vsc-text-strong);" title={tab.path}>
									{tab.path}
								</span>
							</div>
							<span class="shrink-0 font-mono text-[11px]">
								<span style="color: var(--vsc-success);">+{lineDiff.added}</span>
								/
								<span style="color: var(--vsc-danger);">-{lineDiff.removed}</span>
							</span>
						</div>
						{#if tab.encryptionEnabled}
							<div
								class="rounded px-2 py-1 text-[11px]"
								style="background: var(--vsc-accent-soft); color: var(--vsc-accent);"
							>
								将使用 Argon2id + AES-256-GCM 加密后提交（Public 仓库仅存密文，正文与简介不会以明文推送）
							</div>
						{/if}
					{/if}

					{#if stagedAssets.length > 0}
						<div
							class="space-y-1.5 border-t pt-2"
							style="border-color: var(--vsc-border-subtle);"
						>
							<div class="text-[11px]" style="color: var(--vsc-muted);">
								随本次提交一并推送的静态资源 ({stagedAssets.length})
							</div>
							<div class="vsc-scroll max-h-40 space-y-1 overflow-y-auto pr-1">
								{#each stagedAssets as asset (asset.path)}
									<div class="flex items-center justify-between gap-2 text-[11px]">
										<div class="flex min-w-0 items-center gap-1.5">
											<span
												class="shrink-0 font-mono font-bold"
												style={asset.action === "delete"
													? "color: var(--vsc-danger);"
													: "color: var(--vsc-success);"}
											>
												{asset.action === "delete" ? "D" : "A"}
											</span>
											<span
												class="truncate font-mono {asset.action === 'delete' ? 'line-through opacity-75' : ''}"
												style="color: var(--vsc-text-strong);"
												title={asset.path}
											>
												{asset.path}
											</span>
										</div>
										<div class="flex shrink-0 items-center gap-2">
											{#if asset.action === "upsert"}
												<span style="color: var(--vsc-muted);">{formatSize(asset.size)}</span>
											{/if}
											{#if onunstageasset}
												<button
													type="button"
													disabled={committing}
													class="text-[10.5px] opacity-75 hover:opacity-100 disabled:opacity-40"
													style="color: var(--vsc-muted);"
													title="从本次提交中移除"
													onclick={() => onunstageasset?.(asset.path)}
												>
													移除
												</button>
											{/if}
										</div>
									</div>
								{/each}
							</div>
						</div>
					{/if}
				</div>

				<div>
					<label
						for="commit-msg-input"
						class="mb-1.5 block text-xs font-medium"
						style="color: var(--vsc-text-strong);"
					>
						提交说明
					</label>
					<input
						id="commit-msg-input"
						type="text"
						bind:value={commitMessage}
						disabled={committing}
						class="w-full rounded border px-3 py-2 text-xs outline-none"
						style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						placeholder="upd"
					/>
				</div>

				<div class="flex items-center justify-end gap-2 pt-1">
					<button
						type="button"
						disabled={committing}
						class="rounded border px-3 py-1.5 text-xs disabled:opacity-40"
						style="border-color: var(--vsc-border); color: var(--vsc-text);"
						onclick={onclose}
					>
						取消
					</button>
					<button
						type="submit"
						disabled={committing || totalChanges === 0}
						class="flex items-center gap-1.5 rounded px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
						style="background: var(--vsc-accent-strong);"
					>
						{#if committing}
							<span class="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent"></span>
							<span>提交中...</span>
						{:else}
							<span>{totalChanges > 1 ? `合并提交到 ${branch}` : `提交到 ${branch}`}</span>
						{/if}
					</button>
				</div>
			</form>
		</div>
	</div>
{/if}
