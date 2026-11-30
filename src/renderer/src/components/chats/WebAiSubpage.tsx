import { lazy, memo, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { randomAvatar } from '../../../../shared/avatars'
import {
  CHAT_PROVIDER_IDS,
  type ChatAttachmentDescriptor,
  type ChatAxStatus,
  type ChatCharacter,
  type ChatCharacterSummary,
  type ChatChromeConversation,
  type ChatProviderId,
  type ChatProviderModelOption,
  type ChatRound,
  type ChatStatusSnapshot,
  type ChatsStreamEvent,
  type ChatToolState,
  type ChatTransportMode,
  type WebAiChatGroupView,
} from '../../../../shared/chats'
import { DEFAULT_AVATAR, type AvatarKind } from '../../../../shared/office'
import { api } from '../../api'
import { emitAmbientFeedback } from '../../chat/ambientFeedback'
import { useComposerHeight } from '../../chat/useComposerHeight'
import { useI18n } from '../../i18n'
import { activeDialog, useDialogFocus } from '../../office/useDialogFocus'
import { isImeComposing } from '../../utils/clientPlatform'
import '../../styles/chats-web.css'
import { useEnabledAvatars } from '../AvatarCatalog'
import { ComposerTools } from '../ComposerTools'
import { Icon } from '../Icon'
import { GroupMonogram } from '../GroupAvatar'
import { MessageMenu, messageContextAnchor } from '../MessageMenu'
import { PortraitImage } from '../PortraitImage'
import { WebAiMarkdown } from './WebAiMarkdown'
import type { CategoryCandidate, ChatsCategory } from './ChatsCategories'
import {
  EMPTY_BATCH_DRAFT, useWebAiOutbox, WebAiBatchDialog, WebAiEditQueuedDialog, WebAiOutbox,
  type BatchDraft, type OutboxMessage,
} from './WebAiOutbox'
import { useWebAiSessions } from './useWebAiSessions'
import { NativeComposerChips, NativeComposerOptions, useNativeComposerPicker } from './NativeComposerPicker'
import { WebAiGridReply, WebAiTranscript, type WebAiOutgoingMessage } from './WebAiTranscript'
import { WebAiGroupEditor, WebAiGroupTranscript } from './WebAiGroups'
import { ChatsTransport } from './ChatsTransport'

type Props = {
  active: boolean
  status: ChatStatusSnapshot | null
  loading: boolean
  error: string
  onRefreshStatus: () => Promise<void>
  category?: ChatsCategory
  onShowAll: () => void
  onCatalog: (items: CategoryCandidate[]) => void
  onOrganize: (id: string) => void
  themeToggle?: ReactNode
}

const PROVIDER_META: Record<ChatProviderId, { label: string; color: string }> = {
  gemini: { label: 'Gemini', color: '#4285f4' },
  chatgpt: { label: 'ChatGPT', color: '#10a37f' },
  grok: { label: 'Grok', color: '#111827' },
  deepseek: { label: 'DeepSeek', color: '#4d6bfe' },
  doubao: { label: 'Doubao', color: '#2563eb' },
  qwen: { label: 'Qwen', color: '#6366f1' },
  claude: { label: 'Claude', color: '#d97757' },
  kimi: { label: 'Kimi', color: '#0f172a' },
  perplexity: { label: 'Perplexity', color: '#20b8cd' },
  aistudio: { label: 'AI Studio', color: '#1a73e8' },
  fixture: { label: 'Fixture', color: '#64748b' },
}

const DEFAULT_TOOLS = [
  { id: 'think', label: 'Think', labelZh: '深度思考' },
  { id: 'web_search', label: 'Web Search', labelZh: '联网搜索' },
  { id: 'deep_research', label: 'Deep Research', labelZh: '深度研究' },
  { id: 'image', label: 'Image', labelZh: '生图' },
  { id: 'canvas', label: 'Canvas', labelZh: '画布' },
  { id: 'temp_chat', label: 'Temp Chat', labelZh: '临时对话' },
]

const SLASH_COMMANDS = [
  { cmd: '/new', desc: 'Start a fresh remote chat', descZh: '新建远端会话' },
  { cmd: '/fork', desc: 'Fork active character into a clone', descZh: 'Fork 克隆当前角色' },
  { cmd: '/model', desc: 'Switch active model', descZh: '切换当前模型' },
  { cmd: '/think', desc: 'Toggle Deep Think tool', descZh: '切换深度思考' },
  { cmd: '/search', desc: 'Toggle Web Search tool', descZh: '切换联网搜索' },
  { cmd: '/research', desc: 'Toggle Deep Research tool', descZh: '切换深度研究' },
  { cmd: '/image', desc: 'Toggle Image Generation tool', descZh: '切换生图' },
  { cmd: '/canvas', desc: 'Toggle Canvas tool', descZh: '切换画布' },
  { cmd: '/temp', desc: 'Toggle Temp Chat tool', descZh: '切换临时对话' },
  { cmd: '/translate', desc: 'Translate prompt or reply', descZh: '翻译模式' },
  { cmd: '/clear', desc: 'Clear composer input', descZh: '清空输入框' },
  { cmd: '/focus', desc: 'Switch to Focus single-chat mode', descZh: '切换专注单聊模式' },
  { cmd: '/grid', desc: 'Switch to Multi-Session Grid mode', descZh: '切换多会话并行网格' },
  { cmd: '/stop', desc: 'Stop active generation', descZh: '停止当前生成' },
  { cmd: '/sync', desc: 'Sync Chrome login status', descZh: '同步 Chrome 登录态' },
  { cmd: '/copy-all', desc: 'Copy all visible replies', descZh: '复制全部回复' },
]

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'))
    reader.readAsDataURL(file)
  })
}

function getLatestRound(char: ChatCharacter | undefined): ChatRound | undefined {
  if (!char || !char.rounds.length) return undefined
  return char.rounds[char.rounds.length - 1]
}

type Draft = WebAiOutgoingMessage
type WebAiRun = {
  key: string
  targets: string[]
  id?: string
  completed: Map<string, boolean>
  stopRequested?: boolean
}
type PendingSubmission = {
  message: WebAiOutgoingMessage
  lastRoundIds: Record<string, string | undefined>
  roundIds?: Record<string, string>
}
type WebAiOptions = { models: ChatProviderModelOption[]; currentModel: string; tools: ChatToolState[] }
const EMPTY_DRAFT: Draft = { prompt: '', attachments: [] }
const NO_TARGETS: string[] = []
const AvatarPicker = lazy(() => import('../AvatarPicker').then((module) => ({ default: module.AvatarPicker })))

function mergeDrafts(first: Draft, second: Draft): Draft {
  return {
    prompt: first.prompt === second.prompt ? first.prompt : [first.prompt, second.prompt].filter(Boolean).join('\n'),
    attachments: [...new Map([...first.attachments, ...second.attachments].map((file) => [file.id, file])).values()],
    composerSelections: [...new Map([...(first.composerSelections ?? []), ...(second.composerSelections ?? [])]
      .map(choice => [`${choice.kind}:${choice.label}`, choice])).values()].slice(0, 6),
  }
}

export const WebAiSubpage = memo(function WebAiSubpage({
  active,
  status,
  loading,
  error,
  onRefreshStatus,
  category,
  onShowAll,
  onCatalog,
  onOrganize,
  themeToggle,
}: Props) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const availableAvatars = useEnabledAvatars()

  const [sidebarTab, setSidebarTab] = useState<'characters' | 'web'>('characters')
  const [search, setSearch] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>(NO_TARGETS)
  const [focusedId, setFocusId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'grid' | 'focus' | 'group'>('focus')
  const [groupId, setGroupId] = useState<string>()
  const [groupEditor, setGroupEditor] = useState<'new' | WebAiChatGroupView>()
  const [transportPanel, setTransportPanel] = useState(false)
  const [axStatus, setAxStatus] = useState<ChatAxStatus>()
  const [transportSaving, setTransportSaving] = useState(false)
  const [transportError, setTransportError] = useState('')
  const [mobileDirectoryOpen, setMobileDirectoryOpen] = useState(true)
  const [gridCols, setGridCols] = useState<1 | 2 | 3>(2)

  // Modals & inline actions
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newProvider, setNewProvider] = useState<ChatProviderId>('gemini')
  const [newAvatar, setNewAvatar] = useState<AvatarKind>()
  const [avatarTarget, setAvatarTarget] = useState<'new' | ChatCharacterSummary | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [actionsMenu, setActionsMenu] = useState<{
    id: string | null
    trigger: HTMLElement
    anchor: ReturnType<typeof messageContextAnchor>
  } | null>(null)
  const [findFor, setFindFor] = useState<string>()
  const searchRef = useRef<HTMLInputElement>(null)
  const [deleteTarget, setDeleteTarget] = useState<ChatCharacterSummary | null>(null)
  const [readerModal, setReaderModal] = useState<{ title: string; text: string } | null>(null)
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)

  // Models & Chrome History
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [optionsFor, setOptionsFor] = useState<string | null>(null)
  const [options, setOptions] = useState<(WebAiOptions & { id: string }) | null>(null)
  const [chromeProvider, setChromeProvider] = useState<ChatProviderId>('gemini')
  const [chromeSessions, setChromeSessions] = useState<ChatChromeConversation[]>([])
  const [chromeLoading, setChromeLoading] = useState(false)
  const [openingChrome, setOpeningChrome] = useState(false)
  const [creating, setCreating] = useState(false)
  const [changing, setChanging] = useState<string | null>(null)
  const [freshContext, setFreshContext] = useState<string | null>(null)

  const [draftStorageKey] = useState(() =>
    `aexus.web-ai-drafts:${api.mode === 'web' ? sessionStorage.getItem('aexus-bot-client') : 'desktop'}`,
  )
  const { outboxes, current: outboxesRef, update: updateOutbox } = useWebAiOutbox(`${draftStorageKey}:outbox`)
  const directMessages = useRef(new Set<string>())
  const outboxDeadlines = useRef(new Map<string, number>())
  const batchStorageKey = `${draftStorageKey}:batch`
  const [batchDrafts, setBatchDrafts] = useState<Record<string, BatchDraft>>(() => {
    try { return JSON.parse(localStorage.getItem(batchStorageKey) ?? '{}') ?? {} }
    catch { return {} }
  })
  useEffect(() => {
    try {
      if (Object.keys(batchDrafts).length) localStorage.setItem(batchStorageKey, JSON.stringify(batchDrafts))
      else localStorage.removeItem(batchStorageKey)
    } catch {
      // The current window still keeps the drafts.
    }
  }, [batchDrafts, batchStorageKey])
  const [batchOpen, setBatchOpen] = useState<string>()
  const [queuedEdit, setQueuedEdit] = useState<{ key: string; message: OutboxMessage }>()
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => {
    try { return JSON.parse(localStorage.getItem(draftStorageKey) ?? '{}') ?? {} }
    catch { return {} }
  })
  const latestDrafts = useRef(drafts)
  latestDrafts.current = drafts
  const unconfirmedDrafts = useRef<Record<string, Draft>>({})
  const [uploads, setUploads] = useState<Record<string, number>>({})
  const [pendingSubmissions, setPendingSubmissions] = useState<Record<string, PendingSubmission>>({})
  const activeRuns = useRef<Record<string, WebAiRun>>({})
  const [runs, setRuns] = useState<Record<string, WebAiRun>>({})
  const [actionError, setActionError] = useState('')
  const [setupOpen, setSetupOpen] = useState(false)
  const [copiedPath, setCopiedPath] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const [followRequest, followLatest] = useState(0)
  const uploadCounts = useRef<Record<string, number>>({})
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const composing = useRef(false)
  const characterChange = useRef<string | null>(null)
  const chromeRequest = useRef(0)
  const finishRun = useCallback((id: string, succeeded: boolean) => {
    for (const run of Object.values(activeRuns.current)) {
      if (!run.id) run.completed.set(id, succeeded)
      else if (run.id === id) {
        if (!succeeded) updateOutbox(run.key, (box) => box.messages.length ? { ...box, paused: true } : box)
        delete activeRuns.current[run.key]
        setRuns({ ...activeRuns.current })
      }
    }
  }, [updateOutbox])
  const { characters, groups, catalogReady, detailsById, replies, loadError, loadCharacters, loadCharacterDetail, watch } =
    useWebAiSessions(active, finishRun)
  const currentGroup = viewMode === 'group' ? groups.find(group => group.id === groupId) : undefined
  const summaries = useMemo(() => new Map([...characters, ...groups.flatMap(group => group.conversations)].map(summary => [summary.id, summary])), [characters, groups])
  const focusSummary = characters.find((c) => c.id === focusedId) ?? characters[0]
  const focusId = focusSummary?.id
  const axSelected = viewMode === 'focus' && focusSummary?.transport === 'mac_ax'
  const axReady = Boolean(axStatus?.trusted && axStatus.chromeRunning)
  const refreshAx = useCallback(async (requestAccess = false) => {
    try { setAxStatus(await api.call<ChatAxStatus>('chats.ax-status', { requestAccess })); setTransportError('') }
    catch (cause) { setTransportError((cause as Error).message) }
  }, [])
  const watchAx = transportPanel || characters.some(character => character.transport === 'mac_ax')
  useEffect(() => {
    if (!active || !watchAx) return
    const refresh = () => { void refreshAx() }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [active, refreshAx, watchAx, transportPanel])

  const chooseTransport = async (transport: ChatTransportMode) => {
    if (!focusId || transportSaving || focusSummary?.transport === transport) return
    setTransportSaving(true)
    setTransportError('')
    try {
      await api.call('chats.update', { id: focusId, transport })
      await loadCharacters()
    } catch (cause) {
      setTransportError((cause as Error).message)
    } finally { setTransportSaving(false) }
  }
  const activeFocusChar = focusId ? detailsById[focusId] : undefined
  const findOpen = Boolean(viewMode === 'focus' && focusId && findFor === focusId)
  const openFind = useCallback(() => {
    if (!focusId) return
    setFindFor(focusId)
    setMobileDirectoryOpen(false)
    requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true })
      searchRef.current?.select()
    })
  }, [focusId])
  const closeFind = useCallback(() => {
    setFindFor(undefined)
    composerRef.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (!active || viewMode !== 'focus' || !focusId) return
    const find = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
          event.key.toLowerCase() !== 'f' || isImeComposing(event) || activeDialog()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      openFind()
    }
    window.addEventListener('keydown', find, true)
    return () => window.removeEventListener('keydown', find, true)
  }, [active, focusId, openFind, viewMode])
  const optionsOpen = viewMode === 'focus' && !axSelected && Boolean(focusId && optionsFor === focusId)
  const connected = status?.transportConnected ??
    Boolean(status?.extensionConnected || ['fixture', 'live_devtools', 'headless_snapshot'].includes(status?.relayMode ?? ''))
  const focusProvider = status?.providers.find((provider) => provider.id === focusSummary?.providerId)
  const requiresSignIn = focusProvider?.status === 'unauthenticated' || focusProvider?.status === 'challenge_blocked'
  const focusCanConnect = connected || focusSummary?.providerId === 'fixture'
  const focusOptions = focusCanConnect && options?.id === focusId ? options : null
  useEffect(() => {
    if (catalogReady) setFocusId((id) => characters.some((character) => character.id === id) ? id : characters[0]?.id ?? null)
  }, [catalogReady, characters])
  const targetCharacterIds = useMemo(() => {
    if (currentGroup) return currentGroup.sessions.filter(member => currentGroup.memberIds.includes(member.characterId)).map(member => member.sessionId)
    if (viewMode === 'focus') return focusId ? [focusId] : NO_TARGETS
    if (viewMode === 'group') return NO_TARGETS
    return selectedIds.filter((id) => characters.some((c) => c.id === id))
  }, [currentGroup, viewMode, focusId, selectedIds, characters])
  const watchedIds = useMemo(() => currentGroup ? currentGroup.conversations.map(member => member.id) : targetCharacterIds, [currentGroup, targetCharacterIds])

  const pendingFor = (id: string) => {
    const pendingSubmission = Object.values(pendingSubmissions).reverse().find((pending) => id in pending.lastRoundIds)
    if (!pendingSubmission) return
    const character = detailsById[id]
    const roundId = pendingSubmission.roundIds?.[id]
    if (roundId) {
      return character?.rounds.some((round) => round.id === roundId) ? undefined : pendingSubmission.message
    }
    // Core can publish the saved round before the send acknowledgement reaches this client.
    const latest = getLatestRound(character)
    const message = pendingSubmission.message
    if (latest && latest.id !== pendingSubmission.lastRoundIds[id] && latest.prompt === message.prompt &&
        latest.attachments.length === message.attachments.length &&
        latest.attachments.every((file, index) => file.id === message.attachments[index].id)) return
    return message
  }

  useEffect(() => {
    setPendingSubmissions((prev) => {
      const remaining = Object.entries(prev).filter(([, pending]) => !pending.roundIds ||
        Object.entries(pending.roundIds).some(([id, roundId]) => !detailsById[id]?.rounds.some((round) => round.id === roundId)),
      )
      return remaining.length === Object.keys(prev).length ? prev : Object.fromEntries(remaining)
    })
  }, [detailsById, pendingSubmissions])

  useEffect(() => watch(active ? watchedIds : NO_TARGETS), [active, watchedIds, watch])

  useEffect(() => api.onEvent((event) => {
    if (event.channel !== 'client:connected') return
    for (const { id } of Object.values(activeRuns.current)) {
      if (!id) continue
      void api.call<{ active: boolean; events: ChatsStreamEvent[] }>('chats.follow', { runId: id })
        .then((snapshot) => {
          if (!snapshot.active) {
            const last = snapshot.events.at(-1)
            finishRun(id, last?.event === 'complete' && last.failedCount === 0 && !last.aborted)
            void loadCharacters()
          }
        }).catch(() => {})
    }
  }), [finishRun, loadCharacters])

  const chooseMode = (mode: 'grid' | 'focus') => {
    if (mode === 'grid' && !selectedIds.length) setMobileDirectoryOpen(true)
    setFindFor(undefined)
    setViewMode(mode)
  }
  const openCharacter = useCallback((id: string) => {
    setFocusId(id)
    setFindFor(undefined)
    setViewMode('focus')
    setMobileDirectoryOpen(false)
    setActionError('')
    if (matchMedia('(pointer: fine)').matches) {
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
    }
  }, [])
  const openGroup = (id: string) => {
    setGroupId(id)
    setViewMode('group')
    setFindFor(undefined)
    setMobileDirectoryOpen(false)
    setActionError('')
  }
  const draftKey = currentGroup?.id ?? (viewMode === 'focus' ? focusId ?? 'empty' : 'grid')
  const currentOutbox = outboxes[draftKey]
  const batchDraftKey = viewMode === 'grid' ? `grid:${[...targetCharacterIds].sort().join(',')}` : draftKey
  const currentBatchDraft = batchDrafts[batchDraftKey] ?? EMPTY_BATCH_DRAFT
  const batchDraftCount = currentBatchDraft.rows.filter((row) => row.trim()).length +
    currentBatchDraft.list.split(/\r?\n/).filter((line) => line.trim()).length
  const setBatchDraft = (next: BatchDraft) => setBatchDrafts((previous) => {
    const { [batchDraftKey]: _removed, ...other } = previous
    return next.list.trim() || next.rows.some((text) => text.trim()) || next.rows.length !== EMPTY_BATCH_DRAFT.rows.length
      ? { ...other, [batchDraftKey]: next }
      : other
  })
  const scopedRun = runs[draftKey]
  const sending = Boolean(scopedRun)
  const stopping = Boolean(scopedRun?.stopRequested)
  const overlappingRun = !scopedRun && Object.values(runs).some((run) =>
    run.targets.some((id) => targetCharacterIds.includes(id)),
  )
  const { prompt, attachments, composerSelections = [] } = drafts[draftKey] ?? EMPTY_DRAFT
  const needsRelay = targetCharacterIds.length ? targetCharacterIds.some((id) => {
    const recipient = summaries.get(id)
    return recipient?.providerId !== 'fixture' && (recipient?.transport === 'mac_ax' ? !axReady : !connected)
  }) : !connected
  const slashInput = viewMode !== 'group' && /^\/\S*$/.test(prompt) ? prompt.toLowerCase() : ''
  const slashMatches = useMemo(() => slashInput ? SLASH_COMMANDS.filter((item) => item.cmd.startsWith(slashInput)) : [], [slashInput])
  const updateDraft = (update: (draft: Draft) => Draft, key = draftKey) => {
    setDrafts((prev) => ({ ...prev, [key]: update(prev[key] ?? EMPTY_DRAFT) }))
  }
  const nativeTarget = active && viewMode === 'focus' && !axSelected && focusSummary && focusSummary.providerId !== 'fixture'
    ? { id: focusSummary.id, binding: focusSummary.sessionUrl, command: 'chats.composer-options' as const } : undefined
  const nativePicker = useNativeComposerPicker({ target: nativeTarget, input: composerRef, text: prompt, selections: composerSelections,
    update: (text, selections) => updateDraft(draft => ({ ...draft, prompt: text, composerSelections: selections })) })
  const showSlashPalette = !slashDismissed && slashMatches.length > 0 && nativePicker.choices.length === 0
  const activeSlash = slashMatches[slashIndex] ?? slashMatches[0]
  useEffect(() => {
    if (showSlashPalette && activeSlash) {
      document.getElementById(`chats-command-${activeSlash.cmd.slice(1)}`)?.scrollIntoView({ block: 'nearest' })
    }
  }, [activeSlash, showSlashPalette])
  const uploading = (uploads[draftKey] ?? 0) > 0
  const setPrompt = (value: string) => updateDraft((draft) => ({ ...draft, prompt: value }))
  useComposerHeight(composerRef, prompt, active, draftKey)

  const saveDrafts = useCallback(() => {
    const drafts = { ...latestDrafts.current }
    for (const [key, pending] of Object.entries(unconfirmedDrafts.current)) {
      drafts[key] = mergeDrafts(pending, drafts[key] ?? EMPTY_DRAFT)
    }
    const entries = Object.entries(drafts).filter(([, draft]) => draft.prompt || draft.attachments.length)
    try {
      if (entries.length) localStorage.setItem(draftStorageKey, JSON.stringify(Object.fromEntries(entries)))
      else localStorage.removeItem(draftStorageKey)
    } catch {
      // The in-memory draft remains usable when browser storage is unavailable.
    }
  }, [draftStorageKey])
  useEffect(() => {
    const timer = window.setTimeout(saveDrafts, 200)
    return () => window.clearTimeout(timer)
  }, [drafts, runs, saveDrafts])
  useEffect(() => {
    window.addEventListener('pagehide', saveDrafts)
    return () => {
      window.removeEventListener('pagehide', saveDrafts)
      saveDrafts()
    }
  }, [saveDrafts])

  // Discover remote controls only after the user opens them. Merely reading local history must not create a Chrome tab.
  useEffect(() => {
    if (!active || !optionsOpen || !focusId || !focusCanConnect) return
    let current = true
    setOptionsLoading(true)
    void api.call<WebAiOptions>('chats.models', { characterId: focusId }).then((res) => {
      if (current) setOptions({ ...res, id: focusId })
    }).catch((cause) => {
      if (current) setActionError((cause as Error).message)
    }).finally(() => {
      if (current) setOptionsLoading(false)
    })
    return () => { current = false }
  }, [active, optionsOpen, focusId, focusCanConnect])

  const loadChromeSessions = useCallback(async (prov: ChatProviderId, refresh = false) => {
    const request = ++chromeRequest.current
    setChromeLoading(true)
    setActionError('')
    try {
      const res = await api.call<{
        sessions?: ChatChromeConversation[]
        conversations?: ChatChromeConversation[]
      }>('chats.chrome-sessions', { providerId: prov, refresh })
      if (request === chromeRequest.current) setChromeSessions(res.conversations ?? res.sessions ?? [])
    } catch (cause) {
      if (request === chromeRequest.current) setActionError((cause as Error).message)
    } finally {
      if (request === chromeRequest.current) setChromeLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && sidebarTab === 'web' && (connected || chromeProvider === 'fixture')) {
      setChromeSessions([])
      void loadChromeSessions(chromeProvider)
      return () => { chromeRequest.current++ }
    }
  }, [active, connected, sidebarTab, chromeProvider, loadChromeSessions])

  useEffect(() => {
    onCatalog([...characters.map((character) => ({
      id: character.id,
      title: character.name,
      description: PROVIDER_META[character.providerId].label,
      avatar: <PortraitImage avatar={character.avatar} className="chats-character-avatar" />,
    })), ...groups.map(group => ({ id: group.id, title: group.name, description: isZh ? 'Chats 群组' : 'Chats group' }))])
  }, [characters, groups, isZh, onCatalog])

  const categoryId = category?.id
  useEffect(() => {
    if (categoryId) setSidebarTab('characters')
  }, [categoryId])

  const filteredCharacters = useMemo(() => {
    const q = search.trim().toLowerCase()
    const members = category ? new Set(category.members) : undefined
    return characters.filter((character) =>
      (!members || members.has(character.id)) && (!q ||
        character.name.toLowerCase().includes(q) ||
        character.providerId.toLowerCase().includes(q) ||
        PROVIDER_META[character.providerId].label.toLowerCase().includes(q)),
    )
  }, [category, characters, search])

  useEffect(() => {
    if (!active) setAvatarTarget(null)
  }, [active])

  const changeAvatar = async (avatar: AvatarKind) => {
    if (avatarTarget === 'new') {
      setNewAvatar(avatar)
    } else if (avatarTarget && avatarTarget.avatar !== avatar) {
      await api.call('chats.update', { id: avatarTarget.id, avatar })
    }
  }

  const startCreate = () => {
    if (!newAvatar && availableAvatars.length) setNewAvatar(randomAvatar(availableAvatars))
    setCreateOpen(true)
  }

  const handleCreateCharacter = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newName.trim()
    if (!trimmed || creating) return
    setCreating(true)
    setActionError('')
    try {
      const created = await api.call<ChatCharacter>('chats.create', {
        name: trimmed,
        providerId: newProvider,
        avatar: newAvatar,
        color: PROVIDER_META[newProvider]?.color ?? '#4285f4',
      })
      setCreateOpen(false)
      setNewName('')
      setNewAvatar(undefined)
      openCharacter(created.id)
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    } finally {
      setCreating(false)
    }
  }

  const handleRenameSubmit = async (id: string) => {
    const trimmed = renameDraft.trim()
    if (!trimmed || trimmed === characters.find((character) => character.id === id)?.name) return
    try {
      await api.call<ChatCharacter>('chats.update', { id, name: trimmed })
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return
    const targetId = deleteTarget.id
    setDeleteTarget(null)
    if (hasQueuedFor(targetId)) {
      setActionError(isZh ? '请先处理该会话的待发送消息。' : 'Resolve the queued messages before deleting this chat.')
      return
    }
    try {
      await api.call('chats.delete', { id: targetId })
      setSelectedIds((prev) => prev.filter((id) => id !== targetId))
      setDrafts(({ [targetId]: _removed, ...rest }) => rest)
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleFork = useCallback(async (id: string, roundId?: string) => {
    try {
      const forked = await api.call<ChatCharacter>('chats.fork', {
        id,
        ...(roundId ? { roundId } : {}),
      })
      openCharacter(forked.id)
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }, [loadCharacters, openCharacter])

  const changeCharacter = async (id: string, change: () => Promise<unknown>) => {
    if (characterChange.current || Object.values(activeRuns.current).some((run) => run.targets.includes(id))) return
    characterChange.current = id
    setChanging(id)
    setActionError('')
    try {
      await change()
      await loadCharacterDetail(id)
    } catch (cause) {
      setActionError((cause as Error).message)
    } finally {
      characterChange.current = null
      setChanging(null)
    }
  }

  const hasQueuedFor = (id: string) =>
    Object.values(outboxesRef.current).some((box) => box.messages.some((message) => message.targets.includes(id)))

  const handleNewChat = (id: string) => {
    if (hasQueuedFor(id)) {
      setActionError(isZh ? '请先处理该会话的待发送消息。' : 'Resolve the queued messages before starting a new chat.')
      return
    }
    return changeCharacter(id, async () => {
      await api.call('chats.new-chat', { id, keepHistory: true })
      setFreshContext(id)
    })
  }

  const handleModelChange = (characterId: string, model: string) =>
    changeCharacter(characterId, () => api.call('chats.model-set', { characterId, model }))

  const handleToolToggle = (characterId: string, toolId: string) => {
    const currentTools = detailsById[characterId]?.tools ?? []
    const enabled = !currentTools.includes(toolId)
    return changeCharacter(characterId, () => api.call('chats.tool-toggle', { characterId, tool: toolId, enabled }))
  }

  const handleStageFiles = async (files: FileList | File[]) => {
    const key = draftKey
    const batch = Array.from(files)
    const changeCount = (count: number) => {
      uploadCounts.current[key] = (uploadCounts.current[key] ?? 0) + count
      setUploads((prev) => ({ ...prev, [key]: uploadCounts.current[key] }))
    }
    setActionError('')
    changeCount(batch.length)
    try {
      for (const file of batch) {
        try {
          const dataBase64 = await fileToBase64(file)
          const staged = await api.call<ChatAttachmentDescriptor>('chats.attachment-upload', {
            name: file.name || 'clipboard.png',
            mimeType: file.type || 'application/octet-stream',
            dataBase64,
          })
          const { id, name } = staged
          updateDraft((draft) => ({ ...draft, attachments: [...draft.attachments, { id, name }] }), key)
        } catch (cause) {
          setActionError(`${file.name}: ${(cause as Error).message}`)
        }
      }
    } finally {
      changeCount(-batch.length)
    }
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (axSelected) return
    const items = Array.from(e.clipboardData?.items ?? [])
    const files: File[] = []
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0 && !e.clipboardData.getData('text/plain')) {
      e.preventDefault()
      void handleStageFiles(files)
    }
  }

  const copyReply = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      emitAmbientFeedback({ icon: 'check', tone: 'success', label: isZh ? '已复制' : 'Copied to clipboard' })
    } catch {
      emitAmbientFeedback({ icon: 'warning', tone: 'error', label: isZh ? '复制失败' : 'Could not copy' })
    }
  }, [isZh])

  const handleCopyAll = () => {
    const parts: string[] = []
    for (const id of targetCharacterIds) {
      const char = detailsById[id]
      const text = char?.rounds.slice().reverse().map((round) =>
        (round.status === 'streaming' ? replies.read(round.id) : undefined) ?? round.assistantText,
      ).find(Boolean)
      if (char && text) {
        parts.push(viewMode === 'focus' ? text :
          `## ${char.name} (${char.providerId})\n\n${text}`)
      }
    }
    if (parts.length > 0) {
      void copyReply(parts.join('\n\n---\n\n'))
    }
  }

  const stopAcceptedRun = async (run: WebAiRun) => {
    try {
      await api.call('chats.stop', { runId: run.id })
    } catch (cause) {
      if (activeRuns.current[run.key] !== run) return
      run.stopRequested = false
      setActionError((cause as Error).message)
      setRuns({ ...activeRuns.current })
    }
  }

  const handleStop = async () => {
    const run = activeRuns.current[draftKey]
    if (!run || run.stopRequested) return
    run.stopRequested = true
    updateOutbox(run.key, (box) => box.messages.length ? { ...box, paused: true } : box)
    setRuns({ ...activeRuns.current })
    if (run.id) await stopAcceptedRun(run)
  }

  const executeSlashCommand = async (cmd: string) => {
    setPrompt('')
    if (cmd === '/focus') {
      setViewMode('focus')
    } else if (cmd === '/grid') {
      chooseMode('grid')
    } else if (cmd === '/copy-all') {
      handleCopyAll()
    } else if (cmd === '/stop') {
      await handleStop()
    } else if (cmd === '/sync') {
      await syncChrome()
    } else if (cmd === '/new' && activeFocusChar) {
      await handleNewChat(activeFocusChar.id)
    } else if (cmd === '/fork' && activeFocusChar) {
      await handleFork(activeFocusChar.id)
    } else if (cmd === '/think' && activeFocusChar) {
      await handleToolToggle(activeFocusChar.id, 'think')
    } else if (cmd === '/search' && activeFocusChar) {
      await handleToolToggle(activeFocusChar.id, 'web_search')
    } else if (cmd === '/research' && activeFocusChar) {
      await handleToolToggle(activeFocusChar.id, 'deep_research')
    } else if (cmd === '/image' && activeFocusChar) {
      await handleToolToggle(activeFocusChar.id, 'image')
    } else if (cmd === '/canvas' && activeFocusChar) {
      await handleToolToggle(activeFocusChar.id, 'canvas')
    } else if (cmd === '/temp' && activeFocusChar) {
      await handleToolToggle(activeFocusChar.id, 'temp_chat')
    } else if (cmd === '/clear') {
      updateDraft(() => EMPTY_DRAFT)
    } else if (cmd === '/translate') {
      setPrompt(isZh ? '请翻译以下内容：\n' : 'Translate the following:\n')
    } else if (cmd === '/model') {
      setViewMode('focus')
      setOptionsFor(focusId ?? null)
    }
  }

  const syncChrome = async () => {
    if (syncing) return
    setSyncing(true)
    setActionError('')
    try {
      if (connected) await api.call('chats.sync', focusSummary ? { providerId: focusSummary.providerId } : {})
      await onRefreshStatus()
    } catch (cause) {
      setActionError((cause as Error).message)
    } finally {
      setSyncing(false)
    }
  }

  const canQueue = targetCharacterIds.length > 0 && !needsRelay &&
    (axSelected ? !attachments.length && !composerSelections.length : viewMode !== 'focus' || !requiresSignIn)
  const willQueue = sending || overlappingRun || Boolean(currentOutbox?.messages.length)

  const enqueueMessages = (messages: Draft[], direct = false) => {
    const items = messages.map((message): OutboxMessage => ({
      ...message,
      id: crypto.randomUUID(),
      queuedAt: performance.timeOrigin + performance.now(),
      targets: targetCharacterIds,
      ...(currentGroup ? { groupRevision: currentGroup.revision } : {}),
    }))
    if (direct) directMessages.current.add(items[0].id)
    updateOutbox(draftKey, (box) => ({ ...box, messages: [...box.messages, ...items] }))
    setActionError('')
  }

  const handleSend = async () => {
    if (nativePicker.open && nativePicker.selected) {
      nativePicker.pick(nativePicker.selected)
      return
    }
    const trimmed = prompt.trim()
    const exactCommand = viewMode !== 'group' ? SLASH_COMMANDS.find((item) => item.cmd === trimmed.toLowerCase()) : undefined
    if (activeSlash && slashDismissed && !exactCommand) return
    const command = showSlashPalette ? activeSlash : exactCommand
    if (command) {
      setSlashIndex(0)
      await executeSlashCommand(command.cmd)
      return
    }
    if (composing.current || uploadCounts.current[draftKey] || (!trimmed && !attachments.length) ||
        !targetCharacterIds.length) return
    if (needsRelay) {
      if (axSelected) setTransportPanel(true)
      else setSetupOpen(true)
      return
    }
    if (!canQueue) return
    const outgoing = trimmed.startsWith('/translate ')
      ? `${isZh ? '请翻译以下内容：' : 'Translate the following:'}\n${trimmed.slice('/translate '.length)}`
      : trimmed
    enqueueMessages([{ prompt: outgoing, attachments, composerSelections }], !willQueue)
    followLatest((value) => value + 1)
    updateDraft(() => EMPTY_DRAFT)
    composerRef.current?.focus({ preventScroll: true })
  }

  const dispatchMessage = async (key: string, message: OutboxMessage) => {
    const { id, targets, prompt: outgoing, attachments, composerSelections, groupRevision } = message
    const run: WebAiRun = { key, targets, completed: new Map() }
    activeRuns.current[key] = run
    unconfirmedDrafts.current[key] = { prompt: outgoing, attachments, composerSelections }
    updateOutbox(key, (box) => ({ ...box, messages: box.messages.filter((entry) => entry.id !== id) }))
    saveDrafts()
    setPendingSubmissions((prev) => ({
      ...prev,
      [key]: {
        message,
        lastRoundIds: Object.fromEntries(targets.map((target) => [target, getLatestRound(detailsById[target])?.id])),
      },
    }))
    setRuns({ ...activeRuns.current })
    setFreshContext((current) => current && targets.includes(current) ? null : current)
    try {
      const { runId, roundIds } = await api.call<{ runId: string; roundIds: Record<string, string> }>(groupRevision === undefined ? 'chats.send' : 'chats.group-send', {
        ...(groupRevision === undefined ? { characterIds: targets, ...(composerSelections?.length ? { composerSelections } : {}) } : { id: key, expectedRevision: groupRevision }),
        prompt: outgoing,
        ...(attachments.length ? { attachments: attachments.map((attachment) => attachment.id) } : {}),
        async: true,
      })
      delete unconfirmedDrafts.current[key]
      saveDrafts()
      setPendingSubmissions((prev) => ({ ...prev, [key]: { ...prev[key], roundIds } }))
      run.id = runId
      const completed = run.completed.get(runId)
      if (completed !== undefined) finishRun(runId, completed)
      else {
        setRuns({ ...activeRuns.current })
        if (run.stopRequested) void stopAcceptedRun(run)
      }
      run.completed.clear()
    } catch (cause) {
      delete activeRuns.current[key]
      delete unconfirmedDrafts.current[key]
      updateOutbox(key, (box) => ({
        messages: [message, ...box.messages], paused: true, error: (cause as Error).message,
      }))
      saveDrafts()
      setPendingSubmissions(({ [key]: _failed, ...others }) => others)
      setRuns({ ...activeRuns.current })
    }
  }

  const drainOutboxes = useEffectEvent(() => {
    if (!catalogReady) return
    const now = performance.now()
    const waiting = new Map<string, number>()
    let nextDeadline: number | undefined
    const reservedTargets = new Set(Object.values(activeRuns.current).flatMap((run) => run.targets))
    const ready = Object.entries(outboxesRef.current)
      .filter(([, box]) => !box.paused)
      .map(([key, box]) => ({ key, message: box.messages[0] }))
      .sort((left, right) => left.message.queuedAt - right.message.queuedAt)
    for (const { key, message } of ready) {
      const { targets } = message
      const busy = activeRuns.current[key] || targets.some((id) => reservedTargets.has(id) || characterChange.current === id)
      for (const id of targets) reservedTargets.add(id)
      if (busy) continue
      const recipients = targets.map((id) => summaries.get(id))
      if (recipients.some((recipient) => !recipient)) {
        updateOutbox(key, (box) => ({ ...box, paused: true, error: isZh ? '部分收件会话已移除。' : 'A recipient conversation was removed.' }))
        continue
      }
      if (recipients.some((recipient) => recipient?.providerId !== 'fixture' && (recipient?.transport === 'mac_ax' ? !axReady : !connected))) continue
      const signInRequired = recipients.some((recipient) => status?.providers.some((provider) =>
        recipient?.transport !== 'mac_ax' && provider.id === recipient?.providerId && (provider.status === 'unauthenticated' || provider.status === 'challenge_blocked')))
      if (signInRequired) {
        updateOutbox(key, (box) => ({ ...box, paused: true, error: isZh ? '请先完成网页端登录。' : 'Sign in to the provider before resuming.' }))
        continue
      }
      if (!directMessages.current.has(message.id)) {
        const deadline = outboxDeadlines.current.get(message.id) ?? now + 1000 + 10 * Math.floor(Math.random() * 101)
        if (deadline > now) {
          waiting.set(message.id, deadline)
          nextDeadline = Math.min(nextDeadline ?? deadline, deadline)
          continue
        }
      }
      void dispatchMessage(key, message)
    }
    // An immediate send that had to wait joins the regular queue.
    directMessages.current.clear()
    outboxDeadlines.current = waiting
    return nextDeadline
  })
  useEffect(() => {
    let timer: number | undefined
    const drain = () => {
      const deadline = drainOutboxes()
      if (deadline !== undefined) {
        timer = window.setTimeout(drain, Math.max(0, Math.ceil(deadline - performance.now())))
      }
    }
    drain()
    return () => window.clearTimeout(timer)
  }, [axReady, catalogReady, changing, connected, outboxes, runs, status, summaries])

  const removeQueuedMessage = (id: string) => {
    if (outboxesRef.current[draftKey]?.messages.length === 1) {
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
    }
    updateOutbox(draftKey, (box) => ({ ...box, messages: box.messages.filter((message) => message.id !== id) }))
  }

  const moveQueuedMessage = (id: string, direction: -1 | 1) => updateOutbox(draftKey, (box) => {
    const index = box.messages.findIndex((message) => message.id === id)
    const destination = index + direction
    const neighbor = box.messages[destination]
    if (index < 0 || !neighbor) return box
    const message = box.messages[index]
    const messages = [...box.messages]
    messages[destination] = { ...message, queuedAt: neighbor.queuedAt }
    messages[index] = { ...neighbor, queuedAt: message.queuedAt }
    return { ...box, messages }
  })

  const editQueuedMessage = (message: OutboxMessage) => {
    const box = outboxesRef.current[draftKey]
    if (!box?.messages.some((entry) => entry.id === message.id)) return
    updateOutbox(draftKey, (current) => ({ ...current, paused: true }))
    setQueuedEdit({ key: draftKey, message })
  }

  const saveQueuedEdit = (prompt: string) => {
    if (!queuedEdit) return
    updateOutbox(queuedEdit.key, (box) => ({
      ...box,
      messages: box.messages.map((message) => message.id === queuedEdit.message.id ? { ...message, prompt } : message),
    }))
    setQueuedEdit(undefined)
  }

  const onExpand = useCallback((title: string, text: string) => setReaderModal({ title, text }), [])
  const onImageClick = useCallback((src: string, alt: string) => setLightbox({ src, alt }), [])
  const onRetry = useCallback((id: string, round: ChatRound) => {
    openCharacter(id)
    setDrafts((prev) => {
      const attachments = round.attachments.map(({ id, name }) => ({ id, name }))
      return { ...prev, [id]: mergeDrafts({ prompt: round.prompt, attachments, composerSelections: round.composerSelections }, prev[id] ?? EMPTY_DRAFT) }
    })
    composerRef.current?.focus()
  }, [openCharacter])
  const replyActions = { replies, isZh, onExpand, onImageClick, onFork: handleFork, onRetry, onCopy: copyReply, connected }
  const menuCharacter = characters.find((character) => character.id === actionsMenu?.id)
  const conversationActionsLabel = isZh ? '会话操作' : 'Conversation actions'
  const showActionsMenu = (id: string | null, trigger: HTMLElement) => {
    const box = trigger.getBoundingClientRect()
    setActionsMenu(actionsMenu?.trigger === trigger ? null : {
      id, trigger, anchor: { x: box.left, y: box.bottom + 4, originX: box.right, originY: box.top },
    })
  }

  useDialogFocus('[data-chats-character-dialog]', active && createOpen, undefined, 'input[name="name"]')
  useDialogFocus('[data-chats-delete-dialog]', active && Boolean(deleteTarget))
  useDialogFocus('[data-chats-reader-modal]', active && Boolean(readerModal))
  useDialogFocus('[data-chats-lightbox]', active && Boolean(lightbox))
  useEffect(() => {
    if (!active) return
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event) || event.defaultPrevented) return
      if (lightbox) setLightbox(null)
      else if (readerModal) setReaderModal(null)
      else if (deleteTarget) setDeleteTarget(null)
      else if (createOpen) setCreateOpen(false)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [active, lightbox, readerModal, deleteTarget, createOpen])
  const copyLabel = viewMode === 'focus' ? (isZh ? '复制最新回复' : 'Copy latest reply') : (isZh ? '复制全部回复' : 'Copy all replies')
  const visibleGroups = groups.filter(group => (!category || category.members.includes(group.id)) &&
    group.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const canCopyReplies = targetCharacterIds.some((id) => detailsById[id]?.rounds.some((round) => round.assistantText))
  const effectiveCols =
    targetCharacterIds.length <= 1 ? 1 : gridCols === 1 ? 1 : Math.min(gridCols, targetCharacterIds.length)

  return (
    <div className="chats-web-layout" data-chats-web-layout="true" data-show-directory={mobileDirectoryOpen}>
      {/* Left Sidebar */}
      <aside className="chats-sidebar" data-chats-sidebar="true" aria-label={isZh ? '会话列表' : 'Conversations'}>
        <header className="chats-sidebar-top">
          <div className="chats-sidebar-title">
            <h2>{sidebarTab === 'web' ? (isZh ? '网页历史' : 'Web History') : (isZh ? '会话' : 'Conversations')}</h2>
            {sidebarTab === 'characters' && <button type="button" className="chats-icon-btn chats-mobile-nav"
              aria-label={isZh ? '打开对话' : 'Open conversation'} onClick={() => setMobileDirectoryOpen(false)}>
              <Icon name="arrow-right" />
            </button>}
          </div>
          <div className="chats-sidebar-tools">
            <button type="button" className="chats-icon-btn" data-chats-sidebar-tab={sidebarTab}
              aria-pressed={sidebarTab === 'web'}
              aria-label={sidebarTab === 'web' ? (isZh ? '返回会话' : 'Back to conversations') : (isZh ? '网页历史' : 'Web History')}
              title={sidebarTab === 'web' ? (isZh ? '返回会话' : 'Back to conversations') : (isZh ? '网页历史' : 'Web History')}
              onClick={() => {
                if (sidebarTab !== 'web') onShowAll()
                setSidebarTab(sidebarTab === 'web' ? 'characters' : 'web')
              }}>
              <Icon name={sidebarTab === 'web' ? 'comment-discussion' : 'history'} />
            </button>
            {themeToggle}
            <button type="button" className="chats-icon-btn" disabled={characters.length < 2}
              title={isZh ? '新建 Chats 群组' : 'New Chats group'} aria-label={isZh ? '新建 Chats 群组' : 'New Chats group'}
              onClick={() => setGroupEditor('new')}><Icon name="organization" /></button>
            <button type="button" className="chats-icon-btn chats-sidebar-add"
              data-chats-new-character="true" title={isZh ? '新建角色' : 'New Character'}
              aria-label={isZh ? '新建角色' : 'New Character'} onClick={startCreate}>
              <Icon name="person-add" />
            </button>
          </div>
        </header>

        {sidebarTab === 'characters' ? (
          <>
            <div className="chats-search-box">
              <Icon name="search" />
              <input
                id="sidebar-search"
                data-chats-search="true"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposing(event.nativeEvent)) return
                  if (event.key === 'Escape' && search) {
                    event.preventDefault()
                    setSearch('')
                  } else if (event.key === 'Enter' && search.trim() && filteredCharacters.length) {
                    event.preventDefault()
                    openCharacter(filteredCharacters[0].id)
                  } else if (event.key === 'Enter' && search.trim() && visibleGroups.length) {
                    event.preventDefault()
                    openGroup(visibleGroups[0].id)
                  } else if (event.key === 'ArrowDown' && (filteredCharacters.length || visibleGroups.length)) {
                    event.preventDefault()
                    event.currentTarget.closest('aside')?.querySelector<HTMLButtonElement>('.chats-character-open')?.focus()
                  }
                }}
                aria-label={isZh ? '搜索会话' : 'Search conversations'}
                placeholder={isZh ? '搜索会话…' : 'Search conversations…'}
              />
            </div>

            <div className="chats-character-list" role="list">
              {visibleGroups.map(group => <div key={group.id} role="listitem" className={`chats-character-item${currentGroup?.id === group.id ? ' is-selected' : ''}`}>
                <button type="button" className="chats-character-open" aria-label={group.name}
                  aria-current={currentGroup?.id === group.id || undefined} onClick={() => openGroup(group.id)} />
                <GroupMonogram id={group.id} name={group.name} className="chats-group-symbol" />
                <div className="chats-character-meta">
                  <div className="chats-character-name-row"><span className="chats-character-name" title={group.name}>{group.name}</span>
                    {Boolean(outboxes[group.id]?.messages.length) && <span className="chats-outbox-badge">{outboxes[group.id].messages.length}</span>}
                  </div>
                  <span className="chats-character-sub">{isZh ? `${group.memberIds.length} 位成员` : `${group.memberIds.length} members`}</span>
                </div>
              </div>)}
              {filteredCharacters.length === 0 && visibleGroups.length === 0 ? (
                <div style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12.5, color: 'var(--fg-dim)' }}>
                  {search.trim() ? (isZh ? '没有匹配的角色' : 'No matching characters') :
                    !catalogReady ? (isZh ? '正在加载角色…' : 'Loading characters…') :
                    category ? (isZh ? '此分类还没有会话' : 'No conversations in this category') :
                      (isZh ? '暂无会话' : 'No conversations yet')}
                  {category && <button type="button" className="chats-toolbar-btn chats-category-empty-action" onClick={onShowAll}>
                    {isZh ? '查看全部会话' : 'Show all conversations'}
                  </button>}
                </div>
              ) : (
                filteredCharacters.map((char) => {
                  const isSelected = viewMode === 'grid' && targetCharacterIds.includes(char.id)
                  const isFocused = viewMode === 'focus' && focusId === char.id
                  const meta = PROVIDER_META[char.providerId] ?? { label: char.providerId, color: '#4285f4' }
                  const isRenaming = renamingId === char.id
                  const savedDraft = drafts[char.id]
                  return (
                    <div
                      key={char.id}
                      role="listitem"
                      className={`chats-character-item${isSelected || isFocused ? ' is-selected' : ''}`}
                      data-character-id={char.id}
                      onContextMenu={(event) => {
                        if (isRenaming) return
                        event.preventDefault()
                        setActionsMenu({ id: char.id, trigger: event.currentTarget.querySelector<HTMLButtonElement>('.chats-character-actions')!,
                          anchor: messageContextAnchor(event) })
                      }}
                      onDoubleClick={() => {
                        setRenamingId(char.id)
                        setRenameDraft(char.name)
                      }}
                    >
                      {!isRenaming && (
                        <button type="button" className="chats-character-open"
                          aria-label={char.name} aria-current={isFocused ? 'true' : undefined}
                          onClick={() => openCharacter(char.id)}
                        />
                      )}
                      {viewMode === 'grid' && (
                        <input
                          type="checkbox" className="chats-recipient-toggle" checked={isSelected}
                          aria-label={isZh ? `选择 ${char.name}` : `Select ${char.name}`}
                          onChange={(event) => {
                            const checked = event.currentTarget.checked
                            setSelectedIds((prev) => checked ? [...prev, char.id] : prev.filter((id) => id !== char.id))
                          }}
                        />
                      )}
                      <PortraitImage avatar={char.avatar} className="chats-character-avatar" />
                      <div className="chats-character-meta">
                        <div className="chats-character-name-row">
                          {isRenaming ? (
                            <input
                              type="text"
                              data-chats-rename-input="true"
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (isImeComposing(e.nativeEvent)) return
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  e.currentTarget.blur()
                                } else if (e.key === 'Escape') {
                                  e.stopPropagation()
                                  setRenamingId(null)
                                }
                              }}
                              onBlur={() => {
                                setRenamingId(null)
                                void handleRenameSubmit(char.id)
                              }}
                              style={{
                                width: '100%',
                                fontSize: 12.5,
                                padding: '2px 5px',
                                borderRadius: 5,
                                border: '1px solid var(--accent)',
                                background: 'var(--bg)',
                                color: 'var(--fg)',
                              }}
                            />
                          ) : (
                            <span className="chats-character-name" title={char.name}>{char.name}</span>
                          )}
                          {char.forkedFromId && (
                            <span className="chats-fork-tag" title={isZh ? 'Fork 克隆角色' : 'Forked clone'}>
                              Fork
                            </span>
                          )}
                          {outboxes[char.id]?.messages.length > 0 && <span className="chats-outbox-badge"
                            title={isZh ? '待发送消息' : 'Queued messages'}>{outboxes[char.id].messages.length}</span>}
                        </div>
                        <div className="chats-character-preview">
                          <span className="chats-character-provider">{meta.label}</span>
                          <span className="chats-character-sub">
                            {savedDraft && (savedDraft.prompt.trim() || savedDraft.attachments.length) ? (
                            <>
                              <b>{isZh ? '草稿' : 'Draft'}</b>
                              {' · '}{savedDraft.prompt.trim() || savedDraft.attachments[0]?.name}
                            </>
                            ) : char.lastAssistantPreview?.replace(/[*`]+/g, '') || char.lastPrompt || (isZh ? '暂无消息' : 'No messages yet')}
                          </span>
                        </div>
                      </div>
                      <button type="button" className="chats-icon-btn chats-character-actions"
                        title={conversationActionsLabel} aria-label={`${conversationActionsLabel} · ${char.name}`}
                        aria-haspopup="menu" aria-expanded={actionsMenu?.id === char.id}
                        onDoubleClick={(event) => event.stopPropagation()}
                        onClick={(event) => showActionsMenu(char.id, event.currentTarget)}>
                        <Icon name="ellipsis" />
                      </button>
                    </div>
                  )
                })
              )}
            </div>
          </>
        ) : (
          <div id="panel-web" data-chats-chrome-list="true" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: '0 10px 10px', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <select
                value={chromeProvider}
                onChange={(e) => setChromeProvider(e.target.value as ChatProviderId)}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  borderRadius: 7,
                  border: '1px solid var(--border-soft)',
                  background: 'var(--bg)',
                  color: 'var(--fg)',
                  fontSize: 12,
                }}
              >
                {CHAT_PROVIDER_IDS.filter((p) => p !== 'fixture').map((p) => (
                  <option key={p} value={p}>
                    {PROVIDER_META[p].label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="chats-toolbar-btn"
                disabled={chromeLoading || (!connected && chromeProvider !== 'fixture')}
                onClick={() => void loadChromeSessions(chromeProvider, true)}
              >
                <Icon name="refresh" />
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {!connected && chromeProvider !== 'fixture' ? (
                <button type="button" className="chats-toolbar-btn" onClick={() => { setSetupOpen(true); setMobileDirectoryOpen(false) }}>
                  {isZh ? '连接 Chrome 后导入历史' : 'Connect Chrome to import history'}
                </button>
              ) : chromeSessions.length === 0 ? (
                <div style={{ padding: 16, textAlign: 'center', fontSize: 12, color: 'var(--fg-dim)' }}>
                  {chromeLoading
                    ? isZh
                      ? '加载 Chrome 会话中…'
                      : 'Loading Chrome sessions…'
                    : isZh
                      ? '暂无可导入的 Chrome 历史会话'
                      : 'No Chrome sessions found'}
                </div>
              ) : (
                chromeSessions.map((sess) => (
                  <button
                    key={sess.id || sess.url}
                    type="button"
                    className="chats-toolbar-btn"
                    disabled={openingChrome || chromeLoading}
                    style={{ justifyContent: 'space-between', width: '100%', textAlign: 'left' }}
                    onClick={async () => {
                      setOpeningChrome(true)
                      setActionError('')
                      try {
                        const opened = await api.call<ChatCharacter>('chats.chrome-open', {
                          providerId: chromeProvider,
                          url: sess.url,
                          title: sess.title,
                          name: sess.title || PROVIDER_META[chromeProvider].label,
                        })
                        openCharacter(opened.id)
                        setSidebarTab('characters')
                        await loadCharacters()
                      } catch (cause) {
                        setActionError((cause as Error).message)
                      } finally {
                        setOpeningChrome(false)
                      }
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {sess.title || sess.url}
                    </span>
                    <Icon name="arrow-right" />
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        <footer className="chats-sidebar-footer">
          <button type="button" className="chats-relay-indicator" data-chats-waiting-extension={!connected ? 'true' : undefined}
            onClick={() => {
              if (axSelected) setTransportPanel(true)
              else if (connected) void syncChrome()
              else { setSetupOpen(true); setMobileDirectoryOpen(false) }
            }}
            disabled={syncing}
            title={connected ? (isZh ? '刷新登录状态' : 'Check sign-in') : (isZh ? '连接 Chrome' : 'Connect Chrome')}>
            <span className={`chats-status-dot${(axSelected ? axReady : connected) ? ' is-connected' : ''}`} />
            {axSelected ? (isZh ? 'Mac 无障碍' : 'Mac Accessibility') : connected ? (isZh ? 'Chrome 已连接' : 'Chrome connected') :
              loading && !status ? (isZh ? '检查连接中…' : 'Checking connection…') :
              (isZh ? '连接 Chrome' : 'Connect Chrome')}
          </button>
        </footer>
      </aside>

      {/* Main Stage */}
      <div className="chats-stage">
        <header className="chats-stage-toolbar" data-chats-focus-bar={viewMode === 'focus' && focusSummary ? 'true' : undefined}>
          <button type="button" className="chats-toolbar-btn chats-mobile-nav" onClick={() => { setFindFor(undefined); setMobileDirectoryOpen(true) }}
            aria-label={isZh ? '返回会话' : 'Chats'}>
            <Icon name="arrow-left" />
          </button>
          <div className="chats-thread-identity">
            {currentGroup && <GroupMonogram id={currentGroup.id} name={currentGroup.name} className="chats-group-symbol" />}
            {viewMode === 'focus' && focusSummary && (
              <button type="button" className="chats-avatar-button"
                aria-haspopup="dialog" aria-label={isZh ? '更换头像' : 'Change avatar'}
                title={isZh ? '更换头像' : 'Change avatar'}
                onClick={() => setAvatarTarget(focusSummary)}>
                <PortraitImage avatar={focusSummary.avatar} className="chats-character-avatar" />
              </button>
            )}
            <div className="chats-thread-label">
              <h2 title={currentGroup?.name ?? focusSummary?.name}>{currentGroup?.name ?? (viewMode === 'grid' ? (isZh ? '并行对话' : 'Parallel chats') : focusSummary?.name || 'Web AI')}</h2>
              {currentGroup && <span>{isZh ? `${currentGroup.memberIds.length} 位成员` : `${currentGroup.memberIds.length} members`}</span>}
              {viewMode === 'focus' && focusSummary && <span>{PROVIDER_META[focusSummary.providerId].label}</span>}
            </div>
          </div>
          <div className="chats-thread-controls">
            {currentGroup && <button type="button" className="chats-icon-btn" disabled={sending || Boolean(currentOutbox)}
              title={isZh ? '管理群组' : 'Manage group'} aria-label={isZh ? '管理群组' : 'Manage group'}
              onClick={() => setGroupEditor(currentGroup)}><Icon name="settings-gear" /></button>}
            {viewMode === 'focus' && !axSelected && requiresSignIn && focusProvider && (
              <>
                <button type="button" className="chats-toolbar-btn" data-chats-unlogged="true"
                  title={focusProvider.statusDetail}
                  onClick={() => void api.openExternal(focusProvider.url).catch((cause) => setActionError((cause as Error).message))}>
                  {focusProvider.status === 'challenge_blocked' ? (isZh ? '前往验证' : 'Verify in Chrome') : (isZh ? '前往登录' : 'Sign in')}
                  <Icon name="link-external" />
                </button>
                <button type="button" className="chats-icon-btn" disabled={syncing}
                  title={isZh ? '检查登录' : 'Check sign-in'} aria-label={isZh ? '检查登录' : 'Check sign-in'}
                  onClick={() => void syncChrome()}><Icon name="refresh" /></button>
              </>
            )}
            {viewMode === 'focus' && focusSummary && (
              <>
                {focusSummary.providerId === 'chatgpt' && (status?.macAxAvailable || axSelected) &&
                  <button type="button" className="chats-icon-btn" title={isZh ? '网页交互方式' : 'Browser interaction'}
                    aria-label={isZh ? '网页交互方式' : 'Browser interaction'} aria-haspopup="dialog"
                    onClick={() => setTransportPanel(true)}><Icon name={axSelected ? 'accessibility' : 'plug'} /></button>}
                <button type="button" className="chats-icon-btn"
                  title={isZh ? '搜索对话' : 'Find in conversation'} aria-label={isZh ? '搜索对话' : 'Find in conversation'}
                  aria-pressed={findOpen} onClick={findOpen ? closeFind : openFind}><Icon name="search" /></button>
                {!axSelected && <button type="button" className="chats-icon-btn"
                  title={isZh ? '模型与工具' : 'Model & tools'} aria-label={isZh ? '模型与工具' : 'Model & tools'}
                  disabled={sending || overlappingRun || Boolean(changing)} aria-expanded={optionsOpen}
                  aria-controls={optionsOpen ? 'chats-focus-options' : undefined}
                  onClick={() => { setActionError(''); setOptionsFor(optionsOpen ? null : focusSummary.id) }}>
                  <Icon name="sliders" />
                </button>}
                <button type="button" className="chats-icon-btn"
                  title={isZh ? '新对话' : 'New Chat'} aria-label={isZh ? '新对话' : 'New Chat'}
                  disabled={sending || overlappingRun || Boolean(changing) || !activeFocusChar}
                  onClick={() => void handleNewChat(focusSummary.id)}><Icon name="add" /></button>
              </>
            )}
            <button type="button" className="chats-icon-btn"
              title={isZh ? '更多会话操作' : 'More chat actions'} aria-label={isZh ? '更多会话操作' : 'More chat actions'}
              aria-haspopup="menu" aria-expanded={actionsMenu?.id === null}
              onClick={(event) => showActionsMenu(null, event.currentTarget)}><Icon name="ellipsis" /></button>
            {viewMode === 'grid' && (
              <button type="button" id="btn-grid-cols" data-chats-grid-cols={gridCols} className="chats-toolbar-btn"
                onClick={() => setGridCols((c) => (c === 3 ? 1 : ((c + 1) as 1 | 2 | 3)))}>
                {gridCols} {isZh ? '列' : 'Cols'}
              </button>
            )}
          </div>
        </header>

        {axSelected && focusSummary && <aside className="chats-context-note chats-ax-note" role="status">
          <span>{axReady ? (isZh ? 'AX 模式 · 请在 Chrome 保持选中对应的 ChatGPT 标签。' : 'AX mode · Keep the matching ChatGPT tab selected in Chrome.') :
            (isZh ? 'AX 模式 · 请授权辅助功能并打开 Chrome。' : 'AX mode · Allow Accessibility and open Chrome.')}</span>
          <button type="button" className="chats-toolbar-btn" onClick={() => setTransportPanel(true)}>{isZh ? '查看连接' : 'Check connection'}</button>
          <button type="button" className="chats-toolbar-btn" onClick={() => {
            const url = focusSummary.sessionUrl
            void api.openExternal(url?.startsWith('https://chatgpt.com/') ? url : 'https://chatgpt.com/').catch(cause => setActionError(cause.message))
          }}>{isZh ? '打开会话地址' : 'Open conversation URL'}</button>
        </aside>}
        {!axSelected && needsRelay && status && (
          <aside className="chats-relay-notice" aria-label={isZh ? 'Chrome 连接' : 'Chrome connection'} data-chats-relay-notice>
            <div className="chats-relay-summary">
              <Icon name="link-external" />
              <div>
                <strong>{status.extensionNeedsUpdate ? (isZh ? 'Chrome 中继需要重载' : 'Reload the Chrome relay') :
                  status.extensionListenError ? (isZh ? 'Chrome 中继端口不可用' : 'Chrome relay port unavailable') :
                  (isZh ? '连接 Chrome 后即可发送' : 'Connect Chrome to send')}</strong>
                <p>{status.extensionNeedsUpdate
                  ? (isZh ? '在 chrome://extensions 中重新加载 Aexus Bot Chats Relay。草稿会保留。' : 'Reload Aexus Bot Chats Relay in chrome://extensions. Your draft is saved.')
                  : status.extensionListenError
                  ? (isZh ? `本机端口 ${status.extensionPort} 未能启动监听。` : `Core could not listen on port ${status.extensionPort}.`)
                  : (isZh ? '在你登录 AI 网站的 Chrome 用户资料中启用 Aexus Bot 扩展。草稿会保留。' :
                    'Enable the Aexus Bot extension in the Chrome profile you use for AI sites. Your draft is saved.')}</p>
              </div>
              <button type="button" className="chats-toolbar-btn" aria-controls="chats-relay-setup"
                aria-expanded={setupOpen} onClick={() => setSetupOpen(!setupOpen)}>
                {isZh ? '连接指南' : 'Set up Chrome'}
              </button>
              <button type="button" className="chats-icon-btn" disabled={syncing || loading}
                aria-label={isZh ? '重新检查连接' : 'Recheck connection'}
                title={isZh ? '重新检查连接' : 'Recheck connection'}
                onClick={() => void syncChrome()}><Icon name="refresh" /></button>
            </div>
            <div id="chats-relay-setup" className="chats-relay-setup" hidden={!setupOpen}>
              <ol>
                <li>{isZh ? '用已登录 AI 网站的 Chrome 用户资料打开' : 'In the Chrome profile signed in to your AI sites, open'} <code>chrome://extensions</code></li>
                <li>{isZh ? '开启「开发者模式」，点「加载已解压的扩展程序」，选择下面的文件夹。' :
                  'Turn on Developer mode, select Load unpacked, and choose the folder below.'}</li>
              </ol>
              {api.mode === 'web' && <p>{isZh ? '扩展需加载在运行 Core 的机器上。' : 'Load the extension on the machine running Core.'}</p>}
              <div className="chats-relay-path">
                <code>{status.extensionDir}</code>
                <button type="button" className="chats-toolbar-btn" onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(status.extensionDir)
                    setCopiedPath(true)
                  } catch (cause) { setActionError((cause as Error).message) }
                }}><Icon name="copy" />{copiedPath ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制路径' : 'Copy folder')}</button>
              </div>
            </div>
          </aside>
        )}

        {optionsOpen && activeFocusChar && (
          <div className="chats-focus-options" id="chats-focus-options">
            {focusOptions?.models.length ? (
              <select
                aria-label={isZh ? '模型' : 'Model'}
                disabled={sending || overlappingRun || Boolean(changing)}
                value={activeFocusChar.model || focusOptions.models.find((model) => model.selected)?.id || ''}
                onChange={(event) => void handleModelChange(activeFocusChar.id, event.target.value)}
              >
                <option value="" disabled>{focusOptions.currentModel || (isZh ? '默认模型' : 'Default model')}</option>
                {activeFocusChar.model && !focusOptions.models.some((model) => model.id === activeFocusChar.model) &&
                  <option value={activeFocusChar.model}>{activeFocusChar.model}</option>}
                {focusOptions.models.map((model) => (
                  <option key={model.id} value={model.id} disabled={model.disabled}>{model.name}</option>
                ))}
              </select>
            ) : null}
            {focusOptions?.tools.map((tool) => {
              const label = DEFAULT_TOOLS.find((item) => item.id === tool.id)
              const enabled = activeFocusChar.tools.includes(tool.id)
              return (
                <button key={tool.id} type="button" data-tool-id={tool.id} data-chats-tool={tool.id}
                  aria-pressed={enabled} disabled={sending || overlappingRun || Boolean(changing)}
                  className={`chats-toolbar-btn${enabled ? ' is-active' : ''}`}
                  onClick={() => void handleToolToggle(activeFocusChar.id, tool.id)}>
                  {label ? isZh ? label.labelZh : label.label : tool.name}
                </button>
              )
            })}
            {!focusCanConnect && <span role="status">{isZh ? '连接 Chrome 后可读取模型与工具。' : 'Connect Chrome to read model and tool options.'}</span>}
            {focusCanConnect && !focusOptions && optionsLoading && <span role="status">{isZh ? '正在读取平台选项…' : 'Loading provider options…'}</span>}
            {focusOptions && !focusOptions.models.length && !focusOptions.tools.length && (
              <span>{isZh ? '平台暂无可切换的模型或工具' : 'No model or tool options available'}</span>
            )}
          </div>
        )}

        {freshContext && viewMode === 'focus' && freshContext === focusId && (
          <div className="chats-context-note" role="status">
            {isZh ? '下一条消息将开启新的上下文，历史记录已保留。' : 'Your next message starts a fresh context. History is preserved.'}
          </div>
        )}

        {(actionError || loadError || error) && (
          <div className="chats-action-error" role="alert">
            <span>{actionError || loadError || error}</span>
            {actionError && (
              <button type="button" className="chats-icon-btn" aria-label={isZh ? '关闭提示' : 'Dismiss'} onClick={() => setActionError('')}>
                <Icon name="close" />
              </button>
            )}
            {!actionError && loadError && (
              <button type="button" className="chats-toolbar-btn" onClick={() => {
                void loadCharacters()
                for (const id of watchedIds) void loadCharacterDetail(id, true)
              }}>{isZh ? '重新加载' : 'Reload'}</button>
            )}
          </div>
        )}

        {currentGroup ? (
          <WebAiGroupTranscript key={currentGroup.id} group={currentGroup} details={detailsById} active={active}
            followRequest={followRequest}
            pending={targetCharacterIds.every(id => pendingFor(id)) ? pendingSubmissions[draftKey]?.message : undefined}
            {...replyActions} onRetry={(_id, round) => {
              updateDraft(draft => mergeDrafts({ prompt: round.prompt, attachments: round.attachments.map(({ id, name }) => ({ id, name })) }, draft))
              composerRef.current?.focus()
            }} />
        ) : viewMode === 'focus' && focusSummary ? (
          <WebAiTranscript key={`transcript:${focusSummary.id}`} summary={focusSummary} character={activeFocusChar}
            active={active} followRequest={followRequest} pending={pendingFor(focusSummary.id)}
            unavailable={needsRelay || !axSelected && requiresSignIn} findOpen={findOpen} findInput={searchRef}
            onCloseFind={closeFind} {...replyActions} />
        ) : (
          <div className="chats-stage-body">
            {targetCharacterIds.length ? (
              <div className={`reply-grid cols-${effectiveCols}`}>
                {targetCharacterIds.map((id) => {
                  const char = detailsById[id]
                  const summary = characters.find((character) => character.id === id)!
                  const meta = PROVIDER_META[summary.providerId]
                  const pending = pendingFor(id)
                  return <WebAiGridReply key={id} id={id} name={summary.name} provider={meta.label}
                    avatar={summary.avatar} round={pending ? undefined : getLatestRound(char)} pending={pending}
                    index={Math.max(0, (char?.rounds.length ?? 1) - 1)} loading={!char} {...replyActions} />
                })}
              </div>
            ) : !characters.length && catalogReady ? (
              <div className="chats-start-empty">
                <button type="button" className="chats-new-btn" onClick={startCreate}>
                  <Icon name="add" />{isZh ? '新建角色' : 'Create a character'}
                </button>
              </div>
            ) : (
              <p className="chats-stage-empty">
                {viewMode === 'grid' && characters.length
                  ? (isZh ? '勾选要并行发送的角色' : 'Check the characters you want to message in parallel')
                  : (isZh ? '正在加载会话…' : 'Loading conversations…')}
              </p>
            )}
          </div>
        )}

        {currentOutbox && <WebAiOutbox key={`outbox:${draftKey}`} box={currentOutbox} isZh={isZh}
          offline={needsRelay || (viewMode === 'focus' && !axSelected && requiresSignIn)}
          recipientName={viewMode !== 'focus' ? (id) => summaries.get(id)?.name ?? id : undefined}
          onPause={() => updateOutbox(draftKey, (box) => ({ ...box, paused: true }))}
          onResume={() => updateOutbox(draftKey, (box) => ({ messages: box.messages, paused: false }))}
          onEdit={editQueuedMessage} onMove={moveQueuedMessage} onRemove={removeQueuedMessage} />}

        {/* Unified Multi-Session Composer */}
        {(characters.length > 0 || currentGroup) && <div
          className="chats-composer"
          onDragOver={(e) => {
            e.preventDefault()
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (!axSelected && e.dataTransfer?.files?.length) {
              void handleStageFiles(e.dataTransfer.files)
            }
          }}
        >
          {showSlashPalette && (
            <div className="slash-palette" id="chats-command-list" data-chats-slash-palette="true" role="listbox" aria-label={isZh ? '快捷命令' : 'Commands'}>
              {slashMatches.map((item) => (
                <button
                  key={item.cmd}
                  type="button"
                  id={`chats-command-${item.cmd.slice(1)}`}
                  role="option"
                  aria-selected={item === activeSlash}
                  className="slash-palette-item"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => { setSlashIndex(0); void executeSlashCommand(item.cmd) }}
                >
                  <strong>{item.cmd}</strong>
                  <span style={{ color: 'var(--fg-dim)', fontSize: 11.5 }}>
                    {isZh ? item.descZh : item.desc}
                  </span>
                </button>
              ))}
            </div>
          )}
          {!showSlashPalette && <NativeComposerOptions picker={nativePicker} isZh={isZh} />}
          <NativeComposerChips selections={composerSelections} onRemove={nativePicker.remove} isZh={isZh} />

          {viewMode === 'grid' && targetCharacterIds.length > 0 && (
            <div className="chats-target-strip" aria-label={isZh ? '收件角色' : 'Recipients'}>
              <span>{isZh ? '并行发送给' : 'Send in parallel to'}</span>
              {targetCharacterIds.map((id) => (
                <span key={id} className="chats-target-chip">{characters.find((character) => character.id === id)?.name}</span>
              ))}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="attachment-strip" data-chats-attachments="true">
              {attachments.map((att) => (
                <span key={att.id} className="attachment-pill" data-attachment-name={att.name}>
                  <span>{att.name}</span>
                  <button
                    type="button"
                    data-remove-attachment="true"
                    aria-label={`Remove ${att.name}`}
                    className="chats-icon-btn"
                    style={{ width: 16, height: 16 }}
                    onClick={() => updateDraft((draft) => ({ ...draft, attachments: draft.attachments.filter((file) => file.id !== att.id) }))}
                  >
                    <Icon name="close" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {uploading && <span className="chats-reply-status" role="status">{isZh ? '正在添加附件…' : 'Adding attachments…'}</span>}
          {overlappingRun && <span className="chats-reply-status" role="status">
            {isZh ? '所选角色正在另一处生成回复。' : 'A selected character is replying in another view.'}
          </span>}
          <div className="chats-composer-row">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files?.length) void handleStageFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <textarea
              ref={composerRef}
              id="prompt-input"
              rows={1}
              aria-label={isZh ? '消息' : 'Message'}
              aria-controls={showSlashPalette ? 'chats-command-list' : nativePicker.open ? nativePicker.listId : undefined}
              aria-activedescendant={showSlashPalette && activeSlash ? `chats-command-${activeSlash.cmd.slice(1)}` : nativePicker.open && nativePicker.selected ? `${nativePicker.listId}-${nativePicker.choices.indexOf(nativePicker.selected)}` : undefined}
              value={prompt}
              onFocus={() => setMobileDirectoryOpen(false)}
              onChange={(e) => {
                setSlashDismissed(false)
                setSlashIndex(0)
                setPrompt(e.target.value)
                if (!composing.current) nativePicker.sync(e.currentTarget)
              }}
              onSelect={e => { if (!composing.current) nativePicker.sync(e.currentTarget) }}
              onCompositionStart={() => { composing.current = true }}
              onCompositionEnd={e => { composing.current = false; nativePicker.sync(e.currentTarget) }}
              onBlur={() => { composing.current = false }}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (composing.current || isImeComposing(e.nativeEvent)) return
                if (nativePicker.onKeyDown(e, showSlashPalette)) {
                  if (e.key === 'Escape') setSlashDismissed(true)
                  return
                }
                if (e.key === 'Escape' && showSlashPalette) {
                  e.stopPropagation()
                  setSlashDismissed(true)
                } else if (showSlashPalette && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                  e.preventDefault()
                  setSlashIndex((index) => (index + (e.key === 'ArrowDown' ? 1 : slashMatches.length - 1)) % slashMatches.length)
                } else if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (!e.repeat) void handleSend()
                }
              }}
              placeholder={currentGroup || focusSummary && viewMode === 'focus'
                ? (isZh ? `发消息给 ${currentGroup?.name ?? focusSummary?.name}…` : `Message ${currentGroup?.name ?? focusSummary?.name}…`)
                : (isZh ? '输入消息…' : 'Type a message…')}
            />
          </div>
          <div className="chats-composer-actions">
            <div className="chats-composer-tools">
            {nativeTarget && <button type="button" className="chats-icon-btn native-composer-trigger" aria-label={isZh ? '选择应用和技能' : 'Choose apps and skills'}
              title={isZh ? '选择应用和技能' : 'Choose apps and skills'} onClick={() => nativePicker.openWith('@')}>@</button>}
            <button
              type="button"
              className="chats-icon-btn"
              title={isZh ? '添加附件' : 'Attach files'}
              aria-label={isZh ? '添加附件' : 'Attach files'}
              disabled={axSelected}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="attach" />
            </button>
              <ComposerTools input={composerRef} value={prompt} onChange={(value) => {
                setSlashDismissed(false)
                setSlashIndex(0)
                setPrompt(value)
              }} />
            </div>
            <div className="chats-send-controls">
              <button type="button" className="chats-toolbar-btn chats-batch-trigger"
                title={isZh ? '发送多条消息' : 'Send multiple messages'} aria-label={isZh ? '发送多条消息' : 'Send multiple messages'}
                aria-haspopup="dialog" disabled={!targetCharacterIds.length} onClick={() => {
                  setMobileDirectoryOpen(false)
                  setBatchOpen(batchDraftKey)
                }}>
                <Icon name="list-ordered" /><span className="chats-batch-trigger-label">{isZh ? '多条' : 'Batch'}</span>
                {batchDraftCount > 0 && <small className="chats-batch-count">{batchDraftCount}</small>}
              </button>
              {sending && <button type="button" className="chats-stop-btn chats-icon-btn"
                aria-label={isZh ? '停止当前回复' : 'Stop current reply'}
                title={isZh ? '停止当前回复并暂停队列' : 'Stop current reply and pause the queue'}
                disabled={stopping} onClick={() => void handleStop()}><Icon name="primitive-square" /></button>}
              <button type="button" className="chats-new-btn"
                disabled={!showSlashPalette && (!canQueue || uploading || (!prompt.trim() && !attachments.length))}
                onClick={() => void handleSend()}>
                <Icon name={willQueue && !showSlashPalette ? 'arrow-up' : 'send'} />
                <span>{showSlashPalette ? (isZh ? '运行' : 'Run') :
                  willQueue ? (isZh ? '排队' : 'Queue') : (isZh ? '发送' : 'Send')}</span>
              </button>
            </div>
          </div>
        </div>}
      </div>

      {active && batchOpen === batchDraftKey && <WebAiBatchDialog isZh={isZh} disabled={!canQueue}
        names={targetCharacterIds.map((id) => summaries.get(id)?.name ?? id)}
        draft={currentBatchDraft} onChange={setBatchDraft}
        onClose={() => setBatchOpen(undefined)} onSend={(messages) => {
          enqueueMessages(messages.map((prompt) => ({ prompt, attachments: [] })))
          setBatchDraft(EMPTY_BATCH_DRAFT)
          setBatchOpen(undefined)
          followLatest((value) => value + 1)
          requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
        }} />}

      {active && queuedEdit?.key === draftKey && <WebAiEditQueuedDialog isZh={isZh}
        message={queuedEdit.message} onClose={() => setQueuedEdit(undefined)} onSave={saveQueuedEdit} />}

      {active && groupEditor && <WebAiGroupEditor group={groupEditor === 'new' ? undefined : groupEditor}
        characters={characters} isZh={isZh} onClose={() => setGroupEditor(undefined)} onSave={async group => {
          setGroupEditor(undefined)
          await loadCharacters()
          openGroup(group.id)
        }} />}

      {active && transportPanel && viewMode === 'focus' && focusSummary && <ChatsTransport isZh={isZh}
        transport={focusSummary.transport ?? 'chrome_extension'} status={axStatus} saving={transportSaving} error={transportError}
        onMode={mode => void chooseTransport(mode)} onRequest={() => void refreshAx(true)} onClose={() => setTransportPanel(false)} />}

      {active && actionsMenu?.id === null && (
        <MessageMenu label={isZh ? '更多会话操作' : 'More chat actions'} anchor={actionsMenu.anchor}
          trigger={actionsMenu.trigger} owner={actionsMenu.trigger.parentElement} onClose={() => setActionsMenu(null)}>
          <button type="button" role="menuitem" onClick={() => {
            setActionsMenu(null)
            chooseMode(viewMode === 'focus' ? 'grid' : 'focus')
          }}><Icon name={viewMode === 'focus' ? 'layout' : 'comment-discussion'} />
            {viewMode === 'focus' ? (isZh ? '并行对话' : 'Parallel chats') : (isZh ? '返回单聊' : 'Single conversation')}
          </button>
          {currentGroup && <button type="button" role="menuitem" onClick={() => { setActionsMenu(null); onOrganize(currentGroup.id) }}>
            <Icon name="tag" />{isZh ? '加入分类' : 'Organize conversation'}</button>}
          {viewMode === 'focus' && focusSummary && <button type="button" role="menuitem" onClick={() => {
            setActionsMenu(null)
            void handleFork(focusSummary.id)
          }}><Icon name="git-branch" />{isZh ? '分支会话' : 'Fork conversation'}</button>}
          <button type="button" role="menuitem" disabled={!canCopyReplies} onClick={() => {
            setActionsMenu(null)
            handleCopyAll()
          }}><Icon name="copy" />{copyLabel}</button>
        </MessageMenu>
      )}

      {active && menuCharacter && actionsMenu && (
        <MessageMenu label={conversationActionsLabel} anchor={actionsMenu.anchor} trigger={actionsMenu.trigger}
          owner={actionsMenu.trigger.parentElement} onClose={() => setActionsMenu(null)}>
          <button type="button" role="menuitem" onClick={() => {
            setActionsMenu(null)
            onOrganize(menuCharacter.id)
          }}><Icon name="tag" />{isZh ? '加入分类' : 'Organize conversation'}</button>
          <button type="button" role="menuitem" onClick={() => {
            setActionsMenu(null)
            setRenamingId(menuCharacter.id)
            setRenameDraft(menuCharacter.name)
          }}><Icon name="edit" />{isZh ? '重命名' : 'Rename'}</button>
          <button type="button" role="menuitem" onClick={() => {
            setActionsMenu(null)
            setAvatarTarget(menuCharacter)
          }}><Icon name="person" />{isZh ? '更换头像' : 'Change avatar'}</button>
          <button type="button" role="menuitem" onClick={() => {
            setActionsMenu(null)
            void handleFork(menuCharacter.id)
          }}><Icon name="git-branch" />{isZh ? '分支会话' : 'Fork conversation'}</button>
          <button type="button" role="menuitem" onClick={() => {
            setActionsMenu(null)
            setDeleteTarget(menuCharacter)
          }}><Icon name="trash" />{isZh ? '删除' : 'Delete'}</button>
        </MessageMenu>
      )}

      {/* Create Character Dialog */}
      {createOpen && (
        <div className="chats-modal-backdrop" onClick={() => setCreateOpen(false)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-label={isZh ? '新建角色' : 'New character'}
            data-chats-character-dialog="true"
            className="chats-modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleCreateCharacter(e)}
          >
            <h3 style={{ margin: 0, fontSize: 15 }}>
              {isZh ? '新建 Web AI 角色（1:1 独立会话）' : 'New Web AI Character (1:1 Session)'}
            </h3>
            <button type="button" className="chats-toolbar-btn chats-avatar-choice" aria-haspopup="dialog"
              disabled={creating} onClick={() => setAvatarTarget('new')}>
              <PortraitImage avatar={newAvatar} className="chats-character-avatar" />
              <span>{isZh ? '选择头像' : 'Choose avatar'}</span>
            </button>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
              <span>{isZh ? '角色名称' : 'Character Name'}</span>
              <input
                name="name"
                aria-label="Character Name"
                autoFocus
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={isZh ? '输入角色名，例如：架构师 Gemini' : 'e.g. Architect Gemini'}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border-soft)',
                  background: 'var(--bg)',
                  color: 'var(--fg)',
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
              <span>{isZh ? '网页端 AI 服务' : 'Web AI Provider'}</span>
              <select
                name="providerId"
                value={newProvider}
                onChange={(e) => setNewProvider(e.target.value as ChatProviderId)}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border-soft)',
                  background: 'var(--bg)',
                  color: 'var(--fg)',
                }}
              >
                {CHAT_PROVIDER_IDS.map((pid) => (
                  <option key={pid} value={pid}>
                    {PROVIDER_META[pid].label}
                  </option>
                ))}
              </select>
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button type="button" className="chats-toolbar-btn" onClick={() => setCreateOpen(false)}>
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button type="submit" className="chats-new-btn" disabled={creating || !newName.trim()}>
                {creating ? (isZh ? '正在创建…' : 'Creating…') : (isZh ? '创建' : 'Create')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Dialog */}
      {deleteTarget && (
        <div className="chats-modal-backdrop" onClick={() => setDeleteTarget(null)}>
          <div
            role="dialog"
            aria-modal="true"
            data-chats-delete-dialog="true"
            aria-label={isZh ? '删除角色' : 'Delete character'}
            className="chats-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: 0, fontSize: 15 }}>
              {isZh ? `删除角色「${deleteTarget.name}」？` : `Delete "${deleteTarget.name}"?`}
            </h3>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fg-dim)' }}>
              {isZh
                ? '将删除该角色及其绑定的独立会话记录。'
                : 'This deletes the character and its isolated session transcript.'}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="chats-toolbar-btn" onClick={() => setDeleteTarget(null)}>
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                className="chats-confirm-delete chats-toolbar-btn"
                style={{ color: 'var(--red)' }}
                onClick={() => void handleDeleteConfirm()}
              >
                {isZh ? '删除' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Reader Modal */}
      {readerModal && (
        <div className="chats-modal-backdrop" onClick={() => setReaderModal(null)}>
          <div
            role="dialog"
            aria-modal="true"
            className="reader-modal"
            data-chats-reader-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="reply-card-header">
              <strong>{readerModal.title}</strong>
              <button
                type="button"
                className="chats-icon-btn"
                style={{ marginLeft: 'auto' }}
                aria-label="Close"
                onClick={() => setReaderModal(null)}
              >
                <Icon name="close" />
              </button>
            </header>
            <div className="reply-card-body" style={{ overflowY: 'auto' }}>
              <WebAiMarkdown
                text={readerModal.text}
                onImageClick={(src, alt) => setLightbox({ src, alt })}
              />
            </div>
          </div>
        </div>
      )}

      {/* Image Lightbox Modal */}
      {lightbox && (
        <div className="chats-modal-backdrop" onClick={() => setLightbox(null)}>
          <div
            role="dialog"
            aria-modal="true"
            className="lightbox-modal"
            data-chats-lightbox="true"
            onClick={(e) => e.stopPropagation()}
          >
            <img src={lightbox.src} alt={lightbox.alt} />
            <button type="button" className="chats-toolbar-btn" onClick={() => setLightbox(null)}>
              {isZh ? '关闭' : 'Close'}
            </button>
          </div>
        </div>
      )}
      {active && avatarTarget && (
        <Suspense fallback={null}>
          <AvatarPicker
            value={avatarTarget === 'new' ? newAvatar ?? DEFAULT_AVATAR : avatarTarget.avatar}
            onApply={changeAvatar}
            onClose={() => setAvatarTarget(null)}
          />
        </Suspense>
      )}
    </div>
  )
})
