/**
 * Aexus Bot Chats Relay Content Script — 100% CSP-safe (zero eval/new Function) DOM engine
 * running natively inside logged-in Chrome AI web pages.
 */

(() => {
  const implementation = chrome.runtime.getManifest().version;
  if (window.__AEXUS_CHATS_CONTENT_IMPLEMENTATION__ === implementation) return;
  window.__AEXUS_CHATS_CONTENT_IMPLEMENTATION__ = implementation;
  window.__AEXUS_CHATS_CONTENT_INSTALLED__ = true;
  if (window.__AEXUS_CHATS_CONTENT_LISTENER__) {
    try {
      chrome.runtime.onMessage.removeListener(window.__AEXUS_CHATS_CONTENT_LISTENER__);
    } catch {}
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const waitForCondition = (check, maxMs = 600) => {
    const immediate = check();
    if (immediate) return Promise.resolve(immediate);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        observer.disconnect();
        clearTimeout(timer);
        resolve(value);
      };
      const observer = new MutationObserver(() => {
        try {
          const val = check();
          if (val) finish(val);
        } catch {}
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      const timer = setTimeout(() => {
        try {
          finish(check() || null);
        } catch {
          finish(null);
        }
      }, maxMs);
    });
  };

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

  const domToMarkdown = (node) => globalThis.aexusRelayMarkdown(node, true);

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
    let currentModel = '';
    let currentEffort = '';
    try {
      const trig = findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter);
      if (trig) {
        currentModel = extractModelLabel(trig);
        currentEffort = extractEffortLabel(trig);
      }
      if (!currentEffort) {
        const effTrig = findEffortTrigger(adapter);
        if (effTrig) currentEffort = extractEffortLabel(effTrig);
      }
    } catch {}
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
      currentModel,
      currentEffort,
      readyState: document.readyState,
    };
  };

  const confirmedResearchButtons = new WeakSet();
  const RESEARCH_START_BTN_RE = /^(?:start(?:\s+research)?(?:\s*\(?\d+\)?)?|begin(?:\s+research)?|开始研究|启动研究|确认并开始研究|确认研究计划|confirm(?:\s+(?:and\s+start|research))?\s*plan)$/i;
  const RESEARCH_SIBLING_RE = /^(?:edit|cancel|edit\s+plan|编辑|取消|修改计划)$/i;
  const RESEARCH_CANCEL_BTN_RE = /^(?:cancel|stop\s+research|cancel\s+research|取消研究|停止研究)$/i;
  const RESEARCH_RUNNING_TEXT_RE = /(?:^|\n)\s*(?:Researching|Starting research|Searching(?:\s+the\s+web)?|Gathering sources|Reading sources|Analyzing sources|Creating report|Updating report|Working on|Worked for \d|Deep research in progress|已启动\s*\*{0,2}\s*Deep\s*Research|已启动深度研究|正在研究|正在启动深度研究|正在检索|正在收集资料|正在阅读资料|正在整理报告|正在撰写报告)/i;
  const RESEARCH_STUB_TEXT_RE = /(?:已启动\s*\*{0,2}\s*Deep\s*Research|已启动深度研究|Started\s+Deep\s*Research|研究面板中调整研究方向|完成后将在该面板中呈现完整报告|I['’]ll start researching|Starting Deep Research)/i;

  const preparingPlan = text => /^(?:(?:正在)?(?:生成|制定|拟定|准备)研究计划|(?:generating|creating|preparing)(?: a| your)? research plan)[.。…\s]*$/i.test((text || '').trim());

  const preparingImage = text => /^(?:(?:正在|开始)(?:创建|生成|绘制|制作)(?:您|你)?(?:的)?(?:图片|图像)|(?:creating|generating|drawing)(?: an?| your| the)? (?:image|picture))[.。…\s]*$/i.test((text || '').trim());

  // Share the frame and shadow-root discovery across the selectors for a single snapshot.
  const makeDeepQuery = () => {
    const childrenByScope = new WeakMap();
    const childrenOf = scope => {
      if (childrenByScope.has(scope)) return childrenByScope.get(scope);
      const children = [];
      for (const el of scope.querySelectorAll('*')) {
        if (el.shadowRoot) children.push(el.shadowRoot);
        if (el.tagName === 'IFRAME') {
          try { if (el.contentDocument) children.push(el.contentDocument); } catch {}
        }
      }
      childrenByScope.set(scope, children);
      return children;
    };
    return (root, selector, maxDepth = 4) => {
      const results = new Set();
      const seen = new Set();
      const visit = (scope, depth) => {
        if (!scope || seen.has(scope)) return;
        seen.add(scope);
        try { for (const el of scope.querySelectorAll(selector)) results.add(el); } catch {}
        if (depth < maxDepth) for (const nested of childrenOf(scope)) visit(nested, depth + 1);
      };
      visit(root || document, 0);
      return [...results];
    };
  };

  const queryAllDeep = (root, selector, depth) => makeDeepQuery()(root, selector, depth);

  const extractQuestionsFromText = (text) => {
    if (!text) return [];
    const lines = String(text)
      .split('\n')
      .map((l) => l.replace(/^[\s\-*•\d.)、]+/, '').trim())
      .filter((l) => l.length >= 6 && l.length <= 240 && /[?？]$/.test(l));
    return [...new Set(lines)].slice(0, 8);
  };

  const extractPlanMeta = (card) => {
    if (!card) return { title: '', planSummary: '', steps: [] };
    const heading = card.querySelector('h1, h2, h3, h4, [class*="title" i], [data-test-id*="title" i]');
    const title = (heading?.innerText || heading?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    const stepNodes = [...card.querySelectorAll('li, [class*="step" i], [data-test-id*="step" i]')].filter(isVisible);
    const steps = [...new Set(
      stepNodes
        .map((n) => (n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim())
        .filter((s) => s.length >= 4 && s.length <= 220 && !RESEARCH_START_BTN_RE.test(s) && !RESEARCH_SIBLING_RE.test(s))
    )].slice(0, 12);
    const rawText = (card.innerText || card.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    const planSummary = rawText.slice(0, 1200);
    return { title, planSummary, steps };
  };

  const parseSourcesCount = (text) => {
    if (!text) return undefined;
    const m =
      String(text).match(/(\d+)\s*(?:sources?|websites?|pages?|results?)\b/i) ||
      String(text).match(/(?:查阅|搜索|检索|浏览|引用|参考|找到)[了过]?\s*(\d+)\s*(?:个)?(?:来源|网页|网站|篇|条)/);
    if (!m) return undefined;
    const n = Number(m[1]);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const findResearchPlanStartButton = (latest, findDeep = queryAllDeep) => {
    const skip = 'nav, aside, header, form, [role="navigation"]';
    const scanScope = (scope) => {
      if (!scope) return null;
      for (const btn of findDeep(scope, 'button, [role="button"]')) {
        if (!isVisible(btn) || btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
        if (btn.closest && btn.closest(skip)) continue;
        const raw = (btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim();
        const aria = (btn.getAttribute('aria-label') || '').trim();
        if (!RESEARCH_START_BTN_RE.test(raw) && !RESEARCH_START_BTN_RE.test(aria)) continue;
        const card =
          btn.closest?.('deep-research-confirmation-widget, article, section, [class*="card"], [class*="research"], [class*="plan"], div.rounded-2xl, div.rounded-xl, div.border') ||
          btn.parentElement?.parentElement;
        if (!card) continue;
        const siblingBtns = [...card.querySelectorAll('button, [role="button"]')].filter((b) => b !== btn && isVisible(b));
        const hasPlanSibling = siblingBtns.some((b) => RESEARCH_SIBLING_RE.test((b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim()));
        const cardText = (card.innerText || '').slice(0, 1000);
        const looksLikeResearchCard =
          card.tagName === 'DEEP-RESEARCH-CONFIRMATION-WIDGET' ||
          hasPlanSibling ||
          /deep\s*research|深度研究|研究计划|research\s+plan|开始研究|start\s+research/i.test(cardText);
        if (looksLikeResearchCard) return { btn, card, label: raw || aria || 'Start research' };
      }
      return null;
    };
    const turn = latest?.closest?.('model-response') || latest;
    if (turn) {
      const widget = findDeep(turn, 'deep-research-confirmation-widget')[0];
      const confirm = widget?.querySelector('[data-test-id="confirm-button"] button, button[data-test-id="confirm-button"]');
      if (confirm && isVisible(confirm) && !confirm.disabled && confirm.getAttribute('aria-disabled') !== 'true') {
        const label = (confirm.innerText || confirm.textContent || confirm.getAttribute('aria-label') || 'Start research').trim();
        return { btn: confirm, card: widget, label };
      }
      const direct = scanScope(turn);
      if (direct) return direct;
    }
    // Also check document-level portals/dialogs/widgets in case the plan card is mounted outside the turn
    for (const widget of findDeep(document, 'deep-research-confirmation-widget, [data-testid*="research-plan" i], [role="dialog"][aria-label*="research" i], [role="dialog"][aria-label*="研究"]')) {
      if (!isVisible(widget)) continue;
      const found = scanScope(widget);
      if (found) return found;
    }
    return null;
  };

  const confirmResearch = (params = {}) => {
    const adapter = params.adapter || {};
    let latest = null;
    for (const sel of adapter.responseSelectors || []) {
      try {
        const found = Array.from(document.querySelectorAll(sel));
        if (found.length) {
          latest = found.at(-1);
          break;
        }
      } catch {}
    }
    const planStart = findResearchPlanStartButton(latest) || findResearchPlanStartButton(document.body);
    if (!planStart?.btn) {
      return { ok: true, confirmed: false, error: '未找到待确认的研究计划按钮' };
    }
    confirmedResearchButtons.add(planStart.btn);
    realisticClick(planStart.btn);
    return { ok: true, confirmed: true, label: planStart.label || 'Start research' };
  };

  const detectResearchRunning = (latest, opts, findDeep = queryAllDeep) => {
    if (!latest) return { running: false, phase: '', title: '', sourcesCount: undefined, steps: [] };
    const turn = latest.closest?.('model-response') || latest;
    const progress = findDeep(turn, 'immersive-entry-chip gem-processing-card.processing, gem-processing-card.processing')[0];
    if (progress) {
      const step = progress.querySelector('.current-step')?.textContent?.trim() || '';
      const title = progress.querySelector('.card-title')?.textContent?.trim() || '';
      const pText = (progress.innerText || '').slice(0, 1000);
      const sourcesCount = parseSourcesCount(pText);
      const steps = [...progress.querySelectorAll('.step-item, li, .current-step')]
        .map((n) => (n.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 10);
      return { running: true, phase: step || '深度研究进行中…', title, sourcesCount, steps };
    }
    const skip = 'nav, aside, header, form, [role="navigation"]';
    const progressEl = findDeep(turn, '[role="progressbar"]').find(isVisible);
    if (progressEl) {
      const container = progressEl.closest?.('article, section, [class*="research" i], [class*="card" i]') || turn;
      const cText = (container?.innerText || '').slice(0, 1200);
      return {
        running: true,
        phase: '深度研究进行中，正在检索与整理报告…',
        title: '',
        sourcesCount: parseSourcesCount(cText),
        steps: [],
      };
    }

    for (const btn of findDeep(turn, 'button, [role="button"]')) {
      if (!isVisible(btn) || btn.disabled) continue;
      if (btn.closest && btn.closest(skip)) continue;
      const txt = (btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (RESEARCH_CANCEL_BTN_RE.test(txt)) {
        const container = btn.closest?.('article, section, [class*="research"], [data-testid*="research"], div') || btn.parentElement;
        const cText = (container?.innerText || '').slice(0, 1000);
        if (/deep\s*research|深度研究|research|searching|sources|worked\s+for|研究/i.test(cText)) {
          return {
            running: true,
            phase: '深度研究进行中，正在检索资料与生成报告…',
            title: '',
            sourcesCount: parseSourcesCount(cText),
            steps: [],
          };
        }
      }
    }

    const tailTurn = latest;
    if (tailTurn) {
      const snippet = (tailTurn.innerText || '').slice(0, 1200);
      const hasRunningProgress = RESEARCH_RUNNING_TEXT_RE.test(snippet);
      const isLaunchStub = snippet.length < 700 && RESEARCH_STUB_TEXT_RE.test(snippet);
      if (hasRunningProgress || isLaunchStub) {
        const hasFinishedActions = Boolean(
          tailTurn.querySelector('button[aria-label*="Copy" i], button[aria-label*="复制"], button[data-testid="copy-turn-action-button"]')
        );
        const isShortStub = snippet.length < 700 && (/deep\s*research|深度研究/i.test(snippet) || isLaunchStub);
        if (!hasFinishedActions || isShortStub) {
          return {
            running: true,
            phase: isLaunchStub ? '深度研究已启动，正在等待研究面板与完整报告…' : '深度研究进行中…',
            title: '',
            sourcesCount: parseSourcesCount(snippet),
            steps: [],
          };
        }
      }
    }
    return { running: false, phase: '', title: '', sourcesCount: undefined, steps: [] };
  };

  const openedResearchCards = new WeakSet();
  const openCompletedResearchReport = (card) => {
    const opener = card?.querySelector('.open-button button') || card;
    if (!opener || !isVisible(opener) || openedResearchCards.has(opener)) return;
    openedResearchCards.add(opener);
    opener.click();
  };

  const extractDeepResearchReport = (readNode, latest, findDeep = queryAllDeep) => {
    const owner = latest?.closest?.('model-response');
    const title = owner?.querySelector('immersive-entry-chip .card-title')?.textContent?.trim() || '';
    for (const panel of findDeep(document, 'deep-research-immersive-panel')) {
      const content = panel.querySelector('.markdown') || panel.querySelector('message-content');
      if (!content || !isVisible(content)) continue;
      const panelTitle = panel.querySelector('h2.title-text')?.textContent?.trim() || '';
      if (panelTitle && owner && title && panelTitle !== title) continue;
      const body = readNode(content).trim();
      if (!body) continue;
      const sources = new Map();
      for (const link of panel.querySelectorAll('.used-sources a[href]')) {
        if (!/^https?:\/\//i.test(link.href)) continue;
        const label = link.querySelector('.sub-title')?.textContent?.trim() || link.hostname;
        sources.set(link.href, label.replace(/[\\[\]]/g, '\\$&'));
      }
      const heading = document.documentElement.lang.startsWith('zh') ? '报告中使用的来源' : 'Sources used in this report';
      const links = [...sources].map(([url, label]) => `- [${label}](<${url}>)`);
      const text = links.length ? `${body}\n\n### ${heading}\n\n${links.join('\n')}` : body;
      return { text, title: panelTitle || title, sourcesCount: sources.size || parseSourcesCount(body) };
    }
    const reportSelectors = [
      '[data-testid*="deep-research-report" i]',
      '[data-testid*="research-report" i]',
      'extended-response-panel .markdown',
      '[class*="deep-research-report" i]',
    ];
    let best = '';
    let bestTitle = title;
    let bestSources;
    for (const sel of reportSelectors) {
      try {
        for (const el of findDeep(document, sel)) {
          if (!isVisible(el)) continue;
          const elOwner = el.closest?.('model-response, [data-turn="assistant"], [data-message-author-role="assistant"]');
          if (elOwner && latest && elOwner !== latest && !elOwner.contains(latest) && !latest.contains(elOwner)) continue;
          const md = readNode(el);
          if (md && md.length > best.length) {
            best = md;
            bestTitle = el.querySelector('h1, h2')?.textContent?.trim() || bestTitle;
            bestSources = el.querySelectorAll('a[href^="http"]').length || parseSourcesCount(md);
          }
        }
      } catch {}
    }
    const frames = findDeep(
      document,
      'deep-research-immersive-panel iframe, [data-testid*="deep-research-report" i] iframe, extended-response-panel iframe'
    );
    for (const frame of frames) {
      if (!isVisible(frame)) continue;
      const elOwner = frame.closest?.('model-response, [data-turn="assistant"], [data-message-author-role="assistant"]');
      if (elOwner && latest && elOwner !== latest && !latest.contains(elOwner) && !elOwner.contains(latest)) continue;
      try {
        const body = frame.contentDocument?.querySelector('.markdown, .prose, article, main');
        if (body) {
          const text = domToMarkdown(body);
          if (text.length > best.length) {
            best = text;
            bestTitle = body.querySelector('h1, h2')?.textContent?.trim() || bestTitle;
            bestSources = body.querySelectorAll('a[href^="http"]').length || parseSourcesCount(text);
          }
        }
      } catch {}
    }
    return best ? { text: best, title: bestTitle, sourcesCount: bestSources } : null;
  };

  const hasLoadingContentImage = (root) => {
    if (!root) return false;
    const isContentImg = globalThis.aexusRelayIsContentImage || (() => true);
    for (const img of queryAllDeep(root, 'img')) {
      if (!isContentImg(img)) continue;
      if (img.closest?.('[aria-hidden="true"]') && !img.closest?.('generated-image, single-image')) continue;
      const rect = img.getBoundingClientRect ? img.getBoundingClientRect() : null;
      const isLarge = Boolean(rect && (rect.width >= 96 || rect.height >= 96));
      const inMediaContainer = Boolean(
        img.closest?.('generated-image, single-image, [data-testid*="image" i], [data-testid*="dalle" i], [class*="generated-image" i], [class*="image-gen" i], figure')
      );
      if (!img.complete && (isLarge || inMediaContainer || isVisible(img))) return true;
      if (img.complete && img.naturalWidth === 0 && (isLarge || inMediaContainer)) {
        const src = img.currentSrc || img.src || '';
        if (src && !src.startsWith('data:')) return true;
      }
    }
    return false;
  };

  const grokReplyBody = turn => turn?.querySelector('[data-response-markdown="true"]') || turn;
  const grokUserText = turn => {
    const bubble = turn.matches('[data-bubble-text]') ? turn : turn.querySelector('[data-bubble-text]');
    if (bubble) return (bubble.innerText || bubble.textContent || '').trim();
    const text = (turn.innerText || turn.textContent || '').trim();
    const author = turn.querySelector('h2[data-no-copy="true"]')?.textContent?.trim();
    return author && text.startsWith(author) ? text.slice(author.length).trimStart() : text;
  };
  const chatGptUserText = turn => {
    const selector = '[data-prompt-link-href="chatgpt-system-hint://picture_v2"],[data-prompt-link-href="app://connector_openai_deep_research"]';
    if (!turn.querySelector(selector)) return (turn.innerText || turn.textContent || '').trim();
    const copy = turn.cloneNode(true);
    copy.querySelectorAll(selector).forEach(chip => chip.remove());
    copy.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
    copy.querySelectorAll('p').forEach(p => p.append('\n'));
    return (copy.textContent || '').trim();
  };
  const chatGptReplyGalleries = reply => {
    const turn = reply?.closest('[data-virtualized-turn]');
    return [...(turn?.querySelectorAll('[data-response-body] [data-testid="generated-image-gallery"]') || [])]
      .filter(gallery => !reply.contains(gallery) && isVisible(gallery));
  };
  // Grok can publish a render placeholder before its native document card mounts.
  const grokDocumentMarker = /<grok:render\b[^>]*\b(?:card_type="rendered_file_card"|type="render_file")[^>]*>(?:\s*<\/grok:render>)?/gi;
  const hasGrokDocumentMarker = body => /<grok:render\b[^>]*\b(?:card_type="rendered_file_card"|type="render_file")/i.test(body);
  const hasGrokAttachmentCard = turn => Boolean(turn?.querySelector('[data-attachment][data-variant="file"], [data-artifact-card="docs"]'));
  const grokDocumentNames = turn => {
    const names = new Set();
    for (const control of turn?.querySelectorAll('button[aria-label]') || []) {
      const match = /^(?:(?:Open|Hide)\s+|(?:打开|隐藏)\s*)(.{1,160}\.(?:docx|xlsx|pptx|pdf))$/i.exec(control.getAttribute('aria-label') || '');
      if (match) names.add(match[1].trim().replace(/[\\[\]\r\n]/g, ' '));
    }
    return [...names];
  };

  const addGrokDocumentReferences = (turn, body) => {
    if (!turn?.matches('[data-testid="assistant-message"]')) return body;
    const thread = new URL(location.href);
    if (!/^\/c\/[^/]+\/?$/.test(thread.pathname)) return body;
    thread.search = '';
    thread.hash = '';
    const names = grokDocumentNames(turn);
    const hasMarker = hasGrokDocumentMarker(body) || hasGrokAttachmentCard(turn);
    if (!names.length && !hasMarker) return body;
    const isZh = document.documentElement.lang.startsWith('zh');
    const label = isZh ? '在 Grok 中打开' : 'Open in Grok';
    const links = names.length ? names.map(name => `- ${name} · [${label}](<${thread.href}>)`)
      : [`- [${isZh ? '在 Grok 中查看文档' : 'View the document in Grok'}](<${thread.href}>)`];
    return [body.replace(grokDocumentMarker, '').trim(), ...links].filter(Boolean).join('\n\n');
  };

  const responseSnapshot = (adapter, readNode = domToMarkdown, initialText, opts = {}) => {
    const findDeep = makeDeepQuery();
    let messages = [];
    let matchedSelector = null;
    for (const sel of adapter.responseSelectors || []) {
      try {
        const found = Array.from(document.querySelectorAll(sel));
        if (found.length) {
          messages = found;
          matchedSelector = sel;
          break;
        }
      } catch {}
    }

    const HEADING_CHROME_ONLY_RE = /^(?:ChatGPT\s*(?:said|说)[：:]?|Gemini\s*(?:said|说)[：:]?)$/i;
    if (messages.length === 0 && (adapter.assistantHeadingPatterns || []).length > 0) {
      try {
        const candidates = document.querySelectorAll('h1,h2,h3,h4,h5,h6,[class*="sr-only"],[role="heading"]');
        const containers = [];
        const userHeadingRe = /(你说：|你说:|You said:)/i;
        for (const h of candidates) {
          if (h.parentElement?.closest('h1,h2,h3,h4,h5,h6,[role="heading"]')) continue;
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
          if (best && (best.textContent || '').trim().length <= txt.length + 1) {
            const sib = best.nextElementSibling || h.nextElementSibling;
            if (sib && !userHeadingRe.test(sib.textContent || '') && (sib.textContent || '').trim().length > 0) {
              best = sib;
            }
          }
          if (!best) continue;
          const inner = best.querySelector('.markdown, .prose, [class*="markdown"], [class*="prose"]') || best;
          if (!containers.includes(inner)) containers.push(inner);
        }
        if (containers.length > 0) {
          const extracted = containers.map(readNode).filter((t) => t && !HEADING_CHROME_ONLY_RE.test(t.trim()));
          if (extracted.length > 0) {
            messages = containers;
            matchedSelector = '__heading_fallback__';
          }
        }
      } catch {}
    }

    const latest = messages.at(-1);
    const providerError = adapter.id === 'claude_code' && latest?.matches('.message-error') ? latest.innerText.trim() : '';
    const replyBody = providerError ? latest.closest('article.message.assistant')?.querySelector('.message-text')
      : adapter.id === 'grok' ? grokReplyBody(latest) : latest;
    const richResult = replyBody && globalThis.aexusRelayExtractRich
      ? (opts.readRich || globalThis.aexusRelayExtractRich)(replyBody)
      : { markdown: replyBody ? readNode(replyBody) : '', thinkingText: '', imageUrls: [] };
    let lastText = richResult.markdown || (replyBody ? readNode(replyBody) : '');
    const grokDocumentPending = adapter.id === 'grok' &&
      (hasGrokDocumentMarker(lastText) || hasGrokAttachmentCard(latest)) && !grokDocumentNames(latest).length;
    if (adapter.id === 'grok') lastText = addGrokDocumentReferences(latest, lastText);
    let thinkingText = richResult.thinkingText || '';
    const imageUrls = Array.isArray(richResult.imageUrls) ? [...richResult.imageUrls] : [];
    let galleryLoading = false;
    if (adapter.id === 'chatgpt') {
      for (const gallery of chatGptReplyGalleries(latest)) {
        const media = (opts.readRich || globalThis.aexusRelayExtractRich)(gallery);
        if (!media.markdown.includes('![')) galleryLoading = true;
        else if (!lastText.includes(media.markdown)) lastText = [lastText, media.markdown].filter(Boolean).join('\n\n');
        imageUrls.push(...(media.imageUrls || []));
      }
    }
    if (!thinkingText && adapter.id === 'grok') {
      const pending = [...document.querySelectorAll('[aria-label="Waiting for reply"]')].find(isVisible);
      thinkingText = pending?.innerText?.trim().slice(0, 700) || '';
    }
    const overlayText = adapter.id === 'gemini' ? latest?.querySelector('thinking-overlay')?.innerText?.trim() || '' : '';
    if (!thinkingText && overlayText && !preparingPlan(overlayText) && !preparingImage(overlayText)) {
      thinkingText = overlayText;
    }

    let isGenerating = false;
    for (const sel of [...(adapter.stopSelectors || []), ...(adapter.streamingSelectors || [])]) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          const disabled =
            Boolean(el.disabled) ||
            el.getAttribute('aria-disabled') === 'true' ||
            /(?:^|\s)(?:ds-button--disabled|is-disabled|disabled)(?:\s|$)/i.test(String(el.className || ''));
          if (el.closest('[hidden], [inert], [aria-hidden="true"]') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
          if (adapter.id === 'gemini' && adapter.streamingSelectors?.includes(sel) && !latest?.contains(el)) continue;
          // The finished Gemini turn retains an empty, laid-out thinking overlay.
          if (adapter.id === 'gemini' && el.localName === 'thinking-overlay' && !el.innerText.trim()) continue;
          if (isVisible(el) && !disabled) {
            isGenerating = true;
            break;
          }
        }
        if (isGenerating) break;
      } catch {}
    }

    const providerGenerating = isGenerating;
    let livePhase = grokDocumentPending ? 'provider_document_preparing' : '';
    let researchActive = false;
    let researchState = undefined;

    // Detect Deep Research cards/dialogs regardless of opts.deepResearchEnabled!
    const clarificationSelector =
      '[data-testid*="clarif" i], [data-testid*="research-question" i], [role="dialog"][aria-label*="research" i], [role="dialog"][aria-label*="研究"]';
    const clarification = findDeep(document, clarificationSelector).reverse().find((el) => {
      if (!isVisible(el)) return false;
      const owner = el.closest?.('model-response, [data-turn="assistant"], [data-message-author-role="assistant"]');
      return (
        (!owner || owner === latest || latest?.contains?.(owner)) &&
        (el.querySelector('input, textarea, [role="radio"], [role="option"]') || /[?？]/.test(el.innerText || ''))
      );
    });
    const question = clarification ? readNode(clarification) : '';
    const planStart = !question ? findResearchPlanStartButton(latest, findDeep) : null;

    if (question) {
      if (!lastText.includes(question)) lastText = [lastText, question].filter(Boolean).join('\n\n');
      if (!messages.length) messages = [clarification];
      isGenerating = false;
      livePhase = '等待补充研究信息';
      const qList = extractQuestionsFromText(question);
      researchState = {
        stage: 'clarifying',
        title: (clarification.querySelector('h1, h2, h3, [class*="title" i]')?.textContent || '').trim() || '深度研究需要补充信息',
        questions: qList.length ? qList : [question.slice(0, 300)],
      };
    } else if (planStart) {
      researchActive = true;
      const meta = extractPlanMeta(planStart.card);
      if (opts.autoConfirmResearch === true) {
        isGenerating = true;
        if (!confirmedResearchButtons.has(planStart.btn)) {
          confirmedResearchButtons.add(planStart.btn);
          try { realisticClick(planStart.btn); } catch {}
          livePhase = '正在确认研究计划…';
        } else {
          livePhase = '正在启动深度研究…';
        }
        researchState = {
          stage: 'researching',
          title: meta.title || '深度研究',
          planSummary: meta.planSummary || undefined,
          steps: meta.steps.length ? meta.steps : undefined,
        };
      } else {
        // Do NOT silently auto-click "Start research"; keep isGenerating=true while surfacing plan_ready for user confirmation!
        isGenerating = true;
        livePhase = '等待确认研究计划';
        researchState = {
          stage: 'plan_ready',
          title: meta.title || '研究计划已就绪',
          planSummary: meta.planSummary || undefined,
          canConfirm: true,
          steps: meta.steps.length ? meta.steps : undefined,
        };
      }
    } else {
      const runningInfo = detectResearchRunning(latest, opts, findDeep);
      if (runningInfo.running) {
        researchActive = true;
        isGenerating = true;
        livePhase = runningInfo.phase;
        researchState = {
          stage: 'researching',
          title: runningInfo.title || '深度研究进行中',
          ...(typeof runningInfo.sourcesCount === 'number' ? { sourcesCount: runningInfo.sourcesCount } : {}),
          ...(runningInfo.steps.length ? { steps: runningInfo.steps } : {}),
        };
      }
    }

    const completedCard = latest?.closest?.('model-response')?.querySelector('immersive-entry-chip gem-processing-card.completed');
    const reportObj = !question ? extractDeepResearchReport(readNode, latest, findDeep) : null;
    const report = reportObj?.text || '';
    if (report && (completedCard || !lastText || preparingPlan(lastText) || RESEARCH_STUB_TEXT_RE.test(lastText) || report.length > lastText.length + 120)) {
      lastText = report;
      if (!messages.length) messages = [report];
      if (!planStart) {
        const panelStillRunning = findDeep(
          document,
          'deep-research-immersive-panel [role="progressbar"], [data-testid*="deep-research-report" i] [role="progressbar"]'
        ).some(isVisible);
        researchActive = providerGenerating || panelStillRunning;
        isGenerating = researchActive;
        researchState = {
          stage: researchActive ? 'researching' : 'completed',
          title: reportObj?.title || '深度研究报告',
          ...(typeof reportObj?.sourcesCount === 'number' ? { sourcesCount: reportObj.sourcesCount } : {}),
        };
      }
    } else if (!question && completedCard && !report) {
      researchActive = true;
      isGenerating = true;
      livePhase = '正在读取研究报告…';
      lastText = '';
      researchState = {
        stage: 'researching',
        title: completedCard.querySelector('.card-title')?.textContent?.trim() || '正在读取研究报告',
      };
      if (opts.autoConfirmResearch || opts.openResearchReport) openCompletedResearchReport(completedCard);
    }

    if (!question && !report && !planStart && (preparingPlan(lastText) || (!lastText && preparingPlan(overlayText)))) {
      researchActive = true;
      isGenerating = true;
      livePhase = '正在生成研究计划…';
      lastText = '';
      researchState = { stage: 'researching', title: '正在生成研究计划' };
    }

    // Detect clarifying-question turns in Deep Research (e.g. ChatGPT / Perplexity / Gemini asking follow-up questions before starting research)
    if (!researchState && !isGenerating && opts.deepResearchEnabled && lastText && lastText.length < 2200) {
      const qs = extractQuestionsFromText(lastText);
      const looksLikeClarifyTurn =
        qs.length >= 1 &&
        /(?:clarif|before\s+(?:i\s+)?(?:start|begin)|could\s+you\s+(?:specify|clarify|tell|share)|let\s+me\s+know|确认|补充|细化|开始研究前|请问|您希望|你想)/i.test(lastText);
      if (looksLikeClarifyTurn) {
        livePhase = '等待补充研究信息';
        researchState = {
          stage: 'clarifying',
          title: '深度研究需要补充信息',
          questions: qs,
        };
      }
    }

    const imageStatus = preparingImage(overlayText) || preparingImage(lastText);
    const generatedMedia = latest?.querySelector?.(
      'generated-image, single-image, [data-testid*="image" i], [data-testid*="dalle" i], [class*="generated-image" i], [class*="image-gen" i]'
    );
    const imageLoading =
      galleryLoading || Boolean(generatedMedia && !lastText.includes('![')) ||
      hasLoadingContentImage(latest);
    if ((imageStatus && (!lastText || preparingImage(lastText))) || imageLoading) {
      isGenerating = true;
      livePhase = 'provider_creating_image';
      if (preparingImage(lastText)) lastText = '';
    }

    if (!livePhase && (!lastText || isGenerating) && (initialText === undefined || lastText === initialText)) {
      const tail = (document.body?.innerText || '').slice(-900);
      if (adapter.id === 'gemini' && /正在重新连接以生成回答|正在从上次中断的位置继续生成回答|reconnecting to (?:generate|resume)|resuming (?:your |the )?response/i.test(tail)) {
        livePhase = 'provider_reconnecting';
        isGenerating = true;
      } else if (/Searching X|正在搜索\s*X|Searching posts/i.test(tail)) livePhase = '正在实时检索 X 帖子…';
      else if (/Searching the web|正在联网搜索|正在搜索|网页搜索中/i.test(tail)) livePhase = '正在联网检索资料…';
      else if (/Thinking|正在思考|深度思考|Reasoning|Formulating/i.test(tail)) livePhase = '正在深度推理思考…';
      else if (/Analyzing|Reading|正在分析|正在读取/i.test(tail)) livePhase = '正在解析内容…';
    }

    return {
      count: messages.length,
      matchedSelector,
      lastText,
      ...(thinkingText ? { thinkingText } : {}),
      ...(researchState ? { researchState } : {}),
      ...(imageUrls.length ? { imageUrls } : {}),
      ...(providerError ? { providerError } : {}),
      isGenerating,
      researchActive,
      researchPlanReady: Boolean(planStart),
      awaitingResearchInput: Boolean(question || researchState?.stage === 'clarifying'),
      livePhase,
      url: location.href,
    };
  };

  const snapshotsEqual = (a, b) => {
    if (!a || !b) return false;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      const av = a[key];
      const bv = b[key];
      if (av === bv) continue;
      if (av && bv && typeof av === 'object' && typeof bv === 'object') {
        if (JSON.stringify(av) === JSON.stringify(bv)) continue;
      }
      return false;
    }
    return true;
  };

  const responseEpoch = crypto.randomUUID();
  let responseRevision = 0;
  let observedResponse;
  let cancelResponseWait;

  const waitForResponse = ({ adapter, after, waitMs, autoConfirmResearch, deepResearchEnabled, imageGenerationEnabled }) => {
    cancelResponseWait?.();
    const read = () => {
      const previous = observedResponse;
      const current = responseSnapshot(adapter, domToMarkdown, undefined, { autoConfirmResearch, deepResearchEnabled, imageGenerationEnabled });
      if (!previous || !snapshotsEqual(current, previous.value)) {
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
        attributeFilter: ['aria-label', 'aria-busy', 'aria-disabled', 'disabled', 'class', 'data-state', 'data-status', 'src', 'srcset', 'alt'] });
      const deadline = setTimeout(() => finish(read()), Math.min(1000, Math.max(100, Number(waitMs) || 600)));
      cancelResponseWait = () => finish({ revision: after });
    });
  };

  const responseAttributes = ['aria-label', 'aria-busy', 'aria-disabled', 'disabled', 'class',
    'data-state', 'data-status', 'data-testid', 'data-is-streaming', 'data-streaming', 'data-message-author-role',
    'data-is-only-visible-when-selected', 'hidden', 'style', 'href', 'src', 'srcset', 'alt'];
  let responseWatch;

  const stopResponseWatch = (watchId) => {
    if (responseWatch?.id !== watchId) return;
    responseWatch.close();
    responseWatch = undefined;
  };

  const startResponseWatch = ({ adapter, watchId, autoConfirmResearch, deepResearchEnabled, imageGenerationEnabled }) => {
    if (responseWatch) stopResponseWatch(responseWatch.id);
    const cache = new WeakMap();
    const readRich = node => {
      const read = globalThis.aexusRelayExtractRich || (value => ({ markdown: domToMarkdown(value) }));
      // The main-document observer cannot see changes inside frames and shadow roots.
      if (deepResearchEnabled || imageGenerationEnabled || node.getRootNode() !== document ||
          node.querySelector('iframe') || node.shadowRoot) return read(node);
      if (!cache.has(node)) cache.set(node, read(node));
      return cache.get(node);
    };
    const readNode = node => readRich(node).markdown;
    const snapshotOptions = { autoConfirmResearch, deepResearchEnabled, imageGenerationEnabled, readRich };
    let closed = false;
    let throttleTimer = null;
    let flushQueued = false;
    let lastEmitAt = -Infinity;
    let consecutiveFailures = 0;
    let last = responseSnapshot(adapter, readNode, undefined, snapshotOptions);
    const initialText = last.lastText;
    let sequence = 0;

    const flush = () => {
      throttleTimer = null;
      flushQueued = false;
      if (closed) return;
      lastEmitAt = performance.now();
      const next = responseSnapshot(adapter, readNode, initialText, snapshotOptions);
      if (snapshotsEqual(next, last)) return;
      const { lastText, ...state } = next;
      const data = lastText.startsWith(last.lastText)
        ? { patch: { ...state, append: lastText.slice(last.lastText.length) } }
        : { snapshot: next };
      last = next;
      chrome.runtime.sendMessage({ type: 'responseUpdate', watchId, sequence: ++sequence, ...data })
        .then((reply) => {
          if (reply?.ok) {
            consecutiveFailures = 0;
          } else if (++consecutiveFailures >= 6) {
            stopResponseWatch(watchId);
          }
        })
        .catch(() => {
          if (++consecutiveFailures >= 6) {
            stopResponseWatch(watchId);
          }
        });
    };

    const scheduleFlush = () => {
      if (closed || flushQueued) return;
      const delay = 50 - (performance.now() - lastEmitAt);
      if (delay <= 0) {
        // Do not put the first eligible push behind an idle-tab timer.
        if (throttleTimer !== null) clearTimeout(throttleTimer);
        throttleTimer = null;
        flushQueued = true;
        queueMicrotask(flush);
      } else if (throttleTimer === null) {
        throttleTimer = setTimeout(flush, delay);
      }
    };

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (let node = mutation.target; node && node !== document.body; node = node.parentNode) {
          cache.delete(node);
        }
      }
      scheduleFlush();
    });
    const imageLoaded = (event) => {
      if (event.target?.tagName !== 'IMG') return;
      for (let node = event.target; node && node !== document.body; node = node.parentNode) cache.delete(node);
      scheduleFlush();
    };
    document.addEventListener('load', imageLoaded, true);
    document.addEventListener('aexus-relay-media-ready', imageLoaded, true);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: responseAttributes,
    });
    // 200ms heartbeat while streaming/researching so shadow DOM or iframe updates never stall
    const heartbeatTimer = setInterval(() => {
      if (closed) return;
      if (last.isGenerating || last.researchActive) {
        scheduleFlush();
      }
    }, 200);
    responseWatch = {
      id: watchId,
      close: () => {
        closed = true;
        if (throttleTimer !== null) clearTimeout(throttleTimer);
        clearInterval(heartbeatTimer);
        document.removeEventListener('load', imageLoaded, true);
        document.removeEventListener('aexus-relay-media-ready', imageLoaded, true);
        observer.disconnect();
      },
    };
    return { sequence, snapshot: last };
  };

  const stopGenerating = (adapter) => {
    for (const sel of adapter?.stopSelectors || []) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          const disabled =
            Boolean(el.disabled) ||
            el.getAttribute('aria-disabled') === 'true' ||
            /(?:^|\s)(?:ds-button--disabled|is-disabled|disabled)(?:\s|$)/i.test(String(el.className || ''));
          if (isVisible(el) && !disabled) {
            realisticClick(el);
            return { stopped: true, selector: sel };
          }
        }
      } catch {}
    }
    // Also stop active Deep Research plan / running research card if present
    for (const btn of document.querySelectorAll('main button, [role="main"] button, article button, section button')) {
      if (!isVisible(btn) || btn.disabled) continue;
      if (btn.closest('nav, aside, header, form, [role="navigation"]')) continue;
      const txt = (btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (RESEARCH_CANCEL_BTN_RE.test(txt)) {
        realisticClick(btn);
        return { stopped: true, selector: '__research_cancel__' };
      }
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
                /(?:^|\s)(?:ds-button--disabled|is-disabled|disabled)(?:\s|$)/i.test(String(btn.className || ''));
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
    /^(聊天操作|Chat actions|More options|更多操作|打开个人资料菜单|设置|Settings|New chat|新对话|Model selector|模型选择器|Select ChatGPT model|Select model|选择 ChatGPT 模型|Switch model|切换模型|Choose model|选择模型|Open mode picker|打开模式选择器|Plugins|插件|Share|分享|Temporary chat|临时聊天|临时对话)$/i;

  const DECORATIVE_SEL =
    'svg, mat-icon, .mat-icon, .material-icons, .material-symbols-outlined, .material-symbols-rounded, .google-symbols, kbd, [aria-hidden="true"], [role="img"], style, script';
  const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'HEADER', 'FOOTER']);

  // Material icon ligatures are strictly lowercase (e.g. "search", "content_copy"); never strip capitalized labels like "Search".
  const MATERIAL_ICON_RE =
    /^(spark|sparkles|bolt|info|star|check|verified|new|preview|experimental|tune|close|mic|send|search|settings|notifications|key|draw|image|biotech|science|palette|movie|school|edit|code|psychology|lightbulb|explore|public|language|upload|attach|folder|description|article|book|menu|add|apps|extension|widgets|auto|travel|[a-z]+_[a-z0-9_]+)$/;

  const extractVisibleTextLines = (el) => {
    if (!el) return [];
    const parts = [];
    const walk = (node, parentDir = '') => {
      if (!node) return;
      if (node.nodeType === 3) {
        parts.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== 1) return;
      if (node !== el) {
        if (node.matches?.(DECORATIVE_SEL)) return;
        try {
          const st = window.getComputedStyle(node);
          if (st.display === 'none' || st.visibility === 'hidden') return;
        } catch {}
      }
      if (node.tagName === 'BR') {
        parts.push('\n');
        return;
      }
      let display = '';
      let flexDir = '';
      try {
        const st = window.getComputedStyle(node);
        display = st.display || '';
        flexDir = st.flexDirection || '';
      } catch {}
      const isFlex = display === 'flex' || display === 'inline-flex';
      const isRowFlex = isFlex && !flexDir.startsWith('column');
      const isBreak =
        node !== el &&
        (BLOCK_TAGS.has(node.tagName) ||
          display === 'block' ||
          display === 'flex' ||
          display === 'grid' ||
          display === 'list-item' ||
          display === 'table-row' ||
          parentDir === 'column');
      if (isBreak) parts.push('\n');
      else if (node !== el && parentDir === 'row' && parts.length > 0 && !/\s$/.test(parts[parts.length - 1])) {
        parts.push(' ');
      }
      const nextDir = isFlex ? (flexDir.startsWith('column') ? 'column' : 'row') : display === 'grid' ? 'row' : '';
      for (const child of node.childNodes) walk(child, nextDir);
      if (isBreak) parts.push('\n');
    };
    walk(el);
    const lines = parts
      .join('')
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter((l) => l && !MATERIAL_ICON_RE.test(l) && !/^[✓✔]$/.test(l));
    if (lines.length) return lines;
    const raw = (el.innerText || el.textContent || '').trim();
    return raw
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter((l) => l && !MATERIAL_ICON_RE.test(l));
  };

  const REASONING_EFFORT_NOISE_RE =
    /^(?:instant|pro|extra\s+high|very\s+high|high|medium|low|light|standard|extended|minimal|max|fast\s+thinking|deep\s+thinking|standard\s+thinking|extended\s+thinking|thinking\s+time|reasoning\s+effort|thinking\s+effort|thinking\s+level|思考强度|思考时间|思考等级|思考程度|思考级别|推理强度|标准|轻度|极高|最高|高|中|低|即时|专业)$/i;

  const EFFORT_OPTION_RE =
    /^(?:instant|pro|extra\s+high|very\s+high|high|medium|low|light|standard|extended|minimal|max|off|none|fast\s+thinking|deep\s+thinking|standard\s+thinking|extended\s+thinking|标准|轻度|极高|最高|高|中|低|深度思考|快速思考|扩展思考|即时|专业|关闭)$/i;

  const EFFORT_SUBMENU_RE =
    /^(?:thinking\s*time|reasoning\s*effort|thinking\s*effort|thinking\s*level|thinking\s*budget|effort|思考强度|思考时间|思考等级|思考程度|思考级别|推理强度)$/i;

  const extractEffortLabel = (el) => {
    if (!el) return '';
    const lines = extractVisibleTextLines(el);
    for (const line of lines) {
      if (EFFORT_OPTION_RE.test(line)) return line;
    }
    const aria = (el.getAttribute('aria-label') || '').trim();
    const m = aria.match(/(?:thinking\s*(?:time|effort|level)|reasoning\s*effort|effort|思考强度|思考时间|思考等级|思考程度|思考级别)[:：\s]+([A-Za-z\u4e00-\u9fa5\s]+)$/i);
    if (m && m[1] && EFFORT_OPTION_RE.test(m[1].trim())) return m[1].trim();
    return '';
  };

  const findEffortTrigger = (adapter) => {
    // 1. Check visible composer controls displaying a current effort level (e.g. ChatGPT's "Extra High" / "Instant" / "Pro" pill, Claude Extended Thinking / Effort)
    for (const el of document.querySelectorAll('form button[aria-haspopup], form [role="button"][aria-haspopup], form button, [class*="composer"] button[aria-haspopup], [class*="input"] button[aria-haspopup]')) {
      if (!isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if (el.closest('nav, aside, [role="navigation"], article')) continue;
      const eff = extractEffortLabel(el);
      if (eff) return el;
      const aria = (el.getAttribute('aria-label') || '').trim();
      if (/thinking\s*(?:time|effort|level)|reasoning\s*effort|extended\s*thinking|effort|思考强度|思考时间|思考等级|思考程度|思考级别|扩展思考/i.test(aria)) return el;
    }
    // 2. Claude Extended Thinking / Effort picker
    if (adapter?.id === 'claude') {
      for (const sel of [
        'button[aria-label*="Extended thinking" i]',
        'button[aria-label*="Effort" i]',
        'button[data-testid*="thinking" i]',
        'button[data-testid*="effort" i]',
        'fieldset button[aria-haspopup="menu"]',
      ]) {
        try {
          for (const el of document.querySelectorAll(sel)) {
            if (isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true') {
              const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
              if (/thinking|effort|思考|extended|low|medium|high|max/i.test(txt)) return el;
            }
          }
        } catch {}
      }
    }
    // 3. Google AI Studio Run Settings thinking level selector
    if (adapter?.id === 'aistudio') {
      for (const sel of [
        'mat-select[aria-label*="Thinking" i]',
        '[role="combobox"][aria-label*="Thinking" i]',
        'ms-thinking-level mat-select',
        'ms-thinking-budget-setting mat-select',
        '[class*="thinking"] mat-select',
        '[class*="thinking"] [role="combobox"]',
      ]) {
        try {
          for (const el of document.querySelectorAll(sel)) {
            if (isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true') return el;
          }
        } catch {}
      }
    }
    // 4. Fallback to the model switcher trigger (ChatGPT, Gemini, Claude house effort inside the same menu)
    return findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter);
  };

  const readEffortsFromOpenOverlay = (beforeEls = null, currentEffortHint = '') => {
    const found = [];
    const seen = new Set();
    const addEffort = (name, opts = {}) => {
      const cleanName = String(name || '').replace(/\s+/g, ' ').trim();
      if (!cleanName || cleanName.length > 40 || /^\d+$/.test(cleanName)) return;
      const key = cleanName.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      found.push({
        id: cleanName,
        name: cleanName,
        description: String(opts.description || '').slice(0, 100),
        selected: Boolean(opts.selected),
        disabled: Boolean(opts.disabled),
        el: opts.el || null,
        sliderEl: opts.sliderEl || null,
        stepIndex: typeof opts.stepIndex === 'number' ? opts.stepIndex : undefined,
      });
    };

    const overlayRoots = [...document.querySelectorAll(OVERLAY_CONTAINER_SEL)].filter(isVisible);
    const searchRoots = overlayRoots.length ? overlayRoots : [document.body];

    for (const root of searchRoots) {
      // A. Direct slider / SliderKeyboardControl inside the open menu (ChatGPT reasoning effort slider!)
      const sliders = [...root.querySelectorAll('[role="slider"], input[type="range"], [aria-valuetext], [data-radix-slider-thumb], [class*="SliderKeyboardControl"]')].filter(isVisible);
      for (const slider of sliders) {
        if (beforeEls && beforeEls.has(slider)) continue;
        const container = slider.closest('[class*="Slider"], [role="group"], [role="menu"], [data-radix-popper-content-wrapper], .cdk-overlay-pane') || slider.parentElement?.parentElement || root;
        const valueText = (slider.getAttribute('aria-valuetext') || '').trim();
        const valMin = Number(slider.getAttribute('aria-valuemin') ?? slider.min ?? 0);
        const valMax = Number(slider.getAttribute('aria-valuemax') ?? slider.max ?? 0);
        const valNow = Number(slider.getAttribute('aria-valuenow') ?? slider.value ?? 0);
        const activeText = EFFORT_OPTION_RE.test(valueText) ? valueText : currentEffortHint;

        // Collect discrete step buttons/labels near the slider (deduplicated by label text!)
        const stepEls = [...container.querySelectorAll('button, [role="radio"], [role="option"], [role="menuitemradio"], [data-value], span, div')]
          .filter((el) => {
            if (!isVisible(el) || el === slider || el.contains(slider)) return false;
            if (el.children.length > 2) return false;
            const lines = extractVisibleTextLines(el);
            return lines.length === 1 && EFFORT_OPTION_RE.test(lines[0]);
          });
        const uniqueStepLabels = new Map();
        for (const stepEl of stepEls) {
          const label = extractVisibleTextLines(stepEl)[0];
          const key = label.toLowerCase();
          if (!uniqueStepLabels.has(key)) uniqueStepLabels.set(key, { label, el: stepEl });
        }
        if (uniqueStepLabels.size >= 2) {
          [...uniqueStepLabels.values()].forEach(({ label, el: stepEl }, idx) => {
            const clickable = stepEl.closest('button, [role="radio"], [role="option"], [role="menuitemradio"]') || stepEl;
            addEffort(label, {
              selected: Boolean(isOptionElSelected(clickable) || (activeText && label.toLowerCase() === activeText.toLowerCase())),
              el: clickable,
              sliderEl: slider,
              stepIndex: idx,
            });
          });
        } else if (Number.isFinite(valMin) && Number.isFinite(valMax) && valMax > valMin && valMax - valMin <= 8) {
          const steps = valMax - valMin + 1;
          const isExtendedScale = /light|standard|extended|heavy/i.test(activeText);
          // Match exact preset anchored to activeText + valNow when known (e.g. ChatGPT 0..4 where 3 === Extra High!)
          let preset;
          if (steps === 5 && valNow === 3 && /^extra\s+high$/i.test(activeText)) {
            preset = ['Low', 'Medium', 'High', 'Extra High', 'Max'];
          } else if (steps === 5 && valNow === 4 && /^extra\s+high$/i.test(activeText)) {
            preset = ['Minimal', 'Low', 'Medium', 'High', 'Extra High'];
          } else if (steps === 5 && isExtendedScale) {
            preset = ['Minimal', 'Light', 'Standard', 'Extended', 'Heavy'];
          } else if (steps === 5) {
            preset = ['Low', 'Medium', 'High', 'Extra High', 'Max'];
          } else if (steps === 4) {
            preset = isExtendedScale
              ? ['Light', 'Standard', 'Extended', 'Heavy']
              : ['Low', 'Medium', 'High', 'Extra High'];
          } else if (steps === 3) {
            preset = isExtendedScale
              ? ['Light', 'Standard', 'Extended']
              : ['Low', 'Medium', 'High'];
          } else {
            preset = Array.from({ length: steps }, (_, i) => String(valMin + i));
          }
          preset.forEach((lbl, idx) => {
            const stepVal = valMin + idx;
            const matchesCurrent = stepVal === valNow;
            addEffort(matchesCurrent && activeText ? activeText : lbl, {
              selected: matchesCurrent,
              sliderEl: slider,
              stepIndex: stepVal,
            });
          });
        }
      }

      // B. Discrete effort buttons / menuitems / radios / mat-options inside the open menu
      for (const el of root.querySelectorAll('[role="menuitemradio"], [role="radio"], [role="menuitem"], [role="menuitemcheckbox"], [role="option"], mat-option, button')) {
        if (!isVisible(el)) continue;
        if (beforeEls && beforeEls.has(el)) continue;
        if (el.closest('nav, aside, [role="navigation"]')) continue;
        if (el.querySelector('[role="menuitem"], [role="menuitemradio"], [role="option"], mat-option')) continue;
        const lines = extractVisibleTextLines(el);
        if (!lines.length) continue;
        const first = lines[0];
        if (!EFFORT_OPTION_RE.test(first)) continue;
        addEffort(first, {
          description: lines.slice(1).join(' · '),
          selected: Boolean(isOptionElSelected(el) || (currentEffortHint && first.toLowerCase() === currentEffortHint.toLowerCase())),
          disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true',
          el,
        });
      }
    }
    return found;
  };

  const extractModelLabel = (el) => {
    if (!el) return '';
    const aria = (el.getAttribute('aria-label') || '').trim();
    const lines = extractVisibleTextLines(el);
    const firstLine = lines[0] || '';
    const valid = (v) => Boolean(v && !BAD_MODEL_RE.test(v) && !REASONING_EFFORT_NOISE_RE.test(v));
    const cnQuote = aria.match(/[“"「]([^”"」]+)[”"」]/);
    if (cnQuote && cnQuote[1] && valid(cnQuote[1].trim())) return cnQuote[1].trim();
    const curIs = aria.match(/current\s+model\s+is\s+(.+?)(?:[.,;]|$)/i);
    if (curIs && curIs[1] && valid(curIs[1].trim())) return curIs[1].trim();
    const colon = aria.match(/(?:Model|模式|模型)[:：]\s*(.+)$/i);
    if (colon && colon[1] && valid(colon[1].trim())) return colon[1].trim();
    if (firstLine && firstLine.length <= 42 && valid(firstLine)) return firstLine;
    if (aria && aria.length <= 42 && valid(aria)) return aria;
    return '';
  };

  const MODEL_IDENT_RE =
    /^(?:(?:Gemini|GPT|ChatGPT|Claude|Grok|Qwen|DeepSeek|Doubao|Kimi|Sonar|Llama|Mistral|o[1-9])\b|\d+(?:\.\d+)?\s+[A-Z][A-Za-z0-9.\-]*)/i;

  const matchesModelToken = (candidate, current) => {
    const a = String(candidate || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const b = String(current || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!a || !b) return false;
    if (a === b) return true;
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (b.length >= 2 && new RegExp(`(?:^|[\\s\\-/])${esc(b)}(?:$|[\\s\\-/])`, 'i').test(a)) return true;
    if (a.length >= 2 && new RegExp(`(?:^|[\\s\\-/])${esc(a)}(?:$|[\\s\\-/])`, 'i').test(b)) return true;
    return false;
  };

  const normalizeModelOptionLines = (lines, currentModel = '') => {
    if (!lines.length) return { name: '', description: '' };
    if (lines.length >= 2) {
      const first = lines[0];
      const second = lines[1];
      const firstIsModel = MODEL_IDENT_RE.test(first);
      const secondIsModel = MODEL_IDENT_RE.test(second) || (currentModel && matchesModelToken(second, currentModel));
      if (!firstIsModel && secondIsModel) {
        return {
          name: second.slice(0, 60),
          description: [first, ...lines.slice(2)].join(' · ').slice(0, 120),
        };
      }
    }
    return {
      name: lines[0].slice(0, 60),
      description: lines.slice(1).join(' · ').slice(0, 120),
    };
  };

  const isOptionElSelected = (el) => {
    if (!el) return false;
    const ariaChecked = el.getAttribute('aria-checked');
    const ariaSelected = el.getAttribute('aria-selected');
    const dataState = el.getAttribute('data-state');
    if (
      ariaChecked === 'true' ||
      ariaSelected === 'true' ||
      el.getAttribute('data-selected') === 'true' ||
      el.getAttribute('data-active') === 'true' ||
      el.getAttribute('data-checked') === 'true' ||
      el.getAttribute('aria-current') === 'true' ||
      dataState === 'checked'
    ) {
      return true;
    }
    if (ariaChecked === 'false' || ariaSelected === 'false' || dataState === 'unchecked') {
      return false;
    }
    const cls = String(el.className || '');
    if (/\b(is-selected|selected|checked|mdc-list-item--selected|mat-mdc-option-active)\b/i.test(cls)) {
      return true;
    }
    for (const ic of el.querySelectorAll(
      'input:checked, svg[class*="check"], [data-icon="check"], [data-testid*="check"], [data-test-id*="check"], [data-test-id*="selected"], [aria-label*="selected" i], [aria-label*="checked" i], mat-icon[fonticon*="check" i], mat-icon[data-mat-icon-name*="check" i]'
    )) {
      if (ic.tagName === 'INPUT' || isVisible(ic)) return true;
    }
    for (const ic of el.querySelectorAll('mat-icon, .mat-icon, [class*="material-icon"], [class*="material-symbols"], [class*="google-symbols"]')) {
      if (isVisible(ic) && /^(check|check_circle|check_circle_outline|done|radio_button_checked)$/i.test((ic.textContent || '').trim())) {
        return true;
      }
    }
    return false;
  };

  const findTrigger = (selectors = [], textRegex = '', adapter = null) => {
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
        for (const el of document.querySelectorAll('header button, header [role="button"], button, [role="button"], .desktop-no-drag, [aria-haspopup], [class*="model"]')) {
          if (!isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
          if (el.closest('nav, aside, [role="navigation"]')) continue;
          const lines = extractVisibleTextLines(el);
          const text = (lines[0] || el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
          if (text && text.length <= 42 && re.test(text)) return el;
          const aria = (el.getAttribute('aria-label') || '').trim();
          if (aria && aria.length <= 80 && /(?:model|模型)/i.test(aria) && re.test(extractModelLabel(el))) return el;
        }
      } catch {}
    }
    if (adapter?.id === 'chatgpt') {
      const chatgptHintRe = /\b(?:ChatGPT|GPT[-\s]?\d|o[1-9](?:-|\b)|Auto|Instant|Thinking|Pro|Plus|Model)\b/i;
      for (const el of document.querySelectorAll(
        'header button[aria-haspopup], #page-header button[aria-haspopup], main button[aria-haspopup="menu"], form button[aria-haspopup="menu"], header button, #page-header button'
      )) {
        if (!isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
        if (el.closest('nav, aside, [role="navigation"], article, [data-message-author-role]')) continue;
        const lines = extractVisibleTextLines(el);
        const text = (lines[0] || '').trim();
        const aria = (el.getAttribute('aria-label') || '').trim();
        if (BAD_MODEL_RE.test(text) || /profile|sidebar|share|temp|temporary|plugin|add files|more|menu|new chat|account|upgrade|get plus/i.test(`${text} ${aria}`)) {
          continue;
        }
        if ((text && text.length <= 36 && chatgptHintRe.test(text)) || /model\s*selector|switch\s*model|current\s*model/i.test(aria)) {
          return el;
        }
      }
    }
    return null;
  };

  const snapshotVisibleLabels = () => {
    const beforeSet = new Set();
    for (const el of document.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [tabindex="0"], li')) {
      if (!isVisible(el)) continue;
      const first = (extractVisibleTextLines(el)[0] || '').trim();
      if (first) beforeSet.add(first.slice(0, 60));
    }
    return beforeSet;
  };

  const hasCjk = (s) => /[\u3400-\u9fff]/.test(s);

  const getToolAliases = (toolCfg, fallback = '') => {
    const raw = [
      ...(Array.isArray(toolCfg?.menuLabels) ? toolCfg.menuLabels : []),
      toolCfg?.menuLabel,
      toolCfg?.name,
      fallback,
    ].filter((v) => typeof v === 'string' && v.trim());
    return [...new Set(raw.map((v) => v.trim().toLowerCase()))];
  };

  const matchToolOption = (opts, toolCfg, fallback = '') => {
    const aliases = getToolAliases(toolCfg, fallback);
    if (!aliases.length) return null;
    for (const alias of aliases) {
      const exact = opts.find(
        (o) => o.name.toLowerCase() === alias || (o.ariaLabel && o.ariaLabel.toLowerCase() === alias)
      );
      if (exact) return exact;
    }
    for (const alias of aliases) {
      if (!hasCjk(alias) && alias.length < 3) continue;
      if (hasCjk(alias) && alias.length < 2) continue;
      const partial = opts.find(
        (o) =>
          o.name.toLowerCase().includes(alias) ||
          (o.ariaLabel && o.ariaLabel.toLowerCase().includes(alias))
      );
      if (partial) return partial;
    }
    return null;
  };

  const findToolMenuTriggers = (adapter) => {
    const found = [];
    const seen = new Set();
    const pushIfValid = (el) => {
      if (!el || seen.has(el)) return;
      if (!isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
      if (el.closest('nav, aside, [role="navigation"]')) return;
      seen.add(el);
      found.push(el);
    };
    for (const sel of adapter.toolMenuTriggerSelectors || []) {
      try {
        for (const el of document.querySelectorAll(sel)) pushIfValid(el);
      } catch {}
    }
    // Localized fallback: visible button labeled "Tools" / "工具" / "上传和工具" near composer
    for (const el of document.querySelectorAll('form button, footer button, [class*="input"] button, [class*="composer"] button, button')) {
      if (seen.has(el) || !isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if (el.closest('nav, aside, [role="navigation"]')) continue;
      const text = (extractVisibleTextLines(el)[0] || '').trim();
      const aria = (el.getAttribute('aria-label') || '').trim();
      if (/^(Tools|工具|上传和工具|Add files and tools|Add files and more|添加文件等内容)$/i.test(text) ||
          /^(Tools|工具|上传和工具|Add files and tools|Add files and more|添加文件等内容)$/i.test(aria)) {
        pushIfValid(el);
      }
    }
    return found.slice(0, 3);
  };

  const TOOL_MENU_EXTRA_SELECTORS = [
    'button[data-list-navigation-item]:has([data-menu-row-content])',
    'toolbox-drawer-item button',
    'toolbox-drawer-item [role="menuitem"]',
    'toolbox-drawer-item [role="menuitemcheckbox"]',
    'toolbox-drawer-item [role="menuitemradio"]',
    'button.toolbox-drawer-item-list-button',
    '[class*="toolbox-drawer"] button',
    '[class*="toolbox"] [role="menuitem"]',
    '[class*="toolbox"] [role="menuitemcheckbox"]',
    '[class*="toolbox"] button',
    '.cdk-overlay-container [role="menuitemcheckbox"]',
    '.cdk-overlay-pane [role="menuitemcheckbox"]',
    '.cdk-overlay-container mat-list-item',
    '.cdk-overlay-container .mat-mdc-list-item',
    '.cdk-overlay-container button',
    '.cdk-overlay-pane button',
  ];

  const snapshotVisibleElements = (extraSelectors = []) => {
    const set = new Set();
    const baseSel =
      'button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [tabindex="0"], li, mat-list-item, .mat-mdc-list-item';
    for (const el of document.querySelectorAll(baseSel)) {
      if (isVisible(el)) set.add(el);
    }
    for (const sel of extraSelectors || []) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (isVisible(el)) set.add(el);
        }
      } catch {}
    }
    return set;
  };

  const isRadixTrigger = (el) => {
    if (!el) return false;
    return Boolean(
      String(el.id || '').startsWith('radix-') ||
      (el.hasAttribute('data-state') && (el.getAttribute('data-state') === 'closed' || el.getAttribute('data-state') === 'open'))
    );
  };

  const hasOpenOverlayMenu = () => {
    for (const el of document.querySelectorAll(
      '[role="menu"], [role="listbox"], .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane button, [data-radix-popper-content-wrapper] [role="menu"], [data-base-ui-portal] [role="menu"]'
    )) {
      if (isVisible(el)) return true;
    }
    return false;
  };

  const hasBlockingOverlay = () => {
    if (hasOpenOverlayMenu()) return true;
    for (const el of document.querySelectorAll('.cdk-overlay-backdrop.cdk-overlay-backdrop-showing, .cdk-overlay-pane')) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 12 && r.height > 12) return true;
    }
    return false;
  };

  const closeTriggerMenu = async (trigger) => {
    const isStillOpen = () =>
      Boolean(
        (trigger &&
          (trigger.getAttribute('aria-expanded') === 'true' || trigger.getAttribute('data-state') === 'open')) ||
          hasBlockingOverlay()
      );
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0 && !isStillOpen()) break;
      pressEscape();
      const closed = await waitForCondition(() => !isStillOpen(), 220);
      if (closed) break;
    }
    if (isStillOpen()) {
      const backdrop = document.querySelector('.cdk-overlay-backdrop.cdk-overlay-backdrop-showing');
      if (backdrop && isVisible(backdrop)) {
        realisticClick(backdrop);
        await waitForCondition(() => !isStillOpen(), 280);
      } else if (
        trigger &&
        (trigger.getAttribute('aria-expanded') === 'true' || trigger.getAttribute('data-state') === 'open')
      ) {
        realisticClick(trigger);
        await waitForCondition(() => !isStillOpen(), 280);
      }
    }
  };

  const openMenuAndRead = async (trigger, readFn, maxMs = 620, readyCheck = null) => {
    if (!trigger) return [];
    const r = trigger.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const base = { bubbles: true, composed: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };

    const waitMenu = async (limitMs) => {
      if (!readyCheck) return await waitForMenuOptions(readFn, limitMs);
      await waitForCondition(() => {
        const found = readFn();
        if (found.length > 0) return true;
        return Boolean(readyCheck());
      }, limitMs);
      await sleep(35);
      return readFn();
    };

    const isTriggerOpen = () =>
      trigger.getAttribute('aria-expanded') === 'true' ||
      trigger.getAttribute('data-state') === 'open' ||
      hasOpenOverlayMenu();

    if (isRadixTrigger(trigger)) {
      try {
        trigger.focus?.();
        trigger.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerType: 'mouse', buttons: 1 }));
        trigger.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
      } catch {}
      let opts = await waitMenu(240);
      if (!opts.length && !isTriggerOpen()) {
        realisticClick(trigger);
        opts = await waitMenu(maxMs);
      }
      return opts;
    }

    realisticClick(trigger);
    let opts = await waitMenu(maxMs);
    if (!opts.length && !isTriggerOpen()) {
      try {
        trigger.focus?.();
        trigger.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerType: 'mouse', buttons: 1 }));
        trigger.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
      } catch {}
      opts = await waitMenu(280);
    }
    return opts;
  };

  // Cold SPAs (e.g. ChatGPT's "+" portal) often mount "Add photos & files" on frame 0 and
  // hydrate lazy tools ("Web search", "Deep research", "Create image") 80-220ms later.
  // Avoid returning prematurely on a single upload item before lazy tools render.
  const waitForStableToolMenuOptions = async (readFn, initialOpts, hasMatch, maxMs = 480) => {
    let best = Array.isArray(initialOpts) ? initialOpts : [];
    if (best.length >= 2 && hasMatch(best)) return best;
    const deadline = Date.now() + maxMs;
    let stableTicks = 0;
    while (Date.now() < deadline) {
      await sleep(55);
      const next = readFn();
      if (next.length > best.length) {
        best = next;
        stableTicks = 0;
        if (hasMatch(best)) {
          // Allow one micro-tick for sibling tools in the same React commit to mount.
          await sleep(50);
          const settled = readFn();
          return settled.length >= best.length ? settled : best;
        }
      } else {
        if (next.length >= best.length && next.length > 0) best = next;
        if (hasMatch(best)) return best;
        stableTicks += 1;
        if (best.length >= 2 && stableTicks >= 3) break;
        if (best.length === 1 && stableTicks >= 6) break;
      }
    }
    return best;
  };

  const TOOL_SUBMENU_RE = /^(?:more(?:\s+(?:options|tools))?|tools|更多(?:选项|工具)?|工具|全部工具)$/i;
  const MODEL_SUBMENU_RE = /^(?:more\s+models|legacy\s+models|other\s+models|更多模型|旧版模型)$/i;

  const expandSubmenuIfPresent = async (opts, submenuRe, readFn) => {
    const sub = opts.find((o) => submenuRe.test(o.name));
    if (!sub?.el) return [];
    const existingEls = new Set(opts.map((o) => o.el));
    const existingNames = new Set(opts.map((o) => o.name.toLowerCase()));
    const readNew = () => readFn().filter((o) => !existingEls.has(o.el) && !existingNames.has(o.name.toLowerCase()));
    try {
      const r = sub.el.getBoundingClientRect();
      const common = {
        bubbles: true,
        composed: true,
        cancelable: true,
        view: window,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
        button: 0,
      };
      sub.el.focus?.();
      sub.el.dispatchEvent(new PointerEvent('pointerover', { ...common, pointerType: 'mouse' }));
      sub.el.dispatchEvent(new PointerEvent('pointermove', { ...common, pointerType: 'mouse' }));
      sub.el.dispatchEvent(new MouseEvent('mouseenter', common));
      sub.el.dispatchEvent(new MouseEvent('mouseover', common));
      sub.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }));
    } catch {}
    let subOpts = await waitForMenuOptions(readNew, 140);
    if (!subOpts.length) {
      realisticClick(sub.el);
      subOpts = await waitForMenuOptions(readNew, 420);
    }
    return subOpts;
  };

  const isToolElActive = (el, isExplicitActiveEl = false, isInMenuTool = false) => {
    if (isExplicitActiveEl) return true;
    if (!el) return false;
    const cls = String(el.className || '');
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (
      isInMenuTool &&
      /(?:deselect|click to remove|remove\s+|取消选择|取消|移除)/i.test(aria)
    ) {
      return true;
    }
    return Boolean(
      el.getAttribute('aria-pressed') === 'true' ||
      el.getAttribute('aria-checked') === 'true' ||
      el.getAttribute('aria-selected') === 'true' ||
      el.getAttribute('data-state') === 'on' ||
      el.getAttribute('data-active') === 'true' ||
      el.getAttribute('data-selected') === 'true' ||
      /(?:^|\s)(?:active|selected|is-active|is-selected|mdc-switch--selected|ant-switch-checked)(?:\s|$)/i.test(cls)
    );
  };

  const findDirectToolEl = (t) => {
    if (t?.inlineComposerSelector) {
      const inline = findFirstVisible([`[data-composer-markdown] ${t.inlineComposerSelector}`]);
      if (inline?.el) return { el: inline.el, active: true };
    }
    const activeFound = findFirstVisible(t?.activeSelectors || []);
    if (activeFound?.el) return { el: activeFound.el, active: true };
    const found = findFirstVisible(t?.selectors || []);
    if (found?.el) return { el: found.el, active: isToolElActive(found.el, false, Boolean(t?.inMenu)) };
    if (t?.textMatch) {
      try {
        const re = new RegExp(t.textMatch, 'i');
        for (const el of document.querySelectorAll('form button, footer button, [role="button"], button')) {
          if (!isVisible(el)) continue;
          if (el.closest('nav, aside, [role="navigation"]')) continue;
          const text = (extractVisibleTextLines(el)[0] || el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
          if (text && text.length <= 36 && re.test(text)) {
            return { el, active: isToolElActive(el, false, Boolean(t?.inMenu)) };
          }
        }
      } catch {}
    }
    return null;
  };

  const extractMeta = async (adapter, opts = {}) => {
    let currentModel = '';
    const waitForClaudeCodeReady = async () => {
      if (adapter.id !== 'claude_code') return;
      if (document.querySelectorAll('#model-menu [role="option"]').length > 0) return;
      await waitForCondition(() => document.querySelectorAll('#model-menu [role="option"]').length > 0, 2000);
    };
    await waitForClaudeCodeReady();

    let currentEffort = '';
    let trig = findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter);
    if (!trig && opts?.probeToolMenu && (adapter.modelTriggerSelectors?.length || adapter.modelTriggerTextRegex)) {
      // Gemini can mount its mode picker well after the editable composer.
      trig = await waitForCondition(
        () => findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter),
        adapter.id === 'gemini' ? 6500 : 1400
      );
    }
    if (trig) {
      currentModel = extractModelLabel(trig);
      currentEffort = extractEffortLabel(trig);
    }
    if (!currentEffort) {
      const effTrig = findEffortTrigger(adapter);
      if (effTrig) currentEffort = extractEffortLabel(effTrig);
    }

    const tools = [];
    const seenTool = new Set();
    const unfoundMenuTools = [];

    if (adapter.id === 'claude_code') {
      const outputMenu = document.querySelector('#output-menu');
      if (outputMenu) {
        for (const t of adapter.toolButtons || []) {
          const optEl = outputMenu.querySelector(`button[data-output="${t.id}"]`);
          if (!optEl || seenTool.has(t.id)) continue;
          seenTool.add(t.id);
          tools.push({
            id: t.id,
            name: t.name,
            icon: t.icon || 'slider.horizontal.3',
            active: optEl.getAttribute('aria-selected') === 'true',
            inMenu: true,
          });
        }
      }
    }

    // 1. Collect ONLY directly visible tools or active chips (ZERO fake inMenu promises!)
    for (const t of adapter.toolButtons || []) {
      if (seenTool.has(t.id)) continue;
      const direct = findDirectToolEl(t);
      if (direct?.el) {
        seenTool.add(t.id);
        tools.push({
          id: t.id,
          name: t.name,
          icon: t.icon || 'slider.horizontal.3',
          active: Boolean(direct.active),
          inMenu: false,
        });
      } else if (t.inMenu) {
        unfoundMenuTools.push(t);
      }
    }

    // 2. When explicitly probing, inspect the REAL live tools menu(s) (+ submenu) to verify which tools actually exist!
    let probedMenu = false;
    if (opts?.probeToolMenu && unfoundMenuTools.length > 0) {
      let menuTriggers = findToolMenuTriggers(adapter);
      if (menuTriggers.length === 0) {
        const waited = await waitForCondition(() => {
          const found = findToolMenuTriggers(adapter);
          return found.length > 0 ? found : null;
        }, 900);
        if (waited) menuTriggers = waited;
      }
      const sampledLabels = [];
      const hasKnownToolOrSubmenu = (optsList) =>
        optsList.some((o) => TOOL_SUBMENU_RE.test(o.name)) ||
        unfoundMenuTools.some((t) => Boolean(matchToolOption(optsList, t)));

      for (const menuTrig of menuTriggers) {
        const probeTriggerOnce = async () => {
          const beforeSet = snapshotVisibleLabels();
          const beforeEls = snapshotVisibleElements();
          const trigRect = menuTrig.getBoundingClientRect();
          const readTools = () =>
            readOpenMenuOptions(TOOL_MENU_EXTRA_SELECTORS, beforeSet, trigRect, { isToolMenu: true, beforeEls });
          let opts = await openMenuAndRead(menuTrig, readTools, 680);
          if (opts.length > 0) {
            opts = await waitForStableToolMenuOptions(readTools, opts, hasKnownToolOrSubmenu, 850);
          }
          return { opts, readTools };
        };
        let { opts: menuOpts, readTools } = await probeTriggerOnce();
        if (menuOpts.length === 0 || (!hasKnownToolOrSubmenu(menuOpts) && menuOpts.length <= 2)) {
          // Cold SPA buttons may finish attaching click listeners or hydrating lazy tools 200-450ms after initial paint.
          await closeTriggerMenu(menuTrig);
          await sleep(320);
          const retry = await probeTriggerOnce();
          if (retry.opts.length > 0) {
            menuOpts = retry.opts;
            readTools = retry.readTools;
          }
        }
        if (menuOpts.length > 0) {
          probedMenu = true;
          const subOpts = await expandSubmenuIfPresent(menuOpts, TOOL_SUBMENU_RE, readTools);
          if (subOpts.length > 0) {
            const seenNames = new Set(menuOpts.map((o) => o.name.toLowerCase()));
            for (const subItem of subOpts) {
              if (!seenNames.has(subItem.name.toLowerCase())) {
                seenNames.add(subItem.name.toLowerCase());
                menuOpts = [...menuOpts, subItem];
              }
            }
          }
          for (const o of menuOpts) {
            sampledLabels.push({ name: o.name, desc: o.description || '', aria: o.ariaLabel || '' });
          }
          let matchedHere = 0;
          for (const t of unfoundMenuTools) {
            if (seenTool.has(t.id)) continue;
            const matched = matchToolOption(menuOpts, t);
            if (matched) {
              seenTool.add(t.id);
              matchedHere += 1;
              tools.push({
                id: t.id,
                name: t.name,
                icon: t.icon || 'slider.horizontal.3',
                active: Boolean(matched.selected),
                inMenu: true,
              });
            }
          }
          await closeTriggerMenu(menuTrig);
          if (matchedHere > 0) break;
        } else {
          await closeTriggerMenu(menuTrig);
        }
      }
      window.__aexusLastToolMenuLabels = sampledLabels.slice(0, 32);
    }

    const conversations = [];
    if (!opts?.skipConversations) {
    let claudeCodeLoadedFromApi = false;
    if (adapter.id === 'claude_code') {
      try {
        const res = await fetch('/api/chats', { credentials: 'same-origin' });
        if (res.ok) {
          const list = await res.json();
          if (Array.isArray(list)) {
            const activeChatId = new URLSearchParams(location.search).get('chat') || '';
            for (const item of list) {
              if (!item || item.deleted || !item.id) continue;
              if (conversations.length >= 500) break;
              const fullUrl = new URL(`/?chat=${encodeURIComponent(String(item.id))}`, location.origin).href;
              const title = String(item.title || '新对话').replace(/\s+/g, ' ').trim();
              conversations.push({
                id: fullUrl,
                title: title.slice(0, 90),
                url: fullUrl,
                active: Boolean(activeChatId && String(item.id) === activeChatId),
              });
            }
            claudeCodeLoadedFromApi = true;
          }
        }
      } catch {}
    }
    let expandedGeminiSidebarBtn = null;
    if (
      adapter.id === 'gemini' &&
      document.querySelectorAll('a[href*="/app/"], [data-test-id="conversation"]').length === 0
    ) {
      const sideToggle = findFirstVisible([
        'button[data-test-id="side-nav-menu-button"]',
        'button[aria-label="主菜单"]',
        'button[aria-label="Main menu" i]',
        'button[aria-label*="展开菜单"]',
        'button[aria-label*="Expand menu" i]',
      ])?.el;
      if (sideToggle) {
        realisticClick(sideToggle);
        expandedGeminiSidebarBtn = sideToggle;
        await waitForCondition(
          () => document.querySelectorAll('a[href*="/app/"], [data-test-id="conversation"]').length > 0,
          950
        );
        await sleep(120);
      }
    }
    const seenUrls = new Set();
    const currentHref = location.href.split('?')[0].replace(/\/+$/, '');
    const hrefFilter = adapter.conversationHrefRegex ? new RegExp(adapter.conversationHrefRegex) : null;

    if (!claudeCodeLoadedFromApi) for (const sel of adapter.conversationSelectors || []) {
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
            } else if (el.matches('[data-test-id="conversation"]')) {
              const innerLink = el.querySelector('a[href*="/app/"]');
              href = innerLink?.getAttribute('href') || '';
              const titleEl = el.querySelector('.conversation-title, [class*="title"]');
              if (titleEl) title = (titleEl.innerText || titleEl.textContent || '').replace(/\s+/g, ' ').trim();
              if (!href) {
                const jslog = el.getAttribute('jslog') || '';
                const idMatch = jslog.match(/c_([a-z0-9]{8,})/i);
                if (idMatch && idMatch[1]) href = `/app/${idMatch[1]}`;
              }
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
    if (expandedGeminiSidebarBtn && isVisible(expandedGeminiSidebarBtn)) {
      realisticClick(expandedGeminiSidebarBtn);
      await sleep(80);
    }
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
      currentEffort,
      tools,
      toolsVerified: Boolean(probedMenu || unfoundMenuTools.length === 0),
      conversations,
      supportsUpload,
      supportsTempChat,
      currentUrl: location.href,
    };
  };

  const MENU_OPTION_SELECTORS = [
    '[role="menu"] [role="menuitem"]',
    '[role="menu"] [role="menuitemradio"]',
    '[role="menu"] [role="menuitemcheckbox"]',
    '[role="menu"] button',
    '[role="listbox"] [role="option"]',
    '[role="listbox"] button',
    '[data-radix-popper-content-wrapper] [role="menuitem"]',
    '[data-radix-popper-content-wrapper] [role="menuitemradio"]',
    '[data-radix-popper-content-wrapper] [role="menuitemcheckbox"]',
    '[data-radix-popper-content-wrapper] [role="option"]',
    '[data-radix-popper-content-wrapper] button',
    '.cdk-overlay-container [role="menuitem"]',
    '.cdk-overlay-container [role="menuitemradio"]',
    '.cdk-overlay-container [role="menuitemcheckbox"]',
    '.cdk-overlay-container button.mat-mdc-menu-item',
    '.cdk-overlay-container .bard-mode-list-button',
    '[data-base-ui-portal] [role="menuitem"]',
    '[data-base-ui-portal] [role="menuitemradio"]',
    '[data-base-ui-portal] [role="menuitemcheckbox"]',
    '[data-base-ui-portal] [role="option"]',
    '[data-base-ui-portal] button',
    '[role="menuitem"]',
    '[role="menuitemradio"]',
    '[role="menuitemcheckbox"]',
    '[role="option"]',
  ];

  const OVERLAY_CONTAINER_SEL =
    '.cdk-overlay-container, .cdk-overlay-pane, [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-base-ui-portal], [data-floating-ui-portal], .ant-popover, .ant-dropdown, [class*="popover"], [class*="popup"], [class*="dropdown-menu"], toolbox-drawer';

  const NOISE_OPTION_RE =
    /^(关闭|取消|Close|Cancel|思考等级|Model|选择模型|Models|置顶|重命名|分享|删除|归档|锁定|移至项目|Bots|New Bot|Projects|Chats|Show more|Library|All|Featured|Gemini|Live|Images|Video|Audio|Music|Agents|Gemma|star|content_copy|info|立即参与|立即体验|立即下载体验|下载电脑端|API 服务|升级订阅|Start Voice|Use voice mode|Dictate|Send prompt|Send message|Stop streaming|Stop generating|语音模式|开始语音|听写|发送|切换到第\s*\d+\s*个|切换.*轮播|上一[页张个]|下一[页张个]|Slide\s+\d+|\d+)$/i;

  const MODEL_ONLY_NOISE_RE = /^(search|more|更多)$/i;

  const waitForMenuOptions = async (readFn, maxMs = 600) => {
    const first =
      (await waitForCondition(() => {
        const found = readFn();
        return found.length > 0 ? found : null;
      }, maxMs)) || [];
    if (!first.length) return [];
    // Brief settle so Angular CDK / Radix portals finish rendering sibling menu items.
    await sleep(40);
    const settled = readFn();
    return settled.length >= first.length ? settled : first;
  };

  const readOpenMenuOptions = (extraSelectors = [], beforeSet = null, triggerRect = null, opts = {}) => {
    const isToolMenu = Boolean(opts?.isToolMenu);
    const currentModel = String(opts?.currentModel || '');
    const beforeEls = opts?.beforeEls || null;
    const items = [];
    const seen = new Set();
    const seenEls = new Set();
    const menuRoot = opts.menuRoot || document;
    const selectors = [...extraSelectors, ...(opts.menuRoot ? [] : MENU_OPTION_SELECTORS)];

    const collectFrom = (selList, diffOnly = false) => {
      for (const sel of selList) {
        try {
          for (const el of menuRoot.querySelectorAll(sel)) {
            if (seenEls.has(el) || !isVisible(el)) continue;
            if (beforeEls && beforeEls.has(el)) continue;
            if (el.closest('nav, aside, [role="navigation"], [class*="carousel"], [class*="swiper"], [class*="banner"]')) continue;
            const inOverlay = Boolean(el.closest(OVERLAY_CONTAINER_SEL));
            if (!inOverlay && triggerRect) {
              const rect = el.getBoundingClientRect();
              if (triggerRect.left > 320 && rect.left < 280 && rect.width < 320) continue;
            }
            if (el.querySelector('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]')) continue;
            if (sel.includes('[tabindex]') && el.querySelector('[tabindex]')) continue;
            if (el.getAttribute('role') === 'menu' || el.getAttribute('role') === 'listbox') continue;
            if (
              !isToolMenu &&
              (/(?:SliderKeyboardControl|ViewToggle)/i.test(String(el.className || '')) ||
                el.querySelector('[role="slider"], input[type="range"]'))
            ) {
              continue;
            }
            const raw = (el.innerText || el.textContent || '').trim();
            const ariaLabel = (el.getAttribute('aria-label') || '').trim();
            if ((!raw && !ariaLabel) || raw.length > 360) continue;
            const lines = extractVisibleTextLines(el);
            if (!lines.length && ariaLabel) lines.push(ariaLabel);
            if (!lines.length) continue;
            const { name, description } = isToolMenu
              ? { name: lines[0].slice(0, 60), description: lines.slice(1).join(' · ').slice(0, 120) }
              : normalizeModelOptionLines(lines, currentModel);
            if (!name) continue;
            const key = name.toLowerCase();
            if (seen.has(key)) continue;
            if (diffOnly && beforeSet && beforeSet.has(name)) continue;
            if (NOISE_OPTION_RE.test(name)) continue;
            if (!isToolMenu && (MODEL_ONLY_NOISE_RE.test(name) || REASONING_EFFORT_NOISE_RE.test(name))) continue;
            seenEls.add(el);
            seen.add(key);
            items.push({
              id: name,
              name,
              description,
              ariaLabel,
              selected: isOptionElSelected(el),
              disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true',
              el,
            });
          }
          if (!isToolMenu && !beforeEls && !diffOnly && items.length >= 2) break;
        } catch {}
      }
    };

    collectFrom(selectors, false);
    if (!opts.menuRoot && items.length === 0 && (beforeSet || beforeEls)) {
      collectFrom(
        ['[role="menuitem"]', '[role="menuitemradio"]', '[role="menuitemcheckbox"]', '[role="option"]', '[data-slot*="item"]', '[tabindex="0"]', 'button', 'li'],
        true
      );
    }
    return items.slice(0, isToolMenu ? 32 : 16);
  };

  const closeModelPanel = (adapter) => {
    pressEscape();
    if (adapter?.id === 'aistudio') {
      const closeBtn = findFirstVisible(['button[aria-label="关闭面板"]', 'button[aria-label="Close panel" i]'])?.el;
      if (closeBtn) realisticClick(closeBtn);
    }
  };

  const readOptionsForModelMenu = (adapter, trigger, beforeSet, beforeEls, currentModel) => {
    const bounds = trigger.getBoundingClientRect();
    if (adapter.id !== 'grok') {
      return readOpenMenuOptions(adapter.modelOptionSelectors || [], beforeSet, bounds, { currentModel, beforeEls });
    }
    const root = document.getElementById(trigger.getAttribute('aria-controls') || '');
    if (!root?.matches('[role="menu"][data-open]') || root.getAttribute('aria-labelledby') !== trigger.id) return [];
    return readOpenMenuOptions(['[role="menuitemcheckbox"], [role="menuitemradio"], [role="option"]'],
      beforeSet, bounds, { currentModel, beforeEls, menuRoot: root });
  };

  const snapshotOverlayForEffortDebug = (beforeEls = null) => {
    const roots = [...document.querySelectorAll(OVERLAY_CONTAINER_SEL)].filter(isVisible);
    const out = [];
    for (const root of roots.slice(0, 3)) {
      for (const el of root.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="radio"], [role="option"], [role="slider"], input[type="range"], button, [aria-haspopup], [aria-valuetext]')) {
        if (!isVisible(el) || (beforeEls && beforeEls.has(el))) continue;
        out.push({
          tag: el.tagName,
          role: el.getAttribute('role') || '',
          aria: (el.getAttribute('aria-label') || '').slice(0, 50),
          haspopup: el.getAttribute('aria-haspopup') || '',
          vtext: el.getAttribute('aria-valuetext') || '',
          vmin: el.getAttribute('aria-valuemin') || '',
          vmax: el.getAttribute('aria-valuemax') || '',
          vnow: el.getAttribute('aria-valuenow') || '',
          text: extractVisibleTextLines(el).join(' | ').slice(0, 70),
        });
        if (out.length >= 24) break;
      }
    }
    window.__aexusLastEffortDebug = out;
    return out;
  };

  const hasEffortSubmenuTrigger = (beforeEls = null) => {
    const roots = [...document.querySelectorAll(OVERLAY_CONTAINER_SEL)].filter(isVisible);
    for (const r of roots) {
      for (const el of r.querySelectorAll('[role="menuitem"], [role="menuitemradio"], button, [aria-haspopup="menu"], [aria-haspopup="listbox"], [aria-haspopup="true"]')) {
        if (!isVisible(el) || (beforeEls && beforeEls.has(el))) continue;
        if (extractVisibleTextLines(el).some(line => EFFORT_SUBMENU_RE.test(line)) || EFFORT_SUBMENU_RE.test(el.getAttribute('aria-label') || '')) return el;
      }
    }
    return null;
  };

  const expandEffortSubmenuIfNeeded = async (initialEfforts, beforeEls, currentEffortHint) => {
    if (initialEfforts.length >= 2) return initialEfforts;
    snapshotOverlayForEffortDebug(beforeEls);
    const subTrigger =
      hasEffortSubmenuTrigger(beforeEls) ||
      (initialEfforts.length === 1 && initialEfforts[0]?.el ? initialEfforts[0].el : null);
    if (!subTrigger) return initialEfforts;
    if (subTrigger.disabled || subTrigger.getAttribute('aria-disabled') === 'true') return [];

    const beforeSubEls = snapshotVisibleElements();
    const readExpanded = () => {
      const fromSub = readEffortsFromOpenOverlay(beforeSubEls, currentEffortHint);
      if (fromSub.length >= 2) return fromSub;
      const fromAll = readEffortsFromOpenOverlay(beforeEls, currentEffortHint);
      return fromAll.length >= 2 ? fromAll : null;
    };
    try {
      const r = subTrigger.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      subTrigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerType: 'mouse' }));
      subTrigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
      subTrigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, cancelable: false, clientX: cx, clientY: cy }));
      subTrigger.focus?.();
      subTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }));
    } catch {}
    let expanded = await waitForCondition(readExpanded, 380);
    if (!expanded || expanded.length < 2) {
      realisticClick(subTrigger);
      expanded = await waitForCondition(readExpanded, 520);
    }
    if (!expanded || expanded.length < 2) snapshotOverlayForEffortDebug(beforeEls);
    const list = expanded || [];
    return list.length >= initialEfforts.length ? list : initialEfforts;
  };

  // Probe the real live labels of a slider (e.g. ChatGPT 0..4 effort slider) by stepping cleanly and restoring original value!
  const probeSliderEffortLabels = async (efforts, beforeEls) => {
    const slider = efforts.find((e) => e.sliderEl && typeof e.stepIndex === 'number')?.sliderEl;
    if (!slider || efforts.length < 2) return efforts;
    const origVal = Number(slider.getAttribute('aria-valuenow') ?? slider.value ?? NaN);
    if (!Number.isFinite(origVal)) return efforts;
    const isVertical = slider.getAttribute('aria-orientation') === 'vertical';
    const sliderBox = slider.closest('[class*="Slider"], [role="group"]') || slider.parentElement;
    const readActiveLabel = () => {
      const vt = (slider.getAttribute('aria-valuetext') || '').trim();
      if (vt && vt.length <= 36 && !/^\d+$/.test(vt)) return vt;
      // Only read explicit effort/thinking labels inside the slider's own group (NEVER model menu headers!)
      if (sliderBox) {
        for (const el of sliderBox.querySelectorAll('[aria-label*="effort" i], [aria-label*="thinking" i], span, div')) {
          if (!isVisible(el) || el.children.length > 1) continue;
          const lines = extractVisibleTextLines(el);
          if (lines.length === 1 && EFFORT_OPTION_RE.test(lines[0])) return lines[0];
        }
      }
      return '';
    };
    const moveTo = async (targetVal) => {
      slider.focus?.();
      for (let guard = 0; guard < 12; guard++) {
        const cur = Number(slider.getAttribute('aria-valuenow') ?? slider.value ?? NaN);
        if (!Number.isFinite(cur) || cur === targetVal) return true;
        const prevVt = (slider.getAttribute('aria-valuetext') || '').trim();
        const key = targetVal > cur ? (isVertical ? 'ArrowUp' : 'ArrowRight') : (isVertical ? 'ArrowDown' : 'ArrowLeft');
        slider.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
        slider.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true, cancelable: true }));
        const moved = await waitForCondition(() => {
          const nextCur = Number(slider.getAttribute('aria-valuenow') ?? slider.value ?? NaN);
          const nextVt = (slider.getAttribute('aria-valuetext') || '').trim();
          return nextCur !== cur || (nextVt && nextVt !== prevVt);
        }, 140);
        if (!moved) return false;
      }
      await sleep(30);
      return true;
    };
    const probed = [];
    for (const item of efforts) {
      const ok = await moveTo(item.stepIndex);
      if (!ok) {
        await moveTo(origVal);
        return efforts;
      }
      const liveLabel = readActiveLabel();
      const name = liveLabel && !/^\d+$/.test(liveLabel) ? liveLabel : item.name;
      probed.push({
        ...item,
        id: name,
        name,
        selected: item.stepIndex === origVal,
      });
    }
    await moveTo(origVal);
    const seen = new Set();
    const clean = probed.filter((p) => {
      const k = p.name.toLowerCase();
      if (!k || /^\d+$/.test(k) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return clean.length >= 2 ? clean : efforts;
  };

  const readModels = async (adapter) => {
    if (adapter.id === 'claude_code' && document.querySelectorAll('#model-menu [role="option"]').length === 0) {
      await waitForCondition(() => document.querySelectorAll('#model-menu [role="option"]').length > 0, 2000);
    }
    let trig = findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter);
    if (!trig && (adapter.modelTriggerSelectors?.length || adapter.modelTriggerTextRegex)) {
      trig = await waitForCondition(
        () => findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter),
        adapter.id === 'gemini' ? 6500 : 1000
      );
    }
    if (!trig) return [];
    const currentModel = extractModelLabel(trig);
    const currentEffortHint = extractEffortLabel(trig);
    let scrapedEfforts = [];
    const scrapeOnce = async () => {
      if (hasBlockingOverlay()) await closeTriggerMenu(null);
      const beforeSet = snapshotVisibleLabels();
      const beforeEls = snapshotVisibleElements(adapter.modelOptionSelectors || []);
      const readOpts = () =>
        readOptionsForModelMenu(adapter, trig, beforeSet, beforeEls, currentModel);
      let opts = await openMenuAndRead(trig, readOpts, 640);
      if (adapter.id === 'gemini' && !hasEffortSubmenuTrigger(beforeEls)) {
        await waitForCondition(() => Boolean(hasEffortSubmenuTrigger(beforeEls)), 220);
      }
      scrapedEfforts = readEffortsFromOpenOverlay(beforeEls, currentEffortHint);
      if (scrapedEfforts.length <= 1) {
        scrapedEfforts = await expandEffortSubmenuIfNeeded(scrapedEfforts, beforeEls, currentEffortHint);
      }
      if (scrapedEfforts.length >= 2 && scrapedEfforts.some((e) => e.sliderEl && !e.el)) {
        scrapedEfforts = await probeSliderEffortLabels(scrapedEfforts, beforeEls);
      }
      if (scrapedEfforts.length < 2) scrapedEfforts = [];
      if (opts.some((o) => MODEL_SUBMENU_RE.test(o.name))) {
        const moreOpts = await expandSubmenuIfPresent(opts, MODEL_SUBMENU_RE, readOpts);
        if (moreOpts.length) {
          const seenNames = new Set(opts.map((o) => o.name.toLowerCase()));
          for (const extra of moreOpts) {
            if (!seenNames.has(extra.name.toLowerCase())) {
              seenNames.add(extra.name.toLowerCase());
              opts = [...opts, extra];
            }
          }
        }
      }
      closeModelPanel(adapter);
      await closeTriggerMenu(trig);
      return opts;
    };
    let opts = await scrapeOnce();
    if (opts.length === 0) {
      await sleep(160);
      opts = await scrapeOnce();
    }
    const QWEN_FEATURE_TAB_RE = /^(?:思考研究|千问Go!|AI生视频|PPT创作|AI生图|代码|翻译|AI写作|录音纪要|千问高考|音视频速读|深度研究|全网搜索)$/i;
    const filtered = opts.filter((o) => !MODEL_SUBMENU_RE.test(o.name) && !(adapter.id === 'qwen' && QWEN_FEATURE_TAB_RE.test(o.name)));
    window.__aexusLastModelMenuLabels = filtered.map((o) => ({ name: o.name, desc: o.description || '', selected: Boolean(o.selected) }));
    window.__aexusLastEfforts = {
      at: Date.now(),
      triggerEl: trig,
      currentEffort:
        scrapedEfforts.length >= 2
          ? scrapedEfforts.find((e) => e.selected)?.name || currentEffortHint || ''
          : '',
      efforts: scrapedEfforts.length >= 2 ? scrapedEfforts.map(({ el, sliderEl, stepIndex, ...rest }) => rest) : [],
    };
    return filtered.map(({ el, ariaLabel, ...rest }) => rest);
  };

  const readEfforts = async ({ adapter, fresh = false } = {}) => {
    let trig = findEffortTrigger(adapter);
    if (!trig) {
      trig = await waitForCondition(() => findEffortTrigger(adapter), 2400);
    }
    const cached = window.__aexusLastEfforts;
    const effortProvider = adapter?.id === 'chatgpt' || adapter?.id === 'gemini' || adapter?.id === 'aistudio' || adapter?.id === 'claude';
    if (
      !fresh &&
      cached &&
      Date.now() - Number(cached.at || 0) < 4000 &&
      Array.isArray(cached.efforts) &&
      (cached.efforts.length >= 2 || (!effortProvider && (!trig || cached.triggerEl === trig)))
    ) {
      return { currentEffort: cached.currentEffort || '', efforts: cached.efforts || [] };
    }
    if (!trig) return { currentEffort: '', efforts: [] };
    // Claude Extended Thinking direct binary toggle (no dropdown menu, uses aria-pressed / data-state)
    if (adapter?.id === 'claude' && !trig.getAttribute('aria-haspopup') && /extended\s*thinking|thinking/i.test(trig.getAttribute('aria-label') || trig.innerText || '')) {
      const pressed = trig.getAttribute('aria-pressed') === 'true' || trig.getAttribute('data-state') === 'on' || trig.getAttribute('data-state') === 'checked';
      const cleanEfforts = [
        { id: 'Off', name: 'Off', description: 'Standard response', selected: !pressed, disabled: false },
        { id: 'Extended', name: 'Extended', description: 'Extended thinking', selected: pressed, disabled: false },
      ];
      const currentEffort = pressed ? 'Extended' : 'Off';
      window.__aexusLastEfforts = { at: Date.now(), triggerEl: trig, currentEffort, efforts: cleanEfforts };
      return { currentEffort, efforts: cleanEfforts };
    }
    const probeOnce = async () => {
      if (hasBlockingOverlay()) await closeTriggerMenu(null);
      const currentEffortHint = extractEffortLabel(trig);
      const beforeEls = snapshotVisibleElements();
      const readEff = () => readEffortsFromOpenOverlay(beforeEls, currentEffortHint);
      const readyCheck = () => Boolean(hasEffortSubmenuTrigger(beforeEls));
      let efforts = await openMenuAndRead(trig, readEff, 640, readyCheck);
      let submenuDisabled = false;
      if (efforts.length <= 1) {
        const subTrig = hasEffortSubmenuTrigger(beforeEls);
        if (subTrig && (subTrig.disabled || subTrig.getAttribute('aria-disabled') === 'true')) {
          submenuDisabled = true;
          efforts = [];
        } else {
          efforts = await expandEffortSubmenuIfNeeded(efforts, beforeEls, currentEffortHint);
        }
      }
      if (efforts.length >= 2 && efforts.some((e) => e.sliderEl && !e.el)) {
        efforts = await probeSliderEffortLabels(efforts, beforeEls);
      }
      closeModelPanel(adapter);
      await closeTriggerMenu(trig);
      return { efforts, currentEffortHint, submenuDisabled };
    };
    let { efforts, currentEffortHint, submenuDisabled } = await probeOnce();
    if (efforts.length < 2 && !submenuDisabled && effortProvider) {
      await sleep(220);
      ({ efforts, currentEffortHint, submenuDisabled } = await probeOnce());
    }
    if (efforts.length < 2) {
      window.__aexusLastEfforts = { at: Date.now(), triggerEl: trig, currentEffort: '', efforts: [] };
      return { currentEffort: '', efforts: [] };
    }
    const currentEffort = efforts.find((e) => e.selected)?.name || currentEffortHint || '';
    const cleanEfforts = efforts.map(({ el, sliderEl, stepIndex, ...rest }) => ({
      ...rest,
      selected: currentEffort ? rest.name.toLowerCase() === currentEffort.toLowerCase() : Boolean(rest.selected),
    }));
    window.__aexusLastEfforts = { at: Date.now(), triggerEl: trig, currentEffort, efforts: cleanEfforts };
    return { currentEffort, efforts: cleanEfforts };
  };

  const switchEffort = async ({ adapter, effortName, preferIfAvailable = false }) => {
    // Handle Claude Extended Thinking binary toggle directly when trigger is a pressable toggle (no popup menu)
    if (adapter?.id === 'claude') {
      const directTrig = findEffortTrigger(adapter);
      if (directTrig && !directTrig.getAttribute('aria-haspopup') && /extended\s*thinking|thinking/i.test(directTrig.getAttribute('aria-label') || directTrig.innerText || '')) {
        const pressed = directTrig.getAttribute('aria-pressed') === 'true' || directTrig.getAttribute('data-state') === 'on' || directTrig.getAttribute('data-state') === 'checked';
        const wantOn = !/^(?:off|none|low|minimal|instant|关闭|低)$/i.test(String(effortName || '').trim());
        if (pressed !== wantOn) {
          realisticClick(directTrig);
          await sleep(160);
        }
        const liveEffort = wantOn ? 'Extended' : 'Off';
        const cleanEfforts = [
          { id: 'Off', name: 'Off', description: 'Standard response', selected: !wantOn, disabled: false },
          { id: 'Extended', name: 'Extended', description: 'Extended thinking', selected: wantOn, disabled: false },
        ];
        window.__aexusLastEfforts = { at: Date.now(), triggerEl: directTrig, currentEffort: liveEffort, efforts: cleanEfforts };
        return { ok: true, currentEffort: liveEffort, matched: liveEffort, efforts: cleanEfforts };
      }
    }
    const attemptOpenAndRead = async () => {
      if (hasBlockingOverlay()) await closeTriggerMenu(null);
      let trig = findEffortTrigger(adapter);
      if (!trig) {
        trig = await waitForCondition(() => findEffortTrigger(adapter), 2400);
      }
      if (!trig) return { trig: null, beforeEls: null, efforts: [], submenuDisabled: true };
      const currentEffortHint = extractEffortLabel(trig);
      const beforeEls = snapshotVisibleElements();
      const readEff = () => readEffortsFromOpenOverlay(beforeEls, currentEffortHint);
      const readyCheck = () => Boolean(hasEffortSubmenuTrigger(beforeEls));
      let efforts = await openMenuAndRead(trig, readEff, 680, readyCheck);
      let submenuDisabled = false;
      if (efforts.length <= 1) {
        const subTrig = hasEffortSubmenuTrigger(beforeEls);
        if (subTrig && (subTrig.disabled || subTrig.getAttribute('aria-disabled') === 'true')) {
          submenuDisabled = true;
          efforts = [];
        } else {
          efforts = await expandEffortSubmenuIfNeeded(efforts, beforeEls, currentEffortHint);
        }
      }
      return { trig, beforeEls, efforts, submenuDisabled };
    };

    let { trig, beforeEls, efforts, submenuDisabled } = await attemptOpenAndRead();
    if (!efforts.length && !submenuDisabled) {
      closeModelPanel(adapter);
      await closeTriggerMenu(trig);
      await sleep(240);
      ({ trig, beforeEls, efforts, submenuDisabled } = await attemptOpenAndRead());
    }
    if (submenuDisabled || efforts.length === 0) {
      closeModelPanel(adapter);
      await closeTriggerMenu(trig);
      return { ok: true, unavailable: true, currentEffort: '', efforts: [] };
    }
    // If cached probed labels exist for this slider step count, apply them directly without re-probing!
    const cachedEfforts = window.__aexusLastEfforts?.efforts || [];
    if (
      efforts.length >= 2 &&
      efforts.some((e) => e.sliderEl && !e.el) &&
      cachedEfforts.length === efforts.length &&
      cachedEfforts.every((c) => c?.name && !/^\d+$/.test(c.name))
    ) {
      efforts = efforts.map((item, idx) => ({
        ...item,
        id: cachedEfforts[idx].name,
        name: cachedEfforts[idx].name,
      }));
    } else if (efforts.length >= 2 && efforts.some((e) => e.sliderEl && !e.el)) {
      efforts = await probeSliderEffortLabels(efforts, beforeEls);
    }
    const canonical = value => {
      const label = String(value || '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
      return ({
        '低': 'low',
        '中': 'medium',
        '高': 'high',
        '极高': 'extra high',
        '最高': 'max',
        '即时': 'instant',
        '标准': 'standard',
        '扩展': 'extended',
        '扩展思考': 'extended',
        '关闭': 'off',
      })[label] || label;
    };
    const picked = efforts.find(e => !e.disabled && canonical(e.name) === canonical(effortName));
    if (!picked) {
      closeModelPanel(adapter);
      await closeTriggerMenu(trig);
      if (preferIfAvailable) return { unavailable: true, currentEffort: efforts.find(e => e.selected)?.name || '' };
      throw new Error(`未在 ${adapter.name} 中找到思考强度「${effortName}」`);
    }

    if (picked.el) {
      realisticClick(picked.el);
      await sleep(160);
    } else if (picked.sliderEl && typeof picked.stepIndex === 'number') {
      const slider = picked.sliderEl;
      const isVertical = slider.getAttribute('aria-orientation') === 'vertical';
      slider.focus?.();
      if (slider.tagName === 'INPUT' && slider.type === 'range') {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(slider, String(picked.stepIndex));
        else slider.value = String(picked.stepIndex);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        for (let guard = 0; guard < 12; guard++) {
          const curVal = Number(slider.getAttribute('aria-valuenow') ?? NaN);
          if (!Number.isFinite(curVal) || curVal === picked.stepIndex) break;
          const key = picked.stepIndex > curVal ? (isVertical ? 'ArrowUp' : 'ArrowRight') : (isVertical ? 'ArrowDown' : 'ArrowLeft');
          slider.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
          slider.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true, cancelable: true }));
          await waitForCondition(() => Number(slider.getAttribute('aria-valuenow') ?? NaN) !== curVal, 150);
        }
      }
      await sleep(140);
    }

    closeModelPanel(adapter);
    await closeTriggerMenu(trig);
    await sleep(90);
    const updatedTrig = findEffortTrigger(adapter);
    const liveEffort = extractEffortLabel(updatedTrig) || picked.name;
    const cleanEfforts = efforts.map(({ el, sliderEl, stepIndex, ...rest }) => ({
      ...rest,
      selected: rest.name.toLowerCase() === liveEffort.toLowerCase(),
    }));
    window.__aexusLastEfforts = { at: Date.now(), triggerEl: updatedTrig || trig, currentEffort: liveEffort, efforts: cleanEfforts };
    return { ok: true, currentEffort: liveEffort, matched: picked.name, efforts: cleanEfforts };
  };

  const switchModel = async ({ adapter, modelName }) => {
    if (adapter.id === 'claude_code' && document.querySelectorAll('#model-menu [role="option"]').length === 0) {
      await waitForCondition(() => document.querySelectorAll('#model-menu [role="option"]').length > 0, 2000);
    }
    if (hasBlockingOverlay()) await closeTriggerMenu(null);
    let trig = findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter);
    if (!trig && (adapter.modelTriggerSelectors?.length || adapter.modelTriggerTextRegex)) {
      trig = await waitForCondition(
        () => findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter),
        adapter.id === 'gemini' ? 15000 : 2400
      );
    }
    if (!trig) throw new Error(`${adapter.name} 当前页面未检测到模型切换入口`);
    const currentModel = extractModelLabel(trig);
    const beforeSet = snapshotVisibleLabels();
    const beforeEls = snapshotVisibleElements(adapter.modelOptionSelectors || []);
    const readOpts = () =>
      readOptionsForModelMenu(adapter, trig, beforeSet, beforeEls, currentModel);
    let opts = await openMenuAndRead(trig, readOpts, 680);
    if (opts.length === 0) {
      closeModelPanel(adapter);
      await closeTriggerMenu(trig);
      await sleep(240);
      const retryBeforeSet = snapshotVisibleLabels();
      const retryBeforeEls = snapshotVisibleElements(adapter.modelOptionSelectors || []);
      const retryReadOpts = () =>
        readOptionsForModelMenu(adapter, trig, retryBeforeSet, retryBeforeEls, currentModel);
      opts = await openMenuAndRead(trig, retryReadOpts, 680);
    }
    const needle = String(modelName || '').trim().toLowerCase();
    const findMatch = (list) =>
      list.find((o) => o.name.toLowerCase() === needle) ||
      list.find((o) => matchesModelToken(o.name, needle)) ||
      list.find((o) => o.name.toLowerCase().includes(needle) || o.description.toLowerCase().includes(needle));
    let picked = findMatch(opts);
    if (!picked && opts.length > 0) {
      const moreOpts = await expandSubmenuIfPresent(opts, MODEL_SUBMENU_RE, readOpts);
      if (moreOpts.length) picked = findMatch(moreOpts);
    }
    if (!picked) {
      closeModelPanel(adapter);
      await closeTriggerMenu(trig);
      throw new Error(`未在 ${adapter.name} 模型列表中找到「${modelName}」`);
    }
    const prevLabel = (trig.innerText || trig.getAttribute('aria-label') || '').trim();
    realisticClick(picked.el);
    await waitForCondition(() => {
      if (!picked.el.isConnected) return true;
      const curTrig = findTrigger(adapter.modelTriggerSelectors, adapter.modelTriggerTextRegex, adapter);
      if (!curTrig) return false;
      const nextLabel = (curTrig.innerText || curTrig.getAttribute('aria-label') || '').trim();
      return nextLabel && nextLabel !== prevLabel;
    }, 520);
    closeModelPanel(adapter);
    await closeTriggerMenu(trig);
    await sleep(90);
    window.__aexusLastEfforts = null;
    const meta = await extractMeta(adapter, { probeToolMenu: false, skipConversations: true });
    const verMatch = picked.name.match(/\b(?:GPT-|Gemini\s+|o)(\d+(?:\.\d+)?)\b/i);
    const compositeMatchesPicked = Boolean(
      verMatch &&
      meta.currentModel &&
      new RegExp(`(?:^|\\s)${verMatch[1].replace(/\./g, '\\.')}(?:$|\\s)`, 'i').test(meta.currentModel)
    );
    const resolvedCurrent =
      !meta.currentModel ||
      matchesModelToken(picked.name, meta.currentModel) ||
      compositeMatchesPicked ||
      meta.currentModel === currentModel
        ? picked.name
        : meta.currentModel;
    return {
      ok: true,
      currentModel: resolvedCurrent,
      matched: picked.name,
      currentEffort: meta.currentEffort || '',
      tools: meta.tools,
    };
  };

  const toggleTool = async ({ adapter, toolIdOrName, enabled }) => {
    const needle = String(toolIdOrName || '').trim().toLowerCase();
    const toolCfg = (adapter.toolButtons || []).find(
      (t) =>
        t.id.toLowerCase() === needle ||
        t.name.toLowerCase() === needle ||
        (t.menuLabel && t.menuLabel.toLowerCase() === needle) ||
        (Array.isArray(t.menuLabels) && t.menuLabels.some((lbl) => lbl.toLowerCase() === needle))
    );

    if (adapter.id === 'claude_code' && toolCfg && ['docx', 'xlsx', 'pptx'].includes(toolCfg.id)) {
      const outputBtn = document.querySelector('button#output-button');
      const outputMenu = document.querySelector('#output-menu');
      const targetOpt = outputMenu?.querySelector(`button[data-output="${toolCfg.id}"]`);
      const chatOpt = outputMenu?.querySelector('button[data-output="chat"]');
      if (outputBtn && outputMenu && targetOpt && chatOpt) {
        const wasSelected = targetOpt.getAttribute('aria-selected') === 'true';
        const wantActive = typeof enabled === 'boolean' ? enabled : !wasSelected;
        const clickOpt = wantActive ? targetOpt : chatOpt;
        if (outputMenu.hidden) {
          realisticClick(outputBtn);
          await sleep(80);
        }
        realisticClick(clickOpt);
        await sleep(120);
        if (!outputMenu.hidden) {
          realisticClick(outputBtn);
          await sleep(60);
        }
        const meta = await extractMeta(adapter, { probeToolMenu: false, skipConversations: true });
        return {
          ok: true,
          tool: toolCfg.name,
          tools: meta.tools || [],
          currentModel: meta.currentModel,
        };
      }
    }

    let activated = false;
    let toggledDirect = false;
    let toggledViaMenu = false;
    let previousActive = false;

    const inlineSelector = toolCfg?.inlineComposerSelector;
    const getInlineEditor = () => findFirstVisible(adapter.inputSelectors)?.el;
    const inlineMode = inlineSelector && getInlineEditor()?.hasAttribute('data-composer-markdown');
    const wantsInline = inlineMode && (enabled ?? !getInlineEditor()?.querySelector(inlineSelector));
    if (inlineMode) {
      // ChatGPT's composer turns the previous hint into plain text when another is picked.
      // Remove only the selected inline hints before changing modes, preserving the draft.
      for (const config of adapter.toolButtons) {
        if (!config.inlineComposerSelector || (config === toolCfg ? wantsInline : !wantsInline)) continue;
        const editor = getInlineEditor();
        const chip = editor?.querySelector(config.inlineComposerSelector);
        if (!chip) continue;
        editor.focus();
        const range = document.createRange();
        range.selectNode(chip);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('delete', false);
        if (!await waitForCondition(() => !getInlineEditor()?.querySelector(config.inlineComposerSelector), 750)) {
          throw Error(`ChatGPT 未移除「${config.name}」。`);
        }
      }
      activated = !wantsInline || Boolean(getInlineEditor()?.querySelector(inlineSelector));
    }

    const direct = !inlineMode && toolCfg ? findDirectToolEl(toolCfg) : null;
    if (direct?.el) {
      previousActive = Boolean(direct.active);
      realisticClick(direct.el);
      await waitForCondition(() => {
        const updated = findDirectToolEl(toolCfg);
        return !updated || updated.active !== previousActive;
      }, 420);
      activated = true;
      toggledDirect = true;
    }

    if (!activated) {
      const menuTriggers = findToolMenuTriggers(adapter);
      for (const menuTrig of menuTriggers) {
        const beforeSet = snapshotVisibleLabels();
        const beforeEls = snapshotVisibleElements();
        const trigRect = menuTrig.getBoundingClientRect();
        const readTools = () =>
          readOpenMenuOptions(TOOL_MENU_EXTRA_SELECTORS, beforeSet, trigRect, { isToolMenu: true, beforeEls });
        let opts = await openMenuAndRead(menuTrig, readTools, 680);
        if (opts.length > 0) {
          opts = await waitForStableToolMenuOptions(
            readTools,
            opts,
            (list) => Boolean(matchToolOption(list, toolCfg, toolIdOrName)) || list.some((o) => TOOL_SUBMENU_RE.test(o.name)),
            480
          );
        }
        let picked = matchToolOption(opts, toolCfg, toolIdOrName);
        if (!picked && opts.length > 0) {
          const subOpts = await expandSubmenuIfPresent(opts, TOOL_SUBMENU_RE, readTools);
          if (subOpts.length) picked = matchToolOption(subOpts, toolCfg, toolIdOrName);
        }
        if (picked) {
          previousActive = Boolean(picked.selected);
          if (!(enabled === true && previousActive)) realisticClick(picked.el);
          await sleep(160);
          if (!inlineMode || menuTrig.getAttribute('aria-expanded') === 'true' || hasOpenOverlayMenu()) {
            await closeTriggerMenu(menuTrig);
          }
          activated = true;
          toggledViaMenu = true;
          break;
        }
        await closeTriggerMenu(menuTrig);
      }
    }

    if (!activated) throw new Error(`${adapter.name} 当前未找到功能「${toolCfg?.name || toolIdOrName}」`);
    if (inlineMode && !await waitForCondition(() => getInlineEditor()?.hasAttribute('data-composer-markdown') &&
        Boolean(getInlineEditor().querySelector(inlineSelector)) === wantsInline, 1000)) {
      throw Error(`ChatGPT 未确认「${toolCfg.name}」的选择。`);
    }
    const meta = await extractMeta(adapter, { probeToolMenu: false, skipConversations: true });
    const tools = [...(meta.tools || [])];
    if (inlineMode) {
      for (const config of adapter.toolButtons.filter(t => t.inlineComposerSelector)) {
        const index = tools.findIndex(tool => tool.id === config.id);
        const active = Boolean(getInlineEditor()?.querySelector(config.inlineComposerSelector));
        if (index < 0) tools.push({ id: config.id, name: config.name, icon: config.icon, active, inMenu: true });
        else tools[index] = { ...tools[index], active };
      }
    } else if (toolCfg) {
      const idx = tools.findIndex((t) => t.id === toolCfg.id);
      if (toggledViaMenu) {
        // Trust explicit active chip appearance in DOM; otherwise honor explicit requested enabled state before flipping previousActive.
        const domExplicitActive = idx >= 0 && Boolean(tools[idx].active);
        const nextActive = domExplicitActive
          ? true
          : typeof enabled === 'boolean'
            ? enabled
            : !previousActive;
        if (idx >= 0) {
          tools[idx] = { ...tools[idx], active: nextActive };
        } else {
          tools.push({
            id: toolCfg.id,
            name: toolCfg.name,
            icon: toolCfg.icon || 'slider.horizontal.3',
            active: nextActive,
            inMenu: true,
          });
        }
      } else if (toggledDirect && idx < 0) {
        // An active chip (e.g. "Deselect Canvas") was clicked off and returned to the closed Tools menu!
        tools.push({
          id: toolCfg.id,
          name: toolCfg.name,
          icon: toolCfg.icon || 'slider.horizontal.3',
          active: false,
          inMenu: Boolean(toolCfg.inMenu),
        });
      }
    }
    return {
      ok: true,
      tool: toolCfg?.name || toolIdOrName,
      tools,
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
          if (adapter.id === 'claude_code') {
            clickTarget = el.closest('button.chat-item') || el;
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

  const extractHistory = async (adapter, expectLatestImage = false) => {
    const found = [];
    const collect = (selectors, role) => {
      for (const sel of selectors || []) {
        try {
          const list = Array.from(document.querySelectorAll(sel));
          if (list.length > 0) {
            for (const el of list) {
              const queryLines = adapter.id === 'gemini' && role === 'user' && el.querySelector('.screen-reader-user-query-label')
                ? [...el.querySelectorAll('.query-text-line')].map(line => line.textContent.trim()).join('\n').trim() : '';
              const body = adapter.id === 'grok' && role === 'assistant' ? grokReplyBody(el) : el;
              let text = role === 'assistant' ? domToMarkdown(body)
                : adapter.id === 'grok' ? grokUserText(el)
                : adapter.id === 'chatgpt' ? chatGptUserText(el) : queryLines || (el.innerText || el.textContent || '').trim();
              if (role === 'assistant' && adapter.id === 'grok') text = addGrokDocumentReferences(el, text);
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
      const chromeOnlyRe = /^(?:ChatGPT\s*(?:said|说)[：:]?|Gemini\s*(?:said|说)[：:]?)$/i;
      for (const h of document.querySelectorAll('h1,h2,h3,h4,h5,h6,[class*="sr-only"],[role="heading"]')) {
        if (h.parentElement?.closest('h1,h2,h3,h4,h5,h6,[role="heading"]')) continue;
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
        if (best && (best.textContent || '').trim().length <= txt.length + 1) {
          const sib = best.nextElementSibling || h.nextElementSibling;
          if (sib && !userHeadingRe.test(sib.textContent || '') && (sib.textContent || '').trim().length > 0) {
            best = sib;
          }
        }
        if (best) {
          const inner = isAssistant
            ? (best.querySelector('[data-response-body], [data-markdown-copy="contents"], .markdown, .prose, [class*="markdown"], [class*="prose"]') || best)
            : best;
          const text = isAssistant ? domToMarkdown(inner) : (best.innerText || '').trim();
          if (text && (!isAssistant || !chromeOnlyRe.test(text.trim()))) {
            found.push({ el: inner, role: isAssistant ? 'assistant' : 'user', text });
          }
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

    if (adapter.id === 'grok') {
      const replies = deduped.filter(item => item.role === 'assistant' && item.el.matches('[data-testid="assistant-message"]'));
      const pending = replies.filter(item => hasGrokAttachmentCard(item.el) || hasGrokDocumentMarker(item.text));
      if (pending.some(item => !grokDocumentNames(item.el).length)) {
        await waitForCondition(() => pending.every(item => grokDocumentNames(item.el).length > 0), 4000);
      } else if (replies.length && !replies.some(item => grokDocumentNames(item.el).length)) {
        await waitForCondition(() => replies.some(item => grokDocumentNames(item.el).length > 0), 1400);
      }
      // Cards hydrate independently of their text, including cards in earlier turns.
      const mounted = [...document.querySelectorAll('[data-testid="assistant-message"]')];
      if (mounted.length === replies.length) {
        replies.forEach((item, i) => {
          const turn = mounted[i];
          if (turn.getAttribute('aria-labelledby') === item.el.getAttribute('aria-labelledby')) {
            item.text = addGrokDocumentReferences(turn, domToMarkdown(grokReplyBody(turn))) || item.text;
          }
        });
      }
      for (const item of deduped) {
        if (item.role === 'user' && item.el.isConnected) item.text = grokUserText(item.el);
      }
    }
    if (adapter.id === 'chatgpt') {
      const answers = deduped.filter(item => item.role === 'assistant');
      await Promise.all(answers.map(async item => {
        const requested = item.el.closest('[data-virtualized-turn]')?.querySelector('[data-prompt-link-href="chatgpt-system-hint://picture_v2"]');
        const hydrated = () => {
          const galleries = chatGptReplyGalleries(item.el);
          return galleries.some(gallery => [...gallery.querySelectorAll('img')].some(img => img.naturalWidth > 1)) ? galleries : null;
        };
        const galleries = requested || (expectLatestImage && item === answers.at(-1))
          ? await waitForCondition(hydrated, 5500) : chatGptReplyGalleries(item.el);
        for (const gallery of galleries || []) {
          await globalThis.aexusRelayPrepareMedia?.(gallery);
          const markdown = domToMarkdown(gallery);
          if (markdown.includes('![') && !item.text.includes(markdown)) item.text = [item.text, markdown].filter(Boolean).join('\n\n');
        }
      }));
    }
    const lastTurn = [...document.querySelectorAll('model-response')].at(-1);
    const card = lastTurn?.querySelector('immersive-entry-chip gem-processing-card.completed');
    if (adapter.id === 'gemini' && card) {
      const panelForCard = () => [...document.querySelectorAll('deep-research-immersive-panel')].find(panel =>
        panel.querySelector('h2.title-text')?.textContent?.trim() === card.querySelector('.card-title')?.textContent?.trim() &&
        panel.querySelector('.markdown h1, .markdown h2'));
      if (!panelForCard()) openCompletedResearchReport(card);
      if (await waitForCondition(panelForCard, 4000)) {
        await waitForCondition(() => panelForCard()?.querySelector('.used-sources a[href]'), 3500);
      }
    }
    const deepReport = extractDeepResearchReport(domToMarkdown, lastTurn)?.text || '';
    const messages = deduped.map(({ role, text }) => ({
      role,
      text:
        role === 'user'
          ? text.replace(/^(?:你说[：:\s]*|You said[：:\s]*|You(?:\n+|\s+|(?=[\u4e00-\u9fa5])))/i, '').trim()
          : text,
    }));
    if (deepReport) {
      const lastAssistantIdx = [...messages].reverse().findIndex((m) => m.role === 'assistant');
      if (lastAssistantIdx < 0) {
        messages.push({ role: 'assistant', text: deepReport });
      } else {
        const idx = messages.length - 1 - lastAssistantIdx;
        if (card || deepReport.length > messages[idx].text.length + 120) {
          messages[idx] = { role: 'assistant', text: deepReport };
        }
      }
    }
    return messages;
  };

  const onMessage = (msg, sender, sendResponse) => {
    const { op, params = {} } = msg || {};
    if (!op || sender.id !== chrome.runtime.id) return false;
    (async () => {
      try {
        switch (op) {
          case 'copilotConversation':
            return sendResponse({ ok: true, data: await globalThis.aexusCopilotConversation(params) });
          case 'inspectPage':
            return sendResponse({ ok: true, data: inspectPage(params.adapter) });
          case 'responseSnapshot':
            cancelResponseWait?.();
            return sendResponse({ ok: true, data: responseSnapshot(params.adapter, domToMarkdown, undefined, params) });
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
            const snap = responseSnapshot(adapter, domToMarkdown, undefined, { deepResearchEnabled: true, imageGenerationEnabled: true, autoConfirmResearch: false });
            const researchControls = visibleControls.filter(button =>
              /研究|research|report|计划|plan/i.test((button.getAttribute('aria-label') || button.innerText || '').trim()) &&
              !button.closest('nav,[role="navigation"],form'));
            const turn = [...document.querySelectorAll('model-response, [data-turn="assistant"]')].at(-1);
            const researchLayout = {
              turn: turn ? [...new Set([turn,...turn.querySelectorAll('*')].map(el=>el.tagName.toLowerCase()))].slice(0,90) : [],
              panels: [...document.querySelectorAll('iframe,[role="complementary"],[role="dialog"],[aria-label*="研究"],[data-test-id*="research"]')]
                .filter(el=>isVisible(el) && !el.closest('nav,[role="navigation"]')).slice(-18).map(el=>({
                  tag:el.tagName, label:(el.getAttribute('aria-label') || el.title || '').slice(0,70),
                  testId:el.getAttribute('data-test-id') || el.getAttribute('data-testid'),
                  cls:String(el.className).slice(0,120), parent:el.parentElement?.tagName,
                  ...(el.tagName==='IFRAME' ? { origin:new URL(el.src || location.href,location.href).origin, readable:!!el.contentDocument } : {}),
                })),
            };
            const generatedImages = [...(turn?.querySelectorAll('generated-image img, single-image img') || [])].map(img => {
              const src = img.currentSrc || img.src || '';
              return { width: img.naturalWidth, height: img.naturalHeight, complete: img.complete,
                sourceType: src.split(':',1)[0], origin: /^(?:https?:|blob:)/.test(src) ? new URL(src).origin : '',
                mediaRead: globalThis.aexusRelayMediaState?.(img),
                serializedLength: domToMarkdown(img).length,
                visible: isVisible(img), accessibilityHidden: !!img.closest('[aria-hidden="true"]') };
            });
            const msgSkip = 'article, model-response, user-query, [data-message-author-role], .markdown, .prose, nav, aside, [role="navigation"]';
            const describeControl = (button) => ({
              label: (button.getAttribute('aria-label') || '').trim().slice(0, 60),
              text: (extractVisibleTextLines(button)[0] || '').trim().slice(0, 48),
              testId: button.getAttribute('data-testid') || button.getAttribute('data-test-id') || null,
              haspopup: button.getAttribute('aria-haspopup') || null,
              cls: String(button.className || '').slice(0, 50),
            });
            const headerControls = visibleControls
              .filter(b => !b.closest(msgSkip) && (b.closest('header, #page-header') || b.matches('[data-testid*="model"], [data-test-id*="mode"], bard-mode-switcher button')))
              .slice(0, 12)
              .map(describeControl);
            const composerRoot = composer?.el?.closest('form') || composer?.el?.closest('input-container, [class*="input-area"], [class*="composer"], footer');
            const composerControls = (composerRoot ? [...composerRoot.querySelectorAll('button,[role="button"]')].filter(isVisible) : [])
              .filter(b => !b.closest(msgSkip))
              .slice(0, 18)
              .map(describeControl);
            return sendResponse({ ok: true, data: {
              hasWarmTab: true,
              hasComposer: Boolean(composer?.el),
              hasDraft: Boolean(composer?.el && readInputText(composer.el)),
              userMessageCount: new Set(messages).size,
              replyCount: snap.count,
              matchedResponseSelector: snap.matchedSelector || null,
              lastReplyLen: (snap.lastText || '').length,
              generating: snap.isGenerating,
              researchLayout, generatedImages, livePhase:snap.livePhase, researchActive: snap.researchActive, awaitingResearchInput: snap.awaitingResearchInput,
              researchControls: researchControls.map(button => ({label:(button.getAttribute('aria-label') || button.innerText).trim(),
                disabled:button.disabled || button.getAttribute('aria-disabled')==='true',inTurn:!!button.closest('article,model-response,[data-turn="assistant"]')})),
              approvalControls: [...new Set(visibleControls.map(button => (button.getAttribute('aria-label') || button.innerText || '').trim()).filter(label => knownApproval.test(label)))],
              appMenuControls: visibleControls.filter(button => /^(?:plugins|apps|more|add files and more|插件|应用|更多|添加文件等内容)$/i.test((button.getAttribute('aria-label') || button.innerText || '').trim()) || button.getAttribute('data-testid') === 'composer-plus-btn')
                .slice(0, 6).map(button => ({ label: (button.getAttribute('aria-label') || button.innerText || '').trim(), testId: button.getAttribute('data-testid'), expanded: button.getAttribute('aria-expanded'), inComposer: Boolean(button.closest('form,input-container,rich-textarea')) })),
              sendControls: visibleControls.filter(button => /^(?:send(?: message| prompt)?|submit|发送(?:消息|提示)?|提交)$/i.test((button.getAttribute('aria-label') || button.innerText || '').trim()) || button.closest('.send-button-container'))
                .slice(0, 6).map(button => ({ label: (button.getAttribute('aria-label') || button.innerText || '').trim(), disabled: Boolean(button.disabled) || button.getAttribute('aria-disabled') === 'true' })),
              headerControls,
              composerControls,
              lastToolMenuLabels: Array.isArray(window.__aexusLastToolMenuLabels) ? window.__aexusLastToolMenuLabels : [],
              lastModelMenuLabels: Array.isArray(window.__aexusLastModelMenuLabels) ? window.__aexusLastModelMenuLabels : [],
              lastEffortState: window.__aexusLastEfforts || null,
              lastEffortDebug: Array.isArray(window.__aexusLastEffortDebug) ? window.__aexusLastEffortDebug : [],
              ...(typeof match === 'string' ? { draftMatches: Boolean(composer?.el && readInputText(composer.el).includes(match)),
                anyUserMessageMatches: messages.some(el => (el.innerText || '').includes(match)),
                lastReplyMatches: (snap.lastText || '').includes(match) } : {}),
            } });
          }
          case 'stopGenerating':
            return sendResponse({ ok: true, data: stopGenerating(params.adapter) });
          case 'confirmResearch':
            return sendResponse({ ok: true, data: confirmResearch(params) });
          case 'injectAndSubmit':
            return sendResponse({ ok: true, data: await injectAndSubmit(params) });
          case 'extractMeta':
            return sendResponse({ ok: true, data: await extractMeta(params.adapter, params) });
          case 'readModels':
            return sendResponse({ ok: true, data: await readModels(params.adapter) });
          case 'switchModel':
            return sendResponse({ ok: true, data: await switchModel(params) });
          case 'readEfforts':
            return sendResponse({ ok: true, data: await readEfforts(params) });
          case 'switchEffort':
            return sendResponse({ ok: true, data: await switchEffort(params) });
          case 'toggleTool':
            return sendResponse({ ok: true, data: await toggleTool(params) });
          case 'clickConversation':
            return sendResponse({ ok: true, data: clickConversation(params) });
          case 'extractHistory':
            await globalThis.aexusRelayPrepareMedia?.(document);
            return sendResponse({ ok: true, data: await extractHistory(params.adapter, params.expectLatestImage) });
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
  };
  window.__AEXUS_CHATS_CONTENT_LISTENER__ = onMessage;
  chrome.runtime.onMessage.addListener(onMessage);
})();
