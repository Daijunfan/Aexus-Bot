import { lazy, Suspense, useContext, useState } from 'react';
import { mt, useI18n } from '../i18nCatalog';
import { LoadingSurface } from '../components/LoadingSurface';
import { createReactBlockSpec } from '@blocknote/react';
import { defaultProps } from '@blocknote/core';
import { ArrowUpRight, Database as DatabaseIcon, Link2, ListTodo } from 'lucide-react';
import { useWorkspace } from '../store';
import { EditorPageContext } from '../content/SyncedBlock';
import { MenuItem, PageIcon, Popover } from '../ui';
import { loadDatabase, loadedContent } from '../components/loadContent';
const DeferredDatabase = lazy(loadDatabase);
import { newView } from '../../../../shared/mission-notebook/database/model';
import { pageIndex, resolveHostPageId } from '../../../../shared/mission-notebook/model';
import type { DatabaseViewState } from '../../../../shared/mission-notebook/types';
import { TASK_COL } from '../planning/taskDatabase';

function parseViewState(value: string): DatabaseViewState | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export const InlineDatabaseSpec = createReactBlockSpec(
  {
    type: 'databaseView',
    propSchema: {
      ...defaultProps,
      databaseId: { default: '' },
      linked: { default: false },
      viewState: { default: '' },
      title: { default: '' },
    },
    content: 'none',
  },
  {
    // Database controls own their mouse/keyboard events; the side handle still
    // selects and drags the surrounding block container.
    meta: { selectable: false },
    render: ({ block, editor }) => {
      useI18n();
      const [Database] = useState(() => loadedContent.Database || DeferredDatabase);
      const { workspace, patch, navigate, setModal } = useWorkspace();
      const pageCtx = useContext(EditorPageContext);
      const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
      const [query, setQuery] = useState('');
      const source = workspace!.pages.find(
        (page) => page.id === block.props.databaseId && !page.trashedAt && page.database,
      );
      const isTaskDb = Boolean(
        source?.database?.columns.some((c) => c.id === TASK_COL.ref || c.id === TASK_COL.kind),
      );
      const choose = (id: string) => {
        const page = workspace!.pages.find((page) => page.id === id)!;
        const view = newView('table');
        editor.updateBlock(block, {
          props: {
            databaseId: id,
            linked: true,
            title: page.title || mt('Untitled database', '无标题数据库'),
            viewState: JSON.stringify({ views: [view], activeViewId: view.id, view: view.type }),
          },
        });
        setPicker(null);
      };
      return (
        <div
          className="inline-database"
          contentEditable={false}
          data-linked={block.props.linked}
          // Interacting with controls inside a database must not select its
          // containing ProseMirror block (or steal its native focus/drag).
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {source ? (
            <>
              <div className="inline-database-title">
                <PageIcon icon={source.icon || 'icon:ClipboardList:blue'} size={20} />
                {block.props.linked ? (
                  <button
                    className="inline-linked-db-heading"
                    onClick={() => navigate(resolveHostPageId(workspace!.pages, source.id))}
                    title={mt(`Open source page: ${source.title || 'Untitled database'}`,
                      `打开源数据库所在页面：${source.title || '无标题数据库'}`)}
                  >
                    <Link2 size={13} />
                    <span>{block.props.title && !['Database', '数据库'].includes(block.props.title)
                      ? block.props.title
                      : source.title || mt('Linked database view', '关联数据库视图')}</span>
                    <ArrowUpRight size={13} />
                  </button>
                ) : (
                  <input
                    aria-label={mt('Inline database name', '内联数据库名称')}
                    value={source.title}
                    placeholder={mt('Untitled database', '无标题数据库')}
                    readOnly={source.locked}
                    onChange={(e) => patch(source.id, { title: e.target.value })}
                  />
                )}
                <div className="inline-db-header-actions">
                  {isTaskDb && !pageCtx?.readOnly && (
                    <button
                      type="button"
                      className="inline-db-action-pill is-accent"
                      data-db-add-task={source.id}
                      onClick={() =>
                        setModal({
                          type: 'page-task-composer',
                          pageId: pageCtx?.pageId || resolveHostPageId(workspace!.pages, source.id),
                          databaseId: source.id,
                        })
                      }
                    >
                      <ListTodo size={13} />
                      <span>{mt('Assign task', '布置任务')}</span>
                    </button>
                  )}
                </div>
              </div>
              <Suspense fallback={<LoadingSurface compact label={mt('Loading database…', '正在加载数据库…')} />}><Database
                key={`${pageCtx?.pageId || 'root'}:${block.id}:${source.id}`}
                page={source}
                viewState={block.props.linked ? parseViewState(block.props.viewState) : undefined}
                onViewStateChange={
                  block.props.linked
                    ? (state) => editor.updateBlock(block, { props: { viewState: JSON.stringify(state) } })
                    : undefined
                }
              /></Suspense>
            </>
          ) : (
            <button
              className="linked-database-placeholder"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setPicker({ x: rect.left, y: rect.bottom + 5 });
              }}
            >
              <DatabaseIcon size={20} />
              <span>
                {block.props.databaseId
                  ? mt('Original database deleted · Choose another source', '原数据库已删除 · 选择其他数据源')
                  : mt('Choose a database to create a linked view', '选择一个数据库，创建关联视图')}
              </span>
            </button>
          )}
          {picker && (
            <Popover {...picker} width={360} onClose={() => setPicker(null)}>
              <div className="picker-heading">{mt('Link to an existing database', '关联到现有数据库')}</div>
              <input
                className="menu-search"
                aria-label={mt('Search database', '搜索数据库')}
                placeholder={mt('Search databases…', '搜索数据库…')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {(() => {
                const byId = pageIndex(workspace!.pages);
                return workspace!.pages
                  .filter(
                    (page) =>
                      page.database &&
                      !page.trashedAt &&
                      page.title.toLowerCase().includes(query.toLowerCase()),
                  )
                  .map((page) => {
                    const hostId = resolveHostPageId(workspace!.pages, page.id);
                    const hostPage = hostId !== page.id ? byId.get(hostId) : undefined;
                    const dbTitle = page.title || mt('Untitled database', '无标题数据库');
                    return (
                      <MenuItem
                        key={page.id}
                        icon={<PageIcon icon={page.icon} />}
                        onClick={() => choose(page.id)}
                      >
                        {hostPage ? `${hostPage.title || mt('Untitled', '无标题')} · ${dbTitle}` : dbTitle}
                      </MenuItem>
                    );
                  });
              })()}
            </Popover>
          )}
        </div>
      );
    },
    toExternalHTML: ({ block }) => (
      <p>
        <a href={`mission://page/${block.props.databaseId}`}>{block.props.title || mt('Database', '数据库')}</a>
      </p>
    ),
  },
);
