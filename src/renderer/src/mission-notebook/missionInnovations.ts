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
  if (h < 6) return mt('Late night focus', '深夜专注');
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
  return mt(`${dateKey} · Daily Brief`, `${dateKey} · 今日手记`);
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
          'Capture quick ideas, check off today’s Top 3 priorities, and hand repeatable work to your AI Agents.',
          '快速记录闪念、推进今日最重要的 3 件事，把重复工作一键交给 AI 员工。',
        ),
      },
      {
        id: crypto.randomUUID(),
        type: 'heading',
        props: { level: 2 },
        content: mt('Top 3 Priorities', '今日核心三件事'),
      },
      {
        id: crypto.randomUUID(),
        type: 'checkListItem',
        props: { checked: false },
        content: mt('Ship the most impactful milestone today', '推进今天最具价值的一件事'),
      },
      {
        id: crypto.randomUUID(),
        type: 'checkListItem',
        props: { checked: false },
        content: mt('Review AI Agent updates & follow-ups', '查看 AI 员工进展与待办跟进'),
      },
      {
        id: crypto.randomUUID(),
        type: 'heading',
        props: { level: 2 },
        content: mt('Quick Capture & Notes', '闪念速记与随手记'),
      },
      {
        id: crypto.randomUUID(),
        type: 'paragraph',
        content: '',
      },
      {
        id: crypto.randomUUID(),
        type: 'heading',
        props: { level: 2 },
        content: mt('Evening Reflection', '今日复盘'),
      },
      {
        id: crypto.randomUUID(),
        type: 'bulletListItem',
        content: mt('One win worth keeping:', '今天最值得记录的一个小进展：'),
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

export function extractWorkspaceTodos(pages: Page[]): WorkspaceTodoItem[] {
  const nonHierarchy = nonHierarchyPageIds(pages);
  const out: WorkspaceTodoItem[] = [];
  for (const page of pages) {
    if (page.trashedAt || page.templateFor || nonHierarchy.has(page.id)) continue;
    if (Array.isArray(page.blocks) && page.blocks.length > 0) {
      collectTodosInBlocks(page.blocks, page, out);
    } else if (Array.isArray(page._todos) && page._todos.length > 0) {
      for (const item of page._todos) {
        if (!item?.blockId || !item.text) continue;
        out.push({
          id: `${page.id}:${item.blockId}`,
          pageId: page.id,
          pageTitle: page.title || mt('Untitled', '无标题'),
          pageIcon: page.icon || '',
          blockId: item.blockId,
          text: item.text,
          checked: Boolean(item.checked),
          updatedAt: page.updatedAt || 0,
        });
      }
    }
  }
  out.sort((a, b) => {
    if (a.checked !== b.checked) return a.checked ? 1 : -1;
    return b.updatedAt - a.updatedAt;
  });
  return out;
}

export function countPageChecklistProgress(
  blocks: JsonBlock[] | undefined,
  deferredTodos?: Page['_todos'],
): {
  done: number;
  total: number;
  pct: number;
} {
  let done = 0;
  let total = 0;
  if ((!Array.isArray(blocks) || blocks.length === 0) && Array.isArray(deferredTodos) && deferredTodos.length > 0) {
    for (const item of deferredTodos) {
      if (!item?.text) continue;
      total += 1;
      if (item.checked) done += 1;
    }
    return { done, total, pct: total > 0 ? Math.round((done / total) * 100) : 0 };
  }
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
  return { done, total, pct: total > 0 ? Math.round((done / total) * 100) : 0 };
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
  id: 'daily' | 'okr' | 'meeting' | 'spec' | 'weekly' | 'kanban';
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
      title: mt("Today's Daily Brief", '今日手记'),
      subtitle: mt('Top 3 focus, quick inbox & evening reflection', '核心三件事 · 闪念速记 · 每日复盘'),
      tag: mt('Daily', '每日'),
      accent: '#f59e0b',
      icon: 'icon:Sun:orange',
      pageData: () => buildDailyBriefPageData(),
    },
    {
      id: 'okr',
      title: mt('Goal & OKR Tracker', '目标与 OKR 追踪'),
      subtitle: mt('Objective callout, measurable KRs & milestones', '目标锚定 · 量化关键结果 · 里程碑清单'),
      tag: mt('Strategy', '目标'),
      accent: '#6366f1',
      icon: 'icon:Target:purple',
      pageData: () => ({
        title: mt('Q4 Goal & OKR Tracker', '季度目标与 OKR 追踪'),
        icon: 'icon:Target:purple',
        cover: 'dusk',
        color: 'white',
        appearance: { accentColor: 'purple', surface: 'paper', coverSize: 'compact' },
        blocks: [
          {
            id: crypto.randomUUID(),
            type: 'callout',
            props: { emoji: 'icon:Target:purple', backgroundColor: 'purple' },
            content: mt(
              'North Star Objective: What single outcome will make this quarter unforgettable?',
              '北极星目标：哪一个核心结果，能让这个阶段真正跃升？',
            ),
          },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Key Results', '关键结果 (KR)') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('KR1: Define measurable target & baseline', 'KR1：明确可量化指标与当前基线') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('KR2: Deliver core milestone ahead of schedule', 'KR2：按期交付核心里程碑并验收') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('KR3: Validate real user impact & iterate', 'KR3：验证真实效果并完成复盘迭代') },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Scorecard', '进展评分表') },
          {
            id: crypto.randomUUID(),
            type: 'table',
            content: {
              type: 'tableContent',
              rows: [
                { cells: [mt('Milestone', '里程碑'), mt('Owner', '负责人'), mt('Confidence', '信心指数')] },
                { cells: [mt('Phase 1 · Discovery', '阶段一 · 验证'), '', '80%'] },
                { cells: [mt('Phase 2 · Launch', '阶段二 · 发布'), '', '60%'] },
              ],
            },
          },
        ],
      }),
    },
    {
      id: 'meeting',
      title: mt('Meeting → Action', '高效会议纪要'),
      subtitle: mt('Zero-fluff agenda, decisions & owner checklist', '议程 · 关键决策 · 可勾选行动项'),
      tag: mt('Team', '协作'),
      accent: '#0ea5e9',
      icon: 'icon:CalendarDays:blue',
      pageData: () => ({
        title: mt(`${todayDateKey()} · Meeting Notes`, `${todayDateKey()} · 会议纪要`),
        icon: 'icon:CalendarDays:blue',
        cover: 'blue',
        color: 'white',
        appearance: { accentColor: 'blue', coverSize: 'compact' },
        blocks: [
          {
            id: crypto.randomUUID(),
            type: 'callout',
            props: { emoji: 'icon:CalendarDays:blue', backgroundColor: 'blue' },
            content: mt('Date: Today · Attendees: · Goal: Align & decide next actions', '时间：今日 · 参与人： · 会议目标：对齐方案并明确下一步行动'),
          },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Key Decisions', '关键决策') },
          { id: crypto.randomUUID(), type: 'bulletListItem', content: mt('Decision 1 — rationale & trade-offs', '决策一：结论与取舍依据') },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Action Items', '待办行动项') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Owner: Follow up on concrete deliverable', '负责人：跟进具体交付并同步进度') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Schedule next checkpoint', '确认下一次同步检查点') },
        ],
      }),
    },
    {
      id: 'spec',
      title: mt('Deep Spec & Diagram', '深度方案 + 架构图'),
      subtitle: mt('Problem brief, interactive Mermaid diagram & trade-offs', '问题定义 · 实时 Mermaid 流程图 · 方案对比'),
      tag: mt('Build', '方案'),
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
              code: 'flowchart LR\n  Input["User Intent"] --> Core["Mission Engine"]\n  Core --> Agent["AI Execution"]\n  Agent --> Result["Verified Outcome"]',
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
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Launch Checklist', '上线验收清单') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Core implementation & edge cases verified', '核心实现与边界用例验证通过') },
        ],
      }),
    },
    {
      id: 'weekly',
      title: mt('Weekly Review & Habits', '周复盘与习惯'),
      subtitle: mt('Wins, energy audit & next week’s 3 commitments', '本周高光 · 精力审计 · 下周三承诺'),
      tag: mt('Reflect', '复盘'),
      accent: '#ec4899',
      icon: 'icon:Leaf:pink',
      pageData: () => ({
        title: mt(`Week ${isoWeekNumber()} · Weekly Review`, `第 ${isoWeekNumber()} 周 · 周复盘`),
        icon: 'icon:Leaf:pink',
        cover: 'pink',
        color: 'white',
        appearance: { accentColor: 'pink', surface: 'paper', coverSize: 'compact' },
        blocks: [
          {
            id: crypto.randomUUID(),
            type: 'callout',
            props: { emoji: 'icon:Leaf:pink', backgroundColor: 'pink' },
            content: mt('Close the week calmly — keep what gave you energy, drop what created friction.', '给本周一个清爽的收尾：留下带来能量的事，删掉无意义的阻力。'),
          },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('3 Highlights This Week', '本周三个高光时刻') },
          { id: crypto.randomUUID(), type: 'bulletListItem', content: '' },
          { id: crypto.randomUUID(), type: 'heading', props: { level: 2 }, content: mt('Next Week Commitments', '下周只抓三件事') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Priority #1:', '核心事项 1：') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Priority #2:', '核心事项 2：') },
          { id: crypto.randomUUID(), type: 'checkListItem', props: { checked: false }, content: mt('Habit to protect:', '坚持一个小习惯：') },
        ],
      }),
    },
    {
      id: 'kanban',
      title: mt('Smart Multi-View Board', '智能多视图看板'),
      subtitle: mt('Table + Kanban + Calendar + Timeline ready out of the box', '开箱即用：表格 + 看板 + 日历 + 时间线'),
      tag: mt('Database', '看板'),
      accent: '#3b82f6',
      icon: 'icon:Database:blue',
      withTaskDatabase: true,
      pageData: () => ({
        title: mt('Mission Execution Board', 'Mission 执行看板'),
        icon: 'icon:Database:blue',
        color: 'white',
        fullWidth: true,
      }),
    },
  ];
}
