import {AppSelect} from './AppSelect';
import { useEffect, useRef, useState } from 'react';
import { Check, MessageSquare, Pencil, RotateCcw, Send, Smile, Trash2, X } from 'lucide-react';
import { useWorkspace } from '../store';
import { flattenBlocks } from '../../../../shared/mission-notebook/core/blocks';
import { IconButton, PageIcon, relativeDate } from '../ui';
import { hasVisibleOverlay, isMissionSurfaceActive } from '../presentation';
import { EmojiPicker } from './LazyPickers';
import type { CommentMessage, CommentThread } from '../../../../shared/mission-notebook/types';
import { interfaceLanguage, useI18n } from '../../i18n';
import { missionLocale } from '../i18nCatalog';
import { useSurfaceMotion } from '../../chat/surfaceMotion';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);
const growTextarea = (element: HTMLTextAreaElement) => {
  element.style.height = 'auto';
  element.style.height = `${Math.min(180, element.scrollHeight)}px`;
};

export function Comments() {
  useI18n();
  const panelRef = useSurfaceMotion<HTMLElement>('panel');
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const { workspace, commentPanel: panel, setCommentPanel, runCommand, notify } = useWorkspace();
  const page = workspace!.pages.find((page) => page.id === panel?.pageId);
  const [status, setStatus] = useState('open');
  const [draft, setDraft] = useState('');
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ thread: string; id: string; text: string } | null>(null);
  const [reaction, setReaction] = useState<{ id: string; x: number; y: number; full?: boolean } | null>(null);
  useEffect(() => {
    setDraft('');
    setStatus('open');
    if (panel?.blockId || panel?.quote) {
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    }
    if (panel?.threadId) {
      requestAnimationFrame(() => {
        panelRef.current
          ?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(panel.threadId!)}"]`)
          ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    }
  }, [panel?.pageId, panel?.blockId, panel?.quote, panel?.threadId]);
  useEffect(() => {
    if (!panel) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isMissionSurfaceActive(panelRef.current)) return;
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      if (hasVisibleOverlay('.popover-layer:not([data-message-exit]), .app-select-menu:not([data-message-exit]), .modal-overlay:not([data-message-exit])')) return;
      if (reaction) {
        event.stopPropagation();
        setReaction(null);
        return;
      }
      if (editing) {
        event.stopPropagation();
        setEditing(null);
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      if (active && panelRef.current?.contains(active) && active.matches('textarea, input')) {
        active.blur();
        return;
      }
      setCommentPanel(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [panel, reaction, editing, setCommentPanel]);
  if (!page || !panel) return null;
  const execute = async (method: string, params: Record<string, any>) => {
    try {
      return await runCommand(method, { pageId: page.id, ...params });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
      return null;
    }
  };
  const threads = (page.comments || []).filter((thread) =>
    status === 'deleted'
      ? thread.deletedAt || thread.messages.some((message) => message.deletedAt)
      : !thread.deletedAt &&
        (status === 'all' || (status === 'resolved' ? !!thread.resolvedAt : !thread.resolvedAt)),
  );
  const jump = (thread: CommentThread) => {
    const editor = document.querySelector(`[data-editor-page="${CSS.escape(page.id)}"]`);
    const block = editor?.querySelector<HTMLElement>(`[data-id="${CSS.escape(thread.blockId || '')}"]`);
    if (!block) {
      notify(mt('The original content is not shown right now; the excerpt in this discussion is kept.', '原内容目前未显示，讨论中的摘录仍然保留'));
      return;
    }
    block.scrollIntoView({ block: 'center', behavior: 'smooth' });
    block.classList.add('comment-highlight');
    setTimeout(() => block.classList.remove('comment-highlight'), 2200);
  };
  const remove = async (thread: CommentThread, message?: CommentMessage) => {
    if (await execute('comment.delete', { threadId: thread.id, commentId: message?.id }))
      notify(mt('Comment deleted', '评论已删除'), () => {
        void execute('comment.restore', { threadId: thread.id, commentId: message?.id });
      });
  };
  const content = (text: string) =>
    text.split(/(https?:\/\/[^\s]+)/g).map((part, index) =>
      /^https?:\/\//.test(part) ? (
        <a
          key={index}
          href={part}
          onClick={(event) => {
            if (window.native) {
              event.preventDefault();
              void window.native.openExternal(part);
            }
          }}
        >
          {part}
        </a>
      ) : (
        part
      ),
    );
  const displayAuthor = (author?: string) => (!author || author === '我' || author === 'Me' ? mt('Me', '我') : author);
  return (
    <aside ref={panelRef} className="comments-panel" aria-label={mt('Page comments', '页面评论')}>
      <header>
        <MessageSquare size={17} />
        <strong>{mt('Comments', '评论')}</strong>
        <IconButton label={mt('Close comments', '关闭评论')} onClick={() => setCommentPanel(null)}>
          <X size={17} />
        </IconButton>
      </header>
      <div className="comments-scope">
        <span>{page.title || mt('Untitled', '无标题')}</span>
        <AppSelect aria-label={mt('Comment status', '评论状态')} value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="open">{mt('Open', '待处理')}</option>
          <option value="resolved">{mt('Resolved', '已解决')}</option>
          <option value="all">{mt('All', '全部')}</option>
          <option value="deleted">{mt('Deleted', '已删除')}</option>
        </AppSelect>
      </div>
      <div className="comment-thread-list">
        {!threads.length && (
          <div className="comments-empty">
            <MessageSquare size={27} />
            <p>{status === 'open' ? mt('Capture questions, ideas and feedback here', '在这里记录问题、想法与反馈') : mt('No comments of this kind', '没有此类评论')}</p>
          </div>
        )}
        {threads.map((thread) => (
          <article
            className={`comment-thread ${thread.resolvedAt ? 'resolved' : ''} ${thread.id === panel.threadId ? 'selected' : ''}`}
            key={thread.id}
            data-thread-id={thread.id}
          >
            {thread.quote && (
              <button className="comment-quote" onClick={() => jump(thread)}>
                {thread.quote}
                {thread.blockId &&
                  !flattenBlocks(page.blocks).some((item) => item.block.id === thread.blockId) && (
                    <small>{mt('Original content removed', '原内容已移除')}</small>
                  )}
              </button>
            )}
            <div className="thread-actions">
              <small>
                {thread.blockId ? mt('Content comment', '内容评论') : mt('Page discussion', '页面讨论')}
                {thread.resolvedAt ? mt(' · Resolved', ' · 已解决') : ''}
              </small>
              {thread.deletedAt ? (
                <IconButton
                  label={mt('Restore discussion', '恢复讨论')}
                  onClick={() => void execute('comment.restore', { threadId: thread.id })}
                >
                  <RotateCcw size={14} />
                </IconButton>
              ) : (
                <>
                  <IconButton
                    label={thread.resolvedAt ? mt('Reopen discussion', '重新打开讨论') : mt('Resolve discussion', '解决讨论')}
                    onClick={() =>
                      void execute(thread.resolvedAt ? 'comment.reopen' : 'comment.resolve', {
                        threadId: thread.id,
                      })
                    }
                  >
                    {thread.resolvedAt ? <RotateCcw size={14} /> : <Check size={14} />}
                  </IconButton>
                  <IconButton label={mt('Delete discussion', '删除讨论')} onClick={() => void remove(thread)}>
                    <Trash2 size={13} />
                  </IconButton>
                </>
              )}
            </div>
            {thread.messages
              .filter((message) => status === 'deleted' || !message.deletedAt)
              .map((message) => (
                <div
                  className={`comment-message ${message.deletedAt ? 'deleted' : ''}`}
                  key={message.id}
                  data-comment-id={message.id}
                >
                  <div className="comment-author">
                    <span>{Array.from(displayAuthor(message.author))[0] || mt('M', '我')}</span>
                    <strong>{displayAuthor(message.author)}</strong>
                    <time title={new Date(message.createdAt).toLocaleString(missionLocale())}>
                      {relativeDate(message.createdAt)}
                    </time>
                    {message.updatedAt > message.createdAt && <small>{mt('Edited', '已编辑')}</small>}
                  </div>
                  {editing?.id === message.id ? (
                    <form
                      onSubmit={async (event) => {
                        event.preventDefault();
                        if (
                          await execute('comment.update', {
                            threadId: thread.id,
                            commentId: message.id,
                            text: editing.text,
                          })
                        )
                          setEditing(null);
                      }}
                    >
                      <textarea
                        autoFocus
                        aria-label={mt('Edit comment text', '编辑评论内容')}
                        value={editing.text}
                        onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                      />
                      <div className="comment-compose-actions">
                        <button type="button" className="text-button" onClick={() => setEditing(null)}>
                          {mt('Cancel', '取消')}
                        </button>
                        <button className="primary-button" disabled={!editing.text.trim()}>
                          {mt('Save', '保存')}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="comment-text">{content(message.text)}</p>
                  )}
                  <div className="comment-message-actions" hidden={!!thread.deletedAt}>
                    {message.deletedAt ? (
                      <button
                        className="text-button"
                        onClick={() =>
                          void execute('comment.restore', { threadId: thread.id, commentId: message.id })
                        }
                      >
                        {mt('Restore comment', '恢复评论')}
                      </button>
                    ) : (
                      <>
                        <IconButton
                          label={mt('Add an emoji reaction', '添加表情反馈')}
                          onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect();
                            setReaction(reaction?.id === message.id ? null : { id: message.id, x: rect.left, y: rect.bottom }); }}
                        >
                          <Smile size={13} />
                        </IconButton>
                        <IconButton
                          label={mt('Edit comment', '编辑评论')}
                          onClick={() =>
                            setEditing({ thread: thread.id, id: message.id, text: message.text })
                          }
                        >
                          <Pencil size={13} />
                        </IconButton>
                        <IconButton label={mt('Delete this comment', '删除这条评论')} onClick={() => void remove(thread, message)}>
                          <Trash2 size={13} />
                        </IconButton>
                        {Object.entries(message.reactions || {})
                          .filter(([, active]) => active)
                          .map(([emoji]) => (
                            <button
                              className="comment-reaction"
                              key={emoji}
                              aria-label={`${workspace!.settings.customEmojis?.find((item) => item.url === emoji)?.name || emoji} 1`}
                              onClick={() =>
                                void execute('comment.react', {
                                  threadId: thread.id,
                                  commentId: message.id,
                                  emoji,
                                })
                              }
                            >
                              <PageIcon icon={emoji} size={16} /> 1
                            </button>
                          ))}
                      </>
                    )}
                  </div>
                  {!thread.deletedAt && reaction?.id === message.id && (
                    reaction.full ? <EmojiPicker {...reaction} emojiOnly value="" onClose={() => setReaction(null)}
                      onChange={(emoji) => void execute('comment.react', { threadId: thread.id, commentId: message.id, emoji })} /> :
                    <div className="comment-reactions">
                      {['👍', '❤️', '✅', '👀', '💡', '🎉'].map((emoji) => <button key={emoji} aria-label={emoji}
                        onClick={() => { void execute('comment.react', { threadId: thread.id, commentId: message.id, emoji }); setReaction(null); }}>
                        <PageIcon icon={emoji} size={18} />
                      </button>)}
                      <button aria-label={mt('More emoji', '更多表情')} title={mt('More emoji', '更多表情')} onClick={() => setReaction({ ...reaction, full: true })}><Smile size={18} /></button>
                    </div>
                  )}
                </div>
              ))}
            {!thread.deletedAt && (
              <form
                className="comment-reply"
                onSubmit={async (event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  if (await execute('comment.reply', { threadId: thread.id, text: replies[thread.id] })) {
                    setReplies((prev) => ({ ...prev, [thread.id]: '' }));
                    const textarea = form.querySelector('textarea');
                    if (textarea) textarea.style.height = '';
                  }
                }}
              >
                <textarea
                  aria-label={mt(`Reply to ${thread.messages[0]?.author || 'discussion'}`, `回复 ${thread.messages[0]?.author || '讨论'}`)}
                  placeholder={mt('Reply…', '回复…')}
                  rows={1}
                  value={replies[thread.id] || ''}
                  onChange={(event) => {
                    setReplies({ ...replies, [thread.id]: event.target.value });
                    growTextarea(event.currentTarget);
                  }}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                <button className="text-button" disabled={!replies[thread.id]?.trim()}>
                  {thread.resolvedAt ? mt('Reply and reopen', '回复并重新打开') : mt('Reply', '回复')}
                </button>
              </form>
            )}
          </article>
        ))}
      </div>
      <form
        className="new-comment"
        onSubmit={async (event) => {
          event.preventDefault();
          const thread = await execute('comment.add', { text: draft, blockId: panel.blockId, quote: panel.quote });
          if (thread) {
            setDraft('');
            setStatus('open');
            setCommentPanel({ pageId: page.id, threadId: thread.id });
          }
        }}
      >
        {panel.quote && (
          <div className="comment-new-quote">
            {panel.quote}
            <IconButton label={mt('Remove quote', '取消引用')} onClick={() => setCommentPanel({ pageId: page.id })}>
              <X size={12} />
            </IconButton>
          </div>
        )}
        <textarea
          ref={composerRef}
          aria-label={mt('New comment', '新评论')}
          placeholder={panel.blockId ? mt('Comment on the selected content…', '评论选中的内容…') : mt('Add a page comment…', '添加页面评论…')}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="comment-compose-actions">
          <span>{workspace!.settings.authorName || mt('Me', '我')} · {mt('Local only', '仅本机')}</span>
          <button className="primary-button" disabled={!draft.trim()}>
            <Send size={13} />
            {mt('Comment', '评论')}
          </button>
        </div>
      </form>
    </aside>
  );
}
