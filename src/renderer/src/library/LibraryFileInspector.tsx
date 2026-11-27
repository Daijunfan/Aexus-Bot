import '../styles/library-modals.css';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Loader2, NotebookText, PanelLeftClose, PanelLeftOpen, RotateCcw, Save, Sparkles, WrapText } from 'lucide-react';
import type { Store } from '../../../shared/types';
import { api } from '../api';
import { emitAmbientFeedback } from '../chat/ambientFeedback';
import { pushEntityToMission } from '../chat/saveToMission';
import { Icon } from '../components/Icon';
import { downloadFile, revealFile } from '../file-actions';
import { translate as uiText } from '../i18n';
import { onPluginFlush } from '../plugins';
import {
  LibraryBotActivityDock,
  LibraryBotComposerPopover,
  type LibraryBotComposerRequest,
  useLibraryAgentTasks,
} from './LibraryBotBridge';
import { consumeInspectorPrefill } from './libraryCache';
import { formatBytes, lt, useI18n } from './libraryText';
import {
  isLibrarySurfaceActive,
  observeLibrarySurfaceDeactivation,
  sliceUtf16Safe,
} from './studyHelpers';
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

function InspectorBotComposerGuard({ onDeactivate }: { onDeactivate: () => void }) {
  useEffect(() => observeLibrarySurfaceDeactivation(() => null, onDeactivate), [onDeactivate]);
  return null;
}

const IMAGE_FILE_RE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
const WORD_RE = /[\u4e00-\u9fff\u3400-\u4dbf]|[A-Za-z0-9_'-]+/g;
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
  active = true,
  sidebarCollapsed = false,
  onToggleSidebar,
  parentTrail,
  onSelectParentTrail,
  registerBackHandler,
  onBack,
  onSaved,
  employees = [],
  onOpenBotChat,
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
  employees?: Store['sessions'];
  onOpenBotChat?: (target: { employeeId?: string; chatId?: string }) => void;
}) {
  useI18n();
  const [composerRequest, setComposerRequest] = useState<LibraryBotComposerRequest | null>(null);
  const botBridge = useLibraryAgentTasks({ active });
  useEffect(() => {
    if (!active) setComposerRequest(null);
  }, [active]);
  const [doc, setDoc] = useState<LoadedFile | null>(null);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pushingMission, setPushingMission] = useState(false);
  const [pushedMission, setPushedMission] = useState(false);
  const pushedMissionTimerRef = useRef<number | null>(null);
  const [error, setError] = useState('');
  const [softWrap, setSoftWrap] = useState(false);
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(textareaRef.current) || event.defaultPrevented || event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void latestSaveRef.current({ notifyIfClean: true });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleBack = useCallback(async () => {
    if (dirty) {
      const ok = await saveFile();
      if (!ok) return;
    }
    onBack();
  }, [dirty, onBack, saveFile]);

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
  const fileName = target.initialFileName || target.title;
  const canEditText = Boolean(doc && !doc.binary && !doc.data);
  const showReveal = !target.remote && api.mode !== 'web';

  useEffect(() => {
    setPushedMission(false);
    if (pushedMissionTimerRef.current !== null) {
      window.clearTimeout(pushedMissionTimerRef.current);
      pushedMissionTimerRef.current = null;
    }
  }, [target.initialFile]);

  useEffect(
    () => () => {
      if (pushedMissionTimerRef.current !== null) {
        window.clearTimeout(pushedMissionTimerRef.current);
        pushedMissionTimerRef.current = null;
      }
    },
    [],
  );

  const handlePushFileToMission = useCallback(async () => {
    if (pushingMission) return;
    setPushingMission(true);
    try {
      const rawContent = (draft || doc?.content || '').trim();
      const excerpt = rawContent ? sliceUtf16Safe(rawContent, 1200) : fileName;
      await pushEntityToMission({
        title: fileName,
        snippet: excerpt,
        sourceRef: {
          kind: 'reader',
          assetPath: target.initialFile,
          title: fileName,
        },
      });
      setPushedMission(true);
      if (pushedMissionTimerRef.current !== null) {
        window.clearTimeout(pushedMissionTimerRef.current);
      }
      pushedMissionTimerRef.current = window.setTimeout(() => {
        pushedMissionTimerRef.current = null;
        setPushedMission(false);
      }, 2400);
    } catch {
      /* pushEntityToMission emits ambient error toast */
    } finally {
      setPushingMission(false);
    }
  }, [doc?.content, draft, fileName, pushingMission, target.initialFile]);
  const parentFolderLabel =
    parentTrail && parentTrail.length > 0
      ? parentTrail[parentTrail.length - 1]?.label || target.folderName || ''
      : target.folderName || '';

  return (
    <div className="library-inspect-shell">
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
              <span
                className="library-studio-editor-dot"
                data-state={saving ? 'saving' : dirty ? 'dirty' : 'saved'}
                aria-hidden="true"
              />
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
          <button
            type="button"
            className="library-topbar-action is-primary"
            data-inspector-ask-bot="true"
            title={lt('Ask an AI Bot to summarize, review, or answer questions about this file', '派 AI 员工摘要、代码审查或回答关于此文件的问题')}
            onClick={(e) => {
              const el = textareaRef.current;
              const selectedText =
                el && el.selectionEnd > el.selectionStart
                  ? draft.slice(el.selectionStart, el.selectionEnd).trim()
                  : '';
              setComposerRequest({
                title: target.title,
                subtitle: selectedText
                  ? lt('Selected text excerpt', '已选文本片段')
                  : target.initialFile,
                source: {
                  kind: 'library-file',
                  assetRoot: target.assetRoot,
                  assetPath: target.initialFile,
                  fileName: target.initialFileName || target.title,
                  ...(selectedText ? { excerpt: sliceUtf16Safe(selectedText, 8000) } : {}),
                },
                defaultAction: /\.(ts|tsx|js|jsx|py|rs|go|java|c|cpp|h|sh|css|sql)$/i.test(
                  target.initialFileName || target.title,
                )
                  ? 'file.review'
                  : 'file.summarize',
                defaultTarget: 'chat-only',
                anchorRect: e.currentTarget.getBoundingClientRect(),
              });
            }}
          >
            <Sparkles size={13} />
            <span>{lt('Ask Bot', '派给 Bot')}</span>
          </button>
          <button
            type="button"
            className={`library-topbar-action coread-mission-btn${pushedMission ? ' is-pushed' : ''}`}
            data-file-inspector-push-mission="true"
            disabled={loading || pushingMission}
            title={lt('Push file excerpt to Records Today', '将当前文件摘录一键推入 Records 今日情报手记')}
            onClick={() => void handlePushFileToMission()}
          >
            {pushingMission ? (
              <Loader2 size={13} className="lbb-spin" />
            ) : pushedMission ? (
              <Check size={13} />
            ) : (
              <NotebookText size={13} />
            )}
            <span>
              {pushingMission
                ? lt('Pushing…', '推入中…')
                : pushedMission
                  ? lt('Pushed', '已推入')
                  : lt('Push to Records', '推入 Records')}
            </span>
          </button>
          <LibraryBotActivityDock
            tasks={botBridge.tasks}
            employees={employees}
            activeCount={botBridge.activeCount}
            awaitingCount={botBridge.awaitingCount}
            compact
            onApplyTask={botBridge.applyTask}
            onCancelTask={botBridge.cancelTask}
            onDismissTask={botBridge.dismissTask}
            onOpenBotChat={onOpenBotChat}
          />
          {canEditText && (
            <>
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
                  <div className="library-inspect-image-stage">
                    <img
                      className="file-preview-image"
                      alt={target.initialFile}
                      src={`data:${doc.mimeType};base64,${doc.data}`}
                    />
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
      {composerRequest && (
        <InspectorBotComposerGuard onDeactivate={() => setComposerRequest(null)} />
      )}
      {composerRequest && (
        <LibraryBotComposerPopover
          request={composerRequest}
          employees={employees}
          groups={botBridge.groups}
          busyEmployeeIds={botBridge.busyEmployeeIds}
          onDispatch={botBridge.dispatchTask}
          onOpenBotChat={onOpenBotChat}
          onClose={() => setComposerRequest(null)}
        />
      )}
    </div>
  );
}
