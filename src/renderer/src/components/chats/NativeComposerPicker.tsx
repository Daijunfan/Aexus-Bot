import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { BotBinding } from '../../../../shared/bot-workers'
import type { ChatComposerChoice, ChatComposerTrigger } from '../../../../shared/chats'
import { api } from '../../api'
import { BotAvatar } from '../BotAvatar'
import { ConnectedBotsContext, NativeBotDirectoryContext } from '../BotDirectory'
import { Icon } from '../Icon'
import '../../styles/native-composer.css'

export type NativeComposerGroupMember = {
  id: string
  name: string
  grokShape?: string
  grokColor?: string
  avatarUrl?: string
  description?: string
}

const choiceKey = (choice: ChatComposerChoice) => `${choice.trigger}:${choice.kind}:${choice.label}`
const choiceIcon = (choice: ChatComposerChoice) => choice.kind === 'app' ? 'plug' : choice.kind === 'skill' ? 'extensions' : 'tools'
type MenuCache = Partial<Record<ChatComposerTrigger, ChatComposerChoice[]>>

function useGrokMemberLookup(groupMembers?: NativeComposerGroupMember[]) {
  const nativeDirectory = useContext(NativeBotDirectoryContext)
  const connectedBots = useContext(ConnectedBotsContext)

  return useMemo(() => {
    const byName = new Map<string, BotBinding>()
    const register = (name: string | undefined, binding: BotBinding) => {
      const key = name?.trim().toLowerCase()
      if (!key || byName.has(key)) return
      byName.set(key, binding)
    }

    for (const member of groupMembers ?? []) {
      register(member.name, {
        provider: 'grok',
        remoteId: member.id,
        nativeId: member.id,
        kind: 'private',
        role: 'worker',
        grokShape: member.grokShape,
        grokColor: member.grokColor,
        avatarUrl: member.avatarUrl,
      })
    }

    for (const item of nativeDirectory) {
      if (item.provider === 'grok' && item.kind === 'private') {
        register(item.name, {
          provider: 'grok',
          remoteId: item.nativeId,
          nativeId: item.nativeId,
          kind: 'private',
          role: 'worker',
          grokShape: item.grokShape,
          grokColor: item.grokColor,
          avatarUrl: item.avatarUrl,
        })
      }
    }

    for (const group of connectedBots) {
      if (group.bot?.provider === 'grok' && group.bot.kind === 'private') {
        register(group.name, group.bot)
      }
    }

    return byName
  }, [connectedBots, groupMembers, nativeDirectory])
}

function resolveMemberBinding(
  choice: ChatComposerChoice,
  memberLookup: Map<string, BotBinding>,
): BotBinding | undefined {
  if (choice.trigger !== '@') return undefined
  const key = choice.label.trim().toLowerCase()
  const matched = memberLookup.get(key)
  if (matched) return matched
  if (choice.description === 'Grok Bot member' || choice.description === 'Grok Bot 群成员') {
    return {
      provider: 'grok',
      remoteId: choice.label,
      nativeId: choice.label,
      kind: 'private',
      role: 'worker',
    }
  }
  return undefined
}

export function useNativeComposerPicker({ target, input, text, selections, update, autoRefresh = true }: {
  target?: { id: string; binding?: string | null; command: 'chats.composer-options' | 'bot.composer-options' }
  input: RefObject<HTMLTextAreaElement | null>
  text: string
  selections: ChatComposerChoice[]
  update: (text: string, selections: ChatComposerChoice[]) => void
  autoRefresh?: boolean
}) {
  const listId = useId()
  const [cursor, setCursor] = useState<number | null>(null)
  const [dismissed, setDismissed] = useState<string>()
  const [catalog, setCatalog] = useState<{ key: string; items: MenuCache }>()
  const [job, setJob] = useState<{ key: string; error?: true }>()
  const [active, setActive] = useState(0)
  const autoRefreshedKeys = useRef(new Set<string>())
  const id = target?.id
  const command = target?.command
  const catalogKey = id && command ? JSON.stringify([command, id, target?.binding]) : undefined
  const currentCatalog = useRef(catalogKey)
  currentCatalog.current = catalogKey
  const startOfQuery = Math.min(cursor ?? text.length, text.length)
  const match = /(?:^|[\s(])([@/])([\p{L}\p{N}_-]{0,80})$/u.exec(text.slice(0, startOfQuery))
  const trigger = match?.[1] as ChatComposerTrigger | undefined
  const query = match?.[2] ?? ''
  const menuKey = catalogKey && trigger ? JSON.stringify([catalogKey, trigger]) : undefined
  const key = menuKey ? JSON.stringify([menuKey, query, startOfQuery]) : undefined
  const open = Boolean(key && key !== dismissed && selections.length < 6)
  const ready = trigger && catalog?.key === catalogKey ? catalog?.items[trigger] : undefined
  const choices = useMemo(
    () =>
      open
        ? ready?.filter(
            (item) =>
              (item.label.toLowerCase().includes(query.toLowerCase()) ||
                (item.description || '').toLowerCase().includes(query.toLowerCase())) &&
              !selections.some((choice) => choiceKey(choice) === choiceKey(item)),
          ) ?? []
        : [],
    [open, ready, query, selections],
  )
  const selected = choices[active] ?? choices[0]
  const refreshing = Boolean(menuKey && job?.key === menuKey && !job.error)

  useEffect(() => {
    if (!catalogKey || !id || !command) return
    let stale = false
    for (const trig of ['@', '/'] as const) {
      void api.call<ChatComposerChoice[]>(command, { id, trigger: trig }).catch(() => []).then(items => {
        if (stale) return
        setCatalog(previous => {
          const current = previous?.key === catalogKey ? previous.items : {}
          return current[trig] ? previous : { key: catalogKey, items: { ...current, [trig]: items } }
        })
      })
    }
    return () => { stale = true }
  }, [catalogKey, command, id])

  const refreshTrigger = useCallback(async (targetTrigger: ChatComposerTrigger, targetQuery = '') => {
    if (!catalogKey || !id || !command) return
    const tKey = JSON.stringify([catalogKey, targetTrigger])
    setJob((prev) => (prev?.key === tKey && !prev.error ? prev : { key: tKey }))
    try {
      const refreshed = await api.call<ChatComposerChoice[]>(command, {
        id,
        trigger: targetTrigger,
        query: targetQuery,
        refresh: true,
      })
      const items = targetQuery
        ? await api.call<ChatComposerChoice[]>(command, { id, trigger: targetTrigger })
        : refreshed
      if (currentCatalog.current === catalogKey) {
        setCatalog((previous) => ({
          key: catalogKey,
          items: { ...(previous?.key === catalogKey ? previous.items : {}), [targetTrigger]: items },
        }))
      }
      setJob((previous) => (previous?.key === tKey ? undefined : previous))
    } catch {
      setJob((previous) => (previous?.key === tKey ? { key: tKey, error: true } : previous))
    }
  }, [catalogKey, command, id])

  const refresh = useCallback(async () => {
    if (!trigger || refreshing) return
    await refreshTrigger(trigger, query)
  }, [trigger, query, refreshing, refreshTrigger])

  // Auto-load live Chrome native options the very first time the user opens @ or / if cache is empty.
  useEffect(() => {
    if (!autoRefresh || !open || !menuKey || !trigger || !ready || ready.length > 0 || refreshing) return
    if (autoRefreshedKeys.current.has(menuKey)) return
    autoRefreshedKeys.current.add(menuKey)
    void refreshTrigger(trigger, '')
  }, [autoRefresh, open, menuKey, trigger, ready, refreshing, refreshTrigger])

  const cachedFor = useCallback(
    (trig: ChatComposerTrigger): ChatComposerChoice[] =>
      catalog && catalog.key === catalogKey ? catalog.items[trig] ?? [] : [],
    [catalog, catalogKey],
  )

  function sync(element: HTMLTextAreaElement) {
    setCursor(element.selectionStart)
    setDismissed(undefined)
    setActive(0)
  }

  function pick(choice: ChatComposerChoice) {
    const start = trigger ? startOfQuery - query.length - 1 : text.length
    const prefix = trigger ? text.slice(0, start) : text.trim().startsWith('/') ? '' : text
    const suffix = trigger ? text.slice(startOfQuery) : ''
    const next = prefix + (!prefix || /\s$/.test(prefix) ? suffix.replace(/^ /, '') : suffix)
    const alreadyPicked = selections.some((item) => choiceKey(item) === choiceKey(choice))
    update(next, alreadyPicked ? selections : [...selections, choice])
    setDismissed(key)
    setCursor(prefix.length)
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true })
      input.current?.setSelectionRange(prefix.length, prefix.length)
    })
  }

  function openWith(symbol: ChatComposerTrigger) {
    const at = input.current?.selectionStart ?? text.length
    const prefix = at && !/\s/.test(text[at - 1]) ? ' ' : ''
    const next = at + prefix.length + 1
    update(text.slice(0, at) + prefix + symbol + text.slice(at), selections)
    setDismissed(undefined)
    setActive(0)
    setCursor(next)
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true })
      input.current?.setSelectionRange(next, next)
    })
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>, allowFallback = false) {
    if (!open) return false
    if (event.key === 'Escape') {
      setDismissed(key)
    } else if (choices.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      const index = selected ? choices.indexOf(selected) : 0
      const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
      setActive(next)
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' })
    } else if (selected && !event.shiftKey && (event.key === 'Tab' || event.key === 'Enter')) {
      pick(selected)
    } else if (allowFallback || ready || event.shiftKey || event.key !== 'Enter') {
      return false
    }
    event.preventDefault()
    event.stopPropagation()
    return true
  }

  return {
    open,
    trigger,
    listId,
    selected,
    choices,
    cachedFor,
    loading: !ready,
    refreshing,
    refresh,
    refreshTrigger,
    error: menuKey && job?.key === menuKey && job.error,
    pick,
    sync,
    openWith,
    onKeyDown,
    close: () => setDismissed(key),
    remove: (choice: ChatComposerChoice) =>
      update(text, selections.filter((item) => choiceKey(item) !== choiceKey(choice))),
  }
}

export function NativeComposerOptions({
  picker,
  isZh,
  nativeEngine = false,
  groupMembers,
}: {
  picker: ReturnType<typeof useNativeComposerPicker>
  isZh: boolean
  nativeEngine?: boolean
  groupMembers?: NativeComposerGroupMember[]
}) {
  const memberLookup = useGrokMemberLookup(groupMembers)

  const grouped = useMemo(() => {
    const members: Array<{ item: ChatComposerChoice; binding: BotBinding }> = []
    const remaining: ChatComposerChoice[] = []

    for (const item of picker.choices) {
      const memberBinding = resolveMemberBinding(item, memberLookup)
      if (memberBinding) {
        members.push({ item, binding: memberBinding })
      } else {
        remaining.push(item)
      }
    }

    const groups: Array<{
      kind: 'member' | 'app' | 'skill' | 'tool'
      title: string
      items: Array<{ item: ChatComposerChoice; memberBinding?: BotBinding }>
    }> = []

    if (members.length > 0) {
      groups.push({
        kind: 'member',
        title: isZh ? '群成员 (@)' : 'Group Members (@)',
        items: members.map(({ item, binding }) => ({ item, memberBinding: binding })),
      })
    }

    const order: ('app' | 'skill' | 'tool')[] = ['app', 'skill', 'tool']
    for (const kind of order) {
      const items = remaining.filter((item) => item.kind === kind)
      if (items.length > 0) {
        groups.push({
          kind,
          title:
            kind === 'app'
              ? isZh ? '已连接插件与扩展' : 'Connected Plugins'
              : kind === 'skill'
                ? isZh ? '技能 (Skills)' : 'Skills'
                : isZh ? '原生指令' : 'Native Commands',
          items: items.map((item) => ({ item })),
        })
      }
    }

    return groups
  }, [picker.choices, memberLookup, isZh])

  if (!picker.open) return null
  const isSlash = picker.trigger === '/'
  const hasMembers = grouped.some((g) => g.kind === 'member')
  const label = isSlash
    ? isZh ? '原生指令 (/)' : 'Native commands (/)'
    : hasMembers
      ? grouped.length === 1
        ? isZh ? '群成员 (@)' : 'Group Members (@)'
        : isZh ? '群成员与插件 (@)' : 'Group Members & Plugins (@)'
      : isZh ? '插件、应用与技能 (@)' : 'Plugins, apps & skills (@)'
  const refreshLabel = nativeEngine ? (isZh ? '刷新列表' : 'Refresh') : (isZh ? '同步列表' : 'Sync')

  return <div className="native-composer-options">
    <header className="native-composer-options-header">
      <strong>{label}</strong>
      <button type="button" disabled={picker.refreshing} onMouseDown={event => event.preventDefault()} onClick={() => void picker.refresh()}>
        <Icon name="refresh" />
        {picker.refreshing ? (isZh ? '正在读取…' : 'Reading…') : refreshLabel}
      </button>
    </header>
    {picker.error && <p role="status">{nativeEngine
      ? (isZh ? '读取失败，请确认已在应用内登录该平台后重试。' : 'Sync failed. Make sure you are signed in to this provider and retry.')
      : (isZh ? '读取失败，请确认已连接并登录该网页后重试。' : 'Sync failed. Make sure you are connected and signed in.')}</p>}
    <div className="native-composer-options-list" id={picker.listId} role="listbox" aria-label={label}>
    {grouped.map((group) => (
      <div key={group.kind} className={`native-composer-group${group.kind === 'member' ? ' is-members' : ''}`}>
        {(grouped.length > 1 || group.kind === 'member') && <div className="native-composer-group-title">{group.title}</div>}
        {group.items.map(({ item, memberBinding }) => {
          const flatIndex = picker.choices.indexOf(item)
          const description =
            memberBinding && (item.description === 'Grok Bot member' || item.description === 'Grok Bot 群成员')
              ? (isZh ? 'Grok Bot 群成员' : 'Grok Bot member')
              : item.description
          return (
            <button key={choiceKey(item)} id={`${picker.listId}-${flatIndex}`} type="button" role="option" aria-selected={picker.selected === item}
              className={memberBinding ? 'is-group-member' : undefined}
              onMouseDown={event => event.preventDefault()} onClick={() => picker.pick(item)}>
              {memberBinding ? (
                <span className="native-composer-member-avatar" aria-hidden="true">
                  <BotAvatar provider="grok" bot={memberBinding} state="idle" />
                </span>
              ) : (
                <Icon name={choiceIcon(item)} />
              )}
              <span className="native-composer-option-copy">
                <strong>{item.label}</strong>
                {description && <span className="native-composer-option-desc">{description}</span>}
              </span>
              <small>
                {memberBinding
                  ? (isZh ? '成员' : 'Bot')
                  : item.kind === 'app'
                    ? (isZh ? '插件' : 'Plugin')
                    : item.kind === 'skill'
                      ? (isZh ? '技能' : 'Skill')
                      : (isZh ? '指令' : 'Cmd')}
              </small>
            </button>
          )
        })}
      </div>
    ))}
    </div>
    {!picker.choices.length && !picker.error && <p role="status">{picker.refreshing
      ? (isZh ? '正在读取可用插件与技能列表…' : 'Reading live plugins & skills…')
      : picker.loading ? (isZh ? '正在加载…' : 'Loading…')
      : (isZh ? '当前没有匹配项，点击右上角刷新按钮同步。' : 'No matching items. Click Refresh above to sync.')}</p>}
  </div>
}

export function NativeComposerChips({
  selections,
  isZh,
  onRemove,
  groupMembers,
}: {
  selections: ChatComposerChoice[]
  isZh: boolean
  onRemove: (choice: ChatComposerChoice) => void
  groupMembers?: NativeComposerGroupMember[]
}) {
  const memberLookup = useGrokMemberLookup(groupMembers)
  if (!selections.length) return null
  return <div className="native-composer-chips" aria-label={isZh ? '已选原生技能和应用' : 'Selected native skills and apps'}>
    {selections.map(choice => {
      const memberBinding = resolveMemberBinding(choice, memberLookup)
      return <span className={`native-composer-chip${memberBinding ? ' is-group-member' : ''}`} key={choiceKey(choice)}>
        {memberBinding ? (
          <span className="native-composer-chip-avatar" aria-hidden="true">
            <BotAvatar provider="grok" bot={memberBinding} state="idle" />
          </span>
        ) : (
          <Icon name={choiceIcon(choice)} />
        )}
        <span>{choice.trigger}{choice.label}</span>
        <button type="button" aria-label={`${isZh ? '移除' : 'Remove'} ${choice.label}`} onClick={() => onRemove(choice)}><Icon name="close" /></button>
      </span>
    })}
  </div>
}
