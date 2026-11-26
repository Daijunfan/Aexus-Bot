import type { BacklinkEntry, JsonBlock, Page, Workspace } from '../types.ts';
import { pageReference } from '../core/links.ts';
import { plainText } from '../model.ts';

export type TodoSummaryItem = {
  blockId: string;
  text: string;
  checked: boolean;
};

export type BlockSummary = {
  links: Map<string, string>;
  excerpt: string;
  firstDbId: string | null;
  charCount: number;
  todos: TodoSummaryItem[];
};

const EMPTY_LINKS: Map<string, string> = new Map();
const EMPTY_TODOS: TodoSummaryItem[] = [];
const EMPTY_SUMMARY: BlockSummary = {
  links: EMPTY_LINKS,
  excerpt: '',
  firstDbId: null,
  charCount: 0,
  todos: EMPTY_TODOS,
};

const PAGE_LINK_SCHEME_RE = /^(?:mission|mininotion):\/\/page\//i;

function safePageIdFromUrl(url: unknown): string {
  if (typeof url !== 'string' || !PAGE_LINK_SCHEME_RE.test(url)) return '';
  try {
    return pageReference(url).pageId || '';
  } catch {
    return '';
  }
}

function recordLink(links: Map<string, string>, targetId: string, snippet: string): void {
  if (!targetId) return;
  const existing = links.get(targetId);
  if (existing === undefined || (existing === '' && snippet !== '')) {
    links.set(targetId, snippet);
  }
}

function scanInlineLinks(content: unknown, targets: string[]): void {
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Record<string, unknown>;
    if (node.type === 'pageMention') {
      const props = node.props as Record<string, unknown> | undefined;
      if (typeof props?.pageId === 'string' && props.pageId) {
        targets.push(props.pageId);
      }
    } else if (node.type === 'link') {
      const targetId = safePageIdFromUrl(node.href);
      if (targetId) targets.push(targetId);
      if (Array.isArray(node.content)) {
        scanInlineLinks(node.content, targets);
      }
    }
  }
}

const blockSummaryCache = new WeakMap<JsonBlock[], BlockSummary>();

export function summarizeBlocks(blocks: JsonBlock[]): BlockSummary {
  if (!Array.isArray(blocks) || blocks.length === 0) return EMPTY_SUMMARY;
  const cached = blockSummaryCache.get(blocks);
  if (cached) return cached;

  const links = new Map<string, string>();
  const todos: TodoSummaryItem[] = [];
  let firstDbId: string | null = null;

  const visit = (items: JsonBlock[]) => {
    for (const block of items) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'checkListItem' && typeof block.id === 'string' && block.id) {
        const todoText = plainText([block]).replace(/\s+/g, ' ').trim();
        if (todoText) {
          todos.push({
            blockId: block.id,
            text: todoText.slice(0, 220),
            checked: Boolean(block.props?.checked),
          });
        }
      }
      let blockSnippet: string | undefined;
      const getSnippet = () => {
        if (blockSnippet !== undefined) return blockSnippet;
        const raw =
          block.type === 'bookmark'
            ? [block.props?.title, block.props?.description].filter((v) => typeof v === 'string' && v).join(' ')
            : plainText(block.content);
        blockSnippet = raw.replace(/\s+/g, ' ').trim().slice(0, 110);
        return blockSnippet;
      };

      if (block.type === 'pageLink' && typeof block.props?.pageId === 'string' && block.props.pageId) {
        recordLink(links, block.props.pageId, getSnippet());
      } else if (
        block.type === 'databaseView' &&
        typeof block.props?.databaseId === 'string' &&
        block.props.databaseId
      ) {
        const dbId = block.props.databaseId;
        if (!firstDbId) firstDbId = dbId;
        recordLink(links, dbId, getSnippet());
      } else if (block.type === 'bookmark') {
        const targetId = safePageIdFromUrl(block.props?.url);
        if (targetId) recordLink(links, targetId, getSnippet());
      }

      if (block.content !== undefined) {
        const targets: string[] = [];
        if (block.type === 'table' && Array.isArray(block.content?.rows)) {
          for (const row of block.content.rows) {
            if (!Array.isArray(row?.cells)) continue;
            for (const cell of row.cells) {
              scanInlineLinks(cell?.type === 'tableCell' ? cell.content : cell, targets);
            }
          }
        } else {
          scanInlineLinks(block.content, targets);
        }
        if (targets.length) {
          const snippet = getSnippet();
          for (const targetId of targets) {
            recordLink(links, targetId, snippet);
          }
        }
      }

      if (Array.isArray(block.children) && block.children.length > 0) {
        visit(block.children);
      }
    }
  };

  visit(blocks);

  const rawText = plainText(blocks);
  const excerpt = rawText.replace(/\s+/g, ' ').trim().slice(0, 140);
  const charCount = rawText.replace(/\s/g, '').length;

  const summary: BlockSummary = { links, excerpt, firstDbId, charCount, todos };
  blockSummaryCache.set(blocks, summary);
  return summary;
}

const workspaceBacklinksCache = new WeakMap<Page[], Record<string, BacklinkEntry[]>>();

export function workspaceBacklinks(workspace: Pick<Workspace, 'pages'> | null | undefined): Record<string, BacklinkEntry[]> {
  if (!workspace?.pages?.length) return {};
  const cached = workspaceBacklinksCache.get(workspace.pages);
  if (cached) return cached;

  const result: Record<string, BacklinkEntry[]> = {};
  for (const page of workspace.pages) {
    if (page.trashedAt || !Array.isArray(page.blocks) || page.blocks.length === 0) continue;
    const { links } = summarizeBlocks(page.blocks);
    for (const [targetId, snippet] of links) {
      if (targetId === page.id) continue;
      (result[targetId] ??= []).push({ pageId: page.id, snippet });
    }
  }

  workspaceBacklinksCache.set(workspace.pages, result);
  return result;
}
