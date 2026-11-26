# Mission 工作流笔记本

Aexus Bot 的 `Mission` 视图内置了工作区级块级工作流笔记本与 10 视图工作流/排期引擎（默认数据目录：`~/.aexus-bot/mission-notebook`；旧版数据目录启动时自动迁移，并沿用 `plugin-access.json` 既有页面授权到 `mission-notebook-access.json`）。

## 视图与导航

- **超级笔记本（默认）**：BlockNote 多列富文本编辑器、`/workflow` 工作流按钮、10 种视图数据库（`table` / `board` / `gallery` / `list` / `calendar` / `timeline` / `chart` / `feed` / `form` / `plan`）、关系/汇总/公式/依赖属性、评论、同步块、子页面与文件目录树。
- **工作流与排期切换**：侧边栏及顶栏提供 **工作流与排期** 入口，可切到 Mission 排期面板（`plan.*` / `schedule.*` / `mission.*`），并通过 **返回超级笔记本** 切回笔记本。
- **内置工作流动作**：笔记本按钮与自动化除支持原生动作外，还直接集成三种 Aexus Bot 动作：
  - `agent`：通过 `direct.send` / `session.send` 派发员工执行提示词，可选同时授予该员工本页 `read` / `write` / `create` 权限（`grantPageAccess`）。
  - `mission`：调用 `mission.create` 创建持续督办或独立目标。
  - `schedule`：调用 `schedule.create` 创建一次性、周期、每周或事件驱动的定时工作流。

## Core / CLI 接口

所有操作均支持终端 `agents notebook <子命令> [--json]`（参数支持位置参数、`--flag value`、`--flag=value` 及 `@file.json`）与原生工具 `aexus_bot_api`：

- `notebook.status`：查看笔记本根目录、版本号、页面与数据库统计。
- `notebook.guide`：按主题读取实操指南（`start` / `pages` / `blocks` / `databases` / `views` / `relations` / `templates` / `workflows` / `files` / `delegation` / `verify`，支持位置参数或 `--topic`）。
- `notebook.methods`：检索内置笔记本子命令列表与描述（支持位置参数或 `--query`）；也可通过 `agents api docs core/notebook/index` 与 `core/notebook/command/METHOD` 查看完整参数 schema。
- `notebook.resources`：列出获授权访问的页面、子页面与数据库树（与页面执行权限完全同源，含父页下嵌入数据库及其记录继承）。
- `notebook.access`：读取或原子更新指定员工对具体页面/数据库的 `read` / `write` / `create` 权限（仅用户与 Secretary 可调用，变更实时广播 `access:changed`）。
- `notebook.call`：执行具体笔记本方法，涵盖页面（`page.*` 含 `page.blocks`/`page.backlinks`/`page.read-markdown`/`page.write-markdown`）、块与同步块（`block.*`/`sync.*`）、评论（`comment.*`）、数据库/记录/属性/视图/公式/子项目/依赖（`database.*`/`record.*`/`property.*`/`view.*`/`form.submit`/`formula.evaluate`/`subitem.*`/`dependency.*`/`relation.set`）、模板与循环（`template.*`/`repeat.*`）、提醒与跨页总览（`reminder.*`/`overview.get`/`overview.render`）、工作流按钮与自动化（`button.*`/`automation.*`/`action.history`）、历史版本（`history.list`/`snapshot`/`restore`）及目录校验（`fs.*`）。
- `notebook.asset`：读取笔记本物理资源（图片/附件/导出）字节与 MIME 类型（用户或 Secretary）。
- **Mission ↔ Bots 解耦联动接口（`notebook.agent-*`，持久化至 `APP_HOME/notebook-agent-tasks.json` 并实时广播 `notebook:agent-changed`）**：
  - `notebook.agent-presets`：读取不同上下文（`page` / `selection` / `block` / `todo` / `database` / `database-rows` / `home-capture`）的联动预设、就绪 AI 员工（含头像/忙碌状态/当前页面访问权限）及群聊列表。
  - `notebook.agent-sync-context`：在当前身份 ACL 范围内提取结构化上下文快照（页面 Markdown、选区/目标块、跨页待办项或数据库字段与选中记录）。
  - `notebook.agent-dispatch`：以接口解耦方式将页面、选区、内容块、待办或数据库记录派发给真实 AI 员工或群聊，支持幂等 `clientRequestId`，用户/`Secretary` 派发给非 `Secretary` 员工时按最小范围显式授予目标页面/数据库的 `notebook.access`（绝不自动授予 `@root`），同时向 Bots 私聊发送可双向跳转的 `MessageVisualCard`（`kind: 'notebook-page'`，携带精确 `pageId` 与 `blockId`）。
  - `notebook.agent-tasks` / `notebook.agent-get`：查询 Mission ↔ Bots 联动任务列表与完整详情（原始回复、解析载荷、授权资源、回写产物 ID）。
  - `notebook.agent-apply`：原子回写 AI 产出到 Mission（支持 `page-append`、`block-insert-after`、`block-replace`、`page-comment`、`subpage-create`、`database-rows`、`database-update`、`checklist-sync`、`chat-only`），支持用户/`Secretary` 或任务**指定执行员工本人**在轮次内通过 CLI 直接回写，与轮次结束自动回写严格幂等去重，并同步更新 Bots 视觉卡片状态。
  - `notebook.agent-cancel` / `notebook.agent-dismiss`：中断/取消运行中或排队中的联动任务，或清理已结束任务。

## 权限模型

- **用户 / Secretary**：拥有笔记本全部页面读写、导出、附件读取与员工授权能力（`Secretary` 为应用最高管理角色，无需单独授权）。
- **普通员工**：按页面/数据库粒度严格检查 `read` / `write` / `create` 授权；可在获授权范围内通过 CLI 或原生工具完成页面读写、Markdown 编辑、数据库/记录/视图/公式/评论/同步块/提醒/按钮/自动化/版本快照操作，并在获 `create` 授权的父页面或 `@root` 下新建页面（自动获得新建页面管理权）。禁止访问或引用未授权页面，禁止删除/移入回收站，禁止通过工作流按钮自行提权 `grantPageAccess`。读取本文档本身不授予任何执行权，权限由 Core 逐次检查。
