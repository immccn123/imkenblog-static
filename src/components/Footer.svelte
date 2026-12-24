<script lang="ts">
	import MdiArrowUp from "~icons/mdi/arrow-up";
</script>

<footer class="mt-5 w-full py-5 text-base text-content">
	<div>
		<a
			class="block h-8 w-8 rounded-full bg-black text-white dark:bg-[#e6e2de] dark:text-[#141313]"
			href="#header"
			aria-label="回到顶部"
			on:click|preventDefault={() =>
				window.scrollTo({ top: 0, behavior: "instant" })}
		>
			<MdiArrowUp class="h-full w-full" />
		</a>
	</div>

	<div class="mt-5 p-5">
		<div class="one">
			<a
				class="text-link"
				href="https://icp.gov.moe/?keyword=20221474"
				target="_blank"
				rel="noreferrer noopener"
			>
				萌 ICP 备 20221474 号
			</a>
			|
			<a
				class="text-link"
				href="https://www.travellings.cn/go.html"
				target="_blank"
				rel="noreferrer noopener">开往</a
			>
			|
			<a
				class="text-[#e77c8e] link-invert"
				href="https://travel.moe/go.html?travel=on"
				title="异次元之旅-跃迁-我们一起去萌站成员的星球旅行吧！"
				target="_blank"
				rel="noreferrer noopener"
			>
				<img
					style="width:24px;height:24px"
					height="64"
					width="64"
					decoding="async"
					class="inline"
					alt=""
					src="https://travel.moe/images/icon/icon64pink.png"
				/>
				异次元之旅
			</a> <br />
			友情链接（排名不分先后）：
			<div id="friend-link" style="max-width: 450px">
				{#await import(/* @vite-ignore */ `https://data.imken.moe/links.js`)}
					正在加载……
				{:then links}
					{@html links.default
						.map(
							(e: any) =>
								`<span style="display: inline-block"><a class="text-link" href="${e.url}" target="_blank" rel="noreferrer noopener">${e.name}</a> |</span>`,
						)
						.join(" ") +
						`<br><a class="text-link" href="https://shared.imken.moe/links/exchange" target="_blank" rel="noreferrer noopener">添加你的站点！</a>`}
				{:catch}
					暂无法加载友链
				{/await}
			</div>
		</div>

		<div class="two">
			<br />All posts on this site are licensed under
			<a
				class="text-link"
				href="https://creativecommons.org/licenses/by-nc-sa/4.0/deed"
				target="_blank"
				rel="noreferrer noopener"
			>
				CC-BY-NC-SA 4.0
			</a>.
			<br />Copyright (C) 2020 - 2026 Imken Luo
		</div>
	</div>
</footer>
