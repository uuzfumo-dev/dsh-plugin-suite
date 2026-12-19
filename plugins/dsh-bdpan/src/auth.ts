import { randomUUID } from 'node:crypto'
import { Cli, digest } from './cli'
import { payload, record, Transient } from './results'
import type { State } from './protocol'
import type { RunResult } from './runner'

function errorKind(result: RunResult): State['status'] {
  const data = payload(result)
  const remoteStatus = data.status
  if (remoteStatus === 'authorization_required' || remoteStatus === 'authorization_pending'
    || remoteStatus === 'pending_authorization' || data.pending_authorization || data.pending_login) return 'waiting'
  const text = JSON.stringify([result.data, result.errors])
  if (/expired|过期|失效/i.test(text)) return 'expired'
  if (result.status === 'timeout' || /网络|连接失败|network|dial tcp|timeout|timed out|connection refused|no such host/i.test(text)) return 'network'
  if (/denied|rejected|拒绝|confirmation_required/i.test(text)) return 'signedOut'
  if (/pending|waiting|等待|未完成授权/i.test(text)) return 'waiting'
  return 'error'
}

function messageOf(result: RunResult) {
  const data = payload(result)
  const value = data.message ?? data.error
  if (typeof value !== 'string' || !value.trim()) return
  return value.replace(/https?:\/\/\S+/g, '[link]').trim().slice(0, 1000)
}

// bdpan 3.9.0 gates its non-interactive CLI authorization flow on this
// protocol declaration. The Host supplies it after the user explicitly
// consents in Settings; neither value is exposed as a model-editable option.
const authFlowArgs = [
  '--auth-flow', 'cli',
  '--skill-name', 'baidu-drive',
  '--skill-version', '1.7.8',
] as const

function loginLink(result: RunResult) {
  const data = payload(result)
  const fields = { ...data, ...record(data.pending_authorization), ...record(data.pending_login) }
  for (const key of ['authorization_url', 'auth_url', 'verification_url', 'url']) {
    const value = fields[key]
    if (typeof value !== 'string' || value.length > 8192 || !URL.canParse(value)) continue
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password &&
        ['pan.baidu.com', 'openapi.baidu.com', 'passport.baidu.com'].includes(url.hostname)) return url.href
  }
}

function quotaOf(result: RunResult) {
  if (result.status !== 'ok') return
  const data = payload(result)
  const total = Number(data.total_bytes ?? data.total)
  const used = Number(data.used_bytes ?? data.used)
  if (Number.isFinite(total) && Number.isFinite(used) && total > 0 && used >= 0) return { total, used }
}

export class Auth {
  private until = 0
  private consented = false
  private readonly instance = randomUUID()
  private previous?: string
  readonly transient = new Transient()
  constructor(readonly cli: Cli) {}

  clear() {
    this.until = 0
    this.consented = false
    this.previous = undefined
    this.transient.clear()
  }

  async identity(binary: string, signal: AbortSignal) {
    const result = await this.cli.call(binary, ['whoami'], signal)
    const user = payload(result)
    const connected = result.status === 'ok' && user.authenticated === true && user.has_valid_token !== false
    const status = result.status !== 'ok' ? errorKind(result) : connected ? 'connected'
      : user.authenticated || user.reauthorization_reason ? 'expired'
      : user.pending_authorization || user.pending_login ? 'waiting' : 'signedOut'
    // Only stable account identifiers isolate resources. Display names can be
    // duplicated or edited and must never become an isolation boundary.
    const id = user.uk || user.uid || user.user_id || user.userId || user.username
    const name = user.netdisk_name || user.baidu_name || user.username || id
    const account = connected && name ? `${Array.from(String(name))[0]}***` : undefined
    // A display name alone is neither unique nor stable. Never bind clues to it.
    const key = connected && (typeof id === 'string' || typeof id === 'number')
      ? digest(`bdpan:${id}`) : undefined
    // A transient network failure is not an account change. Drop references
    // only after the CLI actually answered and identified another account.
    if (result.status === 'ok') {
      if (this.previous !== key) {
        this.transient.clear()
        if (this.previous !== undefined) { this.until = 0; this.consented = false }
      }
      this.previous = key
    }
    if (connected) { this.until = 0; this.consented = false }
    return { status, account, key, result }
  }

  accepts(context: unknown) {
    return typeof context === 'string' && context.startsWith(`${this.instance}.`)
  }

  async settings(action: 'status' | 'login' | 'check' | 'cancel' | 'logout' | 'secret', signal: AbortSignal, pwd?: string, expected?: string): Promise<State> {
    const state = await this.cli.inspect(signal)
    const { binary } = state
    state.context = `${this.instance}.unavailable`
    if (action === 'cancel') { this.until = 0; this.consented = false }
    if (!binary || state.status !== 'signedOut') return state
    let identity = await this.identity(binary, signal)
    if (this.until && this.until <= Date.now()) this.until = 0
    const active = this.until > Date.now()
    const marker = () => `${this.instance}.${digest(JSON.stringify([binary, identity.key, identity.status]))}`
    state.context = marker()
    // While a link is active, an idempotent login request from a view that
    // still shows the pre-login state is harmless: it never issues another
    // link or reveals the existing one. All other confirmations bind exactly.
    const idempotentLogin = action === 'login' && active && identity.status === 'waiting'
    if (['login', 'logout', 'secret'].includes(action) && state.context !== expected && !idempotentLogin) {
      throw new Error('Account or configuration changed')
    }
    if (action === 'logout') {
      if (identity.status !== 'connected' || !identity.key) throw new Error('Cannot verify account')
      await this.cli.match(binary, 'logout', signal)
      const result = await this.cli.call(binary, ['logout'], signal)
      this.clear()
      if (result.status !== 'ok') return { ...state, context: `${this.instance}.unavailable`, status: errorKind(result) }
      identity = await this.identity(binary, signal)
      state.context = marker()
    }
    let quota: RunResult | undefined
    if (action === 'check' && this.consented) {
      // The 3.9.0 flow requires the same explicit consent on the claiming
      // command. Only do this while this Host instance holds the user's
      // consent; automatic background claims would issue a new pending link.
      quota = await this.cli.call(binary, ['quota', '--auth-confirmed', ...authFlowArgs], signal)
      identity = await this.identity(binary, signal)
      state.context = marker()
    }
    const status = identity.status
    if (status === 'connected') {
      quota ??= await this.cli.call(binary, ['quota'], signal)
      if (action === 'secret' && pwd && identity.key) state.pwdRef = this.transient.passwords.issue(pwd)
      return { ...state, status, account: identity.account, quota: quotaOf(quota), pending: false }
    }
    if (action === 'cancel') return { ...state, status: status === 'expired' ? 'expired' : 'signedOut', pending: false }
    if (action === 'login' && !active) {
      await this.cli.match(binary, 'login', signal)
      const login = await this.cli.call(binary, ['login', '--auth-confirmed', ...authFlowArgs], signal)
      const url = loginLink(login)
      if (!url) return { ...state, status: errorKind(login), pending: false, message: messageOf(login) }
      this.until = Date.now() + 10 * 60_000
      this.consented = true
      return { ...state, status: 'waiting', pending: true, url }
    }
    if (status === 'network' || status === 'error') {
      return { ...state, status, pending: Boolean(this.consented && active) }
    }
    // login has issued a link locally. Some CLI states only become pending on
    // the claiming command, so do not discard a fresh link on status/reopen.
    if (active && action !== 'check' && status !== 'expired') {
      return { ...state, status: 'waiting', pending: true }
    }
    const outcome = quota && quota.status !== 'ok' ? errorKind(quota) : status
    if (outcome === 'network' || outcome === 'error') {
      return { ...state, status: outcome, pending: Boolean(this.consented && active) }
    }
    if (outcome === 'waiting') {
      const link = quota ? loginLink(quota) : undefined
      if (link && action === 'check') {
        this.until = Date.now() + 10 * 60_000
        this.consented = true
        return { ...state, status: 'waiting', pending: true, url: link }
      }
      if (active) return { ...state, status: 'waiting', pending: true }
      return { ...state, status: 'expired', pending: false }
    }
    if (outcome === 'expired' || outcome === 'signedOut') this.until = 0
    return { ...state, status: outcome, pending: false }
  }
}
