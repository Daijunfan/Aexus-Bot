// Comprehensive hidden-Electron E2E verification for:
// 1. Trackpad Pinch-to-Zoom on BOTH Margin PDF Reader & MindMap Canvas
// 2. MarginNote 1-Click Color-to-Map Highlighting + Existing Highlight Quick-Bar
// 3. Pointer-Driven Drag-Into-Node (Child / Sibling Reorder / Alt-Merge)
// 4. 7 XMind Layouts (Balanced, Fishbone, Radial, Org, Logic, Tree, Horizontal) with zero overlap
// 5. XMind Themes, Tapered/Elbow Lines, Templates, Focus Breadcrumbs, Search, Minimap, Live Linking
// 6. Notion Card Properties, / Slash Commands, and Live Interactive On-Card Checklists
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
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-margin-xmind-')))

let f, app, page
const checks = []
const errors = []
const pass = (msg) => {
  checks.push(msg)
  console.log('PASS:', msg)
}

try {
  const application = process.env.AEXUS_BOT_TEST_APP
  f = await fixtureCore(
    application ? { AEXUS_BOT_BUILTIN_PLUGINS: path.join(application, 'Contents/Resources/plugins') } : {},
  )
  const core = async (cmd, args = {}) => {
    const r = await f.request(null, cmd, args)
    assert.ok(r.ok, `${cmd}: ${r.error}`)
    return r.data
  }
  await core('settings.set', { language: 'en' })

  const pdfLib = require('pdf-lib')
  const pdfDoc = await pdfLib.PDFDocument.create()
  const p1 = pdfDoc.addPage([460, 620])
  p1.drawText('MARGINNOTE READER BENCHMARK — Page One', { x: 36, y: 540, size: 15 })
  p1.drawText('Neural scaling laws predict loss as a power law of compute.', { x: 36, y: 495, size: 12 })
  p1.drawText('Attention mechanisms route information across long contexts.', { x: 36, y: 460, size: 12 })
  p1.drawRectangle({ x: 44, y: 310, width: 250, height: 110, borderWidth: 2 })
  p1.drawText('Figure 1: Throughput vs Memory Bandwidth', { x: 60, y: 360, size: 11 })
  const p2 = pdfDoc.addPage([460, 620])
  p2.drawText('Page Two — Distributed Training Topologies', { x: 36, y: 540, size: 15 })
  const pdfBytes = Buffer.from(await pdfDoc.save())

  const readerRoot = (await core('reader.status')).root
  fs.mkdirSync(readerRoot, { recursive: true })
  fs.writeFileSync(path.join(readerRoot, 'NeuralScaling.pdf'), pdfBytes)
  await core('reader.call', { method: 'library.index', params: {} })

  const studySet = await core('reader.call', {
    method: 'study.create',
    params: { title: 'XMind Notion Fusion Study', description: 'E2E suite' },
  })
  await core('reader.call', {
    method: 'study.documents.add',
    params: { setId: studySet.id, expectedRevision: 1, paths: ['NeuralScaling.pdf'] },
  })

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
  page = await app.firstWindow()
  assert.equal(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => !w.isVisible())),
    true,
    'Desktop window must stay hidden',
  )
  page.setDefaultTimeout(30000)
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.company-navigation').waitFor()

  const rpc = (cmd, args = {}) =>
    page.evaluate(([c, a]) => window.agents.call(c, a), [cmd, args])

  await page.locator('.company-navigation .library-view-trigger').click()
  const shelf = page.locator('section.library-view')
  await expect(shelf).toBeVisible({ timeout: 20000 })
  await shelf.locator('[data-tree-id="study-sets"]').click()
  await shelf.locator(`[data-study-set-card="${studySet.id}"]`).click()

  const studio = page.locator('.library-studio-root')
  await expect(studio).toBeVisible({ timeout: 20000 })
  await expect(studio.locator('.pdf-page[data-render-state="ready"] canvas').first()).toBeVisible({
    timeout: 30000,
  })

  // -------------------------------------------------------------------------
  // 1. Trackpad Pinch-to-Zoom on PDF Reader AND MindMap Canvas
  // -------------------------------------------------------------------------
  const parsePct = (s) => Number.parseInt(String(s || '').replace(/[^0-9]/g, ''), 10)
  const pdfZoomBadge = studio.locator('[data-reader-zoom-pct="true"]')
  const pdfZoomBefore = parsePct(await pdfZoomBadge.textContent())
  const pdfScroller = studio.locator('.native-pdf-scroller')
  const pdfBox = await pdfScroller.boundingBox()
  assert.ok(pdfBox && pdfBox.width > 120, 'PDF scroller must have bounds')

  await pdfScroller.evaluate((el, box) => {
    for (let i = 0; i < 6; i++) {
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -14,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
        }),
      )
    }
  }, pdfBox)
  await page.waitForTimeout(260)
  const pdfZoomAfterIn = parsePct(await pdfZoomBadge.textContent())
  assert.ok(
    pdfZoomAfterIn > pdfZoomBefore + 10,
    `PDF pinch-in must raise zoom (${pdfZoomBefore}% -> ${pdfZoomAfterIn}%)`,
  )

  await pdfScroller.evaluate((el, box) => {
    for (let i = 0; i < 6; i++) {
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: 14,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
        }),
      )
    }
  }, pdfBox)
  await page.waitForTimeout(260)
  const pdfZoomAfterOut = parsePct(await pdfZoomBadge.textContent())
  assert.ok(
    pdfZoomAfterOut < pdfZoomAfterIn - 5,
    `PDF pinch-out must reduce zoom (${pdfZoomAfterIn}% -> ${pdfZoomAfterOut}%)`,
  )

  // Reset PDF zoom cleanly
  await pdfZoomBadge.click()

  // MindMap Pinch-to-Zoom
  const mapZoomBadge = studio.locator('[data-mindmap-zoom-pct="true"]')
  const mapZoomBefore = parsePct(await mapZoomBadge.textContent())
  const mapCanvas = studio.locator('.mn-canvas')
  const mapBox = await mapCanvas.boundingBox()
  assert.ok(mapBox && mapBox.width > 120, 'MindMap canvas must have bounds')

  await mapCanvas.evaluate((el, box) => {
    for (let i = 0; i < 5; i++) {
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -16,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
        }),
      )
    }
  }, mapBox)
  await page.waitForTimeout(240)
  const mapZoomAfter = parsePct(await mapZoomBadge.textContent())
  assert.ok(
    mapZoomAfter > mapZoomBefore + 10,
    `MindMap pinch-in must raise zoom (${mapZoomBefore}% -> ${mapZoomAfter}%)`,
  )
  await mapZoomBadge.click()
  pass(`Trackpad pinch-to-zoom works on PDF (${pdfZoomBefore}%->${pdfZoomAfterIn}%->${pdfZoomAfterOut}%) and MindMap (${mapZoomBefore}%->${mapZoomAfter}%)`)

  // -------------------------------------------------------------------------
  // 2. 1-Click Color-to-Map Selection Excerpt + Existing Highlight Quick-Bar
  // -------------------------------------------------------------------------
  // Wait for PDF text layer spans to mount
  await expect(studio.locator('.pdf-page[data-page-number="1"] .nsp-text-layer span').first()).toBeVisible({
    timeout: 15000,
  })
  // Select text programmatically inside PDF text layer and trigger mouseup
  await studio.evaluate(() => {
    const spans = Array.from(
      document.querySelectorAll('.pdf-page[data-page-number="1"] .nsp-text-layer span'),
    ).filter((s) => (s.textContent || '').trim().length > 6)
    const target = spans[1] || spans[0]
    if (!target || !target.firstChild) throw new Error('No PDF text span available')
    const range = document.createRange()
    range.selectNodeContents(target)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const scroller = document.querySelector('.native-pdf-scroller')
    scroller.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })

  const popover = page.locator('.nsp-excerpt-popover')
  await expect(popover).toBeVisible({ timeout: 5000 })
  await expect(popover.locator('.nsp-color-dot')).toHaveCount(8)

  // SINGLE CLICK on blue dot -> MUST immediately highlight & spawn node in MindMap!
  await popover.locator('[data-excerpt-color="blue"]').click()
  await expect(popover).toHaveCount(0, { timeout: 10000 })
  await expect(studio.locator('.mn-node')).toHaveCount(1, { timeout: 10000 })
  await expect(studio.locator('.nsp-highlight')).toHaveCount(1)

  // Verify the card was persisted in blue in Core!
  let setState = await rpc('reader.call', { method: 'study.get', params: { setId: studySet.id } })
  assert.equal(setState.cards.length, 1)
  assert.equal(setState.cards[0].color, 'blue')
  const firstExcerptId = setState.cards[0].id

  // Click the existing PDF highlight -> quickbar appears -> 1-click recolor to purple!
  await studio.locator('.nsp-highlight').first().click()
  const hlQuickbar = page.locator('[data-highlight-quickbar="true"]')
  await expect(hlQuickbar).toBeVisible({ timeout: 5000 })
  await hlQuickbar.locator('[data-hl-recolor="purple"]').click()
  await expect
    .poll(async () => {
      const s = await rpc('reader.call', { method: 'study.get', params: { setId: studySet.id } })
      return s.cards.find((c) => c.id === firstExcerptId)?.color
    })
    .toBe('purple')
  pass('1-click color-to-map highlighting (8 colors) + existing highlight floating recolor quickbar')

  // Close inspector so canvas is spacious for drag tests
  if (await studio.locator('.mn-inspector').isVisible()) {
    await studio.locator('.mn-inspector').getByRole('button', { name: /^(Close|关闭)$/ }).click()
  }

  // -------------------------------------------------------------------------
  // 3. Pointer-Driven Drag-Into-Node (Child Attach + Sibling Reorder + Alt-Merge)
  // -------------------------------------------------------------------------
  // Create three more root notes cleanly via Core so we have deterministic nodes
  const curSet = await rpc('reader.call', { method: 'study.get', params: { setId: studySet.id } })
  const rootBRes = await rpc('reader.call', {
    method: 'study.note.create',
    params: { setId: studySet.id, expectedRevision: curSet.revision, title: 'Branch Beta' },
  })
  const nodeB = rootBRes.cards.find((c) => c.title === 'Branch Beta')
  const rootCRes = await rpc('reader.call', {
    method: 'study.note.create',
    params: { setId: studySet.id, expectedRevision: rootBRes.revision, title: 'Branch Gamma' },
  })
  const nodeC = rootCRes.cards.find((c) => c.title === 'Branch Gamma')
  const rootDRes = await rpc('reader.call', {
    method: 'study.note.create',
    params: { setId: studySet.id, expectedRevision: rootCRes.revision, title: 'Merge Candidate' },
  })
  const nodeD = rootDRes.cards.find((c) => c.title === 'Merge Candidate')

  // Trigger studio UI refresh cleanly by adding one more root note via UI toolbar
  await studio.locator('.mn-toolbar').getByRole('button', { name: /^(Root Note|新建根节点)$/ }).first().click()
  await expect(studio.locator('.mn-node')).toHaveCount(5, { timeout: 10000 })
  if (await studio.locator('.mn-inspector').isVisible()) {
    await studio.locator('.mn-inspector').getByRole('button', { name: /^(Close|关闭)$/ }).click()
  }
  await studio.locator('.mn-toolbar').getByRole('button', { name: /^(Fit|适配视图)$/ }).click()
  await page.waitForTimeout(320)

  // Drag Branch Beta onto CENTER of firstExcerptId -> attaches as child!
  const srcB = studio.locator(`.mn-node[data-card-id="${nodeB.id}"]`)
  const tgtA = studio.locator(`.mn-node[data-card-id="${firstExcerptId}"]`)
  const bBox = await srcB.boundingBox()
  const aBox = await tgtA.boundingBox()
  assert.ok(bBox && aBox, 'Nodes B and A must have bounding boxes')

  await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2, { steps: 10 })
  await expect(tgtA).toHaveAttribute('data-drop-zone', 'child')
  await page.mouse.up()

  await expect
    .poll(async () => {
      const s = await rpc('reader.call', { method: 'study.get', params: { setId: studySet.id } })
      return s.cards.find((c) => c.id === nodeB.id)?.parentId
    })
    .toBe(firstExcerptId)

  // Drag Branch Gamma onto CENTER of firstExcerptId as a second child
  await page.waitForTimeout(340)
  const srcC = studio.locator(`.mn-node[data-card-id="${nodeC.id}"]`)
  const cBox = await srcC.boundingBox()
  const aBox2 = await tgtA.boundingBox()
  await page.mouse.move(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(aBox2.x + aBox2.width / 2, aBox2.y + aBox2.height / 2, { steps: 10 })
  await page.mouse.up()
  await expect
    .poll(async () => {
      const s = await rpc('reader.call', { method: 'study.get', params: { setId: studySet.id } })
      return s.cards.find((c) => c.id === nodeC.id)?.parentId
    })
    .toBe(firstExcerptId)

  // Now Fit so both depth-1 children are centered in Split Studio, then drag Gamma onto TOP 15% of Beta!
  await studio.locator('.mn-toolbar').getByRole('button', { name: /^(Fit|适配视图)$/ }).click()
  await page.waitForTimeout(340)
  const cBox2 = await srcC.boundingBox()
  const bBox2 = await srcB.boundingBox()
  await page.mouse.move(cBox2.x + cBox2.width / 2, cBox2.y + cBox2.height / 2)
  await page.mouse.down()
  await page.mouse.move(bBox2.x + bBox2.width / 2, bBox2.y + bBox2.height * 0.12, { steps: 10 })
  await expect(srcB).toHaveAttribute('data-drop-zone', 'before')
  await page.mouse.up()
  await expect
    .poll(async () => {
      const s = await rpc('reader.call', { method: 'study.get', params: { setId: studySet.id } })
      const kids = s.cards.filter((c) => c.parentId === firstExcerptId).map((c) => c.id)
      return kids[0]
    })
    .toBe(nodeC.id)

  // Hold Alt + drag Merge Candidate onto Branch Beta -> merges into Beta!
  await studio.locator('.mn-toolbar').getByRole('button', { name: /^(Fit|适配视图)$/ }).click()
  await page.waitForTimeout(340)
  const srcD = studio.locator(`.mn-node[data-card-id="${nodeD.id}"]`)
  const dBox = await srcD.boundingBox()
  const bBox3 = await srcB.boundingBox()
  await page.keyboard.down('Alt')
  await page.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(bBox3.x + bBox3.width / 2, bBox3.y + bBox3.height / 2, { steps: 10 })
  await expect(srcB).toHaveAttribute('data-drop-zone', 'merge')
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await expect(studio.locator('.mn-node')).toHaveCount(4, { timeout: 10000 })
  pass('Pointer-driven drag-into-node: attach as child + top-edge sibling reorder + Alt-merge')
  await expect(studio.locator('.mn-inspector')).toHaveCount(0)

  // -------------------------------------------------------------------------
  // 4. Hover Quick-Add (+), All 7 XMind Layouts (Zero Overlap), Themes, Lines, Minimap, Search, Focus
  // -------------------------------------------------------------------------
  await tgtA.hover()
  await studio.locator(`[data-node-quick-add="${firstExcerptId}"]`).click()
  const quickInline = studio.locator('.mn-node-inline-input')
  await expect(quickInline).toBeVisible()
  await quickInline.fill('Quick Child Topic')
  await quickInline.press('Enter')
  await expect(studio.locator('.mn-node', { hasText: 'Quick Child Topic' })).toBeVisible()
  if (await studio.locator('.mn-inspector').isVisible()) {
    await studio.locator('.mn-inspector').getByRole('button', { name: /^(Close|关闭)$/ }).click()
  }

  // Test all 7 XMind layouts and verify ZERO node overlap in each!
  const structSelect = studio.locator('[data-mindmap-structure="true"]')
  for (const mode of ['balanced', 'fishbone', 'radial', 'org', 'logic', 'tree', 'mindmap']) {
    await structSelect.selectOption(mode)
    await page.waitForTimeout(320)
    const overlaps = await studio.locator('.mn-node').evaluateAll((els) => {
      const rects = els.map((el) => {
        const r = el.getBoundingClientRect()
        return { id: el.getAttribute('data-card-id'), l: r.left, t: r.top, r: r.right, b: r.bottom }
      })
      const hits = []
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i]
          const b = rects[j]
          const ix = Math.min(a.r, b.r) - Math.max(a.l, b.l)
          const iy = Math.min(a.b, b.b) - Math.max(a.t, b.t)
          if (ix > 4 && iy > 4) hits.push(`${a.id}<->${b.id}`)
        }
      }
      return hits
    })
    assert.deepEqual(overlaps, [], `Layout "${mode}" must have zero node overlap: ${overlaps.join(', ')}`)
  }
  pass('All 7 XMind layouts (Balanced, Fishbone, Radial, Org, Logic, Tree, Horizontal) render with zero overlap')

  // Style Popover: Theme + Line Style + Minimap visible
  await studio.locator('[data-mindmap-style-btn="true"]').click()
  const stylePop = studio.locator('[data-mindmap-style-popover="true"]')
  await expect(stylePop).toBeVisible()
  await stylePop.locator('[data-map-theme="forest"]').click()
  await stylePop.locator('[data-map-line="elbow"]').click()
  await stylePop.locator('[data-map-line="tapered"]').click()
  await studio.locator('[data-mindmap-style-btn="true"]').click()
  await expect(studio.locator('[data-mindmap-minimap="true"]')).toBeVisible()

  // Live Canvas Search (dims non-matches)
  await studio.locator('[data-mindmap-search-btn="true"]').click()
  const searchOverlay = studio.locator('[data-mindmap-search-overlay="true"]')
  await expect(searchOverlay).toBeVisible()
  await searchOverlay.locator('input').fill('Quick Child')
  await expect(studio.locator('.mn-node.is-search-match')).toHaveCount(1)
  await expect(studio.locator('.mn-node.is-search-dimmed').first()).toBeVisible()
  await searchOverlay.locator('button').click()

  // Focus / Hoist Branch + Breadcrumbs
  await tgtA.click()
  const quickbar = studio.locator('[data-node-quickbar="true"]')
  await expect(quickbar).toBeVisible()
  await quickbar.locator('[data-qb-focus="true"]').click()
  await expect(studio.locator('[data-focus-breadcrumbs="true"]')).toBeVisible()
  await studio.locator('[data-focus-breadcrumbs="true"] button').first().click()
  await expect(studio.locator('[data-focus-breadcrumbs="true"]')).toHaveCount(0)
  pass('XMind Themes, Tapered/Elbow Lines, Minimap, Canvas Search dimming, and Focus Branch breadcrumbs')

  // -------------------------------------------------------------------------
  // 5. Notion Card Properties + Slash Commands + Live On-Canvas Checklist Toggle
  // -------------------------------------------------------------------------
  // Inspector MUST stay closed after selecting/dragging; open it explicitly via quickbar button!
  const inspector = studio.locator('.mn-inspector')
  await expect(inspector).toHaveCount(0)
  await quickbar.locator('[data-qb-inspect="true"]').click()
  await expect(inspector).toBeVisible()
  await inspector.locator('[data-notion-symbol-toggle="true"]').click()
  await inspector.locator('[data-symbol-pick="idea"]').click()
  await inspector.locator('[data-notion-priority="1"]').click()
  await inspector.locator('[data-notion-status="true"]').selectOption('doing')
  await inspector.locator('[data-notion-progress="50"]').click()
  await inspector.locator('[data-notion-shape="true"]').selectOption('pill')

  // Open Slash Command Menu & insert /todo + /callout
  await inspector.locator('[data-notion-slash-trigger="true"]').click()
  await expect(inspector.locator('[data-notion-slash-menu="true"]')).toBeVisible()
  await inspector.locator('[data-slash-cmd="todo"]').click()
  const noteTextarea = inspector.locator('.mn-notion-textarea-wrap textarea')
  await expect(noteTextarea).toHaveValue(/- \[ \]/)
  await noteTextarea.fill('- [ ] Verify scaling exponent\n- [x] Read appendix\n> 💡 Core takeaway')
  await expect(noteTextarea).toHaveValue(/^- \[ \] Verify scaling exponent/)
  await inspector.getByRole('button', { name: /^(Save Card|保存卡片)$/ }).click()

  // Verify symbol, priority P1, status, and live clickable checkbox appear DIRECTLY on MindMap node!
  await expect(tgtA.locator('.mn-node-symbol')).toHaveText('💡')
  await expect(tgtA.locator('.mn-marker-prio')).toHaveText('P1')
  await expect(tgtA.locator('[data-node-todos="true"] input[type="checkbox"]')).toHaveCount(2)

  // Click the unchecked checkbox right on the MindMap canvas node -> persists `- [x]` in Core!
  await tgtA.locator('[data-node-todos="true"] input[type="checkbox"]').first().click()
  await expect
    .poll(async () => {
      const s = await rpc('reader.call', { method: 'study.get', params: { setId: studySet.id } })
      return s.cards.find((c) => c.id === firstExcerptId)?.note || ''
    })
    .toContain('- [x] Verify scaling exponent')
  pass('Notion Properties (Symbol/P1/Status/Progress/Pill) + / Slash Commands + Live On-Canvas Checklist Toggle')

  // -------------------------------------------------------------------------
  // 6. Zero Horizontal Toolbar Overflow Check
  // -------------------------------------------------------------------------
  const overflow = await studio.evaluate((rootEl) => {
    const nsp = rootEl.querySelector('.nsp-toolbar')
    const mn = rootEl.querySelector('.mn-toolbar')
    const ex = mn?.querySelector('[data-mindmap-export="true"]')
    const mnR = mn?.getBoundingClientRect()
    const exR = ex?.getBoundingClientRect()
    return {
      nspOverflow: (nsp?.scrollWidth || 0) - (nsp?.clientWidth || 0),
      mnOverflow: (mn?.scrollWidth || 0) - (mn?.clientWidth || 0),
      exportVisible: Boolean(mnR && exR && exR.right <= mnR.right + 2),
    }
  })
  assert.ok(overflow.nspOverflow <= 2, `PDF toolbar overflow=${overflow.nspOverflow}`)
  assert.ok(overflow.mnOverflow <= 2, `MindMap toolbar overflow=${overflow.mnOverflow}`)
  assert.equal(overflow.exportVisible, true, 'MindMap Export button must be 100% inside toolbar')
  pass('Zero horizontal toolbar clipping on both Reader and MindMap panes')

  // -------------------------------------------------------------------------
  // 7. Native MarginNote 4 Document Reader (Auto-Excerpt, 4-Tab Navigator,
  //    Thumbnails, Bookmarks, Paper Themes, Two-Page Spread, Margin Notes, Hand Pan)
  // -------------------------------------------------------------------------
  // Verify Margin Note Edge Pill appears right on the PDF page for our annotated excerpt card!
  await expect(studio.locator(`[data-margin-note-card="${firstExcerptId}"]`)).toBeVisible({ timeout: 5000 })

  // Test Auto-Excerpt ("划词即摘") with Green active color -> single selection immediately adds highlight + MindMap node!
  await studio.locator('[data-pdf-color-trigger="true"]').click()
  const colorPanel = page.locator('[data-pdf-color-popover="true"]')
  await expect(colorPanel).toBeVisible()
  await colorPanel.locator('[data-palette-color="green"]').click()
  await studio.locator('[data-pdf-auto-excerpt="true"]').click()
  await expect(studio.locator('[data-pdf-auto-excerpt="true"]')).toHaveAttribute('aria-pressed', 'true')

  const nodesBeforeAuto = await studio.locator('.mn-node').count()
  await page.evaluate(() => {
    const spans = Array.from(
      document.querySelectorAll('.pdf-page[data-page-number="1"] .nsp-text-layer span'),
    ).filter((s) => (s.textContent || '').trim().length > 6)
    const target = spans[2] || spans[0]
    if (!target || !target.firstChild) throw new Error('No PDF text span available for Auto-Excerpt')
    const range = document.createRange()
    range.selectNodeContents(target)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const scroller = document.querySelector('.native-pdf-scroller')
    scroller.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await expect(studio.locator('.mn-node')).toHaveCount(nodesBeforeAuto + 1, { timeout: 10000 })
  await expect(page.locator('.nsp-excerpt-popover')).toHaveCount(0)
  // Turn Auto-Excerpt back off
  await studio.locator('[data-pdf-auto-excerpt="true"]').click()

  // Bookmark current page & verify 4-Tab Document Navigator (Thumbnails + Bookmarks + Annotations)
  await studio.locator('[data-pdf-bookmark-btn="true"]').click()
  await expect(studio.locator('[data-pdf-bookmark-btn="true"]')).toHaveAttribute('aria-pressed', 'true')
  await studio.locator('.nsp-toolbar').getByRole('button', { name: /^(Contents|目录)$/ }).click()
  const navDrawer = studio.locator('[data-doc-navigator="true"]')
  await expect(navDrawer).toBeVisible()
  await navDrawer.locator('[data-doc-drawer-tab="thumbs"]').click()
  await expect(navDrawer.locator('[data-pdf-thumb="1"] img')).toBeVisible({ timeout: 10000 })
  await navDrawer.locator('[data-doc-drawer-tab="bookmarks"]').click()
  await expect(navDrawer.locator('[data-pdf-bookmarks-list="true"]')).toContainText('P.1')
  await navDrawer.locator('[data-doc-drawer-tab="notes"]').click()
  await expect(navDrawer.locator('[data-pdf-notes-drawer="true"] .nsp-note-list-item')).toHaveCount(2)
  await navDrawer.getByRole('button', { name: /^(Close contents|关闭目录)$/ }).click()

  // Paper Themes (Sepia / Night / Original), Two-Page Spread, Clean-Read Highlights Toggle, Hand Pan, & Bottom Scrubber
  await studio.locator('[data-pdf-display-btn="true"]').click()
  const displayPanel = page.locator('[data-pdf-display-popover="true"]')
  await expect(displayPanel).toBeVisible()
  await displayPanel.locator('[data-paper-theme-pick="sepia"]').click()
  await expect(studio.locator('.nsp-root')).toHaveAttribute('data-paper-theme', 'sepia')
  await displayPanel.locator('[data-paper-theme-pick="night"]').click()
  await expect(studio.locator('.nsp-root')).toHaveAttribute('data-paper-theme', 'night')
  await displayPanel.locator('[data-paper-theme-pick="original"]').click()
  await displayPanel.locator('[data-page-layout-pick="double"]').click()
  await expect(studio.locator('.nsp-root')).toHaveAttribute('data-page-layout', 'double')
  await displayPanel.locator('[data-page-layout-pick="single"]').click()
  await displayPanel.locator('[data-pdf-toggle-highlights="true"]').click()
  await expect(studio.locator('.nsp-highlight')).toHaveCount(0)
  await displayPanel.locator('[data-pdf-toggle-highlights="true"]').click()
  await expect(studio.locator('.nsp-highlight').first()).toBeVisible()
  await studio.locator('[data-pdf-display-btn="true"]').click()

  await studio.locator('[data-pdf-hand-tool="true"]').click()
  await expect(studio.locator('.native-pdf-scroller')).toHaveClass(/is-pan-mode/)
  await studio.locator('[data-pdf-hand-tool="true"]').click()
  await expect(studio.locator('[data-pdf-scrubber="true"]')).toBeVisible()
  pass('Native MarginNote 4 Document Reader: Auto-Excerpt, 4-Tab Navigator/Thumbnails/Bookmarks/Notes, Paper Themes, Spread, Margin Notes & Hand Pan')

  // -------------------------------------------------------------------------
  // 7b. Blockbuster Upgrades: Freehand Pen Ink Layer, 1-Click Cloze Card,
  //     Native Glassmorphic Right-Click Context Menu & XMind Pitch Mode!
  // -------------------------------------------------------------------------
  // 1. Freehand Pen Ink Drawing on PDF Page 1
  const pageJump = studio.locator('.nsp-page-input')
  await pageJump.fill('1')
  await pageJump.press('Enter')
  await page.waitForTimeout(180)
  await studio.locator('[data-pdf-pen-tool="true"]').click()
  const penBar = studio.locator('[data-pdf-pen-bar="true"]')
  await expect(penBar).toBeVisible()
  const pdfPage1 = studio.locator('.pdf-page[data-page-number="1"]')
  const pBox = await pdfPage1.boundingBox()
  assert.ok(pBox && pBox.width > 100 && pBox.y >= 0, 'PDF page 1 must be scrolled into view for ink drawing')
  await page.mouse.move(pBox.x + pBox.width * 0.25, pBox.y + pBox.height * 0.35)
  await page.mouse.down()
  await page.mouse.move(pBox.x + pBox.width * 0.55, pBox.y + pBox.height * 0.42, { steps: 6 })
  await page.mouse.up()
  await expect(studio.locator('[data-pdf-ink-layer="1"] path')).toHaveCount(1, { timeout: 5000 })
  await studio.locator('[data-pdf-pen-tool="true"]').click()
  await expect(penBar).toHaveCount(0)
  // Ink stroke remains visible on PDF even after turning Pen tool off
  await expect(studio.locator('[data-pdf-ink-layer="1"] path')).toHaveCount(1)

  // 2. 1-Click Cloze Flashcard creation right from PDF selection popover
  const countBeforeCloze = await studio.locator('.mn-node').count()
  await page.evaluate(() => {
    const spans = Array.from(
      document.querySelectorAll('.pdf-page[data-page-number="1"] .nsp-text-layer span'),
    ).filter((s) => (s.textContent || '').trim().length > 10)
    const target = spans[1] || spans[0]
    if (!target || !target.firstChild) throw new Error('No PDF text span for Cloze test')
    const range = document.createRange()
    range.selectNodeContents(target)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    document.querySelector('.native-pdf-scroller').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  const clozeBtn = page.locator('[data-excerpt-cloze="true"]')
  await expect(clozeBtn).toBeVisible({ timeout: 5000 })
  await clozeBtn.click()
  await expect(studio.locator('.mn-node')).toHaveCount(countBeforeCloze + 1, { timeout: 10000 })
  await expect
    .poll(async () => {
      const s = await rpc('reader.call', { method: 'study.get', params: { setId: studySet.id } })
      return s.cards.some((c) => typeof c?.review?.cloze === 'string' && c.review.cloze.includes('{{c1::'))
    })
    .toBe(true)

  // 3. MindMap Native Glassmorphic Right-Click Context Menu
  if (await studio.locator('.mn-inspector').isVisible()) {
    await studio.locator('.mn-inspector').getByRole('button', { name: /^(Close|关闭)$/ }).click()
  }
  await studio.locator('.mn-toolbar').getByRole('button', { name: /^(Fit|适配视图)$/ }).click()
  await page.waitForTimeout(260)
  await tgtA.click({ button: 'right' })
  const ctxMenu = page.locator('[data-mn-context-menu="true"]')
  await expect(ctxMenu).toBeVisible({ timeout: 5000 })
  await expect(ctxMenu.locator('[data-ctx-action="pitch"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(ctxMenu).toHaveCount(0)

  // 4. XMind Cinematic Pitch / Slide Presentation Mode
  await studio.locator('[data-mindmap-pitch-btn="true"]').click()
  const pitchOverlay = page.locator('[data-mindmap-pitch-overlay="true"]')
  await expect(pitchOverlay).toBeVisible({ timeout: 5000 })
  await expect(pitchOverlay.locator('[data-pitch-counter="true"]')).toContainText('1 /')
  await pitchOverlay.locator('[data-pitch-next="true"]').click()
  await expect(pitchOverlay.locator('[data-pitch-counter="true"]')).toContainText('2 /')
  await page.keyboard.press('Escape')
  await expect(pitchOverlay).toHaveCount(0)
  pass('Blockbuster Studio: Freehand PDF Ink Layer, 1-Click Cloze Card, Right-Click MindMap Context Menu & XMind Pitch Mode')

  // -------------------------------------------------------------------------
  // 8. Collapsible Left Library Sidebar (in Split Studio, Shelf, & ⌘\ Shortcut)
  // -------------------------------------------------------------------------
  const libraryView = page.locator('.library-view')
  const sidebarEl = libraryView.locator('aside.library-explorer-sidebar')
  const studioToggle = studio.locator('[data-library-sidebar-toggle="true"]')
  await expect(studioToggle).toBeVisible()
  const studioWidthBefore = (await studio.boundingBox()).width
  const sidebarWidthBefore = (await sidebarEl.boundingBox()).width
  assert.ok(sidebarWidthBefore >= 200, `Sidebar should start open, width=${sidebarWidthBefore}`)

  // Click Studio topbar collapse button -> sidebar collapses to 0 and Studio expands
  await studioToggle.click()
  await expect(libraryView).toHaveClass(/is-sidebar-collapsed/)
  await expect
    .poll(async () => Math.round((await sidebarEl.boundingBox())?.width ?? 0))
    .toBe(0)
  const studioWidthCollapsed = (await studio.boundingBox()).width
  assert.ok(
    studioWidthCollapsed >= studioWidthBefore + 180,
    `Studio width should expand when sidebar collapses: before=${studioWidthBefore} after=${studioWidthCollapsed}`,
  )
  // Verify persisted in localStorage
  const persistedCollapsed = await page.evaluate(() => {
    const raw = localStorage.getItem('aexus.library.prefs.v1')
    return raw ? JSON.parse(raw).sidebarCollapsed : null
  })
  assert.equal(persistedCollapsed, true, 'Sidebar collapsed preference must persist')

  // Regression guard for React #185 white-screen crash: at 1030px with sidebar collapsed
  // and a card already selected (so Child/Merge buttons appear in the 2-tier excerpt HUD),
  // selecting text on the left edge & clicking color dots multiple times in a row MUST NEVER crash,
  // and the redesigned 2-tier glassmorphic popover stays compact (<= 390px wide, <= 96px tall)!
  await page.setViewportSize({ width: 1030, height: 780 })
  await page.waitForTimeout(200)
  const nodesBeforeMulti = await studio.locator('.mn-node').count()
  for (let step = 0; step < 3; step++) {
    await page.evaluate((idx) => {
      const spans = Array.from(
        document.querySelectorAll('.pdf-page[data-page-number="1"] .nsp-text-layer span'),
      ).filter((s) => (s.textContent || '').trim().length > 8)
      const target = spans[idx % spans.length]
      const r = document.createRange()
      r.setStart(target.firstChild, 0)
      r.setEnd(target.firstChild, Math.min(10, target.firstChild.textContent.length))
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(r)
      document.querySelector('.native-pdf-scroller').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    }, step)
    const hud = page.locator('.nsp-excerpt-popover')
    await expect(hud).toBeVisible({ timeout: 5000 })
    const hudBox = await hud.boundingBox()
    assert.ok(hudBox && hudBox.width <= 420 && hudBox.height <= 96, `Compact 2-tier HUD expected <=420x96, got ${JSON.stringify(hudBox)}`)
    const colorPick = ['purple', 'orange', 'teal'][step]
    await hud.locator(`[data-excerpt-color="${colorPick}"]`).click()
    await expect(studio.locator('.mn-node')).toHaveCount(nodesBeforeMulti + step + 1, { timeout: 10000 })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(160)
  // Expand back via keyboard shortcut (Meta+\ / Control+\)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Backslash' : 'Control+Backslash')
  await expect(libraryView).not.toHaveClass(/is-sidebar-collapsed/)
  await expect
    .poll(async () => Math.round((await sidebarEl.boundingBox())?.width ?? 0))
    .toBeGreaterThanOrEqual(200)

  // Return to Library Shelf & verify Shelf topbar sidebar toggle also works smoothly
  await studio.getByRole('button', { name: /^(Back to Library|返回资源库)$/ }).click()
  await expect(studio).toHaveCount(0, { timeout: 10000 })
  const shelfToggle = libraryView.locator('.library-shelf-topbar [data-library-sidebar-toggle="true"]')
  await expect(shelfToggle).toBeVisible()
  await shelfToggle.click()
  await expect(libraryView).toHaveClass(/is-sidebar-collapsed/)
  await shelfToggle.click()
  await expect(libraryView).not.toHaveClass(/is-sidebar-collapsed/)
  pass('Collapsible Library left sidebar works in Study Studio, Shelf, and ⌘\\ shortcut with persistence')

  assert.equal(errors.length, 0, 'Zero pageerrors expected: ' + errors.join('\n'))
  console.log(`\nALL ${checks.length} MARGIN × XMIND × NOTION E2E CHECKS PASSED!`)
} finally {
  if (app) await app.close().catch(() => {})
  if (f) await f.close().catch(() => {})
  fs.rmSync(temp, { recursive: true, force: true })
}
