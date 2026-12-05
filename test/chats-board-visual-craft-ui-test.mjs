import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { expect } from '@playwright/test'
import { E2EChatsHarness } from './e2e-chats/fixtures/e2e-chats-harness.mjs'

const SHOT_DIR = '/Users/djf/.gemini/antigravity/brain/9a51563e-2a72-4c0a-9f35-cfeba2cab945/screenshots/board-craft-verify'
const TAG = process.env.AEXUS_BOT_TEST_APP ? 'installed' : 'dev'
await fs.mkdir(SHOT_DIR, { recursive: true })

const h = new E2EChatsHarness()
const call = async (cmd, args = {}) => {
  const res = await h.rpc(cmd, args)
  assert.ok(res.ok, `${cmd}: ${res.error}`)
  return res.data
}

try {
  await h.start({
    web: false,
    withExt: true,
    strictExt: true,
    envOverrides: {
      AEXUS_BOT_CHATS_CHROME_USER_DATA_DIR: h.makeTempDir('aexus-board-craft-profile-'),
      AEXUS_BOT_CHATS_DISABLE_NATIVE: '1',
    },
  })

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

  // Seed 6 Web AI sessions across Grok / Gemini / ChatGPT / Claude / DeepSeek with rich multi-paragraph replies
  const specs = [
    { provider: 'grok', title: 'King', mode: 'chat', reply: '1. 【新】海峡时报：总理黄循财称，美国关税与芯片限制使柔佛—新加坡经济特区的理由更加充分。此条接续上一轮已报的新马希望扩大人才流动。\n\n2. 【新】新加坡与马来西亚将根据一项新协议分享核知识与安全规程。\n\n3. 其他近窗：海峡时报跟进巴基斯坦金矿袭击，称被扣外国人质中至少包括两名澳大利亚人，较上一轮路透社更为具体。' },
    { provider: 'grok', title: 'New Bot', mode: 'builder', reply: 'Hi — what can I help with? Ready to scaffold a clean responsive dashboard or interactive app preview.' },
    { provider: 'gemini', title: 'Gemini Analyst', mode: 'task', reply: '### Executive Summary\n\n- **Supply Chain Shift**: Capital expenditure is rotating toward sovereign inference clusters.\n- **Risk Balance**: Latency and compliance matter more than raw parameter count.\n- **Action**: Prioritize verifiable provenance and local-first caches.' },
    { provider: 'chatgpt', title: 'GPT Architect', mode: 'chat', reply: '### Architecture Tradeoffs\n\nKeep the floating header under 48px, preserve the Board title at every viewport width, and let cards glide under a progressive blur veil without hard clipping.' },
    { provider: 'claude', title: 'Claude Editor', mode: 'chat', reply: 'Clarity beats density. One crisp card header row, left-aligned broadcast input, and balanced 2× / 3× columns let readers scan ten AI answers in seconds.' },
    { provider: 'deepseek', title: 'DeepSeek R1', mode: 'chat', reply: 'Verified: 500ms ± 10ms per-vendor staggered dispatch guarantees safe multi-session fan-out while keeping response comparison effortless.' },
  ]
  const replyByProvider = new Map(specs.map((s) => [s.provider, s.reply]))
  let grokIdx = 0
  h.mockExt.setReplyFactory(async ({ providerId }) => {
    if (providerId === 'grok') {
      const text = grokIdx++ % 2 === 0 ? specs[0].reply : specs[1].reply
      return { text }
    }
    return { text: replyByProvider.get(providerId) ?? `Processed by ${providerId}.` }
  })

  const createdSessions = []
  for (const s of specs) {
    const created = await call('chats.create', {
      name: s.title,
      providerId: s.provider,
      providerMode: s.mode,
      transport: 'chrome_extension',
    })
    const sess = created.session ?? created
    createdSessions.push({ ...sess, spec: s })
  }

  const boardRes = await call('chats.board-save', {
    name: 'Board 2',
    targetKeys: createdSessions.map((s) => `web:${s.id}`),
    columns: '3',
  })
  const board = boardRes.board ?? boardRes

  // Launch hidden Electron at 1024×820 (EXACT same narrow width as user's screenshot!)
  const surface = await h.launchElectron({ width: 1024, height: 820 })
  const { page } = surface
  const electronCall = (cmd, args = {}) =>
    page.evaluate(async ({ c, a }) => await window.agents.call(c, a), { c: cmd, a: args })

  await electronCall('chats.connect', {}).catch(() => {})
  await h.mockExt.waitForConnection(8_000)

  await h.openNavView(page, 'chats')
  await page.locator('[data-chats-subpage="board"]').click()
  await expect(page.locator(`[data-board-item="${board.id}"]`)).toBeVisible({ timeout: 10_000 })
  await page.locator(`[data-board-item="${board.id}"]`).click()
  await expect(page.locator('[data-board-card]')).toHaveCount(6, { timeout: 10_000 })

  // Send one real broadcast so all 6 cards show rich Markdown answers + Synthesize button in header!
  const composerInput = page.locator('.chats-board-composer-input')
  await composerInput.fill('Summarize the latest regional economic & AI infrastructure updates concisely.')
  await composerInput.press('Enter')
  await expect(page.locator('[data-board-card] .chats-board-status-pill.is-done')).toHaveCount(6, { timeout: 25_000 })

  // Scroll grid partway down so cards visibly flow underneath BOTH top oval header AND bottom composer!
  await page.locator('.chats-board-grid-scroll').evaluate((el) => { el.scrollTop = 180 })
  await page.waitForTimeout(260)

  const inspectBoard = async (label, expectThreeCols) => {
    const m = await page.locator('.chats-board-stage').evaluate((stage) => {
      const toolbar = stage.querySelector('.chats-board-toolbar')
      const title = stage.querySelector('.chats-board-toolbar-title')
      const rightBtns = [...stage.querySelectorAll('.chats-board-toolbar-right > *')]
      const lastRight = rightBtns.at(-1)?.getBoundingClientRect()
      const toolbarRect = toolbar.getBoundingClientRect()
      const titleRect = title.getBoundingClientRect()
      const stageRect = stage.getBoundingClientRect()
      const scroll = stage.querySelector('.chats-board-grid-scroll')
      const scrollRect = scroll.getBoundingClientRect()
      const composer = stage.querySelector('.chats-board-composer')
      const composerRect = composer.getBoundingClientRect()
      const textarea = stage.querySelector('.chats-board-composer-input')
      const textareaRect = textarea.getBoundingClientRect()
      const before = getComputedStyle(stage, '::before')
      const after = getComputedStyle(stage, '::after')
      const cardHeaders = [...stage.querySelectorAll('.chats-board-card-header')].map((el) => el.getBoundingClientRect().height)
      const cards = [...stage.querySelectorAll('[data-board-card]')].map((el) => el.getBoundingClientRect())
      const firstRowY = cards[0]?.top ?? 0
      const colsInFirstRow = cards.filter((c) => Math.abs(c.top - firstRowY) < 8).length
      return {
        stageWidth: Math.round(stageRect.width),
        titleText: title.textContent?.trim(),
        titleWidth: Math.round(titleRect.width),
        toolbarOverflowX: Math.round((lastRight?.right ?? 0) - toolbarRect.right),
        toolbarScrollDiff: toolbar.scrollWidth - toolbar.clientWidth,
        scrollTopDelta: Math.abs(scrollRect.top - stageRect.top),
        scrollBottomDelta: Math.abs(scrollRect.bottom - stageRect.bottom),
        textareaLeftOffset: Math.round(textareaRect.left - composerRect.left),
        textareaWidthRatio: Number((textareaRect.width / composerRect.width).toFixed(2)),
        beforeBlur: before.backdropFilter || before.webkitBackdropFilter,
        afterBlur: after.backdropFilter || after.webkitBackdropFilter,
        maxHeaderHeight: Math.round(Math.max(...cardHeaders)),
        colsInFirstRow,
      }
    })
    assert.ok(m.titleWidth >= 36, `${label}: Board title must never be crushed, got ${m.titleWidth}px`)
    assert.ok(m.toolbarOverflowX <= 1, `${label}: toolbar buttons overflowed right edge by ${m.toolbarOverflowX}px`)
    assert.ok(m.toolbarScrollDiff <= 1, `${label}: toolbar horizontal scroll overflow ${m.toolbarScrollDiff}px`)
    assert.ok(m.scrollTopDelta <= 1.5 && m.scrollBottomDelta <= 1.5, `${label}: grid-scroll must be full-bleed inset:0`)
    assert.ok(m.textareaLeftOffset <= 24, `${label}: textarea shifted right by ${m.textareaLeftOffset}px`)
    assert.ok(m.textareaWidthRatio >= 0.9, `${label}: textarea should span full composer width, got ${m.textareaWidthRatio}`)
    assert.match(m.beforeBlur, /blur/, `${label}: top progressive blur veil missing`)
    assert.match(m.afterBlur, /blur/, `${label}: bottom progressive blur veil missing`)
    assert.ok(m.maxHeaderHeight <= 56, `${label}: card headers should be compact (<=56px), got ${m.maxHeaderHeight}px`)
    if (expectThreeCols) assert.equal(m.colsInFirstRow, 3, `${label}: 3x should render 3 columns, got ${m.colsInFirstRow}`)
    return m
  }

  await page.mouse.move(10, 10)
  await page.waitForTimeout(120)
  const m1024Light = await inspectBoard('board-light-1024', true)
  // Verify compact icon buttons at 1024px actually keep their codicon icons visible!
  const iconCheck = await page.locator('.chats-board-toolbar').evaluate((el) => ({
    synthIcon: !!el.querySelector('[data-board-synthesize] .codicon')?.getBoundingClientRect().width,
    quickIcon: !!el.querySelector('[data-board-quick-launch-btn] .codicon')?.getBoundingClientRect().width,
    minCardNameWidth: Math.min(...[...document.querySelectorAll('.chats-board-card-name')].map((n) => Math.round(n.getBoundingClientRect().width))),
  }))
  assert.ok(iconCheck.synthIcon && iconCheck.quickIcon, 'Compact Synthesize & Quick Spawn icons must remain visible at 1024px')
  assert.ok(iconCheck.minCardNameWidth >= 32, `Card names must remain readable in 3x at 1024px, got min ${iconCheck.minCardNameWidth}px`)
  await page.screenshot({ path: path.join(SHOT_DIR, `${TAG}-01-board-light-1024.png`) })

  // Also test 1220×860 Light + 1220×860 Dark (toggle Chats dark mode too!)
  await page.setViewportSize({ width: 1220, height: 860 })
  await page.waitForTimeout(220)
  const m1220Light = await inspectBoard('board-light-1220', true)
  await page.screenshot({ path: path.join(SHOT_DIR, `${TAG}-02-board-light-1220.png`) })

  // Verify instant +New Board creation (ZERO blocking modal, immediate creation + inline title rename + in-board config!)
  const beforeCount = await page.locator('[data-board-item]').count()
  await page.locator('[data-board-create="true"]').click()
  await expect(page.locator('[data-board-item]')).toHaveCount(beforeCount + 1, { timeout: 5_000 })
  await expect(page.locator('.chats-board-modal')).toHaveCount(0)
  await expect(page.locator('[data-board-empty-quick="true"]')).toBeVisible({ timeout: 5_000 })
  await expect(page.locator('[data-board-empty-add="true"]')).toBeVisible({ timeout: 5_000 })
  // Inline rename inside Board header without any modal
  await page.locator('.chats-board-toolbar-title').click()
  const inlineInput = page.locator('.chats-board-inline-title-input')
  await expect(inlineInput).toBeVisible({ timeout: 3_000 })
  await inlineInput.fill('Instant Board')
  await inlineInput.press('Enter')
  await expect(page.locator('.chats-board-toolbar-title')).toHaveText('Instant Board')
  await page.screenshot({ path: path.join(SHOT_DIR, `${TAG}-04-instant-new-board-light.png`) })
  // Switch back to Board 2 for Dark Mode screenshot
  await page.locator(`[data-board-item="${board.id}"]`).click()
  await expect(page.locator('[data-board-card]')).toHaveCount(6, { timeout: 8_000 })

  await electronCall('settings.set', {
    language: 'zh-CN',
    theme: 'midnight',
    shellTheme: 'dark',
    messageWallpaper: {
      pattern: 'telegram',
      layout: 'scattered',
      density: 145,
      opacity: 37.5,
      palette: 'purple-gradient',
    },
    viewAppearance: { messages: { theme: 'midnight' }, news: { theme: 'midnight' }, chats: { theme: 'midnight' } },
  })
  // Click Chats theme toggle if Chats local theme is still light
  const chatsTheme = await page.locator('.chats-view').getAttribute('data-theme')
  if (chatsTheme !== 'dark') {
    await page.locator('.chats-board-toolbar button[aria-label*="暗"], .chats-board-toolbar button[aria-label*="Dark"], .chats-board-toolbar button[title*="暗"], .chats-board-toolbar button[title*="Dark"], .chats-board-toolbar .chats-icon-btn').last().click()
  }
  await page.waitForTimeout(280)
  const m1220Dark = await inspectBoard('board-dark-1220', true)
  await page.screenshot({ path: path.join(SHOT_DIR, `${TAG}-03-board-dark-1220.png`) })

  console.log(JSON.stringify({ ok: true, tag: TAG, iconCheck, m1024Light, m1220Light, m1220Dark, screenshots: SHOT_DIR }, null, 2))
} finally {
  await h.teardown({ checkUserState: false })
}
