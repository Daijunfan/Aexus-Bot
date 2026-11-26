// End-to-end verification for Secretary private chat opt-in persistent Mission +
// Pause / Resume / Force Stop / Archive-stops-timer / Force Delete / 3-Strike Auto Circuit-Breaker.
// Uses isolated temporary AEXUS_BOT_HOME, deterministic fixture engine (0 paid calls), hidden Electron window.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { _electron as electron, expect } from '@playwright/test'
import { desktopExecutable } from './fixtures/desktop-app.mjs'
import { fixtureCore } from './fixtures/headless-core.mjs'

const root = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)

const checks = []
const pageErrors = []
const pass = (label) => {
  checks.push(label)
  console.log('PASS: ' + label)
}

const f = await fixtureCore()
let app = null
let page = null
try {
  const rpc = async (cmd, args = {}, token = null) => {
    const res = await f.request(token, cmd, args)
    assert.ok(res.ok, `${cmd} failed: ${res.error}`)
    return res.data
  }
  const deny = async (cmd, args = {}, token = null, pattern = null) => {
    const res = await f.request(token, cmd, args)
    assert.equal(res.ok, false, `${cmd} should be rejected`)
    if (pattern) assert.match(res.error, pattern)
    return res.error
  }

  const secretary = await f.create('ChiefSecretary', 'secretary')
  const worker = await f.create('BuilderBot', 'employee')
  const secTok = await f.token(secretary.id)
  const workerTok = await f.token(worker.id)

  // =========================================================================
  // 1. Ordinary private chat to Secretary MUST NOT auto-create a persistent Mission
  // =========================================================================
  const casual = await rpc('direct.send', {
    employee: secretary.id,
    text: '今天有什么新闻？',
    clientMessageId: 'casual-news-1',
  })
  assert.ok(casual.directMessageId)
  const afterCasual = await rpc('mission.list', { archived: 'all' })
  assert.equal(afterCasual.length, 0, 'Casual Secretary private chat must NOT create any Mission')
  assert.equal((await rpc('mission.summary')).employees[secretary.id], undefined)
  pass('Core 1: Casual Secretary private chat runs as single-turn conversation (0 Missions auto-created)')

  // =========================================================================
  // 2. Explicit opt-in (`persistentMission: true` / CLI `--persistent-mission`) creates 1 idempotent Mission
  // =========================================================================
  const optIn = await f.cli(
    'direct',
    'send',
    '--employee',
    secretary.id,
    '--text',
    '盯紧季度发布验收直到全部通过',
    '--client-message-id',
    'optin-mission-1',
    '--persistent-mission',
  )
  assert.ok(optIn.directMessageId)
  // Retrying same clientMessageId must NOT create a duplicate mission
  await rpc('direct.send', {
    employee: secretary.id,
    text: '盯紧季度发布验收直到全部通过',
    clientMessageId: 'optin-mission-1',
    persistentMission: true,
  })
  const optInMissions = (await rpc('mission.list', { archived: 'all' })).filter(
    (m) => m.source?.messageId === optIn.directMessageId,
  )
  assert.equal(optInMissions.length, 1, 'Opt-in persistentMission creates exactly 1 idempotent supervised Mission')
  assert.equal(optInMissions[0].type, 'supervised')
  assert.equal(optInMissions[0].secretaryId, secretary.id)
  assert.equal(optInMissions[0].reminderSeconds, 1800)

  // Clean up via Force Stop + Delete
  const stoppedOptIn = await rpc('mission.stop', {
    id: optInMissions[0].id,
    expectedRevision: optInMissions[0].revision,
    reason: 'Cleanup after opt-in test',
  })
  assert.equal(stoppedOptIn.status, 'cancelled')
  assert.equal(stoppedOptIn.nextReminderAt, null)
  const deletedOptIn = await rpc('mission.delete', {
    id: stoppedOptIn.id,
    expectedRevision: stoppedOptIn.revision,
  })
  assert.equal(deletedOptIn.deleted, true)
  pass('Core 2: Opt-in direct.send --persistent-mission registers 1 idempotent supervised Mission and supports Force Stop -> Delete')

  // =========================================================================
  // 3. Pause / Resume / Archive-stops-timer / Force Stop cancels linked questions / Force Delete
  // =========================================================================
  const m = await rpc(
    'mission.create',
    {
      spec: {
        name: 'Lifecycle Safeguard Mission',
        prompt: 'Verify pause, resume, archive, stop, and force-delete controls',
        employeeIds: [worker.id],
        type: 'supervised',
        secretaryId: secretary.id,
        reminderSeconds: 600,
      },
      clientRequestId: 'safeguard-lifecycle-1',
    },
    secTok,
  )
  await f.until(async () => (await rpc('mission.get', { id: m.id })).reminders.length >= 1, 'initial reminder')
  let cur = await rpc('mission.get', { id: m.id })

  // Pause immediately clears nextReminderAt and removes from active summary
  cur = await rpc('mission.pause', { id: m.id, expectedRevision: cur.revision, reason: 'Manual pause' }, secTok)
  assert.equal(cur.status, 'paused')
  assert.equal(cur.pauseReason, 'Manual pause')
  assert.equal(cur.nextReminderAt, null)
  assert.equal((await rpc('mission.summary')).employees[secretary.id], undefined)
  await deny('mission.remind', { id: m.id }, secTok, /Resume/)

  // Resume restores open state + nextReminderAt + resets noProgressCount
  cur = await rpc('mission.resume', { id: m.id, expectedRevision: cur.revision }, secTok)
  assert.equal(cur.status, 'open')
  assert.ok(cur.nextReminderAt)
  assert.equal(cur.noProgressCount, 0)

  // Archive immediately clears nextReminderAt and removes from summary
  cur = await rpc('mission.archive', { id: m.id, archived: true, expectedRevision: cur.revision }, secTok)
  assert.ok(cur.archivedAt)
  assert.equal(cur.nextReminderAt, null)
  assert.equal((await rpc('mission.summary')).employees[secretary.id], undefined)
  cur = await rpc('mission.archive', { id: m.id, archived: false, expectedRevision: cur.revision }, secTok)
  assert.equal(cur.archivedAt, undefined)
  assert.ok(cur.nextReminderAt)

  // Attach a pending question to this mission, then Force Stop -> question must auto-withdraw!
  const q = await rpc(
    'question.ask',
    {
      conversation: 'employee:' + worker.id,
      missionId: m.id,
      question: 'Should we deploy now?',
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
      timeoutSeconds: null,
      clientRequestId: 'stop-cancels-q-1',
    },
    workerTok,
  )
  assert.equal(q.status, 'pending')

  // Un-stopped active mission cannot be deleted without force
  await deny('mission.delete', { id: m.id, expectedRevision: cur.revision }, secTok, /successful or stopped/)

  cur = await rpc('mission.stop', { id: m.id, expectedRevision: cur.revision, reason: 'Aborted by operator' }, secTok)
  assert.equal(cur.status, 'cancelled')
  assert.equal(cur.nextReminderAt, null)
  await f.until(async () => (await rpc('question.get', { id: q.id })).status === 'cancelled', 'linked question cancelled on force stop')
  await rpc('mission.delete', { id: m.id, expectedRevision: cur.revision }, secTok)

  // Active mission CAN be deleted directly with force: true
  const mForce = await rpc(
    'mission.create',
    {
      spec: {
        name: 'Force Delete Target',
        prompt: 'Will be force deleted',
        employeeIds: [worker.id],
        type: 'independent',
        reminderSeconds: 600,
      },
      clientRequestId: 'safeguard-force-del-1',
    },
    secTok,
  )
  const forcedDel = await rpc('mission.delete', { id: mForce.id, expectedRevision: mForce.revision, force: true }, secTok)
  assert.equal(forcedDel.deleted, true)
  pass('Core 3: Pause/Resume/Archive/Force-Stop immediately stop reminders, withdraw linked questions, and support stopped & force deletion')

  // =========================================================================
  // 4. REAL 3-Strike Auto Circuit-Breaker (default maxNoProgressReminders = 3, reminderSeconds = 10)
  // =========================================================================
  await f.until(async () => !(await f.status(worker.id)).busy, 'worker idle before circuit breaker test')
  const cbMission = await rpc(
    'mission.create',
    {
      spec: {
        name: 'Circuit Breaker Verification',
        prompt: 'Agent replies in plain text without calling mission.complete -> must auto-pause after 3 no-progress reminders',
        employeeIds: [worker.id],
        type: 'independent',
        reminderSeconds: 10,
      },
      clientRequestId: 'safeguard-circuit-breaker-1',
    },
    secTok,
  )
  // Wait for 3 interval reminders + 4th tick tripping the circuit breaker (~42s max)
  const tripped = await (async () => {
    const deadline = Date.now() + 55000
    while (Date.now() < deadline) {
      const snap = await rpc('mission.get', { id: cbMission.id })
      if (snap.status === 'paused' && snap.pauseReason === 'circuit_breaker') return snap
      await new Promise((r) => setTimeout(r, 500))
    }
    const last = await rpc('mission.get', { id: cbMission.id })
    throw Error(`Circuit breaker did not trip in time: ${JSON.stringify(last)}`)
  })()
  const intervalReminders = tripped.reminders.filter((r) => r.trigger === 'interval')
  assert.equal(intervalReminders.length, 3, `Expected exactly 3 interval reminders before auto-pause, got ${intervalReminders.length}`)
  assert.equal(tripped.noProgressCount, 3)
  assert.equal(tripped.nextReminderAt, null)
  assert.match(String(tripped.deliveryError || ''), /3 consecutive reminders/i)

  // Resume resets noProgressCount back to 0 cleanly, then stop to clean up
  const cbResumed = await rpc('mission.resume', { id: tripped.id, expectedRevision: tripped.revision }, secTok)
  assert.equal(cbResumed.status, 'open')
  assert.equal(cbResumed.noProgressCount, 0)
  assert.equal(cbResumed.pauseReason, undefined)
  assert.ok(cbResumed.nextReminderAt)
  await rpc('mission.delete', { id: cbResumed.id, expectedRevision: cbResumed.revision, force: true }, secTok)
  pass('Core 4: Auto circuit-breaker trips after exactly 3 consecutive no-progress interval reminders (status=paused, pauseReason=circuit_breaker, nextReminderAt=null)')

  // =========================================================================
  // 5. Hidden-Window Electron UI: Secretary opt-in composer toggle & in-chat confirmation card
  // =========================================================================
  await f.until(async () => !(await f.status(secretary.id)).busy && !(await f.status(worker.id)).busy, 'employees idle before desktop launch')
  await f.cli('settings', 'set', '--theme', 'white', '--language', 'en')
  await f.stop()

  const packaged = process.env.AEXUS_BOT_TEST_APP || ''
  const electronEnv = {
    ...f.env,
    AEXUS_BOT_HIDDEN: '1',
    AEXUS_BOT_WIDTH: '1320',
    AEXUS_BOT_HEIGHT: '840',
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
  await page.getByRole('button', { name: 'Message ChiefSecretary', exact: true }).click()
  const composer = page.locator('.message-conversation .composer textarea')
  await composer.waitFor({ state: 'visible', timeout: 15000 })

  const toggle = page.locator('[data-persistent-mission-toggle="true"]')
  await expect(toggle).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')

  // Send casual message with toggle OFF -> MUST create 0 missions
  const beforeUiMissions = await page.evaluate(() => window.agents.call('mission.list', { archived: 'all' }))
  await composer.fill('顺便问下今天天气怎么样？')
  await composer.press('Enter')
  await expect(page.locator('.message-conversation .transcript')).toContainText('顺便问下今天天气怎么样？')
  await page.waitForTimeout(400)
  const afterCasualUiMissions = await page.evaluate(() => window.agents.call('mission.list', { archived: 'all' }))
  assert.equal(afterCasualUiMissions.length, beforeUiMissions.length, 'UI casual chat with toggle OFF must create 0 Missions')

  // Convert that casual message via Message Options -> "Set as persistent goal" confirmation card!
  const userTurn = page.locator('.turn.user', { hasText: '顺便问下今天天气怎么样？' }).last()
  await userTurn.hover()
  await userTurn.locator('.message-options-trigger').click()
  await page.getByRole('menuitem', { name: 'Set as persistent goal' }).click()
  const confirmCard = page.locator('[data-mission-confirm-card="true"]')
  await expect(confirmCard).toBeVisible()
  await confirmCard.locator('[data-mission-confirm-submit="true"]').click()
  await expect(confirmCard).toHaveCount(0)
  await expect
    .poll(async () => (await page.evaluate(() => window.agents.call('mission.list', { archived: 'all' }))).length)
    .toBe(beforeUiMissions.length + 1)

  // Toggle ON -> verify confirmation banner -> send -> creates 1 Mission AND auto-resets toggle OFF!
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-persistent-mission-banner="true"]')).toBeVisible()
  await composer.fill('持续盯办：本周上线发布检查')
  await composer.press('Enter')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false', { timeout: 10000 })
  await expect
    .poll(async () => (await page.evaluate(() => window.agents.call('mission.list', { archived: 'all' }))).length)
    .toBe(beforeUiMissions.length + 2)

  // Verify hidden window & 0 pageerrors
  const allHidden = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().every((w) => !w.isVisible()),
  )
  assert.equal(allHidden, true, 'All Electron windows must remain hidden')
  assert.equal(pageErrors.length, 0, `Unexpected pageerrors: ${pageErrors.join(' | ')}`)
  pass('UI 5: Secretary composer Persistent Goal toggle defaults OFF, auto-resets after opt-in send, and message confirmation card creates Mission via Core API (0 errors, hidden window)')

  console.log(`\nALL ${checks.length} SECRETARY MISSION SAFEGUARD CHECKS PASSED!`)
} finally {
  if (app) {
    await app
      .evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows()) w.webContents.forcefullyCrashRenderer()
      })
      .catch(() => {})
    await app.close().catch(() => {})
  }
  await f.close().catch(() => {})
}
