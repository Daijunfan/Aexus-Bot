import { EventSummary } from './EventSummary';
import { mt, missionLocale, useI18n } from '../i18nCatalog';
import { eventDescription, eventPresenter, eventValue } from '../../../../shared/mission-notebook/scheduling/presentation';
import {AppSelect} from './AppSelect';
import { isDateProperty } from '../../../../shared/mission-notebook/database/propertySchema';
import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AppearanceTheme, recordAppearanceStyle } from '../appearance';
import { CalendarDays, ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import { readProperty } from '../../../../shared/mission-notebook/model';
import { visibleColumns, subItemDisplay, conditionalColor } from '../../../../shared/mission-notebook/database/model';
import { conditionalColorStyle } from '../database/conditionalColors';
import {
  dateKey,
  navigateViewDate,
  viewPeriod,
  calendarWeeks,
  calendarVisibleSlots,
  scheduleFields,
  scheduledRange,
  moveScheduledRecord,
  parseDay,
} from '../../../../shared/mission-notebook/database/dates';
import { dateText } from '../../../../shared/mission-notebook/database/dateValue';
import { defaultTemplateId } from '../../../../shared/mission-notebook/database/templatesModel';
import { SubitemPreview } from '../database/RecordTitle';
import { useWorkspace } from '../store';
import { IconButton, PageIcon, Popover } from '../ui';
import type { Page, DatabaseView } from '../../../../shared/mission-notebook/types';
import { isTaskDatabase } from '../planning/taskDatabase';

export { dateKey } from '../../../../shared/mission-notebook/database/dates';
export function CalendarView({
  page,
  rows,
  view,
  onViewChange,
  openRow,
}: {
  page: Page;
  rows: Page[];
  view?: DatabaseView;
  onViewChange?: (changes: Partial<DatabaseView>) => void;
  openRow?: (id: string) => void;
}) {
  useI18n();
  const { patch, create, setPeekId, setModal, setPageMenu, workspace } = useWorkspace();
  const theme = useContext(AppearanceTheme);
  const [localView, setLocalView] = useState<DatabaseView>({
    id: 'calendar',
    name: mt('Calendar', '日历'),
    type: 'calendar',
  });
  const [dropDate, setDropDate] = useState('');
  const [dayPanel, setDayPanel] = useState<{ date: string; x: number; y: number } | null>(null);
  const [unplannedOpen, setUnplannedOpen] = useState(false);
  const [unplannedLimit, setUnplannedLimit] = useState(80);
  const calendar = useRef<HTMLDivElement>(null);
  const currentView = view || localView;
  const changeView = (changes: Partial<DatabaseView>) =>
    onViewChange ? onViewChange(changes) : setLocalView({ ...currentView, ...changes });
  const month = viewPeriod(currentView).anchor;
  const readOnly = page.locked;
  const week = currentView.calendarMode === 'week';
  const open = openRow || setPeekId;
  const db = page.database!;
  const dates = db.columns.filter(isDateProperty);
  const { start: dateProperty, end: endProperty } = scheduleFields(page, currentView);
  const displayed = visibleColumns(db, currentView).filter(
    (column) =>
      column.id !== dateProperty?.id &&
      column.id !== endProperty?.id &&
      !(column.system === 'subItems' && db.subItems && subItemDisplay(currentView) === 'card'),
  );
  const weeks = useMemo(() => calendarWeeks(page, currentView, rows), [page, currentView, rows]);
  const describe = eventPresenter(workspace!, page, currentView);
  const byId = useMemo(() => new Map(rows.map(row => [row.id, row])), [rows]);
  const ranges = useMemo(() => new Map(rows.map((row) => [row.id, scheduledRange(row, dateProperty, endProperty)])),
    [rows, dateProperty, endProperty]);
  const readonlyDates = dateProperty?.type !== 'date' || (!!endProperty && endProperty.type !== 'date');
  const today = dateKey(new Date());
  const dayRows = useMemo(() => dayPanel
    ? rows.filter((row) => {
        const range = ranges.get(row.id)!;
        return range.start && range.start <= dayPanel.date && range.end >= dayPanel.date;
      })
    : [], [rows, ranges, dayPanel?.date]);
  const unplanned = useMemo(() => rows.filter((row) => !ranges.get(row.id)?.start), [rows, ranges]);
  const dayPanelLabel = dayPanel
    ? new Intl.DateTimeFormat(missionLocale(), { month: 'short', day: 'numeric', weekday: 'short' })
        .format(parseDay(dayPanel.date) || new Date(dayPanel.date))
    : '';
  useEffect(() => {
    const showDay = (event: Event) => {
      const { pageId, viewId, date, visible } = (event as CustomEvent).detail;
      if (visible === false && (!pageId || pageId === page.id)) { setDayPanel(null); return; }
      if (pageId !== page.id || (viewId && viewId !== currentView.id)) return;
      const cell = calendar.current?.querySelector<HTMLElement>(`[data-date="${CSS.escape(date)}"]`);
      const rect = (cell || calendar.current)?.getBoundingClientRect();
      if (rect) setDayPanel({ date, x: rect.left, y: cell ? rect.top + 28 : rect.top });
    };
    window.addEventListener('mini:calendar-day', showDay);
    return () => window.removeEventListener('mini:calendar-day', showDay);
  }, [page.id, currentView.id]);
  const add = (date = '') => {
    if (readOnly || readonlyDates) return;
    if (isTaskDatabase(db) && window.native?.hostCall) {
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
      { parentId: page.id, values: dateProperty ? { [dateProperty.id]: date } : {} },
      false,
      defaultTemplateId(db, currentView),
    );
    open(row.id);
  };
  const drag = (event: React.DragEvent, row: Page, date = '') => {
    event.dataTransfer.setData('application/x-mini-row', row.id);
    event.dataTransfer.setData('application/x-mini-date', date);
  };
  const drop = (event: React.DragEvent, date: string) => {
    event.preventDefault();
    event.stopPropagation();
    setDropDate('');
    const row = rows.find((row) => row.id === event.dataTransfer.getData('application/x-mini-row'));
    if (row && dateProperty && !readonlyDates && !page.locked && !row.locked)
      patch(row.id, {
        values: moveScheduledRecord(
          row,
          dateProperty.id,
          endProperty?.id,
          date,
          event.dataTransfer.getData('application/x-mini-date'),
        ),
      });
  };
  if (!dateProperty)
    return (
      <div className="empty-state">
        <CalendarDays size={30} />
        <h3>{mt('Add a date property to this database', '为数据库添加一个日期属性')}</h3>
        <p>{mt('The calendar shows records by their date property.', '日历会按照日期属性来展示记录。')}</p>
        <button
          className="primary-button"
          disabled={page.locked}
          onClick={() =>
            patch(page.id, {
              database: {
                ...db,
                columns: [...db.columns, { id: crypto.randomUUID(), name: mt('Date', '日期'), type: 'date' }],
              },
            })
          }
        >
          {mt('Add date property', '添加日期属性')}
        </button>
      </div>
    );
  const properties = (row: Page, labels = true) =>
    displayed.flatMap((column) => {
      const value = readProperty(row, column, workspace!.pages);
      const text = isDateProperty(column) ? dateText(value) : eventValue(value, workspace!.pages);
      return text && text !== describe(row).owner && text !== describe(row).status
        ? [labels ? mt(`${column.name}: ${text}`, `${column.name}：${text}`) : text]
        : [];
    });
  const eventContent = (row: Page, before = false, after = false, detailed = false) =>
    <EventSummary detailed={detailed} info={{ ...describe(row), title: `${before ? '← ' : ''}${row.title || mt('Untitled', '无标题')}${after ? ' →' : ''}` }} />;
  return (
    <div className="calendar-view" ref={calendar}>
      <div className="calendar-controls">
        <strong>
          {mt(`${month.toLocaleDateString('en-US', { month: 'long' })} ${month.getFullYear()}`,
            `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`)}
        </strong>
        <AppSelect
          aria-label={mt('Calendar date property', '日历日期属性')}
          value={dateProperty.id}
          onChange={(event) => changeView({ calendarBy: event.target.value })}
        >
          {dates.map((column) => (
            <option key={column.id} value={column.id}>
              {column.name}
            </option>
          ))}
        </AppSelect>
        {dates.length > 1 && (
          <AppSelect
            aria-label={mt('Calendar end date', '日历结束日期')}
            title={mt('End date property', '结束日期属性')}
            value={endProperty?.id || ''}
            onChange={(event) => changeView({ timelineEnd: event.target.value })}
          >
            <option value="">{mt('End date from start property', '开始属性中的结束日期')}</option>
            {dates
              .filter((column) => column.id !== dateProperty.id)
              .map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name}
                </option>
              ))}
          </AppSelect>
        )}
        <button className="text-button" onClick={() => changeView(navigateViewDate(currentView, 'today'))}>
          {mt('Today', '今天')}
        </button>
        <IconButton
          label={week ? mt('Previous week', '上一周') : mt('Previous month', '上个月')}
          onClick={() => changeView(navigateViewDate(currentView, 'previous'))}
        >
          <ChevronLeft size={16} />
        </IconButton>
        <IconButton
          label={week ? mt('Next week', '下一周') : mt('Next month', '下个月')}
          onClick={() => changeView(navigateViewDate(currentView, 'next'))}
        >
          <ChevronRight size={16} />
        </IconButton>
      </div>
      <div className="calendar-month-scroll" tabIndex={0} aria-label={mt('Calendar grid, horizontally scrollable', '日历网格，可横向滚动')}>
      <div className="calendar-weekdays">
        {mt('Mon,Tue,Wed,Thu,Fri,Sat,Sun', '周一,周二,周三,周四,周五,周六,周日').split(',').map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>
      <div
        className={`calendar-grid ranged-calendar ${week ? 'calendar-week' : ''}`}
        style={
          {
            '--calendar-visible-slots': calendarVisibleSlots,
            '--calendar-print-slots': Math.max(calendarVisibleSlots, ...weeks.map((item) => item.totalSlotCount)),
          } as CSSProperties
        }
      >
        {weeks.map((item) => (
          <div
            className="calendar-week-row"
            style={{ '--calendar-visible-slots': Math.min(calendarVisibleSlots, Math.max(1, item.totalSlotCount)) } as CSSProperties}
            key={item.dates[0]}
            onDragOver={(event) => {
              if (
                !readonlyDates &&
                !page.locked &&
                event.dataTransfer.types.includes('application/x-mini-row')
              ) {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                setDropDate(
                  item.dates[
                    Math.min(6, Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * 7)))
                  ],
                );
              }
            }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node)) return;
              setDropDate('');
            }}
            onDrop={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              drop(
                event,
                item.dates[
                  Math.min(6, Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * 7)))
                ],
              );
            }}
          >
            {item.dates.map((key) => {
              const day = parseDay(key)!;
              return (
                <div
                  className={`calendar-day ${day.getMonth() !== month.getMonth() ? 'outside-month' : ''} ${dropDate === key ? 'drag-over' : ''}`}
                  data-date={key}
                  key={key}
                  onDrop={(event) => drop(event, key)}
                >
                  <div className="calendar-day-top">
                    <span className={key === today ? 'today' : ''}>
                      {day.getDate() === 1
                        ? mt(`${day.toLocaleDateString('en-US', { month: 'short' })} 1`, `${day.getMonth() + 1}月1日`)
                        : day.getDate()}
                    </span>
                    <IconButton
                      label={mt(`New on ${key}`, `在 ${key} 新建`)}
                      disabled={readOnly || readonlyDates}
                      onClick={() => add(key)}
                    >
                      <Plus size={12} />
                    </IconButton>
                  </div>
                  {item.hiddenByDate[key].length > 0 && (
                    <button
                      className="calendar-more"
                      aria-label={mt(`View all events on ${key}, ${item.hiddenByDate[key].length} more`,
                        `查看 ${key} 的全部日程，另有 ${item.hiddenByDate[key].length} 项`)}
                      onClick={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        setDayPanel({ date: key, x: rect.left, y: rect.bottom + 4 });
                      }}
                    >
                      {mt(`${item.hiddenByDate[key].length} more`, `还有 ${item.hiddenByDate[key].length} 项`)}
                    </button>
                  )}
                </div>
              );
            })}
            <div className="calendar-events">
              {item.events.filter((segment) => window.native?.printMode || segment.slot < calendarVisibleSlots).map((segment) => {
                const row = byId.get(segment.id)!;
                const range = ranges.get(row.id)!;
                return (
                  <button
                    key={row.id}
                    className={`calendar-event ${segment.slot >= calendarVisibleSlots ? 'overflow-event' : ''} ${segment.continuedBefore ? 'continues-before' : ''} ${segment.continuedAfter ? 'continues-after' : ''}`}
                    data-calendar-id={row.id}
                    aria-label={mt(`${row.title || 'Untitled'} ${range.start} to ${range.end}`,
                      `${row.title || '无标题'} ${range.start} 至 ${range.end}`)}
                    style={{
                      ...recordAppearanceStyle(row, theme, workspace!.settings.appearance),
                      ...conditionalColorStyle(conditionalColor(row, currentView, db, workspace!.pages), theme),
                      gridColumn: `${segment.startColumn + 1} / span ${segment.span}`,
                      gridRow: segment.slot + 1,
                    }}
                    draggable={!readonlyDates && !page.locked && !row.locked}
                    onDragStart={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      const offset = Math.min(
                        segment.span - 1,
                        Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * segment.span)),
                      );
                      drag(event, row, item.dates[segment.startColumn + offset]);
                    }}
                    onClick={() => open(row.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setPageMenu({ id: row.id, x: event.clientX, y: event.clientY });
                    }}
                    title={eventDescription(describe(row))}
                  >
                    {eventContent(row, segment.continuedBefore, segment.continuedAfter)}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      </div>
      {dayPanel && (
        <Popover x={dayPanel.x} y={dayPanel.y} width={340} role="dialog" label={mt(`All events on ${dayPanelLabel}`, `${dayPanelLabel} 的全部日程`)} onClose={() => setDayPanel(null)}>
          <div className="calendar-day-panel">
            <header>
              <strong>{dayPanelLabel}</strong>
              <span>{mt(`${dayRows.length} event(s)`, `${dayRows.length} 项日程`)}</span>
              <IconButton label={mt("Close day's events", '关闭当天日程')} onClick={() => setDayPanel(null)}>
                <X size={15} />
              </IconButton>
            </header>
            <div className="calendar-day-list">
              {dayRows.map((row) => (
                <div className="calendar-day-item" key={row.id} style={{ ...recordAppearanceStyle(row, theme, workspace!.settings.appearance), ...conditionalColorStyle(conditionalColor(row, currentView, db, workspace!.pages), theme) }}>
                  <button
                    title={eventDescription(describe(row))}
                    onClick={() => {
                      setDayPanel(null);
                      open(row.id);
                    }}
                  >
                    {eventContent(row, false, false, true)}
                    {properties(row).length > 0 && <small>{properties(row).join(' · ')}</small>}
                  </button>
                  {db.subItems && subItemDisplay(currentView) === 'card' && (
                    <SubitemPreview row={row} onOpen={(id) => { setDayPanel(null); open(id); }} />
                  )}
                </div>
              ))}
              {!dayRows.length && <p className="calendar-day-empty">{mt('No events on this day', '当天没有日程')}</p>}
            </div>
            <button
              className="calendar-day-add"
              disabled={readOnly || readonlyDates}
              onClick={() => {
                setDayPanel(null);
                add(dayPanel.date);
              }}
            >
              <Plus size={14} />
              {mt('New event', '新建日程')}
            </button>
          </div>
        </Popover>
      )}
      {!!unplanned.length && (
        <details className="calendar-unplanned" onToggle={(event) => setUnplannedOpen(event.currentTarget.open)}>
          <summary>{mt(`No date · ${unplanned.length} page(s)`, `无日期 · ${unplanned.length} 个页面`)}</summary>
          {unplannedOpen && unplanned.slice(0, window.native?.printMode ? undefined : unplannedLimit).map((row) => (
            <button
              key={row.id}
              draggable={!readonlyDates && !page.locked && !row.locked}
              onDragStart={(event) => drag(event, row)}
              onClick={() => open(row.id)}
            >
              <PageIcon icon={row.icon} size={14} />
              {row.title || mt('Untitled', '无标题')}
            </button>
          ))}
          {unplannedOpen && !window.native?.printMode && unplanned.length > unplannedLimit && (
            <button className="calendar-unplanned-more" onClick={() => setUnplannedLimit(limit => limit + 80)}>
              {mt(`Show more pages (${unplanned.length - unplannedLimit} remaining)`,
                `显示更多页面（还有 ${unplanned.length - unplannedLimit} 个）`)}
            </button>
          )}
        </details>
      )}
    </div>
  );
}
