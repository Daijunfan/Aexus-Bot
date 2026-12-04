import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { ChatsConfig, ChatsLogger } from './types'
import { discoverChromeProfile } from './profile-sync'

const execFileAsync = promisify(execFile)

/** Start only an existing browser profile in which this copy of the relay is enabled. */
export async function wakeChromeRelay(config: ChatsConfig): Promise<boolean> {
  const discovery = await discoverChromeProfile(config.chromeUserDataDir, config.accountEmail)
  const profiles = config.chromeProfile ? [config.chromeProfile] : config.accountEmail
    ? (discovery.foundExactMatch ? [discovery.profileDir] : [])
    : [...new Set([discovery.profileDir, ...discovery.profiles.map(p => p.dirName)])]
  for (const profile of profiles) {
    if (path.basename(profile) !== profile || profile === '.' || profile === '..') continue
    const dir = path.join(config.chromeUserDataDir, profile)
    // Secure Preferences owns extension registrations on macOS and Windows.
    let registered = false
    for (const name of ['Secure Preferences', 'Preferences']) {
      let settings: Record<string, { path?: string; state?: number; disable_reasons?: number | number[] }>
      try { settings = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')).extensions?.settings || {} }
      catch { continue }
      const relay = Object.values(settings).find(entry => entry.path && path.resolve(dir, entry.path) === path.resolve(config.extensionDir))
      if (!relay) continue
      const reasons = relay.disable_reasons
      registered = relay.state !== 0 && !(Array.isArray(reasons) ? reasons.length : reasons)
      break
    }
    if (!registered) continue
    const args = [`--user-data-dir=${config.chromeUserDataDir}`, `--profile-directory=${profile}`, '--no-startup-window']
    if (process.platform === 'darwin') {
      const bundle = path.resolve(config.chromeExecutable, '../../..')
      await execFileAsync('/usr/bin/open', ['-g', '-j', '-a', bundle, '--args', ...args], {timeout: 5000})
    } else {
      const child = spawn(config.chromeExecutable, args, {detached: true, stdio: 'ignore', windowsHide: true})
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
      child.unref()
    }
    return true
  }
  return false
}

/**
 * Read Chrome's active DevToolsActivePort file (read-only) to connect to the
 * user's live Chrome via hidden targets (`Target.createTarget({ hidden: true })`).
 */
export async function readLiveDevToolsEndpoint(chromeUserDataDir: string): Promise<string | null> {
  const portFile = path.join(chromeUserDataDir, 'DevToolsActivePort')
  try {
    const raw = await fs.readFile(portFile, 'utf8')
    const [portLine, pathLine] = raw.trim().split('\n')
    const port = Number(portLine?.trim())
    const wsPath = pathLine?.trim()
    if (!Number.isInteger(port) || port <= 0 || !wsPath || !wsPath.startsWith('/')) {
      return null
    }
    return `ws://127.0.0.1:${port}${wsPath}`
  } catch {
    return null
  }
}

/**
 * Verify via OS process inspection that a PID belongs strictly to our own headless Chrome relay
 * (matching both --headless=new and our relayProfileDir) before terminating it.
 */
async function isOwnHeadlessChromeProcess(pid: number, relayProfileDir: string): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
        ],
        { timeout: 3000 },
      )
      const cmd = stdout.trim()
      return Boolean(cmd && cmd.includes('--headless=new') && cmd.includes(`--user-data-dir=${relayProfileDir}`))
    }
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'command='], { timeout: 3000 })
    const cmd = stdout.trim()
    if (!cmd) return false
    return cmd.includes('--headless=new') && cmd.includes(`--user-data-dir=${relayProfileDir}`)
  } catch {
    return false
  }
}

export async function reapStaleHeadlessChrome(pidFilePath: string, relayProfileDir: string): Promise<boolean> {
  let raw: string
  try {
    raw = await fs.readFile(pidFilePath, 'utf8')
  } catch {
    return false
  }

  let pid = Number.NaN
  try {
    const parsed = JSON.parse(raw)
    pid = Number(parsed?.pid)
  } catch {
    pid = Number(raw.trim())
  }

  if (await isOwnHeadlessChromeProcess(pid, relayProfileDir)) {
    try {
      process.kill(pid, 'SIGTERM')
      await new Promise((r) => setTimeout(r, 400))
      if (await isOwnHeadlessChromeProcess(pid, relayProfileDir)) {
        process.kill(pid, 'SIGKILL')
      }
    } catch {
      // Already exited
    }
  }

  await fs.rm(pidFilePath, { force: true }).catch(() => {})
  return true
}

export class HeadlessChromeLauncher {
  private readonly chromeExecutable: string
  private readonly relayProfileDir: string
  private readonly pidFilePath: string
  private readonly logger: ChatsLogger
  private child: ChildProcess | null = null
  public wsEndpoint: string | null = null
  public profileDir: string | null = null
  public running = false

  constructor({
    chromeExecutable,
    relayProfileDir,
    pidFilePath,
    logger = console,
  }: {
    chromeExecutable: string
    relayProfileDir: string
    pidFilePath: string
    logger?: ChatsLogger
  }) {
    this.chromeExecutable = chromeExecutable
    this.relayProfileDir = relayProfileDir
    this.pidFilePath = pidFilePath
    this.logger = logger
  }

  async start(
    profileDir = 'Default',
    { timeoutMs = 15000 }: { timeoutMs?: number } = {},
  ): Promise<{ wsEndpoint: string; pid: number | undefined }> {
    if (this.running && this.child && !this.child.killed && this.wsEndpoint) {
      return { wsEndpoint: this.wsEndpoint, pid: this.child.pid }
    }

    if (!this.chromeExecutable || !fsSync.existsSync(this.chromeExecutable)) {
      throw new Error(`Chrome executable not found at ${this.chromeExecutable}`)
    }

    await reapStaleHeadlessChrome(this.pidFilePath, this.relayProfileDir)
    await fs.mkdir(path.dirname(this.pidFilePath), { recursive: true })

    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--window-size=1440,900',
      `--user-data-dir=${this.relayProfileDir}`,
      `--profile-directory=${profileDir}`,
      'about:blank',
    ]

    this.profileDir = profileDir
    const child = spawn(this.chromeExecutable, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    })
    this.child = child

    await fs.writeFile(
      this.pidFilePath,
      JSON.stringify({
        pid: child.pid,
        relayProfileDir: this.relayProfileDir,
        profileDir,
        startedAt: Date.now(),
      }),
      'utf8',
    )

    const wsEndpoint = await new Promise<string>((resolve, reject) => {
      let stderrBuf = ''
      let settled = false

      const timer = setTimeout(async () => {
        if (settled) return
        try {
          const portFile = path.join(this.relayProfileDir, 'DevToolsActivePort')
          const content = await fs.readFile(portFile, 'utf8')
          const [portLine, pathLine] = content.trim().split('\n')
          if (portLine && pathLine) {
            settled = true
            resolve(`ws://127.0.0.1:${portLine.trim()}${pathLine.trim()}`)
            return
          }
        } catch {
          // ignore
        }
        settled = true
        reject(
          new Error(
            `Timed out waiting for headless Chrome DevTools endpoint. stderr: ${stderrBuf.slice(-500)}`,
          ),
        )
      }, timeoutMs)

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        stderrBuf += text
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
        if (match && !settled) {
          settled = true
          clearTimeout(timer)
          resolve(match[1])
        }
      })

      child.once('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      })

      child.once('exit', (code, signal) => {
        this.running = false
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(
            new Error(
              `Headless Chrome exited prematurely (code=${code}, signal=${signal}). stderr: ${stderrBuf.slice(-500)}`,
            ),
          )
        }
      })
    })

    this.wsEndpoint = wsEndpoint
    this.running = true
    this.logger.log(`[chats] Headless Chrome started (profile=${profileDir})`)
    return { wsEndpoint, pid: child.pid }
  }

  async stop(): Promise<void> {
    const child = this.child
    this.child = null
    this.wsEndpoint = null
    this.running = false

    if (child && !child.killed && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // ignore
          }
          resolve()
        }, 2000)

        child.once('exit', () => {
          clearTimeout(killTimer)
          resolve()
        })

        try {
          child.kill('SIGTERM')
        } catch {
          clearTimeout(killTimer)
          resolve()
        }
      })
    }

    await fs.rm(this.pidFilePath, { force: true }).catch(() => {})
  }
}
