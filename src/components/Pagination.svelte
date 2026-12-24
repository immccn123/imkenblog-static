<script lang="ts">
	import PostLink from "./PostLink.svelte";
	import MdiChevronLeft from "~icons/mdi/chevron-left";
	import MdiChevronRight from "~icons/mdi/chevron-right";
	import MdiChevronDoubleLeft from "~icons/mdi/chevron-double-left";
	import MdiChevronDoubleRight from "~icons/mdi/chevron-double-right";

	export let posts;
	export let page = 1;
	export let totalPages = 1;
	export let hidePaginator: boolean = false;

	const getDisplayedPages = () => {
		let start = Math.max(1, page - 1);
		let end = Math.min(totalPages, page + 2);

		if (end - start < 3) {
			if (start === 1) {
				end = Math.min(4, totalPages);
			} else if (end === totalPages) {
				start = Math.max(1, totalPages - 3);
			}
		}

		return Array.from({ length: end - start + 1 }, (_, i) => start + i);
	};
</script>

<div id="post-list">
	{#each posts as post}
		<PostLink
			href="/archives/{post.id}"
			{...post.data}
			html={post.rendered.html}
		/>
	{/each}
</div>

{#if !hidePaginator}
	<nav class="paginator font-sans" aria-label="分页导航">
		<div class="flex justify-end space-x-2 mt-4">
			{#if page > 1}
				<a
					class="inline-flex items-center justify-center bg-black text-white dark:bg-[#e6e2de] dark:text-[#141313] w-6 h-6 rounded-full"
					href="/"
					aria-label="首页"
				>
					<MdiChevronDoubleLeft />
				</a>

				<a
					class="inline-flex items-center justify-center bg-black text-white dark:bg-[#e6e2de] dark:text-[#141313] w-6 h-6 rounded-full"
					href={page === 2 ? "/" : `/page/${page - 1}`}
					aria-label="上一页"
				>
					<MdiChevronLeft />
				</a>
			{/if}

			{#each getDisplayedPages() as p}
				<a
					class="inline-flex items-center justify-center rounded-full w-6 h-6 {page !== p
						? 'text-white bg-black dark:text-[#141313] dark:bg-[#e6e2de]'
						: 'text-black dark:text-[#e6e2de]'}"
					href={p === 1 ? "/" : `/page/${p}`}
					aria-current={page === p ? "page" : undefined}
				>
					{p}
				</a>
			{/each}

			{#if page < totalPages}
				<a
					class="inline-flex items-center justify-center bg-black text-white dark:bg-[#e6e2de] dark:text-[#141313] w-6 h-6 rounded-full"
					href={`/page/${page + 1}`}
					aria-label="下一页"
				>
					<MdiChevronRight />
				</a>

				<a
					class="inline-flex items-center justify-center bg-black text-white dark:bg-[#e6e2de] dark:text-[#141313] w-6 h-6 rounded-full"
					href={`/page/${totalPages}`}
					aria-label="末页"
				>
					<MdiChevronDoubleRight />
				</a>
			{/if}
		</div>
	</nav>
{:else}
	<span class="font-sans">没有更多内容了哦</span>
{/if}
