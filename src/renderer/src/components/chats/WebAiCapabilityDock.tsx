import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  isRetiredChatProvider,
  type ChatCharacter,
  type ChatConnectorItem,
  type ChatProviderEffortOption,
  type ChatProviderId,
  type ChatProviderModelOption,
  type ChatProviderView,
  type ChatStatusSnapshot,
  type ChatToolState,
} from '../../../../shared/chats'
import {
  getCapabilityDef,
  getProviderDefaultModelLabel,
  getProviderProfile,
  getProviderShortLabel,
  chatModelLabel,
  isNativeWebAiProvider,
  localizeProviderOptionDescription,
  normalizeConnectorKey,
  resolveProviderCapabilities,
  resolveSelectedModelId,
  type ResolvedCapabilityTool,
} from '../../../../shared/chats-capabilities'
import { api } from '../../api'
import { usePresence } from '../../chat/surfaceMotion'
import '../../styles/chats-ux-modes.css'
import { Icon } from '../Icon'

export type CachedProviderOptions = {
  models: ChatProviderModelOption[]
  currentModel: string
  efforts?: ChatProviderEffortOption[]
  currentEffort?: string
  tools: ChatToolState[]
  verified: boolean
  updatedAt: number
}

const LEGACY_CACHE_KEYS = [
  'aexus.web-ai-provider-options-v1',
  'aexus.web-ai-provider-options-v2',
  'aexus.web-ai-provider-options-v3',
  'aexus.web-ai-provider-options-v4',
  'aexus.web-ai-provider-options-v5',
  'aexus.web-ai-provider-options-v6',
]
const PROVIDER_CACHE_KEY = 'aexus.web-ai-session-options-v1'

let legacyCleaned = false
function purgeLegacyCacheOnce() {
  if (legacyCleaned) return
  legacyCleaned = true
  try {
    for (const key of LEGACY_CACHE_KEYS) localStorage.removeItem(key)
  } catch {
    // Ignore storage access errors.
  }
}

function readAllCachedOptions(): Record<string, CachedProviderOptions> {
  purgeLegacyCacheOnce()
  try {
    const raw = localStorage.getItem(PROVIDER_CACHE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function loadCachedProviderOptions(characterId: string): CachedProviderOptions | null {
  const all = readAllCachedOptions()
  const entry = all[characterId]
  if (!entry?.verified || Date.now() - entry.updatedAt > 30 * 60_000) return null
  return {
    models: Array.isArray(entry.models) ? entry.models.filter(m => !/^(?:Upload a file|Skills|Add connector|Files)$/i.test(m.name)) : [],
    currentModel: typeof entry.currentModel === 'string' ? entry.currentModel : '',
    efforts: Array.isArray(entry.efforts) ? entry.efforts : [],
    currentEffort: typeof entry.currentEffort === 'string' ? entry.currentEffort : '',
    tools: Array.isArray(entry.tools) ? entry.tools : [],
    verified: true,
    updatedAt: Number(entry.updatedAt || 0),
  }
}

export function saveCachedProviderOptions(
  characterId: string,
  data: {
    models: ChatProviderModelOption[]
    currentModel: string
    efforts?: ChatProviderEffortOption[]
    currentEffort?: string
    tools: ChatToolState[]
    verified?: boolean
  },
) {
  try {
    const all = readAllCachedOptions()
    const prev = all[characterId]
    const nextVerified = data.verified !== false
    const sanitizeCatalogTools = (list: ChatToolState[]) => list.map((t) => ({ ...t, active: false }))
    const rawTools = nextVerified ? data.tools : (prev?.verified ? prev.tools : data.tools)
    all[characterId] = {
      models: data.models.length ? data.models : (prev?.models ?? []),
      currentModel: data.currentModel || prev?.currentModel || '',
      efforts: data.efforts ?? prev?.efforts ?? [],
      currentEffort: data.currentEffort ?? prev?.currentEffort ?? '',
      tools: sanitizeCatalogTools(rawTools),
      verified: nextVerified || Boolean(prev?.verified),
      updatedAt: Date.now(),
    }
    localStorage.setItem(PROVIDER_CACHE_KEY, JSON.stringify(all))
  } catch {
    // Ignore storage quota or private context errors.
  }
}

export function pruneCachedProviderTool(characterId: string, toolId: string) {
  try {
    const all = readAllCachedOptions()
    const entry = all[characterId]
    if (!entry || !Array.isArray(entry.tools)) return
    const needle = toolId.trim().toLowerCase()
    const filtered = entry.tools.filter(
      (t) => t.id.toLowerCase() !== needle && t.name.toLowerCase() !== needle,
    )
    if (filtered.length !== entry.tools.length) {
      all[characterId] = { ...entry, tools: filtered, updatedAt: Date.now() }
      localStorage.setItem(PROVIDER_CACHE_KEY, JSON.stringify(all))
    }
  } catch {
    // Ignore storage access errors.
  }
}

function formatAge(timestamp: number, isZh: boolean): string {
  if (!timestamp) return ''
  const secs = Math.max(0, Math.round((Date.now() - timestamp) / 1000))
  if (secs < 45) return isZh ? '刚刚同步' : 'Just synced'
  const mins = Math.round(secs / 60)
  if (mins < 60) return isZh ? `${mins} 分钟前` : `${mins}m ago`
  const hrs = Math.round(mins / 60)
  if (hrs < 24) return isZh ? `${hrs} 小时前` : `${hrs}h ago`
  return isZh ? '上次同步' : 'Earlier'
}

export const WebAiCapabilityBar = memo(function WebAiCapabilityBar({
  character,
  providerView,
  nativeAuthEntry,
  isZh,
  connected,
  nativeEngine = false,
  axSelected,
  busy,
  pendingToolId,
  pendingConnectorId = null,
  switchingModel,
  switchingEffort = false,
  optionsOpen,
  optionsLoading,
  optionsError,
  liveOptions,
  connectors = [],
  onToggleOptions,
  onRefreshOptions,
  onSelectModel,
  onSelectEffort,
  onSelectMode,
  onToggleTool,
  onToggleConnector,
  onOpenWebView,
  onSyncChromeAuth,
  syncingChromeAuth = false,
  onReconnect,
  reconnecting,
  onOpenSetup,
}: {
  character: ChatCharacter
  providerView?: ChatProviderView
  nativeAuthEntry?: NonNullable<ChatStatusSnapshot['nativeAuth']>[string]
  isZh: boolean
  connected: boolean
  nativeEngine?: boolean
  axSelected: boolean
  busy: boolean
  pendingToolId: string | null
  pendingConnectorId?: string | null
  switchingModel: boolean
  switchingEffort?: boolean
  optionsOpen: boolean
  optionsLoading: boolean
  optionsError?: string
  liveOptions: CachedProviderOptions | null
  connectors?: ChatConnectorItem[]
  onToggleOptions: (open?: boolean) => void
  onRefreshOptions: (openModelPanel?: boolean) => void
  onSelectModel: (model: string) => void
  onSelectEffort?: (effort: string) => void
  onSelectMode?: (mode: string) => void
  onToggleTool: (toolId: string) => void
  onToggleConnector?: (connectorId: string) => void
  onOpenWebView?: (url?: string) => void
  onSyncChromeAuth?: () => void
  syncingChromeAuth?: boolean
  onReconnect: () => void
  reconnecting: boolean
  onOpenSetup: () => void
}) {
  const dockRef = useRef<HTMLDivElement>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const effortTrigger = useRef<HTMLButtonElement>(null)
  const toolsTrigger = useRef<HTMLButtonElement>(null)
  const connectorsTrigger = useRef<HTMLButtonElement>(null)
  const grokDeeperTrigger = useRef<HTMLButtonElement>(null)
  const [effortMenuOpen, setEffortMenuOpen] = useState(false)
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false)
  const [connectorsMenuOpen, setConnectorsMenuOpen] = useState(false)
  const [grokDeeperOpen, setGrokDeeperOpen] = useState(false)
  const [effortPopoverLeft, setEffortPopoverLeft] = useState<number | undefined>(undefined)
  const [connectorsPopoverLeft, setConnectorsPopoverLeft] = useState<number | undefined>(undefined)
  const [grokDeeperPopoverLeft, setGrokDeeperPopoverLeft] = useState<number | undefined>(undefined)
  const [toolsPopoverLeft, setToolsPopoverLeft] = useState<number | undefined>(undefined)
  const optionsMotion = usePresence(optionsOpen, 120)
  const effortMotion = usePresence(effortMenuOpen, 120)
  const toolsMotion = usePresence(toolsMenuOpen, 120)
  const connectorsMotion = usePresence(connectorsMenuOpen, 120)
  const grokDeeperMotion = usePresence(grokDeeperOpen, 120)
  const profile = getProviderProfile(character.providerId)
  const providerShortLabel = getProviderShortLabel(profile, isZh)
  const isGrok = character.providerId === 'grok'

  const calcPopoverLeft = (triggerEl: HTMLElement | null, popoverWidth: number): number | undefined => {
    if (!triggerEl || !dockRef.current) return undefined
    const dockRect = dockRef.current.getBoundingClientRect()
    const trigRect = triggerEl.getBoundingClientRect()
    const maxLeft = Math.max(0, dockRect.width - popoverWidth)
    return Math.round(Math.max(0, Math.min(trigRect.left - dockRect.left, maxLeft)))
  }

  const closeDockSubmenus = () => {
    setEffortMenuOpen(false)
    setToolsMenuOpen(false)
    setConnectorsMenuOpen(false)
    setGrokDeeperOpen(false)
  }
  const canConnect = connected || nativeEngine || character.providerId === 'fixture'
  const isChallengeRequired = Boolean(
    !axSelected &&
      ((nativeEngine &&
        nativeAuthEntry &&
        (nativeAuthEntry.state === 'challenge_required' || nativeAuthEntry.state === 'challenge_blocked')) ||
        providerView?.status === 'challenge_blocked'),
  )
  const nativeUnauth = Boolean(
    nativeEngine &&
      nativeAuthEntry &&
      (nativeAuthEntry.authenticated === false ||
        nativeAuthEntry.state === 'login_required' ||
        nativeAuthEntry.state === 'unauthenticated' ||
        nativeAuthEntry.state === 'challenge_required' ||
        nativeAuthEntry.state === 'challenge_blocked'),
  )
  const explicitChromeOverride = Boolean(!nativeEngine && connected && character.transport === 'chrome_extension')
  const requiresSignIn =
    !axSelected &&
    !explicitChromeOverride &&
    (nativeUnauth || providerView?.status === 'unauthenticated' || providerView?.status === 'challenge_blocked')
  // In native Electron mode, allow pre-configuring Model/Effort/Task Mode/Tools/Connectors even before sign-in.
  const controlsRequireAuth = !nativeEngine && requiresSignIn
  const providerReady =
    !requiresSignIn &&
    (character.providerId === 'fixture' ||
      (nativeEngine && nativeAuthEntry
        ? nativeAuthEntry.authenticated === true
        : providerView?.status === 'ready'))

  const effectiveOptions = liveOptions
  const hasVerifiedScan = Boolean(liveOptions?.verified || character.providerId === 'fixture')

  const effortNoiseRe =
    /^(?:instant|pro|extra\s+high|very\s+high|high|medium|low|light|standard|extended|minimal|max|fast\s+thinking|deep\s+thinking|standard\s+thinking|extended\s+thinking|thinking\s+time|reasoning\s+effort|thinking\s+effort|thinking\s+level|思考强度|思考时间|思考等级|推理强度|标准|轻度|极高|最高|高|中|低|即时|专业|切换到第\s*\d+\s*个|思考研究|千问Go!|AI生视频|PPT创作|AI生图|代码|翻译|AI写作|录音纪要|千问高考|音视频速读)$/i

  const models = useMemo(() => {
    const raw =
      effectiveOptions?.models ?? (character.providerId === 'fixture' ? providerView?.models : undefined) ??
      []
    const seen = new Set<string>()
    return raw.filter((m) => {
      if (!m?.id || !m?.name || effortNoiseRe.test(m.name.trim()) || /^\d+$/.test(m.name.trim())) return false
      const key = `${(m.id || '').toLowerCase()}::${(m.name || '').toLowerCase()}`
      if (seen.has(m.id.toLowerCase()) || seen.has(key)) return false
      seen.add(m.id.toLowerCase())
      seen.add(key)
      return true
    })
  }, [effectiveOptions?.models, providerView?.models, character.providerId])

  const cleanModelStr = (v?: string) => (v && !effortNoiseRe.test(v.trim()) && !/^\d+$/.test(v.trim()) ? v.trim() : '')
  const rawEffectiveModel =
    cleanModelStr(character.model) ||
    cleanModelStr(effectiveOptions?.currentModel) ||
    ''

  const selectedModelValue = resolveSelectedModelId(models, rawEffectiveModel)
  const matchedModel = selectedModelValue ? models.find((m) => m.id === selectedModelValue) : undefined
  const currentModelName = matchedModel?.name || rawEffectiveModel

  const normalizeEffortKey = (raw: string): string => {
    const lower = raw.trim().toLowerCase().replace(/[\s-]+/g, '_')
    if (lower === 'instant' || lower === '即时') return 'instant'
    if (lower === 'low' || lower === 'light' || lower === '低') return 'low'
    if (lower === 'medium' || lower === 'standard' || lower === '中') return 'medium'
    if (lower === 'high' || lower === '高') return 'high'
    if (lower === 'extra_high' || lower === 'very_high' || lower === 'max' || lower === '极高') return 'extra_high'
    if (lower === 'off' || lower === '标准') return 'off'
    if (lower === 'auto' || lower === '自动') return 'auto'
    if (lower === 'think' || lower === 'deep_think' || lower === 'extended' || lower === '深度思考' || lower === '思考') return 'think'
    if (lower === 'deep_search' || lower === 'deepsearch' || lower === '深度搜索') return 'deep_search'
    if (lower === 'deeper_search' || lower === 'deepersearch' || lower === '更深搜索') return 'deeper_search'
    return lower
  }

  const efforts = useMemo<ChatProviderEffortOption[]>(() => {
    if (!profile.supportsThinkingEffort) return []
    const raw = effectiveOptions?.efforts ?? []
    const seen = new Set<string>()
    const live = raw.filter((e) => {
      const name = typeof e?.name === 'string' ? e.name.trim() : ''
      if (!name || /^\d+$/.test(name)) return false
      const key = name.toLowerCase()
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
    const defaultId = profile.defaultEfforts?.find((d) => d.defaultSelected)?.id
    const defaultDescByKey = new Map(
      (profile.defaultEfforts ?? []).map((d) => [
        normalizeEffortKey(d.id || d.label),
        isZh ? (d.descriptionZh || d.description || '') : (d.description || ''),
      ]),
    )
    if (live.length > 0) {
      const enriched = live.map((e) => {
        const key = normalizeEffortKey(e.id || e.name)
        const desc = e.description
          ? localizeProviderOptionDescription(e.description, isZh)
          : (defaultDescByKey.get(key) || '')
        return desc ? { ...e, description: desc } : e
      })
      if (enriched.some((e) => e.selected)) return enriched
      const fallbackIdx = defaultId
        ? enriched.findIndex((e) => normalizeEffortKey(e.id) === defaultId || normalizeEffortKey(e.name) === defaultId)
        : enriched.findIndex((e) => normalizeEffortKey(e.id) === 'medium' || normalizeEffortKey(e.name) === 'medium')
      const idx = fallbackIdx >= 0 ? fallbackIdx : 0
      return enriched.map((e, i) => ({ ...e, selected: i === idx }))
    }
    if (profile.defaultEfforts?.length) {
      return profile.defaultEfforts.map((d) => {
        const desc = isZh ? (d.descriptionZh || d.description) : d.description
        return {
          id: d.id,
          name: d.label,
          ...(desc ? { description: desc } : {}),
          ...(d.defaultSelected ? { selected: true } : {}),
        }
      })
    }
    return []
  }, [effectiveOptions?.efforts, profile.supportsThinkingEffort, profile.defaultEfforts, isZh])

  const formatEffortLabel = (raw: string): string => {
    const trimmed = raw.trim()
    if (!trimmed) return ''
    const norm = normalizeEffortKey(trimmed)
    if (isZh) {
      if (norm === 'instant') return '即时'
      if (norm === 'low') return '低'
      if (norm === 'medium') return '中'
      if (norm === 'high') return '高'
      if (norm === 'extra_high') return '极高'
      if (norm === 'off') return '标准'
      if (norm === 'auto') return '自动'
      if (norm === 'think') return '深度思考'
      if (norm === 'deep_search') return '深度搜索'
      if (norm === 'deeper_search') return '更深搜索'
      return trimmed
    }
    if (norm === 'instant') return 'Instant'
    if (norm === 'low') return 'Low'
    if (norm === 'medium') return 'Medium'
    if (norm === 'high') return 'High'
    if (norm === 'extra_high') return 'Extra High'
    if (norm === 'off') return 'Standard'
    if (norm === 'auto') return 'Auto'
    if (norm === 'think') return 'Deep Think'
    if (norm === 'deep_search') return 'DeepSearch'
    if (norm === 'deeper_search') return 'DeeperSearch'
    return trimmed
  }

  const cleanEffortStr = (v?: string) => {
    const s = (v || '').trim()
    return s && !/^\d+$/.test(s) ? s : ''
  }
  const rawEffortName =
    cleanEffortStr(character.effort) ||
    cleanEffortStr(effectiveOptions?.currentEffort) ||
    efforts.find((e) => e.selected)?.name ||
    ''
  const currentEffortName = profile.supportsThinkingEffort ? rawEffortName : ''
  const currentEffortDisplay = formatEffortLabel(currentEffortName)
  const showEffortPill = Boolean(onSelectEffort && profile.supportsThinkingEffort)

  // Grok mutually-exclusive reasoning / search mode (Auto | Think | DeepSearch | DeeperSearch)
  const grokEffortNorm = normalizeEffortKey(
    cleanEffortStr(character.effort) || cleanEffortStr(effectiveOptions?.currentEffort) || '',
  )
  const grokMode: 'auto' | 'think' | 'deep_search' | 'deeper_search' = !isGrok
    ? 'auto'
    : grokEffortNorm === 'deeper_search'
      ? 'deeper_search'
      : grokEffortNorm === 'deep_search' || character.tools.includes('deep_research')
        ? 'deep_search'
        : grokEffortNorm === 'think' || grokEffortNorm === 'high' || character.tools.includes('think')
          ? 'think'
          : 'auto'

  const verifiedTools = liveOptions?.tools ?? (character.providerId === 'fixture' ? providerView?.tools : undefined)

  const capabilities = useMemo(
    () => resolveProviderCapabilities(character.providerId, character.tools, isZh, verifiedTools),
    [character.providerId, character.tools, isZh, verifiedTools],
  )

  const deepResearchCap = useMemo<ResolvedCapabilityTool | undefined>(() => {
    if (isGrok) return undefined
    const found = capabilities.find((c) => c.id === 'deep_research')
    if (found) return found
    if (!profile.supportsDeepResearch) return undefined
    const def = getCapabilityDef('deep_research')
    if (!def) return undefined
    return {
      id: def.id,
      icon: def.icon,
      label: isZh ? def.labelZh : def.label,
      shortLabel: isZh ? def.shortLabelZh : def.shortLabel,
      description: isZh ? def.descriptionZh : def.description,
      slashCommand: def.slashCommand,
      active: character.tools.includes('deep_research'),
      priority: def.priority,
    }
  }, [isGrok, capabilities, profile.supportsDeepResearch, isZh, character.tools])

  // Generic tools popover excludes Task (Gemini segmented switch), Connectors (dedicated Connectors popover),
  // and Grok's Think/DeepSearch (dedicated Grok mode switcher).
  const isGeminiTaskMode = character.providerId === 'gemini' && (character.providerMode === 'task' || character.tools.includes('task'))
  const isGrokBuilderMode = isGrok && (character.providerMode === 'builder' || character.providerMode === 'build')
  const popoverCapabilities = useMemo(
    () =>
      capabilities.filter(
        (c) =>
          c.id !== 'task' &&
          c.id !== 'connectors' &&
          !(isGrok && (c.id === 'think' || c.id === 'deep_research')),
      ),
    [capabilities, isGrok],
  )
  // Surface active tools first in the inline strip so narrow/mobile viewports never hide an active mode.
  // Deep Research and Gemini Task Mode are pinned separately so they are NEVER pushed into +N overflow.
  const inlineOrdered = useMemo(
    () =>
      popoverCapabilities
        .filter((c) => c.id !== 'deep_research')
        .sort((a, b) => Number(b.active) - Number(a.active) || a.priority - b.priority),
    [popoverCapabilities],
  )
  const maxInlineTools =
    character.providerId === 'gemini'
      ? isZh
        ? 2
        : 1
      : character.providerId === 'grok'
        ? 2
        : 3
  // Never hide 1 lonely tool behind a "+1" overflow popover: if only 1 item would overflow, keep all inline.
  const effectiveInlineLimit =
    inlineOrdered.length <= maxInlineTools + 1 ? inlineOrdered.length : maxInlineTools
  const inlineTools = useMemo(
    () => inlineOrdered.slice(0, effectiveInlineLimit),
    [inlineOrdered, effectiveInlineLimit],
  )
  const overflowTools = useMemo(
    () => inlineOrdered.slice(effectiveInlineLimit),
    [inlineOrdered, effectiveInlineLimit],
  )
  const activeOverflowCount = overflowTools.filter((c) => c.active).length

  // Only surface genuinely discovered/connected connectors for signed-in accounts (never hardcoded personal entries).
  const quickConnectors = useMemo<ChatConnectorItem[]>(() => {
    if (requiresSignIn) return []
    const activeKeys = new Set((character.connectors ?? []).map(normalizeConnectorKey))
    const byKey = new Map<string, ChatConnectorItem>()
    for (const item of connectors) {
      if (!item || typeof item !== 'object') continue
      const key = normalizeConnectorKey(item.id || item.name)
      if (!key) continue
      const existing = byKey.get(key)
      byKey.set(key, {
        ...existing,
        ...item,
        enabled: Array.isArray(character.connectors) ? activeKeys.has(key) : Boolean(item.enabled || activeKeys.has(key)),
      })
    }
    return [...byKey.values()]
  }, [requiresSignIn, character.connectors, connectors])

  useEffect(() => {
    if (toolsMenuOpen && overflowTools.length === 0 && (inlineTools.length > 0 || hasVerifiedScan)) {
      setToolsMenuOpen(false)
    }
  }, [toolsMenuOpen, overflowTools.length, inlineTools.length, hasVerifiedScan])

  // Close popover(s) on outside click or Escape
  useEffect(() => {
    if (!optionsOpen && !effortMenuOpen && !toolsMenuOpen && !connectorsMenuOpen && !grokDeeperOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (dockRef.current && !dockRef.current.contains(event.target as Node)) {
        onToggleOptions(false)
        setEffortMenuOpen(false)
        setToolsMenuOpen(false)
        setConnectorsMenuOpen(false)
        setGrokDeeperOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        const focused = document.activeElement
        if (focused?.closest('#chats-focus-options')) modelTrigger.current?.focus({ preventScroll: true })
        if (focused?.closest('#chats-effort-options')) effortTrigger.current?.focus({ preventScroll: true })
        if (focused?.closest('#chats-tools-options')) toolsTrigger.current?.focus({ preventScroll: true })
        if (focused?.closest('#chats-connectors-options')) connectorsTrigger.current?.focus({ preventScroll: true })
        if (focused?.closest('#chats-grok-deeper-options')) grokDeeperTrigger.current?.focus({ preventScroll: true })
        onToggleOptions(false)
        setEffortMenuOpen(false)
        setToolsMenuOpen(false)
        setConnectorsMenuOpen(false)
        setGrokDeeperOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [optionsOpen, effortMenuOpen, toolsMenuOpen, connectorsMenuOpen, grokDeeperOpen, onToggleOptions])

  if (axSelected) return null

  const matchedCharModel = character.model
    ? models.find((m) => m.id === resolveSelectedModelId(models, character.model))
    : undefined

  const selectValue = selectedModelValue || character.model || ''

  const defaultModelDisplay = getProviderDefaultModelLabel(profile, isZh)
  const modelButtonLabel =
    character.providerId === 'claude_code'
      ? providerShortLabel
      : currentModelName
        ? chatModelLabel(character.providerId, currentModelName)
        : profile.supportsModelSwitch
          ? defaultModelDisplay
          : providerShortLabel

  const activeConnectors = quickConnectors.filter((c) => c.enabled)
  const connectorsPillLabel =
    activeConnectors.length === 1
      ? activeConnectors[0].label || activeConnectors[0].name
      : activeConnectors.length > 1
        ? isZh
          ? `连接器 · ${activeConnectors.length}`
          : `Connectors · ${activeConnectors.length}`
        : isZh
          ? '连接器'
          : 'Connectors'

  const statusTone = !canConnect
    ? 'is-offline'
    : requiresSignIn
      ? 'is-warn'
      : providerReady || hasVerifiedScan
        ? 'is-ready'
        : 'is-offline'

  const statusText = !canConnect
    ? isZh
      ? '未连接 Chrome'
      : 'Chrome offline'
    : isChallengeRequired
      ? isZh
        ? '需安全验证'
        : 'Verify required'
    : requiresSignIn
      ? isZh
        ? '待登录'
        : 'Sign in required'
      : providerReady || hasVerifiedScan
        ? isZh
          ? '已就绪'
          : 'Ready'
        : isZh
          ? '待登录'
          : 'Sign in needed'

  const renderToolPill = (cap: ResolvedCapabilityTool) => {
    const isPending = pendingToolId === cap.id
    const disabled = busy || Boolean(pendingToolId) || switchingModel || switchingEffort || !canConnect || controlsRequireAuth
    const hint = cap.slashCommand
      ? `${cap.label} (${cap.slashCommand}) — ${cap.description}`
      : `${cap.label} — ${cap.description}`
    return (
      <button
        key={cap.id}
        type="button"
        data-tool-id={cap.id}
        data-chats-tool={cap.id}
        aria-pressed={cap.active}
        aria-busy={isPending}
        disabled={disabled}
        title={
          !canConnect
            ? isZh
              ? '请先连接 Chrome 扩展'
              : 'Connect Chrome first'
            : controlsRequireAuth
              ? isZh
                ? `请先登录 ${providerShortLabel}`
                : `Sign in to ${providerShortLabel} first`
              : hint
        }
        className={`chats-cap-pill${cap.active ? ' is-active' : ''}${isPending ? ' is-pending' : ''}`}
        onClick={() => onToggleTool(cap.id)}
      >
        <Icon name={cap.icon} />
        <span>{cap.shortLabel}</span>
      </button>
    )
  }

  return (
    <div ref={dockRef} className="chats-capability-dock" data-chats-capability-dock="true">
      {profile.supportsModelSwitch && optionsMotion.mounted && (
        <div
          id="chats-focus-options"
          className="chats-capability-popover chats-model-popover"
          data-state={optionsMotion.state}
          inert={!optionsOpen}
          aria-hidden={!optionsOpen || undefined}
          role="dialog"
          aria-label={isZh ? '模型选择' : 'Model selector'}
        >
          <header className="chats-cap-pop-header">
            <div className="chats-cap-pop-title">
              <span className="chats-cap-provider-dot" data-provider-id={character.providerId} style={{ background: profile.color }} />
              <strong>{profile.id === 'doubao' || profile.id === 'qwen' ? providerShortLabel : profile.label}</strong>
              <span className={`chats-cap-status-chip ${statusTone}`}>{statusText}</span>
            </div>
            <div className="chats-cap-pop-actions">
              {canConnect && !requiresSignIn && (
                <button
                  type="button"
                  className="chats-cap-refresh-btn"
                  disabled={optionsLoading}
                  title={
                    nativeEngine
                      ? isZh ? '实时同步可用模型' : 'Sync live models'
                      : isZh ? '从 Chrome 实时检测可用模型' : 'Sync live models from Chrome'
                  }
                  onClick={() => onRefreshOptions(true)}
                >
                  <Icon name="refresh" />
                  <span>{optionsLoading ? (isZh ? '检测中…' : 'Syncing…') : (isZh ? '实时检测' : 'Sync')}</span>
                </button>
              )}
              <button
                type="button"
                className="chats-icon-btn"
                aria-label={isZh ? '关闭面板' : 'Close panel'}
                onClick={() => {
                  modelTrigger.current?.focus({ preventScroll: true })
                  onToggleOptions(false)
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          </header>

          {optionsError && (
            <div className="chats-cap-notice is-warn" role="alert">
              <span>{optionsError}</span>
              <div className="chats-cap-notice-actions">
                <button type="button" className="chats-cap-inline-link" onClick={() => onRefreshOptions(true)}>
                  {isZh ? '重新检测' : 'Retry'}
                </button>
              </div>
            </div>
          )}

          {/* Model Selection */}
          <section className="chats-cap-pop-section">
            <div className="chats-cap-section-head">
              <span className="chats-cap-section-label">
                <Icon name="cpu" />
                {isZh ? '模型选择' : 'Model'}
              </span>
              {effectiveOptions?.updatedAt ? (
                <small className="chats-cap-sync-age">{formatAge(effectiveOptions.updatedAt, isZh)}</small>
              ) : null}
            </div>

            {!canConnect ? (
              <div className="chats-cap-notice" role="status">
                <span>{isZh ? '连接 Chrome 后可读取模型与工具。' : 'Connect Chrome to read model and tool options.'}</span>
                <button type="button" className="chats-cap-inline-link" disabled={reconnecting} onClick={onReconnect}>
                  {reconnecting ? (isZh ? '正在连接…' : 'Connecting…') : (isZh ? '重新连接 Chrome' : 'Reconnect Chrome')}
                </button>
                <button type="button" className="chats-cap-inline-link" onClick={onOpenSetup}>
                  {isZh ? '连接指南' : 'Set up Chrome'}
                </button>
              </div>
            ) : requiresSignIn ? (
              <div className="chats-cap-notice is-warn" role="status">
                <span>
                  {isChallengeRequired
                    ? isZh
                      ? `${providerShortLabel} 需要完成一次应用内安全验证（Cloudflare），完成后即可同步模型并发送消息。`
                      : `${providerShortLabel} requires a one-time in-app security verification before loading live models.`
                    : nativeEngine
                      ? isZh
                        ? `请先登录 ${providerShortLabel} 账号，再读取可用模型。`
                        : `Sign in to ${providerShortLabel} to load live models.`
                      : isZh
                        ? `请先在 Chrome 中登录 ${providerShortLabel}，再读取可用模型。`
                        : `Sign in to ${providerShortLabel} in Chrome to load live models.`}
                </span>
                <div className="chats-cap-notice-actions">
                  {nativeEngine && connected && !isChallengeRequired && onSyncChromeAuth && (
                    <button
                      type="button"
                      className="chats-cap-inline-link"
                      data-chats-sync-chrome-auth="true"
                      disabled={syncingChromeAuth}
                      onClick={() => onSyncChromeAuth()}
                    >
                      <Icon name={syncingChromeAuth ? 'loading' : 'cloud-download'} />
                      {syncingChromeAuth
                        ? isZh ? '导入中…' : 'Importing…'
                        : isZh ? '从 Chrome 导入凭据' : 'Import from Chrome'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="chats-cap-inline-link"
                    onClick={() => {
                      onToggleOptions(false)
                      if (nativeEngine && onOpenWebView) onOpenWebView(providerView?.url || profile.url)
                      else void api.openExternal(providerView?.url || profile.url)
                    }}
                  >
                    {isChallengeRequired
                      ? isZh ? '打开内置网页端验证' : 'Verify in App'
                      : nativeEngine
                        ? isZh ? '应用内登录' : 'Sign in in App'
                        : isZh ? '前往登录' : 'Open in Chrome'}
                    <Icon name={nativeEngine ? 'globe' : 'link-external'} />
                  </button>
                </div>
              </div>
            ) : !profile.supportsModelSwitch ? (
              <p className="chats-cap-model-note">
                {isZh ? profile.modelNoteZh : profile.modelNote}
              </p>
            ) : (
              <div className="chats-cap-model-body">
                {models.length > 0 ? (
                  <div
                    className="chats-model-list"
                    role="radiogroup"
                    aria-label={isZh ? '模型列表' : 'Available models'}
                  >
                    {character.model && !matchedCharModel && (
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selectValue === character.model}
                        data-model-id={character.model}
                        className={`chats-model-option${selectValue === character.model ? ' is-selected' : ''}`}
                        disabled={busy}
                        onClick={() => onSelectModel(character.model!)}
                      >
                        <span className="chats-model-option-copy">
                          <strong>{character.model}</strong>
                        </span>
                        <span className="chats-model-option-state" aria-hidden="true">
                          {selectValue === character.model && <Icon name="check" />}
                        </span>
                      </button>
                    )}
                    {models.map((model) => {
                      const isSelected = selectValue === model.id
                      return (
                        <button
                          key={model.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          data-model-id={model.id}
                          className={`chats-model-option${isSelected ? ' is-selected' : ''}${model.disabled ? ' is-disabled' : ''}`}
                          disabled={busy || switchingModel || switchingEffort || Boolean(pendingToolId) || model.disabled}
                          onClick={() => {
                            if (!isSelected) onSelectModel(model.id)
                          }}
                        >
                          <span className="chats-model-option-copy">
                            <strong>{model.name}</strong>
                            {model.description && <small>{localizeProviderOptionDescription(model.description, isZh)}</small>}
                          </span>
                          <span className="chats-model-option-state" aria-hidden="true">
                            {isSelected ? (
                              <Icon name="check" />
                            ) : (
                              <span className="chats-model-radio-ring" />
                            )}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : optionsLoading ? (
                  <div className="chats-cap-loading-row" role="status">
                    <span>{isZh ? '正在读取网页模型…' : 'Reading web models…'}</span>
                  </div>
                ) : (
                  <div className="chats-cap-notice" role="status">
                    <span>
                      {isZh
                        ? `暂未在 ${providerShortLabel} 当前页面检测到模型菜单（将使用网页当前默认模型）。`
                        : `No model picker detected on ${providerShortLabel} right now (using page default).`}
                    </span>
                    <div className="chats-cap-notice-actions">
                      <button type="button" className="chats-cap-inline-link" onClick={() => onRefreshOptions(true)}>
                        {isZh ? '重新检测' : 'Retry'}
                      </button>
                      <button
                        type="button"
                        className="chats-cap-inline-link"
                        onClick={() => {
                          onToggleOptions(false)
                          if (nativeEngine && onOpenWebView) onOpenWebView(providerView?.url || profile.url)
                          else void api.openExternal(providerView?.url || profile.url)
                        }}
                      >
                        {nativeEngine ? (isZh ? '打开网页端' : 'Open Web View') : (isZh ? '打开网页' : 'Open site')}
                        <Icon name={nativeEngine ? 'globe' : 'link-external'} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {canConnect && (
            <div className="chats-cap-meta-strip">
              <span className={`chats-cap-meta-tag${profile.supportsUpload ? ' is-yes' : ''}`}>
                <Icon name="attach" />
                {profile.supportsUpload
                  ? isZh
                    ? '支持文件/图片'
                    : 'Files & images'
                  : isZh
                    ? '不支持上传'
                    : 'No uploads'}
              </span>
              {profile.supportsNativeMentions && (
                <span className="chats-cap-meta-tag is-yes">
                  <span>@</span>
                  {isZh ? '原生应用/技能' : 'Native Apps'}
                </span>
              )}
              <button
                type="button"
                className="chats-cap-meta-link"
                onClick={() => {
                  onToggleOptions(false)
                  if (nativeEngine && onOpenWebView) onOpenWebView(character.sessionUrl || providerView?.url || profile.url)
                  else void api.openExternal(character.sessionUrl || providerView?.url || profile.url)
                }}
              >
                <span>{nativeEngine ? (isZh ? '内置网页端' : 'Embedded Web') : (isZh ? '打开网页' : 'Open page')}</span>
                <Icon name={nativeEngine ? 'globe' : 'link-external'} />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Dedicated Thinking Effort Popover (dock-level so horizontal scroll on inline strip NEVER clips it) */}
      {showEffortPill && effortMotion.mounted && (
        <div
          id="chats-effort-options"
          className="chats-capability-popover chats-effort-popover"
          style={effortPopoverLeft !== undefined ? { left: effortPopoverLeft } : undefined}
          data-state={effortMotion.state}
          inert={!effortMenuOpen}
          aria-hidden={!effortMenuOpen || undefined}
          role="dialog"
          aria-label={isZh ? '思考程度设置' : 'Thinking effort'}
          data-chats-effort-popover="true"
        >
          <header className="chats-cap-pop-header">
            <div className="chats-cap-pop-title">
              <Icon name="sliders" />
              <strong>{isZh ? '思考程度' : 'Thinking Effort'}</strong>
            </div>
            <div className="chats-cap-pop-actions">
              {canConnect && !requiresSignIn && (
                <button
                  type="button"
                  className="chats-cap-refresh-btn"
                  disabled={optionsLoading || busy}
                  onClick={() => onRefreshOptions(false)}
                >
                  <Icon name="refresh" />
                  <span>{optionsLoading ? (isZh ? '同步中…' : 'Syncing…') : (isZh ? '同步' : 'Sync')}</span>
                </button>
              )}
              <button
                type="button"
                className="chats-icon-btn"
                aria-label={isZh ? '关闭' : 'Close'}
                onClick={() => {
                  effortTrigger.current?.focus({ preventScroll: true })
                  setEffortMenuOpen(false)
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          </header>
          {efforts.length > 0 ? (
            <div className="chats-model-list" role="radiogroup" aria-label={isZh ? '选择思考程度' : 'Select thinking effort'}>
              {efforts.map((eff) => {
                const effNorm = normalizeEffortKey(eff.id || eff.name)
                const curNorm = currentEffortName ? normalizeEffortKey(currentEffortName) : ''
                const isSelected = Boolean(
                  curNorm
                    ? effNorm === curNorm ||
                        eff.name.toLowerCase() === currentEffortName.toLowerCase() ||
                        eff.id.toLowerCase() === currentEffortName.toLowerCase()
                    : eff.selected,
                )
                return (
                  <button
                    key={eff.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    data-effort-id={eff.id}
                    data-effort-name={eff.name}
                    disabled={busy || switchingModel || switchingEffort || Boolean(pendingToolId) || Boolean(eff.disabled) || !canConnect || controlsRequireAuth}
                    className={`chats-model-option${isSelected ? ' is-selected' : ''}${eff.disabled ? ' is-disabled' : ''}`}
                    onClick={() => {
                      if (!isSelected) onSelectEffort?.(eff.name)
                      setEffortMenuOpen(false)
                    }}
                  >
                    <span className="chats-model-option-copy">
                      <strong>{formatEffortLabel(eff.name)}</strong>
                      {eff.description && <small>{localizeProviderOptionDescription(eff.description, isZh)}</small>}
                    </span>
                    <span className="chats-model-option-state" aria-hidden="true">
                      {isSelected ? <Icon name="check" /> : <span className="chats-model-radio-ring" />}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : optionsLoading ? (
            <div className="chats-cap-loading-row" role="status">
              <span>
                {nativeEngine
                  ? isZh ? '正在同步可用思考程度…' : 'Syncing thinking effort levels…'
                  : isZh ? '正在从 Chrome 读取可用思考程度…' : 'Reading thinking effort levels from Chrome…'}
              </span>
            </div>
          ) : (
            <p className="chats-cap-model-note">
              {isZh
                ? '网页当前未提供可选档位。可切换模型后重新同步。'
                : 'No levels were reported for this model. Switch models or sync again.'}
            </p>
          )}
        </div>
      )}

      {/* Grok DeepSearch / DeeperSearch Popover (dock-level, unclipped) */}
      {isGrok && onSelectEffort && grokDeeperMotion.mounted && (
        <div
          id="chats-grok-deeper-options"
          className="chats-capability-popover chats-grok-deeper-popover"
          style={grokDeeperPopoverLeft !== undefined ? { left: grokDeeperPopoverLeft } : undefined}
          data-state={grokDeeperMotion.state}
          data-chats-grok-deeper-popover="true"
          inert={!grokDeeperOpen}
          aria-hidden={!grokDeeperOpen || undefined}
          role="dialog"
          aria-label={isZh ? '深度搜索模式' : 'DeepSearch depth'}
        >
          <header className="chats-cap-pop-header">
            <div className="chats-cap-pop-title">
              <Icon name="search-fuzzy" />
              <strong>{isZh ? '深度搜索档位' : 'DeepSearch Mode'}</strong>
            </div>
            <div className="chats-cap-pop-actions">
              <button
                type="button"
                className="chats-icon-btn"
                aria-label={isZh ? '关闭' : 'Close'}
                onClick={() => {
                  grokDeeperTrigger.current?.focus({ preventScroll: true })
                  setGrokDeeperOpen(false)
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          </header>
          <div className="chats-model-list" role="radiogroup" aria-label={isZh ? '选择深度搜索档位' : 'Select DeepSearch depth'}>
            {([
              {
                id: 'deep_search',
                value: 'DeepSearch',
                label: isZh ? '深度搜索 (DeepSearch)' : 'DeepSearch',
                desc: isZh ? '多轮网页检索与综合分析' : 'Multi-step web search & synthesis',
              },
              {
                id: 'deeper_search',
                value: 'DeeperSearch',
                label: isZh ? '更深搜索 (DeeperSearch)' : 'DeeperSearch',
                desc: isZh ? '更深入的多源研究与长篇推理' : 'Extended deep web investigation',
              },
            ] as const).map((opt) => {
              const isSelected = grokMode === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  data-effort-id={opt.id}
                  data-effort-name={opt.value}
                  disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
                  className={`chats-model-option${isSelected ? ' is-selected' : ''}`}
                  onClick={() => {
                    onSelectEffort(opt.value)
                    setGrokDeeperOpen(false)
                  }}
                >
                  <span className="chats-model-option-copy">
                    <strong>{opt.label}</strong>
                    <small>{opt.desc}</small>
                  </span>
                  <span className="chats-model-option-state" aria-hidden="true">
                    {isSelected ? <Icon name="check" /> : <span className="chats-model-radio-ring" />}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Dedicated Connectors Popover (dock-level, unclipped — lists genuinely connected/discovered connectors) */}
      {quickConnectors.length > 0 && onToggleConnector && connectorsMotion.mounted && (
        <div
          id="chats-connectors-options"
          className="chats-capability-popover chats-connectors-popover"
          style={connectorsPopoverLeft !== undefined ? { left: connectorsPopoverLeft } : undefined}
          data-state={connectorsMotion.state}
          data-chats-connectors-popover="true"
          inert={!connectorsMenuOpen}
          aria-hidden={!connectorsMenuOpen || undefined}
          role="dialog"
          aria-label={isZh ? '连接器与 MCP 插件' : 'Connectors & MCP Plugins'}
        >
          <header className="chats-cap-pop-header">
            <div className="chats-cap-pop-title">
              <Icon name="plug" />
              <strong>{isZh ? '连接器' : 'Connectors'}</strong>
            </div>
            <div className="chats-cap-pop-actions">
              <button
                type="button"
                className="chats-icon-btn"
                aria-label={isZh ? '关闭面板' : 'Close panel'}
                onClick={() => {
                  connectorsTrigger.current?.focus({ preventScroll: true })
                  setConnectorsMenuOpen(false)
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          </header>
          <div className="chats-cap-matrix" role="group" aria-label={isZh ? '插件与连接器' : 'Plugins & Connectors'}>
            {quickConnectors.map((conn) => {
              const isPending = pendingConnectorId === conn.id
              const unavailable = conn.available === false
              return (
                <button
                  key={conn.id}
                  type="button"
                  data-chats-connector={conn.id}
                  aria-pressed={conn.enabled}
                  aria-busy={isPending}
                  disabled={busy || Boolean(pendingConnectorId) || !canConnect || controlsRequireAuth}
                  className={`chats-cap-matrix-row${conn.enabled ? ' is-active' : ''}${unavailable ? ' is-unlinked' : ''}${isPending ? ' is-pending' : ''}`}
                  title={
                    unavailable
                      ? isZh
                        ? `${conn.label || conn.name} 尚未在官网账号绑定 — 点击打开内置网页端绑定`
                        : `${conn.label || conn.name} not connected yet — click to open Connectors in Web View`
                      : conn.description || `${conn.label || conn.name}`
                  }
                  onClick={() => {
                    if (unavailable && !conn.enabled && nativeEngine && onOpenWebView) {
                      setConnectorsMenuOpen(false)
                      onOpenWebView(character.sessionUrl || providerView?.url || profile.url)
                      return
                    }
                    onToggleConnector(conn.id)
                  }}
                >
                  <span className="chats-cap-matrix-icon">
                    <Icon name="plug" />
                  </span>
                  <span className="chats-cap-matrix-copy">
                    <strong>{conn.label || conn.name}</strong>
                    {conn.description && <small>{conn.description}</small>}
                  </span>
                  {unavailable && !conn.enabled ? (
                    <span className="chats-connector-row-link-badge">
                      {isZh ? '去绑定' : 'Link'}
                      <Icon name="link-external" />
                    </span>
                  ) : (
                    <span className={`chats-cap-switch${conn.enabled ? ' is-on' : ''}`} aria-hidden="true">
                      <i />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Dedicated More Tools Popover (only opened by +N / Tools button; excludes Task & Connectors) */}
      {toolsMotion.mounted && (
        <div
          id="chats-tools-options"
          className="chats-capability-popover chats-tools-popover"
          style={toolsPopoverLeft !== undefined ? { left: toolsPopoverLeft } : undefined}
          data-state={toolsMotion.state}
          data-chats-tools-popover="true"
          inert={!toolsMenuOpen}
          aria-hidden={!toolsMenuOpen || undefined}
          role="dialog"
          aria-label={isZh ? '网页实测可用能力' : 'Available page tools'}
        >
          <header className="chats-cap-pop-header">
            <div className="chats-cap-pop-title">
              <Icon name="sliders" />
              <strong>{isZh ? '可用工具' : 'Available Tools'}</strong>
            </div>
            <div className="chats-cap-pop-actions">
              {canConnect && !requiresSignIn && (
                <button
                  type="button"
                  className="chats-cap-refresh-btn"
                  disabled={optionsLoading}
                  onClick={() => onRefreshOptions(false)}
                >
                  <Icon name="refresh" />
                  <span>{optionsLoading ? (isZh ? '检测中…' : 'Syncing…') : (isZh ? '同步' : 'Sync')}</span>
                </button>
              )}
              <button
                type="button"
                className="chats-icon-btn"
                aria-label={isZh ? '关闭面板' : 'Close panel'}
                onClick={() => {
                  toolsTrigger.current?.focus({ preventScroll: true })
                  setToolsMenuOpen(false)
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          </header>

          {overflowTools.length > 0 ? (
            <div className="chats-cap-matrix">
              {overflowTools.map((cap) => {
                const isPending = pendingToolId === cap.id
                const disabled = busy || Boolean(pendingToolId) || switchingModel || switchingEffort || !canConnect || controlsRequireAuth
                return (
                  <button
                    key={cap.id}
                    type="button"
                    data-tool-id={cap.id}
                    data-chats-tool={cap.id}
                    className={`chats-cap-matrix-row${cap.active ? ' is-active' : ''}`}
                    aria-pressed={cap.active}
                    aria-busy={isPending}
                    disabled={disabled}
                    onClick={() => onToggleTool(cap.id)}
                  >
                    <span className="chats-cap-matrix-icon">
                      <Icon name={cap.icon} />
                    </span>
                    <span className="chats-cap-matrix-copy">
                      <strong>
                        {cap.label}
                        {cap.slashCommand && <code>{cap.slashCommand}</code>}
                      </strong>
                      <small>{cap.description}</small>
                    </span>
                    <span className={`chats-cap-switch${cap.active ? ' is-on' : ''}`} aria-hidden="true">
                      <i />
                    </span>
                  </button>
                )
              })}
            </div>
          ) : optionsLoading ? (
            <div className="chats-cap-loading-row" role="status">
              <span>{isZh ? '正在读取网页工具…' : 'Reading web tools…'}</span>
            </div>
          ) : hasVerifiedScan ? (
            <p className="chats-cap-model-note">
              {isZh
                ? `${providerShortLabel} 当前页面未提供额外模式开关，直接发送消息即可。`
                : `No extra mode toggles detected on ${providerShortLabel} right now — just type and send.`}
            </p>
          ) : (
            <p className="chats-cap-model-note">
              {isZh
                ? `点击右上角「同步」，自动读取 ${providerShortLabel} 网页当前实际提供的工具开关。`
                : `Click Sync above to inspect the live tools available on ${providerShortLabel}.`}
            </p>
          )}
        </div>
      )}

      {/* Compact Unified 1-Row Inline Strip inside Composer */}
      <div className="chats-cap-inline-strip">
        {profile.supportsModelSwitch && (
          <button
            ref={modelTrigger}
            type="button"
            className={`chats-model-pill${optionsOpen ? ' is-open' : ''}${switchingModel ? ' is-pending' : ''}`}
            aria-label={isZh ? '选择模型' : 'Choose model'}
            title={isZh ? '切换网页端模型 (/model)' : 'Switch live web model (/model)'}
            disabled={busy}
            aria-expanded={optionsOpen}
            aria-controls={optionsOpen ? 'chats-focus-options' : undefined}
            onClick={() => {
              closeDockSubmenus()
              onToggleOptions()
            }}
          >
            <span className="chats-cap-provider-dot" data-provider-id={character.providerId} style={{ background: profile.color }} />
            <span className="chats-model-pill-text">{modelButtonLabel}</span>
            <Icon name="chevron-down" />
          </button>
        )}

        {/* Gemini authentic side-by-side Chat | Task segmented switch right after Model pill */}
        {character.providerId === 'gemini' && onSelectMode && (
          <div
            className="chats-mode-segmented"
            role="radiogroup"
            aria-label={isZh ? 'Gemini 对话与任务模式' : 'Gemini Chat or Task mode'}
            data-chats-gemini-mode="true"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!isGeminiTaskMode}
              data-chats-mode-option="default"
              disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
              title={isZh ? '对话模式：日常问答与多轮交流' : 'Chat Mode: standard interactive conversation'}
              className={`chats-mode-segment${!isGeminiTaskMode ? ' is-active' : ''}`}
              onClick={() => onSelectMode('default')}
            >
              <Icon name="comment-discussion" />
              <span>{isZh ? '对话' : 'Chat'}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isGeminiTaskMode}
              data-chats-mode-option="task"
              data-chats-mode-toggle="task"
              disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
              title={
                isZh
                  ? 'Work / 任务模式：多步自主执行、远程工具与 MCP 连接器协同'
                  : 'Work / Task Mode: autonomous multi-step delegation & MCP tools'
              }
              className={`chats-mode-segment${isGeminiTaskMode ? ' is-active' : ''}`}
              onClick={() => onSelectMode('task')}
            >
              <Icon name="checklist" />
              <span>{isZh ? 'Work' : 'Work'}</span>
            </button>
          </div>
        )}

        {/* Grok authentic Chat | Builder segmented switch right after Model pill */}
        {isGrok && onSelectMode && (
          <div
            className="chats-mode-segmented"
            role="radiogroup"
            aria-label={isZh ? 'Grok Chat 与 Builder 模式' : 'Grok Chat or Builder mode'}
            data-chats-grok-surface-mode="true"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!isGrokBuilderMode}
              data-chats-mode-option="default"
              disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
              title={isZh ? 'Chat 模式：标准 Grok 对话与分析' : 'Chat Mode: standard Grok conversation'}
              className={`chats-mode-segment${!isGrokBuilderMode ? ' is-active' : ''}`}
              onClick={() => onSelectMode('default')}
            >
              <Icon name="comment-discussion" />
              <span>{isZh ? 'Chat' : 'Chat'}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isGrokBuilderMode}
              data-chats-mode-option="builder"
              data-chats-mode-toggle="builder"
              disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
              title={
                isZh
                  ? 'Builder 模式：Grok Build 可交互应用与实时代码构建'
                  : 'Builder Mode: Grok Build interactive app & live preview mode'
              }
              className={`chats-mode-segment${isGrokBuilderMode ? ' is-active' : ''}`}
              onClick={() => onSelectMode('builder')}
            >
              <Icon name="tools" />
              <span>Builder</span>
            </button>
          </div>
        )}

        {/* Grok mutually-exclusive Auto | Think | DeepSearch (with DeeperSearch depth menu) */}
        {isGrok && onSelectEffort && (
          <div
            className="chats-mode-segmented chats-grok-mode-segmented"
            role="radiogroup"
            aria-label={isZh ? 'Grok 推理与搜索模式' : 'Grok reasoning & search mode'}
            data-chats-grok-mode="true"
          >
            <button
              type="button"
              role="radio"
              aria-checked={grokMode === 'auto'}
              data-chats-grok-option="auto"
              disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
              title={isZh ? '自动模式：标准响应速度' : 'Auto: balanced response speed'}
              className={`chats-mode-segment${grokMode === 'auto' ? ' is-active' : ''}`}
              onClick={() => {
                setGrokDeeperOpen(false)
                onSelectEffort('Auto')
              }}
            >
              <span>{isZh ? '自动' : 'Auto'}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={grokMode === 'think'}
              data-chats-grok-option="think"
              disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
              title={isZh ? '思考模式：开启 Grok 分步推理' : 'Think: step-by-step Grok reasoning'}
              className={`chats-mode-segment${grokMode === 'think' ? ' is-active' : ''}`}
              onClick={() => {
                setGrokDeeperOpen(false)
                onSelectEffort('Think')
              }}
            >
              <Icon name="lightbulb" />
              <span>{isZh ? '思考' : 'Think'}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={grokMode === 'deep_search' || grokMode === 'deeper_search'}
              data-chats-grok-option={grokMode === 'deeper_search' ? 'deeper_search' : 'deep_search'}
              data-chats-deep-research="true"
              disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
              title={
                grokMode === 'deeper_search'
                  ? isZh ? '更深搜索 (DeeperSearch)' : 'DeeperSearch: extended deep web investigation'
                  : isZh ? '深度搜索 (DeepSearch)' : 'DeepSearch: multi-step web search & synthesis'
              }
              className={`chats-mode-segment${grokMode === 'deep_search' || grokMode === 'deeper_search' ? ' is-active' : ''}`}
              onClick={() => {
                setGrokDeeperOpen(false)
                onSelectEffort(grokMode === 'deeper_search' ? 'DeeperSearch' : 'DeepSearch')
              }}
            >
              <Icon name="search-fuzzy" />
              <span>
                {grokMode === 'deeper_search'
                  ? isZh ? '更深搜索' : 'DeeperSearch'
                  : isZh ? '深度搜索' : 'DeepSearch'}
              </span>
            </button>
            <button
              ref={grokDeeperTrigger}
              type="button"
              data-chats-grok-deeper-trigger="true"
              aria-label={isZh ? '切换 DeepSearch 或 DeeperSearch' : 'Choose DeepSearch or DeeperSearch'}
              aria-expanded={grokDeeperOpen}
              aria-controls={grokDeeperOpen ? 'chats-grok-deeper-options' : undefined}
              disabled={busy || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
              title={isZh ? '切换深度搜索档位 (DeepSearch / DeeperSearch)' : 'Switch DeepSearch / DeeperSearch'}
              className={`chats-mode-segment-caret${grokMode === 'deep_search' || grokMode === 'deeper_search' ? ' is-active' : ''}${grokDeeperOpen ? ' is-open' : ''}`}
              onClick={() => {
                const next = !grokDeeperOpen
                onToggleOptions(false)
                closeDockSubmenus()
                if (next) {
                  setGrokDeeperPopoverLeft(calcPopoverLeft(grokDeeperTrigger.current, 296))
                  setGrokDeeperOpen(true)
                }
              }}
            >
              <Icon name="chevron-down" />
            </button>
          </div>
        )}

        {showEffortPill && (
          <button
            type="button"
            className={`chats-effort-pill${effortMenuOpen ? ' is-open' : ''}${currentEffortDisplay ? ' has-level' : ''}${switchingEffort ? ' is-pending' : ''}`}
            data-chats-effort-trigger="true"
            ref={effortTrigger}
            aria-label={isZh ? '调整思考程度' : 'Adjust thinking effort'}
            title={
              !canConnect
                ? isZh ? '请先连接 Chrome 扩展' : 'Connect Chrome first'
                : isChallengeRequired
                  ? isZh ? `请先完成 ${providerShortLabel} 应用内安全验证` : `Complete ${providerShortLabel} verification first`
                  : requiresSignIn
                    ? isZh ? `请先登录 ${providerShortLabel}` : `Sign in to ${providerShortLabel} first`
                    : isZh ? '调整模型思考程度 (/effort)' : 'Adjust thinking effort (/effort)'
            }
            disabled={busy || switchingEffort}
            aria-busy={switchingEffort}
            aria-expanded={effortMenuOpen}
            aria-controls={effortMenuOpen ? 'chats-effort-options' : undefined}
            onClick={() => {
              const next = !effortMenuOpen
              onToggleOptions(false)
              closeDockSubmenus()
              if (next) {
                setEffortPopoverLeft(calcPopoverLeft(effortTrigger.current, 300))
                if (!effectiveOptions?.efforts?.length && !optionsLoading && canConnect && !requiresSignIn) {
                  onRefreshOptions(false)
                }
                setEffortMenuOpen(true)
              }
            }}
          >
            <Icon name="sliders" />
            <span>
              {isZh
                ? currentEffortDisplay ? `思考: ${currentEffortDisplay}` : '思考程度'
                : currentEffortDisplay ? `Effort: ${currentEffortDisplay}` : 'Effort'}
            </span>
            <Icon name="chevron-down" />
          </button>
        )}

        {deepResearchCap && (
          <button
            type="button"
            data-tool-id="deep_research"
            data-chats-tool="deep_research"
            data-chats-deep-research="true"
            aria-pressed={deepResearchCap.active}
            aria-busy={pendingToolId === 'deep_research'}
            disabled={busy || Boolean(pendingToolId) || switchingModel || switchingEffort || !canConnect || controlsRequireAuth}
            title={
              !canConnect
                ? isZh ? '请先连接服务' : 'Connect first'
                : controlsRequireAuth
                  ? isZh ? `请先登录 ${providerShortLabel}` : `Sign in to ${providerShortLabel} first`
                  : `${deepResearchCap.label} (/research) — ${deepResearchCap.description}`
            }
            className={`chats-cap-pill chats-deep-research-pill${deepResearchCap.active ? ' is-active' : ''}${pendingToolId === 'deep_research' ? ' is-pending' : ''}`}
            onClick={() => onToggleTool('deep_research')}
          >
            <Icon name="search-fuzzy" />
            <span>{deepResearchCap.shortLabel}</span>
            {deepResearchCap.active && <i className="chats-deep-research-glow-dot" aria-hidden="true" />}
          </button>
        )}

        {quickConnectors.length > 0 && onToggleConnector && (
          <button
            ref={connectorsTrigger}
            type="button"
            data-chats-connectors-trigger="true"
            aria-expanded={connectorsMenuOpen}
            aria-controls={connectorsMenuOpen ? 'chats-connectors-options' : undefined}
            disabled={busy || !canConnect || controlsRequireAuth}
            title={isZh ? '管理 MCP 连接器与插件 (/connectors)' : 'Manage MCP connectors & plugins (/connectors)'}
            className={`chats-cap-pill chats-connectors-trigger${activeConnectors.length > 0 ? ' is-active' : ''}${connectorsMenuOpen ? ' is-open' : ''}${pendingConnectorId ? ' is-pending' : ''}`}
            onClick={() => {
              const next = !connectorsMenuOpen
              onToggleOptions(false)
              closeDockSubmenus()
              if (next) {
                setConnectorsPopoverLeft(calcPopoverLeft(connectorsTrigger.current, 356))
                setConnectorsMenuOpen(true)
              }
            }}
          >
            <Icon name="plug" />
            <span>{connectorsPillLabel}</span>
            <Icon name="chevron-down" />
          </button>
        )}

        {(profile.supportsModelSwitch ||
          (character.providerId === 'gemini' && Boolean(onSelectMode)) ||
          (isGrok && Boolean(onSelectEffort)) ||
          showEffortPill ||
          Boolean(deepResearchCap) ||
          (quickConnectors.length > 0 && Boolean(onToggleConnector))) &&
          (inlineTools.length > 0 || overflowTools.length > 0 || (!hasVerifiedScan && canConnect && !requiresSignIn)) && (
            <span className="chats-cap-divider" aria-hidden="true" />
          )}

        <div className="chats-cap-pills-scroll" role="group" aria-label={isZh ? '网页端能力开关' : 'Page capabilities'}>
          {inlineTools.map(renderToolPill)}
          {overflowTools.length > 0 && (
            <button
              ref={toolsTrigger}
              type="button"
              data-chats-tools-trigger="true"
              className={`chats-cap-pill chats-cap-more-pill${activeOverflowCount > 0 ? ' is-active' : ''}${toolsMenuOpen ? ' is-open' : ''}`}
              aria-expanded={toolsMenuOpen}
              aria-controls={toolsMenuOpen ? 'chats-tools-options' : undefined}
              title={isZh ? '更多可用工具' : 'More available tools'}
              onClick={() => {
                const next = !toolsMenuOpen
                onToggleOptions(false)
                closeDockSubmenus()
                if (next) {
                  setToolsPopoverLeft(calcPopoverLeft(toolsTrigger.current, 380))
                  setToolsMenuOpen(true)
                }
              }}
            >
              <span>+{overflowTools.length}</span>
              {activeOverflowCount > 0 && <i className="chats-cap-more-dot" aria-hidden="true" />}
            </button>
          )}
          {inlineTools.length === 0 && overflowTools.length === 0 && !hasVerifiedScan && canConnect && !requiresSignIn && (
            <button
              ref={toolsTrigger}
              type="button"
              data-chats-tools-trigger="true"
              className={`chats-cap-pill chats-cap-detect-pill${toolsMenuOpen ? ' is-open' : ''}`}
              disabled={busy}
              aria-expanded={toolsMenuOpen}
              aria-controls={toolsMenuOpen ? 'chats-tools-options' : undefined}
              title={isZh ? '查看本会话的工具' : 'Tools for this conversation'}
              onClick={() => {
                const next = !toolsMenuOpen
                onToggleOptions(false)
                closeDockSubmenus()
                if (next) {
                  setToolsPopoverLeft(calcPopoverLeft(toolsTrigger.current, 380))
                  if (!optionsLoading) onRefreshOptions(false)
                  setToolsMenuOpen(true)
                }
              }}
            >
              <Icon name="refresh" />
              <span>{isZh ? '工具' : 'Tools'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
})

export const WebAiProviderStatusPopover = memo(function WebAiProviderStatusPopover({
  providers,
  activeProviderIds,
  nativeAuth,
  connected,
  nativeEngine = false,
  syncing,
  syncingChromeAuthFor = null,
  chromeAuthFeedback = null,
  isZh,
  onSync,
  onSyncChromeAuth,
  onOpenSetup,
  onOpenAuth,
  onClose,
}: {
  providers: ChatProviderView[]
  activeProviderIds: ChatProviderId[]
  nativeAuth?: ChatStatusSnapshot['nativeAuth']
  connected: boolean
  nativeEngine?: boolean
  syncing: boolean
  syncingChromeAuthFor?: ChatProviderId | 'all' | null
  chromeAuthFeedback?: { tone: 'success' | 'warn'; text: string } | null
  isZh: boolean
  onSync: () => void
  onSyncChromeAuth?: (providerId?: ChatProviderId) => void
  onOpenSetup: () => void
  onOpenAuth?: (providerId: ChatProviderId, url?: string) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.chats-relay-indicator')) return
      if (ref.current && !ref.current.contains(target)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  const usedSet = new Set(activeProviderIds)
  const seenIds = new Set<string>()
  const list = providers
    .filter((p) => {
      if (!p?.id || seenIds.has(p.id)) return false
      if (p.id === 'fixture' || isRetiredChatProvider(p.id)) return false
      if (p.id === 'claude_code' && !usedSet.has('claude_code')) return false
      seenIds.add(p.id)
      return true
    })
    .sort((a, b) => Number(usedSet.has(b.id)) - Number(usedSet.has(a.id)) || Number(b.authenticated) - Number(a.authenticated))

  const hasWebClaude = list.some((p) => p.id === 'claude')
  const rows = list.map((provider) => {
    const profile = getProviderProfile(provider.id)
    const rowShortLabel =
      provider.id === 'claude_code' && hasWebClaude
        ? isZh ? 'Claude 工作台' : 'Claude Portal'
        : getProviderShortLabel(profile, isZh)
    const providerNative = nativeEngine && isNativeWebAiProvider(provider.id)
    const nativeEntry = providerNative ? nativeAuth?.[provider.id] : undefined
    const isChallenge = Boolean(
      (nativeEntry && (nativeEntry.state === 'challenge_required' || nativeEntry.state === 'challenge_blocked')) ||
        provider.status === 'challenge_blocked',
    )
    const nativeUnauth = Boolean(
      providerNative &&
        (nativeEntry
          ? nativeEntry.authenticated === false ||
            nativeEntry.state === 'login_required' ||
            nativeEntry.state === 'unauthenticated' ||
            nativeEntry.state === 'challenge_required' ||
            nativeEntry.state === 'challenge_blocked'
          : !provider.authenticated && provider.status !== 'checking' && provider.status !== 'error'),
    )
    const providerLinked = connected || providerNative
    const needLogin = nativeUnauth || provider.status === 'unauthenticated' || provider.status === 'challenge_blocked'
    const ready =
      !needLogin &&
      providerLinked &&
      (providerNative && nativeEntry
        ? nativeEntry.authenticated === true
        : provider.status === 'ready' && provider.authenticated !== false)
    const idleUnchecked = !needLogin && !ready && providerLinked && provider.status === 'unchecked'
    return {
      provider,
      profile,
      rowShortLabel,
      providerNative,
      isChallenge,
      providerLinked,
      needLogin,
      ready,
      idleUnchecked,
    }
  })

  const signedInCount = rows.filter((r) => r.ready).length

  return (
    <div ref={ref} className="chats-provider-status-popover" role="dialog" aria-label={isZh ? '平台连接与登录状态' : 'Provider connection & sign-in status'}>
      <header className="chats-provider-status-head">
        <div className="chats-provider-status-title">
          <strong>{nativeEngine ? (isZh ? '账号状态' : 'Account Status') : (isZh ? 'Chrome 网页端连接状态' : 'Chrome Provider Status')}</strong>
          {rows.length > 0 && (
            signedInCount === 0 ? (
              <span className="chats-cap-status-chip is-warn" data-chats-accounts-summary="none">
                {isZh ? '未登录账号' : 'No accounts linked'}
              </span>
            ) : (
              <span className="chats-cap-status-chip is-ready" data-chats-accounts-summary="linked">
                {isZh ? `${signedInCount} 项已就绪` : `${signedInCount} connected`}
              </span>
            )
          )}
        </div>
        <button type="button" className="chats-cap-refresh-btn" disabled={syncing || (!connected && !nativeEngine)} onClick={onSync}>
          <Icon name="refresh" />
          <span>{syncing ? (isZh ? '同步中…' : 'Syncing…') : (isZh ? '检测全部' : 'Check all')}</span>
        </button>
      </header>
      {chromeAuthFeedback && (
        <div
          className={`chats-cap-notice${chromeAuthFeedback.tone === 'warn' ? ' is-warn' : ''}`}
          role="status"
          style={{ padding: '6px 8px', fontSize: 11.5 }}
        >
          <span>{chromeAuthFeedback.text}</span>
        </div>
      )}
      <div className="chats-provider-status-list">
        {rows.map(({ provider, profile, rowShortLabel, providerNative, isChallenge, providerLinked, needLogin, ready, idleUnchecked }) => {
          const syncingThis = syncingChromeAuthFor === provider.id || syncingChromeAuthFor === 'all'
          const triggerAuth = () => {
            if (providerNative && onOpenAuth) {
              onClose()
              onOpenAuth(provider.id, provider.url || profile.url)
            } else {
              void api.openExternal(provider.url || profile.url)
            }
          }
          return (
            <div key={provider.id} className="chats-provider-status-row">
              <span
                className={`chats-cap-provider-dot${needLogin ? ' is-warn' : ''}`}
                data-provider-id={provider.id}
                style={{ background: needLogin ? '#f59e0b' : idleUnchecked ? '#94a3b8' : profile.color }}
              />
              <span className="chats-provider-status-name">
                <strong>{rowShortLabel}</strong>
                <small>
                  {!providerLinked
                    ? isZh
                      ? 'Chrome 扩展未连接'
                      : 'Extension offline'
                    : isChallenge
                      ? isZh
                        ? '需完成安全验证'
                        : 'Security verification required'
                      : needLogin
                        ? isZh
                          ? '待登录'
                          : 'Sign in required'
                      : ready
                        ? provider.currentModel || (isZh ? '已就绪' : 'Connected')
                        : provider.status === 'error' ? provider.statusDetail || (isZh ? '服务未就绪' : 'Unavailable')
                        : idleUnchecked
                          ? isZh
                            ? '待检测'
                            : 'Not checked'
                          : isZh
                            ? '检测中…'
                            : 'Checking…'}
                </small>
              </span>
              {needLogin ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                  {providerNative && connected && !isChallenge && onSyncChromeAuth && (
                    <button
                      type="button"
                      className="chats-cap-inline-link"
                      data-chats-sync-chrome-auth={provider.id}
                      disabled={Boolean(syncingChromeAuthFor)}
                      title={isZh ? `从 Chrome 导入 ${rowShortLabel} 凭据` : `Import ${rowShortLabel} credentials from Chrome`}
                      onClick={() => onSyncChromeAuth(provider.id)}
                    >
                      <Icon name={syncingThis ? 'loading' : 'cloud-download'} />
                      {syncingThis ? (isZh ? '导入中' : 'Syncing') : (isZh ? '导入凭据' : 'Sync')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="chats-cap-inline-link"
                    onClick={triggerAuth}
                  >
                    {isChallenge ? (isZh ? '去验证' : 'Verify') : (isZh ? '去登录' : 'Sign in')}
                    <Icon name={providerNative ? (isChallenge ? 'shield' : 'globe') : 'link-external'} />
                  </button>
                </div>
              ) : ready ? (
                <span className="chats-cap-status-chip is-ready">{isZh ? '已就绪' : 'Connected'}</span>
              ) : idleUnchecked ? (
                <span className="chats-cap-status-chip is-offline">{isZh ? '待检测' : 'Not checked'}</span>
              ) : (
                <button
                  type="button"
                  className="chats-cap-inline-link"
                  onClick={triggerAuth}
                >
                  {isZh ? '打开' : 'Open'}
                  <Icon name={providerNative ? 'globe' : 'link-external'} />
                </button>
              )}
            </div>
          )
        })}
      </div>
      {nativeEngine && connected && onSyncChromeAuth && (
        <footer className="chats-provider-status-foot">
          <button
            type="button"
            className="chats-toolbar-btn"
            data-chats-sync-chrome-auth="all"
            disabled={Boolean(syncingChromeAuthFor)}
            onClick={() => onSyncChromeAuth()}
          >
            <Icon name={syncingChromeAuthFor === 'all' ? 'loading' : 'cloud-download'} />
            {syncingChromeAuthFor === 'all'
              ? isZh ? '正在从 Chrome 导入凭据…' : 'Importing from Chrome…'
              : isZh ? '从 Chrome 导入凭据' : 'Import credentials from Chrome'}
          </button>
        </footer>
      )}
      {!connected && !nativeEngine && (
        <footer className="chats-provider-status-foot">
          <button type="button" className="chats-toolbar-btn" onClick={() => { onClose(); onOpenSetup() }}>
            <Icon name="plug" />
            {isZh ? '查看 Chrome 扩展连接指南' : 'Set up Chrome relay'}
          </button>
        </footer>
      )}
    </div>
  )
})
