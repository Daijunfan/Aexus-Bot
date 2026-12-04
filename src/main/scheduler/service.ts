import {catalog as chatCatalog,catalogReadOnly,chatMessageIndex} from '../chat-group-store'
import {canReadGroupMessage} from '../group-visibility'
import {validateScheduleChannels} from './channel-policy'
import {validateEventAccess} from './event-access'
import {canReadChannel,channelSourceLevel} from '../channel-access'
import {grantEphemeralChannelEntryAccess} from '../channel-content-policy'
import {canonicalChannelId,liveChannelPost,projectChannelPost} from '../channel-store'
import {reserveEmployee,getLive} from '../sessions'
import {scheduleAccess} from './access'
import {beginManagementInteraction} from '../management-activity'
import {assertEmployeeReady,EmployeeInitializationError} from '../initialization-state'
import {authorize,requestContext,delegationFor,validateDelegation,withCaller} from '../authorization'
import {requireConversation} from '../conversation-policy'
import {postChatMessage} from '../chat-groups'
import {workspaceForMember} from '../conversation-workspaces'
import type {PrincipalRef} from '../../shared/management'
import { existsSync, lstatSync, mkdirSync, readFileSync, appendFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { appendFile, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID,createHash } from 'node:crypto'
import { atomicJson, clearBackgroundSync } from '../atomic-file'
import {SCHEDULE_SPEC_SCHEMA} from '../../shared/schedule-schema'
const PLAN_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
import { APP_HOME } from '../../shared/protocol'
import type { ScheduleSpec, ScheduledJob, ScheduleRun, ScheduledAction,ScheduleEvent } from '../../shared/scheduler'
import {DEFAULT_CALENDAR_GRACE_SECONDS,DEFAULT_TIMER_GRACE_SECONDS,defaultGraceSeconds,isCalendarScheduleRule,scheduleEventPrompt} from '../../shared/scheduler'
import {filterNewBucketsAgainstPending,isNewsEventRule,matchNewsRule,prunePendingEventsFairly,ruleHasBatchingOrFilters,selectReadyNewsBatch,type NewsArrivalFact} from '../../shared/news-events'
import { readStoreReadOnly } from '../store'
import { transcriptItemsReadOnly } from '../transcripts'
import { executeTask } from './execute'
import { instant, validateRule, validateWindow, nextOccurrence, preview, forecastSchedule, inWindow, windowEnd } from './time'

const file = join(APP_HOME, 'schedules.json')
const runsFile = join(APP_HOME, 'schedule-runs.jsonl')
const RUN_HISTORY_LIMIT = 1000
const RUN_COMPACT_THRESHOLD = 1500
type State = { version: 1; jobs: ScheduledJob[]; runs: ScheduleRun[] }
let state: State = { version: 1, jobs: [], runs: [] }
const deletingJobs=new Set<string>()
const deferredBusyReason=new Map<string,string>()
let timer: NodeJS.Timeout | undefined, ready = false, loadError: string | undefined
const active = new Map<string, { controller: AbortController; done: Promise<void>; timeout: ReturnType<typeof setTimeout> }>()
let emit: (channel: string, payload: unknown) => void = () => {}
let pendingRunLines: string[] = []
let runLinesOnDisk = 0
let runFlushTimer: ReturnType<typeof setTimeout> | undefined
let runWriteChain: Promise<void> = Promise.resolve()
const stamp = () => new Date().toISOString()
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
function requireReady() { if (!ready || loadError) throw new Error(loadError || 'Scheduler is not running') }
function pruneRunsInMemory() {
  const recent = new Set(state.runs.filter(run => run.status !== 'running').slice(-RUN_HISTORY_LIMIT).map(run => run.id))
  state.runs = state.runs.filter(run => run.status === 'running' || recent.has(run.id))
}
async function ensureNotSymlinkAsync(target: string) {
  try {
    const stat = await lstat(target)
    if (stat.isSymbolicLink()) throw new Error('Refusing a state-file symlink')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
function ensureNotSymlinkSync(target: string) {
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) throw new Error('Refusing a state-file symlink')
}
function loadRunsFromLog(): { runs: ScheduleRun[]; lineCount: number } {
  if (!existsSync(runsFile)) return { runs: [], lineCount: 0 }
  ensureNotSymlinkSync(runsFile)
  const raw = readFileSync(runsFile, 'utf8')
  const byId = new Map<string, ScheduleRun>()
  const order: string[] = []
  let lineCount = 0
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    lineCount++
    try {
      const parsed = JSON.parse(trimmed) as ScheduleRun
      if (!parsed || typeof parsed.id !== 'string') continue
      if (!byId.has(parsed.id)) order.push(parsed.id)
      byId.set(parsed.id, parsed)
    } catch {
      /* Ignore a torn trailing line from an unclean shutdown. */
    }
  }
  return { runs: order.map(id => byId.get(id)!), lineCount }
}
async function compactRunsAsync() {
  pruneRunsInMemory()
  const snapshot = state.runs.map(run => JSON.stringify(run)).join('\n')
  const payload = snapshot ? snapshot + '\n' : ''
  const temp = `${runsFile}.${randomUUID()}.tmp`
  await mkdir(dirname(runsFile), { recursive: true, mode: 0o700 })
  await ensureNotSymlinkAsync(runsFile)
  try {
    await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, runsFile)
    runLinesOnDisk = state.runs.length
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}
function flushRunsSync() {
  if (runFlushTimer) { clearTimeout(runFlushTimer); runFlushTimer = undefined }
  if (!pendingRunLines.length) return
  const batch = pendingRunLines.splice(0, pendingRunLines.length)
  mkdirSync(dirname(runsFile), { recursive: true, mode: 0o700 })
  ensureNotSymlinkSync(runsFile)
  appendFileSync(runsFile, batch.join(''), { encoding: 'utf8', mode: 0o600 })
  runLinesOnDisk += batch.length
}
function rewriteRunsSync() {
  if (runFlushTimer) { clearTimeout(runFlushTimer); runFlushTimer = undefined }
  pendingRunLines = []
  pruneRunsInMemory()
  const snapshot = state.runs.map(run => JSON.stringify(run)).join('\n')
  const payload = snapshot ? snapshot + '\n' : ''
  mkdirSync(dirname(runsFile), { recursive: true, mode: 0o700 })
  ensureNotSymlinkSync(runsFile)
  const temp = `${runsFile}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, payload, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, runsFile)
    runLinesOnDisk = state.runs.length
  } finally {
    rmSync(temp, { force: true })
  }
}
function scheduleRunFlush() {
  if (runFlushTimer) return
  runFlushTimer = setTimeout(() => {
    runFlushTimer = undefined
    if (!pendingRunLines.length) return
    const batch = pendingRunLines.splice(0, pendingRunLines.length)
    runWriteChain = runWriteChain.then(async () => {
      try {
        await mkdir(dirname(runsFile), { recursive: true, mode: 0o700 })
        await ensureNotSymlinkAsync(runsFile)
        await appendFile(runsFile, batch.join(''), { encoding: 'utf8', mode: 0o600 })
        runLinesOnDisk += batch.length
        if (runLinesOnDisk >= RUN_COMPACT_THRESHOLD) await compactRunsAsync()
      } catch (error) {
        // Re-queue failed lines (bounded) so transient disk/permission errors never silently drop run history.
        if (pendingRunLines.length + batch.length <= RUN_HISTORY_LIMIT * 2) {
          pendingRunLines.unshift(...batch)
        }
        console.error('[Scheduler run log]', errorText(error))
      }
    })
  }, 20)
  runFlushTimer.unref?.()
}
/** Persist only lean job specs to schedules.json; run history lives in append-only schedule-runs.jsonl. */
function saveJobs() {
  pruneRunsInMemory()
  atomicJson(file, { version: 1, jobs: state.jobs, runs: [] }, false, 'background')
  emit('schedule:changed', {})
}
/** Append a single run state record asynchronously without rewriting schedules.json. */
function saveRun(run: ScheduleRun) {
  pruneRunsInMemory()
  pendingRunLines.push(JSON.stringify(run) + '\n')
  scheduleRunFlush()
  emit('schedule:changed', {})
}
function save(run?: ScheduleRun) {
  saveJobs()
  if (run) {
    pendingRunLines.push(JSON.stringify(run) + '\n')
    scheduleRunFlush()
  }
}
function job(id: string) {
  const found = state.jobs.find(job => job.id === id)
  if (!found) throw new Error('Unknown schedule')
  return found
}
function groupDestination(groupId:string,employeeId:string,planner:PrincipalRef){
  const group=requireConversation('group:'+groupId,'read',planner).group
  if(!group||group.bot||!group.memberIds.includes(employeeId))throw Error('Choose a local group containing the scheduled employee')
  return group
}
function validate(input: ScheduleSpec,orphan=false): ScheduleSpec {
  if (!input || typeof input.name !== 'string' || !input.name.trim()||input.name.length>160) throw new Error('Schedule name must contain 1–160 characters')
  const a = input.action, card = readStoreReadOnly().sessions.find(card => card.id === a?.employeeId)
  if (!card&&!orphan) throw new Error('Unknown employee; choose a current target from plan.schema before running or reassigning this schedule')
  if (a.type !== 'agent') throw new Error('action.type must be agent; prompt contains the instruction or CLI command for the employee')
  if (card&&a.engine && a.engine !== card.engine) throw new Error('Schedule engine must match the employee')
  if (typeof a.prompt !== 'string' || !a.prompt.trim()||a.prompt.length>64000) throw new Error('action.prompt must contain 1–64000 characters')
  if (a.model !== undefined && (typeof a.model !== 'string' || !a.model.trim())) throw new Error('model must be a nonempty string')
  if (a.effort !== undefined && !['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(a.effort)) throw new Error('Invalid effort level')
  if(card?.engine==='deepseek'&&a.effort!==undefined&&!['none','low','high','max'].includes(a.effort))throw Error('DeepSeek Harness supports none, low, high or max reasoning effort')
  if (a.thinking !== undefined && (typeof a.thinking !== 'boolean' || (card?.engine==='codex'||card?.engine==='opencode'||card?.engine==='kilo'||card?.engine==='deepseek'||card?.engine==='antigravity') || (card?.engine==='cline'||card?.engine==='pi')&&a.thinking)) throw new Error('thinking must be boolean; Cline/Pi support off only, Codex uses effort')
  const channelId=a.channelId??(input.source?.startsWith('channel:')?input.source.slice(8):undefined)
  if(channelId!==undefined&&(typeof channelId!=='string'||!channelId.trim()))throw Error('Use a valid publishing channel ID')
  const groupId=a.groupId
  if(groupId!==undefined&&(typeof groupId!=='string'||!groupId.trim()||channelId))throw Error('Choose one publishing destination')
  const rule=validateRule(input.rule)
  if(rule.kind==='event'){
    if(rule.channelId)rule.channelId=canonicalChannelId(rule.channelId)
    if(rule.channelIds?.length)rule.channelIds=[...new Set(rule.channelIds.map(id=>canonicalChannelId(id)))]
    if(rule.branches?.length)rule.branches=rule.branches.map(branch=>branch.channelIds?.length?{...branch,channelIds:[...new Set(branch.channelIds.map(id=>canonicalChannelId(id)))]}:branch)
  }
  if(rule.kind==='event'&&rule.event==='message.received'&&rule.conversation?.startsWith('employee:')&&chatCatalog().groups.some(g=>g.id===rule.conversation!.slice(9)&&g.bot))rule.conversation='group:'+rule.conversation.slice(9)
  if(card){const planner=requestContext().principal;validateScheduleChannels(card.id,scheduleScope({channelId},rule),planner);validateEventAccess(card.id,rule,planner);if(groupId)groupDestination(groupId,card.id,planner)}
  if(groupId&&rule.kind==='event'&&rule.conversation==='group:'+groupId)throw Error('A group report cannot listen to its own destination')
  const action: ScheduledAction = { ...(channelId?{channelId}:{}),...(groupId?{groupId}:{}),type: 'agent', employeeId: card?.id??a.employeeId, engine: card?.engine??a.engine, prompt: a.prompt, model: a.model, effort: a.effort, thinking: a.thinking }
  const timeoutSeconds = input.timeoutSeconds ?? 1800, graceSeconds = input.graceSeconds ?? defaultGraceSeconds(rule)
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 86400) throw new Error('timeoutSeconds must be 1..86400')
  if (!Number.isInteger(graceSeconds) || graceSeconds < 1 || graceSeconds > 86400) throw new Error('graceSeconds must be 1..86400')
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('enabled must be boolean')
  if (input.source !== undefined && (typeof input.source !== 'string' || !input.source.trim())) throw new Error('source must be a namespace string')
  if(input.maxOccurrences!=null&&(!Number.isInteger(input.maxOccurrences)||input.maxOccurrences<1||input.maxOccurrences>1000000))throw Error('maxOccurrences must be 1..1000000 or null')
  const plan=input.plan
  if(plan!==undefined){
    if(!plan||typeof plan!=='object'||Array.isArray(plan)||Object.keys(plan).some(key=>!['priority','tags','notes','durationMinutes'].includes(key)))throw Error('Invalid Plan metadata')
    if(plan.priority!==undefined&&!PLAN_PRIORITIES.includes(plan.priority))throw Error('Invalid priority')
    if(plan.tags!==undefined&&(!Array.isArray(plan.tags)||plan.tags.length>20||plan.tags.some(tag=>typeof tag!=='string'||!tag.trim()||tag.length>40)))throw Error('Tags must contain at most 20 names of 1–40 characters')
    if(plan.durationMinutes!==undefined&&(!Number.isInteger(plan.durationMinutes)||plan.durationMinutes<1||plan.durationMinutes>43200))throw Error('Planned duration must be 1–43200 minutes')
    if(plan.notes!==undefined&&(typeof plan.notes!=='string'||plan.notes.length>16000))throw Error('Notes must be at most 16000 characters')
  }
  return { plan:plan?{priority:plan.priority??'normal',tags:[...new Set((plan.tags??[]).map(tag=>tag.trim()))],notes:plan.notes??'',...(plan.durationMinutes===undefined?{}:{durationMinutes:plan.durationMinutes})}:undefined,maxOccurrences:input.maxOccurrences??undefined,name: input.name.trim(), action, rule, window: validateWindow(input.window), until: input.until ? instant(input.until) : undefined, timeoutSeconds, graceSeconds, enabled: input.enabled ?? true, source: input.source }
}
// Resolve relative times and self at the authenticated Core boundary.
function normalizeInput(input:Record<string,any>,partial=false):Record<string,any>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Provide a schedule object')
  for(const key of Object.keys(input))if(!Object.hasOwn(SCHEDULE_SPEC_SCHEMA.properties,key))throw Error('Unknown schedule field: '+key)
  const value={...input}
  if(value.action){
    if(typeof value.action!=='object'||Array.isArray(value.action))throw Error('Invalid scheduled action')
    for(const key of Object.keys(value.action))if(!Object.hasOwn(SCHEDULE_SPEC_SCHEMA.properties.action.properties,key))throw Error('Unknown action field: '+key)
    value.action={...value.action}
    if(value.action.employeeId==='self'){
      const principal=requestContext().principal
      if(principal.kind!=='agent')throw Error('self requires an authenticated employee; the user must specify an employee ID')
      value.action.employeeId=principal.employeeId
    }
  }
  if(value.afterSeconds!==undefined){
    if(value.rule!==undefined)throw Error('Choose rule or afterSeconds, not both')
    if(!Number.isInteger(value.afterSeconds)||value.afterSeconds<1||value.afterSeconds>31536000)throw Error('afterSeconds must be 1..31536000')
    value.rule={kind:'once',at:new Date(Date.now()+value.afterSeconds*1000).toISOString()};delete value.afterSeconds
  }
  if(value.rule?.kind==='interval'&&value.rule.anchor===undefined&&Number.isInteger(value.rule.everySeconds))value.rule={...value.rule,anchor:new Date(Date.now()+value.rule.everySeconds*1000).toISOString()}
  if(!partial&&!value.rule)throw Error('Provide rule or afterSeconds')
  return value
}
const scheduleScope=(action:Pick<ScheduledAction,'channelId'>,rule:ScheduleSpec['rule'])=>({...(action.channelId?{channelId:action.channelId}:{}),...(rule.kind==='event'&&rule.event==='channel.posted'?{eventChannelId:rule.channelId}:{}),...(rule.kind==='event'?{eventRule:rule}:{})})
function scheduleDelegation(action:ScheduledAction,rule:ScheduleSpec['rule']){
  const employeeId=action.employeeId,scope=scheduleScope(action,rule)
  const context=requestContext()
  if(context.principal.kind==='agent'&&context.principal.employeeId===employeeId){
    authorize('schedule.create',{},employeeId,context)
    return {requestedBy:context.principal,requestId:context.requestId,credentialHash:context.credentialHash,selfSchedule:true as const,schedule:scope}
  }
  return {...delegationFor(employeeId),schedule:scope}
}
function revisionCheck(item:ScheduledJob,value:unknown){
  if(value!==undefined&&(!Number.isSafeInteger(value)||value!==(item.revision??0)))throw Error('Schedule changed; reload before saving')
}
const bump=(item:ScheduledJob)=>{item.revision=(item.revision??0)+1;item.updatedAt=stamp()}
const stable=(value:any):any=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value
function future(spec: ScheduleSpec) {
  const next = nextOccurrence(spec, Date.now())
  if(spec.rule.kind==='event'){
    if(spec.enabled&&spec.until&&Date.parse(spec.until)<=Date.now())throw Error('Event schedule has already ended')
    return null
  }
  if (spec.enabled && !next) throw new Error('Schedule has no future occurrence in its window or end date')
  return next
}
export function startScheduler(broadcast: typeof emit) {
  emit = broadcast; loadError = undefined
  if (timer) { clearInterval(timer); timer = undefined }
  if (runFlushTimer) { clearTimeout(runFlushTimer); runFlushTimer = undefined }
  pendingRunLines = []
  runLinesOnDisk = 0
  deferredBusyReason.clear()
  state = { version: 1, jobs: [], runs: [] }
  try {
    let jobsChanged = false
    let runsChanged = false
    const legacyRuns: ScheduleRun[] = []
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (data.version !== 1 || !Array.isArray(data.jobs) || !Array.isArray(data.runs)) throw new Error('Unsupported schedule store')
      state.jobs = data.jobs
      if (data.runs.length) {
        legacyRuns.push(...data.runs)
        jobsChanged = true
        runsChanged = true
      }
      for (const item of state.jobs) {
        if (item.eventClaims && item.eventClaims.length > MAX_EVENT_CLAIMS) {
          item.eventClaims = pruneEventClaims(item.eventClaims)
          jobsChanged = true
        }
        if (!item.graceExplicit && item.graceSeconds === DEFAULT_TIMER_GRACE_SECONDS && isCalendarScheduleRule(item.rule)) {
          item.graceSeconds = DEFAULT_CALENDAR_GRACE_SECONDS
          jobsChanged = true
        }
      }
    }
    const logged = loadRunsFromLog()
    runLinesOnDisk = logged.lineCount
    const mergedById = new Map<string, ScheduleRun>()
    const mergedOrder: string[] = []
    for (const run of [...legacyRuns, ...logged.runs]) {
      if (!mergedById.has(run.id)) mergedOrder.push(run.id)
      mergedById.set(run.id, run)
    }
    state.runs = mergedOrder.map(id => mergedById.get(id)!)
    for (const run of state.runs) if (run.status === 'running') {
      Object.assign(run, { status: 'interrupted', finishedAt: stamp(), message: 'Service stopped before completion; this occurrence will not be replayed' }); runsChanged = true
    }
    pruneRunsInMemory()
    if (runsChanged || runLinesOnDisk >= RUN_COMPACT_THRESHOLD) rewriteRunsSync()
    if (jobsChanged) saveJobs()
    ready = true
    reconcileSchedules()
    timer = setInterval(tick, 250)
    timer.unref?.()
    tick()
  } catch (error) { loadError = `Cannot load schedules: ${errorText(error)}`; console.error(loadError) }
}
export function reconcileSchedules(validateRunning=true) {
  if (!ready || loadError) return
  const employees = new Set(readStoreReadOnly().sessions.filter(card=>!card.deleting).map(card => card.id))
  let changed = false
  for (const item of state.jobs) if (!employees.has(item.action.employeeId) && item.disabledReason !== 'employee_removed') {
    Object.assign(item, { enabled: false, nextAt: null, disabledReason: 'employee_removed' }); bump(item);changed = true
  }
  for (const run of state.runs) if (run.status === 'running' && !employees.has(run.action.employeeId)) active.get(run.id)?.controller.abort(new Error('Employee removed'))
  for(const item of state.jobs){
    if(!employees.has(item.action.employeeId))continue
    // Add execution scope to existing schedules, without changing their timing or identity.
    if(!item.action.channelId&&item.source?.startsWith('channel:')){item.action={...item.action,channelId:item.source.slice(8)};changed=true}
    if(!item.delegation?.schedule||item.rule.kind==='event'&&!item.delegation.schedule.eventRule){item.delegation={...(item.delegation??{requestedBy:{kind:'operator'},requestId:'legacy:'+item.id}),schedule:scheduleScope(item.action,item.rule)};changed=true}
    try{validateDelegation(item.delegation,item.action.employeeId)}catch{if(item.enabled||item.disabledReason!=='authorization_revoked'){Object.assign(item,{enabled:false,nextAt:null,disabledReason:'authorization_revoked'});bump(item);changed=true}}
  }
  if(validateRunning)for(const run of state.runs)if(run.status==='running')try{validateDelegation(run.delegation,run.action.employeeId)}catch{active.get(run.id)?.controller.abort(new Error('Delegation revoked'))}
  if (changed) save()
}
function record(item: ScheduledJob, trigger: ScheduleRun['trigger'], scheduledAt: string): ScheduleRun {
  const run: ScheduleRun = { id: `run_${randomUUID()}`, jobId: item.id, jobName: item.name, delegation:item.delegation, action: { ...item.action }, trigger, scheduledAt, startedAt: stamp(), status: 'running' }
  if(run.action.channelId)run.action.prompt+='\n\nCore Plan publishing destination: '+JSON.stringify(run.action.channelId)+'. Publish the completed report explicitly with channel.publish as yourself; use externalId '+JSON.stringify(run.id)+' and publishedAt '+Date.parse(run.startedAt)+' (Unix milliseconds). Preserve those values on retries. Use channel.media-put for optional images. Private replies are not automatically published.'
  if(run.action.groupId){
    const targetKind=catalogReadOnly().groups.find(g=>g.id===run.action.groupId)?.kind
    let crossHostUploadHint=''
    try{
      const ws=workspaceForMember('group:'+run.action.groupId,run.action.employeeId,false)
      if(!ws.nativeAccess){
        crossHostUploadHint='（当前你的工作空间与目标群组/频道存储位于不同宿主；如需附带本地生成的文件或图片，请先用 conversation.upload 将文件上传至 conversation='+JSON.stringify('group:'+run.action.groupId)+'，等待 conversation.upload-status 完成后，将返回的 @workspace/... publishedPath 传入 chat.post 的 files/images 字段。）'
      }
    }catch{}
    if(targetKind==='channel')run.action.prompt+='\n\n本次定时汇报的频道 ID 是 '+JSON.stringify(run.action.groupId)+'。定时汇报请直接发在所属频道里，不用私聊发我。正文作为最终回复交付，Core 会用你的员工身份同步到频道。需要一起发布附件时，请将报告和附件用 chat.post 发到这个频道，固定 clientMessageId 为 '+JSON.stringify('schedule:'+run.id)+'；请用同一个键恢复或查询这次发布。'+crossHostUploadHint+'完成后在最终回复中如实描述交付状态。'
    else run.action.prompt+='\n\n本次报告的群组 ID 是 '+JSON.stringify(run.action.groupId)+'。正文作为最终回复交付，Core 会用你的员工身份同步进群。需要一起发布附件时，请将报告和附件用 chat.post 发到这个群，固定 clientMessageId 为 '+JSON.stringify('schedule:'+run.id)+'；请用同一个键恢复或查询这次发布。'+crossHostUploadHint+'完成后在最终回复中如实描述交付状态。'
  }
  state.runs.push(run)
  return run
}
function finish(run: ScheduleRun, status: ScheduleRun['status'], message?: string) {
  Object.assign(run, { status, message, finishedAt: stamp() })
  saveRun(run); emit('schedule:run', { ...run })
}
const TRANSIENT_SSH_RETRY_BACKOFFS_MS = [3000, 8000, 18000]
const TRANSIENT_SSH_ERROR_RE =
  /SSH 文件连接已关闭|SSH 连接已断开|SSH 连接超时|远端 Coding Agent 检查超时|exited with code 255|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|EHOSTUNREACH|ENETUNREACH|Connection closed|Connection refused|Connection reset|Connection timed out|Operation timed out|Network is unreachable|No route to host|Temporary failure in name resolution|Could not resolve hostname|Socket is not connected|Broken pipe|kex_exchange_identification|mux_client|ControlPath|channel open failed|TUNNEL_CIRCUIT_OPEN/i

export function isTransientScheduledSshError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code
  if (typeof code === 'string' && TRANSIENT_SSH_ERROR_RE.test(code)) return true
  return TRANSIENT_SSH_ERROR_RE.test(errorText(error))
}

function lastAssistantItemId(employeeId: string): string | undefined {
  try {
    const items = transcriptItemsReadOnly(employeeId)
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].role === 'assistant') return items[i].id
    }
  } catch {
    /* ignore transcript read errors */
  }
  return undefined
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(t)
      reject(signal.reason)
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    t.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function launch(item: ScheduledJob, run: ScheduleRun) {
  const controller = new AbortController()
  let timedOut = false
  const now = Date.now()
  const deadline = Math.min(now + item.timeoutSeconds * 1000,
    run.trigger !== 'manual' && item.window ? windowEnd(item.window, now) : Infinity,
    run.trigger !== 'manual' && item.until ? Date.parse(item.until) : Infinity)
  const timeout = setTimeout(() => { timedOut = true; controller.abort(new Error('Task reached its timeout or permitted time window ended')) }, Math.max(1, deadline - now))
  timeout.unref?.()
  const done = Promise.resolve().then(async () => {
    try {
      validateDelegation(run.delegation,run.action.employeeId)
      const {groupId,employeeId}=run.action
      const planner=run.delegation?.requestedBy??{kind:'operator' as const}
      if(groupId)groupDestination(groupId,employeeId,planner)
      const priorAssistantId = lastAssistantItemId(employeeId)
      let outcome!: Awaited<ReturnType<typeof executeTask>>
      for (let attempt = 0; ; attempt += 1) {
        try {
          outcome = await executeTask(run.action, run.id, controller.signal, id => { run.sessionId = id; saveRun(run) }, run.delegation)
          break
        } catch (error) {
          const producedOutput = Boolean(run.sessionId) && lastAssistantItemId(employeeId) !== priorAssistantId
          const backoffMs = TRANSIENT_SSH_RETRY_BACKOFFS_MS[attempt]
          if (
            backoffMs === undefined ||
            controller.signal.aborted ||
            !ready ||
            Boolean(loadError) ||
            producedOutput ||
            !isTransientScheduledSshError(error)
          ) {
            throw error
          }
          console.warn(`[Scheduler] transient SSH error on ${item.name} (${run.id}), retry ${attempt + 1}/${TRANSIENT_SSH_RETRY_BACKOFFS_MS.length} in ${backoffMs}ms:`, errorText(error))
          await sleepWithSignal(backoffMs, controller.signal)
          controller.signal.throwIfAborted()
          validateDelegation(run.delegation, employeeId)
          if (groupId) groupDestination(groupId, employeeId, planner)
        }
      }
      if(groupId){
        controller.signal.throwIfAborted()
        validateDelegation(run.delegation,employeeId)
        groupDestination(groupId,employeeId,planner)
        const clientMessageId='schedule:'+run.id,principal={kind:'agent' as const,employeeId}
        const posted=chatMessageIndex(groupId).messages.some(message=>message.clientMessageId===clientMessageId&&message.author.kind==='agent'&&message.author.employeeId===employeeId)
        if(!posted){
          if(!outcome.fullText)throw Error('The scheduled employee returned no report text')
          await withCaller({principal,requestId:run.id,signal:controller.signal},()=>postChatMessage({id:groupId,text:outcome.fullText,kind:'result',clientMessageId}))
        }
      }
      finish(run, 'succeeded')
    } catch (error) {
      finish(run, controller.signal.aborted ? timedOut ? 'timed_out' : 'cancelled' : /Employee is (busy|reserved)/.test(errorText(error)) ? 'skipped' : 'failed', errorText(controller.signal.aborted ? controller.signal.reason : error))
    } finally { clearTimeout(timeout); active.delete(run.id); if (ready && !loadError) queueMicrotask(tick) }
  }).catch(error => { console.error('[Scheduler]', errorText(error)) })
  active.set(run.id, { controller, done, timeout })
  emit('schedule:run', { ...run })
}
function transientDeferReason(employeeId: string, jobId: string): string | undefined {
  if (state.runs.some(other => other.status === 'running' && other.action.employeeId === employeeId)) {
    return 'employee already has a scheduled task'
  }
  try {
    const release = reserveEmployee(employeeId, 'schedule-preflight:' + jobId)
    release()
    return undefined
  } catch (error) {
    if (error instanceof EmployeeInitializationError && error.code === 'EMPLOYEE_INITIALIZING') {
      return error.message
    }
    const message = errorText(error)
    if (/Employee is (busy|reserved)/.test(message)) return message
    return undefined
  }
}
export function wakeScheduler() {
  if (!ready || loadError) return
  tick()
}

export function getSchedulerStatusSummary(): {
  total: number
  activeCount: number
  runningCount: number
  nextJob?: { name: string; nextAt: string }
} {
  const jobs = state.jobs ?? []
  const enabledJobs = jobs.filter(item => item.enabled)
  const upcoming = enabledJobs
    .filter(item => item.nextAt && Number.isFinite(Date.parse(item.nextAt)))
    .sort((a, b) => Date.parse(a.nextAt!) - Date.parse(b.nextAt!))[0]
  return {
    total: jobs.length,
    activeCount: enabledJobs.length,
    runningCount: active.size,
    ...(upcoming && upcoming.nextAt ? { nextJob: { name: upcoming.name, nextAt: upcoming.nextAt } } : {}),
  }
}
function tick() {
  if (!ready || loadError) return
  const now = Date.now()
  const dueJobs = state.jobs
    .filter(item => item.rule.kind !== 'event' && item.enabled && item.nextAt && Date.parse(item.nextAt) <= now)
    .sort((a, b) => Date.parse(b.nextAt!) - Date.parse(a.nextAt!))
  for (const item of dueJobs) {
    try {
      if (!item.enabled || !item.nextAt) continue
      const due = item.nextAt
      const dueMs = Date.parse(due)
      if (dueMs > now) continue
      const priorDefer = deferredBusyReason.get(item.id)
      const hardSkip = now - dueMs > item.graceSeconds * 1000
        ? (priorDefer ? `${priorDefer}; missed: occurrence outside graceSeconds` : 'missed: occurrence outside graceSeconds')
        : item.until && now >= Date.parse(item.until) ? 'schedule ended'
        : !inWindow(item.window, now) ? 'outside permitted window'
        : undefined
      if (!hardSkip) {
        const busyReason = transientDeferReason(item.action.employeeId, item.id)
        if (busyReason) {
          deferredBusyReason.set(item.id, busyReason)
          continue
        }
      }
      deferredBusyReason.delete(item.id)
      // Advance and persist the claim BEFORE executing any external command.
      item.occurrences = (item.occurrences ?? 0) + 1
      item.nextAt = item.maxOccurrences && item.occurrences >= item.maxOccurrences ? null : nextOccurrence(item, now)
      bump(item)
      const run = record(item, 'scheduled', due)
      if (hardSkip) { saveJobs(); finish(run, 'skipped', hardSkip) }
      else { save(run); launch(item, run) }
    } catch (error) {
      // Isolate per-job errors so a single corrupt or transiently failing job can NEVER halt the scheduler for all other jobs.
      console.error(`[Scheduler tick job ${item.id}]`, errorText(error))
    }
  }
  for (const item of state.jobs) {
    if (item.rule.kind !== 'event') continue
    try {
      drainEvent(item)
    } catch (error) {
      console.error(`[Scheduler drainEvent ${item.id}]`, errorText(error))
    }
  }
}
const MAX_EVENT_CLAIMS = 500
const MAX_PENDING_EVENTS = 1000
const pruneEventClaims = (claims: Array<{ id: string; at: string }> | undefined) =>
  !claims?.length ? claims : claims.length > MAX_EVENT_CLAIMS ? claims.slice(-MAX_EVENT_CLAIMS) : claims
const eventKey=(event:ScheduleEvent)=>JSON.stringify([event.type,event.channelId??event.conversation??event.employeeId??event.monitorId??null,event.id])
const ownPrivateReply=(item:ScheduledJob,event:ScheduleEvent)=>event.type==='message.received'&&event.conversation==='employee:'+item.action.employeeId
/** Persist arrivals before dispatch; busy employees, batch thresholds and cooldowns defer, never discard arrivals. */
function claimEvent(item:ScheduledJob,event:ScheduleEvent,delegation=item.delegation,options:{deferIfNotReady?:boolean}={}){
  requireReady()
  if(item.rule.kind!=='event')throw Error('Schedule does not have an event rule')
  validateDelegation(delegation,item.action.employeeId)
  const now=Date.now(),claims=item.eventClaims??[],key=eventKey(event)
  const previous=state.runs.find(run=>run.jobId===item.id&&(run.events??(run.event?[run.event]:[])).some(e=>eventKey(e)===key))
  if(previous||claims.some(claim=>claim.id===key)||(item.pendingEvents??[]).some(e=>eventKey(e)===key))return {jobId:item.id,status:'duplicate',runId:previous?.id}
  const ignored=!item.enabled?'paused':item.until&&now>=Date.parse(item.until)?'ended':item.maxOccurrences&&(item.occurrences??0)>=item.maxOccurrences?'limit reached':undefined
  if(ignored)return {jobId:item.id,status:'ignored',reason:ignored}
  if(!options.deferIfNotReady)assertEmployeeReady(item.action.employeeId)
  let queuedEvent:ScheduleEvent=event
  if(isNewsEventRule(item.rule)&&event.matchedBuckets?.length){
    const filteredBuckets=filterNewBucketsAgainstPending(item.pendingEvents??[],event.matchedBuckets,item.rule)
    if(!filteredBuckets.length)return {jobId:item.id,status:'duplicate'}
    queuedEvent={...event,matchedBuckets:filteredBuckets,receivedAt:event.receivedAt??now}
  }
  item.pendingEvents=isNewsEventRule(item.rule)
    ?prunePendingEventsFairly([...(item.pendingEvents??[]),queuedEvent],MAX_PENDING_EVENTS,item.rule)
    :[...(item.pendingEvents??[]),queuedEvent].slice(-MAX_PENDING_EVENTS)
  const run=drainEvent(item,delegation)
  if(!run)save()
  return {jobId:item.id,status:run?'started':'queued',runId:run?.id,pending:item.pendingEvents.length}
}
function canReadScheduleEvent(event:ScheduleEvent,principal:import('../../shared/management').PrincipalRef){
  if(!event.channelId)return true
  return event.sourceId?channelSourceLevel(event.channelId,event.sourceId,principal)!=='none':canReadChannel(event.channelId,principal)
}
function sanitizeEventForPrincipal(ev:ScheduleEvent,principal:import('../../shared/management').PrincipalRef):ScheduleEvent{
  if(canReadScheduleEvent(ev,principal))return ev
  const {data:_,authorName:__,sourceId:___,platform:____,...rest}=ev
  return rest
}
function projectJobForCaller(item:ScheduledJob,principal:import('../../shared/management').PrincipalRef):ScheduledJob{
  if(!item.pendingEvents?.length||principal.kind==='operator')return item
  const changedAny=item.pendingEvents.some(ev=>!canReadScheduleEvent(ev,principal))
  if(!changedAny)return item
  return {...item,pendingEvents:item.pendingEvents.map(ev=>sanitizeEventForPrincipal(ev,principal))}
}
function projectRunForCaller(run:ScheduleRun,principal:import('../../shared/management').PrincipalRef):ScheduleRun{
  if(principal.kind==='operator')return run
  const events=run.events??(run.event?[run.event]:[])
  const hasHidden=events.some(ev=>!canReadScheduleEvent(ev,principal))
  if(!hasHidden)return run
  const sanitizedEvents=run.events?.map(ev=>sanitizeEventForPrincipal(ev,principal))
  const sanitizedEvent=run.event?sanitizeEventForPrincipal(run.event,principal):undefined
  const {triggerSummary:_,...rest}=run
  return {...rest,...(sanitizedEvent?{event:sanitizedEvent}:{}),...(sanitizedEvents?{events:sanitizedEvents}:{})}
}
function grantEphemeralAccessForDrainedNews(employeeId:string,events:ScheduleEvent[],planner:import('../../shared/management').PrincipalRef){
  const target={kind:'agent' as const,employeeId}
  for(const ev of events){
    if(!ev.channelId||!ev.id?.startsWith('np_'))continue
    if(!canReadScheduleEvent(ev,target)||!canReadScheduleEvent(ev,planner))continue
    try{
      const row=liveChannelPost(ev.id)
      if(canonicalChannelId(String(row.channel_id))!==canonicalChannelId(ev.channelId))continue
      if(channelSourceLevel(row.channel_id,row.source_id,target)==='none'||channelSourceLevel(row.channel_id,row.source_id,planner)==='none')continue
      const snapshot=projectChannelPost(row)
      grantEphemeralChannelEntryAccess({channelId:ev.channelId,entryId:ev.id,grantees:[employeeId],snapshot})
    }catch{/* Post may have expired/deleted while waiting in buffer; skip ephemeral grant cleanly. */}
  }
}
function drainEvent(item:ScheduledJob,delegation=item.delegation){
 if(item.rule.kind!=='event'||!item.enabled||!item.pendingEvents?.length)return
 // Old versions queued private replies without their author; do not replay that feedback loop.
 const arrivals=item.pendingEvents.filter(event=>!ownPrivateReply(item,event))
 if(arrivals.length!==item.pendingEvents.length){item.pendingEvents=arrivals;save();if(!arrivals.length)return}
 const now=Date.now(),last=item.eventClaims?.at(-1)
 if((item.until&&now>=Date.parse(item.until))||(item.maxOccurrences&&(item.occurrences??0)>=item.maxOccurrences)){
  item.pendingEvents=[];bump(item);saveJobs();return
 }
 if(!inWindow(item.window,now)||last&&now-Date.parse(last.at)<item.rule.cooldownSeconds*1000)return
 if(state.runs.some(r=>r.status==='running'&&r.action.employeeId===item.action.employeeId))return
 const planner=delegation?.requestedBy??{kind:'operator' as const}
 let events:ScheduleEvent[]
 let remaining:ScheduleEvent[]
 let triggerSummary:string|undefined
 if(isNewsEventRule(item.rule)){
  const newsBatchCap=Math.max(100,item.rule.minCount??100,...(item.rule.branches?.map(b=>b.minCount??1)??[]))
  // Cheap pre-check before SQLite delegation validation so 250ms tick stays near-zero cost while buffering.
  if(!selectReadyNewsBatch(item,now,newsBatchCap))return
  try{validateDelegation(delegation,item.action.employeeId)}
  catch(error){Object.assign(item,{enabled:false,nextAt:null,disabledReason:'authorization_revoked'});bump(item);save();console.error('[Plan event authorization revoked]',errorText(error));return}
  // Re-verify per-post channel read authorization before selecting the final batch.
  const target={kind:'agent' as const,employeeId:item.action.employeeId}
  const authorized=item.pendingEvents.filter(ev=>canReadScheduleEvent(ev,target)&&canReadScheduleEvent(ev,planner))
  if(authorized.length!==item.pendingEvents.length){item.pendingEvents=authorized;save();if(!authorized.length)return}
  const batch=selectReadyNewsBatch(item,now,newsBatchCap)
  if(!batch)return
  events=batch.events
  remaining=batch.remaining
  if(item.rule.event==='news.arrived'||ruleHasBatchingOrFilters(item.rule))triggerSummary=batch.summary
 }else{
  try{validateDelegation(delegation,item.action.employeeId)}
  catch(error){Object.assign(item,{enabled:false,nextAt:null,disabledReason:'authorization_revoked'});bump(item);save();console.error('[Plan event authorization revoked]',errorText(error));return}
  events=item.pendingEvents.slice(0,100)
  remaining=item.pendingEvents.slice(events.length)
 }
 try{assertEmployeeReady(item.action.employeeId);const release=reserveEmployee(item.action.employeeId,'event-preflight:'+item.id);release()}
 catch{return}
 item.pendingEvents=remaining
 const at=stamp()
 item.eventClaims=pruneEventClaims([...(item.eventClaims??[]),...events.map(e=>({id:eventKey(e),at}))]);item.occurrences=(item.occurrences??0)+1;bump(item)
 const run=record({...item,delegation},'event',at);run.event=events[0];run.events=events
 if(triggerSummary)run.triggerSummary=triggerSummary
 if(isNewsEventRule(item.rule))grantEphemeralAccessForDrainedNews(item.action.employeeId,events,planner)
 run.action.prompt+='\n\n'+scheduleEventPrompt(events,triggerSummary)
 save(run);launch(item,run);return run
}
/** Called only by Core publications/monitors. Public clients cannot forge native events. */
export function notifyScheduleEvent(event:ScheduleEvent,authorId?:string){
  if(!ready||loadError)return
  const grouped=event.type==='message.received'&&event.conversation?.startsWith('group:')&&event.messageId
  const message=grouped?chatMessageIndex(event.conversation!.slice(6)).byId.get(event.messageId!):undefined
  for(const item of state.jobs){
    const rule=item.rule
    if(!item.enabled||rule.kind!=='event'||rule.event!==event.type||item.action.employeeId===authorId||ownPrivateReply(item,event))continue
    if(rule.channelId&&rule.channelId!==event.channelId||rule.conversation&&rule.conversation!==event.conversation||rule.employeeId&&rule.employeeId!==event.employeeId||rule.monitorId&&rule.monitorId!==event.monitorId)continue
    if(message&&(!canReadGroupMessage(message,{kind:'agent',employeeId:item.action.employeeId})||item.delegation&&!canReadGroupMessage(message,item.delegation.requestedBy)))continue
    try{validateDelegation(item.delegation,item.action.employeeId)}
    catch(error){Object.assign(item,{enabled:false,nextAt:null,disabledReason:'authorization_revoked'});bump(item);save();console.error('[Plan event authorization revoked]',errorText(error));continue}
    try{claimEvent(item,event,item.delegation,{deferIfNotReady:true})}
    catch(error){console.error('[Plan event transient]',errorText(error))}
  }
}
/** Called by Core channel ingestion on every genuinely new post (never on edits/duplicates). Evaluates both news.arrived and channel.posted rules in real time. */
export function notifyNewsArrived(fact:NewsArrivalFact,authorId?:string){
  if(!ready||loadError)return
  const canonicalFactChannel=canonicalChannelId(fact.channelId)
  const normalizedFact:NewsArrivalFact={...fact,channelId:canonicalFactChannel}
  const previewData={
    ...(normalizedFact.channelName?{channelName:normalizedFact.channelName}:{}),
    platform:normalizedFact.plugin,
    sourceId:normalizedFact.sourceId,
    sourceName:normalizedFact.sourceName,
    ...(normalizedFact.authorName?{authorName:normalizedFact.authorName}:{}),
    ...(normalizedFact.title?{title:normalizedFact.title.slice(0,220)}:{}),
    ...(normalizedFact.url?{url:normalizedFact.url}:{}),
    publishedAt:normalizedFact.publishedAt,
    ...(normalizedFact.hasMedia?{hasMedia:true}:{}),
    ...(normalizedFact.hasLinks?{hasLinks:true}:{}),
  }
  for(const item of state.jobs){
    const rule=item.rule
    if(!item.enabled||rule.kind!=='event'||(rule.event!=='news.arrived'&&rule.event!=='channel.posted')||item.action.employeeId===authorId)continue
    if(item.action.channelId&&canonicalChannelId(item.action.channelId)===canonicalFactChannel)continue
    if(rule.event==='channel.posted'&&canonicalChannelId(rule.channelId??'')!==canonicalFactChannel)continue
    try{validateDelegation(item.delegation,item.action.employeeId)}
    catch(error){Object.assign(item,{enabled:false,nextAt:null,disabledReason:'authorization_revoked'});bump(item);save();console.error('[Plan event authorization revoked]',errorText(error));continue}
    const planner=item.delegation?.requestedBy??{kind:'operator' as const}
    const target={kind:'agent' as const,employeeId:item.action.employeeId}
    if(channelSourceLevel(canonicalFactChannel,normalizedFact.sourceId,target)==='none'||channelSourceLevel(canonicalFactChannel,normalizedFact.sourceId,planner)==='none')continue
    const matchedBuckets=matchNewsRule(rule,normalizedFact,canonicalChannelId)
    if(!matchedBuckets.length)continue
    const event:ScheduleEvent={
      type:rule.event,
      channelId:canonicalFactChannel,
      id:normalizedFact.id,
      sourceId:normalizedFact.sourceId,
      platform:normalizedFact.plugin,
      ...(normalizedFact.authorName?{authorName:normalizedFact.authorName}:{}),
      receivedAt:normalizedFact.receivedAt,
      matchedBuckets,
      data:previewData,
    }
    try{claimEvent(item,event,item.delegation,{deferIfNotReady:true})}
    catch(error){console.error('[Plan news event transient]',errorText(error))}
  }
}
export const notifyChannelSchedule=(channelId:string,id:string,authorId?:string)=>notifyScheduleEvent({type:'channel.posted',channelId,id},authorId)
export function notifySessionSchedule(employeeId:string,messageId:string,sessionId:string){
 if(state.runs.some(r=>r.status==='running'&&r.sessionId===sessionId))return // a wake-up must not trigger itself
 notifyScheduleEvent({type:'session.completed',id:messageId,employeeId})
}

export async function stopScheduler() {
  ready = false; if (timer) { clearInterval(timer); timer = undefined }
  deferredBusyReason.clear()
  const now = Date.now()
  const rearmOnGracefulStop = new Map<string, { jobId: string; scheduledAt: string }>()
  for (const runId of active.keys()) {
    const run = state.runs.find(r => r.id === runId && r.status === 'running')
    if (!run || run.trigger !== 'scheduled' || deletingJobs.has(run.jobId)) continue
    const item = state.jobs.find(j => j.id === run.jobId)
    if (!item || !item.enabled || item.rule.kind === 'event') continue
    const dueMs = Date.parse(run.scheduledAt)
    if (!Number.isFinite(dueMs) || now - dueMs > item.graceSeconds * 1000) continue
    if (item.until && now >= Date.parse(item.until)) continue
    rearmOnGracefulStop.set(run.id, { jobId: item.id, scheduledAt: run.scheduledAt })
  }
  for (const item of active.values()) { clearTimeout(item.timeout); item.controller.abort(new Error('Service is stopping')) }
  await Promise.all([...active.values()].map(item => item.done))
  clearBackgroundSync(file)
  if (rearmOnGracefulStop.size) {
    let jobsRequeued = false
    const settledNow = Date.now()
    for (const [runId, { jobId, scheduledAt }] of rearmOnGracefulStop) {
      const item = state.jobs.find(j => j.id === jobId)
      if (!item || !item.enabled || item.rule.kind === 'event' || deletingJobs.has(jobId)) continue
      const dueMs = Date.parse(scheduledAt)
      if (!Number.isFinite(dueMs) || settledNow - dueMs > item.graceSeconds * 1000) continue
      if (item.until && settledNow >= Date.parse(item.until)) continue
      const finishedRun = state.runs.find(r => r.id === runId)
      if (finishedRun?.status === 'cancelled' && finishedRun.message === 'Service is stopping') {
        item.nextAt = scheduledAt
        item.occurrences = Math.max(0, (item.occurrences ?? 1) - 1)
        bump(item)
        jobsRequeued = true
      }
    }
    if (jobsRequeued) {
      pruneRunsInMemory()
      atomicJson(file, { version: 1, jobs: state.jobs, runs: [] }, false, true)
    }
  }
  if (runFlushTimer) { clearTimeout(runFlushTimer); runFlushTimer = undefined }
  let settledChain: Promise<void> | undefined
  while (settledChain !== runWriteChain) {
    settledChain = runWriteChain
    await settledChain.catch(() => {})
  }
  try { flushRunsSync() } catch (error) { console.error('[Scheduler run flush]', errorText(error)) }
}

export async function scheduleRequest(method: string, args: Record<string, any>) {
  if (method === 'schema') return {
    version: 1, inputSchema:SCHEDULE_SPEC_SCHEMA,hostTimezone:Intl.DateTimeFormat().resolvedOptions().timeZone,now:stamp(),selfScheduling:'Every role manages its assigned tasks regardless of creator. Manager manages Employees; Governor manages Employees and Managers. Secretary manages all legal targets, including peer Secretaries. Other peers/superiors remain forbidden.',relativeTime:'afterSeconds is resolved by Core once; use clientRequestId for retry-safe creation',maxOccurrences:'Optional limit on scheduled occurrences including skips; manual runs do not consume it',action: { type: 'agent', employeeId: 'required saved employee ID', engine: 'inferred on create, pinned afterwards', prompt: 'required instruction; shell/CLI commands are performed by this employee', model: 'optional engine model ID', effort: ['none','low','medium','high','xhigh','max'], thinking: 'optional boolean, Claude only' },
    rule: { once: {at:'ISO timestamp with offset'}, interval:{everySeconds:'integer 1..31536000',anchor:'ISO timestamp with offset'}, weekly:{time:'HH:mm',days:'1=Monday..7=Sunday; all days means daily',timezone:'IANA zone'},monthly:{time:'HH:mm',day:'1..31 or last; missing dates skip that month',timezone:'IANA zone'},event:{event:'signal, channel.posted, news.arrived, message.received, session.completed, monitor.output or monitor.exited',conversation:'required for message.received',employeeId:'required for session.completed',monitorId:'required for monitor.*',channelId:'required only for channel.posted',newsArrived:'supports global/multi-channel/platform/source/author/keyword/media/link filters, minCount (1..500), countBy (total|channel|platform|source), maxWaitSeconds, dedupeBy (post|title), and composable branches with matchMode (any|all|pool)',cooldownSeconds:'0..86400; default 60; nextAt is null while waiting; use schedule.trigger only for signal'} },
    window: {start:'HH:mm inclusive',end:'HH:mm exclusive; may cross midnight',days:'optional weekdays of window start',timezone:'IANA zone'},
    defaults:{timeoutSeconds:1800,graceSeconds:60,calendarGraceSeconds:43200,enabled:true}, source:'optional plugin/caller namespace', until:'optional exclusive ISO end time',
    policies:{busy:'defer within graceSeconds, skip if still busy past grace; never interrupt manual work',late:'skip outside grace; never replay a backlog',restart:'interrupted runs are not replayed',manual:'run ignores calendar/window, keeps timeout',window:'scheduled turns stop when their window or until ends',permission:'inherits employee permissionMode; never escalated',overrides:'temporary model/effort/thinking, original preferences restored'},
    commands:['status','list','get','create','update','pause','resume','delete','preview','run','history','cancel','trigger'], documentation:'SCHEDULER.md'
  }
  if(method==='preview'&&args.id!==undefined&&args.spec!==undefined)throw Error('Choose a saved schedule ID or a spec, not both')
  if(method==='preview'&&args.patch!==undefined&&args.id===undefined)throw Error('A draft preview patch requires a saved schedule ID')
  const rawSpec=args.spec
  if(args.spec)args={...args,spec:normalizeInput(args.spec)}
  if(args.patch)args={...args,patch:normalizeInput(args.patch,true)}
  const context=requestContext()
  authorize('schedule.'+method,args)
  if(args.employee==='self'){if(context.principal.kind!=='agent')throw Error('self requires an employee identity');args={...args,employee:context.principal.employeeId}}
  const visible=(item:ScheduledJob|ScheduleRun)=>scheduleAccess(item).read
  if(method==='delete'&&args.ids!==undefined){
    if(args.id!==undefined||!Array.isArray(args.ids)||!args.ids.length||args.ids.length>100||args.ids.some((id:unknown)=>typeof id!=='string'||!id)||new Set(args.ids).size!==args.ids.length)throw Error('Choose id or 1–100 unique ids')
    if(Object.keys(args).some(key=>!['ids','expectedRevisions'].includes(key)))throw Error('Unknown batch deletion field')
    const revisions=args.expectedRevisions
    if(revisions!==undefined&&(!revisions||typeof revisions!=='object'||Array.isArray(revisions)||Object.keys(revisions).length!==args.ids.length||args.ids.some((id:string)=>!Object.hasOwn(revisions,id))))throw Error('expectedRevisions must contain exactly the selected IDs')
    requireReady();const selected:ScheduledJob[]=args.ids.map((id:string)=>job(id))
    for(const item of selected){assertScheduleAction('delete',item);revisionCheck(item,revisions?.[item.id])}
    const continuingRunIds=await deleteJobs(selected);return {deleted:true,ids:selected.map(item=>item.id),count:selected.length,...(continuingRunIds.length?{continuingRunIds}:{})}
  }
  if(args.expectedRevisions!==undefined)throw Error('expectedRevisions requires ids')
  const target=args.id?(method==='cancel'?state.runs.find(run=>run.id===args.id):state.jobs.find(job=>job.id===args.id)):undefined
  if(target)assertScheduleAction(method==='preview'?(args.patch?'update':'get'):method,target)
  if(args.spec?.action?.employeeId)authorize('schedule.'+method,args,args.spec.action.employeeId,context)
  if(args.patch?.action?.employeeId)authorize('schedule.'+method,args,args.patch.action.employeeId,context)
  if(target&&method!=='cancel')revisionCheck(target as ScheduledJob,args.expectedRevision)
  const finishInteraction=beginManagementInteraction('schedule.'+method,args.spec?.action?.employeeId??target?.action.employeeId??args.employee,context)
  try{
  if(method==='status'&&context.principal.kind!=='operator')return {running:ready&&!loadError,jobs:state.jobs.filter(visible).length,active:state.runs.filter(run=>visible(run)&&run.status==='running').map(run=>run.id)}
  if (method === 'status') return { running: ready && !loadError, error: loadError, jobs: state.jobs.length, enabled: state.jobs.filter(j => j.enabled && (j.nextAt || j.rule.kind==='event'&&(!j.until||Date.parse(j.until)>Date.now())&&(!j.maxOccurrences||(j.occurrences??0)<j.maxOccurrences))).length, active: [...active.keys()], file }
  requireReady()
  switch (method) {
    case 'list': return state.jobs.filter(visible).filter(j => (!args.employee || j.action.employeeId === args.employee) && (!args.source || j.source === args.source)).map(item => projectJobForCaller(item, context.principal))
    case 'get': return projectJobForCaller(job(args.id), context.principal)
    case 'create': {
      if(!args.spec||typeof args.spec!=='object'||Array.isArray(args.spec))throw Error('schedule.create requires args.spec: {name, action:{type:"agent", employeeId, prompt}, rule or afterSeconds}. clientRequestId belongs beside spec. Read api.describe schedule.create.')
      assertEmployeeReady(args.spec?.action?.employeeId)
      const key=args.clientRequestId
      if(key!==undefined&&(typeof key!=='string'||!key.trim()||key.length>160))throw Error('clientRequestId must be 1–160 characters')
      const fingerprint=createHash('sha256').update(JSON.stringify(stable(rawSpec))).digest('hex')
      if(key){
        const previous=state.jobs.find(item=>item.clientRequestId===key&&JSON.stringify(item.createdBy??item.delegation?.requestedBy??{kind:'operator'})===JSON.stringify(context.principal))
        if(previous){if(!visible(previous))throw Error('Creation key belongs to a schedule outside your current scope');if(previous.requestFingerprint!==fingerprint)throw Error('clientRequestId already used with different content');return previous}
      }
      const graceExplicit = args.spec.graceSeconds !== undefined
      const spec = validate(args.spec), nextAt = future(spec), now = stamp()
      const item: ScheduledJob = { ...spec, ...(graceExplicit?{graceExplicit:true}:{}), delegation:scheduleDelegation(spec.action,spec.rule),id: `job_${randomUUID()}`,createdAt:now,updatedAt:now,nextAt,revision:1,occurrences:0,createdBy:context.principal,...(key?{clientRequestId:key,requestFingerprint:fingerprint}:{}) }
      state.jobs.push(item); save(); return item
    }
    case 'update': {
      const item = job(args.id)
      if (state.runs.some(r => r.jobId === item.id && r.status === 'running')) throw new Error('Cancel the active run before updating its schedule')
      const orphan=!scheduleAccess(item).exists&&args.patch.action===undefined&&!(args.patch.enabled??item.enabled)
      const nextGraceExplicit = args.patch.graceSeconds !== undefined ? true : Boolean(item.graceExplicit)
      const mergedInput = {
        ...item,
        ...args.patch,
        graceSeconds: args.patch.graceSeconds !== undefined
          ? args.patch.graceSeconds
          : item.graceExplicit
            ? item.graceSeconds
            : undefined as unknown as number,
      }
      const spec = validate(mergedInput,orphan)
      if(spec.action.employeeId!==item.action.employeeId||JSON.stringify(stable(spec.rule))!==JSON.stringify(stable(item.rule)))item.pendingEvents=[]
      const timing = (value: ScheduleSpec) => JSON.stringify(stable([value.rule,value.window??null,value.until??null,value.maxOccurrences??null,value.enabled]))
      const rescheduled = timing(spec) !== timing(item)
      const nextAt = rescheduled ? future(spec) : item.nextAt
      if(rescheduled&&spec.maxOccurrences&&(item.occurrences??0)>=spec.maxOccurrences&&spec.enabled)throw Error('Occurrence limit reached; increase or clear maxOccurrences to resume')
      deferredBusyReason.delete(item.id)
      Object.assign(item, spec, { graceExplicit: nextGraceExplicit || undefined, delegation:orphan?item.delegation:scheduleDelegation(spec.action,spec.rule),nextAt, disabledReason:orphan?'employee_removed':undefined }); bump(item);save(); return item
    }
    case 'pause': { const item = job(args.id); deferredBusyReason.delete(item.id); item.enabled = false; bump(item);save(); return item }
    case 'resume': {
      const item = job(args.id), spec = validate({ ...item, enabled: true }), nextAt = future(spec)
      const delegation=scheduleDelegation(spec.action,spec.rule);validateDelegation(delegation,spec.action.employeeId)
      if(item.maxOccurrences&&(item.occurrences??0)>=item.maxOccurrences)throw Error('Occurrence limit reached; increase or clear maxOccurrences first')
      if(isNewsEventRule(spec.rule)&&item.pendingEvents?.length){
        const nowMs=Date.now(),target={kind:'agent' as const,employeeId:spec.action.employeeId}
        item.pendingEvents=item.pendingEvents.filter(ev=>canReadScheduleEvent(ev,target)&&canReadScheduleEvent(ev,delegation.requestedBy)).map(ev=>({...ev,receivedAt:nowMs}))
      }
      deferredBusyReason.delete(item.id)
      Object.assign(item, spec, { delegation,nextAt, disabledReason: undefined });bump(item); save(); return projectJobForCaller(item, context.principal)
    }
    case 'delete': {
      const continuingRunIds=await deleteJobs([job(args.id)]);return {deleted:true,...(continuingRunIds.length?{continuingRunIds}:{})}
    }
    case 'preview': {
      if(args.patch&&!args.id)throw Error('A draft preview patch requires a saved schedule ID')
      const saved = args.id ? job(args.id) : undefined
      const spec = saved ? (args.patch ? validate({...saved,...args.patch}) : saved) : validate(args.spec)
      const count=args.count??5
      if(!Number.isInteger(count)||count<1||count>100)throw Error('count must be 1..100')
      const remaining=spec.maxOccurrences?Math.max(0,spec.maxOccurrences-((spec as ScheduledJob).occurrences??0)):count
      const now=Date.now(),after=args.after?Date.parse(instant(args.after)):now
      if(saved){
        const projected={...saved,...spec,...(args.patch?{nextAt:nextOccurrence(spec,now)}:{})}
        return {times:forecastSchedule(projected,after,count,now)}
      }
      return {times:remaining?preview(spec,after,Math.min(count,remaining)):[]}
    }
    case 'trigger': {
      if(Object.keys(args).some(key=>!['id','eventId'].includes(key)))throw Error('Unknown event signal field')
      const item=job(args.id)
      if(item.rule.kind!=='event'||item.rule.event!=='signal')throw Error('Only signal schedules accept schedule.trigger; native events are Core-owned')
      if(typeof args.eventId!=='string'||!args.eventId.trim()||args.eventId.length>160)throw Error('eventId must contain 1–160 characters')
      validate(item);return claimEvent(item,{type:'signal',id:args.eventId},scheduleDelegation(item.action,item.rule))
    }
    case 'run': {
      const item = job(args.id)
      assertEmployeeReady(item.action.employeeId)
      validate(item);const delegation=scheduleDelegation(item.action,item.rule);validateDelegation(delegation,item.action.employeeId)
      if (state.runs.some(r => r.status === 'running' && r.action.employeeId === item.action.employeeId)) throw new Error('Employee already has a scheduled task')
      const run = record({...item,delegation}, 'manual', stamp()); saveRun(run); launch(item, run); return { ...run }
    }
    case 'history': return state.runs.filter(visible).filter(r => (!args.id || r.jobId === args.id) && (!args.employee || r.action.employeeId === args.employee)).slice(-(Math.max(1, Math.min(1000, Number(args.limit) || 50)))).reverse().map(run => projectRunForCaller(run, context.principal))
    case 'cancel': return cancel(args.id)
    default: throw new Error('Unknown scheduler method')
  }
  }finally{finishInteraction()}
}
function assertScheduleAction(method:string,item:ScheduledJob|ScheduleRun){
 const access=scheduleAccess(item),reading=['get','history','list','status'].includes(method)
 if(!access.read||!reading&&!access.maintain)throw Error('Forbidden schedule')
 if(!reading&&deletingJobs.has('jobId' in item?item.jobId:item.id))throw Error('Schedule deletion is in progress')
 // Cleanup of detached records is allowed; execution always needs a current legal target.
 if(!reading&&!['pause','delete','cancel','update'].includes(method)&&!access.execute)throw Error('Schedule target is unavailable or outside your scheduling scope')
 if(!reading&&access.exists)authorize('schedule.'+method,{},item.action.employeeId)
}
export function scheduleCapabilities(item:ScheduledJob){
 const allowedActions:string[]=[],blockedActions:Record<string,string>={}
 for(const action of ['get','update','pause','resume','delete','preview','run','history','cancel','trigger']){
  try{
   assertScheduleAction(action==='preview'?'get':action,item)
   const running=state.runs.some(run=>run.jobId===item.id&&run.status==='running')
   if(action==='update'&&running)throw Error('Cancel the active run before editing')
   if(action==='cancel'&&!running)throw Error('No active run')
   if(action==='trigger'&&(item.rule.kind!=='event'||item.rule.event!=='signal'))throw Error('Only signal event schedules can be triggered')
   if(['run','resume','trigger'].includes(action)){assertEmployeeReady(item.action.employeeId);validate(item);validateDelegation(scheduleDelegation(item.action,item.rule),item.action.employeeId)}
   allowedActions.push('schedule.'+action)
  }catch(error){blockedActions['schedule.'+action]=errorText(error)}
 }
 return {allowedActions,blockedActions}
}
let externalDeleteListener: ((ids: string[]) => void) | undefined
let inNotebookScheduleCascade = false
export function registerExternalScheduleDeleteListener(fn: (ids: string[]) => void) {
  externalDeleteListener = fn
}
function persistedScheduleExists(id: string): boolean {
  if (!existsSync(file)) return false
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(data?.jobs) && data.jobs.some((j: any) => j?.id === id)
  } catch {
    return true
  }
}
export function canCascadeDeleteScheduleForNotebook(id: string): boolean {
  if (loadError) return false
  if (!ready) return !persistedScheduleExists(id)
  const item = state.jobs.find(j => j.id === id)
  if (!item) return true
  try {
    assertScheduleAction('delete', item)
    return true
  } catch {
    return false
  }
}
export async function cascadeDeleteScheduleForNotebook(id: string): Promise<ScheduledJob | null> {
  if (loadError) throw new Error(loadError)
  if (!ready) {
    if (persistedScheduleExists(id)) throw new Error('Scheduler is not running')
    return null
  }
  const item = state.jobs.find(j => j.id === id)
  if (!item || deletingJobs.has(id)) return null
  assertScheduleAction('delete', item)
  const snapshot = structuredClone(item)
  inNotebookScheduleCascade = true
  try {
    await deleteJobs([item])
  } finally {
    inNotebookScheduleCascade = false
  }
  return snapshot
}
export function restoreScheduleFromNotebookSnapshot(snapshot: ScheduledJob): ScheduledJob | null {
  if (loadError || !ready) return null
  const existing = state.jobs.find(j => j.id === snapshot.id)
  if (existing) return existing
  if (!scheduleAccess(snapshot).maintain) throw Error('Forbidden schedule')
  const restored = structuredClone(snapshot)
  const employeeExists = readStoreReadOnly().sessions.some(card => card.id === restored.action.employeeId && !card.deleting)
  if (!employeeExists) {
    restored.enabled = false
    restored.nextAt = null
    restored.disabledReason = 'employee_removed'
  } else {
    try {
      const delegation = scheduleDelegation(restored.action, restored.rule)
      validateDelegation(delegation, restored.action.employeeId)
      restored.delegation = delegation
      restored.disabledReason = undefined
      if (restored.enabled) {
        if (restored.rule.kind === 'event') {
          const ended = Boolean(
            (restored.until && Date.parse(restored.until) <= Date.now()) ||
            (restored.maxOccurrences && (restored.occurrences ?? 0) >= restored.maxOccurrences),
          )
          if (ended) restored.enabled = false
          restored.nextAt = null
        } else {
          const next = nextOccurrence(restored, Date.now())
          if (!next || (restored.maxOccurrences && (restored.occurrences ?? 0) >= restored.maxOccurrences)) {
            restored.enabled = false
            restored.nextAt = null
          } else {
            restored.nextAt = next
          }
        }
      } else {
        restored.nextAt = null
      }
    } catch {
      restored.enabled = false
      restored.nextAt = null
      restored.disabledReason = 'authorization_revoked'
    }
  }
  bump(restored)
  state.jobs.push(restored)
  save()
  return restored
}
async function deleteJobs(items:ScheduledJob[]){
 const ids=new Set(items.map(item=>item.id)),principal=requestContext().principal
 const continuing=new Set(state.runs.filter(run=>principal.kind==='agent'&&ids.has(run.jobId)&&run.status==='running'&&run.action.employeeId===principal.employeeId&&run.sessionId&&getLive(run.sessionId)?.currentTask?.runId===run.id).map(run=>run.id))
 for(const item of items){deletingJobs.add(item.id);deferredBusyReason.delete(item.id);item.enabled=false;item.nextAt=null;bump(item)}
 try{
  save() // Persist before awaiting cancellation; concurrent edits cannot re-enable a deleting record.
  await Promise.all(state.runs.filter(run=>ids.has(run.jobId)&&run.status==='running'&&!continuing.has(run.id)).map(run=>cancel(run.id)))
  state.jobs=state.jobs.filter(item=>!ids.has(item.id));save()
  if(!inNotebookScheduleCascade&&externalDeleteListener){try{externalDeleteListener([...ids])}catch{}}
  return [...continuing]
 }finally{for(const id of ids)deletingJobs.delete(id)}
}
async function cancel(id: string) {
  const run = state.runs.find(r => r.id === id)
  if (!run) throw new Error('Unknown run')
  const task = active.get(id)
  if (task) { task.controller.abort(new Error('Cancelled by user')); await task.done }
  return run
}
