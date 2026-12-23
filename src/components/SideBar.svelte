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
	export let recentPosts: Awaited<ReturnType<typeof getRecentPosts>>;
	export let headings: HeadingItem[] = [];
	let klass: string = "";
	export { klass as class };

	$: tocHeadings = headings.filter((h) => h.depth >= 2 && h.depth <= 4);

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

		if (tocHeadings.length === 0 || typeof IntersectionObserver === "undefined") {
			return;
		}

		const targets = tocHeadings
			.map((h) => document.getElementById(h.slug))
			.filter((el): el is HTMLElement => el !== null);
		if (targets.length === 0) return;

		activeSlug = targets[0].id;
		const observer = new IntersectionObserver(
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
		return () => observer.disconnect();
	});
</script>

<aside class="{klass} space-y-6" itemscope itemtype="https://schema.org/WPSidebar">
	{#if tocHeadings.length > 0}
		<nav aria-label="文章目录" class="hidden md:block">
			<p class="mb-2 text-lg font-bold text-gray-800">目录</p>
			<ul class="max-h-[52vh] space-y-1 overflow-y-auto pr-1 text-sm">
				{#each tocHeadings as h (h.slug)}
					<li style="padding-left: {(h.depth - 2) * 0.75}rem;">
						<a
							href={`#${h.slug}`}
							class="block truncate border-l-2 py-1 pl-2 link-invert-block {activeSlug ===
							h.slug
								? 'border-impink font-semibold text-[#a35b63]'
								: 'border-transparent text-gray-600'}"
							title={h.text}
						>
							{h.text}
						</a>
					</li>
				{/each}
			</ul>
		</nav>
	{/if}

	<div>
		<p class="mb-2 text-lg font-bold text-gray-800">一言</p>
		<p id="hitokoto" class="text-sm text-gray-600">
			{hitokoto}
		</p>
	</div>

	<div>
		<h5 class="mb-2 text-lg font-bold text-gray-800">近期文章</h5>
		<ul class="space-y-1 text-sm">
			{#each recentPosts as post}
				<li>
					<a class="text-link link-invert" href={post.url}>
						{post.title}
					</a>
				</li>
			{/each}
		</ul>
	</div>
</aside>
