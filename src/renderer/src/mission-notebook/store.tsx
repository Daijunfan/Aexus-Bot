import { pageReference } from '../../../shared/mission-notebook/core/links';
import { normalizeBlocks } from '../../../shared/mission-notebook/core/blocks';
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.58.1';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BacklinkEntry, Page, Workspace } from '../../../shared/mission-notebook/types';
import { WorkspaceSync } from '../../../shared/mission-notebook/core/sync';
import { DraftCheckpoint } from '../../../shared/mission-notebook/core/draftCheckpoint';
import type { WorkspacePatch } from '../../../shared/mission-notebook/core/patch';
import { finalizeProperties } from '../../../shared/mission-notebook/database/propertyData';
import { createTemplateRecord } from '../../../shared/mission-notebook/database/templatesModel';
import { applySystemValues } from '../../../shared/mission-notebook/database/relations';
import { validateSyncedSources } from '../../../shared/mission-notebook/content/references';
import { summarizeBlocks } from '../../../shared/mission-notebook/content/pageLinksSummary';
import {
  ancestors,
  duplicatePage,
  makePage,
  pageIndex,
  restorePage,
  trashPage,
} from '../../../shared/mission-notebook/model';
import {
  collectTaskRefsForPages,
  getPrimaryPageTaskRef,
  stripPageTaskRefs,
} from '../../../shared/mission-notebook/taskRefs';
import { syncPatchedTaskRowToCore } from './planning/taskDatabase';
import { emitAmbientFeedback } from '../chat/ambientFeedback';
import { mt, useI18n } from './i18nCatalog';

type ExecuteWorkspaceCommandFn =
  typeof import('../../../shared/mission-notebook/core/commands').executeWorkspaceCommand;

let cachedExecuteCommand: ExecuteWorkspaceCommandFn | null = null;
let commandsPromise: Promise<ExecuteWorkspaceCommandFn> | undefined;

export function ensureCommands(): Promise<ExecuteWorkspaceCommandFn> {
  if (cachedExecuteCommand) return Promise.resolve(cachedExecuteCommand);
  return (commandsPromise ||= import('../../../shared/mission-notebook/core/commands')
    .then((m) => {
      cachedExecuteCommand = m.executeWorkspaceCommand;
      return cachedExecuteCommand;
    })
    .catch((err) => {
      commandsPromise = undefined;
      throw err;
    }));
}

let activePrefetchPageBlocks: ((pageId: string) => void) | null = null;

export function prefetchPageBlocks(pageId: string): void {
  activePrefetchPageBlocks?.(pageId);
}

export type ModalState = {
  type:
    | 'button'
    | 'automations'
    | 'action-history'
    | 'inbox'
    | 'scheduler'
    | 'repeat'
    | 'reminder'
    | 'search'
    | 'settings'
    | 'appearance'
    | 'templates'
    | 'trash'
    | 'help'
    | 'import'
    | 'export'
    | 'move'
    | 'history'
    | 'conflicts'
    | 'operations'
    | 'access'
    | 'agent-tasks'
    | 'page-task-composer';
  pageId?: string;
  blockId?: string;
  propertyId?: string;
  ownerId?: string;
  query?: string;
  tab?: string;
  taskKind?: 'once' | 'repeat' | 'event' | 'mission';
  jobId?: string;
  missionId?: string;
  databaseId?: string;
  initialOnceDate?: string;
  initialEnabled?: boolean;
} | null;
type LocalNavCache = {
  activePageId: string | null;
  recent: string[];
  expanded: string[];
  pageTabs?: (string | null)[];
  activeTab?: number;
};

function resolveCachedNav(
  ws: Workspace,
  dataPath: string,
): { workspace: Workspace; cachedNav: LocalNavCache | null } {
  if (
    !dataPath ||
    typeof window === 'undefined' ||
    new URLSearchParams(window.location.search).has('printJob')
  ) {
    return { workspace: ws, cachedNav: null };
  }
  try {
    const cachedNav = JSON.parse(localStorage.getItem(`aexus-mission-nav:${dataPath}`) || 'null');
    if (cachedNav && cachedNav.revision === (ws.revision ?? 0)) {
      const validPage =
        cachedNav.activePageId === null ||
        ws.pages.some((p) => p.id === cachedNav.activePageId && !p.trashedAt);
      if (validPage) {
        const hasPageTabs = Array.isArray(cachedNav.pageTabs);
        const hasActiveTab = typeof cachedNav.activeTab === 'number';
        return {
          cachedNav,
          workspace: {
            ...ws,
            activePageId: cachedNav.activePageId,
            recent: Array.isArray(cachedNav.recent) ? cachedNav.recent : ws.recent,
            expanded: Array.isArray(cachedNav.expanded) ? cachedNav.expanded : ws.expanded,
            ...(hasPageTabs || hasActiveTab
              ? {
                  settings: {
                    ...ws.settings,
                    ...(hasPageTabs ? { pageTabs: cachedNav.pageTabs } : {}),
                    ...(hasActiveTab ? { activeTab: cachedNav.activeTab } : {}),
                  },
                }
              : {}),
          },
        };
      }
    }
  } catch {}
  return { workspace: ws, cachedNav: null };
}

function useStore() {
  useI18n();
  const initialSnapRef = useRef<{
    raw: Workspace;
    workspace: Workspace;
    dataPath: string;
    version: string;
    cachedNav: LocalNavCache | null;
    draft?: { loaded: boolean; value: any };
    backlinks?: Record<string, BacklinkEntry[]>;
  } | null | undefined>(undefined);
  if (initialSnapRef.current === undefined) {
    const snap = window.native?.peekPrewarmed?.() ?? null;
    if (snap?.workspace) {
      const resolved = resolveCachedNav(snap.workspace, snap.dataPath || '');
      initialSnapRef.current = {
        raw: snap.workspace,
        workspace: resolved.workspace,
        dataPath: snap.dataPath || '',
        version: snap.version || APP_VERSION,
        cachedNav: resolved.cachedNav,
        draft: snap.draft,
        backlinks: snap.backlinks,
      };
    } else {
      initialSnapRef.current = null;
    }
  }
  const init = initialSnapRef.current;

  const [workspace, setWorkspace] = useState<Workspace | null>(() => init?.workspace ?? null);
  const current = useRef<Workspace | null>(init?.workspace ?? null);
  const bootstrapBacklinksRef = useRef<Record<string, BacklinkEntry[]>>(init?.backlinks ?? {});
  const [loadError, setLoadError] = useState('');
  const [appVersion, setAppVersion] = useState(() => init?.version ?? APP_VERSION);
  const [dataPath, setDataPath] = useState(() => init?.dataPath || mt('Browser local storage', '浏览器本地存储'));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [modal, setModalState] = useState<ModalState>(null);
  const setModal = useCallback((next: ModalState) => {
    if (next) setPageMenu(null);
    setModalState(next);
  }, []);
  const [toast, setToast] = useState<{ message: string; undo?: () => void | boolean; kind?: 'error' } | null>(null);
  const [commentPanel, setCommentPanel] = useState<{
    pageId: string;
    blockId?: string;
    quote?: string;
    threadId?: string;
  } | null>(null);
  const [pageMenu, setPageMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [blockTarget, setBlockTarget] = useState<{ pageId: string; blockId: string; request: number } | null>(null);
  const [peekId, setPeekId] = useState<string | null>(null);
  const [peekMode, setPeekMode] = useState<'side' | 'center'>('side');
  const [navigation, setNavigation] = useState(() => ({
    items: [init?.workspace.activePageId ?? null] as (string | null)[],
    index: 0,
  }));
  const [agentEvents, setAgentEvents] = useState<{ pageId: string; event: any; seq: number }[]>([]);
  const revision = useRef(0);
  const sync = useRef<WorkspaceSync | null>(null);
  if (init && window.native && !sync.current) {
    sync.current = new WorkspaceSync(init.raw, window.native.api, { debounceMs: 120 });
  }
  const checkpoint = useRef<DraftCheckpoint | null>(null);
  const dataPathRef = useRef(init?.dataPath ?? '');
  const localNavRef = useRef<LocalNavCache | null>(init?.cachedNav ?? null);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingNavRef = useRef<{
    key: string;
    nav: LocalNavCache & { revision: number };
    activePagePayload: string;
  } | null>(null);
  const flushLocalNav = useCallback(() => {
    if (navTimerRef.current !== null) {
      clearTimeout(navTimerRef.current);
      navTimerRef.current = null;
    }
    const pending = pendingNavRef.current;
    if (!pending) return;
    pendingNavRef.current = null;
    try {
      localStorage.setItem(pending.key, JSON.stringify(pending.nav));
      localStorage.setItem('aexus-mission-active-page', pending.activePagePayload);
    } catch {}
  }, []);
  useEffect(() => () => flushLocalNav(), [flushLocalNav]);
  const saveLocalNav = useCallback(
    (
      nav: {
        activePageId: string | null;
        recent: string[];
        expanded: string[];
        pageTabs?: (string | null)[];
        activeTab?: number;
      },
      rev?: number,
    ) => {
      localNavRef.current = nav;
      const dp = dataPathRef.current;
      const key = dp ? `aexus-mission-nav:${dp}` : '';
      if (!key) return;
      pendingNavRef.current = {
        key,
        nav: { ...nav, revision: rev ?? current.current?.revision ?? 0 },
        activePagePayload: JSON.stringify({ dataPath: dp, activePageId: nav.activePageId }),
      };
      if (navTimerRef.current === null) {
        navTimerRef.current = setTimeout(flushLocalNav, 0);
      }
    },
    [flushLocalNav],
  );
  const [conflictId, setConflictId] = useState<string>();
  const notify = useCallback((message: string, undo?: () => void | boolean) => {
    emitAmbientFeedback({
      source: 'mission',
      tone: 'success',
      icon: 'check',
      label: message,
      durationMs: undo ? 5000 : 2600,
      ...(undo
        ? {
            action: {
              label: mt('Undo', '撤销'),
              onClick: () => {
                const handled = undo();
                if (handled !== true) {
                  emitAmbientFeedback({
                    source: 'mission',
                    tone: 'success',
                    icon: 'check',
                    label: mt('Undone', '操作已撤销'),
                  });
                }
              },
            },
          }
        : {}),
    });
  }, []);
  const notifyError = useCallback((message: string) => {
    emitAmbientFeedback({
      source: 'mission',
      tone: 'error',
      icon: 'warning',
      label: message,
      durationMs: 5000,
    });
  }, []);

  const persist = useCallback((next: Workspace) => {
    const id = ++revision.current;
    setSaving(true);
    const operation = window.native
      ? window.native.save(next)
      : Promise.resolve().then(() => {
          localStorage.setItem('mini-notion-workspace', JSON.stringify(next));
          return Date.now();
        });
    operation
      .then(() => {
        if (id === revision.current) {
          setSaving(false);
          setSaveError('');
        }
      })
      .catch((error) => {
        if (id === revision.current) {
          setSaving(false);
          setSaveError(String(error.message || error));
        }
      });
    return operation;
  }, []);

  const isPureNavigationUpdate = (prev: Workspace, cand: Workspace): boolean => {
    if (prev.pages !== cand.pages || prev.spaces !== cand.spaces || prev.name !== cand.name) return false;
    if (prev.inbox !== cand.inbox || prev.uniqueIds !== cand.uniqueIds || prev.scheduler !== cand.scheduler) {
      return false;
    }
    if (prev.settings !== cand.settings) {
      const sKeys = new Set([...Object.keys(prev.settings), ...Object.keys(cand.settings)]);
      for (const k of sKeys) {
        if (k === 'pageTabs' || k === 'activeTab') continue;
        if ((prev.settings as any)[k] !== (cand.settings as any)[k]) return false;
      }
    }
    return true;
  };

  const update = useCallback(
    (transform: (state: Workspace) => Workspace) => {
      if (!current.current) return;
      const prev = current.current;
      const candidate = transform(prev);
      if (candidate === prev) return;
      // Fast 0ms path for pure UI navigation (activePageId, expanded, recent, pageTabs) — zero disk commit!
      if (window.native && isPureNavigationUpdate(prev, candidate)) {
        saveLocalNav(
          {
            activePageId: candidate.activePageId,
            recent: candidate.recent,
            expanded: candidate.expanded,
            pageTabs: candidate.settings.pageTabs,
            activeTab: candidate.settings.activeTab,
          },
          candidate.revision,
        );
        current.current = candidate;
        if (sync.current) {
          sync.current.confirmed = {
            ...sync.current.confirmed,
            activePageId: candidate.activePageId,
            recent: candidate.recent,
            expanded: candidate.expanded,
            settings: candidate.settings,
          };
          (sync.current as any).projected = undefined;
        }
        setWorkspace(candidate);
        return;
      }
      const next = finalizeProperties(prev, candidate, 'gui');
      validateSyncedSources(next);
      if (next === prev) return;
      saveLocalNav(
        {
          activePageId: next.activePageId,
          recent: next.recent,
          expanded: next.expanded,
          pageTabs: next.settings.pageTabs,
          activeTab: next.settings.activeTab,
        },
        next.revision,
      );
      current.current = next;
      setWorkspace(next);
      if (sync.current) sync.current.update(next);
      else void persist(next).catch(() => {});
    },
    [persist, saveLocalNav],
  );

  const attachSyncEngine = useCallback((engine: WorkspaceSync, withCheckpoint: boolean) => {
    if (withCheckpoint) {
      checkpoint.current = window.native?.saveDraft
        ? new DraftCheckpoint(
            (value) => window.native!.saveDraft!(value),
            (error) => setSaveError(String(error)),
          )
        : null;
    }
    return engine.subscribe((state) => {
      let ws = state.workspace;
      const nav = localNavRef.current;
      if (nav) {
        const activeValid =
          nav.activePageId === null ||
          ws.pages.some((p) => p.id === nav.activePageId && !p.trashedAt);
        if (activeValid && ws.activePageId !== nav.activePageId) {
          ws = {
            ...ws,
            activePageId: nav.activePageId,
            recent: nav.recent,
            expanded: nav.expanded,
            settings: {
              ...ws.settings,
              ...(nav.pageTabs !== undefined ? { pageTabs: nav.pageTabs } : {}),
              ...(nav.activeTab !== undefined ? { activeTab: nav.activeTab } : {}),
            },
          };
        }
      }
      if (ws !== current.current) {
        current.current = ws;
        setWorkspace(ws);
      }
      setSaving(state.saving);
      setSaveError(state.error);
      setConflictId(state.conflictId);
      try {
        if (checkpoint.current) {
          checkpoint.current.update({
            patches: state.pending,
            conflictId: state.conflictId,
            error: state.error,
          });
          return;
        }
        if (state.pending.length) {
          localStorage.setItem(
            'mini-notion-pending',
            JSON.stringify({
              patches: state.pending,
              conflictId: state.conflictId,
              error: state.error,
            }),
          );
        } else {
          localStorage.removeItem('mini-notion-pending');
        }
      } catch {
        setSaveError(
          mt(
            'Unable to retain the pending draft. Keep the app open and retry saving.',
            '无法保留待保存草稿，请保持应用打开并重试保存',
          ),
        );
      }
    });
  }, []);

  const load = useCallback(async () => {
    performance.mark('mini:workspace-load-start');
    setLoadError('');
    try {
      const result = window.native?.loadSerialized
        ? JSON.parse(await window.native.loadSerialized()) as Awaited<ReturnType<NonNullable<typeof window.native>['load']>>
        : window.native ? await window.native.load() : {
            workspace: JSON.parse(
              localStorage.getItem('mini-notion-workspace') || 'null',
            ) as Workspace | null,
            dataPath: mt('Browser local storage', '浏览器本地存储'),
          };
      // The single-writer service has already normalized and validated its
      // snapshot. Re-normalizing every page in the renderer doubles cold-start
      // work (including all rich blocks), so only migrate browser-only data.
      performance.mark('mini:workspace-load-result');
      if ((result as { backlinks?: Record<string, BacklinkEntry[]> })?.backlinks) {
        bootstrapBacklinksRef.current = (result as { backlinks?: Record<string, BacklinkEntry[]> }).backlinks!;
      }
      let next: Workspace;
      if (window.native && result.workspace) {
        next = result.workspace;
      } else if (window.native) {
        const initialized = await window.native.api('workspace.init');
        if (initialized.error && initialized.error.code !== 'ALREADY_INITIALIZED')
          throw new Error(initialized.error.message);
        const loaded = initialized.workspace ? null : await window.native.load();
        if (loaded?.backlinks) bootstrapBacklinksRef.current = loaded.backlinks;
        if (initialized.workspace || loaded?.workspace) {
          next = (initialized.workspace || loaded?.workspace)!;
        } else {
          const [{ normalizeWorkspace }, { createWorkspace }] = await Promise.all([
            import('../../../shared/mission-notebook/core/normalize'),
            import('../../../shared/mission-notebook/seed'),
          ]);
          next = normalizeWorkspace(createWorkspace(), true);
        }
      } else {
        const [{ normalizeWorkspace }, { createWorkspace }] = await Promise.all([
          import('../../../shared/mission-notebook/core/normalize'),
          import('../../../shared/mission-notebook/seed'),
        ]);
        next = normalizeWorkspace(result.workspace || createWorkspace(), true);
      }
      if (window.native) {
        // Load a persisted draft before subscribing to live workspace events.
        // An incoming refresh can otherwise clear the stored draft before recovery.
        const saved = window.native?.loadDraft ? await window.native.loadDraft() : JSON.parse(localStorage.getItem('mini-notion-pending') || '[]');
        const engine = new WorkspaceSync(next, window.native.api, { debounceMs: 120 });
        sync.current = engine;
        attachSyncEngine(engine, true);
        const pending = (Array.isArray(saved) ? saved : saved?.patches || []) as WorkspacePatch[];
        if (pending.length) {
          engine.recover(
            pending,
            saved?.conflictId
              ? { id: saved.conflictId, message: saved.error || mt('There is a concurrent draft to resolve', '有待处理的并发草稿') }
              : undefined,
          );
          if (saved?.conflictId) {
            const response = await window.native.api('conflict.get', { id: saved.conflictId });
            if (response.result?.resolvedAt)
              engine.receive({
                type: 'state',
                workspace: engine.confirmed,
                revision: engine.confirmed.revision || 0,
                resolution: {
                  id: saved.conflictId,
                  patchId: response.result.patch.id,
                  strategy: response.result.strategy,
                },
              });
          }
        }
        next = engine.workspace;
      }
      performance.mark('mini:workspace-state-ready');
      dataPathRef.current = result.dataPath || '';
      const resolvedNav = resolveCachedNav(next, dataPathRef.current);
      if (resolvedNav.cachedNav) {
        localNavRef.current = resolvedNav.cachedNav;
        next = resolvedNav.workspace;
      }
      current.current = next;
      setWorkspace(next);
      void ensureCommands().catch(() => {});
      setDataPath(result.dataPath);
      setAppVersion('version' in result ? (result.version as string) : APP_VERSION);
      setNavigation({ items: [next.activePageId], index: 0 });
      if (!window.native && !result.workspace) await persist(next);
      await window.native?.rendererReady?.();
    } catch (error) {
      setLoadError(String(error));
    }
  }, [persist, attachSyncEngine]);
  useEffect(() => {
    const unsubscribe = window.native?.onState((event) => sync.current?.receive(event));
    const stopFlush = window.native?.onFlush(async () => {
      flushLocalNav();
      const engine = sync.current;
      if (checkpoint.current && engine) {
        if (!engine.pending.length && !engine.conflictId && !engine.error && !checkpoint.current.hasPending()) {
          return;
        }
        // First make pending edits recoverable, then wait briefly for the main
        // commit. A retained conflict/draft is recovered on the next open.
        checkpoint.current.update({patches:engine.pending,conflictId:engine.conflictId,error:engine.error});
        await checkpoint.current.flush();
        let timer:ReturnType<typeof setTimeout>|undefined;
        try { await Promise.race([engine.flush(),new Promise<void>(resolve=>{timer=setTimeout(resolve,2000)})]); }
        finally { clearTimeout(timer); }
        checkpoint.current.update({patches:engine.pending,conflictId:engine.conflictId,error:engine.error});
        await checkpoint.current.flush();
        return;
      }
      await engine?.flush();
      if (engine?.error) {
        // Standalone notes can close offline once the latest draft is durable.
        try {
          localStorage.setItem('mini-notion-pending', JSON.stringify({
            patches: engine.pending, conflictId: engine.conflictId, error: engine.error,
          }));
        } catch (error) {
          // DOMException properties are lost across Electron's context bridge.
          throw new Error(mt(`Unable to save the local draft: ${(error as Error).message || String(error)}`, `无法保存本地草稿：${(error as Error).message || String(error)}`));
        }
      }
    });
    if (init && window.native && sync.current) {
      let cancelled = false;
      const engine = sync.current;
      const offSync = attachSyncEngine(engine, false);
      const hydratePrewarmed = async () => {
        try {
          performance.mark('mini:workspace-load-start');
          const saved = init.draft?.loaded
            ? (void window.native!.loadDraft?.(), init.draft.value)
            : window.native!.loadDraft
              ? await window.native!.loadDraft()
              : JSON.parse(localStorage.getItem('mini-notion-pending') || '[]');
          if (cancelled) return;
          checkpoint.current = window.native!.saveDraft
            ? new DraftCheckpoint(
                (value) => window.native!.saveDraft!(value),
                (error) => setSaveError(String(error)),
              )
            : null;
          const pending = (Array.isArray(saved) ? saved : saved?.patches || []) as WorkspacePatch[];
          if (pending.length) {
            const conflict = saved?.conflictId
              ? {
                  id: saved.conflictId,
                  message: saved.error || mt('There is a concurrent draft to resolve', '有待处理的并发草稿'),
                }
              : undefined;
            if (engine.pending.length === 0) {
              engine.recover(pending, conflict);
            } else {
              engine.pending = [...pending, ...engine.pending];
              (engine as any).projected = undefined;
              if (conflict) {
                engine.conflictId = conflict.id;
                engine.error = conflict.message;
              }
              (engine as any).emit?.();
              void engine.flush();
            }
            if (saved?.conflictId) {
              const response = await window.native!.api('conflict.get', { id: saved.conflictId });
              if (!cancelled && response.result?.resolvedAt) {
                engine.receive({
                  type: 'state',
                  workspace: engine.confirmed,
                  revision: engine.confirmed.revision || 0,
                  resolution: {
                    id: saved.conflictId,
                    patchId: response.result.patch.id,
                    strategy: response.result.strategy,
                  },
                });
              }
            }
          } else if (engine.pending.length > 0 && checkpoint.current) {
            checkpoint.current.update({
              patches: engine.pending,
              conflictId: engine.conflictId,
              error: engine.error,
            });
          }
          performance.mark('mini:workspace-state-ready');
          void window.native?.rendererReady?.();
        } catch (error) {
          if (!cancelled) setLoadError(String(error));
        }
      };
      void hydratePrewarmed();
      void ensureCommands().catch(() => {});
      return () => {
        cancelled = true;
        offSync();
        unsubscribe?.();
        stopFlush?.();
      };
    }
    void load();
    return () => {
      unsubscribe?.();
      stopFlush?.();
    };
  }, [load, attachSyncEngine, flushLocalNav]);
  useEffect(() => {
    const off = window.native?.onAgent?.((event) =>
      setAgentEvents((previous) => [...previous.slice(-200), { ...event, seq: Date.now() + Math.random() }]),
    );
    return () => off?.();
  }, []);

  const navigate = useCallback(
    (id: string | null, blockId?: string, tab?: number | 'new') => {
      if (id) { const reference = pageReference(id); id = reference.pageId; blockId ||= reference.blockId; }
      const state = current.current;
      if (!state || (id && !state.pages.some((p) => p.id === id && !p.trashedAt))) return;
      let tabs = state.settings.pageTabs;
      let activeTab = Math.min(state.settings.activeTab || 0, (tabs?.length || 1) - 1);
      if (tab === 'new') {
        tabs = tabs || [state.activePageId];
        const existing = id ? tabs.indexOf(id) : -1;
        activeTab = existing >= 0 ? existing : tabs.length;
        if (existing < 0) tabs = [...tabs, id];
      } else if (typeof tab === 'number') activeTab = tab;
      else if (tabs) tabs = tabs.map((value, index) => index === activeTab ? id : value);
      setBlockTarget(id && blockId ? { pageId: id, blockId, request: Date.now() } : null);
      setModal(null);
      setPageMenu(null);
      setCommentPanel(null);
      setPeekId(null);
      setNavigation((nav) =>
        nav.items[nav.index] === id
          ? nav
          : { items: [...nav.items.slice(0, nav.index + 1), id], index: nav.index + 1 },
      );
      update((s) => ({
        ...s,
        activePageId: id,
        ...(tabs ? { settings: { ...s.settings, pageTabs: tabs, activeTab } } : {}),
        recent: id ? [id, ...s.recent.filter((p) => p !== id)].slice(0, 20) : s.recent,
        expanded: id ? [...new Set([...s.expanded, ...ancestors(s.pages, id).map((p) => p.id)])] : s.expanded,
      }));
    },
    [update],
  );

  const closeTab = (index: number) => {
    const state = current.current; if (!state?.settings.pageTabs) return;
    const tabs = state.settings.pageTabs.filter((_, i) => i !== index);
    const previous = state.settings.activeTab || 0;
    const activeTab = Math.max(0, Math.min(previous > index ? previous - 1 : previous, tabs.length - 1));
    const id = tabs[activeTab] || null;
    update(s => ({ ...s, settings: { ...s.settings, pageTabs: tabs.length ? tabs : [null], activeTab }, activePageId: id && s.pages.some(page => page.id === id && !page.trashedAt) ? id : null }));
    setBlockTarget(null); setModal(null); setPeekId(null);
  };

  const go = (direction: number) => {
    const index = navigation.index + direction;
    if (index < 0 || index >= navigation.items.length) return;
    const id = navigation.items[index];
    setNavigation({ ...navigation, index });
    update((s) => ({ ...s, activePageId: s.pages.some((p) => p.id === id && !p.trashedAt) ? id : null, ...(s.settings.pageTabs ? { settings: { ...s.settings, pageTabs: s.settings.pageTabs.map((value, position) => position === (s.settings.activeTab || 0) ? id : value) } } : {}) }));
    setModal(null);
    setPeekId(null);
  };

  const hydratingIds = useRef(new Set<string>());
  const hydratePageBlocks = useCallback((ids: string[]) => {
    const loader = window.native?.loadPageBlocks;
    const ws = current.current;
    if (!loader || !ws) return;
    const needed: string[] = [];
    for (const pid of ids) {
      if (!pid || hydratingIds.current.has(pid)) continue;
      const p = ws.pages.find((item) => item.id === pid);
      if (p && (p as Page & { _blocksDeferred?: boolean })._blocksDeferred) needed.push(pid);
    }
    if (!needed.length) return;
    for (const id of needed) hydratingIds.current.add(id);
    void loader(needed)
      .then((res) => {
        if (!res?.pages || !current.current) return;
        const applyHydrated = (wsState: Workspace): Workspace => {
          let mutated = false;
          const pages = wsState.pages.map((p: any) => {
            if (!p._blocksDeferred || !Object.hasOwn(res.pages, p.id)) return p;
            mutated = true;
            const { _blocksDeferred: _d, _todos: _t, ...rest } = p;
            return { ...rest, blocks: res.pages[p.id] };
          });
          return mutated ? { ...wsState, pages } : wsState;
        };
        if (sync.current) {
          sync.current.confirmed = applyHydrated(sync.current.confirmed);
          (sync.current as any).projected = undefined;
        }
        const nextWs = sync.current ? sync.current.workspace : applyHydrated(current.current);
        current.current = nextWs;
        setWorkspace(nextWs);
      })
      .catch(() => {})
      .finally(() => {
        for (const id of needed) hydratingIds.current.delete(id);
      });
  }, []);

  const prefetchPageBlocks = useCallback(
    (pageId: string) => {
      if (pageId) hydratePageBlocks([pageId]);
    },
    [hydratePageBlocks],
  );

  useEffect(() => {
    activePrefetchPageBlocks = prefetchPageBlocks;
    return () => {
      if (activePrefetchPageBlocks === prefetchPageBlocks) {
        activePrefetchPageBlocks = null;
      }
    };
  }, [prefetchPageBlocks]);

  useEffect(() => {
    if (!workspace) return;
    const needed: string[] = [];
    if (workspace.activePageId) needed.push(workspace.activePageId);
    if (peekId) needed.push(peekId);
    if (needed.length) hydratePageBlocks(needed);
  }, [workspace?.activePageId, peekId, workspace?.pages, hydratePageBlocks]);

  const getBacklinks = useCallback(
    (targetPageId: string, sourcePages?: Page[]): Array<{ page: Page; snippet: string }> => {
      const pages = sourcePages ?? current.current?.pages;
      if (!pages?.length || !targetPageId) return [];
      const pageMap = pageIndex(pages);
      const deferredIds = new Set<string>();
      for (const p of pages) {
        if (p._blocksDeferred && !p.trashedAt) deferredIds.add(p.id);
      }

      const bySourceId = new Map<string, { page: Page; snippet: string }>();

      for (const candidate of pages) {
        if (
          candidate.id === targetPageId ||
          candidate.trashedAt ||
          candidate._blocksDeferred ||
          !candidate.blocks?.length
        ) {
          continue;
        }
        const snippet = summarizeBlocks(candidate.blocks).links.get(targetPageId);
        if (snippet !== undefined) {
          bySourceId.set(candidate.id, { page: candidate, snippet });
        }
      }

      const baseline = bootstrapBacklinksRef.current[targetPageId];
      if (baseline?.length) {
        for (const entry of baseline) {
          if (entry.pageId === targetPageId || !deferredIds.has(entry.pageId)) continue;
          if (bySourceId.has(entry.pageId)) continue;
          const sourcePage = pageMap.get(entry.pageId);
          if (!sourcePage || sourcePage.trashedAt) continue;
          bySourceId.set(entry.pageId, { page: sourcePage, snippet: entry.snippet });
        }
      }

      return Array.from(bySourceId.values());
    },
    [],
  );

  const patch = useCallback(
    (id: string, changes: Partial<Page>) => {
      try {
        const stateSnapshot = current.current;
        const prevPage = stateSnapshot?.pages.find((p) => p.id === id);
        const changeKeys = Object.keys(changes);
        const blocksOnlyFastPath =
          stateSnapshot &&
          prevPage &&
          !prevPage.syncedSource &&
          changeKeys.length === 1 &&
          changeKeys[0] === 'blocks';
        if (blocksOnlyFastPath) {
          const updatedAt = Date.now();
          const normalized = normalizeBlocks(changes.blocks!);
          const next: Workspace = {
            ...stateSnapshot,
            pages: stateSnapshot.pages.map((page) => {
              if (page.id !== id) return page;
              const { _blocksDeferred: _d, ...rest } = page as any;
              return { ...rest, blocks: normalized, updatedAt };
            }),
          };
          current.current = next;
          setWorkspace(next);
          if (sync.current) sync.current.update(next);
          else void persist(next).catch(() => {});
          return true;
        }
        update((state) => {
          const next = {
            ...state,
            pages: state.pages.map((page) => {
              if (page.id !== id) return page;
              const merged = { ...page, ...changes, updatedAt: Date.now() } as any;
              if ('blocks' in changes) delete merged._blocksDeferred;
              return merged;
            }),
          };
          return changes.values ? applySystemValues(next, id, changes.values) : next;
        });
        if (prevPage && getPrimaryPageTaskRef(prevPage)) {
          void syncPatchedTaskRowToCore(prevPage, changes, {
            onRollback: (snapshot) => {
              update((state) => ({
                ...state,
                pages: state.pages.map((page) =>
                  page.id === snapshot.id
                    ? { ...page, title: snapshot.title, values: snapshot.values, updatedAt: Date.now() }
                    : page,
                ),
              }));
            },
            onError: (message) => notify(message),
          });
        }
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error));
        return false;
      }
    },
    [update, notify, persist],
  );
  const create = useCallback(
    (overrides: Partial<Page> = {}, open = true, templateId?: string | null, viewId?: string) => {
      const state = current.current!;
      const parent = state.pages.find((page) => page.id === overrides.parentId);
      let page: Page;
      let next: Workspace;
      if (parent?.database && !overrides.database && !overrides.templateFor) {
        const created = createTemplateRecord(state, parent.id, overrides, templateId, viewId);
        page = created.page;
        next = created.workspace;
      } else {
        page = makePage(overrides);
        next = { ...state, pages: [...state.pages, page] };
      }
      update(() => ({
        ...next,
        ...(open
          ? {
              activePageId: page.id,
              recent: [page.id, ...next.recent.filter((p) => p !== page.id)].slice(0, 20),
            }
          : {}),
        expanded: page.parentId ? [...new Set([...next.expanded, page.parentId])] : next.expanded,
      }));
      if (open) navigate(page.id);
      return page;
    },
    [update, navigate],
  );
  const command = useCallback(
    (method: string, params: Record<string, any> = {}) => {
      if (cachedExecuteCommand) {
        const operation = cachedExecuteCommand(current.current, method, params, {
          folderMode: !!window.native?.folderMode,
        });
        if (operation.changed && operation.workspace) update(() => operation.workspace!);
        return operation.result;
      }
      void ensureCommands()
        .then((execute) => {
          const operation = execute(current.current, method, params, {
            folderMode: !!window.native?.folderMode,
          });
          if (operation.changed && operation.workspace) update(() => operation.workspace!);
        })
        .catch((error) => notifyError(error instanceof Error ? error.message : String(error)));
      return undefined as any;
    },
    [update, notifyError],
  );
  const runCommand = useCallback(
    async <T = any>(method: string, params: Record<string, any> = {}): Promise<T> => {
      const execute = await ensureCommands();
      const operation = execute(current.current, method, params, {
        folderMode: !!window.native?.folderMode,
      });
      if (operation.changed && operation.workspace) update(() => operation.workspace!);
      return operation.result as T;
    },
    [update],
  );

  const restoreMany = useCallback(
    (ids: string[]) => {
      if (!ids.length) return;
      const linkedTasks = current.current
        ? collectTaskRefsForPages(current.current.pages, ids, { includeTrashed: true })
        : [];
      update((s) => ids.reduce((acc, itemId) => restorePage(acc, itemId), s));
      if (linkedTasks.length > 0) {
        void sync.current?.flush();
        notify(
          linkedTasks.length === 1
            ? linkedTasks[0].kind === 'schedule'
              ? mt('Page restored and linked Core schedule re-enabled', '已恢复页面，并同步恢复关联的 Core 定时任务')
              : mt('Page restored and linked Core mission re-enabled', '已恢复页面，并同步恢复关联的 Core 督办任务')
            : mt(
                `Restored and re-enabled ${linkedTasks.length} linked Core tasks`,
                `已恢复页面，并同步恢复 ${linkedTasks.length} 项关联 Core 任务`,
              ),
        );
      } else {
        notify(
          ids.length === 1
            ? mt('Page restored', '页面已恢复')
            : mt(`Restored ${ids.length} pages`, `已恢复 ${ids.length} 个页面`),
        );
      }
    },
    [update, notify],
  );
  const restore = useCallback((id: string) => restoreMany([id]), [restoreMany]);

  const trash = useCallback(
    (id: string) => {
      const linkedTasks = current.current
        ? collectTaskRefsForPages(current.current.pages, [id], { includeTrashed: false })
        : [];
      const finalizeTrashTabs = (next: Workspace): Workspace => {
        if (!next.settings?.pageTabs?.length) return next;
        const trashedIds = new Set(next.pages.filter((p) => p.trashedAt).map((p) => p.id));
        trashedIds.add(id);
        const filteredTabs = next.settings.pageTabs.filter((tabId) => !tabId || !trashedIds.has(tabId));
        const pageTabs = filteredTabs.length ? filteredTabs : [next.activePageId ?? null];
        const activeTab = Math.min(next.settings.activeTab ?? 0, pageTabs.length - 1);
        return {
          ...next,
          settings: { ...next.settings, pageTabs, activeTab },
        };
      };
      const finishTrashUi = () => {
        setPageMenu(null);
        setPeekId(null);
        if (linkedTasks.length > 0) {
          void sync.current?.flush();
          notify(
            linkedTasks.length === 1
              ? linkedTasks[0].kind === 'schedule'
                ? mt('Task moved to Trash & Core schedule stopped', '已移到回收站，并同步停止删除 Core 定时任务')
                : mt('Task moved to Trash & Core mission stopped', '已移到回收站，并同步停止删除 Core 督办任务')
              : mt(
                  `Moved to Trash & stopped ${linkedTasks.length} linked Core tasks`,
                  `已移到回收站，并同步停止删除 ${linkedTasks.length} 项关联 Core 任务`,
                ),
            () => {
              restore(id);
              return true;
            },
          );
          return;
        }
        notify(mt('Page moved to trash', '页面已移到回收站'), () => {
          restore(id);
          return true;
        });
      };
      const isTemplate = current.current?.pages.some((page) => page.id === id && Boolean(page.templateFor));
      if (isTemplate && !cachedExecuteCommand) {
        void ensureCommands().then((execute) => {
          update((s) => {
            const next = s.pages.find((page) => page.id === id)?.templateFor
              ? execute(s, 'template.delete', { templateId: id }).workspace!
              : trashPage(s, id);
            return finalizeTrashTabs(next);
          });
          finishTrashUi();
        });
        return;
      }
      update((s) => {
        const next =
          s.pages.find((page) => page.id === id)?.templateFor && cachedExecuteCommand
            ? cachedExecuteCommand(s, 'template.delete', { templateId: id }).workspace!
            : trashPage(s, id);
        return finalizeTrashTabs(next);
      });
      finishTrashUi();
    },
    [update, notify, restore],
  );
  const trashMany = useCallback(
    (ids: string[]) => {
      if (!ids.length) return;
      if (ids.length === 1) {
        trash(ids[0]);
        return;
      }
      const linkedTasks = current.current
        ? collectTaskRefsForPages(current.current.pages, ids, { includeTrashed: false })
        : [];
      update((state) => ids.reduce((acc, itemId) => trashPage(acc, itemId), state));
      setPageMenu(null);
      if (peekId && ids.includes(peekId)) setPeekId(null);
      if (linkedTasks.length > 0) {
        void sync.current?.flush();
        notify(
          mt(
            `Moved ${ids.length} page(s) to Trash & stopped ${linkedTasks.length} linked Core ${linkedTasks.length === 1 ? 'task' : 'tasks'}`,
            `已将 ${ids.length} 条记录移到回收站，并同步停止删除 ${linkedTasks.length} 项关联 Core 任务`,
          ),
          () => {
            restoreMany(ids);
            return true;
          },
        );
      } else {
        notify(mt(`Moved ${ids.length} page(s) to Trash`, `已将 ${ids.length} 个页面移到回收站`), () => {
          restoreMany(ids);
          return true;
        });
      }
    },
    [update, notify, trash, restoreMany, peekId],
  );
  const removePermanently = (id: string) => {
    if (!current.current?.pages.some((p) => p.id === id)) return;
    if (cachedExecuteCommand) {
      try {
        return command('page.purge', { pageId: id, confirm: true });
      } catch (error) {
        notifyError(error instanceof Error ? error.message : String(error));
        return undefined;
      }
    }
    void ensureCommands()
      .then((execute) => {
        if (!current.current?.pages.some((p) => p.id === id)) return;
        const operation = execute(
          current.current,
          'page.purge',
          { pageId: id, confirm: true },
          { folderMode: !!window.native?.folderMode },
        );
        if (operation.changed && operation.workspace) update(() => operation.workspace!);
      })
      .catch((error) => notifyError(error instanceof Error ? error.message : String(error)));
  };
  const duplicate = useCallback(
    (id: string) => {
      if (!current.current) return;
      const sourcePage = current.current.pages.find((p) => p.id === id);
      const result = duplicatePage(current.current, id);
      const cleanedWorkspace =
        sourcePage?.parentId && getPrimaryPageTaskRef(sourcePage)
          ? {
              ...result.workspace,
              pages: result.workspace.pages.map((p) =>
                p.id === result.id && getPrimaryPageTaskRef(p)
                  ? { ...p, values: stripPageTaskRefs(p.values) }
                  : p,
              ),
            }
          : result.workspace;
      update(() => cleanedWorkspace);
      navigate(result.id);
      notify(mt('Page duplicate created', '已创建页面副本'));
    },
    [navigate, notify, update],
  );
  const move = (id: string, parentId: string | null, beforeId?: string) => {
    try {
      return command('page.move', { pageId: id, parentId, beforeId });
    } catch (error) {
      notifyError(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };
  const toggleExpanded = (id: string) =>
    update((s) => ({
      ...s,
      expanded: s.expanded.includes(id) ? s.expanded.filter((p) => p !== id) : [...s.expanded, id],
    }));
  const setting = useCallback(
    (changes: Partial<Workspace['settings']>) =>
      update((s) => ({ ...s, settings: { ...s.settings, ...changes } })),
    [update],
  );
  const retrySave = useCallback(async () => {
    if (!current.current) return false;
    if (sync.current) {
      await sync.current.flush();
      return sync.current.retry();
    }
    try {
      await persist(current.current);
      return true;
    } catch {
      return false;
    }
  }, [persist]);

  const getCurrentPage = useCallback((id: string) => current.current?.pages.find((page) => page.id === id), []);

  const callNotebookApi = useCallback(
    async (method: string, params: Record<string, any> = {}) => {
      if (!window.native) return runCommand(method, params);
      const response = await window.native!.api(method, params);
      if (response.workspace)
        sync.current?.receive({ type: 'state', workspace: response.workspace, revision: response.revision });
      else if (response.delta)
        sync.current?.receive({ type: 'delta', delta: response.delta, revision: response.revision });
      if (response.error) throw new Error(response.error.message);
      return response.result;
    },
    [runCommand],
  );

  const resolveConflict = useCallback((strategy: 'local' | 'remote') => sync.current?.resolve(strategy), []);

  return useMemo(
    () => ({
      blockTarget,
      setBlockTarget,
      getCurrentPage,
      getBacklinks,
      prefetchPageBlocks,
      api: callNotebookApi,
      workspace,
      command,
      runCommand,
      update,
      patch,
      create,
      navigate,
      closeTab,
      go,
      navigation,
      trash,
      trashMany,
      restore,
      restoreMany,
      removePermanently,
      duplicate,
      move,
      toggleExpanded,
      setting,
      load,
      loadError,
      dataPath,
      appVersion,
      saving,
      saveError,
      retrySave,
      conflictId,
      resolveConflict,
      modal,
      setModal,
      toast,
      notify,
      notifyError,
      commentPanel,
      setCommentPanel,
      pageMenu,
      setPageMenu,
      peekId,
      setPeekId,
      peekMode,
      setPeekMode,
      agentEvents,
    }),
    [
      blockTarget,
      getCurrentPage,
      getBacklinks,
      prefetchPageBlocks,
      callNotebookApi,
      workspace,
      command,
      runCommand,
      update,
      patch,
      create,
      navigate,
      closeTab,
      go,
      navigation,
      trash,
      trashMany,
      restore,
      restoreMany,
      removePermanently,
      duplicate,
      move,
      toggleExpanded,
      setting,
      load,
      loadError,
      dataPath,
      appVersion,
      saving,
      saveError,
      retrySave,
      conflictId,
      resolveConflict,
      modal,
      toast,
      notify,
      notifyError,
      commentPanel,
      pageMenu,
      peekId,
      peekMode,
      agentEvents,
    ],
  );
}

const StoreContext = createContext<ReturnType<typeof useStore> | null>(null);
export const WorkspaceProvider = ({ children }: { children: ReactNode }) => (
  <StoreContext.Provider value={useStore()}>{children}</StoreContext.Provider>
);
export function useWorkspace() {
  const context = useContext(StoreContext);
  if (!context) throw new Error('WorkspaceProvider is missing');
  return context;
}
