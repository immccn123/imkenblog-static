<script lang="ts">
	import { getShanghaiDateParts } from "../utils/date";
	import type { getTimeline } from "../utils/posts";

	export let timeline: Awaited<ReturnType<typeof getTimeline>>;

	function formatDayNum(date: Date): string {
		return getShanghaiDateParts(date).dayStr;
	}

	function formatFullDate(date: Date): string {
		const { year, monthStr, dayStr, hourStr, minuteStr } =
			getShanghaiDateParts(date);
		return `${year}-${monthStr}-${dayStr} ${hourStr}:${minuteStr}`;
	}
</script>

<ol class="ml-2 max-w-[1024px] space-y-9 border-s border-neutral-200 dark:border-neutral-800">
	{#each timeline as { year, months }}
		<li class="relative">
			<div
				aria-hidden="true"
				class="pointer-events-none absolute inset-0 overflow-hidden select-none"
			>
				<span class="timeline-year-watermark font-sans font-bold">
					{year}
				</span>
			</div>

			<div class="relative z-10 pl-6">
				<span
					aria-hidden="true"
					class="absolute -start-[5.5px] top-[11px] h-2.5 w-2.5 rotate-45 bg-impink ring-4 ring-paper"
				></span>
				<h2 class="flex items-baseline leading-8">
					<span class="font-sans text-2xl font-bold tracking-tight text-neutral-800 dark:text-neutral-100 tabular-nums">{year}</span>
					<span class="ml-1 text-base font-normal text-[#888] dark:text-[#8f8983]">年</span>
				</h2>
			</div>

			<ol class="relative z-10 mt-3 space-y-5">
				{#each months as { month, posts }}
					<li>
						<div class="relative pl-6">
							<span
								aria-hidden="true"
								class="absolute -start-[4.5px] top-[8px] h-2 w-2 rotate-45 border-[1.5px] border-impink bg-paper ring-2 ring-paper"
							></span>
							<h3 class="flex items-baseline leading-6">
								<span class="font-sans text-base font-semibold text-neutral-700 dark:text-neutral-300 tabular-nums">{month}</span>
								<span class="ml-0.5 text-sm font-normal text-[#888] dark:text-[#8f8983]">月</span>
							</h3>
						</div>

						<ul class="mt-2 space-y-2">
							{#each posts as post}
								<li class="pl-6">
									<div class="flex items-baseline gap-3">
										<time
											datetime={post.data.date.toISOString()}
											title={formatFullDate(post.data.date)}
											class="w-10 shrink-0 text-sm tabular-nums"
										>
											<span class="font-sans font-medium text-[#c9717e] dark:text-[#d88491]">{formatDayNum(post.data.date)}</span><span class="ml-0.5 text-xs text-[#888] dark:text-[#8f8983]">日</span>
										</time>
										<div class="min-w-0">
											<a
												class="text-base font-medium leading-relaxed text-link link-invert sm:text-lg"
												href={`/archives/${post.id}`}
											>
												{post.data.title}
											</a>
											{#if post.data.encrypted}
												<span class="ml-1.5 font-sans text-xs text-[#888] dark:text-[#8f8983]">加密</span>
											{/if}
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

<style>
	.timeline-year-watermark {
		position: absolute;
		top: 0;
		left: -0.2em;
		writing-mode: vertical-rl;
		font-size: 6rem;
		line-height: 0.82;
		letter-spacing: -0.05em;
		color: transparent;
		-webkit-text-fill-color: transparent;
		background-image: repeating-linear-gradient(
			-45deg,
			rgba(23, 23, 23, 0.2) 0px,
			rgba(23, 23, 23, 0.2) 1.5px,
			transparent 1.5px,
			transparent 5px
		);
		-webkit-background-clip: text;
		background-clip: text;
		-webkit-mask-image: linear-gradient(
			to right,
			rgba(0, 0, 0, 1) 0%,
			rgba(0, 0, 0, 0.48) 48%,
			transparent 96%
		);
		mask-image: linear-gradient(
			to right,
			rgba(0, 0, 0, 1) 0%,
			rgba(0, 0, 0, 0.48) 48%,
			transparent 96%
		);
	}

	@media (prefers-color-scheme: dark) {
		.timeline-year-watermark {
			background-image: repeating-linear-gradient(
				-45deg,
				rgba(255, 255, 255, 0.16) 0px,
				rgba(255, 255, 255, 0.16) 1.5px,
				transparent 1.5px,
				transparent 5px
			);
		}
	}

	@media (min-width: 640px) {
		.timeline-year-watermark {
			font-size: 8rem;
		}
	}
</style>
