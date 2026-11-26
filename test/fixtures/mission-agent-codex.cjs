#!/usr/bin/env node
// Deterministic native Codex app-server protocol fixture for Mission <-> Bots closed-loop E2E tests.
// Performs zero billed model calls and supports both auto write-back replies and direct CLI `notebook agent-apply`.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const rl = require('node:readline').createInterface({ input: process.stdin })

const control = process.env.AC_INIT_FIXTURE
if (!control) throw Error('AC_INIT_FIXTURE is required')
const employee = process.env.AEXUS_BOT_EMPLOYEE || 'catalog'
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
const event = (method, params) => send({ method, params })

let thread = ''
let cwd = process.cwd()
let turn = ''
let generation = 0
let environments = []
let discussionUrl
let enabledTools = []

async function nativeTool(name, input, callId = 'fixture-tool-' + crypto.randomUUID()) {
  if (!discussionUrl || !enabledTools.includes(name)) {
    throw Error('Fixture received no enabled native ' + name)
  }
  const mcp = async (method, params, id) => {
    const response = await fetch(discussionUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    })
    if (!response.ok) throw Error('Company MCP transport failed: ' + response.status)
    return response.json()
  }
  event('item/started', { threadId: thread, turnId: turn, item: { id: callId, type: 'mcpToolCall', tool: name, arguments: input } })
  const result = await mcp('tools/call', { name, arguments: input }, callId)
  event('item/completed', {
    threadId: thread,
    turnId: turn,
    item: { id: callId, type: 'mcpToolCall', tool: name, result, status: result.error || result.result?.isError ? 'failed' : 'completed' },
  })
  return result
}

async function initialize(active) {
  while (active === generation && !fs.existsSync(path.join(control, 'release-all'))) {
    await new Promise((r) => setTimeout(r, 20))
  }
  if (active !== generation) return
  for (const operation of ['identity', 'index']) {
    const reply = await nativeTool('aexus_bot_documentation', { operation })
    if (reply.error || reply.result?.isError) {
      throw Error(reply.error?.message ?? reply.result.content?.[0]?.text ?? 'Documentation tool failed')
    }
  }
}

function buildMissionTaskReply(text) {
  const headerMatch = text.match(/# Mission Notebook ↔ Bots Task \((nat_[^)]+)\)/)
  if (!headerMatch) return 'VISIBLE_REPLY'
  const taskId = headerMatch[1]
  const actionMatch = text.match(/- Action:\s*([^\s(]+)/)
  const action = actionMatch ? actionMatch[1].trim() : 'custom'
  const rowIdsMatch = text.match(/- Target rowIds:\s*([^\n]+)/)
  const rowIds = rowIdsMatch
    ? rowIdsMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : []

  const directApplyFlag = path.join(control, employee + '.direct-apply')
  if (
    taskId &&
    fs.existsSync(directApplyFlag) &&
    (process.env.AEXUS_BOT_TOKEN || process.env.AEXUS_BOT_TOKEN_FILE)
  ) {
    const cliBin = path.resolve(__dirname, '../../bin/agents')
    const directPayload = {
      summary: 'Direct CLI commit from employee turn',
      markdown: '### Direct CLI Write-Back\n- Committed directly via `agents notebook agent-apply` during turn.',
    }
    execFileSync(
      process.execPath,
      [cliBin, 'notebook', 'agent-apply', '--task-id', taskId, '--payload', JSON.stringify(directPayload), '--json'],
      { env: process.env, timeout: 15000, stdio: 'pipe' },
    )
    return 'Applied structured update directly via CLI `agents notebook agent-apply`.'
  }

  switch (action) {
    case 'page.summarize':
      return [
        '### AI 核心结论摘要',
        '- **架构主线**：Mission 与 Bots 通过 `notebook.agent-*` 标准接口彻底解耦。',
        '- **安全闭环**：仅按页面/数据库最小范围授权，严禁跨页越权与静默提权。',
      ].join('\n')
    case 'page.action-items':
      return [
        '- [ ] 核对所有数据库记录状态与负责人',
        '- [ ] 补全发布前回归检查清单',
      ].join('\n')
    case 'page.review':
      return (
        '```json\n' +
        JSON.stringify({
          summary: '页面逻辑清晰，建议明确里程碑验收标准。',
          comment: 'AI 审阅建议：方案结构完整，建议为每个阶段补充量化验收指标与回滚预案。',
        }) +
        '\n```'
      )
    case 'page.subpage-draft':
    case 'db.synthesize':
      return (
        '```json\n' +
        JSON.stringify({
          summary: '已生成执行汇报子页面',
          subpage: {
            title: 'AI 执行汇报与里程碑拆解',
            icon: 'icon:Rocket:purple',
            markdown: '# AI 执行汇报与里程碑拆解\n\n## 核心进展\n- 全部接口契约与回写机制已对齐。\n\n## 下一步行动\n- [ ] 完成端到端自动化验收',
          },
        }) +
        '\n```'
      )
    case 'block.rewrite':
      return '通过标准化的 Core/CLI 接口解耦 Mission 与 Bots，让页面编辑、数据库管理与 AI 团队协作形成零耦合闭环。'
    case 'block.explain':
    case 'block.expand':
      return '### AI 深入展开\n该段落强调接口先行的解耦架构：任何 UI 动作都可被 CLI 与 Secretary 复现，保证一致性与可审计性。'
    case 'block.to-checklist':
      return '- [ ] 梳理核心契约字段\n- [ ] 实现原子幂等回写\n- [ ] 覆盖桌面端隐藏窗口 E2E 验证'
    case 'block.comment':
      return 'AI 块级审阅：建议在这里附上具体性能基线数据。'
    case 'todo.execute':
      return (
        '```json\n' +
        JSON.stringify({
          summary: '已核查部署清单并确认全部指标通过',
          checkTodo: true,
          todoNote: '已完成待办执行：全部健康检查与版本约束已核验通过。',
        }) +
        '\n```'
      )
    case 'db.plan-rows':
      return (
        '```json\n' +
        JSON.stringify({
          summary: '已规划 2 条新数据库记录',
          rows: [
            {
              title: '设计 Mission ↔ Bots 契约测试',
              values: { Status: 'Doing', Priority: 'P1' },
              markdown: '覆盖 8 个 `notebook.agent-*` 命令与最小权限边界。',
            },
            {
              title: '验证 Bots 视觉卡片反向跳转',
              values: { Status: 'Todo', Priority: 'P2' },
              markdown: '确认点击卡片可精准定位目标页面与内容块。',
            },
          ],
        }) +
        '\n```'
      )
    case 'db.enrich-rows':
      return (
        '```json\n' +
        JSON.stringify({
          summary: '已批量推进并回填所选记录',
          rowUpdates: rowIds.map((id) => ({
            pageId: id,
            values: { Status: 'Done', Priority: 'P1' },
            note: 'AI 团队已复核并更新最新进度。',
          })),
        }) +
        '\n```'
      )
    case 'quick.dispatch':
      return '### AI 首页直派交付\n- 已按首页速记指令完成调研梳理，核心结论已自动沉淀到今日手记。'
    default:
      return '### AI 团队回复\n已基于 Mission 上下文完成协作处理。'
  }
}

rl.on('line', (line) => {
  const request = JSON.parse(line)
  const p = request.params || {}
  const result = (value) => send({ id: request.id, result: value })
  if (request.id === undefined || !request.method) return

  switch (request.method) {
    case 'initialize':
      return result({ userAgent: 'mission-agent-fixture' })
    case 'config/read':
      return result({ config: {} })
    case 'skills/list':
      return result({ data: [{ skills: [] }] })
    case 'mcpServerStatus/list':
      return result({ data: [] })
    case 'account/read':
      return result({ account: { type: 'apiKey' }, requiresOpenaiAuth: false })
    case 'account/rateLimits/read':
      return result({ rateLimits: { primary: { usedPercent: 4 } } })
    case 'model/list':
      return result({
        data: [
          {
            id: 'gpt-6-luna',
            model: 'gpt-6-luna',
            displayName: 'Fixture',
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
            defaultReasoningEffort: 'low',
          },
        ],
        nextCursor: null,
      })
    case 'thread/start':
    case 'thread/resume':
      thread = p.threadId || crypto.randomUUID()
      cwd = p.cwd || cwd
      discussionUrl = p.config?.['mcp_servers.aexus_bot']?.url
      enabledTools = p.config?.['mcp_servers.aexus_bot']?.enabled_tools ?? []
      environments = p.environments ?? [{ environmentId: 'local', cwd, runtimeWorkspaceRoots: [cwd] }]
      return result({ thread: { id: thread, turns: [] } })
    case 'thread/backgroundTerminals/list':
      return result({ data: [], nextCursor: null })
    case 'thread/unsubscribe':
    case 'thread/name/set':
      return result({})
    case 'thread/read':
      if (thread && p.threadId === thread && p.includeTurns === false) {
        return result({ thread: { id: thread, cwd, environments, turns: [] } })
      }
      return send({ id: request.id, error: { code: -32000, message: 'thread not found' } })
    case 'turn/start': {
      turn = crypto.randomUUID()
      if (p.environments !== undefined) environments = p.environments
      const active = ++generation
      const text = (p.input || []).map((x) => x.text || '').join('')
      const hidden = text.includes('[Aexus initialization]')
      result({ turn: { id: turn, status: 'inProgress' } })
      event('turn/started', { threadId: thread, turn: { id: turn } })
      const work = hidden ? initialize(active).then(() => 'OK') : Promise.resolve(buildMissionTaskReply(text))
      work.then(
        (reply) => {
          if (active !== generation) return
          setTimeout(() => {
            if (active !== generation) return
            event('item/completed', {
              threadId: thread,
              turnId: turn,
              item: { id: 'answer-' + crypto.randomUUID(), type: 'agentMessage', text: reply },
            })
            event('turn/completed', { threadId: thread, turn: { id: turn, status: 'completed' } })
          }, 40)
        },
        (err) => {
          if (active !== generation) return
          event('turn/completed', {
            threadId: thread,
            turn: { id: turn, status: 'failed', error: { message: String(err?.message ?? err) } },
          })
        },
      )
      return
    }
    case 'turn/interrupt':
      generation++
      result({})
      return event('turn/completed', { threadId: thread, turn: { id: turn, status: 'interrupted' } })
    default:
      return result({})
  }
})

process.on('SIGTERM', () => process.exit(0))
rl.on('close', () => process.exit(0))
