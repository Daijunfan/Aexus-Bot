'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseInWorker } = require('./parse.cjs');
const { validateLocator, editOutline } = require('./outline.cjs');
const { parentExists } = require('./files.cjs');
const { standaloneHtml } = require('./html.cjs');
const { assert, fail, LIMITS, relative, safePath, readBounded, atomicWrite, writeNew, exists, digest, version, escapeHtml } = require('./safety.cjs');
function findDocument(state, id) { const doc = Object.hasOwn(state.documents, id) ? state.documents[id] : null; assert(doc && !doc.trashed, 'NOT_FOUND', 'Document does not exist or is in trash.'); return doc; }
async function sourceStatus(store, doc) {
  const file = await safePath(store.workspace, doc.path); const st = await exists(file);
  const changed=!st||!st.isFile()||version(st)!==doc.sourceVersion;
  return {file,st,changed:changed||Boolean(doc.virtual&&(await require('./virtual-document.cjs').status(store,doc)).some(s=>s.changed))};
}
const PARSED_CACHE_LIMIT = 3;
const META_CACHE_LIMIT = 64;
// Full parsed documents are only loaded on demand for full-text content/search/export.
// Metadata descriptors use a tiny sidecar (.meta.json) so opening or switching large
// PDFs never blocks the main thread reading or JSON.parsing multi-MB text caches.
const parsedCache = new Map();
const metaCache = new Map();
const pendingTextIndex = new Map();

function scheduleBackgroundPdfIndex(store, doc, password) {
  const existing = pendingTextIndex.get(doc.cacheKey);
  if (existing) return existing;
  const job = (async () => {
    try {
      const srcFile = await safePath(store.workspace, doc.path);
      const bytes = await readBounded(srcFile);
      const cacheFile = await store.meta(`cache/${doc.cacheKey}.json`);
      const metaFile = await store.meta(`cache/${doc.cacheKey}.meta.json`);
      const res = await parseInWorker(store, {
        bytes,
        filename: doc.path,
        password,
        fullText: true,
        cacheFile,
        metaFile,
      });
      if (res?.meta) {
        try {
          const mst = await fs.stat(metaFile);
          cachedMeta(`${metaFile}:${mst.mtimeMs}:${mst.size}`, res.meta);
        } catch { /* Best-effort */ }
      }
    } catch {
      /* Background text indexing is best-effort; on-demand parsedDocument retries if needed */
    } finally {
      pendingTextIndex.delete(doc.cacheKey);
    }
  })();
  pendingTextIndex.set(doc.cacheKey, job);
  return job;
}
function cachedParsed(key, parsed) {
  if (parsedCache.has(key)) parsedCache.delete(key);
  parsedCache.set(key, parsed);
  while (parsedCache.size > PARSED_CACHE_LIMIT) parsedCache.delete(parsedCache.keys().next().value);
  return parsed;
}
function cachedMeta(key, meta) {
  if (metaCache.has(key)) metaCache.delete(key);
  metaCache.set(key, meta);
  while (metaCache.size > META_CACHE_LIMIT) metaCache.delete(metaCache.keys().next().value);
  return meta;
}
function extractMeta(parsed) {
  return {
    media: parsed.media || null,
    pageCount: parsed.pageCount,
    pageLabels: parsed.pageLabels || null,
    warnings: parsed.warnings || [],
    sections: parsed.sections.map((s, i) => ({
      index: i,
      title: s.title,
      textLength: (s.text || '').length,
      ...(s.width ? { width: s.width, height: s.height } : {}),
    })),
  };
}
async function documentMeta(store, doc, requireFresh = true) {
  if (requireFresh) assert(!(await sourceStatus(store, doc)).changed, 'SOURCE_CHANGED', 'Source changed outside the reader. Reopen the document before reading or editing its outline.');
  const metaFile = await store.meta(`cache/${doc.cacheKey}.meta.json`);
  try {
    const mst = await fs.stat(metaFile);
    const mkey = `${metaFile}:${mst.mtimeMs}:${mst.size}`;
    const mhit = metaCache.get(mkey);
    if (mhit) return cachedMeta(mkey, mhit);
    const mbytes = await readBounded(metaFile, LIMITS.expanded);
    const meta = JSON.parse(mbytes.toString('utf8'));
    if (meta && Array.isArray(meta.sections)) return cachedMeta(mkey, meta);
  } catch { /* Fall back to full cache once and backfill .meta.json */ }
  const parsed = await parsedDocument(store, doc, false);
  const meta = extractMeta(parsed);
  try {
    await atomicWrite(metaFile, JSON.stringify(meta));
    const mst = await fs.stat(metaFile);
    cachedMeta(`${metaFile}:${mst.mtimeMs}:${mst.size}`, meta);
  } catch { /* Best-effort sidecar backfill */ }
  return meta;
}
async function parsedDocument(store, doc, requireFresh = true) {
  if (requireFresh) assert(!(await sourceStatus(store, doc)).changed, 'SOURCE_CHANGED', 'Source changed outside the reader. Reopen the document before reading or editing its outline.');
  const file = await store.meta(`cache/${doc.cacheKey}.json`);
  let st = null;
  try { st = await fs.stat(file); } catch { /* Missing cache is reported by readBounded below. */ }
  const key = st ? `${file}:${st.mtimeMs}:${st.size}` : null;
  if (key) { const hit = parsedCache.get(key); if (hit) return cachedParsed(key, hit); }
  const bytes = await readBounded(file, LIMITS.expanded);
  let parsed;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { fail('CACHE_CORRUPT', 'Parsed cache is unreadable. Reopen with refresh:true to rebuild it.'); }
  if (parsed?.textDeferred) {
    await scheduleBackgroundPdfIndex(store, doc);
    const refreshedBytes = await readBounded(file, LIMITS.expanded);
    try { parsed = JSON.parse(refreshedBytes.toString('utf8')); } catch { /* retain deferred stub if interrupted */ }
    try { const rst = await fs.stat(file); cachedParsed(`${file}:${rst.mtimeMs}:${rst.size}`, parsed); } catch { /* ignore */ }
    return parsed;
  }
  if (key) cachedParsed(key, parsed);
  return parsed;
}
// Strip a section's HTML once per cached parsed object and reuse the result
// for every search/text-offset query instead of building a fresh JSDOM each time.
// Sections are processed lazily so a search never walks an entire large book.
function plainSection(parsed, index) {
  const cached = parsed._plainSections;
  if (cached && cached[index]) return cached[index];
  const section = parsed.sections[index];
  const blocks = section.blocks && section.blocks.length ? section.blocks : [{ text: section.text, anchor: null }];
  let text = section.text || '', starts = null;
  if (parsed.kind === 'flow' && section.html) {
    let dom;
    try {
      dom = new (require('jsdom').JSDOM)(section.html);
      const document = dom.window.document;
      text = document.body.textContent || '';
      starts = [];
      const anchors = new Map();
      let cursor = 0;
      for (const block of blocks) {
        let bounds = anchors.get(block.anchor);
        const element = block.anchor && document.getElementById(block.anchor);
        if (!bounds && element) {
          const range = document.createRange();
          range.selectNodeContents(document.body);
          range.setEndBefore(element);
          const start = range.toString().length;
          bounds = { start, end: start + element.textContent.length };
          anchors.set(block.anchor, bounds);
        }
        let at = text.indexOf(block.text, Math.max(cursor, bounds?.start || 0));
        if (bounds && at + block.text.length > bounds.end) at = -1;
        starts.push(at);
        if (at >= 0) cursor = at + block.text.length;
      }
    } catch { starts = null; text = section.text || ''; }
    finally { dom?.window.close(); }
  }
  const entry = { text, starts };
  const list = cached || (Object.defineProperty(parsed, '_plainSections', { value: [], configurable: true, writable: true, enumerable: false }), parsed._plainSections);
  list[index] = entry;
  return entry;
}
function plainSections(parsed) {
  return parsed.sections.map((_, index) => plainSection(parsed, index));
}
function descriptor(doc, parsed, changed = false) {
  const sections = parsed.sections.map((s, i) =>
    s.textLength !== undefined
      ? s
      : { index: i, title: s.title, textLength: (s.text || '').length, ...(s.width ? { width: s.width, height: s.height } : {}) },
  );
  return { media:parsed.media||null, virtual:doc.virtual||null,virtualHistory:{canUndo:Boolean(doc.virtualHistory?.undo.length),canRedo:Boolean(doc.virtualHistory?.redo.length)},tags:doc.tags||[],category:doc.category||'',favorite:Boolean(doc.favorite),attachedTo:doc.attachedTo||null,attachedNotebooks:doc.attachedNotebooks||[],paper:doc.paper||null, id: doc.id, path: doc.path, title: doc.title, format: doc.format, kind: doc.kind, revision: doc.revision, sourceVersion: doc.sourceVersion, sourceChanged: changed, sourceUrl: doc.sourceUrl || null, pageCount: parsed.pageCount, pageLabels: parsed.pageLabels || null, sectionCount: sections.length, sections, toc: doc.toc, customOutline: doc.customOutline, foldedPages:doc.foldedPages||[], foldRegions:(doc.foldRegions||[]).filter(r=>!r.deletedAt).map(r=>({...r,sourceChanged:r.sourceHash!==doc.hash})), layoutHistory:{canUndo:Boolean(doc.layoutHistory?.undo.length),canRedo:Boolean(doc.layoutHistory?.redo.length)}, position: doc.position, originalAsset: `original/${doc.id}`, warnings: [...(doc.importWarnings || []), ...(parsed.warnings || [])], createdAt: doc.createdAt, updatedAt: doc.updatedAt };
}
async function openDocument(store, p, provenance) {
  const rel = relative(p.path);
  if(path.extname(rel).toLowerCase()==='.mrv')return require('./virtual-document.cjs').open(store,p);
  return store.transaction(async state => {
    const file = await safePath(store.workspace, rel); const st = await exists(file); assert(st?.isFile(), 'NOT_FOUND', 'Document file does not exist.');
    let doc = Object.values(state.documents).find(d => !d.trashed && d.path === rel);
    const currentVersion = version(st);
    if (doc && doc.sourceVersion === currentVersion && !p.refresh) {
      const meta = await documentMeta(store, doc); if (p.activate !== false) {state.settings.lastDocument = doc.id;state.settings.openDocuments=[...new Set([...(state.settings.openDocuments||[]),doc.id])].slice(-(state.settings.tabLimit||20));} return descriptor(doc, meta);
    }
    const bytes = await readBounded(file);
    const id = doc?.id || randomUUID(), hash = digest(bytes), cacheKey = `${id}-${hash}`;
    const cacheFile = await store.meta(`cache/${cacheKey}.json`);
    const metaFile = await store.meta(`cache/${cacheKey}.meta.json`);
    const parsed = await parseInWorker(store, { bytes, filename: rel, password: p.password, cacheFile, metaFile });
    assert(version(await fs.stat(await safePath(store.workspace, rel))) === currentVersion, 'CONFLICT', 'Source changed during parsing. Reopen the document to retry.');
    let meta;
    if (parsed.cachedOnDisk) {
      meta = parsed.meta;
      try { const mst = await fs.stat(metaFile); cachedMeta(`${metaFile}:${mst.mtimeMs}:${mst.size}`, meta); } catch { /* Best-effort */ }
    } else {
      const encoded = JSON.stringify(parsed); assert(Buffer.byteLength(encoded) <= LIMITS.expanded, 'TOO_LARGE', 'Parsed document exceeds the cache size limit.');
      meta = extractMeta(parsed);
      await atomicWrite(cacheFile, encoded);
      await atomicWrite(metaFile, JSON.stringify(meta));
      try { const cacheStat = await fs.stat(cacheFile); cachedParsed(`${cacheFile}:${cacheStat.mtimeMs}:${cacheStat.size}`, parsed); } catch { /* Cache seeding is best-effort. */ }
      try { const mst = await fs.stat(metaFile); cachedMeta(`${metaFile}:${mst.mtimeMs}:${mst.size}`, meta); } catch { /* Best-effort */ }
    }
    const sectionCount = parsed.sectionCount ?? meta.sections.length;
    const locatorShape = parsed.cachedOnDisk ? { kind: parsed.kind, pageCount: parsed.pageCount, sections: meta.sections } : parsed;
    const now = new Date().toISOString();
    const custom = doc?.customOutline;
    doc = { id, path: rel, title: doc?.customTitle?doc.title:parsed.title, customTitle:doc?.customTitle||false,tags:doc?.tags||[],category:doc?.category||'',favorite:doc?.favorite||false,attachedTo:doc?.attachedTo,attachedNotebooks:doc?.attachedNotebooks||[],paper:doc?.paper, format: parsed.format, kind: parsed.kind, pageCount: parsed.pageCount, sectionCount, hash, cacheKey, sourceVersion: currentVersion, revision: (doc?.revision || 0) + 1, toc: custom ? doc.toc : structuredClone(parsed.toc), customOutline: Boolean(custom), bookmarks: doc?.bookmarks || [], ink: doc?.ink || [], foldedPages:doc?.hash===hash?(doc.foldedPages||[]):[], foldRegions:doc?.foldRegions||[], layoutHistory:doc?.layoutHistory,tocHistory:doc?.tocHistory, position: doc?.position || (parsed.kind === 'pdf' ? { page: 1 } : parsed.kind==='media'?{section:0,time:0}:{section:0}), createdAt: doc?.createdAt || now, updatedAt: now, sourceUrl: provenance?.source || doc?.sourceUrl, importWarnings: provenance?.warnings || doc?.importWarnings || [] };
    try { validateLocator(doc.position, locatorShape); } catch { doc.position = parsed.kind === 'pdf' ? { page: 1 } : parsed.kind==='media'?{section:0,time:0}:{section:0}; }
    for (const node of doc.toc) { try { validateLocator(node.locator, locatorShape); delete node.unresolved; } catch { node.unresolved = true; } }
    state.documents[id] = doc; if (p.activate !== false) {state.settings.lastDocument = id;state.settings.openDocuments=[...new Set([...(state.settings.openDocuments||[]),id])].slice(-(state.settings.tabLimit||20));}
    if (parsed.textDeferred) {
      void scheduleBackgroundPdfIndex(store, doc, p.password);
    }
    return descriptor(doc, meta);
  });
}
async function documentCommand(store, method, p) {
  if(require('./virtual-document.cjs').methods.has(method))return require('./virtual-document.cjs').request(store,method,p);
  if(require('./outline-batch.cjs').methods.has(method))return require('./outline-batch.cjs').request(store,method,p);
  const layout=require('./document-layout.cjs');
  if(layout.reads.has(method))return layout.read(store,method,p);
  if(layout.writes.has(method))return layout.request(store,method,p);
  if(method==='document.list'){const state=await store.load();return {documents:Object.values(state.documents).filter(d=>!d.trashed&&(!p.ids||p.ids.includes(d.id))).map(d=>({id:d.id,title:d.title,path:d.path,format:d.format,kind:d.kind,revision:d.revision,sourceVersion:d.sourceVersion,tags:d.tags||[],category:d.category||'',favorite:Boolean(d.favorite),attachedTo:d.attachedTo||null,attachedNotebooks:d.attachedNotebooks||[]}))};}
  if (method === 'document.open') return openDocument(store, p);
  const mutate = method.startsWith('toc.') && method !== 'toc.list' || method.startsWith('bookmark.') && method !== 'bookmark.list' || method === 'document.ink.add' || method === 'document.ink.remove' || method === 'reader.position.set' || method === 'document.fold';
  const action = async (state, rollback = () => {}) => {
    const doc = findDocument(state, p.id);
    if (method === 'reader.position.get') return { id: doc.id, locator: doc.position };
    if (method === 'toc.list') return { id: doc.id, revision: doc.revision, toc: doc.toc, customOutline: doc.customOutline, sourceChanged: (await sourceStatus(store, doc)).changed };
    const bookmarks = async () => ({ id: doc.id, revision: doc.revision, bookmarks: (doc.bookmarks || []).filter(b => p.includeTrashed || !b.deletedAt).map(b => ({ ...b, unresolved: b.sourceHash !== doc.hash })), sourceChanged: (await sourceStatus(store, doc)).changed });
    if (method === 'bookmark.list') return bookmarks();
    const inkResponse = async () => {
      const list = (doc.ink || []).filter(s => !s.deletedAt && (p.page === undefined || s.page === p.page));
      const strokesByPage = {};
      for (const s of list) {
        const key = String(s.page);
        (strokesByPage[key] ??= []).push({ id: s.id, color: s.color, width: s.width, points: s.points, createdAt: s.createdAt });
      }
      return { id: doc.id, revision: doc.revision, strokes: list.map(s => ({ ...s, unresolved: Boolean(s.sourceHash && s.sourceHash !== doc.hash) })), strokesByPage, sourceChanged: (await sourceStatus(store, doc)).changed };
    };
    if (method === 'document.ink.list') return inkResponse();
    if (method === 'document.ink.add') {
      assert(p.expectedRevision === doc.revision, 'CONFLICT', 'Document changed in another client. Refresh and explicitly retry.', { currentRevision: doc.revision });
      assert(doc.kind === 'pdf', 'INVALID_PARAMS', 'Document handwriting ink is only supported on PDF documents.');
      const pageCount = Number.isInteger(doc.pageCount) ? doc.pageCount : (await parsedDocument(store, doc)).pageCount;
      assert(Number.isInteger(p.page) && p.page >= 1 && (!pageCount || p.page <= pageCount), 'INVALID_PARAMS', 'Choose a valid PDF page number.');
      assert(Array.isArray(p.points) && p.points.length >= 2 && p.points.length <= 4096, 'INVALID_PARAMS', 'Ink stroke requires 2–4096 normalized [x,y] points.');
      const points = p.points.map(pt => {
        assert(Array.isArray(pt) && pt.length === 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]) && pt[0] >= 0 && pt[0] <= 1 && pt[1] >= 0 && pt[1] <= 1, 'INVALID_PARAMS', 'Each ink point must be normalized [x,y] within 0..1.');
        return [Math.round(pt[0] * 10000) / 10000, Math.round(pt[1] * 10000) / 10000];
      });
      const color = typeof p.color === 'string' && p.color.trim().length >= 1 && p.color.trim().length <= 40 ? p.color.trim() : '#ef4444';
      const width = p.width === undefined ? 2.4 : Number(p.width);
      assert(Number.isFinite(width) && width > 0 && width <= 32, 'INVALID_PARAMS', 'Ink width must be between 0 and 32.');
      doc.ink ??= [];
      const strokeId = typeof p.strokeId === 'string' && p.strokeId.trim() ? p.strokeId.trim().slice(0, 120) : `ink_${randomUUID()}`;
      if (!doc.ink.some(s => s.id === strokeId && !s.deletedAt)) {
        doc.ink.push({ id: strokeId, page: p.page, color, width, points, sourceHash: doc.hash, createdAt: new Date().toISOString() });
        doc.revision++;
        doc.updatedAt = new Date().toISOString();
      }
      const res = await inkResponse();
      return { ...res, stroke: doc.ink.find(s => s.id === strokeId) };
    }
    if (method === 'document.ink.remove') {
      assert(p.expectedRevision === doc.revision, 'CONFLICT', 'Document changed in another client. Refresh and explicitly retry.', { currentRevision: doc.revision });
      assert(p.strokeId !== undefined || p.page !== undefined, 'INVALID_PARAMS', 'Provide strokeId or page to remove ink strokes.');
      doc.ink ??= [];
      let removedCount = 0;
      const nowIso = new Date().toISOString();
      for (const s of doc.ink) {
        if (s.deletedAt) continue;
        if ((p.strokeId !== undefined && s.id === p.strokeId) || (p.strokeId === undefined && p.page !== undefined && s.page === p.page)) {
          s.deletedAt = nowIso;
          removedCount++;
        }
      }
      if (removedCount > 0) {
        doc.revision++;
        doc.updatedAt = nowIso;
      }
      const res = await inkResponse();
      return { ...res, removedCount };
    }
    if (method === 'reader.position.set' && doc.kind === 'pdf' && Number.isInteger(doc.sectionCount)) {
      assert(!(await sourceStatus(store, doc)).changed, 'SOURCE_CHANGED', 'Source changed outside the reader. Reopen the document before reading or editing its outline.');
      const nextPos = validateLocator(p.locator, { kind: 'pdf', sections: { length: doc.sectionCount } });
      const prevLast = state.settings.lastDocument;
      const nextLast = p.activate !== false ? doc.id : prevLast;
      if (nextLast === prevLast && JSON.stringify(doc.position) === JSON.stringify(nextPos)) {
        state.__skipCommit = true;
      } else {
        doc.position = nextPos;
        state.settings.lastDocument = nextLast;
      }
      return { id: doc.id, locator: doc.position };
    }
    if (method === 'document.get') {
      const meta = await documentMeta(store, doc, false);
      return descriptor(doc, meta, (await sourceStatus(store, doc)).changed);
    }
    if (method === 'document.content') {
      const parsed = await parsedDocument(store, doc);
      const index = p.page !== undefined ? p.page - 1 : p.section ?? 0;
      assert(p.page === undefined || parsed.kind === 'pdf', 'INVALID_PARAMS', 'page is only valid for PDF documents.');
      assert(index >= 0 && index < parsed.sections.length, 'INVALID_LOCATOR', 'Section/page is outside the document.');
      const section = parsed.sections[index];
      const text = section.text || '';
      const html = section.html ?? `<pre>${escapeHtml(text)}</pre>`;
      const blocks = section.blocks?.length ? section.blocks : [{ text, anchor: null }];
      return { id: doc.id, section: index, ...(parsed.kind === 'pdf' ? { page: index + 1 } : {}), html, text, anchors: section.anchors || [], title: section.title, blocks };
    }
    if (method === 'document.search') {
      const parsed = await parsedDocument(store, doc);
      assert(p.query.trim() && p.query.length <= 1000, 'INVALID_PARAMS', 'Search text must contain 1–1000 characters.');
      const {literalMatches}=require('./text-offsets.cjs'),matches=[],limit=p.limit||100;
      let truncated=false;
      outer: for(const [section,s] of parsed.sections.entries()) {
        const blocks=s.blocks?.length?s.blocks:[{text:s.text||'',anchor:null}],sectionMatches=[];
        for(const [index,block] of blocks.entries()) {
          for(const hit of literalMatches(block.text,p.query,p.caseSensitive)) {
            if(matches.length+sectionMatches.length>=limit){truncated=true;break;}
            const excerptStart=Math.max(0,hit.start-50),locator=parsed.kind==='pdf'?{page:section+1}:{section,...(block.anchor?{anchor:block.anchor}:{})};
            sectionMatches.push({block:index,start:hit.start,locator,excerpt:block.text.slice(excerptStart,Math.min(block.text.length,hit.end+90)),matchOffset:hit.start-excerptStart,matchLength:hit.end-hit.start});
          }
          if(truncated)break;
        }
        if(parsed.kind==='flow'&&sectionMatches.length) {
          const starts=plainSection(parsed,section).starts;
          if(starts)for(const match of sectionMatches)if(starts[match.block]>=0)match.locator.textOffset=starts[match.block]+match.start;
        }
        for(const {block,start,...match} of sectionMatches)matches.push(match);
        if(truncated)break outer;
      }
      return { id: doc.id, query: p.query, matches, truncated };
    }
    const parsed = await parsedDocument(store, doc);
    if(method==='document.fold'){assert(p.expectedRevision===doc.revision,'CONFLICT','Document changed; refresh before folding.');assert(doc.kind==='pdf'&&Array.isArray(p.pages)&&p.pages.every(n=>Number.isInteger(n)&&n>=1&&n<=parsed.pageCount),'INVALID_PARAMS','Choose valid PDF page numbers.');require('./document-layout.cjs').checkpoint(doc);doc.foldedPages=[...new Set(p.pages)];doc.revision++;return descriptor(doc,parsed);}
    if(method.startsWith('toc.')){require('./outline-batch.cjs').checkpoint(doc);return editOutline(doc,parsed,method,p);}
    if (method.startsWith('bookmark.')) {
      assert(p.expectedRevision === doc.revision, 'CONFLICT', 'Document changed in another client. Refresh and explicitly retry.', { currentRevision: doc.revision });
      doc.bookmarks ??= [];
      const title = value => { assert(value.trim() && value.length <= 200, 'INVALID_PARAMS', 'Bookmark title must contain 1–200 characters.'); return value.trim(); };
      if (method === 'bookmark.add') doc.bookmarks.push({ id: randomUUID(), title: title(p.title), locator: validateLocator(p.locator, parsed), sourceHash: doc.hash });
      else if (method === 'bookmark.update') {
        const b = doc.bookmarks.find(b => b.id === p.bookmarkId); assert(b, 'NOT_FOUND', 'Bookmark not found.');
        assert(p.title !== undefined || p.deleted !== undefined, 'INVALID_PARAMS', 'Provide title or deleted.');
        if (p.title !== undefined) b.title = title(p.title);
        if (p.deleted === true) b.deletedAt = new Date().toISOString(); else if (p.deleted === false) delete b.deletedAt;
      } else fail('METHOD_NOT_FOUND', 'Unknown bookmark method.');
      doc.revision++; doc.updatedAt = new Date().toISOString(); return bookmarks();
    }
    if (method === 'reader.position.set') {
      const nextPos = validateLocator(p.locator, parsed);
      const prevLast = state.settings.lastDocument;
      const nextLast = p.activate !== false ? doc.id : prevLast;
      if (nextLast === prevLast && JSON.stringify(doc.position) === JSON.stringify(nextPos)) {
        state.__skipCommit = true;
      } else {
        doc.position = nextPos;
        state.settings.lastDocument = nextLast;
      }
      return { id: doc.id, locator: doc.position };
    }
    if (method === 'document.export') {
      const rel = relative(p.path); const target = await safePath(store.workspace, rel); await parentExists(store.workspace, rel); assert(!(await exists(target)), 'ALREADY_EXISTS', 'Export destination exists.');
      let content;
      if (p.format === 'json') content = JSON.stringify({ schemaVersion: 1, document: descriptor(doc, parsed), sections: parsed.sections }, null, 2);
      else if (p.format === 'txt') content = parsed.sections.map(s => s.text).join('\n\n');
      else if (p.format === 'md') content = `# ${doc.title}\n\n` + parsed.sections.map((s, i) => `${parsed.sections.length > 1 ? `## ${s.title || `Section ${i + 1}`}\n\n` : ''}${s.text}`).join('\n\n');
      else content = standaloneHtml(doc.title, `<h1>${escapeHtml(doc.title)}</h1>` + parsed.sections.map((s, i) => `<section id="section-${i}">${s.html ?? `<pre>${escapeHtml(s.text || '')}</pre>`}</section>`).join('\n'), doc.sourceUrl);
      await writeNew(target, content); rollback(() => fs.rm(target, { force: true }));
      return { path: rel, format: p.format, bytes: Buffer.byteLength(content), note: parsed.kind === 'pdf' ? 'Export contains the extracted text layer; original PDF pages remain in the source file.' : undefined };
    }
    fail('METHOD_NOT_FOUND', `Unknown document command: ${method}`);
  };
  return mutate ? store.transaction(action) : action(await store.load());
}
module.exports = { openDocument, documentCommand, findDocument, parsedDocument, plainSection, plainSections, sourceStatus, descriptor };
