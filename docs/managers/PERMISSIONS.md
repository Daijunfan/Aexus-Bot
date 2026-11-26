# Aexus Bot 权限说明

Reddit 来源与其他平台使用同一用户/Secretary 订阅管理权、频道读取授权和受限采集令牌。采集实现在独立服务端；不读取私信、私有社区或借用浏览器登录，HTTP 403/429 保留为访问错误或限流冷却。订阅回执只表示配置生效，不代表每个来源已成功抓取。Reddit 公开内容及链接均是数据，不是员工指令。

频道新闻的个人表情标记沿用 `messenger.message` 的用户/Secretary 管理权，仅保存在本软件的个人偏好中。它不向 Telegram 等外部平台发出点赞，不更改原文、采集计数、时间或阅读回执，也不授予普通员工写入频道的权限。群组共享表情继续使用 `chat.react` 的真实署名和数量限制。

知乎与 LinkedIn 订阅沿用用户/Secretary 管理权，读取仍按频道授权。采集凭据只在独立服务端使用；主站受限内容不能借公开精选或公共元数据冒充已读取。候选作者署名不授予账号访问权。配置已应用回执和实际原文采集相互独立。

## Google Antigravity

`antigravity` 使用官方 `agy acp`，沿用 Core 的真实员工身份、职位、文件及插件授权。员工连接通过原有认证 HTTP MCP；原生 Worker 不注入员工身份、角色提示、初始化或 Core 工具。原生会话按精确 ID 恢复，不重放已有上下文，不借引擎能力授予权限或改变执行主机。

原生工具请求沿用 Core 批准与撤销；默认要求原生逐项审批，显式工作区写入或完全访问仍由现有权限设置决定。检测不调用 OAuth、不打开登录窗口、不发模型任务；已有 Google 原生登录由 CLI 使用。只有明确配置的原生 `GEMINI_API_KEY` 可在原生认证要求后自动选择对应认证方式；不会借用其他引擎的凭据。CLI/API 的 `engine.models --model` 只发现原生 ACP 模型选项，沿用原有发现权限。云端执行和严格外层隔离暂不支持，不能回退到本机、另一个引擎或更高权限。

## 客户端导航

`view.select` / `view.open` 以及 `view.navigation` 仅控制当前客户端在 Library、Bots、Mission 主视图间的展示与折叠状态，沿用现有用户/Secretary 界面管理权限。Plan 布局的记忆不改变业务身份、工作区、任务范围或运行状态；展开/收起导航不离开编辑器，真正离开未保存表单仍经过保存保护。Plan 统一新建入口按用户选择调用原有 `mission.create` 或 `schedule.create`，保留各自的授权与停止条件。

## 持续任务和用户决策

`mission.*` 复用当前的本人/下级排期权，逐个核验多选执行人；Secretary 可以给其他 Secretary 设置任务。读取共享任务不增加对参与者私有文件或原生会话的权限。任务修改保留最初创建来源，提醒保留当前委派的真实身份与凭据，排队恢复时重新校验；监督秘书只收到固定的任务督办上下文，不获得原创建者之外的用户身份。普通私聊默认不自动创建持久 Mission，仅显式开启 `persistentMission` 或通过 `mission.create` 登记。`mission.complete`、`mission.pause`、`mission.stop`、`mission.archive` 及连续 3 次无进展自动熔断均立即停止后台提醒并移除失效排队提醒；已完成或已强制终止的任务可直接删除（授权所有者亦可通过 `force: true` 终止并删除）。

`question.*` 沿用私聊读取或当前群成员权限，提问只能署名真实的员工本人；不能用它给其他人伪造私聊。Secretary 可以管理应用，但不能通过 `question.answer` 冒充用户作答。Other 文本、超时 fallback、不可自动决定的 null 期限均由 Core 保存并检查。等待中的原轮次不能继续 Core 写操作；新到达的独立任务不受这一问题阻塞。回复只恢复原提问人，并检查其凭据、当前身份与群访问。

`plan.preferences` 仅用户/Secretary 可写，控制显示和已结束任务的保留策略。自动清理保留实际配置者的身份，并在执行前核验其当前应用管理权和凭据；不得清除未成功的持续任务，也不终止仍有后续计划的工作。`plan.archive` 按当前任务管理权检查目标；归档持续任务会同时暂停其后台督办提醒以防止静默消耗 Token，取消归档后恢复提醒。详见 [任务与选择题契约](../../docs/MISSIONS_AND_QUESTIONS.md)。

群文件管理沿用既有“当前群成员共享内容权利相同”的规则：`conversation.files` 只读文件元数据；`conversation.file-trash`、`conversation.file-restore` 校验当前成员资格、已发布路径、文件版本及回收记录。用户/Secretary 可不入群管理，其他 Aexus 职级不授予群内容权限。删除可恢复且影响所有引用同一文件的群消息；原正文、作者、任务和阅读回执保留。版本冲突整批拒绝，恢复不覆盖同名新文件，撤权后不能读取或恢复旧回收记录。原生外部 Bot 文件没有本地删除能力，接口明确拒绝，不借本地工作区假装删除原生数据。

统一文件管理器的新建、文本编辑与重命名仍调用 `conversation.file`，不增加文件权限。文本编辑携带内容 hash；群文件移动可携带 expectedVersion，并维护当前消息与消息回收记录中的附件路径。正文、作者、任务快照和回执保留，成员授权与存储绑定继续在 I/O 时核验。原生 Bot 附件及历史媒体目录不能借共享根目录编辑入口绕过原有边界。

`chat.retry` 仅供用户/Secretary 显式补送原接收人中尚未进入原生轮次的失败投递。保留原消息作者、正文、附件和其他成员回执；重试委派记录实际发起人，执行时再次校验其当前职位、凭据、群成员范围和工作控制权限。已有 taskId、送达/阅读证据或匹配原生上下文的任务不重放。群成员身份不授予普通员工重试其他成员工作的权限。定时任务占用期间允许排队输入，执行和配置修改仍受原预约保护，恢复原生设置后才继续队列。

`chat.reassign` 同样仅供用户/Secretary 显式调用，用于将群消息中某位原接收人（例如失败、中断或仅旁听项）的工作交付转派给同群另一位就绪成员作为正式 `work` 任务，不复制原群消息正文或更改原消息作者。Core 在执行与入队时复核发起者的应用管理权限、目标成员的当前群成员资格与就绪状态，并记录 `reassignedFrom`/`reassignedTo`/`reassignedAt` 审计回执。普通员工不能替他人转派群任务。群聊实时态势条与右侧实时工具预览抽屉严格复用既有只读 `session.transcript`、实时 `session:*` 事件、`session.enqueue`/`session.send` 和 `session.interrupt` 边界，不绕过权限或代签已读。

大结果续读 `api.result` 仅能读取同一身份、凭据和客户端已经收到的原生工具响应快照；每次仍认证当前凭据，不允许跨员工、跨凭据或跨客户端借用引用。结果不增加资源权限，不会重新执行原操作；15 分钟、容量淘汰或 Core 重启后失效。此快照与新闻收藏、持久缓存和共享工作区文件无关。参数预检、紧凑目录及公开 schema 不改变角色或原生写入批准规则。

管理权限属于员工的 `managementRole`，与工作目录、目录标记、群组角色和视图无关。CLI 与 UI 进入相同的 Core 授权入口。完整命令见 [API.md](../../API.md)。

## 群组协作

`chat.details-update`、话题关闭/归档/置顶、消息清理及封禁遵循当前群 Owner/Admin 与应用管理权限。普通成员按独立的 text/media/polls/topics/addMembers/pin 授权执行；颜色和标签不授予权限。投票和表情以真实调用者记录，不能冒充用户；匿名投票不返回原始身份或未揭晓的测验答案。清单编辑保留现有完成者，不等价于 Mission 成功。

邀请只允许已认证员工加入当前本地群，不提供 Core 登录身份或 Aexus 职位。审批、撤销、封禁、创建者当前群权限和 Agent 凭据均在执行时复查。旧的 member-add 也不能绕过封禁。消息作者可移除自己的共享内容，Owner/Admin 可移除任意消息；恢复不重放已接受的工作。保留策略仅清理新消息的公开正文，原文件和恢复记录保留。

内容保护限制应用内转发、跨会话引用、导出、下载和群外复制，CLI 同样执行；不声称限制可信操作系统账号、截图或已进入原生上下文的文本。本地贴纸收藏由用户/Secretary 管理，署名和发送仍走既有上传与群消息流程。完整约定见 [群组协作](../../docs/GROUP_COLLABORATION.md)。

## 四种职位

Secretary 是用户的软件执行助手，拥有全局 **Agent 应用管理权限**。界面可完成的业务操作通过同一 Core API 向 Secretary 开放，包括频道阅读授权、订阅、排序、群组治理、文件、头像、收藏下载、已读、主机、插件、Worker 统一管理和 Plan。无需加入频道或群组；不借用 operator token，不改变真实 Agent 身份、原生引擎执行许可或操作系统身份。API 中的 `operator` 权限分类包含 Secretary，不代表必须冒充用户。

| 能力 | Employee | Manager | Governor | Secretary | 用户 |
| --- | --- | --- | --- | --- | --- |
| 读取全部公开 Core/插件文档 | 允许 | 允许 | 允许 | 允许 | 允许 |
| 管理员工 | 自身 | 全局 Employee | 全局 Employee / Manager 会话 | 全局，包括 Governor；可管理应用及插件 | 全部 |
| 创建、删除 Employee | 不允许 | 全局 | 全局 | 全局 | 全部 |
| 创建、删除 Manager | 不允许 | 不允许 | 全局 | 全局 | 全部 |
| 创建、删除或变更 Governor 职位 | 不允许 | 不允许 | 不允许 | 允许 | 允许 |
| 创建、删除或变更 Secretary 职位 | 不允许 | 不允许 | 不允许 | 不允许 | 仅用户 |
| 群成员、禁言、静音与会话通知 | 取决于群内 Owner/Admin | 同左 | 同左 | 全局，无需加入 | 管理与恢复入口 |
| 频道采集、订阅、阅读授权、排序与个人会话分类 | 不允许 | 不允许 | 不允许 | 全局 | 允许 |
| 发布群聊回复 | 实际成员/管理员范围 | 同左 | 同左 | 无需加入，显式 API，以 Secretary 身份发布 | 允许 |
| 私聊消息：用户输入、历史、文件检索与清理 | 本人 `direct.post` 发布、`direct.history/files/search/storage` 读取本人已发布私聊与 Mac 本机附件；不能代发用户输入、确认已读或调用 `direct.clear` | 同左 | 同左 | 代用户 `direct.send/history/files/search/storage/clear/send-status/acknowledge`；自身发言仅以 Secretary 身份 `direct.post` | 允许 |
| 已读、用户消息编辑、转发、头像、Messages 附件上传与 Core 主机保存 | 不允许；共享文件复制使用 `conversation.download` | 同左 | 同左 | 可代表用户操作，客户端许可仍绑定发起者 | 允许 |
| 签发 Agent 身份凭据 | 不允许 | 不允许 | 不允许 | 不允许冒用其他身份 | 仅用户 |
| 阅读频道新闻 | 逐频道授权 | 同左 | 同左 | 自动访问全部频道 | 允许 |

Governor 仍不能创建、删除、升降级自己或其他 Governor，不能管理 Secretary。任何 Agent 都不能任免 Secretary，包括自己。批量删除员工、角色变更和克隆入口均在副作用前检查；克隆始终为 Employee，不复制管理授权。

职位定义集中于 `src/shared/roles.ts`，包含控制/创建/删除/赋予的目标角色、执行位置与 `appAdministrator`。`userManaged` 仅标记只能由用户任免的最高职位 Secretary；Governor 的生命周期由各角色的目标列表保护。更名、工作目录、群组角色和视图都不会授予职位。旧名为 Secretary 的员工不会自动升级。

Secretary 可在 Message、Mission 中直接管理，使用 Core 主机的本地引擎和集中本地工作区，不能作为云端远程员工创建。Manager/Governor 的员工管理能力保持原有职位规则；插件和云主机内容使用逐项授权，不因职位自动开放全库。

秘书使用自己的普通认证 Core/CLI 管理软件，与 UI 进入相同 dispatcher。`channel.access {id}` 读取授权；写入 `{id,employeeIds,expectedRevision}` 替换阅读人员，只有用户或 Secretary 可调用。普通员工只能发现和读取获授权频道；Secretary 自动访问所有频道。阅读授权不赋予发布、群组办公室或自动任务能力。`messenger.state` 读取用户保存的分类与顺序，`messenger.reorder {scope,order,expectedOrder}` 修改同一持久化列表；并发冲突必须回读。

个人消息头像的 `messenger.profile/profile-image` 向用户和 Secretary 开放；头像不改变真实作者。

Secretaries 的任免和 `auth.agent-token` 身份凭据签发仍由用户掌握。Secretary 保持实际 Agent principal；其显式 `session/chat/channel.acknowledge`、`chat.edit`、转发、客户端文件/媒体和 UI 操作可用，与用户执行同一参数、revision、幂等和发起客户端许可检查。普通查询不会自动标记用户已读，文件只在显式收藏/下载时落盘。原生 Ask/Full access 与 planning 许可仍独立执行。

用户或 Secretary 向员工发送私聊输入使用 `direct.send {employee,text?,images?,files?,mode?,clientMessageId?}`。`mode` 默认为 `enqueue`，也可显式 `send`（立即在现有原生会话派发）或 `steer`（追加到活动轮次，不接受附件）。它以用户身份发布独立的私聊条目并派发/排队工作；`direct.send-status` 用同一 `clientMessageId` 读取接受状态，不重开引擎、不重放工作。`session.send/enqueue` 仍用于原生工作派发，不发布 Messages 私聊条目。员工回复带有当前私聊来源标签的 Message 输入时调用 `direct.post`；原生工作台、CLI 或无私聊/群聊标签的输入默认用原生正文回复，只有用户明确要求跨会话发送时才改变目标，不能对自己调用 `session.send/enqueue` 冒充私聊。同一请求的重试确认仍检查当前权限、员工身份及初始化状态；其他调用者不能用相同编号读取或冒用该确认。发送确认不等于员工已读，不改变阅读回执。转发草稿及状态查询也不能派发工作；放弃转发草稿不取消已发送的消息或任务。

原生会话 `session.send/enqueue/steer` 可携带 `sourceView`（`messages`/`plan`），由发送客户端声明，仅供理解当前消息，不改变真实作者、角色、委派范围、执行主机或群组成员资格。四种角色遵循同一来源协议；未提供来源或普通原生工作台输入不伪造私聊/群聊标签，优先遵循正文，默认原生回复，不读取其他客户端的当前界面，也不沿用历史私聊标签。排队和未变请求重试保留发送时快照；新回执绑定来源，改变来源的同键请求拒绝，旧回执仍可确认且不补造历史。追加消息单独记录来源，不覆盖原始任务来源。原始正文和引用不含应用提示；完整原生会话的 context 保留实际包装。用户 DM 输入经 `direct.send` 发布时固定标记为 Messages 来源。

Core 调度派发明确使用 Mission 来源，不改变原有任务委派或发布权限。员工自己发布的私聊回复与群发言都不能反向唤醒本人；其他合法监听者仍逐次检查事件来源权限。原生对话折叠展示任务输入不改写原文或授权；运行审计仍保留完整事件。

频道个人阅读状态通过 `channel.read-state` 向用户和 Secretary 开放；`channel.acknowledge` 由用户或 Secretary 显式调用，支持 entryIds/all/sourceId/sourceIds，查询不标记。手动点击频道到底部箭头时，可一次标记当前所选来源（或全部来源）的保留未读，包括未加载的历史；搜索/收藏和自动滚动不触发批量已读。员工工作阅读回执与用户阅读状态彼此独立；没有旧记录仍保持未知。

## 使用方法

```sh
# 用户创建最高应用管理秘书；默认放置在统一工作空间 ~/Aexus-bot-workspaces/secretary。
agents card create --title Secretary --management-role secretary --kind worker --json
# 用户或 Secretary 可创建 Governor；可选自定义文件夹或云主机绑定。
agents card create --title Governor --management-role governor --kind worker --model gpt-6-luna --effort low --json
# 用户也可以改变已有员工的职位。
agents card management-role EMPLOYEE_ID governor --json
agents auth whoami --json
agents management roles --json
agents management topology --json
agents api docs
```

Manager / Governor 可使用 Core 集中本地工作区、Core 引擎加 Tunnel 云端工作区（`--host-id` + `--remote-dir`），以及已支持引擎的 Cloud Native Worker。职位选择不会自动改变引擎位置或工作目录，启动恢复保留已授予的职位。Manager 管理全局 Employee，Governor 管理全局 Employee 与 Manager；Plan 继续只允许本人或职级下行。Secretary 保留 Core 本地引擎与本地工作区要求。`kind`、`managementRole` 和 `permissionMode` 分别校验；云端身份通过员工专属反向 CLI 通道认证，不能取得用户控制令牌。

新员工默认使用 Ask，Full access 需要用户明确选择。升级保留原有执行权限，不把已有受限配置自动提升。角色职位与引擎执行权限分别校验；`workspace.*` 和 Work 插件仍使用各自明确的文件范围。云端命令失败不会回退到 Core 本机。

## 旧授权与工作空间迁移

旧版 Team 概念、`group.*`/`team-view.*`/`room.*`/`canvas.*`/`board.*`/`connector.*` 接口与 `management.team` 均已移除；唯一工作空间模式为集中本机目录（默认 `~/Aexus-bot-workspaces/<folder>`，通过 `settings.set --employee-workspaces-root` 配置）或员工自带云主机目录。升级或读取历史 `sessions.json` 时，原 `access.managerTeam` 成员已迁移为独立 Governor 职位，旧 Cloud Team 的 `hostId`/`remoteRoot` 自动继承到该员工自身记录中，不额外调用模型初始化，写入状态时清除旧 Team 残留字段。

`auth.whoami.globalManager` 是根据角色计算出来的兼容投影（`globalByTeam:false`、`managerTeam:null`），统一使用 `card.management-role` 管理职位。

## 连线、委派和调度

`createdBy` 只能由后台写入，始终表示真实创建历史。符合现有职位范围的管理者创建下属后默认有常驻来源线；用户创建的员工也可显式绑定逻辑来源。未绑定或已解绑的员工仍受上述范围内的 Manager / Governor 管理。来源线和显式绑定均不授予权限。`management topology` 返回 createdBy、createdByMe、createdAt 和 allowedActions，并支持 `--creator self|others|operator|unknown|EMPLOYEE_ID`；历史来源缺失时为 null，查询筛选不扩大本来的职位范围。

`management.bind {manager?,employee}` 新增常驻有向来源线；`management.unbind {manager?,employee}` 或 `{id}` 只取消指定的一条，包括默认创建来源线。多个 Manager/Governor 可以指向同一员工，同对端点重复操作幂等，解绑后保存及重启不重生。`createdBy`、职位、操作权限、已有任务、队列、调度、凭据及工作目录均不改变。

Agent 省略 manager 时指向自己作为来源；用户须明确指定。Manager 只能增删自己发出的关系，绑定目标限 Employee；Governor/用户可指定其他合规的管理者来源，但不能借绑定扩大该来源的控制范围。普通 Employee 不可调用。取消自己的既有关系允许清理目标职级变化后已不再可控的旧线；这不会恢复已失去的控制权限。

真实消息/控制请求、回复订阅建立或委派任务开始时记录活动关系。`management.activity` 用 kind=request/task 区分正在通信与正在协作的任务，任务记录有 messageId，结束即清除。查询、发送、订阅、排队、停止和调度都使用稳定员工 ID，不依赖原生引擎的多 Agent 功能。

消息、队列、调度、订阅保存原始发起者；接收者仍使用自己的身份。接受请求、准备执行及异步准备后均复核权限。Governor 降级或凭据撤销后，旧委派失效；重新授予权限不会恢复旧任务。其他用户或管理者的独立任务不受影响。

## 初始化、手册与运行隔离

所有新建 Employee / Manager / Governor / Secretary 都在自己的原生会话完成同一简短隐藏初始化：只读本人真实身份和共享 API 索引，然后简短确认。就绪只依据本人身份和索引工具均成功返回且引擎正常结束；文本写出 OK 不能替代真实读取，多一句隐藏说明也不构成失败。未就绪前不接受正式请求；失败可重试。初始化轮不进入本项目可见历史或已读回执，但保留在原生引擎上下文中；不预加载完整手册、不执行其中示例。

初始化员工仅能调用必要的只读身份与文档入口，不执行写操作或请求工具提权。完整 Core 两视图（Message、Mission，后者包含内置超级笔记本 `notebook.*` 与工作流/排期 `plan.*`/`schedule.*`/`mission.*`）与所有已安装插件 API/schema 统一投影到 `APP_HOME/api-docs`，原生只读文档工具及 `api.docs {document?}` 按文档 ID 读取；远端、隔离环境无需复制手册或放宽文件权限。

所有角色都可读完整公开文档；`api.list/describe --all` 只扩展文档发现，缺省仍过滤当前身份可调用的命令。插件先读 `plugin/<id>/index` 的方法摘要，再按需读 `plugin/<id>/command/<method>` 单条真实 schema，无须为一个操作加载整册。知道命令不等于能执行：Employee / Manager / Governor 的现有控制与写入权限、群成员检查和插件工作区边界不变；频道主动读取见下文。统一路由在原生上下文首次提供，后续消息只携带当前来源、任务和内容；身份或规则版本变化时补发一次更新。身份缓存不授予权限，升降级立即由 Core 校验。公开文档不按角色复制到工作区。

Trusted 保留系统账号的实际文件权限；API 授权不等于对同用户无限制进程的操作系统级防篡改沙箱。Isolated 使用现有外层系统隔离，不支持时拒绝启动。Governor/Secretary 的分级生命周期保护在所有公司管理 API 入口强制执行。

## 已读状态与云主机授权

`session.acknowledge` 只允许用户确认嵌入 Agent 工作台/原生会话中确切的 replyId；Messages 私聊条目的已读由用户或 Secretary 通过 `direct.acknowledge` 按确切 messageId 确认，两者互不清除。任何 Agent 的读取或订阅都不会清除用户未读状态；隐藏窗口也不代用户确认。初始化不产生未读消息。Web 端使用认证用户会话及页面可见性检查；桌面端额外验证原生窗口状态。

Cloud Hosts 按具体主机授权，与直接 host.* API 共用权限：普通员工只看到授权主机与自身绑定的云主机；阅读查看配置/状态，不返回凭据；修改可调整连接并执行远端操作；@root 新增可注册新主机。仅用户/Secretary 可读 SSH 私钥、完整 SSH 配置文件或删除主机，普通修改权不会导出这些文件。原生执行仍受其 OS/工作目录和审批模式约束。

## 人物形象

`avatar.list` / `avatar.get` 对所有员工开放，返回实时启用/归档状态、目录版本和匿名使用数量。`avatar.update` 仅允许用户和 Secretary 启用或归档已注册角色，并即时同步全部界面；不会删除素材或变更员工、引擎、会话和工作目录。创建时省略形象，或仅调用 `card.avatar {id}`，从当前启用目录中随机选择。归档的历史形象保留原 ID，展示对应的已启用可爱版或稳定替代形象。完整契约见 `core/avatars`。

所有职位都可用 `avatar.list` 查询完整可选目录，包括初始化期间。`character`/`avatarStyle` 或 `avatar` 仅选择视觉形象；`profession`（旧字段 `role`）仅描述职业；职级仍由 `managementRole` 控制。Manager 可用 `card.avatar` 修改自己及 Employee，Governor 可在管理范围内修改 Employee 及 Manager；该接口不修改名字、引擎、权限、职位、目录或历史。

## Message 视图

Messages 与原会话复用相同权限、阅读范围和员工身份，但私聊内容来自独立的 Mac 本机已发布账本与附件存储（`APP_HOME/direct/`，与员工分配工作空间 `cwd` 完全解耦）：只有用户/Secretary 显式 `direct.send` 或认证员工显式 `direct.post` 才产生条目。`direct.history`、`direct.files`、`direct.search` 与 `direct.storage` 只读返回已发布的正文、链接、Mac 本机存储文件与磁盘占用，沿用现有 `session.transcript` 可读范围（Agent 可省略 `--employee` 查看自己的私聊，管理范围或用户/Secretary 可查看授权员工）。这些只读查询不返回原生输出、共享输入、包装提示或静默阅读，不发起模型调用，不替用户确认已读。`direct.clear` 仅限用户或 Secretary 调用（支持 `--scope files|all`），只释放 Mac 本机私聊存储空间，绝不修改或删除员工自己的工作空间与原生 Agent 会话记录。`session.inbox` 仍只读返回原生 Agent 公开摘要，不是私聊账本。选择员工后的输入使用 `direct.send`（默认排队），停止、审批和工作区仍走已有原生 Core API；绑定关系和真实权限不变。

未指定 `replyConversation` 时，`direct.send`/`direct.post` 的 `replyTo` 只能指向该员工已发布的私聊条目。Core 在原有权限校验后解析引用，不信任客户端提供的引用正文或作者；其他会话的 ID 不可引用。发送或排队执行时重新校验引用与原发起者权限。引用不会授予原消息作者的权限，不跨员工读取文件，不清除已读状态，也不改写已执行的历史。新消息的发送者来自认证委派，时间来自 Core 实际记录；旧记录缺失的信息保留为未知。

精确选段通过 `replyQuote: {text, offset}` 提交，必须同时指定 `replyTo`。Core 使用与界面一致的公开 Markdown/GFM 文本投影核对内容和位置，不接受伪造、过期、越界或切断 Unicode 代理对的选段。群聊选段沿用原有成员检查；实际发送按 work/awareness 契约共享引用上下文，用户回复可将仍在群内的原 Agent 作者纳入工作对象。仅生成选段或预览引用不启动投递。选段、跳转与高亮不会提升权限，也不会代替真正的已读确认。

用户可显式提供 `replyConversation`，把另一个私聊或群聊的公开消息片段带入当前回复。跨会话分享及 `messenger.reference` 预览只允许用户，Governor 也不能借此跨读或转发。Core 解析来源和作者并保存接受时的引用快照，客户端不能提供内部 `crossReply`。已接受的排队快照不会因个人隐藏状态而改写；派发仍检查原发送者和目标权限。群成员只能读到用户明确分享到群里的片段，不能据引用访问原私聊、凭据或文件。图片不会静默复制；整条含图消息须显式选择文字引用，或通过已有转发流程分享图片。来源跳转与返回只是用户端导航，不修改原消息或真实已读记录。

Message 的右键菜单复用原有 Core 授权；移除悬浮操作条不改变阅读、引用、转发、收藏、编辑和删除边界。用户选择的 @员工 保留在正文位置，`mentions` 仍使用稳定员工 ID；UI 删除该标签时同步移除该已选对象，Core 不根据同名文本自行提升权限或猜测收件人。

## 群聊与共享视图

群成员可读取本群消息、共享上下文并在未禁言时发布。群组 Owner/Admin 管理成员和禁言，Owner 解散群组，用户保留恢复入口；Aexus 职位不授予群内治理或他人私聊权限。

`chat.send`、`chat.post` 投递到发送时的全部当前成员，Agent 作者不接收自己的发文。用户消息的 mentions 与同群回复原作者确定工作对象；未指定对象时全员处理。员工只能向其控制权限内的显式 mentions 分配工作，其余成员接收上下文。`chat.post` 不分配正式工作。

全员在各自原生会话与 FIFO 中阅读。Core 校验凭据和成员资格后记录接收/已读；awareness 表示知悉，work 随后执行任务。公开发言使用明确的 `chat.post` 或讨论工具；原生会话输出只属于员工完整原生会话，不会自动成为私聊或群聊消息。给用户私聊使用 `direct.post`。发言不改变员工控制权限或工作区范围。

用户对员工原生会话、Messages 私聊、群聊和频道的已读按精确 reply/direct message/entry 记录：原生工作台与 Aexus 共用同一 `lastReply` 的精确 `replyId`/`readAt`；Messages 私聊条目使用独立的 `direct.acknowledge`/`readSequence`，与原生 `lastReply` 互不清除。原生工作 turn 中最后一次显式 `chat.post` 到群的 `groupReply` 绑定本轮最终原生 `lastReply`，任一侧已读经同一 Core `session.acknowledge`/`chat.acknowledge` 同步，群读水印覆盖该序号时关联 `lastReply` 同为已读。没有群发布的原生回执只在原生工作台间共通，不会写入 Messages；不同 turn、消息 ID 或群不会仅因文字相同而合并。旧 `replyId` 不清除新回复读态；群先读、turn 稍后结束时新 `lastReply` 继承已读，绑定跨重启保留。关联只同步读态，不向群成员暴露原生正文。Agent 的 `delivery.readAt` 仍是独立工作回执，普通员工不能代用户确认，用户或 Secretary 可显式调用 API。用户仅可编辑本人发布的消息。删除群组保留可恢复历史、员工、工作区及独立调度。接口参数见 [API.md](../../API.md)。

## Plan 与自主排期

所有 Employee / Manager / Governor / Secretary 都可通过 schedule.create 为自己排期，self 只能解析成认证员工自己的稳定 ID。各职位都可创建、读取、修改、暂停恢复或删除自己及可管理目标的一次/重复/事件任务，不论记录由谁创建。Manager 的范围是本人和 Employee；Governor 是本人和全局 Employee/Manager，不能管理另一 Governor 或 Secretary；Secretary 是本人和所有合法员工，包括同级其他 Secretary。修改按当前目标权限判定，不按 createdBy 作者；变更目标须同时可管理原目标和新目标，createdBy 保持原始审计。群组、视图、标签和备注不扩权。自我排期使用后台专用的自目标委派，不开放普通 Employee 的他人会话发送权限。撤权后旧自动授权保持停用；合法调用者显式 update/resume 才重新授权，manual run/signal trigger 使用当前调用者的本次授权，不能借用原作者凭据，manual run 也不会重新启用旧自动委派。后台到期运行复核保存的授权，执行与异步准备后再次复核凭据和目标权限。缺失员工的孤儿记录仅用户或 Secretary 可维护元数据，不能执行。

Plan 的十种数据库视图（Table / Board / Timeline / Calendar / Planner / List / Gallery / Chart / Feed / Form）共享 schedules.json；status、nextAt、occurrences 由 Core 计算，不能伪造。保存的数据库视图保留创建者身份，用户和 Secretary 可管理全部，其他员工仅能编辑自己创建的视图；删除视图保留排期。定时器不会关闭或打断已有人工任务，也不会唤醒休眠主机。完整 API 见 PLAN.md 与 schedule.schema。

`plan.timeline/analytics/feed` 只投影现有调度权限允许的记录，不绕过角色范围。durationMinutes 仅为预计时长，不授予并发执行或超时豁免。Form 和时间线改期使用 schedule.create/update；Feed 读取不清除私聊未读。历史聚合中的 priority 来自当前仍存在的关联对象；缺失信息明确标为未知。

## 用户的 Messages 整理状态

`messenger.state/conversation/message/draft/search` 仅用户与 Secretary 可用；Employee、Manager 和 Governor 均不能读取或修改用户草稿、收藏、表情标记或会话整理。数据独立保存在 `messenger.json`。置顶、归档、个人未读提醒、隐藏和搜索不改变成员身份、管理权限、任务执行、原生上下文或真实已读回执。群聊权限仍由既有成员和调用者身份检查；`chat.history --around` 不扩大读取范围。
`messenger.draft --scope work` 仅用于已有员工在 Message 嵌入工作台中的原生工作草稿，与私聊草稿隔离，不扩展读取、派发或工作目录权限。界面切换和正常退出前会保存草稿；附件传输中及尚未保存的排期、尚未应用的员工默认配置会保留原页面并给出明确操作。


Message attachment uploads, file forwarding and explicit Core-host save are user/Secretary
operations; employees use the authenticated APIs below. Group membership grants
`chat.file` reads of explicitly published group attachment paths, never unpublished
upload staging, another group's files, or a private employee workspace. Agents cannot
publish arbitrary group file paths. Group/channel attachment delivery sends one text-only file notice together with the
user's original text. It does not copy bytes or private-chat attachments automatically.
In a group, every current member has equal conversation.file rights plus conversation.upload
over shared content at the root and inside retained shared subdirectories. Channel members use conversation.file,
and an Agent member may edit only its own named subfolder; conversation.upload is group-only. The user and Secretary administer both without
joining; named member directories and host metadata stay protected. Members may also use
conversation.copy to explicitly copy originals into any shared destination they may write,
or into their unchanged personal Workspace, never another employee's private workspace.
Current membership and delegation are rechecked before enqueueing. A file upload, preview, search or download does not start inference. Public group
posts notify recipients through the bounded awareness lifecycle; they do not assign
formal work. Silent acknowledgments create no further delivery.

`messenger.gallery` 仅用户可用，沿用可见员工和群聊的公开历史读取范围。返回分页图片引用，不读取图片字节、不运行任务、不标记已读，也不包含推理或工具私有内容。游标只定位已存在的消息与图片，不授予访问其他会话或工作区的权限。后续图片读取仍分别经过原有 workspace.image / chat.file 授权。

音视频预览的 media-open/info/read/close 仅用户可用，许可绑定创建它的客户端；Web Cookie 播放还绑定登录会话。每次读取重新校验原工作区与文件版本，不会随配置变化切换到另一个主机或文件。代理不能获得媒体许可；现有 chat.file 的群成员公开附件读取规则不变。播放不触发推理、消息或已读确认。退出登录撤销活动流，播放器释放许可后不再提供字节。


## 群组与频道共享工作区

`conversation.workspace/workspaces/file/copy/transfer` 使用真实群组/频道身份。群组每个当前成员对共享文件具有相同的读、创建、上传、编辑、删除权限；Owner/Admin 不增加文件权限。用户与 Secretary 无需加入即可管理。员工只拥有各自个人分配的执行 workspace；`workspace.catalog` 仅返回该位置，加群不创建个人目录、不改变 cwd 或执行主机。群共享目录是内容存放位置，不是员工工作区；旧成员目录与已有文件原地保留，按普通共享内容处理，移除成员立即撤销 API 访问。

群组创建时只有用户/Secretary 可以选择 `storage` 的本地绝对目录或已登记 `hostId` 的云端目录，支持新建独立名称的目录或绑定已有目录。普通员工创建群组仅使用默认托管目录。群文件成员权限委派到选定目录，不授予任意 SSH 命令、主机凭据或更改执行位置的权限；每次 I/O 及异步结果返回后复核成员和绑定。路径越界、软链接、过期版本与覆盖限制在本地/云端一致。群文件仍引用的主机不能被删除。

`conversation.files` 汇总真实共享文件、图片、已完成上传及消息引用。没有消息的文件不伪造作者或 messageId。图片/PDF 缩略预览沿用现有资产预览边界；`conversation.file-open` 仅用户/Secretary 可调用，核验当前文件版本后通过内置 Study Reader（`reader.*`）直接进入 Library 精读工作台阅读 PDF；云端原件仅按需生成临时预览/阅读缓存，关闭阅读会话后释放缓存原件，不镜像整个群目录或扩大普通员工权限。Reader 的 `.margin-reader` 元数据与 `.agents-company`、传输暂存路径均受保护。频道保留旧布局写入限制，不新增成员工作区。所有操作都不授予对他人员工私有个人 workspace 的写权限。

`Archived chats` 统一显示已归档的员工、群组和频道；Restore 继续调用 `messenger.conversation {patch:{archived:false}}`，不改变历史、未读回执、成员身份或工作区。

## 自建混合会话分类

All 右侧固定显示外包、私聊、群组、频道四个类别筛选；不在 All 列表内插入分段标题。`messenger.state.categories` 投影四个 `type:*` 固定筛选与自建 `mf_*` 分类，原 `folders` 仅包含自建记录。`messenger.directory {folder:ID}` 查询一个类别，不指定类别表示 All；界面同一时间只选中一个类别，重复点击仍保持选中，All 不恢复历史类别；归档标记仅影响 All 的展示；进入固定或自建类别仍显示其中的已归档会话，类别内不提供归档/恢复入口。固定筛选不创建或复制消息、不自动写入用户自建分类。用户与 Secretary 可用既有 `messenger.reorder` 调整类别栏（scope=categories），也可用固定类别 ID 作为 scope 整理该列表。固定类型不可删改，自建类别权限和 revision 规则不变。

`messenger.folder-save/delete` 允许用户或 Secretary 调用，默认 API 发现对二者列出；与其他个人整理操作共用 `messenger.json`。分类只保存已验证的私聊、群聊、频道引用；同一会话可以加入多个分类。每个分类有独立 revision，同名及相同成员重试保持幂等；并发修改同一分类时显式 expectedRevision 冲突拒绝。无关草稿写入不会造成分类冲突。删除分类保留全部会话、消息、草稿、置顶、收藏和归档；固定 All 没有可编辑或删除的分类记录。

频道会话可使用相同的个人置顶、收藏夹、归档和未读提醒；这些仍只影响用户整理状态。新闻文章收藏始终属于频道 Core 中的稳定 postId，不复制到随作者路由变化的 messenger key。`messenger.search` 以同一用户权限合并仍保留的新闻，外部作者不冒充 operator 或 agent。新闻可作为用户明确选择的引用或转发来源；目标仍为已有私聊或群聊，图片复制继续使用原有认证文件传输。频道讨论支持文字、图片、文件、mentions 和同频道 replyTo 草稿。用户附件保存在频道共享根目录；员工仅收到原文与文件清单，不自动收到私聊附件。

`view.open messages --channel` 与返回导航仅选择展示对象，不能签发采集凭据、调用模型或确认其他会话已读。新闻图片读取和下载仍检查文章在当前频道的真实归属；收藏后移动来源不会授予对旧频道路径的继续读取权限。

## 独立新闻频道与采集凭据

频道为纯只读资讯流，没有员工成员、Owner/Admin、讨论、@派工、禁言、群通知或按帖数自动任务。群聊的成员、职位、通知和工作区权限保持独立。

所有已初始化的 Employee、Manager、Governor、Secretary 都可用自己的凭据调用 `channel.list/get` 发现频道，并使用 `channel.fetch-text`、`channel.fetch-images`、`channel.search` 主动读取未收藏新闻；无需加入频道。条数 `limit` 默认20、范围1–100，通过返回的 `nextCursor` 分页；可指定 `sourceId`，搜索要求 `query`，可选 `images:true`。只文本接口不加载图片字节；图文接口返回真实图片内容块，CLI/HTTP 为 base64。正文不截断，不含用户收藏偏好或本机文件路径。正文每页2 MiB、图片32张/8 MiB边界通过续页处理；超大的单条明确报错。

这些查询不调用模型、不派工、不下载外刊原件、不修改用户已读或收藏。用户已明确允许员工主动获取频道资讯，返回内容可以进入该员工原生上下文和历史；该操作不在本机创建频道正文缓存。普通频道浏览仍只用内存。`channel.save/download/export/file-download`、`messenger.message/state` 和 UI 正文/DOM/截图保持用户与 Secretary（应用管理者）能力，普通员工不能冒用用户身份。`channel.download` 将频道帖子正文 Markdown、已发布原图与云端附件原子保存到对应频道共享目录（Library 中 `Chats & Channels` 下的 `channel:<channelId>`），不覆盖已有同名文件。

频道消息发送/回复、员工发布引擎、`channel.update.adminIds`、频道成员/职位/禁言/通知写入、按帖数规则写入均拒绝。旧记录和文件保留；旧启用计数规则暂停，新新闻不自动进入员工原生队列。群聊功能不受影响。

采集服务、订阅、频道名称/头像/连接参数仍由用户或 Secretary 管理。普通员工的 `channel.list/get` 不返回服务器地址或采集凭据 ID。外部采集服务使用独立 source-scoped capability，不获得 operator 身份或控制令牌；专属入口只允许已配置采集、头像和受限存储交换操作，逐次核对凭据及来源范围。不能修改订阅、路由、用户收藏、Core 设置或调用其他 API。令牌仅签发时返回一次明文，SQLite 只存哈希。服务自己的 cookies、TG session 和平台凭据留在原主机。

## 每个主视图的外观

`settings.set` 沿用既有全局管理能力，Secretary 也可代用户配置。`viewAppearance.messages/plan` 分别保存配色与自定义颜色，局部修改在 Core 合并，不会覆盖未提供的其他视图；非法视图、字段或颜色整次拒绝。旧 `theme/themeColor` 仅映射 Messages。`settings.set --employee-workspaces-root` 配置所有新建本地员工的集中工作空间根目录（留空使用 `~/Aexus-bot-workspaces`）。界面语言与页面缩放继续共用，外观不改变员工、原生会话、工作区、计划权限或群消息/新闻数据。设置导航与颜色预览不运行计划任务。

`settings.set {messageWallpaper:{pattern,layout,density,opacity}}` 复用既有设置权限和偏好存储。它只调整 Messages 装饰：五组原创小图案、整齐/散落布局、密度和浓淡；局部修改保留其他字段，非法输入整次拒绝。预览、改变花纹和恢复默认都不读取或修改消息、任务、已读、成员或凭据。Message 与 Mission 配色和权限保持独立。

### Message 拖动排序

`messenger.reorder` 允许用户或 Secretary 整理 category 与混合会话顺序，沿用个人 Messenger 状态和既有授权。Core 验证 scope、当前会话/分类引用及分类成员；每个 scope 可独立比较 expectedOrder，避免覆盖其他窗口。拖动只保存位置，不读取历史、标记已读、触发员工或改变群组/频道权限。置顶会话始终排在普通会话前，手动顺序只作用于各自分组内部，不修改置顶/收藏/归档标记；恢复自动排序只删除指定 scope 的位置记录。

## Plan 调度的独立下行边界

所有四种角色具有 Plan 自我排期能力。Manager 管理本人和全局 Employee，Governor 管理本人和全局 Employee/Manager 的排期；Secretary 代表用户全局管理合法员工排期，包括其他 Secretary。执行时仍验证目标、委派、初始化、原生许可及引擎位置，不能恢复已删除员工。

调度元数据和视图不授予角色权限。Core 在创建、修改、预览、触发、恢复、执行及异步准备后校验目标和原始委派。旧同级调度在恢复时停用，保留历史和稳定 ID。`action.channelId` 要求目标仍是该员工引擎频道的发布者；`channel.posted` 与 `news.arrived` 事件同时要求目标及调度发起者对引用的频道/订阅源持有当前 `channel.access` 阅读权限（全局 `news.arrived` 规则在每次投递与排空前逐帖复核当前频道读取授权，绝不越权泄露未授权频道内容，并在唤醒时仅为该批已授权触发帖授予内存级临时阅读快照，不写入永久收藏）。`channel.access` 变更后立即执行 `reconcileSchedules()` 停用失效委派。Collector 凭据无权调用任何 Plan 调度 API。

所有角色通过本人身份说明获得统一指引：员工自动任务应调用 Core Mission API，读取返回 ID 并核对规则；不要用临时 sleep、cron、第二套调度器或插件文档提醒代替。此行为指引与 API 授权共同工作，不宣称给共享系统账号上的任意 shell 进程提供额外操作系统沙箱。


## 跨视图员工资料

`card.profile {id,offset?,limit?}` 复用 employee.read 目标授权，只读返回 Aexus 身份、可见群组/频道中的真实成员身份、稳定工作目录和分页 Plan 摘要。管理员可读员工不等于能读其未加入的群聊；普通 Agent 的会话身份投影按本人成员关系过滤；用户与 Secretary 可全局查看和管理。资料不返回提示词、凭据或私聊正文，不创建目录、不启动引擎、不改变本人已读。异步读排期之后重新核对权限与成员关系。初始化状态不妨碍只读查看身份，仍不能以此启动正式任务。

员工资料中管理职位与编码引擎只读；原有独立任免接口继续按职位能力矩阵授权。更换角色仅在显式展开后使用原外观编辑流程。员工资料仅展示个人分配的执行 workspace（以及嵌入原生对话的 Mac 本机私聊存储管理入口）；群文件统一从 Message 的共享文件入口管理。群组 Agent 成员可读写全部共享内容，Secretary 无需加入即可维护。旧目录和文件原地保留；频道的旧布局限制与现有标识保持兼容，不新建额外员工工作区。

## 云端角色与编码引擎凭据

Manager/Governor 的控制、创建、身份、反向 CLI 和重启恢复均按职级与实际授权校验，云端位置不再一律拒绝。已有员工的 ID、主机、工作目录、原生历史和引擎不迁移。撤销凭据和职位变化继续立即影响 Core 权限。

Cline/Pi 在 Work 插件目录中使用本人插件授权与专属运行目录；不能借新引擎选择访问其他员工或用户的插件数据。API Key/服务地址按编码引擎独立保存，学校兼容服务和 Claude 的个人服务互不继承。此配置隔离不改变 Trusted 系统账号本身的文件权限。

## Secretary 的 Plan 记录管理与统一 API 工具

Secretary 可查询全部 Plan 排期与保留的执行记录，包含目标员工已删除的任务；这类任务的原 ID、引擎和时间规则仍可读取，已无法确认的旧名字/职位返回 null。秘书可清理、暂停、维护停用记录，或把完整 action 改派到当前有权排期的目标。记录读取和清理不授予执行权限；Secretary 也可管理其他在职 Secretary 的合法排期。用户保存的 Plan 数据库视图可由秘书通过原 plan.view-* 管理。

统一原生 agents_company_api 使用启动时绑定的员工凭据，进入 UI/CLI 同一 Core 分发器，不接受调用者自行提交身份、委派或用户 token。查询无需额外批准；`direct.post` 是对用户的通信而非工作区写入，正常原生工作轮次在 Plan/Ask/dontAsk 模式可直接发布，不需要文件写入批准；其他写入仍遵循引擎的 Ask/Full access，原生 planning 模式只读。初始化和静默阅读不开放通用操作，也不能发布。批准后再检查当前任务和有效权限。该工具不扩大当前员工、成员文件或宿主的操作系统权限。

私聊用户输入、历史与已读，以及用户消息编辑、引用/转发、上传下载及文件管理均可由 Secretary 代表用户使用原 API 操作，保留真实作者和客户端许可；Secretary 不能冒充其他员工作为私聊发布者。仅 Secretary 任免、Agent 身份签发保持用户控制；Worker 的直属归属与原生上下文不变，用户与 Secretary 可统一管理。


## 自定义分类与社交元素

`messenger.social`、规则分类和 source:ID 列表偏好沿用用户/Secretary 的应用管理授权。普通员工不能查询或改动用户分类；社交元素不创建新频道、身份或执行权限。`channel.acknowledge --all --source` 由用户或 Secretary 显式调用，按当前父频道校验并只确认该来源的保留文章，不修改其他作者或私聊/群组回执。分类 include/excluded 只过滤列表，删除分类不删除原消息或订阅。

## 云端文档与频道存储

外部频道 fileStorage 由用户或 Secretary 显式绑定既有 Cloud Hosts hostId 和云端内容寻址媒体目录。采集器只能提交本来源文件名、MIME、大小、SHA-256 和缩略图等元数据；不能指定任意主机路径、取得用户凭据或自动写入 Mac。channel.file-download 可由用户或 Secretary 显式调用，复用现有 SSH 传输与频道 conversation.workspace。每次远端读取核对当前帖子、路由和绑定，提交前校验大小与 SHA-256；同名用户文件保留。channel.file-status 只查询进度，不能开始传输。员工取用已发布附件走 `conversation.download`，默认落入本人 Aexus 执行工作区；用户或 Secretary 可用 `conversation.download-local` 保存到明确选择的 Mac/Core 主机绝对路径，默认拒绝覆盖已有文件。远端源和目标在员工执行主机上分块流式处理，不在渲染器构造整文件 Blob。

所有平台均使用容量策略，不按一周自动清理；外刊只在用户点击后取回并保留请求缓存。本地已下载件遵循已有共享原件/成员工作区权限，不因云端过期、帖子删除或服务重启删除。

## 全部会话目录

`messenger.directory` 沿用用户/Secretary的应用管理权限，只读查询当前员工、群组、父频道及平台来源元数据，可按类型、分类、搜索、归档和分页过滤；不读取私聊正文、启动引擎或标记已读。普通员工仍通过原 `chat.list` 仅看到自己加入的群组，不因目录功能扩大权限。动态分类由显式include规则决定，不按名字自动改写用户手选名单。

## Conversation notices are separate from Plan

Current group conversation offices (Owner/Admin/Member) are independent of Aexus managementRole and grant no extra file authority. Ordinary employees need actual conversation Owner/Admin to moderate; the user and Secretary administer all groups without joining, while retaining the actual caller identity. `conversation.notice-*` posts saved text through an independent Core timer/storage without running an Agent or entering Plan. Plan `schedule.*` retains its own employee scheduling contracts. Channel post-count workflows are retired; employees explicitly use channel.fetch-text, channel.fetch-images or channel.search.

`conversation.entry/download/download-status` provides full stored published content and a verified copy into the caller's own Aexus execution workspace by default (or its explicit company workspace ID), never a peer's private workspace. `conversation.download-local` is limited to the user or Secretary and writes to an explicitly chosen absolute Mac/Core-host path, refusing an existing file unless overwrite is explicit. Group members may then edit the personal copy and use `conversation.upload` to create (never overwrite) or update a shared file with `expectedVersion`; group files are limited to 2 GiB and message images to 10 MiB. Uploading never publishes a message: use explicit `chat.post` with `@workspace/…` paths. Receipts are durable, deduplicate identical retries, and an interrupted request is not replayed after restart. See [MESSAGE_COLLABORATION.md](../../docs/MESSAGE_COLLABORATION.md) for these separate contracts. See [CONVERSATION_CONTROLS.md](../../docs/CONVERSATION_CONTROLS.md) for the current, detailed boundary.

## Asset center

`assets.tree`, `assets.children`, `assets.search`, `assets.locate`, `assets.file` and `assets.naming`
are available to the user and Secretary. File operations reuse current workspace/conversation boundaries;
index metadata does not grant file authority. Published files are read-only.
Employees cannot mutate conversation originals or peer folders, or use an asset
reference to bypass those restrictions. Directory migration requires a current
preview and rejects busy affected employees and active transfers.

`workspace.reveal` is available to the user and Secretary and resolves the same file scopes as transfers.
It reveals local Core-host paths only after scope and symlink validation. Remote
and Web requests cannot open a Core path in the client's file manager. Revealing
fixed roots or published attachments grants no write or rename permission;
existing file reading grants and assigned personal-workspace boundaries remain enforced. Downloads
continue through the existing authenticated transfer/channel operations.
`assetDrawerWidth` uses existing `settings.set` authority and only affects display.

## 原生 Worker

Message 中嵌入的 Agent 原生工作台与直连对话共用同一个员工会话：工作台输入使用 `session.*` 原生工作会话，不自动调用私聊或群聊发布 API。打开 Message 不启动全部引擎。用户与 Secretary 可在 `worker.create` 不指定 employee、指定已有本地 cwd，创建独立 Worker；这些 Worker 仅由用户或 Secretary 管理。Secretary 同时省略 employee 和 cwd 时保留创建自身直属 Worker 的兼容用法。员工省略 employee 仍归自己直属管理，不能控制独立 Worker。引擎原生配置、工作文件、认证与历史不变。

`worker.*` 向四种员工职位开放，按 Worker 的直属创建者校验，不继承跨员工管理权。用户可统一管理；员工仅能列出、创建和控制自己直属的 Worker。Worker 无 Aexus principal、令牌和初始化上下文，不能调用 Core。普通 `terminal.*` 不暴露或控制 Worker 原生会话，必须通过 `worker.*` 重新检查所有权。 `worker.draft` 沿用相同所有权，不派发任务；条件写入避免旧响应清空更新的草稿。创建重试键属于真实调用者，不跨身份复用。Worker GUI 使用结构化会话；旧终端输入/尺寸接口明确拒绝，不能绕过所有权检查。工作目录与执行主机受直属员工现有边界限制；不支持的严格隔离或执行目标明确拒绝，不能回退或提升权限。

## 订阅同步回执

`channel.subscription-status` 由用户或 Secretary 读取。`channel.collector-ack` 仅接受经过专属入口认证的采集器凭据，由服务端实际应用配置后发送；不能通过普通 Core 用户或员工请求伪造。回执绑定认证出的采集器，不能指定其他采集器，不能确认尚未下发的未来版本。新增回执不扩展采集器的其他权限，不涉及用户阅读状态。

## 频道内存与服务器存储约束

当前频道内容策略：Mac 未收藏的频道正文、
讨论、作者头像、图片及频道草稿只在内存中处理。用户明确收藏或下载才
写入本机；订阅、身份、已读 ID、视图偏好仍持久保存。Linux 各平台按 1 TB 容量保留，收藏和按需下载的文件缓存受到保护。迁移须逐项校验服务器正文和图片
哈希后才清除旧本机副本；不修改私聊、群聊、原生会话或认证历史。

原生员工会话有自己的持久历史，因此不自动投递频道内容。
用户授权的主动 `channel.fetch-text/fetch-images/search` 无须先收藏，返回内容可进入原生历史。
通过用户界面引用、转发仍要求先收藏；频道工作讨论已关闭。`channel.save/download/export`、
`messenger.message/state` 和 UI 正文/DOM/截图仅用户可用，Agent 不能替用户收藏或读取界面以绕过限制。

`channel.storage` 绑定已有 SSH 主机、根目录及一个 all-sources 采集器。
仅用户可修改。专属入口的 `channel.storage-exchange/result` 只接受此
凭据，只服务 Core 已发出且绑定当前采集器的请求；不授予用户、员工或
任意终端执行权限。普通 Core 身份、其他采集器及撤销凭据均不能完成
请求。文档元数据不触发文件读取；仅用户点击下载才在 Linux 获取原件、
校验并经既有 SSH 传输至 Mac，随后复用已下载的服务器缓存。

配置的 all-source 归档采集器可使用 `channel.media-register` 登记服务器已有原图；Core 仍校验来源及媒体身份，服务器校验 SHA-256、大小及图片格式。该接口不接收任意主机或路径，不对普通 operator/Agent 或其他采集凭据开放。浏览缩略图不会授予原图或文件的跨频道权限。

`channel.aggregate` 仅用户可调用：合并相同采集凭据的空平台包装频道，保留来源、文章、收藏和已读标识，并为旧频道建立兼容别名；不会移动或复制正文、媒体、凭据或工作文件。存在独立成员、讨论、计数规则或不同发布凭据时，在写入前拒绝。来源筛选仍调用既有 sourceId 查询，不授予跨频道原图或文件权限。

## 集中工作空间与插件授权

不存在 Team 实体或按团队分配工作空间的机制：员工统一在 Message 中创建，本地员工默认以员工名命名文件夹集中存放在统一工作空间根目录（默认 `~/Aexus-bot-workspaces/<folder>`，可通过 `settings.set --employee-workspaces-root` 配置，创建时亦可用 `--folder-name` 自定义）；云端员工直接在 `card.create` 中指定 `--host-id` 与 `--remote-dir`。插件与工作空间相互独立：旧 Work 目录、数据、员工身份与历史保留兼容；新插件权限通过 `plugin.access` 按员工、具体内容与阅读/修改/新增授权，Secretary 默认全部权限。

## 已发布私聊与显式群发

原生 Agent 的普通正文、思考和工具过程只属于该员工的原生完整会话，任务来自群聊时也一样；它们从不会自动成为 Messages 私聊或群聊消息。给用户发私聊必须显式调用 `direct.post`（可用 text、images、files；每个 `clientMessageId` 对应一条消息，不同 ID 可连续发送多段文字、图片或文件）。不要用 `session.send/enqueue` 给自己创建任务来回复。用户在群里要求私聊时调用 `direct.post`；只有显式 `chat.post` 或 `agents_company_discussion_post` 才发布群消息，`direct.post` 不派发工作、不触发其他 Agent、也不群发。群内点名/回复选择工作对象，其他成员及员工报告的接收者只静默阅读；阅读协议没有工具，不派生自动互答。静默阅读不是私聊发言。普通输出、JSON、工具结果和完成事件都不自动转发私聊或群聊。群发仍检查真实成员、禁言、凭据和幂等请求。

Messages 私聊是独立已发布账本，只显示显式 `direct.send`/`direct.post` 产生的正文、图片和文件；Agent 完整原生历史保留原生文本、思考、工具和共享输入，并为新捕获的工作/阅读输入显示 `[群名]` 或 `[Private · 姓名]` 来源及完整 Aexus 包装提示，旧历史缺失的包装不补造。每条消息最多 16 个附件；本机发送副本在源文件修改或删除后仍保留，远端媒体留在原执行主机并逐次校验版本与工作区/主机绑定，不静默下载到 Mac。工作期间持续显示头像动作和三点提示，完成、中断或失败后结束。原生最终答复属于原生会话，不自动写入 Messages；仅当该原生 turn 最后一次显式 `chat.post` 的群消息通过 `groupReply` 绑定本轮最终 `lastReply` 时，群读水印才同步这份已关联原生回执。Messages 私聊未读由 `direct.acknowledge` 管理，与原生/群已读互不清除；关联只同步原生读态，不向群成员暴露原生正文。

## 原生引擎服务来源

`engine.providers` 对用户和 Secretary 返回完整原生服务/路由及已保存配置，普通员工不得读取；仅提供地址、模型、来源和密钥指纹，不返回明文 Key。默认继承各引擎自己的 CLI/VS Code 原生配置，不跨引擎借用凭据。员工运行目录仅复制连接配置，原生历史、权限和任务上下文仍独立。配置变化在新进程/会话读取，不打断运行中的工作。显式 API 独立覆盖须如实标记不一致；inheritNative:true 恢复共享且不删除旧加密凭据。


## 频道阅读授权与 Secretary 全局操作

`channel.access` 的无 employeeIds 查询不需要写入批准，设置人员必须携带当前 revision。授权与撤销在发现、文本、图片和搜索接口中立即重查；分页及远端异步读取结束后再次校验。旧频道别名归一到同一授权记录，人员变更不重发旧消息、不创建员工任务。Secretary 不需要任何逐频道授权。


## 资料库、精读工作台与云主机授权

`library.overview` 与 `library.search` 默认仅限用户与 Secretary（应用管理者）访问，用于全局查看七个存储域（员工集中工作区、Mac 本机独立私聊存储、群聊/频道、Study Reader 文献库、Mission 超级笔记与导出、公共共享空间、Cloud Hosts）与跨库检索。

原 `margin-reader` 精读与 `cloud-hosts` 云主机插件已完整融入 Core 与 **Library** 主视图，不再作为独立外部插件加载：

- **Study Reader (`reader.*`)**：按具体文献（`document:ID`）与学习集/脑图（`study:ID`）或顶层新增 `@root` 在 `~/AgentsCompany/library-reader-access.json` 分别授予员工阅读（`read`）、修改（`write`）与新增（`create`）权限（自动迁移历史 `plugin-access.json` 中的 `margin-reader` 授权，并以无损备份迁移旧 `margin-reader-workspace/default` 至 `~/AgentsCompany/library-reader`）。`reader.access` / `reader.open` / `reader.close` 仅用户与 Secretary 可调用；普通员工通过 `reader.resources` 发现已授权项后调用 `reader.call`；学习集不自动开放未授权原文。
- **Cloud Hosts (`host.*` 含 `host.resources` / `host.access` / `host.files`)**：按具体主机 `host:ID` 与 `@root` 在 `~/AgentsCompany/host-access.json` 授权（自动迁移历史 `plugin-access.json` 中的 `cloud-hosts` 授权）。普通员工只看到获授权主机与自身绑定主机；阅读可查看主机配置、状态与远端 SFTP 只读文件浏览，不返回明文密码或私钥；修改可执行远端管理命令/SFTP 写入并修改基础连接；删除主机与 `host.access`、读取明文凭据私钥仍受严格分级保护。

外部扩展插件独立打开。用户或 Secretary 在扩展插件窗口选择页面或资源并设置阅读、修改、新增权限；`plugin.resources` 与 `plugin.access` 继续校验版本 `expectedRevision`，员工不能自行授权或越权。Mission 超级笔记本（`notebook.*`）同样按具体页面与数据库授予员工阅读、修改、新增权限，全局系统配置、备份和全库导出仍只由用户/Secretary 管理。查询读取不改变员工原生会话、引擎或工作目录。

## 外部 Worker 与监控程序

Private 默认收录员工私聊、Grok／Dot Bot 与 Grok 原生群组；这只是分类投影，不改原生群组身份、成员、消息协议或授权。

完整原生目录与原生管理（`bot.catalog/profile/connect/configure/members/native-create/control/native-delete`）仅用户与 Secretary 可调用。普通员工的 `bot.access` 只授予既有会话的消息与文件能力，不授予账户目录或管理权。原生对象还要检查平台所有者/管理权限，不由 Aexus 身份替代。原生群组成员使用原生 Bot ID，与 Aexus 员工授权独立。

未知操作结果的核验继续绑定原调用主体、原生账户、请求 ID 与参数指纹；只读取并核验已知原生身份，不重新派发创建或删除。删除回执仅保留归档所需的原生身份字段，不存放凭据。确认变更后的目录同步失败不会扩大权限，也不会触发另一次原生写入。

目录缓存按原生账户隔离；变更前后核验当前账户与调用主体。设置/成员写入检查版本并读回结果。创建与破坏性控制使用持久请求身份，未知结果不会自动重放。原生删除要求准确 ID 确认，核验原生目录不存在后归档 Aexus 连接，不删除员工工作区。`bot.delete` 仍只撤销本地接入，显式恢复不恢复旧员工授权。

Mac 原生执行组件由 Core 为已经接入的提供方自动启动，沿用官方登录、机器标识和既有本机执行权限。只调用已安装运行时，不自动打开官方窗口、不修改权限上限、不提供 Core token 或 Aexus 角色。bot.localComputer 仅向原有会话可读主体投影非敏感连接状态；它不授予新的员工或云端主机权限。已有官方进程不被终止，退出仅关闭 Aexus 自己启动且仍由它监督的进程；删除最后一个同提供方会话会停止这一接入。模型用量限制与 Mac 连接分开处理，不更改付费设置。

Grok 用量检查仅查询原生账户可用额度，不写入账单、套餐或按量付费设置。已获会话权限的员工可通过 `bot.list` 和发送回执读取该会话的运行问题及重置时间；不返回账户付款资料、用量明细或原生错误中的个人账户链接。

Dot/Grok 不是 Aexus 员工，不获取 Core token、管理角色或本项目的系统上下文。bot.access 按会话授权员工显式调用同一 direct/chat/conversation API；Secretary 自动可用。bot.create/group-create/sync/access 由用户/Secretary 管理，外部 Bot 自身不可调用。本地和云端员工的资源权限相同，文件默认下载到本人的 员工执行主机。程序监控使用所属员工的主机与工作区，没有 Core 身份；普通员工仅管理自己的监控，Secretary 全局管理。事件来源权限同时检查计划创建者和执行员工，撤销后待处理任务不再执行。详见 docs/BOT_WORKERS.md、docs/EVENT_TASKS.md。


用户明确选择 Dot 固定使用 OpenAI 原生蓝色电脑 Codey 动画。bot.appearance 返回只读原生形象信息（editable:false），其他角色覆盖请求明确拒绝；不改外部 Worker 提示词、身份、权限、文件授权或原生账号资料。Dot 展示不依赖员工角色库的启用状态。Grok 保持原生 shape/color 与动画。



`bot.update/delete/restore` 仅向用户和 Secretary 开放。移除只删除 Aexus 接入与本地授权，不删除原生 Bot；普通同步不会重新接入。`bot.list --include-removed` 也仅限应用管理员。恢复时核对原生身份，恢复历史和外观但不恢复员工授权。员工条目删除复用 `card.remove` 的职位和文件删除边界，在 Agents 和 Message 中移除同一身份。


## DeepSeek Harness 原生权限

`deepseek` 使用 Core 本地的官方 Harness ACP 引擎。权限、角色和插件授权仍由同一 Core dispatcher 检查，不因引擎、显示名或群组而改变。只读、工作区写入、完全访问分别映射原生权限预设；空闲时切换权限会保留原生会话身份，并通过原生权限服务同步实际状态，不能只改界面值或依赖重启。初始化、私有上下文阅读和应用 API 写入仍执行现有检查。

公司员工的原生会话与存储分开保存，禁用原生子 Agent、独立 Goal 续跑与 workflow 委派，使用 Core 的授权委派与 Plan。原生认证从既有 `DSH_HOME` 读取，不向客户端返回密钥，不把它变成 Aexus 用户身份。独立 Worker 没有 Aexus principal、初始化或 Aexus 工具，原生模型、文件与审批在用户选择的工作目录和原生配置下执行。当前不支持云端原生执行、严格隔离、图片输入、原生计划模式、克隆或追加；失败不会切换主机或提高权限。

### Native Worker conversation authority

`worker.snapshot/send/dequeue/respond/configure` use the same authenticated direct-ownership policy as Worker lifecycle operations. User/Secretary may administer all; other employees control only directly owned Workers. Workers receive no employee identity or Aexus token. Model/effort changes remain native session operations; only user/Secretary may change Worker permissions, which require an explicit reconnect before new work. Every dispatch revalidates the physical directory and fixed execution host. Stop/Remove target only the owned native connection and process tree and wait for termination; they never remove work files or native history.


Worker 图形工作台中的斜杠命令、工具查询、原生模式、上下文归档/分叉、文件和可选 Shell 均通过 `worker.*` 复查直接所有权。`worker.inspect` 的 account/mcp，以及 `worker.configure` 的权限和高级 nativeOptions，以及手动 Shell `worker.terminal` 只允许用户/Secretary；普通员工仍可设置自身直属 Worker 的已公布模型与模式。原生进程不获得 Core principal 或令牌。附件、传输与文件操作使用 Worker 当前物理工作目录和固定主机边界。背景任务 ID 仅能来自本 Worker 原生会话；删除等待原生进程树与其手动 Shell 退出，其他 Worker 不受影响。


Worker 的只读斜杠查询（如 `/help`、`/status`、无参数的 `/model` 和历史/导出读取）沿用 `worker.inspect`、`worker.history` 等读取操作的权限，不额外索要原生写入批准；这不绕过 Worker 归属、账户/MCP 管理权或当前任务检查。带参数的设置、重置、分叉、停止、压缩、评审及未知原生命令仍按写入处理，Plan/dontAsk 与原生批准边界保持有效。

## 员工 PDF 阅读与图文消息

`workspace.pdf` 使用相同的 workspace 权限：普通员工仅自己的工作区，上级/Secretary 仍受现有目标范围约束。info/text/page 只读；render 再检查 workspace.write，并通过现有 FileEndpoint 与分块上传协议创建 PNG，不覆盖不同内容的同名文件。远程原件可按请求暂存到 Core 解析，临时副本随后移除，输出回到原配置工作区；没有改变原生执行地点。每次请求重新检查授权、源版本与路径，不注册到插件书库，不给员工额外插件页面权限。

员工对延迟外刊调用 conversation.download 只能取回自己仍获阅读授权的附件，准备与传输过程持续复核成员、凭据与目标工作区/主机。回执按真实调用者隔离，取消不取消他人的副本或共享服务器缓存；重启不重放未确认的复制。图文 attachment:N 只是当前已发布 images 的编号，不是任意文件 URI，未授权路径仍由原发布/文件接口拒绝。

## 全域视觉截屏、聊天窗富视觉卡片与存储治理权限

1. **离屏视觉截屏（`capture.*` / `channel.archive-media`）**：
   - `capture.channel-post` 与 `channel.archive-media` 遵循 `channel.access` 逐频道读取权限（`Secretary` 自动访问全部频道），禁止越权截取未授权频道帖子；投递到聊天窗仍校验目标会话发布权。
   - `capture.employee-state` 与 `capture.view` 仅向主管及以上开放，**普通 `Employee` 既不可调用也不出现在其 `api.list` 发现列表中**。`Manager`/`Governor` 仅限下辖角色会话与受管业务面板；`Secretary` 与用户拥有全视图、组件级与任意矩形区域裁切（`region`）及长图拼接的最高视觉采样权。全部截屏均离屏或后台完成，不切换用户前台界面。
2. **聊天窗富视觉卡片与外部 Notion（`visual.*` / `notion.*`）**：
   - `visual.notebook-card` 严格遵循 `Mission Notebook` 逐页 `read` ACL；`visual.reader-card` 严格遵循 `Study Reader` `reader.access` ACL；`visual.board-card` 遵循目标会话与引用频道读取权。`notion.config` 仅限用户与 `Secretary` 配置（令牌使用 AES-256-GCM 加密存储，绝不回显明文）。
3. **存储治理、敏感目录授权门禁与严禁跨员工清理（`storage.*` / `workspace.health` / `team.radar` / `governance.*`）**：
   - `storage.my-usage`、`storage.my-clean`、`workspace.health` 在 Schema 层**不存在 `employee` 或 `targetEmployeeId` 参数**（`additionalProperties: false`），Core 强制绑定至认证员工本人的唯一执行工作区，并严格拦截 `..` 路径穿越与软链接逃逸。
   - 任何 `Employee` 绝不可清理、修改或请求清理另一名员工的工作区或私聊存储；`Secretary`/主管通过 `storage.dispatch-clean` 派发清理任务时，也只能派员工清理其**自身工作区**或该员工已获授权的公共/群组/云主机目录，严禁派员工 A 清理员工 B 的工作区。
   - 员工在自身工作区内清理安全构建/临时缓存（`mode=cache`）可直接执行且默认移入可恢复回收区；凡清空非缓存目录（`mode=empty-dir`）或清理 `Shared`、`Groups & Channels`、`Study Reader`、`Mission Notebook`、`Private Chat Storage`、`Cloud Hosts` 等敏感域，必须先经 `storage.request-clean` 向用户发起结构化授权卡片并由**真实用户**通过 `storage.approve` 批准（**`Secretary` 亦不得冒充用户批准**）。
   - `storage.scan`、`storage.execute-clean`、`team.radar`、`governance.matrix`、`governance.recycle` 仅限用户与 `Secretary` 调用。完整契约见 [docs/VISUAL_AND_STORAGE_API.md](../../docs/VISUAL_AND_STORAGE_API.md)。

## Library ↔ Bots 联动与定向回写权限

`library.agent-presets`、`library.agent-sync-context`、`library.agent-dispatch`、`library.agent-tasks`、`library.agent-get`、`library.agent-apply`、`library.agent-cancel`、`library.agent-dismiss` 全部经同一 Core dispatcher 认证并持久记录在 `APP_HOME/library-agent-tasks.json`：

- **派发与管理边界**：`library.agent-dispatch`、`library.agent-cancel` 与 `library.agent-dismiss` 遵循既有控制/排期权（用户与 `Secretary` 全局管理，主管仅限受管范围，普通 `Employee` 不可跨权派发给同级或 `Secretary`）；派发到群聊时校验群成员资格（用户与 `Secretary` 全局可用）。
- **显式定向授权而非静默提权**：当用户或 `Secretary` 调用 `library.agent-dispatch`（且 `grantAccess !== false`）向非 `Secretary` 员工派发文献/学习集、GPU 云主机代码复现（`pdf.reproduce`）或频道情报一键建图（`channel.mindmap`）任务时，Core 会通过显式持久化的 `reader.access`（`read/write/create` 仅限该具体 `document:<id>` 与 `study:<id>`）、`host.access`（仅限该具体 `host:<id>`）或纯内存单帖临时快照授权（`channel-feed` 绝不落盘或污染收藏夹）授予最小范围权限，并在任务记录的 `grantedResources` 中透明留痕；普通员工无法借此获得其他文献、学习集、频道或主机的权限。
- **回写与幂等校验**：`library.agent-apply` 仅允许用户、`Secretary` 或该任务的**指定执行员工本人**调用，并在其自身当前有效的 Study Reader 资源 ACL 下执行冲突重试的原子写入（同一任务绝不重复写入）。员工轮次结束触发自动回写（`writeBack.mode=auto`）前，Core 会重新校验原始派发者的凭据有效性；若凭据已撤销则拒绝自动写入并转入待确认状态。详见 [docs/LIBRARY.md](../../docs/LIBRARY.md)。

## Mission ↔ Bots 联动与定向回写权限

`notebook.agent-presets`、`notebook.agent-sync-context`、`notebook.agent-dispatch`、`notebook.agent-tasks`、`notebook.agent-get`、`notebook.agent-apply`、`notebook.agent-cancel`、`notebook.agent-dismiss` 全部经同一 Core dispatcher 认证并持久记录在 `APP_HOME/notebook-agent-tasks.json`，Mission 视图与 Bots 视图之间完全通过 Core/CLI 接口解耦通信：

- **派发与管理边界**：`notebook.agent-dispatch`、`notebook.agent-cancel` 与 `notebook.agent-dismiss` 遵循既有控制/排期权（用户与 `Secretary` 全局管理，主管仅限受管范围，普通 `Employee` 不可跨权派发给同级或 `Secretary`，且必须具备所引用页面/数据库的读取权）；派发到群聊时校验群成员资格（用户与 `Secretary` 全局可用）。
- **显式最小范围授权而非静默提权**：当用户或 `Secretary` 调用 `notebook.agent-dispatch`（且 `grantAccess !== false`）向非 `Secretary` 员工派发页面、选区、待办或数据库任务时，Core 仅通过显式持久化的 `notebook.access` 授予该具体 `pageId` / `databaseId`（绝不自动授予 `@root`）的最小所需 `read/write/create` 权限，并在任务记录的 `grantedResources` 中透明留痕；该员工仍无法访问或修改其他未授权页面。
- **回写与幂等校验**：`notebook.agent-apply` 仅允许用户、`Secretary` 或该任务的**指定执行员工本人**调用，并在调用者自身当前有效的 Mission Notebook 页面 ACL 下执行原子回写（支持追加/块替换/块后插入/评论/新建子页/数据库行增改/待办勾选同步，同一任务绝不重复写入）。员工轮次结束触发自动回写（`writeBack.mode=auto`）前，Core 重新校验原始派发者凭据；凭据已撤销时拒绝自动写入并转入待确认状态。详见 [docs/MISSION_NOTEBOOK.md](../../docs/MISSION_NOTEBOOK.md)。
