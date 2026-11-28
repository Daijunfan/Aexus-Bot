import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fixtureCore } from './fixtures/headless-core.mjs'

const bots = [
  { id: 'dot-1', nativeId: 'dot-profile-1', name: 'Primary Dot', provider: 'dots', kind: 'private' },
  { id: 'grok-1', nativeId: 'grok-1', name: 'Researcher', provider: 'grok', kind: 'private' },
]

const botsServer = http.createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const q = JSON.parse(raw || '{}')
  let result
  if (q.method === 'list') result = bots.filter((b) => b.provider === q.args.provider)
  else if (q.method === 'status') result = { issue: null, checkedAt: Date.now() }
  else if (q.method === 'messages') result = []
  else if (q.method === 'connect') result = bots.find((b) => (b.nativeId ?? b.id) === q.args.nativeId)
  else result = {}
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(result))
})
await new Promise((r) => botsServer.listen(0, '127.0.0.1', r))

let f
try {
  f = await fixtureCore({ AEXUS_BOT_TEST_BOTS_URL: `http://127.0.0.1:${botsServer.address().port}` })
  const rpc = async (token, cmd, args = {}) => {
    const reply = await f.request(token, cmd, args)
    assert.ok(reply.ok, `${cmd}: ${reply.error}`)
    return reply.data
  }
  const deny = async (token, cmd, args = {}) => {
    const reply = await f.request(token, cmd, args)
    assert.equal(reply.ok, false, `${cmd} must fail for unauthorized caller`)
  }

  // Create employees (no retired group.add!)
  const emp = await f.create('Coder', 'employee')
  const gov = await f.create('Gov', 'governor')
  const sec = await f.create('Sec', 'secretary')
  const empToken = await f.token(emp.id)
  const govToken = await f.token(gov.id)
  const secToken = await f.token(sec.id)

  const teamGroup = await rpc(null, 'chat.create', { name: 'Coders', members: [emp.id] })
  await rpc(null, 'bot.sync')
  const botList = await rpc(null, 'bot.list')
  const dot = botList.find((b) => b.bot.provider === 'dots')
  const grok = botList.find((b) => b.bot.provider === 'grok')
  assert.ok(dot && grok, 'Both synced bots exist')

  // 1. view.open({ kind: 'messages', chatId: bot.id }) normalizes to chats / dot-grok / chatId
  const redirected = await rpc(null, 'view.open', { kind: 'messages', chatId: dot.id })
  assert.equal(redirected.kind, 'chats')
  assert.equal(redirected.chatsSubpage, 'dot-grok')
  assert.equal(redirected.chatId, dot.id)

  // 2. CLI view select/open --subpage works and persists chatsSubpage + chatId
  const viaCliOpen = await f.cli('view', 'open', 'chats', '--subpage', 'dot-grok', '--chat', grok.id)
  assert.equal(viaCliOpen.kind, 'chats')
  assert.equal(viaCliOpen.chatsSubpage, 'dot-grok')
  assert.equal(viaCliOpen.chatId, grok.id)

  const viaCliWeb = await f.cli('view', 'select', 'chats', '--subpage', 'web')
  assert.equal(viaCliWeb.kind, 'chats')
  assert.equal(viaCliWeb.chatsSubpage, 'web')
  assert.equal(viaCliWeb.chatId, undefined)

  // Switching back to dot-grok via view.select restores saved grok.id
  const backToDotGrok = await f.cli('view', 'select', 'chats', '--subpage', 'dot-grok')
  assert.equal(backToDotGrok.kind, 'chats')
  assert.equal(backToDotGrok.chatsSubpage, 'dot-grok')
  assert.equal(backToDotGrok.chatId, grok.id)

  // 3. returnTo & view.close preserve chatsSubpage + chatId
  await rpc(null, 'view.open', { kind: 'settings' })
  const closed = await rpc(null, 'view.close')
  assert.equal(closed.kind, 'chats')
  assert.equal(closed.chatsSubpage, 'dot-grok')
  assert.equal(closed.chatId, grok.id)

  // 4. Stale message-navigation.json pointing to g.bot is sanitized on view.select('messages')
  const msgNavFile = path.join(f.env.AEXUS_BOT_HOME, 'message-navigation.json')
  fs.writeFileSync(msgNavFile, JSON.stringify({ desktop: { kind: 'messages', chatId: dot.id } }))
  const sanitized = await rpc(null, 'view.select', { id: 'messages' })
  assert.equal(sanitized.kind, 'messages')
  assert.equal(sanitized.chatId, undefined)

  // Regular agent group still opens in messages, and rejects chats
  const msgGroup = await rpc(null, 'view.open', { kind: 'messages', chatId: teamGroup.id })
  assert.equal(msgGroup.kind, 'messages')
  assert.equal(msgGroup.chatId, teamGroup.id)
  await deny(null, 'view.open', { kind: 'chats', chatId: teamGroup.id })

  // 5. chat.delete on active g.bot resets to chats / dot-grok
  await rpc(null, 'view.open', { kind: 'chats', chatsSubpage: 'dot-grok', chatId: dot.id })
  await rpc(null, 'chat.delete', { id: dot.id })
  const afterDelete = await rpc(null, 'view.get')
  assert.equal(afterDelete.kind, 'chats')
  assert.equal(afterDelete.chatsSubpage, 'dot-grok')
  assert.equal(afterDelete.chatId, undefined)

  // 6. messenger.directory --type outsource backward compatibility & employee:<botId> upload-begin
  const outDir = await rpc(null, 'messenger.directory', { type: 'outsource' })
  assert.ok(outDir.entries.some((e) => e.key === `group:${grok.id}`))
  const upload = await rpc(null, 'messenger.upload-begin', {
    conversation: `employee:${grok.id}`,
    name: 'note.txt',
    bytes: 5,
  })
  assert.ok(upload.id)

  // 7. Secretary vs Governor/Employee parity on Chats/Dot&Grok view & bot.*
  const secSelect = await rpc(secToken, 'view.select', { id: 'chats', chatsSubpage: 'dot-grok' })
  assert.equal(secSelect.kind, 'chats')
  const secOpen = await rpc(secToken, 'view.open', { kind: 'chats', chatsSubpage: 'dot-grok', chatId: grok.id })
  assert.equal(secOpen.chatId, grok.id)
  const secBots = await rpc(secToken, 'bot.list')
  assert.ok(secBots.some((b) => b.id === grok.id))

  await deny(govToken, 'view.select', { id: 'chats', chatsSubpage: 'dot-grok' })
  await deny(govToken, 'view.open', { kind: 'chats', chatsSubpage: 'dot-grok', chatId: grok.id })
  await deny(empToken, 'view.open', { kind: 'chats', chatsSubpage: 'dot-grok', chatId: grok.id })
  await deny(empToken, 'bot.sync')
  await deny(govToken, 'bot.sync')

  console.log('PASS dot-grok-decouple-core: view routing, stale message-nav sanitization, chat.delete reset, upload normalization, outsource directory, and Secretary parity')
} finally {
  await f?.close()
  botsServer.closeAllConnections()
  await new Promise((r) => botsServer.close(r))
}
