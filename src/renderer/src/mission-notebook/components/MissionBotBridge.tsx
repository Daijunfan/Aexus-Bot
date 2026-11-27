import '../../styles/mission-bot-bridge.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  Crown,
  Loader2,
  MessageSquare,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Users,
  X,
  XCircle,
} from 'lucide-react'
import {
  NOTEBOOK_AGENT_PRESETS,
  defaultNotebookWriteBackForAction,
  type NotebookAgentAction,
  type NotebookAgentSource,
  type NotebookAgentSourceKind,
  type NotebookAgentTask,
  type NotebookAgentWriteBackMode,
  type NotebookAgentWriteBackTarget,
} from '../../../../shared/notebook-agent'
import type {
  HubAgentDispatchRequest,
  HubAgentDispatchResult,
  HubAgentPresetId,
  HubContextSource,
  HubWriteBackTarget,
} from '../../../../shared/hub-agent'
import { api } from '../../api'
import { emitAmbientFeedback } from '../../chat/ambientFeedback'
import { EmployeePortrait } from '../../components/EmployeePortrait'
import { interfaceLanguage, useI18n } from '../../i18n'
import { openHubEntity } from '../../navigation/hubRouter'
import { clearHubActivities, reportHubActivities, type HubLiveActivity } from '../../navigation/hubActivityStore'
import { useWorkspace } from '../store'
import { missionPortalRoot } from '../ui'
import { isMissionSurfaceActive } from '../presentation'

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en)

export type MissionBotEmployee = {
  id: string
  title: string
  role?: string
  managementRole?: string
  group?: string
  engine?: string
  avatar?: string
  color?: string
  ready: boolean
  busy: boolean
  hasPageAccess?: boolean
  hasWriteAccess?: boolean
}

export type MissionBotGroup = {
  id: string
  name: string
  memberIds?: string[]
}

export type MissionBotComposerRequest = {
  title: string
  subtitle?: string
  source: NotebookAgentSource
  defaultAction: NotebookAgentAction
  allowedActions?: NotebookAgentAction[]
  defaultEmployeeId?: string
  defaultTarget?: NotebookAgentWriteBackTarget
  defaultPrompt?: string
  anchorRect?: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null
}

const OPEN_COMPOSER_EVENT = 'aexus:mission-bot-composer-open'
const LAST_MISSION_BOT_KEY = 'aexus.mission.lastBotId'

export function openMissionBotComposer(request: MissionBotComposerRequest): void {
  window.dispatchEvent(new CustomEvent(OPEN_COMPOSER_EVENT, { detail: request }))
}

export function loadLastMissionBotId(): string {
  try {
    return localStorage.getItem(LAST_MISSION_BOT_KEY) || ''
  } catch {
    return ''
  }
}

export function saveLastMissionBotId(id: string): void {
  if (!id) return
  try {
    localStorage.setItem(LAST_MISSION_BOT_KEY, id)
  } catch {}
}

export function toHubContextSource(source: NotebookAgentSource): HubContextSource {
  const excerpt = source.selectedText || source.todoText || source.captureText
  if (source.blockId && source.pageId) {
    return {
      kind: 'mission-block',
      pageId: source.pageId,
      blockId: source.blockId,
      title: source.pageTitle,
      excerpt,
      entityRef: { kind: 'mission', pageId: source.pageId, blockId: source.blockId, title: source.pageTitle },
    }
  }
  if (source.pageId) {
    return {
      kind: 'mission-page',
      pageId: source.pageId,
      title: source.pageTitle,
      excerpt,
      entityRef: { kind: 'mission', pageId: source.pageId, title: source.pageTitle },
    }
  }
  return {
    kind: 'text-selection',
    text: excerpt || source.pageTitle || '',
    title: source.pageTitle,
  }
}

export function toHubWriteBackTarget(target: NotebookAgentWriteBackTarget): HubWriteBackTarget {
  return target === 'chat-only' ? 'direct-chat' : 'mission-brief'
}

export function toHubAgentPreset(action: NotebookAgentAction): HubAgentPresetId {
  if (action === 'page.summarize') return 'summarize-facts'
  if (action === 'page.review') return 'verify-sources'
  return 'custom'
}

export async function dispatchMissionHubAgent(
  request: HubAgentDispatchRequest,
): Promise<HubAgentDispatchResult> {
  try {
    const selectedText = request.source.excerpt ?? request.source.text
    const source: NotebookAgentSource =
      request.source.kind === 'mission-block'
        ? {
            kind: 'block',
            pageId: request.source.pageId,
            blockId: request.source.blockId,
            pageTitle: request.source.title,
            selectedText,
          }
        : request.source.kind === 'mission-page'
          ? {
              kind: 'page',
              pageId: request.source.pageId,
              pageTitle: request.source.title,
              selectedText,
            }
          : {
              kind: 'selection',
              pageId: request.source.pageId,
              blockId: request.source.blockId,
              pageTitle: request.source.title,
              selectedText,
            }
    const action: NotebookAgentAction =
      request.preset === 'summarize-facts'
        ? 'page.summarize'
        : request.preset === 'verify-sources'
          ? 'page.review'
          : 'custom'
    const writeBackTarget: NotebookAgentWriteBackTarget =
      request.writeBack === 'direct-chat' ? 'chat-only' : 'page-append'
    const task = await callNotebookAgent<NotebookAgentTask>('notebook.agent-dispatch', {
      action,
      source,
      employeeId: request.employeeId || loadLastMissionBotId() || undefined,
      prompt: request.prompt,
      writeBackTarget,
      writeBackMode: 'auto',
    })
    return { ok: true, sessionId: task?.id, employeeId: request.employeeId }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function callNotebookAgent<T = any>(
  command:
    | 'notebook.agent-presets'
    | 'notebook.agent-sync-context'
    | 'notebook.agent-dispatch'
    | 'notebook.agent-tasks'
    | 'notebook.agent-get'
    | 'notebook.agent-apply'
    | 'notebook.agent-cancel'
    | 'notebook.agent-dismiss',
  args: Record<string, unknown> = {},
): Promise<T> {
  if (window.native?.hostCall) {
    return (await window.native.hostCall(command, args)) as T
  }
  return await api.call<T>(command, args)
}

export async function openBotsConversation(
  target: { employeeId?: string; chatId?: string },
  origin?: { pageId?: string; pageTitle?: string },
): Promise<void> {
  if (target.employeeId || target.chatId) {
    const conversation = target.employeeId ? `employee:${target.employeeId}` : `group:${target.chatId}`
    const originLabel = origin?.pageTitle?.trim() || mt('Mission', 'Mission 议题')
    await openHubEntity(
      { kind: 'chat', conversation },
      {
        mode: 'jump',
        origin: {
          label: originLabel,
          onReturn: () => {
            void openHubEntity({
              kind: 'mission',
              ...(origin?.pageId ? { pageId: origin.pageId } : {}),
              title: originLabel,
            })
          },
        },
      },
    )
    return
  }
  if (window.native?.hostCall) {
    await window.native.hostCall('view.open', { kind: 'messages' })
  } else {
    await api.call('view.open', { kind: 'messages' })
  }
}

function writeBackOptionsForContext(
  sourceKind: NotebookAgentSourceKind,
  isZh: boolean,
): Array<{ target: NotebookAgentWriteBackTarget; label: string }> {
  if (sourceKind === 'todo') {
    return [
      { target: 'checklist-sync', label: isZh ? '勾选并回写结果' : 'Check Off & Note' },
      { target: 'page-comment', label: isZh ? '写入评论' : 'Comment' },
      { target: 'chat-only', label: isZh ? '仅私聊' : 'Chat Only' },
    ]
  }
  if (sourceKind === 'database') {
    return [
      { target: 'database-rows', label: isZh ? '新增数据库记录' : 'Add DB Rows' },
      { target: 'subpage-create', label: isZh ? '生成汇报子页' : 'Report Subpage' },
      { target: 'chat-only', label: isZh ? '仅私聊' : 'Chat Only' },
    ]
  }
  if (sourceKind === 'database-rows') {
    return [
      { target: 'database-update', label: isZh ? '回填所选记录' : 'Update Selected Rows' },
      { target: 'subpage-create', label: isZh ? '汇总生成子页' : 'Summary Subpage' },
      { target: 'database-rows', label: isZh ? '新增衍生记录' : 'Add Rows' },
      { target: 'chat-only', label: isZh ? '仅私聊' : 'Chat Only' },
    ]
  }
  if (sourceKind === 'selection' || sourceKind === 'block') {
    return [
      { target: 'block-insert-after', label: isZh ? '插在块下方' : 'Insert Below' },
      { target: 'block-replace', label: isZh ? '替换原块' : 'Replace Block' },
      { target: 'page-comment', label: isZh ? '挂为块评论' : 'Block Comment' },
      { target: 'chat-only', label: isZh ? '仅私聊' : 'Chat Only' },
    ]
  }
  if (sourceKind === 'home-capture') {
    return [
      { target: 'page-append', label: isZh ? '写入今日手记' : "Save to Today's Brief" },
      { target: 'subpage-create', label: isZh ? '新建独立页面' : 'Create New Page' },
      { target: 'chat-only', label: isZh ? '仅私聊' : 'Chat Only' },
    ]
  }
  return [
    { target: 'page-append', label: isZh ? '追加到页面' : 'Append to Page' },
    { target: 'page-comment', label: isZh ? '写入页面评论' : 'Page Comment' },
    { target: 'subpage-create', label: isZh ? '生成子页面' : 'Create Subpage' },
    { target: 'chat-only', label: isZh ? '仅私聊' : 'Chat Only' },
  ]
}

export function useMissionAgentTasks(options: {
  pageId?: string
  databaseId?: string
  active?: boolean
  onTaskCompleted?: (task: NotebookAgentTask) => void
} = {}) {
  const { pageId, databaseId, active = true, onTaskCompleted } = options
  const [tasks, setTasks] = useState<NotebookAgentTask[]>([])
  const [employees, setEmployees] = useState<MissionBotEmployee[]>([])
  const [groups, setGroups] = useState<MissionBotGroup[]>([])
  const [loading, setLoading] = useState(false)

  const seenCompletedRef = useRef<Set<string>>(new Set())
  const initializedRef = useRef(false)
  const hasActiveTasksRef = useRef(false)
  const onTaskCompletedRef = useRef(onTaskCompleted)
  onTaskCompletedRef.current = onTaskCompleted

  const refreshTasksOnly = useCallback(async () => {
    try {
      const taskList = await callNotebookAgent<NotebookAgentTask[]>('notebook.agent-tasks', {
        limit: 60,
      }).catch(() => [])
      const normalized = Array.isArray(taskList) ? taskList : []
      hasActiveTasksRef.current = normalized.some((t) => t.status === 'queued' || t.status === 'running')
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
    } catch {
      /* ignore transient background refresh errors */
    }
  }, [])

  const refreshPresetsOnly = useCallback(async () => {
    try {
      const presetInfo = await callNotebookAgent<{
        employees?: MissionBotEmployee[]
        groups?: MissionBotGroup[]
      }>('notebook.agent-presets', {
        ...(pageId ? { pageId } : {}),
        ...(databaseId ? { databaseId } : {}),
      }).catch(() => null)
      if (presetInfo) {
        if (Array.isArray(presetInfo.employees)) setEmployees(presetInfo.employees)
        if (Array.isArray(presetInfo.groups)) setGroups(presetInfo.groups)
      }
    } catch {
      /* ignore transient background refresh errors */
    }
  }, [pageId, databaseId])

  const refresh = useCallback(async () => {
    try {
      setLoading(true)
      await Promise.all([refreshTasksOnly(), refreshPresetsOnly()])
    } finally {
      setLoading(false)
    }
  }, [refreshTasksOnly, refreshPresetsOnly])

  useEffect(() => {
    if (!active) return
    void refresh()
  }, [active, refresh])

  useEffect(() => {
    let taskTimer: ReturnType<typeof setTimeout> | null = null
    let presetTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleTasks = (delayMs = 90) => {
      if (taskTimer) clearTimeout(taskTimer)
      taskTimer = setTimeout(() => {
        taskTimer = null
        void refreshTasksOnly()
      }, delayMs)
    }
    const schedulePresets = () => {
      if (!active) return
      if (presetTimer) clearTimeout(presetTimer)
      presetTimer = setTimeout(() => {
        presetTimer = null
        void refreshPresetsOnly()
      }, 420)
    }
    const handler = (event: { channel: string }) => {
      if (event.channel === 'notebook:agent-changed') {
        scheduleTasks(80)
        return
      }
      if (event.channel === 'session:turn-start' || event.channel === 'session:turn-end') {
        if (hasActiveTasksRef.current) scheduleTasks(120)
        return
      }
      if (event.channel === 'store:changed') {
        schedulePresets()
      }
    }
    const offHost = window.native?.onHostEvent?.(handler)
    const offApi = !offHost ? api.onEvent(handler) : undefined
    return () => {
      if (taskTimer) clearTimeout(taskTimer)
      if (presetTimer) clearTimeout(presetTimer)
      offHost?.()
      offApi?.()
    }
  }, [active, refreshTasksOnly, refreshPresetsOnly])

  const applyTask = useCallback(
    async (taskId: string) => {
      const res = await callNotebookAgent('notebook.agent-apply', { taskId })
      await refresh()
      emitAmbientFeedback({
        icon: 'check',
        tone: 'success',
        label: mt('Written back to Mission', '已回写至 Mission 页面'),
      })
      return res
    },
    [refresh],
  )

  const cancelTask = useCallback(
    async (taskId: string) => {
      await callNotebookAgent('notebook.agent-cancel', { id: taskId })
      await refresh()
    },
    [refresh],
  )

  const dismissTask = useCallback(
    async (taskId: string) => {
      await callNotebookAgent('notebook.agent-dismiss', { id: taskId })
      await refresh()
    },
    [refresh],
  )

  return { tasks, employees, groups, loading, refresh, applyTask, cancelTask, dismissTask }
}

export function MissionBotComposerPopover({
  request,
  onClose,
  onDispatched,
}: {
  request: MissionBotComposerRequest
  onClose: () => void
  onDispatched?: (task: NotebookAgentTask) => void
}) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const panelRef = useRef<HTMLDivElement>(null)

  const [employees, setEmployees] = useState<MissionBotEmployee[]>([])
  const [groups, setGroups] = useState<MissionBotGroup[]>([])
  const [loadingTargets, setLoadingTargets] = useState(true)
  const [dispatchMode, setDispatchMode] = useState<'employee' | 'group'>('employee')
  const [employeeId, setEmployeeId] = useState(request.defaultEmployeeId || loadLastMissionBotId())
  const [chatId, setChatId] = useState('')
  const [action, setAction] = useState<NotebookAgentAction>(request.defaultAction)
  const [target, setTarget] = useState<NotebookAgentWriteBackTarget>(
    request.defaultTarget ?? defaultNotebookWriteBackForAction(request.defaultAction, request.source.kind),
  )
  const [writeBackMode, setWriteBackMode] = useState<NotebookAgentWriteBackMode>('auto')
  const [prompt, setPrompt] = useState(request.defaultPrompt ?? '')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  const availablePresets = useMemo(() => {
    if (request.allowedActions?.length) {
      return NOTEBOOK_AGENT_PRESETS.filter((p) => request.allowedActions!.includes(p.id))
    }
    return NOTEBOOK_AGENT_PRESETS.filter((p) => p.contexts.includes(request.source.kind))
  }, [request.allowedActions, request.source.kind])

  const writeBackOptions = useMemo(
    () => writeBackOptionsForContext(request.source.kind, isZh),
    [request.source.kind, isZh],
  )

  useEffect(() => {
    let active = true
    setLoadingTargets(true)
    void callNotebookAgent<{ employees?: MissionBotEmployee[]; groups?: MissionBotGroup[] }>('notebook.agent-presets', {
      contextKind: request.source.kind,
      ...(request.source.pageId ? { pageId: request.source.pageId } : {}),
      ...(request.source.databaseId ? { databaseId: request.source.databaseId } : {}),
    })
      .then((res) => {
        if (!active) return
        const emps = Array.isArray(res?.employees) ? res.employees : []
        const grps = Array.isArray(res?.groups) ? res.groups : []
        setEmployees(emps)
        setGroups(grps)
        setEmployeeId((cur) => {
          if (cur && emps.some((e) => e.id === cur)) return cur
          const sec = emps.find((e) => e.managementRole === 'secretary')
          return sec?.id ?? emps[0]?.id ?? ''
        })
        if (grps.length) setChatId((cur) => cur || grps[0].id)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (active) setLoadingTargets(false)
      })
    return () => {
      active = false
    }
  }, [request.source.kind, request.source.pageId, request.source.databaseId])

  useLayoutEffect(() => {
    if (!request.anchorRect) {
      setPos(null)
      return
    }
    const vw = window.innerWidth
    const vh = window.innerHeight
    const panelW = Math.min(464, vw - 24)
    const panelH = panelRef.current?.offsetHeight || 430
    const left = Math.max(12, Math.min(request.anchorRect.left, vw - panelW - 12))
    let top = request.anchorRect.bottom + 8
    if (top + panelH > vh - 12) {
      top = Math.max(12, request.anchorRect.top - panelH - 8)
    }
    setPos({ left, top })
  }, [request.anchorRect, loadingTargets])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isMissionSurfaceActive(panelRef.current)) return
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    const onSurfaceInactive = () => onClose()
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mini:surface-inactive', onSurfaceInactive)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mini:surface-inactive', onSurfaceInactive)
    }
  }, [onClose])

  const selectedEmployee = employees.find((e) => e.id === employeeId)
  const quotePreview = request.source.selectedText || request.source.todoText || request.source.captureText

  const handleSelectAction = (nextAction: NotebookAgentAction) => {
    setAction(nextAction)
    const nextDefaultTarget = defaultNotebookWriteBackForAction(nextAction, request.source.kind)
    if (writeBackOptions.some((o) => o.target === nextDefaultTarget)) {
      setTarget(nextDefaultTarget)
    }
  }

  const handleSubmit = async () => {
    if (submitting) return
    if (dispatchMode === 'employee' && !employeeId) {
      setError(mt('Choose a ready Bot employee first.', '请先选择一位就绪的 AI 员工。'))
      return
    }
    if (dispatchMode === 'group' && !chatId) {
      setError(mt('Choose a group chat first.', '请先选择一个群聊。'))
      return
    }
    setSubmitting(true)
    setError('')
    try {
      if (dispatchMode === 'employee' && employeeId) saveLastMissionBotId(employeeId)
      const task = await callNotebookAgent<NotebookAgentTask>('notebook.agent-dispatch', {
        action,
        ...(dispatchMode === 'employee' ? { employeeId } : { chatId }),
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        source: request.source,
        writeBack: {
          mode: target === 'chat-only' ? 'none' : writeBackMode,
          target,
        },
        grantAccess: true,
        postToDirect: true,
      })
      emitAmbientFeedback({
        icon: 'sparkles',
        tone: 'success',
        label: mt(
          `Dispatched to ${task.employeeTitle || task.chatName || 'Bot'}`,
          `已派发给 ${task.employeeTitle || task.chatName || 'AI 员工'}`,
        ),
        detail: task.label,
      })
      onDispatched?.(task)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const content = (
    <div
      className={`mbb-composer-backdrop${pos ? '' : ' is-centered'}`}
      data-mission-bot-composer-backdrop="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        className="mbb-composer"
        data-mission-bot-composer="true"
        role="dialog"
        aria-label={request.title}
        style={pos ? { position: 'fixed', left: pos.left, top: pos.top } : undefined}
      >
        <div className="mbb-composer-head">
          <div className="mbb-composer-title">
            <span className="mbb-spark-badge">
              <Sparkles size={15} />
            </span>
            <div className="mbb-composer-title-text">
              <strong>{request.title}</strong>
              {request.subtitle && <span>{request.subtitle}</span>}
            </div>
          </div>
          <button
            type="button"
            className="mbb-icon-btn"
            aria-label={mt('Close', '关闭')}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        {quotePreview && <div className="mbb-context-quote">{quotePreview.slice(0, 260)}</div>}

        <div className="mbb-section">
          <div className="mbb-section-label">
            <span>{mt('Assign Bot or Group', '指派 AI 员工或群聊')}</span>
            {groups.length > 0 && (
              <div className="mbb-mode-tabs">
                <button
                  type="button"
                  className={dispatchMode === 'employee' ? 'is-active' : ''}
                  onClick={() => setDispatchMode('employee')}
                >
                  <Bot size={11} />
                  <span>{mt('Bot', '单员工')}</span>
                </button>
                <button
                  type="button"
                  className={dispatchMode === 'group' ? 'is-active' : ''}
                  onClick={() => setDispatchMode('group')}
                >
                  <Users size={11} />
                  <span>{mt('Group', '群聊')}</span>
                </button>
              </div>
            )}
          </div>

          {loadingTargets ? (
            <div style={{ fontSize: 12, color: 'var(--fg-dim, #64748b)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Loader2 size={13} className="mbb-spin" />
              <span>{mt('Loading AI team…', '正在加载 AI 员工…')}</span>
            </div>
          ) : dispatchMode === 'employee' ? (
            <div className="mbb-chip-row" data-mbb-employee-list="true">
              {employees.length === 0 ? (
                <span style={{ fontSize: 12, color: 'var(--fg-dim, #64748b)' }}>
                  {mt('No ready Bots found. Create one in Bots view first.', '暂无就绪 AI 员工，请先在 Bots 视图创建。')}
                </span>
              ) : (
                employees.map((emp) => (
                  <button
                    key={emp.id}
                    type="button"
                    data-mbb-employee={emp.id}
                    className={`mbb-bot-chip${employeeId === emp.id ? ' is-selected' : ''}`}
                    onClick={() => setEmployeeId(emp.id)}
                  >
                    <span className="mbb-bot-avatar is-sm">
                      <EmployeePortrait
                        employeeId={emp.id}
                        avatar={emp.avatar as any}
                        color={emp.color || '#2563eb'}
                      />
                      {emp.busy && <span className="mbb-busy-dot" title={mt('Busy', '执行中')} />}
                    </span>
                    <span>{emp.title}</span>
                    {emp.managementRole === 'secretary' && <Crown size={11} className="mbb-sec-crown" />}
                    {emp.hasPageAccess && emp.managementRole !== 'secretary' && (
                      <Check size={11} className="mbb-acl-dot" />
                    )}
                  </button>
                ))
              )}
            </div>
          ) : (
            <div className="mbb-chip-row">
              {groups.map((grp) => (
                <button
                  key={grp.id}
                  type="button"
                  data-mbb-group={grp.id}
                  className={`mbb-bot-chip${chatId === grp.id ? ' is-selected' : ''}`}
                  onClick={() => setChatId(grp.id)}
                >
                  <Users size={13} />
                  <span>{grp.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {availablePresets.length > 0 && (
          <div className="mbb-section">
            <div className="mbb-section-label">
              <span>{mt('Quick Action', '联动动作')}</span>
            </div>
            <div className="mbb-chip-row">
              {availablePresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-mbb-action={preset.id}
                  className={`mbb-pill${action === preset.id ? ' is-selected' : ''}`}
                  title={isZh ? preset.descriptionZh : preset.descriptionEn}
                  onClick={() => handleSelectAction(preset.id)}
                >
                  <span>{isZh ? preset.labelZh : preset.labelEn}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="mbb-section">
          <div className="mbb-writeback-row">
            <span className="mbb-section-label">{mt('Write-Back Destination', '结果回写方式')}</span>
            {target !== 'chat-only' && (
              <div className="mbb-mode-tabs">
                <button
                  type="button"
                  data-mbb-mode="auto"
                  className={writeBackMode === 'auto' ? 'is-active' : ''}
                  onClick={() => setWriteBackMode('auto')}
                >
                  {mt('Auto Write', '自动回写')}
                </button>
                <button
                  type="button"
                  data-mbb-mode="manual"
                  className={writeBackMode === 'manual' ? 'is-active' : ''}
                  onClick={() => setWriteBackMode('manual')}
                >
                  {mt('Review First', '先预览确认')}
                </button>
              </div>
            )}
          </div>
          <div className="mbb-chip-row">
            {writeBackOptions.map((opt) => (
              <button
                key={opt.target}
                type="button"
                data-mbb-target={opt.target}
                className={`mbb-pill${target === opt.target ? ' is-selected' : ''}`}
                onClick={() => setTarget(opt.target)}
              >
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="mbb-section">
          <textarea
            className="mbb-prompt-input"
            data-mbb-prompt="true"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={mt(
              'Optional extra instructions (Enter to dispatch, Shift+Enter for newline)…',
              '补充具体要求（选填，回车立即派发，Shift+Enter 换行）…',
            )}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
          />
        </div>

        {dispatchMode === 'employee' && selectedEmployee && selectedEmployee.managementRole !== 'secretary' && (
          <div className="mbb-acl-note">
            <ShieldCheck size={13} />
            <span>
              {selectedEmployee.hasWriteAccess
                ? mt(
                    `${selectedEmployee.title} already has scoped access to this page.`,
                    `${selectedEmployee.title} 已具备当前页面的最小范围访问权限。`,
                  )
                : mt(
                    `Will grant ${selectedEmployee.title} scoped access ONLY to this page/database.`,
                    `派发时将仅对当前页面/数据库自动授予 ${selectedEmployee.title} 最小范围权限。`,
                  )}
            </span>
          </div>
        )}

        {error && (
          <div className="mbb-error" role="alert">
            {error}
          </div>
        )}

        <div className="mbb-composer-foot">
          <button
            type="button"
            className="mbb-link-btn"
            onClick={() => {
              onClose()
              void openBotsConversation(dispatchMode === 'employee' ? { employeeId } : { chatId })
            }}
          >
            <MessageSquare size={13} />
            <span>{mt('Open in Bots', '去 Bots 对话')}</span>
          </button>
          <button
            type="button"
            className="mbb-submit-btn"
            data-mbb-submit="true"
            disabled={submitting || loadingTargets || (dispatchMode === 'employee' ? !employeeId : !chatId)}
            onClick={() => void handleSubmit()}
          >
            {submitting ? <Loader2 size={13} className="mbb-spin" /> : <Send size={13} />}
            <span>{mt('Dispatch to Bot', '立即派发执行')}</span>
          </button>
        </div>
      </div>
    </div>
  )

  return createPortal(content, missionPortalRoot())
}

export function MissionBotActivityDock({
  active = true,
  currentPageId,
}: {
  active?: boolean
  currentPageId?: string
}) {
  useI18n()
  const { navigate } = useWorkspace()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [panelPos, setPanelPos] = useState<{ right: number; top: number }>({ right: 16, top: 48 })
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null)

  const { tasks, applyTask, cancelTask, dismissTask } = useMissionAgentTasks({
    pageId: currentPageId,
    active,
    onTaskCompleted: (task) => {
      emitAmbientFeedback({
        icon: 'check',
        tone: 'success',
        label: mt(
          `${task.employeeTitle || 'Bot'} updated Mission`,
          `${task.employeeTitle || 'AI 员工'} 已回写 Mission`,
        ),
        detail: task.appliedArtifacts?.createdPageTitle || task.source.pageTitle || task.label,
      })
    },
  })

  const runningCount = tasks.filter((t) => t.status === 'queued' || t.status === 'running').length
  const awaitingCount = tasks.filter((t) => t.status === 'awaiting_apply').length

  useEffect(() => {
    const liveItems: HubLiveActivity[] = []
    for (const t of tasks) {
      if (t.status !== 'queued' && t.status !== 'running' && t.status !== 'awaiting_apply') continue
      const targetPageId =
        t.appliedArtifacts?.createdPageId ??
        t.appliedArtifacts?.pageId ??
        t.source.pageId ??
        t.source.databaseId
      const rawUpdated =
        typeof t.updatedAt === 'string' && t.updatedAt
          ? Date.parse(t.updatedAt)
          : typeof t.updatedAt === 'number'
            ? t.updatedAt
            : NaN
      liveItems.push({
        id: `mbb:${t.id}`,
        domain: 'mission',
        title: `${t.employeeTitle || t.chatName || 'Bot'} · ${t.label}`,
        subtitle: t.source.pageTitle || t.source.databaseTitle || undefined,
        status: t.status === 'awaiting_apply' ? 'attention' : 'running',
        updatedAt: Number.isFinite(rawUpdated) ? rawUpdated : 0,
        target: targetPageId ? { kind: 'mission', pageId: targetPageId, title: t.source.pageTitle || t.label } : { kind: 'mission', title: t.label },
      })
    }
    reportHubActivities('mission-bot-bridge', liveItems)
  }, [tasks])

  useEffect(() => () => clearHubActivities('mission-bot-bridge'), [])

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const rect = triggerRef.current.getBoundingClientRect()
    setPanelPos({
      right: Math.max(12, window.innerWidth - rect.right),
      top: rect.bottom + 6,
    })
  }, [open])

  useEffect(() => {
    if (!active) setOpen(false)
  }, [active])

  useEffect(() => {
    if (!open || !active) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (!isMissionSurfaceActive(panelRef.current, active)) return
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) setOpen(false)
    }
    const onSurfaceInactive = () => setOpen(false)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('mini:surface-inactive', onSurfaceInactive)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mini:surface-inactive', onSurfaceInactive)
    }
  }, [active, open])

  const statusText = (status: NotebookAgentTask['status']) => {
    switch (status) {
      case 'queued':
        return mt('Queued', '排队中')
      case 'running':
        return mt('Running', '执行中')
      case 'awaiting_apply':
        return mt('Review', '待确认')
      case 'completed':
        return mt('Synced', '已回写')
      case 'failed':
        return mt('Failed', '失败')
      case 'cancelled':
        return mt('Cancelled', '已取消')
    }
  }

  return (
    <div className="mbb-dock-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`mbb-dock-trigger${runningCount > 0 ? ' has-running' : ''}`}
        data-mission-bot-dock="true"
        aria-expanded={open}
        title={mt('Live Mission ↔ Bots Tasks', 'Mission ↔ Bots 实时协作动态')}
        onClick={() => setOpen((v) => !v)}
      >
        {runningCount > 0 ? <Loader2 size={13} className="mbb-spin" /> : <Sparkles size={13} />}
        <span>{mt('AI Team', 'AI 团队')}</span>
        {(runningCount > 0 || awaitingCount > 0 || tasks.length > 0) && (
          <span className={`mbb-dock-badge${awaitingCount > 0 && runningCount === 0 ? ' is-warn' : ''}`}>
            {runningCount > 0 ? runningCount : awaitingCount > 0 ? awaitingCount : tasks.length}
          </span>
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="mbb-dock-panel"
            data-mission-bot-dock-panel="true"
            role="dialog"
            aria-label={mt('Mission AI Team Activity', 'Mission AI 团队联动动态')}
            style={{ top: panelPos.top, right: panelPos.right }}
          >
            <div className="mbb-dock-head">
              <div className="mbb-dock-head-title">
                <Sparkles size={14} />
                <span>{mt('Mission ↔ Bots Activity', 'Mission ↔ Bots 实时联动')}</span>
              </div>
              <button
                type="button"
                className="mbb-icon-btn"
                aria-label={mt('Close', '关闭')}
                onClick={() => setOpen(false)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="mbb-dock-list">
              {tasks.length === 0 ? (
                <div className="mbb-dock-empty">
                  <Bot size={22} />
                  <strong>{mt('No live Mission ↔ Bots tasks yet', '暂无 Mission ↔ Bots 联动任务')}</strong>
                  <span>
                    {mt(
                      'Select text, click ✨ AI Co-Write on any page, delegate a to-do from Home, or batch-process database rows.',
                      '在页面点 ✨ AI 协写、选中段落润色/拆解、在首页派发待办，或在数据库批量交由 AI 员工推进。',
                    )}
                  </span>
                </div>
              ) : (
                tasks.slice(0, 15).map((task) => {
                  const targetPageId =
                    task.appliedArtifacts?.createdPageId ??
                    task.appliedArtifacts?.pageId ??
                    task.source.pageId ??
                    task.source.databaseId
                  const targetBlockId = task.appliedArtifacts?.createdPageId
                    ? undefined
                    : task.appliedArtifacts?.blockIds?.[0] ?? task.source.blockId
                  return (
                    <div key={task.id} className="mbb-task-card" data-mbb-task-id={task.id} data-mbb-task-status={task.status}>
                      <div className="mbb-task-top">
                        <div className="mbb-task-who">
                          {task.employeeId ? (
                            <span className="mbb-bot-avatar is-sm">
                              <EmployeePortrait
                                employeeId={task.employeeId}
                                avatar={task.employeeAvatar as any}
                                color={task.employeeColor || '#2563eb'}
                              />
                            </span>
                          ) : (
                            <Users size={14} />
                          )}
                          <span>{task.employeeTitle || task.chatName || 'Bot'}</span>
                          <span style={{ opacity: 0.55 }}>·</span>
                          <span>{task.label}</span>
                        </div>
                        <span className={`mbb-status-pill is-${task.status}`}>
                          {(task.status === 'running' || task.status === 'queued') && (
                            <Loader2 size={10} className="mbb-spin" />
                          )}
                          {task.status === 'completed' && <CheckCircle2 size={10} />}
                          {task.status === 'failed' && <XCircle size={10} />}
                          <span>{statusText(task.status)}</span>
                        </span>
                      </div>

                      <div className="mbb-task-meta">
                        {task.appliedArtifacts?.createdPageTitle
                          ? mt(
                              `Created subpage: ${task.appliedArtifacts.createdPageTitle}`,
                              `已新建子页：${task.appliedArtifacts.createdPageTitle}`,
                            )
                          : task.source.pageTitle || task.source.databaseTitle || task.prompt || task.action}
                      </div>

                      {(() => {
                        const preview =
                          task.parsedPayload?.summary ||
                          task.parsedPayload?.todoNote ||
                          task.parsedPayload?.comment ||
                          (task.replyText && !task.replyText.trim().startsWith('```json') ? task.replyText : '')
                        return preview ? <div className="mbb-task-preview">{preview.slice(0, 180)}</div> : null
                      })()}
                      {task.error && <div className="mbb-error">{task.error}</div>}

                      <div className="mbb-task-actions">
                        {task.status === 'awaiting_apply' && (
                          <button
                            type="button"
                            className="mbb-task-btn is-primary"
                            data-mbb-apply-task={task.id}
                            disabled={busyTaskId === task.id}
                            onClick={async () => {
                              setBusyTaskId(task.id)
                              try {
                                await applyTask(task.id)
                              } finally {
                                setBusyTaskId(null)
                              }
                            }}
                          >
                            <Check size={11} />
                            <span>{mt('Confirm Write-Back', '确认回写')}</span>
                          </button>
                        )}
                        {targetPageId && (
                          <button
                            type="button"
                            className="mbb-task-btn"
                            data-mbb-jump-page={targetPageId}
                            onClick={() => {
                              setOpen(false)
                              navigate(targetPageId, targetBlockId)
                            }}
                          >
                            <ArrowUpRight size={11} />
                            <span>
                              {task.appliedArtifacts?.createdPageId
                                ? mt('Open Subpage', '打开子页')
                                : mt('Open Page', '定位页面')}
                            </span>
                          </button>
                        )}
                        {(task.employeeId || task.chatId) && (
                          <button
                            type="button"
                            className="mbb-task-btn"
                            data-mbb-open-chat={task.employeeId || task.chatId}
                            onClick={() => {
                              setOpen(false)
                              void openBotsConversation({ employeeId: task.employeeId, chatId: task.chatId })
                            }}
                          >
                            <MessageSquare size={11} />
                            <span>{mt('Open Bots Chat', '去 Bots 对话')}</span>
                          </button>
                        )}
                        {(task.status === 'queued' || task.status === 'running') && (
                          <button
                            type="button"
                            className="mbb-task-btn"
                            onClick={() => void cancelTask(task.id)}
                          >
                            <Square size={10} />
                            <span>{mt('Cancel', '取消')}</span>
                          </button>
                        )}
                        {['completed', 'failed', 'cancelled'].includes(task.status) && (
                          <button
                            type="button"
                            className="mbb-task-btn"
                            onClick={() => void dismissTask(task.id)}
                          >
                            <X size={11} />
                            <span>{mt('Dismiss', '清除')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>,
          missionPortalRoot(),
        )}
    </div>
  )
}

export function MissionBotGlobalHost({ active = true }: { active?: boolean } = {}) {
  const [request, setRequest] = useState<MissionBotComposerRequest | null>(null)

  useEffect(() => {
    if (!active) setRequest(null)
  }, [active])

  useEffect(() => {
    const onOpen = (event: Event) => {
      if (!isMissionSurfaceActive(undefined, active)) return
      const detail = (event as CustomEvent<MissionBotComposerRequest>).detail
      if (!detail || !detail.source) return
      setRequest(detail)
    }
    window.addEventListener(OPEN_COMPOSER_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_COMPOSER_EVENT, onOpen)
  }, [active])

  if (!active || !request) return null
  return <MissionBotComposerPopover request={request} onClose={() => setRequest(null)} />
}
