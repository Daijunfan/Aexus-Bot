import '../styles/library-modals.css';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpenCheck,
  Check,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Layers,
  Network,
  NotebookText,
  Sparkles,
  X,
} from 'lucide-react';
import type { FileLocation } from '../../../shared/transfers';
import { api } from '../api';
import { useSurfaceMotion } from '../chat/surfaceMotion';
import { downloadFile, revealFile } from '../file-actions';
import { lt, useI18n } from './libraryText';
import {
  buildAnkiTsv,
  buildStudyMarkdownOutline,
  isLibrarySurfaceActive,
  libraryPortalRoot,
  sanitizeExportStem,
  triggerBrowserTextDownload,
} from './studyHelpers';

export type ExportFormatOption =
  | 'md'
  | 'apkg'
  | 'tsv'
  | 'html'
  | 'docx'
  | 'pdf'
  | 'opml'
  | 'xmind'
  | 'annotated-pdf'
  | 'mission-page';

type FormatSpec = {
  id: ExportFormatOption;
  ext: string;
  en: string;
  zh: string;
  descEn: string;
  descZh: string;
  icon: typeof FileText;
  requiresPdfDoc?: boolean;
};

const FORMAT_SPECS: FormatSpec[] = [
  {
    id: 'md',
    ext: '.md',
    en: 'Markdown Outline (.md)',
    zh: 'Markdown 结构化大纲 (.md)',
    descEn: 'Hierarchical headings, excerpts, notes, tags & source page references',
    descZh: '完整层级标题、原文摘录、批注、标签与页码锚点',
    icon: FileText,
  },
  {
    id: 'apkg',
    ext: '.apkg',
    en: 'Anki Deck Package (.apkg)',
    zh: 'Anki 记忆卡包 (.apkg)',
    descEn: 'Ready-to-import Anki package with Cloze, Image Occlusion & media',
    descZh: '含挖空、图片遮挡与截图媒体的原生 Anki 卡包',
    icon: Layers,
  },
  {
    id: 'tsv',
    ext: '.tsv',
    en: 'Anki / CSV Flashcards (.tsv)',
    zh: '通用制表符闪卡表 (.tsv)',
    descEn: 'Lightweight Front / Back / Tags table for Anki, Quizlet & spreadsheets',
    descZh: '正反面与标签分列导出的轻量闪卡表格',
    icon: FileSpreadsheet,
  },
  {
    id: 'html',
    ext: '.html',
    en: 'Printable Study Sheet (.html)',
    zh: '可打印精读讲义 (.html)',
    descEn: 'Standalone formatted study handout with embedded excerpt snapshots',
    descZh: '自带排版与原文截图的单文件精读复习讲义',
    icon: BookOpenCheck,
  },
  {
    id: 'docx',
    ext: '.docx',
    en: 'Word Document (.docx)',
    zh: 'Word 文档 (.docx)',
    descEn: 'Editable Office document preserving hierarchy, excerpts & notes',
    descZh: '保留大纲层级、摘录与批注的可编辑 Word 文档',
    icon: FileText,
  },
  {
    id: 'pdf',
    ext: '.pdf',
    en: 'MindMap Vector PDF (.pdf)',
    zh: '矢量脑图海报 PDF (.pdf)',
    descEn: 'High-resolution vector MindMap poster / tiled A3 sheets',
    descZh: '高清矢量脑图全景海报或分页 PDF',
    icon: Network,
  },
  {
    id: 'xmind',
    ext: '.xmind',
    en: 'Mind Map Archive (.xmind)',
    zh: '思维导图文件 (.xmind)',
    descEn: 'Portable .xmind archive with branches, boundaries, summaries & links',
    descZh: '含分支、外框、概要与关联线的标准 .xmind 导图文件',
    icon: Network,
  },
  {
    id: 'opml',
    ext: '.opml',
    en: 'OPML Outline (.opml)',
    zh: 'OPML 通用大纲 (.opml)',
    descEn: 'Interoperable outline format for standard outliner & mind-mapping tools',
    descZh: '兼容主流大纲与思维导图工具的通用交换格式',
    icon: FileCode2,
  },
  {
    id: 'annotated-pdf',
    ext: '.pdf',
    en: 'Annotated Source PDF (.pdf)',
    zh: '带批注高亮原书 PDF (.pdf)',
    descEn: 'Bake highlights, underlines, boxes & margin notes into a portable PDF',
    descZh: '将高亮、下划线、边框与页边批注烘焙进原书 PDF',
    icon: FileText,
    requiresPdfDoc: true,
  },
  {
    id: 'mission-page',
    ext: '',
    en: 'Send to Mission Notebook Page',
    zh: '一键生成 Mission 笔记页面',
    descEn: 'Create a structured Mission Notebook page from this study tree',
    descZh: '在 Mission 视图直接生成结构化精读笔记页，随时联动 Agent 任务',
    icon: NotebookText,
  },
];

export function StudyExportModal(props: {
  workspace?: string;
  studySet: any;
  activeDocument?: any | null;
  selectedCardIds?: string[];
  onClose: () => void;
  onExported?: (message: string) => void;
}) {
  const { workspace, studySet, activeDocument, selectedCardIds, onClose, onExported } = props;
  useI18n();
  const backdropRef = useSurfaceMotion<HTMLDivElement>('dialog');
  const gridRef = useRef<HTMLDivElement | null>(null);

  const hasPdfDoc = Boolean(
    activeDocument &&
      (activeDocument.kind === 'pdf' || activeDocument.format === 'pdf') &&
      typeof activeDocument.id === 'string',
  );

  const [format, setFormat] = useState<ExportFormatOption>('md');
  const [includeImages, setIncludeImages] = useState(true);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [poster, setPoster] = useState(true);
  const [selectionOnly, setSelectionOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedResult, setSavedResult] = useState<{
    relPath?: string;
    label: string;
    missionPageId?: string;
  } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(backdropRef.current)) return;
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const callReader = async (method: string, params: Record<string, unknown>) =>
    api.call<any>('reader.call', {
      ...(workspace ? { workspace } : {}),
      method,
      params,
    });

  const allocateUniqueExportPath = async (stem: string, ext: string): Promise<string> => {
    await callReader('fs.mkdir', { path: 'Exports' }).catch(() => {});
    const listing = await callReader('fs.list', { path: 'Exports' }).catch(() => ({ entries: [] }));
    const existing = new Set(
      Array.isArray(listing?.entries) ? listing.entries.map((e: any) => String(e?.name ?? '')) : [],
    );
    for (let i = 0; i < 500; i++) {
      const fileName = i === 0 ? `${stem}${ext}` : `${stem}-${i + 1}${ext}`;
      if (!existing.has(fileName)) return `Exports/${fileName}`;
    }
    return `Exports/${stem}-${Date.now()}${ext}`;
  };

  const resolveExportFileLocation = (relPath: string): FileLocation => {
    if (workspace) {
      const sep = workspace.includes('\\') ? '\\' : '/';
      const base = workspace.replace(/[\\/]+$/, '');
      return { local: true, path: `${base}${sep}${relPath.replace(/\//g, sep)}` };
    }
    return { asset: 'reader:library', path: relPath };
  };

  const handleRunExport = async () => {
    if (!studySet?.id || busy) return;
    setBusy(true);
    setError('');
    setSavedResult(null);
    try {
      const stem = sanitizeExportStem(studySet.title || 'Study-Notes');
      const scopedIds =
        selectionOnly && Array.isArray(selectedCardIds) && selectedCardIds.length > 0
          ? selectedCardIds
          : undefined;

      if (format === 'mission-page') {
        const full = Array.isArray(studySet.cards)
          ? studySet
          : await callReader('study.get', { setId: studySet.id });
        const rawCards: any[] = Array.isArray(full.cards) ? full.cards : [];
        const subset = {
          ...full,
          cards: rawCards.filter((c: any) => {
            if (scopedIds && !scopedIds.includes(String(c.id))) return false;
            if (reviewOnly && !c?.review?.enabled) return false;
            return true;
          }),
        };
        const markdown = buildStudyMarkdownOutline(subset);
        const createdPage = await api.call<{ id: string; title: string }>('notebook.call', {
          method: 'page.create',
          params: {
            title: `${full.title || stem} · ${lt('Study Notes', '精读笔记')}`,
            icon: 'book-open',
            color: 'white',
          },
        });
        await api.call('notebook.call', {
          method: 'page.write-markdown',
          params: {
            pageId: createdPage.id,
            mode: 'replace',
            markdown,
          },
        });
        const msg = lt(
          `Created Mission page "${createdPage.title}"`,
          `已在 Mission 创建结构化精读页面「${createdPage.title}」`,
        );
        setSavedResult({ label: msg, missionPageId: createdPage.id });
        onExported?.(msg);
        return;
      }

      if (format === 'tsv') {
        const full = Array.isArray(studySet.cards)
          ? studySet
          : await callReader('study.get', { setId: studySet.id });
        const rawCards: any[] = Array.isArray(full.cards) ? full.cards : [];
        const subset = {
          ...full,
          cards: rawCards.filter((c: any) => {
            if (scopedIds && !scopedIds.includes(String(c.id))) return false;
            if (reviewOnly && !c?.review?.enabled) return false;
            return true;
          }),
        };
        const tsv = buildAnkiTsv(subset);
        const relPath = await allocateUniqueExportPath(`${stem}-anki`, '.tsv');
        let wroteToWorkspace = false;
        try {
          await callReader('fs.write', { path: relPath, content: tsv });
          wroteToWorkspace = true;
        } catch {
          wroteToWorkspace = false;
        }
        if (!wroteToWorkspace) {
          triggerBrowserTextDownload(
            `${stem}-anki.tsv`,
            tsv,
            'text/tab-separated-values;charset=utf-8',
          );
        }
        const msg = wroteToWorkspace
          ? lt(`Exported Anki TSV (${relPath})`, `已导出 Anki TSV 闪卡表（${relPath}）`)
          : lt(`Downloaded ${stem}-anki.tsv`, `已下载 ${stem}-anki.tsv`);
        setSavedResult({ relPath: wroteToWorkspace ? relPath : undefined, label: msg });
        onExported?.(msg);
        return;
      }

      if (format === 'annotated-pdf') {
        if (!hasPdfDoc || !activeDocument?.id) {
          throw new Error(
            lt(
              'Open a PDF document first to export an annotated PDF.',
              '请先打开一份 PDF 文献以导出带批注 PDF。',
            ),
          );
        }
        const docStem = sanitizeExportStem(activeDocument.title || stem);
        const relPath = await allocateUniqueExportPath(`${docStem}-annotated`, '.pdf');
        await callReader('document.pdf.export', {
          id: activeDocument.id,
          expectedSourceVersion: activeDocument.sourceVersion,
          path: relPath,
          setIds: [studySet.id],
          includeNotes: true,
        });
        const msg = lt(
          `Exported annotated PDF to ${relPath}`,
          `已导出带批注原书 PDF 到 ${relPath}`,
        );
        setSavedResult({ relPath, label: msg });
        onExported?.(msg);
        return;
      }

      if (format === 'xmind') {
        const relPath = await allocateUniqueExportPath(stem, '.xmind');
        const rev = Number(studySet.revision ?? 1);
        await callReader('study.mindmap.xmind.export', {
          path: relPath,
          setIds: [studySet.id],
          expectedRevisions: { [studySet.id]: rev },
        });
        const msg = lt(
          `Exported .xmind archive to ${relPath}`,
          `已导出 .xmind 导图文件到 ${relPath}`,
        );
        setSavedResult({ relPath, label: msg });
        onExported?.(msg);
        return;
      }

      const spec = FORMAT_SPECS.find((s) => s.id === format)!;
      const relPath = await allocateUniqueExportPath(stem, spec.ext);
      await callReader('study.export.file', {
        setId: studySet.id,
        path: relPath,
        format,
        includeImages,
        reviewOnly,
        expanded,
        ...(format === 'pdf' ? { poster } : {}),
        ...(format === 'apkg' ? { deckName: studySet.title || stem } : {}),
        ...(scopedIds ? { cardIds: scopedIds } : {}),
      });
      const msg = lt(`Exported to ${relPath}`, `已导出到 ${relPath}`);
      setSavedResult({ relPath, label: msg });
      onExported?.(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const enabledSpecs = FORMAT_SPECS.filter((s) => !s.requiresPdfDoc || hasPdfDoc);

  const handleOptionKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, currentId: ExportFormatOption) => {
    if (busy) return;
    const dirs: Record<string, number> = {
      ArrowRight: 1,
      ArrowDown: 1,
      ArrowLeft: -1,
      ArrowUp: -1,
    };
    const step = dirs[e.key];
    if (!step) return;
    e.preventDefault();
    const idx = enabledSpecs.findIndex((s) => s.id === currentId);
    if (idx < 0) return;
    const nextSpec = enabledSpecs[(idx + step + enabledSpecs.length) % enabledSpecs.length];
    if (!nextSpec) return;
    setFormat(nextSpec.id);
    setSavedResult(null);
    setError('');
    gridRef.current
      ?.querySelector<HTMLButtonElement>(`[data-export-format="${nextSpec.id}"]`)
      ?.focus();
  };

  const canFilterSelected = Array.isArray(selectedCardIds) && selectedCardIds.length > 0;
  const showToggles =
    format !== 'annotated-pdf' &&
    format !== 'xmind' &&
    (['md', 'html', 'docx', 'apkg', 'pdf', 'opml', 'tsv', 'mission-page'].includes(format) ||
      canFilterSelected);

  return createPortal(
    <div
      ref={backdropRef}
      className="library-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="library-modal-card library-export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="library-export-modal-title"
      >
        <header className="library-export-head">
          <div>
            <h3 id="library-export-modal-title">
              <Sparkles size={16} />
              <span>{lt('Export & Synthesize Study Set', '导出学习集与跨视图联动')}</span>
            </h3>
            <p>
              {studySet?.title || lt('Study Set', '学习集')}
              {typeof studySet?.cardCount === 'number' || Array.isArray(studySet?.cards)
                ? ` · ${Array.isArray(studySet?.cards) ? studySet.cards.length : studySet.cardCount} ${lt('cards', '张卡片')}`
                : ''}
            </p>
          </div>
          <button
            type="button"
            className="mn-icon-btn"
            disabled={busy}
            aria-label={lt('Close', '关闭')}
            title={lt('Close (Esc)', '关闭 (Esc)')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        <div className="library-export-body">
          <div
            ref={gridRef}
            className="library-export-grid"
            role="radiogroup"
            aria-label={lt('Export format', '导出格式')}
          >
            {FORMAT_SPECS.map((spec) => {
              const IconComp = spec.icon;
              const active = format === spec.id;
              const unavailable = Boolean(spec.requiresPdfDoc && !hasPdfDoc);
              return (
                <button
                  key={spec.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  disabled={busy || unavailable}
                  data-export-format={spec.id}
                  className={`library-export-option${active ? ' is-active' : ''}${unavailable ? ' is-unavailable' : ''}`}
                  title={
                    unavailable
                      ? lt(
                          'Open a PDF document in Split Studio to bake annotations into a PDF',
                          '在精读工作台中打开 PDF 文献后即可导出带批注 PDF',
                        )
                      : undefined
                  }
                  onKeyDown={(e) => handleOptionKeyDown(e, spec.id)}
                  onClick={() => {
                    if (unavailable || busy) return;
                    setFormat(spec.id);
                    setSavedResult(null);
                    setError('');
                  }}
                >
                  <span className="library-export-icon">
                    <IconComp size={16} />
                  </span>
                  <span className="library-export-copy">
                    <strong>{lt(spec.en, spec.zh)}</strong>
                    <small>
                      {unavailable
                        ? lt('Requires an open PDF document', '需先打开一份 PDF 文献')
                        : lt(spec.descEn, spec.descZh)}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>

          {showToggles && (
            <div className="library-export-toggles">
              {['md', 'html', 'docx', 'apkg', 'pdf'].includes(format) && (
                <label className="mn-toggle">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={includeImages}
                    onChange={(e) => {
                      setIncludeImages(e.target.checked);
                      setSavedResult(null);
                      setError('');
                    }}
                  />
                  <span>{lt('Include excerpt snapshots & images', '包含原文框选截图与图片媒体')}</span>
                </label>
              )}
              {['md', 'html', 'docx', 'apkg', 'opml', 'tsv', 'mission-page'].includes(format) && (
                <label className="mn-toggle">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={reviewOnly}
                    onChange={(e) => {
                      setReviewOnly(e.target.checked);
                      setSavedResult(null);
                      setError('');
                    }}
                  />
                  <span>{lt('Only flashcard-enabled cards', '仅导出已加入闪卡复习的卡片')}</span>
                </label>
              )}
              {['md', 'pdf'].includes(format) && (
                <label className="mn-toggle">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={expanded}
                    onChange={(e) => {
                      setExpanded(e.target.checked);
                      setSavedResult(null);
                      setError('');
                    }}
                  />
                  <span>{lt('Expand all collapsed branches', '展开全部已折叠的脑图分支')}</span>
                </label>
              )}
              {format === 'pdf' && (
                <label className="mn-toggle">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={poster}
                    onChange={(e) => {
                      setPoster(e.target.checked);
                      setSavedResult(null);
                      setError('');
                    }}
                  />
                  <span>{lt('Single continuous poster page', '单张无接缝全尺寸海报页')}</span>
                </label>
              )}
              {canFilterSelected && (
                <label className="mn-toggle">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={selectionOnly}
                    onChange={(e) => {
                      setSelectionOnly(e.target.checked);
                      setSavedResult(null);
                      setError('');
                    }}
                  />
                  <span>
                    {lt(
                      `Export only ${selectedCardIds!.length} selected card(s)`,
                      `仅导出当前选中的 ${selectedCardIds!.length} 张卡片`,
                    )}
                  </span>
                </label>
              )}
            </div>
          )}

          {error && (
            <div className="mn-error" role="alert">
              <span>{error}</span>
            </div>
          )}

          {savedResult && (
            <div className="library-export-success" role="status">
              <Check size={15} />
              <span>{savedResult.label}</span>
              {savedResult.relPath && (
                <div className="library-export-success-actions">
                  <button
                    type="button"
                    className="mn-btn"
                    onClick={() =>
                      void downloadFile(resolveExportFileLocation(savedResult.relPath!)).catch(
                        (err) => setError(err instanceof Error ? err.message : String(err)),
                      )
                    }
                  >
                    <Download size={13} />
                    <span>{lt('Save Copy', '另存文件')}</span>
                  </button>
                  {api.mode === 'desktop' && (
                    <button
                      type="button"
                      className="mn-btn"
                      onClick={() =>
                        void revealFile(resolveExportFileLocation(savedResult.relPath!)).catch(
                          (err) => setError(err instanceof Error ? err.message : String(err)),
                        )
                      }
                    >
                      <FolderOpen size={13} />
                      <span>{lt('Reveal in Finder', '在访达中显示')}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="library-export-foot">
          <button type="button" className="mn-btn mn-btn-ghost" disabled={busy} onClick={onClose}>
            {lt('Close', '关闭')}
          </button>
          <button
            type="button"
            className="mn-btn mn-primary"
            data-confirm-study-export="true"
            disabled={busy}
            onClick={() => void handleRunExport()}
          >
            <Download size={14} />
            <span>
              {busy
                ? lt('Exporting…', '正在导出…')
                : format === 'mission-page'
                  ? lt('Create Mission Page', '生成 Mission 笔记页')
                  : lt('Export Now', '立即导出')}
            </span>
          </button>
        </footer>
      </div>
    </div>,
    libraryPortalRoot(backdropRef.current),
  );
}
