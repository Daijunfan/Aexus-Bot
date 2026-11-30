import type { ChatProviderId } from '../../shared/chats'
import { isAppAdministrator } from '../application-authority'
import { requestContext } from '../authorization'
import { listBots } from '../bot-workers'
import {
  assertGrantedChat, canUseChat, chatAccess, findChatRound, getChatRequest, projectChatRound, projectChatSummary,
  readChatAttachment, readGrantedChat, searchChat, submitChatRequest, waitForChatRequest,
} from '../chats/delegation'
import {
  ensureChatsRuntime,
  getChatsFollowSnapshot,
  stageChatsAttachment,
} from '../chats'
import type { DomainModule } from '../core/dispatch/types'

export const chatsDomain: DomainModule = {
  name: 'chats',
  handlers: {
    'chats.ax-status': async ({ args }) => (await ensureChatsRuntime()).engine.getMacAxStatus(args.requestAccess === true),
    'chats.status': async ({ args }) => {
      const rt = await ensureChatsRuntime()
      const status = rt.engine.getStatusSnapshot(rt.boundExtPort)
      if (!args.probe || !rt.extBridge.connected) return status
      const { managedTabs, relayWindows } = await rt.extBridge.rpc<{ managedTabs?: number; relayWindows?: number }>('ping')
      return typeof managedTabs === 'number' && typeof relayWindows === 'number'
        ? { ...status, extensionActivity: { managedTabs, relayWindows } } : status
    },
    'chats.sync': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.refreshProviders(a.providerId as ChatProviderId | undefined)
    },
    'chats.connect-devtools': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.connectLegacyDevTools(
        typeof a.port === 'number' ? a.port : undefined,
      )
    },
    'chats.providers': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      if (a.refresh) {
        return await rt.engine.refreshProviders()
      }
      return rt.engine.getProvidersSnapshot()
    },
    'chats.list': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      const { principal } = requestContext()
      const rows = rt.store.list(a.providerId as ChatProviderId | undefined)
      const characters = isAppAdministrator(principal)
        ? rows
        : rows.flatMap(row => {
          if (!canUseChat(row.access, principal, 'read')) return []
          const access = rt.store.getAccess(row.id) ?? undefined
          return canUseChat(access, principal, 'read') ? [projectChatSummary({ ...row, access })] : []
        })
      const bots = a.providerId ? [] : listBots().map(({ id, name, bot, conversation, directEmployeeId }) => ({
        id, name, provider: bot.provider, kind: bot.kind, conversation, directEmployeeId,
      }))
      return { characters, bots, ...(!a.providerId && isAppAdministrator(principal) ? { groups: rt.store.listGroups() } : {}) }
    },
    'chats.get': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      const chat = readGrantedChat(rt, a.id)
      if (isAppAdministrator()) return chat
      return {
        ...projectChatSummary({ ...chat, roundCount: chat.rounds.length }),
        latestRoundId: chat.rounds.at(-1)?.id ?? null,
      }
    },
    'chats.access': async ({ args: a }) => chatAccess(await ensureChatsRuntime(), a.id, a.grants, a.expectedRevision),
    'chats.create': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      const created = await rt.store.create({
        name: String(a.name),
        providerId: a.providerId as ChatProviderId,
        avatar: a.avatar,
        character: a.character,
        avatarStyle: a.avatarStyle,
        color: a.color,
        model: a.model,
        tools: Array.isArray(a.tools) ? a.tools : undefined,
        sessionUrl: a.sessionUrl ?? null,
      })
      publishEvent('chats:changed', { kind: 'character', characterId: created.id })
      return created
    },
    'chats.update': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      const updated = await rt.store.update(String(a.id), {
        ...(a.transport !== undefined ? { transport: a.transport } : {}),
        ...(a.name !== undefined ? { name: String(a.name) } : {}),
        ...(a.avatar !== undefined ? { avatar: a.avatar } : {}),
        ...(a.character !== undefined ? { character: a.character } : {}),
        ...(a.avatarStyle !== undefined ? { avatarStyle: a.avatarStyle } : {}),
        ...(a.color !== undefined ? { color: a.color } : {}),
        ...(a.model !== undefined ? { model: a.model } : {}),
        ...(a.tools !== undefined ? { tools: a.tools } : {}),
      })
      publishEvent('chats:changed', { kind: 'character', characterId: updated.id })
      return updated
    },
    'chats.delete': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.deleteCharacter(String(a.id))
    },
    'chats.new-chat': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.newCharacterChat(String(a.id), Boolean(a.keepHistory))
    },
    'chats.fork': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      const forked = await rt.store.fork({
        id: String(a.id),
        roundId: a.roundId,
        name: a.name,
        avatar: a.avatar,
        character: a.character,
        avatarStyle: a.avatarStyle,
        color: a.color,
      })
      publishEvent('chats:changed', { kind: 'character', characterId: forked.id, forkedFromId: forked.forkedFromId })
      return forked
    },
    'chats.composer-options': async ({ args: a }) =>
      (await ensureChatsRuntime()).engine.getComposerOptions(a.id, a.trigger, a.query, a.refresh === true),
    'chats.browser-inspect': async ({ args: a }) =>
      (await ensureChatsRuntime()).engine.inspectComposer(a.id, a.match),
    'chats.group-save': async ({ args: a, publishEvent }) => {
      const { store } = await ensureChatsRuntime()
      const group = await store.saveGroup({ id: a.id, name: a.name, memberIds: a.memberIds, expectedRevision: a.expectedRevision })
      publishEvent('chats:changed', { kind: 'groups' })
      return group
    },
    'chats.group-send': async ({ args: a }) => {
      const { store, engine } = await ensureChatsRuntime()
      const group = store.getGroup(a.id, a.expectedRevision)
      const members = new Set(group.memberIds)
      return engine.sendToCharacters({
        groupId: group.id,
        characterIds: group.sessions.filter(member => members.has(member.characterId)).map(member => member.sessionId),
        prompt: a.prompt ?? '', attachments: a.attachments, async: a.async,
      })
    },
    'chats.send': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.sendToCharacters({
        characterIds: Array.isArray(a.characterIds) ? a.characterIds : [],
        prompt: typeof a.prompt === 'string' ? a.prompt : '',
        attachments: Array.isArray(a.attachments) ? a.attachments : undefined,
        newChat: Boolean(a.newChat),
        model: a.model,
        tools: Array.isArray(a.tools) ? a.tools : undefined,
        composerSelections: a.composerSelections,
        async: Boolean(a.async),
      })
    },
    'chats.follow': async ({ args: a }) => {
      return await getChatsFollowSnapshot({
        runId: a.runId,
        characterId: a.characterId,
      })
    },
    'chats.stop': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return rt.engine.stopRun({
        runId: a.runId,
        characterId: a.characterId,
      })
    },
    'chats.history': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      const admin = isAppAdministrator()
      assertGrantedChat(rt, a.id)
      const { sessionUrl, rounds, ...page } = rt.store.getHistory(
        a.id, admin ? a.limit : Math.min(a.limit ?? 30, 100), a.beforeRoundId,
      )
      return admin ? { ...page, sessionUrl, rounds } : { ...page, rounds: rounds.map(projectChatRound) }
    },
    'chats.round': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      const round = findChatRound(readGrantedChat(rt, a.id), a.roundId)
      return isAppAdministrator() ? round : projectChatRound(round)
    },
    'chats.search': async ({ args: a }) =>
      searchChat(await ensureChatsRuntime(), a.id, a.query, a.limit, a.beforeRoundId),
    'chats.attachment-read': async ({ args: a }) => readChatAttachment(await ensureChatsRuntime(), {
      id: a.id, roundId: a.roundId, attachmentId: a.attachmentId, offset: a.offset, limit: a.limit,
    }),
    'chats.request': async ({ args: a }) =>
      submitChatRequest(await ensureChatsRuntime(), a.id, a.prompt, a.clientRequestId),
    'chats.request-status': async ({ args: a }) =>
      waitForChatRequest(await ensureChatsRuntime(), a.id, a.clientRequestId, a.waitSeconds),
    'chats.request-cancel': async ({ args: a }) =>
      getChatRequest(await ensureChatsRuntime(), a.id, a.clientRequestId, true),
    'chats.models': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.getModelsAndMeta({
        providerId: a.providerId as ChatProviderId | undefined,
        characterId: a.characterId,
        fetchModels: true,
        fresh: Boolean(a.refresh),
      })
    },
    'chats.model-set': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.switchCharacterModel(String(a.characterId), String(a.model))
    },
    'chats.tool-toggle': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.toggleCharacterTool(
        String(a.characterId),
        String(a.tool),
        typeof a.enabled === 'boolean' ? a.enabled : undefined,
      )
    },
    'chats.chrome-sessions': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.getChromeSessions(
        a.providerId as ChatProviderId,
        Boolean(a.refresh),
        a.query, a.limit, a.offset,
      )
    },
    'chats.chrome-history': async ({ args: a }) => {
      const { engine } = await ensureChatsRuntime()
      const { messages, ...conversation } = await engine.readChromeConversation(a as {
        providerId: ChatProviderId; url?: string; title?: string; characterId?: string
      })
      const end = Math.min(a.before ?? messages.length, messages.length)
      const start = Math.max(end - (a.limit ?? 30), 0)
      return { ...conversation, messages: messages.slice(start, end), visibleCount: messages.length, nextBefore: start || null }
    },
    'chats.chrome-open': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.openChromeConversation({
        providerId: a.providerId as ChatProviderId,
        url: a.url,
        title: a.title,
        characterId: a.characterId,
        name: a.name,
        avatar: a.avatar,
        character: a.character,
        avatarStyle: a.avatarStyle,
      })
    },
    'chats.attachment-upload': async ({ args: a }) => {
      return await stageChatsAttachment({
        name: a.name,
        mimeType: a.mimeType,
        dataBase64: a.dataBase64,
        path: a.path,
      })
    },
  },
}
