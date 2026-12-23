const MONACO_VERSION = "0.52.2";
const MONACO_CDN_VS = `https://cdn.jsdelivr.net/npm/monaco-editor@${MONACO_VERSION}/min/vs`;

// Minimal structural types so we don't need monaco-editor in node_modules
export interface MonacoDisposable {
	dispose(): void;
}

export interface MonacoPosition {
	lineNumber: number;
	column: number;
}

export interface MonacoSelection {
	startLineNumber: number;
	startColumn: number;
	endLineNumber: number;
	endColumn: number;
	isEmpty(): boolean;
}

export interface MonacoTextModel {
	getValue(): string;
	setValue(newValue: string): void;
	getValueInRange(range: MonacoSelection): string;
	getValueLengthInRange(range: MonacoSelection): number;
	dispose(): void;
}

export interface MonacoStandaloneCodeEditor {
	getModel(): MonacoTextModel | null;
	setModel(model: MonacoTextModel | null): void;
	getValue(): string;
	setValue(newValue: string): void;
	getPosition(): MonacoPosition | null;
	setPosition(pos: MonacoPosition): void;
	getSelection(): MonacoSelection | null;
	setSelection(sel: {
		startLineNumber: number;
		startColumn: number;
		endLineNumber: number;
		endColumn: number;
	}): void;
	executeEdits(
		source: string,
		edits: Array<{
			range: {
				startLineNumber: number;
				startColumn: number;
				endLineNumber: number;
				endColumn: number;
			};
			text: string;
			forceMoveMarkers?: boolean;
		}>,
	): boolean;
	focus(): void;
	layout(): void;
	updateOptions(options: Record<string, unknown>): void;
	onDidChangeModelContent(listener: () => void): MonacoDisposable;
	onDidChangeCursorSelection(listener: () => void): MonacoDisposable;
	onDidScrollChange(listener: (e: { scrollTop: number; scrollHeight: number; scrollTopChanged: boolean }) => void): MonacoDisposable;
	getVisibleRanges(): Array<{ startLineNumber: number; endLineNumber: number }>;
	getScrollTop(): number;
	getScrollHeight(): number;
	getLayoutInfo(): { height: number; width: number };
	getTopForLineNumber(lineNumber: number): number;
	setScrollTop(newScrollTop: number): void;
	addCommand(keybinding: number, handler: () => void): string | null;
	saveViewState(): unknown;
	restoreViewState(state: unknown): void;
	dispose(): void;
}

export interface MonacoNamespace {
	KeyMod: {
		CtrlCmd: number;
		Shift: number;
		Alt: number;
	};
	KeyCode: {
		KeyS: number;
		KeyB: number;
		KeyI: number;
		KeyK: number;
		Backslash: number;
	};
	Uri: {
		parse(value: string): unknown;
	};
	editor: {
		create(
			container: HTMLElement,
			options: Record<string, unknown>,
		): MonacoStandaloneCodeEditor;
		createModel(value: string, language?: string, uri?: unknown): MonacoTextModel;
		getModel(uri: unknown): MonacoTextModel | null;
		defineTheme(themeName: string, themeData: Record<string, unknown>): void;
		setTheme(themeName: string): void;
	};
}

interface AmdRequire {
	(deps: string[], onLoad: (monaco: MonacoNamespace) => void, onError?: (err: unknown) => void): void;
	config(cfg: Record<string, unknown>): void;
}

declare global {
	interface Window {
		require?: AmdRequire;
		monaco?: MonacoNamespace;
		MonacoEnvironment?: {
			getWorkerUrl?: (workerId: string, label: string) => string;
		};
	}
}

let loadPromise: Promise<MonacoNamespace> | null = null;
let themesRegistered = false;

function registerCustomThemes(monaco: MonacoNamespace): void {
	if (themesRegistered) return;
	themesRegistered = true;

	monaco.editor.defineTheme("imken-vsc-dark", {
		base: "vs-dark",
		inherit: true,
		rules: [
			{ token: "keyword.md", foreground: "cc9aa2", fontStyle: "bold" },
			{ token: "string.link.md", foreground: "d9a8b0" },
			{ token: "variable.md", foreground: "9cdcfe" },
			{ token: "emphasis", fontStyle: "italic" },
			{ token: "strong", fontStyle: "bold", foreground: "f0d4d8" },
		],
		colors: {
			"editor.background": "#1e1e1e",
			"editor.foreground": "#d4d4d4",
			"editorCursor.foreground": "#cc9aa2",
			"editor.lineHighlightBackground": "#2a2628",
			"editor.selectionBackground": "#cc9aa240",
			"editor.inactiveSelectionBackground": "#cc9aa222",
			"editorLineNumber.foreground": "#6e6e6e",
			"editorLineNumber.activeForeground": "#cc9aa2",
			"editorIndentGuide.background1": "#333333",
			"editorIndentGuide.activeBackground1": "#cc9aa266",
		},
	});

	monaco.editor.defineTheme("imken-vsc-light", {
		base: "vs",
		inherit: true,
		rules: [
			{ token: "keyword.md", foreground: "9e5c67", fontStyle: "bold" },
			{ token: "string.link.md", foreground: "a86470" },
			{ token: "strong", fontStyle: "bold", foreground: "2b2224" },
		],
		colors: {
			"editor.background": "#ffffff",
			"editor.foreground": "#2c2c2c",
			"editorCursor.foreground": "#b87480",
			"editor.lineHighlightBackground": "#fdf7f8",
			"editor.selectionBackground": "#cc9aa238",
			"editor.inactiveSelectionBackground": "#cc9aa220",
			"editorLineNumber.foreground": "#a0a0a0",
			"editorLineNumber.activeForeground": "#b06d78",
			"editorIndentGuide.background1": "#eeeeee",
			"editorIndentGuide.activeBackground1": "#cc9aa280",
		},
	});
}

function configureWorkerProxy(): void {
	if (typeof window === "undefined") return;
	window.MonacoEnvironment = {
		getWorkerUrl() {
			const code = `self.MonacoEnvironment = { baseUrl: '${MONACO_CDN_VS.replace(/\/vs$/, "")}/' }; importScripts('${MONACO_CDN_VS}/base/worker/workerMain.js');`;
			return `data:text/javascript;charset=utf-8,${encodeURIComponent(code)}`;
		},
	};
}

export function loadMonaco(): Promise<MonacoNamespace> {
	if (typeof window === "undefined") {
		return Promise.reject(new Error("Monaco can only be loaded in the browser."));
	}

	if (window.monaco) {
		registerCustomThemes(window.monaco);
		return Promise.resolve(window.monaco);
	}

	if (loadPromise) return loadPromise;

	loadPromise = new Promise<MonacoNamespace>((resolve, reject) => {
		configureWorkerProxy();

		const initAmd = () => {
			const amdRequire = window.require;
			if (!amdRequire || typeof amdRequire.config !== "function") {
				reject(new Error("Monaco AMD loader failed to initialize."));
				return;
			}

			amdRequire.config({
				paths: { vs: MONACO_CDN_VS },
				"vs/nls": { availableLanguages: { "*": "zh-cn" } },
			});

			amdRequire(
				["vs/editor/editor.main"],
				(monaco) => {
					const ns = monaco ?? window.monaco;
					if (!ns) {
						reject(new Error("Monaco editor module did not expose namespace."));
						return;
					}
					window.monaco = ns;
					registerCustomThemes(ns);
					resolve(ns);
				},
				(err) => {
					loadPromise = null;
					reject(err instanceof Error ? err : new Error("Failed to load Monaco editor modules."));
				},
			);
		};

		if (window.require && typeof window.require.config === "function") {
			initAmd();
			return;
		}

		const script = document.createElement("script");
		script.src = `${MONACO_CDN_VS}/loader.js`;
		script.async = true;
		script.crossOrigin = "anonymous";
		script.onload = initAmd;
		script.onerror = () => {
			loadPromise = null;
			reject(new Error("无法从 jsDelivr CDN 加载 Monaco Editor，请检查网络连接。"));
		};
		document.head.appendChild(script);
	});

	return loadPromise;
}
