<script lang="ts">
	import { renderMarkdownPreview, resolvePreviewUrl } from "./preview";
	import { countContentStats } from "./storage";

	interface Props {
		source: string;
		localAssetMap: ReadonlyMap<string, string>;
		fileName?: string;
		syncEnabled?: boolean;
		onpreviewscroll?: (line: number) => void;
	}

	let {
		source,
		localAssetMap,
		fileName = "",
		syncEnabled = true,
		onpreviewscroll,
	}: Props = $props();

	let scrollEl: HTMLDivElement | null = null;
	let debouncedSource = $state("");
	let suppressScrollUntil = 0;
	let rafId: number | null = null;

	$effect(() => {
		const current = source;
		const timer = setTimeout(() => {
			debouncedSource = current;
		}, 180);
		return () => clearTimeout(timer);
	});

	const rendered = $derived(renderMarkdownPreview(debouncedSource, localAssetMap));
	const stats = $derived(countContentStats(debouncedSource));
	const headerImageUrl = $derived(
		rendered.frontmatter.header
			? resolvePreviewUrl(rendered.frontmatter.header, localAssetMap)
			: "",
	);

	function getLineAnchors(): Array<{ line: number; top: number }> {
		if (!scrollEl) return [];
		const containerRect = scrollEl.getBoundingClientRect();
		const scrollTop = scrollEl.scrollTop;
		const nodes = scrollEl.querySelectorAll<HTMLElement>("[data-source-line]");
		const anchors: Array<{ line: number; top: number }> = [];
		for (const el of nodes) {
			const line = Number(el.dataset.sourceLine);
			if (!Number.isFinite(line)) continue;
			const top = el.getBoundingClientRect().top - containerRect.top + scrollTop;
			anchors.push({ line, top });
		}
		anchors.sort((a, b) => a.line - b.line);
		return anchors;
	}

	export function syncToSourceLine(targetLine: number, ratio: number): void {
		if (!syncEnabled || !scrollEl) return;
		if (rafId !== null) cancelAnimationFrame(rafId);

		rafId = requestAnimationFrame(() => {
			rafId = null;
			if (!scrollEl) return;
			const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
			let targetTop: number;

			if (targetLine <= 1.05 || ratio <= 0.002) {
				targetTop = 0;
			} else if (ratio >= 0.995) {
				targetTop = maxScroll;
			} else {
				const anchors = getLineAnchors();
				if (anchors.length === 0) {
					targetTop = ratio * maxScroll;
				} else {
					const paddingTop = 24;
					let prev: { line: number; top: number } | null = null;
					let next: { line: number; top: number } | null = null;

					for (const a of anchors) {
						if (a.line <= targetLine) {
							prev = a;
						} else {
							next = a;
							break;
						}
					}

					if (!prev && next) {
						// Still inside frontmatter before first body block
						const span = Math.max(1, next.line - 1);
						const progress = Math.min(1, Math.max(0, (targetLine - 1) / span));
						targetTop = progress * Math.max(0, next.top - paddingTop);
					} else if (prev && next) {
						const span = Math.max(1, next.line - prev.line);
						const progress = Math.min(1, Math.max(0, (targetLine - prev.line) / span));
						targetTop = prev.top + progress * (next.top - prev.top) - paddingTop;
					} else if (prev) {
						// Past the last anchored block: smoothly blend to bottom
						const remaining = Math.max(0, maxScroll - Math.max(0, prev.top - paddingTop));
						targetTop = Math.max(0, prev.top - paddingTop) + remaining * Math.min(1, ratio);
					} else {
						targetTop = ratio * maxScroll;
					}
				}
			}

			suppressScrollUntil = performance.now() + 140;
			scrollEl.scrollTop = Math.min(maxScroll, Math.max(0, targetTop));
		});
	}

	function handlePreviewScroll() {
		if (!syncEnabled || !onpreviewscroll || !scrollEl) return;
		if (performance.now() < suppressScrollUntil) return;

		const scrollTop = scrollEl.scrollTop;
		if (scrollTop <= 4) {
			onpreviewscroll(1);
			return;
		}

		const anchors = getLineAnchors();
		if (anchors.length === 0) return;

		const probeTop = scrollTop + 28;
		let prev: { line: number; top: number } | null = null;
		let next: { line: number; top: number } | null = null;

		for (const a of anchors) {
			if (a.top <= probeTop) {
				prev = a;
			} else {
				next = a;
				break;
			}
		}

		if (prev && next && next.top > prev.top) {
			const progress = Math.min(1, Math.max(0, (probeTop - prev.top) / (next.top - prev.top)));
			onpreviewscroll(prev.line + progress * (next.line - prev.line));
		} else if (prev) {
			onpreviewscroll(prev.line);
		} else if (next) {
			onpreviewscroll(1);
		}
	}
</script>

<div
	bind:this={scrollEl}
	onscroll={handlePreviewScroll}
	class="vsc-scroll h-full w-full overflow-y-auto px-6 py-6 md:px-10"
	style="background: var(--vsc-panel); color: var(--vsc-text);"
>
	<div class="mx-auto max-w-3xl">
		{#if rendered.frontmatter.hasFrontmatter}
			<header
				data-source-line="1"
				class="mb-6 rounded-lg border p-4"
				style="background: var(--vsc-surface); border-color: var(--vsc-border);"
			>
				{#if headerImageUrl}
					<div
						class="mb-4 overflow-hidden rounded-md border"
						style="border-color: var(--vsc-border-subtle);"
					>
						<img
							src={headerImageUrl}
							alt={rendered.frontmatter.title || "Header"}
							class="max-h-60 w-full object-cover"
						/>
					</div>
				{/if}

				<div class="flex flex-wrap items-center gap-2">
					{#if rendered.frontmatter.draft}
						<span
							class="rounded px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
							style="background: rgba(229, 192, 123, 0.18); color: var(--vsc-warning); border: 1px solid rgba(229, 192, 123, 0.4);"
						>
							DRAFT
						</span>
					{/if}
					{#if rendered.frontmatter.series?.name || rendered.frontmatter.series?.slug}
						<span
							class="rounded px-2 py-0.5 text-[11px] font-medium"
							style="background: var(--vsc-accent-soft); color: var(--vsc-accent); border: 1px solid var(--vsc-accent-border);"
						>
							系列: {rendered.frontmatter.series.name || rendered.frontmatter.series.slug}
							{#if rendered.frontmatter.series.order !== undefined}
								#{rendered.frontmatter.series.order}
							{/if}
						</span>
					{/if}
					{#if fileName}
						<span
							class="ml-auto font-mono text-[11px]"
							style="color: var(--vsc-muted);"
						>
							{fileName}
						</span>
					{/if}
				</div>

				<h1
					class="mt-2 text-2xl font-bold leading-snug"
					style="color: var(--vsc-text-strong); font-family: 'Source Han Serif SC VF', serif;"
				>
					{rendered.frontmatter.title || "（未设置标题）"}
				</h1>

				{#if rendered.frontmatter.description}
					<p class="mt-2 text-xs leading-relaxed" style="color: var(--vsc-muted);">
						{rendered.frontmatter.description}
					</p>
				{/if}

				<div
					class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs"
					style="color: var(--vsc-muted);"
				>
					{#if rendered.frontmatter.date}
						<span>发布于 {rendered.frontmatter.date}</span>
					{/if}
					{#if rendered.frontmatter.updatedDate}
						<span>更新于 {rendered.frontmatter.updatedDate}</span>
					{/if}
					<span>约 {stats.words} 字 · {stats.readMinutes} 分钟阅读</span>
				</div>

				{#if rendered.frontmatter.categories.length > 0 || rendered.frontmatter.tags.length > 0}
					<div class="mt-3 flex flex-wrap items-center gap-1.5">
						{#each rendered.frontmatter.categories as cat}
							<span
								class="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
								style="background: var(--vsc-accent-soft); color: var(--vsc-accent); border: 1px solid var(--vsc-accent-border);"
							>
								分类: {cat}
							</span>
						{/each}
						{#each rendered.frontmatter.tags as tag}
							<span
								class="rounded-full px-2.5 py-0.5 text-[11px]"
								style="background: var(--vsc-bg); color: var(--vsc-text); border: 1px solid var(--vsc-border);"
							>
								#{tag}
							</span>
						{/each}
					</div>
				{/if}
			</header>
		{/if}

		{#if rendered.html.trim()}
			<article class="vsc-preview-content">
				{@html rendered.html}
			</article>
		{:else}
			<div
				class="flex flex-col items-center justify-center py-20 text-center text-sm"
				style="color: var(--vsc-muted);"
			>
				<p>实时预览区域</p>
				<p class="mt-1 text-xs">在左侧输入 Markdown 或 LaTeX 公式即可实时渲染</p>
			</div>
		{/if}
	</div>
</div>
