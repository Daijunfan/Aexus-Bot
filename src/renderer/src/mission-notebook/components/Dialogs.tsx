import {AppSelect} from './AppSelect';
import { BlockPreview } from './BlockPreview';
import { useContext, useEffect, useState, useRef } from 'react';
import {
  ArrowRight,
  ChevronRight,
  Clock3,
  FileText,
  Folder,
  History,
  LayoutTemplate,
  LoaderCircle,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  Download,
  Check,
  Search as SearchIcon,
  BookOpen,
  GitCompare,
  BookmarkPlus,
} from 'lucide-react';
import { useWorkspace } from '../store';
import { Modal, EmptyState, PageIcon, formatDate } from '../ui';
import { templates, filterTemplates } from '../../../../shared/mission-notebook/seed';
import { AppearanceTheme, pageAppearanceStyle, appearanceColor } from '../appearance';
import { ancestors, defaultDatabase, descendants, makePage, nonHierarchyPageIds, plainText } from '../../../../shared/mission-notebook/model';
import { collectTaskRefsForPages } from '../../../../shared/mission-notebook/taskRefs';
import { csvPages, databaseCSV, portableBlocks } from '../../../../shared/mission-notebook/transfer';
import type { JsonBlock, Page, Version } from '../../../../shared/mission-notebook/types';
import { interfaceLanguage, useI18n } from '../../i18n';
import { sendMissionPageToStudyLibrary } from '../sendToStudyLibrary';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);
const templateCategoryLabels: Record<string, string> = {
  基础: 'Basics',
  工作: 'Work',
  学习: 'Study',
  生活: 'Life',
  创作: 'Create',
};
const templateEnglish: Record<string, { name: string; description: string }> = {
  blank: { name: 'Blank page', description: 'Start with an idea.' },
  journal: { name: 'Daily journal', description: 'Make a little time to talk with yourself.' },
  meeting: { name: 'Meeting notes', description: 'Turn discussion into clear action.' },
  project: { name: 'Project plan', description: 'Start from the goal and move forward step by step.' },
  reading: { name: 'Reading notes', description: 'Keep the words, and your own thinking too.' },
  database: { name: 'Project database', description: 'Manage items with tables, boards and galleries.' },
  'weekly-review': { name: 'Weekly review', description: 'Find next week’s focus in results, energy and small habits.' },
  'research-note': { name: 'Paper deep read', description: 'Record the research question, methods, evidence and your judgment separately.' },
  'course-note': { name: 'Course notes', description: 'Turn learning goals and self-tests into your own structure.' },
  'project-brief': { name: 'Project brief', description: 'Align goals, scope, deliverables and acceptance criteria on one page.' },
  'decision-log': { name: 'Decision log', description: 'Keep the reasoning of the moment so decisions can be understood and reviewed.' },
  'travel-planner': { name: 'Travel handbook', description: 'Keep preparation, places to visit and trip memories together.' },
  'creative-brief': { name: 'Creative proposal', description: 'Carry inspiration with a clear audience, message and structure.' },
  'habit-journal': { name: 'Habit journal', description: 'Shrink goals into sustainable actions and notice real change.' },
};
const templateName = (template: { id: string; name: string }) =>
  mt(templateEnglish[template.id]?.name ?? template.name, template.name);
const templateDescription = (template: { id: string; description: string }) =>
  mt(templateEnglish[template.id]?.description ?? template.description, template.description);

export function Templates() {
  useI18n();
  const { workspace, modal, setModal, create, patch, navigate, notify } = useWorkspace();
  const targetPage = modal?.pageId
    ? workspace?.pages.find((p) => p.id === modal.pageId)
    : undefined;
  const [selectedId, setSelectedId] = useState(templates[0].id);
  const [query, setQuery] = useState(modal?.query || '');
  const [category, setCategory] = useState('');
  const theme = useContext(AppearanceTheme);
  const shown =
    interfaceLanguage() === 'zh-CN'
      ? filterTemplates(query, category)
      : templates.filter(
          (template) =>
            (!category || template.category === category) &&
            `${templateEnglish[template.id]?.name ?? template.name} ${templateEnglish[template.id]?.description ?? template.description} ${templateCategoryLabels[template.category] ?? template.category}`
              .toLocaleLowerCase()
              .includes(query.trim().toLocaleLowerCase()),
        );
  const selected = shown.find((template) => template.id === selectedId) || shown[0];
  useEffect(() => {
    if (!shown.some((template) => template.id === selectedId)) setSelectedId(shown[0]?.id || selectedId);
  }, [query, category, selectedId, shown]);
  const useTemplate = () => {
    if (!selected) return;
    if (modal?.pageId && targetPage?.locked) {
      notify(mt('Page is locked and cannot be overwritten by a template.', '页面已锁定，无法套用模板覆盖。'));
      return;
    }
    const data: Partial<Page> = {
      title: selected.id === 'blank' ? '' : templateName(selected),
      icon: selected.id === 'blank' ? '' : selected.icon,
      color: selected.color,
      textColor: selected.textColor,
      ...(selected.appearance ? { appearance: selected.appearance } : {}),
      ...(selected.cover ? { cover: selected.cover } : {}),
      ...(selected.font ? { font: selected.font } : {}),
      ...(selected.fullWidth !== undefined ? { fullWidth: selected.fullWidth } : {}),
      blocks: structuredClone(
        selected.blocks.length ? selected.blocks : [{ type: 'paragraph', content: '' }],
      ),
      ...(selected.id === 'database' ? { database: defaultDatabase(), fullWidth: true } : {}),
    };
    if (modal?.pageId) {
      patch(modal.pageId, data);
      navigate(modal.pageId);
      window.dispatchEvent(
        new CustomEvent('mini:restore', { detail: { id: modal.pageId, blocks: data.blocks } }),
      );
    } else create(data);
    setModal(null);
  };
  return (
    <Modal title={mt('Start from a great place', '从一个好起点开始')} onClose={() => setModal(null)} wide className="templates-modal">
      <div className="templates-layout">
        <div className="template-list">
          <div className="template-browser-tools">
            <div className="template-search">
              <SearchIcon size={14} />
              <input
                aria-label={mt('Search templates', '搜索模板')}
                placeholder={mt('Search templates…', '搜索模板…')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="template-categories">
              {['', '基础', '工作', '学习', '生活', '创作'].map((name) => (
                <button
                  key={name}
                  className={category === name ? 'selected' : ''}
                  onClick={() => setCategory(name)}
                >
                  {name ? templateCategoryLabels[name] ?? name : mt('All', '全部')}
                </button>
              ))}
            </div>
            <p>{shown.length} {mt(shown.length === 1 ? 'template · designed for your everyday' : 'templates · designed for your everyday', '个模板 · 为你的日常而设计')}</p>
          </div>
          {shown.map((template) => (
            <button
              key={template.id}
              className={selected?.id === template.id ? 'selected' : ''}
              onClick={() => setSelectedId(template.id)}
            >
              <span
                className="template-list-icon"
                style={{ background: appearanceColor(template.color, theme) }}
              >
                <PageIcon icon={template.icon} size={20} />
              </span>
              <div>
                <strong>{templateName(template)}</strong>
                <small>{templateDescription(template)}</small>
              </div>
              <ChevronRight size={14} />
            </button>
          ))}
          {!shown.length && <p className="template-no-results">{mt('No matching templates. Try another keyword.', '没有匹配的模板，试试其他关键词。')}</p>}
        </div>
        <div
          className="template-preview"
          style={pageAppearanceStyle(selected, theme, workspace!.settings.appearance)}
        >
          {selected ? (
            <>
              <div className="template-preview-scroll">
                {selected.cover && <div className={`template-cover-banner cover-${selected.cover}`} />}
                <article className={`template-preview-page font-${selected.font || 'default'}`}>
                  <span className="template-category-label">{templateCategoryLabels[selected.category] ?? selected.category}</span>
                  <span className="template-big-icon"><PageIcon icon={selected.icon} size={42} /></span>
                  <h1 style={{ textAlign: selected.appearance?.titleAlign || 'left' }}>{templateName(selected)}</h1>
                  <p className="muted">{templateDescription(selected)}</p>
                  <div className="template-preview-blocks">
                    <BlockPreview blocks={selected.blocks.slice(0, 9)} />
                    {selected.id === 'blank' && <p className="template-empty">{mt('Anything is possible, starting from a blank page.', '一切可能，始于空白。')}</p>}
                    {selected.id === 'database' && (
                      <div className="template-database-preview">
                        <div>
                          {mt('Name', '名称')}<span>{mt('Status', '状态')}</span>
                        </div>
                        <div>
                          {mt('New task', '新任务')}<span>{mt('Not started', '未开始')}</span>
                        </div>
                        <div>
                          {mt('Another good idea', '另一个好想法')}<span>{mt('In progress', '进行中')}</span>
                        </div>
                      </div>
                    )}
                  </div>
                </article>
              </div>
              <button
                className="primary-button"
                disabled={Boolean(modal?.pageId && targetPage?.locked)}
                title={modal?.pageId && targetPage?.locked ? mt('Page is locked', '页面已锁定') : undefined}
                onClick={useTemplate}
              >
                {mt('Use this template', '使用此模板')}
                <ArrowRight size={15} />
              </button>
            </>
          ) : (
            <div className="template-no-results">{mt('Select a template to see its preview', '选择一个模板查看预览')}</div>
          )}
        </div>
      </div>
    </Modal>
  );
}

export function Trash() {
  useI18n();
  const { workspace, setModal, restore, removePermanently } = useWorkspace();
  const [query, setQuery] = useState('');
  const [confirm, setConfirm] = useState<string | 'all' | null>(null);
  const pages = workspace!.pages.filter(
    (p) => p.trashedAt && p.title.toLowerCase().includes(query.toLowerCase()),
  );
  const all = workspace!.pages.filter((p) => p.trashedAt);
  const confirmPage = confirm && confirm !== 'all' ? workspace!.pages.find((p) => p.id === confirm) : undefined;
  const confirmLinkedTasks = confirm
    ? collectTaskRefsForPages(
        workspace!.pages,
        confirm === 'all' ? all.map((p) => p.id) : [confirm],
        { includeTrashed: true },
      )
    : [];
  return (
    <Modal title={confirm ? mt('Delete pages permanently?', '永久删除页面？') : mt('Trash', '回收站')} onClose={() => setModal(null)}>
      {confirm ? (
        <div className="modal-body">
          <p>
            {confirm === 'all'
              ? mt('All pages in Trash and their subpages will be deleted permanently. ', '回收站中的所有页面及其子页面将被永久删除。')
              : mt(
                  `“${confirmPage?.title || 'Untitled'}” and its subpages will be deleted permanently. `,
                  `「${confirmPage?.title || '无标题'}」及其子页面将被永久删除。`,
                )}
            {confirmLinkedTasks.length > 0
              ? mt(
                  `Their ${confirmLinkedTasks.length} linked Core ${confirmLinkedTasks.length === 1 ? 'task is' : 'tasks are'} already stopped and its restore snapshot will be cleared. `,
                  `关联的 ${confirmLinkedTasks.length} 项 Core 真实任务已停止，且其恢复快照也将一并清除。`,
                )
              : ''}
            {mt('This cannot be undone.', '此操作无法撤销。')}
          </p>
          <div className="modal-actions">
            <button className="secondary-button" onClick={() => setConfirm(null)}>
              {mt('Cancel', '取消')}
            </button>
            <button
              className="danger-button"
              onClick={() => {
                if (confirm === 'all') all.forEach((p) => removePermanently(p.id));
                else removePermanently(confirm);
                setConfirm(null);
              }}
            >
              {mt('Delete permanently', '永久删除')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="trash-search">
            <SearchIcon size={16} />
            <input
              autoFocus
              aria-label={mt('Search Trash', '搜索回收站')}
              placeholder={mt('Search pages in Trash…', '搜索回收站中的页面…')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="trash-list">
            {pages.length ? (
              pages.map((page) => {
                const linkedTasks = collectTaskRefsForPages(workspace!.pages, [page.id], { includeTrashed: true });
                return (
                <div className="trash-row" key={page.id}>
                  <PageIcon icon={page.icon} size={22} />
                  <div>
                    <strong>{page.title || mt('Untitled', '无标题')}</strong>
                    <small>
                      {ancestors(workspace!.pages, page.id)
                        .map((p) => p.title || mt('Untitled', '无标题'))
                        .join(' / ') || workspace!.name}{' '}
                      · {formatDate(page.trashedAt!)}
                    </small>
                    {linkedTasks.length > 0 && (
                      <span className="trash-task-badge" data-trash-task-count={linkedTasks.length}>
                        {linkedTasks.length === 1
                          ? linkedTasks[0].kind === 'schedule'
                            ? mt('Core schedule stopped · Restore to re-enable', 'Core 定时任务已停删 · 恢复可重建')
                            : mt('Core mission stopped · Restore to re-enable', 'Core 督办任务已停删 · 恢复可重建')
                          : mt(
                              `${linkedTasks.length} Core tasks stopped · Restore to re-enable`,
                              `${linkedTasks.length} 项 Core 任务已停删 · 恢复可重建`,
                            )}
                      </span>
                    )}
                  </div>
                  <button
                    title={mt('Restore page', '恢复页面')}
                    aria-label={`${mt('Restore', '恢复')} ${page.title || mt('Untitled', '无标题')}`}
                    onClick={() => restore(page.id)}
                  >
                    <RotateCcw size={16} />
                  </button>
                  <button
                    className="danger"
                    title={mt('Delete permanently', '永久删除')}
                    aria-label={`${mt('Delete permanently', '永久删除')} ${page.title || mt('Untitled', '无标题')}`}
                    onClick={() => setConfirm(page.id)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
                );
              })
            ) : (
              <EmptyState
                icon={<Trash2 size={30} />}
                title={query ? mt('No matching pages', '没有匹配的页面') : mt('Trash is empty', '回收站是空的')}
                description={mt('Deleted pages stay here until you restore them or delete them permanently.', '删除的页面会留在这里，直到你恢复或永久删除它们。')}
              />
            )}
          </div>
          {!!all.length && (
            <div className="trash-footer">
              <span>{all.length} {mt(all.length === 1 ? 'deleted page' : 'deleted pages', '个已删除页面')}</span>
              <button className="text-button danger" onClick={() => setConfirm('all')}>
                {mt('Empty Trash', '清空回收站')}
              </button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

export function MoveDialog() {
  useI18n();
  const { workspace, modal, setModal, move, notify } = useWorkspace();
  const [query, setQuery] = useState('');
  const id = modal!.pageId!;
  const excluded = descendants(workspace!.pages, id);
  const nonHierarchy = nonHierarchyPageIds(workspace!.pages);
  const pages = workspace!.pages.filter(
    (p) =>
      !p.trashedAt &&
      !p.database &&
      !nonHierarchy.has(p.id) &&
      !excluded.has(p.id) &&
      p.title.toLowerCase().includes(query.toLowerCase()),
  );
  const choose = (parentId: string | null) => {
    move(id, parentId);
    setModal(null);
    notify(mt('Page moved', '页面已移动'));
  };
  return (
    <Modal title={mt('Move to…', '移动到')} onClose={() => setModal(null)}>
      <div className="modal-body">
        <input
          autoFocus
          className="full-input"
          placeholder={mt('Search for a destination page…', '搜索目标页面…')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="move-list">
          <button onClick={() => choose(null)}>
            <Folder size={18} />
            <div>
              <strong>{mt('Personal pages', '个人页面')}</strong>
              <small>{mt('Workspace top level', '工作空间顶层')}</small>
            </div>
          </button>
          {pages.map((page) => (
            <button key={page.id} onClick={() => choose(page.id)}>
              <PageIcon icon={page.icon} />
              <div>
                <strong>{page.title || mt('Untitled', '无标题')}</strong>
                <small>
                  {ancestors(workspace!.pages, page.id)
                    .map((p) => p.title || mt('Untitled', '无标题'))
                    .join(' / ') || workspace!.name}
                </small>
              </div>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function flattenBlocksForDiff(blocks: JsonBlock[]): string[] {
  const lines: string[] = [];
  const visit = (items: JsonBlock[], depth = 0) => {
    for (const b of items) {
      const prefix = '  '.repeat(depth);
      const body =
        b.type === 'mermaid'
          ? `[mermaid] ${String(b.props?.code || '').replace(/\s+/g, ' ').trim()}`
          : b.type === 'equation'
            ? `[math] ${String(b.props?.expression || '').trim()}`
            : plainText(b.content).trim();
      lines.push(`${prefix}[${b.type}] ${body || '(empty)'}`);
      if (b.children?.length) visit(b.children, depth + 1);
    }
  };
  visit(blocks || []);
  return lines;
}

function computeLineDiff(older: string[], current: string[]): Array<{ kind: 'same' | 'added' | 'removed'; text: string }> {
  const oldSet = new Set(older);
  const curSet = new Set(current);
  const out: Array<{ kind: 'same' | 'added' | 'removed'; text: string }> = [];
  let oi = 0;
  let ci = 0;
  while (oi < older.length || ci < current.length) {
    if (oi < older.length && ci < current.length && older[oi] === current[ci]) {
      out.push({ kind: 'same', text: current[ci] });
      oi++;
      ci++;
    } else if (oi < older.length && !curSet.has(older[oi])) {
      out.push({ kind: 'removed', text: older[oi] });
      oi++;
    } else if (ci < current.length && !oldSet.has(current[ci])) {
      out.push({ kind: 'added', text: current[ci] });
      ci++;
    } else if (oi < older.length) {
      out.push({ kind: 'removed', text: older[oi] });
      oi++;
    } else if (ci < current.length) {
      out.push({ kind: 'added', text: current[ci] });
      ci++;
    }
  }
  return out;
}

export function HistoryDialog() {
  useI18n();
  const { workspace, modal, setModal, patch, notify, retrySave, api } = useWorkspace();
  const [versions, setVersions] = useState<Version[]>([]);
  const [selected, setSelected] = useState<Version | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingSnap, setSavingSnap] = useState(false);
  const [snapLabel, setSnapLabel] = useState('');
  const [viewMode, setViewMode] = useState<'preview' | 'diff'>('preview');
  const page = workspace!.pages.find((p) => p.id === (modal?.pageId || workspace!.activePageId));

  const loadVersions = async (targetPageId: string, selectNewest = true) => {
    const items = await (window.native?.versions(targetPageId) || Promise.resolve([]));
    setVersions(items);
    if (selectNewest) setSelected(items[0] || null);
    return items;
  };

  useEffect(() => {
    if (!page) {
      setLoading(false);
      return;
    }
    loadVersions(page.id)
      .catch(() => notify(mt('Could not read page history', '无法读取页面历史')))
      .finally(() => setLoading(false));
  }, [page?.id]);

  if (!page) {
    return (
      <Modal title={mt('Page history', '页面历史')} onClose={() => setModal(null)}>
        <div className="modal-body">
          <p>{mt('Open a page first to inspect its version history.', '请先打开需要查看历史的页面。')}</p>
        </div>
      </Modal>
    );
  }

  const createCheckpoint = async () => {
    setSavingSnap(true);
    try {
      const cleanLabel = snapLabel.trim() || mt('Manual checkpoint', '手动检查点');
      if (window.native) {
        await retrySave();
        await window.native.snapshot(page, cleanLabel);
        await loadVersions(page.id, true);
      } else {
        const snap: Version = {
          id: crypto.randomUUID(),
          at: Date.now(),
          label: cleanLabel,
          page: structuredClone(page),
        };
        setVersions((prev) => [snap, ...prev]);
        setSelected(snap);
      }
      setSnapLabel('');
      notify(mt(`Saved checkpoint "${cleanLabel}"`, `已保存版本检查点「${cleanLabel}」`));
    } catch (error) {
      notify(mt(`Snapshot failed: ${String(error)}`, `创建快照失败：${String(error)}`));
    } finally {
      setSavingSnap(false);
    }
  };

  const restore = async () => {
    if (!selected) return;
    if (page.locked) {
      notify(mt('Page is locked. Unlock it before restoring a version.', '页面已锁定，请先解锁后再恢复历史版本。'));
      return;
    }
    try {
      if (window.native) {
        if (!(await retrySave())) throw new Error(mt('Save your current changes first', '请先保存当前修改'));
        await api('history.restore', { pageId: page.id, versionId: selected.id });
        setModal(null);
        notify(mt('Restored the selected version. The version before restoring was kept.', '已恢复到所选版本，恢复前的版本已保留'));
        return;
      }
      const { title, blocks, icon, cover, coverPosition, font, smallText, fullWidth, database, values } =
        selected.page;
      patch(page.id, {
        title,
        blocks,
        icon,
        cover,
        coverPosition,
        font,
        smallText,
        fullWidth,
        database,
        values,
      });
      window.dispatchEvent(new CustomEvent('mini:restore', { detail: { id: page.id, blocks } }));
      setModal(null);
      notify(mt('Restored the selected version. The version before restoring was kept.', '已恢复到所选版本，恢复前的版本已保留'));
    } catch {
      notify(mt('Restore failed. Try again.', '恢复失败，请重试'));
    }
  };

  const diffRows =
    selected && viewMode === 'diff'
      ? computeLineDiff(flattenBlocksForDiff(selected.page.blocks), flattenBlocksForDiff(page.blocks))
      : [];

  return (
    <Modal title={mt('Page history & snapshots', '页面历史与快照')} wide onClose={() => setModal(null)}>
      <div className="history-checkpoint-bar">
        <input
          type="text"
          value={snapLabel}
          aria-label={mt('Checkpoint name', '快照名称')}
          placeholder={mt('Checkpoint label (optional, e.g. Before refactor)…', '输入检查点备注（可选，例如：改版前备份）…')}
          onChange={(e) => setSnapLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void createCheckpoint();
            }
          }}
        />
        <button
          type="button"
          className="primary-button"
          data-history-save-checkpoint="true"
          disabled={savingSnap}
          onClick={() => void createCheckpoint()}
        >
          {savingSnap ? <LoaderCircle className="spin" size={14} /> : <BookmarkPlus size={14} />}
          {mt('Save Checkpoint', '保存快照')}
        </button>
      </div>
      {loading ? (
        <div className="modal-loading">
          <LoaderCircle className="spin" />
        </div>
      ) : versions.length ? (
        <div className="history-layout">
          <div className="history-list">
            {versions.map((version) => (
              <button
                className={selected?.id === version.id ? 'selected' : ''}
                key={version.id}
                onClick={() => setSelected(version)}
              >
                <Clock3 size={15} />
                <div>
                  <strong>{version.label ? `${version.label} · ${formatDate(version.at)}` : formatDate(version.at)}</strong>
                  <small>{version.page.title || mt('Untitled', '无标题')}</small>
                </div>
              </button>
            ))}
          </div>
          <div className="history-preview">
            <div className="history-preview-head">
              <h2>{selected?.page.title || mt('Untitled', '无标题')}</h2>
              <div className="history-mode-toggle" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'preview'}
                  className={viewMode === 'preview' ? 'is-active' : ''}
                  onClick={() => setViewMode('preview')}
                >
                  {mt('Preview', '预览')}
                </button>
                <button
                  type="button"
                  role="tab"
                  data-history-diff-tab="true"
                  aria-selected={viewMode === 'diff'}
                  className={viewMode === 'diff' ? 'is-active' : ''}
                  onClick={() => setViewMode('diff')}
                >
                  <GitCompare size={13} />
                  {mt('Diff vs Current', '对比当前版本')}
                </button>
              </div>
            </div>
            <div className="history-preview-body">
              {selected && viewMode === 'preview' && <BlockPreview blocks={selected.page.blocks} />}
              {selected && viewMode === 'diff' && (
                <div className="history-diff-view">
                  {selected.page.title !== page.title && (
                    <div className="history-diff-title-change">
                      <span className="diff-removed">− {selected.page.title || mt('Untitled', '无标题')}</span>
                      <span className="diff-added">+ {page.title || mt('Untitled', '无标题')}</span>
                    </div>
                  )}
                  {diffRows.map((row, idx) => (
                    <div key={idx} className={`history-diff-line is-${row.kind}`}>
                      <span className="diff-sign">{row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : ' '}</span>
                      <code>{row.text}</code>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <button
              className="primary-button"
              data-history-restore="true"
              disabled={Boolean(page.locked)}
              title={page.locked ? mt('Page is locked', '页面已锁定') : undefined}
              onClick={() => void restore()}
            >
              <RotateCcw size={15} />
              {mt('Restore this version', '恢复此版本')}
            </button>
          </div>
        </div>
      ) : (
        <EmptyState
          icon={<History size={32} />}
          title={mt('No history versions yet', '还没有历史版本')}
          description={mt('Click "Save Checkpoint" above anytime, or keep editing — Mission automatically snapshots versions every 5 minutes (up to 60 versions).', '点击上方「保存快照」即可立即记录当前版本；编辑时也会每 5 分钟自动保留一个版本（最多 60 个）。')}
        />
      )}
    </Modal>
  );
}

export function ImportDialog() {
  useI18n();
  const { setModal, update, navigate, notify, retrySave, api } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const importFiles = async (files: { name: string; content?: string; path?: string }[]) => {
    if (!files.length) return;
    setBusy(true);
    try {
      if (window.native) {
        if (!(await retrySave())) throw new Error(mt('Save your current changes first', '请先保存当前修改'));
        let first: string | undefined;
        let omittedDependencies = 0;
        for (const file of files) {
          const result = await api('file.import', file);
          first ||= result.pages[0];
          omittedDependencies += result.omittedDependencies || 0;
        }
        if (first) {
          navigate(first);
          notify(
            omittedDependencies
              ? mt(
                  `Imported ${files.length} ${files.length === 1 ? 'file' : 'files'}; ${omittedDependencies} external dependencies were omitted.`,
                  `已导入 ${files.length} 个文件；文件外的 ${omittedDependencies} 条依赖未复制`,
                )
              : mt(`Imported ${files.length} ${files.length === 1 ? 'file' : 'files'}`, `已导入 ${files.length} 个文件`),
          );
          setModal(null);
        }
        return;
      }
      let editor: ReturnType<Awaited<typeof import('./Editor')>['createExportEditor']> | null = null;
      const pages: Page[] = [];
      for (const file of files) {
        if (/\.csv$/i.test(file.name)) pages.push(...csvPages(file.name, file.content!));
        else {
          editor ||= (await import('./Editor')).createExportEditor();
          const blocks = /\.html?$/i.test(file.name)
            ? await editor.tryParseHTMLToBlocks(file.content!)
            : await editor.tryParseMarkdownToBlocks(file.content!);
          pages.push(
            makePage({
              title: file.name.replace(/\.(md|markdown|txt|html|htm)$/i, ''),
              blocks: blocks.length ? (blocks as JsonBlock[]) : [{ type: 'paragraph', content: '' }],
            }),
          );
        }
      }
      if (pages.length) {
        update((s) => ({ ...s, pages: [...s.pages, ...pages] }));
        navigate(pages[0].id);
        notify(mt(`Imported ${files.length} ${files.length === 1 ? 'file' : 'files'}`, `已导入 ${files.length} 个文件`));
        setModal(null);
      }
    } catch (error) {
      notify(mt(`Import failed: ${String(error)}`, `导入失败：${String(error)}`));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={mt('Import Notes & Databases', '导入笔记与数据表')} onClose={() => setModal(null)}>
      <div className="modal-body">
        <p className="muted">
          {mt(
            'Supports Markdown (.md), plain text (.txt), HTML (.html), CSV (.csv → smart multi-view database with inferred column types), and Mission page JSON (.json).',
            '支持 Markdown (.md)、纯文本 (.txt)、网页 (.html)、CSV（自动推断字段类型并生成表格/看板/日历多视图数据库）以及页面 JSON (.json)。',
          )}
        </p>
        <button
          type="button"
          className="import-dropzone"
          data-import-dropzone="true"
          disabled={busy}
          onClick={() => input.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={async (e) => {
            e.preventDefault();
            const files = await Promise.all(
              Array.from(e.dataTransfer.files).map(async (file) => ({
                name: file.name,
                content: await file.text(),
              })),
            );
            await importFiles(files);
          }}
        >
          {busy ? <LoaderCircle className="spin" size={32} /> : <Upload size={32} strokeWidth={1.3} />}
          <strong>{busy ? mt('Importing…', '正在导入…') : mt('Choose files, or drop them here', '选择文件，或将文件拖到这里')}</strong>
          <span>.md · .txt · .html · .csv · .json</span>
        </button>
        <input
          hidden
          multiple
          type="file"
          ref={input}
          data-import-file-input="true"
          accept=".md,.markdown,.txt,.html,.htm,.csv,.json"
          onChange={async (e) => {
            const files = await Promise.all(
              Array.from(e.target.files || []).map(async (file) => ({
                name: file.name,
                content: await file.text(),
              })),
            );
            e.target.value = '';
            await importFiles(files);
          }}
        />
        <p className="settings-footnote">
          {mt(
            'Standard Markdown & CSV exports can be imported directly after unzipping — CSV tables automatically infer checkbox, number, date, URL, and select tags.',
            '标准 Markdown 与 CSV 导出包解压后即可直接导入；CSV 表格会自动识别复选框、数值、日期、链接与标签列。',
          )}
        </p>
      </div>
    </Modal>
  );
}

export function ExportDialog() {
  useI18n();
  const { workspace, modal, setModal, notify, retrySave } = useWorkspace();
  const page = workspace!.pages.find((p) => p.id === (modal?.pageId || workspace!.activePageId));
  const embeddedDbPage = page && !page.database
    ? workspace!.pages.find((candidate) =>
        !candidate.trashedAt &&
        candidate.database &&
        page.blocks.some((b) => b.type === 'databaseView' && b.props?.databaseId === candidate.id),
      )
    : undefined;
  const csvTargetPage = page?.database ? page : embeddedDbPage;
  const [format, setFormat] = useState('md');
  const [busy, setBusy] = useState(false);
  const [sendingStudy, setSendingStudy] = useState(false);

  const exportPage = async () => {
    if (!page) return;
    setBusy(true);
    try {
      let saved = false;
      if (format === 'pdf') {
        setModal(null);
        setTimeout(() => {
          void (window.native?.printPDF ? window.native.printPDF() : (window.print(), Promise.resolve(true)));
        }, 60);
        return;
      }
      const targetId = format === 'csv' && csvTargetPage ? csvTargetPage.id : page.id;
      if (window.native) {
        if (!(await retrySave())) throw new Error(mt('Save your current changes first', '请先保存当前修改'));
        saved = await window.native.exportPage(targetId, format);
      } else {
        const blocks = portableBlocks(page.blocks, workspace!);
        let content: string;
        if (format === 'csv' && csvTargetPage) {
          content = databaseCSV(csvTargetPage, workspace!);
        } else {
          const { createExportEditor } = await import('./Editor');
          const editor = createExportEditor();
          content =
            format === 'html'
              ? await editor.blocksToFullHTML(blocks as any)
              : await editor.blocksToMarkdownLossy(blocks as any);
        }
        if (format === 'md') content = `# ${page.title || mt('Untitled', '无标题')}\n\n${content}`;
        if (format === 'html') {
          const title = (page.title || mt('Untitled', '无标题'))
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;');
          content = `<!doctype html><html lang="${interfaceLanguage() === 'zh-CN' ? 'zh-CN' : 'en'}"><meta charset="utf-8"><title>${title}</title><style>body{max-width:760px;margin:64px auto;font:16px/1.7 -apple-system,sans-serif;color:#37352f;padding:0 24px}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:8px}blockquote{border-left:3px solid #aaa;padding-left:16px}pre{background:#f5f5f5;padding:16px;overflow:auto}</style><body><h1>${title}</h1>${content}</body></html>`;
        }
        const name = `${page.title || mt('Untitled', '无标题')}.${format}`;
        const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        URL.revokeObjectURL(url);
        saved = true;
      }
      if (saved) {
        notify(mt('Page exported', '页面已导出'));
        setModal(null);
      }
    } catch (error) {
      notify(mt(`Export failed: ${String(error)}`, `导出失败：${String(error)}`));
    } finally {
      setBusy(false);
    }
  };

  const sendToStudy = async () => {
    if (!page) return;
    setSendingStudy(true);
    try {
      await retrySave();
      const { title } = await sendMissionPageToStudyLibrary(page, workspace!);
      notify(
        mt(
          `Sent "${title}" to Study Library — open Library → Study Library to annotate & build flashcards`,
          `已将「${title}」发送到阅读学习库 —— 可在资料库直接批注、建脑图与闪卡`,
        ),
      );
      setModal(null);
    } catch (error) {
      notify(mt(`Could not send to Study Library: ${String(error)}`, `发送到阅读学习库失败：${String(error)}`));
    } finally {
      setSendingStudy(false);
    }
  };

  return (
    <Modal title={mt('Export & Share Page', '导出与跨空间流转')} onClose={() => setModal(null)}>
      <div className="modal-body">
        {page ? (
          <>
            <div className="export-page-name">
              <PageIcon icon={page.icon} size={26} />
              <strong>{page.title || mt('Untitled', '无标题')}</strong>
            </div>
            <label className="field-label">
              {mt('Export format', '导出格式')}
              <AppSelect value={format} onChange={(e) => setFormat(e.target.value)}>
                <option value="md">Markdown (.md)</option>
                <option value="html">{mt('Web page (.html)', '网页 (.html)')}</option>
                {window.native && <option value="json">{mt('Full Mission page (.json)', '完整页面结构 (.json)')}</option>}
                {Boolean(csvTargetPage) && <option value="csv">{mt('CSV database (.csv)', 'CSV 数据表 (.csv)')}</option>}
                <option value="pdf">{mt('Print / Save as PDF', '打印 / 导出 PDF')}</option>
              </AppSelect>
            </label>
            <p className="muted">
              {format === 'pdf'
                ? mt('Open the system print dialog to save a clean print-ready PDF.', '打开打印预览，以排版整洁的格式另存为 PDF。')
                : format === 'csv'
                  ? mt('Export all records and properties in this database as UTF-8 CSV.', '将数据库内的全部记录与属性列导出为标准 CSV。')
                  : mt('Export the page content cleanly for local archiving or sharing.', '导出页面完整正文结构，便于本地归档或迁移。')}
            </p>
            <div className="export-study-bridge">
              <div>
                <strong>{mt('Aexus Study Studio Bridge', 'Aexus Study 精读工作台联动')}</strong>
                <small>
                  {mt(
                    'Send a Markdown snapshot of this page straight into Study Library for split-screen reading, mind-mapping & FSRS flashcards.',
                    '一键将当前页面同步到「阅读学习资料库」，直接开启分屏精读、脑图摘录与间隔重复闪卡。',
                  )}
                </small>
              </div>
              <button
                type="button"
                className="secondary-button"
                data-export-send-to-study="true"
                disabled={sendingStudy || busy}
                onClick={() => void sendToStudy()}
              >
                {sendingStudy ? <LoaderCircle className="spin" size={14} /> : <BookOpen size={14} />}
                {mt('Send to Study Library', '发送到阅读学习库')}
              </button>
            </div>
            <div className="modal-actions">
              <button className="secondary-button" onClick={() => setModal(null)}>
                {mt('Cancel', '取消')}
              </button>
              <button className="primary-button" data-export-confirm="true" disabled={busy || sendingStudy} onClick={() => void exportPage()}>
                {busy ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
                {mt('Export', '导出')}
              </button>
            </div>
          </>
        ) : (
          <p>{mt('Open the page you want to export first.', '请先打开需要导出的页面。')}</p>
        )}
      </div>
    </Modal>
  );
}

export function HelpDialog() {
  useI18n();
  const { setModal } = useWorkspace();
  const shortcuts: [string, string][] = [
    ['⌘ N', mt('New page', '新建页面')],
    ['⌘ T', mt('New tab', '新建标签页')],
    ['⌘ Click page', mt('Open in new tab', '在新标签页打开')],
    ['⌘ K', mt('Global search & commands', '全局搜索与命令面板')],
    ['⌘ P', mt('Search all Mission pages', '搜索所有 Mission 页面')],
    ['⌘ F', mt('Find in current page', '在当前页面中查找')],
    ['⌘ \\', mt('Expand / collapse sidebar', '展开 / 收起侧边栏')],
    ['⌘ [ / ⌘ ]', mt('Back / forward', '后退 / 前进')],
    ['⌘ B / ⌘ I / ⌘ U', mt('Bold / italic / underline', '加粗 / 斜体 / 下划线')],
    ['⌘ Z / ⌘ ⇧ Z', mt('Undo / redo', '撤销 / 重做')],
    ['⌘ D', mt('Duplicate current or selected blocks', '复制当前块或选中的块')],
    ['⌘ ⌥ 1 / 2 / 3', mt('Convert to Heading 1 / 2 / 3', '转换为标题 1 / 2 / 3')],
    ['⌘ ⌥ 4 / 5 / 6', mt('To-do / bulleted list / numbered list', '待办 / 无序列表 / 有序列表')],
    ['⌘ ⌥ 7 / 8 / 9', mt('Toggle / code / quote', '折叠 / 代码 / 引用')],
    ['⌘ Enter', mt('Toggle to-do completion', '切换待办完成状态')],
    ['⌘ ⇧ H', mt('Repeat the last used color', '重复上次使用的颜色')],
    ['/', mt('Open the block insert menu', '打开块插入菜单')],
    ['@', mt('Link to another page', '链接到其他页面')],
    ['Tab / ⇧ Tab', mt('Increase / decrease list indentation', '增加 / 减少列表缩进')],
    ['⌘ ⇧ E', mt('Export current page', '导出当前页面')],
  ];
  return (
    <Modal title={mt('Writing, at your fingertips', '写作，得心应手')} onClose={() => setModal(null)}>
      <div className="modal-body help-body">
        <p className="muted">{mt('Select text to format it. Drag the ⋮⋮ handle on the left of a block to reorder.', '选中文字即可格式化，拖动块左侧的 ⋮⋮ 调整顺序。')}</p>
        <div className="shortcut-list">
          {shortcuts.map(([key, label]) => (
            <div key={key}>
              <span>{label}</span>
              <kbd>{key}</kbd>
            </div>
          ))}
        </div>
        <div className="help-tip">
          {mt('Type # then space for a heading, - then space for a list, [] then space for a to-do. All changes are saved locally automatically.', '输入 # 加空格创建标题，- 加空格创建列表，[] 加空格创建待办。所有修改会自动保存在本机。')}
        </div>
      </div>
    </Modal>
  );
}
