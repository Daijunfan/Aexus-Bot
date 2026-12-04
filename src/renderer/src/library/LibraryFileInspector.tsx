import '../styles/library-modals.css';
import { type ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Eye, PanelLeftClose, PanelLeftOpen, RotateCcw, Save, WrapText, ZoomIn, ZoomOut } from 'lucide-react';
import { api } from '../api';
import { emitAmbientFeedback } from '../chat/ambientFeedback';
import { Icon } from '../components/Icon';
import { downloadFile, revealFile } from '../file-actions';
import { translate as uiText } from '../i18n';
import { activeDialog } from '../office/useDialogFocus';
import { onPluginFlush } from '../plugins';
import { consumeInspectorPrefill } from './libraryCache';
import { formatBytes, isLibrarySurfaceActive, lt, useI18n } from './libraryText';
import type { InspectTarget } from './libraryViewModel';

type LoadedFile = {
  path: string;
  content?: string;
  hash?: string;
  bytes: number;
  binary: boolean;
  mimeType?: string;
  data?: string;
};

const IMAGE_FILE_RE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
const MARKDOWN_FILE_RE = /\.(md|markdown)$/i;
const WORD_RE = /[\u4e00-\u9fff\u3400-\u4dbf]|[A-Za-z0-9_'-]+/g;

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      nodes.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a key={key++} href={match[3]} target="_blank" rel="noreferrer">
          {match[2]}
        </a>,
      );
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function renderInspectorMarkdown(content: string): ReactNode[] {
  const lines = content.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={key++}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const body = renderInlineMarkdown(heading[2]);
      blocks.push(
        level === 1 ? <h1 key={key++}>{body}</h1> : level === 2 ? <h2 key={key++}>{body}</h2> : <h3 key={key++}>{body}</h3>,
      );
      i += 1;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push(<blockquote key={key++}>{renderInlineMarkdown(quoteLines.join(' '))}</blockquote>);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={key++}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={key++}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }
    const para: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s|```|\s*>\s?|\s*[-*+]\s+|\s*\d+\.\s+)/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push(<p key={key++}>{renderInlineMarkdown(para.join(' '))}</p>);
  }
  return blocks;
}
const LINE_HEIGHT_PX = 23;
const GUTTER_PADDING_TOP_PX = 20;
const GUTTER_OVERSCAN_LINES = 20;
const GUTTER_DIRECT_LIMIT = 120;
const LARGE_TEXT_THRESHOLD = 50_000;

function countTextLines(text: string): number {
  if (!text) return 1;
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      lines += 1;
    } else if (code === 13) {
      lines += 1;
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 10) i += 1;
    }
  }
  return lines;
}

function countTextWords(text: string): number {
  if (!text) return 0;
  return (text.match(WORD_RE) ?? []).length;
}

function fileExtensionBadge(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) {
    return name.slice(dot + 1, dot + 7).toUpperCase();
  }
  return 'FILE';
}

export function LibraryFileInspector({
  target,
  sidebarCollapsed = false,
  onToggleSidebar,
  parentTrail,
  onSelectParentTrail,
  registerBackHandler,
  onBack,
  onSaved,
}: {
  target: InspectTarget;
  active?: boolean;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  parentTrail?: Array<{ id: string; label: string }>;
  onSelectParentTrail?: (trailIndex: number) => void;
  registerBackHandler?: (handler: (() => void) | null) => void;
  onBack: () => void;
  onSaved?: () => void;
}) {
  useI18n();
  const [doc, setDoc] = useState<LoadedFile | null>(null);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [softWrap, setSoftWrap] = useState(false);
  const [markdownMode, setMarkdownMode] = useState<'preview' | 'source'>('preview');
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number } | null>(null);
  const [imageZoom, setImageZoom] = useState<number>(1);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const readSeqRef = useRef(0);
  const userEditedRef = useRef(false);
  const pendingSaveRef = useRef<Promise<boolean> | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const progressTrackRef = useRef<HTMLDivElement | null>(null);
  const progressFillRef = useRef<HTMLSpanElement | null>(null);

  const isMacPlatform =
    typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
  const readOnly = Boolean(target.readOnly);
  const isImage = IMAGE_FILE_RE.test(target.initialFileName || target.initialFile);
  const isMarkdown = MARKDOWN_FILE_RE.test(target.initialFileName || target.initialFile);
  const dirty = !readOnly && Boolean(doc) && !doc?.binary && !doc?.data && draft !== (doc?.content ?? '');

  const lines = useMemo(() => countTextLines(draft), [draft]);
  const deferredDraft = useDeferredValue(draft);
  const [deferredWords, setDeferredWords] = useState<number>(0);

  useEffect(() => {
    if (deferredDraft.length <= LARGE_TEXT_THRESHOLD) return;
    const timer = window.setTimeout(() => {
      setDeferredWords(countTextWords(deferredDraft));
    }, 120);
    return () => window.clearTimeout(timer);
  }, [deferredDraft]);

  const words = useMemo(
    () => (deferredDraft.length <= LARGE_TEXT_THRESHOLD ? countTextWords(deferredDraft) : deferredWords),
    [deferredDraft, deferredWords],
  );

  const stats = useMemo(
    () => ({
      words,
      lines: countTextLines(deferredDraft),
      chars: deferredDraft.length,
    }),
    [words, deferredDraft],
  );

  const viewportLinesRef = useRef(40);
  const [gutterWindow, setGutterWindow] = useState<{ start: number; end: number }>({
    start: 0,
    end: 80,
  });
  const gutterWindowRef = useRef(gutterWindow);
  gutterWindowRef.current = gutterWindow;

  const syncGutterWindow = useCallback(
    (scrollTop: number, totalLines: number, force = false) => {
      if (totalLines <= GUTTER_DIRECT_LIMIT) {
        if (gutterWindowRef.current.start !== 0 || gutterWindowRef.current.end !== totalLines) {
          setGutterWindow({ start: 0, end: totalLines });
        }
        return;
      }
      const firstVisible = Math.max(
        0,
        Math.floor(Math.max(0, scrollTop - GUTTER_PADDING_TOP_PX) / LINE_HEIGHT_PX),
      );
      const lastVisible = firstVisible + viewportLinesRef.current;
      const cur = gutterWindowRef.current;
      if (
        force ||
        cur.end > totalLines ||
        (firstVisible < cur.start + 5 && cur.start > 0) ||
        (lastVisible > cur.end - 5 && cur.end < totalLines)
      ) {
        const nextStart = Math.max(0, firstVisible - GUTTER_OVERSCAN_LINES);
        const nextEnd = Math.min(totalLines, lastVisible + GUTTER_OVERSCAN_LINES);
        if (nextStart !== cur.start || nextEnd !== cur.end) {
          setGutterWindow({ start: nextStart, end: nextEnd });
        }
      }
    },
    [],
  );

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      syncGutterWindow(0, lines, true);
      return;
    }
    const measure = () => {
      viewportLinesRef.current = Math.max(20, Math.ceil(el.clientHeight / LINE_HEIGHT_PX));
      syncGutterWindow(el.scrollTop, lines, true);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [lines, syncGutterWindow]);

  const visibleStart = lines <= GUTTER_DIRECT_LIMIT ? 0 : Math.min(gutterWindow.start, Math.max(0, lines - 1));
  const visibleEnd = lines <= GUTTER_DIRECT_LIMIT ? lines : Math.min(lines, Math.max(visibleStart + 1, gutterWindow.end));
  const gutterWidth = Math.max(52, String(lines).length * 8 + 26);
  const gutterText = useMemo(() => {
    const count = Math.max(1, visibleEnd - visibleStart);
    const rows: number[] = [];
    for (let i = 0; i < count; i += 1) rows.push(visibleStart + i + 1);
    return rows.join('\n');
  }, [visibleStart, visibleEnd]);

  const updateScrollMetrics = useCallback(
    (el: HTMLTextAreaElement) => {
      if (gutterRef.current) {
        gutterRef.current.scrollTop = el.scrollTop;
      }
      syncGutterWindow(el.scrollTop, lines);
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const ratio = maxScroll > 40 ? Math.max(0, Math.min(1, el.scrollTop / maxScroll)) : 0;
      if (progressFillRef.current) {
        progressFillRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }
      if (progressTrackRef.current) {
        progressTrackRef.current.dataset.active = maxScroll > 40 && ratio > 0.004 ? 'true' : 'false';
      }
    },
    [lines, syncGutterWindow],
  );

  const loadFile = useCallback(
    async (forceReset = false) => {
      const seq = ++readSeqRef.current;
      if (forceReset) userEditedRef.current = false;
      const prefilled =
        !forceReset && !isImage ? consumeInspectorPrefill(target.assetRoot, target.initialFile) : null;
      if (prefilled !== null) {
        setDoc({
          path: target.initialFile,
          content: prefilled,
          bytes: prefilled.length,
          binary: false,
        });
        setDraft(prefilled);
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError('');
      try {
        const res = await api.call<LoadedFile>('assets.file', {
          id: target.assetRoot,
          operation: isImage ? 'image' : 'read',
          path: target.initialFile,
        });
        if (seq !== readSeqRef.current) return;
        const loaded: LoadedFile = {
          path: target.initialFile,
          content: typeof res?.content === 'string' ? res.content : '',
          hash: res?.hash,
          bytes: typeof res?.bytes === 'number' ? res.bytes : 0,
          binary: Boolean(res?.binary),
          mimeType: res?.mimeType,
          data: res?.data,
        };
        setDoc(loaded);
        if (forceReset || !userEditedRef.current) {
          setDraft(loaded.content ?? '');
          if (progressFillRef.current) progressFillRef.current.style.transform = 'scaleX(0)';
          if (progressTrackRef.current) progressTrackRef.current.dataset.active = 'false';
        }
      } catch (cause) {
        if (seq === readSeqRef.current && prefilled === null) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        if (seq === readSeqRef.current) setLoading(false);
      }
    },
    [isImage, target.assetRoot, target.initialFile],
  );

  useEffect(() => {
    userEditedRef.current = false;
    void loadFile(false);
    return () => {
      readSeqRef.current += 1;
    };
  }, [loadFile]);

  const saveFile = useCallback(
    async (opts?: { notifyIfClean?: boolean }): Promise<boolean> => {
      if (pendingSaveRef.current) return pendingSaveRef.current;
      if (readOnly || !doc || doc.binary || doc.data) return true;
      if (draft === (doc.content ?? '')) {
        if (opts?.notifyIfClean) {
          emitAmbientFeedback({
            icon: 'check',
            tone: 'success',
            label: uiText('All changes saved'),
            detail: target.title,
          });
        }
        return true;
      }
      const snapshot = doc;
      const nextContent = draft;
      setSaving(true);
      setError('');
      const work = (async () => {
        try {
          const writeRes = await api.call<{ hash?: string }>('assets.file', {
            id: target.assetRoot,
            operation: 'write',
            path: snapshot.path,
            content: nextContent,
            ...(snapshot.hash ? { hash: snapshot.hash } : {}),
          });
          const optimisticDoc: LoadedFile = {
            ...snapshot,
            content: nextContent,
            bytes: nextContent.length,
            hash: typeof writeRes?.hash === 'string' ? writeRes.hash : undefined,
          };
          setDoc(optimisticDoc);
          emitAmbientFeedback({
            icon: 'check',
            tone: 'success',
            label: uiText('File saved'),
            detail: target.title,
          });
          onSaved?.();
          if (!optimisticDoc.hash) {
            const seqAtSave = readSeqRef.current;
            void api
              .call<LoadedFile>('assets.file', {
                id: target.assetRoot,
                operation: 'read',
                path: snapshot.path,
              })
              .then((fresh) => {
                if (seqAtSave !== readSeqRef.current || !fresh?.hash) return;
                setDoc((cur) => (cur && cur.content === nextContent ? { ...cur, hash: fresh.hash, bytes: fresh.bytes ?? cur.bytes } : cur));
              })
              .catch(() => {});
          }
          return true;
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause));
          return false;
        } finally {
          setSaving(false);
        }
      })();
      pendingSaveRef.current = work;
      try {
        return await work;
      } finally {
        if (pendingSaveRef.current === work) pendingSaveRef.current = null;
      }
    },
    [doc, draft, onSaved, readOnly, target.assetRoot, target.title],
  );

  const latestSaveRef = useRef(saveFile);
  latestSaveRef.current = saveFile;
  const latestDirtyRef = useRef(dirty);
  latestDirtyRef.current = dirty;

  useEffect(() => onPluginFlush(() => latestSaveRef.current().then(() => {})), []);
  useEffect(
    () => () => {
      if (latestDirtyRef.current) void latestSaveRef.current().catch(() => {});
    },
    [],
  );

  const handleBack = useCallback(async () => {
    if (dirty) {
      const ok = await saveFile();
      if (!ok) return;
    }
    onBack();
  }, [dirty, onBack, saveFile]);

  const handleBackRef = useRef(handleBack);
  handleBackRef.current = handleBack;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(shellRef.current) || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void latestSaveRef.current({ notifyIfClean: true });
        return;
      }
      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        const topDialog = activeDialog();
        if (
          topDialog &&
          !topDialog.classList.contains('view-preferences-panel') &&
          (!shellRef.current || !topDialog.contains(shellRef.current))
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        void handleBackRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const handleSelectParentTrail = useCallback(
    async (trailIndex: number) => {
      if (dirty) {
        const ok = await saveFile();
        if (!ok) return;
      }
      if (!parentTrail || trailIndex >= parentTrail.length - 1 || !onSelectParentTrail) {
        onBack();
        return;
      }
      onSelectParentTrail(trailIndex);
    },
    [dirty, onBack, onSelectParentTrail, parentTrail, saveFile],
  );

  useEffect(() => {
    if (!registerBackHandler) return;
    registerBackHandler(() => {
      void handleBack();
    });
    return () => {
      registerBackHandler(null);
    };
  }, [handleBack, registerBackHandler]);

  const extBadge = fileExtensionBadge(target.initialFileName || target.title);
  const canEditText = Boolean(doc && !doc.binary && !doc.data);
  const showReveal = !target.remote && api.mode !== 'web';
  const parentFolderLabel =
    parentTrail && parentTrail.length > 0
      ? parentTrail[parentTrail.length - 1]?.label || target.folderName || ''
      : target.folderName || '';

  return (
    <div ref={shellRef} className="library-inspect-shell">
      <header className="library-shelf-topbar library-inspect-topbar">
        <div className="library-topbar-group">
          {onToggleSidebar && (
            <button
              type="button"
              className={`library-icon-btn${sidebarCollapsed ? ' is-sidebar-expand' : ''}`}
              data-library-sidebar-toggle="true"
              aria-expanded={!sidebarCollapsed}
              aria-pressed={!sidebarCollapsed}
              title={
                sidebarCollapsed
                  ? lt('Expand sidebar ⌘\\', '展开侧边栏 ⌘\\')
                  : lt('Collapse sidebar ⌘\\', '收起侧边栏 ⌘\\')
              }
              aria-label={
                sidebarCollapsed
                  ? lt('Expand sidebar', '展开侧边栏')
                  : lt('Collapse sidebar', '收起侧边栏')
              }
              onClick={onToggleSidebar}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            </button>
          )}
          <button
            type="button"
            className="library-topbar-action"
            data-inspector-back-parent="true"
            title={
              parentFolderLabel
                ? lt(`Back to ${parentFolderLabel}`, `返回上一级 · ${parentFolderLabel}`)
                : lt('Back to Folder', '返回目录')
            }
            onClick={() => void handleBack()}
          >
            <Icon name="arrow-left" />
            <span>{lt('Back to Folder', '返回目录')}</span>
          </button>
        </div>

        <nav className="library-breadcrumbs library-inspect-breadcrumbs" aria-label={lt('Folder path', '目录路径')}>
          {parentTrail && parentTrail.length > 0 ? (
            parentTrail.map((crumb, idx) => {
              const isRootWithChildren = crumb.id === 'root' && parentTrail.length > 1;
              const isParent = idx === parentTrail.length - 1;
              return (
                <span
                  key={`${crumb.id}-${idx}`}
                  className={`library-inspect-crumb-item${isRootWithChildren ? ' is-root' : ''}${isParent ? ' is-parent' : ' is-ancestor'}`}
                >
                  <button
                    type="button"
                    className="library-crumb"
                    data-inspector-crumb-index={idx}
                    title={crumb.label}
                    onClick={() => void handleSelectParentTrail(idx)}
                  >
                    {crumb.label}
                  </button>
                  <span className="library-crumb-sep" aria-hidden="true">/</span>
                </span>
              );
            })
          ) : (
            target.folderName && (
              <span style={{ display: 'inline-flex', alignItems: 'center', minWidth: 0 }}>
                <button
                  type="button"
                  className="library-crumb"
                  title={target.folderName}
                  onClick={() => void handleBack()}
                >
                  {target.folderName}
                </button>
                <span className="library-crumb-sep" aria-hidden="true">/</span>
              </span>
            )
          )}
          <span className="library-crumb is-current" title={target.initialFile}>
            {target.title}
          </span>
          <span className="library-inspect-ext-pill" aria-hidden="true">
            {extBadge}
          </span>
        </nav>

        <div className="library-inspect-status-cluster">
          {canEditText && (
            <>
              <small className="file-save-state">
                {readOnly
                  ? uiText('Read only')
                  : saving
                    ? uiText('Saving…')
                    : dirty
                      ? uiText('Unsaved changes')
                      : uiText('All changes saved')}
              </small>
              <span className="library-inspect-stats" aria-label={lt('Document statistics', '文档统计')}>
                <span>{lt(`${stats.lines.toLocaleString()}L`, `${stats.lines.toLocaleString()} 行`)}</span>
                <i aria-hidden="true">·</i>
                <span>{lt(`${stats.words.toLocaleString()}w`, `${stats.words.toLocaleString()} 词`)}</span>
                <i className="is-chars-sep" aria-hidden="true">·</i>
                <span className="is-chars-stat">
                  {lt(`${stats.chars.toLocaleString()}c`, `${stats.chars.toLocaleString()} 字`)}
                </span>
              </span>
            </>
          )}
        </div>

        <div className="library-topbar-actions">
          {canEditText && (
            <>
              {isMarkdown && (
                <button
                  type="button"
                  className={`library-topbar-action${markdownMode === 'preview' ? ' is-primary' : ''}`}
                  data-inspector-md-toggle="true"
                  aria-pressed={markdownMode === 'preview'}
                  title={
                    markdownMode === 'preview'
                      ? lt('Switch to Markdown source', '切换为 Markdown 源码')
                      : lt('Switch to rendered preview', '切换为渲染预览')
                  }
                  onClick={() => setMarkdownMode((cur) => (cur === 'preview' ? 'source' : 'preview'))}
                >
                  {markdownMode === 'preview' ? <Code2 size={13} /> : <Eye size={13} />}
                  <span>
                    {markdownMode === 'preview'
                      ? lt('Source', '源码')
                      : lt('Preview', '预览')}
                  </span>
                </button>
              )}
              {(!isMarkdown || markdownMode === 'source') && (
                <button
                  type="button"
                  className={`library-topbar-action${softWrap ? ' is-primary' : ''}`}
                  aria-pressed={softWrap}
                  title={lt('Toggle soft word wrap', '切换自动换行')}
                  onClick={() => setSoftWrap((cur) => !cur)}
                >
                  <WrapText size={13} />
                  <span>{lt('Wrap', '换行')}</span>
                </button>
              )}
              <button
                type="button"
                className="library-topbar-action"
                disabled={loading || saving}
                aria-label={uiText('Reload file')}
                title={uiText('Discard unsaved changes and reload the file')}
                onClick={() => void loadFile(true)}
              >
                <RotateCcw size={13} />
                <span>{uiText('Reload file')}</span>
              </button>
              {!readOnly && (
                <button
                  type="button"
                  className={`library-topbar-action library-inspect-save-btn${dirty ? ' is-primary' : ''}`}
                  disabled={!dirty || saving || loading}
                  aria-label={saving ? uiText('Saving…') : uiText('Save file')}
                  onClick={() => void saveFile()}
                >
                  <Save size={13} />
                  <span>{saving ? uiText('Saving…') : uiText('Save file')}</span>
                  <kbd className="studio-save-kbd" aria-hidden="true">
                    {isMacPlatform ? '⌘S' : 'Ctrl+S'}
                  </kbd>
                </button>
              )}
            </>
          )}
          {showReveal ? (
            <button
              type="button"
              className="library-topbar-action"
              title={lt('Reveal', '定位文件')}
              aria-label={lt('Reveal', '定位文件')}
              onClick={() =>
                void revealFile({
                  asset: target.assetRoot,
                  path: target.initialFile,
                })
              }
            >
              <Icon name="folder-opened" />
              <span>{lt('Reveal', '定位文件')}</span>
            </button>
          ) : (
            <button
              type="button"
              className="library-topbar-action"
              title={lt('Download', '下载')}
              aria-label={lt('Download', '下载')}
              onClick={() =>
                void downloadFile({
                  asset: target.assetRoot,
                  path: target.initialFile,
                })
              }
            >
              <Icon name="cloud-download" />
              <span>{lt('Download', '下载')}</span>
            </button>
          )}
        </div>

        <div
          ref={progressTrackRef}
          className="reading-progress-track library-studio-reading-progress"
          data-active="false"
          aria-hidden="true"
        >
          <span ref={progressFillRef} className="reading-progress-fill" />
        </div>
      </header>

      <div className="library-inspect-workspace">
        <div className="file-workspace">
          {/* Hidden compatibility markers preserved for layout contract checks */}
          <div className="file-toolbar" aria-hidden="true" />
          {error && (
            <div className="workspace-error" role="alert">
              {error}
            </div>
          )}
          <div className="file-split">
            <div className="file-list" aria-hidden="true" />
            <div className="file-main-column">
              <div className="file-preview library-inspect-preview">
                {loading && !doc ? (
                  <div className="library-inspect-shimmer" role="status" aria-label={lt('Loading file…', '正在加载文件…')}>
                    {[52, 84, 68, 91, 44, 78, 63, 88, 56, 72].map((w, idx) => (
                      <div key={idx} className="quicklook-shimmer-row">
                        <span className="quicklook-shimmer-gutter" />
                        <span className="quicklook-shimmer-bar" style={{ width: `${w}%` }} />
                      </div>
                    ))}
                  </div>
                ) : doc?.mimeType && doc?.data ? (
                  <div className="library-inspect-image-wrap">
                    <div className="library-inspect-image-toolbar">
                      <span className="library-inspect-image-meta">
                        {imageDimensions
                          ? `${imageDimensions.width} × ${imageDimensions.height} px · ${formatBytes(doc.bytes)}`
                          : formatBytes(doc.bytes)}
                      </span>
                      <div className="library-inspect-image-controls">
                        <button
                          type="button"
                          className="library-topbar-action"
                          aria-label={lt('Zoom out', '缩小')}
                          onClick={() => setImageZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))}
                        >
                          <ZoomOut size={13} />
                        </button>
                        <button
                          type="button"
                          className="library-topbar-action"
                          title={lt('Reset zoom', '重置缩放')}
                          onClick={() => setImageZoom(1)}
                        >
                          <span>{`${Math.round(imageZoom * 100)}%`}</span>
                        </button>
                        <button
                          type="button"
                          className="library-topbar-action"
                          aria-label={lt('Zoom in', '放大')}
                          onClick={() => setImageZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))}
                        >
                          <ZoomIn size={13} />
                        </button>
                        <button
                          type="button"
                          className="library-topbar-action"
                          title={lt('Download', '下载')}
                          aria-label={lt('Download', '下载')}
                          onClick={() =>
                            void downloadFile({
                              asset: target.assetRoot,
                              path: target.initialFile,
                            })
                          }
                        >
                          <Icon name="cloud-download" />
                          <span>{lt('Download', '下载')}</span>
                        </button>
                      </div>
                    </div>
                    <div className="library-inspect-image-stage">
                      <img
                        className="file-preview-image"
                        alt={target.initialFile}
                        src={`data:${doc.mimeType};base64,${doc.data}`}
                        style={imageZoom !== 1 ? { transform: `scale(${imageZoom})`, transformOrigin: 'center center' } : undefined}
                        onLoad={(e) => {
                          const img = e.currentTarget;
                          if (img.naturalWidth && img.naturalHeight) {
                            setImageDimensions({ width: img.naturalWidth, height: img.naturalHeight });
                          }
                        }}
                      />
                    </div>
                  </div>
                ) : doc?.binary ? (
                  <div className="file-empty library-empty-state">
                    <span className="library-empty-icon" aria-hidden="true">
                      <Icon name="file-binary" />
                    </span>
                    <strong>{target.title}</strong>
                    <span>
                      {uiText('Text preview is not available for this file.')} · {formatBytes(doc.bytes)}
                    </span>
                  </div>
                ) : isMarkdown && markdownMode === 'preview' ? (
                  <article className="library-inspect-md-preview" data-inspector-md-preview="true">
                    {renderInspectorMarkdown(draft)}
                  </article>
                ) : (
                  <div className={`library-code-editor-surface${softWrap ? ' is-wrapped' : ''}`}>
                    <div
                      ref={gutterRef}
                      className="library-code-gutter"
                      aria-hidden="true"
                      style={{ width: gutterWidth }}
                      hidden={softWrap}
                    >
                      <div
                        className="library-code-gutter-track"
                        style={{ height: lines * LINE_HEIGHT_PX, position: 'relative' }}
                      >
                        <pre
                          className="library-code-gutter-pre"
                          style={{
                            margin: 0,
                            transform: `translate3d(0, ${visibleStart * LINE_HEIGHT_PX}px, 0)`,
                            font: 'inherit',
                            lineHeight: `${LINE_HEIGHT_PX}px`,
                          }}
                        >
                          {gutterText}
                        </pre>
                      </div>
                    </div>
                    <textarea
                      ref={textareaRef}
                      className={`library-code-textarea${softWrap ? ' is-wrapped' : ''}`}
                      disabled={loading || saving}
                      readOnly={readOnly}
                      aria-label={uiText('File content')}
                      spellCheck={false}
                      value={draft}
                      onChange={(e) => {
                        userEditedRef.current = true;
                        setDraft(e.target.value);
                      }}
                      onScroll={(e) => updateScrollMetrics(e.currentTarget)}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                          e.preventDefault();
                          e.stopPropagation();
                          void saveFile({ notifyIfClean: true });
                          return;
                        }
                        if (
                          e.key === 'Tab' &&
                          !readOnly &&
                          !e.shiftKey &&
                          !e.metaKey &&
                          !e.ctrlKey &&
                          !e.altKey
                        ) {
                          e.preventDefault();
                          const el = e.currentTarget;
                          const start = el.selectionStart ?? 0;
                          const end = el.selectionEnd ?? start;
                          const next = draft.slice(0, start) + '  ' + draft.slice(end);
                          userEditedRef.current = true;
                          setDraft(next);
                          window.requestAnimationFrame(() => {
                            if (textareaRef.current) {
                              textareaRef.current.selectionStart = start + 2;
                              textareaRef.current.selectionEnd = start + 2;
                            }
                          });
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
