<script lang="ts">
	import { onMount } from "svelte";
	import type { getRecentPosts } from "../utils/posts";

	interface HeadingItem {
		depth: number;
		slug: string;
		text: string;
	}

	let hitokoto = "获取中...";
	let activeSlug = "";
	let dynamicHeadings: HeadingItem[] | null = null;
	export let recentPosts: Awaited<ReturnType<typeof getRecentPosts>>;
	export let headings: HeadingItem[] = [];
	let klass: string = "";
	export { klass as class };

	$: effectiveHeadings = dynamicHeadings ?? headings;
	$: tocHeadings = effectiveHeadings.filter((h) => h.depth >= 2 && h.depth <= 4);

	let observer: IntersectionObserver | null = null;

	function bindHeadingObserver(list: HeadingItem[]) {
		observer?.disconnect();
		observer = null;
		if (list.length === 0 || typeof IntersectionObserver === "undefined") {
			activeSlug = "";
			return;
		}
		const targets = list
			.map((h) => document.getElementById(h.slug))
			.filter((el): el is HTMLElement => el !== null);
		if (targets.length === 0) return;

		activeSlug = targets[0].id;
		observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						activeSlug = entry.target.id;
						break;
					}
				}
			},
			{ rootMargin: "-64px 0px -70% 0px", threshold: 0 }
		);
		for (const el of targets) observer.observe(el);
	}

	onMount(() => {
		(async () => {
			try {
				const res = await fetch("https://v1.hitokoto.cn?c=d");
				const json = await res.json();
				hitokoto = json.hitokoto || "无法加载一言";
			} catch {
				hitokoto = "无法加载一言";
			}
		})();

		bindHeadingObserver(tocHeadings);

		const onUnlocked = (ev: Event) => {
			const detail = (ev as CustomEvent<{ headings?: HeadingItem[] }>).detail;
			const next = Array.isArray(detail?.headings) ? detail.headings : [];
			dynamicHeadings = next;
			requestAnimationFrame(() => {
				bindHeadingObserver(next.filter((h) => h.depth >= 2 && h.depth <= 4));
			});
		};
		const onLocked = () => {
			dynamicHeadings = [];
			bindHeadingObserver([]);
		};

		window.addEventListener("imken:post-unlocked", onUnlocked);
		window.addEventListener("imken:post-locked", onLocked);

		return () => {
			observer?.disconnect();
			window.removeEventListener("imken:post-unlocked", onUnlocked);
			window.removeEventListener("imken:post-locked", onLocked);
		};
	});
</script>

<aside class="{klass} space-y-6" itemscope itemtype="https://schema.org/WPSidebar">
	{#if tocHeadings.length > 0}
		<nav aria-label="文章目录" class="hidden md:block">
			<p class="mb-2 text-lg font-bold text-gray-800 dark:text-neutral-200">目录</p>
			<ul class="max-h-[52vh] space-y-1 overflow-y-auto pr-1 text-sm">
				{#each tocHeadings as h (h.slug)}
					<li style="padding-left: {(h.depth - 2) * 0.75}rem;">
						<a
							href={`#${h.slug}`}
							class="flex items-center gap-2 py-1 pl-1 link-invert-block {activeSlug ===
							h.slug
								? 'font-semibold text-[#a35b63] dark:text-[#e2a3ad]'
								: 'text-gray-600 dark:text-neutral-400'}"
							title={h.text}
						>
							<span
								aria-hidden="true"
								class="toc-dot h-1.5 w-1.5 shrink-0 border {activeSlug === h.slug
									? 'is-active border-impink bg-impink'
									: 'border-neutral-400 bg-transparent dark:border-neutral-600'}"
							></span>
							<span class="truncate">{h.text}</span>
						</a>
					</li>
				{/each}
			</ul>
		</nav>
	{/if}

	<div>
		<p class="mb-2 text-lg font-bold text-gray-800 dark:text-neutral-200">一言</p>
		<p id="hitokoto" class="text-sm text-gray-600 dark:text-neutral-400">
			{hitokoto}
		</p>
	</div>

	<div>
		<h5 class="mb-2 text-lg font-bold text-gray-800 dark:text-neutral-200">近期文章</h5>
		<ul class="space-y-1.5 text-sm">
			{#each recentPosts as post}
				<li class="flex items-start gap-2">
					<span
						aria-hidden="true"
						class="mt-[7px] h-1.5 w-1.5 shrink-0 border border-neutral-300 dark:border-neutral-700"
					></span>
					<a class="text-link link-invert" href={post.url}>
						{post.title}
					</a>
				</li>
			{/each}
		</ul>
	</div>
</aside>

<style>
	a.link-invert-block:is(:focus, :active) .toc-dot {
		border-color: #ffffff;
	}

	a.link-invert-block:is(:focus, :active) .toc-dot.is-active {
		background-color: #ffffff;
	}

	@media (prefers-color-scheme: dark) {
		a.link-invert-block:is(:focus, :active) .toc-dot {
			border-color: #141313;
		}

		a.link-invert-block:is(:focus, :active) .toc-dot.is-active {
			background-color: #141313;
		}
	}
</style>
