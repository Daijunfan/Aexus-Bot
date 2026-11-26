import { Temporal } from '@js-temporal/polyfill';
import type { Mission } from '../../../../shared/missions';
import type { ScheduledJob } from '../../../../shared/scheduler';
import { emptyFilters } from '../../../../shared/mission-notebook/database/model';
import {
  dateParts,
  localTimeZone,
  makeDateValue,
} from '../../../../shared/mission-notebook/database/dateValue';
import { makePage } from '../../../../shared/mission-notebook/model';
import { extractPageTaskRefs, getPrimaryPageTaskRef, parseTaskRefValue } from '../../../../shared/mission-notebook/taskRefs';
import type {
  Database,
  DatabaseView,
  DatabaseViewState,
  JsonBlock,
  Page,
  Property,
  ViewType,
  Workspace,
} from '../../../../shared/mission-notebook/types';
import {
  formatMissionRule,
  formatScheduleRule,
  missionStatusBadge,
  PRIORITY_LABELS,
  scheduleRuleCategory,
  scheduleStatusBadge,
  userVisibleTags,
  type TaskEmployee,
} from './planningTypes';
import { mt } from '../i18nCatalog';

export const TASK_COL = {
  kind: 'task_kind',
  status: 'task_status',
  assignee: 'task_assignee',
  schedule: 'task_schedule',
  rule: 'task_rule',
  priority: 'task_priority',
  tags: 'task_tags',
  ref: 'task_ref',
} as const;

export type TaskPagePreset = 'multi' | 'calendar' | 'board' | 'table';

export type TaskKind = 'once' | 'repeat' | 'event' | 'mission';

export function taskKindLabels(): Record<TaskKind, string> {
  return {
    once: mt('One-time', '定时单次'),
    repeat: mt('Recurring', '重复周期'),
    event: mt('Event-driven', '事件驱动'),
    mission: mt('Persistent Mission', '持续督办'),
  };
}

export const TASK_KIND_LABELS: Record<TaskKind, string> = taskKindLabels();

export const TASK_KIND_ICONS: Record<'once' | 'repeat' | 'event' | 'mission', string> = {
  once: 'icon:Clock:blue',
  repeat: 'icon:Repeat:blue',
  event: 'icon:Zap:orange',
  mission: 'icon:Target:red',
};

function taskStatusLabels() {
  return {
    paused: mt('Paused', '已暂停'),
    expired: mt('Authorization expired', '授权失效'),
    scheduled: mt('Scheduled', '已排期'),
    waiting: mt('Waiting for event', '等待事件'),
    supervised: mt('Supervised', '督办中'),
    attention: mt('Needs attention', '需处理'),
    completed: mt('Completed', '已完成'),
    limit: mt('Occurrence limit reached', '已达次数上限'),
  } as const;
}

export function isPausedTaskStatus(value?: unknown): boolean {
  return value === 'Paused' || value === '已暂停';
}

function isScheduledTaskStatus(value?: unknown): boolean {
  return value === 'Scheduled' || value === '已排期' || value === 'Waiting for event' || value === '等待事件';
}

function isCompletedTaskStatus(value?: unknown): boolean {
  return value === 'Completed' || value === '已完成';
}

function isSupervisedTaskStatus(value?: unknown): boolean {
  return value === 'Supervised' || value === '督办中';
}

export function parseTaskRef(
  raw: unknown,
): { kind: 'schedule' | 'mission'; id: string } | null {
  const parsed = parseTaskRefValue(raw);
  return parsed ? { kind: parsed.kind, id: parsed.id } : null;
}

export function getPageTaskRef(page: Page): { kind: 'schedule' | 'mission'; id: string } | null {
  const parsed = getPrimaryPageTaskRef(page);
  return parsed ? { kind: parsed.kind, id: parsed.id } : null;
}

export function isTaskDatabase(database?: Database | null): boolean {
  return Boolean(
    database?.columns?.some((c) => c.id === TASK_COL.ref || c.id === TASK_COL.kind),
  );
}

export function buildAgentTaskColumns(assigneeOptions: string[] = [], tagOptions: string[] = []): Property[] {
  const kinds = taskKindLabels();
  const status = taskStatusLabels();
  const statusOptions = [
    status.paused,
    status.expired,
    status.scheduled,
    status.waiting,
    status.supervised,
    status.attention,
    status.completed,
    status.limit,
  ];
  const priorities = [mt('Urgent', '紧急'), mt('High', '高'), mt('Normal', '普通'), mt('Low', '低')];
  return [
    {
      id: TASK_COL.kind,
      name: mt('Task Type', '任务类型'),
      type: 'select',
      options: [kinds.once, kinds.repeat, kinds.event, kinds.mission],
      optionColors: {
        [kinds.once]: 'blue',
        [kinds.repeat]: 'purple',
        [kinds.event]: 'orange',
        [kinds.mission]: 'pink',
      },
    },
    {
      id: TASK_COL.status,
      name: mt('Status', '运行状态'),
      type: 'status',
      options: statusOptions,
      defaultStatus: status.scheduled,
      statusGroups: {
        todo: [status.paused, status.expired],
        doing: [status.scheduled, status.waiting, status.supervised, status.attention],
        done: [status.completed, status.limit],
      },
      optionColors: {
        [status.scheduled]: 'blue',
        [status.waiting]: 'orange',
        [status.supervised]: 'purple',
        [status.attention]: 'red',
        [status.paused]: 'gray',
        [status.expired]: 'red',
        [status.completed]: 'green',
        [status.limit]: 'green',
      },
    },
    {
      id: TASK_COL.assignee,
      name: mt('Assignee', '执行员工'),
      type: 'multiSelect',
      options: [...new Set(assigneeOptions.filter(Boolean))],
    },
    {
      id: TASK_COL.schedule,
      name: mt('Next Run / Due', '下次触发 / 排期'),
      type: 'date',
    },
    {
      id: TASK_COL.rule,
      name: mt('Schedule Rule', '触发规则'),
      type: 'text',
    },
    {
      id: TASK_COL.priority,
      name: mt('Priority', '优先级'),
      type: 'select',
      options: priorities,
      optionColors: {
        [priorities[0]]: 'red',
        [priorities[1]]: 'orange',
        [priorities[2]]: 'blue',
        [priorities[3]]: 'gray',
      },
    },
    {
      id: TASK_COL.tags,
      name: mt('Tags', '标签'),
      type: 'multiSelect',
      options: [...new Set(tagOptions.filter(Boolean))],
    },
    {
      id: TASK_COL.ref,
      name: mt('Task ID', '任务关联ID'),
      type: 'text',
    },
  ];
}

export function ensureAgentTaskColumns(
  database: Database,
  assigneeOptions: string[] = [],
  tagOptions: string[] = [],
): Database {
  const canonical = buildAgentTaskColumns(assigneeOptions, tagOptions);
  const existingById = new Map(database.columns.map((c) => [c.id, c]));
  let changed = false;
  const nextColumns = [...database.columns];

  for (const col of canonical) {
    const prev = existingById.get(col.id);
    if (!prev) {
      nextColumns.push(col);
      changed = true;
    } else if (col.options?.length) {
      const mergedOpts = [...new Set([...(prev.options ?? []), ...col.options])];
      if (mergedOpts.length !== (prev.options ?? []).length) {
        const idx = nextColumns.findIndex((c) => c.id === col.id);
        nextColumns[idx] = { ...prev, options: mergedOpts };
        changed = true;
      }
    }
  }

  const nextViews = database.views?.map((v) => {
    let updated = v;
    if (!(v.hiddenProperties ?? []).includes(TASK_COL.ref)) {
      changed = true;
      updated = { ...updated, hiddenProperties: [...(updated.hiddenProperties ?? []), TASK_COL.ref] };
    }
    if (
      updated.type === 'table' &&
      updated.columnWidths &&
      updated.columnWidths.title === 236 &&
      updated.columnWidths[TASK_COL.priority] === 96 &&
      updated.columnWidths[TASK_COL.tags] === 108 &&
      updated.columnWidths[TASK_COL.schedule] === 148
    ) {
      changed = true;
      updated = {
        ...updated,
        columnWidths: {
          ...updated.columnWidths,
          title: 268,
          [TASK_COL.kind]: 116,
          [TASK_COL.status]: 120,
          [TASK_COL.assignee]: 122,
          [TASK_COL.schedule]: 172,
          [TASK_COL.rule]: 156,
          [TASK_COL.priority]: 114,
          [TASK_COL.tags]: 128,
        },
      };
    }
    return updated;
  });

  if (!changed) return database;
  return {
    ...database,
    columns: nextColumns,
    ...(nextViews ? { views: nextViews } : {}),
  };
}

export function createTaskDatabaseViews(primaryType: ViewType = 'table'): {
  views: DatabaseView[];
  activeViewId: string;
  view: ViewType;
} {
  const hidden = [TASK_COL.ref];
  const tableView: DatabaseView = {
    id: crypto.randomUUID(),
    name: mt('All Tasks', '任务总表'),
    type: 'table',
    filters: emptyFilters(),
    sorts: [],
    hiddenProperties: hidden,
    openPagesIn: 'side',
    calculations: { title: 'count' },
    columnWidths: {
      title: 268,
      [TASK_COL.kind]: 116,
      [TASK_COL.status]: 120,
      [TASK_COL.assignee]: 122,
      [TASK_COL.schedule]: 172,
      [TASK_COL.rule]: 156,
      [TASK_COL.priority]: 114,
      [TASK_COL.tags]: 128,
    },
  };

  const boardView: DatabaseView = {
    id: crypto.randomUUID(),
    name: mt('Status Board', '状态看板'),
    type: 'board',
    groupBy: TASK_COL.status,
    colorColumns: true,
    filters: emptyFilters(),
    sorts: [],
    hiddenProperties: hidden,
    openPagesIn: 'side',
  };

  const calendarView: DatabaseView = {
    id: crypto.randomUUID(),
    name: mt('Calendar', '排期日历'),
    type: 'calendar',
    calendarBy: TASK_COL.schedule,
    calendarMode: 'month',
    filters: emptyFilters(),
    sorts: [],
    hiddenProperties: hidden,
    openPagesIn: 'side',
  };

  const timelineView: DatabaseView = {
    id: crypto.randomUUID(),
    name: mt('Timeline', '时间线'),
    type: 'timeline',
    calendarBy: TASK_COL.schedule,
    timelineScale: 'week',
    filters: emptyFilters(),
    sorts: [],
    hiddenProperties: hidden,
    openPagesIn: 'side',
  };

  const planView: DatabaseView = {
    id: crypto.randomUUID(),
    name: mt('Schedule Plan', '日程规划'),
    type: 'plan',
    calendarBy: TASK_COL.schedule,
    planMode: 'week',
    planDoneBy: TASK_COL.status,
    planDoneValue: mt('Completed', '已完成'),
    planShowBacklog: true,
    filters: emptyFilters(),
    sorts: [],
    hiddenProperties: hidden,
    openPagesIn: 'side',
  };

  const chartView: DatabaseView = {
    id: crypto.randomUUID(),
    name: mt('Chart', '统计图'),
    type: 'chart',
    chartType: 'donut',
    chartGroup: TASK_COL.kind,
    chartAggregation: 'count',
    filters: emptyFilters(),
    sorts: [],
    hiddenProperties: hidden,
    openPagesIn: 'side',
  };

  const views = [tableView, boardView, calendarView, timelineView, planView, chartView];
  const active = views.find((v) => v.type === primaryType) ?? tableView;
  return {
    views,
    activeViewId: active.id,
    view: active.type,
  };
}

export function createLinkedSingleViewState(
  type: ViewType,
  name: string,
  extra: Partial<DatabaseView> = {},
): string {
  const view: DatabaseView = {
    id: crypto.randomUUID(),
    name,
    type,
    filters: emptyFilters(),
    sorts: [],
    hiddenProperties: [TASK_COL.ref],
    openPagesIn: 'side',
    ...(type === 'calendar' || type === 'timeline' || type === 'plan'
      ? { calendarBy: TASK_COL.schedule }
      : {}),
    ...(type === 'board'
      ? { groupBy: TASK_COL.status, colorColumns: true }
      : {}),
    ...(type === 'chart'
      ? { chartType: 'bar', chartGroup: TASK_COL.kind, chartAggregation: 'count' }
      : {}),
    ...extra,
  };
  const state: DatabaseViewState = {
    views: [view],
    activeViewId: view.id,
    view: view.type,
  };
  return JSON.stringify(state);
}

export function createAgentTaskDatabase(
  primaryType: ViewType = 'table',
  assigneeOptions: string[] = [],
  tagOptions: string[] = [],
): Database {
  const viewBundle = createTaskDatabaseViews(primaryType);
  return {
    columns: buildAgentTaskColumns(assigneeOptions, tagOptions),
    views: viewBundle.views,
    activeViewId: viewBundle.activeViewId,
    view: viewBundle.view,
    calendarBy: TASK_COL.schedule,
    groupBy: TASK_COL.status,
  };
}

function safeScheduleDateValue(
  iso: string | null | undefined,
  zone: string,
): Page['values'][string] {
  if (!iso) return '';
  try {
    const localZone = localTimeZone();
    if (!zone || zone === localZone) {
      return Temporal.Instant.from(iso)
        .toZonedDateTimeISO(localZone)
        .toPlainDateTime()
        .toString({ smallestUnit: 'minute' });
    }
    return makeDateValue(iso, undefined, zone);
  } catch {
    return '';
  }
}

function buildRecordBlocks(prompt: string, notes?: string): JsonBlock[] {
  const blocks: JsonBlock[] = [
    {
      id: crypto.randomUUID(),
      type: 'heading',
      props: { level: 3 },
      content: [{ type: 'text', text: mt('Execution instruction and delivery goal', '执行指令与交付目标'), styles: {} }],
    },
    {
      id: crypto.randomUUID(),
      type: 'paragraph',
      content: prompt.trim()
        ? [{ type: 'text', text: prompt.trim(), styles: {} }]
        : [],
    },
  ];
  if (notes?.trim()) {
    blocks.push(
      {
        id: crypto.randomUUID(),
        type: 'heading',
        props: { level: 3 },
        content: [{ type: 'text', text: mt('Planning notes', '规划备注'), styles: {} }],
      },
      {
        id: crypto.randomUUID(),
        type: 'paragraph',
        content: [{ type: 'text', text: notes.trim(), styles: {} }],
      },
    );
  }
  return blocks;
}

export function jobToTaskRecordData(
  job: ScheduledJob,
  employees: TaskEmployee[],
  hostTimezone: string,
): {
  ref: string;
  title: string;
  icon: string;
  assignees: string[];
  tags: string[];
  values: Page['values'];
  blocks: JsonBlock[];
} {
  const category = scheduleRuleCategory(job);
  const badge = scheduleStatusBadge(job);
  const empName =
    employees.find((e) => e.id === job.action.employeeId)?.title || mt('Unassigned', '未分配员工');
  const tags = userVisibleTags(job.plan?.tags);
  const zone =
    job.rule.kind === 'weekly' || job.rule.kind === 'monthly'
      ? job.rule.timezone || hostTimezone
      : hostTimezone;
  const dateSource =
    job.nextAt || (job.rule.kind === 'once' ? job.rule.at : undefined);
  const priorityLabel = PRIORITY_LABELS[job.plan?.priority || 'normal'] || mt('Normal', '普通');
  const ref = `schedule:${job.id}`;

  return {
    ref,
    title: job.name,
    icon: TASK_KIND_ICONS[category],
    assignees: [empName],
    tags,
    values: {
      [TASK_COL.kind]: taskKindLabels()[category],
      [TASK_COL.status]: badge.label,
      [TASK_COL.assignee]: [empName],
      [TASK_COL.schedule]: safeScheduleDateValue(dateSource, zone),
      [TASK_COL.rule]: formatScheduleRule(job),
      [TASK_COL.priority]: priorityLabel,
      [TASK_COL.tags]: tags,
      [TASK_COL.ref]: ref,
    },
    blocks: buildRecordBlocks(job.action.prompt, job.plan?.notes),
  };
}

export function missionToTaskRecordData(
  mission: Mission,
  employees: TaskEmployee[],
  hostTimezone: string,
): {
  ref: string;
  title: string;
  icon: string;
  assignees: string[];
  tags: string[];
  values: Page['values'];
  blocks: JsonBlock[];
} {
  const badge = missionStatusBadge(mission);
  const assignees = mission.employeeIds.map(
    (id) => employees.find((e) => e.id === id)?.title || mt('Unassigned', '未分配员工'),
  );
  const tags = userVisibleTags(mission.plan?.tags);
  const priorityLabel = PRIORITY_LABELS[mission.plan?.priority || 'normal'] || mt('Normal', '普通');
  const ref = `mission:${mission.id}`;

  return {
    ref,
    title: mission.name,
    icon: TASK_KIND_ICONS.mission,
    assignees,
    tags,
    values: {
      [TASK_COL.kind]: taskKindLabels().mission,
      [TASK_COL.status]: badge.label,
      [TASK_COL.assignee]: assignees,
      [TASK_COL.schedule]: safeScheduleDateValue(mission.nextReminderAt, hostTimezone),
      [TASK_COL.rule]: formatMissionRule(mission),
      [TASK_COL.priority]: priorityLabel,
      [TASK_COL.tags]: tags,
      [TASK_COL.ref]: ref,
    },
    blocks: buildRecordBlocks(mission.prompt, mission.plan?.notes),
  };
}

export type PageDatabaseEntry = {
  databaseId: string;
  title: string;
  icon: string;
  isFullPageDatabase: boolean;
  viewCount: number;
  blockCountOnPage: number;
};

function collectDatabaseBlocks(blocks: JsonBlock[], out: JsonBlock[] = []): JsonBlock[] {
  for (const block of blocks ?? []) {
    if (block.type === 'databaseView' && typeof block.props?.databaseId === 'string' && block.props.databaseId) {
      out.push(block);
    }
    if (Array.isArray(block.children) && block.children.length) {
      collectDatabaseBlocks(block.children, out);
    }
  }
  return out;
}

export function findPageTaskDatabases(
  workspace: Workspace | null | undefined,
  hostPageId: string,
): PageDatabaseEntry[] {
  if (!workspace || !hostPageId) return [];
  const host = workspace.pages.find((p) => p.id === hostPageId && !p.trashedAt);
  if (!host) return [];

  if (host.database) {
    return [
      {
        databaseId: host.id,
        title: host.title || mt('Current database page', '当前数据库页面'),
        icon: host.icon || 'icon:ClipboardList:blue',
        isFullPageDatabase: true,
        viewCount: host.database.views?.length ?? 6,
        blockCountOnPage: 1,
      },
    ];
  }

  const dbBlocks = collectDatabaseBlocks(host.blocks);
  const grouped = new Map<string, PageDatabaseEntry>();
  for (const b of dbBlocks) {
    const dbId = String(b.props!.databaseId);
    const dbPage = workspace.pages.find((p) => p.id === dbId && !p.trashedAt && p.database);
    if (!dbPage) continue;
    const prev = grouped.get(dbId);
    if (prev) {
      prev.blockCountOnPage += 1;
    } else {
      grouped.set(dbId, {
        databaseId: dbPage.id,
        title: dbPage.title || String(b.props?.title || mt('Inline task database', '内联任务数据库')),
        icon: dbPage.icon || 'icon:ClipboardList:blue',
        isFullPageDatabase: false,
        viewCount: dbPage.database!.views?.length ?? 6,
        blockCountOnPage: 1,
      });
    }
  }
  return [...grouped.values()];
}

export function findExistingHostForTask(
  workspace: Workspace | null | undefined,
  taskRef: string,
): { hostPageId: string; databaseId: string; recordId: string } | null {
  if (!workspace || !taskRef) return null;
  const row = workspace.pages.find(
    (p) => !p.trashedAt && p.parentId && extractPageTaskRefs(p).some((r) => r.ref === taskRef),
  );
  if (!row || !row.parentId) return null;
  const dbPage = workspace.pages.find((p) => p.id === row.parentId && !p.trashedAt && p.database);
  if (!dbPage) return null;

  // If dbPage is an inline database whose parentId is a document page, return that document page
  if (dbPage.parentId) {
    const parentDoc = workspace.pages.find((p) => p.id === dbPage.parentId && !p.trashedAt && !p.database);
    if (parentDoc) {
      return { hostPageId: parentDoc.id, databaseId: dbPage.id, recordId: row.id };
    }
  }
  return { hostPageId: dbPage.id, databaseId: dbPage.id, recordId: row.id };
}

export function buildInlineDatabaseViewBlocks(
  databaseId: string,
  databaseTitle: string,
  _preset?: TaskPagePreset,
): JsonBlock[] {
  const primaryBlock: JsonBlock = {
    id: crypto.randomUUID(),
    type: 'databaseView',
    props: {
      databaseId,
      linked: false,
      title: databaseTitle,
      viewState: '',
    },
  };
  return [primaryBlock];
}

function isOnlyBlankParagraphs(blocks: JsonBlock[]): boolean {
  return (
    blocks.length === 0 ||
    blocks.every(
      (b) =>
        b.type === 'paragraph' &&
        (!b.content || (Array.isArray(b.content) && b.content.length === 0)),
    )
  );
}

export function upsertTaskRecordInWorkspace(
  state: Workspace,
  destination:
    | {
        mode: 'new-page';
        newPageTitle: string;
        preset: TaskPagePreset;
        parentId?: string | null;
      }
    | {
        mode: 'existing-page';
        hostPageId: string;
        targetDatabaseId: string | '__new_inline_db__';
        newDbTitle?: string;
        preset?: TaskPagePreset;
      },
  record: {
    ref: string;
    title: string;
    icon: string;
    assignees: string[];
    tags: string[];
    values: Page['values'];
    blocks: JsonBlock[];
    updateBlocksOnExisting?: boolean;
  },
): { workspace: Workspace; hostPageId: string; databaseId: string; recordId: string } {
  let pages = [...state.pages];
  let hostPageId = '';
  let databaseId = '';

  const presetPrimaryView: Record<TaskPagePreset, ViewType> = {
    multi: 'table',
    calendar: 'calendar',
    board: 'board',
    table: 'table',
  };

  if (destination.mode === 'new-page') {
    const hostTitle = destination.newPageTitle.trim() || mt(`${record.title || 'Agent'} · Task Plan`, `${record.title || 'Agent'} · 任务规划`);
    const hostPage = makePage({
      parentId: destination.parentId ?? null,
      title: hostTitle,
      icon: 'icon:CalendarDays:blue',
      fullWidth: true,
      blocks: [],
    });
    hostPageId = hostPage.id;

    const dbTitle = mt('Agent Task Plan', 'Agent 任务规划');
    const dbPage = makePage({
      parentId: hostPage.id,
      title: dbTitle,
      icon: 'icon:ClipboardList:blue',
      fullWidth: true,
      database: createAgentTaskDatabase(
        presetPrimaryView[destination.preset],
        record.assignees,
        record.tags,
      ),
    });
    databaseId = dbPage.id;

    hostPage.blocks = [
      {
        id: crypto.randomUUID(),
        type: 'callout',
        props: { emoji: 'icon:Zap:orange' },
        content: [
          {
            type: 'text',
            text: mt(
              'This page manages and visualizes Agent scheduled, recurring, event-driven and supervised tasks through one unified multi-tab database view-set. Open any record to view the full prompt or adjust its schedule rule.',
              '本页面通过统一数据库视图集（总表 / 状态看板 / 排期日历 / 时间线 / 日程 / 统计标签）管理并可视化 Agent 的定时、重复、事件驱动与督办任务。点击任意记录可查看完整指令或调整调度规则。',
            ),
            styles: {},
          },
        ],
      },
      ...buildInlineDatabaseViewBlocks(dbPage.id, dbPage.title, destination.preset),
      { id: crypto.randomUUID(), type: 'paragraph', content: [] },
    ];

    pages.push(hostPage, dbPage);
  } else {
    const hostIdx = pages.findIndex((p) => p.id === destination.hostPageId && !p.trashedAt);
    if (hostIdx < 0) {
      throw new Error(mt('The selected target page does not exist or is in the trash', '所选目标页面不存在或已移入回收站'));
    }
    const hostPage = { ...pages[hostIdx] };
    hostPageId = hostPage.id;

    if (hostPage.database && destination.targetDatabaseId === hostPage.id) {
      hostPage.database = ensureAgentTaskColumns(hostPage.database, record.assignees, record.tags);
      hostPage.updatedAt = Date.now();
      pages[hostIdx] = hostPage;
      databaseId = hostPage.id;
    } else if (
      destination.targetDatabaseId &&
      destination.targetDatabaseId !== '__new_inline_db__'
    ) {
      const dbIdx = pages.findIndex(
        (p) => p.id === destination.targetDatabaseId && !p.trashedAt && p.database,
      );
      if (dbIdx < 0) throw new Error(mt('The selected target database view does not exist', '所选目标数据库视图不存在'));
      const dbPage = {
        ...pages[dbIdx],
        database: ensureAgentTaskColumns(pages[dbIdx].database!, record.assignees, record.tags),
        updatedAt: Date.now(),
      };
      pages[dbIdx] = dbPage;
      databaseId = dbPage.id;
    } else {
      const preset = destination.preset ?? 'multi';
      const existingDbs = findPageTaskDatabases(state, hostPage.id);
      if (existingDbs.length > 0) {
        const existingDbId = existingDbs[0].databaseId;
        const dbIdx = pages.findIndex((p) => p.id === existingDbId && !p.trashedAt && p.database);
        if (dbIdx >= 0) {
          pages[dbIdx] = {
            ...pages[dbIdx],
            database: ensureAgentTaskColumns(pages[dbIdx].database!, record.assignees, record.tags),
            updatedAt: Date.now(),
          };
          databaseId = existingDbId;
        }
      }
      if (!databaseId) {
        const dbTitle = destination.newDbTitle?.trim() || mt('Agent Task Plan', 'Agent 任务规划');
        const dbPage = makePage({
          parentId: hostPage.id,
          title: dbTitle,
          icon: 'icon:ClipboardList:blue',
          fullWidth: true,
          database: createAgentTaskDatabase(
            presetPrimaryView[preset],
            record.assignees,
            record.tags,
          ),
        });
        databaseId = dbPage.id;
        const insertedBlocks = buildInlineDatabaseViewBlocks(dbPage.id, dbPage.title, preset);
        const baseBlocks = isOnlyBlankParagraphs(hostPage.blocks) ? [] : [...hostPage.blocks];
        hostPage.blocks = [
          ...baseBlocks,
          ...insertedBlocks,
          { id: crypto.randomUUID(), type: 'paragraph', content: [] },
        ];
        hostPage.fullWidth = true;
        hostPage.updatedAt = Date.now();
        pages[hostIdx] = hostPage;
        pages.push(dbPage);
      }
    }
  }

  // Upsert row inside databaseId (and if moving from another DB, update in place or move)
  const existingRowIdx = pages.findIndex(
    (p) => !p.trashedAt && extractPageTaskRefs(p).some((r) => r.ref === record.ref),
  );
  let recordId = '';
  if (existingRowIdx >= 0) {
    const prev = pages[existingRowIdx];
    recordId = prev.id;
    pages[existingRowIdx] = {
      ...prev,
      parentId: databaseId,
      title: record.title,
      icon: record.icon,
      values: {
        ...prev.values,
        ...record.values,
      },
      ...(record.updateBlocksOnExisting ? { blocks: record.blocks } : {}),
      updatedAt: Date.now(),
    };
  } else {
    const rowPage = makePage({
      parentId: databaseId,
      title: record.title,
      icon: record.icon,
      values: record.values,
      blocks: record.blocks,
    });
    recordId = rowPage.id;
    pages.push(rowPage);
  }

  return {
    workspace: {
      ...state,
      pages,
    },
    hostPageId,
    databaseId,
    recordId,
  };
}

export function importExistingTasksToNewPageInWorkspace(
  state: Workspace,
  opts: {
    jobs: ScheduledJob[];
    missions: Mission[];
    employees: TaskEmployee[];
    hostTimezone: string;
    pageTitle?: string;
    preset?: TaskPagePreset;
  },
): { workspace: Workspace; hostPageId: string; databaseId: string; importedCount: number } {
  const { jobs, missions, employees, hostTimezone, preset = 'multi' } = opts;
  const records = [
    ...missions.map((m) => missionToTaskRecordData(m, employees, hostTimezone)),
    ...jobs.map((j) => jobToTaskRecordData(j, employees, hostTimezone)),
  ];

  const allAssignees = records.flatMap((r) => r.assignees);
  const allTags = records.flatMap((r) => r.tags);
  const hostTitle = opts.pageTitle?.trim() || mt('Agent Scheduled & Supervised Task Center', 'Agent 定时与督办任务中心');

  const hostPage = makePage({
    parentId: null,
    title: hostTitle,
    icon: 'icon:CalendarDays:blue',
    fullWidth: true,
    blocks: [],
  });

  const dbPage = makePage({
    parentId: hostPage.id,
    title: mt('Agent Task Master Database', 'Agent 任务主数据库'),
    icon: 'icon:ClipboardList:blue',
    fullWidth: true,
    database: createAgentTaskDatabase('table', allAssignees, allTags),
  });

  hostPage.blocks = [
    {
      id: crypto.randomUUID(),
      type: 'callout',
      props: { emoji: '📥' },
      content: [
        {
          type: 'text',
          text: mt(
            `Saved ${records.length} existing scheduled, recurring, event-driven and supervised tasks into one unified database view-set (Table, Board, Calendar, Timeline, Plan & Chart tabs), synced live with the system scheduler.`,
            `已汇总保存 ${records.length} 项现有定时、重复、事件驱动与督办任务到本页统一数据库视图集（内置总表、状态看板、排期日历、时间线、日程与统计标签），与系统调度引擎实时同步。`,
          ),
          styles: {},
        },
      ],
    },
    ...buildInlineDatabaseViewBlocks(dbPage.id, dbPage.title, preset),
    { id: crypto.randomUUID(), type: 'paragraph', content: [] },
  ];

  const existingByRef = new Map<string, number>();
  const nextPages = [...state.pages];
  nextPages.forEach((p, idx) => {
    if (p.trashedAt) return;
    for (const r of extractPageTaskRefs(p)) existingByRef.set(r.ref, idx);
  });

  const addedRowPages: Page[] = [];
  for (const rec of records) {
    const prevIdx = existingByRef.get(rec.ref);
    if (prevIdx !== undefined) {
      const prev = nextPages[prevIdx];
      nextPages[prevIdx] = {
        ...prev,
        parentId: dbPage.id,
        title: rec.title,
        icon: rec.icon,
        values: {
          ...prev.values,
          ...rec.values,
        },
        blocks: rec.blocks,
        updatedAt: Date.now(),
      };
    } else {
      addedRowPages.push(
        makePage({
          parentId: dbPage.id,
          title: rec.title,
          icon: rec.icon,
          values: rec.values,
          blocks: rec.blocks,
        }),
      );
    }
  }

  return {
    workspace: {
      ...state,
      pages: [...nextPages, hostPage, dbPage, ...addedRowPages],
      activePageId: hostPage.id,
      recent: [hostPage.id, ...state.recent.filter((id) => id !== hostPage.id)].slice(0, 20),
    },
    hostPageId: hostPage.id,
    databaseId: dbPage.id,
    importedCount: records.length,
  };
}

export function insertAdditionalTaskDatabaseOnPage(
  state: Workspace,
  hostPageId: string,
  preset: TaskPagePreset = 'multi',
  customTitle?: string,
): { workspace: Workspace; databaseId: string } {
  const idx = state.pages.findIndex((p) => p.id === hostPageId && !p.trashedAt && !p.database);
  if (idx < 0) return { workspace: state, databaseId: '' };
  const existing = findPageTaskDatabases(state, hostPageId);
  if (existing.length > 0) {
    return { workspace: state, databaseId: existing[0].databaseId };
  }
  const host = state.pages[idx];
  const dbTitle = customTitle?.trim() || mt('Agent Task Plan', 'Agent 任务规划');

  const primaryType: ViewType =
    preset === 'calendar' ? 'calendar' : preset === 'board' ? 'board' : 'table';
  const dbPage = makePage({
    parentId: host.id,
    title: dbTitle,
    icon: 'icon:ClipboardList:blue',
    fullWidth: true,
    database: createAgentTaskDatabase(primaryType),
  });

  const newBlocks = buildInlineDatabaseViewBlocks(dbPage.id, dbPage.title, preset);
  const baseBlocks = isOnlyBlankParagraphs(host.blocks) ? [] : [...host.blocks];
  const updatedHost: Page = {
    ...host,
    fullWidth: true,
    blocks: [
      ...baseBlocks,
      ...newBlocks,
      { id: crypto.randomUUID(), type: 'paragraph', content: [] },
    ],
    updatedAt: Date.now(),
  };

  const pages = [...state.pages];
  pages[idx] = updatedHost;
  pages.push(dbPage);
  return {
    workspace: { ...state, pages },
    databaseId: dbPage.id,
  };
}

export function syncWorkspaceTaskRecords(
  state: Workspace,
  data: {
    jobs: ScheduledJob[];
    missions: Mission[];
    employees: TaskEmployee[];
    hostTimezone: string;
    jobsLoaded?: boolean;
    missionsLoaded?: boolean;
  },
): Workspace {
  const hasAnyTaskRow = state.pages.some(
    (p) => !p.trashedAt && extractPageTaskRefs(p).length > 0,
  );
  if (!hasAnyTaskRow) return state;

  const jobMap = new Map(data.jobs.map((j) => [j.id, j]));
  const missionMap = new Map(data.missions.map((m) => [m.id, m]));
  const jobsLoaded = data.jobsLoaded !== false;
  const missionsLoaded = data.missionsLoaded !== false;
  let anyChanged = false;
  const dbAdditions = new Map<string, { assignees: string[]; tags: string[] }>();

  const pageLookup = new Map(state.pages.map((p) => [p.id, p]));
  const isRowChainActive = (row: Page): boolean => {
    const seen = new Set<string>();
    let cur: Page | undefined = row;
    while (cur) {
      if (cur.trashedAt) return false;
      if (!cur.parentId) return true;
      if (seen.has(cur.id)) return false;
      seen.add(cur.id);
      cur = pageLookup.get(cur.parentId);
      if (!cur) return false;
    }
    return true;
  };

  const now = Date.now();
  const nextPages = state.pages.map((page) => {
    if (!page.parentId || !isRowChainActive(page)) return page;
    const parsed = getPrimaryPageTaskRef(page);
    if (!parsed) return page;

    let projected: ReturnType<typeof jobToTaskRecordData> | null = null;
    if (parsed.kind === 'schedule') {
      const job = jobMap.get(parsed.id);
      if (!job) {
        if (!jobsLoaded) return page;
        anyChanged = true;
        return { ...page, trashedAt: now, updatedAt: now };
      }
      projected = jobToTaskRecordData(job, data.employees, data.hostTimezone);
    } else {
      const mission = missionMap.get(parsed.id);
      if (!mission) {
        if (!missionsLoaded) return page;
        anyChanged = true;
        return { ...page, trashedAt: now, updatedAt: now };
      }
      projected = missionToTaskRecordData(mission, data.employees, data.hostTimezone);
    }

    const nextValues = {
      ...page.values,
      ...projected.values,
    };

    const sameTitle = page.title === projected.title;
    const sameIcon = page.icon === projected.icon;
    const sameValues = JSON.stringify(page.values) === JSON.stringify(nextValues);
    if (sameTitle && sameIcon && sameValues) return page;

    anyChanged = true;
    const prevDb = dbAdditions.get(page.parentId) ?? { assignees: [], tags: [] };
    prevDb.assignees.push(...projected.assignees);
    prevDb.tags.push(...projected.tags);
    dbAdditions.set(page.parentId, prevDb);

    return {
      ...page,
      title: projected.title,
      icon: projected.icon,
      values: nextValues,
    };
  });

  if (!anyChanged) return state;

  const finalPages = nextPages.map((p) => {
    const extra = dbAdditions.get(p.id);
    if (!extra || !p.database) return p;
    const updatedDb = ensureAgentTaskColumns(p.database, extra.assignees, extra.tags);
    return updatedDb === p.database ? p : { ...p, database: updatedDb };
  });

  return {
    ...state,
    pages: finalPages,
  };
}

const PRIORITY_REVERSE: Record<string, 'low' | 'normal' | 'high' | 'urgent'> = {
  低: 'low',
  Low: 'low',
  普通: 'normal',
  Normal: 'normal',
  高: 'high',
  High: 'high',
  紧急: 'urgent',
  Urgent: 'urgent',
};

function dateValueToOnceIso(
  nextVal: unknown,
  existingIso: string,
  zone: string,
): string | null {
  const parts = dateParts(nextVal);
  if (!parts?.start) return null;
  try {
    const startText = parts.start;
    if (startText.includes('T')) {
      if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(startText)) {
        return Temporal.Instant.from(startText).toString();
      }
      return Temporal.PlainDateTime.from(startText)
        .toZonedDateTime(parts.timeZone || zone)
        .toInstant()
        .toString();
    }
    const prevTime = Temporal.Instant.from(existingIso)
      .toZonedDateTimeISO(zone)
      .toPlainTime();
    return Temporal.PlainDate.from(startText)
      .toPlainDateTime(prevTime)
      .toZonedDateTime(zone)
      .toInstant()
      .toString();
  } catch {
    return null;
  }
}

function dateValueToZonedDateTime(
  nextVal: unknown,
  fallbackTime: string,
  zone: string,
): Temporal.ZonedDateTime | null {
  const parts = dateParts(nextVal);
  if (!parts?.start) return null;
  try {
    const startText = parts.start;
    if (startText.includes('T')) {
      if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(startText)) {
        return Temporal.Instant.from(startText).toZonedDateTimeISO(zone);
      }
      return Temporal.PlainDateTime.from(startText)
        .toZonedDateTime(parts.timeZone || zone)
        .withTimeZone(zone);
    }
    const plainTime = Temporal.PlainTime.from(fallbackTime || '09:00');
    return Temporal.PlainDate.from(startText)
      .toPlainDateTime(plainTime)
      .toZonedDateTime(zone);
  } catch {
    return null;
  }
}

export function buildUpdatedScheduleRule(
  job: ScheduledJob,
  nextVal: unknown,
  fallbackZone: string,
): ScheduledJob['rule'] | null {
  const zone = fallbackZone || 'Asia/Shanghai';
  if (job.rule.kind === 'once') {
    const nextIso = dateValueToOnceIso(nextVal, job.rule.at, zone);
    if (!nextIso) {
      throw new Error(mt('Choose a valid date and time to reschedule this task.', '请选择有效的日期和时间以调整任务排期。'));
    }
    if (nextIso === job.rule.at) return null;
    return { kind: 'once', at: nextIso };
  }
  if (job.rule.kind === 'interval') {
    const nextIso = dateValueToOnceIso(nextVal, job.nextAt || job.rule.anchor, zone);
    if (!nextIso) {
      throw new Error(mt('Choose a valid date and time to reschedule this recurring task.', '请选择有效的日期和时间以调整重复任务排期。'));
    }
    if (nextIso === job.rule.anchor) return null;
    return { kind: 'interval', everySeconds: job.rule.everySeconds, anchor: nextIso };
  }
  if (job.rule.kind === 'weekly') {
    const ruleZone = job.rule.timezone || zone;
    const zdt = dateValueToZonedDateTime(nextVal, job.rule.time, ruleZone);
    if (!zdt) {
      throw new Error(mt('Choose a valid date and time to reschedule this weekly task.', '请选择有效的日期和时间以调整每周重复任务。'));
    }
    const nextTime = `${String(zdt.hour).padStart(2, '0')}:${String(zdt.minute).padStart(2, '0')}`;
    const prevZdt = job.nextAt
      ? (() => {
          try {
            return Temporal.Instant.from(job.nextAt).toZonedDateTimeISO(ruleZone);
          } catch {
            return null;
          }
        })()
      : null;
    const dateChanged = !prevZdt || prevZdt.toPlainDate().toString() !== zdt.toPlainDate().toString();
    let nextDays = job.rule.days;
    if (dateChanged) {
      const targetDay = zdt.dayOfWeek;
      if (job.rule.days.length <= 1) {
        nextDays = [targetDay];
      } else if (prevZdt && job.rule.days.includes(prevZdt.dayOfWeek)) {
        nextDays = [...new Set(job.rule.days.map((d) => (d === prevZdt.dayOfWeek ? targetDay : d)))].sort(
          (a, b) => a - b,
        );
      } else {
        nextDays = [...new Set([...job.rule.days, targetDay])].sort((a, b) => a - b);
      }
    }
    if (nextTime === job.rule.time && JSON.stringify(nextDays) === JSON.stringify(job.rule.days)) {
      return null;
    }
    return { kind: 'weekly', time: nextTime, days: nextDays, timezone: job.rule.timezone };
  }
  if (job.rule.kind === 'monthly') {
    const ruleZone = job.rule.timezone || zone;
    const zdt = dateValueToZonedDateTime(nextVal, job.rule.time, ruleZone);
    if (!zdt) {
      throw new Error(mt('Choose a valid date and time to reschedule this monthly task.', '请选择有效的日期和时间以调整每月重复任务。'));
    }
    const nextTime = `${String(zdt.hour).padStart(2, '0')}:${String(zdt.minute).padStart(2, '0')}`;
    const nextDay = zdt.day;
    if (nextTime === job.rule.time && nextDay === job.rule.day) return null;
    return { kind: 'monthly', time: nextTime, day: nextDay, timezone: job.rule.timezone };
  }
  throw new Error(
    mt(
      'Event-driven schedules trigger on events and cannot be rescheduled by date.',
      '事件驱动任务由事件触发，不能通过日期拖拽改期。',
    ),
  );
}

export type SyncTaskRowCallbacks = {
  onRollback?: (prevPage: Page) => void;
  onError?: (message: string) => void;
};

const isRevisionConflictError = (error: unknown): boolean => {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /\bchanged\b|\bCONFLICT\b|revision/i.test(msg);
};

export function syncPatchedTaskRowToCore(
  prevPage: Page,
  changes: Partial<Page>,
  callbacks?: SyncTaskRowCallbacks,
): Promise<boolean> {
  const hostCall = window.native?.hostCall;
  if (!hostCall) return Promise.resolve(true);
  const ref = getPageTaskRef(prevPage);
  if (!ref) return Promise.resolve(true);

  const nextTitle =
    changes.title !== undefined && changes.title.trim() && changes.title !== prevPage.title
      ? changes.title.trim()
      : undefined;
  const nextVals = changes.values;
  const statusChanged =
    nextVals !== undefined &&
    nextVals[TASK_COL.status] !== undefined &&
    nextVals[TASK_COL.status] !== prevPage.values?.[TASK_COL.status];
  const priorityChanged =
    nextVals !== undefined &&
    typeof nextVals[TASK_COL.priority] === 'string' &&
    nextVals[TASK_COL.priority] !== prevPage.values?.[TASK_COL.priority];
  const tagsChanged =
    nextVals !== undefined &&
    Array.isArray(nextVals[TASK_COL.tags]) &&
    JSON.stringify(nextVals[TASK_COL.tags]) !== JSON.stringify(prevPage.values?.[TASK_COL.tags]);
  const scheduleChanged =
    nextVals !== undefined &&
    nextVals[TASK_COL.schedule] !== undefined &&
    JSON.stringify(nextVals[TASK_COL.schedule]) !==
      JSON.stringify(prevPage.values?.[TASK_COL.schedule]);

  if (!nextTitle && !statusChanged && !priorityChanged && !tagsChanged && !scheduleChanged) {
    return Promise.resolve(true);
  }

  const runWithConflictRetry = async (fn: () => Promise<void>): Promise<boolean> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await fn();
        return true;
      } catch (error) {
        if (attempt === 0 && isRevisionConflictError(error)) continue;
        callbacks?.onRollback?.(prevPage);
        const detail = error instanceof Error ? error.message : String(error);
        callbacks?.onError?.(
          mt(`Failed to update task in Core: ${detail}`, `未能同步修改到 Core 调度器：${detail}`),
        );
        return false;
      }
    }
    return false;
  };

  if (ref.kind === 'schedule') {
    return runWithConflictRetry(async () => {
      let job = (await hostCall('schedule.get', { id: ref.id })) as ScheduledJob;
      if (!job) {
        throw new Error(mt('The linked schedule no longer exists in Core.', '关联的调度任务在 Core 中已不存在。'));
      }
      if (statusChanged) {
        const st = nextVals![TASK_COL.status];
        if (isPausedTaskStatus(st) && job.enabled) {
          job = (await hostCall('schedule.pause', {
            id: job.id,
            expectedRevision: job.revision ?? 1,
          })) as ScheduledJob;
        } else if (isScheduledTaskStatus(st) && !job.enabled) {
          job = (await hostCall('schedule.resume', {
            id: job.id,
            expectedRevision: job.revision ?? 1,
          })) as ScheduledJob;
        }
      }
      const patch: Record<string, unknown> = {};
      if (nextTitle) patch.name = nextTitle;
      if (priorityChanged || tagsChanged) {
        const prevPlan: Partial<NonNullable<ScheduledJob['plan']>> = job.plan ?? {};
        const boundTags = (prevPlan.tags ?? []).filter((t: string) => /^p:/i.test(t));
        const userTags = tagsChanged
          ? (nextVals![TASK_COL.tags] as string[]).filter((t) => t && !/^p:/i.test(t))
          : userVisibleTags(prevPlan.tags);
        patch.plan = {
          ...prevPlan,
          priority: priorityChanged
            ? PRIORITY_REVERSE[String(nextVals![TASK_COL.priority])] || prevPlan.priority || 'normal'
            : prevPlan.priority,
          tags: [...new Set([...userTags, ...boundTags])],
        };
      }
      if (scheduleChanged) {
        const nextRule = buildUpdatedScheduleRule(
          job,
          nextVals![TASK_COL.schedule],
          localTimeZone() || 'Asia/Shanghai',
        );
        if (nextRule) {
          patch.rule = nextRule;
        }
      }
      if (Object.keys(patch).length > 0) {
        await hostCall('schedule.update', {
          id: job.id,
          patch,
          expectedRevision: job.revision ?? 1,
        });
      }
    });
  }

  return runWithConflictRetry(async () => {
    let mission = (await hostCall('mission.get', { id: ref.id })) as Mission;
    if (!mission) {
      throw new Error(mt('The linked Mission no longer exists in Core.', '关联的持续督办任务在 Core 中已不存在。'));
    }
    if (scheduleChanged) {
      throw new Error(
        mt(
          'Persistent Missions follow their supervision reminder interval; edit the Mission settings to change it.',
          '持续督办任务按督办间隔提醒，请在督办配置中修改提醒间隔。',
        ),
      );
    }
    if (statusChanged) {
      const st = nextVals![TASK_COL.status];
      if (isCompletedTaskStatus(st) && mission.status !== 'succeeded') {
        mission = (await hostCall('mission.complete', {
          id: mission.id,
          result: mt('Marked complete from the Mission database view', '已在 Mission 数据库视图标记完成'),
          expectedRevision: mission.revision,
        })) as Mission;
      } else if (isPausedTaskStatus(st) && (mission.status === 'open' || mission.status === 'failed')) {
        mission = (await hostCall('mission.pause', {
          id: mission.id,
          expectedRevision: mission.revision,
        })) as Mission;
      } else if (isSupervisedTaskStatus(st) && mission.status === 'paused') {
        mission = (await hostCall('mission.resume', {
          id: mission.id,
          expectedRevision: mission.revision,
        })) as Mission;
      } else if (isSupervisedTaskStatus(st) && (mission.status === 'succeeded' || mission.status === 'cancelled')) {
        mission = (await hostCall('mission.reopen', {
          id: mission.id,
          expectedRevision: mission.revision,
        })) as Mission;
      }
    }
    const patch: Record<string, unknown> = {};
    if (nextTitle) patch.name = nextTitle;
    if (priorityChanged || tagsChanged) {
      const prevPlan: Partial<NonNullable<Mission['plan']>> = mission.plan ?? {};
      const boundTags = (prevPlan.tags ?? []).filter((t: string) => /^p:/i.test(t));
      const userTags = tagsChanged
        ? (nextVals![TASK_COL.tags] as string[]).filter((t) => t && !/^p:/i.test(t))
        : userVisibleTags(prevPlan.tags);
      patch.plan = {
        ...prevPlan,
        priority: priorityChanged
          ? PRIORITY_REVERSE[String(nextVals![TASK_COL.priority])] || prevPlan.priority || 'normal'
          : prevPlan.priority,
        tags: [...new Set([...userTags, ...boundTags])],
      };
    }
    if (Object.keys(patch).length > 0) {
      await hostCall('mission.update', {
        id: mission.id,
        patch,
        expectedRevision: mission.revision,
      });
    }
  });
}
