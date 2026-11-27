import {
  memo,
  useMemo,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { X } from 'lucide-react';
import { interfaceLanguage } from '../../i18n';
import { MindMapEdgesLayer } from '../MindMapEdgesLayer';
import { MindMapNode, type DropZoneKind } from '../MindMapNode';
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  computeMindMapEdges,
  type EdgeLineStyle,
  type FsrsMasteryState,
  type JumpSourceDomain,
  type LayoutStructure,
  type MindMapEdgeInput,
  type MindMapLayoutResult,
  type SummaryBracketGeometry,
} from '../mindmapLayout';
import {
  computeDotGridTransform,
  computeVisibleWorldRect,
  isEdgeInViewport,
  isRectInViewport,
} from '../mindmapViewport';
import type { MapThemeId } from '../studyHelpers';
import type { DropTargetHit, LiveDragOffset } from './MindMapInteractionController';

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export const VIEWPORT_CULL_NODE_THRESHOLD = 150;
export const VIEWPORT_CULL_MARGIN_PX = 240;

export interface MindMapDecorationFrame {
  id: string;
  kind: string;
  title: string;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MindMapSpotlightActiveSet {
  focusId: string;
  activeNodeIds: Set<string>;
  activeEdgeIds: Set<string>;
}

export interface MindMapCanvasProps {
  workspace?: string;
  setId: string;
  mapTheme: MapThemeId;
  layoutStructure: LayoutStructure;
  edgeLineStyle: EdgeLineStyle;
  arrowMarkerId: string;
  canvasReady: boolean;

  // Viewport & camera state
  pan: { x: number; y: number };
  zoom: number;
  cullCamera: { pan: { x: number; y: number }; zoom: number };
  canvasSize: { width: number; height: number };

  // Canvas interaction state flags
  isPanning: boolean;
  isMarqueeActive: boolean;
  canvasDropActive: boolean;
  draggingCardId: string | null;
  linkingFromId: string | null;
  spotlightOpen: boolean;

  // Data & layout
  cards: any[];
  layout: MindMapLayoutResult;
  edges: MindMapEdgeInput[];
  summaryBrackets: SummaryBracketGeometry[];
  decorationFrames: MindMapDecorationFrame[];

  // Selection, editing, highlights, filtering
  selectedId: string | null;
  effectiveBatchIds: string[];
  inlineEditId: string | null;
  dropTarget: DropTargetHit | null;
  liveDropTargetCardId: string | null;
  liveDragOffset: LiveDragOffset | null;
  recentExcerptCardId: string | null;
  recentlyAddedIds: Set<string>;
  aiHighlightCardIds?: string[];
  spotlightActive: MindMapSpotlightActiveSet | null;
  extraPinnedIds?: ReadonlySet<string>;
  isFilteringCanvas: boolean;
  activeMatchSet: ReadonlySet<string>;
  fsrsByCard: Map<string, FsrsMasteryState>;
  colorHex: (color?: string) => string;

  // Inline frame title editing
  editingFrameId: string | null;
  editingFrameTitle: string;
  onStartEditFrame: (frame: MindMapDecorationFrame) => void;
  onChangeEditFrameTitle: (title: string) => void;
  onCommitEditFrame: (frame: MindMapDecorationFrame) => void;
  onCancelEditFrame: () => void;
  onRemoveFrame: (frameId: string) => void;

  // DOM refs for 60fps imperative updates
  canvasRef: MutableRefObject<HTMLDivElement | null>;
  gridLayerRef: MutableRefObject<HTMLDivElement | null>;
  stageTransformRef: MutableRefObject<HTMLDivElement | null>;
  dragPreviewPathRef: MutableRefObject<SVGPathElement | null>;
  dragMergeHaloRef: MutableRefObject<SVGCircleElement | null>;
  linkPreviewPathRef: MutableRefObject<SVGPathElement | null>;
  marqueeElRef: MutableRefObject<SVGSVGElement | null>;

  // Canvas pointer / drag / context events
  onCanvasPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onCanvasPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onCanvasPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onCanvasPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onCanvasDoubleClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onCanvasContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onCanvasDragOver: (event: ReactDragEvent<HTMLDivElement>) => void;
  onCanvasDragLeave: (event: ReactDragEvent<HTMLDivElement>) => void;
  onCanvasDrop: (event: ReactDragEvent<HTMLDivElement>) => void;

  // Node callbacks
  onMeasureNode: (cardId: string, el: HTMLDivElement | null) => void;
  onSelectNode: (card: any, additive: boolean) => void;
  onStartInlineEdit: (card: any) => void;
  onCommitInlineEdit: (card: any, nextTitle: string, originSetId?: string) => void;
  onCancelInlineEdit: () => void;
  onToggleCollapse: (card: any) => void;
  onJumpToSource: (card: any, preferredDomain?: JumpSourceDomain) => void;
  onQuickAddChild: (parentId: string) => void;
  onToggleTodo: (card: any, lineIndex: number) => void;
  onCyclePriority: (card: any) => void;
  onCycleStatus: (card: any) => void;
  onNodeContextMenu: (event: ReactMouseEvent<HTMLDivElement>, card: any) => void;
  onNodePointerDown: (event: ReactPointerEvent<HTMLDivElement>, card: any) => void;
  onNodeDragStart: (event: ReactDragEvent<HTMLDivElement>, card: any) => void;
  onNodeDragOver: (event: ReactDragEvent<HTMLDivElement>, card: any) => void;
  onNodeDragLeave: (cardId: string) => void;
  onNodeDrop: (event: ReactDragEvent<HTMLDivElement>, card: any) => void;
  onNodeDragEnd: () => void;

  // Overlays rendered above the stage (toolbar, facet bar, quick bar, search, HUDs, minimap, batch bar)
  beforeStage?: ReactNode;
  afterStage?: ReactNode;
}

export const MindMapCanvas = memo(function MindMapCanvas({
  workspace,
  setId,
  mapTheme,
  layoutStructure,
  edgeLineStyle,
  arrowMarkerId,
  canvasReady,
  pan,
  zoom,
  cullCamera,
  canvasSize,
  isPanning,
  isMarqueeActive,
  canvasDropActive,
  draggingCardId,
  linkingFromId,
  spotlightOpen,
  cards,
  layout,
  edges,
  summaryBrackets,
  decorationFrames,
  selectedId,
  effectiveBatchIds,
  inlineEditId,
  dropTarget,
  liveDropTargetCardId,
  liveDragOffset,
  recentExcerptCardId,
  recentlyAddedIds,
  aiHighlightCardIds,
  spotlightActive,
  extraPinnedIds,
  isFilteringCanvas,
  activeMatchSet,
  fsrsByCard,
  colorHex,
  editingFrameId,
  editingFrameTitle,
  onStartEditFrame,
  onChangeEditFrameTitle,
  onCommitEditFrame,
  onCancelEditFrame,
  onRemoveFrame,
  canvasRef,
  gridLayerRef,
  stageTransformRef,
  dragPreviewPathRef,
  dragMergeHaloRef,
  linkPreviewPathRef,
  marqueeElRef,
  onCanvasPointerDown,
  onCanvasPointerMove,
  onCanvasPointerUp,
  onCanvasPointerCancel,
  onCanvasDoubleClick,
  onCanvasContextMenu,
  onCanvasDragOver,
  onCanvasDragLeave,
  onCanvasDrop,
  onMeasureNode,
  onSelectNode,
  onStartInlineEdit,
  onCommitInlineEdit,
  onCancelInlineEdit,
  onToggleCollapse,
  onJumpToSource,
  onQuickAddChild,
  onToggleTodo,
  onCyclePriority,
  onCycleStatus,
  onNodeContextMenu,
  onNodePointerDown,
  onNodeDragStart,
  onNodeDragOver,
  onNodeDragLeave,
  onNodeDrop,
  onNodeDragEnd,
  beforeStage,
  afterStage,
}: MindMapCanvasProps) {
  const liveCanvasW = canvasRef.current?.clientWidth || canvasSize.width;
  const liveCanvasH = canvasRef.current?.clientHeight || canvasSize.height;

  const {
    totalNonCollapsed,
    visibleCards,
    visibleFrames,
    visibleEdges,
    compactLod,
    effectiveBatchSet,
  } = useMemo(() => {
    const compact = cullCamera.zoom < 0.45;
    const batchSet = new Set<string>(effectiveBatchIds);
    const pinnedIds = new Set<string>(effectiveBatchIds);
    if (selectedId) pinnedIds.add(String(selectedId));
    if (draggingCardId) pinnedIds.add(draggingCardId);
    if (inlineEditId) pinnedIds.add(inlineEditId);
    if (linkingFromId) pinnedIds.add(linkingFromId);
    if (dropTarget?.cardId) pinnedIds.add(dropTarget.cardId);
    if (liveDropTargetCardId) pinnedIds.add(liveDropTargetCardId);
    if (recentExcerptCardId) pinnedIds.add(recentExcerptCardId);
    for (const rid of recentlyAddedIds) pinnedIds.add(rid);
    if (aiHighlightCardIds) {
      for (const aid of aiHighlightCardIds) pinnedIds.add(aid);
    }
    if (spotlightActive) {
      pinnedIds.add(spotlightActive.focusId);
      for (const sid of spotlightActive.activeNodeIds) pinnedIds.add(sid);
    }
    if (extraPinnedIds) {
      for (const pid of extraPinnedIds) pinnedIds.add(pid);
    }

    const nonCollapsed: Array<{ card: any; cid: string; renderX: number; renderY: number; nodeH: number }> = [];
    for (const card of cards) {
      if (layout.hiddenByCollapse.has(card.id)) continue;
      const position = layout.positions.get(card.id);
      if (!position) continue;
      const cid = String(card.id);
      const offset = liveDragOffset && liveDragOffset.cardId === cid ? liveDragOffset : null;
      const renderX = position.x + (offset ? offset.dx : 0);
      const renderY = position.y + (offset ? offset.dy : 0);
      const nodeH = layout.heights.get(cid) ?? NODE_HEIGHT;
      nonCollapsed.push({ card, cid, renderX, renderY, nodeH });
    }

    const total = nonCollapsed.length;
    const shouldCull = total > VIEWPORT_CULL_NODE_THRESHOLD;
    const visibleWorldRect = shouldCull
      ? computeVisibleWorldRect(
          cullCamera.pan,
          cullCamera.zoom,
          liveCanvasW,
          liveCanvasH,
          VIEWPORT_CULL_MARGIN_PX,
        )
      : null;

    const mountedCards: Array<{ card: any; cid: string; renderX: number; renderY: number }> = [];
    const mountedCardIds = new Set<string>();

    if (shouldCull && visibleWorldRect) {
      for (let i = 0; i < nonCollapsed.length; i += 1) {
        const entry = nonCollapsed[i];
        if (
          pinnedIds.has(entry.cid) ||
          (isFilteringCanvas && activeMatchSet.has(entry.cid)) ||
          isRectInViewport(entry.renderX, entry.renderY, NODE_WIDTH, entry.nodeH, visibleWorldRect)
        ) {
          mountedCards.push(entry);
          mountedCardIds.add(entry.cid);
        }
      }
    } else {
      for (let i = 0; i < nonCollapsed.length; i += 1) {
        const entry = nonCollapsed[i];
        mountedCards.push(entry);
        mountedCardIds.add(entry.cid);
      }
    }

    const frames = visibleWorldRect
      ? decorationFrames.filter(
          (frame) =>
            editingFrameId === frame.id ||
            isRectInViewport(frame.x, frame.y, frame.width, frame.height, visibleWorldRect),
        )
      : decorationFrames;

    const candidateRawEdges = visibleWorldRect
      ? edges.filter((edge) => {
          if (mountedCardIds.has(edge.from) || mountedCardIds.has(edge.to)) return true;
          const p1 = layout.positions.get(edge.from);
          const p2 = layout.positions.get(edge.to);
          if (!p1 || !p2) return false;
          const h2 = layout.heights.get(edge.to) ?? NODE_HEIGHT;
          return isEdgeInViewport(p1.x, p1.y, p2.x + NODE_WIDTH, p2.y + h2, visibleWorldRect);
        })
      : edges;

    const computedEdges = computeMindMapEdges(
      candidateRawEdges,
      layout.positions,
      layout.heights,
      layoutStructure,
      compact ? 'curve' : edgeLineStyle,
    );

    return {
      totalNonCollapsed: total,
      visibleCards: mountedCards,
      visibleFrames: frames,
      visibleEdges: computedEdges,
      compactLod: compact,
      effectiveBatchSet: batchSet,
    };
  }, [
    activeMatchSet,
    aiHighlightCardIds,
    cards,
    cullCamera.pan,
    cullCamera.zoom,
    decorationFrames,
    draggingCardId,
    dropTarget?.cardId,
    edgeLineStyle,
    edges,
    editingFrameId,
    effectiveBatchIds,
    extraPinnedIds,
    inlineEditId,
    isFilteringCanvas,
    layout.heights,
    layout.hiddenByCollapse,
    layout.positions,
    layoutStructure,
    linkingFromId,
    liveCanvasH,
    liveCanvasW,
    liveDragOffset,
    liveDropTargetCardId,
    recentExcerptCardId,
    recentlyAddedIds,
    selectedId,
    spotlightActive,
  ]);

  const dragOriginGhost = draggingCardId
    ? (() => {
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
      })()
    : null;

  return (
    <div
      className={`mn-canvas mn-theme-${mapTheme}${isPanning ? ' is-panning' : ''}${draggingCardId ? ' is-dragging-node' : ''}${isMarqueeActive ? ' is-marquee' : ''}${canvasDropActive ? ' is-drop-target' : ''}${linkingFromId ? ' is-linking' : ''}${spotlightOpen ? ' is-spotlighting' : ''}`}
      ref={canvasRef}
      onPointerDown={onCanvasPointerDown}
      onPointerMove={onCanvasPointerMove}
      onPointerUp={onCanvasPointerUp}
      onPointerCancel={onCanvasPointerCancel}
      onLostPointerCapture={onCanvasPointerCancel}
      onDoubleClick={onCanvasDoubleClick}
      onContextMenu={onCanvasContextMenu}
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

      {beforeStage}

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
        {/* Group Boundary & Zone Frames */}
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
                onStartEditFrame(frame);
              }}
            >
              {editingFrameId === frame.id ? (
                <input
                  className="mn-decoration-input"
                  value={editingFrameTitle}
                  autoFocus
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => onChangeEditFrameTitle(e.target.value)}
                  onBlur={() => onCommitEditFrame(frame)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      onCommitEditFrame(frame);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      onCancelEditFrame();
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
                  onRemoveFrame(frame.id);
                }}
              >
                <X size={11} />
              </button>
            </span>
          </div>
        ))}

        {/* Edges & Summary Brackets */}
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

        {/* Dedicated Ref-Driven Live Gesture SVG Overlay (0 React re-renders during drag/link) */}
        <svg
          className="mn-edges mn-live-gesture-edges"
          width={layout.width}
          height={layout.height}
          aria-hidden="true"
        >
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

        {dragOriginGhost}

        {/* Viewport-Culled MindMap Nodes */}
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
              multiSelected={effectiveBatchSet.has(cid)}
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
              fsrsMastery={fsrsByCard.get(cid) ?? 'none'}
              childCount={layout.childCounts.get(cid) ?? 0}
              hiddenCount={layout.hiddenCounts.get(cid) ?? 0}
              accent={colorHex(card.color)}
              editingInline={inlineEditId === cid}
              compactLod={compactLod}
              onMeasureNode={onMeasureNode}
              onSelect={onSelectNode}
              onStartInlineEdit={onStartInlineEdit}
              onCommitInlineEdit={onCommitInlineEdit}
              onCancelInlineEdit={onCancelInlineEdit}
              onToggleCollapse={onToggleCollapse}
              onJumpToSource={onJumpToSource}
              onQuickAddChild={onQuickAddChild}
              onToggleTodo={onToggleTodo}
              onCyclePriority={onCyclePriority}
              onCycleStatus={onCycleStatus}
              onNodeContextMenu={onNodeContextMenu}
              onNodePointerDown={onNodePointerDown}
              onDragStart={onNodeDragStart}
              onDragOver={onNodeDragOver}
              onDragLeave={onNodeDragLeave}
              onDrop={onNodeDrop}
              onDragEnd={onNodeDragEnd}
            />
          );
        })}
      </div>

      {afterStage}

      {/* Ref-Driven Marquee Selection Box */}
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
    </div>
  );
});
