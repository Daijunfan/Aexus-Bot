// Full App + real temporary Core: verifies trackpad pinch-to-zoom (ctrlKey + wheel)
// across all Channel right-side surfaces: Channel (conversation), Board, Posts, and Post Detail.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { build as buildWeb } from 'vite'
import { chromium, expect } from '@playwright/test'
import { fixtureCore } from './fixtures/headless-core.mjs'

const root = path.resolve(import.meta.dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-channel-pinch-zoom-'))
const dist = path.join(temp, 'renderer')
const entry = path.join(temp, 'daemon.cjs')
fs.symlinkSync(path.join(root, 'node_modules'), path.join(temp, 'node_modules'), 'dir')

const probe = net.createServer()
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))

let f, browser, page
const errors = []

const waitFrames = async (n = 4) => {
  await page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick))
        requestAnimationFrame(tick)
      }),
    n,
  )
}

const pinchOn = async (selector, deltaY, steps = 3) => {
  await page.evaluate(
    ({ sel, dy, count }) => {
      const el = document.querySelector(sel)
      if (!el) throw new Error(`Missing pinch target: ${sel}`)
      const rect = el.getBoundingClientRect()
      const clientX = rect.left + rect.width / 2
      const clientY = rect.top + rect.height / 2
      for (let i = 0; i < count; i++) {
        el.dispatchEvent(
          new WheelEvent('wheel', {
            ctrlKey: true,
            deltaY: dy,
            clientX,
            clientY,
            bubbles: true,
            cancelable: true,
          }),
        )
      }
    },
    { sel: selector, dy: deltaY, count: steps },
  )
  await waitFrames(5)
}

const readZoomState = async (containerSelector, stageSelector) =>
  page.evaluate(
    ({ cSel, sSel }) => {
      const container = document.querySelector(cSel)
      const stage = document.querySelector(sSel)
      if (!container || !stage) return null
      const varZoom = parseFloat(container.style.getPropertyValue('--posts-zoom') || '1')
      const computedZoom = parseFloat(getComputedStyle(stage).zoom || '1')
      const overflowX = container.scrollWidth - container.clientWidth
      const indicator = document.querySelector('.channel-zoom-indicator')?.textContent?.trim() ?? null
      return { varZoom, computedZoom, overflowX, indicator }
    },
    { cSel: containerSelector, sSel: stageSelector },
  )

try {
  await buildWeb({
    configFile: path.join(root, 'vite.web.config.ts'),
    build: { outDir: dist, emptyOutDir: true },
    logLevel: 'silent',
  })
  const daemon = `import {startRuntime} from './src/main/runtime';import {startWebServer} from './src/main/web/server';const stop=startRuntime(),web=startWebServer({port:${port},renderer:${JSON.stringify(dist)}});let closing=false;const shutdown=async()=>{if(closing)return;closing=true;await(await web).close();await stop();process.exit(0)};process.on('message',message=>{if(message?.type==='aexus-bot:shutdown')void shutdown()});process.once('SIGTERM',()=>void shutdown());void web.catch(error=>{console.error(error.message);process.exit(1)})`
  await build({
    stdin: { contents: daemon, resolveDir: root, sourcefile: 'pinch-zoom-daemon.ts' },
    outfile: entry,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    define: { __AGENTS_PROJECT_ROOT__: JSON.stringify(root) },
    logLevel: 'silent',
  })

  f = await fixtureCore({}, entry)
  const rpc = async (cmd, args = {}) => {
    const result = await f.request(null, cmd, args)
    assert.ok(result.ok, `${cmd}: ${result.error}`)
    return result.data
  }

  await rpc('settings.set', { language: 'en', theme: 'white' })
  const ch = await rpc('channel.create', {
    name: 'Pinch Zoom Channel',
    engine: { kind: 'external', location: 'local', name: 'Fixture publisher' },
  })
  const src = await rpc('channel.source-add', { plugin: 'x', locator: 'zoom_author', channelId: ch.id })
  const base = Date.now() - 120_000
  for (let i = 0; i < 16; i++) {
    await rpc('channel.publish', {
      sourceId: src.id,
      externalId: `zoom-post-${i}`,
      publishedAt: base + i * 1000,
      title: `Zoomable Story ${i + 1}`,
      body: `Detailed body text for story ${i + 1} to verify smooth pinch-to-zoom reflow without horizontal clipping. `.repeat(4),
    })
  }

  await f.until(
    async () =>
      fetch(`http://127.0.0.1:${port}/api/health`)
        .then((r) => r.ok)
        .catch(() => false),
    'temporary Web ready',
  )

  const token = fs.readFileSync(path.join(f.env.AEXUS_BOT_HOME, 'control.token'), 'utf8').trim()
  browser = await chromium.launch({ headless: true, ...(process.platform === 'darwin' ? { channel: 'chrome' } : {}) })
  page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))

  await page.goto(`http://127.0.0.1:${port}`)
  const input = page.locator('.web-login input')
  const ready = page.locator('.message-view:not([hidden]), .news-view:not([hidden])').first()
  await expect(input.or(ready).first()).toBeVisible({ timeout: 15000 })
  if (await input.isVisible()) {
    await input.fill(token)
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click()
  }
  await expect(ready).toBeVisible({ timeout: 15000 })

  await page.evaluate((channelId) => window.agents.call('view.open', { kind: 'news', channelId }), ch.id)
  await page.waitForSelector('.channel-timeline > .message-viewport .channel-news-item', { timeout: 15000 })
  await waitFrames(6)

  // 1. Channel (conversation) view pinch-in & pinch-out
  await pinchOn('.channel-feed', -40, 3)
  const convZoomIn = await readZoomState('.channel-feed', '.channel-timeline > .message-viewport')
  assert.ok(convZoomIn && convZoomIn.varZoom > 1.15 && convZoomIn.computedZoom > 1.15, `Channel zoom-in failed: ${JSON.stringify(convZoomIn)}`)
  assert.ok(convZoomIn.overflowX <= 4, `Channel zoom-in overflowX: ${convZoomIn.overflowX}`)
  assert.ok(convZoomIn.indicator && convZoomIn.indicator.endsWith('%'), `Zoom indicator missing: ${JSON.stringify(convZoomIn)}`)

  // Wait for debounced save
  await page.waitForTimeout(260)

  // 2. Board view pinch-out & detail modal pinch-in
  await page.click('.channel-view-switch button:has-text("Board")')
  await page.waitForSelector('.channel-post-browser .channel-post-card', { timeout: 15000 })
  await waitFrames(6)
  await pinchOn('.channel-feed', 35, 3)
  const boardZoomOut = await readZoomState('.channel-feed', '.channel-post-browser')
  assert.ok(boardZoomOut && boardZoomOut.varZoom < 0.9 && boardZoomOut.computedZoom < 0.9, `Board zoom-out failed: ${JSON.stringify(boardZoomOut)}`)
  assert.ok(boardZoomOut.overflowX <= 4, `Board zoom-out overflowX: ${boardZoomOut.overflowX}`)
  const hasMasonrySpan = await page.evaluate(() => {
    const card = document.querySelector('.channel-post-card')
    return Boolean(card && /^span\s+\d+$/.test(card.style.gridRowEnd))
  })
  assert.ok(hasMasonrySpan, 'Board masonry gridRowEnd span should remain valid after zoom')
  await page.waitForTimeout(260)

  // Open detail modal from Board card and pinch-zoom inside it
  await page.click('.channel-post-card .channel-post-open')
  await page.waitForSelector('.channel-post-detail-stage .channel-news-card', { timeout: 10000 })
  await waitFrames(5)
  await pinchOn('.channel-post-detail-scroll', -40, 3)
  const detailZoomIn = await readZoomState('.channel-post-detail-scroll', '.channel-post-detail-stage')
  assert.ok(detailZoomIn && detailZoomIn.varZoom > 1.15 && detailZoomIn.computedZoom > 1.15, `Detail zoom-in failed: ${JSON.stringify(detailZoomIn)}`)
  assert.ok(detailZoomIn.overflowX <= 4, `Detail zoom-in overflowX: ${detailZoomIn.overflowX}`)
  await page.click('.channel-post-detail-close')
  await page.waitForSelector('.channel-post-detail-overlay', { state: 'detached', timeout: 5000 })

  // 3. Posts view pinch-in
  await page.click('.channel-view-switch button:has-text("Posts")')
  await page.waitForSelector('.channel-posts-timeline .channel-posts-item', { timeout: 15000 })
  await waitFrames(6)
  await pinchOn('.channel-feed', -30, 3)
  const postsZoomIn = await readZoomState('.channel-feed', '.channel-posts-timeline')
  assert.ok(postsZoomIn && postsZoomIn.varZoom > 1.1 && postsZoomIn.computedZoom > 1.1, `Posts zoom-in failed: ${JSON.stringify(postsZoomIn)}`)
  assert.ok(postsZoomIn.overflowX <= 4, `Posts zoom-in overflowX: ${postsZoomIn.overflowX}`)
  await page.waitForTimeout(260)

  // 4. Per-view persistence: switch back to Channel and Board
  await page.click('.channel-view-switch button:has-text("Channel")')
  await page.waitForSelector('.channel-timeline > .message-viewport .channel-news-item', { timeout: 15000 })
  await waitFrames(5)
  const convRestored = await readZoomState('.channel-feed', '.channel-timeline > .message-viewport')
  assert.ok(Math.abs(convRestored.varZoom - convZoomIn.varZoom) < 0.02, `Channel zoom not restored: ${JSON.stringify({ convRestored, convZoomIn })}`)

  await page.click('.channel-view-switch button:has-text("Board")')
  await page.waitForSelector('.channel-post-browser .channel-post-card', { timeout: 15000 })
  await waitFrames(5)
  const boardRestored = await readZoomState('.channel-feed', '.channel-post-browser')
  assert.ok(Math.abs(boardRestored.varZoom - boardZoomOut.varZoom) < 0.02, `Board zoom not restored: ${JSON.stringify({ boardRestored, boardZoomOut })}`)

  assert.equal(errors.length, 0, `Page errors: ${errors.join('; ')}`)
  console.log(JSON.stringify({ ok: true, convZoomIn, boardZoomOut, detailZoomIn, postsZoomIn }, null, 2))
} finally {
  if (browser) await browser.close().catch(() => {})
  if (f) await f.close().catch(() => {})
  fs.rmSync(temp, { recursive: true, force: true })
}
