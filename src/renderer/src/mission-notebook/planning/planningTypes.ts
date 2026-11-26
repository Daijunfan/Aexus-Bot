import type { Mission } from '../../../../shared/missions';
import type { ScheduledJob, ScheduleEvent } from '../../../../shared/scheduler';
import { missionLocale, mt } from '../i18nCatalog';

export type TaskEmployee = {
  id: string;
  title: string;
  engine: string;
  cwd?: string;
  model?: string;
  avatar?: string;
  color?: string;
  managementRole?: 'secretary' | 'governor' | 'manager' | 'employee';
  deleting?: boolean;
};

export const PAGE_TAG_PREFIX = 'p:';
export const LEGACY_PAGE_TAG_PREFIX = 'page:';
export const PAGE_SOURCE_PREFIX = 'notebook:';

export function pageBindingTag(pageId: string): string {
  // SCHEDULE_SPEC_SCHEMA limits each tag to 40 chars; 'p:' + 36-char UUID = 38 chars.
  return `${PAGE_TAG_PREFIX}${pageId.slice(0, 38)}`;
}

export function extractBoundPageId(
  item: { source?: unknown; plan?: { tags?: string[] } },
): string | null {
  for (const tag of item.plan?.tags ?? []) {
    if (tag.startsWith(PAGE_TAG_PREFIX) && tag.length > PAGE_TAG_PREFIX.length) {
      return tag.slice(PAGE_TAG_PREFIX.length);
    }
    if (tag.startsWith(LEGACY_PAGE_TAG_PREFIX) && tag.length > LEGACY_PAGE_TAG_PREFIX.length) {
      return tag.slice(LEGACY_PAGE_TAG_PREFIX.length);
    }
  }
  if (
    typeof item.source === 'string' &&
    item.source.startsWith(PAGE_SOURCE_PREFIX) &&
    item.source.length > PAGE_SOURCE_PREFIX.length
  ) {
    return item.source.slice(PAGE_SOURCE_PREFIX.length);
  }
  return null;
}

export function isBoundToPage(
  item: { source?: unknown; plan?: { tags?: string[] } },
  pageId: string,
): boolean {
  const shortTag = pageBindingTag(pageId);
  const fullLegacyTag = `${LEGACY_PAGE_TAG_PREFIX}${pageId}`;
  if ((item.plan?.tags ?? []).some((t) => t === shortTag || t === fullLegacyTag)) return true;
  if (typeof item.source === 'string' && item.source === `${PAGE_SOURCE_PREFIX}${pageId}`) return true;
  return extractBoundPageId(item) === pageId;
}

export function userVisibleTags(tags?: string[]): string[] {
  return (tags ?? []).filter(
    (tag) => !tag.startsWith(PAGE_TAG_PREFIX) && !tag.startsWith(LEGACY_PAGE_TAG_PREFIX),
  );
}

export function mergeTagsWithPageBinding(rawTags: string, pageId?: string | null): string[] {
  const parsed = rawTags
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter((t) => Boolean(t) && !t.startsWith(PAGE_TAG_PREFIX) && !t.startsWith(LEGACY_PAGE_TAG_PREFIX));
  const out = [...new Set(parsed)];
  if (pageId) {
    out.unshift(pageBindingTag(pageId));
  }
  return out.slice(0, 20);
}

const WEEKDAY_NAMES_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_NAMES_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function weekdayName(day: number): string {
  return mt(WEEKDAY_NAMES_EN[day - 1] || String(day), WEEKDAY_NAMES_ZH[day - 1] || String(day));
}

function intervalLabel(value: number, unitEn: string, unitZh: string): string {
  return mt(`every ${value} ${unitEn}${value === 1 ? '' : 's'}`, `每 ${value} ${unitZh}`);
}

function everyLabel(value: number, unitEn: string, unitZh: string): string {
  return mt(`Every ${value} ${unitEn}${value === 1 ? '' : 's'}`, `每隔 ${value} ${unitZh}`);
}

export function scheduleRuleCategory(job: ScheduledJob): 'once' | 'repeat' | 'event' {
  if (job.rule.kind === 'once') return 'once';
  if (job.rule.kind === 'event') return 'event';
  return 'repeat';
}

export function formatScheduleRule(job: ScheduledJob): string {
  const r = job.rule;
  if (r.kind === 'once') {
    return mt(`One-time · ${formatShortDate(r.at)}`, `单次定时 · ${formatShortDate(r.at)}`);
  }
  if (r.kind === 'interval') {
    const n = r.everySeconds;
    if (n % 86400 === 0) return everyLabel(n / 86400, 'day', '天');
    if (n % 3600 === 0) return everyLabel(n / 3600, 'hour', '小时');
    if (n % 60 === 0) return everyLabel(n / 60, 'minute', '分钟');
    return everyLabel(n, 'second', '秒');
  }
  if (r.kind === 'monthly') {
    const day = r.day === 'last' ? mt('the last day', '最后一天') : mt(`day ${r.day}`, `${r.day} 日`);
    return mt(`Monthly on ${day} at ${r.time}`, `每月 ${day} ${r.time}`);
  }
  if (r.kind === 'weekly') {
    if (r.days.length === 7) return mt(`Every day at ${r.time}`, `每天 ${r.time}`);
    const days = r.days.map(weekdayName).join(mt(', ', '、'));
    return mt(`Every ${days} at ${r.time}`, `每${days} ${r.time}`);
  }
  const eventLabels: Record<ScheduleEvent['type'], string> = {
    signal: mt('API signal', '信号触发 (API Signal)'),
    'channel.posted': mt('New channel post', '频道新帖触发'),
    'news.arrived': mt('Real-time news event', '实时新闻事件触发'),
    'message.received': mt('New message received', '收到新消息触发'),
    'session.completed': mt('Employee session completed', '员工会话完成触发'),
    'monitor.output': mt('Script monitor output', '脚本监控输出触发'),
    'monitor.exited': mt('Script monitor exited', '脚本监控退出触发'),
  };
  return `${eventLabels[r.event] || r.event}${r.cooldownSeconds ? mt(` · cooldown ${r.cooldownSeconds}s`, ` · 冷却 ${r.cooldownSeconds}s`) : ''}`;
}

export function formatMissionRule(mission: Mission): string {
  const sec = mission.reminderSeconds;
  const interval =
    sec % 86400 === 0
      ? intervalLabel(sec / 86400, 'day', '天')
      : sec % 3600 === 0
        ? intervalLabel(sec / 3600, 'hour', '小时')
        : sec % 60 === 0
          ? intervalLabel(sec / 60, 'minute', '分钟')
          : intervalLabel(sec, 'second', '秒');
  const mode = mission.type === 'supervised' ? mt('Secretary supervision', '秘书督办') : mt('Independent execution', '独立执行');
  return mt(`${mode} · reminded ${interval} until done`, `${mode} · ${interval}提醒直到完成`);
}

export function formatShortDate(iso?: string | null, timeZone?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(missionLocale(), {
      ...(timeZone ? { timeZone } : {}),
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function scheduleStatusBadge(job: ScheduledJob): {
  label: string;
  tone: 'scheduled' | 'paused' | 'event' | 'completed' | 'warning';
} {
  if (!job.enabled) {
    if (job.disabledReason === 'employee_removed' || job.disabledReason === 'authorization_revoked') {
      return { label: mt('Authorization expired', '授权失效'), tone: 'warning' };
    }
    return { label: mt('Paused', '已暂停'), tone: 'paused' };
  }
  if (job.rule.kind === 'event') return { label: mt('Waiting for event', '等待事件'), tone: 'event' };
  if (job.rule.kind === 'once' && !job.nextAt) return { label: mt('Completed', '已完成'), tone: 'completed' };
  if (job.maxOccurrences && (job.occurrences ?? 0) >= job.maxOccurrences) {
    return { label: mt('Occurrence limit reached', '已达次数上限'), tone: 'completed' };
  }
  return { label: mt('Scheduled', '已排期'), tone: 'scheduled' };
}

export function missionStatusBadge(mission: Mission): {
  label: string;
  tone: 'scheduled' | 'paused' | 'completed' | 'warning';
} {
  if (mission.status === 'succeeded') return { label: mt('Completed', '已完成'), tone: 'completed' };
  if (mission.status === 'cancelled') return { label: mt('Stopped', '已终止'), tone: 'paused' };
  if (mission.status === 'paused') {
    if (mission.pauseReason === 'circuit_breaker') {
      return { label: mt('Auto-paused (3× no progress)', '已熔断暂停'), tone: 'warning' };
    }
    return { label: mt('Paused', '已暂停'), tone: 'paused' };
  }
  if (mission.status === 'failed' || mission.deliveryError) {
    return { label: mt('Needs attention', '需处理'), tone: 'warning' };
  }
  if (mission.archivedAt) return { label: mt('Archived (paused)', '已归档停表'), tone: 'paused' };
  return { label: mt('Supervised', '督办中'), tone: 'scheduled' };
}

/** Getters keep priority labels in the currently selected interface language. */
export const PRIORITY_LABELS: Record<'low' | 'normal' | 'high' | 'urgent', string> = {
  get low() {
    return mt('Low', '低');
  },
  get normal() {
    return mt('Normal', '普通');
  },
  get high() {
    return mt('High', '高');
  },
  get urgent() {
    return mt('Urgent', '紧急');
  },
};

export async function grantPageAccessForEmployees(
  pageId: string,
  employeeIds: string[],
  right: 'read' | 'write' | 'create' | 'none',
): Promise<string | null> {
  if (right === 'none' || !pageId || !employeeIds.length || !window.native?.hostCall) {
    return null;
  }
  const hostCall = window.native.hostCall;

  // Ensure the page is committed to notebook resources if just created.
  let resourcesResp = await hostCall('notebook.resources');
  let resources: Array<{ id: string }> = Array.isArray(resourcesResp?.resources)
    ? resourcesResp.resources
    : [];
  if (!resources.some((r) => r.id === pageId)) {
    await new Promise((r) => setTimeout(r, 320));
    resourcesResp = await hostCall('notebook.resources');
    resources = Array.isArray(resourcesResp?.resources) ? resourcesResp.resources : [];
    if (!resources.some((r) => r.id === pageId)) {
      return mt(
        'Task saved. The new page is syncing to the local index; confirm employee access from "Access" in the top-right shortly.',
        '任务已保存；新页面正在同步到本地索引，稍后可在右上角“授权”中确认员工权限。',
      );
    }
  }

  const access = await hostCall('notebook.access');
  const allEmployees: Array<{ id: string; role: string }> = Array.isArray(access?.employees)
    ? access.employees
    : [];
  const grants: Array<{
    employeeId: string;
    resourceId: string;
    read: boolean;
    write: boolean;
    create: boolean;
  }> = Array.isArray(access?.grants) ? access.grants : [];
  const targetSet = new Set(employeeIds);

  const payload = allEmployees
    .filter((emp) => emp.role !== 'secretary')
    .map((emp) => {
      const prev = grants.find((g) => g.employeeId === emp.id && g.resourceId === pageId);
      const base = {
        read: Boolean(prev?.read),
        write: Boolean(prev?.write),
        create: Boolean(prev?.create),
      };
      if (!targetSet.has(emp.id)) {
        return { employeeId: emp.id, ...base };
      }
      return {
        employeeId: emp.id,
        read: true,
        write: base.write || right === 'write' || right === 'create',
        create: base.create || right === 'create',
      };
    });

  if (!payload.length) return null;

  await hostCall('notebook.access', {
    resourceIds: [pageId],
    employees: payload,
    expectedRevision: Number(access?.revision ?? 0),
  });
  return null;
}

export function buildPageContextPrompt(
  prompt: string,
  pageId: string,
  pageTitle: string,
): string {
  const clean = prompt.trim();
  const marker = mt(`[Mission page context · Page ID: ${pageId}]`, `[Mission 页面上下文 · Page ID: ${pageId}]`);
  if (!pageId || clean.includes(pageId)) return clean;
  const title = pageTitle || mt('Untitled', '无标题');
  return `${clean}\n\n${marker}\n${mt(
    `Work on the Mission notebook page "${title}" (pageId: ${pageId}). Use the notebook tools to read the latest content when needed, and write the execution result or key notes back to that page.`,
    `请结合 Mission 笔记本页面「${title}」(pageId: ${pageId}) 开展工作，必要时使用 notebook 工具读取最新内容并将执行结果或关键记录补充写入该页面。`,
  )}`;
}
