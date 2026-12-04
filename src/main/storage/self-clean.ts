import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDomainId } from '../../shared/library-api'
import type { StorageCleanupMode } from '../../shared/storage-governance'
import { approvalsFor } from '../approvals'
import { authorize, callerEmployee, canControl, delegationFor, isAppAdministrator, requestContext } from '../authorization'
import { catalog as chatCatalog } from '../chat-group-store'
import { groupMediaRoot } from '../chat-groups'
import { cloudHostTarget, listCloudHosts } from '../cloud-hosts'
import { hostRights } from '../host-access'
import { enqueueMessage, findLiveByCardId, queuedMessages, sessionSnapshot } from '../sessions'
import { sharedDirectory } from '../shared-directory'
import { readStore } from '../store'
import { listTerminals } from '../terminals'
import { executeRemote } from '../tunnel'
import { findMatchingApproval, readApprovals, saveApprovals, storageRequestClean, syncApprovalCardInChat } from './approvals'
import { assertNotOtherEmployeePath, formatBytes, localGroupStorageRoot, requireWorkspaceRoot, resolveSafePath } from './guard'
import { collectCleanupCandidates, executeCandidatesCleanup, reconcileRestoredStoragePath, trashBaseDir, type TrashManifest, walkStorageTree } from './scanner'

export function storageMyUsage(args: {
  scope?: 'workspace' | 'authorized-shared' | 'all'
  groupId?: string
  top?: number
  includeDuplicates?: boolean
} = {}) {
  authorize('storage.my-usage', args)
  const caller = callerEmployee()
  if (!caller) {
    throw Error('storage.my-usage is bound to an authenticated employee; user/Secretary should use storage.scan')
  }
  const store = readStore()
  const scope = args.scope ?? 'workspace'
  const top = args.top ?? 12
  const ownRoot = requireWorkspaceRoot(store, caller)
  const workspaceReport =
    scope === 'workspace' || scope === 'all'
      ? walkStorageTree(ownRoot, { top, includeDuplicates: args.includeDuplicates !== false })
      : null

  const authorizedShared: Array<{ scope: string; id: string; name: string; report: ReturnType<typeof walkStorageTree> }> = []
  if (scope === 'authorized-shared' || scope === 'all') {
    const groups = chatCatalog().groups.filter((g) => !g.bot && g.memberIds.includes(caller.id) && (!args.groupId || g.id === args.groupId))
    for (const g of groups.slice(0, 8)) {
      try {
        const root = localGroupStorageRoot(g) ?? groupMediaRoot(g.id)
        authorizedShared.push({
          scope: 'group',
          id: g.id,
          name: g.name,
          report: walkStorageTree(root, { top: Math.min(8, top), includeDuplicates: false }),
        })
      } catch {}
    }
    const grants = readApprovals().directoryGrants.filter((g) => g.domain === 'shared' && (!g.executorEmployeeId || g.executorEmployeeId === caller.id))
    if (grants.length) {
      authorizedShared.push({
        scope: 'shared',
        id: 'shared',
        name: 'Shared Workspace',
        report: walkStorageTree(sharedDirectory(), { top: Math.min(8, top), includeDuplicates: false }),
      })
    }
  }

  return {
    employeeId: caller.id,
    employeeTitle: caller.title,
    boundWorkspaceRoot: ownRoot,
    crossEmployeeIsolated: true,
    workspace: workspaceReport,
    authorizedShared,
    generatedAt: Date.now(),
  }
}

export async function storageMyClean(args: {
  scope?: 'workspace' | 'group' | 'shared'
  groupId?: string
  mode?: StorageCleanupMode
  paths?: string[]
  relativeDir?: string
  dryRun?: boolean
  recoverable?: boolean
  approvalId?: string
  reason?: string
  conversation?: string
} = {}) {
  authorize('storage.my-clean', args)
  const caller = callerEmployee()
  if (!caller) {
    throw Error('storage.my-clean is bound to an authenticated employee; user/Secretary should use storage.request-clean / storage.execute-clean')
  }
  const store = readStore()
  const scope = args.scope ?? 'workspace'
  const mode: StorageCleanupMode = args.mode ?? 'cache'
  const dryRun = args.dryRun !== false
  const recoverable = args.recoverable !== false

  let root: string
  let domain: LibraryDomainId
  if (scope === 'workspace') {
    root = requireWorkspaceRoot(store, caller)
    domain = 'employees'
  } else if (scope === 'group') {
    if (!args.groupId) throw Error('scope=group requires groupId')
    const grp = chatCatalog().groups.find((g) => g.id === args.groupId && g.memberIds.includes(caller.id))
    if (!grp) throw Error('Forbidden: you are not a member of group ' + args.groupId)
    root = localGroupStorageRoot(grp) ?? groupMediaRoot(grp.id)
    domain = 'groupsAndChannels'
  } else {
    root = sharedDirectory()
    domain = 'shared'
  }

  // Canonical traversal + symlink escape + cross-employee check
  const { targetDir, candidates, preview } = collectCleanupCandidates(root, mode, args.paths, args.relativeDir)
  assertNotOtherEmployeePath(targetDir, caller.id)

  if (dryRun) {
    return {
      dryRun: true,
      employeeId: caller.id,
      scope,
      domain,
      targetPath: targetDir,
      mode,
      recoverable,
      preview,
      requiresApproval: !(scope === 'workspace' && mode === 'cache'),
    }
  }

  // Grading gate:
  // - Safe build/temp cache cleanup inside caller's OWN workspace -> allowed directly!
  // - Emptying a directory, targeting non-cache items in shared/group, or any non-cache cleanup -> requires REAL USER approval!
  const needsApproval = !(scope === 'workspace' && mode === 'cache')
  if (needsApproval) {
    const state = readApprovals()
    const match = findMatchingApproval(state, {
      approvalId: args.approvalId,
      domain,
      targetPath: targetDir,
      actorEmployeeId: caller.id,
    })
    if (!match.request && !match.grant) {
      const pending = await storageRequestClean({
        domain,
        targetPath: targetDir,
        mode,
        paths: args.paths,
        recoverable,
        executorEmployeeId: caller.id,
        reason: args.reason || `${caller.title} 申请清理目录 (${formatBytes(preview.totalBytes)})`,
        conversation: args.conversation ?? `employee:${caller.id}`,
      })
      return {
        status: 'authorization_required',
        requiresApproval: true,
        requestId: pending.request.id,
        message: '该目录清理属于敏感空间操作，已向用户发送可视化授权确认卡片，请等待用户明确批准后再执行。',
        request: pending.request,
      }
    }
    const exec = executeCandidatesCleanup(root, domain, candidates, { recoverable, ownerEmployeeId: caller.id })
    if (match.request) {
      match.request.status = 'executed'
      match.request.revision++
      match.request.updatedAt = Date.now()
      match.request.execution = { at: Date.now(), by: requestContext().principal, ...exec }
      saveApprovals(state)
      syncApprovalCardInChat(match.request)
    }
    return {
      status: 'cleaned',
      employeeId: caller.id,
      scope,
      domain,
      targetPath: targetDir,
      recoverable,
      ...exec,
    }
  }

  const exec = executeCandidatesCleanup(root, domain, candidates, { recoverable, ownerEmployeeId: caller.id })
  return {
    status: 'cleaned',
    employeeId: caller.id,
    scope,
    domain,
    targetPath: targetDir,
    mode,
    recoverable,
    ...exec,
  }
}

export function storageRestore(args: { trashId: string }) {
  authorize('storage.restore', args)
  const principal = requestContext().principal
  const admin = isAppAdministrator(principal)
  const caller = callerEmployee(principal)
  const safeId = args.trashId.trim()
  if (!/^trash_[a-f0-9-]{36}$/i.test(safeId)) throw Error('Invalid trashId')
  const batchDir = path.join(trashBaseDir(), safeId)
  const manifestPath = path.join(batchDir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) throw Error('Unknown or already restored trashId: ' + safeId)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as TrashManifest
  if (!admin && (!caller || manifest.ownerEmployeeId !== caller.id)) {
    throw Error('Forbidden: you may only restore your own workspace trash batches')
  }
  const restored: string[] = []
  const skipped: Array<{ path: string; reason: string }> = []
  for (const item of manifest.items) {
    const src = path.join(batchDir, 'items', item.trashedRel)
    if (!fs.existsSync(src)) continue
    if (fs.existsSync(item.originalPath)) {
      skipped.push({ path: item.originalPath, reason: 'A newer file already exists at the original path' })
      continue
    }
    fs.mkdirSync(path.dirname(item.originalPath), { recursive: true })
    try {
      fs.renameSync(src, item.originalPath)
    } catch {
      fs.cpSync(src, item.originalPath, { recursive: true })
      fs.rmSync(src, { recursive: true, force: true })
    }
    reconcileRestoredStoragePath(item.originalPath)
    restored.push(item.originalPath)
  }
  if (!skipped.length) fs.rmSync(batchDir, { recursive: true, force: true })
  return { restored: true, trashId: safeId, restoredCount: restored.length, restoredPaths: restored, skipped }
}

export async function workspaceHealth(args: { includeHosts?: boolean } = {}) {
  authorize('workspace.health', args)
  const caller = callerEmployee()
  if (!caller) throw Error('workspace.health is bound to an authenticated employee')
  const store = readStore()
  const root = requireWorkspaceRoot(store, caller)
  let disk: { freeBytes: number; totalBytes: number; availableBytes: number } | null = null
  try {
    const st = fs.statfsSync(root)
    disk = {
      totalBytes: Number(st.blocks) * Number(st.bsize),
      freeBytes: Number(st.bfree) * Number(st.bsize),
      availableBytes: Number(st.bavail) * Number(st.bsize),
    }
  } catch {}
  const usage = walkStorageTree(root, { top: 8, includeDuplicates: false })
  const liveMatch = findLiveByCardId(caller.id)
  const liveSessionId = liveMatch?.id
  let snapshot: ReturnType<typeof sessionSnapshot> | undefined
  if (liveSessionId) {
    try {
      snapshot = sessionSnapshot(liveSessionId, true, store)
    } catch {}
  }
  const terminals = listTerminals(caller.id)
  const queue = !liveSessionId
    ? []
    : (() => {
        try {
          return queuedMessages(liveSessionId)
        } catch {
          return []
        }
      })()
  const pendingApprovals = liveSessionId ? approvalsFor(liveSessionId) : []
  const isBusy = Boolean(snapshot?.busy || liveMatch?.session.running)
  const isAcknowledging = Boolean(snapshot?.acknowledging || liveMatch?.session.acknowledging)
  const liveActivity =
    snapshot?.activity ||
    ((isBusy || isAcknowledging) && snapshot?.activityPreview
      ? snapshot.activityPreview.kind === 'tool' && snapshot.activityPreview.tool
        ? `${snapshot.activityPreview.tool}: ${snapshot.activityPreview.text}`.slice(0, 120)
        : snapshot.activityPreview.text.slice(0, 120)
      : null)

  const authorizedHosts: Array<{ hostId: string; name: string; remoteFreeBytes?: number; error?: string }> = []
  if (args.includeHosts) {
    for (const host of listCloudHosts()) {
      if (!hostRights(host.id, requestContext().principal).read) continue
      const entry: { hostId: string; name: string; remoteFreeBytes?: number; error?: string } = { hostId: host.id, name: host.name }
      try {
        const res = await executeRemote(cloudHostTarget(host.id), 'df -k . | tail -n 1', 8)
        const cols = String(res?.stdout ?? '').trim().split(/\s+/)
        if (cols.length >= 4 && Number.isFinite(Number(cols[3]))) entry.remoteFreeBytes = Number(cols[3]) * 1024
      } catch (err) {
        entry.error = (err as Error).message
      }
      authorizedHosts.push(entry)
    }
  }

  return {
    employeeId: caller.id,
    title: caller.title,
    workspaceRoot: root,
    workspaceBytes: usage.totalBytes,
    workspaceFiles: usage.fileCount,
    reclaimableCacheBytes: usage.reclaimableCacheBytes,
    topDirectories: usage.topDirectories.slice(0, 5),
    buildArtifacts: usage.buildArtifacts.slice(0, 6),
    disk,
    runtime: {
      online: Boolean(liveMatch),
      busy: isBusy,
      acknowledging: isAcknowledging,
      activity: liveActivity,
      queuedTasks: queue.length,
      pendingApprovals: pendingApprovals.length,
      activeTerminals: terminals.length,
    },
    authorizedHosts,
    generatedAt: Date.now(),
  }
}


export async function dispatchStorageClean(args: {
  employee: string
  scope?: 'self-workspace' | 'shared' | 'group' | 'host'
  targetPath?: string
  groupId?: string
  hostId?: string
  mode?: StorageCleanupMode
  approvalId?: string
  reason?: string
}) {
  authorize('storage.dispatch-clean', args, args.employee)
  const principal = requestContext().principal
  const store = readStore()
  const target = store.sessions.find((c) => c.id === args.employee && !c.deleting)
  if (!target) throw Error('Unknown employee: ' + args.employee)
  if (!isAppAdministrator(principal) && !canControl(principal, target.id)) {
    throw Error('Forbidden: you may only dispatch cleanup to employees within your management scope')
  }

  const scope = args.scope ?? 'self-workspace'
  const mode: StorageCleanupMode = args.mode ?? 'cache'

  // IRON SECURITY LAW: NEVER allow dispatching Employee A to clean Employee B's workspace!
  if (args.targetPath) {
    assertNotOtherEmployeePath(args.targetPath, target.id)
    if (scope === 'self-workspace') {
      resolveSafePath(requireWorkspaceRoot(store, target), args.targetPath)
    }
  }

  if (scope === 'group') {
    if (!args.groupId) throw Error('scope=group requires groupId')
    const grp = chatCatalog().groups.find((g) => g.id === args.groupId && g.memberIds.includes(target.id))
    if (!grp) throw Error(`Employee ${target.title} is not a member of group ${args.groupId}`)
  } else if (scope === 'host') {
    if (!args.hostId) throw Error('scope=host requires hostId')
    if (!hostRights(args.hostId, { kind: 'agent', employeeId: target.id }).write) {
      throw Error(`Employee ${target.title} lacks write authorization on cloud host ${args.hostId}`)
    }
  }

  const needsApproval = !(scope === 'self-workspace' && mode === 'cache')
  if (needsApproval && scope !== 'host') {
    const domain: LibraryDomainId = scope === 'self-workspace' ? 'employees' : scope === 'group' ? 'groupsAndChannels' : 'shared'
    const grpForBase = scope === 'group' ? chatCatalog().groups.find((g) => g.id === args.groupId) : undefined
    const baseRoot =
      scope === 'self-workspace'
        ? requireWorkspaceRoot(store, target)
        : scope === 'group'
          ? (grpForBase ? localGroupStorageRoot(grpForBase) : undefined) ?? groupMediaRoot(args.groupId!)
          : sharedDirectory()
    const resolved = args.targetPath ? resolveSafePath(baseRoot, args.targetPath) : fs.realpathSync(baseRoot)
    const match = findMatchingApproval(readApprovals(), {
      approvalId: args.approvalId,
      domain,
      targetPath: resolved,
      actorEmployeeId: target.id,
    })
    if (!match.request && !match.grant) {
      const pending = await storageRequestClean({
        domain,
        targetPath: resolved,
        mode,
        recoverable: true,
        executorEmployeeId: target.id,
        reason: args.reason || `派发 ${target.title} 清理 ${scope} 目录`,
        conversation: `employee:${target.id}`,
      })
      return {
        dispatched: false,
        status: 'authorization_required',
        employeeId: target.id,
        requestId: pending.request.id,
        message: '该派单清理涉及敏感目录或非缓存删除，已先向用户发送授权卡片；批准后再触发执行。',
      }
    }
  }

  const prompt = [
    `[空间治理派单] 请使用 storage.my-clean 执行空间清理并汇报实际释放体积：`,
    `- 范围: ${scope}${args.groupId ? ` (groupId=${args.groupId})` : ''}${args.hostId ? ` (hostId=${args.hostId})` : ''}`,
    `- 模式: ${mode}${args.targetPath ? ` · 相对路径: ${args.targetPath}` : ''}`,
    ...(args.approvalId ? [`- 用户授权编号: ${args.approvalId}`] : []),
    ...(args.reason ? [`- 原因: ${args.reason}`] : []),
    `请先干跑确认，再执行清理（保留可恢复回收区），完成后回报清理文件数与释放字节数。`,
  ].join('\n')

  let queuedId: string | undefined
  try {
    const delegation = delegationFor(target.id)
    queuedId = enqueueMessage(target.id, prompt, [], delegation).id
  } catch {
    // If the employee session is not opened yet (e.g., headless Core unit tests without a running engine),
    // return a structured dispatch plan receipt without failing.
  }

  return {
    dispatched: true,
    employeeId: target.id,
    employeeTitle: target.title,
    scope,
    mode,
    ...(args.approvalId ? { approvalId: args.approvalId } : {}),
    ...(queuedId ? { queueId: queuedId } : {}),
    crossEmployeeIsolated: true,
    prompt,
  }
}

