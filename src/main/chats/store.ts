import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ANIME_COLLECTION, distributePortraits, resolveAvatar, randomAvatar } from '../../shared/avatars'
import {
  CHAT_PROVIDER_IDS,
  type ChatAccess,
  type ChatAttachmentDescriptor,
  type ChatCharacter,
  type ChatCharacterSummary,
  type ChatProviderId,
  type ChatRound,
  type ChatRequestOrigin,
  type ChatTransportMode,
  type WebAiChatGroup,
  type WebAiChatGroupView,
} from '../../shared/chats'
import { DEFAULT_AVATAR, isAnimeAvatar, type AvatarKind } from '../../shared/office'
import { atomicJson, invalidateCachedJsonFile, readJson, registerFlushHook } from '../atomic-file'
import { activeAvatarIds } from '../avatar-catalog'
import { readStore } from '../store'

type IndexFile = {
  version: number
  avatarCollection?: typeof ANIME_COLLECTION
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

export function chatRequestKey(request: Pick<ChatRequestOrigin, 'principal' | 'clientRequestId'>): string {
  const owner = request.principal.kind === 'agent' ? request.principal.employeeId : null
  return createHash('sha256').update(JSON.stringify([owner, request.clientRequestId])).digest('hex')
}

function retireRequests(chat: ChatCharacter): string[] {
  return [...new Set([
    ...(chat.retiredRequestKeys ?? []),
    ...chat.rounds.flatMap(round => round.request ? [chatRequestKey(round.request)] : []),
  ])]
}

function revokedAccess(c: ChatCharacter): ChatAccess {
  return { grants: [], revision: (c.access?.revision ?? 0) + 1 }
}

function summarizeCharacter(c: ChatCharacter): ChatCharacterSummary {
  const last = c.rounds[c.rounds.length - 1]
  return {
    id: c.id,
    ...(c.groupId ? { groupId: c.groupId } : {}),
    ...(c.transport ? { transport: c.transport } : {}),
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
    ...(c.access ? { access: c.access } : {}),
    ...(last ? { lastRoundStatus: last.status, lastPrompt: last.prompt.slice(0, 140), lastAssistantPreview: last.assistantText.slice(0, 180) } : {}),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }
}

export class ChatCharacterStore {
  public readonly rootDir: string
  private readonly indexPath: string
  private readonly groupsPath: string
  private readonly cache = new Map<string, ChatCharacter>()
  private readonly deletedIds = new Set<string>()
  private readonly writeQueues = new Map<string, Promise<void>>()
  private indexQueue: Promise<void> = Promise.resolve()
  private unregisterFlush: (() => void) | null = null

  constructor(rootDir: string) {
    this.rootDir = rootDir
    this.indexPath = path.join(rootDir, 'index.json')
    this.groupsPath = path.join(rootDir, 'groups.json')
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

  private writeIndexAtomic(summaries: ChatCharacterSummary[], avatarCollection?: IndexFile['avatarCollection']): void {
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 })
    atomicJson(this.indexPath, { version: 1, characters: summaries, ...(avatarCollection ? { avatarCollection } : {}) }, true, 'background')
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
    this.writeIndexAtomic(idx.characters, idx.avatarCollection)
  }

  private loadCharacterSync(id: string, clone = true): ChatCharacter {
    if (this.deletedIds.has(id)) {
      throw Object.assign(Error(`Chat character not found: ${id}`), { code: 'NOT_FOUND', status: 404 })
    }
    const cached = this.cache.get(id)
    if (cached) return clone ? structuredClone(cached) : cached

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
    const rows = idx.characters.filter((c) => !c.groupId && !this.deletedIds.has(c.id))
    const filtered = providerId ? rows.filter((c) => c.providerId === providerId) : rows
    return filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  private readGroups() {
    return readJson<WebAiChatGroup[]>(this.groupsPath, () => [], Array.isArray)
  }

  listGroups(): WebAiChatGroupView[] {
    const sessions = new Map(this.readIndexRaw().characters.filter(row => row.groupId).map(row => [row.id, row]))
    return this.readGroups().map(group => ({ ...group, conversations: group.sessions.flatMap(({ sessionId }) => {
      const session = sessions.get(sessionId)
      return session ? [session] : []
    }) }))
  }

  getGroup(id: string, expectedRevision?: number) {
    const group = this.readGroups().find(entry => entry.id === id)
    if (!group) throw Error('Unknown Chats group.')
    if (expectedRevision !== undefined && expectedRevision !== group.revision) throw Error('Group membership changed. Review the members before sending or editing.')
    return group
  }

  async saveGroup(input: { id?: string; name: string; memberIds: string[]; expectedRevision?: number }): Promise<WebAiChatGroupView> {
    const name = input.name.trim()
    if (!name) throw Error('Enter a group name.')
    if (Boolean(input.id) !== (input.expectedRevision !== undefined)) throw Error('Editing requires a group ID and its revision.')
    const previous = input.id ? this.getGroup(input.id, input.expectedRevision) : undefined
    const id = previous?.id ?? `wcg_${randomUUID()}`
    const sessions = [...(previous?.sessions ?? [])]
    const sources = input.memberIds.filter(characterId => !sessions.some(entry => entry.characterId === characterId))
      .map(characterId => this.get(characterId))
    if (sources.some(source => source.groupId)) throw Error('Choose individual Chats characters as members.')
    const created: string[] = []
    try {
      for (const source of sources) {
        const session = await this.create({
          name: source.name, providerId: source.providerId, avatar: source.avatar, color: source.color,
          model: source.model, tools: source.tools, groupId: id,
        }, source.avatar)
        created.push(session.id)
        sessions.push({ characterId: source.id, sessionId: session.id })
      }
      if (previous) this.getGroup(id, previous.revision)
      const group = { id, name, revision: (previous?.revision ?? 0) + 1, memberIds: input.memberIds, sessions }
      const groups = this.readGroups()
      atomicJson(this.groupsPath, previous ? groups.map(entry => entry.id === id ? group : entry) : [...groups, group], true, 'background')
    } catch (error) {
      await Promise.allSettled(created.map(session => this.delete(session)))
      throw error
    }
    return this.listGroups().find(group => group.id === id)!
  }

  get(id: string): ChatCharacter {
    return this.loadCharacterSync(id)
  }

  getAccess(id: string): ChatAccess | undefined | null {
    if (!SAFE_CHAR_ID_RE.test(id)) return null
    try {
      return structuredClone(this.loadCharacterSync(id, false).access)
    } catch (error) {
      if ((error as { code?: string }).code === 'NOT_FOUND') return null
      throw error
    }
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
    groupId?: string
  }, inheritedAvatar?: AvatarKind): Promise<ChatCharacter> {
    if (!VALID_PROVIDER_SET.has(input.providerId)) {
      throw Error(`Unknown Web AI provider: ${input.providerId}`)
    }
    const trimmedName = String(input.name || '').trim()
    if (!trimmedName) throw Error('Character name is required')

    const available = activeAvatarIds()
    const resolvedAvatar =
      resolveAvatar(input, available) ??
      inheritedAvatar ??
      (() => {
        try {
          return randomAvatar(available)
        } catch {
          return DEFAULT_AVATAR
        }
      })()

    const now = new Date().toISOString()
    const id = `cc_${randomUUID()}`
    const record: ChatCharacter = {
      id,
      ...(input.groupId ? { groupId: input.groupId } : {}),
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
      resetAccess?: boolean
      transport?: ChatTransportMode
    },
  ): Promise<ChatCharacter> {
    return await this.enqueueCharacterWrite(id, async () => {
      const existing = this.loadCharacterSync(id)
      if (patch.transport === 'mac_ax' && (existing.providerId !== 'chatgpt' || existing.groupId)) {
        throw Error('Mac Accessibility is available for individual ChatGPT conversations.')
      }
      const nextAvatar =
        patch.avatar !== undefined || patch.character !== undefined || patch.avatarStyle !== undefined
          ? resolveAvatar(patch, activeAvatarIds()) ?? existing.avatar
          : existing.avatar

      const updated: ChatCharacter = {
        ...existing,
        ...(patch.name !== undefined ? { name: String(patch.name).trim() || existing.name } : {}),
        avatar: nextAvatar,
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.transport !== undefined ? { transport: patch.transport } : {}),
        ...(patch.tools !== undefined ? { tools: [...new Set(patch.tools)] } : {}),
        ...(patch.sessionUrl !== undefined ? { sessionUrl: patch.sessionUrl } : {}),
        ...(patch.resetAccess ? { access: revokedAccess(existing) } : {}),
        updatedAt: new Date().toISOString(),
      }
      await this.enqueueIndexWrite(() => {
        this.persistCharacterSync(updated)
      })
      return structuredClone(updated)
    })
  }

  async setAccess(id: string, grants: ChatAccess['grants'], expectedRevision: number): Promise<ChatAccess> {
    return await this.enqueueCharacterWrite(id, async () => {
      const current = this.loadCharacterSync(id)
      const revision = current.access?.revision ?? 0
      if (revision !== expectedRevision) {
        throw Object.assign(Error('Chat access changed; read the current revision before saving'), { code: 'REVISION_CONFLICT', status: 409 })
      }
      const access = { revision: revision + 1, grants }
      await this.enqueueIndexWrite(() => this.persistCharacterSync({ ...current, access }))
      return structuredClone(access)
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
        this.writeIndexAtomic(filtered, idx.avatarCollection)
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
        access: revokedAccess(existing),
        rounds: keepHistory ? existing.rounds : [],
        ...(!keepHistory ? { retiredRequestKeys: retireRequests(existing) } : {}),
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

    return await this.create({
      name: input.name?.trim() || `${source.name} (Fork)`,
      providerId: source.providerId,
      avatar: input.avatar,
      character: input.character,
      avatarStyle: input.avatarStyle,
      color: input.color ?? source.color,
      model: source.model,
      tools: [...source.tools],
      // Strict 1:1 isolation: forked clone starts with sessionUrl: null
      sessionUrl: null,
      rounds: slicedRounds.map(({ request: _request, ...round }) => round),
      forkedFromId: source.id,
      ...(forkedAtRoundId ? { forkedAtRoundId } : {}),
    }, source.avatar)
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
        access: revokedAccess(existing),
        retiredRequestKeys: retireRequests(existing),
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

  getHistory(id: string, limit?: number, beforeRoundId?: string): {
    id: string
    name: string
    providerId: ChatProviderId
    sessionUrl: string | null
    rounds: ChatRound[]
    nextBeforeRoundId: string | null
  } {
    const c = this.loadCharacterSync(id, false)
    const end = beforeRoundId ? c.rounds.findIndex(round => round.id === beforeRoundId) : c.rounds.length
    if (end < 0) throw Object.assign(Error('Unknown round cursor'), { code: 'ROUND_NOT_FOUND', status: 404 })
    const start = limit ? Math.max(0, end - limit) : 0
    const rounds = structuredClone(c.rounds.slice(start, end))
    return {
      id: c.id,
      name: c.name,
      providerId: c.providerId,
      sessionUrl: c.sessionUrl,
      rounds,
      nextBeforeRoundId: start > 0 ? rounds[0]?.id ?? null : null,
    }
  }

  recoverInterruptedRounds(): number {
    if (!fs.existsSync(this.indexPath)) return 0
    const idx = this.readIndexRaw()
    const migratePortraits = idx.avatarCollection !== ANIME_COLLECTION
    const nextPortrait = distributePortraits(activeAvatarIds(), [
      ...readStore().sessions.filter(employee => !employee.deleting).map(employee => employee.avatar),
      ...idx.characters.map(character => character.avatar),
    ])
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
      const retired = migratePortraits && !isAnimeAvatar(char.avatar)
      if (changed || retired || (migratePortraits && summary.avatar !== char.avatar)) {
        this.persistCharacterSync({
          ...char,
          ...(retired ? { avatar: nextPortrait() } : {}),
          rounds: nextRounds,
          updatedAt: changed ? now : char.updatedAt,
        })
      }
    }
    if (migratePortraits) this.writeIndexAtomic(this.readIndexRaw().characters, ANIME_COLLECTION)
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
