import { AppSelect } from './AppSelect';
import { interfaceLanguage, useI18n } from '../../i18n';
import { isSelectProperty, isReadOnlyProperty } from '../../../../shared/mission-notebook/database/propertySchema';
import { PeoplePicker } from '../database/PeoplePicker';
import { FilesPicker } from '../database/FilesPicker';
import { Zap, Sparkles } from 'lucide-react';
import { openMissionBotComposer } from './MissionBotBridge';
import { lazy, memo, Suspense, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LoadingSurface } from './LoadingSurface';
import { AppearanceTheme, viewAppearanceStyle } from '../appearance';
import {
  ArrowDownUp,
  Copy,
  Filter,
  MoreHorizontal,
  LayoutGrid,
  Pencil,
  Plus,
  Search,
  Settings2,
  Trash2,
  X,
  Check,
  ChevronDown,
  Columns3,
} from 'lucide-react';
import type { Database as DatabaseType, DatabaseView, DatabaseViewState, Page, Property } from '../../../../shared/mission-notebook/types';
import { useWorkspace } from '../store';
import { IconButton, MenuItem, Modal, Popover } from '../ui';
import { isTemplatePage } from '../../../../shared/mission-notebook/model';
import { collectTaskRefsForPages } from '../../../../shared/mission-notebook/taskRefs';
import {
  activeView,
  emptyFilters,
  getViews,
  queryRows,
  selectView,
  updateView,
  viewNames,
  visibleColumns,
} from '../../../../shared/mission-notebook/database/model';
import { DateInput } from '../database/DateInput';
import type { DateValue } from '../../../../shared/mission-notebook/types';
import { PropertyEditor, PropertyValue } from '../database/Properties';
import type { SettingsSection } from '../database/ViewSettings';
import { viewTypes } from '../database/viewTypes';
import { TableView } from '../database/views/TableView';
const CreateViewDialog = lazy(() =>
  import('../database/ViewSettings').then((m) => ({ default: m.CreateViewDialog })),
);
const ViewSettings = lazy(() =>
  import('../database/ViewSettings').then((m) => ({ default: m.ViewSettings })),
);
const BoardView = lazy(() => import('../database/views/Cards').then((m) => ({ default: m.BoardView })));
const GalleryView = lazy(() => import('../database/views/Cards').then((m) => ({ default: m.GalleryView })));
const ListView = lazy(() => import('../database/views/Cards').then((m) => ({ default: m.ListView })));
const FeedView = lazy(() => import('../database/views/Cards').then((m) => ({ default: m.FeedView })));
const TimelineView = lazy(() => import('../database/views/TimelineView').then((m) => ({ default: m.TimelineView })));
const ChartView = lazy(() => import('../database/views/ChartView').then((m) => ({ default: m.ChartView })));
const FormView = lazy(() => import('../database/views/FormView').then((m) => ({ default: m.FormView })));
const PlanView = lazy(() => import('../database/views/PlanView').then((m) => ({ default: m.PlanView })));
const CalendarView = lazy(() => import('./CalendarView').then((m) => ({ default: m.CalendarView })));
const TemplateMenu = lazy(() =>
  import('../database/TemplateMenu').then((m) => ({ default: m.TemplateMenu })),
);
import { groupEditorAnchor, type GroupEditorAnchor } from '../database/GroupControls';
const GroupOptionEditor = lazy(() =>
  import('../database/GroupControls').then((m) => ({ default: m.GroupOptionEditor })),
);
import { defaultTemplateId } from '../../../../shared/mission-notebook/database/templatesModel';
const StructureSettings = lazy(() =>
  import('../database/StructureSettings').then((m) => ({ default: m.StructureSettings })),
);
import type { ViewProps } from '../../../../shared/mission-notebook/database/views/types';
import { isTaskDatabase, TASK_COL } from '../planning/taskDatabase';
import { useSelectionMotion } from '../../chat/useSelectionMotion';
import { playMessageMotion } from '../../chat/surfaceMotion';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

const readStoredDbView = (pageId: string): string | undefined => {
  try {
    return window.localStorage.getItem(`aexus-mission-db-view:${pageId}`) || undefined;
  } catch {
    return undefined;
  }
};

const writeStoredDbView = (pageId: string, viewId: string) => {
  try {
    window.localStorage.setItem(`aexus-mission-db-view:${pageId}`, viewId);
  } catch {}
};

const EN_VIEW_NAMES: Record<DatabaseView['type'], string> = {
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

const displayViewName = (item: DatabaseView): string => {
  if (!item.name) return mt('Untitled view', '无标题视图');
  if (interfaceLanguage() !== 'zh-CN' && item.name === viewNames[item.type]) {
    return EN_VIEW_NAMES[item.type] || item.name;
  }
  if (interfaceLanguage() === 'zh-CN' && item.name === EN_VIEW_NAMES[item.type]) {
    return viewNames[item.type] || item.name;
  }
  return item.name;
};

export const Database = memo(function Database({
  page,
  viewState,
  onViewStateChange,
}: {
  page: Page;
  viewState?: DatabaseViewState;
  onViewStateChange?: (state: DatabaseViewState) => void;
}) {
  const { language } = useI18n();
  const { workspace, patch, update, create, navigate, setPeekId, setPeekMode, notify, runCommand, setModal, trashMany } =
    useWorkspace();
  const backendActiveViewId = viewState?.activeViewId ?? page.database?.activeViewId;
  const [localActiveViewId, setLocalActiveViewId] = useState<string | undefined>(() =>
    onViewStateChange ? backendActiveViewId : (readStoredDbView(page.id) ?? page.database?.activeViewId),
  );
  const prevPageIdRef = useRef(page.id);
  const prevBackendViewIdRef = useRef(backendActiveViewId);
  useEffect(() => {
    if (prevPageIdRef.current !== page.id) {
      prevPageIdRef.current = page.id;
      prevBackendViewIdRef.current = backendActiveViewId;
      setLocalActiveViewId(
        onViewStateChange ? backendActiveViewId : (readStoredDbView(page.id) ?? page.database?.activeViewId),
      );
      return;
    }
    if (backendActiveViewId !== prevBackendViewIdRef.current) {
      prevBackendViewIdRef.current = backendActiveViewId;
      if (backendActiveViewId) {
        setLocalActiveViewId(backendActiveViewId);
        if (!onViewStateChange) writeStoredDbView(page.id, backendActiveViewId);
      }
    }
  }, [page.id, backendActiveViewId, onViewStateChange]);
  const effectiveLocalViewId =
    prevPageIdRef.current === page.id
      ? localActiveViewId
      : (onViewStateChange ? backendActiveViewId : (readStoredDbView(page.id) ?? page.database?.activeViewId));
  const db = useMemo(() => {
    const base = { ...page.database!, ...viewState };
    if (!onViewStateChange && effectiveLocalViewId) {
      const selectedView = getViews(base).find((item) => item.id === effectiveLocalViewId);
      if (selectedView) {
        return { ...base, activeViewId: selectedView.id, view: selectedView.type };
      }
    }
    return base;
  }, [page.database, viewState, onViewStateChange, effectiveLocalViewId]);
  const theme = useContext(AppearanceTheme);
  const views = useMemo(() => getViews(db), [db]);
  const view = useMemo(() => activeView(db), [db]);
  const [query, setQuery] = useState('');
  const [smartChip, setSmartChip] = useState<string | null>(null);
  const [inlineRowTitle, setInlineRowTitle] = useState('');
  const [viewSearch, setViewSearch] = useState('');
  const matchingViews = useMemo(
    () =>
      views.filter(
        (item) =>
          item.name.toLocaleLowerCase().includes(viewSearch.trim().toLocaleLowerCase()) ||
          displayViewName(item).toLocaleLowerCase().includes(viewSearch.trim().toLocaleLowerCase()),
      ),
    [views, viewSearch, language],
  );
  useEffect(() => {
    setQuery('');
    setSmartChip(null);
  }, [page.id]);
  const [property, setProperty] = useState<Property | null>(null);
  const [creatingView, setCreatingView] = useState(false);
  const [renamingView, setRenamingView] = useState<{ id: string; name: string } | null>(null);
  const [groupEditor, setGroupEditor] = useState<{ viewId: string; columnId: string; value?: string; anchor: GroupEditorAnchor } | null>(null);
  const [groupHelp, setGroupHelp] = useState(false);
  const [pendingGroupColumn, setPendingGroupColumn] = useState<{ viewId: string; columnId: string } | null>(null);
  const [pendingCategories, setPendingCategories] = useState<{ viewId: string; columnId: string; name: string }[]>([]);
  const [structure, setStructure] = useState(false);
  const [templateMenu, setTemplateMenu] = useState<{ x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{
    type: 'view' | 'settings' | 'view-list';
    id?: string;
    section?: SettingsSection;
    x: number;
    y: number;
  } | null>(null);
  const [selected, setSelected] = useState(new Set<string>());
  const [bulkProperty, setBulkProperty] = useState('');
  const [bulkValue, setBulkValue] = useState<Page['values'][string]>('');
  const [bulkUploading, setBulkUploading] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const didMountViewRef = useRef(false);
  useSelectionMotion(
    tabsRef,
    'button[data-view-id].active',
    `${page.id}:${view.id}:${views.map((v) => `${v.id}=${v.name}`).join(',')}`,
  );
  useEffect(() => {
    if (!didMountViewRef.current) {
      didMountViewRef.current = true;
      return;
    }
    const node = bodyRef.current;
    if (!node) return;
    const anim = playMessageMotion(
      node,
      [
        { opacity: 0.55, transform: 'translate3d(0, 4px, 0)' },
        { opacity: 1, transform: 'none' },
      ],
      170,
    );
    return () => anim?.cancel();
  }, [view.id, view.type]);
  const openGroupEditor = (columnId: string, value?: string, trigger?: Element | null) => {
    const origin = trigger || tabsRef.current?.closest('.database')?.querySelector('.database-new') || null;
    setGroupEditor({ viewId: view.id, columnId, value, anchor: groupEditorAnchor(origin) });
  };
  useEffect(() => {
    const showSettings = (event: Event) => {
      const { databaseId, viewId, section = 'main', visible } = (event as CustomEvent).detail;
      if (visible === false) {
        setMenu(null);
        return;
      }
      if (databaseId !== page.id || (viewId && viewId !== view.id)) return;
      if (
        !['main', 'layout', 'properties', 'edit-properties', 'filter', 'sort', 'group', 'appearance', 'conditional'].includes(
          section,
        )
      )
        return;
      const rect = tabsRef.current?.parentElement?.getBoundingClientRect();
      if (rect)
        setMenu({
          type: 'settings',
          section,
          x: rect.right - (['filter', 'conditional'].includes(section) ? 580 : 380),
          y: rect.bottom + 5,
        });
    };
    window.addEventListener('mini:view-settings', showSettings);
    return () => window.removeEventListener('mini:view-settings', showSettings);
  }, [page.id, view.id]);
  useLayoutEffect(() => {
    const tabs = tabsRef.current;
    const button = Array.from(tabs?.querySelectorAll<HTMLButtonElement>('[data-view-id]') || []).find(
      (button) => button.dataset.viewId === view.id,
    );
    if (!tabs || !button) return;
    const left = button.getBoundingClientRect().left - tabs.getBoundingClientRect().left + tabs.scrollLeft;
    const right = left + button.offsetWidth;
    const actionsWidth = tabs.querySelector('.view-tab-actions')?.getBoundingClientRect().width || 0;
    if (left < tabs.scrollLeft) tabs.scrollLeft = left;
    else if (right > tabs.scrollLeft + tabs.clientWidth - actionsWidth)
      tabs.scrollLeft = right - tabs.clientWidth + actionsWidth;
  }, [view.id, view.name, views.length]);
  useEffect(() => setSelected(new Set()), [view.id, view.type, page.id]);
  const saveDatabase = (database: DatabaseType) => {
    const selectedView = activeView(database);
    setLocalActiveViewId(selectedView.id);
    if (!onViewStateChange) writeStoredDbView(page.id, selectedView.id);
    if (onViewStateChange) {
      if (database.columns !== page.database!.columns)
        patch(page.id, { database: { ...page.database!, columns: database.columns } });
      onViewStateChange({
        views: getViews(database),
        activeViewId: selectedView.id,
        view: selectedView.type,
      });
    } else patch(page.id, { database });
  };
  const prepareBoardSync = (
    database: DatabaseType,
    viewId: string,
  ): { database: DatabaseType; needsStatusColumn: boolean } => {
    const nextView = getViews(database).find((item) => item.id === viewId);
    if (
      page.locked ||
      nextView?.type !== 'board' ||
      database.columns.some(
        (column) =>
          column.id === nextView.groupBy && !['url', 'rollup', 'files', 'button'].includes(column.type),
      )
    )
      return { database, needsStatusColumn: false };
    const column = ['status', 'select', 'person', 'multiSelect', 'relation']
      .map((type) => database.columns.find((property) => property.type === type))
      .find(Boolean);
    if (column) return { database: updateView(database, viewId, { groupBy: column.id }), needsStatusColumn: false };
    return { database, needsStatusColumn: true };
  };
  const ensureBoardStatusColumn = (database: DatabaseType, viewId: string) => {
    const statusBase = mt('Status', '状态');
    let name = statusBase,
      suffix = 2;
    while (database.columns.some((property) => property.name === name)) name = `${statusBase} ${suffix++}`;
    void runCommand<Property>('property.add', { databaseId: page.id, name, type: 'status' })
      .then((column) => {
        if (!column?.id) return;
        const nextDb = { ...database, columns: [...database.columns, column] };
        saveDatabase(updateView(nextDb, viewId, { groupBy: column.id }));
      })
      .catch((error) => notify(error instanceof Error ? error.message : String(error)));
  };
  const changeView = (changes: Partial<DatabaseView>) => {
    if (page.locked && changes.type && changes.type !== view.type) return;
    // A group's identity belongs to its property. Old collapsed/hidden names
    // must not leak into a different grouping when users switch properties.
    const nextChanges: Partial<DatabaseView> = 'groupBy' in changes && changes.groupBy !== view.groupBy
      ? { hiddenGroups: [], collapsedGroups: [], groupOrder: [], revealedGroups: [], ...changes }
      : changes;
    const next = updateView(db, view.id, nextChanges);
    if (changes.type === 'board') {
      const prepared = prepareBoardSync(next, view.id);
      saveDatabase(prepared.database);
      if (prepared.needsStatusColumn) ensureBoardStatusColumn(prepared.database, view.id);
      return;
    }
    saveDatabase(next);
  };
  // Reveal the new empty category in its originating view, even if the user
  // changes tabs before the property edit settles. One pending slot loses edits.
  const queueCategory = (viewId: string, columnId: string, name: string) =>
    setPendingCategories(previous => [...previous, { viewId, columnId, name }]);
  useEffect(() => {
    if (!pendingCategories.length) return;
    const ready = pendingCategories.filter(pending =>
      page.database!.columns.some(column =>
        column.id === pending.columnId && column.options?.includes(pending.name)));
    if (!ready.length) return;
    let next = db;
    for (const pending of ready) {
      const target = getViews(next).find(item => item.id === pending.viewId);
      if (!target || target.groupBy !== pending.columnId ||
          target.revealedGroups?.includes(pending.name)) continue;
      next = updateView(next, pending.viewId, {
        revealedGroups: [...(target.revealedGroups || []), pending.name],
      });
    }
    if (next !== db) saveDatabase(next);
    setPendingCategories(previous => previous.filter(pending => !ready.includes(pending)));
  }, [pendingCategories, page.database, viewState]);

  // Asynchronously created properties belong to the requesting view, not
  // whichever tab happens to be selected when the new property appears.
  useEffect(() => {
    if (!pendingGroupColumn || !page.database?.columns.some(column => column.id === pendingGroupColumn.columnId)) return;
    const target = views.find(item => item.id === pendingGroupColumn.viewId);
    if (target && target.groupBy !== pendingGroupColumn.columnId)
      saveDatabase(updateView(db, target.id, { groupBy: pendingGroupColumn.columnId,
        hiddenGroups: [], collapsedGroups: [], groupOrder: [], revealedGroups: [] }));
    if (view.id === pendingGroupColumn.viewId) openGroupEditor(pendingGroupColumn.columnId);
    setPendingGroupColumn(null);
  }, [pendingGroupColumn, page.database, view.id]);
  const chooseView = (id: string) => {
    if (onViewStateChange) {
      const prepared = prepareBoardSync(selectView(db, id), id);
      saveDatabase(prepared.database);
      if (prepared.needsStatusColumn) ensureBoardStatusColumn(prepared.database, id);
      setQuery('');
      return;
    }
    const nextDb = selectView(db, id);
    const targetView = getViews(nextDb).find((item) => item.id === id);
    setLocalActiveViewId(id);
    writeStoredDbView(page.id, id);
    if (targetView?.type === 'board') {
      const prepared = prepareBoardSync(nextDb, id);
      if (prepared.database.views !== nextDb.views || prepared.database.columns !== nextDb.columns) {
        saveDatabase(prepared.database);
      }
      if (prepared.needsStatusColumn) ensureBoardStatusColumn(prepared.database, id);
    }
    setQuery('');
  };
  // A board can display a legacy default grouping even before that view is saved.
  const groupingColumn = db.columns.find((column) => column.id === view.groupBy) ||
    (view.type === 'board' ? db.columns.find((column) => isSelectProperty(column)) : undefined);
  const canEditCategories = !!groupingColumn && ['select', 'multiSelect', 'status'].includes(groupingColumn.type);
  // queryRows only reads child rows unless a property can reach another page
  // (relation/rollup/formula) or templates change ancestry. In that common case
  // keep the previous array reference when no row changed, so editing unrelated
  // pages never re-runs the database query.
  const linkedColumns = useMemo(
    () => page.database!.columns.some((column) => ['relation', 'rollup', 'formula'].includes(column.type)),
    [page.database],
  );
  const hasTemplatePages = useMemo(
    () => isTemplatePage(page, workspace!.pages),
    [page, workspace!.pages],
  );
  const prevRelevantPagesRef = useRef<Page[]>([]);
  const relevantPages = useMemo(() => {
    const all = workspace!.pages;
    if (linkedColumns || hasTemplatePages) return all;
    const children = all.filter((candidate) => candidate.parentId === page.id);
    const previous = prevRelevantPagesRef.current;
    if (previous.length === children.length && children.every((child, index) => child === previous[index]))
      return previous;
    prevRelevantPagesRef.current = children;
    return children;
  }, [workspace!.pages, page.id, linkedColumns, hasTemplatePages]);
  const deferredQuery = useDeferredValue(query);
  const baseRows = useMemo(
    () => queryRows(page, view, relevantPages, deferredQuery),
    [page.id, page.database, view, relevantPages, deferredQuery],
  );
  const smartChipColumn = useMemo(
    () =>
      db.columns.find((c) => c.type === 'status' && Array.isArray(c.options) && c.options.length > 0) ||
      db.columns.find((c) => c.type === 'select' && Array.isArray(c.options) && c.options.length > 0) ||
      null,
    [db.columns],
  );
  const smartChipCounts = useMemo(() => {
    if (!smartChipColumn) return [] as Array<{ value: string; count: number }>;
    const counts = new Map<string, number>();
    for (const row of baseRows) {
      const val = String(row.values?.[smartChipColumn.id] ?? '');
      if (val) counts.set(val, (counts.get(val) ?? 0) + 1);
    }
    const opts = (smartChipColumn.options || []).filter((o) => (counts.get(o) ?? 0) > 0 || o === smartChip);
    return opts.slice(0, 6).map((value) => ({ value, count: counts.get(value) ?? 0 }));
  }, [smartChipColumn, baseRows, smartChip]);
  const rows = useMemo(() => {
    if (!smartChip || !smartChipColumn) return baseRows;
    return baseRows.filter((row) => String(row.values?.[smartChipColumn.id] ?? '') === smartChip);
  }, [baseRows, smartChip, smartChipColumn]);
  const dbKpi = useMemo(() => {
    if (!smartChipColumn || baseRows.length === 0) return null;
    const doneRe = /^(done|complete|completed|finished|closed|已完成|完成|已关闭)$/i;
    let doneCount = 0;
    for (const r of baseRows) {
      const v = String(r.values?.[smartChipColumn.id] ?? '').trim();
      if (doneRe.test(v)) doneCount += 1;
    }
    const pct = Math.round((doneCount / baseRows.length) * 100);
    return { total: baseRows.length, done: doneCount, pct };
  }, [smartChipColumn, baseRows]);
  const submitInlineQuickRow = (event: React.FormEvent) => {
    event.preventDefault();
    const title = inlineRowTitle.trim();
    if (!title || page.locked) return;
    const values: Page['values'] = {};
    if (smartChip && smartChipColumn) {
      values[smartChipColumn.id] = smartChip;
    } else if (smartChipColumn?.options?.length) {
      values[smartChipColumn.id] = smartChipColumn.options[0];
    }
    create({ parentId: page.id, title, values }, false);
    setInlineRowTitle('');
    notify(mt(`Added "${title}"`, `已秒建记录「${title}」`));
  };
  const columns = useMemo(() => visibleColumns(db, view), [db, view]);
  // Filters, grouping and search can hide selected rows. Never let a bulk
  // action silently touch records that are not currently visible.
  const visibleRowIds = useMemo(() => new Set(rows.map((row) => row.id)), [rows]);
  const selectedVisible = useMemo(
    () => new Set([...selected].filter((id) => visibleRowIds.has(id))),
    [selected, visibleRowIds],
  );
  const selectedLinkedTaskCount = useMemo(
    () => collectTaskRefsForPages(workspace!.pages, [...selectedVisible], { includeTrashed: false }).length,
    [workspace!.pages, selectedVisible],
  );
  const openRow = (id: string) => {
    if (view.openPagesIn === 'full') navigate(id);
    else {
      setPeekMode(view.openPagesIn === 'center' ? 'center' : 'side');
      setPeekId(id);
    }
  };
  const isTaskDb = isTaskDatabase(db);
  const addRow = (values: Page['values'] = {}, templateId = defaultTemplateId(db, view)) => {
    if (isTaskDb && !templateId && window.native?.hostCall) {
      const parentDoc = page.parentId
        ? workspace!.pages.find((p) => p.id === page.parentId && !p.trashedAt && !p.database)
        : undefined;
      const rawDate = values[TASK_COL.schedule];
      const dateStr = typeof rawDate === 'string' ? rawDate : undefined;
      const paused = values[TASK_COL.status] === 'Paused' || values[TASK_COL.status] === '已暂停';
      setModal({
        type: 'page-task-composer',
        pageId: parentDoc ? parentDoc.id : page.id,
        databaseId: page.id,
        ...(dateStr ? { initialOnceDate: dateStr } : {}),
        ...(paused ? { initialEnabled: false } : {}),
      });
      return;
    }
    const row = create({ parentId: page.id, values }, false, templateId);
    openRow(row.id);
  };
  const options = (column: Property, options: string[]) =>
    saveDatabase({ ...db, columns: db.columns.map((c) => (c.id === column.id ? { ...c, options } : c)) });
  const selectRow = (id: string | string[], checked: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous);
      for (const key of typeof id === 'string' ? [id] : id) {
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  const openSettings = (event: React.MouseEvent<HTMLButtonElement>, section: SettingsSection) => {
    const r = event.currentTarget.getBoundingClientRect();
    setMenu({
      type: 'settings',
      section,
      x: r.right - (['filter', 'conditional'].includes(section) ? 570 : 370),
      y: r.bottom + 5,
    });
  };
  const addView = (next: DatabaseView) => {
    if (page.locked) return;
    next.calendarBy ??= db.columns.find((c) => c.type === 'date')?.id;
    next.chartGroup ??= db.columns.find((c) => isSelectProperty(c))?.id;
    const prepared = prepareBoardSync({ ...db, views: [...views, next], activeViewId: next.id, view: next.type }, next.id);
    saveDatabase(prepared.database);
    if (prepared.needsStatusColumn) ensureBoardStatusColumn(prepared.database, next.id);
    setCreatingView(false);
    setMenu(null);
  };
  const deleteSelected = () => {
    const ids = [...selectedVisible];
    if (!ids.length) return;
    trashMany(ids);
    setSelected(new Set());
  };
  const applyBulk = () => {
    if (page.locked) return;
    const column = db.columns.find((c) => c.id === bulkProperty);
    if (!column || !selectedVisible.size) return;
    const value =
      column.type === 'number'
        ? bulkValue === ''
          ? ''
          : Number(bulkValue)
        : column.type === 'checkbox'
          ? bulkValue === 'true'
          : column.type === 'multiSelect'
            ? String(bulkValue)
                .split(',')
                .map((value) => value.trim())
                .filter(Boolean)
            : bulkValue;
    update((state) => ({
      ...state,
      pages: state.pages.map((row) =>
        selectedVisible.has(row.id) && !row.locked
          ? { ...row, values: { ...row.values, [column.id]: value }, updatedAt: Date.now() }
          : row,
      ),
    }));
    notify(mt(`Updated ${selectedVisible.size} record(s)`, `已更新 ${selectedVisible.size} 条记录`));
    setBulkProperty('');
  };
  const props: ViewProps = {
    page,
    view,
    rows,
    columns,
    updateView: changeView,
    editProperty: setProperty,
    updateOptions: options,
    onCategoryCreated: queueCategory,
    openRow,
    addRow,
    selected,
    selectRow,
  };
  const filterCount = (group = view.filters): number =>
    group?.rules.reduce((count, rule) => count + ('rules' in rule ? filterCount(rule) : 1), 0) || 0;
  const menuView = views.find((v) => v.id === menu?.id) || view;

  return (
    <div
      className={`database saved-view-database ${Object.values(view.appearance || {}).some((value) => value && value !== 'default') ? 'styled-database' : ''}`}
      data-database-id={page.id}
      style={viewAppearanceStyle(view.appearance, theme, workspace!.settings.appearance)}
    >
      <div className="database-toolbar">
        <div className="view-tabs" ref={tabsRef}>
          {views.map((item) => {
            const Icon = viewTypes.find((type) => type.type === item.type)!.icon;
            return (
              <button
                key={item.id}
                draggable={!page.locked}
                className={item.id === view.id ? 'active' : ''}
                data-view-id={item.id}
                title={displayViewName(item)}
                aria-haspopup="menu"
                aria-pressed={item.id === view.id}
                aria-expanded={menu?.type === 'view' && menu.id === item.id}
                onClick={(e) => {
                  if (item.id === view.id) {
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenu({ type: 'view', id: item.id, x: r.left, y: r.bottom + 5 });
                  } else {
                    chooseView(item.id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ type: 'view', id: item.id, x: e.clientX, y: e.clientY });
                }}
                onKeyDown={(event) => {
                  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                    event.preventDefault();
                    const index = views.findIndex(candidate => candidate.id === item.id);
                    const next = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1
                      : (index + (event.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length;
                    chooseView(views[next].id);
                    tabsRef.current?.querySelectorAll<HTMLButtonElement>('[data-view-id]')[next]?.focus();
                  }
                  if (event.key === 'ArrowDown' || (event.shiftKey && event.key === 'F10')) {
                    event.preventDefault();
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenu({ type: 'view', id: item.id, x: rect.left, y: rect.bottom + 5 });
                  }
                  if (event.key === 'F2' && !page.locked) {
                    event.preventDefault();
                    setRenamingView({ id: item.id, name: item.name });
                  }
                }}
                onDragStart={(e) => e.dataTransfer.setData('application/x-mini-view', item.id)}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('application/x-mini-view')) e.preventDefault();
                }}
                onDrop={(e) => {
                  const id = e.dataTransfer.getData('application/x-mini-view');
                  const moved = views.find((v) => v.id === id);
                  if (!moved || id === item.id || page.locked) return;
                  e.preventDefault();
                  const next = views.filter((v) => v.id !== id);
                  next.splice(
                    next.findIndex((v) => v.id === item.id),
                    0,
                    moved,
                  );
                  saveDatabase({ ...db, views: next, activeViewId: view.id });
                }}
              >
                <Icon size={16} />
                <span>{displayViewName(item)}</span>
                {item.id === view.id && <ChevronDown size={12} aria-hidden="true" />}
              </button>
            );
          })}
          <div className="view-tab-actions">
            {views.length > 6 && (
              <IconButton
                label={mt('All views', '全部视图')}
                onClick={(e) => {
                  setViewSearch('');
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ type: 'view-list', x: r.right - 260, y: r.bottom + 5 });
                }}
              >
                <ChevronDown size={14} />
              </IconButton>
            )}
            <button
              type="button"
              className="text-button"
              aria-label={mt('Add view', '添加视图')}
              title={mt('Add view', '添加视图')}
              disabled={page.locked}
              onClick={() => setCreatingView(true)}
            >
              <Plus size={15} />
              {views.length < 5 && mt('Add view', '添加视图')}
            </button>
          </div>
        </div>
        <div className="database-tools">
          {view.type !== 'form' && (
            <div className="database-search" data-has-query={query ? 'true' : undefined}>
              <Search size={14} />
              <input
                aria-label={mt('Search database', '搜索数据库')}
                placeholder={mt('Search…', '搜索…')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery(''); }
                }}
              />
              {query && <IconButton label={mt('Clear database search', '清除数据库搜索')} onClick={() => setQuery('')}><X size={13} /></IconButton>}
            </div>
          )}
          {view.type !== 'form' && (
            <IconButton label={mt('Filter', '筛选')} active={!!filterCount()} onClick={(e) => openSettings(e, 'filter')}>
              <Filter size={17} />
            </IconButton>
          )}
          {!['form', 'chart'].includes(view.type) && (
            <IconButton label={mt('Sort', '排序')} active={!!view.sorts?.length} onClick={(e) => openSettings(e, 'sort')}>
              <ArrowDownUp size={17} />
            </IconButton>
          )}
          {['board', 'table', 'list', 'gallery', 'timeline', 'feed'].includes(view.type) && (
            <button type="button" className="database-group-control"
              aria-label={mt('Group and category settings', '设置分组与分类')}
              title={mt('Choose a property to group by', '选择用于分组的属性')}
              onClick={(event) => openSettings(event, 'group')}>
              <Columns3 size={15} />
              <span>{mt('Group', '分组')}</span>
              <ChevronDown size={12} aria-hidden="true" />
            </button>
          )}
          {!page.locked && (
            <button
              type="button"
              className="mbb-inline-ai-btn"
              data-db-ai-btn="true"
              title={mt('AI generate rows or synthesize report subpage', 'AI 拆解新增记录或汇总生成汇报页')}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                openMissionBotComposer({
                  title: mt('AI Database Assistant', '数据库 · AI 员工协作'),
                  subtitle: page.title || mt('Database', '数据库'),
                  source: {
                    kind: 'database',
                    databaseId: page.id,
                    databaseTitle: page.title || mt('Database', '数据库'),
                    pageId: page.id,
                    pageTitle: page.title || mt('Database', '数据库'),
                  },
                  defaultAction: 'db.plan-rows',
                  defaultTarget: 'database-rows',
                  anchorRect: rect,
                });
              }}
            >
              <Sparkles size={12} />
              <span>{mt('AI', 'AI 协作')}</span>
            </button>
          )}
          <IconButton label={mt('Automations', '自动化')} onClick={() => setModal({ type: 'automations', pageId: page.id })}>
            <Zap size={17} />
          </IconButton>
          <IconButton label={mt('Database settings', '数据库设置')} onClick={(e) => openSettings(e, 'main')}>
            <Settings2 size={18} />
          </IconButton>
          <div className="database-new-split">
            <button className="primary-button database-new" disabled={page.locked}
              aria-label={view.type === 'board' ? mt('New category', '新增分类') : mt('New record', '新建记录')}
              onClick={event => view.type === 'board'
                ? (canEditCategories && groupingColumn
                  ? openGroupEditor(groupingColumn.id, undefined, event.currentTarget)
                  : setGroupHelp(true))
                : addRow()}>
              {view.type === 'board' ? mt('New category', '新增分类') : mt('New', '新建')}
            </button>
            <button
              className="database-new-options"
              aria-label={view.type === 'board'
                ? mt('New record and templates', '新建记录与模板')
                : mt('New templates and options', '新建模板与选项')}
              disabled={page.locked}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setTemplateMenu({ x: rect.right - 330, y: rect.bottom + 5 });
              }}
            >
              <ChevronDown size={14} />
            </button>
          </div>
        </div>
      </div>
      {view.type !== 'form' && view.type !== 'board' && smartChipColumn && smartChipCounts.length > 0 && (
        <div className="database-smart-chips" data-db-smart-chips="true" role="group" aria-label={mt('Quick status filter', '一键状态筛选')}>
          <button
            type="button"
            className={!smartChip ? 'is-active' : ''}
            onClick={() => setSmartChip(null)}
          >
            {mt('All', '全部')}
            <small>{baseRows.length}</small>
          </button>
          {smartChipCounts.map((chip) => (
            <button
              key={chip.value}
              type="button"
              data-db-chip={chip.value}
              className={smartChip === chip.value ? 'is-active' : ''}
              onClick={() => setSmartChip((cur) => (cur === chip.value ? null : chip.value))}
            >
              {chip.value}
              <small>{chip.count}</small>
            </button>
          ))}
          {dbKpi && (
            <span className="database-kpi-pill" data-db-kpi-bar="true">
              <span>{mt(`${dbKpi.done}/${dbKpi.total} done`, `已完成 ${dbKpi.done}/${dbKpi.total}`)}</span>
              <span className="database-kpi-track" aria-hidden="true">
                <i style={{ width: `${dbKpi.pct}%` }} />
              </span>
              <em>{dbKpi.pct}%</em>
            </span>
          )}
        </div>
      )}
      {view.type !== 'form' && (!!filterCount() || (!!view.sorts?.length && view.type !== 'chart')) && (
        <div className="database-active-filters">
          {!!filterCount() && (
            <button onClick={(e) => openSettings(e, 'filter')}>
              <Filter size={12} />
              {mt(`${filterCount()} filter(s)`, `${filterCount()} 个筛选条件`)}
            </button>
          )}
          {view.type !== 'chart' && !!view.sorts?.length && (
            <button onClick={(e) => openSettings(e, 'sort')}>
              <ArrowDownUp size={12} />
              {mt(`${view.sorts.length} sort(s)`, `${view.sorts.length} 个排序`)}
            </button>
          )}
          <button onClick={() => changeView({ filters: emptyFilters(), sorts: [] })}>
            <X size={12} />
            {mt('Clear', '清除')}
          </button>
        </div>
      )}
      {query.trim() && <div className="database-search-results" role="status">
        {rows.length
          ? mt(`Found ${rows.length} record(s)`, `找到 ${rows.length} 条记录`)
          : mt('No matching records', '没有匹配的记录')}
        <button onClick={() => setQuery('')}>{mt('Clear search', '清除搜索')}</button>
      </div>}
      {!!selected.size && (
        <div className="database-selection-toolbar">
          <span>{mt(`Selected ${selected.size} record(s)`, `已选择 ${selected.size} 条记录`)}</span>
          <AppSelect
            aria-label={mt('Edit property in bulk', '批量编辑属性')}
            value={bulkProperty}
            onChange={(e) => {
              setBulkProperty(e.target.value);
              setBulkValue('');
            }}
          >
            <option value="">{mt('Edit property…', '编辑属性…')}</option>
            {db.columns
              .filter((c) => !isReadOnlyProperty(c) && c.type !== 'relation')
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </AppSelect>
          {bulkProperty && (
            <>
              {db.columns.find((c) => c.id === bulkProperty)?.type === 'person' ? (
                <PeoplePicker label={mt('People to set in bulk', '批量设置的人员')} value={bulkValue} onChange={setBulkValue} />
              ) : db.columns.find((c) => c.id === bulkProperty)?.type === 'files' ? (
                <FilesPicker
                  label={mt('Files to set in bulk', '批量设置的文件')}
                  value={bulkValue}
                  onChange={setBulkValue}
                  onBusyChange={setBulkUploading}
                />
              ) : db.columns.find((c) => c.id === bulkProperty)?.options ? (
                <AppSelect
                  aria-label={mt('Value to set in bulk', '批量设置的值')}
                  value={String(bulkValue)}
                  onChange={(e) => setBulkValue(e.target.value)}
                >
                  <option value="">{mt('Clear', '清空')}</option>
                  {db.columns
                    .find((c) => c.id === bulkProperty)
                    ?.options?.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                </AppSelect>
              ) : db.columns.find((c) => c.id === bulkProperty)?.type === 'checkbox' ? (
                <AppSelect
                  aria-label={mt('Value to set in bulk', '批量设置的值')}
                  value={String(bulkValue)}
                  onChange={(e) => setBulkValue(e.target.value)}
                >
                  <option value="false">{mt('Unchecked', '未勾选')}</option>
                  <option value="true">{mt('Checked', '已勾选')}</option>
                </AppSelect>
              ) : db.columns.find((c) => c.id === bulkProperty)?.type === 'date' ? (
                <DateInput label={mt('Date to set in bulk', '批量设置的日期')} value={bulkValue} onChange={setBulkValue} />
              ) : (
                <input
                  type={db.columns.find((c) => c.id === bulkProperty)?.type === 'number' ? 'number' : 'text'}
                  aria-label={mt('Value to set in bulk', '批量设置的值')}
                  value={String(bulkValue)}
                  onChange={(e) => setBulkValue(e.target.value)}
                  placeholder={mt('Enter a new value', '输入新值')}
                />
              )}
              <button className="text-button" disabled={page.locked || bulkUploading} onClick={applyBulk}>
                <Check size={14} />
                {mt('Apply', '应用')}
              </button>
            </>
          )}
          <button
            type="button"
            className="mbb-inline-ai-btn"
            data-db-bulk-ai-btn="true"
            disabled={page.locked}
            title={mt('Dispatch selected records to a Bot to update or summarize', '将所选记录批量派给 AI 员工推进、补全属性或汇总')}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              openMissionBotComposer({
                title: mt(`AI Process ${selected.size} Selected Rows`, `派给 AI 批量处理 ${selected.size} 条记录`),
                subtitle: page.title || mt('Database', '数据库'),
                source: {
                  kind: 'database-rows',
                  databaseId: page.id,
                  databaseTitle: page.title || mt('Database', '数据库'),
                  pageId: page.id,
                  pageTitle: page.title || mt('Database', '数据库'),
                  rowIds: [...selected],
                },
                defaultAction: 'db.enrich-rows',
                defaultTarget: 'database-update',
                anchorRect: rect,
              });
            }}
          >
            <Sparkles size={12} />
            <span>{mt('Ask AI Bot', '派给 AI 处理')}</span>
          </button>
          <button
            className="text-button danger"
            disabled={page.locked}
            title={
              selectedLinkedTaskCount > 0
                ? mt(
                    `Move selected rows to Trash and stop ${selectedLinkedTaskCount} linked Core ${selectedLinkedTaskCount === 1 ? 'task' : 'tasks'}`,
                    `将选中行移到回收站，并同步停止删除 ${selectedLinkedTaskCount} 项关联 Core 任务`,
                  )
                : undefined
            }
            onClick={deleteSelected}
          >
            <Trash2 size={14} />
            {mt('Move to Trash', '移到回收站')}
          </button>
          {selectedLinkedTaskCount > 0 && (
            <span className="database-selection-cascade-badge" data-bulk-task-cascade="true">
              {mt(
                `Stops ${selectedLinkedTaskCount} Core ${selectedLinkedTaskCount === 1 ? 'task' : 'tasks'}`,
                `同步停删 ${selectedLinkedTaskCount} 项 Core 任务`,
              )}
            </span>
          )}
          <IconButton label={mt('Deselect', '取消选择')} onClick={() => setSelected(new Set())}>
            <X size={15} />
          </IconButton>
        </div>
      )}
      <div
        ref={bodyRef}
        className="database-view-stage"
        data-view-type={view.type}
        data-has-inline-add={!page.locked && ['table', 'list', 'board'].includes(view.type) ? 'true' : undefined}
      >
        {view.type === 'table' && <TableView {...props} />}
        {view.type !== 'table' && (
          <Suspense fallback={<LoadingSurface compact label={mt('Loading view…', '正在加载视图…')} />}>
            {view.type === 'board' && <BoardView {...props} />}
            {view.type === 'gallery' && <GalleryView {...props} />}
            {view.type === 'list' && <ListView {...props} />}
            {view.type === 'calendar' && (
              <CalendarView page={page} rows={rows} view={view} onViewChange={changeView} openRow={openRow} />
            )}
            {view.type === 'timeline' && <TimelineView {...props} />}
            {view.type === 'plan' && <PlanView {...props} />}
            {view.type === 'chart' && <ChartView {...props} />}
            {view.type === 'feed' && <FeedView {...props} />}
            {view.type === 'form' && <FormView {...props} />}
          </Suspense>
        )}
        {!page.locked && ['table', 'list', 'board'].includes(view.type) && (
          <form
            className="database-inline-quick-add"
            data-db-inline-add="true"
            onSubmit={submitInlineQuickRow}
          >
            <Plus size={14} />
            <input
              type="text"
              value={inlineRowTitle}
              onChange={(e) => setInlineRowTitle(e.target.value)}
              placeholder={mt('Quick-add row: type title & press Enter (no modal)…', '极速加行：输入标题直接回车秒建记录（免弹窗）…')}
              aria-label={mt('Quick add database record', '快速新增数据库记录')}
            />
            {inlineRowTitle.trim() && (
              <button type="submit" className="database-inline-quick-submit">
                {mt('Add', '添加')}
              </button>
            )}
          </form>
        )}
      </div>
      {structure && (
        <Suspense fallback={null}>
          <StructureSettings
            page={page}
            view={view}
            onViewChange={changeView}
            onClose={() => setStructure(false)}
          />
        </Suspense>
      )}
      {templateMenu && (
        <Suspense fallback={null}>
          <TemplateMenu
            page={page}
            view={view}
            {...templateMenu}
            onClose={() => setTemplateMenu(null)}
            onNew={(templateId) => addRow({}, templateId)}
            onViewDefault={(id) => changeView({ defaultTemplateId: id })}
          />
        </Suspense>
      )}
      {creatingView && (
        <Suspense fallback={null}>
          <CreateViewDialog onCreate={addView} onClose={() => setCreatingView(false)} />
        </Suspense>
      )}
      {renamingView && (
        <Modal title={mt('Rename view', '重命名视图')} onClose={() => setRenamingView(null)}>
          <form
            className="modal-body"
            onSubmit={(event) => {
              event.preventDefault();
              const name = renamingView.name.trim();
              if (!name || page.locked) return;
              saveDatabase(updateView(db, renamingView.id, { name }));
              setRenamingView(null);
            }}
          >
            <label className="field-label">
              {mt('View name', '视图名称')}
              <input
                autoFocus
                aria-label={mt('View name', '视图名称')}
                value={renamingView.name}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setRenamingView({ ...renamingView, name: event.target.value })}
              />
            </label>
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={() => setRenamingView(null)}>
                {mt('Cancel', '取消')}
              </button>
              <button
                type="submit"
                className="primary-button"
                disabled={page.locked || !renamingView.name.trim()}
              >
                {mt('Save', '保存')}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {menu?.type === 'view-list' && (
        <Popover x={menu.x} y={menu.y} width={280} onClose={() => setMenu(null)}>
          <div className="picker-heading">{mt(`All views · ${views.length}`, `全部视图 · ${views.length}`)}</div>
          <div className="view-switcher-search">
            <Search size={15} aria-hidden="true" />
            <input autoFocus aria-label={mt('Search views', '搜索视图')} placeholder={mt('Find a view…', '查找视图…')} value={viewSearch}
              onChange={event => setViewSearch(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (event.key === 'Enter' && matchingViews.length) {
                  chooseView(matchingViews[0].id);
                  setMenu(null);
                }
              }} />
          </div>
          <div className="view-switcher-list">
            {matchingViews.map((item) => {
              const Icon = viewTypes.find((type) => type.type === item.type)!.icon;
              return (
                <div key={item.id} className="view-switcher-row">
                  <MenuItem
                    icon={<Icon size={16} />}
                    checked={item.id === view.id}
                    onClick={() => {
                      chooseView(item.id);
                      setMenu(null);
                    }}
                  >
                    {displayViewName(item)}
                  </MenuItem>
                  <IconButton
                    label={mt(`View actions for ${displayViewName(item)}`, `${displayViewName(item)} 的视图操作`)}
                    onClick={() => setMenu({ ...menu, type: 'view', id: item.id })}
                  >
                    <MoreHorizontal size={15} />
                  </IconButton>
                </div>
              );
            })}
            {!matchingViews.length && <p className="view-switcher-empty">{mt('No matching views', '没有匹配的视图')}</p>}
          </div>
          <div className="menu-divider" />
          <MenuItem
            icon={<Plus size={15} />}
            disabled={page.locked}
            onClick={() => {
              setMenu(null);
              setCreatingView(true);
            }}
          >
            {mt('Add view', '添加视图')}
          </MenuItem>
        </Popover>
      )}
      {menu?.type === 'settings' && (
        <Popover
          x={menu.x}
          y={menu.y}
          width={['filter', 'conditional'].includes(menu.section || '') ? 580 : 380}
          onClose={() => setMenu(null)}
        >
          <Suspense fallback={<LoadingSurface compact label={mt('Loading settings…', '正在加载设置…')} />}>
            <ViewSettings
              key={menu.section}
              view={view}
              database={db}
              section={menu.section}
              onSectionChange={(section) => setMenu({ ...menu, section })}
              onChange={changeView}
              locked={!!page.locked}
              onManageGroup={(column, value, trigger) => {
                setMenu(null);
                openGroupEditor(column.id, value, trigger);
              }}
              onEditProperty={(column) => {
                setMenu(null);
                setProperty(column);
              }}
              onStructure={() => {
                setMenu(null);
                setStructure(true);
              }}
              onAddProperty={() => {
                setMenu(null);
                setProperty({ id: crypto.randomUUID(), name: '', type: 'text' });
              }}
            />
          </Suspense>
        </Popover>
      )}
      {menu?.type === 'view' && (
        <Popover x={menu.x} y={menu.y} onClose={() => setMenu(null)} width={255}>
          <div className="picker-heading">{displayViewName(menuView)}</div>
          <MenuItem
            icon={<Pencil size={15} />}
            disabled={page.locked}
            onClick={() => {
              setRenamingView({ id: menuView.id, name: menuView.name });
              setMenu(null);
            }}
          >
            {mt('Rename view', '重命名视图')}
          </MenuItem>
          <MenuItem
            icon={<Settings2 size={15} />}
            onClick={() => {
              chooseView(menuView.id);
              setMenu({ ...menu, type: 'settings', section: 'main' });
            }}
          >
            {mt('Edit view', '编辑视图')}
          </MenuItem>
          <MenuItem
            icon={<LayoutGrid size={15} />}
            disabled={page.locked}
            onClick={() => {
              chooseView(menuView.id);
              setMenu({ ...menu, type: 'settings', section: 'layout' });
            }}
          >
            {mt('Layout', '布局')}
          </MenuItem>
          <MenuItem
            icon={<Copy size={15} />}
            disabled={page.locked}
            onClick={() =>
              addView({
                ...structuredClone(menuView),
                id: crypto.randomUUID(),
                name: mt(`${displayViewName(menuView)} (copy)`, `${displayViewName(menuView)}（副本）`),
              })
            }
          >
            {mt('Copy view', '复制视图')}
          </MenuItem>
          <MenuItem
            icon={<Trash2 size={15} />}
            danger
            disabled={page.locked || views.length <= 1}
            onClick={() => {
              const next = views.filter((v) => v.id !== menuView.id);
              const selected = next.find((v) => v.id === view.id) || next[0];
              saveDatabase({ ...db, views: next, activeViewId: selected.id, view: selected.type });
              setMenu(null);
            }}
          >
            {mt('Delete view', '删除视图')}
          </MenuItem>
          <div className="menu-divider" />
          <MenuItem
            icon={<Plus size={15} />}
            disabled={page.locked}
            onClick={() => {
              setMenu(null);
              setCreatingView(true);
            }}
          >
            {mt('Add view', '添加视图')}
          </MenuItem>
        </Popover>
      )}
      {groupHelp && (
        <Modal title={mt('Choose a category property', '选择分类属性')} onClose={() => setGroupHelp(false)} className="group-setup-dialog">
          <div className="modal-body">
            <p className="view-settings-description">
              {groupingColumn
                ? mt(`The view is grouped by “${groupingColumn.name}”, which cannot predefine empty categories.`,
                  `当前按「${groupingColumn.name}」分组，该属性不能预设空分类。`)
                : mt('This view has no editable category property.', '当前视图没有可编辑的分类属性。')}
              {' '}
              {mt('Switch to a status, select, or multi-select property to create categories directly. Existing properties and records are kept.',
                '切换为状态、单选或多选属性后，即可直接创建分类。原来的属性及记录数据都会保留。')}
            </p>
            {db.columns.filter(column => ['status', 'select', 'multiSelect'].includes(column.type)).map(column => (
              <button key={column.id} className="group-setup-choice" onClick={() => {
                if (view.groupBy !== column.id) changeView({ groupBy: column.id });
                setGroupHelp(false);
                openGroupEditor(column.id);
              }}>
                <span>{mt(`Use “${column.name}” for categories`, `使用「${column.name}」分类`)}</span>
                <ChevronDown size={14} />
              </button>
            ))}
            <button className="group-setup-choice" disabled={page.locked} onClick={async () => {
              try {
                const category = mt('Category', '分类');
                const name = db.columns.some(column => column.name === category) ? mt('New Category', '新分类') : category;
                const column = await runCommand<Property>('property.add', { databaseId: page.id, name, type: 'select' });
                if (column?.id) setPendingGroupColumn({ viewId: view.id, columnId: column.id });
                setGroupHelp(false);
              } catch (error) { notify(error instanceof Error ? error.message : String(error)); }
            }}>
              <Plus size={15} /> {mt('Create a new single-select category property', '创建新的单选分类属性')}
            </button>
            <div className="modal-actions"><button className="secondary-button" onClick={() => setGroupHelp(false)}>{mt('Cancel', '取消')}</button></div>
          </div>
        </Modal>
      )}
      {groupEditor && db.columns.some((column) => column.id === groupEditor.columnId) && (
        <Suspense fallback={null}>
          <GroupOptionEditor
            key={`${groupEditor.columnId}:${groupEditor.value ?? 'new'}`}
            page={page}
            column={db.columns.find((column) => column.id === groupEditor.columnId)!}
            value={groupEditor.value}
            anchor={groupEditor.anchor}
            revealViewId={groupEditor.viewId}
            onClose={() => setGroupEditor(null)}
            onCreated={(name) => {
              // Renaming or recoloring an existing category must preserve the
              // view's hide-empty preference. Only a new empty option is revealed.
              if (groupEditor.value === undefined)
                queueCategory(groupEditor.viewId, groupEditor.columnId, name);
            }}
          />
        </Suspense>
      )}
      {property && (
        <PropertyEditor
          page={page}
          column={property}
          onClose={() => setProperty(null)}
          onSave={async (column, optionRenames) => {
            try {
              if (db.columns.some((value) => value.id === column.id))
                await runCommand('property.update', {
                  databaseId: page.id,
                  propertyId: column.id,
                  changes: column,
                  optionRenames,
                });
              else await runCommand('property.add', { databaseId: page.id, definition: column });
              return true;
            } catch (error) {
              notify(error instanceof Error ? error.message : String(error));
              return false;
            }
          }}
          onDelete={
            property.id !== TASK_COL.ref && db.columns.some((column) => column.id === property.id)
              ? async () => {
                  try {
                    await runCommand('property.delete', { databaseId: page.id, propertyId: property.id });
                    return true;
                  } catch (error) {
                    notify(error instanceof Error ? error.message : String(error));
                    return false;
                  }
                }
              : undefined
          }
        />
      )}
    </div>
  );
});
