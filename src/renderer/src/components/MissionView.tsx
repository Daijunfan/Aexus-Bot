import { memo, useEffect, useMemo, useRef } from 'react';
import '../mission-notebook/mission-native.css';
import type { Store } from '../../../shared/types';
import type { ViewState } from '../../../shared/view';
import MissionNotebookApp, { ErrorBoundary } from '../mission-notebook/App';
import { contentColorStyle } from '../mission-notebook/appearance';
import { preloadNativePage } from '../mission-notebook/components/loadContent';
import { ensureNativeMissionAdapter } from '../mission-notebook/hostAdapter';
import { WorkspaceProvider } from '../mission-notebook/store';
import { MISSION_TARGET_BLOCK_KEY, MISSION_TARGET_JUMP_EVENT, MISSION_TARGET_JUMP_KEY } from '../chat/MessageVisualCard';
import { useI18n } from '../i18n';

const DARK_THEMES = new Set(['black', 'space', 'midnight', 'sage']);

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
  const planThemeName = planAppearance?.theme ?? store.preferences?.theme ?? 'black';
  const isDark = DARK_THEMES.has(planThemeName);
  const contentColors = useMemo(() => contentColorStyle(isDark ? 'dark' : 'light'), [isDark]);

  const activeRef = useRef(active);
  activeRef.current = active;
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

    const dispatchPageJumpOnce = (pageId: string, blockId?: string | null) => {
      if (pageId === 'home') {
        dispatchAdapterCommandOnce('home');
        return;
      }
      const cleanBlock = typeof blockId === 'string' && blockId.trim() ? blockId.trim() : '';
      const cmd = cleanBlock ? `open-page:${pageId}#${cleanBlock}` : `open-page:${pageId}`;
      dispatchAdapterCommandOnce(cmd);
    };

    const flushPendingNavigation = () => {
      if (!activeRef.current || !adapter.isReady()) return;
      try {
        const pendingPageId = sessionStorage.getItem(MISSION_TARGET_JUMP_KEY);
        const pendingBlockId = sessionStorage.getItem(MISSION_TARGET_BLOCK_KEY);
        if (pendingPageId) {
          sessionStorage.removeItem(MISSION_TARGET_JUMP_KEY);
          sessionStorage.removeItem(MISSION_TARGET_BLOCK_KEY);
          dispatchPageJumpOnce(pendingPageId, pendingBlockId);
        }
        const pendingScheduleId = sessionStorage.getItem('aexus.missionTargetScheduleId');
        if (pendingScheduleId) {
          sessionStorage.removeItem('aexus.missionTargetScheduleId');
          dispatchAdapterCommandOnce(`open-schedule:${pendingScheduleId}`);
        }
        const pendingMissionId = sessionStorage.getItem('aexus.missionTargetMissionId');
        if (pendingMissionId) {
          sessionStorage.removeItem('aexus.missionTargetMissionId');
          dispatchAdapterCommandOnce(`open-mission:${pendingMissionId}`);
        }
      } catch {
        /* Ignore storage errors. */
      }
    };

    const onJumpEvent = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          pageId?: string;
          blockId?: string;
          scheduleId?: string;
          missionId?: string;
        }>
      ).detail;
      const pageId = typeof detail?.pageId === 'string' ? detail.pageId.trim() : '';
      const blockId = typeof detail?.blockId === 'string' && detail.blockId.trim() ? detail.blockId.trim() : '';
      const scheduleId = typeof detail?.scheduleId === 'string' ? detail.scheduleId.trim() : '';
      const missionId = typeof detail?.missionId === 'string' ? detail.missionId.trim() : '';
      if (!pageId && !scheduleId && !missionId) return;

      if (!activeRef.current || !adapter.isReady()) {
        try {
          if (pageId) {
            sessionStorage.setItem(MISSION_TARGET_JUMP_KEY, pageId);
            if (blockId) {
              sessionStorage.setItem(MISSION_TARGET_BLOCK_KEY, blockId);
            } else {
              sessionStorage.removeItem(MISSION_TARGET_BLOCK_KEY);
            }
          }
          if (scheduleId) sessionStorage.setItem('aexus.missionTargetScheduleId', scheduleId);
          if (missionId) sessionStorage.setItem('aexus.missionTargetMissionId', missionId);
        } catch {
          /* Ignore storage errors. */
        }
        return;
      }
      try {
        if (pageId) {
          sessionStorage.removeItem(MISSION_TARGET_JUMP_KEY);
          sessionStorage.removeItem(MISSION_TARGET_BLOCK_KEY);
        }
        if (scheduleId) sessionStorage.removeItem('aexus.missionTargetScheduleId');
        if (missionId) sessionStorage.removeItem('aexus.missionTargetMissionId');
      } catch {
        /* Ignore storage errors. */
      }
      if (pageId) dispatchPageJumpOnce(pageId, blockId || undefined);
      if (scheduleId) dispatchAdapterCommandOnce(`open-schedule:${scheduleId}`);
      if (missionId) dispatchAdapterCommandOnce(`open-mission:${missionId}`);
    };

    const offReady = adapter.onReady(flushPendingNavigation);
    window.addEventListener(MISSION_TARGET_JUMP_EVENT, onJumpEvent);
    if (active && adapter.isReady()) {
      flushPendingNavigation();
    }
    return () => {
      offReady();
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
