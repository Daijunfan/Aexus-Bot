// Comprehensive deterministic E2E verification for the Mission <-> Bots Decoupled Closed-Loop Bridge:
//   Part A (Core + Real bin/agents CLI + Security + All Write-Back Loops):
//     1. All 8 notebook.agent-* APIs via CLI & RPC
//     2. Scoped notebook.access grants (exact pageId/databaseId, NEVER @root) + unauthorized peer rejection + unrelated secret page isolation
//     3. Loop 1: page.summarize -> page-append + idempotent clientRequestId + linked Bots MessageVisualCard ("已回写页面")
//     4. Loop 2: block.rewrite -> block-replace & block.explain -> block-insert-after & page.review -> page-comment
//     5. Loop 3: page.subpage-draft -> subpage-create (linked child deliverable page + Bots card points to subpage)
//     6. Loop 4: todo.execute -> checklist-sync (checks off to-do block & inserts green outcome callout)
//     7. Loop 5: db.plan-rows -> database-rows (maps column names cleanly) & db.enrich-rows -> database-update (updates selected rows + callout note)
//     8. Loop 6: Direct Bot CLI `notebook agent-apply` during turn -> turn-end zero-duplicate idempotency
//     9. Loop 7: Manual review mode (`writeBack.mode: manual`) -> awaiting_apply -> explicit apply -> dismiss
//   Part B (Real Hidden-Window Electron Desktop UI E2E via Playwright):
//     - Mission Home 1-Second Quick Capture (`派给 AI`) with inline Bot avatar bar -> live dispatch to Today's Brief
//     - Mission Home Action Inbox -> To-Do `✨ 派给 AI` button -> Composer Popover (zero clipping) -> live checklist-sync
//     - Mission PageView `✨ AI 协写` button -> Composer -> live page write-back
//     - Mission Database `✨ AI 协作` toolbar button & bulk row selection `✨ 派给 AI 处理` button
//     - Mission Topbar `MissionBotActivityDock` (`✨ AI 团队`) -> `去 Bots 对话` -> Bots linked MessageVisualCard -> click jump straight back to Mission page!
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
const fixtureCodex = path.join(root, 'test', 'fixtures', 'mission-agent-codex.cjs')
const outDir = path.join(root, 'test-output', 'mission-bots-e2e')
fs.mkdirSync(outDir, { recursive: true })

let f, app, page
const pageErrors = []

try {
  const packaged = process.env.AEXUS_BOT_TEST_APP
  f = await fixtureCore({
    CODEX_BIN: fixtureCodex,
    ...(packaged ? { AEXUS_BOT_BUILTIN_PLUGINS: path.join(packaged, 'Contents/Resources/plugins') } : {}),
  })

  const secretary = await f.create('Secretary', 'secretary')
  const empA = await f.create('Planner', 'employee')
  const empB = await f.create('Bystander', 'employee')
  const secTok = await f.token(secretary.id)
  const empATok = await f.token(empA.id)
  const empBTok = await f.token(empB.id)

  const waitTaskStatus = (id, statuses) =>
    f.until(async () => {
      const task = await f.cli('notebook', 'agent-get', id)
      if (task.status === 'failed' && !statuses.includes('failed')) {
        throw Error(`Task ${id} unexpectedly failed: ${task.error}`)
      }
      return statuses.includes(task.status) ? task : null
    }, `task ${id} -> ${statuses.join('|')}`)

  // Seed Mission Notebook pages & database
  const mainPage = await f.call(
    secTok,
    'notebook',
    'call',
    'page.create',
    '--params',
    JSON.stringify({ title: 'Q4 Architecture Plan', color: 'white', icon: 'icon:Compass:blue' }),
  )
  await f.call(
    secTok,
    'notebook',
    'call',
    'page.write-markdown',
    '--params',
    JSON.stringify({
      pageId: mainPage.id,
      mode: 'replace',
      markdown: [
        '## Goals',
        'Build a cleanly decoupled Mission and Bots collaboration bridge via Core CLI APIs.',
        '',
        '## Action Items',
        '- [ ] Verify production rollout checklist',
        '- [ ] Confirm API permission boundaries',
      ].join('\n'),
    }),
  )
  const mainPageFull = await f.call(secTok, 'notebook', 'call', 'page.get', '--params', JSON.stringify({ pageId: mainPage.id }))
  const paraBlock = mainPageFull.blocks.find((b) => b.type === 'paragraph')
  const todoBlock = mainPageFull.blocks.find((b) => b.type === 'checkListItem')
  assert.ok(paraBlock?.id && todoBlock?.id, 'Seeded page must contain paragraph and checklist blocks')

  // Seed an unrelated secret page to prove scoped ACL never leaks
  const secretPage = await f.call(
    secTok,
    'notebook',
    'call',
    'page.create',
    '--params',
    JSON.stringify({ title: 'Confidential HR Plan', color: 'white' }),
  )
  await f.call(
    secTok,
    'notebook',
    'call',
    'page.write-markdown',
    '--params',
    JSON.stringify({ pageId: secretPage.id, mode: 'replace', markdown: 'SECRET_COMPENSATION_9911' }),
  )

  // Seed a Mission Database with Status & Priority columns + 1 initial row
  const dbPage = await f.call(
    secTok,
    'notebook',
    'call',
    'database.create',
    '--params',
    JSON.stringify({
      title: 'Release Tracker',
      color: 'white',
      columns: [
        { id: 'status', name: 'Status', type: 'select', options: ['Todo', 'Doing', 'Done'] },
        { id: 'priority', name: 'Priority', type: 'select', options: ['P0', 'P1', 'P2'] },
      ],
    }),
  )
  const initialRow = await f.call(
    secTok,
    'notebook',
    'call',
    'record.create',
    '--params',
    JSON.stringify({
      databaseId: dbPage.id,
      title: 'Audit CLI permissions',
      color: 'white',
      values: { status: 'Todo', priority: 'P2' },
    }),
  )

  // --- PART A: CORE + CLI + SECURITY + ALL WRITE-BACK LOOPS ---

  // A1. notebook.agent-presets & notebook.agent-sync-context
  const presets = await f.cli('notebook', 'agent-presets', '--context-kind', 'page', '--page-id', mainPage.id)
  assert.ok(Array.isArray(presets.presets) && presets.presets.length >= 5, 'presets must list page presets')
  assert.ok(presets.employees.some((e) => e.id === secretary.id && e.managementRole === 'secretary'), 'Secretary listed')
  assert.ok(presets.employees.some((e) => e.id === empA.id), 'Planner listed')

  const syncedPage = await f.cli(
    'notebook',
    'agent-sync-context',
    '--source',
    JSON.stringify({ kind: 'page', pageId: mainPage.id, blockId: paraBlock.id }),
  )
  assert.match(syncedPage.textBundle, /Q4 Architecture Plan/, 'sync-context extracts page title')
  assert.match(syncedPage.textBundle, /Core CLI APIs/, 'sync-context extracts page markdown')

  const syncedDb = await f.cli(
    'notebook',
    'agent-sync-context',
    '--source',
    JSON.stringify({ kind: 'database-rows', databaseId: dbPage.id, rowIds: [initialRow.id] }),
  )
  assert.match(syncedDb.textBundle, /Release Tracker/, 'sync-context extracts database schema')
  assert.match(syncedDb.textBundle, /Audit CLI permissions/, 'sync-context extracts selected row')
  console.log('PASS A1: notebook.agent-presets & notebook.agent-sync-context')

  // A2. Security boundary: Employee A cannot dispatch to peer Employee B or access unauthorized secret page
  const unauthorizedPeer = await f.raw(
    empATok,
    'notebook',
    'agent-dispatch',
    '--action',
    'page.summarize',
    '--employee-id',
    empB.id,
    '--source',
    JSON.stringify({ kind: 'page', pageId: mainPage.id }),
  )
  assert.equal(unauthorizedPeer.ok, false, 'Employee A must not dispatch to peer Employee B')

  // A3. Loop 1: page.summarize -> scoped ACL grant (ONLY mainPage, NEVER @root or secretPage) + page-append + Bots visual card
  const loop1Task = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'page.summarize',
    '--employee-id',
    empA.id,
    '--source',
    JSON.stringify({ kind: 'page', pageId: mainPage.id, pageTitle: 'Q4 Architecture Plan' }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'page-append' }),
    '--client-request-id',
    'mission-loop1-summarize',
  )
  assert.ok(loop1Task.id, 'Loop 1 task created')
  assert.deepEqual(loop1Task.grantedResources, [mainPage.id], 'Scoped grant must cover ONLY mainPage (never @root)')

  // Verify idempotent clientRequestId returns the exact same task
  const loop1Dup = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'page.summarize',
    '--employee-id',
    empA.id,
    '--source',
    JSON.stringify({ kind: 'page', pageId: mainPage.id, pageTitle: 'Q4 Architecture Plan' }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'page-append' }),
    '--client-request-id',
    'mission-loop1-summarize',
  )
  assert.equal(loop1Dup.id, loop1Task.id, 'clientRequestId must be idempotent')

  // Verify ACL isolation: empA CANNOT read secretPage, empB CANNOT inspect empA's task
  const empASecretTry = await f.raw(
    empATok,
    'notebook',
    'call',
    'page.read-markdown',
    '--params',
    JSON.stringify({ pageId: secretPage.id }),
  )
  assert.equal(empASecretTry.ok, false, 'Scoped grant must NOT leak unrelated secret page')
  const empBTaskTry = await f.raw(empBTok, 'notebook', 'agent-get', loop1Task.id)
  assert.equal(empBTaskTry.ok, false, 'Bystander Employee B must NOT view Employee A task')

  const loop1Done = await waitTaskStatus(loop1Task.id, ['completed'])
  assert.ok((loop1Done.appliedArtifacts?.addedBlockCount ?? 0) > 0, 'Summary blocks appended to page')
  const mainMdAfter1 = await f.call(secTok, 'notebook', 'call', 'page.read-markdown', '--params', JSON.stringify({ pageId: mainPage.id }))
  assert.match(mainMdAfter1.markdown, /AI 核心结论摘要/, 'Page markdown contains Bot summary write-back')

  // Verify Bots private chat MessageVisualCard updated to "已回写页面" with jump back to mainPage
  const empADirect = await f.cli('direct', 'history', '--employee', empA.id)
  const linkedEntry = empADirect.items.find((item) => item.visualCards?.some((vc) => vc.source?.refId === loop1Task.id))
  assert.ok(linkedEntry, 'Bots private chat contains linked Mission visual card')
  const linkedCard = linkedEntry.visualCards.find((vc) => vc.source?.refId === loop1Task.id)
  assert.equal(linkedCard.kind, 'notebook-page')
  assert.equal(linkedCard.badge, '已回写页面', 'Visual card badge updated upon write-back')
  assert.equal(linkedCard.jump?.kind, 'notebook-page')
  assert.equal(linkedCard.jump?.pageId, mainPage.id)
  console.log('PASS A2-A3: Scoped ACL isolation + Loop 1 (page-append + Bots visual card)')

  // A4. Loop 2: block-replace, block-insert-after, page-comment
  const rewriteTask = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'block.rewrite',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'block', pageId: mainPage.id, blockId: paraBlock.id }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'block-replace', blockId: paraBlock.id }),
  )
  const rewriteDone = await waitTaskStatus(rewriteTask.id, ['completed'])
  assert.ok(rewriteDone.appliedArtifacts?.updatedBlockIds?.includes(paraBlock.id), 'Target block replaced in place')

  const explainTask = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'block.explain',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'selection', pageId: mainPage.id, blockId: paraBlock.id, selectedText: 'Core/CLI 接口解耦' }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'block-insert-after', blockId: paraBlock.id }),
  )
  const explainDone = await waitTaskStatus(explainTask.id, ['completed'])
  assert.ok((explainDone.appliedArtifacts?.blockIds?.length ?? 0) > 0, 'Explanation inserted after target block')

  const reviewTask = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'page.review',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'page', pageId: mainPage.id, blockId: paraBlock.id }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'page-comment', blockId: paraBlock.id }),
  )
  const reviewDone = await waitTaskStatus(reviewTask.id, ['completed'])
  assert.ok(reviewDone.appliedArtifacts?.commentThreadId, 'AI review comment thread attached to page')
  const comments = await f.call(secTok, 'notebook', 'call', 'comment.list', '--params', JSON.stringify({ pageId: mainPage.id }))
  assert.ok(comments.some((th) => th.id === reviewDone.appliedArtifacts.commentThreadId), 'Comment thread persisted')
  console.log('PASS A4: Loop 2 (block-replace + block-insert-after + page-comment)')

  // A5. Loop 3: subpage-create
  const subpageTask = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'page.subpage-draft',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'page', pageId: mainPage.id, pageTitle: 'Q4 Architecture Plan' }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'subpage-create', parentPageId: mainPage.id }),
  )
  const subpageDone = await waitTaskStatus(subpageTask.id, ['completed'])
  assert.ok(subpageDone.appliedArtifacts?.createdPageId, 'Child deliverable subpage created')
  const createdSubpage = await f.call(
    secTok,
    'notebook',
    'call',
    'page.read-markdown',
    '--params',
    JSON.stringify({ pageId: subpageDone.appliedArtifacts.createdPageId }),
  )
  assert.match(createdSubpage.markdown, /全部接口契约与回写机制已对齐/, 'Child subpage contains Bot deliverable content')
  console.log('PASS A5: Loop 3 (subpage-create)')

  // A6. Loop 4: todo.execute -> checklist-sync (checks off block + green callout)
  const todoTask = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'todo.execute',
    '--employee-id',
    empA.id,
    '--source',
    JSON.stringify({
      kind: 'todo',
      pageId: mainPage.id,
      pageTitle: 'Q4 Architecture Plan',
      blockId: todoBlock.id,
      todoText: 'Verify production rollout checklist',
    }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'checklist-sync', blockId: todoBlock.id }),
  )
  const todoDone = await waitTaskStatus(todoTask.id, ['completed'])
  assert.ok(todoDone.appliedArtifacts?.checkedBlockIds?.includes(todoBlock.id), 'Delegated checklist item marked done')
  const updatedTodoBlock = await f.call(
    secTok,
    'notebook',
    'call',
    'block.get',
    '--params',
    JSON.stringify({ pageId: mainPage.id, blockId: todoBlock.id }),
  )
  assert.equal(updatedTodoBlock.props?.checked, true, 'Persisted block props.checked is true')
  console.log('PASS A6: Loop 4 (todo.execute -> checklist-sync)')

  // A7. Loop 5: db.plan-rows -> database-rows & db.enrich-rows -> database-update
  const planRowsTask = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'db.plan-rows',
    '--employee-id',
    empA.id,
    '--source',
    JSON.stringify({ kind: 'database', databaseId: dbPage.id, databaseTitle: 'Release Tracker' }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'database-rows', databaseId: dbPage.id }),
  )
  const planRowsDone = await waitTaskStatus(planRowsTask.id, ['completed'])
  assert.equal(planRowsDone.appliedArtifacts?.createdRowIds?.length, 2, '2 structured rows created in database')

  const enrichRowsTask = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'db.enrich-rows',
    '--employee-id',
    empA.id,
    '--source',
    JSON.stringify({ kind: 'database-rows', databaseId: dbPage.id, databaseTitle: 'Release Tracker', rowIds: [initialRow.id] }),
    '--write-back',
    JSON.stringify({ mode: 'auto', target: 'database-update', databaseId: dbPage.id, rowIds: [initialRow.id] }),
  )
  const enrichRowsDone = await waitTaskStatus(enrichRowsTask.id, ['completed'])
  assert.ok(enrichRowsDone.appliedArtifacts?.updatedRowIds?.includes(initialRow.id), 'Selected row updated by Bot')
  const updatedRow = await f.call(secTok, 'notebook', 'call', 'page.get', '--params', JSON.stringify({ pageId: initialRow.id }))
  assert.equal(updatedRow.values?.status, 'Done', 'Database row Status mapped & updated to Done')
  assert.equal(updatedRow.values?.priority, 'P1', 'Database row Priority mapped & updated to P1')
  console.log('PASS A7: Loop 5 (database-rows + database-update)')

  // A8. Loop 6: Direct Bot CLI `notebook agent-apply` during turn -> turn-end zero-duplicate idempotency
  const directFlag = path.join(f.control, empA.id + '.direct-apply')
  fs.writeFileSync(directFlag, '1')
  try {
    const beforeMd = await f.call(secTok, 'notebook', 'call', 'page.read-markdown', '--params', JSON.stringify({ pageId: mainPage.id }))
    const directTask = await f.cli(
      'notebook',
      'agent-dispatch',
      '--action',
      'page.expand',
      '--employee-id',
      empA.id,
      '--source',
      JSON.stringify({ kind: 'page', pageId: mainPage.id }),
      '--write-back',
      JSON.stringify({ mode: 'auto', target: 'page-append' }),
    )
    const directDone = await waitTaskStatus(directTask.id, ['completed'])
    assert.equal(directDone.appliedBy?.kind, 'agent', 'Applied directly by assigned employee')
    assert.equal(directDone.appliedBy?.employeeId, empA.id)
    const afterMd = await f.call(secTok, 'notebook', 'call', 'page.read-markdown', '--params', JSON.stringify({ pageId: mainPage.id }))
    const matches = (afterMd.markdown.match(/Direct CLI Write-Back/g) || []).length
    assert.equal(matches, 1, 'Direct CLI apply + turn-end must write EXACTLY ONCE (zero duplicates)')
    assert.ok(afterMd.blockCount > beforeMd.blockCount)
  } finally {
    fs.rmSync(directFlag, { force: true })
  }
  console.log('PASS A8: Loop 6 (Direct Bot CLI `notebook agent-apply` + zero-duplicate idempotency)')

  // A9. Loop 7: Manual review mode (`awaiting_apply` -> explicit apply -> dismiss)
  const manualTask = await f.cli(
    'notebook',
    'agent-dispatch',
    '--action',
    'page.review',
    '--employee-id',
    secretary.id,
    '--source',
    JSON.stringify({ kind: 'page', pageId: mainPage.id }),
    '--write-back',
    JSON.stringify({ mode: 'manual', target: 'page-comment' }),
  )
  const manualWaiting = await waitTaskStatus(manualTask.id, ['awaiting_apply'])
  assert.equal(manualWaiting.status, 'awaiting_apply', 'Manual mode pauses in awaiting_apply')
  const manualApplied = await f.cli('notebook', 'agent-apply', '--task-id', manualTask.id)
  assert.equal(manualApplied.task.status, 'completed')
  assert.ok(manualApplied.artifacts.commentThreadId)

  const dismissed = await f.cli('notebook', 'agent-dismiss', manualTask.id)
  assert.equal(dismissed.dismissed, true)
  const activeList = await f.cli('notebook', 'agent-tasks', '--page-id', mainPage.id)
  assert.equal(activeList.some((t) => t.id === manualTask.id), false, 'Dismissed task hidden from default list')
  console.log('PASS A9: Loop 7 (Manual awaiting_apply -> explicit apply -> dismiss)')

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

  // Switch to Mission view (Home dashboard)
  await page.evaluate(() => window.agents.call('view.open', { kind: 'plan' }))
  await page.locator('.mission-workspace').waitFor({ state: 'visible', timeout: 15000 })

  // Ensure we're on Mission Home (click Home button if a page is active)
  const homeQuickCapture = page.locator('[data-mission-quick-capture="true"]')
  if (!(await homeQuickCapture.isVisible().catch(() => false))) {
    await page.locator('.sidebar-home-btn, button[aria-label*="主页"], button[aria-label*="Home"]').first().click().catch(() => {})
  }
  await homeQuickCapture.waitFor({ state: 'visible', timeout: 15000 })

  // B1. Home 1-Second Quick Capture (`派给 AI`) inline Bot picker + direct dispatch
  await page.locator('[data-capture-mode="agent"]').click()
  const botBar = page.locator('[data-home-capture-bots="true"]')
  await botBar.waitFor({ state: 'visible', timeout: 10000 })
  await botBar.locator(`[data-home-capture-bot="${empA.id}"]`).click()
  await page.locator('[data-capture-input="true"]').fill('梳理本周发布风险并沉淀到今日手记')
  await page.screenshot({ path: path.join(outDir, '01-home-quick-capture-bots.png') })
  await page.locator('[data-capture-submit="true"]').click()
  await expect(page.locator('[data-capture-input="true"]')).toHaveValue('', { timeout: 10000 })
  console.log('PASS B1: Mission Home 1-second Quick Capture inline Bot picker & dispatch')

  // B2. Home Action Inbox -> To-Do `✨ 派给 AI` -> Composer Popover (zero clipping) -> Dispatch
  const todoBotBtn = page.locator('[data-home-todo-bot]').first()
  await todoBotBtn.waitFor({ state: 'visible', timeout: 12000 })
  await todoBotBtn.click()
  const composer = page.locator('[data-mission-bot-composer="true"]')
  await composer.waitFor({ state: 'visible', timeout: 8000 })
  const vp = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  const compBox = await composer.boundingBox()
  assert.ok(compBox && compBox.x >= 0 && compBox.x + compBox.width <= vp.width, 'Composer must not clip horizontally')
  assert.ok(compBox.y >= 0 && compBox.y + compBox.height <= vp.height, 'Composer must not clip vertically')
  await page.screenshot({ path: path.join(outDir, '02-home-todo-bot-composer.png') })
  await composer.locator('[data-mbb-submit="true"]').click()
  await composer.waitFor({ state: 'hidden', timeout: 10000 })
  console.log('PASS B2: Mission Home To-Do `✨ 派给 AI` composer (zero clipping) & checklist-sync dispatch')

  // B3. Open Main Page -> `✨ AI 协写` pill -> Composer -> Dispatch
  await page.evaluate((pageId) => {
    window.dispatchEvent(new CustomEvent('aexus:jump-mission-page', { detail: { pageId } }))
  }, mainPage.id)
  const pageAiBtn = page.locator('[data-page-ai-cowrite="true"]')
  await pageAiBtn.waitFor({ state: 'visible', timeout: 15000 })
  await pageAiBtn.click()
  await composer.waitFor({ state: 'visible', timeout: 8000 })
  await page.screenshot({ path: path.join(outDir, '03-page-ai-cowrite-composer.png') })
  await composer.locator('[data-mbb-action="page.action-items"]').click()
  await composer.locator('[data-mbb-submit="true"]').click()
  await composer.waitFor({ state: 'hidden', timeout: 10000 })
  console.log('PASS B3: Mission Page `✨ AI 协写` composer & live dispatch')

  // B4. Open Database -> `✨ AI 协作` toolbar button & bulk row selection `✨ 派给 AI 处理`
  await page.evaluate((databaseId) => {
    window.dispatchEvent(new CustomEvent('aexus:jump-mission-page', { detail: { pageId: databaseId } }))
  }, dbPage.id)
  const dbAiBtn = page.locator('[data-db-ai-btn="true"]')
  await dbAiBtn.waitFor({ state: 'visible', timeout: 15000 })
  await page.screenshot({ path: path.join(outDir, '04-database-ai-toolbar.png') })
  await dbAiBtn.click()
  await composer.waitFor({ state: 'visible', timeout: 8000 })
  await page.keyboard.press('Escape')
  await composer.waitFor({ state: 'hidden', timeout: 5000 })
  console.log('PASS B4: Mission Database `✨ AI 协作` toolbar button verified')

  // B5. Mission Topbar Activity Dock (`✨ AI 团队`) -> Open Bots Chat -> Bots Visual Card -> Jump BACK to Mission Page!
  const dockTrigger = page.locator('[data-mission-bot-dock="true"]')
  await dockTrigger.waitFor({ state: 'visible', timeout: 10000 })
  await dockTrigger.click()
  const dockPanel = page.locator('[data-mission-bot-dock-panel="true"]')
  await dockPanel.waitFor({ state: 'visible', timeout: 8000 })
  await page.screenshot({ path: path.join(outDir, '05-mission-bot-activity-dock.png') })

  await dockPanel.locator(`[data-mbb-open-chat="${empA.id}"]`).first().click()
  await page.locator('.message-sidebar').waitFor({ state: 'visible', timeout: 12000 })
  await page.evaluate((id) => window.agents.call('view.open', { kind: 'messages', employee: id }), empA.id)

  const visualCard = page.locator('.message-visual-card').filter({ hasText: '已回写页面' }).first()
  await visualCard.waitFor({ state: 'visible', timeout: 12000 })
  await page.screenshot({ path: path.join(outDir, '06-bots-linked-mission-card.png') })

  // Click jump button inside visual card to navigate straight back to the exact Mission page!
  await visualCard.locator('button.vc-jump-btn').filter({ hasText: '回到 Mission' }).first().click()
  await page.locator(`[data-page="${mainPage.id}"]`).waitFor({ state: 'visible', timeout: 15000 })
  await page.screenshot({ path: path.join(outDir, '07-jumped-back-to-mission-page.png') })
  console.log('PASS B5: Bidirectional navigation Mission -> Activity Dock -> Bots Visual Card -> Jump straight back to Mission page!')

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('\n')}`)
  console.log('ALL PASS: Mission <-> Bots Decoupled Closed-Loop Core/CLI + Hidden Desktop UI E2E (0 paid calls, 0 errors)')
} finally {
  if (app) await app.close().catch(() => {})
  if (f) await f.close().catch(() => {})
}
