import { plainText, nonHierarchyPageIds } from '../../../shared/mission-notebook/model';
import type { JsonBlock, Page } from '../../../shared/mission-notebook/types';
import { interfaceLanguage } from '../i18n';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export function todayDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isoWeekNumber(now = new Date()): number {
  const date = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

export function timeAwareGreeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 6) return mt('Late night signal watch', '深夜研判');
  if (h < 12) return mt('Good morning', '早安');
  if (h < 18) return mt('Good afternoon', '下午好');
  return mt('Good evening', '晚上好');
}

export function formattedTodaySubtitle(now = new Date()): string {
  const week = isoWeekNumber(now);
  if (interfaceLanguage() === 'zh-CN') {
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]} · 第 ${week} 周`;
  }
  const formatted = now.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
  return `${formatted} · Week ${week}`;
}

export function dailyBriefTitle(dateKey = todayDateKey()): string {
  return mt(`${dateKey} · Daily Intelligence Brief`, `${dateKey} · 今日情报手记`);
}

export function findTodayDailyPage(pages: Page[], dateKey = todayDateKey()): Page | undefined {
  const nonHierarchy = nonHierarchyPageIds(pages);
  return pages.find(
    (p) =>
      !p.trashedAt &&
      !nonHierarchy.has(p.id) &&
      typeof p.title === 'string' &&
      p.title.startsWith(dateKey),
  );
}

export function buildDailyBriefPageData(dateKey = todayDateKey()): Partial<Page> {
  return {
    title: dailyBriefTitle(dateKey),
    icon: 'icon:Sun:orange',
    cover: 'paper',
    color: 'white',
    appearance: { backgroundColor: 'white', surface: 'paper', accentColor: 'orange', coverSize: 'compact' },
    blocks: [
      {
        id: crypto.randomUUID(),
        type: 'callout',
        props: { emoji: 'icon:Sparkles:orange', backgroundColor: 'orange' },
        content: mt(
          'High-signal clips from Bots & Library land here with clickable aexus:// provenance. Track today’s key decisions and delegate monitoring to your AI team.',
          '来自 Bots 频道与 Library 阅读器的精选情报会自动带可点击溯源汇入此处；在此跟进关键研判并交由 AI 员工巡检。',
        ),
      },
      {
        id: crypto.randomUUID(),
        type: 'heading',
        props: { level: 2 },
        content: mt('Key Signals & Action Items', '今日关键线索与行动项'),
      },
      {
        id: crypto.randomUUID(),
        type: 'checkListItem',
        props: { checked: false },
        content: mt('Synthesize top high-signal posts & verify primary sources', '汇总高价值频道动态并核验一手信源'),
      },
      {
        id: crypto.randomUUID(),
        type: 'checkListItem',
        props: { checked: false },
        content: mt('Review scheduled Bot briefings & archive conclusions to Library', '审阅定时 Bot 巡检简报并将结论归档至 Library'),
      },
      {
        id: crypto.randomUUID(),
        type: 'heading',
        props: { level: 2 },
        content: mt('Captured Clips & Provenance', '跨视图摘录与溯源记录'),
      },
      {
        id: crypto.randomUUID(),
        type: 'paragraph',
        content: '',
      },
    ],
  };
}

export const MAX_BLOCK_DEPTH = 64;

function extractOwnBlockText(block: JsonBlock): string {
  if (!block || typeof block !== 'object') return '';
  return plainText({ ...block, children: undefined });
}

export type WorkspaceTodoItem = {
  id: string;
  pageId: string;
  pageTitle: string;
  pageIcon: string;
  blockId: string;
  text: string;
  checked: boolean;
  updatedAt: number;
};

function collectTodosInBlocks(
  blocks: JsonBlock[] | undefined,
  page: Page,
  out: WorkspaceTodoItem[],
  visited = new Set<string>(),
  visitedRefs = new WeakSet<object>(),
  depth = 0,
): void {
  if (!Array.isArray(blocks) || depth >= MAX_BLOCK_DEPTH) return;
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (visitedRefs.has(block)) continue;
    visitedRefs.add(block);
    if (typeof block.id === 'string' && block.id) {
      if (visited.has(block.id)) continue;
      visited.add(block.id);
    }
    if (block.type === 'checkListItem') {
      const text = extractOwnBlockText(block).replace(/\s+/g, ' ').trim();
      if (text && block.id) {
        out.push({
          id: `${page.id}:${block.id}`,
          pageId: page.id,
          pageTitle: page.title || mt('Untitled', '无标题'),
          pageIcon: page.icon || '',
          blockId: block.id,
          text,
          checked: Boolean(block.props?.checked),
          updatedAt: page.updatedAt || 0,
        });
      }
    }
    if (Array.isArray(block.children) && block.children.length > 0) {
      collectTodosInBlocks(block.children, page, out, visited, visitedRefs, depth + 1);
    }
  }
}

type CachedPageTodos = {
  blocksRef: JsonBlock[] | undefined;
  deferredTodosRef: Page['_todos'];
  title: string;
  icon: string;
  updatedAt: number;
  lang: string;
  items: WorkspaceTodoItem[];
};

const perPageTodoCache = new Map<string, CachedPageTodos>();
const MAX_PAGE_TODO_CACHE = 800;

function extractSinglePageTodosMemoized(page: Page, lang: string): WorkspaceTodoItem[] {
  const hasBlocks = Array.isArray(page.blocks) && page.blocks.length > 0;
  const blocksRef = hasBlocks ? page.blocks : undefined;
  const deferredTodosRef = !hasBlocks && Array.isArray(page._todos) && page._todos.length > 0 ? page._todos : undefined;
  const title = page.title || '';
  const icon = page.icon || '';
  const updatedAt = page.updatedAt || 0;

  const hit = perPageTodoCache.get(page.id);
  if (
    hit &&
    hit.blocksRef === blocksRef &&
    hit.deferredTodosRef === deferredTodosRef &&
    hit.title === title &&
    hit.icon === icon &&
    hit.updatedAt === updatedAt &&
    hit.lang === lang
  ) {
    return hit.items;
  }

  const items: WorkspaceTodoItem[] = [];
  if (blocksRef) {
    collectTodosInBlocks(blocksRef, page, items);
  } else if (deferredTodosRef) {
    for (const item of deferredTodosRef) {
      if (!item?.blockId || !item.text) continue;
      items.push({
        id: `${page.id}:${item.blockId}`,
        pageId: page.id,
        pageTitle: title || mt('Untitled', '无标题'),
        pageIcon: icon,
        blockId: item.blockId,
        text: item.text,
        checked: Boolean(item.checked),
        updatedAt,
      });
    }
  }

  if (perPageTodoCache.size >= MAX_PAGE_TODO_CACHE && !perPageTodoCache.has(page.id)) {
    const oldestKey = perPageTodoCache.keys().next().value;
    if (oldestKey !== undefined) perPageTodoCache.delete(oldestKey);
  }
  perPageTodoCache.set(page.id, {
    blocksRef,
    deferredTodosRef,
    title,
    icon,
    updatedAt,
    lang,
    items,
  });
  return items;
}

export function extractWorkspaceTodos(pages: Page[]): WorkspaceTodoItem[] {
  const lang = interfaceLanguage();
  const nonHierarchy = nonHierarchyPageIds(pages);
  const out: WorkspaceTodoItem[] = [];
  const activeIds = new Set<string>();
  for (const page of pages) {
    activeIds.add(page.id);
    if (page.trashedAt || page.templateFor || nonHierarchy.has(page.id)) continue;
    const pageTodos = extractSinglePageTodosMemoized(page, lang);
    for (let i = 0; i < pageTodos.length; i += 1) {
      out.push(pageTodos[i]);
    }
  }
  if (perPageTodoCache.size > activeIds.size + 64) {
    for (const cachedId of perPageTodoCache.keys()) {
      if (!activeIds.has(cachedId)) perPageTodoCache.delete(cachedId);
    }
  }
  out.sort((a, b) => {
    if (a.checked !== b.checked) return a.checked ? 1 : -1;
    return b.updatedAt - a.updatedAt;
  });
  return out;
}

const checklistProgressCache = new WeakMap<JsonBlock[], { done: number; total: number; pct: number }>();

export function countPageChecklistProgress(
  blocks: JsonBlock[] | undefined,
  deferredTodos?: Page['_todos'],
): {
  done: number;
  total: number;
  pct: number;
} {
  if ((!Array.isArray(blocks) || blocks.length === 0) && Array.isArray(deferredTodos) && deferredTodos.length > 0) {
    let done = 0;
    let total = 0;
    for (const item of deferredTodos) {
      if (!item?.text) continue;
      total += 1;
      if (item.checked) done += 1;
    }
    return { done, total, pct: total > 0 ? Math.round((done / total) * 100) : 0 };
  }
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { done: 0, total: 0, pct: 0 };
  }
  const cached = checklistProgressCache.get(blocks);
  if (cached) return cached;

  let done = 0;
  let total = 0;
  const visited = new Set<string>();
  const visitedRefs = new WeakSet<object>();
  const walk = (list: JsonBlock[] | undefined, depth: number) => {
    if (!Array.isArray(list) || depth >= MAX_BLOCK_DEPTH) return;
    for (const block of list) {
      if (!block || typeof block !== 'object') continue;
      if (visitedRefs.has(block)) continue;
      visitedRefs.add(block);
      if (typeof block.id === 'string' && block.id) {
        if (visited.has(block.id)) continue;
        visited.add(block.id);
      }
      if (block.type === 'checkListItem') {
        const text = extractOwnBlockText(block).trim();
        if (text) {
          total += 1;
          if (block.props?.checked) done += 1;
        }
      }
      if (Array.isArray(block.children) && block.children.length > 0) {
        walk(block.children, depth + 1);
      }
    }
  };
  walk(blocks, 0);
  const computed = { done, total, pct: total > 0 ? Math.round((done / total) * 100) : 0 };
  checklistProgressCache.set(blocks, computed);
  return computed;
}

export function toggleChecklistBlockInTree(
  blocks: JsonBlock[],
  blockId: string,
): { blocks: JsonBlock[]; changed: boolean; nextChecked: boolean } {
  let changed = false;
  let nextChecked = false;
  const visited = new Set<string>();
  const visitedRefs = new WeakSet<object>();
  const walk = (list: JsonBlock[], depth: number): JsonBlock[] => {
    if (!Array.isArray(list) || depth >= MAX_BLOCK_DEPTH) return list;
    return list.map((block) => {
      if (!block || typeof block !== 'object') return block;
      if (visitedRefs.has(block)) return block;
      visitedRefs.add(block);
      if (typeof block.id === 'string' && block.id) {
        if (visited.has(block.id)) return block;
        visited.add(block.id);
      }
      let currentBlock = block;
      if (block.id === blockId && block.type === 'checkListItem') {
        changed = true;
        nextChecked = !Boolean(block.props?.checked);
        currentBlock = {
          ...block,
          props: { ...(block.props || {}), checked: nextChecked },
        };
      }
      if (Array.isArray(currentBlock.children) && currentBlock.children.length > 0) {
        const nextChildren = walk(currentBlock.children, depth + 1);
        if (nextChildren !== currentBlock.children) {
          return { ...currentBlock, children: nextChildren };
        }
      }
      return currentBlock;
    });
  };
  const next = walk(blocks, 0);
  return { blocks: changed ? next : blocks, changed, nextChecked };
}

export function buildQuickCaptureBlock(kind: 'todo' | 'note', text: string): JsonBlock {
  const clean = text.trim();
  if (kind === 'todo') {
    return {
      id: crypto.randomUUID(),
      type: 'checkListItem',
      props: { checked: false },
      content: clean,
    };
  }
  return {
    id: crypto.randomUUID(),
    type: 'callout',
    props: { emoji: 'icon:Lightbulb:yellow', backgroundColor: 'yellow' },
    content: clean,
  };
}

export type StarterBlueprint = {
  id: 'daily' | 'intel' | 'spec' | 'kanban';
  title: string;
  subtitle: string;
  tag: string;
  accent: string;
  icon: string;
  pageData: () => Partial<Page>;
  withTaskDatabase?: boolean;
};

export function getStarterBlueprints(): StarterBlueprint[] {
  return [
    {
      id: 'daily',
      title: mt("Today's Intelligence Brief", '今日情报手记'),
      subtitle: mt('Cross-channel clips, Bot verification & key actions', '跨频道情报汇总 · Bot 核验 · 关键行动'),
      tag: mt('Daily', '每日'),
      accent: '#f59e0b',
      icon: 'icon:Sun:orange',
      pageData: () => buildDailyBriefPageData(),
    },
    {
      id: 'intel',
      title: mt('Topic Intelligence Dossier', '专题情报研判档案'),
      subtitle: mt('Multi-source evidence matrix, counter-signals & Bot watch', '多源证据对比表 · 反向信号 · 持续追踪'),
      tag: mt('Research', '研判'),
      accent: '#0ea5e9',
      icon: 'icon:Radar:blue',
      pageData: () => ({
        title: mt('Topic Intelligence Dossier', '专题情报研判档案'),
        icon: 'icon:Radar:blue',
        cover: 'blue',
        color: 'white',
        appearance: { accentColor: 'blue', surface: 'paper', coverSize: 'compact' },
        blocks: [
          {
            id: crypto.randomUUID(),
            type: 'callout',
            props: { emoji: 'icon:Radar:blue', backgroundColor: 'blue' },
            content: mt(
              'Core Thesis & Watch Scope: Aggregate primary signals from Channels & Library papers, then assign a scheduled Bot to write updates back here.',
              '核心命题与追踪边界：汇聚频道一手动态与 Library 深度文献，可点击右上角「布置任务」让 Bot 定期巡检回写。',
            ),
          },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Multi-Source Signal Matrix', '多源情报对照矩阵') },
          {
            id: crypto.randomUUID(),
            type: 'table',
            content: {
              type: 'tableContent',
              rows: [
                { cells: [mt('Source / Channel', '来源渠道'), mt('Key Claim & Evidence', '核心论点与事实'), mt('Confidence', '可信度')] },
                { cells: [mt('Primary Paper / Official', '一手论文 / 官方发布'), '', mt('High', '高')] },
                { cells: [mt('Community / Field Signal', '社区与一线实测反馈'), '', mt('Medium', '中')] },
              ],
            },
          },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Verification & Next Actions', '待核验问题与行动清单') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Cross-check claims with Library primary PDFs', '结合 Library 原始文献交叉核验核心数据') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Deploy recurring Bot monitor on this page', '为当前专题配置定时或新闻触发巡检 Bot') },
        ],
      }),
    },
    {
      id: 'spec',
      title: mt('Deep Spec & Diagram', '深度方案 + 架构图'),
      subtitle: mt('Problem brief, interactive Mermaid diagram & trade-offs', '问题定义 · 实时 Mermaid 流程图 · 方案对比'),
      tag: mt('Spec', '方案'),
      accent: '#10b981',
      icon: 'icon:Compass:green',
      pageData: () => ({
        title: mt('Architecture & Product Spec', '产品与架构方案'),
        icon: 'icon:Compass:green',
        cover: 'sage',
        color: 'white',
        appearance: { accentColor: 'green', surface: 'paper', coverSize: 'compact' },
        blocks: [
          {
            id: crypto.randomUUID(),
            type: 'callout',
            props: { emoji: 'icon:Lightbulb:green', backgroundColor: 'green' },
            content: mt('One-sentence thesis: What problem does this solve and why now?', '一句话主张：要解决什么核心问题？为什么现在做？'),
          },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('System Flow', '核心流程图') },
          {
            id: crypto.randomUUID(),
            type: 'mermaid',
            props: {
              code: 'flowchart LR\n  Channels["Bots & Channels"] --> Library["Library Deep Read"]\n  Library --> Mission["Mission Topic Hub"]\n  Mission --> Scheduler["24/7 Bot Write-Back"]',
            },
          },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Trade-offs & Options', '方案对比') },
          {
            id: crypto.randomUUID(),
            type: 'table',
            content: {
              type: 'tableContent',
              rows: [
                { cells: [mt('Option', '方案'), mt('Upside', '收益'), mt('Risk', '风险')] },
                { cells: [mt('Option A (Recommended)', '方案 A（推荐）'), '', ''] },
                { cells: [mt('Option B', '方案 B'), '', ''] },
              ],
            },
          },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Verification Checklist', '验收清单') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Core implementation & edge cases verified', '核心实现与边界用例验证通过') },
        ],
      }),
    },
    {
      id: 'kanban',
      title: mt('Smart Multi-View Board', '智能多视图追踪看板'),
      subtitle: mt('Table + Board + Calendar + Timeline linked to Bot schedules', '表格 + 看板 + 日历 + 时间线，实时联动 Bot 任务'),
      tag: mt('Tracker', '看板'),
      accent: '#3b82f6',
      icon: 'icon:Database:blue',
      withTaskDatabase: true,
      pageData: () => ({
        title: mt('Mission Execution Board', 'Mission 议题追踪看板'),
        icon: 'icon:Database:blue',
        color: 'white',
        fullWidth: true,
      }),
    },
  ];
}
