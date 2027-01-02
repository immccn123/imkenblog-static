<script lang="ts">
	import MdiTag from "~icons/mdi/tag";
	import MdiCollection from "~icons/mdi/collection";
	import MdiLockOutline from "~icons/mdi/lock-outline";
	import FormattedDate from "./FormattedDate.svelte";
	import { generateDescriptionFromHtml } from "../utils/description";

	export let description: string | undefined = undefined,
		title: string,
		href: string,
		date: Date,
		tags: string[] = [],
		header: string | undefined = undefined,
		categories: string[] = [],
		encrypted: boolean = false,
		html: string = "";
</script>

<article class="post-link mb-6 border-b border-neutral-100 pb-6 pt-1 dark:border-neutral-800/80">
	{#if header && !encrypted}
		<a {href} class="mb-3 block">
			<img
				class="w-full"
				src={header}
				alt={`Header image of ${title}`}
				loading="lazy"
				decoding="async"
			/>
		</a>
	{/if}
	<div>
		<div class="text-sm text-[#888] dark:text-[#8f8983]">
			<FormattedDate {date} />
		</div>
		<h2 class="mt-1 text-2xl font-bold leading-snug text-link sm:text-3xl">
			<a class="link-invert" {href}>
				{title}
			</a>
		</h2>
		<div class="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-neutral-600 dark:text-neutral-400">
			<div class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
				<MdiTag class="shrink-0" />
				{#if tags.length !== 0}
					{#each tags as tag, i}
						<a class="text-neutral-700 dark:text-neutral-300 link-invert-ink" href="/tags/{tag}">{tag}</a>
						{#if i !== tags.length - 1}
							<span class="text-neutral-300 dark:text-neutral-700" aria-hidden="true">/</span>
						{/if}
					{/each}
				{:else}
					<span class="text-neutral-400 dark:text-neutral-500">无标签</span>
				{/if}
			</div>
			<div class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
				<MdiCollection class="shrink-0" />
				{#if categories.length !== 0}
					{#each categories as category, i}
						<a class="text-neutral-700 dark:text-neutral-300 link-invert-ink" href="/categories/{category}">{category}</a>
						{#if i !== categories.length - 1}
							<span class="text-neutral-300 dark:text-neutral-700" aria-hidden="true">/</span>
						{/if}
					{/each}
				{:else}
					<span class="text-neutral-400 dark:text-neutral-500">无分类</span>
				{/if}
			</div>
			{#if encrypted}
				<div class="inline-flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
					<MdiLockOutline class="shrink-0" />
					<span class="font-sans text-xs">加密</span>
				</div>
			{/if}
		</div>
		<p class="mt-3 leading-relaxed text-content text-neutral-700 dark:text-[#cbc5be]">
			{#if encrypted}
				<span class="text-[#888] dark:text-[#8f8983]">加密文章，需输入密码查看。</span>
			{:else}
				{description ?? generateDescriptionFromHtml(html)}
			{/if}
		</p>
	</div>
</article>
