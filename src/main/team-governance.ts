import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { APP_HOME } from '../shared/protocol'
import { formatBytes as fmtBytes } from '../shared/format/bytes'
import type { MessageVisualCard } from '../shared/visual-cards'
import { approvalsFor } from './approvals'
import { authorize, requireAppAdministrator } from './authorization'
import { channelAccess, channelReaderIds } from './channel-access'
import { listChannels } from './channels'
import { listCloudHosts } from './cloud-hosts'
import { hostAccess, hostResources } from './host-access'
import { readerAccess, readerResources } from './library-reader'
import { notebookAccess, notebookResources } from './mission-notebook'
import { findLiveByCardId, queuedMessages, sessionSnapshot } from './sessions'
import { readStore } from './store'
import { captureEmployeeState, deliverVisualToConversation } from './visual-capture'

function quickDirSize(root: string, maxFiles = 2000): number {
  if (!root || !fs.existsSync(root)) return 0
  let total = 0
  let count = 0
  const stack = [root]
  while (stack.length && count < maxFiles) {
    const cur = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (e.isSymbolicLink() || e.name === '.git') continue
      const full = path.join(cur, e.name)
      if (e.isDirectory()) stack.push(full)
      else if (e.isFile()) {
        count++
        try {
          total += fs.statSync(full).size
        } catch {}
      }
      if (count >= maxFiles) break
    }
  }
  return total
}


export async function teamRadar(args: {
  stuckMinutes?: number
  includeScreenshots?: boolean
  captureBlocked?: boolean
  sendTo?: { conversation: string; text?: string; clientMessageId?: string }
} = {}) {
  authorize('team.radar', args)
  requireAppAdministrator()
  const store = readStore()
  const stuckMs = Math.max(1, Number(args.stuckMinutes ?? 10)) * 60_000
  const now = Date.now()

  const members: Array<{
    employeeId: string
    title: string
    managementRole: string
    engine: string
    model?: string
    online: boolean
    busy: boolean
    acknowledging: boolean
    blockedApproval: boolean
    stuck: boolean
    approvalsCount: number
    queueCount: number
    error?: string
    activity?: string | null
    workspaceBytes: number
    captureId?: string
  }> = []

  const screenshots: Array<{ employeeId: string; title: string; captureId: string; filePath: string }> = []

  for (const card of store.sessions.filter((c) => !c.deleting)) {
    const liveMatch = findLiveByCardId(card.id)
    const liveSessionId = liveMatch?.id
    let snap: ReturnType<typeof sessionSnapshot> | undefined
    if (liveSessionId) {
      try {
        snap = sessionSnapshot(liveSessionId, true, store)
      } catch {}
    }
    const approvals = liveSessionId ? approvalsFor(liveSessionId) : []
    const queue = !liveSessionId
      ? []
      : (() => {
          try {
            return queuedMessages(liveSessionId)
          } catch {
            return []
          }
        })()
    const isBusy = Boolean(snap?.busy || liveMatch?.session.running)
    const isAcknowledging = Boolean(snap?.acknowledging || liveMatch?.session.acknowledging)
    const liveActivity =
      snap?.activity ||
      ((isBusy || isAcknowledging) && snap?.activityPreview
        ? snap.activityPreview.kind === 'tool' && snap.activityPreview.tool
          ? `${snap.activityPreview.tool}: ${snap.activityPreview.text}`.slice(0, 120)
          : snap.activityPreview.text.slice(0, 120)
        : null)
    const taskRef = (snap?.currentTask ?? liveMatch?.session.currentTask) as any
    const startedAt = taskRef?.startedAt ?? taskRef?.createdAt
    const stuck = Boolean(isBusy && startedAt && now - Number(startedAt) >= stuckMs)
    const blockedApproval = approvals.length > 0
    const wsBytes = card.cwd && card.kind !== 'cloud-native-worker' ? quickDirSize(card.cwd, 800) : 0

    const row: (typeof members)[number] = {
      employeeId: card.id,
      title: card.title,
      managementRole: card.managementRole ?? 'employee',
      engine: card.engine,
      model: card.model,
      online: Boolean(liveMatch),
      busy: isBusy,
      acknowledging: isAcknowledging,
      blockedApproval,
      stuck,
      approvalsCount: approvals.length,
      queueCount: queue.length,
      ...(snap?.error || card.workspaceError ? { error: snap?.error || card.workspaceError } : {}),
      activity: liveActivity,
      workspaceBytes: wsBytes,
    }

    const shouldCapture =
      (args.includeScreenshots && (row.busy || row.blockedApproval || row.stuck)) ||
      (args.captureBlocked && (row.blockedApproval || row.stuck || Boolean(row.error)))
    if (shouldCapture && screenshots.length < 4) {
      try {
        const cap = await captureEmployeeState({ employee: card.id })
        row.captureId = cap.captureId
        screenshots.push({ employeeId: card.id, title: card.title, captureId: cap.captureId, filePath: cap.filePath })
      } catch {}
    }
    members.push(row)
  }

  const summary = {
    total: members.length,
    busy: members.filter((m) => m.busy || m.acknowledging).length,
    blocked: members.filter((m) => m.blockedApproval || Boolean(m.error)).length,
    stuck: members.filter((m) => m.stuck).length,
    idle: members.filter((m) => !m.busy && !m.acknowledging && !m.blockedApproval && !m.error).length,
    totalWorkspaceBytes: members.reduce((sum, m) => sum + m.workspaceBytes, 0),
  }

  let delivered: { conversation: string; messageId: string; cardId?: string } | undefined
  if (args.sendTo) {
    const pngBuffers = screenshots
      .filter((s) => fs.existsSync(s.filePath))
      .slice(0, 2)
      .map((s) => ({ name: `radar-${s.employeeId.slice(0, 8)}.png`, buffer: fs.readFileSync(s.filePath) }))
    const card: MessageVisualCard = {
      id: 'vc_' + crypto.randomUUID(),
      kind: 'team-radar',
      title: '全公司团队态势雷达',
      subtitle: `实时巡检 · ${summary.total} 名成员 · 总工作区 ${fmtBytes(summary.totalWorkspaceBytes)}`,
      icon: '📡',
      badge: summary.blocked ? `${summary.blocked} 人需处理` : summary.busy ? `${summary.busy} 人工作中` : '全员平稳',
      badgeTone: summary.blocked ? 'warn' : summary.busy ? 'accent' : 'good',
      metrics: [
        { label: '在岗成员', value: String(summary.total) },
        { label: '运行中', value: String(summary.busy), tone: 'accent' },
        { label: '阻塞/审批', value: String(summary.blocked), tone: summary.blocked ? 'warn' : 'good' },
        { label: '总空间占用', value: fmtBytes(summary.totalWorkspaceBytes) },
      ],
      blocks: [
        {
          kind: 'table',
          columns: ['成员', '职级', '状态', '队列', '工作区'],
          rows: members.slice(0, 12).map((m) => [
            m.title,
            m.managementRole,
            m.blockedApproval ? `⚠ 待审批(${m.approvalsCount})` : m.error ? '❌ 异常' : m.busy ? '⚡ 工作中' : '✅ 待命',
            String(m.queueCount),
            fmtBytes(m.workspaceBytes),
          ]),
        },
      ],
      images: screenshots.slice(0, 2).map((s) => ({
        captureId: s.captureId,
        caption: `${s.title} 实时工作台`,
        jump: { kind: 'employee-chat' as const, employeeId: s.employeeId, workbench: true, label: `查看 ${s.title}` },
      })),
      source: { provider: 'radar', capturedAt: now },
      expandable: members.length > 5,
      createdAt: now,
    }
    delivered = await deliverVisualToConversation(args.sendTo.conversation, {
      text: args.sendTo.text ?? '',
      pngBuffers: pngBuffers.length ? pngBuffers : undefined,
      visualCards: [card],
      clientMessageId: args.sendTo.clientMessageId,
    })
  }

  return { summary, members, screenshots: screenshots.map(({ employeeId, title, captureId }) => ({ employeeId, title, captureId })), ...(delivered ? { delivered } : {}), generatedAt: now }
}

export async function governanceMatrix(args: {
  operation?: 'read' | 'grant' | 'revoke'
  employee?: string
  module?: 'all' | 'channel' | 'reader' | 'notebook' | 'host'
  resourceId?: string
  rights?: { read?: boolean; write?: boolean; create?: boolean }
} = {}) {
  authorize('governance.matrix', args)
  requireAppAdministrator()
  const op = args.operation ?? 'read'
  const mod = args.module ?? 'all'

  if (op === 'grant' || op === 'revoke') {
    if (!args.employee || !args.resourceId || mod === 'all') {
      throw Error('grant/revoke requires employee, module (channel|reader|notebook|host) and resourceId')
    }
    const grant = op === 'grant'
    const read = grant ? (args.rights?.read ?? true) || Boolean(args.rights?.write || args.rights?.create) : false
    const write = grant ? Boolean(args.rights?.write) : false
    const create = grant ? Boolean(args.rights?.create) : false

    if (mod === 'channel') {
      const current = channelAccess({ id: args.resourceId })
      const nextIds = grant
        ? [...new Set([...current.employeeIds, args.employee])]
        : current.employeeIds.filter((id) => id !== args.employee)
      const updated = channelAccess({ id: args.resourceId, employeeIds: nextIds, expectedRevision: current.revision })
      return { updated: true, module: 'channel', resourceId: args.resourceId, result: updated }
    }
    if (mod === 'notebook') {
      const current = await notebookAccess({})
      const updated = await notebookAccess({
        updates: [{ employeeId: args.employee, resourceId: args.resourceId, read, write, create }],
        expectedRevision: current.revision,
      })
      return { updated: true, module: 'notebook', resourceId: args.resourceId, result: updated }
    }
    if (mod === 'reader') {
      const current = await readerAccess({})
      const resList = (await readerResources()).resources
      const matched =
        resList.find((r) => r.id === args.resourceId) ??
        resList.find((r) => r.id === `document:${args.resourceId}` || r.id === `doc:${args.resourceId}` || r.id === `study:${args.resourceId}` || r.id.endsWith(`:${args.resourceId}`))
      const resolvedResourceId = matched?.id ?? args.resourceId
      const updated = await readerAccess({
        updates: [{ employeeId: args.employee, resourceId: resolvedResourceId, read, write, create }],
        expectedRevision: current.revision,
      })
      return { updated: true, module: 'reader', resourceId: resolvedResourceId, result: updated }
    }
    if (mod === 'host') {
      const current = hostAccess({})
      const updated = hostAccess({
        updates: [{ employeeId: args.employee, resourceId: args.resourceId, read, write, create }],
        expectedRevision: current.revision,
      })
      return { updated: true, module: 'host', resourceId: args.resourceId, result: updated }
    }
  }

  // Read unified matrix
  const store = readStore()
  const employees = store.sessions
    .filter((c) => !c.deleting && (!args.employee || c.id === args.employee))
    .map((c) => ({ id: c.id, title: c.title, managementRole: c.managementRole ?? 'employee' }))

  const matrix: Record<string, any> = {}
  if (mod === 'all' || mod === 'channel') {
    matrix.channel = listChannels().map((ch) => ({
      id: ch.id,
      name: ch.name,
      kind: ch.kind,
      authorizedEmployeeIds: channelReaderIds(ch.id).filter((id) => !args.employee || id === args.employee),
    }))
  }
  if (mod === 'all' || mod === 'notebook') {
    const res = await notebookResources()
    const acc = await notebookAccess({})
    matrix.notebook = {
      revision: acc.revision,
      resourceCount: res.resources.length,
      grants: acc.grants.filter((e: any) => !args.employee || e.employeeId === args.employee),
    }
  }
  if (mod === 'all' || mod === 'reader') {
    const res = await readerResources()
    const acc = await readerAccess({})
    matrix.reader = {
      revision: acc.revision,
      resourceCount: res.resources.length,
      grants: acc.grants.filter((e: any) => !args.employee || e.employeeId === args.employee),
    }
  }
  if (mod === 'all' || mod === 'host') {
    const res = hostResources()
    const acc = hostAccess({})
    matrix.host = {
      revision: acc.revision,
      hostCount: listCloudHosts().length,
      resourceCount: res.resources.length,
      grants: acc.grants.filter((e: any) => !args.employee || e.employeeId === args.employee),
    }
  }

  return { employees, matrix, generatedAt: Date.now() }
}

export function governanceRecycle(args: {
  scope?: 'all' | 'orphan-schedules' | 'stale-channel-media' | 'abandoned-uploads' | 'archived-employees'
  staleDays?: number
  dryRun?: boolean
  approvalId?: string
} = {}) {
  authorize('governance.recycle', args)
  requireAppAdministrator()
  const scope = args.scope ?? 'all'
  const dryRun = args.dryRun !== false
  const staleCutoff = Date.now() - Math.max(1, Number(args.staleDays ?? 14)) * 86400_000
  const store = readStore()
  const liveEmpIds = new Set(store.sessions.filter((c) => !c.deleting).map((c) => c.id))

  const findings: Array<{ category: string; path: string; bytes: number; safeAutoClean: boolean; reason: string }> = []

  // 1. Abandoned upload staging older than 24h
  if (scope === 'all' || scope === 'abandoned-uploads') {
    const uploadRoot = path.join(APP_HOME, 'direct', 'uploads')
    if (fs.existsSync(uploadRoot)) {
      for (const empDir of fs.readdirSync(uploadRoot)) {
        const fullEmp = path.join(uploadRoot, empDir)
        if (!fs.statSync(fullEmp).isDirectory()) continue
        for (const sub of fs.readdirSync(fullEmp)) {
          const fullSub = path.join(fullEmp, sub)
          const st = fs.statSync(fullSub)
          if (st.mtimeMs < Date.now() - 86400_000) {
            findings.push({
              category: 'abandoned-uploads',
              path: fullSub,
              bytes: quickDirSize(fullSub, 200),
              safeAutoClean: true,
              reason: '超过 24 小时未提交的临时上传暂存目录',
            })
          }
        }
      }
    }
  }

  // 2. Orphaned direct storage belonging to deleted employees
  if (scope === 'all' || scope === 'archived-employees') {
    const mediaRoot = path.join(APP_HOME, 'direct', 'media')
    if (fs.existsSync(mediaRoot)) {
      for (const empId of fs.readdirSync(mediaRoot)) {
        if (liveEmpIds.has(empId)) continue
        const full = path.join(mediaRoot, empId)
        findings.push({
          category: 'archived-employees',
          path: full,
          bytes: quickDirSize(full, 1000),
          safeAutoClean: false,
          reason: `已移除员工 (${empId}) 遗留的私聊附件目录`,
        })
      }
    }
  }

  // 3. Stale temporary visual captures older than staleDays
  if (scope === 'all' || scope === 'stale-channel-media') {
    const capFiles = path.join(APP_HOME, 'captures', 'files')
    if (fs.existsSync(capFiles)) {
      for (const name of fs.readdirSync(capFiles)) {
        const full = path.join(capFiles, name)
        const st = fs.statSync(full)
        if (st.isFile() && st.mtimeMs < staleCutoff) {
          findings.push({
            category: 'stale-channel-media',
            path: full,
            bytes: st.size,
            safeAutoClean: true,
            reason: `超过 ${args.staleDays ?? 14} 天的历史临时截图缓存`,
          })
        }
      }
    }
  }

  const totalReclaimableBytes = findings.reduce((s, f) => s + f.bytes, 0)
  if (dryRun) {
    return { dryRun: true, scope, count: findings.length, totalReclaimableBytes, findings }
  }

  let freedBytes = 0
  let removedCount = 0
  const blockedNeedingApproval: typeof findings = []
  for (const item of findings) {
    if (!item.safeAutoClean && !args.approvalId) {
      blockedNeedingApproval.push(item)
      continue
    }
    try {
      fs.rmSync(item.path, { recursive: true, force: true })
      freedBytes += item.bytes
      removedCount++
    } catch {}
  }

  return {
    dryRun: false,
    scope,
    removedCount,
    freedBytes,
    blockedNeedingApproval,
    ...(blockedNeedingApproval.length
      ? { message: '已清理安全临时残留；已停用员工遗留业务数据需要通过 storage.request-clean 获得用户显式确认后方可删除。' }
      : {}),
  }
}
