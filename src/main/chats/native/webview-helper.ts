import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  ChatAttachmentDescriptor,
  ChatChromeConversation,
  ChatComposerChoice,
  ChatComposerTrigger,
  ChatInteractiveAction,
  ChatToolState,
} from '../../../shared/chats'
import { resolveStagedAttachment } from '../attachments'
import { getChatsConfig } from '../config'
import type { NativeWebHost } from '../native-host'
import { stageNativeGeneratedImage, type NativeConversationMessage, type NativeProviderId } from './types'

/**
 * Merge `/` composerSelections (e.g. `/深度研究`, `/生成图片`, `/任务模式`) into the canonical tool list.
 */
export function applySlashSelectionsToTools(
  baseTools?: readonly string[],
  composerSelections?: readonly ChatComposerChoice[],
): string[] {
  const out = new Set<string>(baseTools ?? [])
  if (!Array.isArray(composerSelections)) return [...out]
  for (const sel of composerSelections) {
    if (!sel || sel.trigger !== '/') continue
    const label = String(sel.label || '').trim().toLowerCase()
    if (!label) continue
    if (/deep\s*research|deep\s*search|深度研究|深入研究|深度搜索/.test(label)) out.add('deep_research')
    else if (/任务模式|task\s*mode|^task$|^任务$/.test(label)) out.add('task')
    else if (/deep\s*think|深度思考|推理|^think$|^r1$/.test(label)) out.add('think')
    else if (/web\s*search|google\s*搜索|联网搜索|^search$|^搜索$/.test(label)) out.add('web_search')
    else if (/create\s*image|image|生成图|创建图|生图|画图|ai生图/.test(label)) out.add('image')
    else if (/video|视频/.test(label)) out.add('video')
    else if (/canvas|画布/.test(label)) out.add('canvas')
    else if (/temp|temporary|临时|无痕|private/.test(label)) out.add('temp_chat')
    else if (/word|docx/.test(label)) out.add('docx')
    else if (/excel|xlsx/.test(label)) out.add('xlsx')
    else if (/ppt|slides|powerpoint/.test(label)) out.add('pptx')
  }
  return [...out]
}

export type NativeDomSnapshot = {
  count: number
  text: string
  streaming: boolean
  hasStop: boolean
  imageUrls: string[]
  url: string
}

export type WakeSignal = {
  wake: () => void
  wait: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * Event-driven wakeup signal for streaming loops so wire SSE completion, abort, or challenge
 * events resume in 0ms without polling lag or fixed post-completion sleeps.
 */
export function createWakeSignal(): WakeSignal {
  let pendingResolve: (() => void) | null = null
  let woken = false
  return {
    wake() {
      if (pendingResolve) {
        const fn = pendingResolve
        pendingResolve = null
        fn()
      } else {
        woken = true
      }
    },
    wait(ms: number, signal?: AbortSignal): Promise<void> {
      if (woken || signal?.aborted) {
        woken = false
        return Promise.resolve()
      }
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', done)
          if (pendingResolve === done) pendingResolve = null
          resolve()
        }
        pendingResolve = done
        const timer = setTimeout(done, ms)
        signal?.addEventListener('abort', done, { once: true })
      })
    },
  }
}

/**
 * Wait until at least one selector matches a visible element in the native WebView.
 * Uses adaptive fast polling (50ms -> 150ms) so already-hydrated warm views resolve immediately.
 */
export async function waitForNativeSelector(
  host: NativeWebHost,
  viewKey: string,
  selectors: readonly string[],
  timeoutMs = 15_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  const selJson = JSON.stringify(selectors)
  let attempt = 0
  while (Date.now() < deadline) {
    try {
      const found = await host.executeInView<boolean>(
        viewKey,
        `(() => {
          const sels = ${selJson};
          for (const s of sels) {
            try {
              const el = document.querySelector(s);
              if (el) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 || r.height > 0 || el.isContentEditable || el.tagName === 'TEXTAREA') return true;
              }
            } catch {}
          }
          return false;
        })()`,
      )
      if (found) return true
    } catch {
      // View may still be navigating.
    }
    attempt += 1
    await new Promise((r) => setTimeout(r, attempt < 4 ? 50 : 150))
  }
  return false
}

/**
 * Upload staged local files into a native WebView via `<input type="file">`.
 */
export async function uploadAttachmentsInNativeView(
  host: NativeWebHost,
  viewKey: string,
  attachments: readonly ChatAttachmentDescriptor[],
  uploadTriggerSelectors: readonly string[] = [],
): Promise<number> {
  if (!attachments.length) return 0
  const cfg = getChatsConfig()
  const files: Array<{ name: string; mimeType: string; dataBase64: string }> = []
  for (const att of attachments) {
    try {
      const filePath = att.path || resolveStagedAttachment(att.storedName, cfg.attachmentsDir).fullPath
      const buf = await fs.readFile(filePath)
      files.push({
        name: att.name || path.basename(filePath),
        mimeType: att.mimeType || 'application/octet-stream',
        dataBase64: buf.toString('base64'),
      })
    } catch {
      // Skip unreadable attachment.
    }
  }
  if (!files.length) return 0

  const triggersJson = JSON.stringify(uploadTriggerSelectors)
  // Ensure file input exists in DOM (some SPAs mount <input type="file"> lazily).
  const hasInput = await host
    .executeInView<boolean>(viewKey, `Boolean(document.querySelector('input[type="file"]'))`)
    .catch(() => false)
  if (!hasInput && uploadTriggerSelectors.length > 0) {
    await host
      .executeInView(
        viewKey,
        `(() => {
          for (const sel of ${triggersJson}) {
            try {
              const btn = document.querySelector(sel);
              if (btn && btn instanceof HTMLElement) { btn.click(); return true; }
            } catch {}
          }
          return false;
        })()`,
      )
      .catch(() => false)
    await new Promise((r) => setTimeout(r, 400))
  }

  const uploaded = await host
    .executeInView<number>(
      viewKey,
      `(async () => {
        const payload = ${JSON.stringify(files)};
        const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
        const input = inputs.find((el) => !el.disabled) || inputs[0];
        if (!input) return 0;
        const dt = new DataTransfer();
        for (const f of payload) {
          const bin = atob(f.dataBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          dt.items.add(new File([bytes], f.name, { type: f.mimeType }));
        }
        try {
          input.files = dt.files;
        } catch {
          Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
        }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return dt.files.length;
      })()`,
    )
    .catch(() => 0)

  if (uploaded > 0) {
    await new Promise((r) => setTimeout(r, 1400))
  }
  return uploaded
}

/**
 * Inject prompt text into a textarea or contenteditable composer using trusted Electron input
 * (`replaceFocusedTextInView` / `pressKeyInView`) so React/Slate/Lexical/ProseMirror editors
 * accept text and submit reliably.
 */
export async function submitPromptInNativeView(
  host: NativeWebHost,
  viewKey: string,
  prompt: string,
  opts: {
    inputSelectors: readonly string[]
    sendSelectors: readonly string[]
    submitMode?: 'button_or_enter' | 'enter_or_button'
  },
): Promise<{ ok: boolean; reason?: string }> {
  const located = await host
    .executeInView<{ found: boolean; selector?: string; isTextArea?: boolean }>(
      viewKey,
      `(() => {
        const inputSels = ${JSON.stringify(opts.inputSelectors)};
        for (const sel of inputSels) {
          try {
            const cands = Array.from(document.querySelectorAll(sel));
            for (const el of cands) {
              const r = el.getBoundingClientRect();
              if (r.width > 10 && r.height > 10) {
                el.focus();
                return { found: true, selector: sel, isTextArea: el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' };
              }
            }
          } catch {}
        }
        for (const sel of inputSels) {
          try {
            const el = document.querySelector(sel);
            if (el) {
              el.focus();
              return { found: true, selector: sel, isTextArea: el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' };
            }
          } catch {}
        }
        return { found: false };
      })()`,
    )
    .catch((): { found: boolean; selector?: string; isTextArea?: boolean } => ({ found: false }))

  if (!located.found || !located.selector) {
    return { ok: false, reason: 'composer_not_found' }
  }

  // Wait briefly for SPA hydration if the document just loaded so Slate/Lexical/ProseMirror handlers are bound.
  await host
    .executeInView(
      viewKey,
      `(async () => {
        if (document.readyState !== 'complete') {
          await new Promise((res) => {
            const done = () => res(true);
            window.addEventListener('load', done, { once: true });
            setTimeout(done, 2000);
          });
        }
      })()`,
    )
    .catch(() => undefined)

  const insertPromptText = async (): Promise<void> => {
    let textInserted = false
    if (typeof host.replaceFocusedTextInView === 'function') {
      try {
        await host.replaceFocusedTextInView(viewKey, prompt, located.selector)
        textInserted = true
      } catch {
        textInserted = false
      }
    }

    if (!textInserted) {
      await host
        .executeInView<boolean>(
          viewKey,
          `(() => {
            const el = document.querySelector(${JSON.stringify(located.selector)});
            if (!el) return false;
            const text = ${JSON.stringify(prompt)};
            el.focus();
            if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
              const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(el, text);
              else el.value = text;
              el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return true;
            }
            try {
              const sel = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(el);
              sel?.removeAllRanges();
              sel?.addRange(range);
              document.execCommand('delete', false);
              document.execCommand('insertText', false, text);
            } catch {
              el.textContent = text;
              el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
            }
            return true;
          })()`,
        )
        .catch(() => false)
    }
  }

  await insertPromptText()

  const clickSendButton = async (): Promise<boolean> =>
    host
      .executeInView<boolean>(
        viewKey,
        `(() => {
          const sendSels = ${JSON.stringify(opts.sendSelectors)};
          for (const sel of sendSels) {
            try {
              const btns = Array.from(document.querySelectorAll(sel));
              for (const btn of btns) {
                if (!(btn instanceof HTMLElement)) continue;
                const r = btn.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) continue;
                const cls = typeof btn.className === 'string' ? btn.className : '';
                const disabled =
                  Boolean(btn.disabled) ||
                  btn.hasAttribute('disabled') ||
                  btn.getAttribute('aria-disabled') === 'true' ||
                  /(?:^|\\s)(?:is-disabled|disabled|btn-disabled|send-disabled)(?:\\s|$)/i.test(cls);
                if (disabled) continue;
                btn.click();
                return true;
              }
            } catch {}
          }
          return false;
        })()`,
      )
      .catch(() => false)

  const pressTrustedEnter = async (): Promise<void> => {
    if (typeof host.pressKeyInView === 'function') {
      await host.pressKeyInView(viewKey, 'Enter', located.selector).catch(() => undefined)
      return
    }
    await host
      .executeInView(
        viewKey,
        `(() => {
          const el = document.querySelector(${JSON.stringify(located.selector)});
          if (!el) return;
          el.focus();
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        })()`,
      )
      .catch(() => undefined)
  }

  const readRemainingText = async (): Promise<string> =>
    host
      .executeInView<string>(
        viewKey,
        `(() => {
          const el = document.querySelector(${JSON.stringify(located.selector)});
          if (!el) return '';
          const raw = String(el.value ?? el.innerText ?? '');
          const cleaned = raw.replace(/[\\u200b\\ufeff]/g, '').trim();
          const ph = (el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || '').trim();
          if (ph && cleaned === ph) return '';
          return cleaned;
        })()`,
      )
      .catch(() => '')

  const waitComposerCleared = async (maxWaitMs: number): Promise<boolean> => {
    const threshold = Math.min(prompt.trim().length, 4)
    const endAt = Date.now() + maxWaitMs
    while (Date.now() < endAt) {
      const rem = await readRemainingText()
      if (rem.length < threshold) return true
      await new Promise((r) => setTimeout(r, 45))
    }
    return (await readRemainingText()).length < threshold
  }

  // Reactive submit: trigger immediately once React/Slate enables the button (45ms cadence, ~40-90ms on warm views)
  // while still recovering cleanly if first-load SPA hydration wiped the composer text.
  const preferEnter = opts.submitMode === 'enter_or_button'
  if (preferEnter) {
    await new Promise((r) => setTimeout(r, 40))
    if (prompt.trim().length > 0 && (await readRemainingText()).length === 0) {
      await new Promise((r) => setTimeout(r, 350))
      await insertPromptText()
      await new Promise((r) => setTimeout(r, 60))
    }
    await pressTrustedEnter()
    const cleared = await waitComposerCleared(280)
    if (!cleared) {
      await clickSendButton()
    }
  } else {
    let clicked = false
    let reinserted = false
    const clickDeadline = Date.now() + 2_000
    while (Date.now() < clickDeadline) {
      clicked = await clickSendButton()
      if (clicked) break
      if (!reinserted && prompt.trim().length > 0 && (await readRemainingText()).length === 0) {
        reinserted = true
        await new Promise((r) => setTimeout(r, 300))
        await insertPromptText()
      }
      await new Promise((r) => setTimeout(r, 45))
    }
    if (!clicked) {
      await pressTrustedEnter()
    } else {
      const cleared = await waitComposerCleared(240)
      if (!cleared) {
        await pressTrustedEnter()
      }
    }
  }

  return { ok: true }
}

/**
 * Snapshot the latest assistant message (as clean Markdown preserving newlines & code blocks),
 * streaming indicator state, and any newly generated images inside the response DOM.
 */
export async function snapshotNativeViewResponse(
  host: NativeWebHost,
  viewKey: string,
  opts: {
    responseSelectors: readonly string[]
    streamingSelectors: readonly string[]
    stopSelectors: readonly string[]
  },
): Promise<NativeDomSnapshot> {
  return host
    .executeInView<NativeDomSnapshot>(
      viewKey,
      `(() => {
        const respSels = ${JSON.stringify(opts.responseSelectors)};
        const streamSels = ${JSON.stringify(opts.streamingSelectors)};
        const stopSels = ${JSON.stringify(opts.stopSelectors)};

        const toMarkdown = (root) => {
          if (!root) return '';
          const walk = (node) => {
            if (!node) return '';
            if (node.nodeType === 3) return node.nodeValue || '';
            if (node.nodeType !== 1) return '';
            const tag = node.tagName.toLowerCase();
            if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'button') return '';
            if (tag === 'br') return '\\n';
            if (tag === 'pre') {
              const codeEl = node.querySelector('code');
              const cls = codeEl?.className || '';
              const langMatch = cls.match(/language-([a-zA-Z0-9_+-]+)/);
              const lang = langMatch ? langMatch[1] : '';
              const code = (codeEl || node).textContent || '';
              return '\\n\`\`\`' + lang + '\\n' + code.replace(/\\n$/, '') + '\\n\`\`\`\\n\\n';
            }
            if (tag === 'code') {
              if (node.closest('pre')) return node.textContent || '';
              return '\`' + (node.textContent || '') + '\`';
            }
            if (tag === 'img') {
              const src = node.getAttribute('src') || '';
              const alt = (node.getAttribute('alt') || 'image').replace(/[\\[\\]]/g, '');
              if (src && /^https?:/i.test(src) && (node.naturalWidth || 200) >= 80) {
                return '![' + alt + '](' + src + ')';
              }
              return '';
            }
            let inner = '';
            for (const child of node.childNodes) inner += walk(child);
            if (/^h[1-6]$/.test(tag)) {
              const lvl = Number(tag[1]);
              return '\\n' + '#'.repeat(lvl) + ' ' + inner.trim() + '\\n\\n';
            }
            if (tag === 'li') {
              const parentTag = node.parentElement?.tagName?.toLowerCase();
              if (parentTag === 'ol') {
                const start = Number(node.parentElement?.getAttribute('start') || 1) || 1;
                let idx = 0;
                for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
                  if (sib.tagName.toLowerCase() === 'li') idx += 1;
                }
                return (start + idx) + '. ' + inner.trim() + '\\n';
              }
              return '- ' + inner.trim() + '\\n';
            }
            if (tag === 'ul' || tag === 'ol') return '\\n' + inner + '\\n';
            if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'blockquote') {
              const trimmed = inner.trim();
              if (!trimmed) return '';
              return tag === 'blockquote'
                ? '\\n> ' + trimmed.replace(/\\n/g, '\\n> ') + '\\n\\n'
                : trimmed + '\\n\\n';
            }
            if (tag === 'strong' || tag === 'b') return inner.trim() ? '**' + inner.trim() + '**' : '';
            if (tag === 'em' || tag === 'i') return inner.trim() ? '*' + inner.trim() + '*' : '';
            if (tag === 'a') {
              const href = node.getAttribute('href') || '';
              return href && /^https?:/i.test(href) && inner.trim() ? '[' + inner.trim() + '](' + href + ')' : inner;
            }
            return inner;
          };
          const md = walk(root).replace(/\\n{3,}/g, '\\n\\n').trim();
          if (md) return md;
          return (root.innerText || '').trim();
        };

        let matched = [];
        for (const sel of respSels) {
          try {
            const list = Array.from(document.querySelectorAll(sel));
            if (list.length > 0) { matched = list; break; }
          } catch {}
        }
        const last = matched.length > 0 ? matched[matched.length - 1] : null;
        const text = last ? toMarkdown(last) : '';
        const imageUrls = [];
        if (last) {
          for (const img of Array.from(last.querySelectorAll('img'))) {
            const src = img.getAttribute('src') || '';
            const w = img.naturalWidth || img.getBoundingClientRect().width || 0;
            const h = img.naturalHeight || img.getBoundingClientRect().height || 0;
            if (/^https?:/i.test(src) && w >= 120 && h >= 120 && !imageUrls.includes(src)) {
              imageUrls.push(src);
            }
          }
        }
        const hasVisible = (sels) => {
          for (const s of sels) {
            try {
              const els = Array.from(document.querySelectorAll(s));
              for (const el of els) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) return true;
              }
            } catch {}
          }
          return false;
        };
        const hasStop = hasVisible(stopSels);
        const streaming = hasStop || hasVisible(streamSels);
        return {
          count: matched.length,
          text,
          streaming,
          hasStop,
          imageUrls,
          url: location.href,
        };
      })()`,
    )
    .catch(() => ({ count: 0, text: '', streaming: false, hasStop: false, imageUrls: [], url: '' }))
}

/**
 * Click a matching stop button inside a native WebView.
 */
export async function clickStopInNativeView(
  host: NativeWebHost,
  viewKey: string,
  stopSelectors: readonly string[],
): Promise<boolean> {
  return host
    .executeInView<boolean>(
      viewKey,
      `(() => {
        for (const sel of ${JSON.stringify(stopSelectors)}) {
          try {
            const els = Array.from(document.querySelectorAll(sel));
            for (const el of els) {
              if (!(el instanceof HTMLElement)) continue;
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) { el.click(); return true; }
            }
          } catch {}
        }
        return false;
      })()`,
    )
    .catch(() => false)
}

/**
 * Synchronize requested tools inside a native WebView using composer-scoped label matching:
 * enables requested tools that are OFF (opening collapsed `+`/Tools menus when needed) and
 * disables known tools that were left ON from a prior turn, while strictly excluding `nav, aside, [role="navigation"]`.
 */
export async function applyToolsInNativeView(
  host: NativeWebHost,
  viewKey: string,
  requestedTools: readonly string[] | undefined,
  toolLabelsById: Record<string, readonly string[]>,
  opts?: {
    inputSelectors?: readonly string[]
    menuTriggerSelectors?: readonly string[]
  },
): Promise<void> {
  const requestedSet = new Set((requestedTools ?? []).map((t) => String(t).toLowerCase()))
  const entries = Object.entries(toolLabelsById)
  if (!entries.length) return
  const inputSels = opts?.inputSelectors ?? [
    'div.ProseMirror[contenteditable="true"]',
    'div[role="textbox"][contenteditable="true"]',
    'textarea',
  ]
  const menuTriggerSels = opts?.menuTriggerSelectors ?? [
    'button[data-testid="composer-plus-btn"]',
    'button[data-testid*="plus" i]',
    'button[data-testid*="tools" i]',
    'button[aria-label*="Tools" i]',
    'button[aria-label*="工具"]',
    'button[aria-label*="More" i]',
    'button[aria-label*="更多"]',
    'button[aria-haspopup="menu"]',
    'button[aria-haspopup="listbox"]',
  ]
  // Process OFF transitions before ON transitions so overlapping label aliases can never cancel a requested tool.
  const orderedEntries = [
    ...entries.filter(([id]) => !requestedSet.has(id.toLowerCase())),
    ...entries.filter(([id]) => requestedSet.has(id.toLowerCase())),
  ]
  for (const [toolId, labels] of orderedEntries) {
    if (!labels?.length) continue
    const wantOn = requestedSet.has(toolId.toLowerCase())
    const clicked = await host
      .executeInView<boolean>(
        viewKey,
        `(async () => {
          const labels = ${JSON.stringify(labels.map((l) => l.toLowerCase()))};
          const wantOn = ${JSON.stringify(wantOn)};
          const inputSels = ${JSON.stringify(inputSels)};
          const menuTriggerSels = ${JSON.stringify(menuTriggerSels)};
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const isVis = (el) => {
            if (!el || !(el instanceof HTMLElement)) return false;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            const st = getComputedStyle(el);
            return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
          };
          const isNavExcluded = (el) =>
            Boolean(el.closest('nav, aside, [role="navigation"], [class*="sidebar" i], [class*="sider" i], [class*="history" i], [class*="conversation-list" i]'));

          // 1. Locate composer container strictly around the visible input/editor (never nav/aside).
          let inputEl = null;
          for (const sel of inputSels) {
            try {
              const cand = Array.from(document.querySelectorAll(sel)).find((n) => isVis(n) && !isNavExcluded(n));
              if (cand) { inputEl = cand; break; }
            } catch {}
          }
          let composerScope =
            inputEl?.closest(
              'form, fieldset, [class*="composer" i], [class*="chat-input" i], [class*="chatInput" i], [class*="input-area" i], [class*="inputArea" i], [class*="editor-wrap" i], [class*="input-box" i], [class*="inputBox" i], footer'
            ) || null;
          if (!composerScope && inputEl) {
            let cur = inputEl.parentElement;
            for (let depth = 0; cur && cur !== document.body && depth < 4; depth += 1) {
              if (cur.querySelectorAll('button, [role="button"]').length >= 2) {
                composerScope = cur;
                break;
              }
              cur = cur.parentElement;
            }
          }
          const scopes = composerScope
            ? [composerScope]
            : Array.from(document.querySelectorAll('form, fieldset, [class*="composer" i], [class*="input" i], footer')).filter((el) => isVis(el) && !isNavExcluded(el));
          if (!scopes.length) return false;

          const getBtnText = (btn) =>
            (btn.innerText || btn.getAttribute('aria-label') || btn.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          const isBtnActive = (btn) =>
            btn.getAttribute('aria-pressed') === 'true' ||
            btn.getAttribute('aria-checked') === 'true' ||
            btn.getAttribute('data-state') === 'on' ||
            btn.getAttribute('data-state') === 'checked' ||
            btn.getAttribute('data-active') === 'true' ||
            /\\b(?:active|selected|checked)\\b|is-active|is-selected|toggle-button--selected/i.test(String(btn.className || ''));
          const matchesLabel = (txt) =>
            Boolean(txt && txt.length <= 40 && labels.some((l) => txt === l || txt.includes(l)));

          // 2. Direct composer-scoped button check
          for (const scope of scopes) {
            const btns = Array.from(scope.querySelectorAll('button, [role="button"], [role="switch"], [role="checkbox"]'));
            for (const btn of btns) {
              if (!isVis(btn) || isNavExcluded(btn)) continue;
              const txt = getBtnText(btn);
              if (!matchesLabel(txt)) continue;
              const active = isBtnActive(btn);
              if (wantOn && !active) {
                btn.click();
                return true;
              }
              if (!wantOn && active) {
                const closeChild = btn.querySelector('button[aria-label*="Remove" i], button[aria-label*="Close" i], button[aria-label*="取消"], button[aria-label*="移除"]');
                (closeChild && isVis(closeChild) ? closeChild : btn).click();
                return true;
              }
              return false;
            }
          }

          // 3. Collapsed '+' / Tools / More menu fallback inside composer when turning a tool ON
          if (!wantOn) return false;
          const isActionNoise = (btn) => {
            const label = (
              (btn.getAttribute('aria-label') || '') + ' ' +
              (btn.getAttribute('data-testid') || '') + ' ' +
              (btn.innerText || '')
            ).toLowerCase();
            return /\\b(?:send|stop|voice|dictate|microphone|mic|model|submit)\\b|发送|停止|语音|麦克风|模型/i.test(label);
          };
          const triggers = [];
          const seenTrig = new Set();
          for (const scope of scopes) {
            for (const sel of menuTriggerSels) {
              let list = [];
              try { list = Array.from(scope.querySelectorAll(sel)); } catch {}
              for (const b of list) {
                if (seenTrig.has(b) || !isVis(b) || isNavExcluded(b) || isActionNoise(b)) continue;
                seenTrig.add(b);
                triggers.push(b);
              }
            }
            for (const b of scope.querySelectorAll('button, [role="button"]')) {
              if (seenTrig.has(b) || !isVis(b) || isNavExcluded(b) || isActionNoise(b)) continue;
              const t = (b.innerText || b.getAttribute('aria-label') || '').trim();
              if (t === '+' || /^(?:more|tools|技能|工具|更多)$/i.test(t)) {
                seenTrig.add(b);
                triggers.push(b);
              }
            }
          }

          const menuItemSel =
            '[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemcheckbox"], [role="menu"] [role="menuitemradio"], [role="menu"] button, [role="listbox"] [role="option"], [data-radix-popper-content-wrapper] button, [data-radix-popper-content-wrapper] [role="menuitem"], [data-radix-popper-content-wrapper] [role="menuitemcheckbox"], .ant-dropdown button, .ant-dropdown li, .ant-popover button, [class*="popover" i] button, [class*="dropdown" i] [role="menuitem"]';

          for (const trigger of triggers.slice(0, 3)) {
            const beforeNodes = new Set(Array.from(document.querySelectorAll(menuItemSel)).filter(isVis));
            trigger.click();
            await sleep(220);
            const candidates = Array.from(document.querySelectorAll(menuItemSel)).filter(
              (el) => isVis(el) && !isNavExcluded(el) && !beforeNodes.has(el),
            );
            const matched = candidates.find((el) => matchesLabel(getBtnText(el)));
            if (matched) {
              const active = isBtnActive(matched);
              if (!active) {
                matched.click();
                await sleep(160);
                return true;
              }
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              return false;
            }
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await sleep(90);
          }
          return false;
        })()`,
      )
      .catch(() => false)
    if (clicked) {
      await new Promise((r) => setTimeout(r, 140))
    }
  }
}

/**
 * Switch the active model inside a native WebView via its composer/header model selector dropdown,
 * strictly excluding navigation sidebars (`nav, aside, [role="navigation"]`).
 */
export async function selectModelInNativeView(
  host: NativeWebHost,
  viewKey: string,
  requestedModel: string | undefined,
  opts: {
    triggerSelectors: readonly string[]
    optionSelectors?: readonly string[]
    labelAliases?: readonly string[]
  },
): Promise<boolean> {
  const cleanReq = String(requestedModel || '').trim()
  if (!cleanReq) return false
  const tokens = [
    ...new Set(
      [cleanReq, ...(opts.labelAliases ?? [])]
        .map((s) => String(s || '').trim().toLowerCase())
        .filter(Boolean),
    ),
  ]
  const optSels = opts.optionSelectors ?? [
    '[role="menuitem"]',
    '[role="menuitemradio"]',
    '[role="option"]',
    '[data-radix-popper-content-wrapper] button',
    '.ant-dropdown-menu-item',
    '.ant-select-item-option',
    '[class*="popover" i] button',
    '[class*="dropdown" i] button',
    '[class*="model" i][class*="item" i]',
  ]
  return host
    .executeInView<boolean>(
      viewKey,
      `(async () => {
        const tokens = ${JSON.stringify(tokens)};
        const triggerSels = ${JSON.stringify(opts.triggerSelectors)};
        const optSels = ${JSON.stringify(optSels)};
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const isVis = (el) => {
          if (!el || !(el instanceof HTMLElement)) return false;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const st = getComputedStyle(el);
          return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
        };
        const isNavExcluded = (el) =>
          Boolean(el.closest('nav, aside, [role="navigation"], [class*="sidebar" i], [class*="sider" i]'));
        const getFirstLine = (el) =>
          (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '')
            .split('\\n')[0]
            .replace(/\\s+/g, ' ')
            .trim()
            .toLowerCase();
        const matchesToken = (txt) =>
          Boolean(txt && tokens.some((tok) => txt === tok || txt.includes(tok)));

        let trigger = null;
        for (const sel of triggerSels) {
          try {
            const cands = Array.from(document.querySelectorAll(sel)).filter((n) => isVis(n) && !isNavExcluded(n));
            if (cands.length > 0) {
              trigger = cands[0];
              break;
            }
          } catch {}
        }
        if (!trigger) return false;
        const curLabel = getFirstLine(trigger);
        if (matchesToken(curLabel)) return false;

        const combinedOptSel = optSels.join(', ');
        const beforeOpts = new Set(Array.from(document.querySelectorAll(combinedOptSel)).filter(isVis));
        trigger.click();
        await sleep(240);
        const items = Array.from(document.querySelectorAll(combinedOptSel)).filter(
          (el) => isVis(el) && !isNavExcluded(el) && !beforeOpts.has(el),
        );
        const exact = items.find((el) => {
          const line = getFirstLine(el);
          return tokens.some((tok) => line === tok);
        });
        const hit =
          exact ||
          items.find((el) => matchesToken(getFirstLine(el))) ||
          items.find((el) => matchesToken((el.innerText || el.getAttribute('aria-label') || '').toLowerCase()));
        if (hit) {
          const already =
            hit.getAttribute('aria-checked') === 'true' ||
            hit.getAttribute('aria-selected') === 'true';
          if (!already) {
            hit.click();
            await sleep(200);
            return true;
          }
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await sleep(80);
          return false;
        }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await sleep(80);
        return false;
      })()`,
    )
    .catch(() => false)
}

/**
 * Extract sidebar conversations from a native WebView as a universal fallback.
 */
export async function listConversationsFromNativeView(
  host: NativeWebHost,
  viewKey: string,
  opts: {
    selectors: readonly string[]
    hrefPattern?: string
    limit?: number
    offset?: number
    query?: string
  },
): Promise<ChatChromeConversation[]> {
  const raw = await host
    .executeInView<Array<{ id: string; title: string; url: string }>>(
      viewKey,
      `(() => {
        const sels = ${JSON.stringify(opts.selectors)};
        const hrefRe = ${opts.hrefPattern ? `new RegExp(${JSON.stringify(opts.hrefPattern)})` : 'null'};
        const seen = new Set();
        const items = [];
        for (const sel of sels) {
          let els = [];
          try { els = Array.from(document.querySelectorAll(sel)); } catch {}
          for (const el of els) {
            const a = el.tagName === 'A' ? el : el.closest('a') || el.querySelector('a');
            const href = a ? a.href : '';
            if (hrefRe && href && !hrefRe.test(href)) continue;
            const title = (el.innerText || el.getAttribute('title') || a?.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
            if (!title || title.length > 160) continue;
            const id = href || ('title:' + title);
            if (seen.has(id)) continue;
            seen.add(id);
            items.push({ id, title, url: href });
          }
          if (items.length >= 40) break;
        }
        return items;
      })()`,
    )
    .catch(() => [])

  const q = (opts.query || '').trim().toLowerCase()
  const filtered = q ? raw.filter((r) => r.title.toLowerCase().includes(q)) : raw
  const offset = Math.max(0, opts.offset ?? 0)
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 100))
  return filtered.slice(offset, offset + limit).map((item) => ({
    id: item.id,
    title: item.title,
    url: item.url,
    active: false,
  }))
}

/**
 * Read user/assistant turn pairs from a native WebView DOM as fallback,
 * preserving Markdown formatting (code blocks, headings, lists, links, and inline images).
 */
export async function readConversationFromNativeView(
  host: NativeWebHost,
  viewKey: string,
  opts: {
    userSelectors: readonly string[]
    assistantSelectors: readonly string[]
  },
): Promise<{ title: string; url: string; messages: NativeConversationMessage[]; imageUrls?: string[] }> {
  return host
    .executeInView<{ title: string; url: string; messages: NativeConversationMessage[]; imageUrls?: string[] }>(
      viewKey,
      `(() => {
        const userSels = ${JSON.stringify(opts.userSelectors)};
        const asstSels = ${JSON.stringify(opts.assistantSelectors)};
        const allImageUrls = [];
        const toMarkdown = (root) => {
          if (!root) return '';
          const walk = (node) => {
            if (!node) return '';
            if (node.nodeType === 3) return node.nodeValue || '';
            if (node.nodeType !== 1) return '';
            const tag = node.tagName.toLowerCase();
            if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'button') return '';
            if (tag === 'br') return '\\n';
            if (tag === 'pre') {
              const codeEl = node.querySelector('code');
              const cls = codeEl?.className || '';
              const langMatch = cls.match(/language-([a-zA-Z0-9_+-]+)/);
              const lang = langMatch ? langMatch[1] : '';
              const code = (codeEl || node).textContent || '';
              return '\\n\`\`\`' + lang + '\\n' + code.replace(/\\n$/, '') + '\\n\`\`\`\\n\\n';
            }
            if (tag === 'code') {
              if (node.closest('pre')) return node.textContent || '';
              return '\`' + (node.textContent || '') + '\`';
            }
            if (tag === 'img') {
              const src = (node.currentSrc || node.getAttribute('src') || '').trim();
              const alt = (node.getAttribute('alt') || 'image').replace(/[\\[\\]]/g, '');
              const nw = node.naturalWidth || node.getBoundingClientRect().width || 0;
              const nh = node.naturalHeight || node.getBoundingClientRect().height || 0;
              if (src && /^https?:/i.test(src) && (nw === 0 || (nw >= 80 && nh >= 80))) {
                if (!allImageUrls.includes(src)) allImageUrls.push(src);
                return '![' + alt + '](' + src + ')';
              }
              return '';
            }
            let inner = '';
            for (const child of node.childNodes) inner += walk(child);
            if (/^h[1-6]$/.test(tag)) {
              return '\\n' + '#'.repeat(Number(tag[1])) + ' ' + inner.trim() + '\\n\\n';
            }
            if (tag === 'li') {
              const parentTag = node.parentElement?.tagName?.toLowerCase();
              if (parentTag === 'ol') {
                const start = Number(node.parentElement?.getAttribute('start') || 1) || 1;
                let idx = 0;
                for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
                  if (sib.tagName.toLowerCase() === 'li') idx += 1;
                }
                return (start + idx) + '. ' + inner.trim() + '\\n';
              }
              return '- ' + inner.trim() + '\\n';
            }
            if (tag === 'ul' || tag === 'ol') return '\\n' + inner + '\\n';
            if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'blockquote') {
              const trimmed = inner.trim();
              if (!trimmed) return '';
              return tag === 'blockquote'
                ? '\\n> ' + trimmed.replace(/\\n/g, '\\n> ') + '\\n\\n'
                : trimmed + '\\n\\n';
            }
            if (tag === 'strong' || tag === 'b') return inner.trim() ? '**' + inner.trim() + '**' : '';
            if (tag === 'em' || tag === 'i') return inner.trim() ? '*' + inner.trim() + '*' : '';
            if (tag === 'a') {
              const href = node.getAttribute('href') || '';
              return href && /^https?:/i.test(href) && inner.trim() ? '[' + inner.trim() + '](' + href + ')' : inner;
            }
            return inner;
          };
          const md = walk(root).replace(/\\n{3,}/g, '\\n\\n').trim();
          return md || (root.innerText || '').trim();
        };
        const findAll = (sels) => {
          for (const s of sels) {
            try {
              const list = Array.from(document.querySelectorAll(s));
              if (list.length > 0) return list;
            } catch {}
          }
          return [];
        };
        const users = findAll(userSels).map((el) => ({ role: 'user', el }));
        const assts = findAll(asstSels).map((el) => ({ role: 'assistant', el }));
        const combined = [...users, ...assts].sort((a, b) => {
          const pos = a.el.compareDocumentPosition(b.el);
          if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
          if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
          return 0;
        });
        const messages = [];
        for (const item of combined) {
          const text = item.role === 'assistant' ? toMarkdown(item.el) : (item.el.innerText || '').trim();
          if (!text) continue;
          const prev = messages[messages.length - 1];
          if (prev && prev.role === item.role && prev.text === text) continue;
          messages.push({ role: item.role, text });
        }
        return {
          title: (document.title || '').replace(/\\s*[-|·].*$/, '').trim() || 'Chat',
          url: location.href,
          messages,
          imageUrls: allImageUrls.slice(0, 24),
        };
      })()`,
    )
    .catch(() => ({ title: 'Chat', url: '', messages: [], imageUrls: [] }))
}

/**
 * Discover live `@` apps/connectors/skills/GPTs inside a warm hidden native WebView
 * by triggering the provider's real `@` popover (and optionally `+ -> Apps` / Grok Skills menu)
 * via Blink native IME, then restoring the composer cleanly without leaving any draft.
 */
export async function discoverComposerOptionsInNativeView(
  host: NativeWebHost,
  viewKey: string,
  opts: {
    providerId: NativeProviderId
    inputSelectors: readonly string[]
    trigger: ChatComposerTrigger
    query?: string
    includeAppsMenu?: boolean
    includeGrokSkillsMenu?: boolean
  },
): Promise<ChatComposerChoice[]> {
  const inputSels = opts.inputSelectors
  const query = String(opts.query || '').trim()
  const trigger = opts.trigger

  // 1. Snapshot baseline options & focus input selector
  const init = await host
    .executeInView<{ ok: boolean; selector?: string; hadText?: boolean }>(
      viewKey,
      `(() => {
        const isVis = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          return r.width > 10 && r.height > 10 && st.visibility !== 'hidden' && st.display !== 'none';
        };
        const sels = ${JSON.stringify(inputSels)};
        for (const s of sels) {
          try {
            const el = Array.from(document.querySelectorAll(s)).find(isVis);
            if (el) {
              const txt = (el.isContentEditable ? (el.innerText || el.textContent) : el.value || '').replace(/[\\u200B\\uFEFF]/g, '').trim();
              el.focus();
              return { ok: true, selector: s, hadText: txt.length > 0 };
            }
          } catch {}
        }
        return { ok: false };
      })()`,
    )
    .catch((): { ok: boolean; selector?: string; hadText?: boolean } => ({ ok: false }))

  if (!init.ok || !init.selector || init.hadText) return []

  const results: ChatComposerChoice[] = []
  const seen = new Set<string>()
  const pushChoice = (item: ChatComposerChoice) => {
    const k = `${item.trigger}:${item.kind}:${item.label.toLowerCase()}`
    if (seen.has(k) || !item.label.trim()) return
    seen.add(k)
    results.push(item)
  }

  // 2. Capture baseline interactive nodes before typing trigger
  await host
    .executeInView(
      viewKey,
      `(() => {
        const itemSel = '[role="option"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[cmdk-item],button.mat-mdc-menu-item,gem-menu-item';
        const isVis = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden],[inert],[aria-hidden="true"]');
        window.__aexusComposerBaseline = new Set(Array.from(document.querySelectorAll(itemSel)).filter(isVis));
      })()`,
    )
    .catch(() => {})

  try {
    // Type trigger via real Blink IME so React/ProseMirror/Quill opens the genuine @ popover!
    if (typeof host.replaceFocusedTextInView === 'function') {
      await host.replaceFocusedTextInView(viewKey, trigger, init.selector)
      if (query) {
        await new Promise((r) => setTimeout(r, 220))
        await host.replaceFocusedTextInView(viewKey, query, init.selector, { append: true })
      }
    } else {
      await host.executeInView(
        viewKey,
        `(() => {
          const el = document.querySelector(${JSON.stringify(init.selector)});
          if (!el) return;
          el.focus();
          document.execCommand('insertText', false, ${JSON.stringify(trigger + query)});
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${JSON.stringify(trigger + query)} }));
        })()`,
      )
    }

    const discovered = await host
      .executeInView<ChatComposerChoice[]>(
        viewKey,
        `(async () => {
          const trigger = ${JSON.stringify(trigger)};
          const query = ${JSON.stringify(query)};
          const includeAppsMenu = ${JSON.stringify(Boolean(opts.includeAppsMenu))};
          const includeGrokSkillsMenu = ${JSON.stringify(Boolean(opts.includeGrokSkillsMenu))};
          const inputSelector = ${JSON.stringify(init.selector)};
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const clean = (v) => String(v || '').replace(/[\\u200B\\uFEFF]/g, '').replace(/\\s+/g, ' ').trim();
          const isVis = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && !el.closest('[hidden],[inert],[aria-hidden="true"]');
          const isEnabled = (el) => isVis(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
          const itemSel = '[role="option"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[cmdk-item],button.mat-mdc-menu-item,gem-menu-item';
          const panelSel = '[role="listbox"],[role="menu"],[cmdk-list],[data-radix-popper-content-wrapper],[data-base-ui-portal],[data-floating-ui-portal],[data-headlessui-portal],.cdk-overlay-pane,[role="dialog"][aria-label*="Plugins" i],[role="dialog"][aria-label*="Apps" i]';
          const NOISE_RE = /^(?:icon|avatar|logo|image|img|svg|menu|button|submit|send|stop|attach|voice|microphone|more|upgrade|plus|pro|close|back|settings|manage(?:\\s+apps)?|browse(?:\\s+(?:skills|apps|gpts))?|explore(?:\\s+gpts)?|see\\s+all.*|view\\s+all.*|feedback|dictate|read\\s+aloud|move\\s+to\\s+project|model|new\\s+bot|关闭|返回|设置|管理|浏览(?:技能|应用)?|查看所有.*|查看全部.*|反馈|听写|朗读|移至项目|模型|新建\\s*bot)$/i;
          const BUILTIN_TOOL_RE = /^(?:add photos?\\s*&?\\s*files?|add from library|add browser tabs?|upload.*|create image|web search|deep research|canvas|study(?:\\s+and\\s+learn)?|thinking|more|add files and more|add custom gpt|use voice mode|start voice|dictate|send prompt|上传.*|从资料库添加|添加浏览器标签页|创建图像|联网搜索|深度研究|学习辅导|学习模式|画布|更多)$/i;

          const splitTextParts = (el) => {
            const rawLines = (el.innerText || '').split('\\n').map(clean).filter(Boolean);
            if (rawLines.length >= 2) return rawLines;
            const parts = [];
            const walk = (node) => {
              if (node.nodeType === 3) {
                const v = clean(node.nodeValue);
                if (v) parts.push(v);
                return;
              }
              if (node.nodeType !== 1) return;
              if (node.matches('svg,mat-icon,kbd,[aria-hidden="true"],[role="img"]')) return;
              if (getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden') return;
              for (const child of node.childNodes) walk(child);
            };
            walk(el);
            const dedup = [];
            for (const p of parts) if (dedup[dedup.length - 1] !== p) dedup.push(p);
            return dedup;
          };

          const describeNode = (el, origin) => {
            const parts = splitTextParts(el);
            const aria = el.getAttribute('aria-label');
            const label = clean(parts[0] || (aria ? clean(aria).split(', ')[0] : ''));
            if (!label || label.length > 100 || NOISE_RE.test(label)) return null;
            if (origin === 'apps-menu' && BUILTIN_TOOL_RE.test(label)) return null;
            const description = parts.length > 1 ? clean(parts.slice(1).join(' · ')).slice(0, 140) : '';
            const group = el.closest('[role="group"],[cmdk-group],ul');
            const heading = group?.querySelector('[cmdk-group-heading],[role="heading"],h2,h3,h4');
            const section = [group?.getAttribute('aria-label'), heading && !el.contains(heading) ? clean(heading.textContent) : '', el.getAttribute('data-testid')].filter(Boolean).join(' ');
            const looksLikeSkillSlug = /^[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(label) && !/^djf[-_](?:mac|gpu)$/i.test(label);
            let kind = 'tool';
            if (/\\bapps?\\b|connector|plugins?|extensions?|应用|插件|关联应用|扩展/i.test(section)) kind = 'app';
            else if (/skill|技能|gems?/i.test(section) || (trigger === '@' && looksLikeSkillSlug)) kind = 'skill';
            else if (trigger === '@') kind = 'app';
            return {
              trigger,
              query,
              label,
              ...(description ? { description } : {}),
              kind,
              ...(origin ? { origin } : {}),
            };
          };

          const baseline = window.__aexusComposerBaseline instanceof Set ? window.__aexusComposerBaseline : new Set();
          const queryOptions = () => {
            const allSel = itemSel + ',' + panelSel.split(',').map((s) => s + ' button').join(',');
            return Array.from(document.querySelectorAll(allSel)).filter((n) => isEnabled(n) && !baseline.has(n));
          };

          let newNodes = [];
          for (let i = 0; i < 12; i++) {
            newNodes = queryOptions();
            if (newNodes.length > 0) break;
            await sleep(80);
          }

          const out = [];
          const seenKeys = new Set();
          const addNode = (node, origin) => {
            const item = describeNode(node, origin);
            if (!item) return;
            if (query && !item.label.toLowerCase().includes(query.toLowerCase())) return;
            const k = item.kind + ':' + item.label.toLowerCase();
            if (seenKeys.has(k)) return;
            seenKeys.add(k);
            out.push(item);
          };
          for (const n of newNodes) addNode(n, 'apps-menu');

          // Fallback 2: ChatGPT "+" -> "Apps" / "More" submenu when typing @ opened nothing
          if (out.length === 0 && includeAppsMenu && trigger === '@') {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await sleep(60);
            const plusBtn = Array.from(document.querySelectorAll('button[data-testid="composer-plus-btn"], button[aria-label*="Add files" i], button[aria-label*="添加文件"]')).find(isEnabled);
            if (plusBtn) {
              const before = new Set(Array.from(document.querySelectorAll(itemSel + ', [role="menu"] button')).filter(isEnabled));
              const r = plusBtn.getBoundingClientRect();
              const cx = r.left + r.width / 2;
              const cy = r.top + r.height / 2;
              plusBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, isPrimary: true, button: 0, clientX: cx, clientY: cy, pointerType: 'mouse' }));
              plusBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy }));
              let rows = [];
              for (let i = 0; i < 8; i++) {
                await sleep(70);
                rows = Array.from(document.querySelectorAll(itemSel + ', [role="menu"] button, [data-radix-popper-content-wrapper] button')).filter((n) => isEnabled(n) && !before.has(n));
                if (rows.length > 0) break;
              }
              if (rows.length === 0) {
                plusBtn.click();
                for (let i = 0; i < 8; i++) {
                  await sleep(70);
                  rows = Array.from(document.querySelectorAll(itemSel + ', [role="menu"] button, [data-radix-popper-content-wrapper] button')).filter((n) => isEnabled(n) && !before.has(n));
                  if (rows.length > 0) break;
                }
              }
              const subTrigger = rows.find((item) => /^(?:more(?:\\s+(?:options|tools))?|apps?|connected apps?|connectors?|plugins?|更多(?:选项|工具)?|应用|插件|连接器)$/i.test(splitTextParts(item)[0] || clean(item.getAttribute('aria-label'))));
              if (subTrigger) {
                const subBefore = new Set([...before, ...rows]);
                const sr = subTrigger.getBoundingClientRect();
                const sc = { bubbles: true, composed: true, cancelable: true, view: window, clientX: sr.left + sr.width / 2, clientY: sr.top + sr.height / 2, button: 0 };
                subTrigger.dispatchEvent(new PointerEvent('pointerover', { ...sc, pointerType: 'mouse' }));
                subTrigger.dispatchEvent(new MouseEvent('mouseenter', sc));
                subTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
                let subRows = [];
                for (let i = 0; i < 7; i++) {
                  await sleep(70);
                  subRows = Array.from(document.querySelectorAll(itemSel + ', [role="menu"] button, [data-radix-popper-content-wrapper] button')).filter((n) => isEnabled(n) && !subBefore.has(n));
                  if (subRows.length > 0) break;
                }
                if (subRows.length === 0) {
                  subTrigger.click();
                  for (let i = 0; i < 7; i++) {
                    await sleep(70);
                    subRows = Array.from(document.querySelectorAll(itemSel + ', [role="menu"] button, [data-radix-popper-content-wrapper] button')).filter((n) => isEnabled(n) && !subBefore.has(n));
                    if (subRows.length > 0) break;
                  }
                }
                for (const srNode of [...rows, ...subRows]) addNode(srNode, 'apps-menu');
              } else {
                for (const rNode of rows) addNode(rNode, 'apps-menu');
              }
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            }
          }

          // Fallback 3: Grok attach -> Skills / Connectors menu
          if (includeGrokSkillsMenu && trigger === '@') {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await sleep(60);
            const attachBtn = Array.from(document.querySelectorAll('button[data-testid="attach-button"], button[aria-label*="Add files" i]')).find(isEnabled);
            if (attachBtn) {
              if (attachBtn.getAttribute('aria-expanded') !== 'true') attachBtn.click();
              await sleep(260);
              const menuItems = Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemcheckbox"]')).filter(isEnabled);
              const skillsItem = menuItems.find((n) => /^(?:skills|技能|connectors?|连接器)$/i.test(splitTextParts(n)[0] || clean(n.getAttribute('aria-label'))));
              if (skillsItem) {
                skillsItem.click();
                await sleep(260);
                const subItems = Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemcheckbox"]')).filter(isEnabled);
                for (const sNode of subItems) {
                  const item = describeNode(sNode, 'apps-menu');
                  if (item) addNode(sNode, 'apps-menu');
                }
              }
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            }
          }

          return out.slice(0, 60);
        })()`,
      )
      .catch(() => [])

    for (const item of discovered ?? []) pushChoice(item)
  } finally {
    // Always restore composer cleanly: Escape overlays and clear the temporary `@` / `/` trigger!
    if (typeof host.pressKeyInView === 'function') {
      await host.pressKeyInView(viewKey, 'Escape', init.selector).catch(() => {})
    }
    if (typeof host.replaceFocusedTextInView === 'function') {
      await host.replaceFocusedTextInView(viewKey, '', init.selector).catch(() => {})
    }
    await host
      .executeInView(
        viewKey,
        `(() => {
          delete window.__aexusComposerBaseline;
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
          const el = document.querySelector(${JSON.stringify(init.selector)});
          if (el) {
            el.focus();
            if (el.isContentEditable) {
              try {
                const sel = window.getSelection();
                const range = document.createRange();
                range.selectNodeContents(el);
                sel?.removeAllRanges();
                sel?.addRange(range);
                document.execCommand('delete', false);
              } catch {}
            } else if ('value' in el) {
              const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(el, '');
              else el.value = '';
              el.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
        })()`,
      )
      .catch(() => {})
  }

  return results
}

/**
 * Scan the latest assistant turn / confirmation widget inside a native WebView for
 * genuine clickable interactive buttons (confirmations, tool approvals, choice cards, follow-up suggestions),
 * filtering out standard message-footer toolbar buttons (Copy, Like, Dislike, Share, Regenerate, Edit, Read Aloud).
 */
export async function detectInteractiveButtonsInNativeView(
  host: NativeWebHost,
  viewKey: string,
  opts: {
    turnSelectors: readonly string[]
    extraContainerSelectors?: readonly string[]
  },
): Promise<ChatInteractiveAction[]> {
  const raw = await host
    .executeInView<ChatInteractiveAction[]>(
      viewKey,
      `(() => {
        const turnSels = ${JSON.stringify(opts.turnSelectors)};
        const extraSels = ${JSON.stringify(opts.extraContainerSelectors ?? [])};
        const isVis = (el) => {
          if (!el || !(el instanceof HTMLElement)) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 20 || r.height < 16) return false;
          const st = getComputedStyle(el);
          return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
        };
        const TOOLBAR_NOISE_RE = /^(?:copy|copied|copy code|like|dislike|good response|bad response|thumbs up|thumbs down|share|regenerate|retry|try again|edit|speak|read aloud|listen|more|more actions|export|download|close|dismiss|hide|show|expand|collapse|sources?|citations?|view sources?|thinking|thought process|show thinking|hide thinking|复制|已复制|复制代码|点赞|点踩|赞|踩|分享|重新生成|重试|换一个|编辑|朗读|播报|更多|导出|下载|关闭|收起|展开|引用|来源|思考过程|查看来源)$/i;

        let latestTurn = null;
        for (const s of turnSels) {
          try {
            const list = Array.from(document.querySelectorAll(s));
            if (list.length > 0) { latestTurn = list[list.length - 1]; break; }
          } catch {}
        }

        const scopes = [];
        if (latestTurn) {
          scopes.push(latestTurn);
          const turnCard = latestTurn.closest(
            '[data-testid="receive_message"], [data-role="assistant"], .message-card-wrap, article, model-response, [class*="answerItem"], [class*="segment-content"], [class*="message-block-container"]'
          );
          if (turnCard && turnCard !== document.body && turnCard.tagName !== 'MAIN' && !scopes.includes(turnCard)) {
            scopes.push(turnCard);
          }
        }
        for (const es of extraSels) {
          try {
            for (const el of document.querySelectorAll(es)) {
              if (isVis(el) && !scopes.includes(el)) scopes.push(el);
            }
          } catch {}
        }
        if (!scopes.length) return [];

        const found = [];
        const seen = new Set();
        for (const scope of scopes) {
          const btns = Array.from(scope.querySelectorAll('button, [role="button"]')).filter((b) => {
            if (!isVis(b)) return false;
            if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
            if (b.closest('pre, code, .code-block, .chats-code-block, [data-testid="copy-turn-action-button"], [class*="action-bar"], [class*="message-actions"], .response-footer, message-actions, model-thoughts')) return false;
            return true;
          });
          for (const b of btns) {
            const rawText = (b.innerText || b.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
            if (!rawText || rawText.length < 2 || rawText.length > 88) continue;
            if (TOOLBAR_NOISE_RE.test(rawText)) continue;
            // Skip icon-only buttons or pure numbers/punctuation
            if (/^[\\d\\s.,·•+-]+$/.test(rawText)) continue;
            const key = rawText.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);

            let kind = 'choice';
            let primary = false;
            if (/start research|开始研究|begin research|confirm plan|确认计划|启动研究/i.test(rawText)) {
              kind = 'confirm_research';
              primary = true;
            } else if (/^(?:allow|approve|confirm|continue|proceed|run|execute|accept|yes|ok|允许|批准|确认|继续|执行|同意|确定)(?:\\b|\\s|$)/i.test(rawText)) {
              kind = 'approve';
              primary = true;
            } else if (/^(?:deny|reject|decline|cancel|skip|no|拒绝|取消|跳过|不允许)(?:\\b|\\s|$)/i.test(rawText)) {
              kind = 'reject';
            } else if (/edit plan|修改计划|调整计划/i.test(rawText)) {
              kind = 'choice';
            } else if (b.closest('[class*="suggest" i], [class*="follow" i], [data-testid*="follow" i], [class*="recommend" i]')) {
              kind = 'followup';
            }
            found.push({
              id: 'btn_' + found.length + '_' + key.replace(/[^a-z0-9\\u4e00-\\u9fa5]+/gi, '_').slice(0, 24),
              label: rawText,
              kind,
              nativeLabel: rawText,
              ...(kind === 'choice' || kind === 'followup' ? { replyText: rawText } : {}),
              ...(primary ? { primary: true } : {}),
            });
            if (found.length >= 8) break;
          }
          if (found.length >= 8) break;
        }
        return found;
      })()`,
    )
    .catch(() => [])
  return Array.isArray(raw) ? raw : []
}

/**
 * Click a visible interactive button by its exact label/aria-label inside a native WebView.
 */
export async function clickInteractiveButtonInNativeView(
  host: NativeWebHost,
  viewKey: string,
  label: string,
  opts?: {
    turnSelectors?: readonly string[]
    extraContainerSelectors?: readonly string[]
  },
): Promise<boolean> {
  return host
    .executeInView<boolean>(
      viewKey,
      `(() => {
        const target = ${JSON.stringify(label.trim().toLowerCase())};
        const turnSels = ${JSON.stringify(opts?.turnSelectors ?? [])};
        const extraSels = ${JSON.stringify(opts?.extraContainerSelectors ?? [])};
        const isVis = (el) => {
          if (!el || !(el instanceof HTMLElement)) return false;
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          return r.width > 10 && r.height > 10 && st.display !== 'none' && st.visibility !== 'hidden';
        };
        const scopes = [];
        for (const s of turnSels) {
          try {
            const list = Array.from(document.querySelectorAll(s));
            if (list.length > 0) {
              const latest = list[list.length - 1];
              scopes.push(latest);
              const turnCard = latest.closest(
                '[data-testid="receive_message"], [data-role="assistant"], .message-card-wrap, article, model-response, [class*="answerItem"], [class*="segment-content"], [class*="message-block-container"]'
              );
              if (turnCard && turnCard !== document.body && turnCard.tagName !== 'MAIN' && !scopes.includes(turnCard)) {
                scopes.push(turnCard);
              }
              break;
            }
          } catch {}
        }
        for (const s of extraSels) {
          try {
            for (const el of document.querySelectorAll(s)) if (isVis(el)) scopes.push(el);
          } catch {}
        }
        scopes.push(document);
        for (const scope of scopes) {
          const btns = Array.from(scope.querySelectorAll('button, [role="button"]')).filter((b) => isVis(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
          const exact = btns.find((b) => (b.innerText || b.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase() === target);
          const partial = exact || btns.find((b) => (b.innerText || b.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase().includes(target));
          if (partial) {
            partial.click();
            return true;
          }
        }
        return false;
      })()`,
    )
    .catch(() => false)
}

/**
 * Stage any generated external image URLs locally and append Markdown image links if absent.
 */
export async function appendStagedNativeImages(
  host: NativeWebHost,
  providerId: NativeProviderId,
  text: string,
  imageUrls: readonly string[],
): Promise<string> {
  if (!imageUrls.length) return text
  let out = text
  const stagedLines: string[] = []
  for (let i = 0; i < Math.min(imageUrls.length, 4); i++) {
    const url = imageUrls[i]
    if (!url) continue
    const localUrl = await stageNativeGeneratedImage(host, providerId, url)
    if (localUrl) {
      if (out.includes(url)) {
        out = out.split(url).join(localUrl)
      } else if (!out.includes(localUrl)) {
        stagedLines.push(`![Generated Image ${i + 1}](${localUrl})`)
      }
    }
  }
  if (stagedLines.length > 0) {
    out = out ? `${out.trimEnd()}\n\n${stagedLines.join('\n')}` : stagedLines.join('\n')
  }
  return out
}

export function buildStaticToolList(
  defs: ReadonlyArray<{ id: string; name: string; icon: string; inMenu?: boolean }>,
): ChatToolState[] {
  return defs.map((d) => ({
    id: d.id,
    name: d.name,
    icon: d.icon,
    active: false,
    ...(d.inMenu ? { inMenu: true } : {}),
  }))
}

export type NativePageBlocker = {
  kind: 'none' | 'login' | 'challenge'
  detail?: string
}

/**
 * Inspect visible modals/iframes inside a native WebView to fail fast when a site presents
 * an interactive login prompt or an anti-bot/WAF challenge (never bypasses challenges).
 */
export async function detectNativePageBlocker(
  host: NativeWebHost,
  viewKey: string,
): Promise<NativePageBlocker> {
  return host
    .executeInView<NativePageBlocker>(
      viewKey,
      `(() => {
        const isVis = (el) => {
          if (!el || !(el instanceof HTMLElement)) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 40 || r.height < 30) return false;
          const st = getComputedStyle(el);
          return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
        };
        // 1. WAF / CAPTCHA / slider / Cloudflare / Alibaba baxia challenge detection
        const challengeIframe = document.querySelector(
          'iframe[src*="_____tmd_____"], iframe[src*="punish"], iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], iframe[src*="captcha"], .baxia-dialog, #baxia-dialog-content, .nc-container, .cf-turnstile'
        );
        if (challengeIframe && isVis(challengeIframe)) {
          return { kind: 'challenge', detail: 'Site security verification prompt detected' };
        }
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"], .ant-modal, [class*="modal"], [class*="Modal"], [class*="login-modal"], [class*="LoginModal"]')).filter(isVis);
        for (const d of dialogs) {
          const txt = (d.innerText || '').trim();
          if (!txt) continue;
          if (/滑动验证|安全验证|人机验证|拖动滑块|verify you are human|captcha|punish/i.test(txt)) {
            return { kind: 'challenge', detail: txt.slice(0, 100) };
          }
          if (/扫码登录|手机(?:号)?登录|验证码登录|立即登录|登录(?:后)?继续|登录或注册|sign in to continue|log in to/i.test(txt)) {
            return { kind: 'login', detail: txt.slice(0, 100) };
          }
        }
        return { kind: 'none' };
      })()`,
    )
    .catch(() => ({ kind: 'none' }))
}
