import { translate as uiText } from '../../i18n'

export type ChatErrorClassification = {
  isDisconnect: boolean
  isAuth: boolean
  isChallenge: boolean
  isTimeoutOrIncomplete: boolean
  isTransient: boolean
}

const DISCONNECT_RE =
  /Chrome (?:中继未连接|中继连接已断开|Extension disconnected|relay (?:disconnected|not connected|unavailable))|CHATS_RELAY_OFFLINE|WebSocket (?:connection )?error/i
const CHALLENGE_RE =
  /NATIVE_CHALLENGE_REQUIRED|challenge_required|challenge_blocked|安全验证|人机验证|Cloudflare|Turnstile|CAPTCHA/i
const AUTH_RE =
  /未登录|login_required|unauthenticated|sign[- ]?in|需先.*登录|请先.*登录|登录会话已过期|NATIVE_AUTH_REQUIRED|NATIVE_LOGIN_REQUIRED|NATIVE_CHALLENGE_REQUIRED|challenge_required|challenge_blocked|安全验证|人机验证|Cloudflare|BOT_SESSION_LOGIN_REQUIRED|客户端授权|authentication required/i
const TIMEOUT_INCOMPLETE_RE =
  /响应超时|深度研究超时|尚未返回完整回复|尚未返回回复或独立会话链接|response timed out|did not detect message submission|did not start generating|timed out|CHROME_RELAY_TIMEOUT|Delivery was not confirmed|Another message was sent before a reply could be matched|Interrupted by Core restart|Session could not be resumed|Bot reply stream could not be resumed|网页仍保留这条草稿|服务器已达负载上限|input is not ready|send button/i

export function classifyChatError(rawError: string | undefined): ChatErrorClassification {
  if (!rawError) {
    return {
      isDisconnect: false,
      isAuth: false,
      isChallenge: false,
      isTimeoutOrIncomplete: false,
      isTransient: false,
    }
  }
  const isDisconnect = DISCONNECT_RE.test(rawError)
  const isChallenge = CHALLENGE_RE.test(rawError)
  const isAuth = isChallenge || AUTH_RE.test(rawError)
  const isTimeoutOrIncomplete = TIMEOUT_INCOMPLETE_RE.test(rawError)
  return {
    isDisconnect,
    isAuth,
    isChallenge,
    isTimeoutOrIncomplete,
    isTransient: isDisconnect || isAuth || isTimeoutOrIncomplete,
  }
}

export function isErrorAutoRecovered(params: {
  rawError?: string
  hasBody: boolean
  status?: string
  connected: boolean
  providerReady?: boolean
  hasLaterDone: boolean
}): boolean {
  const { rawError, hasBody, status, connected, providerReady, hasLaterDone } = params
  if (!rawError) return true
  if (status === 'done') return true

  const cls = classifyChatError(rawError)
  // Connection restored -> never keep showing old disconnect errors
  if (cls.isDisconnect && connected) return true
  // Account signed in / verification passed -> never keep showing old sign-in / challenge errors
  if (cls.isAuth && providerReady) return true
  // Round already received a real answer and a subsequent turn succeeded -> stale incomplete notice
  if (hasBody && hasLaterDone) return true
  // A newer turn in the same chat succeeded cleanly -> any earlier transient error is recovered history
  if (hasLaterDone && cls.isTransient) return true

  return false
}

export function formatLocalizedChatError(
  rawError: string | undefined,
  isZh: boolean,
  providerLabel?: string,
): string {
  if (!rawError) return ''
  const cleaned = rawError
    .replace(
      /^(?:NATIVE_CHALLENGE_REQUIRED|NATIVE_AUTH_REQUIRED|NATIVE_LOGIN_REQUIRED|NATIVE_BOT_UNCERTAIN|CHALLENGE_REQUIRED|AUTH_REQUIRED|CHROME_RELAY_TIMEOUT|CHATS_RELAY_OFFLINE)\s*:\s*/i,
      '',
    )
    .trim()
  if (!cleaned) return ''

  const target = providerLabel || (isZh ? '该 AI 平台' : 'This AI provider')
  const cls = classifyChatError(cleaned)

  if (cls.isChallenge) {
    return isZh
      ? `${target} 需要完成安全验证，请打开应用内网页端验证后重试。`
      : `${target} requires security verification. Open Web View to verify and retry.`
  }
  if (cls.isAuth) {
    return isZh
      ? `${target} 尚未登录或登录态已过期，请先登录后重试。`
      : `Sign in to ${target} first, then try again.`
  }
  if (cls.isDisconnect) {
    return isZh
      ? 'Chrome 中继未连接，请重新连接扩展或使用应用内网页端。'
      : 'Chrome relay is disconnected. Reconnect the extension or use in-app Web View.'
  }
  if (/网页已显示本条消息.*尚未返回回复|重连后仍未返回回复/.test(cleaned)) {
    return isZh
      ? `${target} 已收到消息，但暂未返回回复，可查看原网页或重试。`
      : `${target} received the message, but no reply came back yet. Check the web chat or retry.`
  }
  if (/已收到消息，但尚未返回完整回复/.test(cleaned)) {
    return isZh
      ? `${target} 已收到消息，但回复未完整返回，可查看原网页或重试。`
      : `${target} received the message, but the reply did not finish. Open the web chat or retry.`
  }
  if (/深度研究超时/.test(cleaned)) {
    return isZh
      ? `${target} 深度研究超时，请查看对应网页会话。`
      : `${target} Deep Research timed out. Check the web conversation.`
  }
  if (/响应超时|response timed out|did not detect message submission|did not start generating/i.test(cleaned)) {
    return isZh
      ? `${target} 响应超时（未检测到新回复），请重试。`
      : `${target} timed out before replying. Please try again.`
  }
  if (/Interrupted by Core restart/i.test(cleaned)) {
    return isZh ? '因应用重启中断，可点击重试继续。' : 'Interrupted by app restart. Retry to continue.'
  }
  if (/Another message was sent before a reply could be matched/i.test(cleaned)) {
    return isZh ? '回复返回前已发送了新消息。' : 'Another message was sent before this reply arrived.'
  }
  if (/Delivery was not confirmed/i.test(cleaned)) {
    return isZh ? '未确认消息是否送达，请查看会话或重试。' : 'Delivery was not confirmed. Check the conversation or retry.'
  }
  if (/Session could not be resumed|Bot reply stream could not be resumed/i.test(cleaned)) {
    return isZh ? '会话状态中断，请点击重试。' : 'Session could not be resumed. Please retry.'
  }
  if (/网页仍保留这条草稿/.test(cleaned)) {
    return isZh
      ? '消息仍停留在网页草稿中，尚未确认发送，请查看原会话。'
      : 'Message remained in the web draft box and was not confirmed. Check the web chat.'
  }
  if (/服务器已达负载上限/.test(cleaned)) {
    return isZh
      ? `${target} 服务器暂时繁忙，请稍后再试。`
      : `${target} servers are temporarily overloaded. Please try again shortly.`
  }
  if (/input is not ready|input verification failed|send button|did not trigger submission/i.test(cleaned)) {
    return isZh
      ? `${target} 输入框暂未就绪，请重试或打开网页端查看。`
      : `${target} composer was not ready. Try again or check Web View.`
  }
  if (/Chrome relay timed out/i.test(cleaned)) {
    return isZh ? '与浏览器扩展通信超时，请重试。' : 'Browser extension request timed out. Please try again.'
  }
  if (/Stopped by user/i.test(cleaned)) {
    return isZh ? '已停止生成' : 'Generation stopped'
  }

  const translated = uiText(cleaned)
  if (translated !== cleaned) return translated

  if (!isZh && /[\u4e00-\u9fa5]/.test(cleaned)) {
    // Strip known Chinese prefixes cleanly rather than leaking raw Chinese prose into English UI
    if (/未检测到.*模型/.test(cleaned)) return `${target} model switcher was not found on the page.`
    if (/暂未检测到文件上传/.test(cleaned)) return `${target} file upload input was not found on the page.`
    return `${target} could not complete this request. Please retry or check Web View.`
  }
  return cleaned
}

const DISMISSED_ERRORS_KEY = 'aexus.chats.dismissed-errors.v1'
const MAX_DISMISSED_ERRORS = 240

export function loadDismissedErrorKeys(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_ERRORS_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((v): v is string => typeof v === 'string'))
    }
  } catch {
    // ignore storage errors
  }
  return new Set()
}

export function persistDismissedErrorKeys(keys: Set<string>): void {
  try {
    const list = [...keys].slice(-MAX_DISMISSED_ERRORS)
    localStorage.setItem(DISMISSED_ERRORS_KEY, JSON.stringify(list))
  } catch {
    // ignore storage errors
  }
}
