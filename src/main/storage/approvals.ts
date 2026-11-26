import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDomainId } from '../../shared/library-api'
import { APP_HOME } from '../../shared/protocol'
import type { StorageApprovalRequest, StorageCleanupMode } from '../../shared/storage-governance'
import type { MessageVisualCard } from '../../shared/visual-cards'
import { atomicJson, readJson } from '../atomic-file'
import { authorize, callerEmployee, isAppAdministrator, requestContext } from '../authorization'
import { updateGroupVisualCard } from '../chat-groups'
import { emitCoreEvent } from '../core-events'
import { updateDirectVisualCard } from '../direct-messages'
import { deliverVisualToConversation } from '../visual-capture'
import { assertNotOtherEmployeePath, domainRootForPath, formatBytes, insideOrEqual, resolveSafePath } from './guard'
import { collectCleanupCandidates, executeCandidatesCleanup } from './scanner'

type StoredApprovalRequest = StorageApprovalRequest & { paths?: string[] }

export type StorageApprovalState = {
  version: 1
  requests: StoredApprovalRequest[]
  directoryGrants: Array<{
    id: string
    domain: LibraryDomainId
    targetPath: string
    executorEmployeeId?: string
    grantedAt: number
    requestId: string
  }>
}


const approvalsFile = () => path.join(APP_HOME, 'storage-approvals.json')

export function readApprovals(): StorageApprovalState {
  return readJson<StorageApprovalState>(
    approvalsFile(),
    () => ({ version: 1, requests: [], directoryGrants: [] }),
    (v) => (v as StorageApprovalState)?.version === 1 && Array.isArray((v as StorageApprovalState)?.requests),
  )
}

export function saveApprovals(state: StorageApprovalState): void {
  atomicJson(approvalsFile(), state, true)
  emitCoreEvent({ channel: 'storage:changed', payload: { at: Date.now() } })
}


export function findMatchingApproval(
  state: StorageApprovalState,
  options: { approvalId?: string; domain: LibraryDomainId; targetPath: string; actorEmployeeId?: string },
): { request?: StorageApprovalRequest; grant?: StorageApprovalState['directoryGrants'][number] } {
  const canonical = fs.existsSync(options.targetPath) ? fs.realpathSync(options.targetPath) : path.resolve(options.targetPath)
  if (options.approvalId) {
    const req = state.requests.find((r) => r.id === options.approvalId && r.status === 'approved')
    if (req) {
      const reqPath = fs.existsSync(req.targetPath) ? fs.realpathSync(req.targetPath) : path.resolve(req.targetPath)
      const executorOk = !req.executorEmployeeId || !options.actorEmployeeId || req.executorEmployeeId === options.actorEmployeeId
      if (req.domain === options.domain && insideOrEqual(reqPath, canonical) && executorOk) return { request: req }
    }
  }
  const grant = state.directoryGrants.find((g) => {
    const gp = fs.existsSync(g.targetPath) ? fs.realpathSync(g.targetPath) : path.resolve(g.targetPath)
    const executorOk = !g.executorEmployeeId || !options.actorEmployeeId || g.executorEmployeeId === options.actorEmployeeId
    return g.domain === options.domain && insideOrEqual(gp, canonical) && executorOk
  })
  return grant ? { grant } : {}
}

export function buildApprovalCard(req: StorageApprovalRequest): MessageVisualCard {
  const statusMap: Record<StorageApprovalRequest['status'], { badge: string; tone: MessageVisualCard['badgeTone'] }> = {
    pending: { badge: '待用户授权', tone: 'warn' },
    approved: { badge: '用户已批准', tone: 'good' },
    denied: { badge: '已拒绝', tone: 'bad' },
    executed: { badge: `已清理 · 释放 ${formatBytes(req.execution?.freedBytes ?? req.preview.totalBytes)}`, tone: 'good' },
    expired: { badge: '已过期', tone: 'neutral' },
  }
  const st = statusMap[req.status]
  return {
    id: req.cardId ?? 'vc_' + crypto.randomUUID(),
    kind: 'storage-approval',
    title: req.mode === 'empty-dir' ? '敏感目录清空授权申请' : '空间清理授权申请',
    subtitle: `${req.domain} · ${req.targetPath}`,
    icon: '🧹',
    badge: st.badge,
    badgeTone: st.tone,
    summary: req.reason || `预计处理 ${req.preview.fileCount} 个文件，释放约 ${formatBytes(req.preview.totalBytes)}（${req.recoverable ? '可从回收区恢复' : '永久删除'}）。`,
    metrics: [
      { label: '所属存储域', value: req.domain, tone: 'accent' },
      { label: '待清理文件', value: `${req.preview.fileCount} 项` },
      { label: '预计释放', value: formatBytes(req.preview.totalBytes), tone: 'warn' },
      { label: '恢复机制', value: req.recoverable ? '移入可恢复回收区' : '直接删除', tone: req.recoverable ? 'good' : 'bad' },
    ],
    blocks: [
      ...(req.preview.categories.length
        ? [
            {
              kind: 'bars' as const,
              title: '待清理构成分布',
              items: req.preview.categories.slice(0, 5).map((cat) => ({
                label: cat.kind,
                value: cat.bytes,
                display: `${formatBytes(cat.bytes)} (${cat.count})`,
                ratio: req.preview.totalBytes > 0 ? cat.bytes / req.preview.totalBytes : 0,
              })),
            },
          ]
        : []),
      ...(req.preview.samplePaths.length
        ? [{ kind: 'paragraph' as const, text: `样本条目：${req.preview.samplePaths.slice(0, 6).join('、')}` }]
        : []),
    ],
    approval: {
      requestId: req.id,
      domain: req.domain,
      targetPath: req.targetPath,
      fileCount: req.preview.fileCount,
      bytes: req.preview.totalBytes,
      recoverable: req.recoverable,
      mode: req.mode,
      status: req.status,
      freedBytes: req.execution?.freedBytes,
      removedFiles: req.execution?.removedFiles,
    },
    source: { provider: 'storage', refId: req.id, capturedAt: req.createdAt },
    createdAt: req.createdAt,
  }
}

export function syncApprovalCardInChat(req: StorageApprovalRequest): void {
  if (!req.conversation || !req.messageId || !req.cardId) return
  const updatedCard = buildApprovalCard(req)
  if (req.conversation.startsWith('employee:')) {
    updateDirectVisualCard(req.conversation.slice('employee:'.length), req.messageId, req.cardId, () => updatedCard)
  } else if (req.conversation.startsWith('group:')) {
    updateGroupVisualCard(req.conversation.slice('group:'.length), req.messageId, req.cardId, () => updatedCard)
  }
}


export async function storageRequestClean(args: {
  domain: LibraryDomainId
  targetPath: string
  mode?: StorageCleanupMode
  paths?: string[]
  recoverable?: boolean
  executorEmployeeId?: string
  hostId?: string
  reason?: string
  conversation?: string
}) {
  authorize('storage.request-clean', args)
  const principal = requestContext().principal
  const admin = isAppAdministrator(principal)
  const caller = callerEmployee(principal)

  if (!admin && caller) {
    // IRON SECURITY LAW: Employee can NEVER request cleanup of another employee's workspace!
    if (args.executorEmployeeId && args.executorEmployeeId !== caller.id) {
      throw Error('Forbidden: employees cannot request cleanup for another employee')
    }
    assertNotOtherEmployeePath(args.targetPath, caller.id)
    if (args.domain === 'privateChats' || args.domain === 'reader' || args.domain === 'notebook') {
      throw Error('Forbidden: employees cannot request cleanup of ' + args.domain)
    }
  }

  // Even Secretary/User cannot set executorEmployeeId = A when targetPath belongs to employee B!
  if (args.executorEmployeeId && args.domain === 'employees') {
    assertNotOtherEmployeePath(args.targetPath, args.executorEmployeeId)
  }

  const mode: StorageCleanupMode = args.mode ?? 'empty-dir'
  const recoverable = args.recoverable !== false
  const root = domainRootForPath(args.domain, args.targetPath)
  const resolvedTarget = resolveSafePath(root, path.isAbsolute(args.targetPath) ? args.targetPath : args.targetPath)
  const rel = path.relative(fs.realpathSync(root), resolvedTarget)
  const { preview } = collectCleanupCandidates(root, mode, args.paths, rel || undefined)

  const now = Date.now()
  const request: StoredApprovalRequest = {
    id: 'scl_' + crypto.randomUUID(),
    revision: 1,
    createdAt: now,
    updatedAt: now,
    status: 'pending',
    requestedBy: principal,
    ...(args.executorEmployeeId ? { executorEmployeeId: args.executorEmployeeId } : {}),
    domain: args.domain,
    targetPath: resolvedTarget,
    ...(rel ? { relativePath: rel } : {}),
    mode,
    ...(args.paths?.length ? { paths: [...args.paths] } : {}),
    recoverable,
    reason: args.reason?.trim() || undefined,
    conversation: args.conversation,
    preview,
  }

  if (args.conversation) {
    const card = buildApprovalCard(request)
    request.cardId = card.id
    const delivered = await deliverVisualToConversation(args.conversation, {
      text: '',
      visualCards: [card],
    })
    request.messageId = delivered.messageId
  }

  const state = readApprovals()
  state.requests.unshift(request)
  state.requests = state.requests.slice(0, 200)
  saveApprovals(state)
  return { request }
}

export function listStorageApprovals(args: { status?: string; limit?: number } = {}) {
  authorize('storage.approvals', args)
  const principal = requestContext().principal
  const admin = isAppAdministrator(principal)
  const caller = callerEmployee(principal)
  const state = readApprovals()
  let list = state.requests
  if (!admin && caller) {
    list = list.filter(
      (r) =>
        (r.requestedBy.kind === 'agent' && r.requestedBy.employeeId === caller.id) ||
        r.executorEmployeeId === caller.id,
    )
  }
  if (args.status && args.status !== 'all') {
    list = list.filter((r) => r.status === args.status)
  }
  return {
    requests: list.slice(0, args.limit ?? 50),
    directoryGrants: admin
      ? state.directoryGrants
      : state.directoryGrants.filter((g) => !g.executorEmployeeId || g.executorEmployeeId === caller?.id),
  }
}

export function approveStorageClean(args: {
  requestId: string
  decision: 'approve' | 'deny'
  grantScope?: 'once' | 'directory'
  note?: string
  expectedRevision?: number
  executeNow?: boolean
}) {
  authorize('storage.approve', args)
  if (requestContext().principal.kind !== 'operator') {
    throw Error('Only the real user may approve or deny sensitive storage cleanup requests; Secretary cannot impersonate the user')
  }
  const state = readApprovals()
  const req = state.requests.find((r) => r.id === args.requestId)
  if (!req) throw Error('Unknown storage approval request: ' + args.requestId)
  if (req.status !== 'pending') throw Error(`Storage cleanup request is already ${req.status}`)
  if (args.expectedRevision !== undefined && args.expectedRevision !== req.revision) {
    throw Error('Storage approval request revision conflict; reload before deciding')
  }

  const now = Date.now()
  req.status = args.decision === 'approve' ? 'approved' : 'denied'
  req.grantScope = args.decision === 'approve' ? args.grantScope ?? 'once' : undefined
  req.decision = { by: 'user', at: now, decision: args.decision, grantScope: req.grantScope, note: args.note }
  req.revision++
  req.updatedAt = now

  if (args.decision === 'approve' && req.grantScope === 'directory') {
    state.directoryGrants.push({
      id: 'sgr_' + crypto.randomUUID(),
      domain: req.domain,
      targetPath: req.targetPath,
      executorEmployeeId: req.executorEmployeeId,
      grantedAt: now,
      requestId: req.id,
    })
  }
  saveApprovals(state)
  syncApprovalCardInChat(req)

  if (args.decision === 'approve' && args.executeNow) {
    return executeStorageClean({ requestId: req.id, dryRun: false })
  }
  return { request: req }
}

export function executeStorageClean(args: { requestId: string; dryRun?: boolean }) {
  authorize('storage.execute-clean', args)
  const state = readApprovals()
  const req = state.requests.find((r) => r.id === args.requestId)
  if (!req) throw Error('Unknown storage cleanup request: ' + args.requestId)
  if (req.status !== 'approved') {
    throw Object.assign(
      Error(`Storage cleanup request must be explicitly approved by the user before execution (current status: ${req.status})`),
      { code: 'STORAGE_APPROVAL_REQUIRED' },
    )
  }

  const root = domainRootForPath(req.domain, req.targetPath)
  const rel = path.relative(fs.realpathSync(root), req.targetPath)
  const { candidates, preview } = collectCleanupCandidates(root, req.mode, req.paths, rel || undefined)
  if (args.dryRun) return { dryRun: true, request: req, preview }

  const exec = executeCandidatesCleanup(root, req.domain, candidates, {
    recoverable: req.recoverable,
    ownerEmployeeId: req.executorEmployeeId,
  })
  req.status = 'executed'
  req.revision++
  req.updatedAt = Date.now()
  req.execution = { at: Date.now(), by: requestContext().principal, ...exec }
  saveApprovals(state)
  syncApprovalCardInChat(req)
  return { executed: true, request: req, ...exec }
}

