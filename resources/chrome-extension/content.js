/**
 * Aexus Bot Chats Relay Content Script — 100% CSP-safe (zero eval/new Function) DOM engine
 * running natively inside logged-in Chrome AI web pages.
 */

(() => {
  if (window.__AEXUS_CHATS_CONTENT_IMPLEMENTATION__ === 5) return;
  window.__AEXUS_CHATS_CONTENT_IMPLEMENTATION__ = 5;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const isVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const s = window.getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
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

  const pressEscape = () => {
    const ev = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', ev));
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keyup', ev));
    document.dispatchEvent(new KeyboardEvent('keydown', ev));
  };

  const domToMarkdown = globalThis.aexusRelayMarkdown;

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

  const inspectPage = (adapter) => {
    const url = location.href;
    const title = document.title || '';
    const bodyText = (document.body?.innerText || '').slice(0, 3000);
    const hasTurnstile = Boolean(
      document.querySelector(
        'iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], .cf-turnstile, #challenge-running, #challenge-stage'
      )
    );
    const matchedInput = findFirstVisible(adapter.inputSelectors)?.selector || null;
    const matchedLogin = findFirstVisible(adapter.loginSelectors)?.selector || null;
    const matchedLoggedIn = findFirstVisible(adapter.loggedInSelectors)?.selector || null;
    const urlLooksLikeLogin = (adapter.loginUrlPatterns || []).some((pat) =>
      url.toLowerCase().includes(pat.toLowerCase())
    );
    let hasLocalStorageAuth = false;
    if (adapter.localStorageAuthKey) {
      try {
        hasLocalStorageAuth = Boolean(localStorage.getItem(adapter.localStorageAuthKey));
      } catch {}
    }
    return {
      url,
      title,
      bodyText,
      hasTurnstile,
      hasInput: Boolean(matchedInput),
      matchedInput,
      hasLoginPrompt: Boolean(matchedLogin) || urlLooksLikeLogin,
      matchedLogin,
      hasLoggedInMarker: Boolean(matchedLoggedIn),
      hasLocalStorageAuth,
      readyState: document.readyState,
    };
  };

  const responseSnapshot = (adapter, readNode = domToMarkdown, initialText) => {
    let messages = [];
    let matchedSelector = null;
    for (const sel of adapter.responseSelectors || []) {
      try {
        const found = Array.from(document.querySelectorAll(sel));
        const nonEmpty = found.map(readNode).filter(Boolean);
        if (nonEmpty.length > 0) {
          messages = nonEmpty;
          matchedSelector = sel;
          break;
        }
      } catch {}
    }

    if (messages.length === 0 && (adapter.assistantHeadingPatterns || []).length > 0) {
      try {
        const candidates = document.querySelectorAll('h1,h2,h3,h4,h5,h6,[class*="sr-only"],[role="heading"]');
        const containers = [];
        const userHeadingRe = /(你说：|你说:|You said:)/i;
        for (const h of candidates) {
          const txt = (h.textContent || '').trim();
          if (!txt || txt.length > 40) continue;
          const matched = adapter.assistantHeadingPatterns.some((pat) =>
            txt.toLowerCase().startsWith(pat.toLowerCase())
          );
          if (!matched) continue;
          let best = h.closest('article, section, [data-turn="assistant"], [data-testid*="conversation-turn"]');
          if (!best || (best.textContent || '').trim().length <= txt.length + 1) {
            let cur = h.parentElement;
            for (let d = 0; d < 7 && cur && cur !== document.body; d++, cur = cur.parentElement) {
              const ct = (cur.textContent || '').trim();
              if (userHeadingRe.test(ct)) break;
              best = cur;
              if (ct.length > txt.length + 2) break;
            }
          }
          if (!best) continue;
          const inner = best.querySelector('.markdown, .prose, [class*="markdown"], [class*="prose"]') || best;
          if (!containers.includes(inner)) containers.push(inner);
        }
        if (containers.length > 0) {
          messages = containers.map(readNode).filter(Boolean);
          matchedSelector = '__heading_fallback__';
        }
      } catch {}
    }

    const lastText = messages.at(-1) || '';

    let isGenerating = false;
    for (const sel of [...(adapter.stopSelectors || []), ...(adapter.streamingSelectors || [])]) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          const disabled =
            Boolean(el.disabled) ||
            el.getAttribute('aria-disabled') === 'true' ||
            /ds-button--disabled|\bdisabled\b/i.test(String(el.className || ''));
          if (isVisible(el) && !disabled) {
            isGenerating = true;
            break;
          }
        }
        if (isGenerating) break;
      } catch {}
    }

    let livePhase = '';
    if ((!lastText || isGenerating) && (initialText === undefined || lastText === initialText)) {
      const tail = (document.body?.innerText || '').slice(-900);
      if (/Searching X|正在搜索\s*X|Searching posts/i.test(tail)) livePhase = '正在实时检索 X 帖子…';
      else if (/Searching the web|正在联网搜索|正在搜索|网页搜索中/i.test(tail)) livePhase = '正在联网检索资料…';
      else if (/Thinking|正在思考|深度思考|Reasoning|Formulating/i.test(tail)) livePhase = '正在深度推理思考…';
      else if (/Analyzing|Reading|正在分析|正在读取/i.test(tail)) livePhase = '正在解析内容…';
    }

    return {
      count: messages.length,
      matchedSelector,
      lastText,
      isGenerating,
      livePhase,
      url: location.href,
    };
  };

  const responseEpoch = crypto.randomUUID();
  let responseRevision = 0;
  let observedResponse;
  let cancelResponseWait;

  const waitForResponse = ({ adapter, after, waitMs }) => {
    cancelResponseWait?.();
    const read = () => {
      const previous = observedResponse;
      const current = responseSnapshot(adapter);
      if (!previous || Object.keys(current).some(key => current[key] !== previous.value[key])) {
        observedResponse = { revision: responseEpoch + ':' + (++responseRevision), value: current };
      }
      const revision = observedResponse.revision;
      if (revision === after) return { revision };
      if (previous && previous.revision === after && current.lastText.startsWith(previous.value.lastText)) {
        const { lastText, ...state } = current;
        return { revision, patch: { ...state, append: lastText.slice(previous.value.lastText.length) } };
      }
      return { revision, snapshot: current };
    };
    const first = read();
    if (first.revision !== after) return first;
    return new Promise(resolve => {
      const finish = result => {
        cancelResponseWait = undefined;
        observer.disconnect();
        clearTimeout(deadline);
        resolve(result);
      };
      const observer = new MutationObserver(() => {
        const result = read();
        if (result.revision !== after) finish(result);
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['aria-label', 'aria-busy', 'aria-disabled', 'disabled', 'class', 'data-state', 'data-status'] });
      const deadline = setTimeout(() => finish(read()), Math.min(1000, Math.max(100, Number(waitMs) || 600)));
      cancelResponseWait = () => finish({ revision: after });
    });
  };

  const responseAttributes = ['aria-label', 'aria-busy', 'aria-disabled', 'disabled', 'class',
    'data-state', 'data-status', 'data-testid', 'data-is-streaming', 'data-message-author-role',
    'data-is-only-visible-when-selected', 'hidden', 'style', 'href'];
  let responseWatch;

  const stopResponseWatch = (watchId) => {
    if (responseWatch?.id !== watchId) return;
    responseWatch.close();
    responseWatch = undefined;
  };

  const startResponseWatch = ({ adapter, watchId }) => {
    if (responseWatch) stopResponseWatch(responseWatch.id);
    const cache = new WeakMap();
    const readNode = (node) => {
      if (!cache.has(node)) cache.set(node, domToMarkdown(node));
      return cache.get(node);
    };
    const tasks = new MessageChannel();
    let scheduled = false;
    let last = responseSnapshot(adapter, readNode);
    const initialText = last.lastText;
    let sequence = 0;
    const update = () => {
      scheduled = false;
      const next = responseSnapshot(adapter, readNode, initialText);
      if (Object.keys(next).every(key => next[key] === last[key])) return;
      const { lastText, ...state } = next;
      const data = lastText.startsWith(last.lastText)
        ? { patch: { ...state, append: lastText.slice(last.lastText.length) } }
        : { snapshot: next };
      last = next;
      chrome.runtime.sendMessage({ type: 'responseUpdate', watchId, sequence: ++sequence, ...data })
        .then(reply => { if (!reply?.ok) stopResponseWatch(watchId); })
        .catch(() => stopResponseWatch(watchId));
    };
    tasks.port1.onmessage = update;
    const observer = new MutationObserver(mutations => {
      // An unchanged reply node can reuse its Markdown even when a new token
      // or an unrelated control changes elsewhere in the conversation.
      for (const mutation of mutations) {
        for (let node = mutation.target; node && node !== document.body; node = node.parentNode) {
          cache.delete(node);
        }
      }
      if (!scheduled) {
        scheduled = true;
        tasks.port2.postMessage(null);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: responseAttributes });
    responseWatch = { id: watchId, close: () => {
      observer.disconnect();
      tasks.port1.close();
      tasks.port2.close();
    }};
    return { sequence, snapshot: last };
  };

  const stopGenerating = (adapter) => {
    for (const sel of adapter?.stopSelectors || []) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          const disabled =
            Boolean(el.disabled) ||
            el.getAttribute('aria-disabled') === 'true' ||
            /ds-button--disabled|\bdisabled\b/i.test(String(el.className || ''));
          if (isVisible(el) && !disabled) {
            realisticClick(el);
            return { stopped: true, selector: sel };
          }
        }
      } catch {}
    }
    return { stopped: false };
  };

  const attachFiles = async (adapter, files = []) => {
    if (!files.length) return { uploaded: false };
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

    if (allImages && foundInput?.el && (adapter.id === 'chatgpt' || adapter.id === 'gemini' || adapter.id === 'aistudio')) {
      const prevBlobs = document.querySelectorAll('img[src^="blob:"], img[src^="data:image"]').length;
      foundInput.el.focus();
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      foundInput.el.dispatchEvent(pasteEvent);
      await sleep(1100);
      const afterBlobs = document.querySelectorAll('img[src^="blob:"], img[src^="data:image"]').length;
      if (afterBlobs > prevBlobs || pasteEvent.defaultPrevented) {
        return { uploaded: true, method: 'image_paste' };
      }
    }

    const formInputs = Array.from(document.querySelectorAll('form input[type="file"]'));
    const allInputs = formInputs.length > 0 ? formInputs : Array.from(document.querySelectorAll('input[type="file"]'));
    if (allInputs.length > 0) {
      const preferred =
        allInputs.find((i) => !i.accept || i.accept === '*' || (allImages && i.accept.includes('image'))) ||
        allInputs[allInputs.length - 1];
      try {
        preferred.files = dt.files;
        preferred.dispatchEvent(new Event('input', { bubbles: true }));
        preferred.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(1200);
        return { uploaded: true, method: 'input_files' };
      } catch {}
    }

    if (foundInput?.el) {
      foundInput.el.focus();
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      foundInput.el.dispatchEvent(pasteEvent);
      if (!pasteEvent.defaultPrevented) {
        const dropTarget = foundInput.el.closest('form, [class*="composer"], [class*="input"]') || foundInput.el;
        dropTarget.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dropTarget.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      }
      await sleep(1200);
      return { uploaded: true, method: 'paste_drop' };
    }
    return { uploaded: false };
  };

  const injectAndSubmit = async ({ adapter, prompt = '', files = [] }) => {
    if (files.length > 0) {
      await attachFiles(adapter, files);
    }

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
        try {
          if (hadExisting) {
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(el);
            sel.removeAllRanges();
            sel.addRange(range);
            document.execCommand('delete', false);
          }
          document.execCommand('insertText', false, prompt);
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
        } catch {}

        await sleep(140);

        if (!readInputText(el)) {
          try {
            el.focus();
            el.dispatchEvent(
              new InputEvent('beforeinput', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: prompt,
              })
            );
          } catch {}
          await sleep(100);
        }

        if (!readInputText(el)) {
          try {
            el.focus();
            const dt = new DataTransfer();
            dt.setData('text/plain', prompt);
            el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
          } catch {}
          await sleep(140);
        }

        if (!readInputText(el)) {
          try {
            el.classList.remove('ql-blank');
            const p = document.createElement('p');
            p.textContent = prompt;
            el.replaceChildren(p);
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(p);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
            el.dispatchEvent(
              new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: prompt })
            );
            el.dispatchEvent(
              new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt })
            );
            el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: prompt }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ', code: 'Space' }));
          } catch {}
          await sleep(180);
        }
      } else {
        const proto =
          el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, prompt);
        else el.value = prompt;
        el.dispatchEvent(
          new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: prompt })
        );
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: prompt }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ', code: 'Space' }));
        await sleep(180);
      }
    }

    if (files.length > 0) {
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

    const snippet = prompt.trim().slice(0, 8);
    const stillHasPrompt = () => {
      const txt = readInputText(el);
      return Boolean(txt.length > 0 && (!snippet || txt.includes(snippet)));
    };

    const tryClickSend = async (maxWaitMs = 2200) => {
      const deadline = Date.now() + maxWaitMs;
      while (Date.now() < deadline) {
        for (const sel of adapter.sendSelectors || []) {
          try {
            for (const btn of document.querySelectorAll(sel)) {
              const disabled =
                Boolean(btn.disabled) ||
                btn.getAttribute('aria-disabled') === 'true' ||
                /ds-button--disabled|\bdisabled\b/i.test(String(btn.className || ''));
              if (isVisible(btn) && !disabled) {
                realisticClick(btn);
                await sleep(350);
                return true;
              }
            }
          } catch {}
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
        await sleep(250);
      }
    } else if (mode === 'enter_or_button') {
      dispatchEnter(false);
      await sleep(300);
      if (stillHasPrompt()) await tryClickSend(1400);
    } else {
      const clicked = await tryClickSend(2200);
      if (!clicked || stillHasPrompt()) {
        dispatchEnter(false);
        await sleep(250);
        if (stillHasPrompt()) await tryClickSend(800);
      }
    }

    return { ok: true, remainingTextLen: readInputText(el).length };
  };

  const BAD_MODEL_RE =
    /^(聊天操作|Chat actions|More options|更多操作|打开个人资料菜单|设置|Settings|New chat|新对话)$/i;

  const findTrigger = (selectors = [], textRegex = '') => {
    for (const sel of selectors) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true') {
            return el;
          }
        }
      } catch {}
    }
    if (textRegex) {
      try {
        const re = new RegExp(textRegex, 'i');
        for (const el of document.querySelectorAll('button, [role="button"], .desktop-no-drag, [aria-haspopup], [class*="model"]')) {
          if (!isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
          const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
          if (text && text.length <= 36 && re.test(text)) return el;
        }
      } catch {}
    }
    return null;
  };

  const extractMeta = (adapter) => {
    let currentModel = '';
    const extractLabel = (el) => {
      const aria = (el.getAttribute('aria-label') || '').trim();
      const rawText = (el.innerText || el.textContent || '').trim();
      const firstLine = (rawText.split('\n').map((l) => l.trim()).filter(Boolean)[0] || '').replace(/\s+/g, ' ');
      const cnQuote = aria.match(/[“"「]([^”"」]+)[”"」]/);
      if (cnQuote && cnQuote[1] && !BAD_MODEL_RE.test(cnQuote[1].trim())) return cnQuote[1].trim();
      const colon = aria.match(/(?:Model|模式|模型)[:：]\s*(.+)$/i);
      if (colon && colon[1] && !BAD_MODEL_RE.test(colon[1].trim())) return colon[1].trim();
      if (firstLine && firstLine.length <= 42 && !BAD_MODEL_RE.test(firstLine)) return firstLine;
      if (aria && aria.length <= 42 && !BAD_MODEL_RE.test(aria)) return aria;
      return '';
    };

    const trig = findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex);
    if (trig) currentModel = extractLabel(trig);

    const tools = [];
    const seenTool = new Set();
    for (const t of adapter.toolButtons || []) {
      const found = findFirstVisible(t.selectors);
      if (found?.el || t.inMenu) {
        if (seenTool.has(t.id)) continue;
        seenTool.add(t.id);
        const el = found?.el;
        const cls = String(el?.className || '');
        const active = Boolean(
          el &&
            (el.getAttribute('aria-pressed') === 'true' ||
              el.getAttribute('aria-checked') === 'true' ||
              el.getAttribute('aria-selected') === 'true' ||
              el.getAttribute('data-state') === 'on' ||
              el.getAttribute('data-active') === 'true' ||
              el.getAttribute('data-selected') === 'true' ||
              /\bactive\b|\bselected\b|is-active|mdc-switch--selected|ant-switch-checked/i.test(cls))
        );
        tools.push({
          id: t.id,
          name: t.name,
          icon: t.icon || 'slider.horizontal.3',
          active,
          inMenu: Boolean(t.inMenu && !el),
        });
      }
    }

    const conversations = [];
    const seenUrls = new Set();
    const currentHref = location.href.split('?')[0].replace(/\/+$/, '');
    const hrefFilter = adapter.conversationHrefRegex ? new RegExp(adapter.conversationHrefRegex) : null;

    for (const sel of adapter.conversationSelectors || []) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (conversations.length >= 500) break;
          let href = el.getAttribute('href') || '';
          let title = (el.getAttribute('title') || el.innerText || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();

          if (!href && adapter.id === 'gemini') {
            const aria = el.getAttribute('aria-label') || '';
            const m = aria.match(/^[“"](.+)[”"]的更多选项$/) || aria.match(/^More options for (.+)$/i);
            if (m && m[1]) {
              title = m[1].trim();
              const row = el.closest('[data-test-id="conversation"], .conversation-items-container, li, div');
              href = row?.querySelector('a[href*="/app/"]')?.getAttribute('href') || '';
            }
          }

          if (!href && adapter.id === 'grok') {
            const aria = el.getAttribute('aria-label') || '';
            const m = aria.match(/^Actions for (.+)$/i);
            if (m && m[1]) {
              title = m[1].trim();
              let cur = el.parentElement;
              let isNonChat = false;
              for (let d = 0; d < 5 && cur && !href; d++, cur = cur.parentElement) {
                if (cur.querySelector('button[aria-label^="New chat in "]')) {
                  isNonChat = true;
                  break;
                }
                const anyLink = cur.tagName === 'A' ? cur : cur.querySelector('a[href]');
                const ah = anyLink?.getAttribute('href') || '';
                if (/\/(project|bot|workspace)/i.test(ah)) { isNonChat = true; break; }
                const link = cur.tagName === 'A' ? cur : cur.querySelector('a[href*="/c/"], a[href*="/chat/"]');
                if (link) href = link.getAttribute('href') || '';
              }
              if (!isNonChat) {
                const projBtn = Array.from(document.querySelectorAll('button[aria-label^="New chat in "]')).find(
                  (b) => (b.getAttribute('aria-label') || '').trim() === `New chat in ${title}`
                );
                if (projBtn) isNonChat = true;
              }
              if (isNonChat) continue;
            }
          }

          if (!title || title.length < 1 || title.length > 140) continue;
          if (
            /^(新聊天|新对话|新建对话|新分组|新定时任务|对话分组|云空间|千问创作|最近对话|New chat|New Bot|Library|Bots|Projects|Chats|探索|图像|资料库|插件|项目|设置|升级|登录|更多|工作台|定时任务|技能|创建新项目|最近|置顶|主对话|全部会话|历史记录|收起|展开|Show more)/i.test(
              title
            )
          ) {
            continue;
          }
          if (/[⇧⌘⌥⌃]/.test(title)) continue;

          const fullUrl = href ? new URL(href, location.origin).href : '';
          if (hrefFilter && fullUrl && !hrefFilter.test(fullUrl)) continue;
          if (hrefFilter && !fullUrl && el.tagName === 'A') continue;

          const key = fullUrl || title;
          if (seenUrls.has(key)) continue;
          seenUrls.add(key);

          const normalizedUrl = fullUrl.split('?')[0].replace(/\/+$/, '');
          conversations.push({
            id: fullUrl || `title:${title.slice(0, 60)}`,
            title: title.slice(0, 90),
            url: fullUrl,
            active: Boolean(normalizedUrl && normalizedUrl === currentHref),
          });
        }
        if (conversations.length >= 500) break;
      } catch {}
    }

    const supportsUpload = Boolean(
      document.querySelector('input[type="file"]') ||
        (adapter.uploadTriggerSelectors || []).some((sel) => {
          try {
            return Boolean(document.querySelector(sel));
          } catch {
            return false;
          }
        })
    );
    const supportsTempChat = (adapter.tempChatSelectors || []).some((sel) => {
      try {
        return Boolean(document.querySelector(sel));
      } catch {
        return false;
      }
    });

    return {
      currentModel,
      tools,
      conversations,
      supportsUpload,
      supportsTempChat,
      currentUrl: location.href,
    };
  };

  const MENU_OPTION_SELECTORS = [
    '[role="menu"] [role="menuitem"]',
    '[role="menu"] [role="menuitemradio"]',
    '[role="listbox"] [role="option"]',
    '[data-radix-popper-content-wrapper] [role="menuitem"]',
    '[data-radix-popper-content-wrapper] [role="menuitemradio"]',
    '[data-radix-popper-content-wrapper] [role="option"]',
    '[data-radix-popper-content-wrapper] button',
    '.cdk-overlay-container [role="menuitem"]',
    '.cdk-overlay-container [role="menuitemradio"]',
    '.cdk-overlay-container button.mat-mdc-menu-item',
    '.cdk-overlay-container .bard-mode-list-button',
    '[data-base-ui-portal] [role="menuitem"]',
    '[data-base-ui-portal] [role="menuitemradio"]',
    '[data-base-ui-portal] [role="option"]',
    '[data-base-ui-portal] button',
    '[role="menuitem"]',
    '[role="menuitemradio"]',
    '[role="option"]',
  ];

  const NOISE_OPTION_RE =
    /^(关闭|取消|Close|Cancel|思考等级|Model|选择模型|Models|置顶|重命名|分享|删除|归档|锁定|移至项目|Bots|New Bot|Projects|Chats|Show more|Library|All|Featured|Gemini|Live|Images|Video|Audio|Music|Agents|Gemma|star|content_copy|info|search|立即参与|立即体验|立即下载体验|下载电脑端|API 服务|升级订阅|\d+)$/i;

  const MATERIAL_ICON_RE =
    /^(spark|sparkles|bolt|info|star|check|verified|new|preview|experimental|tune|close|mic|send|search|settings|notifications|key|[a-z]+_[a-z0-9_]+)$/i;

  const readOpenMenuOptions = (extraSelectors = [], beforeSet = null, triggerRect = null) => {
    const items = [];
    const seen = new Set();
    const selectors = [...extraSelectors, ...MENU_OPTION_SELECTORS];

    const collectFrom = (selList, diffOnly = false) => {
      for (const sel of selList) {
        try {
          for (const el of document.querySelectorAll(sel)) {
            if (!isVisible(el)) continue;
            if (el.closest('nav, aside, [role="navigation"]')) continue;
            const rect = el.getBoundingClientRect();
            if (triggerRect && triggerRect.left > 320 && rect.left < 280 && rect.width < 320) continue;
            if (el.querySelector('[role="menuitem"], [role="menuitemradio"], [role="option"]')) continue;
            if (sel.includes('[tabindex]') && el.querySelector('[tabindex]')) continue;
            if (el.getAttribute('role') === 'menu' || el.getAttribute('role') === 'listbox') continue;
            const raw = (el.innerText || el.textContent || '').trim();
            if (!raw || raw.length > 360) continue;
            const lines = raw
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => l && !MATERIAL_ICON_RE.test(l));
            if (!lines.length) continue;
            const name = lines[0].slice(0, 60);
            if (seen.has(name)) continue;
            if (diffOnly && beforeSet && beforeSet.has(name)) continue;
            if (NOISE_OPTION_RE.test(name)) continue;
            seen.add(name);
            items.push({
              id: name,
              name,
              description: lines.slice(1).join(' · ').slice(0, 120),
              selected:
                el.getAttribute('aria-checked') === 'true' ||
                el.getAttribute('aria-selected') === 'true' ||
                el.getAttribute('data-selected') === 'true' ||
                Boolean(el.querySelector('svg[class*="check"], [data-icon="check"]')),
              disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true',
              el,
            });
          }
          if (!diffOnly && items.length >= 2) break;
        } catch {}
      }
    };

    collectFrom(selectors, false);
    if (items.length === 0 && beforeSet) {
      collectFrom(['[role="menuitem"]', '[role="menuitemradio"]', '[role="option"]', '[data-slot*="item"]', '[tabindex="0"]', 'button', 'li'], true);
    }
    return items.slice(0, 14);
  };

  const closeModelPanel = (adapter) => {
    pressEscape();
    if (adapter?.id === 'aistudio') {
      const closeBtn = findFirstVisible(['button[aria-label="关闭面板"]', 'button[aria-label="Close panel" i]'])?.el;
      if (closeBtn) realisticClick(closeBtn);
    }
  };

  const readModels = async (adapter) => {
    const trig = findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex);
    if (!trig) return [];
    const scrapeOnce = async () => {
      const beforeSet = new Set();
      for (const el of document.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="option"], [tabindex="0"], li')) {
        if (!isVisible(el)) continue;
        const first = ((el.innerText || el.textContent || '').trim().split('\n')[0] || '').trim();
        if (first) beforeSet.add(first.slice(0, 60));
      }
      const trigRect = trig.getBoundingClientRect();
      realisticClick(trig);
      await sleep(480);
      const opts = readOpenMenuOptions(adapter.modelOptionSelectors || [], beforeSet, trigRect);
      closeModelPanel(adapter);
      await sleep(180);
      return opts;
    };
    let opts = await scrapeOnce();
    if (opts.length === 0) {
      await sleep(350);
      opts = await scrapeOnce();
    }
    return opts.map(({ el, ...rest }) => rest);
  };

  const switchModel = async ({ adapter, modelName }) => {
    const trig = findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex);
    if (!trig) throw new Error(`${adapter.name} 当前页面未检测到模型切换入口`);
    const beforeSet = new Set();
    for (const el of document.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="option"], [tabindex="0"], li')) {
      if (!isVisible(el)) continue;
      const first = ((el.innerText || el.textContent || '').trim().split('\n')[0] || '').trim();
      if (first) beforeSet.add(first.slice(0, 60));
    }
    const trigRect = trig.getBoundingClientRect();
    realisticClick(trig);
    await sleep(480);
    const opts = readOpenMenuOptions(adapter.modelOptionSelectors || [], beforeSet, trigRect);
    const needle = String(modelName || '').trim().toLowerCase();
    const picked =
      opts.find((o) => o.name.toLowerCase() === needle) ||
      opts.find((o) => o.name.toLowerCase().includes(needle) || o.description.toLowerCase().includes(needle));
    if (!picked) {
      closeModelPanel(adapter);
      throw new Error(`未在 ${adapter.name} 模型列表中找到「${modelName}」`);
    }
    realisticClick(picked.el);
    await sleep(520);
    const meta = extractMeta(adapter);
    return {
      ok: true,
      currentModel: meta.currentModel || picked.name,
      matched: picked.name,
      tools: meta.tools,
    };
  };

  const toggleTool = async ({ adapter, toolIdOrName }) => {
    const needle = String(toolIdOrName || '').trim().toLowerCase();
    const toolCfg = (adapter.toolButtons || []).find(
      (t) =>
        t.id.toLowerCase() === needle ||
        t.name.toLowerCase() === needle ||
        (t.menuLabel && t.menuLabel.toLowerCase() === needle)
    );

    let activated = false;
    let direct = findFirstVisible(toolCfg?.selectors);
    if (!direct?.el && toolCfg?.textMatch) {
      const re = new RegExp(toolCfg.textMatch, 'i');
      const btn = Array.from(document.querySelectorAll('form button, footer button, button')).find(
        (b) => isVisible(b) && !b.disabled && re.test((b.innerText || '').trim())
      );
      if (btn) direct = { el: btn };
    }
    if (direct?.el) {
      realisticClick(direct.el);
      await sleep(320);
      activated = true;
    }

    if (!activated && adapter.toolMenuTriggerSelectors?.length) {
      const menuTrig = findTrigger(adapter.toolMenuTriggerSelectors);
      if (menuTrig) {
        realisticClick(menuTrig);
        await sleep(420);
        const label = (toolCfg?.menuLabel || toolCfg?.name || toolIdOrName).toLowerCase();
        const opts = readOpenMenuOptions();
        const picked =
          opts.find((o) => o.name.toLowerCase() === label) ||
          opts.find((o) => o.name.toLowerCase().includes(label));
        if (picked) {
          realisticClick(picked.el);
          await sleep(320);
          activated = true;
        } else {
          pressEscape();
        }
      }
    }

    if (!activated) throw new Error(`${adapter.name} 当前未找到功能「${toolIdOrName}」`);
    const meta = extractMeta(adapter);
    return {
      ok: true,
      tool: toolCfg?.name || toolIdOrName,
      tools: meta.tools,
      currentModel: meta.currentModel,
    };
  };

  const clickConversation = ({ adapter, title, exact = false }) => {
    const needle = String(title || '').trim().toLowerCase();
    const matchingTargets = new Set();
    for (const sel of adapter.conversationSelectors || []) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          let txt = (el.getAttribute('title') || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          let clickTarget = el;
          if (adapter.id === 'gemini') {
            const aria = el.getAttribute('aria-label') || '';
            const m = aria.match(/^[“"](.+)[”"]的更多选项$/) || aria.match(/^More options for (.+)$/i);
            if (m && m[1]) {
              txt = m[1].trim();
              const row = el.closest('[data-test-id="conversation"], .conversation-items-container, li, div');
              clickTarget = row?.querySelector('a, [role="button"], .conversation-title') || row || el;
            }
          }
          if (adapter.id === 'grok') {
            const aria = el.getAttribute('aria-label') || '';
            const m = aria.match(/^Actions for (.+)$/i);
            if (m && m[1]) {
              txt = m[1].trim();
              let cur = el.parentElement;
              for (let d = 0; d < 5 && cur; d++, cur = cur.parentElement) {
                const link = cur.tagName === 'A' ? cur : cur.querySelector('a[href*="/c/"], a[href*="/chat/"], [role="link"]');
                if (link) { clickTarget = link; break; }
                const sib = Array.from(cur.children).find(
                  (c) => c !== el && !c.contains(el) && (c.innerText || '').trim().toLowerCase().includes(txt.toLowerCase())
                );
                if (sib) { clickTarget = sib; break; }
              }
            }
          }
          if (adapter.id === 'qwen') {
            clickTarget = el.closest('.cursor-pointer, [class*="cursor-pointer"]') || el;
          }
          if (exact) {
            if (txt.toLowerCase() === needle && isVisible(clickTarget)) matchingTargets.add(clickTarget);
          } else if (txt && (txt.toLowerCase() === needle || txt.toLowerCase().includes(needle))) {
            realisticClick(clickTarget);
            return { clicked: true };
          }
        }
      } catch {}
    }

    if (exact && matchingTargets.size > 0) {
      if (matchingTargets.size !== 1) return { clicked: false };
      realisticClick(matchingTargets.values().next().value);
      return { clicked: true };
    }

    for (const el of document.querySelectorAll('nav a, aside a, nav li, aside li, [role="navigation"] a, [role="navigation"] button, [role="navigation"] div')) {
      const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length <= 120 && t.toLowerCase() === needle) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.left < 420) {
          if (exact) { matchingTargets.add(el.closest('a[href], button, [role="link"], [role="button"]') || el); continue; }
          realisticClick(el);
          return { clicked: true };
        }
      }
    }
    if (matchingTargets.size === 1) {
      realisticClick(matchingTargets.values().next().value);
      return { clicked: true };
    }
    return { clicked: false };
  };

  const extractHistory = (adapter) => {
    const found = [];
    const collect = (selectors, role) => {
      for (const sel of selectors || []) {
        try {
          const list = Array.from(document.querySelectorAll(sel));
          if (list.length > 0) {
            for (const el of list) {
              const text = role === 'assistant' ? domToMarkdown(el) : (el.innerText || el.textContent || '').trim();
              if (text) found.push({ el, role, text });
            }
            return true;
          }
        } catch {}
      }
      return false;
    };

    const gotUsers = collect(adapter.userMessageSelectors, 'user');
    const gotAssistants = collect(adapter.responseSelectors, 'assistant');

    if (!gotAssistants && (adapter.assistantHeadingPatterns || []).length > 0) {
      const userHeadingRe = /(你说：|你说:|You said:)/i;
      for (const h of document.querySelectorAll('h1,h2,h3,h4,h5,h6,[class*="sr-only"],[role="heading"]')) {
        const txt = (h.textContent || '').trim();
        if (!txt || txt.length > 40) continue;
        const isAssistant = adapter.assistantHeadingPatterns.some((p) => txt.toLowerCase().startsWith(p.toLowerCase()));
        const isUser = !gotUsers && userHeadingRe.test(txt);
        if (!isAssistant && !isUser) continue;
        let best = h.closest('article, section, [data-turn], [data-testid*="conversation-turn"]');
        if (!best || (best.textContent || '').trim().length <= txt.length + 1) {
          let cur = h.parentElement;
          for (let d = 0; d < 7 && cur && cur !== document.body; d++, cur = cur.parentElement) {
            const ct = (cur.innerText || '').trim();
            if (isAssistant && userHeadingRe.test(ct)) break;
            best = cur;
            if (ct.length > txt.length + 2) break;
          }
        }
        if (best) {
          const text = isAssistant ? domToMarkdown(best) : (best.innerText || '').trim();
          if (text) found.push({ el: best, role: isAssistant ? 'assistant' : 'user', text });
        }
      }
    }

    found.sort((a, b) => {
      if (a.el === b.el) return 0;
      const pos = a.el.compareDocumentPosition(b.el);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });

    const deduped = [];
    for (const item of found) {
      const prev = deduped[deduped.length - 1];
      if (prev && (prev.el.contains(item.el) || item.el.contains(prev.el))) continue;
      deduped.push(item);
    }

    return deduped.map(({ role, text }) => ({
      role,
      text:
        role === 'user'
          ? text.replace(/^(?:你说[：:\s]*|You said[：:\s]*|You(?:\n+|\s+|(?=[\u4e00-\u9fa5])))/i, '').trim()
          : text,
    }));
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const { op, params = {} } = msg || {};
    if (!op || sender.id !== chrome.runtime.id) return false;
    (async () => {
      try {
        switch (op) {
          case 'inspectPage':
            return sendResponse({ ok: true, data: inspectPage(params.adapter) });
          case 'responseSnapshot':
            cancelResponseWait?.();
            return sendResponse({ ok: true, data: responseSnapshot(params.adapter) });
          case 'waitForResponse':
            return sendResponse({ ok: true, data: await waitForResponse(params) });
          case 'startResponseWatch':
            return sendResponse({ ok: true, data: startResponseWatch(params) });
          case 'stopResponseWatch':
            stopResponseWatch(params.watchId);
            return sendResponse({ ok: true });
          case 'composerStatus': {
            const { adapter, match } = params;
            const visibleControls = [...document.querySelectorAll('button,[role="button"]')].filter(isVisible);
            const knownApproval = /^(?:allow(?:\s+(?:once|always))?|authorize|approve|sign in|connect|continue|允许(?:一次|始终)?|授权|批准|登录|连接|继续)$/i;
            const composer = findFirstVisible(adapter.inputSelectors);
            const messages = (adapter.userMessageSelectors || []).flatMap(selector => [...document.querySelectorAll(selector)]).filter(isVisible);
            const snap = responseSnapshot(adapter);
            return sendResponse({ ok: true, data: {
              hasWarmTab: true,
              hasComposer: Boolean(composer?.el),
              hasDraft: Boolean(composer?.el && readInputText(composer.el)),
              userMessageCount: new Set(messages).size,
              replyCount: snap.count,
              generating: snap.isGenerating,
              approvalControls: [...new Set(visibleControls.map(button => (button.getAttribute('aria-label') || button.innerText || '').trim()).filter(label => knownApproval.test(label)))],
              appMenuControls: visibleControls.filter(button => /^(?:plugins|apps|more|add files and more|插件|应用|更多|添加文件等内容)$/i.test((button.getAttribute('aria-label') || button.innerText || '').trim()) || button.getAttribute('data-testid') === 'composer-plus-btn')
                .slice(0, 6).map(button => ({ label: (button.getAttribute('aria-label') || button.innerText || '').trim(), testId: button.getAttribute('data-testid'), expanded: button.getAttribute('aria-expanded'), inComposer: Boolean(button.closest('form,input-container,rich-textarea')) })),
              sendControls: visibleControls.filter(button => /^(?:send(?: message| prompt)?|submit|发送(?:消息|提示)?|提交)$/i.test((button.getAttribute('aria-label') || button.innerText || '').trim()) || button.closest('.send-button-container'))
                .slice(0, 6).map(button => ({ label: (button.getAttribute('aria-label') || button.innerText || '').trim(), disabled: Boolean(button.disabled) || button.getAttribute('aria-disabled') === 'true' })),
              ...(typeof match === 'string' ? { draftMatches: Boolean(composer?.el && readInputText(composer.el).includes(match)),
                anyUserMessageMatches: messages.some(el => (el.innerText || '').includes(match)),
                lastReplyMatches: (snap.lastText || '').includes(match) } : {}),
            } });
          }
          case 'stopGenerating':
            return sendResponse({ ok: true, data: stopGenerating(params.adapter) });
          case 'injectAndSubmit':
            return sendResponse({ ok: true, data: await injectAndSubmit(params) });
          case 'extractMeta':
            return sendResponse({ ok: true, data: extractMeta(params.adapter) });
          case 'readModels':
            return sendResponse({ ok: true, data: await readModels(params.adapter) });
          case 'switchModel':
            return sendResponse({ ok: true, data: await switchModel(params) });
          case 'toggleTool':
            return sendResponse({ ok: true, data: await toggleTool(params) });
          case 'clickConversation':
            return sendResponse({ ok: true, data: clickConversation(params) });
          case 'extractHistory':
            return sendResponse({ ok: true, data: extractHistory(params.adapter) });
          case 'debugTab': {
            const inp = findFirstVisible(params.adapter?.inputSelectors);
            const snd = findFirstVisible(params.adapter?.sendSelectors);
            const fileInputs = Array.from(document.querySelectorAll('input[type="file"]')).map((i) => ({
              id: i.id || '',
              name: i.name || '',
              accept: i.accept || '',
              multiple: Boolean(i.multiple),
              inForm: Boolean(i.closest('form')),
              cls: String(i.className || '').slice(0, 60),
            }));
            const extraInspect = {
              qwenModelEl: (() => {
                for (const el of document.querySelectorAll('button, [role="button"], div, span')) {
                  const t = (el.innerText || '').trim();
                  if (/^Qwen-[\u4e00-\u9fa5A-Za-z0-9\.]+$/.test(t) && el.children.length <= 2) {
                    return { tag: el.tagName, cls: String(el.className || '').slice(0, 60), role: el.getAttribute('role') || '', aria: el.getAttribute('aria-label') || '', text: t, parentTag: el.parentElement?.tagName, parentCls: String(el.parentElement?.className || '').slice(0, 60) };
                  }
                }
                return null;
              })(),
              qwenHistorySample: (() => {
                const sc = document.querySelector('.sider-scrollbar');
                if (!sc) return [];
                return Array.from(sc.querySelectorAll('a, li, div'))
                  .filter((el) => {
                    const r = el.getBoundingClientRect();
                    const t = (el.innerText || '').trim();
                    return r.width > 40 && r.height > 15 && r.height < 60 && t.length >= 2 && t.length <= 45 && !t.includes('\n') && el.children.length <= 2;
                  })
                  .slice(0, 20)
                  .map((el) => ({ tag: el.tagName, cls: String(el.className || '').slice(0, 70), href: el.getAttribute('href') || '', text: (el.innerText || '').trim(), parentCls: String(el.parentElement?.className || '').slice(0, 70) }));
              })(),
              chatgptHeaderBtns: Array.from(document.querySelectorAll('header button, main button, [data-testid*="model"]'))
                .filter(isVisible)
                .slice(0, 12)
                .map((b) => ({ tag: b.tagName, aria: b.getAttribute('aria-label') || '', testId: b.getAttribute('data-testid') || '', text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 50) })),
              aistudioTurns: Array.from(document.querySelectorAll('ms-chat-turn')).map((t) => ({
                role: t.getAttribute('data-turn-role') || '',
                cls: String(t.className || '').slice(0, 60),
                text: (t.innerText || '').trim().slice(0, 200),
                cmarkCount: t.querySelectorAll('ms-cmark-node').length,
              })),
            };
            const visibleButtons = Array.from(document.querySelectorAll('button, [role="button"]'))
              .filter(isVisible)
              .slice(0, 25)
              .map((b) => ({
                id: b.id || '',
                aria: b.getAttribute('aria-label') || '',
                testId: b.getAttribute('data-testid') || '',
                text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 40),
                cls: String(b.className || '').slice(0, 50),
                disabled: Boolean(b.disabled) || b.getAttribute('aria-disabled') === 'true',
              }));
            return sendResponse({
              ok: true,
              data: {
                url: location.href,
                title: document.title,
                input: inp ? { selector: inp.selector, text: readInputText(inp.el) } : null,
                sendButton: snd ? { selector: snd.selector } : null,
                snap: responseSnapshot(params.adapter || {}),
                fileInputs,
                extraInspect,
                visibleButtons,
                bodyTail: (document.body?.innerText || '').slice(-700),
              },
            });
          }
          case 'getUrl':
            return sendResponse({ ok: true, data: location.href });
          default:
            return sendResponse({ ok: false, error: `Unknown op: ${op}` });
        }
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  });
})();
