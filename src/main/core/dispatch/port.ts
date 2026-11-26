import type { RequestContext } from '../../../shared/management'
import type { Request } from '../../../shared/protocol'

export type RequestDispatcher = (
  req: Request,
  context?: RequestContext & { signal?: AbortSignal },
) => Promise<any>

let activeDispatcher: RequestDispatcher | null = null

/**
 * Bind the canonical Core request pipeline once at server initialization.
 * Decouples leaf modules (api-tool, plugins/runtime, mission-notebook) from importing `server.ts`.
 */
export function setRequestDispatcher(dispatcher: RequestDispatcher): void {
  activeDispatcher = dispatcher
}

export function dispatchCoreRequest(
  req: Request,
  context?: RequestContext & { signal?: AbortSignal },
): Promise<any> {
  if (!activeDispatcher) {
    throw Error('Core request dispatcher has not been initialized yet')
  }
  return activeDispatcher(req, context)
}
