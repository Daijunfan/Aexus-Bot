import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDomainId } from '../../shared/library-api'
import { APP_HOME } from '../../shared/protocol'
import { directMediaRoot } from '../direct-messages'
import { isInside, resolveSafePath } from '../fs/path-guard'
import { ensureLibraryReaderWorkspace } from '../library-reader'
import { missionNotebookRoot } from '../mission-notebook'
import { sharedDirectory } from '../shared-directory'
import { readStore } from '../store'

export { formatBytes } from '../../shared/format/bytes'
export { resolveSafePath } from '../fs/path-guard'

export function insideOrEqual(root: string, candidate: string): boolean {
  return isInside(root, candidate, { allowEqual: true })
}

export function localEmployeeWorkspace(card: { id: string; cwd?: string; kind?: string }): string | undefined {
  if (!card.cwd || card.kind === 'cloud-native-worker') return undefined
  if (!path.isAbsolute(card.cwd)) return undefined
  return card.cwd
}

export function requireWorkspaceRoot(_store: ReturnType<typeof readStore>, card: { id: string; cwd?: string; kind?: string }): string {
  const root = localEmployeeWorkspace(card)
  if (!root) throw Error(`Employee ${card.id} has no local workspace root`)
  return root
}

/** IRON SECURITY LAW: prevent any Employee from touching another employee's workspace or private storage. */
export function assertNotOtherEmployeePath(targetPath: string, actorEmployeeId?: string): void {
  const store = readStore()
  const resolved = fs.existsSync(targetPath) ? fs.realpathSync(targetPath) : path.resolve(targetPath)
  for (const card of store.sessions) {
    if (card.deleting) continue
    if (actorEmployeeId && card.id === actorEmployeeId) continue
    const roots: string[] = []
    try {
      const ws = localEmployeeWorkspace(card)
      if (ws && fs.existsSync(ws)) roots.push(fs.realpathSync(ws))
      else if (ws) roots.push(path.resolve(ws))
    } catch {}
    const dm = directMediaRoot(card.id)
    if (fs.existsSync(dm)) roots.push(fs.realpathSync(dm))
    else roots.push(path.resolve(dm))

    for (const otherRoot of roots) {
      if (insideOrEqual(otherRoot, resolved) || insideOrEqual(resolved, otherRoot)) {
        throw Object.assign(
          Error('Forbidden: an employee may never inspect, modify or clean another employee workspace or private storage'),
          { code: 'CROSS_EMPLOYEE_STORAGE_FORBIDDEN' },
        )
      }
    }
  }
}

export function domainRootForPath(domain: LibraryDomainId, targetPath: string): string {
  if (domain === 'shared') return sharedDirectory()
  if (domain === 'notebook') return missionNotebookRoot()
  if (domain === 'reader') return ensureLibraryReaderWorkspace()
  if (domain === 'privateChats') return path.join(APP_HOME, 'direct')
  if (domain === 'groupsAndChannels') {
    const chatsRoot = path.join(APP_HOME, 'chats')
    const channelsRoot = path.join(APP_HOME, 'channels')
    const abs = fs.existsSync(targetPath) ? fs.realpathSync(targetPath) : path.resolve(targetPath)
    if (fs.existsSync(channelsRoot) && insideOrEqual(fs.realpathSync(channelsRoot), abs)) return channelsRoot
    return chatsRoot
  }
  if (domain === 'employees') {
    const store = readStore()
    const abs = fs.existsSync(targetPath) ? fs.realpathSync(targetPath) : path.resolve(targetPath)
    for (const emp of store.sessions.filter((c) => !c.deleting)) {
      const ws = localEmployeeWorkspace(emp)
      if (ws && insideOrEqual(fs.existsSync(ws) ? fs.realpathSync(ws) : path.resolve(ws), abs)) return ws
    }
    throw Error('targetPath does not belong to any known employee workspace')
  }
  throw Error('Local root resolution not applicable for domain: ' + domain)
}
