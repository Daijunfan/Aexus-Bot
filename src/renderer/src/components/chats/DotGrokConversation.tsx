import { useContext, useMemo } from 'react'
import { LivePresenceBar, botPresenceEntry } from '../../chat/LivePresenceBar'
import type { ChatGroupView, ChatMessage } from '../../../../shared/chat-groups'
import { translate as uiText, useI18n } from '../../i18n'
import { BotAvatar, botProviderLabel } from '../BotAvatar'
import { NativeBotDirectoryContext, NativeBotManageContext } from '../BotDirectory'
import { BotIssueNotice } from '../BotIssueNotice'
import { BotAccessDialog, BotAppearanceDialog } from '../BotWorkerParts'
import {
  GroupConversationCore,
  type BotConversationAdapter,
  type GroupConversationProps,
} from '../GroupConversationCore'
import { Icon } from '../Icon'
import { BotGroupAvatar } from './BotGroupAvatar'

export function DotGrokConversation({onLinkChrome,...props}: GroupConversationProps & {onLinkChrome?:()=>void}) {
  const {language}=useI18n()
  const zh=language==='zh-CN'
  const manageNative = useContext(NativeBotManageContext)
  const nativeDirectory = useContext(NativeBotDirectoryContext)
  const bot = props.group.bot!
  const nativeTarget = useMemo(
    () =>
      nativeDirectory.find(
        (item) =>
          item.connectionId === props.group.id ||
          (item.provider === bot.provider &&
            (item.nativeId === bot.nativeId || item.messagingId === bot.remoteId)),
      ),
    [nativeDirectory, props.group.id, bot.provider, bot.nativeId, bot.remoteId],
  )

  const botAdapter = useMemo<BotConversationAdapter>(
    () => ({
      bot,
      providerLabel: botProviderLabel(bot.provider),
      renderGroupAvatar: (group: ChatGroupView, _store, large = false) => (
        <BotGroupAvatar group={group} large={large} />
      ),
      renderAuthorAvatar: (b) => (
        <span
          className="message-author-avatar bot-message-avatar"
          aria-label={uiText(botProviderLabel(b.provider) + ' Bot')}
        >
          <BotAvatar provider={b.provider} bot={b} />
        </span>
      ),
      renderHeaderAvatar: (waiting, onOpenAppearance, groupAvatar) =>
        bot.provider === 'dots' ? (
          <button
            type="button"
            className="message-header-avatar bot-header-avatar"
            aria-label={uiText('Dot native appearance')}
            onClick={onOpenAppearance}
          >
            <BotAvatar provider={bot.provider} bot={bot} state={waiting ? 'working' : 'idle'} />
          </button>
        ) : (
          <span className="message-header-avatar bot-header-avatar">
            {bot.kind === 'group' ? (
              groupAvatar
            ) : (
              <BotAvatar provider={bot.provider} bot={bot} state={waiting ? 'working' : 'idle'} />
            )}
          </span>
        ),
      renderHeaderSubtitle: (b) => (
        <>
          {botProviderLabel(b.provider)} <b>·</b> Chrome
          {b.kind === 'group' && (
            <>
              {' '}
              <b>·</b> {uiText('Group')} <b>·</b>{' '}
              {uiText(
                b.participantIds?.length === 1 ? '{0} native bot member' : '{0} native bot members',
                [b.participantIds?.length ?? 0],
              )}
            </>
          )}
        </>
      ),
      renderBanner: (b) => (
        <>
          {!b.browserUrl ? (
            <div className="group-context-note" role="status">
              <Icon name="info" />
              <span>{zh?'关联对应的官方网页后，可在 Aexus 收发消息。':'Link the exact official Chrome conversation to send and receive in Aexus.'}</span>
              {onLinkChrome && <button type="button" onClick={onLinkChrome}>{zh?'关联 Chrome 会话':'Link Chrome conversation'}</button>}
            </div>
          ) : b.connection === 'error' && (
            <div className="group-context-note bot-connection-note" role="status">
              <Icon name="info" />
              <span>{b.error || (zh?'Chrome 会话暂不可用。':'The Chrome conversation is unavailable.')}</span>
              {onLinkChrome && <button type="button" onClick={onLinkChrome}>{zh?'检查链接':'Check link'}</button>}
            </div>
          )}
        </>
      ),
      renderRowNotice: (message: ChatMessage) =>
        message.bot?.failure ? <BotIssueNotice issue={message.bot.failure} inline /> : null,
      renderPresence: (b) => <LivePresenceBar mode="bot" entries={[botPresenceEntry(b)]} />,
      renderDialogs: ({ group, appearanceOpen, accessOpen, onCloseAppearance, onCloseAccess }) => (
        <>
          {appearanceOpen && <BotAppearanceDialog id={group.id} onClose={onCloseAppearance} />}
          {accessOpen && <BotAccessDialog id={group.id} name={group.name} onClose={onCloseAccess} />}
        </>
      ),
      onManageNative: manageNative ? () => manageNative(nativeTarget) : undefined,
    }),
    [bot, manageNative, nativeTarget,onLinkChrome,zh],
  )

  return <GroupConversationCore {...props} botAdapter={botAdapter} />
}
