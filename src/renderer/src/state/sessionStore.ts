import { useSyncExternalStore } from 'react'
import type { Session } from '../../../shared/types'
import { retainEqual } from '../snapshot'

type Listener = () => void

/**
 * Granular external session store backed by `useSyncExternalStore`.
 *
 * Isolates high-frequency streaming transcript (`items`) updates per sessionId/cardId
 * so that streaming output from active Agents never forces the root `App` tree or
 * unrelated panels/views to re-render on every token chunk.
 */
export class SessionExternalStore {
  private summaries: Session[] = []
  private byId = new Map<string, Session>()
  private byCardId = new Map<string, Session>()
  private fullById = new Map<string, Session>()

  private summaryListeners = new Set<Listener>()
  private sessionListeners = new Map<string, Set<Listener>>()
  private cardListeners = new Map<string, Set<Listener>>()

  private notifySummary() {
    for (const listener of this.summaryListeners) listener()
  }

  private notifySession(sessionId: string, cardId?: string) {
    const set = this.sessionListeners.get(sessionId)
    if (set) for (const listener of set) listener()
    if (cardId) {
      const cset = this.cardListeners.get(cardId)
      if (cset) for (const listener of cset) listener()
    }
  }

  private stripItems(session: Session): Session {
    if (!session.items?.length) return session
    return { ...session, items: [] }
  }

  private rebuildIndexes() {
    this.byId.clear()
    this.byCardId.clear()
    for (const item of this.summaries) {
      this.byId.set(item.id, item)
      this.byCardId.set(item.cardId ?? item.id, item)
    }
  }

  /** Replace the full list of live session summaries (typically from `session.list({ live: true, summary: true })`). */
  setSummaries(incoming: Session[], viewedSessionId?: string | null, viewedSnapshot?: Session): void {
    const prevById = this.byId
    const changedKeys = new Set<string>()
    const nextSummaries = incoming.map((raw) => {
      const prev = prevById.get(raw.id)
      const summary = this.stripItems(raw)
      const retained = retainEqual(prev, summary)
      if (retained !== prev) changedKeys.add(raw.id)
      // Keep full snapshot synchronized if one is tracked for this session.
      const existingFull = this.fullById.get(raw.id)
      if (raw.id === viewedSessionId && viewedSnapshot?.id === raw.id) {
        const nextFull = retainEqual(existingFull, viewedSnapshot)
        if (nextFull !== existingFull) {
          this.fullById.set(raw.id, nextFull)
          changedKeys.add(raw.id)
        }
      } else if (existingFull) {
        const mergedFull = retainEqual(existingFull, { ...retained, items: existingFull.items })
        if (mergedFull !== existingFull) {
          this.fullById.set(raw.id, mergedFull)
          changedKeys.add(raw.id)
        }
      }
      return retained
    })

    const nextIds = new Set(nextSummaries.map((s) => s.id))
    const removedCards: Array<{ id: string; cardId: string }> = []
    for (const prev of this.summaries) {
      if (!nextIds.has(prev.id)) {
        this.fullById.delete(prev.id)
        removedCards.push({ id: prev.id, cardId: prev.cardId ?? prev.id })
      }
    }

    const retainedList = retainEqual(this.summaries, nextSummaries)
    const listChanged = retainedList !== this.summaries
    if (listChanged) {
      this.summaries = retainedList
      this.rebuildIndexes()
      this.notifySummary()
    }
    for (const id of changedKeys) {
      const item = this.byId.get(id)
      this.notifySession(id, item?.cardId ?? id)
    }
    for (const rem of removedCards) {
      this.notifySession(rem.id, rem.cardId)
    }
  }

  /** Apply an incremental summary patch from `session:patch`. */
  applySummaryPatch(payload: { sessionId?: string; cardId?: string; closed?: boolean; summary?: Session }): void {
    const sid = payload.sessionId
    if (!sid) return
    if (payload.closed) {
      const existing = this.byId.get(sid)
      if (!existing && !this.fullById.has(sid)) return
      const cardId = existing?.cardId ?? payload.cardId ?? sid
      this.fullById.delete(sid)
      this.summaries = this.summaries.filter((item) => item.id !== sid)
      this.rebuildIndexes()
      this.notifySummary()
      this.notifySession(sid, cardId)
      return
    }
    if (!payload.summary) return
    const summary = this.stripItems(payload.summary)
    const prev = this.byId.get(sid)
    const retained = retainEqual(prev, summary)
    let summaryChanged = false
    if (!prev) {
      this.summaries = [...this.summaries, retained]
      this.rebuildIndexes()
      summaryChanged = true
    } else if (retained !== prev) {
      this.summaries = this.summaries.map((item) => (item.id === sid ? retained : item))
      this.rebuildIndexes()
      summaryChanged = true
    }
    let fullChanged = false
    const existingFull = this.fullById.get(sid)
    if (existingFull) {
      const mergedFull = retainEqual(existingFull, { ...retained, items: existingFull.items })
      if (mergedFull !== existingFull) {
        this.fullById.set(sid, mergedFull)
        fullChanged = true
      }
    }
    if (summaryChanged) this.notifySummary()
    if (summaryChanged || fullChanged) this.notifySession(sid, retained.cardId ?? sid)
  }

  /**
   * Apply a full session transcript snapshot (e.g. while an Agent is streaming tokens).
   * ONLY notifies subscribers of this exact sessionId / cardId unless summary metadata also changed!
   */
  applyFullSnapshot(snapshot: Session): void {
    const sid = snapshot.id
    const cardId = snapshot.cardId ?? sid
    const prevFull = this.fullById.get(sid)
    const nextFull = retainEqual(prevFull, snapshot)
    const fullChanged = nextFull !== prevFull
    if (fullChanged) this.fullById.set(sid, nextFull)

    const summary = this.stripItems(snapshot)
    const prevSummary = this.byId.get(sid)
    const nextSummary = retainEqual(prevSummary, summary)
    let summaryChanged = false
    if (!prevSummary) {
      this.summaries = [...this.summaries, nextSummary]
      this.rebuildIndexes()
      summaryChanged = true
    } else if (nextSummary !== prevSummary) {
      this.summaries = this.summaries.map((item) => (item.id === sid ? nextSummary : item))
      this.rebuildIndexes()
      summaryChanged = true
    }

    if (summaryChanged) this.notifySummary()
    if (fullChanged || summaryChanged) this.notifySession(sid, cardId)
  }

  /** Release retained full transcript items for sessions no longer actively viewed. */
  pruneFullSnapshotsExcept(activeSessionId: string | null): void {
    for (const sid of [...this.fullById.keys()]) {
      if (sid !== activeSessionId) this.fullById.delete(sid)
    }
  }

  getSummaryList = (): Session[] => this.summaries

  getById = (sessionId: string | undefined): Session | undefined => {
    if (!sessionId) return undefined
    return this.fullById.get(sessionId) ?? this.byId.get(sessionId)
  }

  getByCardId = (cardId: string | undefined): Session | undefined => {
    if (!cardId) return undefined
    const summary = this.byCardId.get(cardId)
    if (!summary) return undefined
    return this.fullById.get(summary.id) ?? summary
  }

  subscribeSummaries = (listener: Listener): (() => void) => {
    this.summaryListeners.add(listener)
    return () => {
      this.summaryListeners.delete(listener)
    }
  }

  subscribeSession = (sessionId: string | undefined, listener: Listener): (() => void) => {
    if (!sessionId) return () => {}
    let set = this.sessionListeners.get(sessionId)
    if (!set) {
      set = new Set()
      this.sessionListeners.set(sessionId, set)
    }
    set.add(listener)
    return () => {
      set!.delete(listener)
      if (set!.size === 0) this.sessionListeners.delete(sessionId)
    }
  }

  subscribeCard = (cardId: string | undefined, listener: Listener): (() => void) => {
    if (!cardId) return () => {}
    let set = this.cardListeners.get(cardId)
    if (!set) {
      set = new Set()
      this.cardListeners.set(cardId, set)
    }
    set.add(listener)
    return () => {
      set!.delete(listener)
      if (set!.size === 0) this.cardListeners.delete(cardId)
    }
  }

  reset(): void {
    this.summaries = []
    this.byId.clear()
    this.byCardId.clear()
    this.fullById.clear()
    this.notifySummary()
  }
}

export const sessionStore = new SessionExternalStore()

export function useSessionSummaries(): Session[] {
  return useSyncExternalStore(sessionStore.subscribeSummaries, sessionStore.getSummaryList, sessionStore.getSummaryList)
}

export function useSessionById(sessionId: string | undefined): Session | undefined {
  return useSyncExternalStore(
    (listener) => sessionStore.subscribeSession(sessionId, listener),
    () => sessionStore.getById(sessionId),
    () => sessionStore.getById(sessionId),
  )
}

export function useSessionByCardId(cardId: string | undefined): Session | undefined {
  return useSyncExternalStore(
    (listener) => sessionStore.subscribeCard(cardId, listener),
    () => sessionStore.getByCardId(cardId),
    () => sessionStore.getByCardId(cardId),
  )
}
