import { memo, useState, useEffect, useMemo, useRef, type CSSProperties, type DragEvent } from 'react';
import {
  Search,
  House,
  Trash2,
  Plus,
  ChevronRight,
  ChevronsLeft,
  MoreHorizontal,
  SquarePen,
  LayoutTemplate,
  ListTodo,
  ShieldCheck,
  Upload,
  Database as DatabaseIcon,
  Sun,
  Wrench,
  GitCompareArrows,
  History,
} from 'lucide-react';
import { nonHierarchyPageIds } from '../../../../shared/mission-notebook/model';
import type { Page } from '../../../../shared/mission-notebook/types';
import { interfaceLanguage, useI18n } from '../../i18n';
import { clientModSymbol } from '../../utils/clientPlatform';
import { useWorkspace } from '../store';
import { EmojiPicker } from './LazyPickers';
import { IconButton, MenuItem, PageIcon, Popover } from '../ui';
import { SidebarList } from './SidebarList';
import { insertAdditionalTaskDatabaseOnPage } from '../planning/taskDatabase';
import { buildDailyBriefPageData, findTodayDailyPage } from '../missionInnovations';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export const Sidebar = memo(function Sidebar({
  drawer = false,
  onCloseDrawer,
}: {
  drawer?: boolean;
  onCloseDrawer?: () => void;
} = {}) {
  useI18n();
  const {
    workspace: ws,
    navigate,
    toggleExpanded,
    create,
    update,
    move,
    trash,
    setModal,
    setPageMenu,
    setting,
    patch,
    notify,
    prefetchPageBlocks,
  } = useWorkspace();
  const asideRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(() => Math.max(220, Math.min(340, ws!.settings.sidebarWidth || 248)));
  const [iconPicker, setIconPicker] = useState<{ id: string; x: number; y: number } | null>(null);
  const [drop, setDrop] = useState<{ id: string; mode: string } | null>(null);
  const [privateOpen, setPrivateOpen] = useState(true);
  const [favoritesOpen, setFavoritesOpen] = useState(true);
  const [diagnosticsMenu, setDiagnosticsMenu] = useState<{ x: number; y: number } | null>(null);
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

  useEffect(() => {
    if (ws?.settings.sidebarWidth) {
      setWidth(Math.max(220, Math.min(340, ws.settings.sidebarWidth)));
    }
  }, [ws?.settings.sidebarWidth]);

  const prevVisibleRef = useRef<Page[]>([]);
  const visible = useMemo(() => {
    const nonHierarchy = nonHierarchyPageIds(ws!.pages);
    const next = ws!.pages.filter(
      (page) =>
        !page.trashedAt &&
        !nonHierarchy.has(page.id) &&
        (!page.sourceFile || page.sourceFile.kind === 'directory'),
    );
    const prev = prevVisibleRef.current;
    if (
      prev.length === next.length &&
      next.every((page, idx) => {
        const old = prev[idx];
        return (
          old.id === page.id &&
          old.title === page.title &&
          old.icon === page.icon &&
          old.parentId === page.parentId &&
          old.favorite === page.favorite &&
          old.database === page.database &&
          old.locked === page.locked &&
          old.trashedAt === page.trashedAt &&
          old.sourceFile === page.sourceFile
        );
      })
    ) {
      return prev;
    }
    prevVisibleRef.current = next;
    return next;
  }, [ws!.pages]);

  const expandedIds = useMemo(() => new Set(ws!.expanded), [ws!.expanded]);
  const childrenByParent = useMemo(() => {
    const index = new Map<string | null, Page[]>();
    for (const page of visible) {
      const siblings = index.get(page.parentId) || [];
      siblings.push(page);
      index.set(page.parentId, siblings);
    }
    return index;
  }, [visible]);

  const favorites = useMemo(() => visible.filter((p) => p.favorite), [visible]);
  const treeRows = useMemo(() => {
    type Row = { page: Page; depth: number };
    const rows: Row[] = [];
    const pending: Row[] = [...(childrenByParent.get(null) || [])]
      .reverse()
      .map((page) => ({ page, depth: 0 }));
    while (pending.length) {
      const entry = pending.pop()!;
      rows.push(entry);
      if (!expandedIds.has(entry.page.id)) continue;
      // Notion hierarchy rule: children under a page can ONLY be subpages;
      // database views are in-page elements and never appear in the sidebar tree.
      const children = childrenByParent.get(entry.page.id) || [];
      for (let i = children.length - 1; i >= 0; i--) {
        pending.push({ page: children[i], depth: entry.depth + 1 });
      }
    }
    return rows;
  }, [childrenByParent, expandedIds]);

  const treePositions = useMemo(
    () => new Map(treeRows.map((entry, index) => [entry.page.id, index] as const)),
    [treeRows],
  );

  const createTaskDatabasePage = () => {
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
    if (drawer) onCloseDrawer?.();
    notify(mt('Created multi-view task page', '已创建多视图任务页面'));
  };

  const onDragOver = (event: DragEvent, page: Page) => {
    if (!event.dataTransfer.types.includes('application/x-mini-page')) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - rect.top;
    const mode = page.database
      ? y < rect.height * 0.5
        ? 'before'
        : 'after'
      : y < rect.height * 0.25
        ? 'before'
        : y > rect.height * 0.75
          ? 'after'
          : 'inside';
    setDrop((prev) => (prev?.id === page.id && prev.mode === mode ? prev : { id: page.id, mode }));
  };

  const untitledLabel = mt('Untitled', '无标题');

  const row = (page: Page, depth = 0, favorite = false): React.ReactNode => {
    const children = childrenByParent.get(page.id) || [];
    const expanded = expandedIds.has(page.id);
    const displayTitle = page.title || untitledLabel;
    return (
      <div
        className={`sidebar-page ${ws!.activePageId === page.id ? 'selected' : ''} ${drop?.id === page.id && !favorite ? `drop-${drop.mode}` : ''}`}
        style={{ paddingLeft: `calc(8px + ${Math.min(depth, 5)} * var(--tree-step))` }}
        draggable
        role="treeitem"
        tabIndex={0}
        aria-label={displayTitle}
        title={displayTitle}
        aria-level={depth + 1}
        aria-selected={ws!.activePageId === page.id}
        aria-expanded={!favorite && children.length > 0 ? expanded : undefined}
        data-page-id={page.id}
        data-depth={Math.min(depth, 5)}
        data-parent-index={!favorite && page.parentId ? treePositions.get(page.parentId) : undefined}
        onPointerEnter={() => schedulePrefetch(page)}
        onPointerLeave={cancelPrefetch}
        onFocus={() => schedulePrefetch(page)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            cancelPrefetch();
          }
        }}
        onClick={(event) => {
          cancelPrefetch();
          navigate(page.id, undefined, event.metaKey || event.ctrlKey ? 'new' : undefined);
          if (drawer) onCloseDrawer?.();
        }}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            navigate(page.id, undefined, 'new');
            if (drawer) onCloseDrawer?.();
          }
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (['ArrowRight', 'ArrowLeft', 'Enter'].includes(e.key)) e.preventDefault();
          if (e.key === 'Enter') {
            navigate(page.id);
            if (drawer) onCloseDrawer?.();
          }
          if (!favorite && e.key === 'ArrowRight' && !expanded && children.length > 0) {
            toggleExpanded(page.id);
          }
          if (!favorite && e.key === 'ArrowLeft') {
            if (expanded) toggleExpanded(page.id);
            else {
              e.currentTarget
                .closest('[role="tree"]')
                ?.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(page.parentId || '')}"]`)
                ?.focus();
            }
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setPageMenu({ id: page.id, x: e.clientX, y: e.clientY });
        }}
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-mini-page', page.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => onDragOver(e, page)}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDrop((prev) => (prev?.id === page.id ? null : prev));
          }
        }}
        onDragEnd={() => setDrop(null)}
        onDrop={(e) => {
          const id = e.dataTransfer.getData('application/x-mini-page');
          if (!id) return;
          e.preventDefault();
          e.stopPropagation();
          if (drop?.mode === 'inside') move(id, page.id);
          else if (drop?.mode === 'before') move(id, page.parentId, page.id);
          else {
            const siblings = visible.filter((p) => p.parentId === page.parentId);
            move(id, page.parentId, siblings[siblings.findIndex((p) => p.id === page.id) + 1]?.id);
          }
          setDrop(null);
        }}
      >
        {!favorite &&
          (children.length > 0 ? (
            <button
              className={`tree-toggle ${expanded ? 'expanded' : ''}`}
              title={expanded ? mt('Collapse subpages', '折叠子页面') : mt('Expand subpages', '展开子页面')}
              aria-label={`${expanded ? mt('Collapse', '折叠') : mt('Expand', '展开')} ${displayTitle}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleExpanded(page.id);
              }}
            >
              <ChevronRight size={13} />
            </button>
          ) : (
            <span className="tree-toggle-spacer" aria-hidden="true" />
          ))}
        <button
          className="sidebar-page-icon"
          aria-label={mt(`Change icon for ${displayTitle}`, `更换 ${displayTitle} 的图标`)}
          disabled={page.locked || (!!page.sourceFile && page.sourceFile.kind !== 'directory')}
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setIconPicker({ id: page.id, x: rect.left, y: rect.bottom + 4 });
          }}
        >
          <PageIcon icon={page.icon} size={16} />
        </button>
        <span className="sidebar-page-name">{displayTitle}</span>
        <span className="row-actions">
          <IconButton
            label={mt(`More actions for ${displayTitle}`, `${displayTitle} 的更多操作`)}
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              setPageMenu({ id: page.id, x: r.right, y: r.top });
            }}
          >
            <MoreHorizontal size={15} />
          </IconButton>
          {!page.database && (
            <IconButton
              label={mt(`Add subpage inside ${displayTitle}`, `在 ${displayTitle} 中添加子页面`)}
              onClick={(e) => {
                e.stopPropagation();
                create({ parentId: page.id });
                if (drawer) onCloseDrawer?.();
              }}
            >
              <Plus size={14} />
            </IconButton>
          )}
        </span>
      </div>
    );
  };

  return (
    <aside
      ref={asideRef}
      className={`sidebar mission-sidebar${drawer ? ' mission-sidebar-drawer' : ''}`}
      style={drawer ? undefined : ({ '--sidebar-width': `${width}px` } as CSSProperties)}
    >
      <div className="mission-sidebar-head">
        <div className="mission-sidebar-brand">
          <strong>{mt('Records', 'Records 规划')}</strong>
        </div>
        <div className="mission-sidebar-head-actions">
          <IconButton
            label={mt('New Multi-View Task Page', '新建多视图任务页')}
            onClick={createTaskDatabasePage}
          >
            <DatabaseIcon size={15} />
          </IconButton>
          <IconButton
            label={mt('New Page ⌘N', '新建页面 ⌘N')}
            onClick={() => {
              create();
              if (drawer) onCloseDrawer?.();
            }}
          >
            <SquarePen size={16} />
          </IconButton>
          <IconButton
            label={mt('Collapse sidebar ⌘\\', '收起侧边栏 ⌘\\')}
            onClick={() => (drawer ? onCloseDrawer?.() : setting({ sidebarHidden: true }))}
          >
            <ChevronsLeft size={16} />
          </IconButton>
        </div>
      </div>

      <button
        type="button"
        className="mission-search-pill"
        onClick={() => {
          setModal({ type: 'search' });
          if (drawer) onCloseDrawer?.();
        }}
      >
        <Search size={14} />
        <span>{mt('Search pages…', '搜索议题页面…')}</span>
        <kbd>{`${clientModSymbol()}P`}</kbd>
      </button>

      <nav className="sidebar-nav">
        <button
          className={!ws!.activePageId ? 'selected' : ''}
          onClick={() => {
            navigate(null);
            if (drawer) onCloseDrawer?.();
          }}
        >
          <House size={16} />
          <span>{mt('Overview', '概览主页')}</span>
        </button>
        <button
          data-mission-today-nav="true"
          onClick={() => {
            const existing = findTodayDailyPage(ws!.pages);
            if (existing) {
              navigate(existing.id);
            } else {
              const created = create(buildDailyBriefPageData(), true);
              navigate(created.id);
              notify(mt("Opened today's Daily Brief", '已开启今日手记'));
            }
            if (drawer) onCloseDrawer?.();
          }}
        >
          <Sun size={16} />
          <span>{mt("Today's Brief", '今日手记')}</span>
        </button>
        <button
          data-mission-tasks="true"
          onClick={() => {
            setModal({ type: 'agent-tasks', pageId: ws!.activePageId || undefined });
            if (drawer) onCloseDrawer?.();
          }}
        >
          <ListTodo size={16} />
          <span>{mt('Agent Tasks', 'Agent 任务总览')}</span>
        </button>
      </nav>

      <div className="sidebar-scroll">
        {!!favorites.length && (
          <section>
            <button className="section-heading" onClick={() => setFavoritesOpen(!favoritesOpen)}>
              {mt('Favorites', '收藏')}
              <ChevronRight size={12} className={favoritesOpen ? 'rotated' : ''} />
            </button>
            {favoritesOpen && (
              <SidebarList
                count={favorites.length}
                label={mt('Favorites', '收藏')}
                itemKey={(index) => favorites[index].id}
              >
                {(index) => row(favorites[index], 0, true)}
              </SidebarList>
            )}
          </section>
        )}
        <section
          className="private-section"
          onDragOver={(e) => {
            if (e.target === e.currentTarget) e.preventDefault();
          }}
          onDrop={(e) => {
            if (e.target === e.currentTarget) {
              const id = e.dataTransfer.getData('application/x-mini-page');
              if (!id) return;
              move(id, null);
              setDrop(null);
            }
          }}
        >
          <div className="section-heading-wrap">
            <button className="section-heading" onClick={() => setPrivateOpen(!privateOpen)}>
              {mt('Pages', '页面')}
              <ChevronRight size={12} className={privateOpen ? 'rotated' : ''} />
            </button>
            <IconButton
              label={mt('New page', '添加页面')}
              onClick={() => {
                create();
                if (drawer) onCloseDrawer?.();
              }}
            >
              <Plus size={14} />
            </IconButton>
          </div>
          {privateOpen && (
            <SidebarList
              count={treeRows.length}
              label={mt('Pages', '页面')}
              itemKey={(index) => treeRows[index].page.id}
            >
              {(index) => {
                const { page, depth } = treeRows[index];
                return row(page, depth);
              }}
            </SidebarList>
          )}
          <button
            className="sidebar-add"
            onClick={() => {
              create();
              if (drawer) onCloseDrawer?.();
            }}
          >
            <Plus size={15} />
            {mt('New page', '添加页面')}
          </button>
        </section>
      </div>

      <div className="sidebar-footer">
        <button
          data-mission-access="true"
          title={mt('Page Access & Permissions', '页面读写授权')}
          onClick={() => {
            setModal({ type: 'access', pageId: ws!.activePageId || undefined });
            if (drawer) onCloseDrawer?.();
          }}
        >
          <ShieldCheck size={14} />
          <span>{mt('Access', '授权')}</span>
        </button>
        <button
          title={mt('Page Templates', '页面模板')}
          onClick={() => {
            setModal({ type: 'templates' });
            if (drawer) onCloseDrawer?.();
          }}
        >
          <LayoutTemplate size={14} />
          <span>{mt('Templates', '模板')}</span>
        </button>
        <button
          data-mission-import="true"
          title={mt('Import Markdown, CSV, HTML or JSON', '导入 Markdown、CSV、HTML 或 JSON')}
          onClick={() => {
            setModal({ type: 'import' });
            if (drawer) onCloseDrawer?.();
          }}
        >
          <Upload size={14} />
          <span>{mt('Import', '导入')}</span>
        </button>
        <button
          title={mt('Trash', '回收站')}
          onClick={() => {
            setModal({ type: 'trash' });
            if (drawer) onCloseDrawer?.();
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            const id = e.dataTransfer.getData('application/x-mini-page');
            if (id) trash(id);
            setDrop(null);
          }}
        >
          <Trash2 size={14} />
          <span>{mt('Trash', '回收站')}</span>
        </button>
        <button
          type="button"
          data-mission-diagnostics="true"
          title={mt('Developer Diagnostics', '开发者诊断')}
          aria-label={mt('Developer Diagnostics', '开发者诊断')}
          aria-haspopup="menu"
          aria-expanded={Boolean(diagnosticsMenu)}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setDiagnosticsMenu((prev) => (prev ? null : { x: rect.left, y: Math.max(12, rect.top - 96) }));
          }}
        >
          <Wrench size={14} />
        </button>
      </div>
      {diagnosticsMenu && (
        <Popover
          x={diagnosticsMenu.x}
          y={diagnosticsMenu.y}
          onClose={() => setDiagnosticsMenu(null)}
          className="menu-popover"
        >
          <div className="menu-heading">{mt('Developer Diagnostics', '开发者诊断')}</div>
          <MenuItem
            icon={<GitCompareArrows size={14} />}
            onClick={() => {
              setDiagnosticsMenu(null);
              setModal({ type: 'conflicts' });
              if (drawer) onCloseDrawer?.();
            }}
          >
            {mt('Conflicts', '并发冲突')}
          </MenuItem>
          <MenuItem
            icon={<History size={14} />}
            onClick={() => {
              setDiagnosticsMenu(null);
              setModal({ type: 'operations', pageId: ws!.activePageId || undefined });
              if (drawer) onCloseDrawer?.();
            }}
          >
            {mt('Operations Log', '操作日志')}
          </MenuItem>
        </Popover>
      )}

      {!drawer && (
        <div
          className="sidebar-resizer"
          onPointerDown={(e) => {
            e.preventDefault();
            const start = e.clientX;
            const initial = width;
            let finalWidth = width;
            const resize = (event: PointerEvent) => {
              finalWidth = Math.max(220, Math.min(340, initial + event.clientX - start));
              asideRef.current?.style.setProperty('--sidebar-width', `${finalWidth}px`);
            };
            const end = () => {
              document.removeEventListener('pointermove', resize);
              document.removeEventListener('pointerup', end);
              document.removeEventListener('pointercancel', end);
              setWidth(finalWidth);
              setting({ sidebarWidth: finalWidth });
            };
            document.addEventListener('pointermove', resize);
            document.addEventListener('pointerup', end);
            document.addEventListener('pointercancel', end);
          }}
        />
      )}
      {iconPicker && (
        <EmojiPicker
          x={iconPicker.x}
          y={iconPicker.y}
          value={ws!.pages.find((page) => page.id === iconPicker.id)?.icon || ''}
          onChange={(icon) => patch(iconPicker.id, { icon })}
          onClose={() => setIconPicker(null)}
        />
      )}
    </aside>
  );
});
