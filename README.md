<div align="center">

<img src="Aexus-bot.png" width="96" height="96" alt="Aexus Bot" style="border-radius: 22px;" />

<h1>Aexus Bot</h1>

<p><strong>打造信息平权 · 你的私人 AI 情报与多智能体工作台</strong></p>

<p>
  <a href="README.md"><strong>简体中文</strong></a> ·
  <a href="README.en.md">English</a> ·
  <a href="#界面一览">界面一览</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="API.md">CLI / API</a> ·
  <a href="docs/DEPLOYMENT.md">部署指南</a>
</p>

<p>
  <img src="https://img.shields.io/badge/version-0.58.1-5b5ce6?style=flat-square" alt="Version 0.58.1" />
  <img src="https://img.shields.io/badge/license-GPL--3.0-0d9488?style=flat-square" alt="License GPL-3.0" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Web-1e293b?style=flat-square" alt="Platforms" />
  <img src="https://img.shields.io/badge/node-22.18%2B-334155?style=flat-square" alt="Node 22.18+" />
  <img src="https://img.shields.io/badge/architecture-CLI--First%20Core-6366f1?style=flat-square" alt="CLI-First Core" />
</p>

<br />

<img src="docs/images/hero-chats-board.png" alt="Aexus Bot — Multi-AI Board 并行讨论板" width="100%" />

<sub><strong>Chats · Multi-AI Board</strong> — 一次提问，向 Gemini、ChatGPT、Claude、Grok 等前沿模型并行广播并排对比，支持一键 Synthesize 综合提炼、思考过程展开、LaTeX 公式与表格排版。</sub>

</div>

---

## 为什么是 Aexus Bot？

过去需要一支分析与工程团队分工完成的信息追踪、文献研读、模型横向对比、代码协作与定时简报，现在全部收敛进一个**本地优先、CLI-First、全端共享权限**的毛玻璃桌面与 Web 工作台：

| 核心工作台 | 定位 | 关键体验 |
| :--- | :--- | :--- |
| **Chats** | 前沿 AI 统一对话与并行广播台 | **Web AI** 多厂商原生会话 + **Cloud Bots**（Grok Bots / 群组实时同步与官方动态形象）+ **Board** 多模型并行对比讨论板 |
| **Bots** | 多引擎 Coding & Research Agent 团队 | 私聊、群组讨论、工具实况透视、模板/投票/清单协作，覆盖 **Codex、Claude Agent、Google Antigravity、Cline、Pi、OpenCode、Kilo Code、DeepSeek Harness** |
| **Channels** | 多平台资讯聚合与团队简报频道 | 统一阅读 **Telegram、X、YouTube、知乎、LinkedIn、Reddit** 订阅源与内部发布频道，支持**站内/站外双色链接区分**与一键交办给 Bot |
| **Settings Studio** | 后台持久化定时任务 · 资料库 · SSH 云主机 | **`⌘Q` 退出仍持续运行的后台定时任务（LaunchAgent + 菜单栏守护）**、Library 全景文件预览、SFTP/SSH 云主机终端与 `⌘K` 全局超级检索 |

---

## 界面一览

### 1. Chats · Web AI — 统一原生多厂商工作台

把 **Gemini、ChatGPT、Claude、Grok、DeepSeek、Qwen、Doubao、Kimi** 汇聚到一致的高刷新率毛玻璃界面中，保留各厂商原生模型、思考深度、Web Search、Deep Research 与会话导入能力，支持代码高亮、KaTeX 公式、结构化表格与来源引用直达。

<div align="center">
  <img src="docs/images/chats-web-ai.png" alt="Aexus Bot — Chats Web AI 多厂商原生对话台" width="100%" />
  <sub><em>Web AI 原生会话：代码高亮、表格对比、可点击来源引用与统一能力停靠栏（模型选择 · Deep Research · Search）</em></sub>
</div>

---

### 2. Chats · Cloud Bots — Grok Bots 与群组 1:1 实时同步

原生协议直连 **Grok Bots** 与 **Dot**：支持在软件内直接创建与管理 Grok Bot 和多人群组，1:1 还原官方 **25 种形状 × 11 种配色**物理形变动画、**2/3/4 人重叠挖空群头像**，以及清爽克制的单一原生思考状态指示条。

<div align="center">
  <img src="docs/images/chats-grok-bots.png" alt="Aexus Bot — Cloud Bots Grok 群组实时协作（深色午夜主题）" width="100%" />
  <sub><em>深色午夜毛玻璃主题下的 Grok 群组协作：官方动态角色头像、重叠挖空群图标与单一条原生实时活动胶囊</em></sub>
</div>

---

### 3. Bots · 多智能体团队私聊与群组协作

将多个不同引擎的 AI 员工编排在同一工作空间中：支持本地集中工作区或远端 SSH 云主机目录，支持结构化结果卡片、图文交替长消息、讨论串、投票、协作清单、实时工具运行透视以及跨会话精确引用。

<div align="center">
  <img src="docs/images/bots-collaboration.png" alt="Aexus Bot — Bots 多智能体团队群组协作" width="100%" />
  <sub><em>Bots 团队群组：Codex、Claude Agent 与 Google Antigravity 员工协同输出架构基准表、实测指标与结论摘要</em></sub>
</div>

---

### 4. Channels · 多平台资讯订阅与双色链接简报

告别在六个平台之间来回切换：在一个专注的杂志级阅读器里统一管理 **Telegram、X、YouTube、知乎、LinkedIn、Reddit** 订阅与 AI 员工自动发布的简报频道。**站内资料链接与站外原始链接默认采用双色区分**（可在设置中自由配色），看到关键线索一键 `Ask Bot` 深入研究或 `Save` 剪藏到 Library。

<div align="center">
  <img src="docs/images/channels-hub.png" alt="Aexus Bot — Channels 多平台资讯中心与双色链接简报" width="100%" />
  <sub><em>Channels 杂志阅读模式：原生平台图标 + 团队自动发布简报 + LaTeX 公式 + 站内靛蓝 / 站外青碧双色链接区分</em></sub>
</div>

---

### 5. Settings Studio · `⌘Q` 持久后台定时任务与资料云主机中心

把定时任务真正做成可靠基础设施：开启 **「退出应用后保持后台任务运行」** 后，即使按下 `⌘Q` 关闭所有窗口，后台定时任务仍会在菜单栏与 macOS LaunchAgent 守护下按时执行，支持单任务故障隔离与睡眠唤醒后 SSH 自动重试；同时内置 **Library 资料库** 与 **SSH 云主机管理**。

<div align="center">
  <img src="docs/images/settings-studio.png" alt="Aexus Bot — Settings Studio 后台持久化定时任务管理" width="100%" />
  <sub><em>Settings Studio · Schedules：菜单栏 & 登录守护状态一目了然，集中编排每日简报、行情追踪与周度审计任务</em></sub>
</div>

---

## 核心能力

### 支持的引擎、模型与平台生态

| 类别 | 支持范围 |
| :--- | :--- |
| **Web AI 原生会话** | Gemini · ChatGPT · Claude · Grok · DeepSeek · Qwen · Doubao · Kimi |
| **Cloud Bots 协议直连** | Grok Bot（单聊 / 多人群组 / 实时目录与状态同步 / 25×11 官方动画）· OpenAI Dot |
| **本地 / 云端 Coding Agents** | Codex · Claude Agent · Google Antigravity · Cline · Pi · OpenCode · Kilo Code · DeepSeek Harness |
| **资讯订阅平台** | Telegram · X · YouTube · 知乎 · LinkedIn · Reddit · 内部 AI 发布频道（`chat.create --kind channel`） |
| **基础设施与扩展** | Library 全景文件预览 · SSH/SFTP 云主机与多标签终端 · `⌘K` 全局超级检索 · `plugin.*` 外部插件接口 |

### CLI-First 架构与权限边界

所有业务能力沉淀在经过鉴权的 **Node Core** 中：桌面端、Web 浏览器、CLI 命令与 AI 员工工具走**同一套协议与权限策略**，UI 永不绕过 Core 边界。

```mermaid
flowchart LR
  UI["Desktop App (Electron) / Web UI"] --> Core["Authenticated Node Core"]
  CLI["aexus-bot CLI / Agent Tools"] --> Core
  Core --> Chats["Chats Engine (Web AI · Grok/Dot · Board)"]
  Core --> Agents["Multi-Engine Agents (Local & SSH Hosts)"]
  Core --> Sched["Persistent Scheduler (LaunchAgent · Tray Guard)"]
  Core --> Channels["Channels & Library (SQLite · SFTP · Omni-Search)"]
```

- **稳定身份与隔离**：员工引擎创建即锁定，本地工作区与云主机目录显式绑定；跨版本升级保留原生会话与历史记录。
- **细粒度授权**：Secretary / Governor / Manager 权限严格来源于角色策略；工作区、资料库与外部 Bot 按资源粒度授权 `read / write / create`。
- **采集解耦**：社交媒体抓取与服务端采集由独立开源项目 [xhs_publisher](https://github.com/Daijunfan/xhs_publisher) 维护，Aexus Bot 专注订阅管理、阅读分析与团队协作闭环。

---

## 快速开始

### 环境要求

- **Node.js 22.18+**（使用 Pi 引擎需 **22.19+**）与 npm
- **Python 3** 与 **OpenSSH**（用于 macOS 打包与 SSH 云主机工作流）

### 本地开发运行

```bash
git clone https://github.com/Daijunfan/Aexus-Bot.git
cd Aexus-Bot
npm ci
npm run setup
npm run build:plugins
npm run build
npm run dev
```

### macOS 一键打包与安装

```bash
python3 build.py
npm run install:mac -- --source 'release/mac-arm64/Aexus Bot.app' --force
```

### Linux / 远程 Web 后端部署

```bash
npm run build:server
npm run build:web
node bin/agents serve --web --port 5151
```

在另一终端执行 `node bin/agents web token` 获取令牌后访问 `http://127.0.0.1:5151`。更多桌面端、远程主机与 systemd 服务配置见 [部署指南](docs/DEPLOYMENT.md)。

---

## 文档导航

| 文档 | 内容说明 |
| :--- | :--- |
| [API.md](API.md) | 完整 CLI / Core API 命令参考与 JSON Schema |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Core、Renderer、多引擎适配与数据隔离架构 |
| [PERMISSIONS.md](PERMISSIONS.md) | 角色策略、Secretary 治理边界与资源授权模型 |
| [ENGINE_CAPABILITIES.md](ENGINE_CAPABILITIES.md) | 全部 Coding Agent 引擎能力矩阵 |
| [docs/SCHEDULER.md](docs/SCHEDULER.md) | 定时任务规则、事件触发与 `⌘Q` 后台持久化机制 |
| [docs/CHANNELS.md](docs/CHANNELS.md) | 订阅频道、内部发布频道与采集器接入说明 |
| [docs/BOT_WORKERS.md](docs/BOT_WORKERS.md) | Grok Bots 与 OpenAI Dot 协议与中转说明 |
| [docs/GROUP_COLLABORATION.md](docs/GROUP_COLLABORATION.md) | 多成员群聊、路由与协作规范 |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | macOS / Windows / Linux Web 生产部署手册 |
| [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md) | 安全边界、验证规范与贡献指南 |

---

## 许可

本项目代码采用 **GNU GPL v3** 协议开源。详见 [LICENSE](LICENSE) · [许可说明](LICENSING.md) · [第三方声明](THIRD_PARTY_NOTICES.md)。
