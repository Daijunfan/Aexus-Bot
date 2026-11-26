import { useEffect, useMemo, useRef, useState } from 'react';
import { Search as SearchIcon, FileText, CornerDownLeft, ArrowUpDown, Filter } from 'lucide-react';
import { useWorkspace } from '../store';
import { nonHierarchyPageIds, pageIndex, resolveHostPageId } from '../../../../shared/mission-notebook/model';
import { searchPages, searchTerms, type SearchOptions } from '../../../../shared/mission-notebook/core/search';
import { EmptyState, Modal, PageIcon, relativeDate } from '../ui';
import { AppSelect } from './AppSelect';
import { interfaceLanguage, useI18n } from '../../i18n';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

type SearchResult = {
  id: string;
  icon: string;
  title: string;
  updatedAt: number;
  excerpt?: string;
  blockId?: string;
  path?: string;
};
export function Search() {
  useI18n();
  const { workspace, navigate, setPeekId, setPeekMode, setModal, create, modal, runCommand } = useWorkspace();
  const [query, setQuery] = useState(modal?.query || '');
  const [selected, setSelected] = useState(0);
  const [filters, setFilters] = useState<SearchOptions>({});
  const filtered = Object.values(filters).some(Boolean);
  const options = (changes: Partial<SearchOptions>) => {
    setFilters((value) => ({ ...value, ...changes }));
    setSelected(0);
  };
  const searchKey = JSON.stringify([query.trim(), filters]);
  const [remote, setRemote] = useState<{ key: string; rows: SearchResult[] } | null>(null);
  const nonHierarchy = useMemo(() => nonHierarchyPageIds(workspace!.pages), [workspace!.pages]);
  const pagesById = useMemo(() => pageIndex(workspace!.pages), [workspace!.pages]);
  const openSearchHit = (hit: SearchResult, newTab?: boolean) => {
    const target = pagesById.get(hit.id);
    if (target?.database && target.parentId) {
      navigate(resolveHostPageId(workspace!.pages, target.id), undefined, newTab ? 'new' : undefined);
      return;
    }
    if (target?.parentId && pagesById.get(target.parentId)?.database && !newTab) {
      const parentDb = pagesById.get(target.parentId)?.database;
      const activeView = parentDb?.views?.find((v) => v.id === parentDb.activeViewId) ?? parentDb?.views?.[0];
      const openIn = activeView?.openPagesIn ?? 'side';
      if (openIn === 'full') {
        navigate(target.id, hit.blockId);
        return;
      }
      navigate(resolveHostPageId(workspace!.pages, target.id));
      setPeekMode(openIn === 'center' ? 'center' : 'side');
      setPeekId(target.id);
      setModal(null);
      return;
    }
    navigate(hit.id, hit.blockId, newTab ? 'new' : undefined);
  };
  const recent = useMemo<SearchResult[]>(() => {
    return workspace!.recent.flatMap((id) => {
      const page = pagesById.get(id);
      return page && !page.trashedAt && !nonHierarchy.has(page.id) ? [page] : [];
    });
  }, [workspace!.recent, pagesById, nonHierarchy]);
  // Title matches are cheap and appear instantly; full-text block matches are
  // computed by the Core off the UI thread.
  const titleResults = useMemo<SearchResult[]>(
    () => (query.trim() || filtered ? searchPages(workspace!.pages, query, { ...filters, titleOnly: true }) : []),
    [workspace!.pages, query, filters, filtered],
  );
  useEffect(() => {
    if (!query.trim() && !filtered) return;
    if (!window.native) {
      // Browser-only mode has no Core service; await lazy command engine before searching snapshot.
      let cancelled = false;
      void runCommand<SearchResult[]>('search', { query, ...filters, limit: 200 })
        .then((rows) => {
          if (!cancelled) setRemote({ key: searchKey, rows: rows || [] });
        })
        .catch(() => { /* Keep the instant title matches on transient failures. */ });
      return () => {
        cancelled = true;
      };
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void window.native!.api('search', { query, ...filters, limit: 200, includeTrash: false })
        .then((response) => {
          if (cancelled || response.error) return;
          setRemote({ key: searchKey, rows: (response.result || []) as SearchResult[] });
        })
        .catch(() => { /* Keep the instant title matches on transient failures. */ });
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchKey, runCommand]);
  const results = query.trim() || filtered
    ? (remote && remote.key === searchKey ? remote.rows : titleResults)
    : recent;
  const index = Math.min(selected, Math.max(0, results.length - 1));
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const keyboardNav = useRef(false);
  useEffect(() => {
    if (!keyboardNav.current) return;
    optionRefs.current[index]?.scrollIntoView({ block: 'nearest' });
    keyboardNav.current = false;
  }, [index]);
  const openHint =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
      ? '⌘↵'
      : 'Ctrl+↵';
  const highlight = (text: string) => {
    const terms = searchTerms(query)
      .filter(Boolean)
      .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!terms.length) return text;
    const pattern = new RegExp(`(${terms.join('|')})`, 'gi');
    return text.split(pattern).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
  };
  return (
    <Modal title={mt('Search', '搜索')} className="search-modal" onClose={() => setModal(null)}>
      <div className="search-input-wrap">
        <SearchIcon size={22} />
        <input
          autoFocus
          aria-label={mt('Search all notes', '搜索所有笔记')}
          placeholder={mt('Search pages and content…', '搜索页面或页面中的内容…')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setModal(null);
              return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              keyboardNav.current = true;
              setSelected(
                (index + (event.key === 'ArrowDown' ? 1 : -1) + Math.max(1, results.length)) %
                  Math.max(1, results.length),
              );
            }
            if (event.key === 'Enter' && results[index]) {
              event.preventDefault();
              openSearchHit(results[index], event.metaKey || event.ctrlKey);
            }
          }}
        />
        <kbd
          role="button"
          tabIndex={0}
          style={{ cursor: 'pointer' }}
          onClick={() => setModal(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setModal(null);
            }
          }}
        >
          esc
        </kbd>
      </div>
      <div className="search-filters">
        <Filter size={14} />
        <button
          className={filters.titleOnly ? 'active' : ''}
          aria-pressed={!!filters.titleOnly}
          onClick={() => options({ titleOnly: !filters.titleOnly })}
        >
          {mt('Titles only', '仅标题')}
        </button>
        <AppSelect
          aria-label={mt('Search scope', '搜索范围')}
          value={filters.inPageId || ''}
          onChange={(event) => options({ inPageId: event.target.value || undefined })}
        >
          <option value="">{mt('Location: all pages', '位置：全部页面')}</option>
          {workspace!.pages
            .filter((page) => !page.trashedAt && !nonHierarchy.has(page.id))
            .map((page) => (
              <option key={page.id} value={page.id}>
                {page.title || mt('Untitled', '无标题')}
              </option>
            ))}
        </AppSelect>
        <AppSelect
          aria-label={mt('Search sort order', '搜索排序')}
          value={filters.sort || 'relevance'}
          onChange={(event) => options({ sort: event.target.value as SearchOptions['sort'] })}
        >
          <option value="relevance">{mt('Best match', '最佳匹配')}</option>
          <option value="edited-desc">{mt('Last edited: newest first', '最后编辑：从新到旧')}</option>
          <option value="edited-asc">{mt('Last edited: oldest first', '最后编辑：从旧到新')}</option>
          <option value="created-desc">{mt('Created: newest first', '创建时间：从新到旧')}</option>
          <option value="created-asc">{mt('Created: oldest first', '创建时间：从旧到新')}</option>
        </AppSelect>
        <details className="search-date-filter">
          <summary>{mt('Date', '日期')}</summary>
          <div>
            <AppSelect
              aria-label={mt('Date field', '日期字段')}
              value={filters.dateField || 'edited'}
              onChange={(event) => options({ dateField: event.target.value as 'edited' | 'created' })}
            >
              <option value="edited">{mt('Last edited', '最后编辑')}</option>
              <option value="created">{mt('Created', '创建时间')}</option>
            </AppSelect>
            <label>
              {mt('From', '从')}
              <input
                aria-label={mt('Search start date', '搜索起始日期')}
                type="date"
                value={filters.after || ''}
                onChange={(event) => options({ after: event.target.value || undefined })}
              />
            </label>
            <label>
              {mt('To', '到')}
              <input
                aria-label={mt('Search end date', '搜索结束日期')}
                type="date"
                value={filters.before || ''}
                onChange={(event) => options({ before: event.target.value || undefined })}
              />
            </label>
          </div>
        </details>
        {filtered && (
          <button
            onClick={() => {
              setFilters({});
              setSelected(0);
            }}
          >
            {mt('Reset', '重置')}
          </button>
        )}
      </div>
      <div className="search-results" role="listbox" aria-label={mt('Search results', '搜索结果')}>
        <div className="search-label" aria-live="polite">
          {query.trim() || filtered
            ? mt(`Search results · ${results.length}`, `搜索结果 · ${results.length}`)
            : mt('Recently viewed', '最近浏览')}
        </div>
        {results.length ? (
          results.map((page, position) => (
            <button
              key={page.id}
              role="option"
              aria-selected={position === index}
              className={`search-result ${position === index ? 'selected' : ''}`}
              onMouseMove={() => setSelected(position)}
              onClick={(event) =>
                openSearchHit(page, event.metaKey || event.ctrlKey)
              }
              ref={(element) => {
                optionRefs.current[position] = element;
              }}
            >
              <div className="search-result-icon">
                <PageIcon icon={page.icon} size={23} />
              </div>
              <div className="search-result-content">
                <strong>{highlight(page.title || mt('Untitled', '无标题'))}</strong>
                <small>{page.path || (workspace!.name === 'mission-notebook' || workspace!.name === '我的工作空间' ? mt('Mission Workspace', '规划空间') : workspace!.name)}</small>
                {page.excerpt && <p className="search-excerpt">{highlight(page.excerpt)}</p>}
              </div>
              <span className="search-result-date">{relativeDate(page.updatedAt)}</span>
              {position === index && <CornerDownLeft size={15} />}
            </button>
          ))
        ) : (
          <EmptyState
            icon={<FileText size={30} />}
            title={
              !query.trim() && !filtered
                ? mt('No recent pages yet', '暂无最近打开的页面')
                : mt('No matching pages found', '没有找到相关页面')
            }
            description={
              !query.trim() && !filtered
                ? mt('Open a page and it will show up here.', '打开页面后会显示在这里。')
                : mt('Try another keyword or adjust the filters.', '试试其他关键词或调整筛选条件。')
            }
          >
            <button className="text-button" onClick={() => create({ title: query })}>
              {mt(`Create “${query || 'New page'}”`, `创建「${query || '新页面'}」`)}
            </button>
          </EmptyState>
        )}
      </div>
      <div className="search-footer">
        <span>
          <ArrowUpDown size={12} />
          {mt('Select', '选择')}
        </span>
        <span>
          <CornerDownLeft size={12} />
          {mt('Open', '打开')}
        </span>
        <span>
          <kbd>{openHint}</kbd>
          {mt('Open in new tab', '新标签页打开')}
        </span>
        <span>
          <kbd
          role="button"
          tabIndex={0}
          style={{ cursor: 'pointer' }}
          onClick={() => setModal(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setModal(null);
            }
          }}
        >
          esc
        </kbd>
          {mt('Close', '关闭')}
        </span>
        <span>{mt('Search the entire local workspace', '搜索整个本地工作空间')}</span>
      </div>
    </Modal>
  );
}
