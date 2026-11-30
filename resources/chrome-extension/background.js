/**
 * Aexus Bot Chats Relay MV3 Service Worker — Zero-Allow Forever Chrome Transport.
 * Connects to Aexus Bot's local WebSocket bridge (default ws://127.0.0.1:19528/ext-ws,
 * configurable via chrome.storage.local wsPort/wsUrl) and manages all AI tabs inside
 * a single minimized background window (0 focus steals, 0 Allow popups!).
 */

const DEFAULT_WS_PORT = 19528;
const DEFAULT_WS_PATH = '/ext-ws';
const KEEPALIVE_ALARM = 'aexus-chats-relay-keepalive';
const protocol = fetch(chrome.runtime.getURL('relay-protocol.json')).then(response => response.json());
const providerOrigins = new Set(chrome.runtime.getManifest().host_permissions.map(pattern => new URL(pattern).origin));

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
  const tab = await chrome.tabs.create({ windowId, url, active: false });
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

async function navigateRelayTab(tabId, url, { waitMs = 900, maxLoadWaitMs = 5000 } = {}) {
  await restoreRelayTabs;
  if (!managedTabIds.has(tabId)) throw Error('The relay tab is no longer available.');
  await chrome.tabs.update(tabId, { url: relayPageUrl(url) });
  await waitForTabComplete(tabId, maxLoadWaitMs);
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
  await chrome.tabs.update(tabId, { active: true });
  const target = await perform('prepareSend');
  const submitted = await sendTabOp(tabId, 'injectAndSubmit', {
    adapter: {
      inputSelectors: ['[data-aexus-bot-input]'],
      sendSelectors: ['[data-aexus-bot-send]'],
      submitMode: 'button_only',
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
}

/**
 * Executed directly inside the page's MAIN world (same JS realm as React, Angular Zone.js,
 * Quill, ProseMirror, TipTap, Slate, Lexical — 100% CSP-safe, zero eval, zero ISOLATED->MAIN stripping!).
 */
async function mainWorldInjectAndSubmit(params) {
  try {
    const { adapter, prompt = '', files = [], expectedPageUrl, singleSubmit = false, selections = [], nativeReceipt = false } = params || {};
    if (expectedPageUrl && location.href !== expectedPageUrl) throw Error('The Bot page changed before sending.');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };

    const findFirstVisible = (selectors = []) => {
      for (const sel of selectors) {
        try {
          for (const el of document.querySelectorAll(sel)) {
            if (isVisible(el)) return { el, selector: sel };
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
      const selectors = selections.length && adapter.id === 'gemini'
        ? ['button.send-button','.send-button-container button','button[aria-label="Send message" i]','button[aria-label="Send prompt" i]','button[aria-label="Submit" i]','button[aria-label="发送消息"]','button[aria-label="发送"]','button[aria-label="提交"]']
        : adapter.sendSelectors || [];
      for (const sel of selectors) {
        try {
          for (const btn of document.querySelectorAll(sel)) {
            const disabled =
              Boolean(btn.disabled) ||
              btn.getAttribute('aria-disabled') === 'true' ||
              /ds-button--disabled|\bdisabled\b/i.test(String(btn.className || ''));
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
      const composerForm = foundInput?.el?.closest('form, [class*="composer"], [class*="input"], footer');
      const getComposerText = () => {
        const form = composerForm || document.body;
        return (form?.innerText || '').slice(0, 1500);
      };
      const countAttachments = () =>
        document.querySelectorAll(
          'img, ms-image-chunk, ms-media-chunk, ms-file-chunk, [data-testid*="attachment"], [data-testid*="file-tile"], [class*="attachment"], [class*="upload-item"], [class*="file-card"], button[aria-label*="Remove file" i], button[aria-label*="移除"], button[aria-label*="删除图片"], button[aria-label*="Remove image" i]'
        ).length;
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
        if (!foundInput?.el) return false;
        foundInput.el.focus();
        const pasteEvent = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
        foundInput.el.dispatchEvent(pasteEvent);
        await sleep(1300);
        const quotaErr = checkQuotaAlert();
        if (quotaErr) throw new Error(`${adapter.name} 附件上传受限：${quotaErr}`);
        return hasAttached();
      };

      const tryFileInput = async () => {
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
          try {
            inp.files = dt.files;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
            await sleep(1200);
            const quotaErr = checkQuotaAlert();
            if (quotaErr) throw new Error(`${adapter.name} 附件上传受限：${quotaErr}`);
            if (hasAttached()) return true;
          } catch (e) {
            if (String(e?.message || '').includes('附件上传受限')) throw e;
          }
        }
        return false;
      };

      if (singleSubmit) {
        if (!composerForm || !foundInput?.el) throw Error('Chrome has no verified Bot attachment composer.');
        await tryPasteFiles();
        if (!files.every(file => getComposerText().includes(file.name))) {
          throw Error('Chrome did not confirm the attachments in this Bot composer.');
        }
        attached = true;
      } else if (['chatgpt', 'gemini', 'qwen', 'aistudio'].includes(adapter.id)) {
        attached = await tryPasteFiles();
        if (!attached) attached = await tryFileInput();
      } else {
        attached = await tryFileInput();
        if (!attached) attached = await tryPasteFiles();
      }

      if (!attached && foundInput?.el) {
        const dropTarget = foundInput.el.closest('form, [class*="composer"], [class*="input"], main') || document.body;
        dropTarget.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dropTarget.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dropTarget.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        await sleep(1300);
        if (!hasAttached() && dropTarget !== document.body) {
          document.body.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
          document.body.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
          document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
          await sleep(1100);
        }
        const quotaErr = checkQuotaAlert();
        if (quotaErr) throw new Error(`${adapter.name} 附件上传受限：${quotaErr}`);
      }
    }

    // 2. Focus & inject prompt natively in MAIN world
    const found = findFirstVisible(adapter.inputSelectors);
    if (!found?.el || expectedPageUrl && location.href !== expectedPageUrl) throw new Error(`${adapter.name || 'Bot'} 输入框未就绪`);
    const el = found.el;
    const isCE = el.getAttribute('contenteditable') === 'true' || el.isContentEditable;

    realisticClick(el);
    el.focus();
    if (!singleSubmit) await sleep(80);

    if (selections.length) {
      await globalThis.aexusNativeComposer.apply({ el, selections, expectedPageUrl, prompt });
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

        try {
          placeCaretInside();
          if (hadExisting) document.execCommand('delete', false);
          const dt = new DataTransfer();
          dt.setData('text/plain', prompt);
          el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
        } catch {}
        if (!singleSubmit || !readInputText(el) || !findEnabledSendBtn()) await sleep(160);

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
          await sleep(160);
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
          await sleep(180);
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
        if (!singleSubmit || !findEnabledSendBtn()) await sleep(200);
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
      const txt = readInputText(el);
      return Boolean(txt.length > 0 && (!snippet || txt.includes(snippet)));
    };

    const tryClickSend = async (maxWaitMs = 2400) => {
      const deadline = Date.now() + maxWaitMs;
      while (Date.now() < deadline) {
        const btn = findEnabledSendBtn();
        if (btn) {
          realisticClick(btn);
          await sleep(380);
          if (stillHasPrompt()) {
            btn.click();
            await sleep(250);
          }
          return true;
        }
        await sleep(120);
      }
      return false;
    };

    const dispatchEnter = (metaKey = false) => {
      const ev = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, metaKey, ctrlKey: false, bubbles: true, cancelable: true };
      el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown', ev));
      el.dispatchEvent(new KeyboardEvent('keypress', ev));
      el.dispatchEvent(new KeyboardEvent('keyup', ev));
    };

    if (singleSubmit || selections.length) {
      const richGemini = selections.length && adapter.id === 'gemini';
      const deadline = Date.now() + (richGemini ? 1400 : 3000);
      let triggered = false;
      let nativeSelections;
      const confirmSelections = () => {
        const current = findFirstVisible(adapter.inputSelectors)?.el;
        if (!current) throw Error('The native composer changed before sending.');
        return globalThis.aexusNativeComposer.confirm(current, selections);
      };
      while (Date.now() < deadline) {
        if (location.href !== expectedPageUrl) throw Error('发送前网页会话已切换');
        const button = findEnabledSendBtn();
        if (button && (!prompt || stillHasPrompt())) {
          if (!selections.length) { button.click(); return { ok: true }; }
          nativeSelections = confirmSelections();
          realisticClick(button);
          triggered = true;
          break;
        }
        await sleep(120);
      }
      if (!triggered && richGemini && location.href === expectedPageUrl && stillHasPrompt()) {
        nativeSelections = confirmSelections();
        dispatchEnter();
        triggered = true;
      }
      if (!triggered) throw Error(`${adapter.name || 'Chrome'} 发送按钮尚未就绪`);
      // The tools were visible and the send action was dispatched. Some providers
      // acknowledge the outgoing message later; Core follows the conversation once.
      if (nativeReceipt) return { ok: true, nativeSelections };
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
      if (!clicked || stillHasPrompt()) {
        dispatchEnter(true);
        await sleep(300);
      }
    } else if (mode === 'enter_or_button') {
      dispatchEnter(false);
      await sleep(320);
      if (stillHasPrompt()) await tryClickSend(1500);
    } else {
      const clicked = await tryClickSend(2400);
      if (!clicked || stillHasPrompt()) {
        dispatchEnter(false);
        await sleep(320);
        if (stillHasPrompt()) await tryClickSend(1200);
      }
    }

    await sleep(280);
    if (stillHasPrompt()) {
      const retryBtn = findEnabledSendBtn();
      if (retryBtn) realisticClick(retryBtn);
      else dispatchEnter(mode === 'cmd_enter_or_button');
      await sleep(280);
    }

    return { ok: true, remainingTextLen: readInputText(el).length };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

async function nativeComposerOptions(tabId, params) {
  if (!managedTabIds.has(tabId)) throw Error('Use an Aexus relay tab to open the native picker.');
  const tab = await chrome.tabs.get(tabId);
  if (tab.url !== params.expectedPageUrl) throw Error('The provider changed conversations.');
  if (!tab.active) await chrome.tabs.update(tabId, { active: true });
  await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['composer-options.js'] });
  const results = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN',
    func: async input => {
      try { return { ok: true, options: await globalThis.aexusNativeComposer.query(input) }; }
      catch (error) { return { ok: false, error: error.message }; }
    }, args: [params] });
  const result = results?.[0]?.result;
  if (!result?.ok) throw Error(result?.error || 'The native composer did not answer.');
  return result.options;
}

async function sendTabOp(tabId, op, params = {}) {
  await restoreRelayTabs;
  if (!managedTabIds.has(tabId)) throw Error('The relay tab is no longer available.');
  if (op === 'composerOptions') return { ok: true, data: await nativeComposerOptions(tabId, params) };
  if (op === 'injectAndSubmit' || op === 'injectAndSubmitNative') {
    if (params.selections?.length) {
      await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['composer-options.js'] });
    }
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: mainWorldInjectAndSubmit,
      args: [{ ...params, nativeReceipt: op === 'injectAndSubmitNative' }],
    });
    const out = results?.[0]?.result;
    if (out && out.ok === false) {
      return { ok: false, error: out.error || '提交失败' };
    }
    return { ok: true, data: out || { ok: true } };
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
        .executeScript({ target: { tabId }, files: ['dom-to-markdown.js', 'content.js'] })
        .catch(() => {});
      await sleep(350 + attempt * 250);
    }
  }
  throw lastErr || new Error('Failed to communicate with tab');
}

async function updateResponseWatch(socket, protocolVersion, tabId, op, params) {
  if (op === 'stopResponseWatch') {
    if (responseWatches.get(tabId)?.id !== params.watchId) return { ok: true };
    responseWatches.delete(tabId);
    return sendTabOp(tabId, op, params);
  }
  const watch = { socket, protocolVersion, id: params.watchId };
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
        result = { ok: true, ts: Date.now(), managedTabs: managedTabIds.size, relayWindows: (await relayMarkers()).length };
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
      case 'tabOp':
        if (!managedTabIds.has(Number(params.tabId))) throw Error('The relay tab is no longer available.');
        if (params.op === 'injectAndSubmit' || params.op === 'injectAndSubmitNative' || params.op === 'readModels' || params.op === 'switchModel') {
          await chrome.tabs.update(Number(params.tabId), { active: true }).catch(() => {});
          if (!params.params?.singleSubmit) await sleep(60);
        }
        result = ['startResponseWatch', 'stopResponseWatch'].includes(params.op)
          ? await updateResponseWatch(socket, contract.version, Number(params.tabId), params.op, params.params || {})
          : await sendTabOp(Number(params.tabId), params.op, params.params || {});
        break;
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

  socket.onopen = () => {
    if (ws !== socket) return socket.close();
    connecting = false;
    socket.send(JSON.stringify({
      type: 'hello',
      client: contract.client,
      version: chrome.runtime.getManifest().version,
      protocolVersion: contract.version,
      implementation: 5,
      capabilities: contract.capabilities,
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
    scheduleReconnect();
  };

  socket.onerror = () => {
    if (ws === socket) socket.close();
  };
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectWs, 2000);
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
