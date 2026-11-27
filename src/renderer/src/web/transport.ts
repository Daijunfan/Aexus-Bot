import { translate as uiText } from '../i18n'
import type { AgentsApi } from '../api'
import { showPlugin, closePlugin, applyPluginState, synchronizePluginWindows } from './windows'
import { chooseServerFolder } from './folders'
import { flushPlugins } from '../plugins'

type Event = { channel: string; payload: any }
export type WebConnectionState = {
  authenticated: boolean
  connected: boolean
  checking: boolean
  server?: { os: string; hostname: string }
  error?: string
}

let csrf = ''
let connection: WebConnectionState = { authenticated: false, connected: false, checking: true }
let socket: WebSocket | undefined
let retry: ReturnType<typeof setTimeout> | undefined
let webApi: AgentsApi | undefined
let connectedBefore = false
let lastEventSeq = 0
let reconnectAttempt = 0
let reconnectInflight = false

const events = new Set<(event: Event) => void>()
const ui = new Set<(request: any) => void>()
const stateListeners = new Set<(state: WebConnectionState) => void>()

const lifecycle = (window as any).agentsDesktopLifecycle as
  | {
      ready: () => void
      onRequest: (fn: (value: any) => void) => () => void
      answer: (value: any) => void
      onVisibility: (fn: (value: any) => void) => () => void
    }
  | undefined

let clientId = sessionStorage.getItem('aexus-bot-client') ?? crypto.randomUUID()
sessionStorage.setItem('aexus-bot-client', clientId)

function update(patch: Partial<WebConnectionState>): void {
  const authChanged = patch.authenticated !== undefined && patch.authenticated !== connection.authenticated
  connection = { ...connection, ...patch }
  if (authChanged) {
    for (const listener of events) {
      listener({ channel: 'client:authentication', payload: { authenticated: connection.authenticated } })
    }
  }
  if (patch.authenticated === false && webApi) synchronizePluginWindows([], webApi)
  for (const listener of stateListeners) listener(connection)
}

export function onWebState(listener: (state: WebConnectionState) => void): () => void {
  stateListeners.add(listener)
  listener(connection)
  return () => {
    stateListeners.delete(listener)
  }
}

async function request(url: string, options: RequestInit = {}): Promise<any> {
  const response = await fetch(url, { ...options, credentials: 'same-origin' })
  let reply: any
  try {
    reply = await response.json()
  } catch {
    throw Error(uiText('The Core returned an invalid response'))
  }
  if (!response.ok || reply.ok === false) {
    if (response.status === 401) update({ authenticated: false, connected: false })
    throw Object.assign(Error(reply.error ?? uiText('Request failed')), {
      code: reply.code,
      status: response.status,
    })
  }
  return reply.data
}

function dispatchIncomingEvent(item: { channel: string; payload: any; seq?: number }): void {
  if (typeof item.seq === 'number' && item.seq > lastEventSeq) lastEventSeq = item.seq
  if (item.channel === 'plugin:windows' && webApi) synchronizePluginWindows(item.payload, webApi)
  for (const listener of events) listener(item)
}

async function probeAndConnect(): Promise<void> {
  if (reconnectInflight || !connection.authenticated) return
  if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  reconnectInflight = true
  try {
    const data = await request('/api/bootstrap')
    csrf = data.csrf
    update({ authenticated: true, server: data.server })
  } catch {
    // Bootstrap turns expired/restarted server sessions into a login prompt. No task is replayed.
  } finally {
    reconnectInflight = false
  }
  if (connection.authenticated) connect()
}

function scheduleReconnect(): void {
  if (!connection.authenticated) return
  clearTimeout(retry)
  const delay = Math.min(15000, 1000 * Math.pow(2, Math.min(reconnectAttempt, 4))) + Math.floor(Math.random() * 400)
  reconnectAttempt++
  retry = setTimeout(() => {
    retry = undefined
    void probeAndConnect()
  }, delay)
}

export function reconnectWebNow(): void {
  if (!connection.authenticated || connection.connected) return
  if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return
  clearTimeout(retry)
  retry = undefined
  reconnectAttempt = 0
  void probeAndConnect()
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (connection.authenticated && !connection.connected) reconnectWebNow()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && connection.authenticated && !connection.connected) {
      reconnectWebNow()
    }
  })
  window.addEventListener('aexus:web-logout', () => {
    void logoutWeb().catch(() => {})
  })
}

function connect(): void {
  if (!connection.authenticated || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) {
    return
  }
  const url = new URL('/api/events', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('client', clientId)
  url.searchParams.set('batch', '1')
  if (lastEventSeq > 0) url.searchParams.set('since', String(lastEventSeq))
  const current = new WebSocket(url)
  socket = current
  current.onmessage = (event) => {
    let value: any
    try {
      value = JSON.parse(event.data)
    } catch {
      return
    }
    if (value.type === 'ready') {
      reconnectAttempt = 0
      if (typeof value.seq === 'number' && value.seq > lastEventSeq) lastEventSeq = value.seq
      const reconnect = connectedBefore
      connectedBefore = true
      update({ connected: true, error: undefined })
      if (reconnect) {
        for (const listener of events) listener({ channel: 'client:connected', payload: {} })
      }
    } else if (value.type === 'events' && Array.isArray(value.events)) {
      for (const item of value.events) dispatchIncomingEvent(item)
      if (typeof value.seq === 'number' && value.seq > lastEventSeq) lastEventSeq = value.seq
    } else if (value.type === 'event') {
      dispatchIncomingEvent(value)
    } else if (value.type === 'ui:request') {
      for (const listener of ui) listener(value)
    }
  }
  current.onclose = (event) => {
    if (socket !== current) return
    socket = undefined
    update({ connected: false })
    if (event.code === 4001) {
      csrf = ''
      lastEventSeq = 0
      reconnectAttempt = 0
      update({ authenticated: false })
      return
    }
    if (event.code === 4000) {
      clientId = crypto.randomUUID()
      sessionStorage.setItem('aexus-bot-client', clientId)
      connect()
      return
    }
    if (connection.authenticated) {
      scheduleReconnect()
    }
  }
  current.onerror = () => current.close()
}

let starting: Promise<void> | undefined
export function initializeWeb(): Promise<void> {
  return (starting ??= (async () => {
    try {
      const data = await request('/api/bootstrap')
      csrf = data.csrf
      update({ authenticated: true, checking: false, server: data.server })
      connect()
    } catch {
      update({ authenticated: false, checking: false })
    }
  })())
}

export async function loginWeb(token: string): Promise<void> {
  const result = await request('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  csrf = result.csrf
  const data = await request('/api/bootstrap')
  update({ authenticated: true, checking: false, server: data.server, error: undefined })
  connect()
}

export async function logoutWeb(): Promise<void> {
  await flushPlugins()
  await request('/api/logout', { method: 'POST', headers: headers(), body: '{}' })
  csrf = ''
  socket?.close()
  clearTimeout(retry)
  retry = undefined
  update({ authenticated: false, connected: false })
}

const headers = () => ({
  'content-type': 'application/json',
  'x-agents-csrf': csrf,
  'x-agents-client': clientId,
  'x-request-id': crypto.randomUUID(),
})

export function createWebApi(): AgentsApi {
  const api: AgentsApi = {
    mode: 'web',
    get platform() {
      return connection.server?.os as 'macos' | 'linux' | 'windows' | undefined
    },
    filePath: () => '',
    rendererReady: () => lifecycle?.ready(),
    async snapshot(cmd, args, base) {
      if (!connection.authenticated) throw Error(uiText('Sign in to the Core service first'))
      try {
        return await request('/api/rpc', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ cmd, args, snapshot: { version: 1, base } }),
        })
      } catch (error) {
        if (error instanceof TypeError) {
          throw Error(uiText('Connection lost. The outcome is unknown; check task status before resubmitting.'))
        }
        throw error
      }
    },
    async call(cmd, args) {
      if (!connection.authenticated) throw Error(uiText('Sign in to the Core service first'))
      if (
        !connection.connected &&
        ((cmd.startsWith('view.') && !['view.get', 'view.list'].includes(cmd)) ||
          ['plugin.open', 'plugin.dismiss'].includes(cmd))
      ) {
        throw Error(uiText('Reconnect to Core before changing views. Your current input is retained.'))
      }
      if (cmd === 'workspace.choose') return (await chooseServerFolder(api, String(args?.path ?? ''))) as any
      if (cmd === 'plugin.dismiss') await closePlugin(String(args?.id), false)
      let result: any
      try {
        result = await request('/api/rpc', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ cmd, args }),
        })
      } catch (error) {
        if (error instanceof TypeError) {
          throw Error(uiText('Connection lost. The outcome is unknown; check task status before resubmitting.'))
        }
        throw error
      }
      if (cmd === 'plugin.open') showPlugin(result, api)
      if (cmd === 'plugin.dismiss') await closePlugin(String(args?.id), true)
      if (cmd === 'plugin.place' || cmd === 'plugin.mode') applyPluginState([result])
      return result
    },
    onEvent: (handler) => {
      events.add(handler)
      const off = lifecycle?.onVisibility(handler)
      return () => {
        events.delete(handler)
        off?.()
      }
    },
    onUiRequest: (handler) => {
      ui.add(handler)
      const off = lifecycle?.onRequest(handler)
      return () => {
        ui.delete(handler)
        off?.()
      }
    },
    answerUi: (answer) => {
      if (answer.id.startsWith('native:')) {
        lifecycle?.answer(answer)
        return
      }
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ui:response', ...answer }))
    },
    async openExternal(value) {
      const url = new URL(value)
      if (!['http:', 'https:'].includes(url.protocol)) throw Error('Only HTTP(S) links are supported')
      window.open(url.href, '_blank', 'noopener,noreferrer')
    },
  }
  webApi = api
  return api
}
