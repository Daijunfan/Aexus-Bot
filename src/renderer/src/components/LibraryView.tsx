import '../styles/library-native.css';
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { assetTitle } from '../../../shared/asset-presentation';
import type { AssetNode, AssetTree } from '../../../shared/asset-schema';
import type { ChannelView } from '../../../shared/channels';
import type { ChatGroupView } from '../../../shared/chat-groups';
import type { HubNavigationIntent } from '../../../shared/hub-entity';
import type { LibraryAgentAction, LibraryAgentTask } from '../../../shared/library-agent';
import type { LibraryItemOrder, LibraryOrderSection, ReaderPaperTone } from '../../../shared/preferences';
import type {
  LibraryDomainSummary,
  LibraryFileHighlight,
  LibraryOverview as OverviewData,
  LibrarySearchDomain,
  LibrarySearchItem,
  LibrarySearchResponse,
} from '../../../shared/library-api';
import type { CloudHost } from '../../../shared/remote';
import type { Store } from '../../../shared/types';
import type { ViewState } from '../../../shared/view';
import { api } from '../api';
import { askBotWithContext } from '../chat/askBotWithContext';
import { pushEntityToMission } from '../chat/saveToMission';
import {
  consumeHubRouteTarget,
  recordHubHistoryLocation,
  registerHubContextActions,
  useHubRouteTarget,
} from '../navigation/hubActivityStore';
import { openHubEntity } from '../navigation/hubRouter';
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../chat/telegramRipple';
import { interfaceLanguage } from '../i18n';
import { LibraryDropOverlay } from '../library/LibraryDropOverlay';
import {
  LibraryBotActivityDock,
  LibraryBotComposerPopover,
  type LibraryBotComposerRequest,
  LibrarySelectionBotBar,
  type LibrarySelectionTarget,
  useLibraryAgentTasks,
} from '../library/LibraryBotBridge';
import type { LibraryListTableHandle } from '../library/LibraryListTable';
import { LibraryModals } from '../library/LibraryModals';
import { LibrarySearchResults, type LibrarySearchResultsHandle } from '../library/LibrarySearchResults';
import type { LibraryShelfGridHandle } from '../library/LibraryShelfGrid';
import { LibraryShelfStage, type SavedClipItem } from '../library/LibraryShelfStage';
import { LibrarySidebar } from '../library/LibrarySidebar';
import { emitAmbientFeedback } from '../chat/ambientFeedback';
import { LibraryTopbar } from '../library/LibraryTopbar';
import {
  clearLibraryWorkspaceCaches,
  entriesShallowEqual,
  fetchLibraryCatalog,
  folderCacheKey,
  invalidateLibraryAssetRoot,
  invalidateLibraryChannelFolders,
  invalidateLibraryFolderCache,
  invalidateLibraryHostFolders,
  loadLibraryPrefs,
  peekLibraryCatalogCache,
  peekLibraryFolderCache,
  saveLibraryPrefs,
  setLibraryFolderCache,
} from '../library/libraryCache';
import {
  createStudySetMutation,
  importReaderFilesMutation,
  openStudySetExportMutation,
  renameStudySetMutation,
  submitAddBookMutation,
  submitFolderDialogMutation,
  submitWebImportMutation,
  trashNodeMutation,
  trashStudySetMutation,
  uploadToCurrentFolderMutation,
  type MutationDeps,
} from '../library/libraryMutations';
import { lt, useI18n } from '../library/libraryText';
import {
  defaultSortDir,
  type AccessDialogState,
  type AddBookModalState,
  type FolderDialogState,
  type FolderSort,
  type FolderSortDir,
  type HostModalState,
  type LibraryViewMode,
  type PageHeaderInfo,
  type StudySetRenameState,
} from '../library/libraryTypes';
import {
  CATALOG_CHANNELS,
  employeeMatchesFolderName,
  englishCount,
  findNodeInTree,
  localizedCrumbLabel,
  sessionSignature,
  sortCardsByOrder,
  type Action,
  type Crumb,
  type InspectTarget,
  type ShelfFolderCard,
  type StudySetSummary,
} from '../library/libraryViewModel';
import type { StudioTarget } from '../library/NativeStudyStudio';
export type { StudioTarget };

export function parseReaderJumpTarget(
  raw: unknown,
  jumpSeq: number,
): StudioTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const documentId =
    typeof rec.documentId === 'string' && rec.documentId.trim() ? rec.documentId.trim() : undefined;
  const studySetId =
    typeof rec.studySetId === 'string' && rec.studySetId.trim() ? rec.studySetId.trim() : undefined;
  const cardId =
    typeof rec.cardId === 'string' && rec.cardId.trim() ? rec.cardId.trim() : undefined;
  const rawPath =
    typeof rec.path === 'string' && rec.path.trim()
      ? rec.path.trim()
      : typeof rec.assetPath === 'string' && rec.assetPath.trim()
        ? rec.assetPath.trim()
        : undefined;
  const page =
    typeof rec.page === 'number' && Number.isFinite(rec.page) && rec.page >= 1
      ? Math.floor(rec.page)
      : undefined;
  const quote =
    typeof rec.quote === 'string' && rec.quote.trim() ? rec.quote.trim() : undefined;
  const openCoRead = rec.openCoRead === true;
  if (!documentId && !studySetId && !cardId && !rawPath) return null;
  return {
    ...(documentId ? { documentId } : {}),
    ...(studySetId ? { studySetId } : {}),
    ...(cardId ? { cardId } : {}),
    ...(rawPath ? { path: rawPath } : {}),
    ...(page !== undefined ? { page } : {}),
    ...(quote ? { quote } : {}),
    ...(openCoRead ? { openCoRead: true } : {}),
    jumpSeq,
  };
}

export function isAssetNodeJump(target: StudioTarget | null | undefined): boolean {
  return Boolean(
    target?.path &&
      target.path.includes('|') &&
      !target.documentId &&
      !target.studySetId &&
      !target.cardId,
  );
}

function safeDecodeAssetRelPath(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}
import {
  consumePendingLibraryFolderJump,
  consumePendingLibraryNavigationIntent,
  consumePendingLibrarySearchHit,
  HUB_NAVIGATION_INTENT_EVENT,
  LIBRARY_OPEN_FOLDER_EVENT,
  LIBRARY_OPEN_HIT_EVENT,
  type LibraryFolderJumpDetail,
} from '../library/openChannelInLibrary';
import { openAssetNodeTarget, openSearchHitTarget, type OpenTargetDeps } from '../library/resolveOpenTarget';
import { READER_TARGET_JUMP_EVENT } from '../chat/MessageVisualCard';
import { activeDialog } from '../office/useDialogFocus';

const loadNativeStudyStudio = () =>
  import('../library/NativeStudyStudio').then((m) => ({ default: m.NativeStudyStudio }));
const NativeStudyStudio = lazy(loadNativeStudyStudio);
const LibraryFileInspector = lazy(() =>
  import('../library/LibraryFileInspector').then((m) => ({ default: m.LibraryFileInspector })),
);

function consumePendingTargetFolder(): { folderId: string; label?: string } | null {
  const pendingIntent = consumePendingLibraryNavigationIntent();
  if (pendingIntent?.entityRef.kind === 'library') {
    const ref = pendingIntent.entityRef;
    const folderId =
      ref.folderId ||
      (ref.section === 'saved-clips'
        ? 'saved-clips'
        : ref.section === 'reader'
          ? 'study-sets'
          : ref.section === 'overview'
            ? 'root'
            : undefined);
    if (folderId) {
      return { folderId, label: ref.title };
    }
  }
  return consumePendingLibraryFolderJump();
}

function studySetsEqual(a: StudySetSummary[], b: StudySetSummary[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].title !== b[i].title ||
      a[i].cardCount !== b[i].cardCount ||
      a[i].documentCount !== b[i].documentCount ||
      a[i].dueCount !== b[i].dueCount ||
      a[i].revision !== b[i].revision
    ) {
      return false;
    }
  }
  return true;
}

function cloudHostsEqual(a: CloudHost[], b: CloudHost[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].name !== b[i].name ||
      a[i].host !== b[i].host ||
      a[i].defaultDirectory !== b[i].defaultDirectory ||
      a[i].status?.connected !== b[i].status?.connected
    ) {
      return false;
    }
  }
  return true;
}

function stringListEqual(a?: readonly string[], b?: readonly string[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function libraryItemOrderEqual(a?: LibraryItemOrder, b?: LibraryItemOrder): boolean {
  if (a === b) return true;
  return (
    stringListEqual(a?.workspaces, b?.workspaces) &&
    stringListEqual(a?.messages, b?.messages)
  );
}

function librarySessionsKey(sessions: Store['sessions']): string {
  return sessions
    .filter((s) => !s.deleting)
    .map(
      (s) =>
        `${s.id}:${s.title}:${s.avatar ?? ''}:${s.color ?? ''}:${s.cwd ?? ''}:${s.managementRole ?? ''}:${s.engine}:${s.workspaceMode ?? ''}:${s.hostId ?? ''}:${s.initialization?.status ?? ''}`,
    )
    .join('\n');
}

type LibraryViewProps = {
  store: Store;
  view: ViewState;
  act: Action;
  active?: boolean;
  navigationIntent?: HubNavigationIntent | null;
};

const LibraryViewInner = memo(function LibraryViewInner({
  store,
  view,
  act,
  active = true,
  navigationIntent = null,
  lang,
}: LibraryViewProps & { lang: ReturnType<typeof interfaceLanguage> }) {

  const initialPrefs = useMemo(() => loadLibraryPrefs(), []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(initialPrefs.sidebarCollapsed);
  const [messagesSectionSignal, setMessagesSectionSignal] = useState(0);
  const [quickLook, setQuickLook] = useState<{ files: AssetNode[]; initialIndex: number } | null>(null);

  const initialPendingTarget = useRef<{ folderId: string; label?: string } | null>(null);
  if (initialPendingTarget.current === null && active) {
    initialPendingTarget.current = consumePendingTargetFolder();
  }
  const initialFolder = initialPendingTarget.current?.folderId
    ? initialPendingTarget.current.folderId
    : view.libraryHostId
      ? `host:${view.libraryHostId}`
      : view.librarySection === 'hosts'
        ? 'hosts'
        : 'root';
  const initialFolderLabel =
    initialPendingTarget.current?.label ||
    (initialFolder === 'hosts' ? lt('Cloud Hosts', '云主机') : initialFolder);
  const [history, setHistory] = useState<{ stack: Crumb[][]; index: number }>(() => ({
    stack: [
      initialFolder === 'root'
        ? [{ id: 'root', label: lt('All Spaces', '全部空间') }]
        : [
            { id: 'root', label: lt('All Spaces', '全部空间') },
            { id: initialFolder, label: initialFolderLabel },
          ],
    ],
    index: 0,
  }));

  const currentTrail = history.stack[history.index] ?? [{ id: 'root', label: lt('All Spaces', '全部空间') }];
  const currentCrumb = currentTrail[currentTrail.length - 1] ?? { id: 'root', label: lt('All Spaces', '全部空间') };
  const currentFolderId = currentCrumb.id;
  const isRootCategory =
    currentFolderId === 'root' || currentFolderId === 'study-sets' || currentFolderId === 'hosts';

  const [viewMode, setViewMode] = useState<LibraryViewMode>(initialPrefs.viewMode);
  const [folderSort, setFolderSort] = useState<FolderSort>(initialPrefs.folderSort);
  const [folderSortDir, setFolderSortDir] = useState<FolderSortDir>(initialPrefs.folderSortDir);
  const [showHidden, setShowHidden] = useState<boolean>(initialPrefs.showHidden);

  const handleViewModeChange = useCallback((mode: LibraryViewMode) => {
    setViewMode(mode);
    saveLibraryPrefs({ viewMode: mode });
  }, []);
  const handleFolderSortChange = useCallback((sort: FolderSort) => {
    const dir = defaultSortDir(sort);
    setFolderSort(sort);
    setFolderSortDir(dir);
    saveLibraryPrefs({ folderSort: sort, folderSortDir: dir });
  }, []);
  const handleHeaderSort = useCallback(
    (sort: FolderSort) => {
      if (sort === folderSort) {
        const nextDir: FolderSortDir = folderSortDir === 'asc' ? 'desc' : 'asc';
        setFolderSortDir(nextDir);
        saveLibraryPrefs({ folderSortDir: nextDir });
        return;
      }
      const nextDir = defaultSortDir(sort);
      setFolderSort(sort);
      setFolderSortDir(nextDir);
      saveLibraryPrefs({ folderSort: sort, folderSortDir: nextDir });
    },
    [folderSort, folderSortDir],
  );
  const handleShowHiddenChange = useCallback((hidden: boolean) => {
    setShowHidden(hidden);
    saveLibraryPrefs({ showHidden: hidden });
  }, []);

  const readerJumpSeqRef = useRef(0);
  const [studioTarget, setStudioTarget] = useState<StudioTarget | null>(() => {
    if (view.readerDocumentId || view.readerWorkspace || view.librarySection === 'reader') {
      return {
        workspace: view.readerWorkspace,
        documentId: view.readerDocumentId,
        ...(view.readerWorkspace ? { singlePane: true } : {}),
      };
    }
    return null;
  });
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const studioDataSyncTimerRef = useRef(0);
  useEffect(
    () => () => {
      if (studioDataSyncTimerRef.current) window.clearTimeout(studioDataSyncTimerRef.current);
    },
    [],
  );

  const [assetsTree, setAssetsTree] = useState<AssetTree | null>(() => peekLibraryCatalogCache()?.tree ?? null);
  const [studySets, setStudySets] = useState<StudySetSummary[]>(() => peekLibraryCatalogCache()?.studySets ?? []);
  const [cloudHosts, setCloudHosts] = useState<CloudHost[]>(() => peekLibraryCatalogCache()?.cloudHosts ?? []);
  const hostsRequestedRef = useRef<boolean>(false);
  const [savedClips, setSavedClips] = useState<SavedClipItem[]>([]);
  const [savedClipsLoading, setSavedClipsLoading] = useState(false);
  const [chatGroups, setChatGroups] = useState<ChatGroupView[]>(() => peekLibraryCatalogCache()?.chatGroups ?? []);
  const [channels, setChannels] = useState<ChannelView[]>(() => peekLibraryCatalogCache()?.channels ?? []);
  const [localItemOrder, setLocalItemOrder] = useState<LibraryItemOrder | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);

  const cloudHostsRef = useRef(cloudHosts);
  cloudHostsRef.current = cloudHosts;

  useEffect(() => {
    setLocalItemOrder(null);
  }, [store.preferences?.libraryItemOrder]);

  const currentFolderCacheKey = folderCacheKey(currentFolderId, folderSort, showHidden);
  const [folderState, setFolderState] = useState<{
    key: string;
    entries: AssetNode[];
    nextOffset: number | null;
  }>(() => {
    const cached = !isRootCategory
      ? peekLibraryFolderCache(currentFolderId, folderSort, showHidden)
      : null;
    return cached
      ? { key: cached.key, entries: cached.entries, nextOffset: cached.nextOffset }
      : { key: '', entries: [], nextOffset: null };
  });

  const cachedFolder =
    !isRootCategory && folderState.key !== currentFolderCacheKey
      ? peekLibraryFolderCache(currentFolderId, folderSort, showHidden)
      : null;
  const sameFolderFallback = useMemo(() => {
    if (
      isRootCategory ||
      cachedFolder ||
      folderState.key === currentFolderCacheKey ||
      folderState.entries.length === 0 ||
      !folderState.key.startsWith(`${currentFolderId}::`)
    ) {
      return false;
    }
    const suffix = folderState.key.slice(currentFolderId.length + 2);
    return /^(name|modified|size)::(0|1)$/.test(suffix);
  }, [
    isRootCategory,
    cachedFolder,
    folderState.key,
    folderState.entries.length,
    currentFolderCacheKey,
    currentFolderId,
  ]);
  const folderEntries = isRootCategory
    ? []
    : folderState.key === currentFolderCacheKey
      ? folderState.entries
      : (cachedFolder?.entries ?? (sameFolderFallback ? folderState.entries : []));
  const sortedFolderEntries = useMemo(() => {
    if (folderEntries.length <= 1) {
      return folderEntries;
    }
    if (!sameFolderFallback && folderSortDir === defaultSortDir(folderSort)) {
      return folderEntries;
    }
    const sign = folderSortDir === 'asc' ? 1 : -1;
    return [...folderEntries].sort((a, b) => {
      const dirDiff = Number(Boolean(b.directory)) - Number(Boolean(a.directory));
      if (dirDiff !== 0) return dirDiff;
      if (folderSort === 'size') {
        const diff = (a.bytes ?? 0) - (b.bytes ?? 0);
        if (diff !== 0) return diff * sign;
      } else if (folderSort === 'modified') {
        const diff = (a.modifiedAt ?? 0) - (b.modifiedAt ?? 0);
        if (diff !== 0) return diff * sign;
      } else {
        return a.name.localeCompare(b.name) * sign;
      }
      return a.name.localeCompare(b.name);
    });
  }, [folderEntries, folderSort, folderSortDir, sameFolderFallback]);
  const folderNextOffset = isRootCategory
    ? null
    : folderState.key === currentFolderCacheKey
      ? folderState.nextOffset
      : (cachedFolder?.nextOffset ?? (sameFolderFallback ? folderState.nextOffset : null));

  const [folderLoading, setFolderLoading] = useState(false);
  const [folderLoadingMore, setFolderLoadingMore] = useState(false);
  const [folderError, setFolderError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const folderReqSeqRef = useRef(0);

  const [searchQuery, setSearchQuery] = useState(view.libraryQuery ?? '');
  const [searchDomain, setSearchDomain] = useState<'all' | LibrarySearchDomain>('all');
  const [searchResult, setSearchResult] = useState<LibrarySearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchResultsRef = useRef<LibrarySearchResultsHandle>(null);

  const [hostModal, setHostModal] = useState<HostModalState>({ open: false });
  const [storageModalOpen, setStorageModalOpen] = useState(false);
  const [accessDialog, setAccessDialog] = useState<AccessDialogState>(null);
  const [studySetCreateOpen, setStudySetCreateOpen] = useState(false);
  const [folderDialog, setFolderDialog] = useState<FolderDialogState>(null);
  const [studySetRename, setStudySetRename] = useState<StudySetRenameState>(null);
  const [studySetExport, setStudySetExport] = useState<any | null>(null);
  const [addBookModal, setAddBookModal] = useState<AddBookModalState>(null);
  const [webImportOpen, setWebImportOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const readerImportInputRef = useRef<HTMLInputElement>(null);
  const shelfScrollRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const shelfGridRef = useRef<LibraryShelfGridHandle>(null);
  const listTableRef = useRef<LibraryListTableHandle>(null);
  const shelfScrollMapRef = useRef<Map<string, number>>(new Map());
  const pendingScrollRestoreRef = useRef<'reset' | 'restore'>('reset');
  const lastFolderNavAtRef = useRef(0);
  const openingAssetRef = useRef<string | null>(null);
  const openingReleaseTimerRef = useRef<number>(0);
  const openSeqRef = useRef(0);

  useEffect(
    () => () => {
      if (openingReleaseTimerRef.current) window.clearTimeout(openingReleaseTimerRef.current);
    },
    [],
  );

  const showToast = useCallback((text: string, undo?: () => void) => {
    emitAmbientFeedback({
      source: 'library',
      tone: undo ? 'info' : 'success',
      icon: undo ? 'history' : 'check',
      label: text,
      durationMs: undo ? 5200 : 3200,
      queue: true,
      ...(undo ? { action: { label: lt('Undo', '撤销'), onClick: undo } } : {}),
    });
  }, []);

  const storeRef = useRef(store);
  storeRef.current = store;
  const lastSessionSignatureRef = useRef('');
  const catalogEventTimerRef = useRef(0);
  const pendingCatalogChannelsRef = useRef<Set<string>>(new Set());
  const activeRef = useRef(active);
  activeRef.current = active;
  const currentFolderIdRef = useRef(currentFolderId);
  currentFolderIdRef.current = currentFolderId;
  const loadCurrentFolderRef = useRef<() => Promise<void>>(async () => {});

  const applyCatalogSnapshot = useCallback(
    (snap: {
      tree: AssetTree | null;
      studySets: StudySetSummary[];
      cloudHosts: CloudHost[];
      chatGroups: ChatGroupView[];
      channels: ChannelView[];
    }) => {
      if (snap.tree) setAssetsTree((prev) => (prev === snap.tree ? prev : snap.tree));
      setStudySets((prev) => (studySetsEqual(prev, snap.studySets) ? prev : snap.studySets));
      setCloudHosts((prev) => (cloudHostsEqual(prev, snap.cloudHosts) ? prev : snap.cloudHosts));
      setChatGroups(snap.chatGroups);
      setChannels(snap.channels);
    },
    [],
  );

  const refreshCatalogs = useCallback(
    async (force = true) => {
      const snap = await fetchLibraryCatalog(force, applyCatalogSnapshot);
      applyCatalogSnapshot(snap);
      lastSessionSignatureRef.current = sessionSignature(storeRef.current.sessions);
    },
    [applyCatalogSnapshot],
  );

  const loadOverview = useCallback(async (refresh?: boolean) => {
    try {
      const ov = await api.call<OverviewData>('library.overview', refresh ? { refresh: true } : {});
      if (ov) setOverview(ov);
    } catch {
      /* Overview is supplementary; the shelf renders without it. */
    }
  }, []);

  useEffect(() => {
    if (active) return;
    setStudySetCreateOpen(false);
    setFolderDialog(null);
    setStudySetRename(null);
    setAddBookModal(null);
    setWebImportOpen(false);
    setStudySetExport(null);
    setHostModal((prev) => (prev.open || prev.host !== undefined ? { open: false } : prev));
    setStorageModalOpen(false);
    setAccessDialog(null);
    setQuickLook(null);
    setShelfBotComposer(null);
  }, [active]);

  const refreshCatalogChannels = useCallback(async (eventChannels: Set<string>) => {
    if (!activeRef.current) return;
    const wantsTree =
      eventChannels.has('reader:changed') ||
      eventChannels.has('store:changed') ||
      eventChannels.has('access:changed') ||
      eventChannels.has('conversation:files-changed') ||
      eventChannels.has('chat:changed') ||
      eventChannels.has('channel:changed');
    const wantsSets = eventChannels.has('reader:changed');
    const wantsHosts =
      eventChannels.has('hosts:changed') ||
      eventChannels.has('host:health') ||
      ((hostsRequestedRef.current || currentFolderId === 'hosts' || currentFolderId.startsWith('host:')) &&
        (eventChannels.has('store:changed') || eventChannels.has('access:changed')));
    const wantsGroups =
      eventChannels.has('chat:changed') ||
      eventChannels.has('store:changed') ||
      eventChannels.has('access:changed');
    const wantsChannelViews =
      eventChannels.has('channel:changed') ||
      eventChannels.has('access:changed');
    if (!wantsTree && !wantsSets && !wantsHosts && !wantsGroups && !wantsChannelViews) return;

    const storeOnly =
      eventChannels.has('store:changed') &&
      !eventChannels.has('reader:changed') &&
      !eventChannels.has('access:changed') &&
      !eventChannels.has('hosts:changed') &&
      !eventChannels.has('host:health') &&
      !eventChannels.has('conversation:files-changed') &&
      !eventChannels.has('chat:changed') &&
      !eventChannels.has('channel:changed');
    if (storeOnly) {
      const next = sessionSignature(storeRef.current.sessions);
      if (next === lastSessionSignatureRef.current) return;
      lastSessionSignatureRef.current = next;
    }

    const tasks: Promise<unknown>[] = [];
    if (wantsTree) {
      tasks.push(
        api
          .call<AssetTree>('assets.tree', {})
          .then((tree) => {
            if (tree) setAssetsTree((prev) => (prev === tree ? prev : tree));
          })
          .catch(() => {}),
      );
    }
    if (wantsSets) {
      tasks.push(
        api
          .call<{ sets?: StudySetSummary[]; studySets?: StudySetSummary[] }>('reader.call', {
            method: 'study.list',
            params: {},
          })
          .then((res) => {
            const nextSets = (res?.sets ?? res?.studySets ?? []).filter((s) => !s.deletedAt);
            setStudySets((prev) => (studySetsEqual(prev, nextSets) ? prev : nextSets));
          })
          .catch(() => {}),
      );
    }
    if (wantsHosts) {
      tasks.push(
        api
          .call<CloudHost[]>('host.list', {})
          .then((hosts) => {
            const nextHosts = Array.isArray(hosts) ? hosts : [];
            setCloudHosts((prev) => (cloudHostsEqual(prev, nextHosts) ? prev : nextHosts));
          })
          .catch(() => {}),
      );
    }
    if (wantsGroups) {
      tasks.push(
        api
          .call<ChatGroupView[]>('chat.list', {})
          .then((groups) => {
            if (Array.isArray(groups)) setChatGroups(groups);
          })
          .catch(() => {}),
      );
    }
    if (wantsChannelViews) {
      tasks.push(
        api
          .call<ChannelView[]>('channel.list', {})
          .then((items) => {
            if (Array.isArray(items)) setChannels(items);
          })
          .catch(() => {}),
      );
    }
    await Promise.all(tasks);
  }, []);

  useEffect(() => {
    void refreshCatalogs(false);
    const overviewTimer = window.setTimeout(() => {
      void loadOverview();
    }, 500);
    const flushPendingCatalogs = () => {
      if (!activeRef.current || !pendingCatalogChannelsRef.current.size) return;
      const channels = new Set(pendingCatalogChannelsRef.current);
      pendingCatalogChannelsRef.current.clear();
      void refreshCatalogChannels(channels);
    };
    const off = api.onEvent((e) => {
      if (e.channel === 'channel:changed' && !['channels', 'posts', 'sources'].includes(e.payload?.kind)) {
        return;
      }
      if (!CATALOG_CHANNELS.includes(e.channel)) return;

      if (e.channel === 'conversation:files-changed' && typeof e.payload?.conversation === 'string') {
        invalidateLibraryAssetRoot(e.payload.conversation);
      } else if (e.channel === 'reader:changed') {
        invalidateLibraryAssetRoot('reader:library');
      } else if (e.channel === 'channel:changed') {
        invalidateLibraryChannelFolders();
      } else if (e.channel === 'hosts:changed') {
        invalidateLibraryHostFolders();
        clearLibraryWorkspaceCaches();
      } else if (e.channel === 'access:changed') {
        invalidateLibraryFolderCache();
        clearLibraryWorkspaceCaches();
      } else if (e.channel === 'store:changed') {
        const nextSig = sessionSignature(storeRef.current.sessions);
        if (nextSig !== lastSessionSignatureRef.current) {
          invalidateLibraryFolderCache();
          clearLibraryWorkspaceCaches();
        }
      }

      if (
        e.channel === 'conversation:files-changed' &&
        activeRef.current &&
        typeof e.payload?.conversation === 'string' &&
        currentFolderIdRef.current.split('|')[0] === e.payload.conversation
      ) {
        void loadCurrentFolderRef.current();
      }
      pendingCatalogChannelsRef.current.add(e.channel);
      if (catalogEventTimerRef.current) return;
      catalogEventTimerRef.current = window.setTimeout(() => {
        catalogEventTimerRef.current = 0;
        flushPendingCatalogs();
      }, 250);
    });
    return () => {
      off();
      window.clearTimeout(overviewTimer);
      if (catalogEventTimerRef.current) {
        window.clearTimeout(catalogEventTimerRef.current);
        catalogEventTimerRef.current = 0;
      }
    };
  }, [loadOverview, refreshCatalogChannels, refreshCatalogs]);

  useEffect(() => {
    if (!active || !pendingCatalogChannelsRef.current.size) return;
    const channels = new Set(pendingCatalogChannelsRef.current);
    pendingCatalogChannelsRef.current.clear();
    void refreshCatalogChannels(channels);
  }, [active, refreshCatalogChannels]);

  useEffect(() => {
    if (storageModalOpen) void loadOverview();
  }, [storageModalOpen, loadOverview]);

  const handleExpandHosts = useCallback(() => {
    if (hostsRequestedRef.current) return;
    hostsRequestedRef.current = true;
    void api
      .call<CloudHost[]>('host.list', {})
      .then((hosts) => {
        const nextHosts = Array.isArray(hosts) ? hosts : [];
        setCloudHosts((prev) => (cloudHostsEqual(prev, nextHosts) ? prev : nextHosts));
      })
      .catch(() => {});
  }, []);

  const loadSavedClips = useCallback(async () => {
    setSavedClipsLoading(true);
    try {
      const res = await api.call<any>('messenger.search', { filter: 'saved', limit: 120 });
      const rawItems: any[] = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : Array.isArray(res?.results) ? res.results : [];
      const mapped: SavedClipItem[] = rawItems
        .filter((item) => item && typeof item === 'object')
        .map((item, idx) => {
          const conversation = String(item.conversation ?? (item.channelId ? `channel:${item.channelId}` : item.chatId ? `group:${item.chatId}` : item.employeeId ? `employee:${item.employeeId}` : 'inbox'));
          const title = String(item.title || item.conversationTitle || item.channelName || item.sender || lt('Saved Clip', '收藏情报'));
          const snippet = String(item.text || item.snippet || item.body || item.preview || '').trim();
          const channelId = typeof item.channelId === 'string' ? item.channelId : conversation.startsWith('channel:') ? conversation.slice(8) : undefined;
          const rawTags: string[] = Array.isArray(item.tags)
            ? item.tags.filter((t: unknown): t is string => typeof t === 'string' && t.trim().length > 0)
            : [];
          const hashtagMatches = snippet.match(/#([\p{L}\p{N}_-]{2,28})/gu) ?? [];
          const mergedTags = Array.from(
            new Set([
              ...rawTags,
              ...hashtagMatches.map((h) => h.slice(1)),
            ]),
          ).slice(0, 8);
          return {
            id: String(item.id ?? item.messageId ?? `clip-${idx}`),
            conversation,
            title,
            snippet: snippet || title,
            author: typeof item.author === 'string' ? item.author : typeof item.sender === 'string' ? item.sender : undefined,
            time: typeof item.time === 'number' ? item.time : typeof item.createdAt === 'number' ? item.createdAt : undefined,
            url: typeof item.url === 'string' ? item.url : undefined,
            channelId,
            channelName: typeof item.channelName === 'string' ? item.channelName : typeof item.sourceName === 'string' ? item.sourceName : undefined,
            channelAvatar: item.channelAvatar && typeof item.channelAvatar === 'object' ? item.channelAvatar : undefined,
            platform: typeof item.plugin === 'string' ? item.plugin : typeof item.platform === 'string' ? item.platform : undefined,
            tags: mergedTags.length > 0 ? mergedTags : undefined,
            read: typeof item.read === 'boolean' ? item.read : undefined,
          };
        });
      setSavedClips(mapped);
    } catch {
      setSavedClips([]);
    } finally {
      setSavedClipsLoading(false);
    }
  }, []);

  const handleOpenSavedClip = useCallback((clip: { id: string; conversation: string; title: string; channelId?: string }) => {
    void openHubEntity({
      kind: 'chat',
      conversation: clip.conversation,
      messageId: clip.id,
      ...(clip.channelId ? { channelId: clip.channelId } : {}),
      title: clip.title,
    });
  }, []);

  const handlePushSavedClipToMission = useCallback((clip: { id: string; conversation: string; title: string; snippet: string; author?: string; url?: string; channelId?: string }) => {
    void pushEntityToMission({
      title: clip.title,
      authorName: clip.author,
      snippet: clip.snippet,
      externalUrl: clip.url,
      sourceRef: {
        kind: 'chat',
        conversation: clip.conversation,
        messageId: clip.id,
        ...(clip.channelId ? { channelId: clip.channelId } : {}),
        title: clip.title,
      },
    }).catch(() => {});
  }, []);

  const handleAskBotSavedClip = useCallback((clip: { id: string; conversation: string; title: string; snippet: string; url?: string; channelId?: string }) => {
    void askBotWithContext({
      title: clip.title,
      text: clip.snippet,
      url: clip.url,
      sessions: storeRef.current.sessions,
      sourceRef: {
        kind: 'chat',
        conversation: clip.conversation,
        messageId: clip.id,
        ...(clip.channelId ? { channelId: clip.channelId } : {}),
        title: clip.title,
      },
    }).catch(() => {});
  }, []);

  const handlePushToMissionEntry = useCallback((entry: AssetNode) => {
    const anyEntry = entry as AssetNode & { relativePath?: string; path?: string; preview?: string };
    const title = entry.label || entry.name || entry.id || lt('Library Item', '馆藏条目');
    if (entry.directory) {
      void pushEntityToMission({
        title,
        snippet: anyEntry.preview || entry.location?.path || title,
        sourceRef: {
          kind: 'library',
          section: 'files',
          folderId: entry.id,
          title,
        },
      }).catch(() => {});
      return;
    }
    const isReaderLib =
      entry.location?.asset === 'reader:library' || entry.id.startsWith('reader:library|');
    const assetPath = isReaderLib
      ? entry.location?.path || decodeURIComponent(entry.id.slice('reader:library|'.length))
      : entry.id || entry.location?.path || anyEntry.relativePath || anyEntry.path || title;
    void pushEntityToMission({
      title,
      snippet: anyEntry.preview || entry.location?.path || assetPath || title,
      sourceRef: {
        kind: 'reader',
        assetPath,
        title,
      },
    }).catch(() => {});
  }, []);

  const handlePushSelectionTargetToMission = useCallback((target: any) => {
    const title = String(target?.title || target?.name || lt('Library Item', '馆藏条目'));
    const snippet = String(target?.subtitle || target?.path || title);
    void pushEntityToMission({
      title,
      snippet,
      sourceRef:
        target?.kind === 'study-set'
          ? { kind: 'reader', studySetId: String(target.studySetId || target.id), title }
          : { kind: 'reader', assetPath: String(target?.path || target?.id || title), title },
    }).catch(() => {});
  }, []);

  const loadCurrentFolder = useCallback(async () => {
    const seq = ++folderReqSeqRef.current;
    const cacheKey = folderCacheKey(currentFolderId, folderSort, showHidden);
    if (currentFolderId === 'saved-clips') {
      setFolderError('');
      setFolderLoading(false);
      setFolderLoadingMore(false);
      void loadSavedClips();
      return;
    }
    if (currentFolderId === 'root' || currentFolderId === 'study-sets' || currentFolderId === 'hosts') {
      if (currentFolderId === 'hosts') handleExpandHosts();
      setFolderError('');
      setFolderLoading(false);
      setFolderLoadingMore(false);
      return;
    }
    if (currentFolderId.startsWith('host:')) {
      const hostId = currentFolderId.split('|')[0].slice(5);
      const targetHost = cloudHostsRef.current.find((item) => item.id === hostId);
      if (targetHost?.vm?.access && targetHost.vm.access !== 'ssh') {
        setFolderState({ key: cacheKey, entries: [], nextOffset: null });
        setFolderLoading(false);
        setFolderLoadingMore(false);
        setFolderError(
          lt(
            `SSH file access is not enabled for "${targetHost.name}" (VM access: ${targetHost.vm.access}). Configure SSH credentials to browse files.`,
            `云主机「${targetHost.name}」尚未启用 SSH 文件访问（当前访问方式：${targetHost.vm.access}），请先完成 SSH 配置。`,
          ),
        );
        return;
      }
    }

    const cached = peekLibraryFolderCache(currentFolderId, folderSort, showHidden);
    if (cached) {
      setFolderState({ key: cached.key, entries: cached.entries, nextOffset: cached.nextOffset });
      setFolderLoading(false);
      setFolderLoadingMore(false);
      setFolderError('');
    } else {
      setFolderLoading(true);
      setFolderLoadingMore(false);
      setFolderError('');
    }

    try {
      const res = await api.call<{ entries: AssetNode[]; nextOffset?: number | null }>('assets.children', {
        id: currentFolderId,
        hidden: showHidden,
        sort: folderSort,
        limit: 500,
      });
      if (seq !== folderReqSeqRef.current) return;
      const nextEntries = res.entries ?? [];
      const nextOffset = typeof res.nextOffset === 'number' ? res.nextOffset : null;
      setLibraryFolderCache(currentFolderId, folderSort, showHidden, nextEntries, nextOffset);
      if (cached && entriesShallowEqual(cached.entries, nextEntries) && cached.nextOffset === nextOffset) {
        return;
      }
      setFolderState({ key: cacheKey, entries: nextEntries, nextOffset });
    } catch (err) {
      if (seq !== folderReqSeqRef.current) return;
      if (!cached) {
        setFolderError(err instanceof Error ? err.message : String(err));
        setFolderState({ key: cacheKey, entries: [], nextOffset: null });
      }
    } finally {
      if (seq === folderReqSeqRef.current) setFolderLoading(false);
    }
  }, [currentFolderId, folderSort, showHidden]);
  loadCurrentFolderRef.current = loadCurrentFolder;

  const loadMoreCurrentFolder = useCallback(async () => {
    if (folderLoading || folderLoadingMore || folderNextOffset === null) return;
    const seq = folderReqSeqRef.current;
    const offset = folderNextOffset;
    const cacheKey = folderCacheKey(currentFolderId, folderSort, showHidden);
    setFolderLoadingMore(true);
    setFolderError('');
    try {
      const res = await api.call<{ entries: AssetNode[]; nextOffset?: number | null }>('assets.children', {
        id: currentFolderId,
        hidden: showHidden,
        sort: folderSort,
        offset,
        limit: 500,
      });
      if (seq !== folderReqSeqRef.current) return;
      const appended = res.entries ?? [];
      const nextOffset = typeof res.nextOffset === 'number' ? res.nextOffset : null;
      setFolderState((prev) => {
        const merged = prev.key === cacheKey ? [...prev.entries, ...appended] : appended;
        setLibraryFolderCache(currentFolderId, folderSort, showHidden, merged, nextOffset);
        return { key: cacheKey, entries: merged, nextOffset };
      });
    } catch (err) {
      if (seq !== folderReqSeqRef.current) return;
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === folderReqSeqRef.current) setFolderLoadingMore(false);
    }
  }, [currentFolderId, folderLoading, folderLoadingMore, folderNextOffset, folderSort, showHidden]);

  useEffect(() => {
    if (!studioTarget && !inspectTarget && !isRootCategory) {
      void loadCurrentFolder();
    } else if (isRootCategory) {
      setFolderError('');
      setFolderLoading(false);
    }
  }, [loadCurrentFolder, studioTarget, inspectTarget, isRootCategory]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResult(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.call<LibrarySearchResponse>('library.search', {
          query: q,
          ...(searchDomain !== 'all' ? { domains: [searchDomain] } : {}),
          limit: 80,
        });
        if (!cancelled) setSearchResult(res);
      } catch {
        if (!cancelled) setSearchResult({ query: q, total: 0, countsByDomain: {} as any, indexing: false, items: [] });
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, searchDomain]);

  const modalOpen =
    studySetCreateOpen ||
    folderDialog !== null ||
    hostModal.open ||
    storageModalOpen ||
    accessDialog !== null ||
    studySetRename !== null ||
    addBookModal !== null ||
    webImportOpen ||
    studySetExport !== null ||
    quickLook !== null;
  const modalOpenRef = useRef(modalOpen);
  modalOpenRef.current = modalOpen;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (!activeRef.current || modalOpenRef.current || activeDialog()) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === '\\') {
        e.preventDefault();
        setSidebarCollapsed((prev) => {
          const next = !prev;
          saveLibraryPrefs({ sidebarCollapsed: next });
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const saveCurrentShelfScroll = useCallback(() => {
    const el =
      viewMode === 'list' && !isRootCategory ? listScrollRef.current : shelfScrollRef.current;
    if (el && !studioTarget && !inspectTarget && !searchQuery.trim()) {
      shelfScrollMapRef.current.set(currentFolderId, el.scrollTop);
    }
  }, [currentFolderId, inspectTarget, isRootCategory, searchQuery, studioTarget, viewMode]);

  useEffect(() => {
    if (studioTarget || inspectTarget || searchQuery.trim()) return;
    const mode = pendingScrollRestoreRef.current;
    const targetTop = mode === 'restore' ? (shelfScrollMapRef.current.get(currentFolderId) ?? 0) : 0;
    const raf = requestAnimationFrame(() => {
      const el =
        viewMode === 'list' && !isRootCategory ? listScrollRef.current : shelfScrollRef.current;
      if (el) el.scrollTop = targetTop;
    });
    return () => cancelAnimationFrame(raf);
  }, [currentFolderId, inspectTarget, isRootCategory, searchQuery, studioTarget, viewMode]);

  const pushTrail = useCallback(
    (nextTrail: Crumb[]) => {
      saveCurrentShelfScroll();
      pendingScrollRestoreRef.current = 'reset';
      lastFolderNavAtRef.current = performance.now();
      setStudioTarget(null);
      setInspectTarget(null);
      setSearchQuery('');
      setSearchResult(null);
      setSelectedId(null);
      setHistory((prev) => {
        const current = prev.stack[prev.index];
        if (current && current[current.length - 1]?.id === nextTrail[nextTrail.length - 1]?.id) {
          return prev;
        }
        const sliced = prev.stack.slice(0, prev.index + 1);
        return { stack: [...sliced, nextTrail], index: sliced.length };
      });
    },
    [saveCurrentShelfScroll],
  );

  const navigateToFolder = useCallback(
    (folderId: string, label: string, parentTrail?: Crumb[]) => {
      if (folderId === 'root') {
        pushTrail([{ id: 'root', label: lt('All Spaces', '全部空间') }]);
        return;
      }
      const base = parentTrail ?? [{ id: 'root', label: lt('All Spaces', '全部空间') }];
      const existingIdx = base.findIndex((c) => c.id === folderId);
      const nextTrail =
        existingIdx >= 0 ? base.slice(0, existingIdx + 1) : [...base, { id: folderId, label }];
      pushTrail(nextTrail);
    },
    [pushTrail],
  );

  useEffect(() => {
    if (!active || studioTarget || inspectTarget) return;
    recordHubHistoryLocation({
      kind: 'library',
      section:
        currentFolderId === 'saved-clips'
          ? 'saved-clips'
          : currentFolderId === 'hosts'
            ? 'hosts'
            : 'files',
      folderId: currentFolderId,
      title: currentCrumb.label,
    });
    return registerHubContextActions('library-shelf', [
      {
        id: 'library-shelf:saved-clips',
        title: lt('Open Saved Clips from Bots & Channels', '打开 Bots/频道已收藏情报'),
        subtitle: lt('Library · Saved Clips', '知识库 · 已收藏情报'),
        keywords: 'saved clips bookmark 收藏 情报',
        icon: 'bookmark',
        run: () => navigateToFolder('saved-clips', lt('Saved Clips', '已收藏情报')),
      },
      {
        id: 'library-shelf:new-study',
        title: lt('Create new Study Set', '新建精读学习集'),
        subtitle: lt('Library · Study Sets', '知识库 · 学习集'),
        keywords: 'study set mindmap 学习集 脑图',
        icon: 'layers',
        run: () => setStudySetCreateOpen(true),
      },
    ]);
  }, [active, currentCrumb.label, currentFolderId, inspectTarget, navigateToFolder, studioTarget]);

  const applyReaderJump = useCallback((rawTarget: unknown) => {
    const nextJump = parseReaderJumpTarget(rawTarget, (readerJumpSeqRef.current += 1));
    if (!nextJump) return;
    if (isAssetNodeJump(nextJump) && nextJump.path) {
      const pipeIdx = nextJump.path.indexOf('|');
      const assetRoot = nextJump.path.slice(0, pipeIdx);
      const relDecoded = safeDecodeAssetRelPath(nextJump.path.slice(pipeIdx + 1));
      const fileName = relDecoded.split('/').pop() || relDecoded;
      setStudioTarget(null);
      setInspectTarget(null);
      void openAssetNodeTarget(
        {
          id: nextJump.path,
          name: fileName,
          directory: false,
          locked: false,
          location: {
            asset: assetRoot,
            path: relDecoded,
          },
        },
        openDepsRef.current,
      );
      return;
    }
    setInspectTarget(null);
    setStudioTarget((prev) => {
      if (
        prev &&
        ((nextJump.studySetId && prev.studySetId === nextJump.studySetId) ||
          (nextJump.documentId && prev.documentId === nextJump.documentId) ||
          (nextJump.path && prev.path === nextJump.path) ||
          (!nextJump.studySetId && !nextJump.documentId && !nextJump.path))
      ) {
        return {
          ...prev,
          ...nextJump,
        };
      }
      return nextJump;
    });
  }, []);

  const lastHandledIntentIdRef = useRef<number>(0);
  const applyNavigationIntent = useCallback(
    (intent: HubNavigationIntent | null | undefined) => {
      if (!intent || intent.domain !== 'library') return;
      if (intent.intentId && intent.intentId <= lastHandledIntentIdRef.current) return;
      lastHandledIntentIdRef.current = intent.intentId;
      const ref = intent.entityRef;
      if (ref.kind === 'reader') {
        applyReaderJump({
          ...(ref.documentId ? { documentId: ref.documentId } : {}),
          ...(ref.studySetId ? { studySetId: ref.studySetId } : {}),
          ...(ref.cardId ? { cardId: ref.cardId } : {}),
          ...(ref.assetPath ? { path: ref.assetPath } : {}),
          ...(ref.page ? { page: ref.page } : {}),
          ...(ref.quote || intent.highlightQuote ? { quote: ref.quote ?? intent.highlightQuote } : {}),
          ...(ref.openCoRead ? { openCoRead: true } : {}),
        });
        return;
      }
      if (ref.kind === 'library') {
        setStudioTarget(null);
        setInspectTarget(null);
        if (ref.query !== undefined) {
          setSearchQuery(ref.query);
        }
        const folderId =
          ref.folderId ||
          (ref.section === 'saved-clips'
            ? 'saved-clips'
            : ref.section === 'reader'
              ? 'study-sets'
              : ref.section === 'hosts'
                ? 'hosts'
                : ref.section === 'overview'
                  ? 'root'
                  : undefined);
        if (folderId) {
          if (folderId.startsWith('channel:') || folderId.startsWith('group:')) {
            setMessagesSectionSignal((n) => n + 1);
          }
          navigateToFolder(folderId, ref.title || folderId);
        }
      }
    },
    [applyReaderJump, navigateToFolder],
  );

  useEffect(() => {
    if (active && navigationIntent) {
      applyNavigationIntent(navigationIntent);
    }
  }, [active, navigationIntent, applyNavigationIntent]);

  const prevActiveRef = useRef(active);
  useEffect(() => {
    const becameActive = active && !prevActiveRef.current;
    prevActiveRef.current = active;
    if (!active) return;
    const pendingHit = consumePendingLibrarySearchHit();
    if (pendingHit) {
      void openSearchHitTarget(pendingHit, openDepsRef.current);
      return;
    }
    const pendingIntent = consumePendingLibraryNavigationIntent();
    if (pendingIntent) {
      applyNavigationIntent(pendingIntent);
      return;
    }
    const pendingFolder = consumePendingTargetFolder();
    if (pendingFolder) {
      setStudioTarget(null);
      setInspectTarget(null);
      if (pendingFolder.folderId.startsWith('channel:') || pendingFolder.folderId.startsWith('group:')) {
        setMessagesSectionSignal((n) => n + 1);
      }
      navigateToFolder(pendingFolder.folderId, pendingFolder.label || pendingFolder.folderId);
    } else if (view.readerDocumentId || view.readerWorkspace || view.librarySection === 'reader') {
      setStudioTarget((prev) => {
        if (
          prev &&
          !view.readerWorkspace &&
          (!view.readerDocumentId || prev.documentId === view.readerDocumentId) &&
          (prev.studySetId || prev.documentId || prev.cardId)
        ) {
          return prev;
        }
        return {
          workspace: view.readerWorkspace,
          documentId: view.readerDocumentId,
          ...(view.readerWorkspace ? { singlePane: true } : {}),
        };
      });
      setInspectTarget(null);
    } else if (view.libraryHostId) {
      setStudioTarget(null);
      setInspectTarget(null);
      navigateToFolder(`host:${view.libraryHostId}`, view.libraryHostId);
    } else if (view.librarySection === 'hosts') {
      setStudioTarget(null);
      setInspectTarget(null);
      navigateToFolder('hosts', lt('Cloud Hosts', '云主机'));
    } else if (becameActive) {
      setStudioTarget((prev) => (prev?.workspace ? null : prev));
    }
    if (view.libraryQuery !== undefined) {
      setSearchQuery(view.libraryQuery);
    }
  }, [active, applyNavigationIntent, navigateToFolder, view.readerDocumentId, view.readerWorkspace, view.librarySection, view.libraryHostId, view.libraryQuery]);

  useEffect(() => {
    const onOpenFolder = (event: Event) => {
      const detail = (event as CustomEvent<LibraryFolderJumpDetail>).detail;
      if (!detail?.folderId) return;
      if (detail.folderId.startsWith('channel:') || detail.folderId.startsWith('group:')) {
        setMessagesSectionSignal((n) => n + 1);
      }
      navigateToFolder(detail.folderId, detail.label || detail.folderId);
    };
    const onHubNavigationIntent = (event: Event) => {
      const intent = (event as CustomEvent<HubNavigationIntent | undefined>).detail;
      if (intent) applyNavigationIntent(intent);
    };
    const onReaderJump = (event: Event) => {
      applyReaderJump((event as CustomEvent).detail);
    };
    const onOpenHit = (event: Event) => {
      if (!activeRef.current) return;
      const hit = (event as CustomEvent<LibrarySearchItem>).detail;
      if (!hit) return;
      consumePendingLibrarySearchHit();
      void openSearchHitTarget(hit, openDepsRef.current);
    };
    window.addEventListener(LIBRARY_OPEN_FOLDER_EVENT, onOpenFolder);
    window.addEventListener(HUB_NAVIGATION_INTENT_EVENT, onHubNavigationIntent);
    window.addEventListener(LIBRARY_OPEN_HIT_EVENT, onOpenHit);
    window.addEventListener(READER_TARGET_JUMP_EVENT, onReaderJump);
    return () => {
      window.removeEventListener(LIBRARY_OPEN_FOLDER_EVENT, onOpenFolder);
      window.removeEventListener(HUB_NAVIGATION_INTENT_EVENT, onHubNavigationIntent);
      window.removeEventListener(LIBRARY_OPEN_HIT_EVENT, onOpenHit);
      window.removeEventListener(READER_TARGET_JUMP_EVENT, onReaderJump);
    };
  }, [applyNavigationIntent, applyReaderJump, navigateToFolder]);

  const pendingLibraryRouteIntent = useHubRouteTarget('library');
  useEffect(() => {
    if (!active || !pendingLibraryRouteIntent) return;
    consumeHubRouteTarget('library', pendingLibraryRouteIntent.intentId);
    applyNavigationIntent(pendingLibraryRouteIntent);
  }, [active, pendingLibraryRouteIntent, applyNavigationIntent]);

  const drillIntoSubfolder = useCallback(
    (folderId: string, label: string) => navigateToFolder(folderId, label, currentTrail),
    [currentTrail, navigateToFolder],
  );

  const canGoBack = Boolean(studioTarget || inspectTarget || history.index > 0 || currentTrail.length > 1);
  const canGoForward = !studioTarget && !inspectTarget && history.index < history.stack.length - 1;
  const activeViewerBackRef = useRef<(() => void) | null>(null);
  const registerViewerBack = useCallback((handler: (() => void) | null) => {
    activeViewerBackRef.current = handler;
  }, []);

  const closeStudioToShelf = useCallback(() => {
    openingAssetRef.current = null;
    pendingScrollRestoreRef.current = 'restore';
    setStudioTarget(null);
    invalidateLibraryFolderCache(currentFolderId);
    void refreshCatalogs(true);
    if (view.readerDocumentId || view.readerWorkspace || view.librarySection === 'reader') {
      void act('view.open', { kind: 'library', librarySection: 'files' });
    }
  }, [act, currentFolderId, refreshCatalogs, view.librarySection, view.readerDocumentId, view.readerWorkspace]);

  const selectTrailFromStudio = useCallback(
    (trailIndex: number) => {
      const nextTrail = currentTrail.slice(0, trailIndex + 1);
      if (nextTrail.length === 0 || nextTrail.length >= currentTrail.length) {
        closeStudioToShelf();
        return;
      }
      openingAssetRef.current = null;
      invalidateLibraryFolderCache(currentFolderId);
      void refreshCatalogs(true);
      if (view.readerDocumentId || view.readerWorkspace || view.librarySection === 'reader') {
        void act('view.open', { kind: 'library', librarySection: 'files' });
      }
      pushTrail(nextTrail);
    },
    [
      act,
      closeStudioToShelf,
      currentFolderId,
      currentTrail,
      pushTrail,
      refreshCatalogs,
      view.librarySection,
      view.readerDocumentId,
      view.readerWorkspace,
    ],
  );

  const closeInspectorToShelf = useCallback(() => {
    openingAssetRef.current = null;
    pendingScrollRestoreRef.current = 'restore';
    setInspectTarget(null);
  }, []);

  const selectTrailFromInspector = useCallback(
    (trailIndex: number) => {
      openingAssetRef.current = null;
      const nextTrail = currentTrail.slice(0, trailIndex + 1);
      if (nextTrail.length === 0 || nextTrail.length >= currentTrail.length) {
        closeInspectorToShelf();
        return;
      }
      pushTrail(nextTrail);
    },
    [closeInspectorToShelf, currentTrail, pushTrail],
  );

  const goBack = useCallback(() => {
    openingAssetRef.current = null;
    setSearchQuery('');
    setSearchResult(null);
    if (studioTarget) {
      closeStudioToShelf();
      return;
    }
    if (inspectTarget) {
      closeInspectorToShelf();
      return;
    }
    saveCurrentShelfScroll();
    pendingScrollRestoreRef.current = 'restore';
    if (history.index > 0) {
      setHistory((prev) =>
        prev.index > 0 ? { ...prev, index: Math.max(0, prev.index - 1) } : prev,
      );
      setSelectedId(null);
      return;
    }
    if (currentTrail.length > 1) {
      const parentTrail = currentTrail.slice(0, -1);
      setHistory((prev) => ({ stack: [parentTrail, ...prev.stack], index: 0 }));
      setSelectedId(null);
    }
  }, [
    closeInspectorToShelf,
    closeStudioToShelf,
    currentTrail,
    history.index,
    inspectTarget,
    saveCurrentShelfScroll,
    studioTarget,
  ]);

  const goForward = useCallback(() => {
    setSearchQuery('');
    setSearchResult(null);
    if (history.index < history.stack.length - 1) {
      saveCurrentShelfScroll();
      pendingScrollRestoreRef.current = 'restore';
      setHistory((prev) =>
        prev.index < prev.stack.length - 1
          ? { ...prev, index: Math.min(prev.stack.length - 1, prev.index + 1) }
          : prev,
      );
      setSelectedId(null);
    }
  }, [history.index, history.stack.length, saveCurrentShelfScroll]);

  const libraryHistoryNavRef = useRef({
    canGoBack,
    canGoForward,
    hasViewer: Boolean(studioTarget || inspectTarget),
    goBack,
    goForward,
  });
  libraryHistoryNavRef.current = {
    canGoBack,
    canGoForward,
    hasViewer: Boolean(studioTarget || inspectTarget),
    goBack,
    goForward,
  };

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('library:nav-state', {
        detail: {
          canBack: active && canGoBack,
          canForward: active && canGoForward,
        },
      }),
    );
  }, [active, canGoBack, canGoForward]);

  useEffect(
    () => () => {
      window.dispatchEvent(
        new CustomEvent('library:nav-state', {
          detail: { canBack: false, canForward: false },
        }),
      );
    },
    [],
  );

  useEffect(() => {
    const onShellHistoryHotkey = (event: Event) => {
      if (!activeRef.current || modalOpenRef.current || activeDialog()) return;
      const delta = (event as CustomEvent<{ delta?: number }>).detail?.delta;
      const nav = libraryHistoryNavRef.current;
      if (delta === -1 && nav.canGoBack) {
        event.preventDefault();
        if (nav.hasViewer && activeViewerBackRef.current) {
          activeViewerBackRef.current();
        } else {
          nav.goBack();
        }
      } else if (delta === 1 && nav.canGoForward) {
        event.preventDefault();
        nav.goForward();
      }
    };
    window.addEventListener('shell:history-hotkey', onShellHistoryHotkey);
    return () => window.removeEventListener('shell:history-hotkey', onShellHistoryHotkey);
  }, []);

  const hostNameFor = useCallback(
    (hostId: string): string | null => {
      const listed = cloudHosts.find((host) => host.id === hostId);
      if (listed?.name) return listed.name;
      const overviewHosts = (overview as unknown as { hosts?: unknown } | null)?.hosts;
      if (Array.isArray(overviewHosts)) {
        const match = (overviewHosts as Array<{ id?: string; name?: string }>).find(
          (host) => host?.id === hostId,
        );
        if (match?.name) return match.name;
      }
      return null;
    },
    [cloudHosts, overview],
  );

  const resolveCrumbLabel = useCallback(
    (crumb: Crumb): string => {
      if (crumb.id.startsWith('host:')) {
        const hostId = crumb.id.split('|')[0].slice(5);
        if (crumb.label.startsWith('host:') || crumb.label === hostId || crumb.label === crumb.id) {
          const name = hostNameFor(hostId);
          if (name) return name;
        }
      }
      if (crumb.id.startsWith('channel:') || crumb.id.startsWith('group:')) {
        const rootId = crumb.id.split('|')[0];
        if (crumb.id.includes('|')) {
          const tail = crumb.id.slice(crumb.id.indexOf('|') + 1);
          if (!tail.includes('/') && crumb.label === tail) {
            for (const session of store.sessions) {
              if (!session.deleting && employeeMatchesFolderName(session, tail)) {
                return session.title;
              }
            }
          }
        }
        if (crumb.label === crumb.id || crumb.label === rootId) {
          const treeNode = findNodeInTree(assetsTree, rootId);
          if (treeNode) return assetTitle(treeNode);
        }
      }
      return localizedCrumbLabel(crumb.id, crumb.label);
    },
    [assetsTree, hostNameFor, store.sessions],
  );

  const resolvedParentTrail = useMemo(
    () => currentTrail.map((crumb) => ({ id: crumb.id, label: resolveCrumbLabel(crumb) })),
    [currentTrail, resolveCrumbLabel],
  );

  const employeesById = useMemo(
    () => new Map(store.sessions.filter((s) => !s.deleting).map((s) => [s.id, s])),
    [store.sessions],
  );
  const effectiveItemOrder = useMemo<LibraryItemOrder | undefined>(() => {
    const persisted = store.preferences?.libraryItemOrder;
    if (!localItemOrder) return persisted;
    return { ...(persisted ?? {}), ...localItemOrder };
  }, [localItemOrder, store.preferences?.libraryItemOrder]);
  const readerDocCount = overview?.reader.documentCount;
  const notebookPageCount = overview?.notebook.pageCount;

  const unifiedShelfCards = useMemo<ShelfFolderCard[]>(() => {
    const cards: ShelfFolderCard[] = [];
    cards.push({
      id: 'reader:library',
      title: lt('Study Library', '精读书库'),
      subtitle: lt('Books, PDFs & Study Studio documents', '书籍、PDF 文献与精读文档'),
      count: readerDocCount,
      variety: 'reader',
      section: 'study',
    });
    for (const set of studySets) {
      const due = Math.max(0, Number(set.dueCount ?? 0) || 0);
      cards.push({
        id: `study-set:${set.id}`,
        title: set.title,
        subtitle: lt(
          `${englishCount(set.cardCount ?? 0, 'card')} · ${englishCount(set.documentCount ?? 0, 'doc')}${due > 0 ? ` · ${due} due` : ''}`,
          `${set.cardCount ?? 0} 张脑图卡片 · ${set.documentCount ?? 0} 份文献${due > 0 ? ` · ${due} 待复习` : ''}`,
        ),
        count: set.cardCount ?? 0,
        variety: 'study-set',
        section: 'study',
        studySetId: set.id,
        studySet: set,
      });
    }
    const rawWorkspaces: ShelfFolderCard[] = [];
    const agentsBranch = assetsTree?.children?.find((n) => n.id === 'agents');
    for (const child of agentsBranch?.children ?? []) {
      if (child.id === 'shared') {
        rawWorkspaces.push({
          id: 'shared',
          title: lt('Shared Workspace', '团队共享空间'),
          subtitle: lt('Cross-agent shared files', '全体员工共享文件目录'),
          count: child.fileCount,
          variety: 'shared',
          section: 'workspaces',
          node: child,
        });
      } else if (child.id.startsWith('employee:')) {
        const empId = child.id.slice('employee:'.length);
        const emp = employeesById.get(empId);
        rawWorkspaces.push({
          id: child.id,
          title: emp?.title || assetTitle(child),
          subtitle: child.host?.kind === 'remote' ? child.host.name : lt('Local Mac', '本机工作区'),
          count: child.fileCount,
          variety: 'employee',
          section: 'workspaces',
          employeeId: empId,
          node: child,
        });
      }
    }
    const planBranch = assetsTree?.children?.find((n) => n.id === 'plan');
    if (planBranch) {
      rawWorkspaces.push({
        id: 'plan',
        title: lt('Mission Pages & Exports', 'Mission 页面与导出'),
        subtitle: lt('Notebook folders & exported files', '规划文档目录与导出产物'),
        count: notebookPageCount ?? planBranch.fileCount,
        variety: 'notebook',
        section: 'workspaces',
        node: planBranch,
      });
    }
    cards.push(...sortCardsByOrder(rawWorkspaces, effectiveItemOrder?.workspaces));

    const rawMessages: ShelfFolderCard[] = [];
    const groupsById = new Map(chatGroups.map((item) => [item.id, item]));
    const channelsById = new Map(channels.map((item) => [item.id, item]));
    const messagesBranch = assetsTree?.children?.find((n) => n.id === 'messages');
    for (const grp of messagesBranch?.children?.find((n) => n.id === 'groups')?.children ?? []) {
      const groupId = grp.id.startsWith('group:') ? grp.id.slice('group:'.length) : grp.id;
      const group = groupsById.get(groupId);
      rawMessages.push({
        id: grp.id,
        title: group?.name || assetTitle(grp),
        subtitle: lt('Group shared files', '群组共享文件'),
        count: grp.fileCount,
        variety: 'group',
        section: 'messages',
        group,
        node: grp,
      });
    }
    for (const ch of messagesBranch?.children?.find((n) => n.id === 'channels')?.children ?? []) {
      const channelId = ch.id.startsWith('channel:') ? ch.id.slice('channel:'.length) : ch.id;
      const channel = channelsById.get(channelId);
      rawMessages.push({
        id: ch.id,
        title: channel?.name || assetTitle(ch),
        subtitle: lt('Channel media & posts', '频道文件与归档'),
        count: ch.fileCount,
        variety: 'channel',
        section: 'messages',
        channel,
        node: ch,
      });
    }
    const directFolder = messagesBranch?.children?.find((n) => n.id === 'direct');
    if (directFolder && (directFolder.children?.length ?? 0) > 0) {
      rawMessages.push({
        id: 'direct',
        title: lt('Private Chat Attachments', '私聊附件库'),
        subtitle: lt(
          `${englishCount(directFolder.children!.length, 'conversation')}`,
          `${directFolder.children!.length} 个私聊会话附件`,
        ),
        count: directFolder.fileCount,
        variety: 'direct',
        section: 'messages',
        node: directFolder,
      });
    }
    cards.push(...sortCardsByOrder(rawMessages, effectiveItemOrder?.messages));

    for (const host of cloudHosts) {
      cards.push({
        id: `host:${host.id}`,
        title: host.name,
        subtitle: `${host.host} · ${host.os}`,
        meta: host.defaultDirectory || '~',
        variety: 'host',
        section: 'hosts',
        host,
      });
    }
    return cards;
  }, [
    assetsTree,
    channels,
    chatGroups,
    cloudHosts,
    effectiveItemOrder,
    employeesById,
    lang,
    notebookPageCount,
    readerDocCount,
    studySets,
  ]);

  const workspaceCards = useMemo(
    () => unifiedShelfCards.filter((c) => c.section === 'workspaces'),
    [unifiedShelfCards],
  );
  const messageCards = useMemo(
    () => unifiedShelfCards.filter((c) => c.section === 'messages'),
    [unifiedShelfCards],
  );

  const openDepsRef = useRef<OpenTargetDeps>(null as unknown as OpenTargetDeps);
  openDepsRef.current = {
    act,
    cloudHosts,
    currentCrumb,
    currentFolderId,
    openSeqRef,
    resolveCrumbLabel,
    drillIntoSubfolder,
    navigateToFolder,
    loadCurrentFolder,
    refreshCatalogs: () => refreshCatalogs(true),
    loadOverview,
    setStudioTarget: (target) => {
      if (target) setInspectTarget(null);
      setStudioTarget(target);
    },
    setInspectTarget: (target) => {
      if (target) setStudioTarget(null);
      setInspectTarget(target);
    },
    clearSearch: () => {
      setSearchQuery('');
      setSearchResult(null);
    },
    showToast,
  };

  const mutationDepsRef = useRef<MutationDeps>(null as unknown as MutationDeps);
  mutationDepsRef.current = {
    currentFolderId,
    loadCurrentFolder,
    refreshCatalogs,
    loadOverview,
    setBusyAction,
    setStudioTarget,
    setStudySetCreateOpen,
    setFolderDialog,
    setStudySetRename,
    setStudySetExport,
    setAddBookModal,
    setWebImportOpen,
    showToast,
  };

  const openAssetNode = useCallback(async (node: AssetNode) => {
    if (openingAssetRef.current === node.id) return;
    openingAssetRef.current = node.id;
    if (openingReleaseTimerRef.current) window.clearTimeout(openingReleaseTimerRef.current);
    try {
      await openAssetNodeTarget(node, openDepsRef.current);
    } catch (cause) {
      openDepsRef.current.showToast(cause instanceof Error ? cause.message : String(cause));
    } finally {
      openingReleaseTimerRef.current = window.setTimeout(() => {
        if (openingAssetRef.current === node.id) openingAssetRef.current = null;
      }, 320);
    }
  }, []);

  const openShelfCard = useCallback(
    (card: ShelfFolderCard) => {
      if (card.studySetId) {
        setStudioTarget({ studySetId: card.studySetId });
        return;
      }
      drillIntoSubfolder(card.id, card.title);
    },
    [drillIntoSubfolder],
  );

  const openSearchHit = useCallback(async (hit: LibrarySearchItem) => {
    await openSearchHitTarget(hit, openDepsRef.current);
  }, []);

  const openQuickLookForEntry = useCallback(
    (entry: AssetNode) => {
      if (entry.directory) return;
      const files = sortedFolderEntries.filter((item) => !item.directory);
      const idx = files.findIndex((item) => item.id === entry.id);
      if (idx >= 0) {
        setSelectedId(entry.id);
        setQuickLook({ files, initialIndex: idx });
      }
    },
    [sortedFolderEntries],
  );

  const handleImportReaderFiles = useCallback(
    (files: FileList | File[] | null) => importReaderFilesMutation(files, mutationDepsRef.current),
    [],
  );
  const handleUploadToCurrentFolder = useCallback(
    (files: FileList | File[] | null) => uploadToCurrentFolderMutation(files, mutationDepsRef.current),
    [],
  );

  const currentTreeNode = useMemo(
    () =>
      findNodeInTree(assetsTree, currentFolderId) ||
      folderEntries.find((n) => n.id === currentFolderId) ||
      null,
    [assetsTree, currentFolderId, folderEntries],
  );

  const canWriteCurrentFolder = useMemo(() => {
    if (isRootCategory) return false;
    if (currentFolderId === 'plan' || currentFolderId.startsWith('notebook:') || currentFolderId.startsWith('published:')) {
      return false;
    }
    if (currentTreeNode?.readOnly) return false;
    return (
      currentFolderId === 'shared' ||
      currentFolderId.startsWith('shared|') ||
      currentFolderId.startsWith('employee:') ||
      currentFolderId.startsWith('host:') ||
      currentFolderId.startsWith('reader:library') ||
      currentFolderId.startsWith('group:') ||
      currentFolderId.startsWith('channel:')
    );
  }, [currentFolderId, currentTreeNode?.readOnly, isRootCategory]);

  const handleRefreshOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const ov = await api.call<OverviewData>('library.overview', { refresh: true }).catch(() => null);
      if (ov) setOverview(ov);
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const handleSelectOverviewDomain = useCallback(
    (domain: LibraryDomainSummary) => {
      if (domain.id === 'hosts') navigateToFolder('hosts', lt('Cloud Hosts', '云主机'));
      else if (domain.id === 'reader') navigateToFolder('reader:library', lt('Study Library', '精读书库'));
      else if (domain.assetRootId) navigateToFolder(domain.assetRootId, domain.name);
    },
    [navigateToFolder],
  );

  const handleSelectOverviewFile = useCallback(
    (file: LibraryFileHighlight) => {
      void openSearchHit({
        id: file.id,
        domain: 'files',
        title: file.name,
        subtitle: file.ownerLabel,
        kind: file.kind,
        bytes: file.bytes,
        modifiedAt: file.modifiedAt,
        assetId: file.assetId,
        assetPath: file.path,
        canOpenInReader: file.canOpenInReader,
        score: 1,
      });
    },
    [openSearchHit],
  );

  const pageHeaderInfo = useMemo<PageHeaderInfo>(() => {
    if (currentFolderId === 'root') {
      return {
        title: lt('Library', '资源库'),
        subtitle: lt(
          'Unified workspaces, Aexus Study sets, books, conversation vaults, and SSH cloud folders.',
          '统一管理员工工作空间、Aexus 精读学习集、精读书库、会话附件与云主机目录。',
        ),
      };
    }
    if (currentFolderId === 'study-sets') {
      return {
        title: lt('Study Sets', '学习集'),
        subtitle: lt(
          'Study Studio mind-map & FSRS flashcard workspaces linked to your documents.',
          '关联多篇文献的精读摘录脑图与 FSRS 间隔重复闪卡空间。',
        ),
      };
    }
    if (currentFolderId === 'hosts') {
      return {
        title: lt('Cloud Hosts', '云主机目录'),
        subtitle: lt(
          'Browse remote SSH servers as folders and manage host credentials & employee permissions.',
          '以文件夹方式浏览远端 SSH 服务器目录，并管理主机凭据与员工访问授权。',
        ),
      };
    }
    if (currentFolderId.startsWith('host:')) {
      const hostId = currentFolderId.split('|')[0].slice(5);
      const h = cloudHosts.find((item) => item.id === hostId);
      return {
        title: resolveCrumbLabel(currentCrumb),
        subtitle: h ? `${h.host} · ${h.defaultDirectory || '~'}` : lt('Remote SSH directory', '远端 SSH 目录'),
      };
    }
    return {
      title: resolveCrumbLabel(currentCrumb),
      subtitle: lt(
        `${englishCount(folderEntries.length, 'item')} in this folder`,
        `当前目录共 ${folderEntries.length} 项内容`,
      ),
    };
  }, [cloudHosts, currentCrumb, currentFolderId, folderEntries.length, lang, resolveCrumbLabel]);

  const displayedRootCards = useMemo(() => {
    if (currentFolderId === 'study-sets') return unifiedShelfCards.filter((c) => c.variety === 'study-set');
    if (currentFolderId === 'hosts') return unifiedShelfCards.filter((c) => c.variety === 'host');
    return unifiedShelfCards;
  }, [currentFolderId, unifiedShelfCards]);

  const activeHostInFolder = useMemo(() => {
    if (!currentFolderId.startsWith('host:')) return null;
    const hostId = currentFolderId.split('|')[0].slice(5);
    return cloudHosts.find((h) => h.id === hostId) ?? null;
  }, [cloudHosts, currentFolderId]);

  const activeEmployeeInFolder = useMemo(() => {
    if (!currentFolderId.startsWith('employee:')) return null;
    const empId = currentFolderId.split('|')[0].slice('employee:'.length);
    return employeesById.get(empId) ?? null;
  }, [currentFolderId, employeesById]);

  const activeGroupInFolder = useMemo(() => {
    if (!currentFolderId.startsWith('group:')) return null;
    const groupId = currentFolderId.split('|')[0].slice('group:'.length);
    return chatGroups.find((g) => g.id === groupId) ?? null;
  }, [chatGroups, currentFolderId]);

  const activeChannelInFolder = useMemo(() => {
    if (!currentFolderId.startsWith('channel:')) return null;
    const channelId = currentFolderId.split('|')[0].slice('channel:'.length);
    return channels.find((c) => c.id === channelId) ?? null;
  }, [channels, currentFolderId]);

  const storageSegments = useMemo(() => {
    const domains = overview?.domains ?? [];
    if (!domains.length) return [];
    const segments = domains.map((domain) => ({
      id: domain.id,
      pct: overview?.totalBytes ? Math.max(3, Math.round((domain.bytes / overview.totalBytes) * 100)) : 14,
    }));
    const sum = segments.reduce((total, segment) => total + segment.pct, 0);
    if (sum <= 100 || sum === 0) return segments;
    return segments.map((segment) => ({ ...segment, pct: (segment.pct / sum) * 100 }));
  }, [overview]);

  const channelsById = useMemo(
    () => new Map(channels.map((channel) => [channel.id, channel])),
    [channels],
  );
  const readerPaperTone: ReaderPaperTone = store.preferences?.readerPaperTone ?? 'pure';
  const handleChangeReaderPaperTone = useCallback(
    (tone: ReaderPaperTone) => {
      void api.call('settings.set', { readerPaperTone: tone }).catch((err) => {
        showToast(err instanceof Error ? err.message : String(err));
      });
    },
    [showToast],
  );

  const onBackToConversation = useCallback(() => void act('view.close'), [act]);
  const onOpenAccess = useCallback((target: 'reader' | 'host') => setAccessDialog({ target }), []);
  const onOpenCreateStudySet = useCallback(() => setStudySetCreateOpen(true), []);
  const onOpenHostModal = useCallback((host?: CloudHost | null) => setHostModal({ open: true, host }), []);
  const onOpenStorageModal = useCallback(() => setStorageModalOpen(true), []);
  const onReorderHosts = useCallback(
    async (hostIds: string[]): Promise<boolean> => {
      const previous = cloudHostsRef.current;
      const byId = new Map(previous.map((h) => [h.id, h]));
      const supplied = new Set(hostIds);
      const optimistic = [
        ...hostIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
        ...previous.filter((h) => !supplied.has(h.id)),
      ];
      setCloudHosts(optimistic);
      try {
        const saved = await api.call<CloudHost[]>('host.reorder', { hostIds });
        if (Array.isArray(saved)) setCloudHosts(saved);
        return true;
      } catch (err) {
        setCloudHosts(previous);
        showToast((err as Error).message);
        return false;
      }
    },
    [showToast],
  );
  const reorderSectionItems = useCallback(
    async (section: LibraryOrderSection, itemIds: string[]): Promise<boolean> => {
      const seen = new Set<string>();
      const normalized = itemIds.filter(
        (id) => typeof id === 'string' && id.length > 0 && !seen.has(id) && (seen.add(id), true),
      );
      const previousStored = storeRef.current.preferences?.libraryItemOrder?.[section];
      const merged = [
        ...normalized,
        ...(previousStored ?? []).filter((id) => !seen.has(id)),
      ];
      setLocalItemOrder((prev) => ({ ...(prev ?? {}), [section]: merged }));
      try {
        await api.call('settings.set', { libraryItemOrder: { [section]: merged } });
        return true;
      } catch (err) {
        setLocalItemOrder((prev) => {
          if (!prev) return null;
          const next = { ...prev };
          delete next[section];
          return Object.keys(next).length ? next : null;
        });
        showToast((err as Error).message);
        return false;
      }
    },
    [showToast],
  );
  const onReorderWorkspaces = useCallback(
    (itemIds: string[]) => reorderSectionItems('workspaces', itemIds),
    [reorderSectionItems],
  );
  const onReorderMessages = useCallback(
    (itemIds: string[]) => reorderSectionItems('messages', itemIds),
    [reorderSectionItems],
  );
  const onToggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      saveLibraryPrefs({ sidebarCollapsed: next });
      return next;
    });
  }, []);
  const onCollapseSidebar = useCallback(() => {
    setSidebarCollapsed(true);
    saveLibraryPrefs({ sidebarCollapsed: true });
  }, []);
  const onClearSearch = useCallback(() => {
    setSearchQuery('');
    setSearchResult(null);
    searchResultsRef.current?.resetSelection();
    searchInputRef.current?.focus();
  }, []);
  const onSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') {
        if (searchQuery) {
          e.stopPropagation();
          setSearchQuery('');
          setSearchResult(null);
          searchResultsRef.current?.resetSelection();
        } else {
          searchInputRef.current?.blur();
        }
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        searchResultsRef.current?.moveSelection(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        searchResultsRef.current?.moveSelection(-1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        searchResultsRef.current?.openActive();
      }
    },
    [searchQuery],
  );
  const onOpenChannelFeed = useCallback(
    (channelId: string) => void act('view.open', { kind: 'messages', channelId }),
    [act],
  );
  const onOpenBotChat = useCallback(
    (target: { employeeId?: string; chatId?: string }) => {
      if (target.employeeId) {
        void act('view.open', { kind: 'messages', employee: target.employeeId });
      } else if (target.chatId) {
        void act('view.open', { kind: 'messages', chatId: target.chatId });
      }
    },
    [act],
  );

  const [shelfBotComposer, setShelfBotComposer] = useState<LibraryBotComposerRequest | null>(null);
  const shelfBotBridge = useLibraryAgentTasks({
    active: active && !studioTarget && !inspectTarget,
  });

  const buildSelectionTargetFromCard = useCallback(
    (card: ShelfFolderCard): LibrarySelectionTarget | null => {
      if (card.studySet) {
        return {
          id: card.id,
          title: card.title,
          kindLabel: lt('Study Set', '学习集'),
          source: {
            kind: 'study-set',
            studySetId: card.studySet.id,
            studySetTitle: card.studySet.title,
          },
          primaryAction: 'mindmap.synthesize',
          primaryLabel: lt('AI Synthesize', 'AI 总结脑图'),
          secondaryAction: 'mindmap.cloze',
          secondaryLabel: lt('Generate Cloze', '生成闪卡'),
        };
      }
      if (card.host) {
        return {
          id: card.id,
          title: card.host.name,
          kindLabel: lt('Cloud Host', '云主机'),
          source: {
            kind: 'cloud-host',
            hostId: card.host.id,
            hostName: card.host.name,
          },
          primaryAction: 'host.diagnose',
          primaryLabel: lt('AI Diagnose Host', 'AI 巡检诊断'),
        };
      }
      if (card.employeeId) {
        return {
          id: card.id,
          title: card.title,
          kindLabel: lt('Bot Workspace', '员工工作区'),
          source: {
            kind: 'library-file',
            assetRoot: card.id,
            assetPath: '.',
            fileName: card.title,
          },
          primaryAction: 'file.ask',
          primaryLabel: lt('Assign Workspace Task', '派发目录任务'),
          employeeId: card.employeeId,
        };
      }
      return {
        id: card.id,
        title: card.title,
        kindLabel: lt('Space', '目录空间'),
        source: {
          kind: 'library-file',
          assetRoot: card.id,
          assetPath: '.',
          fileName: card.title,
        },
        primaryAction: 'file.ask',
        primaryLabel: lt('Ask AI Team', '派 AI 分析'),
      };
    },
    [],
  );

  const buildSelectionTargetFromEntry = useCallback((entry: AssetNode): LibrarySelectionTarget | null => {
    const isPdfLike = !entry.directory && /\.(pdf|epub|mobi|azw3)$/i.test(entry.name);
    const isCodeLike =
      !entry.directory && /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|c|cpp|h|sh|sql|css|json|ya?ml)$/i.test(entry.name);
    if (isPdfLike && entry.location?.asset === 'reader:library') {
      return {
        id: entry.id,
        title: entry.name,
        kindLabel: lt('Study Book', '精读文献'),
        source: {
          kind: 'reader-document',
          documentTitle: entry.name,
          assetRoot: entry.location.asset,
          assetPath: entry.location.path,
          fileName: entry.name,
        },
        primaryAction: 'pdf.book-outline',
        primaryLabel: lt('AI Guide → Map', 'AI 导读建脑图'),
        secondaryAction: 'file.summarize',
        secondaryLabel: lt('Summarize', '提炼摘要'),
      };
    }
    return {
      id: entry.id,
      title: entry.name,
      kindLabel: entry.directory ? lt('Folder', '文件夹') : lt('File', '文件'),
      source: {
        kind: 'library-file',
        assetRoot: entry.location?.asset ?? currentFolderId.split('|')[0],
        assetPath: entry.location?.path ?? entry.name,
        fileName: entry.name,
      },
      primaryAction: isCodeLike ? 'file.review' : 'file.summarize',
      primaryLabel: isCodeLike ? lt('AI Code Review', 'AI 审查') : lt('AI Summarize', 'AI 提炼摘要'),
      secondaryAction: 'file.ask',
      secondaryLabel: lt('Ask Question', '指定提问'),
      ...(entry.owner?.employee ? { employeeId: entry.owner.employee } : {}),
    };
  }, [currentFolderId]);

  const selectedBotTarget = useMemo<LibrarySelectionTarget | null>(() => {
    if (!selectedId || studioTarget || inspectTarget || searchQuery.trim()) return null;
    if (isRootCategory) {
      const card = displayedRootCards.find((c) => c.id === selectedId);
      return card ? buildSelectionTargetFromCard(card) : null;
    }
    const entry = sortedFolderEntries.find((e) => e.id === selectedId);
    return entry ? buildSelectionTargetFromEntry(entry) : null;
  }, [
    buildSelectionTargetFromCard,
    buildSelectionTargetFromEntry,
    displayedRootCards,
    inspectTarget,
    isRootCategory,
    searchQuery,
    selectedId,
    sortedFolderEntries,
    studioTarget,
  ]);

  const openBotComposerForTarget = useCallback(
    (
      target: LibrarySelectionTarget,
      action?: LibraryAgentAction,
      employeeId?: string,
      anchorRect?: DOMRect,
    ) => {
      setShelfBotComposer({
        title: target.title,
        subtitle: target.kindLabel,
        source: target.source,
        defaultAction: action ?? target.primaryAction,
        defaultEmployeeId: employeeId ?? target.employeeId,
        anchorRect: anchorRect ?? null,
      });
    },
    [],
  );

  const onAskBotCard = useCallback(
    (card: ShelfFolderCard, anchorRect: DOMRect) => {
      setSelectedId(card.id);
      const target = buildSelectionTargetFromCard(card);
      if (target) openBotComposerForTarget(target, target.primaryAction, target.employeeId, anchorRect);
    },
    [buildSelectionTargetFromCard, openBotComposerForTarget],
  );

  const onAskBotEntry = useCallback(
    (entry: AssetNode, anchorRect: DOMRect) => {
      setSelectedId(entry.id);
      const target = buildSelectionTargetFromEntry(entry);
      if (target) openBotComposerForTarget(target, target.primaryAction, target.employeeId, anchorRect);
    },
    [buildSelectionTargetFromEntry, openBotComposerForTarget],
  );

  const onLocateShelfBotTask = useCallback((task: LibraryAgentTask) => {
    const studySetId = task.appliedArtifacts?.studySetId || task.source.studySetId;
    const documentId = task.source.documentId;
    if (studySetId || documentId) {
      const cardId =
        task.appliedArtifacts?.createdCardIds?.[0] ||
        task.appliedArtifacts?.updatedCardIds?.[0] ||
        task.appliedArtifacts?.sourceCardId ||
        task.source.cardId;
      setInspectTarget(null);
      setStudioTarget({
        ...(task.source.workspace ? { workspace: task.source.workspace } : {}),
        ...(studySetId ? { studySetId } : {}),
        ...(documentId ? { documentId } : {}),
        ...(cardId ? { cardId } : {}),
      });
    }
  }, []);
  const onOpenMkdir = useCallback(() => setFolderDialog({ kind: 'mkdir', initialValue: '' }), []);
  const onOpenWebImport = useCallback(() => setWebImportOpen(true), []);
  const onTriggerReaderImport = useCallback(() => readerImportInputRef.current?.click(), []);
  const onTriggerUpload = useCallback(() => uploadInputRef.current?.click(), []);
  const onOpenPrimaryCreate = useCallback(
    () =>
      currentFolderId === 'hosts'
        ? setHostModal({ open: true, host: null })
        : setStudySetCreateOpen(true),
    [currentFolderId],
  );
  const onEditHost = useCallback((host: CloudHost) => setHostModal({ open: true, host }), []);
  const onHostPermissions = useCallback(
    (host: CloudHost) => setAccessDialog({ target: 'host', resourceIds: [`host:${host.id}`] }),
    [],
  );
  const onRenameStudySet = useCallback(
    (set: StudySetSummary) => setStudySetRename({ id: set.id, initialTitle: set.title }),
    [],
  );
  const onStudySetPermissions = useCallback(
    (set: StudySetSummary) => setAccessDialog({ target: 'reader', resourceIds: [`study:${set.id}`] }),
    [],
  );
  const studySetsRef = useRef(studySets);
  studySetsRef.current = studySets;
  const onAddBookToStudy = useCallback((entry: AssetNode) => {
    setAddBookModal({
      path: entry.location!.path,
      name: entry.name,
      defaultSetId: studySetsRef.current[0]?.id ?? '__new__',
    });
  }, []);
  const onRenameEntry = useCallback(
    (entry: AssetNode) => setFolderDialog({ kind: 'rename', node: entry, initialValue: entry.name }),
    [],
  );
  const onOpenEntry = useCallback((entry: AssetNode) => void openAssetNode(entry), [openAssetNode]);
  const onTrashEntry = useCallback((entry: AssetNode) => void trashNodeMutation(entry, mutationDepsRef.current), []);
  const onExportStudySet = useCallback(
    (set: StudySetSummary) => void openStudySetExportMutation(set, busyAction, mutationDepsRef.current),
    [busyAction],
  );
  const onTrashStudySet = useCallback(
    (set: StudySetSummary) => void trashStudySetMutation(set, busyAction, mutationDepsRef.current),
    [busyAction],
  );

  const onQuickLookClose = useCallback(
    (lastId: string | null) => {
      setQuickLook(null);
      if (lastId) {
        setSelectedId(lastId);
        if (viewMode === 'list') listTableRef.current?.scrollToEntryId(lastId);
        else shelfGridRef.current?.scrollToEntryId(lastId);
      }
    },
    [viewMode],
  );

  const onQuickLookOpenFull = useCallback(
    (entry: AssetNode) => {
      setQuickLook(null);
      void openAssetNode(entry);
    },
    [openAssetNode],
  );

  const onCloseStudySetCreate = useCallback(() => setStudySetCreateOpen(false), []);
  const onCreateStudySet = useCallback(
    (title: string, desc: string) => createStudySetMutation(title, desc, mutationDepsRef.current),
    [],
  );
  const onCloseFolderDialog = useCallback(() => setFolderDialog(null), []);
  const onSubmitFolderDialog = useCallback(
    (dialog: NonNullable<FolderDialogState>, value: string) =>
      submitFolderDialogMutation(dialog, value, mutationDepsRef.current),
    [],
  );
  const onCloseStudySetRename = useCallback(() => setStudySetRename(null), []);
  const onSubmitStudySetRename = useCallback(
    (id: string, title: string) =>
      renameStudySetMutation(id, title, busyAction, mutationDepsRef.current),
    [busyAction],
  );
  const onCloseAddBook = useCallback(() => setAddBookModal(null), []);
  const onSubmitAddBook = useCallback(
    (modal: NonNullable<AddBookModalState>, setId: string) =>
      submitAddBookMutation(modal, setId, busyAction, mutationDepsRef.current),
    [busyAction],
  );
  const onCloseWebImport = useCallback(() => setWebImportOpen(false), []);
  const onSubmitWebImport = useCallback(
    (url: string, name: string) =>
      submitWebImportMutation(url, name, busyAction, mutationDepsRef.current),
    [busyAction],
  );
  const onCloseHostModal = useCallback(() => setHostModal({ open: false }), []);
  const onSavedHost = useCallback(
    (saved: CloudHost) => {
      setHostModal({ open: false });
      invalidateLibraryHostFolders();
      void refreshCatalogs(true);
      showToast(lt(`Saved host "${saved.name}"`, `已保存云主机「${saved.name}」`));
    },
    [refreshCatalogs, showToast],
  );
  const onRemovedHost = useCallback(() => {
    setHostModal({ open: false });
    invalidateLibraryHostFolders();
    if (currentFolderIdRef.current.startsWith('host:')) {
      navigateToFolder('root', lt('All Spaces', '全部空间'));
    }
    void refreshCatalogs(true);
  }, [navigateToFolder, refreshCatalogs]);
  const onOpenHostAccessFromModal = useCallback((hostId: string) => {
    setHostModal({ open: false });
    setAccessDialog({ target: 'host', resourceIds: [`host:${hostId}`] });
  }, []);
  const onCloseStorageModal = useCallback(() => setStorageModalOpen(false), []);
  const onRefreshOverviewModal = useCallback(() => void handleRefreshOverview(), [handleRefreshOverview]);
  const onCloseAccessDialog = useCallback(() => setAccessDialog(null), []);
  const onCloseStudyExport = useCallback(() => setStudySetExport(null), []);
  const onRefreshCatalogsModal = useCallback(() => void refreshCatalogs(true), [refreshCatalogs]);

  return (
    <section
      className={`library-view${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`}
      data-tone={
        ['default', 'black', 'space', 'midnight', 'sage'].includes(
          store.preferences?.viewAppearance?.library?.theme ?? store.preferences?.theme ?? 'white',
        )
          ? 'dark'
          : 'light'
      }
      data-view-frozen={!active ? 'true' : undefined}
      style={!active ? { contain: 'layout style paint' } : undefined}
      aria-label={lt('Library', '资源库')}
      hidden={!active}
      inert={!active}
      onPointerDownCapture={(event) => {
        if ((event.target as Element | null)?.closest('.library-card-actions')) return;
        handleTelegramRipplePointerDown(event, '.library-nav-row, .library-file-card, .library-folder-card');
      }}
      onClickCapture={(event) => {
        if ((event.target as Element | null)?.closest('.library-card-actions')) return;
        handleTelegramRippleClick(event, '.library-nav-row, .library-file-card, .library-folder-card');
      }}
    >
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const list = Array.from(e.target.files ?? []);
          e.target.value = '';
          void handleUploadToCurrentFolder(list);
        }}
      />
      <input
        ref={readerImportInputRef}
        type="file"
        multiple
        accept=".pdf,.epub,.mobi,.azw3,.doc,.docx,.md,.markdown,.txt,.html"
        hidden
        onChange={(e) => {
          const list = Array.from(e.target.files ?? []);
          e.target.value = '';
          void handleImportReaderFiles(list);
        }}
      />

      <LibrarySidebar
        collapsed={sidebarCollapsed}
        hasReturnTo={Boolean(view.returnTo)}
        hasActiveSubView={Boolean(studioTarget || inspectTarget)}
        currentFolderId={currentFolderId}
        rootCardCount={unifiedShelfCards.length}
        workspaceCards={workspaceCards}
        messageCards={messageCards}
        studySetCount={studySets.length}
        readerDocCount={readerDocCount}
        savedClipCount={savedClips.length || undefined}
        onExpandHosts={handleExpandHosts}
        cloudHosts={cloudHosts}
        employeesById={employeesById}
        overview={overview}
        storageSegments={storageSegments}
        messagesSectionSignal={messagesSectionSignal}
        onBackToConversation={onBackToConversation}
        onCollapseSidebar={onCollapseSidebar}
        onNavigateToFolder={navigateToFolder}
        onOpenAccess={onOpenAccess}
        onOpenCreateStudySet={onOpenCreateStudySet}
        onOpenHostModal={onOpenHostModal}
        onOpenStorageModal={onOpenStorageModal}
        onReorderWorkspaces={onReorderWorkspaces}
        onReorderMessages={onReorderMessages}
        onReorderHosts={onReorderHosts}
      />

      <LibraryDropOverlay
        disabled={Boolean(studioTarget || inspectTarget)}
        canWriteCurrentFolder={canWriteCurrentFolder}
        currentFolderId={currentFolderId}
        onImportReaderFiles={handleImportReaderFiles}
        onUploadToCurrentFolder={handleUploadToCurrentFolder}
      >
        {studioTarget ? (
          <Suspense fallback={<div style={{ flex: 1, minWidth: 0, minHeight: 0 }} />}>
            <NativeStudyStudio
              target={studioTarget}
              {...({ active })}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={onToggleSidebar}
              hasReturnToConversation={Boolean(view.returnTo)}
              parentTrail={resolvedParentTrail}
              onSelectParentTrail={selectTrailFromStudio}
              registerBackHandler={registerViewerBack}
              onBackToShelf={closeStudioToShelf}
              onBackToConversation={view.returnTo ? onBackToConversation : undefined}
              employees={store.sessions}
              onOpenBotChat={onOpenBotChat}
              readerPaperTone={readerPaperTone}
              onChangeReaderPaperTone={handleChangeReaderPaperTone}
              onDataChanged={() => {
                invalidateLibraryAssetRoot('reader:library');
                invalidateLibraryFolderCache(currentFolderId);
                if (studioDataSyncTimerRef.current) window.clearTimeout(studioDataSyncTimerRef.current);
                studioDataSyncTimerRef.current = window.setTimeout(() => {
                  studioDataSyncTimerRef.current = 0;
                  void refreshCatalogs(true);
                }, 600);
              }}
            />
          </Suspense>
        ) : inspectTarget ? (
          <Suspense fallback={<div style={{ flex: 1, minWidth: 0, minHeight: 0 }} />}>
            <LibraryFileInspector
              key={`${inspectTarget.assetRoot}|${inspectTarget.initialFile}`}
              target={inspectTarget}
              active={active}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={onToggleSidebar}
              parentTrail={resolvedParentTrail}
              onSelectParentTrail={selectTrailFromInspector}
              registerBackHandler={registerViewerBack}
              onBack={closeInspectorToShelf}
              employees={store.sessions}
              onOpenBotChat={onOpenBotChat}
              onSaved={() => {
                invalidateLibraryFolderCache(currentFolderId);
                void loadCurrentFolder();
                void refreshCatalogs(true);
              }}
            />
          </Suspense>
        ) : (
          <>
            <LibraryTopbar
              sidebarCollapsed={sidebarCollapsed}
              currentTrail={currentTrail}
              resolveCrumbLabel={resolveCrumbLabel}
              canGoBack={canGoBack}
              canGoForward={canGoForward}
              searchQuery={searchQuery}
              searchInputRef={searchInputRef}
              viewMode={viewMode}
              currentFolderId={currentFolderId}
              canWriteCurrentFolder={canWriteCurrentFolder}
              activeHostInFolder={activeHostInFolder}
              busyAction={busyAction}
              onToggleSidebar={onToggleSidebar}
              onGoBack={goBack}
              onGoForward={goForward}
              onSelectTrail={pushTrail}
              onSearchChange={setSearchQuery}
              onSearchKeyDown={onSearchKeyDown}
              onClearSearch={onClearSearch}
              onViewModeChange={handleViewModeChange}
              onOpenChannelFeed={onOpenChannelFeed}
              onOpenHostSettings={onEditHost}
              onOpenMkdir={onOpenMkdir}
              onOpenWebImport={onOpenWebImport}
              onTriggerReaderImport={onTriggerReaderImport}
              onTriggerUpload={onTriggerUpload}
              onOpenPrimaryCreate={onOpenPrimaryCreate}
              botActivitySlot={
                <LibraryBotActivityDock
                  tasks={shelfBotBridge.tasks}
                  employees={store.sessions}
                  activeCount={shelfBotBridge.activeCount}
                  awaitingCount={shelfBotBridge.awaitingCount}
                  onApplyTask={shelfBotBridge.applyTask}
                  onCancelTask={shelfBotBridge.cancelTask}
                  onDismissTask={shelfBotBridge.dismissTask}
                  onLocateTask={onLocateShelfBotTask}
                  onOpenBotChat={onOpenBotChat}
                />
              }
            />

            {searchQuery.trim() ? (
              <LibrarySearchResults
                ref={searchResultsRef}
                searchQuery={searchQuery}
                searchDomain={searchDomain}
                searchResult={searchResult}
                searching={searching}
                cloudHosts={cloudHosts}
                onDomainChange={setSearchDomain}
                onOpenHit={openSearchHit}
                onClearSearch={onClearSearch}
              />
            ) : (
              <LibraryShelfStage
                isRootCategory={isRootCategory}
                currentFolderId={currentFolderId}
                pageHeaderInfo={pageHeaderInfo}
                viewMode={viewMode}
                displayedRootCards={displayedRootCards}
                folderEntries={sortedFolderEntries}
                folderLoading={folderLoading}
                folderLoadingMore={folderLoadingMore}
                folderNextOffset={folderNextOffset}
                folderSort={folderSort}
                folderSortDir={folderSortDir}
                showHidden={showHidden}
                folderError={folderError}
                selectedId={selectedId}
                canWriteCurrentFolder={canWriteCurrentFolder}
                activeEmployeeInFolder={activeEmployeeInFolder}
                activeGroupInFolder={activeGroupInFolder}
                activeChannelInFolder={activeChannelInFolder}
                activeHostInFolder={activeHostInFolder}
                cloudHosts={cloudHosts}
                employeesById={employeesById}
                channelsById={channelsById}
                shelfScrollRef={shelfScrollRef}
                listScrollRef={listScrollRef}
                shelfGridRef={shelfGridRef}
                listTableRef={listTableRef}
                lastFolderNavAtRef={lastFolderNavAtRef}
                onSelectId={setSelectedId}
                onSortChange={handleFolderSortChange}
                onHeaderSort={handleHeaderSort}
                onShowHiddenChange={handleShowHiddenChange}
                onLoadMore={() => void loadMoreCurrentFolder()}
                onOpenShelfCard={openShelfCard}
                onAskBotCard={onAskBotCard}
                onOpenHostModal={onOpenHostModal}
                onOpenCreateStudySet={onOpenCreateStudySet}
                onEditHost={onEditHost}
                onHostPermissions={onHostPermissions}
                onRenameStudySet={onRenameStudySet}
                onExportStudySet={onExportStudySet}
                onStudySetPermissions={onStudySetPermissions}
                onTrashStudySet={onTrashStudySet}
                onOpenEntry={onOpenEntry}
                onAskBotEntry={onAskBotEntry}
                onPushToMissionEntry={handlePushToMissionEntry}
                savedClips={savedClips}
                savedClipsLoading={savedClipsLoading}
                onOpenSavedClip={handleOpenSavedClip}
                onPushSavedClipToMission={handlePushSavedClipToMission}
                onAskBotSavedClip={handleAskBotSavedClip}
                onQuickLookEntry={openQuickLookForEntry}
                onAddBookToStudy={onAddBookToStudy}
                onRenameEntry={onRenameEntry}
                onTrashEntry={onTrashEntry}
                onTriggerReaderImport={onTriggerReaderImport}
                onTriggerUpload={onTriggerUpload}
                showToast={showToast}
              />
            )}
          </>
        )}
      </LibraryDropOverlay>

      <LibraryModals
        active={active}
        studySetCreateOpen={studySetCreateOpen}
        folderDialog={folderDialog}
        studySetRename={studySetRename}
        addBookModal={addBookModal}
        webImportOpen={webImportOpen}
        hostModal={hostModal}
        storageModalOpen={storageModalOpen}
        accessDialog={accessDialog}
        studySetExport={studySetExport}
        quickLook={quickLook}
        studySets={studySets}
        overview={overview}
        overviewLoading={overviewLoading}
        busyAction={busyAction}
        currentFolderId={currentFolderId}
        onCloseStudySetCreate={onCloseStudySetCreate}
        onCreateStudySet={onCreateStudySet}
        onCloseFolderDialog={onCloseFolderDialog}
        onSubmitFolderDialog={onSubmitFolderDialog}
        onCloseStudySetRename={onCloseStudySetRename}
        onSubmitStudySetRename={onSubmitStudySetRename}
        onCloseAddBook={onCloseAddBook}
        onSubmitAddBook={onSubmitAddBook}
        onCloseWebImport={onCloseWebImport}
        onSubmitWebImport={onSubmitWebImport}
        onCloseHostModal={onCloseHostModal}
        onSavedHost={onSavedHost}
        onRemovedHost={onRemovedHost}
        onOpenHostAccessFromModal={onOpenHostAccessFromModal}
        onCloseStorageModal={onCloseStorageModal}
        onRefreshOverview={onRefreshOverviewModal}
        onSelectOverviewDomain={handleSelectOverviewDomain}
        onSelectOverviewFile={handleSelectOverviewFile}
        onCloseAccessDialog={onCloseAccessDialog}
        onCloseStudyExport={onCloseStudyExport}
        onRefreshCatalogs={onRefreshCatalogsModal}
        onQuickLookOpenFull={onQuickLookOpenFull}
        onQuickLookClose={onQuickLookClose}
        showToast={showToast}
      />

      {active && selectedBotTarget && !modalOpen && !shelfBotComposer && (
        <LibrarySelectionBotBar
          target={selectedBotTarget}
          employees={store.sessions}
          busyEmployeeIds={shelfBotBridge.busyEmployeeIds}
          onInvokeAction={(target, action, empId, rect) =>
            openBotComposerForTarget(target, action, empId, rect)
          }
          onOpenBotChat={onOpenBotChat}
          onPushToMission={handlePushSelectionTargetToMission}
          onDismiss={() => setSelectedId(null)}
        />
      )}

      {active && shelfBotComposer && (
        <LibraryBotComposerPopover
          request={shelfBotComposer}
          employees={store.sessions}
          groups={shelfBotBridge.groups}
          busyEmployeeIds={shelfBotBridge.busyEmployeeIds}
          onDispatch={shelfBotBridge.dispatchTask}
          onOpenBotChat={onOpenBotChat}
          onClose={() => setShelfBotComposer(null)}
        />
      )}
    </section>
  );
}, (prev, next) => {
  if (!prev.active && !next.active) return true;
  return (
    prev.active === next.active &&
    prev.lang === next.lang &&
    prev.view === next.view &&
    prev.act === next.act &&
    prev.store.preferences?.language === next.store.preferences?.language &&
    prev.store.preferences?.theme === next.store.preferences?.theme &&
    prev.store.preferences?.themeColor === next.store.preferences?.themeColor &&
    prev.store.preferences?.readerPaperTone === next.store.preferences?.readerPaperTone &&
    prev.navigationIntent?.intentId === next.navigationIntent?.intentId &&
    prev.store.preferences?.viewAppearance?.library?.theme ===
      next.store.preferences?.viewAppearance?.library?.theme &&
    prev.store.preferences?.viewAppearance?.library?.themeColor ===
      next.store.preferences?.viewAppearance?.library?.themeColor &&
    libraryItemOrderEqual(
      prev.store.preferences?.libraryItemOrder,
      next.store.preferences?.libraryItemOrder,
    ) &&
    librarySessionsKey(prev.store.sessions) === librarySessionsKey(next.store.sessions)
  );
});

export const LibraryView = memo(function LibraryView(props: LibraryViewProps) {
  const { language } = useI18n();
  const lang = language || interfaceLanguage();
  return <LibraryViewInner {...props} lang={lang} />;
});
