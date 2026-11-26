import { useEffect, useRef, useState, forwardRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { isMissionSurfaceActive } from '../presentation';
import { missionPortalRoot } from '../ui';
import { Bot, LoaderCircle, Settings2, X, Send } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useWorkspace } from '../store';
import { AppSelect } from '../components/AppSelect';
import { openMissionBotComposer } from '../components/MissionBotBridge';
import { useSurfaceMotion } from '../../chat/surfaceMotion';
import type { AgentContext, SelectionAISettings } from '../../../../shared/mission-notebook/types';
import { ancestors } from '../../../../shared/mission-notebook/model';
import { mt, useI18n } from '../i18nCatalog';

const defaultSettings = (): SelectionAISettings => ({
  prompt: mt(
    'Explain and summarize the selected text below. Reply directly without modifying pages or files.',
    '请解释并总结下面的选中文字，直接回复，不修改页面或文件。',
  ),
  mode: 'send',
});
type Employee = { id: string; title: string; engine: string; cwd: string; ready: boolean; busy: boolean };
type Chat = { context: AgentContext; text: string; x: number; y: number; sent?: string; reply: string; error?: string; busy: boolean };

/** Mounted only while a chat is open so the shared surface motion can animate it in and out. */
const SelectionCard = forwardRef<HTMLDivElement, { className: string; style: CSSProperties; label: string; children: ReactNode }>(
  function SelectionCard({ className, style, label, children }, ref) {
    const surface = useSurfaceMotion<HTMLDivElement>('menu', ref as RefObject<HTMLDivElement | null>);
    return (
      <div ref={surface} role="dialog" aria-label={label} className={className} style={style}>
        {children}
      </div>
    );
  },
);

/** The Mission workspace can be hidden behind other app views; never leave this floating portal visible there. */
function useWorkspaceHidden(): boolean {
  const [hidden, setHidden] = useState(() => !isMissionSurfaceActive());
  useEffect(() => {
    const check = () => setHidden(!isMissionSurfaceActive());
    const onInactive = () => setHidden(true);
    check();
    const observer = new MutationObserver(check);
    if (document.documentElement) {
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-presentation'] });
    }
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden', 'inert', 'data-view-frozen'] });
    window.addEventListener('mini:surface-inactive', onInactive);
    return () => {
      observer.disconnect();
      window.removeEventListener('mini:surface-inactive', onInactive);
    };
  }, []);
  return hidden;
}

export type SelectionAIRequest = { context: AgentContext; x: number; y: number; id: number };
export function SelectionAssistant({ request, pageId }: { request: SelectionAIRequest | null; pageId: string }) {
  useI18n();
  const workspaceHidden = useWorkspaceHidden();
  const { workspace, api, setting, retrySave: flush } = useWorkspace();
  const options = workspace!.settings.selectionAI || defaultSettings();
  const hostAssistant = !!window.native?.hostAssistant;
  const standaloneFolder = !!window.native?.folderMode && !hostAssistant;
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeError, setEmployeeError] = useState('');
  const [chat, setChat] = useState<Chat | null>(null);
  const [configure, setConfigure] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const generation = useRef(0);
  const pending = useRef(false);
  const [employeeId, setEmployeeId] = useState(options.employeeId || '');
  useEffect(() => {
    if (!hostAssistant || (!request && !chat && !configure)) return;
    let active = true;
    void (async () => {
      try {
        await flush().catch(() => false);
        const [list, location] = await Promise.all([
          api('assistant.list'),
          api('fs.path', { pageId }).catch(() => null),
        ]);
        if (!active) return;
        setEmployeeError('');
        setEmployees(list);
        setEmployeeId((id) =>
          id
            ? list.some((e: Employee) => e.id === id && e.ready)
              ? id
              : ''
            : list.find(
                (e: Employee) =>
                  e.ready &&
                  location?.absoluteDirectory &&
                  (e.cwd === location.absoluteDirectory ||
                    location.absoluteDirectory.startsWith(e.cwd + '/')),
              )?.id || '',
        );
      } catch (error) {
        if (active) setEmployeeError(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => { active = false; };
  }, [hostAssistant, pageId, !!request, !!chat, configure]);
  const close = () => { generation.current++; pending.current = false; setChat(null); };
  useEffect(() => {
    if (workspaceHidden && chat) close();
  }, [workspaceHidden, !!chat]);
  useEffect(() => {
    if (!chat || workspaceHidden) return;
    const outside = (event: globalThis.PointerEvent) => { if (!isMissionSurfaceActive(panel.current)) return; if (!panel.current?.contains(event.target as Node) && !(event.target as Element)?.closest?.('[data-selection-ai]')) close(); };
    const escape = (event: KeyboardEvent) => { if (!isMissionSurfaceActive(panel.current)) return; if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); event.stopPropagation(); close(); } };
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); };
  }, [!!chat, workspaceHidden]);
  useEffect(() => () => { generation.current++; }, []);
  const send = async (draft: Chat) => {
    if (pending.current || !draft.text.trim()) return;
    const run = ++generation.current;
    pending.current = true;
    setChat({ ...draft, sent: draft.text, reply: '', error: undefined, busy: true });
    const update = (changes: Partial<Chat>) => { if (generation.current === run) setChat(old => old && ({ ...old, ...changes })); };
    try {
      // Use the same persistence barrier as the normal Agent composer.
      if (!await flush()) throw new Error(mt('Page changes are not saved yet. Try again.', '页面更改尚未保存，请重试'));
      if (hostAssistant) {
        const result = await api('assistant.send', { employeeId, text: draft.text, clientMessageId: crypto.randomUUID() });
        if (!result.messageId) throw new Error(mt('No message ID was returned. Check the employee session.', '发送未获得消息编号，请在员工会话中核对'));
        while (generation.current === run) {
          const response = await api('assistant.read', { employeeId, messageId: result.messageId });
          update({ reply: response.text, error: response.error || (response.done && !response.text ? mt('The turn ended without a text reply', '本轮已结束，未返回文字回复') : undefined), busy: !response.done });
          if (response.done) break;
          await new Promise(resolve => setTimeout(resolve, 650));
        }
      } else {
        const page = workspace!.pages.find(p => p.id === draft.context.pageId)!;
        const root = [page, ...ancestors(workspace!.pages, page.id)].find(p => p.space);
        const agent = root && workspace!.spaces?.[root.id]?.agent;
        if (!root || !agent) throw new Error(mt('This page has no space Agent', '当前页面没有空间 Agent'));
        const baseline = new Set(agent.messages.map(m => m.id));
        await api(agent.sessionId || agent.messages.length ? 'agent.send' : 'agent.start', {
          pageId: root.id, text: draft.text, prompt: draft.text, context: [draft.context], delivery: 'queue',
        });
        while (generation.current === run) {
          const status = await api('agent.status', { pageId: root.id });
          const messages = await api('agent.history', { pageId: root.id });
          update({ reply: messages.filter((m: any) => !baseline.has(m.id) && m.role === 'agent' && m.kind === 'text').map((m: any) => m.text).join('\n\n'), busy: status.status === 'running', error: status.error });
          if (status.status !== 'running') break;
          await new Promise(resolve => setTimeout(resolve, 650));
        }
      }
      update({ busy: false, text: '' });
    } catch (error) {
      update({ busy: false, error: error instanceof Error ? error.message : String(error) });
    } finally { if (generation.current === run) pending.current = false; }
  };
  useEffect(() => {
    if (!request || pending.current) return;
    if (hostAssistant) {
      void flush().catch(() => false);
      const page = workspace?.pages.find((p) => p.id === request.context.pageId);
      openMissionBotComposer({
        title: mt('Ask AI Bot About Selection', '选中内容 · 派给 AI 员工'),
        subtitle: page?.title || request.context.title || mt('Untitled', '无标题'),
        source: {
          kind: 'selection',
          pageId: request.context.pageId,
          pageTitle: page?.title || request.context.title,
          ...(request.context.blockId ? { blockId: request.context.blockId } : {}),
          ...(request.context.quote ? { selectedText: request.context.quote } : {}),
        },
        defaultAction: 'block.explain',
        defaultTarget: 'block-insert-after',
        anchorRect: {
          left: request.x,
          top: Math.max(8, request.y - 32),
          right: request.x + 120,
          bottom: request.y,
          width: 120,
          height: 32,
        },
      });
      return;
    }
    const draft: Chat = { context: request.context, text: `${options.prompt.trim()}\n\n${request.context.quote || ''}`.trim(), x: request.x, y: request.y, reply: '', busy: false };
    generation.current++; setChat(draft); setConfigure(hostAssistant && !employeeId);
    if (options.mode === 'send' && !standaloneFolder && (!hostAssistant || employeeId)) void send(draft);
    else if (options.mode === 'edit') requestAnimationFrame(() => composer.current?.focus());
  }, [request]);
  const panelTop = chat && `min(${chat.y}px, max(8px, calc(100vh - 420px)))`;
  return <>
    {chat && !workspaceHidden && createPortal(<SelectionCard ref={panel} label={mt('Selection AI chat', '选区 AI 聊天')} className="selection-ai-chat" style={{ left: `min(${chat.x}px, max(8px, calc(100vw - 388px)))`, top: panelTop!, maxHeight: `calc(100vh - ${panelTop} - 8px)` }}>
      <header><Bot size={17} /><strong>{mt('Selection AI', '选区 AI')}</strong><span>{employees.find(e => e.id === employeeId)?.title || (hostAssistant ? mt('Choose an employee', '选择员工') : standaloneFolder ? mt('Selection draft', '选区草稿') : mt('Space Agent', '空间 Agent'))}</span>
        <button aria-label={mt('AI prompt and sending settings', 'AI 提示词与发送设置')} onClick={() => setConfigure(!configure)}><Settings2 size={16} /></button>
        <button aria-label={mt('Close selection AI', '关闭选区 AI')} onClick={close}><X size={16} /></button></header>
      {configure && <div className="selection-ai-settings">
        {hostAssistant && <label>{mt('AI employee', 'AI 员工')}<AppSelect className="compact" aria-label={mt('AI employee', 'AI 员工')} disabled={chat.busy} value={employeeId} onChange={e => { setEmployeeId(e.target.value); setting({ selectionAI: { ...options, employeeId: e.target.value } }); }}>
          <option value="">{mt('Choose an employee', '选择员工')}</option>{employees.map(e => <option key={e.id} value={e.id} disabled={!e.ready}>{e.title} · {e.engine}{!e.ready ? mt(' (not ready)', '（未就绪）') : e.busy ? mt(' (busy)', '（忙碌）') : ''}</option>)}</AppSelect></label>}
        {hostAssistant && !employeeId && <p>{employeeError || mt('Choose a ready employee. If none exist, create one in Aexus Bot first.', '请选择已有的就绪员工；没有员工时，请先在 Aexus Bot 中创建。')}</p>}
        <label>{mt('Prefix prompt', '前置提示词')}<textarea aria-label={mt('Prefix prompt', '前置提示词')} rows={3} value={options.prompt} onChange={e => {
          const prompt = e.target.value; setting({ selectionAI: { ...options, prompt } });
          if (!chat.sent) setChat({ ...chat, text: `${prompt.trim()}\n\n${chat.context.quote || ''}`.trim() });
        }} /></label>
        <label>{mt('After clicking the bot', '点击机器人后')}<AppSelect className="compact" aria-label={mt('AI send mode', 'AI 发送方式')} value={options.mode} onChange={e => setting({ selectionAI: { ...options, mode: e.target.value as SelectionAISettings['mode'] } })}>
          <option value="send">{mt('Send immediately', '直接发送')}</option><option value="edit">{mt('Edit first, then send', '先编辑，再点击发送')}</option></AppSelect></label>
      </div>}
      <div className="selection-ai-messages" aria-live="polite">
        {chat.sent && <div className="selection-ai-user">{chat.sent}</div>}
        {chat.reply && <div className="selection-ai-reply"><Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <a href={href} onClick={event => { event.preventDefault(); if (href) { if (window.native) void window.native.openExternal(href); else window.open(href, '_blank', 'noopener,noreferrer'); } }}>{children}</a> }}>{chat.reply}</Markdown></div>}
        {chat.busy && <p className="selection-ai-status"><LoaderCircle size={15} />{mt('Waiting for a reply…', '正在等待回复…')}</p>}
        {chat.error && <p role="alert">{chat.error}</p>}
        {!chat.sent && <p className="selection-ai-status">{standaloneFolder ? mt('Folder mode in the standalone app is not connected to AI employees yet. Edit and copy this message, then open the same workspace in Aexus Bot and choose an existing employee to send it.', '独立应用的文件夹模式尚未连接 AI 员工。可编辑并复制此消息，在 Aexus Bot 中打开同一工作区后选择已有员工发送。') : mt('Edit the message, then send', '可编辑消息后发送')}</p>}
      </div>
      <form onSubmit={event => { event.preventDefault(); void send(chat); }}>
        <textarea ref={composer} aria-label={mt('AI message', 'AI 消息')} placeholder={mt('Edit the message or keep asking…', '编辑消息或继续提问…')} value={chat.text} disabled={chat.busy}
          onChange={e => setChat({ ...chat, text: e.target.value })} />
        <button aria-label={mt('Send AI message', '发送 AI 消息')} type="submit" disabled={chat.busy || !chat.text.trim() || standaloneFolder || (hostAssistant && !employeeId)}><Send size={17} /></button>
      </form>
    </SelectionCard>, missionPortalRoot())}
  </>;
}
