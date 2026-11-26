import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, CheckCircle2, Edit3, OctagonX, Pause, Play, Sparkles, Trash2, Zap } from 'lucide-react';
import type { Mission } from '../../../../shared/missions';
import type { ScheduledJob } from '../../../../shared/scheduler';
import { extractPageTaskRefs } from '../../../../shared/mission-notebook/taskRefs';
import type { Page } from '../../../../shared/mission-notebook/types';
import { useWorkspace } from '../store';
import {
  formatMissionRule,
  formatScheduleRule,
  formatShortDate,
  missionStatusBadge,
  scheduleStatusBadge,
  type TaskEmployee,
} from './planningTypes';
import { getPageTaskRef, syncWorkspaceTaskRecords, TASK_COL } from './taskDatabase';
import { mt, useI18n } from '../i18nCatalog';

let cachedHostTimezone: string | undefined;

export function useAgentTaskLiveSync(active = true) {
  const { workspace, update } = useWorkspace();
  const workspaceLoaded = !!workspace;
  const hasSyncedOnce = useRef(false);
  const hasTaskRows = useMemo(
    () => !!workspace?.pages.some((p) => !p.trashedAt && extractPageTaskRefs(p).length > 0),
    [workspace?.pages],
  );
  const activeRef = useRef(active);
  activeRef.current = active;
  const hasTaskRowsRef = useRef(hasTaskRows);
  hasTaskRowsRef.current = hasTaskRows;
  const pendingWhileHiddenRef = useRef(false);

  const runSync = useCallback(async () => {
    const hostCall = window.native?.hostCall;
    if (!hostCall) return;
    try {
      let jobsLoaded = true;
      let missionsLoaded = true;
      const [jobList, missionList, sessionRes, sysRes] = await Promise.all([
        hostCall('schedule.list').catch(() => {
          jobsLoaded = false;
          return [];
        }),
        hostCall('mission.list', { archived: 'all' }).catch(() => {
          missionsLoaded = false;
          return [];
        }),
        hostCall('session.list').catch(() => ({ sessions: [] })),
        cachedHostTimezone
          ? Promise.resolve({ timezone: cachedHostTimezone })
          : hostCall('system.info').catch(() => ({})),
      ]);
      const jobs: ScheduledJob[] = Array.isArray(jobList) ? jobList : ((jobsLoaded = false), []);
      const missions: Mission[] = Array.isArray(missionList) ? missionList : ((missionsLoaded = false), []);
      const employees: TaskEmployee[] = Array.isArray(sessionRes?.sessions)
        ? sessionRes.sessions.filter((s: TaskEmployee) => !s.deleting)
        : [];
      const resolvedTimezone = (sysRes as { timezone?: string })?.timezone;
      if (resolvedTimezone) cachedHostTimezone = resolvedTimezone;
      const hostTimezone =
        resolvedTimezone ||
        Intl.DateTimeFormat().resolvedOptions().timeZone ||
        'Asia/Shanghai';

      update((state) => {
        const next = syncWorkspaceTaskRecords(state, {
          jobs,
          missions,
          employees,
          hostTimezone,
          jobsLoaded,
          missionsLoaded,
        });
        // syncWorkspaceTaskRecords returns the same snapshot when no row changed;
        // keep that identity so idle host events never create a workspace update.
        return next === state ? state : next;
      });
    } catch {
      /* Ignore transient offline sync in browser-only preview. */
    }
  }, [update]);

  useEffect(() => {
    if (!active || !workspaceLoaded || !hasTaskRows || hasSyncedOnce.current) return;
    let cancelled = false;
    const trigger = () => {
      if (cancelled || hasSyncedOnce.current) return;
      hasSyncedOnce.current = true;
      void runSync();
    };
    const ric = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof ric.requestIdleCallback === 'function') {
      const id = ric.requestIdleCallback(trigger, { timeout: 1500 });
      return () => {
        cancelled = true;
        ric.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(trigger, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, workspaceLoaded, hasTaskRows, runSync]);

  useEffect(() => {
    let timer: number | undefined;
    const scheduleSync = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void runSync();
      }, 350);
    };
    const off = window.native?.onHostEvent?.((event) => {
      if (
        !['schedule:changed', 'schedule:run', 'mission:changed', 'store:changed', 'client:connected'].includes(
          event.channel,
        )
      ) {
        return;
      }
      if (!hasTaskRowsRef.current) return;
      // Inactive or hidden Mission view defers sync until Mission becomes active & visible again.
      if (!activeRef.current || (typeof document !== 'undefined' && document.hidden)) {
        pendingWhileHiddenRef.current = true;
        return;
      }
      pendingWhileHiddenRef.current = false;
      scheduleSync();
    });
    return () => {
      off?.();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [runSync]);

  useEffect(() => {
    if (!active || !hasTaskRows) return;
    let timer: number | undefined;
    let idleId: number | undefined;
    const ric = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const flushPending = () => {
      if (!pendingWhileHiddenRef.current || !activeRef.current || !hasTaskRowsRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      pendingWhileHiddenRef.current = false;
      if (typeof ric.requestIdleCallback === 'function') {
        idleId = ric.requestIdleCallback(
          () => {
            idleId = undefined;
            void runSync();
          },
          { timeout: 1500 },
        );
      } else {
        timer = window.setTimeout(() => {
          timer = undefined;
          void runSync();
        }, 250);
      }
    };
    flushPending();
    const onVisibilityChange = () => {
      if (!document.hidden) flushPending();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (idleId !== undefined) ric.cancelIdleCallback?.(idleId);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [active, hasTaskRows, runSync]);
}

export function TaskRecordControlBar({ page }: { page: Page }) {
  useI18n();
  const { setModal, notify, trash } = useWorkspace();
  const taskRef = getPageTaskRef(page);
  const [job, setJob] = useState<ScheduledJob | null>(null);
  const [mission, setMission] = useState<Mission | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadTarget = useCallback(async () => {
    if (!taskRef || !window.native?.hostCall) return;
    try {
      if (taskRef.kind === 'schedule') {
        const res = (await window.native.hostCall('schedule.get', { id: taskRef.id })) as ScheduledJob;
        setJob(res);
        setMission(null);
      } else {
        const res = (await window.native.hostCall('mission.get', { id: taskRef.id })) as Mission;
        setMission(res);
        setJob(null);
      }
      setLoadError(null);
    } catch (error) {
      // A transient RPC failure is not evidence that the task was removed.
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoaded(true);
    }
  }, [taskRef?.kind, taskRef?.id]);

  useEffect(() => {
    void loadTarget();
  }, [loadTarget]);

  useEffect(() => {
    if (!taskRef) return;
    let timer: number | undefined;
    const off = window.native?.onHostEvent?.((ev) => {
      if (!['schedule:changed', 'schedule:run', 'mission:changed'].includes(ev.channel)) return;
      if (document.hidden) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void loadTarget();
      }, 350);
    });
    return () => {
      off?.();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [taskRef?.kind, taskRef?.id, loadTarget]);

  if (!taskRef || !window.native?.hostCall) return null;

  if (taskRef.kind === 'schedule') {
    const badge = job ? scheduleStatusBadge(job) : null;
    return (
      <div className="task-record-control-bar" data-task-record-bar={taskRef.id}>
        <div className="task-record-bar-info">
          <Sparkles size={14} />
          <strong>{loadError
            ? mt('Unable to load linked schedule', '无法加载关联调度任务')
            : loaded && !job
              ? mt('Linked schedule removed', '关联调度任务已移除')
              : mt('Live schedule linked', '实时调度已关联')}</strong>
          {badge && <span className={`planner-status-badge tone-${badge.tone}`}>{badge.label}</span>}
          {job && <small>{formatScheduleRule(job)}</small>}
          {job?.nextAt && <small>{mt('Next: ', '下次：')}{formatShortDate(job.nextAt)}</small>}
          {loadError && (
            <button type="button" className="secondary-button" title={loadError}
              onClick={() => void loadTarget()}>
              {mt('Retry', '重试')}
            </button>
          )}
        </div>
        {job && (
          <div className="task-record-bar-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await window.native!.hostCall!('schedule.run', { id: job.id });
                  notify(mt(`Dispatched "${job.name}" now`, `已立即派发「${job.name}」`));
                  await loadTarget();
                } catch (e) {
                  notify(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Play size={13} />
              <span>{mt('Run now', '立即运行')}</span>
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await window.native!.hostCall!(
                    job.enabled ? 'schedule.pause' : 'schedule.resume',
                    { id: job.id, expectedRevision: job.revision ?? 1 },
                  );
                  notify(job.enabled ? mt('Schedule paused', '已暂停定时调度') : mt('Schedule enabled', '已启用定时调度'));
                  await loadTarget();
                } catch (e) {
                  notify(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {job.enabled ? <Pause size={13} /> : <CheckCircle2 size={13} />}
              <span>{job.enabled ? mt('Pause', '暂停') : mt('Resume', '启用')}</span>
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() =>
                setModal({
                  type: 'page-task-composer',
                  jobId: taskRef.id,
                })
              }
            >
              <Edit3 size={13} />
              <span>{mt('Edit schedule', '编辑调度规则')}</span>
            </button>
            <button
              type="button"
              className="secondary-button danger"
              data-task-record-delete="true"
              disabled={busy || page.locked}
              title={mt('Move task row to Trash and stop the Core schedule (recoverable via Undo / Trash)', '删除任务行并同步停止 Core 定时任务（可撤销或从回收站恢复）')}
              onClick={() => trash(page.id)}
            >
              <Trash2 size={13} />
              <span>{mt('Delete task', '删除任务')}</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  const badge = mission ? missionStatusBadge(mission) : null;
  return (
    <div className="task-record-control-bar" data-task-record-bar={taskRef.id}>
      <div className="task-record-bar-info">
        <Zap size={14} />
        <strong>{loadError
          ? mt('Unable to load linked Mission', '无法加载关联督办任务')
          : loaded && !mission
            ? mt('Linked Mission removed', '关联督办任务已移除')
            : mt('Persistent Mission linked', '持续督办目标已关联')}</strong>
        {badge && <span className={`planner-status-badge tone-${badge.tone}`}>{badge.label}</span>}
        {mission && <small>{formatMissionRule(mission)}</small>}
        {loadError && (
          <button type="button" className="secondary-button" title={loadError}
            onClick={() => void loadTarget()}>
            {mt('Retry', '重试')}
          </button>
        )}
      </div>
      {mission && (
        <div className="task-record-bar-actions">
          {(mission.status === 'open' || mission.status === 'failed') && !mission.archivedAt && (
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await window.native!.hostCall!('mission.remind', { id: mission.id });
                  notify(mt(`Sent a supervision reminder for "${mission.name}"`, `已发送「${mission.name}」督办提醒`));
                  await loadTarget();
                } catch (e) {
                  notify(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <BellRing size={13} />
              <span>{mt('Remind now', '立即提醒')}</span>
            </button>
          )}
          {mission.status !== 'succeeded' && mission.status !== 'cancelled' && (
            <button
              type="button"
              className="secondary-button"
              data-mission-pause-toggle="true"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const isPaused = mission.status === 'paused';
                  await window.native!.hostCall!(
                    isPaused ? 'mission.resume' : 'mission.pause',
                    { id: mission.id, expectedRevision: mission.revision },
                  );
                  notify(
                    isPaused
                      ? mt('Mission reminders resumed', '已恢复持续督办提醒')
                      : mt('Mission reminders paused', '已暂停持续督办提醒'),
                  );
                  await loadTarget();
                } catch (e) {
                  notify(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {mission.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
              <span>{mission.status === 'paused' ? mt('Resume', '恢复') : mt('Pause', '暂停')}</span>
            </button>
          )}
          {mission.status !== 'succeeded' && mission.status !== 'cancelled' && (
            <button
              type="button"
              className="secondary-button danger"
              data-mission-stop-btn="true"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await window.native!.hostCall!('mission.stop', {
                    id: mission.id,
                    expectedRevision: mission.revision,
                  });
                  notify(mt(`Force-stopped "${mission.name}"`, `已强制终止「${mission.name}」`));
                  await loadTarget();
                } catch (e) {
                  notify(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <OctagonX size={13} />
              <span>{mt('Force stop', '强制终止')}</span>
            </button>
          )}
          <button
            type="button"
            className="primary-button"
            onClick={() =>
              setModal({
                type: 'page-task-composer',
                missionId: taskRef.id,
              })
            }
          >
            <Edit3 size={13} />
            <span>{mt('Edit Mission settings', '编辑督办配置')}</span>
          </button>
          <button
            type="button"
            className="secondary-button danger"
            data-task-record-delete="true"
            disabled={busy || page.locked}
            title={mt('Move task row to Trash and stop the Core mission (recoverable via Undo / Trash)', '删除任务行并同步停止 Core 督办任务（可撤销或从回收站恢复）')}
            onClick={() => trash(page.id)}
          >
            <Trash2 size={13} />
            <span>{mt('Delete task', '删除任务')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
