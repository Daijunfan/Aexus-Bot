import type { ChatProviderId } from '../../shared/chats'
import {
  ensureChatsRuntime,
  getChatsFollowSnapshot,
  stageChatsAttachment,
} from '../chats'
import type { DomainModule } from '../core/dispatch/types'

export const chatsDomain: DomainModule = {
  name: 'chats',
  handlers: {
    'chats.status': async () => {
      const rt = await ensureChatsRuntime()
      return rt.engine.getStatusSnapshot(rt.boundExtPort)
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
      return {
        characters: rt.store.list(a.providerId as ChatProviderId | undefined),
      }
    },
    'chats.get': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return rt.store.get(String(a.id))
    },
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
    'chats.send': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.sendToCharacters({
        characterIds: Array.isArray(a.characterIds) ? a.characterIds : [],
        prompt: typeof a.prompt === 'string' ? a.prompt : '',
        attachments: Array.isArray(a.attachments) ? a.attachments : undefined,
        newChat: Boolean(a.newChat),
        model: a.model,
        tools: Array.isArray(a.tools) ? a.tools : undefined,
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
      return rt.store.getHistory(String(a.id), typeof a.limit === 'number' ? a.limit : undefined)
    },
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
      )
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
