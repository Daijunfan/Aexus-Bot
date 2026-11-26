// Mission Notion-strict page hierarchy test (hidden Desktop or headless Web):
// Seeded schedules -> Agent Tasks Hub manual import into a new Mission page ->
// inline multi-view database stays an in-page element (no "Open full database page",
// no database/view child nodes in the sidebar, no inline database listed under
// .child-pages), one real subpage creates the only tree node, Side Peek shows the
// host page context (never the internal database object) and Core page.tree returns
// only real pages. Disposable state, deterministic fixtures and 0 paid model calls.
import fs from 'node:fs';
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
const out = path.resolve(
  process.env.AEXUS_BOT_TEST_ARTIFACTS || `artifacts/mission-page-hierarchy/${mode}`,
);
fs.mkdirSync(out, { recursive: true });

const hostTitle = 'Agent Scheduled & Supervised Task Center';
const subpageTitle = 'Weekly Retrospective Subpage';
const internalDatabaseTitle = 'Agent Task Master Database';

const probe = net.createServer();
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));

let f, page, app, browser;
const checks = [];
const pageErrors = [];
const pass = (label) => {
  checks.push(label);
  console.log(`PASS [${mode}] ${label}`);
};

const flattenTree = (nodes, acc = []) => {
  for (const node of nodes || []) {
    acc.push(node);
    flattenTree(node.children || [], acc);
  }
  return acc;
};

try {
  const application = process.env.AEXUS_BOT_TEST_APP;
  f = await fixtureCore({
    ...(application
      ? { AEXUS_BOT_BUILTIN_PLUGINS: path.join(application, 'Contents/Resources/plugins') }
      : {}),
    ...(web ? { AEXUS_BOT_WEB: '1', AEXUS_BOT_WEB_PORT: String(port) } : {}),
  });

  const core = async (cmd, args = {}) => {
    const r = await f.request(null, cmd, args);
    assert.ok(r.ok, `${cmd}: ${r.error}`);
    return r.data;
  };

  await core('settings.set', { language: 'en' });

  // Deterministic fixture employee: codex / gpt-6-luna / low, no model execution.
  const worker = await core('card.create', {
    title: 'Schedule Steward',
    folderName: 'schedule-steward',
    engine: 'codex',
    model: 'gpt-6-luna',
    effort: 'low',
  });
  await f.ready(worker.id);

  // 1. Seed exactly two paused scheduled jobs through the Core scheduler.
  const morning = await core('schedule.create', {
    spec: {
      name: 'Morning Digest',
      enabled: false,
      action: {
        type: 'agent',
        employeeId: worker.id,
        prompt: 'Compile the seeded morning digest without running in tests',
      },
      rule: { kind: 'weekly', days: [1, 3, 5], time: '09:00', timezone: 'Asia/Shanghai' },
      plan: { priority: 'normal', tags: ['seeded'], notes: 'Hierarchy fixture' },
    },
  });
  const evening = await core('schedule.create', {
    spec: {
      name: 'Evening Backup',
      enabled: false,
      action: {
        type: 'agent',
        employeeId: worker.id,
        prompt: 'Verify the seeded evening backup without running in tests',
      },
      rule: { kind: 'interval', everySeconds: 3600 },
      plan: { priority: 'high', tags: ['seeded'], notes: 'Hierarchy fixture' },
    },
  });
  assert.ok(morning?.id && evening?.id, 'Seeded both scheduled jobs');
  pass('Seeded Morning Digest and Evening Backup on a deterministic codex employee with zero model calls');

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
    const env = {
      ...f.env,
      AEXUS_BOT_HIDDEN: '1',
      AEXUS_BOT_WIDTH: '1440',
      AEXUS_BOT_HEIGHT: '960',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      executablePath: application ? desktopExecutable(application) : require('electron'),
      args: application ? [] : [root],
      env,
    });
    page = await app.firstWindow();
  }

  page.setDefaultTimeout(25000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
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

  // 2. Mission -> Agent Tasks -> manual import of existing tasks into a new page.
  await page.locator('.company-navigation .plan-view-trigger').click();
  const mission = page.locator('.mission-workspace');
  await expect(mission).toBeVisible();

  await mission.locator('[data-mission-tasks="true"]').click();
  const hub = mission.locator('.agent-tasks-hub-modal');
  await expect(hub).toBeVisible();
  await expect(hub).toContainText('Morning Digest');
  await expect(hub).toContainText('Evening Backup');

  const importTitle = hub.getByRole('textbox', { name: /^(Import page title|导入页面标题)$/ });
  await expect(importTitle).toBeVisible();
  await importTitle.fill(hostTitle);
  const saveToPage = hub.locator('[data-save-tasks-to-page="true"]');
  await expect(saveToPage).toBeVisible();
  await saveToPage.click();
  await expect(hub).toHaveCount(0);

  const titleInput = mission.getByRole('textbox', { name: /^(Page title|页面标题)$/ });
  await expect(titleInput).toHaveValue(hostTitle);

  const pageScroll = mission.locator('.page-scroll');
  const inlineDatabase = pageScroll.locator('.inline-database').first();
  await expect(inlineDatabase).toBeVisible();
  await expect(pageScroll.locator('.inline-database')).toHaveCount(1);
  await expect(inlineDatabase).toContainText('Morning Digest');
  await expect(inlineDatabase).toContainText('Evening Backup');
  pass('Manual import creates one Mission page whose inline database contains both seeded tasks');

  // 3. Inline multi-view database is an in-page element, never a separate child page.
  const viewTabs = inlineDatabase.locator('.view-tabs button');
  for (const viewName of ['All Tasks', 'Status Board', 'Calendar', 'Timeline', 'Schedule Plan', 'Chart']) {
    await expect(viewTabs.filter({ hasText: viewName }).first()).toBeVisible();
  }
  await expect(
    inlineDatabase.getByRole('button', { name: /^(Open full database page|打开数据库完整页面)$/ }),
  ).toHaveCount(0);

  const sidebar = mission.locator('.mission-sidebar');
  const pageRow = sidebar.locator('.sidebar-page', { hasText: hostTitle }).first();
  await expect(pageRow).toBeVisible();

  await viewTabs.filter({ hasText: 'Status Board' }).first().click();
  await expect(inlineDatabase.locator('.board-view')).toBeVisible();
  await expect(sidebar.locator('.sidebar-database-view')).toHaveCount(0);

  await viewTabs.filter({ hasText: 'Calendar' }).first().click();
  await expect(inlineDatabase.locator('.calendar-weekdays')).toBeVisible();
  await expect(sidebar.locator('.sidebar-database-view')).toHaveCount(0);

  // Back to the primary table tab for the clean sidebar screenshot.
  await viewTabs.filter({ hasText: 'All Tasks' }).first().click();
  await expect(inlineDatabase.locator('[data-view-id]').first()).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // The task page has zero child nodes in the sidebar: no database page, no task rows,
  // no view tabs and (before a real subpage exists) no tree toggle at all.
  await expect(sidebar.locator('.sidebar-database-view')).toHaveCount(0);
  await expect(
    sidebar.locator('.sidebar-page', { hasText: internalDatabaseTitle }),
  ).toHaveCount(0);
  await expect(sidebar.locator('.sidebar-page', { hasText: 'Morning Digest' })).toHaveCount(0);
  await expect(sidebar.locator('.sidebar-page', { hasText: 'Evening Backup' })).toHaveCount(0);
  await expect(pageRow.locator('.tree-toggle')).toHaveCount(0);
  await expect(pageRow).not.toHaveAttribute('aria-expanded');

  // The inline database must not be projected as a subpage block in the page body.
  await expect(pageScroll.locator('.child-pages')).toHaveCount(0);

  await page.screenshot({
    path: path.join(out, '01-task-page-clean-sidebar.png'),
    animations: 'disabled',
  });
  pass('Inline database keeps all six view tabs in-page with zero "Open full database page" button, zero sidebar database/view children and zero child-pages entry');

  // 4. Create exactly one real subpage from the sidebar "+" action.
  await pageRow.hover();
  await pageRow
    .getByRole('button', {
      name: /^(Add subpage inside|在 .* 中添加子页面)/,
    })
    .click();
  await expect(titleInput).toHaveValue('');
  await titleInput.fill(subpageTitle);

  const subpageRow = sidebar.locator('.sidebar-page', { hasText: subpageTitle }).first();
  await expect(subpageRow).toBeVisible();
  await expect(subpageRow).toHaveAttribute('aria-level', '2');
  await expect(sidebar.locator('.sidebar-database-view')).toHaveCount(0);
  await expect(
    sidebar.locator('.sidebar-page', { hasText: internalDatabaseTitle }),
  ).toHaveCount(0);
  await expect(sidebar.locator('.sidebar-page', { hasText: 'Morning Digest' })).toHaveCount(0);
  await expect(sidebar.locator('.sidebar-page', { hasText: 'Evening Backup' })).toHaveCount(0);
  await expect(pageRow.locator('.tree-toggle')).toHaveCount(1);

  // Navigate back to the host page: only the real subpage is listed under .child-pages.
  await pageRow.click();
  await expect(titleInput).toHaveValue(hostTitle);
  const childPages = pageScroll.locator('.child-pages');
  await expect(childPages).toHaveCount(1);
  await expect(childPages.locator('.page-link-block')).toHaveCount(1);
  await expect(childPages).toContainText(subpageTitle);
  await expect(childPages).not.toContainText(internalDatabaseTitle);
  await expect(childPages).not.toContainText('Morning Digest');
  await expect(childPages).not.toContainText('Evening Backup');

  await page.screenshot({
    path: path.join(out, '02-real-subpage-only-in-tree.png'),
    animations: 'disabled',
  });
  pass('Sidebar "+" creates the only real subpage node; sidebar and .child-pages show Weekly Retrospective Subpage with zero database objects, view tabs or task rows');

  // 5. Side Peek keeps the host page context, never the internal database object.
  await inlineDatabase.locator('.database-row-title', { hasText: 'Morning Digest' }).click();
  const peek = mission.locator('.peek-overlay');
  await expect(peek).toBeVisible();
  const peekToolbar = peek.locator('.peek-toolbar');
  await expect(peekToolbar).toContainText(hostTitle);
  await expect(peekToolbar).not.toContainText(internalDatabaseTitle);

  await page.screenshot({
    path: path.join(out, '03-record-peek-host-context.png'),
    animations: 'disabled',
  });
  pass('Side Peek toolbar shows the host page title and never the internal database object name');

  await peek.getByRole('button', { name: /^(Open full page|以完整页面打开)$/ }).click();
  await expect(peek).toHaveCount(0);

  const breadcrumbs = mission.locator('.breadcrumbs');
  await expect(breadcrumbs).toContainText(hostTitle);
  await expect(breadcrumbs).toContainText('Morning Digest');
  await expect(breadcrumbs).not.toContainText(internalDatabaseTitle);
  const breadcrumbText = (await breadcrumbs.innerText())
    .replace(/\s+/g, ' ')
    .replace(/\s*\/\s*/g, ' / ')
    .trim();
  assert.match(
    breadcrumbText,
    new RegExp(
      `^Mission / ${hostTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} / Morning Digest$`,
    ),
    `Breadcrumbs must read Mission / host page / record, got: ${breadcrumbText}`,
  );
  pass('Expanding a record shows breadcrumbs Mission / host page / Morning Digest with zero internal database name');

  // 6. Core page.tree contains only real pages: no database nodes, views or rows.
  const tree = await rpc('notebook.call', { method: 'page.tree', params: {} });
  assert.ok(Array.isArray(tree), 'page.tree must return an array');
  const nodes = flattenTree(tree);
  const hostNode = nodes.find((node) => node.title === hostTitle);
  assert.ok(hostNode, `page.tree must contain "${hostTitle}"`);
  assert.deepEqual(
    (hostNode.children || []).map((child) => child.title),
    [subpageTitle],
    'The host page must have exactly one real child page in page.tree',
  );
  assert.equal(
    nodes.some((node) => node.database === true && node.parentId !== null),
    false,
    'page.tree must never surface a database view/object as a child under a page',
  );
  assert.equal(
    nodes.some((node) => node.title === internalDatabaseTitle),
    false,
    'page.tree must not contain the internal database object',
  );
  assert.equal(
    nodes.some((node) => node.title === 'Morning Digest' || node.title === 'Evening Backup'),
    false,
    'page.tree must not contain database task rows',
  );
  const serializedTree = JSON.stringify(tree);
  for (const forbidden of [
    internalDatabaseTitle,
    'Morning Digest',
    'Evening Backup',
    'All Tasks',
    'Status Board',
    'Schedule Plan',
  ]) {
    assert.equal(
      serializedTree.includes(forbidden),
      false,
      `page.tree must not leak "${forbidden}"`,
    );
  }
  pass('Core page.tree returns the root page plus Weekly Retrospective Subpage only, with zero databases, views or task rows');

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  if (app) {
    assert.ok(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
      'All desktop windows must stay hidden',
    );
  }

  fs.writeFileSync(
    path.join(out, 'result.json'),
    JSON.stringify({ mode, passed: checks, failed: [], pageErrors, paidModelCalls: 0 }, null, 2) +
      '\n',
  );
  console.log(`ALL ${checks.length} MISSION PAGE HIERARCHY CHECKS PASSED (${mode})`);
} catch (error) {
  console.error(error);
  await page
    ?.screenshot({ path: path.join(out, 'failure.png'), animations: 'disabled' })
    .catch(() => {});
  throw error;
} finally {
  if (app) {
    await app
      .evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.forcefullyCrashRenderer();
      })
      .catch(() => {});
    await app.close().catch(() => {});
  }
  await browser?.close().catch(() => {});
  await f?.close().catch(() => {});
}
