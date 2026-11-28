/**
 * Aexus Bot Chats Relay MV3 Service Worker — Zero-Allow Forever Chrome Transport.
 * Connects to Aexus Bot's local WebSocket bridge (default ws://127.0.0.1:19527/ext-ws,
 * configurable via chrome.storage.local wsPort/wsUrl) and manages all AI tabs inside
 * a single minimized background window (0 focus steals, 0 Allow popups!).
 */

const DEFAULT_WS_PORT = 19527;
const DEFAULT_WS_PATH = '/ext-ws';
const KEEPALIVE_ALARM = 'aexus-chats-relay-keepalive';

let ws = null;
let connecting = false;
let reconnectTimer = null;
let pingTimer = null;
let relayWindowId = null;
const managedTabIds = new Set();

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

async function ensureRelayWindow() {
  if (relayWindowId !== null) {
    try {
      const win = await chrome.windows.get(relayWindowId);
      if (win && win.id) return win.id;
    } catch {
      relayWindowId = null;
    }
  }

  // Create ONE minimized background window (never steals focus, never clutters main window)
  // Note: Chrome disallows passing both `state: 'minimized'` and `focused` together!
  let win;
  try {
    win = await chrome.windows.create({
      url: 'about:blank',
      type: 'normal',
      state: 'minimized',
    });
  } catch {
    win = await chrome.windows.create({
      url: 'about:blank',
      type: 'normal',
      focused: false,
    });
    if (win?.id) {
      await chrome.windows.update(win.id, { state: 'minimized' }).catch(() => {});
    }
  }
  relayWindowId = win.id;
  return relayWindowId;
}

async function createRelayTab(url = 'about:blank') {
  const windowId = await ensureRelayWindow();
  const tab = await chrome.tabs.create({
    windowId,
    url,
    active: false,
  });
  managedTabIds.add(tab.id);
  chrome.windows.update(windowId, { state: 'minimized' }).catch(() => {});
  return { tabId: tab.id, windowId };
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
  await chrome.tabs.update(tabId, { url });
  await waitForTabComplete(tabId, maxLoadWaitMs);
  if (waitMs > 0) await sleep(waitMs);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return { ok: true, url: tab?.url || url };
}

async function closeRelayTab(tabId) {
  managedTabIds.delete(tabId);
  await chrome.tabs.remove(tabId).catch(() => {});
  return { ok: true };
}

/**
 * Executed directly inside the page's MAIN world (same JS realm as React, Angular Zone.js,
 * Quill, ProseMirror, TipTap, Slate, Lexical — 100% CSP-safe, zero eval, zero ISOLATED->MAIN stripping!).
 */
async function mainWorldInjectAndSubmit(params) {
  try {
    const { adapter, prompt = '', files = [] } = params || {};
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
      for (const sel of adapter.sendSelectors || []) {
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
      const getComposerText = () => {
        const form = foundInput?.el?.closest('form, [class*="composer"], [class*="input"], footer') || document.body;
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

      if (['chatgpt', 'gemini', 'qwen', 'aistudio'].includes(adapter.id)) {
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
    if (!found?.el) throw new Error(`${adapter.name} 输入框未就绪`);
    const el = found.el;
    const isCE = el.getAttribute('contenteditable') === 'true' || el.isContentEditable;

    realisticClick(el);
    el.focus();
    await sleep(80);

    if (prompt) {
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
        await sleep(160);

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
        await sleep(200);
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

async function sendTabOp(tabId, op, params = {}) {
  if (op === 'injectAndSubmit') {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: mainWorldInjectAndSubmit,
      args: [params],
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
        .executeScript({ target: { tabId }, files: ['content.js'] })
        .catch(() => {});
      await sleep(350 + attempt * 250);
    }
  }
  throw lastErr || new Error('Failed to communicate with tab');
}

async function handleRpc(msg) {
  const { id, method, params = {} } = msg;
  const reply = (payload) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ id, ...payload }));
    }
  };

  try {
    let result;
    switch (method) {
      case 'ping':
        result = { ok: true, ts: Date.now() };
        break;
      case 'setConfig': {
        await saveWsConfig(params);
        reply({ ok: true, result: { ok: true } });
        setTimeout(() => {
          try {
            ws?.close();
          } catch {}
          ws = null;
          connectWs();
        }, 50);
        return;
      }
      case 'createTab':
        result = await createRelayTab(params.url || 'about:blank');
        break;
      case 'navigateTab':
        result = await navigateRelayTab(Number(params.tabId), params.url, params);
        break;
      case 'closeTab':
        result = await closeRelayTab(Number(params.tabId));
        break;
      case 'cleanupTabs': {
        for (const tid of Array.from(managedTabIds)) {
          await chrome.tabs.remove(tid).catch(() => {});
        }
        managedTabIds.clear();
        if (relayWindowId !== null) {
          await chrome.windows.remove(relayWindowId).catch(() => {});
          relayWindowId = null;
        }
        result = { ok: true };
        break;
      }
      case 'tabOp':
        if (params.op === 'injectAndSubmit' || params.op === 'readModels' || params.op === 'switchModel') {
          await chrome.tabs.update(Number(params.tabId), { active: true }).catch(() => {});
          await sleep(60);
        }
        result = await sendTabOp(Number(params.tabId), params.op, params.params || {});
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
    reply({ ok: false, error: err?.message || String(err) });
  }
}

async function connectWs() {
  if (connecting) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  connecting = true;
  clearTimeout(reconnectTimer);

  let targetUrl;
  try {
    targetUrl = await resolveWsUrl();
    ws = new WebSocket(targetUrl);
  } catch {
    connecting = false;
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    connecting = false;
    ws.send(
      JSON.stringify({
        type: 'hello',
        client: 'aexus-chats-chrome-extension',
        version: '1.0.0',
      })
    );
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'heartbeat', ts: Date.now() }));
      }
    }, 18000);
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg && msg.id !== undefined && msg.method) {
      handleRpc(msg);
    }
  };

  ws.onclose = () => {
    connecting = false;
    clearInterval(pingTimer);
    ws = null;
    scheduleReconnect();
  };

  ws.onerror = () => {
    connecting = false;
    try {
      ws?.close();
    } catch {}
  };
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectWs, 2000);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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
  managedTabIds.delete(tabId);
});

chrome.windows.onRemoved.addListener((winId) => {
  if (winId === relayWindowId) {
    relayWindowId = null;
    managedTabIds.clear();
  }
});

chrome.runtime.onStartup.addListener(connectWs);
chrome.runtime.onInstalled.addListener(connectWs);
connectWs();
