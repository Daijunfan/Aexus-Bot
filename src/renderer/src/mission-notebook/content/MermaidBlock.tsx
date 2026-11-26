import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Check, Code2, Columns2, Copy, Download, Eye, GitBranch } from 'lucide-react';
import { mt, useI18n } from '../i18nCatalog';
import { DEFAULT_MERMAID_CODE, type MermaidMode } from './MermaidSpec';

export { DEFAULT_MERMAID_CODE };

type FlowShape = 'rect' | 'round' | 'stadium' | 'diamond' | 'circle' | 'cylinder';
type FlowNode = { id: string; label: string; shape: FlowShape };
type FlowEdge = { from: string; to: string; label: string; style: 'solid' | 'dotted' | 'thick'; arrow: boolean };

type ParsedFlow = {
  kind: 'flowchart';
  direction: 'TB' | 'LR' | 'RL' | 'BT';
  nodes: FlowNode[];
  edges: FlowEdge[];
};

type SeqMessage = { from: string; to: string; text: string; dashed: boolean };
type ParsedSequence = {
  kind: 'sequence';
  participants: { id: string; label: string }[];
  messages: SeqMessage[];
};

type PieSlice = { label: string; value: number };
type ParsedPie = {
  kind: 'pie';
  title: string;
  slices: PieSlice[];
};

type ParsedMermaid = ParsedFlow | ParsedSequence | ParsedPie | { kind: 'error'; message: string };

const MERMAID_PRESETS: { id: string; en: string; zh: string; code: string }[] = [
  {
    id: 'flowchart',
    en: 'Flowchart',
    zh: '流程图',
    code: DEFAULT_MERMAID_CODE,
  },
  {
    id: 'sequence',
    en: 'Sequence',
    zh: '时序图',
    code: `sequenceDiagram
  participant User as Operator
  participant Bot as Aexus Core
  participant Agent as Research Agent
  User->>Bot: Dispatch Mission
  Bot->>Agent: Run with Page Context
  Agent-->>Bot: Structured Findings
  Bot-->>User: Update Database & Notify`,
  },
  {
    id: 'state',
    en: 'State',
    zh: '状态机',
    code: `stateDiagram-v2
  [*] --> Queued
  Queued --> Running : Scheduler Tick
  Running --> Completed : Verified
  Running --> Attention : Needs Review
  Attention --> Running : Resume
  Completed --> [*]`,
  },
  {
    id: 'pie',
    en: 'Pie',
    zh: '占比图',
    code: `pie title Knowledge Base Distribution
  "Research Notes" : 42
  "Agent Tasks" : 28
  "Architecture Specs" : 18
  "Reading Cards" : 12`,
  },
];

function cleanQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseNodeToken(raw: string): FlowNode | null {
  const token = raw.trim();
  if (!token) return null;
  // Cylinder: id[(Label)]
  let m = /^([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*\[\((.+)\)\]$/.exec(token);
  if (m) return { id: m[1], label: cleanQuotes(m[2]), shape: 'cylinder' };
  // Stadium: id([Label])
  m = /^([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*\(\[(.+)\]\)$/.exec(token);
  if (m) return { id: m[1], label: cleanQuotes(m[2]), shape: 'stadium' };
  // Circle: id((Label))
  m = /^([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*\(\((.+)\)\)$/.exec(token);
  if (m) return { id: m[1], label: cleanQuotes(m[2]), shape: 'circle' };
  // Diamond: id{Label}
  m = /^([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*\{(.+)\}$/.exec(token);
  if (m) return { id: m[1], label: cleanQuotes(m[2]), shape: 'diamond' };
  // Round: id(Label)
  m = /^([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*\((.+)\)$/.exec(token);
  if (m) return { id: m[1], label: cleanQuotes(m[2]), shape: 'round' };
  // Rect: id[Label]
  m = /^([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*\[(.+)\]$/.exec(token);
  if (m) return { id: m[1], label: cleanQuotes(m[2]), shape: 'rect' };
  // Bare identifier
  m = /^([A-Za-z0-9_.\-\u4e00-\u9fa5]+)$/.exec(token);
  if (m) return { id: m[1], label: m[1], shape: 'rect' };
  return null;
}

function parseFlowchartOrState(lines: string[], isState: boolean): ParsedMermaid {
  let direction: 'TB' | 'LR' | 'RL' | 'BT' = 'TB';
  const header = lines[0]?.trim() || '';
  if (!isState) {
    const dirMatch = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(header);
    if (dirMatch) {
      const d = dirMatch[1].toUpperCase();
      direction = d === 'TD' ? 'TB' : (d as 'TB' | 'LR' | 'RL' | 'BT');
    }
  } else {
    direction = 'LR';
  }

  const nodesMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  let starEndIdx = 0;

  const upsertNode = (n: FlowNode) => {
    const prev = nodesMap.get(n.id);
    if (!prev) {
      nodesMap.set(n.id, n);
    } else if (prev.label === prev.id && n.label !== n.id) {
      nodesMap.set(n.id, n);
    }
  };

  for (const rawLine of lines.slice(1)) {
    const line = rawLine.replace(/%%.*$/, '').trim();
    if (!line || /^subgraph\b/i.test(line) || /^end$/i.test(line) || /^classDef\b/i.test(line) || /^style\b/i.test(line)) {
      const dirInline = /^direction\s+(TD|TB|LR|RL|BT)$/i.exec(line);
      if (dirInline) {
        const d = dirInline[1].toUpperCase();
        direction = d === 'TD' ? 'TB' : (d as 'TB' | 'LR' | 'RL' | 'BT');
      }
      continue;
    }

    if (isState) {
      // State diagram line: A --> B : label  OR  state "Long" as A
      const aliasMatch = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.\-\u4e00-\u9fa5]+)$/i.exec(line);
      if (aliasMatch) {
        upsertNode({ id: aliasMatch[2], label: aliasMatch[1], shape: 'round' });
        continue;
      }
      const stateEdge = /^(\[\*\]|[A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*(-->|-\.->)\s*(\[\*\]|[A-Za-z0-9_.\-\u4e00-\u9fa5]+)(?:\s*:\s*(.+))?$/.exec(line);
      if (stateEdge) {
        const fromRaw = stateEdge[1];
        const toRaw = stateEdge[3];
        const fromId = fromRaw === '[*]' ? '__start__' : fromRaw;
        const toId = toRaw === '[*]' ? `__end_${++starEndIdx}__` : toRaw;
        upsertNode(
          fromRaw === '[*]'
            ? { id: fromId, label: '●', shape: 'circle' }
            : { id: fromId, label: fromRaw, shape: 'round' },
        );
        upsertNode(
          toRaw === '[*]'
            ? { id: toId, label: '◉', shape: 'circle' }
            : { id: toId, label: toRaw, shape: 'round' },
        );
        edges.push({
          from: fromId,
          to: toId,
          label: cleanQuotes(stateEdge[4] || ''),
          style: stateEdge[2].includes('.') ? 'dotted' : 'solid',
          arrow: true,
        });
        continue;
      }
    }

    // Flowchart edge chains: A[Start] -->|label| B(Next) --> C{Done}
    const arrowRegex = /\s*(--\s*[^->|]+\s*-->|==\s*[^=>|]+\s*==>|-\.\s*[^.>|]+\s*\.->|-->(?:\|[^|]*\|)?|==>(?:\|[^|]*\|)?|-\.->(?:\|[^|]*\|)?|---(?:\|[^|]*\|)?)\s*/g;
    const parts: string[] = [];
    const connectors: string[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = arrowRegex.exec(line)) !== null) {
      parts.push(line.slice(lastIndex, match.index));
      connectors.push(match[1].trim());
      lastIndex = match.index + match[0].length;
    }
    if (connectors.length > 0) {
      parts.push(line.slice(lastIndex));
      const parsedChain = parts.map(parseNodeToken);
      for (let i = 0; i < connectors.length; i++) {
        const left = parsedChain[i];
        const right = parsedChain[i + 1];
        if (!left || !right) continue;
        upsertNode(left);
        upsertNode(right);
        const conn = connectors[i];
        let edgeLabel = '';
        const pipeMatch = /\|([^|]*)\|$/.exec(conn);
        if (pipeMatch) {
          edgeLabel = cleanQuotes(pipeMatch[1]);
        } else {
          const inlineText = /^(?:--|==|-\.)\s*(.+?)\s*(?:-->|==>$|\.->)$/.exec(conn);
          if (inlineText) edgeLabel = cleanQuotes(inlineText[1]);
        }
        const style: FlowEdge['style'] = conn.startsWith('==')
          ? 'thick'
          : conn.includes('.')
            ? 'dotted'
            : 'solid';
        const arrow = conn.includes('>');
        edges.push({ from: left.id, to: right.id, label: edgeLabel, style, arrow });
      }
    } else {
      const single = parseNodeToken(line.replace(/;$/, ''));
      if (single) upsertNode(single);
    }
  }

  if (nodesMap.size === 0) {
    return {
      kind: 'error',
      message: mt(
        'Add at least one node or transition (e.g. A[Start] --> B[Done]).',
        '请至少添加一个节点或连线（例如 A[开始] --> B[完成]）。',
      ),
    };
  }
  return { kind: 'flowchart', direction, nodes: [...nodesMap.values()], edges };
}

function parseSequence(lines: string[]): ParsedMermaid {
  const participants = new Map<string, string>();
  const messages: SeqMessage[] = [];

  const ensureActor = (id: string, label?: string) => {
    if (!participants.has(id)) {
      participants.set(id, label || id);
    } else if (label && participants.get(id) === id) {
      participants.set(id, label);
    }
  };

  for (const raw of lines.slice(1)) {
    const line = raw.replace(/%%.*$/, '').trim();
    if (!line) continue;
    const partMatch = /^(?:participant|actor)\s+([A-Za-z0-9_.\-\u4e00-\u9fa5]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (partMatch) {
      ensureActor(partMatch[1], partMatch[2] ? cleanQuotes(partMatch[2]) : undefined);
      continue;
    }
    const msgMatch = /^([A-Za-z0-9_.\-\u4e00-\u9fa5]+?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*:\s*(.*)$/.exec(line);
    if (msgMatch) {
      ensureActor(msgMatch[1]);
      ensureActor(msgMatch[3]);
      messages.push({
        from: msgMatch[1],
        to: msgMatch[3],
        text: cleanQuotes(msgMatch[4]),
        dashed: msgMatch[2].startsWith('--'),
      });
    }
  }

  if (participants.size === 0) {
    return {
      kind: 'error',
      message: mt(
        'Add sequence messages such as Alice->>Bob: Hello.',
        '请添加时序消息，例如 Alice->>Bob: 你好。',
      ),
    };
  }
  return {
    kind: 'sequence',
    participants: [...participants.entries()].map(([id, label]) => ({ id, label })),
    messages,
  };
}

function parsePie(lines: string[]): ParsedMermaid {
  let title = '';
  const headTitle = /^pie(?:\s+showData)?\s+title\s+(.+)$/i.exec(lines[0]?.trim() || '');
  if (headTitle) title = cleanQuotes(headTitle[1]);
  const slices: PieSlice[] = [];
  for (const raw of lines.slice(1)) {
    const line = raw.replace(/%%.*$/, '').trim();
    if (!line) continue;
    const tMatch = /^title\s+(.+)$/i.exec(line);
    if (tMatch) {
      title = cleanQuotes(tMatch[1]);
      continue;
    }
    const sMatch = /^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(line);
    if (sMatch) {
      const val = Number(sMatch[2]);
      if (val > 0) slices.push({ label: sMatch[1], value: val });
    }
  }
  if (!slices.length) {
    return {
      kind: 'error',
      message: mt('Add pie slices such as "Tasks" : 40.', '请添加饼图数据项，例如 "任务" : 40。'),
    };
  }
  return { kind: 'pie', title, slices };
}

export function parseMermaidSource(source: string): ParsedMermaid {
  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));
  if (!lines.length) {
    return { kind: 'error', message: mt('Enter Mermaid diagram syntax.', '请输入 Mermaid 图表语法。') };
  }
  const first = lines[0];
  if (/^(?:flowchart|graph)\b/i.test(first)) return parseFlowchartOrState(lines, false);
  if (/^stateDiagram(?:-v2)?\b/i.test(first)) return parseFlowchartOrState(lines, true);
  if (/^sequenceDiagram\b/i.test(first)) return parseSequence(lines);
  if (/^pie\b/i.test(first)) return parsePie(lines);
  return {
    kind: 'error',
    message: mt(
      'Supported diagrams: flowchart TD/LR, sequenceDiagram, stateDiagram-v2, and pie.',
      '支持图表类型：flowchart TD/LR、sequenceDiagram、stateDiagram-v2 与 pie。',
    ),
  };
}

function estimateLabelWidth(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 255 ? 1.75 : 0.95;
  }
  return Math.max(88, Math.min(240, Math.ceil(units * 8.2 + 34)));
}

function FlowchartSvg({ data }: { data: ParsedFlow }) {
  const layout = useMemo(() => {
    const { nodes, edges, direction } = data;
    const horizontal = direction === 'LR' || direction === 'RL';
    const reversed = direction === 'RL' || direction === 'BT';

    // Rank assignment via longest-path DAG relaxation (cycle-safe)
    const ranks = new Map<string, number>();
    nodes.forEach((n) => ranks.set(n.id, 0));
    const maxPass = Math.min(nodes.length + 1, 24);
    for (let pass = 0; pass < maxPass; pass++) {
      let updated = false;
      for (const edge of edges) {
        if (edge.from === edge.to) continue;
        const rFrom = ranks.get(edge.from) ?? 0;
        const rTo = ranks.get(edge.to) ?? 0;
        if (rTo < rFrom + 1 && rFrom + 1 < nodes.length) {
          ranks.set(edge.to, rFrom + 1);
          updated = true;
        }
      }
      if (!updated) break;
    }

    const layers = new Map<number, FlowNode[]>();
    let maxRank = 0;
    for (const node of nodes) {
      const r = ranks.get(node.id) ?? 0;
      maxRank = Math.max(maxRank, r);
      const list = layers.get(r) || [];
      list.push(node);
      layers.set(r, list);
    }

    const pos = new Map<string, { x: number; y: number; w: number; h: number; node: FlowNode }>();
    const nodeHeight = 42;
    const colGap = horizontal ? 78 : 34;
    const rowGap = horizontal ? 26 : 66;

    if (horizontal) {
      let curX = 28;
      let maxTotalH = 120;
      const rankOrder = Array.from({ length: maxRank + 1 }, (_, i) => (reversed ? maxRank - i : i));
      const layerHeights = new Map<number, number>();
      for (const r of rankOrder) {
        const group = layers.get(r) || [];
        const h = group.length * nodeHeight + Math.max(0, group.length - 1) * rowGap;
        layerHeights.set(r, h);
        maxTotalH = Math.max(maxTotalH, h + 56);
      }
      for (const r of rankOrder) {
        const group = layers.get(r) || [];
        if (!group.length) continue;
        const colW = Math.max(...group.map((n) => (n.shape === 'circle' && n.label.length <= 2 ? 32 : estimateLabelWidth(n.label))));
        const totalH = layerHeights.get(r) || 0;
        let startY = (maxTotalH - totalH) / 2;
        for (const n of group) {
          const isDot = n.shape === 'circle' && n.label.length <= 2;
          const w = isDot ? 30 : estimateLabelWidth(n.label);
          const h = isDot ? 30 : n.shape === 'diamond' ? 50 : nodeHeight;
          pos.set(n.id, { x: curX + (colW - w) / 2, y: startY + (nodeHeight - h) / 2, w, h, node: n });
          startY += nodeHeight + rowGap;
        }
        curX += colW + colGap;
      }
      return { width: Math.max(320, curX - colGap + 28), height: maxTotalH, pos, horizontal, reversed };
    } else {
      let curY = 26;
      let maxTotalW = 280;
      const rankOrder = Array.from({ length: maxRank + 1 }, (_, i) => (reversed ? maxRank - i : i));
      const layerWidths = new Map<number, number>();
      for (const r of rankOrder) {
        const group = layers.get(r) || [];
        const widths = group.map((n) => (n.shape === 'circle' && n.label.length <= 2 ? 30 : estimateLabelWidth(n.label)));
        const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, group.length - 1) * colGap;
        layerWidths.set(r, totalW);
        maxTotalW = Math.max(maxTotalW, totalW + 56);
      }
      for (const r of rankOrder) {
        const group = layers.get(r) || [];
        if (!group.length) continue;
        const totalW = layerWidths.get(r) || 0;
        let startX = (maxTotalW - totalW) / 2;
        for (const n of group) {
          const isDot = n.shape === 'circle' && n.label.length <= 2;
          const w = isDot ? 30 : estimateLabelWidth(n.label);
          const h = isDot ? 30 : n.shape === 'diamond' ? 50 : nodeHeight;
          pos.set(n.id, { x: startX, y: curY + (nodeHeight - h) / 2, w, h, node: n });
          startX += w + colGap;
        }
        curY += nodeHeight + rowGap;
      }
      return { width: maxTotalW, height: Math.max(120, curY - rowGap + 28), pos, horizontal, reversed };
    }
  }, [data]);

  const markerId = useMemo(() => `mermaid-arrow-${Math.random().toString(36).slice(2, 9)}`, []);

  return (
    <svg
      className="mermaid-svg"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={layout.width}
      height={layout.height}
      role="img"
      aria-label={mt('Mermaid Diagram', 'Mermaid 图表')}
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="6.5"
          markerHeight="6.5"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--mermaid-edge, var(--fg-dim))" />
        </marker>
      </defs>

      {data.edges.map((edge, idx) => {
        const a = layout.pos.get(edge.from);
        const b = layout.pos.get(edge.to);
        if (!a || !b) return null;
        let x1 = a.x + a.w / 2;
        let y1 = a.y + a.h / 2;
        let x2 = b.x + b.w / 2;
        let y2 = b.y + b.h / 2;
        let d = '';

        if (edge.from === edge.to) {
          const rx = a.x + a.w;
          const ry = a.y + a.h / 2;
          d = `M ${rx} ${ry - 6} C ${rx + 36} ${ry - 28}, ${rx + 36} ${ry + 28}, ${rx} ${ry + 6}`;
          x1 = rx + 28;
          y1 = ry;
          x2 = rx + 28;
          y2 = ry;
        } else if (layout.horizontal) {
          const forward = a.x <= b.x;
          x1 = forward ? a.x + a.w : a.x;
          y1 = a.y + a.h / 2;
          x2 = forward ? b.x : b.x + b.w;
          y2 = b.y + b.h / 2;
          const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
          d = `M ${x1} ${y1} C ${x1 + (forward ? dx : -dx)} ${y1}, ${x2 + (forward ? -dx : dx)} ${y2}, ${x2} ${y2}`;
        } else {
          const downward = a.y <= b.y;
          x1 = a.x + a.w / 2;
          y1 = downward ? a.y + a.h : a.y;
          x2 = b.x + b.w / 2;
          y2 = downward ? b.y : b.y + b.h;
          const dy = Math.max(24, Math.abs(y2 - y1) * 0.45);
          d = `M ${x1} ${y1} C ${x1} ${y1 + (downward ? dy : -dy)}, ${x2} ${y2 + (downward ? -dy : dy)}, ${x2} ${y2}`;
        }

        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;

        return (
          <g key={`${edge.from}-${edge.to}-${idx}`} className="mermaid-edge-group">
            <path
              d={d}
              fill="none"
              stroke="var(--mermaid-edge, var(--fg-dim))"
              strokeWidth={edge.style === 'thick' ? 2.4 : 1.6}
              strokeDasharray={edge.style === 'dotted' ? '4 4' : undefined}
              markerEnd={edge.arrow ? `url(#${markerId})` : undefined}
            />
            {edge.label && (
              <g transform={`translate(${midX}, ${midY})`}>
                <rect
                  x={-Math.max(22, edge.label.length * 3.8 + 8)}
                  y={-10}
                  width={Math.max(44, edge.label.length * 7.6 + 16)}
                  height={20}
                  rx={5}
                  fill="var(--mermaid-surface, var(--bg-elev))"
                  stroke="var(--mermaid-border, var(--border-soft))"
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="11"
                  fill="var(--mermaid-muted, var(--fg-dim))"
                >
                  {edge.label}
                </text>
              </g>
            )}
          </g>
        );
      })}

      {[...layout.pos.values()].map(({ x, y, w, h, node }) => {
        const cx = x + w / 2;
        const cy = y + h / 2;
        return (
          <g key={node.id} className="mermaid-node-group">
            {node.shape === 'diamond' ? (
              <polygon
                points={`${cx},${y - 4} ${x + w + 6},${cy} ${cx},${y + h + 4} ${x - 6},${cy}`}
                fill="var(--mermaid-node-accent, color-mix(in srgb, var(--accent) 11%, var(--bg-elev)))"
                stroke="var(--accent, #2383e2)"
                strokeWidth="1.5"
              />
            ) : node.shape === 'circle' ? (
              <circle
                cx={cx}
                cy={cy}
                r={Math.min(w, h) / 2}
                fill="var(--mermaid-node-bg, var(--bg-elev))"
                stroke="var(--mermaid-node-stroke, var(--border))"
                strokeWidth="1.6"
              />
            ) : node.shape === 'stadium' ? (
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                rx={h / 2}
                fill="var(--mermaid-node-accent, color-mix(in srgb, var(--accent) 10%, var(--bg-elev)))"
                stroke="var(--accent, #2383e2)"
                strokeWidth="1.5"
              />
            ) : (
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                rx={node.shape === 'round' ? 11 : 7}
                fill="var(--mermaid-node-bg, var(--bg-elev))"
                stroke="var(--mermaid-node-stroke, var(--border))"
                strokeWidth="1.5"
              />
            )}
            <text
              x={cx}
              y={cy}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize="12.5"
              fontWeight="550"
              fill="var(--mermaid-ink, var(--fg))"
            >
              {node.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function SequenceSvg({ data }: { data: ParsedSequence }) {
  const actorWidth = 128;
  const actorGap = 164;
  const width = Math.max(360, (data.participants.length - 1) * actorGap + actorWidth + 56);
  const topY = 24;
  const headerH = 36;
  const rowH = 46;
  const bottomY = topY + headerH + 24 + Math.max(1, data.messages.length) * rowH;
  const height = bottomY + headerH + 20;
  const xOf = new Map<string, number>();
  data.participants.forEach((p, idx) => {
    xOf.set(p.id, 28 + actorWidth / 2 + idx * actorGap);
  });
  const markerId = useMemo(() => `seq-arrow-${Math.random().toString(36).slice(2, 9)}`, []);

  return (
    <svg className="mermaid-svg" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={mt('Sequence Diagram', '序列图')}>
      <defs>
        <marker id={markerId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--accent, #2383e2)" />
        </marker>
      </defs>
      {data.participants.map((p) => {
        const cx = xOf.get(p.id)!;
        return (
          <g key={p.id}>
            <line
              x1={cx}
              y1={topY + headerH}
              x2={cx}
              y2={bottomY}
              stroke="var(--mermaid-border, var(--border))"
              strokeDasharray="4 4"
              strokeWidth="1.3"
            />
            {[topY, bottomY].map((by, bi) => (
              <g key={bi}>
                <rect
                  x={cx - actorWidth / 2}
                  y={by}
                  width={actorWidth}
                  height={headerH}
                  rx={8}
                  fill="var(--mermaid-node-bg, var(--bg-elev))"
                  stroke="var(--mermaid-node-stroke, var(--border))"
                  strokeWidth="1.5"
                />
                <text x={cx} y={by + headerH / 2} textAnchor="middle" dominantBaseline="central" fontSize="12.5" fontWeight="600" fill="var(--mermaid-ink, var(--fg))">
                  {p.label}
                </text>
              </g>
            ))}
          </g>
        );
      })}
      {data.messages.map((msg, i) => {
        const x1 = xOf.get(msg.from) ?? 80;
        const x2 = xOf.get(msg.to) ?? 220;
        const y = topY + headerH + 34 + i * rowH;
        const self = msg.from === msg.to;
        return (
          <g key={i}>
            {self ? (
              <path
                d={`M ${x1} ${y - 8} H ${x1 + 42} V ${y + 12} H ${x1 + 4}`}
                fill="none"
                stroke="var(--accent, #2383e2)"
                strokeWidth="1.6"
                strokeDasharray={msg.dashed ? '4 4' : undefined}
                markerEnd={`url(#${markerId})`}
              />
            ) : (
              <line
                x1={x1}
                y1={y}
                x2={x2}
                y2={y}
                stroke="var(--accent, #2383e2)"
                strokeWidth="1.6"
                strokeDasharray={msg.dashed ? '5 4' : undefined}
                markerEnd={`url(#${markerId})`}
              />
            )}
            <text
              x={self ? x1 + 48 : (x1 + x2) / 2}
              y={y - 8}
              textAnchor={self ? 'start' : 'middle'}
              fontSize="11.5"
              fill="var(--mermaid-ink, var(--fg))"
            >
              {msg.text}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

const PIE_PALETTE = ['#4c7ef3', '#2e9e6b', '#8b5cf6', '#d9822b', '#d0569a', '#0ea5e9', '#64748b'];

function PieSvg({ data }: { data: ParsedPie }) {
  const total = data.slices.reduce((sum, s) => sum + s.value, 0) || 1;
  const cx = 104;
  const cy = data.title ? 122 : 100;
  const r = 74;
  let startAngle = -Math.PI / 2;

  const paths = data.slices.map((slice, idx) => {
    const frac = slice.value / total;
    const angle = frac * Math.PI * 2;
    const endAngle = startAngle + angle;
    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(endAngle);
    const y2 = cy + r * Math.sin(endAngle);
    const largeArc = angle > Math.PI ? 1 : 0;
    const d =
      data.slices.length === 1
        ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
        : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
    startAngle = endAngle;
    return {
      d,
      color: PIE_PALETTE[idx % PIE_PALETTE.length],
      label: slice.label,
      value: slice.value,
      pct: Math.round(frac * 100),
    };
  });

  const height = Math.max(cy + r + 24, 48 + paths.length * 28);

  return (
    <svg className="mermaid-svg" viewBox={`0 0 430 ${height}`} width={430} height={height} role="img" aria-label={data.title || 'Pie Diagram'}>
      {data.title && (
        <text x={215} y={24} textAnchor="middle" fontSize="13.5" fontWeight="650" fill="var(--mermaid-ink, var(--fg))">
          {data.title}
        </text>
      )}
      {paths.map((item, idx) => (
        <path key={idx} d={item.d} fill={item.color} stroke="var(--mermaid-surface, var(--bg-elev))" strokeWidth="2" />
      ))}
      <circle cx={cx} cy={cy} r={34} fill="var(--mermaid-surface, var(--bg-elev))" />
      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central" fontSize="12" fontWeight="650" fill="var(--mermaid-ink, var(--fg))">
        {total}
      </text>
      {paths.map((item, idx) => {
        const ly = (data.title ? 54 : 36) + idx * 26;
        return (
          <g key={idx} transform={`translate(212, ${ly})`}>
            <rect x={0} y={-6} width={11} height={11} rx={3} fill={item.color} />
            <text x={18} y={0} dominantBaseline="central" fontSize="12" fill="var(--mermaid-ink, var(--fg))">
              {item.label}
            </text>
            <text x={198} y={0} textAnchor="end" dominantBaseline="central" fontSize="11.5" fill="var(--mermaid-muted, var(--fg-dim))">
              {item.pct}% ({item.value})
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function MermaidSvgPreview({ code }: { code: string }) {
  useI18n();
  const parsed = useMemo(() => parseMermaidSource(code || ''), [code]);
  if (parsed.kind === 'error') {
    return (
      <div className="mermaid-error" role="status">
        {parsed.message}
      </div>
    );
  }
  return (
    <div className="mermaid-canvas">
      {parsed.kind === 'flowchart' && <FlowchartSvg data={parsed} />}
      {parsed.kind === 'sequence' && <SequenceSvg data={parsed} />}
      {parsed.kind === 'pie' && <PieSvg data={parsed} />}
    </div>
  );
}

export function MermaidBlockView({
  code,
  mode,
  editable,
  onChange,
}: {
  code: string;
  mode: MermaidMode;
  editable: boolean;
  onChange: (changes: { code?: string; mode?: MermaidMode }) => void;
}) {
  useI18n();
  const [copied, setCopied] = useState(false);
  const [svgRoot, setSvgRoot] = useState<HTMLDivElement | null>(null);
  // Local draft keeps typing instant; the block is updated on a short debounce.
  const [draft, setDraft] = useState(code);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const emitted = useRef(code);
  const timer = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const clearTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  const flush = useCallback(() => {
    clearTimer();
    if (draftRef.current !== emitted.current) {
      emitted.current = draftRef.current;
      try {
        onChangeRef.current({ code: draftRef.current });
      } catch {
        /* The block may already be gone during teardown. */
      }
    }
  }, []);
  useEffect(() => {
    if (code === draftRef.current) {
      emitted.current = code;
      return;
    }
    // Echo of our own debounced update; keep any newer local keystrokes.
    if (code === emitted.current) return;
    // An external update (undo, Core API) replaces the local draft.
    emitted.current = code;
    draftRef.current = code;
    setDraft(code);
  }, [code]);
  useEffect(() => () => flush(), [flush]);
  const updateCode = (value: string) => {
    draftRef.current = value;
    setDraft(value);
    clearTimer();
    timer.current = window.setTimeout(flush, 200);
  };
  const effectiveMode: MermaidMode = !editable ? 'preview' : mode || 'preview';

  const copySource = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* Clipboard unavailable in restricted contexts */
    }
  };

  const downloadSvg = () => {
    const svgEl = svgRoot?.querySelector('svg');
    if (!svgEl) return;
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    // Resolve theme variables so the exported file keeps its colors outside the app.
    const before = new XMLSerializer().serializeToString(clone);
    const computed = getComputedStyle(svgEl);
    const rootComputed = getComputedStyle(document.documentElement);
    const names = new Set<string>(['--fg', '--bg']);
    for (const match of before.matchAll(/var\(\s*(--[\w-]+)/g)) names.add(match[1]);
    const declarations = [...names]
      .map((name) => {
        const value = (computed.getPropertyValue(name) || rootComputed.getPropertyValue(name)).trim();
        return value ? `${name}:${value};` : '';
      })
      .join('');
    if (declarations) {
      const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      style.textContent = `svg{${declarations}}`;
      clone.insertBefore(style, clone.firstChild);
    }
    const serialized = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'diagram.svg';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className={`mermaid-block mode-${effectiveMode}`}
      data-mermaid-block="true"
      contentEditable={false}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Keep ⌘K / ⌘F / ⌘S working while editing diagram source.
        if ((e.metaKey || e.ctrlKey) && e.key !== 'Enter') return;
        e.stopPropagation();
      }}
    >
      <div className="mermaid-toolbar">
        <span className="mermaid-badge">
          <GitBranch size={13} />
          <span>Mermaid</span>
        </span>
        {editable && (
          <div className="mermaid-presets" role="group" aria-label={mt('Diagram templates', '图表模板')}>
            {MERMAID_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="mermaid-preset-chip"
                onClick={() => {
                  clearTimer();
                  draftRef.current = preset.code;
                  setDraft(preset.code);
                  emitted.current = preset.code;
                  onChangeRef.current({ code: preset.code });
                }}
              >
                {mt(preset.en, preset.zh)}
              </button>
            ))}
          </div>
        )}
        <div className="mermaid-toolbar-right">
          {editable && (
            <div className="mermaid-mode-switch" role="tablist" aria-label={mt('Diagram display mode', '图表显示模式')}>
              {(
                [
                  ['preview', Eye, mt('Preview', '预览')],
                  ['split', Columns2, mt('Split', '分栏')],
                  ['code', Code2, mt('Code', '源码')],
                ] as const
              ).map(([id, IconComp, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={effectiveMode === id}
                  className={effectiveMode === id ? 'active' : ''}
                  onClick={() => {
                    clearTimer();
                    draftRef.current = draft;
                    emitted.current = draft;
                    onChangeRef.current({ code: draft, mode: id });
                  }}
                >
                  <IconComp size={12} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="mermaid-action-btn"
            aria-label={mt('Copy Mermaid code', '复制 Mermaid 源码')}
            title={mt('Copy Mermaid code', '复制 Mermaid 源码')}
            onClick={() => void copySource()}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? mt('Copied', '已复制') : mt('Copy', '复制')}</span>
          </button>
          <button
            type="button"
            className="mermaid-action-btn"
            aria-label={mt('Download SVG', '下载 SVG')}
            title={mt('Download SVG', '下载 SVG')}
            onClick={downloadSvg}
          >
            <Download size={13} />
          </button>
        </div>
      </div>

      <div className="mermaid-body" ref={setSvgRoot}>
        {(effectiveMode === 'split' || effectiveMode === 'code') && (
          <textarea
            className="mermaid-editor-input"
            aria-label={mt('Mermaid diagram source', 'Mermaid 图表源码')}
            value={draft}
            spellCheck={false}
            readOnly={!editable}
            rows={Math.max(5, Math.min(14, draft.split('\n').length + 1))}
            onChange={(e) => updateCode(e.target.value)}
            onBlur={flush}
          />
        )}
        {(effectiveMode === 'preview' || effectiveMode === 'split') && <MermaidSvgPreview code={draft} />}
      </div>
    </div>
  );
}
