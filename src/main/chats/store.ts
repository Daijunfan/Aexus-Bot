import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { resolveAvatar, randomAvatar } from '../../shared/avatars'
import {
  CHAT_PROVIDER_IDS,
  type ChatAttachmentDescriptor,
  type ChatCharacter,
  type ChatCharacterSummary,
  type ChatProviderId,
  type ChatRound,
} from '../../shared/chats'
import { DEFAULT_AVATAR } from '../../shared/office'
import { atomicJson, invalidateCachedJsonFile, readJson, registerFlushHook } from '../atomic-file'

type IndexFile = {
  version: number
  characters: ChatCharacterSummary[]
}

const VALID_PROVIDER_SET = new Set<string>(CHAT_PROVIDER_IDS)
const SAFE_CHAR_ID_RE = /^cc_[a-zA-Z0-9-]{4,80}$/

function isValidCharacterRecord(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false
  const c = v as Record<string, unknown>
  return (
    typeof c.id === 'string' &&
    typeof c.name === 'string' &&
    typeof c.providerId === 'string' &&
    Array.isArray(c.rounds)
  )
}

function isValidIndexRecord(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false
  const idx = v as Record<string, unknown>
  return idx.version === 1 && Array.isArray(idx.characters)
}

function summarizeCharacter(c: ChatCharacter): ChatCharacterSummary {
  const last = c.rounds[c.rounds.length - 1]
  return {
    id: c.id,
    name: c.name,
    avatar: c.avatar,
    ...(c.color ? { color: c.color } : {}),
    providerId: c.providerId,
    sessionUrl: c.sessionUrl,
    ...(c.model ? { model: c.model } : {}),
    tools: [...c.tools],
    ...(c.forkedFromId ? { forkedFromId: c.forkedFromId } : {}),
    ...(c.forkedAtRoundId ? { forkedAtRoundId: c.forkedAtRoundId } : {}),
    roundCount: c.rounds.length,
    ...(last ? { lastRoundStatus: last.status, lastPrompt: last.prompt.slice(0, 140), lastAssistantPreview: last.assistantText.slice(0, 180) } : {}),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }
}

export class ChatCharacterStore {
  public readonly rootDir: string
  private readonly indexPath: string
  private readonly cache = new Map<string, ChatCharacter>()
  private readonly deletedIds = new Set<string>()
  private readonly writeQueues = new Map<string, Promise<void>>()
  private indexQueue: Promise<void> = Promise.resolve()
  private unregisterFlush: (() => void) | null = null

  constructor(rootDir: string) {
    this.rootDir = rootDir
    this.indexPath = path.join(rootDir, 'index.json')
    this.unregisterFlush = registerFlushHook(() => {
      this.flushSync()
    })
  }

  private characterPath(id: string): string {
    if (!SAFE_CHAR_ID_RE.test(id)) {
      throw Error(`Invalid chat character ID: ${id}`)
    }
    return path.join(this.rootDir, `${id}.json`)
  }

  private readIndexRaw(): IndexFile {
    return readJson<IndexFile>(this.indexPath, () => ({ version: 1, characters: [] }), isValidIndexRecord)
  }

  private writeIndexAtomic(summaries: ChatCharacterSummary[]): void {
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 })
    atomicJson(this.indexPath, { version: 1, characters: summaries }, true, 'background')
  }

  private enqueueCharacterWrite<T>(id: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(id) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(fn)
    const tail = next.then(
      () => {},
      () => {},
    )
    this.writeQueues.set(id, tail)
    return next.finally(() => {
      if (this.writeQueues.get(id) === tail) {
        this.writeQueues.delete(id)
      }
    })
  }

  private enqueueIndexWrite(fn: () => void): Promise<void> {
    const next = this.indexQueue.catch(() => {}).then(fn)
    this.indexQueue = next
    return next
  }

  private persistCharacterSync(character: ChatCharacter): void {
    if (this.deletedIds.has(character.id)) return
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 })
    const file = this.characterPath(character.id)
    const snapshot = structuredClone(character)
    this.cache.set(character.id, snapshot)
    atomicJson(file, snapshot, true, 'background')

    const idx = this.readIndexRaw()
    const summary = summarizeCharacter(snapshot)
    const pos = idx.characters.findIndex((item) => item.id === character.id)
    if (pos >= 0) idx.characters[pos] = summary
    else idx.characters.unshift(summary)
    idx.characters.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    this.writeIndexAtomic(idx.characters)
  }

  private loadCharacterSync(id: string): ChatCharacter {
    if (this.deletedIds.has(id)) {
      throw Object.assign(Error(`Chat character not found: ${id}`), { code: 'NOT_FOUND', status: 404 })
    }
    const cached = this.cache.get(id)
    if (cached) return structuredClone(cached)

    const file = this.characterPath(id)
    if (!fs.existsSync(file)) {
      throw Object.assign(Error(`Chat character not found: ${id}`), { code: 'NOT_FOUND', status: 404 })
    }
    const loaded = readJson<ChatCharacter | null>(file, () => null, isValidCharacterRecord)
    if (!loaded) {
      throw Object.assign(Error(`Chat character not found: ${id}`), { code: 'NOT_FOUND', status: 404 })
    }
    const normalized: ChatCharacter = {
      ...loaded,
      tools: Array.isArray(loaded.tools) ? loaded.tools : [],
      rounds: Array.isArray(loaded.rounds) ? loaded.rounds : [],
      sessionUrl: loaded.sessionUrl ?? null,
    }
    this.cache.set(id, structuredClone(normalized))
    return normalized
  }

  list(providerId?: ChatProviderId): ChatCharacterSummary[] {
    const idx = this.readIndexRaw()
    const rows = idx.characters.filter((c) => !this.deletedIds.has(c.id))
    const filtered = providerId ? rows.filter((c) => c.providerId === providerId) : rows
    return filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  get(id: string): ChatCharacter {
    return this.loadCharacterSync(id)
  }

  getOptional(id: string): ChatCharacter | null {
    try {
      return this.loadCharacterSync(id)
    } catch {
      return null
    }
  }

  async create(input: {
    name: string
    providerId: ChatProviderId
    avatar?: string
    character?: string
    avatarStyle?: string
    color?: string
    model?: string
    tools?: string[]
    sessionUrl?: string | null
    rounds?: ChatRound[]
    forkedFromId?: string
    forkedAtRoundId?: string
  }): Promise<ChatCharacter> {
    if (!VALID_PROVIDER_SET.has(input.providerId)) {
      throw Error(`Unknown Web AI provider: ${input.providerId}`)
    }
    const trimmedName = String(input.name || '').trim()
    if (!trimmedName) throw Error('Character name is required')

    const resolvedAvatar =
      resolveAvatar({
        avatar: input.avatar,
        character: input.character,
        avatarStyle: input.avatarStyle,
      }) ??
      (() => {
        try {
          return randomAvatar()
        } catch {
          return DEFAULT_AVATAR
        }
      })()

    const now = new Date().toISOString()
    const id = `cc_${randomUUID()}`
    const record: ChatCharacter = {
      id,
      name: trimmedName,
      avatar: resolvedAvatar,
      ...(input.color ? { color: input.color } : {}),
      providerId: input.providerId,
      sessionUrl: input.sessionUrl ?? null,
      ...(input.model ? { model: input.model } : {}),
      tools: Array.isArray(input.tools) ? [...new Set(input.tools)] : [],
      ...(input.forkedFromId ? { forkedFromId: input.forkedFromId } : {}),
      ...(input.forkedAtRoundId ? { forkedAtRoundId: input.forkedAtRoundId } : {}),
      createdAt: now,
      updatedAt: now,
      rounds: Array.isArray(input.rounds) ? structuredClone(input.rounds) : [],
    }

    this.deletedIds.delete(id)
    await this.enqueueCharacterWrite(id, () => {
      this.enqueueIndexWrite(() => {
        this.persistCharacterSync(record)
      })
    })
    await this.indexQueue
    return structuredClone(record)
  }

  async update(
    id: string,
    patch: {
      name?: string
      avatar?: string
      character?: string
      avatarStyle?: string
      color?: string
      model?: string
      tools?: string[]
      sessionUrl?: string | null
    },
  ): Promise<ChatCharacter> {
    return await this.enqueueCharacterWrite(id, async () => {
      const existing = this.loadCharacterSync(id)
      const nextAvatar =
        patch.avatar !== undefined || patch.character !== undefined || patch.avatarStyle !== undefined
          ? resolveAvatar({
              avatar: patch.avatar,
              character: patch.character,
              avatarStyle: patch.avatarStyle,
            }) ?? existing.avatar
          : existing.avatar

      const updated: ChatCharacter = {
        ...existing,
        ...(patch.name !== undefined ? { name: String(patch.name).trim() || existing.name } : {}),
        avatar: nextAvatar,
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.tools !== undefined ? { tools: [...new Set(patch.tools)] } : {}),
        ...(patch.sessionUrl !== undefined ? { sessionUrl: patch.sessionUrl } : {}),
        updatedAt: new Date().toISOString(),
      }
      await this.enqueueIndexWrite(() => {
        this.persistCharacterSync(updated)
      })
      return structuredClone(updated)
    })
  }

  async delete(id: string): Promise<{ deleted: true; id: string }> {
    const file = this.characterPath(id)
    this.deletedIds.add(id)
    this.cache.delete(id)
    await this.enqueueCharacterWrite(id, async () => {
      invalidateCachedJsonFile(file)
      fs.rmSync(file, { force: true })
      fs.rmSync(`${file}.previous`, { force: true })
      await this.enqueueIndexWrite(() => {
        const idx = this.readIndexRaw()
        const filtered = idx.characters.filter((c) => c.id !== id)
        this.writeIndexAtomic(filtered)
      })
    })
    return { deleted: true, id }
  }

  async newChat(id: string, keepHistory = false): Promise<ChatCharacter> {
    return await this.enqueueCharacterWrite(id, async () => {
      const existing = this.loadCharacterSync(id)
      const updated: ChatCharacter = {
        ...existing,
        sessionUrl: null,
        rounds: keepHistory ? existing.rounds : [],
        updatedAt: new Date().toISOString(),
      }
      await this.enqueueIndexWrite(() => {
        this.persistCharacterSync(updated)
      })
      return structuredClone(updated)
    })
  }

  async fork(input: {
    id: string
    roundId?: string
    name?: string
    avatar?: string
    character?: string
    avatarStyle?: string
    color?: string
  }): Promise<ChatCharacter> {
    const source = this.loadCharacterSync(input.id)
    let slicedRounds: ChatRound[]
    let forkedAtRoundId: string | undefined

    if (input.roundId) {
      const idx = source.rounds.findIndex((r) => r.id === input.roundId)
      if (idx < 0) {
        throw Object.assign(Error(`Round ${input.roundId} not found on character ${input.id}`), {
          code: 'ROUND_NOT_FOUND',
          status: 404,
        })
      }
      slicedRounds = structuredClone(source.rounds.slice(0, idx + 1))
      forkedAtRoundId = input.roundId
    } else {
      slicedRounds = structuredClone(source.rounds)
      forkedAtRoundId = source.rounds[source.rounds.length - 1]?.id
    }

    const avatar =
      input.avatar !== undefined || input.character !== undefined || input.avatarStyle !== undefined
        ? resolveAvatar({
            avatar: input.avatar,
            character: input.character,
            avatarStyle: input.avatarStyle,
          }) ?? source.avatar
        : source.avatar

    return await this.create({
      name: input.name?.trim() || `${source.name} (Fork)`,
      providerId: source.providerId,
      avatar,
      color: input.color ?? source.color,
      model: source.model,
      tools: [...source.tools],
      // Strict 1:1 isolation: forked clone starts with sessionUrl: null
      sessionUrl: null,
      rounds: slicedRounds,
      forkedFromId: source.id,
      ...(forkedAtRoundId ? { forkedAtRoundId } : {}),
    })
  }

  async appendRound(characterId: string, round: ChatRound): Promise<ChatCharacter> {
    return await this.enqueueCharacterWrite(characterId, async () => {
      const existing = this.loadCharacterSync(characterId)
      const updated: ChatCharacter = {
        ...existing,
        rounds: [...existing.rounds, structuredClone(round)],
        updatedAt: new Date().toISOString(),
      }
      await this.enqueueIndexWrite(() => {
        this.persistCharacterSync(updated)
      })
      return structuredClone(updated)
    })
  }

  async updateRound(
    characterId: string,
    roundId: string,
    patch: Partial<ChatRound>,
    nextSessionUrl?: string | null,
  ): Promise<ChatCharacter> {
    return await this.enqueueCharacterWrite(characterId, async () => {
      const existing = this.loadCharacterSync(characterId)
      const now = new Date().toISOString()
      const nextRounds = existing.rounds.map((r) =>
        r.id === roundId ? { ...r, ...patch, updatedAt: now } : r,
      )
      const updated: ChatCharacter = {
        ...existing,
        ...(nextSessionUrl !== undefined ? { sessionUrl: nextSessionUrl } : {}),
        rounds: nextRounds,
        updatedAt: now,
      }
      await this.enqueueIndexWrite(() => {
        this.persistCharacterSync(updated)
      })
      return structuredClone(updated)
    })
  }

  async replaceImportedRounds(
    characterId: string,
    rounds: ChatRound[],
    sessionUrl: string | null,
    model?: string,
  ): Promise<ChatCharacter> {
    return await this.enqueueCharacterWrite(characterId, async () => {
      const existing = this.loadCharacterSync(characterId)
      const updated: ChatCharacter = {
        ...existing,
        sessionUrl,
        ...(model ? { model } : {}),
        rounds: structuredClone(rounds),
        updatedAt: new Date().toISOString(),
      }
      await this.enqueueIndexWrite(() => {
        this.persistCharacterSync(updated)
      })
      return structuredClone(updated)
    })
  }

  getHistory(id: string, limit?: number): {
    id: string
    name: string
    providerId: ChatProviderId
    sessionUrl: string | null
    rounds: ChatRound[]
  } {
    const c = this.loadCharacterSync(id)
    const rounds =
      typeof limit === 'number' && Number.isInteger(limit) && limit > 0
        ? c.rounds.slice(-limit)
        : c.rounds
    return {
      id: c.id,
      name: c.name,
      providerId: c.providerId,
      sessionUrl: c.sessionUrl,
      rounds,
    }
  }

  recoverInterruptedRounds(): number {
    if (!fs.existsSync(this.indexPath)) return 0
    const idx = this.readIndexRaw()
    let recovered = 0
    const now = new Date().toISOString()

    for (const summary of idx.characters) {
      let char: ChatCharacter
      try {
        char = this.loadCharacterSync(summary.id)
      } catch {
        continue
      }
      let changed = false
      const nextRounds = char.rounds.map((r) => {
        if (r.status === 'streaming') {
          changed = true
          recovered++
          return {
            ...r,
            status: 'interrupted' as const,
            error: r.error || 'Interrupted by Core restart',
            updatedAt: now,
          }
        }
        return r
      })
      if (changed) {
        this.persistCharacterSync({
          ...char,
          rounds: nextRounds,
          updatedAt: now,
        })
      }
    }
    return recovered
  }

  flushSync(): void {
    // All writes persist synchronously inside serialized queues; ensure index matches cache if present.
    if (!fs.existsSync(this.rootDir)) return
    for (const char of this.cache.values()) {
      if (!this.deletedIds.has(char.id)) {
        const file = this.characterPath(char.id)
        if (!fs.existsSync(file)) {
          atomicJson(file, char, true, false)
        }
      }
    }
  }

  async flush(): Promise<void> {
    await Promise.allSettled([...this.writeQueues.values(), this.indexQueue])
    this.flushSync()
  }

  close(): void {
    this.unregisterFlush?.()
    this.unregisterFlush = null
  }
}
