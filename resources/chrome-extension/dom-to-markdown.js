/* Serialize the visible message body selected by each provider adapter. */
(() => {
  if (globalThis.aexusRelayMarkdown) return;

  const KNOWN_LANG_RE =
    /^(js|javascript|ts|typescript|jsx|tsx|py|python|bash|sh|zsh|shell|json|yaml|yml|html|xml|css|scss|less|sql|swift|go|golang|rust|rs|java|kt|kotlin|c|cpp|c\+\+|cs|csharp|php|ruby|rb|r|dart|lua|markdown|md|diff|toml|ini|dockerfile|graphql|plaintext|text|txt)$/i;

  const domToMarkdown = (root) => {
    if (!root) return '';
    const skipTags = new Set(['SCRIPT', 'STYLE', 'SVG', 'NOSCRIPT', 'TEMPLATE', 'MS-THOUGHT-CHUNK']);
    const isActionButton = (el) => {
      if (el.tagName === 'BUTTON' || el.getAttribute?.('role') === 'button') return true;
      const cls = String(el.className || '');
      if (/sr-only|visually-hidden/i.test(cls)) return true;
      return false;
    };
    const extractCodeLang = (pre) => {
      const code = pre.querySelector('code');
      const cls = String(code?.className || pre.className || '');
      const m = cls.match(/(?:language-|lang-)([a-zA-Z0-9_+#-]+)/);
      if (m && m[1]) return m[1].toLowerCase();
      const attrLang =
        pre.getAttribute('data-language') ||
        code?.getAttribute('data-language') ||
        pre.parentElement?.getAttribute('data-language') ||
        '';
      if (attrLang && KNOWN_LANG_RE.test(attrLang.trim())) return attrLang.trim().toLowerCase();
      const header = pre.previousElementSibling || pre.parentElement?.firstElementChild;
      if (header && header !== pre && !header.contains(pre)) {
        const ht = (header.textContent || '').trim().split(/\s+/)[0] || '';
        if (ht && KNOWN_LANG_RE.test(ht)) return ht.toLowerCase();
      }
      const firstChild = pre.firstElementChild;
      if (firstChild && firstChild.tagName !== 'CODE' && !firstChild.contains(code)) {
        const ht = (firstChild.textContent || '').trim().split(/\s+/)[0] || '';
        if (ht && KNOWN_LANG_RE.test(ht)) return ht.toLowerCase();
      }
      return '';
    };
    const extractCleanCode = (pre) => {
      const codeEl = pre.querySelector('code') || pre;
      const clone = codeEl.cloneNode(true);
      try {
        clone
          .querySelectorAll(
            'button, [role="button"], .cm-gutters, .line-numbers, .hljs-ln-numbers, [class*="gutter"], [class*="line-number"], [class*="linenumber"], [class*="line-num"], [class*="lineNum"], [aria-hidden="true"]'
          )
          .forEach((n) => n.remove());
      } catch {}
      let raw = (clone.textContent || '').replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
      const lines = raw.split('\n');
      if (lines.length >= 2 && lines[0].trim() === '1') {
        const stripped = [];
        let expected = 1;
        let matchedNums = 0;
        for (const l of lines) {
          if (l.trim() === String(expected)) {
            expected++;
            matchedNums++;
            continue;
          }
          stripped.push(l);
        }
        if (matchedNums >= 2) {
          raw = stripped.join('\n').replace(/^\n+|\n+$/g, '');
        }
      }
      return raw;
    };

    const walk = (node, listDepth = 0) => {
      if (!node) return '';
      if (node.nodeType === 3) return node.nodeValue || '';
      if (node.nodeType !== 1) return '';
      const tag = node.tagName;
      if (skipTags.has(tag) || isActionButton(node)) return '';
      if (tag === 'BR') return '\n';
      if (tag === 'HR') return '\n\n---\n\n';
      if (tag === 'PRE') {
        const lang = extractCodeLang(node);
        const rawCode = extractCleanCode(node);
        return '\n\n```' + lang + '\n' + rawCode + '\n```\n\n';
      }
      if (tag === 'CODE') {
        const txt = (node.textContent || '').trim();
        return txt ? '`' + txt.replace(/`/g, '\\`') + '`' : '';
      }
      if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        const label = Array.from(node.childNodes).map((c) => walk(c, listDepth)).join('').trim();
        if (!label) return '';
        if (!href || href.startsWith('javascript:') || href.startsWith('#')) return label;
        if (/^\[?(?:post|web|cite):\d+\]?$/i.test(label)) return '';
        return `[${label}](${href})`;
      }
      if (tag === 'STRONG' || tag === 'B') {
        const inner = Array.from(node.childNodes).map((c) => walk(c, listDepth)).join('').trim();
        return inner ? `**${inner}**` : '';
      }
      if (tag === 'EM' || tag === 'I') {
        const inner = Array.from(node.childNodes).map((c) => walk(c, listDepth)).join('').trim();
        return inner ? `*${inner}*` : '';
      }
      if (/^H[1-6]$/.test(tag)) {
        const level = Math.min(4, Number(tag[1]) || 2);
        const inner = Array.from(node.childNodes).map((c) => walk(c, listDepth)).join('').trim();
        return inner ? `\n\n${'#'.repeat(level)} ${inner}\n\n` : '';
      }
      if (tag === 'BLOCKQUOTE') {
        const inner = Array.from(node.childNodes).map((c) => walk(c, listDepth)).join('').trim();
        if (!inner) return '';
        return '\n\n' + inner.split('\n').map((l) => `> ${l}`).join('\n') + '\n\n';
      }
      if (tag === 'UL' || tag === 'OL') {
        const isOrd = tag === 'OL';
        let idx = 1;
        const lines = [];
        for (const child of node.children) {
          if (child.tagName !== 'LI') continue;
          const inner = Array.from(child.childNodes).map((c) => walk(c, listDepth + 1)).join('').trim();
          if (!inner) continue;
          const indent = '  '.repeat(listDepth);
          const prefix = isOrd ? `${idx++}. ` : '- ';
          lines.push(indent + prefix + inner.replace(/\n+/g, '\n' + indent + '  '));
        }
        return lines.length ? '\n' + lines.join('\n') + '\n' : '';
      }
      if (tag === 'TABLE') {
        const rows = Array.from(node.querySelectorAll('tr'))
          .map((tr) =>
            Array.from(tr.children).map((cell) =>
              (cell.innerText || cell.textContent || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
            )
          )
          .filter((r) => r.length > 0);
        if (!rows.length) return '';
        const header = rows[0];
        const sep = header.map(() => '---');
        const body = rows.slice(1);
        return (
          '\n\n' +
          [
            '| ' + header.join(' | ') + ' |',
            '| ' + sep.join(' | ') + ' |',
            ...body.map((r) => '| ' + r.join(' | ') + ' |'),
          ].join('\n') +
          '\n\n'
        );
      }

      const inner = Array.from(node.childNodes).map((c) => walk(c, listDepth)).join('');
      if (tag === 'P') {
        const t = inner.trim();
        return t ? `\n\n${t}\n\n` : '';
      }
      if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') {
        const t = inner.trim();
        return t ? `\n${t}\n` : '';
      }
      return inner;
    };

    const md = walk(root, 0).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return md || (root.innerText || root.textContent || '').trim();
  };

  globalThis.aexusRelayMarkdown = domToMarkdown;
})();
