import { EventEmitter } from 'node:events'
import type { CDPClientLike } from './types'

type PendingCdp = {
  resolve: (value: any) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
  method: string
}

type WebSocketConstructor = new (url: string) => any

/**
 * Lightweight zero-dependency Chrome DevTools Protocol (CDP) client
 * built on Node 22+ native WebSocket. Supports flattened target sessions.
 */
export class CDPClient extends EventEmitter implements CDPClientLike {
  public readonly wsUrl: string
  private readonly WebSocketImpl: WebSocketConstructor
  private ws: any = null
  private nextId = 1
  private pending = new Map<number, PendingCdp>()
  public connected = false
  private closing = false

  constructor(wsUrl: string, { WebSocketImpl = globalThis.WebSocket }: { WebSocketImpl?: WebSocketConstructor } = {}) {
    super()
    this.wsUrl = wsUrl
    this.WebSocketImpl = WebSocketImpl
  }

  async connect(timeoutMs = 10000): Promise<void> {
    if (this.connected && this.ws) return
    this.closing = false

    await new Promise<void>((resolve, reject) => {
      const ws = new this.WebSocketImpl(this.wsUrl)
      this.ws = ws
      let settled = false

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          reject(new Error(`CDP WebSocket connection timed out: ${this.wsUrl}`))
        }
      }, timeoutMs)
      timer.unref?.()

      const onOpen = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.connected = true
        resolve()
      }

      const onError = (err: unknown) => {
        if (this.closing) return
        const error = err instanceof Error ? err : new Error((err as { message?: string })?.message || 'CDP WebSocket error')
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(error)
        } else if (this.listenerCount('error') > 0) {
          this.emit('error', error)
        }
      }

      const onMessage = (event: any) => {
        const raw = typeof event === 'string' ? event : event?.data ?? event
        let msg: any
        try {
          msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'))
        } catch {
          return
        }
        this._handleMessage(msg)
      }

      const onClose = () => {
        this.connected = false
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer)
          entry.reject(new Error('CDP WebSocket closed'))
          this.pending.delete(id)
        }
        this.emit('close')
      }

      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener('open', onOpen)
        ws.addEventListener('error', onError)
        ws.addEventListener('message', onMessage)
        ws.addEventListener('close', onClose)
      } else {
        ws.on('open', onOpen)
        ws.on('error', onError)
        ws.on('message', onMessage)
        ws.on('close', onClose)
      }
    })
  }

  private _handleMessage(msg: any): void {
    if (msg?.id !== undefined) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) {
        const err = new Error(
          `CDP error (${entry.method}): ${msg.error.message || JSON.stringify(msg.error)}`,
        ) as Error & { cdpCode?: unknown }
        err.cdpCode = msg.error.code
        entry.reject(err)
      } else {
        entry.resolve(msg.result ?? {})
      }
      return
    }

    if (msg?.method) {
      this.emit('event', msg)
      this.emit(msg.method, msg.params ?? {}, msg.sessionId ?? null)
      if (msg.sessionId) {
        this.emit(`${msg.sessionId}:${msg.method}`, msg.params ?? {})
      }
    }
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId: string | null = null,
    timeoutMs = 20000,
  ): Promise<any> {
    if (!this.ws || !this.connected) {
      return Promise.reject(new Error('CDP client is not connected'))
    }

    const id = this.nextId++
    const payload: Record<string, unknown> = { id, method, params }
    if (sessionId) {
      payload.sessionId = sessionId
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP command timed out: ${method}`))
      }, timeoutMs)
      timer.unref?.()

      this.pending.set(id, { resolve, reject, timer, method })
      try {
        this.ws.send(JSON.stringify(payload))
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async ensureHiddenActive(
    sessionId: string,
    viewport: { width: number; height: number; deviceScaleFactor: number; mobile: boolean } | null = null,
  ): Promise<void> {
    const vp = viewport ?? { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }
    await this.send('Emulation.setDeviceMetricsOverride', vp, sessionId).catch(() => {})
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {})
    await this.send('Page.setWebLifecycleState', { state: 'active' }, sessionId).catch(() => {})
  }

  async createPageSession(
    url = 'about:blank',
    {
      hidden = false,
      viewport = null,
    }: {
      hidden?: boolean
      viewport?: { width: number; height: number; deviceScaleFactor: number; mobile: boolean } | null
    } = {},
  ): Promise<{ targetId: string; sessionId: string }> {
    const createParams = hidden ? { url, hidden: true } : { url }
    const { targetId } = await this.send('Target.createTarget', createParams)
    const { sessionId } = await this.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    })
    await this.send('Page.enable', {}, sessionId)
    await this.send('Runtime.enable', {}, sessionId)
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId).catch(() => {})
    if (hidden) {
      await this.ensureHiddenActive(sessionId, viewport)
    }
    return { targetId, sessionId }
  }

  async pressEscape(sessionId: string): Promise<void> {
    await this.send(
      'Input.dispatchKeyEvent',
      { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 },
      sessionId,
    ).catch(() => {})
    await this.send(
      'Input.dispatchKeyEvent',
      { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 },
      sessionId,
    ).catch(() => {})
  }

  async clickAt(sessionId: string, x: number, y: number): Promise<void> {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    await this.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 },
      sessionId,
    ).catch(() => {})
    await this.send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x, y, button: 'left', clickCount: 1 },
      sessionId,
    )
    await this.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 },
      sessionId,
    )
  }

  async evaluate<T = any>(
    sessionId: string,
    expression: string,
    { awaitPromise = true, timeoutMs = 15000 }: { awaitPromise?: boolean; timeoutMs?: number } = {},
  ): Promise<T> {
    const result = await this.send(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise,
      },
      sessionId,
      timeoutMs,
    )
    if (result?.exceptionDetails) {
      const desc =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        'JS evaluation exception'
      throw new Error(desc)
    }
    return result?.result?.value as T
  }

  async navigate(
    sessionId: string,
    url: string,
    { waitMs = 900, maxLoadWaitMs = 4500 }: { waitMs?: number; maxLoadWaitMs?: number } = {},
  ): Promise<void> {
    const loadPromise = new Promise<void>((resolve) => {
      const loadEvt = `${sessionId}:Page.loadEventFired`
      const domEvt = `${sessionId}:Page.domContentEventFired`
      const done = () => {
        clearTimeout(timer)
        this.off(loadEvt, done)
        this.off(domEvt, done)
        resolve()
      }
      const timer = setTimeout(done, maxLoadWaitMs)
      timer.unref?.()
      this.on(loadEvt, done)
      this.on(domEvt, done)
    })

    await this.send('Page.navigate', { url }, sessionId)
    await loadPromise
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs))
    }
  }

  async insertText(sessionId: string, text: string): Promise<void> {
    await this.send('Input.insertText', { text }, sessionId)
  }

  async pressEnter(sessionId: string, { modifiers = 0 }: { modifiers?: number } = {}): Promise<void> {
    await this.send(
      'Input.dispatchKeyEvent',
      {
        type: 'keyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        modifiers,
      },
      sessionId,
    )
    await this.send(
      'Input.dispatchKeyEvent',
      {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        modifiers,
      },
      sessionId,
    )
  }

  async closeTarget(targetId: string): Promise<void> {
    if (!targetId || !this.connected) return
    await this.send('Target.closeTarget', { targetId }).catch(() => {})
  }

  async close(): Promise<void> {
    this.closing = true
    this.connected = false
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
  }
}
