const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.58.1';
import type { BacklinkEntry, NativeAPI, PrewarmedMissionSnapshot } from '../../../shared/mission-notebook/types';
import type { ApiResponse } from '../../../shared/mission-notebook/core/protocol';
import { applyWorkspaceDelta } from '../../../shared/mission-notebook/core/stateDelta';
import { isHubEntityUri, parseHubEntityUri } from '../../../shared/hub-entity';
import { api as coreApi } from '../api';
import { openHubEntity } from '../navigation/hubRouter';
import { onPluginFlush } from '../plugins';

const ALLOWED_HOST_COMMANDS = new Set([
  'notebook.call',
  'notebook.resources',
  'notebook.access',
  'notebook.status',
  'notebook.agent-presets',
  'notebook.agent-sync-context',
  'notebook.agent-dispatch',
  'notebook.agent-tasks',
  'notebook.agent-get',
  'notebook.agent-apply',
  'notebook.agent-cancel',
  'notebook.agent-dismiss',
  'session.list',
  'session.status',
  'engine.models',
  'system.info',
  'settings.get',
  'view.open',
  'view.select',
  'schedule.list',
  'schedule.get',
  'schedule.create',
  'schedule.update',
  'schedule.pause',
  'schedule.resume',
  'schedule.run',
  'schedule.cancel',
  'schedule.trigger',
  'schedule.delete',
  'schedule.history',
  'schedule.preview',
  'mission.list',
  'mission.get',
  'mission.create',
  'mission.update',
  'mission.complete',
  'mission.fail',
  'mission.pause',
  'mission.resume',
  'mission.stop',
  'mission.reopen',
  'mission.remind',
  'mission.archive',
  'mission.delete',
  'mission.summary',
  'plan.query',
  'channel.list',
  'channel.sources',
  'channel.post',
  'channel.save',
  'chat.list',
  'messenger.search',
  'messenger.draft',
  'monitor.list',
  'reader.call',
  'assets.children',
  'assets.search',
]);

const FORWARDED_HOST_EVENTS = new Set([
  'schedule:changed',
  'schedule:run',
  'mission:changed',
  'notebook:agent-changed',
  'session:turn-start',
  'session:turn-end',
  'store:changed',
  'access:changed',
  'channel:changed',
  'chat:changed',
  'monitor:changed',
  'client:connected',
]);

export type NativeMissionAdapterHandle = {
  dispatchCommand: (command: string) => void;
  isReady: () => boolean;
  onReady: (cb: () => void) => () => void;
  prewarm: () => Promise<void>;
  peekPrewarmed: () => PrewarmedMissionSnapshot | null;
};

let singletonHandle: NativeMissionAdapterHandle | null = null;

/** Direct in-process Mission adapter connecting React Mission components straight to Core APIs (zero iframe / zero postMessage). */
export function ensureNativeMissionAdapter(): NativeMissionAdapterHandle {
  if (singletonHandle) return singletonHandle;

  const webMode = coreApi.mode === 'web';
  const assetPrefix = webMode
    ? new URL('./api/notebook-asset/asset/', location.href).href
    : 'agents-media://notebook/asset/';
  const workspaceBaseUrl = webMode
    ? new URL('./api/notebook-asset/workspace/', location.href).href
    : 'agents-media://notebook/workspace/';

  const listeners = {
    state: new Set<(event: any) => void>(),
    ui: new Set<(event: any) => void>(),
    agent: new Set<(event: any) => void>(),
    command: new Set<(name: string) => void>(),
    hostEvent: new Set<(event: { channel: string; payload: any }) => void>(),
    flush: new Set<() => Promise<void>>(),
    ready: new Set<() => void>(),
  };

  let latest: any;
  let ready = false;

  const resourceFields = new Set(['url', 'href', 'icon', 'cover', 'emoji', 'result']);
  const serializedAssetPattern = /"(url|href|icon|cover|emoji|result)":"asset:\/\/local\/((?:[^"\\]|\\.)*)"/g;

  const translateIncomingJsonString = (json: string): string => {
    if (!json.includes('asset://local/')) return json;
    return json.replace(serializedAssetPattern, (_match, field: string, tail: string) => {
      const raw = tail.includes('\\') ? (JSON.parse(`"${tail}"`) as string) : tail;
      const next = assetPrefix + raw.split('/').map(encodeURIComponent).join('/');
      return `"${field}":${JSON.stringify(next)}`;
    });
  };

  const translateIncoming = (value: any, key = ''): any => {
    if (typeof value === 'string') {
      if (resourceFields.has(key) && value.startsWith('asset://local/')) {
        return assetPrefix + value.slice(14).split('/').map(encodeURIComponent).join('/');
      }
      return value;
    }
    if (Array.isArray(value)) {
      let changed = false;
      const copy = value.map((item) => {
        const next = translateIncoming(item, key);
        if (next !== item) changed = true;
        return next;
      });
      return changed ? copy : value;
    }
    if (value && typeof value === 'object') {
      let changed: Record<string, any> | undefined;
      for (const k of Object.keys(value)) {
        const prev = value[k];
        const next = translateIncoming(prev, k);
        if (next !== prev) {
          if (!changed) changed = { ...(value as Record<string, any>) };
          changed[k] = next;
        }
      }
      return changed || value;
    }
    return value;
  };

  const translateOutgoing = (value: any, key = ''): any => {
    if (typeof value === 'string') {
      if (resourceFields.has(key) && value.startsWith(assetPrefix)) {
        return 'asset://local/' + value.slice(assetPrefix.length).split('/').map(decodeURIComponent).join('/');
      }
      return value;
    }
    if (Array.isArray(value)) {
      let changed = false;
      const copy = value.map((item) => {
        const next = translateOutgoing(item, key);
        if (next !== item) changed = true;
        return next;
      });
      return changed ? copy : value;
    }
    if (value && typeof value === 'object') {
      let changed: Record<string, any> | undefined;
      for (const k of Object.keys(value)) {
        const prev = value[k];
        const next = translateOutgoing(prev, k);
        if (next !== prev) {
          if (!changed) changed = { ...(value as Record<string, any>) };
          changed[k] = next;
        }
      }
      return changed || value;
    }
    return value;
  };

  const rpc = async (
    method: string,
    methodParams: Record<string, any> = {},
    id: string = crypto.randomUUID(),
    stateMode: 'delta' | 'full' | 'none' = 'delta',
  ): Promise<ApiResponse> => {
    try {
      const envelope: any = await coreApi.call('notebook.call', {
        method,
        params: translateOutgoing(methodParams),
        stateMode,
        includeEnvelope: true,
      });
      return translateIncoming({
        jsonrpc: '2.0',
        id,
        result: envelope?.result ?? envelope,
        revision: envelope?.revision,
        ...(envelope?.delta ? { delta: envelope.delta } : {}),
        ...(envelope?.workspace ? { workspace: envelope.workspace } : {}),
      });
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id,
        revision: latest?.revision ?? 0,
        error: {
          code: (error as { code?: string })?.code || 'OPERATION_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  };

  const hostCall = async (command: string, args: Record<string, any> = {}): Promise<any> => {
    if (!ALLOWED_HOST_COMMANDS.has(command)) {
      throw new Error(`Blocked host command: ${command}`);
    }
    return coreApi.call(command, args);
  };

  const publish = (event: any) => {
    if (
      latest &&
      typeof event.revision === 'number' &&
      event.revision <= (latest.revision ?? 0) &&
      !event.resolution
    ) {
      return;
    }
    if (!latest || (typeof event.revision === 'number' && event.revision >= (latest.revision ?? 0))) {
      latest = event;
    }
    listeners.state.forEach((fn) => fn({ ...event, workspace: latest.workspace, revision: latest.revision }));
  };

  let bootstrapping:
    | Promise<{ workspace: any; dataPath: string; revision: number; backlinks?: Record<string, BacklinkEntry[]> }>
    | undefined;
  let prewarming: Promise<void> | undefined;
  let draftReading: Promise<any> | undefined;
  let warmedBootstrap:
    | { workspace: any; dataPath: string; revision: number; backlinks?: Record<string, BacklinkEntry[]> }
    | undefined;
  let warmedDraft: { loaded: boolean; value: any } | undefined;
  const readPreferredActivePageId = (): string | undefined => {
    try {
      if (typeof localStorage === 'undefined') return undefined;
      const raw = localStorage.getItem('aexus-mission-active-page');
      if (!raw) return undefined;
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'string' && parsed) return parsed;
      if (parsed && typeof parsed.activePageId === 'string' && parsed.activePageId) {
        return parsed.activePageId;
      }
    } catch {}
    return undefined;
  };
  const readDraftDeduped = () => {
    if (warmedDraft?.loaded) return Promise.resolve(warmedDraft.value);
    return (draftReading ||= call('fs.draft-read', {})
      .then((value) => {
        warmedDraft = { loaded: true, value };
        return value;
      })
      .finally(() => {
        draftReading = undefined;
      }));
  };
  const peekPrewarmed = (): PrewarmedMissionSnapshot | null => {
    if (!warmedBootstrap) return null;
    const workspace = latest?.workspace ?? warmedBootstrap.workspace;
    if (!workspace) return null;
    return {
      workspace,
      dataPath: warmedBootstrap.dataPath,
      version: APP_VERSION,
      ...(warmedDraft?.loaded ? { draft: { loaded: true, value: warmedDraft.value } } : {}),
      ...(warmedBootstrap.backlinks ? { backlinks: warmedBootstrap.backlinks } : {}),
    };
  };
  const bootstrap = (allowCached = false) => {
    if (allowCached && warmedBootstrap) {
      return Promise.resolve({
        ...warmedBootstrap,
        workspace: latest?.workspace ?? warmedBootstrap.workspace,
        revision: latest?.revision ?? warmedBootstrap.revision,
        backlinks: warmedBootstrap.backlinks ?? {},
      });
    }
    return (bootstrapping ||= (async () => {
      const preferredActivePageId = readPreferredActivePageId();
      const response = await rpc(
        'ui.bootstrap',
        preferredActivePageId ? { lite: true, preferredActivePageId } : { lite: true },
        crypto.randomUUID(),
        'none',
      );
      if (response.error) throw new Error(response.error.message);
      const parsed = JSON.parse(translateIncomingJsonString(String(response.result))) as {
        workspace: any;
        dataPath: string;
        revision: number;
        backlinks?: Record<string, BacklinkEntry[]>;
      };
      const normalizedBootstrap = {
        ...parsed,
        backlinks: parsed.backlinks || {},
      };
      warmedBootstrap = normalizedBootstrap;
      publish({
        type: 'state',
        workspace: normalizedBootstrap.workspace,
        revision: normalizedBootstrap.revision ?? response.revision,
      });
      return normalizedBootstrap;
    })().finally(() => {
      bootstrapping = undefined;
    }));
  };

  const refresh = () => bootstrap().then(() => latest);

  const apply = async (event: any) => {
    if (
      latest &&
      typeof event.revision === 'number' &&
      event.revision <= (latest.revision ?? 0) &&
      !event.resolution
    ) {
      return latest.workspace;
    }
    let workspace = applyWorkspaceDelta(latest?.workspace, event.delta);
    if (!workspace) {
      await refresh();
      workspace = applyWorkspaceDelta(latest?.workspace, event.delta);
    }
    if (workspace) publish({ ...event, type: 'state', workspace, revision: workspace.revision || event.revision });
    return workspace;
  };

  const api: NativeAPI['api'] = async (method, methodParams = {}, id: string = crypto.randomUUID()) => {
    const response = await rpc(method, methodParams, id);
    if (response.delta) {
      const workspace = await apply({
        type: 'delta',
        delta: response.delta,
        revision: response.revision,
        requestId: String(id),
        method,
      });
      return { ...response, workspace };
    }
    return response;
  };

  const call = async (method: string, methodParams: Record<string, any> = {}) => {
    const result = await api(method, methodParams);
    if (result.error) throw new Error(result.error.message);
    return result.result;
  };

  const receive = (rawEvent: any) => {
    const event = translateIncoming(rawEvent);
    if (event?.type === 'state') publish(event);
    else if (event?.type === 'delta') {
      if (bootstrapping) {
        void bootstrapping.then(() => apply(event)).catch(() => {});
      } else if (latest?.workspace) {
        void apply(event).catch(() => {});
      }
    } else if (event?.type === 'ui') listeners.ui.forEach((fn) => fn(event));
    else if (event?.type === 'agent') listeners.agent.forEach((fn) => fn(event));
  };

  coreApi.onEvent((event) => {
    if (event.channel === 'notebook:changed') {
      if (ready || warmedBootstrap || latest?.workspace) {
        receive(event.payload);
      }
      return;
    }
    if (!ready) return;
    if (FORWARDED_HOST_EVENTS.has(event.channel)) {
      listeners.hostEvent.forEach((fn) => fn({ channel: event.channel, payload: event.payload }));
    }
  });

  onPluginFlush(async () => {
    if (!ready) return;
    // Run in reverse registration order so leaf editors push pending keystrokes
    // into WorkspaceSync before WorkspaceProvider checkpoints and flushes to Core.
    for (const flush of [...listeners.flush].reverse()) {
      await flush();
    }
  });

  const on = (kind: 'state' | 'ui' | 'agent' | 'command' | 'hostEvent' | 'flush', fn: any) => {
    (listeners[kind] as Set<any>).add(fn);
    if (kind === 'state' && latest) queueMicrotask(() => fn(latest));
    return () => {
      (listeners[kind] as Set<any>).delete(fn);
    };
  };

  const workspaceURL = (relative: string) =>
    workspaceBaseUrl + relative.split('/').map(encodeURIComponent).join('/');

  const download = (href: string, name: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.click();
  };

  window.native = {
    startupContent: 'page',
    peekPrewarmed,
    rendererReady: async () => {
      await call('ui.register').catch(() => {});
      ready = true;
      listeners.ready.forEach((cb) => cb());
    },
    hostCall,
    onHostEvent: (fn) => on('hostEvent', fn),
    folderMode: true,
    hostAssistant: true,
    workspaceURL,
    api,
    onState: (fn) => on('state', fn),
    onUI: (fn) => on('ui', fn),
    onAgent: (fn) => on('agent', fn),
    onFlush: (fn) => on('flush', fn),
    onCommand: (fn) => on('command', fn),
    load: async () => {
      const snap = await bootstrap(true);
      return {
        workspace: snap.workspace,
        dataPath: snap.dataPath,
        version: APP_VERSION,
        backlinks: snap.backlinks || {},
      };
    },
    loadDraft: async () => {
      if (warmedDraft?.loaded) {
        const val = warmedDraft.value;
        warmedDraft = undefined;
        return val;
      }
      return readDraftDeduped().then((val) => {
        warmedDraft = undefined;
        return val;
      });
    },
    saveDraft: async (draft) => {
      warmedDraft = undefined;
      await call('fs.draft-write', { draft });
    },
    loadPageBlocks: async (pageIds) => {
      const res = await rpc('page.blocks', { pageIds }, crypto.randomUUID(), 'none');
      if (res.error) throw new Error(res.error.message);
      const data = res.result as { pages: Record<string, any[]>; revision: number };
      if (latest?.workspace && data?.pages) {
        latest.workspace = {
          ...latest.workspace,
          pages: latest.workspace.pages.map((p: any) => {
            if (!p._blocksDeferred || !Object.hasOwn(data.pages, p.id)) return p;
            const { _blocksDeferred: _d, _todos: _t, ...rest } = p;
            return { ...rest, blocks: data.pages[p.id] };
          }),
        };
      }
      return data;
    },
    save: async () => {
      throw new Error('Mission 笔记本通过 workspace.patch 增量保存');
    },
    saveAsset: async (name, bytes) => {
      const u8 = new Uint8Array(bytes);
      const chunks: string[] = [];
      for (let i = 0; i < u8.length; i += 32768) {
        chunks.push(String.fromCharCode(...u8.subarray(i, i + 32768)));
      }
      return call('fs.asset-upload', { name, contentBase64: btoa(chunks.join('')) });
    },
    uploadToSpace: async () => {
      throw new Error('请使用工作区文件或命令行上传附件');
    },
    revealSpace: async () => false,
    chooseEngine: async () => null,
    exportPage: async (pageId, type) => {
      const output = `Exports/${pageId}.${type}`;
      await call('file.export', { pageId, type, output });
      const rawTitle = latest?.workspace?.pages?.find((p: any) => p.id === pageId)?.title?.trim();
      const safeName = (rawTitle || pageId).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80) || pageId;
      download(workspaceURL(output), `${safeName}.${type}`);
      return true;
    },
    exportFile: async (name, content) => {
      const output = `Exports/${name.replace(/[\\/]/g, '-')}`;
      await call('fs.write', { path: output, content });
      download(workspaceURL(output), name);
      return true;
    },
    exportAsset: async (url, name) => {
      download(url, name);
      return true;
    },
    chooseImports: async () => [],
    importFiles: async () => [],
    exportBackup: async () => {
      throw new Error('请直接备份 ~/.aexus-bot/mission-notebook 目录');
    },
    importBackup: async () => {
      throw new Error('请直接恢复 ~/.aexus-bot/mission-notebook 目录');
    },
    revealData: async () => {},
    versions: (pageId) => call('history.list', { pageId }),
    snapshot: async (page, label) => {
      await call('history.snapshot', { pageId: page.id, ...(label ? { label } : {}) });
    },
    printPDF: async () => {
      window.print();
      return true;
    },
    setTheme: () => {
      /* Host document owns root data-theme; never mutate documentElement from Mission. */
    },
    openExternal: async (url) => {
      if (isHubEntityUri(url)) {
        const ref = parseHubEntityUri(url);
        if (ref) {
          await openHubEntity(ref, { mode: ref.kind === 'mission' ? 'jump' : 'peek' });
          return;
        }
      }
      await coreApi.call('external.open', { url }).catch(() => {});
    },
  };

  singletonHandle = {
    dispatchCommand: (command: string) => {
      listeners.command.forEach((fn) => fn(command));
    },
    isReady: () => ready,
    onReady: (cb: () => void) => {
      if (ready) queueMicrotask(cb);
      listeners.ready.add(cb);
      return () => {
        listeners.ready.delete(cb);
      };
    },
    prewarm: async () => {
      if (warmedBootstrap || ready) return;
      return (prewarming ||= Promise.all([
        bootstrap(false).catch(() => {}),
        readDraftDeduped().catch(() => {}),
      ])
        .then(() => undefined)
        .finally(() => {
          prewarming = undefined;
        }));
    },
    peekPrewarmed,
  };

  return singletonHandle;
}

export function peekPrewarmedMissionWorkspace(): PrewarmedMissionSnapshot | null {
  return singletonHandle?.peekPrewarmed?.() ?? null;
}
