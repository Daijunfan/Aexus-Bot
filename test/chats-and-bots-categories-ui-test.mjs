import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect } from '@playwright/test'
import { E2EChatsHarness } from './e2e-chats/fixtures/e2e-chats-harness.mjs'

const execFileAsync = promisify(execFile)
const ROOT = path.resolve(import.meta.dirname, '..')
const SHOT_DIR =
  process.env.AEXUS_BOT_TEST_ARTIFACTS ||
  '/Users/djf/.gemini/antigravity/brain/9a51563e-2a72-4c0a-9f35-cfeba2cab945/screenshots/categories-verify'
const TAG = process.env.AEXUS_BOT_TEST_APP ? 'installed' : 'dev'
await fs.mkdir(SHOT_DIR, { recursive: true })

const h = new E2EChatsHarness()
const call = async (cmd, args = {}) => {
  const res = await h.rpc(cmd, args)
  assert.ok(res.ok, `${cmd}: ${res.error}`)
  return res.data
}

const runCli = async (...args) => {
  const { stdout } = await execFileAsync(process.execPath, [path.join(ROOT, 'bin/aexus-bot'), ...args, '--json'], {
    cwd: ROOT,
    env: { ...h.core.env },
    timeout: 15_000,
  })
  const parsed = JSON.parse(stdout)
  assert.ok(parsed.ok, `CLI ${args.join(' ')} failed: ${parsed.error}`)
  return parsed.data
}

const checks = []
const pageErrors = []

try {
  await h.start({
    web: true,
    withExt: true,
    withBots: true,
    strictExt: true,
    envOverrides: {
      AEXUS_BOT_CHATS_CHROME_USER_DATA_DIR: h.makeTempDir('aexus-categories-profile-'),
      AEXUS_BOT_CHATS_DISABLE_NATIVE: '1',
    },
  })

  // 1. Seed Light theme & English first
  await call('settings.set', {
    language: 'en',
    theme: 'violet',
    shellTheme: 'light',
    messageWallpaper: {
      pattern: 'telegram',
      layout: 'scattered',
      density: 145,
      opacity: 37.5,
      palette: 'purple-gradient',
    },
    viewAppearance: { messages: { theme: 'violet' }, news: { theme: 'violet' }, chats: { theme: 'violet' } },
  })

  // 2. Seed Web AI chats + 1 Web AI group
  const createWebChat = async (name, providerId) => {
    const res = await call('chats.create', { name, providerId, transport: 'chrome_extension' })
    return res.session ?? res
  }
  const gpt1 = await createWebChat('GPT Strategy', 'chatgpt')
  const gpt2 = await createWebChat('GPT Coding', 'chatgpt')
  const gem1 = await createWebChat('Gemini Notes', 'gemini')
  const perp1 = await createWebChat('Claude Essay', 'claude')
  const webGroupRes = await call('chats.group-save', {
    name: 'GPT Research Group',
    memberIds: [gpt1.id, gpt2.id],
  })
  const webGroup = webGroupRes.group ?? webGroupRes

  // 3. Seed Cloud Bots (Dot + Grok)
  const dotBot = await call('bot.connect', { provider: 'dots', nativeId: 'dot-one' })
  const dotGroup = dotBot?.group ?? dotBot
  const grokBot = await call('bot.connect', { provider: 'grok', nativeId: 'grok-one' })
  const grokGroup = grokBot?.group ?? grokBot
  assert.ok(dotGroup?.id && grokGroup?.id, 'Expected connected Dot and Grok Cloud Bots')

  // 4. Seed 2 Boards
  const boardA = (
    await call('chats.board-save', {
      name: 'Board 2',
      targetKeys: [`web:${gpt1.id}`, `web:${gem1.id}`, `bot:${dotGroup.id}`, `bot:${grokGroup.id}`],
      columns: '2',
    })
  )
  const boardB = await call('chats.board-save', { name: 'Board 3', targetKeys: [], columns: 'auto' })

  // 5. Seed Bots (2 Employees + 1 Group)
  const emp1 = await h.core.create('Alice')
  const emp2 = await h.core.create('Bob')
  const botGroup = await call('chat.create', { name: 'Core Team', members: [emp1.id, emp2.id] })

  // 6. Verify Core & CLI contracts directly before UI tests
  const initialCats = await runCli('chats', 'category-list')
  assert.deepEqual(initialCats.scopes, { web: [], 'dot-grok': [], board: [] })

  const cliSaved = await runCli(
    'chats',
    'category-save',
    '--scope',
    'web',
    '--name',
    'cli-temp',
    '--members',
    JSON.stringify([gpt1.id, gpt1.id, webGroup.id]),
  )
  assert.deepEqual(cliSaved.category.members, [gpt1.id, webGroup.id], 'Duplicate members must normalize')
  // Duplicate name rejection
  const dupRes = await h.rpc('chats.category-save', { scope: 'web', name: 'CLI-TEMP', members: [] })
  assert.equal(dupRes.ok, false, 'Duplicate case-insensitive category name in same scope must fail')
  // Revision conflict rejection
  const staleRes = await h.rpc('chats.category-save', {
    id: cliSaved.category.id,
    scope: 'web',
    name: 'cli-temp-2',
    expectedRevision: 99,
  })
  assert.equal(staleRes.ok, false, 'Stale revision must be rejected')
  // Assign & delete
  const assigned = await runCli(
    'chats',
    'category-assign',
    '--scope',
    'web',
    '--member-id',
    gpt2.id,
    '--category-ids',
    JSON.stringify([cliSaved.category.id]),
  )
  assert.ok(assigned.categories[0].members.includes(gpt2.id), 'category-assign must add member')
  await runCli('chats', 'category-delete', cliSaved.category.id, '--scope', 'web')
  assert.deepEqual((await runCli('chats', 'category-list')).categories, [], 'Deleted category must be gone')
  checks.push('Core + CLI chats.category-{list,save,assign,delete} contract verified (persistence, normalization, conflicts, delete)')

  // 7. Launch headless Web (2 tabs against headless Core) to verify Web rendering + cross-tab live sync!
  const webClient = await h.launchWeb({ width: 1320, height: 880 })
  const wPage = webClient.page
  const wPage2 = await webClient.openNewTab()
  wPage.on('pageerror', (err) => pageErrors.push(`web1: ${err.message}`))
  wPage2.on('pageerror', (err) => pageErrors.push(`web2: ${err.message}`))

  await wPage.evaluate(() => window.agents.call('view.select', { id: 'chats', chatsSubpage: 'board' }))
  await wPage2.evaluate(() => window.agents.call('view.select', { id: 'chats', chatsSubpage: 'board' }))
  await expect(wPage.locator('.chats-category-row[data-chats-category-scope="board"] [data-chats-category-add="true"]')).toBeVisible({ timeout: 12_000 })

  // Create a category on Web tab 1 and verify Web tab 2 receives it live via Core chats:changed!
  await wPage.locator('.chats-category-row[data-chats-category-scope="board"] [data-chats-category-add="true"]').click()
  const wDialog = wPage.locator('.chats-category-workspace')
  await wDialog.locator('[name="chats-category-name"]').fill('web-live-sync')
  await wDialog.getByRole('checkbox', { name: 'Include Board 2', exact: true }).check()
  await wDialog.getByRole('button', { name: 'Create category', exact: true }).click()
  await expect(wDialog).toHaveCount(0)
  await expect(
    wPage2.locator('.chats-category-row[data-chats-category-scope="board"] .chats-category-pill', { hasText: 'web-live-sync' }).locator('small'),
  ).toHaveText('1', { timeout: 10_000 })
  await wPage.waitForTimeout(250)
  await wPage.screenshot({ path: path.join(SHOT_DIR, `${TAG}-05-web-board-categories-light.png`) })
  // Delete via right-click menu on Web tab 1 and verify tab 2 clears it live!
  await wPage
    .locator('.chats-category-row[data-chats-category-scope="board"] .chats-category-pill', { hasText: 'web-live-sync' })
    .click({ button: 'right' })
  await wPage.getByRole('menuitem', { name: 'Delete category', exact: true }).click()
  await expect(
    wPage2.locator('.chats-category-row[data-chats-category-scope="board"] .chats-category-pill', { hasText: 'web-live-sync' }),
  ).toHaveCount(0, { timeout: 10_000 })
  checks.push('Web UI + cross-tab real-time category sync via Core chats:changed verified')

  // 8. Launch hidden Electron Desktop against the same isolated home!
  const desktop = await h.launchElectron({ width: 1320, height: 880 })
  const dPage = desktop.page
  dPage.on('pageerror', (err) => pageErrors.push(`desktop: ${err.message}`))
  const dCall = (cmd, args = {}) => dPage.evaluate(({ c, a }) => window.agents.call(c, a), { c: cmd, a: args })

  await dCall('view.select', { id: 'chats', chatsSubpage: 'web' })

  // --- SUBVIEW 1: Chats -> Web AI ---
  const dWebAddBtn = dPage.locator('.chats-category-row[data-chats-category-scope="web"] [data-chats-category-add="true"]')
  await expect(dWebAddBtn).toBeVisible({ timeout: 12_000 })
  await expect(dWebAddBtn).toContainText('Category')

  // Create manual "gpt" category mixing 2 Web AI chats + 1 Web AI group!
  await dWebAddBtn.click()
  const webDialog = dPage.locator('.chats-category-workspace')
  await expect(webDialog).toBeVisible()
  await webDialog.locator('[name="chats-category-name"]').fill('gpt')
  await webDialog.getByRole('checkbox', { name: 'Include GPT Strategy', exact: true }).check()
  await webDialog.getByRole('checkbox', { name: 'Include GPT Coding', exact: true }).check()
  await webDialog.getByRole('checkbox', { name: 'Include GPT Research Group', exact: true }).check()
  await webDialog.getByRole('button', { name: 'Create category', exact: true }).click()
  await expect(webDialog).toHaveCount(0)

  // Verify gpt pill selected, count === 3, and Perplexity & Gemini filtered out!
  const gptPillWeb = dPage.locator('.chats-category-row[data-chats-category-scope="web"] .chats-category-pill', { hasText: 'gpt' })
  await expect(gptPillWeb).toHaveAttribute('data-selected', 'true')
  await expect(gptPillWeb.locator('small')).toHaveText('3')
  await expect(dPage.locator('.chats-sidebar')).toContainText('GPT Strategy')
  await expect(dPage.locator('.chats-sidebar')).toContainText('GPT Research Group')
  await expect(dPage.locator('.chats-sidebar')).not.toContainText('Claude Essay')
  await expect(dPage.locator('.chats-sidebar')).not.toContainText('Gemini Notes')

  // Create "gemini" and empty "grok" categories on Web AI
  await dWebAddBtn.click()
  await webDialog.locator('[name="chats-category-name"]').fill('gemini')
  await webDialog.getByRole('checkbox', { name: 'Include Gemini Notes', exact: true }).check()
  await webDialog.getByRole('button', { name: 'Create category', exact: true }).click()
  await expect(webDialog).toHaveCount(0)

  await dWebAddBtn.click()
  await webDialog.locator('[name="chats-category-name"]').fill('grok')
  await webDialog.getByRole('button', { name: 'Create category', exact: true }).click()
  await expect(webDialog).toHaveCount(0)

  // Empty category shows escape CTA
  await expect(dPage.locator('.chats-sidebar .chats-category-empty-action')).toBeVisible()
  await gptPillWeb.click()
  await dPage.waitForTimeout(250)
  await dPage.screenshot({ path: path.join(SHOT_DIR, `${TAG}-01-chats-web-categories-light.png`) })
  checks.push('Chats Web AI: always-visible category rail, manual mixing of chats + groups, empty-category escape')

  // --- SUBVIEW 2: Chats -> Cloud Bots ---
  await dPage.locator('#chats-tab-dot-grok').click()
  const dDotAddBtn = dPage.locator('.chats-category-row[data-chats-category-scope="dot-grok"] [data-chats-category-add="true"]')
  await expect(dDotAddBtn).toBeVisible({ timeout: 10_000 })

  // Create "gpt" (Dot), "gemini" (empty), "grok" (Grok bot)
  await dDotAddBtn.click()
  await webDialog.locator('[name="chats-category-name"]').fill('gpt')
  await webDialog.getByRole('checkbox', { name: `Include ${dotGroup.name}`, exact: true }).check()
  await webDialog.getByRole('button', { name: 'Create category', exact: true }).click()
  await expect(webDialog).toHaveCount(0)

  await dDotAddBtn.click()
  await webDialog.locator('[name="chats-category-name"]').fill('gemini')
  await webDialog.getByRole('button', { name: 'Create category', exact: true }).click()
  await expect(webDialog).toHaveCount(0)

  await dDotAddBtn.click()
  await webDialog.locator('[name="chats-category-name"]').fill('grok')
  await webDialog.getByRole('checkbox', { name: `Include ${grokGroup.name}`, exact: true }).check()
  await webDialog.getByRole('button', { name: 'Create category', exact: true }).click()
  await expect(webDialog).toHaveCount(0)

  // Verify grok filters to Grok only, not Dot!
  await expect(dPage.locator('.dot-grok-sidebar')).toContainText(grokGroup.name)
  await expect(dPage.locator('.dot-grok-sidebar')).not.toContainText(dotGroup.name)
  // Verify All button stays pinned and never scrolls/clips off the left edge!
  const dotAllClip = await dPage.evaluate(() => {
    const row = document.querySelector('.chats-category-row[data-chats-category-scope="dot-grok"]')?.getBoundingClientRect()
    const allBtn = document.querySelector('.chats-category-row[data-chats-category-scope="dot-grok"] .chats-category-all')?.getBoundingClientRect()
    return { rowLeft: row?.left ?? 0, allLeft: allBtn?.left ?? 0, allWidth: allBtn?.width ?? 0 }
  })
  assert.ok(
    dotAllClip.allLeft >= dotAllClip.rowLeft - 1 && dotAllClip.allWidth >= 24,
    `All button clipped on Cloud Bots! ${JSON.stringify(dotAllClip)}`,
  )
  await dPage.waitForTimeout(250)
  await dPage.screenshot({ path: path.join(SHOT_DIR, `${TAG}-02-chats-cloud-bots-categories-light.png`) })
  checks.push('Chats Cloud Bots: manual gpt/gemini/grok categories filter bots accurately')

  // --- SUBVIEW 3: Chats -> Board ---
  await dPage.locator('#chats-tab-board').click()
  const dBoardAddBtn = dPage.locator('.chats-category-row[data-chats-category-scope="board"] [data-chats-category-add="true"]')
  await expect(dBoardAddBtn).toBeVisible({ timeout: 10_000 })

  // Verify ZERO overlap between .chats-sidebar-navigation and .chats-board-dir-header!
  const boardMetrics = await dPage.evaluate(() => {
    const nav = document.querySelector('.chats-sidebar-navigation')?.getBoundingClientRect()
    const head = document.querySelector('.chats-board-dir-header')?.getBoundingClientRect()
    return { navBottom: nav?.bottom ?? 0, headTop: head?.top ?? 0 }
  })
  assert.ok(
    boardMetrics.headTop >= boardMetrics.navBottom - 2,
    `Board header overlapped category nav! navBottom=${boardMetrics.navBottom}, headTop=${boardMetrics.headTop}`,
  )

  // Create "gpt", "gemini", "grok" on Board manually adding Board 2!
  for (const catName of ['gpt', 'gemini', 'grok']) {
    await dBoardAddBtn.click()
    await webDialog.locator('[name="chats-category-name"]').fill(catName)
    await webDialog.getByRole('checkbox', { name: 'Include Board 2', exact: true }).check()
    await webDialog.getByRole('button', { name: 'Create category', exact: true }).click()
    await expect(webDialog).toHaveCount(0)
  }

  // Verify filtering on Board: grok selected -> Board 2 visible, Board 3 hidden!
  await expect(dPage.locator(`[data-board-item="${boardA.id}"]`)).toBeVisible()
  await expect(dPage.locator(`[data-board-item="${boardB.id}"]`)).toHaveCount(0)

  // Switch to All -> both boards visible -> right-click Board 3 -> Add to category -> check gemini!
  await dPage.locator('.chats-category-row[data-chats-category-scope="board"] .chats-category-pill', { hasText: 'All' }).click()
  await expect(dPage.locator(`[data-board-item="${boardB.id}"]`)).toBeVisible()
  await dPage.locator(`[data-board-item="${boardB.id}"]`).click({ button: 'right' })
  await dPage.locator(`[data-board-ctx-organize="${boardB.id}"]`).click()
  await expect(webDialog).toBeVisible()
  await webDialog.getByRole('checkbox', { name: 'gemini', exact: true }).check()
  await webDialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(webDialog).toHaveCount(0)

  const gemPillBoard = dPage.locator('.chats-category-row[data-chats-category-scope="board"] .chats-category-pill', { hasText: 'gemini' })
  await expect(gemPillBoard.locator('small')).toHaveText('2')
  await gemPillBoard.click()
  await expect(dPage.locator(`[data-board-item="${boardA.id}"]`)).toBeVisible()
  await expect(dPage.locator(`[data-board-item="${boardB.id}"]`)).toBeVisible()
  await dPage.waitForTimeout(250)
  await dPage.screenshot({ path: path.join(SHOT_DIR, `${TAG}-03-chats-board-categories-light.png`) })
  checks.push('Chats Board: category rail enabled with zero overlap, manual filtering + right-click Add to category works')

  // --- LIVE CLI -> DESKTOP REAL-TIME SYNC ON BOARD ---
  const cliSyncCat = await runCli('chats', 'category-save', '--scope', 'board', '--name', 'cli-live', '--members', JSON.stringify([boardA.id]))
  await expect(
    dPage.locator('.chats-category-row[data-chats-category-scope="board"] .chats-category-pill', { hasText: 'cli-live' }).locator('small'),
  ).toHaveText('1', { timeout: 10_000 })
  await runCli('chats', 'category-delete', cliSyncCat.category.id, '--scope', 'board')
  await expect(
    dPage.locator('.chats-category-row[data-chats-category-scope="board"] .chats-category-pill', { hasText: 'cli-live' }),
  ).toHaveCount(0, { timeout: 10_000 })
  checks.push('CLI -> Desktop live category synchronization via Core chats:changed verified')

  // --- DARK + ZH VISUAL CHECK ON BOARD ---
  await dCall('settings.set', {
    language: 'zh-CN',
    shellTheme: 'dark',
    theme: 'space',
    viewAppearance: { messages: { theme: 'space' }, news: { theme: 'space' }, chats: { theme: 'space' } },
  })
  await dPage.waitForTimeout(350)
  await dPage.screenshot({ path: path.join(SHOT_DIR, `${TAG}-04-chats-board-categories-dark-zh.png`) })

  // --- BOTS (MessageView) CATEGORY ORGANIZATION ---
  await dCall('settings.set', {
    language: 'en',
    shellTheme: 'light',
    theme: 'violet',
    viewAppearance: { messages: { theme: 'violet' }, news: { theme: 'violet' }, chats: { theme: 'violet' } },
  })
  await dCall('view.select', { id: 'messages' })
  await expect(dPage.locator('.message-category-bar')).toBeVisible({ timeout: 10_000 })

  // Right-click Alice (employee) -> Add to category -> since 0 custom categories exist, opens Create category with Alice pre-checked!
  const aliceRow = dPage.locator(`.message-contact-wrap[data-conversation-key="employee:${emp1.id}"]`)
  await expect(aliceRow).toBeVisible({ timeout: 10_000 })
  await aliceRow.click({ button: 'right' })
  await dPage.getByRole('menuitem', { name: 'Add to category', exact: true }).click()
  const botEditor = dPage.getByRole('dialog', { name: 'Create category', exact: true })
  await expect(botEditor).toBeVisible()
  await expect(botEditor.getByRole('checkbox', { name: 'Include Alice', exact: true })).toBeChecked()
  // Also verify invalid 'Channels' tab is NOT shown in Bots editor!
  await expect(botEditor.getByRole('tab', { name: 'Channels', exact: true })).toHaveCount(0)
  // Mix Alice + Core Team (Group) into the same manual category!
  await botEditor.locator('[name="conversation-folder-name"]').fill('Core Squad')
  await botEditor.getByRole('checkbox', { name: 'Include Core Team', exact: true }).check()
  await botEditor.getByRole('button', { name: 'Create category', exact: true }).click()
  await expect(botEditor).toHaveCount(0)

  // Verify Core Squad filters to Alice + Core Team (2 items, Bob hidden)
  const squadChip = dPage.locator('.message-category-bar .message-category-select', { hasText: 'Core Squad' })
  await expect(squadChip).toBeVisible()
  await expect(dPage.locator('.message-view .message-contacts > .message-contact-wrap')).toHaveCount(2)
  await dPage.waitForTimeout(250)
  await dPage.screenshot({ path: path.join(SHOT_DIR, `${TAG}-06-bots-categories-light.png`) })

  // Switch back to All, right-click Bob -> Add to category -> opens Membership checklist -> check Core Squad -> Done!
  await dPage.locator('.message-category-bar .message-category-all').click()
  await expect(dPage.locator('.message-view .message-contacts > .message-contact-wrap')).toHaveCount(3)
  const bobRow = dPage.locator(`.message-view .message-contact-wrap[data-conversation-key="employee:${emp2.id}"]`)
  await bobRow.click({ button: 'right' })
  await dPage.getByRole('menuitem', { name: 'Add to category', exact: true }).click()
  const membershipDialog = dPage.getByRole('dialog', { name: 'Add to category', exact: true })
  await expect(membershipDialog).toBeVisible()
  await membershipDialog.getByRole('checkbox', { name: 'Core Squad', exact: true }).check()
  await dCall('settings.set', {
    language: 'zh-CN',
    shellTheme: 'dark',
    theme: 'space',
    viewAppearance: { messages: { theme: 'space' }, news: { theme: 'space' }, chats: { theme: 'space' } },
  })
  await dPage.waitForTimeout(250)
  await dPage.screenshot({ path: path.join(SHOT_DIR, `${TAG}-07-bots-organize-modal-dark-zh.png`) })
  const zhMembershipDialog = dPage.getByRole('dialog', { name: '加入分类', exact: true })
  await zhMembershipDialog.getByRole('button', { name: '完成', exact: true }).click()
  await expect(zhMembershipDialog).toHaveCount(0)

  // Verify Core Squad now has all 3 (Alice, Bob, Core Team)
  await squadChip.click()
  await expect(dPage.locator('.message-view .message-contacts > .message-contact-wrap')).toHaveCount(3)
  checks.push('Bots MessageView: row context menu Add to category (create pre-checked + membership checklist) mixes Bots & Groups cleanly')

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
  console.log('\nALL CATEGORY CHECKS PASSED:')
  for (const c of checks) console.log('  PASS:', c)
} catch (error) {
  console.error('CATEGORY E2E FAILURE:', error)
  throw error
} finally {
  await h.teardown()
}
