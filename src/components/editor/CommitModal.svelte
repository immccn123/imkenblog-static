<script lang="ts">
	import { parseFrontmatter } from "./preview";
	import type { OpenTab } from "./types";

	interface Props {
		open: boolean;
		tab: OpenTab | null;
		branch: string;
		repoFullName: string;
		committing: boolean;
		onclose: () => void;
		oncommit: (message: string) => void;
	}

	let {
		open,
		tab,
		branch,
		repoFullName,
		committing,
		onclose,
		oncommit,
	}: Props = $props();

	let commitMessage = $state("");

	const lineDiff = $derived.by(() => {
		if (!tab) return { added: 0, removed: 0 };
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

	$effect(() => {
		if (open && tab) {
			const { frontmatter } = parseFrontmatter(tab.content);
			const titleSuffix = frontmatter.title ? ` (${frontmatter.title})` : "";
			commitMessage = tab.isNew
				? `post: create ${tab.name}${titleSuffix}`
				: `post: update ${tab.name}${titleSuffix}`;
		}
	});

	function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		if (!committing && tab) {
			oncommit(commitMessage.trim() || `post: update ${tab.name}`);
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === "Escape" && !committing) onclose();
	}
</script>

{#if open && tab}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
		role="dialog"
		aria-modal="true"
		aria-label="提交更改到 GitHub"
		tabindex="-1"
		onkeydown={handleKeydown}
		onclick={(e) => {
			if (e.target === e.currentTarget && !committing) onclose();
		}}
	>
		<div
			class="w-full max-w-md rounded-lg border shadow-2xl"
			style="background: var(--vsc-sidebar); border-color: var(--vsc-border); color: var(--vsc-text);"
		>
			<div
				class="flex items-center justify-between border-b px-4 py-3"
				style="border-color: var(--vsc-border);"
			>
				<div class="flex items-center gap-2">
					<span
						class="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase"
						style={tab.isNew
							? "background: rgba(78, 201, 176, 0.2); color: var(--vsc-success);"
							: "background: var(--vsc-accent-soft); color: var(--vsc-accent);"}
					>
						{tab.isNew ? "CREATE" : "UPDATE"}
					</span>
					<h2 class="text-sm font-semibold" style="color: var(--vsc-text-strong);">
						提交并推送到 GitHub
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
					class="space-y-1.5 rounded border p-3 text-xs"
					style="background: var(--vsc-bg); border-color: var(--vsc-border);"
				>
					<div class="flex items-center justify-between">
						<span style="color: var(--vsc-muted);">目标路径</span>
						<span class="font-mono" style="color: var(--vsc-text-strong);">{tab.path}</span>
					</div>
					<div class="flex items-center justify-between">
						<span style="color: var(--vsc-muted);">目标仓库</span>
						<span class="font-mono">{repoFullName} ({branch})</span>
					</div>
					<div class="flex items-center justify-between">
						<span style="color: var(--vsc-muted);">变更统计</span>
						<span class="font-mono">
							<span style="color: var(--vsc-success);">+{lineDiff.added}</span>
							/
							<span style="color: var(--vsc-danger);">-{lineDiff.removed}</span>
							行
						</span>
					</div>
				</div>

				<div>
					<label
						for="commit-msg-input"
						class="mb-1.5 block text-xs font-medium"
						style="color: var(--vsc-text-strong);"
					>
						Commit Message
					</label>
					<input
						id="commit-msg-input"
						type="text"
						bind:value={commitMessage}
						disabled={committing}
						class="w-full rounded border px-3 py-2 text-xs outline-none"
						style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						placeholder="post: update ..."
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
						disabled={committing}
						class="flex items-center gap-1.5 rounded px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
						style="background: var(--vsc-accent-strong);"
					>
						{#if committing}
							<span class="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent"></span>
							<span>正在推送...</span>
						{:else}
							<span>提交到 {branch}</span>
						{/if}
					</button>
				</div>
			</form>
		</div>
	</div>
{/if}
