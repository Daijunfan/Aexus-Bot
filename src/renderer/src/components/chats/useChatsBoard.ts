import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatGroupView, ChatHistory, ChatMessage } from '../../../../shared/chat-groups'
import type {
  ChatCharacterSummary,
  ChatProviderId,
  ChatStatusSnapshot,
  ChatsStreamEvent,
  ChatTransportMode,
} from '../../../../shared/chats'
import { api } from '../../api'

const STORAGE_KEY = 'aexus.chats-boards'

export type BoardDefinition = {
  id: string
  name: string
  targetKeys: string[]
  createdAt: number
}

type StoredBoardsState = {
  boards: BoardDefinition[]
  activeBoardId: string
}

export type BoardTargetKind = 'web' | 'bot'

export type BoardTarget = {
  key: string
  kind: BoardTargetKind
  id: string
  name: string
  vendorId: string
  vendorLabel: string
  accentColor: string
  model?: string
  transport?: ChatTransportMode
  character?: ChatCharacterSummary
  group?: ChatGroupView
}

export type BoardTargetStatus = 'idle' | 'sending' | 'streaming' | 'done' | 'error'

export type BoardTargetResult = {
  status: BoardTargetStatus
  text: string
  statusText?: string
  error?: string
  roundId?: string
  runId?: string
  latencyMs?: number
  sentAfterSequence?: number
  sentMessageId?: string
  updatedAt: number
}

export type BoardTurn = {
  id: string
  prompt: string
  createdAt: number
  targetKeys: string[]
  results: Record<string, BoardTargetResult>
}

const VENDOR_META: Record<string, { label: string; color: string }> = {
  chatgpt: { label: 'ChatGPT', color: '#10a37f' },
  claude: { label: 'Claude', color: '#d97757' },
  gemini: { label: 'Gemini', color: '#4285f4' },
  grok: { label: 'Grok', color: '#64748b' },
  deepseek: { label: 'DeepSeek', color: '#4d6bfe' },
  doubao: { label: 'Doubao', color: '#3b82f6' },
  qwen: { label: 'Qwen', color: '#6366f1' },
  kimi: { label: 'Kimi', color: '#0ea5e9' },
  perplexity: { label: 'Perplexity', color: '#20b2aa' },
  aistudio: { label: 'AI Studio', color: '#1a73e8' },
  fixture: { label: 'Fixture', color: '#8b5cf6' },
  dots: { label: 'Dot', color: '#8b5cf6' },
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function defaultBoard(): BoardDefinition {
  return {
    id: 'default-board',
    name: 'Default Board',
    targetKeys: [],
    createdAt: Date.now(),
  }
}

function loadStoredState(): StoredBoardsState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      const board = defaultBoard()
      return { boards: [board], activeBoardId: board.id }
    }
    const parsed = JSON.parse(raw) as Partial<StoredBoardsState> | null
    const boards = Array.isArray(parsed?.boards)
      ? parsed.boards.filter(
          (item): item is BoardDefinition =>
            Boolean(item) &&
            typeof item.id === 'string' &&
            item.id.length > 0 &&
            typeof item.name === 'string' &&
            Array.isArray(item.targetKeys),
        ).map((item) => ({
          id: item.id,
          name: item.name.trim() || 'Untitled Board',
          targetKeys: Array.from(new Set(item.targetKeys.filter((k): k is string => typeof k === 'string'))),
          createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
        }))
      : []
    if (boards.length === 0) {
      const board = defaultBoard()
      return { boards: [board], activeBoardId: board.id }
    }
    const activeBoardId =
      typeof parsed?.activeBoardId === 'string' && boards.some((b) => b.id === parsed.activeBoardId)
        ? parsed.activeBoardId
        : boards[0].id
    return { boards, activeBoardId }
  } catch {
    const board = defaultBoard()
    return { boards: [board], activeBoardId: board.id }
  }
}

function saveStoredState(state: StoredBoardsState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore quota / storage errors
  }
}

function isBotReplyMessage(msg: ChatMessage, groupId: string): boolean {
  if (msg.bot?.delivery) return false
  if (msg.bot?.remoteId) return true
  return msg.author.kind === 'agent' && msg.author.employeeId === groupId
}

export function useChatsBoard(
  active: boolean,
  status: ChatStatusSnapshot | null,
  groups: ChatGroupView[],
) {
  const [stored, setStored] = useState<StoredBoardsState>(loadStoredState)
  const [characters, setCharacters] = useState<ChatCharacterSummary[]>([])
  const [catalogLoaded, setCatalogLoaded] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [turnsByBoard, setTurnsByBoard] = useState<Record<string, BoardTurn[]>>({})

  const catalogReqRef = useRef(0)
  const activeRunsRef = useRef(new Map<string, { boardId: string; turnId: string; targetKeys: string[] }>())
  const macAxWaitersRef = useRef(new Map<string, () => void>())
  const macAxCancelledRef = useRef(new Set<string>())
  const turnsByBoardRef = useRef(turnsByBoard)
  turnsByBoardRef.current = turnsByBoard

  useEffect(() => {
    saveStoredState(stored)
  }, [stored])

  const loadCharacters = useCallback(async () => {
    const req = ++catalogReqRef.current
    try {
      const res = await api.call<{ characters: ChatCharacterSummary[] }>('chats.list')
      if (req !== catalogReqRef.current) return
      setCharacters(res.characters ?? [])
      setCatalogLoaded(true)
      setCatalogError('')
    } catch (cause) {
      if (req === catalogReqRef.current) {
        setCatalogError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [])

  useEffect(() => {
    if (active) void loadCharacters()
  }, [active, loadCharacters])

  const providerLookup = useMemo(() => {
    const map = new Map<ChatProviderId, { name: string; accentHex: string }>()
    for (const p of status?.providers ?? []) {
      map.set(p.id, { name: p.name, accentHex: p.accentHex })
    }
    return map
  }, [status?.providers])

  const webTargets = useMemo<BoardTarget[]>(() => {
    return characters.map((char) => {
      const pInfo = providerLookup.get(char.providerId)
      const fallback = VENDOR_META[char.providerId] ?? { label: char.providerId, color: '#6366f1' }
      return {
        key: `web:${char.id}`,
        kind: 'web',
        id: char.id,
        name: char.name,
        vendorId: char.providerId,
        vendorLabel: pInfo?.name ?? fallback.label,
        accentColor: char.color || pInfo?.accentHex || fallback.color,
        model: char.model,
        transport: char.transport,
        character: char,
      }
    })
  }, [characters, providerLookup])

  const botTargets = useMemo<BoardTarget[]>(() => {
    return groups
      .filter((g) => Boolean(g.bot))
      .map((group) => {
        const provider = group.bot!.provider
        const meta = VENDOR_META[provider] ?? { label: provider === 'dots' ? 'Dot' : 'Grok', color: '#64748b' }
        return {
          key: `bot:${group.id}`,
          kind: 'bot',
          id: group.id,
          name: group.name,
          vendorId: provider,
          vendorLabel: meta.label,
          accentColor: meta.color,
          group,
        }
      })
  }, [groups])

  const allTargets = useMemo<BoardTarget[]>(() => [...webTargets, ...botTargets], [webTargets, botTargets])

  const targetsByKey = useMemo(() => {
    const map = new Map<string, BoardTarget>()
    for (const t of allTargets) map.set(t.key, t)
    return map
  }, [allTargets])

  const activeBoard = useMemo(
    () => stored.boards.find((b) => b.id === stored.activeBoardId) ?? stored.boards[0],
    [stored],
  )

  const selectedTargets = useMemo(
    () =>
      activeBoard.targetKeys
        .map((key) => targetsByKey.get(key))
        .filter((t): t is BoardTarget => Boolean(t)),
    [activeBoard.targetKeys, targetsByKey],
  )

  const activeTurns = useMemo(
    () => turnsByBoard[activeBoard.id] ?? [],
    [turnsByBoard, activeBoard.id],
  )

  const isStreaming = useMemo(
    () =>
      activeTurns.some((turn) =>
        Object.values(turn.results).some((r) => r.status === 'sending' || r.status === 'streaming'),
      ),
    [activeTurns],
  )

  const updateTurnResult = useCallback(
    (boardId: string, turnId: string, targetKey: string, updater: (prev: BoardTargetResult | undefined) => BoardTargetResult) => {
      setTurnsByBoard((prev) => {
        const boardTurns = prev[boardId]
        if (!boardTurns) return prev
        const idx = boardTurns.findIndex((t) => t.id === turnId)
        if (idx === -1) return prev
        const turn = boardTurns[idx]
        const nextResult = updater(turn.results[targetKey])
        const nextTurns = boardTurns.slice()
        nextTurns[idx] = {
          ...turn,
          results: { ...turn.results, [targetKey]: nextResult },
        }
        return { ...prev, [boardId]: nextTurns }
      })
    },
    [],
  )

  const refreshBotReplies = useCallback(async (groupId: string) => {
    const targetKey = `bot:${groupId}`
    // Find any pending turn for this bot group across all boards
    const pending: Array<{ boardId: string; turnId: string; sentAfterSequence: number; sentMessageId?: string }> = []
    for (const [boardId, turns] of Object.entries(turnsByBoardRef.current)) {
      for (const turn of turns) {
        const res = turn.results[targetKey]
        if (res && (res.status === 'sending' || res.status === 'streaming')) {
          pending.push({
            boardId,
            turnId: turn.id,
            sentAfterSequence: res.sentAfterSequence ?? 0,
            sentMessageId: res.sentMessageId,
          })
        }
      }
    }
    if (pending.length === 0) return

    try {
      const history = await api.call<ChatHistory>('chat.history', { id: groupId, limit: 15 })
      const messages = history.messages ?? []
      for (const item of pending) {
        // Check if delivery failed on the sent message
        if (item.sentMessageId) {
          const sent = messages.find((m) => m.id === item.sentMessageId)
          if (sent?.bot?.delivery === 'rejected') {
            updateTurnResult(item.boardId, item.turnId, targetKey, (prev) => ({
              status: 'error',
              text: prev?.text ?? '',
              error: sent.bot?.error || sent.bot?.failure?.message || 'Bot delivery rejected',
              sentAfterSequence: item.sentAfterSequence,
              sentMessageId: item.sentMessageId,
              updatedAt: Date.now(),
            }))
            continue
          }
        }

        // Look for bot reply after sentAfterSequence
        const reply = [...messages]
          .reverse()
          .find(
            (m) =>
              m.sequence > item.sentAfterSequence &&
              (isBotReplyMessage(m, groupId) || (m.author.kind !== 'operator' && Boolean(m.text?.trim()))),
          )
        if (reply) {
          updateTurnResult(item.boardId, item.turnId, targetKey, (prev) => ({
            status: 'done',
            text: reply.text || prev?.text || '',
            statusText: undefined,
            error: undefined,
            sentAfterSequence: item.sentAfterSequence,
            sentMessageId: item.sentMessageId,
            updatedAt: Date.now(),
          }))
        }
      }
    } catch {
      // Ignore transient history fetch errors
    }
  }, [updateTurnResult])

  // Subscribe to live Web AI stream events and Dot & Grok chat:changed events
  useEffect(() => {
    return api.onEvent((event) => {
      if (event.channel === 'chats:stream') {
        const stream = event.payload as ChatsStreamEvent
        if (stream.event === 'complete') {
          const runInfo = activeRunsRef.current.get(stream.runId)
          activeRunsRef.current.delete(stream.runId)
          const waiter = macAxWaitersRef.current.get(stream.runId)
          if (waiter) {
            macAxWaitersRef.current.delete(stream.runId)
            waiter()
          }
          if (runInfo) {
            setTurnsByBoard((prev) => {
              const boardTurns = prev[runInfo.boardId]
              if (!boardTurns) return prev
              const idx = boardTurns.findIndex((t) => t.id === runInfo.turnId)
              if (idx === -1) return prev
              const turn = boardTurns[idx]
              let changed = false
              const nextResults = { ...turn.results }
              for (const tk of runInfo.targetKeys) {
                const cur = nextResults[tk]
                if (!cur) continue
                if (cur.status === 'sending' || cur.status === 'streaming') {
                  changed = true
                  nextResults[tk] = stream.aborted
                    ? { ...cur, status: 'error', statusText: undefined, error: cur.error || 'Stopped', updatedAt: Date.now() }
                    : { ...cur, status: 'done', statusText: undefined, updatedAt: Date.now() }
                }
              }
              if (!changed) return prev
              const nextTurns = boardTurns.slice()
              nextTurns[idx] = { ...turn, results: nextResults }
              return { ...prev, [runInfo.boardId]: nextTurns }
            })
          }
          if (active) void loadCharacters()
          return
        }

        const targetKey = `web:${stream.characterId}`
        setTurnsByBoard((prev) => {
          // Find matching board + turn by roundId or runId or active status
          let matchedBoardId: string | null = null
          let matchedTurnIdx = -1

          const runInfo = activeRunsRef.current.get(stream.runId)
          if (runInfo) {
            const turns = prev[runInfo.boardId]
            if (turns) {
              const idx = turns.findIndex((t) => t.id === runInfo.turnId)
              if (idx !== -1 && turns[idx].results[targetKey]) {
                matchedBoardId = runInfo.boardId
                matchedTurnIdx = idx
              }
            }
          }

          if (matchedBoardId === null) {
            outer: for (const [boardId, turns] of Object.entries(prev)) {
              for (let i = turns.length - 1; i >= 0; i--) {
                const res = turns[i].results[targetKey]
                if (!res) continue
                if (
                  res.roundId === stream.roundId ||
                  res.runId === stream.runId ||
                  res.status === 'sending' ||
                  res.status === 'streaming'
                ) {
                  matchedBoardId = boardId
                  matchedTurnIdx = i
                  break outer
                }
              }
            }
          }

          if (matchedBoardId === null || matchedTurnIdx === -1) return prev
          const boardTurns = prev[matchedBoardId]
          const turn = boardTurns[matchedTurnIdx]
          const cur = turn.results[targetKey]
          if (!cur) return prev
          if (cur.status === 'done' || cur.status === 'error') {
            // Only ignore if it's the same round already finalized
            if (cur.roundId === stream.roundId) return prev
          }

          let next: BoardTargetResult
          switch (stream.event) {
            case 'start':
              next = {
                ...cur,
                status: 'streaming',
                statusText: 'Starting…',
                roundId: stream.roundId,
                runId: stream.runId,
                error: undefined,
                updatedAt: Date.now(),
              }
              break
            case 'status':
              next = {
                ...cur,
                status: 'streaming',
                statusText: stream.phase,
                roundId: stream.roundId,
                runId: stream.runId,
                updatedAt: Date.now(),
              }
              break
            case 'chunk':
              next = {
                ...cur,
                status: 'streaming',
                text: stream.fullText,
                statusText: undefined,
                roundId: stream.roundId,
                runId: stream.runId,
                updatedAt: Date.now(),
              }
              break
            case 'done':
              next = {
                ...cur,
                status: 'done',
                text: stream.fullText,
                statusText: undefined,
                error: undefined,
                roundId: stream.roundId,
                runId: stream.runId,
                latencyMs: stream.latencyMs,
                updatedAt: Date.now(),
              }
              break
            case 'error':
              next = {
                ...cur,
                status: 'error',
                statusText: undefined,
                error: stream.error,
                roundId: stream.roundId,
                runId: stream.runId,
                updatedAt: Date.now(),
              }
              break
          }

          const nextTurns = boardTurns.slice()
          nextTurns[matchedTurnIdx] = {
            ...turn,
            results: { ...turn.results, [targetKey]: next },
          }
          return { ...prev, [matchedBoardId]: nextTurns }
        })
      } else if (event.channel === 'chat:changed') {
        const groupId = event.payload?.id as string | undefined
        if (groupId) void refreshBotReplies(groupId)
      } else if (event.channel === 'chats:changed') {
        if (active) void loadCharacters()
      } else if (event.channel === 'client:connected') {
        if (active) void loadCharacters()
      }
    })
  }, [active, loadCharacters, refreshBotReplies])

  const dispatchTargets = useCallback(
    async (boardId: string, turnId: string, targets: BoardTarget[], prompt: string) => {
      const webNormal = targets.filter((t) => t.kind === 'web' && t.transport !== 'mac_ax')
      const webMacAx = targets.filter((t) => t.kind === 'web' && t.transport === 'mac_ax')
      const bots = targets.filter((t) => t.kind === 'bot')

      // 1. Non-mac_ax Web AI targets in one parallel chats.send call
      const normalPromise = (async () => {
        if (webNormal.length === 0) return
        try {
          const res = await api.call<{ runId: string; roundIds: Record<string, string> }>('chats.send', {
            characterIds: webNormal.map((t) => t.id),
            prompt,
            async: true,
          })
          activeRunsRef.current.set(res.runId, {
            boardId,
            turnId,
            targetKeys: webNormal.map((t) => t.key),
          })
          for (const t of webNormal) {
            const roundId = res.roundIds?.[t.id]
            updateTurnResult(boardId, turnId, t.key, (prev) => ({
              status: prev?.status === 'done' || prev?.status === 'error' ? prev.status : 'streaming',
              text: prev?.text ?? '',
              statusText: prev?.text ? undefined : prev?.statusText ?? 'Sending…',
              roundId: roundId ?? prev?.roundId,
              runId: res.runId,
              updatedAt: Date.now(),
            }))
          }
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause)
          for (const t of webNormal) {
            updateTurnResult(boardId, turnId, t.key, (prev) => ({
              status: 'error',
              text: prev?.text ?? '',
              error: message,
              updatedAt: Date.now(),
            }))
          }
        }
      })()

      // 2. mac_ax Web AI targets sequentially (relay-engine rejects >1 mac_ax at once)
      const macAxPromise = (async () => {
        if (webMacAx.length === 0) return
        const queueKey = `${boardId}:${turnId}`
        macAxCancelledRef.current.delete(queueKey)
        for (const t of webMacAx) {
          if (macAxCancelledRef.current.has(queueKey)) {
            updateTurnResult(boardId, turnId, t.key, (prev) => ({
              status: 'error',
              text: prev?.text ?? '',
              error: 'Stopped',
              updatedAt: Date.now(),
            }))
            continue
          }
          try {
            const res = await api.call<{ runId: string; roundIds: Record<string, string> }>('chats.send', {
              characterIds: [t.id],
              prompt,
              async: true,
            })
            activeRunsRef.current.set(res.runId, {
              boardId,
              turnId,
              targetKeys: [t.key],
            })
            const roundId = res.roundIds?.[t.id]
            updateTurnResult(boardId, turnId, t.key, (prev) => ({
              status: prev?.status === 'done' || prev?.status === 'error' ? prev.status : 'streaming',
              text: prev?.text ?? '',
              statusText: prev?.text ? undefined : 'Sending (Mac AX)…',
              roundId: roundId ?? prev?.roundId,
              runId: res.runId,
              updatedAt: Date.now(),
            }))
            // Wait for this mac_ax run to finish before starting the next
            await new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                macAxWaitersRef.current.delete(res.runId)
                resolve()
              }, 120_000)
              macAxWaitersRef.current.set(res.runId, () => {
                clearTimeout(timer)
                resolve()
              })
            })
          } catch (cause) {
            const message = cause instanceof Error ? cause.message : String(cause)
            updateTurnResult(boardId, turnId, t.key, (prev) => ({
              status: 'error',
              text: prev?.text ?? '',
              error: message,
              updatedAt: Date.now(),
            }))
          }
        }
        macAxCancelledRef.current.delete(queueKey)
      })()

      // 3. Dot & Grok targets concurrently via chat.send
      const botsPromise = Promise.allSettled(
        bots.map(async (t) => {
          try {
            const sent = await api.call<ChatMessage>('chat.send', { id: t.id, text: prompt })
            updateTurnResult(boardId, turnId, t.key, (prev) => ({
              status: prev?.status === 'done' ? 'done' : 'streaming',
              text: prev?.text ?? '',
              statusText: prev?.status === 'done' ? undefined : 'Waiting for reply…',
              sentAfterSequence: sent?.sequence ?? 0,
              sentMessageId: sent?.id,
              updatedAt: Date.now(),
            }))
          } catch (cause) {
            const message = cause instanceof Error ? cause.message : String(cause)
            updateTurnResult(boardId, turnId, t.key, (prev) => ({
              status: 'error',
              text: prev?.text ?? '',
              error: message,
              updatedAt: Date.now(),
            }))
          }
        }),
      )

      await Promise.allSettled([normalPromise, macAxPromise, botsPromise])
    },
    [updateTurnResult],
  )

  const sendPrompt = useCallback(
    async (rawPrompt: string) => {
      const prompt = rawPrompt.trim()
      if (!prompt || selectedTargets.length === 0) return
      const boardId = activeBoard.id
      const turnId = makeId('turn')
      const now = Date.now()
      const initialResults: Record<string, BoardTargetResult> = {}
      for (const t of selectedTargets) {
        initialResults[t.key] = {
          status: 'sending',
          text: '',
          statusText: 'Sending…',
          updatedAt: now,
        }
      }
      const turn: BoardTurn = {
        id: turnId,
        prompt,
        createdAt: now,
        targetKeys: selectedTargets.map((t) => t.key),
        results: initialResults,
      }
      setTurnsByBoard((prev) => ({
        ...prev,
        [boardId]: [...(prev[boardId] ?? []), turn],
      }))
      await dispatchTargets(boardId, turnId, selectedTargets, prompt)
    },
    [activeBoard.id, dispatchTargets, selectedTargets],
  )

  const retryTarget = useCallback(
    async (targetKey: string, prompt: string, turnId?: string) => {
      const target = targetsByKey.get(targetKey)
      const trimmed = prompt.trim()
      if (!target || !trimmed) return
      const boardId = activeBoard.id
      const now = Date.now()
      const resolvedTurnId = turnId ?? makeId('turn')

      if (turnId) {
        updateTurnResult(boardId, turnId, targetKey, () => ({
          status: 'sending',
          text: '',
          statusText: 'Retrying…',
          error: undefined,
          updatedAt: now,
        }))
      } else {
        const turn: BoardTurn = {
          id: resolvedTurnId,
          prompt: trimmed,
          createdAt: now,
          targetKeys: [targetKey],
          results: {
            [targetKey]: {
              status: 'sending',
              text: '',
              statusText: 'Retrying…',
              updatedAt: now,
            },
          },
        }
        setTurnsByBoard((prev) => ({
          ...prev,
          [boardId]: [...(prev[boardId] ?? []), turn],
        }))
      }

      await dispatchTargets(boardId, resolvedTurnId, [target], trimmed)
    },
    [activeBoard.id, dispatchTargets, targetsByKey, updateTurnResult],
  )

  const stopAll = useCallback(async () => {
    const boardId = activeBoard.id
    const runsToStop: string[] = []
    for (const [runId, info] of activeRunsRef.current.entries()) {
      if (info.boardId === boardId) {
        runsToStop.push(runId)
        macAxCancelledRef.current.add(`${info.boardId}:${info.turnId}`)
        const waiter = macAxWaitersRef.current.get(runId)
        if (waiter) {
          macAxWaitersRef.current.delete(runId)
          waiter()
        }
      }
    }

    await Promise.allSettled(runsToStop.map((runId) => api.call('chats.stop', { runId })))

    setTurnsByBoard((prev) => {
      const boardTurns = prev[boardId]
      if (!boardTurns) return prev
      let changed = false
      const nextTurns = boardTurns.map((turn) => {
        let turnChanged = false
        const nextResults = { ...turn.results }
        for (const [tk, res] of Object.entries(nextResults)) {
          if (res.status === 'sending' || res.status === 'streaming') {
            turnChanged = true
            changed = true
            nextResults[tk] = {
              ...res,
              status: res.text ? 'done' : 'error',
              statusText: undefined,
              error: res.text ? undefined : 'Stopped',
              updatedAt: Date.now(),
            }
          }
        }
        return turnChanged ? { ...turn, results: nextResults } : turn
      })
      return changed ? { ...prev, [boardId]: nextTurns } : prev
    })
  }, [activeBoard.id])

  const createBoard = useCallback((name?: string) => {
    const id = makeId('board')
    setStored((prev) => {
      const boardName = name?.trim() || `Board ${prev.boards.length + 1}`
      const nextBoard: BoardDefinition = {
        id,
        name: boardName,
        targetKeys: [],
        createdAt: Date.now(),
      }
      return {
        boards: [...prev.boards, nextBoard],
        activeBoardId: id,
      }
    })
    return id
  }, [])

  const renameBoard = useCallback((id: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    setStored((prev) => ({
      ...prev,
      boards: prev.boards.map((b) => (b.id === id ? { ...b, name: trimmed } : b)),
    }))
  }, [])

  const deleteBoard = useCallback((id: string) => {
    setStored((prev) => {
      const remaining = prev.boards.filter((b) => b.id !== id)
      if (remaining.length === 0) {
        const fresh = defaultBoard()
        return { boards: [fresh], activeBoardId: fresh.id }
      }
      const activeBoardId = prev.activeBoardId === id ? remaining[0].id : prev.activeBoardId
      return { boards: remaining, activeBoardId }
    })
    setTurnsByBoard((prev) => {
      if (!(id in prev)) return prev
      const { [id]: _removed, ...rest } = prev
      return rest
    })
  }, [])

  const selectBoard = useCallback((id: string) => {
    setStored((prev) => (prev.boards.some((b) => b.id === id) ? { ...prev, activeBoardId: id } : prev))
  }, [])

  const toggleTarget = useCallback((targetKey: string) => {
    setStored((prev) => ({
      ...prev,
      boards: prev.boards.map((b) => {
        if (b.id !== prev.activeBoardId) return b
        const exists = b.targetKeys.includes(targetKey)
        return {
          ...b,
          targetKeys: exists ? b.targetKeys.filter((k) => k !== targetKey) : [...b.targetKeys, targetKey],
        }
      }),
    }))
  }, [])

  const selectAllTargets = useCallback(
    (kind?: BoardTargetKind) => {
      const keysToAdd = (kind ? allTargets.filter((t) => t.kind === kind) : allTargets).map((t) => t.key)
      setStored((prev) => ({
        ...prev,
        boards: prev.boards.map((b) => {
          if (b.id !== prev.activeBoardId) return b
          return { ...b, targetKeys: Array.from(new Set([...b.targetKeys, ...keysToAdd])) }
        }),
      }))
    },
    [allTargets],
  )

  const clearTargets = useCallback((kind?: BoardTargetKind) => {
    setStored((prev) => ({
      ...prev,
      boards: prev.boards.map((b) => {
        if (b.id !== prev.activeBoardId) return b
        return {
          ...b,
          targetKeys: kind ? b.targetKeys.filter((k) => !k.startsWith(`${kind}:`)) : [],
        }
      }),
    }))
  }, [])

  const clearTurns = useCallback(() => {
    setTurnsByBoard((prev) => {
      if (!prev[activeBoard.id]?.length) return prev
      return { ...prev, [activeBoard.id]: [] }
    })
  }, [activeBoard.id])

  return {
    boards: stored.boards,
    activeBoard,
    webTargets,
    botTargets,
    allTargets,
    selectedTargets,
    activeTurns,
    isStreaming,
    catalogLoaded,
    catalogError,
    loadCharacters,
    createBoard,
    renameBoard,
    deleteBoard,
    selectBoard,
    toggleTarget,
    selectAllTargets,
    clearTargets,
    sendPrompt,
    retryTarget,
    stopAll,
    clearTurns,
  }
}
