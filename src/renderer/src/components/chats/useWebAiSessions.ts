import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatCharacter, ChatCharacterSummary, ChatRound, ChatsStreamEvent, WebAiChatGroupView } from '../../../../shared/chats'
import { api } from '../../api'
import { createLiveReplies } from './webAiLiveReplies'

type LiveRound = { patch: Partial<ChatRound>; sequence: number }
type Transcript = { saved?: ChatCharacter; live: Record<string, LiveRound> }
type FollowSnapshot = { active: boolean; character?: ChatCharacter; events: ChatsStreamEvent[] }
const EMPTY_CHARACTERS: ChatCharacterSummary[] = []
const EMPTY_GROUPS: WebAiChatGroupView[] = []

function applyStream(transcript: Transcript, event: Exclude<ChatsStreamEvent, { event: 'complete' }>, sequence: number, streamedText?: string): Transcript {
  const current = transcript.live[event.roundId]
  if (!current) {
    const persisted = transcript.saved?.rounds.find((round) => round.id === event.roundId)
    if (persisted && persisted.status !== 'streaming') return transcript
  }
  if (current?.patch.status === 'done' || current?.patch.status === 'error') return transcript
  let patch: Partial<ChatRound>
  switch (event.event) {
    case 'start': patch = { statusPhase: 'sending' }; break
    case 'status': patch = { statusPhase: event.phase }; break
    case 'chunk': patch = { assistantText: event.fullText }; break
    case 'done':
      patch = { status: 'done', assistantText: event.fullText, statusPhase: undefined, latencyMs: event.latencyMs, sessionUrl: event.currentUrl }
      break
    case 'error': patch = { status: 'error', statusPhase: undefined, error: event.error, ...(streamedText !== undefined ? { assistantText: streamedText } : {}) }; break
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
      for (const round of saved.rounds) if (round.status !== 'streaming') replies.clear(round.id)
      setTranscripts((prev) => {
        const current = prev[id]
        let resumed: Transcript = { saved, live: {} }
        if (followed?.active) {
          for (const event of followed.events) {
            if (event.event !== 'complete' && event.event !== 'chunk') resumed = applyStream(resumed, event, sequence, replies.read(event.roundId))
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
        return { ...prev, [id]: { saved, live } }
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
        } else if (active && visibleIds.current.includes(stream.characterId)) {
          const id = stream.characterId
          const sequence = ++streamSequence.current
          // The current reply subscribes directly to this buffer. Only the
          // first text and lifecycle changes need to reach the rest of Chats.
          if (stream.event === 'chunk' && !replies.put(stream.roundId, stream.fullText, sequence)) return
          const streamedText = stream.event === 'error' ? replies.read(stream.roundId) : undefined
          setTranscripts((prev) => {
            const current = prev[id] ?? { live: {} }
            const next = applyStream(current, stream, sequence, streamedText)
            return next === current ? prev : { ...prev, [id]: next }
          })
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
      details[id] = Object.keys(live).length ? {
        ...saved,
        rounds: saved.rounds.map((round) => live[round.id] ? { ...round, ...live[round.id].patch } : round),
      } : saved
    }
    return details
  }, [transcripts])

  return { characters, groups, catalogReady, detailsById, replies, loadError, loadCharacters, loadCharacterDetail, watch }
}
