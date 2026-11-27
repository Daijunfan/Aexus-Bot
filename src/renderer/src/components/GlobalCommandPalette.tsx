import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { retainEqual } from '../snapshot';
import type { ChannelView } from '../../../shared/channels';
import type { ChatGroupView } from '../../../shared/chat-groups';
import type { LibrarySearchItem, LibrarySearchResponse } from '../../../shared/library-api';
import { plainMessagePreview, type MessengerMessage, type MessengerResults } from '../../../shared/messenger';
import type { PlanQuery, PlanRow } from '../../../shared/plan';
import {
  presentationForView,
  THEME_LABELS,
  type Preferences,
} from '../../../shared/preferences';
import type { CloudHost } from '../../../shared/remote';
import { employeeReady, type Session, type Store, type StoredSession } from '../../../shared/types';
import type { ViewState } from '../../../shared/view';
import { api } from '../api';
import { emitAmbientFeedback, type AmbientFeedbackInput } from '../chat/ambientFeedback';
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../chat/telegramRipple';
import { useSelectionMotion } from '../chat/useSelectionMotion';
import { sliceUtf16Safe } from '../chat/utf16Safe';
import { interfaceLanguage, interfaceLocale, translate as uiText, useI18n } from '../i18n';
import { openSearchHitInLibrary } from '../library/openChannelInLibrary';
import { ensureNativeMissionAdapter } from '../mission-notebook/hostAdapter';
import { useHubContextActions } from '../navigation/hubActivityStore';
import { CanvasMotion } from '../office/motion';
import { useSessionSummaries } from '../state/sessionStore';
import { clientModSymbol, isClientMac, isImeComposing } from '../utils/clientPlatform';
import { scheduleLabel } from '../utils/scheduleLabel';
import { ChannelAvatar } from './ChannelNewsCard';
import { Icon } from './Icon';
import { MessageListAvatar, useMessageAvatarMotion } from './MessageListAvatar';
import { useMessengerActions } from './useMessenger';

type Action = (cmd: string, args?: Record<string, unknown>) => Promise<any>;

type CommandSection =
  | 'context'
  | 'recent'
  | 'people'
  | 'files'
  | 'study'
  | 'messages'
  | 'hosts'
  | 'tasks'
  | 'mission'
  | 'channels'
  | 'navigation'
  | 'actions'
  | 'themes';

type SearchScope = 'all' | 'files' | 'study' | 'messages' | 'hosts' | 'tasks' | 'mission' | 'commands';

type MissionPageSummary = {
  id: string;
  title: string;
  icon?: string | null;
  parentId?: string | null;
  trashedAt?: number | null;
};

type StudySetBrief = {
  id: string;
  title: string;
  description?: string;
  cardCount?: number;
  documentCount?: number;
  deletedAt?: number | null;
};

type CommandItem = {
  id: string;
  section: Exclude<CommandSection, 'recent'>;
  title: string;
  subtitle?: string;
  snippet?: string;
  keywords: string;
  shortcut?: string;
  badge?: string;
  badgeTone?: 'accent' | 'busy' | 'approval';
  icon?: string;
  emoji?: string;
  swatch?: string;
  employee?: StoredSession;
  employeeState?: 'idle' | 'working' | 'attention';
  channel?: ChannelView;
  /** Pre-scored relevance from Core omni-search (`library.search` / `messenger.search`). */
  backendScore?: number;
  /** Exclude ephemeral deep-search hits from persisted MRU if desired. */
  ephemeral?: boolean;
  feedback?: AmbientFeedbackInput;
  titleLower?: string;
  hayLower?: string;
  normHay?: string;
  run: () => void;
};

function indexCommandItem(item: CommandItem): CommandItem {
  const titleLower = item.title.toLowerCase();
  const hayLower = `${titleLower} ${item.keywords.toLowerCase()}`;
  item.titleLower = titleLower;
  item.hayLower = hayLower;
  item.normHay = hayLower.replace(/[-_./:]+/g, ' ');
  return item;
}

type WarmPaletteState = {
  missionPages: MissionPageSummary[];
  cloudHosts: CloudHost[];
  studySets: StudySetBrief[];
  planRows: PlanRow[];
};

const warmPaletteState: WarmPaletteState = {
  missionPages: [],
  cloudHosts: [],
  studySets: [],
  planRows: [],
};
const WARM_PALETTE_TTL_MS = 15_000;
let warmPaletteFetchedAt = 0;
let warmPaletteInvalidationAttached = false;
let warmPaletteInflight: Promise<WarmPaletteState> | null = null;

function ensurePaletteInvalidationListener(): void {
  if (warmPaletteInvalidationAttached || typeof window === 'undefined') return;
  warmPaletteInvalidationAttached = true;
  api.onEvent((event) => {
    if (
      event.channel === 'store:changed' ||
      event.channel === 'hosts:changed' ||
      event.channel === 'notebook:changed' ||
      event.channel === 'schedule:changed' ||
      event.channel === 'mission:changed'
    ) {
      warmPaletteFetchedAt = 0;
    }
  });
}

function fetchPaletteBaseIndexes(force = false): Promise<WarmPaletteState> {
  ensurePaletteInvalidationListener();
  if (!force && warmPaletteFetchedAt > 0 && Date.now() - warmPaletteFetchedAt < WARM_PALETTE_TTL_MS) {
    return Promise.resolve({ ...warmPaletteState });
  }
  if (warmPaletteInflight) return warmPaletteInflight;
  const p = Promise.allSettled([
    api.call<{ pages?: MissionPageSummary[] }>('notebook.call', { method: 'workspace.get', params: {} }),
    api.call<CloudHost[]>('host.list', {}),
    api.call<{ sets?: StudySetBrief[]; studySets?: StudySetBrief[] }>('reader.call', {
      method: 'study.list',
      params: {},
    }),
    api.call<PlanQuery>('plan.query', { filter: { archived: 'all' }, limit: 120 }),
  ])
    .then(([pagesRes, hostsRes, setsRes, planRes]) => {
      if (pagesRes.status === 'fulfilled') {
        const pages = Array.isArray(pagesRes.value?.pages)
          ? pagesRes.value.pages.filter((pg) => !pg.trashedAt && pg.id)
          : [];
        warmPaletteState.missionPages = retainEqual(warmPaletteState.missionPages, pages);
      }
      if (hostsRes.status === 'fulfilled' && Array.isArray(hostsRes.value)) {
        warmPaletteState.cloudHosts = retainEqual(warmPaletteState.cloudHosts, hostsRes.value);
      }
      if (setsRes.status === 'fulfilled') {
        const rawSets = setsRes.value?.sets ?? setsRes.value?.studySets ?? [];
        const nextSets = Array.isArray(rawSets) ? rawSets.filter((s) => !s.deletedAt && s.id) : [];
        warmPaletteState.studySets = retainEqual(warmPaletteState.studySets, nextSets);
      }
      if (planRes.status === 'fulfilled' && Array.isArray(planRes.value?.rows)) {
        warmPaletteState.planRows = retainEqual(warmPaletteState.planRows, planRes.value.rows);
      }
      warmPaletteFetchedAt = Date.now();
      return { ...warmPaletteState };
    })
    .finally(() => {
      warmPaletteInflight = null;
    });
  warmPaletteInflight = p;
  return p;
}

export function warmCommandPaletteIndexes(): void {
  try {
    getShortDateFormatter(interfaceLocale());
  } catch {
    /* ignore locale init errors */
  }
  void fetchPaletteBaseIndexes().catch(() => {});
}

const MRU_STORAGE_KEY = 'aexus.commandPalette.mru.v1';
const MAX_MRU_STORED = 8;
const MAX_MRU_VISIBLE = 4;
const MISSION_TARGET_PAGE_KEY = 'aexus.missionTargetPageId';
const MISSION_TARGET_BLOCK_KEY = 'aexus.missionTargetBlockId';
const MISSION_TARGET_SCHEDULE_KEY = 'aexus.missionTargetScheduleId';
const MISSION_TARGET_MISSION_KEY = 'aexus.missionTargetMissionId';
let missionNavNonce = 0;
let cleanupMissionNavWatcher: (() => void) | null = null;

function cancelPendingMissionNav(clearStorage = true): void {
  missionNavNonce += 1;
  cleanupMissionNavWatcher?.();
  cleanupMissionNavWatcher = null;
  if (clearStorage) {
    try {
      sessionStorage.removeItem(MISSION_TARGET_PAGE_KEY);
      sessionStorage.removeItem(MISSION_TARGET_BLOCK_KEY);
      sessionStorage.removeItem(MISSION_TARGET_SCHEDULE_KEY);
      sessionStorage.removeItem(MISSION_TARGET_MISSION_KEY);
    } catch {
      /* ignore storage access errors */
    }
  }
}

function watchMissionManualNav(nonce: number): void {
  cleanupMissionNavWatcher?.();
  cleanupMissionNavWatcher = null;
  if (typeof document === 'undefined') return;
  const adapter = ensureNativeMissionAdapter();
  const onInteract = (event: Event) => {
    if (nonce !== missionNavNonce) {
      cleanupMissionNavWatcher?.();
      cleanupMissionNavWatcher = null;
      return;
    }
    if (event instanceof KeyboardEvent && ['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (
      !target ||
      target.closest('[role="dialog"], .spotlight-backdrop, .spotlight-dialog, .modal-overlay') ||
      !(target.closest('.mission-workspace') || target.closest('.company-navigation, .header-history-nav'))
    ) {
      return;
    }
    cancelPendingMissionNav(true);
  };
  const offReady = !adapter.isReady()
    ? adapter.onReady(() => {
        if (nonce === missionNavNonce) {
          cleanupMissionNavWatcher?.();
          cleanupMissionNavWatcher = null;
        }
      })
    : undefined;
  const timer = window.setTimeout(() => {
    if (nonce === missionNavNonce) {
      cleanupMissionNavWatcher?.();
      cleanupMissionNavWatcher = null;
    }
  }, 15000);
  document.addEventListener('pointerdown', onInteract, true);
  document.addEventListener('keydown', onInteract, true);
  cleanupMissionNavWatcher = () => {
    document.removeEventListener('pointerdown', onInteract, true);
    document.removeEventListener('keydown', onInteract, true);
    window.clearTimeout(timer);
    offReady?.();
  };
}

function loadMruIds(): string[] {
  for (const storage of [
    typeof localStorage !== 'undefined' ? localStorage : null,
    typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  ]) {
    if (!storage) continue;
    try {
      const raw = storage.getItem(MRU_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, MAX_MRU_STORED);
      }
    } catch {
      /* ignore storage access errors */
    }
  }
  return [];
}

function saveMruIds(ids: string[]): void {
  const payload = JSON.stringify(ids.slice(0, MAX_MRU_STORED));
  try {
    localStorage.setItem(MRU_STORAGE_KEY, payload);
  } catch {
    try {
      sessionStorage.setItem(MRU_STORAGE_KEY, payload);
    } catch {
      /* ignore storage quota errors */
    }
  }
}

const QUICK_THEMES: Array<{ id: Preferences['theme']; swatch: string }> = [
  { id: 'white', swatch: '#ffffff' },
  { id: 'violet', swatch: '#7c5cdb' },
  { id: 'blue', swatch: '#3b82f6' },
  { id: 'mint', swatch: '#22a06b' },
  { id: 'rose', swatch: '#e11d6d' },
  { id: 'black', swatch: '#14161a' },
  { id: 'midnight', swatch: '#18243d' },
  { id: 'sage', swatch: '#23312b' },
];

function fuzzyScoreItem(
  q: string,
  normQ: string,
  tokens: string[],
  item: CommandItem,
): number {
  if (!q) return 1;
  const t = item.titleLower ?? item.title.toLowerCase();
  const hay = item.hayLower ?? `${t} ${item.keywords.toLowerCase()}`;
  if (t === q) return 1000;
  if (t.startsWith(q)) return 600 - Math.min(200, t.length);
  const idx = t.indexOf(q);
  if (idx >= 0) return 400 - Math.min(180, idx * 2);
  const hayIdx = hay.indexOf(q);
  if (hayIdx >= 0) return 220 - Math.min(180, hayIdx);
  const normHay = item.normHay ?? hay.replace(/[-_./:]+/g, ' ');
  if (normQ && normHay.includes(normQ)) return 210;
  let total = 0;
  for (const token of tokens) {
    let ti = 0;
    let score = 0;
    for (let i = 0; i < normHay.length && ti < token.length; i++) {
      if (normHay[i] === token[ti]) {
        score += i === 0 || normHay[i - 1] === ' ' ? 12 : 4;
        ti++;
      }
    }
    if (ti < token.length) return -1;
    total += score;
  }
  return total;
}

const SECTION_LABELS: Record<CommandSection, string> = {
  context: 'Current View',
  recent: 'Recent',
  people: 'People & Groups',
  files: 'Files & Content',
  study: 'Aexus Study',
  messages: 'Chat History',
  hosts: 'Cloud Hosts',
  tasks: 'Scheduled Tasks',
  mission: 'Mission Pages',
  channels: 'Channels',
  navigation: 'Navigation',
  actions: 'Quick Actions',
  themes: 'Appearance Themes',
};

const IDLE_SECTION_ORDER: Array<Exclude<CommandSection, 'recent'>> = [
  'context',
  'people',
  'study',
  'tasks',
  'hosts',
  'mission',
  'channels',
  'navigation',
  'actions',
  'themes',
];

const SCOPE_OPTIONS: Array<{ id: SearchScope; label: string; zhLabel: string }> = [
  { id: 'all', label: 'All', zhLabel: '全部' },
  { id: 'files', label: 'Files', zhLabel: '文件' },
  { id: 'study', label: 'Study', zhLabel: '精读' },
  { id: 'messages', label: 'Chats', zhLabel: '消息' },
  { id: 'hosts', label: 'Hosts', zhLabel: '主机' },
  { id: 'tasks', label: 'Tasks', zhLabel: '任务' },
  { id: 'mission', label: 'Pages', zhLabel: '手记' },
  { id: 'commands', label: 'Commands', zhLabel: '命令' },
];

function sectionMatchesScope(section: Exclude<CommandSection, 'recent'>, scope: SearchScope): boolean {
  if (scope === 'all') return true;
  if (section === 'context') return scope === 'commands';
  if (scope === 'files') return section === 'files';
  if (scope === 'study') return section === 'study';
  if (scope === 'messages') return section === 'messages' || section === 'people' || section === 'channels';
  if (scope === 'hosts') return section === 'hosts';
  if (scope === 'tasks') return section === 'tasks';
  if (scope === 'mission') return section === 'mission';
  if (scope === 'commands') return section === 'navigation' || section === 'actions' || section === 'themes';
  return true;
}

function fileIconName(kind: string, title: string): string {
  if (/\.pdf$/i.test(title)) return 'file-pdf';
  if (kind === 'image') return 'file-media';
  if (kind === 'code') return 'code';
  if (kind === 'audio') return 'music';
  if (kind === 'video') return 'play-circle';
  if (kind === 'folder') return 'folder';
  return 'file-text';
}

const shortDateFormatters = new Map<string, Intl.DateTimeFormat>();

function getShortDateFormatter(locale: string): Intl.DateTimeFormat {
  let fmt = shortDateFormatters.get(locale);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
    shortDateFormatters.set(locale, fmt);
  }
  return fmt;
}

function formatShortTime(ts?: number | string | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return getShortDateFormatter(interfaceLocale()).format(d);
}

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const directIdx = lower.indexOf(q);
  if (directIdx >= 0 && text.length === lower.length) {
    return (
      <>
        {sliceUtf16Safe(text, 0, directIdx)}
        <mark className="spotlight-match">{sliceUtf16Safe(text, directIdx, directIdx + q.length)}</mark>
        {sliceUtf16Safe(text, directIdx + q.length)}
      </>
    );
  }
  const textChars = Array.from(text);
  const qChars = Array.from(q);
  const matched = new Set<number>();
  let qi = 0;
  for (let i = 0; i < textChars.length && qi < qChars.length; i++) {
    if (textChars[i].toLowerCase() === qChars[qi]) {
      matched.add(i);
      qi++;
    }
  }
  if (qi < qChars.length) return <>{text}</>;
  const parts: Array<{ str: string; hit: boolean }> = [];
  for (let i = 0; i < textChars.length; i++) {
    const hit = matched.has(i);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.str += textChars[i];
    else parts.push({ str: textChars[i], hit });
  }
  return (
    <>
      {parts.map((part, idx) =>
        part.hit ? (
          <mark key={idx} className="spotlight-match">
            {part.str}
          </mark>
        ) : (
          <span key={idx}>{part.str}</span>
        ),
      )}
    </>
  );
}

type GlobalCommandPaletteProps = {
  open: boolean;
  closing?: boolean;
  onClose: () => void;
  store: Store;
  sessions?: Session[];
  groups: ChatGroupView[];
  channels: ChannelView[];
  view: ViewState;
  focusMode: boolean;
  canBack?: boolean;
  canForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  onToggleFocusMode: () => void;
  onOpenShortcuts: () => void;
  onRefreshHosts: () => void;
  act: Action;
};

const SpotlightRow = memo(function SpotlightRow({
  id,
  section,
  item,
  flatIndex,
  isActive,
  query,
  onHoverIndex,
  onExecute,
}: {
  id: string;
  section: CommandSection;
  item: CommandItem;
  flatIndex: number;
  isActive: boolean;
  query: string;
  onHoverIndex: (index: number) => void;
  onExecute: (item: CommandItem) => void;
}) {
  return (
    <button
      key={`${section}:${item.id}`}
      id={id}
      type="button"
      role="option"
      aria-selected={isActive}
      data-active={isActive ? 'true' : undefined}
      data-spotlight-item={item.id}
      className="spotlight-row"
      onMouseEnter={() => onHoverIndex(flatIndex)}
      onClick={() => onExecute(item)}
    >
      <span className="spotlight-row-leading" aria-hidden="true">
        {item.employee ? (
          <span className="spotlight-avatar">
            <MessageListAvatar
              avatar={item.employee.avatar ?? (item.employee.engine === 'codex' ? 'robot' : 'cat')}
              color={item.employee.color}
              state={item.employeeState ?? 'idle'}
            />
          </span>
        ) : item.channel ? (
          <span className="spotlight-avatar">
            <ChannelAvatar
              kind={item.channel.kind}
              avatar={item.channel.avatar}
              name={item.channel.name}
            />
          </span>
        ) : item.swatch ? (
          <span className="spotlight-swatch" style={{ background: item.swatch }} />
        ) : item.emoji ? (
          <span className="spotlight-icon-badge spotlight-emoji-badge">{item.emoji}</span>
        ) : (
          <span className="spotlight-icon-badge">
            <Icon name={item.icon ?? 'sparkle'} />
          </span>
        )}
      </span>
      <span className="spotlight-row-copy">
        <strong>
          <HighlightMatch text={item.title} query={query} />
        </strong>
        {item.subtitle && <small>{item.subtitle}</small>}
        {item.snippet && (
          <span className="spotlight-snippet">
            <HighlightMatch text={item.snippet} query={query} />
          </span>
        )}
      </span>
      {item.badge && (
        <span className="spotlight-badge" data-tone={item.badgeTone ?? 'accent'}>
          {item.badge}
        </span>
      )}
      {item.shortcut ? (
        <kbd className="spotlight-kbd">{item.shortcut}</kbd>
      ) : isActive ? (
        <kbd className="spotlight-enter-hint" aria-hidden="true">
          ↵
        </kbd>
      ) : null}
    </button>
  );
});

export function GlobalCommandPalette(props: GlobalCommandPaletteProps) {
  if (!props.open) return null;
  return <GlobalCommandPaletteContent {...props} />;
}

function GlobalCommandPaletteContent({
  closing = false,
  onClose,
  store,
  sessions: propSessions,
  groups,
  channels,
  view,
  focusMode,
  canBack = false,
  canForward = false,
  onBack,
  onForward,
  onToggleFocusMode,
  onOpenShortcuts,
  onRefreshHosts,
  act,
}: GlobalCommandPaletteProps) {
  useI18n();
  const liveSessions = useSessionSummaries();
  const sessions = propSessions ?? liveSessions;
  const hubContextActions = useHubContextActions();
  const messenger = useMessengerActions();
  const animate = useMessageAvatarMotion();
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const [missionPages, setMissionPages] = useState<MissionPageSummary[]>(() => warmPaletteState.missionPages);
  const [cloudHosts, setCloudHosts] = useState<CloudHost[]>(() => warmPaletteState.cloudHosts);
  const [studySets, setStudySets] = useState<StudySetBrief[]>(() => warmPaletteState.studySets);
  const [planRows, setPlanRows] = useState<PlanRow[]>(() => warmPaletteState.planRows);
  const [libraryHits, setLibraryHits] = useState<LibrarySearchItem[]>([]);
  const [messageHits, setMessageHits] = useState<MessengerMessage[]>([]);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [mruIds, setMruIds] = useState<string[]>(() => loadMruIds());
  const isZh = interfaceLanguage() === 'zh-CN';
  const inputRef = useRef<HTMLInputElement>(null);
  const scopesRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const keyboardNavRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const executedRef = useRef(false);
  const handoffShortcutsRef = useRef(false);
  const originalThemeRef = useRef<string | null>(null);
  const committedThemeRef = useRef(false);
  const wasClosingRef = useRef(closing);
  const scopeRafRef = useRef<number | null>(null);
  const searchSeqRef = useRef(0);
  const composingRef = useRef(false);
  const lastCompositionEndRef = useRef(-Infinity);
  const justCommittedImeRef = useRef(false);
  const [isComposing, setIsComposing] = useState(false);
  const listId = useId();
  const isMac = isClientMac();
  const modKey = clientModSymbol();
  const modCap = isMac ? '⌘' : 'Ctrl';
  const activeMode = presentationForView(view);
  const currentTheme =
    store.preferences?.viewAppearance?.[activeMode]?.theme ?? store.preferences?.theme ?? 'white';

  const recordMru = useCallback((id: string) => {
    setMruIds((prev) => {
      const next = [id, ...prev.filter((entry) => entry !== id)].slice(0, MAX_MRU_STORED);
      saveMruIds(next);
      return next;
    });
  }, []);

  const clearMru = useCallback(() => {
    setMruIds([]);
    saveMruIds([]);
    setActiveIndex(0);
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const navigateMissionTarget = useCallback(
    (kind: 'page' | 'schedule' | 'mission', id: string) => {
      if (kind === 'page') {
        try {
          sessionStorage.removeItem(MISSION_TARGET_BLOCK_KEY);
        } catch {}
      }
      const storageKey =
        kind === 'page'
          ? MISSION_TARGET_PAGE_KEY
          : kind === 'mission'
            ? MISSION_TARGET_MISSION_KEY
            : MISSION_TARGET_SCHEDULE_KEY;
      const command =
        kind === 'page'
          ? `open-page:${id}`
          : kind === 'mission'
            ? `open-mission:${id}`
            : `open-schedule:${id}`;
      const myNonce = ++missionNavNonce;
      const adapter = ensureNativeMissionAdapter();
      if (view.kind === 'plan' && adapter.isReady()) {
        cleanupMissionNavWatcher?.();
        cleanupMissionNavWatcher = null;
        try {
          sessionStorage.removeItem(storageKey);
        } catch {}
        adapter.dispatchCommand(command);
        return;
      }
      try {
        sessionStorage.setItem(storageKey, id);
      } catch {}
      watchMissionManualNav(myNonce);
      if (view.kind === 'plan') return;
      void act('view.select', { id: 'plan' }).then(() => {
        if (myNonce !== missionNavNonce) return;
        try {
          if (sessionStorage.getItem(storageKey) !== id) {
            cleanupMissionNavWatcher?.();
            cleanupMissionNavWatcher = null;
            return;
          }
        } catch {
          return;
        }
        if (document.querySelector('.mission-workspace[hidden]')) {
          cleanupMissionNavWatcher?.();
          cleanupMissionNavWatcher = null;
          return;
        }
        if (adapter.isReady()) {
          try {
            sessionStorage.removeItem(storageKey);
          } catch {}
          cleanupMissionNavWatcher?.();
          cleanupMissionNavWatcher = null;
          adapter.dispatchCommand(command);
        }
      });
    },
    [act, view.kind],
  );

  const executeItem = useCallback(
    (item: CommandItem) => {
      executedRef.current = true;
      if (!item.id.startsWith('page:') && !item.id.startsWith('task:')) {
        cancelPendingMissionNav(true);
      }
      if (item.id.startsWith('theme:')) committedThemeRef.current = true;
      if (item.id === 'act:shortcuts') {
        handoffShortcutsRef.current = true;
        if (previousFocusRef.current?.isConnected) {
          previousFocusRef.current.focus({ preventScroll: true });
        }
      }
      if (!item.ephemeral) {
        recordMru(item.id);
      }
      item.run();
      if (item.feedback) {
        emitAmbientFeedback(item.feedback);
      }
    },
    [recordMru],
  );

  // Preload fast local indexes on open (Mission pages, Cloud Hosts, Study Sets, Scheduled Tasks)
  useEffect(() => {
    executedRef.current = false;
    handoffShortcutsRef.current = false;
    committedThemeRef.current = false;
    originalThemeRef.current = document.documentElement.dataset.theme ?? null;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    let alive = true;

    void fetchPaletteBaseIndexes().then((fresh) => {
      if (!alive) return;
      setMissionPages((prev) => retainEqual(prev, fresh.missionPages));
      setCloudHosts((prev) => retainEqual(prev, fresh.cloudHosts));
      setStudySets((prev) => retainEqual(prev, fresh.studySets));
      setPlanRows((prev) => retainEqual(prev, fresh.planRows));
    });

    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      if (scopeRafRef.current !== null) {
        cancelAnimationFrame(scopeRafRef.current);
        scopeRafRef.current = null;
      }
      if (!committedThemeRef.current && originalThemeRef.current !== null) {
        document.documentElement.dataset.theme = originalThemeRef.current;
      }
      if (!executedRef.current && !handoffShortcutsRef.current && previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, []);

  // Handle 135ms exit-animation lifecycle: immediately rollback uncommitted theme preview on close,
  // and reset execution/theme flags + refocus input if reopened (`closing: true -> false`) before unmount.
  useEffect(() => {
    const prevClosing = wasClosingRef.current;
    wasClosingRef.current = closing;
    if (closing) {
      if (
        !committedThemeRef.current &&
        originalThemeRef.current !== null &&
        document.documentElement.dataset.theme !== originalThemeRef.current
      ) {
        document.documentElement.dataset.theme = originalThemeRef.current;
      }
      return;
    }
    if (prevClosing) {
      executedRef.current = false;
      handoffShortcutsRef.current = false;
      committedThemeRef.current = false;
      originalThemeRef.current = document.documentElement.dataset.theme ?? null;
      const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
  }, [closing]);

  // Debounced deep omni-search across Library files/content, Aexus Study cards/docs, Mission full-text & all Chat History
  // Paused while IME Pinyin composition is uncommitted, and dispatched immediately on composition commit.
  useEffect(() => {
    let timer: number | undefined;
    const invalidate = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      searchSeqRef.current += 1;
    };
    if (closing || isComposing || composingRef.current) {
      setRemoteSearching(false);
      return invalidate;
    }
    const rawTrimmed = query.trim();
    const isCommandPrefix = rawTrimmed.startsWith('>');
    const trimmed =
      rawTrimmed.startsWith('>') || rawTrimmed.startsWith('@') || rawTrimmed.startsWith('#')
        ? rawTrimmed.slice(1).trim()
        : rawTrimmed;
    const seq = ++searchSeqRef.current;
    if (!trimmed || isCommandPrefix) {
      justCommittedImeRef.current = false;
      setLibraryHits([]);
      setMessageHits([]);
      setRemoteSearching(false);
      return invalidate;
    }
    setRemoteSearching(true);
    const runImmediately = justCommittedImeRef.current;
    justCommittedImeRef.current = false;
    const fireSearch = () => {
      if (composingRef.current || closing) {
        setRemoteSearching(false);
        return;
      }
      void Promise.allSettled([
        api.call<LibrarySearchResponse>('library.search', { query: trimmed, limit: 45 }),
        api.call<MessengerResults>('messenger.search', { query: trimmed, limit: 24 }),
      ]).then(([libRes, msgRes]) => {
        if (seq !== searchSeqRef.current) return;
        setLibraryHits(libRes.status === 'fulfilled' && Array.isArray(libRes.value?.items) ? libRes.value.items : []);
        setMessageHits(msgRes.status === 'fulfilled' && Array.isArray(msgRes.value?.messages) ? msgRes.value.messages : []);
        setRemoteSearching(false);
      });
    };
    if (runImmediately) {
      fireSearch();
      return invalidate;
    }
    timer = window.setTimeout(fireSearch, 110);
    return invalidate;
  }, [query, isComposing, closing]);

  const sessionStatusSignature = useMemo(
    () =>
      sessions
        .map((s) => `${s.cardId ?? s.id}:${s.approvals?.length ? 2 : s.busy || s.acknowledging ? 1 : 0}`)
        .join('|'),
    [sessions],
  );
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  const peopleAndChannelItems = useMemo<CommandItem[]>(() => {
    const liveMap = new Map(sessionsRef.current.map((s) => [s.cardId ?? s.id, s]));
    const list: CommandItem[] = [];

    // 1. Employees
    for (const card of store.sessions) {
      if (card.deleting) continue;
      const live = liveMap.get(card.id);
      const needsApproval = Boolean(live?.approvals?.length);
      const working = Boolean(live?.busy || live?.acknowledging);
      const ready = employeeReady(card);
      list.push({
        id: `emp:${card.id}`,
        section: 'people',
        title: card.title,
        subtitle: [
          card.managementRole === 'secretary' ? uiText('Secretary') : card.group || uiText('Employee'),
          card.engine,
        ]
          .filter(Boolean)
          .join(' · '),
        keywords: `${card.title} ${card.group ?? ''} ${card.engine} ${card.managementRole ?? ''} employee chat dm`,
        badge: needsApproval
          ? uiText('Needs approval')
          : working
            ? uiText('Working')
            : undefined,
        badgeTone: needsApproval ? 'approval' : working ? 'busy' : undefined,
        employee: card,
        employeeState: needsApproval ? 'attention' : working ? 'working' : 'idle',
        feedback: {
          icon: 'comment-discussion',
          tone: 'info',
          label: uiText('Opened {0}', [card.title]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          void act('view.open', { kind: ready ? 'messages' : 'initialization', employee: card.id });
        },
      });
    }

    // 2. Groups
    for (const group of groups) {
      list.push({
        id: `grp:${group.id}`,
        section: 'people',
        title: group.name,
        subtitle: uiText('{0} members', [group.members.length]),
        keywords: `${group.name} group chat team`,
        icon: 'organization',
        badge: group.unread ? uiText('Unread') : undefined,
        badgeTone: group.unread ? 'accent' : undefined,
        feedback: {
          icon: 'organization',
          tone: 'info',
          label: uiText('Opened {0}', [group.name]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          void act('view.open', { kind: 'messages', chatId: group.id });
        },
      });
    }

    // 3. Channels
    for (const channel of channels) {
      list.push({
        id: `chn:${channel.id}`,
        section: 'channels',
        title: channel.name,
        subtitle: uiText(channel.postCount === 1 ? '{0} post' : '{0} posts', [channel.postCount]),
        keywords: `${channel.name} ${channel.kind} channel feed news`,
        channel,
        badge: channel.unreadCount > 0 ? String(channel.unreadCount) : undefined,
        badgeTone: channel.unreadCount > 0 ? 'accent' : undefined,
        feedback: {
          icon: 'broadcast',
          tone: 'info',
          label: uiText('Opened {0}', [channel.name]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          void act('view.open', { kind: 'messages', channelId: channel.id });
        },
      });
    }

    return list.map(indexCommandItem);
  }, [store.sessions, sessionStatusSignature, groups, channels, onClose, act, isZh]);

  const contextActionItems = useMemo<CommandItem[]>(
    () =>
      hubContextActions.map((action) =>
        indexCommandItem({
          id: `ctx:${action.id}`,
          section: 'context',
          title: action.title,
          subtitle: action.subtitle,
          keywords: `${action.title} ${action.subtitle ?? ''} ${action.keywords ?? ''} context action`,
          icon: action.icon ?? 'sparkle',
          shortcut: action.shortcut,
          badge: action.badge ?? (isZh ? '当前视图' : 'Context'),
          badgeTone: 'accent',
          ephemeral: true,
          run: () => {
            onClose();
            void action.run();
          },
        }),
      ),
    [hubContextActions, onClose, isZh],
  );

  const workspaceBaseSlice = useMemo(() => {
    const list: CommandItem[] = [];
    // 4. Preloaded Aexus Study Sets (instant 0ms match + idle browse)
    const preloadedSetIds = new Set<string>();
    for (const set of studySets) {
      preloadedSetIds.add(set.id);
      const count = Math.max(0, Number(set.cardCount ?? 0) || 0);
      list.push({
        id: `study-set:${set.id}`,
        section: 'study',
        title: set.title?.trim() || uiText('Study Set'),
        subtitle: `${uiText('Aexus Study')} · ${uiText(count === 1 ? '{0} card' : '{0} cards', [count])}`,
        snippet: set.description?.trim() || undefined,
        keywords: `${set.title} ${set.description ?? ''} study set mindmap flashcard fsrs reader`,
        icon: 'layers',
        badge: uiText('Study Set'),
        feedback: {
          icon: 'layers',
          tone: 'info',
          label: uiText('Opened {0}', [set.title]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          void openSearchHitInLibrary({
            id: `reader-study:${set.id}`,
            domain: 'reader',
            title: set.title,
            subtitle: uiText('Aexus Study'),
            kind: 'document',
            studySetId: set.id,
            storage: 'local',
            score: 90,
            canOpenInReader: true,
          });
        },
      });
    }

    // 5. Preloaded Cloud Hosts (instant 0ms match + idle browse)
    const preloadedHostIds = new Set<string>();
    for (const host of cloudHosts) {
      preloadedHostIds.add(host.id);
      const online = Boolean(host.status?.connected);
      list.push({
        id: `host:${host.id}`,
        section: 'hosts',
        title: host.name,
        subtitle: `${host.host} · ${host.defaultDirectory || '~'}`,
        snippet: host.notes || host.vm?.notes || undefined,
        keywords: `${host.name} ${host.host} ${host.os} ${host.distribution ?? ''} ${host.defaultDirectory} ${(host.tags ?? []).join(' ')} ${host.notes ?? ''} ${host.vm?.name ?? ''} ssh cloud host server`,
        icon: 'server-environment',
        badge: online ? uiText('Online') : uiText('SSH'),
        badgeTone: online ? 'busy' : 'accent',
        feedback: {
          icon: 'server-environment',
          tone: 'info',
          label: uiText('Opened {0}', [host.name]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          void openSearchHitInLibrary({
            id: `host:${host.id}`,
            domain: 'hosts',
            title: host.name,
            subtitle: `${host.os} · ${host.host}`,
            kind: 'folder',
            hostId: host.id,
            storage: 'remote',
            score: 90,
          });
        },
      });
    }

    // 6. Preloaded Scheduled Tasks & Persistent Missions (instant 0ms match + idle browse)
    for (const row of planRows) {
      const isMission = Boolean(row.mission);
      const assignee = row.employee?.title || row.target?.title || '';
      const statusLabel =
        row.status === 'running'
          ? uiText('Running')
          : row.status === 'attention'
            ? uiText('Attention')
            : row.status === 'paused'
              ? uiText('Paused')
              : row.status === 'completed'
                ? uiText('Completed')
                : isMission
                  ? uiText('Mission')
                  : uiText('Scheduled');
      const statusTone: CommandItem['badgeTone'] =
        row.status === 'running' ? 'busy' : row.status === 'attention' ? 'approval' : 'accent';
      const nextDate = formatShortTime(row.nextAt);
      const subtitle = [assignee, scheduleLabel(row), nextDate].filter(Boolean).join(' · ');
      const promptSnippet = row.action?.prompt?.replace(/\s+/g, ' ').trim();
      list.push({
        id: `task:${row.id}`,
        section: 'tasks',
        title: row.name,
        subtitle: subtitle || uiText(isMission ? 'Mission' : 'Schedule'),
        snippet: promptSnippet ? sliceUtf16Safe(promptSnippet, 0, 140) : undefined,
        keywords: `${row.name} ${assignee} ${row.action?.prompt ?? ''} ${row.plan?.notes ?? ''} ${(row.plan?.tags ?? []).join(' ')} ${row.status} ${row.rule?.kind ?? ''} schedule task mission cron plan`,
        icon: isMission ? 'target' : row.rule?.kind === 'event' ? 'radio-tower' : 'calendar',
        badge: statusLabel,
        badgeTone: statusTone,
        feedback: {
          icon: 'calendar',
          tone: 'info',
          label: uiText('Opened {0}', [row.name]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          if (row.mission?.id) {
            navigateMissionTarget('mission', row.mission.id);
          } else {
            navigateMissionTarget('schedule', row.id);
          }
        },
      });
    }

    return { items: list.map(indexCommandItem), preloadedSetIds, preloadedHostIds };
  }, [studySets, cloudHosts, planRows, onClose, navigateMissionTarget, isZh]);

  const missionAndDeepItems = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [];
    const { preloadedSetIds, preloadedHostIds } = workspaceBaseSlice;
    // 7. Mission Notebook Pages (preloaded titles + enriched by live full-text hits!)
    const pageById = new Map(missionPages.map((p) => [p.id, p]));
    const notebookSnippetByPageId = new Map<string, LibrarySearchItem>();
    for (const hit of libraryHits) {
      if (hit.domain === 'notebook' && hit.pageId && !notebookSnippetByPageId.has(hit.pageId)) {
        notebookSnippetByPageId.set(hit.pageId, hit);
      }
    }
    const seenMissionPageIds = new Set<string>();
    for (const mp of missionPages) {
      seenMissionPageIds.add(mp.id);
      const parentTitle = mp.parentId ? pageById.get(mp.parentId)?.title : '';
      const emoji =
        mp.icon && !mp.icon.startsWith('lucide:') && !mp.icon.startsWith('http') && mp.icon.length <= 4
          ? mp.icon
          : undefined;
      const title = mp.title?.trim() || uiText('Untitled');
      const liveHit = notebookSnippetByPageId.get(mp.id);
      list.push({
        id: `page:${mp.id}`,
        section: 'mission',
        title,
        subtitle: parentTitle ? `${uiText('Mission')} · ${parentTitle}` : uiText('Mission Notebook'),
        snippet: liveHit?.snippet,
        keywords: `${title} ${parentTitle} ${liveHit?.snippet ?? ''} mission notebook page doc note`,
        icon: 'notebook',
        emoji,
        backendScore: liveHit ? 140 + liveHit.score * 1.6 : undefined,
        feedback: {
          icon: 'notebook',
          tone: 'info',
          label: uiText('Opened {0}', [title]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          navigateMissionTarget('page', mp.id);
        },
      });
    }
    for (const [pageId, liveHit] of notebookSnippetByPageId) {
      if (seenMissionPageIds.has(pageId)) continue;
      list.push({
        id: `page:${pageId}`,
        section: 'mission',
        title: liveHit.title || uiText('Untitled'),
        subtitle: uiText('Mission Notebook'),
        snippet: liveHit.snippet,
        keywords: `${liveHit.title} ${liveHit.snippet ?? ''} mission notebook page`,
        icon: 'notebook',
        backendScore: 140 + liveHit.score * 1.6,
        ephemeral: true,
        feedback: {
          icon: 'notebook',
          tone: 'info',
          label: uiText('Opened {0}', [liveHit.title || uiText('Untitled')]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          navigateMissionTarget('page', pageId);
        },
      });
    }

    // 8. Deep Omni-Search: Library Files, Full-Text Content, Aexus Study Cards & Docs, Private Attachments
    const seenFileKeys = new Set<string>();
    // Prefer content hits over plain filename hits when both match the same file so line + snippet show.
    const sortedLibHits = [...libraryHits].sort((a, b) => {
      if (a.domain === 'content' && b.domain === 'files') return -1;
      if (a.domain === 'files' && b.domain === 'content') return 1;
      return b.score - a.score;
    });

    for (const hit of sortedLibHits) {
      if (hit.domain === 'files' || hit.domain === 'content') {
        const dedupKey = `${hit.assetId ?? ''}|${hit.assetPath ?? hit.title}`;
        if (seenFileKeys.has(dedupKey)) continue;
        seenFileKeys.add(dedupKey);
        list.push({
          id: `lib:${hit.id}`,
          section: 'files',
          title: hit.title,
          subtitle: hit.subtitle,
          snippet: hit.snippet,
          keywords: `${hit.title} ${hit.assetPath ?? ''} ${hit.subtitle} ${hit.snippet ?? ''} file library`,
          icon: fileIconName(hit.kind, hit.title),
          badge: hit.line ? uiText('Line {0}', [hit.line]) : uiText('File'),
          backendScore: 135 + hit.score * 1.7,
          ephemeral: true,
          feedback: {
            icon: fileIconName(hit.kind, hit.title),
            tone: 'info',
            label: uiText('Opened {0}', [hit.title]),
            durationMs: 1600,
          },
          run: () => {
            onClose();
            void openSearchHitInLibrary(hit);
          },
        });
      } else if (hit.domain === 'reader') {
        if (hit.studySetId && !hit.cardId && preloadedSetIds.has(hit.studySetId)) continue;
        const isCard = Boolean(hit.cardId || hit.id.startsWith('reader-card:'));
        const isSet = Boolean(hit.studySetId && !isCard);
        list.push({
          id: `study:${hit.id}`,
          section: 'study',
          title: hit.title,
          subtitle: hit.subtitle,
          snippet: hit.snippet,
          keywords: `${hit.title} ${hit.subtitle} ${hit.snippet ?? ''} study reader card mindmap document`,
          icon: isCard ? 'note' : isSet ? 'layers' : 'book',
          badge: isCard ? uiText('Study Card') : isSet ? uiText('Study Set') : uiText('Document'),
          backendScore: 150 + hit.score * 1.7,
          ephemeral: true,
          feedback: {
            icon: isCard ? 'note' : 'book',
            tone: 'info',
            label: uiText('Opened {0}', [hit.title]),
            durationMs: 1600,
          },
          run: () => {
            onClose();
            void openSearchHitInLibrary(hit);
          },
        });
      } else if (hit.domain === 'hosts' && hit.hostId && !preloadedHostIds.has(hit.hostId)) {
        list.push({
          id: `host:${hit.hostId}`,
          section: 'hosts',
          title: hit.title,
          subtitle: hit.subtitle,
          snippet: hit.snippet,
          keywords: `${hit.title} ${hit.subtitle} ${hit.snippet ?? ''} cloud host ssh`,
          icon: 'server-environment',
          badge: uiText('SSH'),
          backendScore: 145 + hit.score * 1.6,
          ephemeral: true,
          run: () => {
            onClose();
            void openSearchHitInLibrary(hit);
          },
        });
      } else if (hit.domain === 'conversations' && hit.id.startsWith('direct-file:') && hit.conversation) {
        list.push({
          id: `att:${hit.id}`,
          section: 'messages',
          title: hit.title,
          subtitle: hit.subtitle,
          keywords: `${hit.title} ${hit.subtitle} attachment file chat`,
          icon: fileIconName(hit.kind, hit.title),
          badge: uiText('Attachment'),
          backendScore: 140 + hit.score * 1.5,
          ephemeral: true,
          run: () => {
            onClose();
            if (hit.messageId && messenger) {
              void messenger.navigate({ conversation: hit.conversation!, id: hit.messageId });
            } else if (hit.employeeId) {
              void act('view.open', { kind: 'messages', employee: hit.employeeId });
            }
          },
        });
      }
    }

    // 9. Deep Omni-Search: All Chat History (Private Chats, Group Chats & Channel Posts via messenger.search)
    for (const msg of messageHits) {
      const preview = plainMessagePreview(msg.text || '') || msg.news?.title || msg.files?.[0]?.name || uiText('Message');
      const kindBadge = msg.conversation.startsWith('group:')
        ? uiText('Group')
        : msg.conversation.startsWith('channel:')
          ? uiText('Channel')
          : uiText('Private');
      const timeText = formatShortTime(msg.createdAt);
      const subtitle = [msg.conversationTitle, msg.author, timeText].filter(Boolean).join(' · ');
      list.push({
        id: `msg:${msg.conversation}:${msg.id}`,
        section: 'messages',
        title: preview.length > 90 ? `${sliceUtf16Safe(preview, 0, 90)}…` : sliceUtf16Safe(preview, 0, 90),
        subtitle,
        keywords: `${preview} ${msg.conversationTitle} ${msg.author} message chat history`,
        icon: msg.conversation.startsWith('group:')
          ? 'organization'
          : msg.conversation.startsWith('channel:')
            ? 'broadcast'
            : 'comment-discussion',
        badge: kindBadge,
        backendScore: 225,
        ephemeral: true,
        feedback: {
          icon: 'comment-discussion',
          tone: 'info',
          label: uiText('Opened {0}', [msg.conversationTitle]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          if (messenger) {
            void messenger.navigate({ conversation: msg.conversation, id: msg.id });
          } else {
            const [kind, id] = msg.conversation.split(':');
            void act('view.open', {
              kind: 'messages',
              ...(kind === 'group' ? { chatId: id } : kind === 'channel' ? { channelId: id } : { employee: id }),
            });
          }
        },
      });
    }

    return list.map(indexCommandItem);
  }, [missionPages, libraryHits, messageHits, workspaceBaseSlice, onClose, navigateMissionTarget, messenger, act, isZh]);

  const commandAndThemeItems = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [];
    // 10. Navigation
    if (canBack && onBack) {
      list.push({
        id: 'nav:back',
        section: 'navigation',
        title: uiText('Navigate back'),
        subtitle: uiText('Return to previous view'),
        keywords: 'back previous history navigation return',
        icon: 'arrow-left',
        shortcut: `${modKey}[`,
        run: () => {
          onClose();
          onBack();
        },
      });
    }
    if (canForward && onForward) {
      list.push({
        id: 'nav:forward',
        section: 'navigation',
        title: uiText('Navigate forward'),
        subtitle: uiText('Return to next view'),
        keywords: 'forward next history navigation',
        icon: 'arrow-right',
        shortcut: `${modKey}]`,
        run: () => {
          onClose();
          onForward();
        },
      });
    }
    list.push(
      {
        id: 'nav:library',
        section: 'navigation',
        title: uiText('Library'),
        subtitle: uiText('Files, Aexus Study & Cloud Hosts'),
        keywords: 'library files reader study hosts workspaces',
        icon: 'library',
        shortcut: `${modKey}1`,
        feedback: {
          icon: 'library',
          tone: 'info',
          label: uiText('Switched to {0}', [uiText('Library')]),
          durationMs: 1500,
        },
        run: () => {
          onClose();
          void act('view.select', { id: 'library' });
        },
      },
      {
        id: 'nav:library-hosts',
        section: 'navigation',
        title: uiText('Cloud Hosts'),
        subtitle: uiText('Browse connected SSH servers & permissions'),
        keywords: 'cloud hosts ssh remote servers library',
        icon: 'server-environment',
        feedback: {
          icon: 'server-environment',
          tone: 'info',
          label: uiText('Opened {0}', [uiText('Cloud Hosts')]),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          void act('view.open', { kind: 'library', librarySection: 'hosts' });
        },
      },
      {
        id: 'nav:messages',
        section: 'navigation',
        title: uiText('Bots'),
        subtitle: uiText('Employees, Groups & Channels'),
        keywords: 'bots bot message chat inbox dm groups channels',
        icon: 'comment-discussion',
        shortcut: `${modKey}2`,
        feedback: {
          icon: 'comment-discussion',
          tone: 'info',
          label: uiText('Switched to {0}', [uiText('Bots')]),
          durationMs: 1500,
        },
        run: () => {
          onClose();
          void act('view.select', { id: 'messages' });
        },
      },
      {
        id: 'nav:mission',
        section: 'navigation',
        title: uiText('Mission'),
        subtitle: uiText('Notebook pages, databases & schedules'),
        keywords: 'mission plan notebook docs tasks schedules',
        icon: 'calendar',
        shortcut: `${modKey}3`,
        feedback: {
          icon: 'calendar',
          tone: 'info',
          label: uiText('Switched to {0}', [uiText('Mission')]),
          durationMs: 1500,
        },
        run: () => {
          onClose();
          void act('view.select', { id: 'plan' });
        },
      },
    );

    // 11. Quick Actions
    list.push(
      {
        id: 'act:focus',
        section: 'actions',
        title: uiText(focusMode ? 'Exit focus mode' : 'Enter focus mode'),
        subtitle: uiText('Hide sidebars for distraction-free reading and writing'),
        keywords: 'focus zen mode distraction free sidebar collapse expand',
        icon: focusMode ? 'screen-normal' : 'screen-full',
        shortcut: `${modKey}⇧\\`,
        run: () => {
          onClose();
          onToggleFocusMode();
        },
      },
      {
        id: 'act:new-employee',
        section: 'actions',
        title: uiText('Create employee'),
        subtitle: uiText('Add a new AI teammate to your workspace'),
        keywords: 'new create employee agent teammate hire',
        icon: 'person-add',
        run: () => {
          onClose();
          void act('view.open', { kind: 'employee' });
        },
      },
      {
        id: 'act:settings',
        section: 'actions',
        title: uiText('Settings'),
        subtitle: uiText('Appearance, language, models & wallpapers'),
        keywords: 'settings preferences config theme language wallpaper',
        icon: 'settings-gear',
        run: () => {
          onClose();
          void act('view.open', { kind: 'settings' });
        },
      },
      {
        id: 'act:shared-files',
        section: 'actions',
        title: uiText('Files and assets'),
        subtitle: uiText('Toggle the shared files drawer'),
        keywords: 'shared files assets drawer folder',
        icon: 'folder-opened',
        feedback: {
          icon: 'folder-opened',
          tone: 'info',
          label: uiText(view.shared ? 'Shared files closed' : 'Shared files opened'),
          durationMs: 1600,
        },
        run: () => {
          onClose();
          void act('view.shared', { enabled: !view.shared });
        },
      },
      {
        id: 'act:refresh-hosts',
        section: 'actions',
        title: uiText('Refresh host status'),
        subtitle: uiText('Check SSH connectivity for connected cloud hosts'),
        keywords: 'cloud hosts ssh refresh status check',
        icon: 'refresh',
        run: () => {
          onClose();
          onRefreshHosts();
          emitAmbientFeedback({
            icon: 'refresh',
            tone: 'accent',
            label: uiText('Checking hosts…'),
          });
        },
      },
      {
        id: 'act:shortcuts',
        section: 'actions',
        title: uiText('Keyboard shortcuts'),
        subtitle: uiText('View all navigation and messaging shortcuts'),
        keywords: 'keyboard shortcuts keys help cheatsheet hotkeys',
        icon: 'zap',
        shortcut: `${modKey}/`,
        run: () => {
          onClose();
          onOpenShortcuts();
        },
      },
    );

    // 12. Instant Theme Switcher
    for (const preset of QUICK_THEMES) {
      const label = uiText(THEME_LABELS[preset.id]);
      const isCurrent = currentTheme === preset.id;
      list.push({
        id: `theme:${preset.id}`,
        section: 'themes',
        title: uiText('Theme · {0}', [label]),
        subtitle: isCurrent ? uiText('Current theme') : uiText('Switch active view appearance'),
        keywords: `theme color appearance dark light ${preset.id} ${label}`,
        swatch: preset.swatch,
        badge: isCurrent ? '✓' : undefined,
        badgeTone: isCurrent ? 'accent' : undefined,
        run: () => {
          onClose();
          void act('settings.set', {
            ...(activeMode === 'messages' ? { theme: preset.id } : {}),
            viewAppearance: { [activeMode]: { theme: preset.id } },
          });
          emitAmbientFeedback({
            icon: 'color-mode',
            tone: 'accent',
            label: uiText('Theme · {0}', [label]),
          });
        },
      });
    }

    return list.map(indexCommandItem);
  }, [
    view.shared,
    focusMode,
    canBack,
    canForward,
    onBack,
    onForward,
    activeMode,
    currentTheme,
    modKey,
    act,
    onClose,
    onToggleFocusMode,
    onOpenShortcuts,
    onRefreshHosts,
    isZh,
  ]);

  const items = useMemo<CommandItem[]>(
    () => [
      ...contextActionItems,
      ...peopleAndChannelItems,
      ...workspaceBaseSlice.items,
      ...missionAndDeepItems,
      ...commandAndThemeItems,
    ],
    [contextActionItems, peopleAndChannelItems, workspaceBaseSlice.items, missionAndDeepItems, commandAndThemeItems],
  );

  const { filtered, sections, scopeCounts } = useMemo(() => {
    const rawQ = query.trim();
    const prefixChar = rawQ.length > 0 && (rawQ[0] === '>' || rawQ[0] === '@' || rawQ[0] === '#') ? rawQ[0] : '';
    const q = prefixChar ? rawQ.slice(1).trim() : rawQ;
    const effectiveScope: SearchScope =
      prefixChar === '>'
        ? 'commands'
        : prefixChar === '@'
          ? 'messages'
          : prefixChar === '#'
            ? 'mission'
            : scope;
    const counts: Record<SearchScope, number> = {
      all: 0,
      files: 0,
      study: 0,
      messages: 0,
      hosts: 0,
      tasks: 0,
      mission: 0,
      commands: 0,
    };

    if (!q && !prefixChar) {
      for (const item of items) {
        if (item.ephemeral && item.section !== 'context') continue;
        counts.all++;
        for (const opt of SCOPE_OPTIONS) {
          if (opt.id !== 'all' && sectionMatchesScope(item.section, opt.id)) {
            counts[opt.id]++;
          }
        }
      }

      const itemById = new Map(items.map((item) => [item.id, item]));
      const recentItems =
        scope === 'all'
          ? mruIds
              .map((id) => itemById.get(id))
              .filter((item): item is CommandItem => Boolean(item && !item.ephemeral))
              .slice(0, MAX_MRU_VISIBLE)
          : [];
      const recentSet = new Set(recentItems.map((item) => item.id));

      const flat: CommandItem[] = [];
      const grouped: Array<{ section: CommandSection; entries: Array<{ item: CommandItem; flatIndex: number }> }> = [];

      // Surface active view context actions right at the top when idle.
      if (scope === 'all' || scope === 'commands') {
        const ctxMatches = items.filter((item) => item.section === 'context').slice(0, 4);
        if (ctxMatches.length) {
          grouped.push({
            section: 'context',
            entries: ctxMatches.map((item) => {
              const flatIndex = flat.length;
              flat.push(item);
              return { item, flatIndex };
            }),
          });
        }
      }

      if (recentItems.length) {
        grouped.push({
          section: 'recent',
          entries: recentItems.map((item) => {
            const flatIndex = flat.length;
            flat.push(item);
            return { item, flatIndex };
          }),
        });
      }

      for (const sec of IDLE_SECTION_ORDER) {
        if (sec === 'context') continue;
        if (!sectionMatchesScope(sec, scope)) continue;
        const cap = scope !== 'all' ? 12 : sec === 'themes' ? 4 : sec === 'people' ? 5 : sec === 'navigation' || sec === 'actions' ? 5 : 3;
        const matches = items
          .filter((item) => item.section === sec && !item.ephemeral && !recentSet.has(item.id))
          .slice(0, cap);
        if (!matches.length) continue;
        grouped.push({
          section: sec,
          entries: matches.map((item) => {
            const flatIndex = flat.length;
            flat.push(item);
            return { item, flatIndex };
          }),
        });
      }
      return { filtered: flat, sections: grouped, scopeCounts: counts };
    }

    const qLower = q.toLowerCase();
    const normQ = qLower.replace(/[-_./:]+/g, ' ').trim();
    const qTokens = (normQ || qLower).split(/\s+/).filter(Boolean);
    const mruRank = new Map(mruIds.map((id, idx) => [id, MAX_MRU_STORED - idx]));
    const allMatched: Array<{ item: CommandItem; score: number }> = [];

    for (const item of items) {
      const localScore = q ? fuzzyScoreItem(qLower, normQ, qTokens, item) : 100;
      const effectiveBase =
        item.backendScore !== undefined ? Math.max(localScore, item.backendScore) : localScore;
      if (effectiveBase <= 0) continue;
      const boost = mruRank.get(item.id) ?? 0;
      const score = effectiveBase + boost;
      allMatched.push({ item, score });

      counts.all++;
      for (const opt of SCOPE_OPTIONS) {
        if (opt.id !== 'all' && sectionMatchesScope(item.section, opt.id)) {
          counts[opt.id]++;
        }
      }
    }

    const scopedMatched = allMatched
      .filter((entry) =>
        prefixChar === '#'
          ? entry.item.section === 'channels' || entry.item.section === 'mission'
          : sectionMatchesScope(entry.item.section, effectiveScope),
      )
      .sort((a, b) => b.score - a.score);

    // Group by section while preserving global relevance order (section with highest top hit comes first!)
    const bySection = new Map<Exclude<CommandSection, 'recent'>, Array<{ item: CommandItem; score: number }>>();
    for (const entry of scopedMatched) {
      const bucket = bySection.get(entry.item.section);
      if (bucket) bucket.push(entry);
      else bySection.set(entry.item.section, [entry]);
    }

    const orderedSections = [...bySection.entries()].sort(
      (a, b) => (b[1][0]?.score ?? 0) - (a[1][0]?.score ?? 0),
    );

    const flat: CommandItem[] = [];
    const grouped: Array<{ section: CommandSection; entries: Array<{ item: CommandItem; flatIndex: number }> }> = [];
    const perSectionCap = scope === 'all' ? 8 : 25;

    for (const [sec, bucket] of orderedSections) {
      const slice = bucket.slice(0, perSectionCap);
      grouped.push({
        section: sec,
        entries: slice.map(({ item }) => {
          const flatIndex = flat.length;
          flat.push(item);
          return { item, flatIndex };
        }),
      });
    }

    return { filtered: flat, sections: grouped, scopeCounts: counts };
  }, [items, query, scope, mruIds]);

  useSelectionMotion(
    scopesRef,
    '.spotlight-scope-pill.is-active',
    `${scope}:${query.trim() ? 'q' : 'idle'}:${SCOPE_OPTIONS.map((o) => scopeCounts[o.id]).join(',')}`,
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope]);

  useEffect(() => {
    if (activeIndex >= filtered.length && filtered.length > 0) {
      setActiveIndex(filtered.length - 1);
    }
  }, [activeIndex, filtered.length]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, filtered.length]);

  // Raycast-style live theme preview while highlighting theme:* items (reverted cleanly if dismissed).
  useEffect(() => {
    if (closing || committedThemeRef.current) return;
    const item = filtered[activeIndex];
    if (item?.id.startsWith('theme:')) {
      document.documentElement.dataset.theme = item.id.slice(6);
    } else if (
      originalThemeRef.current !== null &&
      document.documentElement.dataset.theme !== originalThemeRef.current
    ) {
      document.documentElement.dataset.theme = originalThemeRef.current;
    }
  }, [activeIndex, filtered, closing]);

  useEffect(() => {
    if (closing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event) || composingRef.current) return;
      const inPostCompositionGuard = performance.now() - lastCompositionEndRef.current < 40;
      if (event.key === 'Escape') {
        if (inPostCompositionGuard) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'Tab') {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        if (inPostCompositionGuard) return;
        const currentIdx = SCOPE_OPTIONS.findIndex((opt) => opt.id === scope);
        const step = event.shiftKey ? -1 : 1;
        const nextIdx = ((currentIdx < 0 ? 0 : currentIdx) + step + SCOPE_OPTIONS.length) % SCOPE_OPTIONS.length;
        const nextScope = SCOPE_OPTIONS[nextIdx].id;
        setScope(nextScope);
        inputRef.current?.focus({ preventScroll: true });
        if (scopeRafRef.current !== null) {
          cancelAnimationFrame(scopeRafRef.current);
        }
        scopeRafRef.current = requestAnimationFrame(() => {
          scopeRafRef.current = null;
          scopesRef.current
            ?.querySelector<HTMLElement>(`[data-spotlight-scope="${nextScope}"]`)
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
        return;
      }
      if (inPostCompositionGuard && event.key === 'Enter') {
        event.preventDefault();
        return;
      }
      const nextDown =
        event.key === 'ArrowDown' ||
        (event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'n');
      const nextUp =
        event.key === 'ArrowUp' ||
        (event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'p');

      if (nextDown) {
        event.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (nextUp) {
        event.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (event.key === 'Home') {
        event.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex(Math.max(0, filtered.length - 1));
      } else if (event.key === 'Enter' && filtered[activeIndex]) {
        event.preventDefault();
        executeItem(filtered[activeIndex]);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [filtered, activeIndex, scope, onClose, executeItem, closing]);

  const isSearching = Boolean(query.trim());
  const handleHoverIndex = useCallback((idx: number) => {
    if (!keyboardNavRef.current) setActiveIndex(idx);
  }, []);

  return (
    <CanvasMotion.Provider value={animate}>
      <div
        className="spotlight-backdrop"
        data-phase={closing ? 'exit' : undefined}
        onMouseDown={(event) => {
          if (!closing && event.target === event.currentTarget) onClose();
        }}
      >
        <section
          className="spotlight-dialog"
          data-phase={closing ? 'exit' : undefined}
          role="dialog"
          aria-modal={closing ? undefined : true}
          aria-label={uiText('Command palette')}
        >
          <div className="spotlight-input-row">
            <Icon name="search" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={filtered[activeIndex] ? `${listId}-${activeIndex}` : undefined}
              aria-label={uiText('Search files, Study cards, chats, hosts, tasks, or commands…')}
              placeholder={uiText('Search files, Study cards, chats, hosts, tasks, or commands…')}
              value={query}
              onCompositionStart={() => {
                composingRef.current = true;
                setIsComposing(true);
              }}
              onCompositionEnd={(event) => {
                composingRef.current = false;
                lastCompositionEndRef.current = performance.now();
                justCommittedImeRef.current = true;
                setIsComposing(false);
                setQuery(event.currentTarget.value);
              }}
              onChange={(event) => setQuery(event.target.value)}
            />
            {remoteSearching && (
              <span className="spotlight-searching" role="status" aria-live="polite">
                {uiText('Searching…')}
              </span>
            )}
            {query && (
              <button
                type="button"
                className="spotlight-clear"
                aria-label={uiText('Clear search')}
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                <Icon name="close" />
              </button>
            )}
            <kbd className="spotlight-kbd">Esc</kbd>
          </div>

          <div ref={scopesRef} className="spotlight-scopes" role="tablist" aria-label={uiText('Search scope')}>
            {SCOPE_OPTIONS.map((opt) => {
              const count = scopeCounts[opt.id];
              const isSelected = scope === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-spotlight-scope={opt.id}
                  className={`spotlight-scope-pill${isSelected ? ' is-active' : ''}`}
                  onClick={() => {
                    setScope(opt.id);
                    inputRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <span>{isZh ? opt.zhLabel : uiText(opt.label)}</span>
                  {isSearching && count > 0 && <small>{count}</small>}
                </button>
              );
            })}
          </div>

          <div
            ref={listRef}
            id={listId}
            className="spotlight-results"
            role="listbox"
            onMouseMove={() => {
              keyboardNavRef.current = false;
            }}
            onPointerDownCapture={(e) => handleTelegramRipplePointerDown(e, '.spotlight-row')}
            onClickCapture={(e) => handleTelegramRippleClick(e, '.spotlight-row')}
          >
            {!filtered.length ? (
              <div className="spotlight-empty">
                <Icon name="search" />
                <strong>
                  {remoteSearching
                    ? uiText('Searching across Library, Study, Chats & Tasks…')
                    : uiText('No matching results')}
                </strong>
                {!remoteSearching && (
                  <small>
                    {uiText('Try searching a filename, Study card, chat message, host, task, or command.')}
                  </small>
                )}
              </div>
            ) : (
              sections.map((group) => (
                <div key={group.section} className="spotlight-group" data-spotlight-section={group.section}>
                  <div className="spotlight-group-header">
                    <span className="spotlight-group-label">{uiText(SECTION_LABELS[group.section])}</span>
                    {!isSearching && group.section === 'recent' && (
                      <button
                        type="button"
                        className="spotlight-group-clear"
                        aria-label={uiText('Clear recent')}
                        onClick={clearMru}
                      >
                        {uiText('Clear')}
                      </button>
                    )}
                  </div>
                  {group.entries.map(({ item, flatIndex }) => (
                    <SpotlightRow
                      key={`${group.section}:${item.id}`}
                      id={`${listId}-${flatIndex}`}
                      section={group.section}
                      item={item}
                      flatIndex={flatIndex}
                      isActive={flatIndex === activeIndex}
                      query={query}
                      onHoverIndex={handleHoverIndex}
                      onExecute={executeItem}
                    />
                  ))}
                </div>
              ))
            )}
          </div>

          <footer className="spotlight-footer" aria-hidden="true">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> {isZh ? '选择' : uiText('Navigate')}
            </span>
            <span>
              <kbd>↵</kbd> {isZh ? '打开' : uiText('Open')}
            </span>
            <span data-spotlight-tab-hint="true">
              <kbd>Tab</kbd> {isZh ? '切换域' : 'Scope'}
            </span>
            <span>
              <kbd>Esc</kbd> {isZh ? '关闭' : uiText('Close')}
            </span>
            <span className="spotlight-footer-right">
              {isSearching ? (
                <span className="spotlight-result-count">
                  {uiText(filtered.length === 1 ? '{0} result' : '{0} results', [filtered.length])}
                </span>
              ) : (
                <>
                  <kbd>{modCap}</kbd>
                  <kbd>/</kbd> {uiText('All shortcuts')}
                </>
              )}
            </span>
          </footer>
        </section>
      </div>
    </CanvasMotion.Provider>
  );
}
