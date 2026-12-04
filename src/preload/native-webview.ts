// Sandboxed document-start preload for managed Chats WebContentsViews.
// Exposes ZERO host/Node/IPC APIs to third-party web origins.
// 1. Keeps requestAnimationFrame alive (~22fps fallback) when a WebContentsView is unattached or in a hidden window,
//    yielding 100% to native 60/120Hz vsync whenever the view is attached and visible.
// 2. Installs dormant fetch/XHR stream tap wrappers BEFORE page scripts (Angular/Zone.js/Closure) cache raw references.
import { webFrame } from 'electron'

const EARLY_HOOK_SCRIPT = `(() => {
  try {
    if (!window.__aexusRafPumpInstalled && typeof window.requestAnimationFrame === 'function') {
      window.__aexusRafPumpInstalled = true;
      const origRaf = window.requestAnimationFrame.bind(window);
      const origCaf = typeof window.cancelAnimationFrame === 'function' ? window.cancelAnimationFrame.bind(window) : () => {};
      let nextId = 1;
      const pending = new Map();
      window.requestAnimationFrame = function(cb) {
        if (typeof cb !== 'function') return origRaf(cb);
        const id = nextId++;
        const entry = { done: false, nativeId: 0, timerId: 0 };
        const run = (ts) => {
          if (entry.done) return;
          entry.done = true;
          pending.delete(id);
          if (entry.nativeId) { try { origCaf(entry.nativeId); } catch {} }
          if (entry.timerId) clearTimeout(entry.timerId);
          cb(typeof ts === 'number' ? ts : performance.now());
        };
        entry.nativeId = origRaf(run);
        // Native vsync (~8-16ms when visible) cancels this timer; when unattached/hidden, timer pumps frames cleanly.
        entry.timerId = setTimeout(() => run(performance.now()), 45);
        pending.set(id, entry);
        return id;
      };
      window.cancelAnimationFrame = function(id) {
        const entry = pending.get(id);
        if (!entry) return origCaf(id);
        entry.done = true;
        pending.delete(id);
        if (entry.nativeId) { try { origCaf(entry.nativeId); } catch {} }
        if (entry.timerId) clearTimeout(entry.timerId);
      };
    }

    if (!window.__aexusNetStreamTapInstalled) {
      window.__aexusNetStreamTapInstalled = true;
      if (typeof window.__aexusNetStreamTapActive !== 'boolean') {
        window.__aexusNetStreamTapActive = false;
      }
      const emit = (payload) => {
        try {
          if (!window.__aexusNetStreamTapActive) return;
          if (typeof window.__aexusNativeNetStreamBridge === 'function') {
            window.__aexusNativeNetStreamBridge(JSON.stringify(payload));
          }
        } catch {}
      };

      const origFetch = window.fetch;
      if (typeof origFetch === 'function') {
        window.fetch = function(input, init) {
          if (!window.__aexusNetStreamTapActive) {
            return origFetch.apply(this, arguments);
          }
          let url = '';
          let method = 'GET';
          try {
            if (typeof input === 'string') url = input;
            else if (input && typeof input.url === 'string') url = input.url;
            else if (input instanceof URL) url = input.toString();
            if (init && typeof init.method === 'string') method = init.method.toUpperCase();
            else if (input && typeof input.method === 'string') method = input.method.toUpperCase();
          } catch {}
          const reqId = 'ft_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
          const promise = origFetch.apply(this, arguments);
          promise.then((response) => {
            try {
              if (!window.__aexusNetStreamTapActive) return;
              if (!response || !response.body || typeof response.clone !== 'function') return;
              const ct = (response.headers && response.headers.get('content-type')) || '';
              const isStreamLike = /event-stream|ndjson|json|text\\/|octet-stream/i.test(ct) || !ct;
              if (!isStreamLike) return;
              const cloned = response.clone();
              const finalUrl = response.url || url;
              const status = response.status;
              const reader = cloned.body && cloned.body.getReader ? cloned.body.getReader() : null;
              if (!reader) return;
              const decoder = new TextDecoder('utf-8', { fatal: false });
              (async () => {
                try {
                  while (true) {
                    if (!window.__aexusNetStreamTapActive) {
                      try { await reader.cancel(); } catch {}
                      break;
                    }
                    const { done, value } = await reader.read();
                    if (done) {
                      const tail = decoder.decode();
                      if (tail) emit({ type: 'chunk', requestId: reqId, url: finalUrl, method, status, chunk: tail });
                      emit({ type: 'finished', requestId: reqId, url: finalUrl, method, status });
                      break;
                    }
                    if (value && value.byteLength > 0) {
                      const text = decoder.decode(value, { stream: true });
                      if (text) emit({ type: 'chunk', requestId: reqId, url: finalUrl, method, status, chunk: text });
                    }
                  }
                } catch (err) {
                  emit({ type: 'failed', requestId: reqId, url: finalUrl, method, status, error: String(err) });
                }
              })();
            } catch {}
          }, () => {});
          return promise;
        };
      }

      if (typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype) {
        const origOpen = XMLHttpRequest.prototype.open;
        const origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function(method, url) {
          try {
            this.__aexusTapMeta = {
              method: String(method || 'GET').toUpperCase(),
              url: typeof url === 'string' ? url : String(url || ''),
            };
          } catch {}
          return origOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function() {
          if (!window.__aexusNetStreamTapActive) {
            return origSend.apply(this, arguments);
          }
          try {
            const meta = this.__aexusTapMeta || { method: 'GET', url: '' };
            const reqId = 'xhr_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
            let lastOffset = 0;
            const flushChunk = () => {
              if (!window.__aexusNetStreamTapActive) return;
              try {
                if (this.responseType !== '' && this.responseType !== 'text') return;
                const full = typeof this.responseText === 'string' ? this.responseText : '';
                if (full.length > lastOffset) {
                  const delta = full.slice(lastOffset);
                  lastOffset = full.length;
                  emit({
                    type: 'chunk',
                    requestId: reqId,
                    url: this.responseURL || meta.url,
                    method: meta.method,
                    status: this.status,
                    chunk: delta,
                  });
                }
              } catch {}
            };
            this.addEventListener('progress', flushChunk);
            this.addEventListener('load', () => {
              flushChunk();
              emit({
                type: 'finished',
                requestId: reqId,
                url: this.responseURL || meta.url,
                method: meta.method,
                status: this.status,
              });
            });
            this.addEventListener('error', () => {
              emit({
                type: 'failed',
                requestId: reqId,
                url: this.responseURL || meta.url,
                method: meta.method,
                status: this.status,
                error: 'XHR network error',
              });
            });
          } catch {}
          return origSend.apply(this, arguments);
        };
      }
    }
  } catch {}
})()`

void webFrame.executeJavaScript(EARLY_HOOK_SCRIPT, false).catch(() => {})
