import { formatHubEntityUri, hubEntitySummaryLabel, type HubEntityRef } from '../../../shared/hub-entity'
import { api } from '../api'
import { interfaceLanguage, translate as uiText } from '../i18n'
import { recordHubHistoryLocation } from '../navigation/hubActivityStore'
import { primeHubEntityPreview } from '../navigation/hubRouter'
import { emitAmbientFeedback } from './ambientFeedback'
import { sliceUtf16Safe } from './utf16Safe'

const MISSION_TARGET_JUMP_KEY = 'aexus.missionTargetPageId'
const MISSION_TARGET_BLOCK_KEY = 'aexus.missionTargetBlockId'
const MISSION_TARGET_JUMP_EVENT = 'aexus:jump-mission-page'

let missionSaveTail: Promise<unknown> = Promise.resolve()
let cachedTodayEntry: { stamp: string; pageId: string } | null = null

function enqueueMissionSave<T>(task: () => Promise<T>): Promise<T> {
  const next = missionSaveTail.catch(() => {}).then(task)
  missionSaveTail = next.catch(() => {})
  return next
}

function todayStamp(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function clockStamp(): string {
  const d = new Date()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function collapseSingleLine(raw: string): string {
  return raw.replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

export function escapeMissionInlineText(raw: string, maxUnits = 180): string {
  const collapsed = sliceUtf16Safe(collapseSingleLine(raw), 0, maxUnits)
  return collapsed.replace(/[\\[\]*_`<>()]/g, '\\$&')
}

export function sanitizeMissionHttpUrl(raw?: string): string | null {
  if (typeof raw !== 'string') return null
  const stripped = raw.replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim()
  if (!stripped || !/^https?:\/\//i.test(stripped)) return null
  const whitespaceEncoded = stripped.replace(/\s+/g, '%20')
  let parsed: URL
  try {
    parsed = new URL(whitespaceEncoded)
  } catch {
    return null
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return null
  }
  if (parsed.username || parsed.password) return null
  const origin = parsed.origin
  if (!origin || origin === 'null' || origin.length > 512) return null
  const escapedSuffix = (parsed.pathname + parsed.search + parsed.hash)
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\\/g, '%5C')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/\[/g, '%5B')
    .replace(/\]/g, '%5D')
  const suffixBudget = Math.max(0, 2048 - origin.length)
  const clippedSuffix = sliceUtf16Safe(escapedSuffix, 0, suffixBudget).replace(/%[0-9a-fA-F]?$/, '')
  const encoded = origin + clippedSuffix
  try {
    const verify = new URL(encoded)
    if (verify.origin !== origin) return null
  } catch {
    return null
  }
  return /^https?:\/\/(?:\[[0-9a-f:.]+\](?::\d+)?|[^\s/?#()<>[\]\\]+)(?:[/?#][^\s()<>[\]\\]*)?$/i.test(encoded)
    ? encoded
    : null
}

function formatMissionUrlMeta(rawUrl: string | undefined, isZh: boolean): string {
  if (typeof rawUrl !== 'string') return ''
  const collapsed = collapseSingleLine(rawUrl)
  if (!collapsed) return ''
  const safeHttp = sanitizeMissionHttpUrl(rawUrl)
  if (safeHttp) {
    return isZh ? ` · [原文链接](${safeHttp})` : ` · [Original](${safeHttp})`
  }
  const inertText = escapeMissionInlineText(collapsed, 240).replace(/:\/\//g, ':\\/\\/')
  return inertText ? (isZh ? ` · 原始标识：${inertText}` : ` · Raw ref: ${inertText}`) : ''
}

function formatBlockquote(snippet: string): string {
  return snippet
    .split(/\r\n|\r|\n/)
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
}

async function resolveOrCreateTodayPageId(stamp: string, isZh: boolean): Promise<string> {
  let targetPageId = ''
  try {
    const pages = await api.call<Array<{ id: string; title?: string; trashedAt?: number; database?: unknown }>>(
      'notebook.call',
      { method: 'page.list', params: {} },
    )
    if (Array.isArray(pages)) {
      if (cachedTodayEntry && cachedTodayEntry.stamp === stamp && cachedTodayEntry.pageId) {
        const verified = pages.find((p) => p.id === cachedTodayEntry!.pageId && !p.trashedAt && !p.database)
        if (verified?.id) targetPageId = verified.id
      }
      if (!targetPageId) {
        const today = pages.find(
          (p) => !p.trashedAt && !p.database && typeof p.title === 'string' && p.title.includes(stamp),
        )
        if (today?.id) targetPageId = today.id
      }
    }
  } catch {
    /* create fresh page below */
  }

  if (!targetPageId) {
    const created = await api.call<{ id: string }>('notebook.call', {
      method: 'page.create',
      params: {
        title: isZh ? `${stamp} · 今日情报手记` : `${stamp} · Daily Intelligence Brief`,
        color: 'white',
        icon: 'icon:Sun:yellow',
      },
    })
    targetPageId = created.id
  }
  cachedTodayEntry = { stamp, pageId: targetPageId }
  return targetPageId
}

async function appendMarkdownWithRetry(
  targetPageId: string | undefined,
  stamp: string,
  isZh: boolean,
  markdown: string,
): Promise<string> {
  if (targetPageId && targetPageId !== 'today') {
    await api.call('notebook.call', {
      method: 'page.write-markdown',
      params: { pageId: targetPageId, mode: 'append', markdown },
    })
    return targetPageId
  }
  let pageId = await resolveOrCreateTodayPageId(stamp, isZh)
  try {
    await api.call('notebook.call', {
      method: 'page.write-markdown',
      params: { pageId, mode: 'append', markdown },
    })
    return pageId
  } catch {
    cachedTodayEntry = null
    pageId = await resolveOrCreateTodayPageId(stamp, isZh)
    await api.call('notebook.call', {
      method: 'page.write-markdown',
      params: { pageId, mode: 'append', markdown },
    })
    return pageId
  }
}

function openMissionPageFromToast(targetPageId: string, pageTitle?: string): void {
  try {
    sessionStorage.removeItem(MISSION_TARGET_BLOCK_KEY)
    sessionStorage.removeItem('aexus.missionTargetScheduleId')
    sessionStorage.removeItem('aexus.missionTargetMissionId')
    sessionStorage.setItem(MISSION_TARGET_JUMP_KEY, targetPageId)
  } catch {}
  void api
    .call('view.open', { kind: 'plan' })
    .then(() => {
      window.dispatchEvent(new CustomEvent(MISSION_TARGET_JUMP_EVENT, { detail: { pageId: targetPageId } }))
      recordHubHistoryLocation({ kind: 'mission', pageId: targetPageId, title: pageTitle })
    })
    .catch(() => {})
}

export type SaveChatSnippetToMissionOptions = {
  sourceTitle: string
  authorName: string
  text: string
  conversation?: string
  messageId?: string
  url?: string
  targetPageId?: string
}

export type PushEntityToMissionOptions = {
  title: string
  authorName?: string
  snippet: string
  note?: string
  sourceRef: HubEntityRef
  externalUrl?: string
  targetPageId?: 'today' | string
}

/**
 * Unified cross-view -> Mission bridge (usable from Bots, Channels, Library Reader/Cards, and Quick Peek).
 * Embeds a clickable `aexus://` provenance link so Mission renders an interactive back-jump anchor.
 */
export async function pushEntityToMission(opts: PushEntityToMissionOptions): Promise<string> {
  try {
    const snippet = sliceUtf16Safe(opts.snippet.trim(), 0, 19_500)
    if (!snippet) throw Error('Empty snippet')

    return await enqueueMissionSave(async () => {
      const isZh = interfaceLanguage() === 'zh-CN'
      const stamp = todayStamp()
      const time = clockStamp()
      const plainTitle = sliceUtf16Safe(
        collapseSingleLine(opts.title) || hubEntitySummaryLabel(opts.sourceRef, isZh),
        0,
        180,
      )
      const safeTitle = escapeMissionInlineText(plainTitle, 180)
      const plainAuthor = opts.authorName ? sliceUtf16Safe(collapseSingleLine(opts.authorName), 0, 120) : ''
      const safeAuthor = plainAuthor ? escapeMissionInlineText(plainAuthor, 120) : ''

      const enrichedRef: HubEntityRef = {
        ...opts.sourceRef,
        title: opts.sourceRef.title || plainTitle,
      }
      primeHubEntityPreview(enrichedRef, {
        title: plainTitle,
        authorName: plainAuthor || undefined,
        excerpt: sliceUtf16Safe(collapseSingleLine(snippet), 0, 360),
        body: sliceUtf16Safe(snippet, 0, 4000),
        url: sanitizeMissionHttpUrl(opts.externalUrl) ?? undefined,
      })

      const provenanceUri = formatHubEntityUri(enrichedRef)
      const refLabel = escapeMissionInlineText(hubEntitySummaryLabel(enrichedRef, isZh), 120)
      const urlMeta = formatMissionUrlMeta(opts.externalUrl, isZh)
      const provenanceLine = isZh
        ? `*摘录于 ${stamp} ${time} · 溯源：[↗ ${refLabel}](${provenanceUri})${urlMeta}*`
        : `*Captured ${stamp} ${time} · Source: [↗ ${refLabel}](${provenanceUri})${urlMeta}*`

      const heading = safeAuthor ? `### ${safeTitle} · ${safeAuthor}` : `### ${safeTitle}`
      const noteBlock = opts.note?.trim() ? `\n\n${sliceUtf16Safe(opts.note.trim(), 0, 4000)}` : ''
      const markdown = `${heading}\n\n${formatBlockquote(snippet)}${noteBlock}\n\n${provenanceLine}`

      const targetPageId = await appendMarkdownWithRetry(opts.targetPageId, stamp, isZh, markdown)

      emitAmbientFeedback({
        source: 'mission',
        icon: 'notebook',
        tone: 'success',
        label: uiText('Saved to Mission Today'),
        detail: plainTitle,
        action: {
          label: uiText('Open in Mission'),
          onClick: () => openMissionPageFromToast(targetPageId, plainTitle),
        },
      })
      return targetPageId
    })
  } catch (error) {
    emitAmbientFeedback({
      source: 'error',
      dedupeKey: 'mission-save-error',
      tone: 'error',
      icon: 'warning',
      label: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

/** Decoupled Bots -> Mission helper: appends a formatted blockquote + clickable `aexus://` provenance anchor into Mission's Today Daily Brief via Core API. */
export async function saveChatSnippetToMission(opts: SaveChatSnippetToMissionOptions): Promise<string> {
  try {
    const snippet = sliceUtf16Safe(opts.text.trim(), 0, 19_500)
    if (!snippet) throw Error('Empty message')

    return await enqueueMissionSave(async () => {
      const isZh = interfaceLanguage() === 'zh-CN'
      const stamp = todayStamp()
      const time = clockStamp()
      const plainSourceTitle = sliceUtf16Safe(
        collapseSingleLine(opts.sourceTitle) || (isZh ? '对话摘录' : 'Conversation'),
        0,
        180,
      )
      const plainAuthorName = sliceUtf16Safe(
        collapseSingleLine(opts.authorName) || (isZh ? '参与者' : 'Participant'),
        0,
        120,
      )
      const safeSourceTitle = escapeMissionInlineText(plainSourceTitle, 180)
      const safeAuthorName = escapeMissionInlineText(plainAuthorName, 120)

      const scopeBadge = opts.conversation?.startsWith('channel:')
        ? isZh
          ? '情报频道 · '
          : 'Channel · '
        : opts.conversation?.startsWith('group:')
          ? isZh
            ? '协作组 · '
            : 'Group · '
          : opts.conversation?.startsWith('employee:')
            ? isZh
              ? 'Bot 对话 · '
              : 'Bot Chat · '
            : ''

      let anchorMeta = ''
      if (opts.conversation) {
        const chatRef: HubEntityRef = {
          kind: 'chat',
          conversation: opts.conversation,
          ...(opts.messageId ? { messageId: opts.messageId } : {}),
          quote: sliceUtf16Safe(collapseSingleLine(snippet), 0, 200),
          title: plainSourceTitle,
        }
        primeHubEntityPreview(chatRef, {
          title: plainSourceTitle,
          authorName: plainAuthorName,
          excerpt: sliceUtf16Safe(collapseSingleLine(snippet), 0, 360),
          body: sliceUtf16Safe(snippet, 0, 4000),
          url: sanitizeMissionHttpUrl(opts.url) ?? undefined,
        })
        const uri = formatHubEntityUri(chatRef)
        const linkLabel = escapeMissionInlineText(`${scopeBadge}${plainSourceTitle}`, 120)
        anchorMeta = isZh ? `[↗ 回到原处：${linkLabel}](${uri})` : `[↗ Jump to ${linkLabel}](${uri})`
      } else {
        anchorMeta = `${scopeBadge}${safeSourceTitle}（${safeAuthorName}）`
      }

      const urlMeta = formatMissionUrlMeta(opts.url, isZh)
      const provenanceLine = isZh
        ? `*摘录于 ${stamp} ${time} · 来源：${anchorMeta}（${safeAuthorName}）${urlMeta}*`
        : `*Captured ${stamp} ${time} · Source: ${anchorMeta} (${safeAuthorName})${urlMeta}*`

      const markdown = `### ${safeSourceTitle} · ${safeAuthorName}\n\n${formatBlockquote(snippet)}\n\n${provenanceLine}`
      const targetPageId = await appendMarkdownWithRetry(opts.targetPageId, stamp, isZh, markdown)

      emitAmbientFeedback({
        source: 'mission',
        icon: 'notebook',
        tone: 'success',
        label: uiText('Saved to Mission Today'),
        detail: plainSourceTitle,
        action: {
          label: uiText('Open in Mission'),
          onClick: () => openMissionPageFromToast(targetPageId, plainSourceTitle),
        },
      })
      return targetPageId
    })
  } catch (error) {
    emitAmbientFeedback({
      source: 'error',
      dedupeKey: 'mission-save-error',
      tone: 'error',
      icon: 'warning',
      label: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}
