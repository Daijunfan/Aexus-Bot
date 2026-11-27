import { memo, useEffect, useMemo, useRef } from 'react';
import '../mission-notebook/mission-native.css';
import type { Store } from '../../../shared/types';
import type { ViewState } from '../../../shared/view';
import MissionNotebookApp, { ErrorBoundary } from '../mission-notebook/App';
import { contentColorStyle } from '../mission-notebook/appearance';
import { preloadNativePage } from '../mission-notebook/components/loadContent';
import { ensureNativeMissionAdapter } from '../mission-notebook/hostAdapter';
import { WorkspaceProvider } from '../mission-notebook/store';
import { MISSION_TARGET_JUMP_EVENT } from '../chat/MessageVisualCard';
import {
  consumeHubRouteTarget,
  getHubRouteTarget,
  HUB_OPEN_ENTITY_EVENT,
  parseHubEntityUri,
  subscribeHubRouteTargets,
  type HubOpenEntityEventDetail,
} from '../navigation/hubRouter';
import { useI18n } from '../i18n';

const DARK_THEMES = new Set(['black', 'space', 'midnight', 'sage', 'graphite']);

type MissionRouteTarget = {
  pageId?: string;
  blockId?: string;
  scheduleId?: string;
  missionId?: string;
};

type MissionViewProps = {
  store: Store;
  view: ViewState;
  act: (command: string, args?: Record<string, unknown>) => Promise<any>;
  active?: boolean;
};

const MissionViewInner = memo(function MissionViewInner({
  store,
  view,
  act: _act,
  active = true,
  language,
}: MissionViewProps & { language: string }) {
  const adapter = useMemo(() => ensureNativeMissionAdapter(), []);

  const planAppearance = store.preferences?.viewAppearance?.plan;
  const shellTheme = store.preferences?.shellTheme;
  const planThemeName = planAppearance?.theme ?? store.preferences?.theme ?? 'black';
  const isDark = shellTheme ? shellTheme === 'dark' : DARK_THEMES.has(planThemeName);
  const contentColors = useMemo(() => contentColorStyle(isDark ? 'dark' : 'light'), [isDark]);

  const activeRef = useRef(active);
  activeRef.current = active;
  const pendingTargetRef = useRef<MissionRouteTarget | null>(null);
  const lastDispatchedJumpRef = useRef<{ cmd: string; at: number } | null>(null);

  useEffect(() => {
    if (active) preloadNativePage();
  }, [active]);

  useEffect(() => {
    const dispatchAdapterCommandOnce = (cmd: string) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (
        lastDispatchedJumpRef.current &&
        lastDispatchedJumpRef.current.cmd === cmd &&
        now - lastDispatchedJumpRef.current.at < 80
      ) {
        return;
      }
      lastDispatchedJumpRef.current = { cmd, at: now };
      adapter.dispatchCommand(cmd);
    };

    const dispatchTarget = (target: MissionRouteTarget) => {
      if (target.pageId) {
        if (target.pageId === 'home') {
          dispatchAdapterCommandOnce('home');
        } else {
          const cleanBlock = target.blockId?.trim() || '';
          const cmd = cleanBlock ? `open-page:${target.pageId}#${cleanBlock}` : `open-page:${target.pageId}`;
          dispatchAdapterCommandOnce(cmd);
        }
      }
      if (target.scheduleId) dispatchAdapterCommandOnce(`open-schedule:${target.scheduleId}`);
      if (target.missionId) dispatchAdapterCommandOnce(`open-mission:${target.missionId}`);
    };

    const applyOrQueueTarget = (raw: MissionRouteTarget) => {
      const target: MissionRouteTarget = {
        pageId: typeof raw.pageId === 'string' && raw.pageId.trim() ? raw.pageId.trim() : undefined,
        blockId: typeof raw.blockId === 'string' && raw.blockId.trim() ? raw.blockId.trim() : undefined,
        scheduleId: typeof raw.scheduleId === 'string' && raw.scheduleId.trim() ? raw.scheduleId.trim() : undefined,
        missionId: typeof raw.missionId === 'string' && raw.missionId.trim() ? raw.missionId.trim() : undefined,
      };
      if (!target.pageId && !target.scheduleId && !target.missionId) return;
      if (!activeRef.current || !adapter.isReady()) {
        pendingTargetRef.current = target;
        return;
      }
      pendingTargetRef.current = null;
      dispatchTarget(target);
    };

    const flushPendingNavigation = () => {
      if (!activeRef.current || !adapter.isReady() || !pendingTargetRef.current) return;
      const target = pendingTargetRef.current;
      pendingTargetRef.current = null;
      dispatchTarget(target);
    };

    const onHubEntityEvent = (event: Event) => {
      const detail = (event as CustomEvent<HubOpenEntityEventDetail | undefined>).detail;
      if (!detail || detail.mode === 'peek') return;
      const ref = detail.ref ?? (detail.uri ? parseHubEntityUri(detail.uri) : null);
      if (!ref || ref.kind !== 'mission') return;
      applyOrQueueTarget({
        pageId: ref.pageId || (!ref.scheduleId && !ref.missionId ? 'home' : undefined),
        blockId: ref.blockId,
        scheduleId: ref.scheduleId,
        missionId: ref.missionId,
      });
    };

    const onJumpEvent = (event: Event) => {
      const detail = (event as CustomEvent<MissionRouteTarget | undefined>).detail;
      if (detail) applyOrQueueTarget(detail);
    };

    const consumeStoreMissionIntent = () => {
      const intent = getHubRouteTarget('mission');
      if (!intent || intent.entityRef.kind !== 'mission') return;
      consumeHubRouteTarget('mission', intent.intentId);
      const ref = intent.entityRef;
      applyOrQueueTarget({
        pageId: ref.pageId || (!ref.scheduleId && !ref.missionId ? 'home' : undefined),
        blockId: ref.blockId,
        scheduleId: ref.scheduleId,
        missionId: ref.missionId,
      });
    };

    const offReady = adapter.onReady(flushPendingNavigation);
    const offRouteStore = subscribeHubRouteTargets(consumeStoreMissionIntent);
    window.addEventListener(HUB_OPEN_ENTITY_EVENT, onHubEntityEvent);
    window.addEventListener(MISSION_TARGET_JUMP_EVENT, onJumpEvent);
    consumeStoreMissionIntent();
    if (active && adapter.isReady()) {
      flushPendingNavigation();
    }
    return () => {
      offReady();
      offRouteStore();
      window.removeEventListener(HUB_OPEN_ENTITY_EVENT, onHubEntityEvent);
      window.removeEventListener(MISSION_TARGET_JUMP_EVENT, onJumpEvent);
    };
  }, [active, adapter, view.revision]);

  return (
    <section
      className="mission-workspace mission-notebook-mode"
      data-tone={isDark ? 'dark' : 'light'}
      data-view-frozen={!active ? 'true' : undefined}
      /* Keep-alive compositor freeze (avoids contentVisibility: 'hidden' DisplayLock layout teardown on switch) */
      style={!active ? { ...contentColors, contain: 'layout style paint' } : contentColors}
      aria-label={language === 'zh-CN' ? 'Mission 笔记本' : 'Mission Notebook'}
      hidden={!active}
      inert={!active}
    >
      <ErrorBoundary>
        <WorkspaceProvider>
          <MissionNotebookApp embeddedHost active={active} hostTone={isDark ? 'dark' : 'light'} />
        </WorkspaceProvider>
      </ErrorBoundary>
      <div id="aexus-mission-portal" />
    </section>
  );
}, (prev, next) => {
  if (!prev.active && !next.active) return true;
  return (
    prev.active === next.active &&
    prev.language === next.language &&
    prev.view === next.view &&
    prev.act === next.act &&
    prev.store.preferences?.language === next.store.preferences?.language &&
    prev.store.preferences?.shellTheme === next.store.preferences?.shellTheme &&
    prev.store.preferences?.theme === next.store.preferences?.theme &&
    prev.store.preferences?.themeColor === next.store.preferences?.themeColor &&
    prev.store.preferences?.viewAppearance?.plan?.theme ===
      next.store.preferences?.viewAppearance?.plan?.theme &&
    prev.store.preferences?.viewAppearance?.plan?.themeColor ===
      next.store.preferences?.viewAppearance?.plan?.themeColor
  );
});

export const MissionView = memo(function MissionView(props: MissionViewProps) {
  const { language } = useI18n();
  return <MissionViewInner {...props} language={language} />;
});
