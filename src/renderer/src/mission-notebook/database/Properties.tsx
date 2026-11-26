import { AppSelect } from '../components/AppSelect';
import { missionLocale, mt, useI18n } from '../i18nCatalog';
import { MousePointer2 } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';

const LazyButtonControl = lazy(() =>
  import('../actions/ButtonControl').then((m) => ({ default: m.ButtonControl })),
);
import {
  Type,
  Hash,
  Circle,
  Calendar,
  CheckSquare,
  Link,
  Tags,
  Trash2,
  X,
  ArrowUpRight,
  Plus,
  CircleDashed,
  CircleAlert,
  Users,
  Paperclip,
  Mail,
  Phone,
  Clock,
  UserRound,
} from 'lucide-react';
import type { Page, Property, PropertyType, StatusGroup } from '../../../../shared/mission-notebook/types';
import { useWorkspace } from '../store';
import { MenuItem, Modal, PageIcon, Popover } from '../ui';
import { readProperty, isTemplatePage, pageIndex } from '../../../../shared/mission-notebook/model';
import { relationIds } from '../../../../shared/mission-notebook/database/relations';
import { computeProperty } from '../../../../shared/mission-notebook/database/propertiesModel';
import { DateInput } from './DateInput';
import { FormulaEditor, FormulaResult } from './FormulaEditor';
import {
  isSelectProperty,
  isSystemProperty,
  statusGroup,
  propertyColors,
  statusGroupNames,
  statusGroupOrder,
  normalizeProperty,
} from '../../../../shared/mission-notebook/database/propertySchema';
import { PeoplePicker, PersonBadge } from './PeoplePicker';
import { FilesPicker } from './FilesPicker';

const locale = missionLocale;

const propertyTypeNames: Record<PropertyType, [string, string]> = {
  text: ['Text', '文本'],
  number: ['Number', '数字'],
  select: ['Select', '单选'],
  status: ['Status', '状态'],
  multiSelect: ['Multi-select', '多选'],
  date: ['Date', '日期'],
  checkbox: ['Checkbox', '复选框'],
  url: ['URL', '链接'],
  email: ['Email', '邮箱'],
  phone: ['Phone', '电话'],
  person: ['People', '人员'],
  files: ['Files & media', '文件与媒体'],
  createdTime: ['Created time', '创建时间'],
  editedTime: ['Last edited time', '最后编辑时间'],
  createdBy: ['Created by', '创建者'],
  editedBy: ['Last edited by', '最后编辑者'],
  uniqueId: ['Unique ID', '唯一编号'],
  relation: ['Relation', '关联'],
  rollup: ['Rollup', '汇总'],
  button: ['Button', '按钮'],
  formula: ['Formula', '公式'],
};
const propertyTypeLabel = (type: PropertyType) => mt(propertyTypeNames[type][0], propertyTypeNames[type][1]);
const statusGroupLabel = (group: StatusGroup) =>
  mt(({ todo: 'Not started', doing: 'In progress', done: 'Done' } as Record<StatusGroup, string>)[group], statusGroupNames[group]);
const colorLabels: Record<string, [string, string]> = {
  gray: ['Gray', '灰'],
  brown: ['Brown', '棕'],
  orange: ['Orange', '橙'],
  yellow: ['Yellow', '黄'],
  green: ['Green', '绿'],
  blue: ['Blue', '蓝'],
  purple: ['Purple', '紫'],
  pink: ['Pink', '粉'],
  red: ['Red', '红'],
};

export const propertyTypes: { type: PropertyType; readonly label: string; icon: typeof Type }[] = [
  { type: 'text', get label() { return propertyTypeLabel('text'); }, icon: Type },
  { type: 'number', get label() { return propertyTypeLabel('number'); }, icon: Hash },
  { type: 'select', get label() { return propertyTypeLabel('select'); }, icon: Circle },
  { type: 'status', get label() { return propertyTypeLabel('status'); }, icon: CircleDashed },
  { type: 'multiSelect', get label() { return propertyTypeLabel('multiSelect'); }, icon: Tags },
  { type: 'date', get label() { return propertyTypeLabel('date'); }, icon: Calendar },
  { type: 'checkbox', get label() { return propertyTypeLabel('checkbox'); }, icon: CheckSquare },
  { type: 'url', get label() { return propertyTypeLabel('url'); }, icon: Link },
  { type: 'email', get label() { return propertyTypeLabel('email'); }, icon: Mail },
  { type: 'phone', get label() { return propertyTypeLabel('phone'); }, icon: Phone },
  { type: 'person', get label() { return propertyTypeLabel('person'); }, icon: Users },
  { type: 'files', get label() { return propertyTypeLabel('files'); }, icon: Paperclip },
  { type: 'createdTime', get label() { return propertyTypeLabel('createdTime'); }, icon: Clock },
  { type: 'editedTime', get label() { return propertyTypeLabel('editedTime'); }, icon: Clock },
  { type: 'createdBy', get label() { return propertyTypeLabel('createdBy'); }, icon: UserRound },
  { type: 'editedBy', get label() { return propertyTypeLabel('editedBy'); }, icon: UserRound },
  { type: 'uniqueId', get label() { return propertyTypeLabel('uniqueId'); }, icon: Hash },
  { type: 'relation', get label() { return propertyTypeLabel('relation'); }, icon: ArrowUpRight },
  { type: 'rollup', get label() { return propertyTypeLabel('rollup'); }, icon: Hash },
  { type: 'button', get label() { return propertyTypeLabel('button'); }, icon: MousePointer2 },
  { type: 'formula', get label() { return propertyTypeLabel('formula'); }, icon: Hash },
];
export function PropertyIcon({ type }: { type: PropertyType }) {
  const Icon = propertyTypes.find((p) => p.type === type)?.icon || Type;
  return <Icon size={15} />;
}
export function tagTone(value: string, index = 0) {
  if (['已完成', '完成', 'Done', 'Completed', '低', 'Low'].includes(value)) return 'green';
  if (['进行中', 'In progress', 'Running', 'Scheduled', '工作', '已排期'].includes(value)) return 'blue';
  if (['高', '紧急', 'High', 'Urgent'].includes(value)) return 'red';
  if (['未开始', 'Not started'].includes(value)) return 'gray';
  if (['已暂停', 'Paused', '中', 'Medium'].includes(value)) return 'yellow';
  if (['监督', 'Supervised'].includes(value)) return 'purple';
  return ['purple', 'orange', 'pink', 'blue', 'green', 'yellow'][index % 6];
}
export function optionTone(value: string, column?: Property, options = column?.options || []): string {
  const group = column?.type === 'status' ? statusGroup(column, value) : undefined;
  return column?.optionColors?.[value] ||
    (group ? { todo: 'gray', doing: 'blue', done: 'green' }[group]
      : tagTone(value, Math.max(0, options.indexOf(value))));
}

export function Tag({
  value,
  options = [],
  column,
}: {
  value: string;
  options?: string[];
  column?: Property;
}) {
  const group = column?.type === 'status' ? statusGroup(column, value) : undefined;
  const color = optionTone(value, column, options);
  return (
    <span className={`tag tag-${color} ${group ? 'status-tag' : ''}`}>
      {group && <i className={`status-dot status-${group}`} />}
      <span className="tag-label">{value}</span>
    </span>
  );
}

export function PropertyValue({
  column,
  page,
  disabled = false,
  wrap = false,
  onOptionsChange,
}: {
  column: Property;
  page: Page;
  disabled?: boolean;
  wrap?: boolean;
  onOptionsChange?: (options: string[]) => void;
}) {
  useI18n();
  const { patch, workspace, navigate, create, runCommand, notify } = useWorkspace();
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState('');
  const value = page.values[column.id];
  const change = (next: Page['values'][string]) => {
    if (column.system && !page.templateFor) {
      void runCommand('relation.set', {
        pageId: page.id,
        propertyId: column.id,
        ids: Array.isArray(next) ? next : next ? [String(next)] : [],
      }).catch((error) => notify(error instanceof Error ? error.message : String(error)));
    } else {
      patch(page.id, { values: { ...page.values, [column.id]: next } });
    }
  };
  if (column.type === 'person')
    return (
      <PeoplePicker
        value={value}
        onChange={change}
        label={column.name}
        single={column.personLimit === 1}
        disabled={disabled}
      />
    );
  if (column.type === 'files')
    return <FilesPicker value={value} onChange={change} label={column.name} disabled={disabled} />;
  if (isSystemProperty(column)) {
    const person =
      column.type === 'createdBy' ? page.createdBy : column.type === 'editedBy' ? page.editedBy : undefined;
    return (
      <span className="property-computed" aria-label={column.name} title={mt('Filled automatically by the system', '由系统自动填写')}>
        {person ? (
          <PersonBadge person={person} />
        ) : column.type === 'createdTime' || column.type === 'editedTime' ? (
          new Date(column.type === 'createdTime' ? page.createdAt : page.updatedAt).toLocaleString(locale())
        ) : (
          String(readProperty(page, column, workspace!.pages) || mt('Empty', '空'))
        )}
      </span>
    );
  }
  if (column.type === 'button') {
    const buttonCfg = column.button || { label: column.name, actions: [] };
    return (
      <Suspense
        fallback={
          <div className="note-action-button">
            <button type="button" className="button-main" disabled>
              {buttonCfg.label || mt('Button', '按钮')}
            </button>
          </div>
        }
      >
        <LazyButtonControl
          pageId={page.id}
          propertyId={column.id}
          config={buttonCfg}
          disabled={disabled}
        />
      </Suspense>
    );
  }
  if (column.type === 'date')
    return (
      <DateInput
        label={column.name}
        value={value}
        onChange={change}
        disabled={disabled}
        pageId={page.id}
        propertyId={column.id}
      />
    );
  if (column.type === 'formula' || column.type === 'rollup') {
    const result = computeProperty(page, column, workspace!.pages);
    return (
      <span
        className={`property-computed ${result.ok ? '' : 'formula-error'}`}
        title={!result.ok ? result.error : undefined}
      >
        {result.ok ? (
          column.type === 'rollup' &&
          column.calculation?.startsWith('percent_') &&
          typeof result.value === 'number' ? (
            `${result.value.toLocaleString(locale(), { maximumFractionDigits: 2 })}%`
          ) : (
            <FormulaResult value={result.value} />
          )
        ) : (
          <>
            <CircleAlert size={13} aria-hidden="true" /> {result.error}
          </>
        )}
      </span>
    );
  }
  if (column.type === 'relation') {
    const ids = relationIds(page, column, workspace!.pages);
    const index = pageIndex(workspace!.pages);
    const related = ids
      .map((id) => index.get(id))
      .filter((p): p is Page => Boolean(p && !p.trashedAt));
    const choices = picker ? workspace!.pages.filter(
      (p) =>
        p.parentId === column.relationTo &&
        !p.trashedAt &&
        !p.templateFor &&
        (isTemplatePage(page, workspace!.pages) || !isTemplatePage(p, workspace!.pages)) &&
        (!column.system || p.id !== page.id) &&
        p.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
    ) : [];
    const select = (id: string) =>
      change(
        ids.includes(id)
          ? ids.filter((value) => value !== id)
          : column.system === 'parentItem'
            ? [id]
            : [...ids, id],
      );
    return (
      <div className="relation-property">
        {related.map((p) => (
          <button className="relation-link" key={p.id} onClick={() => navigate(p.id)}>
            <PageIcon icon={p.icon} size={13} />
            {p.title || mt('Untitled', '无标题')}
          </button>
        ))}
        <button
          className="relation-add"
          aria-label={column.name}
          disabled={disabled}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setPicker({ x: rect.left, y: rect.bottom + 4 });
            setQuery('');
          }}
        >
          {related.length ? <Plus size={13} /> : mt('Empty', '空')}
        </button>
        {picker && (
          <Popover {...picker} onClose={() => setPicker(null)} width={310}>
            <div className="picker-heading">
              {mt(`Relate to ${workspace!.pages.find((p) => p.id === column.relationTo)?.title || 'Database'}`,
                `关联到 ${workspace!.pages.find((p) => p.id === column.relationTo)?.title || '数据库'}`)}
            </div>
            <input
              className="menu-search"
              placeholder={mt('Search related pages…', '搜索关联页面…')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {choices.map((p) => (
              <MenuItem
                key={p.id}
                checked={ids.includes(p.id)}
                icon={<PageIcon icon={p.icon} size={15} />}
                onClick={() => select(p.id)}
              >
                {p.title || mt('Untitled', '无标题')}
              </MenuItem>
            ))}
            {query.trim() && column.relationTo && (
              <MenuItem
                icon={<Plus size={14} />}
                onClick={() => {
                  const record = create({ parentId: column.relationTo, title: query.trim() }, false);
                  select(record.id);
                  setQuery('');
                }}
              >
                {mt(`New “${query.trim()}”`, `新建「${query.trim()}」`)}
              </MenuItem>
            )}
            <div className="menu-divider" />
            <MenuItem
              onClick={() => {
                change([]);
                setPicker(null);
              }}
            >
              {mt('Clear relation', '清空关联')}
            </MenuItem>
          </Popover>
        )}
      </div>
    );
  }
  if (column.type === 'checkbox')
    return (
      <input
        aria-label={column.name}
        className="property-checkbox"
        type="checkbox"
        disabled={disabled}
        checked={!!value}
        onChange={(e) => change(e.target.checked)}
      />
    );
  if (isSelectProperty(column) || column.type === 'multiSelect') {
    const selected = Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : value
        ? [String(value)]
        : [];
    const choose = (option: string) => {
      if (column.type === 'multiSelect')
        change(selected.includes(option) ? selected.filter((v) => v !== option) : [...selected, option]);
      else {
        change(option);
        setPicker(null);
      }
    };
    const createOption = async () => {
      const name = query.trim();
      if (!name) return;
      if (column.type === 'status') {
        // Status options live in status groups, so create them through the
        // single writer instead of patching the flat option list locally.
        const targetDbId = page.parentId || page.templateFor;
        const owner =
          workspace!.pages.find(
            (candidate) =>
              candidate.id === targetDbId &&
              !candidate.trashedAt &&
              candidate.database?.columns.some((c) => c.id === column.id),
          ) ||
          workspace!.pages.find(
            (candidate) =>
              !candidate.trashedAt && candidate.database?.columns.some((c) => c.id === column.id),
          );
        if (!owner?.database) return;
        try {
          await runCommand('property.update', {
            databaseId: owner.id,
            propertyId: column.id,
            optionEdit: { kind: 'create', name, color: 'gray', bucket: 'todo' },
          });
          choose(name);
          setQuery('');
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      if (!onOptionsChange) return;
      onOptionsChange([...(column.options || []), name]);
      choose(name);
      setQuery('');
    };
    return (
      <>
        <button
          className="property-select"
          aria-label={column.name}
          disabled={disabled}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setPicker({ x: rect.left, y: rect.bottom + 4 });
            setQuery('');
          }}
        >
          {selected.length ? (
            selected.map((option) => (
              <Tag key={option} value={option} options={column.options} column={column} />
            ))
          ) : (
            <span className="property-empty">{mt('Empty', '空')}</span>
          )}
        </button>
        {picker && (
          <Popover {...picker} onClose={() => setPicker(null)}>
            <input
              className="menu-search"
              placeholder={mt('Select or create an option…', '选择或创建选项…')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {(column.type === 'status' ? statusGroupOrder : [undefined]).map((group) => (
              <div key={group || 'options'}>
                {group && <div className="picker-heading">{statusGroupLabel(group)}</div>}
                {(group ? column.statusGroups?.[group] || [] : column.options || [])
                  .filter((o) => o.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
                  .map((option) => (
                    <MenuItem key={option} checked={selected.includes(option)} onClick={() => choose(option)}>
                      <Tag value={option} options={column.options} column={column} />
                    </MenuItem>
                  ))}
              </div>
            ))}
            {query.trim() &&
              !column.options?.includes(query.trim()) &&
              (column.type === 'status' || onOptionsChange) && (
                <MenuItem icon={<Plus size={14} />} onClick={createOption}>
                  {mt(`Create “${query.trim()}”`, `创建「${query.trim()}」`)}
                </MenuItem>
              )}
            <div className="menu-divider" />
            <MenuItem
              icon={<X size={14} />}
              disabled={!selected.length}
              onClick={() => {
                change(column.type === 'multiSelect' ? [] : '');
                setPicker(null);
              }}
            >
              {mt('Clear', '清空')}
            </MenuItem>
          </Popover>
        )}
      </>
    );
  }
  if (['url', 'email', 'phone'].includes(column.type))
    return (
      <div className="property-contact">
        <input
          className="property-input"
          aria-label={column.name}
          placeholder={mt('Empty', '空')}
          disabled={disabled}
          type={column.type === 'email' ? 'email' : column.type === 'phone' ? 'tel' : 'text'}
          value={String(value || '')}
          onChange={(event) => change(event.target.value)}
        />
        {value && (
          <button
            aria-label={mt(`Open ${column.name}`, `打开${column.name}`)}
            type="button"
            onClick={() => {
              const url =
                column.type === 'email'
                  ? `mailto:${value}`
                  : column.type === 'phone'
                    ? `tel:${value}`
                    : String(value);
              if (window.native) void window.native.openExternal(url);
              else window.open(url, '_blank', 'noopener,noreferrer');
            }}
          >
            <ArrowUpRight size={14} />
          </button>
        )}
      </div>
    );
  if (column.type === 'text' && wrap)
    return <textarea
      className="property-input"
      aria-label={column.name}
      rows={1}
      style={{ fieldSizing: 'content', resize: 'none', display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      placeholder={mt('Empty', '空')}
      disabled={disabled}
      value={typeof value === 'string' ? value : ''}
      onChange={(event) => change(event.target.value)}
    />;
  return (
    <input
      className="property-input"
      aria-label={column.name}
      type={column.type === 'number' ? 'number' : 'text'}
      placeholder={mt('Empty', '空')}
      disabled={disabled}
      value={typeof value === 'string' || typeof value === 'number' ? value : ''}
      onChange={(e) =>
        change(column.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)
      }
    />
  );
}

export function PropertyEditor({
  column,
  page,
  onSave,
  onDelete,
  onClose,
}: {
  column: Property;
  page: Page;
  onSave: (p: Property, renames?: Record<string, string>) => void | boolean | Promise<void | boolean>;
  onDelete?: () => void | boolean | Promise<void | boolean>;
  onClose: () => void;
}) {
  useI18n();
  const { workspace, setModal } = useWorkspace();
  const [formula, setFormula] = useState(column.formula || '');
  const [editingFormula, setEditingFormula] = useState(false);
  const [name, setName] = useState(column.name);
  const [type, setType] = useState(column.type);
  const optionDrafts = (property: Property) =>
    (property.options || []).map((name, index) => ({
      id: String(index),
      original: name,
      name,
      group: statusGroup(property, name),
      color:
        property.optionColors?.[name] ||
        (property.type === 'status'
          ? { todo: 'gray', doing: 'blue', done: 'green' }[statusGroup(property, name)]
          : tagTone(name, index)),
    }));
  const [optionRows, setOptionRows] = useState(optionDrafts(column));
  const [initialStatus, setInitialStatus] = useState(column.defaultStatus || '');
  const [idPrefix, setIdPrefix] = useState(
    column.idPrefix ??
      page.title
        .replace(/[^\p{L}\p{N}_-]/gu, '')
        .slice(0, 10)
        .toUpperCase(),
  );
  const [singlePerson, setSinglePerson] = useState(column.personLimit === 1);
  const [relationTo, setRelationTo] = useState(column.relationTo || page.id);
  const [relationProperty, setRelationProperty] = useState(
    column.relationProperty || page.database!.columns.find((c) => c.type === 'relation')?.id || '',
  );
  const [targetProperty, setTargetProperty] = useState(column.targetProperty || 'title');
  const [calculation, setCalculation] = useState<Property['calculation']>(column.calculation || 'count');
  const targetId = page.database!.columns.find((c) => c.id === relationProperty)?.relationTo;
  const target = workspace!.pages.find((p) => p.id === targetId);
  return (
    <>
      <Modal title={mt('Edit property', '编辑属性')} onClose={onClose} className="property-modal">
        <form
          className="modal-body"
          onSubmit={async (e) => {
            e.preventDefault();
            const renames = Object.fromEntries(
              optionRows
                .filter((row) => row.original && row.original !== row.name.trim())
                .map((row) => [row.original, row.name.trim()]),
            );
            const names = optionRows.map((row) => row.name.trim()).filter(Boolean);
            const saved = await onSave(
              {
                ...column,
                name: name.trim() || mt('Property', '属性'),
                type,
                options: names,
                optionColors: Object.fromEntries(optionRows.map((row) => [row.name.trim(), row.color])),
                statusGroups:
                  type === 'status'
                    ? (Object.fromEntries(
                        statusGroupOrder.map((group) => [
                          group,
                          optionRows
                            .filter((row) => row.group === group)
                            .map((row) => row.name.trim())
                            .filter(Boolean),
                        ]),
                      ) as Record<StatusGroup, string[]>)
                    : undefined,
                defaultStatus: renames[initialStatus] || initialStatus,
                idPrefix,
                personLimit: singlePerson ? 1 : undefined,
                relationTo,
                relationProperty,
                targetProperty,
                calculation,
                formula,
              },
              renames,
            );
            if (saved !== false) {
              onClose();
              if (type === 'button') setModal({ type: 'button', pageId: page.id, propertyId: column.id });
            }
          }}
        >
          <label className="field-label">
            {mt('Property name', '属性名称')}
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={mt('Property name', '属性名称')} />
          </label>
          <label className="field-label">
            {mt('Property type', '属性类型')}
            <AppSelect
              aria-label={mt('Property type', '属性类型')}
              disabled={!!column.system}
              value={type}
              onChange={(e) => {
                const next = e.target.value as PropertyType;
                setType(next);
                if (next === 'status') {
                  const normalized = normalizeProperty({
                    ...column,
                    type: next,
                    options: optionRows.map((row) => row.name),
                    statusGroups: undefined,
                  });
                  setOptionRows(optionDrafts(normalized));
                  setInitialStatus(normalized.defaultStatus || '');
                }
              }}
            >
              {propertyTypes.map((p) => (
                <option key={p.type} value={p.type}>
                  {propertyTypeLabel(p.type)}
                </option>
              ))}
            </AppSelect>
          </label>
          {['select', 'multiSelect', 'status'].includes(type) && (
            <div className="option-settings">
              <label className="field-label">{type === 'status' ? mt('Status options and groups', '状态选项与分组') : mt('Options and colors', '选项与颜色')}</label>
              {optionRows.map((row, index) => (
                <div className="option-setting-row" key={row.id}>
                  <input
                    aria-label={mt(`Option name ${index + 1}`, `选项名称 ${index + 1}`)}
                    value={row.name}
                    placeholder={mt('Option name', '选项名称')}
                    onChange={(event) =>
                      setOptionRows(
                        optionRows.map((value) =>
                          value.id === row.id ? { ...value, name: event.target.value } : value,
                        ),
                      )
                    }
                  />
                  {type === 'status' && (
                    <AppSelect
                      aria-label={mt(`Status group ${index + 1}`, `状态分组 ${index + 1}`)}
                      value={row.group}
                      onChange={(event) =>
                        setOptionRows(
                          optionRows.map((value) =>
                            value.id === row.id
                              ? { ...value, group: event.target.value as StatusGroup }
                              : value,
                          ),
                        )
                      }
                    >
                      {statusGroupOrder.map((group) => (
                        <option key={group} value={group}>
                          {statusGroupLabel(group)}
                        </option>
                      ))}
                    </AppSelect>
                  )}
                  <AppSelect
                    aria-label={mt(`Option color ${index + 1}`, `选项颜色 ${index + 1}`)}
                    value={row.color}
                    onChange={(event) =>
                      setOptionRows(
                        optionRows.map((value) =>
                          value.id === row.id ? { ...value, color: event.target.value } : value,
                        ),
                      )
                    }
                  >
                    {propertyColors.map((color) => (
                      <option key={color} value={color}>
                        {mt(colorLabels[color]?.[0] ?? color, colorLabels[color]?.[1] ?? color)}
                      </option>
                    ))}
                  </AppSelect>
                  <button
                    type="button"
                    aria-label={mt('Move option up', '上移选项')}
                    disabled={!index}
                    onClick={() => {
                      const next = [...optionRows];
                      [next[index - 1], next[index]] = [next[index], next[index - 1]];
                      setOptionRows(next);
                    }}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={mt('Move option down', '下移选项')}
                    disabled={index === optionRows.length - 1}
                    onClick={() => {
                      const next = [...optionRows];
                      [next[index + 1], next[index]] = [next[index], next[index + 1]];
                      setOptionRows(next);
                    }}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    aria-label={mt('Delete option', '删除选项')}
                    onClick={() => setOptionRows(optionRows.filter((value) => value.id !== row.id))}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  setOptionRows([
                    ...optionRows,
                    { id: crypto.randomUUID(), original: '', name: '', group: 'todo', color: 'gray' },
                  ])
                }
              >
                <Plus size={13} />
                {mt('Add option', '添加选项')}
              </button>
              {type === 'status' && (
                <label className="field-label">
                  {mt('Default status', '默认状态')}
                  <AppSelect
                    aria-label={mt('Default status', '默认状态')}
                    value={initialStatus}
                    onChange={(event) => setInitialStatus(event.target.value)}
                  >
                    {optionRows.map((row) => (
                      <option key={row.id} value={row.name}>
                        {row.name}
                      </option>
                    ))}
                  </AppSelect>
                </label>
              )}
            </div>
          )}
          {type === 'uniqueId' && (
            <label className="field-label">
              {mt('ID prefix', '编号前缀')}
              <input
                aria-label={mt('ID prefix', '编号前缀')}
                value={idPrefix}
                onChange={(event) => setIdPrefix(event.target.value)}
              />
              <small>{mt('Numbering starts at 1; deleted records are not reused.', '自动从 1 编号；删除记录后不复用编号。')}</small>
            </label>
          )}
          {type === 'person' && (
            <label className="setting-checkbox">
              <input
                type="checkbox"
                checked={singlePerson}
                onChange={(event) => setSinglePerson(event.target.checked)}
              />
              {mt('Allow only one person', '只允许选择一人')}
            </label>
          )}
          {['createdTime', 'editedTime', 'createdBy', 'editedBy'].includes(type) && (
            <p className="muted">{mt('This property is filled automatically by the system and cannot be edited in records.', '此属性由系统自动填写，记录中不可手动修改。')}</p>
          )}
          {type === 'formula' && (
            <div className="property-formula-summary">
              <code>{formula || mt('No formula set yet', '尚未设置公式')}</code>
              <button type="button" className="secondary-button" onClick={() => setEditingFormula(true)}>
                {mt('Edit formula', '编辑公式')}
              </button>
            </div>
          )}
          {type === 'relation' && (
            <label className="field-label">
              {mt('Related database', '关联的数据库')}
              <AppSelect
                aria-label={mt('Related database', '关联的数据库')}
                disabled={!!column.system}
                value={relationTo}
                onChange={(e) => setRelationTo(e.target.value)}
              >
                {workspace!.pages
                  .filter((p) => p.database && !p.trashedAt)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title || mt('Untitled', '无标题')}
                    </option>
                  ))}
              </AppSelect>
            </label>
          )}
          {type === 'rollup' && (
            <>
              <label className="field-label">
                {mt('Related property', '关联属性')}
                <AppSelect
                  aria-label={mt('Related property', '关联属性')}
                  value={relationProperty}
                  onChange={(e) => setRelationProperty(e.target.value)}
                >
                  <option value="">{mt('Choose a relation property', '选择一个关联属性')}</option>
                  {page
                    .database!.columns.filter((c) => c.type === 'relation')
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </AppSelect>
              </label>
              <label className="field-label">
                {mt('Target property', '目标属性')}
                <AppSelect
                  aria-label={mt('Target property', '目标属性')}
                  value={targetProperty}
                  onChange={(e) => setTargetProperty(e.target.value)}
                >
                  <option value="title">{mt('Name', '名称')}</option>
                  {target?.database?.columns
                    .filter((c) => !['rollup', 'relation'].includes(c.type))
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </AppSelect>
              </label>
              <label className="field-label">
                {mt('Calculation', '计算方式')}
                <AppSelect
                  aria-label={mt('Calculation', '计算方式')}
                  value={calculation}
                  onChange={(e) => setCalculation(e.target.value as Property['calculation'])}
                >
                  {[
                    ['count', 'Count all', '计数全部'],
                    ['show_original', 'Show original', '显示原始值'],
                    ['show', 'Show unique values', '显示唯一值'],
                    ['count_values', 'Count non-empty values', '计数非空值'],
                    ['count_unique', 'Count unique values', '计数唯一值'],
                    ['empty', 'Count empty records', '计数空记录'],
                    ['count_not_empty', 'Count non-empty records', '计数非空记录'],
                    ['percent_empty', 'Percent empty', '空记录百分比'],
                    ['percent_filled', 'Percent filled', '非空记录百分比'],
                    ['sum', 'Sum', '求和'],
                    ['average', 'Average', '平均值'],
                    ['median', 'Median', '中位数'],
                    ['min', 'Min', '最小值'],
                    ['max', 'Max', '最大值'],
                    ['range', 'Range', '极差'],
                    ['earliest_date', 'Earliest date', '最早日期'],
                    ['latest_date', 'Latest date', '最晚日期'],
                  ].map(([value, en, zh]) => (
                    <option key={value} value={value}>
                      {mt(en, zh)}
                    </option>
                  ))}
                </AppSelect>
              </label>
            </>
          )}
          <div className="modal-actions">
            {onDelete && (
              <button
                type="button"
                className="text-button danger"
                onClick={async () => {
                  if ((await onDelete()) !== false) onClose();
                }}
              >
                <Trash2 size={14} />
                {mt('Delete property', '删除属性')}
              </button>
            )}
            <button
              type="submit"
              className="primary-button"
              disabled={type === 'rollup' && !relationProperty}
            >
              {mt('Done', '完成')}
            </button>
          </div>
        </form>
      </Modal>
      {editingFormula && (
        <FormulaEditor
          page={page}
          column={{ ...column, name, type: 'formula', formula }}
          onSave={setFormula}
          onClose={() => setEditingFormula(false)}
        />
      )}
    </>
  );
}
