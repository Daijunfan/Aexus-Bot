import type { ChannelPost } from '../../../shared/channels'
import { employeeReady, type Store, type StoredSession } from '../../../shared/types'
import { formatHubEntityUri, type HubEntityRef } from '../../../shared/hub-entity'
import { api } from '../api'
import { interfaceLanguage } from '../i18n'
import { closeHubQuickPeek, recordHubHistoryLocation } from '../navigation/hubActivityStore'
import { emitAmbientFeedback } from './ambientFeedback'
import { sliceUtf16Safe } from './utf16Safe'

const LAST_HUB_BOT_KEY = 'aexus.hub.lastAskBotId'

export function pickPreferredHubBot(
  sessions: readonly StoredSession[] | undefined,
  preferredId?: string,
): StoredSession | undefined {
  if (!Array.isArray(sessions) || sessions.length === 0) return undefined
  const ready = sessions.filter((s) => !s.deleting && employeeReady(s))
  if (preferredId) {
    const explicit = ready.find((s) => s.id === preferredId)
    if (explicit) return explicit
  }
  try {
    const lastId = localStorage.getItem(LAST_HUB_BOT_KEY)
    if (lastId) {
      const remembered = ready.find((s) => s.id === lastId)
      if (remembered) return remembered
    }
  } catch {}
  return ready.find((s) => s.managementRole === 'secretary') ?? ready[0]
}

export type AskBotWithContextInput = {
  title?: string
  text: string
  url?: string
  sourceRef?: HubEntityRef
  channelPost?: Pick<ChannelPost, 'id' | 'channelId' | 'saved' | 'bodyTruncated' | 'title' | 'body' | 'url'>
  onChannelPostSaved?: (post: ChannelPost) => void
  preferredEmployeeId?: string
  sessions?: readonly StoredSession[]
  origin?: {
    label: string
    onReturn?: () => void
  }
  prepareReply?: (
    targetConversation: string,
    reply: { conversation: string; id: string; text: string; images?: number },
    sendImmediately?: boolean,
  ) => void | Promise<unknown>
}

/**
 * 1-click "Ask Bot with Context" bridge across Channels, Quotes, Library, and Quick Peek.
 * Enforces `ARCHITECTURE.md:291` safety rule: idempotently saves unsaved channel posts
 * via `channel.save` before attaching to a native Bot conversation.
 */
export async function askBotWithContext(input: AskBotWithContextInput): Promise<boolean> {
  const isZh = interfaceLanguage() === 'zh-CN'
  let sessions = input.sessions
  if (!sessions || sessions.length === 0) {
    const store = await api.call<Store>('session.list').catch(() => null)
    sessions = store?.sessions ?? []
  }
  const targetBot = pickPreferredHubBot(sessions, input.preferredEmployeeId)
  if (!targetBot) {
    emitAmbientFeedback({
      source: 'error',
      tone: 'error',
      icon: 'warning',
      label: isZh ? '暂无就绪的 Bot，请先创建或启动一个 Bot' : 'No ready Bot available yet',
    })
    return false
  }

  try {
    localStorage.setItem(LAST_HUB_BOT_KEY, targetBot.id)
  } catch {}

  let fullText = input.text.trim()
  let postId = input.channelPost?.id
  let channelId = input.channelPost?.channelId

  if (input.channelPost) {
    let resolvedPost: ChannelPost | null = null
    const canPrepareReply = Boolean(input.prepareReply && channelId && postId)
    if (!canPrepareReply && !input.channelPost.saved) {
      const saveRes = await api
        .call<ChannelPost | { id: string; saved: false; expired: true }>('channel.save', {
          id: input.channelPost.id,
          saved: true,
        })
        .catch(() => null)
      if (saveRes && !('expired' in saveRes)) {
        resolvedPost = saveRes
        input.onChannelPostSaved?.(saveRes)
      }
    }
    if (!resolvedPost && input.channelPost.bodyTruncated) {
      resolvedPost = await api.call<ChannelPost>('channel.post', { id: input.channelPost.id }).catch(() => null)
    }
    if (resolvedPost) {
      fullText =
        [resolvedPost.title, resolvedPost.body, resolvedPost.url].filter(Boolean).join('\n\n').trim() || fullText
      postId = resolvedPost.id
      channelId = resolvedPost.channelId
    }
  }

  const MAX_CONTEXT_UNITS = 12_000
  const refUri = input.sourceRef ? sliceUtf16Safe(formatHubEntityUri(input.sourceRef), 0, 2_048) : ''
  const safeUrl = input.url && !fullText.includes(input.url) ? sliceUtf16Safe(input.url.trim(), 0, 2_048) : ''
  const safeTitle = input.title && !fullText.startsWith(input.title) ? sliceUtf16Safe(input.title.trim(), 0, 500) : ''
  const reservedUnits =
    (safeTitle ? safeTitle.length + 2 : 0) +
    (safeUrl ? safeUrl.length + 2 : 0) +
    (refUri ? refUri.length + 2 : 0)
  const bodyBudget = Math.max(256, MAX_CONTEXT_UNITS - reservedUnits)
  const clippedBody =
    fullText.length > bodyBudget
      ? sliceUtf16Safe(fullText, 0, bodyBudget - 1).trimEnd() + '…'
      : sliceUtf16Safe(fullText, 0, bodyBudget)
  const contextText = [safeTitle, clippedBody, safeUrl, refUri].filter(Boolean).join('\n\n')

  closeHubQuickPeek()

  if (input.prepareReply && channelId && postId) {
    await Promise.resolve(
      input.prepareReply(
        `employee:${targetBot.id}`,
        {
          conversation: `channel:${channelId}`,
          id: postId,
          text: contextText,
        },
        false,
      ),
    )
  } else {
    try {
      const draftKey = `employee:${targetBot.id}`
      const promptPrefix = isZh
        ? `请提炼以下内容的核心论点、关键事实与待核查点：\n\n> ${contextText.replace(/\n/g, '\n> ')}\n\n`
        : `Summarize the key arguments, facts, and open questions from this context:\n\n> ${contextText.replace(/\n/g, '\n> ')}\n\n`
      await api.call('messenger.draft', { conversation: draftKey, text: promptPrefix }).catch(() => {})
    } catch {}
    await api.call('view.open', { kind: 'messages', employee: targetBot.id })
  }

  recordHubHistoryLocation({
    kind: 'chat',
    conversation: `employee:${targetBot.id}`,
    title: targetBot.title,
  })

  emitAmbientFeedback({
    icon: 'comment-discussion',
    tone: 'accent',
    label: isZh ? `已带入「${targetBot.title}」准备研判` : `Loaded into ${targetBot.title}`,
    ...(input.origin?.onReturn
      ? {
          durationMs: 6500,
          action: {
            label: isZh ? `← 返回 ${input.origin.label}` : `← Back to ${input.origin.label}`,
            onClick: input.origin.onReturn,
          },
        }
      : {}),
  })
  return true
}
