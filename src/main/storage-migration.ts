import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { APP_HOME } from '../shared/core-paths'
import type { RemoteTarget } from '../shared/remote'
import {
  STORAGE_MIGRATION_EVENT,
  type MigrationEntityKind,
  type MigrationStage,
  type StorageLocationSummary,
  type StorageMigrationProgress,
} from '../shared/storage-migration'
import { atomicJson, readJson } from './atomic-file'
import { emitCoreEvent } from './core-events'
import { childEnv } from './exec'
import { workspaceFiles } from './files'
import { terminateTree } from './platform'
import { applicationRoot } from './resources'
import { closeRemote, python, remoteFiles, tunnelConfig, tunnelDirectory } from './tunnel'
import { invalidateWorkspacePathCache } from './workspaces'

export type MigrationEndpoint = {
  kind: 'local' | 'remote'
  directory: string
  parentDirectory: string
  folderName: string
  hostId?: string
  hostName?: string
  remote?: RemoteTarget
  parentRemote?: RemoteTarget
}

export type PersistedMigrationJob = StorageMigrationProgress & {
  owner: string
  clientRequestId?: string
  fingerprint?: string
  keepSource?: boolean
  leftoverSourcePath?: string
}

export type MigrationScanResult = {
  exists: boolean
  isDir: boolean
  files: number
  bytes: number
  symlinks: number
  dirs: number
}

export type MigrationTargetProbe = {
  exists: boolean
  isDir: boolean
  symlink: boolean
  empty: boolean
  freeBytes?: number
}

export type StagedMigrationTransfer = {
  transferMethod: 'local-copy' | 'ssh-tar-stream' | 'tunnel-chunks'
  stagePath: string
  files: number
  bytes: number
  digest: string
  promote: () => Promise<string>
  rollback: () => Promise<void>
}

const MIGRATIONS_DIR = path.join(APP_HOME, 'migrations')
const MAX_RETAINED_JOBS = 120
const CHUNK_SIZE = 256 * 1024
const PROGRESS_THROTTLE_MS = 200

type ActiveJobControl = {
  job: PersistedMigrationJob
  controller: AbortController
  promise?: Promise<PersistedMigrationJob>
  lastEmitAt: number
}

const activeJobs = new Map<string, ActiveJobControl>()
const activeEntityLocks = new Map<string, string>()

function jobFile(jobId: string): string {
  if (!/^mig_[a-zA-Z0-9_-]{8,80}$/.test(jobId)) throw Error('Invalid migration job ID')
  return path.join(MIGRATIONS_DIR, `${jobId}.json`)
}

export function toPublicProgress(job: PersistedMigrationJob): StorageMigrationProgress {
  const { owner: _owner, clientRequestId: _req, fingerprint: _fp, keepSource: _ks, leftoverSourcePath: _lo, ...pub } = job
  return pub
}

function persistJob(job: PersistedMigrationJob): void {
  fs.mkdirSync(MIGRATIONS_DIR, { recursive: true, mode: 0o700 })
  atomicJson(jobFile(job.jobId), job, true, 'background')
}

function pruneOldJobs(): void {
  try {
    if (!fs.existsSync(MIGRATIONS_DIR)) return
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.startsWith('mig_') && name.endsWith('.json'))
      .map((name) => {
        const full = path.join(MIGRATIONS_DIR, name)
        return { name, full, mtimeMs: fs.statSync(full).mtimeMs }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    if (files.length <= MAX_RETAINED_JOBS) return
    for (const item of files.slice(MAX_RETAINED_JOBS)) {
      const id = item.name.slice(0, -5)
      if (!activeJobs.has(id)) {
        fs.rmSync(item.full, { force: true })
      }
    }
  } catch {
    /* ignore prune errors */
  }
}

export function recoverInterruptedMigrations(): void {
  try {
    if (!fs.existsSync(MIGRATIONS_DIR)) return
    for (const name of fs.readdirSync(MIGRATIONS_DIR)) {
      if (!name.startsWith('mig_') || !name.endsWith('.json')) continue
      const full = path.join(MIGRATIONS_DIR, name)
      try {
        const job = JSON.parse(fs.readFileSync(full, 'utf8')) as PersistedMigrationJob
        if (job && job.status === 'running') {
          job.status = 'interrupted'
          job.stage = 'interrupted'
          job.error = 'Core stopped during migration; original storage remains untouched.'
          job.updatedAt = Date.now()
          job.completedAt = job.updatedAt
          atomicJson(full, job, true, 'background')
        }
      } catch {
        /* ignore malformed job record */
      }
    }
  } catch {
    /* ignore recovery errors */
  }
}

export function acquireEntityMigrationLock(entityKind: MigrationEntityKind, entityId: string, jobId: string): () => void {
  const key = `${entityKind}:${entityId}`
  if (activeEntityLocks.has(key)) {
    throw Error(`A storage migration is already running for ${key}`)
  }
  activeEntityLocks.set(key, jobId)
  return () => {
    if (activeEntityLocks.get(key) === jobId) activeEntityLocks.delete(key)
  }
}

export function isEntityMigrating(entityKind: MigrationEntityKind, entityId: string): boolean {
  return activeEntityLocks.has(`${entityKind}:${entityId}`)
}

export function assertGroupNotMigrating(id: string): void {
  if (isEntityMigrating('group', id) || isEntityMigrating('bot-channel', id)) {
    throw Error('Group storage migration is in progress; retry shortly')
  }
}

export function findMigrationByClientRequest(
  owner: string,
  entityKind: MigrationEntityKind,
  clientRequestId: string,
): PersistedMigrationJob | undefined {
  for (const ctrl of activeJobs.values()) {
    if (ctrl.job.owner === owner && ctrl.job.entityKind === entityKind && ctrl.job.clientRequestId === clientRequestId) {
      return ctrl.job
    }
  }
  try {
    if (!fs.existsSync(MIGRATIONS_DIR)) return undefined
    for (const name of fs.readdirSync(MIGRATIONS_DIR)) {
      if (!name.startsWith('mig_') || !name.endsWith('.json')) continue
      try {
        const job = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8')) as PersistedMigrationJob
        if (job.owner === owner && job.entityKind === entityKind && job.clientRequestId === clientRequestId) {
          return job
        }
      } catch {
        /* skip */
      }
    }
  } catch {
    /* ignore */
  }
  return undefined
}

export function createMigrationJob(params: {
  owner: string
  entityKind: MigrationEntityKind
  entityId: string
  entityName: string
  from: StorageLocationSummary
  to: StorageLocationSummary
  keepSource?: boolean
  clientRequestId?: string
  fingerprint?: string
}): { job: PersistedMigrationJob; controller: AbortController } {
  const now = Date.now()
  const jobId = `mig_${randomUUID().replace(/-/g, '')}`
  const job: PersistedMigrationJob = {
    jobId,
    owner: params.owner,
    entityKind: params.entityKind,
    entityId: params.entityId,
    entityName: params.entityName,
    stage: 'queued',
    status: 'running',
    from: params.from,
    to: params.to,
    filesDone: 0,
    filesTotal: 0,
    bytesDone: 0,
    bytesTotal: 0,
    startedAt: now,
    updatedAt: now,
    ...(params.keepSource !== undefined ? { keepSource: params.keepSource } : {}),
    ...(params.clientRequestId ? { clientRequestId: params.clientRequestId } : {}),
    ...(params.fingerprint ? { fingerprint: params.fingerprint } : {}),
  }
  const controller = new AbortController()
  activeJobs.set(jobId, { job, controller, lastEmitAt: 0 })
  persistJob(job)
  pruneOldJobs()
  emitCoreEvent({ channel: STORAGE_MIGRATION_EVENT, payload: toPublicProgress(job) })
  return { job, controller }
}

export function attachMigrationPromise(jobId: string, promise: Promise<PersistedMigrationJob>): void {
  const ctrl = activeJobs.get(jobId)
  if (ctrl) ctrl.promise = promise
}

export function awaitMigrationJob(jobId: string): Promise<PersistedMigrationJob> | undefined {
  return activeJobs.get(jobId)?.promise
}

export function finishMigrationControl(jobId: string): void {
  activeJobs.delete(jobId)
}

export function updateMigrationJob(
  jobId: string,
  patch: Partial<PersistedMigrationJob>,
  forceEmit = false,
): PersistedMigrationJob {
  const ctrl = activeJobs.get(jobId)
  const job = ctrl?.job ?? readJson<PersistedMigrationJob | undefined>(jobFile(jobId), () => undefined)
  if (!job) throw Error('Unknown migration job')
  const prevStage = job.stage
  const prevStatus = job.status
  Object.assign(job, patch, { updatedAt: Date.now() })
  if (job.status !== 'running' && !job.completedAt) {
    job.completedAt = job.updatedAt
  }
  const stageChanged = job.stage !== prevStage || job.status !== prevStatus
  const now = Date.now()
  if (stageChanged || forceEmit || !ctrl || now - ctrl.lastEmitAt >= PROGRESS_THROTTLE_MS) {
    persistJob(job)
    emitCoreEvent({ channel: STORAGE_MIGRATION_EVENT, payload: toPublicProgress(job) })
    if (ctrl) ctrl.lastEmitAt = now
  }
  return job
}

export function readMigrationJob(
  jobId: string,
  owner: string,
  isAdmin: boolean,
  expectedKind?: MigrationEntityKind | MigrationEntityKind[],
): PersistedMigrationJob {
  const live = activeJobs.get(jobId)?.job
  const job = live ?? readJson<PersistedMigrationJob | undefined>(jobFile(jobId), () => undefined)
  if (!job) throw Error('Unknown migration job')
  if (!isAdmin && job.owner !== owner) throw Error('Unknown migration job for this caller')
  if (expectedKind) {
    const allowed = Array.isArray(expectedKind) ? expectedKind : [expectedKind]
    if (!allowed.includes(job.entityKind)) throw Error('Migration job belongs to another resource type')
  }
  return job
}

export function listMigrationJobsForEntity(
  owner: string,
  isAdmin: boolean,
  entityKind: MigrationEntityKind | MigrationEntityKind[],
  entityId?: string,
): StorageMigrationProgress[] {
  const allowed = Array.isArray(entityKind) ? entityKind : [entityKind]
  const byId = new Map<string, PersistedMigrationJob>()
  for (const ctrl of activeJobs.values()) {
    byId.set(ctrl.job.jobId, ctrl.job)
  }
  try {
    if (fs.existsSync(MIGRATIONS_DIR)) {
      for (const name of fs.readdirSync(MIGRATIONS_DIR)) {
        if (!name.startsWith('mig_') || !name.endsWith('.json')) continue
        const id = name.slice(0, -5)
        if (byId.has(id)) continue
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8')) as PersistedMigrationJob
          byId.set(id, parsed)
        } catch {
          /* skip */
        }
      }
    }
  } catch {
    /* ignore */
  }
  return [...byId.values()]
    .filter((job) => allowed.includes(job.entityKind))
    .filter((job) => isAdmin || job.owner === owner)
    .filter((job) => !entityId || job.entityId === entityId)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 50)
    .map(toPublicProgress)
}

export function cancelMigrationJob(
  jobId: string,
  owner: string,
  isAdmin: boolean,
  expectedKind?: MigrationEntityKind | MigrationEntityKind[],
): StorageMigrationProgress {
  const job = readMigrationJob(jobId, owner, isAdmin, expectedKind)
  const ctrl = activeJobs.get(jobId)
  if (ctrl && job.status === 'running') {
    if (job.stage === 'switching' || job.stage === 'cleaning') {
      throw Error('Migration is already committing; wait for it to finish')
    }
    ctrl.controller.abort(new Error('Migration cancelled by caller'))
  }
  return toPublicProgress(job)
}

export function isMigrationStreamAvailable(): boolean {
  if (process.env.AEXUS_BOT_MIGRATION_TRANSPORT === 'chunks') return false
  return fs.existsSync(path.join(tunnelDirectory(), 'migration_stream.py'))
}

function isExcludedEntry(relParts: string[], preserveTrash: boolean): boolean {
  for (let i = 0; i < relParts.length; i++) {
    const part = relParts[i]
    if (part.startsWith('.agents-transfer-') || part.startsWith('.aexus-migrate-')) return true
    if (part === '.aexus-bot') {
      if (i + 1 < relParts.length) {
        const next = relParts[i + 1]
        if (next === 'trash') return !preserveTrash
        if (next === 'employees') return true
      } else {
        return !preserveTrash
      }
    }
  }
  return false
}

function isSafeInternalSymlink(rootResolved: string, linkFull: string, linkTarget: string): boolean {
  if (path.isAbsolute(linkTarget)) return false
  try {
    const targetResolved = path.resolve(path.dirname(linkFull), linkTarget)
    const rel = path.relative(rootResolved, targetResolved)
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
  } catch {
    return false
  }
}

function computeManifestDigest(lines: string[]): string {
  const sorted = [...lines].sort()
  const hash = createHash('sha256')
  for (const line of sorted) hash.update(line, 'utf8')
  return hash.digest('hex')
}

function b64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function runMigrationStreamJson(subcmd: string, payload: Record<string, unknown>, timeoutMs = 60_000, signal?: AbortSignal): Promise<any> {
  return new Promise((resolve, reject) => {
    const script = path.join(tunnelDirectory(), 'migration_stream.py')
    const child = spawn(python(), [script, subcmd], { env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const onAbort = () => {
      terminateTree(child, true)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Migration cancelled'))
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      terminateTree(child, true)
      reject(new Error(`Remote migration ${subcmd} timed out`))
    }, timeoutMs)
    timer.unref?.()
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.stdin.on('error', () => {})
    child.on('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) return
      if (code !== 0) {
        let msg = err.trim()
        for (const line of msg.split('\n').reverse()) {
          try {
            const parsed = JSON.parse(line)
            if (parsed?.error) {
              msg = parsed.error
              break
            }
          } catch {
            /* plain stderr line */
          }
        }
        reject(new Error(msg || `Remote migration ${subcmd} failed`))
        return
      }
      try {
        resolve(JSON.parse(out))
      } catch {
        reject(new Error(`Invalid JSON output from migration ${subcmd}`))
      }
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

export async function scanMigrationSource(
  endpoint: MigrationEndpoint,
  opts: { preserveTrash?: boolean; strictLinks?: boolean; signal?: AbortSignal } = {},
): Promise<MigrationScanResult> {
  const preserveTrash = opts.preserveTrash === true
  const strictLinks = opts.strictLinks === true

  if (endpoint.kind === 'local') {
    const dir = endpoint.directory
    if (!fs.existsSync(dir)) return { exists: false, isDir: false, files: 0, bytes: 0, symlinks: 0, dirs: 0 }
    const st = fs.lstatSync(dir)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw Error(`Source path is not a physical directory: ${dir}`)
    }
    const rootResolved = fs.realpathSync(dir)
    let files = 0
    let bytes = 0
    let symlinks = 0
    let dirs = 0
    const walk = (cur: string) => {
      opts.signal?.throwIfAborted()
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, entry.name)
        const relParts = path.relative(rootResolved, full).split(path.sep).filter(Boolean)
        if (isExcludedEntry(relParts, preserveTrash)) continue
        if (entry.isSymbolicLink()) {
          const linkTarget = fs.readlinkSync(full)
          if (strictLinks) throw Error('Shared files cannot contain symbolic links: ' + relParts.join('/'))
          if (isSafeInternalSymlink(rootResolved, full, linkTarget)) symlinks++
        } else if (entry.isDirectory()) {
          dirs++
          walk(full)
        } else if (entry.isFile()) {
          files++
          bytes += fs.lstatSync(full).size
        }
      }
    }
    walk(rootResolved)
    return { exists: true, isDir: true, files, bytes, symlinks, dirs }
  }

  // Remote scan
  if (isMigrationStreamAvailable()) {
    return runMigrationStreamJson(
      'remote-scan',
      {
        target: tunnelConfig(endpoint.remote!),
        worker: { directory: endpoint.directory, preserveTrash, strictLinks },
      },
      60_000,
      opts.signal,
    )
  }

  // Fallback via remoteFiles RPC
  const connId = `mig-scan-${randomUUID()}`
  try {
    const info = await remoteFiles(connId, endpoint.remote!, 'copy-info', { path: '.' })
    if (!info?.exists) return { exists: false, isDir: false, files: 0, bytes: 0, symlinks: 0, dirs: 0 }
    if (info.symlink || !info.directory) throw Error(`Source path is not a physical directory: ${endpoint.directory}`)
    let files = 0
    let bytes = 0
    let symlinks = 0
    let dirs = 0
    const walk = async (rel: string) => {
      opts.signal?.throwIfAborted()
      const listing = await remoteFiles(connId, endpoint.remote!, 'list', { path: rel, hidden: true })
      for (const entry of listing.entries ?? []) {
        const relPath = String(entry.path || entry.name).replaceAll('\\', '/')
        const relParts = relPath.split('/').filter(Boolean)
        if (isExcludedEntry(relParts, preserveTrash)) continue
        if (entry.symlink) {
          if (strictLinks) throw Error('Shared files cannot contain symbolic links: ' + relPath)
          symlinks++
        } else if (entry.directory) {
          dirs++
          await walk(relPath)
        } else {
          files++
          bytes += Number(entry.bytes || 0)
        }
      }
    }
    await walk('.')
    return { exists: true, isDir: true, files, bytes, symlinks, dirs }
  } finally {
    closeRemote(connId)
  }
}

export async function probeMigrationTarget(
  endpoint: MigrationEndpoint,
  signal?: AbortSignal,
): Promise<MigrationTargetProbe> {
  if (endpoint.kind === 'local') {
    const dir = endpoint.directory
    const exists = fs.existsSync(dir)
    const symlink = exists ? fs.lstatSync(dir).isSymbolicLink() : false
    const isDir = exists && !symlink && fs.lstatSync(dir).isDirectory()
    let empty = false
    if (isDir) {
      empty = fs.readdirSync(dir).length === 0
    }
    let probe = dir
    while (!fs.existsSync(probe) && path.dirname(probe) !== probe) {
      probe = path.dirname(probe)
    }
    let freeBytes: number | undefined
    try {
      const statfs = fs.statfsSync(probe)
      freeBytes = Number(statfs.bavail) * Number(statfs.bsize)
    } catch {
      /* ignore statfs failure */
    }
    return { exists, isDir, symlink, empty, freeBytes }
  }

  if (isMigrationStreamAvailable()) {
    return runMigrationStreamJson(
      'remote-statfs',
      {
        target: tunnelConfig(endpoint.parentRemote ?? endpoint.remote!),
        worker: { directory: endpoint.directory },
      },
      30_000,
      signal,
    )
  }

  // Fallback via remoteFiles rooted at parentRemote
  const connId = `mig-probe-${randomUUID()}`
  try {
    const parentTarget = endpoint.parentRemote ?? endpoint.remote!
    const rel = endpoint.parentRemote ? endpoint.folderName : '.'
    const info = await remoteFiles(connId, parentTarget, 'copy-info', { path: rel })
    if (!info?.exists) return { exists: false, isDir: false, symlink: false, empty: false }
    if (info.symlink || !info.directory) {
      return { exists: true, isDir: false, symlink: Boolean(info.symlink), empty: false }
    }
    const listing = await remoteFiles(connId, parentTarget, 'list', { path: rel, hidden: true })
    return { exists: true, isDir: true, symlink: false, empty: (listing.entries ?? []).length === 0 }
  } finally {
    closeRemote(connId)
  }
}

async function hashLocalFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function copyLocalToLocal(params: {
  jobId: string
  source: MigrationEndpoint
  target: MigrationEndpoint
  mode: 'create' | 'bind'
  preserveTrash: boolean
  strictLinks: boolean
  signal?: AbortSignal
  onProgress?: (update: {
    filesDone: number
    filesTotal: number
    bytesDone: number
    bytesTotal: number
    currentFile?: string
    speedBytesPerSec?: number
  }) => void
}): Promise<StagedMigrationTransfer> {
  const { jobId, source, target, mode, preserveTrash, strictLinks, signal, onProgress } = params
  const srcResolved = fs.realpathSync(source.directory)
  fs.mkdirSync(target.parentDirectory, { recursive: true })
  const stagePath = path.join(target.parentDirectory, `.aexus-migrate-${jobId}`)
  fs.mkdirSync(stagePath, { recursive: false, mode: 0o700 })

  const entries: Array<{ kind: 'D' | 'F' | 'L'; rel: string; full: string; linkTarget?: string; size: number; mode: number; mtimeMs: number }> = []
  let totalFiles = 0
  let totalBytes = 0
  const walk = (cur: string) => {
    signal?.throwIfAborted()
    const items = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of items) {
      const full = path.join(cur, entry.name)
      const relParts = path.relative(srcResolved, full).split(path.sep).filter(Boolean)
      if (isExcludedEntry(relParts, preserveTrash)) continue
      const rel = relParts.join('/')
      const st = fs.lstatSync(full)
      if (entry.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(full)
        if (strictLinks) throw Error('Shared files cannot contain symbolic links: ' + rel)
        if (!isSafeInternalSymlink(srcResolved, full, linkTarget)) continue
        entries.push({ kind: 'L', rel, full, linkTarget, size: 0, mode: st.mode & 0o777, mtimeMs: st.mtimeMs })
      } else if (entry.isDirectory()) {
        entries.push({ kind: 'D', rel, full, size: 0, mode: st.mode & 0o777, mtimeMs: st.mtimeMs })
        walk(full)
      } else if (entry.isFile()) {
        totalFiles++
        totalBytes += st.size
        entries.push({ kind: 'F', rel, full, size: st.size, mode: st.mode & 0o777, mtimeMs: st.mtimeMs })
      }
    }
  }

  let promoted = false
  let mergedEntries: Array<{ src: string; dst: string }> = []
  const rollback = async () => {
    try {
      if (mergedEntries.length) {
        for (const item of [...mergedEntries].reverse()) {
          if (fs.existsSync(item.dst)) fs.rmSync(item.dst, { recursive: true, force: true })
        }
        mergedEntries = []
      }
      if (promoted && mode === 'create' && fs.existsSync(target.directory)) {
        fs.rmSync(target.directory, { recursive: true, force: true })
        invalidateWorkspacePathCache(target.directory)
      }
      if (fs.existsSync(stagePath)) {
        fs.rmSync(stagePath, { recursive: true, force: true })
      }
      invalidateWorkspacePathCache(stagePath)
    } catch {
      /* best-effort rollback */
    }
  }

  try {
    walk(srcResolved)
    const startedAt = Date.now()
    const srcLines: string[] = []
    const dstLines: string[] = []
    let filesDone = 0
    let bytesDone = 0

    for (const item of entries) {
      signal?.throwIfAborted()
      const dstFull = path.join(stagePath, ...item.rel.split('/'))
      if (item.kind === 'D') {
        fs.mkdirSync(dstFull, { recursive: true })
        srcLines.push(`D\t${item.rel}\n`)
        dstLines.push(`D\t${item.rel}\n`)
      } else if (item.kind === 'L') {
        fs.mkdirSync(path.dirname(dstFull), { recursive: true })
        fs.symlinkSync(item.linkTarget!, dstFull)
        srcLines.push(`L\t${item.rel}\t${item.linkTarget}\n`)
        dstLines.push(`L\t${item.rel}\t${item.linkTarget}\n`)
      } else {
        fs.mkdirSync(path.dirname(dstFull), { recursive: true })
        try {
          await fs.promises.copyFile(item.full, dstFull, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
        } catch {
          await fs.promises.copyFile(item.full, dstFull, fs.constants.COPYFILE_EXCL)
        }
        try {
          await fs.promises.chmod(dstFull, (item.mode || 0o644) | 0o600)
          const sec = item.mtimeMs / 1000
          await fs.promises.utimes(dstFull, sec, sec)
        } catch {
          /* non-fatal permission/utime preservation */
        }
        const [srcHash, dstHash] = await Promise.all([hashLocalFile(item.full), hashLocalFile(dstFull)])
        const dstStat = fs.lstatSync(dstFull)
        if (srcHash !== dstHash || dstStat.size !== item.size) {
          throw Error(`Checksum mismatch during local copy for ${item.rel}`)
        }
        srcLines.push(`F\t${item.rel}\t${item.size}\t${srcHash}\n`)
        dstLines.push(`F\t${item.rel}\t${dstStat.size}\t${dstHash}\n`)
        filesDone++
        bytesDone += item.size
        const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000)
        onProgress?.({
          filesDone,
          filesTotal: totalFiles,
          bytesDone,
          bytesTotal: totalBytes,
          currentFile: item.rel,
          speedBytesPerSec: Math.round(bytesDone / elapsedSec),
        })
      }
    }

    const srcDigest = computeManifestDigest(srcLines)
    const dstDigest = computeManifestDigest(dstLines)
    if (srcDigest !== dstDigest) {
      throw Error('Manifest verification failed after local copy')
    }

    const promote = async (): Promise<string> => {
      if (mode === 'create') {
        if (fs.existsSync(target.directory)) throw Error('Target folder already exists')
        fs.mkdirSync(path.dirname(target.directory), { recursive: true })
        fs.renameSync(stagePath, target.directory)
        promoted = true
      } else {
        if (!fs.existsSync(target.directory)) {
          fs.mkdirSync(path.dirname(target.directory), { recursive: true })
          fs.renameSync(stagePath, target.directory)
          promoted = true
        } else {
          const stat = fs.lstatSync(target.directory)
          if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('Target path must be a physical folder')
          const existing = fs.readdirSync(target.directory)
          if (existing.length === 0) {
            fs.rmdirSync(target.directory)
            fs.renameSync(stagePath, target.directory)
            promoted = true
          } else {
            const stageItems = fs.readdirSync(stagePath)
            for (const name of stageItems) {
              if (fs.existsSync(path.join(target.directory, name))) {
                throw Error(`Target folder already contains conflicting entry: ${name}`)
              }
            }
            for (const name of stageItems) {
              const s = path.join(stagePath, name)
              const d = path.join(target.directory, name)
              fs.renameSync(s, d)
              mergedEntries.push({ src: s, dst: d })
            }
            fs.rmdirSync(stagePath)
            promoted = true
          }
        }
      }
      invalidateWorkspacePathCache(target.directory)
      return fs.realpathSync(target.directory)
    }

    return {
      transferMethod: 'local-copy',
      stagePath,
      files: filesDone,
      bytes: bytesDone,
      digest: dstDigest,
      promote,
      rollback,
    }
  } catch (error) {
    await rollback()
    throw error
  }
}

async function copyViaSshTarStream(params: {
  jobId: string
  source: MigrationEndpoint
  target: MigrationEndpoint
  mode: 'create' | 'bind'
  preserveTrash: boolean
  strictLinks: boolean
  signal?: AbortSignal
  onProgress?: (update: {
    filesDone: number
    filesTotal: number
    bytesDone: number
    bytesTotal: number
    currentFile?: string
    speedBytesPerSec?: number
  }) => void
}): Promise<StagedMigrationTransfer> {
  const { jobId, source, target, mode, preserveTrash, strictLinks, signal, onProgress } = params
  const script = path.join(tunnelDirectory(), 'migration_stream.py')

  const stagePath =
    target.kind === 'local'
      ? path.join(target.parentDirectory, `.aexus-migrate-${jobId}`)
      : (target.remote?.os === 'windows' ? path.win32 : path.posix).join(target.parentDirectory, `.aexus-migrate-${jobId}`)

  if (target.kind === 'local') {
    fs.mkdirSync(target.parentDirectory, { recursive: true })
  }

  const packSubcmd = source.kind === 'local' ? 'local-pack' : 'remote-pack'
  const packArg =
    source.kind === 'local'
      ? b64urlJson({ directory: source.directory, preserveTrash, strictLinks })
      : b64urlJson({
          target: tunnelConfig(source.remote!),
          worker: { directory: source.directory, preserveTrash, strictLinks },
        })

  const unpackSubcmd = target.kind === 'local' ? 'local-unpack' : 'remote-unpack'
  const unpackArg =
    target.kind === 'local'
      ? b64urlJson({ stageDir: stagePath, strictLinks })
      : b64urlJson({
          target: tunnelConfig(target.parentRemote ?? target.remote!),
          worker: { stageDir: stagePath, strictLinks },
        })

  let promoted = false
  const rollback = async () => {
    try {
      if (target.kind === 'local') {
        if (promoted && mode === 'create' && fs.existsSync(target.directory)) {
          fs.rmSync(target.directory, { recursive: true, force: true })
          invalidateWorkspacePathCache(target.directory)
        }
        if (fs.existsSync(stagePath)) fs.rmSync(stagePath, { recursive: true, force: true })
      } else {
        const removePath = promoted && mode === 'create' ? target.directory : stagePath
        await runMigrationStreamJson(
          'remote-cleanup',
          {
            target: tunnelConfig(target.parentRemote ?? target.remote!),
            worker: { directory: removePath, protectedPaths: [] },
          },
          30_000,
        ).catch(() => {})
        if (promoted && mode === 'create') {
          await runMigrationStreamJson(
            'remote-cleanup',
            {
              target: tunnelConfig(target.parentRemote ?? target.remote!),
              worker: { directory: stagePath, protectedPaths: [] },
            },
            30_000,
          ).catch(() => {})
        }
      }
    } catch {
      /* best-effort rollback */
    }
  }

  let packer: ChildProcess | undefined
  let unpacker: ChildProcess | undefined
  const startedAt = Date.now()
  let filesTotal = 0
  let bytesTotal = 0
  let packManifest: { files: number; bytes: number; digest: string } | undefined
  let unpackManifest: { files: number; bytes: number; digest: string } | undefined
  let packErr = ''
  let unpackErr = ''

  try {
    await new Promise<void>((resolve, reject) => {
      packer = spawn(python(), [script, packSubcmd, packArg], { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
      unpacker = spawn(python(), [script, unpackSubcmd, unpackArg], { env: childEnv(), stdio: ['pipe', 'ignore', 'pipe'] })

      let settled = false
      const fail = (error: Error) => {
        if (settled) return
        settled = true
        if (packer) terminateTree(packer, true)
        if (unpacker) terminateTree(unpacker, true)
        signal?.removeEventListener('abort', onAbort)
        reject(error)
      }
      const onAbort = () => fail(signal?.reason instanceof Error ? signal.reason : new Error('Migration cancelled'))
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      packer.stdout!.pipe(unpacker.stdin!)
      unpacker.stdin!.on('error', () => {})

      const packRl = createInterface({ input: packer.stderr! })
      packRl.on('line', (line) => {
        try {
          const ev = JSON.parse(line)
          if (ev.type === 'scan') {
            filesTotal = Number(ev.files || 0)
            bytesTotal = Number(ev.bytes || 0)
          } else if (ev.type === 'progress') {
            const bytesDone = Number(ev.bytesDone || 0)
            const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000)
            onProgress?.({
              filesDone: Number(ev.filesDone || 0),
              filesTotal: Number(ev.filesTotal || filesTotal),
              bytesDone,
              bytesTotal: Number(ev.bytesTotal || bytesTotal),
              currentFile: ev.currentFile,
              speedBytesPerSec: Math.round(bytesDone / elapsedSec),
            })
          } else if (ev.type === 'manifest') {
            packManifest = { files: Number(ev.files || 0), bytes: Number(ev.bytes || 0), digest: String(ev.digest || '') }
          } else if (ev.type === 'error') {
            packErr = String(ev.error || line)
          }
        } catch {
          packErr = (packErr + '\n' + line).slice(-2000)
        }
      })

      const unpackRl = createInterface({ input: unpacker.stderr! })
      unpackRl.on('line', (line) => {
        try {
          const ev = JSON.parse(line)
          if (ev.type === 'manifest') {
            unpackManifest = { files: Number(ev.files || 0), bytes: Number(ev.bytes || 0), digest: String(ev.digest || '') }
          } else if (ev.type === 'error') {
            unpackErr = String(ev.error || line)
          }
        } catch {
          unpackErr = (unpackErr + '\n' + line).slice(-2000)
        }
      })

      packer.on('error', (err) => fail(err))
      unpacker.on('error', (err) => fail(err))

      let packCode: number | null = null
      let unpackCode: number | null = null
      const checkDone = () => {
        if (settled || packCode === null || unpackCode === null) return
        signal?.removeEventListener('abort', onAbort)
        if (packCode !== 0) {
          settled = true
          reject(new Error(packErr.trim() || `Source pack failed (exit ${packCode})`))
          return
        }
        if (unpackCode !== 0) {
          settled = true
          reject(new Error(unpackErr.trim() || `Target unpack failed (exit ${unpackCode})`))
          return
        }
        settled = true
        resolve()
      }
      packer.on('close', (code) => {
        packCode = code ?? 1
        if (packCode !== 0 && unpackCode === null) {
          try {
            unpacker?.stdin?.destroy()
          } catch {}
        }
        checkDone()
      })
      unpacker.on('close', (code) => {
        unpackCode = code ?? 1
        if (unpackCode !== 0 && packCode === null && packer) {
          terminateTree(packer, true)
        }
        checkDone()
      })
    })

    if (!packManifest || !unpackManifest) {
      throw Error('Migration stream ended without verification manifest')
    }
    if (
      packManifest.files !== unpackManifest.files ||
      packManifest.bytes !== unpackManifest.bytes ||
      packManifest.digest !== unpackManifest.digest
    ) {
      throw Error(
        `Migration manifest mismatch (source ${packManifest.files} files/${packManifest.bytes}B vs target ${unpackManifest.files} files/${unpackManifest.bytes}B)`,
      )
    }

    const promote = async (): Promise<string> => {
      if (target.kind === 'local') {
        if (mode === 'create') {
          if (fs.existsSync(target.directory)) throw Error('Target folder already exists')
          fs.mkdirSync(path.dirname(target.directory), { recursive: true })
          fs.renameSync(stagePath, target.directory)
        } else {
          if (!fs.existsSync(target.directory)) {
            fs.mkdirSync(path.dirname(target.directory), { recursive: true })
            fs.renameSync(stagePath, target.directory)
          } else {
            const existing = fs.readdirSync(target.directory)
            if (!existing.length) {
              fs.rmdirSync(target.directory)
              fs.renameSync(stagePath, target.directory)
            } else {
              for (const name of fs.readdirSync(stagePath)) {
                if (fs.existsSync(path.join(target.directory, name))) {
                  throw Error(`Target folder already contains conflicting entry: ${name}`)
                }
              }
              for (const name of fs.readdirSync(stagePath)) {
                fs.renameSync(path.join(stagePath, name), path.join(target.directory, name))
              }
              fs.rmdirSync(stagePath)
            }
          }
        }
        promoted = true
        invalidateWorkspacePathCache(target.directory)
        return fs.realpathSync(target.directory)
      }

      const res = await runMigrationStreamJson(
        'remote-promote',
        {
          target: tunnelConfig(target.parentRemote ?? target.remote!),
          worker: { stageDir: stagePath, targetDir: target.directory, mode },
        },
        30_000,
      )
      promoted = true
      return String(res.path || target.directory)
    }

    return {
      transferMethod: 'ssh-tar-stream',
      stagePath,
      files: unpackManifest.files,
      bytes: unpackManifest.bytes,
      digest: unpackManifest.digest,
      promote,
      rollback,
    }
  } catch (error) {
    await rollback()
    throw error
  }
}

async function copyViaTunnelChunks(params: {
  jobId: string
  source: MigrationEndpoint
  target: MigrationEndpoint
  mode: 'create' | 'bind'
  preserveTrash: boolean
  strictLinks: boolean
  signal?: AbortSignal
  onProgress?: (update: {
    filesDone: number
    filesTotal: number
    bytesDone: number
    bytesTotal: number
    currentFile?: string
    speedBytesPerSec?: number
  }) => void
}): Promise<StagedMigrationTransfer> {
  const { jobId, source, target, mode, preserveTrash, strictLinks, signal, onProgress } = params
  // Remote workspace_files.py forbids writing into `.aexus-bot` (only the SSH migration_stream.py
  // fast path and local direct staging can materialize `.aexus-bot/trash`).
  const effectivePreserveTrash = preserveTrash && target.kind === 'local'
  const stageUuid = randomUUID()
  const stageRel = `.agents-transfer-${stageUuid}`
  const payloadRel = `${stageRel}/payload`
  const localStageDir = target.kind === 'local' ? path.join(target.parentDirectory, stageRel) : ''
  const localPayloadDir = target.kind === 'local' ? path.join(localStageDir, 'payload') : ''
  const fromConn = `mig-from-${jobId}`
  const toConn = `mig-to-${jobId}`

  const callSource = (op: string, args: Record<string, unknown>) =>
    source.kind === 'remote'
      ? remoteFiles(fromConn, source.remote!, op, args, 45_000)
      : Promise.resolve(workspaceFiles(source.directory, op, { ...args, literalPaths: true }))

  const callTargetParent = (op: string, args: Record<string, unknown>) =>
    target.kind === 'remote'
      ? remoteFiles(toConn, target.parentRemote!, op, args, 45_000)
      : Promise.resolve(workspaceFiles(target.parentDirectory, op, { ...args, literalPaths: true }))

  if (target.kind === 'local') {
    fs.mkdirSync(target.parentDirectory, { recursive: true })
  }

  let staged = false
  let promoted = false
  const rollback = async () => {
    try {
      if (promoted && mode === 'create') {
        if (target.kind === 'local') {
          fs.rmSync(target.directory, { recursive: true, force: true })
          invalidateWorkspacePathCache(target.directory)
        } else {
          await remoteFiles(toConn, target.parentRemote!, 'remove-directory', {
            path: target.folderName,
            protectedPaths: [],
            allowRoot: false,
          }).catch(() => {})
        }
      }
      if (staged) {
        if (target.kind === 'local') {
          fs.rmSync(localStageDir, { recursive: true, force: true })
        } else {
          await callTargetParent('copy-remove', { path: stageRel }).catch(() => {})
        }
      }
    } finally {
      closeRemote(fromConn)
      closeRemote(toConn)
    }
  }

  try {
    const dirs: string[] = []
    const files: Array<{ rel: string; bytes: number; mode: number; modifiedAt: number }> = []
    let totalBytes = 0

    const walk = async (rel: string) => {
      signal?.throwIfAborted()
      const listing = await callSource('list', { path: rel, hidden: true })
      const sorted = [...(listing.entries ?? [])].sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)))
      for (const entry of sorted) {
        const entryRel = String(entry.path || entry.name).replaceAll('\\', '/')
        const relParts = entryRel.split('/').filter(Boolean)
        if (isExcludedEntry(relParts, effectivePreserveTrash)) continue
        if (entry.symlink) {
          if (strictLinks) throw Error('Shared files cannot contain symbolic links: ' + entryRel)
          continue
        }
        if (entry.directory) {
          dirs.push(entryRel)
          await walk(entryRel)
        } else {
          const info = await callSource('copy-info', { path: entryRel })
          if (!info.regular || info.symlink) continue
          const fileMode = source.remote?.os === 'windows' ? (info.mode & 0o222 ? 0o644 : 0o444) : Number(info.mode || 0o644)
          files.push({ rel: entryRel, bytes: Number(info.bytes || 0), mode: fileMode, modifiedAt: Number(info.modifiedAt || 0) })
          totalBytes += Number(info.bytes || 0)
        }
      }
    }

    await walk('.')
    signal?.throwIfAborted()

    if (target.kind === 'local') {
      fs.mkdirSync(localPayloadDir, { recursive: true, mode: 0o700 })
      staged = true
      for (const dir of dirs) {
        signal?.throwIfAborted()
        fs.mkdirSync(path.join(localPayloadDir, ...dir.split('/')), { recursive: true })
      }
    } else {
      await callTargetParent('mkdir', { path: stageRel })
      staged = true
      await callTargetParent('mkdir', { path: payloadRel })
      for (const dir of dirs) {
        signal?.throwIfAborted()
        await callTargetParent('mkdir', { path: `${payloadRel}/${dir}` })
      }
    }

    const startedAt = Date.now()
    const manifestLines: string[] = dirs.map((d) => `D\t${d}\n`)
    let filesDone = 0
    let bytesDone = 0

    for (const file of files) {
      signal?.throwIfAborted()
      const fileHash = createHash('sha256')
      let offset = 0
      const localDstFile = target.kind === 'local' ? path.join(localPayloadDir, ...file.rel.split('/')) : ''
      const localFd = target.kind === 'local' ? fs.openSync(localDstFile, 'wx', (file.mode || 0o644) | 0o600) : -1
      try {
        do {
          signal?.throwIfAborted()
          const chunk = file.bytes
            ? await callSource('copy-read', { path: file.rel, offset, length: Math.min(CHUNK_SIZE, file.bytes - offset) })
            : { data: '', bytes: 0 }
          if (file.bytes && (!chunk.bytes || offset + chunk.bytes > file.bytes)) {
            throw Error(`Source file changed during migration: ${file.rel}`)
          }
          const buf = chunk.data ? Buffer.from(chunk.data, 'base64') : Buffer.alloc(0)
          if (buf.length) {
            fileHash.update(buf)
          }
          if (target.kind === 'local') {
            if (buf.length) fs.writeSync(localFd, buf, 0, buf.length, offset)
          } else {
            await callTargetParent('copy-write', {
              path: `${payloadRel}/${file.rel}`,
              offset,
              data: chunk.data || '',
              mode: file.mode,
              final: offset + chunk.bytes === file.bytes,
            })
          }
          offset += chunk.bytes
          bytesDone += chunk.bytes
          const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000)
          onProgress?.({
            filesDone,
            filesTotal: files.length,
            bytesDone,
            bytesTotal: totalBytes,
            currentFile: file.rel,
            speedBytesPerSec: Math.round(bytesDone / elapsedSec),
          })
        } while (offset < file.bytes)
      } finally {
        if (localFd >= 0) fs.closeSync(localFd)
      }

      const afterSrc = await callSource('copy-info', { path: file.rel })
      if (Number(afterSrc.bytes) !== file.bytes || Math.abs(Number(afterSrc.modifiedAt) - file.modifiedAt) > 2) {
        throw Error(`Source file changed during migration: ${file.rel}`)
      }
      if (target.kind === 'local') {
        const st = fs.lstatSync(localDstFile)
        if (!st.isFile() || st.size !== file.bytes) {
          throw Error(`Target verification failed for ${file.rel}`)
        }
      } else {
        const afterDst = await callTargetParent('copy-info', { path: `${payloadRel}/${file.rel}` })
        if (!afterDst.exists || Number(afterDst.bytes) !== file.bytes) {
          throw Error(`Target verification failed for ${file.rel}`)
        }
      }
      manifestLines.push(`F\t${file.rel}\t${file.bytes}\t${fileHash.digest('hex')}\n`)
      filesDone++
      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000)
      onProgress?.({
        filesDone,
        filesTotal: files.length,
        bytesDone,
        bytesTotal: totalBytes,
        currentFile: file.rel,
        speedBytesPerSec: Math.round(bytesDone / elapsedSec),
      })
    }

    const digest = computeManifestDigest(manifestLines)
    closeRemote(fromConn)

    const promote = async (): Promise<string> => {
      try {
        if (target.kind === 'local') {
          if (mode === 'create') {
            if (fs.existsSync(target.directory)) throw Error('Target folder already exists')
            fs.renameSync(localPayloadDir, target.directory)
          } else {
            if (!fs.existsSync(target.directory)) {
              fs.renameSync(localPayloadDir, target.directory)
            } else {
              const existing = fs.readdirSync(target.directory)
              if (!existing.length) {
                fs.rmdirSync(target.directory)
                fs.renameSync(localPayloadDir, target.directory)
              } else {
                throw Error('Target existing folder must be empty when migrating via chunked fallback')
              }
            }
          }
          promoted = true
          fs.rmSync(localStageDir, { recursive: true, force: true })
          staged = false
          invalidateWorkspacePathCache(target.directory)
          return fs.realpathSync(target.directory)
        }
        if (mode === 'bind') {
          const info = await callTargetParent('copy-info', { path: target.folderName })
          if (info.exists) {
            if (!info.directory || info.symlink) throw Error('Target folder must be an existing physical directory')
            const existing = await callTargetParent('list', { path: target.folderName, hidden: true })
            if ((existing.entries ?? []).length === 0) {
              await callTargetParent('remove-empty-directory', { path: target.folderName })
            } else {
              throw Error('Target existing folder must be empty when migrating via chunked fallback')
            }
          }
        }
        await callTargetParent('copy-commit', { path: payloadRel, to: target.folderName })
        promoted = true
        await callTargetParent('copy-remove', { path: stageRel }).catch(() => {})
        staged = false
        const resolved = await callTargetParent('directory', { path: target.folderName, create: false })
        return String(resolved.path || target.directory)
      } finally {
        closeRemote(toConn)
      }
    }

    return {
      transferMethod: 'tunnel-chunks',
      stagePath: target.kind === 'local' ? path.join(target.parentDirectory, stageRel) : stageRel,
      files: filesDone,
      bytes: bytesDone,
      digest,
      promote,
      rollback,
    }
  } catch (error) {
    await rollback()
    throw error
  }
}

export async function transferMigrationDirectory(params: {
  jobId: string
  source: MigrationEndpoint
  target: MigrationEndpoint
  mode: 'create' | 'bind'
  preserveTrash?: boolean
  strictLinks?: boolean
  signal?: AbortSignal
  onProgress?: (update: {
    filesDone: number
    filesTotal: number
    bytesDone: number
    bytesTotal: number
    currentFile?: string
    speedBytesPerSec?: number
  }) => void
}): Promise<StagedMigrationTransfer> {
  const preserveTrash = params.preserveTrash === true
  const strictLinks = params.strictLinks === true
  if (params.source.kind === 'local' && params.target.kind === 'local') {
    return copyLocalToLocal({ ...params, preserveTrash, strictLinks })
  }
  if (isMigrationStreamAvailable()) {
    return copyViaSshTarStream({ ...params, preserveTrash, strictLinks })
  }
  return copyViaTunnelChunks({ ...params, preserveTrash, strictLinks })
}

export async function cleanupMigrationSource(
  endpoint: MigrationEndpoint,
  protectedPaths: string[],
): Promise<{ removed: boolean; path: string }> {
  if (endpoint.kind === 'local') {
    const dir = endpoint.directory
    if (!fs.existsSync(dir)) return { removed: false, path: dir }
    const stat = fs.lstatSync(dir)
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw Error('Old source directory is not a physical folder; skipped cleanup')
    }
    const resolved = fs.realpathSync(dir)
    const canonical = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p))
    const guards = [
      path.parse(resolved).root,
      canonical(homedir()),
      canonical(APP_HOME),
      canonical(applicationRoot()),
      ...protectedPaths.map(canonical),
    ]
    const blocks = guards.some((g) => g === resolved || g.startsWith(resolved + path.sep))
    if (blocks) {
      throw Error('Old source directory is still protected by another workspace or system root; skipped cleanup')
    }
    fs.rmSync(resolved, { recursive: true, force: true })
    invalidateWorkspacePathCache(resolved)
    invalidateWorkspacePathCache(dir)
    return { removed: true, path: resolved }
  }

  if (isMigrationStreamAvailable()) {
    return runMigrationStreamJson(
      'remote-cleanup',
      {
        target: tunnelConfig(endpoint.parentRemote ?? endpoint.remote!),
        worker: { directory: endpoint.directory, protectedPaths },
      },
      60_000,
    )
  }

  const connId = `mig-clean-${randomUUID()}`
  try {
    const parentTarget = endpoint.parentRemote ?? endpoint.remote!
    const rel = endpoint.parentRemote ? endpoint.folderName : '.'
    const res = await remoteFiles(connId, parentTarget, 'remove-directory', {
      path: rel,
      protectedPaths,
      allowRoot: false,
    })
    return { removed: Boolean(res?.removed), path: String(res?.path || endpoint.directory) }
  } finally {
    closeRemote(connId)
  }
}

export function writeMigrationBackup(jobId: string, snapshot: Record<string, unknown>): string {
  const dir = path.join(APP_HOME, 'backups')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, `migration-${jobId}.json`)
  atomicJson(file, snapshot, true, 'background')
  return file
}

export function buildStorageLocationSummary(params: {
  kind: 'local' | 'remote'
  directory: string
  hostId?: string
  hostName?: string
  os?: 'linux' | 'macos' | 'windows'
  executionKind?: 'worker' | 'cloud-native-worker'
  managed?: boolean
}): StorageLocationSummary {
  return {
    kind: params.kind,
    directory: params.directory,
    ...(params.hostId ? { hostId: params.hostId } : {}),
    ...(params.hostName ? { hostName: params.hostName } : {}),
    ...(params.os ? { os: params.os } : {}),
    ...(params.executionKind ? { executionKind: params.executionKind } : {}),
    ...(params.managed !== undefined ? { managed: params.managed } : {}),
  }
}

export type { MigrationStage }
