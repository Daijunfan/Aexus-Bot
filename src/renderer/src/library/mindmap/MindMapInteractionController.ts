import {
  NODE_HEIGHT,
  NODE_WIDTH,
  sliceUtf16Safe,
  type MindMapLayoutResult,
} from '../mindmapLayout';
import type { DropZoneKind } from '../MindMapNode';

export interface Point2D {
  x: number;
  y: number;
}

export interface Rect2D {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DropTargetHit {
  cardId: string;
  zone: DropZoneKind;
}

export interface DragCandidate {
  cardId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MarqueeStartState {
  x: number;
  y: number;
  pointerId: number;
  canvasLeft: number;
  canvasTop: number;
  rootScale: number;
}

export interface PanningState {
  x: number;
  y: number;
  left: number;
  top: number;
  rootScale: number;
  pointerId: number;
  captured: boolean;
}

export interface PointerDragState {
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
  candidates: DragCandidate[];
  active: boolean;
  altHeld: boolean;
  dropTarget: DropTargetHit | null;
}

export interface LiveDragOffset {
  cardId: string;
  dx: number;
  dy: number;
}

export interface PendingDragOffset extends LiveDragOffset {
  hit: DropTargetHit | null;
}

export interface LinkCanvasMetrics {
  left: number;
  top: number;
  scale: number;
}

export type DragOutcome =
  | { kind: 'none' }
  | { kind: 'merge'; targetCardId: string; draggedCardId: string; title: string }
  | { kind: 'child'; draggedCardId: string; parentId: string }
  | { kind: 'reorder'; draggedCardId: string; parentId: string | null; insertIndex: number }
  | { kind: 'position-root'; draggedCardId: string; x: number; y: number }
  | { kind: 'detach-child'; draggedCardId: string; x: number; y: number };

const CANVAS_POINTER_IGNORE_SELECTORS = [
  '.mn-node',
  '.mn-toolbar',
  '.mn-batch-bar',
  '.mn-node-quickbar',
  '.mn-map-search',
  '.mn-facet-bar',
  '.mn-spotlight-hud',
  '.mn-focus-bar',
  '.mn-minimap',
  '.mn-minimap-toggle',
  '.mn-style-popover',
  '.mn-canvas-empty-hint',
  '.mn-decoration-remove',
] as const;

const CANVAS_DBLCLICK_IGNORE_SELECTORS = [
  '.mn-node',
  '.mn-toolbar',
  '.mn-batch-bar',
  '.mn-node-quickbar',
  '.mn-map-search',
  '.mn-facet-bar',
  '.mn-spotlight-hud',
  '.mn-focus-bar',
  '.mn-minimap',
  '.mn-style-popover',
  '.mn-canvas-empty-hint',
  '.mn-decoration-frame',
] as const;

const DROP_ZONE_CLASSES = [
  'is-drop-target',
  'is-drop-merge',
  'is-drop-before',
  'is-drop-after',
] as const;

export function shouldIgnoreCanvasPointerDown(
  target: HTMLElement | null,
  spaceHeld: boolean,
): boolean {
  if (!target || spaceHeld) return false;
  for (let i = 0; i < CANVAS_POINTER_IGNORE_SELECTORS.length; i += 1) {
    if (target.closest(CANVAS_POINTER_IGNORE_SELECTORS[i])) return true;
  }
  return false;
}

export function shouldIgnoreCanvasDoubleClick(target: HTMLElement | null): boolean {
  if (!target) return false;
  for (let i = 0; i < CANVAS_DBLCLICK_IGNORE_SELECTORS.length; i += 1) {
    if (target.closest(CANVAS_DBLCLICK_IGNORE_SELECTORS[i])) return true;
  }
  return false;
}

export function screenToCanvasPoint(
  clientX: number,
  clientY: number,
  canvasLeft: number,
  canvasTop: number,
  rootScale: number,
): Point2D {
  return {
    x: (clientX - canvasLeft) / rootScale,
    y: (clientY - canvasTop) / rootScale,
  };
}

export function canvasToStagePoint(
  canvasX: number,
  canvasY: number,
  pan: Point2D,
  zoom: number,
): Point2D {
  return {
    x: (canvasX - pan.x) / zoom,
    y: (canvasY - pan.y) / zoom,
  };
}

export function screenToStagePoint(
  clientX: number,
  clientY: number,
  canvasLeft: number,
  canvasTop: number,
  rootScale: number,
  pan: Point2D,
  zoom: number,
): Point2D {
  const c = screenToCanvasPoint(clientX, clientY, canvasLeft, canvasTop, rootScale);
  return canvasToStagePoint(c.x, c.y, pan, zoom);
}

export function computeMarqueeRect(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
): Rect2D {
  return {
    x: Math.min(startX, currentX),
    y: Math.min(startY, currentY),
    width: Math.abs(currentX - startX),
    height: Math.abs(currentY - startY),
  };
}

export function collectMarqueeHitIds(
  box: Rect2D,
  pan: Point2D,
  zoom: number,
  cards: any[],
  layout: Pick<MindMapLayoutResult, 'hiddenByCollapse' | 'positions' | 'heights'>,
): string[] {
  if (box.width <= 8 || box.height <= 8) return [];
  const stageMinX = (box.x - pan.x) / zoom;
  const stageMinY = (box.y - pan.y) / zoom;
  const stageMaxX = (box.x + box.width - pan.x) / zoom;
  const stageMaxY = (box.y + box.height - pan.y) / zoom;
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
  return hits;
}

export function findNonCollidingCanvasSpot(
  initialX: number,
  initialY: number,
  cards: any[],
  layout: Pick<MindMapLayoutResult, 'hiddenByCollapse' | 'positions' | 'heights'>,
): Point2D {
  const canvasX = initialX;
  let canvasY = initialY;
  for (let attempt = 0; attempt < 12; attempt += 1) {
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
  return { x: canvasX, y: canvasY };
}

export function buildDragCandidates(
  draggedId: string,
  cards: any[],
  layout: Pick<MindMapLayoutResult, 'hiddenByCollapse' | 'positions' | 'heights'>,
  isDescendantOf: (candidateId: string, ancestorId: string) => boolean,
): DragCandidate[] {
  const candidates: DragCandidate[] = [];
  for (const c of cards) {
    const cid = String(c.id);
    if (cid === draggedId || layout.hiddenByCollapse.has(cid)) continue;
    if (isDescendantOf(cid, draggedId)) continue;
    const pos = layout.positions.get(cid);
    if (!pos) continue;
    const h = layout.heights.get(cid) ?? NODE_HEIGHT;
    candidates.push({ cardId: cid, x: pos.x, y: pos.y, w: NODE_WIDTH, h });
  }
  return candidates;
}

export function hitTestCandidates(
  candidates: readonly DragCandidate[],
  stageX: number,
  stageY: number,
  altHeld: boolean,
): DropTargetHit | null {
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    if (
      stageX >= cand.x - 10 &&
      stageX <= cand.x + cand.w + 10 &&
      stageY >= cand.y - 8 &&
      stageY <= cand.y + cand.h + 8
    ) {
      if (altHeld) return { cardId: cand.cardId, zone: 'merge' };
      const relY = (stageY - cand.y) / Math.max(1, cand.h);
      return {
        cardId: cand.cardId,
        zone: relY < 0.24 ? 'before' : relY > 0.76 ? 'after' : 'child',
      };
    }
  }
  return null;
}

export function hitTestDropTargetInLayout(
  draggedId: string,
  stageX: number,
  stageY: number,
  altHeld: boolean,
  cards: any[],
  layout: Pick<MindMapLayoutResult, 'hiddenByCollapse' | 'positions' | 'heights'>,
  isDescendantOf: (candidateId: string, ancestorId: string) => boolean,
): DropTargetHit | null {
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
}

export function computeDragPreviewGeometry(
  targetPos: Point2D,
  targetHeight: number,
  draggedBasePos: Point2D,
  draggedHeight: number,
  dx: number,
  dy: number,
): { pathD: string; targetCenterX: number; targetCenterY: number; haloRadius: number } {
  const sx = targetPos.x + NODE_WIDTH / 2;
  const sy = targetPos.y + targetHeight / 2;
  const tx = draggedBasePos.x + dx + NODE_WIDTH / 2;
  const ty = draggedBasePos.y + dy + draggedHeight / 2;
  const mx = (sx + tx) / 2;
  return {
    pathD: `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`,
    targetCenterX: sx,
    targetCenterY: sy,
    haloRadius: Math.max(26, Math.min(44, targetHeight * 0.56)),
  };
}

export function computeLinkPreviewPath(
  srcPos: Point2D,
  srcHeight: number,
  cursorStage: Point2D,
): string {
  const x1 = srcPos.x + NODE_WIDTH / 2;
  const y1 = srcPos.y + srcHeight / 2;
  const x2 = cursorStage.x;
  const y2 = cursorStage.y;
  const mx = (x1 + x2) / 2;
  const my = Math.min(y1, y2) - 36;
  return `M ${x1} ${y1} Q ${mx} ${my}, ${x2} ${y2}`;
}

export function resolvePointerDragOutcome(params: {
  state: PointerDragState;
  clientX: number;
  clientY: number;
  pan: Point2D;
  zoom: number;
  liveCards: any[];
  liveCardById: Map<string, any>;
  fallbackMergeTitle: string;
}): DragOutcome {
  const { state, clientX, clientY, pan, zoom, liveCards, liveCardById, fallbackMergeTitle } = params;
  const hit = state.dropTarget;
  if (hit) {
    const targetCard = liveCardById.get(hit.cardId);
    if (!targetCard) return { kind: 'none' };
    if (hit.zone === 'merge') {
      return {
        kind: 'merge',
        targetCardId: hit.cardId,
        draggedCardId: state.cardId,
        title: sliceUtf16Safe(
          String(targetCard.title || state.card.title || fallbackMergeTitle),
          120,
        ),
      };
    }
    if (hit.zone === 'child') {
      return {
        kind: 'child',
        draggedCardId: state.cardId,
        parentId: hit.cardId,
      };
    }
    const nextParentId = targetCard.parentId ? String(targetCard.parentId) : null;
    const siblingsWithoutSelf = liveCards.filter(
      (c) =>
        (c.parentId ? String(c.parentId) : null) === nextParentId &&
        String(c.id) !== state.cardId,
    );
    const targetIdx = siblingsWithoutSelf.findIndex((c) => String(c.id) === hit.cardId);
    const insertIndex =
      targetIdx < 0
        ? siblingsWithoutSelf.length
        : hit.zone === 'before'
          ? targetIdx
          : targetIdx + 1;
    return {
      kind: 'reorder',
      draggedCardId: state.cardId,
      parentId: nextParentId,
      insertIndex,
    };
  }

  const nextX = Math.round(
    ((clientX - state.canvasLeft) / state.rootScale - state.offsetX - pan.x) / zoom,
  );
  const nextY = Math.round(
    ((clientY - state.canvasTop) / state.rootScale - state.offsetY - pan.y) / zoom,
  );
  if (!state.card.parentId) {
    return { kind: 'position-root', draggedCardId: state.cardId, x: nextX, y: nextY };
  }
  return { kind: 'detach-child', draggedCardId: state.cardId, x: nextX, y: nextY };
}

export function releaseSafePointerCapture(el: Element | null, pointerId: number): void {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {}
}

export function syncMarqueeOverlayDom(
  marqueeEl: SVGSVGElement | null,
  canvasEl: HTMLDivElement | null,
  box: Rect2D | null,
): void {
  if (!box) {
    if (marqueeEl) {
      marqueeEl.style.display = 'none';
      marqueeEl.style.transform = '';
    }
    canvasEl?.classList.remove('is-marquee');
    return;
  }
  canvasEl?.classList.add('is-marquee');
  if (marqueeEl) {
    marqueeEl.style.display = 'block';
    marqueeEl.style.transform = `translate3d(${box.x}px, ${box.y}px, 0) scale3d(${Math.max(1, box.width)}, ${Math.max(1, box.height)}, 1)`;
  }
}

export function hideLiveDragPreviewElements(
  pathEl: SVGPathElement | null,
  haloEl: SVGCircleElement | null,
): void {
  if (pathEl) {
    pathEl.style.display = 'none';
    pathEl.removeAttribute('d');
  }
  if (haloEl) {
    haloEl.style.display = 'none';
  }
}

export function updateLiveDragPreviewDom(params: {
  pathEl: SVGPathElement | null;
  haloEl: SVGCircleElement | null;
  targetPos: Point2D;
  targetHeight: number;
  draggedBasePos: Point2D;
  draggedHeight: number;
  dx: number;
  dy: number;
  zone: DropZoneKind;
}): void {
  const { pathEl, haloEl, targetPos, targetHeight, draggedBasePos, draggedHeight, dx, dy, zone } =
    params;
  if (!pathEl) return;
  const geom = computeDragPreviewGeometry(
    targetPos,
    targetHeight,
    draggedBasePos,
    draggedHeight,
    dx,
    dy,
  );
  pathEl.setAttribute('d', geom.pathD);
  pathEl.setAttribute(
    'class',
    zone === 'merge' ? 'mn-edge mn-edge-drag-preview is-merge' : 'mn-edge mn-edge-drag-preview',
  );
  pathEl.style.display = '';
  if (haloEl) {
    if (zone === 'merge') {
      haloEl.setAttribute('cx', String(geom.targetCenterX));
      haloEl.setAttribute('cy', String(geom.targetCenterY));
      haloEl.setAttribute('r', String(geom.haloRadius));
      haloEl.style.display = '';
    } else {
      haloEl.style.display = 'none';
    }
  }
}

export function hideLiveLinkPreviewElement(pathEl: SVGPathElement | null): void {
  if (pathEl) {
    pathEl.style.display = 'none';
    pathEl.removeAttribute('d');
  }
}

export function updateLiveLinkPreviewDom(
  pathEl: SVGPathElement | null,
  srcPos: Point2D | undefined,
  srcHeight: number,
  cursorStage: Point2D,
): void {
  if (!pathEl) return;
  if (!srcPos) {
    pathEl.style.display = 'none';
    return;
  }
  pathEl.setAttribute('d', computeLinkPreviewPath(srcPos, srcHeight, cursorStage));
  pathEl.style.display = '';
}

export function applyDropTargetClasses(params: {
  prev: DropTargetHit | null;
  next: DropTargetHit | null;
  dragActive: boolean;
  nodeEls: Map<string, HTMLDivElement>;
  canvasEl: HTMLDivElement | null;
  pillRef: { current: HTMLSpanElement | null };
  getZoneLabel: (zone: DropZoneKind) => string;
}): void {
  const { prev, next, dragActive, nodeEls, canvasEl, pillRef, getZoneLabel } = params;
  if (prev && (prev.cardId !== next?.cardId || prev.zone !== next?.zone)) {
    const prevEl = nodeEls.get(prev.cardId);
    if (prevEl) {
      prevEl.classList.remove(...DROP_ZONE_CLASSES);
      prevEl.removeAttribute('data-drop-target');
      prevEl.removeAttribute('data-drop-zone');
    }
    if (pillRef.current?.parentElement) {
      pillRef.current.remove();
    }
  }
  if (canvasEl) {
    const canvasDrop = Boolean(dragActive && !next);
    canvasEl.classList.toggle('is-drop-target', canvasDrop);
    if (canvasDrop) {
      canvasEl.setAttribute('data-drop-target', 'true');
    } else {
      canvasEl.removeAttribute('data-drop-target');
    }
  }
  if (next) {
    const nextEl = nodeEls.get(next.cardId);
    if (nextEl) {
      nextEl.classList.remove(...DROP_ZONE_CLASSES);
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
      let pill = pillRef.current;
      if (!pill && typeof document !== 'undefined') {
        pill = document.createElement('span');
        pill.setAttribute('aria-hidden', 'true');
        pillRef.current = pill;
      }
      if (pill) {
        pill.className = `mn-drop-pill is-${next.zone}`;
        pill.textContent = getZoneLabel(next.zone);
        if (pill.parentElement !== nextEl) {
          nextEl.prepend(pill);
        }
      }
    }
  } else if (pillRef.current?.parentElement) {
    pillRef.current.remove();
  }
}

export function clearDropTargetClasses(params: {
  prev: DropTargetHit | null;
  nodeEls: Map<string, HTMLDivElement>;
  canvasEl: HTMLDivElement | null;
  pillRef: { current: HTMLSpanElement | null };
}): void {
  const { prev, nodeEls, canvasEl, pillRef } = params;
  if (prev) {
    const prevEl = nodeEls.get(prev.cardId);
    if (prevEl) {
      prevEl.classList.remove(...DROP_ZONE_CLASSES);
      prevEl.removeAttribute('data-drop-target');
      prevEl.removeAttribute('data-drop-zone');
    }
  }
  for (const el of nodeEls.values()) {
    if (el.hasAttribute('data-drop-target')) {
      el.classList.remove(...DROP_ZONE_CLASSES);
      el.removeAttribute('data-drop-target');
      el.removeAttribute('data-drop-zone');
    }
  }
  if (pillRef.current?.parentElement) {
    pillRef.current.remove();
  }
  if (canvasEl) {
    canvasEl.classList.remove('is-drop-target');
    canvasEl.removeAttribute('data-drop-target');
  }
}
