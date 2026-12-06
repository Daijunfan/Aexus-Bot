import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  CHATS_CATEGORY_SCOPES,
  type ChatCategoryDefinition,
  type ChatsCategoryListResult,
  type ChatsCategoryScope,
} from '../../../../shared/chats'
import type { ChatsSubpage } from '../../../../shared/view'
import { api } from '../../api'
import { useSelectionMotion } from '../../chat/useSelectionMotion'
import { isImeComposing } from '../../utils/clientPlatform'
import { Icon } from '../Icon'
import { MessageMenu } from '../MessageMenu'
import { MessageWorkspace } from '../MessageWorkspace'

export type ChatsCategory = {
  id: string
  name: string
  members: string[]
  scope?: ChatsCategoryScope
  revision?: number
}

export type CategoryCandidate = {
  id: string
  title: string
  description: string
  avatar?: ReactNode
}

type ScopesMap = Record<ChatsCategoryScope, ChatsCategory[]>
type LegacyCategoryList = { categories?: ChatsCategory[]; selected?: string }

const LEGACY_CATEGORY_STORAGE = 'aexus.chats-categories'
const SELECTION_STORAGE = 'aexus.chats-categories.selection'
const EMPTY_SCOPES: ScopesMap = { web: [], 'dot-grok': [], board: [] }

function readSelectionStorage(): Partial<Record<ChatsSubpage, string>> {
  try {
    const raw = JSON.parse(localStorage.getItem(SELECTION_STORAGE) ?? '{}')
    if (raw && typeof raw === 'object') return raw as Partial<Record<ChatsSubpage, string>>
  } catch {
    // Ignore storage read errors.
  }
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY_CATEGORY_STORAGE) ?? '{}') as Partial<
      Record<ChatsSubpage, LegacyCategoryList>
    >
    const out: Partial<Record<ChatsSubpage, string>> = {}
    for (const sc of CHATS_CATEGORY_SCOPES) {
      if (typeof legacy?.[sc]?.selected === 'string' && legacy[sc]?.selected) {
        out[sc] = legacy[sc]!.selected
      }
    }
    return out
  } catch {
    return {}
  }
}

function readLegacyCategories(): Partial<Record<ChatsCategoryScope, ChatsCategory[]>> {
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY_CATEGORY_STORAGE) ?? '{}') as Partial<
      Record<ChatsCategoryScope, LegacyCategoryList>
    >
    const out: Partial<Record<ChatsCategoryScope, ChatsCategory[]>> = {}
    for (const sc of CHATS_CATEGORY_SCOPES) {
      const items = legacy?.[sc]?.categories
      if (Array.isArray(items) && items.length > 0) {
        out[sc] = items.filter(
          (item): item is ChatsCategory =>
            Boolean(item && typeof item.id === 'string' && typeof item.name === 'string' && item.name.trim()),
        )
      }
    }
    return out
  } catch {
    return {}
  }
}

function toScopesMap(scopes?: Record<ChatsCategoryScope, ChatCategoryDefinition[]>): ScopesMap {
  return {
    web: scopes?.web ?? [],
    'dot-grok': scopes?.['dot-grok'] ?? [],
    board: scopes?.board ?? [],
  }
}

export function useChatsCategories(scope: ChatsSubpage) {
  const [scopes, setScopes] = useState<ScopesMap>(EMPTY_SCOPES)
  const [selectedByScope, setSelectedByScope] = useState<Partial<Record<ChatsSubpage, string>>>(readSelectionStorage)
  const [loaded, setLoaded] = useState(false)
  const migratedRef = useRef(false)
  const refreshInFlight = useRef<Promise<void> | null>(null)
  const refreshDirty = useRef(false)

  useEffect(() => {
    try {
      localStorage.setItem(SELECTION_STORAGE, JSON.stringify(selectedByScope))
    } catch {
      // Ignore storage write errors in restricted contexts.
    }
  }, [selectedByScope])

  const applyScopes = useCallback((nextScopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]>) => {
    const normalized = toScopesMap(nextScopes)
    setScopes(normalized)
    setLoaded(true)
    setSelectedByScope((prev) => {
      let changed = false
      const next = { ...prev }
      for (const sc of CHATS_CATEGORY_SCOPES) {
        const currentId = prev[sc]
        if (currentId && !normalized[sc].some((item) => item.id === currentId)) {
          delete next[sc]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    if (refreshInFlight.current) {
      refreshDirty.current = true
      return refreshInFlight.current
    }
    const req = api
      .call<ChatsCategoryListResult>('chats.category-list')
      .then(async (res) => {
        const nextScopes = toScopesMap(res.scopes)
        if (!migratedRef.current) {
          migratedRef.current = true
          const legacy = readLegacyCategories()
          let migratedAny = false
          for (const sc of CHATS_CATEGORY_SCOPES) {
            const legacyItems = legacy[sc]
            if (legacyItems?.length && nextScopes[sc].length === 0) {
              for (const item of legacyItems) {
                try {
                  const saved = await api.call<{ scopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]> }>(
                    'chats.category-save',
                    {
                      id: item.id,
                      scope: sc,
                      name: item.name,
                      members: Array.isArray(item.members) ? item.members : [],
                    },
                  )
                  nextScopes[sc] = saved.scopes[sc] ?? nextScopes[sc]
                  migratedAny = true
                } catch {
                  // Ignore invalid legacy records during one-time migration.
                }
              }
            }
          }
          if (migratedAny) {
            try {
              localStorage.removeItem(LEGACY_CATEGORY_STORAGE)
            } catch {
              // Ignore storage cleanup errors.
            }
          }
        }
        applyScopes(nextScopes as Record<ChatsCategoryScope, ChatCategoryDefinition[]>)
      })
      .catch(() => {
        // Fallback: keep current state if Core is temporarily unavailable.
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
  }, [applyScopes])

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

  const categories = scopes[scope] ?? []
  const selectedId = selectedByScope[scope]
  const selected = useMemo(
    () => categories.find((item) => item.id === selectedId),
    [categories, selectedId],
  )

  const select = useCallback(
    (id?: string) => {
      setSelectedByScope((prev) => {
        if (prev[scope] === id) return prev
        const next = { ...prev }
        if (id) next[scope] = id
        else delete next[scope]
        return next
      })
    },
    [scope],
  )

  const save = useCallback(
    async (category: ChatsCategory, isEdit = false) => {
      const payload: Record<string, unknown> = {
        scope,
        name: category.name.trim(),
        members: category.members,
      }
      if (isEdit && category.id) {
        payload.id = category.id
        if (typeof category.revision === 'number') payload.expectedRevision = category.revision
      }
      const res = await api.call<{
        category: ChatCategoryDefinition
        scopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]>
      }>('chats.category-save', payload)
      applyScopes(res.scopes)
      setSelectedByScope((prev) => ({ ...prev, [scope]: res.category.id }))
    },
    [applyScopes, scope],
  )

  const remove = useCallback(
    async (id: string) => {
      const res = await api.call<{
        scopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]>
      }>('chats.category-delete', { id, scope })
      applyScopes(res.scopes)
    },
    [applyScopes, scope],
  )

  const assign = useCallback(
    async (memberId: string, selectedIds: Set<string>) => {
      const res = await api.call<{
        scopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]>
      }>('chats.category-assign', {
        scope,
        memberId,
        categoryIds: [...selectedIds],
      })
      applyScopes(res.scopes)
    },
    [applyScopes, scope],
  )

  return {
    loaded,
    categories,
    selected,
    select,
    save,
    remove,
    assign,
    refresh,
  }
}

function scopeCopy(scope: ChatsSubpage, isZh: boolean) {
  if (scope === 'board') {
    return {
      railLabel: isZh ? '讨论板分类' : 'Board categories',
      searchLabel: isZh ? '搜索可归类讨论板' : 'Find boards',
      searchPlaceholder: isZh ? '搜索讨论板…' : 'Find boards…',
      emptySearch: isZh ? '未找到匹配讨论板' : 'No matching boards',
      emptyCatalog: isZh ? '你可以先建分类，之后再把讨论板手动加入。' : 'Create the category now and add boards manually later.',
      keepNote: isZh ? '讨论板会保留。' : 'Boards are kept.',
      organizeTitle: isZh ? '加入分类' : 'Add to category',
      manualHint: isZh ? '手动勾选要加入此分类的讨论板' : 'Manually choose boards for this category',
    }
  }
  if (scope === 'dot-grok') {
    return {
      railLabel: isZh ? '云端机器人分类' : 'Cloud Bot categories',
      searchLabel: isZh ? '搜索可归类云端机器人或群组' : 'Find Cloud Bots or groups',
      searchPlaceholder: isZh ? '搜索机器人或群组…' : 'Find bots or groups…',
      emptySearch: isZh ? '未找到匹配机器人' : 'No matching Cloud Bots',
      emptyCatalog: isZh ? '你可以先建分类，之后再手动添加机器人或群组。' : 'Create the category now and add bots or groups manually later.',
      keepNote: isZh ? '聊天记录会保留。' : 'Conversations are kept.',
      organizeTitle: isZh ? '加入分类' : 'Add to category',
      manualHint: isZh ? '手动勾选要加入此分类的机器人或群组' : 'Manually choose bots or groups for this category',
    }
  }
  return {
    railLabel: isZh ? '会话分类' : 'Conversation categories',
    searchLabel: isZh ? '搜索可归类会话或群组' : 'Find conversations or groups',
    searchPlaceholder: isZh ? '搜索会话或群组…' : 'Find conversations or groups…',
    emptySearch: isZh ? '未找到匹配会话' : 'No matching conversations',
    emptyCatalog: isZh ? '你可以先建分类，之后再手动加入会话或群组。' : 'Create the category now and add conversations or groups manually later.',
    keepNote: isZh ? '聊天记录会保留。' : 'Conversations are kept.',
    organizeTitle: isZh ? '加入分类' : 'Add to category',
    manualHint: isZh ? '手动勾选要加入此分类的会话或群组' : 'Manually choose conversations or groups for this category',
  }
}

export function ChatsCategoryRail({
  scope,
  categories,
  selected,
  candidates,
  candidatesReady = true,
  isZh,
  onSelect,
  onCreate,
  onEdit,
  onRemove,
}: {
  scope: ChatsSubpage
  categories: ChatsCategory[]
  selected?: string
  candidates: CategoryCandidate[]
  candidatesReady?: boolean
  isZh: boolean
  onSelect: (id?: string) => void
  onCreate: () => void
  onEdit: (category: ChatsCategory) => void
  onRemove: (id: string) => void | Promise<void>
}) {
  const rail = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ category: ChatsCategory; trigger: HTMLButtonElement; x: number; y: number }>()
  const selectedChip = '.chats-category-chip[data-selected="true"]'
  const copy = scopeCopy(scope, isZh)
  useSelectionMotion(rail, selectedChip, `${scope}:${selected}:${categories.map((item) => item.name).join(',')}`)
  useEffect(() => {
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

  const visibleIds = useMemo(() => new Set(candidates.map((item) => item.id)), [candidates])
  const enterMenu = (category: ChatsCategory, trigger: HTMLButtonElement) => {
    const box = trigger.getBoundingClientRect()
    setMenu({ category, trigger, x: box.left, y: box.bottom + 5 })
  }
  const hasCategories = categories.length > 0

  return (
    <div className="chats-category-row" data-chats-category-scope={scope}>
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
        aria-label={copy.railLabel}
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
          const count = candidatesReady
            ? item.members.filter((id) => visibleIds.has(id)).length
            : item.members.length
          const isSelected = selected === item.id
          return (
            <div
              key={item.id}
              className="chats-category-chip"
              data-category-id={item.id}
              data-selected={isSelected}
              onContextMenu={(event) => {
                event.preventDefault()
                const btn = event.currentTarget.querySelector<HTMLButtonElement>('.chats-category-select')
                if (btn) enterMenu(item, btn)
              }}
            >
              <button
                type="button"
                className="chats-category-pill chats-category-select"
                data-category-id={item.id}
                data-selected={isSelected}
                aria-pressed={isSelected}
                title={item.name}
                onClick={() => onSelect(item.id)}
              >
                <span>{item.name}</span>
                <small>{count}</small>
              </button>
              {isSelected && (
                <button
                  type="button"
                  className="chats-category-chip-more"
                  aria-label={isZh ? `${item.name} 分类操作` : `Category options for ${item.name}`}
                  title={isZh ? '编辑或删除分类' : 'Edit or delete category'}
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
        className={hasCategories ? 'chats-icon-btn chats-category-create' : 'chats-category-create is-empty-cta'}
        data-chats-category-add="true"
        aria-label={isZh ? '新建分类' : 'New category'}
        title={isZh ? '新建分类' : 'New category'}
        aria-haspopup="dialog"
        onClick={onCreate}
      >
        <Icon name="add" />
        {!hasCategories && <span>{isZh ? '分类' : 'Category'}</span>}
      </button>
      {menu && (
        <MessageMenu anchor={menu} trigger={menu.trigger} label={menu.category.name} onClose={() => setMenu(undefined)}>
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
          <small className="messenger-menu-note">{copy.keepNote}</small>
        </MessageMenu>
      )}
    </div>
  )
}

export function ChatsCategoryEditor({
  scope,
  initial,
  member,
  categories,
  candidates,
  isZh,
  theme,
  onSave,
  onClose,
}: {
  scope: ChatsSubpage
  initial?: ChatsCategory
  member?: CategoryCandidate
  categories: ChatsCategory[]
  candidates: CategoryCandidate[]
  isZh: boolean
  theme: 'light' | 'dark'
  onSave: (category: ChatsCategory, isEdit: boolean) => Promise<void> | void
  onClose: () => void
}) {
  const copy = scopeCopy(scope, isZh)
  const [name, setName] = useState(initial?.name ?? '')
  const [query, setQuery] = useState('')
  const [members, setMembers] = useState(() => new Set(initial?.members ?? (member ? [member.id] : [])))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const term = query.trim().toLocaleLowerCase()
  const visible = candidates.filter((item) => `${item.title} ${item.description}`.toLocaleLowerCase().includes(term))
  const duplicate = categories.some(
    (item) => item.id !== initial?.id && item.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
  )
  const selectedCount = candidates.filter((item) => members.has(item.id)).length

  const save = async () => {
    if (saving || !name.trim() || duplicate) return
    setSaving(true)
    setSaveError('')
    try {
      await onSave(
        {
          id: initial?.id ?? '',
          name: name.trim(),
          members: [...members],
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
          <p className="chats-category-hint">{copy.manualHint}</p>
          <label className="chats-category-search">
            <Icon name="search" />
            <input
              type="search"
              aria-label={copy.searchLabel}
              placeholder={copy.searchPlaceholder}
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
                onClick={() =>
                  setMembers((previous) => {
                    const next = new Set(previous)
                    for (const item of visible) next.add(item.id)
                    return next
                  })
                }
              >
                {term ? (isZh ? '全选当前' : 'Select shown') : (isZh ? '全选' : 'Select all')}
              </button>
              <button
                type="button"
                disabled={saving || members.size === 0}
                onClick={() => setMembers(new Set())}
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
                  checked={members.has(item.id)}
                  aria-label={isZh ? `加入 ${item.title}` : `Include ${item.title}`}
                  onChange={() =>
                    setMembers((previous) => {
                      const next = new Set(previous)
                      if (next.has(item.id)) next.delete(item.id)
                      else next.add(item.id)
                      return next
                    })
                  }
                />
              </label>
            ))}
            {!visible.length && <p role="status">{copy.emptySearch}</p>}
          </div>
        </>
      ) : (
        <p className="chats-category-note">{copy.emptyCatalog}</p>
      )}
    </MessageWorkspace>
  )
}

export function ChatsCategoryMembership({
  scope,
  item,
  categories,
  isZh,
  theme,
  onSave,
  onClose,
  onCreate,
}: {
  scope: ChatsSubpage
  item: CategoryCandidate
  categories: ChatsCategory[]
  isZh: boolean
  theme: 'light' | 'dark'
  onSave: (ids: Set<string>) => Promise<void> | void
  onClose: () => void
  onCreate: () => void
}) {
  const copy = scopeCopy(scope, isZh)
  const [selected, setSelected] = useState(
    () => new Set(categories.filter((category) => category.members.includes(item.id)).map((category) => category.id)),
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
      title={copy.organizeTitle}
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
        {categories.map((category) => (
          <label key={category.id}>
            <span>
              <strong>{category.name}</strong>
              <small>{isZh ? `${category.members.length} 项` : `${category.members.length} ${category.members.length === 1 ? 'item' : 'items'}`}</small>
            </span>
            <input
              type="checkbox"
              disabled={saving}
              aria-label={category.name}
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
        ))}
      </div>
    </MessageWorkspace>
  )
}
