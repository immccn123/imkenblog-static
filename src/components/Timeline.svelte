<script lang="ts">
	import type { getTimeline } from "../utils/posts";

	export let timeline: Awaited<ReturnType<typeof getTimeline>>;

	function formatDay(date: Date): string {
		return `${String(date.getDate()).padStart(2, "0")} 日`;
	}

	function formatFullDate(date: Date): string {
		const y = date.getFullYear();
		const m = String(date.getMonth() + 1).padStart(2, "0");
		const d = String(date.getDate()).padStart(2, "0");
		const hh = String(date.getHours()).padStart(2, "0");
		const mm = String(date.getMinutes()).padStart(2, "0");
		return `${y}-${m}-${d} ${hh}:${mm}`;
	}

	function yearPostCount(months: (typeof timeline)[number]["months"]): number {
		return months.reduce((sum, item) => sum + item.posts.length, 0);
	}
</script>

<ol class="ml-2 max-w-[1024px] space-y-9 border-s border-neutral-200">
	{#each timeline as { year, months }}
		<li>
			<div class="relative flex items-baseline gap-2.5 pl-6">
				<span
					aria-hidden="true"
					class="absolute -start-[7.5px] top-[9px] h-3.5 w-3.5 rounded-full bg-impink ring-4 ring-white"
				></span>
				<h2 class="text-2xl font-bold leading-8 text-neutral-800">{year} 年</h2>
				<span class="text-sm text-[#888]">{yearPostCount(months)} 篇</span>
			</div>

			<ol class="mt-3 space-y-5">
				{#each months as { month, posts }}
					<li>
						<div class="relative pl-6">
							<span
								aria-hidden="true"
								class="absolute -start-[5.5px] top-[7px] h-2.5 w-2.5 rounded-full border-2 border-impink bg-white ring-2 ring-white"
							></span>
							<h3 class="text-base font-semibold leading-6 text-neutral-600">{month} 月</h3>
						</div>

						<ul class="mt-2 space-y-2">
							{#each posts as post}
								<li class="pl-6">
									<div class="flex items-baseline gap-3">
										<time
											datetime={post.data.date.toISOString()}
											title={formatFullDate(post.data.date)}
											class="w-10 shrink-0 text-sm tabular-nums text-[#888]"
										>
											{formatDay(post.data.date)}
										</time>
										<div class="min-w-0">
											<a
												class="text-base font-medium leading-relaxed text-link link-invert sm:text-lg"
												href={`/archives/${post.id}`}
											>
												{post.data.title}
											</a>
										</div>
									</div>
								</li>
							{/each}
						</ul>
					</li>
				{/each}
			</ol>
		</li>
	{/each}
</ol>
