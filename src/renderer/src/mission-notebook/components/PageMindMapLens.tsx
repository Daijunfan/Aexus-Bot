import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  ArrowUpRight,
  Columns2,
  Compass,
  Maximize2,
  Minimize2,
  Minus,
  Network,
  Plus,
  Rows2,
  Sparkles,
  X,
} from 'lucide-react';
import type { Page } from '../../../../shared/mission-notebook/types';
import { emitAmbientFeedback } from '../../chat/ambientFeedback';
import { motionAllowed } from '../../chat/surfaceMotion';
import { interfaceLanguage, useI18n } from '../../i18n';
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  clampZoom,
  computeMindMapEdges,
  computeMindMapLayout,
  easeOutQuint,
  getRootZoomScale,
  type LayoutStructure,
  type MindMapCardLike,
} from '../../library/mindmapLayout';
import {
  computeDotGridTransform,
  computeVisibleWorldRect,
  isEdgeInViewport,
  isRectInViewport,
} from '../../library/mindmapViewport';
import { resolveStudyColorHex } from '../../library/studyHelpers';
import {
  buildMissionPageMindMapTree,
  computeMissionOutlineFingerprint,
  jumpToStudyMindMap,
  materializePageToStudyMindMap,
  type MissionMindMapNode,
  type MissionMindMapTreeResult,
} from '../sendToStudyLibrary';
import { PageIcon } from '../ui';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export type MindMapLensLayoutMode = 'split-top' | 'split-side' | 'full';

export interface PageMindMapLensProps {
  page: Page;
  locked?: boolean;
  lensMode: MindMapLensLayoutMode;
  onChangeLensMode: (mode: MindMapLensLayoutMode) => void;
  onClose: () => void;
  scrollContainer: RefObject<HTMLDivElement | null>;
  onToggleChecklistBlock: (blockId: string) => void;
  targetBlockId?: string | null;
  targetBlockRequest?: number;
}

function ProgressRing({
  pct,
  done,
  total,
  accent,
}: {
  pct: number;
  done: number;
  total: number;
  accent: string;
}) {
  const r = 7;
  const c = 2 * Math.PI * r;
  const dashOffset = c - (Math.max(0, Math.min(100, pct)) / 100) * c;
  const complete = pct >= 100;
  return (
    <span
      className={`pml-progress-ring${complete ? ' is-complete' : ''}`}
      data-lens-progress-ring={`${done}/${total}`}
      title={mt(`${done}/${total} tasks completed (${pct}%)`, `已完成 ${done}/${total} 项待办 (${pct}%)`)}
    >
      <svg width={18} height={18} viewBox="0 0 18 18" aria-hidden="true">
        <circle className="pml-ring-track" cx={9} cy={9} r={r} fill="none" strokeWidth={2.2} />
        <circle
          className="pml-ring-fill"
          cx={9}
          cy={9}
          r={r}
          fill="none"
          stroke={complete ? '#10b981' : accent}
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 9 9)"
        />
      </svg>
      <em>
        {done}/{total}
      </em>
    </span>
  );
}

export const PageMindMapLens = memo(function PageMindMapLens({
  page,
  locked = false,
  lensMode,
  onChangeLensMode,
  onClose,
  scrollContainer,
  onToggleChecklistBlock,
  targetBlockId = null,
  targetBlockRequest = 0,
}: PageMindMapLensProps) {
  useI18n();
  const markerUid = useId().replace(/:/g, '');
  const [structure, setStructure] = useState<LayoutStructure>('balanced');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(0.88);
  const [pan, setPan] = useState({ x: 48, y: 36 });
  const [cullCamera, setCullCamera] = useState({ pan: { x: 48, y: 36 }, zoom: 0.88 });
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [lensHeight, setLensHeight] = useState(340);
  const [resizingHeight, setResizingHeight] = useState(false);
  const [materializing, setMaterializing] = useState(false);
  const [lastMaterialized, setLastMaterialized] = useState<{
    studySetId: string;
    rootCardId: string;
  } | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const gridLayerRef = useRef<HTMLDivElement | null>(null);
  const planeRef = useRef<HTMLDivElement | null>(null);
  const outlineTreeCacheRef = useRef<{ fingerprint: string; tree: MissionMindMapTreeResult } | null>(null);
  const heightResizerRef = useRef<HTMLDivElement | null>(null);
  const heightGuideRef = useRef<HTMLDivElement | null>(null);
  const zoomReadoutRef = useRef<HTMLButtonElement | null>(null);
  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const lastCullCameraRef = useRef({ x: pan.x, y: pan.y, zoom });
  const animRef = useRef(0);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    basePanX: number;
    basePanY: number;
    rootScale: number;
    moved: boolean;
  } | null>(null);
  const panRafRef = useRef(0);
  const heightDragRef = useRef<{ pointerId: number; startY: number; baseH: number; rootScale: number } | null>(null);
  const pendingHeightRef = useRef(lensHeight);
  const heightRafRef = useRef(0);
  const autoFittedPageIdRef = useRef<string>('');
  const lastTargetBlockReqRef = useRef<string>('');
  const lensFlashTimerRef = useRef<number | null>(null);
  const lensFlashElRef = useRef<HTMLElement | null>(null);
  const materializingRef = useRef(false);
  const mountedRef = useRef(true);
  const activePageIdRef = useRef(page.id);
  activePageIdRef.current = page.id;
  const revealOuterRafRef = useRef(0);
  const revealInnerRafRef = useRef(0);
  const refitAfterHeightRafRef = useRef(0);

  const cancelPendingLensRafs = useCallback(() => {
    if (revealOuterRafRef.current) {
      cancelAnimationFrame(revealOuterRafRef.current);
      revealOuterRafRef.current = 0;
    }
    if (revealInnerRafRef.current) {
      cancelAnimationFrame(revealInnerRafRef.current);
      revealInnerRafRef.current = 0;
    }
    if (refitAfterHeightRafRef.current) {
      cancelAnimationFrame(refitAfterHeightRafRef.current);
      refitAfterHeightRafRef.current = 0;
    }
  }, []);

  const clearLensFlashTimer = useCallback(() => {
    if (lensFlashTimerRef.current !== null) {
      window.clearTimeout(lensFlashTimerRef.current);
      lensFlashTimerRef.current = null;
    }
    if (lensFlashElRef.current?.isConnected && lensFlashElRef.current.dataset.lensFlash === 'true') {
      delete lensFlashElRef.current.dataset.lensFlash;
    }
    lensFlashElRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    panRef.current = pan;
    lastCullCameraRef.current = { x: pan.x, y: pan.y, zoom: zoomRef.current };
    setCullCamera({ pan, zoom: zoomRef.current });
  }, [pan]);

  useEffect(() => {
    zoomRef.current = zoom;
    lastCullCameraRef.current = { x: panRef.current.x, y: panRef.current.y, zoom };
    setCullCamera({ pan: panRef.current, zoom });
  }, [zoom]);

  useEffect(() => {
    pendingHeightRef.current = lensHeight;
  }, [lensHeight]);

  // Measure canvas viewport for bounding-box node & edge culling
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const updateSize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    updateSize();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(canvas);
      return () => ro.disconnect();
    }
    return undefined;
  }, [lensMode]);

  const deferredPage = useDeferredValue(page);
  const effectivePage = deferredPage.id === page.id ? deferredPage : page;
  const outlineFingerprint = useMemo(
    () => computeMissionOutlineFingerprint(effectivePage),
    [effectivePage],
  );
  const tree = useMemo(() => {
    const cached = outlineTreeCacheRef.current;
    if (cached && cached.fingerprint === outlineFingerprint) {
      return cached.tree;
    }
    const nextTree = buildMissionPageMindMapTree(effectivePage);
    outlineTreeCacheRef.current = { fingerprint: outlineFingerprint, tree: nextTree };
    return nextTree;
  }, [effectivePage, outlineFingerprint]);

  const cards = useMemo<Array<MindMapCardLike & { lensNode: MissionMindMapNode }>>(() => {
    return tree.flatNodes.map((node) => {
      const estimatedNote =
        node.excerpt || (node.todoTotal > 0 ? `${node.todoDone}/${node.todoTotal}` : '');
      return {
        id: node.id,
        parentId: node.parentId,
        collapsed: collapsedIds.has(node.id),
        color: node.color,
        title: node.title,
        text: node.title,
        note: estimatedNote,
        lensNode: node,
      };
    });
  }, [tree.flatNodes, collapsedIds]);

  const cardById = useMemo(() => {
    const map = new Map<string, MindMapCardLike & { lensNode: MissionMindMapNode }>();
    for (const c of cards) map.set(c.id, c);
    return map;
  }, [cards]);

  const measuredHeights = useMemo(() => {
    const h: Record<string, number> = {};
    for (const node of tree.flatNodes) {
      let est = node.kind === 'root' ? 62 : 52;
      if (node.title.length > 26) est += 18;
      if (node.excerpt) est += 22;
      if (node.todoTotal > 0 && node.kind !== 'checkListItem') est += 18;
      h[node.id] = est;
    }
    return h;
  }, [tree.flatNodes]);

  const layout = useMemo(
    () =>
      computeMindMapLayout({
        cards,
        cardById,
        draggedPositions: {},
        layoutStructure: structure,
        measuredHeights,
      }),
    [cards, cardById, structure, measuredHeights],
  );

  const visibleWorldRect = useMemo(
    () =>
      computeVisibleWorldRect(
        cullCamera.pan,
        cullCamera.zoom,
        viewportSize.width,
        viewportSize.height,
        320,
      ),
    [cullCamera.pan, cullCamera.zoom, viewportSize.width, viewportSize.height],
  );

  const compactLod = cullCamera.zoom < 0.45;

  const { visibleCards, visibleCardIdSet } = useMemo(() => {
    const list: Array<MindMapCardLike & { lensNode: MissionMindMapNode }> = [];
    const idSet = new Set<string>();
    for (const item of cards) {
      if (layout.hiddenByCollapse.has(item.id)) continue;
      const pos = layout.positions.get(item.id);
      if (!pos) continue;
      const h = layout.heights.get(item.id) ?? NODE_HEIGHT;
      if (
        item.lensNode.depth === 0 ||
        item.id === selectedId ||
        isRectInViewport(pos.x, pos.y, NODE_WIDTH, h, visibleWorldRect)
      ) {
        list.push(item);
        idSet.add(item.id);
      }
    }
    return { visibleCards: list, visibleCardIdSet: idSet };
  }, [cards, layout, selectedId, visibleWorldRect]);

  const edges = useMemo(() => {
    const raw: Array<{
      id: string;
      from: string;
      to: string;
      dashed?: boolean;
      color?: string;
      depth?: number;
    }> = [];
    for (const c of cards) {
      if (layout.hiddenByCollapse.has(c.id)) continue;
      if (!c.parentId) continue;
      const fromPos = layout.positions.get(c.parentId);
      const toPos = layout.positions.get(c.id);
      if (!fromPos || !toPos) continue;
      if (!visibleCardIdSet.has(c.id) && !visibleCardIdSet.has(c.parentId)) {
        const fromH = layout.heights.get(c.parentId) ?? NODE_HEIGHT;
        const toH = layout.heights.get(c.id) ?? NODE_HEIGHT;
        if (
          !isEdgeInViewport(
            fromPos.x + NODE_WIDTH * 0.5,
            fromPos.y + fromH * 0.5,
            toPos.x + NODE_WIDTH * 0.5,
            toPos.y + toH * 0.5,
            visibleWorldRect,
          )
        ) {
          continue;
        }
      }
      raw.push({
        id: `lens-edge-${c.id}`,
        from: c.parentId,
        to: c.id,
        color: resolveStudyColorHex(c.color),
        depth: layout.depths.get(c.id) ?? 1,
      });
    }
    return computeMindMapEdges(
      raw,
      layout.positions,
      layout.heights,
      structure,
      compactLod ? 'curve' : 'tapered',
    );
  }, [cards, compactLod, layout, structure, visibleCardIdSet, visibleWorldRect]);

  const syncStageDom = useCallback((nextPan: { x: number; y: number }, nextZoom: number) => {
    if (planeRef.current) {
      planeRef.current.style.transform = `translate3d(${nextPan.x}px, ${nextPan.y}px, 0) scale(${nextZoom})`;
    }
    if (gridLayerRef.current) {
      gridLayerRef.current.style.transform = computeDotGridTransform(nextPan.x, nextPan.y, nextZoom);
    }
    if (zoomReadoutRef.current) {
      zoomReadoutRef.current.textContent = `${Math.round(nextZoom * 100)}%`;
    }
    const last = lastCullCameraRef.current;
    if (
      Math.hypot(nextPan.x - last.x, nextPan.y - last.y) > 140 ||
      Math.abs(nextZoom - last.zoom) > 0.12
    ) {
      lastCullCameraRef.current = { x: nextPan.x, y: nextPan.y, zoom: nextZoom };
      setCullCamera({ pan: { ...nextPan }, zoom: nextZoom });
    }
  }, []);

  const animateCamera = useCallback(
    (targetPan: { x: number; y: number }, targetZoom: number) => {
      if (animRef.current) {
        cancelAnimationFrame(animRef.current);
        animRef.current = 0;
      }
      const cz = clampZoom(targetZoom);
      if (!motionAllowed()) {
        panRef.current = targetPan;
        zoomRef.current = cz;
        syncStageDom(targetPan, cz);
        setPan(targetPan);
        setZoom(cz);
        return;
      }
      const startPan = { ...panRef.current };
      const startZoom = zoomRef.current;
      const t0 = performance.now();
      const duration = 240;
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / duration);
        const e = easeOutQuint(p);
        const curPan = {
          x: startPan.x + (targetPan.x - startPan.x) * e,
          y: startPan.y + (targetPan.y - startPan.y) * e,
        };
        const curZoom = startZoom + (cz - startZoom) * e;
        panRef.current = curPan;
        zoomRef.current = curZoom;
        syncStageDom(curPan, curZoom);
        if (p < 1) {
          animRef.current = requestAnimationFrame(step);
        } else {
          animRef.current = 0;
          setPan(targetPan);
          setZoom(cz);
        }
      };
      animRef.current = requestAnimationFrame(step);
    },
    [syncStageDom],
  );

  const fitLensToView = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    const vw = canvas.clientWidth;
    const vh = canvas.clientHeight;
    if (vw <= 0 || vh <= 0) return false;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of cards) {
      if (layout.hiddenByCollapse.has(c.id)) continue;
      const pos = layout.positions.get(c.id);
      if (!pos) continue;
      const h = layout.heights.get(c.id) ?? NODE_HEIGHT;
      minX = Math.min(minX, pos.x);
      minY = Math.min(minY, pos.y);
      maxX = Math.max(maxX, pos.x + NODE_WIDTH);
      maxY = Math.max(maxY, pos.y + h);
    }
    if (!Number.isFinite(minX)) return false;
    const padX = 36;
    const padY = 28;
    const bw = Math.max(NODE_WIDTH, maxX - minX);
    const bh = Math.max(80, maxY - minY);
    const nextZoom = clampZoom(Math.min((vw - padX * 2) / bw, (vh - padY * 2) / bh, 1));
    const nextPan = {
      x: Math.round((vw - bw * nextZoom) / 2 - minX * nextZoom),
      y: Math.round((vh - bh * nextZoom) / 2 - minY * nextZoom),
    };
    animateCamera(nextPan, nextZoom);
    return true;
  }, [animateCamera, cards, layout]);

  // Reset collapsedIds, selectedId, materialized state & re-center viewport when switching page.id
  useEffect(() => {
    activePageIdRef.current = page.id;
    cancelPendingLensRafs();
    clearLensFlashTimer();
    setCollapsedIds(new Set());
    setSelectedId(null);
    setLastMaterialized(null);
    autoFittedPageIdRef.current = '';
    lastTargetBlockReqRef.current = '';
  }, [page.id, cancelPendingLensRafs, clearLensFlashTimer]);

  useEffect(() => {
    const key = `${page.id}:${lensMode}:${structure}`;
    if (autoFittedPageIdRef.current === key) return;
    const raf = requestAnimationFrame(() => {
      if (fitLensToView()) {
        autoFittedPageIdRef.current = key;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [page.id, lensMode, structure, fitLensToView]);

  // Highlight & reveal matching block:<blockId> node on external blockTarget navigation
  useEffect(() => {
    if (!targetBlockId) return;
    const reqKey = `${page.id}:${targetBlockId}:${targetBlockRequest}`;
    if (lastTargetBlockReqRef.current === reqKey) return;
    const expectedNodeId = `block:${targetBlockId}`;
    const matched =
      tree.nodeById.get(expectedNodeId) ??
      tree.flatNodes.find((n) => n.blockId === targetBlockId) ??
      null;
    if (!matched) return;
    lastTargetBlockReqRef.current = reqKey;

    setCollapsedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set(prev);
      let curParentId = matched.parentId;
      let guard = 0;
      while (curParentId && guard < 96) {
        guard += 1;
        if (next.delete(curParentId)) changed = true;
        curParentId = tree.nodeById.get(curParentId)?.parentId ?? null;
      }
      return changed ? next : prev;
    });
    setSelectedId(matched.id);

    const raf = requestAnimationFrame(() => {
      const canvas = canvasRef.current;
      const pos = layout.positions.get(matched.id);
      if (!canvas || !pos || canvas.clientWidth <= 0 || canvas.clientHeight <= 0) return;
      const z = zoomRef.current;
      const h = layout.heights.get(matched.id) ?? NODE_HEIGHT;
      const nextPan = {
        x: Math.round(canvas.clientWidth / 2 - (pos.x + NODE_WIDTH / 2) * z),
        y: Math.round(canvas.clientHeight / 2 - (pos.y + h / 2) * z),
      };
      animateCamera(nextPan, z);
    });
    return () => cancelAnimationFrame(raf);
  }, [targetBlockId, targetBlockRequest, page.id, tree, layout, animateCamera]);

  const abortPanDrag = useCallback(() => {
    const st = panDragRef.current;
    if (!st) return;
    panDragRef.current = null;
    if (panRafRef.current) {
      cancelAnimationFrame(panRafRef.current);
      panRafRef.current = 0;
    }
    const canvas = canvasRef.current;
    if (canvas) {
      try {
        if (canvas.hasPointerCapture(st.pointerId)) {
          canvas.releasePointerCapture(st.pointerId);
        }
      } catch {
        /* ignore */
      }
    }
    if (st.moved) {
      setIsPanning(false);
      setPan({ ...panRef.current });
    }
  }, []);

  const abortHeightDrag = useCallback(
    (refitAfter = false) => {
      const st = heightDragRef.current;
      if (!st) return;
      heightDragRef.current = null;
      if (heightRafRef.current) {
        cancelAnimationFrame(heightRafRef.current);
        heightRafRef.current = 0;
      }
      if (heightGuideRef.current) {
        heightGuideRef.current.style.display = 'none';
        heightGuideRef.current.style.transform = '';
      }
      setLensHeight(pendingHeightRef.current);
      const resizer = heightResizerRef.current;
      if (resizer) {
        try {
          if (resizer.hasPointerCapture(st.pointerId)) {
            resizer.releasePointerCapture(st.pointerId);
          }
        } catch {
          /* ignore */
        }
      }
      setResizingHeight(false);
      if (refitAfterHeightRafRef.current) {
        cancelAnimationFrame(refitAfterHeightRafRef.current);
        refitAfterHeightRafRef.current = 0;
      }
      if (refitAfter) {
        refitAfterHeightRafRef.current = requestAnimationFrame(() => {
          refitAfterHeightRafRef.current = 0;
          if (!mountedRef.current) return;
          fitLensToView();
        });
      }
    },
    [fitLensToView],
  );

  useEffect(() => {
    if (lensMode !== 'split-top' && heightDragRef.current) {
      abortHeightDrag(false);
    }
  }, [lensMode, abortHeightDrag]);

  useEffect(() => {
    const abortAll = () => {
      abortPanDrag();
      abortHeightDrag(false);
    };
    const onVisibility = () => {
      if (document.hidden) abortAll();
    };
    window.addEventListener('blur', abortAll);
    window.addEventListener('pointerup', abortAll);
    window.addEventListener('pointercancel', abortAll);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', abortAll);
      window.removeEventListener('pointerup', abortAll);
      window.removeEventListener('pointercancel', abortAll);
      document.removeEventListener('visibilitychange', onVisibility);
      abortAll();
      if (animRef.current) cancelAnimationFrame(animRef.current);
      cancelPendingLensRafs();
      clearLensFlashTimer();
    };
  }, [abortPanDrag, abortHeightDrag, cancelPendingLensRafs, clearLensFlashTimer]);

  // Wheel pan & trackpad pinch zoom inside Lens canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let commitTimer = 0;
    const commit = () => {
      commitTimer = 0;
      setPan({ ...panRef.current });
      setZoom(zoomRef.current);
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaX && !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      if (animRef.current) {
        cancelAnimationFrame(animRef.current);
        animRef.current = 0;
      }
      const rootScale = getRootZoomScale();
      if (event.ctrlKey || event.metaKey) {
        const rect = canvas.getBoundingClientRect();
        const ax = (event.clientX - rect.left) / rootScale;
        const ay = (event.clientY - rect.top) / rootScale;
        const prevZ = zoomRef.current;
        const nextZ = clampZoom(prevZ * Math.exp(-Math.max(-60, Math.min(60, event.deltaY)) * 0.0065));
        const scale = nextZ / prevZ;
        const nextPan = {
          x: ax - (ax - panRef.current.x) * scale,
          y: ay - (ay - panRef.current.y) * scale,
        };
        panRef.current = nextPan;
        zoomRef.current = nextZ;
        syncStageDom(nextPan, nextZ);
      } else {
        const nextPan = {
          x: panRef.current.x - event.deltaX / rootScale,
          y: panRef.current.y - event.deltaY / rootScale,
        };
        panRef.current = nextPan;
        syncStageDom(nextPan, zoomRef.current);
      }
      if (commitTimer) window.clearTimeout(commitTimer);
      commitTimer = window.setTimeout(commit, 120);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      if (commitTimer) window.clearTimeout(commitTimer);
    };
  }, [syncStageDom]);

  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    if ((event.target as HTMLElement).closest('.pml-node, .pml-hud')) return;
    if (animRef.current) {
      cancelAnimationFrame(animRef.current);
      animRef.current = 0;
    }
    panDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      basePanX: panRef.current.x,
      basePanY: panRef.current.y,
      rootScale: getRootZoomScale(),
      moved: false,
    };
  };

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const st = panDragRef.current;
    if (!st || st.pointerId !== event.pointerId) return;
    const scale = st.rootScale;
    const dx = (event.clientX - st.startX) / scale;
    const dy = (event.clientY - st.startY) / scale;
    if (!st.moved) {
      if (Math.hypot(dx, dy) < 3) return;
      st.moved = true;
      setIsPanning(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
    }
    const next = { x: st.basePanX + dx, y: st.basePanY + dy };
    panRef.current = next;
    if (!panRafRef.current) {
      panRafRef.current = requestAnimationFrame(() => {
        panRafRef.current = 0;
        syncStageDom(panRef.current, zoomRef.current);
      });
    }
  };

  const handleCanvasPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const st = panDragRef.current;
    if (!st || st.pointerId !== event.pointerId) return;
    abortPanDrag();
  };

  const scrollEditorToBlock = useCallback(
    (blockId: string | null) => {
      if (revealOuterRafRef.current) {
        cancelAnimationFrame(revealOuterRafRef.current);
        revealOuterRafRef.current = 0;
      }
      if (revealInnerRafRef.current) {
        cancelAnimationFrame(revealInnerRafRef.current);
        revealInnerRafRef.current = 0;
      }
      if (!blockId) {
        scrollContainer.current?.scrollTo({ top: 0, behavior: motionAllowed() ? 'smooth' : 'auto' });
        return;
      }
      if (lensMode === 'full') {
        onChangeLensMode('split-side');
      }
      const reveal = () => {
        if (!mountedRef.current) return;
        const host = scrollContainer.current ?? document;
        const el = host.querySelector<HTMLElement>(`[data-id="${CSS.escape(blockId)}"]`);
        if (!el) return;
        el.scrollIntoView({ behavior: motionAllowed() ? 'smooth' : 'auto', block: 'center' });
        if (lensFlashTimerRef.current !== null) {
          window.clearTimeout(lensFlashTimerRef.current);
          lensFlashTimerRef.current = null;
        }
        if (
          lensFlashElRef.current &&
          lensFlashElRef.current !== el &&
          lensFlashElRef.current.isConnected &&
          lensFlashElRef.current.dataset.lensFlash === 'true'
        ) {
          delete lensFlashElRef.current.dataset.lensFlash;
        }
        lensFlashElRef.current = el;
        el.dataset.lensFlash = 'true';
        lensFlashTimerRef.current = window.setTimeout(() => {
          lensFlashTimerRef.current = null;
          if (el.isConnected && el.dataset.lensFlash === 'true') {
            delete el.dataset.lensFlash;
          }
          if (lensFlashElRef.current === el) {
            lensFlashElRef.current = null;
          }
        }, 1600);
      };
      if (lensMode === 'full') {
        revealOuterRafRef.current = requestAnimationFrame(() => {
          revealOuterRafRef.current = 0;
          if (!mountedRef.current) return;
          revealInnerRafRef.current = requestAnimationFrame(() => {
            revealInnerRafRef.current = 0;
            if (!mountedRef.current) return;
            reveal();
          });
        });
      } else {
        reveal();
      }
    },
    [lensMode, onChangeLensMode, scrollContainer],
  );

  const toggleCollapseNode = useCallback((nodeId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const handleMaterialize = async () => {
    if (materializingRef.current) return;
    materializingRef.current = true;
    const sourcePageId = page.id;
    setMaterializing(true);
    try {
      const res = await materializePageToStudyMindMap(page);
      if (mountedRef.current && activePageIdRef.current === sourcePageId) {
        setLastMaterialized({ studySetId: res.studySetId, rootCardId: res.rootCardId });
      }
      emitAmbientFeedback({
        source: 'mission',
        tone: 'success',
        icon: 'sparkle',
        label: mt(
          `Materialized ${res.cardCount} MindMap nodes into Study Library`,
          `已将 ${res.cardCount} 个层级节点沉淀为精读脑图集`,
        ),
        detail: res.title,
        durationMs: 6500,
        action: {
          label: mt('Open in Study Studio', '打开精读脑图工作台'),
          onClick: () => {
            void jumpToStudyMindMap(res.studySetId, res.rootCardId);
          },
        },
      });
    } catch (err) {
      emitAmbientFeedback({
        source: 'mission',
        tone: 'error',
        icon: 'warning',
        label: err instanceof Error ? err.message : String(err),
      });
    } finally {
      materializingRef.current = false;
      if (mountedRef.current) {
        setMaterializing(false);
      }
    }
  };



  return (
    <section
      className={`pml-shell is-mode-${lensMode}${resizingHeight ? ' is-resizing' : ''}`}
      data-page-mindmap-lens="true"
      data-lens-mode={lensMode}
      style={lensMode === 'split-top' ? { height: lensHeight } : undefined}
      aria-label={mt('Live MindMap Lens', '实时思维导图透视窗')}
    >
      <header className="pml-toolbar">
        <div className="pml-toolbar-left">
          <span className="pml-badge">
            <Network size={13} />
            <strong>{mt('Live MindMap Lens', '脑图透视')}</strong>
          </span>
          <span className="pml-stat-pill">
            {mt(`${tree.flatNodes.length} nodes`, `${tree.flatNodes.length} 节点`)}
          </span>
          {tree.root.todoTotal > 0 && (
            <ProgressRing
              pct={tree.root.todoPct}
              done={tree.root.todoDone}
              total={tree.root.todoTotal}
              accent="#2563eb"
            />
          )}
        </div>

        <div className="pml-toolbar-right">
          <div className="pml-seg" role="group" aria-label={mt('Map structure', '导图结构')}>
            {(
              [
                ['balanced', mt('Balanced', '左右均衡')],
                ['mindmap', mt('Horizontal', '水平展开')],
                ['org', mt('Org', '纵向树图')],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-lens-structure={id}
                className={structure === id ? 'is-active' : ''}
                onClick={() => setStructure(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="pml-seg" role="group" aria-label={mt('Lens layout', '透视窗布局')}>
            <button
              type="button"
              data-lens-layout="split-top"
              className={lensMode === 'split-top' ? 'is-active' : ''}
              title={mt('Top MindMap + Bottom Editor', '上脑图 + 下正文对照')}
              onClick={() => onChangeLensMode('split-top')}
            >
              <Rows2 size={12} />
            </button>
            <button
              type="button"
              data-lens-layout="split-side"
              className={lensMode === 'split-side' ? 'is-active' : ''}
              title={mt('Left MindMap + Right Editor', '左脑图 + 右正文双栏对照')}
              onClick={() => onChangeLensMode('split-side')}
            >
              <Columns2 size={12} />
            </button>
            <button
              type="button"
              data-lens-layout="full"
              className={lensMode === 'full' ? 'is-active' : ''}
              title={
                lensMode === 'full'
                  ? mt('Exit full height', '退出全高透视')
                  : mt('Full-height MindMap Lens', '展开全高思维导图透视')
              }
              onClick={() => onChangeLensMode(lensMode === 'full' ? 'split-top' : 'full')}
            >
              {lensMode === 'full' ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            </button>
          </div>

          {lastMaterialized && (
            <button
              type="button"
              className="pml-open-study-btn"
              data-lens-open-study="true"
              onClick={() =>
                void jumpToStudyMindMap(lastMaterialized.studySetId, lastMaterialized.rootCardId)
              }
            >
              <span>{mt('Open in Library', '打开精读脑图')}</span>
              <ArrowUpRight size={12} />
            </button>
          )}

          <button
            type="button"
            className="pml-materialize-btn"
            data-lens-materialize-btn="true"
            disabled={materializing}
            onClick={() => void handleMaterialize()}
            title={mt(
              'Materialize this page hierarchy into a traceable Study Library MindMap',
              '将当前 Notion 页面层级树、待办与溯源锚点一键沉淀为精读脑图集',
            )}
          >
            <Sparkles size={12} />
            <span>
              {materializing
                ? mt('Saving…', '沉淀中…')
                : mt('To Study MindMap', '沉淀为精读脑图')}
            </span>
          </button>

          <button
            type="button"
            className="pml-close-btn"
            data-lens-close="true"
            onClick={onClose}
            aria-label={mt('Close MindMap Lens', '关闭脑图透视')}
            title={mt('Close MindMap Lens', '关闭脑图透视')}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <div
        ref={canvasRef}
        className={`pml-canvas${isPanning ? ' is-panning' : ''}`}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasPointerUp}
        onLostPointerCapture={() => abortPanDrag()}
      >
        <div
          ref={gridLayerRef}
          className="pml-grid"
          style={{ transform: computeDotGridTransform(pan.x, pan.y, zoom) }}
          aria-hidden="true"
        />
        <div
          ref={planeRef}
          className="pml-plane"
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          }}
        >
          <svg className="pml-edges" width={layout.width} height={layout.height} aria-hidden="true">
            <defs>
              <marker
                id={`pml-arrow-${markerUid}`}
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
            {edges.map((edge) =>
              edge.taperPath ? (
                <path
                  key={edge.id}
                  d={edge.taperPath}
                  className="pml-edge-taper"
                  fill={edge.color || 'var(--accent)'}
                />
              ) : (
                <path
                  key={edge.id}
                  d={edge.d}
                  className="pml-edge"
                  style={edge.color ? { stroke: edge.color, strokeWidth: edge.strokeWidth } : undefined}
                />
              ),
            )}
          </svg>

          {visibleCards.map((item) => {
            const pos = layout.positions.get(item.id);
            if (!pos) return null;
            const node = item.lensNode;
            const accent = resolveStudyColorHex(node.color);
            const isSelected = selectedId === node.id;
            const childCount = layout.childCounts.get(node.id) ?? 0;
            const hiddenCount = layout.hiddenCounts.get(node.id) ?? 0;
            const isCollapsed = collapsedIds.has(node.id);

            return (
              <div
                key={node.id}
                className={`pml-node is-kind-${node.kind}${node.depth === 0 ? ' is-root' : ''}${isSelected ? ' is-selected' : ''}${node.kind === 'checkListItem' && node.checked ? ' is-checked' : ''}`}
                data-lens-node-id={node.id}
                data-lens-block-id={node.blockId ?? undefined}
                style={{
                  width: NODE_WIDTH,
                  transform: `translate3d(${Math.round(pos.x)}px, ${Math.round(pos.y)}px, 0)`,
                  ['--pml-accent' as string]: accent,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedId(node.id);
                  scrollEditorToBlock(node.blockId);
                }}
              >
                <span className="pml-node-bar" style={{ background: accent }} aria-hidden="true" />
                <div className="pml-node-head">
                  {node.kind === 'root' && node.icon && (
                    <span className="pml-node-icon">
                      <PageIcon icon={node.icon} size={15} />
                    </span>
                  )}
                  {node.kind === 'heading' && node.headingLevel && (
                    <span className="pml-heading-tag">H{node.headingLevel}</span>
                  )}
                  {node.kind === 'checkListItem' && node.blockId && (
                    <input
                      type="checkbox"
                      className="pml-node-checkbox"
                      data-lens-todo-checkbox={node.blockId}
                      checked={Boolean(node.checked)}
                      disabled={locked}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => {
                        if (!locked && node.blockId) {
                          onToggleChecklistBlock(node.blockId);
                        }
                      }}
                    />
                  )}
                  <strong className="pml-node-title" title={node.quote || node.title}>
                    {node.title}
                  </strong>
                  {node.todoTotal > 0 && node.kind !== 'checkListItem' && (
                    <ProgressRing
                      pct={node.todoPct}
                      done={node.todoDone}
                      total={node.todoTotal}
                      accent={accent}
                    />
                  )}
                  {childCount > 0 && (
                    <button
                      type="button"
                      className="pml-collapse-btn"
                      data-lens-collapse={node.id}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleCollapseNode(node.id);
                      }}
                      title={
                        isCollapsed
                          ? mt('Expand sub-branches', '展开子分支')
                          : mt('Collapse sub-branches', '折叠子分支')
                      }
                    >
                      {isCollapsed ? `+${hiddenCount || childCount}` : '−'}
                    </button>
                  )}
                </div>
                {(!compactLod || isSelected || node.depth === 0) && node.excerpt && (
                  <p className="pml-node-excerpt">{node.excerpt}</p>
                )}
              </div>
            );
          })}
        </div>

        <div className="pml-hud" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => animateCamera(panRef.current, zoomRef.current - 0.14)}
            aria-label={mt('Zoom out', '缩小')}
            title={mt('Zoom out', '缩小')}
          >
            <Minus size={12} />
          </button>
          <button
            ref={zoomReadoutRef}
            type="button"
            className="pml-zoom-pct"
            onClick={() => animateCamera(panRef.current, 1)}
            title={mt('Reset zoom 100%', '重置 100% 缩放')}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => animateCamera(panRef.current, zoomRef.current + 0.14)}
            aria-label={mt('Zoom in', '放大')}
            title={mt('Zoom in', '放大')}
          >
            <Plus size={12} />
          </button>
          <span className="pml-hud-sep" aria-hidden="true" />
          <button
            type="button"
            data-lens-fit="true"
            onClick={fitLensToView}
            title={mt('Fit & center map', '一键自适应居中')}
            aria-label={mt('Fit & center map', '自适应居中')}
          >
            <Compass size={12} />
          </button>
        </div>
      </div>

      {lensMode === 'split-top' && (
        <div
          ref={heightResizerRef}
          className="pml-height-resizer"
          role="separator"
          aria-orientation="horizontal"
          title={mt('Drag to resize MindMap Lens height', '上下拖拽调节脑图透视窗高度')}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* ignore */
            }
            pendingHeightRef.current = lensHeight;
            heightDragRef.current = {
              pointerId: e.pointerId,
              startY: e.clientY,
              baseH: lensHeight,
              rootScale: getRootZoomScale(),
            };
            if (heightGuideRef.current) {
              heightGuideRef.current.style.display = 'block';
              heightGuideRef.current.style.transform = 'translate3d(0, 0, 0)';
            }
            setResizingHeight(true);
          }}
          onPointerMove={(e) => {
            const st = heightDragRef.current;
            if (!st || st.pointerId !== e.pointerId) return;
            const scale = st.rootScale;
            const nextH = Math.max(210, Math.min(680, st.baseH + (e.clientY - st.startY) / scale));
            pendingHeightRef.current = nextH;
            if (!heightRafRef.current) {
              heightRafRef.current = requestAnimationFrame(() => {
                heightRafRef.current = 0;
                const liveDrag = heightDragRef.current;
                const guide = heightGuideRef.current;
                if (liveDrag && guide) {
                  guide.style.transform = `translate3d(0, ${Math.round(pendingHeightRef.current - liveDrag.baseH)}px, 0)`;
                }
              });
            }
          }}
          onPointerUp={(e) => {
            if (!heightDragRef.current || heightDragRef.current.pointerId !== e.pointerId) return;
            abortHeightDrag(true);
          }}
          onPointerCancel={() => {
            abortHeightDrag(false);
          }}
          onLostPointerCapture={() => {
            abortHeightDrag(false);
          }}
        >
          <span />
          <div ref={heightGuideRef} className="pml-resize-guide" aria-hidden="true" style={{ display: 'none' }} />
        </div>
      )}
    </section>
  );
});
