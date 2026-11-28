import { booleanSchema, nonemptySchema, objectSchema, textSchema } from './api-schema.ts'
import type { CliSpec } from './cli-contract.ts'

export const CHAT_PROVIDER_IDS = [
  'gemini',
  'chatgpt',
  'grok',
  'deepseek',
  'doubao',
  'qwen',
  'claude',
  'kimi',
  'perplexity',
  'aistudio',
  'fixture',
] as const

export type ChatProviderId = (typeof CHAT_PROVIDER_IDS)[number]

export type ChatProviderStatusKind =
  | 'checking'
  | 'waiting_extension'
  | 'ready'
  | 'unauthenticated'
  | 'challenge_blocked'
  | 'error'

export type ChatToolState = {
  id: string
  name: string
  icon: string
  active: boolean
  inMenu?: boolean
}

export type ChatProviderModelOption = {
  id: string
  name: string
  description?: string
  selected?: boolean
  disabled?: boolean
}

export type ChatChromeConversation = {
  id: string
  title: string
  url: string
  active?: boolean
}

export type ChatProviderView = {
  id: ChatProviderId
  name: string
  url: string
  icon: string
  accentHex: string
  authenticated: boolean
  status: ChatProviderStatusKind
  statusDetail: string
  enabledByDefault: boolean
  currentModel: string
  tools: ChatToolState[]
  supportsUpload: boolean
  supportsTempChat: boolean
}

export type ChatAttachmentDescriptor = {
  id: string
  name: string
  storedName: string
  path: string
  mimeType: string
  size: number
  url: string
  isImage: boolean
}

export type ChatRoundStatus = 'streaming' | 'done' | 'error' | 'interrupted'

export type ChatRound = {
  id: string
  prompt: string
  attachments: ChatAttachmentDescriptor[]
  assistantText: string
  status: ChatRoundStatus
  statusPhase?: string
  error?: string
  model?: string
  tools?: string[]
  sessionUrl?: string | null
  latencyMs?: number
  createdAt: string
  updatedAt: string
}

export type ChatCharacter = {
  id: string
  name: string
  avatar: string
  color?: string
  providerId: ChatProviderId
  sessionUrl: string | null
  model?: string
  tools: string[]
  forkedFromId?: string
  forkedAtRoundId?: string
  createdAt: string
  updatedAt: string
  rounds: ChatRound[]
}

export type ChatCharacterSummary = {
  id: string
  name: string
  avatar: string
  color?: string
  providerId: ChatProviderId
  sessionUrl: string | null
  model?: string
  tools: string[]
  forkedFromId?: string
  forkedAtRoundId?: string
  roundCount: number
  lastRoundStatus?: ChatRoundStatus
  lastPrompt?: string
  lastAssistantPreview?: string
  createdAt: string
  updatedAt: string
}

export type ChatsStreamEvent =
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'start'
      timestamp: number
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'status'
      phase: string
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'chunk'
      delta: string
      fullText: string
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'done'
      fullText: string
      currentUrl: string
      latencyMs: number
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'error'
      error: string
    }
  | {
      runId: string
      characterId?: string
      roundId?: string
      event: 'complete'
      completedCount: number
      failedCount: number
      aborted?: boolean
    }

export type ChatStatusSnapshot = {
  mode: string
  relayMode: string
  extensionConnected: boolean
  extensionDir: string
  extensionPort: number
  extensionHost: string
  accountEmail: string
  profileDir: string
  providers: ChatProviderView[]
}

const providerIdSchema = { enum: [...CHAT_PROVIDER_IDS] }
const colorHexSchema = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }
const stringListSchema = { type: 'array', items: nonemptySchema, maxItems: 30 }

export const CHATS_COMMANDS: {
  name: string
  args: string
  summary: string
  gui: string
  cli: CliSpec
  inputSchema: Record<string, unknown>
}[] = [
  {
    name: 'chats.status',
    args: '',
    summary: 'User or Secretary: read Web AI relay mode, Chrome extension connection, port and provider status',
    gui: 'Chats 中继状态',
    cli: {},
    inputSchema: objectSchema({}, []),
  },
  {
    name: 'chats.sync',
    args: '[--provider-id ID]',
    summary: 'User or Secretary: refresh Chrome login readiness and sidebar conversation metadata across providers',
    gui: '同步 Chrome 登录态',
    cli: {},
    inputSchema: objectSchema({ providerId: providerIdSchema }, []),
  },
  {
    name: 'chats.connect-devtools',
    args: '[--port N]',
    summary: 'User or Secretary: explicitly opt in to Chrome DevToolsActivePort hidden-target attachment',
    gui: '连接 Chrome DevTools',
    cli: {},
    inputSchema: objectSchema({ port: { type: 'integer', minimum: 1, maximum: 65535 } }, []),
  },
  {
    name: 'chats.providers',
    args: '[--refresh]',
    summary: 'User or Secretary: list Web AI providers and readiness status',
    gui: 'Web AI 服务列表',
    cli: {},
    inputSchema: objectSchema({ refresh: booleanSchema }, []),
  },
  {
    name: 'chats.list',
    args: '[--provider-id ID]',
    summary: 'User or Secretary: list strict 1-character-1-session Web AI characters',
    gui: 'Chats 角色列表',
    cli: {},
    inputSchema: objectSchema({ providerId: providerIdSchema }, []),
  },
  {
    name: 'chats.get',
    args: 'ID',
    summary: 'User or Secretary: read one Web AI character and its complete local transcript',
    gui: 'Chats 角色详情',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'chats.create',
    args: '--name NAME --provider-id PROVIDER [--avatar ID | --character NAME --avatar-style STYLE] [--color #RRGGBB] [--model M] [--tools JSON] [--session-url URL]',
    summary: 'User or Secretary: create a 1:1 Web AI character bound to one provider session',
    gui: '创建 Chats 角色',
    cli: { required: ['name', 'providerId'] },
    inputSchema: objectSchema(
      {
        name: nonemptySchema,
        providerId: providerIdSchema,
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
        color: colorHexSchema,
        model: textSchema,
        tools: stringListSchema,
        sessionUrl: { type: ['string', 'null'] },
      },
      ['name', 'providerId'],
    ),
  },
  {
    name: 'chats.update',
    args: 'ID [--name NAME] [--avatar ID | --character NAME --avatar-style STYLE] [--color #RRGGBB] [--model M] [--tools JSON]',
    summary: 'User or Secretary: update a Web AI character profile or preferred model/tools',
    gui: '编辑 Chats 角色',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema(
      {
        id: nonemptySchema,
        name: nonemptySchema,
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
        color: colorHexSchema,
        model: textSchema,
        tools: stringListSchema,
      },
      ['id'],
    ),
  },
  {
    name: 'chats.delete',
    args: 'ID',
    summary: 'User or Secretary: delete a Web AI character and close its isolated relay tab',
    gui: '删除 Chats 角色',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'chats.new-chat',
    args: 'ID [--keep-history]',
    summary: 'User or Secretary: start a fresh remote Web AI thread for this character',
    gui: '新建 Chats 对话',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema, keepHistory: booleanSchema }, ['id']),
  },
  {
    name: 'chats.fork',
    args: 'ID [--round-id ID] [--name NAME] [--avatar ID | --character NAME --avatar-style STYLE] [--color #RRGGBB]',
    summary: 'User or Secretary: fork a Web AI character up to a round into a brand-new independent cloned character',
    gui: 'Fork 克隆角色',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema(
      {
        id: nonemptySchema,
        roundId: nonemptySchema,
        name: nonemptySchema,
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
        color: colorHexSchema,
      },
      ['id'],
    ),
  },
  {
    name: 'chats.send',
    args: '--characters JSON [--prompt TEXT] [--attachments JSON] [--new-chat] [--model M] [--tools JSON] [--async]',
    summary: 'User or Secretary: send a prompt or attachments concurrently to one or more 1:1 Web AI characters and stream outputs',
    gui: '多角色并发发送',
    cli: { aliases: { characterIds: 'characters' }, required: ['characterIds'] },
    inputSchema: {
      ...objectSchema(
        {
          characterIds: { type: 'array', items: nonemptySchema, minItems: 1, maxItems: 50, uniqueItems: true },
          prompt: { type: 'string', maxLength: 100000 },
          attachments: { type: 'array', items: nonemptySchema, maxItems: 20 },
          newChat: booleanSchema,
          model: textSchema,
          tools: stringListSchema,
          async: booleanSchema,
        },
        ['characterIds'],
      ),
      anyOf: [
        { required: ['prompt'], properties: { prompt: { type: 'string', pattern: '\\S' } } },
        { required: ['attachments'], properties: { attachments: { type: 'array', minItems: 1 } } },
      ],
    },
  },
  {
    name: 'chats.follow',
    args: '[RUN_ID] [--character ID]',
    summary: 'User or Secretary: stream live chats:stream events for an active run or character until completion',
    gui: '跟踪 Chats 流式输出',
    cli: { positionals: ['runId'], aliases: { characterId: 'character' } },
    inputSchema: {
      ...objectSchema({ runId: nonemptySchema, characterId: nonemptySchema }, []),
      anyOf: [{ required: ['runId'] }, { required: ['characterId'] }],
    },
  },
  {
    name: 'chats.stop',
    args: '[--run-id ID] [--character-id ID]',
    summary: 'User or Secretary: abort active Web AI generation and click remote Stop button when connected',
    gui: '停止 Chats 生成',
    cli: {},
    inputSchema: objectSchema({ runId: nonemptySchema, characterId: nonemptySchema }, []),
  },
  {
    name: 'chats.history',
    args: 'ID [--limit N]',
    summary: 'User or Secretary: read saved transcript rounds for a Web AI character',
    gui: '读取 Chats 历史',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema(
      {
        id: nonemptySchema,
        limit: { type: 'integer', minimum: 1, maximum: 1000 },
      },
      ['id'],
    ),
  },
  {
    name: 'chats.models',
    args: '[--provider-id ID] [--character-id ID] [--refresh]',
    summary: 'User or Secretary: discover available models on a Web AI provider or character tab',
    gui: '读取 Web AI 模型列表',
    cli: {},
    inputSchema: objectSchema(
      {
        providerId: providerIdSchema,
        characterId: nonemptySchema,
        refresh: booleanSchema,
      },
      [],
    ),
  },
  {
    name: 'chats.model-set',
    args: 'CHARACTER_ID MODEL',
    summary: 'User or Secretary: switch active model on a Web AI character tab and persist selection',
    gui: '切换 Web AI 模型',
    cli: { positionals: ['characterId', 'model'], required: ['characterId', 'model'] },
    inputSchema: objectSchema({ characterId: nonemptySchema, model: nonemptySchema }, ['characterId', 'model']),
  },
  {
    name: 'chats.tool-toggle',
    args: 'CHARACTER_ID TOOL [--enabled true|false]',
    summary: 'User or Secretary: toggle a web-native AI tool/mode (think, web_search, deep_research, image, canvas, temp_chat)',
    gui: '切换 Web AI 工具开关',
    cli: { positionals: ['characterId', 'tool'], required: ['characterId', 'tool'], booleanValues: ['enabled'] },
    inputSchema: objectSchema(
      {
        characterId: nonemptySchema,
        tool: nonemptySchema,
        enabled: booleanSchema,
      },
      ['characterId', 'tool'],
    ),
  },
  {
    name: 'chats.chrome-sessions',
    args: 'PROVIDER_ID [--refresh]',
    summary: 'User or Secretary: scrape sidebar conversation history from Chrome for a Web AI provider',
    gui: 'Chrome 历史会话列表',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: objectSchema({ providerId: providerIdSchema, refresh: booleanSchema }, ['providerId']),
  },
  {
    name: 'chats.chrome-open',
    args: 'PROVIDER_ID [--url URL] [--title TITLE] [--character-id ID] [--name NAME] [--avatar ID | --character NAME --avatar-style STYLE]',
    summary: 'User or Secretary: open and import a Chrome sidebar conversation into a 1:1 Web AI character',
    gui: '导入 Chrome 会话',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: objectSchema(
      {
        providerId: providerIdSchema,
        url: textSchema,
        title: textSchema,
        characterId: nonemptySchema,
        name: textSchema,
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
      },
      ['providerId'],
    ),
  },
  {
    name: 'chats.attachment-upload',
    args: '[--name NAME --data-base64 B64 | --path PATH] [--mime-type MIME]',
    summary: 'User or Secretary: stage an attachment in APP_HOME/chats-web/attachments for Web AI prompt upload',
    gui: '上传 Chats 附件',
    cli: {},
    inputSchema: {
      ...objectSchema(
        {
          name: textSchema,
          mimeType: textSchema,
          dataBase64: nonemptySchema,
          path: nonemptySchema,
        },
        [],
      ),
      anyOf: [{ required: ['name', 'dataBase64'] }, { required: ['path'] }],
    },
  },
]
