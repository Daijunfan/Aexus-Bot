// Relay only what the signed-in provider's webpage exposes in its UI.
(() => {
  if (globalThis.__AEXUS_NATIVE_BOT_RELAY__) return;
  globalThis.__AEXUS_NATIVE_BOT_RELAY__ = true;

  const normalized = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const visible = (element) => element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== 'hidden' && !element.closest('[hidden],[inert]');
  const labelOf = (element) => normalized(element.getAttribute('aria-label') || element.innerText);
  const allVisible = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const navLabel = (provider) => provider === 'dots' ? /^(?:dots?|小助手)$/i : /^(?:bots?|grok bots?|机器人)$/i;
  const botRoute = (provider, pathname) => provider === 'dots'
    ? /^\/dots(?:\/|$)/.test(pathname) && !/^\/dots\/(?:home|settings|new|setup)(?:\/|$)/i.test(pathname)
    : /^(?:\/chat)?\/(?:bots?|grok-bots?)(?:\/|$)/.test(pathname);

  function sameSite(value) {
    const url = new URL(value, location.href);
    return url.origin === location.origin && url.protocol === 'https:' && !url.username && !url.password ? url : null;
  }

  function directorySections(provider) {
    const pattern = navLabel(provider);
    const named = allVisible(document, 'section[aria-label],nav[aria-label],[role="group"][aria-label],[role="tree"][aria-label]');
    const headings = allVisible(document, 'nav h2, nav h3, aside h2, aside h3, [role="navigation"] [role="heading"]');
    return [...new Set([
      ...named.filter((item) => pattern.test(labelOf(item))),
      ...headings.filter((item) => pattern.test(labelOf(item))).map((item) => item.closest('section,[role="group"]') || item.parentElement),
    ].filter(Boolean))];
  }

  function itemId(element, url) {
    return element.getAttribute('data-bot-id') || element.getAttribute('data-dot-id') ||
      element.getAttribute('data-agent-id') || (url.pathname.split('/').filter(Boolean).at(-1) || '');
  }

  function revealDirectory(provider) {
    const pattern = navLabel(provider);
    const controls = allVisible(document, 'button,[role="tab"],[role="button"]')
      .filter((button) => pattern.test(labelOf(button)) && !button.disabled &&
        button.getAttribute('aria-selected') !== 'true' && button.getAttribute('aria-expanded') !== 'true');
    if (controls.length !== 1) return false;
    controls[0].click();
    return true;
  }

  function directory(provider, revealed) {
    const pattern = navLabel(provider);
    const sections = directorySections(provider);
    const entries = new Map();
    for (const element of allVisible(document, 'a[href]')) {
      const url = sameSite(element.href);
      if (url?.hash || /^skip to content$|^跳到内容$/i.test(labelOf(element))) continue;
      if (!url || !botRoute(provider,url.pathname) && !sections.some((section) => section.contains(element))) continue;
      const count = url.pathname.split('/').filter(Boolean).length;
      if (count < 2 || /\b(?:share|settings|manage|new|setup|onboarding)\b/i.test(url.pathname)) continue;
      const id = itemId(element, url), name = labelOf(element);
      if (!id || !name || pattern.test(name) || entries.has(id)) continue;
      const isGroup = provider === 'grok' && /\b(?:group|room)\b/i.test(element.getAttribute('data-kind') || '');
      entries.set(id, { nativeId: id, messagingId: element.getAttribute('data-conversation-id') || id,
        name: name.slice(0, 120), kind: isGroup ? 'group' : 'private', url: url.href });
    }
    if (revealed && entries.size === 0 && botRoute(provider, location.pathname) &&
        location.pathname.split('/').filter(Boolean).length > 1 && composer().input) {
      const title = allVisible(document, 'main h1, main header h2')[0];
      const token = location.pathname.split('/').filter(Boolean).at(-1);
      if (title && token && !pattern.test(labelOf(title))) {
        entries.set(token,{nativeId:token,messagingId:token,name:labelOf(title).slice(0,120),kind:'private',url:location.href});
      }
    }
    return [...entries.values()];
  }

  function composer() {
    const scope = document.querySelector('main,[role="main"]');
    if (!scope) return {};
    const inputs = allVisible(scope, '#prompt-textarea, textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"].ProseMirror, [contenteditable="true"][data-placeholder]')
      .filter((input) => !input.closest('[role="dialog"]'));
    if (inputs.length !== 1) return {};
    const input = inputs[0];
    const label = /^(?:send(?: message| prompt)?|发送(?:消息)?)$/i;
    const scopeOfInput = input.closest('form') || scope;
    const sendIds = ['send-button','composer-submit-button'];
    const candidates = allVisible(scopeOfInput, 'button')
      .filter((button) => label.test(labelOf(button)) || sendIds.includes(button.getAttribute('data-testid')) || sendIds.includes(button.id));
    return { input, send: candidates.length === 1 ? candidates[0] : undefined, scope };
  }

  const messageSelector = '[data-message-author-role],[data-message-role],[data-author-role],[data-testid="user-message"],[data-testid="assistant-message"],[data-turn="user"],[data-turn="assistant"]';
  function roleOf(row) {
    const value = row.getAttribute('data-message-author-role') || row.getAttribute('data-message-role') ||
      row.getAttribute('data-author-role') || row.getAttribute('data-turn') || row.getAttribute('data-testid')?.replace(/-message$/, '');
    return value === 'assistant' || value === 'bot' ? 'assistant' : value === 'user' ? 'user' : null;
  }

  function rows(recent) {
    const scope = document.querySelector('main,[role="main"]');
    if (!scope) return [];
    const messages = new Map();
    const dotLayout = location.pathname.startsWith('/dots/') && scope.querySelector('article[data-message-id][data-dot-message]');
    for (const row of allVisible(scope, dotLayout ? 'article[data-message-id]' : messageSelector)) {
      const role = dotLayout ? (row.hasAttribute('data-dot-message') ? 'assistant' : 'user') : roleOf(row);
      const identity = row.closest('[data-message-id],[data-turn-id],[id^="message-"]');
      const id = identity?.getAttribute('data-message-id') || identity?.getAttribute('data-turn-id') || identity?.id;
      if (role && id && !messages.has(id)) messages.set(id, {row, role});
    }
    const selected = [...messages];
    return (recent ? selected.slice(-recent) : selected).map(([id, {row, role}]) => {
      // Dot uses data-markdown-copy on both the footer and nested elements, such as inline code.
      const content = dotLayout ? row : row.querySelector('[data-message-content],.markdown,.prose') || row;
      const files = allVisible(content, 'a[download],a[data-attachment-id]').flatMap((anchor) => {
        if (dotLayout && anchor.closest('[data-message-timestamp]')) return [];
        const url = sameSite(anchor.href);
        const name = normalized(anchor.download || labelOf(anchor));
        return url && name ? [{ id: anchor.getAttribute('data-attachment-id') || url.href, url: url.href, name }] : [];
      });
      const contentCopy = content.cloneNode(true);
      if (dotLayout) {
        for (const metadata of contentCopy.querySelectorAll('[data-message-timestamp],[hidden],[aria-hidden="true"],.sr-only,.visually-hidden')) metadata.remove();
      }
      for (const controls of contentCopy.querySelectorAll('button,nav,[role="toolbar"],time,a[download],a[data-attachment-id]')) controls.remove();
      let text;
      if (dotLayout && role === 'assistant') {
        text = globalThis.aexusRelayMarkdown(contentCopy);
      } else {
        for (const block of contentCopy.querySelectorAll('p,li,pre,blockquote,br')) block.after('\n');
        text = (contentCopy.textContent || '').trim();
      }
      const time = row.querySelector('time[datetime]')?.getAttribute('datetime') || (dotLayout && row.querySelector('[data-message-timestamp]')?.getAttribute('data-message-timestamp'));
      const stamp = time && /^\d{13}$/.test(time) ? Number(time) : time ? Date.parse(time) : undefined;
      return { id, role, text, files, createdAt: Number.isFinite(stamp) ? stamp : undefined };
    });
  }

  function requireBotConversation(provider, confirmedLink) {
    const route = botRoute(provider, location.pathname) && location.pathname.split('/').filter(Boolean).length > 1;
    const sameDirectoryItem = directorySections(provider).some((section) =>
      allVisible(section, 'a[href]').some((element) => element.href === location.href),
    );
    // Some official Bot links use the same route family as ordinary chats.
    // Only an administrator's explicit exact-link association can opt into such a URL.
    const explicitlyLinkedConversation = confirmedLink === true && /^\/(?:chat|c|gg)\/[a-z0-9-]{8,}\/?$/i.test(location.pathname);
    if (!route && !sameDirectoryItem && !explicitlyLinkedConversation) throw Error('Chrome could not verify that this is the selected Dot or Grok Bot conversation.');
    const { input, scope } = composer();
    if (!scope || !input && !rows().length) throw Error('The official Bot conversation is not available in this Chrome profile.');
    return scope;
  }

  function inspect(provider, match) {
    const scope = composer();
    const pattern = /^(?:bots?|dots?|new bot|create bot|settings|send(?: message| prompt)?|stop(?: generating)?|发送(?:消息)?|停止(?:生成)?|机器人|小助手)$/i;
    const route = (path) => path.split('/').map((segment) => /^[a-f0-9-]{12,}$/i.test(segment) ? ':id' : segment).join('/');
    const articles = allVisible(document, 'main article[data-message-id]');
    return {
      route: route(location.pathname),
      hasComposer: !!scope.input, hasSend: !!scope.send,
      directorySections: directorySections(provider).length,
      links: [...new Set(allVisible(document, 'a[href]').map((link) => sameSite(link.href)).filter(Boolean).map((url) => route(url.pathname)))].slice(0, 35),
      controls: allVisible(document, 'button,[role="button"],[role="tab"]').flatMap(button => {
        const label = labelOf(button);
        return pattern.test(label) ? [{label,role:button.getAttribute('role') || button.tagName.toLowerCase(),
          expanded:button.getAttribute('aria-expanded'),selected:button.getAttribute('aria-selected')}] : [];
      }).slice(0,20),
      messageRows: rows().map((row) => row.role),
      ...(match ? { matchingArticles: articles.filter(item => item.innerText.includes(match)).length } : {}),
      messageLayout: articles.slice(-5).map(item => ({
        attributes: item.getAttributeNames().filter(name => name.startsWith('data-') && name !== 'data-message-id')
          .map(name => [name, /^(?:role|user|author|sender|direction|align|kind|type|turn)/i.test(name.slice(5)) && /^[a-z_-]{1,24}$/i.test(item.getAttribute(name)) ? item.getAttribute(name) : true]),
        children: [...item.children].slice(0, 4).map(child => ({
          attributes: child.getAttributeNames().filter(name => name.startsWith('data-') || name === 'role'),
          alignment: [...child.classList].filter(value => /^(?:justify-|items-|self-|m[lr]-auto|group(?:\/.*)?$)/.test(value)),
        })),
      })),
    };
  }

  async function readAttachment(id, fileId, offset, length) {
    const file = rows().find((row) => row.id === id)?.files.find((item) => item.id === fileId);
    if (!file) throw Error('This attachment is not available as a download link in the official Chrome conversation.');
    const response = await fetch(file.url, { credentials: 'same-origin', redirect: 'error', headers: { Range: `bytes=${offset}-${offset+length-1}` } });
    if (![200,206].includes(response.status)) throw Error('Chrome could not read this attachment.');
    const bytes = Number(response.headers.get('Content-Length'));
    const range = /^bytes\s+(\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') || '');
    if (response.status === 206 && (!range || Number(range[1]) !== offset || Number(range[2]) >= offset + length)) throw Error('The webpage returned an unexpected attachment range.');
    if (!range && (!bytes || bytes > 20 * 1024 * 1024)) throw Error('Download this attachment from the official Chrome conversation.');
    const data = new Uint8Array(await response.arrayBuffer());
    const part = range ? data : data.slice(offset, offset + length);
    let binary = '';
    for (let index = 0; index < part.length; index += 0x8000) binary += String.fromCharCode(...part.subarray(index, index + 0x8000));
    return { data: btoa(binary), totalSize: range ? Number(range[3]) : data.length,
      mimeType: response.headers.get('Content-Type') || undefined, name: file.name };
  }

  async function run(provider, operation, args) {
    if (operation === 'inspect') return inspect(provider, args.match);
    if (operation === 'directory') return directory(provider, args.revealed === true);
    if (operation === 'revealDirectory') return revealDirectory(provider);
    const scope = requireBotConversation(provider, args.confirmedLink);
    const stopButtons = () => allVisible(scope,'button').filter((button) =>
      (button.getAttribute('data-testid') === 'stop-button' || /^(?:stop(?: generating| response| streaming)?|停止(?:生成|回答)?)$/i.test(labelOf(button))) &&
      !button.disabled && button.getAttribute('aria-disabled') !== 'true');
    if (operation === 'surface') return { ready:true, canStop:stopButtons().length === 1 };
    if (operation === 'history') return args.live === true ? { rows:rows(12), generating:stopButtons().length > 0 } : rows();
    if (operation === 'composerTarget') {
      const { input } = composer();
      if (!input) throw Error('The official Bot composer is unavailable.');
      input.setAttribute('data-aexus-bot-input', '');
      return { selector: '[data-aexus-bot-input]' };
    }
    if (operation === 'prepareSend') {
      const { input, send } = composer();
      if (!input || !send) throw Error('The official Chrome page has no verified Bot send control.');
      if (normalized(input.value || input.innerText)) throw Error('The Chrome conversation already contains a draft.');
      input.setAttribute('data-aexus-bot-input', '');
      send.setAttribute('data-aexus-bot-send', '');
      return { before: rows().filter((row) => row.role === 'user').map((row) => row.id) };
    }
    if (operation === 'findSent') {
      const before = new Set(args.before);
      const row = rows().find((row) => row.role === 'user' && !before.has(row.id) &&
        normalized(row.text) === normalized(args.text) && (!args.hasFiles || row.files.length));
      return row ? { id:row.id, accepted:true } : null;
    }
    if (operation === 'attachment') return readAttachment(args.messageId,args.fileId,args.offset,args.length);
    if (operation === 'stop') {
      const buttons = stopButtons();
      if (buttons.length !== 1) throw Error('The official Chrome conversation has no verified stop control.');
      buttons[0].click();
      return { ok:true };
    }
    throw Error('This Bot operation is unavailable on the verified Chrome webpage.');
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (!message?.botOperation || sender.id !== chrome.runtime.id) return;
    const host = message.provider === 'dots' ? 'chatgpt.com' : message.provider === 'grok' ? 'grok.com' : '';
    if (!host || location.origin !== 'https://' + host || message.url !== location.href) {
      respond({ ok:false,error:'The official Bot page changed.' });
      return;
    }
    void run(message.provider, message.botOperation, message.args || {}).then(
      (data) => respond({ ok:true,data }),
      (error) => respond({ ok:false,error:String(error.message || error) }),
    );
    return true;
  });
})();
