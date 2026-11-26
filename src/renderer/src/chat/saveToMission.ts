import { api } from '../api'
import { interfaceLanguage, translate as uiText } from '../i18n'
import { emitAmbientFeedback } from './ambientFeedback'
import { MISSION_TARGET_BLOCK_KEY, MISSION_TARGET_JUMP_EVENT, MISSION_TARGET_JUMP_KEY } from './MessageVisualCard'
import { sliceUtf16Safe } from './utf16Safe'

let missionSaveTail: Promise<unknown> = Promise.resolve()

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
  const encoded = sliceUtf16Safe(whitespaceEncoded, 0, 2048)
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\\/g, '%5C')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/\[/g, '%5B')
    .replace(/\]/g, '%5D')
  return /^https?:\/\/[^\s()<>[\]\\]+$/i.test(encoded) ? encoded : null
}

function formatMissionUrlMeta(rawUrl: string | undefined, isZh: boolean): string {
  if (typeof rawUrl !== 'string') return ''
  const collapsed = collapseSingleLine(rawUrl)
  if (!collapsed) return ''
  const safeHttp = sanitizeMissionHttpUrl(rawUrl)
  if (safeHttp) {
    return isZh ? ` · [原文链接](${safeHttp})` : ` · [Original](${safeHttp})`
  }
  // Degrade non-http(s) protocols (file://, javascript:, data:, etc.) to inert escaped plain text without clickable Markdown links
  const inertText = escapeMissionInlineText(collapsed, 240).replace(/:\/\//g, ':\\/\\/')
  return inertText ? (isZh ? ` · 原始标识：${inertText}` : ` · Raw ref: ${inertText}`) : ''
}

function sanitizeAnchorCode(raw: string): string {
  return sliceUtf16Safe(collapseSingleLine(raw).replace(/[`*\\[\]]+/g, ''), 0, 160)
}

function formatBlockquote(snippet: string): string {
  return snippet
    .split(/\r\n|\r|\n/)
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
}

export type SaveChatSnippetToMissionOptions = {
  sourceTitle: string
  authorName: string
  text: string
  conversation?: string
  messageId?: string
  url?: string
}

/** Decoupled Bots -> Mission helper: appends a formatted blockquote + time/source anchor into Mission's Today Daily Brief via Core API. */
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

      let targetPageId = ''
      try {
        const pages = await api.call<Array<{ id: string; title?: string; trashedAt?: number; database?: unknown }>>(
          'notebook.call',
          { method: 'page.list', params: {} },
        )
        const today = Array.isArray(pages)
          ? pages.find((p) => !p.trashedAt && !p.database && typeof p.title === 'string' && p.title.includes(stamp))
          : undefined
        if (today?.id) targetPageId = today.id
      } catch {
        /* create fresh page below */
      }

      if (!targetPageId) {
        const created = await api.call<{ id: string }>('notebook.call', {
          method: 'page.create',
          params: { title: `${stamp} · 今日手记`, color: 'white', icon: 'icon:Sun:yellow' },
        })
        targetPageId = created.id
      }

      const scopeBadge = opts.conversation?.startsWith('channel:')
        ? isZh
          ? '情报频道 · '
          : 'Channel · '
        : opts.conversation?.startsWith('group:')
          ? isZh
            ? '群组研讨 · '
            : 'Group · '
          : opts.conversation?.startsWith('employee:')
            ? isZh
              ? '私聊对话 · '
              : 'Direct · '
            : ''
      const safeConv = opts.conversation ? sanitizeAnchorCode(opts.conversation) : ''
      const safeMsgId = opts.messageId ? sanitizeAnchorCode(opts.messageId) : ''
      const anchorMeta = safeConv && safeMsgId ? ` · \`${safeConv}#${safeMsgId}\`` : ''
      const urlMeta = formatMissionUrlMeta(opts.url, isZh)
      const provenanceLine = isZh
        ? `*摘录于 ${stamp} ${time} · 来源：${scopeBadge}${safeSourceTitle}（${safeAuthorName}）${anchorMeta}${urlMeta}*`
        : `*Captured ${stamp} ${time} · Source: ${scopeBadge}${safeSourceTitle} (${safeAuthorName})${anchorMeta}${urlMeta}*`

      const markdown = `### ${safeSourceTitle} · ${safeAuthorName}\n\n${formatBlockquote(snippet)}\n\n${provenanceLine}`
      await api.call('notebook.call', {
        method: 'page.write-markdown',
        params: { pageId: targetPageId, mode: 'append', markdown },
      })

      emitAmbientFeedback({
        source: 'mission',
        icon: 'notebook',
        tone: 'success',
        label: uiText('Saved to Mission Today'),
        detail: plainSourceTitle,
        action: {
          label: uiText('Open in Mission'),
          onClick: () => {
            try {
              sessionStorage.removeItem(MISSION_TARGET_BLOCK_KEY)
              sessionStorage.setItem(MISSION_TARGET_JUMP_KEY, targetPageId)
            } catch {}
            void api
              .call('view.open', { kind: 'plan' })
              .then(() => {
                window.dispatchEvent(new CustomEvent(MISSION_TARGET_JUMP_EVENT, { detail: { pageId: targetPageId } }))
              })
              .catch(() => {})
          },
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
