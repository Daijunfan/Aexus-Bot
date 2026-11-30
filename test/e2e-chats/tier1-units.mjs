import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect } from '@playwright/test'
import { MOD_KEY, REPO_ROOT, runStandaloneTier, runTierSuite } from './fixtures/e2e-chats-harness.mjs'
import {
  EXPECTED_APP_VIEW_IDS,
  EXPECTED_MIME_MAPPINGS,
  EXPECTED_PROVIDERS,
  EXPECTED_SLASH_COMMANDS,
  assertCharacterInvariant,
  assertForkIsolation,
  assertHiddenElectron,
  assertNoDotGrokInBots,
  assertNoGroupChatInChats,
  assertTopNavChatsLeftmost,
  assertZeroIframes,
} from './lib/assertions.mjs'

const execFileAsync = promisify(execFile)

async function createSampleFile(dir, name, content) {
  const filePath = path.join(dir, name)
  fs.writeFileSync(filePath, content)
  return filePath
}

export const tests = [
  // =========================================================================
  // A1: Top-bar Navigation, Library-in-Settings & No All Feeds (7 tests)
  // =========================================================================
  {
    id: 'T1-A1-01',
    area: 'A1',
    title: 'APP_VIEWS order & Chats leftmost in top navigation',
    surfaces: ['cli', 'web'],
    fn: async (h) => {
      await h.start({ withExt: false, web: true })
      const list = await h.cli('view', 'list')
      assert.deepEqual(
        list.views.map((v) => v.id),
        EXPECTED_APP_VIEW_IDS,
        'view.list must return [chats, messages, news]',
      )
      const { page } = await h.launchWeb()
      await assertTopNavChatsLeftmost(page)
      assert.deepEqual(h.pageErrors, [])
    },
  },
  {
    id: 'T1-A1-02',
    area: 'A1',
    title: 'Keyboard shortcuts Cmd/Ctrl+1, 2, 3 switch Chats -> Bots -> News',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: false, web: true })
      const { page } = await h.launchWeb()
      await page.keyboard.press(`${MOD_KEY}+1`)
      await expect.poll(async () => (await h.cli('view', 'get')).kind, { timeout: 4_000 }).toBe('chats')
      await page.keyboard.press(`${MOD_KEY}+2`)
      await expect.poll(async () => (await h.cli('view', 'get')).kind, { timeout: 4_000 }).toBe('messages')
      await page.keyboard.press(`${MOD_KEY}+3`)
      await expect.poll(async () => (await h.cli('view', 'get')).kind, { timeout: 4_000 }).toBe('news')
      assert.deepEqual(h.pageErrors, [])
    },
  },
  {
    id: 'T1-A1-03',
    area: 'A1',
    title: 'Library removed from top bar & primary navigation',
    surfaces: ['web', 'electron'],
    fn: async (h) => {
      await h.start({ withExt: false, web: true })
      const { page } = await h.launchWeb()
      await assertTopNavChatsLeftmost(page)
      await page.locator('.application-settings-trigger').click()
      const menu = page.locator('.application-menu')
      await menu.waitFor({ state: 'visible', timeout: 4_000 })
      const openLibTop = menu.locator('button[role="menuitem"]').filter({ hasText: /^Open Library$/i })
      assert.equal(await openLibTop.count(), 0, 'Open Library must not remain a top-level launcher view')
      await h.browser.close()
      h.browser = null

      const { page: ePage, assertHidden } = await h.launchElectron()
      await assertTopNavChatsLeftmost(ePage)
      await assertHidden()
    },
  },
  {
    id: 'T1-A1-04',
    area: 'A1',
    title: 'Library viewer accessible inside Settings with zero iframes',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: false, web: true })
      const { page } = await h.launchWeb()
      const shelf = await h.openSettingsLibrary(page, 'overview')
      await assertZeroIframes(page, 'Settings Library viewer must render zero iframes')
      await expect(shelf.locator('[data-tree-id="hosts"]')).toBeVisible({ timeout: 4_000 })
      await expect(shelf.locator('[data-library-omnibox="true"]')).toBeVisible({ timeout: 4_000 })
      await expect(shelf.locator('.library-shelf-grid')).toBeVisible({ timeout: 4_000 })
      assert.deepEqual(h.pageErrors, [])
    },
  },
  {
    id: 'T1-A1-05',
    area: 'A1',
    title: 'Backward-compatible view.open library CLI routing',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: false })
      const opened = await h.cli('view', 'open', 'library', '--section', 'hosts')
      const cur = await h.cli('view', 'get')
      assert.ok(
        cur.kind === 'library' || (cur.kind === 'settings' && cur.settings === 'library'),
        `Expected Library view or Settings Library viewer, got ${JSON.stringify(cur)}`,
      )
      assert.equal(opened.librarySection ?? cur.librarySection, 'hosts')
      await h.cli('view', 'close')
    },
  },
  {
    id: 'T1-A1-06',
    area: 'A1',
    title: 'Independent viewAppearance.chats in Settings',
    surfaces: ['cli', 'web'],
    fn: async (h) => {
      await h.start({ withExt: false, web: true })
      const updated = await h.cli(
        'settings',
        'set',
        '--view-appearance',
        JSON.stringify({ chats: { theme: 'midnight', themeColor: '#1e293b' } }),
      )
      assert.equal(updated.viewAppearance.chats.theme, 'midnight')
      assert.equal(updated.viewAppearance.chats.themeColor, '#1e293b')
      assert.notEqual(updated.viewAppearance.messages.theme, 'midnight')

      const fetched = await h.cli('settings', 'get')
      assert.equal(fetched.viewAppearance.chats.theme, 'midnight')

      const { page } = await h.launchWeb()
      const panel = await h.openSettings(page)
      const chatsTab = panel.locator('#settings-tab-chats, [role="tab"]').filter({ hasText: /^Chats$/i }).first()
      await chatsTab.waitFor({ state: 'visible', timeout: 4_000 })
      await chatsTab.click()
      await expect(panel.locator('[data-preview-view="chats"]')).toHaveClass(/sample-midnight/, { timeout: 4_000 })
    },
  },
  {
    id: 'T1-A1-07',
    area: 'A1',
    title: 'News view removes All Feeds virtual entry and displays real channels directly',
    surfaces: ['cli', 'web'],
    fn: async (h) => {
      await h.start({ withExt: false, web: true })
      const allApis = await h.cli('api', 'list', '--all')
      const apiRows = Array.isArray(allApis) ? allApis : (allApis.commands || [])
      assert.equal(
        apiRows.some((c) => c.name === 'channel.convergedTimeline'),
        false,
        'api.list --all must not contain removed channel.convergedTimeline command',
      )

      const { page } = await h.launchWeb()
      await page.keyboard.press(`${MOD_KEY}+3`)
      await expect.poll(async () => (await h.cli('view', 'get')).kind, { timeout: 4_000 }).toBe('news')
      const newsView = page.locator('.news-view')
      await expect(newsView).toBeVisible({ timeout: 4_000 })

      // 1. Clean empty state with zero subscribed channels (no All Feeds / channel:__converged__)
      assert.equal(
        await page.locator('[data-channel="channel:__converged__"], [data-conversation-key="channel:__converged__"]').count(),
        0,
        'News must not render channel:__converged__ virtual entry when empty',
      )
      await expect(newsView.locator('.message-no-results, .hub-empty-state').first()).toBeVisible({ timeout: 4_000 })
      const emptyText = await newsView.innerText()
      assert.doesNotMatch(emptyText, /All\s*Feeds|Today's\s*Pulse|汇合流|今日脉搏/i)

      // 2. Create a real channel and verify News displays it directly without any All Feeds virtual row
      const ch = await h.cli(
        'channel',
        'create',
        '--name',
        'AlphaFeed',
        '--engine',
        JSON.stringify({ kind: 'external', location: 'local', name: 'rss-feed' }),
      )
      assert.ok(ch.id, 'channel create must return channel id')

      await expect(newsView.locator(`[data-channel="${ch.id}"]`).first()).toBeVisible({ timeout: 5_000 })
      assert.equal(
        await page.locator('[data-channel="channel:__converged__"], [data-conversation-key="channel:__converged__"]').count(),
        0,
        'News must not pin channel:__converged__ virtual entry when channels exist',
      )
      const populatedText = await newsView.innerText()
      assert.doesNotMatch(populatedText, /All\s*Feeds|Today's\s*Pulse|汇合流|今日脉搏/i)
      assert.deepEqual(h.pageErrors, [])
    },
  },

  // =========================================================================
  // A2: Chats 1-Character-Per-Session & CRUD across 10 providers + fixture (6 tests)
  // =========================================================================
  {
    id: 'T1-A2-01',
    area: 'A2',
    title: 'Extension /ext-ws handshake & chats.status',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const status = await h.cli('chats', 'status')
      assert.equal(status.extensionConnected, true)
      assert.equal(status.mode, 'chrome_extension')
      assert.equal(Number(status.extensionPort), h.extPort)
      assert.ok(status.extensionDir && fs.existsSync(status.extensionDir), 'extensionDir must exist on disk')
    },
  },
  {
    id: 'T1-A2-02',
    area: 'A2',
    title: 'All 10 providers + fixture readiness via chats.sync & chats.providers',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      await h.cli('chats', 'sync')
      const providers = await h.cli('chats', 'providers')
      const list = Array.isArray(providers) ? providers : providers.providers
      assert.ok(Array.isArray(list), 'chats.providers must return array')
      for (const id of EXPECTED_PROVIDERS) {
        const row = list.find((p) => p.id === id)
        assert.ok(row, `Missing provider ${id}`)
        assert.equal(row.status, 'ready', `Provider ${id} expected ready, got ${row.status}`)
      }
    },
  },
  {
    id: 'T1-A2-03',
    area: 'A2',
    title: 'Create 1:1 ChatCharacter via chats.create',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const created = await h.apiCall(null, 'chats.create', {
        name: 'Alpha',
        providerId: 'gemini',
        avatar: 'titan-eren-chibi',
      })
      assertCharacterInvariant([created])
      assert.equal(created.name, 'Alpha')
      assert.equal(created.providerId, 'gemini')
      assert.equal(created.sessionUrl, null)
      assert.deepEqual(created.rounds, [])
    },
  },
  {
    id: 'T1-A2-04',
    area: 'A2',
    title: 'List, Get & Update ChatCharacter (chats.list, chats.get, chats.update)',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const avatars = await h.cli('avatar', 'list')
      const avatarList = Array.isArray(avatars) ? avatars : avatars.items || avatars.avatars || []
      const activeAvatars = avatarList.filter((a) => a && a.id && a.enabled !== false && a.status !== 'archived')
      assert.ok(activeAvatars.length >= 2, `Expected at least 2 active avatars from avatar.list, got ${activeAvatars.length}`)

      const c1 = await h.apiCall(null, 'chats.create', {
        name: 'Alpha',
        providerId: 'gemini',
        avatar: activeAvatars[0].id,
      })
      const list = await h.cli('chats', 'list')
      const items = Array.isArray(list) ? list : list.characters
      assert.ok(items.some((c) => c.id === c1.id))
      const got = await h.apiCall(null, 'chats.get', { id: c1.id })
      assert.equal(got.id, c1.id)

      const nextAvatar = activeAvatars.find((a) => a.id !== got.avatar) || activeAvatars[1]
      const updated = await h.apiCall(null, 'chats.update', { id: c1.id, name: 'Alpha-2', avatar: nextAvatar.id })
      assert.equal(updated.name, 'Alpha-2')
      assert.equal(updated.avatar, nextAvatar.id)
      assert.equal(updated.providerId, 'gemini')
    },
  },
  {
    id: 'T1-A2-05',
    area: 'A2',
    title: 'Reset remote session (chats.new-chat) & Delete character (chats.delete)',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'Resettable', providerId: 'chatgpt' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Turn 1' })
      const afterSend = await h.apiCall(null, 'chats.get', { id: c1.id })
      assert.ok(afterSend.sessionUrl, 'sessionUrl should be bound after send')

      const reset = await h.apiCall(null, 'chats.new-chat', { id: c1.id })
      assert.equal(reset.sessionUrl, null, 'chats.new-chat must clear bound sessionUrl')

      await h.apiCall(null, 'chats.delete', { id: c1.id })
      const afterDel = await h.cli('chats', 'list')
      const items = Array.isArray(afterDel) ? afterDel : afterDel.characters
      assert.equal(items.some((c) => c.id === c1.id), false)
    },
  },
  {
    id: 'T1-A2-06',
    area: 'A2',
    title: 'Create, rename & delete character in Chats Web UI',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')

      // 1. Create character in Chats UI
      const newBtn = page.locator('[data-chats-new-character], button').filter({ hasText: /New Character|新建角色|新对话/i }).first()
      await newBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await newBtn.click()
      const nameInput = page.locator('[data-chats-character-dialog] input[name="name"], input[placeholder*="角色"], input[aria-label*="Name" i]').first()
      await nameInput.fill('WebChar')
      const confirmBtn = page.locator('[data-chats-character-dialog] button[type="submit"], button').filter({ hasText: /^(Create|Confirm|创建|确定)$/i }).first()
      await confirmBtn.click()
      const sidebar = page.locator('.chats-sidebar, [data-chats-sidebar]').first()
      await expect(sidebar.getByText('WebChar')).toBeVisible({ timeout: 4_000 })
      let chars = await h.cli('chats', 'list')
      let items = Array.isArray(chars) ? chars : chars.characters
      assert.ok(items.some((c) => c.name === 'WebChar'), 'WebChar must appear in chats.list')

      // 2. Inline rename character in Chats UI
      const row = sidebar.locator('[data-character-id], .chats-character-item, [role="listitem"], li').filter({ hasText: 'WebChar' }).first()
      await row.hover().catch(() => {})
      const renameBtn = row.locator('[data-chats-rename], button[aria-label*="Rename" i], button[aria-label*="重命名"], button').filter({ hasText: /Rename|重命名|编辑/i }).first()
      if (await renameBtn.count()) {
        await renameBtn.click()
      } else {
        await row.dblclick()
      }
      const renameInput = sidebar.locator('[data-chats-rename-input], input[type="text"], input:not([type="search"])').first()
      await renameInput.waitFor({ state: 'visible', timeout: 4_000 })
      await renameInput.fill('WebCharRenamed')
      await renameInput.press('Enter')
      await expect(sidebar.getByText('WebCharRenamed')).toBeVisible({ timeout: 4_000 })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('.company-navigation').waitFor({ state: 'visible', timeout: 5_000 })
      await h.openNavView(page, 'chats')
      await expect(page.locator('.chats-sidebar, [data-chats-sidebar]').getByText('WebCharRenamed')).toBeVisible({ timeout: 4_000 })
      chars = await h.cli('chats', 'list')
      items = Array.isArray(chars) ? chars : chars.characters
      assert.ok(items.some((c) => c.name === 'WebCharRenamed'), 'Renamed character must persist in chats.list')
      assert.equal(items.some((c) => c.name === 'WebChar'), false)

      // 3. Delete character in Chats UI
      const renamedRow = page.locator('.chats-sidebar, [data-chats-sidebar]').locator('[data-character-id], .chats-character-item, [role="listitem"], li').filter({ hasText: 'WebCharRenamed' }).first()
      await renamedRow.hover().catch(() => {})
      const deleteBtn = renamedRow.locator('[data-chats-delete], button[aria-label*="Delete" i], button[aria-label*="删除"], button').filter({ hasText: /Delete|删除|移除/i }).first()
      await deleteBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await deleteBtn.click()
      const deleteConfirm = page.locator('[role="dialog"] button, .chats-confirm-delete').filter({ hasText: /^(Delete|Confirm|删除|确定)$/i }).first()
      if (await deleteConfirm.count()) {
        await deleteConfirm.click()
      }
      await expect(page.locator('.chats-sidebar, [data-chats-sidebar]').getByText('WebCharRenamed')).toHaveCount(0, { timeout: 4_000 })
      chars = await h.cli('chats', 'list')
      items = Array.isArray(chars) ? chars : chars.characters
      assert.equal(items.some((c) => c.name === 'WebCharRenamed'), false, 'Deleted character must be removed from chats.list')
    },
  },

  // =========================================================================
  // A3: Chats Fork = New Cloned Character (6 tests)
  // =========================================================================
  {
    id: 'T1-A3-01',
    area: 'A3',
    title: 'CLI chats.fork creates independent cloned ChatCharacter',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'Origin', providerId: 'gemini' })
      await h.apiCall(null, 'chats.model-set', { characterId: c1.id, model: 'gemini-2.5-pro' })
      await h.apiCall(null, 'chats.tool-toggle', { characterId: c1.id, tool: 'deep_research', enabled: true })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Round 1' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Round 2' })

      const src = await h.apiCall(null, 'chats.get', { id: c1.id })
      const c2 = await h.apiCall(null, 'chats.fork', { id: c1.id, name: 'Origin-Fork' })
      assertForkIsolation(src, c2, { expectedRoundCount: 2 })
      assert.equal(c2.name, 'Origin-Fork')
      assert.equal(c2.model, src.model)
      assert.deepEqual(c2.tools, src.tools)
    },
  },
  {
    id: 'T1-A3-02',
    area: 'A3',
    title: 'Partial-round fork (--round-id) truncates transcript at round boundary',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'BranchSrc', providerId: 'chatgpt' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'R1' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'R2' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'R3' })

      const src = await h.apiCall(null, 'chats.get', { id: c1.id })
      assert.equal(src.rounds.length, 3)
      const r2Id = src.rounds[1].id
      const c2 = await h.apiCall(null, 'chats.fork', { id: c1.id, roundId: r2Id })
      assertForkIsolation(src, c2, { expectedRoundCount: 2 })
      assert.equal(c2.forkedAtRoundId, r2Id)
    },
  },
  {
    id: 'T1-A3-03',
    area: 'A3',
    title: 'Post-fork divergence isolation (mutations on C2 do not affect C1)',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'ParentChar', providerId: 'gemini' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Shared round' })
      const c2 = await h.apiCall(null, 'chats.fork', { id: c1.id, name: 'ChildChar' })

      await h.apiCall(null, 'chats.model-set', { characterId: c2.id, model: 'gemini-2.5-pro' })
      await h.apiCall(null, 'chats.send', { characterIds: [c2.id], prompt: 'Divergent prompt on C2' })

      const srcAfter = await h.apiCall(null, 'chats.get', { id: c1.id })
      const cloneAfter = await h.apiCall(null, 'chats.get', { id: c2.id })
      assert.equal(srcAfter.rounds.length, 1)
      assert.equal(cloneAfter.rounds.length, 2)
      assertForkIsolation(srcAfter, cloneAfter)
      assertCharacterInvariant([srcAfter, cloneAfter])
    },
  },
  {
    id: 'T1-A3-04',
    area: 'A3',
    title: 'Header Fork button in Chats UI clones active character',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'UiForkSrc', providerId: 'gemini' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'First turn' })

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await page.locator('.chats-sidebar').getByText('UiForkSrc').first().click()
      const forkBtn = page.locator('[data-chats-fork], button').filter({ hasText: /Fork|分叉|克隆/i }).first()
      await forkBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await forkBtn.click()
      await expect.poll(async () => {
        const res = await h.cli('chats', 'list')
        const arr = Array.isArray(res) ? res : res.characters
        return arr.filter((c) => c.forkedFromId === c1.id).length
      }, { timeout: 5_000 }).toBe(1)
    },
  },
  {
    id: 'T1-A3-05',
    area: 'A3',
    title: 'Per-round Fork button clones up to selected round',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'RoundForkSrc', providerId: 'deepseek' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Turn One' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Turn Two' })

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await page.locator('.chats-sidebar').getByText('RoundForkSrc').first().click()
      const perRoundFork = page.locator('[data-round-index="0"] [data-round-fork], .round-card [data-round-fork]').first()
      await perRoundFork.waitFor({ state: 'visible', timeout: 4_000 })
      await perRoundFork.click()

      await expect.poll(async () => {
        const res = await h.cli('chats', 'list')
        const arr = Array.isArray(res) ? res : res.characters
        const clone = arr.find((c) => c.forkedFromId === c1.id)
        return clone ? clone.rounds.length : -1
      }, { timeout: 5_000 }).toBe(1)
    },
  },
  {
    id: 'T1-A3-06',
    area: 'A3',
    title: 'Deleting original character preserves forked clone',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'EphemeralSrc', providerId: 'claude' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Preserved round' })
      const c2 = await h.apiCall(null, 'chats.fork', { id: c1.id, name: 'SurvivorClone' })

      await h.apiCall(null, 'chats.delete', { id: c1.id })
      const clone = await h.apiCall(null, 'chats.get', { id: c2.id })
      assert.equal(clone.id, c2.id)
      assert.equal(clone.rounds.length, 1)
      await h.apiCall(null, 'chats.send', { characterIds: [c2.id], prompt: 'Post-delete prompt' })
      const after = await h.apiCall(null, 'chats.get', { id: c2.id })
      assert.equal(after.rounds.length, 2)
    },
  },

  // =========================================================================
  // A4: Multi-Session Simultaneous Send, Slash Commands, Themes (6 tests)
  // =========================================================================
  {
    id: 'T1-A4-01',
    area: 'A4',
    title: 'Concurrent multi-character chats.send & streaming isolation',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'Gem', providerId: 'gemini' })
      const c2 = await h.apiCall(null, 'chats.create', { name: 'GPT', providerId: 'chatgpt' })
      const c3 = await h.apiCall(null, 'chats.create', { name: 'DS', providerId: 'deepseek' })

      const res = await h.apiCall(null, 'chats.send', {
        characterIds: [c1.id, c2.id, c3.id],
        prompt: 'Compare SQLite vs Postgres',
      })
      assert.ok(res.runId, 'chats.send must return runId')

      const [h1, h2, h3] = await Promise.all([
        h.apiCall(null, 'chats.history', { id: c1.id }),
        h.apiCall(null, 'chats.history', { id: c2.id }),
        h.apiCall(null, 'chats.history', { id: c3.id }),
      ])
      assert.equal(h1.rounds.length, 1)
      assert.equal(h2.rounds.length, 1)
      assert.equal(h3.rounds.length, 1)
      const chars = await Promise.all([
        h.apiCall(null, 'chats.get', { id: c1.id }),
        h.apiCall(null, 'chats.get', { id: c2.id }),
        h.apiCall(null, 'chats.get', { id: c3.id }),
      ])
      assertCharacterInvariant(chars)
    },
  },
  {
    id: 'T1-A4-02',
    area: 'A4',
    title: 'Broadcast grid column toggle & explicit recipients',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'A', providerId: 'gemini' })
      const c2 = await h.apiCall(null, 'chats.create', { name: 'B', providerId: 'chatgpt' })
      const c3 = await h.apiCall(null, 'chats.create', { name: 'C', providerId: 'grok' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id, c2.id, c3.id], prompt: 'Grid check' })

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await page.locator('[data-chats-mode="grid"]').click()
      for (const name of ['A', 'B', 'C']) await page.getByRole('checkbox', { name: `Select ${name}`, exact: true }).check()
      const colBtn = page.locator('[data-chats-grid-cols], #btn-grid-cols').first()
      await colBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await colBtn.click()
      await expect(page.locator('.reply-grid').first()).toBeVisible({ timeout: 4_000 })
      await expect(page.locator('.reply-grid [data-round-status="done"]')).toHaveCount(3)
    },
  },
  {
    id: 'T1-A4-03',
    area: 'A4',
    title: 'chats.stop aborts active streaming generation cleanly',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'SlowGem', providerId: 'gemini' })
      const release = h.mockExt.holdProviderStream('gemini')
      let sendRes
      try {
        const sendPromise = h.rawApiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Long stream' })
        await expect.poll(
          () => h.mockExt.getRecordedRpcs((r) => r.op === 'responseSnapshot').length,
          { timeout: 5_000 },
        ).toBeGreaterThan(0)
        const stopped = await h.apiCall(null, 'chats.stop', { characterId: c1.id })
        const stoppedCount =
          typeof stopped.stopped === 'number'
            ? stopped.stopped
            : (stopped.stoppedCharacterIds?.length ?? stopped.stoppedRunIds?.length ?? 0)
        assert.ok(stoppedCount >= 1, `chats.stop must abort >= 1 active run, got: ${JSON.stringify(stopped)}`)
        release()
        sendRes = await sendPromise
      } finally {
        release()
      }
      const firstResult = sendRes?.data?.results?.[0]
      assert.ok(
        sendRes?.ok === false || firstResult?.aborted === true || firstResult?.ok === false,
        `Aborted chats.send must reflect abort/incomplete status: ${JSON.stringify(sendRes)}`,
      )
      const histAfterStop = await h.apiCall(null, 'chats.history', { id: c1.id })
      const abortedRound = histAfterStop.rounds.find((r) => r.prompt === 'Long stream')
      assert.ok(abortedRound, 'Interrupted round must be present in chats.history')
      assert.notEqual(abortedRound.status, 'done', `Aborted round must not complete as done: ${JSON.stringify(abortedRound)}`)

      // Subsequent send still succeeds
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id], prompt: 'Recovery prompt' })
      const ch = await h.apiCall(null, 'chats.get', { id: c1.id })
      const recRound = ch.rounds.find((r) => r.prompt === 'Recovery prompt')
      assert.ok(recRound && recRound.status === 'done')
    },
  },
  {
    id: 'T1-A4-04',
    area: 'A4',
    title: 'All 15 slash commands available & functional in Chats composer',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'SlashChar', providerId: 'chatgpt' })
      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      const input = page.locator('.chats-composer textarea, #prompt-input').first()
      await input.waitFor({ state: 'visible', timeout: 4_000 })
      await input.fill('/')
      const palette = page.locator('.slash-palette, [data-chats-slash-palette]').first()
      await palette.waitFor({ state: 'visible', timeout: 4_000 })
      const text = await palette.textContent()
      for (const cmd of EXPECTED_SLASH_COMMANDS) {
        assert.ok(text.includes(cmd), `Slash palette missing command ${cmd}`)
      }
      await input.fill('/translate Hello world')
      await input.press('Enter')
      await expect.poll(
        () => h.mockExt.getRecordedRpcs((r) => r.op === 'injectAndSubmit' && String(r.params?.params?.prompt || '').includes('Hello world')).length,
        { timeout: 5_000 },
      ).toBeGreaterThan(0)
      const submittedPrompt = h.mockExt.getRecordedRpcs((r) => r.op === 'injectAndSubmit').at(-1).params.params.prompt
      assert.ok(submittedPrompt.length > '/translate Hello world'.length, '/translate must expand prompt prefix')
      assert.ok(c1.id)
    },
  },
  {
    id: 'T1-A4-05',
    area: 'A4',
    title: 'Rich Markdown rendering, Reader Modal, Copy All & Dark/Light themes',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      h.mockExt.setReplyFactory(async () => ({
        text: '# Heading\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```ts\nexport const x = 1\n```\n',
      }))
      const c1 = await h.apiCall(null, 'chats.create', { name: 'MdChar', providerId: 'gemini' })
      const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      const imgAtt = await h.apiCall(null, 'chats.attachment-upload', {
        name: 'preview.png',
        dataBase64: pngBase64,
      })
      await h.apiCall(null, 'chats.send', {
        characterIds: [c1.id],
        prompt: 'Render markdown',
        attachments: [imgAtt.id],
      })

      const { page } = await h.launchWeb()
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
      await page.evaluate(() => {
        window.__copiedTexts = []
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          const orig = navigator.clipboard.writeText.bind(navigator.clipboard)
          navigator.clipboard.writeText = async (txt) => {
            window.__copiedTexts.push(String(txt))
            try {
              await orig(txt)
            } catch {}
          }
        }
      })
      await h.openNavView(page, 'chats')
      await expect(page.locator('.chats-view table, .reply-card table').first()).toBeVisible({ timeout: 4_000 })
      await expect(page.locator('.chats-view pre code, .reply-card pre code').first()).toBeVisible({ timeout: 4_000 })

      // 1. Code copy button
      const codeCopyBtn = page.locator('.chats-view pre button, .reply-card .code-copy-btn, [data-copy-code]').first()
      await codeCopyBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await codeCopyBtn.click()

      // 2. Reader Modal open & Esc close
      const expandBtn = page.locator('[data-chats-expand], [data-reader-open], .reply-card button[aria-label*="Expand" i], .reply-card button[aria-label*="全屏"], .reply-card button').filter({ hasText: /Expand|Reader|全屏|阅读|放大/i }).first()
      await expandBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await expandBtn.click()
      const readerModal = page.locator('.reader-modal, [data-chats-reader-modal], [role="dialog"]').first()
      await expect(readerModal).toBeVisible({ timeout: 4_000 })
      await expect(readerModal.getByText('Heading')).toBeVisible({ timeout: 4_000 })
      await page.keyboard.press('Escape')
      await expect(readerModal).toBeHidden({ timeout: 4_000 })

      // 3. Image Lightbox open & Esc close
      const thumb = page.locator('.chats-view img[src*="preview"], .reply-card img, [data-chats-image-preview]').first()
      await thumb.waitFor({ state: 'visible', timeout: 4_000 })
      await thumb.click()
      const lightbox = page.locator('.lightbox-modal, [data-chats-lightbox], [role="dialog"]:has(img)').first()
      await expect(lightbox).toBeVisible({ timeout: 4_000 })
      await page.keyboard.press('Escape')
      await expect(lightbox).toBeHidden({ timeout: 4_000 })

      // 4. Copy All button
      const copyAllBtn = page.locator('[data-chats-copy-all], #btn-copy-all, button').filter({ hasText: /Copy All|复制全部/i }).first()
      await copyAllBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await copyAllBtn.click()
      const copiedList = await page.evaluate(() => window.__copiedTexts || [])
      assert.ok(copiedList.some((t) => t.includes('Heading') || t.includes('export const x = 1')), 'Copy All must copy combined Markdown')

      // 5. Dark/Light theme toggle
      const themeBtn = page.locator('[data-chats-theme-toggle], #btn-theme').first()
      await themeBtn.waitFor({ state: 'visible', timeout: 4_000 })
      const beforeTheme = await page.locator('.chats-view, #app').first().getAttribute('data-theme')
      await themeBtn.click()
      const afterTheme = await page.locator('.chats-view, #app').first().getAttribute('data-theme')
      assert.notEqual(afterTheme, beforeTheme)
    },
  },
  {
    id: 'T1-A4-06',
    area: 'A4',
    title: 'Focus mode switch & Zero Group Chat invariant in Chats',
    surfaces: ['web', 'cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      await h.apiCall(null, 'chats.create', { name: 'F1', providerId: 'gemini' })
      await h.apiCall(null, 'chats.create', { name: 'F2', providerId: 'claude' })

      const cmds = await h.cli('api', 'list', '--prefix', 'chats.')
      const list = Array.isArray(cmds) ? cmds : cmds.commands || []
      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await assertNoGroupChatInChats(page, list)

      const focusBtn = page.locator('[data-chats-mode="focus"], #btn-mode-focus, button').filter({ hasText: /^Focus|单聊|专注$/i }).first()
      await focusBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await focusBtn.click()
      await expect(page.locator('.focus-bar, [data-chats-focus-bar]').first()).toBeVisible({ timeout: 4_000 })
    },
  },

  // =========================================================================
  // A5: Models, Tools, Chrome History & 24-MIME Attachments (6 tests)
  // =========================================================================
  {
    id: 'T1-A5-01',
    area: 'A5',
    title: 'List & switch model (chats.models, chats.model-set)',
    surfaces: ['cli', 'web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'ModelChar', providerId: 'chatgpt' })
      const models = await h.apiCall(null, 'chats.models', { characterId: c1.id, refresh: true })
      const modelList = Array.isArray(models) ? models : models.models
      assert.ok(modelList.some((m) => m.id === 'o3' || m.name === 'o3'))

      const setRes = await h.apiCall(null, 'chats.model-set', { characterId: c1.id, model: 'o3' })
      assert.equal(setRes.currentModel ?? setRes.model, 'o3')
      const got = await h.apiCall(null, 'chats.get', { id: c1.id })
      assert.equal(got.model, 'o3')

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await expect(page.locator('.chats-view').getByText('o3').first()).toBeVisible({ timeout: 4_000 })
    },
  },
  {
    id: 'T1-A5-02',
    area: 'A5',
    title: 'Toggle Web AI tools (chats.tool-toggle)',
    surfaces: ['cli', 'web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'ToolChar', providerId: 'chatgpt' })
      const t1 = await h.apiCall(null, 'chats.tool-toggle', { characterId: c1.id, tool: 'think', enabled: true })
      assert.ok((t1.activeTools || t1.tools.filter((t) => t.active).map((t) => t.id)).includes('think'))

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await page.locator('.chats-sidebar').getByText('ToolChar').first().click()
      const focusBtn = page.locator('[data-chats-mode="focus"], #btn-mode-focus, button').filter({ hasText: /^Focus|单聊|专注$/i }).first()
      if (await focusBtn.count()) {
        await focusBtn.click()
      }

      const thinkPill = page.locator('.chats-view [data-tool-id="think"], .chats-view [data-chats-tool="think"], .chats-view button').filter({ hasText: /think|深度思考/i }).first()
      await thinkPill.waitFor({ state: 'visible', timeout: 4_000 })
      const thinkPressed =
        (await thinkPill.getAttribute('aria-pressed')) === 'true' ||
        (await thinkPill.getAttribute('data-active')) === 'true' ||
        /\bactive\b/.test(String(await thinkPill.getAttribute('class')))
      assert.equal(thinkPressed, true, 'think tool pill must show active state in Chats UI')

      const searchPill = page.locator('.chats-view [data-tool-id="web_search"], .chats-view [data-chats-tool="web_search"], .chats-view button').filter({ hasText: /web_search|联网搜索/i }).first()
      await searchPill.waitFor({ state: 'visible', timeout: 4_000 })
      await searchPill.click()

      await expect.poll(async () => {
        const ch = await h.apiCall(null, 'chats.get', { id: c1.id })
        return ch.tools.includes('think') && ch.tools.includes('web_search')
      }, { timeout: 5_000 }).toBe(true)
    },
  },
  {
    id: 'T1-A5-03',
    area: 'A5',
    title: 'List & import Chrome history into 1:1 ChatCharacter',
    surfaces: ['cli', 'web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const sessions = await h.apiCall(null, 'chats.chrome-sessions', { providerId: 'claude', refresh: true })
      const list = Array.isArray(sessions) ? sessions : (sessions.conversations ?? sessions.sessions)
      assert.ok(Array.isArray(list) && list.length >= 2, 'Expected seeded Chrome sessions for claude')

      const openRes = await h.apiCall(null, 'chats.chrome-open', {
        providerId: 'claude',
        url: list[0].url,
        title: list[0].title,
      })
      const imported = openRes.character ?? openRes
      assertCharacterInvariant([imported])
      assert.equal(imported.sessionUrl, list[0].url)
      assert.ok(imported.rounds.length >= 1, 'Imported Chrome thread must hydrate rounds')

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      const chromeTab = page.locator('[data-chats-sidebar-tab="web"], #tab-web, button').filter({ hasText: /Chrome 会话|Chrome History/i }).first()
      await chromeTab.waitFor({ state: 'visible', timeout: 4_000 })
      await chromeTab.click()
      await expect(page.locator('#panel-web, [data-chats-chrome-list]').first()).toBeVisible({ timeout: 4_000 })
    },
  },
  {
    id: 'T1-A5-04',
    area: 'A5',
    title: 'Stage & send attachments across all 24 MIME types',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'MimeChar', providerId: 'gemini' })
      const uploadedIds = []
      for (const [ext, expectedMime] of EXPECTED_MIME_MAPPINGS) {
        const res = await h.apiCall(null, 'chats.attachment-upload', {
          name: `sample${ext}`,
          dataBase64: Buffer.from(`content-${ext}`).toString('base64'),
        })
        assert.ok(res.id, `Missing attachment id for ${ext}`)
        assert.equal(res.mimeType, expectedMime, `MIME mismatch for ${ext}`)
        uploadedIds.push(res.id)
      }
      await h.apiCall(null, 'chats.send', {
        characterIds: [c1.id],
        prompt: 'Inspect 24 MIME attachments',
        attachments: uploadedIds.slice(0, 4),
      })
      const submits = h.mockExt.getRecordedRpcs((r) => r.op === 'injectAndSubmit')
      assert.equal(submits.at(-1).params.params.files.length, 4)
    },
  },
  {
    id: 'T1-A5-05',
    area: 'A5',
    title: 'Web drag-drop, clipboard paste & attachment removal',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      await h.apiCall(null, 'chats.create', { name: 'DropChar', providerId: 'gemini' })
      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')

      // 1. Drag-drop spec.md via DragEvent + DataTransfer
      await page.evaluate(() => {
        const dt = new DataTransfer()
        dt.items.add(new File(['# Spec\n\nDetails'], 'spec.md', { type: 'text/markdown' }))
        const target = document.querySelector('.chats-view, .chats-composer, main') || document.body
        target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
      })
      const strip = page.locator('.attachment-strip, [data-chats-attachments]').first()
      await expect(strip.getByText('spec.md')).toBeVisible({ timeout: 4_000 })

      // 2. Clipboard paste clip.png via ClipboardEvent
      const input = page.locator('.chats-composer textarea, #prompt-input').first()
      await input.waitFor({ state: 'visible', timeout: 4_000 })
      await input.focus()
      await input.evaluate((el) => {
        const dt = new DataTransfer()
        const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        dt.items.add(new File([bytes], 'clip.png', { type: 'image/png' }))
        const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })
        el.dispatchEvent(ev)
      })
      await expect(strip.getByText('clip.png')).toBeVisible({ timeout: 4_000 })

      // 3. Remove spec.md pill before sending
      const mdPill = strip.locator('.attachment-pill, [data-attachment-name], .att-chip, span, div').filter({ hasText: 'spec.md' }).first()
      const removeBtn = mdPill.locator('[data-remove-attachment], button[aria-label*="Remove" i], button[aria-label*="移除"], button').first()
      await removeBtn.waitFor({ state: 'visible', timeout: 4_000 })
      await removeBtn.click()
      await expect(strip.getByText('spec.md')).toHaveCount(0, { timeout: 4_000 })
      await expect(strip.getByText('clip.png')).toBeVisible({ timeout: 4_000 })

      // 4. Send and verify only clip.png is delivered
      await input.fill('Deliver pasted PNG only')
      await input.press('Enter')
      await expect.poll(
        () => h.mockExt.getRecordedRpcs((r) => r.op === 'injectAndSubmit').length,
        { timeout: 5_000 },
      ).toBeGreaterThan(0)
      const files = h.mockExt.getRecordedRpcs((r) => r.op === 'injectAndSubmit').at(-1).params.params.files
      assert.equal(files.length, 1)
      assert.equal(files[0].name, 'clip.png')
    },
  },
  {
    id: 'T1-A5-06',
    area: 'A5',
    title: 'Cmd/Ctrl+K search across local characters & Chrome sessions',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      await h.apiCall(null, 'chats.create', { name: 'AlphaSearch', providerId: 'gemini' })
      await h.apiCall(null, 'chats.create', { name: 'BetaOther', providerId: 'chatgpt' })
      await h.apiCall(null, 'chats.create', { name: 'GammaThird', providerId: 'grok' })

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await page.keyboard.press(`${MOD_KEY}+k`)
      const searchInput = page.locator('#sidebar-search, [data-chats-search]').first()
      await searchInput.waitFor({ state: 'visible', timeout: 4_000 })
      await searchInput.fill('AlphaSearch')
      await expect(page.locator('.chats-sidebar').getByText('AlphaSearch')).toBeVisible({ timeout: 4_000 })
      await expect(page.locator('.chats-sidebar').getByText('BetaOther')).toHaveCount(0)
    },
  },

  // =========================================================================
  // A6: Dot & Grok Decoupling from Bots into Chats Subpage (6 tests)
  // =========================================================================
  {
    id: 'T1-A6-01',
    area: 'A6',
    title: 'Bots (MessageView) excludes all Dot & Grok rows & management UI',
    surfaces: ['web', 'electron'],
    fn: async (h) => {
      await h.start({ withExt: false, withBots: true, web: true })
      await h.core.create('CoderOne', 'employee')
      await h.cli('bot', 'sync')
      await h.cli('bot', 'connect', '--provider', 'dots', '--native-id', 'dot-profile-one')
      await h.cli('bot', 'connect', '--provider', 'grok', '--native-id', 'grok-one')

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'messages')
      await assertNoDotGrokInBots(page)
      assert.equal(await page.locator('.message-view .native-bot-manager').count(), 0)
      await h.browser.close()
      h.browser = null

      const { page: ePage, assertHidden } = await h.launchElectron()
      await h.openNavView(ePage, 'messages')
      await assertNoDotGrokInBots(ePage)
      await assertHidden()
    },
  },
  {
    id: 'T1-A6-02',
    area: 'A6',
    title: 'Chats hosts Web AI | Dot & Grok segmented subpage switcher',
    surfaces: ['web', 'electron'],
    fn: async (h) => {
      await h.start({ withExt: true, withBots: true, web: true })
      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await h.switchChatsSubpage(page, 'dot-grok')
      await expect(page.locator('.chats-dot-grok-subpage, .native-bot-manager, [data-chats-subpage-panel="dot-grok"]').first()).toBeVisible({ timeout: 4_000 })
      await h.switchChatsSubpage(page, 'web')
      await expect(page.locator('.chats-web-subpage, [data-chats-subpage-panel="web"]').first()).toBeVisible({ timeout: 4_000 })
    },
  },
  {
    id: 'T1-A6-03',
    area: 'A6',
    title: 'Send & receive in Dot & Grok subpage via direct.send / bot.*',
    surfaces: ['web', 'cli'],
    fn: async (h) => {
      await h.start({ withExt: false, withBots: true, web: true })
      await h.cli('bot', 'sync')
      const connected = await h.cli('bot', 'connect', '--provider', 'dots', '--native-id', 'dot-profile-one')
      const sent = await h.cli('direct', 'send', '--employee', connected.id, '--text', 'Hello decoupled Dot')
      assert.ok(sent)
      assert.ok(h.mockBots.getCalls('send').length >= 1)

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await h.switchChatsSubpage(page, 'dot-grok')
      await expect(page.locator('.chats-view').getByText('Primary Dot').first()).toBeVisible({ timeout: 4_000 })
    },
  },
  {
    id: 'T1-A6-04',
    area: 'A6',
    title: 'Native Bot management (catalog, native-create, configure, native-delete) inside Chats',
    surfaces: ['web', 'cli'],
    fn: async (h) => {
      await h.start({ withExt: false, withBots: true, web: true })
      const cat = await h.cli('bot', 'catalog')
      assert.ok(cat.items.length >= 5)
      const created = await h.cli('bot', 'native-create', '--provider', 'grok', '--name', 'ChatsGrok', '--description', 'Test')
      assert.equal(created.name, 'ChatsGrok')
      const prof = await h.cli('bot', 'profile', '--provider', 'grok', '--native-id', created.nativeId)
      await h.cli('bot', 'configure', '--provider', 'grok', '--native-id', created.nativeId, '--expected-version', String(prof.version), '--patch', JSON.stringify({ name: 'ChatsGrok2' }))
      const prof2 = await h.cli('bot', 'profile', '--provider', 'grok', '--native-id', created.nativeId)
      await h.cli('bot', 'native-delete', '--provider', 'grok', '--native-id', created.nativeId, '--expected-version', String(prof2.version), '--confirm-native-id', created.nativeId)

      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await h.switchChatsSubpage(page, 'dot-grok')
      await expect(page.locator('.native-bot-manager, [data-native-id="grok-one"]').first()).toBeVisible({ timeout: 4_000 })
    },
  },
  {
    id: 'T1-A6-05',
    area: 'A6',
    title: 'bot.sync & bot.access employee delegation preserved after decoupling',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: false, withBots: true })
      const emp = await h.core.create('DelegatedEmp', 'employee')
      const empToken = await h.core.token(emp.id)
      await h.cli('bot', 'sync')
      const dot = await h.cli('bot', 'connect', '--provider', 'dots', '--native-id', 'dot-profile-one')
      const acl = await h.cli('bot', 'access', '--id', dot.id)
      await h.cli('bot', 'access', '--id', dot.id, '--employee-ids', JSON.stringify([emp.id]), '--expected-revision', String(acl.revision))
      const empList = await h.cliAs(empToken, 'bot', 'list')
      assert.ok(empList.some((b) => b.id === dot.id))
      await h.cliAs(empToken, 'direct', 'send', '--employee', dot.id, '--text', 'Delegate task')
    },
  },
  {
    id: 'T1-A6-06',
    area: 'A6',
    title: 'messenger.directory outsource filter backward compatibility',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: false, withBots: true })
      await h.cli('bot', 'sync')
      const dot = await h.cli('bot', 'connect', '--provider', 'dots', '--native-id', 'dot-profile-one')
      const outDir = await h.cli('messenger', 'directory', '--type', 'outsource')
      assert.ok(outDir.entries.some((e) => e.key.includes(dot.id)))
    },
  },

  // =========================================================================
  // A7: Full CLI Parity & Secretary Supremacy (6 tests)
  // =========================================================================
  {
    id: 'T1-A7-01',
    area: 'A7',
    title: 'Every chats.* command works via bin/agents & agents api call',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const cmds = await h.cli('api', 'list', '--prefix', 'chats.')
      const list = Array.isArray(cmds) ? cmds : cmds.commands || []
      const names = new Set(list.map((c) => c.name))
      for (const req of [
        'chats.status',
        'chats.sync',
        'chats.providers',
        'chats.list',
        'chats.get',
        'chats.create',
        'chats.update',
        'chats.delete',
        'chats.new-chat',
        'chats.fork',
        'chats.send',
        'chats.stop',
        'chats.history',
        'chats.models',
        'chats.model-set',
        'chats.tool-toggle',
        'chats.chrome-sessions',
        'chats.chrome-open',
        'chats.attachment-upload',
      ]) {
        assert.ok(names.has(req), `Missing registered command ${req}`)
      }
      await h.cli('chats', 'status')
      await h.cli('chats', 'providers')
      await h.cli('chats', 'list')
      await h.apiCall(null, 'chats.status', {})
    },
  },
  {
    id: 'T1-A7-02',
    area: 'A7',
    title: 'Secretary chats.* full parity with Operator',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true })
      const { tokens } = await h.createRoles()
      const ts = tokens.secretary

      await h.apiCall(ts, 'chats.status', {})
      await h.apiCall(ts, 'chats.sync', {})
      const c1 = await h.apiCall(ts, 'chats.create', { name: 'SecChar', providerId: 'gemini' })
      await h.apiCall(ts, 'chats.update', { id: c1.id, name: 'SecChar2' })
      await h.apiCall(ts, 'chats.model-set', { characterId: c1.id, model: 'gemini-2.5-pro' })
      await h.apiCall(ts, 'chats.tool-toggle', { characterId: c1.id, tool: 'deep_research', enabled: true })
      const att = await h.apiCall(ts, 'chats.attachment-upload', {
        name: 'sec.md',
        dataBase64: Buffer.from('# Sec').toString('base64'),
      })
      await h.apiCall(ts, 'chats.send', { characterIds: [c1.id], prompt: 'Sec prompt', attachments: [att.id] })
      const fork = await h.apiCall(ts, 'chats.fork', { id: c1.id, name: 'SecFork' })
      await h.apiCall(ts, 'chats.chrome-sessions', { providerId: 'claude', refresh: true })
      await h.apiCall(ts, 'chats.delete', { id: fork.id })
      await h.apiCall(ts, 'chats.delete', { id: c1.id })
    },
  },
  {
    id: 'T1-A7-03',
    area: 'A7',
    title: 'Secretary supremacy across settings.*, view.*, library.*, bot.*, host.*, channel.*, chat.*',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: false, withBots: true })
      const { employee, tokens, group } = await h.createRoles({ withGroup: true })
      const ts = tokens.secretary
      const ch = await h.cli(
        'channel',
        'create',
        '--name',
        'SecChan',
        '--engine',
        JSON.stringify({ kind: 'external', location: 'local', name: 'rss-feed' }),
      )

      await h.apiCall(ts, 'settings.set', { viewAppearance: { chats: { theme: 'space', themeColor: '#334155' } } })
      await h.apiCall(ts, 'view.select', { id: 'chats' })
      await h.apiCall(ts, 'library.overview', {})
      await h.apiCall(ts, 'library.search', { query: 'test' })
      await h.apiCall(ts, 'bot.sync', {})
      await h.apiCall(ts, 'host.list', {})
      await h.apiCall(ts, 'channel.access', { id: ch.id, employeeIds: [employee.id] })
      await h.apiCall(ts, 'chat.update', { id: group.id, name: 'Sec Renamed Group' })
      await h.apiCall(ts, 'direct.send', { employee: employee.id, text: 'Secretary direct directive' })
    },
  },
  {
    id: 'T1-A7-04',
    area: 'A7',
    title: 'Secretary api.list & api.describe reflect full parity + chats.*',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: false })
      const { tokens } = await h.createRoles()
      const ts = tokens.secretary
      const list = await h.cliAs(ts, 'api', 'list', '--prefix', 'chats.')
      const cmds = Array.isArray(list) ? list : list.commands || []
      assert.ok(cmds.some((c) => c.name === 'chats.fork'))
      const desc = await h.cliAs(ts, 'api', 'describe', 'chats.fork')
      assert.equal(desc.name, 'chats.fork')
      assert.ok(desc.inputSchema)
    },
  },
  {
    id: 'T1-A7-05',
    area: 'A7',
    title: 'Governor appointment & demotion by Secretary (card.create, card.management-role, card.remove)',
    surfaces: ['cli'],
    fn: async (h) => {
      await h.start({ withExt: false })
      const { tokens } = await h.createRoles()
      const ts = tokens.secretary
      const gov = await h.cliAs(ts, 'card', 'create', '--title', 'SecGov', '--management-role', 'governor', '--engine', 'codex', '--model', 'gpt-6-luna', '--effort', 'low')
      assert.equal(gov.managementRole, 'governor')
      await h.cliAs(ts, 'card', 'management-role', gov.id, 'manager')
      await h.cliAs(ts, 'card', 'management-role', gov.id, 'governor')
      await h.cliAs(ts, 'card', 'remove', gov.id)
    },
  },
  {
    id: 'T1-A7-06',
    area: 'A7',
    title: 'test/coverage-test.mjs & test/secretary-api-parity-test.mjs parity audit',
    surfaces: ['cli'],
    fn: async () => {
      const cov = await execFileAsync(process.execPath, [path.join(REPO_ROOT, 'test/coverage-test.mjs')], {
        cwd: REPO_ROOT,
        timeout: 20_000,
      })
      assert.ok(cov.stdout.includes('PASS'))
      const parity = await execFileAsync(process.execPath, [path.join(REPO_ROOT, 'test/secretary-api-parity-test.mjs')], {
        cwd: REPO_ROOT,
        timeout: 20_000,
      })
      assert.ok(parity.stdout.includes('PASS'))
    },
  },

  // =========================================================================
  // A8: Hidden Electron & Headless Web UI Parity (6 tests)
  // =========================================================================
  {
    id: 'T1-A8-01',
    area: 'A8',
    title: 'Hidden Electron launch creates zero visible windows',
    surfaces: ['electron'],
    fn: async (h) => {
      await h.start({ withExt: false })
      const { page, assertHidden } = await h.launchElectron()
      await assertHidden()
      await assertTopNavChatsLeftmost(page)
      await assertHidden()
      assert.deepEqual(h.pageErrors, [])
    },
  },
  {
    id: 'T1-A8-02',
    area: 'A8',
    title: 'Web UI token authentication & HttpOnly session parity',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: false, web: true })
      const { page } = await h.launchWeb()
      await assertTopNavChatsLeftmost(page)
      assert.deepEqual(h.pageErrors, [])
      assert.deepEqual(h.failedRequests, [])
    },
  },
  {
    id: 'T1-A8-03',
    area: 'A8',
    title: 'Electron IPC vs Web HTTP/WS Chats feature parity',
    surfaces: ['web', 'electron'],
    fn: async (h) => {
      await h.start({ withExt: true, strictExt: true, web: true })
      const c1 = await h.apiCall(null, 'chats.create', { name: 'ParityA', providerId: 'gemini' })
      const c2 = await h.apiCall(null, 'chats.create', { name: 'ParityB', providerId: 'chatgpt' })
      await h.apiCall(null, 'chats.send', { characterIds: [c1.id, c2.id], prompt: 'Parity check' })

      const { page: webPage } = await h.launchWeb()
      await h.openNavView(webPage, 'chats')
      await assertZeroIframes(webPage, 'Web Chats')
      await expect(webPage.locator('.chats-sidebar').getByText('ParityA')).toBeVisible({ timeout: 4_000 })
      await h.browser.close()
      h.browser = null

      const { page: elecPage, assertHidden } = await h.launchElectron()
      await h.openNavView(elecPage, 'chats')
      await assertZeroIframes(elecPage, 'Electron Chats')
      await expect(elecPage.locator('.chats-sidebar').getByText('ParityA')).toBeVisible({ timeout: 4_000 })
      await assertHidden()
    },
  },
  {
    id: 'T1-A8-04',
    area: 'A8',
    title: 'Background launch AEXUS_BOT_BACKGROUND_START=1 initializes hidden',
    surfaces: ['electron'],
    fn: async (h) => {
      await h.start({ withExt: false })
      const { app, page, assertHidden } = await h.launchElectron({
        extraEnv: { AEXUS_BOT_BACKGROUND_START: '1' },
      })
      await assertHiddenElectron(app, 'Background start must keep BrowserWindow hidden')
      await assertTopNavChatsLeftmost(page)
      await assertHidden()
    },
  },
  {
    id: 'T1-A8-05',
    area: 'A8',
    title: 'Web client multi-tab navigation isolation & reload persistence',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: false, web: true })
      const { page: tabA, openNewTab } = await h.launchWeb()
      const tabB = await openNewTab()
      await h.openNavView(tabA, 'chats')
      await h.openNavView(tabB, 'news')
      await tabA.reload({ waitUntil: 'domcontentloaded' })
      await tabA.locator('.company-navigation').waitFor({ state: 'visible', timeout: 5_000 })
      await expect(tabA.locator('.company-navigation [data-view-id="chats"]')).toHaveAttribute('aria-pressed', 'true', { timeout: 4_000 })
      await expect(tabB.locator('.company-navigation [data-view-id="news"]')).toHaveAttribute('aria-pressed', 'true', { timeout: 4_000 })
    },
  },
  {
    id: 'T1-A8-06',
    area: 'A8',
    title: 'Zero pageerror, zero failed network assets, zero clipped nav controls',
    surfaces: ['web'],
    fn: async (h) => {
      await h.start({ withExt: true, withBots: true, web: true })
      const { page } = await h.launchWeb()
      await h.openNavView(page, 'chats')
      await h.switchChatsSubpage(page, 'dot-grok')
      await h.switchChatsSubpage(page, 'web')
      await h.openNavView(page, 'messages')
      await h.openNavView(page, 'news')
      await h.openSettingsLibrary(page, 'overview')
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
      assert.equal(overflow, false, 'Page should not horizontally overflow')
      assert.deepEqual(h.pageErrors, [])
      assert.deepEqual(h.failedRequests, [])
    },
  },
]

export async function run(options = {}) {
  return runTierSuite('tier1', tests, options)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runStandaloneTier('tier1', tests, 'tier1-units.mjs')
}
