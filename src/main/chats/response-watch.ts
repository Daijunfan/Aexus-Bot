import { randomUUID } from 'node:crypto'
import type { ExtensionBridgeLike, ResponseSnapshotResult } from './types'

type Update = {
  sequence: number
  snapshot?: ResponseSnapshotResult
  patch?: Omit<ResponseSnapshotResult, 'lastText'> & { append: string }
}

/** An active provider tab pushes changes. Core samples after quiet periods to confirm the final DOM. */
export function watchRelayResponse(bridge: ExtensionBridgeLike, tabId: number) {
  const watchId = randomUUID()
  let latest: ResponseSnapshotResult | undefined
  let sequence = -1
  let readSequence = -1
  let pending: Update[] = []
  let wake: (() => void) | undefined
  const accept = (update: Update) => {
    if (update.sequence <= sequence) return
    if (update.snapshot) latest = update.snapshot
    else if (update.patch && latest && update.sequence === sequence + 1) {
      const { append, ...state } = update.patch
      latest = { ...state, lastText: latest.lastText + append }
    } else latest = undefined
    sequence = update.sequence
    wake?.()
  }
  const onUpdate = (update: Update & { tabId: number; watchId: string }) => {
    if (update.tabId !== tabId || update.watchId !== watchId) return
    if (sequence < 0) pending.push(update)
    else accept(update)
  }
  bridge.on('response-update', onUpdate)
  const close = () => {
    bridge.off('response-update', onUpdate)
    void bridge.tabOp(tabId, 'stopResponseWatch', { watchId }, 1800).catch(() => {})
  }
  return {
    async start(adapter: unknown, opts?: { autoConfirmResearch?: boolean; deepResearchEnabled?: boolean; imageGenerationEnabled?: boolean }): Promise<ResponseSnapshotResult> {
      const initial = await bridge.tabOp<Update>(
        tabId,
        'startResponseWatch',
        {
          adapter,
          watchId,
          autoConfirmResearch: Boolean(opts?.autoConfirmResearch),
          ...(opts?.imageGenerationEnabled ? { imageGenerationEnabled: true } : {}),
          ...(opts?.deepResearchEnabled ? { deepResearchEnabled: true } : {}),
        },
        1800,
      )
      if (!initial?.snapshot) throw Error('Chrome did not start the response observer')
      accept(initial)
      for (const update of pending) accept(update)
      pending = []
      return initial.snapshot
    },
    async next(read: () => Promise<ResponseSnapshotResult>, quietMs: number) {
      if (sequence === readSequence) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await new Promise<void>((resolve) => {
            wake = resolve
            timer = setTimeout(resolve, quietMs)
          })
        } finally {
          wake = undefined
          clearTimeout(timer)
        }
      }
      if (latest && sequence !== readSequence) {
        readSequence = sequence
        return latest
      }
      const sampledAt = sequence
      const snapshot = await read()
      readSequence = sequence
      if (sampledAt === sequence) latest = snapshot
      return latest ?? snapshot
    },
    close,
  }
}
