import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CHAT_PROVIDER_IDS,
  type ChatAttachmentDescriptor,
  type ChatCharacter,
  type ChatCharacterSummary,
  type ChatChromeConversation,
  type ChatProviderId,
  type ChatProviderModelOption,
  type ChatRound,
  type ChatStatusSnapshot,
  type ChatsStreamEvent,
} from '../../../../shared/chats'
import { api } from '../../api'
import { useI18n } from '../../i18n'
import '../../styles/chats-web.css'
import { Icon } from '../Icon'
import { WebAiMarkdown } from './WebAiMarkdown'

type Props = {
  active: boolean
  status: ChatStatusSnapshot | null
  loading: boolean
  error: string
  onRefreshStatus: () => Promise<void>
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

export const WebAiSubpage = memo(function WebAiSubpage({
  active,
  status,
  loading,
  error,
  onRefreshStatus,
}: Props) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'

  const [sidebarTab, setSidebarTab] = useState<'characters' | 'web'>('characters')
  const [search, setSearch] = useState('')
  const [characters, setCharacters] = useState<ChatCharacterSummary[]>([])
  const [detailsById, setDetailsById] = useState<Record<string, ChatCharacter>>({})
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [focusId, setFocusId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'grid' | 'focus'>('grid')
  const [gridCols, setGridCols] = useState<1 | 2 | 3>(2)

  // Modals & inline actions
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newProvider, setNewProvider] = useState<ChatProviderId>('gemini')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ChatCharacterSummary | null>(null)
  const [readerModal, setReaderModal] = useState<{ title: string; text: string } | null>(null)
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)

  // Models & Chrome History
  const [modelsByChar, setModelsByChar] = useState<Record<string, ChatProviderModelOption[]>>({})
  const [chromeProvider, setChromeProvider] = useState<ChatProviderId>('gemini')
  const [chromeSessions, setChromeSessions] = useState<ChatChromeConversation[]>([])
  const [chromeLoading, setChromeLoading] = useState(false)

  // Composer & Streaming
  const [prompt, setPrompt] = useState('')
  const [attachments, setAttachments] = useState<ChatAttachmentDescriptor[]>([])
  const [sending, setSending] = useState(false)
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const selectedIdsRef = useRef<string[]>(selectedIds)
  selectedIdsRef.current = selectedIds

  const loadCharacterDetail = useCallback(async (id: string) => {
    try {
      const detail = await api.call<ChatCharacter>('chats.get', { id })
      if (detail) {
        setDetailsById((prev) => ({ ...prev, [id]: detail }))
      }
    } catch {
      // ignore if deleted concurrently
    }
  }, [])

  const loadCharacters = useCallback(async () => {
    try {
      const res = await api.call<{ characters: ChatCharacterSummary[] }>('chats.list')
      const list = Array.isArray(res?.characters) ? res.characters : []
      setCharacters(list)
      setSelectedIds((prev) => {
        const valid = prev.filter((id) => list.some((c) => c.id === id))
        if (valid.length > 0) return valid
        return list.length > 0 ? [list[0].id] : []
      })
      setFocusId((prev) => {
        if (prev && list.some((c) => c.id === prev)) return prev
        return list.length > 0 ? list[0].id : null
      })
      for (const c of list.slice(0, 12)) {
        void loadCharacterDetail(c.id)
      }
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }, [loadCharacterDetail])

  useEffect(() => {
    if (!active) return
    void loadCharacters()
  }, [active, loadCharacters])

  // Subscribe to chats:changed and chats:stream
  useEffect(() => {
    const off = api.onEvent((event) => {
      if (event.channel === 'chats:changed') {
        void loadCharacters()
        const payload = event.payload as { characterId?: string } | undefined
        if (payload?.characterId) {
          void loadCharacterDetail(payload.characterId)
        }
        return
      }
      if (event.channel === 'chats:stream') {
        const ev = event.payload as ChatsStreamEvent | undefined
        if (!ev) return
        if (ev.event === 'complete') {
          setSending(false)
          setActiveRunId(null)
          for (const id of selectedIdsRef.current) {
            void loadCharacterDetail(id)
          }
          void loadCharacters()
          return
        }
        const cid = ev.characterId
        if (!cid) return
        setDetailsById((prev) => {
          const existing = prev[cid]
          if (!existing) return prev
          const rounds = [...existing.rounds]
          let idx = rounds.findIndex((r) => r.id === ev.roundId)
          if (idx < 0 && ev.event === 'start') {
            rounds.push({
              id: ev.roundId,
              prompt: '',
              attachments: [],
              assistantText: '',
              status: 'streaming',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            })
            idx = rounds.length - 1
          }
          if (idx < 0) return prev
          const round = { ...rounds[idx], updatedAt: new Date().toISOString() }
          if (ev.event === 'start') {
            round.status = 'streaming'
            round.statusPhase = 'sending'
          } else if (ev.event === 'status') {
            round.status = 'streaming'
            round.statusPhase = ev.phase
          } else if (ev.event === 'chunk') {
            round.status = 'streaming'
            round.assistantText = ev.fullText ?? `${round.assistantText}${ev.delta ?? ''}`
          } else if (ev.event === 'done') {
            round.status = 'done'
            round.assistantText = ev.fullText
            round.latencyMs = ev.latencyMs
            round.sessionUrl = ev.currentUrl
          } else if (ev.event === 'error') {
            round.status = 'error'
            round.error = ev.error
          }
          rounds[idx] = round
          return { ...prev, [cid]: { ...existing, rounds } }
        })
      }
    })
    return off
  }, [loadCharacterDetail, loadCharacters])

  // Ensure details loaded for all selected characters
  useEffect(() => {
    for (const id of selectedIds) {
      if (!detailsById[id]) void loadCharacterDetail(id)
    }
    if (focusId && !detailsById[focusId]) void loadCharacterDetail(focusId)
  }, [selectedIds, focusId, detailsById, loadCharacterDetail])

  // Load models for active focus character
  const activeFocusChar = focusId ? detailsById[focusId] : selectedIds[0] ? detailsById[selectedIds[0]] : undefined
  useEffect(() => {
    if (!active || !activeFocusChar) return
    const cid = activeFocusChar.id
    if (modelsByChar[cid]) return
    void api
      .call<{ models?: ChatProviderModelOption[] }>('chats.models', {
        characterId: cid,
        providerId: activeFocusChar.providerId,
      })
      .then((res) => {
        if (Array.isArray(res?.models)) {
          setModelsByChar((prev) => ({ ...prev, [cid]: res.models! }))
        }
      })
      .catch(() => {})
  }, [active, activeFocusChar, modelsByChar])

  const loadChromeSessions = useCallback(async (prov: ChatProviderId, refresh = false) => {
    setChromeLoading(true)
    try {
      const res = await api.call<{
        sessions?: ChatChromeConversation[]
        conversations?: ChatChromeConversation[]
      }>('chats.chrome-sessions', { providerId: prov, refresh })
      const list = Array.isArray(res?.conversations)
        ? res.conversations
        : Array.isArray(res?.sessions)
          ? res.sessions
          : []
      setChromeSessions(list)
    } catch (cause) {
      setActionError((cause as Error).message)
    } finally {
      setChromeLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active && sidebarTab === 'web') {
      void loadChromeSessions(chromeProvider)
    }
  }, [active, sidebarTab, chromeProvider, loadChromeSessions])

  const filteredCharacters = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return characters
    return characters.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.providerId.toLowerCase().includes(q) ||
        (PROVIDER_META[c.providerId]?.label.toLowerCase().includes(q) ?? false),
    )
  }, [characters, search])

  const handleCreateCharacter = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newName.trim()
    if (!trimmed) return
    try {
      const created = await api.call<ChatCharacter>('chats.create', {
        name: trimmed,
        providerId: newProvider,
        color: PROVIDER_META[newProvider]?.color ?? '#4285f4',
      })
      setCreateOpen(false)
      setNewName('')
      setDetailsById((prev) => ({ ...prev, [created.id]: created }))
      setSelectedIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]))
      setFocusId(created.id)
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleRenameSubmit = async (id: string) => {
    const trimmed = renameDraft.trim()
    setRenamingId(null)
    if (!trimmed) return
    try {
      const updated = await api.call<ChatCharacter>('chats.update', { id, name: trimmed })
      setDetailsById((prev) => ({ ...prev, [id]: updated }))
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return
    const targetId = deleteTarget.id
    setDeleteTarget(null)
    try {
      await api.call('chats.delete', { id: targetId })
      setSelectedIds((prev) => prev.filter((id) => id !== targetId))
      if (focusId === targetId) setFocusId(null)
      setDetailsById((prev) => {
        const next = { ...prev }
        delete next[targetId]
        return next
      })
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleFork = async (id: string, roundId?: string) => {
    try {
      const forked = await api.call<ChatCharacter>('chats.fork', {
        id,
        ...(roundId ? { roundId } : {}),
      })
      setDetailsById((prev) => ({ ...prev, [forked.id]: forked }))
      setSelectedIds((prev) => (prev.includes(forked.id) ? prev : [...prev, forked.id]))
      setFocusId(forked.id)
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleNewChat = async (id: string) => {
    try {
      const updated = await api.call<ChatCharacter>('chats.new-chat', { id })
      setDetailsById((prev) => ({ ...prev, [id]: updated }))
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleModelChange = async (characterId: string, model: string) => {
    try {
      await api.call('chats.model-set', { characterId, model })
      await loadCharacterDetail(characterId)
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleToolToggle = async (characterId: string, toolId: string) => {
    const currentTools = detailsById[characterId]?.tools ?? []
    const enabled = !currentTools.includes(toolId)
    try {
      await api.call('chats.tool-toggle', { characterId, tool: toolId, enabled })
      await loadCharacterDetail(characterId)
      await loadCharacters()
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleStageFiles = async (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      try {
        const dataBase64 = await fileToBase64(file)
        const staged = await api.call<ChatAttachmentDescriptor>('chats.attachment-upload', {
          name: file.name || 'clipboard.png',
          mimeType: file.type || 'application/octet-stream',
          dataBase64,
        })
        if (staged) {
          setAttachments((prev) => [...prev, staged])
        }
      } catch (cause) {
        setActionError((cause as Error).message)
      }
    }
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? [])
    const files: File[] = []
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0) {
      e.preventDefault()
      void handleStageFiles(files)
    }
  }

  const targetCharacterIds = useMemo(() => {
    if (viewMode === 'focus' && focusId) return [focusId]
    if (selectedIds.length > 0) return selectedIds
    if (focusId) return [focusId]
    return characters.length > 0 ? [characters[0].id] : []
  }, [viewMode, focusId, selectedIds, characters])

  const handleCopyAll = () => {
    const parts: string[] = []
    for (const id of targetCharacterIds) {
      const char = detailsById[id]
      const latest = getLatestRound(char)
      if (char && latest?.assistantText) {
        parts.push(`## ${char.name} (${char.providerId})\n\n${latest.assistantText}`)
      }
    }
    if (parts.length > 0) {
      void navigator.clipboard?.writeText(parts.join('\n\n---\n\n')).catch(() => {})
    }
  }

  const handleStop = async () => {
    try {
      await api.call('chats.stop', activeRunId ? { runId: activeRunId } : {})
    } catch {
      // ignore
    } finally {
      setSending(false)
      setActiveRunId(null)
    }
  }

  const executeSlashCommand = async (cmd: string) => {
    setPrompt('')
    if (cmd === '/focus') {
      setViewMode('focus')
    } else if (cmd === '/grid') {
      setViewMode('grid')
    } else if (cmd === '/copy-all') {
      handleCopyAll()
    } else if (cmd === '/stop') {
      await handleStop()
    } else if (cmd === '/sync') {
      await api.call('chats.sync').catch(() => {})
      await onRefreshStatus()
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
      setPrompt('')
      setAttachments([])
    } else if (cmd === '/translate') {
      setPrompt(isZh ? '请翻译以下内容：\n' : 'Translate the following:\n')
    } else if (cmd === '/model') {
      setViewMode('focus')
    }
  }

  const handleSend = async () => {
    const trimmed = prompt.trim()
    if (trimmed.startsWith('/')) {
      const matched = SLASH_COMMANDS.find((c) => c.cmd === trimmed.split(/\s+/)[0])
      if (matched) {
        await executeSlashCommand(matched.cmd)
        return
      }
    }
    if ((!trimmed && attachments.length === 0) || targetCharacterIds.length === 0) return
    setSending(true)
    setActionError('')
    const sendAttachments = attachments.map((a) => a.id)
    setPrompt('')
    setAttachments([])
    try {
      const res = await api.call<{ runId?: string }>('chats.send', {
        characterIds: targetCharacterIds,
        ...(trimmed ? { prompt: trimmed } : {}),
        ...(sendAttachments.length > 0 ? { attachments: sendAttachments } : {}),
        async: true,
      })
      if (res?.runId) setActiveRunId(res.runId)
      for (const id of targetCharacterIds) {
        void loadCharacterDetail(id)
      }
    } catch (cause) {
      setActionError((cause as Error).message)
      setSending(false)
    }
  }

  const showSlashPalette = prompt.startsWith('/') && !prompt.includes(' ')
  const filteredSlashCommands = useMemo(() => {
    if (!showSlashPalette) return []
    const q = prompt.toLowerCase()
    return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(q))
  }, [prompt, showSlashPalette])

  const connected = Boolean(status?.extensionConnected)
  const effectiveCols =
    targetCharacterIds.length <= 1 ? 1 : gridCols === 1 ? 1 : Math.min(gridCols, targetCharacterIds.length)

  return (
    <div className="chats-web-layout" data-chats-web-layout="true">
      {/* Left Sidebar */}
      <aside className="chats-sidebar" data-chats-sidebar="true">
        <div className="chats-sidebar-top">
          <div className="chats-sidebar-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              className={`chats-sidebar-tab${sidebarTab === 'characters' ? ' is-active' : ''}`}
              data-chats-sidebar-tab="characters"
              aria-selected={sidebarTab === 'characters'}
              onClick={() => setSidebarTab('characters')}
            >
              {isZh ? '角色' : 'Characters'} ({characters.length})
            </button>
            <button
              type="button"
              role="tab"
              id="tab-web"
              className={`chats-sidebar-tab${sidebarTab === 'web' ? ' is-active' : ''}`}
              data-chats-sidebar-tab="web"
              aria-selected={sidebarTab === 'web'}
              onClick={() => setSidebarTab('web')}
            >
              {isZh ? 'Chrome 会话' : 'Chrome History'}
            </button>
          </div>
          <button
            type="button"
            className="chats-new-btn"
            data-chats-new-character="true"
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="add" />
            <span>{isZh ? '新建角色' : 'New Character'}</span>
          </button>
        </div>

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
                placeholder={isZh ? '搜索角色或平台…' : 'Search characters…'}
              />
            </div>

            <div className="chats-character-list" role="list">
              {filteredCharacters.length === 0 ? (
                <div style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12.5, color: 'var(--fg-dim)' }}>
                  {isZh
                    ? '暂无 Web AI 角色。点击「新建角色」创建 1:1 会话角色。'
                    : 'No Web AI characters yet. Click "New Character" to bind a 1:1 session.'}
                </div>
              ) : (
                filteredCharacters.map((char) => {
                  const isSelected = selectedIds.includes(char.id)
                  const isFocused = focusId === char.id
                  const meta = PROVIDER_META[char.providerId] ?? { label: char.providerId, color: '#4285f4' }
                  const isRenaming = renamingId === char.id
                  return (
                    <div
                      key={char.id}
                      role="listitem"
                      className={`chats-character-item${isSelected || isFocused ? ' is-selected' : ''}`}
                      data-character-id={char.id}
                      onClick={() => {
                        setFocusId(char.id)
                        setSelectedIds((prev) => (prev.includes(char.id) ? prev : [...prev, char.id]))
                      }}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isSelected}
                        aria-label={`Select ${char.name}`}
                        className="chats-icon-btn"
                        style={{
                          width: 16,
                          height: 16,
                          borderRadius: 4,
                          border: '1px solid var(--border-soft)',
                          background: isSelected ? 'var(--accent)' : 'transparent',
                          color: '#fff',
                          fontSize: 10,
                          flex: 'none',
                        }}
                        onClick={(e) => {
                          e.stopPropagation()
                          const checked = !isSelected
                          setSelectedIds((prev) =>
                            checked
                              ? prev.includes(char.id)
                                ? prev
                                : [...prev, char.id]
                              : prev.filter((id) => id !== char.id),
                          )
                          if (checked) setFocusId(char.id)
                        }}
                      >
                        {isSelected ? '✓' : ''}
                      </button>
                      <span
                        className="chats-character-avatar"
                        style={{ background: char.color || meta.color }}
                      >
                        {char.name.slice(0, 1).toUpperCase()}
                      </span>
                      <div className="chats-character-meta">
                        <div className="chats-character-name-row">
                          {isRenaming ? (
                            <input
                              type="text"
                              data-chats-rename-input="true"
                              autoFocus
                              value={renameDraft}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleRenameSubmit(char.id)
                                if (e.key === 'Escape') setRenamingId(null)
                              }}
                              onBlur={() => void handleRenameSubmit(char.id)}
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
                            <span className="chats-character-name">{char.name}</span>
                          )}
                          <span className="chats-provider-tag">{meta.label}</span>
                          {char.forkedFromId && (
                            <span className="chats-fork-tag" title={isZh ? 'Fork 克隆角色' : 'Forked clone'}>
                              Fork
                            </span>
                          )}
                        </div>
                        <span className="chats-character-sub">
                          {char.model ? `${char.model} · ` : ''}
                          {char.roundCount} {isZh ? '轮' : 'rounds'}
                        </span>
                      </div>
                      <div className="chats-character-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="chats-icon-btn"
                          data-chats-rename="true"
                          aria-label={isZh ? '重命名' : 'Rename'}
                          title={isZh ? '重命名' : 'Rename'}
                          onClick={() => {
                            setRenamingId(char.id)
                            setRenameDraft(char.name)
                          }}
                        >
                          <Icon name="edit" />
                        </button>
                        <button
                          type="button"
                          className="chats-icon-btn"
                          data-chats-fork="true"
                          aria-label={isZh ? 'Fork 克隆' : 'Fork'}
                          title={isZh ? 'Fork 克隆角色' : 'Fork into clone'}
                          onClick={() => void handleFork(char.id)}
                        >
                          <Icon name="git-branch" />
                        </button>
                        <button
                          type="button"
                          className="chats-icon-btn"
                          data-chats-delete="true"
                          aria-label={isZh ? '删除' : 'Delete'}
                          title={isZh ? '删除' : 'Delete'}
                          onClick={() => setDeleteTarget(char)}
                        >
                          <Icon name="trash" />
                        </button>
                      </div>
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
                disabled={chromeLoading}
                onClick={() => void loadChromeSessions(chromeProvider, true)}
              >
                <Icon name="refresh" />
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {chromeSessions.length === 0 ? (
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
                    style={{ justifyContent: 'space-between', width: '100%', textAlign: 'left' }}
                    onClick={async () => {
                      try {
                        const opened = await api.call<ChatCharacter>('chats.chrome-open', {
                          providerId: chromeProvider,
                          url: sess.url,
                          title: sess.title,
                          name: sess.title || PROVIDER_META[chromeProvider].label,
                        })
                        setDetailsById((prev) => ({ ...prev, [opened.id]: opened }))
                        setSelectedIds((prev) => (prev.includes(opened.id) ? prev : [...prev, opened.id]))
                        setFocusId(opened.id)
                        setSidebarTab('characters')
                        await loadCharacters()
                      } catch (cause) {
                        setActionError((cause as Error).message)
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
          <span data-chats-waiting-extension={!connected ? 'true' : undefined}>
            <span className={`chats-status-dot${connected ? ' is-connected' : ''}`} />
            {connected
              ? isZh
                ? `扩展已连接 (${status?.providers?.length ?? 0})`
                : `Extension ready (${status?.providers?.length ?? 0})`
              : isZh
                ? '等待 Chrome 扩展'
                : 'Waiting for extension'}
          </span>
          <div style={{ display: 'inline-flex', gap: 4 }}>
            <button
              type="button"
              className="chats-icon-btn"
              title={isZh ? '同步 Chrome 登录态' : 'Sync Chrome'}
              onClick={() => void api.call('chats.sync').then(() => onRefreshStatus()).catch(() => {})}
            >
              <Icon name="sync" />
            </button>
            <button
              type="button"
              className="chats-icon-btn"
              disabled={loading}
              title={isZh ? '刷新状态' : 'Refresh status'}
              onClick={() => void onRefreshStatus()}
            >
              <Icon name="refresh" />
            </button>
          </div>
        </footer>
      </aside>

      {/* Main Stage */}
      <div className="chats-stage">
        <div className="chats-stage-toolbar">
          <div className="chats-mode-group">
            <button
              type="button"
              id="btn-mode-grid"
              data-chats-mode="grid"
              className={`chats-mode-btn${viewMode === 'grid' ? ' is-active' : ''}`}
              onClick={() => setViewMode('grid')}
            >
              {isZh ? '多会话网格' : 'Grid'}
            </button>
            <button
              type="button"
              id="btn-mode-focus"
              data-chats-mode="focus"
              className={`chats-mode-btn${viewMode === 'focus' ? ' is-active' : ''}`}
              onClick={() => setViewMode('focus')}
            >
              {isZh ? '专注' : 'Focus'}
            </button>
          </div>

          {viewMode === 'grid' && (
            <button
              type="button"
              id="btn-grid-cols"
              data-chats-grid-cols={gridCols}
              className="chats-toolbar-btn"
              onClick={() => setGridCols((c) => (c === 3 ? 1 : ((c + 1) as 1 | 2 | 3)))}
            >
              {gridCols} {isZh ? '列' : 'Cols'}
            </button>
          )}

          <button
            type="button"
            id="btn-copy-all"
            data-chats-copy-all="true"
            className="chats-toolbar-btn"
            onClick={handleCopyAll}
          >
            <Icon name="copy" />
            <span>{isZh ? '复制全部' : 'Copy All'}</span>
          </button>

          {activeFocusChar && (
            <>
              <button
                type="button"
                className="chats-toolbar-btn"
                onClick={() => void handleNewChat(activeFocusChar.id)}
              >
                <Icon name="add" />
                <span>{isZh ? '新对话' : 'New Chat'}</span>
              </button>
              <button
                type="button"
                className="chats-toolbar-btn"
                data-chats-fork="true"
                onClick={() => void handleFork(activeFocusChar.id)}
              >
                <Icon name="git-branch" />
                <span>{isZh ? 'Fork 克隆' : 'Fork'}</span>
              </button>
            </>
          )}
        </div>

        {/* Focus Bar */}
        {viewMode === 'focus' && activeFocusChar && (
          <div className="focus-bar" data-chats-focus-bar="true">
            <strong>{activeFocusChar.name}</strong>
            <span className="chats-provider-tag">
              {PROVIDER_META[activeFocusChar.providerId]?.label ?? activeFocusChar.providerId}
            </span>
            {activeFocusChar.model && <span className="chats-provider-tag">{activeFocusChar.model}</span>}
            {(modelsByChar[activeFocusChar.id]?.length ?? 0) > 0 && (
              <select
                aria-label="Model"
                value={activeFocusChar.model || ''}
                onChange={(e) => void handleModelChange(activeFocusChar.id, e.target.value)}
                style={{
                  padding: '3px 7px',
                  borderRadius: 6,
                  border: '1px solid var(--border-soft)',
                  background: 'var(--bg)',
                  color: 'var(--fg)',
                  fontSize: 12,
                }}
              >
                {modelsByChar[activeFocusChar.id].map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
            <div style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', marginLeft: 'auto' }}>
              {DEFAULT_TOOLS.map((tool) => {
                const isOn = activeFocusChar.tools?.includes(tool.id)
                return (
                  <button
                    key={tool.id}
                    type="button"
                    data-tool-id={tool.id}
                    data-chats-tool={tool.id}
                    aria-pressed={isOn}
                    className={`chats-toolbar-btn${isOn ? ' is-active' : ''}`}
                    style={{ padding: '3px 8px', fontSize: 11.5 }}
                    onClick={() => void handleToolToggle(activeFocusChar.id, tool.id)}
                  >
                    {isZh ? tool.labelZh : tool.label}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Multi-Send Round Status Strip */}
        {viewMode === 'grid' && targetCharacterIds.length > 0 && (
          <div className="round-status-strip">
            {targetCharacterIds.map((id) => {
              const char = detailsById[id]
              const summary = characters.find((c) => c.id === id)
              const latest = getLatestRound(char)
              const label = char?.name ?? summary?.name ?? id
              const st = latest?.status ?? 'idle'
              return (
                <span key={id} className="chats-provider-tag">
                  {label}: {latest?.statusPhase || st}
                  {latest?.latencyMs ? ` (${latest.latencyMs}ms)` : ''}
                </span>
              )
            })}
          </div>
        )}

        {(error || actionError) && (
          <div role="alert" style={{ padding: '6px 14px', fontSize: 12, color: 'var(--red)', borderBottom: '1px solid var(--border-soft)' }}>
            {actionError || error}
          </div>
        )}

        {/* Body */}
        <div className="chats-stage-body">
          {targetCharacterIds.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '48px 20px', color: 'var(--fg-dim)', fontSize: 13 }}>
              {isZh
                ? '在左侧勾选一个或多个角色，即可同时发送消息并并行查看所有网页端 AI 的返回成果。'
                : 'Select one or more characters on the left to send simultaneously and view parallel Web AI results.'}
            </div>
          ) : viewMode === 'grid' ? (
            <div className={`reply-grid cols-${effectiveCols}`}>
              {targetCharacterIds.map((id) => {
                const char = detailsById[id]
                const summary = characters.find((c) => c.id === id)
                const latest = getLatestRound(char)
                const meta = PROVIDER_META[(char?.providerId ?? summary?.providerId ?? 'gemini') as ChatProviderId]
                return (
                  <article key={id} className="reply-card round-card" data-character-card={id} data-round-index={Math.max(0, (char?.rounds.length ?? 1) - 1)}>
                    <header className="reply-card-header">
                      <span
                        className="chats-character-avatar"
                        style={{ width: 22, height: 22, fontSize: 10.5, background: char?.color || meta.color }}
                      >
                        {(char?.name ?? summary?.name ?? '?').slice(0, 1).toUpperCase()}
                      </span>
                      <strong>{char?.name ?? summary?.name ?? id}</strong>
                      <span className="chats-provider-tag">{meta.label}</span>
                      {(char?.model || summary?.model) && (
                        <span className="chats-provider-tag">{char?.model || summary?.model}</span>
                      )}
                      <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4 }}>
                        <button
                          type="button"
                          className="chats-icon-btn"
                          data-chats-expand="true"
                          data-reader-open="true"
                          aria-label={isZh ? '全屏阅读' : 'Expand'}
                          title={isZh ? '全屏阅读' : 'Expand'}
                          onClick={() =>
                            setReaderModal({
                              title: char?.name ?? summary?.name ?? id,
                              text: latest?.assistantText || '',
                            })
                          }
                        >
                          <Icon name="screen-full" />
                        </button>
                        <button
                          type="button"
                          className="chats-icon-btn"
                          data-chats-fork="true"
                          data-round-fork="true"
                          aria-label="Fork"
                          title={isZh ? 'Fork 克隆角色' : 'Fork character'}
                          onClick={() => void handleFork(id, latest?.id)}
                        >
                          <Icon name="git-branch" />
                        </button>
                      </div>
                    </header>
                    {latest?.prompt && <div className="chats-prompt-bubble">{latest.prompt}</div>}
                    <div className="reply-card-body">
                      {latest?.error ? (
                        <div style={{ color: 'var(--red)', fontSize: 12.5 }}>{latest.error}</div>
                      ) : latest?.assistantText ? (
                        <WebAiMarkdown
                          text={latest.assistantText}
                          onImageClick={(src, alt) => setLightbox({ src, alt })}
                        />
                      ) : latest?.status === 'streaming' ? (
                        <span style={{ color: 'var(--fg-dim)', fontSize: 12.5 }}>
                          {latest.statusPhase || (isZh ? '生成中…' : 'Streaming…')}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--fg-dim)', fontSize: 12.5 }}>
                          {isZh ? '等待发送消息…' : 'Ready for prompt…'}
                        </span>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 880, margin: '0 auto' }}>
              {(activeFocusChar?.rounds ?? []).length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px 16px', color: 'var(--fg-dim)', fontSize: 13 }}>
                  {isZh ? '发送第一条消息开始此角色的独立会话。' : 'Send your first message to start this character session.'}
                </div>
              ) : (
                (activeFocusChar?.rounds ?? []).map((round, idx) => (
                  <article key={round.id} className="round-card reply-card" data-round-index={idx}>
                    <header className="reply-card-header">
                      <span>#{idx + 1}</span>
                      {round.model && <span className="chats-provider-tag">{round.model}</span>}
                      {round.latencyMs && <span className="chats-provider-tag">{round.latencyMs}ms</span>}
                      <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4 }}>
                        <button
                          type="button"
                          className="chats-icon-btn"
                          data-chats-expand="true"
                          data-reader-open="true"
                          aria-label={isZh ? '全屏阅读' : 'Expand'}
                          onClick={() =>
                            setReaderModal({
                              title: `${activeFocusChar?.name ?? 'Reply'} #${idx + 1}`,
                              text: round.assistantText || '',
                            })
                          }
                        >
                          <Icon name="screen-full" />
                        </button>
                        <button
                          type="button"
                          className="chats-icon-btn"
                          data-round-fork="true"
                          aria-label={isZh ? '从此轮 Fork 克隆' : 'Fork from round'}
                          title={isZh ? '从此轮 Fork 克隆新角色' : 'Fork from this round'}
                          onClick={() => activeFocusChar && void handleFork(activeFocusChar.id, round.id)}
                        >
                          <Icon name="git-branch" />
                        </button>
                      </div>
                    </header>
                    {round.prompt && <div className="chats-prompt-bubble">{round.prompt}</div>}
                    <div className="reply-card-body">
                      {round.error ? (
                        <div style={{ color: 'var(--red)', fontSize: 12.5 }}>{round.error}</div>
                      ) : round.assistantText ? (
                        <WebAiMarkdown
                          text={round.assistantText}
                          onImageClick={(src, alt) => setLightbox({ src, alt })}
                        />
                      ) : (
                        <span style={{ color: 'var(--fg-dim)', fontSize: 12.5 }}>
                          {round.statusPhase || (isZh ? '生成中…' : 'Streaming…')}
                        </span>
                      )}
                    </div>
                  </article>
                ))
              )}
            </div>
          )}
        </div>

        {/* Unified Multi-Session Composer */}
        <div
          className="chats-composer"
          onDragOver={(e) => {
            e.preventDefault()
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (e.dataTransfer?.files?.length) {
              void handleStageFiles(e.dataTransfer.files)
            }
          }}
        >
          {showSlashPalette && filteredSlashCommands.length > 0 && (
            <div className="slash-palette" data-chats-slash-palette="true" role="listbox">
              {filteredSlashCommands.map((item) => (
                <button
                  key={item.cmd}
                  type="button"
                  className="slash-palette-item"
                  onClick={() => void executeSlashCommand(item.cmd)}
                >
                  <strong>{item.cmd}</strong>
                  <span style={{ color: 'var(--fg-dim)', fontSize: 11.5 }}>
                    {isZh ? item.descZh : item.desc}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="chats-target-strip">
            <span style={{ color: 'var(--fg-dim)' }}>
              {isZh ? '并发发送至：' : 'Sending to:'}
            </span>
            {targetCharacterIds.map((id) => {
              const name = detailsById[id]?.name ?? characters.find((c) => c.id === id)?.name ?? id
              return (
                <span key={id} className="chats-target-chip">
                  {name}
                </span>
              )
            })}
          </div>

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
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  >
                    <Icon name="close" />
                  </button>
                </span>
              ))}
            </div>
          )}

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
            <button
              type="button"
              className="chats-toolbar-btn"
              title={isZh ? '添加附件' : 'Attach files'}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="paperclip" />
            </button>
            <textarea
              id="prompt-input"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void handleSend()
                }
              }}
              placeholder={
                isZh
                  ? '输入消息同时发给所选角色，或输入 / 呼出快捷命令…'
                  : 'Send to all selected characters, or type / for commands…'
              }
            />
            {sending ? (
              <button type="button" className="chats-toolbar-btn" onClick={() => void handleStop()}>
                <Icon name="debug-stop" />
                <span>{isZh ? '停止' : 'Stop'}</span>
              </button>
            ) : (
              <button
                type="button"
                className="chats-new-btn"
                disabled={targetCharacterIds.length === 0 || (!prompt.trim() && attachments.length === 0)}
                onClick={() => void handleSend()}
              >
                <Icon name="send" />
                <span>{isZh ? '发送' : 'Send'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Create Character Dialog */}
      {createOpen && (
        <div className="chats-modal-backdrop" onClick={() => setCreateOpen(false)}>
          <form
            role="dialog"
            data-chats-character-dialog="true"
            className="chats-modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleCreateCharacter(e)}
          >
            <h3 style={{ margin: 0, fontSize: 15 }}>
              {isZh ? '新建 Web AI 角色（1:1 独立会话）' : 'New Web AI Character (1:1 Session)'}
            </h3>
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
              <button type="submit" className="chats-new-btn">
                {isZh ? '创建' : 'Create'}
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
    </div>
  )
})
