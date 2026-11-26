'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const lockfile = require('proper-lockfile');
const { safePath, ensureDir, assert } = require('./safety.cjs');
const META = '.margin-reader';
function initialState() {
  return { schemaVersion: 1, revision: 0, documents: {}, uploads: {}, trash: {}, studySets: {}, settings: { homeSection:'library',studyFolder:null,studyLibraryView:'grid',studyDocumentsView:'grid',pdfTurnEffect:'book',theme: 'light', uiPalette: 'azure', uiBackdrop: 'glow', uiMotion: 'system', uiCustomAccent: null, uiCustomGlow: null, uiBackgroundStrength: 1, view: 'grid', fontSize: 18, lineHeight: 1.8, sidebarWidth: 240, outlineWidth: 280, outlineSide: 'right', currentFolder: '.', lastDocument: null, activeStudySet: null, studyRatio: 0.53, pdfMode: 'continuous', pdfFit: 'width', pdfZoom: 1, pdfScrollSpeed: 1, pdfFocus: false } };
}
// Every read-only call previously re-read and re-parsed the whole state file.
// Cache the parsed state keyed by the file's (mtimeMs, size) so an unchanged
// state.json is served from memory, while any external edit invalidates it.
const stateCache = new Map();
async function atomicWriteBackground(file, bytes) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  let handle;
  try {
    handle = await fs.open(tmp, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.close();
    handle = null;
    await fs.rename(tmp, file);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}
async function datasyncFile(file) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    await handle.datasync();
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      /* non-fatal background durability sync */
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}
async function createStore(workspace) {
  for (const dir of [META, `${META}/cache`, `${META}/uploads`, `${META}/trash`]) await ensureDir(workspace, dir, true);
  const file = await safePath(workspace, `${META}/state.json`, { internal: true });
  let queue = Promise.resolve();
  let syncTimer = null;
  let activeSync = null;
  let needsSync = false;
  function triggerBackgroundSync() {
    needsSync = true;
    if (syncTimer) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      if (!needsSync) return;
      needsSync = false;
      const p = (activeSync || Promise.resolve()).then(() => datasyncFile(file)).finally(() => {
        if (activeSync === p) activeSync = null;
      });
      activeSync = p;
    }, 300);
    syncTimer.unref?.();
  }
  async function flush() {
    await queue;
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (activeSync) await activeSync;
    if (needsSync) {
      needsSync = false;
      await datasyncFile(file);
    }
  }
  async function readState() {
    await safePath(workspace, `${META}/state.json`, { internal: true });
    let state;
    try { state = JSON.parse(await fs.readFile(file, 'utf8')); } catch { assert(false, 'STATE_CORRUPT', 'State is unreadable. Restore .margin-reader/state.json from backup; no data was replaced.'); }
    assert(state?.schemaVersion === 1 && Number.isInteger(state.revision) && state.documents && state.uploads && state.trash && state.settings, 'STATE_CORRUPT', 'Unsupported or corrupt reader state.');
    // Additive defaults preserve old libraries and their reading positions.
    state.settings = { ...initialState().settings, ...state.settings };
    state.studySets ??= {};
    assert(typeof state.studySets === 'object' && !Array.isArray(state.studySets), 'STATE_CORRUPT', 'Study set storage is corrupt.');
    require('./study-library.cjs').validate(state);
    return state;
  }
  async function loadFresh() {
    let st;
    try { st = await fs.stat(file); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      stateCache.delete(file);
      return initialState();
    }
    const cached = stateCache.get(file);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return structuredClone(cached.state);
    }
    return readState();
  }
  async function load() {
    let st;
    try { st = await fs.stat(file); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      stateCache.delete(file);
      return initialState();
    }
    const cached = stateCache.get(file);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.state;
    const state = await readState();
    stateCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, state });
    return state;
  }
  function transaction(callback) {
    const task = queue.then(async () => {
      await safePath(workspace, `${META}/state.json.lock`, { internal: true });
      let compromised;
      const undo = [];
      const release = await lockfile.lock(file, { realpath: false, stale: 120000, update: 10000, retries: { retries: 100, minTimeout: 30, maxTimeout: 200 }, onCompromised: error => { compromised = error; } });
      try {
        // Transactions mutate the state in place; always start from the bytes on
        // disk so a cached read-only snapshot can never be partially committed.
        const prevSize = stateCache.get(file)?.size ?? 0;
        const state = await loadFresh();
        const studySetsBefore=Object.values(state.studySets);
        const studyRevisions=new Map(studySetsBefore.map(set=>[set.id,set.revision]));
        const studyHistories=new Map(studySetsBefore.map(set=>[set.id,set.history]));
        const autoVersions=studySetsBefore.map(set=>require('./study-versions.cjs').candidate(set)).filter(Boolean);
        const result = await callback(state, action => undo.push(action));
        // Reading position, appearance and other non-study mutations skip the
        // whole study emphasis/version pipeline; a revision or journal-object
        // change is the only thing those passes can act on.
        const studySetsAfter=Object.values(state.studySets);
        let studyChanged=studySetsAfter.length!==studyRevisions.size;
        if(!studyChanged)for(const set of studySetsAfter)if(studyRevisions.get(set.id)!==set.revision||studyHistories.get(set.id)!==set.history){studyChanged=true;break;}
        if(studyChanged){
          require('./study-emphasis.cjs').refreshGenerated(state,studyRevisions);
          // History operations replace their journal object. Check their final
          // business state before writing versions or committing files, so an
          // edit cannot succeed while leaving its inverse too large to record.
          // Navigation and other changes without a new journal remain available
          // in older large workspaces.
          for(const set of studySetsAfter)if(set.history!==studyHistories.get(set.id)&&(set.history?.undo?.length||set.history?.redo?.length))require('./study-history.cjs').assertReversible(set);
          await require('./study-versions.cjs').automatic({workspace,meta:rel=>safePath(workspace,`${META}/${rel}`,{internal:true}),mkdir:rel=>ensureDir(workspace,`${META}/${rel}`,true)},state,autoVersions,action=>undo.push(action));
        }
        if (compromised) throw compromised;
        if (state.__skipCommit) {
          delete state.__skipCommit;
          return result;
        }
        state.revision++;
        await safePath(workspace, `${META}/state.json`, { internal: true });
        // Human-sized states stay indented; multi-MB libraries are written
        // compactly so serialization does not spend time expanding whitespace.
        let encoded;
        if (prevSize > 140000) {
          const compact = JSON.stringify(state);
          encoded = (compact.length > 100000 ? compact : JSON.stringify(state, null, 2)) + '\n';
        } else {
          const pretty = JSON.stringify(state, null, 2);
          if (pretty.length <= 100000) {
            encoded = pretty + '\n';
          } else {
            const compact = JSON.stringify(state);
            encoded = (compact.length > 100000 ? compact : pretty) + '\n';
          }
        }
        await atomicWriteBackground(file, encoded);
        triggerBackgroundSync();
        // `state` was freshly cloned/parsed for this transaction and is not mutated after commit;
        // store it directly in `stateCache` without a second multi-MB structuredClone.
        try {
          const st = await fs.stat(file);
          stateCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, state });
        } catch { stateCache.delete(file); }
        return result;
      } catch (error) {
        stateCache.delete(file);
        for (const action of undo.reverse()) { try { await action(); } catch (rollbackError) { error.message += '; rollback failed: ' + rollbackError.message; } }
        throw error;
      } finally { await release(); }
    });
    queue = task.catch(() => {});
    return task;
  }
  return { workspace, file, load, transaction, flush, meta: rel => safePath(workspace, `${META}/${rel}`, { internal: true }), mkdir: rel => ensureDir(workspace, `${META}/${rel}`, true) };
}
module.exports = { createStore, META };
