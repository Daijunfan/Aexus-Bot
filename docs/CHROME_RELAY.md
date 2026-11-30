# Chrome 中转协议

桌面端、Web 和 `agents` 都调用经过授权的 Core API。Core 使用本机 WebSocket 将操作交给 Aexus Bot Chats Relay。Chrome 扩展通过当前用户资料里已登录的官方网页访问服务商。需要登录或人工验证时，先在 Chrome 完成该步骤。

## 使用 CLI

```sh
agents chats status --probe --json
agents chats chrome-sessions chatgpt --refresh --query '项目' --limit 20 --json
agents chats chrome-history chatgpt --url "$SESSION_URL" --limit 30 --json
agents chats chrome-open chatgpt --url "$SESSION_URL" --title '项目' --json
agents chats history "$CHAT_ID" --limit 30 --json
agents chats send --characters "[\"$CHAT_ID\"]" --prompt '整理刚才的结论' --async --json
agents chats follow "$RUN_ID" --json
agents chats stop --run-id "$RUN_ID" --json
agents chats composer-options "$CHAT_ID" --trigger '@' --refresh --json
agents chats composer-options "$CHAT_ID" --trigger '@' --query 'calendar' --json
```

- `chrome-sessions` 从服务商网页已加载的侧栏条目中检索，`nextOffset` 用于下一页。`--refresh` 重新读取当前浏览器内容。
- `chrome-history` 接受会话地址、唯一的侧栏标题，或已绑定且属于该服务商的 Aexus 角色 ID。返回浏览器当前可读取的消息，按对话顺序排列。`nextBefore` 可作为 `--before` 向前翻页。目录或消息若被网站折叠、归档或尚未加载，返回范围以网页实际呈现为准。
- `chrome-open` 导入并关联会话。成功核实网页及消息后才保存。需要给员工使用时，通过 `chats.access` 单独授权，员工用 `chats.request` 与 `chats.request-status` 管理自己的发送请求。
- 模型、原生应用和技能、附件与取消使用现有 `chats.models`、`chats.composer-options`、`chats.attachment-upload` 和 `chats.stop`。Dot/Grok 的目录和管理使用 `bot.*`，聊天与附件沿用 `direct.*`、`chat.*`、`conversation.*`。用 `agents bot refresh BOT_ID --json` 读取一个会话的最新网页历史。
- `chats.composer-options` 与 `bot.composer-options` 默认只读本地目录。用 `--refresh` 或菜单中的「从 Chrome 刷新」更新目录。发送时由 Chrome 应用已选工具并确认网页已接受该选择。

## 中转边界

协议版本、命令、超时和操作目录集中在 `resources/chrome-extension/relay-protocol.json`。Chrome 扩展建立 WebSocket 后发出 `hello`，包含扩展版本、`protocolVersion`、实际运行的 Worker 实现版本和可用能力。Core 发出的请求带 `id`、`method`、`params` 和协议版本。扩展响应回传同一个 `id`，包含 `ok` 及 `result` 或结构化 `error`。会话断开时拒绝挂起请求。已经点击网页发送且送达不明确的消息不会自动重放。

`tabOp` 通过目录中的操作管理 Web AI 网页，`botPage` 处理 Dot/Grok 的浏览器目录及会话。扩展只处理自己的受管标签。连接或重连不会访问各服务商。用户明确要求刷新服务商状态时，Core 按顺序检查并释放临时标签。并发消息共享一个最小化的 Chrome 中转窗口，各会话仍用独立标签。Dot/Grok 的后台监听仅从已经打开的中转标签读取，标签关闭后结束监听。

扩展在发送前订阅当前标签页的回复变化，按顺序推送正文追加、修订和生成状态。Core 在长时间无变化时读取当前网页确认状态。重连的 `chats.follow` 快照保留每个活跃回复的最新正文，实时订阅仍接收后续更新。豆包纯文本通过当前会话的发送按钮提交一次，随后观察网页回复。

Dot/Grok 发送确认后会立即读取原有标签上的最新回复，生成期间按同一消息 ID 持续更新正文，结束后恢复低频监听。Dot 按整条消息读取正文，时间戳单独保留，正文中的代码和粗体保留格式。空白占位不会创建新消息，正文追加不会重复触发新消息事件。

浏览器网页无法成为中转连接。生产中转只监听本机，旧扩展重连时先尝试重载，再向客户端报告实际协议状态。若仍提示不兼容，可在 `chrome://extensions` 中重载 Aexus Bot Chats Relay。

## Mac 无障碍中转

在 macOS 打开一个 ChatGPT 单聊，点「网页交互方式」选择 AX 或 Chrome 扩展。AX 通过系统无障碍权限读取 Chrome 当前选中的网页，包括文本输入和生成的正文。继续会话时选择该会话的标签，首次发送时选择一个空白的 ChatGPT 页面。AX 按定位并绑定页面、填入并核对文字、调用发送、核实用户消息、流式读取回复的顺序执行。标签变化或发送无法确认时，该次请求停止。

「网页交互方式」显示最近一次同服务商、同方式和同新旧会话类型的阶段耗时。样本只记录方式、服务商、时间和更新次数。用同一提示与模型在两条同类会话中分别发送，可比较发送确认、首段回复和总耗时。
