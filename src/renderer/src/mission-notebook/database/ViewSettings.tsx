import { AppSelect } from '../components/AppSelect';
import { interfaceLanguage, useI18n } from '../../i18n';
import { isSelectProperty, isDateProperty } from '../../../../shared/mission-notebook/database/propertySchema';
import { useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeOff,
  GripVertical,
  Plus,
  Trash2,
  SlidersHorizontal,
  Columns3,
  ArrowDownUp,
  Filter,
  LayoutGrid,
  ChevronRight,
  GitBranch,
  Palette,
  Pencil,
} from 'lucide-react';
import type {
  Database,
  DatabaseView,
  FilterGroup,
  FilterOperator,
  FilterRule,
  Property,
  SortRule,
  ViewType,
  ConditionalColorRule,
} from '../../../../shared/mission-notebook/types';
import { IconButton, MenuItem, Modal } from '../ui';
import { emptyFilters, newView, conditionalColorViews } from '../../../../shared/mission-notebook/database/model';
import { PropertyIcon, Tag } from './Properties';
import { viewTypes } from './viewTypes';
import { useWorkspace } from '../store';
import { workspacePeople } from '../../../../shared/mission-notebook/database/propertySchema';
import { AppearanceColorField, ViewAppearanceControls } from '../components/AppearanceControls';

export type SettingsSection =
  'main' | 'layout' | 'properties' | 'edit-properties' | 'filter' | 'sort' | 'group' | 'appearance' | 'conditional';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

const viewTypeNames: Record<ViewType, [string, string]> = {
  table: ['Table', '表格'],
  board: ['Board', '看板'],
  timeline: ['Timeline', '时间线'],
  calendar: ['Calendar', '日历'],
  plan: ['Plan', '日程'],
  list: ['List', '列表'],
  gallery: ['Gallery', '画廊'],
  chart: ['Chart', '图表'],
  feed: ['Feed', '动态'],
  form: ['Form', '表单'],
};
const viewTypeDescriptions: Record<ViewType, [string, string]> = {
  table: ['View all properties in rows and columns', '在行和列中查看全部属性'],
  board: ['Arrange cards by status or another property', '按状态或其他属性排列卡片'],
  timeline: ['Plan project timing and duration', '安排项目时间与持续时长'],
  calendar: ['View and schedule records by date', '按日期查看和安排记录'],
  plan: ['Daily, weekly and agenda planning for tasks and schedules', '日计划、周计划与议程，管理待办和排期'],
  list: ['A simple page list', '简洁的页面列表'],
  gallery: ['Show content with visual cards', '用可视卡片展示内容'],
  chart: ['Interactive charts and numeric summaries', '可交互的图形与数值统计'],
  feed: ['Browse record content and latest updates', '浏览记录正文与最新进展'],
  form: ['Collect information and create database records', '收集信息并创建数据库记录'],
};
const viewTypeLabel = (type: ViewType) => mt(viewTypeNames[type][0], viewTypeNames[type][1]);
const viewTypeDescription = (type: ViewType) => mt(viewTypeDescriptions[type][0], viewTypeDescriptions[type][1]);

const operatorLabels: Record<FilterOperator, [string, string]> = {
  is: ['is', '等于'],
  is_not: ['is not', '不等于'],
  contains: ['contains', '包含'],
  not_contains: ['does not contain', '不包含'],
  starts_with: ['starts with', '开头是'],
  ends_with: ['ends with', '结尾是'],
  empty: ['is empty', '为空'],
  not_empty: ['is not empty', '不为空'],
  gt: ['is greater than', '大于'],
  gte: ['is greater than or equal to', '大于或等于'],
  lt: ['is less than', '小于'],
  lte: ['is less than or equal to', '小于或等于'],
  before: ['is before', '早于'],
  after: ['is after', '晚于'],
  on_or_before: ['is on or before', '不晚于'],
  on_or_after: ['is on or after', '不早于'],
};
const operatorLabel = (operator: FilterOperator) => mt(operatorLabels[operator][0], operatorLabels[operator][1]);

const sectionNames: Record<SettingsSection, [string, string]> = {
  main: ['View settings', '视图设置'],
  appearance: ['Appearance', '外观'],
  conditional: ['Conditional colors', '条件颜色'],
  layout: ['Layout', '布局'],
  properties: ['Property visibility', '属性可见性'],
  'edit-properties': ['Edit properties', '编辑属性'],
  filter: ['Filter', '筛选'],
  sort: ['Sort', '排序'],
  group: ['Group', '分组'],
};
const sectionName = (section: SettingsSection) => mt(sectionNames[section][0], sectionNames[section][1]);
function operators(column?: Property): FilterOperator[] {
  if (column?.type === 'number' || column?.type === 'rollup' || column?.type === 'formula')
    return ['is', 'is_not', 'gt', 'gte', 'lt', 'lte', 'empty', 'not_empty'];
  if (column && isDateProperty(column))
    return ['is', 'before', 'after', 'on_or_before', 'on_or_after', 'empty', 'not_empty'];
  if (column?.type === 'checkbox') return ['is', 'is_not'];
  if ((column && isSelectProperty(column)) || column?.type === 'multiSelect' || column?.type === 'relation')
    return ['contains', 'not_contains', 'empty', 'not_empty'];
  return ['contains', 'not_contains', 'is', 'is_not', 'starts_with', 'ends_with', 'empty', 'not_empty'];
}

export function FilterEditor({
  group,
  database,
  onChange,
  depth = 0,
}: {
  group: FilterGroup;
  database: Database;
  onChange: (group: FilterGroup) => void;
  depth?: number;
}) {
  useI18n();
  const { workspace } = useWorkspace();
  const change = (id: string, next: FilterRule | FilterGroup) =>
    onChange({ ...group, rules: group.rules.map((rule) => (rule.id === id ? next : rule)) });
  return (
    <div className={`advanced-filter-group ${depth ? 'nested' : ''}`}>
      <div className="filter-conjunction">
        <span>{mt('Match', '满足')}</span>
        <AppSelect
          aria-label={mt('Filter conjunction', '筛选组合')}
          value={group.conjunction}
          onChange={(e) => onChange({ ...group, conjunction: e.target.value as 'and' | 'or' })}
        >
          <option value="and">{mt('All conditions · AND', '所有条件 · AND')}</option>
          <option value="or">{mt('Any condition · OR', '任一条件 · OR')}</option>
        </AppSelect>
      </div>
      {group.rules.map((rule) => (
        <div className="advanced-filter-entry" key={rule.id}>
          {'rules' in rule ? (
            <FilterEditor
              group={rule}
              database={database}
              depth={depth + 1}
              onChange={(next) => change(rule.id, next)}
            />
          ) : (
            <div className="advanced-filter-rule">
              <AppSelect
                aria-label={mt('Filter property', '筛选属性')}
                value={rule.property}
                onChange={(e) => {
                  const column = database.columns.find((c) => c.id === e.target.value);
                  change(rule.id, {
                    ...rule,
                    property: e.target.value,
                    operator: operators(column)[0],
                    value: column?.type === 'checkbox' ? 'true' : '',
                  });
                }}
              >
                <option value="title">{mt('Name', '名称')}</option>
                {database.columns.map((column) => (
                  <option key={column.id} value={column.id}>
                    {column.name}
                  </option>
                ))}
              </AppSelect>
              <AppSelect
                aria-label={mt('Filter operator', '筛选运算符')}
                value={rule.operator}
                onChange={(e) => change(rule.id, { ...rule, operator: e.target.value as FilterOperator })}
              >
                {operators(database.columns.find((c) => c.id === rule.property)).map((operator) => (
                  <option key={operator} value={operator}>
                    {operatorLabel(operator)}
                  </option>
                ))}
              </AppSelect>
              {!['empty', 'not_empty'].includes(rule.operator) &&
                (() => {
                  const column = database.columns.find((c) => c.id === rule.property);
                  return column?.options ? (
                    <AppSelect
                      aria-label={mt('Filter value', '筛选内容')}
                      value={rule.value}
                      onChange={(e) => change(rule.id, { ...rule, value: e.target.value })}
                    >
                      <option value="">{mt('Select an option', '选择选项')}</option>
                      {column.options.map((value) => (
                        <option value={value} key={value}>
                          {value}
                        </option>
                      ))}
                    </AppSelect>
                  ) : column?.type === 'person' ? (
                    <AppSelect
                      aria-label={mt('Filter value', '筛选内容')}
                      value={rule.value}
                      onChange={(event) => change(rule.id, { ...rule, value: event.target.value })}
                    >
                      <option value="">{mt('Select a person', '选择人员')}</option>
                      {workspacePeople(workspace!).map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                        </option>
                      ))}
                    </AppSelect>
                  ) : column?.type === 'checkbox' ? (
                    <AppSelect
                      aria-label={mt('Filter value', '筛选内容')}
                      value={rule.value}
                      onChange={(e) => change(rule.id, { ...rule, value: e.target.value })}
                    >
                      <option value="true">{mt('Checked', '已勾选')}</option>
                      <option value="false">{mt('Unchecked', '未勾选')}</option>
                    </AppSelect>
                  ) : (
                    <input
                      aria-label={mt('Filter value', '筛选内容')}
                      placeholder={mt('Enter a value…', '输入值…')}
                      type={
                        column?.type === 'number'
                          ? 'number'
                          : column && isDateProperty(column)
                            ? 'date'
                            : 'text'
                      }
                      value={rule.value}
                      onChange={(e) => change(rule.id, { ...rule, value: e.target.value })}
                    />
                  );
                })()}
            </div>
          )}
          <IconButton
            label={mt('Delete filter condition', '删除筛选条件')}
            onClick={() => onChange({ ...group, rules: group.rules.filter((item) => item.id !== rule.id) })}
          >
            <Trash2 size={14} />
          </IconButton>
        </div>
      ))}
      <div className="filter-add-actions">
        <button
          className="text-button"
          onClick={() =>
            onChange({
              ...group,
              rules: [
                ...group.rules,
                { id: crypto.randomUUID(), property: 'title', operator: 'contains', value: '' },
              ],
            })
          }
        >
          <Plus size={14} />
          {mt('Add condition', '添加条件')}
        </button>
        {depth < 2 && (
          <button
            className="text-button"
            onClick={() => onChange({ ...group, rules: [...group.rules, emptyFilters()] })}
          >
            <Plus size={14} />
            {mt('Add filter group', '添加筛选组')}
          </button>
        )}
      </div>
    </div>
  );
}

function ConditionalColorEditor({
  view,
  database,
  onChange,
}: {
  view: DatabaseView;
  database: Database;
  onChange: (changes: Partial<DatabaseView>) => void;
}) {
  useI18n();
  const rules = view.conditionalColors || [];
  const change = (id: string, changes: Partial<ConditionalColorRule>) =>
    onChange({ conditionalColors: rules.map((rule) => (rule.id === id ? { ...rule, ...changes } : rule)) });
  const move = (index: number, offset: number) => {
    const next = [...rules];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange({ conditionalColors: next });
  };
  return (
    <div className="view-settings-body">
      <p className="view-settings-description">
        {mt('Each target uses the first matching rule in order. Cell colors override the whole-row color; rules without conditions do not apply.',
          '每个目标按顺序使用第一条命中的规则。单元格颜色覆盖整行颜色；尚未添加条件的规则不生效。')}
      </p>
      {rules.map((rule, index) => (
        <section key={rule.id} aria-label={mt(`Color rule ${index + 1}`, `颜色规则 ${index + 1}`)}>
          <div className="sort-rule">
            <strong>{mt(`Rule ${index + 1}`, `规则 ${index + 1}`)}</strong>
            <IconButton label={mt('Move color rule up', '上移颜色规则')} disabled={index === 0} onClick={() => move(index, -1)}>
              <ArrowUp size={14} />
            </IconButton>
            <IconButton
              label={mt('Move color rule down', '下移颜色规则')}
              disabled={index === rules.length - 1}
              onClick={() => move(index, 1)}
            >
              <ArrowDown size={14} />
            </IconButton>
            <IconButton
              label={mt('Delete color rule', '删除颜色规则')}
              onClick={() => onChange({ conditionalColors: rules.filter((item) => item.id !== rule.id) })}
            >
              <Trash2 size={14} />
            </IconButton>
          </div>
          <FilterEditor
            group={rule.filter}
            database={database}
            onChange={(filter) => change(rule.id, { filter })}
          />
          <AppearanceColorField
            label={mt('Background color', '背景颜色')}
            value={rule.color}
            allowDefault={false}
            onChange={(color) => change(rule.id, { color })}
          />
          {view.type === 'table' ? (
            <label className="field-label">
              {mt('Apply to', '应用到')}
              <AppSelect
                aria-label={mt('Color applies to', '颜色应用到')}
                value={rule.targetProperty || ''}
                onChange={(event) => change(rule.id, { targetProperty: event.target.value || undefined })}
              >
                <option value="">{mt('Whole row', '整行')}</option>
                <option value="title">{mt('Title cell', '名称单元格')}</option>
                {database.columns.map((column) => (
                  <option key={column.id} value={column.id}>
                    {mt(`${column.name} cell`, `${column.name}单元格`)}
                  </option>
                ))}
              </AppSelect>
            </label>
          ) : rule.targetProperty ? (
            <button className="text-button" onClick={() => change(rule.id, { targetProperty: undefined })}>
              {mt('Apply the table cell rule to the whole card', '将表格单元格规则应用到整张卡片')}
            </button>
          ) : null}
          <div className="menu-divider" />
        </section>
      ))}
      <MenuItem
        icon={<Plus size={15} />}
        onClick={() =>
          onChange({
            conditionalColors: [...rules, { id: crypto.randomUUID(), filter: emptyFilters(), color: 'red' }],
          })
        }
      >
        {mt('Add color rule', '添加颜色规则')}
      </MenuItem>
    </div>
  );
}

export function ViewSettings({
  view,
  database,
  section: initialSection = 'main',
  onChange,
  onAddProperty,
  onEditProperty,
  onStructure,
  onSectionChange,
  onManageGroup,
  locked = false,
}: {
  view: DatabaseView;
  database: Database;
  section?: SettingsSection;
  onChange: (changes: Partial<DatabaseView>) => void;
  onAddProperty: () => void;
  onEditProperty?: (column: Property) => void;
  onManageGroup?: (column: Property, value?: string, trigger?: HTMLElement) => void;
  locked?: boolean;
  onStructure?: () => void;
  onSectionChange?: (section: SettingsSection) => void;
}) {
  useI18n();
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const showSection = (section: SettingsSection) => {
    setSection(section);
    onSectionChange?.(section);
  };
  const columns = [...database.columns].sort(
    (a, b) => (view.propertyOrder || []).indexOf(a.id) - (view.propertyOrder || []).indexOf(b.id),
  );
  const groupingColumn = database.columns.find((column) => column.id === view.groupBy) ||
    (view.type === 'board' ? database.columns.find(isSelectProperty) : undefined);
  const editableGroupOptions = !!groupingColumn && ['status', 'select', 'multiSelect'].includes(groupingColumn.type);
  const sort = (id: string, changes: Partial<SortRule>) =>
    onChange({ sorts: view.sorts?.map((rule) => (rule.id === id ? { ...rule, ...changes } : rule)) });
  return (
    <div className="view-settings">
      <div className="view-settings-heading">
        {section !== 'main' && (
          <IconButton label={mt('Back to view settings', '返回视图设置')} onClick={() => showSection('main')}>
            <ArrowLeft size={16} />
          </IconButton>
        )}
        <strong>{sectionName(section)}</strong>
      </div>
      {section === 'main' && (
        <>
          <div className="view-settings-name">
            <label>
              {mt('View name', '视图名称')}
              <input
                aria-label={mt('View name', '视图名称')}
                value={view.name}
                onChange={(e) => onChange({ name: e.target.value })}
              />
            </label>
          </div>
          {(
            [
              { id: 'appearance', label: mt('Appearance', '外观'), icon: Palette,
                value: mt('Background and card colors', '背景与卡片配色') },
              {
                id: 'conditional',
                label: mt('Conditional colors', '条件颜色'),
                icon: Palette,
                value: mt(`${view.conditionalColors?.length || 0} rule(s)`, `${view.conditionalColors?.length || 0} 个规则`),
              },
              {
                id: 'layout',
                label: mt('Layout', '布局'),
                icon: LayoutGrid,
                value: viewTypeLabel(view.type),
              },
              {
                id: 'properties',
                label: mt('Property visibility', '属性可见性'),
                icon: SlidersHorizontal,
                value: mt(`${database.columns.length - (view.hiddenProperties?.length || 0)} shown`,
                  `${database.columns.length - (view.hiddenProperties?.length || 0)} 个显示`),
              },
              { id: 'edit-properties', label: mt('Edit properties', '编辑属性'), icon: Pencil,
                value: mt('Name, type and options', '名称、类型与选项') },
              {
                id: 'filter',
                label: mt('Filter', '筛选'),
                icon: Filter,
                value: mt(`${view.filters?.rules.length || 0} condition(s)`, `${view.filters?.rules.length || 0} 个条件`),
              },
              { id: 'sort', label: mt('Sort', '排序'), icon: ArrowDownUp,
                value: mt(`${view.sorts?.length || 0} sort(s)`, `${view.sorts?.length || 0} 个排序`) },
              {
                id: 'group',
                label: mt('Group', '分组'),
                icon: Columns3,
                value: database.columns.find((c) => c.id === view.groupBy)?.name || mt('None', '无'),
              },
            ] as const
          )
            .filter(
              (item) =>
                !(item.id === 'edit-properties' && !onEditProperty) &&
                !(item.id === 'conditional' && !conditionalColorViews.includes(view.type)) &&
                !(item.id === 'properties' && ['chart', 'timeline'].includes(view.type)) &&
                !(item.id === 'group' && ['chart', 'calendar', 'form'].includes(view.type)) &&
                !(item.id === 'sort' && ['chart', 'form'].includes(view.type)) &&
                !(item.id === 'filter' && view.type === 'form'),
            )
            .map((item) => (
              <MenuItem
                key={item.id}
                icon={<item.icon size={16} />}
                onClick={() => showSection(item.id)}
                submenu
              >
                <span className="settings-item-label">
                  {item.label}
                  <small>{item.value}</small>
                </span>
              </MenuItem>
            ))}
          {onStructure && (
            <>
              <div className="menu-divider" />
              <MenuItem icon={<GitBranch size={16} />} submenu onClick={onStructure}>
                {mt('Sub-items and dependencies', '子项目与依赖')}
              </MenuItem>
            </>
          )}
        </>
      )}
      {section === 'appearance' && (
        <ViewAppearanceControls value={view.appearance} onChange={(appearance) => onChange({ appearance })} />
      )}
      {section === 'conditional' && (
        <ConditionalColorEditor view={view} database={database} onChange={onChange} />
      )}
      {section === 'edit-properties' && (
        <div className="view-settings-body">
          {database.columns.map((column) => (
            <MenuItem key={column.id} icon={<PropertyIcon type={column.type} />} onClick={() => onEditProperty?.(column)}>
              {column.name}
            </MenuItem>
          ))}
          <div className="menu-divider" />
          <MenuItem icon={<Plus size={15} />} onClick={onAddProperty}>{mt('New property', '新建属性')}</MenuItem>
        </div>
      )}
      {section === 'layout' && (
        <div className="view-settings-body">
          <div className="view-type-options">
            {viewTypes.map((item) => (
              <button
                key={item.type}
                className={view.type === item.type ? 'selected' : ''}
                onClick={() => onChange({ type: item.type })}
              >
                <item.icon size={22} />
                <span>{viewTypeLabel(item.type)}</span>
              </button>
            ))}
          </div>
          <label className="field-label">
            {mt('How pages open', '打开页面的方式')}
            <AppSelect
              aria-label={mt('How pages open', '打开页面的方式')}
              value={view.openPagesIn || 'side'}
              onChange={(e) => onChange({ openPagesIn: e.target.value as DatabaseView['openPagesIn'] })}
            >
              <option value="side">{mt('Side preview', '侧边预览')}</option>
              <option value="center">{mt('Center preview', '居中预览')}</option>
              <option value="full">{mt('Full page', '完整页面')}</option>
            </AppSelect>
          </label>
          {view.type === 'table' && (
            <label className="setting-checkbox">
              <input
                type="checkbox"
                checked={view.wrapCells || false}
                onChange={(e) => onChange({ wrapCells: e.target.checked })}
              />
              {mt('Wrap cell text', '单元格自动换行')}
            </label>
          )}
          {['board', 'gallery'].includes(view.type) && (
            <>
              <label className="field-label">
                {mt('Card size', '卡片尺寸')}
                <AppSelect
                  aria-label={mt('Card size', '卡片尺寸')}
                  value={view.cardSize || 'medium'}
                  onChange={(e) => onChange({ cardSize: e.target.value as DatabaseView['cardSize'] })}
                >
                  <option value="small">{mt('Small', '小')}</option>
                  <option value="medium">{mt('Medium', '中')}</option>
                  <option value="large">{mt('Large', '大')}</option>
                </AppSelect>
              </label>
              <label className="field-label">
                {mt('Card preview', '卡片预览')}
                <AppSelect
                  aria-label={mt('Card preview', '卡片预览')}
                  value={view.cardPreview || (view.type === 'gallery' ? 'content' : 'none')}
                  onChange={(e) => onChange({ cardPreview: e.target.value as DatabaseView['cardPreview'] })}
                >
                  <option value="none">{mt('None', '无')}</option>
                  <option value="cover">{mt('Page cover', '页面封面')}</option>
                  <option value="content">{mt('Page content', '页面内容')}</option>
                </AppSelect>
              </label>
            </>
          )}
          {view.type === 'calendar' && (
            <label className="field-label">
              {mt('Calendar layout', '日历布局')}
              <AppSelect
                aria-label={mt('Calendar layout', '日历布局')}
                value={view.calendarMode || 'month'}
                onChange={(e) => onChange({ calendarMode: e.target.value as 'month' | 'week' })}
              >
                <option value="month">{mt('Month view', '月视图')}</option>
                <option value="week">{mt('Week view', '周视图')}</option>
              </AppSelect>
            </label>
          )}
        </div>
      )}
      {section === 'properties' && (
        <div className="view-settings-body">
          <p className="view-settings-description">{mt('Drag to reorder properties; click the eye to toggle visibility.', '拖动调整属性顺序；点击眼睛切换显示。')}</p>
          {columns.map((column) => (
            <div
              className="property-visibility-row"
              key={column.id}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('application/x-mini-property', column.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const id = e.dataTransfer.getData('application/x-mini-property');
                const order = columns.map((c) => c.id).filter((c) => c !== id);
                order.splice(order.indexOf(column.id), 0, id);
                if (id) onChange({ propertyOrder: order });
              }}
            >
              <GripVertical size={13} />
              <PropertyIcon type={column.type} />
              <span>{column.name}</span>
              <IconButton
                label={mt(
                  `${view.hiddenProperties?.includes(column.id) ? 'Show' : 'Hide'} ${column.name}`,
                  `${view.hiddenProperties?.includes(column.id) ? '显示' : '隐藏'} ${column.name}`,
                )}
                onClick={() =>
                  onChange({
                    hiddenProperties: view.hiddenProperties?.includes(column.id)
                      ? view.hiddenProperties.filter((id) => id !== column.id)
                      : [...(view.hiddenProperties || []), column.id],
                  })
                }
              >
                {view.hiddenProperties?.includes(column.id) ? <EyeOff size={15} /> : <Eye size={15} />}
              </IconButton>
            </div>
          ))}
          <MenuItem icon={<Plus size={15} />} onClick={onAddProperty}>
            {mt('Add property', '添加属性')}
          </MenuItem>
        </div>
      )}
      {section === 'filter' && (
        <>
          <FilterEditor
            database={database}
            group={view.filters || emptyFilters()}
            onChange={(filters) => onChange({ filters })}
          />
          {!!view.filters?.rules.length && (
            <MenuItem icon={<Trash2 size={14} />} onClick={() => onChange({ filters: emptyFilters() })}>
              {mt('Clear all filters', '清除所有筛选')}
            </MenuItem>
          )}
        </>
      )}
      {section === 'sort' && (
        <div className="view-settings-body">
          {view.sorts?.map((rule, index) => (
            <div
              className="sort-rule"
              key={rule.id}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('application/x-mini-sort', rule.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const id = e.dataTransfer.getData('application/x-mini-sort');
                const moved = view.sorts?.find((r) => r.id === id);
                if (!moved) return;
                const next = view.sorts!.filter((r) => r.id !== id);
                next.splice(index, 0, moved);
                onChange({ sorts: next });
              }}
            >
              <GripVertical size={13} />
              <AppSelect
                aria-label={mt('Sort property', '排序属性')}
                value={rule.property}
                onChange={(e) => sort(rule.id, { property: e.target.value })}
              >
                <option value="title">{mt('Name', '名称')}</option>
                {database.columns.map((column) => (
                  <option key={column.id} value={column.id}>
                    {column.name}
                  </option>
                ))}
                <option value="createdAt">{mt('Created time', '创建时间')}</option>
                <option value="updatedAt">{mt('Last edited time', '最后编辑时间')}</option>
              </AppSelect>
              <AppSelect
                aria-label={mt('Sort direction', '排序方向')}
                value={rule.direction}
                onChange={(e) => sort(rule.id, { direction: e.target.value as 'asc' | 'desc' })}
              >
                <option value="asc">{mt('Ascending', '升序')}</option>
                <option value="desc">{mt('Descending', '降序')}</option>
              </AppSelect>
              <IconButton
                label={mt('Remove sort', '移除排序')}
                onClick={() => onChange({ sorts: view.sorts!.filter((r) => r.id !== rule.id) })}
              >
                <Trash2 size={14} />
              </IconButton>
            </div>
          ))}
          <MenuItem
            icon={<Plus size={15} />}
            onClick={() =>
              onChange({
                sorts: [
                  ...(view.sorts || []),
                  { id: crypto.randomUUID(), property: 'title', direction: 'asc' },
                ],
              })
            }
          >
            {mt('Add sort', '添加排序')}
          </MenuItem>
          <p className="view-settings-description">{mt('Earlier sorts take priority; drag the handle to reorder.', '靠前的排序优先，拖动手柄可以调整优先级。')}</p>
        </div>
      )}
      {section === 'group' && (
        <div className="view-settings-body">
          {(
            ['groupBy', ...(view.type === 'board' ? ['subGroupBy'] : [])] as ('groupBy' | 'subGroupBy')[]
          ).map((field, index) => (
            <label className="field-label" key={field}>
              {index ? mt('Sub-group by', '子分组依据') : mt('Group by', '分组依据')}
              <AppSelect
                aria-label={index ? mt('Sub-group by', '子分组依据') : mt('Group by', '分组依据')}
                value={view[field] || ''}
                onChange={(e) => onChange({ [field]: e.target.value || undefined })}
              >
                <option value="">{mt('None', '无')}</option>
                {database.columns
                  .filter((c) => !['url', 'rollup', 'files', 'button'].includes(c.type))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </AppSelect>
            </label>
          ))}
          <label className="setting-checkbox">
            <input
              type="checkbox"
              checked={view.hideEmptyGroups || false}
              onChange={(e) => onChange({ hideEmptyGroups: e.target.checked })}
            />
            {mt('Hide empty groups', '隐藏空分组')}
          </label>
          {view.type === 'board' && (
            <label className="setting-checkbox">
              <input
                type="checkbox"
                aria-label={mt('Show group column colors', '显示分组列颜色')}
                disabled={locked}
                checked={view.colorColumns !== false}
                onChange={(e) => onChange({ colorColumns: e.target.checked })}
              />
              {mt('Show group column colors', '显示分组列颜色')}
            </label>
          )}
          {editableGroupOptions && groupingColumn && (
            <div className="group-settings-options">
              <div className="group-settings-section-title">
                {mt('Category options', '分类选项')}
                {' '}
                <small>{mt('Synced to every view that uses this property', '会同步到使用该属性的全部视图')}</small>
              </div>
              {groupingColumn.options?.map((group) => (
                <div className="property-visibility-row group-settings-option" key={group}>
                  <button type="button" className="group-settings-rename"
                    disabled={locked || !onManageGroup}
                    aria-label={mt(`Rename category ${group}`, `重命名分类 ${group}`)}
                    onClick={event => onManageGroup?.(groupingColumn, group, event.currentTarget)}>
                    <Tag value={group} column={groupingColumn} />
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                  <IconButton
                    label={mt(
                      `${view.hiddenGroups?.includes(group) ? 'Show' : 'Hide'} group ${group}`,
                      `${view.hiddenGroups?.includes(group) ? '显示' : '隐藏'}分组 ${group}`,
                    )}
                    onClick={() => onChange({
                      hiddenGroups: view.hiddenGroups?.includes(group)
                        ? view.hiddenGroups.filter((g) => g !== group)
                        : [...(view.hiddenGroups || []), group],
                    })}>
                    {view.hiddenGroups?.includes(group) ? <EyeOff size={15} /> : <Eye size={15} />}
                  </IconButton>
                </div>
              ))}
              <button type="button" className="group-settings-add" disabled={locked || !onManageGroup}
                onClick={event => onManageGroup?.(groupingColumn, undefined, event.currentTarget)}>
                <Plus size={15} /> {mt('New category', '新增分类')}
              </button>
            </div>
          )}
          {groupingColumn && !editableGroupOptions && (
            <p className="view-settings-description">
              {mt(`This view is grouped by “${groupingColumn.name}”. Grouping for this property comes from record values; to customize category names, change the grouping to a select or status property.`,
                `当前按「${groupingColumn.name}」分组。此属性的分组由记录值决定；要自定义分类名称，请将分组依据改为「选择」或「状态」属性。`)}
            </p>
          )}
          {!groupingColumn && (
            <p className="view-settings-description">{mt('Choose a grouping property to manage categories here.', '选择分组依据后，即可在这里管理分类。')}</p>
          )}
        </div>
      )}
    </div>
  );
}

const PRIMARY_VIEW_TYPES = new Set<ViewType>(['table', 'board', 'calendar', 'feed']);

export function CreateViewDialog({
  onCreate,
  onClose,
}: {
  onCreate: (view: DatabaseView) => void;
  onClose: () => void;
}) {
  useI18n();
  const [type, setType] = useState<ViewType>('table');
  const [name, setName] = useState('');
  const primaryTypes = viewTypes.filter((item) => PRIMARY_VIEW_TYPES.has(item.type));
  const secondaryTypes = viewTypes.filter((item) => !PRIMARY_VIEW_TYPES.has(item.type));
  return (
    <Modal title={mt('New view', '新建视图')} onClose={onClose} className="create-view-modal">
      <form
        className="modal-body"
        onSubmit={(e) => {
          e.preventDefault();
          onCreate(newView(type, name.trim() || viewTypeLabel(type)));
        }}
      >
        <input
          autoFocus
          className="full-input"
          aria-label={mt('New view name', '新视图名称')}
          placeholder={mt('View name', '视图名称')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="create-view-grid">
          {primaryTypes.map((item) => (
            <button
              type="button"
              key={item.type}
              className={type === item.type ? 'selected' : ''}
              onClick={() => setType(item.type)}
            >
              <item.icon size={24} />
              <strong>{viewTypeLabel(item.type)}</strong>
              <small>{viewTypeDescription(item.type)}</small>
            </button>
          ))}
          <div
            style={{
              gridColumn: '1 / -1',
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--muted)',
              padding: '6px 2px 2px',
              letterSpacing: '0.02em',
            }}
          >
            {mt('More layouts', '更多布局')}
          </div>
          {secondaryTypes.map((item) => (
            <button
              type="button"
              key={item.type}
              className={type === item.type ? 'selected' : ''}
              style={{ padding: '8px 10px', flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 0 }}
              title={viewTypeDescription(item.type)}
              onClick={() => setType(item.type)}
            >
              <item.icon size={16} />
              <strong style={{ fontSize: 12.5 }}>{viewTypeLabel(item.type)}</strong>
            </button>
          ))}
        </div>
        <div className="modal-actions">
          <button type="submit" className="primary-button">
            {mt('Create view', '创建视图')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
