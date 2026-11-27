import { useSyncExternalStore } from 'react'
import type { AvatarCatalogState } from '../../../shared/avatars'
import { DEFAULT_PREFERENCES, mergePreferences, type Preferences } from '../../../shared/preferences'
import type { Store, StoredSession } from '../../../shared/types'
import { retainEqual } from '../snapshot'

type Listener = () => void

const EMPTY_EMPLOYEES_MAP: ReadonlyMap<string, StoredSession> = new Map()

/**
 * Granular external application store backed by `useSyncExternalStore`.
 *
 * Decouples root `Store` updates into independent slices (preferences, employee map,
 * individual employee records, and avatar catalog) so unrelated subtrees never re-render
 * when another slice or another employee changes.
 */
export class AppExternalStore {
  private preferences: Preferences = DEFAULT_PREFERENCES
  private employeesMap: ReadonlyMap<string, StoredSession> = EMPTY_EMPLOYEES_MAP
  private avatarCatalog: AvatarCatalogState | undefined = undefined

  private prefListeners = new Set<Listener>()
  private employeesMapListeners = new Set<Listener>()
  private employeeListeners = new Map<string, Set<Listener>>()
  private avatarCatalogListeners = new Set<Listener>()

  private notifySet(set: Set<Listener> | undefined): void {
    if (!set || set.size === 0) return
    for (const listener of set) listener()
  }

  /** Synchronize a fresh root `Store` snapshot into granular slices. */
  sync(store: Store): void {
    // 1. Preferences slice
    const nextPrefs = retainEqual(this.preferences, mergePreferences(store.preferences))
    const prefsChanged = nextPrefs !== this.preferences
    if (prefsChanged) {
      this.preferences = nextPrefs
    }

    // 2. Avatar catalog slice
    const nextAvatarCatalog = retainEqual(this.avatarCatalog, store.avatarCatalog)
    const avatarChanged = nextAvatarCatalog !== this.avatarCatalog
    if (avatarChanged) {
      this.avatarCatalog = nextAvatarCatalog
    }

    // 3. Employees map & per-employee slices
    const prevMap = this.employeesMap
    const nextMap = new Map<string, StoredSession>()
    const changedEmployeeIds = new Set<string>()
    let mapChanged = false

    const activeSessions = store.sessions ?? []
    for (const raw of activeSessions) {
      if (raw.deleting) continue
      const prev = prevMap.get(raw.id)
      const retained = retainEqual(prev, raw)
      nextMap.set(raw.id, retained)
      if (retained !== prev) {
        mapChanged = true
        changedEmployeeIds.add(raw.id)
      }
    }

    if (prevMap.size !== nextMap.size) {
      mapChanged = true
    }
    for (const prevId of prevMap.keys()) {
      if (!nextMap.has(prevId)) {
        mapChanged = true
        changedEmployeeIds.add(prevId)
      }
    }

    if (mapChanged) {
      this.employeesMap = nextMap
    }

    // Emit granular notifications after all slices are consistent.
    if (prefsChanged) this.notifySet(this.prefListeners)
    if (avatarChanged) this.notifySet(this.avatarCatalogListeners)
    if (mapChanged) this.notifySet(this.employeesMapListeners)
    for (const id of changedEmployeeIds) {
      this.notifySet(this.employeeListeners.get(id))
    }
  }

  getPreferences = (): Preferences => this.preferences

  getEmployeesMap = (): ReadonlyMap<string, StoredSession> => this.employeesMap

  getEmployeeById = (id: string | undefined): StoredSession | undefined => {
    if (!id) return undefined
    return this.employeesMap.get(id)
  }

  getAvatarCatalog = (): AvatarCatalogState | undefined => this.avatarCatalog

  subscribePreferences = (listener: Listener): (() => void) => {
    this.prefListeners.add(listener)
    return () => {
      this.prefListeners.delete(listener)
    }
  }

  subscribeEmployeesMap = (listener: Listener): (() => void) => {
    this.employeesMapListeners.add(listener)
    return () => {
      this.employeesMapListeners.delete(listener)
    }
  }

  subscribeEmployee = (id: string | undefined, listener: Listener): (() => void) => {
    if (!id) return () => {}
    let set = this.employeeListeners.get(id)
    if (!set) {
      set = new Set()
      this.employeeListeners.set(id, set)
    }
    set.add(listener)
    return () => {
      set!.delete(listener)
      if (set!.size === 0) this.employeeListeners.delete(id)
    }
  }

  subscribeAvatarCatalog = (listener: Listener): (() => void) => {
    this.avatarCatalogListeners.add(listener)
    return () => {
      this.avatarCatalogListeners.delete(listener)
    }
  }

  reset(): void {
    this.preferences = DEFAULT_PREFERENCES
    this.employeesMap = EMPTY_EMPLOYEES_MAP
    this.avatarCatalog = undefined
    this.notifySet(this.prefListeners)
    this.notifySet(this.employeesMapListeners)
    this.notifySet(this.avatarCatalogListeners)
    for (const set of this.employeeListeners.values()) this.notifySet(set)
  }
}

export const appStore = new AppExternalStore()

export function syncAppStore(store: Store): void {
  appStore.sync(store)
}

export function usePreferencesSlice(): Preferences {
  return useSyncExternalStore(
    appStore.subscribePreferences,
    appStore.getPreferences,
    appStore.getPreferences,
  )
}

export function useEmployeesMap(): ReadonlyMap<string, StoredSession> {
  return useSyncExternalStore(
    appStore.subscribeEmployeesMap,
    appStore.getEmployeesMap,
    appStore.getEmployeesMap,
  )
}

export function useEmployeeById(id: string | undefined): StoredSession | undefined {
  return useSyncExternalStore(
    (listener) => appStore.subscribeEmployee(id, listener),
    () => appStore.getEmployeeById(id),
    () => appStore.getEmployeeById(id),
  )
}

export function useAvatarCatalog(): AvatarCatalogState | undefined {
  return useSyncExternalStore(
    appStore.subscribeAvatarCatalog,
    appStore.getAvatarCatalog,
    appStore.getAvatarCatalog,
  )
}
