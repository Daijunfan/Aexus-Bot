import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import { findFreePort } from './fixtures/e2e-harness.mjs'
import { E2EChatsHarness, REPO_ROOT } from './e2e-chats/fixtures/e2e-chats-harness.mjs'

// Use the shipped MV3 worker and content script in a disposable Chrome profile.
// The provider page stays deterministic and receives no real account or model request.
const providerPage = `<!doctype html>
<html><body>
  <button data-testid="profile-button">Profile</button>
  <div id="prompt-textarea" class="ProseMirror" contenteditable="true" role="textbox"
    style="display:block;width:400px;min-height:38px;border:1px solid"></div>
  <button id="composer-submit-button" type="button">Send prompt</button>
  <main></main>
  <script>
    const input = document.querySelector('#prompt-textarea')
    document.querySelector('#composer-submit-button').onclick = () => {
      const prompt = input.textContent.trim()
      if (!prompt) return
      input.textContent = ''
      const reply = document.createElement('article')
      reply.dataset.messageAuthorRole = 'assistant'
      const markdown = document.createElement('div')
      markdown.className = 'markdown'
      markdown.textContent = 'Browser relay reply: ' + prompt
      reply.append(markdown)
      document.querySelector('main').append(reply)
      history.replaceState({}, '', '/c/relay-fixture')
    }
  </script>
</body></html>`

const h = new E2EChatsHarness()
let chrome
try {
  await h.start({
    withExt: false,
    web: true,
    envOverrides: { AEXUS_BOT_CHATS_CHROME_USER_DATA_DIR: h.makeTempDir() },
  })
  const call = async (cmd, args = {}) => {
    const reply = await h.rpc(cmd, args)
    assert.ok(reply.ok, `${cmd}: ${reply.error}`)
    return reply.data
  }
  await call('settings.set', { language: 'en' })
  const character = await call('chats.create', { providerId: 'chatgpt', name: 'Relay test' })
  const { page } = await h.launchWeb()
  await h.openNavView(page, 'chats')
  const prompt = page.locator('#prompt-input')
  const setup = page.getByRole('button', { name: 'Set up Chrome' })
  await expect(setup).toBeVisible()
  await prompt.fill('/mo')
  await expect(page.getByRole('option', { name: /^\/model / })).toHaveAttribute('aria-selected', 'true')
  await prompt.press('Enter')
  await expect(prompt).toHaveValue('')
  await expect(page.getByRole('button', { name: 'Model & tools' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText('Connect Chrome to read model and tool options.')).toBeVisible()
  await page.getByRole('button', { name: 'Model & tools' }).click()

  const message = 'Draft retained until relay connects'
  await prompt.fill(message)
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  await prompt.press('Enter')
  await expect(prompt).toHaveValue(message)
  await expect(page.locator('#chats-relay-setup')).toBeVisible()
  const offline = await h.rpc('chats.send', { characterIds: [character.id], prompt: 'Must not create a round' })
  assert.equal(offline.ok, false)
  assert.equal(offline.code, 'CHATS_RELAY_OFFLINE')
  assert.equal((await call('chats.get', { id: character.id })).rounds.length, 0)

  const extension = h.makeTempDir()
  const source = process.env.AEXUS_BOT_TEST_EXTENSION_DIR || path.join(REPO_ROOT, 'resources/chrome-extension')
  await fs.cp(source, extension, { recursive: true })
  // The first connection attempt must not target a concurrently running production Core.
  const background = path.join(extension, 'background.js')
  const defaultPort = 'const DEFAULT_WS_PORT = 19528;'
  const script = await fs.readFile(background, 'utf8')
  assert.ok(script.includes(defaultPort))
  await fs.writeFile(background, script.replace(defaultPort, `const DEFAULT_WS_PORT = ${await findFreePort()};`))
  chrome = await chromium.launchPersistentContext(h.makeTempDir(), {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  await chrome.route('https://**/*', (route) => route.fulfill({
    contentType: 'text/html',
    body: new URL(route.request().url()).hostname === 'chatgpt.com' ? providerPage : '<!doctype html><p>Sign in</p>',
  }))
  const worker = chrome.serviceWorkers()[0] ?? await chrome.waitForEvent('serviceworker', { timeout: 15_000 })
  await worker.evaluate(async (port) => { await chrome.storage.local.set({ wsPort: port }) }, h.extPort)
  await expect.poll(async () => (await call('chats.status')).extensionConnected, { timeout: 20_000 }).toBe(true)
  await expect(setup).toBeHidden()
  await expect(prompt).toHaveValue(message)
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
  await prompt.press('Enter')
  await expect(page.locator('.chats-focus-scroll [data-round-status="done"]'))
    .toContainText(`Browser relay reply: ${message}`, { timeout: 25_000 })
  const saved = await call('chats.get', { id: character.id })
  assert.equal(saved.rounds.length, 1)
  assert.equal(saved.rounds[0].status, 'done')
  assert.deepEqual(h.pageErrors, [])
  console.log('PASS headless Web, Chrome MV3 relay, offline draft, /mo keyboard selection and real browser send')
} finally {
  await chrome?.close()
  await h.teardown()
}
