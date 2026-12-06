import type { ChatAttachmentDescriptor } from '../../shared/chats'
import { resolveStagedAttachment, stageAttachment } from './attachments'
import { ChatBoardStore } from './boards'
import { ChatCategoryStore } from './categories'
import { wakeChromeRelay } from './chrome-launcher'
import { getChatsConfig } from './config'
import { ExtensionBridgeServer } from './ext-ws-server'
import { RelayEngine } from './relay-engine'
import { ChatSkillStore } from './skills'
import { ChatCharacterStore } from './store'
import type { ChatsConfig, ChatsEmitFn, ChatsFollowSnapshot } from './types'

export type ChatsRuntime = {
  config: ChatsConfig
  store: ChatCharacterStore
  boards: ChatBoardStore
  categories: ChatCategoryStore
  skills: ChatSkillStore
  extBridge: ExtensionBridgeServer
  engine: RelayEngine
  pendingConnect?: Promise<boolean>
  boundExtPort: number
}

let activeRuntime: ChatsRuntime | null = null
let startupPromise: Promise<ChatsRuntime> | null = null

export function startChatsRuntime(
  emit: ChatsEmitFn = () => {},
  overrides: Partial<ChatsConfig> = {},
): Promise<ChatsRuntime> {
  if (startupPromise) return startupPromise

  const config = getChatsConfig(overrides)
  const store = new ChatCharacterStore(config.chatsRootDir)
  store.recoverInterruptedRounds()
  const boards = new ChatBoardStore(config.chatsRootDir)
  const categories = new ChatCategoryStore(config.chatsRootDir)
  const skills = new ChatSkillStore(config.chatsRootDir)

  const extBridge = new ExtensionBridgeServer()
  const engine = new RelayEngine(config, store, {
    extBridge,
    emit,
    skills,
  })

  const runtime: ChatsRuntime = {
    config,
    store,
    boards,
    categories,
    skills,
    extBridge,
    engine,
    boundExtPort: 0,
  }
  activeRuntime = runtime

  startupPromise = (async () => {
    if (!config.fixtureMode && process.env.AEXUS_BOT_CHATS_DISABLE_EXT !== '1') {
      runtime.boundExtPort = await extBridge.listen(config.host, config.port, '/ext-ws')
    }
    await engine.start({ checkProviders: false })
    return runtime
  })()

  return startupPromise
}

export async function ensureChatsRuntime(): Promise<ChatsRuntime> {
  if (startupPromise) return await startupPromise
  if (activeRuntime) return activeRuntime
  throw Error('Chats runtime is not started')
}

export async function connectChatsChrome(): Promise<boolean> {
  const rt = await ensureChatsRuntime()
  const bridge = rt.extBridge
  if (bridge.connected) return true
  if (!bridge.boundPort || rt.config.fixtureMode) return false
  if (!rt.pendingConnect) {
    rt.pendingConnect = (async () => {
      if (!await wakeChromeRelay(rt.config)) return false
      if (bridge.connected) return true
      return new Promise<boolean>(resolve => {
        const done = () => {
          clearTimeout(timer)
          bridge.off('connected', done)
          resolve(bridge.connected)
        }
        const timer = setTimeout(done, 8000)
        bridge.once('connected', done)
      })
    })().finally(() => { rt.pendingConnect = undefined })
  }
  return rt.pendingConnect
}

export async function stopChatsRuntime(): Promise<void> {
  const pending = startupPromise
  const current = activeRuntime
  startupPromise = null
  activeRuntime = null
  if (pending) {
    await pending.catch(() => {})
  }
  if (!current) return
  await current.engine.stop().catch(() => {})
  current.extBridge.close()
  await current.store.flush().catch(() => {})
  current.store.close()
}

export function getChatsRuntime(): ChatsRuntime {
  if (!activeRuntime) {
    throw Error('Chats runtime is not started')
  }
  return activeRuntime
}

export async function getChatsFollowSnapshot(opts: { runId?: string; characterId?: string }): Promise<ChatsFollowSnapshot> {
  const rt = await ensureChatsRuntime()
  return rt.engine.getFollowSnapshot(opts)
}

export async function stageChatsAttachment(input: {
  name?: string
  mimeType?: string
  dataBase64?: string
  path?: string
}): Promise<ChatAttachmentDescriptor> {
  const { config } = await ensureChatsRuntime()
  return stageAttachment(input, config.attachmentsDir)
}

export function resolveChatsAttachment(
  storedName: string,
  opts: { allowAbsolute?: boolean } = {},
): {
  id: string
  storedName: string
  fullPath: string
  mimeType: string
  name: string
} {
  const { config } = getChatsRuntime()
  return resolveStagedAttachment(storedName, config.attachmentsDir, opts)
}

export { getChatsConfig, resolveExtensionDir } from './config'
export { ExtensionBridgeServer } from './ext-ws-server'
export { CDPClient } from './cdp-client'
export { HeadlessChromeLauncher, readLiveDevToolsEndpoint, reapStaleHeadlessChrome } from './chrome-launcher'
export { discoverChromeProfile, syncChromeProfile, copySqliteSafe } from './profile-sync'
export { ChatCharacterStore } from './store'
export { ChatBoardStore } from './boards'
export { ChatCategoryStore } from './categories'
export { ChatSkillStore } from './skills'
export { RelayEngine } from './relay-engine'
export { stageAttachment, resolveStagedAttachment } from './attachments'
export { guessMimeType, MIME_MAP } from './web-features'
export * from './adapters/index'
