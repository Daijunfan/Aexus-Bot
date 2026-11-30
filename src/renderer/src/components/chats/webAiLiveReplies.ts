import { useCallback, useSyncExternalStore } from 'react'

export function createLiveReplies() {
  const values = new Map<string, { text: string; sequence: number }>()
  const listeners = new Map<string, Set<() => void>>()
  const changed = new Set<string>()
  let version = 0
  let frame = 0
  const notify = (id: string) => {
    changed.add(id)
    version += 1
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      for (const id of changed) listeners.get(id)?.forEach((listener) => listener())
      changed.clear()
      listeners.get('')?.forEach((listener) => listener())
    })
  }
  return {
    read: (id: string) => values.get(id)?.text,
    version: () => version,
    put(id: string, text: string, sequence: number) {
      const previous = values.get(id)
      if (previous && previous.sequence > sequence) return false
      values.set(id, { text, sequence })
      if (previous?.text !== text) notify(id)
      return previous === undefined
    },
    clear(id: string) { if (values.delete(id)) notify(id) },
    subscribe(id: string, listener: () => void) {
      const handlers = listeners.get(id) ?? new Set()
      handlers.add(listener)
      listeners.set(id, handlers)
      return () => { handlers.delete(listener); if (!handlers.size) listeners.delete(id) }
    },
  }
}

export type LiveReplies = ReturnType<typeof createLiveReplies>

export function useLiveReplyText(replies: LiveReplies, roundId?: string) {
  const subscribe = useCallback((listen: () => void) => roundId ? replies.subscribe(roundId, listen) : () => {}, [replies, roundId])
  const read = useCallback(() => roundId ? replies.read(roundId) : undefined, [replies, roundId])
  return useSyncExternalStore(subscribe, read)
}

export function useLiveSearchVersion(replies: LiveReplies, searching: boolean) {
  const subscribe = useCallback((listen: () => void) => searching ? replies.subscribe('', listen) : () => {}, [replies, searching])
  return useSyncExternalStore(subscribe, searching ? replies.version : () => 0)
}
