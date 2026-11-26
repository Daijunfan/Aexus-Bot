import { statSync } from 'node:fs'
import { join } from 'node:path'
import { APP_HOME } from '../shared/protocol'
import type { ViewState } from '../shared/view'
import { atomicJson, readJsonImmutable } from './atomic-file'
import { currentClientId } from './request-context'

type MessageLocation = Pick<ViewState, 'employee' | 'chatId' | 'channelId' | 'sourceId'> & { kind: 'messages' }
type MissionLocation = Pick<ViewState, 'planViewId'>
type LibraryLocation = Pick<ViewState, 'librarySection' | 'libraryHostId'>

const views = new Map<string, ViewState>()
const messageFile = join(APP_HOME, 'message-navigation.json')
const missionFile = join(APP_HOME, 'mission-navigation.json')
const libraryFile = join(APP_HOME, 'library-navigation.json')

type FileCache<T> = { mtimeMs: number; size: number; data: Record<string, T> }
const fileCaches = new Map<string, FileCache<any>>()

const emptyMap = () => ({})

function readCachedMap<T>(file: string, validate: (value: unknown) => value is Record<string, T>): Record<string, T> {
  try {
    const st = statSync(file)
    const hit = fileCaches.get(file)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return { ...hit.data }
    }
    const parsed = readJsonImmutable<Record<string, T>>(file, emptyMap, validate)
    fileCaches.set(file, { mtimeMs: st.mtimeMs, size: st.size, data: { ...parsed } })
    return { ...parsed }
  } catch {
    fileCaches.delete(file)
    return { ...readJsonImmutable<Record<string, T>>(file, emptyMap, validate) }
  }
}

function writeCachedMap<T>(file: string, next: Record<string, T>): void {
  atomicJson(file, next, true, 'background')
  try {
    const st = statSync(file)
    fileCaches.set(file, { mtimeMs: st.mtimeMs, size: st.size, data: { ...next } })
  } catch {
    fileCaches.delete(file)
  }
}

const isMissionMap = (value: unknown): value is Record<string, MissionLocation> =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (view: any) =>
      view &&
      typeof view === 'object' &&
      !Array.isArray(view) &&
      (view.planViewId === undefined || typeof view.planViewId === 'string'),
  )

const isLibraryMap = (value: unknown): value is Record<string, LibraryLocation> =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (view: any) =>
      view &&
      typeof view === 'object' &&
      !Array.isArray(view) &&
      (view.librarySection === undefined ||
        ['overview', 'files', 'search', 'reader', 'hosts'].includes(view.librarySection)) &&
      (view.libraryHostId === undefined || typeof view.libraryHostId === 'string'),
  )

const isMessageMap = (value: unknown): value is Record<string, MessageLocation> =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (view: any) =>
      view?.kind === 'messages' &&
      ['employee', 'chatId', 'channelId', 'sourceId'].every(
        (key) => view[key] === undefined || typeof view[key] === 'string',
      ),
  )

// Legacy extra fields in mission-navigation.json are ignored; saved database layout remains usable.
const missions = () => readCachedMap<MissionLocation>(missionFile, isMissionMap)
const libraries = () => readCachedMap<LibraryLocation>(libraryFile, isLibraryMap)
const messages = () => readCachedMap<MessageLocation>(messageFile, isMessageMap)

const listeners = new Set<(state: ViewState, clientId: string) => void>()

export const getView = (): ViewState => {
  const id = currentClientId() ?? 'desktop'
  const cached = views.get(id)
  if (cached) return cached
  const savedMission = missions()[id]
  return {
    ...(messages()[id] ?? { kind: 'messages' as const }),
    ...(savedMission?.planViewId ? { planViewId: savedMission.planViewId } : {}),
    librarySection: 'files',
    ...libraries()[id],
    missionNavigationOpen: false,
    planNavigationOpen: false,
    revision: 0,
  }
}

export const getMessagesView = (): Omit<ViewState, 'revision'> =>
  messages()[currentClientId() ?? 'desktop'] ?? { kind: 'messages' }

export function setView(next: Omit<ViewState, 'revision'>): ViewState {
  const id = currentClientId() ?? 'desktop'
  const before = getView()
  const value: ViewState = {
    shared: before.shared,
    librarySection: before.librarySection ?? 'files',
    libraryHostId: before.libraryHostId,
    planViewId: before.planViewId,
    missionNavigationOpen: before.missionNavigationOpen,
    planNavigationOpen: before.planNavigationOpen,
    ...next,
    revision: before.revision + 1,
  }
  if (next.kind !== before.kind) {
    value.missionNavigationOpen = false
    value.planNavigationOpen = false
  }
  value.missionNavigationOpen = false
  value.planNavigationOpen = false

  if (value.planViewId !== before.planViewId) {
    const saved = missions()
    if (saved[id]?.planViewId !== value.planViewId) {
      writeCachedMap(missionFile, { ...saved, [id]: { planViewId: value.planViewId } })
    }
  }
  if (
    value.kind === 'library' &&
    (value.librarySection !== before.librarySection || value.libraryHostId !== before.libraryHostId)
  ) {
    const saved = libraries()
    const nextSection = value.librarySection ?? 'files'
    if (saved[id]?.librarySection !== nextSection || saved[id]?.libraryHostId !== value.libraryHostId) {
      writeCachedMap(libraryFile, {
        ...saved,
        [id]: { librarySection: nextSection, libraryHostId: value.libraryHostId },
      })
    }
  }
  if (value.kind === 'messages') {
    const saved = messages()
    const prev = saved[id]
    if (
      !prev ||
      prev.kind !== 'messages' ||
      prev.employee !== value.employee ||
      prev.chatId !== value.chatId ||
      prev.channelId !== value.channelId ||
      prev.sourceId !== value.sourceId
    ) {
      saved[id] = {
        kind: 'messages',
        employee: value.employee,
        chatId: value.chatId,
        channelId: value.channelId,
        sourceId: value.sourceId,
      }
      writeCachedMap(messageFile, saved)
    }
  }
  views.set(id, value)
  for (const listener of listeners) listener(value, id)
  return value
}

export function onViewChange(listener: (state: ViewState, clientId: string) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
