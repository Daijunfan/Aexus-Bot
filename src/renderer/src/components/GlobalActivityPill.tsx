import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Session, StoredSession, Store } from '../../../shared/types';
import type { ViewState } from '../../../shared/view';
import { dismissAmbientFeedbackForConversation, emitAmbientFeedback } from '../chat/ambientFeedback';
import { resolveSessionPresence, type PresencePhase } from '../chat/LivePresenceBar';
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../chat/telegramRipple';
import { translate as uiText, useI18n } from '../i18n';
import { useHubActivities, type HubLiveActivity } from '../navigation/hubActivityStore';
import { openHubEntity } from '../navigation/hubRouter';
import { CanvasMotion } from '../office/motion';
import { useSessionSummaries } from '../state/sessionStore';
import { isImeComposing } from '../utils/clientPlatform';
import { Icon } from './Icon';
import { hasVisibleModalDialog } from './TeamViews';
import { MessageListAvatar, useMessageAvatarMotion } from './MessageListAvatar';

type Action = (cmd: string, args?: Record<string, unknown>) => Promise<any>;

type ActiveEntry = {
  id: string;
  employee: StoredSession;
  phase: PresencePhase;
  detail?: string;
  previewText?: string;
  needsApproval: boolean;
  groupId?: string;
};

function phaseLabel(entry: ActiveEntry): string {
  if (entry.needsApproval) return uiText('Needs your approval');
  if (entry.previewText) return entry.previewText;
  if (entry.detail) return entry.detail;
  switch (entry.phase) {
    case 'reading':
      return uiText('Reading message');
    case 'replying':
      return uiText('Writing reply');
    case 'tool':
      return uiText('Using tool');
    default:
      return uiText('Thinking now');
  }
}

export const GlobalActivityPill = memo(function GlobalActivityPill({
  store,
  sessions: propSessions,
  view,
  act,
}: {
  store: Store;
  sessions?: Session[];
  view: ViewState;
  act: Action;
}) {
  useI18n();
  const liveSessions = useSessionSummaries();
  const sessions = propSessions ?? liveSessions;
  const hubActivities = useHubActivities();
  const animate = useMessageAvatarMotion();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const prevBusyRef = useRef<Map<string, ActiveEntry> | null>(null);
  const prevApprovalRef = useRef<Map<string, boolean>>(new Map());

  const activeHubItems = useMemo<HubLiveActivity[]>(
    () => hubActivities.filter((item) => item.status !== 'completed'),
    [hubActivities],
  );

  const entries = useMemo<ActiveEntry[]>(() => {
    const byId = new Map(store.sessions.filter((c) => !c.deleting).map((c) => [c.id, c]));
    const list: ActiveEntry[] = [];
    for (const session of sessions) {
      const id = session.cardId ?? session.id;
      const employee = byId.get(id);
      if (!employee) continue;
      const needsApproval = Boolean(session.approvals?.length);
      const active = Boolean(session.busy || session.acknowledging || needsApproval);
      if (!active) continue;
      const presence = resolveSessionPresence(session);
      const chat = session.currentTask?.chat;
      const groupId = chat && 'groupId' in chat ? chat.groupId : undefined;
      const rawPreview = session.activityPreview?.text?.replace(/\s+/g, ' ').trim();
      const previewText = rawPreview ? (rawPreview.length > 64 ? rawPreview.slice(0, 61) + '…' : rawPreview) : undefined;
      list.push({
        id,
        employee,
        phase: presence.phase,
        detail: presence.detail,
        previewText,
        needsApproval,
        groupId,
      });
    }
    list.sort((a, b) => Number(b.needsApproval) - Number(a.needsApproval));
    return list;
  }, [store.sessions, sessions]);

  const activeConversation =
    view.kind === 'messages'
      ? view.chatId
        ? `group:${view.chatId}`
        : view.channelId
          ? `channel:${view.channelId}`
          : view.employee
            ? `employee:${view.employee}`
            : undefined
      : view.kind === 'conversation' && view.employee
        ? `employee:${view.employee}`
        : undefined;

  useEffect(() => {
    if (activeConversation) dismissAmbientFeedbackForConversation(activeConversation);
  }, [activeConversation]);

  // Ambient completion & off-view approval alerts when working employees finish or need permission.
  useEffect(() => {
    const current = new Map(entries.map((entry) => [entry.id, entry]));
    const prev = prevBusyRef.current;
    prevBusyRef.current = current;

    for (const entry of entries) {
      const hadApproval = prevApprovalRef.current.get(entry.id) ?? false;
      prevApprovalRef.current.set(entry.id, entry.needsApproval);
      if (!hadApproval && entry.needsApproval && prev) {
        const targetConversation = entry.groupId ? `group:${entry.groupId}` : `employee:${entry.id}`;
        if (activeConversation !== targetConversation) {
          emitAmbientFeedback({
            icon: 'warning',
            tone: 'warning',
            queue: true,
            targetConversation,
            label: uiText('{0} needs approval', [entry.employee.title]),
            action: {
              label: uiText('Open chat'),
              onClick: () =>
                void act(
                  'view.open',
                  entry.groupId
                    ? { kind: 'messages', chatId: entry.groupId }
                    : { kind: 'messages', employee: entry.id },
                ),
            },
          });
        }
      }
    }
    for (const key of prevApprovalRef.current.keys()) {
      if (!current.has(key)) prevApprovalRef.current.delete(key);
    }

    if (!prev) return;
    for (const [id, prevEntry] of prev.entries()) {
      if (current.has(id)) continue;
      const stillExists = store.sessions.some((c) => c.id === id && !c.deleting);
      if (!stillExists) continue;
      const targetConversation = prevEntry.groupId ? `group:${prevEntry.groupId}` : `employee:${id}`;
      if (activeConversation === targetConversation) continue;
      emitAmbientFeedback({
        icon: 'check',
        tone: 'success',
        queue: true,
        targetConversation,
        label: uiText('{0} finished replying', [prevEntry.employee.title]),
        action: {
          label: uiText('Open chat'),
          onClick: () =>
            void act(
              'view.open',
              prevEntry.groupId
                ? { kind: 'messages', chatId: prevEntry.groupId }
                : { kind: 'messages', employee: id },
            ),
        },
      });
    }
  }, [entries, store.sessions, activeConversation, act]);

  const totalActiveCount = entries.length + activeHubItems.length;

  useEffect(() => {
    if (!totalActiveCount) setOpen(false);
  }, [totalActiveCount]);

  useEffect(() => {
    if (!open) return;
    const onOverlay = () => setOpen(false);
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (hasVisibleModalDialog()) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        const rows = Array.from(popoverRef.current?.querySelectorAll<HTMLButtonElement>('.global-activity-row') ?? []);
        if (!rows.length) return;
        event.preventDefault();
        const currentIdx = rows.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Home') rows[0]?.focus();
        else if (event.key === 'End') rows[rows.length - 1]?.focus();
        else if (currentIdx < 0) rows[event.key === 'ArrowDown' ? 0 : rows.length - 1]?.focus();
        else rows[(currentIdx + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
      }
    };
    window.addEventListener('shell:overlay-open', onOverlay);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('shell:overlay-open', onOverlay);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  if (!totalActiveCount) return null;

  const approvalCount =
    entries.filter((e) => e.needsApproval).length +
    activeHubItems.filter((item) => item.status === 'attention').length;
  const primary = entries[0];
  const primaryHub = activeHubItems[0];
  const pillSummary =
    approvalCount > 0
      ? uiText('{0} needs approval', [approvalCount])
      : totalActiveCount === 1
        ? primary
          ? `${primary.employee.title} · ${primary.detail ?? phaseLabel(primary)}`
          : `${primaryHub.title}${primaryHub.subtitle ? ` · ${primaryHub.subtitle}` : ''}`
        : uiText('{0} working', [totalActiveCount]);

  const jumpTo = (entry: ActiveEntry) => {
    setOpen(false);
    void act(
      'view.open',
      entry.groupId ? { kind: 'messages', chatId: entry.groupId } : { kind: 'messages', employee: entry.id },
    );
  };

  const jumpToHubActivity = (item: HubLiveActivity) => {
    setOpen(false);
    if (item.target) {
      void openHubEntity(item.target, { mode: 'jump' });
      return;
    }
    const targetView = item.domain === 'library' ? 'library' : item.domain === 'mission' ? 'plan' : 'messages';
    void act('view.select', { id: targetView });
  };

  return (
    <CanvasMotion.Provider value={animate}>
      <div
        ref={wrapRef}
        className="global-activity-wrap"
        data-animate={animate}
        data-open={open ? 'true' : undefined}
        data-has-approval={approvalCount > 0 ? 'true' : undefined}
      >
        <button
          ref={triggerRef}
          type="button"
          className="global-activity-pill"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          aria-label={pillSummary}
          title={pillSummary}
          onPointerDownCapture={(e) => handleTelegramRipplePointerDown(e, '.global-activity-pill')}
          onClickCapture={(e) => handleTelegramRippleClick(e, '.global-activity-pill')}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && !open) {
              e.preventDefault();
              window.dispatchEvent(new Event('shell:overlay-open'));
              setOpen(true);
              requestAnimationFrame(() => {
                popoverRef.current?.querySelector<HTMLButtonElement>('.global-activity-row')?.focus();
              });
            }
          }}
          onClick={() => {
            if (!open) window.dispatchEvent(new Event('shell:overlay-open'));
            setOpen((v) => !v);
          }}
        >
          {entries.length > 0 && (
            <span className="global-activity-avatars" aria-hidden="true">
              {entries.slice(0, 3).map((entry) => (
                <span key={entry.id} className="global-activity-avatar">
                  <MessageListAvatar
                    avatar={entry.employee.avatar ?? (entry.employee.engine === 'codex' ? 'robot' : 'cat')}
                    color={entry.employee.color}
                    state={entry.needsApproval ? 'attention' : entry.phase === 'replying' ? 'responding' : 'working'}
                  />
                </span>
              ))}
            </span>
          )}
          {approvalCount > 0 ? (
            <span className="global-activity-alert-dot" aria-hidden="true" />
          ) : (
            <span className="group-typing-dots global-activity-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
          <span className="global-activity-label">{pillSummary}</span>
        </button>

        {open && (
          <div
            ref={popoverRef}
            id={popoverId}
            className="global-activity-popover"
            role="dialog"
            aria-label={uiText('Active employees')}
            onPointerDownCapture={(e) => handleTelegramRipplePointerDown(e, '.global-activity-row')}
            onClickCapture={(e) => handleTelegramRippleClick(e, '.global-activity-row')}
          >
            <header className="global-activity-popover-head">
              <strong>{uiText('Active employees')}</strong>
              <span>{totalActiveCount}</span>
            </header>
            <div className="global-activity-list">
              {entries.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="global-activity-row"
                  data-approval={entry.needsApproval ? 'true' : undefined}
                  onClick={() => jumpTo(entry)}
                >
                  <span className="global-activity-row-avatar" aria-hidden="true">
                    <MessageListAvatar
                      avatar={entry.employee.avatar ?? (entry.employee.engine === 'codex' ? 'robot' : 'cat')}
                      color={entry.employee.color}
                      state={entry.needsApproval ? 'attention' : entry.phase === 'replying' ? 'responding' : 'working'}
                    />
                  </span>
                  <span className="global-activity-row-copy">
                    <strong>{entry.employee.title}</strong>
                    <small>{phaseLabel(entry)}</small>
                  </span>
                  <Icon name="chevron-right" />
                </button>
              ))}
              {activeHubItems.map((item) => (
                <button
                  key={`hub:${item.id}`}
                  type="button"
                  className="global-activity-row"
                  data-approval={item.status === 'attention' ? 'true' : undefined}
                  onClick={() => jumpToHubActivity(item)}
                >
                  <span className="global-activity-row-avatar" aria-hidden="true">
                    <Icon name={item.domain === 'library' ? 'library' : item.domain === 'mission' ? 'calendar' : 'comment-discussion'} />
                  </span>
                  <span className="global-activity-row-copy">
                    <strong>{item.title}</strong>
                    <small>{item.subtitle ?? (item.domain === 'library' ? uiText('Library') : uiText('Mission'))}</small>
                  </span>
                  <Icon name="chevron-right" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </CanvasMotion.Provider>
  );
});
