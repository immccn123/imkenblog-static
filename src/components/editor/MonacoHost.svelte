<script lang="ts">
	import { onDestroy, onMount } from "svelte";
	import {
		loadMonaco,
		type MonacoDisposable,
		type MonacoNamespace,
		type MonacoStandaloneCodeEditor,
		type MonacoTextModel,
	} from "./monacoLoader";
	import type { CursorPosition, EditorTheme } from "./types";

	interface Props {
		filePath: string;
		value: string;
		theme: EditorTheme;
		wordWrap: boolean;
		minimap: boolean;
		fontSize: number;
		onchange: (newValue: string) => void;
		onsave: () => void;
		oncursor?: (pos: CursorPosition) => void;
		onscrollsync?: (payload: { line: number; ratio: number }) => void;
		onuploadfiles?: (files: File[]) => void;
	}

	let {
		filePath,
		value,
		theme,
		wordWrap,
		minimap,
		fontSize,
		onchange,
		onsave,
		oncursor,
		onscrollsync,
		onuploadfiles,
	}: Props = $props();

	let containerEl: HTMLDivElement | null = null;
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let isDraggingFiles = $state(false);

	let monacoRef: MonacoNamespace | null = null;
	let editorRef: MonacoStandaloneCodeEditor | null = null;
	let suppressChange = false;
	let suppressScrollUntil = 0;
	let currentModelPath = "";

	const models = new Map<string, MonacoTextModel>();
	const viewStates = new Map<string, unknown>();
	const disposables: MonacoDisposable[] = [];
	let resizeObserver: ResizeObserver | null = null;

	function getThemeName(t: EditorTheme): string {
		return t === "dark" ? "imken-vsc-dark" : "imken-vsc-light";
	}

	function detectLanguage(path: string): string {
		if (/\.mdx?$/i.test(path)) return "markdown";
		if (/\.json$/i.test(path)) return "json";
		if (/\.ya?ml$/i.test(path)) return "yaml";
		if (/\.tsx?$/i.test(path)) return "typescript";
		if (/\.css$/i.test(path)) return "css";
		return "markdown";
	}

	function ensureModel(path: string, initialValue: string): MonacoTextModel | null {
		if (!monacoRef) return null;
		const existing = models.get(path);
		if (existing) return existing;

		const uri = monacoRef.Uri.parse(`inmemory://blog/${encodeURIComponent(path)}`);
		const reused = monacoRef.editor.getModel(uri);
		const model =
			reused ?? monacoRef.editor.createModel(initialValue, detectLanguage(path), uri);
		models.set(path, model);
		return model;
	}

	function emitCursor() {
		if (!editorRef || !oncursor) return;
		const pos = editorRef.getPosition();
		const sel = editorRef.getSelection();
		const model = editorRef.getModel();
		let selectionLength = 0;
		if (sel && model && !sel.isEmpty()) {
			selectionLength = model.getValueLengthInRange(sel);
		}
		oncursor({
			lineNumber: pos?.lineNumber ?? 1,
			column: pos?.column ?? 1,
			selectionLength,
		});
	}

	function switchActiveModel(targetPath: string, targetValue: string) {
		if (!editorRef || !monacoRef) return;

		if (currentModelPath && currentModelPath !== targetPath) {
			viewStates.set(currentModelPath, editorRef.saveViewState());
		}

		const model = ensureModel(targetPath, targetValue);
		if (!model) return;

		if (editorRef.getModel() !== model) {
			suppressChange = true;
			editorRef.setModel(model);
			if (model.getValue() !== targetValue) {
				model.setValue(targetValue);
			}
			suppressChange = false;

			const savedState = viewStates.get(targetPath);
			if (savedState) {
				editorRef.restoreViewState(savedState);
			}
			currentModelPath = targetPath;
			emitCursor();
		} else if (model.getValue() !== targetValue) {
			suppressChange = true;
			const savedPos = editorRef.getPosition();
			model.setValue(targetValue);
			if (savedPos) editorRef.setPosition(savedPos);
			suppressChange = false;
		}
	}

	export function insertAtCursor(text: string): void {
		if (!editorRef) return;
		const sel = editorRef.getSelection();
		const pos = editorRef.getPosition() ?? { lineNumber: 1, column: 1 };
		const range = sel
			? {
					startLineNumber: sel.startLineNumber,
					startColumn: sel.startColumn,
					endLineNumber: sel.endLineNumber,
					endColumn: sel.endColumn,
				}
			: {
					startLineNumber: pos.lineNumber,
					startColumn: pos.column,
					endLineNumber: pos.lineNumber,
					endColumn: pos.column,
				};

		editorRef.executeEdits("imken-toolbar", [
			{
				range,
				text,
				forceMoveMarkers: true,
			},
		]);
		editorRef.focus();
	}

	export function wrapSelection(
		before: string,
		after: string,
		placeholder = "文本",
	): void {
		if (!editorRef) return;
		const sel = editorRef.getSelection();
		const model = editorRef.getModel();
		if (!sel || !model) {
			insertAtCursor(`${before}${placeholder}${after}`);
			return;
		}

		const selected = sel.isEmpty() ? placeholder : model.getValueInRange(sel);
		const replacement = `${before}${selected}${after}`;

		editorRef.executeEdits("imken-toolbar", [
			{
				range: {
					startLineNumber: sel.startLineNumber,
					startColumn: sel.startColumn,
					endLineNumber: sel.endLineNumber,
					endColumn: sel.endColumn,
				},
				text: replacement,
				forceMoveMarkers: true,
			},
		]);
		editorRef.focus();
	}

	export function disposeModelForPath(path: string): void {
		const m = models.get(path);
		if (m) {
			if (editorRef?.getModel() === m) {
				editorRef.setModel(null);
			}
			m.dispose();
			models.delete(path);
		}
		viewStates.delete(path);
		if (currentModelPath === path) {
			currentModelPath = "";
		}
	}

	function emitScrollSync() {
		if (!editorRef || !onscrollsync) return;
		if (performance.now() < suppressScrollUntil) return;
		const scrollTop = editorRef.getScrollTop();
		const scrollHeight = editorRef.getScrollHeight();
		const viewportHeight = editorRef.getLayoutInfo().height;
		const maxScroll = Math.max(1, scrollHeight - viewportHeight);
		const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));

		const ranges = editorRef.getVisibleRanges();
		let line = 1;
		if (ranges.length > 0) {
			const startLine = ranges[0].startLineNumber;
			const topCur = editorRef.getTopForLineNumber(startLine);
			const topNext = editorRef.getTopForLineNumber(startLine + 1);
			const lineH = Math.max(1, topNext - topCur);
			const frac = Math.min(1, Math.max(0, (scrollTop - topCur) / lineH));
			line = startLine + frac;
		}
		onscrollsync({ line, ratio });
	}

	export function scrollToSourceLine(targetLine: number): void {
		if (!editorRef) return;
		const intLine = Math.max(1, Math.floor(targetLine));
		const frac = Math.max(0, targetLine - intLine);
		const topCur = editorRef.getTopForLineNumber(intLine);
		const topNext = editorRef.getTopForLineNumber(intLine + 1);
		const targetTop = topCur + frac * Math.max(0, topNext - topCur);
		suppressScrollUntil = performance.now() + 140;
		editorRef.setScrollTop(Math.max(0, targetTop));
	}

	export function focusEditor(): void {
		editorRef?.focus();
	}

	export function layoutEditor(): void {
		editorRef?.layout();
	}

	function handlePaste(event: ClipboardEvent) {
		if (!onuploadfiles || !event.clipboardData) return;
		const files: File[] = [];
		for (const item of Array.from(event.clipboardData.items)) {
			if (item.kind === "file") {
				const f = item.getAsFile();
				if (f) files.push(f);
			}
		}
		if (files.length > 0) {
			event.preventDefault();
			onuploadfiles(files);
		}
	}

	function handleDragOver(event: DragEvent) {
		if (!event.dataTransfer) return;
		const hasFiles = Array.from(event.dataTransfer.types).includes("Files");
		if (hasFiles) {
			event.preventDefault();
			event.dataTransfer.dropEffect = "copy";
			isDraggingFiles = true;
		}
	}

	function handleDragLeave(event: DragEvent) {
		if (event.currentTarget === event.target) {
			isDraggingFiles = false;
		}
	}

	function handleDrop(event: DragEvent) {
		isDraggingFiles = false;
		if (!onuploadfiles || !event.dataTransfer?.files?.length) return;
		event.preventDefault();
		onuploadfiles(Array.from(event.dataTransfer.files));
	}

	onMount(async () => {
		try {
			const monaco = await loadMonaco();
			if (!containerEl) return;
			monacoRef = monaco;

			const editor = monaco.editor.create(containerEl, {
				value: "",
				language: detectLanguage(filePath),
				theme: getThemeName(theme),
				automaticLayout: false,
				fontSize,
				fontFamily:
					'"JetBrains Mono", "Cascadia Code", "Fira Code", "Source Han Mono SC", Consolas, monospace',
				fontLigatures: true,
				lineHeight: 1.65,
				wordWrap: wordWrap ? "on" : "off",
				minimap: { enabled: minimap },
				scrollBeyondLastLine: false,
				smoothScrolling: true,
				cursorBlinking: "smooth",
				cursorSmoothCaretAnimation: "on",
				renderWhitespace: "selection",
				padding: { top: 14, bottom: 28 },
				tabSize: 2,
				insertSpaces: true,
				bracketPairColorization: { enabled: true },
				quickSuggestions: { other: false, comments: false, strings: false },
			});

			editorRef = editor;

			editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
				onsave();
			});

			disposables.push(
				editor.onDidChangeModelContent(() => {
					if (suppressChange) return;
					onchange(editor.getValue());
				}),
			);

			disposables.push(
				editor.onDidChangeCursorSelection(() => {
					emitCursor();
				}),
			);

			disposables.push(
				editor.onDidScrollChange((e) => {
					if (e.scrollTopChanged) {
						emitScrollSync();
					}
				}),
			);

			resizeObserver = new ResizeObserver(() => {
				editor.layout();
			});
			resizeObserver.observe(containerEl);

			switchActiveModel(filePath, value);
			loading = false;
			requestAnimationFrame(() => editor.layout());
		} catch (err) {
			loading = false;
			loadError =
				err instanceof Error ? err.message : "加载 Monaco Editor 失败。";
		}
	});

	$effect(() => {
		const p = filePath;
		const v = value;
		if (editorRef && monacoRef && p) {
			switchActiveModel(p, v);
		}
	});

	$effect(() => {
		const t = theme;
		if (monacoRef) {
			monacoRef.editor.setTheme(getThemeName(t));
		}
	});

	$effect(() => {
		const wrap = wordWrap;
		const map = minimap;
		const size = fontSize;
		if (editorRef) {
			editorRef.updateOptions({
				wordWrap: wrap ? "on" : "off",
				minimap: { enabled: map },
				fontSize: size,
			});
		}
	});

	onDestroy(() => {
		resizeObserver?.disconnect();
		for (const d of disposables) d.dispose();
		for (const m of models.values()) m.dispose();
		models.clear();
		editorRef?.dispose();
		editorRef = null;
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="relative h-full w-full overflow-hidden"
	style="background: var(--vsc-bg);"
	onpaste={handlePaste}
	ondragover={handleDragOver}
	ondragleave={handleDragLeave}
	ondrop={handleDrop}
>
	<div bind:this={containerEl} class="h-full w-full"></div>

	{#if loading}
		<div
			class="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm"
			style="background: var(--vsc-bg); color: var(--vsc-muted);"
		>
			<div
				class="h-6 w-6 animate-spin rounded-full border-2 border-t-transparent"
				style="border-color: var(--vsc-accent); border-top-color: transparent;"
			></div>
			<span>正在从 CDN 加载 Monaco Editor...</span>
		</div>
	{/if}

	{#if loadError}
		<div
			class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center"
			style="background: var(--vsc-bg); color: var(--vsc-text);"
		>
			<p class="text-sm font-medium" style="color: var(--vsc-danger);">{loadError}</p>
			<p class="max-w-md text-xs" style="color: var(--vsc-muted);">
				Monaco Editor 需要通过 jsDelivr 加载。您可以刷新页面重试，或先检查网络代理设置。
			</p>
		</div>
	{/if}

	{#if isDraggingFiles}
		<div
			class="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center rounded-lg border-2 border-dashed backdrop-blur-[2px]"
			style="border-color: var(--vsc-accent); background: var(--vsc-accent-soft); color: var(--vsc-text-strong);"
		>
			<div class="text-sm font-semibold">松开以上传图片/附件到 _uploads/</div>
			<div class="mt-1 text-xs" style="color: var(--vsc-muted);">
				上传后将自动插入 Markdown 引用，推送后由 Actions 自动压缩并同步至 R2
			</div>
		</div>
	{/if}
</div>
