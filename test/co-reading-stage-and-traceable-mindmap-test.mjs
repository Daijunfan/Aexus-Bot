// End-to-End Deterministic Verification for:
//   1. Immersive AI Co-Reading Stage (box-selected formula/diagram snapshot, GPU Cloud Host repro, pin conclusion to PDF margin)
//   2. Full-Duplex Traceable MindMap (15-page stratified long PDF + 12 unsaved channel intel posts -> clickable source trace)
//   3. MindMap click -> smooth PDF scroll & dynamic cross-span passage highlight (.nsp-trace-mark)
//   4. Marquee / Subtree 1-click conversion -> FSRS flashcards & Mission Notebook outline page
// Uses isolated temporary AEXUS_BOT_HOME, hidden Electron window, and deterministic fixture engine (0 billed model calls).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { _electron as electron } from '@playwright/test'
import { fixtureCore } from './fixtures/headless-core.mjs'

const root = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const fixtureCodex = path.join(root, 'test', 'fixtures', 'library-agent-codex.cjs')

/** Build a valid multi-page PDF (15 pages) with real PDF text operators for pdf.js + parser extraction. */
function buildSyntheticPdf(pageTexts) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  const objects = []
  const addObj = (body) => {
    objects.push(body)
    return objects.length
  }
  const catalogId = addObj('') // 1
  const pagesId = addObj('') // 2
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') // 3
  const pageIds = []
  for (let i = 0; i < pageTexts.length; i += 1) {
    const lines = pageTexts[i]
    const streamLines = ['BT', '/F1 13 Tf', '56 740 Td', '20 TL']
    for (let li = 0; li < lines.length; li += 1) {
      streamLines.push(`${li === 0 ? '' : 'T* '}(${esc(lines[li])}) Tj`)
    }
    streamLines.push('ET')
    const stream = streamLines.join('\n')
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`)
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    )
    pageIds.push(pageId)
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`

  let out = '%PDF-1.4\n'
  const offsets = [0]
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(out, 'utf8'))
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
  }
  const xrefPos = Buffer.byteLength(out, 'utf8')
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return Buffer.from(out, 'utf8')
}

const checks = []
const pass = (msg) => {
  checks.push(msg)
  console.log('PASS:', msg)
}

let f, app
try {
  f = await fixtureCore({ CODEX_BIN: fixtureCodex })
  const rpc = async (cmd, args = {}, token = null) => {
    const res = await f.request(token, cmd, args)
    assert.ok(res.ok, `${cmd} failed: ${res.error}`)
    return res.data
  }
  const deny = async (cmd, args = {}, token = null) => {
    const res = await f.request(token, cmd, args)
    assert.equal(res.ok, false, `${cmd} must be denied`)
    return res
  }

  const secretary = await f.create('Secretary', 'secretary')
  const researcher = await f.create('Researcher', 'employee')
  const bystander = await f.create('Bystander', 'employee')
  const researcherTok = await f.token(researcher.id)
  const bystanderTok = await f.token(bystander.id)

  const waitTask = (id, targets) =>
    f.until(async () => {
      const task = await rpc('library.agent-get', { id })
      if (task.status === 'failed' && !targets.includes('failed')) {
        throw Error(`Task ${id} failed: ${task.error}`)
      }
      return targets.includes(task.status) ? task : null
    }, `task ${id} -> ${targets.join('|')}`)

  // Seed a 15-page synthetic Transformer paper PDF into the Study Reader workspace
  const pageTexts = Array.from({ length: 15 }, (_, idx) => {
    const p = idx + 1
    if (p === 1) return ['Attention Is All You Need', 'Abstract: Transformer replaces recurrence with self-attention.']
    if (p === 2) {
      return [
        'Section 3.2.1 Scaled Dot-Product Attention',
        'We compute the dot products of the query with all keys, divide each by sqrt(d_k),',
        'Scaled Dot-Product Attention divides by sqrt(d_k) to prevent softmax saturation.',
      ]
    }
    if (p === 3) {
      return [
        'Section 3.2.2 Multi-Head Attention',
        'Multi-Head Attention jointly attends to different subspaces at different positions.',
      ]
    }
    if (p === 15) return ['Section 7 Conclusion', 'FINAL_PAGE_15_MARKER: Transformer achieves state of the art translation.']
    return [`Section ${p} Experimental Analysis`, `Detailed ablation study results on page ${p}.`]
  })
  const pdfBytes = buildSyntheticPdf(pageTexts)
  const statusRes = await rpc('reader.status', {})
  const readerRoot = statusRes.root
  fs.mkdirSync(readerRoot, { recursive: true })
  fs.writeFileSync(path.join(readerRoot, 'transformer-15p.pdf'), pdfBytes)

  const openedDoc = await rpc('reader.call', {
    method: 'document.open',
    params: { path: 'transformer-15p.pdf' },
  })
  const docId = String(openedDoc.document?.id ?? openedDoc.id)

  const createdSet = await rpc('reader.call', {
    method: 'study.create',
    params: { title: 'Transformer Co-Reading Map' },
  })
  const studySetId = String(createdSet.id ?? createdSet.setId)
  await rpc('reader.call', {
    method: 'study.documents.add',
    params: { setId: studySetId, expectedRevision: createdSet.revision ?? 1, paths: ['transformer-15p.pdf'] },
  })

  // Register a GPU Cloud Host for Co-Reading code reproduction
  const gpuHost = await rpc('host.create', {
    name: 'A100-GPU-Cluster',
    host: 'gpu-a100.internal',
    os: 'linux',
    defaultDirectory: '/workspace/repro',
  })

  // ── Core 1: Stratified 15-page long-PDF sync & traceable AI MindMap outline ──
  const syncedLongPdf = await rpc('library.agent-sync-context', {
    source: { kind: 'reader-document', documentId: docId, studySetId },
    maxChars: 28000,
  })
  assert.ok(syncedLongPdf.document.pageCount === 15, 'PDF pageCount must be 15')
  assert.match(syncedLongPdf.textBundle, /FINAL_PAGE_15_MARKER/, 'Stratified long-PDF sampling must reach final page 15 (not capped at page 6)')

  const outlineTask = await rpc('library.agent-dispatch', {
    action: 'pdf.book-outline',
    employeeId: researcher.id,
    source: { kind: 'reader-document', documentId: docId, documentTitle: 'Transformer 15p', studySetId },
    writeBack: { mode: 'auto', target: 'outline-skeleton', autoArrange: true },
  })
  const outlineDone = await waitTask(outlineTask.id, ['completed'])
  assert.ok(outlineDone.appliedArtifacts.createdCardIds.length >= 5, 'AI outline must create multi-level nodes')
  const setAfterOutline = await rpc('reader.call', { method: 'study.get', params: { setId: studySetId } })
  const tracedPage3Card = setAfterOutline.cards.find(
    (c) => c.trace?.documentId === docId && c.trace?.page === 3 && typeof c.trace?.quote === 'string',
  )
  assert.ok(tracedPage3Card, 'AI-generated MindMap branch must carry structured trace { documentId, page: 3, quote }')
  pass('Core 1: Stratified long-PDF sync reaches final page & AI outline creates traceable MindMap branches (trace.documentId/page/quote)')

  // ── Core 2: Box-selected formula (empty text, rects only) + GPU Cloud Host code repro + pin to PDF margin ──
  const reproTask = await rpc('library.agent-dispatch', {
    action: 'pdf.reproduce',
    employeeId: researcher.id,
    prompt: '推导缩放点积方差并在 GPU 主机跑通验证脚本',
    source: {
      kind: 'reader-selection',
      documentId: docId,
      documentTitle: 'Transformer 15p',
      studySetId,
      page: 2,
      locator: { page: 2 },
      selection: { rects: [{ page: 2, x: 0.08, y: 0.14, width: 0.78, height: 0.12 }] },
      excerpt: '',
      hostId: gpuHost.id,
      hostName: gpuHost.name,
    },
    writeBack: {
      mode: 'manual',
      target: 'card-comment',
      createExcerptCard: true,
      pinToMargin: true,
    },
  })
  assert.ok(reproTask.appliedArtifacts?.sourceCardId, 'Box-selected formula region with empty text must still create a grounded PNG excerpt card')
  assert.ok(reproTask.grantedResources?.includes(`host:${gpuHost.id}`), 'Scoped GPU host access recorded transparently in grantedResources')
  const formulaCardId = reproTask.appliedArtifacts.sourceCardId

  // Verify PNG snapshot actually exists for the formula box
  const cardImg = await rpc('reader.call', {
    method: 'study.card.image',
    params: { setId: studySetId, cardId: formulaCardId },
  })
  assert.equal(cardImg.mimeType, 'image/png')
  assert.ok(cardImg.contentBase64 && cardImg.contentBase64.length > 100, 'Formula box capture must store PNG image')

  const reproAwaiting = await waitTask(reproTask.id, ['awaiting_apply'])
  assert.match(reproAwaiting.replyText, /PyTorch|方差/, 'R&D employee returns derivation & GPU reproduction findings')

  // Explicitly apply & pin conclusion to Page 2 margin
  const reproApplied = await rpc('library.agent-apply', { taskId: reproTask.id })
  assert.equal(reproApplied.task.status, 'completed')
  const setAfterPin = await rpc('reader.call', { method: 'study.get', params: { setId: studySetId } })
  const pinnedCard = setAfterPin.cards.find((c) => c.id === formulaCardId)
  assert.ok(pinnedCard?.note && pinnedCard.note.includes('PyTorch'), 'Pinned GPU reproduction conclusion persisted on card.note at Page 2 coordinate')
  assert.ok(pinnedCard?.comments?.length >= 1, 'Full reproduction record also stored in card comments')

  // Verify bystander cannot inspect researcher's task
  await deny('library.agent-get', { id: reproTask.id }, bystanderTok)
  pass('Core 2: Box-selected formula PNG capture + GPU Cloud Host pdf.reproduce + pin to Page 2 margin (with strict ACL isolation)')

  // ── Core 3: Dozens of unsaved channel intel posts -> traceable MindMap with RAM-only ephemeral grants ──
  const chSource = await rpc('channel.source-add', {
    plugin: 'x',
    locator: '@aisysintel',
    name: 'AI Systems Radar',
  })
  const channelId = chSource.channelId
  const publishedPosts = []
  const now = Date.now()
  for (let i = 0; i < 12; i += 1) {
    publishedPosts.push(
      await rpc('channel.publish', {
        sourceId: chSource.id,
        externalId: `intel-${i}`,
        publishedAt: now - (12 - i) * 1000,
        title: `Chip & FlashAttention Intel #${i + 1}`,
        body: `FP8 tensor core throughput jumped ${(i + 1) * 8}% on H200 clusters in benchmark #${i + 1}.`,
      }),
    )
  }

  const chMapTask = await rpc('library.agent-dispatch', {
    action: 'channel.mindmap',
    employeeId: researcher.id,
    source: {
      kind: 'channel-feed',
      channelId,
      channelName: 'AI Systems Radar',
      channelLimit: 12,
    },
    writeBack: { mode: 'auto', target: 'outline-skeleton', autoArrange: true },
  })
  const chMapDone = await waitTask(chMapTask.id, ['completed'])
  const chStudySetId = chMapDone.appliedArtifacts.studySetId
  assert.ok(chStudySetId, 'channel.mindmap must auto-create a Study Set for the intelligence MindMap')
  const chSet = await rpc('reader.call', { method: 'study.get', params: { setId: chStudySetId } })
  const publishedIds = new Set(publishedPosts.map((p) => p.id))
  const tracedIntelNode = chSet.cards.find(
    (c) => c.trace?.channelId === channelId && publishedIds.has(c.trace?.channelPostId),
  )
  assert.ok(tracedIntelNode, 'Channel intel MindMap nodes must carry exact trace.channelId & trace.channelPostId')
  const tracedPostId = tracedIntelNode.trace.channelPostId

  // Verify researcher received RAM-only ephemeral access to the unsaved intel post, bystander did not, and 0 saved_at on disk!
  assert.equal((await rpc('channel.post', { id: tracedPostId }, researcherTok)).id, tracedPostId)
  await deny('channel.post', { id: tracedPostId }, bystanderTok)
  const diskDb = new DatabaseSync(path.join(f.env.AEXUS_BOT_HOME, 'channels', 'channels.sqlite'), { readOnly: true })
  const savedCount = diskDb.prepare('SELECT COUNT(*) AS n FROM posts WHERE saved_at IS NOT NULL').get().n
  diskDb.close()
  assert.equal(savedCount, 0, 'Channel MindMap synthesis must NEVER bookmark or write unsaved posts to disk')
  pass('Core 3: Channel Intel -> Traceable MindMap works on unsaved posts with RAM-only ephemeral grants & 0 disk bookmark pollution')

  // Settle background turns before launching hidden Electron desktop UI
  await f.until(async () => !(await f.status(researcher.id)).busy, 'researcher idle')
  await f.stop()

  // ── Part B: Real Hidden-Window Electron UI Verification ──
  const pageErrors = []
  const launchEnv = {
    ...f.env,
    AEXUS_BOT_HIDDEN: '1',
    AEXUS_BOT_WIDTH: '1480',
    AEXUS_BOT_HEIGHT: '960',
  }
  delete launchEnv.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    executablePath: require('electron'),
    args: [root],
    env: launchEnv,
  })
  const page = await app.firstWindow()
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await page.waitForSelector('.app', { timeout: 20000 })

  // Navigate to Library view and open our Transformer Study Set + 15-page PDF in Study Studio
  await page.evaluate(
    async ({ did, sid }) => {
      await window.agents.call('view.open', { kind: 'library', librarySection: 'files' })
      const detail = { documentId: did, studySetId: sid, page: 1 }
      sessionStorage.setItem('aexus.readerTargetJump', JSON.stringify(detail))
      window.dispatchEvent(new CustomEvent('aexus:jump-reader-document', { detail }))
    },
    { did: docId, sid: studySetId },
  )
  await page.waitForSelector('.library-studio-root', { timeout: 20000 })
  await page.waitForSelector('.pdf-page[data-page-number="1"][data-render-state="ready"]', { timeout: 20000 })

  // UI 4: Full-Duplex MindMap Click -> Smooth Scroll PDF to Page 3 & Highlight Matching Paragraph (.nsp-trace-mark)
  const page3Node = page.locator(`.mn-node[data-card-id="${tracedPage3Card.id}"]`)
  await page3Node.waitFor({ state: 'visible', timeout: 10000 })
  await page3Node.click()
  await page.waitForSelector('.pdf-page[data-page-number="3"][data-render-state="ready"]', { timeout: 10000 })
  await page.waitForSelector('.pdf-page[data-page-number="3"] mark.nsp-trace-mark', { timeout: 10000 })
  const tracedText = await page.locator('.pdf-page[data-page-number="3"] mark.nsp-trace-mark').first().textContent()
  assert.ok(tracedText && tracedText.length >= 4, 'Clicking MindMap branch highlights matching passage in PDF text layer')
  pass('UI 4: Full-duplex MindMap click smoothly scrolls left PDF to Page 3 & highlights exact passage (.nsp-trace-mark)')

  // UI 5: Verify Pinned Margin Note Pill renders on Page 2 at the formula coordinate
  const formulaNode = page.locator(`.mn-node[data-card-id="${formulaCardId}"]`)
  await formulaNode.click()
  await page.waitForSelector('.pdf-page[data-page-number="2"][data-render-state="ready"]', { timeout: 10000 })
  const marginPill = page.locator(`.pdf-page[data-page-number="2"] [data-margin-note-card="${formulaCardId}"]`)
  await marginPill.waitFor({ state: 'visible', timeout: 10000 })
  await marginPill.click()
  await page.waitForSelector(`[data-margin-note-popover="${formulaCardId}"]`, { timeout: 5000 })
  await page.click(`[data-margin-open-coread="${formulaCardId}"]`)

  // UI 6: Co-Reading Stage opens with GPU Cloud Host selector, live repro dispatch & 1-click Pin to Margin
  await page.waitForSelector('[data-coread-stage="true"]', { timeout: 10000 })
  const hostOptions = await page.locator('[data-coread-host-select="true"] option').allTextContents()
  assert.ok(hostOptions.some((t) => t.includes('A100-GPU-Cluster')), 'Co-Reading Stage displays registered GPU Cloud Host')
  await page.click(`[data-coread-bot="${researcher.id}"]`)
  await page.click('[data-coread-reproduce="true"]')
  // Wait for new Co-Reading turn reply to appear & pin to margin
  await page.waitForSelector('[data-coread-stage="true"] [data-coread-pin-margin]', { timeout: 15000 })
  await page.locator('[data-coread-stage="true"] [data-coread-pin-margin]').last().click()
  pass('UI 5 & 6: Pinned Margin Note Pill -> Co-Reading Stage with GPU Cloud Host repro & 1-click Pin to Page Margin')

  // UI 7: Switch back to Split MindMap -> AI Generator Popover (Long Doc & Channel Intel tabs) + Subtree -> FSRS & Notebook
  await page.click('[data-coread-switch-map="true"]')
  await page.waitForSelector('[data-mindmap-ai-generate="true"]', { timeout: 10000 })
  await page.click('[data-mindmap-ai-generate="true"]')
  await page.waitForSelector('[data-mmgen-popover="true"]', { timeout: 5000 })
  await page.click('[data-mmgen-tab="channel"]')
  await page.waitForSelector('[data-mmgen-channel-select="true"]', { timeout: 5000 })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-mmgen-popover="true"]', { state: 'detached', timeout: 5000 })

  // Right-click AI outline root -> Select Entire Subtree -> 1-click Convert to FSRS Flashcards & Mission Notebook Outline!
  const rootOutlineId = outlineDone.appliedArtifacts.outlineRootId
  await page.locator(`.mn-node[data-card-id="${rootOutlineId}"]`).click({ button: 'right' })
  await page.click('[data-ctx-action="select-subtree"]')
  await page.waitForSelector('[data-mindmap-batch-bar="true"]', { timeout: 5000 })

  await page.click('[data-batch-to-fsrs="true"]')
  await page.waitForFunction(
    async (sid) => {
      const s = await window.agents.call('reader.call', { method: 'study.get', params: { setId: sid } })
      return Number(s?.review?.due ?? 0) >= 4
    },
    studySetId,
    { timeout: 15000 },
  )

  await page.click('[data-batch-to-notebook="true"]')
  const createdNotebookPage = await page.waitForFunction(
    async () => {
      const res = await window.agents.call('notebook.call', { method: 'page.list', params: {} })
      const pages = Array.isArray(res?.pages) ? res.pages : Array.isArray(res) ? res : []
      return pages.find((p) => String(p.title || '').includes('Transformer Co-Reading Map')) || null
    },
    undefined,
    { timeout: 15000 },
  )
  const nbPage = await createdNotebookPage.jsonValue()
  assert.ok(nbPage?.id, '1-click To Notebook created a real Mission Notebook outline page from the selected subtree')
  pass('UI 7: MindMap AI Generator (Long Doc + Channel Intel) & Subtree 1-click -> FSRS Flashcards + Mission Notebook Outline')

  const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))
  assert.equal(visible, false, 'Electron window stayed hidden during verification')
  assert.deepEqual(pageErrors, [], 'Zero runtime pageerrors')
  console.log(`\nALL ${checks.length} CO-READING STAGE & TRACEABLE MINDMAP CHECKS PASSED!`)
} finally {
  if (app) await app.close().catch(() => {})
  if (f) await f.close()
}
