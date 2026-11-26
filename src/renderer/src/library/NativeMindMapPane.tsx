import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  Compass,
  Download,
  Filter,
  Flame,
  Focus,
  FolderTree,
  Frame,
  GitMerge,
  Home,
  Layers,
  Link2,
  ListTree,
  Map as MapIcon,
  MessageSquare,
  Minus,
  Moon,
  NotebookText,
  Palette,
  Pause,
  Pencil,
  Play,
  Plus,
  Presentation,
  Radio,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { LibraryAgentAction } from '../../../shared/library-agent';
import { api } from '../api';
import { emitAmbientFeedback } from '../chat/ambientFeedback';
import { motionAllowed, useSurfaceMotion } from '../chat/surfaceMotion';
import { EmployeePortrait } from '../components/EmployeePortrait';
import { Icon } from '../components/Icon';
import { interfaceLanguage, useI18n } from '../i18n';
import { CardInspectorDrawer, buildInspectorExcerptPartCard } from './CardInspectorDrawer';

export function isMatchingStudySetResponse(
  res: any,
  expectedSetId: string | null | undefined,
  activeSetId: string | null | undefined,
): boolean {
  const resolvedId = String(res?.studySet?.id ?? res?.id ?? expectedSetId ?? '');
  return Boolean(resolvedId && activeSetId && resolvedId === String(activeSetId));
}
import {
  type BotEmployee,
  pickDefaultBotId,
  saveLastBotId,
  sortReadyEmployees,
} from './LibraryBotBridge';
import { StudyOutlineView } from './StudyOutlineView';
import {
  MN_CARD_STATUSES,
  MN_MAP_TEMPLATES,
  MN_MAP_THEMES,
  MN_QUICK_COLORS,
  MN_SCHEMA_COLORS,
  type MapThemeId,
  buildClozeSegments,
  buildInstantFsrsCloze,
  buildReaderAssetUrl,
  buildStudyMarkdownOutline,
  collectSubtreeCardIds,
  createStudySetMutationCoordinator,
  getMapThemePalette,
  hasVisibleOverlay,
  isLibrarySurfaceActive,
  libraryPortalRoot,
  localizedColorLabel,
  parseClozeText,
  parseNotionNote,
  resolveStudyColorHex,
  sliceUtf16Safe,
  toggleNoteChecklistLine,
  topicSymbolEmoji,
} from './studyHelpers';
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  buildSpotlightTourSteps,
  cardExcerpt,
  cardFsrsMastery,
  cardPage,
  cardTags,
  clampZoom,
  computeMindMapEdges,
  computeMindMapLayout,
  computeSpotlightActiveSet,
  computeSpotlightCamera,
  computeSummaryBrackets,
  easeOutQuint,
  getRootZoomScale,
  reconcileSpotlightTourState,
  type EdgeLineStyle,
  type FsrsMasteryState,
  type JumpSourceDomain,
  type LayoutStructure,
} from './mindmapLayout';

const RATINGS = ['again', 'hard', 'good', 'easy'] as const;
type Rating = (typeof RATINGS)[number];

const RATING_TEXT: Record<Rating, readonly [string, string]> = {
  again: ['Again', '重来'],
  hard: ['Hard', '困难'],
  good: ['Good', '良好'],
  easy: ['Easy', '简单'],
};

type SubMode = 'map' | 'outline' | 'list' | 'review';

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

import { MindMapNode, type DropZoneKind } from './MindMapNode';
import { MindMapEdgesLayer } from './MindMapEdgesLayer';
import {
  computeDotGridTransform,
  computeVisibleWorldRect,
  isEdgeInViewport,
  isRectInViewport,
} from './mindmapViewport';

function NewStudySetPopover(props: {
  busy: boolean;
  newTitle: string;
  newDescription: string;
  onChangeTitle: (v: string) => void;
  onChangeDescription: (v: string) => void;
  onClose: () => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
}) {
  const popRef = useSurfaceMotion<HTMLFormElement>('menu');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(popRef.current)) return;
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !props.busy) {
        e.preventDefault();
        props.onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node) && !props.busy) {
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [props, popRef]);

  return (
    <form ref={popRef} className="mn-popover mn-new-set" onSubmit={props.onSubmit}>
      <header>
        <strong>{lt('New Study Set', '新建学习集')}</strong>
        <button
          type="button"
          className="mn-icon-btn"
          onClick={props.onClose}
          aria-label={lt('Close', '关闭')}
        >
          <Icon name="close" />
        </button>
      </header>
      <label className="mn-field">
        <span>{lt('Name', '名称')}</span>
        <input
          name="title"
          value={props.newTitle}
          autoFocus
          onChange={(event) => props.onChangeTitle(event.target.value)}
        />
      </label>
      <label className="mn-field">
        <span>{lt('Description', '描述')}</span>
        <textarea
          name="description"
          rows={2}
          value={props.newDescription}
          onChange={(event) => props.onChangeDescription(event.target.value)}
        />
      </label>
      <footer>
        <button type="button" className="mn-btn mn-btn-ghost" onClick={props.onClose}>
          {lt('Cancel', '取消')}
        </button>
        <button
          type="submit"
          className="mn-btn mn-primary"
          disabled={props.busy || !props.newTitle.trim()}
        >
          {lt('Create', '创建')}
        </button>
      </footer>
    </form>
  );
}

function EditStudySetDialog(props: {
  busy: boolean;
  setTitle: string;
  setDescription: string;
  onChangeTitle: (v: string) => void;
  onChangeDescription: (v: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const dlgRef = useSurfaceMotion<HTMLDivElement>('dialog');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(dlgRef.current)) return;
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !props.busy) {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dlgRef, props]);

  return (
    <div
      ref={dlgRef}
      id="dialog"
      className="mn-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !props.busy) props.onClose();
      }}
    >
      <form
        className="mn-dialog-body"
        role="dialog"
        aria-modal="true"
        aria-label={lt('Edit study set', '编辑学习集')}
        onSubmit={(event) => {
          event.preventDefault();
          props.onSave();
        }}
      >
        <header>
          <strong>{lt('Edit study set', '编辑学习集')}</strong>
          <button
            type="button"
            className="mn-icon-btn"
            onClick={props.onClose}
            aria-label={lt('Close', '关闭')}
          >
            <Icon name="close" />
          </button>
        </header>
        <label className="mn-field">
          <span>{lt('Name', '名称')}</span>
          <input
            name="title"
            value={props.setTitle}
            autoFocus
            onChange={(event) => props.onChangeTitle(event.target.value)}
          />
        </label>
        <label className="mn-field">
          <span>{lt('Description', '描述')}</span>
          <textarea
            name="description"
            rows={3}
            value={props.setDescription}
            onChange={(event) => props.onChangeDescription(event.target.value)}
          />
        </label>
        <footer>
          <button type="button" className="mn-btn mn-btn-ghost" onClick={props.onClose}>
            {lt('Cancel', '取消')}
          </button>
          <button
            id="dialog-submit"
            type="submit"
            className="mn-btn mn-primary"
            disabled={props.busy || !props.setTitle.trim()}
          >
            {lt('Save', '保存')}
          </button>
        </footer>
      </form>
    </div>
  );
}

export function NativeMindMapPane(props: {
  workspace?: string;
  active?: boolean;
  studySet: any | null;
  studySets: Array<{ id: string; title: string; cardCount?: number; documentCount?: number }>;
  activeCardId?: string | null;
  focusCardSeq?: number;
  recentExcerptCardId?: string | null;
  onSelectCard?: (card: any | null) => void;
  onSelectionChange?: (ids: string[]) => void;
  onJumpToSource?: (card: any, preferredDomain?: JumpSourceDomain) => void;
  onRefreshStudySet?: (setId: string) => Promise<any>;
  onStudySetChanged: (updatedSet: any) => void;
  onSwitchStudySet: (setId: string) => void;
  onCreateStudySet: (title: string, description?: string) => Promise<void>;
  onOpenExport?: () => void;
  onOpenAiGenerator?: (initialTab?: 'document' | 'channel') => void;
  employees?: BotEmployee[];
  aiHighlightCardIds?: string[];
  onAskAgentCards?: (opts: {
    action: LibraryAgentAction;
    cardIds: string[];
    employeeId?: string;
    openComposer?: boolean;
    anchorRect?: DOMRect;
  }) => void;
}) {
  const {
    workspace,
    active = true,
    studySet,
    studySets,
    activeCardId,
    focusCardSeq = 0,
    recentExcerptCardId = null,
    onSelectCard,
    onSelectionChange,
    onJumpToSource,
    onRefreshStudySet,
    onStudySetChanged,
    onSwitchStudySet,
    onCreateStudySet,
    onOpenExport,
    onOpenAiGenerator,
    employees = [],
    aiHighlightCardIds,
    onAskAgentCards,
  } = props;
  const readyEmployees = useMemo(() => sortReadyEmployees(employees), [employees]);
  const [ctxBotId, setCtxBotId] = useState<string>(() => pickDefaultBotId(readyEmployees));
  useEffect(() => {
    if (!ctxBotId && readyEmployees.length) setCtxBotId(pickDefaultBotId(readyEmployees));
  }, [ctxBotId, readyEmployees]);
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const markerUid = useId().replace(/:/g, '');
  const arrowMarkerId = `mn-cross-arrow-${markerUid}`;

  const [subMode, setSubMode] = useState<SubMode>('map');
  const [layoutStructure, setLayoutStructure] = useState<LayoutStructure>('balanced');
  const [mapTheme, setMapTheme] = useState<MapThemeId>('radiance');
  const [edgeLineStyle, setEdgeLineStyle] = useState<EdgeLineStyle>('tapered');
  const [stylePopoverOpen, setStylePopoverOpen] = useState(false);
  const [minimapVisible, setMinimapVisible] = useState(true);
  const [focusRootId, setFocusRootId] = useState<string | null>(null);
  const [mapSearchOpen, setMapSearchOpen] = useState(false);
  const [mapSearchQuery, setMapSearchQuery] = useState('');
  const [mapSearchCursor, setMapSearchCursor] = useState(0);
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);
  const linkingFromIdRef = useRef<string | null>(null);
  linkingFromIdRef.current = linkingFromId;
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null);
  const [editingFrameTitle, setEditingFrameTitle] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(activeCardId ?? null);
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inlineEditId, setInlineEditId] = useState<string | null>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 40, y: 40 });
  const [isPanning, setIsPanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [showNewSet, setShowNewSet] = useState(false);
  const [showEditSet, setShowEditSet] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [setTitle, setSetTitle] = useState('');
  const [setDescription, setSetDescription] = useState('');

  const [draggedPositions, setDraggedPositions] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const [pendingDetachedRoots, setPendingDetachedRoots] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ cardId: string; zone: DropZoneKind } | null>(null);
  const dropTargetIdRef = useRef<{ cardId: string; zone: DropZoneKind } | null>(null);
  const liveDropPillRef = useRef<HTMLSpanElement | null>(null);
  const liveDragOffsetRef = useRef<{ cardId: string; dx: number; dy: number } | null>(null);
  const liveDragRafRef = useRef<number>(0);
  const pendingDragOffsetRef = useRef<{
    cardId: string;
    dx: number;
    dy: number;
    hit: { cardId: string; zone: DropZoneKind } | null;
  } | null>(null);
  const gridLayerRef = useRef<HTMLDivElement | null>(null);
  const dragPreviewPathRef = useRef<SVGPathElement | null>(null);
  const dragMergeHaloRef = useRef<SVGCircleElement | null>(null);
  const linkPreviewPathRef = useRef<SVGPathElement | null>(null);
  const linkPreviewRafRef = useRef<number>(0);
  const pendingLinkCursorRef = useRef<{ x: number; y: number } | null>(null);
  const linkCanvasMetricsRef = useRef<{ left: number; top: number; scale: number } | null>(null);

  const hideLiveDragPreviewDom = useCallback(() => {
    if (dragPreviewPathRef.current) {
      dragPreviewPathRef.current.style.display = 'none';
      dragPreviewPathRef.current.removeAttribute('d');
    }
    if (dragMergeHaloRef.current) {
      dragMergeHaloRef.current.style.display = 'none';
    }
  }, []);

  const hideLiveLinkPreviewDom = useCallback(() => {
    if (linkPreviewRafRef.current) {
      cancelAnimationFrame(linkPreviewRafRef.current);
      linkPreviewRafRef.current = 0;
    }
    pendingLinkCursorRef.current = null;
    if (linkPreviewPathRef.current) {
      linkPreviewPathRef.current.style.display = 'none';
      linkPreviewPathRef.current.removeAttribute('d');
    }
  }, []);

  useLayoutEffect(() => {
    if (!linkingFromId) {
      linkCanvasMetricsRef.current = null;
      hideLiveLinkPreviewDom();
      return;
    }
    const updateLinkCanvasMetrics = () => {
      const el = canvasRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      linkCanvasMetricsRef.current = {
        left: r.left,
        top: r.top,
        scale: getRootZoomScale(),
      };
    };
    updateLinkCanvasMetrics();
    window.addEventListener('resize', updateLinkCanvasMetrics);
    window.addEventListener('scroll', updateLinkCanvasMetrics, true);
    return () => {
      window.removeEventListener('resize', updateLinkCanvasMetrics);
      window.removeEventListener('scroll', updateLinkCanvasMetrics, true);
    };
  }, [linkingFromId, hideLiveLinkPreviewDom]);

  useEffect(
    () => () => {
      hideLiveLinkPreviewDom();
    },
    [hideLiveLinkPreviewDom],
  );
  const pendingFitAfterLayoutRef = useRef(false);
  const lastAutoFitSetIdRef = useRef<string>('');
  const prevCanvasWidthRef = useRef<number>(0);
  const fitToViewRef = useRef<() => void>(() => {});
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const justDraggedRef = useRef(false);
  const [canvasDropActive, setCanvasDropActive] = useState(false);
  const zoomValueBtnRef = useRef<HTMLButtonElement | null>(null);
  const stylePopoverRef = useRef<HTMLDivElement | null>(null);
  const spaceHeldRef = useRef(false);

  const marqueeElRef = useRef<SVGSVGElement | null>(null);
  const marqueeBoxRef = useRef<{ x: number; y: number; width: number; height: number } | null>(
    null,
  );
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [batchTagInput, setBatchTagInput] = useState('');

  const [query, setQuery] = useState('');
  const [colorFilter, setColorFilter] = useState('');
  const [docFilter, setDocFilter] = useState('');
  const [noteDraftId, setNoteDraftId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  // Review session state (snapshot-isolated so grading never shifts reviewIndex!)
  const [queue, setQueue] = useState<any | null>(null);
  const [queueLoading, setQueueLoading] = useState(false);
  const [sessionDeckIds, setSessionDeckIds] = useState<string[] | null>(null);
  const [reviewStats, setReviewStats] = useState<{
    cards: number;
    reviews: number;
    again: number;
    recallRate: number | null;
  } | null>(null);
  const [practiceAll, setPracticeAll] = useState(false);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [peekedClozeGroups, setPeekedClozeGroups] = useState<string[]>([]);
  const [peekedMaskIndices, setPeekedMaskIndices] = useState<number[]>([]);
  const [canUndoGrade, setCanUndoGrade] = useState(false);
  const [lastGradeWasAgain, setLastGradeWasAgain] = useState(false);
  const [preview, setPreview] = useState<Partial<Record<Rating, string>> | null>(null);
  const [sessionExtraIds, setSessionExtraIds] = useState<string[]>([]);
  const [reviewStreak, setReviewStreak] = useState(0);
  const historyActionRef = useRef<(method: 'study.undo' | 'study.redo') => void>(() => {});
  const showUndoToast = useCallback((message: string) => {
    emitAmbientFeedback({
      source: 'mindmap',
      dedupeKey: 'mindmap-undo',
      tone: 'info',
      icon: 'history',
      label: message,
      durationMs: 6500,
      action: {
        label: lt('Undo', '撤销'),
        onClick: () => historyActionRef.current('study.undo'),
      },
    });
  }, []);

  // XMind Pitch / Slide Presentation Mode state
  const [pitchOpen, setPitchOpen] = useState(false);
  const [pitchIndex, setPitchIndex] = useState(0);
  const [pitchDark, setPitchDark] = useState(true);
  const [pitchRootId, setPitchRootId] = useState<string | null>(null);

  // XMind × MarginNote Canvas Spotlight Tour state
  const [spotlightOpen, setSpotlightOpen] = useState(false);
  const [spotlightIndex, setSpotlightIndex] = useState(0);
  const [spotlightAutoPlay, setSpotlightAutoPlay] = useState(false);
  const [spotlightSyncSource, setSpotlightSyncSource] = useState(true);
  const [spotlightRootId, setSpotlightRootId] = useState<string | null>(null);

  // MarginNote 4 Multi-Dimensional Color & FSRS Heatmap Facet Filter Bar state
  const [facetBarOpen, setFacetBarOpen] = useState(false);
  const [facetColor, setFacetColor] = useState<string>('');
  const [facetStatus, setFacetStatus] = useState<'all' | 'todo' | 'doing' | 'done'>('all');
  const [facetFsrs, setFacetFsrs] = useState<'all' | 'due' | 'learning' | 'mastered'>('all');

  // Native Glassmorphic Right-Click Context Menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    cardId: string | null;
    canvasX: number;
    canvasY: number;
  } | null>(null);

  // Real DOM node height measurement via shared ResizeObserver
  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>({});
  const nodeElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const elToCardIdRef = useRef<WeakMap<Element, string>>(new WeakMap());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const updates: Record<string, number> = {};
      let changed = false;
      for (const entry of entries) {
        const cid = elToCardIdRef.current.get(entry.target);
        if (!cid) continue;
        if (pointerDragRef.current?.active && pointerDragRef.current.cardId === cid) continue;
        const h = Math.round((entry.target as HTMLElement).offsetHeight);
        if (h > 40) {
          updates[cid] = h;
          changed = true;
        }
      }
      if (!changed) return;
      setMeasuredHeights((prev) => {
        let anyDiff = false;
        for (const [k, v] of Object.entries(updates)) {
          if (Math.abs((prev[k] ?? 0) - v) >= 2) {
            anyDiff = true;
            break;
          }
        }
        return anyDiff ? { ...prev, ...updates } : prev;
      });
    });
    resizeObserverRef.current = ro;
    for (const el of nodeElsRef.current.values()) ro.observe(el);
    return () => {
      ro.disconnect();
      resizeObserverRef.current = null;
    };
  }, []);

  const handleMeasureNode = useCallback((cardId: string, el: HTMLDivElement | null) => {
    const prevEl = nodeElsRef.current.get(cardId);
    if (prevEl && prevEl !== el) {
      resizeObserverRef.current?.unobserve(prevEl);
      nodeElsRef.current.delete(cardId);
    }
    if (el) {
      nodeElsRef.current.set(cardId, el);
      elToCardIdRef.current.set(el, cardId);
      resizeObserverRef.current?.observe(el);
    }
  }, []);

  const dragSource = useRef<{ id: string; offsetX: number; offsetY: number } | null>(null);
  const panning = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
    rootScale: number;
    pointerId: number;
    captured: boolean;
  } | null>(null);
  const marqueeStartRef = useRef<{
    x: number;
    y: number;
    pointerId: number;
    canvasLeft: number;
    canvasTop: number;
    rootScale: number;
  } | null>(null);
  const emptyTitleRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const reviewScrollerRef = useRef<HTMLDivElement | null>(null);
  const gradeCardRef = useRef<(rating: Rating) => void>(() => {});
  const cameraAnimRef = useRef<number>(0);
  const handledFocusSeqRef = useRef<number>(0);

  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const stageTransformRef = useRef<HTMLDivElement | null>(null);
  const panFrameRef = useRef(0);
  const pendingPanRef = useRef<{ x: number; y: number } | null>(null);
  const minimapElRef = useRef<HTMLDivElement | null>(null);
  const minimapViewportRectRef = useRef<SVGRectElement | null>(null);
  const syncMarqueeDom = useCallback(
    (box: { x: number; y: number; width: number; height: number } | null) => {
      const el = marqueeElRef.current;
      if (!box) {
        if (el) {
          el.style.display = 'none';
          el.style.transform = '';
        }
        canvasRef.current?.classList.remove('is-marquee');
        return;
      }
      canvasRef.current?.classList.add('is-marquee');
      if (el) {
        el.style.display = 'block';
        el.style.transform = `translate3d(${box.x}px, ${box.y}px, 0) scale3d(${Math.max(1, box.width)}, ${Math.max(1, box.height)}, 1)`;
      }
    },
    [],
  );
  const minimapDragRef = useRef<{
    pointerId: number;
    vbX: number;
    vbY: number;
    vbW: number;
    vbH: number;
    mmLeft: number;
    mmTop: number;
    mmWidth: number;
    mmHeight: number;
    scale: number;
    viewW: number;
    viewH: number;
    moved: boolean;
  } | null>(null);
  const cleanupPointerDragRef = useRef<(() => void) | null>(null);
  const justDraggedTimerRef = useRef<number>(0);
  const recentlyAddedIdsRef = useRef<Map<string, number>>(new Map());
  const [recentlyAddedIds, setRecentlyAddedIds] = useState<Set<string>>(() => new Set());
  const [canvasReady, setCanvasReady] = useState(false);
  useEffect(() => {
    setCanvasReady(false);
    const raf = requestAnimationFrame(() => setCanvasReady(true));
    return () => cancelAnimationFrame(raf);
  }, [studySet?.id]);

  // Throttled camera snapshot for O(N) viewport culling (reuses the single canvasSize ResizeObserver below)
  const [cullCamera, setCullCamera] = useState<{ pan: { x: number; y: number }; zoom: number }>({
    pan,
    zoom,
  });
  const cullCameraRef = useRef(cullCamera);
  cullCameraRef.current = cullCamera;

  useEffect(() => {
    setCullCamera({ pan, zoom });
  }, [pan, zoom]);

  const onSelectCardRef = useRef(onSelectCard);
  const onJumpToSourceRef = useRef(onJumpToSource);
  const nodeActionsRef = useRef<{
    toggleCollapse: (card: any) => void;
    moveCard: (cardId: string, parentId: string | null) => void;
    isDescendantOf: (candidateId: string, ancestorId: string) => boolean;
  } | null>(null);

  const applyDropTargetDom = useCallback(
    (next: { cardId: string; zone: DropZoneKind } | null, dragActive = true) => {
      const prev = dropTargetIdRef.current;
      if (prev && (prev.cardId !== next?.cardId || prev.zone !== next?.zone)) {
        const prevEl = nodeElsRef.current.get(prev.cardId);
        if (prevEl) {
          prevEl.classList.remove('is-drop-target', 'is-drop-merge', 'is-drop-before', 'is-drop-after');
          prevEl.removeAttribute('data-drop-target');
          prevEl.removeAttribute('data-drop-zone');
        }
        if (liveDropPillRef.current?.parentElement) {
          liveDropPillRef.current.remove();
        }
      }
      dropTargetIdRef.current = next;
      if (canvasRef.current) {
        const canvasDrop = Boolean(dragActive && !next);
        canvasRef.current.classList.toggle('is-drop-target', canvasDrop);
        if (canvasDrop) {
          canvasRef.current.setAttribute('data-drop-target', 'true');
        } else {
          canvasRef.current.removeAttribute('data-drop-target');
        }
      }
      if (next) {
        const nextEl = nodeElsRef.current.get(next.cardId);
        if (nextEl) {
          nextEl.classList.remove('is-drop-target', 'is-drop-merge', 'is-drop-before', 'is-drop-after');
          const zoneClass =
            next.zone === 'child'
              ? 'is-drop-target'
              : next.zone === 'merge'
                ? 'is-drop-merge'
                : next.zone === 'before'
                  ? 'is-drop-before'
                  : 'is-drop-after';
          nextEl.classList.add(zoneClass);
          nextEl.setAttribute('data-drop-target', 'true');
          nextEl.setAttribute('data-drop-zone', next.zone);
          let pill = liveDropPillRef.current;
          if (!pill && typeof document !== 'undefined') {
            pill = document.createElement('span');
            pill.setAttribute('aria-hidden', 'true');
            liveDropPillRef.current = pill;
          }
          if (pill) {
            pill.className = `mn-drop-pill is-${next.zone}`;
            pill.textContent =
              next.zone === 'child'
                ? lt('Drop as Child', '成为子节点')
                : next.zone === 'merge'
                  ? lt('Merge Cards', '合并到此卡')
                  : next.zone === 'before'
                    ? lt('Insert Above', '移到上方')
                    : lt('Insert Below', '移到下方');
            if (pill.parentElement !== nextEl) {
              nextEl.prepend(pill);
            }
          }
        }
      } else if (liveDropPillRef.current?.parentElement) {
        liveDropPillRef.current.remove();
      }
    },
    [],
  );

  const clearLiveDropTargetDom = useCallback(() => {
    const prev = dropTargetIdRef.current;
    if (prev) {
      const prevEl = nodeElsRef.current.get(prev.cardId);
      if (prevEl) {
        prevEl.classList.remove('is-drop-target', 'is-drop-merge', 'is-drop-before', 'is-drop-after');
        prevEl.removeAttribute('data-drop-target');
        prevEl.removeAttribute('data-drop-zone');
      }
    }
    for (const el of nodeElsRef.current.values()) {
      if (el.hasAttribute('data-drop-target')) {
        el.classList.remove('is-drop-target', 'is-drop-merge', 'is-drop-before', 'is-drop-after');
        el.removeAttribute('data-drop-target');
        el.removeAttribute('data-drop-zone');
      }
    }
    dropTargetIdRef.current = null;
    if (liveDropPillRef.current?.parentElement) {
      liveDropPillRef.current.remove();
    }
    if (canvasRef.current) {
      canvasRef.current.classList.remove('is-drop-target');
      canvasRef.current.removeAttribute('data-drop-target');
    }
  }, []);

  const syncCanvasStageDom = useCallback((nextPan: { x: number; y: number }, nextZoom: number) => {
    const stage = stageTransformRef.current;
    if (stage) {
      stage.style.transform = `translate3d(${nextPan.x}px, ${nextPan.y}px, 0) scale(${nextZoom})`;
    }
    const canvas = canvasRef.current;
    if (canvas && (canvas.scrollLeft || canvas.scrollTop)) {
      canvas.scrollLeft = 0;
      canvas.scrollTop = 0;
    }
    if (gridLayerRef.current) {
      gridLayerRef.current.style.transform = computeDotGridTransform(nextPan.x, nextPan.y, nextZoom);
    }
    if (zoomValueBtnRef.current) {
      zoomValueBtnRef.current.textContent = `${Math.round(nextZoom * 100)}%`;
    }
    const mmVp = minimapViewportRectRef.current;
    if (mmVp && canvas) {
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (cw > 0 && ch > 0) {
        const sz = Math.max(0.1, nextZoom);
        mmVp.style.transform = `translate3d(${-nextPan.x / sz}px, ${-nextPan.y / sz}px, 0) scale(${Math.max(1, cw / sz)}, ${Math.max(1, ch / sz)})`;
      }
    }
    // Stream entering nodes proactively during large drags/zooms without re-rendering every pixel.
    const prevCull = cullCameraRef.current;
    const dx = nextPan.x - prevCull.pan.x;
    const dy = nextPan.y - prevCull.pan.y;
    if (dx * dx + dy * dy > 160 * 160 || Math.abs(nextZoom - prevCull.zoom) > 0.14) {
      setCullCamera({ pan: { ...nextPan }, zoom: nextZoom });
    }
  }, []);

  const cancelCameraAnim = useCallback(() => {
    if (cameraAnimRef.current) {
      cancelAnimationFrame(cameraAnimRef.current);
      cameraAnimRef.current = 0;
    }
  }, []);

  const animateCameraTo = useCallback(
    (targetPan: { x: number; y: number }, targetZoom: number, durationMs = 220) => {
      cancelCameraAnim();
      const clampedZoom = clampZoom(targetZoom);
      if (!motionAllowed()) {
        panRef.current = targetPan;
        zoomRef.current = clampedZoom;
        syncCanvasStageDom(targetPan, clampedZoom);
        setPan(targetPan);
        setZoom(clampedZoom);
        return;
      }
      const startPan = { ...panRef.current };
      const startZoom = zoomRef.current;
      if (
        Math.abs(startPan.x - targetPan.x) < 1 &&
        Math.abs(startPan.y - targetPan.y) < 1 &&
        Math.abs(startZoom - clampedZoom) < 0.005
      ) {
        panRef.current = targetPan;
        zoomRef.current = clampedZoom;
        syncCanvasStageDom(targetPan, clampedZoom);
        setPan(targetPan);
        setZoom(clampedZoom);
        return;
      }
      const duration = Math.max(120, durationMs);
      const t0 = performance.now();
      const step = (now: number) => {
        const progress = Math.min(1, (now - t0) / duration);
        const eased = easeOutQuint(progress);
        const curPan = {
          x: startPan.x + (targetPan.x - startPan.x) * eased,
          y: startPan.y + (targetPan.y - startPan.y) * eased,
        };
        const curZoom = startZoom + (clampedZoom - startZoom) * eased;
        panRef.current = curPan;
        zoomRef.current = curZoom;
        syncCanvasStageDom(curPan, curZoom);
        if (progress < 1) {
          cameraAnimRef.current = requestAnimationFrame(step);
        } else {
          cameraAnimRef.current = 0;
          panRef.current = targetPan;
          zoomRef.current = clampedZoom;
          syncCanvasStageDom(targetPan, clampedZoom);
          setPan(targetPan);
          setZoom(clampedZoom);
        }
      };
      cameraAnimRef.current = requestAnimationFrame(step);
    },
    [cancelCameraAnim, syncCanvasStageDom],
  );

  const zoomAroundViewportCenter = useCallback(
    (targetZoom: number) => {
      const clamped = clampZoom(targetZoom);
      const canvas = canvasRef.current;
      if (!canvas) {
        animateCameraTo(panRef.current, clamped);
        return;
      }
      const rootScale = getRootZoomScale();
      const rect = canvas.getBoundingClientRect();
      const cx = (canvas.clientWidth || rect.width / rootScale) / 2;
      const cy = (canvas.clientHeight || rect.height / rootScale) / 2;
      const prevZoom = zoomRef.current;
      const scale = clamped / prevZoom;
      const curPan = panRef.current;
      animateCameraTo(
        {
          x: cx - (cx - curPan.x) * scale,
          y: cy - (cy - curPan.y) * scale,
        },
        clamped,
      );
    },
    [animateCameraTo],
  );

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    onSelectCardRef.current = onSelectCard;
  }, [onSelectCard]);

  useEffect(() => {
    onJumpToSourceRef.current = onJumpToSource;
  }, [onJumpToSource]);

  useEffect(() => {
    onSelectionChange?.(
      selectedIds.length >= 2 ? selectedIds : selectedId ? [selectedId] : [],
    );
  }, [onSelectionChange, selectedId, selectedIds]);

  const releaseSafePointerCapture = (el: Element | null, pointerId: number) => {
    if (!el) return;
    try {
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
    } catch {
      /* ignore already-released pointer */
    }
  };

  const abortInteractiveDrags = useCallback(() => {
    cleanupPointerDragRef.current?.();
    spaceHeldRef.current = false;
    if (marqueeStartRef.current) {
      releaseSafePointerCapture(canvasRef.current, marqueeStartRef.current.pointerId);
      marqueeStartRef.current = null;
    }
    marqueeBoxRef.current = null;
    if (marqueeFrameRef.current) {
      cancelAnimationFrame(marqueeFrameRef.current);
      marqueeFrameRef.current = 0;
    }
    syncMarqueeDom(null);
    if (panning.current) {
      releaseSafePointerCapture(canvasRef.current, panning.current.pointerId);
      panning.current = null;
      setIsPanning(false);
      if (panFrameRef.current) {
        cancelAnimationFrame(panFrameRef.current);
        panFrameRef.current = 0;
      }
      const committed = pendingPanRef.current ?? panRef.current;
      pendingPanRef.current = null;
      panRef.current = committed;
      syncCanvasStageDom(committed, zoomRef.current);
      setPan((prev) => (prev.x === committed.x && prev.y === committed.y ? prev : committed));
    }
    if (minimapDragRef.current) {
      const mmDrag = minimapDragRef.current;
      minimapDragRef.current = null;
      releaseSafePointerCapture(minimapElRef.current, mmDrag.pointerId);
      if (mmDrag.moved) {
        setPan({ ...panRef.current });
      }
    }
    dragSource.current = null;
    if (liveDragRafRef.current) {
      cancelAnimationFrame(liveDragRafRef.current);
      liveDragRafRef.current = 0;
    }
    pendingDragOffsetRef.current = null;
    liveDragOffsetRef.current = null;
    clearLiveDropTargetDom();
    setDraggingCardId(null);
    setDropTarget(null);
    hideLiveDragPreviewDom();
    setCanvasDropActive(false);
  }, [clearLiveDropTargetDom, hideLiveDragPreviewDom, syncCanvasStageDom]);

  useEffect(
    () => () => {
      cancelCameraAnim();
      abortInteractiveDrags();
      if (panFrameRef.current) cancelAnimationFrame(panFrameRef.current);
      if (justDraggedTimerRef.current) window.clearTimeout(justDraggedTimerRef.current);
      for (const timerId of recentlyAddedIdsRef.current.values()) {
        window.clearTimeout(timerId);
      }
      recentlyAddedIdsRef.current.clear();
    },
    [abortInteractiveDrags, cancelCameraAnim],
  );

  useEffect(() => {
    const onBlur = () => abortInteractiveDrags();
    const onVisChange = () => {
      if (document.hidden) abortInteractiveDrags();
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [abortInteractiveDrags]);

  const spotlightAppliedStepKeyRef = useRef<string | null>(null);
  const spotlightAutoPlayRef = useRef(spotlightAutoPlay);
  useEffect(() => {
    spotlightAutoPlayRef.current = spotlightAutoPlay;
  }, [spotlightAutoPlay]);
  const pauseSpotlightAutoPlay = useCallback(() => {
    if (spotlightAutoPlayRef.current) {
      spotlightAutoPlayRef.current = false;
      setSpotlightAutoPlay(false);
    }
  }, []);

  useEffect(() => {
    if (!active || subMode !== 'map') {
      cancelCameraAnim();
      abortInteractiveDrags();
    }
    if (!active) {
      setContextMenu(null);
      setPitchOpen(false);
      setPitchRootId(null);
      setStylePopoverOpen(false);
      setShowNewSet(false);
      setShowEditSet(false);
      setBatchTagOpen(false);
    }
  }, [abortInteractiveDrags, active, cancelCameraAnim, subMode]);

  // Reset transient inline/drag state when switching subModes
  const changeSubMode = useCallback((next: SubMode) => {
    cancelCameraAnim();
    abortInteractiveDrags();
    spotlightAppliedStepKeyRef.current = null;
    spotlightAutoPlayRef.current = false;
    setInlineEditId(null);
    setEditingFrameId(null);
    setInspectorOpen(false);
    setLinkingFromId(null);
    setStylePopoverOpen(false);
    setContextMenu(null);
    setPitchOpen(false);
    setPitchRootId(null);
    setSpotlightOpen(false);
    setSpotlightAutoPlay(false);
    setSubMode(next);
  }, [abortInteractiveDrags, cancelCameraAnim]);

  const rawCards = useMemo<any[]>(
    () => (Array.isArray(studySet?.cards) ? studySet.cards : []),
    [studySet],
  );
  useEffect(() => {
    const pendingIds = Object.keys(pendingDetachedRoots);
    if (pendingIds.length === 0) return;
    const rawMap = new Map<string, any>();
    for (const c of rawCards) if (c?.id) rawMap.set(String(c.id), c);
    let changed = false;
    const next: Record<string, { x: number; y: number }> = {};
    for (const [id, pos] of Object.entries(pendingDetachedRoots)) {
      const c = rawMap.get(id);
      if (c && c.parentId) {
        next[id] = pos;
      } else {
        changed = true;
      }
    }
    if (changed) setPendingDetachedRoots(next);
  }, [rawCards, pendingDetachedRoots]);
  const cards = useMemo<any[]>(() => {
    if (Object.keys(pendingDetachedRoots).length === 0) return rawCards;
    let mutated = false;
    const projected = rawCards.map((c) => {
      const cid = c?.id ? String(c.id) : '';
      const detached = cid ? pendingDetachedRoots[cid] : undefined;
      if (!detached || !c.parentId) return c;
      mutated = true;
      return {
        ...c,
        parentId: null,
        position: detached,
        mindmap: { ...(c.mindmap || {}), x: detached.x, y: detached.y },
      };
    });
    return mutated ? projected : rawCards;
  }, [rawCards, pendingDetachedRoots]);
  const cardById = useMemo(() => {
    const map = new Map<string, any>();
    for (const card of cards) if (card?.id) map.set(card.id, card);
    return map;
  }, [cards]);
  const selectedCard = selectedId ? cardById.get(selectedId) ?? null : null;
  const selectedParentId =
    typeof selectedCard?.parentId === 'string' && selectedCard.parentId
      ? selectedCard.parentId
      : '';
  const revision = Number(studySet?.revision ?? 0);
  const setId = typeof studySet?.id === 'string' ? studySet.id : '';
  const setIdRef = useRef(setId);
  const mountedRef = useRef(true);
  const busyCountBySetRef = useRef<Map<string, number>>(new Map());
  const revisionBySetRef = useRef<Map<string, number>>(new Map());
  const mutationQueueBySetRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const inlineEditSetIdRef = useRef<string>('');
  const editingFrameOriginRef = useRef<{ frameId: string; setId: string; committed: boolean } | null>(null);
  const noteDraftSetIdRef = useRef<string>('');
  const editingSetIdRef = useRef<string>('');
  const noteDraftIdRef = useRef<string | null>(null);
  const wheelFrameRef = useRef(0);
  const pendingWheelRef = useRef<{ pan: { x: number; y: number }; zoom: number } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    setIdRef.current = setId;
    if (setId && Number.isFinite(revision)) {
      const inFlight = busyCountBySetRef.current.get(setId) ?? 0;
      const prev = revisionBySetRef.current.get(setId);
      if (inFlight === 0 || prev === undefined || revision > prev) {
        revisionBySetRef.current.set(setId, revision);
      }
    }
  }, [setId, revision]);

  useEffect(() => {
    noteDraftIdRef.current = noteDraftId;
  }, [noteDraftId]);

  useEffect(() => {
    cancelCameraAnim();
    abortInteractiveDrags();
    spotlightAppliedStepKeyRef.current = null;
    spotlightAutoPlayRef.current = false;
    pendingSelectIdRef.current = null;
    inlineEditSetIdRef.current = '';
    editingFrameOriginRef.current = null;
    noteDraftSetIdRef.current = '';
    editingSetIdRef.current = '';
    setBusy((busyCountBySetRef.current.get(setId) ?? 0) > 0);
    setError('');
    setFocusRootId(null);
    setLinkingFromId(null);
    setPitchOpen(false);
    setPitchRootId(null);
    setPitchIndex(0);
    setSpotlightOpen(false);
    setSpotlightAutoPlay(false);
    setSpotlightRootId(null);
    setSpotlightIndex(0);
    setSelectedIds([]);
    setBatchTagOpen(false);
    setBatchTagInput('');
    setContextMenu(null);
    setInlineEditId(null);
    setEditingFrameId(null);
    setNoteDraftId(null);
    setNoteDraft('');
    setShowEditSet(false);
    setShowNewSet(false);
    setInspectorOpen(false);
    setDraggedPositions({});
    setPendingDetachedRoots({});
    setFacetColor('');
    setFacetStatus('all');
    setFacetFsrs('all');
    for (const timerId of recentlyAddedIdsRef.current.values()) {
      window.clearTimeout(timerId);
    }
    recentlyAddedIdsRef.current.clear();
    setRecentlyAddedIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [abortInteractiveDrags, cancelCameraAnim, setId]);

  // Hydrate persisted XMind theme / line style from studySet.map.mindmap
  useEffect(() => {
    const srvTheme = studySet?.map?.mindmap?.theme;
    if (typeof srvTheme === 'string' && MN_MAP_THEMES.some((t) => t.id === srvTheme)) {
      setMapTheme(srvTheme as MapThemeId);
    }
    const srvLine = studySet?.map?.mindmap?.line;
    if (
      srvLine === 'tapered' ||
      srvLine === 'curve' ||
      srvLine === 'elbow' ||
      srvLine === 'straight'
    ) {
      setEdgeLineStyle(srvLine);
    }
  }, [studySet?.id, studySet?.map?.mindmap?.theme, studySet?.map?.mindmap?.line]);

  // Close style popover on outside click
  useEffect(() => {
    if (!stylePopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && !stylePopoverRef.current?.contains(t) && !(t as HTMLElement).closest?.('[data-mindmap-style-btn="true"]')) {
        setStylePopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [stylePopoverOpen]);

  useEffect(
    () => () => {
      if (wheelFrameRef.current) cancelAnimationFrame(wheelFrameRef.current);
    },
    [],
  );

  const colorMap: Record<string, string> =
    studySet?.colors && typeof studySet.colors === 'object' ? studySet.colors : {};
  const colorHex = useCallback(
    (color?: string) => resolveStudyColorHex(color, colorMap),
    [colorMap],
  );

  const callStudy = useCallback(
    async (method: string, params: Record<string, unknown>) => {
      const args: Record<string, unknown> = { method, params };
      if (workspace) args.workspace = workspace;
      return api.call<any>('reader.call', args);
    },
    [workspace],
  );

  const recordStudySetRevision = useCallback((payload: any, fallbackSetId?: string) => {
    const resolvedId = String(payload?.studySet?.id ?? payload?.id ?? fallbackSetId ?? '');
    const rev = payload?.studySet?.revision ?? payload?.revision;
    if (resolvedId && typeof rev === 'number' && Number.isFinite(rev)) {
      revisionBySetRef.current.set(resolvedId, rev);
    }
  }, []);

  const getExpectedRevision = useCallback((targetSetId?: string) => {
    const key = targetSetId || setIdRef.current;
    return key ? (revisionBySetRef.current.get(key) ?? 0) : 0;
  }, []);

  const applyStudyResponse = useCallback(
    (res: any, expectedSetId?: string): boolean => {
      recordStudySetRevision(res, expectedSetId);
      const matched = isMatchingStudySetResponse(res, expectedSetId, setIdRef.current);
      if (!matched) {
        if (res && mountedRef.current) {
          const payload = res?.studySet && typeof res.studySet === 'object' ? res.studySet : res;
          onStudySetChanged(
            payload?.id ? payload : expectedSetId ? { ...payload, id: expectedSetId } : res,
          );
        }
        return false;
      }
      if (mountedRef.current) {
        onStudySetChanged(res?.studySet ?? res);
      }
      return true;
    },
    [onStudySetChanged, recordStudySetRevision],
  );

  const refreshStudySet = useCallback(
    async (overrideSetId?: string) => {
      const reqSetId = overrideSetId || setIdRef.current;
      if (!reqSetId) return null;
      const full = onRefreshStudySet
        ? await onRefreshStudySet(reqSetId)
        : await callStudy('study.get', { setId: reqSetId });
      if (full) {
        recordStudySetRevision(full, reqSetId);
        if (mountedRef.current) onStudySetChanged(full);
      }
      return full;
    },
    [callStudy, onRefreshStudySet, onStudySetChanged, recordStudySetRevision],
  );

  const coordinator = useMemo(
    () =>
      createStudySetMutationCoordinator({
        getActiveSetId: () => setIdRef.current,
        isDisposed: () => !mountedRef.current,
        callStudy,
        refreshStudySet,
        applyStudyResponse,
        onStudySetChanged,
        onActiveBusyChange: (nextBusy) => setBusy(nextBusy),
        onActiveError: (label, message) => setError(`${label}: ${message}`),
        onClearActiveError: () => setError(''),
        revisionsBySet: revisionBySetRef.current,
        busyCountBySet: busyCountBySetRef.current,
        queuesBySet: mutationQueueBySetRef.current,
      }),
    [applyStudyResponse, callStudy, onStudySetChanged, refreshStudySet],
  );

  const runQueued = useCallback(
    (label: string, task: (reqSetId: string) => Promise<any>, explicitSetId?: string): Promise<any> =>
      coordinator.runQueued(label, task, explicitSetId),
    [coordinator],
  );

  const mutateStudy = useCallback(
    (
      label: string,
      method: string,
      params: Record<string, unknown>,
      targetSetId?: string,
    ): Promise<any> => coordinator.mutateStudy(label, method, params, targetSetId),
    [coordinator],
  );

  const pendingSelectIdRef = useRef<string | null>(null);

  useEffect(() => {
    setSelectedId(activeCardId ?? null);
  }, [activeCardId]);

  useEffect(() => {
    if (pendingSelectIdRef.current && cardById.has(pendingSelectIdRef.current)) {
      setSelectedId(pendingSelectIdRef.current);
      pendingSelectIdRef.current = null;
      return;
    }
    if (selectedId && !cardById.has(selectedId) && pendingSelectIdRef.current !== selectedId) {
      setSelectedId(null);
    }
    setSelectedIds((prev) => {
      const filtered = prev.filter((id) => cardById.has(id));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [cardById, selectedId]);

  const selectCard = useCallback(
    (card: any | null, additive = false) => {
      if (!card) {
        selectedIdRef.current = null;
        setSelectedId(null);
        setSelectedIds([]);
        setInspectorOpen(false);
        onSelectCardRef.current?.(null);
        return;
      }
      const id = String(card.id);
      if (additive) {
        const curSelectedId = selectedIdRef.current;
        setSelectedIds((prev) => {
          const seed = prev.length > 0 ? prev : curSelectedId ? [curSelectedId] : [];
          if (seed.includes(id)) {
            const next = seed.filter((x) => x !== id);
            const nextSel = next[next.length - 1] ?? null;
            selectedIdRef.current = nextSel;
            setSelectedId(nextSel);
            return next;
          }
          const next = [...seed, id];
          selectedIdRef.current = id;
          setSelectedId(id);
          return next;
        });
        onSelectCardRef.current?.(card);
        return;
      }
      setSelectedIds([]);
      selectedIdRef.current = id;
      setSelectedId(id);
      onSelectCardRef.current?.(card);
      // Full-duplex trace: clicking any MindMap branch with a document source smoothly scrolls & highlights the left reader WITHOUT leaping out to Chat/Mission!
      if (
        card?.source?.documentId ||
        card?.trace?.documentId ||
        cardPage(card) !== null ||
        typeof (card?.source?.locator?.section ?? card?.trace?.section) === 'number'
      ) {
        onJumpToSourceRef.current?.(card, 'document');
      }
    },
    [],
  );

  const effectiveDraggedPositions = useMemo(
    () =>
      Object.keys(pendingDetachedRoots).length === 0
        ? draggedPositions
        : { ...draggedPositions, ...pendingDetachedRoots },
    [draggedPositions, pendingDetachedRoots],
  );
  const layout = useMemo(
    () =>
      computeMindMapLayout({
        cards,
        cardById,
        draggedPositions: effectiveDraggedPositions,
        layoutStructure,
        measuredHeights,
        focusRootId,
      }),
    [cards, cardById, effectiveDraggedPositions, layoutStructure, measuredHeights, focusRootId],
  );

  const themePalette = useMemo(() => getMapThemePalette(mapTheme), [mapTheme]);

  // Canvas Search matches
  const mapSearchMatchIds = useMemo(() => {
    const q = mapSearchQuery.trim().toLowerCase();
    if (!mapSearchOpen || !q) return [] as string[];
    const matches: string[] = [];
    for (const c of cards) {
      if (layout.hiddenByCollapse.has(c.id)) continue;
      const hay = [c.title, c.text, c.editedText, c.note, ...cardTags(c)]
        .filter((v) => typeof v === 'string')
        .join(' ')
        .toLowerCase();
      if (hay.includes(q)) matches.push(String(c.id));
    }
    return matches;
  }, [cards, layout.hiddenByCollapse, mapSearchOpen, mapSearchQuery]);

  const mapSearchMatchSet = useMemo(() => new Set(mapSearchMatchIds), [mapSearchMatchIds]);

  // MarginNote 4 Multi-Dimensional Color + Task Status + FSRS Mastery Heatmap Facets
  const facetSummary = useMemo(() => {
    const colorCounts = new Map<string, number>();
    const statusCounts: Record<'todo' | 'doing' | 'done', number> = { todo: 0, doing: 0, done: 0 };
    const fsrsCounts: Record<'due' | 'learning' | 'mastered', number> = {
      due: 0,
      learning: 0,
      mastered: 0,
    };
    const fsrsByCard = new Map<string, FsrsMasteryState>();
    const nowMs = Date.now();
    for (const c of cards) {
      const cid = String(c.id);
      const col = typeof c.color === 'string' && c.color ? c.color : 'yellow';
      colorCounts.set(col, (colorCounts.get(col) ?? 0) + 1);
      const st = c?.mindmap?.status as string | undefined;
      if (st === 'todo' || st === 'doing' || st === 'done') {
        statusCounts[st] += 1;
      }
      const mastery = cardFsrsMastery(c, nowMs);
      fsrsByCard.set(cid, mastery);
      if (mastery !== 'none') {
        fsrsCounts[mastery] += 1;
      }
    }
    const orderedColors: Array<{ color: string; count: number }> = [];
    const seen = new Set<string>();
    for (const schemaCol of MN_SCHEMA_COLORS) {
      const cnt = colorCounts.get(schemaCol) ?? 0;
      if (cnt > 0) {
        orderedColors.push({ color: schemaCol, count: cnt });
        seen.add(schemaCol);
      }
    }
    for (const [col, cnt] of colorCounts.entries()) {
      if (!seen.has(col) && cnt > 0) orderedColors.push({ color: col, count: cnt });
    }
    return { orderedColors, statusCounts, fsrsCounts, fsrsByCard };
  }, [cards]);

  const hasActiveFacet = Boolean(
    facetColor || facetStatus !== 'all' || facetFsrs !== 'all',
  );

  const facetMatchSet = useMemo(() => {
    if (!hasActiveFacet) return new Set<string>();
    const matched = new Set<string>();
    for (const c of cards) {
      if (layout.hiddenByCollapse.has(c.id)) continue;
      const cid = String(c.id);
      const col = typeof c.color === 'string' && c.color ? c.color : 'yellow';
      if (facetColor && col !== facetColor) continue;
      if (facetStatus !== 'all' && c?.mindmap?.status !== facetStatus) continue;
      if (facetFsrs !== 'all' && facetSummary.fsrsByCard.get(cid) !== facetFsrs) continue;
      matched.add(cid);
    }
    return matched;
  }, [cards, facetColor, facetFsrs, facetStatus, facetSummary.fsrsByCard, hasActiveFacet, layout.hiddenByCollapse]);

  // Breadcrumb trail for Hoist / Focus Branch mode
  const focusBreadcrumbs = useMemo(() => {
    if (!focusRootId) return [] as Array<{ id: string; title: string }>;
    const trail: Array<{ id: string; title: string }> = [];
    let cur = cardById.get(focusRootId);
    let guard = 0;
    while (cur && guard < 32) {
      trail.unshift({ id: String(cur.id), title: String(cur.title || lt('Untitled', '未命名')) });
      cur = cur.parentId ? cardById.get(cur.parentId) : undefined;
      guard += 1;
    }
    return trail;
  }, [focusRootId, cardById]);

  // Smooth pan-to-card + auto-expand collapsed ancestors ONLY when focusCardSeq advances!
  useEffect(() => {
    if (!focusCardSeq || focusCardSeq === handledFocusSeqRef.current || !activeCardId) return;
    const card = cardById.get(activeCardId);
    if (!card) return;
    if (subMode === 'outline' || subMode === 'review') changeSubMode('map');

    const collapsedAncestors: string[] = [];
    let cur = card.parentId ? cardById.get(card.parentId) : null;
    let guard = 0;
    while (cur && guard < 64) {
      if (cur.collapsed) collapsedAncestors.push(cur.id);
      cur = cur.parentId ? cardById.get(cur.parentId) : null;
      guard += 1;
    }
    if (collapsedAncestors.length > 0 && setId) {
      void mutateStudy(lt('Expand branch', '展开分支'), 'study.cards.batch', {
        cardIds: collapsedAncestors,
        patch: { collapsed: false },
      });
      return;
    }

    const pos = layout.positions.get(activeCardId);
    const canvas = canvasRef.current;
    if (!pos || !canvas) return;
    const scale = getRootZoomScale();
    const rect = canvas.getBoundingClientRect();
    const cw = canvas.clientWidth || rect.width / scale;
    const ch = canvas.clientHeight || rect.height / scale;
    if (cw <= 0 || ch <= 0) return;
    handledFocusSeqRef.current = focusCardSeq;
    // Keep small maps cleanly framed inside the viewport so top/right cards never clip offscreen!
    if (cards.length <= 6) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const c of cards) {
        if (layout.hiddenByCollapse.has(c.id)) continue;
        const p = layout.positions.get(c.id);
        if (!p) continue;
        const cardH = layout.heights.get(String(c.id)) ?? NODE_HEIGHT;
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x + NODE_WIDTH);
        maxY = Math.max(maxY, p.y + cardH);
      }
      if (Number.isFinite(minX) && Number.isFinite(minY)) {
        const padX = 44;
        const padTop = 68;
        const padBottom = 60;
        const availW = Math.max(160, cw);
        const availH = Math.max(120, ch - padTop - padBottom);
        const bw = Math.max(1, maxX - minX);
        const bh = Math.max(1, maxY - minY);
        const nextZoom = clampZoom(Math.min((availW - padX * 2) / bw, availH / bh, 1));
        animateCameraTo(
          {
            x: Math.round((availW - bw * nextZoom) / 2 - minX * nextZoom),
            y: Math.round(padTop + (availH - bh * nextZoom) / 2 - minY * nextZoom),
          },
          nextZoom,
        );
        return;
      }
    }
    const currentZoom = zoomRef.current;
    const h = layout.heights.get(activeCardId) ?? NODE_HEIGHT;
    const nextPan = {
      x: Math.round(cw * 0.48 - (pos.x + NODE_WIDTH / 2) * currentZoom),
      y: Math.round(Math.max(76, ch * 0.48) - (pos.y + h / 2) * currentZoom),
    };
    animateCameraTo(nextPan, currentZoom);
  }, [
    focusCardSeq,
    activeCardId,
    cardById,
    layout,
    mutateStudy,
    setId,
    subMode,
    animateCameraTo,
    changeSubMode,
  ]);

  const fitToView = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scale = getRootZoomScale();
    const rect = canvas.getBoundingClientRect();
    const cw = canvas.clientWidth || rect.width / scale;
    const ch = canvas.clientHeight || rect.height / scale;
    if (cw <= 0 || ch <= 0) return;
    if (cards.length === 0) {
      animateCameraTo({ x: 40, y: 40 }, 1);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const card of cards) {
      if (layout.hiddenByCollapse.has(card.id)) continue;
      const position = layout.positions.get(card.id);
      if (!position) continue;
      const h = layout.heights.get(String(card.id)) ?? NODE_HEIGHT;
      minX = Math.min(minX, position.x);
      minY = Math.min(minY, position.y);
      maxX = Math.max(maxX, position.x + NODE_WIDTH);
      maxY = Math.max(maxY, position.y + h);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
    const inspectorOverlayWidth =
      inspectorOpen && selectedCard && cw <= 620 ? Math.min(280, cw * 0.48) : 0;
    const availW = Math.max(160, cw - inspectorOverlayWidth);
    const padX = 44;
    const padTop = 68;
    const padBottom = 60;
    const availH = Math.max(120, ch - padTop - padBottom);
    const boxWidth = Math.max(1, maxX - minX);
    const boxHeight = Math.max(1, maxY - minY);
    const nextZoom = clampZoom(
      Math.min((availW - padX * 2) / boxWidth, availH / boxHeight, 1),
    );
    const nextPan = {
      x: Math.round((availW - boxWidth * nextZoom) / 2 - minX * nextZoom),
      y: Math.round(padTop + (availH - boxHeight * nextZoom) / 2 - minY * nextZoom),
    };
    animateCameraTo(nextPan, nextZoom);
  }, [animateCameraTo, cards, inspectorOpen, layout, selectedCard]);

  fitToViewRef.current = fitToView;

  // Execute deferred fitToView AFTER React commits the newly computed layout (e.g. layout switch, focus branch, drag-drop)!
  useEffect(() => {
    if (!pendingFitAfterLayoutRef.current) return;
    pendingFitAfterLayoutRef.current = false;
    fitToView();
  }, [layout, fitToView]);

  // Auto-frame MindMap cleanly when opening a study set in Map view so nodes are never off-center or right-clipped
  useEffect(() => {
    if (!setId || subMode !== 'map' || cards.length === 0) return;
    if (lastAutoFitSetIdRef.current === setId) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    lastAutoFitSetIdRef.current = setId;
    const raf = requestAnimationFrame(() => {
      fitToViewRef.current();
    });
    return () => cancelAnimationFrame(raf);
  }, [setId, subMode, cards.length]);

  // Track live canvas dimensions via ResizeObserver for pixel-accurate minimap viewport box
  // and smooth re-framing when toggling Split Studio <-> Full MindMap
  useEffect(() => {
    if (subMode !== 'map') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const updateSize = (allowRefit: boolean) => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w <= 0 || h <= 0) return;
      setCanvasSize((prev) =>
        Math.abs(prev.width - w) < 2 && Math.abs(prev.height - h) < 2
          ? prev
          : { width: w, height: h },
      );
      const prevW = prevCanvasWidthRef.current;
      const isSplitDragging = Boolean(canvas.closest('.library-studio-stage.is-dragging-split'));
      if (!isSplitDragging) {
        prevCanvasWidthRef.current = w;
      }
      if (allowRefit && !isSplitDragging && !spotlightOpen && prevW > 0 && Math.abs(w - prevW) > 48) {
        requestAnimationFrame(() => fitToViewRef.current());
      }
    };
    updateSize(false);
    if (typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        updateSize(true);
      });
    });
    ro.observe(canvas);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [subMode, setId, Boolean(studySet), spotlightOpen]);

  const edges = useMemo(() => {
    const result: Array<{
      id: string;
      from: string;
      to: string;
      dashed: boolean;
      label?: string;
      color?: string;
      depth?: number;
    }> = [];
    for (const card of cards) {
      if (layout.hiddenByCollapse.has(card.id)) continue;
      if (
        !card.parentId ||
        !layout.positions.has(card.parentId) ||
        !layout.positions.has(card.id)
      ) {
        continue;
      }
      const bIdx = layout.branchIndex.get(String(card.id)) ?? 0;
      const depth = layout.depths.get(String(card.id)) ?? 1;
      const branchHex =
        mapTheme === 'mono'
          ? themePalette[0]
          : themePalette[bIdx % themePalette.length] ?? colorHex(card.color);
      result.push({
        id: `tree-${card.id}`,
        from: card.parentId,
        to: card.id,
        dashed: false,
        color: branchHex,
        depth,
      });
    }
    const links = Array.isArray(studySet?.links) ? studySet.links : [];
    const seenPairs = new Set<string>();
    for (const link of links) {
      if (!link?.from || !link?.to || link.from === link.to) continue;
      if (layout.hiddenByCollapse.has(link.from) || layout.hiddenByCollapse.has(link.to)) continue;
      if (!layout.positions.has(link.from) || !layout.positions.has(link.to)) continue;
      const pairKey = `${link.from}->${link.to}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      result.push({
        id: `link-${link.id ?? pairKey}`,
        from: link.from,
        to: link.to,
        dashed: true,
        label: typeof link.label === 'string' && link.label.trim() ? link.label.trim() : undefined,
      });
    }
    return result;
  }, [cards, colorHex, layout, mapTheme, studySet, themePalette]);

  const decorationFrames = useMemo(() => {
    const rawItems: any[] = Array.isArray(studySet?.map?.mindmap?.items)
      ? studySet.map.mindmap.items
      : [];
    const frames: Array<{
      id: string;
      kind: string;
      title: string;
      color: string;
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];
    for (const item of rawItems) {
      if (!item?.id || !Array.isArray(item.cardIds) || item.kind === 'summary') continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const cid of item.cardIds) {
        if (layout.hiddenByCollapse.has(cid)) continue;
        const pos = layout.positions.get(cid);
        if (!pos) continue;
        const h = layout.heights.get(String(cid)) ?? NODE_HEIGHT;
        minX = Math.min(minX, pos.x);
        minY = Math.min(minY, pos.y);
        maxX = Math.max(maxX, pos.x + NODE_WIDTH);
        maxY = Math.max(maxY, pos.y + h);
      }
      if (!Number.isFinite(minX)) continue;
      const pad = 16;
      frames.push({
        id: String(item.id),
        kind: String(item.kind || 'boundary'),
        title: typeof item.style?.title === 'string' ? item.style.title : '',
        color: resolveStudyColorHex(item.style?.color || 'blue', colorMap),
        x: minX - pad,
        y: minY - pad - (item.style?.title ? 14 : 0),
        width: maxX - minX + pad * 2,
        height: maxY - minY + pad * 2 + (item.style?.title ? 14 : 0),
      });
    }
    return frames;
  }, [studySet?.map?.mindmap?.items, layout, colorMap]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const summaryBrackets = useMemo(
    () =>
      computeSummaryBrackets(
        Array.isArray(studySet?.map?.mindmap?.items) ? studySet.map.mindmap.items : [],
        layout,
        colorHex,
      ),
    [studySet?.map?.mindmap?.items, layout, colorHex],
  );

  const isDescendantOf = useCallback(
    (candidateId: string, ancestorId: string): boolean => {
      let current = cardById.get(candidateId);
      let guard = 0;
      while (current?.parentId && guard < 1000) {
        if (current.parentId === ancestorId) return true;
        current = cardById.get(current.parentId);
        guard += 1;
      }
      return false;
    },
    [cardById],
  );

  const addNote = useCallback(
    (
      parentId?: string,
      canvasCoords?: { x: number; y: number },
      autoInlineEdit = false,
      targetSetId?: string,
    ) => {
      const reqSetId = targetSetId || (typeof studySet?.id === 'string' ? studySet.id : setIdRef.current);
      if (!studySet || !reqSetId) return;
      const isChild = Boolean(parentId);
      const prevIds = new Set(cards.map((c) => String(c.id)));
      void runQueued(
        isChild ? lt('Add child node', '添加子节点') : lt('Add root node', '新建根节点'),
        async (queuedSetId) => {
          const params: Record<string, unknown> = {
            title: isChild ? lt('New child note', '新建子节点') : lt('New root note', '新建根节点'),
          };
          if (parentId) params.parentId = parentId;
          else if (canvasCoords) {
            params.x = Math.round(canvasCoords.x);
            params.y = Math.round(canvasCoords.y);
          }
          const res = await callStudy('study.note.create', {
            setId: queuedSetId,
            ...params,
            expectedRevision: getExpectedRevision(queuedSetId),
          });
          if (!applyStudyResponse(res, queuedSetId)) return null;
          const nextCards = Array.isArray(res?.cards) ? res.cards : [];
          const createdCard =
            res?.card ??
            res?.note ??
            nextCards.find((c: any) => c?.id && !prevIds.has(String(c.id)));
          if (createdCard?.id && setIdRef.current === queuedSetId) {
            const nextId = String(createdCard.id);
            pendingSelectIdRef.current = nextId;
            setSelectedId(nextId);
            setSelectedIds([]);
            const prevTimer = recentlyAddedIdsRef.current.get(nextId);
            if (prevTimer) window.clearTimeout(prevTimer);
            setRecentlyAddedIds((prev) => {
              const next = new Set(prev);
              next.add(nextId);
              return next;
            });
            const timerId = window.setTimeout(() => {
              recentlyAddedIdsRef.current.delete(nextId);
              setRecentlyAddedIds((prev) => {
                if (!prev.has(nextId)) return prev;
                const next = new Set(prev);
                next.delete(nextId);
                return next;
              });
            }, 900);
            recentlyAddedIdsRef.current.set(nextId, timerId);
            if (!canvasCoords && !autoInlineEdit) {
              onSelectCardRef.current?.(createdCard);
            }
            if (canvasCoords || autoInlineEdit) {
              inlineEditSetIdRef.current = queuedSetId;
              setInlineEditId(nextId);
            }
          }
          if (setIdRef.current === queuedSetId) setDraggedPositions({});
          return res;
        },
        reqSetId,
      );
    },
    [applyStudyResponse, callStudy, cards, getExpectedRevision, runQueued, studySet],
  );

  const moveCard = useCallback(
    (cardId: string, parentId: string | null, index?: number, targetSetId?: string) => {
      const reqSetId = targetSetId || (typeof studySet?.id === 'string' ? studySet.id : setIdRef.current);
      if (!reqSetId || cardId === parentId) return;
      void mutateStudy(
        lt('Move card', '移动卡片'),
        'study.card.move',
        {
          cardId,
          parentId,
          ...(typeof index === 'number' ? { index } : {}),
        },
        reqSetId,
      ).then((res) => {
        if (res && setIdRef.current === reqSetId) {
          setDraggedPositions({});
          if (cards.length <= 8) pendingFitAfterLayoutRef.current = true;
        }
      });
    },
    [cards.length, mutateStudy, studySet],
  );

  const nodeInteractionRef = useRef<{
    busy: boolean;
    inlineEditId: string | null;
    cards: any[];
    cardById: Map<string, any>;
    studySet: any | null;
    isDescendantOf: (candidateId: string, ancestorId: string) => boolean;
    hitTestDropTarget: (
      draggedId: string,
      stageX: number,
      stageY: number,
      altHeld: boolean,
    ) => { cardId: string; zone: DropZoneKind } | null;
    moveCard: (cardId: string, parentId: string | null, index?: number, targetSetId?: string) => void;
    mutateStudy: (
      label: string,
      method: string,
      params: Record<string, unknown>,
      targetSetId?: string,
    ) => Promise<any>;
    addNote: (
      parentId?: string,
      canvasCoords?: { x: number; y: number },
      autoInlineEdit?: boolean,
      targetSetId?: string,
    ) => void;
  }>(null!);

  const onQuickAddChild = useCallback((parentId: string) => {
    const curSetId =
      typeof nodeInteractionRef.current.studySet?.id === 'string'
        ? nodeInteractionRef.current.studySet.id
        : undefined;
    nodeInteractionRef.current.addNote(parentId, undefined, true, curSetId);
  }, []);

  const onNodeToggleTodo = useCallback((card: any, lineIndex: number) => {
    const { studySet: curSet, mutateStudy: runMutate } = nodeInteractionRef.current;
    const reqSetId = typeof curSet?.id === 'string' ? curSet.id : '';
    if (!curSet || !reqSetId || typeof card?.note !== 'string') return;
    const nextNote = toggleNoteChecklistLine(card.note, lineIndex);
    if (nextNote === card.note) return;
    void runMutate(
      lt('Toggle checklist item', '切换待办状态'),
      'study.card.update',
      {
        cardId: card.id,
        note: nextNote,
      },
      reqSetId,
    );
  }, []);

  const onNodeCyclePriority = useCallback((card: any) => {
    const { studySet: curSet, mutateStudy: runMutate } = nodeInteractionRef.current;
    const reqSetId = typeof curSet?.id === 'string' ? curSet.id : '';
    if (!curSet || !reqSetId) return;
    const cur = typeof card?.mindmap?.priority === 'number' ? card.mindmap.priority : 0;
    const next = cur >= 3 ? 0 : cur + 1;
    void runMutate(
      lt('Update priority', '切换优先级'),
      'study.mindmap.topics.update',
      {
        cardIds: [card.id],
        patch: { priority: next },
      },
      reqSetId,
    );
  }, []);

  const onNodeCycleStatus = useCallback((card: any) => {
    const { studySet: curSet, mutateStudy: runMutate } = nodeInteractionRef.current;
    const reqSetId = typeof curSet?.id === 'string' ? curSet.id : '';
    if (!curSet || !reqSetId) return;
    const order = ['todo', 'doing', 'done', 'blocked', 'none'] as const;
    const cur = typeof card?.mindmap?.status === 'string' ? card.mindmap.status : 'none';
    const idx = order.indexOf(cur as (typeof order)[number]);
    const next = order[(idx + 1) % order.length];
    void runMutate(
      lt('Update status', '切换节点状态'),
      'study.mindmap.topics.update',
      {
        cardIds: [card.id],
        patch: { status: next },
      },
      reqSetId,
    );
  }, []);

  const applyMapStyleConfig = useCallback(
    (patch: { theme?: MapThemeId; line?: EdgeLineStyle }) => {
      if (patch.theme) setMapTheme(patch.theme);
      if (patch.line) setEdgeLineStyle(patch.line);
      if (!studySet) return;
      void mutateStudy(lt('Update map style', '更新脑图风格'), 'study.mindmap.configure', {
        patch,
      });
    },
    [mutateStudy, studySet],
  );

  const applyMapTemplate = useCallback(
    (templateId: string) => {
      if (!studySet) return;
      setStylePopoverOpen(false);
      void mutateStudy(lt('Apply map template', '应用导图模板'), 'study.mindmap.template.apply', {
        template: templateId,
      }).then((res) => {
        if (!res) return;
        if (templateId === 'cause') setLayoutStructure('fishbone');
        else if (templateId === 'organization') setLayoutStructure('org');
        else if (templateId === 'brainstorm') setLayoutStructure('balanced');
        else if (templateId === 'knowledge') setLayoutStructure('mindmap');
        pendingFitAfterLayoutRef.current = true;
      });
    },
    [fitToView, mutateStudy, studySet],
  );

  const handleSelectOrCompleteLink = useCallback(
    (card: any | null, additive = false) => {
      if (justDraggedRef.current) {
        justDraggedRef.current = false;
        return;
      }
      const curLinkingFromId = linkingFromIdRef.current;
      if (curLinkingFromId && card && String(card.id) !== curLinkingFromId) {
        const fromId = curLinkingFromId;
        const toId = String(card.id);
        const curSetId =
          typeof nodeInteractionRef.current.studySet?.id === 'string'
            ? nodeInteractionRef.current.studySet.id
            : undefined;
        linkingFromIdRef.current = null;
        setLinkingFromId(null);
        void nodeInteractionRef.current.mutateStudy(
          lt('Add relationship', '添加关联连线'),
          'study.link.add',
          {
            from: fromId,
            to: toId,
            label: lt('Relates to', '关联'),
            bidirectional: true,
          },
          curSetId,
        );
        return;
      }
      selectCard(card, additive);
    },
    [selectCard],
  );

  const focusNodeInViewport = useCallback(
    (targetId: string) => {
      const pos = layout.positions.get(targetId);
      const canvas = canvasRef.current;
      if (!pos || !canvas) return;
      const scale = getRootZoomScale();
      const rect = canvas.getBoundingClientRect();
      const cw = canvas.clientWidth || rect.width / scale;
      const ch = canvas.clientHeight || rect.height / scale;
      if (cw <= 0 || ch <= 0) return;
      const z = zoomRef.current;
      const h = layout.heights.get(targetId) ?? NODE_HEIGHT;
      animateCameraTo(
        {
          x: Math.round(cw * 0.46 - (pos.x + NODE_WIDTH / 2) * z),
          y: Math.round(ch * 0.48 - (pos.y + h / 2) * z),
        },
        z,
      );
    },
    [animateCameraTo, layout.heights, layout.positions],
  );

  const toggleCollapse = useCallback(
    (card: any) => {
      const reqSetId = typeof studySet?.id === 'string' ? studySet.id : '';
      if (!studySet || !reqSetId) return;
      void mutateStudy(
        lt('Toggle branch', '折叠分支'),
        'study.card.update',
        {
          cardId: card.id,
          collapsed: !card.collapsed,
        },
        reqSetId,
      );
    },
    [mutateStudy, studySet],
  );

  const commitInlineEdit = useCallback((card: any, nextTitle: string, originSetId?: string) => {
    const targetSetId =
      originSetId ||
      inlineEditSetIdRef.current ||
      (typeof nodeInteractionRef.current.studySet?.id === 'string'
        ? nodeInteractionRef.current.studySet.id
        : setIdRef.current);
    inlineEditSetIdRef.current = '';
    setInlineEditId(null);
    const trimmed = nextTitle.trim();
    if (!trimmed || trimmed === (card.title ?? '') || !targetSetId) return;
    void nodeInteractionRef.current.mutateStudy(
      lt('Rename card', '重命名卡片'),
      'study.card.update',
      {
        cardId: card.id,
        title: trimmed,
      },
      targetSetId,
    );
  }, []);

  const removeCardById = useCallback(
    (cardId: string, targetSetId?: string) => {
      const reqSetId = targetSetId || (typeof studySet?.id === 'string' ? studySet.id : '');
      if (!reqSetId) return;
      const childCount = layout.childCounts.get(cardId) ?? 0;
      void mutateStudy(
        lt('Delete card', '删除卡片'),
        'study.card.remove',
        {
          cardId,
          mode: 'subtree',
        },
        reqSetId,
      ).then((res) => {
        if (!res || setIdRef.current !== reqSetId) return;
        if (selectedId === cardId) selectCard(null);
        showUndoToast(
          childCount > 0
            ? lt(
                `Deleted card and ${childCount} child card(s).`,
                `已删除卡片及其 ${childCount} 张子卡片。`,
              )
            : lt('Card deleted.', '已删除卡片。'),
        );
      });
    },
    [layout.childCounts, mutateStudy, selectCard, selectedId, studySet],
  );

  const removeCard = useCallback(() => {
    if (!selectedCard) return;
    removeCardById(String(selectedCard.id), typeof studySet?.id === 'string' ? studySet.id : undefined);
  }, [removeCardById, selectedCard, studySet?.id]);

  const saveNoteInline = (card: any) => {
    const reqSetId =
      noteDraftSetIdRef.current ||
      (typeof studySet?.id === 'string' ? studySet.id : setIdRef.current);
    if (!studySet || !reqSetId) return;
    const cardId = String(card.id);
    const draft = noteDraft;
    void runQueued(
      lt('Save note', '保存备注'),
      async (queuedSetId) => {
        const res = await callStudy('study.card.update', {
          setId: queuedSetId,
          expectedRevision: getExpectedRevision(queuedSetId),
          cardId,
          note: draft,
        });
        if (!applyStudyResponse(res, queuedSetId)) return null;
        if (setIdRef.current === queuedSetId && noteDraftIdRef.current === cardId) {
          noteDraftIdRef.current = null;
          noteDraftSetIdRef.current = '';
          setNoteDraftId(null);
          setNoteDraft('');
        }
        return res;
      },
      reqSetId,
    );
  };

  const historyAction = useCallback(
    (method: 'study.undo' | 'study.redo') => {
      if (!studySet) return;
      void mutateStudy(
        method === 'study.undo' ? lt('Undo', '撤销') : lt('Redo', '重做'),
        method,
        {},
      ).then((res) => {
        if (res) setDraggedPositions({});
      });
    },
    [mutateStudy, studySet],
  );
  historyActionRef.current = historyAction;

  // Batch Multi-Select Operations
  const effectiveBatchIds = useMemo(
    () => (selectedIds.length >= 2 ? selectedIds : []),
    [selectedIds],
  );

  const handleBatchColor = (color: string) => {
    if (!effectiveBatchIds.length || busy) return;
    void mutateStudy(lt('Batch color', '批量设色'), 'study.cards.batch', {
      cardIds: effectiveBatchIds,
      patch: { color },
    });
  };

  const handleBatchAddTag = () => {
    const tag = batchTagInput.trim();
    if (!tag || !effectiveBatchIds.length || busy) return;
    void mutateStudy(lt('Batch tag', '批量添加标签'), 'study.cards.batch', {
      cardIds: effectiveBatchIds,
      patch: { addTags: [tag] },
    }).then((res) => {
      if (res) {
        setBatchTagInput('');
        setBatchTagOpen(false);
      }
    });
  };

  const handleBatchMerge = () => {
    if (effectiveBatchIds.length < 2) return;
    const first = cardById.get(effectiveBatchIds[0]);
    const title = first?.title
      ? `${first.title} (+${effectiveBatchIds.length - 1})`
      : lt('Merged Topic', '合并卡片组');
    void mutateStudy(lt('Merge cards', '合并选中卡片'), 'study.cards.merge', {
      cardIds: effectiveBatchIds,
      title: sliceUtf16Safe(title, 120),
    }).then((res) => {
      if (res) selectCard(null);
    });
  };

  const handleBatchSummary = () => {
    if (effectiveBatchIds.length < 2) return;
    void mutateStudy(lt('Create summary', '生成概要节点'), 'study.summary.create', {
      cardIds: effectiveBatchIds,
      title: lt('Summary', '概要总结'),
    }).then((res) => {
      if (res) selectCard(null);
    });
  };

  const handleBatchFrame = () => {
    if (!effectiveBatchIds.length) return;
    const chosenCards = effectiveBatchIds.map((id) => cardById.get(id)).filter(Boolean);
    if (!chosenCards.length) return;
    const allRoots = chosenCards.every((c) => !c.parentId);
    const sameParent = chosenCards.every((c) => c.parentId === chosenCards[0].parentId);
    if (!allRoots && !sameParent) {
      setError(
        lt(
          'Select sibling cards or root branches to group inside a frame.',
          '请选择同一父节点下的同级卡片或多个独立根节点来添加分组外框。',
        ),
      );
      return;
    }
    void mutateStudy(lt('Add frame', '添加分组外框'), 'study.mindmap.decoration.set', {
      kind: allRoots ? 'zone' : 'boundary',
      cardIds: effectiveBatchIds,
      style: {
        title: lt('Group', '分组'),
        color: '#4a90d9',
      },
    }).then((res) => {
      if (res) selectCard(null);
    });
  };

  /** One-click convert marquee-selected nodes / full subtree into active FSRS Cloze flashcards. */
  const handleConvertSubtreeToFsrs = useCallback(
    async (seedIds: string[]) => {
      const reqSetId = setIdRef.current;
      if (!studySet?.id || !reqSetId || !seedIds.length || busy) return;
      const expandedIds = collectSubtreeCardIds(cards, seedIds);
      if (!expandedIds.length) return;
      const result = await runQueued(
        lt('Convert to FSRS flashcards', '一键转为 FSRS 记忆闪卡'),
        async () => {
          let converted = 0;
          for (const cid of expandedIds) {
            if (setIdRef.current !== reqSetId) break;
            const card = cardById.get(cid);
            if (!card) continue;
            const generated = buildInstantFsrsCloze(card);
            const res = await callStudy('study.review.configure', {
              setId: reqSetId,
              expectedRevision: getExpectedRevision(reqSetId),
              cardId: cid,
              enabled: true,
              frontMode: 'emphasis',
              cloze: generated.cloze,
              revealMode: 'sequential',
              ...(generated.front ? { front: generated.front } : {}),
              ...(generated.back ? { back: generated.back } : {}),
            });
            if (!applyStudyResponse(res, reqSetId)) break;
            converted += 1;
          }
          return converted;
        },
        reqSetId,
      );
      if (setIdRef.current === reqSetId && typeof result === 'number' && result > 0) {
        emitAmbientFeedback({
          source: 'library',
          tone: 'success',
          icon: 'sparkle',
          label: lt(
            `Converted ${result} node(s) into FSRS flashcards`,
            `已将子树 ${result} 张节点转为 FSRS 记忆闪卡`,
          ),
          action: {
            label: lt('Start FSRS Review', '立即开始复习'),
            onClick: () => setSubMode('review'),
          },
          durationMs: 5200,
        });
      }
    },
    [applyStudyResponse, busy, callStudy, cardById, cards, getExpectedRevision, runQueued, setId, studySet?.id],
  );

  /** One-click export marquee-selected nodes / full subtree directly into a new Mission Notebook outline page. */
  const handleConvertSubtreeToNotebook = useCallback(
    async (seedIds: string[]) => {
      if (!studySet?.id || !seedIds.length) return;
      const expandedIds = collectSubtreeCardIds(cards, seedIds);
      const idSet = new Set(expandedIds);
      const subsetCards = cards.filter((c) => idSet.has(String(c.id)));
      if (!subsetCards.length) return;
      const firstRoot = subsetCards[0];
      const pageTitle = `${studySet.title || lt('Study Map', '脑图大纲')} · ${sliceUtf16Safe(String(firstRoot?.title || lt('Subtree Outline', '子树大纲')), 48)}`;
      const markdown = buildStudyMarkdownOutline({
        ...studySet,
        title: pageTitle,
        cards: subsetCards,
      });
      try {
        const createdPage = await api.call<{ id: string; title: string }>('notebook.call', {
          method: 'page.create',
          params: {
            title: pageTitle,
            icon: 'icon:BookOpen:blue',
            color: 'white',
          },
        });
        await api.call('notebook.call', {
          method: 'page.write-markdown',
          params: {
            pageId: createdPage.id,
            mode: 'replace',
            markdown,
          },
        });
        emitAmbientFeedback({
          source: 'library',
          tone: 'success',
          icon: 'check',
          label: lt(
            `Created Notebook outline (${subsetCards.length} nodes)`,
            `已将 ${subsetCards.length} 节点子树转为 Notebook 大纲`,
          ),
          detail: createdPage.title,
          action: {
            label: lt('Open in Mission', '打开 Notebook 页面'),
            onClick: () => {
              void (async () => {
                try {
                  sessionStorage.removeItem('aexus.missionTargetBlockId');
                  sessionStorage.setItem('aexus.missionTargetPageId', createdPage.id);
                } catch {
                  /* ignore */
                }
                await api.call('view.open', { kind: 'plan' }).catch(() => {});
                window.dispatchEvent(
                  new CustomEvent('aexus:jump-mission-page', { detail: { pageId: createdPage.id } }),
                );
              })();
            },
          },
          durationMs: 6000,
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [cards, studySet],
  );

  const handleBatchDelete = useCallback(() => {
    if (!effectiveBatchIds.length) return;
    const count = effectiveBatchIds.length;
    void mutateStudy(lt('Delete selected cards', '批量删除卡片'), 'study.cards.remove', {
      cardIds: effectiveBatchIds,
      mode: 'promote',
    }).then((res) => {
      if (!res) return;
      setSelectedIds([]);
      setSelectedId(null);
      showUndoToast(lt(`Deleted ${count} cards.`, `已批量删除 ${count} 张卡片。`));
    });
  }, [effectiveBatchIds, mutateStudy, showUndoToast]);

  const handleOrganizeByToc = () => {
    const sourceCardIds = cards.filter((c) => Boolean(c.source)).map((c) => String(c.id));
    if (!sourceCardIds.length) {
      setError(
        lt(
          'Excerpt at least one passage from a document before organizing by TOC.',
          '请先从文档摘录至少一张卡片，再按目录自动归类。',
        ),
      );
      return;
    }
    void mutateStudy(lt('Organize by TOC', '按文档章节目录归类'), 'study.cards.organize', {
      cardIds: sourceCardIds,
      by: 'toc',
    });
  };

  const saveStudySet = () => {
    const reqSetId =
      editingSetIdRef.current || (studySet?.id ? String(studySet.id) : setIdRef.current);
    if (!studySet || !reqSetId || !setTitle.trim()) return;
    const nextTitle = setTitle.trim();
    const nextDesc = setDescription;
    void runQueued(
      lt('Save study set', '保存学习集'),
      async (queuedSetId) => {
        const res = await callStudy('study.update', {
          setId: queuedSetId,
          expectedRevision: getExpectedRevision(queuedSetId),
          title: nextTitle,
          description: nextDesc,
        });
        const applied = applyStudyResponse(res, queuedSetId);
        if (setIdRef.current === queuedSetId) setShowEditSet(false);
        return applied ? res : null;
      },
      reqSetId,
    );
  };

  const createStudySet = (titleInput: string, description: string) => {
    const title = titleInput.trim();
    if (!title) return;
    void runQueued(lt('Create study set', '创建学习集'), async () => {
      await onCreateStudySet(title, description.trim() || undefined);
      setNewTitle('');
      setNewDescription('');
      setShowNewSet(false);
      return true;
    });
  };

  const onSubmitNewSet = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    createStudySet(newTitle, newDescription);
  };

  const onStartNewSet = () => {
    if (!studySet) {
      emptyTitleRef.current?.focus();
      return;
    }
    setShowNewSet((open) => !open);
  };

  nodeActionsRef.current = { toggleCollapse, moveCard, isDescendantOf };

  const isExternalModalOrEditorTarget = useCallback(
    (event: KeyboardEvent, opts?: { allowPitchOverlay?: boolean }): boolean => {
      if (
        inlineEditId ||
        editingFrameId ||
        showEditSet ||
        showNewSet ||
        Boolean(contextMenu) ||
        batchTagOpen
      ) {
        return true;
      }
      if (!opts?.allowPitchOverlay && (inspectorOpen || stylePopoverOpen)) {
        return true;
      }
      const target = (event.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(
            target.closest(
              '[contenteditable="true"], .mn-inspector, .mn-map-search, .mn-style-popover, [data-mn-context-menu="true"]',
            ),
          ))
      ) {
        return true;
      }
      if (typeof document !== 'undefined') {
        const selector = opts?.allowPitchOverlay
          ? '[aria-modal="true"]:not([data-mindmap-pitch-overlay="true"]), .modal-overlay, [role="dialog"]:not([data-mindmap-pitch-overlay="true"]), .library-studio-docpicker, [data-mn-context-menu="true"]'
          : '[aria-modal="true"], .modal-overlay, [role="dialog"], .library-studio-docpicker, [data-mn-context-menu="true"]';
        if (hasVisibleOverlay(selector)) return true;
      }
      return false;
    },
    [
      batchTagOpen,
      contextMenu,
      editingFrameId,
      inlineEditId,
      inspectorOpen,
      showEditSet,
      showNewSet,
      stylePopoverOpen,
    ],
  );

  // MindMap keyboard shortcuts (Scoped cleanly so toolbar/inspector Tab navigation is NEVER hijacked!)
  useEffect(() => {
    if (!active || subMode !== 'map' || !studySet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!active || !isLibrarySurfaceActive(canvasRef.current, active) || subMode !== 'map' || event.isComposing || event.keyCode === 229) return;
      if (event.defaultPrevented || inlineEditId || editingFrameId || showEditSet || showNewSet || contextMenu) return;
      if (
        hasVisibleOverlay(
          '[aria-modal="true"], .modal-overlay, [role="dialog"]:not([data-mindmap-style-popover="true"]), .library-studio-docpicker',
        )
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('[contenteditable="true"], .mn-inspector, [data-mn-context-menu="true"]'))
      ) {
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          if (studySet?.history?.canRedo) historyAction('study.redo');
        } else if (studySet?.history?.canUndo) {
          historyAction('study.undo');
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        if (studySet?.history?.canRedo) historyAction('study.redo');
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '0') {
        event.preventDefault();
        fitToView();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setMapSearchOpen(true);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'i' && selectedCard) {
        event.preventDefault();
        setInspectorOpen((v) => !v);
        return;
      }
      if (event.key === ' ' && !event.repeat && !target?.closest('button')) {
        spaceHeldRef.current = true;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const focusInsideNode = Boolean(target?.closest('.mn-node'));
      const focusInsideCanvas = Boolean(target?.closest('.mn-canvas') || target === document.body);

      if (event.key === 'Tab' && !event.shiftKey && selectedCard && focusInsideNode) {
        event.preventDefault();
        addNote(selectedCard.id, undefined, true);
      } else if (event.key === 'Enter' && selectedCard && focusInsideNode) {
        event.preventDefault();
        addNote(selectedCard.parentId || selectedCard.id, undefined, true);
      } else if (
        (event.key === 'f' || event.key === 'F') &&
        focusInsideCanvas &&
        !target?.closest('button')
      ) {
        event.preventDefault();
        fitToView();
      } else if (
        (event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight' ||
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown') &&
        selectedCard &&
        focusInsideNode
      ) {
        event.preventDefault();
        const curId = String(selectedCard.id);
        const curParentId = selectedCard.parentId ? String(selectedCard.parentId) : null;
        const siblings = cards.filter(
          (c) => (c.parentId ? String(c.parentId) : null) === curParentId && !layout.hiddenByCollapse.has(c.id),
        );
        const kids = cards.filter(
          (c) => c.parentId && String(c.parentId) === curId && !layout.hiddenByCollapse.has(c.id),
        );
        let nextCard: any = null;
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          const idx = siblings.findIndex((c) => String(c.id) === curId);
          if (idx >= 0 && siblings.length > 1) {
            const nextIdx =
              event.key === 'ArrowUp'
                ? Math.max(0, idx - 1)
                : Math.min(siblings.length - 1, idx + 1);
            nextCard = siblings[nextIdx];
          }
        } else if (event.key === 'ArrowRight') {
          nextCard = kids[0] ?? null;
        } else if (event.key === 'ArrowLeft') {
          nextCard = curParentId ? cardById.get(curParentId) ?? null : null;
        }
        if (nextCard && String(nextCard.id) !== curId) {
          selectCard(nextCard, false);
          focusNodeInViewport(String(nextCard.id));
          requestAnimationFrame(() => {
            nodeElsRef.current.get(String(nextCard.id))?.focus();
          });
        }
      } else if (
        (event.key === 'Delete' || event.key === 'Backspace') &&
        !busy &&
        focusInsideCanvas &&
        !target?.closest('button')
      ) {
        if (effectiveBatchIds.length >= 2) {
          event.preventDefault();
          handleBatchDelete();
        } else if (selectedCard) {
          event.preventDefault();
          removeCard();
        }
      } else if (event.key === 'Escape') {
        if (linkingFromId) {
          setLinkingFromId(null);
        } else if (inspectorOpen) {
          setInspectorOpen(false);
        } else if (stylePopoverOpen) {
          setStylePopoverOpen(false);
        } else if (mapSearchOpen) {
          setMapSearchOpen(false);
          setMapSearchQuery('');
        } else if (marqueeStartRef.current) {
          marqueeStartRef.current = null;
          marqueeBoxRef.current = null;
          syncMarqueeDom(null);
        } else if (batchTagOpen) {
          setBatchTagOpen(false);
        } else if (selectedIds.length > 0) {
          setSelectedIds([]);
        } else if (selectedCard) {
          selectCard(null);
        }
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === ' ') spaceHeldRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      spaceHeldRef.current = false;
    };
  }, [
    active,
    subMode,
    studySet,
    inlineEditId,
    editingFrameId,
    contextMenu,
    showEditSet,
    showNewSet,
    selectedCard,
    selectedIds.length,
    effectiveBatchIds.length,
    batchTagOpen,
    busy,
    cards,
    cardById,
    layout.hiddenByCollapse,
    linkingFromId,
    inspectorOpen,
    stylePopoverOpen,
    mapSearchOpen,
    addNote,
    removeCard,
    handleBatchDelete,
    historyAction,
    fitToView,
    focusNodeInViewport,
    selectCard,
  ]);

  const onCanvasPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 && event.button !== 1) return;
      const target = event.target as HTMLElement;
      if (
        !spaceHeldRef.current &&
        (target.closest('.mn-node') ||
          target.closest('.mn-toolbar') ||
          target.closest('.mn-batch-bar') ||
          target.closest('.mn-node-quickbar') ||
          target.closest('.mn-map-search') ||
          target.closest('.mn-facet-bar') ||
          target.closest('.mn-spotlight-hud') ||
          target.closest('.mn-focus-bar') ||
          target.closest('.mn-minimap') ||
          target.closest('.mn-minimap-toggle') ||
          target.closest('.mn-style-popover') ||
          target.closest('.mn-canvas-empty-hint') ||
          target.closest('.mn-decoration-remove'))
      ) {
        return;
      }
      if (linkingFromId) {
        setLinkingFromId(null);
      }
      cancelCameraAnim();
      if (event.shiftKey && event.button === 0 && canvasRef.current) {
        const scale = getRootZoomScale();
        const rect = canvasRef.current.getBoundingClientRect();
        const sx = (event.clientX - rect.left) / scale;
        const sy = (event.clientY - rect.top) / scale;
        marqueeStartRef.current = {
          x: sx,
          y: sy,
          pointerId: event.pointerId,
          canvasLeft: rect.left,
          canvasTop: rect.top,
          rootScale: scale,
        };
        const zero = { x: sx, y: sy, width: 0, height: 0 };
        marqueeBoxRef.current = zero;
        syncMarqueeDom(zero);
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
      if (selectedIds.length > 0) setSelectedIds([]);
      const current = panRef.current;
      panning.current = {
        x: event.clientX,
        y: event.clientY,
        left: current.x,
        top: current.y,
        rootScale: getRootZoomScale(),
        pointerId: event.pointerId,
        captured: false,
      };
    },
    [cancelCameraAnim, linkingFromId, selectedIds.length],
  );

  const marqueeFrameRef = useRef<number>(0);

  const onCanvasPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const mStart = marqueeStartRef.current;
      if (mStart) {
        const scale = mStart.rootScale;
        const cx = (event.clientX - mStart.canvasLeft) / scale;
        const cy = (event.clientY - mStart.canvasTop) / scale;
        const sx = mStart.x;
        const sy = mStart.y;
        const nextBox = {
          x: Math.min(sx, cx),
          y: Math.min(sy, cy),
          width: Math.abs(cx - sx),
          height: Math.abs(cy - sy),
        };
        marqueeBoxRef.current = nextBox;
        if (!marqueeFrameRef.current) {
          marqueeFrameRef.current = requestAnimationFrame(() => {
            marqueeFrameRef.current = 0;
            syncMarqueeDom(marqueeBoxRef.current);
          });
        }
        return;
      }
      const state = panning.current;
      if (!state || state.pointerId !== event.pointerId) return;
      const scale = state.rootScale;
      const dx = (event.clientX - state.x) / scale;
      const dy = (event.clientY - state.y) / scale;
      if (!state.captured) {
        if (Math.hypot(dx, dy) < 3) return;
        state.captured = true;
        pauseSpotlightAutoPlay();
        setIsPanning(true);
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      const next = {
        x: state.left + dx,
        y: state.top + dy,
      };
      panRef.current = next;
      pendingPanRef.current = next;
      if (panFrameRef.current) return;
      panFrameRef.current = requestAnimationFrame(() => {
        panFrameRef.current = 0;
        const pending = pendingPanRef.current;
        if (!pending) return;
        syncCanvasStageDom(pending, zoomRef.current);
      });
    },
    [pauseSpotlightAutoPlay, syncCanvasStageDom],
  );

  const onCanvasPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      marqueeStartRef.current = null;
      marqueeBoxRef.current = null;
      if (marqueeFrameRef.current) {
        cancelAnimationFrame(marqueeFrameRef.current);
        marqueeFrameRef.current = 0;
      }
      syncMarqueeDom(null);
      if (panning.current) {
        panning.current = null;
        setIsPanning(false);
        if (panFrameRef.current) {
          cancelAnimationFrame(panFrameRef.current);
          panFrameRef.current = 0;
        }
        const committed = pendingPanRef.current ?? panRef.current;
        pendingPanRef.current = null;
        panRef.current = committed;
        syncCanvasStageDom(committed, zoomRef.current);
        setPan((prev) => (prev.x === committed.x && prev.y === committed.y ? prev : committed));
      }
      releaseSafePointerCapture(event.currentTarget, event.pointerId);
    },
    [syncCanvasStageDom],
  );

  const onCanvasPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (marqueeStartRef.current) {
        marqueeStartRef.current = null;
        if (marqueeFrameRef.current) {
          cancelAnimationFrame(marqueeFrameRef.current);
          marqueeFrameRef.current = 0;
        }
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        const box = marqueeBoxRef.current;
        marqueeBoxRef.current = null;
        syncMarqueeDom(null);
        if (box && box.width > 8 && box.height > 8) {
          const z = zoomRef.current;
          const p = panRef.current;
          const stageMinX = (box.x - p.x) / z;
          const stageMinY = (box.y - p.y) / z;
          const stageMaxX = (box.x + box.width - p.x) / z;
          const stageMaxY = (box.y + box.height - p.y) / z;
          const hits: string[] = [];
          for (const card of cards) {
            if (layout.hiddenByCollapse.has(card.id)) continue;
            const pos = layout.positions.get(card.id);
            if (!pos) continue;
            const h = layout.heights.get(String(card.id)) ?? NODE_HEIGHT;
            if (
              pos.x + NODE_WIDTH >= stageMinX &&
              pos.x <= stageMaxX &&
              pos.y + h >= stageMinY &&
              pos.y <= stageMaxY
            ) {
              hits.push(String(card.id));
            }
          }
          if (hits.length === 1) {
            const single = cardById.get(hits[0]);
            if (single) selectCard(single, false);
          } else {
            setSelectedIds(hits);
            if (hits.length > 1) setSelectedId(hits[hits.length - 1]);
          }
        }
        return;
      }
      if (!panning.current) return;
      panning.current = null;
      setIsPanning(false);
      if (panFrameRef.current) {
        cancelAnimationFrame(panFrameRef.current);
        panFrameRef.current = 0;
      }
      const next = pendingPanRef.current ?? panRef.current;
      pendingPanRef.current = null;
      panRef.current = next;
      syncCanvasStageDom(next, zoomRef.current);
      setPan((previous) => (previous.x === next.x && previous.y === next.y ? previous : next));
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [cardById, cards, layout, selectCard, syncCanvasStageDom],
  );

  // Double-clicking blank canvas creates a floating root note right at pointer coordinates!
  const onCanvasDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (busy || !studySet || !canvasRef.current) return;
      const target = event.target as HTMLElement;
      if (
        target.closest('.mn-node') ||
        target.closest('.mn-toolbar') ||
        target.closest('.mn-batch-bar') ||
        target.closest('.mn-node-quickbar') ||
        target.closest('.mn-map-search') ||
        target.closest('.mn-facet-bar') ||
        target.closest('.mn-spotlight-hud') ||
        target.closest('.mn-focus-bar') ||
        target.closest('.mn-minimap') ||
        target.closest('.mn-style-popover') ||
        target.closest('.mn-canvas-empty-hint') ||
        target.closest('.mn-decoration-frame')
      ) {
        return;
      }
      const scale = getRootZoomScale();
      const rect = canvasRef.current.getBoundingClientRect();
      const z = zoomRef.current;
      const p = panRef.current;
      const canvasX = ((event.clientX - rect.left) / scale - p.x) / z - NODE_WIDTH / 2;
      let canvasY = ((event.clientY - rect.top) / scale - p.y) / z - 44;
      // Nudge downward if the target spot overlaps an existing visible node
      for (let attempt = 0; attempt < 12; attempt++) {
        let collides = false;
        for (const c of cards) {
          if (layout.hiddenByCollapse.has(c.id)) continue;
          const pos = layout.positions.get(c.id);
          if (!pos) continue;
          const h = layout.heights.get(String(c.id)) ?? NODE_HEIGHT;
          if (
            canvasX < pos.x + NODE_WIDTH + 16 &&
            canvasX + NODE_WIDTH + 16 > pos.x &&
            canvasY < pos.y + h + 16 &&
            canvasY + NODE_HEIGHT + 16 > pos.y
          ) {
            collides = true;
            canvasY = pos.y + h + 22;
            break;
          }
        }
        if (!collides) break;
      }
      addNote(undefined, { x: canvasX, y: canvasY });
    },
    [addNote, busy, cards, layout, studySet],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || subMode !== 'map') return;
    let idleTimer = 0;
    let lastWheelPinchAt = 0;
    let gestureBaseZoom = zoomRef.current;
    const commit = () => {
      idleTimer = 0;
      wheelFrameRef.current = 0;
      const pending = pendingWheelRef.current;
      if (!pending) return;
      pendingWheelRef.current = null;
      setPan(pending.pan);
      setZoom(pending.zoom);
    };
    const applyCursorZoom = (targetZoom: number, clientX: number, clientY: number) => {
      const rootScale = getRootZoomScale();
      const rect = canvas.getBoundingClientRect();
      const anchorX = (clientX - rect.left) / rootScale;
      const anchorY = (clientY - rect.top) / rootScale;
      const previousZoom = zoomRef.current;
      const nextZoom = clampZoom(targetZoom);
      if (Math.abs(nextZoom - previousZoom) < 0.0005) return;
      const scale = nextZoom / previousZoom;
      const current = panRef.current;
      const nextPan = {
        x: anchorX - (anchorX - current.x) * scale,
        y: anchorY - (anchorY - current.y) * scale,
      };
      panRef.current = nextPan;
      zoomRef.current = nextZoom;
      pendingWheelRef.current = { pan: nextPan, zoom: nextZoom };
      syncCanvasStageDom(nextPan, nextZoom);
      if (idleTimer) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(commit, 120);
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaX && !event.deltaY) return;
      event.preventDefault();
      cancelCameraAnim();
      pauseSpotlightAutoPlay();
      if (event.ctrlKey || event.metaKey) {
        lastWheelPinchAt = performance.now();
        const clampedDelta = Math.max(-70, Math.min(70, event.deltaY));
        const isTrackpadPinch = event.ctrlKey && Math.abs(event.deltaY) < 40;
        const sensitivity = isTrackpadPinch ? 0.0085 : 0.0024;
        applyCursorZoom(
          zoomRef.current * Math.exp(-clampedDelta * sensitivity),
          event.clientX,
          event.clientY,
        );
      } else {
        const rootScale = getRootZoomScale();
        const nextPan = {
          x: panRef.current.x - event.deltaX / rootScale,
          y: panRef.current.y - event.deltaY / rootScale,
        };
        panRef.current = nextPan;
        pendingWheelRef.current = { pan: nextPan, zoom: zoomRef.current };
        syncCanvasStageDom(nextPan, zoomRef.current);
        if (idleTimer) window.clearTimeout(idleTimer);
        idleTimer = window.setTimeout(commit, 120);
      }
    };
    const onGestureStart = (event: Event) => {
      if (performance.now() - lastWheelPinchAt < 250) return;
      event.preventDefault();
      cancelCameraAnim();
      pauseSpotlightAutoPlay();
      gestureBaseZoom = zoomRef.current;
    };
    const onGestureChange = (event: Event) => {
      if (performance.now() - lastWheelPinchAt < 250) return;
      event.preventDefault();
      const g = event as Event & { scale?: number; clientX?: number; clientY?: number };
      if (typeof g.scale !== 'number' || !Number.isFinite(g.scale)) return;
      const rect = canvas.getBoundingClientRect();
      applyCursorZoom(
        gestureBaseZoom * g.scale,
        typeof g.clientX === 'number' ? g.clientX : rect.left + rect.width / 2,
        typeof g.clientY === 'number' ? g.clientY : rect.top + rect.height / 2,
      );
    };
    const onGestureEnd = (event: Event) => {
      if (performance.now() - lastWheelPinchAt < 250) return;
      event.preventDefault();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('gesturestart', onGestureStart as EventListener, { passive: false });
    canvas.addEventListener('gesturechange', onGestureChange as EventListener, { passive: false });
    canvas.addEventListener('gestureend', onGestureEnd as EventListener, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('gesturestart', onGestureStart as EventListener);
      canvas.removeEventListener('gesturechange', onGestureChange as EventListener);
      canvas.removeEventListener('gestureend', onGestureEnd as EventListener);
      if (idleTimer) window.clearTimeout(idleTimer);
      if (wheelFrameRef.current) {
        cancelAnimationFrame(wheelFrameRef.current);
        wheelFrameRef.current = 0;
      }
    };
  }, [cancelCameraAnim, pauseSpotlightAutoPlay, subMode, syncCanvasStageDom]);

  const clearDragVisuals = useCallback(() => {
    dragSource.current = null;
    if (liveDragRafRef.current) {
      cancelAnimationFrame(liveDragRafRef.current);
      liveDragRafRef.current = 0;
    }
    pendingDragOffsetRef.current = null;
    liveDragOffsetRef.current = null;
    clearLiveDropTargetDom();
    hideLiveDragPreviewDom();
    setDraggingCardId(null);
    setDropTarget(null);
    setCanvasDropActive(false);
  }, [clearLiveDropTargetDom, hideLiveDragPreviewDom]);

  // Silky Pointer-Driven Drag-Into-Node Engine (Child / Reorder Before / Reorder After / Alt-Merge / Detach!)
  const pointerDragRef = useRef<{
    originSetId: string;
    card: any;
    cardId: string;
    startClientX: number;
    startClientY: number;
    offsetX: number;
    offsetY: number;
    rootScale: number;
    canvasLeft: number;
    canvasTop: number;
    candidates: Array<{ cardId: string; x: number; y: number; w: number; h: number }>;
    active: boolean;
    altHeld: boolean;
    dropTarget: { cardId: string; zone: DropZoneKind } | null;
  } | null>(null);

  const hitTestDropTarget = useCallback(
    (
      draggedId: string,
      stageX: number,
      stageY: number,
      altHeld: boolean,
    ): { cardId: string; zone: DropZoneKind } | null => {
      for (const c of cards) {
        const cid = String(c.id);
        if (cid === draggedId || layout.hiddenByCollapse.has(cid)) continue;
        if (isDescendantOf(cid, draggedId)) continue;
        const pos = layout.positions.get(cid);
        if (!pos) continue;
        const h = layout.heights.get(cid) ?? NODE_HEIGHT;
        if (
          stageX >= pos.x - 10 &&
          stageX <= pos.x + NODE_WIDTH + 10 &&
          stageY >= pos.y - 8 &&
          stageY <= pos.y + h + 8
        ) {
          if (altHeld) return { cardId: cid, zone: 'merge' };
          const relY = (stageY - pos.y) / Math.max(1, h);
          if (relY < 0.24) return { cardId: cid, zone: 'before' };
          if (relY > 0.76) return { cardId: cid, zone: 'after' };
          return { cardId: cid, zone: 'child' };
        }
      }
      return null;
    },
    [cards, isDescendantOf, layout.heights, layout.hiddenByCollapse, layout.positions],
  );

  nodeInteractionRef.current = {
    busy,
    inlineEditId,
    cards,
    cardById,
    studySet,
    isDescendantOf,
    hitTestDropTarget,
    moveCard,
    mutateStudy,
    addNote,
  };

  const onNodePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, card: any) => {
      const {
        busy: isBusy,
        inlineEditId: curInlineEditId,
        cards: curCards,
        isDescendantOf: checkDescendant,
      } = nodeInteractionRef.current;
      if (event.button !== 0 || curInlineEditId === String(card.id) || isBusy) return;
      if (spaceHeldRef.current) return; // Space+Drag pans canvas instead!
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest('button, input, textarea, select, label')) return;
      if (linkingFromIdRef.current) return;
      const canvasEl = canvasRef.current;
      if (!canvasEl) return;
      event.stopPropagation();
      const startScale = getRootZoomScale();
      const canvasRect = canvasEl.getBoundingClientRect();
      const box = event.currentTarget.getBoundingClientRect();
      const cardId = String(card.id);
      const curLayout = layoutRef.current;
      const candidates: Array<{ cardId: string; x: number; y: number; w: number; h: number }> = [];
      for (const c of curCards) {
        const cid = String(c.id);
        if (cid === cardId || curLayout.hiddenByCollapse.has(cid)) continue;
        if (checkDescendant(cid, cardId)) continue;
        const pos = curLayout.positions.get(cid);
        if (!pos) continue;
        const h = curLayout.heights.get(cid) ?? NODE_HEIGHT;
        candidates.push({ cardId: cid, x: pos.x, y: pos.y, w: NODE_WIDTH, h });
      }
      pointerDragRef.current = {
        originSetId:
          typeof nodeInteractionRef.current.studySet?.id === 'string'
            ? nodeInteractionRef.current.studySet.id
            : setIdRef.current,
        card,
        cardId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        offsetX: (event.clientX - box.left) / startScale,
        offsetY: (event.clientY - box.top) / startScale,
        rootScale: startScale,
        canvasLeft: canvasRect.left,
        canvasTop: canvasRect.top,
        candidates,
        active: false,
        altHeld: event.altKey,
        dropTarget: null,
      };

      const onWinMove = (moveEv: PointerEvent) => {
        const st = pointerDragRef.current;
        if (!st || !canvasRef.current) return;
        const scale = st.rootScale;
        const dist =
          Math.hypot(
            moveEv.clientX - st.startClientX,
            moveEv.clientY - st.startClientY,
          ) / scale;
        const z = zoomRef.current;
        const p = panRef.current;
        const dx = (moveEv.clientX - st.startClientX) / (scale * z);
        const dy = (moveEv.clientY - st.startClientY) / (scale * z);
        if (!st.active) {
          if (dist < 6) return;
          st.active = true;
          liveDragOffsetRef.current = { cardId: st.cardId, dx, dy };
          const initPos = layoutRef.current.positions.get(st.cardId);
          const initEl = nodeElsRef.current.get(st.cardId);
          if (initPos && initEl) {
            initEl.style.transform = `translate3d(${Math.round(initPos.x + dx)}px, ${Math.round(initPos.y + dy)}px, 0)`;
          }
          setDraggingCardId(st.cardId);
          window.getSelection()?.removeAllRanges();
        } else {
          liveDragOffsetRef.current = { cardId: st.cardId, dx, dy };
        }
        st.altHeld = moveEv.altKey;
        const stageX = ((moveEv.clientX - st.canvasLeft) / scale - p.x) / z;
        const stageY = ((moveEv.clientY - st.canvasTop) / scale - p.y) / z;
        let hit: { cardId: string; zone: DropZoneKind } | null = null;
        for (let i = 0; i < st.candidates.length; i += 1) {
          const cand = st.candidates[i];
          if (
            stageX >= cand.x - 10 &&
            stageX <= cand.x + cand.w + 10 &&
            stageY >= cand.y - 8 &&
            stageY <= cand.y + cand.h + 8
          ) {
            if (st.altHeld) {
              hit = { cardId: cand.cardId, zone: 'merge' };
            } else {
              const relY = (stageY - cand.y) / Math.max(1, cand.h);
              hit = {
                cardId: cand.cardId,
                zone: relY < 0.24 ? 'before' : relY > 0.76 ? 'after' : 'child',
              };
            }
            break;
          }
        }
        st.dropTarget = hit;
        applyDropTargetDom(hit, true);
        pendingDragOffsetRef.current = {
          cardId: st.cardId,
          dx,
          dy,
          hit,
        };
        if (!liveDragRafRef.current) {
          liveDragRafRef.current = requestAnimationFrame(() => {
            liveDragRafRef.current = 0;
            const cur = pendingDragOffsetRef.current;
            if (!cur) return;
            const curLayout = layoutRef.current;
            const basePos = curLayout.positions.get(cur.cardId);
            if (!basePos) return;
            const draggedEl = nodeElsRef.current.get(cur.cardId);
            if (draggedEl) {
              draggedEl.style.transform = `translate3d(${Math.round(basePos.x + cur.dx)}px, ${Math.round(basePos.y + cur.dy)}px, 0)`;
            }
            const pathEl = dragPreviewPathRef.current;
            const haloEl = dragMergeHaloRef.current;
            if (cur.hit && pathEl) {
              const targetPos = curLayout.positions.get(cur.hit.cardId);
              if (targetPos) {
                const dragH = curLayout.heights.get(cur.cardId) ?? NODE_HEIGHT;
                const tgtH = curLayout.heights.get(cur.hit.cardId) ?? NODE_HEIGHT;
                const sx = targetPos.x + NODE_WIDTH / 2;
                const sy = targetPos.y + tgtH / 2;
                const tx = basePos.x + cur.dx + NODE_WIDTH / 2;
                const ty = basePos.y + cur.dy + dragH / 2;
                const mx = (sx + tx) / 2;
                pathEl.setAttribute('d', `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`);
                pathEl.setAttribute(
                  'class',
                  cur.hit.zone === 'merge' ? 'mn-edge mn-edge-drag-preview is-merge' : 'mn-edge mn-edge-drag-preview',
                );
                pathEl.style.display = '';
                if (haloEl) {
                  if (cur.hit.zone === 'merge') {
                    haloEl.setAttribute('cx', String(sx));
                    haloEl.setAttribute('cy', String(sy));
                    haloEl.setAttribute('r', String(Math.max(26, Math.min(44, tgtH * 0.56))));
                    haloEl.style.display = '';
                  } else {
                    haloEl.style.display = 'none';
                  }
                }
              } else {
                hideLiveDragPreviewDom();
              }
            } else {
              hideLiveDragPreviewDom();
            }
          });
        }
      };

      const finishPointerDrag = (upEv: PointerEvent | null) => {
        window.removeEventListener('pointermove', onWinMove);
        window.removeEventListener('pointerup', onWinUp);
        window.removeEventListener('pointercancel', onWinCancel);
        window.removeEventListener('blur', onWinCancel);
        document.removeEventListener('visibilitychange', onDocVis);
        cleanupPointerDragRef.current = null;
        if (liveDragRafRef.current) {
          cancelAnimationFrame(liveDragRafRef.current);
          liveDragRafRef.current = 0;
        }
        pendingDragOffsetRef.current = null;
        liveDragOffsetRef.current = null;
        hideLiveDragPreviewDom();
        clearLiveDropTargetDom();
        const st = pointerDragRef.current;
        pointerDragRef.current = null;
        if (st) {
          const basePos = layoutRef.current.positions.get(st.cardId);
          const draggedEl = nodeElsRef.current.get(st.cardId);
          if (basePos && draggedEl && (!upEv || st.dropTarget || st.originSetId !== setIdRef.current)) {
            draggedEl.style.transform = `translate3d(${Math.round(basePos.x)}px, ${Math.round(basePos.y)}px, 0)`;
          }
        }
        setDraggingCardId(null);
        setDropTarget(null);
        setCanvasDropActive(false);
        if (!st || !st.active || !upEv || !canvasRef.current || st.originSetId !== setIdRef.current) return;

        // Prevent trailing synthetic click from triggering selection or inspector after drag!
        justDraggedRef.current = true;
        if (justDraggedTimerRef.current) window.clearTimeout(justDraggedTimerRef.current);
        justDraggedTimerRef.current = window.setTimeout(() => {
          justDraggedTimerRef.current = 0;
          justDraggedRef.current = false;
        }, 160);

        const {
          cards: liveCards,
          cardById: liveCardById,
          moveCard: runMoveCard,
          mutateStudy: runMutate,
        } = nodeInteractionRef.current;
        const hit = st.dropTarget;
        if (hit) {
          const targetCard = liveCardById.get(hit.cardId);
          if (!targetCard) return;
          if (hit.zone === 'merge') {
            void runMutate(lt('Merge cards', '合并卡片'), 'study.cards.merge', {
              cardIds: [hit.cardId, st.cardId],
              title: sliceUtf16Safe(
                String(targetCard.title || st.card.title || lt('Merged', '合并卡片')),
                120,
              ),
            }).then((res) => {
              if (res) {
                setDraggedPositions({});
                if (liveCards.length <= 8) pendingFitAfterLayoutRef.current = true;
              }
            });
          } else if (hit.zone === 'child') {
            runMoveCard(st.cardId, hit.cardId);
          } else {
            // Reorder as sibling before / after targetCard
            const nextParentId = targetCard.parentId ? String(targetCard.parentId) : null;
            const siblingsWithoutSelf = liveCards.filter(
              (c) =>
                (c.parentId ? String(c.parentId) : null) === nextParentId &&
                String(c.id) !== st.cardId,
            );
            const targetIdx = siblingsWithoutSelf.findIndex((c) => String(c.id) === hit.cardId);
            const insertIdx =
              targetIdx < 0
                ? siblingsWithoutSelf.length
                : hit.zone === 'before'
                  ? targetIdx
                  : targetIdx + 1;
            runMoveCard(st.cardId, nextParentId, insertIdx);
          }
          return;
        }

        // Drop on empty canvas -> reposition root or detach child into free root!
        const scale = st.rootScale;
        const z = zoomRef.current;
        const p = panRef.current;
        const nextX = Math.round(((upEv.clientX - st.canvasLeft) / scale - st.offsetX - p.x) / z);
        const nextY = Math.round(((upEv.clientY - st.canvasTop) / scale - st.offsetY - p.y) / z);
        const draggedEl = nodeElsRef.current.get(st.cardId);
        if (draggedEl) {
          draggedEl.style.transform = `translate3d(${nextX}px, ${nextY}px, 0)`;
        }
        if (!st.card.parentId) {
          setDraggedPositions((prev) => ({ ...prev, [st.cardId]: { x: nextX, y: nextY } }));
          void runMutate(lt('Position root card', '保存节点画布坐标'), 'study.card.position', {
            cardId: st.cardId,
            x: nextX,
            y: nextY,
          });
        } else {
          setPendingDetachedRoots((prev) => ({ ...prev, [st.cardId]: { x: nextX, y: nextY } }));
          void runMutate(lt('Detach to canvas', '拆分为画布独立根节点'), 'study.card.move', {
            cardId: st.cardId,
            parentId: null,
            x: nextX,
            y: nextY,
          })
            .then((res) => {
              if (res) {
                setDraggedPositions({});
              } else {
                setPendingDetachedRoots((prev) => {
                  if (!Object.prototype.hasOwnProperty.call(prev, st.cardId)) return prev;
                  const next = { ...prev };
                  delete next[st.cardId];
                  return next;
                });
              }
            })
            .catch(() => {
              setPendingDetachedRoots((prev) => {
                if (!Object.prototype.hasOwnProperty.call(prev, st.cardId)) return prev;
                const next = { ...prev };
                delete next[st.cardId];
                return next;
              });
            });
        }
      };

      const onWinUp = (upEv: PointerEvent) => finishPointerDrag(upEv);
      const onWinCancel = () => finishPointerDrag(null);
      const onDocVis = () => {
        if (document.hidden || document.documentElement.dataset.windowHidden === 'true') {
          finishPointerDrag(null);
        }
      };
      cleanupPointerDragRef.current?.();
      cleanupPointerDragRef.current = onWinCancel;
      window.addEventListener('pointermove', onWinMove);
      window.addEventListener('pointerup', onWinUp);
      window.addEventListener('pointercancel', onWinCancel);
      window.addEventListener('blur', onWinCancel);
      document.addEventListener('visibilitychange', onDocVis);
    },
    [applyDropTargetDom, clearLiveDropTargetDom, hideLiveDragPreviewDom],
  );

  // Preserve live dragged transform & DOM drop highlight across any external React re-render mid-drag
  useLayoutEffect(() => {
    const activeDrag = pointerDragRef.current;
    const liveOffset = liveDragOffsetRef.current;
    if (!activeDrag?.active || !liveOffset || activeDrag.cardId !== liveOffset.cardId) return;
    const basePos = layoutRef.current.positions.get(liveOffset.cardId);
    const draggedEl = nodeElsRef.current.get(liveOffset.cardId);
    if (basePos && draggedEl) {
      draggedEl.style.transform = `translate3d(${Math.round(basePos.x + liveOffset.dx)}px, ${Math.round(basePos.y + liveOffset.dy)}px, 0)`;
    }
    applyDropTargetDom(dropTargetIdRef.current, true);
  });

  const onNodeDragStart = useCallback((event: ReactDragEvent<HTMLDivElement>, card: any) => {
    const scale = getRootZoomScale();
    const nodeBox = event.currentTarget.getBoundingClientRect();
    dragSource.current = {
      id: card.id,
      offsetX: (event.clientX - nodeBox.left) / scale,
      offsetY: (event.clientY - nodeBox.top) / scale,
    };
    setDraggingCardId(String(card.id));
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', card.id);
  }, []);

  const onNodeDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>, target: any) => {
    const srcId = dragSource.current?.id;
    const actions = nodeActionsRef.current;
    if (!srcId || srcId === target.id || actions?.isDescendantOf(target.id, srcId)) {
      event.dataTransfer.dropEffect = 'none';
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    setCanvasDropActive(false);
    setDropTarget({ cardId: String(target.id), zone: event.altKey ? 'merge' : 'child' });
  }, []);

  const onNodeDragLeave = useCallback((cardId: string) => {
    setDropTarget((cur) => (cur?.cardId === cardId ? null : cur));
  }, []);

  const onNodeDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, target: any) => {
      event.preventDefault();
      event.stopPropagation();
      const sourceId = dragSource.current?.id ?? event.dataTransfer.getData('text/plain');
      clearDragVisuals();
      if (!sourceId || sourceId === target.id) return;
      const actions = nodeActionsRef.current;
      if (!actions || actions.isDescendantOf(target.id, sourceId)) return;
      actions.moveCard(sourceId, target.id);
    },
    [clearDragVisuals],
  );

  // Dropping a root card onto empty canvas persists its free position via study.card.position!
  const onCanvasDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (!dragSource.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTarget(null);
    setCanvasDropActive(true);
  }, []);

  const onCanvasDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (event.currentTarget === event.target) {
      setCanvasDropActive(false);
    }
  }, []);

  const onCanvasDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      const drag = dragSource.current;
      clearDragVisuals();
      if (!drag || !canvasRef.current) return;
      const card = cardById.get(drag.id);
      if (!card) return;
      event.preventDefault();
      const scale = getRootZoomScale();
      const canvasRect = canvasRef.current.getBoundingClientRect();
      const z = zoomRef.current;
      const p = panRef.current;
      const nextX = Math.round(((event.clientX - canvasRect.left) / scale - drag.offsetX - p.x) / z);
      const nextY = Math.round(((event.clientY - canvasRect.top) / scale - drag.offsetY - p.y) / z);
      const reqSetId = setIdRef.current;
      if (!reqSetId) return;
      if (!card.parentId) {
        const prevPos = draggedPositions[card.id];
        setDraggedPositions((prev) => ({ ...prev, [card.id]: { x: nextX, y: nextY } }));
        void mutateStudy(
          lt('Position root card', '保存节点画布坐标'),
          'study.card.position',
          {
            cardId: card.id,
            x: nextX,
            y: nextY,
          },
          reqSetId,
        ).then((res) => {
          if (!res && setIdRef.current === reqSetId) {
            setDraggedPositions((prev) => {
              const copy = { ...prev };
              if (prevPos) copy[card.id] = prevPos;
              else delete copy[card.id];
              return copy;
            });
          }
        });
      } else {
        void mutateStudy(
          lt('Detach to canvas', '拆分为画布独立根节点'),
          'study.card.move',
          {
            cardId: card.id,
            parentId: null,
            x: nextX,
            y: nextY,
          },
          reqSetId,
        );
      }
    },
    [cardById, clearDragVisuals, draggedPositions, mutateStudy],
  );

  const onNodeToggleCollapse = useCallback((card: any) => {
    nodeActionsRef.current?.toggleCollapse(card);
  }, []);

  const onNodeJumpToSource = useCallback((card: any, preferredDomain?: JumpSourceDomain) => {
    onJumpToSourceRef.current?.(card, preferredDomain);
  }, []);

  const onStartInlineEdit = useCallback((card: any) => {
    inlineEditSetIdRef.current =
      typeof nodeInteractionRef.current.studySet?.id === 'string'
        ? nodeInteractionRef.current.studySet.id
        : setIdRef.current;
    setInlineEditId(String(card.id));
  }, []);

  const onCancelInlineEdit = useCallback(() => {
    inlineEditSetIdRef.current = '';
    setInlineEditId(null);
  }, []);

  const resetAutoLayout = useCallback(() => {
    const reqSetId = setIdRef.current;
    setDraggedPositions({});
    const positionedRoots = cards.filter(
      (c) => !c.parentId && c.position && Number.isFinite(c.position.x),
    );
    if (positionedRoots.length > 0 && reqSetId) {
      void runQueued(
        lt('Auto Layout', '自动整理布局'),
        async (queuedSetId) => {
          let last: any = null;
          for (const root of positionedRoots) {
            if (setIdRef.current !== queuedSetId) return null;
            last = await callStudy('study.card.position', {
              setId: queuedSetId,
              expectedRevision: getExpectedRevision(queuedSetId),
              cardId: root.id,
              reset: true,
            });
            if (last) {
              recordStudySetRevision(last, queuedSetId);
            }
          }
          if (last && applyStudyResponse(last, queuedSetId)) return last;
          return null;
        },
        reqSetId,
      ).then((applied) => {
        if (applied && setIdRef.current === reqSetId) {
          animateCameraTo({ x: 40, y: 40 }, zoomRef.current);
        }
      });
      return;
    }
    animateCameraTo({ x: 40, y: 40 }, zoomRef.current);
  }, [animateCameraTo, applyStudyResponse, callStudy, cards, getExpectedRevision, recordStudySetRevision, runQueued]);

  const visibleCards = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return cards.filter((card) => {
      if (colorFilter && card.color !== colorFilter) return false;
      if (docFilter && card?.source?.documentId !== docFilter) return false;
      if (!needle) return true;
      const haystack = [card.title, card.text, card.editedText, card.note, ...cardTags(card)];
      return haystack.some(
        (value) => typeof value === 'string' && value.toLowerCase().includes(needle),
      );
    });
  }, [cards, query, colorFilter, docFilter]);

  // Review session initialization: snapshot deck IDs on entry / set change / PracticeAll toggle so grading never shifts reviewIndex!
  const [reviewRestartNonce, setReviewRestartNonce] = useState(0);

  useEffect(() => {
    if (subMode !== 'review' || !setId) {
      setQueue(null);
      setSessionDeckIds(null);
      setQueueLoading(false);
      return;
    }
    let cancelled = false;
    setReviewIndex(0);
    setRevealed(false);
    setPeekedClozeGroups([]);
    setPeekedMaskIndices([]);
    setCanUndoGrade(false);
    setLastGradeWasAgain(false);
    setSessionExtraIds([]);

    if (practiceAll) {
      const allIds = cards
        .filter((card) => card.review?.enabled !== false)
        .map((c) => String(c.id));
      setSessionDeckIds(allIds);
      setQueueLoading(false);
      callStudy('study.review.stats', { setId })
        .then((st) => {
          if (!cancelled && st) setReviewStats(st);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }

    setQueueLoading(true);
    Promise.all([
      callStudy('study.review.queue', { setId }),
      callStudy('study.review.stats', { setId }).catch(() => null),
    ])
      .then(([q, st]) => {
        if (cancelled) return;
        setQueue(q);
        setReviewStats(st);
        const dueIds: string[] = Array.isArray(q?.cardIds) ? q.cardIds.map(String) : [];
        setSessionDeckIds(dueIds);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setSessionDeckIds([]);
      })
      .finally(() => {
        if (!cancelled) setQueueLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Intentionally omit `cards` / `revision` so grading a card does NOT rebuild sessionDeckIds mid-session!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subMode, setId, practiceAll, reviewRestartNonce, callStudy]);

  // Keep reviewStats fresh after grading without touching sessionDeckIds
  useEffect(() => {
    if (subMode !== 'review' || !setId) return;
    let cancelled = false;
    callStudy('study.review.stats', { setId })
      .then((st) => {
        if (!cancelled && st) setReviewStats(st);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [subMode, setId, revision, callStudy]);

  const baseReviewCards = useMemo<any[]>(() => {
    if (!studySet || !sessionDeckIds) return [];
    return sessionDeckIds.map((id) => cardById.get(id)).filter(Boolean);
  }, [studySet, sessionDeckIds, cardById]);

  const reviewCards = useMemo<any[]>(() => {
    if (sessionExtraIds.length === 0) return baseReviewCards;
    const repeated = sessionExtraIds.map((id) => cardById.get(id)).filter(Boolean);
    return baseReviewCards.concat(repeated);
  }, [baseReviewCards, sessionExtraIds, cardById]);

  const reviewCard = reviewCards[reviewIndex] ?? null;
  const reviewCardId = reviewCard?.id ?? '';

  useEffect(() => {
    setPeekedClozeGroups([]);
    setPeekedMaskIndices([]);
    if (reviewScrollerRef.current) {
      reviewScrollerRef.current.scrollTop = 0;
    }
  }, [reviewCardId, reviewIndex]);

  useEffect(() => {
    if (!setId || !reviewCardId) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    callStudy('study.review.preview', { setId, cardId: reviewCardId })
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch(() => {
        if (!cancelled) setPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [setId, reviewCardId, callStudy]);

  const gradeCard = (rating: Rating) => {
    if (!studySet || !reviewCard) return;
    const cardId = String(reviewCard.id);
    void mutateStudy(lt('Grade card', '评分卡片'), 'study.review.grade', {
      cardId,
      rating,
    }).then((res) => {
      if (!res) return;
      if (rating === 'again') {
        setSessionExtraIds((ids) => ids.concat(cardId));
        setLastGradeWasAgain(true);
        setReviewStreak(0);
      } else {
        setLastGradeWasAgain(false);
        setReviewStreak((s) => s + 1);
      }
      setCanUndoGrade(true);
      setRevealed(false);
      setReviewIndex((index) => index + 1);
    });
  };
  gradeCardRef.current = gradeCard;

  const undoLastGrade = () => {
    if (!canUndoGrade || reviewIndex <= 0) return;
    void mutateStudy(lt('Undo rating', '撤销上次评分'), 'study.undo', {}).then((res) => {
      if (!res) return;
      if (lastGradeWasAgain) {
        setSessionExtraIds((ids) => ids.slice(0, -1));
        setLastGradeWasAgain(false);
      }
      setCanUndoGrade(false);
      setRevealed(true);
      setReviewIndex((idx) => Math.max(0, idx - 1));
    });
  };

  useEffect(() => {
    if (!active || subMode !== 'review') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!active || !isLibrarySurfaceActive(reviewScrollerRef.current, active)) return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return;
      if (showEditSet || showNewSet || hasVisibleOverlay('[aria-modal="true"]')) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      // Let focused Cloze/Mask buttons handle Space/Enter natively without triggering whole-card reveal!
      if (target && target.closest('.mn-cloze-blank, .mn-flash-mask')) {
        return;
      }
      if (!reviewCardId) return;
      if (!revealed) {
        if (target?.closest('button, a, [role="button"], [role="tab"], [role="radio"], [role="menuitem"]')) {
          return;
        }
        if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') {
          event.preventDefault();
          setRevealed(true);
        }
        return;
      }
      if (busy) return;
      const rating: Rating | undefined =
        event.key === '1'
          ? 'again'
          : event.key === '2'
            ? 'hard'
            : event.key === '3'
              ? 'good'
              : event.key === '4'
                ? 'easy'
                : undefined;
      if (rating) {
        event.preventDefault();
        gradeCardRef.current(rating);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, subMode, revealed, busy, reviewCardId, showEditSet, showNewSet]);

  const formatDue = (iso?: string): string => {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  };

  const dueCount = Math.max(0, Number(studySet?.review?.due ?? 0) || 0);
  const studyDocs: any[] = Array.isArray(studySet?.documents) ? studySet.documents : [];

  const renderSubModes = () => (
    <div className="mn-submodes" role="tablist" aria-label={lt('Study views', '学习集子视图')}>
      <button
        type="button"
        role="tab"
        aria-selected={subMode === 'map'}
        className={`mn-mode${subMode === 'map' ? ' is-active' : ''}`}
        onClick={() => changeSubMode('map')}
      >
        <Icon name="graph" />
        <span>{lt('Mind Map', '脑图')}</span>
      </button>
      <button
        type="button"
        role="tab"
        data-submode-outline="true"
        aria-selected={subMode === 'outline'}
        className={`mn-mode${subMode === 'outline' ? ' is-active' : ''}`}
        onClick={() => changeSubMode('outline')}
      >
        <ListTree size={14} />
        <span>{lt('Outline', '大纲')}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={subMode === 'list'}
        className={`mn-mode${subMode === 'list' ? ' is-active' : ''}`}
        onClick={() => changeSubMode('list')}
      >
        <Icon name="list-unordered" />
        <span>{lt('Cards', '卡片列表')}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={subMode === 'review'}
        className={`mn-mode${subMode === 'review' ? ' is-active' : ''}`}
        onClick={() => changeSubMode('review')}
      >
        <Icon name="checklist" />
        <span>{lt('Review', '闪卡复习')}</span>
        {dueCount > 0 && <span className="mn-due-badge">{dueCount}</span>}
      </button>
    </div>
  );



  // Build XMind Pitch Presentation Slides (Cover + DFS Topic Slides with clickable children!)
  const pitchSlides = useMemo(() => {
    type PitchSlide = {
      id: string;
      kind: 'cover' | 'topic';
      card?: any;
      title: string;
      subtitle?: string;
      breadcrumb: string[];
      accent: string;
      children: any[];
    };
    if (!studySet) return [] as PitchSlide[];
    const childrenMap = new Map<string, any[]>();
    const roots: any[] = [];
    for (const c of cards) {
      if (c.parentId && cardById.has(c.parentId)) {
        const arr = childrenMap.get(String(c.parentId)) || [];
        arr.push(c);
        childrenMap.set(String(c.parentId), arr);
      } else {
        roots.push(c);
      }
    }
    const slides: PitchSlide[] = [];
    const startNodes = pitchRootId && cardById.has(pitchRootId) ? [cardById.get(pitchRootId)] : roots;

    if (!pitchRootId) {
      slides.push({
        id: '__cover__',
        kind: 'cover',
        title: String(studySet.title || lt('Mind Map Presentation', '思维导图演示')),
        subtitle:
          typeof studySet.description === 'string' && studySet.description.trim()
            ? studySet.description.trim()
            : lt(`${cards.length} knowledge cards · ${roots.length} core branches`, `${cards.length} 张知识卡片 · ${roots.length} 个核心主题`),
        breadcrumb: [lt('Pitch Deck', '演示封面')],
        accent: themePalette[0] || '#3b82f6',
        children: roots,
      });
    }

    const visited = new Set<string>();
    const walk = (node: any, trail: string[]) => {
      const nid = String(node.id);
      if (visited.has(nid)) return;
      visited.add(nid);
      const kids = childrenMap.get(nid) || [];
      const title = String(node.title || lt('Untitled', '未命名'));
      const hasBody = Boolean(cardExcerpt(node, 400) || node.note || node.image);
      if (kids.length > 0 || trail.length === 0 || hasBody) {
        slides.push({
          id: nid,
          kind: 'topic',
          card: node,
          title,
          breadcrumb: trail,
          accent: colorHex(node.color),
          children: kids,
        });
      }
      for (const child of kids) {
        walk(child, [...trail, title]);
      }
    };
    for (const r of startNodes) {
      if (r) walk(r, []);
    }
    return slides;
  }, [studySet, cards, cardById, pitchRootId, colorHex, themePalette]);

  const startPitchMode = useCallback(
    (rootId: string | null = null) => {
      setContextMenu(null);
      setStylePopoverOpen(false);
      setInspectorOpen(false);
      setSpotlightOpen(false);
      setSpotlightAutoPlay(false);
      setPitchRootId(rootId);
      setPitchIndex(0);
      setPitchOpen(true);
    },
    [],
  );

  // Canvas Spotlight Tour steps, active branch spotlighting, camera flight & PDF evidence auto-follow
  const spotlightSteps = useMemo(
    () => (studySet ? buildSpotlightTourSteps(cards, layout, spotlightRootId ?? focusRootId) : []),
    [studySet, cards, layout, spotlightRootId, focusRootId],
  );

  const safeSpotlightIndex =
    spotlightSteps.length > 0 ? Math.min(spotlightIndex, spotlightSteps.length - 1) : 0;
  const currentSpotlightCard = spotlightOpen ? (spotlightSteps[safeSpotlightIndex] ?? null) : null;

  const spotlightActive = useMemo(
    () =>
      spotlightOpen && currentSpotlightCard
        ? computeSpotlightActiveSet(String(currentSpotlightCard.id), cards, cardById)
        : null,
    [spotlightOpen, currentSpotlightCard, cards, cardById],
  );

  const startSpotlightTour = useCallback(
    (rootId: string | null = null) => {
      spotlightAppliedStepKeyRef.current = null;
      spotlightAutoPlayRef.current = false;
      setContextMenu(null);
      setStylePopoverOpen(false);
      setPitchOpen(false);
      setInspectorOpen(false);
      setSelectedIds([]);
      setSpotlightRootId(rootId);
      const initialSteps = buildSpotlightTourSteps(cards, layout, rootId ?? focusRootId);
      const currentIdx = selectedId
        ? initialSteps.findIndex((c) => String(c.id) === String(selectedId))
        : -1;
      setSpotlightIndex(currentIdx >= 0 ? currentIdx : 0);
      setSpotlightAutoPlay(false);
      setSpotlightOpen(true);
    },
    [cards, focusRootId, layout, selectedId],
  );

  const stopSpotlightTour = useCallback(() => {
    cancelCameraAnim();
    spotlightAppliedStepKeyRef.current = null;
    spotlightAutoPlayRef.current = false;
    setSpotlightOpen(false);
    setSpotlightAutoPlay(false);
    setSpotlightRootId(null);
  }, [cancelCameraAnim]);

  // Adaptive guard: auto-exit Spotlight Tour on empty steps or deleted root, clamp index, and pause auto-play when inactive
  useEffect(() => {
    if (!spotlightOpen) return;
    const reconciled = reconcileSpotlightTourState({
      spotlightOpen,
      spotlightAutoPlay,
      spotlightIndex,
      spotlightRootId,
      stepsCount: spotlightSteps.length,
      hasRootCard: spotlightRootId ? cardById.has(spotlightRootId) : true,
      active: Boolean(active && subMode === 'map'),
    });
    if (reconciled.shouldStop) {
      stopSpotlightTour();
      return;
    }
    if (reconciled.nextIndex !== spotlightIndex) {
      setSpotlightIndex(reconciled.nextIndex);
    }
    if (reconciled.nextAutoPlay !== spotlightAutoPlay) {
      setSpotlightAutoPlay(reconciled.nextAutoPlay);
    }
  }, [
    active,
    cardById,
    spotlightAutoPlay,
    spotlightIndex,
    spotlightOpen,
    spotlightRootId,
    spotlightSteps.length,
    stopSpotlightTour,
    subMode,
  ]);

  useEffect(() => {
    if (!pitchOpen) return;
    if (cards.length === 0 || pitchSlides.length === 0 || (pitchRootId !== null && !cardById.has(pitchRootId))) {
      setPitchOpen(false);
      setPitchRootId(null);
      return;
    }
    if (pitchIndex >= pitchSlides.length) {
      setPitchIndex(pitchSlides.length - 1);
    }
  }, [cardById, cards.length, pitchIndex, pitchOpen, pitchRootId, pitchSlides.length]);

  useEffect(() => {
    if (!spotlightOpen || !currentSpotlightCard) {
      if (!spotlightOpen) {
        spotlightAppliedStepKeyRef.current = null;
      }
      return;
    }
    const cid = String(currentSpotlightCard.id);
    const stepKey = setId + ':' + cid + ':' + safeSpotlightIndex;
    if (spotlightAppliedStepKeyRef.current === stepKey) return;
    spotlightAppliedStepKeyRef.current = stepKey;
    setSelectedId(cid);
    onSelectCardRef.current?.(currentSpotlightCard);

    const canvas = canvasRef.current;
    if (canvas) {
      const vw = canvas.clientWidth || canvasSize.width;
      const vh = canvas.clientHeight || canvasSize.height;
      const cam = computeSpotlightCamera({
        focusCardId: cid,
        cards,
        layout,
        viewportWidth: vw,
        viewportHeight: vh,
      });
      if (cam) {
        animateCameraTo(cam.pan, cam.zoom, 480);
      }
    }

    if (
      spotlightSyncSource &&
      (currentSpotlightCard?.source?.documentId ||
        currentSpotlightCard?.trace?.documentId ||
        cardPage(currentSpotlightCard) !== null ||
        typeof (currentSpotlightCard?.source?.locator?.section ?? currentSpotlightCard?.trace?.section) === 'number')
    ) {
      onJumpToSourceRef.current?.(currentSpotlightCard, 'document');
    }
  }, [
    setId,
    spotlightOpen,
    safeSpotlightIndex,
    currentSpotlightCard,
    spotlightSyncSource,
    cards,
    layout,
    canvasSize.width,
    canvasSize.height,
    animateCameraTo,
  ]);

  useEffect(() => {
    if (spotlightAutoPlay && (inlineEditId !== null || editingFrameId !== null || inspectorOpen)) {
      spotlightAutoPlayRef.current = false;
      setSpotlightAutoPlay(false);
    }
  }, [spotlightAutoPlay, inlineEditId, editingFrameId, inspectorOpen]);

  useEffect(() => {
    if (!active || subMode !== 'map' || !spotlightOpen || !spotlightAutoPlay || spotlightSteps.length <= 1) return;
    const timer = window.setInterval(() => {
      if (
        typeof document !== 'undefined' &&
        (document.hidden || document.documentElement.dataset.windowHidden === 'true')
      ) {
        return;
      }
      if (!isLibrarySurfaceActive(canvasRef.current, active)) return;
      setSpotlightIndex((idx) => (idx + 1) % spotlightSteps.length);
    }, 3600);
    return () => window.clearInterval(timer);
  }, [active, subMode, spotlightOpen, spotlightAutoPlay, spotlightSteps.length]);

  useEffect(() => {
    if (!spotlightOpen || !active || subMode !== 'map') return;
    const onSpotlightKey = (event: KeyboardEvent) => {
      if (!active || !isLibrarySurfaceActive(canvasRef.current, active) || subMode !== 'map' || event.isComposing || event.keyCode === 229) return;
      if (event.defaultPrevented || isExternalModalOrEditorTarget(event, { allowPitchOverlay: false })) {
        return;
      }
      const target = (event.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
      const isInteractiveControl = Boolean(
        target?.closest('button, a, [role="button"], [role="menuitem"], [role="tab"], input, label, summary'),
      );
      if ((event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') && isInteractiveControl) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        stopSpotlightTour();
      } else if (
        event.key === 'ArrowRight' ||
        event.key === ' ' ||
        event.key === 'Spacebar' ||
        event.key === 'PageDown'
      ) {
        event.preventDefault();
        event.stopPropagation();
        setSpotlightIndex((idx) =>
          spotlightSteps.length > 0 ? Math.min(spotlightSteps.length - 1, idx + 1) : 0,
        );
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault();
        event.stopPropagation();
        setSpotlightIndex((idx) => Math.max(0, idx - 1));
      } else if (
        (event.key === 'p' || event.key === 'P') &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        setSpotlightAutoPlay((v) => !v);
      }
    };
    window.addEventListener('keydown', onSpotlightKey, true);
    return () => window.removeEventListener('keydown', onSpotlightKey, true);
  }, [active, isExternalModalOrEditorTarget, spotlightOpen, spotlightSteps.length, stopSpotlightTour, subMode]);

  useEffect(() => {
    if (!pitchOpen || !active || subMode !== 'map') return;
    const onPitchKey = (event: KeyboardEvent) => {
      if (!active || !isLibrarySurfaceActive(canvasRef.current, active) || subMode !== 'map' || event.isComposing || event.keyCode === 229) return;
      if (event.defaultPrevented || isExternalModalOrEditorTarget(event, { allowPitchOverlay: true })) {
        return;
      }
      const target = (event.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
      const isInteractiveControl = Boolean(
        target?.closest('button, a, [role="button"], [role="menuitem"], [role="tab"], input, label, summary'),
      );
      if ((event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') && isInteractiveControl) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setPitchOpen(false);
      } else if (event.key === 'ArrowRight' || event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter' || event.key === 'PageDown') {
        event.preventDefault();
        setPitchIndex((idx) => Math.min(Math.max(0, pitchSlides.length - 1), idx + 1));
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault();
        setPitchIndex((idx) => Math.max(0, idx - 1));
      } else if (event.key === 'Home') {
        event.preventDefault();
        setPitchIndex(0);
      }
    };
    window.addEventListener('keydown', onPitchKey, true);
    return () => window.removeEventListener('keydown', onPitchKey, true);
  }, [active, isExternalModalOrEditorTarget, pitchOpen, pitchSlides.length, subMode]);

  // Dismiss Right-Click Context Menu on outside left-click or Esc
  useEffect(() => {
    if (!contextMenu) return;
    const close = (e: PointerEvent) => {
      if (e.button === 2) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-mn-context-menu="true"]')) return;
      setContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(contextMenuRef.current, active)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setContextMenu(null);
      }
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!contextMenu) return;
    const el = contextMenuRef.current;
    if (!el) return;
    const scale = getRootZoomScale();
    const vw = window.innerWidth / scale;
    const vh = window.innerHeight / scale;
    const rect = el.getBoundingClientRect();
    const menuW = rect.width / scale;
    const menuH = rect.height / scale;
    const clampedX = Math.max(10, Math.min(contextMenu.x, Math.max(10, vw - menuW - 10)));
    const clampedY = Math.max(10, Math.min(contextMenu.y, Math.max(10, vh - menuH - 10)));
    el.style.left = `${clampedX}px`;
    el.style.top = `${clampedY}px`;
    el.style.maxHeight = `${Math.max(160, Math.floor(vh - clampedY - 10))}px`;
  }, [contextMenu]);

  const handleNodeContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>, card: any) => {
      selectCard(card, false);
      const scale = getRootZoomScale();
      const vw = window.innerWidth / scale;
      const vh = window.innerHeight / scale;
      const x = Math.min(Math.max(10, event.clientX / scale), Math.max(10, vw - 248));
      const y = Math.min(Math.max(10, event.clientY / scale), Math.max(10, vh - 660));
      setContextMenu({ x, y, cardId: String(card.id), canvasX: 0, canvasY: 0 });
    },
    [selectCard],
  );

  const handleCanvasContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('.mn-node, .mn-toolbar, .mn-node-quickbar, .mn-minimap, .mn-style-popover')) return;
    event.preventDefault();
    const scale = getRootZoomScale();
    const vw = window.innerWidth / scale;
    const vh = window.innerHeight / scale;
    const rect = canvasRef.current?.getBoundingClientRect();
    const canvasX = rect ? ((event.clientX - rect.left) / scale - panRef.current.x) / zoomRef.current - NODE_WIDTH / 2 : 80;
    const canvasY = rect ? ((event.clientY - rect.top) / scale - panRef.current.y) / zoomRef.current - 40 : 80;
    setContextMenu({
      x: Math.min(Math.max(10, event.clientX / scale), Math.max(10, vw - 210)),
      y: Math.min(Math.max(10, event.clientY / scale), Math.max(10, vh - 190)),
      cardId: null,
      canvasX,
      canvasY,
    });
  }, []);

  const renderMap = () => {
    const floatingToolbar = (
      <div
        className="mn-toolbar"
        data-mindmap-floating-toolbar="true"
        role="toolbar"
        aria-label={lt('Mind map tools', '脑图工具栏')}
      >
        <div className="mn-toolbar-group">
          <button
            type="button"
            className="mn-btn"
            aria-label={lt('Root Note', '新建根节点')}
            title={lt('New Root Note', '新建根节点')}
            onClick={() => addNote()}
            disabled={busy}
          >
            <Icon name="add" />
            <span className="mn-btn-label">{lt('Root Note', '新建根节点')}</span>
          </button>
          <button
            type="button"
            className="mn-btn"
            aria-label={lt('Child', '添加子节点')}
            title={lt('Add Child Note (Tab)', '添加子节点 (Tab)')}
            onClick={() => selectedCard && addNote(selectedCard.id)}
            disabled={busy || !selectedCard}
          >
            <Icon name="add" />
            <span className="mn-btn-label">{lt('Child', '添加子节点')}</span>
          </button>
          {selectedParentId && (
            <button
              type="button"
              className="mn-btn mn-btn-ghost"
              aria-label={lt('Sibling', '同级')}
              title={lt('Add Sibling Note (Enter)', '添加同级节点 (Enter)')}
              onClick={() => addNote(selectedParentId)}
              disabled={busy}
            >
              <Icon name="add" />
              <span className="mn-btn-collapsible">{lt('Sibling', '同级')}</span>
            </button>
          )}
          <button
            type="button"
            className="mn-btn mn-btn-ghost"
            aria-label={lt('Auto Layout', '自动整理')}
            title={lt('Auto Layout', '自动整理')}
            onClick={resetAutoLayout}
          >
            <Icon name="layout" />
            <span className="mn-btn-collapsible">{lt('Auto Layout', '自动整理')}</span>
          </button>
          <button
            type="button"
            className="mn-btn mn-btn-ghost"
            aria-label={lt('Fit', '适配视图')}
            title={lt('Fit to View (⌘0)', '适配视图 (⌘0)')}
            onClick={fitToView}
          >
            <Icon name="zoom-in" />
            <span className="mn-btn-collapsible">{lt('Fit', '适配视图')}</span>
          </button>
          <select
            className="mn-structure-select"
            data-mindmap-structure="true"
            value={layoutStructure}
            aria-label={lt('Map structure', '脑图布局结构')}
            title={lt('Map structure', '脑图布局结构')}
            onChange={(e) => {
              const next = e.target.value as LayoutStructure;
              pendingFitAfterLayoutRef.current = true;
              setLayoutStructure(next);
            }}
          >
            <option value="mindmap">{lt('Horizontal Map', '水平脑图')}</option>
            <option value="balanced">{lt('Balanced Map', '均衡思维导图')}</option>
            <option value="org">{lt('Vertical Org', '纵向架构图')}</option>
            <option value="logic">{lt('Logic Chart', '紧凑逻辑图')}</option>
            <option value="tree">{lt('Indented Tree', '阶梯树状图')}</option>
            <option value="fishbone">{lt('Fishbone', '鱼骨因果图')}</option>
            <option value="radial">{lt('Radial Map', '放射发散图')}</option>
          </select>
          <button
            type="button"
            data-mindmap-style-btn="true"
            aria-expanded={stylePopoverOpen}
            className={`mn-icon-btn${stylePopoverOpen ? ' is-active' : ''}`}
            aria-label={lt('Themes & Templates', '主题风格与模板')}
            title={lt('Map Themes, Branch Lines & Templates', '导图主题、连线样式与模板')}
            onClick={() => setStylePopoverOpen((v) => !v)}
          >
            <Palette size={14} />
          </button>
          {onOpenAiGenerator && (
            <button
              type="button"
              data-mindmap-ai-generate="true"
              className="mn-btn mn-primary"
              aria-label={lt('AI Generate MindMap', 'AI 智能建图')}
              title={lt(
                'Generate a traceable MindMap from a 100+ page PDF or dozens of news channel intel posts',
                '一键将百页长文档或数十条频道情报生成动态溯源思维导图',
              )}
              onClick={() => onOpenAiGenerator()}
            >
              <Sparkles size={13} />
              <span className="mn-btn-collapsible">{lt('AI Map', 'AI 建图')}</span>
            </button>
          )}
          <button
            type="button"
            data-mindmap-spotlight-btn="true"
            aria-pressed={spotlightOpen}
            className={`mn-btn mn-btn-spotlight${spotlightOpen ? ' is-active' : ''}`}
            disabled={cards.length === 0}
            aria-label={lt('Spotlight Tour', '聚光巡航')}
            title={lt(
              'Canvas Spotlight Tour: fly camera across branches with live PDF source tracking (←/→/Space, P auto-play, Esc exit)',
              '画布聚光巡航：电影级镜头沿分支飞行并同步定位左侧 PDF 原文（←/→/空格步进，P 自动巡航，Esc 退出）',
            )}
            onClick={() => (spotlightOpen ? stopSpotlightTour() : startSpotlightTour(null))}
          >
            <Compass size={13} />
            <span className="mn-btn-collapsible">{lt('Spotlight', '聚光巡航')}</span>
          </button>
          <button
            type="button"
            data-mindmap-pitch-btn="true"
            className={`mn-btn mn-btn-pitch${pitchOpen ? ' is-active' : ''}`}
            disabled={cards.length === 0}
            aria-label={lt('Pitch Presentation', '演示模式')}
            title={lt('Pitch Mode: present your mind map as animated slides', '演说模式：一键将思维导图转为交互式动态幻灯片')}
            onClick={() => startPitchMode(focusRootId)}
          >
            <Presentation size={13} />
            <span className="mn-btn-collapsible">{lt('Pitch', '演示')}</span>
          </button>
          <button
            type="button"
            data-mindmap-filter-btn="true"
            aria-pressed={facetBarOpen || hasActiveFacet}
            className={`mn-icon-btn mn-filter-toggle${facetBarOpen || hasActiveFacet ? ' is-active' : ''}`}
            aria-label={lt('Color & FSRS Facet Filter', '多维色卡与 FSRS 记忆筛选')}
            title={lt(
              'Filter & spotlight nodes by color palette, task status, or FSRS memory heatmap',
              '多维筛选舱：按色卡颜色、任务状态与 FSRS 记忆掌握度实时聚光画布节点',
            )}
            onClick={() => setFacetBarOpen((v) => !v)}
          >
            <Filter size={13} />
            {hasActiveFacet && <span className="mn-filter-active-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            data-mindmap-search-btn="true"
            aria-pressed={mapSearchOpen}
            className={`mn-icon-btn${mapSearchOpen ? ' is-active' : ''}`}
            aria-label={lt('Search map', '搜索脑图')}
            title={lt('Search & Highlight Nodes (⌘F)', '搜索并高亮节点 (⌘F)')}
            onClick={() => {
              setMapSearchOpen((open) => {
                if (open) setMapSearchQuery('');
                return !open;
              });
            }}
          >
            <Search size={13} />
          </button>
          {cards.some((c) => Boolean(c.source)) && (
            <button
              type="button"
              data-organize-by-toc="true"
              className="mn-btn mn-btn-ghost"
              disabled={busy}
              aria-label={lt('Organize by TOC', '按目录归类')}
              title={lt(
                'Organize excerpt cards under document TOC chapters',
                '按文档章节目录自动归类摘录卡片',
              )}
              onClick={handleOrganizeByToc}
            >
              <FolderTree size={13} />
              <span className="mn-btn-collapsible">{lt('By TOC', '按目录归类')}</span>
            </button>
          )}
        </div>
        {onOpenExport && (
          <div className="mn-toolbar-actions">
            <button
              type="button"
              data-mindmap-export="true"
              className="mn-icon-btn"
              onClick={onOpenExport}
              title={lt('Export Study Set / Send to Mission', '导出学习集 / 发送到任务页')}
              aria-label={lt('Export Study Set', '导出学习集')}
            >
              <Download size={14} />
            </button>
          </div>
        )}
      </div>
    );

    const showInspectorDrawer = Boolean(inspectorOpen && selectedCard && effectiveBatchIds.length < 2);
    return (
    <div className="mn-map" role="tabpanel">
      <div className={`mn-map-body${showInspectorDrawer ? ' has-inspector' : ''}`}>
        {/* XMind Themes, Branch Lines & 1-Click Templates Popover */}
        {stylePopoverOpen && (
          <div
            ref={stylePopoverRef}
            className="mn-style-popover"
            data-mindmap-style-popover="true"
            role="dialog"
            aria-label={lt('Map style & templates', '脑图风格与模板')}
          >
            <div className="mn-style-section">
              <span className="mn-style-heading">{lt('Branch Theme', '分支配色主题')}</span>
              <div className="mn-theme-grid">
                {MN_MAP_THEMES.map((theme) => (
                  <button
                    key={theme.id}
                    type="button"
                    data-map-theme={theme.id}
                    className={`mn-theme-chip${mapTheme === theme.id ? ' is-active' : ''}`}
                    onClick={() => applyMapStyleConfig({ theme: theme.id })}
                  >
                    <span className="mn-theme-dots" aria-hidden="true">
                      {theme.palette.slice(0, 4).map((hex, i) => (
                        <i key={i} style={{ background: hex }} />
                      ))}
                    </span>
                    <span>{lt(theme.en, theme.zh)}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="mn-style-section">
              <span className="mn-style-heading">{lt('Branch Connector', '分支连线样式')}</span>
              <div className="mn-line-pills">
                {(
                  [
                    ['tapered', 'Tapered', '渐细有机'],
                    ['curve', 'Curve', '流畅曲线'],
                    ['elbow', 'Elbow', '圆角折线'],
                    ['straight', 'Straight', '直线'],
                  ] as const
                ).map(([lineId, en, zh]) => (
                  <button
                    key={lineId}
                    type="button"
                    data-map-line={lineId}
                    className={`mn-line-pill${edgeLineStyle === lineId ? ' is-active' : ''}`}
                    onClick={() => applyMapStyleConfig({ line: lineId })}
                  >
                    {lt(en, zh)}
                  </button>
                ))}
              </div>
            </div>
            <div className="mn-style-section">
              <span className="mn-style-heading">{lt('Quick Templates', '思维导图模板')}</span>
              <div className="mn-template-grid">
                {MN_MAP_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    data-map-template={tpl.id}
                    disabled={busy}
                    className="mn-template-chip"
                    onClick={() => applyMapTemplate(tpl.id)}
                  >
                    <strong>{lt(tpl.en, tpl.zh)}</strong>
                    <small>{lt(tpl.descEn, tpl.descZh)}</small>
                  </button>
                ))}
              </div>
            </div>
            <div className="mn-style-footer">
              <label className="mn-inline-check">
                <input
                  type="checkbox"
                  checked={minimapVisible}
                  onChange={(e) => setMinimapVisible(e.target.checked)}
                />
                <span>{lt('Show Minimap', '显示小地图导航')}</span>
              </label>
            </div>
          </div>
        )}

        <div
          className={`mn-canvas mn-theme-${mapTheme}${isPanning ? ' is-panning' : ''}${draggingCardId ? ' is-dragging-node' : ''}${marqueeStartRef.current ? ' is-marquee' : ''}${canvasDropActive ? ' is-drop-target' : ''}${linkingFromId ? ' is-linking' : ''}${spotlightOpen ? ' is-spotlighting' : ''}`}
          ref={canvasRef}
          onPointerDown={onCanvasPointerDown}
          onPointerMove={(e) => {
            onCanvasPointerMove(e);
            const activeLinkSrc = linkingFromIdRef.current;
            const linkMetrics = linkCanvasMetricsRef.current;
            if (activeLinkSrc && linkMetrics) {
              const scale = linkMetrics.scale;
              pendingLinkCursorRef.current = {
                x: ((e.clientX - linkMetrics.left) / scale - panRef.current.x) / zoomRef.current,
                y: ((e.clientY - linkMetrics.top) / scale - panRef.current.y) / zoomRef.current,
              };
              if (!linkPreviewRafRef.current) {
                linkPreviewRafRef.current = requestAnimationFrame(() => {
                  linkPreviewRafRef.current = 0;
                  const srcId = linkingFromIdRef.current;
                  const cur = pendingLinkCursorRef.current;
                  const pathEl = linkPreviewPathRef.current;
                  if (!srcId || !cur || !pathEl) return;
                  const curLayout = layoutRef.current;
                  const srcPos = curLayout.positions.get(srcId);
                  if (!srcPos) {
                    pathEl.style.display = 'none';
                    return;
                  }
                  const srcH = curLayout.heights.get(srcId) ?? NODE_HEIGHT;
                  const x1 = srcPos.x + NODE_WIDTH / 2;
                  const y1 = srcPos.y + srcH / 2;
                  const x2 = cur.x;
                  const y2 = cur.y;
                  const mx = (x1 + x2) / 2;
                  const my = Math.min(y1, y2) - 36;
                  pathEl.setAttribute('d', `M ${x1} ${y1} Q ${mx} ${my}, ${x2} ${y2}`);
                  pathEl.style.display = '';
                });
              }
            }
          }}
          onPointerUp={onCanvasPointerUp}
          onPointerCancel={onCanvasPointerCancel}
          onLostPointerCapture={onCanvasPointerCancel}
          onDoubleClick={onCanvasDoubleClick}
          onContextMenu={handleCanvasContextMenu}
          onDragOver={onCanvasDragOver}
          onDragLeave={onCanvasDragLeave}
          onDrop={onCanvasDrop}
        >
          <div
            ref={gridLayerRef}
            className="mn-canvas-grid"
            style={{ transform: computeDotGridTransform(pan.x, pan.y, zoom) }}
            aria-hidden="true"
          />
          {/* Floating Translucent Canvas Tool Dock (eliminates 4th stacked chrome bar above canvas) */}
          {floatingToolbar}

          {/* MarginNote 4 Multi-Dimensional Color & FSRS Heatmap Facet Filter Bar */}
          {(facetBarOpen || hasActiveFacet) && cards.length > 0 && (
            <div
              className="mn-facet-bar"
              data-mindmap-facet-bar="true"
              role="region"
              aria-label={lt('Facet filter bar', '多维色卡与记忆热力筛选舱')}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {facetSummary.orderedColors.length > 0 && (
                <div className="mn-facet-group" role="group" aria-label={lt('Color palette', '卡片色盘')}>
                  {facetSummary.orderedColors.map(({ color: col, count }) => {
                    const activeSwatch = facetColor === col;
                    const label = localizedColorLabel(col, isZh);
                    return (
                      <button
                        key={col}
                        type="button"
                        data-facet-color={col}
                        aria-pressed={activeSwatch}
                        className={`mn-facet-swatch${activeSwatch ? ' is-active' : ''}`}
                        title={`${label} · ${count}`}
                        onClick={() => setFacetColor((cur) => (cur === col ? '' : col))}
                      >
                        <span className="mn-facet-swatch-dot" style={{ background: colorHex(col) }} />
                        <em>{count}</em>
                      </button>
                    );
                  })}
                </div>
              )}

              <span className="mn-facet-sep" aria-hidden="true" />

              <div className="mn-facet-group" role="group" aria-label={lt('Task status', '任务状态')}>
                {(
                  [
                    ['todo', lt('Todo', '待办'), facetSummary.statusCounts.todo],
                    ['doing', lt('Doing', '进行中'), facetSummary.statusCounts.doing],
                    ['done', lt('Done', '已完成'), facetSummary.statusCounts.done],
                  ] as const
                ).map(([stKey, stLabel, stCount]) => (
                  <button
                    key={stKey}
                    type="button"
                    data-facet-status={stKey}
                    aria-pressed={facetStatus === stKey}
                    className={`mn-facet-pill${facetStatus === stKey ? ' is-active' : ''}`}
                    onClick={() => setFacetStatus((cur) => (cur === stKey ? 'all' : stKey))}
                  >
                    <span>{stLabel}</span>
                    {stCount > 0 && <em>{stCount}</em>}
                  </button>
                ))}
              </div>

              <span className="mn-facet-sep" aria-hidden="true" />

              <div className="mn-facet-group" role="group" aria-label={lt('FSRS Memory State', 'FSRS 记忆掌握度')}>
                {(
                  [
                    ['all', lt('All', '全部'), cards.length, ''],
                    ['due', lt('Due', '待复习'), facetSummary.fsrsCounts.due, 'is-due'],
                    ['learning', lt('Learning', '学习中'), facetSummary.fsrsCounts.learning, 'is-learning'],
                    ['mastered', lt('Mastered', '已掌握'), facetSummary.fsrsCounts.mastered, 'is-mastered'],
                  ] as const
                ).map(([fKey, fLabel, fCount, dotCls]) => (
                  <button
                    key={fKey}
                    type="button"
                    data-facet-fsrs={fKey}
                    aria-pressed={facetFsrs === fKey}
                    className={`mn-facet-pill${facetFsrs === fKey ? ' is-active' : ''}`}
                    onClick={() => setFacetFsrs((cur) => (fKey === 'all' ? 'all' : cur === fKey ? 'all' : fKey))}
                  >
                    {dotCls && <i className={`mn-fsrs-dot ${dotCls}`} aria-hidden="true" />}
                    <span>{fLabel}</span>
                    {fKey !== 'all' && <em>{fCount}</em>}
                  </button>
                ))}
              </div>

              {hasActiveFacet && (
                <>
                  <span className="mn-facet-match-count" data-facet-match-count="true">
                    {facetMatchSet.size} / {cards.length}
                  </span>
                  <button
                    type="button"
                    data-facet-reset="true"
                    className="mn-facet-reset"
                    onClick={() => {
                      setFacetColor('');
                      setFacetStatus('all');
                      setFacetFsrs('all');
                    }}
                  >
                    {lt('Reset', '重置')}
                  </button>
                </>
              )}
              <button
                type="button"
                className="mn-icon-btn"
                aria-label={lt('Collapse filter bar', '收起筛选栏')}
                title={lt('Collapse filter bar', '收起筛选栏')}
                onClick={() => setFacetBarOpen(false)}
              >
                <X size={12} />
              </button>
            </div>
          )}

          {/* Focus / Hoist Branch Breadcrumb Bar */}
          {focusRootId && focusBreadcrumbs.length > 0 && (
            <div className="mn-focus-bar" data-focus-breadcrumbs="true">
              <button
                type="button"
                className="mn-focus-crumb"
                onClick={() => {
                  setFocusRootId(null);
                  requestAnimationFrame(() => fitToView());
                }}
              >
                <Home size={12} />
                <span>{lt('Full Map', '全部脑图')}</span>
              </button>
              {focusBreadcrumbs.map((crumb, idx) => (
                <span key={crumb.id} className="mn-focus-crumb-wrap">
                  <ChevronRight size={11} />
                  <button
                    type="button"
                    className={`mn-focus-crumb${idx === focusBreadcrumbs.length - 1 ? ' is-current' : ''}`}
                    onClick={() => {
                      setFocusRootId(crumb.id);
                      requestAnimationFrame(() => fitToView());
                    }}
                  >
                    {sliceUtf16Safe(crumb.title, 24)}
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Interactive Relationship Drawing Banner */}
          {linkingFromId && (
            <div className="mn-linking-banner" role="status">
              <Link2 size={13} />
              <span>{lt('Click any target node to draw a relationship link (Esc to cancel)', '点击任意目标节点建立关联连线（Esc 取消）')}</span>
              <button
                type="button"
                className="mn-icon-btn"
                onClick={() => {
                  setLinkingFromId(null);
                }}
                aria-label={lt('Cancel', '取消')}
              >
                <X size={12} />
              </button>
            </div>
          )}

          {/* Floating Contextual Single-Node Quick Bar (hidden during Spotlight Tour so focus stays pure) */}
          {selectedCard && effectiveBatchIds.length < 2 && !draggingCardId && !linkingFromId && !spotlightOpen && (
            <div
              className="mn-node-quickbar"
              data-node-quickbar="true"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="mn-qb-btn"
                disabled={busy}
                title={lt('Add child (Tab)', '添加子节点 (Tab)')}
                onClick={() => addNote(String(selectedCard.id), undefined, true)}
              >
                <Plus size={12} />
                <span>{lt('Child', '子卡')}</span>
              </button>
              <button
                type="button"
                className="mn-qb-btn"
                disabled={busy}
                title={lt('Add sibling (Enter)', '添加同级节点 (Enter)')}
                onClick={() => addNote(selectedCard.parentId || String(selectedCard.id), undefined, true)}
              >
                <Plus size={12} />
                <span>{lt('Sibling', '同级')}</span>
              </button>
              <span className="mn-qb-sep" />
              <span className="mn-qb-colors">
                {MN_QUICK_COLORS.slice(0, 6).map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`mn-qb-dot${selectedCard.color === c ? ' is-active' : ''}`}
                    style={{ background: colorHex(c) }}
                    title={localizedColorLabel(c, isZh)}
                    aria-label={localizedColorLabel(c, isZh)}
                    disabled={busy}
                    onClick={() =>
                      void mutateStudy(lt('Recolor card', '修改节点颜色'), 'study.card.update', {
                        cardId: selectedCard.id,
                        color: c,
                      })
                    }
                  />
                ))}
              </span>
              <span className="mn-qb-sep" />
              <button
                type="button"
                className="mn-qb-icon"
                data-qb-link="true"
                disabled={busy}
                title={lt('Draw relationship arrow to another node', '绘制关联连线到其它节点')}
                aria-label={lt('Draw link', '绘制关联线')}
                onClick={() => setLinkingFromId(String(selectedCard.id))}
              >
                <Link2 size={13} />
              </button>
              <button
                type="button"
                className={`mn-qb-icon${focusRootId === String(selectedCard.id) ? ' is-active' : ''}`}
                data-qb-focus="true"
                title={lt('Focus / Hoist this branch', '聚焦此分支')}
                aria-label={lt('Focus branch', '聚焦分支')}
                onClick={() => {
                  const id = String(selectedCard.id);
                  pendingFitAfterLayoutRef.current = true;
                  setFocusRootId((cur) => (cur === id ? null : id));
                }}
              >
                <Focus size={13} />
              </button>
              <button
                type="button"
                className="mn-qb-icon"
                data-qb-boundary="true"
                disabled={busy}
                title={lt('Wrap node in boundary frame', '添加分组外框')}
                aria-label={lt('Add boundary', '添加外框')}
                onClick={() => {
                  const cid = String(selectedCard.id);
                  void mutateStudy(lt('Add boundary', '添加分组外框'), 'study.mindmap.decoration.set', {
                    kind: selectedCard.parentId ? 'boundary' : 'zone',
                    cardIds: [cid],
                    style: { title: lt('Group', '分组'), color: colorHex(selectedCard.color) },
                  });
                }}
              >
                <Frame size={13} />
              </button>
              <button
                type="button"
                className={`mn-qb-icon${inspectorOpen ? ' is-active' : ''}`}
                data-qb-inspect="true"
                title={lt('Card Details & Properties (⌘I)', '卡片详情与属性 (⌘I)')}
                aria-label={lt('Card details', '卡片详情')}
                onClick={() => setInspectorOpen((open) => !open)}
              >
                <SlidersHorizontal size={13} />
              </button>
              <button
                type="button"
                className="mn-qb-icon is-danger"
                disabled={busy}
                title={lt('Delete node (⌫)', '删除节点 (⌫)')}
                aria-label={lt('Delete node', '删除节点')}
                onClick={removeCard}
              >
                <Trash2 size={13} />
              </button>
            </div>
          )}

          {/* Floating Canvas Live Search Pill (⌘F) */}
          {mapSearchOpen && (
            <div
              className="mn-map-search"
              data-mindmap-search-overlay="true"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <Search size={13} />
              <input
                autoFocus
                value={mapSearchQuery}
                aria-label={lt('Search nodes in map', '搜索脑图节点')}
                placeholder={lt('Find nodes…', '搜索脑图节点…')}
                onChange={(e) => {
                  setMapSearchQuery(e.target.value);
                  setMapSearchCursor(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setMapSearchOpen(false);
                    setMapSearchQuery('');
                  } else if (e.key === 'Enter' && mapSearchMatchIds.length > 0) {
                    e.preventDefault();
                    const nextIdx = (mapSearchCursor + (e.shiftKey ? -1 : 1) + mapSearchMatchIds.length) % mapSearchMatchIds.length;
                    setMapSearchCursor(nextIdx);
                    const hitId = mapSearchMatchIds[nextIdx];
                    const hitCard = cardById.get(hitId);
                    if (hitCard) selectCard(hitCard, false);
                    focusNodeInViewport(hitId);
                  }
                }}
              />
              {mapSearchQuery.trim() && (
                <span className="mn-map-search-count">
                  {mapSearchMatchIds.length > 0
                    ? `${Math.min(mapSearchCursor + 1, mapSearchMatchIds.length)}/${mapSearchMatchIds.length}`
                    : '0'}
                </span>
              )}
              <button
                type="button"
                className="mn-icon-btn"
                aria-label={lt('Close search', '关闭搜索')}
                onClick={() => {
                  setMapSearchOpen(false);
                  setMapSearchQuery('');
                }}
              >
                <X size={12} />
              </button>
            </div>
          )}

          {cards.length === 0 && (
            <div className="mn-canvas-empty-hint" aria-live="polite">
              <Sparkles size={16} />
              <strong>{lt('Blank Mind Map Canvas', '空白精读脑图画布')}</strong>
              <p>
                {lt(
                  'Highlight text in any color on the left to spawn nodes automatically, double-click anywhere, or pick a template:',
                  '在左侧文献划词点击任意颜色即可秒建节点，双击画布任意位置，或一键套用模板：',
                )}
              </p>
              <div className="mn-empty-templates">
                {MN_MAP_TEMPLATES.slice(0, 4).map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="mn-btn"
                    disabled={busy}
                    onClick={() => applyMapTemplate(tpl.id)}
                  >
                    {lt(tpl.en, tpl.zh)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {(() => {
            const liveCanvasW = canvasRef.current?.clientWidth || canvasSize.width;
            const liveCanvasH = canvasRef.current?.clientHeight || canvasSize.height;
            const visibleWorldRect = computeVisibleWorldRect(
              cullCamera.pan,
              cullCamera.zoom,
              liveCanvasW,
              liveCanvasH,
            );
            const compactLod = cullCamera.zoom < 0.45;
            const pinnedIds = new Set<string>(effectiveBatchIds);
            if (selectedId) pinnedIds.add(String(selectedId));
            if (draggingCardId) pinnedIds.add(draggingCardId);
            if (inlineEditId) pinnedIds.add(inlineEditId);
            if (linkingFromId) pinnedIds.add(linkingFromId);
            if (dropTarget?.cardId) pinnedIds.add(dropTarget.cardId);
            if (dropTargetIdRef.current?.cardId) pinnedIds.add(dropTargetIdRef.current.cardId);
            if (recentExcerptCardId) pinnedIds.add(recentExcerptCardId);
            for (const rid of recentlyAddedIds) pinnedIds.add(rid);
            if (aiHighlightCardIds) {
              for (const aid of aiHighlightCardIds) pinnedIds.add(aid);
            }
            if (spotlightActive) {
              pinnedIds.add(spotlightActive.focusId);
              for (const sid of spotlightActive.activeNodeIds) pinnedIds.add(sid);
            }
            if (pitchOpen && pitchSlides.length > 0) {
              if (pitchRootId) pinnedIds.add(pitchRootId);
              const activePitchSlide = pitchSlides[Math.min(pitchIndex, pitchSlides.length - 1)];
              if (activePitchSlide?.card?.id) {
                const focusCid = String(activePitchSlide.card.id);
                pinnedIds.add(focusCid);
                let curParent = activePitchSlide.card.parentId
                  ? cardById.get(String(activePitchSlide.card.parentId))
                  : null;
                let guard = 0;
                while (curParent?.id && guard++ < 64) {
                  pinnedIds.add(String(curParent.id));
                  curParent = curParent.parentId ? cardById.get(String(curParent.parentId)) : null;
                }
              }
              if (Array.isArray(activePitchSlide?.children)) {
                for (const ch of activePitchSlide.children) {
                  if (ch?.id) pinnedIds.add(String(ch.id));
                }
              }
            }

            const isSearching = mapSearchOpen && mapSearchQuery.trim().length > 0;
            const isFilteringCanvas = isSearching || hasActiveFacet;
            const activeMatchSet = isSearching && hasActiveFacet
              ? new Set([...mapSearchMatchSet].filter((id) => facetMatchSet.has(id)))
              : isSearching
                ? mapSearchMatchSet
                : facetMatchSet;
            let totalNonCollapsed = 0;
            const visibleCards: Array<{ card: any; cid: string; renderX: number; renderY: number }> = [];
            const visibleCardIdSet = new Set<string>();

            for (const card of cards) {
              if (layout.hiddenByCollapse.has(card.id)) continue;
              const position = layout.positions.get(card.id);
              if (!position) continue;
              totalNonCollapsed += 1;
              const cid = String(card.id);
              const liveOffset =
                pointerDragRef.current?.active &&
                liveDragOffsetRef.current?.cardId === cid
                  ? liveDragOffsetRef.current
                  : null;
              const renderX = position.x + (liveOffset ? liveOffset.dx : 0);
              const renderY = position.y + (liveOffset ? liveOffset.dy : 0);
              const nodeH = layout.heights.get(cid) ?? NODE_HEIGHT;
              if (
                pinnedIds.has(cid) ||
                (isFilteringCanvas && activeMatchSet.has(cid)) ||
                isRectInViewport(renderX, renderY, NODE_WIDTH, nodeH, visibleWorldRect)
              ) {
                visibleCards.push({ card, cid, renderX, renderY });
                visibleCardIdSet.add(cid);
              }
            }

            const visibleFrames = decorationFrames.filter(
              (frame) =>
                editingFrameId === frame.id ||
                isRectInViewport(frame.x, frame.y, frame.width, frame.height, visibleWorldRect),
            );

            // Cull raw edges BEFORE running Bezier/taper SVG path geometry math
            const candidateRawEdges = visibleWorldRect
              ? edges.filter((edge) => {
                  if (visibleCardIdSet.has(edge.from) || visibleCardIdSet.has(edge.to)) return true;
                  const p1 = layout.positions.get(edge.from);
                  const p2 = layout.positions.get(edge.to);
                  if (!p1 || !p2) return false;
                  const h2 = layout.heights.get(edge.to) ?? NODE_HEIGHT;
                  return isEdgeInViewport(p1.x, p1.y, p2.x + NODE_WIDTH, p2.y + h2, visibleWorldRect);
                })
              : edges;
            const visibleEdges = computeMindMapEdges(
              candidateRawEdges,
              layout.positions,
              layout.heights,
              layoutStructure,
              compactLod ? 'curve' : edgeLineStyle,
            );

            return (
          <div
            ref={stageTransformRef}
            className="mn-canvas-plane"
            data-canvas-ready={canvasReady ? 'true' : undefined}
            data-mindmap-total-nodes={totalNonCollapsed}
            data-mindmap-rendered-nodes={visibleCards.length}
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              width: layout.width,
              height: layout.height,
            }}
          >
            {/* Group Boundary & Zone Frames (Viewport-culled; double-click label to rename!) */}
            {visibleFrames.map((frame) => (
              <div
                key={frame.id}
                className={`mn-decoration-frame is-${frame.kind}`}
                style={{
                  left: frame.x,
                  top: frame.y,
                  width: frame.width,
                  height: frame.height,
                  borderColor: frame.color,
                }}
              >
                <span
                  className="mn-decoration-label"
                  style={{ background: frame.color }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    editingFrameOriginRef.current = {
                      frameId: frame.id,
                      setId,
                      committed: false,
                    };
                    setEditingFrameId(frame.id);
                    setEditingFrameTitle(frame.title || lt('Group', '分组'));
                  }}
                >
                  {editingFrameId === frame.id ? (
                    <input
                      className="mn-decoration-input"
                      value={editingFrameTitle}
                      autoFocus
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditingFrameTitle(e.target.value)}
                      onBlur={() => {
                        if (editingFrameOriginRef.current?.committed) return;
                        const originFrameSetId = editingFrameOriginRef.current?.setId || setId;
                        if (editingFrameOriginRef.current) {
                          editingFrameOriginRef.current.committed = true;
                        }
                        const trimmed = editingFrameTitle.trim();
                        setEditingFrameId(null);
                        if (trimmed && trimmed !== frame.title && originFrameSetId) {
                          void mutateStudy(
                            lt('Rename frame', '重命名分组外框'),
                            'study.mindmap.decoration.set',
                            { decorationId: frame.id, style: { title: trimmed } },
                            originFrameSetId,
                          );
                        }
                      }}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          if (editingFrameOriginRef.current?.committed) return;
                          const originFrameSetId = editingFrameOriginRef.current?.setId || setId;
                          if (editingFrameOriginRef.current) {
                            editingFrameOriginRef.current.committed = true;
                          }
                          const trimmed = editingFrameTitle.trim();
                          setEditingFrameId(null);
                          if (trimmed && trimmed !== frame.title && originFrameSetId) {
                            void mutateStudy(
                              lt('Rename frame', '重命名分组外框'),
                              'study.mindmap.decoration.set',
                              { decorationId: frame.id, style: { title: trimmed } },
                              originFrameSetId,
                            );
                          }
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          if (editingFrameOriginRef.current) {
                            editingFrameOriginRef.current.committed = true;
                          }
                          setEditingFrameId(null);
                        }
                      }}
                    />
                  ) : (
                    <span title={lt('Double-click to rename', '双击重命名')}>
                      {frame.title || lt('Group', '分组')}
                    </span>
                  )}
                  <button
                    type="button"
                    className="mn-decoration-remove"
                    aria-label={lt('Remove frame', '移除外框')}
                    title={lt('Remove frame', '移除外框')}
                    onClick={(e) => {
                      e.stopPropagation();
                      void mutateStudy(
                        lt('Remove frame', '移除外框'),
                        'study.mindmap.decoration.remove',
                        { decorationId: frame.id },
                      ).then((res) => {
                        if (res) {
                          showUndoToast(lt('Group frame removed.', '已移除分组外框。'));
                        }
                      });
                    }}
                  >
                    <X size={11} />
                  </button>
                </span>
              </div>
            ))}

            {spotlightActive || isFilteringCanvas ? (
              <>
                <div className="mn-edges-dim-wrap">
                  <MindMapEdgesLayer
                    width={layout.width}
                    height={layout.height}
                    arrowMarkerId={`${arrowMarkerId}-dim`}
                    fishboneSpines={layout.fishboneSpines}
                    edges={visibleEdges.filter((edge) =>
                      spotlightActive
                        ? !spotlightActive.activeEdgeIds.has(edge.id)
                        : !(activeMatchSet.has(edge.from) && activeMatchSet.has(edge.to)),
                    )}
                    summaryBrackets={summaryBrackets}
                  />
                </div>
                <div className="mn-edges-focus-wrap">
                  <MindMapEdgesLayer
                    width={layout.width}
                    height={layout.height}
                    arrowMarkerId={arrowMarkerId}
                    fishboneSpines={[]}
                    edges={visibleEdges.filter((edge) =>
                      spotlightActive
                        ? spotlightActive.activeEdgeIds.has(edge.id)
                        : activeMatchSet.has(edge.from) && activeMatchSet.has(edge.to),
                    )}
                    summaryBrackets={[]}
                  />
                </div>
              </>
            ) : (
              <MindMapEdgesLayer
                width={layout.width}
                height={layout.height}
                arrowMarkerId={arrowMarkerId}
                fishboneSpines={layout.fishboneSpines}
                edges={visibleEdges}
                summaryBrackets={summaryBrackets}
              />
            )}

            {/* Dedicated Ref-Driven Live Gesture SVG Overlay (0 React re-renders during drag/link!) */}
            <svg className="mn-edges mn-live-gesture-edges" width={layout.width} height={layout.height} aria-hidden="true">
              <defs>
                <marker
                  id={`${arrowMarkerId}-live`}
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--accent)" />
                </marker>
              </defs>
              <circle ref={dragMergeHaloRef} className="mn-merge-target-halo" style={{ display: 'none' }} />
              <path ref={dragPreviewPathRef} className="mn-edge mn-edge-drag-preview" style={{ display: 'none' }} />
              <path
                ref={linkPreviewPathRef}
                className="mn-edge mn-edge-cross mn-edge-live-link"
                markerEnd={`url(#${arrowMarkerId}-live)`}
                style={{ display: 'none' }}
              />
            </svg>

            {/* Dashed Origin Silhouette when Lifting & Dragging the Live Card */}
            {draggingCardId &&
              (() => {
                const basePos = layout.positions.get(draggingCardId);
                if (!basePos) return null;
                const h = layout.heights.get(draggingCardId) ?? NODE_HEIGHT;
                return (
                  <div
                    className="mn-drag-origin-ghost"
                    style={{
                      transform: `translate3d(${Math.round(basePos.x)}px, ${Math.round(basePos.y)}px, 0)`,
                      width: NODE_WIDTH,
                      height: h,
                    }}
                    aria-hidden="true"
                  />
                );
              })()}

            {visibleCards.map(({ card, cid, renderX, renderY }) => {
              const depth = layout.depths.get(cid) ?? 0;
              const side = layout.sides.get(cid) ?? 'right';
              const isMatch = isFilteringCanvas && activeMatchSet.has(cid);
              const spotlightRole: 'focus' | 'branch' | 'dimmed' | null = spotlightActive
                ? cid === spotlightActive.focusId
                  ? 'focus'
                  : spotlightActive.activeNodeIds.has(cid)
                    ? 'branch'
                    : 'dimmed'
                : null;
              return (
                <MindMapNode
                  key={`${setId}:${card.id}`}
                  workspace={workspace}
                  studySetId={setId}
                  card={card}
                  x={renderX}
                  y={renderY}
                  depth={depth}
                  side={side}
                  selected={selectedId === card.id}
                  multiSelected={effectiveBatchIds.includes(cid)}
                  isDragging={draggingCardId === cid}
                  dropZone={dropTarget?.cardId === cid ? dropTarget.zone : null}
                  isRecentArrival={
                    recentExcerptCardId === cid ||
                    recentlyAddedIds.has(cid) ||
                    Boolean(aiHighlightCardIds?.includes(cid))
                  }
                  isSearchDimmed={
                    !spotlightActive &&
                    isFilteringCanvas &&
                    !isMatch &&
                    inlineEditId !== cid &&
                    selectedId !== card.id &&
                    String(selectedId ?? '') !== cid
                  }
                  isSearchMatch={!spotlightActive && isMatch}
                  isLinkSource={linkingFromId === cid}
                  spotlightRole={spotlightRole}
                  fsrsMastery={facetSummary.fsrsByCard.get(cid) ?? 'none'}
                  childCount={layout.childCounts.get(cid) ?? 0}
                  hiddenCount={layout.hiddenCounts.get(cid) ?? 0}
                  accent={colorHex(card.color)}
                  editingInline={inlineEditId === cid}
                  compactLod={compactLod}
                  onMeasureNode={handleMeasureNode}
                  onSelect={handleSelectOrCompleteLink}
                  onStartInlineEdit={onStartInlineEdit}
                  onCommitInlineEdit={commitInlineEdit}
                  onCancelInlineEdit={onCancelInlineEdit}
                  onToggleCollapse={onNodeToggleCollapse}
                  onJumpToSource={onNodeJumpToSource}
                  onQuickAddChild={onQuickAddChild}
                  onToggleTodo={onNodeToggleTodo}
                  onCyclePriority={onNodeCyclePriority}
                  onCycleStatus={onNodeCycleStatus}
                  onNodeContextMenu={handleNodeContextMenu}
                  onNodePointerDown={onNodePointerDown}
                  onDragStart={onNodeDragStart}
                  onDragOver={onNodeDragOver}
                  onDragLeave={onNodeDragLeave}
                  onDrop={onNodeDrop}
                  onDragEnd={clearDragVisuals}
                />
              );
            })}
          </div>
            );
          })()}

          {/* Liquid Glass Canvas Spotlight Tour Control Pod */}
          {spotlightOpen && spotlightSteps.length > 0 && currentSpotlightCard && (
            <div
              className="mn-spotlight-hud"
              data-spotlight-hud="true"
              role="region"
              aria-label={lt('Spotlight Tour Controls', '画布聚光巡航控制舱')}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <span className="mn-spotlight-step" data-spotlight-progress="true">
                {safeSpotlightIndex + 1} / {spotlightSteps.length}
              </span>
              <span
                className="mn-spotlight-dot"
                style={{ background: colorHex(currentSpotlightCard.color) }}
                aria-hidden="true"
              />
              <strong className="mn-spotlight-title" title={currentSpotlightCard.title || ''}>
                {currentSpotlightCard.title || cardExcerpt(currentSpotlightCard, 42) || lt('Untitled', '未命名')}
              </strong>
              {cardPage(currentSpotlightCard) !== null && (
                <span className="mn-spotlight-page-pill">P.{cardPage(currentSpotlightCard)}</span>
              )}
              <div className="mn-spotlight-nav">
                <button
                  type="button"
                  className="mn-spotlight-btn"
                  data-spotlight-prev="true"
                  disabled={safeSpotlightIndex <= 0}
                  title={lt('Previous branch (←)', '上一站 (←)')}
                  aria-label={lt('Previous branch', '上一站')}
                  onClick={() => setSpotlightIndex((i) => Math.max(0, i - 1))}
                >
                  <ArrowLeft size={13} />
                </button>
                <button
                  type="button"
                  className={`mn-spotlight-btn${spotlightAutoPlay ? ' is-playing' : ''}`}
                  data-spotlight-autoplay="true"
                  aria-pressed={spotlightAutoPlay}
                  title={
                    spotlightAutoPlay
                      ? lt('Pause auto-cruise (P)', '暂停自动巡航 (P)')
                      : lt('Auto-cruise branches (P)', '自动巡航播放 (P)')
                  }
                  aria-label={lt('Auto-cruise', '自动巡航')}
                  onClick={() => setSpotlightAutoPlay((v) => !v)}
                >
                  {spotlightAutoPlay ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <button
                  type="button"
                  className="mn-spotlight-btn"
                  data-spotlight-next="true"
                  disabled={safeSpotlightIndex >= spotlightSteps.length - 1}
                  title={lt('Next branch (→ / Space)', '下一站 (→ / 空格)')}
                  aria-label={lt('Next branch', '下一站')}
                  onClick={() =>
                    setSpotlightIndex((i) => Math.min(spotlightSteps.length - 1, i + 1))
                  }
                >
                  <ArrowRight size={13} />
                </button>
              </div>
              <label
                className={`mn-spotlight-sync${spotlightSyncSource ? ' is-on' : ''}`}
                title={lt(
                  'Automatically scroll & highlight left PDF evidence on each tour stop',
                  '巡航飞抵带页码溯源的节点时，左侧 PDF 自动平滑滚动并脉冲高亮对应段落',
                )}
              >
                <input
                  type="checkbox"
                  data-spotlight-sync-toggle="true"
                  checked={spotlightSyncSource}
                  onChange={(e) => setSpotlightSyncSource(e.target.checked)}
                />
                <span>{lt('Sync Source', '同步定位原文')}</span>
              </label>
              <button
                type="button"
                className="mn-spotlight-btn is-close"
                data-spotlight-close="true"
                title={lt('Exit Spotlight Tour (Esc)', '退出聚光巡航 (Esc)')}
                aria-label={lt('Exit Spotlight Tour', '退出聚光巡航')}
                onClick={stopSpotlightTour}
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* XMind-Style Floating Bottom-Right Glass Canvas HUD (Undo/Redo + Zoom + Minimap) */}
          <div
            className="mn-canvas-hud"
            data-mindmap-canvas-hud="true"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="mn-hud-btn"
              onClick={() => historyAction('study.undo')}
              disabled={busy || !studySet?.history?.canUndo}
              title={lt('Undo (⌘Z)', '撤销 (⌘Z)')}
              aria-label={lt('Undo', '撤销')}
            >
              <Icon name="history" />
            </button>
            <button
              type="button"
              className="mn-hud-btn"
              onClick={() => historyAction('study.redo')}
              disabled={busy || !studySet?.history?.canRedo}
              title={lt('Redo (⇧⌘Z)', '重做 (⇧⌘Z)')}
              aria-label={lt('Redo', '重做')}
            >
              <Icon name="arrow-right" />
            </button>
            <span className="mn-hud-sep" aria-hidden="true" />
            <button
              type="button"
              className="mn-hud-btn"
              onClick={() => zoomAroundViewportCenter(zoomRef.current - 0.14)}
              aria-label={lt('Zoom out', '缩小')}
              title={lt('Zoom out (Pinch)', '缩小（支持双指缩放）')}
            >
              <Minus size={13} />
            </button>
            <button
              ref={zoomValueBtnRef}
              type="button"
              data-mindmap-zoom-pct="true"
              className="mn-hud-btn mn-zoom-value"
              onClick={() => zoomAroundViewportCenter(1)}
              title={lt('Reset zoom to 100% (Pinch trackpad to zoom)', '重置缩放为 100%（支持双指缩放）')}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="mn-hud-btn"
              onClick={() => zoomAroundViewportCenter(zoomRef.current + 0.14)}
              aria-label={lt('Zoom in', '放大')}
              title={lt('Zoom in (Pinch)', '放大（支持双指缩放）')}
            >
              <Plus size={13} />
            </button>
            {cards.length >= 2 && (
              <>
                <span className="mn-hud-sep" aria-hidden="true" />
                <button
                  type="button"
                  className={`mn-hud-btn${minimapVisible && cards.length >= 4 ? ' is-active' : ''}`}
                  aria-label={lt('Toggle minimap', '开关小地图')}
                  title={lt('Toggle minimap', '开关小地图')}
                  onClick={() => setMinimapVisible((v) => !v)}
                >
                  <MapIcon size={13} />
                </button>
              </>
            )}
          </div>

          {/* Interactive Minimap Navigator (auto-shown for larger 4+ node maps to keep small maps spacious!) */}
          {minimapVisible &&
            cards.length >= 4 &&
            (() => {
              let mmMinX = Infinity;
              let mmMinY = Infinity;
              let mmMaxX = -Infinity;
              let mmMaxY = -Infinity;
              for (const c of cards) {
                if (layout.hiddenByCollapse.has(c.id)) continue;
                const pos = layout.positions.get(c.id);
                if (!pos) continue;
                const h = layout.heights.get(String(c.id)) ?? NODE_HEIGHT;
                mmMinX = Math.min(mmMinX, pos.x);
                mmMinY = Math.min(mmMinY, pos.y);
                mmMaxX = Math.max(mmMaxX, pos.x + NODE_WIDTH);
                mmMaxY = Math.max(mmMaxY, pos.y + h);
              }
              const pad = 70;
              const vbX = Number.isFinite(mmMinX) ? mmMinX - pad : 0;
              const vbY = Number.isFinite(mmMinY) ? mmMinY - pad : 0;
              const vbW = Math.max(240, (Number.isFinite(mmMaxX) ? mmMaxX + pad : layout.width) - vbX);
              const vbH = Math.max(160, (Number.isFinite(mmMaxY) ? mmMaxY + pad : layout.height) - vbY);
              const cw = canvasSize.width || canvasRef.current?.clientWidth || 0;
              const ch = canvasSize.height || canvasRef.current?.clientHeight || 0;
              const safeZoom = Math.max(0.1, zoom);
              const vpX = -pan.x / safeZoom;
              const vpY = -pan.y / safeZoom;
              const vpW = cw / safeZoom;
              const vpH = ch / safeZoom;
              const strokeW = Math.max(10, Math.round(Math.max(vbW, vbH) * 0.015));
              return (
                <div
                  ref={minimapElRef}
                  className="mn-minimap"
                  data-mindmap-minimap="true"
                  title={lt('Click or drag to pan camera', '点击或拖拽小地图实时导航视角')}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    e.preventDefault();
                    const canvas = canvasRef.current;
                    if (!canvas) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    const scale = getRootZoomScale();
                    const mmRect = e.currentTarget.getBoundingClientRect();
                    const cRect = canvas.getBoundingClientRect();
                    const viewW = canvas.clientWidth || cRect.width / scale;
                    const viewH = canvas.clientHeight || cRect.height / scale;
                    minimapDragRef.current = {
                      pointerId: e.pointerId,
                      vbX,
                      vbY,
                      vbW,
                      vbH,
                      mmLeft: mmRect.left,
                      mmTop: mmRect.top,
                      mmWidth: mmRect.width,
                      mmHeight: mmRect.height,
                      scale,
                      viewW,
                      viewH,
                      moved: false,
                    };
                    const relX = Math.max(
                      0,
                      Math.min(1, (e.clientX - mmRect.left) / scale / Math.max(1, mmRect.width / scale)),
                    );
                    const relY = Math.max(
                      0,
                      Math.min(1, (e.clientY - mmRect.top) / scale / Math.max(1, mmRect.height / scale)),
                    );
                    const targetStageX = vbX + relX * vbW;
                    const targetStageY = vbY + relY * vbH;
                    pauseSpotlightAutoPlay();
                    const z = zoomRef.current;
                    animateCameraTo(
                      {
                        x: Math.round(viewW / 2 - targetStageX * z),
                        y: Math.round(viewH / 2 - targetStageY * z),
                      },
                      z,
                    );
                  }}
                  onPointerMove={(e) => {
                    const drag = minimapDragRef.current;
                    if (!drag || drag.pointerId !== e.pointerId) return;
                    drag.moved = true;
                    cancelCameraAnim();
                    pauseSpotlightAutoPlay();
                    const scale = drag.scale;
                    const relX = Math.max(
                      0,
                      Math.min(1, (e.clientX - drag.mmLeft) / scale / Math.max(1, drag.mmWidth / scale)),
                    );
                    const relY = Math.max(
                      0,
                      Math.min(1, (e.clientY - drag.mmTop) / scale / Math.max(1, drag.mmHeight / scale)),
                    );
                    const targetStageX = drag.vbX + relX * drag.vbW;
                    const targetStageY = drag.vbY + relY * drag.vbH;
                    const z = zoomRef.current;
                    const nextPan = {
                      x: Math.round(drag.viewW / 2 - targetStageX * z),
                      y: Math.round(drag.viewH / 2 - targetStageY * z),
                    };
                    panRef.current = nextPan;
                    syncCanvasStageDom(nextPan, z);
                  }}
                  onPointerUp={(e) => {
                    const drag = minimapDragRef.current;
                    if (!drag || drag.pointerId !== e.pointerId) return;
                    minimapDragRef.current = null;
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                    if (drag.moved) {
                      setPan({ ...panRef.current });
                    }
                  }}
                  onPointerCancel={(e) => {
                    const drag = minimapDragRef.current;
                    if (!drag || drag.pointerId !== e.pointerId) return;
                    minimapDragRef.current = null;
                    releaseSafePointerCapture(e.currentTarget, e.pointerId);
                    if (drag.moved) {
                      setPan({ ...panRef.current });
                    }
                  }}
                  onLostPointerCapture={(e) => {
                    const drag = minimapDragRef.current;
                    if (!drag || drag.pointerId !== e.pointerId) return;
                    minimapDragRef.current = null;
                    if (drag.moved) {
                      setPan({ ...panRef.current });
                    }
                  }}
                >
                  <svg viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`} preserveAspectRatio="xMidYMid meet">
                    {cards.map((c) => {
                      if (layout.hiddenByCollapse.has(c.id)) return null;
                      const pos = layout.positions.get(c.id);
                      if (!pos) return null;
                      const h = layout.heights.get(String(c.id)) ?? NODE_HEIGHT;
                      return (
                        <rect
                          key={c.id}
                          x={pos.x}
                          y={pos.y}
                          width={NODE_WIDTH}
                          height={h}
                          rx={18}
                          fill={colorHex(c.color)}
                          opacity={selectedId === c.id ? 1 : 0.72}
                        />
                      );
                    })}
                    {cw > 0 && ch > 0 && (
                      <rect
                        ref={minimapViewportRectRef}
                        className="mn-minimap-viewport"
                        x={0}
                        y={0}
                        width={1}
                        height={1}
                        vectorEffect="non-scaling-stroke"
                        style={{
                          strokeWidth: 1.75,
                          transformOrigin: '0 0',
                          transform: `translate3d(${vpX}px, ${vpY}px, 0) scale(${Math.max(1, vpW)}, ${Math.max(1, vpH)})`,
                        }}
                      />
                    )}
                  </svg>
                  <span className="mn-minimap-badge">
                    <Compass size={10} />
                    <span>{cards.length}</span>
                  </span>
                </div>
              );
            })()}

          <svg
            ref={marqueeElRef}
            className="mn-marquee-box"
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            aria-hidden="true"
            style={{ display: 'none' }}
          >
            <rect x={0} y={0} width={1} height={1} vectorEffect="non-scaling-stroke" />
          </svg>

          {/* Floating Multi-Select Batch Action Bar */}
          {effectiveBatchIds.length >= 2 && (
            <div
              className="mn-batch-bar"
              data-mindmap-batch-bar="true"
              role="toolbar"
              aria-label={lt('Batch actions', '多选批量操作')}
            >
              <strong className="mn-batch-count">
                {effectiveBatchIds.length} {lt('selected', '已选')}
              </strong>
              <span className="mn-batch-swatches">
                {MN_SCHEMA_COLORS.slice(0, 8).map((c) => {
                  const lbl = localizedColorLabel(c, isZh);
                  return (
                    <button
                      key={c}
                      type="button"
                      className="mn-batch-dot"
                      style={{ background: colorHex(c) }}
                      disabled={busy}
                      title={lbl}
                      aria-label={lbl}
                      onClick={() => handleBatchColor(c)}
                    />
                  );
                })}
              </span>
              <button
                type="button"
                className="mn-btn mn-btn-ghost"
                data-batch-merge="true"
                disabled={busy}
                onClick={handleBatchMerge}
              >
                <GitMerge size={13} />
                <span>{lt('Merge', '合并卡片')}</span>
              </button>
              <button
                type="button"
                className="mn-btn mn-btn-ghost"
                data-batch-summary="true"
                disabled={busy}
                onClick={handleBatchSummary}
              >
                <Sparkles size={13} />
                <span>{lt('Summary', '生成概要')}</span>
              </button>
              <button
                type="button"
                className="mn-btn mn-btn-ghost"
                data-batch-frame="true"
                disabled={busy}
                onClick={handleBatchFrame}
              >
                <Frame size={13} />
                <span>{lt('Frame', '分组外框')}</span>
              </button>
              <button
                type="button"
                className="mn-btn mn-primary"
                data-batch-to-fsrs="true"
                disabled={busy}
                title={lt(
                  'Instantly turn selected nodes & their full subtrees into FSRS spaced-repetition flashcards',
                  '一键将框选子树直接转为 FSRS 记忆闪卡并加入复习队列',
                )}
                onClick={() => void handleConvertSubtreeToFsrs([...effectiveBatchIds])}
              >
                <Layers size={13} />
                <span>{lt('To FSRS Cards', '转 FSRS 闪卡')}</span>
              </button>
              <button
                type="button"
                className="mn-btn mn-btn-ghost"
                data-batch-to-notebook="true"
                disabled={busy}
                title={lt(
                  'Convert selected nodes & subtrees into a structured Mission Notebook outline page',
                  '一键将框选子树导出为结构化 Mission Notebook 大纲页面',
                )}
                onClick={() => void handleConvertSubtreeToNotebook([...effectiveBatchIds])}
              >
                <NotebookText size={13} />
                <span>{lt('To Notebook', '转 Notebook 大纲')}</span>
              </button>
              {onAskAgentCards && readyEmployees.length > 0 && (
                <>
                  <button
                    type="button"
                    className="mn-btn mn-primary"
                    data-batch-ai-cluster="true"
                    disabled={busy}
                    title={lt('Let AI Team synthesize a parent theme & cluster selected cards', '由 AI 团队提炼主题并聚类合并所选卡片')}
                    onClick={(e) =>
                      onAskAgentCards({
                        action: 'mindmap.cluster',
                        cardIds: [...effectiveBatchIds],
                        employeeId: ctxBotId || readyEmployees[0]?.id,
                        openComposer: true,
                        anchorRect: e.currentTarget.getBoundingClientRect(),
                      })
                    }
                  >
                    <Sparkles size={13} />
                    <span>{lt('AI Cluster', 'AI 聚类合并')}</span>
                  </button>
                  <button
                    type="button"
                    className="mn-btn mn-btn-ghost"
                    data-batch-ai-cloze="true"
                    disabled={busy}
                    title={lt('Generate FSRS Cloze flashcards for selected cards', '为选中卡片批量生成 FSRS 挖空复习闪卡')}
                    onClick={(e) =>
                      onAskAgentCards({
                        action: 'mindmap.cloze',
                        cardIds: [...effectiveBatchIds],
                        employeeId: ctxBotId || readyEmployees[0]?.id,
                        openComposer: true,
                        anchorRect: e.currentTarget.getBoundingClientRect(),
                      })
                    }
                  >
                    <Sparkles size={13} />
                    <span>{lt('AI Cloze', 'AI 批量挖空')}</span>
                  </button>
                </>
              )}
              {batchTagOpen ? (
                <span className="mn-batch-tag-form">
                  <input
                    value={batchTagInput}
                    autoFocus
                    placeholder={lt('Tag…', '标签名…')}
                    onChange={(e) => setBatchTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        handleBatchAddTag();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setBatchTagOpen(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="mn-btn mn-primary"
                    disabled={busy || !batchTagInput.trim()}
                    onClick={handleBatchAddTag}
                  >
                    <Plus size={12} />
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="mn-btn mn-btn-ghost"
                  disabled={busy}
                  onClick={() => setBatchTagOpen(true)}
                >
                  <Tag size={13} />
                  <span>{lt('Tag', '加标签')}</span>
                </button>
              )}
              <button
                type="button"
                className="mn-btn mn-danger"
                disabled={busy}
                onClick={handleBatchDelete}
              >
                <Trash2 size={13} />
                <span>{lt('Delete', '删除')}</span>
              </button>
              <button
                type="button"
                className="mn-icon-btn"
                aria-label={lt('Clear selection', '取消多选')}
                title={lt('Clear selection (Esc)', '取消多选 (Esc)')}
                onClick={() => setSelectedIds([])}
              >
                <X size={14} />
              </button>
            </div>
          )}
        </div>

        {inspectorOpen && selectedCard && effectiveBatchIds.length < 2 && (() => {
          const inspectorSetId = setId;
          const inspectorCardId = String(selectedCard.id);
          return (
            <CardInspectorDrawer
              key={`${inspectorSetId}:${inspectorCardId}`}
              workspace={workspace}
              studySet={studySet}
              card={selectedCard}
              allCards={cards}
              colorMap={colorMap}
              busy={busy}
              onClose={() => setInspectorOpen(false)}
              onSelectCard={(card) => selectCard(card, false)}
              onJumpToSource={(c, preferredDomain, partId) => {
                if (partId) {
                  const partCard = buildInspectorExcerptPartCard(c, partId);
                  onJumpToSource?.(partCard ?? c, 'document');
                  return;
                }
                onJumpToSource?.(c, preferredDomain ?? 'document');
              }}
              onMoveToRoot={(cid) => moveCard(cid, null, undefined, inspectorSetId)}
              onDeleteCard={() => removeCardById(inspectorCardId, inspectorSetId)}
              onMutateStudy={(label, method, params, targetSetId) =>
                mutateStudy(label, method, params, targetSetId || inspectorSetId)
              }
              employees={readyEmployees}
              onAskAgent={
                onAskAgentCards
                  ? ({ action, card, employeeId, anchorRect }) =>
                      onAskAgentCards({
                        action,
                        cardIds: [String(card.id)],
                        employeeId,
                        openComposer: true,
                        anchorRect,
                      })
                  : undefined
              }
            />
          );
        })()}
      </div>
    </div>
    );
  };

  const renderOutline = () => {
    const outlineSetId = setId;
    return (
      <div className="mn-outline-host" role="tabpanel">
        <StudyOutlineView
          key={outlineSetId}
          studySetId={outlineSetId}
          cards={cards}
          documents={studyDocs}
          selectedId={selectedId}
          colorMap={colorMap}
          busy={busy}
          onSelectCard={(card) => selectCard(card, false)}
          onJumpToSource={(card) => onJumpToSource?.(card, 'document')}
          onToggleCollapse={toggleCollapse}
          onAddNote={(parentId) => addNote(parentId, undefined, false, outlineSetId)}
          onUpdateCard={(cardId, patch, targetSetId) => {
            void mutateStudy(
              lt('Update card', '更新卡片'),
              'study.card.update',
              {
                cardId,
                ...patch,
              },
              targetSetId || outlineSetId,
            );
          }}
          onMoveCard={(cardId, parentId, index, targetSetId) => {
            void mutateStudy(
              lt('Reorder outline', '调整大纲层级'),
              'study.card.move',
              {
                cardId,
                parentId,
                ...(typeof index === 'number' ? { index } : {}),
              },
              targetSetId || outlineSetId,
            );
          }}
          onRemoveCard={(cardId, targetSetId) =>
            removeCardById(cardId, targetSetId || outlineSetId)
          }
          onImportOutlineText={async (text: string, parentId?: string, targetSetId?: string) => {
            const reqSetId = targetSetId || outlineSetId;
            const res = await mutateStudy(
              lt('Import outline', '导入结构化大纲'),
              'study.mindmap.outline.import',
              {
                text,
                ...(parentId ? { parentId } : {}),
              },
              reqSetId,
            );
            if (!res && setIdRef.current === reqSetId) {
              throw new Error(lt('Failed to import outline.', '导入大纲失败。'));
            }
          }}
        />
      </div>
    );
  };

  const isListFiltered = Boolean(query.trim() || colorFilter || docFilter);

  const renderList = () => (
    <div className="mn-list" role="tabpanel">
      <div className="mn-list-toolbar">
        <label className="mn-search">
          <Icon name="search" />
          <input
            value={query}
            placeholder={lt('Search cards…', '搜索卡片…')}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="mn-icon-btn"
              aria-label={lt('Clear search', '清除搜索')}
              onClick={() => setQuery('')}
            >
              <X size={12} />
            </button>
          )}
        </label>
        <select
          className="mn-color-filter"
          value={colorFilter}
          onChange={(event) => setColorFilter(event.target.value)}
          aria-label={lt('Filter by color', '按颜色筛选')}
        >
          <option value="">{lt('All colors', '全部颜色')}</option>
          {MN_SCHEMA_COLORS.map((color) => (
            <option key={color} value={color}>
              {localizedColorLabel(color, isZh)}
            </option>
          ))}
        </select>
        {studyDocs.length > 1 && (
          <select
            className="mn-color-filter"
            value={docFilter}
            onChange={(event) => setDocFilter(event.target.value)}
            aria-label={lt('Filter by document', '按文档筛选')}
          >
            <option value="">{lt('All documents', '全部文档')}</option>
            {studyDocs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title || d.path}
              </option>
            ))}
          </select>
        )}
        <small className="mn-list-count">
          {visibleCards.length} {lt('cards', '张卡片')}
        </small>
      </div>
      <div className="mn-card-grid">
        {visibleCards.map((card) => {
          const page = cardPage(card);
          const tags = cardTags(card);
          const excerpt = cardExcerpt(card, 360);
          const thumbUrl =
            card?.image && typeof card?.imageAsset === 'string' && card.imageAsset
              ? buildReaderAssetUrl(workspace, card.imageAsset, card.updatedAt)
              : '';
          return (
            <article
              key={card.id}
              tabIndex={0}
              className={`mn-list-card${selectedId === card.id ? ' is-selected' : ''}`}
              onClick={() => selectCard(card)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
                  e.preventDefault();
                  selectCard(card);
                }
              }}
            >
              <span className="mn-node-accent" style={{ background: colorHex(card.color) }} />
              <header>
                <strong>{card.title || lt('Untitled', '未命名')}</strong>
                {page !== null && (
                  <button
                    type="button"
                    className="mn-source"
                    onClick={(event) => {
                      event.stopPropagation();
                      onJumpToSource?.(card, 'document');
                    }}
                  >
                    <span>P.{page}</span>
                    <ArrowUpRight size={10} />
                  </button>
                )}
              </header>
              {thumbUrl && (
                <div className="mn-node-thumb">
                  <img
                    src={thumbUrl}
                    alt={card.title || lt('Excerpt', '摘录截图')}
                    loading="lazy"
                  />
                </div>
              )}
              {excerpt && <p className="mn-list-text">{excerpt}</p>}
              {tags.length > 0 && (
                <div className="mn-tags">
                  {tags.map((tag) => (
                    <span className="mn-tag" key={tag}>
                      {tag}
                    </span>
                  ))}
                </div>
              )}
              {noteDraftId === card.id ? (
                <div className="mn-inline-note" onClick={(event) => event.stopPropagation()}>
                  <textarea
                    rows={3}
                    value={noteDraft}
                    autoFocus
                    onChange={(event) => setNoteDraft(event.target.value)}
                  />
                  <div className="mn-inline-note-actions">
                    <button
                      type="button"
                      className="mn-btn mn-primary"
                      disabled={busy}
                      onClick={() => saveNoteInline(card)}
                    >
                      {lt('Save note', '保存备注')}
                    </button>
                    <button
                      type="button"
                      className="mn-btn mn-btn-ghost"
                      onClick={() => {
                        setNoteDraftId(null);
                        setNoteDraft('');
                      }}
                    >
                      {lt('Cancel', '取消')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mn-card-note">
                  {card.note ? (
                    <p>{card.note}</p>
                  ) : (
                    <small>{lt('No note yet.', '暂无备注。')}</small>
                  )}
                  <button
                    type="button"
                    className="mn-link-btn"
                    onClick={(event) => {
                      event.stopPropagation();
                      noteDraftSetIdRef.current = setId;
                      setNoteDraftId(card.id);
                      setNoteDraft(typeof card.note === 'string' ? card.note : '');
                    }}
                  >
                    {lt('Edit note', '编辑备注')}
                  </button>
                </div>
              )}
            </article>
          );
        })}
        {visibleCards.length === 0 && (
          <p className="mn-empty-hint">
            {isListFiltered
              ? lt('No cards match this filter.', '没有卡片符合当前筛选。')
              : lt(
                  'No cards in this Study Set yet — excerpt from a document or add a Root Note in Mind Map.',
                  '当前学习集暂无卡片——可从文献摘录或在脑图中新建根节点。',
                )}
          </p>
        )}
      </div>
    </div>
  );

  const renderReview = () => {
    const dueNow = Math.max(0, Number(studySet?.review?.due ?? queue?.due ?? 0) || 0);
    const totalSession = Math.max(1, reviewCards.length);
    const progressPct = Math.min(100, Math.round((reviewIndex / totalSession) * 100));
    const clozeRaw = typeof reviewCard?.review?.cloze === 'string' ? reviewCard.review.cloze : '';
    const parsedCloze = clozeRaw ? parseClozeText(clozeRaw) : null;
    const clozeSegments = parsedCloze?.hasCloze
      ? buildClozeSegments(parsedCloze, {
          revealAll: revealed,
          revealedGroups: new Set(peekedClozeGroups),
        })
      : null;
    const reviewImageUrl =
      reviewCard?.image && typeof reviewCard?.imageAsset === 'string' && reviewCard.imageAsset
        ? buildReaderAssetUrl(workspace, reviewCard.imageAsset, reviewCard.updatedAt)
        : '';
    const reviewMasks: Array<{ x: number; y: number; width: number; height: number }> =
      Array.isArray(reviewCard?.review?.occlusions) ? reviewCard.review.occlusions : [];
    const recallPct =
      typeof reviewStats?.recallRate === 'number'
        ? `${Math.round(reviewStats.recallRate * 100)}%`
        : null;

    return (
      <div ref={reviewScrollerRef} className="mn-review" role="tabpanel">
        <div className="mn-review-toolbar">
          <div className="mn-review-summary">
            <span>
              {queueLoading
                ? lt('Loading review queue…', '正在加载复习队列…')
                : dueNow === 1
                  ? lt('1 card due', '1 张待复习卡片')
                  : lt(`${dueNow} cards due`, `${dueNow} 张待复习卡片`)}
            </span>
            {reviewStats && (
              <span className="mn-review-stats-pill" data-review-stats="true">
                {lt('Deck', '卡组')} {reviewStats.cards}
                {reviewStats.reviews > 0
                  ? ` · ${lt('Reviews', '已刷')} ${reviewStats.reviews}`
                  : ''}
                {recallPct ? ` · ${lt('Recall', '记忆率')} ${recallPct}` : ''}
              </span>
            )}
          </div>
          <div className="mn-review-toolbar-actions">
            {canUndoGrade && reviewIndex > 0 && (
              <button
                type="button"
                className="mn-btn mn-btn-ghost"
                disabled={busy}
                onClick={undoLastGrade}
              >
                <Undo2 size={13} />
                <span>{lt('Undo Rating', '撤销评分')}</span>
              </button>
            )}
            <button
              type="button"
              aria-pressed={practiceAll}
              className={`mn-btn${practiceAll ? ' is-active' : ''}`}
              onClick={() => setPracticeAll((value) => !value)}
            >
              {practiceAll
                ? lt('Practice All: On', '全卡练习：开')
                : lt('Practice All Cards', '练习全部卡片')}
            </button>
          </div>
        </div>

        {reviewCards.length > 0 && reviewCard && (
          <div
            className="mn-review-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={totalSession}
            aria-valuenow={reviewIndex}
          >
            <span style={{ width: `${progressPct}%` }} />
          </div>
        )}

        {queueLoading && sessionDeckIds === null ? (
          <div className="mn-review-empty" role="status">
            <Icon name="loading" />
            <strong>{lt('Preparing FSRS deck…', '正在准备 FSRS 复习队列…')}</strong>
          </div>
        ) : reviewCards.length === 0 ? (
          <div className="mn-review-empty">
            <Icon name="checklist" />
            <strong>{lt('All caught up', '全部复习完成')}</strong>
            <p>
              {lt(
                'No cards are due right now. Practice every card at any time.',
                '当前没有到期的卡片。可随时练习全部卡片。',
              )}
            </p>
            {!practiceAll && cards.length > 0 && (
              <button
                type="button"
                className="mn-btn mn-primary"
                onClick={() => setPracticeAll(true)}
              >
                {lt('Practice All Cards', '练习全部卡片')}
              </button>
            )}
          </div>
        ) : reviewCard ? (
          <article key={`${reviewCard.id}-${reviewIndex}`} className={`mn-flashcard${revealed ? ' is-revealed' : ''}`}>
            <header className="mn-flash-head">
              <span className="mn-flash-head-meta">
                <span>
                  {reviewIndex + 1} / {reviewCards.length}
                </span>
                {reviewStreak >= 2 && (
                  <span className="mn-review-streak" data-review-streak="true">
                    <Flame size={11} />
                    <span>{lt(`${reviewStreak} streak`, `连胜 ${reviewStreak}`)}</span>
                  </span>
                )}
              </span>
              {cardPage(reviewCard) !== null && (
                <button
                  type="button"
                  className="mn-source"
                  onClick={() => onJumpToSource?.(reviewCard, 'document')}
                >
                  <span>P.{cardPage(reviewCard)}</span>
                  <ArrowUpRight size={10} />
                </button>
              )}
            </header>
            <div className="mn-flash-front">
              <strong>{reviewCard.title || lt('Untitled', '未命名')}</strong>

              {/* Interactive Cloze Deletion Passage */}
              {clozeSegments ? (
                <p className="mn-cloze-passage" data-cloze-passage="true">
                  {clozeSegments.map((seg, idx) =>
                    seg.kind === 'text' ? (
                      <span key={idx}>{seg.text}</span>
                    ) : seg.revealed ? (
                      <mark key={idx} className="mn-cloze-revealed">
                        {seg.answer}
                      </mark>
                    ) : (
                      <button
                        key={idx}
                        type="button"
                        className="mn-cloze-blank"
                        aria-label={lt('Peek blank', '揭晓填空')}
                        title={lt('Click to peek blank', '点击揭晓该填空')}
                        onClick={() =>
                          setPeekedClozeGroups((prev) =>
                            prev.includes(seg.group) ? prev : [...prev, seg.group],
                          )
                        }
                      >
                        [{seg.hint || '…'}]
                      </button>
                    ),
                  )}
                </p>
              ) : (
                !revealed && cardExcerpt(reviewCard, 180) && <p>{cardExcerpt(reviewCard, 180)}</p>
              )}

              {/* Front-side Margin Comments */}
              {Array.isArray(reviewCard.comments) &&
                reviewCard.comments
                  .filter(
                    (c: any) =>
                      !c?.deletedAt && (c?.reviewSide === 'front' || c?.reviewSide === 'both'),
                  )
                  .map((c: any) => (
                    <blockquote key={c.id} className="mn-flash-comment">
                      {c.text}
                    </blockquote>
                  ))}

              {/* Excerpt Image + Interactive Image Occlusion Masks (1:1 stage-aligned!) */}
              {reviewImageUrl && (
                <div className="mn-flash-image-wrap" data-flash-image="true">
                  <div className="mn-flash-image-stage">
                    <img
                      src={reviewImageUrl}
                      alt={reviewCard.title || lt('Excerpt snapshot', '摘录截图')}
                      draggable={false}
                    />
                    {reviewMasks.map((mask, idx) => {
                      const maskShown = revealed || peekedMaskIndices.includes(idx);
                      return (
                        <button
                          key={idx}
                          type="button"
                          data-flash-mask={idx}
                          aria-label={
                            maskShown
                              ? lt(`Mask ${idx + 1} revealed`, `遮挡区域 ${idx + 1} 已揭晓`)
                              : lt(`Peek mask ${idx + 1}`, `揭晓遮挡区域 ${idx + 1}`)
                          }
                          className={`mn-flash-mask${maskShown ? ' is-revealed' : ''}`}
                          style={{
                            left: `${mask.x * 100}%`,
                            top: `${mask.y * 100}%`,
                            width: `${mask.width * 100}%`,
                            height: `${mask.height * 100}%`,
                          }}
                          title={
                            maskShown
                              ? lt('Revealed', '已揭晓')
                              : lt('Click to peek masked area', '点击揭晓遮挡区域')
                          }
                          onClick={() =>
                            setPeekedMaskIndices((prev) =>
                              prev.includes(idx) ? prev : [...prev, idx],
                            )
                          }
                        >
                          {!maskShown && <span>? #{idx + 1}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            {!revealed ? (
              <button
                type="button"
                className="mn-btn mn-primary mn-show-answer"
                onClick={() => setRevealed(true)}
              >
                {lt('Show Answer (Space)', '显示答案 (空格)')}
              </button>
            ) : (
              <>
                <div className="mn-flash-back">
                  {!clozeSegments && (reviewCard.editedText || reviewCard.text) && (
                    <p>{reviewCard.editedText || reviewCard.text}</p>
                  )}
                  {reviewCard.note && <blockquote>{reviewCard.note}</blockquote>}
                  {Array.isArray(reviewCard.comments) &&
                    reviewCard.comments
                      .filter(
                        (c: any) =>
                          !c?.deletedAt &&
                          (c?.reviewSide === 'back' ||
                            c?.reviewSide === 'both' ||
                            !c?.reviewSide),
                      )
                      .map((c: any) => (
                        <blockquote key={c.id} className="mn-flash-comment">
                          {c.text}
                        </blockquote>
                      ))}
                  {cardTags(reviewCard).length > 0 && (
                    <div className="mn-tags">
                      {cardTags(reviewCard).map((tag) => (
                        <span className="mn-tag" key={tag}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="mn-ratings">
                  {RATINGS.map((rating, idx) => (
                    <button
                      key={rating}
                      type="button"
                      className={`mn-rating mn-rating-${rating}`}
                      disabled={busy}
                      onClick={() => gradeCard(rating)}
                    >
                      <strong>
                        {idx + 1}. {lt(RATING_TEXT[rating][0], RATING_TEXT[rating][1])}
                      </strong>
                      <small>{formatDue(preview?.[rating]) || '—'}</small>
                    </button>
                  ))}
                </div>
              </>
            )}
          </article>
        ) : (
          <div className="mn-review-empty">
            <Icon name="check" />
            <strong>{lt('Review complete', '复习完成')}</strong>
            <p>{lt('You reviewed every card in this session.', '你已完成本次会话的全部卡片。')}</p>
            <button
              type="button"
              className="mn-btn mn-primary"
              onClick={() => {
                setPracticeAll(false);
                setReviewRestartNonce((n) => n + 1);
              }}
            >
              {lt('Start over', '重新开始')}
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderEmpty = () => (
    <section className="mn-empty">
      <Icon name="graph" className="mn-empty-art" />
      <h2>{lt('Mind Map & Flashcards', '脑图与闪卡')}</h2>
      <p>
        {lt(
          'Pick an existing study set to open its mind map, card outline and FSRS review deck — or create a new one.',
          '选择一个现有学习集以打开脑图、大纲、卡片列表与 FSRS 复习卡组，或新建一个学习集。',
        )}
      </p>
      {studySets.length > 0 && (
        <div className="mn-empty-sets">
          {studySets.map((set) => (
            <button
              key={set.id}
              type="button"
              className="mn-empty-set"
              onClick={() => onSwitchStudySet(set.id)}
            >
              <strong>{set.title}</strong>
              <small>
                {typeof set.cardCount === 'number'
                  ? `${set.cardCount} ${lt('cards', '张卡片')}`
                  : ''}
                {typeof set.documentCount === 'number'
                  ? ` · ${set.documentCount} ${lt('docs', '文档')}`
                  : ''}
              </small>
            </button>
          ))}
        </div>
      )}
      <form className="mn-create-form" onSubmit={onSubmitNewSet}>
        <label className="mn-field">
          <span>{lt('Study set name', '学习集名称')}</span>
          <input
            ref={emptyTitleRef}
            name="title"
            value={newTitle}
            placeholder={lt('e.g. Cell Biology', '例如：细胞生物学')}
            onChange={(event) => setNewTitle(event.target.value)}
          />
        </label>
        <label className="mn-field">
          <span>{lt('Description', '描述')}</span>
          <textarea
            name="description"
            rows={2}
            value={newDescription}
            onChange={(event) => setNewDescription(event.target.value)}
          />
        </label>
        <button type="submit" className="mn-btn mn-primary" disabled={busy || !newTitle.trim()}>
          {lt('Create study set', '创建学习集')}
        </button>
      </form>
    </section>
  );

  return (
    <div className="mn-pane" aria-busy={busy || undefined}>
      <header className="mn-header">
        <div className="mn-header-main">
          {studySet ? (
            <>
              {studySets.length > 1 ? (
                <div className="mn-title-row" style={{ minWidth: 0 }}>
                  <label className="mn-set-select" title={lt('Switch study set', '切换学习集')}>
                    <Icon name="book" />
                    <select
                      id="study-title"
                      value={studySet.id}
                      onChange={(event) => {
                        if (event.target.value) onSwitchStudySet(event.target.value);
                      }}
                      aria-label={lt('Study set', '学习集')}
                    >
                      {studySets.map((set) => (
                        <option key={set.id} value={set.id}>
                          {set.title}
                          {typeof set.cardCount === 'number' ? ` · ${set.cardCount}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    id="study-edit-set"
                    className="mn-icon-btn"
                    title={lt('Edit study set', '编辑学习集')}
                    aria-label={lt('Edit study set', '编辑学习集')}
                    onClick={() => {
                      editingSetIdRef.current = String(studySet.id);
                      setSetTitle(typeof studySet.title === 'string' ? studySet.title : '');
                      setSetDescription(
                        typeof studySet.description === 'string' ? studySet.description : '',
                      );
                      setShowEditSet(true);
                    }}
                  >
                    <Icon name="edit" />
                  </button>
                </div>
              ) : (
                <div className="mn-title-row" style={{ minWidth: 0 }}>
                  <strong id="study-title" title={studySet.title}>
                    {studySet.title}
                  </strong>
                  <button
                    type="button"
                    id="study-edit-set"
                    className="mn-icon-btn"
                    title={lt('Edit study set', '编辑学习集')}
                    aria-label={lt('Edit study set', '编辑学习集')}
                    onClick={() => {
                      editingSetIdRef.current = String(studySet.id);
                      setSetTitle(typeof studySet.title === 'string' ? studySet.title : '');
                      setSetDescription(
                        typeof studySet.description === 'string' ? studySet.description : '',
                      );
                      setShowEditSet(true);
                    }}
                  >
                    <Icon name="edit" />
                  </button>
                </div>
              )}
              <button
                type="button"
                className="mn-icon-btn"
                title={lt('New Study Set', '新建学习集')}
                aria-label={lt('New Study Set', '新建学习集')}
                onClick={onStartNewSet}
              >
                <Icon name="add" />
              </button>
            </>
          ) : (
            <>
              <label className="mn-set-select">
                <Icon name="book" />
                <select
                  value=""
                  onChange={(event) => {
                    if (event.target.value) onSwitchStudySet(event.target.value);
                  }}
                  aria-label={lt('Study set', '学习集')}
                >
                  <option value="">{lt('Select Study Set…', '选择学习集…')}</option>
                  {studySets.map((set) => (
                    <option key={set.id} value={set.id}>
                      {set.title}
                      {typeof set.cardCount === 'number' ? ` · ${set.cardCount}` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="mn-btn mn-btn-ghost" onClick={onStartNewSet}>
                <Icon name="add" />
                <span>{lt('New Study Set', '新建学习集')}</span>
              </button>
            </>
          )}
        </div>
        {studySet && renderSubModes()}
      </header>

      {error && (
        <div className="mn-error" role="alert">
          <Icon name="warning" />
          <span>{error}</span>
          <button
            type="button"
            className="mn-icon-btn"
            onClick={() => setError('')}
            aria-label={lt('Dismiss', '关闭')}
          >
            <Icon name="close" />
          </button>
        </div>
      )}

      {!studySet && renderEmpty()}
      {studySet && subMode === 'map' && renderMap()}
      {studySet && subMode === 'outline' && renderOutline()}
      {studySet && subMode === 'list' && renderList()}
      {studySet && subMode === 'review' && renderReview()}

      {studySet && showNewSet && (
        <NewStudySetPopover
          busy={busy}
          newTitle={newTitle}
          newDescription={newDescription}
          onChangeTitle={setNewTitle}
          onChangeDescription={setNewDescription}
          onClose={() => setShowNewSet(false)}
          onSubmit={onSubmitNewSet}
        />
      )}

      {studySet && showEditSet && (
        <EditStudySetDialog
          busy={busy}
          setTitle={setTitle}
          setDescription={setDescription}
          onChangeTitle={setSetTitle}
          onChangeDescription={setSetDescription}
          onClose={() => setShowEditSet(false)}
          onSave={saveStudySet}
        />
      )}

      {active &&
        contextMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const ctxCard = contextMenu.cardId ? cardById.get(contextMenu.cardId) : null;
            const ctxChildCount = ctxCard ? (layout.childCounts.get(String(ctxCard.id)) ?? 0) : 0;
            return (
              <div
                ref={contextMenuRef}
                className="mn-context-menu"
                data-mn-context-menu="true"
                role="menu"
                style={{ left: contextMenu.x, top: contextMenu.y }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                {ctxCard ? (
                  <>
                    <div className="mn-ctx-colors" role="group" aria-label={lt('Node color', '节点颜色')}>
                      {MN_QUICK_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          className={`mn-ctx-dot${ctxCard.color === c ? ' is-active' : ''}`}
                          style={{ background: colorHex(c) }}
                          title={localizedColorLabel(c, isZh)}
                          onClick={() => {
                            setContextMenu(null);
                            void mutateStudy(lt('Recolor card', '修改节点颜色'), 'study.card.update', {
                              cardId: ctxCard.id,
                              color: c,
                            });
                          }}
                        />
                      ))}
                    </div>
                    <div className="mn-ctx-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="add-child"
                      onClick={() => {
                        setContextMenu(null);
                        addNote(String(ctxCard.id), undefined, true);
                      }}
                    >
                      <Plus size={13} />
                      <span>{lt('Add Child Node', '添加子节点')}</span>
                      <kbd>Tab</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="add-sibling"
                      onClick={() => {
                        setContextMenu(null);
                        addNote(ctxCard.parentId || String(ctxCard.id), undefined, true);
                      }}
                    >
                      <Plus size={13} />
                      <span>{lt('Add Sibling Node', '添加同级节点')}</span>
                      <kbd>↵</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="rename"
                      onClick={() => {
                        setContextMenu(null);
                        inlineEditSetIdRef.current = setId;
                        setInlineEditId(String(ctxCard.id));
                      }}
                    >
                      <Pencil size={13} />
                      <span>{lt('Rename Inline', '内联重命名')}</span>
                      <kbd>F2</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="inspect"
                      onClick={() => {
                        setContextMenu(null);
                        selectCard(ctxCard, false);
                        setInspectorOpen(true);
                      }}
                    >
                      <SlidersHorizontal size={13} />
                      <span>{lt('Card Details & Properties', '卡片详情与属性')}</span>
                      <kbd>⌘I</kbd>
                    </button>
                    {onAskAgentCards && readyEmployees.length > 0 && (
                      <>
                        <div className="mn-ctx-sep" />
                        <div className="mn-ctx-ai-head">
                          <span>✨ {lt('AI Team', 'AI 团队协作')}</span>
                          <div className="mn-ctx-ai-bots">
                            {readyEmployees.slice(0, 4).map((emp) => (
                              <button
                                key={emp.id}
                                type="button"
                                className={`mn-ctx-bot-dot${emp.id === (ctxBotId || readyEmployees[0]?.id) ? ' is-active' : ''}`}
                                title={emp.title}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCtxBotId(emp.id);
                                  saveLastBotId(emp.id);
                                }}
                              >
                                <EmployeePortrait employeeId={emp.id} avatar={emp.avatar} color={emp.color} />
                              </button>
                            ))}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="menuitem"
                          data-ctx-action="ai-expand"
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setContextMenu(null);
                            onAskAgentCards({
                              action: 'mindmap.expand',
                              cardIds: [String(ctxCard.id)],
                              employeeId: ctxBotId || readyEmployees[0]?.id,
                              openComposer: false,
                              anchorRect: rect,
                            });
                          }}
                        >
                          <Sparkles size={13} />
                          <span>{lt('AI Expand Sub-branches', 'AI 扩展子分支')}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          data-ctx-action="ai-cloze"
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setContextMenu(null);
                            onAskAgentCards({
                              action: 'mindmap.cloze',
                              cardIds: [String(ctxCard.id)],
                              employeeId: ctxBotId || readyEmployees[0]?.id,
                              openComposer: false,
                              anchorRect: rect,
                            });
                          }}
                        >
                          <Sparkles size={13} />
                          <span>{lt('AI Generate Cloze Card', 'AI 一键生成挖空闪卡')}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          data-ctx-action="ai-critique"
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setContextMenu(null);
                            onAskAgentCards({
                              action: 'mindmap.critique',
                              cardIds: [String(ctxCard.id)],
                              employeeId: ctxBotId || readyEmployees[0]?.id,
                              openComposer: false,
                              anchorRect: rect,
                            });
                          }}
                        >
                          <Sparkles size={13} />
                          <span>{lt('AI Critical Review', 'AI 批判审视')}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          data-ctx-action="ai-ask"
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setContextMenu(null);
                            onAskAgentCards({
                              action: 'mindmap.expand',
                              cardIds: [String(ctxCard.id)],
                              employeeId: ctxBotId || readyEmployees[0]?.id,
                              openComposer: true,
                              anchorRect: rect,
                            });
                          }}
                        >
                          <MessageSquare size={13} />
                          <span>{lt('Ask Specific Bot…', '指定员工提问 / 定制…')}</span>
                        </button>
                      </>
                    )}
                    <div className="mn-ctx-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="select-subtree"
                      onClick={() => {
                        const subIds = collectSubtreeCardIds(cards, [String(ctxCard.id)]);
                        setContextMenu(null);
                        if (subIds.length >= 2) {
                          setSelectedIds(subIds);
                          setSelectedId(String(ctxCard.id));
                        } else {
                          selectCard(ctxCard, false);
                        }
                      }}
                    >
                      <ListTree size={13} />
                      <span>{lt('Select Entire Subtree', '选中整棵子树')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="subtree-to-fsrs"
                      onClick={() => {
                        const id = String(ctxCard.id);
                        setContextMenu(null);
                        void handleConvertSubtreeToFsrs([id]);
                      }}
                    >
                      <Layers size={13} />
                      <span>{lt('Subtree → FSRS Flashcards', '子树一键转 FSRS 闪卡')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="subtree-to-notebook"
                      onClick={() => {
                        const id = String(ctxCard.id);
                        setContextMenu(null);
                        void handleConvertSubtreeToNotebook([id]);
                      }}
                    >
                      <NotebookText size={13} />
                      <span>{lt('Subtree → Notebook Outline', '子树一键转 Notebook 大纲')}</span>
                    </button>
                    <div className="mn-ctx-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="spotlight"
                      onClick={() => startSpotlightTour(String(ctxCard.id))}
                    >
                      <Compass size={13} />
                      <span>{lt('Spotlight Tour This Branch', '从此分支开启聚光巡航')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="pitch"
                      onClick={() => startPitchMode(String(ctxCard.id))}
                    >
                      <Presentation size={13} />
                      <span>{lt('Pitch from This Branch', '从此分支启动演示')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="focus"
                      onClick={() => {
                        const id = String(ctxCard.id);
                        setContextMenu(null);
                        pendingFitAfterLayoutRef.current = true;
                        setFocusRootId((cur) => (cur === id ? null : id));
                      }}
                    >
                      <Focus size={13} />
                      <span>
                        {focusRootId === String(ctxCard.id)
                          ? lt('Show Full Map', '退出分支聚焦')
                          : lt('Focus / Hoist Branch', '聚焦此分支')}
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="boundary"
                      onClick={() => {
                        setContextMenu(null);
                        void mutateStudy(lt('Add boundary', '添加分组外框'), 'study.mindmap.decoration.set', {
                          kind: ctxCard.parentId ? 'boundary' : 'zone',
                          cardIds: [String(ctxCard.id)],
                          style: { title: lt('Group', '分组'), color: colorHex(ctxCard.color) },
                        });
                      }}
                    >
                      <Frame size={13} />
                      <span>{lt('Wrap in Boundary', '添加分组外框')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-ctx-action="link"
                      onClick={() => {
                        setContextMenu(null);
                        setLinkingFromId(String(ctxCard.id));
                      }}
                    >
                      <Link2 size={13} />
                      <span>{lt('Link to Another Node', '绘制关联连线')}</span>
                    </button>
                    {ctxCard.source && (
                      <button
                        type="button"
                        role="menuitem"
                        data-ctx-action="jump-source"
                        onClick={() => {
                          setContextMenu(null);
                          onJumpToSource?.(ctxCard, 'document');
                        }}
                      >
                        <ArrowUpRight size={13} />
                        <span>{lt('Jump to PDF Source', '定位文献原文')}</span>
                      </button>
                    )}
                    {ctxChildCount > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        data-ctx-action="collapse"
                        onClick={() => {
                          setContextMenu(null);
                          toggleCollapse(ctxCard);
                        }}
                      >
                        <ListTree size={13} />
                        <span>
                          {ctxCard.collapsed ? lt('Expand Subtree', '展开子分支') : lt('Collapse Subtree', '折叠子分支')}
                        </span>
                      </button>
                    )}
                    <div className="mn-ctx-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="is-danger"
                      data-ctx-action="delete"
                      onClick={() => {
                        setContextMenu(null);
                        removeCardById(String(ctxCard.id));
                      }}
                    >
                      <Trash2 size={13} />
                      <span>{lt('Delete Node', '删除节点')}</span>
                      <kbd>⌫</kbd>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const { canvasX, canvasY } = contextMenu;
                        setContextMenu(null);
                        addNote(undefined, { x: canvasX, y: canvasY }, true);
                      }}
                    >
                      <Plus size={13} />
                      <span>{lt('New Root Node Here', '在此新建根节点')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextMenu(null);
                        resetAutoLayout();
                      }}
                    >
                      <Sparkles size={13} />
                      <span>{lt('Auto Layout', '自动整理布局')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextMenu(null);
                        fitToView();
                      }}
                    >
                      <Compass size={13} />
                      <span>{lt('Fit to View', '适配视图')}</span>
                    </button>
                    {cards.length > 0 && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => startSpotlightTour(focusRootId)}
                        >
                          <Compass size={13} />
                          <span>{lt('Start Spotlight Tour', '启动画布聚光巡航')}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => startPitchMode(focusRootId)}
                        >
                          <Presentation size={13} />
                          <span>{lt('Start Pitch Presentation', '启动幻灯片演示')}</span>
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            );
          })(),
          libraryPortalRoot(canvasRef.current),
        )}

      {active &&
        pitchOpen &&
        pitchSlides.length > 0 &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const safeIdx = Math.min(pitchIndex, pitchSlides.length - 1);
            const slide = pitchSlides[safeIdx];
            const progress = Math.round(((safeIdx + 1) / pitchSlides.length) * 100);
            const slideExcerpt = slide.card ? cardExcerpt(slide.card, 420) : '';
            const slideParsed = slide.card ? parseNotionNote(slide.card.note) : null;
            const slideImg =
              slide.card?.image && typeof slide.card?.imageAsset === 'string' && slide.card.imageAsset
                ? buildReaderAssetUrl(workspace, slide.card.imageAsset, slide.card.updatedAt)
                : '';
            return (
              <div
                className={`mn-pitch-overlay${pitchDark ? ' is-theater' : ' is-keynote'}`}
                data-mindmap-pitch-overlay="true"
                role="dialog"
                aria-modal="true"
                aria-label={lt('Mind Map Pitch Presentation', '思维导图演说模式')}
                style={{ ['--pitch-accent' as string]: slide.accent }}
              >
                <header className="mn-pitch-topbar">
                  <div className="mn-pitch-brand">
                    <Presentation size={15} />
                    <strong>{studySet?.title || lt('Pitch Mode', '演说模式')}</strong>
                    <span className="mn-pitch-counter" data-pitch-counter="true">
                      {safeIdx + 1} / {pitchSlides.length}
                    </span>
                  </div>
                  <div className="mn-pitch-actions">
                    <button
                      type="button"
                      className="mn-pitch-tool"
                      onClick={() => setPitchDark((d) => !d)}
                      title={pitchDark ? lt('Switch to Light Keynote', '切换浅色简约主题') : lt('Switch to Dark Theater', '切换暗夜剧场主题')}
                    >
                      {pitchDark ? <Sun size={14} /> : <Moon size={14} />}
                      <span>{pitchDark ? lt('Keynote', '浅色') : lt('Theater', '暗夜')}</span>
                    </button>
                    <button
                      type="button"
                      className="mn-pitch-tool is-close"
                      data-pitch-close="true"
                      onClick={() => setPitchOpen(false)}
                    >
                      <X size={14} />
                      <span>{lt('Exit (Esc)', '退出 (Esc)')}</span>
                    </button>
                  </div>
                </header>

                <main className="mn-pitch-stage" key={`${slide.id}-${safeIdx}`}>
                  {slide.breadcrumb.length > 0 && (
                    <div className="mn-pitch-crumb">
                      {slide.breadcrumb.join('  ›  ')}
                    </div>
                  )}
                  <h1 className="mn-pitch-title">
                    {slide.card && topicSymbolEmoji(slide.card?.mindmap?.symbol) && (
                      <span className="mn-pitch-symbol">{topicSymbolEmoji(slide.card?.mindmap?.symbol)}</span>
                    )}
                    <span>{slide.title}</span>
                  </h1>
                  {slide.subtitle && <p className="mn-pitch-subtitle">{slide.subtitle}</p>}
                  {slideExcerpt && <blockquote className="mn-pitch-quote">{slideExcerpt}</blockquote>}
                  {slideImg && (
                    <div className="mn-pitch-media">
                      <img src={slideImg} alt={slide.title} />
                    </div>
                  )}
                  {slideParsed && (slideParsed.todos.length > 0 || slideParsed.plainPreview) && (
                    <div className="mn-pitch-notes">
                      {slideParsed.plainPreview && <p>{slideParsed.plainPreview}</p>}
                      {slideParsed.todos.length > 0 && (
                        <ul>
                          {slideParsed.todos.slice(0, 6).map((t) => (
                            <li key={t.lineIndex} className={t.checked ? 'is-done' : ''}>
                              <span>{t.checked ? '✓' : '○'}</span>
                              <span>{t.text}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                  {slide.children.length > 0 && (
                    <div className="mn-pitch-cards" data-pitch-children="true">
                      {slide.children.map((child: any, ci: number) => {
                        const childSlideIdx = pitchSlides.findIndex((s) => s.id === String(child.id));
                        return (
                          <button
                            key={child.id}
                            type="button"
                            className="mn-pitch-card"
                            style={{
                              borderTopColor: colorHex(child.color),
                              animationDelay: `${Math.min(ci, 6) * 45}ms`,
                            }}
                            onClick={() => {
                              if (childSlideIdx >= 0) setPitchIndex(childSlideIdx);
                            }}
                          >
                            <span className="mn-pitch-card-num">0{ci + 1}</span>
                            <strong>{child.title || lt('Untitled', '未命名')}</strong>
                            {cardExcerpt(child, 96) && <small>{cardExcerpt(child, 96)}</small>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </main>

                <footer className="mn-pitch-footer">
                  <div className="mn-pitch-progress">
                    <span style={{ width: `${progress}%` }} />
                  </div>
                  <div className="mn-pitch-nav">
                    <button
                      type="button"
                      className="mn-pitch-nav-btn"
                      data-pitch-prev="true"
                      disabled={safeIdx <= 0}
                      onClick={() => setPitchIndex((i) => Math.max(0, i - 1))}
                    >
                      <ArrowLeft size={14} />
                      <span>{lt('Prev', '上一页')}</span>
                    </button>
                    <div className="mn-pitch-dots" aria-hidden="true">
                      {pitchSlides.slice(0, 14).map((s, idx) => (
                        <button
                          key={s.id}
                          type="button"
                          className={idx === safeIdx ? 'is-active' : ''}
                          onClick={() => setPitchIndex(idx)}
                          tabIndex={-1}
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      className="mn-pitch-nav-btn is-primary"
                      data-pitch-next="true"
                      disabled={safeIdx >= pitchSlides.length - 1}
                      onClick={() => setPitchIndex((i) => Math.min(pitchSlides.length - 1, i + 1))}
                    >
                      <span>{lt('Next', '下一页')}</span>
                      <ArrowRight size={14} />
                    </button>
                  </div>
                </footer>
              </div>
            );
          })(),
          libraryPortalRoot(canvasRef.current),
        )}
    </div>
  );
}
