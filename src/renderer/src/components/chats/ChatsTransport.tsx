import type { ChatAxStatus, ChatProtocolMetrics, ChatProviderId, ChatTransportMode } from '../../../../shared/chats'
import { MessageDialog } from './WebAiOutbox'

export function ChatsTransport({
  isZh,
  transport,
  providerId,
  isGroup = false,
  nativeAvailable = true,
  status,
  latestMetrics,
  saving,
  error,
  onMode,
  onRequest,
  onClose,
}: {
  isZh: boolean
  transport: ChatTransportMode
  providerId?: ChatProviderId
  isGroup?: boolean
  nativeAvailable?: boolean
  status?: ChatAxStatus
  latestMetrics?: ChatProtocolMetrics
  saving: boolean
  error: string
  onMode: (mode: ChatTransportMode) => void
  onRequest: () => void
  onClose: () => void
}) {
  const title = isZh ? '连接详情' : 'Connection Details'
  const nativeLabel = isZh ? '应用内直连 (推荐)' : 'In-App Direct (Recommended)'
  const chromeLabel = isZh ? 'Chrome 扩展' : 'Chrome Extension'
  const axLabel = isZh ? 'Mac 无障碍（AX）' : 'Mac Accessibility (AX)'
  const duration = (value?: number) => (value === undefined ? '—' : `${value} ms`)
  const samples = status?.samples ?? []
  const unauthorized = status?.available && !status.trusted
  const axSupported = providerId === 'chatgpt' && !isGroup
  const showAxChoice = axSupported || transport === 'mac_ax'
  return (
    <MessageDialog
      title={title}
      icon="plug"
      subtitle={
        isZh
          ? '选择当前会话的连接方式。推荐使用应用内直连，无需打开 Chrome。'
          : 'Choose how this conversation connects. In-app direct connection works without Chrome.'
      }
      closeLabel={isZh ? '关闭' : 'Close'}
      onClose={onClose}
      onSubmit={onClose}
      footer={
        <button type="button" className="chats-new-btn chats-transport-done-btn" onClick={onClose}>
          {isZh ? '完成' : 'Done'}
        </button>
      }
    >
      <div className="chats-batch-fields chats-transport-panel">
        <div className="chats-transport-choices" role="group" aria-label={title}>
          <button
            type="button"
            className="chats-toolbar-btn"
            aria-pressed={transport === 'native_webview'}
            disabled={saving || !nativeAvailable}
            onClick={() => onMode('native_webview')}
          >
            {nativeLabel}
          </button>
          <button
            type="button"
            className="chats-toolbar-btn"
            aria-pressed={transport === 'chrome_extension'}
            disabled={saving}
            onClick={() => onMode('chrome_extension')}
          >
            {chromeLabel}
          </button>
          {showAxChoice && (
            <button
              type="button"
              className="chats-toolbar-btn"
              aria-pressed={transport === 'mac_ax'}
              disabled={saving || !axSupported || status?.available === false}
              onClick={() => onMode('mac_ax')}
            >
              {axLabel}
            </button>
          )}
        </div>
        <p>
          {transport === 'native_webview'
            ? isZh
              ? '使用 Aexus Bot 应用内独立会话直接连接官方服务，支持实时流式输出与一键切换内置网页视图。'
              : 'Connects directly inside Aexus Bot with live streaming and one-click switching to the in-app web view.'
            : transport === 'mac_ax'
              ? isZh
                ? '读取当前选中的 Chrome 标签页，仅支持 ChatGPT 单聊纯文本。'
                : 'Reads the active Chrome tab for text-only ChatGPT single conversations.'
              : isZh
                ? '通过 Chrome 扩展驱动外部 Chrome 标签页，适合复用外部浏览器会话。'
                : 'Drives an external Chrome tab through the Chrome extension relay.'}
        </p>
        {unauthorized && transport === 'mac_ax' && (
          <button type="button" className="chats-toolbar-btn" onClick={onRequest}>
            {isZh ? '授权 Mac 辅助功能' : 'Allow Mac Accessibility'}
          </button>
        )}
        {error && <p role="alert">{error}</p>}
        {latestMetrics && (
          <div className="chats-transport-table">
            <table>
              <caption>{isZh ? '最近一轮协议诊断' : 'Latest Turn Protocol Diagnostics'}</caption>
              <thead>
                <tr>
                  <th>{isZh ? '通道' : 'Transport'}</th>
                  <th>TTFT</th>
                  <th>{isZh ? '总耗时' : 'Total'}</th>
                  <th>{isZh ? '流式分片' : 'Chunks'}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>{latestMetrics.protocol || latestMetrics.transport}</th>
                  <td>{duration(latestMetrics.ttftMs)}</td>
                  <td>{duration(latestMetrics.totalMs)}</td>
                  <td>{latestMetrics.chunks ?? '—'}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {samples.length > 0 && (
          <div className="chats-transport-table">
            <table>
              <caption>{isZh ? '最近一次完成的请求' : 'Latest completed requests'}</caption>
              <thead>
                <tr>
                  <th>{isZh ? '中继' : 'Relay'}</th>
                  <th>{isZh ? '发送确认' : 'Send receipt'}</th>
                  <th>{isZh ? '首段回复' : 'First reply'}</th>
                  <th>{isZh ? '总耗时' : 'Total'}</th>
                </tr>
              </thead>
              <tbody>
                {samples.map((sample) => (
                  <tr key={`${sample.mode}:${sample.providerId}:${sample.continuing}`}>
                    <th>
                      {sample.mode === 'native_webview' ? nativeLabel : sample.mode === 'mac_ax' ? axLabel : chromeLabel}
                      <small>{sample.continuing ? (isZh ? '继续会话' : 'Continuing') : isZh ? '新会话' : 'New'}</small>
                    </th>
                    {(['submitted', 'first-reply', 'complete'] as const).map((phase) => (
                      <td key={phase}>{duration(sample.steps.find((step) => step.phase === phase)?.ms)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </MessageDialog>
  )
}
