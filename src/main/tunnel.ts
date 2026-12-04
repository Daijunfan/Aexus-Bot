import {storageFolderName} from '../shared/storage-folder'
import {allocateUniqueSlug,employeeFolderSlug,RESERVED_WORKSPACE_CONTAINER_SET} from '../shared/directory-names'
import {applicationRoot} from './resources'
import {terminateTree} from './platform'
import {cloudHostAskpass,cloudHostTarget} from './cloud-hosts'
import {createHash,randomUUID} from 'node:crypto'
import {employeeSettings,type Store} from '../shared/types'
import {chooseEmployeeWorkspace,cloudDirectory,cloudRelative} from './workspaces'
import fs from 'node:fs'
import path from 'node:path'
import {homedir} from 'node:os'
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process'
import {createInterface} from 'node:readline'
import {APP_HOME} from '../shared/protocol'
import {remoteTarget,type RemoteTarget} from '../shared/remote'
import {childEnv,resolveBinary} from './exec'
import type {Engine} from '../shared/types'

export function tunnelDirectory(){return process.env.AEXUS_BOT_TUNNEL_DIR||(process.resourcesPath&&fs.existsSync(path.join(process.resourcesPath,'Modules/Tunnel'))?path.join(process.resourcesPath,'Modules/Tunnel'):path.join(applicationRoot(),'Modules/Tunnel'))}
export const python=()=>{const candidate=resolveBinary('python3',process.env.AEXUS_BOT_PYTHON);return process.platform==='win32'&&candidate==='python3'?resolveBinary('python',process.env.AEXUS_BOT_PYTHON):candidate}
export function tunnelConfig(target:RemoteTarget){
  const value:Record<string,unknown>={host:target.host,directory:target.directory,os:target.os,cli_bin:target.cliBin,port:target.port,proxy_jump:target.jump}
  for(const [key,field] of [['identityFile','identity_file'],['knownHosts','known_hosts'],['sshConfig','ssh_config']] as const){
    const file=target[key];if(!file)continue
    if(!path.isAbsolute(file)&&!file.startsWith('~/'))throw new Error('SSH 文件配置必须使用绝对路径或 ~/')
    const resolved=file.startsWith('~/')?path.join(homedir(),file.slice(2)):file
    if(!fs.existsSync(resolved))throw new Error(`SSH ${key==='identityFile'?'私钥':key==='knownHosts'?'主机信任文件':'配置文件'}不存在：${resolved}。请在 Cloud Hosts 修复文件路径；这不是员工管理权限错误。`)
    value[field]=resolved
  }
  if(target.credentialId)value.askpass=cloudHostAskpass(target.credentialId,target)
  return value
}
export type RemoteLaunch={cwd:string;args:string[];server:{command:string;args:string[]};instructions:string}
function remoteError(message:string){
  const missing=message.match(/Target working directory does not exist: ([^\r\n]+)/)
  return new Error(missing?`云端工作目录不存在：${missing[1]}。请在员工资料中重新绑定已有目录，或恢复原目录后重试连接。重试不会自动恢复已删除的文件。`:message)
}
function bridge(operation:string,input:Record<string,unknown>):Promise<any>{
  return new Promise((resolve,reject)=>{
    const child=spawn(python(),[path.join(tunnelDirectory(),'bridge.py'),operation],{env:childEnv(),stdio:['pipe','pipe','pipe']});let out='',error=''
    const timer=setTimeout(()=>{terminateTree(child,true);child.kill('SIGTERM');reject(new Error('SSH 连接超时，请检查主机、密钥和 known_hosts'))},25000);timer.unref?.()
    child.stdout.on('data',v=>out+=v);child.stderr.on('data',v=>error+=v);child.stdin.on('error',()=>{})
    child.on('error',e=>{clearTimeout(timer);reject(e)});child.on('close',code=>{clearTimeout(timer);if(code!==0)return reject(remoteError(error.trim()||'Tunnel 连接失败'));try{resolve(JSON.parse(out))}catch{reject(new Error('Tunnel 返回无效响应'))}})
    child.stdin.end(JSON.stringify(input))
  })
}
export function checkRemote(value:unknown){const target=remoteTarget(value);if(!target)throw new Error('请先配置云主机');return bridge('check',{target:tunnelConfig(target)})}
export function pingRemote(value:unknown){const target=remoteTarget(value);if(!target)throw new Error('请先配置云主机');return bridge('ping',{target:tunnelConfig(target)})}
export function prepareRemote(id:string,engine:Engine,target:RemoteTarget):Promise<RemoteLaunch>{
  return bridge('prepare',{engine,target:tunnelConfig(target),session:path.join(APP_HOME,'tunnel',id)})
}
const MAX_CONSECUTIVE_REMOTE_TIMEOUTS = 3
const FATAL_TUNNEL_ERROR_CODES = new Set([
  'TUNNEL_CIRCUIT_OPEN',
  'EPIPE',
  'ECONNRESET',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END',
])

export function isFatalTunnelError(error: unknown, client?: { isAlive(): boolean }): boolean {
  if (client && !client.isAlive()) return true
  const code = (error as { code?: unknown } | undefined)?.code
  if (typeof code === 'string' && FATAL_TUNNEL_ERROR_CODES.has(code)) return true
  const msg = String((error as Error | undefined)?.message ?? error ?? '').trim()
  return msg === 'SSH 连接已断开' || msg === 'SSH 文件连接已关闭'
}

const activeRemoteChildren = new Set<ChildProcessWithoutNullStreams>()
let remoteChildExitHookRegistered = false
function trackRemoteChild(child: ChildProcessWithoutNullStreams) {
  activeRemoteChildren.add(child)
  if (!remoteChildExitHookRegistered) {
    remoteChildExitHookRegistered = true
    process.on('exit', () => {
      for (const c of activeRemoteChildren) {
        try {
          terminateTree(c, true)
        } catch {
          /* ignore */
        }
      }
    })
  }
}
function untrackRemoteChild(child: ChildProcessWithoutNullStreams) {
  activeRemoteChildren.delete(child)
}

/** One SSH-backed RPC connection per employee's file browser, separate from agent cwd changes. */
class RemoteFiles {
  child:ChildProcessWithoutNullStreams
  rl?:ReturnType<typeof createInterface>
  killTimer?:ReturnType<typeof setTimeout>
  sequence=0;pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();error='';ready:Promise<any>
  consecutiveTimeouts=0;closed=false;onBroken?:()=>void
  constructor(launch:RemoteLaunch){
    this.child=spawn(launch.server.command,launch.server.args,{env:childEnv(),stdio:['pipe','pipe','pipe'],detached:true})
    trackRemoteChild(this.child)
    const cleanupProcessTracking=()=>{
      untrackRemoteChild(this.child)
      if(this.killTimer){clearTimeout(this.killTimer);this.killTimer=undefined}
    }
    this.child.once('exit',cleanupProcessTracking)
    this.child.stderr.on('data',v=>this.error=(this.error+v).slice(-4000))
    this.child.stdin.on('error',e=>{this.closed=true;this.fail(e);this.onBroken?.()})
    this.child.on('error',e=>{cleanupProcessTracking();this.closed=true;this.fail(e);this.onBroken?.()})
    this.child.on('close',()=>{cleanupProcessTracking();this.closed=true;this.fail(remoteError(this.error.trim()||'SSH 连接已断开'));this.onBroken?.()})
    this.rl=createInterface({input:this.child.stdout})
    this.rl.on('line',line=>{
      let reply:any
      try{reply=JSON.parse(line)}catch{return}
      if(!reply||typeof reply!=='object'||(reply.jsonrpc!=='2.0'&&reply.id===undefined))return
      this.consecutiveTimeouts=0
      const pending=this.pending.get(reply.id)
      if(!pending)return
      clearTimeout(pending.timer);this.pending.delete(reply.id)
      if(reply.error)pending.reject(new Error(reply.error.message))
      else pending.resolve(reply.result)
    })
    this.ready=this.request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'aexus-bot-files',version:'1'}})
    void this.ready.catch(()=>this.close())
  }
  isAlive():boolean{
    return (
      !this.closed&&
      !this.child.killed&&
      this.child.exitCode===null&&
      this.child.signalCode===null&&
      Boolean(this.child.stdin)&&
      !this.child.stdin.destroyed&&
      this.child.stdin.writable
    )
  }
  fail(error:Error){for(const item of this.pending.values()){clearTimeout(item.timer);item.reject(error)}this.pending.clear()}
  request(method:string,params:Record<string,unknown>,timeout=25000):Promise<any>{
    if(!this.isAlive()){
      return Promise.reject(remoteError(this.error.trim()||'SSH 连接已断开'))
    }
    return new Promise((resolve,reject)=>{
      const id=++this.sequence
      const timer=setTimeout(()=>{
        if(!this.pending.delete(id))return
        this.consecutiveTimeouts+=1
        const circuitBroken=this.consecutiveTimeouts>=MAX_CONSECUTIVE_REMOTE_TIMEOUTS||!this.isAlive()
        const err=Object.assign(new Error('远程文件操作超时'),{
          code:circuitBroken?'TUNNEL_CIRCUIT_OPEN':'TUNNEL_REQUEST_TIMEOUT',
        })
        reject(err)
        if(circuitBroken)this.close()
      },timeout)
      timer.unref?.()
      this.pending.set(id,{resolve,reject,timer})
      this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n',writeErr=>{
        if(writeErr&&this.pending.delete(id)){
          clearTimeout(timer)
          reject(writeErr)
          if(!this.isAlive())this.close()
        }
      })
    })
  }
  async call(operation:string,args:Record<string,unknown>,timeout=25000){await this.ready;return this.request('tools/call',{name:'workspace',arguments:{operation,args}},timeout)}
  terminateProcess(force=false){
    if(this.killTimer){clearTimeout(this.killTimer);this.killTimer=undefined}
    try{this.rl?.close()}catch{}
    try{this.child.stdin?.end();this.child.stdin?.destroy()}catch{}
    if(this.child.exitCode!==null||this.child.signalCode!==null){
      untrackRemoteChild(this.child)
      return
    }
    terminateTree(this.child,force)
    if(!force){
      const t=setTimeout(()=>{
        this.killTimer=undefined
        if(this.child.exitCode===null&&this.child.signalCode===null){
          terminateTree(this.child,true)
        }
      },80)
      t.unref?.()
      this.killTimer=t
    }else{
      try{this.child.stdout?.destroy();this.child.stderr?.destroy()}catch{}
    }
    this.child.unref?.()
  }
  close(force=false){
    if(this.closed){
      if(force)this.terminateProcess(true)
      return
    }
    this.closed=true
    this.fail(new Error('SSH 文件连接已关闭'))
    this.terminateProcess(force)
    this.onBroken?.()
  }
}
function cleanupTunnelSessionDir(sessionId: string) {
  try {
    fs.rmSync(path.join(APP_HOME, 'tunnel', sessionId), { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}
const REMOTE_FILES_IDLE_MS = 5 * 60_000
const MAX_CONNECTIONS_PER_ID = 12

type ConnectionEntry = {
  key: string
  sessionId: string
  evicted: boolean
  client: Promise<RemoteFiles>
  instance?: RemoteFiles
  inFlight: number
  lastUsedAt: number
  idleTimer?: ReturnType<typeof setTimeout>
}
const connections = new Map<string, Map<string, ConnectionEntry>>()

function isEntryIdle(entry: ConnectionEntry): boolean {
  return entry.inFlight === 0 && Boolean(entry.instance) && entry.instance!.pending.size === 0
}

function clearEntryIdleTimer(entry: ConnectionEntry) {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }
}

function armEntryIdleTimer(id: string, entry: ConnectionEntry) {
  clearEntryIdleTimer(entry)
  if (entry.evicted || !isEntryIdle(entry)) return
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = undefined
    if (!entry.evicted && isEntryIdle(entry)) {
      evictConnection(id, entry.key, entry)
    }
  }, REMOTE_FILES_IDLE_MS)
  entry.idleTimer.unref?.()
}

function evictEntry(id: string, bucket: Map<string, ConnectionEntry>, key: string, item: ConnectionEntry) {
  item.evicted = true
  clearEntryIdleTimer(item)
  bucket.delete(key)
  if (bucket.size === 0) connections.delete(id)
  if (item.instance) {
    item.instance.close()
    cleanupTunnelSessionDir(item.sessionId)
  } else {
    void item.client
      .then((client) => client.close())
      .catch(() => {})
      .finally(() => cleanupTunnelSessionDir(item.sessionId))
  }
}

function evictConnection(id: string, key?: string, expected?: ConnectionEntry) {
  const bucket = connections.get(id)
  if (!bucket) return
  if (key === undefined) {
    for (const [entryKey, item] of [...bucket.entries()]) {
      if (expected && item !== expected) continue
      evictEntry(id, bucket, entryKey, item)
    }
    return
  }
  const item = bucket.get(key)
  if (!item || (expected && item !== expected)) return
  evictEntry(id, bucket, key, item)
}

function evictOldestIdleIfOverCapacity(id: string, maxSize: number) {
  const bucket = connections.get(id)
  if (!bucket || bucket.size <= maxSize) return
  while (bucket.size > maxSize) {
    let oldestKey: string | undefined
    let oldestEntry: ConnectionEntry | undefined
    for (const [entryKey, candidate] of bucket.entries()) {
      if (!isEntryIdle(candidate)) continue
      if (!oldestEntry || candidate.lastUsedAt < oldestEntry.lastUsedAt) {
        oldestKey = entryKey
        oldestEntry = candidate
      }
    }
    if (!oldestEntry || oldestKey === undefined) break
    evictEntry(id, bucket, oldestKey, oldestEntry)
  }
}

export function remoteFilesPoolStats() {
  let entries = 0
  let active = 0
  for (const bucket of connections.values()) {
    entries += bucket.size
    for (const entry of bucket.values()) {
      if (!isEntryIdle(entry)) active += 1
    }
  }
  return {
    ids: connections.size,
    entries,
    active,
    idle: entries - active,
  }
}

export async function remoteFiles(id: string, target: RemoteTarget, operation: string, args: Record<string, unknown>, timeout = 25000) {
  const key = JSON.stringify(target)
  let bucket = connections.get(id)
  let item = bucket?.get(key)
  if (!item || item.evicted || (item.instance && !item.instance.isAlive())) {
    if (item) evictConnection(id, key, item)
    bucket = connections.get(id)
    if (!bucket) {
      bucket = new Map<string, ConnectionEntry>()
      connections.set(id, bucket)
    }
    if (bucket.size >= MAX_CONNECTIONS_PER_ID) {
      evictOldestIdleIfOverCapacity(id, MAX_CONNECTIONS_PER_ID - 1)
    }
    const sessionId = `${id}-files-${randomUUID()}`
    const entry: ConnectionEntry = {
      key,
      sessionId,
      evicted: false,
      inFlight: 0,
      lastUsedAt: Date.now(),
      client: Promise.resolve().then(async () => {
        let launch: RemoteLaunch
        try {
          launch = await prepareRemote(sessionId, 'codex', target)
        } catch (err) {
          cleanupTunnelSessionDir(sessionId)
          throw err
        }
        if (entry.evicted || connections.get(id)?.get(key) !== entry) {
          entry.evicted = true
          cleanupTunnelSessionDir(sessionId)
          throw new Error('SSH 文件连接已关闭')
        }
        const rf = new RemoteFiles(launch)
        entry.instance = rf
        rf.onBroken = () => evictConnection(id, key, entry)
        try {
          await rf.ready
        } catch (err) {
          rf.close()
          cleanupTunnelSessionDir(sessionId)
          throw err
        }
        if (entry.evicted || connections.get(id)?.get(key) !== entry) {
          entry.evicted = true
          rf.close()
          cleanupTunnelSessionDir(sessionId)
          throw new Error('SSH 文件连接已关闭')
        }
        return rf
      }),
    }
    item = entry
    bucket.set(key, entry)
  }
  const activeEntry = item
  activeEntry.inFlight += 1
  activeEntry.lastUsedAt = Date.now()
  clearEntryIdleTimer(activeEntry)
  try {
    let client: RemoteFiles
    try {
      client = await activeEntry.client
    } catch (error) {
      evictConnection(id, key, activeEntry)
      throw error
    }
    let reply: any
    try {
      reply = await client.call(operation, args, timeout)
    } catch (error) {
      if (client.consecutiveTimeouts >= MAX_CONSECUTIVE_REMOTE_TIMEOUTS || isFatalTunnelError(error, client)) {
        evictConnection(id, key, activeEntry)
      }
      throw error
    }
    const value = JSON.parse(reply.content[0].text)
    if (reply.isError) throw remoteError(value.error || '远程文件操作失败')
    return value
  } finally {
    activeEntry.inFlight = Math.max(0, activeEntry.inFlight - 1)
    activeEntry.lastUsedAt = Date.now()
    if (!activeEntry.evicted && isEntryIdle(activeEntry)) {
      armEntryIdleTimer(id, activeEntry)
      evictOldestIdleIfOverCapacity(id, MAX_CONNECTIONS_PER_ID)
    }
  }
}
const activeTunnelTools=new Set<()=>void>()
export function closeRemote(id:string){evictConnection(id)}
export function closeRemoteFiles(){
  for(const id of [...connections.keys()])closeRemote(id)
  closeRemoteExecPool()
  for(const closeToolSet of [...activeTunnelTools]){try{closeToolSet()}catch{}}
  activeTunnelTools.clear()
}
export const stopTunnel=closeRemoteFiles

export const hostConnectionId=(hostId:string)=>'host-'+createHash('sha256').update(hostId).digest('hex').slice(0,20)
/** Employee creation uses the same directory contract locally and under centralized workspaces or a selected Cloud Host. */
export async function resolveEmployeeWorkspace(
  store:Store,
  opts:{
    title:string
    folderName?:string
    cwd?:string
    directoryMode?:string
    id?:string
    preview?:boolean
    workspaceMode?:'local'|'cloud'
    hostId?:string|null
    remoteDir?:string
    allowSharedWithId?:string
  },
):Promise<{cwd:string;remoteRoot?:string;remote?:RemoteTarget}>{
  const existing=opts.id?store.sessions.find(card=>card.id===opts.id):undefined
  const existingConfig=existing?employeeSettings(store,existing):undefined
  const explicitLocal=opts.workspaceMode==='local'||opts.hostId===null||opts.hostId===''
  const explicitHostId=typeof opts.hostId==='string'&&opts.hostId.trim()?opts.hostId.trim():undefined
  const hostId=explicitLocal?undefined:(explicitHostId??(existingConfig?.mode==='cloud'?existingConfig.hostId:undefined))
  if(opts.workspaceMode==='cloud'&&!hostId)throw new Error('请先选择已注册的云主机')
  if(!hostId){
    const sharedCard=opts.allowSharedWithId?store.sessions.find(card=>card.id===opts.allowSharedWithId):undefined
    const localOwnerId=opts.allowSharedWithId
      ?(sharedCard&&employeeSettings(store,sharedCard).mode==='build'?sharedCard.id:undefined)
      :(explicitLocal?(existingConfig?.mode==='build'?opts.id:undefined):opts.id)
    return {cwd:chooseEmployeeWorkspace(store,opts.title,opts.folderName,opts.cwd,opts.directoryMode,localOwnerId,opts.preview)}
  }
  if(opts.directoryMode!==undefined&&!['default','bind','create','existing'].includes(opts.directoryMode))throw new Error('请选择默认生成或绑定已有文件夹')
  const sameHostExisting=existing&&existingConfig?.mode==='cloud'&&existingConfig.hostId===hostId?existing:undefined
  const explicitRemoteDir=opts.remoteDir?.trim()||undefined
  const explicitCwd=opts.cwd?.trim()||undefined
  const generated=opts.directoryMode==='default'||(!opts.directoryMode&&!explicitCwd)
  const initialRemoteBase=explicitRemoteDir??sameHostExisting?.remoteRoot??(!generated&&explicitCwd?explicitCwd:undefined)
  let targetHost=cloudHostTarget(hostId,initialRemoteBase)
  let config={mode:'cloud' as const,hostId,directory:targetHost.directory,remote:targetHost}
  const explicitFolderName=opts.folderName?.trim()
  const ownId=opts.allowSharedWithId??opts.id
  let name:string
  if(explicitFolderName){
    name=storageFolderName(explicitFolderName)
  }else if(generated){
    const baseSlug=employeeFolderSlug(opts.title)
    const connId=hostConnectionId(hostId)
    const pathsCheck=targetHost.os==='windows'?path.win32:path.posix
    const usedOnHost=new Set(
      store.sessions
        .filter(c=>!c.deleting&&c.id!==ownId&&c.hostId===hostId)
        .map(c=>pathsCheck.resolve(c.cwd)),
    )
    name=await allocateUniqueSlug(
      baseSlug,
      async candidate=>{
        if(RESERVED_WORKSPACE_CONTAINER_SET.has(candidate))return true
        const candTarget=cloudDirectory(config,candidate)
        if(ownId&&store.sessions.some(c=>c.id===ownId&&c.hostId===hostId&&c.cwd===candTarget))return false
        if(usedOnHost.has(pathsCheck.resolve(candTarget)))return true
        if(opts.preview)return false
        try{
          const info=await remoteFiles(connId,targetHost,'copy-info',{path:cloudRelative(config,candTarget)})
          return Boolean(info?.exists)
        }catch{
          return false
        }
      },
      ownId??opts.title,
    )
  }else{
    name=employeeFolderSlug(opts.title)
  }
  if(!generated&&!explicitCwd&&!explicitRemoteDir)throw new Error('请选择云端工作文件夹')
  if(generated&&(!name||name==='.'||name==='..'||/[\\/\0]/.test(name)))throw new Error('默认文件夹名称不能含路径分隔符')
  const requested=generated?name:(explicitCwd||explicitRemoteDir||'')
  let target=cloudDirectory(config,requested)
  let rel=cloudRelative(config,target)
  const paths=targetHost.os==='windows'?path.win32:path.posix
  if(!generated&&paths.isAbsolute(requested)&&(rel==='..'||rel.startsWith('../'))){
    targetHost=cloudHostTarget(hostId,target)
    config={mode:'cloud' as const,hostId,directory:targetHost.directory,remote:targetHost}
    target=cloudDirectory(config,'.')
    rel='.'
  }
  const own=Boolean(ownId&&store.sessions.some(c=>c.id===ownId&&c.hostId===hostId&&c.cwd===target))
  if(generated&&explicitCwd&&cloudDirectory(config,explicitCwd)!==target)throw new Error('默认工作目录由远端父目录和文件夹名生成')
  const result=await remoteFiles(hostConnectionId(hostId),targetHost,'directory',{path:rel,create:generated||opts.directoryMode==='create',exclusive:!own,preview:opts.preview})
  return {cwd:result.path,remoteRoot:targetHost.directory,remote:{...targetHost,directory:result.path}}
}

const EXEC_POOL_IDLE_MS = 5 * 60_000
const EXEC_POOL_MAX_PER_HOST = 2

type PooledExecEntry = {
  id: string
  key: string
  generation: number
  client: RemoteFiles
  busy: boolean
  idleTimer?: ReturnType<typeof setTimeout>
}

const execPool = new Map<string, PooledExecEntry[]>()
const execInflight = new Map<string, number>()
const execWaiters = new Map<string, Array<() => void>>()
let poolGeneration = 0
let execPoolPreparedTotal = 0
let execPoolReusedTotal = 0

function notifyExecWaiter(key: string) {
  const queue = execWaiters.get(key)
  if (!queue || queue.length === 0) return
  const next = queue.shift()!
  if (queue.length === 0) execWaiters.delete(key)
  next()
}

function destroyExecEntry(entry: PooledExecEntry) {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }
  const bucket = execPool.get(entry.key)
  if (bucket) {
    const idx = bucket.indexOf(entry)
    if (idx >= 0) bucket.splice(idx, 1)
    if (bucket.length === 0) execPool.delete(entry.key)
  }
  try {
    entry.client.close()
  } catch {
    /* ignore */
  }
  cleanupTunnelSessionDir(entry.id)
  notifyExecWaiter(entry.key)
}

function scheduleExecIdleEviction(entry: PooledExecEntry) {
  if (entry.idleTimer) clearTimeout(entry.idleTimer)
  entry.idleTimer = setTimeout(() => {
    if (!entry.busy) destroyExecEntry(entry)
  }, EXEC_POOL_IDLE_MS)
  entry.idleTimer.unref?.()
}

export function closeRemoteExecPool() {
  poolGeneration += 1
  for (const bucket of [...execPool.values()]) {
    for (const entry of [...bucket]) {
      destroyExecEntry(entry)
    }
  }
  execPool.clear()
  for (const [key, queue] of [...execWaiters.entries()]) {
    execWaiters.delete(key)
    for (const wake of queue) wake()
  }
}

export function remoteExecPoolStats() {
  let pooled = 0
  let busy = 0
  for (const bucket of execPool.values()) {
    pooled += bucket.length
    busy += bucket.filter((e) => e.busy).length
  }
  let inflight = 0
  for (const count of execInflight.values()) inflight += count
  let queued = 0
  for (const queue of execWaiters.values()) queued += queue.length
  return {
    hosts: execPool.size,
    pooled,
    busy,
    idle: pooled - busy,
    inflight,
    queued,
    generation: poolGeneration,
    preparedTotal: execPoolPreparedTotal,
    reusedTotal: execPoolReusedTotal,
  }
}

async function acquireExecEntry(
  target: RemoteTarget,
  expectedGen = poolGeneration,
): Promise<{ entry: PooledExecEntry; reused: boolean }> {
  const key = JSON.stringify(target)
  const startGen = expectedGen
  while (true) {
    if (poolGeneration !== startGen) {
      throw new Error('SSH 文件连接已关闭')
    }
    const bucket = execPool.get(key)
    if (bucket) {
      for (const stale of bucket.filter((e) => !e.busy && !e.client.isAlive())) {
        destroyExecEntry(stale)
      }
    }
    const liveBucket = execPool.get(key) ?? []
    const idle = liveBucket.find((e) => !e.busy && e.generation === startGen && e.client.isAlive())
    if (idle) {
      if (idle.idleTimer) {
        clearTimeout(idle.idleTimer)
        idle.idleTimer = undefined
      }
      idle.busy = true
      execPoolReusedTotal += 1
      return { entry: idle, reused: true }
    }
    const inflightCount = execInflight.get(key) ?? 0
    if (liveBucket.length + inflightCount < EXEC_POOL_MAX_PER_HOST) {
      execInflight.set(key, inflightCount + 1)
      break
    }
    await new Promise<void>((resolve) => {
      const queue = execWaiters.get(key) ?? []
      queue.push(resolve)
      execWaiters.set(key, queue)
    })
  }

  const id = 'host-cmd-' + randomUUID()
  execPoolPreparedTotal += 1
  let registered = false
  try {
    const launch = await prepareRemote(id, 'codex', target)
    if (poolGeneration !== startGen) {
      cleanupTunnelSessionDir(id)
      throw new Error('SSH 文件连接已关闭')
    }
    const client = new RemoteFiles(launch)
    try {
      await client.ready
    } catch (error) {
      client.close()
      cleanupTunnelSessionDir(id)
      throw error
    }
    if (poolGeneration !== startGen) {
      client.close()
      cleanupTunnelSessionDir(id)
      throw new Error('SSH 文件连接已关闭')
    }
    const entry: PooledExecEntry = { id, key, generation: startGen, client, busy: true }
    client.child.once('close', () => {
      const list = execPool.get(key)
      if (!list) return
      const idx = list.indexOf(entry)
      if (idx >= 0) {
        if (entry.idleTimer) clearTimeout(entry.idleTimer)
        list.splice(idx, 1)
        if (list.length === 0) execPool.delete(key)
        cleanupTunnelSessionDir(entry.id)
        notifyExecWaiter(key)
      }
    })
    const currentBucket = execPool.get(key) ?? []
    currentBucket.push(entry)
    execPool.set(key, currentBucket)
    registered = true
    return { entry, reused: false }
  } finally {
    const rem = (execInflight.get(key) ?? 1) - 1
    if (rem <= 0) execInflight.delete(key)
    else execInflight.set(key, rem)
    if (!registered) notifyExecWaiter(key)
  }
}

function releaseExecEntry(entry: PooledExecEntry, healthy: boolean) {
  entry.busy = false
  const bucket = execPool.get(entry.key)
  if (
    !healthy ||
    entry.generation !== poolGeneration ||
    !bucket ||
    !bucket.includes(entry) ||
    !entry.client.isAlive() ||
    bucket.length > EXEC_POOL_MAX_PER_HOST
  ) {
    destroyExecEntry(entry)
    return
  }
  scheduleExecIdleEviction(entry)
  notifyExecWaiter(entry.key)
}

/** Pooled persistent SSH MCP connection per host; reuses authenticated Tunnel sessions instead of cold-starting Python + SSH handshake on every command. */
export async function executeRemote(target:RemoteTarget,command:string,timeout=120){
  if(!command.trim()||!Number.isFinite(timeout)||timeout<.1||timeout>600)throw new Error('command 非空，timeout 必须为 0.1–600 秒')
  const startGen = poolGeneration
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { entry, reused } = await acquireExecEntry(target, startGen)
    let healthy = false
    try {
      const reply = await entry.client.request('tools/call', { name: 'execute', arguments: { command, timeout } }, (timeout + 10) * 1000)
      healthy = true
      const result = JSON.parse(reply.content[0].text)
      if (reply.isError && typeof result.exit_code !== 'number') throw remoteError(result.error || '远程命令失败')
      return result
    } catch (error) {
      const droppedIdle =
        reused &&
        attempt === 0 &&
        entry.generation === poolGeneration &&
        poolGeneration === startGen &&
        isFatalTunnelError(error, entry.client)
      releaseExecEntry(entry, false)
      // Transparently recover once if an idle pooled SSH connection dropped before completing.
      if (droppedIdle) {
        continue
      }
      throw error
    } finally {
      if (healthy) releaseExecEntry(entry, true)
    }
  }
  throw new Error('远程命令失败')
}

/** Engine-owned MCP connection, separate from the file browser and host commands. */
export async function openTunnelTools(launch:RemoteLaunch){
  const allowed=['execute','read_file','write_file','edit_file','list_files']
  let client:RemoteFiles|undefined,closed=false,queue:Promise<unknown>=Promise.resolve()
  const liveClients=new Set<RemoteFiles>()
  const abortedClients=new WeakSet<RemoteFiles>()
  const spawnClient=():RemoteFiles=>{
    const created=new RemoteFiles(launch)
    liveClients.add(created)
    const unregister=()=>liveClients.delete(created)
    created.child.once('exit',unregister)
    created.child.once('close',unregister)
    if(created.child.exitCode!==null||created.child.signalCode!==null)liveClients.delete(created)
    return created
  }
  const connection=async()=>{
    if(closed)throw Error('Tunnel connection closed')
    const current=client??(client=spawnClient())
    try{
      await current.ready
    }catch(err){
      if(client===current)client=undefined
      current.close(true)
      throw err
    }
    if(closed){
      if(client===current)client=undefined
      current.close(true)
      throw Error('Tunnel connection closed')
    }
    return current
  }
  const close=()=>{
    closed=true
    activeTunnelTools.delete(close)
    client=undefined
    for(const tracked of [...liveClients]){
      tracked.close(abortedClients.has(tracked))
    }
  }
  activeTunnelTools.add(close)
  try{
    const catalog=await (await connection()).request('tools/list',{})
    const tools=(catalog.tools as {name:string;description:string;inputSchema:Record<string,unknown>}[]).filter(tool=>allowed.includes(tool.name))
    if(allowed.some(name=>!tools.some(tool=>tool.name===name)))throw Error('Tunnel workspace tools are missing')
    const perform=async(name:string,args:Record<string,unknown>,signal?:AbortSignal)=>{
      if(!allowed.includes(name))throw Error('Only Tunnel workspace tools are permitted')
      if(closed)throw Error('Tunnel connection closed')
      if(signal?.aborted)throw Error('Interrupted')
      const current=await connection()
      if(closed){current.close(true);throw Error('Tunnel connection closed')}
      if(signal?.aborted)throw Error('Interrupted')
      let cancelled=false
      const cancel=()=>{
        if(cancelled)return;cancelled=true
        abortedClients.add(current)
        if(client===current)client=undefined
        if(closed||!current.isAlive()){
          current.close(true)
          return
        }
        // Deliver cancellation before closing SSH. The ordered ping acknowledges
        // that the remote command settled; a later call starts a fresh connection.
        try{current.child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{}})+'\n');void current.request('ping',{},2500).catch(()=>{}).finally(()=>current.close(closed))}catch{current.close(true)}
      }
      signal?.addEventListener('abort',cancel,{once:true})
      try{return await current.request('tools/call',{name,arguments:args},name==='execute'?(Math.min(600,Math.max(.1,Number(args.timeout)||120))+10)*1000:30000)}
      catch(error){cancel();throw error}
      finally{signal?.removeEventListener('abort',cancel)}
    }
    // The remote workspace has a shared cwd. Queue here so aborted operations
    // never reach the remote server after an earlier command is cancelled.
    return {tools,close,call(name:string,args:Record<string,unknown>,signal?:AbortSignal){if(closed)return Promise.reject(Error('Tunnel connection closed'));const result=queue.then(()=>perform(name,args,signal));queue=result.catch(()=>{});return result}}
  }catch(error){close();throw error}
}
