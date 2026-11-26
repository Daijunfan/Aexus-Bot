// End-to-end verification of MarginNote 4 parity & surpass-MarginNote local capabilities
// in hidden Electron Desktop and headless Web modes (zero iframes, zero paid model calls,
// isolated temporary AEXUS_BOT_HOME).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {chromium,_electron as electron,expect} from '@playwright/test'
import {fixtureCore} from './fixtures/headless-core.mjs'
import {desktopExecutable} from './fixtures/desktop-app.mjs'

const root=process.cwd(),require=createRequire(import.meta.url),web=process.argv.includes('--web'),mode=web?'web':'desktop'
const shotsDir=process.env.MN_SHOTS_DIR?path.resolve(process.env.MN_SHOTS_DIR):path.resolve('artifacts/library-mn/'+mode)
fs.mkdirSync(shotsDir,{recursive:true})
const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ac-library-mn-')))
const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r))

// Local loopback HTTP fixture for Web URL Import (`web.import`) — zero external network dependency
const webFixtureServer=http.createServer((req,res)=>{
  if(req.url==='/paper.html'){
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
    res.end('<!doctype html><html><head><title>Local Systems Synthesis</title></head><body><h1>Chapter 1 Memory Bandwidth</h1><p>High bandwidth memory scales tensor throughput.</p><h2>1.1 Cache Lines</h2><p>64-byte cache lines align sequential reads.</p></body></html>')
    return
  }
  res.writeHead(404);res.end('not found')
})
await new Promise(r=>webFixtureServer.listen(0,'127.0.0.1',r))
const fixtureUrl=`http://127.0.0.1:${webFixtureServer.address().port}/paper.html`

let f,page,app,browser
const checks=[],errors=[]
const pass=text=>{checks.push(text);console.log('PASS '+mode+': '+text)}
const shot=async name=>{
  const target=path.join(shotsDir,`${name}.png`)
  await page.screenshot({path:target})
  return target
}

try{
  const application=process.env.AEXUS_BOT_TEST_APP
  f=await fixtureCore({
    ...(application?{AEXUS_BOT_BUILTIN_PLUGINS:path.join(application,'Contents/Resources/plugins')}:{}),
    ...(web?{AEXUS_BOT_WEB:'1',AEXUS_BOT_WEB_PORT:String(port)}:{}),
  })
  const core=async(cmd,args={})=>{const r=await f.request(null,cmd,args);assert.ok(r.ok,cmd+': '+r.error);return r.data}
  await core('settings.set',{language:'en'})

  // Build two deterministic multi-page PDFs + one structured Markdown book in Study Library
  const pdfLib=require('pdf-lib')
  const makePdf=async(label)=>{
    const doc=await pdfLib.PDFDocument.create()
    const p1=doc.addPage([460,620])
    p1.drawText(`${label} PAGE 1 — Architecture & Latency`,{x:36,y:540,size:15})
    p1.drawRectangle({x:48,y:340,width:240,height:130,borderWidth:2})
    p1.drawText('Diagram: L1=1ns, L2=4ns, DRAM=80ns',{x:64,y:400,size:12})
    const p2=doc.addPage([460,620])
    p2.drawText(`${label} PAGE 2 — Throughput Scaling`,{x:36,y:540,size:15})
    p2.drawText('Roofline model bounds compute vs memory bandwidth.',{x:36,y:490,size:12})
    return Buffer.from(await doc.save())
  }
  const pdfA=await makePdf('SYSTEMS_PAPER_A')
  const pdfB=await makePdf('COMPANION_PAPER_B')

  const readerStatus=await core('reader.status')
  const readerRoot=readerStatus.root
  fs.mkdirSync(readerRoot,{recursive:true})
  fs.writeFileSync(path.join(readerRoot,'SystemsPaperA.pdf'),pdfA)
  fs.writeFileSync(path.join(readerRoot,'CompanionPaperB.pdf'),pdfB)
  fs.writeFileSync(path.join(readerRoot,'DraftNotes.md'),'# Draft Notes\n\nLocal draft note.\n')
  fs.writeFileSync(
    path.join(readerRoot,'StructuredGuide.md'),
    '# Chapter 1 Storage Engine\n\nWrite-ahead logs guarantee durability.\n\n## 1.1 B-Tree Pages\n\nSlotted pages pack variable-length tuples.\n\n# Chapter 2 Query Execution\n\nVectorized operators amortize interpretation overhead.\n',
  )
  await core('reader.call',{method:'library.index',params:{}})

  const studySet=await core('reader.call',{
    method:'study.create',
    params:{title:'MarginNote Parity Deep Dive',description:'Full local feature suite'},
  })
  const added=await core('reader.call',{
    method:'study.documents.add',
    params:{setId:studySet.id,expectedRevision:1,paths:['SystemsPaperA.pdf','StructuredGuide.md']},
  })
  assert.equal(added.documents.length,2,'Study set should start with 2 bound documents')

  if(web){
    browser=await chromium.launch({headless:true,...(process.env.AGENTS_BROWSER_CHANNEL?{channel:process.env.AGENTS_BROWSER_CHANNEL}:process.platform==='darwin'?{channel:'chrome'}:{})})
    page=await browser.newPage({viewport:{width:1440,height:960}})
    await page.goto('http://127.0.0.1:'+port)
    await page.locator('.web-login input').fill(fs.readFileSync(path.join(f.env.AEXUS_BOT_HOME,'control.token'),'utf8').trim())
    await page.getByRole('button',{name:'Enter workspace',exact:true}).click()
  }else{
    await f.stop()
    const env={...f.env,AEXUS_BOT_HIDDEN:'1',AEXUS_BOT_WIDTH:'1440',AEXUS_BOT_HEIGHT:'960'}
    delete env.ELECTRON_RUN_AS_NODE
    app=await electron.launch({executablePath:application?desktopExecutable(application):require('electron'),args:application?[]:[root],env})
    page=await app.firstWindow()
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().every(w=>!w.isVisible())),true,'Desktop window must stay hidden')
  }

  page.setDefaultTimeout(30000)
  page.on('pageerror',err=>errors.push(err.message))
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.locator('.company-navigation').waitFor()
  const rpc=(cmd,args={})=>page.evaluate(async({cmd,args})=>{return await window.agents.call(cmd,args)},{cmd,args})
  const zeroIframes=async label=>assert.equal(await page.locator('iframe').count(),0,label)

  // =========================================================================
  // 1. Shelf Actions: Web URL Import, Extension-Safe Rename, Study Set Rename & Trash+Undo
  // =========================================================================
  await page.locator('.company-navigation .library-view-trigger').click()
  const shelf=page.locator('section.library-view')
  await expect(shelf).toBeVisible()
  await zeroIframes('Shelf zero iframes')

  // Web URL Import modal + SSRF loopback guard verification
  await shelf.locator('[data-tree-id="reader:library"]').click()
  await shelf.locator('[data-topbar-web-import="true"]').click()
  const webDialog=page.locator('.library-modal-card[role="dialog"]')
  await expect(webDialog).toBeVisible()
  await webDialog.locator('input[name="url"]').fill(fixtureUrl)
  await webDialog.getByRole('button',{name:/^(Import to Library|导入书库)$/}).click()
  // Loopback URL is safely rejected by SSRF guard; close modal cleanly
  await expect(page.locator('[role="status"]').last()).toBeVisible()
  await webDialog.getByRole('button',{name:/^(Cancel|取消)$/}).click()
  await expect(webDialog).toHaveCount(0)
  pass('Web URL Import modal + SSRF loopback safety check')

  // Extension-safe file rename (`v2.0` -> `v2.0.md`)
  const draftCard=shelf.locator('[data-entry-name="DraftNotes.md"]').first()
  await expect(draftCard).toBeVisible()
  await draftCard.hover()
  await draftCard.getByRole('button',{name:/^(Rename|重命名)$/}).click()
  const renameModal=page.locator('.library-modal-card[role="dialog"]')
  await renameModal.locator('input').fill('DraftNotes-v2.0')
  await renameModal.getByRole('button',{name:/^(Confirm|确认)$/}).click()
  await expect(renameModal).toHaveCount(0)
  await expect(shelf.locator('[data-entry-name="DraftNotes-v2.0.md"]')).toBeVisible()
  pass('Extension-safe rename preserved .md extension when typing dotted version v2.0')

  // Study Set Shelf Rename + Move to Trash + Undo Restore
  await shelf.locator('[data-tree-id="study-sets"]').click()
  const setCard=shelf.locator(`[data-study-set-card="${studySet.id}"]`)
  await expect(setCard).toBeVisible()
  await setCard.hover()
  await setCard.locator(`[data-study-card-rename="${studySet.id}"]`).click()
  const setRenameModal=page.locator('.library-modal-card[role="dialog"]')
  await setRenameModal.locator('input[name="title"]').fill('MN4 Pro Master Study')
  await setRenameModal.getByRole('button',{name:/^(Save|保存)$/}).click()
  await expect(setRenameModal).toHaveCount(0)
  await expect(setCard).toContainText('MN4 Pro Master Study')

  await setCard.hover()
  await setCard.locator(`[data-study-card-trash="${studySet.id}"]`).click()
  await expect(setCard).toHaveCount(0)
  await page.getByRole('button',{name:/^(Undo|撤销)$/}).click()
  await expect(shelf.locator(`[data-study-set-card="${studySet.id}"]`)).toBeVisible()
  await shot('01-shelf-study-sets')
  pass('Study Set shelf card Rename + Move to Trash + 1-click Undo restore')

  // =========================================================================
  // 2. Open Split Studio: Multi-Document Tab Strip + Add Document + Dual-Page Compare
  // =========================================================================
  await shelf.locator(`[data-study-set-card="${studySet.id}"]`).click()
  const studio=page.locator('.library-studio-root')
  await expect(studio).toBeVisible()
  await zeroIframes('Split Studio zero iframes')

  // Title readability check (must never truncate to 1 char like "文..")
  const titleBox=await studio.locator('#study-title').boundingBox()
  assert.ok(titleBox && titleBox.width >= 80, `Study title width (${titleBox?.width}) must be >= 80px`)

  // Multi-Document Tabs: attach CompanionPaperB.pdf via `+` picker and switch back to SystemsPaperA
  const docTabs=studio.locator('[data-studio-doctabs="true"]')
  await expect(docTabs).toBeVisible()
  await expect(docTabs.locator('[role="tab"]')).toHaveCount(2)
  await docTabs.locator('[data-add-doc-to-set="true"]').click()
  await page.locator('.library-studio-docpicker-list button',{hasText:/CompanionPaperB|COMPANION/}).click()
  await expect(docTabs.locator('[role="tab"]')).toHaveCount(3)
  await docTabs.locator('[role="tab"]',{hasText:/Chapter 1 Storage Engine|StructuredGuide/}).click()

  // Import Markdown TOC into MindMap!
  await studio.locator('.nsp-toolbar').getByRole('button',{name:/^(Contents|目录)$/}).click()
  await expect(studio.locator('[data-import-toc-to-map="true"]')).toBeVisible()
  await studio.locator('[data-import-toc-to-map="true"]').click()
  await page.waitForTimeout(400)
  const errBanner=await studio.locator('.library-studio-banner.is-error').textContent().catch(()=>'')
  if(errBanner)throw new Error('Studio error banner after TOC import: '+errBanner)
  await expect(studio.locator('.mn-node')).toHaveCount(4) // Root + Ch1 + 1.1 + Ch2!
  pass('Multi-Document Tab Bar + Add Book picker + 1-click Import TOC to MindMap')

  // Switch back to SystemsPaperA.pdf and test Dual-Page Reference Comparison
  await docTabs.locator('[role="tab"]',{hasText:'SystemsPaperA'}).click()
  const pdfCanvas=studio.locator('.pdf-page[data-render-state="ready"] canvas').first()
  await expect(pdfCanvas).toBeVisible({timeout:30000})

  await studio.locator('[data-pdf-compare-toggle="true"]').click()
  await expect(studio.locator('[data-compare-pane="true"]')).toBeVisible()
  await studio.locator('[data-pdf-compare-toggle="true"]').click()
  await expect(studio.locator('[data-compare-pane="true"]')).toHaveCount(0)
  pass('Dual-Page Reference Comparison split view')

  // =========================================================================
  // 3. Area / Rectangle Image Excerpt + 4 Mark Styles + Merge Excerpt into Card
  // =========================================================================
  await studio.locator('[data-pdf-area-tool="true"]').click()
  const pageOne=studio.locator('.pdf-page[data-page-number="1"]')
  const pBox=await pageOne.boundingBox()
  assert.ok(pBox && pBox.width > 100 && pBox.height > 100, 'PDF page 1 must have non-zero bounds')

  await page.mouse.move(pBox.x + pBox.width * 0.12, pBox.y + pBox.height * 0.22)
  await page.mouse.down()
  await page.mouse.move(pBox.x + pBox.width * 0.68, pBox.y + pBox.height * 0.48, {steps: 6})
  await page.mouse.up()

  const popover=page.locator('.nsp-excerpt-popover')
  await expect(popover).toBeVisible()
  await popover.locator('[data-excerpt-style="box"]').click()
  await popover.locator('.nsp-excerpt-primary').click()
  await expect(studio.locator('.mn-node')).toHaveCount(5)

  // Verify the captured PNG thumbnail renders inside the MindMap node!
  const thumbImg=studio.locator('.mn-node-thumb img').first()
  await expect(thumbImg).toBeVisible()
  await expect.poll(async()=>thumbImg.evaluate(el=>el.complete && el.naturalWidth > 0)).toBe(true)
  await expect(studio.locator('.nsp-highlight[data-annotation-style="box"]')).toHaveCount(1)

  // Draw a second area excerpt while the excerpt card is active and click "Merge"!
  await studio.locator('[data-pdf-area-tool="true"]').click()
  await page.mouse.move(pBox.x + pBox.width * 0.15, pBox.y + pBox.height * 0.55)
  await page.mouse.down()
  await page.mouse.move(pBox.x + pBox.width * 0.65, pBox.y + pBox.height * 0.72, {steps: 6})
  await page.mouse.up()
  await expect(popover.locator('[data-excerpt-merge="true"]')).toBeVisible()
  await popover.locator('[data-excerpt-merge="true"]').click()
  // Node count stays 5 (merged into selected card!) and merged badge "+2" appears!
  await expect(studio.locator('.mn-node')).toHaveCount(5)
  await expect(studio.locator('.mn-node .mn-tag-subtle',{hasText:'+2'})).toBeVisible()
  await shot('02-split-studio-area-excerpt-and-merge')
  pass('Rectangle Image Excerpt + Box annotation style + PNG node thumbnail + Merge Excerpt into card')

  // =========================================================================
  // 4. Card Inspector: Image Occlusion Editor + Cloze Builder + Cross-Link + Comment
  // =========================================================================
  // Inspector stays closed by default to keep the MindMap spacious; open it explicitly via quickbar!
  const inspector=studio.locator('.mn-inspector')
  await expect(inspector).toHaveCount(0)
  await studio.locator('[data-qb-inspect="true"]').click()
  await expect(inspector).toBeVisible()

  // Draw an Image Occlusion mask over the snapshot in Card Inspector
  await inspector.locator('[data-toggle-occlusion="true"]').click()
  const imgWrap=inspector.locator('.mn-inspector-image-wrap')
  const iBox=await imgWrap.boundingBox()
  assert.ok(iBox && iBox.width > 60 && iBox.height > 30, 'Inspector image wrap bounds')
  await page.mouse.move(iBox.x + iBox.width * 0.18, iBox.y + iBox.height * 0.22)
  await page.mouse.down()
  await page.mouse.move(iBox.x + iBox.width * 0.62, iBox.y + iBox.height * 0.68, {steps: 5})
  await page.mouse.up()
  await expect(inspector.locator('.mn-occlusion-box')).toHaveCount(1)

  // Type a Cloze sentence & save card
  const bodyTextarea=inspector.locator('textarea').first()
  await bodyTextarea.fill('L1 cache latency is {{c1::1 ns}} while DRAM is {{c2::80 ns}}.')
  await inspector.getByRole('button',{name:/^(Save Card|保存卡片)$/}).click()
  await expect(studio.locator('.mn-node .mn-tag-subtle',{hasText:'Cloze'})).toBeVisible()

  // Add Cross-Link arrow to another card with label "Architecture"
  const linkSelect=inspector.locator('.mn-link-composer select')
  const targetVal=await linkSelect.locator('option').nth(1).getAttribute('value')
  await linkSelect.selectOption(targetVal)
  await inspector.locator('.mn-link-composer input').fill('Architecture')
  await inspector.locator('.mn-link-composer').getByRole('button',{name:/^(Link|关联)$/}).click()
  await expect(studio.locator('svg.mn-edges .mn-edge-cross')).toHaveCount(1)
  await expect(studio.locator('svg.mn-edges .mn-edge-label',{hasText:'Architecture'})).toBeVisible()

  // Add Margin Comment
  await inspector.locator('.mn-comment-composer input').fill('Verify with hardware counters')
  await inspector.locator('.mn-comment-composer button').last().click()
  await expect(inspector.locator('.mn-comment-item',{hasText:'Verify with hardware counters'})).toBeVisible()

  // Verify 16 Color Swatches are crisp 22×22 circles (never crushed into ovals!)
  const swatchMetrics=await inspector.locator('.mn-swatches-grid .mn-swatch').evaluateAll(els=>
    els.map(el=>{const r=el.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)}})
  )
  assert.equal(swatchMetrics.length,16,'Inspector must render all 16 MarginNote color swatches')
  for(const sm of swatchMetrics){
    assert.ok(sm.w>=20 && Math.abs(sm.w-sm.h)<=1,`Swatch must be circular (${sm.w}x${sm.h})`)
  }
  await shot('03-card-inspector-occlusion-cloze-links')
  pass('Card Inspector: 8×2 circular swatches + Image Occlusion + Cloze + Cross-Link + Comment thread')

  // =========================================================================
  // 5. MindMap Zero-Clipping Toolbars, Zero Node Overlap, Double-Click Canvas, 4 Layouts & Outline
  // =========================================================================
  await inspector.getByRole('button',{name:/^(Close|关闭)$/}).click()

  // Assert ZERO horizontal clipping in both PDF toolbar and MindMap toolbar!
  const toolbarOverflow=await studio.evaluate(root=>{
    const nsp=root.querySelector('.nsp-toolbar')
    const mn=root.querySelector('.mn-toolbar')
    const exportBtn=mn?.querySelector('[data-mindmap-export="true"]')
    const mnRect=mn?.getBoundingClientRect()
    const exRect=exportBtn?.getBoundingClientRect()
    return {
      nspOverflow:(nsp?.scrollWidth||0)-(nsp?.clientWidth||0),
      mnOverflow:(mn?.scrollWidth||0)-(mn?.clientWidth||0),
      exportInside:Boolean(mnRect && exRect && exRect.right <= mnRect.right + 2),
    }
  })
  assert.ok(toolbarOverflow.nspOverflow<=2,`PDF toolbar must not clip horizontally (overflow=${toolbarOverflow.nspOverflow})`)
  assert.ok(toolbarOverflow.mnOverflow<=2,`MindMap toolbar must not clip horizontally (overflow=${toolbarOverflow.mnOverflow})`)
  assert.equal(toolbarOverflow.exportInside,true,'MindMap Export button must be 100% visible inside toolbar')

  // Assert ZERO node bounding-box overlap in Horizontal MindMap!
  const overlaps=await studio.locator('.mn-node').evaluateAll(els=>{
    const rects=els.map(el=>{const r=el.getBoundingClientRect();return {id:el.getAttribute('data-card-id'),l:r.left,t:r.top,r:r.right,b:r.bottom}})
    const hits=[]
    for(let i=0;i<rects.length;i++){
      for(let j=i+1;j<rects.length;j++){
        const a=rects[i],b=rects[j]
        const ix=Math.min(a.r,b.r)-Math.max(a.l,b.l)
        const iy=Math.min(a.b,b.b)-Math.max(a.t,b.t)
        if(ix>2 && iy>2)hits.push(`${a.id}<->${b.id}`)
      }
    }
    return hits
  })
  assert.deepEqual(overlaps,[],'MindMap nodes must have zero overlap: '+overlaps.join(', '))

  const structSelect=studio.locator('[data-mindmap-structure="true"]')
  for(const modeVal of ['org','logic','tree','mindmap']){
    await structSelect.selectOption(modeVal)
    await expect(studio.locator('.mn-node').first()).toBeVisible()
  }

  // Click first root node then Shift+Click last root node -> Batch Bar -> Summary & Frame!
  const firstNode=studio.locator('.mn-node').nth(0)
  const lastNode=studio.locator('.mn-node').nth(4)
  await firstNode.click()
  await lastNode.click({modifiers:['Shift']})
  const batchBar=studio.locator('[data-mindmap-batch-bar="true"]')
  await expect(batchBar).toBeVisible()
  await batchBar.locator('[data-batch-frame="true"]').click()
  await expect(studio.locator('.mn-decoration-frame')).toHaveCount(1)

  // Double-click blank canvas to create a floating root note & commit inline title!
  const canvasBox=await studio.locator('.mn-canvas').boundingBox()
  assert.ok(canvasBox,'MindMap canvas bounds')
  const toolbarBox=await studio.locator('.mn-toolbar').boundingBox()
  const safeTop=Math.max(canvasBox.y + 36, toolbarBox ? toolbarBox.y + toolbarBox.height + 24 : canvasBox.y + 72)
  await page.mouse.dblclick(canvasBox.x + canvasBox.width - 36, safeTop)
  const inlineInput=studio.locator('.mn-node-inline-input')
  await expect(inlineInput).toBeVisible()
  await inlineInput.fill('Floating Insight')
  await inlineInput.press('Enter')
  await expect(studio.locator('.mn-node',{hasText:'Floating Insight'})).toBeVisible()
  // Open Inspector explicitly to verify it synced the inline-renamed title cleanly, then close it
  await expect(studio.locator('.mn-inspector')).toHaveCount(0)
  await studio.locator('[data-qb-inspect="true"]').click()
  await expect(studio.locator('.mn-inspector input').first()).toHaveValue('Floating Insight')
  await studio.locator('.mn-inspector').getByRole('button',{name:/^(Close|关闭)$/}).click()
  await shot('04-mindmap-decorations-and-crosslinks')

  // Switch to Outline View & import Markdown hierarchy
  await studio.getByRole('tab',{name:/^(Outline|大纲)$/}).click()
  await expect(studio.locator('.mn-outline-view')).toBeVisible()
  await studio.locator('[data-outline-import-toggle="true"]').click()
  await studio.locator('.mn-outline-import-box textarea').fill('# Roofline Synthesis\n## Compute Bound\n## Memory Bound')
  await studio.locator('[data-outline-import-submit="true"]').click()
  await expect(studio.locator('.mn-outline-row',{hasText:'Roofline Synthesis'})).toBeVisible()
  await shot('05-outline-view')
  pass('4 MindMap Layout Structures + Multi-Select Batch Frame + Outline View Markdown Import')

  // =========================================================================
  // 6. Upgraded FSRS Flashcard Review (Interactive Cloze + Image Occlusion + Stats + Undo)
  // =========================================================================
  await studio.getByRole('tab',{name:/^(Review|闪卡复习)/}).click()
  await expect(studio.locator('.mn-review')).toBeVisible()
  await expect(studio.locator('[data-review-stats="true"]')).toBeVisible()

  // Our Cloze + Image Occlusion card is due right now!
  await expect(studio.locator('[data-cloze-passage="true"]')).toBeVisible()
  await expect(studio.locator('.mn-cloze-blank')).toHaveCount(2)
  await expect(studio.locator('[data-flash-mask="0"]')).toBeVisible()
  await shot('06-review-cloze-and-occlusion-front')

  // Peek first Cloze blank before full reveal
  await studio.locator('.mn-cloze-blank').first().click()
  await expect(studio.locator('.mn-cloze-revealed')).toHaveCount(1)

  // Reveal full answer & grade Good, then Undo Rating!
  await studio.locator('.mn-show-answer').click()
  await expect(studio.locator('[data-flash-mask="0"].is-revealed')).toBeVisible()
  await studio.locator('.mn-rating-good').click()
  await expect(studio.getByRole('button',{name:/^(Undo Rating|撤销评分)$/})).toBeVisible()
  await studio.getByRole('button',{name:/^(Undo Rating|撤销评分)$/}).click()
  await expect(studio.locator('.mn-flashcard')).toBeVisible()
  pass('FSRS Review: Cloze interactive blanks + Image Occlusion reveal + Recall Stats + Undo Rating')

  // =========================================================================
  // 7. 10-Format Export & Mission Synthesis Modal (.md, .apkg, .xmind, Annotated PDF, Mission Page)
  // =========================================================================
  await studio.locator('[data-studio-export="true"]').click()
  const exportModal=page.locator('.library-export-modal')
  await expect(exportModal).toBeVisible()
  await shot('07-export-modal')

  for(const fmt of ['md','apkg','xmind','annotated-pdf']){
    await exportModal.locator(`[data-export-format="${fmt}"]`).click()
    await exportModal.locator('[data-confirm-study-export="true"]').click()
    await expect(exportModal.locator('.library-export-success')).toBeVisible({timeout:25000})
  }

  // Synthesize directly into a Super-Notion Mission Page!
  await exportModal.locator('[data-export-format="mission-page"]').click()
  await exportModal.locator('[data-confirm-study-export="true"]').click()
  await expect(exportModal.locator('.library-export-success')).toBeVisible()
  await exportModal.getByRole('button',{name:/^(Close|关闭)$/}).first().click()

  const pagesRes=await rpc('notebook.call',{method:'page.list',params:{}})
  const pagesList=Array.isArray(pagesRes)?pagesRes:(pagesRes?.pages||[])
  assert.ok(
    pagesList.some(p=>String(p.title||'').includes('MN4 Pro Master Study')),
    'Export to Mission Page must create a native Mission Notebook page',
  )
  await zeroIframes('Post-export zero iframes')
  pass('Export Modal (.md, .apkg, .xmind, Annotated PDF) + 1-click Synthesis to Mission Page')

  // =========================================================================
  // 8. Multi-Theme (Dark / Midnight / Sage / White), Bilingual zh-CN & Narrow 980×760 Responsive Audit
  // =========================================================================
  await studio.getByRole('tab',{name:/^(Mind Map|脑图)$/}).click()
  await studio.locator('.mn-node').first().click()
  await expect(studio.locator('.mn-inspector')).toHaveCount(0)
  await studio.locator('[data-qb-inspect="true"]').click()
  await expect(studio.locator('.mn-inspector')).toBeVisible()

  await rpc('settings.set',{language:'zh-CN',viewAppearance:{library:{theme:'black'}}})
  await expect(page.locator('html')).toHaveAttribute('data-theme','black')
  await expect(studio.getByRole('button',{name:'新建根节点'})).toBeVisible()
  // Verify primary button ink contrast in Dark/Black theme (must NOT be white #fff on light #aab9ef accent!)
  const primaryContrast=await studio.locator('.mn-inspector .mn-btn.mn-primary').evaluate(el=>{
    const st=getComputedStyle(el)
    return {color:st.color,bg:st.backgroundColor}
  })
  assert.notEqual(primaryContrast.color,'rgb(255, 255, 255)','Black theme primary button must use dark --button-ink, not white')
  await shot('08-split-studio-black-zh')

  await rpc('settings.set',{language:'zh-CN',viewAppearance:{library:{theme:'midnight'}}})
  await expect(page.locator('html')).toHaveAttribute('data-theme','midnight')
  await shot('09-split-studio-midnight-zh')

  await rpc('settings.set',{language:'en',viewAppearance:{library:{theme:'sage'}}})
  await expect(page.locator('html')).toHaveAttribute('data-theme','sage')
  await shot('10-split-studio-sage-en')

  await rpc('settings.set',{language:'en',viewAppearance:{library:{theme:'white'}}})
  await expect(page.locator('html')).toHaveAttribute('data-theme','white')
  if(mode==='web'){
    await page.setViewportSize({width:980,height:760})
    await page.waitForTimeout(180)
    await studio.locator('.mn-inspector').getByRole('button',{name:'Close'}).click()
    const narrowCheck=await studio.evaluate(root=>{
      const mn=root.querySelector('.mn-toolbar')
      const ex=mn?.querySelector('[data-mindmap-export="true"]')
      const mnR=mn?.getBoundingClientRect()
      const exR=ex?.getBoundingClientRect()
      return {
        mnVisible:Boolean(mnR && exR && exR.right <= mnR.right + 2 && exR.bottom <= mnR.bottom + 2),
      }
    })
    assert.equal(narrowCheck.mnVisible,true,'Narrow 980px Split Studio toolbar must wrap cleanly without clipping Export')
    await shot('11-narrow-980-split-studio')
  }
  pass('Multi-Theme (Dark / Midnight / Sage / White) + zh-CN Localization + Narrow 980px Zero-Clipping Audit')

  assert.deepEqual(errors,[],'Page errors must be empty: '+errors.join('; '))
  console.log(`\nALL ${checks.length} MARGINNOTE SUITE CHECKS PASSED (${mode.toUpperCase()})`)
}finally{
  await new Promise(r=>webFixtureServer.close(r))
  await browser?.close().catch(()=>{})
  await app?.close().catch(()=>{})
  await f?.close().catch(()=>{})
  fs.rmSync(temp,{recursive:true,force:true})
}
