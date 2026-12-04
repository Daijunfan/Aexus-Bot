import fs from 'node:fs/promises'
import path from 'node:path'
import { DOM_TO_MARKDOWN_SNIPPET } from './adapters/base'
import type { CDPClientLike, ProviderAdapter } from './types'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.py': 'text/x-python',
  '.swift': 'text/x-swift',
  '.html': 'text/html',
  '.css': 'text/css',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

export function guessMimeType(filePath: string, explicitMime = ''): string {
  if (explicitMime && typeof explicitMime === 'string') return explicitMime
  const ext = path.extname(filePath || '').toLowerCase()
  return MIME_MAP[ext] || 'application/octet-stream'
}

export function buildExtractMetaExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    id: adapter.id,
    modelTriggerSelectors: adapter.modelTriggerSelectors || [],
    modelTriggerTextRegex: adapter.modelTriggerTextRegex || '',
    conversationSelectors: adapter.conversationSelectors || [],
    conversationHrefRegex: adapter.conversationHrefRegex || '',
    toolButtons: adapter.toolButtons || [],
    uploadTriggerSelectors: adapter.uploadTriggerSelectors || [],
    tempChatSelectors: adapter.tempChatSelectors || [],
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };

    let currentModel = '';
    const badModelRe = /^(聊天操作|Chat actions|More options|更多操作|打开个人资料菜单|设置|Settings|New chat|新对话|Model selector|模型选择器|Select ChatGPT model|Select model|选择 ChatGPT 模型|Switch model|切换模型|Choose model|选择模型|Open mode picker|打开模式选择器)$/i;
    const extractLabel = (el) => {
      const aria = (el.getAttribute('aria-label') || '').trim();
      const rawText = (el.innerText || el.textContent || '').trim();
      const firstLine = (rawText.split('\\n').map((l) => l.trim()).filter(Boolean)[0] || '').replace(/\\s+/g, ' ');
      const cnQuote = aria.match(/[“"「]([^”"」]+)[”"」]/);
      if (cnQuote && cnQuote[1] && !badModelRe.test(cnQuote[1].trim())) return cnQuote[1].trim();
      const curIs = aria.match(/current\\s+model\\s+is\\s+(.+?)(?:[.,;]|$)/i);
      if (curIs && curIs[1] && !badModelRe.test(curIs[1].trim())) return curIs[1].trim();
      const colon = aria.match(/(?:Model|模式|模型)[:：]\\s*(.+)$/i);
      if (colon && colon[1] && !badModelRe.test(colon[1].trim())) return colon[1].trim();
      if (firstLine && firstLine.length <= 42 && !badModelRe.test(firstLine)) return firstLine;
      if (aria && aria.length <= 42 && !badModelRe.test(aria)) return aria;
      return '';
    };

    for (const sel of cfg.modelTriggerSelectors) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (!isVisible(el)) continue;
          const label = extractLabel(el);
          if (label) { currentModel = label; break; }
        }
        if (currentModel) break;
      } catch {}
    }

    if (!currentModel && cfg.modelTriggerTextRegex) {
      try {
        const re = new RegExp(cfg.modelTriggerTextRegex, 'i');
        for (const el of document.querySelectorAll('button, [role="button"]')) {
          if (!isVisible(el)) continue;
          const text = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
          if (text && text.length <= 36 && re.test(text)) {
            currentModel = text;
            break;
          }
        }
      } catch {}
    }

    const tools = [];
    const seenTool = new Set();
    for (const t of cfg.toolButtons) {
      let foundEl = null;
      let activeEl = null;
      for (const sel of t.activeSelectors || []) {
        try {
          for (const el of document.querySelectorAll(sel)) {
            if (isVisible(el)) { activeEl = el; break; }
          }
          if (activeEl) break;
        } catch {}
      }
      if (!activeEl) {
        for (const sel of t.selectors || []) {
          try {
            for (const el of document.querySelectorAll(sel)) {
              if (isVisible(el)) { foundEl = el; break; }
            }
            if (foundEl) break;
          } catch {}
        }
      }
      if (!activeEl && !foundEl && t.textMatch) {
        try {
          const re = new RegExp(t.textMatch, 'i');
          for (const el of document.querySelectorAll('form button, footer button, [role="button"], button')) {
            if (!isVisible(el)) continue;
            const txt = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
            if (txt && txt.length <= 36 && re.test(txt)) { foundEl = el; break; }
          }
        } catch {}
      }
      const el = activeEl || foundEl;
      if (el) {
        if (seenTool.has(t.id)) continue;
        seenTool.add(t.id);
        const cls = String(el.className || '');
        const active = Boolean(
          activeEl ||
          el.getAttribute('aria-pressed') === 'true' ||
          el.getAttribute('aria-checked') === 'true' ||
          el.getAttribute('aria-selected') === 'true' ||
          el.getAttribute('data-state') === 'on' ||
          el.getAttribute('data-active') === 'true' ||
          el.getAttribute('data-selected') === 'true' ||
          /\\bactive\\b|\\bselected\\b|is-active|mdc-switch--selected|ant-switch-checked/i.test(cls)
        );
        tools.push({
          id: t.id,
          name: t.name,
          icon: t.icon || 'slider.horizontal.3',
          active,
          inMenu: false,
        });
      }
    }

    const conversations = [];
    const seenUrls = new Set();
    const currentHref = location.href.split('?')[0].replace(/\\/+$/, '');
    const hrefFilter = cfg.conversationHrefRegex ? new RegExp(cfg.conversationHrefRegex) : null;

    for (const sel of cfg.conversationSelectors) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (conversations.length >= 40) break;
          let href = el.getAttribute('href') || '';
          let title = (el.getAttribute('title') || el.innerText || el.textContent || '')
            .replace(/\\s+/g, ' ')
            .trim();

          if (!href && cfg.id === 'gemini') {
            const aria = el.getAttribute('aria-label') || '';
            const m = aria.match(/^[“"](.+)[”"]的更多选项$/) || aria.match(/^More options for (.+)$/i);
            if (m && m[1]) {
              title = m[1].trim();
              const row = el.closest('[data-test-id="conversation"], .conversation-items-container, li, div');
              const link = row?.querySelector('a[href*="/app/"]');
              href = link?.getAttribute('href') || '';
            }
          }

          if (!href && cfg.id === 'grok') {
            const aria = el.getAttribute('aria-label') || '';
            const m = aria.match(/^Actions for (.+)$/i);
            if (m && m[1]) {
              title = m[1].trim();
              let cur = el.parentElement;
              for (let depth = 0; depth < 5 && cur && !href; depth++, cur = cur.parentElement) {
                const link = cur.tagName === 'A' ? cur : cur.querySelector('a[href*="/c/"], a[href*="/chat/"]');
                if (link) href = link.getAttribute('href') || '';
              }
            }
          }

          if (!title || title.length < 1 || title.length > 140) continue;
          if (/^(新聊天|新对话|新建对话|New chat|New Bot|Library|Bots|Projects|Chats|探索|图像|资料库|插件|项目|设置|升级|登录|更多|工作台|定时任务|技能|创建新项目|最近|置顶|主对话|全部会话|历史记录|收起|展开|Show more)/i.test(title)) {
            continue;
          }
          if (/[⇧⌘⌥⌃]/.test(title)) continue;

          const fullUrl = href ? new URL(href, location.origin).href : '';
          if (hrefFilter && fullUrl && !hrefFilter.test(fullUrl)) continue;
          if (hrefFilter && !fullUrl && el.tagName === 'A') continue;

          const key = fullUrl || title;
          if (seenUrls.has(key)) continue;
          seenUrls.add(key);

          const normalizedUrl = fullUrl.split('?')[0].replace(/\\/+$/, '');
          conversations.push({
            id: fullUrl || ('title:' + title.slice(0, 60)),
            title: title.slice(0, 90),
            url: fullUrl,
            active: Boolean(normalizedUrl && normalizedUrl === currentHref),
          });
        }
        if (conversations.length >= 4) break;
      } catch {}
    }

    const supportsUpload = Boolean(
      document.querySelector('input[type="file"]') ||
      cfg.uploadTriggerSelectors.some((sel) => {
        try { return Boolean(document.querySelector(sel)); } catch { return false; }
      })
    );
    const supportsTempChat = cfg.tempChatSelectors.some((sel) => {
      try { return Boolean(document.querySelector(sel)); } catch { return false; }
    });

    return {
      currentModel,
      tools,
      conversations,
      supportsUpload,
      supportsTempChat,
      currentUrl: location.href,
    };
  })()`
}

export function buildFindTriggerExpression(selectors: string[], textRegex = ''): string {
  const cfg = JSON.stringify({ selectors: selectors || [], textRegex })
  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };
    for (const sel of cfg.selectors) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true') {
            const r = el.getBoundingClientRect();
            return {
              found: true,
              selector: sel,
              cx: r.left + r.width / 2,
              cy: r.top + r.height / 2,
              text: (el.innerText || el.getAttribute('aria-label') || '').trim(),
            };
          }
        }
      } catch {}
    }
    if (cfg.textRegex) {
      try {
        const re = new RegExp(cfg.textRegex, 'i');
        for (const el of document.querySelectorAll('button, [role="button"]')) {
          if (!isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
          const text = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
          if (text && text.length <= 36 && re.test(text)) {
            const r = el.getBoundingClientRect();
            return {
              found: true,
              selector: '',
              cx: r.left + r.width / 2,
              cy: r.top + r.height / 2,
              text,
            };
          }
        }
      } catch {}
    }
    return { found: false };
  })()`
}

export function buildReadOpenMenuOptionsExpression(optionSelectors: string[] = []): string {
  const cfg = JSON.stringify({
    optionSelectors: [
      ...optionSelectors,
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
      '[data-base-ui-portal] [role="option"]',
      '[data-base-ui-portal] button',
      '[data-floating-ui-portal] [role="menuitem"]',
      '[data-floating-ui-portal] [role="option"]',
      '[data-floating-ui-portal] button',
      '[role="dialog"] [role="menuitem"]',
      '[role="dialog"] [role="option"]',
      '[role="dialog"] button',
      '[class*="popover"] [role="menuitem"]',
      '[class*="dropdown"] [role="menuitem"]',
      '[class*="menu"] [role="menuitemradio"]',
      '[class*="menu"] [role="option"]',
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="option"]',
    ],
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };

    const items = [];
    const seen = new Set();

    const modelIdentRe = /^(?:(?:Gemini|GPT|ChatGPT|Claude|Grok|Qwen|DeepSeek|Doubao|Kimi|Sonar|Llama|Mistral|o[1-9])\\b|\\d+(?:\\.\\d+)?\\s+[A-Z][A-Za-z0-9.\\-]*)/i;

    for (const sel of cfg.optionSelectors) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (!isVisible(el)) continue;
          if (
            /(?:SliderKeyboardControl|ViewToggle)/i.test(String(el.className || '')) ||
            el.querySelector('[role="slider"], input[type="range"]')
          ) {
            continue;
          }
          const raw = (el.innerText || el.textContent || '').trim();
          if (!raw) continue;
          const lines = raw.split('\\n').map((l) => l.trim()).filter(Boolean);
          if (lines.length === 0) continue;
          const swapped = lines.length >= 2 && !modelIdentRe.test(lines[0]) && modelIdentRe.test(lines[1]);
          const name = (swapped ? lines[1] : lines[0]).slice(0, 60);
          const description = (swapped ? [lines[0], ...lines.slice(2)] : lines.slice(1)).join(' · ').slice(0, 120);
          if (seen.has(name)) continue;
          if (/^(关闭|取消|Close|Cancel|思考等级|Model|选择模型)$/i.test(name)) continue;
          seen.add(name);
          const r = el.getBoundingClientRect();
          const selected =
            el.getAttribute('aria-checked') === 'true' ||
            el.getAttribute('aria-selected') === 'true' ||
            el.getAttribute('data-selected') === 'true' ||
            Boolean(el.querySelector('svg[class*="check"], [data-icon="check"], mat-icon[fonticon*="check" i]'));
          const disabled =
            Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';
          items.push({
            id: name,
            name,
            description,
            selected,
            disabled,
            cx: r.left + r.width / 2,
            cy: r.top + r.height / 2,
          });
        }
        if (items.length >= 2) break;
      } catch {}
    }

    return items;
  })()`
}

export function buildClickOpenMenuOptionExpression(targetName: string, optionSelectors: string[] = []): string {
  const cfg = JSON.stringify({
    targetName,
    optionSelectors: [
      ...optionSelectors,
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
      '[data-base-ui-portal] [role="option"]',
      '[data-base-ui-portal] button',
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="option"]',
    ],
  })

  return `(() => {
    const cfg = ${cfg};
    const needle = cfg.targetName.trim().toLowerCase();
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };

    let partial = null;
    for (const sel of cfg.optionSelectors) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (!isVisible(el)) continue;
          const raw = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim();
          if (!raw) continue;
          const firstLine = raw.split('\\n')[0].trim().toLowerCase();
          const full = raw.toLowerCase();
          const r = el.getBoundingClientRect();
          if (firstLine === needle) {
            el.click();
            return { clicked: true, matched: raw.split('\\n')[0].trim(), cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
          }
          if (!partial && (firstLine.includes(needle) || full.includes(needle))) {
            partial = { el, matched: raw.split('\\n')[0].trim(), cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
          }
        }
      } catch {}
    }

    if (partial) {
      partial.el.click();
      return { clicked: true, matched: partial.matched, cx: partial.cx, cy: partial.cy };
    }
    return { clicked: false };
  })()`
}

export function buildClickConversationByTitleExpression(adapter: ProviderAdapter, title: string): string {
  const cfg = JSON.stringify({
    id: adapter.id,
    conversationSelectors: adapter.conversationSelectors || [],
    title,
  })

  return `(() => {
    const cfg = ${cfg};
    const needle = cfg.title.trim().toLowerCase();
    for (const sel of cfg.conversationSelectors) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          let txt = (el.getAttribute('title') || el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
          let clickTarget = el;
          if (cfg.id === 'gemini') {
            const aria = el.getAttribute('aria-label') || '';
            const m = aria.match(/^[“"](.+)[”"]的更多选项$/) || aria.match(/^More options for (.+)$/i);
            if (m && m[1]) {
              txt = m[1].trim();
              const row = el.closest('[data-test-id="conversation"], .conversation-items-container, li, div');
              clickTarget = row?.querySelector('a, [role="button"], .conversation-title') || row || el;
            }
          }
          if (cfg.id === 'grok') {
            const aria = el.getAttribute('aria-label') || '';
            const m = aria.match(/^Actions for (.+)$/i);
            if (m && m[1]) {
              txt = m[1].trim();
              let cur = el.parentElement;
              for (let depth = 0; depth < 5 && cur; depth++, cur = cur.parentElement) {
                const link = cur.tagName === 'A' ? cur : cur.querySelector('a[href*="/c/"], a[href*="/chat/"], [role="link"]');
                if (link) { clickTarget = link; break; }
                const sib = Array.from(cur.children).find((c) => c !== el && !c.contains(el) && (c.innerText || '').trim().toLowerCase().includes(txt.toLowerCase()));
                if (sib) { clickTarget = sib; break; }
              }
            }
          }
          if (txt && (txt.toLowerCase() === needle || txt.toLowerCase().includes(needle))) {
            const r = clickTarget.getBoundingClientRect();
            clickTarget.click();
            return { clicked: true, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
          }
        }
      } catch {}
    }
    for (const el of document.querySelectorAll('nav a, aside a, nav li, aside li, [role="navigation"] a, [role="navigation"] button, [role="navigation"] div')) {
      const t = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (t && t.length <= 120 && t.toLowerCase() === needle) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.left < 420) {
          el.click();
          return { clicked: true, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
        }
      }
    }
    return { clicked: false };
  })()`
}

export function buildSnapshotVisibleLabelsExpression(): string {
  return `(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };
    const labels = new Set();
    for (const el of document.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="option"], li')) {
      if (!isVisible(el)) continue;
      const first = ((el.innerText || el.textContent || '').trim().split('\\n')[0] || '').trim();
      if (first) labels.add(first.slice(0, 60));
    }
    return Array.from(labels);
  })()`
}

export function buildDiffMenuOptionsExpression(beforeLabels: string[] = []): string {
  const cfg = JSON.stringify({ before: beforeLabels })
  return `(() => {
    const beforeSet = new Set(${cfg}.before);
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };
    const items = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], [data-slot*="item"], [tabindex="0"], button, li')) {
      if (!isVisible(el)) continue;
      if (el.querySelector('[role="menuitem"], [role="menuitemradio"], [role="option"]')) continue;
      const raw = (el.innerText || el.textContent || '').trim();
      if (!raw || raw.length > 220) continue;
      const lines = raw.split('\\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length === 0) continue;
      const name = lines[0].slice(0, 60);
      if (beforeSet.has(name) || seen.has(name)) continue;
      if (/^(关闭|取消|Close|Cancel|思考等级|Model|选择模型|Models|置顶|重命名|分享|删除|归档|锁定|移至项目)$/i.test(name)) continue;
      seen.add(name);
      const r = el.getBoundingClientRect();
      items.push({
        id: name,
        name,
        description: lines.slice(1).join(' · ').slice(0, 120),
        selected: el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true',
        disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true',
        cx: r.left + r.width / 2,
        cy: r.top + r.height / 2,
      });
    }
    return items.slice(0, 12);
  })()`
}

export function buildExtractHistoryMessagesExpression(adapter: ProviderAdapter): string {
  const cfg = JSON.stringify({
    userSelectors: adapter.userMessageSelectors || [],
    responseSelectors: adapter.responseSelectors || [],
    assistantHeadingPatterns: adapter.assistantHeadingPatterns || [],
  })

  return `(() => {
    const cfg = ${cfg};
    ${DOM_TO_MARKDOWN_SNIPPET}
    const found = [];

    const collect = (selectors, role) => {
      for (const sel of selectors) {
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

    const gotUsers = collect(cfg.userSelectors, 'user');
    const gotAssistants = collect(cfg.responseSelectors, 'assistant');

    if (!gotAssistants && cfg.assistantHeadingPatterns.length > 0) {
      const userHeadingRe = /(你说：|你说:|You said:)/i;
      const headings = document.querySelectorAll('h1,h2,h3,h4,h5,h6,[class*="sr-only"],[role="heading"]');
      for (const h of headings) {
        if (h.parentElement && h.parentElement.closest('h1,h2,h3,h4,h5,h6,[role="heading"]')) continue;
        const txt = (h.textContent || '').trim();
        if (!txt || txt.length > 40) continue;
        const isAssistant = cfg.assistantHeadingPatterns.some((p) => txt.toLowerCase().startsWith(p.toLowerCase()));
        const isUser = !gotUsers && userHeadingRe.test(txt);
        if (!isAssistant && !isUser) continue;
        let best = h.closest('article, section, [data-turn], [data-testid*="conversation-turn"]');
        if (!best || (best.innerText || '').trim().length <= txt.length + 1) {
          let cur = h.parentElement;
          for (let d = 0; d < 7 && cur && cur !== document.body; d++, cur = cur.parentElement) {
            const ct = (cur.innerText || '').trim();
            if (isAssistant && userHeadingRe.test(ct)) break;
            best = cur;
            if (ct.length > txt.length + 2) break;
          }
        }
        if (best && (best.innerText || '').trim().length <= txt.length + 1 && best.nextElementSibling) {
          const sibText = (best.nextElementSibling.innerText || '').trim();
          if (sibText && (!isAssistant || !userHeadingRe.test(sibText))) best = best.nextElementSibling;
        }
        if (best) {
          const bodyEl = isAssistant
            ? best.querySelector('[data-response-body], [data-markdown-copy="contents"]') || best
            : best;
          const text = isAssistant ? domToMarkdown(bodyEl) : (bodyEl.innerText || '').trim();
          if (text) found.push({ el: bodyEl, role: isAssistant ? 'assistant' : 'user', text });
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
      text: role === 'user' ? text.replace(/^(?:你说[：:\\s]*|You said[：:\\s]*|You\\n+)/i, '').trim() : text,
    }));
  })()`
}

export function buildDataTransferUploadExpression(
  adapter: ProviderAdapter,
  filesPayload: { name: string; mimeType: string; base64: string }[],
): string {
  const cfg = JSON.stringify({
    inputSelectors: adapter.inputSelectors || [],
    files: filesPayload,
  })

  return `(() => {
    const cfg = ${cfg};
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 || r.height > 0;
    };
    let target = null;
    for (const sel of cfg.inputSelectors) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (isVisible(el)) { target = el; break; }
        }
        if (target) break;
      } catch {}
    }
    if (!target) return { ok: false, error: 'Composer not found' };

    const dt = new DataTransfer();
    for (const f of cfg.files) {
      const bin = atob(f.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], f.name, { type: f.mimeType, lastModified: Date.now() });
      dt.items.add(file);
    }

    target.focus();
    const pasteEvent = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    target.dispatchEvent(pasteEvent);

    if (!pasteEvent.defaultPrevented) {
      const dropTarget = target.closest('form, [class*="composer"], [class*="input"]') || target;
      const dragOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
      const dropEv = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
      dropTarget.dispatchEvent(dragOver);
      dropTarget.dispatchEvent(dropEv);
    }

    return { ok: true, fileCount: cfg.files.length };
  })()`
}

export async function uploadAttachmentsToTab(
  cdp: CDPClientLike,
  sessionId: string,
  adapter: ProviderAdapter,
  attachments: Array<string | { path: string; name?: string; mimeType?: string }> = [],
): Promise<{ uploaded: boolean; method: string; count?: number }> {
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return { uploaded: false, method: 'none' }
  }

  const validFiles: Array<{ path: string; name: string; mimeType: string; size: number }> = []
  for (const item of attachments) {
    const filePath = typeof item === 'string' ? item : item?.path
    if (!filePath) continue
    try {
      const stat = await fs.stat(filePath)
      if (stat.isFile()) {
        validFiles.push({
          path: filePath,
          name: (typeof item === 'object' && item.name) || path.basename(filePath),
          mimeType: guessMimeType(filePath, typeof item === 'object' ? item.mimeType || '' : ''),
          size: stat.size,
        })
      }
    } catch {
      // Skip non-existent file
    }
  }

  if (validFiles.length === 0) {
    return { uploaded: false, method: 'none' }
  }

  const filePaths = validFiles.map((f) => f.path)
  const allImages = validFiles.every((f) => f.mimeType.startsWith('image/'))

  await cdp.send('DOM.enable', {}, sessionId).catch(() => {})
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId).catch(() => {})

  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 1, pierce: true }, sessionId)
    if (root?.nodeId) {
      const { nodeIds } = await cdp.send(
        'DOM.querySelectorAll',
        { nodeId: root.nodeId, selector: 'input[type="file"]' },
        sessionId,
      )
      if (Array.isArray(nodeIds) && nodeIds.length > 0) {
        const chosenNodeId = nodeIds[nodeIds.length - 1]
        await cdp.send('DOM.setFileInputFiles', { nodeId: chosenNodeId, files: filePaths }, sessionId)
        await cdp
          .evaluate(
            sessionId,
            `(() => {
              const inputs = document.querySelectorAll('input[type="file"]');
              const el = inputs[inputs.length - 1];
              if (el) {
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
              }
            })()`,
          )
          .catch(() => {})
        await sleep(1200)
        return { uploaded: true, method: 'dom_input', count: filePaths.length }
      }
    }
  } catch {
    // Fall through to Tier 2/3
  }

  if (allImages && validFiles.every((f) => f.size <= 12 * 1024 * 1024)) {
    try {
      const payload = await Promise.all(
        validFiles.map(async (f) => ({
          name: f.name,
          mimeType: f.mimeType,
          base64: (await fs.readFile(f.path)).toString('base64'),
        })),
      )
      const res = await cdp.evaluate(sessionId, buildDataTransferUploadExpression(adapter, payload))
      if (res?.ok) {
        await sleep(1400)
        return { uploaded: true, method: 'clipboard_paste', count: filePaths.length }
      }
    } catch {
      // Fall through to Tier 3
    }
  }

  if (adapter.uploadTriggerSelectors?.length) {
    let chooserResolved: any = null
    const eventName = `${sessionId}:Page.fileChooserOpened`
    const chooserPromise = new Promise<any>((resolve) => {
      const timer = setTimeout(() => {
        cdp.off(eventName, onChooser)
        resolve(null)
      }, 3500)
      const onChooser = (params: any) => {
        clearTimeout(timer)
        cdp.off(eventName, onChooser)
        resolve(params)
      }
      cdp.on(eventName, onChooser)
    })

    const trigger = await cdp.evaluate(
      sessionId,
      buildFindTriggerExpression(adapter.uploadTriggerSelectors),
    )
    if (trigger?.found) {
      await cdp.clickAt(sessionId, trigger.cx, trigger.cy).catch(() => {})
      await sleep(450)

      if (adapter.uploadMenuItemNames?.length) {
        for (const label of adapter.uploadMenuItemNames) {
          const clicked = await cdp.evaluate(
            sessionId,
            buildClickOpenMenuOptionExpression(label),
          )
          if (clicked?.clicked) break
        }
      }

      chooserResolved = await chooserPromise
      if (chooserResolved?.backendNodeId) {
        await cdp.send(
          'DOM.setFileInputFiles',
          { backendNodeId: chooserResolved.backendNodeId, files: filePaths },
          sessionId,
        )
        await sleep(1500)
        return { uploaded: true, method: 'file_chooser_intercept', count: filePaths.length }
      }

      try {
        const { root } = await cdp.send('DOM.getDocument', { depth: 1, pierce: true }, sessionId)
        const { nodeIds } = await cdp.send(
          'DOM.querySelectorAll',
          { nodeId: root.nodeId, selector: 'input[type="file"]' },
          sessionId,
        )
        if (Array.isArray(nodeIds) && nodeIds.length > 0) {
          await cdp.send(
            'DOM.setFileInputFiles',
            { nodeId: nodeIds[nodeIds.length - 1], files: filePaths },
            sessionId,
          )
          await sleep(1400)
          return { uploaded: true, method: 'dynamic_dom_input', count: filePaths.length }
        }
      } catch {}

      await cdp.pressEscape(sessionId)
    }
  }

  if (validFiles.every((f) => f.size <= 15 * 1024 * 1024)) {
    const payload = await Promise.all(
      validFiles.map(async (f) => ({
        name: f.name,
        mimeType: f.mimeType,
        base64: (await fs.readFile(f.path)).toString('base64'),
      })),
    )
    const res = await cdp.evaluate(sessionId, buildDataTransferUploadExpression(adapter, payload))
    if (res?.ok) {
      await sleep(1400)
      return { uploaded: true, method: 'datatransfer_fallback', count: filePaths.length }
    }
  }

  throw new Error(`${adapter.name} 暂未检测到文件上传入口`)
}
