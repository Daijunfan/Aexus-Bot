import { memo } from 'react'
import { GroupConversationCore, type GroupConversationProps, type GroupDraft } from './GroupConversationCore'

export type { GroupDraft }

function sameGroupSessions(prev: GroupConversationProps, next: GroupConversationProps): boolean {
  if (prev.sessions === next.sessions) return true
  const prevMap = new Map(prev.sessions.map((s) => [s.cardId ?? s.id, s]))
  const nextMap = new Map(next.sessions.map((s) => [s.cardId ?? s.id, s]))
  for (const member of next.group.members) {
    if (prevMap.get(member.id) !== nextMap.get(member.id)) return false
  }
  return true
}

export const GroupConversation = memo(
  function GroupConversation(props: GroupConversationProps) {
    return <GroupConversationCore {...props} />
  },
  (prev, next) =>
    prev.group === next.group &&
    prev.drafts === next.drafts &&
    prev.onBack === next.onBack &&
    prev.onPrivate === next.onPrivate &&
    prev.store.sessions === next.store.sessions &&
    prev.store.avatarCatalog === next.store.avatarCatalog &&
    prev.store.preferences?.theme === next.store.preferences?.theme &&
    prev.store.preferences?.viewAppearance?.messages?.theme === next.store.preferences?.viewAppearance?.messages?.theme &&
    prev.store.preferences?.messageWallpaper === next.store.preferences?.messageWallpaper &&
    sameGroupSessions(prev, next),
)
