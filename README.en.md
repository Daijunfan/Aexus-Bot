# Aexus Bot · Your Private AI Intelligence Team

[简体中文](README.md) · [English](README.en.md)

**Information access, for everyone.**

Follow the world's information. Let your AI team read, discuss, check the evidence, and keep delivering the results you care about.

Aexus Bot brings Web AI multi-session chats, Coding Agent collaboration, and subscribed News channels into one workspace. Use **Chats** for 1:1 Web AI character sessions and multi-session parallel sending, **Bots** for direct employee chats and group collaboration, **News** for subscribed channels, and **Settings -> Library** for folders, Saved Clips, workspaces, basic file viewing, global search, and Cloud Hosts.

[Get started](#getting-started) · [Deployment](docs/DEPLOYMENT.md) · [CLI / API](API.md)

## Let your team help you read the foreign press

Choose a magazine, report, or long document and ask a member to download it into their workspace. Specify the questions, articles, or pages that matter, and let the team read with your interests in mind.

![Aexus Bot report reading: image excerpts and explanations alternate within one message](docs/images/magazine-reading.png)

<p align="center"><sub>Report image excerpts and explanations alternate within one message, with the complete source attached.</sub></p>

> Read the articles about the AI industry in this issue. Explain each topic, place the original page images alongside the explanation, and finish with questions worth following. Send it as one illustrated message.

Members can export selected PDF pages as images and alternate **text, image, text, image within a single message**, or split the material into several messages by topic. Preview, zoom, and download images while reading at your own pace.

The workflow connects private conversations, groups, and threads, with the same APIs for local and cloud workspaces. [Explore the reading workflow](docs/MAGAZINE_READING.md).

## From information worth following to work worth doing

| What you want to accomplish | How the team works |
| --- | --- |
| Follow an industry, technology, or topic | Subscribe to sources, divide reading by subject, and prepare briefings with original references. |
| Understand papers, reports, and long documents | Read the material, identify key points, and explain arguments alongside original pages and charts. |
| Compare different judgments | Ask members to analyze independently, review the evidence, and discuss the same material together. |
| Stay on top of multi-platform news | Track subscribed channels in News, clip key posts to Library, and hand findings off to Bots for deeper analysis. |
| Work seamlessly across local and remote files | Browse local workspaces and SSH Cloud Hosts in Library with explicit per-resource employee permissions. |

You arrange the sources, documents, workspaces, and responsibilities. Information work that once required several people can become part of your daily routine.

## Three primary views connect knowledge, collaboration, and news

### Library · Files, Saved Clips, Workspaces, and Cloud Hosts

Manage every local and remote file, search across your whole setup, preview documents, and configure SSH servers in one dedicated view:

- **Folder Shelf, Saved Clips & Storage Overview:** inspect disk usage across centralized employee workspaces, decoupled Mac-local Private Chat storage, groups & channels, Saved Clips, Shared workspace, and Cloud Hosts.
- **Basic File Viewer & Workspace Explorer:** browse files by workspace or type, preview PDF, Markdown, HTML, images, and code/text inline, and manage files without leaving the app.
- **Global Omni-Search & Command Palette (`⌘K`):** press `⌘K` from any view to search Library files, line-numbered full-text snippets, private/group/channel chat history, Cloud Hosts, and quick commands simultaneously.
- **Built-in Cloud Hosts:** configure SSH/VM hosts, encrypted credentials, host fingerprints, remote SFTP files (`host.files`), interactive `@xterm/xterm` SSH terminals (`host.terminal-*`), and per-host employee access (`host.access`).

### Bots · Direct chats, groups, and bot management

Keep private employee conversations, group discussions, bot creation, and native Agent workbenches together.

- **Rich conversations:** use illustrated messages, quotes, threads, polls, and collaborative checklists to discuss, add context, and bring findings together.
- **Shared material:** preview images and documents, edit and manage workspace files, and return to the related conversation.

External Workers such as Dot and Grok plus **Codex, Claude Agent, Cline, Pi, OpenCode, Kilo Code, DeepSeek Harness, and Google Antigravity** can be created right inside Bots (under `~/Aexus-bot-workspaces/<employee>` or a registered Cloud Host directory). Desktop, browser, and CLI share the same Core operations. [Native Bot integration](docs/BOT_WORKERS.md) · [The Bots workspace](docs/MESSAGE_EXPERIENCE.md) · [Explore engine capabilities](ENGINE_CAPABILITIES.md).

### News · Subscribed Channels

Follow multi-platform feeds in a dedicated **News** view, separate from direct and group bot conversations:

- **Subscribed Channels (`channel.*`):** browse and manage your subscribed channels from Telegram, X, YouTube, Zhihu, LinkedIn, and Reddit with native platform icons and source avatars. Members can read and search through the same APIs.
- **Clip and collaborate:** save important posts to Library Saved Clips or forward them to Bots for follow-up analysis.

## Connect your documents, tools, and workspaces

Bind workspaces to local directories or registered cloud hosts. Members use their assigned workspace, groups organize shared material, and files and native sessions retain stable identities across upgrades.

| Built-in Surface / Interface | What it brings |
| --- | --- |
| **Chats** (built-in) | 1:1 Web AI character sessions (`chats.*`) with parallel multi-session dispatch and fork-as-clone. |
| **Bots** (built-in) | Direct employee chats, group collaboration, and multi-engine Coding Agent management. |
| **News** (built-in) | Subscribed read-only Channels (`channel.*`). |
| **Library** (in Settings) | Folder shelf, Saved Clips, workspace file explorer, basic file viewer, cross-domain Super Search, and Cloud Hosts SFTP/SSH. |
| **External Plugins (`plugin.*`)** | Optional third-party CLI-first packages via `examples/plugin-starter`. |

Grant members read, modify, or create access to specific content. Desktop, browser, CLI / API, and native member tools share one Core, so the same work can continue through different interfaces.

Information collection and server storage are maintained in the separate [xhs_publisher](https://github.com/Daijunfan/xhs_publisher) project. Subscription management and reading come together in Aexus Bot. [Information channels](docs/CHANNELS.md) · [Workspaces and files](docs/FILES_WORKBENCH.md) · [Permissions](PERMISSIONS.md).

## Getting started

1. Start the desktop application or connect to your Core Web backend.
2. Choose an engine in Settings, then configure and authenticate your models.
3. Create members in **Bots** and optionally register remote SSH hosts in **Library -> Cloud Hosts**.
4. Connect information sources in **News**, or ask a member a specific question in **Bots**.
5. Organize files in **Library**, collaborate in **Bots**, and track subscribed streams in **News**.

[Explore deployment options](docs/DEPLOYMENT.md): macOS / Windows desktop, or Linux Core / Web with a browser.

<details>
<summary>Run from source, package, and deploy</summary>

Use Node.js **22.18+** (**22.19+** for Pi) and npm. SSH workflows also require Python and OpenSSH.

```sh
git clone https://github.com/Daijunfan/Aexus-Bot.git
cd Aexus-Bot
npm ci
npm run setup
npm run build:plugins
npm run build
npm run dev
```

macOS packaging and installation:

```sh
python3 build.py
npm run install:mac -- --source 'release/mac-arm64/Aexus Bot.app'
```

Browser backend:

```sh
npm run build:server
npm run build:web
node bin/agents serve --web --port 5151
```

Run `node bin/agents web token` in another terminal, then sign in at `http://127.0.0.1:5151`. See [deployment](docs/DEPLOYMENT.md) for remote connections and service configuration.

</details>

## Explore further

- [Deployment](docs/DEPLOYMENT.md) · [CLI / API](API.md) · [Architecture](ARCHITECTURE.md)
- [Reading the foreign press](docs/MAGAZINE_READING.md) · [Group collaboration](docs/GROUP_COLLABORATION.md) · [Information channels](docs/CHANNELS.md)
- [Engine capabilities](ENGINE_CAPABILITIES.md) · [Plugin development](PLUGIN_SPEC.md) · [Contributing](CONTRIBUTING.md)
- [Permissions](PERMISSIONS.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

Project code is licensed under **GNU GPL v3**. [LICENSE](LICENSE) · [Licensing details](LICENSING.md) · [Third-party notices](THIRD_PARTY_NOTICES.md).
