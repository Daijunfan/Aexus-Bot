// Operate the native picker through the same editable element and visible options a user uses.
globalThis.aexusNativeComposer = (() => {
  const itemSelector = '[role="option"],[role="menuitem"],[role="menuitemradio"],[cmdk-item],button.mat-mdc-menu-item';
  const panelSelector = '[role="listbox"],[role="menu"],[cmdk-list],[data-radix-popper-content-wrapper],.cdk-overlay-pane,[role="dialog"][aria-label*="Plugins" i],[role="dialog"][aria-label*="Apps" i]';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const clean = value => String(value || '').replace(/[\u200B\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' &&
    !el.closest('[hidden],[inert],[aria-hidden="true"]');
  const enabled = el => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  const text = el => clean(el.isContentEditable ? el.innerText || el.textContent : el.value);
  const scope = el => el.closest('form,rich-textarea,input-container,[data-testid="composer"]') || el.parentElement;
  const labelOf = el => {
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label')).split(', ')[0];
    const line = (el.innerText || '').split('\n').map(clean).filter(Boolean);
    if (line.length > 1 && !el.querySelector('mat-icon')) return line[0];
    const copy = el.cloneNode(true);
    for (const decoration of copy.querySelectorAll('svg,mat-icon,kbd,[aria-hidden="true"],[role="img"]')) decoration.remove();
    return clean(copy.textContent);
  };
  const itemKey = choice => JSON.stringify([choice.label, choice.kind, choice.origin]);
  const assertPage = url => { if (location.href !== url) throw Error('The native composer changed conversations.'); };

  const setCaret = (el, all = false) => {
    el.focus();
    if (!el.isContentEditable) {
      if (all) el.select();
      else el.setSelectionRange(el.value.length, el.value.length);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(all ? el : el.lastElementChild?.tagName === 'P' ? el.lastElementChild : el);
    if (!all) range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const insert = (el, value, notify = false) => {
    setCaret(el);
    document.execCommand('insertText', false, value);
    if (notify) el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key: value.at(-1), bubbles: true }));
  };

  async function appendPrompt(el, prompt) {
    setCaret(el);
    const before = text(el);
    const data = new DataTransfer();
    data.setData('text/plain', ` ${prompt}`);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    const applied = await awaitChange(() => text(el) !== before && text(el).includes(clean(prompt).slice(0, 28)), 220);
    if (!applied && text(el) === before) insert(el, ` ${prompt}`, true);
  }

  const closeMenu = el => {
    const focused = document.activeElement;
    if (focused && focused !== el) focused.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  };

  const cancel = el => {
    closeMenu(el);
    setCaret(el, true);
    document.execCommand('delete', false);
  };

  const options = () => [...document.querySelectorAll(itemSelector + ',' + panelSelector.split(',').map(s => s + ' button').join(','))]
    .filter(enabled);

  function awaitChange(check, timeout = 650) {
    const first = check();
    if (first) return Promise.resolve(first);
    return new Promise(resolve => {
      const finish = value => { observer.disconnect(); clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => finish(null), timeout);
      const observer = new MutationObserver(() => { const value = check(); if (value) finish(value); });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    });
  }

  function describe(el, trigger, query) {
    const label = labelOf(el);
    if (!label || label.length > 100 || /^(?:close|back|settings|manage|browse(?: skills| apps)?|关闭|返回|设置|管理|浏览技能)$/i.test(label)) return;
    const group = el.closest('[role="group"],[cmdk-group],mat-menu,ul,[role="listbox"],[role="menu"]');
    const heading = group?.querySelector('[cmdk-group-heading],[role="heading"],h2,h3,h4') || group?.previousElementSibling;
    const section = [group?.getAttribute('aria-label'), heading?.textContent,
      el.getAttribute('data-testid'), el.querySelector('mat-icon')?.textContent].filter(Boolean).join(' ');
    const kind = /skill|技能/i.test(section) ? 'skill' : /\bapps?\b|connector|plugins?|应用|插件/i.test(section) ? 'app' : 'tool';
    return { label, kind, trigger, query };
  }

  async function discover(el, trigger, query, url) {
    const previous = new Set(options());
    setCaret(el);
    const stroke = { key: trigger, code: trigger === '@' ? 'Digit2' : 'Slash', shiftKey: trigger === '@', bubbles: true, cancelable: true };
    const afterKeydown = el.dispatchEvent(new KeyboardEvent('keydown', stroke));
    const afterKeypress = afterKeydown && el.dispatchEvent(new KeyboardEvent('keypress', stroke));
    if (afterKeypress) insert(el, trigger);
    // Gemini and ChatGPT may open the panel on the trigger before accepting its search text.
    if (query) {
      await awaitChange(() => options().some(option => !previous.has(option)), 240);
      insert(el, query);
    }
    const matches = await awaitChange(() => {
      const linked = (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '').split(/\s+/).filter(Boolean);
      const results = options().filter(option => !previous.has(option) || linked.some(id => document.getElementById(id)?.contains(option)))
        .flatMap(option => {
          const item = describe(option, trigger, query);
          return item ? [{ item, option }] : [];
        });
      const filtered = query ? results.filter(({ item }) => item.label.toLowerCase().includes(query.toLowerCase())) : results;
      return filtered.length ? filtered : null;
    });
    assertPage(url);
    return matches || [];
  }

  async function appMenu(el, query, url) {
    const appTitle = /^(?:(?:browse|choose|use) )?(?:plugins?|apps?|connected apps?|插件|应用|已连接的应用)$/i;
    const direct = [...scope(el).querySelectorAll('button[aria-haspopup],button[aria-expanded],[role="button"][aria-expanded]')]
      .filter(button => enabled(button) && appTitle.test(labelOf(button)));
    const triggers = direct.length ? direct : [...document.querySelectorAll('button[data-testid="composer-plus-btn"],button[aria-label*="Add files" i],button[aria-label="添加文件等内容"]')].filter(enabled);
    if (triggers.length !== 1) return [];
    const trigger = triggers[0];
    const previous = new Set(options());
    const fromPopup = () => {
      const id = trigger.getAttribute('aria-controls');
      const popup = id && document.getElementById(id);
      return popup && visible(popup) ? [...popup.querySelectorAll('button,[role="option"],[role="menuitem"],[cmdk-item]')].filter(enabled) : [];
    };
    const opened = () => {
      const found = [...new Set([...options().filter(item => !previous.has(item)), ...fromPopup()])];
      return found.length ? found : null;
    };
    trigger.focus();
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, button: 0, pointerType: 'mouse' }));
    let rows = await awaitChange(opened, 220);
    if (!rows && trigger.getAttribute('aria-expanded') !== 'true') {
      trigger.click();
      rows = await awaitChange(opened, 350);
    }
    let enteredApps = direct.length === 1;
    for (let step = 0; rows && step < 2; step++) {
      assertPage(url);
      const appSection = rows.find(item => appTitle.test(labelOf(item)));
      const sub = appSection || rows.find(item => /^(?:more(?: options)?|更多(?:选项)?)$/i.test(labelOf(item)));
      if (!sub) break;
      enteredApps ||= Boolean(appSection);
      const existing = new Set(rows);
      sub.focus();
      sub.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }));
      if (sub.getAttribute('aria-expanded') !== 'true') sub.click();
      rows = await awaitChange(() => {
        const found = options().filter(item => !previous.has(item) && !existing.has(item));
        return found.length ? found : null;
      }) || rows;
    }
    assertPage(url);
    const value = query.toLowerCase();
    return (rows || []).flatMap(option => {
      const item = describe(option, '@', query);
      if (!item || !item.label.toLowerCase().includes(value) || !enteredApps && item.kind !== 'app' && !query || /^(?:manage|browse|install|explore)(?:\s|$)/i.test(item.label)) return [];
      return [{ item: { ...item, kind: 'app', origin: 'apps-menu' }, option }];
    });
  }

  function selected(el, label) {
    const key = clean(label).toLowerCase();
    const selectionSelector = '[contenteditable="false"],[data-mention],[data-type*="mention"],[aria-pressed="true"],[data-state="on"],[data-testid*="chip"],[class*="chip"]';
    return [...scope(el).querySelectorAll(selectionSelector)].filter(visible).find(node => {
      if (node.closest(itemSelector + ',' + panelSelector)) return false;
      const value = labelOf(node).toLowerCase().replace(/^@/, '');
      return value === key;
    });
  }

  return {
    async query({ adapter, trigger, query, expectedPageUrl }) {
      assertPage(expectedPageUrl);
      const el = adapter.inputSelectors.flatMap(selector => [...document.querySelectorAll(selector)]).find(visible);
      if (!el || text(el)) throw Error('Chrome composer is unavailable or already contains a draft.');
      try {
        let matches = await discover(el, trigger, query, expectedPageUrl);
        if (!matches.length && trigger === '@' && location.hostname === 'chatgpt.com') {
          if (text(el)) cancel(el);
          if (!text(el)) matches = await appMenu(el, query, expectedPageUrl);
        }
        const candidates = [...new Map(matches.map(({ item }) => [itemKey(item), item])).values()];
        return candidates.slice(0, 60);
      } finally {
        if (location.href === expectedPageUrl) {
          if (text(el)) cancel(el);
          else closeMenu(el);
        }
      }
    },

    async apply({ el, selections, expectedPageUrl, prompt }) {
      assertPage(expectedPageUrl);
      if (text(el)) throw Error('Chrome already contains a draft in this conversation.');
      for (const choice of selections) {
        const matches = choice.origin === 'apps-menu'
          ? await appMenu(el, choice.query, expectedPageUrl)
          : await discover(el, choice.trigger, choice.query, expectedPageUrl);
        const exact = matches.filter(({ item }) => itemKey(item) === itemKey(choice));
        if (exact.length !== 1) throw Error(`The native picker could not find ${choice.label}. Select it again.`);
        exact[0].option.click();
        await sleep(150);
        assertPage(expectedPageUrl);
        if (!selected(el, choice.label)) throw Error(`Chrome did not confirm the selection of ${choice.label}.`);
      }
      if (prompt) await appendPrompt(el, prompt);
      if (selections.some(choice => !selected(el, choice.label))) throw Error('Chrome removed a selected tool from the message.');
    },

    confirm(el, selections) {
      return selections.map(choice => {
        if (!selected(el, choice.label)) throw Error(`Chrome did not find the native selection for ${choice.label} before sending.`);
        return choice.label;
      });
    },
  };
})();
