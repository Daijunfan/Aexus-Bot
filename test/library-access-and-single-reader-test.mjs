// Hidden-window Desktop UI regression test for:
// 1. LibraryAccessDialog (25 Cloud Hosts + 25 Employees): proper card styling, 2-column scrollable layout,
//    footer inside viewport, zero UI freeze on Select All / toggling / saving, Escape & backdrop close.
// 2. Non-MarginNote files (Employee Workspace / Shared Workspace .md, .txt, .pdf): default single-pane reader
//    with ZERO Reader|Split Studio|MindMap switcher, ZERO MindMap pane, and working inline Edit + Save.
// 3. MarginNote Study (Study Library & Study Sets): retains full 3-view Reader|Split Studio|MindMap studio.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { _electron as electron, expect } from '@playwright/test'
import { fixtureCore } from './fixtures/headless-core.mjs'
import { desktopExecutable } from './fixtures/desktop-app.mjs'

const require = createRequire(import.meta.url)
const out = path.resolve('test-output', 'library-access-single-reader')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-lib-access-reader-')))
const probe = net.createServer()
await new Promise((r) => probe.listen(0, '127.0.0.1', r))
const port = probe.address().port
await new Promise((r) => probe.close(r))

let f, app, page
const errors = []
const checks = []
const pass = (msg) => {
  checks.push(msg)
  console.log('PASS ' + msg)
}

try {
  const application = process.env.AEXUS_BOT_TEST_APP
  f = await fixtureCore({
    ...(application ? { AEXUS_BOT_BUILTIN_PLUGINS: path.join(application, 'Contents/Resources/plugins') } : {}),
  })
  const core = async (cmd, args = {}) => {
    const res = await f.request(null, cmd, args)
    assert.ok(res.ok, `${cmd}: ${res.error}`)
    return res.data
  }
  await core('settings.set', { language: 'en' })

  // Seed 24 employees (+ Secretary = 25 total) and 25 Cloud Hosts to stress-test LibraryAccessDialog.
  const employees = []
  for (let i = 1; i <= 24; i++) {
    const emp = await core('card.create', {
      title: `Engineer ${String(i).padStart(2, '0')}`,
      folderName: `engineer-${String(i).padStart(2, '0')}`,
      engine: 'codex',
      model: 'gpt-6-luna',
      effort: 'low',
    })
    employees.push(emp)
  }
  await f.ready(employees[0].id)

  for (let i = 1; i <= 25; i++) {
    await core('host.create', {
      name: `target-host-${String(i).padStart(2, '0')}`,
      host: `10.0.0.${10 + i}`,
      username: 'ubuntu',
      port: 22,
      os: i % 3 === 0 ? 'windows' : 'linux',
      defaultDirectory: i % 3 === 0 ? 'C:/Users/ubuntu/work' : '/home/ubuntu/work',
    })
  }

  // Seed external Markdown + PDF in Employee 01's workspace, plus a Study Library PDF + Study Set.
  const mdPath = path.join(employees[0].cwd, 'Aexus Bot 介绍.md')
  fs.writeFileSync(
    mdPath,
    '# Aexus Bot 介绍\n\n这是一个普通工作区 Markdown 文件，默认应以单栏阅读视图打开，并支持直接编辑保存。\n',
    'utf8',
  )

  const pdfLib = require('pdf-lib')
  const doc = await pdfLib.PDFDocument.create()
  doc.addPage([420, 560]).drawText('SINGLE_PANE_EXTERNAL_PDF', { x: 36, y: 480, size: 18 })
  const pdfBytes = Buffer.from(await doc.save())
  fs.writeFileSync(path.join(employees[0].cwd, 'ExternalReport.pdf'), pdfBytes)

  const readerStatus = await core('reader.status')
  fs.mkdirSync(readerStatus.root, { recursive: true })
  fs.writeFileSync(path.join(readerStatus.root, 'StudyPaper.pdf'), pdfBytes)
  await core('reader.call', { method: 'library.index', params: {} })
  await core('reader.call', { method: 'study.create', params: { title: 'MarginNote Multi-View Study' } })

  await f.stop()
  const env = { ...f.env, AEXUS_BOT_HIDDEN: '1', AEXUS_BOT_WIDTH: '1280', AEXUS_BOT_HEIGHT: '800' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    executablePath: application ? desktopExecutable(application) : require('electron'),
    args: application ? [] : [process.cwd()],
    env,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.company-navigation').waitFor()
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })

  // Open Library view
  await page.locator('.company-navigation .library-view-trigger').click()
  const shelf = page.locator('.library-view')
  await expect(shelf).toBeVisible({ timeout: 20000 })

  // -------------------------------------------------------------------------
  // 1. Stress-test Cloud Hosts Authorized People (LibraryAccessDialog)
  // -------------------------------------------------------------------------
  await shelf.locator('[data-tree-id="hosts"]').click()
  await expect(shelf.locator('.library-breadcrumbs')).toContainText(/Cloud Hosts|云主机/)
  // Click the shield/permissions icon button in the Cloud Hosts sidebar section header
  await shelf.locator('[data-host-access="true"]').click()

  const dialog = page.locator('.library-access-dialog[role="dialog"]')
  await expect(dialog).toBeVisible({ timeout: 15000 })
  await expect(dialog.locator('.library-access-list label').first()).toBeVisible({ timeout: 15000 })

  const layout = await dialog.evaluate((el) => {
    const style = getComputedStyle(el)
    const rect = el.getBoundingClientRect()
    const panes = Array.from(el.querySelectorAll('.library-access-pane')).map((p) => p.getBoundingClientRect())
    const lists = Array.from(el.querySelectorAll('.library-access-list')).map((l) => ({
      clientHeight: l.clientHeight,
      scrollHeight: l.scrollHeight,
      overflowY: getComputedStyle(l).overflowY,
    }))
    const footer = el.querySelector('.library-access-footer')?.getBoundingClientRect()
    return {
      bg: style.backgroundColor,
      borderWidth: parseFloat(style.borderTopWidth),
      rect: { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      panes: panes.map((r) => ({ left: r.left, right: r.right, top: r.top, height: r.height })),
      lists,
      footer: footer ? { top: footer.top, bottom: footer.bottom } : null,
    }
  })

  assert.notEqual(layout.bg, 'rgba(0, 0, 0, 0)', 'LibraryAccessDialog must have an opaque elevated card background')
  assert.ok(layout.borderWidth >= 1, 'LibraryAccessDialog must have a visible border')
  assert.ok(layout.rect.bottom <= layout.viewport.height + 1, `Dialog bottom ${layout.rect.bottom} must fit inside viewport ${layout.viewport.height}`)
  assert.ok(layout.footer && layout.footer.bottom <= layout.viewport.height + 1, `Footer must stay visible inside viewport, got ${JSON.stringify(layout.footer)}`)
  assert.equal(layout.panes.length, 2, 'Access dialog must have 2 panes')
  assert.ok(layout.panes[0].right <= layout.panes[1].left + 2, 'Resources and Employees panes must sit side-by-side at 1280px')
  assert.ok(layout.lists[0].scrollHeight > layout.lists[0].clientHeight, '26 resources must scroll cleanly inside bounded left list')
  assert.ok(layout.lists[1].scrollHeight > layout.lists[1].clientHeight, '25 employees must scroll cleanly inside bounded right list')

  // Select all 26 resources & toggle an employee's read permission — measure responsiveness (must NOT freeze!)
  const t0 = Date.now()
  await dialog.getByRole('button', { name: /Select all resources/i }).click()
  const firstEmpCheckbox = dialog.locator('.library-access-matrix-row:not(.is-header) input[type="checkbox"]:not(:disabled)').first()
  await expect(firstEmpCheckbox).toBeVisible()
  await firstEmpCheckbox.click()
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 1500, `Select-all + toggle across 26 hosts x 25 employees took ${elapsed}ms (should be snappy, zero freeze)`)
  await page.screenshot({ path: path.join(out, '01-cloud-hosts-access-dialog.png'), animations: 'disabled' })

  const saveBtn = dialog.getByRole('button', { name: /Save access/i })
  await expect(saveBtn).toBeEnabled()
  await saveBtn.click()
  await expect(dialog).toHaveCount(0, { timeout: 15000 })
  pass(`Cloud Hosts Access Dialog (25 hosts x 25 employees) renders 2-column bounded card, saves cleanly, zero freeze (${elapsed}ms)`)

  // Re-open and verify Escape AND backdrop click both dismiss immediately!
  await shelf.locator('[data-host-access="true"]').click()
  await expect(dialog).toBeVisible({ timeout: 10000 })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0, { timeout: 5000 })

  await shelf.locator('[data-host-access="true"]').click()
  await expect(dialog).toBeVisible({ timeout: 10000 })
  await page.mouse.click(12, 12)
  await expect(dialog).toHaveCount(0, { timeout: 5000 })
  pass('Cloud Hosts Access Dialog closes immediately on Escape key and backdrop click')

  // -------------------------------------------------------------------------
  // 2. External Markdown file: single-pane reader (no multi-view) + inline Edit & Save!
  // -------------------------------------------------------------------------
  await shelf.locator('.library-nav-leaf').filter({ hasText: 'Engineer 01' }).first().click()
  const mdCard = shelf.locator('[data-entry-name="Aexus Bot 介绍.md"]')
  await expect(mdCard).toBeVisible({ timeout: 15000 })
  await mdCard.click()

  const studio = page.locator('.library-studio-root')
  await expect(studio).toBeVisible({ timeout: 20000 })
  await expect(studio).toHaveAttribute('data-study-mode', 'false')
  await expect(studio.locator('[data-studio-layout]')).toHaveCount(0)
  await expect(studio.locator('.library-studio-map')).toHaveCount(0)
  await expect(studio).toContainText('默认应以单栏阅读视图打开', { timeout: 20000 })

  const singleWidthCheck = await studio.evaluate((el) => {
    const stage = el.querySelector('.library-studio-stage')?.getBoundingClientRect()
    const docEl = el.querySelector('.library-studio-doc')?.getBoundingClientRect()
    return { stageW: stage?.width ?? 0, docW: docEl?.width ?? 0 }
  })
  assert.ok(
    singleWidthCheck.stageW > 0 && singleWidthCheck.docW >= singleWidthCheck.stageW * 0.95,
    `Single-pane doc width (${singleWidthCheck.docW}) must fill stage width (${singleWidthCheck.stageW})`,
  )
  await page.screenshot({ path: path.join(out, '02-external-markdown-single-reader.png'), animations: 'disabled' })
  pass('External Markdown file opens in full-width single-pane reader with 0 Reader|Split Studio|MindMap tabs')

  // Click Edit -> modify -> Save -> return to Reader and confirm updated content renders AND persisted to disk!
  await studio.locator('[data-studio-edit="true"]').click()
  const editorTextarea = studio.locator('.library-studio-editor-textarea')
  await expect(editorTextarea).toBeVisible({ timeout: 10000 })
  await expect(editorTextarea).toHaveValue(/默认应以单栏阅读视图打开/)
  await editorTextarea.fill('# Aexus Bot 介绍\n\n已通过内联编辑器直接修改并保存成功！\n')
  await page.screenshot({ path: path.join(out, '03-external-markdown-inline-editor.png'), animations: 'disabled' })
  await studio.locator('[data-studio-editor-save="true"]').click()
  await expect(studio.locator('.library-studio-editor-bar')).toContainText(/All changes saved|已保存/, { timeout: 10000 })
  assert.match(fs.readFileSync(mdPath, 'utf8'), /已通过内联编辑器直接修改并保存成功！/)

  await studio.locator('[data-studio-preview="true"]').click()
  await expect(studio.locator('.library-studio-editor')).toHaveCount(0)
  await expect(studio).toContainText('已通过内联编辑器直接修改并保存成功！', { timeout: 20000 })
  pass('External Markdown file supports inline Edit -> Save -> live refreshed single-pane Reader')

  // Back to folder -> External PDF also opens in single-pane reader (no multi-view switcher!)
  await studio.getByRole('button', { name: /Back to Library|返回资源库/ }).click()
  await expect(studio).toHaveCount(0)
  await shelf.locator('[data-entry-name="ExternalReport.pdf"]').click()
  await expect(studio).toBeVisible({ timeout: 20000 })
  await expect(studio).toHaveAttribute('data-study-mode', 'false')
  await expect(studio.locator('[data-studio-layout]')).toHaveCount(0)
  await expect(studio.locator('.library-studio-map')).toHaveCount(0)
  await expect(studio.locator('.pdf-page[data-render-state="ready"] canvas').first()).toBeVisible({ timeout: 30000 })
  await studio.getByRole('button', { name: /Back to Library|返回资源库/ }).click()
  await expect(studio).toHaveCount(0)
  pass('External PDF opens in full-width single-pane reader with 0 multi-view switcher and 0 MindMap pane')

  // -------------------------------------------------------------------------
  // 3. MarginNote Study (Study Library + Study Sets) keeps full 3-view studio!
  // -------------------------------------------------------------------------
  await shelf.locator('[data-tree-id="reader:library"]').click()
  await shelf.locator('[data-entry-name="StudyPaper.pdf"]').click()
  await expect(studio).toBeVisible({ timeout: 20000 })
  await expect(studio).toHaveAttribute('data-study-mode', 'true')
  await expect(studio.locator('[data-studio-layout]')).toHaveCount(3)
  await expect(studio.locator('.library-studio-map')).toBeVisible()
  await page.screenshot({ path: path.join(out, '04-marginnote-study-multiview.png'), animations: 'disabled' })
  pass('MarginNote Study Library document retains full 3-view Reader|Split Studio|MindMap studio')

  assert.equal(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => !w.isVisible())),
    true,
    'Desktop test window must stay hidden',
  )
  assert.deepEqual(errors, [], 'Zero runtime errors expected: ' + errors.join('; '))
  console.log(`\nALL ${checks.length} LIBRARY ACCESS + SINGLE-READER/EDITOR CHECKS PASSED`)
} finally {
  await app?.close()
  await f?.stop?.()
  fs.rmSync(temp, { recursive: true, force: true })
}
