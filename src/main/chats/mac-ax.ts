import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ChatTransportTrace } from '../../shared/chats'
import { applicationRoot } from '../resources'
import { withProviderSend } from './provider-send'
import { computeDelta } from './adapters/base'

type NativePage = {
  url: string; token?: string; hasInput: boolean; isGenerating: boolean
  count: number; lastText: string; userCount: number; lastUser: string
}
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

export class MacAxRelay {
  private process?: ChildProcessWithoutNullStreams
  private sequence = 0
  private pending = new Map<number, Pending>()
  busy = false

  private get executable() {
    if (process.platform !== 'darwin') return undefined
    const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    const packaged = resources && join(resources, 'chats-ax', 'aexus-chats-ax')
    if (packaged && existsSync(packaged)) return packaged
    const development = join(applicationRoot(), 'build', 'chats-ax', 'aexus-chats-ax')
    return existsSync(development) ? development : undefined
  }

  get available() { return this.executable !== undefined }

  private start() {
    if (this.process) return this.process
    const executable = this.executable
    if (!executable) throw Error('Mac Accessibility is available in the macOS Aexus desktop build.')
    const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.process = child
    child.stderr.resume()
    const input = createInterface({ input: child.stdout })
    input.on('line', (line) => {
      if (!line.trim()) return
      let message: { id: number; error?: string; result: unknown }
      try {
        message = JSON.parse(line) as { id: number; error?: string; result: unknown }
      } catch {
        return
      }
      const waiter = this.pending.get(message.id)
      if (!waiter) return
      this.pending.delete(message.id)
      globalThis.clearTimeout(waiter.timer)
      if (message.error) waiter.reject(Error(message.error))
      else waiter.resolve(message.result)
    })
    const finish = () => {
      if (this.process !== child) return
      this.process = undefined
      input.close()
      for (const waiter of this.pending.values()) {
        globalThis.clearTimeout(waiter.timer)
        waiter.reject(Error('The Mac Accessibility helper stopped.'))
      }
      this.pending.clear()
    }
    child.once('error', finish)
    child.once('close', finish)
    child.stdin.on('error', finish)
    return child
  }

  private async call<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
    const child = this.start()
    const id = ++this.sequence
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error('Mac Accessibility timed out. Check the selected Chrome conversation.'))
      }, 8500)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(JSON.stringify({ id, op, ...params }) + '\n')
    })
  }

  async status(prompt = false) {
    if (!this.available) return { available: false, trusted: false, chromeRunning: false }
    return { available: true, ...await this.call<{ trusted: boolean; chromeRunning: boolean }>('status', { prompt }) }
  }

  close() { this.process?.stdin.end() }

  async run({ expectedUrl, startUrl, text, signal, onStatus, onChunk, remember, trace }: {
    expectedUrl?: string; startUrl: string; text: string; signal: AbortSignal
    onStatus: (phase: string) => void; onChunk: (delta: string, fullText: string) => void
    remember?: (url: string) => void; trace: ChatTransportTrace
  }): Promise<{ fullText: string; currentUrl: string }> {
    if (this.busy) throw Error('Mac Accessibility is already reading a conversation in Chrome.')
    this.busy = true
    let token: string | undefined
    let pressed = false
    let stopRequest: Promise<unknown> | undefined
    const stop = () => {
      if (pressed && token) stopRequest = this.call('stop', { token }).catch(() => {})
    }
    signal.addEventListener('abort', stop, { once: true })
    const tick = (phase: ChatTransportTrace['steps'][number]['phase']) => {
      trace.steps.push({ phase, ms: Math.round(performance.now() - started) })
    }
    const started = performance.now()
    const normalUrl = (url: string) => url.replace(/[#?].*$/, '').replace(/\/$/, '')
    const sameText = (value: string) => value.replace(/\s+/g, ' ').trim()
    try {
      onStatus('正在读取 Chrome 无障碍树…')
      const before = await this.call<NativePage>('bind')
      token = before.token
      signal.throwIfAborted()
      if (!token || !before.hasInput || normalUrl(before.url) !== normalUrl(expectedUrl ?? startUrl) ||
          !expectedUrl && (before.count > 0 || before.userCount > 0)) {
        throw Error(expectedUrl ? 'Select the linked ChatGPT conversation in Chrome.' : 'Select a new empty ChatGPT conversation in Chrome.')
      }
      if (before.isGenerating) throw Error('Wait for the current ChatGPT reply before sending.')
      tick('target-ready')
      await withProviderSend('chatgpt', () => {
        pressed = true
        return this.call('send', { token, url: before.url, text })
      }, signal)
      onStatus('waiting_reply')
      let accepted = false
      let lastText = ''
      let lastUpdate = performance.now()
      let lastGenerating = 0
      for (;;) {
        signal.throwIfAborted()
        const current = await this.call<NativePage>('snapshot', { token })
        signal.throwIfAborted()
        const now = performance.now()
        if (!accepted) {
          accepted = current.userCount > before.userCount && sameText(current.lastUser) === sameText(text)
          if (accepted) tick('submitted')
          else if (now - started > 12000) throw Error('Chrome did not confirm the posted user message. Check the webpage before retrying.')
        }
        if (accepted && normalUrl(current.url) !== normalUrl(startUrl)) remember?.(current.url)
        if (current.isGenerating) lastGenerating = now
        if (accepted && current.count > before.count && current.lastText && current.lastText !== lastText) {
          if (!lastText) tick('first-reply')
          onChunk(computeDelta(lastText, current.lastText), current.lastText)
          lastText = current.lastText
          lastUpdate = now
          trace.updates += 1
        }
        if (lastText && !current.isGenerating && now - Math.max(lastUpdate, lastGenerating) >= (lastGenerating ? 1150 : 2300)) {
          tick('complete')
          return { fullText: lastText, currentUrl: current.url }
        }
        if (now - started >= 180000 || (!lastText && now - started >= 45000)) throw Error('ChatGPT did not complete the Accessibility reply in time.')
        await sleep(130, undefined, { signal })
      }
    } finally {
      signal.removeEventListener('abort', stop)
      await stopRequest
      if (token && this.process) await this.call('release', { token }).catch(() => {})
      this.busy = false
    }
  }
}
