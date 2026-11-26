// End-to-end verification: deleting Mission Notebook database task rows (single row menu,
// bulk selection, Peek control bar, custom column ID, Composer delete) IMMEDIATELY stops &
// deletes the real Core schedule/mission, shows honest UI feedback, persists restore snapshots
// across full app restarts, protects task-binding columns from accidental deletion, and cleans
// snapshots on permanent purge. Disposable state, hidden window, 0 paid model calls.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { _electron as electron, expect } from '@playwright/test'
import { fixtureCore } from './fixtures/headless-core.mjs'
import { desktopExecutable } from './fixtures/desktop-app.mjs'

const root = process.cwd()
const require = createRequire(import.meta.url)
const out = path.resolve(process.env.AEXUS_BOT_TEST_ARTIFACTS || 'artifacts/mission-task-row-delete')
fs.mkdirSync(out, { recursive: true })

let f, app, page
const checks = []
const errors = []
const pass = (text) => {
  checks.push(text)
  console.log('PASS: ' + text)
}

async function launchDesktop(env, application) {
  const launchEnv = {
    ...env,
    AEXUS_BOT_HIDDEN: '1',
    AEXUS_BOT_WIDTH: '1440',
    AEXUS_BOT_HEIGHT: '960',
  }
  delete launchEnv.ELECTRON_RUN_AS_NODE
  const launched = await electron.launch({
    executablePath: application ? desktopExecutable(application) : require('electron'),
    args: application ? [] : [root],
    env: launchEnv,
  })
  const win = await launched.firstWindow()
  win.setDefaultTimeout(25000)
  win.on('pageerror', (err) => errors.push(err.message))
  await win.emulateMedia({ reducedMotion: 'reduce' })
  await win.locator('.company-navigation').waitFor()
  return { app: launched, page: win }
}

const makeRpc = (win) => (cmd, args = {}) =>
  win.evaluate(
    async ({ cmd, args }) => {
      try {
        return await window.agents.call(cmd, args)
      } catch (error) {
        throw Error(cmd + ': ' + (error?.message ?? JSON.stringify(error)))
      }
    },
    { cmd, args },
  )

try {
  const application = process.env.AEXUS_BOT_TEST_APP
  f = await fixtureCore({
    ...(application ? { AEXUS_BOT_BUILTIN_PLUGINS: path.join(application, 'Contents/Resources/plugins') } : {}),
  })
  const core = async (cmd, args = {}) => {
    const r = await f.request(null, cmd, args)
    assert.ok(r.ok, cmd + ': ' + r.error)
    return r.data
  }
  await core('settings.set', { language: 'en' })
  const worker = await core('card.create', {
    title: 'Cron Runner',
    folderName: 'cron-runner',
    engine: 'codex',
    model: 'gpt-6-luna',
    effort: 'low',
  })
  await f.ready(worker.id)

  // Stop headless fixtureCore before launching Electron against the exact same AEXUS_BOT_HOME
  await f.stop()

  ;({ app, page } = await launchDesktop(f.env, application))
  let rpc = makeRpc(page)

  // Open Mission workspace
  await page.locator('.company-navigation .plan-view-trigger').click()
  const mission = () => page.locator('.mission-workspace')
  await expect(mission()).toBeVisible()

  const composer = () => mission().locator('.agent-task-composer-modal')

  // Create Page "Scheduler Ops" with 3 tasks:
  // 1) Active enabled recurring schedule ("Alpha Active Cron")
  // 2) Active enabled recurring schedule ("Beta Bulk Cron")
  // 3) Persistent Mission ("Gamma Bulk Mission")
  // 4) Active enabled recurring schedule ("Delta Peek Cron")
  // 5) Active enabled recurring schedule ("Epsilon Composer Cron")
  await mission().locator('[data-topbar-tasks="true"]').click()
  const hubOrComposer = mission().locator('[data-hub-new-task="true"], .agent-task-composer-modal').first()
  await expect(hubOrComposer).toBeVisible()
  if (await mission().locator('[data-hub-new-task="true"]').isVisible()) {
    await mission().locator('[data-hub-new-task="true"]').click()
  }
  await expect(composer()).toBeVisible()
  const newPageTab = composer().locator('[data-dest-mode="new-page"]')
  if (await newPageTab.isVisible()) {
    await newPageTab.click()
  }
  await composer().locator('[name="plan-new-page-title"]').fill('Scheduler Ops')
  await composer().locator('[data-planner-tab="repeat"]').click()
  await composer().locator('[name="plan-name"]').fill('Alpha Active Cron')
  await composer().locator('[name="plan-prompt"]').fill('Check alpha health')
  await composer().getByRole('button', { name: /^(Assign task|布置任务)$/ }).click()
  await expect(composer()).toHaveCount(0)

  const addRepeatTask = async (title) => {
    await mission().locator('[data-db-add-task]').first().click()
    await expect(composer()).toBeVisible()
    await composer().locator('[data-planner-tab="repeat"]').click()
    await composer().locator('[name="plan-name"]').fill(title)
    await composer().locator('[name="plan-prompt"]').fill('Run ' + title)
    await composer().getByRole('button', { name: /^(Assign task|布置任务)$/ }).click()
    await expect(composer()).toHaveCount(0)
  }

  await addRepeatTask('Beta Bulk Cron')
  await addRepeatTask('Delta Peek Cron')
  await addRepeatTask('Epsilon Composer Cron')

  await mission().locator('[data-db-add-task]').first().click()
  await expect(composer()).toBeVisible()
  await composer().locator('[data-planner-tab="mission"]').click()
  await composer().locator('[name="plan-name"]').fill('Gamma Bulk Mission')
  await composer().locator('[name="plan-prompt"]').fill('Follow up gamma deliverables')
  await composer().getByRole('button', { name: /^(Assign task|布置任务)$/ }).click()
  await expect(composer()).toHaveCount(0)

  // Verify all 4 schedules (enabled: true!) and 1 mission exist in Core
  const initialJobs = await rpc('schedule.list')
  assert.equal(initialJobs.length, 4, 'Expected 4 active Core schedules')
  for (const job of initialJobs) assert.equal(job.enabled, true, `Schedule ${job.name} must be enabled`)
  const alphaJob = initialJobs.find((j) => j.name === 'Alpha Active Cron')
  const betaJob = initialJobs.find((j) => j.name === 'Beta Bulk Cron')
  const deltaJob = initialJobs.find((j) => j.name === 'Delta Peek Cron')
  const epsilonJob = initialJobs.find((j) => j.name === 'Epsilon Composer Cron')
  assert.ok(alphaJob && betaJob && deltaJob && epsilonJob)
  const initialMissions = await rpc('mission.list', { archived: 'active' })
  const gammaMission = initialMissions.find((m) => m.name === 'Gamma Bulk Mission')
  assert.ok(gammaMission)

  // 1. Delete a SINGLE task row via TableView row "..." menu -> Move to Trash
  const alphaRow = mission().locator('.database-table tbody tr', { hasText: 'Alpha Active Cron' }).first()
  await expect(alphaRow).toBeVisible()
  await alphaRow.getByRole('button', { name: /Actions for Alpha Active Cron/ }).click()
  const cascadeHint = mission().locator('[data-task-cascade-hint="true"]')
  await expect(cascadeHint).toBeVisible()
  await page.screenshot({ path: path.join(out, '01-row-menu-cascade-hint.png'), animations: 'disabled' })
  await mission().getByRole('menuitem', { name: /^(Move to Trash|移到回收站)$/ }).click()

  // Verify honest toast mentions Core schedule stopped & Undo is available
  const toast = mission().locator('.toast')
  await expect(toast).toBeVisible()
  await expect(toast).toContainText(/Core schedule stopped|同步停止删除 Core 定时任务/)
  await page.screenshot({ path: path.join(out, '02-row-deleted-toast.png'), animations: 'disabled' })

  // Verify Core scheduler IMMEDIATELY deleted Alpha Active Cron!
  await expect
    .poll(async () => (await rpc('schedule.list')).some((j) => j.id === alphaJob.id), { timeout: 8000 })
    .toBe(false)
  pass('TableView single-row Move to Trash immediately stops & removes real Core schedule with clear cascade hint & toast')

  // 2. Click Undo on toast -> verifies row AND Core schedule are restored with original ID & enabled=true
  await toast.getByRole('button', { name: /^(Undo|撤销)$/ }).click()
  await expect(mission().locator('.database-table tbody tr', { hasText: 'Alpha Active Cron' })).toHaveCount(1)
  await expect
    .poll(async () => {
      const found = (await rpc('schedule.list')).find((j) => j.id === alphaJob.id)
      return found ? { id: found.id, enabled: found.enabled } : null
    }, { timeout: 8000 })
    .toEqual({ id: alphaJob.id, enabled: true })
  pass('Clicking Undo after single-row delete restores both notebook row and enabled Core schedule')

  // 3. Bulk delete 2 rows (1 schedule + 1 mission) via TableView checkboxes -> bulk Move to Trash
  await mission().locator('.database-table tbody tr', { hasText: 'Beta Bulk Cron' }).locator('input[type="checkbox"]').check()
  await mission().locator('.database-table tbody tr', { hasText: 'Gamma Bulk Mission' }).locator('input[type="checkbox"]').check()
  const bulkBadge = mission().locator('[data-bulk-task-cascade="true"]')
  await expect(bulkBadge).toBeVisible()
  await expect(bulkBadge).toContainText(/Stops 2 Core tasks|同步停删 2 项 Core 任务/)
  await page.screenshot({ path: path.join(out, '03-bulk-delete-cascade-badge.png'), animations: 'disabled' })
  await mission().locator('.database-selection-toolbar').getByRole('button', { name: /^(Move to Trash|移到回收站)$/ }).click()

  await expect
    .poll(async () => (await rpc('schedule.list')).some((j) => j.id === betaJob.id), { timeout: 8000 })
    .toBe(false)
  await expect
    .poll(async () => (await rpc('mission.list', { archived: 'all' })).some((m) => m.id === gammaMission.id), { timeout: 8000 })
    .toBe(false)

  // Open Trash modal and verify stopped Core task badges appear
  await mission().locator('.sidebar-footer').getByRole('button', { name: /^(Trash|回收站)/ }).click()
  const trashModal = mission().getByRole('dialog', { name: /^(Trash|回收站)$/ })
  await expect(trashModal).toBeVisible()
  await expect(trashModal.locator('.trash-row', { hasText: 'Beta Bulk Cron' }).locator('.trash-task-badge')).toBeVisible()
  await expect(trashModal.locator('.trash-row', { hasText: 'Gamma Bulk Mission' }).locator('.trash-task-badge')).toBeVisible()
  await page.screenshot({ path: path.join(out, '04-trash-modal-task-badges.png'), animations: 'disabled' })
  await trashModal.getByRole('button', { name: /^(Close|关闭)$/ }).click()
  pass('TableView bulk Move to Trash immediately stops & removes both Core schedule and Mission and displays Trash task badges')

  // 4. Delete Delta Peek Cron via PeekPanel TaskRecordControlBar direct "Delete task" button
  await mission().locator('.database-table tbody tr', { hasText: 'Delta Peek Cron' }).locator('.database-row-title').click()
  const peekPanel = mission().locator('.peek-panel')
  await expect(peekPanel).toBeVisible()
  await expect(peekPanel.locator('[data-task-record-delete="true"]')).toBeVisible()
  await peekPanel.locator('[data-task-record-delete="true"]').click()
  await expect(peekPanel).toHaveCount(0)
  await expect
    .poll(async () => (await rpc('schedule.list')).some((j) => j.id === deltaJob.id), { timeout: 8000 })
    .toBe(false)
  pass('PeekPanel TaskRecordControlBar Delete task button immediately trashes row & removes Core schedule')

  // 5. Delete Epsilon Composer Cron via AgentTaskComposerModal Delete button -> verify zero save conflict!
  await mission().locator('.database-table tbody tr', { hasText: 'Epsilon Composer Cron' }).locator('[data-edit-task-ref]').click()
  await expect(composer()).toBeVisible()
  await composer().getByRole('button', { name: /^(Delete|删除)$/ }).click()
  await expect(composer()).toHaveCount(0)
  await expect
    .poll(async () => (await rpc('schedule.list')).some((j) => j.id === epsilonJob.id), { timeout: 8000 })
    .toBe(false)
  await expect(mission().getByText(/^(Saved|已保存)$/)).toBeVisible()
  await expect(mission().getByText(/Retry save|重试保存|concurrent draft|并发草稿/)).toHaveCount(0)
  pass('Deleting via AgentTaskComposerModal removes Core schedule and notebook row with zero merge conflict')

  // 6. Verify persisted trashed-task-snapshots.json on disk & RESTART full Electron app -> Restore from Trash!
  const snapFile = path.join(f.env.AEXUS_BOT_HOME, 'mission-notebook', '.mininotion', 'trashed-task-snapshots.json')
  assert.equal(fs.existsSync(snapFile), true, 'trashed-task-snapshots.json must be persisted on disk')
  const persistedSnaps = JSON.parse(fs.readFileSync(snapFile, 'utf8'))
  assert.ok(persistedSnaps.snapshots['schedule:' + betaJob.id], 'Beta schedule snapshot persisted')
  assert.ok(persistedSnaps.snapshots['mission:' + gammaMission.id], 'Gamma mission snapshot persisted')
  assert.ok(persistedSnaps.snapshots['schedule:' + deltaJob.id], 'Delta schedule snapshot persisted')

  // Also check schedules.json on disk does NOT contain deleted jobs!
  const schedulesOnDisk = JSON.parse(fs.readFileSync(path.join(f.env.AEXUS_BOT_HOME, 'schedules.json'), 'utf8'))
  assert.deepEqual(
    schedulesOnDisk.jobs.map((j) => j.id),
    [alphaJob.id],
    'schedules.json on disk must only contain Alpha Active Cron',
  )

  // Full restart of Electron app!
  await app.close()
  app = undefined
  page = undefined
  ;({ app, page } = await launchDesktop(f.env, application))
  rpc = makeRpc(page)
  await page.locator('.company-navigation .plan-view-trigger').click()
  await expect(mission()).toBeVisible()

  // Open Trash after restart and restore Beta Bulk Cron & Gamma Bulk Mission!
  await mission().locator('.sidebar-footer').getByRole('button', { name: /^(Trash|回收站)/ }).click()
  const trashAfterRestart = mission().getByRole('dialog', { name: /^(Trash|回收站)$/ })
  await expect(trashAfterRestart).toBeVisible()
  await trashAfterRestart
    .locator('.trash-row', { hasText: 'Beta Bulk Cron' })
    .getByRole('button', { name: /Restore Beta Bulk Cron/ })
    .click()
  await trashAfterRestart
    .locator('.trash-row', { hasText: 'Gamma Bulk Mission' })
    .getByRole('button', { name: /Restore Gamma Bulk Mission/ })
    .click()

  await expect
    .poll(async () => (await rpc('schedule.list')).some((j) => j.id === betaJob.id), { timeout: 8000 })
    .toBe(true)
  await expect
    .poll(async () => (await rpc('mission.list', { archived: 'active' })).some((m) => m.id === gammaMission.id), { timeout: 8000 })
    .toBe(true)

  // Permanently purge Delta Peek Cron from Trash -> verify snapshot is cleared from disk!
  await trashAfterRestart
    .locator('.trash-row', { hasText: 'Delta Peek Cron' })
    .getByRole('button', { name: /Delete permanently Delta Peek Cron/ })
    .click()
  const confirmModal = mission().getByRole('dialog', { name: /^(Delete pages permanently\?|永久删除页面？)$/ })
  await expect(confirmModal).toBeVisible()
  await confirmModal.getByRole('button', { name: /^(Delete permanently|永久删除)$/ }).click()
  await trashAfterRestart.getByRole('button', { name: /^(Close|关闭)$/ }).click()

  await expect
    .poll(
      async () => {
        if (!fs.existsSync(snapFile)) return false
        const cur = JSON.parse(fs.readFileSync(snapFile, 'utf8'))
        return Boolean(cur.snapshots?.['schedule:' + deltaJob.id])
      },
      { timeout: 8000 },
    )
    .toBe(false)
  pass('Persisted trash snapshots survive full app restart (Restore rebuilds Core schedule/mission) and permanent purge clears snapshot')

  // 7. Custom non-`task_ref` property column binding:
  //    (a) property.delete is rejected (PROTECTED_PROPERTY)
  //    (b) trashing that row STILL cascades to delete the real Core schedule!
  const customJob = await rpc('schedule.create', {
    spec: {
      name: 'Custom Col Cron',
      enabled: true,
      action: { type: 'agent', employeeId: worker.id, prompt: 'Run custom col task' },
      rule: { kind: 'interval', everySeconds: 7200 },
    },
  })
  const customDb = await rpc('notebook.call', {
    method: 'database.create',
    params: { title: 'Custom Ref DB', color: 'white' },
  })
  const customCol = await rpc('notebook.call', {
    method: 'property.add',
    params: { databaseId: customDb.id, name: 'External Ref', type: 'text' },
  })
  const customRow = await rpc('notebook.call', {
    method: 'record.create',
    params: {
      databaseId: customDb.id,
      title: 'Custom Col Cron',
      color: 'white',
      values: { [customCol.id]: 'schedule:' + customJob.id },
    },
  })

  // Attempting to delete the binding property must fail cleanly and preserve the schedule!
  let propDeleteRejected = false
  try {
    await rpc('notebook.call', {
      method: 'property.delete',
      params: { databaseId: customDb.id, propertyId: customCol.id },
    })
  } catch (err) {
    propDeleteRejected = /关联 Core|PROTECTED_PROPERTY|不可直接删除/i.test(String(err))
  }
  assert.equal(propDeleteRejected, true, 'Deleting a property holding active Core task refs must be rejected')
  assert.equal((await rpc('schedule.list')).some((j) => j.id === customJob.id), true, 'Protected schedule remains alive')

  // Deleting the custom-column row itself MUST immediately cascade-delete the Core schedule!
  await rpc('notebook.call', { method: 'page.trash', params: { pageId: customRow.id } })
  assert.equal(
    (await rpc('schedule.list')).some((j) => j.id === customJob.id),
    false,
    'Trashing a row bound via a custom column ID must immediately delete the real Core schedule',
  )
  pass('Custom-column task binding is protected from property.delete and strictly cascades on row deletion')

  assert.deepEqual(errors, [], 'Page console errors: ' + errors.join('; '))
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ passed: checks, failed: [], consoleErrors: errors }, null, 2))
} finally {
  await app?.close().catch(() => {})
  await f?.stop().catch(() => {})
}
