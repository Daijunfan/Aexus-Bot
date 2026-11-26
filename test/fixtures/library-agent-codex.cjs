#!/usr/bin/env node
// Deterministic native Codex app-server protocol fixture for Library <-> Bots closed-loop E2E tests.
// Performs zero billed model calls and supports both auto write-back replies and direct CLI `library agent-apply`.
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

function buildLibraryTaskReply(text) {
  const marker = '[Library ↔ Bots Task]'
  const idx = text.indexOf(marker)
  if (idx < 0) return 'VISIBLE_REPLY'
  const metaLine = text.slice(idx + marker.length).trimStart().split('\n')[0]
  let meta = {}
  try {
    meta = JSON.parse(metaLine)
  } catch {
    return 'VISIBLE_REPLY'
  }

  const directApplyFlag = path.join(control, employee + '.direct-apply')
  if (meta.taskId && fs.existsSync(directApplyFlag) && (process.env.AEXUS_BOT_TOKEN || process.env.AEXUS_BOT_TOKEN_FILE)) {
    const cliBin = path.resolve(__dirname, '../../bin/agents')
    const directPayload = {
      children: [
        {
          title: 'Direct CLI Branch',
          text: 'Committed directly by employee via agents library agent-apply during turn.',
          color: 'green',
          tags: ['DirectCLI'],
        },
      ],
    }
    execFileSync(
      process.execPath,
      [cliBin, 'library', 'agent-apply', '--task-id', meta.taskId, '--payload', JSON.stringify(directPayload), '--json'],
      { env: process.env, timeout: 15000, stdio: 'pipe' },
    )
    return 'Applied structured MindMap branch directly via CLI `agents library agent-apply`.'
  }

  switch (meta.action) {
    case 'pdf.explain':
      return [
        '### 深度公式与直觉解析',
        '- **核心直觉**：Scaled Dot-Product Attention 通过除以 $\\sqrt{d_k}$ 防止点积方差过大导致 softmax 饱和。',
        '- **关键结论**：梯度保持稳定，多头投影允许模型并行关注不同子空间特征。',
      ].join('\n')
    case 'pdf.reproduce':
      return [
        '### 公式推导与 GPU 复现结论',
        '- **推导验证**：当 $q, k \\sim \\mathcal{N}(0, I_{d_k})$ 时，$\\mathrm{Var}(q \\cdot k) = d_k$，除以 $\\sqrt{d_k}$ 后方差恒为 $1.0$。',
        '- **GPU 复现实验**：在关联主机上运行极简 PyTorch 验证脚本（$d_k=64, B=32$），实测缩放前 Softmax 熵为 `0.41`，缩放后熵恢复至 `3.82`，梯度范数稳定在 `1.00 ± 0.03`。',
        '- **页边批注结论**：$\\frac{1}{\\sqrt{d_k}}$ 缩放已通过 PyTorch 数值复现验证，可消除高维 Softmax 饱和。',
      ].join('\n')
    case 'pdf.translate':
      return [
        '### 中英对照翻译',
        '缩放点积注意力将查询与键的点积除以维度的平方根后再施加 Softmax 权重，从而避免梯度消失。',
        '- **术语表**：`Scaled Dot-Product Attention` = 缩放点积注意力。',
      ].join('\n')
    case 'pdf.verify':
      return '### 论点核验\n1. 方差缩放推导在 $q,k$ 独立同分布且均值 0、方差 1 的假设下严格成立。\n2. 需核对原始论文 Section 3.2.1 脚注。'
    case 'channel.mindmap': {
      const postMatches = [...text.matchAll(/\[postId=(np_[^\]]+)\](?:\s*\(([^)]+)\))?\s*([^\n]+)/g)]
      const children = (postMatches.length > 0 ? postMatches.slice(0, 6) : [['', 'np_fallback', 'ChannelBot', 'Sample Intel']]).map((m, i) => ({
        title: String(m[3] || `情报节点 ${i + 1}`).trim().slice(0, 80),
        text: `来自频道情报 ${m[1]} 的结构化提炼。`,
        channelPostId: m[1],
        author: m[2] || undefined,
        color: i % 2 === 0 ? 'blue' : 'green',
        quote: String(m[3] || '').trim().slice(0, 80),
      }))
      return (
        '```json\n' +
        JSON.stringify({
          outlineTree: [
            {
              title: '频道情报全景脑图',
              text: `已汇总 ${postMatches.length || children.length} 条频道快讯并挂载原帖溯源锚点。`,
              color: 'green',
              children,
            },
          ],
        }) +
        '\n```'
      )
    }
    case 'pdf.book-outline':
    case 'pdf.chapter-guide':
      return (
        '```json\n' +
        JSON.stringify(
          {
            outlineTree: [
              {
                title: 'AI 导读总纲：Transformer 与注意力机制',
                text: '以自注意力完全替代循环结构，实现并行序列建模与长程依赖捕获。',
                color: 'purple',
                page: 1,
                quote: 'Attention Is All You Need',
                children: [
                  {
                    title: '第一章：缩放点积注意力',
                    text: '通过 1/sqrt(d_k) 缩放保持 Softmax 梯度稳定。',
                    color: 'blue',
                    page: 2,
                    quote: 'Scaled Dot-Product Attention divides by sqrt(d_k)',
                    children: [
                      {
                        title: 'Query / Key / Value 映射',
                        text: '线性投影后计算相似度权重分布。',
                        color: 'blue',
                        page: 2,
                        quote: 'compute the dot products of the query with all keys',
                      },
                      {
                        title: '缩放因子推导',
                        text: '点积方差随 d_k 线性增长，开方归一化回单位方差。',
                        color: 'blue',
                        page: 2,
                        quote: 'divide each by sqrt(d_k)',
                      },
                    ],
                  },
                  {
                    title: '第二章：多头注意力与位置编码',
                    text: '多子空间并行注意力叠加正弦位置编码。',
                    color: 'green',
                    page: 3,
                    quote: 'Multi-Head Attention jointly attends to different subspaces',
                    children: [
                      {
                        title: 'Multi-Head 并行表征',
                        text: '拼接多组注意力输出再做线性融合。',
                        color: 'green',
                        page: 3,
                        quote: 'Multi-Head Attention',
                      },
                    ],
                  },
                ],
              },
            ],
          },
          null,
          2,
        ) +
        '\n```'
      )
    case 'mindmap.expand':
      return (
        '```json\n' +
        JSON.stringify(
          {
            children: [
              {
                title: 'AI 扩展：数学推导与方差分析',
                text: '假设 q_i, k_i ~ N(0, 1)，点积方差为 d_k，除以 sqrt(d_k) 恢复单位方差。',
                color: 'purple',
                tags: ['Derivation'],
                children: [
                  {
                    title: '梯度饱和边界条件',
                    text: '当维度 d_k >= 64 且未缩放时，softmax 接近 one-hot 导致梯度趋零。',
                    color: 'blue',
                  },
                ],
              },
              {
                title: 'AI 扩展：工程复杂度与 FlashAttention',
                text: '标准实现显存 O(N^2)，通过分块 tiling 降低 HBM 读写开销。',
                color: 'green',
                tags: ['Systems'],
              },
            ],
          },
          null,
          2,
        ) +
        '\n```'
      )
    case 'mindmap.cluster':
      return (
        '```json\n' +
        JSON.stringify(
          {
            cluster: {
              title: 'AI 聚类：注意力机制核心原理',
              summary: '综合所选摘录与衍生卡片，归纳自注意力的缩放稳定性与并行表征能力。',
              boundaryTitle: '注意力核心组',
              color: 'orange',
              tags: ['Synthesis'],
            },
          },
          null,
          2,
        ) +
        '\n```'
      )
    case 'mindmap.cloze':
      return (
        '```json\n' +
        JSON.stringify(
          {
            clozes: [
              {
                ...(meta.cardId ? { cardId: meta.cardId } : {}),
                title: 'Scaled Dot-Product Attention Cloze',
                cloze: 'Scaled Dot-Product Attention scales QK^T by {{c1::1/sqrt(d_k)::scaling factor}} before applying {{c2::softmax}} to prevent vanishing gradients.',
                note: 'Core FSRS retention card generated by AI Team.',
              },
            ],
          },
          null,
          2,
        ) +
        '\n```'
      )
    case 'mindmap.critique':
      return '### 批判性审视\n- **隐含假设**：标准注意力假设序列长度在二次复杂度可控范围内。\n- **追问**：稀疏/线性注意力在长上下文检索任务中如何权衡召回率？'
    case 'mindmap.synthesize':
      return (
        '```json\n' +
        JSON.stringify({
          children: [
            {
              title: 'AI 学习集全景总结',
              text: '本学习集覆盖了注意力公式推导、架构并行化与复习要点，建议下一步补充位置外推对比实验。',
              color: 'purple',
            },
          ],
        }) +
        '\n```'
      )
    case 'file.summarize':
    case 'file.review':
    case 'file.ask':
      return '### Library 文件 AI 分析\n已完成对目标文件的结构化梳理：核心逻辑清晰，建议补充边界输入校验与回归用例。'
    default:
      return '### AI 团队回复\n已基于 Library 上下文完成处理。'
  }
}

rl.on('line', (line) => {
  const request = JSON.parse(line)
  const p = request.params || {}
  const result = (value) => send({ id: request.id, result: value })
  if (request.id === undefined || !request.method) return

  switch (request.method) {
    case 'initialize':
      return result({ userAgent: 'library-agent-fixture' })
    case 'config/read':
      return result({ config: {} })
    case 'skills/list':
      return result({ data: [{ skills: [] }] })
    case 'mcpServerStatus/list':
      return result({ data: [] })
    case 'account/read':
      return result({ account: { type: 'apiKey' }, requiresOpenaiAuth: false })
    case 'account/rateLimits/read':
      return result({ rateLimits: { primary: { usedPercent: 5 } } })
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
      const work = hidden ? initialize(active).then(() => 'OK') : Promise.resolve(buildLibraryTaskReply(text))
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
