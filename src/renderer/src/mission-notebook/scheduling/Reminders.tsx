import {AppSelect} from '../components/AppSelect';
import { useState } from 'react';
import { Bell, Pencil, Trash2, RotateCcw } from 'lucide-react';
import { useWorkspace } from '../store';
import { IconButton, Modal } from '../ui';
import { dateParts, localTimeZone, zonedDate } from '../../../../shared/mission-notebook/database/dateValue';
import { reminderDue, reminderTimeZone } from '../../../../shared/mission-notebook/scheduling/engine';
import type { Reminder } from '../../../../shared/mission-notebook/scheduling/types';
import { mt, useI18n } from '../i18nCatalog';

export function DateReminderField({
  pageId,
  propertyId,
  onManage,
}: {
  pageId: string;
  propertyId: string;
  onManage: () => void;
}) {
  useI18n();
  const { workspace, runCommand, setModal, notify } = useWorkspace();
  const page = workspace!.pages.find((page) => page.id === pageId)!;
  if (!page) return null;
  const reminder = page.reminders?.find(
    (reminder) => reminder.propertyId === propertyId && !reminder.deletedAt,
  );
  const timed = !!dateParts(page.values[propertyId])?.start.includes('T');
  const options: [string, number, string][] = timed
    ? [
        [mt('On time', '准时'), 0, 'minutes'],
        [mt('5 minutes before', '提前 5 分钟'), 5, 'minutes'],
        [mt('15 minutes before', '提前 15 分钟'), 15, 'minutes'],
        [mt('30 minutes before', '提前 30 分钟'), 30, 'minutes'],
        [mt('1 hour before', '提前 1 小时'), 60, 'minutes'],
        [mt('1 day before', '提前 1 天'), 1, 'days'],
      ]
    : [
        [mt('Same day at 09:00', '当天 09:00'), 0, 'days'],
        [mt('1 day before', '提前 1 天'), 1, 'days'],
        [mt('2 days before', '提前 2 天'), 2, 'days'],
        [mt('1 week before', '提前 1 周'), 7, 'days'],
      ];
  const defaultZone = dateParts(page.values[propertyId])?.timeZone || localTimeZone();
  const standard =
    (!reminder?.timeZone || reminder.timeZone === defaultZone) &&
    (timed || !reminder?.dayTime || reminder.dayTime === '09:00');
  const value = reminder?.enabled
    ? `${reminder.offset ? reminder.unit || 'minutes' : timed ? 'minutes' : 'days'}:${reminder.offset || 0}`
    : 'none';
  return (
    <div className="date-reminder-field">
      <label>
        <Bell size={14} />
        <span>{mt('Reminder', '提醒')}</span>
        <AppSelect
          aria-label={mt('Date reminder', '日期提醒')}
          value={
            (standard && options.some(([, n, unit]) => `${unit}:${n}` === value)) || value === 'none'
              ? value
              : 'custom'
          }
          onChange={async (event) => {
            if (event.target.value === 'custom') {
              onManage();
              setModal({ type: 'reminder', pageId });
              return;
            }
            try {
              if (event.target.value === 'none') {
                if (reminder)
                  await runCommand('reminder.update', {
                    pageId,
                    reminderId: reminder.id,
                    changes: { enabled: false },
                  });
              } else {
                const [unit, offset] = event.target.value.split(':');
                const changes = {
                  enabled: true,
                  propertyId,
                  unit,
                  offset: Number(offset),
                  dayTime: '09:00',
                  timeZone: undefined,
                };
                await runCommand(reminder ? 'reminder.update' : 'reminder.add', {
                  pageId,
                  reminderId: reminder?.id,
                  changes,
                });
              }
            } catch (error) {
              notify(String(error));
            }
          }}
        >
          <option value="none">{mt('None', '无')}</option>
          {options.map(([name, n, unit]) => (
            <option key={`${unit}:${n}`} value={`${unit}:${n}`}>
              {name}
            </option>
          ))}
          <option value="custom">{mt('Custom…', '自定义…')}</option>
        </AppSelect>
      </label>
      {reminder?.enabled && !reminderDue(page, reminder, workspace!) && (
        <small>{mt('Takes effect after a date is filled in; template reminders follow new pages.', '填写日期后生效；模板中的提醒随新页面创建。')}</small>
      )}
    </div>
  );
}
export function ReminderDialog() {
  useI18n();
  const { workspace, modal, setModal, runCommand, notify } = useWorkspace();
  const page = workspace!.pages.find((page) => page.id === modal?.pageId)!;
  const columns =
    workspace!.pages
      .find((parent) => parent.id === page?.parentId)
      ?.database?.columns.filter((column) => column.type === 'date') || [];
  const fresh = () => ({
    text: '',
    mode: 'at',
    at: zonedDate(new Date(Date.now() + 3600000).toISOString(), localTimeZone())
      .toPlainDateTime()
      .toString({ smallestUnit: 'minute' }),
    propertyId: columns[0]?.id || '',
    offset: 0,
    unit: 'minutes',
    dayTime: '09:00',
    timeZone: localTimeZone(),
  });
  const [draft, setDraft] = useState(fresh),
    [editing, setEditing] = useState<string | null>(null),
    [deleted, setDeleted] = useState(false);
  if (!page) return null;
  const update = (value: Partial<typeof draft>) => setDraft({ ...draft, ...value });
  const action = async (method: string, params: Record<string, unknown>) => {
    try {
      return await runCommand(method, { pageId: page.id, ...params });
    } catch (error) {
      notify(String(error));
      return null;
    }
  };
  const edit = (reminder: Reminder) => {
    setEditing(reminder.id);
    setDraft({
      ...fresh(),
      ...reminder,
      text: reminder.text || '',
      mode: reminder.propertyId ? 'property' : 'at',
      at: reminder.at
        ? zonedDate(reminder.at, reminder.timeZone || localTimeZone())
            .toPlainDateTime()
            .toString({ smallestUnit: 'minute' })
        : fresh().at,
      propertyId: reminder.propertyId || columns[0]?.id || '',
      unit: reminder.unit || 'minutes',
      offset: reminder.offset || 0,
      timeZone: reminder.propertyId ? reminder.timeZone || '' : reminder.timeZone || localTimeZone(),
    });
  };
  return (
    <Modal
      title={mt(`Reminders · ${page.title || 'Untitled'}`, `提醒 · ${page.title || '无标题'}`)}
      onClose={() => setModal(null)}
      className="reminder-dialog"
    >
      <div className="modal-body">
        <div className="reminder-list">
          {(page.reminders || [])
            .filter((item) => (deleted ? !!item.deletedAt : !item.deletedAt))
            .map((reminder) => {
              const due = reminderDue(page, reminder, workspace!),
                runtime = workspace!.scheduler?.reminders[reminder.id];
              return (
                <div className="reminder-row" key={reminder.id}>
                  <Bell size={15} />
                  <div>
                    <strong>{reminder.text || mt('Page reminder', '页面提醒')}</strong>
                    <small>
                      {reminder.propertyId
                        ? mt(`Follows "${columns.find((column) => column.id === reminder.propertyId)?.name || 'Removed property'}"`, `跟随「${columns.find((column) => column.id === reminder.propertyId)?.name || '已移除的属性'}」`)
                        : mt('Fixed time', '固定时间')}{' '}
                      ·{' '}
                      {!reminder.enabled
                        ? mt('Disabled', '已停用')
                        : runtime?.key === due && runtime.deliveredAt
                          ? mt('Delivered', '已提醒')
                          : due
                            ? zonedDate(
                                (runtime?.key === due && runtime.snoozedUntil) || due,
                                reminderTimeZone(page, reminder),
                              )
                                .toPlainDateTime()
                                .toString({ smallestUnit: 'minute' })
                                .replace('T', ' ') +
                              ' ' +
                              reminderTimeZone(page, reminder)
                            : mt('Waiting for a date', '等待日期')}
                    </small>
                  </div>
                  {reminder.deletedAt ? (
                    <IconButton
                      label={mt('Restore reminder', '恢复提醒')}
                      onClick={() => void action('reminder.restore', { reminderId: reminder.id })}
                    >
                      <RotateCcw size={14} />
                    </IconButton>
                  ) : (
                    <>
                      <input
                        type="checkbox"
                        aria-label={mt(`Enable ${reminder.text || 'page reminder'}`, `启用 ${reminder.text || '页面提醒'}`)}
                        checked={reminder.enabled}
                        onChange={(event) =>
                          void action('reminder.update', {
                            reminderId: reminder.id,
                            changes: { enabled: event.target.checked },
                          })
                        }
                      />
                      <IconButton label={mt('Edit reminder', '编辑提醒')} onClick={() => edit(reminder)}>
                        <Pencil size={14} />
                      </IconButton>
                      <IconButton
                        label={mt('Delete reminder', '删除提醒')}
                        onClick={async () => {
                          if (await action('reminder.delete', { reminderId: reminder.id }))
                            notify(mt('Reminder deleted', '提醒已删除'), () => {
                              void action('reminder.restore', { reminderId: reminder.id });
                            });
                        }}
                      >
                        <Trash2 size={14} />
                      </IconButton>
                    </>
                  )}
                </div>
              );
            })}
        </div>
        <button className="text-button" onClick={() => setDeleted(!deleted)}>
          {deleted ? mt('View current reminders', '查看当前提醒') : mt('View deleted reminders', '查看已删除提醒')}
        </button>
        <form
          className="reminder-form"
          onSubmit={async (event) => {
            event.preventDefault();
            const changes = {
              ...(editing ? {} : { enabled: true }),
              text: draft.text,
              timeZone: draft.timeZone,
              ...(draft.mode === 'at'
                ? { at: draft.at }
                : {
                    propertyId: draft.propertyId,
                    offset: draft.offset,
                    unit: draft.unit,
                    dayTime: draft.dayTime,
                  }),
            };
            if (await action(editing ? 'reminder.update' : 'reminder.add', { reminderId: editing, changes })) {
              setEditing(null);
              setDraft(fresh());
              notify(mt('Reminder saved', '提醒已保存'));
            }
          }}
        >
          <h4>{editing ? mt('Edit reminder', '编辑提醒') : mt('Add reminder', '添加提醒')}</h4>
          <label className="field-label">
            {mt('Reminder text', '提醒内容')}
            <input
              aria-label={mt('Reminder text', '提醒内容')}
              value={draft.text}
              placeholder={mt('Time to look at this note', '该查看这页笔记了')}
              onChange={(event) => update({ text: event.target.value })}
            />
          </label>
          <label className="field-label">
            {mt('Reminder type', '提醒方式')}
            <AppSelect
              aria-label={mt('Reminder type', '提醒方式')}
              value={draft.mode}
              onChange={(event) =>
                update({
                  mode: event.target.value,
                  timeZone: event.target.value === 'property' ? '' : draft.timeZone || localTimeZone(),
                })
              }
            >
              <option value="at">{mt('Fixed time', '固定时间')}</option>
              {!!columns.length && <option value="property">{mt('Follow a date property', '跟随日期属性')}</option>}
            </AppSelect>
          </label>
          {draft.mode === 'at' ? (
            <label className="field-label">
              {mt('Reminder time', '提醒时间')}
              <input
                type="datetime-local"
                aria-label={mt('Reminder time', '提醒时间')}
                required
                value={draft.at}
                onChange={(event) => update({ at: event.target.value })}
              />
            </label>
          ) : (
            <>
              <label className="field-label">
                {mt('Date property', '日期属性')}
                <AppSelect
                  aria-label={mt('Reminder date property', '提醒日期属性')}
                  value={draft.propertyId}
                  onChange={(event) => update({ propertyId: event.target.value })}
                >
                  {columns.map((column) => (
                    <option key={column.id} value={column.id}>
                      {column.name}
                    </option>
                  ))}
                </AppSelect>
              </label>
              <div className="schedule-field-row">
                <label className="field-label">
                  {mt('Lead time', '提前量')}
                  <input
                    type="number"
                    aria-label={mt('Reminder lead time', '提醒提前量')}
                    value={draft.offset}
                    onChange={(event) => update({ offset: Number(event.target.value) })}
                  />
                </label>
                <label className="field-label">
                  {mt('Unit', '单位')}
                  <AppSelect
                    aria-label={mt('Reminder lead unit', '提醒提前单位')}
                    value={draft.unit}
                    onChange={(event) => update({ unit: event.target.value })}
                  >
                    <option value="minutes">{mt('Minutes', '分钟')}</option>
                    <option value="days">{mt('Calendar days', '日历天')}</option>
                  </AppSelect>
                </label>
              </div>
              <label className="field-label">
                {mt('When no time is set', '未包含时间时')}
                <input
                  type="time"
                  aria-label={mt('All-day reminder time', '全天提醒时间')}
                  value={draft.dayTime}
                  onChange={(event) => update({ dayTime: event.target.value })}
                />
                <small>{mt('A negative lead time means after the date.', '负的提前量表示日期之后。')}</small>
              </label>
            </>
          )}
          <label className="field-label">
            {mt('Time zone', '时区')}
            <AppSelect
              aria-label={mt('Reminder time zone', '提醒时区')}
              value={draft.timeZone}
              onChange={(event) => update({ timeZone: event.target.value })}
            >
              {draft.mode === 'property' && <option value="">{mt('Follow the date property', '跟随日期属性')}</option>}
              {[...new Set([draft.timeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])]
                .filter(Boolean)
                .map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                  </option>
                ))}
            </AppSelect>
          </label>
          <div className="modal-actions">
            {editing && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setEditing(null);
                  setDraft(fresh());
                }}
              >
                {mt('Cancel edit', '取消编辑')}
              </button>
            )}
            <button className="primary-button">{mt('Save reminder', '保存提醒')}</button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
