import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { ChatComposerChoice, ChatComposerTrigger } from '../../../../shared/chats'
import { api } from '../../api'
import { Icon } from '../Icon'
import '../../styles/native-composer.css'

const choiceKey = (choice: ChatComposerChoice) => `${choice.kind}:${choice.label}`
const choiceIcon = (choice: ChatComposerChoice) => choice.kind === 'app' ? 'plug' : choice.kind === 'skill' ? 'sparkle' : 'tools'
type MenuCache = Partial<Record<ChatComposerTrigger, ChatComposerChoice[]>>

export function useNativeComposerPicker({ target, input, text, selections, update }: {
  target?: { id: string; binding?: string | null; command: 'chats.composer-options' | 'bot.composer-options' }
  input: RefObject<HTMLTextAreaElement | null>
  text: string
  selections: ChatComposerChoice[]
  update: (text: string, selections: ChatComposerChoice[]) => void
}) {
  const listId = useId()
  const [cursor, setCursor] = useState<number | null>(null)
  const [dismissed, setDismissed] = useState<string>()
  const [catalog, setCatalog] = useState<{ key: string; items: MenuCache }>()
  const [job, setJob] = useState<{ key: string; error?: true }>()
  const [active, setActive] = useState(0)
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
  const choices = open ? ready?.filter(item => item.label.toLowerCase().includes(query.toLowerCase()) &&
    !selections.some(choice => choiceKey(choice) === choiceKey(item))) ?? [] : []
  const selected = choices[active] ?? choices[0]
  const refreshing = Boolean(menuKey && job?.key === menuKey && !job.error)

  useEffect(() => {
    if (!catalogKey || !id || !command) return
    let stale = false
    for (const trigger of ['@', '/'] as const) {
      void api.call<ChatComposerChoice[]>(command, { id, trigger }).catch(() => []).then(items => {
        if (stale) return
        setCatalog(previous => {
          const current = previous?.key === catalogKey ? previous.items : {}
          return current[trigger] ? previous : { key: catalogKey, items: { ...current, [trigger]: items } }
        })
      })
    }
    return () => { stale = true }
  }, [catalogKey, command, id])

  async function refresh() {
    if (!catalogKey || !menuKey || !id || !command || !trigger || refreshing) return
    setJob({ key: menuKey })
    try {
      const refreshed = await api.call<ChatComposerChoice[]>(command, { id, trigger, query, refresh: true })
      const items = query ? await api.call<ChatComposerChoice[]>(command, { id, trigger }) : refreshed
      if (currentCatalog.current === catalogKey) {
        setCatalog(previous => ({ key: catalogKey, items: { ...(previous?.key === catalogKey ? previous.items : {}), [trigger]: items } }))
      }
      setJob(previous => previous?.key === menuKey ? undefined : previous)
    } catch {
      setJob(previous => previous?.key === menuKey ? { key: menuKey, error: true } : previous)
    }
  }

  function sync(element: HTMLTextAreaElement) {
    setCursor(element.selectionStart)
    setDismissed(undefined)
    setActive(0)
  }

  function pick(choice: ChatComposerChoice) {
    const start = startOfQuery - query.length - 1
    const prefix = text.slice(0, start)
    const suffix = text.slice(startOfQuery)
    const next = prefix + (!prefix || /\s$/.test(prefix) ? suffix.replace(/^ /, '') : suffix)
    update(next, [...selections, choice])
    setDismissed(key)
    setCursor(start)
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true })
      input.current?.setSelectionRange(start, start)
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

  return { open, listId, selected, choices, loading: !ready, refreshing, refresh, error: menuKey && job?.key === menuKey && job.error, pick, sync, openWith, onKeyDown,
    close: () => setDismissed(key), remove: (choice: ChatComposerChoice) => update(text, selections.filter(item => choiceKey(item) !== choiceKey(choice))) }
}

export function NativeComposerOptions({ picker, isZh }: { picker: ReturnType<typeof useNativeComposerPicker>; isZh: boolean }) {
  if (!picker.open) return null
  const label = isZh ? '应用和技能' : 'Apps and skills'
  const refreshLabel = isZh ? '从 Chrome 刷新' : 'Refresh from Chrome'
  return <div className="native-composer-options">
    <header className="native-composer-options-header">
      <strong>{label}</strong>
      <button type="button" disabled={picker.refreshing} onMouseDown={event => event.preventDefault()} onClick={() => void picker.refresh()}>
        <Icon name="refresh" />{picker.refreshing ? (isZh ? '正在刷新…' : 'Refreshing…') : refreshLabel}
      </button>
    </header>
    {picker.error && <p role="status">{isZh ? '刷新失败，请检查 Chrome 连接后重试。' : 'Refresh failed. Check your Chrome connection and try again.'}</p>}
    <div className="native-composer-options-list" id={picker.listId} role="listbox" aria-label={label}>
    {picker.choices.map((item, index) => (
      <button key={choiceKey(item)} id={`${picker.listId}-${index}`} type="button" role="option" aria-selected={picker.selected === item}
        onMouseDown={event => event.preventDefault()} onClick={() => picker.pick(item)}>
        <Icon name={choiceIcon(item)} /><strong>{item.label}</strong>
        <small>{item.kind === 'app' ? (isZh ? '应用' : 'App') : item.kind === 'skill' ? (isZh ? '技能' : 'Skill') : (isZh ? '工具' : 'Tool')}</small>
      </button>
    ))}
    </div>
    {!picker.choices.length && !picker.error && <p role="status">{picker.refreshing
      ? (isZh ? '正在读取 Chrome 菜单…' : 'Reading the Chrome menu…')
      : picker.loading ? (isZh ? '正在读取本地工具…' : 'Loading saved tools…')
      : (isZh ? '本地没有匹配项，可从 Chrome 刷新。' : 'No saved matches. Refresh from Chrome.')}</p>}
  </div>
}

export function NativeComposerChips({ selections, isZh, onRemove }: {
  selections: ChatComposerChoice[]; isZh: boolean; onRemove: (choice: ChatComposerChoice) => void
}) {
  if (!selections.length) return null
  return <div className="native-composer-chips" aria-label={isZh ? '已选应用和技能' : 'Selected apps and skills'}>
    {selections.map(choice => <span className="native-composer-chip" key={choiceKey(choice)}>
      <Icon name={choiceIcon(choice)} /><span>{choice.label}</span>
      <button type="button" aria-label={`${isZh ? '移除' : 'Remove'} ${choice.label}`} onClick={() => onRemove(choice)}><Icon name="close" /></button>
    </span>)}
  </div>
}
