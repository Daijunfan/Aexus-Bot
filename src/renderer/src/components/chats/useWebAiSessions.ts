import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatCharacter, ChatCharacterSummary, ChatRound, ChatsStreamEvent, WebAiChatGroupView } from '../../../../shared/chats'
import { api } from '../../api'
import { retainEqual } from '../../snapshot'
import { createLiveReplies } from './webAiLiveReplies'

type LiveRound = { patch: Partial<ChatRound>; sequence: number }
type Transcript = { saved?: ChatCharacter; live: Record<string, LiveRound> }
type FollowSnapshot = { active: boolean; character?: ChatCharacter; events: ChatsStreamEvent[] }
type RoundMetaSnapshot = {
  thinkingText?: string
  researchSig?: string
  actionsSig?: string
  toolsSig?: string
  citationsSig?: string
  imageGenSig?: string
}
const EMPTY_CHARACTERS: ChatCharacterSummary[] = []
const EMPTY_GROUPS: WebAiChatGroupView[] = []

function diffAndRecordStreamMeta(
  cache: Map<string, RoundMetaSnapshot>,
  stream: Exclude<ChatsStreamEvent, { event: 'complete' }>,
): boolean {
  const prev = cache.get(stream.roundId)
  const next: RoundMetaSnapshot = prev ? { ...prev } : {}
  let changed = false

  if ('thinkingText' in stream && typeof (stream as { thinkingText?: unknown }).thinkingText === 'string') {
    const val = (stream as { thinkingText: string }).thinkingText
    if (val !== next.thinkingText) {
      next.thinkingText = val
      changed = true
    }
  }
  if ('researchState' in stream && (stream as { researchState?: unknown }).researchState !== undefined) {
    const sig = JSON.stringify((stream as { researchState?: unknown }).researchState)
    if (sig !== next.researchSig) {
      next.researchSig = sig
      changed = true
    }
  }
  if ('interactiveActions' in stream && Array.isArray((stream as { interactiveActions?: unknown }).interactiveActions)) {
    const sig = JSON.stringify((stream as { interactiveActions?: unknown }).interactiveActions)
    if (sig !== next.actionsSig) {
      next.actionsSig = sig
      changed = true
    }
  }
  if ('toolCalls' in stream && Array.isArray((stream as { toolCalls?: unknown }).toolCalls)) {
    const sig = JSON.stringify((stream as { toolCalls?: unknown }).toolCalls)
    if (sig !== next.toolsSig) {
      next.toolsSig = sig
      changed = true
    }
  }
  if ('citations' in stream && Array.isArray((stream as { citations?: unknown }).citations)) {
    const sig = JSON.stringify((stream as { citations?: unknown }).citations)
    if (sig !== next.citationsSig) {
      next.citationsSig = sig
      changed = true
    }
  }
  if ('imageGen' in stream && (stream as { imageGen?: unknown }).imageGen !== undefined) {
    const sig = JSON.stringify((stream as { imageGen?: unknown }).imageGen)
    if (sig !== next.imageGenSig) {
      next.imageGenSig = sig
      changed = true
    }
  }

  if (changed) cache.set(stream.roundId, next)
  return changed
}

function applyStream(transcript: Transcript, event: Exclude<ChatsStreamEvent, { event: 'complete' }>, sequence: number, streamedText?: string): Transcript {
  const current = transcript.live[event.roundId]
  if (!current) {
    const persisted = transcript.saved?.rounds.find((round) => round.id === event.roundId)
    if (persisted && persisted.status !== 'streaming' && event.event !== 'start' && event.event !== 'status') return transcript
  }
  if ((current?.patch.status === 'done' || current?.patch.status === 'error') && event.event !== 'start' && event.event !== 'status') {
    return transcript
  }
  const extraThinking = 'thinkingText' in event && typeof (event as { thinkingText?: unknown }).thinkingText === 'string'
    ? (event as { thinkingText?: string }).thinkingText
    : undefined
  const extraResearch = 'researchState' in event
    ? (event as { researchState?: ChatRound['researchState'] }).researchState
    : undefined
  const extraImageGen = 'imageGen' in event
    ? (event as { imageGen?: ChatRound['imageGen'] }).imageGen
    : undefined
  const extraToolCalls = 'toolCalls' in event && Array.isArray((event as { toolCalls?: unknown }).toolCalls)
    ? (event as { toolCalls?: ChatRound['toolCalls'] }).toolCalls
    : undefined
  const extraCitations = 'citations' in event && Array.isArray((event as { citations?: unknown }).citations)
    ? (event as { citations?: ChatRound['citations'] }).citations
    : undefined
  const extraInteractiveActions =
    'interactiveActions' in event && Array.isArray((event as { interactiveActions?: unknown }).interactiveActions)
      ? (event as { interactiveActions?: ChatRound['interactiveActions'] }).interactiveActions
      : undefined
  const extraNativeSelections =
    'nativeSelections' in event && Array.isArray((event as { nativeSelections?: unknown }).nativeSelections)
      ? (event as { nativeSelections?: ChatRound['nativeSelections'] }).nativeSelections
      : undefined
  const extraReplyDocuments =
    'replyDocuments' in event && Array.isArray((event as { replyDocuments?: unknown }).replyDocuments)
      ? (event as { replyDocuments?: ChatRound['replyDocuments'] }).replyDocuments
      : undefined
  const extraFields: Partial<ChatRound> = {
    ...(extraThinking !== undefined ? { thinkingText: extraThinking } : {}),
    ...(extraResearch !== undefined ? { researchState: extraResearch } : {}),
    ...(extraImageGen !== undefined ? { imageGen: extraImageGen } : {}),
    ...(extraInteractiveActions !== undefined ? { interactiveActions: extraInteractiveActions } : {}),
    ...(extraNativeSelections !== undefined ? { nativeSelections: extraNativeSelections } : {}),
    ...(extraReplyDocuments !== undefined ? { replyDocuments: extraReplyDocuments } : {}),
    ...(extraToolCalls !== undefined ? { toolCalls: extraToolCalls } : {}),
    ...(extraCitations !== undefined ? { citations: extraCitations } : {}),
  }
  let patch: Partial<ChatRound>
  switch (event.event) {
    case 'start':
      patch = { status: 'streaming', statusPhase: 'sending', imageGen: undefined, ...extraFields }
      break
    case 'status':
      patch = { status: 'streaming', statusPhase: event.phase, ...extraFields }
      break
    case 'chunk':
      patch = { status: 'streaming', assistantText: event.fullText, ...extraFields }
      break
    case 'done': {
      const resolvedText = event.fullText || streamedText || current?.patch.assistantText || ''
      patch = {
        status: 'done',
        assistantText: resolvedText,
        statusPhase: undefined,
        imageGen: undefined,
        latencyMs: event.latencyMs,
        sessionUrl: event.currentUrl,
        ...extraFields,
      }
      break
    }
    case 'error':
      patch = {
        status: 'error',
        statusPhase: undefined,
        imageGen: undefined,
        error: event.error,
        ...(streamedText !== undefined ? { assistantText: streamedText } : {}),
        ...extraFields,
      }
      break
  }
  return { ...transcript, live: { ...transcript.live, [event.roundId]: { patch: { ...current?.patch, ...patch }, sequence } } }
}

export function useWebAiSessions(active: boolean, onComplete: (runId: string, succeeded: boolean) => void) {
  const [characters, setCharacters] = useState<ChatCharacterSummary[]>(EMPTY_CHARACTERS)
  const [groups, setGroups] = useState<WebAiChatGroupView[]>(EMPTY_GROUPS)
  const [catalogReady, setCatalogReady] = useState(false)
  const [transcripts, setTranscripts] = useState<Record<string, Transcript>>({})
  const [loadError, setLoadError] = useState('')
  const [replies] = useState(createLiveReplies)
  const catalogRequest = useRef(0)
  const detailRequests = useRef(new Map<string, number>())
  const visibleIds = useRef<readonly string[]>([])
  const streamSequence = useRef(0)
  const lastMetaByRound = useRef(new Map<string, RoundMetaSnapshot>())

  const loadCharacters = useCallback(async () => {
    const request = ++catalogRequest.current
    try {
      const { characters, groups } = await api.call<{ characters: ChatCharacterSummary[]; groups?: WebAiChatGroupView[] }>('chats.list')
      if (request !== catalogRequest.current) return
      setCharacters(characters)
      setGroups(groups ?? EMPTY_GROUPS)
      setCatalogReady(true)
      setLoadError('')
    } catch (cause) {
      if (request === catalogRequest.current) setLoadError((cause as Error).message)
    }
  }, [])

  const loadCharacterDetail = useCallback(async (id: string, resume = false) => {
    const requests = detailRequests.current
    const request = (requests.get(id) ?? 0) + 1
    const sequence = streamSequence.current
    requests.set(id, request)
    try {
      const followed = resume ? await api.call<FollowSnapshot>('chats.follow', { characterId: id }) : undefined
      const saved = followed ? followed.character : await api.call<ChatCharacter>('chats.get', { id })
      if (!saved || requests.get(id) !== request) return
      if (followed?.active) {
        const activeRounds = new Set(saved.rounds.filter(round => round.status === 'streaming').map(round => round.id))
        const latest = new Map<string, string>()
        for (const event of followed.events) {
          if (event.event === 'chunk' && activeRounds.has(event.roundId)) latest.set(event.roundId, event.fullText)
        }
        for (const [roundId, text] of latest) replies.put(roundId, text, sequence)
      }
      for (const round of saved.rounds) {
        if (round.status !== 'streaming') {
          replies.clear(round.id)
          lastMetaByRound.current.delete(round.id)
        }
      }
      setTranscripts((prev) => {
        const current = prev[id]
        let resumed: Transcript = { saved, live: {} }
        if (followed?.active) {
          for (const event of followed.events) {
            if (event.event !== 'complete') resumed = applyStream(resumed, event, sequence, replies.read(event.roundId))
          }
          for (const round of saved.rounds) {
            const text = replies.read(round.id)
            if (round.status === 'streaming' && text !== undefined && !resumed.live[round.id]?.patch.status) {
              resumed.live[round.id] = {
                sequence,
                patch: { ...resumed.live[round.id]?.patch, assistantText: text },
              }
            }
          }
        }
        // A store read contains prompts and attachments, but live chunks are only durable at completion.
        const live = { ...resumed.live }
        for (const [roundId, received] of Object.entries(current?.live ?? {})) {
          if (!live[roundId] || received.sequence > sequence) {
            live[roundId] = { ...received, patch: { ...live[roundId]?.patch, ...received.patch } }
          }
        }
        for (const round of saved.rounds) {
          if (round.status !== 'streaming') delete live[round.id]
        }
        const retained = retainEqual(current, { saved, live })
        return retained === current ? prev : { ...prev, [id]: retained }
      })
    } catch (cause) {
      if (requests.get(id) === request && visibleIds.current.includes(id)) {
        setLoadError((cause as Error).message)
      }
    }
  }, [replies])

  const watch = useCallback((ids: readonly string[]) => {
    const previous = visibleIds.current
    visibleIds.current = ids
    for (const id of ids) {
      if (!previous.includes(id)) void loadCharacterDetail(id, true)
    }
  }, [loadCharacterDetail])

  useEffect(() => {
    if (active) void loadCharacters()
    return api.onEvent((event) => {
      if (event.channel === 'chats:stream') {
        const stream = event.payload as ChatsStreamEvent
        if (stream.event === 'complete') {
          onComplete(stream.runId, stream.failedCount === 0 && !stream.aborted)
          if (active) void loadCharacters()
        } else {
          // NEVER drop stream events for inactive/background characters so switching tabs/chats
          // mid-stream never leaves a permanently stuck 'streaming' state.
          const id = stream.characterId
          const sequence = ++streamSequence.current
          if (stream.event === 'start') {
            lastMetaByRound.current.delete(stream.roundId)
          } else if (stream.event === 'status') {
            diffAndRecordStreamMeta(lastMetaByRound.current, stream)
          } else if (stream.event === 'chunk') {
            // The current reply subscribes directly to this rAF buffer. Only the first text
            // or genuinely changed metadata (thinking/research/tools/citations/imageGen) reaches React state.
            const firstChunk = replies.put(stream.roundId, stream.fullText, sequence)
            const metaChanged = diffAndRecordStreamMeta(lastMetaByRound.current, stream)
            if (!firstChunk && !metaChanged) return
          } else if (stream.event === 'done' || stream.event === 'error') {
            lastMetaByRound.current.delete(stream.roundId)
          }
          const streamedText = (stream.event === 'error' || stream.event === 'done') ? replies.read(stream.roundId) : undefined
          setTranscripts((prev) => {
            const current = prev[id] ?? { live: {} }
            const next = applyStream(current, stream, sequence, streamedText)
            return next === current ? prev : { ...prev, [id]: next }
          })
          if (stream.event === 'done' || stream.event === 'error' || stream.event === 'start') {
            const nextStatus = stream.event === 'start' ? 'streaming' : stream.event
            setCharacters((prev) =>
              prev.some((c) => c.id === id && c.lastRoundStatus !== nextStatus)
                ? prev.map((c) => (c.id === id ? { ...c, lastRoundStatus: nextStatus } : c))
                : prev,
            )
          }
        }
      } else if (active && event.channel === 'chats:changed') {
        const { kind, characterId, characterIds, roundId, deleted } = event.payload ?? {}
        if (kind === 'groups') {
          void loadCharacters()
        } else if (kind === 'rounds') {
          for (const id of visibleIds.current) {
            if (characterIds?.includes(id)) void loadCharacterDetail(id)
          }
        } else if (kind === 'character') {
          if (!roundId) void loadCharacters()
          if (deleted && characterId) {
            detailRequests.current.set(characterId, (detailRequests.current.get(characterId) ?? 0) + 1)
            setTranscripts(({ [characterId]: _removed, ...rest }) => rest)
          } else if (visibleIds.current.includes(characterId)) {
            void loadCharacterDetail(characterId)
          }
        }
      } else if (active && event.channel === 'client:connected') {
        void loadCharacters()
        for (const id of visibleIds.current) void loadCharacterDetail(id, true)
      }
    })
  }, [active, loadCharacterDetail, loadCharacters, onComplete, replies])

  const detailsById = useMemo(() => {
    const details: Record<string, ChatCharacter> = {}
    for (const [id, { saved, live }] of Object.entries(transcripts)) {
      if (!saved) continue
      const liveEntries = Object.entries(live)
      if (!liveEntries.length) {
        details[id] = saved
        continue
      }
      const existingIds = new Set(saved.rounds.map((round) => round.id))
      const mergedRounds = saved.rounds.map((round) => (live[round.id] ? { ...round, ...live[round.id].patch } : round))
      const optimisticRounds = liveEntries
        .filter(([roundId]) => !existingIds.has(roundId))
        .sort(([, a], [, b]) => a.sequence - b.sequence)
        .map(([roundId, entry]): ChatRound => ({
          id: roundId,
          prompt: entry.patch.prompt ?? '',
          attachments: entry.patch.attachments ?? [],
          assistantText: entry.patch.assistantText ?? '',
          status: entry.patch.status ?? 'streaming',
          statusPhase: entry.patch.statusPhase,
          error: entry.patch.error,
          latencyMs: entry.patch.latencyMs,
          sessionUrl: entry.patch.sessionUrl,
          createdAt: entry.patch.createdAt ?? new Date().toISOString(),
          updatedAt: entry.patch.updatedAt ?? new Date().toISOString(),
          ...entry.patch,
        }))
      details[id] = {
        ...saved,
        rounds: optimisticRounds.length ? [...mergedRounds, ...optimisticRounds] : mergedRounds,
      }
    }
    return details
  }, [transcripts])

  return { characters, groups, catalogReady, detailsById, replies, loadError, loadCharacters, loadCharacterDetail, watch }
}
