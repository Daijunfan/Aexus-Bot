import {
  isRetiredChatProvider,
  type ChatBoardQuickSlot,
  type ChatsCategoryScope,
  type ClaudeAccount,
  type ChatProviderId,
} from '../../shared/chats'
import {
  QUICK_DISPATCH_PROVIDER_IDS,
  detectProviderFromConversationUrl,
  getProviderModes,
  getProviderProfile,
  normalizeConnectorKey,
  normalizeConversationImportUrl,
} from '../../shared/chats-capabilities'
import {
  MIN_VENDOR_SEND_GAP_MS,
  VENDOR_SEND_BASE_MS,
  VENDOR_SEND_JITTER_MS,
} from '../chats/provider-send'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAppAdministrator, requireAppAdministrator } from '../application-authority'
import { requestContext } from '../authorization'
import { listBots, requireBot } from '../bot-workers'
import {
  assertGrantedChat, canUseChat, chatAccess, findChatRound, getChatRequest, projectChatRound, projectChatSummary,
  readChatAttachment, readGrantedChat, searchChat, submitChatRequest, waitForChatRequest,
} from '../chats/delegation'
import {
  assertGrantedBoard,
  boardAccess,
  buildBoardView,
  canUseBoard,
  getBoardRequest,
  projectBoardForEmployee,
  projectBoardTurnForEmployee,
  quickSendBoardTurn,
  readGrantedBoard,
  sendBoardTurn,
  stopBoardRuns,
  submitBoardRequest,
  syncBoardTurnLive,
  synthesizeBoardTurn,
  validateBoardTargetKeys,
  waitForBoardRequest,
} from '../chats/boards'
import { getNativeWebHost, validateNativeUrl } from '../chats/native-host'
import {
  connectChatsChrome,
  ensureChatsRuntime,
  getChatsFollowSnapshot,
  stageChatsAttachment,
  resolveChatsAttachment,
} from '../chats'
import type { DomainModule } from '../core/dispatch/types'

const CLIPBOARD_IMAGE_EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
}
const MAX_CLIPBOARD_IMAGE_BYTES = 20 * 1024 * 1024

function extractMacClipboardFilePath(clipboard: { readBuffer: (format: string) => Buffer }): string | null {
  try {
    const fileUrlBuf = clipboard.readBuffer('public.file-url')
    if (fileUrlBuf && fileUrlBuf.length > 0) {
      const raw = fileUrlBuf.toString('utf8').replace(/\0+$/g, '').trim()
      if (raw.startsWith('file://')) {
        return fileURLToPath(raw)
      }
    }
  } catch { /* ignore */ }
  try {
    const plistBuf = clipboard.readBuffer('NSFilenamesPboardType')
    if (plistBuf && plistBuf.length > 0) {
      const text = plistBuf.toString('utf8')
      const match = /<string>([^<]+)<\/string>/i.exec(text)
      if (match?.[1]) {
        return match[1]
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
      }
    }
  } catch { /* ignore */ }
  return null
}

async function readNativeClipboardImage(): Promise<{
  name: string
  mimeType: string
  dataBase64: string
  sizeBytes: number
} | null> {
  let clipboard: any
  try {
    const electron = await import('electron')
    clipboard = electron?.clipboard
  } catch {
    return null
  }
  if (!clipboard) return null

  try {
    const img = clipboard.readImage?.()
    if (img && typeof img.isEmpty === 'function' && !img.isEmpty()) {
      const pngBuf: Buffer = img.toPNG()
      if (pngBuf && pngBuf.length > 0 && pngBuf.length <= MAX_CLIPBOARD_IMAGE_BYTES) {
        return {
          name: 'pasted-image.png',
          mimeType: 'image/png',
          dataBase64: pngBuf.toString('base64'),
          sizeBytes: pngBuf.length,
        }
      }
    }
  } catch { /* fallback to Finder file URL */ }

  try {
    const filePath = typeof clipboard.readBuffer === 'function' ? extractMacClipboardFilePath(clipboard) : null
    if (filePath && path.isAbsolute(filePath)) {
      const ext = path.extname(filePath).toLowerCase()
      const mimeType = CLIPBOARD_IMAGE_EXT_MIME[ext]
      if (mimeType && fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath)
        if (stat.isFile() && stat.size > 0 && stat.size <= MAX_CLIPBOARD_IMAGE_BYTES) {
          const buf = fs.readFileSync(filePath)
          return {
            name: path.basename(filePath) || `pasted-image${ext}`,
            mimeType,
            dataBase64: buf.toString('base64'),
            sizeBytes: buf.length,
          }
        }
      }
    }
  } catch { /* ignore */ }

  return null
}

function allowLoopbackWebView(): boolean {
  return process.env.AEXUS_BOT_TEST_ALLOW_LOOPBACK_WEBVIEW === '1' || process.env.AEXUS_BOT_HIDDEN === '1'
}

function assertValidNativeUrl(url: string, providerId?: string): string {
  const checked = validateNativeUrl(url, providerId, { allowLoopback: allowLoopbackWebView() })
  if (!checked.ok || !checked.normalized) {
    throw Object.assign(Error(checked.reason || 'Invalid provider URL.'), {
      code: 'INVALID_NATIVE_URL',
      status: 400,
    })
  }
  return checked.normalized
}

export const chatsDomain: DomainModule = {
  name: 'chats',
  handlers: {
    'chats.ax-status': async ({ args }) => (await ensureChatsRuntime()).engine.getMacAxStatus(args.requestAccess === true),
    'chats.status': async ({ args }) => {
      const rt = await ensureChatsRuntime()
      const host = getNativeWebHost()
      let nativeAuth: Record<string, { authenticated: boolean; state: string; accountLabel?: string; url?: string; checkedAt?: string }> | undefined
      if (host?.isAvailable()) {
        try {
          // Fast local Electron cookie + warm-view check (<3ms, zero network requests) so
          // in-app WebView sign-ins and Cloudflare verifications reflect immediately in status.
          const auth = await rt.engine.getAuthStatus(undefined, false)
          const mapped: Record<string, { authenticated: boolean; state: string; accountLabel?: string; url?: string; checkedAt?: string }> = {}
          for (const [pid, item] of Object.entries(auth.providers ?? {})) {
            const entry = item as { authenticated?: boolean; state?: string; accountLabel?: string; url?: string; checkedAt?: string }
            mapped[pid] = {
              authenticated: Boolean(entry.authenticated),
              state: String(entry.state ?? 'unknown'),
              ...(entry.accountLabel ? { accountLabel: entry.accountLabel } : {}),
              ...(entry.url ? { url: entry.url } : {}),
              ...(entry.checkedAt ? { checkedAt: entry.checkedAt } : {}),
            }
          }
          for (const botPid of ['dots', 'grokbot'] as const) {
            if (!mapped[botPid]) {
              const botAuth = await host.getAuthStatus(botPid).catch(() => null)
              if (botAuth) {
                mapped[botPid] = {
                  authenticated: Boolean(botAuth.authenticated),
                  state: String(botAuth.state ?? 'unknown'),
                  ...(botAuth.accountLabel ? { accountLabel: botAuth.accountLabel } : {}),
                  ...(botAuth.url ? { url: botAuth.url } : {}),
                  ...(botAuth.checkedAt ? { checkedAt: botAuth.checkedAt } : {}),
                }
              }
            }
          }
          nativeAuth = mapped
        } catch { /* non-fatal status enrichment */ }
      }
      const base = rt.engine.getStatusSnapshot(rt.boundExtPort)
      const status = {
        ...base,
        nativeWebViewAvailable: base.nativeWebViewAvailable ?? Boolean(host?.isAvailable()),
        activeWebView: base.activeWebView !== undefined ? base.activeWebView : (host?.getActiveViewState() ?? null),
        ...(nativeAuth ? { nativeAuth } : base.nativeAuth ? { nativeAuth: base.nativeAuth } : {}),
      }
      if (!args.probe || !rt.extBridge.connected) return status
      const { managedTabs, relayWindows } = await rt.extBridge.rpc<{ managedTabs?: number; relayWindows?: number }>('ping')
      return typeof managedTabs === 'number' && typeof relayWindows === 'number'
        ? { ...status, extensionActivity: { managedTabs, relayWindows } } : status
    },
    'chats.connect': async () => {
      requireAppAdministrator()
      return { connected: await connectChatsChrome() }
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
      if (isAppAdministrator()) {
        rt.engine.refreshLateReply(chat)
        rt.engine.warmCharacterTab(chat.id)
        return chat
      }
      return {
        ...projectChatSummary({ ...chat, roundCount: chat.rounds.length }),
        latestRoundId: chat.rounds.at(-1)?.id ?? null,
      }
    },
    'chats.access': async ({ args: a, publishEvent }) => {
      const res = await chatAccess(await ensureChatsRuntime(), a.id, a.grants, a.expectedRevision)
      if (a.grants !== undefined) publishEvent('chats:changed', { kind: 'character-access', characterId: a.id })
      return res
    },
    'chats.claude-accounts': async () => {
      const response = await fetch('http://127.0.0.1:8766/api/status', { redirect: 'error', signal: AbortSignal.timeout(3000) })
      if (!response.ok) throw Error('Claude portal accounts are unavailable.')
      const { pools, extensions = [] } = await response.json() as {
        pools: Array<ClaudeAccount & { image_ready?: boolean; image_recovery?: boolean; last_error?: string }>
        extensions?: Array<{ pool: string; image_stage?: string }>
      }
      return { accounts: pools.filter(p => typeof p.id === 'string' && p.id && typeof p.label === 'string' && p.label)
        .map(({ id, label, image_ready, image_recovery, last_error }): ClaudeAccount => {
          if (typeof image_ready !== 'boolean') return { id, label }
          const stage = extensions.find(entry => entry.pool === id)?.image_stage
          const verifyLogin = [stage, last_error].some(text => text && /图片.*(?:重新登录|账号.*不符)/.test(text))
          const imageStatus = image_ready ? 'ready' : verifyLogin ? 'verify-login' : image_recovery ? 'recover-on-send' : 'unavailable'
          return { id, label, imageStatus }
        }) }
    },
    'chats.create': async ({ args: a, publishEvent }) => {
      if (isRetiredChatProvider(String(a.providerId))) throw Error('This Web AI provider has been retired from Chats.')
      const rt = await ensureChatsRuntime()
      const created = await rt.store.create({
        name: String(a.name),
        providerId: a.providerId as ChatProviderId,
        avatar: a.avatar,
        character: a.character,
        avatarStyle: a.avatarStyle,
        color: a.color,
        model: a.model,
        accountId: a.accountId,
        effort: a.effort,
        providerMode: a.providerMode,
        tools: Array.isArray(a.tools) ? a.tools : undefined,
        connectors: Array.isArray(a.connectors) ? a.connectors.map(normalizeConnectorKey) : undefined,
        pinned: typeof a.pinned === 'boolean' ? a.pinned : undefined,
        transport: a.transport,
        sessionUrl: a.sessionUrl ?? null,
      })
      rt.engine.warmCharacterTab(created.id)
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
        ...(a.effort !== undefined ? { effort: a.effort } : {}),
        ...(a.providerMode !== undefined ? { providerMode: a.providerMode } : {}),
        ...(a.tools !== undefined ? { tools: a.tools } : {}),
        ...(a.connectors !== undefined ? { connectors: Array.isArray(a.connectors) ? a.connectors.map(normalizeConnectorKey) : [] } : {}),
        ...(typeof a.pinned === 'boolean' ? { pinned: a.pinned } : {}),
        preserveUpdatedAt: true,
      })
      publishEvent('chats:changed', { kind: 'character', characterId: updated.id })
      return updated
    },
    'chats.delete': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      if (Array.isArray(a.ids) && a.ids.length > 0) {
        const deletedIds: string[] = []
        const failed: Array<{ id: string; error: string }> = []
        const touchedBoards = new Set<string>()
        for (const rawId of a.ids) {
          const id = String(rawId)
          try {
            await rt.engine.deleteCharacter(id)
            deletedIds.push(id)
            for (const bid of rt.boards.pruneTargetKey('web:' + id)) touchedBoards.add(bid)
          } catch (cause) {
            failed.push({ id, error: (cause as Error).message || String(cause) })
          }
        }
        if (touchedBoards.size > 0) publishEvent('chats:changed', { kind: 'boards' })
        return { ok: true as const, deletedIds, failed }
      }
      const id = String(a.id)
      const res = await rt.engine.deleteCharacter(id)
      if (rt.boards.pruneTargetKey('web:' + id).length > 0) publishEvent('chats:changed', { kind: 'boards' })
      return res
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
    'chats.group-delete': async ({ args: a, publishEvent }) => {
      const { store, engine } = await ensureChatsRuntime()
      const id = String(a.id)
      let sessionIds: string[] = []
      try {
        sessionIds = store.getGroup(id).sessions.map((s) => s.sessionId)
      } catch {
        // Let store.deleteGroup raise NOT_FOUND cleanly.
      }
      for (const sessionId of sessionIds) {
        try {
          engine.stopRun({ characterId: sessionId })
        } catch {
          // Best-effort abort of any active group member run before deletion.
        }
      }
      const res = await store.deleteGroup(id)
      publishEvent('chats:changed', { kind: 'groups' })
      return res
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
      const skills = Array.isArray(a.skillIds) && a.skillIds.length ? rt.skills.resolveRefs(a.skillIds as string[]) : undefined
      return await rt.engine.sendToCharacters({
        characterIds: Array.isArray(a.characterIds) ? a.characterIds : [],
        prompt: typeof a.prompt === 'string' ? a.prompt : '',
        attachments: Array.isArray(a.attachments) ? a.attachments : undefined,
        ...(skills?.length ? { skills } : {}),
        newChat: Boolean(a.newChat),
        model: a.model,
        effort: a.effort,
        ...(a.providerMode !== undefined ? { providerMode: a.providerMode } : {}),
        tools: Array.isArray(a.tools) ? a.tools : undefined,
        ...(Array.isArray(a.connectors) ? { connectors: a.connectors.map(normalizeConnectorKey) } : {}),
        composerSelections: a.composerSelections,
        async: Boolean(a.async),
      })
    },
    'chats.follow': async ({ args: a }) => {
      const snapshot = await getChatsFollowSnapshot({
        runId: a.runId,
        characterId: a.characterId,
      })
      if (a.characterId && !a.runId && !snapshot.active) {
        const rt = await ensureChatsRuntime()
        if (isAppAdministrator() && snapshot.character) rt.engine.refreshLateReply(snapshot.character)
        rt.engine.warmCharacterTab(String(a.characterId))
      }
      return snapshot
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
      const chat = readGrantedChat(rt, a.id)
      const round = findChatRound(chat, a.roundId)
      if (isAppAdministrator()) {
        if (chat.rounds.at(-1)?.id === round.id) rt.engine.refreshLateReply(chat)
        return round
      }
      return projectChatRound(round)
    },
    'chats.search': async ({ args: a }) =>
      searchChat(await ensureChatsRuntime(), a.id, a.query, a.limit, a.beforeRoundId),
    'chats.attachment-read': async ({ args: a }) => readChatAttachment(await ensureChatsRuntime(), {
      id: a.id, roundId: a.roundId, attachmentId: a.attachmentId, offset: a.offset, limit: a.limit,
    }),
    'chats.reply-document': async ({ args: a }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      return await rt.engine.fetchReplyDocument(a.id, a.roundId, a.fileId)
    },
    'chats.request': async ({ args: a }) =>
      submitChatRequest(
        await ensureChatsRuntime(),
        a.id,
        a.prompt,
        a.clientRequestId,
        Array.isArray(a.skillIds) ? (a.skillIds as string[]) : undefined,
      ),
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
    'chats.model-set': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      const res = await rt.engine.switchCharacterModel(String(a.characterId), String(a.model))
      if (res.providerId === 'deepseek') {
        const current = rt.store.getOptional(res.characterId)
        if (current) {
          const isR1 = /\br1\b|reasoner/i.test(res.model)
          const isV3 = /\bv3\b|deepseek-chat/i.test(res.model)
          const hasThink = current.tools.includes('think')
          if (isR1 && !hasThink) {
            await rt.store.update(current.id, { tools: [...current.tools, 'think'], preserveUpdatedAt: true })
            publishEvent('chats:changed', { kind: 'character', characterId: current.id })
          } else if (isV3 && hasThink) {
            await rt.store.update(current.id, { tools: current.tools.filter((t) => t !== 'think'), preserveUpdatedAt: true })
            publishEvent('chats:changed', { kind: 'character', characterId: current.id })
          }
        }
      }
      return res
    },
    'chats.effort-set': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.switchCharacterEffort(String(a.characterId), String(a.effort))
    },
    'chats.tool-toggle': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      const res = await rt.engine.toggleCharacterTool(
        String(a.characterId),
        String(a.tool),
        typeof a.enabled === 'boolean' ? a.enabled : undefined,
      )
      if (res.providerId === 'deepseek' && /^(?:think|deep\s*think|深度思考|r1)$/i.test(String(a.tool || '').trim())) {
        const current = rt.store.getOptional(res.characterId)
        if (current) {
          const thinkOn = res.activeTools.includes('think')
          if (!thinkOn && /\br1\b|reasoner/i.test(current.model || '')) {
            await rt.store.update(current.id, { model: 'DeepSeek V3', preserveUpdatedAt: true })
            publishEvent('chats:changed', { kind: 'character', characterId: current.id })
          } else if (thinkOn && !/\br1\b|reasoner/i.test(current.model || '')) {
            await rt.store.update(current.id, { model: 'DeepSeek R1', preserveUpdatedAt: true })
            publishEvent('chats:changed', { kind: 'character', characterId: current.id })
          }
        }
      }
      return res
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
    'chats.attachment-to-bot': async ({args,handleRequest}) => {
      requireAppAdministrator()
      requireBot(args.groupId)
      const staged = resolveChatsAttachment(args.attachmentId,{allowAbsolute:false})
      const from = {local:true,path:staged.fullPath}
      const info = await handleRequest({cmd:'transfer.download-info',args:{from}})
      const upload = await handleRequest({cmd:'messenger.upload-begin',args:{
        conversation:'group:'+args.groupId,name:staged.name,bytes:info.bytes,
      }})
      try {
        let offset=0
        while (offset<info.bytes) {
          const chunk=await handleRequest({cmd:'transfer.download-chunk',args:{from,offset,modifiedAt:info.modifiedAt}})
          if (!chunk.bytes) throw Error('The staged attachment ended before its declared size.')
          await handleRequest({cmd:'transfer.upload-chunk',args:{id:upload.id,offset,data:chunk.data}})
          offset+=chunk.bytes
        }
        return await handleRequest({cmd:'transfer.upload-commit',args:{id:upload.id}})
      } catch (cause) {
        await handleRequest({cmd:'transfer.upload-abort',args:{id:upload.id}}).catch(()=>{})
        throw cause
      }
    },
    'chats.attachment-upload': async ({ args: a }) => {
      return await stageChatsAttachment({
        name: a.name,
        mimeType: a.mimeType,
        dataBase64: a.dataBase64,
        path: a.path,
      })
    },
    'chats.attachment-read-stored': async ({ args: a }) => {
      requireAppAdministrator()
      const staged = resolveChatsAttachment(String(a.storedName || ''), { allowAbsolute: false })
      const buf = fs.readFileSync(staged.fullPath)
      return {
        ok: true as const,
        mimeType: staged.mimeType,
        dataBase64: buf.toString('base64'),
        sizeBytes: buf.length,
      }
    },
    'chats.clipboard-image': async () => {
      const image = await readNativeClipboardImage()
      return { ok: true as const, image }
    },
    'chats.confirm-research': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.confirmCharacterResearch(String(a.characterId))
    },
    'chats.round-action': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.triggerRoundAction({
        characterId: String(a.characterId),
        roundId: String(a.roundId),
        actionId: String(a.actionId),
        ...(typeof a.label === 'string' && a.label.trim() ? { label: a.label.trim() } : {}),
      })
    },
    'chats.auth-status': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      const host = getNativeWebHost()
      const requested = a.providerId as string | undefined
      if (requested === 'dots' || requested === 'grokbot') {
        const now = new Date().toISOString()
        const status = host?.isAvailable()
          ? await host.getAuthStatus(requested)
          : {
              providerId: requested,
              authenticated: false,
              state: 'unavailable',
              checkedAt: now,
              detail: 'In-app browser is unavailable in headless mode.',
            }
        return {
          available: Boolean(host?.isAvailable()),
          providers: { [requested]: status },
        }
      }
      const res = await rt.engine.getAuthStatus(requested as ChatProviderId | undefined, Boolean(a.refresh))
      if (!requested) {
        const providers = { ...(res.providers as Record<string, unknown>) }
        for (const botPid of ['dots', 'grokbot'] as const) {
          if (!providers[botPid]) {
            providers[botPid] = host?.isAvailable()
              ? await host.getAuthStatus(botPid)
              : {
                  providerId: botPid,
                  authenticated: false,
                  state: 'unavailable',
                  checkedAt: new Date().toISOString(),
                  detail: 'In-app browser is unavailable in headless mode.',
                }
          }
        }
        return { ...res, providers }
      }
      return res
    },
    'chats.auth-open': async ({ args: a }) => {
      const host = getNativeWebHost()
      if (!host?.isAvailable()) {
        throw Object.assign(Error('In-app sign-in requires the desktop app.'), {
          code: 'NATIVE_WEBVIEW_UNAVAILABLE',
          status: 503,
        })
      }
      const providerId = String(a.providerId)
      const safeUrl = a.url ? assertValidNativeUrl(String(a.url), providerId) : undefined
      return await host.openAuthWindow(providerId, safeUrl)
    },
    'chats.sync-chrome-auth': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const synced = await rt.engine.syncChromeAuth(a.providerId as string | undefined)
      const results =
        synced && typeof synced === 'object' && !Array.isArray(synced) && 'results' in synced
          ? (synced as { results: unknown }).results
          : synced
      let nativeAuth: unknown =
        synced && typeof synced === 'object' && !Array.isArray(synced) && 'nativeAuth' in synced
          ? (synced as { nativeAuth: unknown }).nativeAuth
          : undefined
      if (!nativeAuth) {
        const host = getNativeWebHost()
        const auth = await rt.engine.getAuthStatus(undefined, false)
        const providers = { ...(auth.providers as Record<string, unknown>) }
        if (!providers.grokbot && host?.isAvailable()) {
          providers.grokbot = await host.getAuthStatus('grokbot')
        }
        nativeAuth = providers
      }
      publishEvent('chats:changed', { kind: 'auth', providerId: a.providerId })
      return { ok: true as const, results, nativeAuth }
    },
    'chats.webview-attach': async ({ args: a, publishEvent }) => {
      const host = getNativeWebHost()
      if (!host?.isAvailable()) {
        throw Object.assign(Error('In-app web view requires the desktop app.'), {
          code: 'NATIVE_WEBVIEW_UNAVAILABLE',
          status: 503,
        })
      }
      let providerId = a.providerId as string | undefined
      let url = a.url as string | undefined
      if (a.target === 'web') {
        const rt = await ensureChatsRuntime()
        const char = rt.store.getOptional(String(a.id))
        if (char) {
          providerId = providerId ?? char.providerId
          url = url ?? char.sessionUrl ?? undefined
        }
      } else if (a.target === 'bot') {
        const bot = requireBot(String(a.id))
        providerId = providerId ?? (bot.bot?.provider === 'grok' ? 'grokbot' : 'dots')
        url = url ?? bot.bot?.browserUrl
      }
      const safeUrl = url ? assertValidNativeUrl(String(url), providerId) : undefined
      if (providerId && providerId !== 'fixture') {
        const rt = await ensureChatsRuntime()
        await rt.engine.ensureFreshWebViewAuth(providerId).catch(() => {})
      }
      const key = `${a.target}:${a.id}`
      const state = await host.attachView({
        key,
        target: a.target,
        id: String(a.id),
        providerId,
        url: safeUrl,
        bounds: a.bounds,
      })
      publishEvent('chats:changed', { kind: 'webview', activeWebView: state })
      return state
    },
    'chats.webview-bounds': async ({ args: a }) => {
      const host = getNativeWebHost()
      if (!host?.isAvailable()) return null
      return await host.setBounds({ x: a.x, y: a.y, width: a.width, height: a.height })
    },
    'chats.webview-detach': async ({ args: a, publishEvent }) => {
      const host = getNativeWebHost()
      if (!host?.isAvailable()) return { detached: false }
      const result = await host.detachView(a.key)
      publishEvent('chats:changed', { kind: 'webview', activeWebView: host.getActiveViewState() })
      return result
    },
    'chats.webview-navigate': async ({ args: a }) => {
      const host = getNativeWebHost()
      if (!host?.isAvailable()) {
        throw Object.assign(Error('In-app web view is unavailable.'), {
          code: 'NATIVE_WEBVIEW_UNAVAILABLE',
          status: 503,
        })
      }
      const active = host.getActiveViewState()
      const key = a.key ?? active?.key
      if (!key) throw Error('No active web view to navigate; pass --key or attach a view first.')
      const providerId = active && active.key === key ? active.providerId : undefined
      const safeUrl = assertValidNativeUrl(String(a.url), providerId)
      return await host.navigateView(String(key), safeUrl)
    },
    'chats.protocol-status': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.getProtocolStatus({
        providerId: a.providerId as ChatProviderId | undefined,
        characterId: a.characterId,
      })
    },
    'chats.mode-set': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.switchCharacterMode(String(a.characterId), String(a.mode))
    },
    'chats.connectors': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.getConnectors({
        providerId: a.providerId as ChatProviderId | undefined,
        characterId: a.characterId,
        refresh: Boolean(a.refresh),
      })
    },
    'chats.connector-toggle': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.toggleCharacterConnector(
        String(a.characterId),
        String(a.connector),
        typeof a.enabled === 'boolean' ? a.enabled : undefined,
      )
    },
    'chats.remote-sessions': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.getRemoteSessions(
        a.providerId as ChatProviderId,
        Boolean(a.refresh),
        a.query,
        a.limit,
        a.offset,
      )
    },
    'chats.remote-history': async ({ args: a }) => {
      const { engine } = await ensureChatsRuntime()
      const { messages, ...conversation } = await engine.readRemoteConversation(a as {
        providerId: ChatProviderId; url?: string; title?: string; remoteId?: string; characterId?: string
      })
      const end = Math.min(a.before ?? messages.length, messages.length)
      const start = Math.max(end - (a.limit ?? 30), 0)
      return { ...conversation, messages: messages.slice(start, end), visibleCount: messages.length, nextBefore: start || null }
    },
    'chats.remote-open': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.openRemoteConversation({
        providerId: a.providerId as ChatProviderId,
        url: a.url,
        title: a.title,
        remoteId: a.remoteId,
        characterId: a.characterId,
        name: a.name,
        avatar: a.avatar,
        character: a.character,
        avatarStyle: a.avatarStyle,
      })
    },
    'chats.remote-open-batch': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      type BatchEntry = {
        providerId?: ChatProviderId
        url?: string
        remoteId?: string
        title?: string
        name?: string
        characterId?: string
        avatar?: string
        character?: string
        avatarStyle?: string
      }
      const rawItems: BatchEntry[] = [
        ...(Array.isArray(a.items) ? (a.items as BatchEntry[]) : []),
        ...(Array.isArray(a.urls) ? (a.urls as string[]).map((url) => ({ url })) : []),
      ]
      const seen = new Set<string>()
      const imported: Array<{ providerId: ChatProviderId; character: unknown; importedMessages: number; url: string }> = []
      const alreadyLinked: Array<{ providerId: ChatProviderId; characterId: string; name: string; url: string }> = []
      const failed: Array<{ providerId?: ChatProviderId; url?: string; remoteId?: string; title?: string; error: string }> = []
      let totalMessages = 0

      for (const entry of rawItems) {
        const cleanUrl = entry.url ? normalizeConversationImportUrl(entry.url) : undefined
        const detected = cleanUrl ? detectProviderFromConversationUrl(cleanUrl) : null
        const providerId = (detected ?? entry.providerId) as ChatProviderId | undefined
        if (!providerId) {
          failed.push({
            url: cleanUrl,
            remoteId: entry.remoteId,
            title: entry.title,
            error: 'Could not determine providerId; pass providerId explicitly or use a recognized provider URL.',
          })
          continue
        }
        if (isRetiredChatProvider(providerId)) {
          failed.push({
            providerId,
            url: cleanUrl,
            remoteId: entry.remoteId,
            title: entry.title,
            error: `Provider "${providerId}" has been retired from Chats.`,
          })
          continue
        }
        const dedupeKey = `${providerId}::${cleanUrl || entry.remoteId || entry.title || ''}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)

        if (!entry.characterId && cleanUrl) {
          const existing = rt.store.list(providerId).find(
            (ch) => !ch.groupId && ch.providerId === providerId && normalizeConversationImportUrl(ch.sessionUrl) === cleanUrl,
          )
          if (existing) {
            alreadyLinked.push({ providerId, characterId: existing.id, name: existing.name, url: cleanUrl })
            continue
          }
        }
        try {
          const res = await rt.engine.openRemoteConversation({
            providerId,
            ...(cleanUrl ? { url: cleanUrl } : {}),
            ...(entry.remoteId ? { remoteId: entry.remoteId } : {}),
            ...(entry.title ? { title: entry.title } : {}),
            ...(entry.characterId ? { characterId: entry.characterId } : {}),
            ...(entry.name ? { name: entry.name } : {}),
            ...(entry.avatar ? { avatar: entry.avatar } : {}),
            ...(entry.character ? { character: entry.character } : {}),
            ...(entry.avatarStyle ? { avatarStyle: entry.avatarStyle } : {}),
          })
          imported.push({
            providerId,
            character: res.character,
            importedMessages: res.importedMessages,
            url: res.url,
          })
          totalMessages += res.importedMessages
        } catch (cause) {
          failed.push({
            providerId,
            url: cleanUrl,
            remoteId: entry.remoteId,
            title: entry.title,
            error: (cause as Error).message || String(cause),
          })
        }
      }
      if (imported.length > 0) {
        publishEvent('chats:changed', { kind: 'characters' })
      }
      return { ok: true as const, imported, alreadyLinked, failed, totalMessages }
    },
    'chats.board-list': async () => {
      const rt = await ensureChatsRuntime()
      const { principal } = requestContext()
      const all = rt.boards.list()
      if (isAppAdministrator(principal)) {
        return { boards: all.map((board) => buildBoardView(rt, board)) }
      }
      return {
        boards: all
          .filter((board) => canUseBoard(board.access, principal, 'read'))
          .map((board) => projectBoardForEmployee(rt, board, principal)),
      }
    },
    'chats.board-get': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      const { principal } = requestContext()
      const board = readGrantedBoard(rt, String(a.id), 'read')
      if (isAppAdministrator(principal)) return buildBoardView(rt, board)
      return projectBoardForEmployee(rt, board, principal)
    },
    'chats.board-save': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      if (Array.isArray(a.targetKeys) && a.targetKeys.length > 0) {
        validateBoardTargetKeys(rt, a.targetKeys as string[])
      }
      const saved = rt.boards.save({
        id: a.id,
        name: String(a.name),
        description: a.description,
        icon: a.icon,
        accent: a.accent,
        targetKeys: Array.isArray(a.targetKeys) ? (a.targetKeys as string[]) : undefined,
        mutedKeys: Array.isArray(a.mutedKeys) ? (a.mutedKeys as string[]) : undefined,
        defaultSlots: Array.isArray(a.defaultSlots) ? (a.defaultSlots as ChatBoardQuickSlot[]) : undefined,
        freshPerSend: typeof a.freshPerSend === 'boolean' ? a.freshPerSend : undefined,
        columns: a.columns,
        systemPrefix: a.systemPrefix,
        pinned: typeof a.pinned === 'boolean' ? a.pinned : undefined,
        expectedRevision: a.expectedRevision,
      })
      publishEvent('chats:changed', { kind: 'boards', boardId: saved.id })
      return buildBoardView(rt, saved)
    },
    'chats.board-delete': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const id = String(a.id)
      try {
        stopBoardRuns(rt, id)
      } catch { /* ignore if board missing so delete raises NOT_FOUND */ }
      const res = rt.boards.delete(id)
      publishEvent('chats:changed', { kind: 'boards', boardId: id })
      return res
    },
    'chats.board-member-add': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const targetKeys = Array.isArray(a.targetKeys) ? (a.targetKeys as string[]) : []
      validateBoardTargetKeys(rt, targetKeys)
      const updated = rt.boards.addMembers(String(a.id), targetKeys, a.expectedRevision)
      publishEvent('chats:changed', { kind: 'boards', boardId: updated.id })
      return buildBoardView(rt, updated)
    },
    'chats.board-member-remove': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const targetKeys = Array.isArray(a.targetKeys) ? (a.targetKeys as string[]) : []
      const updated = rt.boards.removeMembers(String(a.id), targetKeys, a.expectedRevision)
      publishEvent('chats:changed', { kind: 'boards', boardId: updated.id })
      return buildBoardView(rt, updated)
    },
    'chats.board-access': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const result = boardAccess(rt, String(a.id), a.grants, a.expectedRevision)
      if (a.grants !== undefined) {
        publishEvent('chats:changed', { kind: 'board-access', boardId: String(a.id) })
      }
      return result
    },
    'chats.board-send': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const skills = Array.isArray(a.skillIds) && a.skillIds.length ? rt.skills.resolveRefs(a.skillIds as string[]) : undefined
      return await sendBoardTurn(rt, {
        boardId: String(a.id),
        prompt: typeof a.prompt === 'string' ? a.prompt : '',
        attachments: Array.isArray(a.attachments) ? (a.attachments as string[]) : undefined,
        ...(skills?.length ? { skills } : {}),
        ...(Array.isArray(a.composerSelections) && a.composerSelections.length ? { composerSelections: a.composerSelections } : {}),
        targetKeys: Array.isArray(a.targetKeys) ? (a.targetKeys as string[]) : undefined,
        spawnFresh: Boolean(a.spawnFresh),
        usePrefix: a.usePrefix !== false,
        async: Boolean(a.async),
        publishEvent,
      })
    },
    'chats.board-quick-send': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const skills = Array.isArray(a.skillIds) && a.skillIds.length ? rt.skills.resolveRefs(a.skillIds as string[]) : undefined
      return await quickSendBoardTurn(rt, {
        boardId: a.boardId ? String(a.boardId) : undefined,
        boardName: a.boardName ? String(a.boardName) : undefined,
        slots: Array.isArray(a.slots) ? (a.slots as ChatBoardQuickSlot[]) : [],
        prompt: typeof a.prompt === 'string' ? a.prompt : '',
        attachments: Array.isArray(a.attachments) ? (a.attachments as string[]) : undefined,
        ...(skills?.length ? { skills } : {}),
        ...(Array.isArray(a.composerSelections) && a.composerSelections.length ? { composerSelections: a.composerSelections } : {}),
        replaceTargets: Boolean(a.replaceTargets),
        includeExisting: Boolean(a.includeExisting),
        usePrefix: a.usePrefix !== false,
        async: Boolean(a.async),
        publishEvent,
      })
    },
    'chats.board-stop': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      return stopBoardRuns(rt, String(a.id), {
        turnId: a.turnId,
        targetKey: a.targetKey,
        publishEvent,
      })
    },
    'chats.board-history': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      const admin = isAppAdministrator()
      const boardId = String(a.id)
      assertGrantedBoard(rt, boardId, 'read')
      const page = rt.boards.getHistory(boardId, admin ? (a.limit ?? 50) : Math.min(a.limit ?? 30, 100), a.beforeTurnId)
      const turns = page.turns.map((turn) => syncBoardTurnLive(rt, boardId, turn))
      return {
        id: boardId,
        turns: admin ? turns : turns.map(projectBoardTurnForEmployee),
        nextBeforeTurnId: page.nextBeforeTurnId,
        totalTurns: page.totalTurns,
        ...(admin ? { clearedAt: page.clearedAt, deletedTurnIds: page.deletedTurnIds } : {}),
      }
    },
    'chats.board-turn': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      const admin = isAppAdministrator()
      const boardId = String(a.id)
      assertGrantedBoard(rt, boardId, 'read')
      const turn = syncBoardTurnLive(rt, boardId, rt.boards.getTurn(boardId, String(a.turnId)))
      return admin ? turn : projectBoardTurnForEmployee(turn)
    },
    'chats.board-turn-save': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const boardId = String(a.id)
      const saved = rt.boards.upsertTurn(boardId, {
        turnId: String(a.turnId),
        prompt: typeof a.prompt === 'string' ? a.prompt : undefined,
        wirePrompt: typeof a.wirePrompt === 'string' ? a.wirePrompt : undefined,
        turnKind: a.turnKind,
        quotedRef: a.quotedRef === null ? null : a.quotedRef,
        winnerKey: a.winnerKey === null ? null : typeof a.winnerKey === 'string' ? a.winnerKey : undefined,
        appliedPrefix: typeof a.appliedPrefix === 'string' ? a.appliedPrefix : undefined,
        skills: Array.isArray(a.skills) ? a.skills : undefined,
        targetKeys: Array.isArray(a.targetKeys) ? (a.targetKeys as string[]) : undefined,
        results: a.results && typeof a.results === 'object' ? a.results : undefined,
        createdAt: typeof a.createdAt === 'number' ? a.createdAt : undefined,
      })
      publishEvent('chats:changed', { kind: 'board-turn', boardId, turnId: saved.id })
      return saved
    },
    'chats.board-clear-history': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const boardId = String(a.id)
      const res = rt.boards.clearHistory(boardId, a.turnId)
      publishEvent('chats:changed', {
        kind: 'board-turn',
        boardId,
        cleared: true,
        ...(a.turnId ? { turnId: String(a.turnId) } : {}),
      })
      return res
    },
    'chats.board-synthesize': async ({ args: a }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      return await synthesizeBoardTurn(rt, {
        boardId: String(a.id),
        turnId: String(a.turnId),
        synthesizerId: String(a.synthesizerId),
        mode: a.mode,
        customPrompt: a.customPrompt,
        async: Boolean(a.async),
      })
    },
    'chats.board-request': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      return await submitBoardRequest(
        rt,
        String(a.id),
        String(a.prompt),
        String(a.clientRequestId),
        Array.isArray(a.targetKeys) ? (a.targetKeys as string[]) : undefined,
        publishEvent,
        Array.isArray(a.skillIds) ? (a.skillIds as string[]) : undefined,
      )
    },
    'chats.board-request-status': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await waitForBoardRequest(rt, String(a.id), String(a.clientRequestId), a.waitSeconds)
    },
    'chats.board-request-cancel': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      return getBoardRequest(rt, String(a.id), String(a.clientRequestId), true, publishEvent)
    },
    'chats.regenerate': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.regenerateRound({
        id: String(a.id),
        roundId: a.roundId,
        async: Boolean(a.async),
      })
    },
    'chats.round-edit': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return await rt.engine.editAndResendRound({
        id: String(a.id),
        roundId: String(a.roundId),
        prompt: String(a.prompt),
        async: Boolean(a.async),
      })
    },
    'chats.pin': async ({ args: a, publishEvent }) => {
      const rt = await ensureChatsRuntime()
      const current = rt.store.get(String(a.id))
      const nextPinned = typeof a.pinned === 'boolean' ? a.pinned : !Boolean(current.pinned)
      const updated = await rt.store.update(current.id, { pinned: nextPinned })
      publishEvent('chats:changed', { kind: 'character', characterId: updated.id })
      return updated
    },
    'chats.provider-modes': async ({ args: a }) => {
      const providerIds: ChatProviderId[] = a.providerId
        ? [a.providerId as ChatProviderId]
        : [...QUICK_DISPATCH_PROVIDER_IDS, 'claude_code']
      return {
        providers: providerIds.map((id) => {
          const profile = getProviderProfile(id)
          return {
            id,
            label: profile.label,
            shortLabel: profile.shortLabel,
            shortLabelZh: profile.shortLabelZh ?? profile.shortLabel,
            modes: getProviderModes(id).map((m) => ({
              id: m.id,
              label: m.label,
              labelZh: m.labelZh,
              shortLabel: m.shortLabel,
              shortLabelZh: m.shortLabelZh,
              description: m.description,
              descriptionZh: m.descriptionZh,
              icon: m.icon,
              ...(m.aliases?.length ? { aliases: [...m.aliases] } : {}),
              ...(m.isDefault ? { isDefault: true } : {}),
            })),
          }
        }),
        vendorRateLimit: {
          minGapMs: MIN_VENDOR_SEND_GAP_MS,
          baseGapMs: VENDOR_SEND_BASE_MS,
          jitterMs: VENDOR_SEND_JITTER_MS,
        },
      }
    },
    'chats.skill-list': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return {
        skills: rt.skills.list({
          query: typeof a.query === 'string' ? a.query : undefined,
          category: typeof a.category === 'string' ? a.category : undefined,
        }),
      }
    },
    'chats.skill-get': async ({ args: a }) => {
      const rt = await ensureChatsRuntime()
      return rt.skills.get(String(a.id))
    },
    'chats.skill-save': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const saved = rt.skills.save({
        id: a.id ? String(a.id) : undefined,
        slug: String(a.slug),
        name: String(a.name),
        description: typeof a.description === 'string' ? a.description : undefined,
        instructions: String(a.instructions),
        icon: a.icon,
        accent: a.accent,
        category: typeof a.category === 'string' ? a.category : undefined,
        pinned: typeof a.pinned === 'boolean' ? a.pinned : undefined,
        expectedRevision: a.expectedRevision,
      })
      publishEvent('chats:changed', { kind: 'skills', skillId: saved.id })
      return saved
    },
    'chats.skill-delete': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const deleted = rt.skills.delete(String(a.id))
      publishEvent('chats:changed', { kind: 'skills', skillId: deleted.id })
      return deleted
    },
    'chats.category-list': async ({ args: a }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      return rt.categories.list(a.scope as ChatsCategoryScope | undefined)
    },
    'chats.category-save': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const saved = rt.categories.save({
        id: a.id ? String(a.id) : undefined,
        scope: (a.scope as ChatsCategoryScope | undefined) ?? 'all',
        name: String(a.name),
        members: Array.isArray(a.members) ? (a.members as string[]) : undefined,
        include: a.include !== undefined ? a.include : undefined,
        excluded: Array.isArray(a.excluded) ? (a.excluded as string[]) : undefined,
        expectedRevision: typeof a.expectedRevision === 'number' ? a.expectedRevision : undefined,
      })
      publishEvent('chats:changed', {
        kind: 'categories',
        scope: saved.category.scope,
        categoryId: saved.category.id,
        revision: saved.revision,
      })
      return saved
    },
    'chats.category-delete': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const deleted = rt.categories.delete({
        id: String(a.id),
        scope: a.scope as ChatsCategoryScope | undefined,
      })
      publishEvent('chats:changed', {
        kind: 'categories',
        scope: deleted.scope,
        categoryId: deleted.id,
        revision: deleted.revision,
      })
      return deleted
    },
    'chats.category-assign': async ({ args: a, publishEvent }) => {
      requireAppAdministrator()
      const rt = await ensureChatsRuntime()
      const assigned = rt.categories.assign({
        scope: (a.scope as ChatsCategoryScope | undefined) ?? 'all',
        memberId: String(a.memberId),
        memberKind: a.memberKind,
        categoryIds: Array.isArray(a.categoryIds) ? (a.categoryIds as string[]) : [],
      })
      publishEvent('chats:changed', {
        kind: 'categories',
        scope: assigned.scope,
        memberId: assigned.memberId,
        revision: assigned.revision,
      })
      return assigned
    },
  },
}
