import fs from 'node:fs/promises'
import type {
  ChatChromeConversation,
  ChatCitation,
  ChatComposerChoice,
  ChatComposerTrigger,
  ChatConnectorItem,
  ChatImageGenState,
  ChatInteractiveAction,
  ChatProtocolMetrics,
  ChatProviderModelOption,
  ChatsResearchState,
  ChatToolCall,
  ChatToolState,
} from '../../../shared/chats'
import { normalizeConnectorKey } from '../../../shared/chats-capabilities'
import { computeDelta } from '../adapters/base'
import type { NativeAuthStatus, NativeWebHost } from '../native-host'
import {
  createMetricsTracker,
  extractDomain,
  resolveRequestedConnectors,
  stripRequestedConnectorMentions,
  stageNativeGeneratedImage,
  stageNativeGeneratedImageData,
  type NativeConversationHistory,
  type NativeConversationMessage,
  type NativeMetaAndModels,
  type NativeProtocolDiagnostics,
  type NativeProviderDriver,
  type NativeSendCallbacks,
  type NativeSendRequest,
  type NativeSendResult,
} from './types'
import {
  applySlashSelectionsToTools,
  clickInteractiveButtonInNativeView,
  createWakeSignal,
  detectInteractiveButtonsInNativeView,
  discoverComposerOptionsInNativeView,
} from './webview-helper'
import { acquireVendorSendSlot, beginVendorSendSlot } from '../provider-send'

const GEMINI_ORIGIN = 'https://gemini.google.com'
const GEMINI_APP_URL = `${GEMINI_ORIGIN}/app`
const GEMINI_STREAM_ENDPOINT = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate'
const GEMINI_INPUT_SELECTORS = [
  'div.ql-editor[role="textbox"][contenteditable="true"]',
  'rich-textarea .ql-editor[contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]',
] as const
const GEMINI_TURN_SELECTORS = ['model-response'] as const

const GEMINI_AUTH_REQUIRED_MSG = 'Gemini sign-in required. Sign in inside the app first.'

const DEFAULT_GEMINI_MODELS: ChatProviderModelOption[] = [
  { id: 'fast', name: 'Fast', description: 'Answers quickly', selected: true },
  { id: 'thinking', name: 'Thinking', description: 'Solves complex problems', selected: false },
  { id: 'pro', name: 'Pro', description: 'Advanced math and code', selected: false },
]

const DEFAULT_GEMINI_TOOLS: ChatToolState[] = [
  { id: 'task', name: 'Task Mode', icon: 'checklist', active: false, inMenu: true },
  { id: 'deep_research', name: 'Deep Research', icon: 'doc.text.magnifyingglass', active: false, inMenu: true },
  { id: 'canvas', name: 'Canvas', icon: 'rectangle.and.pencil.and.ellipsis', active: false, inMenu: true },
  { id: 'image', name: 'Create Image', icon: 'photo', active: false, inMenu: true },
  { id: 'temp_chat', name: 'Temporary Chat', icon: 'eye.slash', active: false },
]

function extractGeminiConversationId(url?: string | null): string | undefined {
  if (!url) return undefined
  const match = /\/app\/([a-zA-Z0-9_-]{8,})/.exec(url)
  return match?.[1]
}

function buildGeminiUrl(conversationId?: string): string {
  return conversationId ? `${GEMINI_APP_URL}/${conversationId}` : GEMINI_APP_URL
}

const GEMINI_RPC_IMAGE_URL_RE =
  /^https:\/\/(?:lh\d*\.googleusercontent\.com\/(?:gg|rd-gg|gg-dl|rd-gg-dl|proxy|image|fife)|generativelanguage\.googleapis\.com\/)/i

function isGeminiGeneratedImageUrl(url: string): boolean {
  if (!GEMINI_RPC_IMAGE_URL_RE.test(url)) return false
  if (/googleusercontent\.com\/a[-/]/i.test(url)) return false
  if (/[=?&]s(?:16|24|32|48|64)(?:[&=-]|$)/i.test(url)) return false
  return true
}

function extractGeminiCandidateImageUrls(candidate: unknown[]): string[] {
  const urls: string[] = []
  const seen = new Set<string>()
  let visited = 0
  const walk = (node: unknown, depth: number) => {
    if (depth > 8 || visited > 450 || node == null) return
    visited += 1
    if (typeof node === 'string') {
      const trimmed = node.trim()
      if (trimmed.length >= 24 && trimmed.length <= 2048 && isGeminiGeneratedImageUrl(trimmed) && !seen.has(trimmed)) {
        seen.add(trimmed)
        urls.push(trimmed)
      }
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        if (visited > 450) break
        walk(item, depth + 1)
      }
    }
  }
  for (let i = 0; i < candidate.length; i++) {
    // Skip plain text parts [1] and thinking trace [37]; scan media/attachment slots (e.g. [12])
    if (i === 1 || i === 37) continue
    walk(candidate[i], 0)
  }
  return urls
}

/**
 * Incremental parser for Google Gemini `StreamGenerate` `)]}'` length-prefixed framing.
 * Extracts candidate Markdown text, thinking traces, and generated image URLs directly from raw RPC chunks.
 */
export function createGeminiStreamGenerateParser(
  onUpdate: (update: { text?: string; thinking?: string; imageUrls?: string[] }) => void,
) {
  let buffer = ''
  let strippedPrefix = false

  const extractFromWrbFrame = (frame: unknown) => {
    if (!Array.isArray(frame)) return
    for (const entry of frame) {
      if (!Array.isArray(entry) || entry[0] !== 'wrb.fr' || typeof entry[2] !== 'string') continue
      let inner: any
      try {
        inner = JSON.parse(entry[2])
      } catch {
        continue
      }
      if (!Array.isArray(inner)) continue
      const candidates = inner[4]
      if (!Array.isArray(candidates) || !Array.isArray(candidates[0])) continue
      const firstCandidate = candidates[0]
      const textParts = Array.isArray(firstCandidate[1]) ? firstCandidate[1] : []
      const text = textParts.filter((p: unknown) => typeof p === 'string').join('\n').trim()
      // Thinking trace typically resides in candidate[37]?.[0]?.[0]
      const thinking =
        typeof firstCandidate?.[37]?.[0]?.[0] === 'string' ? firstCandidate[37][0][0].trim() : undefined
      const imageUrls = extractGeminiCandidateImageUrls(firstCandidate)
      if (text || thinking || imageUrls.length > 0) {
        onUpdate({
          ...(text ? { text } : {}),
          ...(thinking ? { thinking } : {}),
          ...(imageUrls.length > 0 ? { imageUrls } : {}),
        })
      }
    }
  }

  const drain = () => {
    if (!strippedPrefix) {
      if (buffer.startsWith(")]}'\n")) {
        buffer = buffer.slice(5)
        strippedPrefix = true
      } else if (buffer.startsWith(")]}'\r\n")) {
        buffer = buffer.slice(6)
        strippedPrefix = true
      }
    }
    for (;;) {
      buffer = buffer.replace(/^\s+/, '')
      if (!buffer) break
      const nl = buffer.indexOf('\n')
      if (nl === -1) break
      const firstLine = buffer.slice(0, nl).trim()
      if (/^\d+$/.test(firstLine)) {
        const expectedLen = Number(firstLine)
        const rest = buffer.slice(nl + 1)
        const restBytes = Buffer.from(rest, 'utf8')
        // Prefer exact UTF-8 byte length (Google StreamGenerate framing); also accept UTF-16 length or newline-terminated JSON line.
        let consumed = false
        if (restBytes.byteLength >= expectedLen) {
          const byBytes = restBytes.subarray(0, expectedLen).toString('utf8')
          try {
            extractFromWrbFrame(JSON.parse(byBytes))
            buffer = restBytes.subarray(expectedLen).toString('utf8')
            consumed = true
          } catch {
            // Try UTF-16 character length next.
          }
        }
        if (!consumed && rest.length >= expectedLen) {
          const byChars = rest.slice(0, expectedLen)
          try {
            extractFromWrbFrame(JSON.parse(byChars))
            buffer = rest.slice(expectedLen)
            consumed = true
          } catch {
            // Try newline-terminated JSON array line next.
          }
        }
        if (!consumed) {
          const nextNl = rest.indexOf('\n')
          if (nextNl !== -1) {
            const candidateLine = rest.slice(0, nextNl).trim()
            if (candidateLine.startsWith('[')) {
              try {
                extractFromWrbFrame(JSON.parse(candidateLine))
                buffer = rest.slice(nextNl + 1)
                consumed = true
              } catch {
                // Incomplete JSON line — wait for more chunks.
              }
            }
          }
        }
        if (!consumed) break
        continue
      }
      // Fallback: newline-delimited JSON array without length prefix
      if (firstLine.startsWith('[')) {
        buffer = buffer.slice(nl + 1)
        try {
          extractFromWrbFrame(JSON.parse(firstLine))
        } catch {
          // Ignore partial line.
        }
        continue
      }
      buffer = buffer.slice(nl + 1)
    }
  }

  return {
    push(chunk: string): void {
      buffer += chunk
      drain()
    },
    end(): void {
      drain()
    },
  }
}

/**
 * Gemini Native Driver (`gemini.google.com`, `persist:chats-gemini`).
 * Supports Chat, Task Mode (`任务模式`), Deep Research, Canvas, Gems, Temp Chat,
 * and `@djf_mac` / `@djf_gpu` Connectors. Honors macOS system proxy via `ElectronNativeWebHost`.
 */
const GEMINI_SIGNED_OUT_JS = `(() => {
  if (document.querySelector('[data-test-id="sign-out-banner"], [data-test-id="mode-picker-sign-in-button"]')) return true;
  const hasGoogleAccount = Boolean(document.querySelector('a[aria-label*="Google Account"], a[aria-label*="Google 账号"], a[aria-label*="Google 账户"], img[alt*="Google Account"], a[href*="SignOutOptions"]'));
  if (hasGoogleAccount) return false;
  const isVis = (el) => {
    if (!el || !(el instanceof HTMLElement)) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };
  if ([...document.querySelectorAll('a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/v3/signin"], a[href*="accounts.google.com/signin"], a[href*="accounts.google.com/InteractiveLogin"]')].some(isVis)) return true;
  if ([...document.querySelectorAll('header a, header button, nav a, nav button, [role="navigation"] a, [role="navigation"] button, side-navigation-v2 a, side-navigation-v2 button')].some((el) => isVis(el) && /^(?:sign\\s*in|log\\s*in|登录|登入)$/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()))) return true;
  return /Sign in to save activity|登录即可保存活动记录/i.test((document.body?.innerText || '').slice(0, 1200));
})()`

export class GeminiNativeDriver implements NativeProviderDriver {
  readonly providerId = 'gemini' as const
  private lastMetrics: ChatProtocolMetrics | undefined
  private lastUpdatedAt: string | undefined
  private cachedModels: { at: number; models: ChatProviderModelOption[]; currentModel: string } | null = null
  private cachedAtChoices: { at: number; items: ChatComposerChoice[] } | null = null
  private activeStreams = 0
  private readonly activeStops = new Map<string, () => Promise<void>>()

  private viewKey(characterId?: string): string {
    return characterId ? `gemini:${characterId}` : 'gemini:pool'
  }

  clearAuthCache(): void {
    this.cachedModels = null
    this.cachedAtChoices = null
  }

  async checkAuth(host: NativeWebHost): Promise<NativeAuthStatus> {
    const base = await host.getAuthStatus('gemini')
    if (!base.authenticated) return base
    try {
      const probe = await host.executeInView<{ signedOut?: boolean; url?: string }>(
        this.viewKey(),
        `(() => ({ signedOut: Boolean(${GEMINI_SIGNED_OUT_JS}), url: location.href }))()`,
      )
      if (probe?.signedOut) {
        return {
          providerId: 'gemini',
          authenticated: false,
          state: 'login_required',
          url: probe.url || GEMINI_APP_URL,
          checkedAt: new Date().toISOString(),
          detail: GEMINI_AUTH_REQUIRED_MSG,
        }
      }
    } catch {
      // View not yet loaded; preserve cookie-level host auth status.
    }
    return base
  }

  async getMetaAndModels(
    host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; fresh?: boolean },
  ): Promise<NativeMetaAndModels> {
    const auth = await host.getAuthStatus('gemini')
    if (!auth.authenticated) {
      throw Object.assign(new Error(GEMINI_AUTH_REQUIRED_MSG), {
        code: 'NATIVE_AUTH_REQUIRED',
        status: 401,
      })
    }

    const viewKey = this.viewKey(opts?.characterId)
    const cacheValid = !opts?.fresh && this.cachedModels && Date.now() - this.cachedModels.at < 60_000
    let models = cacheValid
      ? this.cachedModels!.models.map((m) => ({ ...m }))
      : DEFAULT_GEMINI_MODELS.map((m) => ({ ...m }))
    let currentModel = cacheValid ? this.cachedModels!.currentModel : (models[0]?.name || 'Fast')
    let currentUrl = opts?.sessionUrl || GEMINI_APP_URL

    if (opts?.fresh || (!cacheValid && host.isAvailable())) {
      try {
        await host.ensureView(viewKey, 'gemini', currentUrl)
        const probed = await host.executeInView<{
          currentModel?: string
          models?: Array<{ id: string; name: string; description?: string; selected?: boolean }>
          url?: string
          signedOut?: boolean
        }>(
          viewKey,
          `(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const isVis = (el) => {
              if (!el || !(el instanceof HTMLElement)) return false;
              const r = el.getBoundingClientRect();
              const st = getComputedStyle(el);
              return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
            };
            const signedOut = Boolean(${GEMINI_SIGNED_OUT_JS});
            if (signedOut) return { signedOut: true, url: location.href };
            const btn = document.querySelector('button[data-test-id="bard-mode-menu-button"], bard-mode-switcher button, button.input-area-switch');
            const label = (btn?.innerText || btn?.getAttribute('aria-label') || '').trim().split('\\n')[0]?.trim() || '';
            const scraped = [];
            if (btn && isVis(btn)) {
              const beforeExpanded = btn.getAttribute('aria-expanded') === 'true';
              if (!beforeExpanded) {
                btn.click();
                await sleep(240);
              }
              const opts = Array.from(document.querySelectorAll(
                'gem-menu-item[role="menuitemradio"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container .bard-mode-list-button, .cdk-overlay-container button.mat-mdc-menu-item'
              )).filter(isVis);
              const seen = new Set();
              for (const node of opts) {
                const lines = (node.innerText || node.getAttribute('aria-label') || '')
                  .split('\\n')
                  .map((s) => s.trim())
                  .filter(Boolean);
                const name = lines[0] || '';
                if (!name || name.length > 60 || /^(?:upgrade|sign\\s*in|get\\s+google|升级|登录)/i.test(name)) continue;
                const key = name.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                const desc = lines.slice(1).join(' · ').slice(0, 120);
                const rawTestId = (node.getAttribute('data-test-id') || '').trim();
                const slug = key.replace(/[^a-z0-9\\u4e00-\\u9fa5]+/g, '-').replace(/^-+|-+$/g, '') || rawTestId || key;
                const selected =
                  node.getAttribute('aria-checked') === 'true' ||
                  node.getAttribute('aria-selected') === 'true' ||
                  (Boolean(label) && key === label.toLowerCase());
                scraped.push({ id: slug, name, ...(desc ? { description: desc } : {}), selected });
              }
              if (!beforeExpanded) {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                const backdrop = document.querySelector('.cdk-overlay-backdrop.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop');
                if (backdrop && isVis(backdrop)) {
                  try { backdrop.click(); } catch {}
                }
                await sleep(80);
              }
            }
            return { currentModel: label, models: scraped, url: location.href, signedOut: false };
          })()`,
        )
        if (probed?.signedOut) {
          throw Object.assign(new Error(GEMINI_AUTH_REQUIRED_MSG), {
            code: 'NATIVE_AUTH_REQUIRED',
            status: 401,
          })
        }
        if (probed?.models && probed.models.length > 0) {
          models = probed.models.map((m, idx) => ({
            id: m.id,
            name: m.name,
            description: m.description || '',
            selected: probed.models!.some((x) => x.selected) ? Boolean(m.selected) : idx === 0,
          }))
          currentModel = probed.currentModel || models.find((m) => m.selected)?.name || models[0].name
          this.cachedModels = { at: Date.now(), models: models.map((m) => ({ ...m })), currentModel }
        } else if (probed?.currentModel) {
          currentModel = probed.currentModel
          const matched = models.find((m) => m.name.toLowerCase() === currentModel.toLowerCase() || m.id.toLowerCase() === currentModel.toLowerCase())
          if (matched) {
            models = models.map((m) => ({ ...m, selected: m.id === matched.id }))
          }
        }
        if (probed?.url) currentUrl = probed.url
      } catch (err) {
        if ((err as any)?.code === 'NATIVE_AUTH_REQUIRED') throw err
        // Keep graceful defaults if view is not yet hydrated.
      }
    }

    const connectors = await this.getConnectors(host, {
      characterId: opts?.characterId,
      sessionUrl: currentUrl,
      fresh: opts?.fresh,
    }).catch(() => [])

    return {
      providerId: 'gemini',
      currentModel,
      models,
      tools: DEFAULT_GEMINI_TOOLS.map((t) => ({ ...t })),
      toolsVerified: true,
      connectors,
      supportsUpload: true,
      supportsTempChat: true,
      currentUrl,
    }
  }

  async getConnectors(
    host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; activeIds?: readonly string[]; fresh?: boolean },
  ): Promise<ChatConnectorItem[]> {
    const activeSet = new Set((opts?.activeIds ?? []).map((id) => normalizeConnectorKey(id).toLowerCase()))
    const discovered = new Map<string, ChatConnectorItem>()

    if (this.cachedAtChoices && Date.now() - this.cachedAtChoices.at < 5 * 60_000) {
      for (const choice of this.cachedAtChoices.items) {
        if (choice.kind !== 'app') continue
        const normId = normalizeConnectorKey(choice.label)
        const key = normId.toLowerCase()
        if (!key) continue
        discovered.set(key, {
          id: normId,
          name: choice.label,
          label: normId,
          description: choice.description,
          providerId: 'gemini',
          kind: 'mcp',
          enabled: activeSet.has(key),
          available: true,
          aliases: [choice.label, normId],
          trigger: '@',
        })
      }
    }

    if ((opts?.fresh || discovered.size === 0) && host.isAvailable()) {
      try {
        const viewKey = this.viewKey(opts?.characterId)
        await host.ensureView(viewKey, 'gemini', opts?.sessionUrl || GEMINI_APP_URL)
        const liveChoices = await discoverComposerOptionsInNativeView(host, viewKey, {
          providerId: 'gemini',
          inputSelectors: [
            'rich-textarea .ql-editor[contenteditable="true"]',
            '.ql-editor[contenteditable="true"]',
            '[role="textbox"][contenteditable="true"]',
          ],
          trigger: '@',
          query: '',
        })
        if (liveChoices.length > 0) {
          this.cachedAtChoices = { at: Date.now(), items: liveChoices }
        }
        for (const choice of liveChoices) {
          if (choice.kind !== 'app') continue
          const normId = normalizeConnectorKey(choice.label)
          const key = normId.toLowerCase()
          if (!key) continue
          discovered.set(key, {
            id: normId,
            name: choice.label,
            label: choice.label,
            description: choice.description,
            providerId: 'gemini',
            kind: 'mcp',
            enabled: activeSet.has(key),
            available: true,
            aliases: [choice.label, normId],
            trigger: '@',
          })
        }
        const liveItems = await host.executeInView<Array<{ name: string; description?: string }>>(
          viewKey,
          `(() => {
            const items = [];
            for (const el of document.querySelectorAll('[data-extension-name], [data-app-name]')) {
              const name = (el.getAttribute('data-extension-name') || el.getAttribute('data-app-name') || el.textContent || '').trim();
              if (name) items.push({ name });
            }
            return items.slice(0, 40);
          })()`,
        )
        for (const item of liveItems ?? []) {
          const normId = normalizeConnectorKey(item.name)
          const key = normId.toLowerCase()
          if (discovered.has(key)) continue
          discovered.set(key, {
            id: normId,
            name: item.name,
            label: normId,
            description: item.description,
            providerId: 'gemini',
            kind: 'extension',
            enabled: activeSet.has(key),
            available: true,
            aliases: [item.name, normId],
            trigger: '@',
          })
        }
      } catch {
        // Ignore live probe errors when view is not hydrated.
      }
    }

    return [...discovered.values()]
  }

  async getComposerOptions(
    host: NativeWebHost,
    opts: {
      characterId: string
      sessionUrl?: string | null
      trigger: ChatComposerTrigger
      query: string
      refresh?: boolean
    },
  ): Promise<ChatComposerChoice[]> {
    const term = opts.query.trim().toLowerCase()
    if (opts.trigger === '@') {
      const merged = new Map<string, ChatComposerChoice>()
      const addChoice = (choice: ChatComposerChoice) => {
        const key = `${choice.kind}:${choice.label.toLowerCase()}`
        if (!merged.has(key)) merged.set(key, choice)
      }

      // 1. Live warm-WebView `@` popover discovery (discovers ALL Gemini Skills, Google Workspace apps, djf_mac & djf_gpu!)
      if (!opts.refresh && this.cachedAtChoices && Date.now() - this.cachedAtChoices.at < 60_000) {
        for (const item of this.cachedAtChoices.items) addChoice({ ...item, query: opts.query })
      } else if (host.isAvailable()) {
        try {
          const viewKey = this.viewKey(opts.characterId)
          await host.ensureView(viewKey, 'gemini', opts.sessionUrl || GEMINI_APP_URL)
          const liveChoices = await discoverComposerOptionsInNativeView(host, viewKey, {
            providerId: 'gemini',
            inputSelectors: GEMINI_INPUT_SELECTORS,
            trigger: '@',
            query: '',
          })
          if (liveChoices.length > 0) {
            this.cachedAtChoices = { at: Date.now(), items: liveChoices }
            for (const item of liveChoices) addChoice({ ...item, query: opts.query })
          }
        } catch {
          // Fall back to canonical connectors below.
        }
      }

      // 2. Always ensure canonical djf_mac & djf_gpu and any DOM-discovered connectors are present
      const connectors = await this.getConnectors(host, {
        characterId: opts.characterId,
        sessionUrl: opts.sessionUrl,
        fresh: false,
      })
      for (const item of connectors) {
        const label = item.id === 'djf-mac' ? 'djf_mac' : item.id === 'djf-GPU' ? 'djf_gpu' : item.name
        addChoice({
          trigger: '@' as const,
          query: opts.query,
          label,
          description: item.description,
          kind: 'app' as const,
          origin: 'apps-menu' as const,
        })
      }

      return [...merged.values()].filter(
        (item) =>
          !term ||
          item.label.toLowerCase().includes(term) ||
          (item.description || '').toLowerCase().includes(term) ||
          item.label.toLowerCase().replace(/[-_]/g, '').includes(term.replace(/[-_]/g, '')),
      )
    }
    return DEFAULT_GEMINI_TOOLS.filter((tool) => !term || tool.name.toLowerCase().includes(term) || tool.id.includes(term)).map(
      (tool) => ({
        trigger: '/' as const,
        query: opts.query,
        label: tool.name,
        kind: 'tool' as const,
      }),
    )
  }

  async listConversations(
    host: NativeWebHost,
    opts?: { limit?: number; offset?: number; query?: string },
  ): Promise<ChatChromeConversation[]> {
    const viewKey = this.viewKey()
    await host.ensureView(viewKey, 'gemini', GEMINI_APP_URL)
    const raw = await host.executeInView<Array<{ id: string; title: string; url: string }>>(
      viewKey,
      `(async () => {
        const readLinks = () => {
          const seen = new Set();
          const out = [];
          for (const a of document.querySelectorAll('a[href*="/app/"]')) {
            const href = a.href || '';
            const m = /\\/app\\/([a-zA-Z0-9_-]{8,})/.exec(href);
            if (!m || seen.has(m[1])) continue;
            seen.add(m[1]);
            const title = (a.innerText || a.getAttribute('aria-label') || '').trim().split('\\n')[0] || 'Gemini Chat';
            out.push({ id: m[1], title: title.slice(0, 120), url: href });
          }
          return out;
        };
        let out = readLinks();
        if (!out.length) {
          const navToggle = document.querySelector('button[aria-label*="Main menu"], button[aria-label*="主菜单"], button[data-test-id="side-nav-menu-button"]');
          if (navToggle instanceof HTMLElement) {
            const expanded = navToggle.getAttribute('aria-expanded');
            if (expanded === 'false') navToggle.click();
          }
          for (let i = 0; i < 16; i++) {
            await new Promise((r) => setTimeout(r, 150));
            out = readLinks();
            if (out.length) break;
          }
        }
        return out;
      })()`,
    )
    const term = (opts?.query || '').trim().toLowerCase()
    const filtered = (raw ?? []).filter((item) => !term || item.title.toLowerCase().includes(term))
    const offset = Math.max(0, opts?.offset ?? 0)
    const limit = opts?.limit ?? 40
    return filtered.slice(offset, offset + limit)
  }

  async readConversation(
    host: NativeWebHost,
    opts: { url?: string; remoteConversationId?: string; title?: string },
  ): Promise<NativeConversationHistory> {
    let targetUrl = opts.url || (opts.remoteConversationId ? buildGeminiUrl(opts.remoteConversationId) : undefined)
    if (!targetUrl && opts.title) {
      const list = await this.listConversations(host, { limit: 50, query: opts.title })
      const exact = list.find((c) => c.title.toLowerCase() === opts.title!.trim().toLowerCase()) ?? list[0]
      targetUrl = exact?.url
    }
    if (!targetUrl) {
      throw new Error('Provide a valid Gemini conversation URL or title.')
    }

    const viewKey = this.viewKey()
    await host.ensureView(viewKey, 'gemini', targetUrl)
    const data = await host.executeInView<{ title: string; url: string; messages: Array<NativeConversationMessage & { imageUrls?: string[] }> }>(
      viewKey,
      `(async () => {
        for (let i = 0; i < 30; i++) {
          if (document.querySelector('user-query, model-response')) break;
          await new Promise(r => setTimeout(r, 150));
        }
        const toMarkdown = (root) => {
          if (!root) return '';
          const walk = (node) => {
            if (!node) return '';
            if (node.nodeType === 3) return node.nodeValue || '';
            if (node.nodeType !== 1) return '';
            const tag = node.tagName.toLowerCase();
            if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'button' || tag === 'mat-icon') return '';
            if (tag === 'br') return '\\n';
            if (tag === 'pre') {
              const codeEl = node.querySelector('code');
              const cls = codeEl?.className || '';
              const lang = (cls.match(/language-([a-zA-Z0-9_+-]+)/) || [])[1] || '';
              const code = (codeEl || node).textContent || '';
              return '\\n\`\`\`' + lang + '\\n' + code.replace(/\\n$/, '') + '\\n\`\`\`\\n\\n';
            }
            if (tag === 'code') return node.closest('pre') ? (node.textContent || '') : '\`' + (node.textContent || '') + '\`';
            if (tag === 'img') {
              const src = (node.currentSrc || node.getAttribute('src') || '').trim();
              const nw = node.naturalWidth || 0;
              if (src && /^https?:/i.test(src) && (nw === 0 || nw >= 80)) return '![image](' + src + ')';
              return '';
            }
            let inner = '';
            for (const c of node.childNodes) inner += walk(c);
            if (/^h[1-6]$/.test(tag)) return '\\n' + '#'.repeat(Number(tag[1])) + ' ' + inner.trim() + '\\n\\n';
            if (tag === 'li') return '- ' + inner.trim() + '\\n';
            if (tag === 'ul' || tag === 'ol') return '\\n' + inner + '\\n';
            if (tag === 'p' || tag === 'div' || tag === 'section') return inner.trim() ? inner.trim() + '\\n\\n' : '';
            if (tag === 'strong' || tag === 'b') return inner.trim() ? '**' + inner.trim() + '**' : '';
            if (tag === 'a') {
              const href = node.getAttribute('href') || '';
              return href && /^https?:/i.test(href) && inner.trim() ? '[' + inner.trim() + '](' + href + ')' : inner;
            }
            return inner;
          };
          return walk(root).replace(/\\n{3,}/g, '\\n\\n').trim() || (root.innerText || '').trim();
        };
        const messages = [];
        const thoughtSkipSel = 'model-thoughts, thinking-overlay, .thoughts-content, [data-test-id*="thought"]';
        for (const node of document.querySelectorAll('user-query, model-response')) {
          const isUser = node.tagName.toLowerCase() === 'user-query';
          let text = '';
          const imageUrls = [];
          if (isUser) {
            const qEl = node.querySelector('.query-text') || node;
            text = (qEl?.innerText || '').replace(/^(?:你说|You said)\\s*[\\r\\n]+/i, '').trim();
          } else {
            const candidates = [...node.querySelectorAll('message-content .markdown, message-content.model-response-text .markdown, .model-response-text, message-content')]
              .filter(el => !el.closest(thoughtSkipSel));
            let bestNode = null;
            for (const cand of candidates) {
              const t = (cand.innerText || '').trim();
              if (t.length > text.length) { text = t; bestNode = cand; }
            }
            if (bestNode) text = toMarkdown(bestNode);
            if (!text) {
              const clone = node.cloneNode(true);
              for (const skip of clone.querySelectorAll(thoughtSkipSel + ', button, mat-icon, .response-footer, message-actions, .cdk-visually-hidden')) {
                skip.remove();
              }
              text = (clone.innerText || clone.textContent || '').trim();
            }
            for (const img of node.querySelectorAll('generated-image img, single-image img, message-content img, [class*="generated-image"] img')) {
              const src = (img.currentSrc || img.src || '').trim();
              if (!src) continue;
              if (img.closest('[class*="avatar" i], [class*="favicon" i], [class*="icon" i]')) continue;
              const nw = img.naturalWidth || 0;
              if (nw > 0 && nw <= 48) continue;
              if (src.startsWith('blob:')) {
                try {
                  let dataUrl = '';
                  if (img.complete && img.naturalWidth >= 48) {
                    const c = document.createElement('canvas');
                    c.width = img.naturalWidth;
                    c.height = img.naturalHeight;
                    const ctx = c.getContext('2d');
                    if (ctx) {
                      ctx.drawImage(img, 0, 0);
                      dataUrl = c.toDataURL('image/png');
                    }
                  }
                  if (!dataUrl) {
                    const resp = await fetch(src);
                    if (resp.ok) {
                      const blob = await resp.blob();
                      dataUrl = await new Promise((resolve) => {
                        const fr = new FileReader();
                        fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
                        fr.onerror = () => resolve('');
                        fr.readAsDataURL(blob);
                      });
                    }
                  }
                  if (dataUrl && dataUrl.startsWith('data:image/') && !imageUrls.includes(dataUrl)) {
                    imageUrls.push(dataUrl);
                  }
                } catch {}
              } else if ((/^https?:\\/\\//i.test(src) || src.startsWith('data:image/')) && !imageUrls.includes(src)) {
                imageUrls.push(src);
              }
            }
          }
          if (!text && !imageUrls.length) continue;
          messages.push({ role: isUser ? 'user' : 'assistant', text, ...(imageUrls.length ? { imageUrls } : {}) });
        }
        return {
          title: (document.title || 'Gemini Chat').replace(/\\s*-\\s*Google Gemini$/i, '').trim() || 'Gemini Chat',
          url: location.href,
          messages,
        };
      })()`,
    )

    const stagedMessages: NativeConversationMessage[] = []
    for (const msg of data?.messages ?? []) {
      let text = msg.text
      for (const imgUrl of msg.imageUrls ?? []) {
        const staged = imgUrl.startsWith('data:image/')
          ? stageNativeGeneratedImageData('gemini', imgUrl)
          : await stageNativeGeneratedImage(host, 'gemini', imgUrl, { Referer: `${GEMINI_ORIGIN}/` })
        if (staged) {
          if (text.includes(imgUrl)) text = text.split(imgUrl).join(staged)
          else if (!text.includes(staged)) text = `${text ? `${text}\n\n` : ''}![image](${staged})`
        }
      }
      stagedMessages.push({ role: msg.role, text })
    }

    const convId = extractGeminiConversationId(data?.url || targetUrl)
    return {
      providerId: 'gemini',
      title: data?.title || 'Gemini Chat',
      url: data?.url || targetUrl,
      ...(convId ? { remoteConversationId: convId } : {}),
      messages: stagedMessages,
    }
  }

  async sendPrompt(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
  ): Promise<NativeSendResult> {
    const tracker = createMetricsTracker('gemini-stream-generate', `${GEMINI_ORIGIN}${GEMINI_STREAM_ENDPOINT}`)
    this.activeStreams += 1
    const viewKey = this.viewKey(req.characterId)

    const targetUrl = req.newChat ? GEMINI_APP_URL : req.sessionUrl || buildGeminiUrl(req.remoteConversationId)
    const effectiveTools = applySlashSelectionsToTools(req.tools, req.composerSelections)
    const taskModeRequested =
      req.providerMode === 'task' || req.providerMode === 'work' || effectiveTools.includes('task')
    const deepResearchRequested = effectiveTools.includes('deep_research')
    const canvasRequested = effectiveTools.includes('canvas')
    const imageRequested = effectiveTools.includes('image')
    const tempChatRequested = effectiveTools.includes('temp_chat')
    const requestedConnectors = resolveRequestedConnectors(req.prompt, req.connectors, req.composerSelections)

    let activeUrl = targetUrl
    let fullText = ''
    let thinkingText = ''
    const toolCalls: ChatToolCall[] = []
    const citationMap = new Map<string, ChatCitation>()
    let researchState: ChatsResearchState | undefined = deepResearchRequested ? { stage: 'researching' } : undefined

    this.activeStops.set(req.characterId, async () => {
      await host
        .executeInView(
          viewKey,
          `(() => {
            const btn = document.querySelector('button[aria-label="Stop response" i], button[aria-label="Stop generating" i], button[aria-label="停止生成"], button[aria-label="停止回答"], button[aria-label="停止回复"]');
            btn?.click();
          })()`,
        )
        .catch(() => {})
    })

    let removeTap: (() => void) | undefined
    let focusEmulationActive = false
    const releaseFocusEmulation = async () => {
      if (!focusEmulationActive) return
      focusEmulationActive = false
      await host.setViewFocusEmulation?.(viewKey, false).catch(() => {})
    }
    try {
      const auth = await host.getAuthStatus('gemini')
      if (!auth.authenticated) {
        tracker.setError('NATIVE_AUTH_REQUIRED')
        throw Object.assign(new Error(GEMINI_AUTH_REQUIRED_MSG), {
          code: 'NATIVE_AUTH_REQUIRED',
          status: 401,
        })
      }

      await host.ensureView(viewKey, 'gemini', targetUrl)
      if (typeof host.setViewFocusEmulation === 'function') {
        await host.setViewFocusEmulation(viewKey, true).catch(() => {})
        focusEmulationActive = true
      }

      // Parse real-time StreamGenerate `)]}'` chunks AND only mark stream finished on `ev.kind === 'finished'`!
      let streamCompletedSignal = false
      let receivedRpcText = false
      let lastRpcChunkAt = 0
      const wake = createWakeSignal()
      const generatedImageUrls = new Set<string>()
      const stagedByRawUrl = new Map<string, string>()
      const stagingInFlight = new Map<string, Promise<string | null>>()
      let imageGenActive = false
      let imageGenStartedAt = 0
      let lastEmittedImageGenSig = ''
      const emitGeminiImageGen = (state: ChatImageGenState) => {
        const sig = `${state.status}:${state.progress ?? ''}:${state.previewUrl ?? ''}`
        if (sig === lastEmittedImageGenSig) return
        lastEmittedImageGenSig = sig
        callbacks.onStatus('provider_creating_image', {
          ...(thinkingText ? { thinkingText } : {}),
          ...(researchState ? { researchState } : {}),
          imageGen: state,
        })
      }
      const stageGeminiImgOnce = (imgUrl: string): Promise<string | null> => {
        const existing = stagedByRawUrl.get(imgUrl)
        if (existing) return Promise.resolve(existing)
        const inflight = stagingInFlight.get(imgUrl)
        if (inflight) return inflight
        const task = (
          imgUrl.startsWith('data:image/')
            ? Promise.resolve(stageNativeGeneratedImageData('gemini', imgUrl))
            : stageNativeGeneratedImage(host, 'gemini', imgUrl, { Referer: `${GEMINI_ORIGIN}/` })
        )
          .then((staged) => {
            if (staged) {
              stagedByRawUrl.set(imgUrl, staged)
              emitGeminiImageGen({ status: 'partial', progress: 90, previewUrl: staged })
            }
            return staged
          })
          .catch(() => null)
          .finally(() => {
            stagingInFlight.delete(imgUrl)
          })
        stagingInFlight.set(imgUrl, task)
        return task
      }
      const rpcParser = createGeminiStreamGenerateParser(({ text, thinking, imageUrls }) => {
        if (thinking && thinking !== thinkingText) {
          lastRpcChunkAt = Date.now()
          thinkingText = thinking
          callbacks.onStatus('thinking', { thinkingText, ...(researchState ? { researchState } : {}) })
        }
        if (imageUrls?.length) {
          for (const imgUrl of imageUrls) {
            if (!generatedImageUrls.has(imgUrl)) {
              generatedImageUrls.add(imgUrl)
              imageGenActive = true
              if (!imageGenStartedAt) imageGenStartedAt = Date.now()
              lastRpcChunkAt = Date.now()
              void stageGeminiImgOnce(imgUrl)
            }
          }
        }
        if (text && text !== fullText) {
          receivedRpcText = true
          lastRpcChunkAt = Date.now()
          tracker.markChunk()
          const delta = computeDelta(fullText, text)
          fullText = text
          callbacks.onChunk(delta, fullText, {
            ...(thinkingText ? { thinkingText } : {}),
            ...(researchState ? { researchState } : {}),
            ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
            ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
          })
        }
      })

      let activeRpcReqId: string | undefined
      let rpcRequestSeen = false
      let submitPhaseStarted = false
      let rpcErrorStatus: number | undefined
      const seenRpcMethods: string[] = []
      const recordRpcMethod = (rawUrl?: string) => {
        if (!rawUrl || seenRpcMethods.length >= 16) return
        try {
          const u = new URL(rawUrl)
          const rpcids = u.searchParams.get('rpcids')
          const tail = u.pathname.split('/').pop() || u.pathname
          const tag = rpcids ? `${tail}:${rpcids}` : tail
          if (!seenRpcMethods.includes(tag)) seenRpcMethods.push(tag)
        } catch {}
      }
      removeTap = await host.installNetworkTap(
        viewKey,
        {
          urlPatterns: taskModeRequested ? [GEMINI_STREAM_ENDPOINT, '/_/BardChatUi/data/'] : [GEMINI_STREAM_ENDPOINT],
          methods: ['POST'],
        },
        (ev) => {
          const isStreamGenerate = Boolean(ev.url?.includes('StreamGenerate'))
          if (submitPhaseStarted) recordRpcMethod(ev.url)
          const piece = ev.chunk || ev.bodySnippet
          if (ev.kind === 'request') {
            if (isStreamGenerate) rpcRequestSeen = true
          } else if (ev.kind === 'response' && ev.status) {
            if (isStreamGenerate) {
              rpcRequestSeen = true
              tracker.setStatus(ev.status)
              if (ev.status >= 400) {
                rpcErrorStatus = ev.status
                wake.wake()
              }
            }
          } else if (ev.kind === 'chunk' && typeof piece === 'string' && piece) {
            if (!isStreamGenerate) return
            rpcRequestSeen = true
            if (ev.requestId) {
              if (ev.requestId.startsWith('cdp_') && activeRpcReqId && !activeRpcReqId.startsWith('cdp_')) return
              activeRpcReqId = ev.requestId
            }
            streamCompletedSignal = false
            lastRpcChunkAt = Date.now()
            rpcParser.push(piece)
          } else if (ev.kind === 'finished') {
            if (!isStreamGenerate) return
            if (activeRpcReqId) {
              if (ev.requestId && ev.requestId !== activeRpcReqId) return
            } else if (
              ev.requestId &&
              !ev.requestId.startsWith('ft_') &&
              !ev.requestId.startsWith('xhr_') &&
              !ev.requestId.startsWith('cdp_')
            ) {
              return
            }
            rpcParser.end()
            streamCompletedSignal = true
            wake.wake()
          }
        },
      )

      const stagedFiles = await Promise.all(
        req.attachments.map(async (item) => ({
          name: item.name,
          mimeType: item.mimeType || 'application/octet-stream',
          base64: (await fs.readFile(item.path)).toString('base64'),
        })),
      )

      const connectorHandles = requestedConnectors.map((c) =>
        c === 'djf-mac' ? 'djf_mac' : c === 'djf-GPU' ? 'djf_gpu' : c,
      )
      const connectorPrefix = connectorHandles
        .map((h) => (req.prompt.includes(`@${h}`) ? '' : `@${h}`))
        .filter(Boolean)
        .join(' ')
      const effectivePrompt = connectorPrefix ? `${connectorPrefix} ${req.prompt}`.trim() : req.prompt

      callbacks.onStatus(taskModeRequested ? 'Preparing…' : 'waiting_reply')
      const preferNativeImeInsert = typeof host.replaceFocusedTextInView === 'function'

      const prep = await host.executeInView<{
        ok: boolean
        authRequired?: boolean
        error?: string
        beforeCount?: number
        beforeUserCount?: number
        needsNativeInsert?: boolean
        nativeText?: string
        taskModeActive?: boolean
        taskModeDetail?: string
        url?: string
      }>(
        viewKey,
        `(async () => {
          const prompt = ${JSON.stringify(effectivePrompt)};
          const rawPrompt = ${JSON.stringify(req.prompt)};
          const preferNativeInsert = ${JSON.stringify(preferNativeImeInsert)};
          const wantTask = ${JSON.stringify(taskModeRequested)};
          const wantResearch = ${JSON.stringify(deepResearchRequested)};
          const wantCanvas = ${JSON.stringify(canvasRequested)};
          const wantImage = ${JSON.stringify(imageRequested)};
          const wantTemp = ${JSON.stringify(tempChatRequested)};
          const wantModel = ${JSON.stringify(req.model || '')};
          const connectorHandles = ${JSON.stringify(connectorHandles)};
          const files = ${JSON.stringify(stagedFiles)};
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const isVisible = el => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            return (
              (r.width > 0 || r.height > 0) &&
              st.visibility !== 'hidden' &&
              st.display !== 'none' &&
              parseFloat(st.opacity || '1') > 0 &&
              !el.closest('[hidden],[inert],[aria-hidden="true"]')
            );
          };
          const dismissOverlays = async () => {
            const backdrop = document.querySelector('.cdk-overlay-backdrop.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop');
            if (backdrop && isVisible(backdrop)) {
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              try { backdrop.click(); } catch {}
              await sleep(100);
            }
          };
          const isSignedOut = () => Boolean(${GEMINI_SIGNED_OUT_JS});
          if (isSignedOut()) {
            return { ok: false, authRequired: true, error: ${JSON.stringify(GEMINI_AUTH_REQUIRED_MSG)} };
          }
          const findInput = () => {
            for (const sel of ['div.ql-editor[role="textbox"][contenteditable="true"]', 'rich-textarea .ql-editor[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'textarea']) {
              const all = [...document.querySelectorAll(sel)];
              const hit = all.find(isVisible);
              if (hit) return hit;
            }
            return null;
          };
          let el = findInput();
          for (let i = 0; !el && i < 40; i++) {
            if (isSignedOut()) {
              return { ok: false, authRequired: true, error: ${JSON.stringify(GEMINI_AUTH_REQUIRED_MSG)} };
            }
            await sleep(150);
            el = findInput();
          }
          if (!el) return { ok: false, error: 'Gemini input is not ready. Check your in-app Google sign-in and proxy settings.' };

          let composerScope = el.closest('input-container, .input-area-container, form') || document.body;

          // 1. Toggle Temp Chat if requested
          if (wantTemp) {
            const tempBtn = document.querySelector('button[aria-label="开启临时对话"], button[aria-label="Temporary chat" i], button[aria-label*="临时对话"]');
            if (isVisible(tempBtn) && tempBtn.getAttribute('aria-pressed') !== 'true') {
              tempBtn.click();
              await sleep(200);
            }
          }

          // 2. Composer-scoped tool toggle helper (defined before Task Mode so Task Mode can run BEFORE model switch!)
          const setComposerTool = async (wantOn, labels, activeRe) => {
            const findActiveChip = () => [...composerScope.querySelectorAll('button[aria-label], [role="button"][aria-label]')]
              .find(b => isVisible(b) && activeRe.test(b.getAttribute('aria-label') || ''));
            const activeChip = findActiveChip();
            if (Boolean(activeChip) === wantOn) return Boolean(activeChip);
            if (!wantOn && activeChip) {
              activeChip.click();
              await sleep(200);
              return Boolean(findActiveChip());
            }
            // Only search inside composerScope (NEVER sidebar!) and toolbox drawer overlay
            const direct = [...composerScope.querySelectorAll('button, [role="button"]')]
              .find(b => isVisible(b) && labels.some(l => (b.innerText || b.getAttribute('aria-label') || '').trim().toLowerCase() === l.toLowerCase()));
            if (direct) {
              direct.click();
              await sleep(240);
              if (findActiveChip() || direct.getAttribute('aria-pressed') === 'true') return true;
            }
            const drawerSelector = [
              'button[aria-label="Upload & tools"]',
              'button[aria-label="上传和工具"]',
              'button.toolbox-drawer-button',
              'toolbox-drawer button',
              'button[aria-label="工具"]',
              'button[aria-label="Tools" i]',
            ].join(', ');
            const drawer = composerScope.querySelector(drawerSelector) || document.querySelector(drawerSelector);
            if (drawer && isVisible(drawer)) {
              drawer.click();
              await sleep(260);
              const opt = [...document.querySelectorAll('gem-menu-item, .cdk-overlay-container button, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemcheckbox"], .cdk-overlay-container [role="option"]')]
                .find(b => isVisible(b) && labels.some(l => {
                  const t = (b.innerText || b.getAttribute('aria-label') || '').trim().toLowerCase();
                  return t === l.toLowerCase() || t.startsWith(l.toLowerCase() + '\\n');
                }));
              if (opt) {
                opt.click();
                await sleep(240);
                return Boolean(findActiveChip());
              }
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            }
            return Boolean(findActiveChip());
          };

          // 3. Task Mode (任务模式) FIRST: switching Chat -> Task can remount Quill or reset the model picker.
          let taskModeDetail = '';
          const describeCtrl = (b) => b
            ? (b.tagName.toLowerCase() + ':' + (b.innerText || b.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 32) + '[pressed=' + b.getAttribute('aria-pressed') + ',sel=' + b.getAttribute('aria-selected') + ',cls=' + String(b.className || '').slice(0, 36) + ']')
            : 'none';
          const setTaskMode = async (wantOn) => {
            const isActiveCtrl = (b) =>
              Boolean(
                b &&
                  (b.getAttribute('aria-pressed') === 'true' ||
                    b.getAttribute('aria-selected') === 'true' ||
                    b.getAttribute('aria-checked') === 'true' ||
                    /selected|active|checked/i.test(b.className || '')),
              );
            const findSegBtn = (re) =>
              [...document.querySelectorAll('button.gem-segmented-button-action, [role="tab"], [role="radio"], button[aria-pressed]')].find(
                (b) =>
                  isVisible(b) &&
                  !b.closest('nav, aside, [role="navigation"]') &&
                  re.test((b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim()),
              );
            const taskRe = /^(?:task|tasks|work|任务|任务模式|task mode|work mode|工作|工作模式)$/i;
            const chatRe = /^(?:chat|对话|聊天|chat mode)$/i;
            const taskBtn = findSegBtn(taskRe);
            const chatBtn = findSegBtn(chatRe);
            if (taskBtn || chatBtn) {
              if (wantOn) {
                if (!taskBtn) return false;
                if (isActiveCtrl(taskBtn)) {
                  taskModeDetail = 'seg-already:' + describeCtrl(taskBtn);
                  return true;
                }
                taskBtn.click();
                await sleep(420);
                const verifyTaskBtn = findSegBtn(taskRe) || taskBtn;
                const active = isActiveCtrl(verifyTaskBtn);
                taskModeDetail = 'seg-clicked:' + describeCtrl(verifyTaskBtn) + ',url=' + location.href;
                return active;
              } else {
                if (chatBtn && !isActiveCtrl(chatBtn)) {
                  chatBtn.click();
                  await sleep(320);
                  const verifyChatBtn = findSegBtn(chatRe) || chatBtn;
                  return !isActiveCtrl(verifyChatBtn);
                }
                const verifyTaskBtn = findSegBtn(taskRe);
                return Boolean(verifyTaskBtn && isActiveCtrl(verifyTaskBtn));
              }
            }
            const toolActive = await setComposerTool(
              wantOn,
              ['任务模式', 'Task mode', 'Work mode', 'Work', 'Task', '任务', '工作模式'],
              /(?:取消选择|移除|Deselect|Remove).*(?:任务模式|Task mode|Work mode|工作模式|任务|Task|Work)/i
            );
            taskModeDetail = 'drawer-tool:' + String(toolActive) + ',url=' + location.href;
            return toolActive;
          };

          const taskModeActive = await setTaskMode(wantTask);
          if (wantTask && !taskModeActive) {
            return { ok: false, error: 'Gemini Task Mode was not detected as active on the page; message was not sent. Check account access in the web view.' };
          }
          // Re-acquire input & composer scope after Chat <-> Task switch and let Quill/Angular settle
          if (wantTask) {
            await sleep(250);
          }
          for (let i = 0; i < 20; i++) {
            const refreshedEl = findInput();
            if (refreshedEl && refreshedEl.isConnected) {
              el = refreshedEl;
              composerScope = el.closest('input-area-v2, input-container, .input-area-container, form') || document.body;
              if (!wantTask || i >= 2) break;
            }
            await sleep(100);
          }

          // 4. Switch Model via Gemini mode picker trigger -> gem-menu-item[role="menuitemradio"]
          if (wantModel) {
            const normWant = wantModel.trim().toLowerCase();
            const wantTokens =
              normWant === 'fast' || normWant === '快速' || normWant === 'flash'
                ? ['fast', '快速', 'flash']
                : normWant === 'thinking' || normWant === '思考' || normWant === '推理'
                  ? ['thinking', '思考', '推理']
                  : normWant === 'pro' || normWant === '专业' || normWant === '高级'
                    ? ['pro', '专业', '高级']
                    : normWant === 'auto' || normWant === '自动'
                      ? ['auto', '自动']
                      : [normWant];
            const matchesModelText = (txt) => {
              const low = (txt || '').trim().toLowerCase();
              const firstLine = low.split('\\n')[0]?.trim() || low;
              return wantTokens.some(tok => firstLine === tok || low === tok || low.startsWith(tok + '\\n') || firstLine.includes(tok));
            };
            const modeMenuSel = 'button[data-test-id="' + 'bard-mode-' + 'menu-button"]';
            const modeBtn = document.querySelector(modeMenuSel)
              || composerScope.querySelector('bard-mode-switcher button, button.input-area-switch');
            const currentLabel = (modeBtn?.innerText || modeBtn?.getAttribute('aria-label') || '').trim();
            if (isVisible(modeBtn) && !matchesModelText(currentLabel)) {
              modeBtn.click();
              await sleep(240);
              const opt = [...document.querySelectorAll('gem-menu-item[role="menuitemradio"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container .bard-mode-list-button, .cdk-overlay-container button.mat-mdc-menu-item')]
                .find(b => isVisible(b) && matchesModelText(b.innerText || b.getAttribute('aria-label') || ''));
              if (opt) {
                if (opt.getAttribute('aria-checked') !== 'true') {
                  opt.click();
                  await sleep(220);
                } else {
                  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                  await sleep(80);
                }
              } else {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                await sleep(80);
              }
            }
          }
          await dismissOverlays();
          await setComposerTool(wantResearch, ['Deep Research', '深度研究', '深入研究'], /(?:取消选择|移除|Deselect|Remove).*(?:Deep Research|研究)/i);
          await setComposerTool(wantCanvas, ['Canvas', '画布'], /(?:取消选择|移除|Deselect|Remove).*(?:Canvas|画布)/i);
          await setComposerTool(wantImage, ['生成图片', 'Create image', '制作图片'], /(?:取消选择|移除|Deselect|Remove).*(?:image|图)/i);

          // 5. Upload attachments via DataTransfer if present (opening upload trigger first if file input isn't mounted yet)
          if (files.length > 0) {
            const dt = new DataTransfer();
            for (const f of files) {
              const bin = atob(f.base64);
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              dt.items.add(new File([bytes], f.name, { type: f.mimeType }));
            }
            let fileInput = document.querySelector('input[type="file"]');
            if (!fileInput) {
              const uploadTrigger = document.querySelector('button[aria-label="上传和工具"], button[aria-label="Upload & tools"], button[aria-label*="Upload" i], button[aria-label*="上传"]');
              if (isVisible(uploadTrigger)) {
                uploadTrigger.click();
                await sleep(220);
                fileInput = document.querySelector('input[type="file"]');
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              }
            }
            if (fileInput) {
              fileInput.files = dt.files;
              fileInput.dispatchEvent(new Event('change', { bubbles: true }));
              for (let w = 0; w < 12; w++) {
                await sleep(150);
                if (composerScope.querySelector('[data-test-id*="file"], [class*="file-preview"], [class*="attachment"], img[src^="blob:"], img[src^="data:"]')) {
                  break;
                }
              }
            }
          }

          await dismissOverlays();
          const beforeCount = document.querySelectorAll('model-response').length;
          const beforeUserCount = document.querySelectorAll('user-query').length;
          const norm = s => String(s || '').replace(/\\s+/g, ' ').trim();
          const getElText = () => (el.innerText || el.textContent || '').trim();
          const selectAllInEl = () => {
            el.focus();
            try {
              const sel = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(el);
              sel?.removeAllRanges();
              sel?.addRange(range);
            } catch {}
          };

          // In Electron native WebContentsViews, always prefer real Blink IME insertion + verified submit
          // (execCommand in unfocused hidden views can write DOM text without flushing Quill/Angular state).
          if (preferNativeInsert) {
            selectAllInEl();
            return {
              ok: true,
              needsNativeInsert: true,
              nativeText: rawPrompt,
              beforeCount,
              beforeUserCount,
              taskModeActive,
              taskModeDetail,
              url: location.href,
            };
          }

          selectAllInEl();
          document.execCommand('selectAll', false);
          document.execCommand('delete', false);

          // 6. Activate @djf_mac / @djf_gpu mentions via Gemini's @ picker when available
          const normHandle = s => String(s || '').toLowerCase().replace(/[-_\\s]+/g, '');
          let pendingMentions = [];
          for (const handle of connectorHandles) {
            if (rawPrompt.includes('@' + handle)) continue;
            document.execCommand('insertText', false, '@' + handle);
            await sleep(260);
            const mentionOpt = [...document.querySelectorAll('.cdk-overlay-container [role="option"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container gem-menu-item, .cdk-overlay-container button, [role="listbox"] [role="option"]')]
              .find(b => isVisible(b) && normHandle(b.innerText || b.getAttribute('aria-label') || '').includes(normHandle(handle)));
            if (mentionOpt) {
              mentionOpt.click();
              await sleep(160);
            } else {
              if (!getElText().includes('@' + handle)) {
                pendingMentions.push('@' + handle);
              } else {
                document.execCommand('insertText', false, ' ');
              }
            }
          }

          // Insert prompt cleanly (execCommand already dispatches input — do NOT double-dispatch!)
          const textToInsert = pendingMentions.length ? pendingMentions.join(' ') + ' ' + rawPrompt : rawPrompt;
          document.execCommand('insertText', false, textToInsert);
          await sleep(140);

          if (norm(rawPrompt).length > 0 && !norm(getElText()).includes(norm(rawPrompt))) {
            selectAllInEl();
            return {
              ok: true,
              needsNativeInsert: true,
              nativeText: textToInsert,
              beforeCount,
              beforeUserCount,
              taskModeActive,
              url: location.href,
            };
          }

          // Defer the actual click to the rate-limited submit phase so ALL sends obey the 500ms same-vendor lock.
          return {
            ok: true,
            needsNativeInsert: true,
            nativeText: textToInsert,
            beforeCount,
            beforeUserCount,
            taskModeActive,
            url: location.href,
          };
        })()`,
      )

      if (!prep?.ok) {
        if (prep?.authRequired) {
          tracker.setError('NATIVE_AUTH_REQUIRED')
          throw Object.assign(new Error(prep.error || GEMINI_AUTH_REQUIRED_MSG), {
            code: 'NATIVE_AUTH_REQUIRED',
            status: 401,
          })
        }
        throw new Error(prep?.error || 'Gemini send failed')
      }

      let pickedHandles: string[] = []
      const atOverlaySamples: string[] = []
      if ((prep as { needsNativeInsert?: boolean }).needsNativeInsert) {
        const geminiInputSelector = 'div.ql-editor[role="textbox"][contenteditable="true"], rich-textarea .ql-editor[contenteditable="true"], .ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"], textarea'
        const rawPrompt = req.prompt
        // If connectors (@djf_mac / @djf_gpu) were requested, trigger Gemini's real @ picker via native Blink IME
        // so Gemini binds the genuine MCP extension chip (even when typed inline as `@djf_mac` / `@djf-mac` / `@gpu`)!
        const handlesToPick = [...connectorHandles]
        let nativeTextResolved: string | undefined
        const stripTrailingGeminiMention = async (typedSuffix: string): Promise<boolean> =>
          Boolean(
            await host
              .executeInView<boolean>(
                viewKey,
                `(() => {
                  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                  const el = [...document.querySelectorAll(${JSON.stringify(geminiInputSelector)})].find((n) => {
                    const r = n.getBoundingClientRect();
                    const st = getComputedStyle(n);
                    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
                  }) || document.querySelector(${JSON.stringify(geminiInputSelector)});
                  if (!el) return false;
                  const suffix = ${JSON.stringify(typedSuffix)};
                  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                  let lastText = null;
                  let n;
                  while ((n = walker.nextNode())) lastText = n;
                  if (lastText && typeof lastText.nodeValue === 'string') {
                    const trimmedEnd = lastText.nodeValue.trimEnd();
                    if (trimmedEnd.toLowerCase().endsWith(suffix.toLowerCase())) {
                      lastText.nodeValue = trimmedEnd.slice(0, trimmedEnd.length - suffix.length).trimEnd();
                      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
                      return true;
                    }
                  }
                  return false;
                })()`,
              )
              .catch(() => false),
          )
        if (handlesToPick.length > 0 && typeof host.replaceFocusedTextInView === 'function') {
          const tryPickOption = async (handle: string, attempts = 6): Promise<{ picked: boolean; sample?: string[] }> => {
            return (
              (await host
                .executeInView<{ picked: boolean; sample?: string[] }>(
                  viewKey,
                  `(async () => {
                    const handle = ${JSON.stringify(handle)};
                    const normH = s => String(s || '').toLowerCase().replace(/[-_\\s]+/g, '');
                    const want = normH(handle);
                    const sleep = ms => new Promise(r => setTimeout(r, ms));
                    const isVis = el => {
                      if (!el) return false;
                      const r = el.getBoundingClientRect();
                      const st = getComputedStyle(el);
                      return (
                        el.getClientRects().length > 0 &&
                        r.width > 0 &&
                        r.height > 0 &&
                        st.visibility !== 'hidden' &&
                        st.display !== 'none' &&
                        parseFloat(st.opacity || '1') > 0 &&
                        !el.closest('[hidden],[inert],[aria-hidden="true"],nav,aside,[role="navigation"]')
                      );
                    };
                    const realisticClick = (target) => {
                      const r = target.getBoundingClientRect();
                      const opts = { bubbles: true, composed: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
                      try { target.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerType: 'mouse', isPrimary: true })); } catch {}
                      try { target.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
                      try { target.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerType: 'mouse', isPrimary: true })); } catch {}
                      try { target.dispatchEvent(new MouseEvent('mouseup', opts)); } catch {}
                      target.click();
                    };
                    const sel = [
                      '[role="option"]',
                      '[role="menuitem"]',
                      '[role="menuitemradio"]',
                      '[role="menuitemcheckbox"]',
                      '[cmdk-item]',
                      'button.mat-mdc-menu-item',
                      'gem-menu-item',
                      '.cdk-overlay-pane button',
                      '.cdk-overlay-container button',
                      '[role="listbox"] button',
                      '[role="menu"] button',
                    ].join(', ');
                    let lastSample = [];
                    for (let i = 0; i < ${attempts}; i++) {
                      const cands = [...document.querySelectorAll(sel)].filter(isVis);
                      lastSample = cands
                        .slice(0, 12)
                        .map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim().split('\\n')[0].slice(0, 32))
                        .filter(Boolean);
                      const exact = cands.find((b) => {
                        const firstLine = (b.innerText || b.getAttribute('aria-label') || '').trim().split('\\n')[0];
                        return normH(firstLine) === want;
                      });
                      const partial = exact || cands.find((b) => {
                        const full = (b.innerText || b.getAttribute('aria-label') || '').trim();
                        return normH(full).includes(want);
                      });
                      if (partial) {
                        realisticClick(partial);
                        await sleep(240);
                        return { picked: true };
                      }
                      await sleep(90);
                    }
                    return { picked: false, sample: lastSample };
                  })()`,
                )
                .catch(() => ({ picked: false }))) || { picked: false }
            )
          }

          const alreadyTypedFallbackHandles = new Set<string>()
          for (const handle of handlesToPick) {
            const append = pickedHandles.length > 0
            // 1. Type ONLY '@' first (Gemini's @ overlay already renders all extensions/MCP apps including djf_mac & djf_gpu!)
            //    On 2nd+ handles, insert a separating space first, then single-char '@' so Quill's @ mention trigger fires cleanly!
            if (append) {
              await host.replaceFocusedTextInView(viewKey, ' ', geminiInputSelector, {
                append: true,
                skipClick: true,
              })
              await new Promise((r) => setTimeout(r, 60))
            }
            await host.replaceFocusedTextInView(viewKey, '@', geminiInputSelector, {
              append,
              skipClick: append,
            })
            await new Promise((r) => setTimeout(r, 180))
            let attemptRes = await tryPickOption(handle, 6)
            // 2. If not immediately visible after '@', append handle text WITHOUT clicking the editor
            if (!attemptRes.picked) {
              await host.replaceFocusedTextInView(viewKey, handle, geminiInputSelector, {
                append: true,
                skipClick: true,
              })
              attemptRes = await tryPickOption(handle, 6)
            }
            // 3. Retry with prefix (e.g. '@djf') if handle contains '-' or '_'
            if (!attemptRes.picked && /[-_]/.test(handle)) {
              const prefix = handle.split(/[-_]/)[0] || handle
              if (append) {
                await stripTrailingGeminiMention(`@${handle}`)
                await host.replaceFocusedTextInView(viewKey, ` @${prefix}`, geminiInputSelector, {
                  append: true,
                  skipClick: true,
                })
              } else {
                await host.replaceFocusedTextInView(viewKey, `@${prefix}`, geminiInputSelector)
              }
              attemptRes = await tryPickOption(handle, 6)
              if (!attemptRes.picked && append) {
                const removed = await stripTrailingGeminiMention(`@${prefix}`)
                if (!removed) alreadyTypedFallbackHandles.add(handle)
              }
            }
            if (attemptRes.picked) {
              pickedHandles.push(handle)
            } else {
              if (attemptRes.sample?.length && atOverlaySamples.length < 10) {
                atOverlaySamples.push(`${handle}:[${attemptRes.sample.slice(0, 6).join(',')}]`)
              }
              if (typeof host.pressKeyInView === 'function') {
                await host.pressKeyInView(viewKey, 'Escape', geminiInputSelector).catch(() => {})
              }
              if (append && !alreadyTypedFallbackHandles.has(handle)) {
                const removed = await stripTrailingGeminiMention(`@${handle}`)
                if (!removed) alreadyTypedFallbackHandles.add(handle)
              } else if (!append) {
                await host.replaceFocusedTextInView(viewKey, '', geminiInputSelector).catch(() => {})
              }
            }
          }
          const cleanedPrompt = pickedHandles.length > 0 ? stripRequestedConnectorMentions(rawPrompt, pickedHandles) : rawPrompt
          const remainingHandles = handlesToPick.filter(
            (h) =>
              !pickedHandles.includes(h) &&
              !alreadyTypedFallbackHandles.has(h) &&
              !cleanedPrompt.toLowerCase().includes(`@${h.toLowerCase()}`),
          )
          const textAfterChips = remainingHandles.length ? `${remainingHandles.map((h) => `@${h}`).join(' ')} ${cleanedPrompt}`.trim() : cleanedPrompt

          if (pickedHandles.length > 0 && typeof host.replaceFocusedTextInView === 'function') {
            // Append prompt after the bound @chip via native Blink IME without clearing the chip!
            await host.replaceFocusedTextInView(viewKey, ` ${textAfterChips}`, geminiInputSelector, {
              append: true,
              skipClick: true,
            })
          } else if (typeof host.replaceFocusedTextInView === 'function') {
            await host.replaceFocusedTextInView(viewKey, textAfterChips, geminiInputSelector)
          }
          nativeTextResolved = textAfterChips
        }

        const cleanedFallbackPrompt = pickedHandles.length > 0 ? stripRequestedConnectorMentions(rawPrompt, pickedHandles) : rawPrompt
        const remainingHandles = handlesToPick.filter(
          (h) => !pickedHandles.includes(h) && !cleanedFallbackPrompt.toLowerCase().includes(`@${h.toLowerCase()}`),
        )
        const textAfterChips =
          typeof nativeTextResolved === 'string'
            ? nativeTextResolved
            : remainingHandles.length
              ? `${remainingHandles.map((h) => `@${h}`).join(' ')} ${cleanedFallbackPrompt}`.trim()
              : cleanedFallbackPrompt
        if (handlesToPick.length === 0 && typeof host.replaceFocusedTextInView === 'function') {
          await host.replaceFocusedTextInView(viewKey, textAfterChips, geminiInputSelector)
        }
        const nativeText = textAfterChips
        const hasPickedChips = pickedHandles.length > 0
const GEMINI_SEND_BUTTON_SELECTORS = [
  ':is(button, [role="button"])[aria-label="发送"]',
  ':is(button, [role="button"])[aria-label="发送消息"]',
  ':is(button, [role="button"])[aria-label="提交"]',
  ':is(button, [role="button"])[aria-label="开始任务"]',
  ':is(button, [role="button"])[aria-label="开始执行"]',
  ':is(button, [role="button"])[aria-label="Send" i]',
  ':is(button, [role="button"])[aria-label="Send message" i]',
  ':is(button, [role="button"])[aria-label="Send prompt" i]',
  ':is(button, [role="button"])[aria-label="Submit" i]',
  ':is(button, [role="button"])[aria-label="Start task" i]',
  ':is(button, [role="button"])[aria-label*="Send" i]:not([aria-label*="Stop" i])',
  ':is(button, [role="button"])[aria-label*="发送"]:not([aria-label*="停止"])',
  ':is(button, [role="button"])[aria-label*="开始"]:not([aria-label*="停止"]):not([aria-label*="新对话"]):not([aria-label*="临时"])',
  'button.send-button:not([disabled]):not(.stop)',
  'button.submit:not([disabled])',
  'button[data-test-id="send-button"]:not([disabled])',
  '.send-button-container button:not([disabled]):not(.stop-button)',
  'button:has(mat-icon[fonticon="send"]):not([disabled])',
  'button:has(mat-icon[data-mat-icon-name="send"]):not([disabled])',
  'button:has(mat-icon[fonticon="arrow_upward"]):not([disabled])',
  'button:has(mat-icon[data-mat-icon-name="arrow_upward"]):not([disabled])',
  'button:has(mat-icon[fonticon="play_arrow"]):not([disabled])',
] as const

const GEMINI_STOP_BUTTON_SELECTORS = [
  'button[aria-label="Stop response" i]',
  'button[aria-label="Stop generating" i]',
  'button[aria-label="停止生成"]',
  'button[aria-label="停止回答"]',
  'button[aria-label="停止回复"]',
  '.send-button-container button[aria-label="Stop" i]',
  '.send-button-container button[aria-label="停止"]',
  '.send-button-container button.stop-button',
].join(', ')

const GEMINI_SLOT_MAX_HOLD_MS = 18000

        const beforeCountForCheck = prep.beforeCount ?? 0
        const beforeUserCountForCheck = prep.beforeUserCount ?? 0
        const geminiSlot = await beginVendorSendSlot('gemini', req.signal, { maxHoldMs: GEMINI_SLOT_MAX_HOLD_MS })
        submitPhaseStarted = true
        let sent:
          | {
              ok: boolean
              needsTrustedClick?: boolean
              matchedSendSelector?: string
              needsTrustedEnter?: boolean
              error?: string
              url?: string
            }
          | undefined
        try {
          sent = await host.executeInView<{
            ok: boolean
            needsTrustedClick?: boolean
            matchedSendSelector?: string
            needsTrustedEnter?: boolean
            error?: string
            url?: string
          }>(
          viewKey,
          `(async () => {
            const targetText = ${JSON.stringify(nativeText)};
            const hasChips = ${JSON.stringify(hasPickedChips)};
            const beforeCount = ${JSON.stringify(beforeCountForCheck)};
            const beforeUserCount = ${JSON.stringify(beforeUserCountForCheck)};
            const sendSelectors = ${JSON.stringify([...GEMINI_SEND_BUTTON_SELECTORS])};
            const stopSelectors = ${JSON.stringify(GEMINI_STOP_BUTTON_SELECTORS)};
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const norm = s => String(s || '').replace(/\\s+/g, ' ').trim();
            const matchesTarget = (actual, expected) => {
              const a = norm(actual);
              const e = norm(expected);
              if (!e) return true;
              if (a.includes(e)) return true;
              if (e.length > 140) {
                const head = e.slice(0, 48);
                const tail = e.slice(-48);
                if (head && tail && a.includes(head) && a.includes(tail)) return true;
              }
              return false;
            };
            const isVisible = node => {
              if (!node) return false;
              const r = node.getBoundingClientRect();
              const st = getComputedStyle(node);
              return (
                r.width > 0 &&
                r.height > 0 &&
                st.visibility !== 'hidden' &&
                st.display !== 'none' &&
                parseFloat(st.opacity || '1') > 0 &&
                st.pointerEvents !== 'none' &&
                !node.closest('[hidden],[inert],[aria-hidden="true"]')
              );
            };
            const realisticClick = (target) => {
              if (!target) return;
              const r = target.getBoundingClientRect();
              const opts = { bubbles: true, composed: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
              try { target.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerType: 'mouse', isPrimary: true })); } catch {}
              try { target.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
              try { target.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerType: 'mouse', isPrimary: true })); } catch {}
              try { target.dispatchEvent(new MouseEvent('mouseup', opts)); } catch {}
              target.click();
            };
            const backdrop = document.querySelector('.cdk-overlay-backdrop.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop');
            if (backdrop && isVisible(backdrop)) {
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              try { backdrop.click(); } catch {}
              await sleep(100);
            }
            const beforeUrl = location.href;
            const findVisibleInput = () => {
              for (const sel of [
                'div.ql-editor[role="textbox"][contenteditable="true"]',
                'rich-textarea .ql-editor[contenteditable="true"]',
                '.ql-editor[contenteditable="true"]',
                '[role="textbox"][contenteditable="true"]',
                'textarea',
              ]) {
                for (const node of document.querySelectorAll(sel)) {
                  if (isVisible(node)) return node;
                }
              }
              return document.querySelector('rich-textarea .ql-editor[contenteditable="true"], .ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"], textarea');
            };
            const el = findVisibleInput();
            if (!el) return { ok: false, error: 'Gemini input was unmounted. Please try again.' };
            const composerScope = el.closest('input-area-v2, input-container, .input-area-container, form') || document;
            const getElText = () => (el.tagName === 'TEXTAREA' ? (el.value || '') : (el.innerText || el.textContent || '')).trim();
            const wakeEditor = () => {
              try { el.focus(); } catch {}
              try { el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' })); } catch {}
              try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch {}
            };
            if (norm(targetText).length > 0 && !matchesTarget(getElText(), targetText)) {
              el.focus();
              try {
                const sel = window.getSelection();
                const range = document.createRange();
                const targetNode = hasChips && el.lastElementChild?.tagName === 'P' ? el.lastElementChild : el;
                range.selectNodeContents(targetNode);
                if (hasChips) range.collapse(false);
                sel?.removeAllRanges();
                sel?.addRange(range);
              } catch {}
              try {
                const dt = new DataTransfer();
                dt.setData('text/plain', hasChips ? ' ' + targetText : targetText);
                el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
                await sleep(120);
              } catch {}
              if (!matchesTarget(getElText(), targetText)) {
                if (hasChips) {
                  const lastP = el.lastElementChild?.tagName === 'P' ? el.lastElementChild : el;
                  lastP.appendChild(document.createTextNode(' ' + targetText));
                  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ' ' + targetText }));
                } else {
                  const nodes = targetText.split(/\\r?\\n/).map(line => {
                    const p = document.createElement('p');
                    if (line) p.textContent = line;
                    else p.appendChild(document.createElement('br'));
                    return p;
                  });
                  el.replaceChildren(...nodes);
                  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: targetText }));
                }
                await sleep(100);
              }
            }
            if (norm(targetText).length > 0 && !matchesTarget(getElText(), targetText)) {
              return { ok: false, error: 'Gemini input verification failed; send aborted.' };
            }
            const isNonSendControl = (node) => {
              const label = (node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || '').trim();
              if (/stop|停止|mic|microphone|语音|麦克风|live|cancel|取消/i.test(label)) return true;
              if (node.classList?.contains('stop-button') || node.classList?.contains('stop')) return true;
              return false;
            };
            const isBtnDisabled = (node) =>
              Boolean(
                node.disabled ||
                  node.getAttribute('aria-disabled') === 'true' ||
                  node.classList?.contains('mat-mdc-button-disabled') ||
                  node.classList?.contains('disabled'),
              );
            const findSendBtn = () => {
              for (const sel of sendSelectors) {
                let candidates = [];
                try {
                  candidates = [...composerScope.querySelectorAll(sel), ...document.querySelectorAll(sel)];
                } catch {
                  continue;
                }
                for (const candidate of candidates) {
                  if (isVisible(candidate) && !isBtnDisabled(candidate) && !isNonSendControl(candidate)) {
                    const scoped = composerScope !== document && composerScope.contains(candidate)
                      ? 'input-area-v2 ' + sel + ', input-container ' + sel + ', ' + sel
                      : sel;
                    return { btn: candidate, selector: scoped };
                  }
                }
              }
              const byText = [...composerScope.querySelectorAll('button, [role="button"]')].find((b) => {
                if (!isVisible(b) || isBtnDisabled(b) || isNonSendControl(b)) return false;
                const txt = ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
                return /^(?:发送|提交|开始|开始任务|执行|运行|Send|Submit|Start|Start task|Run)$/i.test(txt);
              });
              if (byText) return { btn: byText, selector: 'input-area-v2 button, input-container button, button' };
              return null;
            };
            const countVisibleSpinners = () =>
              [...document.querySelectorAll('mat-progress-spinner, mat-progress-bar')].filter(isVisible).length;
            const beforeSpinnerCount = countVisibleSpinners();
            const hasStarted = () => {
              if (location.href !== beforeUrl && /\\/(?:app|task|tasks|work|agent)\\/[a-zA-Z0-9_-]{6,}/i.test(location.href)) return true;
              if (el && el.isConnected && norm(targetText).length > 0 && norm(getElText()).length === 0) return true;
              if (document.querySelectorAll('user-query').length > beforeUserCount) return true;
              if (document.querySelectorAll('model-response').length > beforeCount) return true;
              if ([...document.querySelectorAll(stopSelectors)].some(isVisible)) return true;
              if ([...document.querySelectorAll('.response-container-content.generating, .response-container-content[data-streaming="true"], message-content .pending')].some(isVisible)) return true;
              if (countVisibleSpinners() > beforeSpinnerCount) return true;
              return false;
            };
            const waitStarted = async (ms) => {
              const until = Date.now() + ms;
              while (Date.now() < until) {
                if (hasStarted()) return true;
                await sleep(80);
              }
              return hasStarted();
            };
            let found = findSendBtn();
            if (!found) wakeEditor();
            let nudgedAgain = false;
            const startedFindingAt = Date.now();
            const deadline = startedFindingAt + 3500;
            while (!found && Date.now() < deadline) {
              if (!nudgedAgain && Date.now() - startedFindingAt >= 700) {
                nudgedAgain = true;
                wakeEditor();
              }
              found = findSendBtn();
              if (found) break;
              await sleep(80);
            }
            let started = false;
            if (found?.btn) {
              realisticClick(found.btn);
              started = await waitStarted(2200);
            }
            if (!started) {
              el.focus();
              el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
              started = await waitStarted(900);
            }
            if (!started) {
              const scopeBtns = [...composerScope.querySelectorAll('button, [role="button"]')]
                .filter(isVisible)
                .slice(0, 14)
                .map((b) => {
                  const st = getComputedStyle(b);
                  return (
                    (b.getAttribute('aria-label') || b.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 32) +
                    '[dis=' + String(isBtnDisabled(b)) +
                    ',op=' + st.opacity +
                    ',cls=' + String(b.className || '').slice(0, 28) + ']'
                  );
                });
              const toasts = [...document.querySelectorAll('snack-bar-container, simple-snack-bar, [role="alert"], [role="dialog"]')]
                .filter(isVisible)
                .map((n) => (n.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 120))
                .filter(Boolean)
                .slice(0, 3);
              const taskFlag = ${JSON.stringify(Boolean(prep.taskModeActive))};
              const taskDetail = ${JSON.stringify(prep.taskModeDetail || '')};
              const chipsInfo = ${JSON.stringify(pickedHandles)};
              const overlayDebug = ${JSON.stringify(atOverlaySamples)};
              return {
                ok: false,
                needsTrustedClick: Boolean(found?.btn),
                matchedSendSelector: found?.selector,
                needsTrustedEnter: true,
                error:
                  'Gemini send button did not trigger submission. [url=' + location.href +
                  ', task=' + String(taskFlag) +
                  ', taskDetail=' + taskDetail +
                  ', chips=' + JSON.stringify(chipsInfo) +
                  ', atOverlay=' + JSON.stringify(overlayDebug) +
                  ', elLen=' + getElText().length +
                  ', btn=' + (found ? (found.btn.getAttribute('aria-label') || found.btn.innerText || found.selector).trim().slice(0, 32) : 'NONE') +
                  ', btns=' + JSON.stringify(scopeBtns) +
                  (toasts.length ? ', toasts=' + JSON.stringify(toasts) : '') + ']',
              };
            }
            return { ok: true, url: location.href };
          })()`,
          )
          const pollSubmissionStarted = async (timeoutMs: number): Promise<boolean> => {
            if (rpcRequestSeen) return true
            const until = Date.now() + timeoutMs
            while (Date.now() < until && !req.signal.aborted) {
              if (rpcRequestSeen) return true
              const snap = await host
                .executeInView<{ started: boolean }>(
                  viewKey,
                  `(() => {
                    const beforeCount = ${JSON.stringify(beforeCountForCheck)};
                    const beforeUserCount = ${JSON.stringify(beforeUserCountForCheck)};
                    const stopSelectors = ${JSON.stringify(GEMINI_STOP_BUTTON_SELECTORS)};
                    const isVisible = node => {
                      if (!node) return false;
                      const r = node.getBoundingClientRect();
                      const st = getComputedStyle(node);
                      return (
                        r.width > 0 &&
                        r.height > 0 &&
                        st.visibility !== 'hidden' &&
                        st.display !== 'none' &&
                        parseFloat(st.opacity || '1') > 0 &&
                        !node.closest('[hidden],[inert],[aria-hidden="true"]')
                      );
                    };
                    const el = [...document.querySelectorAll('div.ql-editor[role="textbox"][contenteditable="true"], rich-textarea .ql-editor[contenteditable="true"], .ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"], textarea')].find(isVisible);
                    const getElText = () => (el ? (el.tagName === 'TEXTAREA' ? (el.value || '') : (el.innerText || el.textContent || '')).trim() : '');
                    const started =
                      (Boolean(el) && !getElText()) ||
                      /\\/(?:app|task|tasks|work|agent)\\/[a-zA-Z0-9_-]{6,}/i.test(location.href) ||
                      document.querySelectorAll('user-query').length > beforeUserCount ||
                      document.querySelectorAll('model-response').length > beforeCount ||
                      [...document.querySelectorAll(stopSelectors)].some(isVisible) ||
                      [...document.querySelectorAll('.response-container-content.generating, .response-container-content[data-streaming="true"], message-content .pending')].some(isVisible);
                    return { started };
                  })()`,
                )
                .catch(() => ({ started: false }))
              if (snap?.started || rpcRequestSeen) return true
              await new Promise((r) => setTimeout(r, 120))
            }
            return rpcRequestSeen
          }
          if (!sent?.ok && !rpcRequestSeen && sent?.needsTrustedClick && typeof host.clickInView === 'function') {
            const clicked = await host
              .clickInView(viewKey, sent.matchedSendSelector || GEMINI_SEND_BUTTON_SELECTORS.join(', '))
              .catch(() => false)
            if (clicked && (await pollSubmissionStarted(2400))) {
              sent = { ok: true, url: activeUrl }
            }
          }
          if (!sent?.ok && !rpcRequestSeen && sent?.needsTrustedEnter && typeof host.pressKeyInView === 'function') {
            await host.pressKeyInView(viewKey, 'Enter', geminiInputSelector)
            if (await pollSubmissionStarted(3000)) {
              sent = { ok: true, url: activeUrl }
            }
          }
          if (!sent?.ok && !rpcRequestSeen) {
            await new Promise((r) => setTimeout(r, 350))
          }
        } finally {
          geminiSlot.release()
          await releaseFocusEmulation()
        }
        if (!sent?.ok && !rpcRequestSeen) {
          throw new Error(sent?.error || 'Gemini send failed (page submission did not start). Check sign-in or page status.')
        }
      }
      const beforeCount = prep.beforeCount ?? 0
      const beforeUserCount = prep.beforeUserCount ?? 0

      if (req.signal.aborted) throw new Error('Stopped by user')

      // Stream response updates (real-time StreamGenerate RPC tap + DOM fallback)
      const pollStartedAt = Date.now()
      const deadline = pollStartedAt + (deepResearchRequested || taskModeRequested ? 900_000 : 240_000)
      let quietTicks = 0
      let lastFullLen = 0
      let consecutivePollErrors = 0
      while (!req.signal.aborted && Date.now() < deadline) {
        if (!fullText && (rpcErrorStatus === 401 || rpcErrorStatus === 403)) {
          tracker.setError('NATIVE_AUTH_REQUIRED')
          throw Object.assign(new Error(GEMINI_AUTH_REQUIRED_MSG), {
            code: 'NATIVE_AUTH_REQUIRED',
            status: rpcErrorStatus,
          })
        }
        const rpcStreamingHot =
          receivedRpcText &&
          !streamCompletedSignal &&
          !taskModeRequested &&
          !deepResearchRequested &&
          Date.now() - lastRpcChunkAt < 1_800
        await wake.wait(rpcStreamingHot ? 500 : 180, req.signal)
        if (req.signal.aborted) break
        let snap:
          | {
              count: number
              userCount?: number
              signedOut?: boolean
              text: string
              thinking: string
              generating: boolean
              imageGenerating: boolean
              planReady: boolean
              taskActive?: boolean
              toasts?: string[]
              mainSnippet?: string
              url: string
              citations: Array<{ title: string; url: string }>
              tools: Array<{ name: string; status: 'running' | 'done' }>
              imageUrls?: string[]
            }
          | undefined
        try {
          snap = await host.executeInView(
            viewKey,
            `(async () => {
            const signedOut = Boolean(${GEMINI_SIGNED_OUT_JS});
            const isVis = el => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              const st = getComputedStyle(el);
              return (r.width > 0 && r.height > 0) && st.visibility !== 'hidden' && st.display !== 'none' && parseFloat(st.opacity || '1') > 0;
            };
            const responses = [...document.querySelectorAll('model-response')];
            const userCount = document.querySelectorAll('user-query').length;
            const last = responses[responses.length - 1];
            const stopSelectors = [
              'button[aria-label="Stop response" i]',
              'button[aria-label="Stop generating" i]',
              'button[aria-label="停止生成"]',
              'button[aria-label="停止回答"]',
              'button[aria-label="停止回复"]',
              '.send-button-container button[aria-label="Stop" i]',
              '.send-button-container button[aria-label="停止"]',
              '.send-button-container button.stop-button',
            ].join(', ');
            const stopBtnVis = [...document.querySelectorAll(stopSelectors)].some(isVis);
            const taskActive = Boolean(
              [...document.querySelectorAll('[data-test-id*="task-progress" i], [data-test-id*="task-running" i], [class*="task-running" i], [class*="step-running" i], [class*="task-status" i], [class*="agent-working" i]')].some(isVis)
            );
            const streamingNode = Boolean(
              taskActive ||
              last?.querySelector('.response-container-content.generating, .response-container-content[data-streaming="true"], message-content .pending, mat-progress-spinner, mat-progress-bar, [aria-busy="true"], [data-test-id*="running"], [class*="task-running"], [class*="step-running"]') ||
              ([...(last?.querySelectorAll('thinking-overlay') || [])].some(el => isVis(el) && (el.innerText || '').trim().length > 0))
            );
            const isNewResponse = responses.length > ${JSON.stringify(beforeCount)};
            const imageGenerating = Boolean(
              isNewResponse && last && (
                last.querySelector('.image-generation-loading, [class*="image-generation"], [class*="image-loader"], generated-image .loading, generated-image mat-progress-spinner, single-image .loading') ||
                [...last.querySelectorAll('generated-image, single-image')].some(el => {
                  const img = el.querySelector('img');
                  return !img || !img.complete || img.naturalWidth === 0;
                })
              )
            );
            const generating = Boolean(stopBtnVis || streamingNode || imageGenerating);
            const thoughtSkipSel = 'model-thoughts, thinking-overlay, .thoughts-content, [data-test-id*="thought"]';
            const candidateNodes = [...(last?.querySelectorAll('message-content .markdown, message-content.model-response-text .markdown, .model-response-text, message-content') || [])]
              .filter(n => !n.closest(thoughtSkipSel));
            let extractedText = '';
            for (const cand of candidateNodes) {
              const t = (cand.innerText || '').trim();
              if (t.length > extractedText.length) extractedText = t;
            }
            if (!extractedText && last && !generating) {
              const clone = last.cloneNode(true);
              for (const skip of clone.querySelectorAll(thoughtSkipSel + ', button, mat-icon, .response-footer, message-actions, .cdk-visually-hidden')) {
                skip.remove();
              }
              extractedText = (clone.innerText || clone.textContent || '').trim();
            }
            if (!extractedText && ${JSON.stringify(taskModeRequested)} && !isNewResponse) {
              const taskPanels = [...document.querySelectorAll('[class*="task-result" i], [class*="task-output" i], [class*="task-response" i], [class*="agent-response" i], immersive-panel message-content, immersive-panel .markdown')]
                .filter(n => isVis(n) && !n.closest('nav, aside, input-area-v2, input-container, ' + thoughtSkipSel));
              for (const tp of taskPanels) {
                const t = (tp.innerText || '').trim();
                if (t.length > extractedText.length) extractedText = t;
              }
            }
            const thinkNode = last?.querySelector('model-thoughts, .thoughts-content, [data-test-id*="thought"]');
            const confirmBtns = [...(last || document).querySelectorAll('deep-research-confirmation-widget button, button[aria-label*="Start research" i], button[aria-label*="开始研究"]')];
            const planBtn = confirmBtns.find(b => !/edit|修改|编辑/i.test(b.innerText || b.getAttribute('aria-label') || ''));
            const citations = [];
            if (last) {
              for (const a of last.querySelectorAll('a[href^="http"]')) {
                const href = a.href;
                if (href && !href.includes('gemini.google.com')) {
                  citations.push({ title: (a.innerText || a.hostname || href).trim().slice(0, 120), url: href });
                }
              }
            }
            const tools = [];
            if (last) {
              for (const chip of last.querySelectorAll('[data-test-id*="extension"], [data-test-id*="tool"], [data-test-id*="mcp"], .tool-use-chip, [class*="tool-call"], [class*="extension-chip"], tool-call-card')) {
                const name = (chip.innerText || chip.getAttribute('aria-label') || '').trim().split('\\n')[0];
                if (name && name.length <= 100) tools.push({ name: name.slice(0, 80), status: generating ? 'running' : 'done' });
              }
            }
            const imageUrls = [];
            if (isNewResponse && last) {
              for (const img of last.querySelectorAll('generated-image img, single-image img, message-content img, [class*="generated-image"] img, [class*="image-generation"] img')) {
                const src = (img.currentSrc || img.src || '').trim();
                if (!src) continue;
                if (img.closest('[class*="avatar" i], [class*="favicon" i], [class*="icon" i]')) continue;
                const nw = img.naturalWidth || 0;
                const nh = img.naturalHeight || 0;
                if (nw > 0 && nh > 0 && nw <= 48 && nh <= 48) continue;
                if (!img.complete && nw === 0) continue;
                if (src.startsWith('blob:')) {
                  const frameKey = src + '@' + nw + 'x' + nh;
                  if (img.__aexusLastBlobKey !== frameKey || !img.__aexusLastBlobData) {
                    let dataUrl = '';
                    try {
                      if (nw >= 48 && nh >= 48) {
                        const canvas = document.createElement('canvas');
                        const maxDim = 1024;
                        const scale = Math.min(1, maxDim / Math.max(nw, nh));
                        canvas.width = Math.max(1, Math.round(nw * scale));
                        canvas.height = Math.max(1, Math.round(nh * scale));
                        const ctx = canvas.getContext('2d');
                        if (ctx) {
                          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                          dataUrl = canvas.toDataURL('image/png');
                        }
                      }
                    } catch {}
                    if (!dataUrl) {
                      try {
                        const resp = await fetch(src);
                        if (resp.ok) {
                          const blob = await resp.blob();
                          dataUrl = await new Promise((resolve) => {
                            const fr = new FileReader();
                            fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
                            fr.onerror = () => resolve('');
                            fr.readAsDataURL(blob);
                          });
                        }
                      } catch {}
                    }
                    if (dataUrl && dataUrl.startsWith('data:image/')) {
                      img.__aexusLastBlobKey = frameKey;
                      img.__aexusLastBlobData = dataUrl;
                    }
                  }
                  if (img.__aexusLastBlobData && !imageUrls.includes(img.__aexusLastBlobData)) {
                    imageUrls.push(img.__aexusLastBlobData);
                  }
                } else if ((/^https?:\\/\\//i.test(src) || src.startsWith('data:image/')) && !imageUrls.includes(src)) {
                  imageUrls.push(src);
                }
              }
            }
            const toasts = [...document.querySelectorAll('snack-bar-container, simple-snack-bar, [role="alert"], [role="dialog"]')]
              .filter(isVis)
              .map((n) => (n.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 120))
              .filter(Boolean)
              .slice(0, 3);
            const mainSnippet = (!extractedText && ${JSON.stringify(taskModeRequested)})
              ? (document.querySelector('main')?.innerText || document.body?.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 220)
              : '';
            return {
              count: responses.length,
              userCount,
              signedOut,
              text: extractedText,
              thinking: (thinkNode?.innerText || '').trim(),
              generating,
              imageGenerating,
              planReady: Boolean(planBtn),
              taskActive,
              toasts,
              mainSnippet,
              url: location.href,
              citations: citations.slice(0, 30),
              tools: tools.slice(0, 10),
              imageUrls: imageUrls.slice(0, 8),
            };
          })()`,
          )
          consecutivePollErrors = 0
        } catch (pollErr) {
          const code = (pollErr as { code?: string })?.code
          consecutivePollErrors += 1
          if (
            !req.signal.aborted &&
            (code === 'VIEW_NAVIGATED' || code === 'VIEW_EXEC_TIMEOUT') &&
            consecutivePollErrors <= 8
          ) {
            await new Promise((r) => setTimeout(r, 600))
            continue
          }
          throw pollErr
        }

        if (!fullText && snap?.signedOut) {
          tracker.setError('NATIVE_AUTH_REQUIRED')
          throw Object.assign(new Error(GEMINI_AUTH_REQUIRED_MSG), {
            code: 'NATIVE_AUTH_REQUIRED',
            status: 401,
          })
        }

        const navigatedToNewConv = Boolean(
          snap?.url &&
            (extractGeminiConversationId(snap.url) || /\/(?:task|tasks|work|agent)\/[a-zA-Z0-9_-]{6,}/i.test(snap.url)) &&
            snap.url !== targetUrl,
        )
        const noProgressTimeoutMs = taskModeRequested ? 65_000 : 45_000
        if (
          !fullText &&
          !thinkingText &&
          (!rpcRequestSeen || taskModeRequested) &&
          !navigatedToNewConv &&
          !snap?.generating &&
          !snap?.taskActive &&
          !snap?.imageGenerating &&
          !imageGenActive &&
          generatedImageUrls.size === 0 &&
          !deepResearchRequested &&
          (snap?.count ?? 0) <= beforeCount &&
          (snap?.userCount ?? beforeUserCount) <= beforeUserCount &&
          Date.now() - pollStartedAt > noProgressTimeoutMs
        ) {
          throw new Error(
            `Gemini did not detect message submission or a reply. [url=${snap?.url || activeUrl}, task=${taskModeRequested}, taskDetail=${prep.taskModeDetail || ''}, chips=${JSON.stringify(pickedHandles)}, seenRpc=${JSON.stringify(seenRpcMethods)}, toasts=${JSON.stringify(snap?.toasts || [])}, main=${JSON.stringify(snap?.mainSnippet || '')}]`,
          )
        }

        if (snap?.url && snap.url !== activeUrl) {
          activeUrl = snap.url
          callbacks.onConversationUrl?.(activeUrl, extractGeminiConversationId(activeUrl))
        }
        if (fullText.length > lastFullLen) {
          lastFullLen = fullText.length
          quietTicks = 0
        }
        if (snap?.imageGenerating) {
          if (!imageGenActive) {
            imageGenActive = true
            imageGenStartedAt = Date.now()
          }
          quietTicks = 0
          const latestPreview = [...stagedByRawUrl.values()].at(-1)
          const estProgress = Math.min(82, Math.max(8, Math.round(((Date.now() - imageGenStartedAt) / 14_000) * 80)))
          emitGeminiImageGen({
            status: latestPreview ? 'partial' : 'generating',
            progress: latestPreview ? Math.max(85, estProgress) : estProgress,
            ...(latestPreview ? { previewUrl: latestPreview } : {}),
          })
        }
        if (snap?.imageUrls?.length) {
          for (const imgUrl of snap.imageUrls) {
            if (!generatedImageUrls.has(imgUrl)) {
              generatedImageUrls.add(imgUrl)
              imageGenActive = true
              quietTicks = 0
              void stageGeminiImgOnce(imgUrl)
            }
          }
        }
        if (
          streamCompletedSignal &&
          (receivedRpcText || generatedImageUrls.size > 0) &&
          (fullText || generatedImageUrls.size > 0) &&
          !snap?.generating &&
          !snap?.imageGenerating &&
          !taskModeRequested
        ) {
          break
        }
        if (!thinkingText && snap?.thinking && snap.thinking !== thinkingText) {
          thinkingText = snap.thinking
          callbacks.onStatus('thinking', { thinkingText, ...(researchState ? { researchState } : {}) })
        }
        if (snap?.citations?.length) {
          for (const c of snap.citations) {
            citationMap.set(c.url, { title: c.title, url: c.url, domain: extractDomain(c.url) })
          }
          callbacks.onCitations?.([...citationMap.values()])
        }
        if (snap?.tools?.length) {
          toolCalls.length = 0
          for (const t of snap.tools) {
            const norm = normalizeConnectorKey(t.name)
            toolCalls.push({
              id: `gemini-tool-${toolCalls.length}`,
              name: t.name,
              ...(norm === 'djf-mac' || norm === 'djf-GPU' ? { connectorId: norm } : {}),
              status: t.status,
            })
          }
          callbacks.onToolCall?.([...toolCalls])
        }
        if (snap && snap.count > beforeCount && snap.planReady) {
          researchState = { stage: 'plan_ready', canConfirm: true, planSummary: snap.text.slice(0, 500) }
          callbacks.onStatus('plan_ready', { researchState })
          if (snap.text) {
            const delta = computeDelta(fullText, snap.text)
            fullText = snap.text
            if (delta) callbacks.onChunk(delta, fullText, { researchState })
          }
          break
        }
        const hasNewDomText = Boolean(snap && (snap.count > beforeCount || taskModeRequested) && snap.text)
        const snapText = snap?.text || ''
        const domHasMoreThanRpc = hasNewDomText && streamCompletedSignal && snapText.length > fullText.length + 16
        if (
          ((!receivedRpcText || !fullText) && hasNewDomText && snapText !== fullText) ||
          (domHasMoreThanRpc && snapText !== fullText)
        ) {
          tracker.markChunk()
          const delta = computeDelta(fullText, snapText)
          fullText = snapText
          quietTicks = 0
          callbacks.onChunk(delta, fullText, {
            ...(thinkingText ? { thinkingText } : {}),
            ...(researchState ? { researchState } : {}),
            ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
            ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
          })
        } else if ((fullText || generatedImageUrls.size > 0) && !snap?.generating && !snap?.imageGenerating) {
          quietTicks += 1
          // When Task Mode or MCP tool calls are active, intermediate pauses between tool steps can last
          // several seconds even after a StreamGenerate turn finishes — keep a generous settle window.
          const requiredQuietTicks = taskModeRequested
            ? (requestedConnectors.length > 0 ? 36 : 24)
            : streamCompletedSignal
              ? 3
              : requestedConnectors.length > 0
                ? 18
                : 10
          if (quietTicks >= requiredQuietTicks) break
        }
      }

      if (req.signal.aborted) throw new Error('Stopped by user')
      if (stagingInFlight.size > 0) {
        await Promise.allSettled([...stagingInFlight.values()])
      }
      if (generatedImageUrls.size > 0) {
        const stagedMd: string[] = []
        let lastStaged: string | undefined
        for (const imgUrl of generatedImageUrls) {
          const staged = stagedByRawUrl.get(imgUrl) ?? (await stageGeminiImgOnce(imgUrl))
          if (staged && !fullText.includes(staged)) {
            stagedMd.push(`![image](${staged})`)
            lastStaged = staged
          }
        }
        if (stagedMd.length) {
          const addition = `${fullText ? '\n\n' : ''}${stagedMd.join('\n\n')}`
          fullText += addition
          callbacks.onChunk(addition, fullText, {
            ...(thinkingText ? { thinkingText } : {}),
            ...(researchState ? { researchState } : {}),
            ...(lastStaged ? { imageGen: { status: 'done', progress: 100, previewUrl: lastStaged } } : {}),
            ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
            ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
          })
        }
      }
      if (!fullText && !researchState) {
        throw new Error('Gemini response timed out (no new reply detected).')
      }
      if (researchState?.stage === 'researching' && fullText) {
        researchState = { ...researchState, stage: 'completed', sourcesCount: citationMap.size || undefined }
      }

      // Detect any clickable interactive buttons (Task Mode confirmations/approvals, Deep Research plan, choices)
      const interactiveActions = await detectInteractiveButtonsInNativeView(host, viewKey, {
        turnSelectors: GEMINI_TURN_SELECTORS,
        extraContainerSelectors: [
          'deep-research-confirmation-widget',
          '[data-test-id*="confirmation" i]',
          '[data-test-id*="approval" i]',
          '[class*="task-approval" i]',
        ],
      }).catch(() => [])

      const nativeSelections = [
        ...new Set([
          ...pickedHandles,
          ...(req.composerSelections ?? [])
            .filter((s) => s.trigger !== '@' || pickedHandles.length === 0)
            .map((s) => s.label)
            .filter(Boolean),
        ]),
      ]

      const metrics = tracker.finish()
      this.lastMetrics = metrics
      this.lastUpdatedAt = new Date().toISOString()

      return {
        fullText,
        currentUrl: activeUrl,
        ...(extractGeminiConversationId(activeUrl) ? { remoteConversationId: extractGeminiConversationId(activeUrl) } : {}),
        ...(thinkingText ? { thinkingText } : {}),
        ...(researchState ? { researchState } : {}),
        ...(interactiveActions.length ? { interactiveActions } : {}),
        ...(nativeSelections.length ? { nativeSelections } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
        protocolMetrics: metrics,
      }
    } finally {
      await releaseFocusEmulation()
      removeTap?.()
      this.activeStreams = Math.max(0, this.activeStreams - 1)
      this.activeStops.delete(req.characterId)
    }
  }

  async confirmResearch(
    host: NativeWebHost,
    opts: { characterId: string; sessionUrl?: string | null; signal: AbortSignal },
    callbacks: NativeSendCallbacks,
  ): Promise<{ confirmed: boolean; result?: NativeSendResult; error?: string }> {
    const viewKey = this.viewKey(opts.characterId)
    const targetUrl = opts.sessionUrl || GEMINI_APP_URL
    const targetConvId = extractGeminiConversationId(targetUrl)
    // Avoid reloading if the warm view is already on this exact Gemini conversation!
    let currentHref = ''
    try {
      currentHref = (await host.executeInView<string>(viewKey, 'location.href')) || ''
    } catch {
      currentHref = ''
    }
    if (!currentHref || (targetConvId && extractGeminiConversationId(currentHref) !== targetConvId)) {
      await host.ensureView(viewKey, 'gemini', targetUrl)
    }

    await acquireVendorSendSlot('gemini', opts.signal)
    const clicked = await host.executeInView<{
      confirmed: boolean
      error?: string
      beforeCount?: number
      initialPlanText?: string
      hadPanel?: boolean
    }>(
      viewKey,
      `(() => {
        const btns = [...document.querySelectorAll('deep-research-confirmation-widget button, button[aria-label*="Start research" i], button[aria-label*="开始研究"]')];
        const btn = btns.find(b => !/edit|修改|编辑/i.test(b.innerText || b.getAttribute('aria-label') || ''));
        if (!btn) return { confirmed: false, error: 'Could not find the "Start research" button on the Gemini page.' };
        const responses = [...document.querySelectorAll('model-response')];
        const panel = document.querySelector('deep-research-immersive-panel, [data-testid*="deep-research-report" i]');
        const last = panel || responses[responses.length - 1];
        const textNode = last?.querySelector('message-content .markdown, .model-response-text, message-content') || last;
        const beforeCount = responses.length;
        const initialPlanText = (textNode?.innerText || '').trim();
        const hadPanel = Boolean(panel);
        btn.click();
        return { confirmed: true, beforeCount, initialPlanText, hadPanel };
      })()`,
    )
    if (!clicked?.confirmed) {
      return { confirmed: false, error: clicked?.error || 'Failed to confirm the research plan.' }
    }

    const beforeCount = clicked.beforeCount ?? 0
    const initialPlanText = clicked.initialPlanText ?? ''
    const hadPanel = Boolean(clicked.hadPanel)

    const tracker = createMetricsTracker('gemini-deep-research', `${GEMINI_ORIGIN}${GEMINI_STREAM_ENDPOINT}`)
    let fullText = ''
    let activeUrl = targetUrl
    const citationMap = new Map<string, ChatCitation>()
    const deadline = Date.now() + 900_000
    let quietTicks = 0
    let researchStarted = false
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400))
      const snap = await host.executeInView<{
        count: number
        hasPanel: boolean
        text: string
        generating: boolean
        url: string
        citations: Array<{ title: string; url: string }>
      }>(
        viewKey,
        `(() => {
          const panel = document.querySelector('deep-research-immersive-panel, [data-testid*="deep-research-report" i]');
          const responses = [...document.querySelectorAll('model-response')];
          const last = panel || responses[responses.length - 1];
          const textNode = last?.querySelector('message-content .markdown, .model-response-text, message-content') || last;
          const stop = document.querySelector('button[aria-label="Stop response" i], button[aria-label="Stop generating" i], button[aria-label="停止生成"], button[aria-label="停止回答"]');
          const citations = [];
          if (last) {
            for (const a of last.querySelectorAll('a[href^="http"]')) {
              const href = a.href;
              if (href && !href.includes('gemini.google.com')) {
                citations.push({ title: (a.innerText || a.hostname || href).trim().slice(0, 120), url: href });
              }
            }
          }
          return {
            count: responses.length,
            hasPanel: Boolean(panel),
            text: (textNode?.innerText || '').trim(),
            generating: Boolean(stop),
            url: location.href,
            citations: citations.slice(0, 40),
          };
        })()`,
      )
      if (!snap || typeof snap !== 'object') {
        quietTicks += 1
        if (quietTicks >= 2) break
        continue
      }
      if (snap.url && snap.url !== activeUrl) activeUrl = snap.url
      if (
        !researchStarted &&
        ((snap.hasPanel && !hadPanel) ||
          snap.count > beforeCount ||
          snap.generating ||
          (snap.text && snap.text !== initialPlanText && snap.text.length > 20))
      ) {
        researchStarted = true
      }
      if (!researchStarted) continue

      if (snap.citations?.length) {
        for (const c of snap.citations) citationMap.set(c.url, { title: c.title, url: c.url, domain: extractDomain(c.url) })
        callbacks.onCitations?.([...citationMap.values()])
      }
      if (snap.text && snap.text !== fullText && snap.text !== initialPlanText) {
        tracker.markChunk()
        const delta = computeDelta(fullText, snap.text)
        fullText = snap.text
        quietTicks = 0
        callbacks.onChunk(delta, fullText, {
          researchState: { stage: 'researching', canConfirm: false, sourcesCount: citationMap.size || undefined },
          ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
        })
      } else if (fullText && !snap.generating) {
        quietTicks += 1
        if (quietTicks >= 4) break
      }
    }
    const researchState: ChatsResearchState = {
      stage: 'completed',
      canConfirm: false,
      sourcesCount: citationMap.size || undefined,
    }
    return {
      confirmed: true,
      result: {
        fullText,
        currentUrl: activeUrl,
        ...(extractGeminiConversationId(activeUrl) ? { remoteConversationId: extractGeminiConversationId(activeUrl) } : {}),
        researchState,
        ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
        protocolMetrics: tracker.finish(),
      },
    }
  }

  async triggerInteractiveAction(
    host: NativeWebHost,
    opts: {
      characterId: string
      sessionUrl?: string | null
      action: ChatInteractiveAction
      signal: AbortSignal
    },
    callbacks: NativeSendCallbacks,
  ): Promise<{ triggered: boolean; result?: NativeSendResult; error?: string }> {
    if (opts.action.kind === 'confirm_research') {
      const res = await this.confirmResearch(host, opts, callbacks)
      return { triggered: res.confirmed, ...(res.result ? { result: res.result } : {}), ...(res.error ? { error: res.error } : {}) }
    }
    const viewKey = this.viewKey(opts.characterId)
    const targetUrl = opts.sessionUrl || GEMINI_APP_URL
    let currentHref = ''
    try {
      currentHref = (await host.executeInView<string>(viewKey, 'location.href')) || ''
    } catch {
      currentHref = ''
    }
    const targetConvId = extractGeminiConversationId(targetUrl)
    if (!currentHref || (targetConvId && extractGeminiConversationId(currentHref) !== targetConvId)) {
      await host.ensureView(viewKey, 'gemini', targetUrl)
    }

    await acquireVendorSendSlot('gemini', opts.signal)
    const clicked = await clickInteractiveButtonInNativeView(host, viewKey, opts.action.nativeLabel || opts.action.label, {
      turnSelectors: GEMINI_TURN_SELECTORS,
      extraContainerSelectors: ['deep-research-confirmation-widget', '[data-test-id*="confirmation" i]', '[data-test-id*="approval" i]'],
    })
    if (!clicked) {
      return { triggered: false, error: `Button "${opts.action.label}" not found on the Gemini page.` }
    }

    const tracker = createMetricsTracker('gemini-action', `${GEMINI_ORIGIN}${GEMINI_STREAM_ENDPOINT}`)
    let fullText = ''
    let activeUrl = targetUrl
    const deadline = Date.now() + 300_000
    let quietTicks = 0
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300))
      const snap = await host
        .executeInView<{ text: string; generating: boolean; url: string }>(
          viewKey,
          `(() => {
            const isVis = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
            const responses = [...document.querySelectorAll('model-response')];
            const last = responses[responses.length - 1];
            const md = last?.querySelector('message-content .markdown, .model-response-text, message-content') || last;
            const stop = document.querySelector('button[aria-label="Stop response" i], button[aria-label="Stop generating" i], button[aria-label="停止生成"], button[aria-label="停止回答"]');
            return { text: (md?.innerText || '').trim(), generating: Boolean(isVis(stop)), url: location.href };
          })()`,
        )
        .catch(() => null)
      if (!snap) {
        quietTicks += 1
        if (quietTicks >= 4) break
        continue
      }
      if (snap.url) activeUrl = snap.url
      if (snap.text && snap.text !== fullText) {
        tracker.markChunk()
        const delta = computeDelta(fullText, snap.text)
        fullText = snap.text
        quietTicks = 0
        callbacks.onChunk(delta, fullText)
      } else if (fullText && !snap.generating) {
        quietTicks += 1
        if (quietTicks >= 4) break
      }
    }

    const nextActions = await detectInteractiveButtonsInNativeView(host, viewKey, {
      turnSelectors: GEMINI_TURN_SELECTORS,
    }).catch(() => [])

    return {
      triggered: true,
      result: {
        fullText,
        currentUrl: activeUrl,
        ...(extractGeminiConversationId(activeUrl) ? { remoteConversationId: extractGeminiConversationId(activeUrl) } : {}),
        ...(nextActions.length ? { interactiveActions: nextActions } : {}),
        protocolMetrics: tracker.finish(),
      },
    }
  }

  async stop(
    host: NativeWebHost,
    opts: { characterId: string; sessionUrl?: string | null; remoteConversationId?: string },
  ): Promise<void> {
    const fn = this.activeStops.get(opts.characterId)
    if (fn) {
      await fn().catch(() => {})
      return
    }
    const viewKey = this.viewKey(opts.characterId)
    await host
      .executeInView(
        viewKey,
        `(() => {
          const btn = document.querySelector('button[aria-label="Stop response" i], button[aria-label="Stop generating" i], button[aria-label="停止生成"], button[aria-label="停止回答"]');
          btn?.click();
        })()`,
      )
      .catch(() => {})
  }

  getProtocolDiagnostics(host: NativeWebHost | null): NativeProtocolDiagnostics {
    return {
      providerId: 'gemini',
      transport: 'native_webview',
      available: Boolean(host?.isAvailable()),
      ...(this.lastMetrics ? { lastMetrics: this.lastMetrics } : {}),
      ...(this.lastUpdatedAt ? { lastUpdatedAt: this.lastUpdatedAt } : {}),
      activeStreams: this.activeStreams,
    }
  }
}
