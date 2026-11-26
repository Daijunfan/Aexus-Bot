export const NODE_WIDTH = 252;
export const NODE_HEIGHT = 116;
export const NODE_HEIGHT_IMAGE = 196;
export const GAP_X = 76;
export const GAP_Y = 24;
export const CANVAS_PAD = 120;
export const MIN_ZOOM = 0.35;
export const MAX_ZOOM = 2.0;
export const GRID_BASE = 22;

export type LayoutStructure =
  | 'mindmap'
  | 'balanced'
  | 'org'
  | 'logic'
  | 'tree'
  | 'fishbone'
  | 'radial';

export type EdgeLineStyle = 'tapered' | 'curve' | 'elbow' | 'straight';

export interface MindMapPoint {
  x: number;
  y: number;
}

export interface MindMapCardLike {
  id: string;
  parentId?: string | null;
  collapsed?: boolean;
  color?: string;
  text?: string;
  editedText?: string;
  note?: string;
  tags?: unknown;
  image?: unknown;
  imageAsset?: unknown;
  mindmap?: {
    side?: 'auto' | 'left' | 'right';
    symbol?: string;
    priority?: number;
    progress?: number;
    status?: 'none' | 'todo' | 'doing' | 'done' | 'blocked';
    shape?: string;
    branchColor?: string;
    task?: { start?: string; due?: string; assignee?: string; estimate?: number };
  };
  review?: any;
  source?: { locator?: { page?: unknown } } | null;
  trace?: {
    documentId?: string;
    page?: number;
    section?: number;
    quote?: string;
    channelId?: string;
    channelPostId?: string;
    channelName?: string;
    author?: string;
    url?: string;
    conversation?: string;
    conversationTitle?: string;
    messageId?: string;
    missionPageId?: string;
    missionBlockId?: string;
    missionPageTitle?: string;
  } | null;
  position?: { x: number; y: number } | null;
}

export interface MindMapEdgeInput {
  id: string;
  from: string;
  to: string;
  dashed?: boolean;
  label?: string;
  color?: string;
  depth?: number;
}

export type ComputedMindMapEdge<T extends MindMapEdgeInput = MindMapEdgeInput> = T & {
  d: string;
  taperPath?: string;
  strokeWidth: number;
  midX: number;
  midY: number;
};

export interface SummaryBracketGeometry {
  id: string;
  title: string;
  color: string;
  bracePath: string;
  connectorPath?: string;
  labelX: number;
  labelY: number;
  side: 'left' | 'right';
}

export interface MindMapLayoutResult {
  positions: Map<string, MindMapPoint>;
  heights: Map<string, number>;
  depths: Map<string, number>;
  sides: Map<string, 'left' | 'right' | 'center'>;
  branchIndex: Map<string, number>;
  childCounts: Map<string, number>;
  hiddenCounts: Map<string, number>;
  hiddenByCollapse: Set<string>;
  minX: number;
  minY: number;
  width: number;
  height: number;
  fishboneSpines: Array<{ x1: number; y1: number; x2: number; y2: number; rootId: string }>;
}

export const clampZoom = (value: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));

export function getRootZoomScale(): number {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return 1;
  const raw = parseFloat(getComputedStyle(document.documentElement).zoom || '');
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

// Quintic ease-out curve for silky 60fps camera glide
export const easeOutQuint = (t: number): number => {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 5);
};

/**
 * Align a UTF-16 code-unit index so it never splits a valid high/low surrogate pair.
 */
export function alignUtf16Index(str: string, rawIndex: number, preferForward = false): number {
  const len = str.length;
  const idx = Math.max(0, Math.min(len, Math.floor(rawIndex)));
  if (idx <= 0 || idx >= len) return idx;
  const prev = str.charCodeAt(idx - 1);
  const curr = str.charCodeAt(idx);
  if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
    return preferForward ? idx + 1 : idx - 1;
  }
  return idx;
}

/**
 * UTF-16 surrogate-pair-safe string slice/truncation:
 * - Steps back 1 code unit when the truncation end lands on a high surrogate (0xD800..0xDBFF);
 * - Advances when the start index lands on a low surrogate (0xDC00..0xDFFF);
 * - Guarantees zero boundary lone surrogates (never producing U+FFFD replacement mojibake).
 */
export function sliceUtf16Safe(str: string, maxLen: number, start = 0): string {
  if (typeof str !== 'string' || !str) return '';
  if (!Number.isFinite(maxLen) || maxLen <= 0) return '';
  const len = str.length;
  let s = start <= 0 ? 0 : Math.min(len, Math.floor(start));
  while (s < len) {
    const code = str.charCodeAt(s);
    if (code >= 0xdc00 && code <= 0xdfff) {
      s += 1;
    } else {
      break;
    }
  }
  if (s >= len) return '';
  let e = Math.min(len, s + Math.floor(maxLen));
  while (e > s) {
    const prev = str.charCodeAt(e - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) {
      e -= 1;
    } else {
      break;
    }
  }
  return e > s ? str.slice(s, e) : '';
}

export const cardExcerpt = (card: any, limit = 200): string => {
  const text = card?.editedText || card?.text || '';
  return typeof text === 'string' ? sliceUtf16Safe(text, limit) : '';
};

export const cardTags = (card: any): string[] =>
  Array.isArray(card?.tags)
    ? card.tags.filter((tag: unknown): tag is string => typeof tag === 'string')
    : [];

export const cardPage = (card: any): number | null => {
  const page = card?.source?.locator?.page ?? card?.trace?.page;
  return typeof page === 'number' && Number.isFinite(page) ? page : null;
};

export const cardTraceChannel = (
  card: any,
): { channelId: string; channelPostId: string; channelName?: string; author?: string; url?: string } | null => {
  const t = card?.trace;
  if (!t || typeof t.channelId !== 'string' || typeof t.channelPostId !== 'string') return null;
  return {
    channelId: t.channelId,
    channelPostId: t.channelPostId,
    ...(typeof t.channelName === 'string' && t.channelName ? { channelName: t.channelName } : {}),
    ...(typeof t.author === 'string' && t.author ? { author: t.author } : {}),
    ...(typeof t.url === 'string' && t.url ? { url: t.url } : {}),
  };
};

export const cardHasDocumentLocator = (card: any): boolean => {
  const sourceDocId = card?.source?.documentId ?? card?.trace?.documentId;
  return (
    Boolean(sourceDocId) ||
    typeof card?.source?.locator?.page === 'number' ||
    typeof card?.trace?.page === 'number' ||
    typeof (card?.source?.locator?.section ?? card?.trace?.section) === 'number'
  );
};

export const buildConversationTraceUrl = (input: {
  conversation: string;
  conversationTitle?: string;
  messageId?: string;
  quoteOffset?: number;
}): string => {
  const params = new URLSearchParams();
  if (input.conversationTitle?.trim()) params.set('title', input.conversationTitle.trim());
  if (input.messageId?.trim()) params.set('msg', input.messageId.trim());
  if (
    typeof input.quoteOffset === 'number' &&
    Number.isFinite(input.quoteOffset) &&
    input.quoteOffset >= 0
  ) {
    params.set('offset', String(Math.floor(input.quoteOffset)));
  }
  const qs = params.toString();
  return 'aexus://chat/' + encodeURIComponent(input.conversation.trim()) + (qs ? '?' + qs : '');
};

export const buildMissionTraceUrl = (input: {
  missionPageId: string;
  missionBlockId?: string;
  missionPageTitle?: string;
}): string => {
  const params = new URLSearchParams();
  if (input.missionPageTitle?.trim()) params.set('title', input.missionPageTitle.trim());
  if (input.missionBlockId?.trim()) params.set('block', input.missionBlockId.trim());
  const qs = params.toString();
  return `aexus://mission/${encodeURIComponent(input.missionPageId.trim())}${qs ? `?${qs}` : ''}`;
};

export const cardTraceConversation = (
  card: any,
): {
  conversation: string;
  conversationTitle?: string;
  messageId?: string;
  author?: string;
  quote?: string;
  quoteOffset?: number;
} | null => {
  const t = card?.trace;
  if (!t || typeof t !== 'object') return null;
  const directOffset =
    typeof t.quoteOffset === 'number' && Number.isFinite(t.quoteOffset) && t.quoteOffset >= 0
      ? Math.floor(t.quoteOffset)
      : undefined;
  if (typeof t.conversation === 'string' && t.conversation.trim()) {
    return {
      conversation: t.conversation.trim(),
      ...(typeof t.conversationTitle === 'string' && t.conversationTitle.trim()
        ? { conversationTitle: t.conversationTitle.trim() }
        : {}),
      ...(typeof t.messageId === 'string' && t.messageId.trim() ? { messageId: t.messageId.trim() } : {}),
      ...(typeof t.author === 'string' && t.author.trim() ? { author: t.author.trim() } : {}),
      ...(typeof t.quote === 'string' && t.quote.trim() ? { quote: t.quote.trim() } : {}),
      ...(directOffset !== undefined ? { quoteOffset: directOffset } : {}),
    };
  }
  if (typeof t.url === 'string' && t.url.startsWith('aexus://chat/')) {
    try {
      const rest = t.url.slice('aexus://chat/'.length);
      const [rawConv, rawQuery = ''] = rest.split('?');
      const conversation = decodeURIComponent(rawConv || '').trim();
      if (!conversation) return null;
      const params = new URLSearchParams(rawQuery);
      const title = params.get('title')?.trim();
      const msg = params.get('msg')?.trim();
      const rawOff = params.get('offset');
      const parsedOff = rawOff !== null && rawOff.trim() !== '' ? Number(rawOff) : Number.NaN;
      const urlOffset =
        directOffset ??
        (Number.isFinite(parsedOff) && parsedOff >= 0 ? Math.floor(parsedOff) : undefined);
      return {
        conversation,
        ...(title ? { conversationTitle: title } : {}),
        ...(msg ? { messageId: msg } : {}),
        ...(typeof t.author === 'string' && t.author.trim() ? { author: t.author.trim() } : {}),
        ...(typeof t.quote === 'string' && t.quote.trim() ? { quote: t.quote.trim() } : {}),
        ...(urlOffset !== undefined ? { quoteOffset: urlOffset } : {}),
      };
    } catch {
      return null;
    }
  }
  return null;
};

export const cardTraceMission = (
  card: any,
): {
  missionPageId: string;
  missionBlockId?: string;
  missionPageTitle?: string;
  quote?: string;
} | null => {
  const t = card?.trace;
  if (!t || typeof t !== 'object') return null;
  if (typeof t.missionPageId === 'string' && t.missionPageId.trim()) {
    return {
      missionPageId: t.missionPageId.trim(),
      ...(typeof t.missionBlockId === 'string' && t.missionBlockId.trim()
        ? { missionBlockId: t.missionBlockId.trim() }
        : {}),
      ...(typeof t.missionPageTitle === 'string' && t.missionPageTitle.trim()
        ? { missionPageTitle: t.missionPageTitle.trim() }
        : {}),
      ...(typeof t.quote === 'string' && t.quote.trim() ? { quote: t.quote.trim() } : {}),
    };
  }
  if (typeof t.url === 'string' && t.url.startsWith('aexus://mission/')) {
    try {
      const withoutScheme = t.url.slice('aexus://mission/'.length);
      const [beforeHash, hashPart = ''] = withoutScheme.split('#');
      const [rawPageId, rawQuery = ''] = beforeHash.split('?');
      const missionPageId = decodeURIComponent(rawPageId || '').trim();
      if (!missionPageId) return null;
      const params = new URLSearchParams(rawQuery);
      const title = params.get('title')?.trim() || (typeof t.author === 'string' ? t.author.trim() : '');
      const block = params.get('block')?.trim() || (hashPart ? decodeURIComponent(hashPart).trim() : '');
      return {
        missionPageId,
        ...(block ? { missionBlockId: block } : {}),
        ...(title ? { missionPageTitle: title } : {}),
        ...(typeof t.quote === 'string' && t.quote.trim() ? { quote: t.quote.trim() } : {}),
      };
    } catch {
      return null;
    }
  }
  return null;
};

export type JumpSourceDomain = 'document' | 'channel' | 'chat' | 'mission';

export type FsrsMasteryState = 'none' | 'due' | 'learning' | 'mastered';

export const cardFsrsMastery = (card: any, nowMs = Date.now()): FsrsMasteryState => {
  const rev = card?.review;
  if (!rev || rev.enabled === false) return 'none';
  const variants: any[] = Array.isArray(rev.variants) && rev.variants.length > 0 ? rev.variants : [];
  let schedule = rev.schedule;
  if (variants.length > 0) {
    schedule = variants.reduce((earliest, v) => {
      if (!earliest?.due) return v?.schedule ?? earliest;
      if (!v?.schedule?.due) return earliest;
      return new Date(v.schedule.due).getTime() <= new Date(earliest.due).getTime()
        ? v.schedule
        : earliest;
    }, variants[0]?.schedule ?? rev.schedule);
  }
  const dueRaw = schedule?.due;
  const dueMs = dueRaw ? new Date(dueRaw).getTime() : Number.NaN;
  if (!Number.isFinite(dueMs) || dueMs <= nowMs) return 'due';
  const stability = Number(schedule?.stability ?? 0);
  const scheduledDays = Number(schedule?.scheduled_days ?? 0);
  const reps = Number(schedule?.reps ?? (Array.isArray(rev.logs) ? rev.logs.length : 0));
  const state = Number(schedule?.state ?? 0);
  if (stability >= 5 || scheduledDays >= 4 || (state === 2 && reps >= 2)) {
    return 'mastered';
  }
  return 'learning';
};

export const estimateCardNodeHeight = (card: any): number => {
  const asset = typeof card?.imageAsset === 'string' ? card.imageAsset : '';
  const hasRealImage = Boolean(
    card?.image &&
      asset &&
      card?.image?.kind !== 'text-image' &&
      !asset.toLowerCase().endsWith('.svg') &&
      (card?.image === true || !String(card?.text || '').trim()),
  );
  if (hasRealImage) return NODE_HEIGHT_IMAGE;
  let h = 54;
  const rawTitle = String(card?.title || '').trim();
  const excerpt = cardExcerpt(card, 160).trim();
  const normTitle = rawTitle.replace(/\s+/g, ' ').replace(/[…\.]+$/, '');
  const normExcerpt = excerpt.replace(/\s+/g, ' ');
  const showSeparateExcerpt = Boolean(
    excerpt &&
      normExcerpt !== normTitle &&
      !(normTitle.length >= 6 && normExcerpt.startsWith(normTitle)),
  );
  if (rawTitle.length > 18 || excerpt.length > 18) h += 18;
  if (showSeparateExcerpt) h += excerpt.length > 56 ? 40 : 24;
  if (card?.note) {
    const noteStr = String(card.note);
    const todoMatches = noteStr.match(/^\s*[-*]\s+\[[ xX]\]/gm);
    if (todoMatches && todoMatches.length > 0) {
      h += Math.min(3, todoMatches.length) * 20 + 16;
    } else {
      h += noteStr.length > 50 ? 34 : 20;
    }
  }
  const mm = card?.mindmap;
  if (mm?.priority || (mm?.status && mm.status !== 'none') || (mm?.progress ?? 0) > 0) {
    h += 22;
  }
  return Math.max(88, h);
};

export function computeMindMapLayout(params: {
  cards: readonly MindMapCardLike[];
  cardById?: ReadonlyMap<string, MindMapCardLike>;
  draggedPositions: Readonly<Record<string, MindMapPoint>>;
  layoutStructure: LayoutStructure;
  measuredHeights: Readonly<Record<string, number>>;
  focusRootId?: string | null;
}): MindMapLayoutResult {
  const { cards, draggedPositions, layoutStructure, measuredHeights, focusRootId } = params;
  const cardById =
    params.cardById ?? new Map<string, MindMapCardLike>(cards.map((card) => [card.id, card]));

  const positions = new Map<string, MindMapPoint>();
  const heights = new Map<string, number>();
  const depths = new Map<string, number>();
  const sides = new Map<string, 'left' | 'right' | 'center'>();
  const branchIndex = new Map<string, number>();
  const children = new Map<string, MindMapCardLike[]>();
  const fishboneSpines: Array<{ x1: number; y1: number; x2: number; y2: number; rootId: string }> =
    [];

  for (const card of cards) {
    const cid = String(card.id);
    children.set(cid, []);
    heights.set(cid, measuredHeights[cid] ?? estimateCardNodeHeight(card));
  }

  let roots: MindMapCardLike[] = [];
  for (const card of cards) {
    const parent = card.parentId ? cardById.get(card.parentId) : null;
    if (parent && parent.id !== card.id) children.get(String(parent.id))?.push(card);
    else roots.push(card);
  }

  // Optional Hoist / Focus Branch scoping
  const hiddenByCollapse = new Set<string>();
  if (focusRootId && cardById.has(focusRootId)) {
    const allowed = new Set<string>();
    const collectSub = (id: string) => {
      if (allowed.has(id)) return;
      allowed.add(id);
      for (const kid of children.get(id) ?? []) collectSub(String(kid.id));
    };
    collectSub(focusRootId);
    for (const card of cards) {
      if (!allowed.has(String(card.id))) hiddenByCollapse.add(String(card.id));
    }
    roots = [cardById.get(focusRootId)!];
  }

  const collectHidden = (id: string, seen: Set<string>) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const kid of children.get(id) ?? []) {
      hiddenByCollapse.add(kid.id);
      collectHidden(String(kid.id), seen);
    }
  };
  for (const card of cards) {
    if (card.collapsed && !hiddenByCollapse.has(String(card.id))) {
      collectHidden(String(card.id), new Set());
    }
  }

  // Annotate depth & level-1 branch index for rainbow theme inheritance
  const tagMeta = (
    card: MindMapCardLike,
    depth: number,
    bIdx: number,
    seen: Set<string>,
  ) => {
    const cid = String(card.id);
    if (seen.has(cid)) return;
    seen.add(cid);
    depths.set(cid, depth);
    branchIndex.set(cid, bIdx);
    const kids = children.get(cid) ?? [];
    kids.forEach((kid, idx) => {
      tagMeta(kid, depth + 1, depth === 0 ? idx : bIdx, seen);
    });
  };
  roots.forEach((root, rIdx) => tagMeta(root, 0, rIdx, new Set()));

  // Subtree vertical span estimator for balanced / fishbone layouts
  const subtreeSpanCache = new Map<string, number>();
  const measureSubtreeHeight = (card: MindMapCardLike, vGap: number, seen: Set<string>): number => {
    const cid = String(card.id);
    if (subtreeSpanCache.has(cid)) return subtreeSpanCache.get(cid)!;
    if (seen.has(cid)) return heights.get(cid) ?? NODE_HEIGHT;
    seen.add(cid);
    const selfH = heights.get(cid) ?? NODE_HEIGHT;
    const kids = card.collapsed ? [] : children.get(cid) ?? [];
    if (kids.length === 0) {
      subtreeSpanCache.set(cid, selfH);
      return selfH;
    }
    let total = 0;
    for (let i = 0; i < kids.length; i++) {
      total += measureSubtreeHeight(kids[i], vGap, seen);
      if (i > 0) total += vGap;
    }
    const res = Math.max(selfH, total);
    subtreeSpanCache.set(cid, res);
    return res;
  };

  const visiting = new Set<string>();

  if (layoutStructure === 'balanced') {
    // True XMind Balanced Two-Side MindMap!
    const hGap = GAP_X;
    const vGap = GAP_Y;
    let forestY = 0;

    const placeBranch = (
      card: MindMapCardLike,
      depth: number,
      dir: 1 | -1,
      originX: number,
      cursorRef: { y: number },
    ): number => {
      const cid = String(card.id);
      if (visiting.has(cid)) return cursorRef.y;
      visiting.add(cid);
      sides.set(cid, dir === 1 ? 'right' : 'left');
      const h = heights.get(cid) ?? NODE_HEIGHT;
      const kids = card.collapsed ? [] : children.get(cid) ?? [];
      let y: number;
      if (kids.length === 0) {
        y = cursorRef.y;
        cursorRef.y += h + vGap;
      } else {
        const startY = cursorRef.y;
        const ys = kids.map((kid) => placeBranch(kid, depth + 1, dir, originX, cursorRef));
        const lastKidH = heights.get(String(kids[kids.length - 1].id)) ?? NODE_HEIGHT;
        const mid = (ys[0] + ys[ys.length - 1] + lastKidH) / 2;
        y = Math.max(startY, Math.round(mid - h / 2));
        cursorRef.y = Math.max(cursorRef.y, y + h + vGap);
      }
      const x =
        dir === 1
          ? originX + depth * (NODE_WIDTH + hGap)
          : originX - depth * (NODE_WIDTH + hGap);
      positions.set(cid, { x, y });
      visiting.delete(cid);
      return y;
    };

    roots.forEach((root) => {
      const rootId = String(root.id);
      const rootH = heights.get(rootId) ?? NODE_HEIGHT;
      const kids = root.collapsed ? [] : children.get(rootId) ?? [];
      sides.set(rootId, 'center');

      if (kids.length <= 1) {
        const cursor = { y: forestY };
        let rootY = forestY;
        if (kids.length === 1) {
          const childY = placeBranch(kids[0], 1, 1, 0, cursor);
          const childH = heights.get(String(kids[0].id)) ?? NODE_HEIGHT;
          rootY = Math.round(childY + childH / 2 - rootH / 2);
          cursor.y = Math.max(cursor.y, rootY + rootH + vGap);
        } else {
          cursor.y += rootH + vGap;
        }
        positions.set(rootId, { x: 0, y: rootY });
        forestY = cursor.y + 34;
        return;
      }

      // Split Level-1 children symmetrically between Right and Left sides by subtree height
      const rightKids: MindMapCardLike[] = [];
      const leftKids: MindMapCardLike[] = [];
      let rightSum = 0;
      let leftSum = 0;

      for (const kid of kids) {
        const span = measureSubtreeHeight(kid, vGap, new Set()) + vGap;
        const forced = kid.mindmap?.side;
        if (forced === 'left') {
          leftKids.push(kid);
          leftSum += span;
        } else if (forced === 'right') {
          rightKids.push(kid);
          rightSum += span;
        } else if (rightKids.length === 0 || rightSum <= leftSum) {
          rightKids.push(kid);
          rightSum += span;
        } else {
          leftKids.push(kid);
          leftSum += span;
        }
      }

      // Place each side independently starting from 0, then align their vertical centers!
      const rightCursor = { y: 0 };
      const rightYs = rightKids.map((k) => placeBranch(k, 1, 1, 0, rightCursor));
      const rightTotal = Math.max(rootH, rightCursor.y - (rightKids.length > 0 ? vGap : 0));

      const leftCursor = { y: 0 };
      const leftYs = leftKids.map((k) => placeBranch(k, 1, -1, 0, leftCursor));
      const leftTotal = Math.max(rootH, leftCursor.y - (leftKids.length > 0 ? vGap : 0));

      const treeTotal = Math.max(rightTotal, leftTotal, rootH);
      const rightShift = forestY + Math.round((treeTotal - rightTotal) / 2);
      const leftShift = forestY + Math.round((treeTotal - leftTotal) / 2);

      const shiftSubtree = (card: MindMapCardLike, dy: number, seen: Set<string>) => {
        const cid = String(card.id);
        if (seen.has(cid)) return;
        seen.add(cid);
        const pos = positions.get(cid);
        if (pos) positions.set(cid, { x: pos.x, y: pos.y + dy });
        if (!card.collapsed) {
          for (const k of children.get(cid) ?? []) shiftSubtree(k, dy, seen);
        }
      };

      if (rightShift !== 0) rightKids.forEach((k) => shiftSubtree(k, rightShift, new Set()));
      if (leftShift !== 0) leftKids.forEach((k) => shiftSubtree(k, leftShift, new Set()));
      void rightYs;
      void leftYs;

      const rootY = forestY + Math.round((treeTotal - rootH) / 2);
      positions.set(rootId, { x: 0, y: rootY });
      forestY += treeTotal + 54;
    });

    for (const card of cards) {
      if (hiddenByCollapse.has(card.id)) continue;
      if (!positions.has(card.id)) {
        const c = { y: forestY };
        placeBranch(card, 0, 1, 0, c);
        forestY = c.y + 34;
      }
    }
  } else if (layoutStructure === 'org') {
    // Top-down Vertical Org Chart using real per-depth max heights
    const depthMaxH = new Map<number, number>();
    const measureOrgDepths = (card: MindMapCardLike, depth: number) => {
      if (visiting.has(card.id)) return;
      visiting.add(card.id);
      const h = heights.get(String(card.id)) ?? NODE_HEIGHT;
      depthMaxH.set(depth, Math.max(depthMaxH.get(depth) ?? NODE_HEIGHT, h));
      if (!card.collapsed) {
        for (const kid of children.get(String(card.id)) ?? []) {
          measureOrgDepths(kid, depth + 1);
        }
      }
      visiting.delete(card.id);
    };
    roots.forEach((r) => measureOrgDepths(r, 0));
    const depthY = new Map<number, number>();
    let yAcc = 0;
    const maxDepth = Math.max(0, ...depthMaxH.keys());
    for (let d = 0; d <= maxDepth + 1; d++) {
      depthY.set(d, yAcc);
      yAcc += (depthMaxH.get(d) ?? NODE_HEIGHT) + 64;
    }

    let xCursor = 0;
    const placeOrg = (card: MindMapCardLike, depth: number): number => {
      if (visiting.has(card.id)) return xCursor;
      visiting.add(card.id);
      sides.set(String(card.id), 'center');
      const kids = card.collapsed ? [] : children.get(String(card.id)) ?? [];
      let x: number;
      if (kids.length === 0) {
        x = xCursor;
        xCursor += NODE_WIDTH + 34;
      } else {
        const xs = kids.map((kid) => placeOrg(kid, depth + 1));
        x = (xs[0] + xs[xs.length - 1]) / 2;
      }
      positions.set(card.id, { x, y: depthY.get(depth) ?? depth * (NODE_HEIGHT + 64) });
      visiting.delete(card.id);
      return x;
    };
    roots.forEach((root) => {
      placeOrg(root, 0);
      xCursor += 28;
    });
    for (const card of cards) {
      if (hiddenByCollapse.has(card.id)) continue;
      if (!positions.has(card.id)) placeOrg(card, 0);
    }
  } else if (layoutStructure === 'tree') {
    // Compact Indented Tree on Canvas
    let yCursor = 0;
    const placeTree = (card: MindMapCardLike, depth: number) => {
      if (visiting.has(card.id)) return;
      visiting.add(card.id);
      sides.set(String(card.id), 'right');
      const h = heights.get(String(card.id)) ?? NODE_HEIGHT;
      positions.set(card.id, { x: depth * 56, y: yCursor });
      yCursor += h + 18;
      const kids = card.collapsed ? [] : children.get(String(card.id)) ?? [];
      kids.forEach((kid) => placeTree(kid, depth + 1));
      visiting.delete(card.id);
    };
    roots.forEach((root) => {
      placeTree(root, 0);
      yCursor += 18;
    });
    for (const card of cards) {
      if (hiddenByCollapse.has(card.id)) continue;
      if (!positions.has(card.id)) placeTree(card, 0);
    }
  } else if (layoutStructure === 'fishbone') {
    // Ishikawa Fishbone Causal Diagram (Head on right, bones alternating above/below spine)
    const vGap = 20;
    let spineOffsetY = 0;

    const placeSubLeaves = (
      card: MindMapCardLike,
      startX: number,
      startY: number,
      dirY: -1 | 1,
    ): { usedH: number; minX: number } => {
      const kids = card.collapsed ? [] : children.get(String(card.id)) ?? [];
      let curY = startY;
      let minX = startX;
      for (const kid of kids) {
        const cid = String(kid.id);
        const h = heights.get(cid) ?? NODE_HEIGHT;
        const leafX = startX - 36;
        const leafY = dirY === -1 ? curY - h - vGap : curY + vGap;
        positions.set(cid, { x: leafX, y: leafY });
        sides.set(cid, 'left');
        minX = Math.min(minX, leafX);
        curY = dirY === -1 ? leafY : leafY + h;
        // Flatten deeper descendants neatly leftward so zero overlap ever happens
        const grandKids = kid.collapsed ? [] : children.get(cid) ?? [];
        grandKids.forEach((gk, gIdx) => {
          const gcid = String(gk.id);
          const gx = leafX - (gIdx + 1) * (NODE_WIDTH + 28);
          positions.set(gcid, { x: gx, y: leafY });
          sides.set(gcid, 'left');
          minX = Math.min(minX, gx);
        });
      }
      return { usedH: Math.abs(curY - startY), minX };
    };

    roots.forEach((root) => {
      const rootId = String(root.id);
      const rootH = heights.get(rootId) ?? NODE_HEIGHT;
      const kids = root.collapsed ? [] : children.get(rootId) ?? [];
      sides.set(rootId, 'center');

      if (kids.length === 0) {
        positions.set(rootId, { x: 0, y: spineOffsetY });
        spineOffsetY += rootH + 64;
        return;
      }

      const upperKids: MindMapCardLike[] = [];
      const lowerKids: MindMapCardLike[] = [];
      kids.forEach((kid, idx) => {
        if (idx % 2 === 0) upperKids.push(kid);
        else lowerKids.push(kid);
      });

      const ribPitch = NODE_WIDTH + 96;
      const cols = Math.max(upperKids.length, lowerKids.length);
      const spineLength = Math.max(360, cols * ribPitch + 120);

      // Estimate max vertical extents above & below spine
      const branchExtent = (k: MindMapCardLike) => {
        const selfH = heights.get(String(k.id)) ?? NODE_HEIGHT;
        const subs = k.collapsed ? [] : children.get(String(k.id)) ?? [];
        const subTotal = subs.reduce(
          (acc, s) => acc + (heights.get(String(s.id)) ?? NODE_HEIGHT) + vGap,
          0,
        );
        return selfH + subTotal + 56;
      };
      const maxTop = upperKids.reduce((m, k) => Math.max(m, branchExtent(k)), 140);
      const maxBottom = lowerKids.reduce((m, k) => Math.max(m, branchExtent(k)), 140);

      const spineY = spineOffsetY + maxTop;
      const headX = spineLength;
      positions.set(rootId, { x: headX, y: Math.round(spineY - rootH / 2) });
      fishboneSpines.push({ x1: -24, y1: spineY, x2: headX, y2: spineY, rootId });

      upperKids.forEach((kid, idx) => {
        const cid = String(kid.id);
        const h = heights.get(cid) ?? NODE_HEIGHT;
        const colX = headX - 96 - idx * ribPitch - NODE_WIDTH;
        const topY = spineY - 58 - h;
        const res = placeSubLeaves(kid, colX, topY, -1);
        void res;
        positions.set(cid, { x: colX, y: topY });
        sides.set(cid, 'left');
      });

      lowerKids.forEach((kid, idx) => {
        const cid = String(kid.id);
        const colX = headX - 136 - idx * ribPitch - NODE_WIDTH;
        const botY = spineY + 58;
        const res = placeSubLeaves(kid, colX, botY + (heights.get(cid) ?? NODE_HEIGHT), 1);
        void res;
        positions.set(cid, { x: colX, y: botY });
        sides.set(cid, 'left');
      });

      spineOffsetY = spineY + maxBottom + 64;
    });

    for (const card of cards) {
      if (hiddenByCollapse.has(card.id)) continue;
      if (!positions.has(card.id)) {
        positions.set(card.id, { x: 0, y: spineOffsetY });
        spineOffsetY += (heights.get(String(card.id)) ?? NODE_HEIGHT) + 32;
      }
    }
  } else if (layoutStructure === 'radial') {
    // Radial MindMap (Central topic surrounded by orbital rings with zero overlap)
    let centerXOffset = 0;

    const countLeaves = (card: MindMapCardLike, seen: Set<string>): number => {
      const cid = String(card.id);
      if (seen.has(cid)) return 1;
      seen.add(cid);
      const kids = card.collapsed ? [] : children.get(cid) ?? [];
      if (kids.length === 0) return 1;
      return kids.reduce((sum, k) => sum + countLeaves(k, seen), 0);
    };

    roots.forEach((root) => {
      const rootId = String(root.id);
      const rootH = heights.get(rootId) ?? NODE_HEIGHT;
      const kids = root.collapsed ? [] : children.get(rootId) ?? [];
      sides.set(rootId, 'center');

      if (kids.length === 0) {
        positions.set(rootId, { x: centerXOffset, y: 0 });
        centerXOffset += NODE_WIDTH + 90;
        return;
      }

      const totalLeaves = Math.max(1, countLeaves(root, new Set()));
      const r1 = Math.max(300, Math.round((kids.length * 165) / (2 * Math.PI)) + 160);
      const maxOrbit = r1 + 360;
      const cx = centerXOffset + maxOrbit;
      const cy = maxOrbit;
      positions.set(rootId, {
        x: Math.round(cx - NODE_WIDTH / 2),
        y: Math.round(cy - rootH / 2),
      });

      const placeRing = (
        nodes: MindMapCardLike[],
        startAngle: number,
        endAngle: number,
        radius: number,
        depth: number,
      ) => {
        const weights = nodes.map((n) => countLeaves(n, new Set()));
        const sumW = weights.reduce((a, b) => a + b, 0) || 1;
        let curAngle = startAngle;
        nodes.forEach((node, idx) => {
          const cid = String(node.id);
          const span = ((endAngle - startAngle) * weights[idx]) / sumW;
          const midAngle = curAngle + span / 2;
          const h = heights.get(cid) ?? NODE_HEIGHT;
          const nx = Math.round(cx + Math.cos(midAngle) * radius - NODE_WIDTH / 2);
          const ny = Math.round(cy + Math.sin(midAngle) * radius - h / 2);
          positions.set(cid, { x: nx, y: ny });
          sides.set(cid, Math.cos(midAngle) >= 0 ? 'right' : 'left');
          const subKids = node.collapsed ? [] : children.get(cid) ?? [];
          if (subKids.length > 0 && depth < 5) {
            const nextRadius = radius + Math.max(NODE_WIDTH + 68, 310);
            placeRing(subKids, curAngle, curAngle + span, nextRadius, depth + 1);
          }
          curAngle += span;
        });
      };

      placeRing(kids, -Math.PI / 2, Math.PI * 1.5, r1, 1);
      centerXOffset += maxOrbit * 2 + NODE_WIDTH + 120;
    });

    for (const card of cards) {
      if (hiddenByCollapse.has(card.id)) continue;
      if (!positions.has(card.id)) {
        positions.set(card.id, { x: centerXOffset, y: 0 });
        centerXOffset += NODE_WIDTH + 48;
      }
    }
  } else {
    // 'mindmap' (classic horizontal right) or 'logic' (tight top-aligned horizontal)
    const hGap = layoutStructure === 'logic' ? 54 : GAP_X;
    const vGap = layoutStructure === 'logic' ? 18 : GAP_Y;
    let cursor = 0;
    const placeHorizontal = (card: MindMapCardLike, depth: number): number => {
      if (visiting.has(card.id)) return cursor;
      visiting.add(card.id);
      sides.set(String(card.id), depth === 0 ? 'center' : 'right');
      const h = heights.get(String(card.id)) ?? NODE_HEIGHT;
      const kids = card.collapsed ? [] : children.get(String(card.id)) ?? [];
      let y: number;
      if (kids.length === 0) {
        y = cursor;
        cursor += h + vGap;
      } else {
        const startCursor = cursor;
        const ys = kids.map((kid) => placeHorizontal(kid, depth + 1));
        const lastKidId = String(kids[kids.length - 1].id);
        const lastKidH = heights.get(lastKidId) ?? NODE_HEIGHT;
        const spanMid = (ys[0] + ys[ys.length - 1] + lastKidH) / 2;
        y =
          layoutStructure === 'logic'
            ? ys[0]
            : Math.max(startCursor, Math.round(spanMid - h / 2));
        cursor = Math.max(cursor, y + h + vGap);
      }
      positions.set(card.id, { x: depth * (NODE_WIDTH + hGap), y });
      visiting.delete(card.id);
      return y;
    };
    roots.forEach((root) => placeHorizontal(root, 0));
    for (const card of cards) {
      if (hiddenByCollapse.has(card.id)) continue;
      if (!positions.has(card.id)) placeHorizontal(card, 0);
    }
  }

  for (const card of cards) {
    if (hiddenByCollapse.has(card.id)) continue;
    const dragged = draggedPositions[card.id];
    const stored = card.position;
    if (dragged) positions.set(card.id, dragged);
    else if (
      (layoutStructure === 'mindmap' || layoutStructure === 'balanced') &&
      !focusRootId &&
      stored &&
      Number.isFinite(stored.x) &&
      Number.isFinite(stored.y)
    ) {
      positions.set(card.id, { x: stored.x, y: stored.y });
    }
  }

  const childCounts = new Map<string, number>();
  for (const [id, kids] of children) childCounts.set(id, kids.length);

  const hiddenCounts = new Map<string, number>();
  const countDescendants = (id: string, seen: Set<string>): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    let total = 0;
    for (const kid of children.get(id) ?? []) total += 1 + countDescendants(String(kid.id), seen);
    return total;
  };
  for (const card of cards) {
    if (card.collapsed) hiddenCounts.set(card.id, countDescendants(String(card.id), new Set()));
  }

  let minX = 0;
  let minY = 0;
  let maxX = NODE_WIDTH;
  let maxY = NODE_HEIGHT;
  positions.forEach((position, id) => {
    const h = heights.get(String(id)) ?? NODE_HEIGHT;
    minX = Math.min(minX, position.x);
    minY = Math.min(minY, position.y);
    maxX = Math.max(maxX, position.x + NODE_WIDTH);
    maxY = Math.max(maxY, position.y + h);
  });

  // Shift coordinates cleanly if balanced/radial/fishbone went negative so SVG origin stays >= 0
  const autoShiftNegativeOrigin =
    layoutStructure === 'balanced' || layoutStructure === 'radial' || layoutStructure === 'fishbone';
  const shiftX = autoShiftNegativeOrigin && minX < 0 ? Math.abs(minX) + CANVAS_PAD : 0;
  const shiftY = autoShiftNegativeOrigin && minY < 0 ? Math.abs(minY) + CANVAS_PAD : 0;
  if (shiftX > 0 || shiftY > 0) {
    positions.forEach((pos, id) => {
      positions.set(id, { x: pos.x + shiftX, y: pos.y + shiftY });
    });
    fishboneSpines.forEach((s) => {
      s.x1 += shiftX;
      s.x2 += shiftX;
      s.y1 += shiftY;
      s.y2 += shiftY;
    });
    minX += shiftX;
    maxX += shiftX;
    minY += shiftY;
    maxY += shiftY;
  }

  return {
    positions,
    heights,
    depths,
    sides,
    branchIndex,
    childCounts,
    hiddenCounts,
    hiddenByCollapse,
    minX,
    minY,
    width: Math.max(NODE_WIDTH, maxX) + CANVAS_PAD * 2,
    height: Math.max(NODE_HEIGHT, maxY) + CANVAS_PAD * 2,
    fishboneSpines,
  };
}

function buildTaperedBezier(
  x1: number,
  y1: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x2: number,
  y2: number,
  startHalfW: number,
  endHalfW: number,
): string {
  const top = `M ${x1} ${y1 - startHalfW} C ${cx1} ${cy1 - startHalfW * 0.65}, ${cx2} ${cy2 - endHalfW}, ${x2} ${y2 - endHalfW}`;
  const bot = `L ${x2} ${y2 + endHalfW} C ${cx2} ${cy2 + endHalfW}, ${cx1} ${cy1 + startHalfW * 0.65}, ${x1} ${y1 + startHalfW} Z`;
  return `${top} ${bot}`;
}

export function computeMindMapEdges<T extends MindMapEdgeInput>(
  edges: readonly T[],
  positions: ReadonlyMap<string, MindMapPoint>,
  heights: ReadonlyMap<string, number>,
  layoutStructure: LayoutStructure,
  lineStyle: EdgeLineStyle = 'tapered',
): ComputedMindMapEdge<T>[] {
  return edges.map((edge) => {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    if (!from || !to) return { ...edge, d: '', strokeWidth: 1.8, midX: 0, midY: 0 };
    const fromH = heights.get(String(edge.from)) ?? NODE_HEIGHT;
    const toH = heights.get(String(edge.to)) ?? NODE_HEIGHT;
    const depth = edge.depth ?? 1;
    const strokeWidth = depth <= 1 ? 2.8 : depth === 2 ? 2.0 : 1.5;

    if (edge.dashed) {
      const fromCenterX = from.x + NODE_WIDTH / 2;
      const toCenterX = to.x + NODE_WIDTH / 2;
      const sameColumn = Math.abs(fromCenterX - toCenterX) < NODE_WIDTH * 0.6;
      if (sameColumn) {
        const x1 = from.x + NODE_WIDTH;
        const y1 = from.y + fromH / 2;
        const x2 = to.x + NODE_WIDTH;
        const y2 = to.y + toH / 2;
        const bow = Math.max(48, Math.min(110, Math.abs(y2 - y1) * 0.35));
        return {
          ...edge,
          d: `M ${x1} ${y1} C ${x1 + bow} ${y1}, ${x2 + bow} ${y2}, ${x2} ${y2}`,
          strokeWidth: 1.7,
          midX: Math.max(x1, x2) + bow * 0.72,
          midY: (y1 + y2) / 2,
        };
      }
      const leftToRight = fromCenterX <= toCenterX;
      const x1 = leftToRight ? from.x + NODE_WIDTH : from.x;
      const y1 = from.y + fromH / 2;
      const x2 = leftToRight ? to.x : to.x + NODE_WIDTH;
      const y2 = to.y + toH / 2;
      const midX = (x1 + x2) / 2;
      const arcY = Math.min(y1, y2) - 46;
      return {
        ...edge,
        d: `M ${x1} ${y1} Q ${midX} ${arcY}, ${x2} ${y2}`,
        strokeWidth: 1.7,
        midX,
        midY: (y1 + y2) * 0.25 + arcY * 0.5,
      };
    }

    if (layoutStructure === 'org') {
      const x1 = from.x + NODE_WIDTH / 2;
      const y1 = from.y + fromH;
      const x2 = to.x + NODE_WIDTH / 2;
      const y2 = to.y;
      if (lineStyle === 'elbow') {
        const midY = (y1 + y2) / 2;
        const r = Math.min(10, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 4);
        const dir = x2 >= x1 ? 1 : -1;
        const d =
          Math.abs(x2 - x1) < 2
            ? `M ${x1} ${y1} L ${x2} ${y2}`
            : `M ${x1} ${y1} L ${x1} ${midY - r} Q ${x1} ${midY} ${x1 + dir * r} ${midY} L ${x2 - dir * r} ${midY} Q ${x2} ${midY} ${x2} ${midY + r} L ${x2} ${y2}`;
        return { ...edge, d, strokeWidth, midX: (x1 + x2) / 2, midY };
      }
      if (lineStyle === 'straight') {
        return {
          ...edge,
          d: `M ${x1} ${y1} L ${x2} ${y2}`,
          strokeWidth,
          midX: (x1 + x2) / 2,
          midY: (y1 + y2) / 2,
        };
      }
      const bend = Math.max(28, Math.abs(y2 - y1) / 2);
      return {
        ...edge,
        d: `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`,
        strokeWidth,
        midX: (x1 + x2) / 2,
        midY: (y1 + y2) / 2,
      };
    }

    if (layoutStructure === 'tree') {
      const x1 = from.x + 24;
      const y1 = from.y + fromH;
      const x2 = to.x;
      const y2 = to.y + toH / 2;
      const r = 8;
      const d =
        Math.abs(y2 - y1) > r * 2
          ? `M ${x1} ${y1} L ${x1} ${y2 - r} Q ${x1} ${y2} ${x1 + r} ${y2} L ${x2} ${y2}`
          : `M ${x1} ${y1} L ${x1} ${y2} L ${x2} ${y2}`;
      return { ...edge, d, strokeWidth, midX: x1, midY: y2 };
    }

    if (layoutStructure === 'fishbone') {
      if (depth <= 1) {
        // Angled rib connecting from main spine up/down into level-1 bone topic
        const spineY = from.y + fromH / 2;
        const ribBaseX = to.x + NODE_WIDTH + 34;
        const targetX = to.x + NODE_WIDTH;
        const targetY = to.y + toH / 2;
        return {
          ...edge,
          d: `M ${ribBaseX} ${spineY} L ${targetX} ${targetY}`,
          strokeWidth: 2.6,
          midX: (ribBaseX + targetX) / 2,
          midY: (spineY + targetY) / 2,
        };
      }
      const x1 = from.x + NODE_WIDTH - 24;
      const y1 = from.y + fromH / 2;
      const x2 = to.x + NODE_WIDTH;
      const y2 = to.y + toH / 2;
      return {
        ...edge,
        d: `M ${x1} ${y1} L ${x1} ${y2} L ${x2} ${y2}`,
        strokeWidth: 1.7,
        midX: (x1 + x2) / 2,
        midY: y2,
      };
    }

    if (layoutStructure === 'radial') {
      const fx = from.x + NODE_WIDTH / 2;
      const fy = from.y + fromH / 2;
      const tx = to.x + NODE_WIDTH / 2;
      const ty = to.y + toH / 2;
      const dx = tx - fx;
      const dy = ty - fy;
      const x1 = Math.abs(dx) > Math.abs(dy) ? (dx >= 0 ? from.x + NODE_WIDTH : from.x) : fx;
      const y1 = Math.abs(dx) > Math.abs(dy) ? fy : dy >= 0 ? from.y + fromH : from.y;
      const x2 = Math.abs(dx) > Math.abs(dy) ? (dx >= 0 ? to.x : to.x + NODE_WIDTH) : tx;
      const y2 = Math.abs(dx) > Math.abs(dy) ? ty : dy >= 0 ? to.y : to.y + toH;
      if (lineStyle === 'straight') {
        return { ...edge, d: `M ${x1} ${y1} L ${x2} ${y2}`, strokeWidth, midX: (x1 + x2) / 2, midY: (y1 + y2) / 2 };
      }
      const cx1 = x1 + (x2 - x1) * 0.48;
      const cy1 = y1;
      const cx2 = x2 - (x2 - x1) * 0.42;
      const cy2 = y2;
      return {
        ...edge,
        d: `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`,
        strokeWidth,
        midX: (x1 + x2) / 2,
        midY: (y1 + y2) / 2,
      };
    }

    // Direction-aware Horizontal ('mindmap', 'balanced', 'logic')
    const leftToRight = to.x + NODE_WIDTH / 2 >= from.x + NODE_WIDTH / 2;
    const x1 = leftToRight ? from.x + NODE_WIDTH : from.x;
    const y1 = from.y + fromH / 2;
    const x2 = leftToRight ? to.x : to.x + NODE_WIDTH;
    const y2 = to.y + toH / 2;
    const dir = leftToRight ? 1 : -1;

    if (lineStyle === 'straight') {
      return {
        ...edge,
        d: `M ${x1} ${y1} L ${x2} ${y2}`,
        strokeWidth,
        midX: (x1 + x2) / 2,
        midY: (y1 + y2) / 2,
      };
    }

    if (lineStyle === 'elbow') {
      const midX = (x1 + x2) / 2;
      const r = Math.min(10, Math.abs(x2 - x1) / 4, Math.abs(y2 - y1) / 2);
      const vDir = y2 >= y1 ? 1 : -1;
      const d =
        Math.abs(y2 - y1) < 2
          ? `M ${x1} ${y1} L ${x2} ${y2}`
          : `M ${x1} ${y1} L ${midX - dir * r} ${y1} Q ${midX} ${y1} ${midX} ${y1 + vDir * r} L ${midX} ${y2 - vDir * r} Q ${midX} ${y2} ${midX + dir * r} ${y2} L ${x2} ${y2}`;
      return { ...edge, d, strokeWidth, midX, midY: (y1 + y2) / 2 };
    }

    const bend = Math.max(36, Math.abs(x2 - x1) * 0.52);
    const cx1 = x1 + dir * bend;
    const cx2 = x2 - dir * bend;
    const d = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;
    const taperPath =
      lineStyle === 'tapered' && depth <= 2
        ? buildTaperedBezier(
            x1,
            y1,
            cx1,
            y1,
            cx2,
            y2,
            x2,
            y2,
            depth <= 1 ? 3.8 : 2.2,
            depth <= 1 ? 1.15 : 0.85,
          )
        : undefined;

    return {
      ...edge,
      d,
      taperPath,
      strokeWidth,
      midX: (x1 + x2) / 2,
      midY: (y1 + y2) / 2,
    };
  });
}

export function computeSummaryBrackets(
  items: readonly any[],
  layout: MindMapLayoutResult,
  resolveColor: (c?: string) => string,
): SummaryBracketGeometry[] {
  const brackets: SummaryBracketGeometry[] = [];
  for (const item of items) {
    if (!item?.id || item.kind !== 'summary' || !Array.isArray(item.cardIds)) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let leftVotes = 0;
    let rightVotes = 0;
    for (const cid of item.cardIds) {
      if (layout.hiddenByCollapse.has(cid)) continue;
      const pos = layout.positions.get(cid);
      if (!pos) continue;
      const h = layout.heights.get(String(cid)) ?? NODE_HEIGHT;
      minX = Math.min(minX, pos.x);
      minY = Math.min(minY, pos.y);
      maxX = Math.max(maxX, pos.x + NODE_WIDTH);
      maxY = Math.max(maxY, pos.y + h);
      if (layout.sides.get(String(cid)) === 'left') leftVotes += 1;
      else rightVotes += 1;
    }
    if (!Number.isFinite(minY)) continue;
    const side: 'left' | 'right' = leftVotes > rightVotes ? 'left' : 'right';
    const dir = side === 'right' ? 1 : -1;
    const bx = side === 'right' ? maxX + 14 : minX - 14;
    const topY = minY + 8;
    const botY = Math.max(topY + 24, maxY - 8);
    const midY = (topY + botY) / 2;
    const tipX = bx + dir * 18;
    const curveX = bx + dir * 9;
    // Crisp SVG curly brace (`}` or `{`)
    const bracePath = [
      `M ${bx} ${topY}`,
      `Q ${curveX} ${topY}, ${curveX} ${Math.min(midY - 6, topY + 14)}`,
      `L ${curveX} ${midY - 8}`,
      `Q ${curveX} ${midY}, ${tipX} ${midY}`,
      `Q ${curveX} ${midY}, ${curveX} ${midY + 8}`,
      `L ${curveX} ${Math.max(midY + 6, botY - 14)}`,
      `Q ${curveX} ${botY}, ${bx} ${botY}`,
    ].join(' ');

    let connectorPath: string | undefined;
    if (item.topicId && layout.positions.has(item.topicId)) {
      const tPos = layout.positions.get(item.topicId)!;
      const tH = layout.heights.get(String(item.topicId)) ?? NODE_HEIGHT;
      const tx = side === 'right' ? tPos.x : tPos.x + NODE_WIDTH;
      const ty = tPos.y + tH / 2;
      const midConnX = (tipX + tx) / 2;
      connectorPath = `M ${tipX} ${midY} C ${midConnX} ${midY}, ${midConnX} ${ty}, ${tx} ${ty}`;
    }

    brackets.push({
      id: String(item.id),
      title: typeof item.style?.title === 'string' && item.style.title.trim() ? item.style.title.trim() : '',
      color: resolveColor(item.style?.color || 'purple'),
      bracePath,
      connectorPath,
      labelX: tipX + dir * 8,
      labelY: midY,
      side,
    });
  }
  return brackets;
}

export function buildSpotlightTourSteps<T extends MindMapCardLike>(
  cards: readonly T[],
  layout: Pick<MindMapLayoutResult, 'positions' | 'hiddenByCollapse'>,
  rootId?: string | null,
): T[] {
  const byId = new Map<string, T>();
  const childrenMap = new Map<string, T[]>();
  for (const c of cards) {
    if (c?.id) byId.set(String(c.id), c);
  }
  const roots: T[] = [];
  for (const c of cards) {
    const pid = c.parentId ? String(c.parentId) : '';
    if (pid && pid !== String(c.id) && byId.has(pid)) {
      const list = childrenMap.get(pid) ?? [];
      list.push(c);
      childrenMap.set(pid, list);
    } else {
      roots.push(c);
    }
  }
  const steps: T[] = [];
  const visited = new Set<string>();
  const walk = (node: T) => {
    const nid = String(node.id);
    if (visited.has(nid)) return;
    visited.add(nid);
    if (!layout.hiddenByCollapse.has(nid) && layout.positions.has(nid)) {
      steps.push(node);
    }
    if (node.collapsed) return;
    for (const kid of childrenMap.get(nid) ?? []) {
      walk(kid);
    }
  };
  if (rootId && byId.has(rootId)) {
    walk(byId.get(rootId)!);
  } else {
    for (const r of roots) walk(r);
    for (const c of cards) {
      const cid = String(c.id);
      if (!visited.has(cid) && !layout.hiddenByCollapse.has(cid) && layout.positions.has(cid)) {
        walk(c);
      }
    }
  }
  return steps;
}

export function computeSpotlightActiveSet(
  focusCardId: string,
  cards: readonly MindMapCardLike[],
  cardById?: ReadonlyMap<string, MindMapCardLike>,
): {
  focusId: string;
  ancestorIds: Set<string>;
  directChildIds: Set<string>;
  activeNodeIds: Set<string>;
  activeEdgeIds: Set<string>;
} {
  const map = cardById ?? new Map<string, MindMapCardLike>(cards.map((c) => [String(c.id), c]));
  const focusId = String(focusCardId);
  const ancestorIds = new Set<string>();
  const directChildIds = new Set<string>();
  const activeNodeIds = new Set<string>([focusId]);
  const activeEdgeIds = new Set<string>();

  let cur = map.get(focusId);
  let guard = 0;
  while (cur?.parentId && guard < 64) {
    const pid = String(cur.parentId);
    if (pid === String(cur.id) || ancestorIds.has(pid) || !map.has(pid)) break;
    activeEdgeIds.add(`tree-${cur.id}`);
    ancestorIds.add(pid);
    activeNodeIds.add(pid);
    cur = map.get(pid);
    guard += 1;
  }

  for (const c of cards) {
    if (c?.parentId && String(c.parentId) === focusId) {
      const cid = String(c.id);
      directChildIds.add(cid);
      activeNodeIds.add(cid);
      activeEdgeIds.add(`tree-${cid}`);
    }
  }

  return { focusId, ancestorIds, directChildIds, activeNodeIds, activeEdgeIds };
}

export function computeSpotlightCamera(params: {
  focusCardId: string;
  cards: readonly MindMapCardLike[];
  layout: Pick<MindMapLayoutResult, 'positions' | 'heights' | 'hiddenByCollapse'>;
  viewportWidth: number;
  viewportHeight: number;
  padX?: number;
  padTop?: number;
  padBottom?: number;
}): {
  pan: MindMapPoint;
  zoom: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };
} | null {
  const {
    focusCardId,
    cards,
    layout,
    viewportWidth,
    viewportHeight,
    padX = 64,
    padTop = 78,
    padBottom = 104,
  } = params;
  if (viewportWidth <= 0 || viewportHeight <= 0) return null;
  const fid = String(focusCardId);
  const focusPos = layout.positions.get(fid);
  if (!focusPos) return null;

  let minX = focusPos.x;
  let minY = focusPos.y;
  let maxX = focusPos.x + NODE_WIDTH;
  let maxY = focusPos.y + (layout.heights.get(fid) ?? NODE_HEIGHT);

  for (const c of cards) {
    if (!c?.parentId || String(c.parentId) !== fid) continue;
    const cid = String(c.id);
    if (layout.hiddenByCollapse.has(cid)) continue;
    const pos = layout.positions.get(cid);
    if (!pos) continue;
    const h = layout.heights.get(cid) ?? NODE_HEIGHT;
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + NODE_WIDTH);
    maxY = Math.max(maxY, pos.y + h);
  }

  const width = Math.max(NODE_WIDTH, maxX - minX);
  const height = Math.max(NODE_HEIGHT, maxY - minY);
  const availW = Math.max(180, viewportWidth - padX * 2);
  const availH = Math.max(140, viewportHeight - padTop - padBottom);
  const zoom = clampZoom(Math.min(availW / width, availH / height, 1.14));
  const pan = {
    x: Math.round(padX + (availW - width * zoom) / 2 - minX * zoom),
    y: Math.round(padTop + (availH - height * zoom) / 2 - minY * zoom),
  };

  return {
    pan,
    zoom,
    bounds: { minX, minY, maxX, maxY, width, height },
  };
}

export function reconcileSpotlightTourState(params: {
  spotlightOpen: boolean;
  spotlightAutoPlay: boolean;
  spotlightIndex: number;
  spotlightRootId: string | null;
  stepsCount: number;
  hasRootCard: boolean;
  active: boolean;
}): {
  shouldStop: boolean;
  nextIndex: number;
  nextAutoPlay: boolean;
} {
  const {
    spotlightOpen,
    spotlightAutoPlay,
    spotlightIndex,
    spotlightRootId,
    stepsCount,
    hasRootCard,
    active,
  } = params;
  if (!spotlightOpen) {
    return {
      shouldStop: false,
      nextIndex: 0,
      nextAutoPlay: false,
    };
  }
  if (stepsCount <= 0 || (spotlightRootId !== null && !hasRootCard)) {
    return {
      shouldStop: true,
      nextIndex: 0,
      nextAutoPlay: false,
    };
  }
  const clampedIndex = Math.max(0, Math.min(spotlightIndex, stepsCount - 1));
  return {
    shouldStop: false,
    nextIndex: clampedIndex,
    nextAutoPlay: active ? spotlightAutoPlay : false,
  };
}
