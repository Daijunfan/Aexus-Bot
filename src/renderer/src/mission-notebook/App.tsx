import { LoadingSurface } from './components/LoadingSurface';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, Component, lazy, Suspense, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Check,
  ChevronsRight,
  CircleAlert,
  Columns2,
  Expand,
  FileOutput,
  House,
  ListTodo,
  LoaderCircle,
  LockKeyhole,
  MoreHorizontal,
  MessageSquare,
  PanelLeft,
  Plus,
  ShieldCheck,
  Star,
  Upload,
  X,
} from 'lucide-react';
import { interfaceLanguage, useI18n } from '../i18n';
import { useWorkspace } from './store';
import { ancestors, pageIndex, resolveHostPageId } from '../../../shared/mission-notebook/model';
import { IconButton, PageIcon } from './ui';
import { Sidebar } from './components/Sidebar';
import { loadPageView, loadedContent, preloadNativePage } from './components/loadContent';
import type { Page } from '../../../shared/mission-notebook/types';
const DeferredPageView = lazy(loadPageView);
function PageView(props: { page: Page; theme: 'light' | 'dark'; peek?: boolean }) {
  const [Surface] = useState(() => loadedContent.PageView || DeferredPageView);
  return <Surface {...props} />;
}
import { Home } from './components/Home';
const FolderDocument = lazy(() =>
  import('./components/FolderDocument').then((module) => ({ default: module.FolderDocument })),
);
const PageMenu = lazy(() => import('./components/PageMenu').then((m) => ({ default: m.PageMenu })));
import { AppearanceTheme, appAppearanceStyle, contentColorStyle } from './appearance';
import { hasVisibleOverlay, isMissionSurfaceActive } from './presentation';
import { FindBar } from './components/FindBar';
import { MissionBotActivityDock, MissionBotGlobalHost, openMissionBotComposer } from './components/MissionBotBridge';
import { useAgentTaskLiveSync } from './planning/TaskRecordControlBar';
import { useSurfaceMotion, playMessageMotion } from '../chat/surfaceMotion';
import { emitAmbientFeedback } from '../chat/ambientFeedback';
import { openHubEntity } from '../navigation/hubRouter';
import {
  recordHubHistoryLocation,
  registerHubContextActions,
  type HubContextAction,
} from '../navigation/hubActivityStore';
import { clientModSymbol } from '../utils/clientPlatform';
import { buildDailyBriefPageData, findTodayDailyPage } from './missionInnovations';
import {
  jumpToStudyMindMap,
  materializePageToStudyMindMap,
  sendMissionPageToStudyLibrary,
} from './sendToStudyLibrary';

const Automations = lazy(() => import('./actions/Automations').then((m) => ({ default: m.Automations })));
const ButtonEditor = lazy(() => import('./actions/Buttons').then((m) => ({ default: m.ButtonEditor })));
const ActionHistory = lazy(() => import('./actions/Buttons').then((m) => ({ default: m.ActionHistory })));
const RepeatDialog = lazy(() => import('./scheduling/RepeatDialog').then((m) => ({ default: m.RepeatDialog })));
const ReminderDialog = lazy(() => import('./scheduling/Reminders').then((m) => ({ default: m.ReminderDialog })));
const Search = lazy(() => import('./components/Search').then((m) => ({ default: m.Search })));
const PageAppearanceDialog = lazy(() =>
  import('./components/AppearanceControls').then((m) => ({ default: m.PageAppearanceDialog })),
);
const Templates = lazy(() => import('./components/Dialogs').then((m) => ({ default: m.Templates })));
const Trash = lazy(() => import('./components/Dialogs').then((m) => ({ default: m.Trash })));
const HelpDialog = lazy(() => import('./components/Dialogs').then((m) => ({ default: m.HelpDialog })));
const ImportDialog = lazy(() => import('./components/Dialogs').then((m) => ({ default: m.ImportDialog })));
const ExportDialog = lazy(() => import('./components/Dialogs').then((m) => ({ default: m.ExportDialog })));
const MoveDialog = lazy(() => import('./components/Dialogs').then((m) => ({ default: m.MoveDialog })));
const HistoryDialog = lazy(() => import('./components/Dialogs').then((m) => ({ default: m.HistoryDialog })));
const Conflicts = lazy(() => import('./components/Conflicts').then((m) => ({ default: m.Conflicts })));
const Operations = lazy(() => import('./components/Operations').then((m) => ({ default: m.Operations })));
const Comments = lazy(() => import('./components/Comments').then((m) => ({ default: m.Comments })));
const NotebookAccessDialog = lazy(() =>
  import('./components/NotebookAccessDialog').then((m) => ({ default: m.NotebookAccessDialog })),
);
const AgentTasksHubModal = lazy(() =>
  import('./planning/AgentTasksHubModal').then((m) => ({ default: m.AgentTasksHubModal })),
);
const AgentTaskComposerModal = lazy(() =>
  import('./planning/AgentTaskComposerModal').then((m) => ({ default: m.AgentTaskComposerModal })),
);

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

function PeekOverlay({
  peekPage,
  peekMode,
  closing = false,
  pageMap,
  untitledLabel,
  theme,
  onClose,
  onExpand,
  onMore,
}: {
  peekPage: Page;
  peekMode: string;
  closing?: boolean;
  pageMap?: Map<string, Page> | null;
  untitledLabel: string;
  theme: 'light' | 'dark';
  onClose: () => void;
  onExpand: () => void;
  onMore: (element: HTMLElement) => void;
}) {
  const overlayRef = useSurfaceMotion<HTMLDivElement>(peekMode === 'center' ? 'dialog' : 'panel');
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!closing) return;
    const overlayEl = overlayRef.current;
    const panelEl = panelRef.current;
    const a1 = overlayEl
      ? playMessageMotion(overlayEl, [{ opacity: 1 }, { opacity: 0 }], 150)
      : null;
    const a2 = panelEl
      ? playMessageMotion(
          panelEl,
          peekMode === 'center'
            ? [
                { opacity: 1, transform: 'scale(1)' },
                { opacity: 0, transform: 'scale(0.975)' },
              ]
            : [
                { opacity: 1, transform: 'translate3d(0, 0, 0)' },
                { opacity: 0, transform: 'translate3d(24px, 0, 0)' },
              ],
          150,
        )
      : null;
    return () => {
      a1?.cancel();
      a2?.cancel();
    };
  }, [closing, peekMode, overlayRef]);

  return (
    <div
      ref={overlayRef}
      data-message-exit={closing ? 'true' : undefined}
      style={closing ? { pointerEvents: 'none' } : undefined}
      className={`peek-overlay ${peekMode === 'center' ? 'center-peek' : ''}`}
      onMouseDown={(e) => {
        if (!closing && e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={panelRef} className="peek-panel" role="dialog" aria-label={peekPage.title || untitledLabel}>
        <div className="peek-toolbar">
          <IconButton label={mt('Close peek', '关闭预览')} onClick={onClose}>
            <ChevronsRight size={18} />
          </IconButton>
          <IconButton label={mt('Open full page', '以完整页面打开')} onClick={onExpand}>
            <Expand size={15} />
          </IconButton>
          <span>
            {(() => {
              if (!peekPage.parentId || !pageMap) return undefined;
              const allPages = [...pageMap.values()];
              const hostId = resolveHostPageId(allPages, peekPage.id);
              if (hostId && hostId !== peekPage.id) {
                return pageMap.get(hostId)?.title;
              }
              return pageMap.get(peekPage.parentId)?.title;
            })()}
          </span>
          <IconButton
            label={mt('More actions', '预览页面更多操作')}
            onClick={(e) => onMore(e.currentTarget)}
          >
            <MoreHorizontal size={18} />
          </IconButton>
        </div>
        <Suspense fallback={<LoadingSurface />}>
          <PageView key={peekPage.id} page={peekPage} theme={theme} peek />
        </Suspense>
      </div>
    </div>
  );
}

function ToastBanner({
  toast,
  onUndo,
}: {
  toast: { message: string; undo?: () => void | boolean; kind?: 'info' | 'error' };
  onUndo: () => void;
}) {
  const toastRef = useSurfaceMotion<HTMLDivElement>('toast');
  return (
    <div
      ref={toastRef}
      className={`toast${toast.kind === 'error' ? ' toast-error' : ''}`}
      role={toast.kind === 'error' ? 'alert' : 'status'}
    >
      {toast.kind === 'error' ? <CircleAlert size={16} /> : <Check size={16} />}
      <span>{toast.message}</span>
      {toast.undo && (
        <button onClick={onUndo}>
          {mt('Undo', '撤销')}
        </button>
      )}
    </div>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: '' };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  handleSoftRecover = () => {
    this.setState({ error: '' });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('aexus:mission-soft-recover'));
    }
  };
  render() {
    return this.state.error ? (
      <div className="startup-state">
        <CircleAlert size={32} />
        <h2>{mt('Unable to display page', '页面暂时无法显示')}</h2>
        <p>{this.state.error}</p>
        <button className="primary-button" onClick={this.handleSoftRecover}>
          {mt('Reload workspace', '恢复加载')}
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}

export default function App({
  embeddedHost = false,
  hostTone,
  active = true,
}: {
  embeddedHost?: boolean;
  hostTone?: 'light' | 'dark';
  active?: boolean;
} = {}) {
  useI18n();
  useAgentTaskLiveSync(active);
  const store = useWorkspace();
  const {
    workspace: ws,
    loadError,
    load,
    saving,
    saveError,
    retrySave,
    create,
    patch,
    navigate,
    go,
    navigation,
    setting,
    setModal,
    modal,
    toast,
    notify,
    setPageMenu,
    pageMenu,
    peekId,
    peekMode,
    setPeekId,
  } = store;

  const shellRef = useRef<HTMLDivElement>(null);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const [find, setFind] = useState(false);
  const [narrowViewport, setNarrowViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 760px)').matches
      : false,
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [homeMode, setHomeMode] = useState<'dashboard' | 'graph'>('dashboard');
  const [zenFocus, setZenFocus] = useState(false);
  const [splitPageId, setSplitPageId] = useState<string | null>(null);
  const [splitRatio, setSplitRatio] = useState<number>(52);
  const [splitDragging, setSplitDragging] = useState(false);
  const splitStageRef = useRef<HTMLDivElement | null>(null);
  const splitPrimaryRef = useRef<HTMLDivElement | null>(null);
  const splitResizerRef = useRef<HTMLDivElement | null>(null);
  const pendingSplitRatioRef = useRef<number>(52);
  const splitRafRef = useRef<number>(0);
  const cleanupSplitResizeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const onZen = (event: Event) => {
      const next = Boolean((event as CustomEvent<{ active?: boolean }>).detail?.active);
      setZenFocus(next);
      window.dispatchEvent(new CustomEvent('mini:zen-sync', { detail: { active: next } }));
    };
    const onSplitOpen = (event: Event) => {
      const targetId = (event as CustomEvent<{ pageId?: string | null }>).detail?.pageId;
      if (!targetId) {
        setSplitPageId(null);
        return;
      }
      setSplitPageId(targetId);
    };
    const onSplitToggle = (event: Event) => {
      const currentId = (event as CustomEvent<{ currentPageId?: string }>).detail?.currentPageId;
      setSplitPageId((cur) => {
        if (cur) return null;
        const all = stateRef.current.ws?.pages || [];
        const candidate = all.find(
          (p) =>
            !p.trashedAt &&
            !p.templateFor &&
            p.id !== currentId &&
            (!p.sourceFile || p.sourceFile.kind === 'directory'),
        );
        return candidate ? candidate.id : currentId || null;
      });
    };
    const onFocusPage = (event: Event) => {
      const targetId = (event as CustomEvent<{ pageId?: string }>).detail?.pageId;
      if (!targetId) return;
      stateRef.current.navigate(targetId);
      setZenFocus(true);
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('mini:zen-sync', { detail: { active: true } }));
      }, 40);
    };
    const onEsc = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !active || !isMissionSurfaceActive(shellRef.current, active) || !zenFocus || modal?.type || peekId) return;
      if (
        hasVisibleOverlay(
          '.bn-suggestion-menu, [role="menu"], [role="listbox"], [data-page-style-popover="true"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      setZenFocus(false);
      window.dispatchEvent(new CustomEvent('mini:zen-sync', { detail: { active: false } }));
    };
    window.addEventListener('mini:zen-mode', onZen);
    window.addEventListener('mini:split-open', onSplitOpen);
    window.addEventListener('mini:split-toggle', onSplitToggle);
    window.addEventListener('mini:focus-page', onFocusPage);
    window.addEventListener('keydown', onEsc, true);
    return () => {
      window.removeEventListener('mini:zen-mode', onZen);
      window.removeEventListener('mini:split-open', onSplitOpen);
      window.removeEventListener('mini:split-toggle', onSplitToggle);
      window.removeEventListener('mini:focus-page', onFocusPage);
      window.removeEventListener('keydown', onEsc, true);
    };
  }, [active, zenFocus, modal?.type, peekId]);

  useEffect(() => {
    const dismissInactiveOverlays = () => {
      setPageMenu(null);
      setMobileDrawerOpen(false);
      setModal(null);
      setPeekId(null);
      setFind(false);
      store.setCommentPanel(null);
      window.dispatchEvent(new CustomEvent('mini:surface-inactive'));
    };
    if (!active || !isMissionSurfaceActive(shellRef.current, active)) {
      dismissInactiveOverlays();
      if (!active) return;
    }
    if (typeof MutationObserver !== 'function' || typeof document === 'undefined') return;
    let wasActive = isMissionSurfaceActive(shellRef.current, active);
    const syncSurface = () => {
      const nowActive = isMissionSurfaceActive(shellRef.current, active);
      if (wasActive && !nowActive) {
        dismissInactiveOverlays();
      }
      wasActive = nowActive;
    };
    const observer = new MutationObserver(syncSurface);
    if (document.documentElement) {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-presentation'],
      });
    }
    for (let cur: Element | null = shellRef.current; cur; cur = cur.parentElement) {
      observer.observe(cur, {
        attributes: true,
        attributeFilter: ['hidden', 'inert', 'data-view-frozen', 'style'],
      });
    }
    return () => observer.disconnect();
  }, [active, setModal, setPageMenu, setPeekId, store.setCommentPanel]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('mini:split-sync', { detail: { pageId: splitPageId } }));
  }, [splitPageId]);

  useEffect(() => {
    if (!ws?.activePageId && zenFocus) {
      setZenFocus(false);
      window.dispatchEvent(new CustomEvent('mini:zen-sync', { detail: { active: false } }));
    }
  }, [ws?.activePageId, zenFocus]);

  const theme: 'light' | 'dark' = embeddedHost
    ? (hostTone ?? 'light')
    : ws?.settings.theme === 'system'
      ? systemDark
        ? 'dark'
        : 'light'
      : ws?.settings.theme || 'light';

  const appearanceSignature = JSON.stringify(ws?.settings.appearance || {});
  const pages = ws?.pages;
  const pageMap = useMemo(() => (pages ? pageIndex(pages) : undefined), [pages]);
  const activePage = ws?.activePageId ? pageMap?.get(ws.activePageId) : undefined;
  const page = activePage && !activePage.trashedAt ? activePage : undefined;
  const rawSplitPage = splitPageId ? pageMap?.get(splitPageId) : undefined;
  const splitPage = rawSplitPage && !rawSplitPage.trashedAt ? rawSplitPage : undefined;
  const splitSelectablePages = useMemo(
    () =>
      (pages || []).filter(
        (p) => !p.trashedAt && !p.templateFor && (!p.sourceFile || p.sourceFile.kind === 'directory'),
      ),
    [pages],
  );
  const abortSplitResize = () => {
    if (cleanupSplitResizeRef.current) {
      const fn = cleanupSplitResizeRef.current;
      cleanupSplitResizeRef.current = null;
      fn();
    }
  };

  useEffect(() => {
    if ((!active || !splitPage || narrowViewport) && cleanupSplitResizeRef.current) {
      abortSplitResize();
    }
  }, [active, splitPage, narrowViewport]);

  useEffect(
    () => () => {
      abortSplitResize();
    },
    [],
  );

  const startSplitResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !splitStageRef.current) return;
    event.preventDefault();
    abortSplitResize();
    const pointerId = event.pointerId;
    const resizerEl = event.currentTarget;
    try {
      resizerEl.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }
    pendingSplitRatioRef.current = splitRatio;
    setSplitDragging(true);
    const onMove = (ev: PointerEvent) => {
      const stage = splitStageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.min(74, Math.max(26, ((ev.clientX - rect.left) / rect.width) * 100));
      const nextRatio = Math.round(pct * 10) / 10;
      pendingSplitRatioRef.current = nextRatio;
      if (splitPrimaryRef.current) {
        splitPrimaryRef.current.style.flexBasis = `${nextRatio}%`;
      }
      if (!splitRafRef.current) {
        splitRafRef.current = requestAnimationFrame(() => {
          splitRafRef.current = 0;
          setSplitRatio(pendingSplitRatioRef.current);
        });
      }
    };
    const onStop = () => {
      cleanupSplitResizeRef.current = null;
      if (splitRafRef.current) {
        cancelAnimationFrame(splitRafRef.current);
        splitRafRef.current = 0;
      }
      setSplitRatio(pendingSplitRatioRef.current);
      setSplitDragging(false);
      try {
        if (resizerEl.hasPointerCapture(pointerId)) {
          resizerEl.releasePointerCapture(pointerId);
        }
      } catch {
        /* ignore */
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onStop);
      window.removeEventListener('pointercancel', onStop);
      window.removeEventListener('blur', onStop);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    const onVisibility = () => {
      if (document.hidden) onStop();
    };
    cleanupSplitResizeRef.current = onStop;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onStop);
    window.addEventListener('pointercancel', onStop);
    window.addEventListener('blur', onStop);
    document.addEventListener('visibilitychange', onVisibility);
  };
  const peekedPage = peekId ? pageMap?.get(peekId) : undefined;
  const peekPage = peekedPage && !peekedPage.trashedAt ? peekedPage : undefined;
  const [renderedPeek, setRenderedPeek] = useState<{ page: Page; mode: string } | null>(() =>
    peekPage ? { page: peekPage, mode: peekMode } : null,
  );
  const [peekClosing, setPeekClosing] = useState(false);

  useEffect(() => {
    if (peekPage) {
      setRenderedPeek({ page: peekPage, mode: peekMode });
      setPeekClosing(false);
      return;
    }
    if (!renderedPeek) return;
    const reduceMotion =
      !active ||
      (typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (reduceMotion) {
      setRenderedPeek(null);
      setPeekClosing(false);
      return;
    }
    setPeekClosing(true);
    const timer = window.setTimeout(() => {
      setRenderedPeek(null);
      setPeekClosing(false);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [peekPage, peekMode, active]);

  useEffect(() => {
    const onSoftRecover = () => {
      void load();
    };
    window.addEventListener('aexus:mission-soft-recover', onSoftRecover);
    return () => window.removeEventListener('aexus:mission-soft-recover', onSoftRecover);
  }, [load]);

  useEffect(() => {
    if (!active || !ws) return;
    recordHubHistoryLocation({
      kind: 'mission',
      pageId: page ? page.id : 'home',
      title: page ? page.title || mt('Untitled', '无标题') : mt('Mission Overview', 'Mission 概览'),
    });
  }, [active, !!ws, page?.id, page?.title]);

  useEffect(() => {
    if (!active || !ws) return;
    const mod = clientModSymbol();
    const actions: HubContextAction[] = [];
    const targetPage = peekPage || page;
    if (targetPage) {
      const pageLabel = targetPage.title?.trim() || mt('Untitled', '无标题');
      actions.push({
        id: `mission:ai-cowrite:${targetPage.id}`,
        title: mt(`Ask AI Bot to Collaborate on "${pageLabel}"`, `派 AI 员工协写「${pageLabel}」`),
        subtitle: mt('Summarize, expand, review, or generate subpage', '总结、扩写、审阅或生成汇报子页'),
        keywords: 'ai bot collaborate summarize mission cowrite 协写 总结',
        badge: 'Mission',
        run: () => {
          openMissionBotComposer({
            title: mt('AI Co-Write & Collaborate', 'AI 员工协写与协作'),
            subtitle: pageLabel,
            source: targetPage.database
              ? {
                  kind: 'database',
                  databaseId: targetPage.id,
                  databaseTitle: pageLabel,
                  pageId: targetPage.id,
                  pageTitle: pageLabel,
                }
              : {
                  kind: 'page',
                  pageId: targetPage.id,
                  pageTitle: pageLabel,
                },
            defaultAction: targetPage.database ? 'db.plan-rows' : 'page.summarize',
            defaultTarget: targetPage.database ? 'database-rows' : 'page-append',
          });
        },
      });
      actions.push({
        id: `mission:schedule:${targetPage.id}`,
        title: mt(`Deploy Scheduled / Event Bot on "${pageLabel}"`, `为「${pageLabel}」布置定时/事件巡检 Bot`),
        subtitle: mt('Auto-writes Bot briefings back to this Mission page', '执行完成后自动将简报与溯源回写至当前议题页'),
        keywords: 'schedule watch monitor recurring cron event 定时 巡检 督办',
        badge: 'Mission',
        run: () => setModal({ type: 'page-task-composer', pageId: targetPage.id }),
      });
      actions.push({
        id: `mission:archive-library:${targetPage.id}`,
        title: mt(`Archive "${pageLabel}" to Library Reader`, `将「${pageLabel}」归档沉淀至 Library 阅读器`),
        subtitle: mt('Export clean Markdown directly into Library Study Shelf', '一键导出并沉淀为 Library 可伴读文献'),
        keywords: 'library reader archive export study 归档 沉淀 阅读器',
        badge: 'Mission → Library',
        run: async () => {
          const { title, documentId } = await sendMissionPageToStudyLibrary(targetPage, ws);
          emitAmbientFeedback({
            icon: 'check',
            tone: 'success',
            label: mt(`Archived "${title}" to Library`, `已将「${title}」归档沉淀至 Library`),
            action: {
              label: mt('Open in Library', '在 Library 打开'),
              onClick: () => {
                if (documentId) void openHubEntity({ kind: 'reader', documentId, title });
                else void openHubEntity({ kind: 'library', section: 'files', query: title });
              },
            },
          });
        },
      });
      if (!targetPage.database) {
        actions.push({
          id: `mission:mindmap:${targetPage.id}`,
          title: mt(`Materialize "${pageLabel}" into Study MindMap`, `将「${pageLabel}」转化为 Library 思维导图`),
          subtitle: mt('Preserves mission:// / aexus:// block provenance on every card', '所有导图节点自动保留双向溯源锚点'),
          keywords: 'mindmap study cards library 思维导图 脑图',
          badge: 'Mission → Library',
          run: async () => {
            const { studySetId, rootCardId, title } = await materializePageToStudyMindMap(targetPage);
            emitAmbientFeedback({
              icon: 'sparkles',
              tone: 'success',
              label: mt(`Created Study MindMap "${title}"`, `已转化为思维导图「${title}」`),
              action: {
                label: mt('Open MindMap', '打开思维导图'),
                onClick: () => void jumpToStudyMindMap(studySetId, rootCardId),
              },
            });
          },
        });
      }
    }
    actions.push({
      id: 'mission:open-today',
      title: mt("Open Today's Intelligence Brief", '打开今日情报手记'),
      subtitle: mt('Jump to or create today’s cross-view brief page', '直达或创建今日跨视图情报汇总页'),
      keywords: 'today daily brief 今日 手记 简报',
      badge: 'Mission',
      run: () => {
        const existing = findTodayDailyPage(ws.pages);
        if (existing) navigate(existing.id);
        else {
          const created = create(buildDailyBriefPageData(), true);
          navigate(created.id);
        }
      },
    });
    actions.push({
      id: 'mission:new-page',
      title: mt('New Mission Topic Page', '新建 Mission 议题页面'),
      shortcut: `${mod}N`,
      keywords: 'new page create mission 新建 议题 页面',
      badge: 'Mission',
      run: () => {
        create();
      },
    });
    return registerHubContextActions('mission-active', actions);
  }, [active, ws, page?.id, page?.title, peekPage?.id, peekPage?.title, create, navigate, setModal]);

  const canBack = navigation.index > 0;
  const canForward = navigation.index < navigation.items.length - 1;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 760px)');
    const syncNarrow = () => {
      setNarrowViewport(mq.matches);
      if (!mq.matches) setMobileDrawerOpen(false);
    };
    syncNarrow();
    mq.addEventListener('change', syncNarrow);
    return () => mq.removeEventListener('change', syncNarrow);
  }, []);

  useEffect(() => {
    setMobileDrawerOpen(false);
  }, [ws?.activePageId]);

  useEffect(() => {
    if (modal?.type || !active) setMobileDrawerOpen(false);
  }, [modal?.type, active]);

  useEffect(() => {
    if (!ws || !active) return;
    if (page && (!page.sourceFile || page.sourceFile.kind === 'directory')) {
      preloadNativePage();
      return;
    }
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void });
    if (typeof ric.requestIdleCallback === 'function') {
      const id = ric.requestIdleCallback(() => preloadNativePage(), { timeout: 2200 });
      return () => ric.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => preloadNativePage(), 650);
    return () => window.clearTimeout(timer);
  }, [!!ws, active, page?.id]);

  useLayoutEffect(() => {
    if (ws && !performance.getEntriesByName('mini:shell-committed').length) {
      performance.mark('mini:shell-committed');
    }
  }, [!!ws]);

  useEffect(() => {
    if (embeddedHost) return;
    const query = matchMedia('(prefers-color-scheme: dark)');
    const change = () => setSystemDark(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, [embeddedHost]);

  useLayoutEffect(() => {
    if (embeddedHost) {
      // Never mutate the host documentElement; host theme tokens own root colors.
      return;
    }
    document.documentElement.dataset.theme = theme;
    const root = document.documentElement;
    const values = appAppearanceStyle(ws?.settings.appearance, theme);
    for (const [name, value] of Object.entries(values)) root.style.setProperty(name, value);
    root.dataset.palette = ws?.settings.appearance?.palette || 'classic';
    root.dataset.wallpaper = ws?.settings.appearance?.wallpaper || 'none';
    root.dataset.motion = ws?.settings.appearance?.motion || 'system';
    root.dataset.density = ws?.settings.appearance?.density || 'comfortable';
    root.dataset.agentMessages = ws?.settings.appearance?.agentMessages || 'bubble';
    return () => {
      for (const name of Object.keys(values)) root.style.removeProperty(name);
    };
  }, [embeddedHost, theme, appearanceSignature]);

  useEffect(() => {
    if (!embeddedHost && ws) {
      window.native?.setTheme(window.native.folderMode ? theme : ws.settings.theme);
    }
  }, [embeddedHost, ws?.settings.theme, theme]);

  useEffect(() => {
    if (!embeddedHost) {
      document.title = page ? `${page.title || mt('Untitled', '无标题')} — Mission` : mt('Mission Notebook', 'Mission 笔记本');
    }
    setFind(false);
  }, [embeddedHost, page?.id]);

  // Host commands and keyboard shortcuts read the latest store snapshot through
  // a ref so their listeners stay registered across every workspace update.
  const stateRef = useRef({
    ws, page, peekId, find, active, embeddedHost, store, modal, navigate, create, setModal,
    setting, go, retrySave, notify, setFind, setPeekId,
    narrowViewport, mobileDrawerOpen, setMobileDrawerOpen, canBack, canForward,
  });
  stateRef.current = {
    ws, page, peekId, find, active, embeddedHost, store, modal, navigate, create, setModal,
    setting, go, retrySave, notify, setFind, setPeekId,
    narrowViewport, mobileDrawerOpen, setMobileDrawerOpen, canBack, canForward,
  };

  useEffect(() => {
    const run = (name: string) => {
      const current = stateRef.current;
      if (!current.ws) return;
      if (name.startsWith('open-page:')) {
        const raw = name.slice('open-page:'.length);
        const hashIdx = raw.indexOf('#');
        if (hashIdx > 0) {
          current.navigate(raw.slice(0, hashIdx), raw.slice(hashIdx + 1) || undefined);
        } else {
          current.navigate(raw);
        }
        return;
      }
      if (name.startsWith('open-schedule:')) {
        const jobId = name.slice('open-schedule:'.length);
        current.setModal({ type: 'page-task-composer', jobId, pageId: current.ws.activePageId || undefined });
        return;
      }
      if (name.startsWith('open-mission:')) {
        const missionId = name.slice('open-mission:'.length);
        current.setModal({ type: 'page-task-composer', missionId, pageId: current.ws.activePageId || undefined });
        return;
      }
      if (name.startsWith('host-theme:')) {
        if (!current.embeddedHost) {
          const [, rawTheme] = name.split(':');
          const nextTheme = rawTheme === 'dark' ? 'dark' : 'light';
          if (current.ws.settings.theme !== nextTheme) current.setting({ theme: nextTheme });
        }
        return;
      }
      switch (name) {
        case 'new-tab':
          current.navigate(null, undefined, 'new');
          break;
        case 'new-page':
          current.create();
          break;
        case 'search':
          current.setModal({ type: 'search' });
          break;
        case 'space':
        case 'agent':
        case 'scheduler':
          current.setModal({ type: 'agent-tasks', pageId: current.ws.activePageId || undefined });
          break;
        case 'export':
          current.setModal({ type: 'export', pageId: current.peekId || current.page?.id });
          break;
        case 'import':
          current.setModal({ type: 'import', pageId: current.page?.id });
          break;
        case 'help':
          current.setModal({ type: 'help' });
          break;
        case 'find':
          current.setFind(true);
          break;
        case 'select-all': {
          const activeEl = document.activeElement;
          if (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) activeEl.select();
          else window.dispatchEvent(new Event('mini:select-all'));
          break;
        }
        case 'comment-selection':
          window.dispatchEvent(new Event('mini:comment-selection'));
          break;
        case 'selection-agent':
          window.dispatchEvent(new Event('mini:selection-agent'));
          break;
        case 'sidebar':
          if (current.narrowViewport) current.setMobileDrawerOpen((open) => !open);
          else current.setting({ sidebarHidden: !current.ws.settings.sidebarHidden });
          break;
        case 'back':
          current.go(-1);
          break;
        case 'forward':
          current.go(1);
          break;
        case 'home':
          current.navigate(null);
          break;
        case 'save':
          void current.retrySave().then((saved) =>
            current.notify(
              saved
                ? mt('All changes saved locally', '修改已自动保存在本机')
                : mt('Save failed; retry', '保存失败，请检查数据文件夹后重试'),
            ),
          );
          break;
      }
    };
    const off = window.native?.onCommand(run);
    const offUI = window.native?.onUI((event) => {
      const current = stateRef.current;
      const params = event.params || {};
      if (event.command === 'open-page') {
        if (params.mode === 'side' || params.mode === 'center') {
          current.store.setPeekMode(params.mode);
          current.setPeekId(params.pageId);
        } else current.navigate(params.pageId, params.blockId, params.mode === 'tab' ? 'new' : undefined);
        if (params.blockId && (params.mode === 'side' || params.mode === 'center')) {
          current.store.setBlockTarget({ pageId: params.pageId, blockId: params.blockId, request: Date.now() });
        }
      } else if (['button', 'automations', 'action-history'].includes(event.command)) {
        current.setModal({
          type: event.command as 'button' | 'automations' | 'action-history',
          pageId: params.pageId || current.page?.id,
          blockId: params.blockId,
          propertyId: params.propertyId,
          ownerId: params.ownerId,
        });
      } else if (event.command === 'comments') {
        current.store.setCommentPanel({
          pageId: params.pageId || current.peekId || current.page?.id,
          blockId: params.blockId,
          quote: params.quote,
        });
      } else if (event.command === 'calendar-day') {
        window.dispatchEvent(new CustomEvent('mini:calendar-day', { detail: params }));
      } else if (event.command === 'appearance') {
        current.setModal({ type: 'appearance', pageId: params.pageId });
      } else if (event.command === 'view-settings') {
        window.dispatchEvent(new CustomEvent('mini:view-settings', { detail: params }));
      } else if (event.command === 'search') {
        current.setModal({ type: 'search', query: params.query || '' });
      } else if (['trash', 'templates', 'conflicts', 'history', 'operations', 'repeat', 'import'].includes(event.command)) {
        current.setModal({
          type: event.command as 'trash' | 'templates' | 'conflicts' | 'history' | 'operations' | 'repeat' | 'import',
          pageId: params.pageId || current.page?.id,
          query: params.query,
        });
      } else if (event.command === 'close-dialog') {
        window.dispatchEvent(new CustomEvent('mini:calendar-day', { detail: { visible: false } }));
        window.dispatchEvent(new CustomEvent('mini:view-settings', { detail: { visible: false } }));
        current.setModal(null);
        current.setPeekId(null);
        current.setFind(false);
      } else run(event.command);
    });

    const isEditableTarget = (target: EventTarget | null) => {
      const el = target instanceof HTMLElement ? target : null;
      return !!el?.closest('input, textarea, select');
    };
    const hasOpenDomOverlay = () =>
      hasVisibleOverlay(
        '.modal-overlay:not([data-message-exit]), .popover-layer:not([data-message-exit]), .popover:not([data-message-exit]), .app-select-menu:not([data-message-exit]), [aria-modal="true"]:not([data-message-exit]):not([data-message-exit] *)',
      );
    const isOverlayBlocked = (target: EventTarget | null = document.activeElement) => {
      const current = stateRef.current;
      return (
        Boolean(current.modal || current.store.modal) ||
        hasOpenDomOverlay() ||
        isEditableTarget(target)
      );
    };
    const onShellHistoryHotkey = (event: Event) => {
      const current = stateRef.current;
      const custom = event as CustomEvent<{ delta?: number }>;
      const delta = custom.detail?.delta;
      if (!current.active || !isMissionSurfaceActive(shellRef.current, current.active) || typeof delta !== 'number' || isOverlayBlocked()) return;
      if (delta < 0 ? current.canBack : current.canForward) {
        event.preventDefault();
        run(delta < 0 ? 'back' : 'forward');
      }
    };
    const keydown = (e: KeyboardEvent) => {
      const current = stateRef.current;
      if (!current.active || !isMissionSurfaceActive(shellRef.current, current.active) || e.defaultPrevented || e.isComposing) return;
      const hasOpenOverlay = hasOpenDomOverlay();
      if (e.key === 'Escape') {
        if (hasOpenOverlay) return;
        if (current.store.modal) {
          current.setModal(null);
          return;
        }
        if (current.mobileDrawerOpen) {
          current.setMobileDrawerOpen(false);
          return;
        }
        if (current.find) current.setFind(false);
        else if (current.peekId) current.setPeekId(null);
      }
      if (hasOpenOverlay || current.modal || current.store.modal || !(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'p' && !e.shiftKey) {
        e.preventDefault();
        run('search');
        return;
      }
      const inEditable = isEditableTarget(e.target);
      if (key === '[' && !e.shiftKey && !e.altKey) {
        if (!isOverlayBlocked(e.target) && current.canBack) {
          e.preventDefault();
          run('back');
        }
        return;
      }
      if (key === ']' && !e.shiftKey && !e.altKey) {
        if (!isOverlayBlocked(e.target) && current.canForward) {
          e.preventDefault();
          run('forward');
        }
        return;
      }
      const commands: Record<string, string> = {
        n: 'new-page',
        t: 'new-tab',
        f: 'find',
        '\\': 'sidebar',
        s: 'save',
      };
      const mapped = e.shiftKey
        ? ({ e: 'export', i: 'import', m: 'comment-selection', j: 'selection-agent' } as Record<string, string>)[key]
        : commands[key];
      if (mapped && !(inEditable && ['n', 't'].includes(key))) {
        e.preventDefault();
        run(mapped);
      }
    };
    window.addEventListener('shell:history-hotkey', onShellHistoryHotkey);
    window.addEventListener('keydown', keydown);
    return () => {
      off?.();
      offUI?.();
      window.removeEventListener('shell:history-hotkey', onShellHistoryHotkey);
      window.removeEventListener('keydown', keydown);
    };
  }, []);

  const embeddedStyle = useMemo(
    () => (embeddedHost ? contentColorStyle(theme) : undefined),
    [embeddedHost, theme],
  );

  if (loadError) {
    return (
      <div className="startup-state">
        <CircleAlert size={32} />
        <h2>{mt('Could not load Mission workspace', '无法读取规划空间')}</h2>
        <p>{loadError}</p>
        <button className="primary-button" onClick={() => void load()}>
          {mt('Retry', '重试')}
        </button>
      </div>
    );
  }
  if (!ws) {
    return (
      <div className="startup-state">
        <LoaderCircle className="spin" size={26} />
        <p>{mt('Opening Mission workspace…', '正在打开规划空间…')}</p>
      </div>
    );
  }

  // Hide internal inline-database backing objects from breadcrumbs so record pages
  // trace cleanly to their enclosing host document page.
  const breadcrumbs = page
    ? ancestors(ws.pages, page.id).filter((anc) => !(anc.database && anc.parentId))
    : [];
  const openMenu = (id: string, element: HTMLElement) => {
    const r = element.getBoundingClientRect();
    setPageMenu({ id, x: r.right - 282, y: r.bottom + 5 });
  };
  const untitledLabel = mt('Untitled', '无标题');

  const pageTabs = ws.settings.pageTabs;
  const activeTabIndex = Math.min(ws.settings.activeTab || 0, Math.max(0, (pageTabs?.length || 1) - 1));

  return (
    <AppearanceTheme.Provider value={theme}>
      <div
        ref={shellRef}
        style={embeddedStyle}
        data-comments-open={store.commentPanel && pageMap?.has(store.commentPanel.pageId) ? 'true' : undefined}
        data-peek={peekPage && peekMode !== 'center' ? 'true' : undefined}
        data-has-tabs={pageTabs && pageTabs.length > 1 && !zenFocus ? 'true' : undefined}
        data-zen-focus={zenFocus ? 'true' : undefined}
        className={`app-shell ${!narrowViewport && (ws.settings.sidebarHidden || zenFocus) ? 'sidebar-hidden' : ''} ${narrowViewport && mobileDrawerOpen ? 'drawer-open' : ''} ${zenFocus ? 'zen-focus' : ''} hosted-folder embedded-plugin`}
      >
        {narrowViewport && mobileDrawerOpen && (
          <div
            className="mission-sidebar-backdrop"
            onClick={() => setMobileDrawerOpen(false)}
            aria-hidden="true"
          />
        )}
        {(narrowViewport ? mobileDrawerOpen : !ws.settings.sidebarHidden && !zenFocus) && (
          <Sidebar
            drawer={narrowViewport}
            homeMode={homeMode}
            onHomeModeChange={setHomeMode}
            onCloseDrawer={() => setMobileDrawerOpen(false)}
          />
        )}
        <main className="main-pane">
          {pageTabs && pageTabs.length > 1 && !zenFocus && (
            <div className="page-tabs" role="tablist" aria-label={mt('Open page tabs', '已打开页面标签')}>
              {pageTabs.map((tabPageId, index) => {
                const tabPage = tabPageId ? pageMap?.get(tabPageId) : undefined;
                const label = tabPageId
                  ? tabPage && !tabPage.trashedAt
                    ? tabPage.title || untitledLabel
                    : mt('Deleted page', '已删除页面')
                  : mt('Overview', '概览主页');
                const isSelected = index === activeTabIndex;
                return (
                  <div
                    key={`${tabPageId || 'home'}-${index}`}
                    role="tab"
                    aria-selected={isSelected}
                    className={`page-tab ${isSelected ? 'active' : ''}`}
                  >
                    <button
                      type="button"
                      className="page-tab-main"
                      onClick={() => navigate(tabPage && !tabPage.trashedAt ? tabPage.id : null, undefined, index)}
                    >
                      {tabPageId ? <PageIcon icon={tabPage?.icon} size={13} /> : <House size={13} />}
                      <span>{label}</span>
                    </button>
                    <button
                      type="button"
                      className="page-tab-close"
                      aria-label={mt(`Close tab ${label}`, `关闭标签页 ${label}`)}
                      onClick={(e) => {
                        e.stopPropagation();
                        store.closeTab(index);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
              <button
                type="button"
                className="page-tab-new"
                title={mt('New tab ⌘T', '新建标签页 ⌘T')}
                aria-label={mt('New tab', '新建标签页')}
                onClick={() => navigate(null, undefined, 'new')}
              >
                <Plus size={13} />
              </button>
            </div>
          )}
          <header className="topbar">
            <div className="topbar-left">
              {(narrowViewport || ws.settings.sidebarHidden || zenFocus) && (
                <IconButton
                  label={
                    narrowViewport && mobileDrawerOpen
                      ? mt('Collapse sidebar ⌘\\', '收起侧边栏 ⌘\\')
                      : mt('Expand sidebar ⌘\\', '展开侧边栏 ⌘\\')
                  }
                  aria-expanded={narrowViewport ? mobileDrawerOpen : false}
                  onClick={() => {
                    if (zenFocus) {
                      setZenFocus(false);
                      window.dispatchEvent(new CustomEvent('mini:zen-sync', { detail: { active: false } }));
                    }
                    if (narrowViewport) setMobileDrawerOpen((open) => !open);
                    else setting({ sidebarHidden: false });
                  }}
                >
                  <PanelLeft size={17} />
                </IconButton>
              )}
              {!embeddedHost && (
                <div className="navigation-buttons">
                  <IconButton
                    label={mt('Back ⌘[', '后退 ⌘[')}
                    disabled={navigation.index === 0}
                    onClick={() => go(-1)}
                  >
                    <ArrowLeft size={15} />
                  </IconButton>
                  <IconButton
                    label={mt('Forward ⌘]', '前进 ⌘]')}
                    disabled={navigation.index >= navigation.items.length - 1}
                    onClick={() => go(1)}
                  >
                    <ArrowRight size={15} />
                  </IconButton>
                </div>
              )}
              <div className="breadcrumbs">
                {page ? (
                  <>
                    <span key="root-home">
                      <button onClick={() => navigate(null)}>
                        <House size={13} />
                        <span>{mt('Mission', '概览')}</span>
                      </button>
                      <i>/</i>
                    </span>
                    {breadcrumbs.slice(-2).map((p) => (
                      <span key={p.id}>
                        <button onClick={() => navigate(p.id)}>
                          <PageIcon icon={p.icon} size={14} />
                          <span>{p.title || untitledLabel}</span>
                        </button>
                        <i>/</i>
                      </span>
                    ))}
                    <span className="breadcrumb-current">
                      <PageIcon icon={page.icon} size={15} />
                      <span>{page.title || untitledLabel}</span>
                    </span>
                  </>
                ) : (
                  <span className="breadcrumb-current">
                    <House size={15} />
                    <span>{homeMode === 'graph' ? mt('Knowledge Graph', '知识星图') : mt('Overview', '概览主页')}</span>
                  </span>
                )}
              </div>
            </div>
            <div className="topbar-right">
              {(saveError || saving) && (
                <span
                  className={`save-status ${saveError ? 'error' : ''}`}
                  role="status"
                  aria-live="polite"
                  title={saveError || mt('Saving…', '保存中')}
                >
                  {saveError ? (
                    <button onClick={() => (store.conflictId ? setModal({ type: 'conflicts' }) : retrySave())}>
                      <CircleAlert size={13} />
                      {store.conflictId
                        ? mt('Resolve conflict', '处理并发冲突')
                        : mt('Retry save', '重试保存')}
                    </button>
                  ) : (
                    <>
                      <LoaderCircle size={12} className="spin" />
                      {mt('Saving…', '保存中')}
                    </>
                  )}
                </span>
              )}

              <MissionBotActivityDock active={active} currentPageId={(peekPage || page)?.id} />

              <button
                type="button"
                className="topbar-action-pill is-primary"
                data-topbar-tasks="true"
                title={
                  page
                    ? mt('Assign Agent task on this page', '在当前页面布置定时/重复/事件驱动/督办任务')
                    : mt('Agent Tasks Overview', 'Agent 任务总览')
                }
                aria-label={mt('Assign Task', '布置任务')}
                onClick={() =>
                  setModal(
                    peekPage || page
                      ? { type: 'page-task-composer', pageId: (peekPage || page)!.id }
                      : { type: 'agent-tasks' },
                  )
                }
              >
                <ListTodo size={13} />
                <span>{page ? mt('Assign Task', '布置任务') : mt('Tasks', '任务总览')}</span>
              </button>

              <button
                type="button"
                className="topbar-action-pill"
                data-topbar-access="true"
                title={mt('Manage employee read/write/create permissions', '管理 AI 员工页面读写授权')}
                aria-label={mt('Page Access', '页面授权')}
                onClick={() => setModal({ type: 'access', pageId: (peekPage || page)?.id })}
              >
                <ShieldCheck size={13} />
                <span>{mt('Access', '授权')}</span>
              </button>

              {page && (
                <>
                  <button
                    className="page-comments-button"
                    title={mt('Comments', '页面评论')}
                    aria-label={mt('Open comments', '打开页面评论')}
                    onClick={() => store.setCommentPanel({ pageId: peekId || page.id })}
                  >
                    <MessageSquare size={16} />
                    {(peekPage || page).comments?.filter((thread) => !thread.deletedAt && !thread.resolvedAt)
                      .length || ''}
                  </button>
                  {page.locked && (
                    <IconButton
                      label={mt('Unlock page', '解锁页面')}
                      onClick={() => patch(page.id, { locked: false })}
                    >
                      <LockKeyhole size={15} />
                    </IconButton>
                  )}
                  <IconButton
                    label={mt('Export page', '导出页面')}
                    onClick={() => setModal({ type: 'export', pageId: page.id })}
                  >
                    <FileOutput size={15} />
                  </IconButton>
                  <IconButton
                    label={page.favorite ? mt('Remove favorite', '取消收藏') : mt('Favorite page', '收藏页面')}
                    active={page.favorite}
                    onClick={() => patch(page.id, { favorite: !page.favorite })}
                  >
                    <Star size={16} className={page.favorite ? 'favorite-star' : ''} />
                  </IconButton>
                  <IconButton
                    label={mt('More page actions', '页面更多操作')}
                    onClick={(e) => openMenu(page.id, e.currentTarget)}
                  >
                    <MoreHorizontal size={18} />
                  </IconButton>
                </>
              )}
            </div>
          </header>
          <Suspense fallback={<LoadingSurface />} key={page?.id || 'home'}>
            {splitPage && page && !narrowViewport ? (
              <div
                ref={splitStageRef}
                className={`mission-split-stage${splitDragging ? ' is-dragging-split' : ''}`}
                data-mission-split-stage="true"
              >
                <div ref={splitPrimaryRef} className="mission-split-primary" style={{ flexBasis: `${splitRatio}%` }}>
                  {page.sourceFile && page.sourceFile.kind !== 'directory' ? (
                    <FolderDocument key={page.id} page={page} />
                  ) : (
                    <PageView key={page.id} page={page} theme={theme} />
                  )}
                </div>
                <div
                  ref={splitResizerRef}
                  className="mission-split-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={mt('Resize split pages', '调整双栏分屏比例')}
                  title={mt('Drag to resize · Double-click for 50/50', '拖拽调整宽度 · 双击重置 50/50')}
                  onPointerDown={startSplitResize}
                  onLostPointerCapture={abortSplitResize}
                  onDoubleClick={() => {
                    pendingSplitRatioRef.current = 50;
                    setSplitRatio(50);
                  }}
                />
                <section
                  className="mission-split-secondary"
                  data-mission-split-pane="true"
                  aria-label={mt('Split page view', '分屏对照页面')}
                >
                  <header className="mission-split-head">
                    <Columns2 size={13} />
                    <select
                      className="mission-split-select"
                      data-mission-split-select="true"
                      aria-label={mt('Choose page for split pane', '选择分屏对照页面')}
                      value={splitPage.id}
                      onChange={(e) => setSplitPageId(e.target.value)}
                    >
                      {splitSelectablePages.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title || untitledLabel}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="mission-split-head-btn"
                      title={mt('Swap left & right pages', '交换左右分屏页面')}
                      aria-label={mt('Swap pages', '交换页面')}
                      onClick={() => {
                        const prevPrimary = page.id;
                        navigate(splitPage.id);
                        setSplitPageId(prevPrimary);
                      }}
                    >
                      <ArrowLeftRight size={13} />
                    </button>
                    <button
                      type="button"
                      className="mission-split-head-btn"
                      title={mt('Open as main page', '全宽打开此页')}
                      aria-label={mt('Open full', '全宽打开')}
                      onClick={() => {
                        const target = splitPage.id;
                        setSplitPageId(null);
                        navigate(target);
                      }}
                    >
                      <Expand size={13} />
                    </button>
                    <button
                      type="button"
                      className="mission-split-head-btn"
                      data-mission-split-close="true"
                      title={mt('Close split view', '关闭分屏对照')}
                      aria-label={mt('Close split view', '关闭分屏')}
                      onClick={() => setSplitPageId(null)}
                    >
                      <X size={13} />
                    </button>
                  </header>
                  <div className="mission-split-body">
                    <PageView key={`split-${splitPage.id}`} page={splitPage} theme={theme} peek />
                  </div>
                </section>
              </div>
            ) : page?.sourceFile && page.sourceFile.kind !== 'directory' ? (
              <FolderDocument key={page.id} page={page} />
            ) : page ? (
              <PageView key={page.id} page={page} theme={theme} />
            ) : (
              <Home mode={homeMode} onModeChange={setHomeMode} />
            )}
          </Suspense>
        </main>
        {renderedPeek && (
          <PeekOverlay
            peekPage={renderedPeek.page}
            peekMode={renderedPeek.mode}
            closing={peekClosing}
            pageMap={pageMap}
            untitledLabel={untitledLabel}
            theme={theme}
            onClose={() => setPeekId(null)}
            onExpand={() => navigate(renderedPeek.page.id)}
            onMore={(el) => openMenu(renderedPeek.page.id, el)}
          />
        )}
        {find && <FindBar pageId={peekId || page?.id} onClose={() => setFind(false)} />}
        {pageMenu && (
          <Suspense fallback={null}>
            <PageMenu />
          </Suspense>
        )}
        <Suspense fallback={null}>
          {modal?.type === 'automations' && <Automations />}
          {modal?.type === 'button' && <ButtonEditor />}
          {modal?.type === 'action-history' && <ActionHistory />}
          {modal?.type === 'repeat' && <RepeatDialog />}
          {modal?.type === 'reminder' && <ReminderDialog />}
          {modal?.type === 'search' && <Search />}
          {modal?.type === 'appearance' && <PageAppearanceDialog />}
          {modal?.type === 'templates' && <Templates />}
          {modal?.type === 'trash' && <Trash />}
          {modal?.type === 'help' && <HelpDialog />}
          {modal?.type === 'import' && <ImportDialog />}
          {modal?.type === 'export' && <ExportDialog />}
          {modal?.type === 'move' && <MoveDialog />}
          {modal?.type === 'history' && <HistoryDialog />}
          {modal?.type === 'conflicts' && <Conflicts />}
          {modal?.type === 'operations' && <Operations />}
          {store.commentPanel && <Comments />}
          {modal?.type === 'access' && (
            <NotebookAccessDialog initialPageId={modal.pageId || page?.id} onClose={() => setModal(null)} />
          )}
          {modal?.type === 'agent-tasks' && (
            <AgentTasksHubModal initialPageId={modal.pageId || page?.id} onClose={() => setModal(null)} />
          )}
          {modal?.type === 'page-task-composer' && (
            <AgentTaskComposerModal
              pageId={modal.pageId || page?.id}
              databaseId={modal.databaseId}
              initialTab={modal.taskKind}
              jobId={modal.jobId}
              missionId={modal.missionId}
              initialOnceDate={modal.initialOnceDate}
              initialEnabled={modal.initialEnabled}
              onClose={() => setModal(null)}
            />
          )}
        </Suspense>
        <MissionBotGlobalHost active={active} />
        {toast && (
          <ToastBanner
            key={toast.message}
            toast={toast}
            onUndo={() => {
              const handled = toast.undo?.();
              if (handled !== true) notify(mt('Undone', '操作已撤销'));
            }}
          />
        )}
      </div>
    </AppearanceTheme.Provider>
  );
}
