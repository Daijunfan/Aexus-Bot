import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Bot, Cpu, PlusCircle, Send, X } from 'lucide-react'
import type {
  HubAgentDispatchRequest,
  HubAgentDispatchResult,
  HubAgentPresetId,
  HubContextSource,
  HubPostSynthesis,
} from '../../../shared/hub-agent'
import { employeeReady, type Store, type StoredSession } from '../../../shared/types'
import { api } from '../api'
import { interfaceLanguage, useI18n } from '../i18n'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { sliceUtf16Safe } from '../chat/utf16Safe'
import { openHubEntity } from '../navigation/hubRouter'

const LAST_HUB_BOT_KEY = 'aexus.hub.lastAskBotId'

export type HubAgentPresetDescriptor = {
  id: Exclude<HubAgentPresetId, 'custom'>
  zh: string
  en: string
  promptZh: string
  promptEn: string
}

export const HUB_AGENT_PRESETS: readonly HubAgentPresetDescriptor[] = [
  {
    id: 'summarize-facts',
    zh: '提炼三点核心事实',
    en: 'Extract 3 Core Facts',
    promptZh: '请用简洁要点提炼以下内容最关键的三条核心事实，以及一条值得后续跟踪的信号：',
    promptEn: 'Extract the 3 most important core facts and 1 follow-up signal from the following content:',
  },
  {
    id: 'verify-sources',
    zh: '核查信源与利益相关方',
    en: 'Verify Sources & Stakeholders',
    promptZh: '请核查以下内容的信源可靠性、潜在利益相关方立场、以及尚未被一手证据证实的关键断言：',
    promptEn: 'Audit source credibility, potential stakeholder bias, and unverified claims in the following content:',
  },
  {
    id: 'translate-study',
    zh: '翻译并对照精解',
    en: 'Translate & Annotated Study',
    promptZh: '请将以下内容精准翻译为中文，并对关键术语、隐含背景与核心论点做简明对照精解：',
    promptEn: 'Translate and provide concise side-by-side terminology and argument annotations for:',
  },
  {
    id: 'multi-bot-debate',
    zh: '多 Bot 正反交锋',
    en: 'Multi-Bot Pro/Con Debate',
    promptZh:
      '请以圆桌视角对以下内容进行正反交锋：【正方/乐观派分析师】给出最大机会与论据；【反方/红队审稿人】指出核心漏洞与风险；【主编汇总】给出可验证的下一步判断：',
    promptEn:
      'Run a structured pro/con roundtable on the following content: [Optimist Analyst] upside & evidence, [Red-Team Reviewer] flaws & risks, and [Chief Editor] verifiable next steps:',
  },
] as const

// --- Shared reactive synthesis store (persists across view switches & card re-renders) ---

const synthesisStore = new Map<string, HubPostSynthesis>()
const synthesisListeners = new Set<() => void>()

function notifySynthesisListeners(): void {
  for (const listener of synthesisListeners) listener()
}

export function getCachedPostSynthesis(postId: string): HubPostSynthesis | undefined {
  return synthesisStore.get(postId)
}

export function setCachedPostSynthesis(postId: string, synthesis: HubPostSynthesis | null): void {
  if (!postId) return
  if (synthesis === null) {
    if (synthesisStore.delete(postId)) notifySynthesisListeners()
    return
  }
  synthesisStore.set(postId, synthesis)
  notifySynthesisListeners()
}

export function usePostSynthesis(postId?: string): HubPostSynthesis | undefined {
  const subscribe = useCallback((listener: () => void) => {
    synthesisListeners.add(listener)
    return () => {
      synthesisListeners.delete(listener)
    }
  }, [])
  const getSnapshot = useCallback(() => (postId ? synthesisStore.get(postId) : undefined), [postId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function pickRememberedHubBot(
  sessions: readonly StoredSession[] | undefined,
  preferredId?: string,
): StoredSession | undefined {
  if (!Array.isArray(sessions) || sessions.length === 0) return undefined
  const ready = sessions.filter((s) => !s.deleting && employeeReady(s))
  if (preferredId) {
    const explicit = ready.find((s) => s.id === preferredId)
    if (explicit) return explicit
  }
  try {
    const lastId = localStorage.getItem(LAST_HUB_BOT_KEY)
    if (lastId) {
      const remembered = ready.find((s) => s.id === lastId)
      if (remembered) return remembered
    }
  } catch {}
  return ready.find((s) => s.managementRole === 'secretary') ?? ready[0]
}

export function rememberHubBotId(employeeId: string): void {
  try {
    localStorage.setItem(LAST_HUB_BOT_KEY, employeeId)
  } catch {}
}

function buildPromptForDispatch(request: HubAgentDispatchRequest, isZh: boolean): string {
  const presetObj = request.preset && request.preset !== 'custom'
    ? HUB_AGENT_PRESETS.find((p) => p.id === request.preset)
    : undefined
  const instruction =
    request.prompt?.trim() ||
    (presetObj ? (isZh ? presetObj.promptZh : presetObj.promptEn) : isZh ? '请研判以下内容的核心要点：' : 'Synthesize the key points:')

  const rawBody = (request.source.text || request.source.excerpt || '').trim()
  const clipped = rawBody.length > 8000 ? `${sliceUtf16Safe(rawBody, 0, 7999)}…` : rawBody
  const header = request.source.title?.trim() ? `标题：${request.source.title.trim()}\n\n` : ''
  return `${instruction}\n\n${header}${clipped}`.trim()
}

function extractTextFromSessionItem(item: unknown): string {
  if (!item || typeof item !== 'object') return ''
  const rec = item as Record<string, unknown>
  if (typeof rec.text === 'string' && rec.text.trim()) return rec.text
  if (typeof rec.content === 'string' && rec.content.trim()) return rec.content
  if (Array.isArray(rec.content)) {
    return rec.content
      .map((part) => (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string' ? (part as Record<string, unknown>).text : ''))
      .join('')
  }
  return ''
}

/**
 * Dispatches an in-place Bot synthesis request.
 * First attempts the native `hub.agent.dispatch` backend command; if not yet merged,
 * gracefully falls back to streaming via `session.send` + live session events without leaving the current view.
 */
export async function dispatchHubAgent(
  request: HubAgentDispatchRequest,
  options?: {
    sessions?: readonly StoredSession[]
    onUpdate?: (synthesis: HubPostSynthesis) => void
  },
): Promise<HubAgentDispatchResult & { synthesis?: HubPostSynthesis }> {
  const isZh = interfaceLanguage() === 'zh-CN'
  let sessions = options?.sessions
  if (!sessions || sessions.length === 0) {
    const store = await api.call<Store>('session.list').catch(() => null)
    sessions = store?.sessions ?? []
  }

  const targetBot = pickRememberedHubBot(sessions, request.employeeId)
  if (!targetBot) {
    const err = isZh ? '暂无就绪的 Bot，请先创建或启动一个 Bot' : 'No ready Bot available yet'
    emitAmbientFeedback({ source: 'error', tone: 'error', icon: 'warning', label: err })
    return { ok: false, error: err }
  }

  rememberHubBotId(targetBot.id)

  const postId = request.source.postId || `ctx_${Date.now()}`
  const channelId = request.source.channelId || ''
  const synthesisId = `syn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  const now = Date.now()

  const initialSynthesis: HubPostSynthesis = {
    id: synthesisId,
    postId,
    channelId,
    employeeId: targetBot.id,
    employeeName: targetBot.title,
    preset: request.preset ?? 'summarize-facts',
    summaryMd: '',
    status: 'streaming',
    createdAt: now,
    updatedAt: now,
  }

  const publish = (next: HubPostSynthesis) => {
    if (request.source.postId) {
      setCachedPostSynthesis(request.source.postId, next)
    }
    options?.onUpdate?.(next)
  }

  publish(initialSynthesis)

  // 1. Try unified backend dispatcher if available
  try {
    const nativeRes = await api.call<HubAgentDispatchResult & { synthesis?: HubPostSynthesis }>('hub.agent.dispatch', {
      ...request,
      employeeId: targetBot.id,
    })
    if (nativeRes?.ok) {
      if (nativeRes.synthesis) {
        publish(nativeRes.synthesis)
      }
      return nativeRes
    }
  } catch {
    // Backend command not yet available in this branch — fall back to live session streaming below.
  }

  // 2. Fallback: stream directly from the target Bot's session without navigating away
  const promptText = buildPromptForDispatch(request, isZh)
  let currentSynthesis = initialSynthesis
  let accumulated = ''
  let settled = false
  let timeoutId: ReturnType<typeof setTimeout> | undefined

  const off = api.onEvent((event) => {
    if (settled) return
    const payload = event.payload as Record<string, unknown> | undefined
    const eventSessionId = String(payload?.id ?? payload?.sessionId ?? payload?.cardId ?? '')
    if (eventSessionId && eventSessionId !== targetBot.id && eventSessionId !== currentSynthesis.sessionId) {
      return
    }
    if (event.channel === 'session:delta') {
      const delta = typeof payload?.delta === 'string' ? payload.delta : typeof payload?.text === 'string' ? payload.text : ''
      if (delta) {
        accumulated += delta
        currentSynthesis = {
          ...currentSynthesis,
          summaryMd: accumulated,
          updatedAt: Date.now(),
        }
        publish(currentSynthesis)
      }
    } else if (event.channel === 'session:item') {
      const item = payload?.item as Record<string, unknown> | undefined
      if (item?.role === 'assistant') {
        const txt = extractTextFromSessionItem(item)
        if (txt && txt.length >= accumulated.length) {
          accumulated = txt
          currentSynthesis = {
            ...currentSynthesis,
            summaryMd: accumulated,
            updatedAt: Date.now(),
          }
          publish(currentSynthesis)
        }
      }
    } else if (event.channel === 'session:turn-end') {
      settled = true
      if (timeoutId) clearTimeout(timeoutId)
      off()
      currentSynthesis = {
        ...currentSynthesis,
        summaryMd: accumulated || (isZh ? '（Bot 已完成响应，点击“追问”查看完整会话）' : '(Bot finished; click Follow up to view thread)'),
        status: 'done',
        updatedAt: Date.now(),
      }
      publish(currentSynthesis)
    } else if (event.channel === 'session:error') {
      settled = true
      if (timeoutId) clearTimeout(timeoutId)
      off()
      const msg = typeof payload?.error === 'string' ? payload.error : isZh ? 'Bot 响应中断' : 'Bot turn failed'
      currentSynthesis = {
        ...currentSynthesis,
        summaryMd: accumulated ? `${accumulated}\n\n[${msg}]` : msg,
        status: 'error',
        updatedAt: Date.now(),
      }
      publish(currentSynthesis)
    }
  })

  // Safety timeout so card never stays stuck in streaming forever
  timeoutId = setTimeout(() => {
    if (settled) return
    settled = true
    off()
    currentSynthesis = {
      ...currentSynthesis,
      summaryMd:
        accumulated ||
        (isZh ? 'Bot 正在后台深度处理中，可点击下方「追问 (右侧伴读)」查看实时进度。' : 'Bot is still processing; click Follow up to inspect live output.'),
      status: 'done',
      updatedAt: Date.now(),
    }
    publish(currentSynthesis)
  }, 45_000)

  try {
    await api.call('session.send', {
      id: targetBot.id,
      text: promptText,
    })
    return {
      ok: true,
      employeeId: targetBot.id,
      sessionId: targetBot.id,
      synthesisId,
      synthesis: currentSynthesis,
    }
  } catch (err) {
    settled = true
    if (timeoutId) clearTimeout(timeoutId)
    off()
    const msg = err instanceof Error ? err.message : String(err)
    currentSynthesis = {
      ...currentSynthesis,
      summaryMd: msg,
      status: 'error',
      updatedAt: Date.now(),
    }
    publish(currentSynthesis)
    return { ok: false, employeeId: targetBot.id, synthesisId, error: msg, synthesis: currentSynthesis }
  }
}

export type HubBotPopoverProps = {
  source: HubContextSource
  anchorRect?: DOMRect | null
  sessions?: readonly StoredSession[]
  onClose: () => void
  onDispatched?: (synthesis: HubPostSynthesis, result: HubAgentDispatchResult) => void
  onDirectChat?: (employeeId: string, prompt?: string) => void
}

/**
 * Floating frosted-glass Bot dispatch popover triggered by pressing `B` or clicking "问 Bot".
 * Remembers last-used Bot/Secretary, offers 4 structured presets + custom prompt, and dispatches in-place.
 */
export const HubBotPopover = memo(function HubBotPopover({
  source,
  anchorRect,
  sessions: propSessions,
  onClose,
  onDispatched,
  onDirectChat,
}: HubBotPopoverProps) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [loadedSessions, setLoadedSessions] = useState<readonly StoredSession[]>(propSessions ?? [])
  const [customPrompt, setCustomPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (propSessions && propSessions.length > 0) {
      setLoadedSessions(propSessions)
      return
    }
    let alive = true
    void api
      .call<Store>('session.list')
      .then((store) => {
        if (alive && Array.isArray(store?.sessions)) setLoadedSessions(store.sessions)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [propSessions])

  const readyBots = useMemo(
    () => loadedSessions.filter((s) => !s.deleting && employeeReady(s)),
    [loadedSessions],
  )

  const [selectedBotId, setSelectedBotId] = useState<string>(() => pickRememberedHubBot(propSessions)?.id ?? '')

  useEffect(() => {
    if (!selectedBotId && readyBots.length > 0) {
      const picked = pickRememberedHubBot(readyBots)
      if (picked) setSelectedBotId(picked.id)
    }
  }, [readyBots, selectedBotId])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) {
        onClose()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const runDispatch = useCallback(
    async (preset: HubAgentPresetId, promptOverride?: string) => {
      if (submitting) return
      setSubmitting(true)
      const employeeId = selectedBotId || pickRememberedHubBot(readyBots)?.id
      if (employeeId) rememberHubBotId(employeeId)
      try {
        const res = await dispatchHubAgent(
          {
            source,
            writeBack: 'inline-card',
            employeeId,
            preset,
            ...(promptOverride ? { prompt: promptOverride } : {}),
            title: source.title,
          },
          { sessions: readyBots },
        )
        if (res.synthesis) {
          onDispatched?.(res.synthesis, res)
        }
        onClose()
      } finally {
        setSubmitting(false)
      }
    },
    [submitting, selectedBotId, readyBots, source, onDispatched, onClose],
  )

  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)
  const popoverWidth = 328

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const pad = 12
    const measuredHeight = panelRef.current?.offsetHeight || (readyBots.length > 0 ? 290 : 172)

    if (!anchorRect) {
      setCoords({
        top: Math.max(pad, Math.min(vh - measuredHeight - pad, 64)),
        left: Math.max(pad, vw - popoverWidth - 16),
      })
      return
    }

    const preferredLeft = anchorRect.right - popoverWidth
    const left = Math.max(pad, Math.min(vw - popoverWidth - pad, preferredLeft))
    const belowTop = anchorRect.bottom + 8
    const fitsBelow = belowTop + measuredHeight <= vh - pad
    const aboveTop = anchorRect.top - measuredHeight - 8
    const top = fitsBelow
      ? belowTop
      : aboveTop >= pad
        ? aboveTop
        : Math.max(pad, vh - measuredHeight - pad)
    setCoords({ top, left })
  }, [anchorRect, readyBots.length])

  const popoverNode = (
    <div
      ref={panelRef}
      className="hub-bot-popover"
      role="dialog"
      aria-label={isZh ? '派发 Bot 原位研判' : 'Dispatch Bot Synthesis'}
      onClick={(event) => event.stopPropagation()}
      style={{
        position: 'fixed',
        top: coords?.top ?? -9999,
        left: coords?.left ?? -9999,
        visibility: coords ? 'visible' : 'hidden',
        width: popoverWidth,
        maxWidth: 'calc(100vw - 24px)',
        borderRadius: 14,
        border: '1px solid var(--border)',
        background: 'color-mix(in srgb, var(--bg-elev) 96%, transparent)',
        color: 'var(--fg)',
        backdropFilter: 'blur(18px) saturate(1.3)',
        WebkitBackdropFilter: 'blur(18px) saturate(1.3)',
        boxShadow: '0 18px 42px rgba(2, 6, 23, 0.24), 0 2px 8px rgba(2, 6, 23, 0.08)',
        padding: 13,
        zIndex: 10050,
        boxSizing: 'border-box',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 650, color: 'var(--fg)' }}>
          <Cpu size={14} style={{ color: 'var(--accent)' }} />
          {isZh ? '原位召唤 Bot 研判' : 'In-Place Bot Co-Pilot'}
        </span>
        <button
          type="button"
          className="hub-bot-close-btn"
          aria-label={isZh ? '关闭' : 'Close'}
          onClick={onClose}
          style={{
            border: 'none',
            background: 'transparent',
            color: 'var(--muted, var(--fg-dim))',
            cursor: 'pointer',
            padding: 3,
            borderRadius: 6,
            display: 'inline-flex',
          }}
        >
          <X size={14} />
        </button>
      </div>

      {readyBots.length > 0 ? (
        <>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 5,
              marginBottom: 10,
            }}
            role="radiogroup"
            aria-label={isZh ? '选择执行 Bot' : 'Select Bot'}
          >
            {readyBots.slice(0, 6).map((bot) => {
              const active = bot.id === selectedBotId
              return (
                <button
                  key={bot.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => {
                    setSelectedBotId(bot.id)
                    rememberHubBotId(bot.id)
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 9px',
                    borderRadius: 999,
                    fontSize: 11.5,
                    fontWeight: active ? 600 : 500,
                    border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
                    background: active
                      ? 'color-mix(in srgb, var(--accent) 16%, var(--bg-elev))'
                      : 'var(--bg-alt)',
                    color: active ? 'var(--accent)' : 'var(--fg)',
                    cursor: 'pointer',
                  }}
                >
                  <Bot size={11} />
                  <span>{bot.title}</span>
                </button>
              )
            })}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 10 }}>
            {HUB_AGENT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="hub-bot-preset-btn"
                disabled={submitting}
                data-hub-preset={preset.id}
                onClick={() => void runDispatch(preset.id)}
                style={{
                  textAlign: 'left',
                  padding: '7px 9px',
                  borderRadius: 9,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-alt)',
                  color: 'var(--fg)',
                  fontSize: 11.5,
                  fontWeight: 520,
                  cursor: submitting ? 'wait' : 'pointer',
                  lineHeight: 1.35,
                }}
              >
                {isZh ? preset.zh : preset.en}
              </button>
            ))}
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault()
              const trimmed = customPrompt.trim()
              if (!trimmed) return
              void runDispatch('custom', trimmed)
            }}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <input
              ref={inputRef}
              type="text"
              className="hub-bot-input"
              value={customPrompt}
              onChange={(event) => setCustomPrompt(event.target.value)}
              placeholder={isZh ? '输入自定义研判指令…' : 'Ask a custom question…'}
              style={{
                flex: 1,
                minWidth: 0,
                padding: '6px 9px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--bg)',
                color: 'var(--fg)',
                fontSize: 12,
                outline: 'none',
              }}
            />
            <button
              type="submit"
              disabled={submitting || !customPrompt.trim()}
              aria-label={isZh ? '发送研判' : 'Send synthesis'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 30,
                height: 30,
                borderRadius: 8,
                border: 'none',
                background: 'var(--accent)',
                color: 'var(--button-ink, #fff)',
                cursor: submitting ? 'wait' : 'pointer',
                opacity: !customPrompt.trim() ? 0.45 : 1,
              }}
            >
              <Send size={13} />
            </button>
          </form>

          {onDirectChat && selectedBotId && (
            <div style={{ marginTop: 9, display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onDirectChat(selectedBotId, customPrompt.trim() || undefined)
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--accent)',
                  fontSize: 11.5,
                  fontWeight: 550,
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {isZh ? '改用完整私聊窗口打开 ↗' : 'Open in full direct chat ↗'}
              </button>
            </div>
          )}
        </>
      ) : (
        <div
          className="hub-bot-empty-state"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            padding: '10px 11px',
            borderRadius: 10,
            border: '1px solid var(--border)',
            background: 'var(--bg-alt)',
          }}
        >
          <p style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--muted, var(--fg-dim))', margin: 0 }}>
            {isZh
              ? '暂无就绪的 AI 员工。先前往 Bots 创建或启动一名员工，即可在此原位提炼要点、核查信源或翻译精解。'
              : 'No ready Bot available yet. Create or start a Bot in Bots to summarize, verify, or study posts in place.'}
          </p>
          <button
            type="button"
            className="hub-bot-empty-cta"
            onClick={() => {
              onClose()
              void openHubEntity({ kind: 'chat', conversation: 'inbox' })
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              height: 32,
              padding: '0 12px',
              borderRadius: 9,
              border: 'none',
              background: 'var(--accent)',
              color: 'var(--button-ink, #fff)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <PlusCircle size={14} />
            <span>{isZh ? '前往 Bots 创建员工' : 'Create / Start a Bot'}</span>
          </button>
        </div>
      )}
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(popoverNode, document.body) : popoverNode
})

export default HubBotPopover
