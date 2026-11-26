import { EventSummary } from '../../components/EventSummary';
import { interfaceLanguage, useI18n } from '../../../i18n';
import { missionLocale } from '../../i18nCatalog';
import { eventPresenter, eventDescription, eventValue } from '../../../../../shared/mission-notebook/scheduling/presentation';
import { AppSelect } from '../../components/AppSelect';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isOsWindowHidden } from '../../../chat/surfaceMotion';
import { AppearanceTheme, recordAppearanceStyle } from '../../appearance';
import { conditionalColor } from '../../../../../shared/mission-notebook/database/model';
import { conditionalColorStyle } from '../conditionalColors';
import { TimeGrid } from './TimeGrid';
import { WindowedCards } from './WindowedCards';
import { DateInput } from '../DateInput';
import { CalendarCheck, ChevronLeft, ChevronRight, Plus, SlidersHorizontal } from 'lucide-react';
import { isMissionSurfaceActive } from '../../presentation';
import { useWorkspace } from '../../store';
import { IconButton } from '../../ui';
import { readProperty } from '../../../../../shared/mission-notebook/model';
import { visibleColumns } from '../../../../../shared/mission-notebook/database/model';
import {
  dateKey,
  navigateViewDate,
  parseDay,
  planProjection,
  moveScheduledRecord,
  isHourlyPlan,
  isDayPlan,
  planModes,
} from '../../../../../shared/mission-notebook/database/dates';
import { defaultTemplateId } from '../../../../../shared/mission-notebook/database/templatesModel';
import { subItemDisplay } from '../../../../../shared/mission-notebook/database/model';
import { SubitemPreview } from '../RecordTitle';
import type { Page, DatabaseView } from '../../../../../shared/mission-notebook/types';
import type { ViewProps } from '../../../../../shared/mission-notebook/database/views/types';
import { isTaskDatabase } from '../../planning/taskDatabase';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);
const planModeLabels: Record<string, [string, string]> = {
  week: ['Week plan', '周计划'],
  day: ['Day plan', '日计划'],
  agenda: ['Agenda', '议程'],
  hourWeek: ['Week schedule', '周时间表'],
  hourDay: ['Day schedule', '日时间表'],
};
const planModeLabel = (mode: string) => {
  const entry = planModeLabels[mode];
  return entry ? mt(entry[0], entry[1]) : (planModes as Record<string, string>)[mode] ?? mode;
};

export function PlanView({ page, view, rows, updateView, openRow, addRow }: ViewProps) {
  useI18n();
  const theme = useContext(AppearanceTheme);
  const { workspace, patch, create, setModal, setPageMenu } = useWorkspace();
  const rootRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => {
      if (
        isOsWindowHidden() ||
        (typeof document !== 'undefined' && document.documentElement.dataset.windowHidden === 'true') ||
        !isMissionSurfaceActive(rootRef.current)
      ) {
        return;
      }
      setNow(new Date());
    }, 60000);
    return () => clearInterval(timer);
  }, []);
  const plan = useMemo(() => planProjection(page, view, rows, now), [page, view, rows, now]);
  const describe = useMemo(() => eventPresenter(workspace!, page, view, now),
    [workspace, page, view, now]);
  const dates = page.database!.columns.filter(isDateProperty);
  const mode = view.planMode || 'week';
  const hasBacklog = view.planShowBacklog ?? (plan.unscheduled.length > 0 || plan.overdue.length > 0);
  const days = mode === 'agenda' ? plan.days.filter((day) => day.records.length) : plan.days;
  const today = dateKey(now);
  const displayed = visibleColumns(page.database!, view).filter(
    (column) => ![plan.dateProperty?.id, plan.endProperty?.id, plan.doneProperty?.id].includes(column.id),
  );
  const recordsById = useMemo(() => new Map(rows.map(row => [row.id, row])), [rows]);
  const laneRows = useMemo(() => {
    const mapped = new Map<string[], Page[]>();
    for (const ids of [plan.unscheduled, ...plan.days.map(day => day.records)])
      mapped.set(ids, ids.map(id => recordsById.get(id)!));
    return mapped;
  }, [plan, recordsById]);
  const record = (id: string) => recordsById.get(id)!;
  const cardLayoutKey = JSON.stringify([displayed, view.planMode, view.subItemDisplay, page.database!.subItems]);
  const readonlyDates =
    plan.dateProperty?.type !== 'date' || (!!plan.endProperty && plan.endProperty.type !== 'date');
  const setDate = (id: string, date: string, grabbedDate?: string) => {
    const row = record(id);
    if (!row || readonlyDates || row.locked || page.locked || !plan.dateProperty) return;
    patch(id, {
      values: moveScheduledRecord(row, plan.dateProperty.id, plan.endProperty?.id, date, grabbedDate),
    });
  };
  const add = (date: string) => {
    if (readonlyDates) return;
    if (isTaskDatabase(page.database) && window.native?.hostCall) {
      const parentDoc = page.parentId
        ? workspace!.pages.find((p) => p.id === page.parentId && !p.trashedAt && !p.database)
        : undefined;
      setModal({
        type: 'page-task-composer',
        pageId: parentDoc ? parentDoc.id : page.id,
        databaseId: page.id,
        ...(date ? { initialOnceDate: date } : {}),
      });
      return;
    }
    const row = create(
      { parentId: page.id, values: plan.dateProperty ? { [plan.dateProperty.id]: date } : {} },
      false,
      defaultTemplateId(page.database!, view),
    );
    openRow(row.id);
  };
  const complete = (row: Page, done: boolean) => {
    if (!plan.doneProperty || page.locked || row.locked) return;
    patch(row.id, {
      values: {
        ...row.values,
        [plan.doneProperty.id]:
          plan.doneProperty.type === 'checkbox'
            ? done
            : done
              ? plan.doneValue
              : plan.doneProperty.type === 'status'
                ? defaultStatus(plan.doneProperty)
                : plan.doneProperty.options?.find((value) => value !== plan.doneValue) || '',
      },
    });
  };
  const card = (row: Page, date = '') => (
    <div
      className={`plan-card ${plan.isDone(row) ? 'completed' : ''}`}
      style={{
        ...recordAppearanceStyle(row, theme, workspace!.settings.appearance),
        ...conditionalColorStyle(conditionalColor(row, view, page.database!, workspace!.pages), theme),
      }}
      key={row.id}
      data-record-id={row.id}
      draggable={!readonlyDates && !page.locked && !row.locked}
      onContextMenu={(event) => {
        event.preventDefault();
        setPageMenu({ id: row.id, x: event.clientX, y: event.clientY });
      }}
      onDragStart={(event) => {
        event.dataTransfer.setData('application/x-mini-row', row.id);
        event.dataTransfer.setData('application/x-mini-date', date);
      }}
    >
      <div className="plan-card-title">
        {plan.doneProperty && (
          <input
            type="checkbox"
            aria-label={mt(`Mark ${row.title || 'Untitled'} as complete`, `完成 ${row.title || '无标题'}`)}
            checked={plan.isDone(row)}
            disabled={page.locked || row.locked}
            onChange={(event) => complete(row, event.target.checked)}
          />
        )}
        <button onClick={() => openRow(row.id)} title={eventDescription(describe(row))}>
          <EventSummary info={describe(row)} showWhen={false} />
        </button>
      </div>
      {displayed.length > 0 && (
        <div className="plan-card-properties">
          {displayed.map((column) => {
            const value = readProperty(row, column, workspace!.pages);
            return value === '' || value === false || (Array.isArray(value) && !value.length) ? null : (
              <span key={column.id} title={column.name}>
                {eventValue(value, workspace!.pages)}
              </span>
            );
          })}
        </div>
      )}
      {page.database!.subItems && subItemDisplay(view) === 'card' && (
        <SubitemPreview row={row} onOpen={openRow} />
      )}
      {plan.dateProperty && (
        <div className="plan-card-date" draggable={false}
          onPointerDown={(event) => event.stopPropagation()}
          onDragStart={(event) => { event.preventDefault(); event.stopPropagation(); }}>
          <DateInput
            compact
            pageId={row.id}
            propertyId={plan.dateProperty.id}
            label={mt(`Planned date for ${row.title || 'Untitled'}`, `${row.title || '无标题'} 的计划日期`)}
            value={propertyDateValue(row, plan.dateProperty)}
            disabled={readonlyDates || page.locked || row.locked}
            onChange={(value) => patch(row.id, { values: { ...row.values, [plan.dateProperty!.id]: value } })}
          />
        </div>
      )}
    </div>
  );
  const lane = (date: string, title: string, ids: string[], extra = '') => (
    <section
      className={`plan-lane ${date === today ? 'today' : ''} ${extra}`}
      key={date || extra}
      data-date={date}
      onDragOver={(event) => {
        if (!readonlyDates && !page.locked && event.dataTransfer.types.includes('application/x-mini-row')) {
          event.preventDefault();
          event.currentTarget.classList.add('drag-over');
        }
      }}
      onDragLeave={(event) => event.currentTarget.classList.remove('drag-over')}
      onDrop={(event) => {
        event.preventDefault();
        event.currentTarget.classList.remove('drag-over');
        setDate(
          event.dataTransfer.getData('application/x-mini-row'),
          date,
          event.dataTransfer.getData('application/x-mini-date'),
        );
      }}
    >
      <header>
        <span>{title}</span>
        <small>{ids.length}</small>
        <IconButton
          label={mt(`Add a plan on ${date || 'Unscheduled'}`, `在 ${date || '未排期'} 添加计划`)}
          disabled={page.locked}
          onClick={() => add(date)}
        >
          <Plus size={14} />
        </IconButton>
      </header>
      <WindowedCards rows={laneRows.get(ids)!} enabled={ids.length > 60} className="plan-lane-cards"
        layoutKey={cardLayoutKey} estimatedHeight={150} footer={null}>
        {row => card(row, date)}
      </WindowedCards>
      <button className="plan-add" disabled={readonlyDates || page.locked} onClick={() => add(date)}>
        <Plus size={13} />
        {mt('New plan', '新建计划')}
      </button>
    </section>
  );
  if (!plan.dateProperty)
    return (
      <div className="empty-state">
        <CalendarCheck size={32} />
        <h3>{mt('Add a date property for planning', '为计划添加日期属性')}</h3>
        <p>{mt('Plan tasks by day or week, and drag cards to reschedule.', '按日或按周安排任务，拖动卡片即可调整排期。')}</p>
        <button
          className="primary-button"
          disabled={page.locked}
          onClick={() =>
            patch(page.id, {
              database: {
                ...page.database!,
                columns: [
                  ...page.database!.columns,
                  { id: crypto.randomUUID(), name: mt('Planned date', '计划日期'), type: 'date' },
                ],
              },
            })
          }
        >
          {mt('Add planned date', '添加计划日期')}
        </button>
      </div>
    );
  return (
    <div ref={rootRef} className={`plan-view plan-${mode}`}>
      <div className="plan-controls">
        <strong>
          {plan.from}
          {!isDayPlan(view) && ` — ${plan.to}`}
        </strong>
        <details className="schedule-fields">
          <summary>
            <SlidersHorizontal size={14} /> {mt('Date properties', '日期属性')}
          </summary>
          <div>
            <AppSelect
              aria-label={mt('Planned date property', '计划日期属性')}
              value={plan.dateProperty.id}
              onChange={(event) => updateView({ calendarBy: event.target.value })}
            >
              {dates.map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name}
                </option>
              ))}
            </AppSelect>
            {dates.length > 1 && (
              <AppSelect
                aria-label={mt('Plan end date', '计划结束日期')}
                value={plan.endProperty?.id || ''}
                onChange={(event) => updateView({ timelineEnd: event.target.value })}
              >
                <option value="">{mt('Same date range', '同一日期范围')}</option>
                {dates
                  .filter((column) => column.id !== plan.dateProperty!.id)
                  .map((column) => (
                    <option key={column.id} value={column.id}>
                      {column.name}
                    </option>
                  ))}
              </AppSelect>
            )}
          </div>
        </details>
        <AppSelect
          aria-label={mt('Plan layout', '计划布局')}
          value={mode}
          onChange={(event) => updateView({ planMode: event.target.value as DatabaseView['planMode'] })}
        >
          {Object.keys(planModes).map((mode) => (
            <option key={mode} value={mode}>
              {planModeLabel(mode)}
            </option>
          ))}
        </AppSelect>
        <label className="plan-hide-completed">
          <input
            type="checkbox"
            checked={!!view.planHideCompleted}
            onChange={(event) => updateView({ planHideCompleted: event.target.checked })}
          />
          {mt('Hide completed', '隐藏已完成')}
        </label>
        <button className="text-button" onClick={() => updateView(navigateViewDate(view, 'today'))}>
          {mt('Today', '今天')}
        </button>
        <IconButton label={mt('Previous plan period', '上一计划周期')} onClick={() => updateView(navigateViewDate(view, 'previous'))}>
          <ChevronLeft size={16} />
        </IconButton>
        <IconButton label={mt('Next plan period', '下一计划周期')} onClick={() => updateView(navigateViewDate(view, 'next'))}>
          <ChevronRight size={16} />
        </IconButton>
      </div>
      <div className="plan-summary">
        <CalendarCheck size={14} />
        <span>
          {mt(`${rows.length} plans · ${plan.completed} completed`, `${rows.length} 项计划 · 已完成 ${plan.completed} 项`)}
        </span>
        {plan.overdue.length > 0 && <span className="plan-overdue-count">{mt(`${plan.overdue.length} overdue`, `${plan.overdue.length} 项逾期`)}</span>}
        <button
          className="plan-backlog-toggle"
          aria-expanded={hasBacklog}
          onClick={() => updateView({ planShowBacklog: !hasBacklog })}
        >
          {mt(`Unscheduled ${plan.unscheduled.length}`, `未排期 ${plan.unscheduled.length}`)}
        </button>
      </div>
      <div className="plan-body">
        {hasBacklog && (
          <aside className="plan-backlog">
            {lane('', mt('Unscheduled', '未排期'), plan.unscheduled, 'unscheduled')}
            {plan.overdue.length > 0 && (
              <section className="plan-overdue">
                <header>
                  {mt('Overdue', '逾期')} <small>{plan.overdue.length}</small>
                </header>
                {plan.overdue.map((id) => card(record(id)))}
              </section>
            )}
          </aside>
        )}
        {isHourlyPlan(view) ? (
          <TimeGrid
            now={now}
            page={page}
            view={view}
            rows={plan.rows}
            openRow={openRow}
            addRow={addRow}
            updateView={updateView}
            isDone={plan.isDone}
            complete={plan.doneProperty ? complete : undefined}
          />
        ) : (
          <div className="plan-schedule">
            {!days.length && (
              <div className="plan-agenda-empty">
                <CalendarCheck size={22} />
                <span>{mt('No plans in this period yet', '这一周期还没有计划')}</span>
                <button
                  className="text-button"
                  onClick={() => add(plan.from)}
                  disabled={readonlyDates || page.locked}
                >
                  <Plus size={14} /> {mt('Add plan', '添加计划')}
                </button>
              </div>
            )}
            {days.map((day) => {
              const date = parseDay(day.date)!;
              const weekday = new Intl.DateTimeFormat(missionLocale(), { weekday: 'short' }).format(date);
              return lane(day.date, `${weekday} ${date.getMonth() + 1}/${date.getDate()}`, day.records);
            })}
          </div>
        )}
      </div>
    </div>
  );
}
import { defaultStatus, isDateProperty, propertyDateValue } from '../../../../../shared/mission-notebook/database/propertySchema';
