import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { applicationRoot } from '../../resources'
import type { ProviderAdapter } from '../types'

const UI_CHROME_LINE_PATTERNS = [
  /^Copy code$/i,
  /^Copy$/i,
  /^Copied!?$/i,
  /^Edit$/i,
  /^Regenerate$/i,
  /^Good response$/i,
  /^Bad response$/i,
  /^Share$/i,
  /^More$/i,
  /^Listen$/i,
  /^Show drafts$/i,
  /^Show thinking$/i,
  /^Hide thinking$/i,
  /^Gemini 说$/,
  /^Gemini said$/i,
  /^ChatGPT 说：?$/,
  /^ChatGPT said:?$/,
  /^显示思路$/,
  /^隐藏思路$/,
  /^思考$/,
  /^正在思考$/,
  /^Thinking\.\.\.$/i,
  /^Model\s+\d{1,2}:\d{2}$/i,
  /^回答已完成$/,
  /^最新一条回复$/,
  /^复制代码$/,
  /^复制消息$/,
  /^复制$/,
  /^已复制$/,
  /^朗读$/,
  /^分享$/,
  /^编辑消息$/,
  /^编辑$/,
  /^来源$/,
  /^更多操作$/,
  /^重新生成$/,
]

const CHALLENGE_TEXT_PATTERNS = [
  /verify you are human/i,
  /just a moment\.\.\./i,
  /checking your browser/i,
  /cf-turnstile/i,
  /challenges\.cloudflare\.com/i,
  /attention required!\s*\|\s*cloudflare/i,
  /please complete the security check/i,
  /are you a robot/i,
]

export function cleanExtractedText(rawText: string): string {
  if (!rawText || typeof rawText !== 'string') return ''
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\[(?:post|web|cite|source):\d+\]/gi, '')
    .replace(
      /(^|\n)[ \t]*(?:js|javascript|ts|typescript|jsx|tsx|py|python|bash|sh|zsh|shell|json|yaml|yml|html|xml|css|scss|sql|swift|go|golang|rust|java|kotlin|cpp|c\+\+|csharp|php|ruby|markdown|md|plaintext|text)[ \t]*\n+(?=```)/gi,
      '$1',
    )
  const lines = normalized.split('\n')
  const cleaned: string[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed && UI_CHROME_LINE_PATTERNS.some((re) => re.test(trimmed))) {
      continue
    }
    cleaned.push(line)
  }

  return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function computeDelta(previousText: string, currentText: string): string {
  if (!currentText) return ''
  if (!previousText) return currentText
  if (currentText.startsWith(previousText)) {
    return currentText.slice(previousText.length)
  }
  let i = 0
  const maxLen = Math.min(previousText.length, currentText.length)
  while (i < maxLen && previousText.charCodeAt(i) === currentText.charCodeAt(i)) {
    i++
  }
  return currentText.slice(i)
}

export function isChallengePage(info: {
  title?: string
  url?: string
  bodyText?: string
  hasTurnstile?: boolean
} = {}): boolean {
  if (info.hasTurnstile) return true
  const combined = `${info.title || ''}\n${info.url || ''}\n${(info.bodyText || '').slice(0, 2000)}`
  return CHALLENGE_TEXT_PATTERNS.some((re) => re.test(combined))
}

export function getAllowedProviderDomains(adapter: ProviderAdapter): string[] {
  const domains = new Set<string>()
  for (const candidate of [adapter.url, adapter.newChatUrl]) {
    if (!candidate) continue
    try {
      domains.add(new URL(candidate).hostname.toLowerCase())
    } catch {}
  }
  for (const domain of adapter.allowedDomains || []) {
    if (domain && typeof domain === 'string') {
      domains.add(domain.trim().toLowerCase())
    }
  }
  return [...domains]
}

export function validateProviderUrl(adapter: ProviderAdapter, rawUrl: string): string {
  const input = String(rawUrl || '').trim()
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    throw new Error(`Invalid URL for ${adapter.id}: ${rawUrl}`)
  }
  const allowLocalCopilot = adapter.id === 'claude_code'
  const allowHttp = adapter.id === 'fixture' || allowLocalCopilot
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new Error(`Untrusted URL scheme for ${adapter.id}: ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Credentials in URL are not allowed for ${adapter.id}`)
  }
  if (allowLocalCopilot && (parsed.protocol !== 'http:' || parsed.port !== '8766')) {
    throw new Error(`Custom port is not allowed for ${adapter.id}`)
  }
  if (adapter.id !== 'fixture' && !allowLocalCopilot && parsed.port) {
    throw new Error(`Custom port is not allowed for ${adapter.id}`)
  }
  const host = parsed.hostname.toLowerCase()
  const allowed = new Set(getAllowedProviderDomains(adapter))
  if (!allowed.has(host)) {
    throw new Error(
      `Untrusted origin for ${adapter.id}: ${parsed.origin} (allowed: ${[...allowed].join(', ')})`,
    )
  }
  return parsed.toString()
}

export function buildPageInspectExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    inputSelectors: adapter.inputSelectors || [],
    loginUrlPatterns: adapter.loginUrlPatterns || [],
    loginSelectors: adapter.loginSelectors || [],
    loggedInSelectors: adapter.loggedInSelectors || [],
    responseSelectors: adapter.responseSelectors || [],
    stopSelectors: adapter.stopSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const findFirst = (selectors) => {
      for (const sel of selectors) {
        try {
          const list = document.querySelectorAll(sel);
          for (const el of list) {
            if (isVisible(el)) return sel;
          }
        } catch {}
      }
      return null;
    };

    const url = location.href;
    const title = document.title || '';
    const bodyText = (document.body?.innerText || '').slice(0, 3000);
    const hasTurnstile = Boolean(
      document.querySelector('iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], .cf-turnstile, #challenge-running, #challenge-stage')
    );

    const matchedInput = findFirst(cfg.inputSelectors);
    const matchedLogin = findFirst(cfg.loginSelectors);
    const matchedLoggedIn = findFirst(cfg.loggedInSelectors);
    const urlLooksLikeLogin = cfg.loginUrlPatterns.some((pat) => url.toLowerCase().includes(pat.toLowerCase()));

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
      readyState: document.readyState,
    };
  })()`
}

// CDP and the extension must serialize the same visible reply, including images.
function relayScript(file: string): string {
  const bundled = path.join(applicationRoot(), 'resources/chrome-extension', file)
  return readFileSync(existsSync(bundled) ? bundled : path.join(path.dirname(applicationRoot()), 'chrome-extension', file), 'utf8')
}

export function bindClaudeAccountExpression(id: string, useClaudeModel: boolean): string {
  return `(async () => {
    ${relayScript('claude-account.js')}
    globalThis.aexusVerifyClaudeAccount = await globalThis.aexusBindClaudeAccount(${JSON.stringify(id)}, ${useClaudeModel});
    return true;
  })()`
}
export const DOM_TO_MARKDOWN_SNIPPET = `const _relayDom = (function(globalThis) {
  ${relayScript('dom-to-markdown.js')}
  return {
    markdown: node => globalThis.aexusRelayMarkdown(node, true),
    extractRich: node => globalThis.aexusRelayExtractRich
      ? globalThis.aexusRelayExtractRich(node)
      : { markdown: globalThis.aexusRelayMarkdown(node, true), thinkingText: '', imageUrls: [] },
  };
})({});
const domToMarkdown = _relayDom.markdown;`

export function buildResponseSnapshotExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    id: adapter.id,
    responseSelectors: adapter.responseSelectors || [],
    assistantHeadingPatterns: adapter.assistantHeadingPatterns || [],
    stopSelectors: adapter.stopSelectors || [],
    streamingSelectors: adapter.streamingSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    ${DOM_TO_MARKDOWN_SNIPPET}
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };

    let nodes = [];
    let matchedSelector = null;
    for (const sel of cfg.responseSelectors) {
      try {
        const found = Array.from(document.querySelectorAll(sel));
        if (found.length > 0) {
          nodes = found;
          matchedSelector = sel;
          break;
        }
      } catch {}
    }

    if (nodes.length === 0 && cfg.assistantHeadingPatterns.length > 0) {
      try {
        const candidates = document.querySelectorAll('h1,h2,h3,h4,h5,h6,[class*="sr-only"],[role="heading"]');
        const containers = [];
        const userHeadingRe = /(你说：|你说:|You said:)/i;
        for (const h of candidates) {
          const txt = (h.textContent || '').trim();
          if (!txt || txt.length > 40) continue;
          const matched = cfg.assistantHeadingPatterns.some((pat) =>
            txt.toLowerCase().startsWith(pat.toLowerCase())
          );
          if (!matched) continue;

          let best = h.closest('article, section, [data-turn="assistant"], [data-testid*="conversation-turn"]');
          if (!best || (best.innerText || '').trim().length <= txt.length + 1) {
            let cur = h.parentElement;
            for (let depth = 0; depth < 7 && cur && cur !== document.body; depth++, cur = cur.parentElement) {
              const curText = (cur.innerText || '').trim();
              if (userHeadingRe.test(curText)) break;
              best = cur;
              if (curText.length > txt.length + 2) {
                break;
              }
            }
          }
          if (!best) continue;
          const inner =
            best.querySelector('.markdown, .prose, [class*="markdown"], [class*="prose"]') || best;
          if (!containers.includes(inner)) {
            containers.push(inner);
          }
        }
        if (containers.length > 0) {
          nodes = containers;
          matchedSelector = '__heading_fallback__';
        }
      } catch {}
    }

    const lastNode = nodes.length > 0 ? nodes[nodes.length - 1] : null;
    const rich = lastNode ? _relayDom.extractRich(lastNode) : { markdown: '', thinkingText: '', imageUrls: [] };
    const lastText = rich.markdown || '';
    const thinkingText = rich.thinkingText || '';
    const imageUrls = Array.isArray(rich.imageUrls) ? rich.imageUrls : [];

    let isGenerating = false;
    for (const sel of [...cfg.stopSelectors, ...cfg.streamingSelectors]) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          const disabled =
            Boolean(el.disabled) ||
            el.getAttribute('aria-disabled') === 'true' ||
            /ds-button--disabled|\\bdisabled\\b/i.test(String(el.className || ''));
          if (el.closest('[hidden], [inert], [aria-hidden="true"]') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
          if (cfg.id === 'gemini' && cfg.streamingSelectors.includes(sel) && !lastNode?.contains(el)) continue;
          if (isVisible(el) && !disabled) {
            isGenerating = true;
            break;
          }
        }
        if (isGenerating) break;
      } catch {}
    }

    let livePhase = '';
    if (isGenerating || !lastText) {
      const tail = (document.body?.innerText || '').slice(-900);
      if (/Searching X|正在搜索\\s*X|Searching posts/i.test(tail)) livePhase = 'Searching X posts…';
      else if (/Searching the web|正在联网搜索|正在搜索|网页搜索中/i.test(tail)) livePhase = 'Searching the web…';
      else if (/Thinking|正在思考|深度思考|Reasoning|Formulating/i.test(tail)) livePhase = 'Thinking…';
      else if (/Analyzing|Reading|正在分析|正在读取/i.test(tail)) livePhase = 'Analyzing…';
    }

    return {
      count: nodes.length,
      matchedSelector,
      lastText,
      ...(thinkingText ? { thinkingText } : {}),
      ...(imageUrls.length ? { imageUrls } : {}),
      isGenerating,
      livePhase,
    };
  })()`
}

export function buildFocusInputExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    inputSelectors: adapter.inputSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };

    let target = null;
    let matchedSelector = null;
    for (const sel of cfg.inputSelectors) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (isVisible(el)) {
            target = el;
            matchedSelector = sel;
            break;
          }
        }
        if (target) break;
      } catch {}
    }

    if (!target) {
      return { ok: false, error: 'Prompt input element not found' };
    }

    target.scrollIntoView({ block: 'center' });
    target.focus();
    target.click();

    const tagName = target.tagName.toLowerCase();
    const isContentEditable = target.isContentEditable || target.getAttribute('contenteditable') === 'true';

    if (tagName === 'textarea' || tagName === 'input') {
      if (target.value) {
        const proto = tagName === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
          setter.call(target, '');
        } else {
          target.value = '';
        }
        target.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } else if (isContentEditable && (target.innerText || '').trim().length > 0) {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(target);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('delete', false, null);
    }

    const rect = target.getBoundingClientRect();
    return {
      ok: true,
      matchedSelector,
      tagName,
      isContentEditable,
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
    };
  })()`
}

export function buildReadInputValueExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    inputSelectors: adapter.inputSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    };
    for (const sel of cfg.inputSelectors) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (isVisible(el)) {
            const tag = el.tagName.toLowerCase();
            let val = (tag === 'textarea' || tag === 'input')
              ? (el.value || '')
              : (el.innerText || el.textContent || '');
            val = val.replace(/\\uFEFF/g, '').trim();
            const ph = (el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || '').trim();
            if (ph && val === ph) val = '';
            return { found: true, text: val, length: val.length };
          }
        }
      } catch {}
    }
    return { found: false, text: '', length: 0 };
  })()`
}

export function buildInjectContentEditableExpression(adapter: ProviderAdapter, prompt: string): string {
  const cfg = JSON.stringify({
    inputSelectors: adapter.inputSelectors || [],
    prompt,
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    };
    let target = null;
    for (const sel of cfg.inputSelectors) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (isVisible(el)) { target = el; break; }
        }
        if (target) break;
      } catch {}
    }
    if (!target) return { ok: false, error: 'Input not found' };

    const getLen = () => ((target.innerText || target.textContent || '').trim()).length;
    target.focus();

    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(target);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('delete', false, null);
      document.execCommand('insertText', false, cfg.prompt);
      target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: cfg.prompt }));
    } catch {}
    if (getLen() > 0) {
      return { ok: true, method: 'execCommand', length: getLen() };
    }

    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', cfg.prompt);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      target.dispatchEvent(pasteEvent);
    } catch {}
    if (getLen() > 0) {
      return { ok: true, method: 'paste', length: getLen() };
    }

    try {
      target.innerHTML = '';
      const p = document.createElement('p');
      p.textContent = cfg.prompt;
      target.appendChild(p);
      target.classList.remove('ql-blank');
      target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: cfg.prompt }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
    } catch {}
    return { ok: getLen() > 0, method: 'dom', length: getLen() };
  })()`
}

export function buildDispatchEnterExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    inputSelectors: adapter.inputSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    let target = document.activeElement;
    for (const sel of cfg.inputSelectors) {
      try {
        const el = document.querySelector(sel);
        if (el) { target = el; break; }
      } catch {}
    }
    if (!target) return { dispatched: false };
    target.focus();
    const init = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };
    target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keypress', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
    return { dispatched: true };
  })()`
}

export function buildSetInputValueExpression(adapter: ProviderAdapter, prompt: string): string {
  const cfg = JSON.stringify({
    inputSelectors: adapter.inputSelectors || [],
    prompt,
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    };
    let target = null;
    for (const sel of cfg.inputSelectors) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (isVisible(el)) { target = el; break; }
        }
        if (target) break;
      } catch {}
    }
    if (!target) return { ok: false, error: 'Input not found' };
    target.focus();
    const tag = target.tagName.toLowerCase();
    if (tag === 'textarea' || tag === 'input') {
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(target, cfg.prompt);
      else target.value = cfg.prompt;
      target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: cfg.prompt }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, length: target.value.length };
    }
    return { ok: true, length: (target.innerText || '').length };
  })()`
}

export function buildClickSendExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    sendSelectors: adapter.sendSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const isDisabled = (el) => {
      if (el.disabled) return true;
      if (el.getAttribute('aria-disabled') === 'true') return true;
      const cls = String(el.className || '');
      if (/ds-button--disabled|\\bdisabled\\b/i.test(cls)) return true;
      return false;
    };

    for (const sel of cfg.sendSelectors) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (isVisible(el) && !isDisabled(el)) {
            const rect = el.getBoundingClientRect();
            el.click();
            return {
              clicked: true,
              selector: sel,
              cx: rect.left + rect.width / 2,
              cy: rect.top + rect.height / 2,
            };
          }
        }
      } catch {}
    }
    return { clicked: false };
  })()`
}

export function buildClickStopExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    stopSelectors: adapter.stopSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const isDisabled = (el) => {
      if (el.disabled) return true;
      if (el.getAttribute('aria-disabled') === 'true') return true;
      const cls = String(el.className || '');
      if (/ds-button--disabled|\\bdisabled\\b/i.test(cls)) return true;
      return false;
    };
    for (const sel of cfg.stopSelectors) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (isVisible(el) && !isDisabled(el)) {
            el.click();
            return { stopped: true, selector: sel };
          }
        }
      } catch {}
    }
    return { stopped: false };
  })()`
}

export function buildDebugTabExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    inputSelectors: adapter.inputSelectors || [],
    sendSelectors: adapter.sendSelectors || [],
    responseSelectors: adapter.responseSelectors || [],
    stopSelectors: adapter.stopSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden';
    };
    const matchFirst = (sels) => {
      for (const sel of sels) {
        try {
          for (const el of document.querySelectorAll(sel)) {
            if (isVisible(el)) {
              return {
                selector: sel,
                tag: el.tagName,
                disabled: Boolean(el.disabled),
                ariaDisabled: el.getAttribute('aria-disabled'),
                ariaLabel: el.getAttribute('aria-label'),
                text: (el.value ?? el.innerText ?? el.textContent ?? '').trim().slice(0, 120),
              };
            }
          }
        } catch {}
      }
      return null;
    };
    const visibleButtons = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(isVisible)
      .slice(-25)
      .map((b) => ({
        tag: b.tagName,
        id: b.id || '',
        type: b.getAttribute('type') || '',
        aria: b.getAttribute('aria-label') || '',
        testId: b.getAttribute('data-testid') || '',
        cls: String(b.className || '').slice(0, 80),
        disabled: Boolean(b.disabled) || b.getAttribute('aria-disabled') === 'true',
      }));
    const respCounts = {};
    for (const sel of cfg.responseSelectors) {
      try {
        const list = Array.from(document.querySelectorAll(sel));
        if (list.length > 0) {
          respCounts[sel] = {
            count: list.length,
            lastPreview: (list[list.length - 1].innerText || '').trim().slice(0, 120),
          };
        }
      } catch {}
    }
    return {
      url: location.href,
      title: document.title,
      hasFocus: document.hasFocus(),
      visibilityState: document.visibilityState,
      input: matchFirst(cfg.inputSelectors),
      sendButton: matchFirst(cfg.sendSelectors),
      stopButton: matchFirst(cfg.stopSelectors),
      responses: respCounts,
      visibleButtons,
      bodyTail: (document.body?.innerText || '').trim().slice(-600),
    };
  })()`
}
