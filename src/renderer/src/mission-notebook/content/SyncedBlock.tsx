import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { defaultProps } from '@blocknote/core';
import { AlertTriangle, Copy, Link2, MessageSquare, MoreHorizontal, Plus, RefreshCw, Unlink } from 'lucide-react';
import { useWorkspace } from '../store';
import { IconButton, MenuItem, PageIcon, Popover } from '../ui';
import { isInternalPage, plainText } from '../../../../shared/mission-notebook/model';
import { portableBlocks } from '../../../../shared/mission-notebook/transfer';
import { syncedReferences } from '../../../../shared/mission-notebook/content/references';
import type { Page } from '../../../../shared/mission-notebook/types';
import { mt, useI18n } from '../i18nCatalog';

export const EditorPageContext = createContext<{
  pageId: string;
  theme: 'light' | 'dark';
  readOnly: boolean;
  flushEditor?: () => void;
}>({ pageId: '', theme: 'light', readOnly: false });

/** Tracks synced sources already rendered on the current branch to stop circular references. */
export const SyncedAncestorsContext = createContext<ReadonlySet<string>>(new Set());

function SyncedContent({
  block,
  editor,
  renderContent,
}: {
  block: any;
  editor: any;
  renderContent: (page: Page, theme: 'light' | 'dark', readOnly: boolean, blockId: string, hostPageId: string) => ReactNode;
}) {
  useI18n();
  const { workspace, runCommand, notify, navigate, setCommentPanel } = useWorkspace();
  const context = useContext(EditorPageContext);
  const ancestors = useContext(SyncedAncestorsContext);
  const source = workspace!.pages.find((page) => page.id === block.props.sourceId && page.syncedSource);
  const references = source ? syncedReferences(workspace!, source.id) : [];
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    type: 'actions' | 'pages' | 'sources' | 'references';
  } | null>(null);
  const [query, setQuery] = useState('');
  const content = useRef<HTMLDivElement>(null);
  const flushEditorRef = useRef(context.flushEditor);
  flushEditorRef.current = context.flushEditor;
  const flushAllEditors = useCallback(() => {
    window.dispatchEvent(new Event('mini:flush'));
    flushEditorRef.current?.();
  }, []);
  useLayoutEffect(() => {
    const currentSourceId = source?.id;
    return () => {
      if (currentSourceId) {
        window.dispatchEvent(new Event('mini:flush'));
      }
      flushEditorRef.current?.();
    };
  }, [source?.id]);
  useEffect(() => {
    const element = content.current;
    if (!element) return;
    const stop = (event: Event) => event.stopPropagation();
    const events = [
      'keydown',
      'keyup',
      'beforeinput',
      'input',
      'compositionstart',
      'compositionend',
      'paste',
      'copy',
      'cut',
      'dragstart',
      'dragover',
      'drop',
    ];
    events.forEach((event) => element.addEventListener(event, stop));
    return () => events.forEach((event) => element.removeEventListener(event, stop));
  }, [source?.id, source?.trashedAt]);
  const openMenu = (event: React.MouseEvent, type: NonNullable<typeof menu>['type']) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.bottom + 4, type });
    setQuery('');
  };
  const execute = async (method: string, params: any) => {
    try {
      return await runCommand(method, params);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
      return null;
    }
  };
  const copy = async () => {
    flushAllEditors();
    if (!source) return;
    try {
      const blocks = portableBlocks(source.blocks, workspace!);
      const html = `<div data-mini-notion-sync="${source.id}">${await editor.blocksToHTMLLossy(blocks)}</div>`;
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plainText(blocks)], { type: 'text/plain' }),
        }),
      ]);
      notify(mt('Copied the synced block; paste it into another page', '已复制同步块，可粘贴到其他页面'));
    } catch (error) {
      notify(mt(`Copy failed: ${String(error)}`, `复制失败：${String(error)}`));
    }
  };
  return (
    <div className="synced-block" contentEditable={false} data-sync-source={block.props.sourceId}>
      {source && !source.trashedAt ? (
        ancestors.has(source.id) ? (
          <div className="synced-block-missing" role="alert">
            <AlertTriangle size={17} />
            <span>{mt('This synced block forms a circular reference and was not rendered.', '此同步块形成循环引用，已停止渲染。')}</span>
          </div>
        ) : (
        <>
          <div className="synced-block-toolbar">
            <button onClick={(event) => openMenu(event, 'references')}>
              <RefreshCw size={13} />
              <span>{source.title || mt('Synced content', '同步内容')}</span>
              <small>{mt(`${references.length} synced location(s)`, `${references.length} 处同步`)}</small>
            </button>
            <div>
              <IconButton label={mt('Synced content comments', '同步内容评论')} onClick={() => setCommentPanel({ pageId: source.id })}>
                <MessageSquare size={13} />
              </IconButton>
              <IconButton label={mt('Copy with sync', '复制并同步')} onClick={() => void copy()}>
                <Copy size={13} />
              </IconButton>
              <IconButton label={mt('Sync to another page', '同步到其他页面')} onClick={(event) => openMenu(event, 'pages')}>
                <Link2 size={13} />
              </IconButton>
              <IconButton label={mt('Synced block actions', '同步块操作')} onClick={(event) => openMenu(event, 'actions')}>
                <MoreHorizontal size={14} />
              </IconButton>
            </div>
          </div>
          <div className="synced-block-editor" ref={content}>
            <SyncedAncestorsContext.Provider value={new Set([...ancestors, source.id])}>
              {renderContent(source, context.theme, context.readOnly || source.locked, String(block.id ?? ''), context.pageId)}
            </SyncedAncestorsContext.Provider>
          </div>
        </>
        )
      ) : (
        <div className="synced-block-missing">
          <RefreshCw size={17} />
          <span>{source?.trashedAt ? mt('Synced content moved to Trash', '同步内容已移入回收站') : mt('Choose existing synced content', '选择已有同步内容')}</span>
          {source?.trashedAt ? (
            <button className="text-button" onClick={() => void execute('page.restore', { pageId: source.id })}>
              {mt('Restore', '恢复')}
            </button>
          ) : (
            <button className="text-button" onClick={(event) => openMenu(event, 'sources')}>
              {mt('Choose', '选择')}
            </button>
          )}
        </div>
      )}
      {menu && (
        <Popover {...menu} width={330} onClose={() => setMenu(null)}>
          <div
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            {menu.type === 'actions' && source && (
              <>
                <MenuItem
                  icon={<Unlink size={14} />}
                  disabled={context.readOnly}
                  onClick={() => {
                    flushAllEditors();
                    void execute('sync.unlink', { pageId: context.pageId, blockId: block.id });
                    setMenu(null);
                  }}
                >
                  {mt('Stop syncing here', '取消此处同步')}
                </MenuItem>
                <MenuItem
                  icon={<Unlink size={14} />}
                  disabled={context.readOnly || source.locked}
                  onClick={() => {
                    flushAllEditors();
                    void execute('sync.delete', { sourceId: source.id, detach: true });
                    setMenu(null);
                  }}
                >
                  {mt('Stop all syncing and keep the content', '取消全部同步并保留正文')}
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    flushAllEditors();
                    navigate(source.id);
                    setMenu(null);
                  }}
                >
                  {mt('Open shared content', '打开共享正文')}
                </MenuItem>
              </>
            )}
            {menu.type === 'references' && (
              <>
                <div className="picker-heading">{mt('The same content also appears in', '相同内容也出现在')}</div>
                {references.map((ref) => (
                  <MenuItem
                    key={`${ref.pageId}-${ref.blockId}`}
                    onClick={() => {
                      flushAllEditors();
                      navigate(ref.pageId);
                      setMenu(null);
                    }}
                  >
                    {ref.title || mt('Untitled', '无标题')}
                  </MenuItem>
                ))}
              </>
            )}
            {menu.type === 'pages' && source && (
              <>
                <div className="picker-heading">{mt('Insert at the end of a page', '插入到页面末尾')}</div>
                <input
                  className="menu-search"
                  aria-label={mt('Search target pages', '搜索同步目标页面')}
                  placeholder={mt('Search pages…', '搜索页面…')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {workspace!.pages
                  .filter(
                    (page) =>
                      !page.trashedAt &&
                      !page.locked &&
                      !isInternalPage(page, workspace!.pages) &&
                      page.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
                  )
                  .map((page) => (
                    <MenuItem
                      key={page.id}
                      icon={<PageIcon icon={page.icon} />}
                      onClick={async () => {
                        flushAllEditors();
                        setMenu(null);
                        if (await execute('sync.link', { sourceId: source.id, pageId: page.id }))
                          notify(mt(`Synced to ${page.title || 'Untitled'}`, `已同步到 ${page.title || '无标题'}`));
                      }}
                    >
                      {page.title || mt('Untitled', '无标题')}
                    </MenuItem>
                  ))}
              </>
            )}
            {menu.type === 'sources' && (
              <>
                <div className="picker-heading">{mt('Choose synced content', '选择同步内容')}</div>
                {workspace!.pages
                  .filter((page) => page.syncedSource && !page.trashedAt)
                  .map((page) => (
                    <MenuItem
                      key={page.id}
                      icon={<RefreshCw size={14} />}
                      onClick={() => {
                        flushAllEditors();
                        editor.updateBlock(block, { props: { sourceId: page.id } });
                        flushEditorRef.current?.();
                        setMenu(null);
                      }}
                    >
                      {page.title || mt('Synced content', '同步内容')}
                    </MenuItem>
                  ))}
                <MenuItem
                  icon={<Plus size={14} />}
                  onClick={() => {
                    flushAllEditors();
                    void execute('sync.create', {
                      pageId: context.pageId,
                      blockIds: [block.id],
                      blocks: [{ type: 'paragraph', content: '' }],
                    });
                    setMenu(null);
                  }}
                >
                  {mt('New synced content', '新建同步内容')}
                </MenuItem>
              </>
            )}
          </div>
        </Popover>
      )}
    </div>
  );
}

export function syncedBlockSpec(
  renderContent: (page: Page, theme: 'light' | 'dark', readOnly: boolean, blockId: string, hostPageId: string) => ReactNode,
) {
  return createReactBlockSpec(
    { type: 'syncedBlock', propSchema: { ...defaultProps, sourceId: { default: '' } }, content: 'none' },
    {
      meta: { selectable: false },
      render: (props) => <SyncedContent {...props} renderContent={renderContent} />,
      toExternalHTML: ({ block }) => (
        <p>
          <a href={`mission://page/${block.props.sourceId}`}>{mt('Synced content', '同步内容')}</a>
        </p>
      ),
    },
  )();
}
