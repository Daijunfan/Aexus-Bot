import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BoardTurn } from './useChatsBoard'

type History = Record<string, BoardTurn[]>
type RecordValue = { boardId: string; turn: BoardTurn }

// Keep completed replies out of the small localStorage quota. The Core can replay
// in-progress chunks by round ID, so only lifecycle changes need a durable write.
function needsWrite(previous: BoardTurn | undefined, turn: BoardTurn) {
  if (!previous) return true
  if (
    previous.winnerKey !== turn.winnerKey ||
    previous.wirePrompt !== turn.wirePrompt ||
    previous.turnKind !== turn.turnKind ||
    previous.quotedRef !== turn.quotedRef
  ) {
    return true
  }
  return turn.targetKeys.some(key => {
    const a = previous.results[key], b = turn.results[key]
    return !a || a.status !== b.status || a.runId !== b.runId || a.roundId !== b.roundId ||
      a.sentMessageId !== b.sentMessageId || a.replyMessageId !== b.replyMessageId ||
      (b.status !== 'streaming' && a !== b)
  })
}

export function useBoardHistory() {
  const [history, setHistory] = useState<History>({})
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const db = useRef<IDBDatabase | null>(null)
  const saved = useRef<History>({})
  useEffect(() => {
    let cancelled = false
    const open = indexedDB.open('aexus.chats-board-history', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('turns', { keyPath: 'turn.id' })
    const failed = () => {
      if (!cancelled) { setError('Board history storage is unavailable.'); setLoaded(true) }
    }
    open.onerror = failed
    open.onsuccess = () => {
      const connection = open.result
      if (cancelled) { connection.close(); return }
      db.current = connection
      const request = connection.transaction('turns').objectStore('turns').getAll()
      request.onerror = failed
      request.onsuccess = () => {
        if (cancelled) return
        const data: History = {}
        for (const { boardId, turn } of request.result as RecordValue[]) (data[boardId] ??= []).push(turn)
        for (const turns of Object.values(data)) turns.sort((a, b) => a.createdAt - b.createdAt)
        saved.current = data
        setHistory((prev) => {
          const prevBoardIds = Object.keys(prev)
          if (prevBoardIds.length === 0) return data
          const merged: History = { ...data }
          for (const boardId of prevBoardIds) {
            const incoming = prev[boardId] ?? []
            if (!incoming.length) continue
            const byId = new Map<string, BoardTurn>((merged[boardId] ?? []).map((t) => [t.id, t]))
            for (const turn of incoming) {
              const existing = byId.get(turn.id)
              if (!existing) {
                byId.set(turn.id, turn)
              } else {
                byId.set(turn.id, {
                  ...existing,
                  ...turn,
                  winnerKey: 'winnerKey' in turn ? turn.winnerKey : existing.winnerKey,
                  wirePrompt: turn.wirePrompt ?? existing.wirePrompt,
                  turnKind: turn.turnKind ?? existing.turnKind,
                  quotedRef: 'quotedRef' in turn ? turn.quotedRef : existing.quotedRef,
                })
              }
            }
            merged[boardId] = Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt)
          }
          return merged
        })
        setLoaded(true)
      }
    }
    return () => { cancelled = true; db.current?.close(); db.current = null }
  }, [])

  useLayoutEffect(() => {
    if (!loaded || !db.current || saved.current === history) return
    const previous = saved.current
    const updates: RecordValue[] = [], deleted: string[] = []
    for (const boardId of new Set([...Object.keys(previous), ...Object.keys(history)])) {
      if (previous[boardId] === history[boardId]) continue
      const old = new Map((previous[boardId] ?? []).map(turn => [turn.id, turn]))
      for (const turn of history[boardId] ?? []) {
        if (old.get(turn.id) !== turn && needsWrite(old.get(turn.id), turn)) updates.push({ boardId, turn })
        old.delete(turn.id)
      }
      deleted.push(...old.keys())
    }
    saved.current = history
    if (!updates.length && !deleted.length) return
    const tx = db.current.transaction('turns', 'readwrite')
    const store = tx.objectStore('turns')
    for (const id of deleted) store.delete(id)
    for (const record of updates) store.put(record)
    tx.onabort = () => { setError('Could not save the latest Board history.') }
    tx.commit()
  }, [history, loaded])

  const clearBoardHistory = useCallback(async (boardId:string) => {
    const turns=history[boardId] ?? []
    if (!turns.length) return
    const ids=new Set(turns.map(t=>t.id))
    if (db.current) {
      try {
        const tx=db.current.transaction('turns','readwrite')
        const committed=new Promise<void>((resolve,reject)=>{
          tx.oncomplete=()=>resolve()
          tx.onabort=()=>reject(tx.error || Error('Could not clear Board history.'))
        })
        for (const id of ids) tx.objectStore('turns').delete(id)
        tx.commit()
        await committed
      } catch {
        setError('Could not clear Board history.')
        return
      }
    }
    setHistory(prev=>({...prev,[boardId]:(prev[boardId]??[]).filter(turn=>!ids.has(turn.id))}))
  },[history])

  const deleteBoardTurn = useCallback(async (boardId: string, turnId: string) => {
    if (db.current) {
      try {
        const tx = db.current.transaction('turns', 'readwrite')
        const committed = new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error || Error('Could not delete Board turn.'))
        })
        tx.objectStore('turns').delete(turnId)
        tx.commit()
        await committed
      } catch {
        setError('Could not delete Board turn.')
        return
      }
    }
    setHistory((prev) => ({
      ...prev,
      [boardId]: (prev[boardId] ?? []).filter((turn) => turn.id !== turnId),
    }))
  }, [])

  return { history, setHistory, loaded, error, clearBoardHistory, deleteBoardTurn }
}
