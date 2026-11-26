import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock3,
  ArrowUpRight,
  Plus,
  FolderOpen,
  FileText,
  Database as DatabaseIcon,
  CalendarClock,
  ListTodo,
  Upload,
  Sun,
  Network,
  Sparkles,
  CheckSquare,
  Lightbulb,
  Bot,
  Send,
  Check,
  Zap,
  PlayCircle,
} from 'lucide-react';
import { nonHierarchyPageIds, plainText } from '../../../../shared/mission-notebook/model';
import type { JsonBlock, Page } from '../../../../shared/mission-notebook/types';
import { api } from '../../api';
import { emitAmbientFeedback } from '../../chat/ambientFeedback';
import { interfaceLanguage, useI18n } from '../../i18n';
import { CoverImage } from './CoverImage';
import { coverPresentation } from '../presentation';
import { useWorkspace } from '../store';
import { PageIcon, relativeDate, EmptyState } from '../ui';
import { insertAdditionalTaskDatabaseOnPage } from '../planning/taskDatabase';
import {
  buildDailyBriefPageData,
  buildQuickCaptureBlock,
  extractWorkspaceTodos,
  findTodayDailyPage,
  formattedTodaySubtitle,
  getStarterBlueprints,
  timeAwareGreeting,
  toggleChecklistBlockInTree,
  type StarterBlueprint,
  type WorkspaceTodoItem,
} from '../missionInnovations';
import { MissionKnowledgeGraph } from './MissionKnowledgeGraph';
import {
  callNotebookAgent,
  loadLastMissionBotId,
  openBotsConversation,
  openMissionBotComposer,
  saveLastMissionBotId,
  useMissionAgentTasks,
} from './MissionBotBridge';
import { EmployeePortrait } from '../../components/EmployeePortrait';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

type LiveAgentPulse = {
  id: string;
  kind: 'schedule' | 'mission';
  title: string;
  status: string;
  meta: string;
};

function firstDatabaseIdInBlocks(blocks: JsonBlock[]): string | null {
  for (const block of blocks || []) {
    if (block.type === 'databaseView' && typeof block.props?.databaseId === 'string' && block.props.databaseId) {
      return block.props.databaseId;
    }
    if (block.children?.length) {
      const nested = firstDatabaseIdInBlocks(block.children);
      if (nested) return nested;
    }
  }
  return null;
}

function recentCardPreview(page: Page, allPages: Page[]): string {
  const blocks = page.blocks || [];
  const excerpt =
    blocks.length > 0
      ? plainText(blocks).replace(/\s+/g, ' ').trim()
      : (page._excerpt || '').trim();
  if (excerpt) return excerpt.slice(0, 140);
  const dbId = page.database
    ? page.id
    : blocks.length > 0
      ? firstDatabaseIdInBlocks(blocks)
      : (page._embeddedDatabaseId ?? null);
  if (dbId) {
    const rows = allPages.filter((candidate) => candidate.parentId === dbId && !candidate.trashedAt && !candidate.templateFor);
    if (rows.length > 0) {
      const names = rows
        .slice(0, 3)
        .map((r) => r.title || mt('Untitled', '无标题'))
        .join(' · ');
      return mt(
        `${rows.length} ${rows.length === 1 ? 'record' : 'records'} · ${names}`,
        `${rows.length} 条记录 · ${names}`,
      ).slice(0, 140);
    }
    return mt('Database workspace — open to view or add tasks…', '数据库视图 — 打开查看或新增任务…');
  }
  return mt('Open page to write notes or embed task views…', '打开页面开始规划或插入任务数据库视图…');
}

export const Home = memo(function Home({
  mode = 'dashboard',
  onModeChange,
}: {
  mode?: 'dashboard' | 'graph';
  onModeChange?: (mode: 'dashboard' | 'graph') => void;
} = {}) {
  const { language } = useI18n();
  const {
    workspace: ws,
    navigate,
    create,
    patch,
    update,
    setModal,
    notify,
    prefetchPageBlocks,
  } = useWorkspace();

  const pages = useMemo(() => {
    const nonHierarchy = nonHierarchyPageIds(ws!.pages);
    return ws!.pages.filter((page) => !page.trashedAt && !nonHierarchy.has(page.id));
  }, [ws!.pages]);

  const [pageLimit, setPageLimit] = useState(60);
  const [captureKind, setCaptureKind] = useState<'todo' | 'note' | 'agent'>('todo');
  const [captureText, setCaptureText] = useState('');
  const [captureBotId, setCaptureBotId] = useState(() => loadLastMissionBotId());
  const [captureSending, setCaptureSending] = useState(false);
  const [todoFilter, setTodoFilter] = useState<'pending' | 'done' | 'all'>('pending');
  const [agentPulses, setAgentPulses] = useState<LiveAgentPulse[]>([]);
  const [agentLoading, setAgentLoading] = useState(false);
  const { tasks: liveBotTasks, employees: readyBots } = useMissionAgentTasks({ active: mode === 'dashboard' });

  useEffect(() => {
    if (!readyBots.length) return;
    if (captureBotId && readyBots.some((b) => b.id === captureBotId)) return;
    const sec = readyBots.find((b) => b.managementRole === 'secretary');
    setCaptureBotId(sec?.id ?? readyBots[0].id);
  }, [readyBots, captureBotId]);

  const roots = useMemo(() => pages.filter((page) => !page.parentId), [pages]);
  const recent = useMemo(() => [...pages].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6), [pages]);
  const allTodos = useMemo(() => extractWorkspaceTodos(ws!.pages), [ws!.pages, language]);
  const pendingTodoCount = useMemo(() => allTodos.filter((t) => !t.checked).length, [allTodos]);
  const doneTodoCount = allTodos.length - pendingTodoCount;
  const todoCompletionPct = allTodos.length > 0 ? Math.round((doneTodoCount / allTodos.length) * 100) : 0;

  const visibleTodos = useMemo(() => {
    const list =
      todoFilter === 'pending'
        ? allTodos.filter((t) => !t.checked)
        : todoFilter === 'done'
          ? allTodos.filter((t) => t.checked)
          : allTodos;
    return list.slice(0, 8);
  }, [allTodos, todoFilter]);

  const blueprints = useMemo(() => getStarterBlueprints(), [language]);
  const todayPage = useMemo(() => findTodayDailyPage(ws!.pages), [ws!.pages]);

  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPrefetch = () => {
    if (prefetchTimerRef.current !== null) {
      clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
  };
  const schedulePrefetch = (page: Page) => {
    cancelPrefetch();
    if (!page._blocksDeferred) return;
    prefetchTimerRef.current = setTimeout(() => {
      prefetchTimerRef.current = null;
      prefetchPageBlocks(page.id);
    }, 80);
  };
  useEffect(() => cancelPrefetch, []);

  // Non-blocking live AI Agent pulse hydration (never delays initial Mission paint)
  useEffect(() => {
    if (mode !== 'dashboard') return;
    let cancelled = false;
    setAgentLoading(true);
    const loadPulse = async () => {
      try {
        const [jobsRes, missionsRes] = await Promise.all([
          api.call<any[]>('schedule.list', {}).catch(() => []),
          api.call<any[]>('mission.list', {}).catch(() => []),
        ]);
        if (cancelled) return;
        const pulses: LiveAgentPulse[] = [];
        for (const m of Array.isArray(missionsRes) ? missionsRes : []) {
          if (!m?.id || m.status === 'archived') continue;
          pulses.push({
            id: `mission:${m.id}`,
            kind: 'mission',
            title: String(m.title || m.goal || mt('Supervised Mission', '持续督办目标')),
            status: String(m.status || 'active'),
            meta: mt('Persistent Mission', '持续督办'),
          });
        }
        for (const j of Array.isArray(jobsRes) ? jobsRes : []) {
          if (!j?.id) continue;
          pulses.push({
            id: `schedule:${j.id}`,
            kind: 'schedule',
            title: String(j.name || j.title || j.prompt?.slice(0, 48) || mt('Scheduled Job', '定时任务')),
            status: j.enabled === false ? 'paused' : String(j.lastStatus || 'scheduled'),
            meta: j.cron
              ? mt(`Recurring · ${j.cron}`, `循环 · ${j.cron}`)
              : j.runAt
                ? mt('One-time schedule', '定时单次')
                : mt('Automated job', '自动化任务'),
          });
        }
        setAgentPulses(pulses.slice(0, 6));
      } finally {
        if (!cancelled) setAgentLoading(false);
      }
    };
    const timer = window.setTimeout(() => void loadPulse(), 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, language]);

  const openOrCreateDailyBrief = useCallback(() => {
    const existing = findTodayDailyPage(ws!.pages);
    if (existing) {
      navigate(existing.id);
      return;
    }
    const created = create(buildDailyBriefPageData(), true);
    navigate(created.id);
    notify(mt("Opened today's Daily Brief", '已创建并打开今日手记'));
  }, [ws, create, navigate, notify]);

  const createTaskDatabasePage = useCallback(() => {
    const page = create(
      {
        title: mt('Agent Task Hub', 'Agent 任务看板'),
        icon: 'icon:Database:blue',
        color: 'white',
      },
      false,
    );
    update((state) => insertAdditionalTaskDatabaseOnPage(state, page.id, 'multi').workspace);
    navigate(page.id);
    notify(mt('Created multi-view task page', '已创建多视图任务页面'));
  }, [create, update, navigate, notify]);

  const applyStarterBlueprint = useCallback(
    (bp: StarterBlueprint) => {
      if (bp.id === 'daily') {
        openOrCreateDailyBrief();
        return;
      }
      if (bp.withTaskDatabase) {
        createTaskDatabasePage();
        return;
      }
      const created = create(bp.pageData(), true);
      navigate(created.id);
      notify(mt(`Created "${bp.title}"`, `已一键创建「${bp.title}」`));
    },
    [openOrCreateDailyBrief, createTaskDatabasePage, create, navigate, notify],
  );

  const handleQuickCaptureSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      const text = captureText.trim();
      if (!text || captureSending) return;
      if (captureKind === 'agent') {
        const chosenBot =
          readyBots.find((b) => b.id === captureBotId) ??
          readyBots.find((b) => b.managementRole === 'secretary') ??
          readyBots[0];
        if (!chosenBot) {
          setCaptureText('');
          setModal({ type: 'page-task-composer' });
          return;
        }
        setCaptureSending(true);
        try {
          saveLastMissionBotId(chosenBot.id);
          await callNotebookAgent('notebook.agent-dispatch', {
            action: 'quick.dispatch',
            employeeId: chosenBot.id,
            prompt: text,
            source: {
              kind: 'home-capture',
              captureText: text,
              ...(todayPage ? { pageId: todayPage.id, pageTitle: todayPage.title } : {}),
            },
            writeBack: {
              mode: 'auto',
              target: 'page-append',
            },
            grantAccess: true,
            postToDirect: true,
          });
          setCaptureText('');
          emitAmbientFeedback({
            icon: 'sparkles',
            tone: 'success',
            label: mt(`Dispatched to ${chosenBot.title}`, `已直派给 ${chosenBot.title}`),
            detail: text.slice(0, 48),
          });
        } catch (err) {
          notify(err instanceof Error ? err.message : String(err));
        } finally {
          setCaptureSending(false);
        }
        return;
      }
      const newBlock = buildQuickCaptureBlock(captureKind, text);
      const existing = findTodayDailyPage(ws!.pages);
      if (existing) {
        if (existing.locked) {
          notify(
            mt(
              "Today's Brief is locked. Unlock it first to append quick notes.",
              '今日手记已锁定，请先解锁后再追加速记。',
            ),
          );
          return;
        }
        if ((existing as Page & { _blocksDeferred?: boolean })._blocksDeferred) {
          const loader = window.native?.loadPageBlocks;
          if (!loader) {
            notify(
              mt(
                "Today's Brief is still loading — open the page first to append safely.",
                '今日手记内容尚未加载完成，请先打开页面后再追加。',
              ),
            );
            return;
          }
          setCaptureSending(true);
          try {
            const res = await loader([existing.id]);
            const hydratedBlocks = res?.pages?.[existing.id];
            if (!Array.isArray(hydratedBlocks)) {
              throw new Error(
                mt(
                  "Could not hydrate Today's Brief blocks — avoided overwriting.",
                  '无法水合今日手记已有正文，已中止写入以免覆盖。',
                ),
              );
            }
            const nextBlocks = [...hydratedBlocks, newBlock];
            patch(existing.id, { blocks: nextBlocks });
            window.dispatchEvent(
              new CustomEvent('mini:restore', { detail: { id: existing.id, blocks: nextBlocks } }),
            );
          } catch (err) {
            notify(err instanceof Error ? err.message : String(err));
            return;
          } finally {
            setCaptureSending(false);
          }
        } else {
          const nextBlocks = [...(existing.blocks || []), newBlock];
          patch(existing.id, { blocks: nextBlocks });
          window.dispatchEvent(
            new CustomEvent('mini:restore', { detail: { id: existing.id, blocks: nextBlocks } }),
          );
        }
      } else {
        const daily = buildDailyBriefPageData();
        const blocks = [...(daily.blocks || []), newBlock];
        create({ ...daily, blocks }, false);
      }
      setCaptureText('');
      emitAmbientFeedback({
        icon: 'check',
        tone: 'success',
        label:
          captureKind === 'todo'
            ? mt('Added to-do to Today', '已速记为今日待办')
            : mt('Saved note to Today', '已速记闪念至今日手记'),
        detail: text.slice(0, 48),
      });
    },
    [captureText, captureKind, captureSending, captureBotId, readyBots, todayPage, ws, patch, create, setModal, notify],
  );

  const handleToggleWorkspaceTodo = useCallback(
    (item: WorkspaceTodoItem) => {
      const target = ws!.pages.find((p) => p.id === item.pageId);
      if (!target || target.locked) return;
      const commitToggle = (sourceBlocks: typeof target.blocks) => {
        const result = toggleChecklistBlockInTree(sourceBlocks, item.blockId);
        if (!result.changed) return;
        patch(target.id, { blocks: result.blocks });
        window.dispatchEvent(new CustomEvent('mini:restore', { detail: { id: target.id, blocks: result.blocks } }));
        if (result.nextChecked) {
          emitAmbientFeedback({
            icon: 'check',
            tone: 'success',
            label: mt('Completed', '已完成'),
            detail: item.text.slice(0, 44),
          });
        }
      };
      if (!target._blocksDeferred && Array.isArray(target.blocks) && target.blocks.length > 0) {
        commitToggle(target.blocks);
        return;
      }
      const loader = window.native?.loadPageBlocks;
      if (!loader) return;
      void loader([target.id])
        .then((res) => {
          const loaded = res?.pages?.[target.id];
          if (Array.isArray(loaded) && loaded.length > 0) {
            commitToggle(loaded);
          }
        })
        .catch(() => {});
    },
    [ws, patch],
  );

  if (mode === 'graph') {
    return <MissionKnowledgeGraph onBackToDashboard={() => onModeChange?.('dashboard')} />;
  }

  return (
    <div className="home-scroll">
      <div className="home-content mission-command-home">
        {/* Personalized Time-Aware Hero + Workspace Pulse */}
        <header className="mission-home-hero">
          <div className="mission-hero-main">
            <span className="mission-hero-date">{formattedTodaySubtitle()}</span>
            <h1>{`${timeAwareGreeting()} · ${mt('Mission Command', 'Mission 规划空间')}`}</h1>
            <p>
              {mt(
                'Zero-friction capture, cross-page to-dos, visual knowledge graph, and autonomous AI Agent orchestration.',
                '1 秒闪念速记、全空间待办聚合、可视化知识星图与 AI 员工自动化编排。',
              )}
            </p>
            <div className="mission-hero-pulse" aria-label={mt('Workspace stats', '空间实时概览')}>
              <span className="mission-pulse-chip">
                <CheckSquare size={12} />
                <span>
                  {mt(
                    `${pendingTodoCount} open ${pendingTodoCount === 1 ? 'to-do' : 'to-dos'}`,
                    `${pendingTodoCount} 项待办`,
                  )}
                </span>
              </span>
              <span className="mission-pulse-chip">
                <FileText size={12} />
                <span>{mt(`${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`, `${pages.length} 个页面`)}</span>
              </span>
              <span className="mission-pulse-chip is-accent">
                <Bot size={12} />
                <span>
                  {mt(
                    `${agentPulses.length + liveBotTasks.length} active AI ${agentPulses.length + liveBotTasks.length === 1 ? 'job' : 'jobs'}`,
                    `${agentPulses.length + liveBotTasks.length} 个 AI 任务`,
                  )}
                </span>
              </span>
            </div>
          </div>

          <div className="mission-hero-actions">
            <button
              type="button"
              className="mission-hero-cta is-primary"
              data-mission-daily-note="true"
              onClick={openOrCreateDailyBrief}
            >
              <Sun size={15} />
              <span>{todayPage ? mt("Open Today's Brief", '打开今日手记') : mt("Start Today's Brief", '开启今日手记')}</span>
            </button>
            <button
              type="button"
              className="mission-hero-cta"
              data-mission-open-graph="true"
              onClick={() => onModeChange?.('graph')}
            >
              <Network size={15} />
              <span>{mt('Knowledge Graph', '知识星图')}</span>
            </button>
          </div>
        </header>

        {/* 1-Second Quick Capture Omnibar (Eliminates Notion's 6-click capture friction) */}
        <form
          className="mission-quick-capture"
          data-mission-quick-capture="true"
          onSubmit={handleQuickCaptureSubmit}
        >
          <div className="mission-capture-modes" role="group" aria-label={mt('Capture type', '速记类型')}>
            <button
              type="button"
              data-capture-mode="todo"
              className={captureKind === 'todo' ? 'is-active' : ''}
              onClick={() => setCaptureKind('todo')}
            >
              <CheckSquare size={13} />
              <span>{mt('To-Do', '待办')}</span>
            </button>
            <button
              type="button"
              data-capture-mode="note"
              className={captureKind === 'note' ? 'is-active' : ''}
              onClick={() => setCaptureKind('note')}
            >
              <Lightbulb size={13} />
              <span>{mt('Idea', '闪念')}</span>
            </button>
            <button
              type="button"
              data-capture-mode="agent"
              className={captureKind === 'agent' ? 'is-active' : ''}
              onClick={() => setCaptureKind('agent')}
            >
              <Bot size={13} />
              <span>{mt('AI Task', '派给 AI')}</span>
            </button>
          </div>
          <input
            type="text"
            className="mission-capture-input"
            data-capture-input="true"
            value={captureText}
            onChange={(e) => setCaptureText(e.target.value)}
            placeholder={
              captureKind === 'todo'
                ? mt('Capture a to-do in 1 second (Enter saves straight to Today)…', '1 秒记下待办，回车直接存入今日手记并同步至全空间待办…')
                : captureKind === 'note'
                  ? mt('Jot down a sudden idea or note (Enter saves to Today)…', '随手记下灵感闪念，回车自动归档至今日手记…')
                  : mt('Describe a task for your AI employee and press Enter…', '描述要交给 AI 员工执行的任务，回车快速布置…')
            }
            aria-label={mt('Quick capture', '1秒速记')}
          />
          <button
            type="submit"
            className="mission-capture-submit"
            data-capture-submit="true"
            disabled={!captureText.trim() || captureSending}
          >
            <Send size={13} />
            <span>
              {captureKind === 'agent'
                ? captureSending
                  ? mt('Sending…', '派发中…')
                  : mt('Send to Bot', '直派 AI')
                : mt('Capture', '速记')}
            </span>
          </button>
          {captureKind === 'agent' && (
            <div className="mbb-home-bot-bar" data-home-capture-bots="true">
              <span className="mbb-home-bot-bar-label">{mt('Assign to:', '指派员工：')}</span>
              {readyBots.slice(0, 8).map((bot) => (
                <button
                  key={bot.id}
                  type="button"
                  data-home-capture-bot={bot.id}
                  className={`mbb-bot-chip${captureBotId === bot.id ? ' is-selected' : ''}`}
                  onClick={() => {
                    setCaptureBotId(bot.id);
                    saveLastMissionBotId(bot.id);
                  }}
                >
                  <span className="mbb-bot-avatar is-sm">
                    <EmployeePortrait
                      employeeId={bot.id}
                      avatar={bot.avatar as any}
                      color={bot.color || '#6366f1'}
                    />
                    {bot.busy && <span className="mbb-busy-dot" />}
                  </span>
                  <span>{bot.title}</span>
                </button>
              ))}
              <button
                type="button"
                className="mbb-pill"
                onClick={() => setModal({ type: 'page-task-composer' })}
              >
                <CalendarClock size={12} />
                <span>{mt('Schedule / Repeat…', '定时/督办…')}</span>
              </button>
            </div>
          )}
        </form>

        {/* Living Bento Command Deck: Cross-Page To-Do Hub + Live AI Agent Radar */}
        <section className="mission-bento-deck" aria-label={mt('Live Workspace Deck', '实时行动工作台')}>
          <div className="mission-bento-card mission-todo-hub" data-mission-todo-hub="true">
            <header className="mission-bento-head">
              <div className="mission-bento-title">
                <CheckSquare size={15} />
                <strong>{mt('Action Inbox · All Pages', '全空间待办聚合')}</strong>
                {allTodos.length > 0 && (
                  <span className="mission-bento-pct">{todoCompletionPct}%</span>
                )}
              </div>
              <div className="mission-bento-pills">
                <button
                  type="button"
                  className={todoFilter === 'pending' ? 'is-active' : ''}
                  onClick={() => setTodoFilter('pending')}
                >
                  {mt(`Open (${pendingTodoCount})`, `待完成 (${pendingTodoCount})`)}
                </button>
                <button
                  type="button"
                  className={todoFilter === 'done' ? 'is-active' : ''}
                  onClick={() => setTodoFilter('done')}
                >
                  {mt(`Done (${doneTodoCount})`, `已完成 (${doneTodoCount})`)}
                </button>
                <button
                  type="button"
                  className={todoFilter === 'all' ? 'is-active' : ''}
                  onClick={() => setTodoFilter('all')}
                >
                  {mt('All', '全部')}
                </button>
              </div>
            </header>
            {allTodos.length > 0 && (
              <div className="mission-todo-progress-bar" aria-hidden="true">
                <span style={{ width: `${todoCompletionPct}%` }} />
              </div>
            )}
            <div className="mission-todo-list">
              {visibleTodos.length === 0 ? (
                <div className="mission-bento-empty">
                  <Sparkles size={16} />
                  <span>
                    {allTodos.length === 0
                      ? mt('Use the 1-second capture bar above or check-lists in any page — they auto-sync here!', '在上方输入框 1 秒速记待办，或在任意页面添加待办清单，全部自动汇聚于此！')
                      : mt('All caught up! Zero pending tasks.', '全部完成，清爽无积压！')}
                  </span>
                </div>
              ) : (
                visibleTodos.map((item) => (
                  <div
                    key={item.id}
                    data-home-todo-item={item.blockId}
                    className={`mission-todo-row${item.checked ? ' is-done' : ''}`}
                  >
                    <button
                      type="button"
                      className="mission-todo-check"
                      data-home-todo-toggle={item.blockId}
                      aria-pressed={item.checked}
                      aria-label={item.checked ? mt('Mark incomplete', '标为未完成') : mt('Mark complete', '标为已完成')}
                      onClick={() => handleToggleWorkspaceTodo(item)}
                    >
                      {item.checked && <Check size={11} />}
                    </button>
                    <span className="mission-todo-text">{item.text}</span>
                    {!item.checked && (
                      <>
                        <button
                          type="button"
                          className="mbb-todo-bot-btn"
                          data-home-todo-bot={item.blockId}
                          title={mt('Delegate this to-do to a Bot (auto-checks off when done)', '派给 AI 员工执行，完成后自动勾选并回写结果')}
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            openMissionBotComposer({
                              title: mt('Delegate To-Do to Bot', '把待办派给 AI 员工'),
                              subtitle: item.pageTitle,
                              source: {
                                kind: 'todo',
                                pageId: item.pageId,
                                pageTitle: item.pageTitle,
                                blockId: item.blockId,
                                todoText: item.text,
                              },
                              defaultAction: 'todo.execute',
                              defaultTarget: 'checklist-sync',
                              anchorRect: rect,
                            });
                          }}
                        >
                          <Sparkles size={11} />
                          <span>{mt('Ask Bot', '派给 AI')}</span>
                        </button>
                        <button
                          type="button"
                          className="mission-todo-focus-btn"
                          data-home-todo-focus={item.blockId}
                          title={mt('Open page in Zen Focus + Pomodoro', '进入沉浸专注 + 番茄钟处理此待办')}
                          onClick={() =>
                            window.dispatchEvent(new CustomEvent('mini:focus-page', { detail: { pageId: item.pageId } }))
                          }
                        >
                          <PlayCircle size={12} />
                          <span>{mt('Focus', '专注')}</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="mission-todo-source"
                      title={item.pageTitle}
                      onClick={() => navigate(item.pageId)}
                    >
                      <PageIcon icon={item.pageIcon} size={12} />
                      <span>{item.pageTitle}</span>
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="mission-bento-card mission-agent-radar" data-mission-agent-radar="true">
            <header className="mission-bento-head">
              <div className="mission-bento-title">
                <Bot size={15} />
                <strong>{mt('AI Agent Mission Radar', 'AI 员工任务雷达')}</strong>
              </div>
              <div className="mission-bento-pills">
                <button
                  type="button"
                  onClick={() => setModal({ type: 'page-task-composer' })}
                >
                  <Plus size={12} />
                  <span>{mt('Assign', '布置')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setModal({ type: 'agent-tasks' })}
                >
                  <span>{mt('Manage', '总览')}</span>
                </button>
              </div>
            </header>
            <div className="mission-radar-list">
              {liveBotTasks.slice(0, 4).map((task) => {
                const targetPageId =
                  task.appliedArtifacts?.createdPageId ??
                  task.appliedArtifacts?.pageId ??
                  task.source.pageId ??
                  task.source.databaseId;
                const subtitleText =
                  task.appliedArtifacts?.createdPageTitle ||
                  task.source.pageTitle ||
                  task.source.databaseTitle ||
                  task.parsedPayload?.summary ||
                  task.prompt ||
                  mt('Synced with Mission', '已与 Mission 同步');
                return (
                  <div key={task.id} className="mbb-radar-row" data-home-live-bot-task={task.id}>
                    <span
                      className={`mission-radar-dot is-${task.status === 'running' || task.status === 'queued' || task.status === 'completed' ? 'live' : 'paused'}`}
                    />
                    <button
                      type="button"
                      className="mbb-radar-copy"
                      onClick={() => {
                        if (targetPageId) navigate(targetPageId, task.appliedArtifacts?.blockIds?.[0] ?? task.source.blockId);
                      }}
                    >
                      <strong>{`${task.employeeTitle || task.chatName || 'Bot'} · ${task.label}`}</strong>
                      <small>{subtitleText}</small>
                    </button>
                    {(task.employeeId || task.chatId) && (
                      <button
                        type="button"
                        className="mbb-radar-chat-btn"
                        onClick={() => void openBotsConversation({ employeeId: task.employeeId, chatId: task.chatId })}
                      >
                        <span>{mt('Chat', '去对话')}</span>
                      </button>
                    )}
                  </div>
                );
              })}
              {agentLoading && agentPulses.length === 0 && liveBotTasks.length === 0 ? (
                <div className="mission-bento-empty">
                  <span>{mt('Syncing live Agent jobs…', '正在同步 AI 员工任务…')}</span>
                </div>
              ) : agentPulses.length === 0 && liveBotTasks.length === 0 ? (
                <div className="mission-radar-starters">
                  <p className="mission-radar-hint">
                    {mt('Delegate recurring briefings, research, or supervised goals to your AI team:', '把每日简报、资料调研或长期督办目标直接派发给 AI 员工：')}
                  </p>
                  <button
                    type="button"
                    className="mission-radar-preset"
                    onClick={() => setModal({ type: 'page-task-composer', taskKind: 'repeat' })}
                  >
                    <Zap size={13} />
                    <span>{mt('Recurring Daily Briefing Agent', '每日自动简报 · 循环任务')}</span>
                    <ArrowUpRight size={13} />
                  </button>
                  <button
                    type="button"
                    className="mission-radar-preset"
                    onClick={() => setModal({ type: 'page-task-composer', taskKind: 'mission' })}
                  >
                    <PlayCircle size={13} />
                    <span>{mt('Launch Supervised Long-Term Goal', '发起长期目标 · 持续督办')}</span>
                    <ArrowUpRight size={13} />
                  </button>
                </div>
              ) : (
                agentPulses.map((pulse) => (
                  <button
                    key={pulse.id}
                    type="button"
                    className="mission-radar-row"
                    onClick={() => setModal({ type: 'agent-tasks' })}
                  >
                    <span className={`mission-radar-dot is-${pulse.status === 'paused' ? 'paused' : 'live'}`} />
                    <div className="mission-radar-copy">
                      <strong>{pulse.title}</strong>
                      <small>{pulse.meta}</small>
                    </div>
                    <span className="mission-radar-badge">
                      {pulse.kind === 'mission' ? mt('Mission', '督办') : mt('Schedule', '定时')}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </section>

        {/* Zero-Friction 1-Click Starter Blueprints (Kills Notion Setup Tax) */}
        <div className="home-section-title">
          <Sparkles size={15} />
          <span>{mt('One-Click Blueprints · Zero Setup', '一键即用场景 · 零配置开始')}</span>
          <div className="home-section-actions">
            <button type="button" onClick={() => setModal({ type: 'templates' })}>
              {mt('All Templates', '全部模板')}
            </button>
          </div>
        </div>
        <div className="mission-blueprints-grid" data-mission-blueprints="true">
          {blueprints.map((bp) => (
            <button
              key={bp.id}
              type="button"
              data-mission-blueprint={bp.id}
              className="mission-blueprint-card"
              style={{ '--bp-accent': bp.accent } as React.CSSProperties}
              onClick={() => applyStarterBlueprint(bp)}
            >
              <div className="mission-blueprint-top">
                <span className="mission-blueprint-icon">
                  <PageIcon icon={bp.icon} size={18} />
                </span>
                <span className="mission-blueprint-tag">{bp.tag}</span>
              </div>
              <strong>{bp.title}</strong>
              <small>{bp.subtitle}</small>
            </button>
          ))}
        </div>

        {/* Core Quick Actions (Preserved cleanly for muscle memory & API parity) */}
        <div className="mission-quick-actions">
          <button type="button" className="mission-quick-card" onClick={() => create()}>
            <span className="mission-quick-icon">
              <FileText size={17} />
            </span>
            <span className="mission-quick-copy">
              <strong>{mt('New Blank Page', '新建空白页面')}</strong>
              <small>{mt('Rich blocks, tables, code & visual dock', '富文本块、表格、代码与可视化插入条')}</small>
            </span>
          </button>

          <button type="button" className="mission-quick-card" onClick={createTaskDatabasePage}>
            <span className="mission-quick-icon">
              <DatabaseIcon size={17} />
            </span>
            <span className="mission-quick-copy">
              <strong>{mt('New Multi-View Task Page', '新建多视图任务页')}</strong>
              <small>{mt('Table, Board, Calendar & Timeline views', '自带表格、看板、日历与时间线视图')}</small>
            </span>
          </button>

          <button
            type="button"
            className="mission-quick-card"
            onClick={() => setModal({ type: 'page-task-composer' })}
          >
            <span className="mission-quick-icon">
              <CalendarClock size={17} />
            </span>
            <span className="mission-quick-copy">
              <strong>{mt('Schedule Agent Task', '布置 Agent 任务')}</strong>
              <small>{mt('Once, recurring, event-driven or supervised', '单次定时、重复循环、事件触发或督办')}</small>
            </span>
          </button>

          <button
            type="button"
            className="mission-quick-card"
            onClick={() => setModal({ type: 'agent-tasks' })}
          >
            <span className="mission-quick-icon">
              <ListTodo size={17} />
            </span>
            <span className="mission-quick-copy">
              <strong>{mt('All Tasks & Import', '任务总览与导入')}</strong>
              <small>{mt('Inspect active jobs or save them into a page', '管理现有定时任务或一键归档进页面')}</small>
            </span>
          </button>
        </div>

        <div className="home-section-title">
          <Clock3 size={15} />
          <span>{mt('Recently Edited', '最近编辑')}</span>
        </div>
        {recent.length ? (
          <div className="recent-grid">
            {recent.map((page) => (
              <button
                className="recent-card"
                key={page.id}
                onPointerEnter={() => schedulePrefetch(page)}
                onPointerLeave={cancelPrefetch}
                onFocus={() => schedulePrefetch(page)}
                onBlur={cancelPrefetch}
                onClick={(e) => {
                  cancelPrefetch();
                  navigate(page.id, undefined, e.metaKey || e.ctrlKey ? 'new' : undefined);
                }}
              >
                <div
                  className={`card-preview ${coverPresentation(page.cover).className}`}
                  style={coverPresentation(page.cover, page.coverPosition, true).style}
                >
                  <CoverImage url={page.cover} />
                  {!page.cover && (
                    <span>
                      {recentCardPreview(page, ws!.pages)}
                    </span>
                  )}
                </div>
                <div className="card-details">
                  <span className="card-icon">
                    <PageIcon icon={page.icon} size={22} />
                  </span>
                  <strong>{page.title || mt('Untitled', '无标题')}</strong>
                  <small>{relativeDate(page.updatedAt)}</small>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<FileText size={30} />}
            title={mt('Start your first Mission page', '创建第一个规划页面')}
            description={mt(
              'Every page can hold rich notes and multiple live Agent task database views.',
              '每个页面都可以包含富文本笔记与多个实时联动的 Agent 任务数据库视图。',
            )}
          >
            <button className="primary-button" onClick={() => create()}>
              {mt('Create Page', '创建页面')}
            </button>
          </EmptyState>
        )}

        <div className="home-section-title home-section-spaced">
          <FolderOpen size={15} />
          <span>{mt('Pages', '全部顶层页面')}</span>
          <div className="home-section-actions">
            <button onClick={() => setModal({ type: 'import' })}>
              <Upload size={13} />
              {mt('Import', '导入')}
            </button>
            <button onClick={() => create()}>
              <Plus size={14} />
              {mt('New', '新建')}
            </button>
          </div>
        </div>
        <div className="home-page-list">
          {roots.slice(0, window.native?.printMode ? undefined : pageLimit).map((page) => (
            <button
              key={page.id}
              onClick={(e) => navigate(page.id, undefined, e.metaKey || e.ctrlKey ? 'new' : undefined)}
            >
              <PageIcon icon={page.icon} />
              <strong>{page.title || mt('Untitled', '无标题')}</strong>
              <small>{relativeDate(page.updatedAt)}</small>
              <ArrowUpRight size={15} />
            </button>
          ))}
        </div>
        {!window.native?.printMode && roots.length > pageLimit && (
          <button
            className="home-show-more secondary-button"
            onClick={() => setPageLimit((limit) => limit + 60)}
          >
            {mt(`Show more (${roots.length - pageLimit} remaining)`, `显示更多页面（还有 ${roots.length - pageLimit} 页）`)}
          </button>
        )}
      </div>
    </div>
  );
});
