import type { Scope, State } from './protocol.ts'

export type Request =
  | { action: 'status' | 'check' | 'cancel' }
  | { action: 'login' | 'logout'; confirmed: true }
  | { action: 'configure'; path: string; scope: Scope; confirmed: true }
  | { action: 'secret'; pwd: string }

export type View = {
  state?: State
  busy?: Request['action']
  failed?: 'offline' | 'denied' | 'failed' | 'badLink' | 'noReference' | 'notAuthorized' | 'changed'
  detail?: string
  paused?: boolean
}

export const validCode = (pwd: string) => /^[a-zA-Z0-9]{4}$/.test(pwd)
export const waiting = (state?: State) => state?.status === 'waiting' || !!state?.pending

function authorizationLink(raw: string): string | undefined {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return
    if (['pan.baidu.com', 'openapi.baidu.com', 'passport.baidu.com'].includes(url.hostname)) return url.href
  } catch { /* Invalid links never reach the browser or clipboard. */ }
}

class RequestFailure extends Error {
  constructor(readonly status: number, detail?: string) { super(detail) }
}

export async function post(request: Request & { context?: string }, signal: AbortSignal): Promise<State> {
  const response = await fetch('/api/dsh-bdpan', {
    method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new RequestFailure(response.status, typeof data?.error === 'string' ? data.error : '')
  if (typeof data?.status !== 'string' || typeof data.path !== 'string' || !['private', 'system'].includes(data.scope)) {
    throw new RequestFailure(response.status)
  }
  return data
}

// One controller per mounted Settings view. Neither a URL nor a reference is shared across mounts.
export function settingsSession(render: (view: View) => void, send = post) {
  let current: View = {}
  let active: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined

  function publish(next: View) {
    current = next
    render(next)
  }

  async function run(request: Request): Promise<boolean> {
    const { action } = request
    const cancel = action === 'cancel'
    if (active && !(cancel && current.busy === 'check')) return false
    if (action === 'login' && waiting(current.state)) return false
    clearTimeout(timer)
    clearTimeout(timeout)
    active?.abort()
    const controller = active = new AbortController()
    timeout = setTimeout(() => controller.abort(), 45_000)
    const last = current.state
    const prior = last && { ...last, url: cancel ? undefined : last.url, pwdRef: undefined }
    publish({ state: prior, busy: action })
    try {
      // Bind every confirmation to what the user saw, not to a later account from another tab.
      const write = action === 'login' || action === 'logout' || action === 'secret' || action === 'configure'
      let result = await send(write ? { ...request, context: last?.context } : request, controller.signal)
      if (action === 'configure' && !controller.signal.aborted) {
        // Saving can restart the Host plugin. Read the effective settings, never replay the write.
        result = await send({ action: 'status' }, controller.signal)
      }
      if (active !== controller) return false
      controller.signal.throwIfAborted()
      const pending = !cancel && waiting(result)
      const link = result.url ??
        (result.scope === prior?.scope && result.path === prior.path ? prior.url : undefined)
      const url = pending && link ? authorizationLink(link) : undefined
      const pwdRef = action === 'secret' ? result.pwdRef : undefined
      const state = { ...result, url, pwdRef }
      const failed = pending && link && !url ? 'badLink' :
        action === 'secret' && !pwdRef ? 'noReference' :
        (action === 'login' || action === 'check') && state.status === 'signedOut' ? 'notAuthorized' : undefined
      // bdpan 3.9.0 issues a fresh pending link when a confirmed business
      // command runs before the user finishes. Do not rotate the link in the
      // background; the visible check button performs the only claim attempt.
      const paused = waiting(state) && (cancel || !!failed)
      publish({ state, failed, paused })
      if (pwdRef) {
        timer = setTimeout(() => publish({ state: { ...state, pwdRef: undefined } }), 300_000)
      }
      return !failed
    } catch (error) {
      if (active !== controller) return false
      const failure = error instanceof RequestFailure ? error : undefined
      const failed = !failure ? 'offline' : [401, 403].includes(failure.status) ? 'denied' :
        failure.status === 409 ? (action === 'secret' ? 'noReference' : 'changed') : 'failed'
      publish({ state: prior, failed, detail: action === 'secret' ? undefined : failure?.message, paused: waiting(prior) })
      return false
    } finally {
      if (active === controller) {
        clearTimeout(timeout)
        active = undefined
      }
    }
  }

  return {
    run,
    dispose() {
      clearTimeout(timer)
      clearTimeout(timeout)
      active?.abort()
      active = undefined
    },
  }
}
