# Aexus Bot Web AI 会话与 Multi-AI Board CLI/API 手册 (`core/chats`)

本手册面向 **Secretary（应用管理者）** 与获授权的 **Employee / Manager / Governor**，完整说明 `Chats` 视图下 **Web AI 单聊会话**、**跨厂商批量导入与删除**、**Multi-AI Board 多模型并行广播与综合裁决**，以及 **单聊与 Board 严格隔离的员工独立授权契约**。

所有界面按钮与 CLI 命令均走同一认证 Core 分发器；阅读本手册不授予权限，所有操作由 Core 实时校验当前身份与授权版本。

---

## 1. 权限模型与隔离边界（核心红线）

| 角色 | Web AI 1:1 会话 (`chats.*`) | Multi-AI Board (`chats.board-*`) | 私有员工 / Cloud Bot (`direct.*` / `session.*` / `bot.*`) |
| --- | --- | --- | --- |
| **用户 / Secretary** | 完整管理权：查看、创建、单条/跨厂商批量导入、修改、置顶、单条/批量删除、发送、停止、本地技能管理 (`chats.skill-*`)、授权 (`chats.access`) | 完整管理权：列出、查看、新建/编辑、增删成员、删除 Board、广播发送、**一键自动建会话并群发 (`chats.board-quick-send`)**、停止、清空历史、综合裁决、授权 (`chats.board-access`) | 遵循既有应用管理与角色策略 |
| **仅获单聊授权的员工**（`chats.access`） | 仅可访问显式获权的单聊会话（`read` 只读，`send` 可通过 `chats.request` 发送） | **完全不可访问（`403 CHATS_BOARD_ACCESS_REQUIRED`）**。即使该员工同时拥有某个 Board 内**全部**网页端成员会话的个人单聊授权，也**绝不能**发现、读取或发送该 Board，必须通过 `chats.board-access` 单独授权 | 仅限既有个人授权范围 |
| **仅获 Board 授权的员工**（`chats.board-access`） | **完全不可访问（`403 CHATS_ACCESS_REQUIRED`）**。不能列出、读取或发送任何单个 1:1 网页会话，包括该 Board 内的成员会话 | 仅可访问显式获权的该 Board：`read` 支持 `board-list` / `board-get` / `board-history` / `board-turn`；`send` 额外支持 `board-request` / `board-request-status` / `board-request-cancel` | **完全不可访问**其他私有员工（`direct.*`/`session.*`）或未单独授权的 Cloud Bot（`bot.*`/`chat.*`） |

> **关键约束**：
> - `chats.access` 与 `chats.board-access` 分别持久化并独立递增 `revision`，互不继承、互不推导。
> - 员工调用 `chats.board-get`、`chats.board-history`、`chats.board-turn` 与 `chats.board-request-status` 仅返回脱敏投影（不含 `sessionUrl`、服务端路径、他人 `clientRequestId` 及授权名单）。
> - 撤销 `chats.board-access` 立即阻止后续读取、发送及排队中的 Board 请求；删除 Board 仅删除 Board 记录、历史与 Board 授权，不删除其引用的底层 1:1 会话或 Cloud Bot。

---

## 2. Secretary 全量操作：Web AI 1:1 会话

### 2.1 查询与新建 / 修改 / 置顶

```sh
# 查看中继与平台就绪状态
agents chats status --json
agents chats providers --json

# 列出全部 1:1 Web AI 会话与关联 Cloud Bot
agents chats list --json
agents chats list --provider-id chatgpt --json

# 读取单个会话完整详情与分页历史
agents chats get "$CHAT_ID" --json
agents chats history "$CHAT_ID" --limit 30 --json

# 创建 / 更新 / 置顶 / 切换模型与模式
agents chats create --name "架构顾问" --provider-id chatgpt --model gpt-5 --json
agents chats update "$CHAT_ID" --name "架构总师" --effort high --json
agents chats pin "$CHAT_ID" --pinned true --json
agents chats model-set "$CHAT_ID" "o3" --json
agents chats effort-set "$CHAT_ID" "high" --json
agents chats mode-set "$CHAT_ID" "deep_research" --json
```

### 2.2 导入远端会话（单条 & 跨 LLM 厂商批量导入）

```sh
# 1. 列出某平台远端历史会话（支持关键字搜索与刷新）
agents chats remote-sessions chatgpt --refresh --json
agents chats remote-sessions claude --query "auth" --json

# 2. 只读预览某条远端会话内容（不导入、不发送）
agents chats remote-history chatgpt --url "https://chatgpt.com/c/conv-01" --limit 20 --json

# 3. 导入单条远端会话为独立 1:1 Web AI 会话
agents chats remote-open chatgpt --url "https://chatgpt.com/c/conv-01" --name "Raft 共识复盘" --json

# 4. 一次批量导入多个会话（支持跨不同 LLM 厂商，单条失败不阻断其余项）
agents chats remote-open-batch --items '[
  {"providerId":"chatgpt","url":"https://chatgpt.com/c/conv-01","title":"Raft 共识复盘"},
  {"providerId":"gemini","url":"https://gemini.google.com/app/gem-01"},
  {"providerId":"claude","url":"https://claude.ai/chat/cla-01","name":"权限审计"}
]' --json

# 5. 或直接传入多条不同厂商链接，由 Core 自动识别各自平台并去重导入
agents chats remote-open-batch --urls '[
  "https://chatgpt.com/c/conv-01",
  "https://grok.com/c/grok-01",
  "https://chat.deepseek.com/a/chat/s/ds-01"
]' --json
```

`chats.remote-open-batch` 返回 `{ ok, imported, alreadyLinked, failed, totalMessages }`，已关联会话自动归入 `alreadyLinked` 不重复创建。

### 2.3 删除 / 移除会话（单条 & 批量）

```sh
# 删除单个 1:1 Web AI 会话（同步关闭隔离标签页并自动从 Board 移除失效引用）
agents chats delete "$CHAT_ID" --json

# 批量删除多个 1:1 Web AI 会话
agents chats delete --ids '["cc_id_1","cc_id_2","cc_id_3"]' --json

# 开启全新远端上下文或克隆分叉
agents chats new-chat "$CHAT_ID" --keep-history --json
agents chats fork "$CHAT_ID" --name "分支方案" --json
```

### 2.4 发送、跟踪、停止与编辑重发

```sh
# 向一个或多个 1:1 会话并发发送（可附带本地 @Skill 技能 ID 或 slug，Core 自动打包为模型指令，UI 展示为技能插件）
agents chats send --characters '["cc_id_1","cc_id_2"]' --prompt "对比两种方案的延迟" --skill-ids '["code-review"]' --async --json
agents chats follow "$RUN_ID" --json
agents chats stop --run-id "$RUN_ID" --json

# 重新生成或编辑某轮提示词重发
agents chats regenerate "$CHAT_ID" --json
agents chats round-edit "$CHAT_ID" --round-id "$ROUND_ID" --prompt "补充边界条件分析" --json
```

### 2.5 本地可复用技能库 (`chats.skill-*`) 与透明打包机制

无需在每个网页端（ChatGPT / Gemini / Claude / Grok 等）重复创建自定义 Skill。用户与 Secretary 可在软件内统一管理本地 `@Skill`，发送时 Core 自动将技能指令打包为结构化文本送达模型，而在软件界面与历史记录中依然以清爽的技能插件胶囊展示（含重导入远端历史时的自动还原）：

```sh
# 列出与查看本地技能（用户、Secretary 与员工均可只读查询）
agents chats skill-list --json
agents chats skill-list --query "review" --json
agents chats skill-get "code-review" --json

# 新建或更新本地技能（仅用户 / Secretary）
agents chats skill-save \
  --slug "code-review" \
  --name "深度代码评审" \
  --description "排查边界条件、并发隐患与安全风险" \
  --icon code \
  --accent indigo \
  --category "研发工程" \
  --instructions "请扮演首席工程师逐行审查代码，优先指出正确性、并发与权限漏洞。" \
  --json

# 删除本地技能（仅用户 / Secretary；历史记录仍保留当时的技能快照）
agents chats skill-delete "code-review" --json
```

### 2.6 云原生模式查询与同厂商 `>= 500ms (±10ms)` 硬间隔兜底

```sh
# 查询各 LLM 厂商实际支持的云原生模式（如 Gemini Chat / Work(task) / Deep Research，Grok Chat / Builder / Think / DeepSearch 等）及同厂商限流策略
agents chats provider-modes --json
agents chats provider-modes --provider-id gemini --json
agents chats provider-modes --provider-id grok --json

# 切换单个会话的云原生模式（支持 work/task、builder/build、default/chat 等别名）
agents chats mode-set "$GEMINI_ID" work --json
agents chats mode-set "$GROK_ID" builder --json
```

> **绝对安全兜底保证**：Node Core 内的 `provider-send` 限流器按规范厂商分组（`openai`: ChatGPT + Dot；`google`: Gemini + AI Studio；`xai`: Grok + Grok Bot；`anthropic`: Claude + Claude Portal；以及 DeepSeek / Doubao / Qwen / Kimi 等独立分组）全局串行排队，**强制保证同一 LLM 厂商下任意两个会话的最短发送时间间隔 `>= 500ms`（基线 `510ms ± 10ms` = `[500ms, 520ms]` 密码学抖动，且不可跳过）**，不同 LLM 厂商之间保持并行发送。

---

## 3. Secretary 全量操作：Multi-AI Board

Board 目标标识格式统一为 `web:<characterId>`（1:1 Web AI 会话）或 `bot:<botGroupId>`（已连接 Cloud Bot）。

### 3.1 Board 创建、编辑、成员增删与删除

```sh
# 列出全部 Board（含成员目标、轮数、版本号与授权清单）
agents chats board-list --json
agents chats board-get "$BOARD_ID" --json

# 创建新 Board（支持混合多个 LLM 厂商会话与 Cloud Bot）
agents chats board-save \
  --name "系统架构评审板" \
  --description "多模型并行架构对比" \
  --targets '["web:cc_gpt","web:cc_claude","web:cc_gemini"]' \
  --columns 2 \
  --system-prefix "请先给出明确结论，再列举关键权衡。" \
  --json

# 编辑已有 Board（传 --id 与 --expected-revision）
agents chats board-save \
  --id "$BOARD_ID" \
  --expected-revision 1 \
  --name "系统架构委员会" \
  --pinned true \
  --json

# 向 Board 添加或移除成员会话（移除成员不会删除原 1:1 会话或 Cloud Bot）
agents chats board-member-add "$BOARD_ID" --targets '["web:cc_grok"]' --json
agents chats board-member-remove "$BOARD_ID" --targets '["web:cc_gemini"]' --json

# 删除 Board（仅删除 Board 定义、历史与 Board 授权，保留所有底层会话）
agents chats board-delete "$BOARD_ID" --json
```

### 3.2 Board 广播发送、停止、历史查询与跨 AI 汇总

```sh
# 向 Board 全部启用成员广播发送（支持 --skill-ids 附带本地 @Skill；默认等待 Web AI 完成并返回完整 turn；传 --async 立即返回）
agents chats board-send "$BOARD_ID" --prompt "比较 Raft、Multi-Paxos 与 EPaxos 的跨区提交延迟" --skill-ids '["code-review"]' --json

# 一键自动建会话并群发（无需提前手动新建会话！按厂商 × 云原生模式 × 数量自动创建会话、加入 Board 并立即群发，严格遵守同厂商 >=500ms±10ms 硬间隔）
agents chats board-quick-send \
  --board-id "$BOARD_ID" \
  --slots '[
    {"providerId":"gemini","mode":"chat","count":2},
    {"providerId":"gemini","mode":"work","count":2},
    {"providerId":"grok","mode":"builder","count":2}
  ]' \
  --skill-ids '["code-review"]' \
  --prompt "设计并评审一个高并发本地任务队列架构" \
  --async --json

# 若省略 --board-id，将自动新建一个 Board 并挂载所有自动生成的会话
agents chats board-quick-send \
  --board-name "Gemini & Grok 并发评测" \
  --slots '[{"providerId":"gemini","mode":"work","count":2},{"providerId":"grok","mode":"chat","count":1}]' \
  --prompt "输出 3 套候选方案" --json

# 仅向 Board 内指定子集成员发送，或禁用预设指令
agents chats board-send "$BOARD_ID" --prompt "仅由这两位补充基准数据" --targets '["web:cc_gpt","web:cc_claude"]' --use-prefix false --async --json

# 停止 Board 正在进行的生成（可指定 --turn-id 或 --target-key）
agents chats board-stop "$BOARD_ID" --json

# 读取 Board 历史与单轮详情，或更新单轮最佳回答标记（跨桌面端与 Web 端实时同步）
agents chats board-history "$BOARD_ID" --limit 20 --json
agents chats board-turn "$BOARD_ID" --turn-id "$TURN_ID" --json
agents chats board-turn-save "$BOARD_ID" --turn-id "$TURN_ID" --winner-key "web:cc_claude" --json

# 清空 Board 全部历史或删除单轮记录
agents chats board-clear-history "$BOARD_ID" --turn-id "$TURN_ID" --json
agents chats board-clear-history "$BOARD_ID" --json

# 使用指定 Web AI 角色对某轮多模型回答执行综合裁决（compare | best | code_review | custom）
agents chats board-synthesize "$BOARD_ID" --turn-id "$TURN_ID" --synthesizer-id "cc_claude" --mode compare --json
```

---

## 4. 独立员工授权管理（Secretary / 用户）

### 4.1 单独授权 1:1 Web AI 会话 (`chats.access`)

```sh
# 查询当前单聊授权与 revision
agents chats access "$CHAT_ID" --json

# 授予员工只读（read）或读写发送（send）权限（不会授予任何 Board 权限）
agents chats access "$CHAT_ID" \
  --grants '[{"employeeId":"emp_a","level":"read"},{"employeeId":"emp_b","level":"send"}]' \
  --expected-revision 0 --json

# 撤销全部普通员工授权
agents chats access "$CHAT_ID" --grants '[]' --expected-revision 1 --json
```

### 4.2 单独授权 Multi-AI Board (`chats.board-access`)

```sh
# 查询当前 Board 独立授权与 revision
agents chats board-access "$BOARD_ID" --json

# 授予员工 Board 只读（read）或发送（send）权限（不会授予任何 1:1 会话或私有员工权限）
agents chats board-access "$BOARD_ID" \
  --grants '[{"employeeId":"emp_analyst","level":"read"},{"employeeId":"emp_lead","level":"send"}]' \
  --expected-revision 0 --json

# 撤销该 Board 的全部普通员工授权
agents chats board-access "$BOARD_ID" --grants '[]' --expected-revision 1 --json
```

---

## 5. 获权员工操作示例

### 5.1 仅获 1:1 会话授权的员工

```sh
agents chats list --json
agents chats get "$CHAT_ID" --json
agents chats history "$CHAT_ID" --limit 20 --json
agents chats search "$CHAT_ID" --query "latency" --json
agents chats request "$CHAT_ID" --prompt "总结要点" --client-request-id "req-001" --json
agents chats request-status "$CHAT_ID" --client-request-id "req-001" --wait-seconds 30 --json
agents chats request-cancel "$CHAT_ID" --client-request-id "req-001" --json
```

### 5.2 仅获 Board 授权的员工

```sh
# 仅返回本员工获独立授权的 Board
agents chats board-list --json
agents chats board-get "$BOARD_ID" --json
agents chats board-history "$BOARD_ID" --limit 20 --json
agents chats board-turn "$BOARD_ID" --turn-id "$TURN_ID" --json

# 需具备该 Board 的 send 授权；携带稳定 clientRequestId 保证重试幂等
agents chats board-request "$BOARD_ID" --prompt "对比三种索引结构的内存占用" --client-request-id "brd-req-001" --json
agents chats board-request-status "$BOARD_ID" --client-request-id "brd-req-001" --wait-seconds 30 --json
agents chats board-request-cancel "$BOARD_ID" --client-request-id "brd-req-001" --json
```
