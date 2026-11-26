# Library 资料库、Aexus Study 精读工作台与云主机管理

Aexus Bot 的 **`Library`（资料库）** 主视图（顶栏顺序：`Library` | `Bots` | `Mission`）统一管理本软件的所有存储空间、超级搜索、内置 PDF/EPUB/脑图精读工作台（**Aexus Study / Study Studio**）与 SSH 云主机管理。

## 存储全景与 7 个核心存储域

`library.overview` 按 7 个物理域统计磁盘占用、文件数、最近活跃文件、大文件排行及类型分布：

1. **Employee Workspaces**：集中本地工作空间（默认 `~/Aexus-bot-workspaces/<员工目录>`，可配置）与云端绑定目录。
2. **Private Chat Storage（与工作空间完全解耦）**：保存于 Mac 本机 `~/.aexus-bot/direct/<employeeId>/` 的私聊账本与附件，清空私聊存储（`direct.clear`）绝不影响员工工作区或原生会话。
3. **Groups & Channels**：群共享工作区、已发布群附件及频道归档。
4. **Aexus Study Library**：默认精读文献库 `~/.aexus-bot/library-reader/`（首次启动自动从旧 `workspaces/margin-reader-workspace/default/` 与 `plugin-access.json` 中的旧授权无损迁移）。
5. **Mission Notebook & Exports**：内置 Mission 工作流笔记本与任务导出（`~/.aexus-bot/mission-notebook`）。
6. **Shared Workspace**：跨成员共享中转目录（`~/.aexus-bot/Shared`）。
7. **Cloud Hosts**：已登记 SSH/VM 主机配置、密钥及状态目录（`~/.aexus-bot/cloud-hosts`，自动从 `plugin-access.json` 中的 `cloud-hosts` 授权迁移至 `host-access.json`）。

## 五大子页面

- **Storage Overview（存储全景）**：堆叠占比条、7 域卡片、文件类型分布、近期活跃文件缩略预览与一键“在精读中打开”、大文件空间分析与快捷上传。
- **All Files（全部文件）**：全屏分栏文件树与可视化画廊，支持内联编辑、重命名、回收站撤销、Finder 定位及兼容格式一键进入 Study Studio。
- **Super Search（超级搜索）**：`library.search` 实时检索文件名、文本正文行片段（含行号）、私聊消息/附件、Mission Notebook 页面、Aexus Study 文献/摘录/脑图学习集与云主机，支持多域过滤、类型、员工、云主机、体积与时间窗口筛选。
- **Aexus Study（精读与脑图）**：内置 PDF / EPUB / DOCX / MOBI / HTML / Markdown / 音视频精读、手写批注、摘录卡、多布局思维导图与 FSRS 间隔复习，提供 `reader.*` Core/CLI 接口与逐文献/学习集员工权限管理（`reader.access`）。
- **Cloud Hosts（云主机管理）**：SSH 与虚拟机配置管理、凭据加密存储与查看（`host.credentials`）、指纹扫描与信任、远端 SFTP 文件浏览器（`host.files`）、多标签 `@xterm/xterm` 交互终端（`host.terminal-*`）、单次远端命令（`host.exec`）及逐主机员工权限（`host.access`）。

## 权限模型与 CLI 入口

- **完整 CLI 入口**：`agents reader status / guide / methods / resources / access / call / open / close`、`agents library overview / search / agent-presets / agent-sync-context / agent-dispatch / agent-tasks / agent-get / agent-apply / agent-cancel / agent-dismiss`、`agents host resources / access / files / ...`（支持位置参数、`--flag value`、`--flag=value`、`@file.json` 与 `--json`）。
- **Library ↔ Bots 一键联动闭环（`library.agent-*`）**：
  - **沉浸式 AI 伴读双栏舞台（Co-Reading Stage）**：在 Study Reader 划词或用框选工具（`Alt+拖拽`）框选 PDF 任意公式、架构图或段落后，一键在右侧开启「AI 伴读」双栏舞台（`Co-Read`）唤出指定研发员工——自动附带高清截图与原文坐标，不仅支持原地流式推导讲解与多轮追问，还支持选择关联 GPU 云主机一键发起代码复现实验（`pdf.reproduce`），并将任意对话结论一键钉在 PDF 原坐标页边（`Pin to Page Margin`）。
  - **全双工动态溯源脑图**：支持 AI 一键将百页长文档（目录 + 全书分层采样 `pdf.book-outline`）或数十条未收藏频道情报（Telegram / X / 知乎 / Reddit，`channel.mindmap`，纯内存单帖临时快照授权、零收藏夹污染）生成结构化溯源脑图；每个分支自动记录 `trace`（PDF 页码+句段或频道原帖 ID），点击脑图任一分支左侧 PDF 自动平滑滚动并高亮对应原文段落（或原地侧滑抽屉打开频道原帖）；框选脑图多节点或右键选中整棵子树，可一键直接转为 FSRS 记忆闪卡或 Mission Notebook 大纲页面。
  - **脑图节点右键 & 多选浮动栏**：单卡支持 `AI 扩展子分支`、`AI 一键生成挖空（Cloze）复习闪卡`、`AI 批判审视`、`选中整棵子树`、`子树一键转 FSRS 闪卡 / Notebook 大纲` 与 `指定员工提问`；多选卡片支持 `一键转 FSRS 闪卡`、`一键转 Notebook 大纲`、`AI 聚类合并`（提炼父节点 + 安全重挂 + 分组外框）与 `AI 批量挖空`。
  - **全 Library 视图精准联动**：在书架选中或右键任意文献、文件夹、学习集、云主机或员工工作区时弹出底部上下文 AI 快捷条，在文本/代码编辑器顶栏可直接 `✨ Ask Bot` 摘要或审查；任务实时同步于 Bots 私聊视觉卡片（双向点击直达）与 Library 顶栏 `AI 团队` 活动面板。
- **用户 / Secretary**：拥有全部存储浏览、`library.overview`、`library.search`、`library.agent-*` 全量编排与回写、Aexus Study 全部 275 个精读/摘录/思维导图/FSRS 复习/导出子命令、精读会话打开/关闭及员工内容授权权（`reader.access` / `host.access`）。
- **普通员工 / Manager / Governor**：`library.overview`、`library.search`、`reader.access`、`host.access` 默认仅对用户/Secretary 开放；普通员工经用户或 Secretary 授权（或在 `library.agent-dispatch` 时由用户/Secretary 显式定向授权）后，可通过 `agents reader resources` / `agents reader call` 与 `agents library agent-apply --task-id <id>` 在已授权文档（`document:<id>`）和学习集（`study:<id>`）范围内完成阅读、摘录卡、笔记、思维导图扩展/聚类、批注与 FSRS 挖空闪卡回写（未授权文档/学习集、他人员工任务与破坏性导出严格拒绝）；通过 `agents host resources` + `agents host ...` 操作已授权或绑定的云主机。读取本文档不授予任何执行权限。
