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
    ...(c.boardId ? { boardId: c.boardId } : {}),
    ...(c.transport ? { transport: c.transport } : {}),
    name: c.name,
    avatar: c.avatar,
    ...(c.customAvatar ? { customAvatar: true } : {}),
    ...(c.color ? { color: c.color } : {}),
    providerId: c.providerId,
    ...(c.accountId ? { accountId: c.accountId } : {}),
    sessionUrl: c.sessionUrl,
    ...(c.remoteConversationId ? { remoteConversationId: c.remoteConversationId } : {}),
    ...(c.model ? { model: c.model } : {}),
    ...(c.effort ? { effort: c.effort } : {}),
    ...(c.providerMode ? { providerMode: c.providerMode } : {}),
    tools: [...c.tools],
    ...(c.connectors?.length ? { connectors: [...c.connectors] } : {}),
    ...(c.pinned ? { pinned: true } : {}),
    ...(c.forkedFromId ? { forkedFromId: c.forkedFromId } : {}),
    ...(c.forkedAtRoundId ? { forkedAtRoundId: c.forkedAtRoundId } : {}),
    roundCount: c.rounds.length,
    ...(c.access ? { access: c.access } : {}),
    ...(last ? { lastRoundStatus: last.status, lastPrompt: last.prompt.slice(0, 140), lastAssistantPreview: last.assistantText.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => alt || '🖼').slice(0, 180) } : {}),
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
          name: source.name, providerId: source.providerId, accountId: source.accountId, color: source.color,
          customAvatar: source.customAvatar,
          ...(source.transport && source.transport !== 'mac_ax' ? { transport: source.transport } : {}),
          model: source.model, effort: source.effort, providerMode: source.providerMode,
          tools: source.tools, connectors: source.connectors, groupId: id,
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

  async deleteGroup(id: string): Promise<{ ok: true; id: string }> {
    const groups = this.readGroups()
    const existing = groups.find(entry => entry.id === id)
    if (!existing) {
      throw Object.assign(Error(`Unknown Chats group: ${id}`), { code: 'NOT_FOUND', status: 404 })
    }
    const remaining = groups.filter(entry => entry.id !== id)
    atomicJson(this.groupsPath, remaining, true, 'background')
    const childSessionIds = new Set<string>(existing.sessions.map(entry => entry.sessionId))
    for (const row of this.readIndexRaw().characters) {
      if (row.groupId === id) childSessionIds.add(row.id)
    }
    await Promise.allSettled([...childSessionIds].map(sessionId => this.delete(sessionId)))
    return { ok: true, id }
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
    accountId?: string
    avatar?: string
    character?: string
    avatarStyle?: string
    color?: string
    model?: string
    effort?: string
    providerMode?: string
    tools?: string[]
    connectors?: string[]
    pinned?: boolean
    transport?: ChatTransportMode
    sessionUrl?: string | null
    remoteConversationId?: string
    rounds?: ChatRound[]
    forkedFromId?: string
    forkedAtRoundId?: string
    groupId?: string
    boardId?: string
    customAvatar?: true
  }, inheritedAvatar?: AvatarKind): Promise<ChatCharacter> {
    if (!VALID_PROVIDER_SET.has(input.providerId)) {
      throw Error(`Unknown Web AI provider: ${input.providerId}`)
    }
    if (input.accountId && input.providerId !== 'claude_code') throw Error('Account selection is available only for the Claude portal.')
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
    const inferredRemoteId =
      input.remoteConversationId !== undefined
        ? input.remoteConversationId || undefined
        : input.sessionUrl
          ? (/\/(?:c|app)\/([\w-]+)/.exec(input.sessionUrl)?.[1] ?? undefined)
          : undefined
    const record: ChatCharacter = {
      id,
      ...(input.groupId ? { groupId: input.groupId } : {}),
      ...(input.boardId ? { boardId: input.boardId } : {}),
      ...(input.transport ? { transport: input.transport } : {}),
      name: trimmedName,
      avatar: resolvedAvatar,
      ...(input.avatar || input.character || input.avatarStyle || input.customAvatar ? { customAvatar: true } : {}),
      ...(input.color ? { color: input.color } : {}),
      providerId: input.providerId,
      ...(input.accountId ? { accountId: input.accountId } : {}),
      sessionUrl: input.sessionUrl ?? null,
      ...(inferredRemoteId ? { remoteConversationId: inferredRemoteId } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.providerMode ? { providerMode: input.providerMode } : {}),
      tools: Array.isArray(input.tools) ? [...new Set(input.tools)] : [],
      ...(Array.isArray(input.connectors) && input.connectors.length ? { connectors: [...new Set(input.connectors)] } : {}),
      ...(input.pinned ? { pinned: true } : {}),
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
      accountId?: string
      name?: string
      avatar?: string
      character?: string
      avatarStyle?: string
      color?: string
      model?: string
      effort?: string | null
      providerMode?: string | null
      tools?: string[]
      connectors?: string[]
      pinned?: boolean
      sessionUrl?: string | null
      remoteConversationId?: string | null
      resetAccess?: boolean
      transport?: ChatTransportMode
      preserveUpdatedAt?: boolean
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

      if (patch.accountId !== undefined && (existing.providerId !== 'claude_code' ||
        (existing.accountId && existing.accountId !== patch.accountId))) throw Error('工作台账号绑定不能更改')
      const updated: ChatCharacter = {
        ...existing,
        ...(patch.accountId ? {accountId:patch.accountId} : {}),
        ...(patch.name !== undefined ? { name: String(patch.name).trim() || existing.name } : {}),
        avatar: nextAvatar,
        ...(patch.avatar || patch.character || patch.avatarStyle ? { customAvatar: true } : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.effort !== undefined ? { effort: patch.effort || undefined } : {}),
        ...(patch.providerMode !== undefined ? { providerMode: patch.providerMode || undefined } : {}),
        ...(patch.transport !== undefined ? { transport: patch.transport } : {}),
        ...(patch.tools !== undefined ? { tools: [...new Set(patch.tools)] } : {}),
        ...(patch.connectors !== undefined ? { connectors: [...new Set(patch.connectors)] } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned ? true : undefined } : {}),
        ...(patch.sessionUrl !== undefined ? { sessionUrl: patch.sessionUrl } : {}),
        ...(patch.remoteConversationId !== undefined ? { remoteConversationId: patch.remoteConversationId || undefined } : {}),
        ...(patch.resetAccess ? { access: revokedAccess(existing) } : {}),
        updatedAt: patch.preserveUpdatedAt ? existing.updatedAt : new Date().toISOString(),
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
        remoteConversationId: undefined,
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
      accountId: source.accountId,
      customAvatar: source.customAvatar,
      avatar: input.avatar,
      character: input.character,
      avatarStyle: input.avatarStyle,
      color: input.color ?? source.color,
      model: source.model,
      effort: source.effort,
      providerMode: source.providerMode,
      tools: [...source.tools],
      connectors: source.connectors ? [...source.connectors] : undefined,
      transport: source.transport,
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
      const nextRounds = existing.rounds.map((r) => {
        if (r.id !== roundId) return r
        const merged: Record<string, unknown> = { ...r, ...patch, updatedAt: now }
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) delete merged[k]
        }
        return merged as unknown as ChatRound
      })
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

  /**
   * Auto-heal stale errors on prior rounds once a newer round in the same conversation
   * succeeds cleanly:
   *  - Prior rounds that already hold substantive reply text + a stale incomplete-reply error
   *    are promoted to `status: 'done'` with `error` cleared.
   *  - Dead 0-reply duplicate failed attempts for the exact same prompt immediately preceding
   *    a succeeded retry are pruned so failed cards don't stack in history.
   */
  async healRecoveredRounds(characterId: string, completedRoundId: string): Promise<ChatCharacter | null> {
    return await this.enqueueCharacterWrite(characterId, async () => {
      const existing = this.loadCharacterSync(characterId)
      const completedIdx = existing.rounds.findIndex((r) => r.id === completedRoundId)
      if (completedIdx <= 0) return null
      const completed = existing.rounds[completedIdx]
      if (completed.status !== 'done' || !completed.assistantText?.trim()) return null
      const completedPrompt = (completed.prompt || '').trim()

      let changed = false
      const nextRounds: ChatRound[] = []
      for (let i = 0; i < existing.rounds.length; i++) {
        const r = existing.rounds[i]
        if (i < completedIdx && r.status === 'error') {
          if (r.assistantText?.trim()) {
            changed = true
            const healed = { ...r, status: 'done' as const }
            delete healed.error
            nextRounds.push(healed)
            continue
          }
          if (completedPrompt && (r.prompt || '').trim() === completedPrompt && !r.attachments?.length) {
            changed = true
            continue
          }
        }
        nextRounds.push(r)
      }
      if (!changed) return null

      const updated: ChatCharacter = {
        ...existing,
        rounds: nextRounds,
        updatedAt: new Date().toISOString(),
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
    accountId?: string,
    remoteConversationId?: string | null,
  ): Promise<ChatCharacter> {
    return await this.enqueueCharacterWrite(characterId, async () => {
      const existing = this.loadCharacterSync(characterId)
      const inferredRemoteId =
        remoteConversationId !== undefined
          ? remoteConversationId || undefined
          : sessionUrl
            ? (/\/(?:c|app)\/([\w-]+)/.exec(sessionUrl)?.[1] ?? undefined)
            : undefined
      const updated: ChatCharacter = {
        ...existing,
        ...(accountId ? {accountId} : {}),
        sessionUrl,
        remoteConversationId: inferredRemoteId,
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
      let lastDoneIdx = -1
      for (let i = char.rounds.length - 1; i >= 0; i--) {
        if (char.rounds[i].status === 'done' && char.rounds[i].assistantText?.trim()) {
          lastDoneIdx = i
          break
        }
      }
      const nextRounds = char.rounds.map((r, idx) => {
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
        if (idx < lastDoneIdx && r.status === 'error' && r.assistantText?.trim()) {
          changed = true
          const healed = { ...r, status: 'done' as const, updatedAt: now }
          delete healed.error
          return healed
        }
        return r
      })
      const retired = migratePortraits && !char.customAvatar && !isAnimeAvatar(char.avatar)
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
