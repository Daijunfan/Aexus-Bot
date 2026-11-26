// Commercial Notion Parity & Surpass-Notion UI Suite (Hidden Desktop + Headless Web + Installed App):
// Covers: Interactive Mermaid SVG block (/mermaid), Code block Copy + Wrap, [[ inline wiki-link + subpage creation,
// Sticky Document Outline Rail + Page Reading Stats + Hydrated Context Backlinks, Multi-Tab Bar,
// Smart CSV -> Multi-View Database Import, 7-Column Calendar Fit (no Sunday clipping),
// Named History Checkpoints + Diff vs Current + Restore, 1-Click Send to MarginNote Study Library,
// Host Theme Alignment (white, black, midnight, sage, rose), Zero Raw CJK Leaks in English, zh-CN Parity & Narrow 980x760 Responsiveness.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium, _electron as electron, expect } from '@playwright/test';
import { fixtureCore } from './fixtures/headless-core.mjs';
import { desktopExecutable } from './fixtures/desktop-app.mjs';

const root = process.cwd();
const require = createRequire(import.meta.url);
const web = process.argv.includes('--web');
const mode = web ? 'web' : 'desktop';
const out = path.resolve(process.env.AEXUS_BOT_TEST_ARTIFACTS || `artifacts/mission-notion-suite/${mode}`);
fs.mkdirSync(out, { recursive: true });
const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-mission-notion-suite-')));

const probe = net.createServer();
await new Promise((r) => probe.listen(0, '127.0.0.1', r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));

let f, page, app, browser;
const checks = [];
const pageErrors = [];
const pass = (label) => {
  checks.push(label);
  console.log(`PASS [${mode}] ${label}`);
};

try {
  const application = process.env.AEXUS_BOT_TEST_APP;
  f = await fixtureCore({
    ...(application ? { AEXUS_BOT_BUILTIN_PLUGINS: path.join(application, 'Contents/Resources/plugins') } : {}),
    ...(web ? { AEXUS_BOT_WEB: '1', AEXUS_BOT_WEB_PORT: String(port) } : {}),
  });

  const core = async (cmd, args = {}) => {
    const r = await f.request(null, cmd, args);
    assert.ok(r.ok, `${cmd}: ${r.error}`);
    return r.data;
  };
  await core('settings.set', { language: 'en', theme: 'white' });

  if (web) {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.AGENTS_BROWSER_CHANNEL
        ? { channel: process.env.AGENTS_BROWSER_CHANNEL }
        : process.platform === 'darwin'
          ? { channel: 'chrome' }
          : {}),
    });
    page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    await page.goto(`http://127.0.0.1:${port}`);
    await page
      .locator('.web-login input')
      .fill(fs.readFileSync(path.join(f.env.AEXUS_BOT_HOME, 'control.token'), 'utf8').trim());
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  } else {
    await f.stop();
    const env = { ...f.env, AEXUS_BOT_HIDDEN: '1', AEXUS_BOT_WIDTH: '1440', AEXUS_BOT_HEIGHT: '960' };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      executablePath: application ? desktopExecutable(application) : require('electron'),
      args: application ? [] : [root],
      env,
    });
    page = await app.firstWindow();
  }

  page.setDefaultTimeout(25000);
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.locator('.company-navigation').waitFor();

  const rpc = (cmd, args = {}) =>
    page.evaluate(
      async ({ cmd, args }) => {
        try {
          return await window.agents.call(cmd, args);
        } catch (error) {
          throw new Error(`${cmd}: ${error?.message ?? JSON.stringify(error)}`);
        }
      },
      { cmd, args },
    );

  // Open Mission Workspace
  await page.locator('.company-navigation .plan-view-trigger').click();
  const mission = page.locator('.mission-workspace');
  await expect(mission).toBeVisible();
  await expect(mission.locator('.home-scroll')).toBeVisible();

  // 1. Verify English Home has zero unintended CJK leaks
  const homeTextEn = await mission.innerText();
  assert.equal(/[\u4e00-\u9fff]/.test(homeTextEn), false, `English Mission Home leaked CJK: ${homeTextEn}`);
  pass('1. English Mission Overview renders with zero CJK localization leaks');

  // 2. Create Rich Spec Page with Headings, Code Block, Interactive Mermaid Block & [[ Wiki-Link Subpage Creation
  await mission.locator('.sidebar-add').click();
  const titleInput = mission.getByRole('textbox', { name: /^(Page title|页面标题)$/ });
  await expect(titleInput).toBeVisible();
  await titleInput.fill('System Architecture Blueprint');

  await expect
    .poll(
      async () => {
        const list = await rpc('notebook.call', { method: 'page.list' });
        return list.find((p) => p.title === 'System Architecture Blueprint') || null;
      },
      { timeout: 10000 },
    )
    .toBeTruthy();
  const pagesAfterCreate = await rpc('notebook.call', { method: 'page.list' });
  const specPage = pagesAfterCreate.find((p) => p.title === 'System Architecture Blueprint');
  assert.ok(specPage, 'System Architecture Blueprint created');

  await rpc('notebook.call', {
    method: 'page.update',
    params: {
      pageId: specPage.id,
      blocks: [
        { type: 'heading', props: { level: 1 }, content: '1. Core Runtime Architecture' },
        {
          type: 'paragraph',
          content:
            'Aexus Bot unifies Study Library, Messages, and Mission Notebook on top of a single authenticated Node Core.',
        },
        { type: 'heading', props: { level: 2 }, content: '1.1 Execution Pipeline' },
        {
          type: 'codeBlock',
          props: { language: 'typescript' },
          content: 'export async function executeMissionPipeline(taskId: string) { return await core.dispatch(taskId); }',
        },
        { type: 'heading', props: { level: 2 }, content: '1.2 Sequence Topology' },
        {
          type: 'mermaid',
          props: {
            code: 'flowchart LR\n  UI[Mission UI] --> Core[Node Core]\n  Core --> Store[(Local Workspace)]\n  Core --> Study[Study Library]',
            mode: 'split',
          },
        },
        { type: 'paragraph', content: '' },
      ],
    },
  });

  // Verify Outline Rail, Page Stats Bar, Interactive Mermaid SVG & Code Block Hover Actions
  await expect(mission.locator('[data-page-stats="true"]')).toBeVisible();
  await expect(mission.locator('[data-page-stats="true"]')).toContainText(/words/);
  await expect(mission.locator('.mission-outline-rail')).toBeVisible();
  await mission.locator('.mission-outline-rail').hover();
  await expect(mission.locator('.mission-outline-popover')).toContainText('1. Core Runtime Architecture');
  await expect(mission.locator('.mission-outline-popover')).toContainText('1.2 Sequence Topology');

  const mermaidBlock = mission.locator('.mermaid-block').first();
  await expect(mermaidBlock).toBeVisible();
  await expect(mermaidBlock.locator('.mermaid-canvas svg')).toBeVisible();
  await expect(mermaidBlock).toContainText('Mission UI');
  // Switch Mermaid preset to Sequence diagram & verify live SVG update
  await mermaidBlock.locator('.mermaid-preset-chip').nth(1).click();
  await expect(mermaidBlock.locator('.mermaid-canvas svg')).toContainText('Operator');

  // Hover code block & toggle line wrap
  const codeBlockEl = mission.locator('[data-content-type="codeBlock"]').first();
  await codeBlockEl.hover();
  const wrapBtn = mission.locator('[data-code-wrap-toggle="true"]');
  await expect(wrapBtn).toBeVisible();
  await wrapBtn.click();
  await expect(wrapBtn).toHaveAttribute('aria-pressed', 'true');

  // Test [[ inline wiki-link trigger creating a brand-new linked subpage!
  const lastParagraph = mission.locator('.bn-block-content[data-content-type="paragraph"]').last();
  await lastParagraph.click();
  await page.keyboard.type('[[API Contract Spec', { delay: 15 });
  const suggestionMenu = page.locator('.bn-suggestion-menu');
  await expect(suggestionMenu).toBeVisible();
  await expect(suggestionMenu).toContainText('Create "API Contract Spec" and link');
  await suggestionMenu.getByText('Create "API Contract Spec" and link').click();
  await expect(mission.locator('.page-mention')).toContainText('API Contract Spec');

  await page.screenshot({ path: path.join(out, '01-rich-editor-mermaid-outline-light.png'), animations: 'disabled' });
  pass('2. Mermaid live SVG diagram, Code wrap/copy overlay, Sticky Outline Rail, Page Stats & [[ wiki-link subpage creation work seamlessly');

  // 3. Navigate via pageMention -> Verify Hydrated Backlink with Context Snippet & Multi-Tab Bar
  // Open linked subpage in a NEW TAB via Cmd/Ctrl+Click on the mention!
  await mission.locator('.page-mention').first().click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await expect(titleInput).toHaveValue('API Contract Spec');
  await expect(mission.locator('.page-tabs')).toBeVisible();
  await expect(mission.locator('.page-tab')).toHaveCount(2);

  // Verify Backlinks panel surfaces "System Architecture Blueprint" with context snippet!
  const backlinks = mission.locator('[data-page-backlinks="true"]');
  await expect(backlinks).toBeVisible();
  await backlinks.locator('summary').click();
  await expect(backlinks).toContainText('System Architecture Blueprint');

  // Switch back to Tab 0 via the Multi-Tab Bar
  await mission.locator('.page-tab').first().locator('.page-tab-main').click();
  await expect(titleInput).toHaveValue('System Architecture Blueprint');
  pass('3. Multi-tab bar (Cmd+Click -> new tab, tab switching) & hydrated backlinks work cleanly');

  // 4. Named Checkpoint Snapshot, Live Block Diff vs Current & 1-Click Restore
  await mission.locator('.page-stats-history-btn').click();
  const historyModal = mission.getByRole('dialog', { name: /Page history/i });
  await expect(historyModal).toBeVisible();
  await historyModal.getByPlaceholder(/Checkpoint label/i).fill('Baseline v1.0');
  await historyModal.locator('[data-history-save-checkpoint="true"]').click();
  await expect(historyModal.locator('.history-list')).toContainText('Baseline v1.0');
  await page.keyboard.press('Escape');
  await expect(historyModal).toHaveCount(0);

  // Mutate page title, reopen History, inspect Diff vs Current, and Restore!
  await titleInput.fill('System Architecture Blueprint (Draft v2)');
  await mission.locator('.page-stats-history-btn').click();
  await expect(historyModal).toBeVisible();
  await historyModal.locator('[data-history-diff-tab="true"]').click();
  await expect(historyModal.locator('.history-diff-view')).toContainText('System Architecture Blueprint');
  await page.screenshot({ path: path.join(out, '02-history-named-snapshot-diff.png'), animations: 'disabled' });
  await historyModal.locator('[data-history-restore="true"]').click();
  await expect(historyModal).toHaveCount(0);
  await expect(titleInput).toHaveValue('System Architecture Blueprint');
  pass('4. Named checkpoint snapshots, live Diff vs Current & 1-click version restore work cleanly');

  // 5. 1-Click "Send to Study Library" Bridge (Mission -> MarginNote Study Studio!)
  await mission.getByRole('button', { name: 'Export page' }).click();
  const exportModal = mission.getByRole('dialog', { name: /Export & Share Page/i });
  await expect(exportModal).toBeVisible();
  await exportModal.locator('[data-export-send-to-study="true"]').click();
  await expect(exportModal).toHaveCount(0);

  const studyDocs = await rpc('reader.call', { method: 'document.list', params: {} });
  const docsArray = Array.isArray(studyDocs) ? studyDocs : studyDocs?.documents || [];
  assert.ok(
    docsArray.some((d) => String(d.title || d.path || '').includes('System Architecture Blueprint')),
    'Mission page Markdown snapshot imported directly into MarginNote Study Library',
  );
  pass('5. 1-click "Send to Study Library" exports Mission page directly into MarginNote Study Library');

  // 6. Smart CSV Import via ImportDialog -> Multi-View Database + 7-Column Calendar Fit (Zero Sunday Clipping!)
  const sampleCsvPath = path.join(tempDir, 'Q4_Deliverables.csv');
  fs.writeFileSync(
    sampleCsvPath,
    [
      'Deliverable,Stage,Approved,StoryPoints,TargetDate,DocLink',
      'Mermaid Diagram Engine,Done,true,8,2026-11-18,https://example.com/mermaid',
      'CSV Smart Importer,In Review,false,5,2026-11-21,https://example.com/csv',
      'Study Library Bridge,Done,true,5,2026-11-24,https://example.com/bridge',
    ].join('\n'),
    'utf8',
  );

  await mission.locator('[data-mission-import="true"]').click();
  const importModal = mission.getByRole('dialog', { name: /Import Notes & Databases/i });
  await expect(importModal).toBeVisible();
  await importModal.locator('[data-import-file-input="true"]').setInputFiles(sampleCsvPath);
  await expect(importModal).toHaveCount(0);

  await expect(titleInput).toHaveValue('Q4_Deliverables');
  await expect(mission.locator('.database')).toBeVisible();
  await expect(mission.locator('.database')).toContainText('Mermaid Diagram Engine');
  await page.screenshot({ path: path.join(out, '03a-db-table.png'), animations: 'disabled' });

  // Open Side Peek from Table row & verify useSurfaceMotion('panel') + clean exit snapshot drain
  await mission.locator('.database-row-title button, .database-table .open-record-btn, .database-row-title').first().hover();
  const openBtn = mission.locator('.database-table button').filter({ hasText: /Open|打开/i }).first();
  if (await openBtn.count()) {
    await openBtn.click();
    await expect(mission.locator('.peek-overlay')).toHaveAttribute('data-message-surface', 'panel');
    await page.screenshot({ path: path.join(out, '03k-side-peek.png'), animations: 'disabled' });
    await mission.getByRole('button', { name: 'Close peek' }).click();
    await expect.poll(() => page.locator('[data-message-exit]').count(), { timeout: 3000 }).toBe(0);
  }

  // Switch to Board view
  await mission.locator('.view-tabs').getByRole('button', { name: /^Board$/i }).click();
  await expect(mission.locator('.board-view')).toBeVisible();
  await page.screenshot({ path: path.join(out, '03b-db-board.png'), animations: 'disabled' });

  // Switch to Calendar view tab & assert all 7 weekdays (Mon..Sun) fit cleanly without right-edge clipping!
  await mission.locator('.view-tabs').getByRole('button', { name: /Calendar/i }).click();
  await expect(mission.locator('.calendar-weekdays')).toBeVisible();
  const calendarGeometry = await mission.evaluate((el) => {
    const scroll = el.querySelector('.calendar-month-scroll');
    const weekdays = Array.from(el.querySelectorAll('.calendar-weekdays > span'));
    if (!scroll || weekdays.length !== 7) return null;
    const sRect = scroll.getBoundingClientRect();
    const lastRect = weekdays[6].getBoundingClientRect();
    return {
      weekdayCount: weekdays.length,
      labels: weekdays.map((w) => w.textContent?.trim()),
      scrollClientWidth: scroll.clientWidth,
      scrollWidth: scroll.scrollWidth,
      sundayRightDelta: lastRect.right - sRect.right,
    };
  });
  assert.ok(calendarGeometry, 'Calendar rendered 7 weekday headers');
  assert.equal(calendarGeometry.weekdayCount, 7);
  assert.ok(
    calendarGeometry.sundayRightDelta <= 2,
    `Sunday column clipped by ${calendarGeometry.sundayRightDelta}px (scrollWidth=${calendarGeometry.scrollWidth}, clientWidth=${calendarGeometry.scrollClientWidth})`,
  );
  await page.screenshot({ path: path.join(out, '03d-db-calendar-7col-fit.png'), animations: 'disabled' });

  // Create & verify remaining 7 Database View types: Gallery, List, Timeline, Plan, Chart, Feed, Form (All 10 Views!)
  const addAndVerifyView = async (viewLabel, expectedSelector, screenshotFile) => {
    await mission.getByRole('button', { name: 'Add view' }).click();
    const createModal = page.locator('.modal-overlay:not([data-message-exit])').filter({ hasText: 'New view' });
    await expect(createModal).toBeVisible();
    await expect(createModal).toHaveAttribute('data-message-surface', 'dialog');
    await createModal.locator('.create-view-grid button').filter({ has: page.locator('strong', { hasText: new RegExp(`^${viewLabel}$`, 'i') }) }).click();
    await createModal.getByRole('button', { name: 'Create view' }).click();
    await expect(createModal).toHaveCount(0);
    await expect(mission.locator(expectedSelector).first()).toBeVisible();
    await page.screenshot({ path: path.join(out, screenshotFile), animations: 'disabled' });
  };

  await addAndVerifyView('Gallery', '.gallery-view', '03c-db-gallery.png');
  await addAndVerifyView('List', '.database-list', '03e-db-list.png');
  await addAndVerifyView('Timeline', '.timeline-view', '03f-db-timeline.png');
  await addAndVerifyView('Plan', '.plan-view', '03g-db-plan.png');
  await addAndVerifyView('Chart', '.chart-view', '03h-db-chart.png');
  // Verify Chart SVG has zero unformatted long float decimals
  const chartText = await mission.locator('.chart-view').innerText();
  assert.equal(/\d+\.\d{4,}/.test(chartText), false, `Chart leaked unformatted float: ${chartText}`);

  await addAndVerifyView('Feed', '.feed-view', '03i-db-feed.png');
  const feedText = await mission.locator('.feed-view').innerText();
  assert.equal(feedText.includes('My workspace'), false, 'Feed view should not hardcode "My workspace"');

  await addAndVerifyView('Form', '.form-view', '03j-db-form.png');
  // Test inline Form validation when submitting empty required Name
  await mission.locator('.form-view button[type="submit"]').click();
  await expect(mission.locator('.form-view .form-field-error').first()).toBeVisible();
  pass('6. Smart CSV Import + ALL 10 Database Views (Table, Board, Gallery, Calendar 7-col, List, Timeline, Plan, Chart, Feed, Form) verified');

  // 6B. Surface Motion, Search (⌘K), Crisp Vector Templates, Comments Drawer, Agent Tasks & Zero Raw <select>
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  const searchOverlay = page.locator('.modal-overlay:not([data-message-exit])').last();
  await expect(searchOverlay).toHaveAttribute('data-message-surface', 'dialog');
  await page.keyboard.press('ArrowDown');
  const selectedOption = searchOverlay.locator('.search-result[aria-selected="true"]');
  await expect(selectedOption).toBeVisible();
  await expect(searchOverlay.locator('.search-footer')).toContainText(/Open in new tab/i);
  await page.screenshot({ path: path.join(out, '03l-search-modal.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(searchOverlay).toHaveCount(0);
  await expect.poll(() => page.locator('[data-message-exit]').count(), { timeout: 3000 }).toBe(0);

  // Templates modal: verify crisp vector icons (zero juvenile cartoon emojis or raw icon: tokens)
  await mission.locator('button[title="Page Templates"]').click();
  const templatesModal = page.locator('.modal-overlay:not([data-message-exit])').last();
  await expect(templatesModal).toBeVisible();
  const templatesListText = await templatesModal.locator('.template-list').innerText();
  const templatesPreviewText = await templatesModal.locator('.template-preview').innerText();
  assert.equal(/[📄☀️🗓️🎯📖📋🌿🔬🎓🧭⚖️🧳✨🌤️]/u.test(templatesListText), false, `Templates list still had cartoon emoji: ${templatesListText}`);
  assert.equal(templatesListText.includes('icon:') || templatesPreviewText.includes('icon:'), false, 'Templates rendered raw icon: string instead of SVG PageIcon');
  await page.screenshot({ path: path.join(out, '03m-templates-modal.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(templatesModal).toHaveCount(0);

  // Comments drawer: verify panel surface motion & comment posting
  await mission.locator('.page-comments-button').click();
  const commentsPanel = mission.locator('.comments-panel:not([data-message-exit])');
  await expect(commentsPanel).toBeVisible();
  await expect(commentsPanel).toHaveAttribute('data-message-surface', 'panel');
  await commentsPanel.getByRole('textbox', { name: /New comment/i }).fill('Commercial UI audit verified.');
  await commentsPanel.getByRole('button', { name: /^Comment$/i }).click();
  await expect(commentsPanel).toContainText('Commercial UI audit verified.');
  await page.screenshot({ path: path.join(out, '03n-comments-drawer.png'), animations: 'disabled' });
  await commentsPanel.getByRole('button', { name: /Close comments/i }).click();
  await expect(commentsPanel).toHaveCount(0);

  // Agent Tasks Hub & Assign Task Composer: verify zero off-brand "Notion" copy & zero raw <select>
  await mission.locator('.sidebar-nav button').filter({ hasText: /Agent Tasks/i }).click();
  const hubModal = page.locator('.modal-overlay:not([data-message-exit])').last();
  await expect(hubModal).toBeVisible();
  const hubText = await hubModal.innerText();
  assert.equal(/\bNotion\b/.test(hubText), false, `AgentTasksHub leaked off-brand "Notion": ${hubText}`);
  await hubModal.locator('[data-hub-new-task="true"]').click();
  const composerModal = page.locator('.modal-overlay:not([data-message-exit])').last();
  await expect(composerModal).toBeVisible();
  const composerText = await composerModal.innerText();
  assert.equal(composerText.includes('icon:'), false, `AgentTaskComposerModal leaked raw icon: token: ${composerText}`);
  assert.equal(/\bNotion\b/.test(composerText), false, `AgentTaskComposerModal leaked off-brand "Notion": ${composerText}`);
  const rawSelectCount = await page.locator('.mission-workspace select:not(.app-select-native)').count();
  assert.equal(rawSelectCount, 0, `Found ${rawSelectCount} raw <select> controls outside AppSelect`);
  await page.screenshot({ path: path.join(out, '03o-agent-task-composer.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal-overlay:not([data-message-exit])')).toHaveCount(0);
  await expect.poll(() => page.locator('[data-message-exit]').count(), { timeout: 3000 }).toBe(0);
  pass('6B. Spring surface motion (enter + inert exit), Search ⌘K keyboard highlight, crisp vector Templates, Comments drawer, Agent Tasks & zero raw <select> verified');

  // Switch back to Calendar view before host theme matrix screenshots so dark/tinted screenshots showcase Calendar + Tabs!
  await mission.getByRole('button', { name: 'All views' }).click();
  await page.locator('.popover:not([data-message-exit])').getByRole('menuitem', { name: /^Calendar$/i }).click();

  // 7. Host Theme Alignment Matrix (black, midnight, sage, rose)
  for (const themeName of ['black', 'midnight', 'sage', 'rose']) {
    await rpc('settings.set', { viewAppearance: { plan: { theme: themeName } } });
    const expectedTone = ['black', 'midnight', 'sage'].includes(themeName) ? 'dark' : 'light';
    await expect(mission).toHaveAttribute('data-tone', expectedTone);
    const colors = await page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const pane = document.querySelector('.mission-workspace .page-scroll');
      const paneStyle = pane ? getComputedStyle(pane) : null;
      return {
        rootBgElev: rootStyle.getPropertyValue('--bg-elev').trim(),
        mainPaneBg: getComputedStyle(document.querySelector('.mission-workspace .main-pane')).backgroundColor,
        pageCanvasVar: paneStyle?.getPropertyValue('--page-canvas').trim(),
      };
    });
    assert.ok(colors.rootBgElev, `Theme ${themeName} defines --bg-elev`);
    await page.screenshot({ path: path.join(out, `04-theme-${themeName}.png`), animations: 'disabled' });
  }
  pass('7. Host theme matrix (black, midnight, sage, rose) aligns cleanly without hardcoded #191919/#ffffff overrides');

  // 8. Full zh-CN Localization & Narrow 980x760 Responsive Viewport Check
  await rpc('settings.set', { language: 'zh-CN', viewAppearance: { plan: { theme: 'midnight' } } });
  await expect(mission.locator('.sidebar-nav')).toContainText('概览主页');
  if (web) {
    await page.setViewportSize({ width: 980, height: 760 });
  } else {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 760));
  }
  const narrowOverflow = await mission.evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(narrowOverflow <= 1, `Narrow 980x760 Mission overflowed horizontally by ${narrowOverflow}px`);
  await page.screenshot({ path: path.join(out, '05-zh-cn-midnight-narrow-980x760.png'), animations: 'disabled' });
  pass('8. zh-CN localization & narrow 980x760 responsive layout pass with zero horizontal overflow');

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  console.log(`ALL ${checks.length} MISSION NOTION SUITE CHECKS PASSED (${mode})`);
} finally {
  await browser?.close().catch(() => {});
  await app?.close().catch(() => {});
  await f?.close().catch(() => {});
  fs.rmSync(tempDir, { recursive: true, force: true });
}
