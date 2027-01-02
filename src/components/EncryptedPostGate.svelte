<script lang="ts">
	import { onMount, tick } from "svelte";
	import Comments from "./Comments.svelte";
	import { renderDecryptedPostHtml } from "./editor/preview";
	import { highlightCodeBlocksInContainer } from "../utils/clientShiki";
	import {
		decryptPostMarkdown,
		type EncryptedPostEnvelope,
	} from "../utils/postCrypto";

	export let postId: string;
	export let slug: string;
	export let envelope: EncryptedPostEnvelope | null;
	export let commentsApiBase: string = "/api";
	export let turnstileSiteKey: string = "";

	const SESSION_KEY_PREFIX = "imken_post_pwd_v1:";
	const LOCAL_KEY_PREFIX = "imken_post_pwd_persist_v1:";
	const EDITOR_PASSWORDS_KEY = "imken_editor_post_passwords_v1";

	let password = "";
	let showPassword = false;
	let rememberLocal = false;
	let decrypting = false;
	let autoTrying = false;
	let errorMsg = "";

	let unlocked = false;
	let renderedHtml = "";
	let contentEl: HTMLDivElement | null = null;

	function readEditorSavedPassword(id: string): string | null {
		try {
			const raw = localStorage.getItem(EDITOR_PASSWORDS_KEY);
			if (!raw) return null;
			const map = JSON.parse(raw) as Record<string, string>;
			return typeof map[id] === "string" && map[id] ? map[id] : null;
		} catch {
			return null;
		}
	}

	async function tryDecrypt(pwd: string, persistChoice: boolean, silent = false) {
		if (!envelope) {
			if (!silent) errorMsg = "未检测到有效的加密内容。";
			return false;
		}
		if (!pwd) {
			if (!silent) errorMsg = "请输入访问密码。";
			return false;
		}

		decrypting = true;
		if (!silent) errorMsg = "";

		try {
			const markdown = await decryptPostMarkdown(envelope, pwd, postId);
			const { html, headings } = renderDecryptedPostHtml(markdown);
			renderedHtml = html;
			unlocked = true;

			try {
				sessionStorage.setItem(`${SESSION_KEY_PREFIX}${postId}`, pwd);
				if (persistChoice) {
					localStorage.setItem(`${LOCAL_KEY_PREFIX}${postId}`, pwd);
				}
			} catch {
				// Ignore storage errors
			}

			window.dispatchEvent(
				new CustomEvent("imken:post-unlocked", {
					detail: { postId, headings },
				})
			);

			await tick();
			if (contentEl) {
				void highlightCodeBlocksInContainer(contentEl);
			}
			return true;
		} catch (err) {
			if (!silent) {
				errorMsg = err instanceof Error ? err.message : "密码错误，请重试。";
			}
			return false;
		} finally {
			decrypting = false;
		}
	}

	async function handleSubmit() {
		await tryDecrypt(password, rememberLocal, false);
	}

	function handleRelock() {
		unlocked = false;
		renderedHtml = "";
		password = "";
		errorMsg = "";
		try {
			sessionStorage.removeItem(`${SESSION_KEY_PREFIX}${postId}`);
			localStorage.removeItem(`${LOCAL_KEY_PREFIX}${postId}`);
		} catch {
			// Ignore storage errors
		}
		window.dispatchEvent(new CustomEvent("imken:post-locked", { detail: { postId } }));
	}

	onMount(async () => {
		if (!envelope) return;
		const candidates: Array<{ pwd: string; persist: boolean }> = [];
		try {
			const s = sessionStorage.getItem(`${SESSION_KEY_PREFIX}${postId}`);
			if (s) candidates.push({ pwd: s, persist: false });
			const l = localStorage.getItem(`${LOCAL_KEY_PREFIX}${postId}`);
			if (l && l !== s) candidates.push({ pwd: l, persist: true });
		} catch {
			// Ignore
		}
		const editorPwd = readEditorSavedPassword(postId);
		if (editorPwd && !candidates.some((c) => c.pwd === editorPwd)) {
			candidates.push({ pwd: editorPwd, persist: false });
		}

		if (candidates.length === 0) return;

		autoTrying = true;
		for (const item of candidates) {
			const ok = await tryDecrypt(item.pwd, item.persist, true);
			if (ok) break;
		}
		autoTrying = false;
	});
</script>

{#if unlocked}
	<div class="epg-unlocked-bar not-prose">
		<span class="epg-unlocked-label">已本地解密</span>
		<button type="button" class="epg-relock-btn" on:click={handleRelock}>
			重新锁定
		</button>
	</div>

	<div class="epg-content" bind:this={contentEl}>
		{@html renderedHtml}
	</div>

	<div class="not-prose mt-10">
		<Comments
			{slug}
			apiBase={commentsApiBase}
			turnstileSiteKey={turnstileSiteKey}
		/>
	</div>
{:else}
	<section class="epg-gate not-prose" aria-label="加密文章解锁">
		{#if !envelope}
			<p class="epg-error">该文章标记为加密，但未找到有效的密文块。</p>
		{:else if autoTrying}
			<p class="epg-hint">正在尝试使用已保存的密码解密……</p>
		{:else}
			<p class="epg-lead">这是一篇加密文章，请输入密码以在本地解密阅读。</p>

			<form class="epg-form" on:submit|preventDefault={handleSubmit}>
				<div class="epg-input-row">
					{#if showPassword}
						<input
							type="text"
							bind:value={password}
							autocomplete="current-password"
							placeholder="输入访问密码"
							class="epg-input"
							disabled={decrypting}
						/>
					{:else}
						<input
							type="password"
							bind:value={password}
							autocomplete="current-password"
							placeholder="输入访问密码"
							class="epg-input"
							disabled={decrypting}
						/>
					{/if}
					<button
						type="button"
						class="epg-toggle-btn"
						disabled={decrypting}
						on:click={() => (showPassword = !showPassword)}
					>
						{showPassword ? "隐藏" : "显示"}
					</button>
					<button
						type="submit"
						class="epg-submit-btn"
						disabled={decrypting || !password}
					>
						{decrypting ? "解密中..." : "解锁"}
					</button>
				</div>

				<label class="epg-remember">
					<input type="checkbox" bind:checked={rememberLocal} disabled={decrypting} />
					<span>在当前浏览器记住此篇密码</span>
				</label>

				{#if errorMsg}
					<p class="epg-error">{errorMsg}</p>
				{/if}
			</form>
		{/if}
	</section>
{/if}

<style>
	.epg-gate {
		padding: 1.5rem 0 2.5rem;
	}

	.epg-lead {
		margin: 0 0 1rem;
		font-family: var(--font-serif);
		font-size: 1rem;
		line-height: 1.7;
		color: inherit;
	}

	.epg-hint {
		margin: 0;
		font-family: var(--font-sans);
		font-size: 0.9rem;
		color: #888;
	}

	.epg-form {
		max-width: 480px;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		font-family: var(--font-sans);
	}

	.epg-input-row {
		display: flex;
		align-items: stretch;
		gap: 0.5rem;
	}

	.epg-input {
		flex: 1;
		min-width: 0;
		padding: 7px 10px;
		font-size: 0.9rem;
		font-family: var(--font-sans);
		color: inherit;
		background: var(--color-surface);
		border: 1px solid transparent;
		border-radius: 0;
	}

	.epg-input:focus {
		outline: none;
		border-color: var(--color-impink);
	}

	.epg-toggle-btn,
	.epg-submit-btn {
		padding: 7px 14px;
		font-size: 0.85rem;
		border: none;
		border-radius: 0;
		cursor: pointer;
		white-space: nowrap;
	}

	.epg-toggle-btn {
		background: var(--color-surface);
		color: #737373;
	}

	.epg-toggle-btn:hover:not(:disabled) {
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	.epg-submit-btn {
		background: #c9717e;
		color: #ffffff;
	}

	.epg-submit-btn:hover:not(:disabled) {
		background: #b8616e;
	}

	.epg-submit-btn:disabled,
	.epg-toggle-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.epg-remember {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 0.82rem;
		color: #888;
		cursor: pointer;
		user-select: none;
	}

	.epg-remember input[type="checkbox"] {
		width: 14px;
		height: 14px;
		margin: 0;
		accent-color: var(--color-impink);
		cursor: pointer;
	}

	.epg-error {
		margin: 0.25rem 0 0;
		padding: 4px 10px;
		border-left: 2px solid #c94a58;
		color: #c94a58;
		font-family: var(--font-sans);
		font-size: 0.86rem;
	}

	.epg-unlocked-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin-bottom: 1.25rem;
		padding-bottom: 0.5rem;
		border-bottom: 1px solid #eceae6;
		font-family: var(--font-sans);
		font-size: 0.8rem;
		color: #888;
	}

	.epg-relock-btn {
		background: transparent;
		border: none;
		padding: 2px 4px;
		font-family: var(--font-sans);
		font-size: 0.8rem;
		color: #c9717e;
		cursor: pointer;
	}

	.epg-relock-btn:hover {
		outline: 1px dotted currentColor;
		outline-offset: 2px;
	}

	/* Code block styling for client-decrypted Markdown */
	.epg-content :global(.preview-code-wrap) {
		margin: 1rem 0;
	}

	.epg-content :global(.preview-code-lang) {
		font-family: var(--font-sans);
		font-size: 0.75rem;
		color: #888;
		margin-bottom: 0.2rem;
	}

	.epg-content :global(.preview-code-wrap pre) {
		margin: 0;
		padding: 0.85rem 1rem;
		background: var(--color-surface);
		border: 1px solid #c9717e;
		border-radius: 0;
		overflow-x: auto;
	}

	.epg-content :global(.preview-code-wrap pre code) {
		background: transparent;
		padding: 0;
		color: inherit;
	}

	@media (prefers-color-scheme: dark) {
		.epg-toggle-btn {
			color: #a8a29e;
		}
		.epg-error {
			color: #f08892;
			border-left-color: #f08892;
		}
		.epg-unlocked-bar {
			border-bottom-color: #2b2928;
		}
		.epg-relock-btn {
			color: #e2a3ad;
		}
	}
</style>
