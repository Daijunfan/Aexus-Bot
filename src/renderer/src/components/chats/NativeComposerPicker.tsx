import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import type { BotBinding } from '../../../../shared/bot-workers'
import type { ChatComposerChoice, ChatComposerTrigger, ChatSkill, ChatSkillRef } from '../../../../shared/chats'
import { skillAccentHex, skillMatchesQuery } from '../../../../shared/chats-skills'
import { api } from '../../api'
import { BotAvatar } from '../BotAvatar'
import { ConnectedBotsContext, NativeBotDirectoryContext } from '../BotDirectory'
import { Icon } from '../Icon'
import '../../styles/native-composer.css'
import '../../styles/chats-skills.css'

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

export function useNativeComposerPicker({
  target,
  input,
  text,
  selections,
  update,
  autoRefresh = true,
  localSkills,
  selectedSkills = [],
  onPickSkill,
  allowLocalAt = false,
}: {
  target?: { id: string; binding?: string | null; command: 'chats.composer-options' | 'bot.composer-options' }
  input: RefObject<HTMLTextAreaElement | null>
  text: string
  selections: ChatComposerChoice[]
  update: (text: string, selections: ChatComposerChoice[]) => void
  autoRefresh?: boolean
  localSkills?: readonly ChatSkill[]
  selectedSkills?: readonly ChatSkillRef[]
  onPickSkill?: (skill: ChatSkill) => void
  allowLocalAt?: boolean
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
  const supportsLocalAt = Boolean(allowLocalAt && onPickSkill)
  const effectiveCatalogKey = catalogKey ?? (supportsLocalAt && trigger === '@' ? 'local-skills-only' : undefined)
  const menuKey = effectiveCatalogKey && trigger ? JSON.stringify([effectiveCatalogKey, trigger]) : undefined
  const key = menuKey ? JSON.stringify([menuKey, query, startOfQuery]) : undefined
  const hasCapacity = trigger === '@' ? selections.length < 6 || selectedSkills.length < 10 : selections.length < 6
  const open = Boolean(key && key !== dismissed && hasCapacity)
  const ready = trigger && catalogKey && catalog?.key === catalogKey ? catalog?.items[trigger] : undefined
  const skillChoices = useMemo(() => {
    if (!open || trigger !== '@' || !supportsLocalAt || !localSkills?.length) return []
    const pickedSlugs = new Set(selectedSkills.map((s) => s.slug.toLowerCase()))
    return localSkills.filter((skill) => !pickedSlugs.has(skill.slug.toLowerCase()) && skillMatchesQuery(skill, query))
  }, [open, trigger, supportsLocalAt, localSkills, selectedSkills, query])
  const choices = useMemo(
    () =>
      open && catalogKey
        ? ready?.filter(
            (item) =>
              (item.label.toLowerCase().includes(query.toLowerCase()) ||
                (item.description || '').toLowerCase().includes(query.toLowerCase())) &&
              !selections.some((choice) => choiceKey(choice) === choiceKey(item)),
          ) ?? []
        : [],
    [open, catalogKey, ready, query, selections],
  )
  const totalCount = skillChoices.length + choices.length
  const clampedActive = totalCount > 0 ? Math.min(active, totalCount - 1) : 0
  const selectedSkill = clampedActive < skillChoices.length ? skillChoices[clampedActive] : undefined
  const selected = !selectedSkill ? choices[clampedActive - skillChoices.length] ?? choices[0] : undefined
  const refreshing = Boolean(catalogKey && menuKey && job?.key === menuKey && !job.error)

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

  function pickSkill(skill: ChatSkill) {
    if (!onPickSkill) return
    const start = trigger ? startOfQuery - query.length - 1 : text.length
    const prefix = trigger ? text.slice(0, start) : text
    const suffix = trigger ? text.slice(startOfQuery) : ''
    const next = prefix + (!prefix || /\s$/.test(prefix) ? suffix.replace(/^ /, '') : suffix)
    update(next, selections)
    onPickSkill(skill)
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
    } else if (totalCount && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      const next = (clampedActive + (event.key === 'ArrowDown' ? 1 : -1) + totalCount) % totalCount
      setActive(next)
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' })
    } else if ((selectedSkill || selected) && !event.shiftKey && (event.key === 'Tab' || event.key === 'Enter')) {
      if (selectedSkill) pickSkill(selectedSkill)
      else if (selected) pick(selected)
    } else if (allowFallback || ready || !catalogKey || event.shiftKey || event.key !== 'Enter') {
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
    selectedSkill,
    skillChoices,
    choices,
    hasRemoteTarget: Boolean(catalogKey),
    cachedFor,
    loading: Boolean(catalogKey && !ready),
    refreshing,
    refresh,
    refreshTrigger,
    error: catalogKey && menuKey && job?.key === menuKey && job.error,
    pick,
    pickSkill,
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
  onOpenSkillModal,
}: {
  picker: ReturnType<typeof useNativeComposerPicker>
  isZh: boolean
  nativeEngine?: boolean
  groupMembers?: NativeComposerGroupMember[]
  onOpenSkillModal?: (mode: 'browse' | 'create') => void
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
  const isAt = picker.trigger === '@'
  const hasMembers = grouped.some((g) => g.kind === 'member')
  const hasSkills = isAt && picker.skillChoices.length > 0
  const label = isSlash
    ? isZh ? '原生指令 (/)' : 'Native commands (/)'
    : hasMembers
      ? isZh ? '成员与技能 (@)' : 'Members & Skills (@)'
      : picker.hasRemoteTarget
        ? isZh ? '技能与插件 (@)' : 'Skills & Apps (@)'
        : isZh ? '本地技能 (@Skill)' : 'Local Skills (@Skill)'
  const refreshLabel = nativeEngine ? (isZh ? '刷新列表' : 'Refresh') : (isZh ? '同步列表' : 'Sync')

  return <div className="native-composer-options" data-chats-at-popover="true">
    <header className="native-composer-options-header">
      <strong>{label}</strong>
      <div className="native-composer-header-actions">
        {isAt && onOpenSkillModal && (
          <>
            <button
              type="button"
              className="native-composer-skill-action is-primary"
              data-at-create-skill="true"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                picker.close()
                onOpenSkillModal('create')
              }}
            >
              <Icon name="add" />
              <span>{isZh ? '新建技能' : 'New Skill'}</span>
            </button>
            <button
              type="button"
              className="native-composer-skill-action"
              data-at-manage-skills="true"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                picker.close()
                onOpenSkillModal('browse')
              }}
            >
              <Icon name="sliders" />
              <span>{isZh ? '管理' : 'Manage'}</span>
            </button>
          </>
        )}
        {picker.hasRemoteTarget && (
          <button type="button" disabled={picker.refreshing} onMouseDown={event => event.preventDefault()} onClick={() => void picker.refresh()}>
            <Icon name="refresh" />
            {picker.refreshing ? (isZh ? '正在读取…' : 'Reading…') : refreshLabel}
          </button>
        )}
      </div>
    </header>
    {picker.error && !hasSkills && <p role="status">{nativeEngine
      ? (isZh ? '读取失败，请确认已在应用内登录该平台后重试。' : 'Sync failed. Make sure you are signed in to this provider and retry.')
      : (isZh ? '读取失败，请确认已连接并登录该网页后重试。' : 'Sync failed. Make sure you are connected and signed in.')}</p>}
    <div className="native-composer-options-list" id={picker.listId} role="listbox" aria-label={label}>
    {hasSkills && (
      <div className="native-composer-group is-local-skills">
        <div className="native-composer-group-title">{isZh ? '我的本地技能 (@Skill)' : 'My Local Skills (@Skill)'}</div>
        {picker.skillChoices.map((skill, idx) => (
          <button
            key={`local-skill:${skill.id}`}
            id={`${picker.listId}-${idx}`}
            type="button"
            role="option"
            data-chats-skill-option={skill.slug}
            aria-selected={picker.selectedSkill === skill}
            style={{ '--skill-accent': skillAccentHex(skill.accent) } as CSSProperties}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => picker.pickSkill(skill)}
          >
            <span className="native-composer-skill-orb" aria-hidden="true">
              <Icon name={skill.icon || 'sparkle'} />
            </span>
            <span className="native-composer-option-copy">
              <strong>
                {skill.name}
                <span className="native-composer-option-slug">@{skill.slug}</span>
              </strong>
              {skill.description && <span className="native-composer-option-desc">{skill.description}</span>}
            </span>
            <small>{isZh ? '技能' : 'Skill'}</small>
          </button>
        ))}
      </div>
    )}
    {grouped.map((group) => (
      <div key={group.kind} className={`native-composer-group${group.kind === 'member' ? ' is-members' : ''}`}>
        {(grouped.length > 1 || hasSkills || group.kind === 'member') && <div className="native-composer-group-title">{group.title}</div>}
        {group.items.map(({ item, memberBinding }) => {
          const flatIndex = picker.skillChoices.length + picker.choices.indexOf(item)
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
    {!picker.skillChoices.length && !picker.choices.length && !picker.error && <p role="status">{picker.refreshing
      ? (isZh ? '正在读取可用插件与技能列表…' : 'Reading live plugins & skills…')
      : picker.loading ? (isZh ? '正在加载…' : 'Loading…')
      : isAt && onOpenSkillModal
        ? (isZh ? '还没有匹配的本地技能，点击上方「新建技能」立即创建一个。' : 'No matching skills yet — click "New Skill" above to create one.')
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
