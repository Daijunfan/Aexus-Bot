import { EventSummary } from '../../components/EventSummary';
import { interfaceLanguage, useI18n } from '../../../i18n';
import { eventDescription, eventPresenter } from '../../../../../shared/mission-notebook/scheduling/presentation';
import { AppSelect } from '../../components/AppSelect';
import { AppearanceTheme, recordAppearanceStyle } from '../../appearance';
import { conditionalColor } from '../../../../../shared/mission-notebook/database/model';
import { conditionalColorStyle } from '../conditionalColors';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clock, Plus } from 'lucide-react';
import type { DatabaseView, Page } from '../../../../../shared/mission-notebook/types';
import { useWorkspace } from '../../store';
import { IconButton, Popover } from '../../ui';
import { scheduledRange, parseDay } from '../../../../../shared/mission-notebook/database/dates';
import { dateParts, hasTime, makeDateValue, zonedDate } from '../../../../../shared/mission-notebook/database/dateValue';
import {
  arrangeTimeEvents,
  compactTimeEvents,
  gridInstant,
  timeGridProjection,
  timeInZone,
  type TimeGridEvent,
} from '../../../../../shared/mission-notebook/database/timeGrid';

const pixelsPerMinute = 0.9,
  minimumEventHeight = 60,
  visibleAllDay = 3;
const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);
type Props = {
  now: Date;
  page: Page;
  view: DatabaseView;
  rows: Page[];
  openRow: (id: string) => void;
  addRow: (values?: Page['values']) => void;
  updateView: (changes: Partial<DatabaseView>) => void;
  isDone: (row: Page) => boolean;
  complete?: (row: Page, done: boolean) => void;
};
export function TimeGrid({ now, page, view, rows, openRow, addRow, updateView, isDone, complete }: Props) {
  useI18n();
  const theme = useContext(AppearanceTheme);
  const { runCommand, notify, workspace } = useWorkspace();
  const [dropAt, setDropAt] = useState<{ date: string; minute: number } | null>(null);
  const [resize, setResize] = useState<{ id: string; end: number } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [allDayPanel, setAllDayPanel] = useState<{ date: string; x: number; y: number } | null>(null);
  const [timedPanel, setTimedPanel] = useState<{ date: string; minute: number; ids: string[]; x: number; y: number } | null>(null);
  const describe = useMemo(() => eventPresenter(workspace!, page, view, now), [workspace, page, view, now]);
  const grid = useMemo(() => {
    const projection = timeGridProjection(page, view, rows, now);
    // Optical collision lanes account for minimum readable cards without changing stored times.
    for (const day of projection.days) arrangeTimeEvents(day.events, minimumEventHeight / pixelsPerMinute);
    return projection;
  }, [page, view, rows, now]);
  const allDayHeight = useMemo(() =>
    22 +
    Math.min(visibleAllDay, Math.max(...grid.days.map((day) => day.allDay.length))) * 60 +
    (grid.days.some((day) => day.allDay.length > visibleAllDay) ? 28 : 0), [grid]);
  const height = useMemo(() => Math.max(
    ...grid.days.map((day) =>
      Math.max(
        day.minutes * pixelsPerMinute,
        ...day.events.map((event) => event.minuteStart * pixelsPerMinute + minimumEventHeight),
      ),
    ),
  ), [grid]);
  const timeZones = useMemo(() => [...new Set([grid.timeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])], [grid.timeZone]);
  const lanes = useMemo(() => new Map(grid.days.map((day) => [day.date, compactTimeEvents(day.events)] as const)), [grid]);
  const fields = { startProperty: grid.dateProperty, endProperty: grid.endProperty || '' };
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const rowFor = (id: string) => byId.get(id);

  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 8 * 60 * pixelsPerMinute;
  }, [grid.days[0]?.date, view.planMode, view.timeZone]);
  const execute = (id: string, params: Record<string, unknown>) => {
    const row = rowFor(id);
    if (!row || grid.readonlyDates || row.locked || page.locked) return;
    void runCommand('record.schedule', { pageId: id, ...fields, ...params }).catch((error) =>
      notify(error instanceof Error ? error.message : String(error)),
    );
  };
  const move = (id: string, timestamp: number) => {
    const row = rowFor(id);
    if (!row) return;
    const old = dateParts(row.values[grid.dateProperty || '']);
    const range = scheduledRange(row, grid.dateProperty, grid.endProperty || undefined);
    const days =
      range.start && range.end
        ? Math.round((parseDay(range.end)!.getTime() - parseDay(range.start)!.getTime()) / 86400000)
        : 0;
    execute(id, {
      date: timeInZone(timestamp, grid.timeZone),
      timeZone: old?.timeZone || grid.timeZone,
      ...(!old || !hasTime(old.start)
        ? {
            end: days
              ? zonedDate(timeInZone(timestamp, grid.timeZone), grid.timeZone)
                  .add({ days })
                  .toString({ timeZoneName: 'never', smallestUnit: 'minute' })
              : timeInZone(timestamp + 60 * 60000, grid.timeZone),
          }
        : {}),
    });
  };
  const createAt = (timestamp: number) => {
    if (grid.readonlyDates || page.locked || !grid.dateProperty) return;
    const start = timeInZone(timestamp, grid.timeZone),
      end = timeInZone(timestamp + 60 * 60000, grid.timeZone);
    addRow({
      [grid.dateProperty]: makeDateValue(start, grid.endProperty ? undefined : end, grid.timeZone),
      ...(grid.endProperty ? { [grid.endProperty]: makeDateValue(end, undefined, grid.timeZone) } : {}),
    });
  };
  const resizeTo = (event: TimeGridEvent, timestamp: number) => {
    const row = rowFor(event.id);
    execute(event.id, {
      date: event.start,
      end: timeInZone(Math.max(event.sourceStart + 15 * 60000, timestamp), grid.timeZone),
      timeZone: dateParts(row?.values[grid.dateProperty || ''])?.timeZone || grid.timeZone,
    });
  };
  const startResize = (pointer: React.PointerEvent, event: TimeGridEvent, originDay: number) => {
    const row = rowFor(event.id);
    if (pointer.button !== 0 || grid.readonlyDates || row?.locked || page.locked) return;
    pointer.preventDefault();
    pointer.stopPropagation();
    const origin = pointer.clientY;
    const element = pointer.currentTarget;
    element.setPointerCapture(pointer.pointerId);
    setResize({ id: event.id, end: event.sourceEnd });
    let end = event.sourceEnd;
    const movePointer = (next: PointerEvent) => {
      if (next.pointerId !== pointer.pointerId || !(next.buttons & 1)) return;
      const target = grid.days
        .map((day) => ({
          day,
          rect: scroll.current?.querySelector(`[data-time-slots="${day.date}"]`)?.getBoundingClientRect(),
        }))
        .find(
          (target) => target.rect && next.clientX >= target.rect.left && next.clientX < target.rect.right,
        );
      end = Math.max(
        event.sourceStart + 15 * 60000,
        event.sourceEnd +
          Math.round((next.clientY - origin) / pixelsPerMinute / 15) * 15 * 60000 +
          (target ? target.day.startTimestamp - originDay : 0),
      );
      setResize({ id: event.id, end });
    };
    const finish = (ending: PointerEvent) => {
      if (ending.pointerId !== pointer.pointerId) return;
      document.removeEventListener('pointermove', movePointer);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', finish);
      if (element.hasPointerCapture(pointer.pointerId)) element.releasePointerCapture(pointer.pointerId);
      setResize(null);
      if (ending.type === 'pointerup' && end !== event.sourceEnd) resizeTo(event, end);
    };
    document.addEventListener('pointermove', movePointer);
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', finish);
  };
  return (
    <section className="hourly-schedule" aria-label={mt('Hourly schedule', '小时计划')}>
      <div className="hourly-toolbar">
        <span>
          <Clock size={14} />
          {mt('Double-click to create · Short events are enlarged; labels show actual duration · Scroll overlapping events horizontally',
            '双击新建 · 短事件放大显示，时长以标注为准 · 重叠日程可横向滚动')}
        </span>
        <AppSelect
          aria-label={mt('Schedule time zone', '时间表时区')}
          value={grid.timeZone}
          disabled={page.locked}
          onChange={(event) => updateView({ timeZone: event.target.value })}
        >
          {timeZones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </AppSelect>
      </div>
      <div className="hourly-scroll" ref={scroll}>
        <div
          className="hourly-grid"
          style={{
            gridTemplateColumns: grid.days
              .map(
                (day) =>
                  `minmax(${Math.max(212, lanes.get(day.date)!.columns * 152 + 32)}px, 1fr)`,
              )
              .join(' '),
          }}
        >
          {grid.days.map((day) => (
            <div className="hourly-day" key={day.date} data-hour-date={day.date}>
              <div className="hourly-day-header">
                <header>
                  <button
                    type="button"
                    onClick={() => updateView({ planMode: 'hourDay', dateAnchor: day.date })}
                  >
                    {day.date.slice(5)}
                    <small>
                      {mt('S,M,T,W,T,F,S', '日,一,二,三,四,五,六').split(',')[new Date(day.date + 'T12:00').getDay()]}
                    </small>
                  </button>
                  <IconButton
                    label={mt(`Add an hourly plan on ${day.date}`, `在 ${day.date} 添加小时计划`)}
                    disabled={page.locked}
                    onClick={() => createAt(zonedDate(day.date + 'T09:00', grid.timeZone).epochMilliseconds)}
                  >
                    <Plus size={13} />
                  </IconButton>
                </header>
                <div
                  className="hourly-all-day"
                  data-all-day={day.date}
                  style={{ height: allDayHeight }}
                  onDragOver={(event) => {
                    if (
                      !grid.readonlyDates &&
                      !page.locked &&
                      event.dataTransfer.types.includes('application/x-mini-row')
                    )
                      event.preventDefault();
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDropAt(null);
                    execute(event.dataTransfer.getData('application/x-mini-row'), {
                      date: day.date,
                      allDay: true,
                    });
                  }}
                >
                  <small>{mt('All day', '全天')}{day.minutes !== 1440 ? mt(` · ${day.minutes / 60}-hour day`, ` · ${day.minutes / 60} 小时日`) : ''}</small>
                  {day.allDay.slice(0, visibleAllDay).map((id) => {
                    const row = rowFor(id)!;
                    return (
                      <button
                        type="button"
                        className="hourly-all-day-event"
                        style={{
                          ...recordAppearanceStyle(row, theme, workspace!.settings.appearance),
                          ...conditionalColorStyle(
                            conditionalColor(row, view, page.database!, workspace!.pages),
                            theme,
                          ),
                        }}
                        key={id}
                        title={eventDescription(describe(row))}
                        data-record-id={id}
                        draggable={!grid.readonlyDates && !page.locked && !row.locked}
                        onDragStart={(event) => event.dataTransfer.setData('application/x-mini-row', id)}
                        onClick={() => openRow(id)}
                      >
                        <EventSummary info={describe(row)} />
                      </button>
                    );
                  })}
                  {day.allDay.length > visibleAllDay && (
                    <button
                      className="hourly-more"
                      onClick={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        setAllDayPanel({ date: day.date, x: rect.left, y: rect.bottom + 4 });
                      }}
                    >
                      {mt(`${day.allDay.length - visibleAllDay} more all-day events`, `还有 ${day.allDay.length - visibleAllDay} 项全天日程`)}
                    </button>
                  )}
                </div>
              </div>
              <div
                className="hourly-slots"
                data-time-slots={day.date}
                style={{ height }}
                onDragOver={(event) => {
                  if (
                    !grid.readonlyDates &&
                    !page.locked &&
                    event.dataTransfer.types.includes('application/x-mini-row')
                  ) {
                    event.preventDefault();
                    const offset = Number(event.dataTransfer.getData('application/x-mini-time-offset')) || 0;
                    const timestamp = gridInstant(
                      day,
                      (event.clientY - event.currentTarget.getBoundingClientRect().top) / pixelsPerMinute,
                    ) - offset;
                    setDropAt({
                      date: day.date,
                      minute: (timestamp - day.startTimestamp) / 60000,
                    });
                  }
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropAt(null);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const timestamp = gridInstant(
                    day,
                    (event.clientY - event.currentTarget.getBoundingClientRect().top) / pixelsPerMinute,
                  );
                  const offset = Number(event.dataTransfer.getData('application/x-mini-time-offset')) || 0;
                  move(event.dataTransfer.getData('application/x-mini-row'), timestamp - offset);
                  setDropAt(null);
                }}
                onDoubleClick={(event) => {
                  if (!(event.target as HTMLElement).closest('.hourly-event,.hourly-more-timed'))
                    createAt(
                      gridInstant(
                        day,
                        (event.clientY - event.currentTarget.getBoundingClientRect().top) / pixelsPerMinute,
                      ),
                    );
                }}
              >
                {day.hours.map((hour) => (
                  <div
                    className="hourly-tick"
                    key={hour.minute}
                    style={{ top: hour.minute * pixelsPerMinute }}
                    title={`${day.date} ${hour.label} UTC${hour.offset}`}
                  >
                    <span>
                      {hour.label}
                      {day.minutes !== 1440 && <small className="hourly-offset">{hour.offset}</small>}
                    </span>
                  </div>
                ))}
                {day.minutes * pixelsPerMinute < height && (
                  <div
                    className="hourly-outside-day"
                    style={{ top: day.minutes * pixelsPerMinute, bottom: 0 }}
                  >
                    —
                  </div>
                )}
                {lanes.get(day.date)!.visible.map((event) => {
                  const row = rowFor(event.id)!;
                  const displayedColumns = Math.min(4, event.columns);
                  const endMinute =
                    resize?.id === event.id
                      ? Math.min(day.minutes, (resize.end - day.startTimestamp) / 60000)
                      : event.minuteEnd;
                  const top = event.minuteStart * pixelsPerMinute,
                    eventHeight = Math.max(
                      minimumEventHeight,
                      (endMinute - event.minuteStart) * pixelsPerMinute - 2,
                    );
                  const endTimestamp = resize?.id === event.id ? resize.end : event.sourceEnd;
                  const startLabel = event.continuesBefore ? '00:00' : event.start.slice(11, 16);
                  const endLabel =
                    endTimestamp >= day.endTimestamp
                      ? '24:00'
                      : timeInZone(endTimestamp, grid.timeZone).slice(11, 16);
                  const label =
                    startLabel + (event.hasEnd || resize?.id === event.id ? `–${endLabel}` : mt(' · no end', ' · 未设结束'));
                  const info = {
                    ...describe(row),
                    when: `${event.continuesBefore ? '← ' : ''}${label}${event.continuesAfter ? ' →' : ''}`,
                  };
                  return (
                    <div
                      className={`hourly-event ${isDone(row) ? 'completed' : ''} ${eventHeight < 35 ? 'compact' : ''}`}
                      role="button"
                      tabIndex={0}
                      key={event.id}
                      data-record-id={event.id}
                      data-time-event={event.id}
                      aria-label={mt(`${row.title || 'Untitled'} ${label}`, `${row.title || '无标题'} ${label}`)}
                      title={mt(`${eventDescription(info)}\n⌥↑↓ move 15 minutes · ⌥←→ move one day · ⌥⇧↑↓ adjust duration`,
                        `${eventDescription(info)}\n⌥↑↓ 移动 15 分钟 · ⌥←→ 移动一天 · ⌥⇧↑↓ 调整时长`)}
                      style={{
                        ...recordAppearanceStyle(row, theme, workspace!.settings.appearance),
                        ...conditionalColorStyle(
                          conditionalColor(row, view, page.database!, workspace!.pages),
                          theme,
                        ),
                        top,
                        height: eventHeight,
                        left: `calc(${(event.column / displayedColumns) * 100}% + ${28 * (1 - event.column / displayedColumns)}px)`,
                        width: `calc(${100 / displayedColumns}% - ${28 / displayedColumns + 3}px)`,
                      }}
                      draggable={!grid.readonlyDates && !page.locked && !row.locked && !resize}
                      onDragStart={(drag) => {
                        drag.dataTransfer.setData('application/x-mini-row', row.id);
                        const grabbed = Math.min(
                          Math.max(0, Math.ceil((event.minuteEnd - event.minuteStart) / 15) - 1) * 15,
                          Math.max(
                            0,
                            Math.round(
                              (drag.clientY - drag.currentTarget.getBoundingClientRect().top) /
                                pixelsPerMinute /
                                15,
                            ) * 15,
                          ),
                        );
                        drag.dataTransfer.setData(
                          'application/x-mini-time-offset',
                          String(
                            day.startTimestamp + (event.minuteStart + grabbed) * 60000 - event.sourceStart,
                          ),
                        );
                      }}
                      onDragEnd={() => setDropAt(null)}
                      onClick={() => openRow(row.id)}
                      onKeyDown={(key) => {
                        if (key.target !== key.currentTarget) return;
                        if (key.key === 'Enter' || key.key === ' ') {
                          key.preventDefault();
                          openRow(row.id);
                        }
                        if (
                          key.altKey &&
                          ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key.key)
                        ) {
                          key.preventDefault();
                          const direction = ['ArrowUp', 'ArrowLeft'].includes(key.key) ? -1 : 1;
                          if (key.shiftKey && ['ArrowUp', 'ArrowDown'].includes(key.key))
                            resizeTo(event, event.sourceEnd + direction * 15 * 60000);
                          else
                            move(
                              event.id,
                              ['ArrowLeft', 'ArrowRight'].includes(key.key)
                                ? zonedDate(event.start, grid.timeZone).add({ days: direction })
                                    .epochMilliseconds
                                : event.sourceStart + direction * 15 * 60000,
                            );
                        }
                      }}
                    >
                      <div className={`hourly-event-label${complete ? ' has-complete' : ''}`} style={{ top: allDayHeight + 40 }}>
                        <EventSummary info={info} />
                        {complete && (
                          <input
                            className="hourly-complete"
                            type="checkbox"
                            aria-label={mt(`Mark ${row.title || 'Untitled'} as complete`, `完成 ${row.title || '无标题'}`)}
                            checked={isDone(row)}
                            disabled={page.locked || row.locked}
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) => complete(row, event.target.checked)}
                          />
                        )}
                      </div>
                      {!event.continuesAfter && !grid.readonlyDates && !page.locked && !row.locked && (
                        <div
                          className="hourly-resize"
                          aria-label={mt(`Adjust the end time for ${row.title || 'Untitled'}`, `调整 ${row.title || '无标题'} 的结束时间`)}
                          onPointerDown={(pointer) => startResize(pointer, event, day.startTimestamp)}
                          onClick={(event) => event.stopPropagation()}
                        />
                      )}
                    </div>
                  );
                })}
                {lanes.get(day.date)!.overflow.map(({ minute, hidden }) => (
                  <button
                    type="button"
                    key={minute}
                    className="hourly-more-timed"
                    style={{ top: minute * pixelsPerMinute + 1, left: 'calc(75% + 7px)', width: 'calc(25% - 10px)' }}
                    aria-label={mt(`${hidden.length} more hourly events near ${day.date} ${timeInZone(day.startTimestamp + minute * 60000, grid.timeZone).slice(11, 16)}`,
                      `${day.date} ${timeInZone(day.startTimestamp + minute * 60000, grid.timeZone).slice(11, 16)} 附近还有 ${hidden.length} 项小时日程`)}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      setTimedPanel({ date: day.date, minute, ids: hidden.map((item) => item.id), x: rect.left, y: rect.bottom + 4 });
                    }}
                  >
                    {mt(`+${hidden.length} events`, `+${hidden.length} 项日程`)}
                  </button>
                ))}
                {grid.now >= day.startTimestamp && grid.now < day.endTimestamp && (
                  <div
                    className="hourly-now"
                    style={{ top: ((grid.now - day.startTimestamp) / 60000) * pixelsPerMinute }}
                  />
                )}
                {dropAt?.date === day.date && (
                  <div className="hourly-drop-time" style={{ top: dropAt.minute * pixelsPerMinute }}>
                    {timeInZone(day.startTimestamp + dropAt.minute * 60000, grid.timeZone).slice(11, 16)}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
      {allDayPanel && (
        <Popover
          {...allDayPanel}
          width={380}
          role="dialog"
          label={mt(`All-day events for ${allDayPanel.date}`, `${allDayPanel.date} 的全天日程`)}
          onClose={() => setAllDayPanel(null)}
        >
          <div className="event-detail-list">
            <header>{allDayPanel.date} · {mt('All-day events', '全天日程')}</header>
            {grid.days
              .find((day) => day.date === allDayPanel.date)
              ?.allDay.map((id) => (
                <button
                  key={id}
                  onClick={() => {
                    setAllDayPanel(null);
                    openRow(id);
                  }}
                >
                  <EventSummary info={describe(rowFor(id)!)} detailed />
                </button>
              ))}
          </div>
        </Popover>
      )}
      {timedPanel && <Popover
        x={timedPanel.x} y={timedPanel.y} width={380} role="dialog"
        label={mt(`More hourly events for ${timedPanel.date}`, `${timedPanel.date} 的更多小时日程`)} onClose={() => setTimedPanel(null)}
      >
        <div className="event-detail-list">
          <header>{timedPanel.date} · {mt(`${timedPanel.ids.length} events near ${timeInZone(
            grid.days.find((day) => day.date === timedPanel.date)!.startTimestamp + timedPanel.minute * 60000,
            grid.timeZone,
          ).slice(11, 16)}`, `${timeInZone(
            grid.days.find((day) => day.date === timedPanel.date)!.startTimestamp + timedPanel.minute * 60000,
            grid.timeZone,
          ).slice(11, 16)} 附近的 ${timedPanel.ids.length} 项日程`)}</header>
          {timedPanel.ids.map((id) => (
            <button key={id} onClick={() => { setTimedPanel(null); openRow(id); }}>
              <EventSummary info={describe(rowFor(id)!)} detailed />
            </button>
          ))}
        </div>
      </Popover>}
      {window.native?.printMode && <table className="hourly-print-agenda">
        <caption>{mt('Detailed schedule', '详细日程')} · {grid.timeZone}</caption>
        {grid.days.map((day) => (
          <tbody key={day.date}>
            <tr>
              <th colSpan={2}>{day.date}</th>
            </tr>
            {day.allDay.map((id) => (
              <tr key={id}>
                <td>{mt('All day', '全天')}</td>
                <td>
                  {isDone(rowFor(id)!) && <><Check size={11} aria-hidden="true" />{' '}</>}
                  {rowFor(id)!.title || mt('Untitled', '无标题')}
                </td>
              </tr>
            ))}
            {day.events.map((event) => (
              <tr key={event.id}>
                <td>
                  {event.start.replace('T', ' ')}
                  <br />
                  {event.hasEnd ? `→ ${event.end.replace('T', ' ')}` : mt('No end time', '未设置结束时间')}
                </td>
                <td>
                  {isDone(rowFor(event.id)!) && <><Check size={11} aria-hidden="true" />{' '}</>}
                  {rowFor(event.id)!.title || mt('Untitled', '无标题')}
                </td>
              </tr>
            ))}
            {!day.allDay.length && !day.events.length && (
              <tr>
                <td colSpan={2}>{mt('Nothing scheduled', '暂无安排')}</td>
              </tr>
            )}
          </tbody>
        ))}
      </table>}
    </section>
  );
}
