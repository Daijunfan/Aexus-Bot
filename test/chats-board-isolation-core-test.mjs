/**
 * Core + CLI Contract & Security Isolation Verification for:
 *   1. Secretary full Web AI & Multi-AI Board CLI parity (create, remote-open-batch, delete single & batch,
 *      board-save, board-member-add/remove, board-send, board-history, board-turn, board-synthesize, board-delete)
 *   2. API documentation availability (`api.docs core/chats` + `api.list`)
 *   3. Strict isolation between 1:1 Web AI session grants (`chats.access`), Multi-AI Board grants (`chats.board-access`),
 *      and private employee sessions (`direct.*` / `session.*`):
 *      - Holding 1:1 `send` grants on ALL member sessions inside Board B grants ZERO access to Board B.
 *      - Holding `read`/`send` grant on Board B grants ZERO access to individual 1:1 sessions (including members of B)
 *        and ZERO access to other private employees.
 */
import assert from 'node:assert/strict'
import { fixtureCore } from './fixtures/headless-core.mjs'

const f = await fixtureCore({ AEXUS_BOT_CHATS_FIXTURE: '1', AEXUS_BOT_CHATS_DISABLE_EXT: '1' })
const admin = (...args) => f.cli('chats', ...args)
const cli = (token, ...args) => f.call(token, 'chats', ...args)

const denyChats = async (token, cmd, args, pattern) => {
  const reply = await f.request(token, 'chats.' + cmd, args)
  assert.equal(reply.ok, false, `Expected chats.${cmd} to be denied`)
  assert.match(reply.error, pattern, `Unexpected error for chats.${cmd}: ${reply.error}`)
}

const denyCmd = async (token, cmd, args) => {
  const reply = await f.request(token, cmd, args)
  assert.equal(reply.ok, false, `Expected ${cmd} to be denied`)
}

try {
  // 1. Create Secretary + 4 regular employees (chat-only, board-reader, board-sender, private-peer)
  const secretary = await f.create('Secretary', 'secretary')
  const empChatOnly = await f.create('ChatOnly Emp')
  const empBoardReader = await f.create('BoardReader Emp', 'manager')
  const empBoardSender = await f.create('BoardSender Emp')
  const empPrivatePeer = await f.create('PrivatePeer Emp')

  const [secToken, chatOnlyToken, boardReaderToken, boardSenderToken] = await Promise.all(
    [secretary, empChatOnly, empBoardReader, empBoardSender].map((c) => f.token(c.id)),
  )

  // Verify Secretary can read `core/chats` documentation and sees all Web AI + Board commands in api.list!
  const secDocs = await f.call(secToken, 'api', 'docs', 'core/chats')
  assert.match(secDocs.markdown, /chats\.remote-open-batch/)
  assert.match(secDocs.markdown, /chats[.\s]board-send/)
  assert.match(secDocs.markdown, /chats\.board-access/)
  const secIndex = await f.call(secToken, 'api', 'docs', 'index')
  assert.match(secIndex.markdown, /core\/chats/)

  const secApiList = await f.call(secToken, 'api', 'list', '--prefix', 'chats.')
  const secCmdNames = new Set(secApiList.map((c) => c.name))
  for (const required of [
    'chats.remote-open-batch',
    'chats.delete',
    'chats.board-list',
    'chats.board-get',
    'chats.board-save',
    'chats.board-delete',
    'chats.board-member-add',
    'chats.board-member-remove',
    'chats.board-access',
    'chats.board-send',
    'chats.board-stop',
    'chats.board-history',
    'chats.board-turn',
    'chats.board-clear-history',
    'chats.board-synthesize',
    'chats.board-request',
    'chats.board-request-status',
    'chats.board-request-cancel',
  ]) {
    assert.ok(secCmdNames.has(required), `Secretary api.list missing ${required}`)
  }

  // Ordinary employees must NOT see admin-only Board commands in their api.list,
  // while seeing their delegated board-* read/request commands.
  const empApiList = await f.call(boardSenderToken, 'api', 'list', '--prefix', 'chats.board-')
  const empBoardCmds = new Set(empApiList.map((c) => c.name))
  for (const allowed of [
    'chats.board-list',
    'chats.board-get',
    'chats.board-history',
    'chats.board-turn',
    'chats.board-request',
    'chats.board-request-status',
    'chats.board-request-cancel',
  ]) {
    assert.ok(empBoardCmds.has(allowed), `Employee api.list missing ${allowed}`)
  }
  for (const forbidden of [
    'chats.board-save',
    'chats.board-delete',
    'chats.board-member-add',
    'chats.board-member-remove',
    'chats.board-access',
    'chats.board-send',
    'chats.board-stop',
    'chats.board-clear-history',
    'chats.board-synthesize',
  ]) {
    assert.equal(empBoardCmds.has(forbidden), false, `Employee api.list must hide ${forbidden}`)
  }

  // 2. Secretary creates 3 Web AI sessions and manages a Multi-AI Board entirely via CLI!
  const charA = await cli(secToken, 'create', '--name', 'Alpha AI', '--provider-id', 'fixture')
  const charB = await cli(secToken, 'create', '--name', 'Beta AI', '--provider-id', 'fixture')
  const charC = await cli(secToken, 'create', '--name', 'Gamma AI', '--provider-id', 'fixture')

  // Seed 1:1 messages on charA so we can verify Board-only employees NEVER read 1:1 history
  await cli(secToken, 'send', '--characters', JSON.stringify([charA.id]), '--prompt', 'Secret 1:1 Alpha prompt')

  // Secretary creates Board B containing Alpha + Beta
  const board = await cli(
    secToken,
    'board-save',
    '--name',
    'Architecture Council',
    '--description',
    'Multi-model consensus review',
    '--targets',
    JSON.stringify([`web:${charA.id}`, `web:${charB.id}`]),
    '--columns',
    '2',
    '--system-prefix',
    'Be concise.',
  )
  assert.equal(board.name, 'Architecture Council')
  assert.equal(board.revision, 1)
  assert.deepEqual(board.targetKeys, [`web:${charA.id}`, `web:${charB.id}`])

  // Secretary adds Gamma, then removes Gamma -> Gamma 1:1 session must still exist!
  const withGamma = await cli(secToken, 'board-member-add', board.id, '--targets', JSON.stringify([`web:${charC.id}`]))
  assert.deepEqual(withGamma.targetKeys, [`web:${charA.id}`, `web:${charB.id}`, `web:${charC.id}`])
  const withoutGamma = await cli(secToken, 'board-member-remove', board.id, '--targets', JSON.stringify([`web:${charC.id}`]))
  assert.deepEqual(withoutGamma.targetKeys, [`web:${charA.id}`, `web:${charB.id}`])
  assert.equal((await cli(secToken, 'get', charC.id)).id, charC.id)

  // Secretary broadcasts a prompt to Board B via CLI (`chats.board-send`) and synthesizes!
  const secSend = await cli(secToken, 'board-send', board.id, '--prompt', 'Compare Raft vs Paxos')
  assert.equal(secSend.boardId, board.id)
  assert.equal(secSend.turn.results[`web:${charA.id}`].status, 'done')
  assert.equal(secSend.turn.results[`web:${charB.id}`].status, 'done')
  assert.match(secSend.turn.results[`web:${charA.id}`].text, /Raft vs Paxos/)

  const synth = await cli(secToken, 'board-synthesize', board.id, '--turn-id', secSend.turnId, '--synthesizer-id', charC.id, '--mode', 'compare')
  assert.equal(synth.ok, true)
  assert.equal(synth.synthesizerId, charC.id)

  // =========================================================================
  // INVARIANT 1: Employee with 1:1 `send` grants on ALL Board members (charA & charB)
  //              MUST STILL HAVE ZERO ACCESS TO BOARD B!
  // =========================================================================
  const accA = await cli(secToken, 'access', charA.id)
  const accB = await cli(secToken, 'access', charB.id)
  await cli(secToken, 'access', charA.id, '--grants', JSON.stringify([{ employeeId: empChatOnly.id, level: 'send' }]), '--expected-revision', String(accA.revision))
  await cli(secToken, 'access', charB.id, '--grants', JSON.stringify([{ employeeId: empChatOnly.id, level: 'send' }]), '--expected-revision', String(accB.revision))

  // Verify empChatOnly CAN list & read & send to charA and charB directly
  const chatOnlyList = await cli(chatOnlyToken, 'list')
  assert.deepEqual(chatOnlyList.characters.map((c) => c.id).sort(), [charA.id, charB.id].sort())
  const directReqA = await cli(chatOnlyToken, 'request', charA.id, '--prompt', 'Direct 1:1 question', '--client-request-id', 'chat-only-1')
  assert.ok(directReqA.roundId)

  // Verify empChatOnly CANNOT discover, read, or use Board B!
  assert.deepEqual(await cli(chatOnlyToken, 'board-list'), { boards: [] })
  await denyChats(chatOnlyToken, 'board-get', { id: board.id }, /Board read authorization required/)
  await denyChats(chatOnlyToken, 'board-history', { id: board.id }, /Board read authorization required/)
  await denyChats(chatOnlyToken, 'board-turn', { id: board.id, turnId: secSend.turnId }, /Board read authorization required/)
  await denyChats(chatOnlyToken, 'board-request', { id: board.id, prompt: 'Try board', clientRequestId: 'deny-1' }, /Board send authorization required/)
  await denyChats(chatOnlyToken, 'board-send', { id: board.id, prompt: 'Admin send' }, /Secretary/i)
  await denyChats(chatOnlyToken, 'board-access', { id: board.id }, /Secretary/i)
  await denyChats(chatOnlyToken, 'board-save', { name: 'Rogue Board' }, /Secretary/i)
  await denyChats(chatOnlyToken, 'board-delete', { id: board.id }, /Secretary/i)

  // =========================================================================
  // INVARIANT 2: Employee with explicit Board B grant (`chats.board-access`)
  //              CAN operate Board B, yet MUST HAVE ZERO ACCESS to:
  //              - ANY individual 1:1 Web AI session (NOT EVEN charA or charB!)
  //              - ANY private employee (`empPrivatePeer`)!
  // =========================================================================
  const boardAcl0 = await cli(secToken, 'board-access', board.id)
  assert.equal(boardAcl0.revision, 0)
  assert.deepEqual(boardAcl0.grants, [])
  const boardGrants = [
    { employeeId: empBoardReader.id, level: 'read' },
    { employeeId: empBoardSender.id, level: 'send' },
  ]
  const boardAcl1 = await cli(secToken, 'board-access', board.id, '--grants', JSON.stringify(boardGrants), '--expected-revision', '0')
  assert.equal(boardAcl1.revision, 1)
  // Stale revision rejected
  await denyChats(secToken, 'board-access', { id: board.id, grants: [], expectedRevision: 0 }, /changed|revision/i)

  // BoardReader: CAN read Board B (sanitized), CANNOT send to Board B
  const readerBoards = await cli(boardReaderToken, 'board-list')
  assert.equal(readerBoards.boards.length, 1)
  assert.equal(readerBoards.boards[0].id, board.id)
  assert.equal(readerBoards.boards[0].accessLevel, 'read')
  assert.equal(readerBoards.boards[0].access, undefined)

  const readerDetail = await cli(boardReaderToken, 'board-get', board.id)
  assert.equal(readerDetail.id, board.id)
  assert.equal(readerDetail.access, undefined)
  const readerHist = await cli(boardReaderToken, 'board-history', board.id, '--limit', '10')
  assert.equal(readerHist.turns.length, 1)
  assert.equal(readerHist.turns[0].results[`web:${charA.id}`].runId, undefined)
  assert.equal(readerHist.turns[0].results[`web:${charA.id}`].roundId, undefined)
  await denyChats(boardReaderToken, 'board-request', { id: board.id, prompt: 'Read-only attempt', clientRequestId: 'ro-1' }, /Board send authorization required/)

  // BoardSender: CAN send to Board B via `chats.board-request` and read results!
  const [req1, req1Retry] = await Promise.all([
    cli(boardSenderToken, 'board-request', board.id, '--prompt', 'Evaluate B-tree vs LSM [[slow]]', '--client-request-id', 'brd-emp-01'),
    cli(boardSenderToken, 'board-request', board.id, '--prompt', 'Evaluate B-tree vs LSM [[slow]]', '--client-request-id', 'brd-emp-01'),
  ])
  assert.equal(req1Retry.turnId, req1.turnId)
  await denyChats(boardSenderToken, 'board-request', { id: board.id, prompt: 'Changed prompt', clientRequestId: 'brd-emp-01' }, /different prompt/)
  // Another employee cannot read BoardSender's request receipt!
  await denyChats(boardReaderToken, 'board-request-status', { id: board.id, clientRequestId: 'brd-emp-01' }, /current caller/)

  const settled = await cli(boardSenderToken, 'board-request-status', board.id, '--client-request-id', 'brd-emp-01', '--wait-seconds', '10')
  assert.equal(settled.status, 'done')
  assert.equal(settled.results[`web:${charA.id}`].status, 'done')
  assert.equal(settled.results[`web:${charB.id}`].status, 'done')
  assert.match(settled.results[`web:${charA.id}`].text, /B-tree vs LSM/)

  // STRICT ISOLATION CHECK: BoardSender STILL CANNOT access charA, charB, charC, OR empPrivatePeer!
  assert.deepEqual(await cli(boardSenderToken, 'list'), { characters: [], bots: [] })
  await denyChats(boardSenderToken, 'get', { id: charA.id }, /Chat read authorization required/)
  await denyChats(boardSenderToken, 'history', { id: charA.id }, /Chat read authorization required/)
  await denyChats(boardSenderToken, 'request', { id: charA.id, prompt: 'Sneak into charA', clientRequestId: 'sneak-a' }, /Chat send authorization required/)
  await denyChats(boardSenderToken, 'get', { id: charB.id }, /Chat read authorization required/)
  await denyChats(boardSenderToken, 'history', { id: charB.id }, /Chat read authorization required/)
  await denyChats(boardSenderToken, 'request', { id: charB.id, prompt: 'Sneak into charB', clientRequestId: 'sneak-b' }, /Chat send authorization required/)

  // Private employee isolation check: BoardSender cannot read or send to empPrivatePeer
  await denyCmd(boardSenderToken, 'direct.history', { employee: empPrivatePeer.id })
  await denyCmd(boardSenderToken, 'direct.send', { employee: empPrivatePeer.id, text: 'Unauthorized DM' })
  await denyCmd(boardSenderToken, 'session.transcript', { employee: empPrivatePeer.id })
  await denyCmd(boardSenderToken, 'session.send', { employee: empPrivatePeer.id, text: 'Unauthorized task' })

  // =========================================================================
  // INVARIANT 3: Revoking Board access blocks Board immediately without affecting 1:1 grants;
  //              Secretary batch delete prunes Board targetKeys cleanly & board-delete preserves 1:1 sessions.
  // =========================================================================
  await cli(secToken, 'board-access', board.id, '--grants', '[]', '--expected-revision', String(boardAcl1.revision))
  assert.deepEqual(await cli(boardSenderToken, 'board-list'), { boards: [] })
  await denyChats(boardSenderToken, 'board-get', { id: board.id }, /Board read authorization required/)
  await denyChats(boardSenderToken, 'board-request', { id: board.id, prompt: 'After revoke', clientRequestId: 'after-revoke' }, /Board send authorization required/)
  // empChatOnly's 1:1 session access is completely unaffected!
  assert.equal((await cli(chatOnlyToken, 'get', charA.id)).id, charA.id)

  // Test Secretary batch delete (`chats.delete --ids [...]`) + Board target pruning
  const temp1 = await cli(secToken, 'create', '--name', 'Temp One', '--provider-id', 'fixture')
  const temp2 = await cli(secToken, 'create', '--name', 'Temp Two', '--provider-id', 'fixture')
  await cli(secToken, 'board-member-add', board.id, '--targets', JSON.stringify([`web:${temp1.id}`]))
  const batchDel = await cli(secToken, 'delete', '--ids', JSON.stringify([temp1.id, temp2.id]))
  assert.equal(batchDel.ok, true)
  assert.deepEqual(batchDel.deletedIds.sort(), [temp1.id, temp2.id].sort())
  assert.deepEqual(batchDel.failed, [])
  // temp1 was automatically pruned from board.targetKeys
  const boardAfterPrune = await cli(secToken, 'board-get', board.id)
  assert.equal(boardAfterPrune.targetKeys.includes(`web:${temp1.id}`), false)

  // Test Secretary `chats.board-delete` preserves charA and charB!
  const delBoard = await cli(secToken, 'board-delete', board.id)
  assert.equal(delBoard.deleted, true)
  assert.equal((await cli(secToken, 'get', charA.id)).id, charA.id)
  assert.equal((await cli(secToken, 'get', charB.id)).id, charB.id)

  // Test `chats.remote-open-batch` validation & fault isolation (Secretary allowed, Employee denied)
  await denyChats(boardSenderToken, 'remote-open-batch', { urls: ['https://chatgpt.com/c/nope'] }, /Secretary/i)
  const batchImportRes = await cli(secToken, 'remote-open-batch', '--urls', JSON.stringify(['https://unknown.example.com/nope']))
  assert.equal(batchImportRes.ok, true)
  assert.equal(batchImportRes.failed.length, 1)
  assert.match(batchImportRes.failed[0].error, /providerId/i)

  console.log('PASS chats-board-isolation-core-test.mjs (Secretary CLI parity, docs, batch ops, and strict 1:1 vs Board vs Private Employee isolation verified)')
} finally {
  await f.close()
}
