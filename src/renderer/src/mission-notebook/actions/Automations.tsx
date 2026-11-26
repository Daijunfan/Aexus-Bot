import {AppSelect} from '../components/AppSelect';
import { useState } from 'react';
import { ArrowLeft, Zap, Pause, Play, Plus, Settings2, Trash2 } from 'lucide-react';
import { useWorkspace } from '../store';
import { IconButton, Modal } from '../ui';
import { emptyFilters, getViews, viewNames } from '../../../../shared/mission-notebook/database/model';
import { FilterEditor } from '../database/ViewSettings';
import { defaultRule } from '../../../../shared/mission-notebook/scheduling/commands';
import { ScheduleFields } from '../scheduling/ScheduleFields';
import { isTemplatePage } from '../../../../shared/mission-notebook/model';
import { validateAutomation } from '../../../../shared/mission-notebook/actions/commands';
import { ActionEditor, ActionPreview } from './ActionEditor';
import { isReadOnlyProperty } from '../../../../shared/mission-notebook/database/propertySchema';
import type { DatabaseAutomation } from '../../../../shared/mission-notebook/actions/types';
import type { RepeatRule } from '../../../../shared/mission-notebook/scheduling/types';
import { isZh, mt, useI18n } from '../i18nCatalog';

const EN_VIEW_NAMES: Record<string, string> = {
  table: 'Table',
  board: 'Board',
  gallery: 'Gallery',
  list: 'List',
  calendar: 'Calendar',
  plan: 'Plan',
  timeline: 'Timeline',
  chart: 'Chart',
  feed: 'Feed',
  form: 'Form',
};

/** Shared models store the Chinese built-in view name; display it in the interface language. */
function viewDisplayName(view: { name: string; type: string }): string {
  if (!view.name) return mt('Untitled view', '无标题视图');
  if (!isZh() && view.name === viewNames[view.type as keyof typeof viewNames])
    return EN_VIEW_NAMES[view.type] || view.name;
  return view.name;
}

/** `repeatLabel` in shared scheduling code is Chinese-only; render a localized summary here. */
function scheduleLabel(rule: RepeatRule): string {
  const unit = repeatUnit(rule.frequency);
  return mt(
    `Every ${rule.interval === 1 ? '' : `${rule.interval} `}${unit.en}${rule.interval === 1 ? '' : 's'} at ${rule.time}${rule.enabled ? '' : ' · Paused'}`,
    `每${rule.interval === 1 ? '' : rule.interval}${unit.zh} ${rule.time}${rule.enabled ? '' : ' · 已暂停'}`,
  );
}
function repeatUnit(frequency: RepeatRule['frequency']) {
  switch (frequency) {
    case 'weekly':
      return { en: 'week', zh: '周' };
    case 'monthly':
      return { en: 'month', zh: '月' };
    case 'yearly':
      return { en: 'year', zh: '年' };
    default:
      return { en: 'day', zh: '天' };
  }
}

export function Automations() {
  useI18n();
  const { workspace, modal, setModal, api, retrySave, notify } = useWorkspace();
  const owner = workspace!.pages.find((page) => page.id === modal?.pageId)!;
  const [pendingUploads, setPendingUploads] = useState(0);
  const [draft, setDraft] = useState<DatabaseAutomation | null>(null),
    [contextId, setContextId] = useState(''),
    [preview, setPreview] = useState<any>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  if (!owner?.database) return null;
  const rows = workspace!.pages.filter(
      (page) => page.parentId === owner.id && !page.trashedAt && !isTemplatePage(page, workspace!.pages),
    ),
    rules = owner.database.automations || [];
  const edit = (rule: DatabaseAutomation) => {
    setDraft(structuredClone(rule));
    setContextId(rows[0]?.id || '');
    setPreview(null);
    setError('');
  };
  const change = (changes: Partial<DatabaseAutomation>) => {
    setDraft({ ...draft!, ...changes });
    setPreview(null);
  };
  const validation = () => {
    try {
      if (draft) validateAutomation(draft);
      return '';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const runRuleAction = async (method: string, rule: DatabaseAutomation) => {
    setBusy(true);
    try {
      await retrySave();
      await api(method, {
        databaseId: owner.id,
        automationId: rule.id,
        pageId: rule.schedule ? owner.id : contextId || rows[0]?.id,
      });
    } catch (error) {
      notify(String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={mt('Database automations', '数据库自动化')} onClose={() => setModal(null)} wide className="automation-dialog">
      <div className="modal-body">
        {!draft ? (
          <>
            <div className="automation-heading">
              <div>
                <strong>{owner.title || mt('Untitled database', '无标题数据库')}</strong>
                <p>{mt('When the trigger conditions are met, run a set of actions automatically.', '满足触发条件时，自动执行一组动作。')}</p>
              </div>
              <button
                className="primary-button"
                disabled={owner.locked}
                onClick={() =>
                  edit({
                    id: crypto.randomUUID(),
                    name: mt('New automation', '新自动化'),
                    enabled: true,
                    triggers: [{ id: crypto.randomUUID(), type: 'created' }],
                    triggerMode: 'any',
                    actions: [{ id: crypto.randomUUID(), type: 'set', values: {} }],
                  })
                }
              >
                <Plus size={14} />
                {mt('New automation', '新建自动化')}
              </button>
            </div>
            <div className="automation-list">
              {rules.length ? (
                rules.map((rule) => (
                  <article key={rule.id} className="automation-row">
                    <Zap size={17} />
                    <button onClick={() => edit(rule)}>
                      <strong>{rule.name}</strong>
                      <small>
                        {rule.schedule
                          ? scheduleLabel(rule.schedule)
                          : rule.triggers
                              .map((trigger) =>
                                trigger.type === 'created'
                                  ? mt('Record created', '记录新增')
                                  : mt(
                                      `${trigger.propertyId === 'title' ? 'Title' : owner.database!.columns.find((column) => column.id === trigger.propertyId)?.name || 'Removed property'} changed`,
                                      `${trigger.propertyId === 'title' ? '名称' : owner.database!.columns.find((column) => column.id === trigger.propertyId)?.name || '已移除属性'}变化`,
                                    ),
                              )
                              .join(rule.triggerMode === 'all' ? mt(' and ', ' 且 ') : mt(' or ', ' 或 '))}{' '}
                        · {mt(`${rule.actions.length} action(s)`, `${rule.actions.length} 个动作`)} ·{' '}
                        {rule.enabled ? mt('Enabled', '已启用') : mt('Paused', '已暂停')}
                      </small>
                      {rule.disabledReason && <small className="action-error">{rule.disabledReason}</small>}
                      {workspace!.automationClocks?.[rule.id]?.error && (
                        <small className="action-error">{workspace!.automationClocks[rule.id].error}</small>
                      )}
                    </button>
                    <IconButton
                      label={rule.enabled ? mt('Pause automation', '暂停自动化') : mt('Resume automation', '恢复自动化')}
                      disabled={busy}
                      onClick={() => void runRuleAction(rule.enabled ? 'automation.pause' : 'automation.resume', rule)}
                    >
                      {rule.enabled ? <Pause size={15} /> : <Play size={15} />}
                    </IconButton>
                    <IconButton label={mt('Edit automation', '编辑自动化')} disabled={owner.locked} onClick={() => edit(rule)}>
                      <Settings2 size={15} />
                    </IconButton>
                    <IconButton
                      label={mt('Delete automation', '删除自动化')}
                      disabled={owner.locked || busy}
                      onClick={() => void runRuleAction('automation.delete', rule)}
                    >
                      <Trash2 size={15} />
                    </IconButton>
                  </article>
                ))
              ) : (
                <div className="schedule-empty">
                  <Zap size={30} />
                  <p>{mt('For example: when a record is marked done, record the completion time and create a follow-up task.', '例如：标记完成时，记录完成时间并创建后续任务。')}</p>
                </div>
              )}
            </div>
            <button
              className="text-button"
              onClick={() => setModal({ type: 'action-history', ownerId: owner.id })}
            >
              {mt('View run history', '查看执行记录')}
            </button>
          </>
        ) : (
          <>
            <div className="automation-edit-heading">
              <IconButton label={mt('Back to automations', '返回自动化列表')} onClick={() => setDraft(null)}>
                <ArrowLeft size={16} />
              </IconButton>
              <input
                aria-label={mt('Automation name', '自动化名称')}
                value={draft.name}
                onChange={(event) => change({ name: event.target.value })}
              />
              <label>
                <input
                  type="checkbox"
                  aria-label={mt('Enable automation', '启用自动化')}
                  checked={draft.enabled}
                  onChange={(event) => change({ enabled: event.target.checked })}
                />
                {mt('Enabled', '启用')}
              </label>
            </div>
            <h4>{mt('When', '当')}</h4>
            <AppSelect
              aria-label={mt('Automation trigger type', '自动化触发方式')}
              value={draft.schedule ? 'schedule' : 'change'}
              onChange={(event) =>
                change(
                  event.target.value === 'schedule'
                    ? { schedule: defaultRule(), triggers: [] }
                    : { schedule: undefined, triggers: [{ id: crypto.randomUUID(), type: 'created' }] },
                )
              }
            >
              <option value="change">{mt('When data changes', '数据变化时')}</option>
              <option value="schedule">{mt('Repeat on a schedule', '按时间重复')}</option>
            </AppSelect>
            {draft.schedule ? (
              <div className="automation-schedule">
                <ScheduleFields
                  rule={draft.schedule}
                  onChange={(value) => change({ schedule: { ...draft.schedule!, ...value } })}
                />
              </div>
            ) : (
              <>
                <div className="automation-triggers">
                  <AppSelect
                    aria-label={mt('Trigger combination', '触发组合')}
                    value={draft.triggerMode || 'any'}
                    onChange={(event) => change({ triggerMode: event.target.value as any })}
                  >
                    <option value="any">{mt('Any condition occurs', '任一条件发生')}</option>
                    <option value="all">{mt('All conditions occur', '全部条件发生')}</option>
                  </AppSelect>
                  {draft.triggers.map((trigger) => (
                    <div className="automation-trigger" key={trigger.id}>
                      <AppSelect
                        aria-label={mt('Automation trigger condition', '自动化触发条件')}
                        value={trigger.type === 'created' ? 'created' : trigger.propertyId || 'title'}
                        onChange={(event) =>
                          change({
                            triggers: draft.triggers.map((value) =>
                              value.id === trigger.id
                                ? {
                                    ...value,
                                    type: event.target.value === 'created' ? 'created' : 'property',
                                    propertyId:
                                      event.target.value === 'created' ? undefined : event.target.value,
                                  }
                                : value,
                            ),
                          })
                        }
                      >
                        <option value="created">{mt('Record created', '记录新增')}</option>
                        <option value="title">{mt('Title changed', '名称变化')}</option>
                        {owner
                          .database!.columns.filter((column) => !isReadOnlyProperty(column))
                          .map((column) => (
                            <option key={column.id} value={column.id}>
                              {mt(`${column.name} changed`, `${column.name}变化`)}
                            </option>
                          ))}
                      </AppSelect>
                      <IconButton
                        label={mt('Delete trigger condition', '删除触发条件')}
                        onClick={() =>
                          change({ triggers: draft.triggers.filter((value) => value.id !== trigger.id) })
                        }
                      >
                        <Trash2 size={14} />
                      </IconButton>
                    </div>
                  ))}
                  <button
                    className="text-button"
                    onClick={() =>
                      change({
                        triggers: [
                          ...draft.triggers,
                          { id: crypto.randomUUID(), type: 'property', propertyId: 'title' },
                        ],
                      })
                    }
                  >
                    <Plus size={13} />
                    {mt('Add trigger condition', '添加触发条件')}
                  </button>
                  {draft.triggerMode === 'all' && <p className="action-hint">{mt('Conditions must occur within about 3 seconds of each other.', '各条件需在约 3 秒内发生。')}</p>}
                </div>
                <details className="action-filter">
                  <summary>{mt('Only run for records that match', '只对满足条件的记录执行')}</summary>
                  <FilterEditor
                    database={owner.database!}
                    group={draft.filters || emptyFilters()}
                    onChange={(filters) => change({ filters })}
                  />
                  <label className="action-field">
                    {mt('Limit to view', '限定视图')}
                    <AppSelect
                      aria-label={mt('Automation view scope', '自动化限定视图')}
                      value={draft.viewId || ''}
                      onChange={(event) => change({ viewId: event.target.value || undefined })}
                    >
                      <option value="">{mt('Entire database', '整个数据库')}</option>
                      {getViews(owner.database!).map((view) => (
                        <option key={view.id} value={view.id}>
                          {viewDisplayName(view)}
                        </option>
                      ))}
                    </AppSelect>
                  </label>
                </details>
              </>
            )}
            <h4>{mt('Run', '执行')}</h4>
            <ActionEditor
              onBusyChange={(busy) => setPendingUploads((count) => count + (busy ? 1 : -1))}
              steps={draft.actions}
              onChange={(actions) => change({ actions })}
              pageId={draft.schedule ? owner.id : contextId || owner.id}
              databaseId={owner.id}
              automatic
            />
            {!draft.schedule && (
              <label className="action-field">
                {mt('Record used for preview', '预览使用的记录')}
                <AppSelect
                  aria-label={mt('Automation preview record', '自动化预览记录')}
                  value={contextId}
                  onChange={(event) => setContextId(event.target.value)}
                >
                  <option value="">{mt('Choose a record…', '选择记录…')}</option>
                  {rows.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.title || mt('Untitled', '无标题')}
                    </option>
                  ))}
                </AppSelect>
              </label>
            )}
            {(error || validation()) && (
              <p className="action-error" role="alert">
                {error || validation()}
              </p>
            )}
            {preview && <ActionPreview preview={preview} />}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={busy || pendingUploads > 0 || !!validation() || (!draft.schedule && !contextId)}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await retrySave();
                    setPreview(
                      await api('automation.preview', {
                        databaseId: owner.id,
                        automationId: draft.id,
                        pageId: draft.schedule ? owner.id : contextId,
                        rule: draft,
                      }),
                    );
                    setError('');
                  } catch (error) {
                    setError(String(error));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {mt('Preview actions', '预览动作')}
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={busy || pendingUploads > 0 || !!validation() || owner.locked}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await retrySave();
                    await api(
                      rules.some((rule) => rule.id === draft.id) ? 'automation.update' : 'automation.create',
                      { databaseId: owner.id, automationId: draft.id, rule: draft },
                    );
                    setDraft(null);
                    notify(mt('Automation saved', '自动化已保存'));
                  } catch (error) {
                    setError(String(error));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {mt('Save automation', '保存自动化')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
