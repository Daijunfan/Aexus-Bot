'use strict';
// Derived thumbnails never change library registration, outline or reading position.
const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { assert, ReaderError, safePath, relative, exists, version, digest, readBounded, atomicWrite, LIMITS } = require('./safety.cjs');
const TYPES = new Set(['mrv','pdf','html','htm','xhtml','md','markdown','txt','epub','mobi','azw','azw3','kf8','doc','docx','odt','rtf','fb2','png','jpg','jpeg','webp','gif','avif','bmp']);
let running = 0, jobSeq = 0; const waiting = [], pool = [];
const POOL_IDLE_MS = 30000;
async function acquire() { if (running < 2) running++; else await new Promise(resolve => waiting.push(resolve)); }
function release() { const next = waiting.shift(); if (next) next(); else running--; }
function destroyPoolEntry(entry, err) {
  if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = null; }
  const idx = pool.indexOf(entry);
  if (idx >= 0) pool.splice(idx, 1);
  const cur = entry.current;
  entry.current = null;
  if (cur) { clearTimeout(cur.timer); cur.done(err || new ReaderError('PREVIEW_UNAVAILABLE', 'Thumbnail worker exited.')); }
  entry.process.terminate().catch(() => {});
}
function acquirePoolWorker() {
  const idle = pool.find(w => !w.busy);
  if (idle) {
    if (idle.idleTimer) { clearTimeout(idle.idleTimer); idle.idleTimer = null; }
    idle.busy = true;
    return idle;
  }
  const proc = new Worker(path.join(__dirname, 'preview-worker.cjs'), {
    workerData: { pool: true }, stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 384, stackSizeMb: 8 }
  });
  proc.stdout.resume(); proc.stderr.resume(); proc.unref();
  const entry = { process: proc, busy: true, idleTimer: null, current: null };
  proc.on('message', message => {
    const cur = entry.current;
    if (!cur || message?.id !== cur.id) return;
    clearTimeout(cur.timer);
    entry.current = null;
    entry.busy = false;
    entry.idleTimer = setTimeout(() => destroyPoolEntry(entry), POOL_IDLE_MS);
    entry.idleTimer.unref();
    if (message.error) cur.done(new ReaderError(message.error.code, message.error.message));
    else cur.done(null, message.result);
  });
  proc.on('error', error => destroyPoolEntry(entry, new ReaderError('PREVIEW_UNAVAILABLE', error.message)));
  proc.on('exit', code => { if (pool.includes(entry)) destroyPoolEntry(entry, new ReaderError('PREVIEW_UNAVAILABLE', `Thumbnail worker exited (${code}).`)); });
  pool.push(entry);
  return entry;
}
function createPreviews(store) {
  let closed = false, missesSincePrune = 0;
  const pending = new Map(), cancel = new Set();
  async function worker(args) {
    await acquire();
    try {
      assert(!closed, 'RUNTIME_CLOSED', 'Reader was closed.');
      return await new Promise((resolve, reject) => {
        const entry = acquirePoolWorker();
        const id = ++jobSeq;
        let settled = false;
        const done = (error, data) => {
          if (settled) return; settled = true; cancel.delete(stop);
          if (error) reject(error); else resolve(data);
        };
        const stop = () => destroyPoolEntry(entry, new ReaderError('RUNTIME_CLOSED', 'Reader was closed.'));
        cancel.add(stop);
        const timer = setTimeout(() => destroyPoolEntry(entry, new ReaderError('PREVIEW_TIMEOUT', 'Thumbnail exceeded 30 seconds. The original is unchanged.')), 30000);
        timer.unref();
        entry.current = { id, timer, done };
        entry.process.postMessage({ id, args });
      });
    } finally { release(); }
  }
  async function prune() {
    const directory = await store.meta('cache');
    const names = (await fs.readdir(directory)).filter(name => /^preview-v1-[a-f0-9]{64}\.json$/.test(name));
    if (names.length <= 192) return;
    const files = await Promise.all(names.map(async name => ({ name, time: (await fs.stat(await store.meta(`cache/${name}`)).catch(() => null))?.mtimeMs || 0 })));
    files.sort((a,b) => b.time - a.time);
    for (const file of files.slice(160)) await fs.rm(await store.meta(`cache/${file.name}`), { force: true });
  }
  async function get(params) {
    assert(!closed, 'RUNTIME_CLOSED', 'Reader was closed.');
    const rel = relative(params.path), file = await safePath(store.workspace, rel), st = await exists(file);
    assert(st?.isFile(), 'NOT_FOUND', 'Preview source is not a regular file.');
    assert(st.size <= LIMITS.file, 'TOO_LARGE', 'Preview source exceeds the document size limit.');
    const sourceVersion = version(st), format = path.extname(rel).slice(1).toLowerCase();
    assert(!params.expectedVersion || params.expectedVersion === sourceVersion, 'CONFLICT', 'Preview source changed; refresh the file listing.');
    let virtualDoc;const state=format==='mrv'?await store.load():null;if(state){virtualDoc=Object.values(state.documents).find(d=>!d.trashed&&d.path===rel);if(virtualDoc)assert(!(await require('./documents.cjs').sourceStatus(store,virtualDoc)).changed,'SOURCE_CHANGED','Refresh this virtual collection before previewing it.');}
    const base = { path: rel, version: sourceVersion, format };
    if (!TYPES.has(format)) return { ...base, kind: 'fallback', reason: 'UNSUPPORTED_PREVIEW' };
    assert(params.page===undefined||['pdf','mrv'].includes(format),'INVALID_PARAMS','Page previews require a PDF.');
    const key = digest(`preview-v1:${rel}:${sourceVersion}:${params.page||1}`);
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      const cache = await store.meta(`cache/preview-v1-${key}.json`);
      if (await exists(cache)) {
        const bytes = await readBounded(cache, 1024 * 1024);
        try {
          const result = JSON.parse(bytes.toString());
          if (result.version === sourceVersion && result.kind === 'image' && typeof result.contentBase64 === 'string') return { ...result, cacheHit: true };
        } catch { /* Disposable cache can be rebuilt without changing user state. */ }
      }
      let result;
      try {
        let pdfBytes;if(format==='mrv'){const virtual=require('./virtual-document.cjs');if(virtualDoc)pdfBytes=await virtual.bytes(store,state,virtualDoc);else{const recipe=JSON.parse((await readBounded(file,4*1024*1024)).toString());const normalized=await virtual.normalize(store,state,recipe);pdfBytes=await virtual.render(store,state,normalized);}}
        result = { ...base, ...await worker({pdfBytes, workspace: store.workspace, filename: rel, format:format==='mrv'?'pdf':format, page:params.page||1, expectedVersion: sourceVersion }) };
      } catch (error) {
        if (['SCOPE_DENIED','CONFLICT','RUNTIME_CLOSED','NOT_FOUND','TOO_LARGE'].includes(error.code)) throw error;
        return { ...base, kind: 'fallback', reason: error.code || 'PREVIEW_UNAVAILABLE' };
      }
      const after = await fs.stat(await safePath(store.workspace, rel));
      assert(version(after) === sourceVersion, 'CONFLICT', 'Preview source changed during rendering.');
      const encoded = JSON.stringify(result);
      assert(Buffer.byteLength(encoded) <= 1024 * 1024, 'TOO_LARGE', 'Thumbnail exceeds its output budget.');
      await atomicWrite(await store.meta(`cache/preview-v1-${key}.json`), encoded);
      if (++missesSincePrune >= 24) {
        missesSincePrune = 0;
        prune().catch(() => {});
      }
      return { ...result, cacheHit: false };
    })();
    pending.set(key, task);
    try { return await task; } finally { pending.delete(key); }
  }
  return { get, async close() { closed = true; for (const stop of [...cancel]) stop(); await Promise.allSettled([...pending.values()]); } };
}
module.exports = { createPreviews };
