import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import type { Duplex } from 'node:stream'
import type { ChatsLogger, ExtensionBridgeLike } from './types'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

type PendingRpc = {
  resolve: (value: any) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
  method: string
}

function encodeWsFrame(payload: Buffer | string, opcode = 0x1): Buffer {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8')
  const len = data.length
  let header: Buffer
  if (len < 126) {
    header = Buffer.alloc(2)
    header[0] = 0x80 | opcode
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, data])
}

/**
 * Zero-dependency RFC 6455 localhost WebSocket RPC bridge for the Aexus Bot Chats Chrome Extension.
 */
export class ExtensionBridgeServer extends EventEmitter implements ExtensionBridgeLike {
  private logger: ChatsLogger
  private socket: Duplex | null = null
  private buffer: Buffer = Buffer.alloc(0)
  private nextId = 1
  private pending = new Map<number, PendingRpc>()
  private httpServer: http.Server | null = null
  private _boundPort = 0
  public connected = false
  public listenError: string | null = null

  constructor({ logger = console }: { logger?: ChatsLogger } = {}) {
    super()
    this.logger = logger
  }

  get boundPort(): number {
    return this._boundPort
  }

  attach(httpServer: http.Server, pathName = '/ext-ws'): void {
    httpServer.on('upgrade', (req, socket) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      if (url.pathname !== pathName) {
        socket.destroy()
        return
      }

      const keyHeader = req.headers['sec-websocket-key']
      const key = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader
      if (!key) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')
        socket.destroy()
        return
      }

      const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64')
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n'),
      )

      this._bindSocket(socket)
    })
  }

  async listen(host = '127.0.0.1', port = 19527, pathName = '/ext-ws'): Promise<number> {
    if (this.httpServer) return this._boundPort
    this.listenError = null
    const server = http.createServer((_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'WebSocket endpoint only' }))
    })
    this.attach(server, pathName)

    return await new Promise<number>((resolve) => {
      const onError = (err: NodeJS.ErrnoException) => {
        this.listenError = err.message || String(err)
        this.logger.log(`[chats] Extension WS listen skipped on ${host}:${port} (${this.listenError})`)
        try {
          server.close()
        } catch {}
        this.httpServer = null
        this._boundPort = 0
        resolve(0)
      }
      server.once('error', onError)
      server.listen(port, host, () => {
        server.off('error', onError)
        server.on('error', (err) => {
          this.listenError = err.message
        })
        this.httpServer = server
        const addr = server.address() as net.AddressInfo | null
        this._boundPort = addr?.port ?? port
        resolve(this._boundPort)
      })
    })
  }

  private _cleanupSocket(socket: Duplex, reason = 'Chrome Extension disconnected'): void {
    if (this.socket !== socket) return
    this.connected = false
    this.socket = null
    this.buffer = Buffer.alloc(0)
    this._rejectAllPending(reason)
    this.emit('disconnected')
  }

  private _bindSocket(socket: Duplex): void {
    if (this.socket && this.socket !== socket) {
      try {
        this.socket.destroy()
      } catch {}
    }
    this.socket = socket
    this.buffer = Buffer.alloc(0)
    this.connected = true
    this.logger.log('[chats] Chrome Extension connected on /ext-ws (zero-Allow mode active)')

    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      this._drainFrames()
    })

    socket.on('end', () => {
      this._cleanupSocket(socket)
      try {
        socket.destroy()
      } catch {}
    })

    socket.on('close', () => {
      this._cleanupSocket(socket)
    })

    socket.on('error', () => {
      this._cleanupSocket(socket)
      try {
        socket.destroy()
      } catch {}
    })

    this.emit('connected')
  }

  private _drainFrames(): void {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]
      const b1 = this.buffer[1]
      const opcode = b0 & 0x0f
      const masked = Boolean(b1 & 0x80)
      let payloadLen = b1 & 0x7f
      let offset = 2

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return
        payloadLen = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return
        payloadLen = Number(this.buffer.readBigUInt64BE(2))
        offset = 10
      }

      const maskLen = masked ? 4 : 0
      if (this.buffer.length < offset + maskLen + payloadLen) return

      const maskKey = masked ? this.buffer.subarray(offset, offset + 4) : null
      const payload = Buffer.from(
        this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen),
      )
      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen)

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3]
        }
      }

      if (opcode === 0x8) {
        const sock = this.socket
        if (sock) {
          this._cleanupSocket(sock)
          if (!sock.destroyed) {
            let timer: ReturnType<typeof setTimeout> | null = null
            const destroyNow = () => {
              if (timer) {
                clearTimeout(timer)
                timer = null
              }
              try {
                if (!sock.destroyed) sock.destroy()
              } catch {}
            }
            timer = setTimeout(destroyNow, 50)
            timer.unref?.()
            try {
              if (sock.writable) {
                sock.once('finish', destroyNow)
                sock.end(encodeWsFrame(Buffer.alloc(0), 0x8))
              } else {
                destroyNow()
              }
            } catch {
              destroyNow()
            }
          }
        }
        return
      }
      if (opcode === 0x9) {
        try {
          this.socket?.write(encodeWsFrame(payload, 0xa))
        } catch {}
        continue
      }
      if (opcode === 0xa) {
        continue
      }
      if (opcode === 0x1) {
        this._handleTextMessage(payload.toString('utf8'))
      }
    }
  }

  private _handleTextMessage(raw: string): void {
    let msg: any
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }

    if (msg?.type === 'hello') {
      this.emit('hello', msg)
      return
    }
    if (msg?.type === 'heartbeat') {
      return
    }

    if (msg?.id !== undefined) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.ok === false) {
        entry.reject(new Error(msg.error || 'Extension RPC error'))
      } else {
        entry.resolve(msg.result)
      }
    }
  }

  private _rejectAllPending(reason: string): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(reason))
      this.pending.delete(id)
    }
  }

  rpc<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = 25000): Promise<T> {
    if (!this.connected || !this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('Aexus Bot Chrome Extension 未连接'))
    }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Extension RPC timed out: ${method}`))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer, method })
      try {
        this.socket!.write(encodeWsFrame(JSON.stringify({ id, method, params }), 0x1))
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async createTab(url = 'about:blank'): Promise<{ tabId: number; windowId?: number }> {
    return await this.rpc('createTab', { url }, 15000)
  }

  async navigateTab(
    tabId: number,
    url: string,
    opts: Record<string, unknown> = {},
  ): Promise<{ ok: boolean; url?: string }> {
    return await this.rpc('navigateTab', { tabId, url, ...opts }, 15000)
  }

  async closeTab(tabId: number): Promise<unknown> {
    return await this.rpc('closeTab', { tabId }, 8000).catch(() => {})
  }

  async cleanupTabs(): Promise<unknown> {
    if (!this.connected) return
    return await this.rpc('cleanupTabs', {}, 8000).catch(() => {})
  }

  async reloadExtension(): Promise<unknown> {
    if (!this.connected) return { ok: false, error: 'Extension not connected' }
    return await this.rpc('reloadExtension', {}, 5000).catch(() => ({ ok: true }))
  }

  async setConfig(config: { wsPort?: number | null; wsUrl?: string | null }): Promise<{ ok: boolean }> {
    return await this.rpc('setConfig', config, 5000)
  }

  async tabOp<T = any>(
    tabId: number,
    op: string,
    params: Record<string, unknown> = {},
    timeoutMs = 25000,
  ): Promise<T> {
    const res = await this.rpc<{ ok?: boolean; error?: string; data?: T }>(
      'tabOp',
      { tabId, op, params },
      timeoutMs,
    )
    if (res && res.ok === false) {
      throw new Error(res.error || `tabOp failed: ${op}`)
    }
    return res?.data as T
  }

  close(): void {
    this._rejectAllPending('Server shutting down')
    if (this.socket) {
      try {
        this.socket.destroy()
      } catch {}
      this.socket = null
    }
    this.connected = false
    if (this.httpServer) {
      const srv = this.httpServer
      this.httpServer = null
      this._boundPort = 0
      try {
        srv.close()
      } catch {}
    }
  }
}
