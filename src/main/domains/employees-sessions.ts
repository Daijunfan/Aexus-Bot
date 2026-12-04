import type { EffortLevel, PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { resolve } from 'node:path'
import { employeeActivity } from '../../shared/activity'
import { avatarDescription, employeeAppearance, professionValue, randomAvatar, resolveAvatar } from '../../shared/avatars'
import { assertEngineWorkspace, isEngine } from '../../shared/engines'
import { assertManagementKind, hasGlobalRole } from '../../shared/management'
import { isManagementRole, managementRoles } from '../../shared/roles'
import { storageFolderName } from '../../shared/storage-folder'
import { renderTranscript } from '../../shared/transcript'
import { canBindNativeSession, employeeSettings, nativeSessionRefs, type Item, type StoredSession } from '../../shared/types'
import { agentCredential, revokeAgentCredential } from '../agent-access'
import { API_REVISION, knownApi, validateApiArguments } from '../api-contract'
import { readApiResult } from '../api-results'
import { answerApproval, approvalsFor } from '../approvals'
import {
  allowedCommands,
  apiDocumentation,
  authorize,
  callerEmployee,
  callerIdentity,
  canReadEmployee,
  delegationFor,
  isGlobal,
  publicEmployee,
  requestContext,
  visibleEmployees,
} from '../authorization'
import { activeAvatarIds, avatarCatalog, getAvatar, updateAvatar } from '../avatar-catalog'
import { checkCloudNative, cloudNativeTarget, readCloudNativeSession } from '../cloud-native'
import { reconcileConversationNotices } from '../conversation-notices'
import type { DomainModule } from '../core/dispatch/types'
import { directSummary } from '../direct-messages'
import { employeeProfile } from '../employee-profile'
import { cloneEmployee, previewEmployeeClone } from '../employees'
import { cardMigrationStatus, migrateEmployee } from '../card-migrate'
import { defaultEmployeeModel, engineModels } from '../engine-models'
import { workspaceFiles } from '../files'
import { retryEmployeeInitialization } from '../initialization'
import { readyInitialization } from '../initialization-state'
import {
  bindManagement,
  creationAuthority,
  decideManagement,
  managementTopology,
  requestManagement,
  setGlobalManager,
  setManagementRole,
  unbindManagement,
} from '../management'
import { clearManagementInteraction, managementActivity, pruneManagementActivity } from '../management-activity'
import { ensureEmployeeBootstrap, provisionEmployee } from '../plugins/documents'
import { acknowledgeReply } from '../reply-receipts'
import { reconcileSchedules, scheduleRequest } from '../scheduler/service'
import {
  assertNotRemoving,
  backgroundProcesses,
  closeSession,
  enqueueMessage,
  interrupt,
  listLive,
  newSessionId,
  queuedMessages,
  removeQueuedMessage,
  revokeInvalidDelegations,
  sendMessage,
  sessionCommands,
  sessionInfo,
  sessionSnapshot,
  setEffort,
  setFastMode,
  setModel,
  setPermissionMode,
  setPlanMode,
  setRemoteAdmin,
  setThinking,
  startSession,
  steerMessage,
  type StartArgs,
} from '../sessions'
import { ReadCache } from '../read-cache'
import { employeeFields, getPreferences, patchSession, readStore, readStoreReadOnly, updateEmployee, updateStore } from '../store'
import { deleteTranscript, seedTranscript, transcriptItems, transcriptItemsReadOnly, transcriptVersion } from '../transcripts'
import { remoteFiles, resolveEmployeeWorkspace } from '../tunnel'
import {
  centralizedWorkspacesRoot,
  cloudRelative,
  employeeRoot,
  employeeWorkspace,
  executionEmployee,
  inside,
  workspaceStatuses,
} from '../workspaces'
import { closeForNativeChange, creationFingerprint, employeeId, removeEmployees } from './shared-helpers'

const strippedThinkingCache = new WeakMap<Item, Item>()
const renderedItemTextCache = new WeakMap<Item, string | null>()
const transcriptResponseCache = new ReadCache<{ text: string; items: readonly Item[]; shown: readonly Item[] }>(48, 48 * 1024 * 1024)

function stripItemThinking(item: Item): Item {
  let cached = strippedThinkingCache.get(item)
  if (cached !== undefined) return cached
  if (item.role !== 'assistant' || !item.blocks.some((b) => b.kind === 'thinking')) {
    strippedThinkingCache.set(item, item)
    return item
  }
  cached = { ...item, blocks: item.blocks.filter((b) => b.kind !== 'thinking') }
  strippedThinkingCache.set(item, cached)
  return cached
}

function renderItemsCached(items: readonly Item[]): string {
  if (!items.length) return ''
  const parts: string[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    let rendered = renderedItemTextCache.get(item)
    if (rendered === undefined) {
      rendered = item.role === 'assistant' && item.blocks.length === 0 ? null : renderTranscript([item])
      renderedItemTextCache.set(item, rendered)
    }
    if (rendered !== null) parts.push(rendered)
  }
  return parts.join('\n')
}

export const employeesSessionsDomain: DomainModule = {
  name: 'employees-sessions',
  handlers: {
    'auth.whoami': () => callerIdentity(),
    'auth.agent-token': ({ args: a, s }) => agentCredential(s(a.id)),
    'auth.revoke': ({ args: a, s, publishEvent }) => {
      const result = revokeAgentCredential(s(a.id))
      clearManagementInteraction(s(a.id))
      pruneManagementActivity()
      revokeInvalidDelegations()
      reconcileSchedules()
      reconcileConversationNotices()
      publishEvent('access:changed', {})
      return result
    },
    'api.list': ({ args: a }) => {
      validateApiArguments('api.list', a)
      const commands = allowedCommands(requestContext(), readStoreReadOnly() as any, a.all).filter(
        (command) =>
          (!a.prefix || command.name.startsWith(a.prefix)) &&
          (!a.search || [command.name, command.summary, command.gui].join(' ').toLowerCase().includes(a.search.toLowerCase())),
      )
      if (!a.compact) {
        if (a.offset !== undefined || a.limit !== undefined) throw Error('API pagination requires compact=true')
        return commands
      }
      const offset = a.offset ?? 0
      const limit = a.limit ?? 40
      const selected = commands.slice(offset, offset + limit)
      return {
        apiRevision: API_REVISION,
        total: commands.length,
        offset,
        nextOffset: offset + selected.length < commands.length ? offset + selected.length : null,
        commands: selected.map(({ name, summary, readOnly, permission }) => ({ name, summary, readOnly, permission })),
      }
    },
    'api.describe': ({ args: a }) => {
      validateApiArguments('api.describe', a)
      knownApi(a.command)
      const command = allowedCommands(requestContext(), readStoreReadOnly() as any, a.all).find((value) => value.name === a.command)
      if (!command) throw Error('API not available to this caller: ' + a.command)
      return { ...command, apiRevision: API_REVISION }
    },
    'api.docs': ({ args: a }) => ({ ...apiDocumentation(requestContext(), readStoreReadOnly() as any, a.document), apiRevision: API_REVISION }),
    'api.result': ({ args: a }) => {
      validateApiArguments('api.result', a)
      return readApiResult(requestContext(), a)
    },
    'avatar.list': ({ args: a }) => avatarCatalog(a),
    'avatar.get': ({ args: a, s }) => getAvatar(s(a.id)),
    'avatar.update': ({ args: a, s }) => updateAvatar({ id: s(a.id), enabled: a.enabled, expectedRevision: a.expectedRevision }),
    'management.topology': ({ args: a }) => managementTopology(a.creator),
    'management.activity': () => managementActivity(),
    'management.roles': () => managementRoles(),
    'management.request': ({ args: a, s }) => requestManagement(s(a.employee), a.manager),
    'management.decide': ({ args: a, s }) => decideManagement(s(a.id), s(a.decision)),
    'management.bind': ({ args: a }) => bindManagement(a),
    'management.unbind': ({ args: a }) => unbindManagement(a),
    'management.global': ({ args: a, s }) => {
      if (typeof a.enabled !== 'boolean') throw Error('enabled must be boolean')
      return setGlobalManager(s(a.id), a.enabled)
    },
    'schedule.schema': ({ args: a }) => scheduleRequest('schema', a),
    'schedule.status': ({ args: a }) => scheduleRequest('status', a),
    'schedule.list': ({ args: a }) => scheduleRequest('list', a),
    'schedule.get': ({ args: a }) => scheduleRequest('get', a),
    'schedule.create': ({ args: a }) => scheduleRequest('create', a),
    'schedule.update': ({ args: a }) => scheduleRequest('update', a),
    'schedule.pause': ({ args: a }) => scheduleRequest('pause', a),
    'schedule.resume': ({ args: a }) => scheduleRequest('resume', a),
    'schedule.delete': ({ args: a }) => scheduleRequest('delete', a),
    'schedule.preview': ({ args: a }) => scheduleRequest('preview', a),
    'schedule.run': ({ args: a }) => scheduleRequest('run', a),
    'schedule.history': ({ args: a }) => scheduleRequest('history', a),
    'schedule.cancel': ({ args: a }) => scheduleRequest('cancel', a),
    'schedule.trigger': ({ args: a }) => scheduleRequest('trigger', a),
    'session.acknowledge': ({ args: a, s }) => acknowledgeReply(s(a.employee ?? employeeId(a.id)), a.replyId),
    'session.status': ({ args: a }) => {
      const store = readStoreReadOnly()
      const cards = a.employee ? store.sessions.filter((c) => c.id === a.employee) : visibleEmployees()
      const liveByCard = new Map<string, { id: string; state: ReturnType<typeof sessionInfo> }>()
      for (const item of listLive()) {
        const info = sessionInfo(item.id)
        if (info?.cardId && !liveByCard.has(info.cardId)) liveByCard.set(info.cardId, { id: item.id, state: info })
      }
      return cards.map((card) => {
        const live = liveByCard.get(card.id)
        const state = live?.state
        return {
          ...publicEmployee(card),
          lastReply: card.lastReply,
          sessionId: live?.id,
          busy: state?.busy ?? false,
          acknowledging: state?.acknowledging ?? false,
          currentTask: state?.currentTask,
          activityPreview: state?.activityPreview,
          waitingApproval: live ? approvalsFor(live.id).length > 0 : false,
        }
      })
    },
    'session.list': ({ args: a }) => {
      const store = readStoreReadOnly() as ReturnType<typeof readStore>
      if (a.live) {
        return listLive().map((sess) => sessionSnapshot(sess.id, !!a.summary, store))
      }
      return { ...store, sessions: workspaceStatuses(store) }
    },
    'session.inbox': () =>
      visibleEmployees().map((card) => {
        try {
          return { ...directSummary(card.id), employeeId: card.id }
        } catch {
          return { employeeId: card.id, text: '', role: null, updatedAt: null, hasMessages: false, unread: false, error: 'History unavailable' }
        }
      }),
    'session.new': ({ args: a }) => startSession(a as StartArgs),
    'session.open': ({ args: a, s }) => startSession({ cardId: s(a.cardId), delegation: delegationFor(s(a.cardId)) }),
    'session.activity': ({ args: a }) => {
      validateApiArguments('session.activity', a)
      const id = employeeId(a.id)
      const store = readStoreReadOnly() as ReturnType<typeof readStore>
      const card = store.sessions.find((c) => c.id === id)
      if (!card) throw Error('Unknown employee/session; read session.status and use employee or id')
      const live = listLive().find((item) => sessionInfo(item.id, card)?.cardId === card.id)
      return employeeActivity(card, live ? sessionSnapshot(live.id, false, store) : undefined)
    },
    'session.snapshot': ({ args: a, s }) =>
      sessionSnapshot(
        s(a.id),
        Boolean(a.summary),
        readStoreReadOnly() as ReturnType<typeof readStore>,
        a.limit !== undefined ? Number(a.limit) : undefined,
      ),
    'approval.list': ({ args: a, s }) => approvalsFor(s(a.id)),
    'approval.respond': ({ args: a, s }) => {
      if (!['allow', 'deny'].includes(a.decision)) throw new Error('Decision must be allow or deny')
      return { answered: answerApproval(s(a.id), s(a.requestId), a.decision === 'allow', a.answers, a.form) }
    },
    'session.search': ({ args: a, s }) => {
      const q = s(a.query ?? '').toLowerCase()
      return readStoreReadOnly().sessions.filter((card) =>
        [card.title, card.engine, card.cwd, card.remote?.directory, card.remote?.host].some((v) => v?.toLowerCase().includes(q)),
      )
    },
    'session.steer': async ({ args: a, s }) => ({ sent: await steerMessage(s(a.id), s(a.text), a.sourceView) }),
    'session.background': ({ args: a, s }) => backgroundProcesses(s(a.id)),
    'session.background-stop': ({ args: a, s }) => backgroundProcesses(s(a.id), a.processId, true),
    'session.review': async ({ args: a, s }) => {
      const modes = [a.base, a.commit, a.instructions].filter((v) => v !== undefined)
      if (modes.length > 1) throw new Error('Choose only one review target')
      if (sessionInfo(s(a.id))?.engine !== 'codex') throw new Error('Claude 审查请使用其命令列表中的 code-review 或 review')
      const suffix = a.base ? ' --base ' + s(a.base) : a.commit ? ' --commit ' + s(a.commit) : a.instructions ? ' ' + s(a.instructions) : ''
      return { sent: await sendMessage(s(a.id), '/review' + suffix) }
    },
    'session.enqueue': ({ args: a, s, privateSend }) =>
      enqueueMessage(s(a.id), s(a.text ?? ''), a.images, a.delegation, undefined, a.replyTo, a.replyQuote, a.crossReply, a.files, privateSend, a.sourceView),
    'session.queue': ({ args: a, s }) => queuedMessages(s(a.id)),
    'session.dequeue': ({ args: a, s }) => removeQueuedMessage(s(a.id), s(a.messageId)),
    'session.export': ({ args: a, s }) => {
      const id = s(a.id)
      const store = readStoreReadOnly() as ReturnType<typeof readStore>
      const card = store.sessions.find((c) => c.id === id) ?? store.sessions.find((c) => c.id === sessionSnapshot(id, true, store).cardId)!
      const format = s(a.format ?? 'markdown')
      if (!['markdown', 'json'].includes(format)) throw new Error('Use markdown|json')
      const items = transcriptItemsReadOnly(id) as Item[]
      const content = format === 'json' ? JSON.stringify(items, null, 2) : renderItemsCached(items)
      if (a.path) {
        const employee = executionEmployee(store, card)
        const args = { path: s(a.path), content, create: true }
        return employee.remote ? remoteFiles(card.id, employee.remote, 'write', args) : workspaceFiles(employeeWorkspace(store, card.cwd, card.id), 'write', args)
      }
      return { format, content }
    },
    'session.send': async ({ args: a, s, privateSend }) => {
      const sent = await sendMessage(s(a.id), s(a.text ?? ''), undefined, a.images, a.delegation, undefined, a.replyTo, a.replyQuote, a.crossReply, a.files, privateSend, a.sourceView)
      return { sent, messageId: sessionInfo(s(a.id))?.currentTask?.messageId }
    },
    'session.transcript': ({ args: a, s }) => {
      const id = s(a.id)
      const ver = transcriptVersion(id)
      const limitNum = a.limit ? Math.max(1, Math.min(1000, Number(a.limit))) : 0
      const offsetNum = a.offset !== undefined ? Math.max(0, Math.floor(Number(a.offset))) : -1
      const wantThinking = Boolean(a.thinking)
      const includeText = a.includeText !== false && !a.omitText
      const cacheKey = `${id}|${limitNum}|${offsetNum}|${wantThinking ? 1 : 0}|${includeText ? 1 : 0}`
      return transcriptResponseCache.get(
        cacheKey,
        ver,
        () => {
          const allItems = transcriptItemsReadOnly(id)
          let items: readonly Item[] = allItems
          if (offsetNum >= 0) {
            items = limitNum > 0 ? allItems.slice(offsetNum, offsetNum + limitNum) : allItems.slice(offsetNum)
          } else if (limitNum > 0 && allItems.length > limitNum) {
            items = allItems.slice(-limitNum)
          }
          let shown: readonly Item[] = items
          if (!wantThinking && items.length > 0) {
            let changed = false
            const mapped = new Array<Item>(items.length)
            for (let i = 0; i < items.length; i++) {
              const stripped = stripItemThinking(items[i])
              if (stripped !== items[i]) changed = true
              mapped[i] = stripped
            }
            shown = changed ? mapped : items
          }
          return {
            text: includeText ? renderItemsCached(shown) : '',
            items,
            shown,
          }
        },
        (val) => Math.max(256, val.text.length * 2 + val.items.length * 64),
      )
    },
    'session.info': ({ args: a, s }) => {
      if (!a.id) throw Error('Choose id or employee; session.status returns stable employee IDs and current sessionId')
      const store = readStoreReadOnly()
      const info = sessionInfo(s(a.id))
      if (!info) {
        const card = store.sessions.find((c) => c.id === a.id)
        if (card) return { ...publicEmployee(card), lastReply: card.lastReply, busy: false, sessionId: null }
        throw new Error(`unknown session ${s(a.id)}`)
      }
      const card = store.sessions.find((c) => c.id === info.cardId)
      return { ...info, ...(card ? employeeAppearance(card) : {}) }
    },
    'session.interrupt': async ({ args: a, s }) => {
      const task = sessionInfo(s(a.id))?.currentTask
      if (a.expectedMessageId && task?.messageId !== a.expectedMessageId) throw Error('Current message changed; interruption rejected')
      if (task?.runId) await scheduleRequest('cancel', { id: task.runId })
      else await interrupt(s(a.id))
      return { interrupted: true }
    },
    'session.close': async ({ args: a, s }) => ({ closed: await closeSession(s(a.id)) }),
    'session.rename': ({ args: a, s }) => {
      const id = readStoreReadOnly().sessions.some((c) => c.id === a.id) ? s(a.id) : sessionSnapshot(s(a.id), true).cardId
      if (!id) throw new Error('Unknown employee session')
      const updated = updateEmployee(id, { title: s(a.title) })
      const card = updated.sessions.find((value) => value.id === id)!
      provisionEmployee(card.cwd, employeeRoot(updated, card)!, employeeSettings(updated, card))
      return updated
    },
    'config.engine': () => {
      throw new Error('员工引擎创建后固定；如需使用其他引擎，请删除员工后重新添加')
    },
    'config.model': async ({ args: a, s }) => ({ ok: await setModel(s(a.id), a.model ? s(a.model) : undefined) }),
    'config.remote-admin': async ({ args: a, s }) => {
      if (typeof a.enabled !== 'boolean') throw new Error('enabled 必须为布尔值')
      return { ok: await setRemoteAdmin(s(a.id), a.enabled) }
    },
    'config.permission': async ({ args: a, s }) => ({ ok: await setPermissionMode(s(a.id), a.mode as PermissionMode) }),
    'config.plan': async ({ args: a, s }) => {
      if (typeof a.enabled !== 'boolean') throw new Error('enabled must be boolean')
      return { ok: await setPlanMode(s(a.id), a.enabled) }
    },
    'config.fast': async ({ args: a, s }) => {
      if (typeof a.enabled !== 'boolean') throw new Error('enabled must be boolean')
      return { ok: await setFastMode(s(a.id), a.enabled) }
    },
    'config.thinking': async ({ args: a, s }) => ({ ok: await setThinking(s(a.id), a.enabled === true || a.enabled === 'on') }),
    'config.effort': async ({ args: a, s }) => ({
      ok: await setEffort(s(a.id), !a.effort || a.effort === 'default' ? null : (a.effort as EffortLevel)),
    }),
    'commands.run': async ({ args: a, s }) => {
      const text = s(a.text)
      if (!text.startsWith('/')) throw new Error('Command must start with /')
      return { sent: await sendMessage(s(a.id), text) }
    },
    'commands.list': ({ args: a, s }) => {
      const all = sessionCommands(s(a.id))
      const f = String(a.filter ?? '').toLowerCase()
      const hidden = new Set(sessionInfo(s(a.id))?.terminalCommands ?? [])
      return all
        .filter((c) => (a.all ? true : !hidden.has(c.name)))
        .filter((c) => !f || c.name.toLowerCase().includes(f) || (c.description ?? '').toLowerCase().includes(f))
    },
    'commands.complete': ({ args: a, s }) => {
      const name = s(a.name).replace(/^\//, '')
      const all = sessionCommands(s(a.id))
      const hit = all.find((c) => c.name === name || c.aliases?.includes(name))
      if (!hit) throw new Error(`no such command '/${name}'`)
      const hint = hit.argumentHint ? ' ' : ''
      return { completion: `/${hit.name}${hint}`, command: hit }
    },
    'card.initialize': ({ args: a, s }) => retryEmployeeInitialization(s(a.id), { model: a.model, effort: a.effort, skipProbe: a.skipProbe === true }),
    'card.management-role': ({ args: a, s }) => setManagementRole(s(a.id), a.role),
    'card.access-mode': async ({ args: a, s }) => {
      const card = readStore().sessions.find((c) => c.id === a.id)
      if (card && (card.threadId || card.claudeSessionId) && card.accessMode !== a.mode) {
        throw Error('Execution isolation is fixed once native history exists; create a new employee')
      }
      if (!['trusted', 'isolated'].includes(a.mode)) throw Error('Use trusted or isolated')
      await closeForNativeChange(s(a.id))
      return updateStore((store) => {
        const targetCard = store.sessions.find((c) => c.id === a.id)
        if (!targetCard) throw Error('Unknown employee')
        targetCard.accessMode = a.mode
      })
    },
    'card.profile': ({ args: a }) => employeeProfile(a),
    'card.clone': ({ args: a, s }) => {
      const clean = Object.fromEntries(Object.entries(a).filter(([, value]) => value !== undefined))
      validateApiArguments('card.clone', clean)
      return cloneEmployee(s(a.id), {
        title: s(a.title),
        folderName: a.folderName,
        cwd: a.cwd,
        directoryMode: a.directoryMode,
        engine: a.engine,
        kind: a.kind,
        hostId: a.hostId,
        remoteDir: a.remoteDir,
        model: a.model,
        effort: a.effort,
        thinking: a.thinking,
        permissionMode: a.permissionMode,
        accessMode: a.accessMode,
        contextMode: a.contextMode,
        includeWorkspaceMemory: a.includeWorkspaceMemory,
        copyWorkspaceFiles: a.copyWorkspaceFiles,
      })
    },
    'card.clone-preview': ({ args: a, s }) => {
      const clean = Object.fromEntries(Object.entries(a).filter(([, value]) => value !== undefined))
      validateApiArguments('card.clone-preview', clean)
      return previewEmployeeClone(s(a.id), {
        engine: a.engine,
        kind: a.kind,
        hostId: a.hostId,
        remoteDir: a.remoteDir,
        title: a.title,
        folderName: a.folderName,
        directoryMode: a.directoryMode,
        cwd: a.cwd,
        includeWorkspaceMemory: a.includeWorkspaceMemory,
      })
    },
    'card.migrate': ({ args: a }) => {
      const clean = Object.fromEntries(Object.entries(a).filter(([, value]) => value !== undefined))
      validateApiArguments('card.migrate', clean)
      return migrateEmployee(clean as any)
    },
    'card.migrate-status': ({ args: a }) => {
      const clean = Object.fromEntries(Object.entries(a).filter(([, value]) => value !== undefined))
      validateApiArguments('card.migrate-status', clean)
      return cardMigrationStatus(clean as any)
    },
    'card.native-bind': async ({ args: a, s }) => {
      const sessionId = s(a.sessionId)
      const bindable = () => {
        const card = readStore().sessions.find((value) => value.id === a.id && !value.deleting)
        if (!card || card.kind !== 'cloud-native-worker') throw Error('只有 Cloud Native Worker 可以绑定远端原生会话')
        if (!canBindNativeSession(card) || transcriptItems(card.id).length) throw Error('员工已有会话，不能覆盖；请新建员工绑定另一条会话')
        if (nativeSessionRefs(card).some((ref) => ref.id === sessionId && ref.ownership !== 'external')) {
          throw Error('不能把本员工拥有的原生会话重新标记为外部会话')
        }
        return card
      }
      const card = bindable()
      const { origin } = cloudNativeTarget(card)
      const config = employeeSettings(readStore(), card)
      await checkCloudNative(card.hostId!, card.engine, cloudRelative(config, card.cwd))
      if (readStore().sessions.some((other) => other.id !== card.id && nativeSessionRefs(other).some((ref) => ref.engine === card.engine && ref.id === sessionId && JSON.stringify(ref.origin ?? null) === JSON.stringify(origin)))) {
        throw Error('此远端原生会话已属于另一名员工')
      }
      const items = await readCloudNativeSession(card, sessionId)
      bindable()
      await closeForNativeChange(card.id)
      const current = bindable()
      if (JSON.stringify(cloudNativeTarget(current).origin) !== JSON.stringify(origin)) throw Error('云主机身份已变化，请重新读取原生会话')
      if (readStore().sessions.some((other) => other.id !== card.id && nativeSessionRefs(other).some((ref) => ref.engine === card.engine && ref.id === sessionId && JSON.stringify(ref.origin ?? null) === JSON.stringify(origin)))) {
        throw Error('此远端原生会话已属于另一名员工')
      }
      seedTranscript(card.id, items)
      try {
        const store = patchSession(card.id, {
          nativeSessions: nativeSessionRefs(current),
          ...(card.engine === 'codex' ? { threadId: sessionId } : { claudeSessionId: sessionId }),
          nativeOwnership: 'external',
          initialization: readyInitialization({ mode: 'local', docsVerified: false }),
        })
        return { card: store.sessions.find((value) => value.id === card.id), imported: items.length }
      } catch (error) {
        deleteTranscript(card.id)
        throw error
      }
    },
    'card.create': async ({ args: a, s }) => {
      if (a.position !== undefined || a.seatNumber !== undefined) throw Error('Coordinates and seats were removed')
      let creation: NonNullable<ReturnType<typeof readStore>['employeeCreations']>[string] | undefined
      if (a.clientRequestId !== undefined) {
        const key = a.clientRequestId
        const principal = requestContext().principal
        if (typeof key !== 'string' || !key.trim() || key.length > 160) throw Error('clientRequestId must be 1–160 characters')
        const fields = Object.fromEntries(
          ['title', 'folderName', 'hostId', 'remoteDir', 'character', 'avatarStyle', 'avatar', 'accessory', 'color', 'profession', 'role', 'engine', 'kind', 'model', 'effort', 'thinking', 'permissionMode', 'accessMode', 'directoryMode', 'cwd', 'managementRole'].map((name) => [
            name,
            name === 'title' ? String(a.title ?? '').trim() : a[name],
          ]),
        )
        const fingerprint = creationFingerprint(fields)
        const store = readStore()
        const previous = Object.entries(store.employeeCreations ?? {}).find(
          ([, value]) => value.key === key && JSON.stringify(value.caller) === JSON.stringify(principal),
        )
        if (previous) {
          if (previous[1].fingerprint !== fingerprint) throw Error('clientRequestId already used with different employee settings')
          const card = store.sessions.find((c) => c.id === previous[0] && !c.deleting)
          if (!card || !canReadEmployee(principal, card.id)) throw Error('Created employee is no longer available')
          return executionEmployee(store, card)
        }
        creation = { caller: principal, key, fingerprint }
      }
      if (a.thinking !== undefined && typeof a.thinking !== 'boolean') throw Error('thinking must be a boolean; CLI uses --thinking on|off')
      if (a.accessMode !== undefined && !['trusted', 'isolated'].includes(a.accessMode)) throw Error('Invalid process access mode')
      if (a.managementRole !== undefined && !isManagementRole(a.managementRole)) throw Error('Invalid management role')
      const kind = a.kind ?? 'worker'
      assertManagementKind({ kind, managementRole: a.managementRole ?? 'employee' })
      if (!['worker', 'cloud-native-worker'].includes(kind)) throw new Error('Only Local or Cloud Native Worker employees are supported')
      if (a.chatProvider !== undefined || a.chatMode !== undefined || a.chromeProfile !== undefined) throw new Error('Web chat employees are no longer supported')
      if (a.permissionMode !== undefined && !['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'].includes(a.permissionMode)) {
        throw new Error('Invalid engine permission mode')
      }
      const engine = a.engine ?? 'codex'
      if (!isEngine(engine)) throw new Error('Unknown engine')
      let model = a.model || defaultEmployeeModel(engine, kind)
      if (!String(a.title ?? '').trim()) throw new Error('Employee name is required')
      const avatar = resolveAvatar(a, activeAvatarIds()) ?? randomAvatar(activeAvatarIds())
      const appearance = employeeFields({ ...a, avatar, color: a.color ?? avatarDescription(avatar).color, role: professionValue(a) })
      const store = readStore()
      const hostId = a.hostId ? s(a.hostId) : undefined
      const remoteDir = a.remoteDir ?? a.directory ? s(a.remoteDir ?? a.directory) : undefined
      const workspaceMode = hostId ? 'cloud' : 'local'
      const config = employeeSettings(store, { workspaceMode, hostId, remoteRoot: remoteDir, directoryMode: a.directoryMode })
      assertEngineWorkspace(engine, config.mode, kind)
      assertManagementKind({ kind, managementRole: a.managementRole ?? 'employee' }, false, config.mode === 'cloud')
      if (a.remote !== undefined) throw new Error('请先在 Cloud Hosts 中登记云主机，再通过 hostId 绑定员工')
      if (kind === 'cloud-native-worker') {
        if (!hostId) throw new Error('Cloud Native Worker 需要选择已注册的云主机')
        await checkCloudNative(hostId, engine, remoteDir)
        if (!a.model) model = (await engineModels(engine, kind, hostId)).defaultModel
        await resolveEmployeeWorkspace(store, { title: s(a.title), folderName: a.folderName, cwd: a.cwd, directoryMode: a.directoryMode, preview: true, hostId, remoteDir })
      }
      if (!isGlobal(requestContext().principal) && workspaceMode === 'local' && a.cwd) {
        const root = centralizedWorkspacesRoot(store)
        const candidate = resolve(root, s(a.cwd))
        if (!inside(root, candidate)) throw Error('Manager-created workspace must stay inside the unified workspaces root')
      }
      const resolved = await resolveEmployeeWorkspace(store, { title: s(a.title), folderName: a.folderName, cwd: a.cwd, directoryMode: a.directoryMode, hostId, remoteDir })
      const latest = readStore()
      const id = newSessionId()
      const origin =
        kind === 'cloud-native-worker'
          ? { kind: 'cloud' as const, hostId: hostId!, host: resolved.remote!.host, os: resolved.remote!.os, directory: resolved.cwd }
          : undefined
      authorize('card.create', a)
      const employee: StoredSession = {
        ...appearance,
        ...creationAuthority(requestContext().principal),
        managementRole: isGlobal(requestContext().principal) ? a.managementRole ?? 'employee' : 'employee',
        accessMode: isGlobal(requestContext().principal) ? a.accessMode ?? 'trusted' : callerEmployee()!.accessMode ?? 'trusted',
        id,
        title: s(a.title).trim(),
        engine,
        kind,
        workspaceMode,
        ...(hostId ? { hostId } : {}),
        ...(resolved.remoteRoot ? { remoteRoot: resolved.remoteRoot } : {}),
        ...(a.folderName?.trim() ? { folderName: storageFolderName(s(a.folderName.trim())) } : {}),
        directoryMode: a.directoryMode ?? (a.cwd ? 'bind' : 'default'),
        nativeOrigin: origin,
        cwd: resolved.cwd,
        createdAt: Date.now(),
        model,
        thinking: a.thinking ?? false,
        effort: engine === 'cline' || engine === 'pi' ? undefined : a.effort ?? 'low',
        permissionMode: a.permissionMode ?? getPreferences().defaultPermissionMode ?? 'bypassPermissions',
      }
      employee.initialization = readyInitialization({ mode: 'local', docsVerified: false })
      ensureEmployeeBootstrap(employee, latest)
      const saved = patchSession(id, employee, creation)
      return executionEmployee(saved, saved.sessions.find((c) => c.id === id)!)
    },
    'card.avatar': ({ args: a }) => {
      const card = readStore().sessions.find((c) => c.id === a.id && !c.deleting)
      if (!card) throw Error('Unknown employee')
      const avatar = resolveAvatar(a, activeAvatarIds()) ?? randomAvatar(activeAvatarIds())
      assertNotRemoving(card.id)
      const saved = patchSession(card.id, { avatar, color: avatarDescription(avatar).color }).sessions.find((c) => c.id === card.id)!
      return { id: saved.id, ...employeeAppearance(saved) }
    },
    'card.update': ({ args: a }) => {
      for (const key of Object.keys(a)) {
        if (!['id', 'patch'].includes(key)) throw Error('Unknown card.update field: ' + key + '; put profile fields inside patch, e.g. {id,patch:{profession:"..."}}')
      }
      if (!a.patch || typeof a.patch !== 'object' || Array.isArray(a.patch) || !Object.keys(a.patch).length) {
        throw Error('card.update requires a nonempty patch object, e.g. {id,patch:{profession:"..."}}')
      }
      const store = readStore()
      const card = store.sessions.find((c) => c.id === a.id)
      if (!card) throw new Error('Unknown employee')
      if (
        (a.patch?.cwd !== undefined && a.patch.cwd !== card.cwd) ||
        a.patch?.directoryMode !== undefined ||
        (a.patch?.folderName !== undefined && a.patch.folderName !== card.folderName) ||
        (a.patch?.hostId !== undefined && a.patch.hostId !== card.hostId)
      ) {
        throw new Error('员工工作目录和宿主创建后不能更换')
      }
      assertManagementKind(card, hasGlobalRole(store.access, card), employeeSettings(store, card).mode === 'cloud')
      const patch = { ...a.patch }
      const unchangedAvatar = patch.avatar === card.avatar && patch.character === undefined && patch.avatarStyle === undefined
      const avatar = unchangedAvatar ? patch.avatar : resolveAvatar(patch, activeAvatarIds())
      if (avatar !== undefined) patch.avatar = avatar
      if (patch.profession !== undefined) patch.role = professionValue(patch)
      if (patch.accessMode !== undefined) throw Error('Use card.access-mode')
      if (patch.kind !== undefined && patch.kind !== (card.kind ?? 'worker')) throw new Error('员工职位创建后不可更改')
      if (patch.chatProvider !== undefined || patch.chatMode !== undefined || patch.chromeProfile !== undefined) throw new Error('Web chat employees are no longer supported')
      if (patch.position !== undefined || patch.seatNumber !== undefined) throw Error('Coordinates and seats were removed')
      if (!Object.keys(employeeFields(patch, card)).length) throw Error('No editable profile fields in patch; use title, profession, role, avatar, accessory or color')
      assertEngineWorkspace(patch.engine ?? card.engine, employeeSettings(store, card).mode)
      if (patch.remote !== undefined) throw new Error('云主机连接不能在更新时修改')
      if (card.kind === 'cloud-native-worker') cloudNativeTarget(card)
      authorize('card.update', a, card.id)
      const updated = updateEmployee(card.id, patch)
      const next = updated.sessions.find((c) => c.id === card.id)!
      provisionEmployee(next.cwd, employeeRoot(updated, next)!, employeeSettings(updated, next))
      return updated
    },
    'card.rename': ({ args: a, s }) => {
      const id = s(a.cardId)
      const updated = updateEmployee(id, { title: s(a.title) })
      const card = updated.sessions.find((value) => value.id === id)!
      provisionEmployee(card.cwd, employeeRoot(updated, card)!, employeeSettings(updated, card))
      return updated
    },
    'card.remove': ({ args: a }) => removeEmployees(a.ids, a.deleteWorkspace === true),
  },
}
