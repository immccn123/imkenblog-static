<script lang="ts">
	import { onDestroy } from "svelte";
	import type { RepoAssetItem, StaticAssetScope } from "./types";

	interface Props {
		assets: RepoAssetItem[];
		loading: boolean;
		uploading: boolean;
		error: string | null;
		hasActivePost: boolean;
		canWrite: boolean;
		localAssetMap: ReadonlyMap<string, string>;
		onrefresh: () => void;
		onupload: (files: File[], options: { scope: StaticAssetScope; convertWebp: boolean }) => void;
		oninsert: (asset: RepoAssetItem) => void;
		onsetheader: (asset: RepoAssetItem) => void;
		oncopy: (asset: RepoAssetItem) => void;
		ondelete: (asset: RepoAssetItem) => void;
		onopensettings: () => void;
	}

	let {
		assets,
		loading,
		uploading,
		error,
		hasActivePost,
		canWrite,
		localAssetMap,
		onrefresh,
		onupload,
		oninsert,
		onsetheader,
		oncopy,
		ondelete,
		onopensettings,
	}: Props = $props();

	let scopeFilter = $state<"all" | StaticAssetScope>("all");
	let searchQuery = $state("");
	let convertWebp = $state(true);
	let isDraggingFiles = $state(false);
	let dragDepth = 0;
	let brokenThumbs = $state<Record<string, boolean>>({});
	let copiedPath = $state<string | null>(null);
	let copiedTimer: ReturnType<typeof setTimeout> | null = null;

	$effect(() => {
		void assets;
		brokenThumbs = {};
	});

	let uploadInputEl: HTMLInputElement | null = $state(null);

	const uploadTargetScope = $derived<StaticAssetScope>(
		scopeFilter === "public" ? "public" : "assets",
	);

	const filteredAssets = $derived.by(() => {
		const q = searchQuery.trim().toLowerCase();
		return assets.filter((item) => {
			if (scopeFilter !== "all" && item.scope !== scopeFilter) return false;
			if (!q) return true;
			return (
				item.name.toLowerCase().includes(q) ||
				item.relPath.toLowerCase().includes(q) ||
				item.path.toLowerCase().includes(q)
			);
		});
	});

	function formatSize(bytes: number): string {
		if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
	}

	function getFileExtBadge(name: string): string {
		const match = name.match(/\.([a-zA-Z0-9]{1,6})$/);
		if (match) return match[1].toUpperCase();
		if (name.startsWith("_")) return name.slice(1, 5).toUpperCase();
		return "FILE";
	}

	function getPreviewSrc(asset: RepoAssetItem): string {
		return localAssetMap.get(asset.publicUrl) || asset.publicUrl;
	}

	function handleUploadInputChange(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		if (input.files?.length) {
			onupload(Array.from(input.files), {
				scope: uploadTargetScope,
				convertWebp,
			});
			input.value = "";
		}
	}

	function handleDragEnter(e: DragEvent) {
		if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes("Files")) return;
		e.preventDefault();
		dragDepth++;
		isDraggingFiles = true;
	}

	function handleDragOver(e: DragEvent) {
		if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes("Files")) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = "copy";
	}

	function handleDragLeave(e: DragEvent) {
		if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes("Files")) return;
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) {
			isDraggingFiles = false;
		}
	}

	function handleDrop(e: DragEvent) {
		dragDepth = 0;
		isDraggingFiles = false;
		if (!e.dataTransfer?.files?.length) return;
		e.preventDefault();
		onupload(Array.from(e.dataTransfer.files), {
			scope: uploadTargetScope,
			convertWebp,
		});
	}

	function handleCopyClick(asset: RepoAssetItem) {
		oncopy(asset);
		copiedPath = asset.path;
		if (copiedTimer) clearTimeout(copiedTimer);
		copiedTimer = setTimeout(() => {
			copiedPath = null;
		}, 1500);
	}

	onDestroy(() => {
		if (copiedTimer) clearTimeout(copiedTimer);
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="relative flex h-full w-full flex-col overflow-hidden"
	ondragenter={handleDragEnter}
	ondragover={handleDragOver}
	ondragleave={handleDragLeave}
	ondrop={handleDrop}
>
	<input
		bind:this={uploadInputEl}
		type="file"
		multiple
		class="hidden"
		onchange={handleUploadInputChange}
	/>

	<!-- Panel Header -->
	<div
		class="flex h-9 shrink-0 items-center justify-between border-b px-3"
		style="border-color: var(--vsc-border-subtle);"
	>
		<span
			class="text-[11px] font-semibold uppercase tracking-wider"
			style="color: var(--vsc-muted);"
		>
			静态资产 ({filteredAssets.length})
		</span>
		<div class="flex items-center gap-1">
			<button
				type="button"
				disabled={uploading}
				class="rounded px-1.5 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-80 disabled:opacity-40"
				style="color: var(--vsc-accent);"
				title={`上传文件到 ${uploadTargetScope}/`}
				onclick={() => uploadInputEl?.click()}
			>
				{uploading ? "上传中..." : "↑ 上传"}
			</button>
			<button
				type="button"
				class="rounded p-1 text-xs hover:opacity-80"
				style="color: var(--vsc-muted);"
				title="刷新资产列表"
				onclick={() => {
					brokenThumbs = {};
					onrefresh();
				}}
			>
				<span class={loading ? "inline-block animate-spin" : "inline-block"}>↻</span>
			</button>
		</div>
	</div>

	<!-- Scope Filter Tabs + Search + Upload Options -->
	<div class="space-y-2 border-b p-2" style="border-color: var(--vsc-border-subtle);">
		<!-- Scope Tabs -->
		<div
			class="flex items-center gap-0.5 rounded border p-0.5"
			style="background: var(--vsc-bg); border-color: var(--vsc-border);"
		>
			{#each [
				{ id: "all", label: "全部" },
				{ id: "assets", label: "R2 媒体 (assets)" },
				{ id: "public", label: "站点文件 (public)" },
			] as const as tab}
				<button
					type="button"
					class="flex-1 truncate rounded px-1.5 py-1 text-[10.5px] transition-colors"
					style={scopeFilter === tab.id
						? "background: var(--vsc-accent-soft); color: var(--vsc-accent); font-weight: 600;"
						: "color: var(--vsc-muted);"}
					onclick={() => (scopeFilter = tab.id)}
				>
					{tab.label}
				</button>
			{/each}
		</div>

		<!-- Search Input -->
		<div class="relative">
			<input
				type="text"
				bind:value={searchQuery}
				placeholder="搜索文件名或路径..."
				class="w-full rounded border py-1 pl-2.5 pr-6 text-xs outline-none"
				style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
			/>
			{#if searchQuery}
				<button
					type="button"
					class="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px]"
					style="color: var(--vsc-muted);"
					onclick={() => (searchQuery = "")}
				>
					✕
				</button>
			{/if}
		</div>

		<!-- Upload target + WebP toggle -->
		<div class="flex items-center justify-between gap-2 text-[11px]">
			<button
				type="button"
				disabled={uploading}
				class="flex items-center gap-1 rounded border px-2 py-0.5 transition-opacity hover:opacity-85 disabled:opacity-45"
				style="background: var(--vsc-surface); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
				onclick={() => uploadInputEl?.click()}
			>
				<span>↑</span>
				<span>上传至 <code class="font-mono">{uploadTargetScope}/</code></span>
			</button>

			<label
				class="flex cursor-pointer items-center gap-1.5 select-none"
				style="color: var(--vsc-muted);"
				title="上传 PNG / JPG / BMP 时在浏览器端压缩为 WebP"
			>
				<input type="checkbox" bind:checked={convertWebp} class="accent-[#cc9aa2]" />
				<span>转 WebP</span>
			</label>
		</div>
	</div>

	<!-- Read-Only Banner -->
	{#if !canWrite}
		<div
			class="mx-2 mt-2 rounded border p-2 text-[11px] leading-relaxed"
			style="background: var(--vsc-accent-soft); border-color: var(--vsc-accent-border);"
		>
			<div style="color: var(--vsc-text-strong);">当前为只读模式</div>
			<div class="mt-0.5" style="color: var(--vsc-muted);">
				登录后即可上传或删除静态文件。
			</div>
			<div class="mt-1.5 flex flex-wrap gap-1.5">
				<a
					href="/api/auth/login?mode=editor&next=/editor"
					class="rounded px-2 py-0.5 text-[11px] font-medium text-white no-underline"
					style="background: var(--vsc-accent-strong);"
				>
					GitHub 登录
				</a>
				<button
					type="button"
					class="rounded border px-2 py-0.5 text-[11px]"
					style="border-color: var(--vsc-border); color: var(--vsc-text-strong);"
					onclick={onopensettings}
				>
					填 PAT
				</button>
			</div>
		</div>
	{/if}

	<!-- Asset List -->
	<div class="vsc-scroll flex-1 overflow-y-auto p-2">
		{#if loading && assets.length === 0}
			<div class="px-3 py-8 text-center text-xs" style="color: var(--vsc-muted);">
				正在加载静态资产...
			</div>
		{:else if error && assets.length === 0}
			<div class="space-y-2 px-2 py-4 text-xs">
				<p style="color: var(--vsc-danger);">{error}</p>
				<button
					type="button"
					class="rounded border px-2.5 py-1 text-[11px]"
					style="border-color: var(--vsc-border); color: var(--vsc-text-strong);"
					onclick={onrefresh}
				>
					重试加载
				</button>
			</div>
		{:else if filteredAssets.length === 0}
			<div class="px-3 py-8 text-center text-xs leading-relaxed" style="color: var(--vsc-muted);">
				<div>{searchQuery ? "没有匹配的文件" : "暂无静态文件"}</div>
				<div class="mt-1 text-[11px] opacity-80">可拖入文件到此面板上传</div>
			</div>
		{:else}
			<div class="space-y-1.5">
				{#each filteredAssets as asset (asset.path)}
					{@const thumbSrc = getPreviewSrc(asset)}
					{@const showThumb = asset.isImage && !brokenThumbs[thumbSrc]}
					<div
						class="group rounded-md border p-2 transition-colors"
						style="background: var(--vsc-surface); border-color: var(--vsc-border-subtle);"
					>
						<div class="flex items-start gap-2.5">
							<!-- Thumbnail or File Badge -->
							<div
								class="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded border"
								style="background: var(--vsc-bg); border-color: var(--vsc-border);"
							>
								{#if showThumb}
									<img
										src={thumbSrc}
										alt={asset.name}
										loading="lazy"
										class="h-full w-full object-cover"
										onerror={() => {
											brokenThumbs = { ...brokenThumbs, [thumbSrc]: true };
										}}
									/>
								{:else}
									<span
										class="px-1 text-center font-mono text-[10px] font-semibold"
										style="color: var(--vsc-accent);"
									>
										{getFileExtBadge(asset.name)}
									</span>
								{/if}
							</div>

							<!-- Metadata & Actions -->
							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-1.5">
									<span
										class="truncate font-mono text-[11.5px] font-medium"
										style="color: var(--vsc-text-strong);"
										title={asset.relPath}
									>
										{asset.relPath}
									</span>
									{#if scopeFilter === "all"}
										<span
											class="shrink-0 rounded px-1 py-0.5 text-[9px] font-semibold uppercase leading-none"
											style={asset.scope === "assets"
												? "background: var(--vsc-accent-soft); color: var(--vsc-accent);"
												: "background: var(--vsc-bg); color: var(--vsc-muted); border: 1px solid var(--vsc-border);"}
										>
											{asset.scope === "assets" ? "R2" : "public"}
										</span>
									{/if}
								</div>

								<div
									class="mt-0.5 flex items-center gap-2 text-[10.5px]"
									style="color: var(--vsc-muted);"
								>
									<span>{formatSize(asset.size)}</span>
								</div>

								<!-- Quick Actions -->
								<div class="mt-1.5 flex flex-wrap items-center gap-1">
									{#if hasActivePost}
										<button
											type="button"
											class="rounded border px-1.5 py-0.5 text-[10.5px] transition-opacity hover:opacity-85"
											style="background: var(--vsc-accent-soft); border-color: var(--vsc-accent-border); color: var(--vsc-accent);"
											title="插入到光标位置"
											onclick={() => oninsert(asset)}
										>
											插入
										</button>
									{/if}

									{#if hasActivePost && asset.isImage}
										<button
											type="button"
											class="rounded border px-1.5 py-0.5 text-[10.5px] transition-opacity hover:opacity-85"
											style="background: var(--vsc-bg); border-color: var(--vsc-border); color: var(--vsc-text);"
											title="设为当前文章头图"
											onclick={() => onsetheader(asset)}
										>
											设为头图
										</button>
									{/if}

									<button
										type="button"
										class="rounded border px-1.5 py-0.5 text-[10.5px] transition-opacity hover:opacity-85"
										style="background: var(--vsc-bg); border-color: var(--vsc-border); color: var(--vsc-text);"
										title={asset.publicUrl}
										onclick={() => handleCopyClick(asset)}
									>
										{copiedPath === asset.path ? "已复制" : "复制链接"}
									</button>

									<button
										type="button"
										class="ml-auto rounded px-1.5 py-0.5 text-[10.5px] opacity-75 transition-opacity hover:opacity-100"
										style="color: var(--vsc-danger);"
										title={`删除 ${asset.path}`}
										onclick={() => ondelete(asset)}
									>
										删除
									</button>
								</div>
							</div>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</div>

	<!-- Drag-and-drop overlay -->
	{#if isDraggingFiles}
		<div
			class="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center rounded-lg border-2 border-dashed backdrop-blur-[2px]"
			style="border-color: var(--vsc-accent); background: var(--vsc-accent-soft); color: var(--vsc-text-strong);"
		>
			<div class="text-xs font-semibold">松开上传至 {uploadTargetScope}/</div>
		</div>
	{/if}
</div>
