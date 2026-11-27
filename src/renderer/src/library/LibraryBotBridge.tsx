import '../styles/library-bot-bridge.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  Crown,
  GitBranch,
  Layers,
  Loader2,
  MessageSquare,
  NotebookText,
  Send,
  Sparkles,
  Square,
  Users,
  X,
  XCircle,
} from 'lucide-react'
import type {
  HubAgentDispatchRequest,
  HubAgentDispatchResult,
  HubAgentPresetId,
  HubContextSource,
  HubWriteBackTarget,
} from '../../../shared/hub-agent'
import {
  LIBRARY_AGENT_PRESETS,
  type LibraryAgentAction,
  type LibraryAgentSource,
  type LibraryAgentSourceKind,
  type LibraryAgentTask,
  type LibraryAgentWriteBackMode,
  type LibraryAgentWriteBackTarget,
} from '../../../shared/library-agent'
import { employeeReady, type Store } from '../../../shared/types'
import { api } from '../api'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { EmployeePortrait } from '../components/EmployeePortrait'
import { interfaceLanguage } from '../i18n'
import {
  clearHubActivities,
  reportHubActivities,
  type HubLiveActivity,
} from '../navigation/hubActivityStore'
import { lt, useI18n } from './libraryText'
import {
  isLibrarySurfaceActive,
  libraryPortalRoot,
  observeLibrarySurfaceDeactivation,
  sliceUtf16Safe,
} from './studyHelpers'

export type BotEmployee = Store['sessions'][number]
export type BotGroup = { id: string; name: string; memberIds?: string[] }

export type LibraryBotDispatchInput = {
  action: LibraryAgentAction
  employeeId?: string
  chatId?: string
  prompt?: string
  source: LibraryAgentSource
  writeBack?: {
    mode?: LibraryAgentWriteBackMode
    target?: LibraryAgentWriteBackTarget
    parentCardId?: string
    cardId?: string
    color?: string
    createExcerptCard?: boolean
    autoArrange?: boolean
    pinToMargin?: boolean
  }
  grantAccess?: boolean
  postToDirect?: boolean
}

export type LibraryBotComposerRequest = {
  title: string
  subtitle?: string
  source: LibraryAgentSource
  defaultAction: LibraryAgentAction
  allowedActions?: LibraryAgentAction[]
  defaultEmployeeId?: string
  defaultTarget?: LibraryAgentWriteBackTarget
  defaultParentCardId?: string
  defaultCardId?: string
  defaultPrompt?: string
  anchorRect?: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null
}

const LAST_BOT_KEY = 'aexus.library.lastBotId'

export function loadLastBotId(): string {
  try {
    return localStorage.getItem(LAST_BOT_KEY) || ''
  } catch {
    return ''
  }
}

export function saveLastBotId(id: string): void {
  if (!id) return
  try {
    localStorage.setItem(LAST_BOT_KEY, id)
  } catch {
    /* ignore storage errors */
  }
}

export function sortReadyEmployees(sessions: Store['sessions'] | undefined): BotEmployee[] {
  if (!Array.isArray(sessions)) return []
  return sessions
    .filter((s) => !s.deleting && employeeReady(s))
    .sort((a, b) => {
      const aSec = a.managementRole === 'secretary' ? 0 : 1
      const bSec = b.managementRole === 'secretary' ? 0 : 1
      if (aSec !== bSec) return aSec - bSec
      return (a.title || a.id).localeCompare(b.title || b.id)
    })
}

export function pickDefaultBotId(employees: BotEmployee[], preferredId?: string): string {
  if (preferredId && employees.some((e) => e.id === preferredId)) return preferredId
  const saved = loadLastBotId()
  if (saved && employees.some((e) => e.id === saved)) return saved
  const sec = employees.find((e) => e.managementRole === 'secretary')
  return sec?.id ?? employees[0]?.id ?? ''
}

export function mapLibraryActionToHubPreset(action: LibraryAgentAction): HubAgentPresetId {
  if (action === 'pdf.translate') return 'translate-study'
  if (action === 'pdf.verify') return 'verify-sources'
  if (action === 'file.summarize' || action === 'pdf.book-outline' || action === 'pdf.chapter-guide' || action === 'mindmap.synthesize') {
    return 'summarize-facts'
  }
  return 'custom'
}

export function mapLibraryWriteBackToHubTarget(target?: LibraryAgentWriteBackTarget): HubWriteBackTarget {
  if (target === 'chat-only') return 'direct-chat'
  if (target === 'card-comment') return 'inline-card'
  return 'study-mindmap'
}

export function toHubContextSource(source: LibraryAgentSource): HubContextSource {
  if (source.kind === 'reader-selection') {
    return {
      kind: 'text-selection',
      text: source.excerpt || '',
      title: source.documentTitle,
      documentId: source.documentId,
      page: source.page,
    }
  }
  if (source.kind === 'mindmap-node' || source.kind === 'mindmap-selection') {
    return {
      kind: 'study-card',
      cardId: source.cardId || source.cardIds?.[0] || '',
      studySetId: source.studySetId,
      documentId: source.documentId,
      title: source.documentTitle || source.studySetTitle,
      excerpt: source.excerpt,
      page: source.page,
    }
  }
  return {
    kind: 'pdf-page',
    documentId: source.documentId || source.assetPath || source.hostId || 'library',
    page: source.page ?? 1,
    studySetId: source.studySetId,
    title: source.documentTitle || source.fileName || source.hostName,
    excerpt: source.excerpt,
  }
}

export function toHubAgentDispatchRequest(input: LibraryBotDispatchInput): HubAgentDispatchRequest {
  return {
    source: toHubContextSource(input.source),
    writeBack: mapLibraryWriteBackToHubTarget(input.writeBack?.target),
    ...(input.employeeId ? { employeeId: input.employeeId } : {}),
    preset: mapLibraryActionToHubPreset(input.action),
    ...(input.prompt ? { prompt: input.prompt } : {}),
    title: input.source.documentTitle || input.source.studySetTitle || input.source.fileName,
  }
}

export type { HubAgentDispatchRequest, HubAgentDispatchResult, HubAgentPresetId, HubContextSource, HubWriteBackTarget }

function BotChipStrip(props: {
  employees: BotEmployee[]
  selectedId?: string
  busyEmployeeIds?: Set<string>
  maxItems?: number
  className: string
  itemClassName: string
  dataAttr: 'data-inline-bot' | 'data-sel-bot-avatar'
  onSelect: (emp: BotEmployee, rect: DOMRect) => void
  titleFor?: (emp: BotEmployee) => string
}) {
  const list = props.maxItems ? props.employees.slice(0, props.maxItems) : props.employees
  return (
    <div className={props.className}>
      {list.map((emp) => {
        const active = props.selectedId ? emp.id === props.selectedId : false
        const busy = Boolean(props.busyEmployeeIds?.has(emp.id))
        return (
          <button
            key={emp.id}
            type="button"
            {...(props.dataAttr === 'data-inline-bot'
              ? { 'data-inline-bot': emp.id }
              : { 'data-sel-bot-avatar': emp.id })}
            className={`${props.itemClassName}${active ? ' is-active' : ''}`}
            title={props.titleFor ? props.titleFor(emp) : emp.title}
            onClick={(e) => props.onSelect(emp, e.currentTarget.getBoundingClientRect())}
          >
            <span className="lbb-bot-avatar is-sm">
              <EmployeePortrait employeeId={emp.id} avatar={emp.avatar} color={emp.color} />
              {busy && <i className="lbb-busy-dot" />}
            </span>
            <span className={props.dataAttr === 'data-sel-bot-avatar' ? 'lbb-sel-avatar-name' : undefined}>
              {emp.title}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function PresetChipStrip(props: {
  presets: ReadonlyArray<readonly [LibraryAgentAction, string]>
  disabled?: boolean
  onSelect: (action: LibraryAgentAction) => void
}) {
  return (
    <div className="lbb-inline-presets">
      {props.presets.map(([actId, label]) => (
        <button
          key={actId}
          type="button"
          data-inline-action={actId}
          className="lbb-inline-preset-btn"
          disabled={props.disabled}
          onClick={() => props.onSelect(actId)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

export function presetActionLabel(action: LibraryAgentAction, isZh: boolean): string {
  const found = LIBRARY_AGENT_PRESETS.find((p) => p.id === action)
  if (found) return isZh ? found.labelZh : found.labelEn
  return action
}

function writeBackOptionsForContext(
  sourceKind: LibraryAgentSourceKind,
  action: LibraryAgentAction,
  isZh: boolean,
): Array<{ target: LibraryAgentWriteBackTarget; label: string }> {
  if (sourceKind === 'library-file' || sourceKind === 'cloud-host') {
    return [{ target: 'chat-only', label: isZh ? 'Bots 对话回复' : 'Bots Chat Reply' }]
  }
  if (action === 'pdf.book-outline' || action === 'pdf.chapter-guide') {
    return [
      { target: 'outline-skeleton', label: isZh ? '生成脑图骨架' : 'Build MindMap Skeleton' },
      { target: 'mindmap-children', label: isZh ? '挂为子节点' : 'Attach as Children' },
      { target: 'chat-only', label: isZh ? '仅私聊回复' : 'Chat Only' },
    ]
  }
  if (action === 'mindmap.cluster') {
    return [
      { target: 'mindmap-cluster', label: isZh ? '聚类父节点+外框' : 'Cluster Parent & Frame' },
      { target: 'chat-only', label: isZh ? '仅私聊回复' : 'Chat Only' },
    ]
  }
  if (action === 'mindmap.cloze') {
    return [
      { target: 'cloze-cards', label: isZh ? '生成 FSRS 挖空卡' : 'Create FSRS Cloze Cards' },
      { target: 'card-comment', label: isZh ? '写入批注' : 'Add Comment' },
      { target: 'chat-only', label: isZh ? '仅私聊回复' : 'Chat Only' },
    ]
  }
  if (sourceKind === 'reader-selection') {
    return [
      { target: 'card-comment', label: isZh ? '挂为批注' : 'Card Comment' },
      { target: 'excerpt-child', label: isZh ? '挂为脑图子节点' : 'MindMap Child' },
      { target: 'cloze-cards', label: isZh ? '制成挖空闪卡' : 'Cloze Flashcard' },
      { target: 'chat-only', label: isZh ? '仅私聊' : 'Chat Only' },
    ]
  }
  return [
    { target: 'mindmap-children', label: isZh ? '扩展脑图子节点' : 'Add Child Nodes' },
    { target: 'card-comment', label: isZh ? '写入卡片批注' : 'Card Comment' },
    { target: 'cloze-cards', label: isZh ? '生成挖空闪卡' : 'Cloze Flashcards' },
    { target: 'chat-only', label: isZh ? '仅私聊' : 'Chat Only' },
  ]
}

function defaultTargetForAction(action: LibraryAgentAction): LibraryAgentWriteBackTarget {
  const found = LIBRARY_AGENT_PRESETS.find((p) => p.id === action)
  return found?.defaultTarget ?? 'card-comment'
}

export function useLibraryAgentTasks(options: {
  studySetId?: string
  documentId?: string
  active?: boolean
  onTaskCompleted?: (task: LibraryAgentTask) => void
}) {
  const { studySetId, documentId, active = true, onTaskCompleted } = options
  const [tasks, setTasks] = useState<LibraryAgentTask[]>([])
  const [groups, setGroups] = useState<BotGroup[]>([])
  const [busyEmployeeIds, setBusyEmployeeIds] = useState<Set<string>>(() => new Set())
  const [loading, setLoading] = useState(false)

  const seenCompletedRef = useRef<Set<string>>(new Set())
  const initializedRef = useRef(false)
  const onTaskCompletedRef = useRef(onTaskCompleted)
  onTaskCompletedRef.current = onTaskCompleted

  const refresh = useCallback(async () => {
    try {
      setLoading(true)
      const [taskList, presetInfo] = await Promise.all([
        api.call<LibraryAgentTask[]>('library.agent-tasks', {
          ...(studySetId ? { studySetId } : {}),
          ...(documentId && !studySetId ? { documentId } : {}),
          limit: 60,
        }),
        api
          .call<{
            employees?: Array<{ id: string; busy?: boolean }>
            groups?: BotGroup[]
          }>('library.agent-presets', {
            ...(studySetId ? { studySetId } : {}),
          })
          .catch(() => null),
      ])

      const normalized = Array.isArray(taskList) ? taskList : []
      if (!initializedRef.current) {
        initializedRef.current = true
        for (const t of normalized) {
          if (t.status === 'completed') seenCompletedRef.current.add(`${t.id}:${t.appliedAt ?? t.revision}`)
        }
      } else {
        for (const t of normalized) {
          const key = `${t.id}:${t.appliedAt ?? t.revision}`
          if (t.status === 'completed' && !seenCompletedRef.current.has(key)) {
            seenCompletedRef.current.add(key)
            onTaskCompletedRef.current?.(t)
          }
        }
      }
      setTasks(normalized)
      if (presetInfo) {
        if (Array.isArray(presetInfo.groups)) setGroups(presetInfo.groups)
        if (Array.isArray(presetInfo.employees)) {
          setBusyEmployeeIds(new Set(presetInfo.employees.filter((e) => e.busy).map((e) => e.id)))
        }
      }
    } catch {
      /* ignore transient background refresh errors */
    } finally {
      setLoading(false)
    }
  }, [studySetId, documentId])

  useEffect(() => {
    if (!active) return
    void refresh()
  }, [active, refresh])

  useEffect(() => {
    if (!active) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        void refresh()
      }, 90)
    }
    const off = api.onEvent((event) => {
      if (
        event.channel === 'library:agent-changed' ||
        event.channel === 'session:turn-start' ||
        event.channel === 'session:turn-end' ||
        event.channel === 'store:changed'
      ) {
        schedule()
      }
    })
    return () => {
      if (timer) clearTimeout(timer)
      off()
    }
  }, [active, refresh])

  const dispatchTask = useCallback(
    async (input: LibraryBotDispatchInput): Promise<LibraryAgentTask> => {
      if (input.employeeId) saveLastBotId(input.employeeId)
      const created = await api.call<LibraryAgentTask>('library.agent-dispatch', {
        action: input.action,
        ...(input.employeeId ? { employeeId: input.employeeId } : {}),
        ...(input.chatId ? { chatId: input.chatId } : {}),
        ...(input.prompt?.trim() ? { prompt: input.prompt.trim() } : {}),
        source: input.source,
        ...(input.writeBack ? { writeBack: input.writeBack } : {}),
        grantAccess: input.grantAccess !== false,
        postToDirect: input.postToDirect !== false,
      })
      setTasks((prev) => [created, ...prev.filter((t) => t.id !== created.id)])
      const isZh = interfaceLanguage() === 'zh-CN'
      const botLabel = created.employeeTitle || created.chatName || 'Bot'
      emitAmbientFeedback({
        icon: 'sparkle',
        tone: 'accent',
        label: isZh
          ? `已派发给 ${botLabel}`
          : `Dispatched to ${botLabel}`,
        detail: presetActionLabel(created.action, isZh),
      })
      return created
    },
    [],
  )

  const applyTask = useCallback(async (taskId: string): Promise<LibraryAgentTask | undefined> => {
    const res = await api.call<{ task?: LibraryAgentTask }>('library.agent-apply', { taskId })
    if (res?.task) {
      setTasks((prev) => prev.map((t) => (t.id === res.task!.id ? res.task! : t)))
      const isZh = interfaceLanguage() === 'zh-CN'
      emitAmbientFeedback({
        icon: 'check',
        tone: 'success',
        label: isZh ? 'AI 结果已写入脑图' : 'AI result written to MindMap',
        detail: res.task.appliedArtifacts?.summary || undefined,
      })
      return res.task
    }
    void refresh()
    return undefined
  }, [refresh])

  const cancelTask = useCallback(async (taskId: string) => {
    const updated = await api.call<LibraryAgentTask>('library.agent-cancel', { id: taskId })
    setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
  }, [])

  const dismissTask = useCallback(async (taskId: string) => {
    await api.call('library.agent-dismiss', { id: taskId })
    setTasks((prev) => prev.filter((t) => t.id !== taskId))
  }, [])

  const activeCount = useMemo(
    () => tasks.filter((t) => t.status === 'queued' || t.status === 'running').length,
    [tasks],
  )
  const awaitingCount = useMemo(
    () => tasks.filter((t) => t.status === 'awaiting_apply').length,
    [tasks],
  )

  useEffect(() => {
    const isZh = interfaceLanguage() === 'zh-CN'
    const liveTasks = tasks.filter(
      (t) => t.status === 'queued' || t.status === 'running' || t.status === 'awaiting_apply',
    )
    if (liveTasks.length === 0) {
      clearHubActivities('library')
      return
    }
    const items: HubLiveActivity[] = liveTasks.map((task) => {
      const botName = task.employeeTitle || task.chatName || 'Bot'
      const actionLabel = presetActionLabel(task.action, isZh)
      const sourceLabel =
        task.source.documentTitle ||
        task.source.studySetTitle ||
        task.source.fileName ||
        task.source.hostName ||
        undefined
      const hasReaderTarget = Boolean(
        task.source.documentId ||
          task.source.studySetId ||
          task.source.cardId ||
          task.source.assetPath,
      )
      return {
        id: task.id,
        domain: 'library',
        title: `${botName} · ${actionLabel}`,
        ...(sourceLabel ? { subtitle: sourceLabel } : {}),
        status: task.status === 'awaiting_apply' ? 'attention' : 'running',
        updatedAt: task.updatedAt || task.createdAt || Date.now(),
        target: hasReaderTarget
          ? {
              kind: 'reader',
              ...(task.source.documentId ? { documentId: task.source.documentId } : {}),
              ...(task.source.studySetId ? { studySetId: task.source.studySetId } : {}),
              ...(task.source.cardId ? { cardId: task.source.cardId } : {}),
              ...(task.source.assetPath ? { assetPath: task.source.assetPath } : {}),
              ...(task.source.page ? { page: task.source.page } : {}),
              ...(sourceLabel ? { title: sourceLabel } : {}),
            }
          : { kind: 'library', section: 'files' },
      }
    })
    reportHubActivities('library', items)
  }, [tasks])

  useEffect(() => () => clearHubActivities('library'), [])

  return {
    tasks,
    groups,
    busyEmployeeIds,
    loading,
    activeCount,
    awaitingCount,
    refresh,
    dispatchTask,
    applyTask,
    cancelTask,
    dismissTask,
  }
}

export function LibraryBotComposerPopover(props: {
  request: LibraryBotComposerRequest
  employees: BotEmployee[]
  groups?: BotGroup[]
  busyEmployeeIds?: Set<string>
  portalContainer?: Element | null
  onDispatch: (input: LibraryBotDispatchInput) => Promise<unknown>
  onOpenBotChat?: (target: { employeeId?: string; chatId?: string }) => void
  onClose: () => void
}) {
  const {
    request,
    employees,
    groups = [],
    busyEmployeeIds,
    portalContainer,
    onDispatch,
    onOpenBotChat,
    onClose,
  } = props
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const readyEmployees = useMemo(() => sortReadyEmployees(employees), [employees])

  const availablePresets = useMemo(() => {
    if (request.allowedActions?.length) {
      return request.allowedActions
        .map((a) => LIBRARY_AGENT_PRESETS.find((p) => p.id === a))
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
    }
    return LIBRARY_AGENT_PRESETS.filter((p) => p.contexts.includes(request.source.kind))
  }, [request.allowedActions, request.source.kind])

  const [targetKind, setTargetKind] = useState<'employee' | 'group'>('employee')
  const [selectedBotId, setSelectedBotId] = useState<string>(() =>
    pickDefaultBotId(readyEmployees, request.defaultEmployeeId),
  )
  const [selectedGroupId, setSelectedGroupId] = useState<string>(() => groups[0]?.id ?? '')
  const [action, setAction] = useState<LibraryAgentAction>(request.defaultAction)
  const [writeBackTarget, setWriteBackTarget] = useState<LibraryAgentWriteBackTarget>(
    request.defaultTarget ?? defaultTargetForAction(request.defaultAction),
  )
  const [writeBackMode, setWriteBackMode] = useState<LibraryAgentWriteBackMode>('auto')
  const [prompt, setPrompt] = useState(request.defaultPrompt ?? '')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const popRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number; centered: boolean }>({
    left: 0,
    top: 0,
    centered: !request.anchorRect,
  })

  useEffect(() => {
    if (!selectedBotId && readyEmployees.length > 0) {
      setSelectedBotId(pickDefaultBotId(readyEmployees, request.defaultEmployeeId))
    }
  }, [readyEmployees, request.defaultEmployeeId, selectedBotId])

  useEffect(() => {
    if (!selectedGroupId && groups.length > 0) setSelectedGroupId(groups[0].id)
  }, [groups, selectedGroupId])

  useLayoutEffect(() => {
    const anchor = request.anchorRect
    if (!anchor) {
      setPos({ left: 0, top: 0, centered: true })
      return
    }
    const vw = window.innerWidth
    const vh = window.innerHeight
    const el = popRef.current
    const width = el?.offsetWidth || 420
    const height = el?.offsetHeight || 360
    const pad = 14
    let left = anchor.left + anchor.width / 2 - width / 2
    left = Math.max(pad, Math.min(vw - width - pad, left))
    let top = anchor.bottom + 8
    if (top + height > vh - pad) {
      top = Math.max(pad, anchor.top - height - 8)
    }
    setPos({ left: Math.round(left), top: Math.round(top), centered: false })
  }, [request.anchorRect])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(popRef.current)) return
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    const stopObserve = observeLibrarySurfaceDeactivation(
      () => popRef.current ?? portalContainer,
      onClose,
    )
    window.addEventListener('keydown', onKey, true)
    return () => {
      stopObserve()
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose, portalContainer])

  const selectedEmployee = readyEmployees.find((e) => e.id === selectedBotId) ?? readyEmployees[0]
  const selectedGroup = groups.find((g) => g.id === selectedGroupId) ?? groups[0]
  const wbOptions = useMemo(
    () => writeBackOptionsForContext(request.source.kind, action, isZh),
    [request.source.kind, action, isZh],
  )
  const canSubmit =
    !submitting && (targetKind === 'employee' ? Boolean(selectedEmployee) : Boolean(selectedGroup))

  const handleActionChange = (nextAction: LibraryAgentAction) => {
    setAction(nextAction)
    const nextDefault = defaultTargetForAction(nextAction)
    const nextOpts = writeBackOptionsForContext(request.source.kind, nextAction, isZh)
    if (nextOpts.some((o) => o.target === nextDefault)) {
      setWriteBackTarget(nextDefault)
    } else if (nextOpts[0]) {
      setWriteBackTarget(nextOpts[0].target)
    }
  }

  const handleSubmit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    setError('')
    try {
      await onDispatch({
        action,
        ...(targetKind === 'employee'
          ? { employeeId: selectedEmployee!.id }
          : { chatId: selectedGroup!.id }),
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        source: request.source,
        writeBack: {
          mode: writeBackTarget === 'chat-only' ? 'none' : writeBackMode,
          target: writeBackTarget,
          ...(request.defaultParentCardId ? { parentCardId: request.defaultParentCardId } : {}),
          ...(request.defaultCardId ? { cardId: request.defaultCardId } : {}),
          createExcerptCard: request.source.kind === 'reader-selection' && writeBackTarget !== 'chat-only',
          autoArrange: writeBackTarget === 'outline-skeleton',
        },
        grantAccess: true,
        postToDirect: true,
      })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSubmitting(false)
    }
  }

  const content = (
    <div
      className={`lbb-composer-backdrop${pos.centered ? ' is-centered' : ''}`}
      data-library-bot-composer-backdrop="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={popRef}
        className="lbb-composer"
        data-library-bot-composer="true"
        role="dialog"
        aria-label={lt('Dispatch to AI Team', '派发给 AI 团队')}
        style={pos.centered ? undefined : { position: 'fixed', left: pos.left, top: pos.top }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="lbb-composer-head">
          <div className="lbb-composer-title">
            <span className="lbb-spark-badge" aria-hidden="true">
              <Sparkles size={13} />
            </span>
            <div className="lbb-composer-title-text">
              <strong>{request.title}</strong>
              {request.subtitle && <span>{request.subtitle}</span>}
            </div>
          </div>
          <button
            type="button"
            className="lbb-icon-btn"
            aria-label={lt('Close', '关闭')}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </header>

        {/* Employee / Group Selector */}
        <div className="lbb-section">
          <div className="lbb-section-head">
            <span className="lbb-section-label">
              {lt('Assign to Bot', '选择执行员工')}
            </span>
            {groups.length > 0 && (
              <div className="lbb-seg" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={targetKind === 'employee'}
                  className={targetKind === 'employee' ? 'is-active' : ''}
                  onClick={() => setTargetKind('employee')}
                >
                  <Bot size={11} />
                  <span>{lt('Bots', '员工')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={targetKind === 'group'}
                  className={targetKind === 'group' ? 'is-active' : ''}
                  onClick={() => setTargetKind('group')}
                >
                  <Users size={11} />
                  <span>{lt('Groups', '群聊')}</span>
                </button>
              </div>
            )}
          </div>

          {targetKind === 'employee' ? (
            readyEmployees.length === 0 ? (
              <div className="lbb-empty-bots">
                {lt('No ready Bots yet. Hire an employee in Bots view first.', '暂无就绪员工，请先在 Bots 视图创建员工。')}
              </div>
            ) : (
              <div className="lbb-bot-strip" role="listbox" aria-label={lt('AI Employees', 'AI 员工')}>
                {readyEmployees.map((emp) => {
                  const selected = emp.id === selectedEmployee?.id
                  const isBusy = Boolean(busyEmployeeIds?.has(emp.id))
                  return (
                    <button
                      key={emp.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-bot-pick={emp.id}
                      className={`lbb-bot-chip${selected ? ' is-selected' : ''}`}
                      onClick={() => {
                        setSelectedBotId(emp.id)
                        saveLastBotId(emp.id)
                      }}
                    >
                      <span className="lbb-bot-avatar">
                        <EmployeePortrait employeeId={emp.id} avatar={emp.avatar} color={emp.color} />
                        {isBusy && <i className="lbb-busy-dot" title={lt('Working', '执行中')} />}
                      </span>
                      <span className="lbb-bot-name">{emp.title || emp.id}</span>
                      {emp.managementRole === 'secretary' && (
                        <Crown size={10} className="lbb-sec-crown" aria-label="Secretary" />
                      )}
                    </button>
                  )
                })}
              </div>
            )
          ) : (
            <div className="lbb-bot-strip" role="listbox" aria-label={lt('Group Chats', '群聊')}>
              {groups.map((grp) => {
                const selected = grp.id === selectedGroup?.id
                return (
                  <button
                    key={grp.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-group-pick={grp.id}
                    className={`lbb-bot-chip${selected ? ' is-selected' : ''}`}
                    onClick={() => setSelectedGroupId(grp.id)}
                  >
                    <Users size={13} />
                    <span className="lbb-bot-name">{grp.name}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Action Presets */}
        {availablePresets.length > 0 && (
          <div className="lbb-section">
            <span className="lbb-section-label">{lt('Action', '协作动作')}</span>
            <div className="lbb-action-chips">
              {availablePresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-agent-action={preset.id}
                  className={`lbb-action-chip${action === preset.id ? ' is-active' : ''}`}
                  title={isZh ? preset.descriptionZh : preset.descriptionEn}
                  onClick={() => handleActionChange(preset.id)}
                >
                  <span>{isZh ? preset.labelZh : preset.labelEn}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Write-back Target & Auto/Manual Mode */}
        {wbOptions.length > 0 && request.source.kind !== 'library-file' && request.source.kind !== 'cloud-host' && (
          <div className="lbb-section lbb-wb-row">
            <div className="lbb-wb-targets">
              {wbOptions.map((opt) => (
                <button
                  key={opt.target}
                  type="button"
                  data-wb-target={opt.target}
                  className={`lbb-wb-pill${writeBackTarget === opt.target ? ' is-active' : ''}`}
                  onClick={() => setWriteBackTarget(opt.target)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {writeBackTarget !== 'chat-only' && (
              <button
                type="button"
                className={`lbb-mode-toggle${writeBackMode === 'auto' ? ' is-auto' : ''}`}
                data-wb-mode-toggle="true"
                title={
                  writeBackMode === 'auto'
                    ? lt('Auto-apply reply to MindMap when Bot finishes', '员工回复后自动回写脑图')
                    : lt('Review reply first before applying to MindMap', '先在活动面板预览再手动确认写入')
                }
                onClick={() => setWriteBackMode((m) => (m === 'auto' ? 'manual' : 'auto'))}
              >
                {writeBackMode === 'auto' ? (
                  <>
                    <Check size={11} />
                    <span>{lt('Auto write-back', '自动回写')}</span>
                  </>
                ) : (
                  <span>{lt('Review first', '手动确认')}</span>
                )}
              </button>
            )}
          </div>
        )}

        {/* Excerpt Preview if present */}
        {request.source.excerpt && (
          <blockquote className="lbb-excerpt-preview">
            {sliceUtf16Safe(request.source.excerpt, 180)}
            {request.source.excerpt.length > 180 ? '…' : ''}
          </blockquote>
        )}

        {/* Optional Prompt / Focus */}
        <div className="lbb-prompt-wrap">
          <textarea
            rows={2}
            data-library-bot-prompt="true"
            value={prompt}
            placeholder={lt(
              'Optional focus or question (Enter to send, Shift+Enter for new line)…',
              '补充具体要求或追问（回车立即派发，Shift+Enter 换行）…',
            )}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
          />
        </div>

        {error && (
          <div className="lbb-error" role="alert">
            {error}
          </div>
        )}

        <footer className="lbb-composer-foot">
          <div className="lbb-foot-left">
            {onOpenBotChat && (targetKind === 'employee' ? selectedEmployee : selectedGroup) && (
              <button
                type="button"
                className="lbb-link-btn"
                onClick={() => {
                  onClose()
                  onOpenBotChat(
                    targetKind === 'employee'
                      ? { employeeId: selectedEmployee!.id }
                      : { chatId: selectedGroup!.id },
                  )
                }}
              >
                <MessageSquare size={12} />
                <span>{lt('Open Bots Chat', '去 Bots 对话')}</span>
              </button>
            )}
            {targetKind === 'employee' && selectedEmployee && selectedEmployee.managementRole !== 'secretary' && (
              <span className="lbb-acl-hint" title={lt('Scoped resource access will be granted automatically', '派发时将自动为此员工授予该资料的定向权限')}>
                {lt('Auto-grants scoped access', '自动授予此资料权限')}
              </span>
            )}
          </div>
          <button
            type="button"
            className="lbb-submit-btn"
            data-library-bot-submit="true"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {submitting ? <Loader2 size={13} className="lbb-spin" /> : <Send size={13} />}
            <span>
              {targetKind === 'employee' && selectedEmployee
                ? lt(`Send to ${selectedEmployee.title}`, `派给 ${selectedEmployee.title}`)
                : targetKind === 'group' && selectedGroup
                  ? lt(`Send to ${selectedGroup.name}`, `发送到 ${selectedGroup.name}`)
                  : lt('Dispatch', '立即派发')}
            </span>
          </button>
        </footer>
      </div>
    </div>
  )

  if (typeof document === 'undefined') return null
  return createPortal(content, (portalContainer as HTMLElement | null) ?? libraryPortalRoot(popRef.current))
}

/** Compact inline Ask Agent sub-drawer rendered directly inside the PDF text selection popover. */
export function InlineAskAgentPanel(props: {
  employees: BotEmployee[]
  busyEmployeeIds?: Set<string>
  excerpt: string
  page?: number
  onDispatch: (opts: {
    employeeId: string
    action: LibraryAgentAction
    target: LibraryAgentWriteBackTarget
    prompt?: string
  }) => Promise<void> | void
  onClose: () => void
}) {
  const { employees, busyEmployeeIds, onDispatch, onClose } = props
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const readyEmployees = useMemo(() => sortReadyEmployees(employees), [employees])
  const [botId, setBotId] = useState<string>(() => pickDefaultBotId(readyEmployees))
  const [target, setTarget] = useState<LibraryAgentWriteBackTarget>('card-comment')
  const [question, setQuestion] = useState('')
  const [sending, setSending] = useState(false)

  useEffect(() => {
    if (!botId && readyEmployees.length) setBotId(pickDefaultBotId(readyEmployees))
  }, [botId, readyEmployees])

  const selectedBot = readyEmployees.find((e) => e.id === botId) ?? readyEmployees[0]

  const runAction = async (action: LibraryAgentAction, overrideTarget?: LibraryAgentWriteBackTarget) => {
    if (!selectedBot || sending) return
    setSending(true)
    saveLastBotId(selectedBot.id)
    try {
      await onDispatch({
        employeeId: selectedBot.id,
        action,
        target: overrideTarget ?? (action === 'mindmap.cloze' ? 'cloze-cards' : target),
        ...(question.trim() ? { prompt: question.trim() } : {}),
      })
      onClose()
    } finally {
      setSending(false)
    }
  }

  return (
    <div
      className="lbb-inline-ask"
      data-inline-ask-agent="true"
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
        e.stopPropagation()
      }}
    >
      <div className="lbb-inline-head">
        <span className="lbb-inline-title">
          <Sparkles size={11} />
          <span>{lt('Ask AI Team', '派给 AI 团队精读')}</span>
        </span>
        <div className="lbb-inline-targets" role="group" aria-label={lt('Write-back target', '回写方式')}>
          {(
            [
              ['card-comment', lt('Comment', '挂批注')],
              ['excerpt-child', lt('Child', '挂子节点')],
              ['chat-only', lt('Chat', '仅私聊')],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              type="button"
              data-inline-wb-target={t}
              className={`lbb-inline-target-btn${target === t ? ' is-active' : ''}`}
              onClick={() => setTarget(t)}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="lbb-inline-close"
          aria-label={lt('Back', '返回')}
          onClick={onClose}
        >
          <X size={11} />
        </button>
      </div>

      {readyEmployees.length === 0 ? (
        <div className="lbb-inline-empty">{lt('No ready Bots yet', '暂无就绪员工')}</div>
      ) : (
        <>
          <BotChipStrip
            employees={readyEmployees}
            selectedId={selectedBot?.id}
            busyEmployeeIds={busyEmployeeIds}
            className="lbb-inline-bots"
            itemClassName="lbb-inline-bot"
            dataAttr="data-inline-bot"
            onSelect={(emp) => {
              setBotId(emp.id)
              saveLastBotId(emp.id)
            }}
          />

          <PresetChipStrip
            presets={[
              ['pdf.explain', lt('Deep Explain', '深度解释')],
              ['pdf.translate', lt('Translate', '翻译对照')],
              ['pdf.verify', lt('Verify Cite', '查证引用')],
              ['mindmap.cloze', lt('AI Cloze', 'AI 挖空')],
            ]}
            disabled={sending}
            onSelect={(actId) => void runAction(actId)}
          />

          <div className="lbb-inline-input-row">
            <input
              type="text"
              data-inline-ask-input="true"
              value={question}
              disabled={sending}
              placeholder={
                isZh
                  ? `向 ${selectedBot?.title ?? 'Bot'} 自由提问并回车…`
                  : `Ask ${selectedBot?.title ?? 'Bot'} anything & press Enter…`
              }
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void runAction('pdf.ask')
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  onClose()
                }
              }}
            />
            <button
              type="button"
              className="lbb-inline-send"
              data-inline-ask-send="true"
              disabled={sending || !selectedBot}
              aria-label={lt('Send to Bot', '发送给员工')}
              onClick={() => void runAction('pdf.ask')}
            >
              {sending ? <Loader2 size={12} className="lbb-spin" /> : <Send size={12} />}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/** Compact topbar status pill & floating activity popover for Library ↔ Bots tasks. */
export function LibraryBotActivityDock(props: {
  tasks: LibraryAgentTask[]
  employees: BotEmployee[]
  activeCount: number
  awaitingCount: number
  compact?: boolean
  onApplyTask: (taskId: string) => Promise<unknown>
  onCancelTask: (taskId: string) => Promise<unknown>
  onDismissTask: (taskId: string) => Promise<unknown>
  onLocateTask?: (task: LibraryAgentTask) => void
  onOpenBotChat?: (target: { employeeId?: string; chatId?: string }) => void
  onQuickDispatch?: (anchorRect: DOMRect) => void
}) {
  const {
    tasks,
    employees,
    activeCount,
    awaitingCount,
    compact = false,
    onApplyTask,
    onCancelTask,
    onDismissTask,
    onLocateTask,
    onOpenBotChat,
    onQuickDispatch,
  } = props
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const [open, setOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [panelPos, setPanelPos] = useState<{ top: number; left: number }>({ top: 56, left: 20 })

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees])

  const updatePos = useCallback(() => {
    const btn = triggerRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    const width = 376
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width))
    const top = Math.min(window.innerHeight - 180, rect.bottom + 8)
    setPanelPos({ top: Math.round(top), left: Math.round(left) })
  }, [])

  useEffect(() => {
    if (!open) return
    updatePos()
    const onPointerDown = (e: MouseEvent) => {
      if (
        panelRef.current?.contains(e.target as Node) ||
        triggerRef.current?.contains(e.target as Node)
      ) {
        return
      }
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(panelRef.current)) return
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) setOpen(false)
    }
    const stopObserve = observeLibrarySurfaceDeactivation(
      () => triggerRef.current ?? panelRef.current,
      () => setOpen(false),
    )
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', updatePos)
    return () => {
      stopObserve()
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', updatePos)
    }
  }, [open, updatePos])

  const totalBadge = activeCount + awaitingCount

  if (activeCount === 0 && awaitingCount === 0) return null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-library-bot-dock-btn="true"
        className={`lbb-dock-pill${activeCount > 0 ? ' is-running' : awaitingCount > 0 ? ' is-awaiting' : ''}${open ? ' is-open' : ''}`}
        aria-expanded={open}
        title={lt('AI Team Tasks & Bots Linkage', 'AI 团队联动任务与回写状态')}
        onClick={() => setOpen((v) => !v)}
      >
        {activeCount > 0 ? (
          <Loader2 size={13} className="lbb-spin" />
        ) : (
          <Sparkles size={13} />
        )}
        {!compact && (
          <span>
            {activeCount > 0
              ? lt(`${activeCount} Running`, `${activeCount} 进行中`)
              : awaitingCount > 0
                ? lt(`${awaitingCount} Ready`, `${awaitingCount} 待写入`)
                : lt('AI Team', 'AI 团队')}
          </span>
        )}
        {totalBadge > 0 && <em className="lbb-dock-badge">{totalBadge}</em>}
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            className="lbb-dock-panel"
            data-library-bot-dock="true"
            style={{ top: panelPos.top, left: panelPos.left }}
          >
            <header className="lbb-dock-head">
              <div className="lbb-dock-head-title">
                <Sparkles size={13} />
                <strong>{lt('Library ↔ Bots Tasks', 'Library ↔ Bots 联动任务')}</strong>
              </div>
              <div className="lbb-dock-head-actions">
                {onQuickDispatch && (
                  <button
                    type="button"
                    className="lbb-dock-mini-btn is-accent"
                    onClick={() => {
                      const rect = triggerRef.current?.getBoundingClientRect()
                      setOpen(false)
                      if (rect) onQuickDispatch(rect)
                    }}
                  >
                    <Sparkles size={11} />
                    <span>{lt('New Task', '派发任务')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="lbb-icon-btn"
                  aria-label={lt('Close', '关闭')}
                  onClick={() => setOpen(false)}
                >
                  <X size={13} />
                </button>
              </div>
            </header>

            <div className="lbb-dock-list">
              {tasks.length === 0 ? (
                <div className="lbb-dock-empty">
                  <Bot size={22} />
                  <strong>{lt('No AI tasks yet', '暂无 AI 联动任务')}</strong>
                  <span>
                    {lt(
                      'Highlight PDF text, right-click a MindMap node, or select any Library file to invoke a Bot.',
                      '在 PDF 划词、右键脑图节点、或选中任意资料时，即可一键调用 AI 团队协作。',
                    )}
                  </span>
                </div>
              ) : (
                tasks.slice(0, 20).map((task) => {
                  const emp = task.employeeId ? empMap.get(task.employeeId) : undefined
                  const isActive = task.status === 'queued' || task.status === 'running'
                  const isAwaiting = task.status === 'awaiting_apply'
                  const isDone = task.status === 'completed'
                  const isFailed = task.status === 'failed'
                  const sourceLabel =
                    task.source.documentTitle ||
                    task.source.studySetTitle ||
                    task.source.fileName ||
                    task.source.hostName ||
                    task.source.kind
                  const hasLocate = Boolean(
                    onLocateTask &&
                      (task.appliedArtifacts?.createdCardIds?.length ||
                        task.appliedArtifacts?.updatedCardIds?.length ||
                        task.appliedArtifacts?.sourceCardId ||
                        task.source.studySetId ||
                        task.source.documentId),
                  )
                  return (
                    <article
                      key={task.id}
                      data-library-agent-task={task.id}
                      data-task-status={task.status}
                      className={`lbb-task-card is-${task.status}`}
                    >
                      <div className="lbb-task-top">
                        <span className="lbb-bot-avatar is-sm">
                          {task.employeeId ? (
                            <EmployeePortrait
                              employeeId={task.employeeId}
                              avatar={emp?.avatar ?? (task.employeeAvatar as BotEmployee['avatar'])}
                              color={emp?.color ?? task.employeeColor}
                            />
                          ) : (
                            <Users size={13} />
                          )}
                        </span>
                        <div className="lbb-task-meta">
                          <div className="lbb-task-title-row">
                            <strong>{task.employeeTitle || task.chatName || 'Bot'}</strong>
                            <span className="lbb-task-action-pill">
                              {presetActionLabel(task.action, isZh)}
                            </span>
                          </div>
                          <span className="lbb-task-source" title={sourceLabel}>
                            {sourceLabel}
                            {task.source.page ? ` · P.${task.source.page}` : ''}
                          </span>
                        </div>
                        <span className={`lbb-task-status is-${task.status}`}>
                          {isActive && <Loader2 size={11} className="lbb-spin" />}
                          {isDone && <CheckCircle2 size={11} />}
                          {isFailed && <XCircle size={11} />}
                          <span>
                            {task.status === 'queued'
                              ? lt('Queued', '排队中')
                              : task.status === 'running'
                                ? lt('Running', '思考中')
                                : task.status === 'awaiting_apply'
                                  ? lt('Review', '待写入')
                                  : task.status === 'completed'
                                    ? lt('Applied', '已完成')
                                    : task.status === 'failed'
                                      ? lt('Failed', '失败')
                                      : lt('Cancelled', '已取消')}
                          </span>
                        </span>
                      </div>

                      {task.appliedArtifacts?.summary && (
                        <p className="lbb-task-summary">{task.appliedArtifacts.summary}</p>
                      )}
                      {!task.appliedArtifacts?.summary && task.replyText && (
                        <p className="lbb-task-summary">
                          {sliceUtf16Safe(task.replyText.replace(/```[\s\S]*?```/g, '').trim(), 140)}
                        </p>
                      )}
                      {task.error && <p className="lbb-task-error">{task.error}</p>}

                      <div className="lbb-task-actions">
                        {isAwaiting && (
                          <button
                            type="button"
                            className="lbb-dock-mini-btn is-accent"
                            data-task-apply={task.id}
                            disabled={busyId === task.id}
                            onClick={async () => {
                              setBusyId(task.id)
                              try {
                                await onApplyTask(task.id)
                              } finally {
                                setBusyId(null)
                              }
                            }}
                          >
                            <Check size={11} />
                            <span>{lt('Apply to MindMap', '确认写入脑图')}</span>
                          </button>
                        )}
                        {hasLocate && (
                          <button
                            type="button"
                            className="lbb-dock-mini-btn"
                            data-task-locate={task.id}
                            onClick={() => {
                              setOpen(false)
                              onLocateTask?.(task)
                            }}
                          >
                            <ArrowUpRight size={11} />
                            <span>{lt('Locate', '定位')}</span>
                          </button>
                        )}
                        {onOpenBotChat && (task.employeeId || task.chatId) && (
                          <button
                            type="button"
                            className="lbb-dock-mini-btn"
                            data-task-open-chat={task.id}
                            onClick={() => {
                              setOpen(false)
                              onOpenBotChat({ employeeId: task.employeeId, chatId: task.chatId })
                            }}
                          >
                            <MessageSquare size={11} />
                            <span>{lt('Bots Chat', '去 Bots 对话')}</span>
                          </button>
                        )}
                        {isActive ? (
                          <button
                            type="button"
                            className="lbb-dock-mini-btn is-danger"
                            data-task-cancel={task.id}
                            disabled={busyId === task.id}
                            onClick={async () => {
                              setBusyId(task.id)
                              try {
                                await onCancelTask(task.id)
                              } finally {
                                setBusyId(null)
                              }
                            }}
                          >
                            <Square size={10} />
                            <span>{lt('Stop', '取消')}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="lbb-dock-mini-btn is-muted"
                            data-task-dismiss={task.id}
                            title={lt('Dismiss', '清除')}
                            onClick={() => void onDismissTask(task.id)}
                          >
                            <X size={11} />
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })
              )}
            </div>
          </div>,
          libraryPortalRoot(triggerRef.current),
        )}
    </>
  )
}

export type LibrarySelectionTarget = {
  id: string
  title: string
  kindLabel: string
  source: LibraryAgentSource
  primaryAction: LibraryAgentAction
  primaryLabel: string
  secondaryAction?: LibraryAgentAction
  secondaryLabel?: string
  employeeId?: string
}

export type LibrarySelectionBotTarget = LibrarySelectionTarget

/** Floating contextual Bot dock at the bottom of Library Shelf when an item is selected. */
export function LibrarySelectionBotBar(props: {
  target: LibrarySelectionTarget
  employees: BotEmployee[]
  busyEmployeeIds?: Set<string>
  onInvokeAction: (
    target: LibrarySelectionTarget,
    action: LibraryAgentAction,
    employeeId?: string,
    anchorRect?: DOMRect,
  ) => void
  onOpenBotChat: (target: { employeeId?: string; chatId?: string }) => void
  onPushToMission?: (target: LibrarySelectionBotTarget) => void
  onDismiss: () => void
}) {
  const { target, employees, busyEmployeeIds, onInvokeAction, onOpenBotChat, onPushToMission, onDismiss } = props
  useI18n()
  const readyEmployees = useMemo(() => sortReadyEmployees(employees), [employees])
  const barRef = useRef<HTMLDivElement | null>(null)

  if (readyEmployees.length === 0 && !target.employeeId) return null

  return (
    <div
      ref={barRef}
      className="lbb-selection-bar"
      data-library-selection-bot-bar="true"
      data-selected-target-id={target.id}
      role="region"
      aria-label={lt('AI Team Quick Actions', 'AI 团队快捷联动')}
    >
      <div className="lbb-sel-info">
        <span className="lbb-sel-spark" aria-hidden="true">
          <Sparkles size={13} />
        </span>
        <strong className="lbb-sel-title" title={target.title}>
          {target.title}
        </strong>
        <span className="lbb-sel-kind">{target.kindLabel}</span>
      </div>

      <span className="lbb-sel-sep" aria-hidden="true" />

      {/* Direct quick-click Employee Avatar buttons */}
      <BotChipStrip
        employees={readyEmployees}
        busyEmployeeIds={busyEmployeeIds}
        maxItems={5}
        className="lbb-sel-avatars"
        itemClassName="lbb-sel-avatar-btn"
        dataAttr="data-sel-bot-avatar"
        titleFor={(emp) =>
          lt(`Assign "${target.title}" to ${emp.title}`, `派给 ${emp.title} 处理「${target.title}」`)
        }
        onSelect={(emp, rect) => onInvokeAction(target, target.primaryAction, emp.id, rect)}
      />

      <span className="lbb-sel-sep" aria-hidden="true" />

      <div className="lbb-sel-actions">
        <button
          type="button"
          className="lbb-sel-action-btn is-primary"
          data-sel-primary-action={target.primaryAction}
          onClick={(e) =>
            onInvokeAction(
              target,
              target.primaryAction,
              target.employeeId,
              e.currentTarget.getBoundingClientRect(),
            )
          }
        >
          {target.primaryAction === 'pdf.book-outline' ? (
            <BookOpen size={12} />
          ) : target.primaryAction === 'mindmap.synthesize' ? (
            <GitBranch size={12} />
          ) : (
            <Sparkles size={12} />
          )}
          <span>{target.primaryLabel}</span>
        </button>

        {target.secondaryAction && target.secondaryLabel && (
          <button
            type="button"
            className="lbb-sel-action-btn"
            data-sel-secondary-action={target.secondaryAction}
            onClick={(e) =>
              onInvokeAction(
                target,
                target.secondaryAction!,
                target.employeeId,
                e.currentTarget.getBoundingClientRect(),
              )
            }
          >
            <Layers size={12} />
            <span>{target.secondaryLabel}</span>
          </button>
        )}

        {target.employeeId && (
          <button
            type="button"
            className="lbb-sel-action-btn"
            data-sel-open-bot-chat={target.employeeId}
            onClick={() => onOpenBotChat({ employeeId: target.employeeId })}
          >
            <MessageSquare size={12} />
            <span>{lt('Open Chat', '去 Bots 对话')}</span>
          </button>
        )}

        {onPushToMission && (
          <button
            type="button"
            className="lbb-sel-action-btn coread-mission-btn"
            data-sel-push-mission="true"
            title={lt('Push selected item to Records Today', '将选中条目一键推入 Records 今日情报手记')}
            onClick={() => onPushToMission(target)}
          >
            <NotebookText size={12} />
            <span>{lt('Push to Records', '推入 Records')}</span>
          </button>
        )}
      </div>

      <button
        type="button"
        className="lbb-icon-btn lbb-sel-close"
        aria-label={lt('Dismiss', '关闭')}
        onClick={onDismiss}
      >
        <X size={13} />
      </button>
    </div>
  )
}
