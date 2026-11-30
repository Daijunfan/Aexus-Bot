import {validateDelegation} from '../authorization'
import type {Delegation} from '../../shared/management'
import type { ScheduledAction } from '../../shared/scheduler'
import { ensureChannelContent, refreshChannelSummaries } from '../channel-content'
import { channelStorageSettings, waitForChannelStorageCollectorOnline } from '../channel-storage-transport'
import { dispatchPool } from '../dispatch-pool'
import { readStoreReadOnly } from '../store'
import { transcriptItemsReadOnly } from '../transcripts'
import { startSession, getLive, sessionInfo, reserveEmployee, onSessionEvent, sendMessage, setPlanMode, setFastMode, setModel, setEffort, setThinking, closeSession } from '../sessions'

const REFERENCES_CHANNEL_RE = /\bnc_[0-9a-z_-]{4,}\b|\bchannel(?:\.|\s+)(?:fetch-text|fetch-images|search|sources|context|posts|timeline|post|save)\b|\bfetch(?:img)?_cst\.py\b/i

async function warmChannelStorageForScheduledAction(action: ScheduledAction, signal: AbortSignal): Promise<void> {
  if (!channelStorageSettings()) return
  if (!action.channelId && !REFERENCES_CHANNEL_RE.test(action.prompt)) return
  const online = await waitForChannelStorageCollectorOnline(signal, 35000)
  signal.throwIfAborted()
  if (!online) return
  await ensureChannelContent().catch(() => {})
  signal.throwIfAborted()
  await refreshChannelSummaries(true).catch(() => {})
}

export type ScheduledTaskOutcome = {
  sessionId?: string
  messageId?: string
  digest?: string
  fullText?: string
}

function extractTurnDigest(employeeId: string, previousAssistantId?: string): Omit<ScheduledTaskOutcome,'sessionId'> {
  try {
    const items = transcriptItemsReadOnly(employeeId)
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (item.role === 'user') break
      if (item.role !== 'assistant') continue
      if (previousAssistantId && item.id === previousAssistantId) break
      const rawText = item.blocks
        .filter((b): b is Extract<import('../../shared/types').Block, { kind: 'text' }> => b.kind === 'text' && Boolean(b.text.trim()))
        .map((b) => b.text.trim())
        .join('\n\n')
        .trim()
      if (!rawText) continue
      const chars = Array.from(rawText)
      const digest = chars.length > 1600 ? chars.slice(0, 1600).join('').trimEnd() + '…' : rawText
      return { messageId: item.id, digest, fullText:rawText }
    }
  } catch {
    /* ignore transcript inspection failure */
  }
  return {}
}

/** A scheduled turn uses the employee's one conversation and inherited scope.
 * Overrides are live-only: persisted/manual model preferences survive crashes.
 * Concurrency, 429 cooldowns and same-engine fallback model failover are coordinated by `dispatchPool`. */
export async function executeTask(
  action: ScheduledAction,
  owner: string,
  signal: AbortSignal,
  opened: (id: string) => void,
  delegation?: Delegation,
): Promise<ScheduledTaskOutcome> {
  delegation ??= { requestedBy: { kind: 'operator' }, requestId: owner }
  validateDelegation(delegation, action.employeeId)
  const release = reserveEmployee(action.employeeId, owner)
  let id: string | undefined, restore: (() => Promise<void>) | undefined
  let outcome: ScheduledTaskOutcome = {}
  try {
    const card = readStoreReadOnly().sessions.find(c => c.id === action.employeeId)
    if (card?.engine !== action.engine) throw new Error('Employee engine changed; update this schedule before running it')
    signal.throwIfAborted()
    await warmChannelStorageForScheduledAction(action, signal)
    signal.throwIfAborted()
    await dispatchPool.runWithResilience({
      engine: action.engine,
      owner,
      signal,
      initialModel: action.model,
      availableModels: () => (id ? sessionInfo(id)?.models : undefined),
      execute: async ({ modelOverride }) => {
        let unsubscribe = () => {}
        let abort = () => {}
        try {
          if (!id || !getLive(id)) {
            id = (await startSession({ cardId: action.employeeId, delegation }, owner)).sessionId
            validateDelegation(delegation, action.employeeId)
            opened(id)
            if (signal.aborted) { await closeSession(id); signal.throwIfAborted() }
            const state = getLive(id)!
            const original = { model: state.model, effort: state.effort, thinking: state.thinkingEnabled, fastMode: state.fastMode ?? false, planMode: state.planMode ?? false }
            restore = async () => {
              if (!getLive(id!)) return
              if (getLive(id!)!.model !== original.model) await setModel(id!, original.model, owner)
              if (getLive(id!)!.effort !== original.effort) await setEffort(id!, original.effort, owner)
              if (getLive(id!)!.thinkingEnabled !== original.thinking) await setThinking(id!, original.thinking, owner)
              if ((getLive(id!)!.planMode ?? false) !== original.planMode) await setPlanMode(id!, original.planMode, owner)
              if ((getLive(id!)!.fastMode ?? false) !== original.fastMode) await setFastMode(id!, original.fastMode, owner)
            }
          }
          if (modelOverride !== undefined && getLive(id!)?.model !== modelOverride) await setModel(id, modelOverride, owner)
          if (action.effort !== undefined) await setEffort(id, action.effort, owner)
          if (action.thinking !== undefined && !await setThinking(id, action.thinking, owner)) throw new Error('Codex uses effort; thinking is a Claude-only setting')
          signal.throwIfAborted()
          let previousAssistantId: string | undefined
          try {
            const items = transcriptItemsReadOnly(action.employeeId)
            for (let i = items.length - 1; i >= 0; i--) {
              if (items[i].role === 'assistant') { previousAssistantId = items[i].id; break }
            }
          } catch {}
          await new Promise<void>((resolve, reject) => {
            let failure: string | undefined
            unsubscribe = onSessionEvent((channel, raw) => {
              const p = raw as any
              if (p?.sessionId !== id) return
              if (channel === 'session:result' && !p.success) failure = p.error || 'Engine task failed'
              if (channel === 'session:turn-end') failure ? reject(new Error(failure)) : resolve()
              if (['session:error', 'session:end', 'session:closed', 'session:interrupted'].includes(channel)) reject(new Error(p.message || 'Employee conversation was stopped'))
            })
            abort = () => { void closeSession(id!).then(() => reject(signal.reason), reject) }
            signal.addEventListener('abort', abort, { once: true })
            try { signal.throwIfAborted(); void sendMessage(id!, action.prompt, owner, [], delegation, undefined, undefined, undefined, undefined, [], undefined, undefined).catch(reject) } catch (error) { reject(error) }
          })
          outcome = { sessionId: id, ...extractTurnDigest(action.employeeId, previousAssistantId) }
        } catch (error) {
          if (id && getLive(id)?.running) await closeSession(id)
          throw error
        } finally {
          unsubscribe()
          signal.removeEventListener('abort', abort)
        }
      },
    })
    return outcome
  } catch (error) {
    if (id && getLive(id)?.running) await closeSession(id)
    throw error
  } finally {
    try {
      // Wait for a Codex turn to release the native writer before restoring options.
      if (id) await getLive(id)?.driver.whenIdle()
      await restore?.()
    } catch (error) { if (id) await closeSession(id); throw error }
    finally { release() }
  }
}
