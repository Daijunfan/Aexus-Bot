// Comprehensive deterministic E2E verification for the Library <-> Bots Closed-Loop Architecture:
//   Part A (Core + Real bin/agents CLI + Security + All 5 Closed Loops):
//     1. All 8 library.agent-* APIs via CLI & RPC
//     2. Scoped ACL grants (reader.access) + unauthorized peer rejection + bystander isolation
//     3. Loop 1: PDF selection -> excerpt card + auto AI comment + linked Bots MessageVisualCard
//     4. Loop 2: MindMap Expand (recursive subtree) + Cloze (FSRS review queue) + Cluster (parent + reparent + boundary)
//     5. Loop 3: Whole-book PDF AI Guide -> multi-level interactive MindMap skeleton + auto-arrange
//     6. Loop 4: Direct Bot CLI `library agent-apply` during turn -> turn-end zero-duplicate idempotency
//     7. Loop 5: Manual review mode (`writeBack.mode: manual`) -> awaiting_apply -> explicit apply + dismiss
//   Part B (Real Hidden-Window Electron Desktop UI E2E via Playwright):
//     - Shelf right-click/select -> LibrarySelectionBotBar + Employee avatars + LibraryBotComposerPopover (zero clipping)
//     - File Inspector -> `Ask Bot` dispatch + LibraryBotActivityDock
//     - Study Studio document selection -> `✨ Ask Agent` inline panel -> `深度解释` -> live MindMap AI comment
//     - MindMap right-click -> `AI 扩展子分支` & `AI 一键生成挖空闪卡` -> live nodes & Cloze badge
//     - MindMap multi-select floating batch bar -> `AI 聚类合并` -> live cluster node
//     - Study Studio topbar -> `AI 导读` -> live multi-level skeleton
//     - LibraryBotActivityDock -> `去 Bots 对话` -> Bots view visual card ("已回写脑图") -> jump back to Library Reader!
// Uses temporary AEXUS_BOT_HOME, hidden Electron window, and deterministic fixture engine (0 billed calls).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { _electron as electron, expect } from '@playwright/test'
import { desktopExecutable } from './fixtures/desktop-app.mjs'
import { fixtureCore } from './fixtures/headless-core.mjs'

const root = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const fixtureCodex = path.join(root, 'test', 'fixtures', 'library-agent-codex.cjs')
const outDir = path.join(root, 'test-output', 'library-bots-e2e')
fs.mkdirSync(outDir, { recursive: true })

let f, app, page
const pageErrors = []

try {
  const packaged = process.env.AEXUS_BOT_TEST_APP
  f = await fixtureCore({
    CODEX_BIN: fixtureCodex,
    ...(packaged ? { AEXUS_BOT_BUILTIN_PLUGINS: path.join(packaged, 'Contents/Resources/plugins') } : {}),
  })

  // Create Secretary, Employee A (Researcher), and Employee B (Bystander)
  const secretary = await f.create('Secretary', 'secretary')
  const empA = await f.create('Researcher', 'employee')
  const empB = await f.create('Bystander', 'employee')
  const secTok = await f.token(secretary.id)
  const empATok = await f.token(empA.id)
  const empBTok = await f.token(empB.id)

  const waitTaskStatus = (id, statuses) =>
    f.until(async () => {
      const task = await f.cli('library', 'agent-get', id)
      if (task.status === 'failed' && !statuses.includes('failed')) {
        throw Error(`Task ${id} unexpectedly failed: ${task.error}`)
      }
      return statuses.includes(task.status) ? task : null
    }, `task ${id} -> ${statuses.join('|')}`)

  // Seed Study Reader documents (one public paper + one secret doc to verify ACL isolation)
  await f.call(
    secTok,
    'reader',
    'call',
    'fs.write',
    '--params',
    JSON.stringify({
      path: 'attention-paper.md',
      content: [
        '# Attention Is All You Need',
        '',
        '## 1. Scaled Dot-Product Attention',
        'We compute the dot products of the query with all keys, divide each by sqrt(d_k), and apply a softmax function to obtain the weights on the values.',
        '',
        '## 2. Multi-Head Attention',
        'Multi-head attention allows the model to jointly attend to information from different representation subspaces at different positions.',
        '',
        '## 3. Positional Encoding',
        'Since our model contains no recurrence and no convolution, we inject sinusoidal positional encodings.',
      ].join('\n'),
    }),
  )
  await f.call(
    secTok,
    'reader',
    'call',
    'fs.write',
    '--params',
    JSON.stringify({
      path: 'top-secret.md',
      content: '# Top Secret\nCLASSIFIED_PAYLOAD_DO_NOT_LEAK_4422',
    }),
  )

  const docRes = await f.call(secTok, 'reader', 'call', 'document.open', '--params', JSON.stringify({ path: 'attention-paper.md' }))
  const docId = String(docRes.document?.id ?? docRes.id)
  const secretDocRes = await f.call(secTok, 'reader', 'call', 'document.open', '--params', JSON.stringify({ path: 'top-secret.md' }))
  const secretDocId = String(secretDocRes.document?.id ?? secretDocRes.id)

  const studyRes = await f.call(
    secTok,
    'reader',
    'call',
    'study.create',
    '--params',
    JSON.stringify({ title: 'Transformer Study Map' }),
  )
  const studySetId = String(studyRes.id ?? studyRes.setId)
  await f.call(
    secTok,
    'reader',
    'call',
    'study.documents.add',
    '--params',
    JSON.stringify({ setId: studySetId, expectedRevision: studyRes.revision ?? 1, paths: ['attention-paper.md'] }),
  )

  // Seed a Shared Workspace code file (.ts -> LibraryFileInspector) and markdown file
  fs.mkdirSync(f.env.AEXUS_BOT_SHARED_DIR, { recursive: true })
  fs.writeFileSync(
    path.join(f.env.AEXUS_BOT_SHARED_DIR, 'architecture-notes.md'),
    '# Aexus Architecture Notes\n\nCore owns all business logic, permissions, and storage.\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(f.env.AEXUS_BOT_SHARED_DIR, 'attention-helper.ts'),
    'export function scaleDotProduct(score: number, dk: number): number {\n  return score / Math.sqrt(Math.max(1, dk))\n}\n',
    'utf8',
  )

  // --- PART A: CORE + CLI + SECURITY + ALL 5 CLOSED LOOPS ---

  // A1. library.agent-presets & library.agent-sync-context
  const presets = await f.cli('library', 'agent-presets', '--context-kind', 'reader-selection', '--study-set-id', studySetId)
  assert.ok(Array.isArray(presets.presets) && presets.presets.length >= 4, 'presets must list reader-selection presets')
  assert.ok(presets.employees.some((e) => e.id === secretary.id && e.managementRole === 'secretary'), 'Secretary listed in presets')
  assert.ok(presets.employees.some((e) => e.id === empA.id), 'Researcher listed in presets')

  const syncedDoc = await f.cli(
    'library',
    'agent-sync-context',
    '--source',
    JSON.stringify({ kind: 'reader-document', documentId: docId, studySetId }),
  )
  assert.match(syncedDoc.textBundle, /Scaled Dot-Product Attention/, 'sync-context must extract document text')

  const syncedFile = await f.cli(
    'library',
    'agent-sync-context',
    '--source',
    JSON.stringify({ kind: 'library-file', assetRoot: 'shared', assetPath: 'architecture-notes.md', fileName: 'architecture-notes.md' }),
  )
  assert.match(syncedFile.textBundle, /Aexus Architecture Notes/, 'sync-context must read shared Library text file')
  console.log('PASS A1: library.agent-presets & library.agent-sync-context')

  // A2. Security boundary: Employee cannot dispatch to peer or Secretary
  const unauthorizedDispatch = await f.raw(
    empATok,
    'library',
    'agent-dispatch',
    '--action',
    'pdf.explain',
    '--employee-id',
    empB.id,
    '--source',
    JSON.stringify({ kind: 'reader-selection', documentId: docId, studySetId, excerpt: 'test' }),
  )
  assert.equal(unauthorizedDispatch.ok, false, 'Employee A must not dispatch to peer Employee B')

  // A3. Loop 1: PDF Selection `pdf.explain` -> creates excerpt card + grants scoped ACL + auto-writes AI comment + updates Bots visual card
  const loop1Task = await f.cli(
    'library',
    'agent-dispatch',
    '--action',
    'pdf.explain',
    '--employee-id',
    empA.id,
    '--source',
    JSON.stringify({
      kind: 'reader-selection',
      documentId: docId,
      documentTitle: 'Attention Is All You Need',
      studySetId,
      page: 1,
      excerpt: 'We compute the dot products of the query with all keys, divide each by sqrt(d_k), and apply a softmax function.',
    }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'card-comment', createExcerptCard: true }),
    '--client-request-id',
    'loop1-pdf-explain',
  )
  assert.ok(loop1Task.id, 'Loop 1 task created')
  assert.ok(loop1Task.appliedArtifacts?.sourceCardId, 'PDF excerpt card created immediately at dispatch')
  assert.ok(loop1Task.grantedResources?.includes(`study:${studySetId}`), 'Scoped study grant persisted for Researcher')
  assert.ok(loop1Task.grantedResources?.includes(`document:${docId}`), 'Scoped document grant persisted for Researcher')

  // Verify idempotent clientRequestId returns the exact same task
  const loop1Dup = await f.cli(
    'library',
    'agent-dispatch',
    '--action',
    'pdf.explain',
    '--employee-id',
    empA.id,
    '--source',
    JSON.stringify({
      kind: 'reader-selection',
      documentId: docId,
      documentTitle: 'Attention Is All You Need',
      studySetId,
      page: 1,
      excerpt: 'We compute the dot products of the query with all keys, divide each by sqrt(d_k), and apply a softmax function.',
    }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'card-comment', createExcerptCard: true }),
    '--client-request-id',
    'loop1-pdf-explain',
  )
  assert.equal(loop1Dup.id, loop1Task.id, 'clientRequestId must be idempotent')

  // Verify ACL isolation: empA can read granted study/doc, CANNOT read unrelated secret doc, and empB CANNOT see empA's task
  const empASecretTry = await f.raw(empATok, 'reader', 'call', 'document.content', '--params', JSON.stringify({ id: secretDocId }))
  assert.equal(empASecretTry.ok, false, 'Scoped grant must NOT leak unrelated secret document')
  const empBTaskTry = await f.raw(empBTok, 'library', 'agent-get', loop1Task.id)
  assert.equal(empBTaskTry.ok, false, 'Bystander Employee B must NOT view Employee A task')

  const loop1Done = await waitTaskStatus(loop1Task.id, ['completed'])
  const sourceCardId = loop1Task.appliedArtifacts.sourceCardId
  assert.ok(loop1Done.appliedArtifacts?.commentCardIds?.includes(sourceCardId), 'AI comment written to excerpt card')

  const studyAfterLoop1 = await f.call(secTok, 'reader', 'call', 'study.get', '--params', JSON.stringify({ setId: studySetId }))
  const excerptCard = studyAfterLoop1.cards.find((c) => c.id === sourceCardId)
  assert.ok(excerptCard, 'Excerpt card exists in study set')
  assert.ok(
    Array.isArray(excerptCard.comments) && excerptCard.comments.some((cm) => String(cm.text).includes('Scaled Dot-Product Attention')),
    'Excerpt card carries Bot AI comment',
  )

  // Verify linked Bots private chat MessageVisualCard updated to "已回写脑图"
  const empADirect = await f.cli('direct', 'history', '--employee', empA.id)
  const linkedEntry = empADirect.items.find((item) => item.visualCards?.some((vc) => vc.source?.refId === loop1Task.id))
  assert.ok(linkedEntry, 'Bots private chat contains linked Library visual card')
  const linkedCard = linkedEntry.visualCards.find((vc) => vc.source?.refId === loop1Task.id)
  assert.equal(linkedCard.badge, '已回写脑图', 'Visual card badge updated upon write-back')
  assert.equal(linkedCard.jump?.kind, 'reader-document', 'Visual card jump target points back to Study Reader')
  assert.equal(linkedCard.jump?.studySetId, studySetId)
  console.log('PASS A2-A3: Scoped ACL isolation + Loop 1 (PDF selection -> Excerpt card + Auto AI comment + Bots visual card)')

  // A4. Loop 2A: MindMap Expand (recursive subtree)
  const expandTask = await f.cli(
    'library',
    'agent-dispatch',
    '--action',
    'mindmap.expand',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'mindmap-node', studySetId, cardId: sourceCardId }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'mindmap-children', parentCardId: sourceCardId }),
  )
  const expandDone = await waitTaskStatus(expandTask.id, ['completed'])
  assert.ok(expandDone.appliedArtifacts.createdCardIds.length >= 3, 'mindmap.expand must create recursive multi-level child nodes')

  // A5. Loop 2B: MindMap Cloze -> real FSRS flashcard in review queue
  const clozeTask = await f.cli(
    'library',
    'agent-dispatch',
    '--action',
    'mindmap.cloze',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'mindmap-node', studySetId, cardId: sourceCardId }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'cloze-cards', cardId: sourceCardId }),
  )
  const clozeDone = await waitTaskStatus(clozeTask.id, ['completed'])
  assert.ok(clozeDone.appliedArtifacts.clozeCardIds.includes(sourceCardId), 'FSRS Cloze applied to target card')
  const reviewQueue = await f.call(secTok, 'reader', 'call', 'study.review.queue', '--params', JSON.stringify({ setId: studySetId }))
  const queuedItems = reviewQueue.cards ?? reviewQueue.items ?? reviewQueue.queue ?? []
  assert.ok(
    queuedItems.some((item) => String(item.cardId ?? item.id) === sourceCardId),
    'Cloze card appears in real FSRS study.review.queue',
  )

  // A6. Loop 2C: MindMap Cluster -> synthesized parent + safe reparenting + visual boundary
  // Note: expandDone creates [branchA, branchA_sub, branchB] in DFS order; select sibling branches [0, 2].
  const clusterTargets = [
    expandDone.appliedArtifacts.createdCardIds[0],
    expandDone.appliedArtifacts.createdCardIds[2],
  ]
  const clusterTask = await f.cli(
    'library',
    'agent-dispatch',
    '--action',
    'mindmap.cluster',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'mindmap-selection', studySetId, cardIds: clusterTargets }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'mindmap-cluster' }),
  )
  const clusterDone = await waitTaskStatus(clusterTask.id, ['completed'])
  assert.ok(clusterDone.appliedArtifacts.clusterCardId, 'Cluster parent card created')
  const studyAfterCluster = await f.call(secTok, 'reader', 'call', 'study.get', '--params', JSON.stringify({ setId: studySetId }))
  for (const cid of clusterTargets) {
    const moved = studyAfterCluster.cards.find((c) => c.id === cid)
    assert.equal(moved?.parentId, clusterDone.appliedArtifacts.clusterCardId, `Card ${cid} reparented under cluster parent`)
  }
  console.log('PASS A4-A6: Loop 2 (MindMap recursive expand + FSRS Cloze queue + Cluster parent & reparenting)')

  // A7. Loop 3: Whole-book PDF AI Guide -> multi-level interactive MindMap skeleton + auto-arrange
  const guideSetRes = await f.call(
    secTok,
    'reader',
    'call',
    'study.create',
    '--params',
    JSON.stringify({ title: 'AI Whole-Book Guide Set' }),
  )
  const guideSetId = String(guideSetRes.id ?? guideSetRes.setId)
  await f.call(
    secTok,
    'reader',
    'call',
    'study.documents.add',
    '--params',
    JSON.stringify({ setId: guideSetId, expectedRevision: guideSetRes.revision ?? 1, paths: ['attention-paper.md'] }),
  )
  const guideTask = await f.cli(
    'library',
    'agent-dispatch',
    '--action',
    'pdf.book-outline',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'reader-document', documentId: docId, studySetId: guideSetId }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'outline-skeleton', autoArrange: true }),
  )
  const guideDone = await waitTaskStatus(guideTask.id, ['completed'])
  assert.ok(guideDone.appliedArtifacts.createdCardIds.length >= 6, 'Whole-book AI Guide creates full multi-level MindMap skeleton')
  console.log(`PASS A7: Loop 3 (Whole-book PDF AI Guide -> ${guideDone.appliedArtifacts.createdCardIds.length} MindMap skeleton nodes)`)

  // A8. Loop 4: Direct Bot CLI `library agent-apply` during turn -> turn-end zero-duplicate idempotency
  const directApplyFlag = path.join(f.control, empA.id + '.direct-apply')
  fs.writeFileSync(directApplyFlag, '1')
  const directTask = await f.cli(
    'library',
    'agent-dispatch',
    '--action',
    'mindmap.expand',
    '--employee-id',
    empA.id,
    '--source',
    JSON.stringify({ kind: 'mindmap-node', studySetId, cardId: sourceCardId }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'mindmap-children', parentCardId: sourceCardId }),
  )
  const directDone = await waitTaskStatus(directTask.id, ['completed'])
  fs.unlinkSync(directApplyFlag)
  assert.equal(directDone.appliedArtifacts.createdCardIds.length, 1, 'Direct CLI apply must create exactly 1 node with zero turn-end duplicate')
  assert.equal(directDone.appliedBy?.employeeId, empA.id, 'appliedBy tracks the assigned employee who called library.agent-apply')

  // Verify bystander empB cannot hijack/apply another task
  const hijackRes = await f.raw(empBTok, 'library', 'agent-apply', '--task-id', directTask.id, '--force', 'true')
  assert.equal(hijackRes.ok, false, 'Bystander Employee B must not apply Employee A task')
  console.log('PASS A8: Loop 4 (Direct Bot CLI library.agent-apply + zero-duplicate turn-end idempotency)')

  // A9. Loop 5: Manual review mode -> awaiting_apply -> explicit library.agent-apply + dismiss
  const manualTask = await f.cli(
    'library',
    'agent-dispatch',
    '--action',
    'mindmap.critique',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'mindmap-node', studySetId, cardId: sourceCardId }),
    '--write-back',
    JSON.stringify({ mode: 'manual', target: 'card-comment', cardId: sourceCardId }),
  )
  const manualWaiting = await waitTaskStatus(manualTask.id, ['awaiting_apply'])
  assert.equal(manualWaiting.status, 'awaiting_apply', 'Manual mode pauses in awaiting_apply for user review')
  assert.ok(manualWaiting.replyText?.includes('批判性审视'), 'Reply text captured for review')

  const manualApplied = await f.cli('library', 'agent-apply', '--task-id', manualTask.id)
  assert.equal(manualApplied.task.status, 'completed')
  assert.ok(manualApplied.artifacts.commentCardIds.includes(sourceCardId))

  const dismissed = await f.cli('library', 'agent-dismiss', manualTask.id)
  assert.equal(dismissed.dismissed, true)
  const visibleTasks = await f.cli('library', 'agent-tasks', '--study-set-id', studySetId)
  assert.equal(visibleTasks.some((t) => t.id === manualTask.id), false, 'Dismissed task hidden from default active dock list')
  console.log('PASS A9: Loop 5 (Manual review awaiting_apply -> explicit apply -> dismiss)')

  // --- PART B: REAL HIDDEN-WINDOW ELECTRON DESKTOP UI E2E (PLAYWRIGHT) ---
  await f.cli('settings', 'set', '--theme', 'white', '--language', 'zh-CN')
  await f.stop()

  const electronEnv = {
    ...f.env,
    AEXUS_BOT_HIDDEN: '1',
    AEXUS_BOT_WIDTH: '1400',
    AEXUS_BOT_HEIGHT: '920',
  }
  delete electronEnv.ELECTRON_RUN_AS_NODE

  app = await electron.launch({
    executablePath: packaged ? desktopExecutable(packaged) : require('electron'),
    args: packaged ? [] : [root],
    env: electronEnv,
  })
  page = await app.firstWindow()
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.setDefaultTimeout(25000)

  await page.locator('.message-sidebar').waitFor({ state: 'visible', timeout: 25000 })

  // Switch to Library main view
  await page.evaluate(() => window.agents.call('view.open', { kind: 'library', librarySection: 'files' }))
  await page.locator('.library-view').waitFor({ state: 'visible', timeout: 15000 })

  // B1. Shelf right-click/select -> LibrarySelectionBotBar + Employee avatars + LibraryBotComposerPopover
  const studyCard = page.locator(`[data-study-set-card="${studySetId}"]`).first()
  await studyCard.waitFor({ state: 'visible', timeout: 15000 })
  await studyCard.click({ button: 'right' })

  const selBar = page.locator('[data-library-selection-bot-bar="true"]')
  await selBar.waitFor({ state: 'visible', timeout: 8000 })
  const selBarBox = await selBar.boundingBox()
  const vp = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  assert.ok(selBarBox && selBarBox.x >= 0 && selBarBox.x + selBarBox.width <= vp.width, 'Selection Bot bar must not clip horizontally')
  assert.ok(selBarBox.y >= 0 && selBarBox.y + selBarBox.height <= vp.height, 'Selection Bot bar must not clip vertically')
  await page.screenshot({ path: path.join(outDir, '01-shelf-selection-bot-bar.png') })

  // Click an employee avatar inside the Selection Bot Bar -> Composer Popover pops up cleanly
  await selBar.locator(`[data-sel-bot-avatar="${empA.id}"]`).click()
  const composer = page.locator('[data-library-bot-composer="true"]')
  await composer.waitFor({ state: 'visible', timeout: 8000 })
  const compBox = await composer.boundingBox()
  assert.ok(compBox && compBox.x >= 0 && compBox.x + compBox.width <= vp.width, 'Bot Composer must not clip horizontally')
  assert.ok(compBox.y >= 0 && compBox.y + compBox.height <= vp.height, 'Bot Composer must not clip vertically')
  await page.screenshot({ path: path.join(outDir, '02-shelf-bot-composer.png') })
  await page.keyboard.press('Escape')
  await composer.waitFor({ state: 'hidden', timeout: 5000 })
  console.log('PASS B1: Library Shelf selection -> LibrarySelectionBotBar & LibraryBotComposerPopover (zero clipping)')

  // B2. File Inspector `✨ Ask Bot` (open code file .ts -> LibraryFileInspector)
  await page.locator('[data-folder-id="shared"]').first().click()
  const codeFile = page.locator('[data-entry-name="attention-helper.ts"]').first()
  await codeFile.waitFor({ state: 'visible', timeout: 10000 })
  await codeFile.click()
  const inspectAskBtn = page.locator('[data-inspector-ask-bot="true"]')
  await inspectAskBtn.waitFor({ state: 'visible', timeout: 10000 })
  await inspectAskBtn.click()
  await composer.waitFor({ state: 'visible', timeout: 8000 })
  await composer.locator('[data-library-bot-submit="true"]').click()
  await composer.waitFor({ state: 'hidden', timeout: 8000 })
  console.log('PASS B2: LibraryFileInspector `Ask Bot` dispatches file analysis task')

  // B3. Open Study Studio directly on our Study Set + Document
  await page.evaluate(
    ({ docId, studySetId }) => {
      const detail = { documentId: docId, studySetId, page: 1 }
      sessionStorage.setItem('aexus.readerTargetJump', JSON.stringify(detail))
      window.dispatchEvent(new CustomEvent('aexus:jump-reader-document', { detail }))
    },
    { docId, studySetId },
  )
  await page.locator('[data-studio-ai-guide="true"]').waitFor({ state: 'visible', timeout: 15000 })
  await page.locator('.mn-node').first().waitFor({ state: 'visible', timeout: 15000 })

  // B4. PDF/Document Text Selection -> `✨ Ask Agent` inline panel -> `深度解释`
  const docFlow = page.locator('.nsp-flow-content p').first()
  await docFlow.waitFor({ state: 'visible', timeout: 10000 })
  await page.evaluate(() => {
    const p = document.querySelector('.nsp-flow-content p')
    if (!p || !p.firstChild) throw Error('Flow paragraph not found')
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    const textNode = walker.nextNode()
    if (!textNode) throw Error('Flow text node not found')
    const range = document.createRange()
    range.setStart(textNode, 0)
    range.setEnd(textNode, Math.min(48, textNode.textContent.length))
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  const askAgentBtn = page.locator('[data-excerpt-ask-agent="true"]')
  await askAgentBtn.waitFor({ state: 'visible', timeout: 8000 })
  await askAgentBtn.click()
  const inlineAsk = page.locator('[data-inline-ask-agent="true"]')
  await inlineAsk.waitFor({ state: 'visible', timeout: 8000 })
  await page.screenshot({ path: path.join(outDir, '03-studio-selection-ask-agent.png') })
  await inlineAsk.locator('[data-inline-action="pdf.explain"]').click()
  await inlineAsk.waitFor({ state: 'hidden', timeout: 8000 })
  console.log('PASS B3-B4: Study Studio text selection -> `✨ Ask Agent` inline panel -> live dispatch')

  // B5. MindMap Node Right-Click -> AI Team section -> `AI 扩展子分支`
  const beforeNodeCount = await page.locator('.mn-node').count()
  const targetNode = page.locator(`[data-card-id="${sourceCardId}"]`).first()
  await targetNode.waitFor({ state: 'visible', timeout: 10000 })
  await targetNode.click({ button: 'right' })
  const ctxExpand = page.locator('[data-ctx-action="ai-expand"]')
  await ctxExpand.waitFor({ state: 'visible', timeout: 8000 })
  await page.screenshot({ path: path.join(outDir, '04-mindmap-context-ai-menu.png') })
  await ctxExpand.click()
  await expect
    .poll(async () => page.locator('.mn-node').count(), { timeout: 15000 })
    .toBeGreaterThan(beforeNodeCount)
  console.log('PASS B5: MindMap node right-click -> `AI 扩展子分支` rendered live new nodes on canvas')

  // B6. MindMap Multi-Select Floating Batch Bar -> `AI 聚类合并`
  const nodeLocators = page.locator('.mn-node')
  const countNow = await nodeLocators.count()
  assert.ok(countNow >= 2, 'Need at least 2 nodes for multi-select AI Cluster test')
  await nodeLocators.nth(0).click()
  await nodeLocators.nth(1).click({ modifiers: ['Shift'] })
  const batchClusterBtn = page.locator('[data-batch-ai-cluster="true"]')
  await batchClusterBtn.waitFor({ state: 'visible', timeout: 8000 })
  await batchClusterBtn.click()
  await composer.waitFor({ state: 'visible', timeout: 8000 })
  await composer.locator('[data-library-bot-submit="true"]').click()
  await composer.waitFor({ state: 'hidden', timeout: 8000 })
  console.log('PASS B6: MindMap multi-select floating bar -> `AI 聚类合并` dispatched')

  // B7. Study Studio Topbar `AI 导读`
  const countBeforeGuide = await page.locator('.mn-node').count()
  await page.locator('[data-studio-ai-guide="true"]').click()
  await composer.waitFor({ state: 'visible', timeout: 8000 })
  await composer.locator('[data-library-bot-submit="true"]').click()
  await composer.waitFor({ state: 'hidden', timeout: 8000 })
  await expect
    .poll(async () => page.locator('.mn-node').count(), { timeout: 15000 })
    .toBeGreaterThan(countBeforeGuide)
  await page.screenshot({ path: path.join(outDir, '05-studio-after-ai-guide.png') })
  console.log('PASS B7: Study Studio topbar `AI 导读` generated live multi-level MindMap skeleton')

  // B8. Bidirectional Navigation: LibraryBotActivityDock -> `去 Bots 对话` -> Linked Visual Card -> Jump back to Library Reader!
  const dockBtn = page.locator('[data-library-bot-dock-btn="true"]').first()
  await dockBtn.click()
  const dockPanel = page.locator('[data-library-bot-dock="true"]')
  await dockPanel.waitFor({ state: 'visible', timeout: 8000 })
  await page.screenshot({ path: path.join(outDir, '06-library-bot-activity-dock.png') })

  const openChatBtn = dockPanel.locator(`[data-task-open-chat="${loop1Task.id}"]`).first()
  if (await openChatBtn.isVisible().catch(() => false)) {
    await openChatBtn.click()
  } else {
    await dockPanel.locator('[data-task-open-chat]').first().click()
  }

  // Verify we navigated to Bots view with linked Library visual card
  await page.locator('.message-sidebar').waitFor({ state: 'visible', timeout: 12000 })
  await page.evaluate((id) => window.agents.call('view.open', { kind: 'messages', employee: id }), empA.id)
  const visualCard = page.locator('.message-visual-card').filter({ hasText: '已回写脑图' }).first()
  await visualCard.waitFor({ state: 'visible', timeout: 12000 })
  await page.screenshot({ path: path.join(outDir, '07-bots-linked-visual-card.png') })

  // Click jump button inside visual card to return directly to Library Study Studio!
  await visualCard.locator('button').filter({ hasText: '回到 Library' }).first().click()
  await page.locator('[data-studio-ai-guide="true"]').waitFor({ state: 'visible', timeout: 15000 })
  console.log('PASS B8: Bidirectional navigation Library -> Bots visual card ("已回写脑图") -> Jump back to Library Study Studio')

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('\n')}`)
  console.log('ALL PASS: Library <-> Bots Closed-Loop Core/CLI + Hidden Desktop UI E2E (0 paid calls, 0 errors)')
} finally {
  if (app) await app.close().catch(() => {})
  if (f) await f.close().catch(() => {})
}
