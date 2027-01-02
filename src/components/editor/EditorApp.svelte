<script lang="ts">
	import { onDestroy, onMount } from "svelte";
	import AssetsPanel from "./AssetsPanel.svelte";
	import CommitModal from "./CommitModal.svelte";
	import "./editor.css";
	import {
		commitBatchChanges,
		deleteRepoFile,
		extractPostId,
		getFileContent,
		GitHubApiError,
		listBlogFiles,
		listStaticAssets,
		prepareStaticAsset,
		sortRepoAssets,
		sortRepoFiles,
		verifyAuth,
		type BatchFileChange,
	} from "./githubApi";
	import MonacoHost from "./MonacoHost.svelte";
	import PreviewPane from "./PreviewPane.svelte";
	import SettingsModal from "./SettingsModal.svelte";
	import {
		base64ToBlob,
		clearAllDrafts,
		clearAllStagedAssets,
		computeNextPostId,
		countContentStats,
		createNewPostTemplate,
		DEFAULT_EDITOR_PREFS,
		DEFAULT_GITHUB_CONFIG,
		loadAllDrafts,
		loadAllStagedAssets,
		loadEditorPrefs,
		loadGitHubConfig,
		loadSavedPostPasswords,
		removeDraft,
		removePostPassword,
		removeStagedAsset,
		saveDraft,
		saveEditorPrefs,
		saveGitHubConfig,
		savePostPassword,
		saveStagedAsset,
	} from "./storage";
	import {
		applyEncryptedFrontmatter,
		decryptFullDocument,
		encryptFullDocument,
		extractPostIdFromPath,
		generateRandomPassword,
		hasEncryptedBlock,
	} from "../../utils/postCrypto";
	import type {
		AuthStatus,
		CursorPosition,
		EditorPrefs,
		GitHubConfig,
		LocalDraft,
		OpenTab,
		RepoAssetItem,
		RepoFileItem,
		StagedAsset,
		StaticAssetScope,
		ToastItem,
		ViewMode,
	} from "./types";

	let config = $state<GitHubConfig>({ ...DEFAULT_GITHUB_CONFIG });
	let prefs = $state<EditorPrefs>({ ...DEFAULT_EDITOR_PREFS });
	let drafts = $state<Record<string, LocalDraft>>({});
	let savedPasswords = $state<Record<string, string>>({});

	let unlockPasswordInput = $state("");
	let unlockShowPassword = $state(false);
	let unlockRememberPassword = $state(true);
	let unlockBusy = $state(false);
	let unlockError = $state("");
	let barShowPassword = $state(false);

	let remoteFiles = $state<RepoFileItem[]>([]);
	let loadingFiles = $state(false);
	let filesError = $state<string | null>(null);
	let searchQuery = $state("");
	let sidebarMode = $state<"files" | "drafts" | "assets">("files");

	let repoAssets = $state<RepoAssetItem[]>([]);
	let stagedAssets = $state<Record<string, StagedAsset>>({});
	let loadingAssets = $state(false);
	let assetsLoaded = $state(false);
	let assetsError = $state<string | null>(null);
	let uploadingAssets = $state(false);

	let tabs = $state<OpenTab[]>([]);
	let activePath = $state<string | null>(null);

	let authStatus = $state<AuthStatus>({ checked: false, valid: false });
	let oauthToken = $state<string | null>(null);
	let oauthLogin = $state<string | null>(null);
	let scrollSyncEnabled = $state(true);
	let syncState = $state<"idle" | "syncing" | "uploading" | "error">("idle");
	let cursorPos = $state<CursorPosition>({ lineNumber: 1, column: 1, selectionLength: 0 });

	const effectiveConfig = $derived<GitHubConfig>({
		...config,
		token: oauthToken || config.token,
	});

	let settingsOpen = $state(false);
	let commitModalOpen = $state(false);
	let committing = $state(false);
	let deleteTarget = $state<{ path: string; name: string; sha: string | null; isNew: boolean } | null>(null);
	let deleting = $state(false);

	let toasts = $state<ToastItem[]>([]);
	let toastCounter = 0;

	// Local blob URLs for freshly uploaded _uploads/* files so Live Preview renders immediately
	let localAssetVersion = $state(0);
	const localAssetMap = new Map<string, string>();
	const reactiveAssetMap = $derived.by(() => {
		void localAssetVersion;
		return new Map(localAssetMap);
	});

	let monacoHost: MonacoHost | null = $state(null);
	let previewPane: PreviewPane | null = $state(null);
	let fileInputEl: HTMLInputElement | null = $state(null);
	let workspaceSplitEl: HTMLDivElement | null = $state(null);
	let isResizingSplit = $state(false);

	function isTabDirty(tab: OpenTab): boolean {
		if (tab.encryptedLocked) return false;
		const remoteWasEncrypted = Boolean(tab.remoteCipherContent);
		const encryptionToggled = Boolean(tab.encryptionEnabled) !== remoteWasEncrypted;
		return tab.isNew || tab.content !== tab.remoteContent || encryptionToggled;
	}

	function updateTabEncryption(path: string, patch: Partial<OpenTab>) {
		tabs = tabs.map((t) => (t.path === path ? { ...t, ...patch } : t));
	}

	function toggleActiveEncryption(enabled: boolean) {
		if (!activeTab) return;
		const postId = extractPostIdFromPath(activeTab.path);
		const existingSaved = savedPasswords[postId] ?? "";
		updateTabEncryption(activeTab.path, {
			encryptionEnabled: enabled,
			encryptionPassword: enabled
				? activeTab.encryptionPassword || existingSaved
				: activeTab.encryptionPassword,
			rememberPassword: enabled
				? activeTab.rememberPassword ?? Boolean(existingSaved)
				: activeTab.rememberPassword,
		});
	}

	function handlePasswordInput(val: string) {
		if (!activeTab) return;
		const postId = extractPostIdFromPath(activeTab.path);
		updateTabEncryption(activeTab.path, { encryptionPassword: val });
		if (activeTab.rememberPassword) {
			savedPasswords = val
				? savePostPassword(postId, val)
				: removePostPassword(postId);
		}
	}

	function handleRememberPasswordToggle(checked: boolean) {
		if (!activeTab) return;
		const postId = extractPostIdFromPath(activeTab.path);
		updateTabEncryption(activeTab.path, { rememberPassword: checked });
		if (checked && activeTab.encryptionPassword) {
			savedPasswords = savePostPassword(postId, activeTab.encryptionPassword);
			pushToast("info", "密码已保存到当前浏览器", 2200);
		} else if (!checked) {
			savedPasswords = removePostPassword(postId);
			pushToast("info", "已清除本机保存的密码", 2200);
		}
	}

	function handleGeneratePassword() {
		if (!activeTab) return;
		const pwd = generateRandomPassword(16);
		barShowPassword = true;
		handlePasswordInput(pwd);
		pushToast("success", "已生成 16 位随机密码", 2500);
	}

	async function handleUnlockActiveTab(e?: SubmitEvent) {
		e?.preventDefault();
		if (!activeTab || !activeTab.encryptedLocked || unlockBusy) return;
		if (!unlockPasswordInput) {
			unlockError = "请输入解密密码";
			return;
		}
		unlockBusy = true;
		unlockError = "";
		const targetPath = activeTab.path;
		const targetName = activeTab.name;
		const postId = extractPostIdFromPath(targetPath);
		const cipherDoc = activeTab.remoteCipherContent ?? activeTab.content;

		try {
			const decryptedDoc = await decryptFullDocument(
				cipherDoc,
				unlockPasswordInput,
				postId,
			);
			if (unlockRememberPassword) {
				savedPasswords = savePostPassword(postId, unlockPasswordInput);
			}
			const localDraft = drafts[targetPath];
			const useDraft =
				Boolean(localDraft) &&
				!hasEncryptedBlock(localDraft.content) &&
				localDraft.content !== decryptedDoc;

			tabs = tabs.map((t) =>
				t.path === targetPath
					? {
							...t,
							encryptedLocked: false,
							encryptionEnabled: true,
							encryptionPassword: unlockPasswordInput,
							rememberPassword: unlockRememberPassword,
							remoteCipherContent: cipherDoc,
							remoteContent: decryptedDoc,
							content: useDraft ? localDraft.content : decryptedDoc,
						}
					: t,
			);
			unlockPasswordInput = "";
			unlockError = "";
			pushToast(
				"success",
				useDraft
					? `已解密 ${targetName} 并恢复本地草稿`
					: `已解密 ${targetName}`,
			);
			requestAnimationFrame(() => monacoHost?.focusEditor());
		} catch (err) {
			unlockError = err instanceof Error ? err.message : "密码错误或密文损坏";
		} finally {
			unlockBusy = false;
		}
	}

	const activeTab = $derived(
		activePath ? tabs.find((t) => t.path === activePath) ?? null : null,
	);

	const activeTabDirty = $derived(activeTab ? isTabDirty(activeTab) : false);
	const stagedAssetList = $derived(
		Object.values(stagedAssets).sort((a, b) => b.updatedAt - a.updatedAt),
	);
	const stagedAssetCount = $derived(stagedAssetList.length);
	const canCommit = $derived(activeTabDirty || stagedAssetCount > 0);
	const activeStats = $derived(
		activeTab ? countContentStats(activeTab.content) : { words: 0, chars: 0, readMinutes: 0 },
	);
	const draftCount = $derived(Object.keys(drafts).length);

	// Merge remote files + unsaved newly-created local drafts
	const mergedFiles = $derived.by(() => {
		const byPath = new Map<string, RepoFileItem>();
		for (const f of remoteFiles) {
			byPath.set(f.path, f);
		}
		for (const d of Object.values(drafts)) {
			if (!byPath.has(d.path)) {
				byPath.set(d.path, {
					name: d.name,
					path: d.path,
					sha: null,
					size: d.content.length,
					postId: extractPostId(d.name),
					isNew: true,
				});
			}
		}
		for (const t of tabs) {
			if (!byPath.has(t.path)) {
				byPath.set(t.path, {
					name: t.name,
					path: t.path,
					sha: t.sha,
					size: t.content.length,
					postId: extractPostId(t.name),
					isNew: t.isNew,
				});
			}
		}
		return sortRepoFiles(Array.from(byPath.values()));
	});

	const filteredFiles = $derived.by(() => {
		const q = searchQuery.trim().toLowerCase();
		return mergedFiles.filter((f) => {
			if (sidebarMode === "drafts") {
				const tab = tabs.find((t) => t.path === f.path);
				const dirty = Boolean(drafts[f.path]) || (tab ? isTabDirty(tab) : false) || Boolean(f.isNew);
				if (!dirty) return false;
			}
			if (!q) return true;
			return f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q);
		});
	});

	function pushToast(type: ToastItem["type"], message: string, durationMs = 4000) {
		const id = ++toastCounter;
		toasts = [...toasts.slice(-4), { id, type, message }];
		setTimeout(() => {
			toasts = toasts.filter((t) => t.id !== id);
		}, durationMs);
	}

	function dismissToast(id: number) {
		toasts = toasts.filter((t) => t.id !== id);
	}

	function updatePrefs(patch: Partial<EditorPrefs>) {
		prefs = { ...prefs, ...patch };
		saveEditorPrefs(prefs);
		requestAnimationFrame(() => monacoHost?.layoutEditor());
	}

	function toggleTheme() {
		updatePrefs({ theme: prefs.theme === "dark" ? "light" : "dark" });
	}

	function setViewMode(mode: ViewMode) {
		updatePrefs({ viewMode: mode });
	}

	async function refreshFiles(silent = false) {
		loadingFiles = true;
		filesError = null;
		syncState = "syncing";
		try {
			const list = await listBlogFiles(effectiveConfig);
			remoteFiles = list;
			syncState = "idle";
			if (!silent) {
				pushToast("success", `已同步 ${list.length} 篇文章 (${config.branch})`);
			}
		} catch (err) {
			syncState = "error";
			const msg = err instanceof Error ? err.message : "加载文章列表失败";
			filesError = msg;
			if (!silent) pushToast("error", msg, 5500);
		} finally {
			loadingFiles = false;
		}
	}

	async function refreshAssets(silent = false) {
		loadingAssets = true;
		assetsError = null;
		syncState = "syncing";
		try {
			const list = await listStaticAssets(effectiveConfig);
			repoAssets = list;
			assetsLoaded = true;
			syncState = "idle";
			if (!silent) {
				pushToast("success", `已同步 ${list.length} 个静态文件`);
			}
		} catch (err) {
			syncState = "error";
			const msg = err instanceof Error ? err.message : "加载静态资产失败";
			assetsError = msg;
			if (!silent) pushToast("error", msg, 5500);
		} finally {
			loadingAssets = false;
		}
	}

	function switchSidebarMode(mode: "files" | "drafts" | "assets") {
		if (prefs.sidebarOpen && sidebarMode === mode) {
			updatePrefs({ sidebarOpen: false });
			return;
		}
		sidebarMode = mode;
		updatePrefs({ sidebarOpen: true });
		if (mode === "assets" && !assetsLoaded && !loadingAssets) {
			void refreshAssets(true);
		}
	}

	function cacheLocalAssetBlob(publicUrl: string, blob: Blob) {
		const prev = localAssetMap.get(publicUrl);
		if (prev) URL.revokeObjectURL(prev);
		const blobUrl = URL.createObjectURL(blob);
		localAssetMap.set(publicUrl, blobUrl);
		localAssetVersion++;
	}

	function upsertRepoAsset(item: RepoAssetItem) {
		const exists = repoAssets.some((a) => a.path === item.path);
		repoAssets = sortRepoAssets(
			exists
				? repoAssets.map((a) => (a.path === item.path ? item : a))
				: [item, ...repoAssets],
		);
	}

	async function stageAsset(staged: StagedAsset, blob?: Blob) {
		if (blob && (staged.isImage || staged.mimeType.startsWith("image/"))) {
			cacheLocalAssetBlob(staged.publicUrl, blob);
		}
		stagedAssets = { ...stagedAssets, [staged.path]: staged };
		await saveStagedAsset(staged);
	}

	async function unstageAsset(path: string) {
		const existing = stagedAssets[path];
		if (!existing) return;
		const next = { ...stagedAssets };
		delete next[path];
		stagedAssets = next;
		await removeStagedAsset(path);

		// If this was a newly staged local file not present on remote, release its blob URL
		if (existing.action === "upsert" && !repoAssets.some((a) => a.path === path)) {
			const cachedBlob = localAssetMap.get(existing.publicUrl);
			if (cachedBlob) {
				URL.revokeObjectURL(cachedBlob);
				localAssetMap.delete(existing.publicUrl);
				localAssetVersion++;
			}
		}

		if (commitModalOpen && !activeTabDirty && Object.keys(next).length === 0) {
			commitModalOpen = false;
		}
		pushToast(
			"info",
			existing.action === "delete"
				? `已撤销删除 ${existing.relPath}`
				: `已取消暂存 ${existing.relPath}`,
			2400,
		);
	}

	async function hydrateOAuthToken(): Promise<boolean> {
		try {
			const res = await fetch("/api/auth/editor-token", {
				credentials: "same-origin",
			});
			if (!res.ok) return false;
			const data = (await res.json()) as {
				authenticated?: boolean;
				token?: string;
				login?: string;
			};
			if (data.authenticated && data.token) {
				oauthToken = data.token;
				oauthLogin = data.login ?? null;
				return true;
			}
		} catch {
			// Local static dev without Pages Functions: ignore cleanly
		}
		oauthToken = null;
		oauthLogin = null;
		return false;
	}

	async function handleOAuthLogout() {
		try {
			await fetch("/api/auth/logout", {
				method: "POST",
				credentials: "same-origin",
			});
		} catch {
			// ignore
		}
		oauthToken = null;
		oauthLogin = null;
		await refreshAuthStatus();
		pushToast("info", "已退出登录");
	}

	async function refreshAuthStatus() {
		if (!effectiveConfig.token.trim()) {
			authStatus = { checked: true, valid: false };
			return;
		}
		authStatus = await verifyAuth(effectiveConfig);
	}

	async function openFile(item: RepoFileItem, forceRemote = false) {
		const existing = tabs.find((t) => t.path === item.path);
		if (existing && !forceRemote) {
			activePath = existing.path;
			return;
		}

		const localDraft = drafts[item.path];

		// Purely local new post (never pushed yet)
		if (item.isNew && !item.sha) {
			const content = localDraft?.content ?? createNewPostTemplate();
			const tab: OpenTab = {
				path: item.path,
				name: item.name,
				sha: null,
				remoteContent: "",
				content,
				isNew: true,
				loading: false,
			};
			if (existing) {
				tabs = tabs.map((t) => (t.path === item.path ? tab : t));
			} else {
				tabs = [...tabs, tab];
			}
			activePath = tab.path;
			return;
		}

		// Create or update loading tab
		const placeholderTab: OpenTab = existing
			? { ...existing, loading: true, error: undefined }
			: {
					path: item.path,
					name: item.name,
					sha: item.sha,
					remoteContent: localDraft?.content ?? "",
					content: localDraft?.content ?? "",
					isNew: false,
					loading: true,
				};

		if (existing) {
			tabs = tabs.map((t) => (t.path === item.path ? placeholderTab : t));
		} else {
			tabs = [...tabs, placeholderTab];
		}
		activePath = item.path;

		syncState = "syncing";
		try {
			const remote = await getFileContent(effectiveConfig, item.path);
			const isRemoteEncrypted = hasEncryptedBlock(remote.content);
			const postId = extractPostIdFromPath(item.path);

			let loadedTab: OpenTab;
			let restoredDraftNotice = false;
			let autoUnlockedNotice = false;

			if (isRemoteEncrypted) {
				const savedPwd = savedPasswords[postId];
				let decryptedDoc: string | null = null;
				if (savedPwd) {
					try {
						decryptedDoc = await decryptFullDocument(remote.content, savedPwd, postId);
					} catch {
						decryptedDoc = null;
					}
				}

				if (decryptedDoc !== null && savedPwd) {
					const useDraft =
						!forceRemote &&
						Boolean(localDraft) &&
						!hasEncryptedBlock(localDraft.content) &&
						localDraft.content !== decryptedDoc;
					restoredDraftNotice = useDraft;
					autoUnlockedNotice = true;
					loadedTab = {
						path: item.path,
						name: item.name,
						sha: remote.sha,
						remoteContent: decryptedDoc,
						remoteCipherContent: remote.content,
						content: useDraft ? localDraft.content : decryptedDoc,
						isNew: false,
						loading: false,
						encryptionEnabled: true,
						encryptionPassword: savedPwd,
						rememberPassword: true,
						encryptedLocked: false,
					};
				} else {
					unlockPasswordInput = "";
					unlockError = "";
					loadedTab = {
						path: item.path,
						name: item.name,
						sha: remote.sha,
						remoteContent: remote.content,
						remoteCipherContent: remote.content,
						content: remote.content,
						isNew: false,
						loading: false,
						encryptionEnabled: true,
						encryptionPassword: "",
						rememberPassword: true,
						encryptedLocked: true,
					};
				}
			} else {
				const useDraft = !forceRemote && Boolean(localDraft) && localDraft.content !== remote.content;
				restoredDraftNotice = useDraft;
				loadedTab = {
					path: item.path,
					name: item.name,
					sha: remote.sha,
					remoteContent: remote.content,
					content: useDraft ? localDraft.content : remote.content,
					isNew: false,
					loading: false,
					encryptionEnabled: false,
					encryptionPassword: "",
					rememberPassword: false,
					encryptedLocked: false,
				};
			}

			tabs = tabs.map((t) => (t.path === item.path ? loadedTab : t));
			// Also sync remoteFiles sha
			remoteFiles = remoteFiles.map((f) =>
				f.path === item.path ? { ...f, sha: remote.sha, size: remote.size } : f,
			);

			if (forceRemote && localDraft) {
				drafts = removeDraft(item.path);
				pushToast("info", `已从 GitHub 重新拉取 ${item.name}`);
			} else if (autoUnlockedNotice && restoredDraftNotice) {
				pushToast("info", `已自动解密 ${item.name} 并恢复本地草稿`);
			} else if (autoUnlockedNotice) {
				pushToast("info", `已使用本机保存的密码自动解密 ${item.name}`);
			} else if (restoredDraftNotice) {
				pushToast("info", `已自动恢复 ${item.name} 的本地草稿`);
			}
			syncState = "idle";
		} catch (err) {
			syncState = "error";
			const msg = err instanceof Error ? err.message : "读取文件内容失败";
			tabs = tabs.map((t) =>
				t.path === item.path ? { ...t, loading: false, error: msg } : t,
			);
			pushToast("error", msg, 5500);
		}
	}

	function handleCreateNewPost() {
		const nextId = computeNextPostId(mergedFiles, drafts);
		const name = `${nextId}.md`;
		const dir = config.blogDir.replace(/^\/+|\/+$/g, "") || "src/content/blog";
		const path = `${dir}/${name}`;
		const template = createNewPostTemplate();

		const newTab: OpenTab = {
			path,
			name,
			sha: null,
			remoteContent: "",
			content: template,
			isNew: true,
			loading: false,
		};

		tabs = [...tabs.filter((t) => t.path !== path), newTab];
		activePath = path;
		drafts = saveDraft({
			path,
			name,
			content: template,
			baseSha: null,
			isNew: true,
			updatedAt: Date.now(),
		});

		pushToast("success", `已创建新文章草稿 ${name}`);
		requestAnimationFrame(() => monacoHost?.focusEditor());
	}

	function handleEditorChange(newValue: string) {
		if (!activePath) return;
		const currentPath = activePath;
		const tab = tabs.find((t) => t.path === currentPath);
		if (!tab || tab.content === newValue) return;

		tabs = tabs.map((t) => (t.path === currentPath ? { ...t, content: newValue } : t));

		if (tab.isNew || newValue !== tab.remoteContent) {
			drafts = saveDraft({
				path: tab.path,
				name: tab.name,
				content: newValue,
				baseSha: tab.sha,
				isNew: tab.isNew,
				updatedAt: Date.now(),
			});
		} else {
			drafts = removeDraft(tab.path);
		}
	}

	function closeTab(path: string, e?: MouseEvent) {
		e?.stopPropagation();
		const idx = tabs.findIndex((t) => t.path === path);
		if (idx === -1) return;

		monacoHost?.disposeModelForPath(path);
		tabs = tabs.filter((t) => t.path !== path);

		if (activePath === path) {
			if (tabs.length === 0) {
				activePath = null;
			} else {
				const nextIdx = Math.min(idx, tabs.length - 1);
				activePath = tabs[nextIdx].path;
			}
		}
	}

	function discardLocalChanges(tab: OpenTab) {
		if (tab.isNew) {
			drafts = removeDraft(tab.path);
			closeTab(tab.path);
			pushToast("info", `已放弃新建草稿 ${tab.name}`);
			return;
		}

		drafts = removeDraft(tab.path);
		tabs = tabs.map((t) =>
			t.path === tab.path ? { ...t, content: t.remoteContent } : t,
		);
		pushToast("info", `已还原 ${tab.name} 到远端版本`);
	}

	function requestCommitActiveTab() {
		if (!canCommit) {
			pushToast("info", "当前没有未提交的文章或静态资源变更。");
			return;
		}
		if (activeTab?.encryptedLocked) {
			pushToast("warning", "请先解密该文章后再编辑提交。");
			return;
		}
		if (activeTab && isTabDirty(activeTab) && activeTab.encryptionEnabled && !activeTab.encryptionPassword?.trim()) {
			pushToast("warning", "已开启文章加密，请先在上方填写加密密码。");
			return;
		}
		if (!effectiveConfig.token.trim()) {
			pushToast("warning", "请先登录 GitHub 或配置 Token。");
			settingsOpen = true;
			return;
		}
		commitModalOpen = true;
	}

	async function executeCommit(message: string) {
		const postTarget = activeTab && isTabDirty(activeTab) ? activeTab : null;
		const assetsSnapshot = [...stagedAssetList];
		const changes: BatchFileChange[] = [];

		committing = true;
		syncState = "syncing";

		let committedPostContent = "";
		let committedPlainContent = "";
		let committedPostEncrypted = false;

		try {
			if (postTarget) {
				const postId = extractPostIdFromPath(postTarget.path);
				if (postTarget.encryptionEnabled) {
					const pwd = postTarget.encryptionPassword || "";
					if (!pwd) {
						throw new Error("已开启加密，请先填写加密密码");
					}
					committedPostContent = await encryptFullDocument(
						postTarget.content,
						pwd,
						postId,
					);
					committedPlainContent = applyEncryptedFrontmatter(postTarget.content, true);
					committedPostEncrypted = true;

					if (postTarget.rememberPassword) {
						savedPasswords = savePostPassword(postId, pwd);
					} else {
						savedPasswords = removePostPassword(postId);
					}
				} else {
					committedPostContent = applyEncryptedFrontmatter(postTarget.content, false);
					committedPlainContent = committedPostContent;
					committedPostEncrypted = false;
				}

				changes.push({
					path: postTarget.path,
					action: "upsert",
					encoding: "utf-8",
					content: committedPostContent,
				});
			}

			for (const asset of assetsSnapshot) {
				if (asset.action === "delete") {
					changes.push({
						path: asset.path,
						action: "delete",
					});
				} else {
					changes.push({
						path: asset.path,
						action: "upsert",
						encoding: "base64",
						content: asset.contentBase64 ?? "",
					});
				}
			}

			if (changes.length === 0) {
				commitModalOpen = false;
				committing = false;
				syncState = "idle";
				return;
			}

			const res = await commitBatchChanges(effectiveConfig, {
				message,
				changes,
			});

			if (postTarget) {
				const postSha = res.blobShas[postTarget.path] ?? postTarget.sha ?? "";
				tabs = tabs.map((t) =>
					t.path === postTarget.path
						? {
								...t,
								sha: postSha,
								content: committedPlainContent,
								remoteContent: committedPlainContent,
								remoteCipherContent: committedPostEncrypted
									? committedPostContent
									: undefined,
								isNew: false,
							}
						: t,
				);

				drafts = removeDraft(postTarget.path);

				const updatedItem: RepoFileItem = {
					name: postTarget.name,
					path: postTarget.path,
					sha: postSha,
					size: new TextEncoder().encode(committedPostContent).length,
					postId: extractPostId(postTarget.name),
				};
				const existsInRemote = remoteFiles.some((f) => f.path === postTarget.path);
				remoteFiles = sortRepoFiles(
					existsInRemote
						? remoteFiles.map((f) => (f.path === postTarget.path ? updatedItem : f))
						: [...remoteFiles, updatedItem],
				);
			}

			if (assetsSnapshot.length > 0) {
				const nextStaged = { ...stagedAssets };
				for (const asset of assetsSnapshot) {
					delete nextStaged[asset.path];
					await removeStagedAsset(asset.path);
					if (asset.action === "delete") {
						repoAssets = repoAssets.filter((a) => a.path !== asset.path);
						const cachedBlob = localAssetMap.get(asset.publicUrl);
						if (cachedBlob) {
							URL.revokeObjectURL(cachedBlob);
							localAssetMap.delete(asset.publicUrl);
							localAssetVersion++;
						}
					} else {
						upsertRepoAsset({
							path: asset.path,
							relPath: asset.relPath,
							name: asset.name,
							scope: asset.scope,
							sha: res.blobShas[asset.path] ?? "",
							size: asset.size,
							isImage: asset.isImage,
							publicUrl: asset.publicUrl,
						});
					}
				}
				stagedAssets = nextStaged;
			}

			commitModalOpen = false;
			syncState = "idle";
			pushToast(
				"success",
				changes.length > 1
					? `已合并推送 ${changes.length} 个文件 → ${config.branch} (${res.commitSha.slice(0, 7)})`
					: `已推送 → ${config.branch} (${res.commitSha.slice(0, 7)})`,
				5000,
			);
		} catch (err) {
			syncState = "error";
			const msg =
				err instanceof GitHubApiError
					? err.message
					: err instanceof Error
						? err.message
						: "提交失败";
			pushToast("error", msg, 6500);
		} finally {
			committing = false;
		}
	}

	function promptDeleteFile(item: {
		path: string;
		name: string;
		sha: string | null;
		isNew?: boolean;
	}) {
		deleteTarget = {
			path: item.path,
			name: item.name,
			sha: item.sha,
			isNew: Boolean(item.isNew) && !item.sha,
		};
	}

	async function confirmDeleteFile() {
		if (!deleteTarget) return;
		const target = deleteTarget;

		if (target.isNew || !target.sha) {
			drafts = removeDraft(target.path);
			closeTab(target.path);
			deleteTarget = null;
			pushToast("info", `已删除本地草稿 ${target.name}`);
			return;
		}

		if (!effectiveConfig.token.trim()) {
			deleteTarget = null;
			pushToast("warning", "删除文件请先登录 GitHub 或配置 Token。");
			settingsOpen = true;
			return;
		}

		deleting = true;
		syncState = "syncing";
		try {
			await deleteRepoFile(effectiveConfig, {
				path: target.path,
				sha: target.sha,
				message: `post: delete ${target.name}`,
			});
			remoteFiles = remoteFiles.filter((f) => f.path !== target.path);
			drafts = removeDraft(target.path);
			closeTab(target.path);
			deleteTarget = null;
			syncState = "idle";
			pushToast("success", `已从仓库删除 ${target.name}`);
		} catch (err) {
			syncState = "error";
			const msg = err instanceof Error ? err.message : "删除文件失败";
			pushToast("error", msg, 6000);
		} finally {
			deleting = false;
		}
	}

	async function handleUploadFiles(files: File[]) {
		if (!files.length) return;
		if (!activeTab) {
			pushToast("warning", "请先打开或新建一篇文章再添加图片。");
			return;
		}

		syncState = "uploading";
		const snippets: string[] = [];

		for (const file of files) {
			try {
				const { staged, blob } = await prepareStaticAsset(file, {
					scope: "assets",
					convertWebp: true,
				});
				await stageAsset(staged, blob);

				const alt = (file.name || staged.name)
					.replace(/\.[^.]+$/, "")
					.replace(/[[\]]/g, "");
				snippets.push(
					staged.isImage
						? `![${alt}](${staged.publicUrl})`
						: `[${file.name || staged.name}](${staged.publicUrl})`,
				);

				pushToast("success", `已暂存 ${staged.relPath}，提交文章时将合并推送`, 3800);
			} catch (err) {
				syncState = "error";
				const msg = err instanceof Error ? err.message : "处理失败";
				pushToast("error", `处理 ${file.name || "文件"} 失败：${msg}`, 6000);
			}
		}

		if (snippets.length > 0) {
			monacoHost?.insertAtCursor(snippets.join("\n"));
		}
		if (syncState === "uploading") {
			syncState = "idle";
		}
	}

	async function handleUploadAssetsFromPanel(
		files: File[],
		options: { scope: StaticAssetScope; convertWebp: boolean },
	) {
		if (!files.length) return;

		uploadingAssets = true;
		syncState = "uploading";
		try {
			for (const file of files) {
				try {
					const { staged, blob } = await prepareStaticAsset(file, {
						scope: options.scope,
						convertWebp: options.convertWebp,
					});
					await stageAsset(staged, blob);
					pushToast("success", `已暂存 ${staged.relPath}，将在下次提交时合并推送`, 3500);
				} catch (err) {
					syncState = "error";
					const msg = err instanceof Error ? err.message : "处理失败";
					pushToast("error", `处理 ${file.name} 失败：${msg}`, 6000);
				}
			}
		} finally {
			uploadingAssets = false;
			if (syncState === "uploading") {
				syncState = "idle";
			}
		}
	}

	function handleInsertAsset(asset: RepoAssetItem) {
		if (!activeTab) {
			pushToast("warning", "请先打开一篇文章。");
			return;
		}
		const alt = asset.name.replace(/\.[^.]+$/, "").replace(/[[\]]/g, "");
		const snippet = asset.isImage
			? `![${alt}](${asset.publicUrl})`
			: `[${asset.name}](${asset.publicUrl})`;
		monacoHost?.insertAtCursor(snippet);
		pushToast("success", `已插入 ${asset.name}`, 2500);
	}

	function setActivePostHeader(url: string) {
		if (!activeTab) {
			pushToast("warning", "请先打开一篇文章。");
			return;
		}

		const formattedValue = /[\s"'#]/.test(url) ? JSON.stringify(url) : url;
		const headerLine = `header: ${formattedValue}`;
		const source = activeTab.content;
		const eol = source.includes("\r\n") ? "\r\n" : "\n";
		const fmMatch = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/);

		let nextContent: string;
		if (fmMatch) {
			const fmLines = fmMatch[1].split(/\r?\n/);
			const existingIdx = fmLines.findIndex((line) => /^header\s*:/.test(line));
			if (existingIdx !== -1) {
				fmLines[existingIdx] = headerLine;
			} else {
				const dateIdx = fmLines.findIndex((line) => /^date\s*:/.test(line));
				const titleIdx = fmLines.findIndex((line) => /^title\s*:/.test(line));
				const insertAfter = dateIdx !== -1 ? dateIdx : titleIdx;
				if (insertAfter !== -1) {
					fmLines.splice(insertAfter + 1, 0, headerLine);
				} else {
					fmLines.push(headerLine);
				}
			}
			nextContent = `---${eol}${fmLines.join(eol)}${eol}---${source.slice(fmMatch[0].length)}`;
		} else {
			nextContent = `---${eol}${headerLine}${eol}---${eol}${eol}${source}`;
		}

		handleEditorChange(nextContent);
		pushToast("success", "已设为文章头图", 2500);
	}

	async function handleCopyAssetUrl(asset: RepoAssetItem) {
		try {
			await navigator.clipboard.writeText(asset.publicUrl);
			pushToast("success", "已复制链接", 2200);
		} catch {
			const textarea = document.createElement("textarea");
			textarea.value = asset.publicUrl;
			textarea.style.position = "fixed";
			textarea.style.opacity = "0";
			document.body.appendChild(textarea);
			textarea.select();
			document.execCommand("copy");
			document.body.removeChild(textarea);
			pushToast("success", "已复制链接", 2200);
		}
	}

	async function promptDeleteAsset(asset: RepoAssetItem) {
		const existingStaged = stagedAssets[asset.path];
		if (existingStaged?.action === "upsert" && !repoAssets.some((a) => a.path === asset.path)) {
			await unstageAsset(asset.path);
			return;
		}

		await stageAsset({
			path: asset.path,
			relPath: asset.relPath,
			name: asset.name,
			scope: asset.scope,
			size: asset.size,
			isImage: asset.isImage,
			publicUrl: asset.publicUrl,
			mimeType: "",
			action: "delete",
			updatedAt: Date.now(),
		});
		pushToast("info", `已标记删除 ${asset.relPath}，将在下次提交时执行`, 3500);
	}

	function handleFileInputChange(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		if (input.files?.length) {
			void handleUploadFiles(Array.from(input.files));
			input.value = "";
		}
	}

	function handleSaveSettings(nextConfig: GitHubConfig, nextPrefs: EditorPrefs) {
		const repoChanged =
			nextConfig.token !== config.token ||
			nextConfig.owner !== config.owner ||
			nextConfig.repo !== config.repo ||
			nextConfig.branch !== config.branch ||
			nextConfig.blogDir !== config.blogDir;

		config = nextConfig;
		prefs = nextPrefs;
		saveGitHubConfig(config);
		saveEditorPrefs(prefs);

		if (repoChanged) {
			assetsLoaded = false;
			void refreshAuthStatus();
			void refreshFiles();
			if (sidebarMode === "assets") {
				void refreshAssets(true);
			}
		} else {
			pushToast("success", "编辑器设置已保存");
		}
	}

	async function handleClearAllDrafts() {
		clearAllDrafts();
		drafts = {};
		await clearAllStagedAssets();
		stagedAssets = {};
		for (const blobUrl of localAssetMap.values()) {
			URL.revokeObjectURL(blobUrl);
		}
		localAssetMap.clear();
		localAssetVersion++;
		// Revert open remote tabs & close unsaved new tabs
		const kept: OpenTab[] = [];
		for (const t of tabs) {
			if (t.isNew) {
				monacoHost?.disposeModelForPath(t.path);
			} else {
				kept.push({ ...t, content: t.remoteContent });
			}
		}
		tabs = kept;
		if (activePath && !kept.some((t) => t.path === activePath)) {
			activePath = kept[0]?.path ?? null;
		}
		pushToast("info", "已清空全部本地草稿与暂存资源");
	}

	// Resizable split divider
	function startResizeSplit(e: PointerEvent) {
		e.preventDefault();
		isResizingSplit = true;
		const onMove = (ev: PointerEvent) => {
			if (!workspaceSplitEl) return;
			const rect = workspaceSplitEl.getBoundingClientRect();
			if (rect.width <= 0) return;
			const ratio = (ev.clientX - rect.left) / rect.width;
			prefs = { ...prefs, splitRatio: Math.min(0.76, Math.max(0.24, ratio)) };
			monacoHost?.layoutEditor();
		};
		const onUp = () => {
			isResizingSplit = false;
			saveEditorPrefs(prefs);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	}

	function handleGlobalKeydown(e: KeyboardEvent) {
		const mod = e.ctrlKey || e.metaKey;
		if (!mod) return;

		if (e.key.toLowerCase() === "s") {
			e.preventDefault();
			requestCommitActiveTab();
		} else if (e.key.toLowerCase() === "b" && !e.shiftKey) {
			// Only toggle sidebar when focus isn't inside an input
			const tag = (e.target as HTMLElement | null)?.tagName;
			if (tag !== "INPUT" && tag !== "TEXTAREA") {
				e.preventDefault();
				updatePrefs({ sidebarOpen: !prefs.sidebarOpen });
			}
		} else if (e.key === "\\") {
			e.preventDefault();
			setViewMode(prefs.viewMode === "split" ? "editor" : "split");
		}
	}

	onMount(() => {
		config = loadGitHubConfig();
		prefs = loadEditorPrefs();
		drafts = loadAllDrafts();
		savedPasswords = loadSavedPostPasswords();

		// Auto-collapse sidebar on narrow viewports
		if (window.innerWidth < 900 && prefs.sidebarOpen) {
			prefs = { ...prefs, sidebarOpen: false };
		}

		void (async () => {
			const restored = await loadAllStagedAssets();
			if (Object.keys(restored).length > 0) {
				stagedAssets = restored;
				for (const item of Object.values(restored)) {
					if (
						item.action === "upsert" &&
						item.contentBase64 &&
						(item.isImage || item.mimeType.startsWith("image/"))
					) {
						try {
							cacheLocalAssetBlob(
								item.publicUrl,
								base64ToBlob(item.contentBase64, item.mimeType),
							);
						} catch {
							// Ignore corrupted base64
						}
					}
				}
			}
			await hydrateOAuthToken();
			await refreshAuthStatus();
			await refreshFiles(true);
		})();

		window.addEventListener("keydown", handleGlobalKeydown);
	});

	onDestroy(() => {
		if (typeof window !== "undefined") {
			window.removeEventListener("keydown", handleGlobalKeydown);
		}
		for (const blobUrl of localAssetMap.values()) {
			URL.revokeObjectURL(blobUrl);
		}
		localAssetMap.clear();
	});
</script>

<div
	class="vsc-shell flex h-screen w-screen flex-col overflow-hidden select-none"
	data-theme={prefs.theme}
	style="background: var(--vsc-bg); color: var(--vsc-text);"
>
	<!-- Hidden file picker for image/file upload -->
	<input
		bind:this={fileInputEl}
		type="file"
		accept="image/*,.pdf,.zip,.txt"
		multiple
		class="hidden"
		onchange={handleFileInputChange}
	/>

	<!-- TOP TITLE / COMMAND BAR -->
	<header
		class="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-2.5 text-xs"
		style="background: var(--vsc-titlebar); border-color: var(--vsc-border);"
	>
		<!-- Left: Back to blog + brand + sidebar toggle -->
		<div class="flex items-center gap-2">
			<a
				href="/"
				class="flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors"
				style="color: var(--vsc-accent); background: var(--vsc-accent-soft);"
				title="返回博客首页"
			>
				<svg class="h-3.5 w-3.5" viewBox="0 0 16 16" fill="currentColor">
					<path
						fill-rule="evenodd"
						d="M7.78 12.53a.75.75 0 0 1-1.06 0L2.47 8.28a.75.75 0 0 1 0-1.06l4.25-4.25a.75.75 0 0 1 1.06 1.06L4.81 7h8.44a.75.75 0 0 1 0 1.5H4.81l2.97 2.97a.75.75 0 0 1 0 1.06Z"
					/>
				</svg>
				<span>返回博客</span>
			</a>

			<div class="hidden items-center gap-1.5 sm:flex">
				<span class="h-2 w-2 rounded-full" style="background: var(--vsc-accent);"></span>
				<span class="font-semibold tracking-tight" style="color: var(--vsc-text-strong);">
					Imken Studio
				</span>
				<span class="font-mono text-[11px]" style="color: var(--vsc-muted);">
					{config.repo}
				</span>
			</div>
		</div>

		<!-- Center: Markdown Quick Formatting Toolbar -->
		{#if activeTab && prefs.viewMode !== "preview"}
			<div
				class="hidden items-center gap-0.5 rounded border px-1 py-0.5 lg:flex"
				style="background: var(--vsc-bg); border-color: var(--vsc-border);"
			>
				<button
					type="button"
					class="rounded px-1.5 py-1 font-bold hover:opacity-80"
					title="粗体"
					onclick={() => monacoHost?.wrapSelection("**", "**", "粗体文本")}
				>
					B
				</button>
				<button
					type="button"
					class="rounded px-1.5 py-1 italic hover:opacity-80"
					title="斜体"
					onclick={() => monacoHost?.wrapSelection("*", "*", "斜体文本")}
				>
					I
				</button>
				<button
					type="button"
					class="rounded px-1.5 py-1 line-through hover:opacity-80"
					title="删除线"
					onclick={() => monacoHost?.wrapSelection("~~", "~~", "删除线")}
				>
					S
				</button>
				<span class="mx-0.5 h-3.5 w-px" style="background: var(--vsc-border);"></span>
				<button
					type="button"
					class="rounded px-1.5 py-1 font-mono text-[11px] hover:opacity-80"
					title="二级标题"
					onclick={() => monacoHost?.insertAtCursor("\n## 标题\n")}
				>
					H2
				</button>
				<button
					type="button"
					class="rounded px-1.5 py-1 hover:opacity-80"
					title="引用"
					onclick={() => monacoHost?.insertAtCursor("\n> 引用内容\n")}
				>
					❝
				</button>
				<button
					type="button"
					class="rounded px-1.5 py-1 font-mono text-[11px] hover:opacity-80"
					title="代码块"
					onclick={() => monacoHost?.insertAtCursor("\n```ts\n\n```\n")}
				>
					{"</>"}
				</button>
				<button
					type="button"
					class="rounded px-1.5 py-1 font-mono text-[11px] hover:opacity-80"
					title="插入链接"
					onclick={() => monacoHost?.wrapSelection("[", "](https://)", "链接文字")}
				>
					Link
				</button>
				<button
					type="button"
					class="rounded px-1.5 py-1 font-serif hover:opacity-80"
					title="数学公式"
					onclick={() => monacoHost?.wrapSelection("$", "$", "E = mc^2")}
				>
					∑
				</button>
				<button
					type="button"
					class="rounded px-1.5 py-1 text-[11px] hover:opacity-80"
					title="黑幕 (Spoiler)"
					onclick={() => monacoHost?.wrapSelection('<span class="spoiler">', "</span>", "剧透内容")}
				>
					黑幕
				</button>
				<span class="mx-0.5 h-3.5 w-px" style="background: var(--vsc-border);"></span>
				<button
					type="button"
					class="flex items-center gap-1 rounded px-1.5 py-1 hover:opacity-80"
					style="color: var(--vsc-accent);"
					title="上传图片或附件"
					onclick={() => fileInputEl?.click()}
				>
					<svg class="h-3.5 w-3.5" viewBox="0 0 16 16" fill="currentColor">
						<path d="M1.75 2.5a.25.25 0 0 0-.25.25v10.5c0 .138.112.25.25.25h.94a.76.76 0 0 1 .03-.03l6.077-6.078a1.75 1.75 0 0 1 2.412-.06L14.5 10.31V2.75a.25.25 0 0 0-.25-.25Zm12.5 11H4.81l5.048-5.047a.25.25 0 0 1 .344-.009l4.298 3.889v.917a.25.25 0 0 1-.25.25Zm1.75-.25V2.75A1.75 1.75 0 0 0 14.25 1H1.75A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25ZM5.5 6a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z" />
					</svg>
					<span>传图</span>
				</button>
			</div>
		{/if}

		<!-- Right: View mode, Theme, New Post, Commit, Settings -->
		<div class="flex items-center gap-1.5">
			<!-- View mode segmented buttons -->
			<div
				class="flex items-center rounded border p-0.5"
				style="background: var(--vsc-bg); border-color: var(--vsc-border);"
			>
				{#each [
					{ id: "editor", label: "编辑" },
					{ id: "split", label: "分栏" },
					{ id: "preview", label: "预览" },
				] as const as mode}
					<button
						type="button"
						class="rounded px-2 py-0.5 text-[11px] transition-colors"
						style={prefs.viewMode === mode.id
							? "background: var(--vsc-accent-soft); color: var(--vsc-accent); font-weight: 600;"
							: "color: var(--vsc-muted);"}
						onclick={() => setViewMode(mode.id)}
					>
						{mode.label}
					</button>
				{/each}
			</div>

			{#if prefs.viewMode === "split"}
				<button
					type="button"
					class="hidden rounded border px-2 py-1 text-[11px] transition-colors md:inline-block"
					style={scrollSyncEnabled
						? "background: var(--vsc-accent-soft); border-color: var(--vsc-accent-border); color: var(--vsc-accent); font-weight: 600;"
						: "background: var(--vsc-surface); border-color: var(--vsc-border); color: var(--vsc-muted);"}
					title="切换同步滚动"
					onclick={() => (scrollSyncEnabled = !scrollSyncEnabled)}
				>
					⇄ {scrollSyncEnabled ? "同步滚动" : "独立滚动"}
				</button>
			{/if}

			<button
				type="button"
				class="rounded border px-2 py-1 text-[11px] transition-colors"
				style="background: var(--vsc-surface); border-color: var(--vsc-border); color: var(--vsc-text);"
				title="切换深色 / 浅色主题"
				onclick={toggleTheme}
			>
				{prefs.theme === "dark" ? "☀ 浅色" : "☾ 深色"}
			</button>

			<button
				type="button"
				class="rounded border px-2.5 py-1 text-[11px] font-medium transition-colors"
				style="background: var(--vsc-surface); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
				title="新建文章"
				onclick={handleCreateNewPost}
			>
				+ 新建文章
			</button>

			<button
				type="button"
				disabled={!canCommit}
				class="flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold text-white transition-opacity disabled:opacity-40"
				style="background: var(--vsc-accent-strong);"
				title="合并提交当前文章与暂存资源到 GitHub (Ctrl+S)"
				onclick={requestCommitActiveTab}
			>
				{#if canCommit}
					<span class="h-1.5 w-1.5 rounded-full bg-white"></span>
				{/if}
				<span>
					{stagedAssetCount > 0 ? `提交推送 (+${stagedAssetCount})` : "提交推送"}
				</span>
			</button>

			<button
				type="button"
				class="relative flex items-center gap-1 rounded border px-2 py-1 text-[11px]"
				style="background: var(--vsc-surface); border-color: var(--vsc-border); color: var(--vsc-text);"
				title="设置"
				onclick={() => (settingsOpen = true)}
			>
				<span
					class="h-2 w-2 rounded-full"
					style={authStatus.valid
						? "background: var(--vsc-success);"
						: effectiveConfig.token.trim()
							? "background: var(--vsc-danger);"
							: "background: var(--vsc-warning);"}
				></span>
				<span class="hidden sm:inline">设置</span>
			</button>
		</div>
	</header>

	<!-- MAIN IDE WORKSPACE -->
	<div class="flex min-h-0 flex-1 overflow-hidden">
		<!-- ACTIVITY BAR (VS Code far-left rail) -->
		<nav
			class="flex w-11 shrink-0 flex-col items-center justify-between border-r py-2"
			style="background: var(--vsc-activity); border-color: var(--vsc-border);"
			aria-label="活动栏"
		>
			<div class="flex flex-col items-center gap-1.5">
				<button
					type="button"
					class="relative flex h-9 w-9 items-center justify-center rounded transition-colors"
					style={prefs.sidebarOpen && sidebarMode === "files"
						? "color: var(--vsc-text-strong); background: var(--vsc-selected); box-shadow: inset 2px 0 0 var(--vsc-accent);"
						: "color: var(--vsc-muted);"}
					title="资源管理器 (Ctrl+B)"
					aria-label="资源管理器"
					onclick={() => switchSidebarMode("files")}
				>
					<svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
						<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
					</svg>
				</button>

				<button
					type="button"
					class="relative flex h-9 w-9 items-center justify-center rounded transition-colors"
					style={prefs.sidebarOpen && sidebarMode === "drafts"
						? "color: var(--vsc-text-strong); background: var(--vsc-selected); box-shadow: inset 2px 0 0 var(--vsc-accent);"
						: "color: var(--vsc-muted);"}
					title="本地未提交更改 / 草稿"
					aria-label="本地未提交更改 / 草稿"
					onclick={() => switchSidebarMode("drafts")}
				>
					<svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
						<circle cx="6" cy="6" r="2.5" />
						<circle cx="6" cy="18" r="2.5" />
						<circle cx="18" cy="12" r="2.5" />
						<path d="M6 8.5v7M8.2 7.2l7.5 3.8" />
					</svg>
					{#if draftCount > 0}
						<span
							class="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white"
							style="background: var(--vsc-accent-strong);"
						>
							{draftCount}
						</span>
					{/if}
				</button>

				<button
					type="button"
					class="relative flex h-9 w-9 items-center justify-center rounded transition-colors"
					style={prefs.sidebarOpen && sidebarMode === "assets"
						? "color: var(--vsc-text-strong); background: var(--vsc-selected); box-shadow: inset 2px 0 0 var(--vsc-accent);"
						: "color: var(--vsc-muted);"}
					title="静态资产"
					aria-label="静态资产"
					onclick={() => switchSidebarMode("assets")}
				>
					<svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
						<rect x="3" y="4" width="18" height="16" rx="2" />
						<circle cx="8.5" cy="9.5" r="1.5" />
						<path d="m21 15-4.5-4.5a1.5 1.5 0 0 0-2.12 0L6 19" />
					</svg>
					{#if stagedAssetCount > 0}
						<span
							class="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white"
							style="background: var(--vsc-accent-strong);"
						>
							{stagedAssetCount}
						</span>
					{/if}
				</button>

				<button
					type="button"
					class="flex h-9 w-9 items-center justify-center rounded transition-colors hover:opacity-80"
					style="color: var(--vsc-muted);"
					title="上传图片或附件"
					aria-label="上传图片或附件"
					onclick={() => fileInputEl?.click()}
				>
					<svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
						<path d="M12 16V4m0 0-4 4m4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
					</svg>
				</button>

				<button
					type="button"
					class="flex h-9 w-9 items-center justify-center rounded transition-colors hover:opacity-80"
					style="color: var(--vsc-muted);"
					title={sidebarMode === "assets" ? "刷新静态资产列表" : "刷新远端文章列表"}
					aria-label={sidebarMode === "assets" ? "刷新静态资产列表" : "刷新远端文章列表"}
					onclick={() => (sidebarMode === "assets" ? refreshAssets() : refreshFiles())}
				>
					<svg
						class="h-4.5 w-4.5 {loadingFiles || loadingAssets ? 'animate-spin' : ''}"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
					>
						<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
						<path d="M21 3v5h-5" />
					</svg>
				</button>
			</div>

			<div class="flex flex-col items-center gap-1.5">
				<a
					href={`https://github.com/${config.owner}/${config.repo}/tree/${config.branch}/${config.blogDir}`}
					target="_blank"
					rel="noreferrer noopener"
					class="flex h-9 w-9 items-center justify-center rounded transition-colors hover:opacity-80"
					style="color: var(--vsc-muted);"
					title="在 GitHub 上打开仓库目录"
					aria-label="在 GitHub 上打开仓库目录"
				>
					<svg class="h-4.5 w-4.5" viewBox="0 0 16 16" fill="currentColor">
						<path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
					</svg>
				</a>
				<button
					type="button"
					class="flex h-9 w-9 items-center justify-center rounded transition-colors hover:opacity-80"
					style="color: var(--vsc-muted);"
					title="工作台设置"
					aria-label="工作台设置"
					onclick={() => (settingsOpen = true)}
				>
					<svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
						<circle cx="12" cy="12" r="3" />
						<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
					</svg>
				</button>
			</div>
		</nav>

		<!-- EXPLORER / ASSETS SIDEBAR -->
		{#if prefs.sidebarOpen}
			<aside
				class="flex shrink-0 flex-col border-r {sidebarMode === 'assets' ? 'w-80' : 'w-64'}"
				style="background: var(--vsc-sidebar); border-color: var(--vsc-border);"
			>
				{#if sidebarMode === "assets"}
					<AssetsPanel
						assets={repoAssets}
						{stagedAssets}
						loading={loadingAssets}
						uploading={uploadingAssets}
						error={assetsError}
						hasActivePost={Boolean(activeTab)}
						canWrite={Boolean(effectiveConfig.token.trim())}
						localAssetMap={reactiveAssetMap}
						onrefresh={() => refreshAssets()}
						onupload={handleUploadAssetsFromPanel}
						oninsert={handleInsertAsset}
						onsetheader={(asset) => setActivePostHeader(asset.publicUrl)}
						oncopy={handleCopyAssetUrl}
						ondelete={promptDeleteAsset}
						onunstage={unstageAsset}
						oncommitstaged={requestCommitActiveTab}
						onopensettings={() => (settingsOpen = true)}
					/>
				{:else}
				<!-- Sidebar Header -->
				<div
					class="flex h-9 shrink-0 items-center justify-between border-b px-3"
					style="border-color: var(--vsc-border-subtle);"
				>
					<span
						class="text-[11px] font-semibold uppercase tracking-wider"
						style="color: var(--vsc-muted);"
					>
						{sidebarMode === "drafts" ? `本地草稿 (${draftCount})` : "文章列表"}
					</span>
					<div class="flex items-center gap-1">
						<button
							type="button"
							class="rounded p-1 text-xs hover:opacity-80"
							style="color: var(--vsc-muted);"
							title="新建文章"
							onclick={handleCreateNewPost}
						>
							＋
						</button>
						<button
							type="button"
							class="rounded p-1 text-xs hover:opacity-80"
							style="color: var(--vsc-muted);"
							title="刷新列表"
							onclick={() => refreshFiles()}
						>
							↻
						</button>
					</div>
				</div>

				<!-- Search Input -->
				<div class="border-b p-2" style="border-color: var(--vsc-border-subtle);">
					<div class="relative">
						<input
							type="text"
							bind:value={searchQuery}
							placeholder="搜索文章 ID 或文件名..."
							class="w-full rounded border py-1 pl-2.5 pr-6 text-xs outline-none"
							style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
						/>
						{#if searchQuery}
							<button
								type="button"
								class="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px]"
								style="color: var(--vsc-muted);"
								onclick={() => (searchQuery = "")}
							>
								✕
							</button>
						{/if}
					</div>
					<div class="mt-1.5 flex items-center justify-between text-[11px]">
						<span class="truncate font-mono" style="color: var(--vsc-muted);">
							{config.blogDir}
						</span>
						<span style="color: var(--vsc-muted);">
							{filteredFiles.length} 篇
						</span>
					</div>
				</div>

				<!-- Token Missing Banner -->
				{#if !effectiveConfig.token.trim()}
					<div
						class="mx-2 mt-2 rounded border p-2 text-[11px] leading-relaxed"
						style="background: var(--vsc-accent-soft); border-color: var(--vsc-accent-border);"
					>
						<div style="color: var(--vsc-text-strong);">当前为只读模式</div>
						<div class="mt-0.5" style="color: var(--vsc-muted);">
							登录后即可推送文章与上传图片。
						</div>
						<div class="mt-1.5 flex flex-wrap gap-1.5">
							<a
								href="/api/auth/login?mode=editor&next=/editor"
								class="rounded px-2 py-0.5 text-[11px] font-medium text-white no-underline"
								style="background: var(--vsc-accent-strong);"
							>
								GitHub 登录
							</a>
							<button
								type="button"
								class="rounded border px-2 py-0.5 text-[11px]"
								style="border-color: var(--vsc-border); color: var(--vsc-text-strong);"
								onclick={() => (settingsOpen = true)}
							>
								填 PAT
							</button>
						</div>
					</div>
				{/if}

				<!-- File List -->
				<div class="vsc-scroll flex-1 overflow-y-auto py-1">
					{#if loadingFiles && mergedFiles.length === 0}
						<div class="px-3 py-6 text-center text-xs" style="color: var(--vsc-muted);">
							正在加载文章列表...
						</div>
					{:else if filesError && mergedFiles.length === 0}
						<div class="space-y-2 px-3 py-4 text-xs">
							<p style="color: var(--vsc-danger);">{filesError}</p>
							<button
								type="button"
								class="rounded border px-2.5 py-1 text-[11px]"
								style="border-color: var(--vsc-border); color: var(--vsc-text-strong);"
								onclick={() => refreshFiles()}
							>
								重试加载
							</button>
						</div>
					{:else if filteredFiles.length === 0}
						<div class="px-3 py-6 text-center text-xs" style="color: var(--vsc-muted);">
							{sidebarMode === "drafts" ? "暂无本地未提交草稿" : "没有匹配的文章"}
						</div>
					{:else}
						{#each filteredFiles as file (file.path)}
							{@const isActive = activePath === file.path}
							{@const openTab = tabs.find((t) => t.path === file.path)}
							{@const isDirty = Boolean(drafts[file.path]) || (openTab ? isTabDirty(openTab) : false)}
							<div
								class="group flex cursor-pointer items-center justify-between px-3 py-1 text-xs transition-colors"
								style={isActive
									? "background: var(--vsc-selected); color: var(--vsc-text-strong);"
									: "color: var(--vsc-text);"}
								role="button"
								tabindex="0"
								onclick={() => openFile(file)}
								onkeydown={(e) => {
									if (e.key === "Enter" || e.key === " ") {
										e.preventDefault();
										openFile(file);
									}
								}}
							>
								<div class="flex min-w-0 items-center gap-1.5">
									<span
										class="shrink-0 font-mono text-[10px] font-bold"
										style="color: var(--vsc-accent);"
									>
										M↓
									</span>
									<span class="truncate font-mono text-[12px]">{file.name}</span>
								</div>

								<div class="ml-2 flex shrink-0 items-center gap-1.5">
									{#if file.isNew}
										<span
											class="rounded px-1 text-[9px] font-bold"
											style="background: rgba(78, 201, 176, 0.2); color: var(--vsc-success);"
										>
											NEW
										</span>
									{/if}
									{#if isDirty}
										<span
											class="h-2 w-2 rounded-full"
											style="background: var(--vsc-accent);"
											title="有未提交的本地修改"
										></span>
									{/if}
									<button
										type="button"
										class="hidden rounded px-1 text-[11px] hover:opacity-80 group-hover:inline-block"
										style="color: var(--vsc-danger);"
										title={`删除 ${file.name}`}
										onclick={(e) => {
											e.stopPropagation();
											promptDeleteFile(file);
										}}
									>
										🗑
									</button>
								</div>
							</div>
						{/each}
					{/if}
				</div>
				{/if}
			</aside>
		{/if}

		<!-- EDITOR & PREVIEW WORKSPACE -->
		<main class="flex min-w-0 flex-1 flex-col overflow-hidden">
			<!-- TABS BAR -->
			{#if tabs.length > 0}
				<div
					class="flex h-9 shrink-0 items-center justify-between border-b"
					style="background: var(--vsc-tabs-bg); border-color: var(--vsc-border);"
				>
					<div class="vsc-scroll flex h-full flex-1 items-center overflow-x-auto">
						{#each tabs as tab (tab.path)}
							{@const active = tab.path === activePath}
							{@const dirty = isTabDirty(tab)}
							<div
								class="group flex h-full shrink-0 cursor-pointer items-center gap-2 border-r px-3 text-xs transition-colors"
								style={active
									? "background: var(--vsc-tab-active); color: var(--vsc-text-strong); border-color: var(--vsc-border); box-shadow: inset 0 2px 0 var(--vsc-accent);"
									: "background: var(--vsc-tab-inactive); color: var(--vsc-muted); border-color: var(--vsc-border);"}
								role="tab"
								aria-selected={active}
								tabindex="0"
								onclick={() => (activePath = tab.path)}
								onauxclick={(e) => {
									if (e.button === 1) closeTab(tab.path, e);
								}}
								onkeydown={(e) => {
									if (e.key === "Enter") activePath = tab.path;
								}}
							>
								<span class="font-mono text-[10px]" style="color: var(--vsc-accent);">M↓</span>
								<span class="font-mono text-[12px]">{tab.name}</span>
								{#if tab.isNew}
									<span
										class="rounded px-1 text-[9px] font-bold"
										style="background: rgba(78, 201, 176, 0.2); color: var(--vsc-success);"
									>
										U
									</span>
								{/if}
								{#if dirty}
									<span
										class="h-2 w-2 rounded-full"
										style="background: var(--vsc-accent);"
										title="未提交更改"
									></span>
								{/if}
								<button
									type="button"
									class="ml-0.5 rounded px-1 text-[11px] opacity-60 hover:opacity-100"
									title="关闭标签页"
									onclick={(e) => closeTab(tab.path, e)}
								>
									×
								</button>
							</div>
						{/each}
					</div>

					<!-- Active Tab Quick Actions -->
					{#if activeTab}
						<div class="flex shrink-0 items-center gap-1 px-2">
							{#if activeTabDirty}
								<button
									type="button"
									class="rounded px-2 py-0.5 text-[11px] transition-opacity hover:opacity-80"
									style="color: var(--vsc-warning);"
									title="放弃该文件的本地修改"
									onclick={() => discardLocalChanges(activeTab)}
								>
									放弃修改
								</button>
							{/if}
							{#if !activeTab.isNew}
								<button
									type="button"
									class="rounded px-2 py-0.5 text-[11px] transition-opacity hover:opacity-80"
									style="color: var(--vsc-muted);"
									title="重新从 GitHub 拉取远端最新版本"
									onclick={() =>
										openFile(
											{
												name: activeTab.name,
												path: activeTab.path,
												sha: activeTab.sha,
												size: 0,
												postId: extractPostId(activeTab.name),
											},
											true,
										)}
								>
									拉取远端
								</button>
							{/if}
							<button
								type="button"
								class="rounded px-1.5 py-0.5 text-[11px] transition-opacity hover:opacity-80"
								style="color: var(--vsc-danger);"
								title="删除当前文章"
								onclick={() => promptDeleteFile(activeTab)}
							>
								删除
							</button>
						</div>
					{/if}
				</div>
			{/if}

			<!-- ENCRYPTION CONTROL BAR -->
			{#if activeTab && !activeTab.loading && !activeTab.error && !activeTab.encryptedLocked}
				{@const activePostId = extractPostIdFromPath(activeTab.path)}
				{@const hasSavedPwd = Boolean(savedPasswords[activePostId])}
				<div
					class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-1.5 text-xs"
					style="background: var(--vsc-sidebar); border-color: var(--vsc-border-subtle);"
				>
					<label
						class="inline-flex cursor-pointer items-center gap-1.5 select-none"
						style="color: var(--vsc-text-strong);"
					>
						<input
							type="checkbox"
							checked={Boolean(activeTab.encryptionEnabled)}
							onchange={(e) =>
								toggleActiveEncryption((e.currentTarget as HTMLInputElement).checked)}
						/>
						<span>加密文章</span>
					</label>

					{#if activeTab.encryptionEnabled}
						<div class="flex items-center gap-1">
							<input
								type={barShowPassword ? "text" : "password"}
								value={activeTab.encryptionPassword ?? ""}
								oninput={(e) =>
									handlePasswordInput((e.currentTarget as HTMLInputElement).value)}
								placeholder="设置访问密码（必填）"
								class="w-48 rounded border px-2 py-0.5 font-mono text-xs outline-none"
								style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
							/>
							<button
								type="button"
								class="rounded border px-1.5 py-0.5 text-[11px] hover:opacity-80"
								style="border-color: var(--vsc-border); color: var(--vsc-muted);"
								onclick={() => (barShowPassword = !barShowPassword)}
							>
								{barShowPassword ? "隐藏" : "显示"}
							</button>
							<button
								type="button"
								class="rounded border px-1.5 py-0.5 text-[11px] hover:opacity-80"
								style="border-color: var(--vsc-border); color: var(--vsc-accent);"
								onclick={handleGeneratePassword}
							>
								随机
							</button>
						</div>

						<label
							class="inline-flex cursor-pointer items-center gap-1 text-[11px] select-none"
							style="color: var(--vsc-muted);"
						>
							<input
								type="checkbox"
								checked={Boolean(activeTab.rememberPassword)}
								onchange={(e) =>
									handleRememberPasswordToggle(
										(e.currentTarget as HTMLInputElement).checked,
									)}
							/>
							<span>本机保存密码{hasSavedPwd ? "（已存）" : ""}</span>
						</label>

						<span class="ml-auto hidden text-[11px] sm:inline" style="color: var(--vsc-muted);">
							Argon2id + AES-256-GCM · 提交时自动加密
						</span>
					{/if}
				</div>
			{/if}

			<!-- SPLIT EDITOR / PREVIEW CONTENT -->
			{#if activeTab}
				{#if activeTab.loading}
					<div
						class="flex flex-1 flex-col items-center justify-center gap-3 text-xs"
						style="color: var(--vsc-muted);"
					>
						<div
							class="h-6 w-6 animate-spin rounded-full border-2 border-t-transparent"
							style="border-color: var(--vsc-accent); border-top-color: transparent;"
						></div>
						<span>正在读取 {activeTab.path}...</span>
					</div>
				{:else if activeTab.error}
					<div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs">
						<p style="color: var(--vsc-danger);">{activeTab.error}</p>
						<button
							type="button"
							class="rounded border px-3 py-1.5"
							style="border-color: var(--vsc-border); color: var(--vsc-text-strong);"
							onclick={() =>
								openFile(
									{
										name: activeTab.name,
										path: activeTab.path,
										sha: activeTab.sha,
										size: 0,
										postId: extractPostId(activeTab.name),
									},
									true,
								)}
						>
							重新加载
						</button>
					</div>
				{:else if activeTab.encryptedLocked}
					<div class="flex flex-1 items-center justify-center p-6">
						<form
							class="w-full max-w-md space-y-3 rounded border p-5 text-xs"
							style="background: var(--vsc-sidebar); border-color: var(--vsc-border);"
							onsubmit={handleUnlockActiveTab}
						>
							<div class="text-sm font-semibold" style="color: var(--vsc-text-strong);">
								解密编辑 {activeTab.name}
							</div>
							<p style="color: var(--vsc-muted);">
								该文章已通过 Argon2id + AES-256-GCM 加密，请输入密码在本地解密后编辑。
							</p>
							<div class="flex items-center gap-1.5">
								<input
									type={unlockShowPassword ? "text" : "password"}
									bind:value={unlockPasswordInput}
									disabled={unlockBusy}
									placeholder="输入文章密码"
									class="flex-1 rounded border px-2.5 py-1.5 font-mono text-xs outline-none"
									style="background: var(--vsc-input); border-color: var(--vsc-border); color: var(--vsc-text-strong);"
								/>
								<button
									type="button"
									class="rounded border px-2 py-1.5 text-[11px]"
									style="border-color: var(--vsc-border); color: var(--vsc-muted);"
									onclick={() => (unlockShowPassword = !unlockShowPassword)}
								>
									{unlockShowPassword ? "隐藏" : "显示"}
								</button>
							</div>
							<label
								class="inline-flex cursor-pointer items-center gap-1.5 select-none"
								style="color: var(--vsc-muted);"
							>
								<input type="checkbox" bind:checked={unlockRememberPassword} disabled={unlockBusy} />
								<span>在当前浏览器保存密码（下次打开自动解密）</span>
							</label>
							{#if unlockError}
								<p style="color: var(--vsc-danger);">{unlockError}</p>
							{/if}
							<div class="flex items-center justify-end gap-2 pt-1">
								<button
									type="submit"
									disabled={unlockBusy || !unlockPasswordInput}
									class="rounded px-3.5 py-1.5 font-medium text-white disabled:opacity-45"
									style="background: var(--vsc-accent-strong);"
								>
									{unlockBusy ? "解密中..." : "解密编辑"}
								</button>
							</div>
						</form>
					</div>
				{:else}
					<div
						bind:this={workspaceSplitEl}
						class="flex min-h-0 flex-1 overflow-hidden {isResizingSplit ? 'select-none' : ''}"
					>
						<!-- MONACO EDITOR PANE -->
						{#if prefs.viewMode === "editor" || prefs.viewMode === "split"}
							<div
								class="h-full min-w-0 overflow-hidden"
								style={prefs.viewMode === "split"
									? `width: ${(prefs.splitRatio * 100).toFixed(2)}%;`
									: "width: 100%;"}
							>
								<MonacoHost
									bind:this={monacoHost}
									filePath={activeTab.path}
									value={activeTab.content}
									theme={prefs.theme}
									wordWrap={prefs.wordWrap}
									minimap={prefs.minimap}
									fontSize={prefs.fontSize}
									onchange={handleEditorChange}
									onsave={requestCommitActiveTab}
									oncursor={(pos) => (cursorPos = pos)}
									onscrollsync={({ line, ratio }) => {
										if (scrollSyncEnabled) {
											previewPane?.syncToSourceLine(line, ratio);
										}
									}}
									onuploadfiles={handleUploadFiles}
								/>
							</div>
						{/if}

						<!-- DRAGGABLE SPLIT DIVIDER -->
						{#if prefs.viewMode === "split"}
							<!-- svelte-ignore a11y_no_static_element_interactions -->
							<div
								class="w-1 shrink-0 cursor-col-resize transition-colors"
								style={isResizingSplit
									? "background: var(--vsc-accent);"
									: "background: var(--vsc-border);"}
								title="拖动调整宽度"
								onpointerdown={startResizeSplit}
							></div>
						{/if}

						<!-- LIVE PREVIEW PANE -->
						{#if prefs.viewMode === "preview" || prefs.viewMode === "split"}
							<div class="h-full min-w-0 flex-1 overflow-hidden select-text">
								<PreviewPane
									bind:this={previewPane}
									source={activeTab.content}
									localAssetMap={reactiveAssetMap}
									fileName={activeTab.name}
									syncEnabled={scrollSyncEnabled}
									onpreviewscroll={(line) => {
										if (scrollSyncEnabled) {
											monacoHost?.scrollToSourceLine(line);
										}
									}}
								/>
							</div>
						{/if}
					</div>
				{/if}
			{:else}
				<!-- WELCOME SCREEN -->
				<div class="vsc-scroll flex flex-1 flex-col items-center justify-center overflow-y-auto p-8">
					<div class="w-full max-w-lg space-y-6">
						<div class="space-y-1.5">
							<div class="flex items-center gap-2">
								<span class="h-3 w-3 rounded-full" style="background: var(--vsc-accent);"></span>
								<h1 class="text-xl font-bold tracking-tight" style="color: var(--vsc-text-strong);">
									Imken Studio
								</h1>
							</div>
							<p class="text-xs leading-relaxed" style="color: var(--vsc-muted);">
								博客在线编辑器，支持 Markdown 预览与图片上传。
							</p>
						</div>

						<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
							<button
								type="button"
								class="flex flex-col items-start gap-1 rounded-lg border p-4 text-left transition-colors hover:opacity-90"
								style="background: var(--vsc-surface); border-color: var(--vsc-border);"
								onclick={handleCreateNewPost}
							>
								<span class="text-sm font-semibold" style="color: var(--vsc-accent);">
									＋ 新建文章
								</span>
								<span class="text-xs" style="color: var(--vsc-muted);">
									新建一篇 Markdown 文章
								</span>
							</button>

							{#if !authStatus.valid}
								<a
									href="/api/auth/login?mode=editor&next=/editor"
									class="flex flex-col items-start gap-1 rounded-lg border p-4 text-left no-underline transition-colors hover:opacity-90"
									style="background: var(--vsc-surface); border-color: var(--vsc-accent-border);"
								>
									<span class="text-sm font-semibold" style="color: var(--vsc-text-strong);">
										🔐 GitHub 登录
									</span>
									<span class="text-xs" style="color: var(--vsc-muted);">
										使用 GitHub 账号登录
									</span>
								</a>
							{:else}
								<button
									type="button"
									class="flex flex-col items-start gap-1 rounded-lg border p-4 text-left transition-colors hover:opacity-90"
									style="background: var(--vsc-surface); border-color: var(--vsc-border);"
									onclick={() => (settingsOpen = true)}
								>
									<span class="text-sm font-semibold" style="color: var(--vsc-text-strong);">
										⚙ 编辑器设置
									</span>
									<span class="text-xs" style="color: var(--vsc-muted);">
										已登录 @{authStatus.login}
									</span>
								</button>
							{/if}
						</div>

						{#if draftCount > 0}
							<div
								class="rounded-lg border p-4"
								style="background: var(--vsc-surface); border-color: var(--vsc-border);"
							>
								<div class="mb-2 text-xs font-semibold" style="color: var(--vsc-text-strong);">
									待恢复的本地草稿 ({draftCount})
								</div>
								<div class="space-y-1">
									{#each Object.values(drafts) as d (d.path)}
										<button
											type="button"
											class="flex w-full items-center justify-between rounded px-2 py-1 text-left font-mono text-xs transition-colors"
											style="color: var(--vsc-accent);"
											onclick={() =>
												openFile({
													name: d.name,
													path: d.path,
													sha: d.baseSha,
													size: d.content.length,
													postId: extractPostId(d.name),
													isNew: d.isNew,
												})}
										>
											<span>{d.name}</span>
											<span class="text-[11px]" style="color: var(--vsc-muted);">
												{new Date(d.updatedAt).toLocaleString("zh-CN")}
											</span>
										</button>
									{/each}
								</div>
							</div>
						{/if}

						<div
							class="grid grid-cols-2 gap-2 rounded-lg border p-3.5 text-[11px]"
							style="background: var(--vsc-sidebar); border-color: var(--vsc-border); color: var(--vsc-muted);"
						>
							<div><kbd class="font-mono font-semibold" style="color: var(--vsc-text);">Ctrl + S</kbd> 提交并推送</div>
							<div><kbd class="font-mono font-semibold" style="color: var(--vsc-text);">Ctrl + B</kbd> 开关侧边栏</div>
							<div><kbd class="font-mono font-semibold" style="color: var(--vsc-text);">Ctrl + \</kbd> 切换分栏预览</div>
							<div><kbd class="font-mono font-semibold" style="color: var(--vsc-text);">粘贴 / 拖入图片</kbd> 暂存并随文章合并提交</div>
						</div>
					</div>
				</div>
			{/if}
		</main>
	</div>

	<!-- BOTTOM VS CODE STATUS BAR -->
	<footer
		class="flex h-6 shrink-0 items-center justify-between px-3 text-[11px]"
		style="background: var(--vsc-statusbar-bg); color: var(--vsc-statusbar-fg);"
	>
		<div class="flex items-center gap-3 overflow-hidden">
			<span class="flex items-center gap-1 font-mono">
				<svg class="h-3 w-3" viewBox="0 0 16 16" fill="currentColor">
					<path d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Z" />
				</svg>
				<span>{config.branch}</span>
			</span>

			<button
				type="button"
				class="truncate hover:underline"
				onclick={() => (settingsOpen = true)}
			>
				{#if syncState === "syncing"}
					↻ 同步中...
				{:else if syncState === "uploading"}
					↑ 上传附件中...
				{:else if authStatus.valid && authStatus.login}
					✓ @{authStatus.login}
				{:else if effectiveConfig.token.trim()}
					⚠ Token 验证失败
				{:else}
					○ 未登录（只读）
				{/if}
			</button>

			{#if activeTab}
				<span class="hidden sm:inline">
					{activeTabDirty ? "● 未提交（已暂存本地）" : "✓ 已同步"}
				</span>
			{/if}
			{#if stagedAssetCount > 0}
				<span class="hidden md:inline">
					· {stagedAssetCount} 个资源待合并提交
				</span>
			{/if}
		</div>

		<div class="flex shrink-0 items-center gap-3 font-mono">
			{#if activeTab}
				<span>
					Ln {cursorPos.lineNumber}, Col {cursorPos.column}
					{#if cursorPos.selectionLength > 0}
						({cursorPos.selectionLength} 已选)
					{/if}
				</span>
				<span class="hidden sm:inline">{activeStats.words} 字</span>
			{/if}
			<span class="hidden md:inline">UTF-8</span>
			<span class="hidden md:inline">Markdown</span>
		</div>
	</footer>

	<!-- SETTINGS MODAL -->
	<SettingsModal
		open={settingsOpen}
		{config}
		{prefs}
		draftCount={draftCount + stagedAssetCount}
		{oauthLogin}
		onclose={() => (settingsOpen = false)}
		onsave={handleSaveSettings}
		oncleardrafts={handleClearAllDrafts}
		onoauthlogout={handleOAuthLogout}
	/>

	<!-- COMMIT MODAL -->
	<CommitModal
		open={commitModalOpen}
		tab={activeTab}
		tabDirty={activeTabDirty}
		stagedAssets={stagedAssetList}
		branch={config.branch}
		repoFullName={`${config.owner}/${config.repo}`}
		{committing}
		onclose={() => (commitModalOpen = false)}
		oncommit={executeCommit}
		onunstageasset={unstageAsset}
	/>

	<!-- DELETE CONFIRMATION MODAL -->
	{#if deleteTarget}
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div
			class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
			role="dialog"
			aria-modal="true"
			tabindex="-1"
			onkeydown={(e) => {
				if (e.key === "Escape" && !deleting) deleteTarget = null;
			}}
			onclick={(e) => {
				if (e.target === e.currentTarget && !deleting) deleteTarget = null;
			}}
		>
			<div
				class="w-full max-w-sm rounded-lg border p-5 shadow-2xl"
				style="background: var(--vsc-sidebar); border-color: var(--vsc-border); color: var(--vsc-text);"
			>
				<h3 class="text-sm font-semibold" style="color: var(--vsc-text-strong);">
					确认删除文件？
				</h3>
				<p class="mt-2 text-xs leading-relaxed" style="color: var(--vsc-muted);">
					{#if deleteTarget.isNew}
						将删除尚未推送的本地新建草稿 <code class="font-mono">{deleteTarget.name}</code>，此操作无法撤销。
					{:else}
						将从 <code class="font-mono">{config.branch}</code> 分支删除
						<code class="font-mono">{deleteTarget.path}</code>。
					{/if}
				</p>
				<div class="mt-4 flex justify-end gap-2">
					<button
						type="button"
						disabled={deleting}
						class="rounded border px-3 py-1.5 text-xs"
						style="border-color: var(--vsc-border); color: var(--vsc-text);"
						onclick={() => (deleteTarget = null)}
					>
						取消
					</button>
					<button
						type="button"
						disabled={deleting}
						class="rounded px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
						style="background: var(--vsc-danger);"
						onclick={confirmDeleteFile}
					>
						{deleting ? "正在删除..." : "确认删除"}
					</button>
				</div>
			</div>
		</div>
	{/if}

	<!-- TOAST NOTIFICATIONS -->
	{#if toasts.length > 0}
		<div class="pointer-events-none fixed bottom-9 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
			{#each toasts as toast (toast.id)}
				<div
					class="pointer-events-auto flex items-start justify-between gap-2 rounded-md border px-3 py-2.5 text-xs shadow-lg"
					style="background: var(--vsc-sidebar); border-color: {toast.type === 'error'
						? 'var(--vsc-danger)'
						: toast.type === 'success'
							? 'var(--vsc-success)'
							: toast.type === 'warning'
								? 'var(--vsc-warning)'
								: 'var(--vsc-accent-border)'}; color: var(--vsc-text-strong);"
				>
					<span class="leading-relaxed">{toast.message}</span>
					<button
						type="button"
						class="shrink-0 opacity-60 hover:opacity-100"
						onclick={() => dismissToast(toast.id)}
					>
						✕
					</button>
				</div>
			{/each}
		</div>
	{/if}
</div>
