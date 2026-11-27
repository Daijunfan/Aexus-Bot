import { useSyncExternalStore } from 'react'
import { hubEntityKey, type HubEntityRef, type HubViewDomain } from '../../../shared/hub-entity'

/**
 * Leaf cross-view reactive bus (0 view imports -> 0 circular dependencies):
 * 1. Cross-view live Bot/Schedule activity pulse (`GlobalActivityPill` & `TeamViews` badges)
 * 2. Dynamic view-scoped `⌘K` context actions (`GlobalCommandPalette`)
 * 3. Non-destructive `<HubQuickPeekDrawer />` state & fine-grained history reporting
 */

export type HubLiveActivity = {
  id: string
  domain: HubViewDomain
  title: string
  subtitle?: string
  status: 'running' | 'attention' | 'completed'
  updatedAt: number
  target?: HubEntityRef
}

export type HubContextAction = {
  id: string
  title: string
  subtitle?: string
  keywords?: string
  icon?: string
  shortcut?: string
  badge?: string
  run: () => void | Promise<unknown>
}

export type HubQuickPeekRequest = {
  ref: HubEntityRef
  origin?: {
    label: string
    onReturn?: () => void
  }
}

const activityBuckets = new Map<string, HubLiveActivity[]>()
let cachedActivities: HubLiveActivity[] = []
const activityListeners = new Set<() => void>()

function rebuildActivities(): void {
  const merged: HubLiveActivity[] = []
  for (const list of activityBuckets.values()) {
    for (const item of list) merged.push(item)
  }
  merged.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  cachedActivities = merged
  for (const listener of activityListeners) listener()
}

export function reportHubActivities(sourceKey: string, items: HubLiveActivity[]): void {
  const prev = activityBuckets.get(sourceKey)
  if ((!prev || prev.length === 0) && items.length === 0) return
  if (
    prev &&
    prev.length === items.length &&
    prev.every(
      (p, i) =>
        p.id === items[i].id &&
        p.domain === items[i].domain &&
        p.status === items[i].status &&
        p.title === items[i].title &&
        p.subtitle === items[i].subtitle &&
        p.updatedAt === items[i].updatedAt &&
        (p.target ? hubEntityKey(p.target) : '') === (items[i].target ? hubEntityKey(items[i].target!) : ''),
    )
  ) {
    return
  }
  if (items.length === 0) activityBuckets.delete(sourceKey)
  else activityBuckets.set(sourceKey, items)
  rebuildActivities()
}

export function clearHubActivities(sourceKey: string): void {
  if (!activityBuckets.has(sourceKey)) return
  activityBuckets.delete(sourceKey)
  rebuildActivities()
}

export function getHubActivities(): HubLiveActivity[] {
  return cachedActivities
}

function subscribeActivities(listener: () => void): () => void {
  activityListeners.add(listener)
  return () => {
    activityListeners.delete(listener)
  }
}

export function useHubActivities(): HubLiveActivity[] {
  return useSyncExternalStore(subscribeActivities, getHubActivities, getHubActivities)
}

// --- Dynamic `⌘K` Context Actions ---

const contextActionBuckets = new Map<string, HubContextAction[]>()
let cachedContextActions: HubContextAction[] = []
const contextActionListeners = new Set<() => void>()

function rebuildContextActions(): void {
  const merged: HubContextAction[] = []
  for (const list of contextActionBuckets.values()) {
    for (const action of list) merged.push(action)
  }
  cachedContextActions = merged
  for (const listener of contextActionListeners) listener()
}

export function registerHubContextActions(sourceKey: string, actions: HubContextAction[]): () => void {
  contextActionBuckets.set(sourceKey, actions)
  rebuildContextActions()
  return () => {
    if (contextActionBuckets.delete(sourceKey)) {
      rebuildContextActions()
    }
  }
}

export function getHubContextActions(): HubContextAction[] {
  return cachedContextActions
}

function subscribeContextActions(listener: () => void): () => void {
  contextActionListeners.add(listener)
  return () => {
    contextActionListeners.delete(listener)
  }
}

export function useHubContextActions(): HubContextAction[] {
  return useSyncExternalStore(subscribeContextActions, getHubContextActions, getHubContextActions)
}

// --- Non-Destructive Quick Peek State ---

let activePeek: HubQuickPeekRequest | null = null
const peekListeners = new Set<() => void>()

export function openHubQuickPeek(request: HubQuickPeekRequest): void {
  activePeek = request
  for (const listener of peekListeners) listener()
}

export function closeHubQuickPeek(): void {
  if (activePeek === null) return
  activePeek = null
  for (const listener of peekListeners) listener()
}

export function getHubQuickPeek(): HubQuickPeekRequest | null {
  return activePeek
}

function subscribeQuickPeek(listener: () => void): () => void {
  peekListeners.add(listener)
  return () => {
    peekListeners.delete(listener)
  }
}

export function useHubQuickPeek(): HubQuickPeekRequest | null {
  return useSyncExternalStore(subscribeQuickPeek, getHubQuickPeek, getHubQuickPeek)
}

// --- Fine-grained Cross-View History Reporting ---

export const HUB_HISTORY_RECORD_EVENT = 'aexus:hub-history-record'

export function recordHubHistoryLocation(ref: HubEntityRef): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<HubEntityRef>(HUB_HISTORY_RECORD_EVENT, { detail: ref }))
}
