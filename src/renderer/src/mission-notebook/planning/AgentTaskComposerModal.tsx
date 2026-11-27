import { useMemo } from 'react';
import type { Mission } from '../../../../shared/missions';
import type { ScheduledJob } from '../../../../shared/scheduler';
import { nonHierarchyPageIds, resolveHostPageId } from '../../../../shared/mission-notebook/model';
import { HubTaskRuleModal, type HubTaskRuleMode } from '../../components/HubTaskRuleModal';
import { interfaceLanguage, useI18n } from '../../i18n';
import { openBotsConversation } from '../components/MissionBotBridge';
import { useWorkspace } from '../store';
import { buildPageContextPrompt, grantPageAccessForEmployees } from './planningTypes';
import {
  jobToTaskRecordData,
  missionToTaskRecordData,
  upsertTaskRecordInWorkspace,
} from './taskDatabase';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

type PlannerTab = 'once' | 'repeat' | 'event' | 'mission';

export function AgentTaskComposerModal({
  pageId,
  databaseId,
  initialTab,
  jobId,
  missionId,
  initialOnceDate,
  initialEnabled,
  onClose,
}: {
  pageId?: string;
  databaseId?: string;
  initialTab?: PlannerTab;
  jobId?: string;
  missionId?: string;
  initialOnceDate?: string;
  initialEnabled?: boolean;
  onClose: () => void;
}) {
  useI18n();
  const { workspace, update, notify } = useWorkspace();

  const resolvedHostPage = useMemo(() => {
    if (!workspace) return undefined;
    const nonHierarchy = nonHierarchyPageIds(workspace.pages);
    const selectable = workspace.pages.filter(
      (p) => !p.trashedAt && !nonHierarchy.has(p.id) && (!p.sourceFile || p.sourceFile.kind === 'directory'),
    );
    if (pageId) {
      const resolvedId = resolveHostPageId(workspace.pages, pageId);
      const found = selectable.find((cand) => cand.id === resolvedId);
      if (found) return found;
    }
    return selectable[0];
  }, [pageId, workspace]);

  const initialMode: HubTaskRuleMode =
    initialTab === 'mission' || missionId
      ? 'mission'
      : initialTab === 'event'
        ? 'event'
        : 'scheduled';

  const initialScheduleKind =
    initialTab === 'once' ? (initialOnceDate ? 'once' : 'after') : 'daily';

  const hostPageId = resolvedHostPage?.id;
  const hostPageTitle = resolvedHostPage?.title || mt('Untitled', '无标题');

  const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';

  const syncSavedSchedule = async (job?: ScheduledJob) => {
    if (job && hostPageId) {
      const recordData = jobToTaskRecordData(job, [], hostZone);
      update((state) =>
        upsertTaskRecordInWorkspace(
          state,
          {
            mode: 'existing-page',
            hostPageId,
            targetDatabaseId: databaseId || '__new_inline_db__',
          },
          recordData,
        ).workspace,
      );
      if (job.action.employeeId) {
        await grantPageAccessForEmployees(hostPageId, [job.action.employeeId], 'write').catch(() => {});
      }
      notify(mt(`Saved task "${job.name}"`, `已保存任务「${job.name}」`));
    }
    onClose();
  };

  const syncSavedMission = async (mission: Mission) => {
    if (hostPageId) {
      const recordData = missionToTaskRecordData(mission, [], hostZone);
      update((state) =>
        upsertTaskRecordInWorkspace(
          state,
          {
            mode: 'existing-page',
            hostPageId,
            targetDatabaseId: databaseId || '__new_inline_db__',
          },
          recordData,
        ).workspace,
      );
      if (mission.employeeIds.length) {
        await grantPageAccessForEmployees(hostPageId, mission.employeeIds, 'write').catch(() => {});
      }
      notify(mt(`Saved goal "${mission.name}"`, `已保存督办目标「${mission.name}」`));
    }
    onClose();
  };

  return (
    <HubTaskRuleModal
      jobId={jobId}
      missionId={missionId}
      initialMode={initialMode}
      initialScheduleKind={initialScheduleKind}
      initialOnceDate={initialOnceDate}
      initialEnabled={initialEnabled}
      sourceTag={hostPageId ? `notebook:${hostPageId}` : undefined}
      extraTags={hostPageId ? [`page:${hostPageId}`] : undefined}
      promptTransform={
        !jobId && !missionId && hostPageId
          ? (raw) => buildPageContextPrompt(raw, hostPageId, hostPageTitle)
          : undefined
      }
      onClose={onClose}
      onSaved={(job) => {
        void syncSavedSchedule(job);
      }}
      onMissionSaved={(mission) => {
        void syncSavedMission(mission);
      }}
      onDeleted={() => {
        notify(mt('Task deleted', '任务已删除'));
        onClose();
      }}
      onConversation={(empId) => {
        onClose();
        void openBotsConversation({ employeeId: empId }, { pageId: hostPageId, pageTitle: hostPageTitle });
      }}
    />
  );
}
