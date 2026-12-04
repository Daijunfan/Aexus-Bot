import { applicationRoot } from './resources'
import {storageFolderName} from '../shared/storage-folder'
import {
  allocateUniqueSlugSync,
  directoryName,
  employeeFolderSlug,
  normalizeFolderSlug,
  RESERVED_WORKSPACE_CONTAINERS,
} from '../shared/directory-names'
import type { MigrationEntityKind } from '../shared/storage-migration'
import {remoteTarget} from '../shared/remote'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { posix,win32,dirname, isAbsolute, parse, relative, resolve, sep,join } from 'node:path'
import {homedir} from 'node:os'
import {employeeDirectoryName} from '../shared/office'
import { APP_HOME } from '../shared/protocol'
import {requirePlugin} from './plugins/registry'
import { cloudHostTarget } from './cloud-hosts'
import { catalogReadOnly as chatGroupsReadOnly } from './chat-group-store'
import type { Store, StoredSession, TeamSettings } from '../shared/types'
import { employeeSettings } from '../shared/types'
export { employeeDirectoryName as workspaceName } from '../shared/office'

export function entityBucketSubdir(entityKind: MigrationEntityKind): string | undefined {
  if (entityKind === 'group') return 'groups'
  if (entityKind === 'bot-channel') return 'bot-channels'
  if (entityKind === 'channel') return 'channels'
  return undefined
}

export function defaultLocalEntityRoot(
  store: Pick<Store, 'preferences'> | undefined,
  entityKind: MigrationEntityKind,
): string {
  const base = centralizedWorkspacesRoot(store)
  const sub = entityBucketSubdir(entityKind)
  return sub ? resolve(base, sub) : base
}

export function centralizedWorkspacesRoot(store?: Pick<Store, 'preferences'>): string {
  const configured = store?.preferences?.employeeWorkspacesRoot?.trim()
  return resolve(configured || process.env.AEXUS_BOT_EMPLOYEE_WORKSPACES || process.env.AEXUS_BOT_PROJECTS || join(homedir(), 'Aexus-bot-workspaces'))
}

/** Portable data storage, or a legacy development source marker; never packaged App resources. */
export function pluginWorkspaceBase(id:string):string {
  const plugin=requirePlugin(id),marker=join(plugin.directory,'source-location.json')
  const source=existsSync(marker)?JSON.parse(readFileSync(marker,'utf8')).source:undefined
  // Valid legacy development markers remain compatible; release packages have none.
  if(!process.env.AEXUS_BOT_WORKSPACES&&typeof source==='string'&&existsSync(source))return join(realpathSync(source),'workspaces')
  return resolve(process.env.AEXUS_BOT_WORKSPACES||join(APP_HOME,'workspaces'),plugin.workspaceDirectory||`${plugin.id}-workspace`)
}

/** Collection views are an explicit plugin capability, not an ID-specific host branch. */
export function defaultPluginWorkspace(id:string):string {
  const base=pluginWorkspaceBase(id)
  return requirePlugin(id).defaultWorkspace==='collection'?base:join(base,'default')
}

/** Previous direct-plugin workspace, retained so the first open can import its files. */
export function legacyPluginWorkspace(id:string):string {
  const plugin=requirePlugin(id)
  return join(process.env.AEXUS_BOT_WORKSPACES||join(homedir(),'develop','Aexus-bot-workspace'),plugin.workspaceDirectory||`${plugin.id}-workspace`)
}

import { isInside } from './fs/path-guard'
export function inside(root: string, candidate: string): boolean {
  return isInside(root, candidate)
}

export function employeeRoot(store:Store,card:Partial<StoredSession>){
  const config=employeeSettings(store,card)
  if(config.mode==='cloud')return card.remoteRoot??config.remote?.directory??(card.cwd?posix.dirname(card.cwd):undefined)
  if(config.mode==='work')return card.pluginId?defaultPluginWorkspace(card.pluginId):card.cwd?dirname(card.cwd):undefined
  return centralizedWorkspacesRoot(store)
}

const WORKSPACE_PATH_CACHE_TTL_MS = 1500
const WORKSPACE_STATUSES_TTL_MS = 1000
const dirProbeCache = new Map<string, { at: number; realpath: string }>()
let workspacePathEpoch = 0
const workspaceStatusesCache = new WeakMap<object, { at: number; epoch: number; root: string; result: StoredSession[] }>()

export function invalidateWorkspacePathCache(target?: string): void {
  workspacePathEpoch++
  if (!target) {
    dirProbeCache.clear()
    return
  }
  const resolvedTarget = resolve(target)
  const targets = new Set<string>([resolvedTarget])
  try {
    let ancestor = resolvedTarget
    while (!existsSync(ancestor)) {
      const next = dirname(ancestor)
      if (next === ancestor) break
      ancestor = next
    }
    if (existsSync(ancestor)) {
      const realAncestor = realpathSync(ancestor)
      const canonicalTarget = ancestor === resolvedTarget ? realAncestor : resolve(realAncestor, relative(ancestor, resolvedTarget))
      targets.add(canonicalTarget)
    }
  } catch {
    /* Best-effort canonical resolution when target or ancestor was concurrently removed. */
  }
  const parents = new Set<string>()
  for (const t of targets) {
    parents.add(dirname(t))
  }
  const matchesTargetOrChild = (candidate: string): boolean => {
    if (parents.has(candidate)) return true
    for (const t of targets) {
      const prefix = t.endsWith(sep) ? t : t + sep
      if (candidate === t || candidate.startsWith(prefix)) return true
    }
    return false
  }
  for (const [key, entry] of [...dirProbeCache.entries()]) {
    if (matchesTargetOrChild(key) || matchesTargetOrChild(entry.realpath)) {
      dirProbeCache.delete(key)
    }
  }
}

function probeDirCached(rawPath: string): string | null {
  const key = resolve(rawPath)
  const now = Date.now()
  const cached = dirProbeCache.get(key)
  if (cached && now - cached.at < WORKSPACE_PATH_CACHE_TTL_MS) return cached.realpath
  dirProbeCache.delete(key)
  try {
    if (!existsSync(key)) return null
    const real = realpathSync(key)
    if (!statSync(real).isDirectory()) return null
    if (dirProbeCache.size >= 4096) dirProbeCache.clear()
    dirProbeCache.set(key, { at: now, realpath: real })
    return real
  } catch {
    return null
  }
}

export function localDirectory(path: string,create:boolean|'preview'=false,pluginWorkspace=false): string {
  if (!path || !isAbsolute(path)) throw new Error('请选择已存在的绝对路径文件夹')
  const resolvedPath = resolve(path)
  const directReal = probeDirCached(resolvedPath)
  let root: string
  if (directReal !== null) {
    root = directReal
  } else {
    let ancestor = resolvedPath
    while (!existsSync(ancestor)) ancestor = dirname(ancestor)
    if (!statSync(ancestor).isDirectory()) throw new Error('工作根目录必须是文件夹')
    root = resolve(realpathSync(ancestor), relative(ancestor, resolvedPath))
  }
  const appHome = probeDirCached(APP_HOME) ?? (existsSync(APP_HOME) ? realpathSync(APP_HOME) : resolve(APP_HOME))
  if ((root === appHome || inside(appHome, root))&&!pluginWorkspace) throw new Error('请选择应用数据目录以外的文件夹')
  if(create==='preview')return root
  if(create){mkdirSync(root,{recursive:true});invalidateWorkspacePathCache(root)}
  if(directReal === null && !existsSync(root))throw new Error('目标目录不存在，请选择已有文件夹或允许创建目录')
  return root
}

export function employeeWorkspace(
  store: Store,
  input: string,
  id?: string,
  create: boolean | 'preview' = false,
  directoryMode?: 'create'|'existing',
  canonicalCache?: Map<string, string>,
  ownerByCanonicalCwd?: Map<string, string | 'multiple'>,
  existingCard?: StoredSession,
): string {
  const existing = existingCard ?? (id ? store.sessions.find((card) => card.id === id) : undefined)
  const config=existing?employeeSettings(store,existing):{mode:'build' as const}
  if(config.mode==='cloud')return cloudDirectory(config,input)
  const work=config.mode==='work'
  const base=centralizedWorkspacesRoot(store),root=work?(existing?.pluginId?defaultPluginWorkspace(existing.pluginId):dirname(existing?.cwd??base)):base
  if (!input?.trim()) throw new Error('请选择员工的工作文件夹')
  const target = resolve(root, input)
  let targetReal = !directoryMode && !create ? probeDirCached(target) : null
  let prospective: string
  if (targetReal !== null) {
    prospective = targetReal
  } else {
    let ancestor = target
    while (!existsSync(ancestor)) ancestor = dirname(ancestor)
    const actualAncestor = probeDirCached(ancestor) ?? realpathSync(ancestor)
    if (probeDirCached(actualAncestor) === null && !statSync(actualAncestor).isDirectory()) throw new Error('员工工作空间必须是文件夹')
    prospective = ancestor === target ? actualAncestor : resolve(actualAncestor, relative(ancestor, target))
  }
  const canonical=(value:string)=>{
    let cached=canonicalCache?.get(value)
    if(cached!==undefined)return cached
    const dirHit=probeDirCached(value)
    cached=dirHit!==null?dirHit:(existsSync(value)?realpathSync(value):resolve(value))
    canonicalCache?.set(value,cached)
    return cached
  }
  const appHome=canonical(APP_HOME),userHome=canonical(homedir()),central=canonical(base),sourceRoot=canonical(applicationRoot())
  const reservedContainers = RESERVED_WORKSPACE_CONTAINERS.map((name) => canonical(resolve(base, name)))
  if(work&&existing?.pluginId&&prospective!==root&&!inside(pluginWorkspaceBase(existing.pluginId),prospective))throw new Error('工作目录超出插件工作区范围')
  if((prospective===appHome||inside(appHome,prospective))&&!(work&&existing?.pluginId&&inside(pluginWorkspaceBase(existing.pluginId),prospective))) throw new Error('员工工作空间不能使用应用数据目录')
  if(prospective===parse(prospective).root||prospective===userHome||prospective===central||prospective===sourceRoot||inside(sourceRoot,prospective)||reservedContainers.includes(prospective)) throw new Error('员工必须使用独立的专属工作子目录')
  if (ownerByCanonicalCwd) {
    const owner = ownerByCanonicalCwd.get(prospective)
    if (owner !== undefined && owner !== id) {
      throw new Error('一个工作文件夹只能对应一名员工，请更换文件夹名称或选择其他目录')
    }
  } else {
    for (const card of store.sessions) {
      if (card.id === id||card.deleting||employeeSettings(store,card).mode==='cloud') continue
      const other = canonical(card.cwd)
      if (other===prospective) throw new Error('一个工作文件夹只能对应一名员工，请更换文件夹名称或选择其他目录')
    }
  }
  if(directoryMode&&!['create','existing'].includes(directoryMode))throw new Error('目录方式必须为 create 或 existing')
  if(directoryMode==='create'&&existsSync(target))throw new Error('这个文件夹已存在，请更换文件夹名称或选择“绑定已有文件夹”')
  if(directoryMode==='existing'&&!existsSync(target))throw new Error('所选文件夹不存在，请绑定已有文件夹或选择默认生成')
  if(create==='preview')return prospective
  if (create) {
    mkdirSync(target, { recursive: true })
    invalidateWorkspacePathCache(target)
    targetReal = null
  }
  const cwd = targetReal ?? probeDirCached(target) ?? (() => {
    if(!existsSync(target))throw new Error('员工工作目录已不存在，请在员工资料中重新选择目录')
    const resolvedCwd = realpathSync(target)
    if(!statSync(resolvedCwd).isDirectory()) throw new Error('工作空间必须是真实文件夹')
    return resolvedCwd
  })()
  if((cwd===appHome||inside(appHome,cwd))&&!(work&&existing?.pluginId&&inside(pluginWorkspaceBase(existing.pluginId),cwd))) throw new Error('员工工作空间不能使用应用数据目录')
  return cwd
}

export function executionEmployee(store:Store,card:StoredSession):StoredSession {
  const config=employeeSettings(store,card)
  return {...card,remote:config.mode==='cloud'&&config.remote?{...config.remote,directory:card.cwd}:null}
}
export function cloudDirectory(settings:TeamSettings,input:string):string {
  const remote=remoteTarget(settings.remote)
  if(!remote)throw new Error('云主机员工缺少主机连接配置')
  const paths=remote.os==='windows'?win32:posix,root=paths.resolve(remote.directory),target=paths.resolve(root,input),part=paths.relative(root,target)
  if(/[\0\r\n]/.test(input)||(!paths.isAbsolute(input)&&(part==='..'||part.startsWith('..'+paths.sep))))throw new Error('云端员工目录路径无效')
  return target
}
export function cloudRelative(settings:TeamSettings,input:string){const paths=settings.remote?.os==='windows'?win32:posix;return paths.relative(settings.remote!.directory,cloudDirectory(settings,input)).split(paths.sep).join('/')||'.'}
export function workspaceStatus(
  store: Store,
  card: StoredSession,
  canonicalCache?: Map<string, string>,
  ownerByCanonicalCwd?: Map<string, string | 'multiple'>,
): StoredSession {
  const resolved=executionEmployee(store,card)
  try { employeeWorkspace(store,card.cwd,card.id,false,undefined,canonicalCache,ownerByCanonicalCwd,card); return {...resolved,workspaceError:undefined} }
  catch(error){return {...resolved,workspaceError:error instanceof Error?error.message:String(error)}}
}
export function workspaceStatuses(store: Store): StoredSession[] {
  const root = centralizedWorkspacesRoot(store)
  const now = Date.now()
  if (Object.isFrozen(store)) {
    const cached = workspaceStatusesCache.get(store)
    if (cached && cached.epoch === workspacePathEpoch && cached.root === root && now - cached.at < WORKSPACE_STATUSES_TTL_MS) {
      return cached.result.slice()
    }
  }
  const canonicalCache = new Map<string, string>()
  const canonical = (value: string) => {
    let hit = canonicalCache.get(value)
    if (hit !== undefined) return hit
    const dirHit = probeDirCached(value)
    hit = dirHit !== null ? dirHit : (existsSync(value) ? realpathSync(value) : resolve(value))
    canonicalCache.set(value, hit)
    return hit
  }
  const ownerByCanonicalCwd = new Map<string, string | 'multiple'>()
  for (const card of store.sessions) {
    if (card.deleting || employeeSettings(store, card).mode === 'cloud') continue
    const other = canonical(card.cwd)
    const prev = ownerByCanonicalCwd.get(other)
    ownerByCanonicalCwd.set(other, prev === undefined || prev === card.id ? card.id : 'multiple')
  }
  const result = store.sessions.map((card) => workspaceStatus(store, card, canonicalCache, ownerByCanonicalCwd))
  if (Object.isFrozen(store)) {
    workspaceStatusesCache.set(store, { at: now, epoch: workspacePathEpoch, root, result })
  }
  return result
}

/** Creation defaults to <workspacesRoot>/<english-slug>; explicit folderName or bind remains supported. */
export function chooseEmployeeWorkspace(store:Store,title:string,folderName?:string,input?:string,mode?:string,id?:string,preview=false):string {
  if(mode!==undefined&&!['default','bind','create','existing'].includes(mode))throw new Error('请选择默认生成或绑定已有文件夹')
  if(mode==='default'||(!mode&&!input)) {
    const root=centralizedWorkspacesRoot(store)
    const explicitName=folderName?.trim()
    let rawName:string
    if(explicitName){
      rawName=storageFolderName(explicitName)
    }else{
      const baseSlug=employeeFolderSlug(String(title??''))
      const ownCard=id?store.sessions.find(c=>c.id===id):undefined
      const activePaths=new Set(
        store.sessions
          .filter(c=>c.id!==id&&!c.deleting&&employeeSettings(store,c).mode!=='cloud')
          .map(c=>existsSync(c.cwd)?realpathSync(c.cwd):resolve(c.cwd)),
      )
      rawName=allocateUniqueSlugSync(
        baseSlug,
        candidate=>{
          const candPath=resolve(root,candidate)
          if(ownCard&&ownCard.cwd===candPath)return false
          if(activePaths.has(candPath))return true
          return existsSync(candPath)
        },
        id??title,
      )
    }
    if(!rawName||rawName==='.'||rawName==='..'||/[\\/\0]/.test(rawName))throw new Error('默认文件夹名称不能含路径分隔符，请修改员工或文件夹名称')
    const target=resolve(root,rawName)
    if(input&&resolve(root,input)!==target)throw new Error('默认工作目录由集中工作区和文件夹名生成，不能同时指定其他路径')
    const own=id&&store.sessions.find(c=>c.id===id)?.cwd===target
    return employeeWorkspace(store,target,id,preview?'preview':true,own?'existing':'create')
  }
  const existing=mode==='bind'||mode==='existing'
  return employeeWorkspace(store,input||'',id,preview?'preview':!existing,existing?'existing':mode==='create'?'create':undefined)
}

/** Suggest a collision-safe normalized path for employees, groups, bot-channels, or news channels (local or cloud). */
export function suggestStoragePath(
  store: Store,
  args: {
    title?: string
    name?: string
    folderName?: string
    path?: string
    cwd?: string
    directory?: string
    remoteDir?: string
    directoryMode?: string
    mode?: string
    hostId?: string | null
    entityKind?: MigrationEntityKind
    entityId?: string
  },
): { path: string; folderName: string; parentDirectory: string; hostId?: string; kind: 'local' | 'remote' } {
  const entityKind: MigrationEntityKind = args.entityKind ?? 'employee'
  const label = String(args.title ?? args.name ?? entityKind).trim() || entityKind
  const explicitFolder = args.folderName?.trim()
  const dirMode = args.directoryMode ?? args.mode
  const hostId = typeof args.hostId === 'string' && args.hostId.trim() ? args.hostId.trim() : undefined
  const bucket = entityBucketSubdir(entityKind)
  const fallback =
    entityKind === 'employee' ? 'employee' : entityKind === 'group' ? 'group' : entityKind === 'bot-channel' ? 'channel' : 'channel'

  const baseSlug = explicitFolder
    ? storageFolderName(explicitFolder)
    : entityKind === 'employee'
      ? employeeFolderSlug(label)
      : normalizeFolderSlug(label, fallback, 64)

  if (hostId) {
    const remoteBaseInput = args.remoteDir?.trim() || args.directory?.trim() || (dirMode === 'bind' ? args.path?.trim() : undefined)
    const targetHost = cloudHostTarget(hostId, remoteBaseInput || undefined)
    const paths = targetHost.os === 'windows' ? win32 : posix
    if (dirMode === 'bind') {
      const boundPath = args.path?.trim() || args.remoteDir?.trim() || args.directory?.trim() || targetHost.directory
      return {
        path: boundPath,
        folderName: paths.basename(boundPath) || baseSlug,
        parentDirectory: paths.dirname(boundPath),
        hostId,
        kind: 'remote',
      }
    }
    const parentDir = remoteBaseInput
      ? paths.resolve(targetHost.directory)
      : bucket
        ? paths.join(paths.resolve(targetHost.directory), bucket)
        : paths.resolve(targetHost.directory)

    const usedRemote = new Set<string>()
    for (const card of store.sessions) {
      if (!card.deleting && card.id !== args.entityId && employeeSettings(store, card).hostId === hostId) {
        usedRemote.add(paths.resolve(card.cwd))
      }
    }
    try {
      for (const grp of chatGroupsReadOnly().groups) {
        if (grp.id !== args.entityId && grp.storage?.kind === 'remote' && grp.storage.hostId === hostId) {
          usedRemote.add(paths.resolve(grp.storage.directory))
        }
      }
    } catch {
      /* ignore catalog read errors in suggestion preview */
    }
    const chosenName = explicitFolder
      ? baseSlug
      : allocateUniqueSlugSync(
          baseSlug,
          (candidate) => usedRemote.has(paths.resolve(parentDir, candidate)),
          args.entityId ?? label,
        )
    const full = cloudDirectory({ mode: 'cloud', hostId, directory: parentDir, remote: { ...targetHost, directory: parentDir } }, chosenName)
    return { path: full, folderName: chosenName, parentDirectory: parentDir, hostId, kind: 'remote' }
  }

  if (entityKind === 'employee' && dirMode === 'bind') {
    const chosen = chooseEmployeeWorkspace(store, label, args.folderName, args.path ?? args.cwd, 'bind', args.entityId, true)
    return { path: chosen, folderName: chosen.split(sep).pop() || baseSlug, parentDirectory: dirname(chosen), kind: 'local' }
  }

  const explicitParent = args.directory?.trim() || (dirMode === 'bind' ? (args.path ?? args.cwd)?.trim() : undefined)
  if (dirMode === 'bind' && explicitParent) {
    const resolvedDir = resolve(explicitParent)
    return {
      path: resolvedDir,
      folderName: resolvedDir.split(sep).pop() || baseSlug,
      parentDirectory: dirname(resolvedDir),
      kind: 'local',
    }
  }

  const parentDir = explicitParent ? resolve(explicitParent) : defaultLocalEntityRoot(store, entityKind)
  const usedLocal = new Set<string>()
  let selfCurrentLocal: string | undefined
  for (const card of store.sessions) {
    if (card.deleting || employeeSettings(store, card).mode === 'cloud') continue
    const cardPath = existsSync(card.cwd) ? realpathSync(card.cwd) : resolve(card.cwd)
    if (card.id === args.entityId) {
      if (entityKind === 'employee') selfCurrentLocal = cardPath
    } else {
      usedLocal.add(cardPath)
    }
  }
  try {
    for (const grp of chatGroupsReadOnly().groups) {
      if (grp.storage?.kind !== 'local' || !grp.storage.directory) continue
      const grpPath = existsSync(grp.storage.directory) ? realpathSync(grp.storage.directory) : resolve(grp.storage.directory)
      if (grp.id === args.entityId) {
        if (entityKind === 'group' || entityKind === 'bot-channel') selfCurrentLocal = grpPath
      } else {
        usedLocal.add(grpPath)
      }
    }
  } catch {
    /* ignore */
  }
  const chosenName = explicitFolder
    ? baseSlug
    : allocateUniqueSlugSync(
        baseSlug,
        (candidate) => {
          const candPath = resolve(parentDir, candidate)
          const exists = existsSync(candPath)
          const canonical = exists ? realpathSync(candPath) : candPath
          if (selfCurrentLocal && canonical === selfCurrentLocal) return false
          return usedLocal.has(canonical) || exists
        },
        args.entityId ?? label,
      )
  const full = resolve(parentDir, chosenName)
  return { path: full, folderName: chosenName, parentDirectory: parentDir, kind: 'local' }
}
