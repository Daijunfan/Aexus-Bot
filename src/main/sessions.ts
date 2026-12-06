import {isAppAdministrator} from './application-authority'
import { attachmentPaths,attachmentInfo } from '../shared/message-attachments'
import { DIRECT_ATTACHMENT_PREFIX,DIRECT_UPLOAD_PREFIX } from '../shared/direct-messages'
import { directFileEndpoint,directUploadEndpoint } from './direct-messages'
import type { MessageReply } from '../shared/types'
import type { MessageQuote } from '../shared/message-quotes'
import { ENGINE_DEFINITIONS,isEngine,isNativeAcp,assertEngineWorkspace } from '../shared/engines'
import { assertEngineExecutable } from './engines/registry'
import { openEngine } from './engines/runtime'
import type { EngineDriver } from './engines/contract'
import { AsyncQueue } from './engines/session-support'
import {messageSourceView,SOURCE_VIEW_LABELS,type MessageSourceView} from '../shared/message-source'
import {employeeContextPrompt,confirmEmployeeContext,confirmClonedContext,clearPendingClonedContext,markEmployeeContextVerified,type PendingInstructions,type PendingClonedContext} from './employee-context'
import {messageSourcePrompt} from './message-source'
import { discussionPolicy as chatAcknowledgmentPolicy,discussionPrompt as chatTaskPrompt,discussionTarget,recordDiscussionDelivery as updateChatDelivery } from './discussion-context'
import { openDiscussionTool } from './discussion-tool'
import { prepareDocumentationTool,beginDocumentationRead,documentationReadStatus } from './documentation-tool'
import {prepareApiTool} from './api-tool'
import type { PrivateSendAttempt } from './private-send-receipts'
import type { SharedTaskContext as ChatTaskContext } from '../shared/chat-groups'
import { assertEmployeeReady,isInitializer,readyInitialization } from './initialization-state'
import { hasGlobalRole,assertManagementKind } from '../shared/management'
import { prepareRemoteAgentAccess,prepareRemoteEmployeeDocuments,closeRemoteAgentAccess } from './remote-agent-access'
import { employeeProcessOptions } from './agent-process-isolation'
import { delegationFor,validateDelegation,authorizeSlash,requestContext } from './authorization'
import type { Delegation,CurrentTask } from '../shared/management'
import { activityPreview,employeeActivity } from '../shared/activity'
import { dirname } from 'node:path'
import { closeNativeCodexSession } from './codex-native'
import { workspaceFiles } from './files'
import { type RemoteTarget } from '../shared/remote'
import { checkRemote,prepareRemote,resolveEmployeeWorkspace,remoteFiles,type RemoteLaunch } from './tunnel'
export {AsyncQueue,sandboxFor,codexEffort} from './engines/session-support'
// The session registry and every operation that can be performed on a live
// session. Both frontends drive this: the Electron main process (IPC) and the
// local socket server (CLI). Emitting is injected so neither frontend is baked in.

import type {
PermissionMode,
Query,SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import { activeModel,modelEfforts,supportsFast,mergeCommands,engineCommands } from '../shared/engine-commands'
import type { EffortLevel,ModelInfo,SlashCommand,ImageInput,EmployeeKind,NativeOrigin } from '../shared/types'
import { type SandboxMode } from './codex'
import { deepSeekProvider,deepSeekModel,deepSeekEffort,cachedLocalClaudeModels,type DeepSeekProvider } from './claude-provider'
import { prepareWorkspacePlugins } from './plugins/runtime'
import { patchSession, readStore, readStoreReadOnly } from './store'
import {catalogReadOnly as chatCatalog} from './chat-group-store'
import type {NativeInputContext} from '../shared/message-source'
import { conversation,forget,restoreTranscript,saveTranscript,resolveMessageReply } from './transcripts'
import { approvalsFor,cancelApprovals } from './approvals'
import { employeeSettings,nativeSessionRefs,type Session,type StoredSession } from '../shared/types'
import type { SessionDeltaEvent,SessionDeltaOp } from '../shared/session-delta'
import { centralizedWorkspacesRoot,employeeRoot,employeeWorkspace,executionEmployee,cloudRelative } from './workspaces'
import { provisionEmployee,ensureEmployeeBootstrap,employeeInstructions } from './plugins/documents'
import { checkCloudNative,cloudNativeTarget } from './cloud-native'

const removingEmployees=new Set<string>()
export function beginEmployeeRemoval(id:string){if(removingEmployees.has(id))throw new Error('员工正在移除中');removingEmployees.add(id)}
export function endEmployeeRemoval(id:string){removingEmployees.delete(id)}
export function assertNotRemoving(id?:string){if(id&&(removingEmployees.has(id)||readStoreReadOnly().sessions.find(c=>c.id===id)?.deleting))throw new Error('员工正在移除中，无法打开会话')}


export type Engine = import('../shared/engines').EngineId

export type Live = {
  driver:EngineDriver
  privateSend?:PrivateSendAttempt
  privateInitialization?:boolean
  acknowledging?:boolean
  bootstrapInstructions?:string
  pendingInstructions?:PendingInstructions
  pendingClonedContext?:PendingClonedContext
  clonedTurnHadOutput?:boolean
  clonedTurnNativeBefore?:string
  cardId: string
  currentTask?:CurrentTask
  steeredChats?:ChatTaskContext[]
  pendingSteeredChats?:ChatTaskContext[]
  lastTurnOutcome?:{taskId:string;status:'completed'|'failed'|'interrupted';error?:string}
  preparingInput?:boolean
  steeringInFlight?:number
  kind: EmployeeKind
  nativeOrigin?:NativeOrigin
  engine: Engine
  q: Query
  input: AsyncQueue<SDKUserMessage>
  sessionId: string | null
  /** Codex thread id, used to resume; Claude does not need it. */
  threadId?: string
  cwd: string
  workRoot?: string
  permissionRoot?: string
  remote?:RemoteTarget|null
  nativeRemote?:RemoteTarget
  remoteLaunch?:RemoteLaunch
  provider?:DeepSeekProvider
  model?: string
  thinkingEnabled: boolean
  planMode?: boolean
  remoteAdmin?: boolean
  fastMode?: boolean
  effort?: EffortLevel
  sandbox: SandboxMode
  /** Environment applied when the session started, reused for stored cards. */
  permissionMode: PermissionMode
  /** Codex runs one child process per turn, so turns are queued rather than pushed. */
  running: boolean
  queueDispatching?: boolean
  nativeTasks?:Record<string,{processId:string;command:string;cwd:string;status:string}>
  nativeContinuation?:boolean
  pendingMessages?: {id:string;text:string;images?:string[];files?:string[];delegation?:Delegation;sourceView?:MessageSourceView;chat?:ChatTaskContext;replyTo?:string;replyQuote?:MessageQuote;crossReply?:MessageReply}[]
  queue: {text:string;images?:ImageInput[];taskId?:string}[]
  abort?: AbortController
  finished?: Promise<void>
}

/** Broadcast an event to whoever is listening (GUI windows, CLI clients). */
export type Emitter = (channel: string, payload: unknown) => void

const privateTurns=new Map<string,Emitter>()
const nativeInputs=new Map<string,{text:string;images?:string[];files?:import('../shared/message-attachments').MessageAttachment[];author?:import('../shared/management').PrincipalRef;reply?:import('../shared/types').MessageReply;taskId?:string;sourceView?:MessageSourceView}>()
function nativeInputContext(state:Live,prompt:string,directOverride?:string,sourceOverride?:MessageSourceView|null,chatOverride?:ChatTaskContext):NativeInputContext{
 const task=state.currentTask,directId=sourceOverride!==undefined?directOverride:task?.directMessageId,source=sourceOverride!==undefined?sourceOverride:task?.sourceView
 const effectiveChat=chatOverride??(sourceOverride===undefined?task?.chat:undefined)
 const sender=chatOverride?requestContext().principal:sourceOverride!==undefined?requestContext().principal:task?.delegation.requestedBy,name=sender?.kind==='agent'?readStoreReadOnly().sessions.find(c=>c.id===sender.employeeId)?.title??'Former teammate':'User'
 let origin:NativeInputContext['origin']
 if(directId)origin={kind:'direct',name,id:state.cardId,messageId:directId}
 else if(effectiveChat&&'groupId' in effectiveChat)origin={kind:'group',id:effectiveChat.groupId,messageId:effectiveChat.messageId,name:chatCatalog().groups.find(g=>g.id===effectiveChat.groupId)?.name??'Former group'}
 else if(effectiveChat&&'channelId' in effectiveChat)origin={kind:'channel',id:effectiveChat.channelId,messageId:effectiveChat.entryId,name:'Channel'}
 else origin={kind:source==='news'?'news':'company',name:SOURCE_VIEW_LABELS[source??'messages']}
 return {origin,phase:state.acknowledging?'read':'work',prompt}
}
let broadcast: Emitter = () => {}
const observers = new Set<Emitter>()

const SESSION_DELTA_COALESCE_MS = 16
type SessionDeltaState = {
  revision: number
  pendingText: string
  pendingItemIndex?: number
  pendingUpsert?: { itemIndex: number; item: unknown }
  pendingStatus?: string
  timer?: ReturnType<typeof setTimeout>
}
const deltaStates = new Map<string, SessionDeltaState>()

function getDeltaState(sessionId: string): SessionDeltaState {
  let st = deltaStates.get(sessionId)
  if (!st) {
    st = { revision: 0, pendingText: '' }
    deltaStates.set(sessionId, st)
  }
  return st
}

export function getSessionDeltaRevision(sessionId: string): number {
  return deltaStates.get(sessionId)?.revision ?? 0
}

function dispatchDeltaEvent(event: SessionDeltaEvent): void {
  broadcast('session:delta', event)
  for (const listener of observers) listener('session:delta', event)
}

export function flushSessionDelta(sessionId: string): void {
  const st = deltaStates.get(sessionId)
  if (!st) return
  if (st.timer) {
    clearTimeout(st.timer)
    st.timer = undefined
  }
  const now = Date.now()
  if (st.pendingText) {
    const baseRevision = st.revision
    const nextRevision = baseRevision + 1
    st.revision = nextRevision
    const textDelta = st.pendingText
    const itemIndex = st.pendingItemIndex
    st.pendingText = ''
    st.pendingItemIndex = undefined
    dispatchDeltaEvent({
      sessionId,
      baseRevision,
      nextRevision,
      op: 'append-text',
      itemIndex,
      textDelta,
      timestamp: now,
    })
  }
  if (st.pendingUpsert) {
    const baseRevision = st.revision
    const nextRevision = baseRevision + 1
    st.revision = nextRevision
    const { itemIndex, item } = st.pendingUpsert
    st.pendingUpsert = undefined
    dispatchDeltaEvent({
      sessionId,
      baseRevision,
      nextRevision,
      op: 'upsert-item',
      itemIndex,
      item,
      timestamp: now,
    })
  }
  if (st.pendingStatus !== undefined) {
    const baseRevision = st.revision
    const nextRevision = baseRevision + 1
    st.revision = nextRevision
    const status = st.pendingStatus
    st.pendingStatus = undefined
    dispatchDeltaEvent({
      sessionId,
      baseRevision,
      nextRevision,
      op: 'status',
      status,
      timestamp: now,
    })
  }
}

function queueSessionDelta(
  sessionId: string,
  op: SessionDeltaOp,
  data: { itemIndex?: number; textDelta?: string; item?: unknown; status?: string },
  immediate = false,
): void {
  const st = getDeltaState(sessionId)
  if (op === 'append-text') {
    if (st.pendingUpsert) flushSessionDelta(sessionId)
    if (st.pendingText && st.pendingItemIndex !== data.itemIndex) flushSessionDelta(sessionId)
    st.pendingItemIndex = data.itemIndex
    st.pendingText += data.textDelta ?? ''
  } else if (op === 'upsert-item') {
    if (st.pendingText) flushSessionDelta(sessionId)
    if (st.pendingUpsert && st.pendingUpsert.itemIndex !== data.itemIndex) flushSessionDelta(sessionId)
    st.pendingUpsert = { itemIndex: data.itemIndex ?? 0, item: data.item }
  } else if (op === 'status') {
    st.pendingStatus = data.status
  }
  if (immediate) {
    flushSessionDelta(sessionId)
    return
  }
  if (!st.timer) {
    st.timer = setTimeout(() => {
      flushSessionDelta(sessionId)
    }, SESSION_DELTA_COALESCE_MS)
    st.timer.unref?.()
  }
}

function clearSessionDelta(sessionId: string): void {
  const st = deltaStates.get(sessionId)
  if (st?.timer) clearTimeout(st.timer)
  deltaStates.delete(sessionId)
}

function recordSessionDeltaFromEvent(channel: string, data: any): void {
  const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : undefined
  if (!sessionId) return
  if (channel === 'session:closed') {
    clearSessionDelta(sessionId)
    return
  }
  if (channel === 'session:turn-start') {
    queueSessionDelta(sessionId, 'status', { status: 'running' }, true)
    return
  }
  if (channel === 'session:turn-end' || channel === 'session:interrupted') {
    queueSessionDelta(sessionId, 'status', { status: 'idle' }, true)
    return
  }
  if (channel === 'session:error') {
    queueSessionDelta(sessionId, 'status', { status: 'error' }, true)
    return
  }
  if (channel === 'session:user') {
    const items = conversation(sessionId).items
    if (items.length) {
      queueSessionDelta(sessionId, 'upsert-item', { itemIndex: items.length - 1, item: items[items.length - 1] }, true)
    }
    return
  }
  if (channel === 'session:message') {
    const msg = data.message
    if (
      msg?.type === 'stream_event' &&
      msg.event?.type === 'content_block_delta' &&
      msg.event?.delta?.type === 'text_delta' &&
      typeof msg.event.delta.text === 'string'
    ) {
      const items = conversation(sessionId).items
      queueSessionDelta(sessionId, 'append-text', {
        itemIndex: Math.max(0, items.length - 1),
        textDelta: msg.event.delta.text,
      })
      return
    }
    if (msg?.type === 'result') {
      queueSessionDelta(sessionId, 'status', { status: msg.is_error ? 'error' : 'idle' }, true)
      return
    }
    if (
      msg?.type === 'assistant' ||
      msg?.type === 'user' ||
      msg?.type === 'tool_progress' ||
      (msg?.type === 'system' && (msg.subtype === 'local_command_output' || msg.subtype === 'task_notification'))
    ) {
      const items = conversation(sessionId).items
      if (items.length) {
        queueSessionDelta(sessionId, 'upsert-item', { itemIndex: items.length - 1, item: items[items.length - 1] })
      }
    }
    return
  }
  if (channel === 'session:codex' || channel === 'session:agent') {
    const ev = data.event
    if (!ev) return
    const textChunk =
      (ev.kind === 'text-delta' || ev.kind === 'delta' || ev.type === 'text_delta') &&
      typeof (ev.text ?? ev.delta) === 'string'
        ? String(ev.text ?? ev.delta)
        : undefined
    if (textChunk !== undefined) {
      const items = conversation(sessionId).items
      queueSessionDelta(sessionId, 'append-text', {
        itemIndex: Math.max(0, items.length - 1),
        textDelta: textChunk,
      })
      return
    }
    const items = conversation(sessionId).items
    if (items.length) {
      queueSessionDelta(sessionId, 'upsert-item', { itemIndex: items.length - 1, item: items[items.length - 1] })
    }
  }
}

function activeNativeSessionId(state:Live,card?:StoredSession):string|undefined{
  const acpId=card&&isNativeAcp(state.engine)?[...nativeSessionRefs(card)].reverse().find(ref=>ref.engine===state.engine)?.id:undefined
  const id=state.engine==='codex'?state.threadId??card?.threadId:state.sessionId??(state.engine==='claude'?card?.claudeSessionId:state.engine==='cline'?card?.clineSessionId:state.engine==='pi'?card?.piSessionId:acpId)
  return id?state.engine+':'+id:undefined
}

const emit: Emitter = (channel, payload) => {
  const data=payload as any,state=live.get(data?.sessionId)
  if(state?.pendingClonedContext&&!state.acknowledging&&!state.privateInitialization){
    if(
      (channel==='session:message'&&data.message?.type==='assistant')||
      (channel==='session:codex'&&['item/started','item/completed','item/agentMessage/delta'].includes(data.event?.method))||
      (channel==='session:agent'&&['text-delta','delta','text','tool-start','tool_call'].includes(data.event?.kind??data.event?.type))
    ){
      state.clonedTurnHadOutput=true
    }
  }
  const turnSucceeded=(channel==='session:result'&&data.success===true)||(channel==='session:message'&&data.message?.type==='result'&&!data.message.is_error&&data.message.subtype==='success')
  if(state&&!state.acknowledging&&((channel==='session:receipt'&&data.taskId===state.pendingInstructions?.taskId)||turnSucceeded))confirmEmployeeContext(state)
  if(state&&!state.acknowledging&&!state.privateInitialization&&turnSucceeded){confirmClonedContext(state);state.clonedTurnHadOutput=false;state.clonedTurnNativeBefore=undefined}
  if(state&&((channel==='session:result'&&data.success===false)||channel==='session:error'||channel==='session:interrupted'||channel==='session:closed')){
    if(state.pendingClonedContext&&!state.acknowledging&&!state.privateInitialization){
      const card=readStoreReadOnly().sessions.find(c=>c.id===state.cardId&&!c.deleting)
      const nativeNow=activeNativeSessionId(state,card)
      const boundDuringTurn=Boolean(nativeNow&&nativeNow!==state.clonedTurnNativeBefore)
      if((state.clonedTurnHadOutput||boundDuringTurn)&&card?.clonedContext?.pendingInjection){
        confirmClonedContext(state)
      }
    }
    state.pendingClonedContext=undefined
    state.clonedTurnHadOutput=false
    state.clonedTurnNativeBefore=undefined
  }
  const hidden=privateTurns.get((payload as {sessionId?:string})?.sessionId??'')
  if(hidden)hidden(channel,payload)
  if(hidden&&live.get((payload as {sessionId?:string})?.sessionId??'')?.acknowledging&&['session:message','session:agent','session:codex','session:turn-start','session:turn-end','session:error'].includes(channel))broadcast('session:context-event',{sessionId:(payload as any).sessionId,event:channel,payload})
  if((hidden||live.get((payload as {sessionId?:string})?.sessionId??'')?.privateInitialization)&&channel!=='session:changed'&&!(live.get((payload as {sessionId?:string})?.sessionId??'')?.acknowledging&&channel==='session:receipt'))return
  broadcast(channel, payload)
  for (const listener of observers) listener(channel, payload)
  recordSessionDeltaFromEvent(channel, data)
}
export function onSessionEvent(listener: Emitter) { observers.add(listener); return () => { observers.delete(listener) } }
const taskOwners = new Map<string, string>()
export function assertEmployeeControl(cardId: string, owner?: string, repairFailed=false) {
  if(!repairFailed||readStoreReadOnly().sessions.find(card=>card.id===cardId)?.initialization?.status!=='failed')assertEmployeeReady(cardId)
  if (taskOwners.has(cardId) && taskOwners.get(cardId) !== owner) throw new Error('Employee is reserved by a scheduled task; cancel that run first')
}
export function reserveEmployee(cardId: string, owner: string) {
  assertNotRemoving(cardId)
  assertEmployeeControl(cardId)
  const card = readStoreReadOnly().sessions.find(c => c.id === cardId)
  if (!card) throw new Error('Unknown employee')
  if ([...live].some(([id,s]) => s.cardId === cardId && (s.running||s.acknowledging||s.queueDispatching||s.pendingMessages?.length||approvalsFor(id).length))) throw new Error('Employee is busy')
  taskOwners.set(cardId, owner)
  return () => { if (taskOwners.get(cardId) === owner){taskOwners.delete(cardId);for(const [id,state] of live)if(state.cardId===cardId)dispatchQueued(state,id)} }
}
export function setEmitter(fn: Emitter): void {
  broadcast = fn
}

const live = new Map<string, Live>()

export function newSessionId(): string {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function getLive(id: string): Live | undefined {
  return live.get(id)
}

export function findLiveByCardId(cardId: string): { id: string; session: Live } | undefined {
  for (const [id, session] of live.entries()) {
    if (session.cardId === cardId) return { id, session }
  }
  return undefined
}

export function listLive(): { id: string; engine: Engine; cwd: string }[] {
  return [...live.entries()].map(([id, s]) => ({ id, engine: s.engine, cwd: s.cwd }))
}

export {buildOptions} from './engines/claude-options'

export type StartArgs = {
  delegation?:Delegation
  cardId?: string
  kind?:EmployeeKind
  remote?:RemoteTarget|null
  hostId?: string
  remoteDir?: string
  title?: string
  directoryMode?: string
  engine?: Engine
  cwd?: string
  model?: string
  permissionMode?: PermissionMode
  thinking?: boolean
  planMode?: boolean
  remoteAdmin?: boolean
  fastMode?: boolean
  effort?: EffortLevel
  clineSessionId?:string
  piSessionId?:string
  claudeSessionId?: string
  threadId?: string
}

const openingSessions=new Map<string,Promise<{sessionId:string;cwd:string;engine:Engine}>>()
export async function startSession(args:StartArgs={},owner?:string){
  assertEmployeeReady(args.cardId)
  if(!args.cardId)return startSessionInner(args,owner)
  const existing=openingSessions.get(args.cardId);if(existing)return existing
  const pending=startSessionInner(args,owner);openingSessions.set(args.cardId,pending)
  try{return await pending}finally{openingSessions.delete(args.cardId)}
}
async function startSessionInner(args: StartArgs = {}, owner?: string): Promise<{ sessionId: string; cwd: string; engine: Engine }> {
  const openingDelegation=args.delegation
  assertNotRemoving(args.cardId)
  let card = args.cardId ? readStore().sessions.find((c) => c.id === args.cardId) : undefined
  if (args.cardId && !card) throw new Error(`no such card ${args.cardId}`)
  if (card && card.kind!=='cloud-native-worker' && card.engine === 'codex' && employeeSettings(readStore(),card).mode === 'cloud' && card.codexExecution !== 'native-v1') {
    // Old MCP instructions/tools are already in native history. Start a clean context,
    // retaining the original native ID for deletion and the host's visible transcript.
    const next=patchSession(card.id,{nativeSessions:nativeSessionRefs(card),threadId:undefined,codexExecution:'native-v1'})
    card=next.sessions.find(c=>c.id===card!.id)!
  }
  if (card) {
    assertManagementKind(card,hasGlobalRole(readStore().access,card),employeeSettings(readStore(),card).mode==='cloud')
    ensureEmployeeBootstrap(card,readStore())
    if(card.accessMode==='isolated')employeeProcessOptions(card.id)
    if(card.kind==='cloud-native-worker')cloudNativeTarget(card)
    employeeWorkspace(readStore(),card.cwd,card.id)
    const existing = [...live.entries()].find(([, s]) => s.cardId === card.id)
    if(existing){if(existing[1].engine===card.engine&&existing[1].kind===(card.kind??'worker')&&JSON.stringify(existing[1].remote??null)===JSON.stringify(executionEmployee(readStore(),card).remote))return {sessionId:existing[0],cwd:existing[1].remote?.directory??existing[1].cwd,engine:existing[1].engine};await closeSession(existing[0])}
    assertEmployeeControl(card.id, owner)
    args = { ...card, cardId: card.id }
  }
  const sessionId = newSessionId()
  const storeValue=readStore()
  const config=card?employeeSettings(storeValue,card):employeeSettings(storeValue,{workspaceMode:args.hostId?'cloud':'local',hostId:args.hostId,remoteRoot:args.remoteDir,directoryMode:args.directoryMode as any})
  const root=card?employeeRoot(storeValue,card):config.mode==='cloud'?config.directory:centralizedWorkspacesRoot(storeValue)
  if(!card&&args.remote!==undefined&&args.remote!==null)throw new Error('云主机连接请通过 hostId 指定已登记的云主机')
  const resolved=!card?await resolveEmployeeWorkspace(storeValue,{title:args.title||`New ${args.engine==='codex'?'Codex':'Claude'} session`,cwd:args.cwd,directoryMode:args.directoryMode,hostId:args.hostId,remoteDir:args.remoteDir}):undefined
  const cwd = card?employeeWorkspace(storeValue,card.cwd,card.id):resolved!.cwd
  assertEngineWorkspace(card?.engine??args.engine??'claude',config.mode,card?.kind??args.kind??'worker')
  const remote=config.mode==='cloud'?{...(resolved?.remote??config.remote!),directory:cwd}:null
  const kind=card?.kind??'worker',nativeRemote=kind==='cloud-native-worker'?cloudNativeTarget(card!).target:undefined
  if(nativeRemote&&card)await checkCloudNative(card.hostId!,card.engine,cloudRelative(config,cwd))
  if(!remote)provisionEmployee(cwd,root!,config)
  const workRoot=config.mode==='work'?root:undefined,permissionRoot=workRoot?dirname(workRoot):undefined
  if(workRoot)await prepareWorkspacePlugins(cwd,config.pluginId!,card?.id??sessionId)
  const controlBin=remote&&card?await prepareRemoteAgentAccess(card.id,remote):undefined
  if(remote&&card&&!controlBin)await prepareRemoteEmployeeDocuments(card.id,remote)
  const remoteLaunch=remote&&!nativeRemote?(await checkRemote(remote),['claude','cline','pi'].includes(args.engine??'claude')?await prepareRemote(card?.id??sessionId,'claude',{...remote,cliBin:controlBin}):undefined):undefined
  const latest=readStore(),latestConfig=card?employeeSettings(latest,card):config
  if(card&&(employeeRoot(latest,card)!==root||latestConfig.mode!==config.mode||latestConfig.pluginId!==config.pluginId||JSON.stringify(latestConfig.remote)!==JSON.stringify(config.remote)))throw new Error('工作区配置已变更，请重新打开会话')
  if(card&&!latest.sessions.some(c=>c.id===card.id&&c.cwd===card.cwd&&c.engine===card.engine&&JSON.stringify(executionEmployee(latest,c).remote)===JSON.stringify(remote)))throw new Error('员工已被移除或调整目录，请重新打开会话')
  if(card){const existing=[...live.entries()].find(([,s])=>s.cardId===card.id);if(existing)return {sessionId:existing[0],cwd:existing[1].remote?.directory??existing[1].cwd,engine:existing[1].engine}}
  assertNotRemoving(card?.id)
  if(!remote)employeeWorkspace(readStore(),cwd,card?.id,false)
  const engine: Engine = args.engine ?? 'claude'
  if(!nativeRemote)await assertEngineExecutable(engine)
  if (!isEngine(engine)) throw new Error(`Unknown engine: ${engine}`)
  if (engine === 'codex') args = { ...args, effort: card?args.effort:(args.effort??'low') }
  const provider=engine==='claude'&&!nativeRemote?deepSeekProvider(remote?undefined:cwd):undefined
  if(provider)args={...args,model:deepSeekModel(provider,args.model||'deepseek-flash'),thinking:args.thinking??false,effort:provider.customPicker?args.effort:deepSeekEffort(args.effort),fastMode:false}
  const permissionMode = args.permissionMode ?? readStore().preferences?.defaultPermissionMode ?? 'bypassPermissions'
  const cardId = card?.id ?? sessionId
  validateDelegation(openingDelegation,cardId)
  patchSession(cardId, {
    ...card,...(!card?{initialization:readyInitialization({mode:'local',docsVerified:false}),createdBy:requestContext().principal,managementRole:'employee' as const,accessMode:'trusted' as const}:{}), engine, cwd, workspaceMode: card?.workspaceMode ?? (config.mode === 'build' ? 'local' : config.mode), ...(card?.hostId ?? config.hostId ? { hostId: card?.hostId ?? config.hostId } : {}), ...(card?.remoteRoot ?? resolved?.remoteRoot ?? config.directory ? { remoteRoot: card?.remoteRoot ?? resolved?.remoteRoot ?? config.directory } : {}), ...(card?.pluginId ?? config.pluginId ? { pluginId: card?.pluginId ?? config.pluginId } : {}), remote:undefined,
    threadId:args.threadId,claudeSessionId:args.claudeSessionId,
    title: args.title || `New ${engine === 'codex' ? 'Codex' : 'Claude'} session`,
    createdAt: card?.createdAt ?? Date.now(), model: args.model, effort: args.effort,
    permissionMode, planMode:args.planMode??false,fastMode:args.fastMode??false,remoteAdmin:args.remoteAdmin??false, thinking: engine === 'claude' && args.thinking !== false
  })
  const access=employeeProcessOptions(cardId)
  if(access.profile&&(engine==='codex'||engine==='claude'))patchSession(cardId,{nativeConfigRoot:engine==='codex'?access.env.CODEX_HOME:access.env.CLAUDE_CONFIG_DIR})
  restoreTranscript(sessionId, cardId, engine)

  const opened=await openEngine({args,card,kind,engine,cardId,sessionId,cwd,workRoot,permissionRoot,remote,nativeRemote,remoteLaunch,provider,permissionMode,host:{register:(id,state)=>live.set(id,state),isOpen:id=>live.has(id),metadata:id=>info.get(id),isPrivateTurn:id=>privateTurns.has(id),emit,rememberMeta,rememberTerminalCommands,sessionInfo,dispatchQueued}})
  const state=require_(sessionId),send=state.driver.send.bind(state.driver)
  state.driver.send=(prompt,images,taskId)=>{if(!state.privateInitialization)broadcast('session:input-context',{sessionId,context:nativeInputContext(state,prompt),body:nativeInputs.get(sessionId),taskId});send(prompt,images,taskId)}
  prepareDocumentationTool(require_(sessionId))
  prepareApiTool(require_(sessionId),sessionId,()=>emit('session:changed',{sessionId}))
  // New cards are ready immediately via local bootstrap; no blocking hidden model turn is forced.
  return opened
}

const queuedPrivateSends=new Map<string,PrivateSendAttempt>()
export function privateSendQueued(employeeId:string,queueId:string){return [...live.values()].some(state=>state.cardId===employeeId&&(state.pendingMessages?.some(message=>message.id===queueId)||state.privateSend?.queueId===queueId))}
export function isSessionQueueing(employeeId:string){return taskOwners.has(employeeId)||[...live.values()].some(state=>state.cardId===employeeId&&(state.running||state.acknowledging||state.queueDispatching||!!state.pendingMessages?.length))}
function interruptQueuedPrivateSend(id:string,reason:string){const attempt=queuedPrivateSends.get(id);try{attempt?.interrupted(reason)}catch(error){return error}finally{queuedPrivateSends.delete(id)}}
function dispatchQueued(s:Live,id:string){
  if(!live.has(id)||taskOwners.has(s.cardId)||s.running||s.acknowledging||s.queueDispatching||(s.steeringInFlight??0)>0||!s.pendingMessages?.length)return
  s.queueDispatching=true
  const next=s.pendingMessages.shift()!,privateSend=queuedPrivateSends.get(next.id);queuedPrivateSends.delete(next.id);rememberMeta(id,{pendingMessages:[...s.pendingMessages]})
  void sendMessage(id,next.text,undefined,next.images,next.delegation,next.chat,next.replyTo,next.replyQuote,next.crossReply,next.files,privateSend,next.sourceView).then(sent=>{if(!sent)privateSend?.interrupted('Private message preparation was interrupted. It was not replayed.')}).catch(error=>{try{privateSend?.failed(error)}catch(saveError){emit('session:error',{sessionId:id,message:String(saveError)})};updateChatDelivery(s.cardId,next.chat,{status:'failed',error:String(error)});if(!next.delegation?.groupNotice&&!next.delegation?.channelNotice)emit('session:error',{sessionId:id,message:String(error)})}).finally(()=>{s.queueDispatching=false;if(!s.running)queueMicrotask(()=>dispatchQueued(s,id))})
}
function isGroupNotice(delegation:Delegation,chat:ChatTaskContext|undefined,employeeId:string){
  const notice=delegation.groupNotice??delegation.channelNotice
  if(notice&&(!chat||notice.employeeId!==employeeId||('groupId' in notice? !('groupId' in chat)||notice.groupId!==chat.groupId||notice.messageId!==chat.messageId:!('channelId' in chat)||notice.channelId!==chat.channelId||notice.entryId!==chat.entryId)))throw Error('Shared awareness scope does not match this message')
  if(chat&&(chatAcknowledgmentPolicy(chat,employeeId).mode==='awareness')!==!!notice)throw Error('Shared delivery mode does not match its delegation')
  return !!notice
}
export function enqueueMessage(id:string,text:string,images:string[]=[],delegation?:Delegation,chat?:ChatTaskContext,replyTo?:string,replyQuote?:MessageQuote,crossReply?:MessageReply,filePaths:string[]=[],privateSend?:PrivateSendAttempt,sourceView?:MessageSourceView){
  const s=require_(id);assertNotRemoving(s.cardId);assertEmployeeReady(s.cardId)
  if(!Array.isArray(images)||images.some(p=>typeof p!=='string'))throw new Error('images 必须是工作目录内的图片路径数组')
  filePaths=attachmentPaths(filePaths)
  if(!text.trim()&&!images.length&&!filePaths.length)throw new Error('Message cannot be empty')
  delegation??=delegationFor(s.cardId);validateDelegation(delegation,s.cardId)
  const notice=isGroupNotice(delegation,chat,s.cardId)
  const nativeControl=!chat&&!privateSend?.directMessageId&&(s.engine==='claude'&&text.startsWith('/')||s.engine==='codex'&&/^\/(compact|review)(?:\s|$)/.test(text)||s.engine==='antigravity'&&!!sessionInfo(id)?.commands?.some(command=>command.name===text.match(/^\/([^\s]+)/)?.[1]))
  if(!notice&&!privateSend?.directMessageId)authorizeSlash(text,s.cardId,delegation)
  sourceView=messageSourceView(sourceView)
  if(crossReply){if(!isAppAdministrator(delegation.requestedBy))throw Error('Only the user or Secretary may quote another conversation')}else resolveMessageReply(id,replyTo,replyQuote)
  if(replyTo!==undefined&&text.startsWith('/'))throw Error('Replies require a regular message, not a slash command')
  const entry={id:newSessionId(),text,images,...(filePaths.length?{files:filePaths}:{}),delegation,...(sourceView?{sourceView}:{}),chat,...(replyTo!==undefined?{replyTo,replyQuote,...(crossReply?{crossReply}:{})}:{})}
  if(privateSend){privateSend.queued(entry.id);queuedPrivateSends.set(entry.id,privateSend)}
  ;(s.pendingMessages??=[]).push(entry)
  rememberMeta(id,{pendingMessages:[...s.pendingMessages]});dispatchQueued(s,id);return entry
}
const sameSharedChat=(a?:ChatTaskContext,b?:ChatTaskContext)=>!!a&&!!b&&('groupId' in a&&'groupId' in b?a.groupId===b.groupId&&a.messageId===b.messageId:'channelId' in a&&'channelId' in b&&a.channelId===b.channelId&&a.entryId===b.entryId)
export function canSteerGroupMember(employeeId:string,groupId:string,topicId?:string):{ok:true;sessionId:string}|{ok:false;reason:string}{
  if(taskOwners.has(employeeId))return {ok:false,reason:'Employee is reserved by a scheduled task'}
  const found=findLiveByCardId(employeeId)
  if(!found||!found.session.running)return {ok:false,reason:'Recipient is not currently running a turn'}
  const {id,session:s}=found
  if(s.privateInitialization)return {ok:false,reason:'Recipient is initializing'}
  if(s.preparingInput)return {ok:false,reason:'Recipient is preparing attachments'}
  if(s.acknowledging)return {ok:false,reason:'Wait for group acknowledgment, or keep this message queued instead'}
  if(!ENGINE_DEFINITIONS[s.engine]?.capabilities.steer)return {ok:false,reason:'This engine does not support steering; keep the message queued instead'}
  const activeChat=s.currentTask?.chat
  if(!activeChat||!('groupId' in activeChat)||activeChat.groupId!==groupId||s.currentTask?.delegation?.groupNotice||s.currentTask?.delegation?.channelNotice)return {ok:false,reason:'Recipient is running a turn in another conversation'}
  if((activeChat.topicId??'general')!==(topicId??'general'))return {ok:false,reason:'Recipient is running a turn in another topic'}
  return {ok:true,sessionId:id}
}
export type SteerChatResult={sessionId:string;taskId?:string;settled?:{status:'completed'|'failed'|'interrupted';error?:string}}
export async function steerChatMessage(employeeId:string,chat:import('../shared/chat-groups').ChatTaskContext,promptText:string,displayText:string,delegation:Delegation,options?:{queueId?:string;requireQueued?:boolean}):Promise<SteerChatResult>{
  if(!displayText.trim())throw Error('Provide non-empty text to steer')
  const check=canSteerGroupMember(employeeId,chat.groupId,chat.topicId)
  if(!check.ok)throw Error(check.reason)
  const id=check.sessionId,s=require_(id)
  assertEmployeeControl(s.cardId)
  validateDelegation(delegation,s.cardId)
  if(sameSharedChat(s.currentTask?.chat,chat)||s.steeredChats?.some(item=>sameSharedChat(item,chat))||s.pendingSteeredChats?.some(item=>sameSharedChat(item,chat)))throw Error('Message is already running in the active turn')
  const expectedTaskId=s.currentTask?.messageId
  const pending=s.pendingMessages??[]
  const queuedIndex=pending.findIndex(item=>(options?.queueId&&item.id===options.queueId)||sameSharedChat(item.chat,chat))
  if(options?.requireQueued&&queuedIndex<0)throw Error('Queued message is no longer pending')
  const removedEntry=queuedIndex>=0?pending.splice(queuedIndex,1)[0]:undefined
  const prepared=employeeContextPrompt(s,promptText,expectedTaskId,{includeClonedContext:false})
  s.steeringInFlight=(s.steeringInFlight??0)+1
  const pendingSteered=(s.pendingSteeredChats??=[])
  pendingSteered.push(chat)
  try{
    await s.driver.steer(prepared.text)
  }catch(error){
    if(removedEntry){
      const queue=(s.pendingMessages??=[])
      queue.splice(Math.min(queuedIndex,queue.length),0,removedEntry)
      rememberMeta(id,{pendingMessages:[...queue]})
    }
    throw error
  }finally{
    const pIdx=s.pendingSteeredChats?.indexOf(chat)??-1
    if(pIdx>=0)s.pendingSteeredChats!.splice(pIdx,1)
    if(s.pendingSteeredChats&&s.pendingSteeredChats.length===0)s.pendingSteeredChats=undefined
    s.steeringInFlight=Math.max(0,(s.steeringInFlight??1)-1)
    if(!s.running&&!s.steeringInFlight)queueMicrotask(()=>dispatchQueued(s,id))
  }
  if(prepared.pending)confirmEmployeeContext(s,prepared.pending)
  if(removedEntry)rememberMeta(id,{pendingMessages:[...(s.pendingMessages??[])]})
  const stillSameTurn=live.get(id)===s&&s.running&&s.currentTask?.messageId===expectedTaskId
  if(stillSameTurn&&!s.steeredChats?.some(item=>sameSharedChat(item,chat)))(s.steeredChats??=[]).push(chat)
  emit('session:user',{sessionId:id,text:displayText,author:delegation.requestedBy})
  broadcast('session:input-context',{sessionId:id,context:nativeInputContext(s,promptText,undefined,undefined,chat)})
  const settled=!stillSameTurn
    ?(expectedTaskId&&s.lastTurnOutcome?.taskId===expectedTaskId
      ?{status:s.lastTurnOutcome.status,...(s.lastTurnOutcome.error?{error:s.lastTurnOutcome.error}:{})}
      :{status:'completed' as const})
    :undefined
  return {sessionId:id,taskId:expectedTaskId,...(settled?{settled}:{})}
}
export async function steerMessage(id:string,text:string,sourceView?:MessageSourceView,directMessageId?:string){
  sourceView=messageSourceView(sourceView)
  const s=require_(id);assertEmployeeControl(s.cardId)
  if(s.acknowledging)throw Error('Wait for group acknowledgment, or queue this message instead.')
  if(!s.running||!text.trim())throw new Error('请在任务运行时追加非空指令')
  const engineText=messageSourcePrompt(sourceView,text)
  const prepared=employeeContextPrompt(s,engineText,s.currentTask?.messageId,{includeClonedContext:false})
  await s.driver.steer(prepared.text)
  if(prepared.pending)confirmEmployeeContext(s,prepared.pending)
  emit('session:user',{sessionId:id,text,author:requestContext().principal,...(sourceView?{sourceView}:{})});broadcast('session:input-context',{sessionId:id,context:nativeInputContext(s,engineText,directMessageId,sourceView??null)});return true
}
export async function backgroundProcesses(id:string,processId?:string,stop=false){
  const s=require_(id);if(stop)assertEmployeeControl(s.cardId)
  return s.driver.background(processId,stop)
}
export function queuedMessages(id:string){return [...(require_(id).pendingMessages??[])]}
export function removeQueuedMessage(id:string,messageId:string){
  const s=require_(id);assertNotRemoving(s.cardId);assertEmployeeReady(s.cardId);let receiptError:unknown;const removed=s.pendingMessages?.find(message=>message.id===messageId);if(removed){receiptError=interruptQueuedPrivateSend(removed.id,'The queued private message was cancelled. It was not replayed.');updateChatDelivery(s.cardId,removed.chat,{status:'interrupted',error:'Queued message cancelled'})};s.pendingMessages=(s.pendingMessages??[]).filter(m=>m.id!==messageId)
  rememberMeta(id,{pendingMessages:[...s.pendingMessages]});if(receiptError)throw receiptError;return queuedMessages(id)
}
export async function setPlanMode(id:string,enabled:boolean,owner?:string){
  const s=require_(id);assertEmployeeControl(s.cardId,owner)
  if(s.running)throw new Error('请先等待当前任务结束或停止任务')
  await s.driver.setPlan(enabled)
  s.planMode=enabled;if(!owner)patchSession(s.cardId,{planMode:enabled});rememberMeta(id,{planMode:enabled});return true
}

function require_(id: string): Live {
  const s = live.get(id)
  if (!s) throw new Error(`unknown session ${id}`)
  return s
}

/** Deterministic slash commands never become model prompts. */
async function runSessionCommand(id:string,text:string,owner?:string,delegation?:Delegation,sourceView?:MessageSourceView):Promise<boolean>{
  const match=text.trim().match(/^\/(\S+)(?:\s+([\s\S]*))?$/);if(!match)return false
  const s=require_(id),meta=sessionInfo(id)!,name=match[1],value=match[2]?.trim()??''
  if(s.engine==='codex'&&['compact','review'].includes(name)){if(name==='compact'&&(!s.threadId||value))throw new Error('用法：/compact，需要已有会话内容');return false}
  const command=mergeCommands([],s.engine,activeModel(meta.models,s.model)).find(c=>c.name===name||c.aliases?.includes(name))
  if(!command){
    const native=meta.commands.find(c=>c.name===name||c.aliases?.includes(name))
    if(native&&(s.engine==='antigravity'||s.engine==='claude'&&!meta.terminalCommands?.includes(native.name)))return false
    throw new Error(`/${name} 当前不可通过此引擎的会话 API 执行。输入 /help 查看可用命令。`)
  }
  let result=''
  switch(command.name){
    case 'new':{
      if(value)throw new Error('用法：/new 或 /clear')
      await closeNativeCodexSession(id)
      patchSession(s.cardId,{nativeSessions:[],threadId:undefined,claudeSessionId:undefined,clineSessionId:undefined,piSessionId:undefined,piSessionFile:undefined,nativeOwnership:undefined,instructionContext:undefined})
      clearPendingClonedContext(s.cardId,s)
      s.threadId=undefined
      s.sessionId=null
      s.running=false
      rememberMeta(id,{threadId:undefined,busy:false})
      emit('session:message',{sessionId:id,message:{type:'conversation_reset'}})
      result='已开始新的上下文，员工和工作目录保持不变。';break
    }
    case 'fork':{if(!value){result='用法：/fork 新员工名称。也可点击上方「克隆员工」选择工作目录。';break}if(owner)throw new Error('请通过 card.clone 在任务外克隆员工');const clone=await import('./employees').then(m=>m.cloneEmployee(s.cardId,{title:value}));result=`已克隆员工：${clone.title}\n员工 ID：${clone.id}\n工作目录：${clone.cwd}`;break}
    case 'plan':{await setPlanMode(id,true,owner);if(value)return sendMessage(id,value,owner,[],delegation,undefined,undefined,undefined,undefined,[],undefined,sourceView);result='计划模式已开启。使用 /normal 返回执行模式。';break}
    case 'normal':await setPlanMode(id,false,owner);result='已返回执行模式。';break
    case 'ps':result=JSON.stringify(await backgroundProcesses(id),null,2);break
    case 'stop':await backgroundProcesses(id,undefined,true);result='已停止此员工的后台终端。';break
    case 'skills':case 'mcp':case 'account':case 'usage':{result=JSON.stringify(await import('./engine-tools').then(m=>m.inspectEngine(id,command.name)),null,2);break}
    case 'help':result=meta.commands.filter(c=>!meta.terminalCommands?.includes(c.name)).map(c=>`/${c.name} ${c.argumentHint} — ${c.description}`).join('\n');break
    case 'status':result=JSON.stringify({engine:s.engine,model:s.model,effort:s.effort??'default',planMode:s.planMode??false,fastMode:s.fastMode??false,fastModeState:meta.fastModeState,fastModeDisabledReason:meta.fastModeDisabledReason,permission:s.permissionMode,cwd:s.cwd,nativeSessionId:s.threadId??s.sessionId},null,2);break
    case 'model':{
      const models=sessionModels(s,id)
      if(!value){result=models.map(m=>`${m.value} — ${m.displayName}\n  effort: ${modelEfforts(s.engine,m).join(', ')||'无'}`).join('\n');break}
      const [model,effort,...extra]=value.split(/\s+/);if(extra.length)throw new Error('用法：/model <model> [effort]')
      const selected=activeModel(models,model)
      if(effort&&!modelEfforts(s.engine,selected).includes(effort))throw new Error('所选模型不支持这个思考强度')
      await setModel(id,model,owner);if(effort)await setEffort(id,effort as EffortLevel,owner)
      result=`模型：${model} · 思考：${s.effort??'default'}`;break
    }
    case 'effort':if(value)await setEffort(id,value==='default'?null:value as EffortLevel,owner);result=`思考强度：${s.effort??'default'}；可选：${modelEfforts(s.engine,activeModel(sessionModels(s,id),s.model)).join(', ')}`;break
    case 'fast':if(value&& !['on','off','status'].includes(value))throw new Error('用法：/fast [on|off|status]');if(value!=='status')await setFastMode(id,value?value==='on':!s.fastMode,owner);result=`Fast：${s.fastMode?'开启（更高用量）':'关闭'}`;break
    case 'permissions':if(value){if(owner)throw new Error('定时任务不能更改员工权限');await setPermissionMode(id,value as PermissionMode)}result=`执行权限：${s.permissionMode}`;break
  }
  emit('session:user',{sessionId:id,text,author:delegation?.requestedBy??requestContext().principal,...(sourceView?{sourceView}:{})})
  emit('session:message',{sessionId:id,message:{type:'system',subtype:'local_command_output',content:result}})
  emit('session:turn-end',{sessionId:id});queueMicrotask(()=>dispatchQueued(s,id))
  return true
}

function sessionModels(s: Live, sessionId: string): ModelInfo[] {
  const models = sessionInfo(sessionId)?.models ?? []
  if (models.length) return models
  return s.engine === 'claude' && !s.nativeRemote ? cachedLocalClaudeModels() : []
}

export async function setFastMode(id:string,enabled:boolean,owner?:string){
  const s=require_(id);assertEmployeeControl(s.cardId,owner)
  if(s.running)throw new Error('请等待当前任务结束后再切换速度')
  if(enabled&&!supportsFast(s.engine,activeModel(sessionModels(s,id),s.model)))throw new Error('当前模型未提供官方 Fast 档位')
  await s.driver.setFast(enabled)
  s.fastMode=enabled
  if(!owner)patchSession(s.cardId,{fastMode:enabled})
  rememberMeta(id,{fastMode:enabled})
  return true
}

export async function sendMessage(sessionId: string, text: string, owner?: string,imagePaths:string[]=[],delegation?:Delegation,chat?:ChatTaskContext,replyTo?:string,replyQuote?:MessageQuote,crossReply?:MessageReply,filePaths:string[]=[],privateSend?:PrivateSendAttempt,sourceView?:MessageSourceView): Promise<boolean> {
  const s = require_(sessionId)
  assertEmployeeControl(s.cardId, owner)
  delegation??=delegationFor(s.cardId);validateDelegation(delegation,s.cardId)
  const notice=isGroupNotice(delegation,chat,s.cardId)
  if(!notice&&!privateSend?.directMessageId)authorizeSlash(text,s.cardId,delegation)
  const nativeControl=!chat&&!privateSend?.directMessageId&&(s.engine==='claude'&&text.startsWith('/')||s.engine==='codex'&&/^\/(compact|review)(?:\s|$)/.test(text)||s.engine==='antigravity'&&!!sessionInfo(sessionId)?.commands?.some(command=>command.name===text.match(/^\/([^\s]+)/)?.[1]))
  sourceView=messageSourceView(sourceView)
  const store=readStore(), card=executionEmployee(store,store.sessions.find(c=>c.id===s.cardId)!)
  if(s.kind==='cloud-native-worker'&&JSON.stringify(cloudNativeTarget(card).origin)!==JSON.stringify(s.nativeOrigin))throw new Error('云主机身份已变化；不会在本机或其他云主机执行')
  if(card.engine!==s.engine)throw new Error('引擎配置已变更，请重新打开会话')
  if(JSON.stringify(card.remote??null)!==JSON.stringify(s.remote??null))throw new Error('云主机配置已变更，请重新打开会话')
  const cwd=card.remote?card.cwd:employeeWorkspace(store,card.cwd,card.id)
  if(cwd!==s.cwd) throw new Error('工作空间已变更，请重新打开员工会话')
  if(!Array.isArray(imagePaths)||imagePaths.some(p=>typeof p!=='string'))throw new Error('images 必须是工作目录内的图片路径数组')
  filePaths=attachmentPaths(filePaths)
  if (!text.trim()&&!imagePaths.length&&!filePaths.length) throw new Error('Message cannot be empty')
  if (s.running||s.acknowledging) throw new Error('Session is busy; wait for completion or interrupt it first')
  if(!s.privateInitialization&&card.initialization?.nativeBindId)patchSession(card.id,{initialization:{...card.initialization,nativeBindId:undefined}})
  if(!privateSend?.directMessageId&&replyTo!==undefined&&text.startsWith('/'))throw Error('Replies require a regular message, not a slash command')
  if(crossReply&&!isAppAdministrator(delegation.requestedBy))throw Error('Only the user or Secretary may quote another conversation')
  const reply=crossReply??resolveMessageReply(sessionId,replyTo,replyQuote)
  if(!privateSend?.directMessageId&&!notice&&(imagePaths.length||filePaths.length)&&text.startsWith('/'))throw new Error('请使用普通消息发送图片附件')
  if(!privateSend?.directMessageId&&!chat&&text.startsWith('/')&&await runSessionCommand(sessionId,text,owner,delegation,sourceView)){s.currentTask={messageId:newSessionId(),delegation,startedAt:Date.now(),runId:owner,...(sourceView?{sourceView}:{}),chat};rememberMeta(sessionId,{currentTask:s.currentTask});return true}
  if(privateSend)s.privateSend=privateSend
  try{
  let images:ImageInput[]=[]
  const files:import('../shared/message-attachments').MessageAttachment[]=[]
  if(imagePaths.length||filePaths.length){
    const modalities=activeModel(sessionInfo(sessionId)?.models??[],s.model)?.inputModalities
    if(imagePaths.length&&modalities&&!modalities.includes('image'))throw new Error('当前模型不支持图片输入')
    const readInputAttachment=async(filePath:string,op:'read-image'|'copy-info')=>{
      if(filePath.startsWith(DIRECT_UPLOAD_PREFIX)||filePath.startsWith(DIRECT_ATTACHMENT_PREFIX)){
        const end=filePath.startsWith(DIRECT_UPLOAD_PREFIX)?directUploadEndpoint(card.id,filePath):directFileEndpoint(card.id,filePath)
        await end.validate?.(op,{path:end.path})
        return end.remote?await remoteFiles(card.id,end.remote,op,{path:end.path}):workspaceFiles(end.root,op,{path:end.path})
      }
      return card.remote?await remoteFiles(card.id,card.remote,op,{path:filePath}):workspaceFiles(cwd,op,{path:filePath})
    }
    const cancel=new AbortController();s.abort=cancel;s.preparingInput=true;s.running=true;rememberMeta(sessionId,{busy:true})
    try{for(const image of imagePaths)images.push(await readInputAttachment(image,'read-image') as ImageInput);for(const path of filePaths){const info=await readInputAttachment(path,'copy-info');files.push(attachmentInfo(path,info))}}
    finally{s.preparingInput=false;s.running=false;s.abort=undefined;rememberMeta(sessionId,{busy:false})}
    if(cancel.signal.aborted||!live.has(sessionId))return false
  }
  const bootstrap=employeeInstructions(card,store)
  if(bootstrap!==s.bootstrapInstructions){
    ensureEmployeeBootstrap(card,store)
  }
  if(s.remote){
    await prepareRemoteAgentAccess(card.id,s.remote)
  }
  validateDelegation(delegation,s.cardId)
  const replyText=reply?'[Reply to a previous message in this conversation]\n'+JSON.stringify(reply)+'\n\n[Current user request]\n'+text:text
  const workspaceAttachments=files.filter(file=>!file.path.startsWith(DIRECT_UPLOAD_PREFIX)&&!file.path.startsWith(DIRECT_ATTACHMENT_PREFIX))
  const privateAttachments=files.filter(file=>file.path.startsWith(DIRECT_UPLOAD_PREFIX)||file.path.startsWith(DIRECT_ATTACHMENT_PREFIX))
  let attachmentText=replyText
  if(workspaceAttachments.length)attachmentText+='\n\n[Attached files in this employee workspace]\n'+JSON.stringify(workspaceAttachments)+'\nRead these files when relevant; attaching a file does not execute it.'
  if(privateAttachments.length)attachmentText+='\n\n[Attached files in Mac-local private chat storage]\n'+JSON.stringify(privateAttachments)+'\nInspect with workspace.read / workspace.image, direct.files, or copy to your workspace with conversation.download.'
  const acceptedDelegation=delegation
  // Validate before acknowledging, and rebuild this projection again at actual work dispatch.
  const acknowledgmentText=chatTaskPrompt(chat,s.cardId,acceptedDelegation,attachmentText,true)
  if(!privateTurns.has(sessionId)){s.steeredChats=undefined;s.pendingSteeredChats=undefined;s.lastTurnOutcome=undefined;s.currentTask={messageId:newSessionId(),delegation,startedAt:Date.now(),runId:owner,...(sourceView?{sourceView}:{}),...(privateSend?.directMessageId?{directMessageId:privateSend.directMessageId}:{}),chat};rememberMeta(sessionId,{currentTask:s.currentTask})}
  const taskId=privateTurns.has(sessionId)?undefined:s.currentTask?.messageId
  nativeInputs.set(sessionId,{text,images:imagePaths,files,author:delegation.requestedBy,reply,taskId,sourceView})
  privateSend?.dispatching(taskId!)
  if(!notice)emit('session:user', { sessionId, taskId, text,images:imagePaths,...(files.length?{files}:{}),author:delegation.requestedBy,...(sourceView?{sourceView}:{}),...(reply?{reply}:{}) })
  const finishNotice=(status:'completed'|'failed'|'interrupted',error?:string)=>{
    updateChatDelivery(s.cardId,chat,{status,sessionId,taskId,...(error?{error}:{})})
    s.currentTask=undefined;rememberMeta(sessionId,{currentTask:undefined,busy:s.running});dispatchQueued(s,sessionId)
  }
  const continueDelivery=()=>{
    validateDelegation(acceptedDelegation,s.cardId)
    if(chat&&!chatAcknowledgmentPolicy(chat,s.cardId).acknowledged)throw Error('Group acknowledgment is required before work can begin')
    if(notice){finishNotice('completed');return}
    const engineText=nativeControl?text:!chat&&!s.privateInitialization&&!privateTurns.has(sessionId)?messageSourcePrompt(sourceView,attachmentText):chatTaskPrompt(chat,s.cardId,acceptedDelegation,attachmentText)
    s.bootstrapInstructions=bootstrap
    const closePublication=chat?openDiscussionTool(s,chat):undefined
    const prepared=nativeControl?{text:engineText,pending:undefined,pendingClonedContext:undefined}:employeeContextPrompt(s,engineText,taskId)
    s.pendingInstructions=prepared.pending
    s.pendingClonedContext=prepared.pendingClonedContext
    s.clonedTurnHadOutput=false
    s.clonedTurnNativeBefore=prepared.pendingClonedContext?activeNativeSessionId(s,readStoreReadOnly().sessions.find(c=>c.id===s.cardId&&!c.deleting)):undefined
    try{s.driver.send(prepared.text,images,taskId)}catch(error){s.pendingInstructions=undefined;s.pendingClonedContext=undefined;s.clonedTurnHadOutput=false;s.clonedTurnNativeBefore=undefined;closePublication?.();throw error}
    if(closePublication)void s.driver.whenIdle().then(closePublication,closePublication)
    privateSend?.accepted(taskId!)
  }
  if(chat&&!chatAcknowledgmentPolicy(chat,s.cardId).acknowledged){
    if(notice){
      updateChatDelivery(s.cardId,chat,{status:'running',sessionId,taskId})
      void acknowledgeGroupRequest(s,sessionId,chat,acknowledgmentText,images,taskId).then(()=>{
        if(live.get(sessionId)!==s||s.currentTask?.messageId!==taskId)throw Error('Employee task changed before work dispatch')
        continueDelivery()
      }).catch(error=>{if(live.get(sessionId)===s&&s.currentTask?.messageId===taskId){finishNotice((error as Error).name==='AbortError'?'interrupted':'failed',(error as Error).message)}})
    }else{
      // Single-turn direct work dispatch: skip the redundant hidden acknowledgment
      // LLM round-trip for explicitly addressed work recipients (halves TTFT & prompt tokens).
      const now=Date.now()
      updateChatDelivery(s.cardId,chat,{status:'running',sessionId,taskId,deliveredAt:now,readAt:now})
      continueDelivery()
    }
  }else continueDelivery()
  return true
  }finally{if(privateSend&&s.privateSend===privateSend)delete s.privateSend}
}

export async function setModel(sessionId: string, model?: string, owner?: string): Promise<boolean> {
  const s = require_(sessionId)
  assertEmployeeControl(s.cardId, owner)
  if(s.running)throw new Error('请等待当前任务结束后再切换模型')
  if(s.provider)model=deepSeekModel(s.provider,model)
  await s.driver.setModel(model)
  s.model = model
  if (!owner) patchSession(s.cardId, { model })
  rememberMeta(sessionId, { model })
  const selected=activeModel(sessionModels(s,sessionId),model)
  if(selected&&s.effort&&!modelEfforts(s.engine,selected).includes(s.effort))await setEffort(sessionId,null,owner)
  if(selected&&s.fastMode&&!supportsFast(s.engine,selected))await setFastMode(sessionId,false,owner)
  return true
}

/** Explicit platform authorization for hardware/admin commands on the remote host only. */
export async function setRemoteAdmin(id:string,enabled:boolean){
  const s=require_(id);assertEmployeeControl(s.cardId)
  if(!s.remote||s.nativeRemote||s.workRoot||s.engine!=='codex')throw new Error('远端主机管理开关仅适用于本地运行、通过 Tunnel 工作的 Codex 员工')
  if(s.running)throw new Error('请等待当前任务结束后再更改远端权限')
  s.remoteAdmin=enabled;patchSession(s.cardId,{remoteAdmin:enabled});rememberMeta(id,{remoteAdmin:enabled});return true
}

export async function setPermissionMode(
  sessionId: string,
  mode: PermissionMode
): Promise<boolean> {
  const s = require_(sessionId)
  assertEmployeeControl(s.cardId)
  if (s.running)throw new Error('请等待当前任务结束后再切换权限')
  if(mode==='plan')return setPlanMode(sessionId,true)
  if (!['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'].includes(mode)) throw new Error(`Unknown permission mode: ${mode}`)
  // The engine decides whether this is allowed; record the change only after
  // it agrees, so the reported state can never drift from reality.
  await s.driver.setPermission(mode)
  s.permissionMode = mode;s.planMode=false
  patchSession(s.cardId, { permissionMode: mode,planMode:false })
  rememberMeta(sessionId, { permissionMode: mode,planMode:false })
  return true
}

export async function setThinking(sessionId: string, enabled: boolean, owner?: string): Promise<boolean> {
  const s = require_(sessionId)
  assertEmployeeControl(s.cardId, owner)
  await s.driver.setThinking(enabled)
  s.thinkingEnabled = enabled
  if (!owner) patchSession(s.cardId, { thinking: enabled })
  rememberMeta(sessionId, { thinking: enabled })
  return true
}

export async function setEffort(
  sessionId: string,
  effort?: EffortLevel | null,
  owner?: string
): Promise<boolean> {
  const s = require_(sessionId)
  assertEmployeeControl(s.cardId, owner)
  // null clears the override back to the model's default, which is what the
  // GUI's "Default" entry means. Codex reads it as a flag on the next turn.
  if(s.running)throw new Error('请等待当前任务结束后再切换思考强度')
  const cleared = effort === null || effort === undefined
  const choices=modelEfforts(s.engine,activeModel(sessionModels(s,sessionId),s.model))
  if (!cleared && !choices.includes(effort)) throw new Error(`当前模型支持的思考强度：${choices.join(', ')||'无'}；也可使用 default`)
  await s.driver.setEffort(cleared?null:effort)
  s.effort = cleared ? undefined : (effort as EffortLevel)
  if (!owner) patchSession(s.cardId, { effort: s.effort })
  rememberMeta(sessionId, { effort: s.effort })
  return true
}

export async function interrupt(sessionId: string,preserveQueue=false): Promise<boolean> {
  const s = live.get(sessionId)
  if (!s) return true
  s.nativeContinuation=false
  let receiptError:unknown;try{s.privateSend?.interrupted('Private message preparation was stopped. It was not replayed.')}catch(error){receiptError=error}
  const notice=!!(s.currentTask?.delegation.groupNotice||s.currentTask?.delegation.channelNotice)
  if(s.acknowledging)privateTurns.get(sessionId)?.('session:interrupted',{sessionId})
  cancelApprovals(sessionId);s.abort?.abort()
  if(!preserveQueue){for(const message of s.pendingMessages??[]){const error=interruptQueuedPrivateSend(message.id,'The private message queue was stopped. It was not replayed.');receiptError??=error;updateChatDelivery(s.cardId,message.chat,{status:'interrupted',error:'Queue cancelled by Stop'})};s.pendingMessages=[]}rememberMeta(sessionId,{pendingMessages:[...(s.pendingMessages??[])]})
  await s.driver.interrupt()
  if(!notice)emit('session:interrupted', { sessionId })
  if(receiptError)throw receiptError
  return true
}

export async function closeSession(sessionId: string): Promise<boolean> {
  const employeeId=live.get(sessionId)?.cardId
  if(employeeId)closeRemoteAgentAccess(employeeId)
  const s = live.get(sessionId)
  if (!s) return true
  let receiptError:unknown;try{s.privateSend?.interrupted('The employee session closed before private message dispatch. It was not replayed.')}catch(error){receiptError=error}
  if(s.acknowledging)privateTurns.get(sessionId)?.('session:closed',{sessionId})
  cancelApprovals(sessionId)
  if(s.currentTask?.messageId)s.lastTurnOutcome={taskId:s.currentTask.messageId,status:'interrupted',error:'Employee session closed'}
  updateChatDelivery(s.cardId,s.currentTask?.chat,{status:'interrupted',error:'Employee session closed'})
  for(const steeredChat of s.steeredChats??[])updateChatDelivery(s.cardId,steeredChat,{status:'interrupted',error:'Employee session closed'})
  s.steeredChats=undefined
  s.pendingSteeredChats=undefined
  for(const message of s.pendingMessages??[]){const error=interruptQueuedPrivateSend(message.id,'The employee session closed with a queued private message. It was not replayed.');receiptError??=error;updateChatDelivery(s.cardId,message.chat,{status:'interrupted',error:'Employee session closed'})}
  forget(sessionId)
  live.delete(sessionId);nativeInputs.delete(sessionId)
  await s.driver.close()
  info.delete(sessionId)
  emit('session:closed', { sessionId,cardId:s.cardId })
  if(receiptError)throw receiptError
  return true
}

/** Tear everything down on quit. */
export async function closeAll():Promise<void> {
  for(const id of live.keys())saveTranscript(id)
  await Promise.all([...live.keys()].map(closeSession))
}

/** What a live session reported about itself, for the CLI to read back. */
export type SessionInfo = {
  goal?:import('../shared/types').NativeGoal|null
  acknowledging?:boolean
  lastReply?:Session['lastReply']
  initialization?: import('../shared/types').EmployeeInitialization
  cardId?:string
  currentTask?:CurrentTask
  activityPreview?:Session['activityPreview']
  id: string
  engine: Engine
  cwd: string
  model?: string
  thinking: boolean
  thinkingSupported: boolean
  thinkingManaged?: boolean
  planMode?: boolean
  remoteAdmin?: boolean
  fastMode?: boolean
  fastModeState?: string
  fastModeDisabledReason?: string
  effort?: EffortLevel
  permissionMode: PermissionMode
  usage?:Record<string,unknown>
  pendingMessages?:{id:string;text:string;images?:string[];files?:string[];delegation?:Delegation;sourceView?:MessageSourceView;chat?:ChatTaskContext;replyTo?:string;replyQuote?:MessageQuote;crossReply?:MessageReply}[]
  commands: SlashCommand[]
  /** Commands bound to a local terminal, which a GUI should hide. */
  terminalCommands?: string[]
  models: ModelInfo[]
  busy: boolean
  clineSessionId?:string
  piSessionId?:string
  claudeSessionId?: string
  threadId?: string
}

/** Everything a session learned about itself, cached as meta arrives. */
const info = new Map<string, SessionInfo>()
const mergedMetaCommandsCache = new WeakMap<
  SessionInfo,
  { commands: SlashCommand[]; terminalCommands: string[] | undefined }
>()
const activityPreviewCache = new WeakMap<
  readonly import('../shared/types').Item[],
  { busy: boolean; cardRef: StoredSession | undefined; preview: Session['activityPreview'] }
>()

export function rememberTerminalCommands(sessionId: string, names: string[]): void {
  const prev = info.get(sessionId) ?? { commands: [], models: [] }
  info.set(sessionId, { ...prev, terminalCommands: names, id: sessionId } as SessionInfo)
}

export function rememberMeta(sessionId: string, meta: Partial<SessionInfo>): void {
  if (!live.has(sessionId)) return
  const prev = info.get(sessionId) ?? { commands: [], models: [] }
  info.set(sessionId, { ...prev, ...meta, ...(live.get(sessionId)?.acknowledging?{busy:true}:{}), id: sessionId } as SessionInfo)
  emit('session:changed', { sessionId })
}

export function sessionSnapshot(
  sessionId: string,
  summary = false,
  store: Pick<import('../shared/types').Store, 'sessions'> = readStoreReadOnly(),
  limit?: number,
): Session {
  const s = require_(sessionId)
  const card = store.sessions.find((c) => c.id === s.cardId)!
  const content = conversation(sessionId)
  let items = content.items
  if (summary) {
    items = []
  } else if (limit !== undefined && Number(limit) > 0) {
    const n = Math.max(1, Math.min(1000, Math.floor(Number(limit))))
    if (items.length > n) items = items.slice(-n)
  }
  return {
    ...content,
    ...sessionInfo(sessionId, card),
    items,
    cardId: s.cardId,
    cwd: s.remote?.directory ?? s.cwd,
    title: card?.title ?? '',
    createdAt: card?.createdAt ?? 0,
    approvals: approvalsFor(sessionId),
    deltaRevision: getSessionDeltaRevision(sessionId),
  } as Session & { deltaRevision?: number }
}

export function sessionInfo(sessionId: string, storedCard?: StoredSession): SessionInfo | undefined {
  const meta = info.get(sessionId)
  if (!meta) return undefined
  const liveState = live.get(sessionId)
  const card = storedCard ?? readStoreReadOnly().sessions.find((c) => c.id === liveState?.cardId)
  let cmdCached = mergedMetaCommandsCache.get(meta)
  if (!cmdCached) {
    cmdCached = {
      terminalCommands: meta.terminalCommands?.filter((name) => !engineCommands.some((c) => c.name === name || c.aliases?.includes(name))),
      commands: mergeCommands(meta.commands, meta.engine, activeModel(meta.models, meta.model)),
    }
    mergedMetaCommandsCache.set(meta, cmdCached)
  }
  const convState = conversation(sessionId)
  let previewHit = activityPreviewCache.get(convState.items)
  if (!previewHit || previewHit.busy !== meta.busy || previewHit.cardRef !== card) {
    const preview = card ? employeeActivity(card, { ...convState, busy: meta.busy }) : activityPreview(convState)
    previewHit = { busy: meta.busy, cardRef: card, preview }
    activityPreviewCache.set(convState.items, previewHit)
  }
  return {
    ...meta,
    acknowledging: !!liveState?.acknowledging,
    lastReply: card?.lastReply,
    cardId: liveState?.cardId,
    currentTask: privateTurns.has(sessionId) && !liveState?.acknowledging ? undefined : liveState?.currentTask,
    initialization: card?.initialization,
    activityPreview: previewHit.preview,
    terminalCommands: cmdCached.terminalCommands,
    commands: cmdCached.commands,
  }
}

export function allSessionInfo(): SessionInfo[] {
  return [...info.keys()].map(id=>sessionInfo(id)!)
}

/** The slash commands available to a live session, if it reported any. */
export function sessionCommands(sessionId: string): {
  name: string
  description: string
  argumentHint: string
  aliases?: string[]
}[] {
  return sessionInfo(sessionId)?.commands ?? []
}

export function revokeInvalidDelegations(){
  for(const [id,state] of live){
    if(state.privateInitialization)continue
    const valid=(delegation:Delegation|undefined)=>{try{validateDelegation(delegation,state.cardId);return true}catch{return false}}
    const previous=state.pendingMessages??[];state.pendingMessages=previous.filter(message=>valid(message.delegation))
    if(previous.length!==state.pendingMessages.length){for(const message of previous)if(!state.pendingMessages.includes(message)){const error=interruptQueuedPrivateSend(message.id,'Private message sender authorization was revoked. It was not replayed.');if(error)emit('session:error',{sessionId:id,message:String(error)});updateChatDelivery(state.cardId,message.chat,{status:'interrupted',error:'Original sender authorization revoked'})};rememberMeta(id,{pendingMessages:state.pendingMessages})}
    if(state.running&&state.currentTask&&!valid(state.currentTask.delegation))void interrupt(id,true).catch(error=>emit('session:error',{sessionId:id,message:String(error)}))
  }
}

/** One internal acknowledgment turn on the existing engine, before the accepted work prompt. */
async function acknowledgeGroupRequest(state:Live,sessionId:string,chat:ChatTaskContext,text:string,images:ImageInput[],taskId?:string){
  const policy=chatAcknowledgmentPolicy(chat,state.cardId)
  let failure:string|undefined
  let resolve!:()=>void,reject!:(error:Error)=>void
  const completed=new Promise<void>((yes,no)=>{resolve=yes;reject=no});void completed.catch(()=>{})
  state.acknowledging=true
  privateTurns.set(sessionId,(channel,payload:any)=>{
    if(channel==='session:codex'||channel==='session:agent'){
      const event=payload.event
      if(event.kind==='notice'&&event.level==='error')failure=event.text
    }
    if(channel==='session:result'&&!payload.success)failure=payload.error||'The acknowledgment turn failed'
    if(channel==='session:error')reject(Error(payload.message))
    if(['session:closed','session:interrupted'].includes(channel))reject(Object.assign(Error('Group acknowledgment was interrupted; work has not started'),{name:'AbortError'}))
    if(channel==='session:end')reject(Error('Employee session closed before group acknowledgment'))
    if(channel==='session:turn-end')failure?reject(Error(failure)):resolve()
  })
  const target=discussionTarget(chat)
  const prompt='[Aexus '+target.conversationType+' acknowledgment]\n'+JSON.stringify({...chat,...target,employeeId:state.cardId,mode:policy.mode,required:policy.required,muted:policy.muted})+
    '\nRead the shared context in this conversation. '+
    (policy.mode==='awareness'?'This message is for your awareness, not a work assignment. ':'Core dispatches your work after this reading stage. ')+
    'This stage has no tools; Core records receipt on completion.\n[Accepted request]\n'+text
  try{
    state.driver.send(prompt,images,taskId)
    await completed;await state.driver.whenIdle()
    if(live.get(sessionId)!==state||state.currentTask?.messageId!==taskId)throw Error('Employee task changed before shared reading completed')
    chatAcknowledgmentPolicy(chat,state.cardId) // Recheck membership after the native read completes.
    validateDelegation(state.currentTask?.delegation,state.cardId)
    const now=Date.now();updateChatDelivery(state.cardId,chat,{deliveredAt:now,readAt:now})
  }catch(error){if(state.running&&(error as Error).name!=='AbortError')await state.driver.interrupt().catch(()=>{});await state.driver.whenIdle();throw error}
  finally{privateTurns.delete(sessionId);state.acknowledging=false;if(live.has(sessionId))rememberMeta(sessionId,{busy:state.running})}
}

export type PrivateInitializationOutcome = { docsVerified: boolean; missingDocs: string[]; warning?: string }

/** Optional warm-up probe: keeps native context hidden from public history and never hard-fails on skipped doc tool calls. */
export async function runPrivateInitialization(employeeId:string,prompt:string,signal:AbortSignal):Promise<PrivateInitializationOutcome>{
  if(!isInitializer(employeeId))throw Error('Initialization requires the private Core job context')
  signal.throwIfAborted()
  const {sessionId}=await startSession({cardId:employeeId})
  if(signal.aborted){await closeSession(sessionId);signal.throwIfAborted()}
  const state=require_(sessionId)
  state.privateInitialization=true
  if(state.running)throw Error('Cannot initialize an active user turn')
  const closeDocumentation=beginDocumentationRead(state)
  let resolve!:(outcome:PrivateInitializationOutcome)=>void,reject!:(error:Error)=>void
  const completed=new Promise<PrivateInitializationOutcome>((yes,no)=>{resolve=yes;reject=no})
  // A permission request can fail while sendMessage is still awaiting preparation.
  void completed.catch(()=>{})
  privateTurns.set(sessionId,(channel,payload:any)=>{
    try{
      if(channel==='session:message'){
        const message=payload.message
        if(message.type==='result'&&(message.is_error||String(message.subtype).startsWith('error'))){reject(Error('引擎初始化失败：'+(message.errors?.join('; ')||message.result||message.subtype)));return}
      }
      if(channel==='session:codex'||channel==='session:agent'){
        if(payload.event.kind==='notice'&&payload.event.level==='error'){reject(Error(payload.event.text));return}
      }
      if(channel==='session:result'&&payload.success===false)reject(Error(payload.error||'引擎初始化失败'))
      if(channel==='session:error')reject(Error(payload.message))
      if(['session:end','session:closed','session:interrupted'].includes(channel))reject(Error('初始化尚未完成，引擎连接已结束。'))
      if(channel==='session:turn-end'){
        // Documentation tool calls are soft telemetry, never a hard readiness gate.
        // Third-party/compatible models that reply directly ("OK") still succeed cleanly.
        const docStatus=documentationReadStatus(state)
        const missingDocs=[...(!docStatus.identity?['identity']:[]),...(!docStatus.index?['index']:[])]
        resolve({
          docsVerified:docStatus.complete,
          missingDocs,
          ...(docStatus.complete?{}:{warning:'模型首轮未调用只读文档工具，已自动放行并在首次对话注入上下文。'}),
        })
      }
    }catch(error){reject(error as Error)}
  })
  const cancel=()=>reject(signal.reason instanceof Error?signal.reason:Error('初始化已取消。'))
  signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel()
  try{
    await sendMessage(sessionId,prompt)
    const outcome=await completed
    await state.driver.whenIdle()
    signal.throwIfAborted()
    if(!live.has(sessionId))throw Error('初始化连接已关闭。')
    if(outcome.docsVerified)markEmployeeContextVerified(state)
    return outcome
  }catch(error){
    await closeSession(sessionId).catch(()=>{})
    throw error
  }finally{
    closeDocumentation()
    signal.removeEventListener('abort',cancel)
    privateTurns.delete(sessionId)
    state.privateInitialization=false
    state.currentTask=undefined
    if(live.has(sessionId))rememberMeta(sessionId,{currentTask:undefined,busy:false})
  }
}
