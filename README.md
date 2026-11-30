# Aexus Bot · 私人 AI 情报团队

[简体中文](README.md) · [English](README.en.md)

**打造信息平权。**

订阅世界的信息，让 AI 团队替你阅读、讨论、核对，持续交付你关心的结果。

Aexus Bot 把网页端 AI 多会话工作台、Coding Agent 团队协作与资讯频道放进同一个工作台。用 **Chats** 管理一人一会话的网页端 AI 角色并支持多会话并行发送，用 **Bots** 进行私聊、群组协作并管理原生 Coding Agent 角色，用 **News** 浏览和管理订阅频道，并在 **Settings -> Library** 中统一可视管理本机与云端文件、收藏剪藏、基础文件预览、全局搜索与 SSH 云主机。

[开始使用](#开始使用) · [部署指南](docs/DEPLOYMENT.md) · [CLI / API](API.md)

## 让团队帮你读外刊

选中一期外刊、一份报告或一篇长文，交给成员下载到自己的工作区。指定问题、文章范围与页码，让团队带着你的关注点阅读。

![Aexus Bot 报告阅读：图像摘录与讲解交替呈现在同一条消息中](docs/images/magazine-reading.png)

<p align="center"><sub>报告图像摘录与讲解交替呈现在同一条消息中，保留完整原文。</sub></p>

> 阅读这期外刊中与 AI 行业有关的文章。每个主题先解释要点，再放上对应的原页图片，最后列出值得继续追问的问题，合成一条图文消息发给我。

成员可以导出 PDF 指定页的原图，在**同一条消息**中按“文字—图片—文字—图片”连续讲解，也可以按主题拆成多条消息。图片支持预览、放大与下载，图文内容按你的阅读节奏组织。

这套流程贯穿私聊、群组和讨论串，本地与云端工作区使用同一套接口。[查看外刊阅读流程](docs/MAGAZINE_READING.md)。

## 从关注的信息，到值得采取的行动

| 你想完成的事 | 团队的工作方式 |
| --- | --- |
| 跟踪行业、技术与专题 | 订阅来源，按主题分工阅读，整理简报并附上原文线索。 |
| 理解论文、报告与长文 | 阅读资料，提取重点，结合原页图表解释观点与依据。 |
| 比较同一问题的不同判断 | 让成员分别分析、独立复核，再围绕同一组材料讨论。 |
| 集中管理多源资讯 | 在 News 中统一浏览与筛选订阅频道，发现线索后直接交给 Bots 深入处理。 |
| 连接本地与云端工作区 | 在 Library 中统一浏览本地文件与 SSH 云主机目录，按内容授予成员权限。 |

你的来源、资料、工作区与成员职责由你安排。过去需要多人分工的信息工作，也可以成为个人日常使用的能力。

## 三个主视图，连接资料、协作与资讯

### Library · 资料库、文件预览与云主机中心

把软件内的全部本地与远端文件、收藏剪藏、基础文件预览、全局搜索与云主机配置合为统一工作台：

- **文件夹书架与存储全景（Overview）**：一目了然掌握集中员工工作区、完全解耦的 Mac 本机私聊存储、群聊/频道、收藏剪藏、公共共享目录与云主机占用。
- **全部文件与基础文件预览**：按空间或文件类型浏览文件，支持 PDF、Markdown、HTML、图片、代码与文本的内联预览/查看与基础编辑。
- **全局超级搜索（`⌘K`）**：在任意视图按 `⌘K` 即可一键跨 Library 文件与全文片段、私聊/群聊/频道聊天记录、SSH 云主机及快捷命令即时检索并直达。
- **内置云主机管理（Cloud Hosts）**：集中管理 SSH 主机、凭据密钥、指纹信任、远端 SFTP 文件浏览器（`host.files`）、多标签交互终端（`host.terminal-*`）与员工逐主机授权（`host.access`）。

### Bots · 成员、私聊与群组协作中心

把员工私聊、群组协作、角色创建与原生 Agent 对话放在一起，随时提问、讨论与交办工作。
消息在浮动标题栏与输入栏的圆角两侧自然延伸，保留柔和的毛玻璃渐变，让长文阅读与对话衔接起来。

- **丰富消息**：使用图文、引用、讨论串、表情标记、投票与协作清单，在同一段上下文中交流、补充和汇总。
- **共享资料与内联预览**：预览图片与文档，编辑与管理群组及工作区文件，并从相关消息继续追问。

**Codex、Claude Agent、Cline、Pi、OpenCode、Kilo Code、DeepSeek Harness、Google Antigravity** 均可在 Bots 中创建（本地默认集中在 `~/Aexus-bot-workspaces/<员工名>`，或指定云主机目录）并管理。界面和 CLI 使用同一套管理接口。Dot 与 Grok 通过 Chats 的 [Chrome 网页中转](docs/BOT_WORKERS.md) 使用。[Bots 工作台](docs/MESSAGE_EXPERIENCE.md) · [查看引擎能力](ENGINE_CAPABILITIES.md)。

### News · 订阅频道中心

把多平台资讯汇聚到独立的 **News** 主视图中，与日常员工对话清晰分离：

- **订阅频道管理（`channel.*`）**：直接浏览并管理已订阅的 Telegram、X、YouTube、知乎、LinkedIn 与 Reddit 频道内容；平台保留原生图标，订阅来源显示自己的头像，成员也能通过同一套接口阅读、搜索与下载。
- **一键剪藏与流转**：将有价值的帖子保存至 Library 收藏剪藏，或直接转发给 Bots 中的成员继续研究。

## 让资料、工具与工作空间协同

工作区可以使用本机或已登记云主机中的目录。成员使用自己的工作区，群组集中管理共享资料，文件与原生会话在升级时保留稳定身份。

| 内置工作台 / 能力 | 用途 |
| --- | --- |
| **Chats 对话台**（内置） | 网页端 AI 一人一会话角色工作台（`chats.*`），支持多会话并行发送与分叉克隆。 |
| **Bots 协作台**（内置） | 员工私聊、群组协作与多引擎原生 Agent 管理与工作区联动。 |
| **News 资讯台**（内置） | 多平台只读订阅频道（`channel.*`）。 |
| **Library 资料库**（Settings 内置） | 存储全景、文件夹书架、Saved Clips、工作区浏览、基础文件预览、全局搜索与 Cloud Hosts 云主机管理（SFTP/SSH）。 |
| **外部插件接口** | 通过 `plugin.*` 与 `examples/plugin-starter` 加载可选第三方本地插件。 |

按具体内容为成员分配阅读、修改或新增权限。桌面、浏览器、CLI / API 与成员工具共用一个 Core，让同一项工作可以从不同入口继续完成。

资讯采集与服务端存储由独立项目 [xhs_publisher](https://github.com/Daijunfan/xhs_publisher) 维护；订阅管理和内容阅读统一回到 Aexus Bot。[资讯频道](docs/CHANNELS.md) · [工作区与文件](docs/FILES_WORKBENCH.md) · [权限管理](PERMISSIONS.md)。

## 开始使用

1. 启动桌面应用，或连接自己的 Core Web 后端。
2. 在设置中选择引擎，完成模型配置与认证。
3. 在 **Bots** 中创建角色员工或连接原生 Bot，在 **Library -> Cloud Hosts** 中登记远程主机。
4. 在 **News** 中接入资讯频道与来源，或直接向成员提出一个问题。
5. 在 **Library** 管理与检索文件，在 **Bots** 中讨论协作，在 **News** 持续追踪信息流。

[查看部署指南](docs/DEPLOYMENT.md)，选择 macOS / Windows 桌面，或 Linux Core / Web 与浏览器的组合。

<details>
<summary>从源码运行、打包与部署</summary>

需要 Node.js **22.18+**（Pi 使用 **22.19+**）与 npm。SSH 工作流还需要 Python 和 OpenSSH。

```sh
git clone https://github.com/Daijunfan/Aexus-Bot.git
cd Aexus-Bot
npm ci
npm run setup
npm run build:plugins
npm run build
npm run dev
```

macOS 打包与安装：

```sh
python3 build.py
npm run install:mac -- --source 'release/mac-arm64/Aexus Bot.app'
```

浏览器后端：

```sh
npm run build:server
npm run build:web
node bin/agents serve --web --port 5151
```

另开终端运行 `node bin/agents web token`，在 `http://127.0.0.1:5151` 登录。远程连接和服务配置见[部署指南](docs/DEPLOYMENT.md)。

</details>

## 深入了解

- [部署指南](docs/DEPLOYMENT.md) · [CLI / API](API.md) · [架构](ARCHITECTURE.md)
- [外刊阅读](docs/MAGAZINE_READING.md) · [群组协作](docs/GROUP_COLLABORATION.md) · [资讯频道](docs/CHANNELS.md)
- [引擎能力](ENGINE_CAPABILITIES.md) · [插件开发](PLUGIN_SPEC.md) · [贡献指南](CONTRIBUTING.md)
- [权限管理](PERMISSIONS.md) · [安全说明](SECURITY.md) · [变更记录](CHANGELOG.md)

## 许可

项目代码采用 **GNU GPL v3**。[LICENSE](LICENSE) · [许可说明](LICENSING.md) · [第三方声明](THIRD_PARTY_NOTICES.md)。
