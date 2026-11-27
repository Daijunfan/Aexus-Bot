import '../styles/bots-command-craft.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Block, Item, Session, StoredSession } from '../../../shared/types'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { MessageListAvatar } from '../components/MessageListAvatar'
import { interfaceLanguage, translate as uiText, useI18n } from '../i18n'
import { isImeComposing } from '../utils/clientPlatform'
import { BlockView } from './Chat'
import { hasVisibleModalDialog, isSurfaceNodeActive, useIsMessageSurfaceVisible } from './useMessageSurfaceVisible'
import { resolveSessionPresence } from './LivePresenceBar'
import { emitAmbientFeedback } from './ambientFeedback'
import { playMessageMotion } from './surfaceMotion'
import { saveSnippetToStudyMindMap } from './saveToStudyMindMap'
import { saveChatSnippetToMission } from './saveToMission'

type Props = {
  employeeId: string
  employees: StoredSession[]
  sessions: Session[]
  groupMembers?: string[]
  onSelectEmployee?: (id: string) => void
  onOpenPrivate?: (id: string) => void
  onOpenWorkbench?: (id: string) => void
  onClose: () => void
}

export function AgentLivePeekDrawer({
  employeeId,
  employees,
  sessions,
  groupMembers,
  onSelectEmployee,
  onOpenPrivate,
  onOpenWorkbench,
  onClose,
}: Props) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const [tab, setTab] = useState<'tools' | 'stream'>('tools')
  const [items, setItems] = useState<Item[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [steerText, setSteerText] = useState('')
  const [steering, setSteering] = useState(false)
  const [interrupting, setInterrupting] = useState(false)
  const [closing, setClosing] = useState(false)
  const [savingFlow, setSavingFlow] = useState<'study' | 'mission' | null>(null)
  const [savedStudy, setSavedStudy] = useState(false)
  const [savedMission, setSavedMission] = useState(false)

  const rootRef = useRef<HTMLDivElement>(null)
  const drawerRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const closingRef = useRef(false)
  const closeCb = useRef(onClose)
  closeCb.current = onClose

  const surfaceVisible = useIsMessageSurfaceVisible(rootRef)

  // Immediate teardown when leaving Messages view (preserves 0 background polls & instant keep-alive hide)
  useEffect(() => {
    if (!surfaceVisible) onClose()
  }, [surfaceVisible, onClose])

  useLayoutEffect(() => {
    const panelEl = drawerRef.current
    if (!panelEl) return
    const motion = playMessageMotion(
      panelEl,
      [
        { opacity: 0, transform: 'translate3d(24px, 0, 0)' },
        { opacity: 1, transform: 'none' },
      ],
      180,
    )
    return () => {
      motion?.cancel()
    }
  }, [])

  const requestClose = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    const panelEl = drawerRef.current
    const overlayEl = rootRef.current
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!panelEl || prefersReduced || typeof panelEl.animate !== 'function') {
      closeCb.current()
      return
    }
    setClosing(true)
    const anim = playMessageMotion(
      panelEl,
      [
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        { opacity: 0, transform: 'translate3d(20px, 0, 0)' },
      ],
      115,
    )
    overlayEl?.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 115, easing: 'ease-out', fill: 'forwards' })
    if (!anim) {
      closeCb.current()
      return
    }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      closeCb.current()
    }
    const safety = setTimeout(finish, 145)
    void anim.finished.then(finish, finish).finally(() => clearTimeout(safety))
  }, [])

  const employee = useMemo(
    () => employees.find((c) => c.id === employeeId && !c.deleting),
    [employees, employeeId],
  )
  const liveSession = useMemo(
    () => sessions.find((s) => (s.cardId ?? s.id) === employeeId),
    [sessions, employeeId],
  )
  const presence = useMemo(() => resolveSessionPresence(liveSession), [liveSession])

  const switchableMembers = useMemo(() => {
    if (!groupMembers?.length) return []
    const busySet = new Set(
      sessions.filter((s) => s.busy || s.acknowledging).map((s) => s.cardId ?? s.id),
    )
    return groupMembers
      .map((id) => employees.find((c) => c.id === id && !c.deleting))
      .filter((c): c is StoredSession => Boolean(c))
      .sort((a, b) => {
        const aBusy = busySet.has(a.id) ? 0 : 1
        const bBusy = busySet.has(b.id) ? 0 : 1
        if (aBusy !== bBusy) return aBusy - bBusy
        return (a.title || a.id).localeCompare(b.title || b.id)
      })
  }, [groupMembers, employees, sessions])

  const refreshTranscript = useCallback(async () => {
    try {
      const res = await api.call<{ items?: Item[] }>('session.transcript', {
        id: employeeId,
        limit: 24,
        thinking: true,
      })
      setItems(Array.isArray(res?.items) ? res.items : [])
      setError('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [employeeId])

  useEffect(() => {
    stickToBottomRef.current = true
    setSavedStudy(false)
    setSavedMission(false)
    setLoading(true)
    setItems([])
    void refreshTranscript()
  }, [refreshTranscript])

  useEffect(() => {
    if (!surfaceVisible || closing) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let pendingWhileHidden = false
    const schedule = () => {
      if (!isSurfaceNodeActive(rootRef.current)) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        pendingWhileHidden = true
        return
      }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (isSurfaceNodeActive(rootRef.current) && document.visibilityState !== 'hidden') {
          void refreshTranscript()
        } else if (document.visibilityState === 'hidden') {
          pendingWhileHidden = true
        }
      }, 120)
    }
    const onVisibilityChange = () => {
      if (
        pendingWhileHidden &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        isSurfaceNodeActive(rootRef.current)
      ) {
        pendingWhileHidden = false
        void refreshTranscript()
      }
    }
    const off = api.onEvent((event) => {
      if (!isSurfaceNodeActive(rootRef.current)) return
      if (!event.channel.startsWith('session:')) return
      const payload = event.payload as { sessionId?: string; cardId?: string } | undefined
      if (
        payload?.cardId === employeeId ||
        (liveSession?.id && payload?.sessionId === liveSession.id) ||
        event.channel === 'session:turn-start' ||
        event.channel === 'session:turn-end'
      ) {
        schedule()
      }
    })
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      off()
    }
  }, [surfaceVisible, closing, employeeId, liveSession?.id, refreshTranscript])

  useEffect(() => {
    if (!surfaceVisible || closing) return
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !isImeComposing(event) &&
        isSurfaceNodeActive(rootRef.current) &&
        !hasVisibleModalDialog(rootRef.current) &&
        !document.querySelector('.messenger-menu,.app-select-menu')
      ) {
        event.preventDefault()
        event.stopPropagation()
        requestClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surfaceVisible, closing, requestClose])

  useEffect(() => {
    stickToBottomRef.current = true
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [tab, employeeId])

  useEffect(() => {
    const el = bodyRef.current
    if (!el || !stickToBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [items])

  const assistantBlocks = useMemo(() => {
    const collected: Array<{ key: string; itemId: string; block: Block }> = []
    for (const item of items) {
      if (item.role !== 'assistant') continue
      item.blocks.forEach((block, idx) => {
        collected.push({ key: `${item.id}:${idx}`, itemId: item.id, block })
      })
    }
    return collected
  }, [items])

  const toolBlocks = useMemo(
    () => assistantBlocks.filter(({ block }) => block.kind === 'tool'),
    [assistantBlocks],
  )
  const runningToolBlocks = useMemo(
    () => toolBlocks.filter(({ block }) => block.kind === 'tool' && block.running),
    [toolBlocks],
  )
  const visibleBlocks = tab === 'tools' ? toolBlocks : assistantBlocks

  const latestDigest = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (item.role !== 'assistant') continue
      const textParts = item.blocks
        .filter((b): b is Extract<Block, { kind: 'text' }> => b.kind === 'text' && Boolean(b.text?.trim()))
        .map((b) => b.text.trim())
      if (textParts.length > 0) {
        return { messageId: item.id, text: textParts.join('\n\n') }
      }
      const toolSummaries = item.blocks
        .filter((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool')
        .map((b) => {
          const detail = typeof b.result === 'string' && b.result.trim() ? `: ${b.result.trim().slice(0, 160)}` : ''
          return `- ${b.name}${detail}`
        })
      if (toolSummaries.length > 0) {
        return { messageId: item.id, text: toolSummaries.join('\n') }
      }
    }
    return null
  }, [items])

  const handleSaveToStudy = async () => {
    if (!latestDigest?.text || savingFlow) return
    setSavingFlow('study')
    setError('')
    try {
      const botName = employee?.title || employeeId
      await saveSnippetToStudyMindMap({
        text: latestDigest.text,
        title: `${botName} · ${isZh ? '实时研判摘录' : 'Live Insight'}`,
        sourceTitle: botName,
        authorName: botName,
        conversation: `employee:${employeeId}`,
        messageId: latestDigest.messageId,
      })
      setSavedStudy(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSavingFlow(null)
    }
  }

  const handlePushToMission = async () => {
    if (!latestDigest?.text || savingFlow) return
    setSavingFlow('mission')
    setError('')
    try {
      const botName = employee?.title || employeeId
      await saveChatSnippetToMission({
        sourceTitle: botName,
        authorName: botName,
        text: latestDigest.text,
        conversation: `employee:${employeeId}`,
        messageId: latestDigest.messageId,
      })
      setSavedMission(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSavingFlow(null)
    }
  }

  const handleInterrupt = async () => {
    if (interrupting || !liveSession?.busy) return
    setInterrupting(true)
    try {
      await api.call('session.interrupt', { id: employeeId })
      emitAmbientFeedback({
        icon: 'primitive-square',
        tone: 'info',
        label: uiText('Interrupted {0} active turn(s)', [1]),
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setInterrupting(false)
    }
  }

  const handleSteer = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = steerText.trim()
    if (!trimmed || steering) return
    setSteering(true)
    setError('')
    try {
      await api.call(liveSession?.busy ? 'session.enqueue' : 'session.send', {
        employee: employeeId,
        text: trimmed,
      })
      setSteerText('')
      stickToBottomRef.current = true
      emitAmbientFeedback({
        icon: 'send',
        tone: 'success',
        label: uiText('Steer sent to {0}', [employee?.title || employeeId]),
      })
      void refreshTranscript()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSteering(false)
    }
  }

  return (
    <div
      ref={rootRef}
      className="agent-peek-overlay"
      data-agent-peek-drawer={employeeId}
      data-phase={closing ? 'exit' : undefined}
      style={closing ? { pointerEvents: 'none' } : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <aside
        ref={drawerRef}
        className="agent-peek-drawer"
        role="complementary"
        aria-label={uiText('Live tool activity')}
      >
        {switchableMembers.length > 1 && onSelectEmployee && (
          <div className="agent-peek-switch-strip" role="tablist" aria-label={uiText('Group live status')}>
            {switchableMembers.map((member) => {
              const memberBusy = sessions.some((s) => (s.cardId ?? s.id) === member.id && (s.busy || s.acknowledging))
              return (
                <button
                  key={member.id}
                  type="button"
                  role="tab"
                  aria-selected={member.id === employeeId}
                  data-peek-switch={member.id}
                  className={`agent-peek-member-chip${member.id === employeeId ? ' is-selected' : ''}`}
                  onClick={() => onSelectEmployee(member.id)}
                >
                  {memberBusy && <span className="agent-peek-member-dot" aria-hidden="true" />}
                  <span>{member.title}</span>
                </button>
              )
            })}
          </div>
        )}

        <header className="agent-peek-head">
          <div className="agent-peek-identity">
            {employee && (
              <span className="agent-peek-avatar" aria-hidden="true">
                <MessageListAvatar
                  avatar={employee.avatar}
                  color={employee.color}
                  state={liveSession?.busy ? 'working' : 'idle'}
                  continuous
                />
              </span>
            )}
            <div className="agent-peek-title">
              <strong>
                <span>{employee?.title || employeeId}</span>
              </strong>
              <small>
                {liveSession?.busy ? presence.detail || uiText('Thinking now') : uiText('Idle')}
                {employee?.engine ? ` · ${employee.engine}` : ''}
              </small>
            </div>
          </div>

          <div className="agent-peek-head-actions">
            {liveSession?.busy && (
              <button
                type="button"
                className="agent-peek-icon-btn is-danger"
                data-peek-interrupt="true"
                disabled={interrupting}
                title={uiText('Stop turn')}
                aria-label={uiText('Stop turn')}
                onClick={() => void handleInterrupt()}
              >
                <Icon name="primitive-square" />
              </button>
            )}
            <button
              type="button"
              className="agent-peek-icon-btn"
              data-peek-save-library="true"
              disabled={!latestDigest?.text || savingFlow !== null}
              title={isZh ? '摘录最新结论至精读脑图' : 'Save latest insight to Study MindMap'}
              aria-label={isZh ? '摘录最新结论至精读脑图' : 'Save latest insight to Study MindMap'}
              onClick={() => void handleSaveToStudy()}
            >
              <Icon name={savingFlow === 'study' ? 'loading' : savedStudy ? 'check' : 'git-merge'} />
            </button>
            <button
              type="button"
              className="agent-peek-icon-btn"
              data-peek-save-mission="true"
              disabled={!latestDigest?.text || savingFlow !== null}
              title={isZh ? '推入 Mission 今日议题' : 'Push latest insight to Mission'}
              aria-label={isZh ? '推入 Mission 今日议题' : 'Push latest insight to Mission'}
              onClick={() => void handlePushToMission()}
            >
              <Icon name={savingFlow === 'mission' ? 'loading' : savedMission ? 'check' : 'notebook'} />
            </button>
            {onOpenPrivate && (
              <button
                type="button"
                className="agent-peek-icon-btn"
                data-peek-open-private="true"
                title={uiText('Open private chat')}
                aria-label={uiText('Open private chat')}
                onClick={() => {
                  onClose()
                  onOpenPrivate(employeeId)
                }}
              >
                <Icon name="comment-discussion" />
              </button>
            )}
            <button
              type="button"
              className="agent-peek-icon-btn"
              data-peek-open-workbench="true"
              title={uiText('Open workbench')}
              aria-label={uiText('Open workbench')}
              onClick={() => {
                onClose()
                if (onOpenWorkbench) onOpenWorkbench(employeeId)
                else void api.call('view.open', { kind: 'conversation', employee: employeeId })
              }}
            >
              <Icon name="terminal" />
            </button>
            <button
              type="button"
              className="agent-peek-icon-btn"
              data-peek-close="true"
              title={uiText('Close live peek')}
              aria-label={uiText('Close live peek')}
              onClick={requestClose}
            >
              <Icon name="close" />
            </button>
          </div>
        </header>

        <div className="agent-peek-toolbar">
          <div className="agent-peek-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'tools'}
              data-peek-tab="tools"
              className={tab === 'tools' ? 'is-active' : ''}
              onClick={() => setTab('tools')}
            >
              {uiText('Live tools')} ({toolBlocks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'stream'}
              data-peek-tab="stream"
              className={tab === 'stream' ? 'is-active' : ''}
              onClick={() => setTab('stream')}
            >
              {uiText('Full stream')}
            </button>
          </div>
          <div className="agent-peek-stats">
            <span>{uiText('{0} tool calls', [toolBlocks.length])}</span>
            {runningToolBlocks.length > 0 && (
              <span className="agent-peek-running-pill">{uiText('{0} running', [runningToolBlocks.length])}</span>
            )}
          </div>
        </div>

        {liveSession?.activityPreview?.kind === 'tool' && liveSession.activityPreview.tool && (
          <div className="agent-peek-spotlight" data-peek-running-tool="true">
            <Icon name="loading" />
            <strong>{uiText('Currently running')}</strong>
            <span>{liveSession.activityPreview.tool}</span>
          </div>
        )}

        <div
          className="agent-peek-body"
          ref={bodyRef}
          onScroll={(event) => {
            const el = event.currentTarget
            stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64
          }}
        >
          {error && (
            <p className="group-card-error" role="alert">
              {error}
            </p>
          )}
          {loading && visibleBlocks.length === 0 ? (
            <div className="agent-peek-empty">
              <Icon name="loading" />
              <span>{uiText('Loading…')}</span>
            </div>
          ) : visibleBlocks.length === 0 ? (
            <div className="agent-peek-empty" data-peek-empty="true">
              <Icon name="tools" />
              <span>
                {tab === 'tools' ? uiText('No tool calls in recent turns yet.') : uiText('No recent live activity yet.')}
              </span>
            </div>
          ) : (
            <div className="agent-peek-turn-group">
              {visibleBlocks.slice(-40).map(({ key, block }) => (
                <BlockView key={key} block={block} stateKey={`peek:${key}`} />
              ))}
            </div>
          )}
        </div>

        <form className="agent-peek-steer" onSubmit={(e) => void handleSteer(e)}>
          <input
            type="text"
            data-peek-steer-input="true"
            value={steerText}
            onChange={(e) => setSteerText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isImeComposing(e)) {
                e.preventDefault()
                e.stopPropagation()
              }
            }}
            placeholder={uiText('Send quick steer or follow-up…')}
            aria-label={uiText('Send quick steer or follow-up…')}
            disabled={steering}
          />
          <button type="submit" data-peek-steer-submit="true" disabled={steering || !steerText.trim()}>
            <Icon name="send" />
            <span>{uiText('Steer')}</span>
          </button>
        </form>
      </aside>
    </div>
  )
}
