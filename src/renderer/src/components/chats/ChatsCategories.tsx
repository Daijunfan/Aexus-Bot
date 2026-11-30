import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatsSubpage } from '../../../../shared/view'
import { useSelectionMotion } from '../../chat/useSelectionMotion'
import { isImeComposing } from '../../utils/clientPlatform'
import { Icon } from '../Icon'
import { MessageMenu } from '../MessageMenu'
import { MessageWorkspace } from '../MessageWorkspace'

export type ChatsCategory = { id: string; name: string; members: string[] }
export type CategoryCandidate = { id: string; title: string; description: string; avatar?: ReactNode }
type CategoryList = { categories: ChatsCategory[]; selected?: string }
const CATEGORY_STORAGE = 'aexus.chats-categories'
const EMPTY_LIST: CategoryList = { categories: [] }

export function useChatsCategories(scope: ChatsSubpage) {
  const [state, setState] = useState<Partial<Record<ChatsSubpage, CategoryList>>>(() => {
    try { return JSON.parse(localStorage.getItem(CATEGORY_STORAGE) ?? '{}') ?? {} }
    catch { return {} }
  })
  useEffect(() => {
    try { localStorage.setItem(CATEGORY_STORAGE, JSON.stringify(state)) } catch { /* The current window still keeps its categories. */ }
  }, [state])

  const list = state[scope] ?? EMPTY_LIST
  const update = (change: (previous: CategoryList) => CategoryList) =>
    setState((previous) => ({ ...previous, [scope]: change(previous[scope] ?? EMPTY_LIST) }))
  const selected = list.categories.find((item) => item.id === list.selected)

  return {
    categories: list.categories,
    selected,
    select: (id?: string) => update((previous) => id === previous.selected ? previous : { ...previous, selected: id }),
    save: (category: ChatsCategory) => update((previous) => ({
      selected: category.id,
      categories: previous.categories.some((item) => item.id === category.id)
        ? previous.categories.map((item) => item.id === category.id ? category : item)
        : [...previous.categories, category],
    })),
    remove: (id: string) => update((previous) => ({
      selected: previous.selected === id ? undefined : previous.selected,
      categories: previous.categories.filter((item) => item.id !== id),
    })),
    assign: (id: string, selectedIds: Set<string>) => update((previous) => ({
      ...previous,
      categories: previous.categories.map((item) => {
        const has = item.members.includes(id)
        if (has === selectedIds.has(item.id)) return item
        return { ...item, members: has ? item.members.filter((member) => member !== id) : [...item.members, id] }
      }),
    })),
  }
}

export function ChatsCategoryRail({ categories, selected, candidates, isZh, onSelect, onEdit, onRemove }: {
  categories: ChatsCategory[]
  selected?: string
  candidates: CategoryCandidate[]
  isZh: boolean
  onSelect: (id?: string) => void
  onEdit: (category: ChatsCategory) => void
  onRemove: (id: string) => void
}) {
  const rail = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ category: ChatsCategory; trigger: HTMLButtonElement; x: number; y: number }>()
  const selectedChip = '.chats-category-pill[data-selected="true"]'
  useSelectionMotion(rail, selectedChip, `${selected}:${categories.map((item) => item.name).join(',')}`)
  useEffect(() => {
    rail.current?.querySelector(selectedChip)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])

  const visibleIds = new Set(candidates.map((item) => item.id))
  const enterMenu = (category: ChatsCategory, trigger: HTMLButtonElement) => {
    const box = trigger.getBoundingClientRect()
    setMenu({ category, trigger, x: box.left, y: box.bottom + 5 })
  }
  return (
    <div className="chats-category-row">
      <div ref={rail} className="chats-category-rail" role="group" aria-label={isZh ? '会话分类' : 'Conversation categories'}
        onWheel={(event) => {
          const target = event.currentTarget
          if (target.scrollWidth > target.clientWidth && Math.abs(event.deltaY) > Math.abs(event.deltaX)) target.scrollLeft += event.deltaY
        }}
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
          const index = items.indexOf(event.target as HTMLButtonElement)
          if (index < 0) return
          const step = event.key === 'ArrowRight' ? 1 : -1
          const next = items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + step + items.length) % items.length]
          event.preventDefault()
          next?.focus()
        }}>
        <button type="button" className="chats-category-pill" data-selected={!selected}
          aria-pressed={!selected} onClick={() => onSelect()}>
          {isZh ? '全部' : 'All'}
        </button>
        {categories.map((item) => {
          const count = item.members.filter((id) => visibleIds.has(id)).length
          return (
            <button type="button" key={item.id} className="chats-category-pill" data-selected={selected === item.id}
              aria-pressed={selected === item.id} title={item.name} onClick={() => onSelect(item.id)}
              onContextMenu={(event) => { event.preventDefault(); enterMenu(item, event.currentTarget) }}>
              <span>{item.name}</span><small>{count}</small>
            </button>
          )
        })}
      </div>
      {selected && <button type="button" className="chats-icon-btn chats-category-more"
        aria-label={isZh ? '当前分类操作' : 'Current category options'}
        title={isZh ? '当前分类操作' : 'Current category options'} aria-haspopup="menu"
        onClick={(event) => {
          const item = categories.find((category) => category.id === selected)
          if (item) enterMenu(item, event.currentTarget)
        }}><Icon name="ellipsis" /></button>}
      {menu && <MessageMenu anchor={menu} trigger={menu.trigger} label={menu.category.name} onClose={() => setMenu(undefined)}>
        <button type="button" role="menuitem" onClick={() => { onEdit(menu.category); setMenu(undefined) }}>
          <Icon name="edit" />{isZh ? '编辑分类' : 'Edit category'}
        </button>
        <button type="button" role="menuitem" onClick={() => { onRemove(menu.category.id); setMenu(undefined) }}>
          <Icon name="trash" />{isZh ? '删除分类' : 'Delete category'}
        </button>
        <small className="messenger-menu-note">{isZh ? '聊天记录会保留。' : 'Conversations are kept.'}</small>
      </MessageMenu>}
    </div>
  )
}

export function ChatsCategoryEditor({ initial, member, categories, candidates, isZh, theme, onSave, onClose }: {
  initial?: ChatsCategory
  member?: CategoryCandidate
  categories: ChatsCategory[]
  candidates: CategoryCandidate[]
  isZh: boolean
  theme: 'light' | 'dark'
  onSave: (category: ChatsCategory) => void
  onClose: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [query, setQuery] = useState('')
  const [members, setMembers] = useState(() => new Set(initial?.members ?? (member ? [member.id] : [])))
  const term = query.trim().toLocaleLowerCase()
  const visible = candidates.filter((item) => `${item.title} ${item.description}`.toLocaleLowerCase().includes(term))
  const duplicate = categories.some((item) => item.id !== initial?.id && item.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase())
  const save = () => {
    if (name.trim() && !duplicate) onSave({ id: initial?.id ?? crypto.randomUUID(), name: name.trim(), members: [...members] })
  }

  return (
    <MessageWorkspace size="sm" className="chats-category-workspace" data-theme={theme} icon="tag"
      title={initial ? (isZh ? '编辑分类' : 'Edit category') : (isZh ? '新建分类' : 'New category')}
      initialFocus="[name=chats-category-name]" onClose={onClose}
      footer={<>
        <button type="button" onClick={onClose}>{isZh ? '取消' : 'Cancel'}</button>
        <button type="button" className="primary" disabled={!name.trim() || duplicate} onClick={save}>
          {initial ? (isZh ? '保存分类' : 'Save category') : (isZh ? '创建分类' : 'Create category')}
        </button>
      </>}>
      <label className="chats-category-field">
        <span>{isZh ? '分类名称' : 'Category name'}</span>
        <input name="chats-category-name" value={name} maxLength={48} placeholder={isZh ? '例如：研究、日常' : 'e.g. Research'}
          onChange={(event) => setName(event.target.value)} aria-invalid={duplicate || undefined}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isImeComposing(event.nativeEvent)) {
              event.preventDefault()
              save()
            }
          }} />
      </label>
      {duplicate && <p className="chats-category-error" role="alert">{isZh ? '这个名称已被使用。' : 'This name is already in use.'}</p>}
      {candidates.length > 0 && <>
        <label className="chats-category-search">
          <Icon name="search" />
          <input type="search" aria-label={isZh ? '搜索可归类会话' : 'Find conversations'}
            placeholder={isZh ? '搜索会话…' : 'Find conversations…'}
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <div className="chats-category-choices">
          {visible.map((item) => (
            <label key={item.id}>
              {item.avatar && <span className="chats-category-avatar">{item.avatar}</span>}
              <span><strong>{item.title}</strong><small>{item.description}</small></span>
              <input type="checkbox" checked={members.has(item.id)}
                aria-label={isZh ? `加入 ${item.title}` : `Include ${item.title}`}
                onChange={() => setMembers((previous) => {
                  const next = new Set(previous)
                  if (next.has(item.id)) next.delete(item.id)
                  else next.add(item.id)
                  return next
                })} />
            </label>
          ))}
          {!visible.length && <p role="status">{isZh ? '未找到匹配会话' : 'No matching conversations'}</p>}
        </div>
      </>}
      {!candidates.length && <p className="chats-category-note">{isZh ? '你可以先建分类，之后再加入会话。' : 'You can add conversations later.'}</p>}
    </MessageWorkspace>
  )
}

export function ChatsCategoryMembership({ item, categories, isZh, theme, onSave, onClose, onCreate }: {
  item: CategoryCandidate
  categories: ChatsCategory[]
  isZh: boolean
  theme: 'light' | 'dark'
  onSave: (ids: Set<string>) => void
  onClose: () => void
  onCreate: () => void
}) {
  const [selected, setSelected] = useState(() => new Set(categories.filter((category) => category.members.includes(item.id)).map((category) => category.id)))
  return (
    <MessageWorkspace size="sm" className="chats-category-workspace" data-theme={theme} icon="tag" title={isZh ? '加入分类' : 'Organize conversation'}
      subtitle={item.title} onClose={onClose} footer={<>
        <button type="button" onClick={onCreate}><Icon name="add" />{isZh ? '新建分类' : 'New category'}</button>
        <button type="button" className="primary" onClick={() => onSave(selected)}>{isZh ? '完成' : 'Done'}</button>
      </>}>
      <div className="chats-category-choices">
        {categories.map((category) => (
          <label key={category.id}>
            <span><strong>{category.name}</strong></span>
            <input type="checkbox" aria-label={category.name} checked={selected.has(category.id)} onChange={() => setSelected((previous) => {
              const next = new Set(previous)
              if (next.has(category.id)) next.delete(category.id)
              else next.add(category.id)
              return next
            })} />
          </label>
        ))}
      </div>
    </MessageWorkspace>
  )
}
