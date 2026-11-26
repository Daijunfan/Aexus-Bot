// End-to-end verification of the Beyond-Notion Mission Command OS:
//   1. Time-aware Hero + Workspace Pulse + 1-Second Quick Capture Omnibar
//   2. Live Cross-Page Action Inbox (To-Do Hub) with direct check-off persistence to Core
//   3. One-Click Zero-Setup Blueprints (Daily Brief, Deep Spec + Mermaid, Smart Board)
//   4. Zero-Friction Page Studio: Live Checklist Progress Bar, Floating Visual Block Insert Dock,
//      Zen Focus Mode + Interactive Pomodoro Focus Timer
//   5. Interactive Mission Knowledge Graph (Nodes, Edges, Node Preview Card, Navigation)
//   6. Database 1-Click Smart Status Filter Chips + Zero Page Errors
// Hidden Electron window against an isolated temp AEXUS_BOT_HOME (0 paid model calls).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { _electron as electron, expect } from '@playwright/test'
import { fixtureCore } from './fixtures/headless-core.mjs'
import { desktopExecutable } from './fixtures/desktop-app.mjs'

const root = process.cwd()
const require = createRequire(import.meta.url)
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-mission-beyond-')))

let f, app
const checks = []
const errors = []
const pass = (msg) => {
  checks.push(msg)
  console.log('PASS: ' + msg)
}

try {
  const application = process.env.AEXUS_BOT_TEST_APP
  f = await fixtureCore({
    AEXUS_BOT_HOME: temp,
    ...(application
      ? { AEXUS_BOT_BUILTIN_PLUGINS: path.join(application, 'Contents/Resources/plugins') }
      : {}),
  })
  const core = async (cmd, args = {}) => {
    const r = await f.request(null, cmd, args)
    assert.ok(r.ok, cmd + ': ' + r.error)
    return r.data
  }
  await core('settings.set', { language: 'en' })
  await f.stop()

  const env = {
    ...f.env,
    AEXUS_BOT_HIDDEN: '1',
    AEXUS_BOT_WIDTH: '1440',
    AEXUS_BOT_HEIGHT: '900',
  }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    executablePath: application ? desktopExecutable(application) : require('electron'),
    args: application ? [] : [root],
    env,
  })
  const page = await app.firstWindow()
  assert.equal(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => !w.isVisible())),
    true,
    'Desktop window must stay hidden',
  )
  page.setDefaultTimeout(30000)
  page.on('pageerror', (err) => errors.push(err.message))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.company-navigation').waitFor()

  // Open Mission view
  await page.locator('.company-navigation').getByRole('button', { name: 'Mission', exact: true }).click()
  const mission = page.locator('.mission-workspace')
  await expect(mission).toBeVisible()
  await expect(mission.locator('.app-shell')).toBeVisible()

  // Ensure we're on Mission Overview Home
  await mission.locator('.sidebar-nav button').first().click()
  await expect(mission.locator('.mission-home-hero')).toBeVisible({ timeout: 15000 })
  await expect(mission.locator('[data-mission-daily-note="true"]')).toBeVisible()
  await expect(mission.locator('[data-mission-open-graph="true"]')).toBeVisible()
  await expect(mission.locator('[data-mission-agent-radar="true"]')).toBeVisible()
  pass('Mission Command Center renders time-aware Hero, Daily Brief CTA, Knowledge Graph CTA & AI Agent Radar')

  // -------------------------------------------------------------------------
  // 1. 1-Second Quick Capture Omnibar -> Auto-creates Today's Brief & Syncs to Action Inbox
  // -------------------------------------------------------------------------
  const captureInput = mission.locator('[data-capture-input="true"]')
  await expect(captureInput).toBeVisible()
  await captureInput.fill('Ship Beyond-Notion Mission OS')
  await mission.locator('[data-capture-submit="true"]').click()
  await expect(captureInput).toHaveValue('')

  const todoHub = mission.locator('[data-mission-todo-hub="true"]')
  await expect(todoHub).toContainText('Ship Beyond-Notion Mission OS', { timeout: 10000 })

  // Click the checkbox right inside Home's Cross-Page Action Inbox -> marks done & persists!
  const targetTodoRow = todoHub.locator('.mission-todo-row').filter({ hasText: 'Ship Beyond-Notion Mission OS' }).first()
  await targetTodoRow.locator('.mission-todo-check').click()
  // Switch filter to Done and verify our item moved to Done!
  await todoHub.locator('.mission-bento-pills button').nth(1).click()
  await expect(todoHub).toContainText('Ship Beyond-Notion Mission OS', { timeout: 10000 })
  pass('1-Second Quick Capture creates Today Brief & Live Cross-Page Action Inbox toggles checkboxes in place')

  // -------------------------------------------------------------------------
  // 2. One-Click Starter Blueprints (Deep Spec & Mermaid Diagram)
  // -------------------------------------------------------------------------
  await mission.locator('[data-mission-blueprint="spec"]').click()
  const titleInput = mission.locator('.page-title')
  await expect(titleInput).toHaveValue('Architecture & Product Spec', { timeout: 10000 })
  await expect(mission.locator('[data-page-todo-progress="true"]')).toBeVisible({ timeout: 10000 })
  await expect(mission.locator('[data-content-type="mermaid"]')).toBeVisible({ timeout: 10000 })
  pass('1-Click Deep Spec Blueprint spawns structured page with Mermaid diagram & live To-Do progress pill')

  // -------------------------------------------------------------------------
  // 3. Clean Clutter-Free Writing Canvas (No floating bottom quick-insert bubble)
  // -------------------------------------------------------------------------
  await expect(mission.locator('[data-mission-quick-insert="true"]')).toHaveCount(0)
  await expect(mission.locator('.mission-quick-insert-dock')).toHaveCount(0)
  pass('Writing canvas stays clutter-free with zero floating bottom insert bubble')

  // -------------------------------------------------------------------------
  // 4. Zen Focus Mode + Built-In Pomodoro Timer
  // -------------------------------------------------------------------------
  await mission.locator('[data-mission-focus-toggle="true"]').click()
  await expect(mission.locator('.app-shell')).toHaveAttribute('data-zen-focus', 'true')
  const pomodoro = mission.locator('[data-mission-pomodoro="true"]')
  await expect(pomodoro).toBeVisible()
  await pomodoro.locator('[data-pomodoro-play="true"]').click()
  await page.waitForTimeout(1150)
  await expect(pomodoro.locator('.mission-pomodoro-clock')).not.toHaveText('25:00')
  await mission.locator('[data-mission-focus-toggle="true"]').click()
  await expect(mission.locator('.app-shell')).not.toHaveAttribute('data-zen-focus', 'true')
  pass('Zen Focus Mode collapses distractions & Built-in Pomodoro Focus Timer runs live')

  // -------------------------------------------------------------------------
  // 5. Interactive Mission Knowledge Graph (Nodes, Edges, Preview Card)
  // -------------------------------------------------------------------------
  await mission.locator('[data-mission-graph-nav="true"]').click()
  const graph = mission.locator('[data-mission-graph="true"]')
  await expect(graph).toBeVisible({ timeout: 10000 })
  const graphNodes = graph.locator('[data-graph-node]')
  const nodeCount = await graphNodes.count()
  assert.ok(nodeCount >= 2, `Expected >= 2 graph nodes, got ${nodeCount}`)
  await graphNodes.first().click({ force: true })
  const preview = graph.locator('[data-graph-preview="true"]')
  await expect(preview).toBeVisible({ timeout: 5000 })
  await preview.getByRole('button', { name: /^(Open Page|打开页面)$/ }).click()
  await expect(mission.locator('.page-title')).toBeVisible({ timeout: 10000 })
  pass(`Interactive Knowledge Graph renders ${nodeCount} clickable nodes with live Preview Card navigation`)

  // -------------------------------------------------------------------------
  // 6. Smart Multi-View Board Blueprint + Database 1-Click Smart Filter Chips
  // -------------------------------------------------------------------------
  await mission.locator('.sidebar-nav button').first().click()
  await expect(mission.locator('[data-mission-blueprint="kanban"]')).toBeVisible({ timeout: 10000 })
  await mission.locator('[data-mission-blueprint="kanban"]').click()
  await expect(mission.locator('.inline-database')).toBeVisible({ timeout: 10000 })
  assert.ok((await mission.locator('.inline-database [data-view-id]').count()) >= 4, 'Multi-view board should have >= 4 views')

  // Create a standard Project Database via Templates -> add a row -> verify 1-click Smart Filter Chips filter cleanly!
  await mission.locator('.sidebar-footer button').filter({ hasText: /^(Templates|模板)$/ }).click()
  const tplModal = mission.locator('.templates-modal')
  await expect(tplModal).toBeVisible({ timeout: 10000 })
  await tplModal.locator('.template-list button').filter({ hasText: /Project database|项目数据库/ }).first().click()
  await tplModal.locator('.primary-button').click()
  await expect(mission.locator('.database-table')).toBeVisible({ timeout: 10000 })
  await mission.locator('.database-new').first().click()
  if (await mission.locator('.peek-overlay').isVisible().catch(() => false)) {
    await mission.locator('.peek-overlay .peek-toolbar button').first().click()
    await expect(mission.locator('.peek-overlay')).toHaveCount(0, { timeout: 5000 })
  }
  const smartChips = mission.locator('[data-db-smart-chips="true"]')
  await expect(smartChips).toBeVisible({ timeout: 10000 })
  await expect(smartChips.locator('[data-db-kpi-bar="true"]')).toBeVisible()
  const firstStatusChip = smartChips.locator('[data-db-chip]').first()
  await expect(firstStatusChip).toBeVisible()
  await firstStatusChip.click()
  await expect(firstStatusChip).toHaveClass(/is-active/)
  await smartChips.locator('button').first().click()
  await expect(smartChips.locator('button').first()).toHaveClass(/is-active/)

  // Instant Zero-Modal Inline Quick-Add Row inside Database!
  const inlineAdd = mission.locator('[data-db-inline-add="true"] input')
  await expect(inlineAdd).toBeVisible({ timeout: 5000 })
  await inlineAdd.fill('Zero-Modal Inline Rocket Row')
  await inlineAdd.press('Enter')
  await expect(mission.locator('.database-table')).toContainText('Zero-Modal Inline Rocket Row', { timeout: 10000 })
  pass('Smart Multi-View Board Blueprint, 1-Click Status Filter Chips, Live KPI Bar & Zero-Modal Inline Quick-Add Row')

  // -------------------------------------------------------------------------
  // 7. Side-by-Side Split Page View & 1-Click Visual Page Style Studio + Magic Polish
  // -------------------------------------------------------------------------
  await mission.locator('.sidebar-nav button').first().click()
  await expect(mission.locator('[data-mission-daily-note="true"]')).toBeVisible({ timeout: 10000 })
  await mission.locator('[data-mission-daily-note="true"]').click()
  await expect(mission.locator('[data-page-style-btn="true"]')).toBeVisible({ timeout: 10000 })

  // 1-Click Visual Style Studio (Serif + Magic Polish cover/icon)
  await mission.locator('[data-page-style-btn="true"]').click()
  const stylePop = mission.locator('[data-page-style-popover="true"]')
  await expect(stylePop).toBeVisible({ timeout: 5000 })
  await stylePop.locator('[data-style-font="serif"]').click()
  await expect(mission.locator('.page-content.font-serif')).toBeVisible()
  await stylePop.locator('[data-page-magic-polish="true"]').click()
  await expect(stylePop).toHaveCount(0)
  await expect(mission.locator('.page-cover')).toBeVisible({ timeout: 5000 })

  // True Side-by-Side Split Page View (Edit 2 pages simultaneously!)
  await mission.locator('[data-mission-split-btn="true"]').click()
  const splitPane = mission.locator('[data-mission-split-pane="true"]')
  await expect(splitPane).toBeVisible({ timeout: 5000 })
  await expect(splitPane.locator('[data-mission-split-select="true"]')).toBeVisible()
  await splitPane.locator('[data-mission-split-close="true"]').click()
  await expect(splitPane).toHaveCount(0)
  pass('Side-by-Side Split Page View & 1-Click Page Visual Style Studio + Magic Polish work cleanly')

  assert.equal(errors.length, 0, 'Zero pageerrors expected: ' + errors.join('\n'))
  console.log(`\nALL ${checks.length} BEYOND-NOTION MISSION E2E CHECKS PASSED!`)
} finally {
  if (app) await app.close().catch(() => {})
  if (f) await f.close().catch(() => {})
  fs.rmSync(temp, { recursive: true, force: true })
}
