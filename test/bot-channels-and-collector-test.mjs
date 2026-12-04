// Verifies first-class Bots Channels (`chat.create --kind channel`, isolation, decoupling from News)
// and remote collector publication (`channel.publish` via HTTP collector endpoint without requestContext).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fixtureCore } from './fixtures/headless-core.mjs'

const root = path.resolve(import.meta.dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bot-channels-'))
const entry = path.join(temp, 'daemon.cjs')
fs.symlinkSync(path.join(root, 'node_modules'), path.join(temp, 'node_modules'), 'dir')

let f
try {
  await build({
    stdin: { contents: "import './src/main/daemon'", resolveDir: root, sourcefile: 'bot-channels-daemon.ts' },
    outfile: entry,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    define: { __AGENTS_PROJECT_ROOT__: JSON.stringify(root) },
    logLevel: 'silent',
  })

  f = await fixtureCore({}, entry)
  const rpc = async (cmd, args = {}) => {
    const res = await f.request(null, cmd, args)
    assert.ok(res.ok, `${cmd}: ${res.error}`)
    return res.data
  }
  const asEmployee = async (empId, cmd, args = {}) => {
    const token = await f.token(empId)
    return f.request(token, cmd, args)
  }

  const wsA = path.join(temp, 'ws-a')
  const wsB = path.join(temp, 'ws-b')
  fs.mkdirSync(wsA, { recursive: true })
  fs.mkdirSync(wsB, { recursive: true })

  const empA = await rpc('card.create', { title: 'Reporter A', engine: 'codex', cwd: wsA, model: 'gpt-6.2-astra', effort: 'low', skipInitialize: true })
  const empB = await rpc('card.create', { title: 'Reporter B', engine: 'codex', cwd: wsB, model: 'gpt-6.2-astra', effort: 'low', skipInitialize: true })

  // 1. Create a real Bots Channel & a normal Group
  const channel = await rpc('chat.create', { name: '金融投研简报', kind: 'channel', members: [empA.id, empB.id], ownerId: empA.id })
  const group = await rpc('chat.create', { name: '协作群', kind: 'group', members: [empA.id, empB.id], ownerId: empA.id })

  assert.equal(channel.kind, 'channel')
  assert.equal(channel.details?.messagePolicy?.employeeMessages, 'user-and-author')
  assert.equal(group.kind, undefined)

  // 2. Verify chat.list filtering
  const channels = await rpc('chat.list', { kind: 'channel' })
  const groups = await rpc('chat.list', { kind: 'group' })
  assert.deepEqual(channels.map((c) => c.id), [channel.id])
  assert.deepEqual(groups.map((g) => g.id), [group.id])

  // 3. Verify 100% decoupling from News channels
  const newsList = await rpc('channel.list', {})
  assert.equal(newsList.some((c) => c.name === '金融投研简报'), false)

  // 4. Verify peer isolation inside Bots Channel: Reporter A posts -> Operator sees it, Reporter A sees it, Reporter B does NOT see it!
  const postA = await asEmployee(empA.id, 'chat.post', { id: channel.id, text: '结论｜A的独立简报', kind: 'result', clientMessageId: 'test-a-1' })
  assert.ok(postA.ok, `empA chat.post failed: ${postA.error}`)
  const opHist = await rpc('chat.history', { id: channel.id, limit: 10 })
  assert.equal(opHist.messages.some((m) => m.text === '结论｜A的独立简报'), true)
  const histA = await asEmployee(empA.id, 'chat.history', { id: channel.id, limit: 10 })
  assert.ok(histA.ok)
  assert.equal(histA.data.messages.some((m) => m.text === '结论｜A的独立简报'), true)
  const histB = await asEmployee(empB.id, 'chat.history', { id: channel.id, limit: 10 })
  assert.ok(histB.ok)
  assert.equal(histB.data.messages.some((m) => m.text === '结论｜A的独立简报'), false, 'Peer employee must NOT see other employee posts in a Bots Channel')

  // 5. Verify messenger.directory bot-channels vs groups separation
  const dirCh = await rpc('messenger.directory', { type: 'bot-channels' })
  const dirGrp = await rpc('messenger.directory', { type: 'groups' })
  assert.deepEqual(dirCh.entries.map((e) => e.id), [channel.id])
  assert.deepEqual(dirGrp.entries.map((e) => e.id), [group.id])

  // 5b. Verify user cannot chat.send or forward into a Bots Channel, while employee chat.post succeeds
  await assert.rejects(
    () => rpc('chat.send', { id: channel.id, text: 'User should not post in channel' }),
    /read-only/i,
    'User chat.send into a Bots Channel must be rejected',
  )
  await assert.rejects(
    () => rpc('chat.post', { id: channel.id, text: 'Operator chat.post should fail', kind: 'message' }),
    /read-only/i,
    'Operator chat.post into a Bots Channel must be rejected',
  )
  const grpMsg = await rpc('chat.send', { id: group.id, text: 'Hello normal group', mentions: [] })
  assert.ok(grpMsg.id, 'User chat.send into normal group must still succeed')
  await assert.rejects(
    () => rpc('messenger.forward', {
      to: `group:${channel.id}`,
      messages: [{ conversation: `group:${group.id}`, id: grpMsg.id }],
      clientMessageId: 'fwd-to-channel-blocked-1',
    }),
    /read-only/i,
    'Forwarding into a Bots Channel must be rejected',
  )

  // 6. Verify HTTP collector channel.publish succeeds WITHOUT AsyncLocalStorage requestContext (bupt208 fix)
  const probe = net.createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  const settings = await rpc('channel.settings', { patch: { enabled: true, port } })
  assert.equal(settings.runtime.listening, true)
  const newsChan = await rpc('channel.create', { name: 'Telegram-Collector', engine: { kind: 'external', location: 'local', name: 'bupt208' } })
  const src = await rpc('channel.source-add', { plugin: 'telegram', locator: 'test_bupt208', channelId: newsChan.id })
  const collector = await rpc('channel.collector-add', { name: 'bupt208-test', channelId: newsChan.id })
  const httpRes = await fetch(`http://127.0.0.1:${port}/api/channels/collector`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${collector.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      cmd: 'channel.publish',
      args: {
        sourceId: src.id,
        externalId: 'bupt208-post-1',
        publishedAt: Date.now() - 5000,
        title: 'BUPT208 Recovery Test',
        body: 'Freshly crawled news item from bupt208.',
      },
    }),
  })
  const pubJson = await httpRes.json()
  assert.equal(httpRes.status, 200, `Collector HTTP status must be 200, got ${httpRes.status}: ${JSON.stringify(pubJson)}`)
  assert.equal(pubJson.ok, true, `Collector publish failed: ${JSON.stringify(pubJson)}`)
  assert.equal(pubJson.data.status, 'created')

  console.log('BOT_CHANNELS_AND_COLLECTOR_CORE_TEST: PASS')
} finally {
  if (f) await f.close().catch(() => {})
  fs.rmSync(temp, { recursive: true, force: true })
}
