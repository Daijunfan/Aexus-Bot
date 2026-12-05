/**
 * Aexus Bot Chats Relay MV3 Service Worker — Zero-Allow Forever Chrome Transport.
 * Connects to Aexus Bot's local WebSocket bridge (default ws://127.0.0.1:19528/ext-ws,
 * configurable via chrome.storage.local wsPort/wsUrl) and manages all AI tabs inside
 * minimized background windows.
 */

const DEFAULT_WS_PORT = 19528;
const DEFAULT_WS_PATH = '/ext-ws';
const KEEPALIVE_ALARM = 'aexus-chats-relay-keepalive';
const protocol = fetch(chrome.runtime.getURL('relay-protocol.json')).then(response => response.json());
const providerOrigins = new Set(
  (chrome.runtime.getManifest().content_scripts?.[0]?.matches || [])
    .map((pattern) => {
      try { return new URL(pattern).origin; } catch { return ''; }
    })
    .filter(Boolean)
);

let ws = null;
let connecting = false;
let reconnectTimer = null;
let pingTimer = null;
let relayWindowId = null;
let creatingRelayWindow = null;
const relayWindowMarker = chrome.runtime.getURL('relay-window.html');
const managedTabIds = new Set();
const restoreRelayTabs = chrome.storage.session.get('relayTabIds').then(({ relayTabIds }) => {
  for (const id of relayTabIds || []) managedTabIds.add(id);
}).catch(() => {});
const botTabs = new Map();
const responseWatches = new Map();
const overflowWindows = new Map();
const interactiveTabs = new Map();
const pendingSubmissions = new Map();
let relayPlacement = Promise.resolve();

function placeRelayTab(action) {
  const task = relayPlacement.then(action);
  relayPlacement = task.then(() => {}, () => {});
  return task;
}

const relayIsBusy = () => interactiveTabs.size > 0 || responseWatches.size > 0;

// Serialize only Chrome's tab placement. Preparing an upload or waiting for a
// submit receipt leaves other tabs free to operate in their own minimized window.
function activateRelayTab(tabId) {
  return placeRelayTab(async () => {
    const tab = await chrome.tabs.get(tabId);
    if (tab.active) return false;
    const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
    if (tab.windowId === relayWindowId && active?.id != null && active.id !== tabId &&
        (interactiveTabs.has(active.id) || responseWatches.has(active.id))) {
      const window = await chrome.windows.create({ tabId, type: 'normal', state: 'minimized' });
      overflowWindows.set(tabId, window.id);
    } else {
      await chrome.tabs.update(tabId, { active: true });
    }
    return true;
  });
}

async function withRelayTabActivity(tabId, action, settleMs = 0) {
  interactiveTabs.set(tabId, (interactiveTabs.get(tabId) || 0) + 1);
  try {
    if (await activateRelayTab(tabId) && settleMs) await sleep(settleMs);
    return await action();
  } finally {
    const count = interactiveTabs.get(tabId) || 0;
    if (count > 1) interactiveTabs.set(tabId, count - 1);
    else interactiveTabs.delete(tabId);
    if (!relayIsBusy() && overflowWindows.size) void foldIdleRelayWindows().catch(() => {});
  }
}

function foldIdleRelayWindows() {
  return placeRelayTab(async () => {
    if (relayIsBusy() || relayWindowId == null) return;
    for (const [tabId, windowId] of overflowWindows) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (relayIsBusy()) break;
      if (tab?.windowId === windowId && managedTabIds.has(tabId)) {
        await chrome.tabs.move(tabId, { windowId: relayWindowId, index: -1 }).catch(() => {});
      }
      overflowWindows.delete(tabId);
    }
  });
}


function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function resolveWsUrl() {
  try {
    const stored = await chrome.storage.local.get(['wsUrl', 'wsPort']);
    if (
      typeof stored.wsUrl === 'string' &&
      /^wss?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(stored.wsUrl)
    ) {
      return stored.wsUrl;
    }
    const port = Number(stored.wsPort);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      return `ws://127.0.0.1:${port}${DEFAULT_WS_PATH}`;
    }
  } catch {}
  return `ws://127.0.0.1:${DEFAULT_WS_PORT}${DEFAULT_WS_PATH}`;
}

async function saveWsConfig({ wsPort, wsUrl } = {}) {
  const patch = {};
  if (wsUrl !== undefined) {
    if (wsUrl === null || wsUrl === '') {
      await chrome.storage.local.remove('wsUrl').catch(() => {});
    } else if (
      typeof wsUrl === 'string' &&
      /^wss?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(wsUrl)
    ) {
      patch.wsUrl = wsUrl;
    } else {
      throw new Error('Invalid wsUrl; must target localhost or 127.0.0.1');
    }
  }
  if (wsPort !== undefined) {
    if (wsPort === null || wsPort === '') {
      await chrome.storage.local.remove('wsPort').catch(() => {});
    } else {
      const port = Number(wsPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Invalid wsPort; must be 1..65535');
      }
      patch.wsPort = port;
    }
  }
  if (Object.keys(patch).length > 0) {
    await chrome.storage.local.set(patch);
  }
}

function rememberRelayTabs() {
  return chrome.storage.session.set({ relayTabIds: [...managedTabIds] }).catch(() => {});
}

function relayMarkers() {
  return chrome.tabs.query({ url: relayWindowMarker });
}

function ensureRelayWindow() {
  if (creatingRelayWindow) return creatingRelayWindow;
  creatingRelayWindow = (async () => {
    if (relayWindowId !== null) {
      const existing = await chrome.windows.get(relayWindowId).catch(() => null);
      if (existing?.id !== undefined) return existing.id;
      relayWindowId = null;
    }
    const marker = (await relayMarkers())[0];
    if (marker) {
      relayWindowId = marker.windowId;
    } else {
      const win = await chrome.windows.create({ url: relayWindowMarker, type: 'normal', state: 'minimized' });
      relayWindowId = win.id;
    }
    return relayWindowId;
  })().finally(() => { creatingRelayWindow = null; });
  return creatingRelayWindow;
}

function relayPageUrl(value) {
  if (value === 'about:blank') return value;
  const url = new URL(value);
  if (!providerOrigins.has(url.origin) || url.username || url.password) throw Error('Only supported provider webpages can be opened by the relay.');
  return url.href;
}

async function createRelayTab(url = 'about:blank') {
  url = relayPageUrl(url);
  await restoreRelayTabs;
  const windowId = await ensureRelayWindow();
  // Activate inside the already-minimized relay window when no other tab is actively streaming,
  // avoiding Chrome's aggressive background-tab timer/hydration throttling with zero focus steal.
  const tab = await placeRelayTab(() => chrome.tabs.create({ windowId, url, active: !relayIsBusy() }));
  managedTabIds.add(tab.id);
  await rememberRelayTabs();
  return { tabId: tab.id, windowId };
}

async function cleanupRelayTabs() {
  await restoreRelayTabs;
  await creatingRelayWindow?.catch(() => {});
  const markerIds = (await relayMarkers()).map(tab => tab.id);
  await Promise.all([...managedTabIds, ...markerIds].map(id => chrome.tabs.remove(id).catch(() => {})));
  managedTabIds.clear();
  botTabs.clear();
  relayWindowId = null;
  await rememberRelayTabs();
  return { ok: true };
}

async function waitForTabComplete(tabId, maxWaitMs = 5000) {
  try {
    const cur = await chrome.tabs.get(tabId);
    if (cur.status === 'complete' && cur.url && cur.url !== 'about:blank') return;
  } catch {
    return;
  }

  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdate);
      resolve();
    };
    const timer = setTimeout(finish, maxWaitMs);
    const onUpdate = (id, info) => {
      if (id === tabId && info.status === 'complete') finish();
    };
    chrome.tabs.onUpdated.addListener(onUpdate);
  });
}

async function navigateRelayTab(tabId, url, { waitMs = 900, maxLoadWaitMs } = {}) {
  await restoreRelayTabs;
  if (!managedTabIds.has(tabId)) throw Error('The relay tab is no longer available.');
  await chrome.tabs.update(tabId, { url: relayPageUrl(url) });
  const loadCap = typeof maxLoadWaitMs === 'number' ? maxLoadWaitMs : (waitMs === 0 ? 2200 : 5000);
  await waitForTabComplete(tabId, loadCap);
  if (waitMs > 0) await sleep(waitMs);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return { ok: true, url: tab?.url || url };
}

async function closeRelayTab(tabId) {
  await restoreRelayTabs;
  if (managedTabIds.delete(tabId)) {
    await chrome.tabs.remove(tabId).catch(() => {});
    await rememberRelayTabs();
  }
  return { ok: true };
}

function officialBotUrl(provider, value) {
  const host = provider === 'dots' ? 'chatgpt.com' : provider === 'grok' ? 'grok.com' : '';
  const url = new URL(value);
  const first = decodeURIComponent(url.pathname).split('/').filter(Boolean)[0] || '';
  if (!host || url.origin !== 'https://' + host || url.username || url.password ||
      /^(api|backend-api|backend-anon|auth|oauth|login|rest|rpc|grpc|twirp)(?:$|[-_.])/i.test(first) ||
      [...url.searchParams.keys()].some(key => /^(?:access_token|refresh_token|id_token|token|code|key|password)$/i.test(key))) {
    throw new Error('Only official Dot or Grok webpages can be opened.');
  }
  return url.href;
}

async function openBotPage(provider, value) {
  const url = new URL(officialBotUrl(provider, value));
  const existing = (await chrome.tabs.query({ url: url.origin + '/*' }))
    .find(tab => !tab.incognito && !managedTabIds.has(tab.id) && tab.url === url.href);
  const tab = existing ? await chrome.tabs.update(existing.id, { active: true })
    : await chrome.tabs.create({ url: url.href, active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  return { opened: true };
}

async function onBotPage({ provider, url: value, operation, args = {} }) {
  const url = officialBotUrl(provider, value);
  await restoreRelayTabs;
  let tabId = botTabs.get(url);
  if (tabId === undefined) {
    tabId = (await chrome.tabs.query({ url: new URL(url).origin + '/*' }))
      .find(tab => managedTabIds.has(tab.id) && tab.url === url)?.id;
    if (tabId !== undefined) botTabs.set(url, tabId);
  }
  const tab = tabId === undefined ? undefined : await chrome.tabs.get(tabId).catch(() => null);
  const directory = operation === 'directory';
  const discovery = directory || operation === 'inspect';
  if (!tab || !managedTabIds.has(tabId) || !discovery && tab.url !== url) {
    if (args.reuseOnly === true) throw Error('The open Bot tab is no longer available.');
    if (tab && managedTabIds.has(tabId)) await closeRelayTab(tabId);
    ({ tabId } = await createRelayTab());
    botTabs.set(url, tabId);
    await navigateRelayTab(tabId, url, { waitMs: discovery ? 850 : 250, maxLoadWaitMs: 9000 });
  }
  const perform = async (op, input = {}) => {
    const current = await chrome.tabs.get(tabId);
    const loadedUrl = discovery ? officialBotUrl(provider, current.url) : url;
    if (current.url !== loadedUrl) throw Error('Chrome did not open the selected Bot page. Check sign-in, access and the saved URL.');
    await chrome.scripting.executeScript({ target: { tabId }, files: ['dom-to-markdown.js', 'native-bots.js'] });
    const reply = await chrome.tabs.sendMessage(tabId, { botOperation: op, provider, url: loadedUrl, args: {...input, confirmedLink: args.confirmedLink === true} });
    if (!reply?.ok) throw Error(reply?.error || 'The official Bot page did not answer.');
    return reply.data;
  };
  if (directory) {
    let items = await perform('directory').catch(async (cause) => {
      if (!String(cause.message).includes('page changed')) throw cause;
      await sleep(400);
      return perform('directory');
    });
    if (!items.length) {
      const revealed = await perform('revealDirectory').catch((cause) => {
        if (/port closed|message channel closed|receiving end does not exist/i.test(cause.message)) return true;
        throw cause;
      });
      if (revealed) {
        await waitForTabComplete(tabId, 6000);
        await sleep(550);
        items = await perform('directory', { revealed: true });
      }
    }
    if (!items.length) throw Error('No linkable Dot or Grok Bot entries are visible in the signed-in Chrome profile.');
    return items;
  }
  if (operation === 'inspect') {
    return await perform(operation,args).catch(async(cause)=>{
      if (!String(cause.message).includes('page changed')) throw cause;
      await sleep(400);
      return perform(operation,args);
    });
  }
  if (operation === 'composerOptions') {
    const target = await perform('composerTarget');
    return await nativeComposerOptions(tabId, { ...args, adapter: { inputSelectors: [target.selector] }, expectedPageUrl: url });
  }
  if (operation !== 'send') return await perform(operation, args);
  return withRelayTabActivity(tabId, async () => {
    const target = await perform('prepareSend');
    const sendSelectors = target.hasSendButton !== false
      ? ['[data-aexus-bot-send]']
      : provider === 'grok'
        ? [
            'button[type="submit"]:not([disabled])',
            'button[data-composer-action="submit"]:not([disabled])',
            'button[data-composer-action="send"]:not([disabled])',
            'button[aria-label*="Submit" i]:not([disabled])',
            'button[aria-label*="Send" i]:not([disabled])',
            'button[aria-label*="发送"]:not([disabled])',
            'button[aria-label*="提交"]:not([disabled])',
          ]
        : ['[data-aexus-bot-send]'];
    const submitted = await sendTabOp(tabId, 'injectAndSubmit', {
      adapter: {
        inputSelectors: ['[data-aexus-bot-input]'],
        sendSelectors,
        submitMode: provider === 'grok' && !target.hasSendButton ? 'button_or_enter' : 'button_only',
        expectedPageUrl: url,
      },
      prompt: args.text,
      files: args.files,
      expectedPageUrl: url,
      singleSubmit: true,
      selections: args.selections,
    });
    if (!submitted?.ok) throw Error(submitted?.error || 'Chrome could not submit the message.');
    for (let index = 0; index < 12; index++) {
      const receipt = await perform('findSent', { before: target.before, text: args.text, hasFiles: Boolean(args.files?.length) });
      if (receipt) return receipt;
      await sleep(350);
    }
    throw Error('Chrome did not confirm delivery. Check the official conversation before sending again.');
  });
}

/**
 * Executed directly inside the page's MAIN world (same JS realm as React, Angular Zone.js,
 * Quill, ProseMirror, TipTap, Slate, Lexical — 100% CSP-safe, zero eval, zero ISOLATED->MAIN stripping!).
 */
async function mainWorldInjectAndSubmit(params) {
  let submission;
  try {
    const { adapter, prompt = '', files = [], expectedPageUrl, singleSubmit = false, selections = [], nativeReceipt = false } = params || {};
    const gemini = adapter.id === 'gemini';
    if (expectedPageUrl && location.href !== expectedPageUrl) throw Error('The Bot page changed before sending.');
    const id = params?.submissionId;
    if (id && globalThis.aexusStoppedSubmissionId === id) throw Error('发送已停止');
    submission = { id, controller: new AbortController(), dispatched: false };
    if (id) globalThis.aexusCurrentSubmission = submission;
    const signal = submission.controller.signal;
    const sleep = (ms) => new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancelled);
        resolve();
      }, ms);
      const cancelled = () => { clearTimeout(timer); reject(signal.reason); };
      signal.addEventListener('abort', cancelled, { once: true });
    });
    const waitUntil = (check, maxMs = 450) => {
      signal.throwIfAborted();
      try {
        if (check()) return Promise.resolve(true);
      } catch {}
      return new Promise((resolve, reject) => {
        let done = false;
        const finish = (ok) => {
          if (done) return;
          done = true;
          observer.disconnect();
          clearTimeout(timer);
          signal.removeEventListener('abort', cancelled);
          if (signal.aborted) reject(signal.reason);
          else resolve(ok);
        };
        const observer = new MutationObserver(() => {
          try {
            if (check()) finish(true);
          } catch {}
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
        const timer = setTimeout(() => {
          try { finish(Boolean(check())); } catch { finish(false); }
        }, maxMs);
        const cancelled = () => finish(false);
        signal.addEventListener('abort', cancelled, { once: true });
      });
    };

    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };

    const geminiControlVisible = el => !el.closest('[aria-hidden="true"], [hidden], [inert]') &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const findFirstVisible = (selectors = []) => {
      for (const sel of selectors) {
        try {
          for (const el of document.querySelectorAll(sel)) {
            if (isVisible(el) && (!gemini || geminiControlVisible(el))) return { el, selector: sel };
          }
        } catch {}
      }
      return null;
    };

    const readInputText = (el) => {
      if (!el) return '';
      const isCE = el.getAttribute('contenteditable') === 'true' || el.isContentEditable;
      const raw = isCE ? el.innerText || el.textContent || '' : el.value || '';
      const placeholder = (el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || '').trim();
      const cleaned = raw.replace(/\u200b|\ufeff/g, '').trim();
      if (placeholder && cleaned === placeholder) return '';
      return cleaned;
    };

    const realisticClick = (el) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const common = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
      try {
        el.dispatchEvent(new PointerEvent('pointerover', { ...common, pointerType: 'mouse' }));
        el.dispatchEvent(new MouseEvent('mouseover', common));
        el.dispatchEvent(new PointerEvent('pointerdown', { ...common, pointerType: 'mouse', buttons: 1 }));
        el.dispatchEvent(new MouseEvent('mousedown', { ...common, buttons: 1 }));
        el.focus?.();
        el.dispatchEvent(new PointerEvent('pointerup', { ...common, pointerType: 'mouse', buttons: 0 }));
        el.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
      } catch {}
      el.click();
    };

    const findEnabledSendBtn = () => {
      const editor = gemini ? findFirstVisible(adapter.inputSelectors)?.el : null;
      const scope = editor?.closest('input-container') || editor?.closest('form') || document;
      const selectors = adapter.sendSelectors || [];
      for (const sel of selectors) {
        try {
          for (const btn of scope.querySelectorAll(sel)) {
            const disabled =
              Boolean(btn.disabled) ||
              btn.getAttribute('aria-disabled') === 'true' ||
              /ds-button--disabled|\bdisabled\b/i.test(String(btn.className || ''));
            if (gemini && (!geminiControlVisible(btn) ||
                /stop|microphone|voice|dictat|停止|话筒|麦克风|语音/i.test(btn.getAttribute('aria-label') || ''))) continue;
            if (isVisible(btn) && !disabled) return btn;
          }
        } catch {}
      }
      return null;
    };

    // 0. Auto-dismiss benign blocking welcome/info dialogs (e.g. AI Studio "继续" modal)
    if (adapter.id === 'aistudio') {
      try {
        const dismissBtn = Array.from(document.querySelectorAll('button[aria-label="关闭对话框"], mat-dialog-container button.ms-button-primary'))
          .find((b) => isVisible(b) && /^(继续|Continue|Got it|知道了|确定)$/i.test((b.innerText || '').trim()));
        if (dismissBtn) {
          realisticClick(dismissBtn);
          await sleep(300);
        }
      } catch {}
    }

    const verifyAccount = params.accountId
      ? await globalThis.aexusBindClaudeAccount(params.accountId, !params.explicitModel)
      : null;
    signal.throwIfAborted();

    // 1. Attach files/images directly in MAIN world (ClipboardEvent.clipboardData & input.files work 100% natively!)
    if (Array.isArray(files) && files.length > 0) {
      const dt = new DataTransfer();
      let allImages = true;
      for (const f of files) {
        const mime = f.mimeType || 'application/octet-stream';
        if (!mime.startsWith('image/')) allImages = false;
        const bin = atob(f.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], f.name, { type: mime, lastModified: Date.now() }));
      }

      const foundInput = findFirstVisible(adapter.inputSelectors);
      const composerForm = foundInput?.el?.closest('form') || foundInput?.el?.closest('input-container, [class*="composer"], footer') || foundInput?.el?.parentElement;
      const getComposerText = () => {
        const form = composerForm || document.body;
        return (form?.innerText || '').slice(0, 1500);
      };
      const COMPOSER_ATTACH_SEL =
        'img, ms-image-chunk, ms-media-chunk, ms-file-chunk, [data-testid*="attachment"], [data-testid*="file-tile"], [class*="attachment"], [class*="upload-item"], [class*="file-card"], [class*="upload" i] img, [class*="preview" i] img, button[aria-label*="Remove file" i], button[aria-label*="移除"], button[aria-label*="删除图片"], button[aria-label*="Remove image" i]';
      const DOC_ATTACH_SEL =
        'img[src^="blob:"], img[src^="data:image"], [data-testid*="attachment"], [data-testid*="file-tile"], [class*="upload" i] img, [class*="preview" i] img, ms-image-chunk, ms-media-chunk, ms-file-chunk';
      const countAttachments = () => {
        const composerCount = (composerForm || document).querySelectorAll(COMPOSER_ATTACH_SEL).length;
        const docCount = document.querySelectorAll(DOC_ATTACH_SEL).length;
        return composerCount + docCount;
      };
      const prevAttachCount = countAttachments();
      const firstFileName = (files[0]?.name || '').slice(0, 14);
      const hasAttached = () =>
        countAttachments() > prevAttachCount ||
        (firstFileName && getComposerText().includes(firstFileName));
      const checkQuotaAlert = () => {
        const alerts = Array.from(document.querySelectorAll('[role="alert"], [role="status"], form'))
          .map((a) => (a.innerText || '').trim())
          .join('\n');
        const m = alerts.match(
          /(你已达到文件附件数量限制[^\n]*|You(?:'ve| have) reached (?:your|the) (?:file|image|attachment) (?:upload )?limit[^\n]*|上传数量已达上限[^\n]*)/i
        );
        return m ? m[1].trim() : '';
      };
      let attached = false;

      const tryPasteFiles = async () => {
        signal.throwIfAborted();
        if (!foundInput?.el) return false;
        foundInput.el.focus();
        const pasteEvent = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
        foundInput.el.dispatchEvent(pasteEvent);
        await waitUntil(hasAttached, 1500);
        const quotaErr = checkQuotaAlert();
        if (quotaErr) throw new Error(`${adapter.name} 附件上传受限：${quotaErr}`);
        return hasAttached();
      };

      const mountLazyFileInput = async () => {
        if (document.querySelector('input[type="file"]')) return;
        const triggers = adapter.uploadTriggerSelectors || [];
        if (!triggers.length) return;
        const origClick = HTMLInputElement.prototype.click;
        let intercepted = false;
        // Intercept native file-picker click so lazily mounted <input type="file"> never opens OS dialog!
        HTMLInputElement.prototype.click = function () {
          if (this && this.type === 'file') {
            intercepted = true;
            return;
          }
          return origClick.apply(this, arguments);
        };
        try {
          const trig = findFirstVisible(triggers)?.el;
          if (!trig) return;
          realisticClick(trig);
          const mounted = await waitUntil(() => Boolean(document.querySelector('input[type="file"]')) || intercepted, 480);
          if (!mounted && Array.isArray(adapter.uploadMenuItemNames) && adapter.uploadMenuItemNames.length > 0) {
            const menuNames = adapter.uploadMenuItemNames.map((n) => n.toLowerCase());
            const item = Array.from(
              document.querySelectorAll('[role="menuitem"], [role="option"], .cdk-overlay-pane button, [data-radix-popper-content-wrapper] button, button')
            ).find((el) => {
              if (!isVisible(el)) return false;
              const txt = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim().toLowerCase();
              return menuNames.some((n) => txt === n || txt.includes(n));
            });
            if (item) {
              realisticClick(item);
              await waitUntil(() => Boolean(document.querySelector('input[type="file"]')) || intercepted, 520);
            }
          }
          // Dismiss any menu left open without disturbing newly mounted <input type="file">
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
          await sleep(60);
        } catch {} finally {
          HTMLInputElement.prototype.click = origClick;
        }
      };

      const tryFileInput = async () => {
        if (!document.querySelector('input[type="file"]')) {
          await mountLazyFileInput();
        }
        const formInputs = Array.from(document.querySelectorAll('form input[type="file"]'));
        const allInputs = formInputs.length > 0 ? formInputs : Array.from(document.querySelectorAll('input[type="file"]'));
        if (!allInputs.length) return false;
        const scored = allInputs
          .map((inp, idx) => {
            const acc = String(inp.accept || '').toLowerCase();
            let score = 0;
            if (!acc || acc === '*') score += 10;
            else if (allImages && acc.includes('image')) score += 8;
            else if (!allImages && !acc.includes('image')) score += 6;
            if (inp.closest('form, [class*="composer"], [class*="input"], footer')) score += 5;
            return { inp, score, idx };
          })
          .sort((a, b) => b.score - a.score || b.idx - a.idx);

        for (const { inp } of scored) {
          signal.throwIfAborted();
          try {
            inp.files = dt.files;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
            await waitUntil(hasAttached, 1800);
            const quotaErr = checkQuotaAlert();
            if (quotaErr) throw new Error(`${adapter.name} 附件上传受限：${quotaErr}`);
            if (hasAttached()) return true;
          } catch (e) {
            if (String(e?.message || '').includes('附件上传受限')) throw e;
          }
        }
        return false;
      };

      const portalChips = adapter.id === 'claude_code' && document.getElementById('attachment-chips');
      const portalFiles = portalChips && document.querySelector('#composer input[type="file"]');
      if (portalFiles) {
        // This portal renders selected files beside the form. One change event uploads the batch.
        const previousCount = portalChips.childElementCount;
        portalFiles.files = dt.files;
        portalFiles.dispatchEvent(new Event('change', { bubbles: true }));
        attached = await waitUntil(() => portalChips.childElementCount >= previousCount + files.length &&
          files.every(file => [...portalChips.children].some(chip => chip.textContent.includes(file.name))), 15000);
        if (!attached) throw Error(`${adapter.name} 网页未确认接收附件，请检查网页后重试。`);
      } else if (adapter.id === 'perplexity') {
        // Lexical's editable and the attachment chips are siblings in the page's main region.
        const root = foundInput?.el?.closest('main');
        const input = root?.querySelector('input[type="file"]');
        if (!input) throw Error(`${adapter.name} 网页的附件入口未就绪`);
        const expected = new Map();
        for (const file of dt.files) {
          const selector = `[title="${CSS.escape(file.name)}"]`;
          const previous = expected.get(selector) ?? root.querySelectorAll(selector).length;
          expected.set(selector, previous + 1);
        }
        input.files = dt.files;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        attached = await waitUntil(() => [...expected].every(([selector, count]) =>
          root.querySelectorAll(selector).length >= count), 10000);
        if (!attached) throw Error(checkQuotaAlert() || `${adapter.name} 网页未确认接收附件，请检查网页后重试。`);
      } else if (singleSubmit) {
        if (!composerForm || !foundInput?.el) throw Error('Chrome has no verified Bot attachment composer.');
        await tryPasteFiles();
        const confirmed = await waitUntil(() => {
          const text = getComposerText();
          const labels = [...composerForm.querySelectorAll('img[alt], [title], [aria-label]')]
            .filter(isVisible).flatMap(node => [node.getAttribute('alt'),node.title,node.getAttribute('aria-label')]);
          return files.every(file => text.includes(file.name) || labels.some(label => label === file.name || label?.endsWith(' ' + file.name)));
        }, 3500);
        if (!confirmed) {
          throw Error('Chrome did not confirm the attachments in this Bot composer.');
        }
        attached = true;
      } else {
        // Prioritize reliable <input type="file"> DataTransfer injection BEFORE untrusted synthetic ClipboardEvent!
        attached = await tryFileInput();
        if (!attached) attached = await tryPasteFiles();
      }

      if (!attached && foundInput?.el) {
        signal.throwIfAborted();
        const dropTarget = foundInput.el.closest('form, [class*="composer"], [class*="input"], main') || document.body;
        dropTarget.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dropTarget.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dropTarget.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        await waitUntil(hasAttached, 1500);
        if (!hasAttached() && dropTarget !== document.body) {
          document.body.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
          document.body.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
          document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
          await waitUntil(hasAttached, 1500);
        }
        const quotaErr = checkQuotaAlert();
        if (quotaErr) throw new Error(`${adapter.name} 附件上传受限：${quotaErr}`);
        attached = hasAttached();
      }
      if (!attached) throw Error(`${adapter.name} 网页未确认接收附件，请检查网页后重试。`);
    }

    // A first upload in the portal creates the chat and replaces / with /?chat=ID.
    let composerUrl = expectedPageUrl;
    if (verifyAccount && files.length && location.href !== expectedPageUrl) {
      const from = new URL(expectedPageUrl), to = new URL(location.href), chatId = to.searchParams.get('chat');
      if (from.origin === to.origin && from.pathname === '/' && to.pathname === '/' && !from.search && chatId) {
        verifyAccount();
        const response = await fetch('/api/chats/' + encodeURIComponent(chatId), { redirect: 'error' });
        const chat = response.ok ? await response.json() : null;
        if (chat?.id === chatId && chat.pool === params.accountId && chat.messages?.length === 0 &&
            files.every(file => chat.files?.some(saved => saved.name === file.name))) composerUrl = to.href;
      }
    }
    const verifyPortalSend = () => {
      signal.throwIfAborted();
      if (verifyAccount) {
        if (location.href !== composerUrl) throw Error('Claude 工作台会话已切换，已停止发送');
        verifyAccount();
      }
      submission.dispatched = true;
    };
    // 2. Focus & inject prompt natively in MAIN world
    signal.throwIfAborted();
    const found = findFirstVisible(adapter.inputSelectors);
    if (!found?.el || composerUrl && location.href !== composerUrl) throw new Error(`${adapter.name || 'Bot'} 输入框未就绪`);
    const el = found.el;
    const isCE = el.getAttribute('contenteditable') === 'true' || el.isContentEditable;
    const inlineTools = adapter.id === 'chatgpt' && el.hasAttribute('data-composer-markdown')
      ? (adapter.toolButtons || []).filter(tool => tool.inlineComposerSelector && params.tools?.includes(tool.id)) : [];
    const confirmInlineTools = () => {
      if (!inlineTools.length) return;
      const editor = findFirstVisible(adapter.inputSelectors)?.el;
      if (inlineTools.some(tool => !editor?.querySelector(tool.inlineComposerSelector))) {
        throw Error('ChatGPT 输入框未保留选定的工具。消息尚未发送。');
      }
    };
    confirmInlineTools();

    if (document.activeElement !== el) {
      realisticClick(el);
      el.focus();
      if (!singleSubmit) await sleep(35);
    }

    if (selections.length) {
      await globalThis.aexusNativeComposer.apply({ el, selections, expectedPageUrl, prompt });
    } else if (prompt && inlineTools.length) {
      const editableText = () => {
        const tree = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
          acceptNode: node => node.parentElement?.closest('[contenteditable="false"]')
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        const nodes = [];
        while (tree.nextNode()) nodes.push(tree.currentNode);
        return nodes;
      };
      const plainText = () => editableText().map(node => node.textContent).join('').trim();
      if (plainText() !== prompt.trim()) {
        // Managed tabs may retain plain text alongside the native hint after an upload.
        // Replace the editable text and leave the tool and file tokens intact.
        for (const node of editableText().reverse()) {
          if (!node.isConnected || !node.textContent.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          document.execCommand('delete', false);
        }
        if (plainText()) throw Error('ChatGPT 未准备好替换网页输入框中的文字，消息尚未发送。');
        confirmInlineTools();
        await globalThis.aexusNativeComposer.appendPrompt(el, prompt);
      }
    } else if (prompt) {
      if (isCE) {
        const hadExisting = readInputText(el).length > 0;
        const placeCaretInside = () => {
          const sel = window.getSelection();
          const range = document.createRange();
          const inner = el.querySelector('p') || el;
          if (hadExisting) {
            range.selectNodeContents(el);
          } else {
            range.selectNodeContents(inner);
            range.collapse(false);
          }
          sel.removeAllRanges();
          sel.addRange(range);
        };

        let pasteHandled = false;
        try {
          placeCaretInside();
          if (hadExisting) document.execCommand('delete', false);
          const dt = new DataTransfer();
          dt.setData('text/plain', prompt);
          const pasteEv = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
          el.dispatchEvent(pasteEv);
          pasteHandled = Boolean(pasteEv.defaultPrevented || readInputText(el));
        } catch {}
        if (pasteHandled) {
          await waitUntil(() => Boolean(readInputText(el) && findEnabledSendBtn()), 160);
        }

        if (!readInputText(el) || !findEnabledSendBtn()) {
          try {
            el.focus();
            const curText = readInputText(el);
            if (!curText || !curText.includes(prompt.slice(0, 6))) {
              placeCaretInside();
              document.execCommand('insertText', false, prompt);
              el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
            }
          } catch {}
          await waitUntil(() => Boolean(readInputText(el) && findEnabledSendBtn()), 160);
        }

        if (!readInputText(el)) {
          try {
            el.classList.remove('ql-blank');
            const p = document.createElement('p');
            p.textContent = prompt;
            el.replaceChildren(p);
            el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: prompt }));
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
            el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: prompt }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } catch {}
          await waitUntil(() => Boolean(readInputText(el)), 180);
        }
      } else {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, prompt);
        else el.value = prompt;
        el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: prompt }));
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: prompt }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ', code: 'Space' }));
        await waitUntil(() => Boolean(findEnabledSendBtn()), 180);
      }
    }

    // 3. Wait for uploads to finish
    if (Array.isArray(files) && files.length > 0) {
      const deadline = Date.now() + 9000;
      await sleep(700);
      while (Date.now() < deadline) {
        const body = (document.body?.innerText || '').slice(-1200);
        const uploading =
          /Uploading…|Uploading\.\.\.|正在上传|上传中/.test(body) ||
          Boolean(document.querySelector('button[aria-label*="when the upload finishes" i], button[aria-label*="上传中"]'));
        if (!uploading) break;
        await sleep(400);
      }
    }

    // 4. Submit cleanly in MAIN world
    const snippet = prompt.trim().slice(0, 8);
    const stillHasPrompt = () => {
      const current = findFirstVisible(adapter.inputSelectors)?.el;
      const txt = current ? readInputText(current) : '';
      return Boolean(txt.length > 0 && (!snippet || txt.includes(snippet)));
    };

    const tryClickSend = async (maxWaitMs = 2400) => {
      const deadline = Date.now() + maxWaitMs;
      while (Date.now() < deadline) {
        const btn = findEnabledSendBtn();
        if (btn) {
          verifyPortalSend();
          realisticClick(btn);
          await waitUntil(() => !stillHasPrompt(), 360);
          return true;
        }
        await sleep(75);
      }
      return false;
    };

    const dispatchEnter = (metaKey = false) => {
      verifyPortalSend();
      const ev = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, metaKey, ctrlKey: false, bubbles: true, cancelable: true };
      el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown', ev));
      el.dispatchEvent(new KeyboardEvent('keypress', ev));
      el.dispatchEvent(new KeyboardEvent('keyup', ev));
    };

    const inlineSubmit = inlineTools.length > 0 && !selections.length;
    if (singleSubmit || selections.length || gemini || inlineTools.length) {
      const richGemini = selections.length && adapter.id === 'gemini';
      const deadline = Date.now() + 3000;
      let triggered = false;
      let nativeSelections;
      const normalize = value => String(value || '').replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim();
      const targetText = normalize(prompt);
      const matchesTargetPrompt = (rowText) => {
        if (!targetText) return true;
        if (rowText.includes(targetText)) return true;
        if (targetText.length > 140) {
          const head = targetText.slice(0, 48);
          const tail = targetText.slice(-48);
          if (head && tail && rowText.includes(head) && rowText.includes(tail)) return true;
        }
        return false;
      };
      const postedMatches = () => {
        for (const selector of adapter.userMessageSelectors || []) {
          const rows = [...document.querySelectorAll(selector)];
          if (rows.length) return rows.filter(row => matchesTargetPrompt(normalize(row.innerText || row.textContent))).length;
        }
        return 0;
      };
      const beforePosted = nativeReceipt || gemini ? postedMatches() : 0;
      const confirmSelections = () => {
        const current = findFirstVisible(adapter.inputSelectors)?.el;
        if (!current) throw Error('The native composer changed before sending.');
        return globalThis.aexusNativeComposer.confirm(current, selections);
      };
      const hasStopVisible = () =>
        (adapter.stopSelectors || []).some((sel) => {
          try {
            return Array.from(document.querySelectorAll(sel)).some((s) => isVisible(s));
          } catch {
            return false;
          }
        });
      while (Date.now() < deadline) {
        if (location.href !== expectedPageUrl) throw Error('发送前网页会话已切换');
        const button = findEnabledSendBtn();
        if (button && (!prompt || stillHasPrompt())) {
          verifyPortalSend();
          confirmInlineTools();
          if (inlineSubmit) {
            // A ChatGPT image upload can keep the submitted draft visible while
            // its user turn is being published. Submit once and observe that turn.
            const before = postedMatches();
            button.click();
            return { ok: true, accepted: postedMatches() > before, currentUrl: location.href, awaitingInlineReceipt: true };
          }
          if (!selections.length && gemini) {
            realisticClick(button);
            triggered = true;
            break;
          }
          if (!selections.length) {
            realisticClick(button);
            const sentFast = await waitUntil(
              () => !stillHasPrompt() || hasStopVisible() || location.href !== expectedPageUrl,
              1600,
            );
            return { ok: true, remainingTextLen: sentFast ? 0 : readInputText(el).length };
          }
          nativeSelections = confirmSelections();
          realisticClick(button);
          triggered = true;
          break;
        }
        await sleep(75);
      }
      if (!triggered && richGemini && location.href === expectedPageUrl && stillHasPrompt()) {
        nativeSelections = confirmSelections();
        dispatchEnter();
        triggered = true;
      }
      if (!triggered && !inlineSubmit && adapter.submitMode === 'button_or_enter' && !selections.length && location.href === expectedPageUrl && stillHasPrompt()) {
        confirmInlineTools();
        dispatchEnter();
        triggered = true;
      }
      if (!triggered) throw Error(`${adapter.name || 'Chrome'} 发送按钮尚未就绪`);
      if (nativeReceipt || gemini) {
        const posted = () => postedMatches() > beforePosted;
        // A new matching user turn acknowledges delivery. The reply watch can follow
        // later URL changes without holding up incoming text.
        const accepted = await waitUntil(posted, 6500);
        if (!accepted && nativeReceipt) throw Error('网页尚未确认收到带原生选项的消息，请检查该网页会话后再重试。');
        if (gemini && !accepted && stillHasPrompt() && !hasStopVisible() && location.href === expectedPageUrl) {
          throw Error('Gemini 网页仍保留这条草稿，尚未确认送达。');
        }
        return { ok: true, accepted, currentUrl: location.href, nativeSelections };
      }
      const confirmed = () => {
        const current = findFirstVisible(adapter.inputSelectors)?.el;
        return !current || !readInputText(current).includes(snippet) || location.href !== expectedPageUrl;
      };
      if (!confirmed()) {
        await new Promise(resolve => {
          const stop = () => { observer.disconnect(); clearTimeout(timer); resolve(); };
          const observer = new MutationObserver(() => { if (confirmed()) stop(); });
          const timer = setTimeout(stop, 3500);
          observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        });
      }
      if (!confirmed()) throw Error('Chrome still shows the unsent message. The native selection was retained in the draft.');
      return { ok: true, nativeSelections };
    }
    const mode = adapter.submitMode || 'button_or_enter';
    if (mode === 'cmd_enter_or_button') {
      const clicked = await tryClickSend(1800);
      if (!clicked) {
        dispatchEnter(true);
        await waitUntil(() => !stillHasPrompt(), 280);
      }
    } else if (mode === 'enter_or_button') {
      dispatchEnter(false);
      await waitUntil(() => !stillHasPrompt(), 300 + Math.floor(Math.random() * 401));
      if (stillHasPrompt()) await tryClickSend(1500);
    } else {
      const clicked = await tryClickSend(2400);
      if (!clicked) {
        dispatchEnter(false);
        await waitUntil(() => !stillHasPrompt(), 280);

      }
    }

    if (stillHasPrompt()) await waitUntil(() => !stillHasPrompt(), 1400);

    return { ok: true, remainingTextLen: readInputText(el).length };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    if (submission && globalThis.aexusCurrentSubmission === submission) delete globalThis.aexusCurrentSubmission;
  }
}

async function nativeComposerOptions(tabId, params) {
  if (!managedTabIds.has(tabId)) throw Error('Use an Aexus relay tab to open the native picker.');
  const tab = await chrome.tabs.get(tabId);
  if (tab.url !== params.expectedPageUrl) throw Error('The provider changed conversations.');
  return withRelayTabActivity(tabId, async () => {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['composer-options.js'] });
    const results = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN',
      func: async input => {
        try { return { ok: true, options: await globalThis.aexusNativeComposer.query(input) }; }
        catch (error) { return { ok: false, error: error.message }; }
      }, args: [params] });
    const result = results?.[0]?.result;
    if (!result?.ok) throw Error(result?.error || 'The native composer did not answer.');
    return result.options;
  });
}

async function sendTabOp(tabId, op, params = {}) {
  await restoreRelayTabs;
  if (!managedTabIds.has(tabId)) throw Error('The relay tab is no longer available.');
  if (op === 'composerOptions') return { ok: true, data: await nativeComposerOptions(tabId, params) };
  if (op === 'chatgptResearchPanel') return { ok: true, data: await chatGptResearchPanel(tabId, params.url) };
  if (op === 'grokReplyDocument') {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['grok-documents.js'] });
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: async request => {
        try { return { ok: true, data: await globalThis.aexusGrokReplyDocument(request) }; }
        catch (error) { return { ok: false, error: error.message }; }
      },
      args: [params],
    });
    if (!result?.result) throw Error('Grok 网页未返回文档。');
    return result.result;
  }
  if (op === 'injectAndSubmit' || op === 'injectAndSubmitNative') {
    if (pendingSubmissions.has(tabId)) throw Error('此网页仍在准备上一条消息。');
    const pending = { id: crypto.randomUUID(), stopped: false };
    pendingSubmissions.set(tabId, pending);
    try {
      return await withRelayTabActivity(tabId, async () => {
        if (pending.stopped) throw Error('发送已停止');
        if (params.accountId) {
          if (params.adapter?.id !== 'claude_code') throw Error('Account selection requires the Claude portal.');
          await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['claude-account.js'] });
        }
        if (params.selections?.length || params.adapter?.toolButtons?.some(tool => tool.inlineComposerSelector && params.tools?.includes(tool.id))) {
          await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['composer-options.js'] });
        }
        if (pending.stopped) throw Error('发送已停止');
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: mainWorldInjectAndSubmit,
          args: [{ ...params, nativeReceipt: op === 'injectAndSubmitNative', submissionId: pending.id }],
        });
        const out = results?.[0]?.result;
        return out?.ok === false ? { ok: false, error: out.error || '提交失败' } : { ok: true, data: out || { ok: true } };
      }, params.singleSubmit ? 0 : 20);
    } finally {
      await pending.stopping;
      pendingSubmissions.delete(tabId);
    }
  }
  if (op === 'stopGenerating') {
    const pending = pendingSubmissions.get(tabId);
    if (pending) {
      pending.stopped = true;
      pending.stopping ??= (async () => {
        const [result] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: id => {
          globalThis.aexusStoppedSubmissionId = id;
          const submission = globalThis.aexusCurrentSubmission;
          if (submission?.id !== id) return false;
          const beforeDispatch = !submission.dispatched;
          submission.controller.abort(Error('发送已停止'));
          return beforeDispatch;
        }, args: [pending.id] });
        if (!result?.result || !managedTabIds.has(tabId)) return false;
        // A fresh managed tab reopens the same conversation without the cancelled draft's files.
        await chrome.tabs.remove(tabId);
        return true;
      })().catch(() => false);
      if (await pending.stopping) return { ok: true, data: { stopped: true, retired: true } };
    }
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await chrome.tabs.sendMessage(tabId, { op, params });
    } catch (err) {
      lastErr = err;
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) throw new Error('Tab closed');
      const url = String(tab.url || '');
      if (
        op === 'inspectPage' &&
        /accounts\.google\.com|\/sign_in|\/login|auth\.openai\.com|accounts\.x\.ai/i.test(url)
      ) {
        return {
          ok: true,
          data: {
            url,
            title: tab.title || '',
            bodyText: '',
            hasTurnstile: false,
            hasInput: false,
            hasLoginPrompt: true,
            hasLoggedInMarker: false,
            hasLocalStorageAuth: false,
          },
        };
      }
      await chrome.scripting
        .executeScript({ target: { tabId }, files: ['dom-to-markdown.js', 'copilot-conversation.js', 'content.js'] })
        .catch(() => {});
      await sleep(45 + attempt * 85);
    }
  }
  throw lastErr || new Error('Failed to communicate with tab');
}

async function updateResponseWatch(socket, protocolVersion, tabId, op, params) {
  if (op === 'stopResponseWatch') {
    if (responseWatches.get(tabId)?.id !== params.watchId) return { ok: true };
    responseWatches.delete(tabId);
    const stopped = await sendTabOp(tabId, op, params);
    await foldIdleRelayWindows();
    return stopped;
  }
  const watch = { socket, protocolVersion, id: params.watchId, provider: params.adapter?.id };
  responseWatches.set(tabId, watch);
  try {
    const result = await sendTabOp(tabId, op, params);
    if (!result?.ok) throw Error(result?.error || 'Chrome could not watch the reply');
    return result;
  } catch (error) {
    if (responseWatches.get(tabId) === watch) responseWatches.delete(tabId);
    throw error;
  }
}

const MAX_FETCH_IMAGE_BYTES = 15 * 1024 * 1024;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function sniffImageMime(bytes, contentType = '') {
  const headerMime = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (/^image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|svg\+xml)$/.test(headerMime)) {
    return headerMime === 'image/jpg' ? 'image/jpeg' : headerMime;
  }
  if (bytes.length >= 12) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (
      String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
    ) {
      return 'image/webp';
    }
    if (String.fromCharCode(...bytes.slice(0, 4)) === 'GIF8') return 'image/gif';
    if (String.fromCharCode(...bytes.slice(4, 12)).includes('ftypavif')) return 'image/avif';
  }
  return '';
}

async function fetchImageDataUrl({ url, tabId } = {}) {
  const rawUrl = String(url || '').trim();
  if (!rawUrl) return { ok: false, error: 'Missing image URL' };
  const isBlob = rawUrl.startsWith('blob:');
  if (!isBlob) {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { ok: false, error: 'Invalid image URL' };
    }
    const isLocalHttp =
      parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (parsed.protocol !== 'https:' && !isLocalHttp) {
      return { ok: false, error: 'Only https or localhost image URLs are allowed' };
    }
  }

  // 1. Try direct fetch in MV3 Service Worker with Chrome session cookies
  if (!isBlob) {
    try {
      const response = await fetch(rawUrl, { credentials: 'include' });
      if (response.ok) {
        const buf = await response.arrayBuffer();
        if (buf.byteLength > 0 && buf.byteLength <= MAX_FETCH_IMAGE_BYTES) {
          const mimeType = sniffImageMime(new Uint8Array(buf.slice(0, 16)), response.headers.get('content-type') || '');
          if (mimeType) {
            const base64 = arrayBufferToBase64(buf);
            return { ok: true, dataUrl: `data:${mimeType};base64,${base64}`, mimeType };
          }
        } else if (buf.byteLength > MAX_FETCH_IMAGE_BYTES) {
          return { ok: false, error: 'Image exceeds 15MB limit' };
        }
      }
    } catch {}
  }

  // 2. Fallback: fetch inside the managed tab context (for blob: URLs or Referer/origin-bound CDNs)
  const numericTabId = Number(tabId);
  if (Number.isInteger(numericTabId) && managedTabIds.has(numericTabId)) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: numericTabId },
        world: 'MAIN',
        args: [rawUrl, MAX_FETCH_IMAGE_BYTES],
        func: async (targetUrl, maxBytes) => {
          try {
            const res = await fetch(targetUrl, { credentials: 'include' });
            if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
            const blob = await res.blob();
            if (!blob.size) return { ok: false, error: 'Empty image body' };
            if (blob.size > maxBytes) return { ok: false, error: 'Image exceeds 15MB limit' };
            const dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ''));
              reader.onerror = () => reject(new Error('FileReader failed'));
              reader.readAsDataURL(blob);
            });
            const mimeMatch = dataUrl.match(/^data:([^;]+);base64,/i);
            const mimeType = (mimeMatch?.[1] || blob.type || '').toLowerCase();
            if (!mimeType.startsWith('image/')) return { ok: false, error: 'Not an image response' };
            return { ok: true, dataUrl, mimeType };
          } catch (err) {
            return { ok: false, error: err?.message || String(err) };
          }
        },
      });
      const out = results?.[0]?.result;
      if (out?.ok && out.dataUrl) return out;
      if (out?.error) return { ok: false, error: out.error };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  return { ok: false, error: 'Image URL is unreachable' };
}

const ALLOWED_COOKIE_DOMAINS = [
  'chatgpt.com',
  'openai.com',
  'grok.com',
  'x.ai',
  'x.com',
  'gemini.google.com',
  'google.com',
  'googleusercontent.com',
  'cursor.com',
  'cursor.sh',
  'workos.com',
  'doubao.com',
  'bytedance.com',
  'qianwen.com',
  'tongyi.aliyun.com',
  'aliyun.com',
  'qwen.ai',
  'kimi.com',
  'kimi.ai',
  'moonshot.cn',
  'claude.ai',
  'claude.com',
  'anthropic.com',
  'deepseek.com',
  'chat.deepseek.com',
];

const SKIPPED_COOKIE_NAMES = new Set(['cf_clearance', '__cf_bm', '_cfuvid']);

function normalizeCookieDomain(raw) {
  return String(raw || '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
}

function isAllowedCookieDomain(domain) {
  if (!domain || !/^[a-z0-9.-]+$/.test(domain)) return false;
  return ALLOWED_COOKIE_DOMAINS.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}

async function handleGetCookies({ domains } = {}) {
  if (!chrome.cookies?.getAll) {
    throw new Error('Chrome cookies API is unavailable; reload the extension.');
  }
  const safeDomains = [];
  const seenDomains = new Set();
  for (const raw of Array.isArray(domains) ? domains : []) {
    const normalized = normalizeCookieDomain(raw);
    if (!isAllowedCookieDomain(normalized) || seenDomains.has(normalized)) continue;
    seenDomains.add(normalized);
    safeDomains.push(normalized);
  }

  const cookies = [];
  const seenKeys = new Set();
  const absorbCookies = (list) => {
    for (const c of list || []) {
      if (!c || typeof c.name !== 'string' || SKIPPED_COOKIE_NAMES.has(c.name)) continue;
      if (!isAllowedCookieDomain(normalizeCookieDomain(c.domain))) continue;
      const key = `${c.domain}|${c.path}|${c.name}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      cookies.push({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        sameSite: String(c.sameSite || 'unspecified'),
        ...(typeof c.expirationDate === 'number' ? { expirationDate: c.expirationDate } : {}),
        hostOnly: Boolean(c.hostOnly),
        session: Boolean(c.session),
      });
    }
  };
  for (const domain of safeDomains) {
    absorbCookies(await chrome.cookies.getAll({ domain }).catch(() => []));
    absorbCookies(await chrome.cookies.getAll({ url: `https://${domain}/` }).catch(() => []));
    absorbCookies(await chrome.cookies.getAll({ url: `http://${domain}/` }).catch(() => []));
  }
  const localStorageOut = {};
  if (safeDomains.some((d) => d === 'deepseek.com' || d === 'chat.deepseek.com')) {
    try {
      const dsTabs = await chrome.tabs.query({ url: 'https://chat.deepseek.com/*' });
      let tabId = dsTabs?.[0]?.id;
      let tempTabId = null;
      if (tabId == null) {
        const created = await createRelayTab('https://chat.deepseek.com/');
        tempTabId = created?.tabId ?? null;
        tabId = tempTabId;
        if (tabId != null) await waitForTabComplete(tabId, 4500);
      }
      if (tabId != null) {
        const res = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            try { return localStorage.getItem('userToken') || ''; } catch { return ''; }
          },
        }).catch(() => []);
        const val = res?.[0]?.result;
        if (typeof val === 'string' && val.trim()) {
          localStorageOut.userToken = val.trim();
        }
      }
      if (tempTabId != null) await closeRelayTab(tempTabId).catch(() => {});
    } catch {}
  }
  return {
    cookies,
    count: cookies.length,
    ...(Object.keys(localStorageOut).length ? { localStorage: localStorageOut } : {}),
  };
}

async function confirmResearchRpc({ tabId, providerId, adapter } = {}) {
  const numericTabId = Number(tabId);
  if (!managedTabIds.has(numericTabId)) {
    return { ok: false, confirmed: false, error: 'The relay tab is no longer available.' };
  }
  const res = await withRelayTabActivity(numericTabId, () => sendTabOp(numericTabId, 'confirmResearch', { providerId, adapter: adapter || { id: providerId } }), 20);
  if (!res?.ok) {
    return { ok: false, confirmed: false, error: res?.error || 'Failed to confirm research plan' };
  }
  const data = res.data || {};
  return {
    ok: true,
    confirmed: Boolean(data.confirmed),
    ...(data.label ? { label: data.label } : {}),
    ...(data.error ? { error: data.error } : {}),
  };
}

async function handleRpc(socket, contract, msg) {
  const { id, method, params = {} } = msg;
  const reply = (payload) => {
    if (socket === ws && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        id, ...payload, ...(msg.protocolVersion === undefined ? {} : { protocolVersion: contract.version }),
      }));
    }
  };

  try {
    if (msg.protocolVersion !== undefined && msg.protocolVersion !== contract.version) throw Error('Unsupported Chrome relay protocol version.');
    if (!Object.hasOwn(contract.methods, method)) throw Error(`Unknown RPC method: ${method}`);
    if (method === 'tabOp' && !Object.hasOwn(contract.tabOperations, params.op)) throw Error('Unknown Chrome tab operation.');
    if (method === 'botPage' && !Object.hasOwn(contract.botOperations, params.operation)) throw Error('Unknown Chrome Bot operation.');
    await restoreRelayTabs;
    let result;
    switch (method) {
      case 'ping':
        result = { ok: true, ts: Date.now(), managedTabs: managedTabIds.size, relayWindows: (await relayMarkers()).length + overflowWindows.size };
        break;
      case 'setConfig': {
        await saveWsConfig(params);
        reply({ ok: true, result: { ok: true } });
        setTimeout(() => {
          if (ws !== socket) return;
          socket.close();
          ws = null;
          connectWs();
        }, 50);
        return;
      }
      case 'createTab':
        result = await createRelayTab(params.url || 'about:blank');
        break;
      case 'openBotPage':
        result = await openBotPage(params.provider, params.url);
        break;
      case 'botPage':
        result = await onBotPage(params);
        break;
      case 'navigateTab':
        result = await navigateRelayTab(Number(params.tabId), params.url, params);
        break;
      case 'closeTab':
        result = await closeRelayTab(Number(params.tabId));
        break;
      case 'cleanupTabs':
        result = await cleanupRelayTabs();
        break;
      case 'fetchImageDataUrl':
        result = await fetchImageDataUrl(params);
        break;
      case 'confirmResearch':
        result = await confirmResearchRpc(params);
        break;
      case 'getCookies':
        result = await handleGetCookies(params);
        break;
      case 'tabOp': {
        const tabId = Number(params.tabId);
        if (!managedTabIds.has(tabId)) throw Error('The relay tab is no longer available.');
        const run = () => sendTabOp(tabId, params.op, params.params || {});
        if (['startResponseWatch', 'stopResponseWatch'].includes(params.op)) {
          result = await updateResponseWatch(socket, contract.version, tabId, params.op, params.params || {});
        } else if (
          params.op === 'readModels' ||
          params.op === 'switchModel' ||
          params.op === 'readEfforts' ||
          params.op === 'switchEffort' ||
          params.op === 'toggleTool' ||
          params.op === 'grokReplyDocument' ||
          params.op === 'confirmResearch' ||
          (params.op === 'extractMeta' && params.params?.probeToolMenu)
        ) {
          result = await withRelayTabActivity(tabId, run, 20);
        } else result = await run();
        break;
      }
      case 'reloadExtension':
        reply({ ok: true, result: { reloading: true } });
        setTimeout(() => chrome.runtime.reload(), 150);
        return;
      default:
        throw new Error(`Unknown RPC method: ${method}`);
    }
    reply({ ok: true, result });
  } catch (err) {
    const message = err?.message || String(err);
    reply({ ok: false, error: msg.protocolVersion === undefined ? message : { code: 'CHROME_RELAY_OPERATION_FAILED', message } });
  }
}

async function connectWs() {
  if (connecting) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  connecting = true;
  clearTimeout(reconnectTimer);

  let socket, contract;
  try {
    const [targetUrl, definition] = await Promise.all([resolveWsUrl(), protocol]);
    contract = definition;
    socket = new WebSocket(targetUrl);
    ws = socket;
  } catch {
    connecting = false;
    scheduleReconnect();
    return;
  }

  let wasConnected = false;
  socket.onopen = () => {
    if (ws !== socket) return socket.close();
    connecting = false;
    wasConnected = true;
    const canExportCookies = Boolean(chrome.cookies?.getAll);
    const capabilities = Array.isArray(contract.capabilities)
      ? contract.capabilities.filter((cap) => cap !== 'cookieExport' || canExportCookies)
      : [];
    if (canExportCookies && !capabilities.includes('cookieExport')) {
      capabilities.push('cookieExport');
    }
    socket.send(JSON.stringify({
      type: 'hello',
      client: contract.client,
      version: chrome.runtime.getManifest().version,
      protocolVersion: contract.version,
      implementation: 76,
      capabilities,
    }));
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (ws === socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'heartbeat' }));
      }
    }, 18000);
  };

  socket.onmessage = (event) => {
    if (ws !== socket) return;
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (Number.isSafeInteger(msg?.id) && typeof msg?.method === 'string') {
      void handleRpc(socket, contract, msg);
    }
  };

  socket.onclose = () => {
    for (const [tabId, watch] of responseWatches) {
      if (watch.socket !== socket) continue;
      responseWatches.delete(tabId);
      void chrome.tabs.sendMessage(tabId, { op: 'stopResponseWatch', params: { watchId: watch.id } }).catch(() => {});
    }
    if (ws !== socket) return;
    connecting = false;
    clearInterval(pingTimer);
    ws = null;
    scheduleReconnect(wasConnected ? 180 : 2000);
  };

  socket.onerror = () => {
    if (ws === socket) socket.close();
  };
}

function scheduleReconnect(delay = 2000) {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectWs, delay);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'responseUpdate') {
    const tabId = sender.tab?.id;
    const watch = responseWatches.get(tabId);
    const ok = sender.id === chrome.runtime.id && sender.frameId === 0 && managedTabIds.has(tabId) &&
      watch && watch.id === msg.watchId && watch.socket === ws && ws?.readyState === WebSocket.OPEN;
    if (ok) ws.send(JSON.stringify({ ...msg, tabId, protocolVersion: watch.protocolVersion }));
    sendResponse({ ok });
    return false;
  }
  if (msg?.type === 'setWsConfig') {
    (async () => {
      try {
        await saveWsConfig(msg);
        try {
          ws?.close();
        } catch {}
        ws = null;
        await connectWs();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }
  return false;
});

// Keep MV3 Service Worker alive cleanly (Chrome minimum alarm period is 0.5 min)
chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    connectWs();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  overflowWindows.delete(tabId);
  responseWatches.delete(tabId);
  if (managedTabIds.delete(tabId)) {
    void rememberRelayTabs();
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'tabClosed', tabId }));
  }
  for (const [url, id] of botTabs) if (id === tabId) botTabs.delete(url);
});

chrome.windows.onRemoved.addListener((winId) => {
  if (winId === relayWindowId) {
    relayWindowId = null;
  }
});

chrome.runtime.onStartup.addListener(connectWs);
chrome.runtime.onInstalled.addListener(connectWs);
connectWs();
