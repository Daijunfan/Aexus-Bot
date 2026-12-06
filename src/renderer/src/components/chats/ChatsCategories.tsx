import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  builtinChatsCategoryPreset,
  CHATS_CATEGORY_PRESETS,
  inChatsCategory,
  isBuiltinChatsCategory,
  type ChatCategoryDefinition,
  type ChatsCategoryInclude,
  type ChatsCategoryListResult,
} from '../../../../shared/chats'
import { api } from '../../api'
import { useSelectionMotion } from '../../chat/useSelectionMotion'
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../../chat/telegramRipple'
import { translate as uiText } from '../../i18n'
import { isImeComposing } from '../../utils/clientPlatform'
import { Icon } from '../Icon'
import { MessageMenu } from '../MessageMenu'
import { MessageWorkspace } from '../MessageWorkspace'

export type ChatsCategory = {
  id: string
  name: string
  members: string[]
  include?: ChatsCategoryInclude
  excluded?: string[]
  builtin?: boolean
  revision?: number
}

export type CategoryCandidate = {
  id: string
  kind: ChatsCategoryInclude
  title: string
  description: string
  avatar?: ReactNode
}

const SELECTION_STORAGE = 'aexus.chats-categories.unified-selected'

const DEFAULT_UNIFIED_CATEGORIES: ChatsCategory[] = CHATS_CATEGORY_PRESETS.map((preset) => ({
  id: preset.id,
  name: preset.name,
  members: [],
  include: preset.include,
  builtin: true,
  revision: 0,
}))

export function displayChatsCategoryName(category: Pick<ChatsCategory, 'id' | 'name'>, isZh: boolean): string {
  const preset = builtinChatsCategoryPreset(category.id)
  if (preset && category.name === preset.name) {
    if (preset.id === 'type:web') return uiText('Web AI', [], isZh ? 'zh-CN' : 'en')
    if (preset.id === 'type:dot-grok') return uiText('Cloud Bots', [], isZh ? 'zh-CN' : 'en')
    if (preset.id === 'type:board') return uiText('Board', [], isZh ? 'zh-CN' : 'en')
  }
  return category.name
}

function readSelectedCategory(): string | undefined {
  try {
    const raw = localStorage.getItem(SELECTION_STORAGE)
    return raw && raw.trim() ? raw.trim() : undefined
  } catch {
    return undefined
  }
}

function normalizeUnified(list?: ChatCategoryDefinition[]): ChatsCategory[] {
  if (!Array.isArray(list) || list.length === 0) return DEFAULT_UNIFIED_CATEGORIES
  return list.map((item) => ({
    id: item.id,
    name: item.name,
    members: Array.isArray(item.members) ? item.members : [],
    ...(item.include ? { include: item.include } : {}),
    ...(item.excluded?.length ? { excluded: item.excluded } : {}),
    ...(item.builtin || isBuiltinChatsCategory(item.id) ? { builtin: true } : {}),
    revision: item.revision,
  }))
}

export function useChatsCategories() {
  const [categories, setCategories] = useState<ChatsCategory[]>(DEFAULT_UNIFIED_CATEGORIES)
  const [selectedId, setSelectedId] = useState<string | undefined>(readSelectedCategory)
  const [loaded, setLoaded] = useState(false)
  const refreshInFlight = useRef<Promise<void> | null>(null)
  const refreshDirty = useRef(false)

  useEffect(() => {
    try {
      if (selectedId) localStorage.setItem(SELECTION_STORAGE, selectedId)
      else localStorage.removeItem(SELECTION_STORAGE)
    } catch {
      // Ignore storage write errors in restricted contexts.
    }
  }, [selectedId])

  const applyUnified = useCallback((rawList?: ChatCategoryDefinition[]) => {
    const next = normalizeUnified(rawList)
    setCategories(next)
    setLoaded(true)
    setSelectedId((prev) => (prev && !next.some((item) => item.id === prev) ? undefined : prev))
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    if (refreshInFlight.current) {
      refreshDirty.current = true
      return refreshInFlight.current
    }
    const req = api
      .call<ChatsCategoryListResult>('chats.category-list', { scope: 'all' })
      .then((res) => {
        applyUnified(res.unified ?? res.categories)
      })
      .catch(() => {
        setLoaded(true)
      })
      .finally(() => {
        refreshInFlight.current = null
        if (refreshDirty.current) {
          refreshDirty.current = false
          void refresh()
        }
      })
    refreshInFlight.current = req
    return req
  }, [applyUnified])

  useEffect(() => {
    void refresh()
    const off = api.onEvent((event) => {
      if (
        (event.channel === 'chats:changed' && event.payload?.kind === 'categories') ||
        event.channel === 'client:connected'
      ) {
        void refresh()
      }
    })
    return off
  }, [refresh])

  const selected = useMemo(
    () => (selectedId ? categories.find((item) => item.id === selectedId) : undefined),
    [categories, selectedId],
  )

  const select = useCallback((id?: string) => {
    setSelectedId((prev) => (prev === id ? prev : id))
  }, [])

  const save = useCallback(
    async (category: ChatsCategory, isEdit = false) => {
      const payload: Record<string, unknown> = {
        scope: 'all',
        name: category.name.trim(),
        members: category.members,
        include: category.include ?? null,
        excluded: category.excluded ?? [],
      }
      if (isEdit && category.id) {
        payload.id = category.id
        if (typeof category.revision === 'number') payload.expectedRevision = category.revision
      }
      const res = await api.call<{
        category: ChatCategoryDefinition
        unified?: ChatCategoryDefinition[]
        categories?: ChatCategoryDefinition[]
      }>('chats.category-save', payload)
      applyUnified(res.unified ?? res.categories)
      setSelectedId(res.category.id)
    },
    [applyUnified],
  )

  const remove = useCallback(
    async (id: string) => {
      const res = await api.call<{
        unified?: ChatCategoryDefinition[]
        categories?: ChatCategoryDefinition[]
      }>('chats.category-delete', { id, scope: 'all' })
      applyUnified(res.unified ?? res.categories)
    },
    [applyUnified],
  )

  const assign = useCallback(
    async (memberId: string, memberKind: ChatsCategoryInclude, selectedIds: Set<string>) => {
      const res = await api.call<{
        unified?: ChatCategoryDefinition[]
        categories?: ChatCategoryDefinition[]
      }>('chats.category-assign', {
        scope: 'all',
        memberId,
        memberKind,
        categoryIds: [...selectedIds],
      })
      applyUnified(res.unified ?? res.categories)
    },
    [applyUnified],
  )

  return {
    loaded,
    categories,
    selected,
    selectedId,
    select,
    save,
    remove,
    assign,
    refresh,
  }
}

export function ChatsCategoryRail({
  categories,
  selected,
  candidates,
  candidatesReady = true,
  dotGrokUnread = 0,
  isZh,
  onSelect,
  onCreate,
  onEdit,
  onRemove,
}: {
  categories: ChatsCategory[]
  selected?: string
  candidates: CategoryCandidate[]
  candidatesReady?: boolean
  dotGrokUnread?: number
  isZh: boolean
  onSelect: (id?: string) => void
  onCreate: () => void
  onEdit: (category: ChatsCategory) => void
  onRemove: (id: string) => void | Promise<void>
}) {
  const rail = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ category: ChatsCategory; trigger: HTMLButtonElement; x: number; y: number }>()
  const selectedChip = '.chats-category-chip[data-selected="true"]'

  useSelectionMotion(
    rail,
    selectedChip,
    `unified:${selected ?? ''}:${isZh ? 'zh' : 'en'}:${categories.map((item) => item.id + '=' + item.name).join(',')}`,
  )

  useEffect(() => {
    if (!selected) {
      rail.current?.scrollTo({ left: 0, behavior: 'smooth' })
      return
    }
    rail.current?.querySelector(selectedChip)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])

  useEffect(() => {
    const el = rail.current
    if (!el) return
    let raf = 0
    const applyOverflow = () => {
      raf = 0
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
      const left = el.scrollLeft > 2 ? 'true' : 'false'
      const right = maxScroll - el.scrollLeft > 2 ? 'true' : 'false'
      if (el.dataset.overflowLeft !== left) el.dataset.overflowLeft = left
      if (el.dataset.overflowRight !== right) el.dataset.overflowRight = right
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(applyOverflow)
    }
    applyOverflow()
    el.addEventListener('scroll', schedule, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    ro?.observe(el)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      el.removeEventListener('scroll', schedule)
      ro?.disconnect()
    }
  }, [categories.length, isZh, selected])

  const enterMenu = (category: ChatsCategory, trigger: HTMLButtonElement) => {
    const box = trigger.getBoundingClientRect()
    setMenu({ category, trigger, x: box.left, y: box.bottom + 5 })
  }

  return (
    <div
      className="chats-category-row"
      data-chats-category-scope="all"
      onPointerDownCapture={(event) => handleTelegramRipplePointerDown(event, '.chats-category-pill')}
      onClickCapture={(event) => handleTelegramRippleClick(event, '.chats-category-pill')}
    >
      <button
        type="button"
        className="chats-category-pill chats-category-all"
        data-selected={!selected}
        aria-pressed={!selected}
        onClick={() => onSelect()}
      >
        {isZh ? '全部' : 'All'}
      </button>
      <div
        ref={rail}
        className="chats-category-rail"
        role="group"
        aria-label={isZh ? 'Chats 分类' : 'Chats categories'}
        onWheel={(event) => {
          const target = event.currentTarget
          if (target.scrollWidth > target.clientWidth && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
            target.scrollLeft += event.deltaY
          }
        }}
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.chats-category-select')]
          const index = items.indexOf(event.target as HTMLButtonElement)
          if (index < 0) return
          const step = event.key === 'ArrowRight' ? 1 : -1
          const next = items[
            event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + step + items.length) % items.length
          ]
          event.preventDefault()
          next?.focus()
        }}
      >
        {categories.map((item) => {
          const builtin = Boolean(item.builtin || isBuiltinChatsCategory(item.id))
          const label = displayChatsCategoryName(item, isZh)
          const subpageAttr =
            item.id === 'type:web'
              ? 'web'
              : item.id === 'type:dot-grok'
                ? 'dot-grok'
                : item.id === 'type:board'
                  ? 'board'
                  : undefined
          const count = candidatesReady
            ? candidates.filter((candidate) => inChatsCategory(item, candidate)).length
            : item.members.length
          const isSelected = selected === item.id
          const showUnreadBadge = item.id === 'type:dot-grok' && dotGrokUnread > 0
          return (
            <div
              key={item.id}
              className="chats-category-chip"
              data-category-id={item.id}
              data-builtin={builtin || undefined}
              data-selected={isSelected}
              onContextMenu={(event) => {
                event.preventDefault()
                const btn = event.currentTarget.querySelector<HTMLButtonElement>('.chats-category-select')
                if (btn) enterMenu(item, btn)
              }}
            >
              <button
                type="button"
                id={subpageAttr ? `chats-tab-${subpageAttr}` : undefined}
                className="chats-category-pill chats-category-select"
                data-category-id={item.id}
                data-chats-subpage={subpageAttr}
                data-selected={isSelected}
                aria-pressed={isSelected}
                title={label}
                onClick={() => onSelect(item.id)}
                onKeyDown={(event) => {
                  if (!isImeComposing(event.nativeEvent) && event.key === 'ArrowDown' && !event.altKey) {
                    event.preventDefault()
                    enterMenu(item, event.currentTarget)
                  }
                }}
              >
                <span>{label}</span>
                {showUnreadBadge ? (
                  <small className="chats-subpage-badge" aria-label={isZh ? `${dotGrokUnread} 条未读` : `${dotGrokUnread} unread`}>
                    {dotGrokUnread > 99 ? '99+' : dotGrokUnread}
                  </small>
                ) : !builtin ? (
                  <small>{count}</small>
                ) : null}
              </button>
              {isSelected && (
                <button
                  type="button"
                  className="chats-category-chip-more"
                  aria-label={isZh ? `${label} 分类操作` : `Category options for ${label}`}
                  title={builtin ? (isZh ? '编辑分类' : 'Edit category') : (isZh ? '编辑或删除分类' : 'Edit or delete category')}
                  aria-haspopup="menu"
                  onClick={(event) => {
                    event.stopPropagation()
                    enterMenu(item, event.currentTarget)
                  }}
                >
                  <Icon name="ellipsis" />
                </button>
              )}
            </div>
          )
        })}
      </div>
      <button
        type="button"
        className="chats-icon-btn chats-category-create"
        data-chats-category-add="true"
        aria-label={isZh ? '新建分类' : 'New category'}
        title={isZh ? '新建分类' : 'New category'}
        aria-haspopup="dialog"
        onClick={onCreate}
      >
        <Icon name="add" />
      </button>
      {menu && (
        <MessageMenu
          anchor={menu}
          trigger={menu.trigger}
          label={displayChatsCategoryName(menu.category, isZh)}
          onClose={() => setMenu(undefined)}
        >
          <span className="messenger-menu-label">{displayChatsCategoryName(menu.category, isZh)}</span>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onEdit(menu.category)
              setMenu(undefined)
            }}
          >
            <Icon name="edit" />
            {isZh ? '编辑分类' : 'Edit category'}
          </button>
          {!(menu.category.builtin || isBuiltinChatsCategory(menu.category.id)) && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void onRemove(menu.category.id)
                  setMenu(undefined)
                }}
              >
                <Icon name="trash" />
                {isZh ? '删除分类' : 'Delete category'}
              </button>
              <small className="messenger-menu-note">
                {isZh ? '对话、机器人和讨论板都会保留。' : 'Conversations, bots, and boards are kept.'}
              </small>
            </>
          )}
        </MessageMenu>
      )}
    </div>
  )
}

export function ChatsCategoryEditor({
  initial,
  member,
  categories,
  candidates,
  isZh,
  theme,
  onSave,
  onClose,
}: {
  initial?: ChatsCategory
  member?: CategoryCandidate
  categories: ChatsCategory[]
  candidates: CategoryCandidate[]
  isZh: boolean
  theme: 'light' | 'dark'
  onSave: (category: ChatsCategory, isEdit: boolean) => Promise<void> | void
  onClose: () => void
}) {
  const builtinPreset = initial ? builtinChatsCategoryPreset(initial.id) : undefined
  const defaultDisplayName = initial ? displayChatsCategoryName(initial, isZh) : ''
  const [name, setName] = useState(defaultDisplayName)
  const [nameEdited, setNameEdited] = useState(false)
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<'all' | ChatsCategoryInclude>('all')
  const [include, setInclude] = useState<ChatsCategoryInclude | undefined>(initial?.include)
  const [members, setMembers] = useState<string[]>(() => initial?.members ?? (member ? [member.id] : []))
  const [excluded, setExcluded] = useState<string[]>(() => initial?.excluded ?? [])
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const term = query.trim().toLocaleLowerCase()
  const selection = useMemo(() => ({ members, include, excluded }), [members, include, excluded])
  const isChecked = useCallback(
    (item: CategoryCandidate) => inChatsCategory(selection, item),
    [selection],
  )

  const visible = useMemo(
    () =>
      candidates.filter((item) => {
        if (kindFilter !== 'all' && item.kind !== kindFilter) return false
        if (!term) return true
        return `${item.title} ${item.description}`.toLocaleLowerCase().includes(term)
      }),
    [candidates, kindFilter, term],
  )

  const duplicate = categories.some(
    (item) =>
      item.id !== initial?.id &&
      displayChatsCategoryName(item, isZh).toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
  )
  const selectedCount = candidates.filter((item) => isChecked(item)).length

  const toggleItem = (item: CategoryCandidate) => {
    const ruleMatches = Boolean(include && include === item.kind)
    const currentlyChecked = isChecked(item)
    if (ruleMatches) {
      setMembers((prev) => prev.filter((id) => id !== item.id))
      setExcluded((prev) =>
        currentlyChecked ? [...new Set([...prev, item.id])] : prev.filter((id) => id !== item.id),
      )
    } else {
      setExcluded((prev) => prev.filter((id) => id !== item.id))
      setMembers((prev) =>
        currentlyChecked ? prev.filter((id) => id !== item.id) : [...new Set([...prev, item.id])],
      )
    }
  }

  const selectAllVisible = () => {
    const extras = visible.filter((item) => !(include && include === item.kind)).map((item) => item.id)
    const visibleIds = new Set(visible.map((item) => item.id))
    setMembers((prev) => [...new Set([...prev, ...extras])])
    setExcluded((prev) => prev.filter((id) => !visibleIds.has(id)))
  }

  const clearAll = () => {
    setInclude(undefined)
    setMembers([])
    setExcluded([])
  }

  const save = async () => {
    if (saving || !name.trim() || duplicate) return
    setSaving(true)
    setSaveError('')
    try {
      const persistedName =
        builtinPreset && !nameEdited && initial?.name === builtinPreset.name
          ? builtinPreset.name
          : name.trim()
      await onSave(
        {
          id: initial?.id ?? '',
          name: persistedName,
          members,
          include,
          excluded,
          builtin: initial?.builtin,
          revision: initial?.revision,
        },
        Boolean(initial),
      )
    } catch (cause) {
      setSaveError((cause as Error).message || (isZh ? '保存失败，请重试。' : 'Failed to save category.'))
    } finally {
      setSaving(false)
    }
  }

  const filterTabs: ReadonlyArray<{ id: 'all' | ChatsCategoryInclude; label: string }> = [
    { id: 'all', label: isZh ? '全部' : 'All' },
    { id: 'web', label: uiText('Web AI', [], isZh ? 'zh-CN' : 'en') },
    { id: 'dot-grok', label: uiText('Cloud Bots', [], isZh ? 'zh-CN' : 'en') },
    { id: 'board', label: uiText('Board', [], isZh ? 'zh-CN' : 'en') },
  ]

  return (
    <MessageWorkspace
      size="sm"
      className="chats-category-workspace"
      data-theme={theme}
      icon="tag"
      title={initial ? (isZh ? '编辑分类' : 'Edit category') : (isZh ? '新建分类' : 'New category')}
      initialFocus="[name=chats-category-name]"
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <button type="button" disabled={saving} onClick={onClose}>
            {isZh ? '取消' : 'Cancel'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={saving || !name.trim() || duplicate}
            onClick={() => void save()}
          >
            {saving
              ? (isZh ? '保存中…' : 'Saving…')
              : initial
                ? (isZh ? '保存分类' : 'Save category')
                : (isZh ? '创建分类' : 'Create category')}
          </button>
        </>
      }
    >
      <label className="chats-category-field">
        <span>{isZh ? '分类名称' : 'Category name'}</span>
        <input
          name="chats-category-name"
          value={name}
          maxLength={48}
          disabled={saving}
          placeholder={isZh ? '例如：gpt、gemini、grok' : 'e.g. gpt, gemini, grok'}
          onChange={(event) => {
            setName(event.target.value)
            setNameEdited(true)
            if (saveError) setSaveError('')
          }}
          aria-invalid={duplicate || undefined}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isImeComposing(event.nativeEvent)) {
              event.preventDefault()
              void save()
            }
          }}
        />
      </label>
      {duplicate && (
        <p className="chats-category-error" role="alert">
          {isZh ? '这个名称已被使用。' : 'This name is already in use.'}
        </p>
      )}
      {saveError && (
        <p className="chats-category-error" role="alert">
          {saveError}
        </p>
      )}
      {candidates.length > 0 ? (
        <>
          <p className="chats-category-hint">
            {include
              ? isZh
                ? '可自由手动混排任意 Web AI、云端机器人或讨论板；新增同类条目也会自动归入。'
                : 'Freely mix any Web AI chat, Cloud Bot, or Board; new matching items are also included.'
              : isZh
                ? '手动勾选要加入此分类的 Web AI 对话、云端机器人或讨论板。'
                : 'Manually pick any Web AI chats, Cloud Bots, or Boards for this category.'}
          </p>
          <div className="chats-category-kind-tabs" role="tablist" aria-label={isZh ? '按类型筛选' : 'Filter by type'}>
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={kindFilter === tab.id}
                className={`chats-category-kind-tab${kindFilter === tab.id ? ' is-active' : ''}`}
                onClick={() => setKindFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <label className="chats-category-search">
            <Icon name="search" />
            <input
              type="search"
              aria-label={isZh ? '搜索可归类会话、机器人或讨论板' : 'Find chats, bots, or boards'}
              placeholder={isZh ? '搜索对话、机器人或讨论板…' : 'Find chats, bots, or boards…'}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="chats-category-choices-head">
            <span>{isZh ? `已选 ${selectedCount} 项` : `${selectedCount} selected`}</span>
            <div className="chats-category-choices-actions">
              <button
                type="button"
                disabled={saving || !visible.length}
                onClick={selectAllVisible}
              >
                {term || kindFilter !== 'all' ? (isZh ? '全选当前' : 'Select shown') : (isZh ? '全选' : 'Select all')}
              </button>
              <button
                type="button"
                disabled={saving || selectedCount === 0}
                onClick={clearAll}
              >
                {isZh ? '清空' : 'Clear'}
              </button>
            </div>
          </div>
          <div className="chats-category-choices">
            {visible.map((item) => (
              <label key={item.id}>
                {item.avatar && <span className="chats-category-avatar">{item.avatar}</span>}
                <span>
                  <strong>{item.title}</strong>
                  <small>{item.description}</small>
                </span>
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={isChecked(item)}
                  aria-label={isZh ? `加入 ${item.title}` : `Include ${item.title}`}
                  onChange={() => toggleItem(item)}
                />
              </label>
            ))}
            {!visible.length && <p role="status">{isZh ? '未找到匹配条目' : 'No matching items'}</p>}
          </div>
        </>
      ) : (
        <p className="chats-category-note">
          {isZh ? '你可以先建分类，之后再手动添加对话、机器人或讨论板。' : 'Create the category now and add chats, bots, or boards manually later.'}
        </p>
      )}
    </MessageWorkspace>
  )
}

export function ChatsCategoryMembership({
  item,
  categories,
  candidates,
  isZh,
  theme,
  onSave,
  onClose,
  onCreate,
}: {
  item: CategoryCandidate
  categories: ChatsCategory[]
  candidates: CategoryCandidate[]
  isZh: boolean
  theme: 'light' | 'dark'
  onSave: (ids: Set<string>) => Promise<void> | void
  onClose: () => void
  onCreate: () => void
}) {
  const [selected, setSelected] = useState(
    () => new Set(categories.filter((category) => inChatsCategory(category, item)).map((category) => category.id)),
  )
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const submit = async () => {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try {
      await onSave(selected)
    } catch (cause) {
      setSaveError((cause as Error).message || (isZh ? '更新分类失败。' : 'Failed to update categories.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <MessageWorkspace
      size="sm"
      className="chats-category-workspace"
      data-theme={theme}
      icon="tag"
      title={isZh ? '加入分类' : 'Add to category'}
      subtitle={item.title}
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <button type="button" disabled={saving} onClick={onCreate}>
            <Icon name="add" />
            {isZh ? '新建分类' : 'New category'}
          </button>
          <button type="button" className="primary" disabled={saving} onClick={() => void submit()}>
            {saving ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '完成' : 'Done')}
          </button>
        </>
      }
    >
      {saveError && (
        <p className="chats-category-error" role="alert">
          {saveError}
        </p>
      )}
      <div className="chats-category-choices">
        {categories.map((category) => {
          const label = displayChatsCategoryName(category, isZh)
          const count = candidates.filter((candidate) => inChatsCategory(category, candidate)).length
          return (
            <label key={category.id}>
              <span>
                <strong>{label}</strong>
                <small>
                  {isZh ? `${count} 项` : `${count} ${count === 1 ? 'item' : 'items'}`}
                </small>
              </span>
              <input
                type="checkbox"
                disabled={saving}
                aria-label={label}
                checked={selected.has(category.id)}
                onChange={() =>
                  setSelected((previous) => {
                    const next = new Set(previous)
                    if (next.has(category.id)) next.delete(category.id)
                    else next.add(category.id)
                    return next
                  })
                }
              />
            </label>
          )
        })}
      </div>
    </MessageWorkspace>
  )
}
