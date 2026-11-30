import type { ChatAxStatus, ChatTransportMode } from '../../../../shared/chats'
import { MessageDialog } from './WebAiOutbox'

export function ChatsTransport({ isZh, transport, status, saving, error, onMode, onRequest, onClose }: {
  isZh: boolean; transport: ChatTransportMode; status?: ChatAxStatus; saving: boolean; error: string
  onMode: (mode: ChatTransportMode) => void; onRequest: () => void; onClose: () => void
}) {
  const title = isZh ? '网页交互方式' : 'Browser interaction'
  const chromeLabel = isZh ? 'Chrome 扩展' : 'Chrome extension'
  const axLabel = isZh ? 'Mac 无障碍（AX）' : 'Mac Accessibility (AX)'
  const duration = (value?: number) => value === undefined ? '—' : `${value} ms`
  const samples = status?.samples.filter(sample => sample.providerId === 'chatgpt') ?? []
  const unauthorized = status?.available && !status.trusted
  return <MessageDialog title={title} icon="plug" subtitle={isZh ? '为当前 ChatGPT 会话选择中继。' : 'Choose the relay for this ChatGPT conversation.'}
    closeLabel={isZh ? '关闭' : 'Close'} onClose={onClose} onSubmit={onClose}
    footer={<button type="button" className="chats-new-btn" onClick={onClose}>{isZh ? '完成' : 'Done'}</button>}>
    <div className="chats-batch-fields chats-transport-panel">
      <div className="chats-transport-choices" role="group" aria-label={title}>
        <button type="button" className="chats-toolbar-btn" aria-pressed={transport === 'chrome_extension'} disabled={saving} onClick={() => onMode('chrome_extension')}>{chromeLabel}</button>
        <button type="button" className="chats-toolbar-btn" aria-pressed={transport === 'mac_ax'} disabled={saving || status?.available === false} onClick={() => onMode('mac_ax')}>{axLabel}</button>
      </div>
      <p>{isZh ? 'AX 读取当前选中的 Chrome 标签，支持 ChatGPT 单聊文本。' : 'AX uses the selected Chrome tab for text in individual ChatGPT conversations.'}</p>
      {unauthorized && <button type="button" className="chats-toolbar-btn" onClick={onRequest}>{isZh ? '授权 Mac 辅助功能' : 'Allow Mac Accessibility'}</button>}
      {error && <p role="alert">{error}</p>}
      {samples.length > 0 ? <div className="chats-transport-table">
        <table>
          <caption>{isZh ? '最近一次完成的请求' : 'Latest completed requests'}</caption>
          <thead><tr><th>{isZh ? '中继' : 'Relay'}</th><th>{isZh ? '发送确认' : 'Send receipt'}</th><th>{isZh ? '首段回复' : 'First reply'}</th><th>{isZh ? '总耗时' : 'Total'}</th></tr></thead>
          <tbody>{samples.map(sample => <tr key={`${sample.mode}:${sample.continuing}`}>
            <th>{sample.mode === 'mac_ax' ? axLabel : chromeLabel}<small>{sample.continuing ? (isZh ? '继续会话' : 'Continuing') : (isZh ? '新会话' : 'New')}</small></th>
            {(['submitted', 'first-reply', 'complete'] as const).map(phase => <td key={phase}>{duration(sample.steps.find(step => step.phase === phase)?.ms)}</td>)}
          </tr>)}</tbody>
        </table>
      </div> : <p>{isZh ? '完成首次发送后会显示耗时。' : 'Timings appear after the first completed send.'}</p>}
    </div>
  </MessageDialog>
}
