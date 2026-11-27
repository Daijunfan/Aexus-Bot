import '../styles/co-reading-stage.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  Cpu,
  FlaskConical,
  GitBranch,
  Layers,
  Loader2,
  MapPin,
  MessageSquare,
  NotebookText,
  Pin,
  Send,
  Server,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react'
import type {
  LibraryAgentAction,
  LibraryAgentTask,
  LibraryAgentWriteBackTarget,
} from '../../../shared/library-agent'
import type { CloudHost } from '../../../shared/remote'
import type { Item } from '../../../shared/types'
import { api } from '../api'
import { pushEntityToMission } from '../chat/saveToMission'
import { EmployeePortrait } from '../components/EmployeePortrait'
import { interfaceLanguage } from '../i18n'
import { sliceUtf16Safe } from './mindmapLayout'
import {
  type BotEmployee,
  type LibraryBotDispatchInput,
  pickDefaultBotId,
  presetActionLabel,
  saveLastBotId,
  sortReadyEmployees,
} from './LibraryBotBridge'
import { lt, useI18n } from './libraryText'
import { buildReaderAssetUrl, isLibrarySurfaceActive } from './studyHelpers'

export type CoReadingAnchor = {
  cardId?: string
  documentId?: string
  documentTitle?: string
  page?: number
  locator?: { page?: number; section?: number }
  selection?: {
    rects?: Array<{ page: number; x: number; y: number; width: number; height: number }>
    start?: number
    end?: number
  }
  excerpt?: string
  /** High-DPI cropped PNG data URL captured from PDF canvas for formula/architecture diagram preview. */
  snapshotDataUrl?: string
  /** Saved study-card image asset path if already persisted in Study Reader. */
  imageAsset?: string
  color?: string
}

type LiveToolPill = {
  id: string
  name: string
  status: string
  summary?: string
}

const LAST_HOST_KEY = 'aexus.library.coread.lastHostId'

function loadLastHostId(): string {
  try {
    return localStorage.getItem(LAST_HOST_KEY) || ''
  } catch {
    return ''
  }
}

function saveLastHostId(id: string): void {
  try {
    if (id) localStorage.setItem(LAST_HOST_KEY, id)
    else localStorage.removeItem(LAST_HOST_KEY)
  } catch {
    /* ignore */
  }
}

function extractLiveActivity(items: Item[] | undefined): {
  streamingText: string
  tools: LiveToolPill[]
} {
  if (!Array.isArray(items) || items.length === 0) {
    return { streamingText: '', tools: [] }
  }
  const tools: LiveToolPill[] = []
  const textParts: string[] = []
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (item.role === 'user') break
    if (item.role !== 'assistant') continue
    for (const block of item.blocks) {
      if (block.kind === 'text' && block.text.trim()) {
        textParts.unshift(block.text.trim())
      } else if (block.kind === 'tool') {
        const inputText =
          typeof block.input === 'string'
            ? block.input.trim()
            : block.input && typeof block.input === 'object'
              ? JSON.stringify(block.input)
              : ''
        tools.unshift({
          id: block.id || `${block.name}-${tools.length}`,
          name: block.name || 'tool',
          status: block.running ? 'running' : block.isError ? 'failed' : 'completed',
          summary:
            typeof block.result === 'string' && block.result.trim()
              ? sliceUtf16Safe(block.result.trim(), 120)
              : inputText
                ? sliceUtf16Safe(inputText, 120)
                : undefined,
        })
      }
    }
  }
  return { streamingText: textParts.join('\n\n'), tools: tools.slice(-6) }
}

function stripFencedJsonNoise(raw: string): string {
  return raw
    .replace(/```json\s*\n\s*\{[\s\S]*?"(?:comment|outlineTree|children|clozes)"[\s\S]*?\}\s*```/gi, '')
    .trim() || raw.trim()
}

export function CoReadingCompanionPane(props: {
  workspace?: string
  active?: boolean
  document: any | null
  studySet: any | null
  activeCardId?: string | null
  anchor: CoReadingAnchor | null
  employees: BotEmployee[]
  busyEmployeeIds?: Set<string>
  tasks: LibraryAgentTask[]
  initialAction?: 'pdf.explain' | 'pdf.reproduce' | null
  onConsumeInitialAction?: () => void
  onDispatchTask: (input: LibraryBotDispatchInput) => Promise<LibraryAgentTask>
  onCancelTask: (taskId: string) => Promise<unknown>
  onApplyTask: (taskId: string) => Promise<unknown>
  onPinToMargin?: (opts: {
    cardId?: string
    anchor?: CoReadingAnchor | null
    text: string
    employeeTitle?: string
    actionLabel?: string
  }) => Promise<string | undefined>
  onLocateAnchor: (target: { page?: number; pageOffset?: number; cardId?: string; quote?: string }) => void
  onSwitchToMindMap?: () => void
  onOpenBotChat?: (target: { employeeId?: string; chatId?: string }) => void
  onClearAnchor?: () => void
}) {
  const {
    workspace,
    active = true,
    document: activeDoc,
    studySet,
    activeCardId,
    anchor,
    employees,
    busyEmployeeIds,
    tasks,
    initialAction,
    onConsumeInitialAction,
    onDispatchTask,
    onCancelTask,
    onApplyTask,
    onPinToMargin,
    onLocateAnchor,
    onSwitchToMindMap,
    onOpenBotChat,
    onClearAnchor,
  } = props
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'

  const readyEmployees = useMemo(() => sortReadyEmployees(employees), [employees])
  const [selectedBotId, setSelectedBotId] = useState<string>(() => pickDefaultBotId(readyEmployees))
  const [hosts, setHosts] = useState<CloudHost[]>([])
  const [hostsLoaded, setHostsLoaded] = useState(false)
  const [hostsLoading, setHostsLoading] = useState(false)
  const [selectedHostId, setSelectedHostId] = useState<string>(() => loadLastHostId())
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [pinningTaskId, setPinningTaskId] = useState<string | null>(null)
  const [pinnedTaskIds, setPinnedTaskIds] = useState<Record<string, string>>({})
  const [pushingMissionId, setPushingMissionId] = useState<string | null>(null)
  const [pushedMissionIds, setPushedMissionIds] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')
  const [liveActivity, setLiveActivity] = useState<{
    taskId: string
    streamingText: string
    tools: LiveToolPill[]
  } | null>(null)
  const paneRef = useRef<HTMLElement | null>(null)
  const threadRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const hostsLoadedRef = useRef(false)
  const hostsPromiseRef = useRef<Promise<CloudHost[]> | null>(null)
  const hostsRef = useRef<CloudHost[]>([])
  hostsRef.current = hosts

  useEffect(() => {
    if (!selectedBotId && readyEmployees.length > 0) {
      setSelectedBotId(pickDefaultBotId(readyEmployees))
    }
  }, [readyEmployees, selectedBotId])

  // Lazy-load registered Cloud Hosts (GPU servers) only on demand (host picker focus or GPU Repro click)
  const ensureHostsLoaded = useCallback(async (): Promise<CloudHost[]> => {
    if (hostsLoadedRef.current) return hostsRef.current
    if (hostsPromiseRef.current) return hostsPromiseRef.current
    setHostsLoading(true)
    const pending = (async () => {
      try {
        const list = await api.call<CloudHost[]>('host.list', {})
        const normalized = Array.isArray(list) ? list : []
        hostsLoadedRef.current = true
        setHostsLoaded(true)
        setHosts(normalized)
        setSelectedHostId((cur) => {
          if (cur && normalized.some((h) => h.id === cur)) return cur
          const preferred = normalized.find((h) => h.status?.connected) ?? normalized[0]
          return preferred?.id ?? ''
        })
        return normalized
      } catch {
        hostsLoadedRef.current = true
        setHostsLoaded(true)
        return []
      } finally {
        setHostsLoading(false)
        hostsPromiseRef.current = null
      }
    })()
    hostsPromiseRef.current = pending
    return pending
  }, [])

  const selectedEmployee = useMemo(
    () => readyEmployees.find((e) => e.id === selectedBotId) ?? readyEmployees[0],
    [readyEmployees, selectedBotId],
  )
  const selectedHost = useMemo(
    () => hosts.find((h) => h.id === selectedHostId) ?? null,
    [hosts, selectedHostId],
  )

  // Resolve active anchor card (explicit anchor > currently selected card in studySet)
  const effectiveAnchor = useMemo<CoReadingAnchor | null>(() => {
    if (anchor) return anchor
    if (!activeCardId || !Array.isArray(studySet?.cards)) return null
    const card = studySet.cards.find((c: any) => String(c.id) === activeCardId)
    if (!card) return null
    const page = card?.source?.locator?.page ?? card?.trace?.page
    return {
      cardId: String(card.id),
      documentId: card?.source?.documentId ?? card?.trace?.documentId ?? activeDoc?.id,
      documentTitle: activeDoc?.title,
      page: typeof page === 'number' ? page : undefined,
      locator: card?.source?.locator ?? (typeof page === 'number' ? { page } : undefined),
      selection: card?.source?.selection,
      excerpt: typeof card.editedText === 'string' ? card.editedText : typeof card.text === 'string' ? card.text : '',
      imageAsset: typeof card.imageAsset === 'string' ? card.imageAsset : undefined,
      color: typeof card.color === 'string' ? card.color : undefined,
    }
  }, [anchor, activeCardId, studySet?.cards, activeDoc?.id, activeDoc?.title])

  const anchorImageUrl = useMemo(() => {
    if (effectiveAnchor?.snapshotDataUrl) return effectiveAnchor.snapshotDataUrl
    if (effectiveAnchor?.imageAsset) {
      return buildReaderAssetUrl(workspace, effectiveAnchor.imageAsset)
    }
    return ''
  }, [effectiveAnchor?.snapshotDataUrl, effectiveAnchor?.imageAsset, workspace])

  // Relevant Co-Reading tasks for this document / study set (oldest -> newest conversation order)
  const relevantTasks = useMemo(() => {
    const docId = activeDoc?.id ? String(activeDoc.id) : ''
    const setId = studySet?.id ? String(studySet.id) : ''
    return tasks
      .filter((t) => {
        if (docId && t.source.documentId === docId) return true
        if (setId && (t.source.studySetId === setId || t.appliedArtifacts?.studySetId === setId)) return true
        return false
      })
      .slice(0, 24)
      .reverse()
  }, [tasks, activeDoc?.id, studySet?.id])

  const runningTask = useMemo(
    () => relevantTasks.find((t) => t.status === 'running' || t.status === 'queued') ?? null,
    [relevantTasks],
  )

  // Stream live tool calls + partial derivation text directly inside the Co-Reading stage!
  useEffect(() => {
    if (!active || !runningTask?.employeeId) {
      setLiveActivity(null)
      return
    }
    let alive = true
    const empId = runningTask.employeeId
    const taskId = runningTask.id
    let timer: number | null = null
    let eventDebounce: number | null = null

    const canPollLive = () => {
      if (!alive) return false
      if (
        typeof document !== 'undefined' &&
        (document.hidden || document.documentElement.dataset.windowHidden === 'true')
      ) {
        return false
      }
      return isLibrarySurfaceActive(paneRef.current, active)
    }

    const stopPollingTimers = () => {
      if (timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
      if (eventDebounce !== null) {
        window.clearTimeout(eventDebounce)
        eventDebounce = null
      }
    }

    const pollLive = async () => {
      if (!canPollLive()) return
      try {
        const liveList = await api.call<Array<{ id: string; cardId?: string }>>('session.list', { live: true })
        if (!canPollLive() || !Array.isArray(liveList)) return
        const match = liveList.find((s) => s.cardId === empId || s.id === empId)
        if (!match) return
        const snap = await api.call<{ items?: Item[] }>('session.snapshot', { id: match.id })
        if (!canPollLive()) return
        const act = extractLiveActivity(snap?.items)
        setLiveActivity({ taskId, ...act })
      } catch {
        /* ignore transient poll error */
      }
    }

    const syncPolling = () => {
      if (!canPollLive()) {
        stopPollingTimers()
        return
      }
      if (timer === null) {
        void pollLive()
        timer = window.setInterval(() => {
          if (!canPollLive()) {
            stopPollingTimers()
            return
          }
          void pollLive()
        }, 1100)
      }
    }

    syncPolling()

    const observer =
      typeof document !== 'undefined' && typeof MutationObserver === 'function'
        ? new MutationObserver(syncPolling)
        : null
    if (observer && typeof document !== 'undefined') {
      const observed = new Set<Element>()
      const observeNode = (node: Element | null | undefined, filter: string[]) => {
        if (!node || observed.has(node)) return
        observed.add(node)
        observer.observe(node, { attributes: true, attributeFilter: filter })
      }
      if (document.documentElement) {
        observeNode(document.documentElement, [
          'data-presentation',
          'data-window-hidden',
          'hidden',
          'inert',
          'data-view-frozen',
          'style',
          'class',
        ])
      }
      const start =
        paneRef.current ??
        (typeof document.querySelector === 'function' ? document.querySelector('.library-view') : null)
      for (let cur: Element | null = start; cur; cur = cur.parentElement) {
        observeNode(cur, ['hidden', 'inert', 'data-view-frozen', 'style', 'class'])
      }
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', syncPolling)
    }

    const off = api.onEvent((event) => {
      if (
        event.channel === 'session:item' ||
        event.channel === 'session:delta' ||
        event.channel === 'session:turn-end'
      ) {
        if (!canPollLive()) return
        if (eventDebounce !== null) return
        eventDebounce = window.setTimeout(() => {
          eventDebounce = null
          if (!canPollLive()) return
          void pollLive()
        }, 260)
      }
    })
    return () => {
      alive = false
      stopPollingTimers()
      observer?.disconnect()
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', syncPolling)
      }
      off()
    }
  }, [active, runningTask?.id, runningTask?.employeeId])

  useEffect(() => {
    if (threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight
    }
  }, [relevantTasks.length, liveActivity?.streamingText, liveActivity?.tools.length])

  const buildSource = useCallback(
    (includeHost: boolean, hostOverride?: CloudHost | null) => {
      const a = effectiveAnchor
      const hasSel = Boolean(a && (a.excerpt?.trim() || a.selection?.rects?.length))
      const hostToUse = hostOverride !== undefined ? hostOverride : selectedHost
      return {
        kind: hasSel ? ('reader-selection' as const) : ('reader-document' as const),
        workspace: workspace || undefined,
        documentId: a?.documentId ?? (activeDoc?.id ? String(activeDoc.id) : undefined),
        documentTitle: a?.documentTitle ?? (activeDoc?.title ? String(activeDoc.title) : undefined),
        studySetId: studySet?.id ? String(studySet.id) : undefined,
        studySetTitle: studySet?.title ? String(studySet.title) : undefined,
        ...(a?.cardId ? { cardId: a.cardId } : {}),
        ...(a?.page ? { page: a.page } : {}),
        ...(a?.locator ? { locator: a.locator } : {}),
        ...(a?.selection ? { selection: a.selection } : {}),
        ...(a?.excerpt?.trim() ? { excerpt: a.excerpt.trim() } : {}),
        ...(includeHost && hostToUse
          ? { hostId: hostToUse.id, hostName: hostToUse.name }
          : {}),
      }
    },
    [effectiveAnchor, workspace, activeDoc?.id, activeDoc?.title, studySet?.id, studySet?.title, selectedHost],
  )

  const dispatchCoRead = useCallback(
    async (
      action: LibraryAgentAction,
      override?: { prompt?: string; target?: LibraryAgentWriteBackTarget; includeHost?: boolean },
    ) => {
      if (!selectedEmployee || submitting) return
      setSubmitting(true)
      setError('')
      try {
        saveLastBotId(selectedEmployee.id)
        const isRepro = action === 'pdf.reproduce' || override?.includeHost === true
        let resolvedHost: CloudHost | null = selectedHost
        if (isRepro && !hostsLoadedRef.current) {
          const loaded = await ensureHostsLoaded()
          if (selectedHostId) {
            resolvedHost = loaded.find((h) => h.id === selectedHostId) ?? null
          } else {
            resolvedHost = loaded.find((h) => h.status?.connected) ?? loaded[0] ?? null
          }
        }
        const target: LibraryAgentWriteBackTarget =
          override?.target ?? (action === 'mindmap.cloze' ? 'cloze-cards' : 'card-comment')
        const source = buildSource(isRepro && Boolean(resolvedHost), resolvedHost)
        const textPrompt = (override?.prompt ?? prompt).trim()
        await onDispatchTask({
          action,
          employeeId: selectedEmployee.id,
          ...(textPrompt ? { prompt: textPrompt } : {}),
          source,
          writeBack: {
            mode: action === 'pdf.reproduce' ? 'manual' : 'auto',
            target,
            ...(effectiveAnchor?.cardId ? { cardId: effectiveAnchor.cardId } : {}),
            color: effectiveAnchor?.color ?? (isRepro ? 'orange' : 'purple'),
            createExcerptCard: source.kind === 'reader-selection',
            pinToMargin: action === 'pdf.explain',
          },
          grantAccess: true,
          postToDirect: true,
        })
        if (!override?.prompt) setPrompt('')
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setSubmitting(false)
      }
    },
    [selectedEmployee, submitting, selectedHost, selectedHostId, ensureHostsLoaded, buildSource, prompt, onDispatchTask, effectiveAnchor],
  )

  // Focus composer or auto-hint when launched with a specific mode
  useEffect(() => {
    if (!initialAction) return
    inputRef.current?.focus()
    onConsumeInitialAction?.()
  }, [initialAction, onConsumeInitialAction])

  const handlePinTask = async (task: LibraryAgentTask) => {
    if (!onPinToMargin || !studySet) return
    const body = stripFencedJsonNoise(
      task.parsedPayload?.comment || task.parsedPayload?.summary || task.replyText || '',
    )
    if (!body) return
    setPinningTaskId(task.id)
    setError('')
    try {
      const anchorMatchesTask = Boolean(
        effectiveAnchor &&
          (!task.source.documentId || !effectiveAnchor.documentId || task.source.documentId === effectiveAnchor.documentId) &&
          (!task.source.page || !effectiveAnchor.page || task.source.page === effectiveAnchor.page),
      )
      const targetCardId =
        task.appliedArtifacts?.sourceCardId ||
        task.writeBack.cardId ||
        task.source.cardId ||
        (anchorMatchesTask ? effectiveAnchor?.cardId : undefined)
      const taskAnchor: CoReadingAnchor | null =
        task.source.selection?.rects?.length || task.source.page
          ? {
              cardId: targetCardId,
              documentId: task.source.documentId,
              page: task.source.page,
              locator: task.source.locator ?? (task.source.page ? { page: task.source.page } : undefined),
              selection: task.source.selection,
              excerpt: task.source.excerpt,
            }
          : anchorMatchesTask
            ? effectiveAnchor
            : null
      const pinnedCardId = await onPinToMargin({
        cardId: targetCardId,
        anchor: taskAnchor,
        text: body,
        employeeTitle: task.employeeTitle,
        actionLabel: presetActionLabel(task.action, isZh),
      })
      if (pinnedCardId) {
        setPinnedTaskIds((prev) => ({ ...prev, [task.id]: pinnedCardId }))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPinningTaskId(null)
    }
  }

  const handlePushToMission = async (task: LibraryAgentTask, displayReply: string) => {
    const body = displayReply.trim()
    if (!body || pushingMissionId === task.id) return
    setPushingMissionId(task.id)
    setError('')
    try {
      const docTitle =
        task.source.documentTitle ||
        (activeDoc?.title ? String(activeDoc.title) : '') ||
        (studySet?.title ? String(studySet.title) : '') ||
        lt('Co-Reading Note', '伴读笔记')
      await pushEntityToMission({
        title: docTitle,
        authorName: task.employeeTitle || 'Bot',
        snippet: body,
        sourceRef: {
          kind: 'reader',
          documentId: task.source.documentId ?? (activeDoc?.id ? String(activeDoc.id) : undefined),
          studySetId: studySet?.id ? String(studySet.id) : undefined,
          page: task.source.page ?? anchor?.page ?? effectiveAnchor?.page,
          title: activeDoc?.title ? String(activeDoc.title) : task.source.documentTitle,
        },
      })
      setPushedMissionIds((prev) => ({ ...prev, [task.id]: true }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPushingMissionId(null)
    }
  }

  return (
    <aside
      ref={paneRef}
      className="coread-pane"
      data-coread-stage="true"
      aria-label={lt('AI Co-Reading Stage', 'AI 伴读双栏舞台')}
    >
      <header className="coread-header">
        <div className="coread-header-title">
          <span className="coread-spark" aria-hidden="true">
            <Sparkles size={13} />
          </span>
          <div>
            <strong>{lt('AI Co-Reading Stage', 'AI 伴读双栏舞台')}</strong>
            <span>
              {lt(
                'Derive formulas, run GPU code repro & pin conclusions to margin',
                '原地推导公式、GPU 云主机复现实验并钉为页边批注',
              )}
            </span>
          </div>
        </div>
        <div className="coread-header-actions">
          {onSwitchToMindMap && (
            <button
              type="button"
              className="coread-mini-btn"
              data-coread-switch-map="true"
              onClick={onSwitchToMindMap}
            >
              <GitBranch size={12} />
              <span>{lt('MindMap', '切换脑图')}</span>
            </button>
          )}
        </div>
      </header>

      {/* Active PDF Formula / Diagram / Passage Coordinate Anchor */}
      {effectiveAnchor ? (
        <div className="coread-anchor-card" data-coread-anchor="true">
          <div className="coread-anchor-head">
            <button
              type="button"
              className="coread-anchor-loc"
              onClick={() =>
                onLocateAnchor({
                  page: effectiveAnchor.page ?? effectiveAnchor.locator?.page,
                  pageOffset: effectiveAnchor.selection?.rects?.[0]?.y,
                  cardId: effectiveAnchor.cardId,
                  quote: effectiveAnchor.excerpt,
                })
              }
              title={lt('Scroll PDF to this exact coordinate', '回到 PDF 原文对应坐标')}
            >
              <MapPin size={11} />
              <span>
                {effectiveAnchor.page
                  ? lt(`Page ${effectiveAnchor.page} · Grounded Region`, `第 ${effectiveAnchor.page} 页 · 锁定坐标`)
                  : lt('Grounded Excerpt', '已锁定原文选区')}
              </span>
              <ArrowUpRight size={11} />
            </button>
            {onClearAnchor && (
              <button
                type="button"
                className="coread-icon-btn"
                aria-label={lt('Clear selection anchor', '清除选区锁定')}
                onClick={onClearAnchor}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div className="coread-anchor-body">
            {anchorImageUrl && (
              <div className="coread-anchor-thumb">
                <img
                  src={anchorImageUrl}
                  alt={lt('Captured formula or diagram', '框选公式或架构图快照')}
                />
              </div>
            )}
            {effectiveAnchor.excerpt?.trim() ? (
              <p className="coread-anchor-excerpt">
                {sliceUtf16Safe(effectiveAnchor.excerpt.trim(), 260)}
                {effectiveAnchor.excerpt.trim().length > 260 ? '…' : ''}
              </p>
            ) : (
              <p className="coread-anchor-excerpt is-muted">
                {lt(
                  'Visual formula / architecture diagram region captured — AI will inspect the exact PNG snapshot.',
                  '已框选公式/架构图视觉区域 — 派发后将自动附带高清截图供研发员工推导与复现。',
                )}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="coread-anchor-empty">
          <Sparkles size={13} />
          <span>
            {lt(
              'Highlight any paragraph or press Alt+Drag (Box Capture) on a formula/diagram in the PDF to ground Co-Reading.',
              '在左侧 PDF 划词或用框选工具（Alt+拖拽）框选任意公式/架构图，即可锁定坐标展开伴读与复现。',
            )}
          </span>
        </div>
      )}

      {/* R&D Employee Picker */}
      <div className="coread-bar">
        <span className="coread-bar-label">{lt('R&D Employee', '伴读员工')}</span>
        {readyEmployees.length === 0 ? (
          <span className="coread-empty-hint">
            {lt('No ready employees yet', '暂无就绪员工')}
          </span>
        ) : (
          <div className="coread-bot-strip" role="listbox" aria-label={lt('Choose Co-Reading Employee', '选择伴读研发员工')}>
            {readyEmployees.map((emp) => {
              const selected = emp.id === selectedEmployee?.id
              const busy = Boolean(busyEmployeeIds?.has(emp.id))
              return (
                <button
                  key={emp.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-coread-bot={emp.id}
                  className={`coread-bot-pill${selected ? ' is-selected' : ''}`}
                  onClick={() => {
                    setSelectedBotId(emp.id)
                    saveLastBotId(emp.id)
                  }}
                >
                  <span className="coread-avatar">
                    <EmployeePortrait employeeId={emp.id} avatar={emp.avatar} color={emp.color} />
                    {busy && <i className="coread-busy-dot" />}
                  </span>
                  <span className="coread-bot-name">{emp.title || emp.id}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Associated GPU Cloud Host + 1-Click Code Reproduction Bar */}
      <div className="coread-host-bar" data-coread-host-bar="true">
        <div className="coread-host-select-wrap">
          <Server size={12} className="coread-host-icon" />
          <select
            className="coread-host-select"
            data-coread-host-select="true"
            aria-label={lt('GPU Cloud Host', '关联 GPU 云主机')}
            value={hostsLoaded ? selectedHostId : ''}
            onFocus={() => void ensureHostsLoaded()}
            onMouseDown={() => void ensureHostsLoaded()}
            onChange={(e) => {
              setSelectedHostId(e.target.value)
              saveLastHostId(e.target.value)
            }}
          >
            {hostsLoading ? (
              <option value="">
                {lt('Loading Cloud Hosts…', '正在加载云主机列表…')}
              </option>
            ) : !hostsLoaded ? (
              <option value="">
                {lt('Select GPU Cloud Host (click to load)…', '选择 GPU 云主机（点击按需加载）…')}
              </option>
            ) : hosts.length === 0 ? (
              <option value="">
                {lt('No Cloud Host configured (generate script)', '未配置云主机（生成可运行复现脚本）')}
              </option>
            ) : (
              <>
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {`${h.status?.connected ? '● ' : '○ '}${h.name} (${h.host})`}
                  </option>
                ))}
                <option value="">
                  {lt('Local script only (no remote host)', '仅生成本地复现脚本')}
                </option>
              </>
            )}
          </select>
        </div>
        <button
          type="button"
          className="coread-repro-btn"
          data-coread-reproduce="true"
          disabled={submitting || !selectedEmployee}
          title={
            selectedHost
              ? lt(
                  `Launch formula/code reproduction on ${selectedHost.name}`,
                  `派研发员工在 GPU 云主机「${selectedHost.name}」拉起代码复现实验`,
                )
              : lt(
                  'Derive formula & generate minimal PyTorch reproduction script',
                  '推导公式并生成极简 PyTorch/Python 复现实验脚本',
                )
          }
          onClick={() => void dispatchCoRead('pdf.reproduce', { includeHost: !hostsLoaded || Boolean(selectedHost) })}
        >
          {submitting ? <Loader2 size={12} className="lbb-spin" /> : <FlaskConical size={12} />}
          <span>{selectedHost ? lt('GPU Repro', 'GPU 复现实验') : lt('Code Repro', '代码复现')}</span>
        </button>
      </div>

      {/* One-Click Co-Reading Presets */}
      <div className="coread-presets" role="group" aria-label={lt('Co-Reading Presets', '伴读快捷动作')}>
        {(
          [
            ['pdf.explain', lt('Derive & Explain', '推导讲解')],
            ['pdf.verify', lt('Verify Claims', '核验假设')],
            ['pdf.translate', lt('Bilingual', '精译对照')],
            ['mindmap.cloze', lt('FSRS Cloze', '转 FSRS 闪卡')],
          ] as const
        ).map(([actId, label]) => (
          <button
            key={actId}
            type="button"
            className="coread-preset-chip"
            data-coread-action={actId}
            disabled={submitting || !selectedEmployee}
            onClick={() => void dispatchCoRead(actId)}
          >
            {actId === 'mindmap.cloze' ? <Layers size={11} /> : <Sparkles size={11} />}
            <span>{label}</span>
          </button>
        ))}
      </div>

      {error && (
        <div className="coread-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} aria-label={lt('Dismiss', '关闭')}>
            <X size={11} />
          </button>
        </div>
      )}

      {/* Live Co-Reading Conversation & Tool Execution Stream */}
      <div ref={threadRef} className="coread-thread" data-coread-thread="true">
        {relevantTasks.length === 0 ? (
          <div className="coread-thread-empty">
            <Cpu size={24} />
            <strong>{lt('Co-Reading Stage Ready', '伴读舞台已就绪')}</strong>
            <p>
              {lt(
                'Select a formula, figure, or paragraph on the left PDF, then click Derive, GPU Repro, or ask a question below. Pin any conclusion straight onto the PDF margin.',
                '在左侧 PDF 划词或框选公式/架构图，点击「推导讲解」「GPU 复现实验」或直接追问。满意的结论可一键钉在原文坐标页边。',
              )}
            </p>
          </div>
        ) : (
          relevantTasks.map((task) => {
            const isActive = task.status === 'running' || task.status === 'queued'
            const isAwaiting = task.status === 'awaiting_apply'
            const isDone = task.status === 'completed'
            const isFailed = task.status === 'failed'
            const liveForTask = liveActivity?.taskId === task.id ? liveActivity : null
            const displayReply = stripFencedJsonNoise(
              task.replyText || liveForTask?.streamingText || '',
            )
            const isPinned = Boolean(
              pinnedTaskIds[task.id] ||
                (task.writeBack.pinToMargin &&
                  task.status === 'completed' &&
                  (task.appliedArtifacts?.sourceCardId || task.writeBack.cardId)),
            )
            const isPushedToMission = Boolean(pushedMissionIds[task.id])
            const canPinToMargin = Boolean(studySet && onPinToMargin)
            return (
              <article
                key={task.id}
                className={`coread-turn is-${task.status}`}
                data-coread-task={task.id}
                data-coread-status={task.status}
              >
                <div className="coread-turn-head">
                  <div className="coread-turn-who">
                    <span className="coread-avatar is-sm">
                      {task.employeeId ? (
                        <EmployeePortrait
                          employeeId={task.employeeId}
                          avatar={task.employeeAvatar as BotEmployee['avatar']}
                          color={task.employeeColor}
                        />
                      ) : (
                        <Bot size={12} />
                      )}
                    </span>
                    <strong>{task.employeeTitle || 'Bot'}</strong>
                    <span className="coread-turn-badge">
                      {presetActionLabel(task.action, isZh)}
                    </span>
                    {task.source.hostName && (
                      <span className="coread-turn-host">
                        <Terminal size={10} />
                        {task.source.hostName}
                      </span>
                    )}
                  </div>
                  <span className={`coread-turn-state is-${task.status}`}>
                    {isActive && <Loader2 size={11} className="lbb-spin" />}
                    {isDone && <CheckCircle2 size={11} />}
                    {isFailed && <XCircle size={11} />}
                    <span>
                      {task.status === 'queued'
                        ? lt('Queued', '排队中')
                        : task.status === 'running'
                          ? lt('Working', '推导/执行中')
                          : task.status === 'awaiting_apply'
                            ? lt('Ready to Pin', '待钉为批注')
                            : task.status === 'completed'
                              ? lt('Done', '已完成')
                              : task.status === 'failed'
                                ? lt('Failed', '失败')
                                : lt('Cancelled', '已取消')}
                    </span>
                  </span>
                </div>

                {task.source.page && (
                  <button
                    type="button"
                    className="coread-turn-cite"
                    onClick={() =>
                      onLocateAnchor({
                        page: task.source.page,
                        pageOffset: task.source.selection?.rects?.[0]?.y,
                        cardId: task.appliedArtifacts?.sourceCardId || task.source.cardId,
                        quote: task.source.excerpt,
                      })
                    }
                  >
                    <MapPin size={10} />
                    <span>
                      P.{task.source.page}
                      {task.source.excerpt
                        ? ` · ${sliceUtf16Safe(task.source.excerpt, 64)}${task.source.excerpt.length > 64 ? '…' : ''}`
                        : ` · ${lt('Captured region', '框选区域')}`}
                    </span>
                  </button>
                )}

                {task.prompt && <div className="coread-turn-prompt">{task.prompt}</div>}

                {/* Live tool-call pills (e.g. GPU host.exec / python3 repro) */}
                {liveForTask && liveForTask.tools.length > 0 && (
                  <div className="coread-tool-pills" data-coread-live-tools="true">
                    {liveForTask.tools.map((tool) => (
                      <span key={tool.id} className={`coread-tool-pill is-${tool.status}`}>
                        <Wrench size={10} />
                        <strong>{tool.name}</strong>
                        {tool.summary && <em>{sliceUtf16Safe(tool.summary, 52)}</em>}
                      </span>
                    ))}
                  </div>
                )}

                {displayReply && (
                  <div className="coread-turn-body" data-coread-reply={task.id}>
                    {displayReply}
                  </div>
                )}

                {task.appliedArtifacts?.summary && (
                  <div className="coread-turn-artifact">
                    <Check size={11} />
                    <span>{task.appliedArtifacts.summary}</span>
                  </div>
                )}

                {task.error && <div className="coread-turn-error">{task.error}</div>}

                <div className="coread-turn-actions">
                  {displayReply && !isActive && canPinToMargin && (
                    <button
                      type="button"
                      className={`coread-pin-btn${isPinned ? ' is-pinned' : ''}`}
                      data-coread-pin-margin={task.id}
                      disabled={pinningTaskId === task.id}
                      onClick={() => void handlePinTask(task)}
                    >
                      {pinningTaskId === task.id ? (
                        <Loader2 size={11} className="lbb-spin" />
                      ) : isPinned ? (
                        <Check size={11} />
                      ) : (
                        <Pin size={11} />
                      )}
                      <span>
                        {isPinned
                          ? lt(
                              task.source.page ? `Pinned to P.${task.source.page} Margin` : 'Pinned to Margin',
                              task.source.page ? `已钉在 P.${task.source.page} 页边` : '已钉为页边批注',
                            )
                          : lt('Pin to Page Margin', '钉为页边批注')}
                      </span>
                    </button>
                  )}
                  {displayReply && !isActive && (
                    <button
                      type="button"
                      className={`coread-mission-btn${isPushedToMission ? ' is-pushed' : ''}`}
                      data-coread-push-mission={task.id}
                      disabled={pushingMissionId === task.id}
                      title={lt('Push this Co-Reading insight to Records Today', '将此伴读结论一键推入 Records 今日情报手记')}
                      onClick={() => void handlePushToMission(task, displayReply)}
                    >
                      {pushingMissionId === task.id ? (
                        <Loader2 size={11} className="lbb-spin" />
                      ) : isPushedToMission ? (
                        <Check size={11} />
                      ) : (
                        <NotebookText size={11} />
                      )}
                      <span>
                        {isPushedToMission
                          ? lt('Pushed to Records', '已推入 Records')
                          : lt('Push to Records', '推入 Records')}
                      </span>
                    </button>
                  )}
                  {isAwaiting && (
                    <button
                      type="button"
                      className="coread-mini-btn is-accent"
                      data-coread-apply={task.id}
                      onClick={() => void onApplyTask(task.id)}
                    >
                      <Check size={11} />
                      <span>{lt('Write to Map', '写入脑图')}</span>
                    </button>
                  )}
                  {isActive && (
                    <button
                      type="button"
                      className="coread-mini-btn is-danger"
                      onClick={() => void onCancelTask(task.id)}
                    >
                      <Square size={10} />
                      <span>{lt('Stop', '停止')}</span>
                    </button>
                  )}
                  {onOpenBotChat && task.employeeId && (
                    <button
                      type="button"
                      className="coread-mini-btn"
                      onClick={() => onOpenBotChat({ employeeId: task.employeeId })}
                    >
                      <MessageSquare size={11} />
                      <span>{lt('Full Chat', '全屏会话')}</span>
                    </button>
                  )}
                </div>
              </article>
            )
          })
        )}
      </div>

      {/* Multi-turn Co-Reading Composer */}
      <div className="coread-composer">
        <textarea
          ref={inputRef}
          rows={2}
          data-coread-input="true"
          value={prompt}
          disabled={submitting || !selectedEmployee}
          placeholder={
            isZh
              ? `向 ${selectedEmployee?.title ?? '研发员工'} 追问公式推导、实验细节或复现要求（Enter 发送）…`
              : `Ask ${selectedEmployee?.title ?? 'R&D Employee'} about derivations, ablations, or GPU repro (Enter to send)…`
          }
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (prompt.trim()) void dispatchCoRead('pdf.ask')
            }
          }}
        />
        <button
          type="button"
          className="coread-send-btn"
          data-coread-send="true"
          disabled={submitting || !selectedEmployee || !prompt.trim()}
          aria-label={lt('Send Co-Reading question', '发送伴读问题')}
          onClick={() => void dispatchCoRead('pdf.ask')}
        >
          {submitting ? <Loader2 size={14} className="lbb-spin" /> : <Send size={14} />}
        </button>
      </div>
    </aside>
  )
}
