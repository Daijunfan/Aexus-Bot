import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CheckSquare,
  Columns2,
  Compass,
  Maximize2,
  Network,
  Plus,
  Search,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { nonHierarchyPageIds, plainText } from '../../../../shared/mission-notebook/model';
import type { Page } from '../../../../shared/mission-notebook/types';
import { interfaceLanguage, useI18n } from '../../i18n';
import { motionAllowed } from '../../chat/surfaceMotion';
import { useWorkspace } from '../store';
import { PageIcon, relativeDate } from '../ui';
import { openMissionBotComposer } from './MissionBotBridge';
import { countPageChecklistProgress } from '../missionInnovations';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

type GraphNode = {
  id: string;
  page: Page;
  x: number;
  y: number;
  radius: number;
  color: string;
  degree: number;
  isRoot: boolean;
  todoPending: number;
  excerpt: string;
};

type GraphEdge = {
  id: string;
  from: string;
  to: string;
  kind: 'hierarchy' | 'link';
};

const NODE_COLORS: Record<string, string> = {
  blue: '#3b82f6',
  purple: '#8b5cf6',
  pink: '#ec4899',
  red: '#ef4444',
  orange: '#f97316',
  yellow: '#eab308',
  green: '#10b981',
  brown: '#a16207',
  gray: '#64748b',
  white: '#0ea5e9',
};

function nodeTone(page: Page): string {
  const accent = page.appearance?.accentColor || page.color || 'white';
  if (page.database) return '#3b82f6';
  if (/^\d{4}-\d{2}-\d{2}/.test(page.title || '')) return '#f59e0b';
  return NODE_COLORS[accent] || '#0ea5e9';
}

export const MissionKnowledgeGraph = memo(function MissionKnowledgeGraph({
  onBackToDashboard,
}: {
  onBackToDashboard?: () => void;
}) {
  useI18n();
  const { workspace: ws, navigate, setPeekId, create, getBacklinks } = useWorkspace();
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [camera, setCamera] = useState({ x: 0, y: 0, zoom: 1 });
  const [dragOffsets, setDragOffsets] = useState<Record<string, { dx: number; dy: number }>>({});
  const panRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number } | null>(null);
  const nodeDragRef = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    origDx: number;
    origDy: number;
    moved: boolean;
  } | null>(null);

  const visiblePages = useMemo(() => {
    const pages = ws?.pages || [];
    const nonHierarchy = nonHierarchyPageIds(pages);
    return pages.filter(
      (p) =>
        !p.trashedAt &&
        !p.templateFor &&
        !nonHierarchy.has(p.id) &&
        (!p.sourceFile || p.sourceFile.kind === 'directory'),
    );
  }, [ws?.pages]);

  const { baseNodes, edges, neighborMap } = useMemo(() => {
    const pages = visiblePages;
    const byId = new Map(pages.map((p) => [p.id, p]));
    const edgeList: GraphEdge[] = [];
    const edgeSet = new Set<string>();
    const neighbors = new Map<string, Set<string>>();
    const addNeighbor = (a: string, b: string) => {
      if (!neighbors.has(a)) neighbors.set(a, new Set());
      if (!neighbors.has(b)) neighbors.set(b, new Set());
      neighbors.get(a)!.add(b);
      neighbors.get(b)!.add(a);
    };

    for (const p of pages) {
      if (p.parentId && byId.has(p.parentId)) {
        const key = `h:${p.parentId}->${p.id}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edgeList.push({ id: key, from: p.parentId, to: p.id, kind: 'hierarchy' });
          addNeighbor(p.parentId, p.id);
        }
      }
      const links = getBacklinks(p.id, pages);
      for (const bl of links) {
        if (!byId.has(bl.page.id) || bl.page.id === p.id) continue;
        const pair = [bl.page.id, p.id].sort().join('--');
        const key = `l:${pair}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edgeList.push({ id: key, from: bl.page.id, to: p.id, kind: 'link' });
          addNeighbor(bl.page.id, p.id);
        }
      }
    }

    // Deterministic, zero-overlap multi-ring galaxy layout:
    // roots evenly spaced on inner ring; children orbit smoothly around their parent.
    const roots = pages.filter((p) => !p.parentId || !byId.has(p.parentId));
    const childrenByParent = new Map<string, Page[]>();
    for (const p of pages) {
      if (p.parentId && byId.has(p.parentId)) {
        const arr = childrenByParent.get(p.parentId) || [];
        arr.push(p);
        childrenByParent.set(p.parentId, arr);
      }
    }

    const pos = new Map<string, { x: number; y: number }>();
    const rootRadius = roots.length <= 1 ? 0 : Math.max(135, Math.min(270, roots.length * 36));
    roots.forEach((root, idx) => {
      const angle = (idx / Math.max(1, roots.length)) * Math.PI * 2 - Math.PI / 2;
      const rx = Math.cos(angle) * rootRadius;
      const ry = Math.sin(angle) * rootRadius;
      pos.set(root.id, { x: rx, y: ry });

      const placeChildren = (parentId: string, baseAngle: number, depth: number) => {
        const kids = childrenByParent.get(parentId) || [];
        if (!kids.length) return;
        const parentPos = pos.get(parentId)!;
        const spread = Math.min(Math.PI * 1.15, Math.max(0.75, kids.length * 0.52));
        const dist = 152 + depth * 34;
        kids.forEach((child, ci) => {
          const offsetAngle =
            kids.length === 1
              ? baseAngle
              : baseAngle - spread / 2 + (ci / (kids.length - 1)) * spread;
          pos.set(child.id, {
            x: parentPos.x + Math.cos(offsetAngle) * dist,
            y: parentPos.y + Math.sin(offsetAngle) * dist,
          });
          placeChildren(child.id, offsetAngle, depth + 1);
        });
      };
      placeChildren(root.id, angle, 0);
    });

    // Gentle deterministic repulsion pass so no two nodes ever collide
    const ids = pages.map((p) => p.id);
    for (let iter = 0; iter < 18; iter += 1) {
      for (let i = 0; i < ids.length; i += 1) {
        const a = pos.get(ids[i]);
        if (!a) continue;
        for (let j = i + 1; j < ids.length; j += 1) {
          const b = pos.get(ids[j]);
          if (!b) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.01;
          const minDist = 155;
          if (dist < minDist) {
            const push = (minDist - dist) * 0.35;
            const ux = dx / dist;
            const uy = dy / dist;
            a.x -= ux * push;
            a.y -= uy * push;
            b.x += ux * push;
            b.y += uy * push;
          }
        }
      }
    }

    const nodes: GraphNode[] = pages.map((page) => {
      const p = pos.get(page.id) || { x: 0, y: 0 };
      const deg = neighbors.get(page.id)?.size ?? 0;
      const isRoot = !page.parentId || !byId.has(page.parentId);
      const todoStats = countPageChecklistProgress(page.blocks, page._todos);
      const rawText = page.blocks?.length
        ? plainText(page.blocks).replace(/\s+/g, ' ').trim()
        : (page._excerpt || '').trim();
      return {
        id: page.id,
        page,
        x: p.x,
        y: p.y,
        radius: isRoot ? Math.min(25, 16 + deg * 1.4) : Math.min(20, 12 + deg * 1.2),
        color: nodeTone(page),
        degree: deg,
        isRoot,
        todoPending: Math.max(0, todoStats.total - todoStats.done),
        excerpt: rawText.slice(0, 130),
      };
    });

    return { baseNodes: nodes, edges: edgeList, neighborMap: neighbors };
  }, [visiblePages, getBacklinks]);

  const nodes = useMemo(
    () =>
      baseNodes.map((n) => {
        const off = dragOffsets[n.id];
        return off ? { ...n, x: n.x + off.dx, y: n.y + off.dy } : n;
      }),
    [baseNodes, dragOffsets],
  );
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const userMovedCameraRef = useRef(false);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const camAnimRef = useRef<number>(0);
  const cancelCamAnim = useCallback(() => {
    if (camAnimRef.current) {
      cancelAnimationFrame(camAnimRef.current);
      camAnimRef.current = 0;
    }
  }, []);
  useEffect(() => () => cancelCamAnim(), [cancelCamAnim]);

  const animateCamera = useCallback(
    (target: { x: number; y: number; zoom: number }, animate = true) => {
      cancelCamAnim();
      if (!animate || !motionAllowed()) {
        cameraRef.current = target;
        setCamera(target);
        return;
      }
      const start = { ...cameraRef.current };
      if (
        Math.abs(start.x - target.x) < 0.8 &&
        Math.abs(start.y - target.y) < 0.8 &&
        Math.abs(start.zoom - target.zoom) < 0.004
      ) {
        cameraRef.current = target;
        setCamera(target);
        return;
      }
      const duration = 220;
      const t0 = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / duration);
        const ease = 1 - Math.pow(1 - p, 4);
        const next = {
          x: start.x + (target.x - start.x) * ease,
          y: start.y + (target.y - start.y) * ease,
          zoom: start.zoom + (target.zoom - start.zoom) * ease,
        };
        cameraRef.current = next;
        setCamera(next);
        if (p < 1) camAnimRef.current = requestAnimationFrame(step);
        else camAnimRef.current = 0;
      };
      camAnimRef.current = requestAnimationFrame(step);
    },
    [cancelCamAnim],
  );

  const fitView = useCallback((animate = false) => {
    const el = canvasRef.current;
    if (!el || nodes.length === 0) {
      animateCamera({ x: 0, y: 0, zoom: 1 }, animate);
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - 86);
      maxX = Math.max(maxX, n.x + 86);
      minY = Math.min(minY, n.y - n.radius - 28);
      maxY = Math.max(maxY, n.y + n.radius + 36);
    }
    const w = Math.max(240, maxX - minX);
    const h = Math.max(180, maxY - minY);
    const cw = Math.max(320, el.clientWidth);
    const ch = Math.max(240, el.clientHeight);
    const padTop = 28;
    const padBottom = 56;
    const availW = Math.max(180, cw - 72);
    const availH = Math.max(140, ch - padTop - padBottom);
    const z = Math.max(0.45, Math.min(1.22, Math.min(availW / w, availH / h)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    animateCamera(
      {
        x: cw / 2 - cx * z,
        y: padTop + availH / 2 - cy * z,
        zoom: z,
      },
      animate,
    );
  }, [nodes, animateCamera]);

  const didFitRef = useRef(false);
  useEffect(() => {
    if (didFitRef.current) return;
    didFitRef.current = true;
    const raf = requestAnimationFrame(() => fitView());
    return () => cancelAnimationFrame(raf);
  }, [fitView]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (userMovedCameraRef.current) return;
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        fitView();
      });
    });
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [fitView]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      cancelCamAnim();
      userMovedCameraRef.current = true;
      const rect = el.getBoundingClientRect();
      const vx = event.clientX - rect.left;
      const vy = event.clientY - rect.top;
      const delta = Math.max(-60, Math.min(60, event.deltaY));
      const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0028));
      setCamera((prev) => {
        const nextZoom = Math.max(0.35, Math.min(2.4, prev.zoom * factor));
        const ratio = nextZoom / prev.zoom;
        return {
          zoom: nextZoom,
          x: vx - (vx - prev.x) * ratio,
          y: vy - (vy - prev.y) * ratio,
        };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const focusId = hoveredId || selectedId;
  const focusNeighbors = focusId ? neighborMap.get(focusId) : undefined;
  const selectedNode = selectedId ? nodeMap.get(selectedId) : undefined;

  return (
    <section className="mission-graph-shell" data-mission-graph="true" aria-label={mt('Knowledge Graph', '知识星图')}>
      <header className="mission-graph-toolbar">
        <div className="mission-graph-title">
          <Network size={16} />
          <strong>{mt('Knowledge Graph', 'Mission 知识星图')}</strong>
          <span className="mission-graph-count">
            {mt(`${nodes.length} pages · ${edges.length} links`, `${nodes.length} 个页面 · ${edges.length} 条关联`)}
          </span>
        </div>
        <div className="mission-graph-controls">
          <label className="mission-graph-search">
            <Search size={13} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={mt('Filter nodes…', '筛选页面节点…')}
              aria-label={mt('Filter graph nodes', '筛选星图节点')}
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label={mt('Clear', '清空')}>
                <X size={12} />
              </button>
            )}
          </label>
          <button
            type="button"
            className="mission-graph-btn"
            onClick={() => {
              const el = canvasRef.current;
              const cx = (el?.clientWidth ?? 640) / 2;
              const cy = (el?.clientHeight ?? 480) / 2;
              const prev = cameraRef.current;
              const nextZoom = Math.max(0.35, prev.zoom * 0.84);
              const ratio = nextZoom / prev.zoom;
              userMovedCameraRef.current = true;
              animateCamera({ zoom: nextZoom, x: cx - (cx - prev.x) * ratio, y: cy - (cy - prev.y) * ratio }, true);
            }}
            aria-label={mt('Zoom out', '缩小')}
            title={mt('Zoom out', '缩小')}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="mission-graph-btn"
            onClick={() => {
              userMovedCameraRef.current = false;
              fitView(true);
            }}
            aria-label={mt('Fit graph', '居中适配')}
            title={mt('Fit graph', '居中适配')}
          >
            <Compass size={14} />
          </button>
          <button
            type="button"
            className="mission-graph-btn"
            onClick={() => {
              const el = canvasRef.current;
              const cx = (el?.clientWidth ?? 640) / 2;
              const cy = (el?.clientHeight ?? 480) / 2;
              const prev = cameraRef.current;
              const nextZoom = Math.min(2.4, prev.zoom * 1.18);
              const ratio = nextZoom / prev.zoom;
              userMovedCameraRef.current = true;
              animateCamera({ zoom: nextZoom, x: cx - (cx - prev.x) * ratio, y: cy - (cy - prev.y) * ratio }, true);
            }}
            aria-label={mt('Zoom in', '放大')}
            title={mt('Zoom in', '放大')}
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="mission-graph-btn is-primary"
            onClick={() => {
              const created = create({
                parentId: selectedNode?.id ?? null,
                title: '',
              });
              navigate(created.id);
            }}
          >
            <Plus size={13} />
            <span>{selectedNode ? mt('Add Linked Subpage', '新建关联子页') : mt('New Page', '新建页面')}</span>
          </button>
          {onBackToDashboard && (
            <button type="button" className="mission-graph-btn" onClick={onBackToDashboard}>
              <Sparkles size={13} />
              <span>{mt('Command Center', '返回工作台')}</span>
            </button>
          )}
        </div>
      </header>

      <div
        ref={canvasRef}
        className="mission-graph-canvas"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          if ((event.target as HTMLElement).closest('[data-graph-node], .mission-graph-preview')) return;
          cancelCamAnim();
          setSelectedId(null);
          event.currentTarget.setPointerCapture(event.pointerId);
          panRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            origX: camera.x,
            origY: camera.y,
          };
        }}
        onPointerMove={(event) => {
          const nd = nodeDragRef.current;
          if (nd && nd.pointerId === event.pointerId) {
            const dx = (event.clientX - nd.startX) / camera.zoom;
            const dy = (event.clientY - nd.startY) / camera.zoom;
            if (Math.hypot(dx, dy) > 3) nd.moved = true;
            setDragOffsets((prev) => ({
              ...prev,
              [nd.id]: { dx: nd.origDx + dx, dy: nd.origDy + dy },
            }));
            return;
          }
          const pan = panRef.current;
          if (pan && pan.pointerId === event.pointerId) {
            userMovedCameraRef.current = true;
            setCamera((prev) => ({
              ...prev,
              x: pan.origX + (event.clientX - pan.startX),
              y: pan.origY + (event.clientY - pan.startY),
            }));
          }
        }}
        onPointerUp={(event) => {
          if (nodeDragRef.current && nodeDragRef.current.pointerId === event.pointerId) {
            nodeDragRef.current = null;
          }
          if (panRef.current && panRef.current.pointerId === event.pointerId) {
            panRef.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
          }
        }}
      >
        <svg className="mission-graph-svg" width="100%" height="100%">
          <g transform={`translate(${camera.x}, ${camera.y}) scale(${camera.zoom})`}>
            {edges.map((edge) => {
              const a = nodeMap.get(edge.from);
              const b = nodeMap.get(edge.to);
              if (!a || !b) return null;
              const connectedToFocus =
                !focusId || edge.from === focusId || edge.to === focusId;
              const mx = (a.x + b.x) / 2;
              const my = (a.y + b.y) / 2 + (edge.kind === 'link' ? -24 : 0);
              return (
                <path
                  key={edge.id}
                  d={`M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`}
                  className={`mission-graph-edge is-${edge.kind}${connectedToFocus ? '' : ' is-dimmed'}${focusId && connectedToFocus ? ' is-highlighted' : ''}`}
                />
              );
            })}
            {nodes.map((node) => {
              const title = node.page.title || mt('Untitled', '无标题');
              const matchesQuery =
                !normalizedQuery ||
                title.toLocaleLowerCase().includes(normalizedQuery) ||
                node.excerpt.toLocaleLowerCase().includes(normalizedQuery);
              const isRelated =
                !focusId || node.id === focusId || Boolean(focusNeighbors?.has(node.id));
              const dimmed = !matchesQuery || !isRelated;
              const active = node.id === selectedId || node.id === hoveredId;
              return (
                <g
                  key={node.id}
                  data-graph-node={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  className={`mission-graph-node${active ? ' is-active' : ''}${dimmed ? ' is-dimmed' : ''}`}
                  onPointerEnter={() => setHoveredId(node.id)}
                  onPointerLeave={() => setHoveredId((cur) => (cur === node.id ? null : cur))}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.stopPropagation();
                    const cur = dragOffsets[node.id] || { dx: 0, dy: 0 };
                    nodeDragRef.current = {
                      id: node.id,
                      pointerId: event.pointerId,
                      startX: event.clientX,
                      startY: event.clientY,
                      origDx: cur.dx,
                      origDy: cur.dy,
                      moved: false,
                    };
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (nodeDragRef.current?.moved) return;
                    setSelectedId(node.id);
                  }}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    navigate(node.id);
                  }}
                >
                  {active && (
                    <circle
                      r={node.radius + 7}
                      fill={node.color}
                      fillOpacity={0.18}
                    />
                  )}
                  <circle
                    r={node.radius}
                    fill={node.color}
                    fillOpacity={node.isRoot ? 0.92 : 0.78}
                    stroke="var(--bg-elev)"
                    strokeWidth={2.5}
                  />
                  {node.todoPending > 0 && (
                    <g transform={`translate(${node.radius * 0.72}, ${-node.radius * 0.72})`}>
                      <circle r={7} fill="#ef4444" stroke="var(--bg-elev)" strokeWidth={1.5} />
                      <text textAnchor="middle" dy="3.2" fontSize="8.5" fontWeight="700" fill="#fff">
                        {node.todoPending > 9 ? '9+' : node.todoPending}
                      </text>
                    </g>
                  )}
                  <text
                    y={node.radius + 15}
                    textAnchor="middle"
                    className="mission-graph-label"
                  >
                    {title.length > 18 ? `${title.slice(0, 17)}…` : title}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {nodes.length === 0 && (
          <div className="mission-graph-empty">
            <Network size={28} />
            <p>{mt('Create your first page to illuminate your Mission Knowledge Graph.', '创建第一个页面，点亮你的 Mission 知识星图。')}</p>
          </div>
        )}

        {selectedNode && (
          <aside className="mission-graph-preview" data-graph-preview="true">
            <header>
              <PageIcon icon={selectedNode.page.icon} size={18} />
              <strong>{selectedNode.page.title || mt('Untitled', '无标题')}</strong>
              <button type="button" onClick={() => setSelectedId(null)} aria-label={mt('Close', '关闭')}>
                <X size={13} />
              </button>
            </header>
            <p className="mission-graph-preview-excerpt">
              {selectedNode.excerpt || mt('Open this page to add notes, diagrams, or Agent tasks.', '打开此页面开始编写笔记、流程图或 Agent 任务。')}
            </p>
            <div className="mission-graph-preview-meta">
              <span>{relativeDate(selectedNode.page.updatedAt)}</span>
              <span>{mt(`${selectedNode.degree} links`, `${selectedNode.degree} 个连接`)}</span>
              {selectedNode.todoPending > 0 && (
                <span className="is-todo">
                  <CheckSquare size={11} />
                  {mt(`${selectedNode.todoPending} open`, `${selectedNode.todoPending} 待办`)}
                </span>
              )}
            </div>
            <div className="mission-graph-preview-actions">
              <button
                type="button"
                className="mission-graph-btn is-primary"
                onClick={() => navigate(selectedNode.id)}
              >
                <ArrowUpRight size={13} />
                <span>{mt('Open Page', '打开页面')}</span>
              </button>
              <button
                type="button"
                className="mission-graph-btn"
                data-graph-open-split="true"
                onClick={() => {
                  const target = selectedNode.id;
                  const firstOther = visiblePages.find((p) => p.id !== target);
                  navigate(firstOther ? firstOther.id : target);
                  window.setTimeout(() => {
                    window.dispatchEvent(new CustomEvent('mini:split-open', { detail: { pageId: target } }));
                  }, 30);
                }}
              >
                <Columns2 size={12} />
                <span>{mt('Split View', '分屏打开')}</span>
              </button>
              <button
                type="button"
                className="mission-graph-btn"
                data-graph-ask-bot="true"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  openMissionBotComposer({
                    title: mt('Ask AI Bot About Node', '星图节点 · 派给 AI 员工'),
                    subtitle: selectedNode.page.title || mt('Untitled', '无标题'),
                    source: selectedNode.page.database
                      ? {
                          kind: 'database',
                          databaseId: selectedNode.id,
                          databaseTitle: selectedNode.page.title || mt('Untitled', '无标题'),
                          pageId: selectedNode.id,
                          pageTitle: selectedNode.page.title || mt('Untitled', '无标题'),
                        }
                      : {
                          kind: 'page',
                          pageId: selectedNode.id,
                          pageTitle: selectedNode.page.title || mt('Untitled', '无标题'),
                        },
                    defaultAction: selectedNode.page.database ? 'db.synthesize' : 'page.summarize',
                    defaultTarget: selectedNode.page.database ? 'subpage-create' : 'page-append',
                    anchorRect: rect,
                  });
                }}
              >
                <Sparkles size={12} />
                <span>{mt('Ask Bot', '派给 AI')}</span>
              </button>
              <button
                type="button"
                className="mission-graph-btn"
                onClick={() => setPeekId(selectedNode.id)}
              >
                <Maximize2 size={12} />
                <span>{mt('Side Peek', '侧栏预览')}</span>
              </button>
            </div>
          </aside>
        )}

        <div className="mission-graph-legend" aria-hidden="true">
          <span><i style={{ background: '#0ea5e9' }} />{mt('Page', '页面')}</span>
          <span><i style={{ background: '#f59e0b' }} />{mt('Daily Brief', '今日手记')}</span>
          <span><i style={{ background: '#3b82f6' }} />{mt('Database', '数据库')}</span>
          <span><b className="is-dashed" />{mt('Mention Link', '双向链接')}</span>
        </div>
      </div>
    </section>
  );
});
