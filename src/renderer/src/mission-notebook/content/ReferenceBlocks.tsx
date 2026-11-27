import { useContext, useState } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { defaultProps } from '@blocknote/core';
import { ArrowUpRight, BookOpen, ChevronRight, FileText, Globe, Link, MessageSquare, Pencil } from 'lucide-react';
import { useWorkspace } from '../store';
import { ancestors } from '../../../../shared/mission-notebook/model';
import { isSupportedBookmarkUrl, pageReference } from '../../../../shared/mission-notebook/core/links';
import { hubEntityDomain, hubEntitySummaryLabel, parseHubEntityUri } from '../../../../shared/hub-entity';
import { openHubEntity, primeHubEntityPreview } from '../../navigation/hubRouter';
import { PageIcon, Popover } from '../ui';
import { EditorPageContext } from './SyncedBlock';
import { isZh, mt, useI18n } from '../i18nCatalog';

export const Breadcrumb = createReactBlockSpec(
  { type: 'breadcrumb', propSchema: { ...defaultProps }, content: 'none' },
  {
    meta: { selectable: false },
    render: () => {
      useI18n();
      const { pageId } = useContext(EditorPageContext),
        { workspace, navigate } = useWorkspace();
      const current = workspace!.pages.find((page) => page.id === pageId);
      const path = current ? [...ancestors(workspace!.pages, pageId), current] : [];
      return (
        <nav onMouseDownCapture={event => event.stopPropagation()} className="breadcrumb-block" aria-label={mt('Page path', '页面路径')} contentEditable={false}>
          {path.map((page, index) => (
            <span key={page.id}>
              {index > 0 && <ChevronRight size={12} />}
              <button onClick={() => navigate(page.id)}>
                <PageIcon icon={page.icon} size={14} />
                {page.title || mt('Untitled', '无标题')}
              </button>
            </span>
          ))}
        </nav>
      );
    },
    toExternalHTML: () => <p>{mt('Page path', '页面路径')}</p>,
  },
);

export const Bookmark = createReactBlockSpec(
  {
    type: 'bookmark',
    propSchema: {
      ...defaultProps,
      url: { default: '' },
      title: { default: '' },
      description: { default: '' },
    },
    content: 'none',
  },
  {
    meta: { selectable: false },
    render: ({ block, editor }) => {
      useI18n();
      const [popup, setPopup] = useState<{ x: number; y: number } | null>(null);
      const [draft, setDraft] = useState(block.props);
      const [error, setError] = useState('');
      const { pageId: hostPageId } = useContext(EditorPageContext);
      const { workspace, navigate } = useWorkspace();
      const hostPage = workspace?.pages.find((p) => p.id === hostPageId);
      const parsedHubRef = block.props.url ? parseHubEntityUri(block.props.url) : null;
      const hubDomain = parsedHubRef ? hubEntityDomain(parsedHubRef) : null;
      const zh = isZh();

      const edit = (element: HTMLElement) => {
        const rect = element.getBoundingClientRect();
        setDraft(block.props);
        setError('');
        setPopup({ x: rect.left, y: rect.bottom + 4 });
      };
      const save = () => {
        if (draft.url && !isSupportedBookmarkUrl(draft.url)) {
          setError(mt('Enter an http, https, aexus://, or local page link', '请输入 http、https、aexus:// 或本地页面链接'));
          return;
        }
        editor.updateBlock(block, {
          props: { url: draft.url.trim(), title: draft.title, description: draft.description },
        });
        setPopup(null);
      };

      const DomainIcon =
        hubDomain === 'bots'
          ? MessageSquare
          : hubDomain === 'library'
            ? BookOpen
            : hubDomain === 'mission'
              ? FileText
              : Globe;

      const resolvedTitle =
        block.props.title ||
        (parsedHubRef ? hubEntitySummaryLabel(parsedHubRef, zh) : '') ||
        block.props.url ||
        mt('Add a web or Hub provenance bookmark', '添加网页或跨视图溯源书签');

      const resolvedUrlBadge = parsedHubRef
        ? hubDomain === 'bots'
          ? mt('Bots Provenance · Click to Peek, ⌘+Click to Jump', 'Bots 溯源 · 单击速览，⌘+单击直达原帖')
          : hubDomain === 'library'
            ? mt('Library Provenance · Click to Peek, ⌘+Click to Jump', 'Library 溯源 · 单击速览，⌘+单击定位原文')
            : mt('Records Page Link', 'Records 议题引用')
        : block.props.url || mt('Save a link, title, and description', '保存链接、标题和说明');

      return (
        <div
          onMouseDownCapture={event => event.stopPropagation()}
          className="bookmark-block"
          data-source-view={hubDomain || undefined}
          data-aexus-uri={parsedHubRef ? block.props.url : undefined}
          contentEditable={false}
        >
          <button
            className="bookmark-card"
            onMouseEnter={() => {
              if (parsedHubRef && (block.props.title || block.props.description)) {
                primeHubEntityPreview(parsedHubRef, {
                  title: resolvedTitle,
                  excerpt: block.props.description || undefined,
                });
              }
            }}
            onClick={(event) => {
              if (!block.props.url) {
                if (editor.isEditable) edit(event.currentTarget);
                return;
              }
              const wantJump = event.metaKey || event.ctrlKey;
              if (/^(?:mission|mininotion):\/\/page\//i.test(block.props.url)) {
                const reference = pageReference(block.props.url);
                navigate(reference.pageId, reference.blockId, wantJump ? 'new' : undefined);
                return;
              }
              if (parsedHubRef) {
                if (parsedHubRef.kind === 'mission' && parsedHubRef.pageId) {
                  navigate(parsedHubRef.pageId, parsedHubRef.blockId, wantJump ? 'new' : undefined);
                  return;
                }
                const originLabel = hostPage?.title?.trim() || mt('Records', 'Records 议题');
                void openHubEntity(parsedHubRef, {
                  mode: wantJump ? 'jump' : 'peek',
                  origin: {
                    label: originLabel,
                    onReturn: () => {
                      void openHubEntity({
                        kind: 'mission',
                        pageId: hostPageId || undefined,
                        title: originLabel,
                      });
                    },
                  },
                });
                return;
              }
              if (window.native) void window.native.openExternal(block.props.url);
              else window.open(block.props.url, '_blank', 'noopener,noreferrer');
            }}
          >
            <span className="bookmark-copy">
              <strong>{resolvedTitle}</strong>
              {block.props.description && <small>{block.props.description}</small>}
              <span className="bookmark-url">
                <DomainIcon size={13} />
                {resolvedUrlBadge}
              </span>
            </span>
            {parsedHubRef ? <ArrowUpRight size={20} /> : <Link size={24} />}
          </button>
          {editor.isEditable && (
            <button
              className="bookmark-edit"
              aria-label={mt('Edit bookmark', '编辑书签')}
              onClick={(event) => edit(event.currentTarget)}
            >
              <Pencil size={14} />
            </button>
          )}
          {popup && (
            <Popover
              {...popup}
              width={360}
              role="dialog"
              label={mt('Edit bookmark', '编辑书签')}
              className="bookmark-popover"
              onClose={() => setPopup(null)}
            >
              <div className="picker-heading">{mt('Bookmark & Provenance Link', '网页或跨视图溯源书签')}</div>
              <label>
                {mt('Link', '链接')}
                <input
                  autoFocus
                  aria-label={mt('Bookmark link', '书签链接')}
                  placeholder="https://… or aexus://…"
                  value={draft.url}
                  onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                />
              </label>
              <label>
                {mt('Title', '标题')}
                <input
                  aria-label={mt('Bookmark title', '书签标题')}
                  value={draft.title}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                />
              </label>
              <label>
                {mt('Description', '说明')}
                <textarea
                  aria-label={mt('Bookmark description', '书签说明')}
                  value={draft.description}
                  onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                />
              </label>
              {error && <p role="alert">{error}</p>}
              <footer>
                <button className="primary-button" onClick={save}>
                  {mt('Done', '完成')}
                </button>
              </footer>
            </Popover>
          )}
        </div>
      );
    },
    toExternalHTML: ({ block }) => (
      <a data-mini-bookmark={block.props.url} href={block.props.url}>
        {block.props.title || block.props.url}
      </a>
    ),
    parse: (element) =>
      element.hasAttribute('data-mini-bookmark')
        ? { url: element.getAttribute('data-mini-bookmark') || '', title: element.textContent || '' }
        : undefined,
  },
);
