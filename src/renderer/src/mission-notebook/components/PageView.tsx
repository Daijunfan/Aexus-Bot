import { CoverImage } from './CoverImage';
import { coverPresentation, isMissionSurfaceActive } from '../presentation';
import { isOsWindowHidden } from '../../chat/surfaceMotion';
import { summarizeBlocks } from '../../../../shared/mission-notebook/content/pageLinksSummary';
import { lazy, memo, Suspense, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LoadingSurface } from './LoadingSurface';
import {
  ImagePlus,
  SmilePlus,
  Plus,
  LockKeyhole,
  Link2,
  ArrowUpRight,
  BookOpen,
  ListTodo,
  Database as DatabaseIcon,
  History,
  Copy,
  Check,
  CheckSquare,
  Columns2,
  Focus,
  Network,
  Palette,
  Play,
  Pause,
  RotateCcw,
  Sparkles,
  Timer,
  X,
} from 'lucide-react';
import { api } from '../../api';
import { emitAmbientFeedback } from '../../chat/ambientFeedback';
import { openHubEntity } from '../../navigation/hubRouter';
import { loadDatabase, loadEditor, loadedContent } from './loadContent';
const DeferredEditor = lazy(loadEditor);
const DeferredDatabase = lazy(loadDatabase);
import { CoverPicker, EmojiPicker } from './LazyPickers';
import { PropertyIcon, PropertyValue } from '../database/Properties';
import { useWorkspace } from '../store';
import { PageIcon } from '../ui';
import type { Page } from '../../../../shared/mission-notebook/types';
import { ancestors, isTemplatePage, nonHierarchyPageIds, pageIndex, plainText, resolveHostPageId } from '../../../../shared/mission-notebook/model';
import { databaseTemplates } from '../../../../shared/mission-notebook/database/templatesModel';
import { syncedReferences } from '../../../../shared/mission-notebook/content/references';
import { pageAppearanceStyle, palette } from '../appearance';
import { TaskRecordControlBar } from '../planning/TaskRecordControlBar';
import { findPageTaskDatabases, insertAdditionalTaskDatabaseOnPage } from '../planning/taskDatabase';
import { DocumentOutlineRail, computePageStats } from './DocumentOutlineRail';
import { openMissionBotComposer } from './MissionBotBridge';
import {
  countPageChecklistProgress,
  getStarterBlueprints,
  toggleChecklistBlockInTree,
} from '../missionInnovations';
import {
  resolveReaderHostCall,
  sanitizeBlocksForTraversal,
  sendMissionPageToStudyLibrary,
} from '../sendToStudyLibrary';
import { PageMindMapLens, type MindMapLensLayoutMode } from './PageMindMapLens';
import { interfaceLanguage, useI18n } from '../../i18n';

export function resolveLensModeForBlockTarget(params: {
  lensOpen: boolean;
  lensMode: MindMapLensLayoutMode;
  pageId: string;
  blockTarget?: { pageId: string; blockId: string; request: number } | null;
}): {
  nextLensMode: MindMapLensLayoutMode;
  switchedFromFull: boolean;
  highlightNodeId: string | null;
} {
  const { lensOpen, lensMode, pageId, blockTarget } = params;
  if (!blockTarget || blockTarget.pageId !== pageId || !blockTarget.blockId) {
    return { nextLensMode: lensMode, switchedFromFull: false, highlightNodeId: null };
  }
  const highlightNodeId = `block:${blockTarget.blockId}`;
  if (lensOpen && lensMode === 'full') {
    return { nextLensMode: 'split-side', switchedFromFull: true, highlightNodeId };
  }
  return { nextLensMode: lensMode, switchedFromFull: false, highlightNodeId };
}

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);
type DeferredPage = Page & { _blocksDeferred?: boolean };
const deferredBlocks = (page: Page) => (page as DeferredPage)._blocksDeferred === true;

const colorEnglishNames: Record<string, string> = {
  gray: 'Gray',
  brown: 'Brown',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
  pink: 'Pink',
  red: 'Red',
};

export const PageView = memo(function PageView({
  page,
  theme,
  peek = false,
}: {
  page: Page;
  theme: 'light' | 'dark';
  peek?: boolean;
}) {
  useI18n();
  const [Editor] = useState(() => loadedContent.Editor || DeferredEditor);
  const [Database] = useState(() => loadedContent.Database || DeferredDatabase);
  const {
    workspace,
    patch,
    update,
    navigate,
    create,
    setModal,
    runCommand,
    notify,
    setPeekId,
    getCurrentPage,
    getBacklinks,
    blockTarget,
  } = useWorkspace();
  const [picker, setPicker] = useState<{ type: 'icon' | 'cover'; x: number; y: number } | null>(null);
  const [reposition, setReposition] = useState(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [zenActive, setZenActive] = useState(false);
  const [splitActive, setSplitActive] = useState(false);
  const [mindmapLensOpen, setMindmapLensOpen] = useState(false);
  const [mindmapLensMode, setMindmapLensMode] = useState<MindMapLensLayoutMode>('split-top');
  const lastRevealedBlockReqRef = useRef<string>('');
  const revealBlockRaf1Ref = useRef(0);
  const revealBlockRaf2Ref = useRef(0);
  const clearRevealBlockRafs = () => {
    if (revealBlockRaf1Ref.current) {
      cancelAnimationFrame(revealBlockRaf1Ref.current);
      revealBlockRaf1Ref.current = 0;
    }
    if (revealBlockRaf2Ref.current) {
      cancelAnimationFrame(revealBlockRaf2Ref.current);
      revealBlockRaf2Ref.current = 0;
    }
  };
  useEffect(() => {
    clearRevealBlockRafs();
    return () => {
      clearRevealBlockRafs();
    };
  }, [page.id]);
  const [styleOpen, setStyleOpen] = useState(false);
  const [pomoMinutes, setPomoMinutes] = useState(25);
  const [pomoSecondsLeft, setPomoSecondsLeft] = useState(25 * 60);
  const [pomoRunning, setPomoRunning] = useState(false);
  const stylePopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onZenSync = (event: Event) => {
      const next = Boolean((event as CustomEvent<{ active?: boolean }>).detail?.active);
      setZenActive(next);
    };
    const onSplitSync = (event: Event) => {
      setSplitActive(Boolean((event as CustomEvent<{ pageId?: string | null }>).detail?.pageId));
    };
    const onSurfaceInactive = () => {
      setPicker(null);
      setStyleOpen(false);
    };
    window.addEventListener('mini:zen-sync', onZenSync);
    window.addEventListener('mini:split-sync', onSplitSync);
    window.addEventListener('mini:surface-inactive', onSurfaceInactive);
    return () => {
      window.removeEventListener('mini:zen-sync', onZenSync);
      window.removeEventListener('mini:split-sync', onSplitSync);
      window.removeEventListener('mini:surface-inactive', onSurfaceInactive);
    };
  }, []);

  useEffect(() => {
    if (!styleOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && !stylePopoverRef.current?.contains(target) && !target.closest('[data-page-style-btn="true"]')) {
        setStyleOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [styleOpen]);

  const [archivingLibrary, setArchivingLibrary] = useState(false);

  const archiveCurrentPageToLibrary = async () => {
    if (archivingLibrary || !workspace) return;
    setArchivingLibrary(true);
    try {
      const { title, documentId } = await sendMissionPageToStudyLibrary(page, workspace);
      emitAmbientFeedback({
        icon: 'check',
        tone: 'success',
        label: mt(`Archived "${title}" to Library`, `已将「${title}」归档沉淀至 Library`),
        action: {
          label: mt('Open in Library', '在 Library 打开'),
          onClick: () => {
            if (documentId) {
              void openHubEntity({ kind: 'reader', documentId, title });
            } else {
              void openHubEntity({ kind: 'library', section: 'files', query: title });
            }
          },
        },
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setArchivingLibrary(false);
    }
  };

  const applyMagicPolish = () => {
    if (page.locked) return;
    const curatedCovers = ['paper', 'blue', 'sage', 'dusk'];
    const curatedIcons = ['icon:Radar:blue', 'icon:Compass:green', 'icon:BookOpen:purple', 'icon:Sun:orange'];
    const curatedAccents = ['blue', 'green', 'purple', 'orange'] as const;
    const idx = Math.abs(page.id.split('').reduce((a, ch) => a + ch.charCodeAt(0), 0)) % curatedCovers.length;
    patch(page.id, {
      cover: page.cover || curatedCovers[idx],
      coverPosition: 50,
      icon: page.icon || curatedIcons[idx],
      appearance: {
        ...(page.appearance || {}),
        accentColor: curatedAccents[idx],
        surface: page.appearance?.surface || 'paper',
        coverSize: page.appearance?.coverSize || 'compact',
      },
    });
    setStyleOpen(false);
    emitAmbientFeedback({
      icon: 'check',
      tone: 'success',
      label: mt('Editorial style applied', '已应用雅致研判排版风格'),
    });
  };

  useEffect(() => {
    if (!pomoRunning) return;
    const id = window.setInterval(() => {
      if (
        isOsWindowHidden() ||
        (typeof document !== 'undefined' && document.documentElement.dataset.windowHidden === 'true') ||
        !isMissionSurfaceActive(container.current)
      ) {
        return;
      }
      setPomoSecondsLeft((prev) => {
        if (prev <= 1) {
          setPomoRunning(false);
          emitAmbientFeedback({
            icon: 'check',
            tone: 'success',
            label: mt('Focus session complete!', '专注番茄钟完成！'),
          });
          return pomoMinutes * 60;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [pomoRunning, pomoMinutes]);

  const toggleZenFocus = () => {
    const next = !zenActive;
    setZenActive(next);
    window.dispatchEvent(new CustomEvent('mini:zen-mode', { detail: { active: next } }));
  };

  const handleToggleChecklistFromLens = (blockId: string) => {
    if (page.locked || !blockId) return;
    window.dispatchEvent(new Event('mini:flush'));
    const currentBlocks = getCurrentPage(page.id)?.blocks ?? page.blocks;
    const result = toggleChecklistBlockInTree(currentBlocks, blockId);
    if (!result.changed) return;
    patch(page.id, { blocks: result.blocks });
    window.dispatchEvent(
      new CustomEvent('mini:restore', { detail: { id: page.id, blocks: result.blocks } }),
    );
  };

  const applyEmptyStarter = (blueprintId: string) => {
    if (page.locked) return;
    const bp = getStarterBlueprints().find((b) => b.id === blueprintId);
    if (!bp) return;
    if (bp.withTaskDatabase) {
      patch(page.id, {
        title: bp.title,
        icon: bp.icon,
        fullWidth: true,
      });
      update((state) => insertAdditionalTaskDatabaseOnPage(state, page.id, 'multi').workspace);
      notify(mt('Embedded multi-view task board', '已一键生成多视图任务看板'));
      return;
    }
    const data = bp.pageData();
    patch(page.id, data);
    if (data.blocks) {
      window.dispatchEvent(new CustomEvent('mini:restore', { detail: { id: page.id, blocks: data.blocks } }));
    }
    notify(mt(`Applied "${bp.title}"`, `已应用「${bp.title}」场景模板`));
  };
  const title = useRef<HTMLTextAreaElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const progressTrack = useRef<HTMLDivElement>(null);
  const progressFill = useRef<HTMLSpanElement>(null);
  const progressRaf = useRef(0);
  const pages = workspace!.pages;
  const pageMap = useMemo(() => pageIndex(pages), [pages]);
  const parent = page.parentId ? pageMap.get(page.parentId) : undefined;
  const templateRoot = page.templateFor
    ? page
    : ancestors(pages, page.id).find((parent) => parent.templateFor);
  const blocksDeferred = deferredBlocks(page);
  const blankBody = page.blocks.every(
    (block) => block.type === 'paragraph' && (!block.content || !block.content.length),
  );
  const deferredStatsBlocks = useDeferredValue(page.blocks);
  const nonHierarchy = useMemo(() => nonHierarchyPageIds(pages), [pages]);
  const directChildCandidates = useMemo(
    () =>
      pages.filter(
        (p) =>
          p.parentId === page.id &&
          !p.trashedAt &&
          !nonHierarchy.has(p.id) &&
          (!p.sourceFile || p.sourceFile.kind === 'directory'),
      ),
    [pages, page.id, nonHierarchy],
  );
  const children = useMemo(() => {
    if (directChildCandidates.length === 0) return directChildCandidates;
    const embeddedLinks = summarizeBlocks(deferredStatsBlocks).links;
    return directChildCandidates.filter((p) => !embeddedLinks.has(p.id));
  }, [directChildCandidates, deferredStatsBlocks]);
  const directoryFiles = useMemo(
    () =>
      pages.filter(
        (p) => p.parentId === page.id && !p.trashedAt && p.sourceFile && p.sourceFile.kind !== 'directory',
      ),
    [pages, page.id],
  );
  const deferredPagesForBacklinks = useDeferredValue(pages);
  const backlinks = useMemo(
    () => getBacklinks(page.id, deferredPagesForBacklinks),
    [getBacklinks, page.id, deferredPagesForBacklinks],
  );
  const pageStats = useMemo(
    () => (!blocksDeferred && !page.database ? computePageStats(deferredStatsBlocks) : null),
    [deferredStatsBlocks, blocksDeferred, page.database],
  );
  const checklistStats = useMemo(
    () =>
      !blocksDeferred && !page.database
        ? countPageChecklistProgress(deferredStatsBlocks, page._todos)
        : { done: 0, total: 0, pct: 0 },
    [deferredStatsBlocks, page._todos, blocksDeferred, page.database],
  );

  // Auto-reveal target block when navigating while MindMap Lens is in full-height mode
  useEffect(() => {
    if (blocksDeferred || peek || !blockTarget || blockTarget.pageId !== page.id || !blockTarget.blockId) return;
    const reqKey = `${blockTarget.pageId}:${blockTarget.blockId}:${blockTarget.request}`;
    if (lastRevealedBlockReqRef.current === reqKey) return;

    const decision = resolveLensModeForBlockTarget({
      lensOpen: mindmapLensOpen,
      lensMode: mindmapLensMode,
      pageId: page.id,
      blockTarget,
    });
    if (decision.switchedFromFull) {
      setMindmapLensMode(decision.nextLensMode);
      return;
    }

    lastRevealedBlockReqRef.current = reqKey;
    clearRevealBlockRafs();
    const targetPageId = page.id;
    const targetId = blockTarget.blockId;
    revealBlockRaf1Ref.current = requestAnimationFrame(() => {
      revealBlockRaf1Ref.current = 0;
      revealBlockRaf2Ref.current = requestAnimationFrame(() => {
        revealBlockRaf2Ref.current = 0;
        const host = container.current ?? document;
        const el = host.querySelector<HTMLElement>(
          `[data-editor-page="${CSS.escape(targetPageId)}"] [data-id="${CSS.escape(targetId)}"]`,
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }, [blocksDeferred, peek, blockTarget, page.id, mindmapLensOpen, mindmapLensMode]);
  const formattedPomo = `${String(Math.floor(pomoSecondsLeft / 60)).padStart(2, '0')}:${String(pomoSecondsLeft % 60).padStart(2, '0')}`;
  const lastWidthRef = useRef(-1);
  const supportsFieldSizing =
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
  useLayoutEffect(() => {
    if (supportsFieldSizing) return;
    const input = title.current;
    if (!input) return;
    lastWidthRef.current = -1;
    const fit = () => {
      if (input.clientWidth === lastWidthRef.current) return;
      lastWidthRef.current = input.clientWidth;
      input.style.height = 'auto';
      input.style.height = `${input.scrollHeight}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(input);
    return () => observer.disconnect();
  }, [page.title, page.font, page.smallText, supportsFieldSizing]);
  useLayoutEffect(() => {
    container.current?.scrollTo(0, 0);
    if (progressTrack.current) progressTrack.current.dataset.active = 'false';
    if (progressFill.current) progressFill.current.style.transform = 'scaleX(0)';
    if (!peek && !page.title && Date.now() - page.createdAt < 5000) title.current?.focus();
  }, [page.id, peek]);
  useEffect(() => {
    const el = container.current;
    if (!el || peek) return;
    const sync = () => {
      progressRaf.current = 0;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const active = maxScroll > 120 && el.scrollTop > 12;
      if (progressTrack.current) progressTrack.current.dataset.active = active ? 'true' : 'false';
      if (progressFill.current && active) {
        progressFill.current.style.transform = `scaleX(${Math.min(1, Math.max(0, el.scrollTop / maxScroll))})`;
      }
    };
    const onScroll = () => {
      if (progressRaf.current) return;
      progressRaf.current = requestAnimationFrame(sync);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (progressRaf.current) cancelAnimationFrame(progressRaf.current);
    };
  }, [page.id, peek]);
  const copyPageMarkdown = async () => {
    try {
      const hostCall = resolveReaderHostCall();
      const res = (await hostCall('notebook.call', {
        method: 'page.read-markdown',
        params: { pageId: page.id },
      })) as { markdown?: string } | null;
      const safeBlocks = sanitizeBlocksForTraversal(page.blocks);
      const text = typeof res?.markdown === 'string' && res.markdown.trim()
        ? res.markdown
        : `# ${page.title || mt('Untitled', '无标题')}\n\n${plainText(safeBlocks)}`;
      await navigator.clipboard.writeText(text);
      setCopiedMarkdown(true);
      emitAmbientFeedback({
        icon: 'check',
        tone: 'success',
        label: mt('Copied Markdown', '已复制为 Markdown'),
        detail: page.title || mt('Untitled', '无标题'),
      });
      setTimeout(() => setCopiedMarkdown(false), 1800);
    } catch {}
  };
  const showPicker = (type: 'icon' | 'cover', element: HTMLElement) => {
    const r = element.getBoundingClientRect();
    setPicker({ type, x: r.left, y: r.bottom + 5 });
  };
  const cover = coverPresentation(page.cover, page.coverPosition, true);
  const linkedFiles = (page.files || []).filter((file) => !file.name.startsWith('.'));
  return (
    <div ref={container} className={`page-scroll ${peek ? 'peek-scroll' : ''} page-title-${page.appearance?.titleAlign || 'left'}`} data-page={page.id}
      style={pageAppearanceStyle(page, theme, workspace!.settings.appearance)}>
      {!peek && (
        <div ref={progressTrack} className="reading-progress-track mission-reading-progress" aria-hidden="true">
          <span ref={progressFill} className="reading-progress-fill" />
        </div>
      )}
      {!peek && !blocksDeferred && !page.database && (
        <DocumentOutlineRail blocks={page.blocks} scrollContainer={container} />
      )}
      {page.syncedSource && (
        <div className="template-edit-banner">
          <span>{mt('Editing the shared body · changes sync to', '正在编辑共享正文 · 修改会同步到')} {syncedReferences(workspace!, page.id).length} {mt('references', '处引用')}</span>
          <button onClick={() => setModal({ type: 'history', pageId: page.id })}>{mt('View body history', '查看正文历史')}</button>
        </div>
      )}
      {templateRoot && (
        <div className="template-edit-banner">
          <span>
            {mt('Editing template', '正在编辑模板')} <strong>{templateRoot.title || mt('Untitled template', '无标题模板')}</strong>
          </span>
          <button onClick={() => navigate(resolveHostPageId(pages, templateRoot.templateFor!))}>{mt('Finish editing → Back to page', '完成编辑 → 返回所属页面')}</button>
        </div>
      )}
      {page.cover && (
        <div
          className={`page-cover ${cover.className} ${reposition ? 'repositioning' : ''}`}
          style={cover.style}
          tabIndex={reposition ? 0 : undefined}
          role={reposition ? 'slider' : undefined}
          aria-label={reposition ? mt('Cover vertical position', '封面垂直位置') : undefined}
          aria-valuemin={reposition ? 0 : undefined}
          aria-valuemax={reposition ? 100 : undefined}
          aria-valuenow={reposition ? page.coverPosition : undefined}
          onKeyDown={event => {
            if (page.locked || !reposition || event.target !== event.currentTarget) return;
            const step = event.shiftKey ? 10 : 2;
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              patch(page.id, { coverPosition: Math.max(0, Math.min(100, page.coverPosition + (event.key === 'ArrowUp' ? -step : step))) });
            } else if (event.key === 'Escape' || event.key === 'Enter') setReposition(false);
          }}
          onPointerDown={(e) => {
            if (page.locked || !reposition || (e.target as HTMLElement).closest('button')) return;
            const start = e.clientY;
            const initial = page.coverPosition;
            let position = initial;
            const cover = e.currentTarget;
            const drag = (event: PointerEvent) => {
              position = Math.max(0, Math.min(100, initial - (event.clientY - start) / 2));
              cover.style.backgroundPosition = `center ${position}%`;
              cover.style.setProperty('--cover-position', `${position}%`);
            };
            const end = () => {
              document.removeEventListener('pointermove', drag);
              document.removeEventListener('pointerup', end);
              document.removeEventListener('pointercancel', end);
              patch(page.id, { coverPosition: position });
            };
            document.addEventListener('pointermove', drag);
            document.addEventListener('pointerup', end);
            document.addEventListener('pointercancel', end);
          }}
        >
          <CoverImage url={page.cover} eager retry />
          {!page.locked && (
            <div className="cover-actions">
              {reposition ? (
                <button onClick={() => setReposition(false)}>{mt('Done', '完成')}</button>
              ) : (
                <>
                  <button onClick={(e) => showPicker('cover', e.currentTarget)}>{mt('Change cover', '更换封面')}</button>
                  <button onClick={() => setReposition(true)}>{mt('Reposition', '调整位置')}</button>
                </>
              )}
            </div>
          )}
          {reposition && <span className="cover-drag-hint">{mt('Drag up or down to reposition', '上下拖动图片以调整位置')}</span>}
        </div>
      )}
      <article
        className={`page-content ${page.database ? 'database-page' : ''} ${page.fullWidth || (mindmapLensOpen && mindmapLensMode !== 'split-top') ? 'full-width' : ''} ${page.smallText ? 'small-text' : ''} font-${page.font} ${page.cover ? 'has-cover' : ''} ${page.icon ? 'has-icon' : ''}`}
      >
        {page.icon && (
          <button
            className="page-large-icon"
            aria-label={mt('Change page icon', '更换页面图标')}
            disabled={page.locked}
            onClick={(e) => showPicker('icon', e.currentTarget)}
          >
            <PageIcon icon={page.icon} size={page.database ? 42 : 68} />
          </button>
        )}
        <div className={`page-meta-actions ${!page.title ? 'always-visible' : ''}`}>
          {!page.locked && (
            <>
              {!page.icon && (
                <button onClick={(e) => showPicker('icon', e.currentTarget)}>
                  <SmilePlus size={14} />
                  {mt('Add icon', '添加图标')}
                </button>
              )}
              {!page.cover && (
                <button onClick={(e) => showPicker('cover', e.currentTarget)}>
                  <ImagePlus size={14} />
                  {mt('Add cover', '添加封面')}
                </button>
              )}
              <button
                data-page-add-task="true"
                onClick={() => setModal({ type: 'page-task-composer', pageId: page.id })}
              >
                <ListTodo size={14} />
                {mt('Assign Agent task', '布置 Agent 任务')}
              </button>
              {!page.database && !parent?.database && findPageTaskDatabases(workspace, page.id).length === 0 && (
                <button
                  data-page-add-task-db="true"
                  onClick={() => {
                    update((state) => insertAdditionalTaskDatabaseOnPage(state, page.id, 'table').workspace);
                    notify(mt('Embedded a unified multi-tab Agent task database on this page', '已在本页嵌入统一多视图标签 Agent 任务数据库'));
                  }}
                >
                  <DatabaseIcon size={14} />
                  {mt('Insert task database view', '插入任务数据库视图')}
                </button>
              )}
            </>
          )}
          {page.locked && (
            <span>
              <LockKeyhole size={13} />
              {mt('Page is locked', '页面已锁定')}
            </span>
          )}
        </div>
        <textarea
          ref={title}
          className="page-title"
          aria-label={mt('Page title', '页面标题')}
          placeholder={mt('Untitled', '无标题')}
          rows={1}
          value={page.title}
          readOnly={page.locked}
          onChange={(e) => {
            if (page.locked) return;
            patch(page.id, { title: e.target.value.replace(/\n/g, '') });
          }}
          onKeyDown={(e) => {
            if (page.locked) return;
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (page.database && blankBody && !page.showDescription)
                patch(page.id, { showDescription: true });
              else window.dispatchEvent(new CustomEvent('mini:focus', { detail: page.id }));
            }
          }}
        />
        {page.color !== 'white' && (
          <button
            className="page-color-label"
            disabled={page.locked}
            onClick={() => setModal({ type: 'appearance', pageId: page.id })}
            title={mt('Edit page color label', '编辑页面颜色标记')}
          >
            <span />
            {interfaceLanguage() === 'zh-CN'
              ? palette[page.color as keyof typeof palette]?.name || page.color
              : colorEnglishNames[page.color] || page.color}
          </button>
        )}
        {pageStats && !page.database && (
          <div className="page-stats-bar" data-page-stats="true">
            <span>
              {mt(
                `${pageStats.words} ${pageStats.words === 1 ? 'word' : 'words'}`,
                `${pageStats.words} 字词`,
              )}
            </span>
            <i>·</i>
            <span>{mt(`${pageStats.readingMinutes} min read`, `约 ${pageStats.readingMinutes} 分钟阅读`)}</span>
            {checklistStats.total > 0 && (
              <span
                className={`page-todo-progress${checklistStats.pct === 100 ? ' is-complete' : ''}`}
                data-page-todo-progress="true"
              >
                <CheckSquare size={11} />
                <span>{checklistStats.done}/{checklistStats.total}</span>
                <span className="page-todo-bar" aria-hidden="true">
                  <i style={{ width: `${checklistStats.pct}%` }} />
                </span>
                <em>{checklistStats.pct}%</em>
              </span>
            )}
            {!peek && !page.locked && (
              <button
                type="button"
                className="mbb-inline-ai-btn"
                data-page-ai-cowrite="true"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  openMissionBotComposer({
                    title: mt('AI Co-Write & Collaborate', 'AI 员工协写与协作'),
                    subtitle: page.title || mt('Untitled', '无标题'),
                    source: {
                      kind: 'page',
                      pageId: page.id,
                      pageTitle: page.title || mt('Untitled', '无标题'),
                    },
                    defaultAction: 'page.summarize',
                    defaultTarget: 'page-append',
                    anchorRect: rect,
                  });
                }}
                title={mt('Summarize, expand, review, or spawn subpage with a Bot', '一键交由 AI 员工总结、扩写、审阅批注或拆解子页面')}
              >
                <Sparkles size={12} />
                <span>{mt('AI Co-Write', 'AI 协写')}</span>
              </button>
            )}
            {!peek && !page.database && (
              <button
                type="button"
                className={`page-stats-focus-btn${mindmapLensOpen ? ' is-active' : ''}`}
                data-mission-mindmap-lens-btn="true"
                aria-pressed={mindmapLensOpen}
                onClick={() => setMindmapLensOpen((v) => !v)}
                title={
                  mindmapLensOpen
                    ? mt('Close Live MindMap Lens', '关闭实时思维导图透视窗')
                    : mt(
                        'Live MindMap Lens: visualize headings & checklists as an interactive MindMap',
                        '脑图透视：将当前议题标题与待办实时映射为交互式思维导图',
                      )
                }
              >
                <Network size={12} />
                <span>{mt('MindMap', '脑图')}</span>
              </button>
            )}
            {!peek && !page.database && (
              <button
                type="button"
                className="page-stats-focus-btn"
                data-page-send-library="true"
                disabled={archivingLibrary}
                onClick={() => void archiveCurrentPageToLibrary()}
                title={mt('Archive this Mission page to Library Reader', '将当前议题归档沉淀至 Library 阅读器')}
              >
                <BookOpen size={12} />
                <span>{mt('To Library', '入库 Library')}</span>
              </button>
            )}
            {!peek && (
              <button
                type="button"
                className={`page-stats-focus-btn${splitActive ? ' is-active' : ''}`}
                data-mission-split-btn="true"
                aria-pressed={splitActive}
                aria-label={splitActive ? mt('Close split view', '退出分屏') : mt('Split view', '双栏分屏')}
                onClick={() =>
                  window.dispatchEvent(new CustomEvent('mini:split-toggle', { detail: { currentPageId: page.id } }))
                }
                title={splitActive ? mt('Close split view', '关闭双栏分屏') : mt('Side-by-Side Split View', '双栏分屏对照')}
              >
                <Columns2 size={12} />
              </button>
            )}
            {!peek && !page.locked && (
              <div className="page-style-anchor">
                <button
                  type="button"
                  className={`page-stats-focus-btn${styleOpen ? ' is-active' : ''}`}
                  data-page-style-btn="true"
                  aria-expanded={styleOpen}
                  aria-label={mt('Page style', '页面风格')}
                  onClick={() => setStyleOpen((v) => !v)}
                  title={mt('Page Style & Typography', '页面排版与风格')}
                >
                  <Palette size={12} />
                </button>
                {styleOpen && (
                  <div
                    ref={stylePopoverRef}
                    className="mission-style-popover"
                    data-page-style-popover="true"
                    role="dialog"
                    aria-label={mt('Page visual style', '页面风格设置')}
                  >
                    <div className="mission-style-section">
                      <span>{mt('Typography', '字体排版')}</span>
                      <div className="mission-style-seg">
                        {(
                          [
                            ['default', mt('Sans', '现代黑体')],
                            ['serif', mt('Serif', '杂志衬线')],
                            ['mono', mt('Mono', '等宽代码')],
                          ] as const
                        ).map(([fontId, label]) => (
                          <button
                            key={fontId}
                            type="button"
                            data-style-font={fontId}
                            className={page.font === fontId ? 'is-active' : ''}
                            onClick={() => patch(page.id, { font: fontId })}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="mission-style-section">
                      <span>{mt('Page Width & Density', '画幅与字号')}</span>
                      <div className="mission-style-seg">
                        <button
                          type="button"
                          data-style-fullwidth="true"
                          className={page.fullWidth ? 'is-active' : ''}
                          onClick={() => patch(page.id, { fullWidth: !page.fullWidth })}
                        >
                          {mt('Full Width', '宽屏画幅')}
                        </button>
                        <button
                          type="button"
                          className={page.smallText ? 'is-active' : ''}
                          onClick={() => patch(page.id, { smallText: !page.smallText })}
                        >
                          {mt('Compact Text', '紧凑字号')}
                        </button>
                      </div>
                    </div>
                    <div className="mission-style-section">
                      <span>{mt('Surface Mood', '页面氛围色')}</span>
                      <div className="mission-style-moods">
                        {(
                          [
                            ['plain', 'default', mt('Clean', '纯净')],
                            ['paper', 'yellow', mt('Paper', '暖纸')],
                            ['paper', 'blue', mt('Mist', '雾蓝')],
                            ['paper', 'green', mt('Sage', '浅青')],
                          ] as const
                        ).map(([surfaceMode, accent, label]) => {
                          const activeMood =
                            (page.appearance?.surface || 'plain') === surfaceMode &&
                            (page.appearance?.accentColor || 'default') === accent;
                          return (
                            <button
                              key={`${surfaceMode}-${accent}`}
                              type="button"
                              className={activeMood ? 'is-active' : ''}
                              onClick={() =>
                                patch(page.id, {
                                  appearance: {
                                    ...(page.appearance || {}),
                                    surface: surfaceMode,
                                    accentColor: accent === 'default' ? undefined : accent,
                                  },
                                })
                              }
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="mission-magic-polish-btn"
                      data-page-magic-polish="true"
                      onClick={applyMagicPolish}
                    >
                      <Sparkles size={13} />
                      <span>{mt('Apply Editorial Cover & Mood', '一键配置研判封面与配色')}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
            {!peek && (
              <button
                type="button"
                className={`page-stats-focus-btn${zenActive ? ' is-active' : ''}`}
                data-mission-focus-toggle="true"
                aria-pressed={zenActive}
                aria-label={zenActive ? mt('Exit Zen Focus', '退出专注') : mt('Zen Focus Mode', '沉浸专注')}
                onClick={toggleZenFocus}
                title={zenActive ? mt('Exit Zen Focus (Esc)', '退出沉浸专注模式 (Esc)') : mt('Zen Focus Mode', '沉浸专注模式')}
              >
                <Focus size={12} />
              </button>
            )}
            <button
              type="button"
              className="page-stats-history-btn"
              aria-label={mt('Page history', '历史版本')}
              onClick={() => setModal({ type: 'history', pageId: page.id })}
              title={mt('View snapshots & version diff', '查看历史版本与差异对比')}
            >
              <History size={12} />
            </button>
            <button
              type="button"
              className="page-stats-copy-btn"
              data-copied={copiedMarkdown ? 'true' : undefined}
              aria-label={mt('Copy page as Markdown', '复制整页为 Markdown')}
              onClick={() => void copyPageMarkdown()}
              title={mt('Copy page as Markdown', '复制整页为 Markdown')}
            >
              {copiedMarkdown ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </div>
        )}
        {!peek && zenActive && (
          <div className="mission-pomodoro-bar" data-mission-pomodoro="true" role="region" aria-label={mt('Focus Timer', '专注番茄钟')}>
            <Timer size={14} />
            <strong className="mission-pomodoro-clock">{formattedPomo}</strong>
            <div className="mission-pomodoro-presets">
              {[15, 25, 45].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  className={pomoMinutes === mins ? 'is-active' : ''}
                  onClick={() => {
                    setPomoRunning(false);
                    setPomoMinutes(mins);
                    setPomoSecondsLeft(mins * 60);
                  }}
                >
                  {mins}m
                </button>
              ))}
            </div>
            <button
              type="button"
              className="mission-pomodoro-btn is-primary"
              data-pomodoro-play="true"
              onClick={() => setPomoRunning((r) => !r)}
            >
              {pomoRunning ? <Pause size={12} /> : <Play size={12} />}
              <span>{pomoRunning ? mt('Pause', '暂停') : mt('Start', '开始专注')}</span>
            </button>
            <button
              type="button"
              className="mission-pomodoro-btn"
              onClick={() => {
                setPomoRunning(false);
                setPomoSecondsLeft(pomoMinutes * 60);
              }}
              aria-label={mt('Reset timer', '重置计时')}
            >
              <RotateCcw size={12} />
            </button>
            <button
              type="button"
              className="mission-pomodoro-btn"
              onClick={toggleZenFocus}
              aria-label={mt('Exit focus mode', '退出专注模式')}
            >
              <X size={12} />
            </button>
          </div>
        )}
        {parent?.database && (
          <div className="page-properties">
            {parent.database.columns
              .filter((column) => column.id !== 'task_ref')
              .map((column) => (
              <div className="page-property" key={column.id}>
                <span className="page-property-label">
                  <PropertyIcon type={column.type} />
                  {column.name}
                </span>
                <PropertyValue
                  column={column}
                  page={page}
                  disabled={page.locked || parent.locked}
                  onOptionsChange={(options) =>
                    patch(parent.id, {
                      database: {
                        ...parent.database!,
                        columns: parent.database!.columns.map((c) =>
                          c.id === column.id ? { ...c, options } : c,
                        ),
                      },
                    })
                  }
                />
              </div>
            ))}
          </div>
        )}
        {backlinks.length > 0 && (
          <details className="backlinks" data-page-backlinks="true">
            <summary>
              <Link2 size={12} />
              {backlinks.length} {mt(backlinks.length === 1 ? 'backlink' : 'backlinks', '个反向链接')}
            </summary>
            {backlinks.map(({ page: p, snippet }) => (
              <button
                key={p.id}
                className="backlink-item"
                onClick={(e) => navigate(p.id, undefined, e.metaKey || e.ctrlKey ? 'new' : undefined)}
              >
                <div className="backlink-item-head">
                  <PageIcon icon={p.icon} size={14} />
                  <strong>{p.title || mt('Untitled', '无标题')}</strong>
                </div>
                {snippet && <small className="backlink-snippet">{snippet}</small>}
              </button>
            ))}
          </details>
        )}
        {!window.native?.printMode && parent?.database && <TaskRecordControlBar page={page} />}
        {blocksDeferred ? (
          <div className="page-blocks-loading" role="status" aria-live="polite">
            <LoadingSurface compact label={mt('Loading page content…', '正在加载页面内容…')} />
          </div>
        ) : page.database && blankBody && !page.showDescription ? (
          <button
            className="add-database-description"
            disabled={page.locked}
            onClick={() => patch(page.id, { showDescription: true })}
          >
            {mt('Add description', '添加描述')}
          </button>
        ) : !peek && !page.database && mindmapLensOpen ? (
          <div className={`pml-page-workbench is-${mindmapLensMode}`} data-lens-workbench={mindmapLensMode}>
            <PageMindMapLens
              page={page}
              locked={page.locked}
              lensMode={mindmapLensMode}
              onChangeLensMode={setMindmapLensMode}
              onClose={() => setMindmapLensOpen(false)}
              scrollContainer={container}
              onToggleChecklistBlock={handleToggleChecklistFromLens}
              targetBlockId={blockTarget?.pageId === page.id ? blockTarget.blockId : null}
              targetBlockRequest={blockTarget?.pageId === page.id ? blockTarget.request : 0}
            />
            <div
              className="pml-editor-slot"
              hidden={mindmapLensMode === 'full'}
              style={mindmapLensMode === 'full' ? { display: 'none' } : undefined}
            >
              <Suspense fallback={<LoadingSurface compact label={mt('Preparing editor…', '正在准备编辑器…')} />}>
                <Editor
                  key={page.id}
                  page={page}
                  theme={theme}
                  autoFocus={!!page.database && !!page.showDescription && blankBody}
                />
              </Suspense>
            </div>
          </div>
        ) : (
          <Suspense fallback={<LoadingSurface compact label={mt('Preparing editor…', '正在准备编辑器…')} />}><Editor
            key={page.id}
            page={page}
            theme={theme}
            autoFocus={!!page.database && !!page.showDescription && blankBody}
          /></Suspense>
        )}
        {parent?.database?.subItems && (
          <section className="subitems-panel">
            <h4>
              {mt('Sub-items', '子项目')}{' '}
              <small>
                {workspace!.pages.filter((child) => child.subItemOf === page.id && !child.trashedAt).length}
              </small>
            </h4>
            {workspace!.pages
              .filter((child) => child.subItemOf === page.id && !child.trashedAt)
              .map((child) => (
                <button key={child.id} onClick={() => setPeekId(child.id)}>
                  <PageIcon icon={child.icon} size={15} />
                  {child.title || mt('Untitled', '无标题')}
                </button>
              ))}
            <button
              className="text-button"
              disabled={page.locked || parent.locked}
              onClick={async () => {
                try {
                  const child = await runCommand<Page>('subitem.create', { pageId: page.id, color: page.color });
                  if (child?.id) setPeekId(child.id);
                } catch (error) {
                  notify(error instanceof Error ? error.message : String(error));
                }
              }}
            >
              <Plus size={14} />
              {mt('Add sub-item', '添加子项目')}
            </button>
          </section>
        )}
        {parent?.database &&
          !page.locked &&
          !isTemplatePage(page, workspace!.pages) &&
          blankBody &&
          databaseTemplates(workspace!, parent.id).length > 0 && (
            <div className="record-template-options">
              <p>{mt('Choose a template to start', '选择一个模板开始')}</p>
              {databaseTemplates(workspace!, parent.id).map((template) => (
                <button
                  key={template.id}
                  onClick={async () => {
                    if (page.locked) return;
                    try {
                      await runCommand('template.apply', { templateId: template.id, pageId: page.id });
                    } catch (error) {
                      notify(String(error));
                    }
                  }}
                >
                  <PageIcon icon={template.icon} size={17} />
                  {template.title || mt('Untitled template', '无标题模板')}
                </button>
              ))}
            </div>
          )}
        {page.database ? (
          <Suspense fallback={<LoadingSurface compact label={mt('Loading database…', '正在加载数据库…')} />}><Database page={page} /></Suspense>
        ) : (
          children.length > 0 && (
            <div className="child-pages">
              {children.map((p) => (
                <button className="page-link-block" key={p.id} onClick={() => navigate(p.id)}>
                  <PageIcon icon={p.icon} />
                  <span>{p.title || mt('Untitled', '无标题')}</span>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </div>
          )
        )}
        {directoryFiles.length > 0 && <section className="page-workspace-files" aria-label={mt('Files in folder', '文件夹中的文件')}>
          <h3>{mt('Files', '文件')}</h3>
          {directoryFiles.map(file => <button className="page-link-block" key={file.id} onClick={()=>navigate(file.id)}><PageIcon icon={file.icon}/><span>{file.title}</span></button>)}
        </section>}
        {!blocksDeferred &&
          !page.locked &&
          !page.title &&
          !parent?.database &&
          !page.database &&
          page.blocks.every(
            (b) => !b.content || (typeof b.content === 'string' ? !b.content : !b.content.length),
          ) && (
            <div className="empty-page-actions">
              <span>{mt('Start writing, or click any ready-to-use layout — zero setup:', '直接开始输入，或一键套用即用场景（无需复杂配置）：')}</span>
              <div className="empty-page-starter-row">
                {getStarterBlueprints()
                  .slice(0, 4)
                  .map((bp) => (
                    <button
                      key={bp.id}
                      type="button"
                      className="empty-starter-pill"
                      onClick={() => applyEmptyStarter(bp.id)}
                    >
                      <PageIcon icon={bp.icon} size={14} />
                      <span>{bp.title}</span>
                    </button>
                  ))}
                <button type="button" onClick={() => setModal({ type: 'templates', pageId: page.id })}>
                  {mt('Start from template', '更多模板…')}
                </button>
                <button type="button" onClick={() => create({ parentId: page.id })}>
                  <Plus size={14} />
                  {mt('Add subpage', '添加子页面')}
                </button>
              </div>
            </div>
          )}
        {page.space && linkedFiles.length > 0 && (
          <section className="page-workspace-files" aria-label={mt('Workspace file links', 'Workspace 文件链接')}>
            <h3>
              {mt('Space files', '空间文件')} <span>{linkedFiles.length}</span>
            </h3>
            {linkedFiles.map((file) => (
              <button
                type="button"
                className="page-link-block"
                key={file.id}
                onClick={() => {
                  const fileUrl = (file as any).url;
                  if (!fileUrl) return;
                  if (typeof window.native?.exportAsset === 'function') {
                    void window.native.exportAsset(fileUrl, file.name);
                  } else if (typeof window !== 'undefined') {
                    window.open(fileUrl, '_blank', 'noopener,noreferrer');
                  }
                }}
              >
                <PageIcon />
                <span>{file.name}</span>
                <ArrowUpRight size={14} />
              </button>
            ))}
          </section>
        )}
        <div className="page-bottom-space" />
      </article>
      {picker?.type === 'icon' && (
        <EmojiPicker
          {...picker}
          value={page.icon}
          onChange={(icon) => patch(page.id, { icon })}
          onClose={() => setPicker(null)}
        />
      )}
      {picker?.type === 'cover' && (
        <CoverPicker value={page.cover}
          {...picker}
          onChange={(cover) => patch(page.id, { cover, coverPosition: 50 })}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
});
