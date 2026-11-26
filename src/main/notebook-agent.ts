import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { flattenBlocks, normalizeBlocks } from '../shared/mission-notebook/core/blocks'
import { plainText } from '../shared/mission-notebook/model'
import type { JsonBlock, Page, Property } from '../shared/mission-notebook/types'
import type { Delegation, PrincipalRef, RequestContext } from '../shared/management'
import {
  NOTEBOOK_AGENT_PRESETS,
  defaultNotebookWriteBackForAction,
  findNotebookAgentPreset,
  parseNotebookAgentReply,
  type NotebookAgentAction,
  type NotebookAgentApplyPayload,
  type NotebookAgentArtifacts,
  type NotebookAgentSource,
  type NotebookAgentSourceKind,
  type NotebookAgentStatus,
  type NotebookAgentTask,
  type NotebookAgentWriteBackSpec,
  type NotebookAgentWriteBackTarget,
} from '../shared/notebook-agent'
import { APP_HOME } from '../shared/protocol'
import { employeeReady, type Item } from '../shared/types'
import type { MessageVisualCard } from '../shared/visual-cards'
import { credentialActive } from './agent-access'
import { atomicJson, readJson } from './atomic-file'
import { canControl, delegationFor, isAppAdministrator, requestContext, withCaller } from './authorization'
import { catalog as chatCatalog } from './chat-group-store'
import { sendChatMessage } from './chat-groups'
import { emitCoreEvent } from './core-events'
import {
  directDelivery,
  dispatchDirectInput,
  prepareDirectInput,
  updateDirectInput,
  updateDirectVisualCard,
} from './direct-messages'
import { notebookAccess, notebookCall, notebookResources } from './mission-notebook'
import { parseDocument } from './mission-notebook/converter'
import {
  enqueueMessage,
  getLive,
  interrupt,
  isSessionQueueing,
  listLive,
  removeQueuedMessage,
  startSession,
} from './sessions'
import { readStore } from './store'

type SavedTask = NotebookAgentTask & {
  authority: RequestContext
  clientRequestId?: string
  fingerprint?: string
  visualCardId?: string
}

type StoreState = { version: 1; tasks: SavedTask[] }

const TASK_FILE = path.join(APP_HOME, 'notebook-agent-tasks.json')
const MAX_RETAINED_TASKS = 250

let cache: StoreState | undefined
let running = false
let broadcastFn: (channel: string, payload: unknown) => void = (channel, payload) => {
  emitCoreEvent({ channel, payload })
}
const applyingTasks = new Set<string>()
const pendingAutoWork = new Set<Promise<unknown>>()

const hashValue = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const samePrincipal = (a: PrincipalRef, b: PrincipalRef) =>
  a.kind === b.kind && (a.kind === 'operator' || (b.kind === 'agent' && a.employeeId === b.employeeId))

function isValidState(value: unknown): value is StoreState {
  const s = value as StoreState
  return !!s && s.version === 1 && Array.isArray(s.tasks)
}

function loadState(): StoreState {
  if (!cache) {
    cache = readJson<StoreState>(TASK_FILE, () => ({ version: 1, tasks: [] }), isValidState)
  }
  return cache
}

function publicTask(saved: SavedTask): NotebookAgentTask {
  const { authority: _a, clientRequestId: _k, fingerprint: _f, visualCardId: _v, ...rest } = saved
  return structuredClone(rest)
}

function saveState(changedTask?: SavedTask): void {
  const state = loadState()
  if (state.tasks.length > MAX_RETAINED_TASKS) {
    const active = state.tasks.filter(
      (t) => t.status === 'queued' || t.status === 'running' || t.status === 'awaiting_apply',
    )
    const settled = state.tasks
      .filter((t) => !active.includes(t))
      .slice(-Math.max(50, MAX_RETAINED_TASKS - active.length))
    state.tasks = [...settled, ...active].sort((a, b) => a.createdAt - b.createdAt)
  }
  atomicJson(TASK_FILE, state, true)
  broadcastFn('notebook:agent-changed', {
    ...(changedTask
      ? {
          taskId: changedTask.id,
          status: changedTask.status,
          action: changedTask.action,
          employeeId: changedTask.employeeId,
          chatId: changedTask.chatId,
          pageId: changedTask.appliedArtifacts?.pageId ?? changedTask.source.pageId,
          databaseId: changedTask.appliedArtifacts?.databaseId ?? changedTask.source.databaseId,
          task: publicTask(changedTask),
        }
      : {}),
  })
}

export function startNotebookAgentBridge(emit: (channel: string, payload: unknown) => void): void {
  broadcastFn = emit
  running = true
  const state = loadState()
  let recovered = false
  for (const task of state.tasks) {
    if (task.status === 'queued' || task.status === 'running') {
      task.status = 'failed'
      task.error = 'Core restarted before this Mission Agent task completed. Retry if needed.'
      task.updatedAt = Date.now()
      task.revision += 1
      recovered = true
    }
  }
  if (recovered) saveState()
}

export async function stopNotebookAgentBridge(): Promise<void> {
  running = false
  await Promise.allSettled([...pendingAutoWork])
}

function canViewTask(task: SavedTask, principal = requestContext().principal): boolean {
  if (isAppAdministrator(principal)) return true
  if (samePrincipal(task.createdBy, principal)) return true
  if (principal.kind === 'agent' && task.employeeId === principal.employeeId) return true
  if (principal.kind === 'agent' && task.chatId) {
    const group = chatCatalog().groups.find((g) => g.id === task.chatId)
    if (group?.memberIds.includes(principal.employeeId)) return true
  }
  return false
}

function canManageTask(task: SavedTask, principal = requestContext().principal): boolean {
  if (isAppAdministrator(principal)) return true
  if (samePrincipal(task.createdBy, principal)) return true
  if (task.employeeId && canControl(principal, task.employeeId)) return true
  return false
}

function canApplyTask(task: SavedTask, principal = requestContext().principal): boolean {
  if (isAppAdministrator(principal)) return true
  if (principal.kind === 'agent') {
    if (task.employeeId === principal.employeeId) return true
    if (task.chatId) {
      const group = chatCatalog().groups.find((g) => g.id === task.chatId)
      if (group?.memberIds.includes(principal.employeeId)) return true
    }
  }
  return samePrincipal(task.createdBy, principal)
}

function liveBusyEmployeeIds(): Set<string> {
  const busy = new Set<string>()
  for (const entry of listLive()) {
    const live = getLive(entry.id)
    if (live?.cardId && (live.currentTask || live.pendingMessages?.length)) busy.add(live.cardId)
  }
  return busy
}

function todayDateStamp(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function findBlockInTree(blocks: JsonBlock[] | undefined, blockId: string): JsonBlock | undefined {
  if (!Array.isArray(blocks)) return undefined
  for (const b of blocks) {
    if (b.id === blockId) return b
    if (b.children?.length) {
      const nested = findBlockInTree(b.children, blockId)
      if (nested) return nested
    }
  }
  return undefined
}

function describeActionLabel(action: NotebookAgentAction): string {
  const preset = findNotebookAgentPreset(action)
  return preset ? preset.labelZh : action
}

function targetStatusBadge(task: SavedTask): { text: string; tone: 'neutral' | 'accent' | 'good' | 'warn' | 'bad' } {
  if (task.status === 'queued') return { text: '排队中', tone: 'neutral' }
  if (task.status === 'running') return { text: '执行中', tone: 'accent' }
  if (task.status === 'awaiting_apply') return { text: '待确认写入', tone: 'warn' }
  if (task.status === 'cancelled') return { text: '已取消', tone: 'neutral' }
  if (task.status === 'failed') return { text: '执行失败', tone: 'bad' }
  const t = task.writeBack.target
  if (t === 'subpage-create' && task.appliedArtifacts?.createdPageId) return { text: '已创建子页面', tone: 'good' }
  if (t === 'database-rows') return { text: '已写入数据库', tone: 'good' }
  if (t === 'database-update') return { text: '已更新记录', tone: 'good' }
  if (t === 'checklist-sync') return { text: '已勾选待办', tone: 'good' }
  if (t === 'page-comment') return { text: '已写入评论', tone: 'good' }
  if (t === 'chat-only') return { text: '已完成', tone: 'good' }
  return { text: '已回写页面', tone: 'good' }
}

function buildMissionVisualCard(task: SavedTask): MessageVisualCard | undefined {
  const targetPageId =
    task.appliedArtifacts?.createdPageId ??
    task.appliedArtifacts?.pageId ??
    task.writeBack.pageId ??
    task.source.pageId ??
    task.writeBack.databaseId ??
    task.source.databaseId
  if (!targetPageId) return undefined

  const badge = targetStatusBadge(task)
  const title =
    task.appliedArtifacts?.createdPageTitle ||
    task.source.pageTitle ||
    task.source.databaseTitle ||
    'Mission 页面'
  const excerpt =
    task.source.selectedText ||
    task.source.todoText ||
    task.source.captureText ||
    task.prompt ||
    ''
  const blocks: MessageVisualCard['blocks'] = []
  if (excerpt.trim()) {
    blocks.push({
      kind: 'quote',
      text: excerpt.trim().slice(0, 320),
      meta: `${task.label} · ${task.source.kind}`,
    })
  }
  const artifactSummaryBits: string[] = []
  if (task.appliedArtifacts?.addedBlockCount) {
    artifactSummaryBits.push(`+${task.appliedArtifacts.addedBlockCount} 个内容块`)
  }
  if (task.appliedArtifacts?.updatedBlockIds?.length) {
    artifactSummaryBits.push(`更新 ${task.appliedArtifacts.updatedBlockIds.length} 个块`)
  }
  if (task.appliedArtifacts?.checkedBlockIds?.length) {
    artifactSummaryBits.push(`完成 ${task.appliedArtifacts.checkedBlockIds.length} 项待办`)
  }
  if (task.appliedArtifacts?.commentThreadId) {
    artifactSummaryBits.push('已附评论线程')
  }
  if (task.appliedArtifacts?.createdPageTitle) {
    artifactSummaryBits.push(`新建子页「${task.appliedArtifacts.createdPageTitle}」`)
  }
  if (task.appliedArtifacts?.createdRowIds?.length) {
    artifactSummaryBits.push(`新增 ${task.appliedArtifacts.createdRowIds.length} 条记录`)
  }
  if (task.appliedArtifacts?.updatedRowIds?.length) {
    artifactSummaryBits.push(`更新 ${task.appliedArtifacts.updatedRowIds.length} 条记录`)
  }
  if (artifactSummaryBits.length) {
    blocks.push({
      kind: 'callout',
      tone: 'good',
      text: artifactSummaryBits.join(' · '),
    })
  } else if (task.error) {
    blocks.push({
      kind: 'callout',
      tone: 'warn',
      text: task.error.slice(0, 260),
    })
  }

  const jumpBlockId =
    task.appliedArtifacts?.createdPageId
      ? undefined
      : task.appliedArtifacts?.blockIds?.[0] ?? task.writeBack.blockId ?? task.source.blockId

  return {
    id: task.visualCardId ?? `mvc_${task.id}`,
    kind: 'notebook-page',
    createdAt: task.createdAt,
    title,
    subtitle: `Mission ↔ Bots · ${task.label}`,
    badge: badge.text,
    badgeTone: badge.tone,
    source: {
      provider: 'mission-notebook',
      refId: task.id,
      capturedAt: Date.now(),
    },
    metrics: [
      { label: '写回方式', value: task.writeBack.target, tone: 'neutral' },
      ...(task.grantedResources.length
        ? [{ label: '范围授权', value: `${task.grantedResources.length} 项`, tone: 'accent' as const }]
        : []),
    ],
    blocks,
    jump: {
      kind: 'notebook-page',
      pageId: targetPageId,
      ...(jumpBlockId ? { blockId: jumpBlockId } : {}),
      label: task.appliedArtifacts?.createdPageId ? '打开 Mission 子页' : '回到 Mission 页面',
    },
  }
}

function updateLinkedChatCard(task: SavedTask): void {
  if (!task.employeeId || !task.directMessageId) return
  const card = buildMissionVisualCard(task)
  if (!card) return
  try {
    updateDirectVisualCard(task.employeeId, task.directMessageId, card.id, () => card)
  } catch {
    /* ignore if direct message was cleared */
  }
}

export async function notebookAgentPresets(args: {
  contextKind?: NotebookAgentSourceKind
  pageId?: string
  databaseId?: string
} = {}) {
  const ctx = requestContext()
  const principal = ctx.principal
  const admin = isAppAdministrator(principal)
  const store = readStore()
  const busy = liveBusyEmployeeIds()

  const targetResourceId = args.pageId || args.databaseId
  let accessGrants: Array<{ employeeId: string; resourceId: string; read: boolean; write: boolean; create: boolean }> = []
  if (targetResourceId && admin) {
    try {
      const acc = await notebookAccess({ resourceIds: [targetResourceId] })
      accessGrants = acc.grants
    } catch {
      /* target may not exist yet or caller cannot read access list */
    }
  }

  const readyCards = store.sessions
    .filter((card) => !card.deleting && employeeReady(card))
    .filter((card) => admin || canControl(principal, card.id) || (principal.kind === 'agent' && principal.employeeId === card.id))
    .sort((a, b) => {
      const aSec = a.managementRole === 'secretary' ? 0 : 1
      const bSec = b.managementRole === 'secretary' ? 0 : 1
      if (aSec !== bSec) return aSec - bSec
      return (a.title || a.id).localeCompare(b.title || b.id)
    })

  const employees = readyCards.map((card) => {
    const isSecretary = card.managementRole === 'secretary'
    const grant = targetResourceId
      ? accessGrants.find((g) => g.employeeId === card.id && g.resourceId === targetResourceId)
      : undefined
    return {
      id: card.id,
      title: card.title,
      role: card.role,
      managementRole: card.managementRole ?? 'employee',
      group: card.group,
      engine: card.engine,
      avatar: card.avatar,
      color: card.color,
      ready: true,
      busy: busy.has(card.id),
      hasPageAccess: isSecretary || Boolean(grant?.read),
      hasWriteAccess: isSecretary || Boolean(grant?.write),
    }
  })

  const groups = chatCatalog()
    .groups.filter((g) => !g.bot)
    .filter((g) => admin || (principal.kind === 'agent' && g.memberIds.includes(principal.employeeId)))
    .map((g) => ({
      id: g.id,
      name: g.name,
      memberIds: g.memberIds,
    }))

  const presets = args.contextKind
    ? NOTEBOOK_AGENT_PRESETS.filter((p) => p.contexts.includes(args.contextKind!))
    : NOTEBOOK_AGENT_PRESETS

  return {
    contextKind: args.contextKind ?? null,
    presets,
    employees,
    groups,
  }
}

export async function notebookAgentSyncContext(args: {
  source: NotebookAgentSource
  maxChars?: number
}) {
  const maxChars = Math.max(500, Math.min(64000, Number(args.maxChars) || 14000))
  const src = args.source
  const sections: string[] = []
  let resolvedPageTitle = src.pageTitle
  let resolvedDatabaseTitle = src.databaseTitle
  let columnsMeta: Array<{ id: string; name: string; type: string; options?: string[] }> = []

  if (src.pageId) {
    try {
      const mdRes = (await notebookCall('page.read-markdown', { pageId: src.pageId })) as {
        pageId: string
        title: string
        blockCount: number
        markdown: string
      }
      if (mdRes?.title) resolvedPageTitle = mdRes.title
      sections.push(`## Page: ${resolvedPageTitle || src.pageId} (id: ${src.pageId})`)
      if (mdRes?.markdown?.trim()) {
        sections.push(mdRes.markdown.trim().slice(0, Math.floor(maxChars * 0.55)))
      }
    } catch {
      try {
        const page = (await notebookCall('page.get', { pageId: src.pageId })) as Page
        if (page?.title) resolvedPageTitle = page.title
        sections.push(`## Page: ${resolvedPageTitle || src.pageId} (id: ${src.pageId})`)
        const text = plainText(page?.blocks || []).trim()
        if (text) sections.push(text.slice(0, Math.floor(maxChars * 0.55)))
      } catch {
        sections.push(`## Page ID: ${src.pageId}`)
      }
    }

    const blockIds = src.blockIds?.length ? src.blockIds : src.blockId ? [src.blockId] : []
    if (blockIds.length) {
      try {
        const page = (await notebookCall('page.get', { pageId: src.pageId })) as Page
        const lines: string[] = []
        for (const bid of blockIds.slice(0, 20)) {
          const blk = findBlockInTree(page?.blocks, bid)
          if (blk) {
            const text = plainText([blk]).trim()
            lines.push(`- [${blk.type} id=${bid}] ${text || '(empty)'}`)
          }
        }
        if (lines.length) {
          sections.push(`### Focused Block(s)\n${lines.join('\n')}`)
        }
      } catch {
        /* ignore if block lookup unavailable */
      }
    }
  }

  if (src.selectedText?.trim()) {
    sections.push(`### Selected Text\n${src.selectedText.trim().slice(0, 4000)}`)
  }
  if (src.todoText?.trim()) {
    sections.push(`### Delegated To-Do Item (blockId: ${src.blockId || 'n/a'})\n- [ ] ${src.todoText.trim()}`)
  }
  if (src.captureText?.trim()) {
    sections.push(`### Quick Capture Instruction\n${src.captureText.trim()}`)
  }

  if (src.databaseId) {
    try {
      const dbPage = (await notebookCall('database.get', { databaseId: src.databaseId })) as Page & { columns?: Property[] }
      if (dbPage?.title) resolvedDatabaseTitle = dbPage.title
      const cols = dbPage?.columns || dbPage?.database?.columns || []
      columnsMeta = cols.map((c: Property) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        ...(Array.isArray(c.options) ? { options: c.options } : {}),
      }))
      const schemaLines = columnsMeta.map(
        (c) => `- ${c.name} (id: ${c.id}, type: ${c.type}${c.options?.length ? `, options: [${c.options.join(', ')}]` : ''})`,
      )
      sections.push(
        `## Database: ${resolvedDatabaseTitle || src.databaseId} (id: ${src.databaseId})\n### Columns\n${schemaLines.join('\n') || '(default title column)'}`,
      )

      const records = (await notebookCall('record.list', { databaseId: src.databaseId })) as Page[]
      const rowSet = src.rowIds?.length ? new Set(src.rowIds) : null
      const relevantRows = (Array.isArray(records) ? records : [])
        .filter((r) => !rowSet || rowSet.has(r.id))
        .slice(0, 30)
      if (relevantRows.length) {
        const rowLines = relevantRows.map((r) => {
          const vals = Object.entries(r.values || {})
            .filter(([, v]) => v !== '' && v !== null && v !== undefined)
            .map(([k, v]) => {
              const col = columnsMeta.find((c) => c.id === k)
              return `${col?.name || k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`
            })
            .join(', ')
          return `- [rowId=${r.id}] ${r.title || 'Untitled'}${vals ? ` (${vals})` : ''}`
        })
        sections.push(
          `### ${rowSet ? 'Selected Database Rows' : 'Existing Database Rows'} (${relevantRows.length})\n${rowLines.join('\n')}`,
        )
      }
    } catch {
      sections.push(`## Database ID: ${src.databaseId}`)
    }
  }

  const textBundle = sections.join('\n\n').slice(0, maxChars)
  return {
    sourceKind: src.kind,
    page: src.pageId ? { id: src.pageId, title: resolvedPageTitle || src.pageId } : undefined,
    database: src.databaseId
      ? { id: src.databaseId, title: resolvedDatabaseTitle || src.databaseId, columns: columnsMeta }
      : undefined,
    textBundle,
    chars: textBundle.length,
  }
}

async function ensureDailyBriefPageForHomeCapture(): Promise<{ id: string; title: string }> {
  const stamp = todayDateStamp()
  try {
    const pages = (await notebookCall('page.list', {})) as Page[]
    if (Array.isArray(pages)) {
      const existing = pages.find(
        (p) =>
          !p.trashedAt &&
          !p.database &&
          typeof p.title === 'string' &&
          (p.title.startsWith(stamp) || p.title.includes(stamp)),
      )
      if (existing) return { id: existing.id, title: existing.title || `${stamp} · Daily Brief` }
    }
  } catch {
    /* create fresh page below */
  }
  const title = `${stamp} · 今日手记`
  const created = (await notebookCall('page.create', {
    title,
    color: 'white',
    icon: 'icon:Sun:yellow',
  })) as Page
  return { id: created.id, title: created.title || title }
}

async function ensureScopedNotebookAccess(
  employeeId: string,
  resourceIds: string[],
  needsWrite: boolean,
  needsCreate: boolean,
): Promise<string[]> {
  const uniqueIds = [...new Set(resourceIds.filter((id) => id && id !== '@root'))]
  if (!uniqueIds.length) return []
  const card = readStore().sessions.find((c) => !c.deleting && c.id === employeeId)
  if (!card || card.managementRole === 'secretary') return []

  const granted: string[] = []
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const current = await notebookAccess({ resourceIds: uniqueIds })
      const updates: Array<{ employeeId: string; resourceId: string; read: boolean; write: boolean; create: boolean }> = []
      for (const rid of uniqueIds) {
        const existing = current.grants.find((g) => g.employeeId === employeeId && g.resourceId === rid)
        const nextRead = true
        const nextWrite = Boolean(existing?.write || needsWrite)
        const nextCreate = Boolean(existing?.create || needsCreate)
        if (
          existing &&
          existing.read === nextRead &&
          existing.write === nextWrite &&
          existing.create === nextCreate
        ) {
          continue
        }
        updates.push({
          employeeId,
          resourceId: rid,
          read: nextRead,
          write: nextWrite,
          create: nextCreate,
        })
      }
      if (!updates.length) return []
      await notebookAccess({
        updates,
        expectedRevision: current.revision,
      })
      for (const u of updates) granted.push(u.resourceId)
      return granted
    } catch (error) {
      if (attempt === 0 && String((error as Error)?.message || '').includes('changed')) {
        continue
      }
      break
    }
  }
  return granted
}

function buildDispatchPrompt(task: SavedTask, contextBundle: string): { chatVisibleText: string; enginePrompt: string } {
  const preset = findNotebookAgentPreset(task.action)
  const targetLabel = task.source.pageTitle || task.source.databaseTitle || 'Mission'
  const userInstruction =
    task.prompt?.trim() ||
    task.source.captureText?.trim() ||
    preset?.defaultPromptZh ||
    '请完成此 Mission 笔记本联动任务。'

  const chatVisibleText = [
    `[Mission 联动 · ${task.label}] ${targetLabel}`,
    task.source.todoText ? `待办：${task.source.todoText.slice(0, 180)}` : '',
    task.source.selectedText ? `选区：「${task.source.selectedText.slice(0, 180)}」` : '',
    userInstruction,
  ]
    .filter(Boolean)
    .join('\n')

  const schemaHint = (() => {
    switch (task.writeBack.target) {
      case 'database-rows':
        return 'Return a JSON fenced block ```json {"summary":"...","rows":[{"title":"...","values":{"ColumnNameOrId":"..."},"markdown":"optional notes"}]} ``` (or clear Markdown list/table).'
      case 'database-update':
        return 'Return a JSON fenced block ```json {"summary":"...","rowUpdates":[{"pageId":"<rowId>","values":{"ColumnNameOrId":"..."},"note":"optional progress note"}]} ``` referencing the exact rowId values from context.'
      case 'subpage-create':
        return 'Return a JSON fenced block ```json {"summary":"...","subpage":{"title":"Child Page Title","markdown":"# Heading\\n\\n..."}} ``` (or clean Markdown starting with `# Title`).'
      case 'page-comment':
        return 'Return a concise, high-signal review comment (plain Markdown or ```json {"summary":"...","comment":"..."} ```).'
      case 'checklist-sync':
        return 'Execute the to-do and return ```json {"summary":"...","checkTodo":true,"todoNote":"Concrete outcome / verification"} ``` (or concise Markdown summary).'
      case 'block-replace':
      case 'block-insert-after':
      case 'page-append':
        return 'Return clean, ready-to-insert Markdown (or ```json {"summary":"...","markdown":"..."} ```). Do not wrap prose in unnecessary preamble.'
      default:
        return 'Reply directly in clear Markdown.'
    }
  })()

  const cliApplyHint =
    task.writeBack.target !== 'chat-only'
      ? `Optional direct write-back CLI: you may call \`agents notebook agent-apply --task-id ${task.id} --payload '<JSON>' --json\` yourself during this turn, OR simply return your structured reply and Core will ${task.writeBack.mode === 'manual' ? 'queue it for user confirmation' : 'automatically apply it to Mission Notebook'} when your turn finishes (zero duplicates).`
      : 'This is a chat-only consultation; do not modify the Mission page.'

  const enginePrompt = [
    `# Mission Notebook ↔ Bots Task (${task.id})`,
    `- Action: ${task.action} (${task.label})`,
    `- Source kind: ${task.source.kind}`,
    task.source.pageId ? `- Target pageId: ${task.source.pageId} (${task.source.pageTitle || ''})` : '',
    task.source.databaseId ? `- Target databaseId: ${task.source.databaseId} (${task.source.databaseTitle || ''})` : '',
    task.writeBack.blockId ? `- Target blockId: ${task.writeBack.blockId}` : '',
    task.writeBack.rowIds?.length ? `- Target rowIds: ${task.writeBack.rowIds.join(', ')}` : '',
    `- Write-back mode: ${task.writeBack.mode} / target: ${task.writeBack.target}`,
    '',
    '## User Request',
    userInstruction,
    '',
    '## Mission Context Snapshot',
    contextBundle || '(no additional context)',
    '',
    '## Output Contract',
    schemaHint,
    cliApplyHint,
  ]
    .filter((line) => line !== undefined)
    .join('\n')

  return { chatVisibleText, enginePrompt }
}

export async function notebookAgentDispatch(args: {
  action: NotebookAgentAction
  employeeId?: string
  chatId?: string
  prompt?: string
  source: NotebookAgentSource
  writeBack?: Partial<NotebookAgentWriteBackSpec>
  grantAccess?: boolean
  postToDirect?: boolean
  clientRequestId?: string
}): Promise<NotebookAgentTask> {
  const ctx = requestContext()
  const principal = ctx.principal
  const admin = isAppAdministrator(principal)

  if (!args.employeeId && !args.chatId) {
    throw Error('Provide either employeeId or chatId to dispatch a Mission Agent task')
  }
  if (args.employeeId && args.chatId) {
    throw Error('Provide either employeeId or chatId, not both')
  }

  const store = readStore()
  let employeeCard: (typeof store.sessions)[number] | undefined
  let chatGroup: ReturnType<typeof chatCatalog>['groups'][number] | undefined

  if (args.employeeId) {
    employeeCard = store.sessions.find((c) => !c.deleting && c.id === args.employeeId)
    if (!employeeCard) throw Error('Unknown employee: ' + args.employeeId)
    if (!employeeReady(employeeCard)) throw Error('Employee is not ready: ' + employeeCard.title)
    if (!admin && !canControl(principal, employeeCard.id) && !(principal.kind === 'agent' && principal.employeeId === employeeCard.id)) {
      throw Error('Forbidden: cannot dispatch Mission Agent task to employee ' + employeeCard.id)
    }
  } else if (args.chatId) {
    chatGroup = chatCatalog().groups.find((g) => g.id === args.chatId)
    if (!chatGroup) throw Error('Unknown group chat: ' + args.chatId)
    if (chatGroup.bot) throw Error('Cannot dispatch Mission Agent tasks to external bot groups')
    if (!admin && !(principal.kind === 'agent' && chatGroup.memberIds.includes(principal.employeeId))) {
      throw Error('Forbidden: caller is not a member of group ' + chatGroup.id)
    }
  }

  const fingerprint = hashValue({
    action: args.action,
    employeeId: args.employeeId,
    chatId: args.chatId,
    prompt: args.prompt ?? '',
    source: args.source,
    writeBack: args.writeBack ?? {},
  })

  if (args.clientRequestId) {
    const existing = loadState().tasks.find(
      (t) => t.clientRequestId === args.clientRequestId && samePrincipal(t.createdBy, principal),
    )
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw Error('clientRequestId already used with different Mission Agent task parameters')
      }
      return publicTask(existing)
    }
  }

  const preparedSource: NotebookAgentSource = structuredClone(args.source)
  const resolvedTarget =
    args.writeBack?.target ?? defaultNotebookWriteBackForAction(args.action, preparedSource.kind)
  const resolvedMode =
    args.writeBack?.mode ?? (resolvedTarget === 'chat-only' ? 'none' : 'auto')

  // If dispatching from Mission Home Quick Capture with write-back enabled and no pageId, bind to Today's Daily Brief
  if (
    preparedSource.kind === 'home-capture' &&
    !preparedSource.pageId &&
    resolvedTarget !== 'chat-only' &&
    admin
  ) {
    const daily = await ensureDailyBriefPageForHomeCapture()
    preparedSource.pageId = daily.id
    preparedSource.pageTitle = daily.title
  }

  // Verify caller can read referenced page/database before dispatching
  const checkReadIds = [preparedSource.pageId, preparedSource.databaseId].filter((v): v is string => Boolean(v))
  if (checkReadIds.length && !admin) {
    const { resources } = await notebookResources()
    for (const rid of checkReadIds) {
      if (!resources.some((r) => r.id === rid && r.rights?.read)) {
        throw Error('Forbidden: caller lacks Mission Notebook access to resource ' + rid)
      }
    }
  }

  const writeBack: NotebookAgentWriteBackSpec = {
    mode: resolvedMode,
    target: resolvedTarget,
    ...(args.writeBack?.pageId ?? preparedSource.pageId ? { pageId: args.writeBack?.pageId ?? preparedSource.pageId } : {}),
    ...(args.writeBack?.databaseId ?? preparedSource.databaseId
      ? { databaseId: args.writeBack?.databaseId ?? preparedSource.databaseId }
      : {}),
    ...(args.writeBack?.blockId ?? preparedSource.blockId
      ? { blockId: args.writeBack?.blockId ?? preparedSource.blockId }
      : {}),
    ...(args.writeBack?.blockIds?.length
      ? { blockIds: args.writeBack.blockIds }
      : preparedSource.blockIds?.length
        ? { blockIds: preparedSource.blockIds }
        : {}),
    ...(args.writeBack?.rowIds?.length
      ? { rowIds: args.writeBack.rowIds }
      : preparedSource.rowIds?.length
        ? { rowIds: preparedSource.rowIds }
        : {}),
    ...(args.writeBack?.parentPageId ? { parentPageId: args.writeBack.parentPageId } : {}),
    ...(args.writeBack?.sectionTitle ? { sectionTitle: args.writeBack.sectionTitle } : {}),
    ...(args.writeBack?.subpageTitle ? { subpageTitle: args.writeBack.subpageTitle } : {}),
  }

  // Explicit minimal scoped grant when User/Secretary dispatches to a non-Secretary employee
  let grantedResources: string[] = []
  if (employeeCard && args.grantAccess !== false && admin) {
    const resourceIdsToGrant = [
      writeBack.pageId,
      writeBack.databaseId,
      writeBack.parentPageId,
      preparedSource.pageId,
      preparedSource.databaseId,
    ].filter((id): id is string => Boolean(id && id !== '@root'))
    const needsWrite = writeBack.target !== 'chat-only'
    const needsCreate = writeBack.target === 'subpage-create' || writeBack.target === 'database-rows'
    if (resourceIdsToGrant.length) {
      grantedResources = await ensureScopedNotebookAccess(
        employeeCard.id,
        resourceIdsToGrant,
        needsWrite,
        needsCreate,
      )
    }
  }

  const synced = await notebookAgentSyncContext({ source: preparedSource, maxChars: 14000 })
  if (!preparedSource.pageTitle && synced.page?.title) preparedSource.pageTitle = synced.page.title
  if (!preparedSource.databaseTitle && synced.database?.title) preparedSource.databaseTitle = synced.database.title

  const now = Date.now()
  const task: SavedTask = {
    id: 'nat_' + randomUUID(),
    revision: 1,
    action: args.action,
    label: describeActionLabel(args.action),
    status: 'queued',
    ...(employeeCard
      ? {
          employeeId: employeeCard.id,
          employeeTitle: employeeCard.title,
          employeeAvatar: employeeCard.avatar,
          employeeColor: employeeCard.color,
          employeeEngine: employeeCard.engine,
          directConversation: 'employee:' + employeeCard.id,
        }
      : {}),
    ...(chatGroup ? { chatId: chatGroup.id, chatName: chatGroup.name } : {}),
    createdBy: principal,
    source: preparedSource,
    prompt: (args.prompt ?? preparedSource.captureText ?? '').trim(),
    writeBack,
    grantedResources,
    createdAt: now,
    updatedAt: now,
    authority: {
      principal: ctx.principal,
      requestId: ctx.requestId,
      credentialHash: ctx.credentialHash,
      clientId: ctx.clientId,
    },
    ...(args.clientRequestId ? { clientRequestId: args.clientRequestId, fingerprint } : {}),
  }

  const { chatVisibleText, enginePrompt } = buildDispatchPrompt(task, synced.textBundle)

  loadState().tasks.push(task)
  saveState(task)

  try {
    if (employeeCard) {
      let directEntryId: string | undefined
      if (args.postToDirect !== false && admin) {
        try {
          const entry = await prepareDirectInput(employeeCard.id, {
            text: chatVisibleText,
            clientMessageId: `notebook-agent:${task.id}`,
            initialDeliveryState: isSessionQueueing(employeeCard.id) ? 'queued' : 'preparing',
          })
          directEntryId = entry.id
          const visualCard = buildMissionVisualCard(task)
          if (visualCard) {
            task.visualCardId = visualCard.id
            updateDirectInput(employeeCard.id, entry.id, { visualCards: [visualCard] })
          }
          task.directMessageId = entry.id
        } catch {
          /* continue dispatching session even if direct ledger write is skipped */
        }
      }

      const delegation: Delegation = {
        ...delegationFor(employeeCard.id, ctx),
        notebookAgentTaskId: task.id,
      }
      const opened = await startSession({ cardId: employeeCard.id, delegation })
      const privateAttempt = directEntryId
        ? {
            directMessageId: directEntryId,
            queueId: undefined as string | undefined,
            queued(id: string) {
              this.queueId = id
              directDelivery(employeeCard!.id, directEntryId!, 'queued')
            },
            dispatching(id: string) {
              dispatchDirectInput(employeeCard!.id, directEntryId!, id)
            },
            accepted() {
              directDelivery(employeeCard!.id, directEntryId!, 'accepted')
            },
            failed(error: unknown) {
              directDelivery(employeeCard!.id, directEntryId!, 'failed', String((error as Error)?.message ?? error))
            },
            interrupted(reason?: string) {
              directDelivery(employeeCard!.id, directEntryId!, 'interrupted', reason)
            },
          }
        : undefined
      const queued = enqueueMessage(
        opened.sessionId,
        enginePrompt,
        [],
        delegation,
        undefined,
        undefined,
        undefined,
        undefined,
        [],
        privateAttempt,
        'messages',
      )
      task.sessionTaskId = queued.id
      task.updatedAt = Date.now()
      task.revision += 1
      saveState(task)
    } else if (chatGroup) {
      const sent = await sendChatMessage({
        id: chatGroup.id,
        text: `${chatVisibleText}\n\n${enginePrompt}`,
        mentions: 'all',
        clientMessageId: `notebook-agent:${task.id}`,
      })
      task.groupMessageId = sent.id
      task.status = 'running'
      task.startedAt = Date.now()
      task.updatedAt = Date.now()
      task.revision += 1
      saveState(task)
    }
  } catch (error) {
    task.status = 'failed'
    task.error = error instanceof Error ? error.message : String(error)
    task.updatedAt = Date.now()
    task.revision += 1
    saveState(task)
    updateLinkedChatCard(task)
    throw error
  }

  return publicTask(task)
}

export function notebookAgentTasks(args: {
  pageId?: string
  databaseId?: string
  employeeId?: string
  chatId?: string
  status?: NotebookAgentStatus | 'active' | 'all'
  includeDismissed?: boolean
  limit?: number
} = {}): NotebookAgentTask[] {
  const principal = requestContext().principal
  const limit = Math.max(1, Math.min(200, Number(args.limit) || 60))
  const list = loadState()
    .tasks.filter((t) => canViewTask(t, principal))
    .filter((t) => (args.includeDismissed ? true : !t.dismissed))
    .filter((t) => {
      if (args.pageId) {
        const matchesPage =
          t.source.pageId === args.pageId ||
          t.writeBack.pageId === args.pageId ||
          t.appliedArtifacts?.pageId === args.pageId ||
          t.appliedArtifacts?.createdPageId === args.pageId
        if (!matchesPage) return false
      }
      if (args.databaseId) {
        const matchesDb =
          t.source.databaseId === args.databaseId ||
          t.writeBack.databaseId === args.databaseId ||
          t.appliedArtifacts?.databaseId === args.databaseId
        if (!matchesDb) return false
      }
      if (args.employeeId && t.employeeId !== args.employeeId) return false
      if (args.chatId && t.chatId !== args.chatId) return false
      if (args.status && args.status !== 'all') {
        if (args.status === 'active') {
          if (!['queued', 'running', 'awaiting_apply'].includes(t.status)) return false
        } else if (t.status !== args.status) {
          return false
        }
      }
      return true
    })
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
    .map(publicTask)

  return list
}

export function notebookAgentGet(id: string): NotebookAgentTask {
  const task = loadState().tasks.find((t) => t.id === id)
  if (!task || !canViewTask(task)) throw Error('Unknown or unauthorized Mission Agent task: ' + id)
  return publicTask(task)
}

function mapValuesToColumns(
  rawValues: Record<string, unknown> | undefined,
  columns: Property[],
): Record<string, unknown> {
  if (!rawValues || typeof rawValues !== 'object') return {}
  const mapped: Record<string, unknown> = {}
  for (const [rawKey, rawVal] of Object.entries(rawValues)) {
    if (rawVal === undefined) continue
    const col = columns.find(
      (c) => c.id === rawKey || c.name.trim().toLowerCase() === rawKey.trim().toLowerCase(),
    )
    if (!col) continue
    if (
      col.type === 'formula' ||
      col.type === 'rollup' ||
      col.type === 'createdTime' ||
      col.type === 'editedTime' ||
      col.type === 'createdBy' ||
      col.type === 'editedBy' ||
      col.type === 'uniqueId'
    ) {
      continue
    }
    if (col.type === 'checkbox') {
      mapped[col.id] = rawVal === true || rawVal === 'true' || rawVal === 1 || rawVal === 'yes'
    } else if (col.type === 'number') {
      const n = Number(rawVal)
      if (Number.isFinite(n)) mapped[col.id] = n
    } else if (col.type === 'multiSelect') {
      mapped[col.id] = Array.isArray(rawVal)
        ? rawVal.map((v) => String(v).trim()).filter(Boolean)
        : String(rawVal)
            .split(/[,，]/)
            .map((v) => v.trim())
            .filter(Boolean)
    } else if ((col.type === 'select' || col.type === 'status') && Array.isArray(col.options) && col.options.length) {
      const str = String(rawVal).trim()
      const exact = col.options.find((opt) => opt.toLowerCase() === str.toLowerCase())
      mapped[col.id] = exact ?? str
    } else {
      mapped[col.id] = typeof rawVal === 'object' ? JSON.stringify(rawVal) : String(rawVal)
    }
  }
  return mapped
}

async function executeNotebookWriteBack(opts: {
  target: NotebookAgentWriteBackTarget
  action: NotebookAgentAction
  pageId?: string
  databaseId?: string
  blockId?: string
  blockIds?: string[]
  rowIds?: string[]
  parentPageId?: string
  sectionTitle?: string
  subpageTitle?: string
  employeeTitle?: string
  quote?: string
  payload: NotebookAgentApplyPayload
}): Promise<NotebookAgentArtifacts> {
  const { target, payload } = opts
  const artifacts: NotebookAgentArtifacts = {
    ...(opts.pageId ? { pageId: opts.pageId } : {}),
    ...(opts.databaseId ? { databaseId: opts.databaseId } : {}),
  }

  if (target === 'chat-only') {
    return artifacts
  }

  const authorLabel = opts.employeeTitle || 'AI Bot'

  if (target === 'page-comment') {
    const pageId = opts.pageId
    if (!pageId) throw Error('page-comment write-back requires pageId')
    const commentText = (payload.comment || payload.markdown || payload.summary || '').trim()
    if (!commentText) throw Error('Empty comment text for page-comment write-back')
    const created = (await notebookCall('comment.add', {
      pageId,
      text: commentText.slice(0, 8000),
      ...(opts.blockId ? { blockId: opts.blockId } : {}),
      ...(opts.quote ? { quote: opts.quote.slice(0, 500) } : {}),
      author: authorLabel,
    })) as { id?: string }
    artifacts.pageId = pageId
    if (created?.id) artifacts.commentThreadId = created.id
    return artifacts
  }

  if (target === 'subpage-create') {
    const parentId = opts.parentPageId || opts.pageId || opts.databaseId
    const subTitle =
      payload.subpage?.title?.trim() ||
      opts.subpageTitle?.trim() ||
      `${authorLabel} · AI 交付页`
    const subMarkdown = (payload.subpage?.markdown || payload.markdown || payload.summary || '').trim()
    if (!subMarkdown) throw Error('Empty markdown content for subpage-create write-back')
    const created = (await notebookCall('page.create', {
      title: subTitle.slice(0, 140),
      color: 'white',
      ...(parentId ? { parentId } : {}),
      icon: payload.subpage?.icon || 'icon:Sparkles:purple',
    })) as Page
    const written = (await notebookCall('page.write-markdown', {
      pageId: created.id,
      markdown: subMarkdown,
      mode: 'replace',
    })) as { addedBlockCount?: number; blockCount?: number }
    artifacts.createdPageId = created.id
    artifacts.createdPageTitle = created.title || subTitle
    artifacts.pageId = created.id
    artifacts.addedBlockCount = written?.blockCount ?? written?.addedBlockCount ?? 1
    return artifacts
  }

  if (target === 'database-rows') {
    const databaseId = opts.databaseId || opts.pageId
    if (!databaseId) throw Error('database-rows write-back requires databaseId')
    const rows = payload.rows?.length ? payload.rows : []
    if (!rows.length) throw Error('No rows parsed for database-rows write-back')
    const dbPage = (await notebookCall('database.get', { databaseId })) as Page & { columns?: Property[] }
    const columns = dbPage?.columns || dbPage?.database?.columns || []
    const createdRowIds: string[] = []
    for (const row of rows.slice(0, 25)) {
      const mappedValues = mapValuesToColumns(row.values, columns)
      const created = (await notebookCall('record.create', {
        databaseId,
        title: row.title.slice(0, 140),
        color: 'white',
        ...(Object.keys(mappedValues).length ? { values: mappedValues } : {}),
        ...(row.icon ? { icon: row.icon } : {}),
      })) as Page
      if (created?.id) {
        createdRowIds.push(created.id)
        if (row.markdown?.trim()) {
          try {
            await notebookCall('page.write-markdown', {
              pageId: created.id,
              markdown: row.markdown.trim(),
              mode: 'append',
            })
          } catch {
            /* keep created record even if optional note append fails */
          }
        }
      }
    }
    artifacts.databaseId = databaseId
    artifacts.pageId = databaseId
    artifacts.createdRowIds = createdRowIds
    return artifacts
  }

  if (target === 'database-update') {
    const databaseId = opts.databaseId || opts.pageId
    if (!databaseId) throw Error('database-update write-back requires databaseId')
    const updates = payload.rowUpdates?.length ? payload.rowUpdates : []
    if (!updates.length) throw Error('No row updates parsed for database-update write-back')
    const dbPage = (await notebookCall('database.get', { databaseId })) as Page & { columns?: Property[] }
    const columns = dbPage?.columns || dbPage?.database?.columns || []
    const updatedRowIds: string[] = []
    for (const u of updates.slice(0, 40)) {
      const mappedValues = mapValuesToColumns(u.values, columns)
      if (u.title || Object.keys(mappedValues).length) {
        await notebookCall('record.update', {
          pageId: u.pageId,
          ...(u.title ? { title: u.title } : {}),
          ...(Object.keys(mappedValues).length ? { values: mappedValues } : {}),
        })
      }
      if (u.note?.trim()) {
        await notebookCall('block.append', {
          pageId: u.pageId,
          type: 'callout',
          text: `${authorLabel}: ${u.note.trim().slice(0, 1500)}`,
          props: { emoji: 'icon:Sparkles:purple', backgroundColor: 'purple' },
        })
      }
      updatedRowIds.push(u.pageId)
    }
    artifacts.databaseId = databaseId
    artifacts.pageId = databaseId
    artifacts.updatedRowIds = updatedRowIds
    return artifacts
  }

  if (target === 'checklist-sync') {
    const pageId = opts.pageId
    if (!pageId) throw Error('checklist-sync write-back requires pageId')
    const targetBlockIds = opts.blockIds?.length ? opts.blockIds : opts.blockId ? [opts.blockId] : []
    const checkedBlockIds: string[] = []
    if (payload.checkTodo !== false) {
      for (const bid of targetBlockIds) {
        try {
          await notebookCall('block.update', {
            pageId,
            blockId: bid,
            props: { checked: true },
          })
          checkedBlockIds.push(bid)
        } catch {
          /* block may have been removed concurrently */
        }
      }
    }
    const noteText = (payload.todoNote || payload.summary || payload.markdown || '').trim()
    const appendedIds: string[] = []
    if (noteText) {
      const calloutText = `${authorLabel}: ${noteText.slice(0, 1800)}`
      try {
        const appended = (await notebookCall('block.append', {
          pageId,
          ...(targetBlockIds.length ? { afterId: targetBlockIds[targetBlockIds.length - 1] } : {}),
          type: 'callout',
          text: calloutText,
          props: { emoji: 'icon:CheckCircle2:green', backgroundColor: 'green' },
        })) as JsonBlock[]
        if (Array.isArray(appended)) {
          for (const b of appended) if (b?.id) appendedIds.push(b.id)
        }
      } catch {
        await notebookCall('page.write-markdown', {
          pageId,
          markdown: `> **${authorLabel}**: ${noteText}`,
          mode: 'append',
        })
      }
    }
    artifacts.pageId = pageId
    artifacts.checkedBlockIds = checkedBlockIds
    artifacts.blockIds = appendedIds
    artifacts.addedBlockCount = appendedIds.length
    return artifacts
  }

  if (target === 'block-insert-after') {
    const pageId = opts.pageId
    if (!pageId) throw Error('block-insert-after write-back requires pageId')
    const md = (payload.markdown || payload.summary || '').trim()
    if (!md) throw Error('Empty markdown for block-insert-after write-back')
    const parsedBlocks = normalizeBlocks(await parseDocument(md, 'md'), true)
    const afterId = opts.blockIds?.length ? opts.blockIds[opts.blockIds.length - 1] : opts.blockId
    let inserted: JsonBlock[] = []
    try {
      inserted = (await notebookCall('block.append', {
        pageId,
        ...(afterId ? { afterId } : {}),
        blocks: parsedBlocks,
      })) as JsonBlock[]
    } catch {
      // Fallback if afterId was deleted concurrently
      inserted = (await notebookCall('block.append', {
        pageId,
        blocks: parsedBlocks,
      })) as JsonBlock[]
    }
    artifacts.pageId = pageId
    artifacts.blockIds = Array.isArray(inserted) ? inserted.map((b) => b.id!).filter(Boolean) : []
    artifacts.addedBlockCount = flattenBlocks(parsedBlocks).length
    return artifacts
  }

  if (target === 'block-replace') {
    const pageId = opts.pageId
    const primaryBlockId = opts.blockId || opts.blockIds?.[0]
    if (!pageId) throw Error('block-replace write-back requires pageId')
    const md = (payload.markdown || payload.summary || '').trim()
    if (!md) throw Error('Empty markdown for block-replace write-back')
    const parsedBlocks = normalizeBlocks(await parseDocument(md, 'md'), true)
    if (primaryBlockId && parsedBlocks.length > 0) {
      const first = parsedBlocks[0]
      await notebookCall('block.update', {
        pageId,
        blockId: primaryBlockId,
        changes: {
          type: first.type,
          content: first.content,
          ...(first.props ? { props: first.props } : {}),
        },
      })
      const extra = parsedBlocks.slice(1)
      let appendedIds: string[] = []
      if (extra.length) {
        const inserted = (await notebookCall('block.append', {
          pageId,
          afterId: primaryBlockId,
          blocks: extra,
        })) as JsonBlock[]
        appendedIds = Array.isArray(inserted) ? inserted.map((b) => b.id!).filter(Boolean) : []
      }
      artifacts.pageId = pageId
      artifacts.updatedBlockIds = [primaryBlockId]
      artifacts.blockIds = [primaryBlockId, ...appendedIds]
      artifacts.addedBlockCount = extra.length
      return artifacts
    }
    const written = (await notebookCall('page.write-markdown', {
      pageId,
      markdown: md,
      mode: 'append',
    })) as { addedBlockCount?: number }
    artifacts.pageId = pageId
    artifacts.addedBlockCount = written?.addedBlockCount ?? 1
    return artifacts
  }

  // Default: page-append
  const pageId = opts.pageId
  if (!pageId) throw Error('page-append write-back requires pageId')
  const md = (payload.markdown || payload.summary || '').trim()
  if (!md) throw Error('Empty markdown for page-append write-back')
  const heading = opts.sectionTitle?.trim()
  const finalMarkdown = heading && !md.startsWith('#') ? `### ${heading}\n\n${md}` : md
  const written = (await notebookCall('page.write-markdown', {
    pageId,
    markdown: finalMarkdown,
    mode: 'append',
  })) as { addedBlockCount?: number }
  artifacts.pageId = pageId
  artifacts.addedBlockCount = written?.addedBlockCount ?? 1
  return artifacts
}

export async function notebookAgentApply(args: {
  taskId?: string
  pageId?: string
  databaseId?: string
  blockId?: string
  blockIds?: string[]
  rowIds?: string[]
  parentPageId?: string
  target?: NotebookAgentWriteBackTarget
  payload?: NotebookAgentApplyPayload
  replyText?: string
  force?: boolean
}): Promise<{ task?: NotebookAgentTask; artifacts: NotebookAgentArtifacts }> {
  const principal = requestContext().principal

  if (args.taskId) {
    const task = loadState().tasks.find((t) => t.id === args.taskId)
    if (!task || !canViewTask(task, principal)) {
      throw Error('Unknown or unauthorized Mission Agent task: ' + args.taskId)
    }
    if (!canApplyTask(task, principal)) {
      throw Error('Forbidden: only the user, Secretary, or assigned employee may apply this Mission Agent task')
    }
    if (task.appliedAt && !args.force) {
      return { task: publicTask(task), artifacts: task.appliedArtifacts ?? {} }
    }
    if (applyingTasks.has(task.id)) {
      throw Error('Mission Agent task write-back is already in progress: ' + task.id)
    }
    applyingTasks.add(task.id)
    try {
      const target = args.target ?? task.writeBack.target
      const effectiveReply = args.replyText ?? task.replyText ?? ''
      const payload =
        args.payload ??
        task.parsedPayload ??
        parseNotebookAgentReply(task.action, target, effectiveReply, {
          pageTitle: task.source.pageTitle,
          subpageTitle: task.writeBack.subpageTitle,
          rowIds: args.rowIds ?? task.writeBack.rowIds ?? task.source.rowIds,
        })

      const sectionTitle =
        task.writeBack.sectionTitle ??
        (target === 'page-append' ? `${task.label} · ${task.employeeTitle || 'AI'}` : undefined)

      const artifacts = await executeNotebookWriteBack({
        target,
        action: task.action,
        pageId: args.pageId ?? task.writeBack.pageId ?? task.source.pageId,
        databaseId: args.databaseId ?? task.writeBack.databaseId ?? task.source.databaseId,
        blockId: args.blockId ?? task.writeBack.blockId ?? task.source.blockId,
        blockIds: args.blockIds ?? task.writeBack.blockIds ?? task.source.blockIds,
        rowIds: args.rowIds ?? task.writeBack.rowIds ?? task.source.rowIds,
        parentPageId: args.parentPageId ?? task.writeBack.parentPageId,
        sectionTitle,
        subpageTitle: task.writeBack.subpageTitle,
        employeeTitle: task.employeeTitle,
        quote: task.source.selectedText || task.source.todoText,
        payload,
      })

      if (effectiveReply && !task.replyText) task.replyText = effectiveReply.slice(0, 48000)
      task.parsedPayload = payload
      task.appliedArtifacts = artifacts
      task.appliedBy = principal
      task.appliedAt = Date.now()
      task.completedAt ??= task.appliedAt
      task.status = 'completed'
      task.error = undefined
      task.updatedAt = task.appliedAt
      task.revision += 1
      saveState(task)
      updateLinkedChatCard(task)
      return { task: publicTask(task), artifacts }
    } finally {
      applyingTasks.delete(task.id)
    }
  }

  // Standalone CLI apply (no taskId)
  const target = args.target ?? (args.databaseId ? 'database-rows' : 'page-append')
  const payload =
    args.payload ??
    parseNotebookAgentReply('custom', target, args.replyText ?? '', {
      rowIds: args.rowIds,
    })
  const artifacts = await executeNotebookWriteBack({
    target,
    action: 'custom',
    pageId: args.pageId,
    databaseId: args.databaseId,
    blockId: args.blockId,
    blockIds: args.blockIds,
    rowIds: args.rowIds,
    parentPageId: args.parentPageId,
    payload,
  })
  return { artifacts }
}

export async function notebookAgentCancel(id: string): Promise<NotebookAgentTask> {
  const task = loadState().tasks.find((t) => t.id === id)
  if (!task || !canViewTask(task)) throw Error('Unknown or unauthorized Mission Agent task: ' + id)
  if (!canManageTask(task)) throw Error('Forbidden: cannot cancel this Mission Agent task')
  if (task.status === 'completed' || task.status === 'cancelled') return publicTask(task)

  if (task.employeeId && task.sessionTaskId) {
    const liveEntry = listLive()
      .map(({ id: sessionId }) => ({ sessionId, live: getLive(sessionId) }))
      .find((entry) => entry.live?.cardId === task.employeeId)
    if (liveEntry?.live) {
      if (liveEntry.live.currentTask?.delegation.notebookAgentTaskId === task.id) {
        try {
          await interrupt(liveEntry.sessionId, true)
        } catch {}
      } else if (liveEntry.live.pendingMessages?.some((m) => m.id === task.sessionTaskId)) {
        try {
          removeQueuedMessage(liveEntry.sessionId, task.sessionTaskId)
        } catch {}
      }
    }
  }

  task.status = 'cancelled'
  task.updatedAt = Date.now()
  task.revision += 1
  saveState(task)
  updateLinkedChatCard(task)
  return publicTask(task)
}

export function notebookAgentDismiss(id: string, remove = false): { id: string; dismissed: boolean; removed: boolean } {
  const state = loadState()
  const index = state.tasks.findIndex((t) => t.id === id)
  if (index < 0 || !canViewTask(state.tasks[index])) {
    throw Error('Unknown or unauthorized Mission Agent task: ' + id)
  }
  const task = state.tasks[index]
  if (!canManageTask(task)) throw Error('Forbidden: cannot dismiss this Mission Agent task')
  if (remove) {
    state.tasks.splice(index, 1)
    saveState()
    return { id, dismissed: true, removed: true }
  }
  task.dismissed = true
  task.updatedAt = Date.now()
  task.revision += 1
  saveState(task)
  return { id, dismissed: true, removed: false }
}

function extractTurnAssistantText(items: Item[]): string {
  const parts: string[] = []
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (item.role === 'user') break
    if (item.role !== 'assistant') continue
    const blockTexts: string[] = []
    for (const block of item.blocks) {
      if (block.kind === 'text' && block.text.trim()) {
        blockTexts.push(block.text.trim())
      }
    }
    if (blockTexts.length) parts.unshift(blockTexts.join('\n\n'))
  }
  return parts.join('\n\n').trim()
}

function findTrackedTask(employeeId: string, currentTask?: { delegation?: Delegation }): SavedTask | undefined {
  const taskId = currentTask?.delegation?.notebookAgentTaskId
  if (!taskId) return undefined
  const task = loadState().tasks.find((t) => t.id === taskId)
  if (!task || task.employeeId !== employeeId) return undefined
  return task
}

export function recordNotebookAgentStart(employeeId: string, currentTask?: { delegation?: Delegation }): void {
  const task = findTrackedTask(employeeId, currentTask)
  if (!task || task.status === 'completed' || task.status === 'cancelled') return
  task.status = 'running'
  task.startedAt ??= Date.now()
  task.updatedAt = Date.now()
  task.revision += 1
  saveState(task)
  updateLinkedChatCard(task)
}

export function recordNotebookAgentFailure(
  employeeId: string,
  currentTask: { delegation?: Delegation } | undefined,
  error: string,
): void {
  const task = findTrackedTask(employeeId, currentTask)
  if (!task || task.status === 'completed' || task.status === 'cancelled') return
  task.status = 'failed'
  task.error = error.slice(0, 2000)
  task.updatedAt = Date.now()
  task.revision += 1
  saveState(task)
  updateLinkedChatCard(task)
}

export function recordNotebookAgentTurnEnd(
  employeeId: string,
  currentTask: { delegation?: Delegation } | undefined,
  items: Item[],
): void {
  if (!running) return
  const task = findTrackedTask(employeeId, currentTask)
  if (!task || task.status === 'cancelled' || task.status === 'failed') return

  const replyText = extractTurnAssistantText(items)
  if (replyText) task.replyText = replyText.slice(0, 48000)

  // If the Bot already called `notebook.agent-apply` directly during its turn, we're cleanly done (zero duplicate!).
  if (task.appliedAt || task.status === 'completed') {
    task.completedAt ??= Date.now()
    task.updatedAt = Date.now()
    task.revision += 1
    saveState(task)
    updateLinkedChatCard(task)
    return
  }

  if (task.writeBack.mode === 'none' || task.writeBack.target === 'chat-only') {
    task.status = 'completed'
    task.completedAt = Date.now()
    task.updatedAt = Date.now()
    task.revision += 1
    saveState(task)
    updateLinkedChatCard(task)
    return
  }

  if (!replyText) {
    task.status = 'failed'
    task.error = 'The employee finished without returning text or calling notebook.agent-apply.'
    task.updatedAt = Date.now()
    task.revision += 1
    saveState(task)
    updateLinkedChatCard(task)
    return
  }

  const parsed = parseNotebookAgentReply(task.action, task.writeBack.target, replyText, {
    pageTitle: task.source.pageTitle,
    subpageTitle: task.writeBack.subpageTitle,
    rowIds: task.writeBack.rowIds ?? task.source.rowIds,
  })
  task.parsedPayload = parsed

  if (task.writeBack.mode === 'manual') {
    task.status = 'awaiting_apply'
    task.updatedAt = Date.now()
    task.revision += 1
    saveState(task)
    updateLinkedChatCard(task)
    return
  }

  const work = (async () => {
    try {
      const auth = task.authority
      if (
        auth.principal.kind === 'agent' &&
        auth.credentialHash &&
        !credentialActive(auth.principal.employeeId, auth.credentialHash)
      ) {
        throw Error('Original dispatcher credential was revoked before auto write-back')
      }
      await withCaller(auth, () =>
        notebookAgentApply({
          taskId: task.id,
          payload: parsed,
          replyText,
        }),
      )
    } catch (error) {
      task.status = 'awaiting_apply'
      task.error = 'Auto write-back paused: ' + (error instanceof Error ? error.message : String(error))
      task.updatedAt = Date.now()
      task.revision += 1
      saveState(task)
      updateLinkedChatCard(task)
    }
  })()

  pendingAutoWork.add(work)
  void work.finally(() => pendingAutoWork.delete(work))
}
