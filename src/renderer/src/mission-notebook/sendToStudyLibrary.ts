import type { JsonBlock, Page, Workspace } from '../../../shared/mission-notebook/types';
import { plainText } from '../../../shared/mission-notebook/model';
import { portableBlocks } from '../../../shared/mission-notebook/transfer';
import { buildMissionTraceUrl, sliceUtf16Safe } from '../library/mindmapLayout';
import { api } from '../api';
import { bytesToBase64 } from '../utils/base64';

export const MAX_BLOCK_DEPTH = 64;

function safeStudyFileName(rawTitle: string): string {
  const cleaned = sliceUtf16Safe(
    rawTitle
      .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    88,
  );
  return `${cleaned || 'Mission Note'}.md`;
}

const VALID_STUDY_COLORS = new Set([
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'orange',
  'red',
  'teal',
  'cyan',
  'indigo',
  'lime',
  'brown',
  'gray',
  'rose',
  'olive',
  'slate',
]);

const BRANCH_PALETTE = [
  'blue',
  'purple',
  'teal',
  'green',
  'orange',
  'pink',
  'indigo',
  'cyan',
] as const;

export function mapMissionColorToStudyColor(rawColor?: string | null, branchIdx = 0): string {
  if (rawColor) {
    const clean = rawColor.trim().toLowerCase().replace(/_background$/, '');
    if (clean !== 'default' && clean !== 'white') {
      if (VALID_STUDY_COLORS.has(clean)) return clean;
      if (clean === 'amber') return 'orange';
      if (clean === 'emerald') return 'green';
      if (clean === 'violet') return 'purple';
      if (clean === 'sky') return 'blue';
    }
  }
  return BRANCH_PALETTE[Math.abs(branchIdx) % BRANCH_PALETTE.length];
}

export type MissionMindMapNodeKind =
  | 'root'
  | 'heading'
  | 'bulletListItem'
  | 'numberedListItem'
  | 'checkListItem'
  | 'callout'
  | 'toggle'
  | 'quote'
  | 'paragraph';

export interface MissionMindMapNode {
  id: string;
  blockId: string | null;
  parentId: string | null;
  kind: MissionMindMapNodeKind;
  headingLevel?: number;
  title: string;
  excerpt: string;
  quote: string;
  color: string;
  icon?: string;
  checked?: boolean;
  depth: number;
  todoDone: number;
  todoTotal: number;
  todoPct: number;
  descendantCount: number;
  children: MissionMindMapNode[];
}

export interface MissionMindMapTreeResult {
  root: MissionMindMapNode;
  flatNodes: MissionMindMapNode[];
  cards: MissionMindMapNode[];
  nodeById: Map<string, MissionMindMapNode>;
}

const STRUCTURAL_CHILD_TYPES = new Set([
  'bulletListItem',
  'numberedListItem',
  'checkListItem',
  'callout',
  'toggle',
  'quote',
]);

function extractSingleBlockText(block: JsonBlock): string {
  if (!block || typeof block !== 'object') return '';
  const rawContent = block.content;
  const direct =
    typeof rawContent === 'string' || Array.isArray(rawContent)
      ? plainText(rawContent).replace(/\s+/g, ' ').trim()
      : '';
  if (direct) return direct;
  if (block.type === 'equation' && typeof block.props?.expression === 'string') {
    return block.props.expression.trim();
  }
  if (block.type === 'databaseView' && typeof block.props?.title === 'string') {
    return block.props.title.trim();
  }
  return '';
}

function resolveBlockExplicitColor(block: JsonBlock): string | null {
  const bg = typeof block.props?.backgroundColor === 'string' ? block.props.backgroundColor : '';
  const fg = typeof block.props?.textColor === 'string' ? block.props.textColor : '';
  for (const candidate of [bg, fg]) {
    const clean = candidate.trim().toLowerCase().replace(/_background$/, '');
    if (clean && clean !== 'default' && clean !== 'white') {
      return mapMissionColorToStudyColor(clean, 0);
    }
  }
  return null;
}

export function sanitizeBlocksForTraversal(
  blocks: JsonBlock[] | undefined,
  maxDepth = MAX_BLOCK_DEPTH,
): JsonBlock[] {
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  const visitedIds = new Set<string>();
  const visitedRefs = new WeakSet<object>();

  const walk = (items: JsonBlock[] | undefined, depth: number): JsonBlock[] => {
    if (!Array.isArray(items) || items.length === 0 || depth > maxDepth) return [];
    const out: JsonBlock[] = [];
    for (const block of items) {
      if (!block || typeof block !== 'object') continue;
      if (visitedRefs.has(block)) continue;
      const blockId = typeof block.id === 'string' && block.id ? block.id : '';
      if (blockId && visitedIds.has(blockId)) continue;
      visitedRefs.add(block);
      if (blockId) visitedIds.add(blockId);
      const safeChildren =
        Array.isArray(block.children) && block.children.length > 0
          ? depth < maxDepth
            ? walk(block.children, depth + 1)
            : []
          : block.children;
      out.push(safeChildren === block.children ? block : { ...block, children: safeChildren });
    }
    return out;
  };

  return walk(blocks, 0);
}

/**
 * Fast O(N) structural outline fingerprint for Live MindMap Lens.
 * Ignores ordinary body paragraph prose mutations once a structured page's headings/lists
 * and section lead-excerpt presence are established, avoiding full-tree layout thrash while typing.
 */
function hashExcerptFingerprint(raw: string): string {
  const norm = sliceUtf16Safe(raw.replace(/\s+/g, ' ').trim(), 240);
  if (!norm) return 'E0';
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i += 1) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `E:${norm.length}:${(h >>> 0).toString(16)}`;
}

export function computeMissionOutlineFingerprint(
  page: Pick<Page, 'id' | 'title' | 'icon' | 'color' | 'blocks'> & {
    appearance?: Page['appearance'];
  },
): string {
  const rootSig = `${page.id || ''}\u0001${(page.title || '').trim()}\u0001${page.icon || ''}\u0001${page.color || ''}\u0001${page.appearance?.accentColor || ''}`;
  const blocks = Array.isArray(page.blocks) ? page.blocks : [];
  if (blocks.length === 0) return rootSig;

  const visitedIds = new Set<string>();
  const visitedRefs = new WeakSet<object>();
  const structuralTokens: string[] = [];
  const proseFallbackTokens: string[] = [];
  const sectionStack: Array<{ level: number; isRoot: boolean; hasExcerpt: boolean; tokenIdx: number }> = [
    { level: 0, isRoot: true, hasExcerpt: false, tokenIdx: -1 },
  ];

  const claim = (block: JsonBlock | null | undefined, depth: number): block is JsonBlock => {
    if (!block || typeof block !== 'object' || depth > MAX_BLOCK_DEPTH) return false;
    if (visitedRefs.has(block)) return false;
    const id = typeof block.id === 'string' && block.id ? block.id : '';
    if (id && visitedIds.has(id)) return false;
    visitedRefs.add(block);
    if (id) visitedIds.add(id);
    return true;
  };

  const walkNested = (items: JsonBlock[] | undefined, parentKind: string, depth: number) => {
    if (!Array.isArray(items) || items.length === 0 || depth > MAX_BLOCK_DEPTH) return;
    for (const child of items) {
      if (!claim(child, depth)) continue;
      if (child.type === 'columnList' || child.type === 'column') {
        walkNested(child.children, parentKind, depth + 1);
        continue;
      }
      if (STRUCTURAL_CHILD_TYPES.has(child.type) || child.type === 'heading') {
        const text = sliceUtf16Safe(extractSingleBlockText(child), 240);
        const color = resolveBlockExplicitColor(child) || '';
        const checked = child.type === 'checkListItem' ? (child.props?.checked ? '1' : '0') : '';
        const emoji = child.type === 'callout' && typeof child.props?.emoji === 'string' ? child.props.emoji : '';
        const lvl = child.type === 'heading' ? Math.max(1, Math.min(3, Number(child.props?.level) || 1)) : 0;
        structuralTokens.push(`N:${depth}:${child.id || ''}:${child.type}:${lvl}:${checked}:${color}:${emoji}:${text}`);
        if (child.children?.length) walkNested(child.children, child.type, depth + 1);
      } else if (child.type === 'paragraph') {
        if (child.children?.length) {
          const nestedExcerpt = extractSingleBlockText(child);
          if (nestedExcerpt && parentKind !== 'root') {
            structuralTokens.push(`NPX:${depth}:${child.id || ''}:${hashExcerptFingerprint(nestedExcerpt)}`);
          }
          walkNested(child.children, parentKind, depth + 1);
        } else if (parentKind !== 'heading' && parentKind !== 'root') {
          const text = sliceUtf16Safe(extractSingleBlockText(child), 240);
          if (text) structuralTokens.push(`NP:${depth}:${child.id || ''}:${text}`);
        }
      } else if (child.children?.length) {
        walkNested(child.children, parentKind, depth + 1);
      }
    }
  };

  const walkTop = (items: JsonBlock[], depth: number) => {
    if (!Array.isArray(items) || items.length === 0 || depth > MAX_BLOCK_DEPTH) return;
    for (const block of items) {
      if (!claim(block, depth)) continue;
      if (block.type === 'columnList' || block.type === 'column') {
        if (block.children?.length) walkTop(block.children, depth + 1);
        continue;
      }
      if (block.type === 'heading') {
        const level = Math.max(1, Math.min(3, Number(block.props?.level) || 1));
        while (sectionStack.length > 1 && sectionStack[sectionStack.length - 1].level >= level) {
          sectionStack.pop();
        }
        const text = sliceUtf16Safe(extractSingleBlockText(block), 240);
        const color = resolveBlockExplicitColor(block) || '';
        const tokenIdx = structuralTokens.length;
        structuralTokens.push(`H:${depth}:${block.id || ''}:${level}:${color}:${text}:E0`);
        sectionStack.push({ level, isRoot: false, hasExcerpt: false, tokenIdx });
        if (block.children?.length) walkNested(block.children, 'heading', depth + 1);
        continue;
      }
      if (STRUCTURAL_CHILD_TYPES.has(block.type)) {
        const text = sliceUtf16Safe(extractSingleBlockText(block), 240);
        const color = resolveBlockExplicitColor(block) || '';
        const checked = block.type === 'checkListItem' ? (block.props?.checked ? '1' : '0') : '';
        const emoji = block.type === 'callout' && typeof block.props?.emoji === 'string' ? block.props.emoji : '';
        structuralTokens.push(`S:${depth}:${block.id || ''}:${block.type}:${checked}:${color}:${emoji}:${text}`);
        if (block.children?.length) walkNested(block.children, block.type, depth + 1);
        continue;
      }
      if (block.type === 'paragraph') {
        const activeSec = sectionStack[sectionStack.length - 1];
        if (!activeSec.isRoot && !activeSec.hasExcerpt) {
          const text = extractSingleBlockText(block);
          if (text) {
            activeSec.hasExcerpt = true;
            if (activeSec.tokenIdx >= 0) {
              structuralTokens[activeSec.tokenIdx] = structuralTokens[activeSec.tokenIdx].replace(
                /:E0$/,
                `:${hashExcerptFingerprint(text)}`,
              );
            }
          }
        }
        if (block.children?.length) {
          walkNested(block.children, activeSec.isRoot ? 'root' : 'heading', depth + 1);
        } else if (structuralTokens.length === 0 && proseFallbackTokens.length < 24) {
          const text = sliceUtf16Safe(extractSingleBlockText(block), 240);
          if (text) proseFallbackTokens.push(`P:${block.id || ''}:${text}`);
        }
        continue;
      }
      if (block.children?.length) {
        const activeSec = sectionStack[sectionStack.length - 1];
        walkNested(block.children, activeSec.isRoot ? 'root' : 'heading', depth + 1);
      }
    }
  };

  walkTop(blocks, 0);
  if (structuralTokens.length > 0) {
    return `${rootSig}\nS:${structuralTokens.join('\u0002')}`;
  }
  return `${rootSig}\nP:${proseFallbackTokens.join('\u0002')}`;
}

export function buildMissionPageMindMapTree(
  page: Pick<Page, 'id' | 'title' | 'icon' | 'color' | 'blocks'> & {
    appearance?: Page['appearance'];
  },
): MissionMindMapTreeResult {
  const rootId = `root:${page.id || 'page'}`;
  const rootTitle = (page.title || '').trim() || 'Untitled Note';
  const rootColor = mapMissionColorToStudyColor(
    page.appearance?.accentColor || (page.color !== 'white' ? page.color : 'blue'),
    0,
  );

  const root: MissionMindMapNode = {
    id: rootId,
    blockId: null,
    parentId: null,
    kind: 'root',
    title: rootTitle,
    excerpt: '',
    quote: '',
    color: rootColor,
    icon: page.icon || '',
    depth: 0,
    todoDone: 0,
    todoTotal: 0,
    todoPct: 0,
    descendantCount: 0,
    children: [],
  };

  const blocks = Array.isArray(page.blocks) ? page.blocks : [];
  const headingStack: Array<{ level: number; node: MissionMindMapNode }> = [{ level: 0, node: root }];
  const visitedIds = new Set<string>();
  const visitedRefs = new WeakSet<object>();
  const usedNodeIds = new Set<string>([rootId]);
  let branchCounter = 0;
  let seq = 0;

  const claimBlockVisit = (block: JsonBlock | null | undefined, blockDepth: number): block is JsonBlock => {
    if (!block || typeof block !== 'object' || blockDepth > MAX_BLOCK_DEPTH) return false;
    if (visitedRefs.has(block)) return false;
    const blockId = typeof block.id === 'string' && block.id ? block.id : '';
    if (blockId && visitedIds.has(blockId)) return false;
    visitedRefs.add(block);
    if (blockId) visitedIds.add(blockId);
    return true;
  };

  const makeNode = (
    block: JsonBlock,
    kind: MissionMindMapNodeKind,
    parent: MissionMindMapNode,
    rawText: string,
    inheritedColor: string,
  ): MissionMindMapNode => {
    seq += 1;
    const rawNodeId = block.id ? `block:${block.id}` : `block:auto-${seq}`;
    const nodeId = usedNodeIds.has(rawNodeId) ? `${rawNodeId}-${seq}` : rawNodeId;
    usedNodeIds.add(nodeId);
    const explicitColor = resolveBlockExplicitColor(block);
    const color =
      explicitColor ??
      (parent.id === rootId
        ? mapMissionColorToStudyColor(null, branchCounter++)
        : inheritedColor);
    const cleanText =
      rawText ||
      (kind === 'checkListItem'
        ? 'To-do item'
        : kind === 'callout'
          ? 'Callout'
          : kind === 'toggle'
            ? 'Toggle'
            : 'Untitled');
    const title = cleanText.length > 96 ? `${sliceUtf16Safe(cleanText, 95)}…` : cleanText;
    const excerpt = cleanText.length > 96 ? sliceUtf16Safe(cleanText, 240) : '';
    const node: MissionMindMapNode = {
      id: nodeId,
      blockId: block.id || null,
      parentId: parent.id,
      kind,
      ...(kind === 'heading'
        ? { headingLevel: Math.max(1, Math.min(3, Number(block.props?.level) || 1)) }
        : {}),
      title,
      excerpt,
      quote: sliceUtf16Safe(cleanText, 400),
      color,
      ...(kind === 'callout' && typeof block.props?.emoji === 'string'
        ? { icon: block.props.emoji }
        : {}),
      ...(kind === 'checkListItem' ? { checked: Boolean(block.props?.checked) } : {}),
      depth: parent.depth + 1,
      todoDone: 0,
      todoTotal: 0,
      todoPct: 0,
      descendantCount: 0,
      children: [],
    };
    parent.children.push(node);
    return node;
  };

  const walkNestedChildren = (
    items: JsonBlock[] | undefined,
    parent: MissionMindMapNode,
    blockDepth: number,
  ) => {
    if (!Array.isArray(items) || items.length === 0 || blockDepth > MAX_BLOCK_DEPTH) return;
    if (parent.depth >= MAX_BLOCK_DEPTH) return;
    for (const child of items) {
      if (!claimBlockVisit(child, blockDepth)) continue;
      if (child.type === 'columnList' || child.type === 'column') {
        walkNestedChildren(child.children, parent, blockDepth + 1);
        continue;
      }
      const text = extractSingleBlockText(child);
      if (STRUCTURAL_CHILD_TYPES.has(child.type)) {
        const node = makeNode(
          child,
          child.type as MissionMindMapNodeKind,
          parent,
          text,
          parent.color,
        );
        if (child.children?.length) {
          walkNestedChildren(child.children, node, blockDepth + 1);
        }
      } else if (child.type === 'heading') {
        const node = makeNode(child, 'heading', parent, text || 'Section', parent.color);
        if (child.children?.length) {
          walkNestedChildren(child.children, node, blockDepth + 1);
        }
      } else if (child.type === 'paragraph') {
        if (child.children?.length) {
          if (text && !parent.excerpt && parent.kind !== 'root') {
            parent.excerpt = sliceUtf16Safe(text, 200);
          }
          walkNestedChildren(child.children, parent, blockDepth + 1);
        } else if (text && parent.kind !== 'heading' && parent.kind !== 'root') {
          makeNode(child, 'paragraph', parent, text, parent.color);
        }
      } else if (child.children?.length) {
        walkNestedChildren(child.children, parent, blockDepth + 1);
      }
    }
  };

  const proseFallbackCandidates: Array<{ block: JsonBlock; text: string; section: MissionMindMapNode }> = [];

  const walkTopBlocks = (items: JsonBlock[], blockDepth: number) => {
    if (!Array.isArray(items) || items.length === 0 || blockDepth > MAX_BLOCK_DEPTH) return;
    for (const block of items) {
      if (!claimBlockVisit(block, blockDepth)) continue;
      if (block.type === 'columnList' || block.type === 'column') {
        if (block.children?.length) walkTopBlocks(block.children, blockDepth + 1);
        continue;
      }
      const text = extractSingleBlockText(block);
      if (block.type === 'heading') {
        const level = Math.max(1, Math.min(3, Number(block.props?.level) || 1));
        while (headingStack.length > 1 && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop();
        }
        const parentSection = headingStack[headingStack.length - 1].node;
        const headingNode = makeNode(
          block,
          'heading',
          parentSection,
          text || `Heading ${level}`,
          parentSection.color,
        );
        headingStack.push({ level, node: headingNode });
        if (block.children?.length) {
          walkNestedChildren(block.children, headingNode, blockDepth + 1);
        }
        continue;
      }

      const activeSection = headingStack[headingStack.length - 1].node;
      if (STRUCTURAL_CHILD_TYPES.has(block.type)) {
        const node = makeNode(
          block,
          block.type as MissionMindMapNodeKind,
          activeSection,
          text,
          activeSection.color,
        );
        if (block.children?.length) {
          walkNestedChildren(block.children, node, blockDepth + 1);
        }
        continue;
      }

      if (block.type === 'paragraph') {
        if (text && !activeSection.excerpt && activeSection.kind !== 'root') {
          activeSection.excerpt = sliceUtf16Safe(text, 200);
          if (!activeSection.quote) activeSection.quote = sliceUtf16Safe(text, 400);
        }
        if (block.children?.length) {
          walkNestedChildren(block.children, activeSection, blockDepth + 1);
        } else if (text) {
          proseFallbackCandidates.push({ block, text, section: activeSection });
        }
        continue;
      }

      if (block.children?.length) {
        walkNestedChildren(block.children, activeSection, blockDepth + 1);
      }
    }
  };

  walkTopBlocks(blocks, 0);

  // If the page only contains plain paragraphs with zero headings/lists/toggles, surface paragraphs as branches
  if (root.children.length === 0 && proseFallbackCandidates.length > 0) {
    for (const item of proseFallbackCandidates.slice(0, 24)) {
      makeNode(item.block, 'paragraph', root, item.text, root.color);
    }
  }

  const flatNodes: MissionMindMapNode[] = [];
  const nodeById = new Map<string, MissionMindMapNode>();
  const rollupVisited = new Set<string>();

  const computeRollup = (
    node: MissionMindMapNode,
    depth: number,
  ): { done: number; total: number; desc: number } => {
    if (depth > MAX_BLOCK_DEPTH + 4 || rollupVisited.has(node.id)) {
      return { done: 0, total: 0, desc: 0 };
    }
    rollupVisited.add(node.id);
    node.depth = depth;
    flatNodes.push(node);
    nodeById.set(node.id, node);
    let done = node.kind === 'checkListItem' && node.checked ? 1 : 0;
    let total = node.kind === 'checkListItem' ? 1 : 0;
    let desc = 0;
    for (const child of node.children) {
      const sub = computeRollup(child, depth + 1);
      done += sub.done;
      total += sub.total;
      desc += 1 + sub.desc;
    }
    node.todoDone = done;
    node.todoTotal = total;
    node.todoPct = total > 0 ? Math.round((done / total) * 100) : 0;
    node.descendantCount = desc;
    return { done, total, desc };
  };

  computeRollup(root, 0);

  return { root, flatNodes, cards: flatNodes, nodeById };
}

export type ReaderHostCallFn = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<any>;

export function resolveReaderHostCall(): ReaderHostCallFn {
  const nativeCall = typeof window !== 'undefined' ? window.native?.hostCall : undefined;
  if (typeof nativeCall === 'function') {
    return (command, args) => nativeCall(command, args ?? {});
  }
  return (command, args) => api.call(command, args ?? {});
}

export async function ensureHydratedPage<
  T extends Pick<Page, 'id' | 'blocks'> & {
    title?: string;
    locked?: boolean;
    _blocksDeferred?: boolean;
  },
>(page: T, hostCall: ReaderHostCallFn = resolveReaderHostCall()): Promise<T> {
  if (!(page as { _blocksDeferred?: boolean })._blocksDeferred) {
    return page;
  }

  const nativeLoader =
    typeof window !== 'undefined' ? window.native?.loadPageBlocks : undefined;
  if (typeof nativeLoader === 'function') {
    try {
      const res = await nativeLoader([page.id]);
      const loadedBlocks = res?.pages?.[page.id];
      if (Array.isArray(loadedBlocks)) {
        return {
          ...page,
          blocks: loadedBlocks,
          _blocksDeferred: false,
        };
      }
    } catch {
      /* fall back to hostCall('notebook.call', { method: 'page.get' }) */
    }
  }

  let remote: {
    page?: { blocks?: JsonBlock[]; locked?: boolean };
    blocks?: JsonBlock[];
    locked?: boolean;
  } | null = null;
  try {
    remote = await hostCall('notebook.call', {
      method: 'page.get',
      params: { pageId: page.id },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to hydrate deferred page "${page.title || page.id}": ${detail}`,
    );
  }

  const remoteBlocks = remote?.page?.blocks ?? remote?.blocks;
  if (Array.isArray(remoteBlocks)) {
    const remoteLocked = remote?.page?.locked ?? remote?.locked;
    return {
      ...page,
      ...(typeof remoteLocked === 'boolean' ? { locked: remoteLocked } : {}),
      blocks: remoteBlocks,
      _blocksDeferred: false,
    };
  }

  throw new Error(
    `Failed to hydrate deferred blocks for page "${page.title || page.id}"`,
  );
}

export async function jumpToStudyMindMap(studySetId: string, cardId?: string): Promise<void> {
  const detail: { studySetId: string; cardId?: string } = {
    studySetId,
    ...(cardId ? { cardId } : {}),
  };
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('aexus.readerTargetJump', JSON.stringify(detail));
    }
  } catch {
    /* ignore storage errors */
  }
  const hostCall = resolveReaderHostCall();
  await hostCall('view.open', {
    kind: 'library',
    librarySection: 'reader',
  }).catch(() => {});
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('aexus:jump-reader-document', { detail }));
  }
}

function isBatchCreateUnsupportedError(err: unknown): boolean {
  const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : '';
  if (code === 'METHOD_NOT_FOUND') return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /METHOD_NOT_FOUND|Unknown study method|not declared in schema|unsupported method/i.test(msg);
}

export async function materializePageToStudyMindMap(
  page: Pick<Page, 'id' | 'title' | 'icon' | 'color' | 'blocks'> & {
    appearance?: Page['appearance'];
    locked?: boolean;
    _blocksDeferred?: boolean;
  },
): Promise<{
  studySetId: string;
  rootCardId: string;
  cardCount: number;
  title: string;
}> {
  const hostCall = resolveReaderHostCall();
  page = await ensureHydratedPage(page, hostCall);
  void page.locked;

  const tree = buildMissionPageMindMapTree(page);
  const pageTitle = (page.title || '').trim() || 'Untitled Note';
  const setTitle = sliceUtf16Safe(pageTitle, 180);
  const description =
    tree.root.todoTotal > 0
      ? `Materialized from Mission Notebook "${pageTitle}" (${tree.root.todoDone}/${tree.root.todoTotal} tasks completed)`
      : `Materialized from Mission Notebook "${pageTitle}"`;

  const createdSet = (await hostCall('reader.call', {
    method: 'study.create',
    params: {
      title: setTitle,
      description: sliceUtf16Safe(description, 1000),
    },
  })) as { id?: string; setId?: string; revision?: number; cards?: Array<{ id: string }> };

  const studySetId = String(createdSet?.id ?? createdSet?.setId ?? '').trim();
  if (!studySetId) {
    throw new Error('Failed to create Study Set in Library');
  }

  let expectedRevision = Number(createdSet?.revision ?? 1);
  const knownCardIds = new Set<string>(
    Array.isArray(createdSet?.cards) ? createdSet.cards.map((c) => String(c.id)) : [],
  );
  const lensIdToCardId = new Map<string, string>();

  interface PreparedCardItem {
    node: MissionMindMapNode;
    clientId: string;
    parentNodeId: string | null;
    title: string;
    text: string;
    color: string;
    trace: {
      missionPageId: string;
      missionBlockId?: string;
      missionPageTitle: string;
      quote?: string;
      url: string;
    };
  }

  const nodeIdToClientId = new Map<string, string>();
  const preparedItems: PreparedCardItem[] = tree.cards.map((node, idx) => {
    const rawClientId = Array.from(node.id).slice(0, 140).join('');
    const clientId = sliceUtf16Safe(`c${idx}-${rawClientId}`, 156);
    nodeIdToClientId.set(node.id, clientId);

    const directTodos = node.children
      .filter((c) => c.kind === 'checkListItem')
      .map((c) => `- [${c.checked ? 'x' : ' '}] ${c.title}`);

    let bodyText = '';
    if (node.kind === 'checkListItem') {
      bodyText = `- [${node.checked ? 'x' : ' '}] ${node.quote || node.title}`;
    } else if (node.excerpt && directTodos.length > 0) {
      bodyText = `${node.excerpt}\n${directTodos.join('\n')}`;
    } else if (node.excerpt) {
      bodyText = node.excerpt;
    } else if (directTodos.length > 0) {
      bodyText = directTodos.join('\n');
    }

    const cardTitle =
      sliceUtf16Safe(
        (
          node.kind === 'checkListItem'
            ? `${node.checked ? '☑' : '☐'} ${node.title}`
            : node.title
        ).trim(),
        196,
      ) || 'Untitled';

    const tracePayload = {
      missionPageId: page.id,
      ...(node.blockId ? { missionBlockId: node.blockId } : {}),
      missionPageTitle: pageTitle,
      ...(node.quote ? { quote: sliceUtf16Safe(node.quote, 1800) } : {}),
      url: buildMissionTraceUrl({
        missionPageId: page.id,
        missionBlockId: node.blockId ?? undefined,
        missionPageTitle: pageTitle,
      }),
    };

    return {
      node,
      clientId,
      parentNodeId: node.parentId,
      title: cardTitle,
      text: sliceUtf16Safe(bodyText, 18000),
      color: mapMissionColorToStudyColor(node.color, idx),
      trace: tracePayload,
    };
  });

  let createdCount = 0;
  let batchSupported = preparedItems.length > 0;
  const BATCH_LIMIT = 500;

  if (batchSupported) {
    for (let offset = 0; offset < preparedItems.length; offset += BATCH_LIMIT) {
      const slice = preparedItems.slice(offset, offset + BATCH_LIMIT);
      const sliceClientIds = new Set(slice.map((item) => item.clientId));
      const batchItems = slice.map((item) => {
        const parentClientId = item.parentNodeId ? nodeIdToClientId.get(item.parentNodeId) : undefined;
        const parentInSameBatch = Boolean(parentClientId && sliceClientIds.has(parentClientId));
        const resolvedParentId =
          !parentInSameBatch && item.parentNodeId
            ? lensIdToCardId.get(item.parentNodeId)
            : undefined;
        return {
          clientId: item.clientId,
          ...(parentInSameBatch && parentClientId
            ? { parentClientId }
            : resolvedParentId
              ? { parentId: resolvedParentId }
              : {}),
          title: item.title,
          text: item.text,
          color: item.color,
          trace: item.trace,
        };
      });

      let batchRes: {
        revision?: number;
        lastInsertedCard?: string;
        cards?: Array<{ id: string; title?: string; parentId?: string | null; trace?: { url?: string } }>;
        createdCardIds?: string[];
        cardIds?: string[];
        cardIdMap?: Record<string, string>;
      } | null = null;

      try {
        batchRes = await hostCall('reader.call', {
          method: 'study.notes.batchCreate',
          params: {
            setId: studySetId,
            expectedRevision,
            items: batchItems,
          },
        });
      } catch (err) {
        if (offset === 0 && isBatchCreateUnsupportedError(err)) {
          batchSupported = false;
          break;
        }
        throw err;
      }

      const explicitMap =
        batchRes?.cardIdMap && typeof batchRes.cardIdMap === 'object' ? batchRes.cardIdMap : null;
      const explicitIds = Array.isArray(batchRes?.createdCardIds)
        ? batchRes!.createdCardIds
        : Array.isArray(batchRes?.cardIds)
          ? batchRes!.cardIds
          : null;
      const allCards = Array.isArray(batchRes?.cards) ? batchRes!.cards : [];
      const newCards = allCards.filter((c) => c?.id && !knownCardIds.has(String(c.id)));

      if (
        offset === 0 &&
        !explicitMap &&
        (!explicitIds || explicitIds.length === 0) &&
        newCards.length === 0 &&
        !batchRes?.lastInsertedCard
      ) {
        // Legacy runtime or lightweight mock returned an empty object without executing batchCreate
        batchSupported = false;
        break;
      }

      if (typeof batchRes?.revision === 'number' && Number.isFinite(batchRes.revision)) {
        expectedRevision = batchRes.revision;
      } else {
        expectedRevision += 1;
      }

      if (explicitMap) {
        for (const item of slice) {
          const cid = explicitMap[item.clientId];
          if (cid) {
            knownCardIds.add(String(cid));
            lensIdToCardId.set(item.node.id, String(cid));
          }
        }
      } else if (explicitIds && explicitIds.length > 0) {
        for (let i = 0; i < slice.length; i++) {
          const cid = explicitIds[i];
          if (cid) {
            knownCardIds.add(String(cid));
            lensIdToCardId.set(slice[i].node.id, String(cid));
          }
        }
      } else if (newCards.length > 0) {
        // study.cjs M.order preserves DFS pre-order matching slice order
        for (let i = 0; i < slice.length; i++) {
          const card = newCards[i];
          if (card?.id) {
            const cid = String(card.id);
            knownCardIds.add(cid);
            lensIdToCardId.set(slice[i].node.id, cid);
          }
        }
      } else if (batchRes?.lastInsertedCard) {
        const firstId = String(batchRes.lastInsertedCard);
        knownCardIds.add(firstId);
        lensIdToCardId.set(slice[0].node.id, firstId);
      }

      for (const c of allCards) {
        if (c?.id) knownCardIds.add(String(c.id));
      }
      createdCount += slice.length;
    }
  }

  if (!batchSupported) {
    // Graceful level-ordered (same-depth grouped) fallback for older runtimes / mocks without batchCreate
    const byDepth = new Map<number, PreparedCardItem[]>();
    for (const item of preparedItems) {
      const d = item.node.depth;
      const bucket = byDepth.get(d);
      if (bucket) bucket.push(item);
      else byDepth.set(d, [item]);
    }
    const sortedDepths = [...byDepth.keys()].sort((a, b) => a - b);
    for (const depth of sortedDepths) {
      const levelItems = byDepth.get(depth) ?? [];
      for (const item of levelItems) {
        const parentCardId = item.parentNodeId ? lensIdToCardId.get(item.parentNodeId) : undefined;
        const res = (await hostCall('reader.call', {
          method: 'study.note.create',
          params: {
            setId: studySetId,
            expectedRevision,
            title: item.title,
            text: item.text,
            color: item.color,
            ...(parentCardId ? { parentId: parentCardId } : {}),
            trace: item.trace,
          },
        })) as {
          id?: string;
          revision?: number;
          card?: { id: string };
          note?: { id: string };
          cards?: Array<{ id: string }>;
        };

        if (typeof res?.revision === 'number' && Number.isFinite(res.revision)) {
          expectedRevision = res.revision;
        } else {
          expectedRevision += 1;
        }

        const nextCards = Array.isArray(res?.cards) ? res.cards : [];
        const createdCard =
          res?.card ??
          res?.note ??
          nextCards.find((c) => c?.id && !knownCardIds.has(String(c.id))) ??
          (res?.id && res.id !== studySetId ? { id: res.id } : null);

        if (createdCard?.id) {
          const cid = String(createdCard.id);
          knownCardIds.add(cid);
          lensIdToCardId.set(item.node.id, cid);
        }
        for (const c of nextCards) {
          if (c?.id) knownCardIds.add(String(c.id));
        }
        createdCount += 1;
      }
    }
  }

  const rootCardId = lensIdToCardId.get(tree.root.id) || [...knownCardIds][0] || '';
  return {
    studySetId,
    rootCardId,
    cardCount: createdCount,
    title: setTitle,
  };
}

export async function sendMissionPageToStudyLibrary(
  page: Page,
  workspace: Workspace,
): Promise<{ title: string; fileName: string; documentId?: string }> {
  const hostCall = resolveReaderHostCall();
  page = await ensureHydratedPage(page, hostCall);
  void page.locked;
  const { createExportEditor } = await import('./components/Editor');
  const editor = createExportEditor();
  const safeBlocks = sanitizeBlocksForTraversal(page.blocks, MAX_BLOCK_DEPTH);
  const blocks = portableBlocks(safeBlocks, workspace);
  const bodyMd = await editor.blocksToMarkdownLossy(blocks as any);
  const title = page.title?.trim() || 'Untitled Note';
  const markdown = `# ${title}\n\n${bodyMd}\n`;
  const bytes = new TextEncoder().encode(markdown);

  const desired = safeStudyFileName(title);
  const listing = await hostCall('assets.children', {
    id: 'reader:library',
    hidden: false,
    limit: 500,
  }).catch(() => ({ entries: [] as { name: string }[] }));
  const taken = new Set(
    Array.isArray(listing?.entries) ? listing.entries.map((entry: { name: string }) => entry.name) : [],
  );
  const stem = desired.replace(/\.md$/i, '');
  let targetPath = desired;
  for (let idx = 2; taken.has(targetPath) && idx < 500; idx++) {
    targetPath = `${stem} (${idx}).md`;
  }

  const begin = (await hostCall('reader.call', {
    method: 'import.begin',
    params: { path: targetPath, totalBytes: bytes.byteLength },
  })) as { uploadId: string };

  const chunkSize = 2 * 1024 * 1024;
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize));
    await hostCall('reader.call', {
      method: 'import.chunk',
      params: { uploadId: begin.uploadId, offset, contentBase64: bytesToBase64(slice) },
    });
  }

  const finished = (await hostCall('reader.call', {
    method: 'import.finish',
    params: { uploadId: begin.uploadId, parse: true, activate: false },
  })) as { id?: string; document?: { id: string } };

  await hostCall('assets.search', { refresh: true, limit: 1 }).catch(() => {});
  return {
    title,
    fileName: targetPath,
    documentId: finished?.document?.id ?? finished?.id,
  };
}
