import { memo } from 'react'
import type { ChatCharacter, ChatCharacterSummary, ChatProviderView, ChatStatusSnapshot } from '../../../../shared/chats'
import { getProviderProfile, getProviderShortLabel, isNativeWebAiProvider } from '../../../../shared/chats-capabilities'
import { api } from '../../api'
import { Icon } from '../Icon'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'

export const WebAiEmptyHero = memo(function WebAiEmptyHero({
  summary,
  character,
  providerView,
  nativeAuthEntry,
  displayModel,
  displayEffort,
  hasVerifiedScan,
  isZh,
  connected,
  nativeEngine = false,
  axSelected,
  unavailable,
  onPickStarter,
  onOpenSetup,
  onOpenWebView,
  onOpenModelPicker,
}: {
  summary: ChatCharacterSummary
  character?: ChatCharacter
  providerView?: ChatProviderView
  nativeAuthEntry?: NonNullable<ChatStatusSnapshot['nativeAuth']>[string]
  displayModel?: string
  displayEffort?: string
  verifiedToolCount?: number
  hasVerifiedScan: boolean
  isZh: boolean
  connected: boolean
  nativeEngine?: boolean
  axSelected: boolean
  unavailable: boolean
  onPickStarter?: (prompt: string) => void
  onOpenSetup: () => void
  onOpenWebView?: () => void
  onOpenModelPicker: () => void
}) {
  const profile = getProviderProfile(summary.providerId)
  const providerShortLabel = getProviderShortLabel(profile, isZh)
  const providerBadgeLabel = profile.id === 'doubao' || profile.id === 'qwen' ? providerShortLabel : profile.label
  const heroDisplayName =
    isZh && summary.name === profile.shortLabel && profile.shortLabelZh ? profile.shortLabelZh : summary.name
  const canConnect = connected || nativeEngine || summary.providerId === 'fixture'
  const explicitChromeOverride = Boolean(!nativeEngine && connected && summary.transport === 'chrome_extension')
  const nativeUnauth = Boolean(
    nativeEngine &&
      nativeAuthEntry &&
      (nativeAuthEntry.authenticated === false ||
        nativeAuthEntry.state === 'login_required' ||
        nativeAuthEntry.state === 'unauthenticated' ||
        nativeAuthEntry.state === 'challenge_required' ||
        nativeAuthEntry.state === 'challenge_blocked'),
  )
  const isChallenge = Boolean(
    !axSelected &&
      !explicitChromeOverride &&
      ((nativeEngine &&
        nativeAuthEntry &&
        (nativeAuthEntry.state === 'challenge_required' || nativeAuthEntry.state === 'challenge_blocked')) ||
        providerView?.status === 'challenge_blocked'),
  )
  const requiresSignIn =
    !axSelected &&
    !explicitChromeOverride &&
    (nativeUnauth || providerView?.status === 'unauthenticated' || providerView?.status === 'challenge_blocked')
  const pageError = providerView?.status === 'error'
  const isVerifiedReady =
    !requiresSignIn &&
    (summary.providerId === 'fixture' ||
      axSelected ||
      (nativeEngine && nativeAuthEntry ? nativeAuthEntry.authenticated === true : providerView?.status === 'ready') ||
      hasVerifiedScan)

  const activeModel = displayModel || character?.model || summary.model
  const activeEffort = profile.supportsThinkingEffort || summary.providerId === 'grok'
    ? (displayEffort ?? character?.effort ?? summary.effort)
    : ''

  const statusTone = !canConnect && !axSelected
    ? 'is-offline'
    : requiresSignIn || pageError
      ? 'is-warn'
      : isVerifiedReady
        ? 'is-ready'
        : 'is-connected'

  const statusLabel = axSelected
    ? isZh
      ? 'Mac AX 模式'
      : 'Mac AX'
    : !canConnect
      ? api.mode !== 'web' && isNativeWebAiProvider(summary.providerId)
        ? isZh
          ? '正在初始化…'
          : 'Initializing…'
        : isZh
          ? '未连接 Chrome'
          : 'Chrome offline'
      : isChallenge
        ? isZh
          ? '需安全验证'
          : 'Verify required'
        : requiresSignIn
          ? isZh
            ? '待登录'
            : 'Sign in required'
        : pageError ? (isZh ? '服务未就绪' : 'Unavailable')
        : isVerifiedReady
          ? isZh
            ? '已就绪'
            : 'Ready'
          : isZh
            ? '已就绪'
            : 'Connected'

  return (
    <div className="chats-thread-empty chats-empty-hero" data-chats-empty-hero="true">
      <div className="chats-empty-hero-avatar">
        <WebAiProviderAvatar providerId={summary.providerId} className="chats-character-avatar" />
      </div>

      <div className="chats-empty-hero-heading">
        <h3>{isZh ? `与 ${heroDisplayName} 对话` : `Chat with ${heroDisplayName}`}</h3>
        <div className="chats-empty-hero-badges">
          <span
            className="chats-provider-pill"
            data-provider-id={summary.providerId}
            style={{ '--provider-color': profile.color } as React.CSSProperties}
          >
            <i />
            {providerBadgeLabel}
          </span>
          {activeModel && !axSelected && (
            <button type="button" className="chats-empty-model-chip" onClick={onOpenModelPicker}>
              <span>{activeEffort ? `${activeModel} · ${activeEffort}` : activeModel}</span>
              <Icon name="chevron-down" />
            </button>
          )}
          <span className={`chats-cap-status-chip ${statusTone}`}>{statusLabel}</span>
        </div>
      </div>

      {!canConnect && !axSelected ? (
        <div className="chats-empty-hero-cta">
          <button type="button" className="chats-new-btn" onClick={onOpenSetup}>
            <Icon name="plug" />
            <span>{isZh ? '连接 Chrome 扩展开始对话' : 'Connect Chrome to start'}</span>
          </button>
        </div>
      ) : requiresSignIn ? (
        <div className="chats-empty-hero-cta">
          <button
            type="button"
            className="chats-new-btn"
            data-chats-hero-signin="true"
            onClick={() => {
              if (nativeEngine && onOpenWebView) onOpenWebView()
              else void api.openExternal(providerView?.url || profile.url)
            }}
          >
            <Icon name={isChallenge ? 'shield' : nativeEngine ? 'globe' : 'link-external'} />
            <span>
              {isChallenge
                ? isZh
                  ? `完成 ${providerShortLabel} 安全验证`
                  : `Verify ${providerShortLabel}`
                : nativeEngine
                  ? isZh
                    ? `登录 ${providerShortLabel}`
                    : `Sign in to ${providerShortLabel}`
                  : isZh
                    ? `在 Chrome 中登录 ${providerShortLabel}`
                    : `Sign in to ${providerShortLabel} in Chrome`}
            </span>
          </button>
        </div>
      ) : onPickStarter && profile.starters.length > 0 ? (
        <div className="chats-empty-starters" role="group" aria-label={isZh ? '快捷开场白' : 'Starter prompts'}>
          {profile.starters.map((starter) => (
            <button
              key={starter.label}
              type="button"
              className="chats-empty-starter-card"
              onClick={() => onPickStarter(isZh ? starter.promptZh : starter.prompt)}
            >
              <Icon name={starter.icon} />
              <span>{isZh ? starter.labelZh : starter.label}</span>
              <Icon name="arrow-right" />
            </button>
          ))}
        </div>
      ) : null}

      {!character && !unavailable && (
        <p className="chats-empty-loading-note" role="status">
          {isZh ? '正在加载会话历史…' : 'Loading conversation history…'}
        </p>
      )}
    </div>
  )
})
