import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { SuggestionMenuController, type DefaultReactSuggestionItem, type SuggestionMenuProps } from '@blocknote/react';
import { filterSuggestionItems } from '@blocknote/core/extensions';
import { Plus, Settings2, Trash2 } from 'lucide-react';
import { useWorkspace } from '../store';
import { Modal } from '../ui';
import type { SlashCategory } from '../../../../shared/mission-notebook/types';
import { mt, useI18n } from '../i18nCatalog';

type SlashItem = DefaultReactSuggestionItem & { empty?: boolean };
type MenuProps = SuggestionMenuProps<SlashItem> & {
  categories: SlashCategory[]; active: string; query: string; choose: (id: string) => void;
  reorder: (categories: SlashCategory[]) => void; manage: () => void;
};

/** Highlight contiguous substring or fuzzy subsequence matches inside slash commands. */
function highlightSlashMatch(text: string, rawQuery: string): ReactNode {
  const query = rawQuery.trim();
  if (!query || !text) return text;
  const lowerText = text.toLocaleLowerCase();
  const lowerQuery = query.toLocaleLowerCase();
  const exactIndex = lowerText.indexOf(lowerQuery);
  if (exactIndex >= 0) {
    return (
      <>
        {text.slice(0, exactIndex)}
        <mark className="slash-match">{text.slice(exactIndex, exactIndex + query.length)}</mark>
        {text.slice(exactIndex + query.length)}
      </>
    );
  }
  const matched = new Set<number>();
  let qi = 0;
  for (let i = 0; i < lowerText.length && qi < lowerQuery.length; i++) {
    if (lowerText[i] === lowerQuery[qi]) {
      matched.add(i);
      qi += 1;
    }
  }
  if (qi < lowerQuery.length) return text;
  const nodes: ReactNode[] = [];
  let buffer = '';
  let inMatch = false;
  for (let i = 0; i < text.length; i++) {
    const isHit = matched.has(i);
    if (isHit !== inMatch) {
      if (buffer) {
        nodes.push(inMatch ? <mark className="slash-match" key={i}>{buffer}</mark> : buffer);
      }
      buffer = text[i];
      inMatch = isHit;
    } else {
      buffer += text[i];
    }
  }
  if (buffer) {
    nodes.push(inMatch ? <mark className="slash-match" key="end">{buffer}</mark> : buffer);
  }
  return nodes;
}

type GroupKey = 'basic' | 'database' | 'media' | 'advanced' | 'colors' | 'actions';

function canonicalGroup(group?: string): GroupKey {
  switch (group) {
    case 'Basic blocks':
    case '基本块':
    case '基础':
    case '基础区块':
      return 'basic';
    case 'Database':
    case '数据库':
      return 'database';
    case 'Media':
    case '媒体':
      return 'media';
    case 'Advanced':
    case '高级块':
    case '高级功能':
    case 'Others':
    case '其他':
    case 'Inline':
    case '行内':
      return 'advanced';
    case 'Colors':
    case '颜色':
      return 'colors';
    case 'Actions':
    case '操作':
      return 'actions';
    default:
      return 'basic';
  }
}

function groupLabel(key: GroupKey): string {
  switch (key) {
    case 'database':
      return mt('Database', '数据库');
    case 'media':
      return mt('Media', '媒体');
    case 'advanced':
      return mt('Advanced', '高级块');
    case 'colors':
      return mt('Colors', '颜色');
    case 'actions':
      return mt('Actions', '操作');
    default:
      return mt('Basic blocks', '基本块');
  }
}

/** Saved categories may use either language; show the current language for known groups. */
function displayGroupName(name: string): string {
  const key = canonicalGroup(name);
  return key === 'basic' && name !== 'Basic blocks' && name !== '基本块' && name !== '基础' && name !== '基础区块'
    ? name
    : groupLabel(key);
}

/** Stable command tokens include both localized labels and the item's stable key when present. */
function commandTokens(item: DefaultReactSuggestionItem): string[] {
  const key = (item as DefaultReactSuggestionItem & { key?: string }).key;
  return [item.title, ...(item.aliases || []), ...(key ? [key] : [])];
}

function matchesCommand(item: DefaultReactSuggestionItem, commands?: string[]): boolean {
  if (!commands?.length) return false;
  return commandTokens(item).some((token) => commands.includes(token));
}

function CategoryMenu({ items, selectedIndex, onItemClick, categories, active, query, choose, reorder, manage }: MenuProps) {
  useI18n();
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [selectedIndex]);
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current;
    if (!start || Math.abs(event.clientX - start.x) < 6 && !start.moved) return;
    start.moved = true;
    suppressClickRef.current = true;
    const tabs = Array.from(event.currentTarget.parentElement!.querySelectorAll<HTMLElement>('[data-category]'));
    const target = tabs.find(tab => { const r = tab.getBoundingClientRect(); return event.clientX >= r.left && event.clientX <= r.right; });
    const from = categories.findIndex(c => c.id === start.id), to = categories.findIndex(c => c.id === target?.dataset.category);
    if (to < 0 || from === to) return;
    const next = [...categories]; next.splice(to, 0, next.splice(from, 1)[0]); reorder(next);
  };
  const validCount = items.some((item) => item.empty) ? 0 : items.length;
  return <div id="bn-suggestion-menu" className="bn-suggestion-menu slash-category-menu">
    <div className="slash-category-tabs" role="tablist" aria-label={mt('Slash command categories', '斜杠命令分类')}>
      <button role="tab" aria-selected={active === 'all'} onClick={() => choose('all')}>{mt('All', '全部')}</button>
      {categories.map(category => <button key={category.id} role="tab" data-category={category.id}
        aria-selected={active === category.id} title={mt('Drag left or right to reorder categories', '左右拖动可调整分类顺序')}
        onPointerDown={event => { suppressClickRef.current = false; drag.current = { id: category.id, x: event.clientX, moved: false }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        onClick={() => { if (suppressClickRef.current) { suppressClickRef.current = false; return; } choose(category.id); }}>{displayGroupName(category.name)}</button>)}
      <button aria-label={mt('Manage command categories', '管理命令分类')} title={mt('Add, edit or delete categories', '添加、编辑或删除分类')} onClick={manage}><Settings2 size={16} /></button>
    </div>
    <div ref={list} className="slash-category-items" role="listbox" aria-label={mt('Slash commands', '斜杠命令')}>
      {items.map((item, index) => <button key={item.title} id={`bn-suggestion-menu-item-${index}`}
        role="option" aria-selected={selectedIndex === index} disabled={item.empty}
        onClick={() => onItemClick?.(item)}>
        <span className="slash-item-icon">{item.icon}</span>
        <span className="slash-item-copy">
          <strong>{item.empty ? item.title : highlightSlashMatch(item.title, query)}</strong>
          {item.subtext && <small>{item.empty ? item.subtext : highlightSlashMatch(item.subtext, query)}</small>}
        </span>
        {item.badge && <kbd className="slash-item-badge">{item.badge}</kbd>}
      </button>)}
    </div>
    <div className="slash-category-footer" aria-hidden="true">
      <span><kbd>↑↓</kbd> {mt('Navigate', '选择')}</span>
      <span><kbd>↵</kbd> {mt('Insert', '插入')}</span>
      <span><kbd>Esc</kbd> {mt('Close', '关闭')}</span>
      {validCount > 0 && <span className="slash-category-count">{validCount}</span>}
    </div>
  </div>;
}

export function CategorizedSlashMenu({ items }: { items: DefaultReactSuggestionItem[] }) {
  const { language } = useI18n();
  const { workspace, setting } = useWorkspace();
  const defaults = useMemo(() => {
    const groupOf = (item: DefaultReactSuggestionItem) => groupLabel(canonicalGroup(item.group));
    return (['basic', 'database', 'media', 'advanced', 'colors', 'actions'] as GroupKey[]).map((key) => {
      const name = groupLabel(key);
      return {
        id: name,
        name,
        commands: items.filter(item => groupOf(item) === name).flatMap(item => commandTokens(item)),
      };
    });
  }, [items, language]);
  const categories = workspace!.settings.slashCategories || defaults;
  const [active, setActive] = useState('all');
  const [editing, setEditing] = useState<SlashCategory[] | null>(null);
  const [editId, setEditId] = useState('');
  const queryRef = useRef('');
  const getItems = useCallback(async (query: string): Promise<SlashItem[]> => {
    queryRef.current = query;
    // Typed searches span every category; tabs narrow the bare slash menu.
    const commands = categories.find(c => c.id === active)?.commands;
    const sourceItems = active === 'all' || Boolean(query.trim()) ? items : items.filter(item => matchesCommand(item, commands));
    const filtered = filterSuggestionItems(sourceItems, query);
    return filtered.length ? filtered : [{ title: mt('No matching commands', '未找到匹配命令'), subtext: mt('Try another keyword or switch to All', '请尝试其他关键词或切换到全部'), empty: true, onItemClick: () => {} }];
  }, [items, active, categories]);
  const menuState = useRef({ categories, active, setActive, setting, setEditing, setEditId });
  menuState.current = { categories, active, setActive, setting, setEditing, setEditId };
  // Keep component identity stable when a tab or preference changes.
  const [Menu] = useState(() => (props: SuggestionMenuProps<SlashItem>) => {
    const s = menuState.current;
    return <CategoryMenu {...props} categories={s.categories} active={s.active} query={queryRef.current} choose={s.setActive}
      reorder={next => s.setting({ slashCategories: next })}
      manage={() => { s.setEditing(s.categories); s.setEditId(s.categories[0]?.id || ''); }} />;
  });
  const selected = editing?.find(category => category.id === editId);
  const change = (changes: Partial<SlashCategory>) => setEditing(editing!.map(c => c.id === editId ? { ...c, ...changes } : c));
  return <>
    <SuggestionMenuController triggerCharacter="/" getItems={getItems} suggestionMenuComponent={Menu} />
    {editing && <Modal title={mt('Manage command categories', '管理命令分类')} onClose={() => setEditing(null)} className="slash-category-editor">
      <div className="slash-category-edit-tabs">
        {editing.map(c => <button key={c.id} className={c.id === editId ? 'active' : ''} onClick={() => setEditId(c.id)}>{displayGroupName(c.name)}</button>)}
        <button onClick={() => { const c = { id: crypto.randomUUID(), name: mt('New category', '新分类'), commands: [] }; setEditing([...editing, c]); setEditId(c.id); }}><Plus size={14} />{mt('Add category', '添加分类')}</button>
      </div>
      {selected && <>
        <label>{mt('Category name', '分类名称')}<input aria-label={mt('Category name', '分类名称')} value={selected.name} onChange={e => change({ name: e.target.value })} /></label>
        <p>{mt('Choose the commands for this category. A command can belong to several categories.', '选择要放入此分类的命令。一个命令可属于多个分类。')}</p>
        <div className="slash-category-choices">{items.map(item => <label key={item.title}>
          <input type="checkbox" checked={matchesCommand(item, selected.commands)} onChange={e => {
            const tokens = commandTokens(item);
            const nextCommands = e.target.checked
              ? [...new Set([...selected.commands, ...tokens])]
              : selected.commands.filter(c => !tokens.includes(c));
            change({ commands: nextCommands });
          }} />{item.title}
        </label>)}</div>
        <button className="danger" onClick={() => { const next = editing.filter(c => c.id !== editId); setEditing(next); setEditId(next[0]?.id || ''); }}><Trash2 size={14} />{mt('Delete category', '删除分类')}</button>
      </>}
      <div className="modal-actions"><button className="secondary-button" onClick={() => setEditing(null)}>{mt('Cancel', '取消')}</button><button className="primary-button"
        disabled={editing.some(c => !c.name.trim())} onClick={() => { setting({ slashCategories: editing.map(c => ({ ...c, name: c.name.trim() })) }); if (!editing.some(c => c.id === active)) setActive('all'); setEditing(null); }}>{mt('Save categories', '保存分类')}</button></div>
    </Modal>}
  </>;
}
