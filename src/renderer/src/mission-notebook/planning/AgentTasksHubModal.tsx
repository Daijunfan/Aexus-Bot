import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BellRing,
  CheckCircle2,
  Clock,
  Database as DatabaseIcon,
  FilePlus2,
  FileText,
  MessageSquare,
  Pause,
  Plus,
  Repeat,
  Search,
  Zap,
} from 'lucide-react';
import type { Mission } from '../../../../shared/missions';
import type { ScheduledJob } from '../../../../shared/scheduler';
import { openBotsConversation } from '../components/MissionBotBridge';
import { useWorkspace } from '../store';
import { Modal } from '../ui';
import {
  extractBoundPageId,
  formatMissionRule,
  formatScheduleRule,
  formatShortDate,
  missionStatusBadge,
  PRIORITY_LABELS,
  scheduleRuleCategory,
  scheduleStatusBadge,
  type TaskEmployee,
} from './planningTypes';
import {
  findExistingHostForTask,
  importExistingTasksToNewPageInWorkspace,
} from './taskDatabase';
import { extractPageTaskRefs } from '../../../../shared/mission-notebook/taskRefs';
import { interfaceLanguage, useI18n } from '../../i18n';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

type FilterKind = 'all' | 'current' | 'once' | 'repeat' | 'event' | 'mission' | 'paused';

export function AgentTasksHubModal({
  initialPageId,
  onClose,
}: {
  initialPageId?: string;
  onClose: () => void;
}) {
  useI18n();
  const { workspace, update, navigate, setModal, notify } = useWorkspace();
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [missions, setMissions] = useState<Mission[]>([]);
  const [employees, setEmployees] = useState<TaskEmployee[]>([]);
  const [hostTimezone, setHostTimezone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
  );
  const [filter, setFilter] = useState<FilterKind>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [importTitle, setImportTitle] = useState(() => mt('Agent Scheduled & Follow-up Task Center', 'Agent 定时与督办任务中心'));
  const [showImportBar, setShowImportBar] = useState(false);

  const loadAll = useCallback(async () => {
    const hostCall = window.native?.hostCall;
    if (!hostCall) {
      setLoading(false);
      return;
    }
    try {
      const [jobList, missionList, sessionRes, sysRes] = await Promise.all([
        hostCall('schedule.list').catch(() => []),
        hostCall('mission.list', { archived: 'active' }).catch(() => []),
        hostCall('session.list').catch(() => ({ sessions: [] })),
        hostCall('system.info').catch(() => ({})),
      ]);
      setJobs(Array.isArray(jobList) ? jobList : []);
      setMissions(Array.isArray(missionList) ? missionList : []);
      setEmployees(
        Array.isArray(sessionRes?.sessions)
          ? sessionRes.sessions.filter((s: TaskEmployee) => !s.deleting)
          : [],
      );
      if ((sysRes as { timezone?: string })?.timezone) {
        setHostTimezone((sysRes as { timezone: string }).timezone);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    let timer: number | undefined;
    const off = window.native?.onHostEvent?.((event) => {
      if (['schedule:changed', 'schedule:run', 'mission:changed'].includes(event.channel)) {
        if (timer !== undefined) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          timer = undefined;
          void loadAll();
        }, 240);
      }
    });
    return () => {
      off?.();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [loadAll]);

  const backedRefs = useMemo(() => {
    const set = new Set<string>();
    for (const p of workspace?.pages ?? []) {
      if (p.trashedAt) continue;
      for (const parsed of extractPageTaskRefs(p)) {
        set.add(parsed.ref);
      }
    }
    return set;
  }, [workspace?.pages]);

  const unbackedCount = useMemo(() => {
    let n = 0;
    for (const j of jobs) if (!backedRefs.has(`schedule:${j.id}`)) n++;
    for (const m of missions) if (!backedRefs.has(`mission:${m.id}`)) n++;
    return n;
  }, [jobs, missions, backedRefs]);

  const resolveLinkedPage = (ref: string, fallbackPageId: string | null) => {
    const hostLoc = findExistingHostForTask(workspace, ref);
    const id = hostLoc?.hostPageId || fallbackPageId;
    if (!id) return null;
    const found = workspace?.pages.find((p) => p.id === id && !p.trashedAt);
    return found ? { id: found.id, title: found.title || mt('Mission page', 'Mission 页面'), inDb: Boolean(hostLoc) } : null;
  };

  const empName = (id: string) => employees.find((e) => e.id === id)?.title || mt('Removed employee', '已移除员工');

  const handleManualSaveToNewPage = () => {
    if (!workspace || (!jobs.length && !missions.length)) return;
    const jobsToSave =
      unbackedCount > 0 && unbackedCount < totalCount
        ? jobs.filter((j) => !backedRefs.has(`schedule:${j.id}`))
        : jobs;
    const missionsToSave =
      unbackedCount > 0 && unbackedCount < totalCount
        ? missions.filter((m) => !backedRefs.has(`mission:${m.id}`))
        : missions;
    let newPageId = '';
    let importedCount = 0;
    update((state) => {
      const res = importExistingTasksToNewPageInWorkspace(state, {
        jobs: jobsToSave,
        missions: missionsToSave,
        employees,
        hostTimezone,
        pageTitle: importTitle.trim() || mt('Agent Scheduled & Follow-up Task Center', 'Agent 定时与督办任务中心'),
        preset: 'multi',
      });
      newPageId = res.hostPageId;
      importedCount = res.importedCount;
      return res.workspace;
    });
    if (newPageId) {
      navigate(newPageId);
      notify(`${mt('Manually created a new page and saved', '已手动新建页面并保存')} ${importedCount} ${mt(importedCount === 1 ? 'task to multi-database views' : 'tasks to multi-database views', '项任务到多数据库视图')}`);
      onClose();
    }
  };

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: Array<
      | { kind: 'job'; job: ScheduledJob; boundPageId: string | null; cat: 'once' | 'repeat' | 'event' }
      | { kind: 'mission'; mission: Mission; boundPageId: string | null }
    > = [];

    for (const mission of missions) {
      const loc = findExistingHostForTask(workspace, `mission:${mission.id}`);
      const boundPageId = loc?.hostPageId || extractBoundPageId(mission);
      if (filter === 'current' && boundPageId !== initialPageId) continue;
      if (['once', 'repeat', 'event', 'paused'].includes(filter)) continue;
      if (q) {
        const hay = `${mission.name} ${mission.prompt} ${mission.plan?.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({ kind: 'mission', mission, boundPageId });
    }

    for (const job of jobs) {
      const loc = findExistingHostForTask(workspace, `schedule:${job.id}`);
      const boundPageId = loc?.hostPageId || extractBoundPageId(job);
      const cat = scheduleRuleCategory(job);
      if (filter === 'current' && boundPageId !== initialPageId) continue;
      if (filter === 'mission') continue;
      if (filter === 'paused' && job.enabled) continue;
      if (['once', 'repeat', 'event'].includes(filter) && cat !== filter) continue;
      if (q) {
        const hay = `${job.name} ${job.action.prompt} ${job.plan?.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({ kind: 'job', job, boundPageId, cat });
    }
    return out;
  }, [missions, jobs, filter, query, initialPageId, workspace]);

  const toggleJobPause = async (job: ScheduledJob) => {
    if (!window.native?.hostCall || busyId) return;
    setBusyId(job.id);
    try {
      await window.native.hostCall(job.enabled ? 'schedule.pause' : 'schedule.resume', {
        id: job.id,
        expectedRevision: job.revision ?? 1,
      });
      await loadAll();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const totalCount = jobs.length + missions.length;
  const filterCounts = useMemo(() => {
    const counts: Record<FilterKind, number> = {
      all: totalCount, current: 0, once: 0, repeat: 0, event: 0,
      mission: missions.length, paused: 0,
    };
    for (const mission of missions) {
      const loc = findExistingHostForTask(workspace, `mission:${mission.id}`);
      if (initialPageId && (loc?.hostPageId || extractBoundPageId(mission)) === initialPageId) counts.current++;
    }
    for (const job of jobs) {
      counts[scheduleRuleCategory(job)]++;
      if (!job.enabled) counts.paused++;
      const loc = findExistingHostForTask(workspace, `schedule:${job.id}`);
      if (initialPageId && (loc?.hostPageId || extractBoundPageId(job)) === initialPageId) counts.current++;
    }
    return counts;
  }, [jobs, missions, workspace, initialPageId, totalCount]);

  return (
    <Modal title={mt('Agent Tasks & Database Views Overview', 'Agent 任务与数据库视图总览')} onClose={onClose} wide className="agent-tasks-hub-modal">
      <div className="planner-hub-toolbar">
        <label className="planner-hub-search">
          <Search size={14} />
          <input
            aria-label={mt('Search Agent tasks', '搜索 Agent 任务')}
            placeholder={mt('Search task names, prompts, or notes…', '搜索任务名称、指令或备注…')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {totalCount > 0 && (
          <button
            type="button"
            className="secondary-button"
            data-save-tasks-to-page-toggle="true"
            onClick={() => setShowImportBar((v) => !v)}
          >
            <FilePlus2 size={14} />
            <span>{mt('Manually save existing tasks to a new page', '手动保存现有任务到新页面')}</span>
          </button>
        )}
        <button
          type="button"
          className="primary-button"
          data-hub-new-task="true"
          onClick={() => setModal({ type: 'page-task-composer', pageId: initialPageId })}
        >
          <Plus size={15} />
          <span>{mt('Assign new task', '布置新任务')}</span>
        </button>
      </div>

      {(showImportBar || unbackedCount > 0) && totalCount > 0 && (
        <div className="planner-hub-import-banner" role="region" aria-label={mt('Manually save existing tasks to a new page', '手动保存现有任务到新页面')}>
          <div className="planner-hub-import-copy">
            <DatabaseIcon size={15} />
            <div>
              <strong>
                {unbackedCount > 0
                  ? mt(
                      `Detected ${unbackedCount} saved ${unbackedCount === 1 ? 'task' : 'tasks'} not yet added to a page database view`,
                      `检测到 ${unbackedCount} 项已保存任务尚未放入页面数据库视图`,
                    )
                  : mt(
                      `All ${totalCount} existing ${totalCount === 1 ? 'task' : 'tasks'} can be saved together to a new page`,
                      `可将全部 ${totalCount} 项现有任务手动汇总保存到一个新页面`,
                    )}
              </strong>
              <small>{mt('Creates a Mission page with task table + schedule calendar + status board database views', '将自动创建包含「任务总表 + 排期日历 + 状态看板」多数据库视图的 Mission 页面')}</small>
            </div>
          </div>
          <div className="planner-hub-import-controls">
            <input
              aria-label={mt('Import page title', '导入页面标题')}
              value={importTitle}
              onChange={(e) => setImportTitle(e.target.value)}
              placeholder={mt('New page title…', '新页面标题…')}
            />
            <button
              type="button"
              className="primary-button"
              data-save-tasks-to-page="true"
              onClick={handleManualSaveToNewPage}
            >
              <FilePlus2 size={14} />
              <span>
                {mt('Create page and save', '新建页面并保存')} ({unbackedCount > 0 ? unbackedCount : totalCount})
              </span>
            </button>
          </div>
        </div>
      )}

      <div className="planner-hub-filters" role="tablist" aria-label={mt('Task filter', '任务筛选')}>
        {(
          [
            ['all', `${mt('All', '全部')} (${filterCounts.all})`],
            ...(initialPageId ? ([['current', `${mt('Current page', '当前页面')} (${filterCounts.current})`]] as const) : []),
            ['once', `${mt('One-time', '定时单次')} (${filterCounts.once})`],
            ['repeat', `${mt('Recurring', '重复周期')} (${filterCounts.repeat})`],
            ['event', `${mt('Event-driven', '事件驱动')} (${filterCounts.event})`],
            ['mission', `${mt('Follow-up', '持续督办')} (${filterCounts.mission})`],
            ['paused', `${mt('Paused', '已暂停')} (${filterCounts.paused})`],
          ] as Array<[FilterKind, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            className={filter === id ? 'active' : ''}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="planner-hub-list">
        {loading ? (
          <p className="muted" style={{ padding: 20, textAlign: 'center' }}>
            {mt('Loading all tasks…', '正在加载全部任务…')}
          </p>
        ) : filteredItems.length === 0 ? (
          <div className="planner-hub-empty">
            <p className="muted">{mt('No Agent tasks match the current filter', '当前筛选下没有 Agent 任务')}</p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setModal({ type: 'page-task-composer', pageId: initialPageId })}
            >
              <Plus size={14} /> {mt('Assign a task now', '立即布置一个任务')}
            </button>
          </div>
        ) : (
          filteredItems.map((entry) => {
            if (entry.kind === 'mission') {
              const { mission, boundPageId } = entry;
              const badge = missionStatusBadge(mission);
              const linked = resolveLinkedPage(`mission:${mission.id}`, boundPageId);
              return (
                <article
                  key={mission.id}
                  className="planner-hub-row"
                  data-hub-item-id={mission.id}
                >
                  <div className="planner-hub-row-body">
                    <div className="page-planner-card-top">
                      <span className="planner-kind-pill kind-mission">
                        <BellRing size={11} /> {mt('Follow-up', '督办')}
                      </span>
                      <button
                        type="button"
                        className="page-planner-card-title"
                        onClick={() =>
                          setModal({
                            type: 'page-task-composer',
                            pageId: linked?.id || initialPageId,
                            missionId: mission.id,
                          })
                        }
                      >
                        {mission.name}
                      </button>
                      <span className={`planner-status-badge tone-${badge.tone}`}>{badge.label}</span>
                    </div>
                    <div className="page-planner-card-meta">
                      <span>{formatMissionRule(mission)}</span>
                      <span>
                        {mt('Owner', '负责')}{mt(': ', '：')}{mission.employeeIds.map((id) => empName(id)).join(mt(', ', '、'))}
                      </span>
                      {linked && (
                        <button
                          type="button"
                          className="planner-page-jump"
                          onClick={() => {
                            navigate(linked.id);
                            onClose();
                          }}
                        >
                          <span>{linked.inDb ? <DatabaseIcon size={11} strokeWidth={1.75} /> : <FileText size={11} strokeWidth={1.75} />} {linked.title}</span>
                          <ArrowUpRight size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="planner-hub-row-actions">
                    {(mission.employeeIds[0] || mission.secretaryId) && (
                      <button
                        type="button"
                        className="secondary-button"
                        data-hub-open-bot="true"
                        onClick={() => {
                          onClose();
                          void openBotsConversation(
                            { employeeId: mission.employeeIds[0] || mission.secretaryId },
                            { pageId: linked?.id || initialPageId, pageTitle: linked?.title || mission.name },
                          );
                        }}
                      >
                        <MessageSquare size={12} />
                        <span>{mt('Chat', '去对话')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() =>
                        setModal({
                          type: 'page-task-composer',
                          pageId: linked?.id || initialPageId,
                          missionId: mission.id,
                        })
                      }
                    >
                      {mt('Edit', '编辑')}
                    </button>
                  </div>
                </article>
              );
            }

            const { job, boundPageId, cat } = entry;
            const badge = scheduleStatusBadge(job);
            const linked = resolveLinkedPage(`schedule:${job.id}`, boundPageId);
            const IconComp = cat === 'once' ? Clock : cat === 'repeat' ? Repeat : Zap;
            return (
              <article key={job.id} className="planner-hub-row" data-hub-item-id={job.id}>
                <div className="planner-hub-row-body">
                  <div className="page-planner-card-top">
                    <span className={`planner-kind-pill kind-${cat}`}>
                      <IconComp size={11} />
                      {cat === 'once' ? mt('Scheduled', '定时') : cat === 'repeat' ? mt('Recurring', '重复') : mt('Event', '事件')}
                    </span>
                    <button
                      type="button"
                      className="page-planner-card-title"
                      onClick={() =>
                        setModal({
                          type: 'page-task-composer',
                          pageId: linked?.id || initialPageId,
                          jobId: job.id,
                        })
                      }
                    >
                      {job.name}
                    </button>
                    <span className={`planner-status-badge tone-${badge.tone}`}>{badge.label}</span>
                    {job.plan?.priority && job.plan.priority !== 'normal' && (
                      <span className={`planner-priority pri-${job.plan.priority}`}>
                        {PRIORITY_LABELS[job.plan.priority]}
                      </span>
                    )}
                  </div>
                  <div className="page-planner-card-meta">
                    <span>{formatScheduleRule(job)}</span>
                    <span>{mt('Owner', '负责')}{mt(': ', '：')}{empName(job.action.employeeId)}</span>
                    {job.nextAt && <span>{mt('Next', '下次')}{mt(': ', '：')}{formatShortDate(job.nextAt)}</span>}
                    {linked && (
                      <button
                        type="button"
                        className="planner-page-jump"
                        onClick={() => {
                          navigate(linked.id);
                          onClose();
                        }}
                      >
                        <span>{linked.inDb ? <DatabaseIcon size={11} strokeWidth={1.75} /> : <FileText size={11} strokeWidth={1.75} />} {linked.title}</span>
                        <ArrowUpRight size={11} />
                      </button>
                    )}
                  </div>
                </div>
                <div className="planner-hub-row-actions">
                  {job.action.employeeId && (
                    <button
                      type="button"
                      className="secondary-button"
                      data-hub-open-bot="true"
                      onClick={() => {
                        onClose();
                        void openBotsConversation(
                          { employeeId: job.action.employeeId },
                          { pageId: linked?.id || initialPageId, pageTitle: linked?.title || job.name },
                        );
                      }}
                    >
                      <MessageSquare size={12} />
                      <span>{mt('Chat', '去对话')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busyId === job.id}
                    onClick={() => void toggleJobPause(job)}
                  >
                    {job.enabled ? <Pause size={12} /> : <CheckCircle2 size={12} />}
                    <span>{job.enabled ? mt('Pause', '暂停') : mt('Enable', '启用')}</span>
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() =>
                      setModal({
                        type: 'page-task-composer',
                        pageId: linked?.id || initialPageId,
                        jobId: job.id,
                      })
                    }
                  >
                    {mt('Edit', '编辑')}
                  </button>
                </div>
              </article>
            );
          })
        )}
      </div>
    </Modal>
  );
}
