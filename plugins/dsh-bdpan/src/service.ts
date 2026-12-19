import { setTimeout as delay } from 'node:timers/promises'
import { Auth } from './auth'
import { Cli } from './cli'
import { commands, help, prepare, rawHelp } from './catalog'
import { protectPaths, type Access } from './paths'
import { record, sanitized } from './results'
import type { RunResult } from './runner'

export interface Call {
  session: string
  signal: AbortSignal
  access(): Access
  approve(reason: string): Promise<boolean>
}
const notLoggedIn = '请在设置 → 百度网盘登录授权 / Sign in under Settings → Baidu Netdisk'
const changed = '账号或配置已变更，请重新定位 / Account changed, locate this resource again'
const clueReads = new Set(['ls', 'search', 'search-content', 'get-content', 'get-content-result'])
const management = (command: string) => /^(?:completion|install|update|version|help)(?: |$)/.test(command)
// Baidu intermittently throttles bursts of calls (errno 20013, HTTP 403).
const throttled = /errno[=\s:-]*20013\b|HTTP 状态:\s*403/
const probeTtl = 60_000, driftTtl = 5 * 60_000

function checkFields(input: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error('不支持的参数 / Unexpected parameter')
}

export class BdpanService {
  readonly auth: Auth
  private readonly lifetime = new AbortController()
  private tail = Promise.resolve()
  // Clue reads issue several CLI calls per listing; the binary probe and the
  // per-command help drift cannot change within one read, so memoize them.
  private readonly probes = new Map<string, { at: number; binary: string }>()
  private readonly drift = new Map<string, { at: number; binary: string }>()
  constructor(readonly cli: Cli) { this.auth = new Auth(cli) }
  dispose() { this.lifetime.abort(); this.auth.clear(); this.probes.clear(); this.drift.clear() }

  // CLI writes its own credentials even for some reads. Serialize access to one
  // configuration and release the queue on failure as well as on success.
  private serial<T>(external: AbortSignal | undefined, job: (signal: AbortSignal) => Promise<T>) {
    const signal = external ? AbortSignal.any([external, this.lifetime.signal]) : this.lifetime.signal
    const next = this.tail.then(() => { signal.throwIfAborted(); return job(signal) })
    this.tail = next.then(() => {}, () => {})
    return next
  }
  settings(action: Parameters<Auth['settings']>[0], signal?: AbortSignal, pwd?: string, context?: string) {
    return this.serial(signal, s => this.auth.settings(action, s, pwd, context))
  }

  async describe(command: string, signal?: AbortSignal) {
    const known = !command || commands.includes(command)
    const info = known ? help(command) : ''
    return this.serial(signal, async s => {
      const state = await this.cli.inspect(s)
      if (!state.binary) return `未找到 CLI，以下为 3.9.0 快照。\n${info}`
      const actual = await this.cli.liveHelp(state.binary, command, s)
      if (known && state.version === '3.9.0' && actual.trimEnd() === rawHelp(command).trimEnd()) return info
      return `CLI ${state.version ?? '?'} 与审查基线不一致，不执行未知操作。\n本机帮助：\n${actual.slice(0, 12_000)}\n3.9.0 快照：\n${info}`
    })
  }

  private async binary(signal: AbortSignal) {
    const state = await this.cli.inspect(signal)
    if (!state.binary || state.status !== 'signedOut') throw new Error(`bdpan: ${state.status} ${state.version ?? ''}；需要 3.9.0，请检查设置 / Check settings`)
    return state.binary
  }

  account(signal?: AbortSignal) {
    return this.serial(signal, async s => {
      const { key, status } = await this.auth.identity(await this.binary(s), s)
      if (!key) throw new Error(status === 'connected' ? '缺少可验证账号标识 / Missing account ID' : notLoggedIn)
      return key
    })
  }

  private async probe(signal: AbortSignal) {
    const hit = this.probes.get('')
    if (hit && Date.now() - hit.at < probeTtl) return hit.binary
    const binary = await this.binary(signal)
    this.probes.set('', { at: Date.now(), binary })
    return binary
  }

  query(account: string, command: string, args: string[], options: Record<string, unknown>, signal?: AbortSignal) {
    return this.serial(signal, async s => {
      if (!account || !clueReads.has(command)) throw new Error('只读线索 / Read-only clues')
      const plan = prepare(command, args, options)
      const binary = await this.probe(s)
      const checked = this.drift.get(command)
      if (!checked || checked.binary !== binary || Date.now() - checked.at >= driftTtl) {
        await this.cli.match(binary, command, s)
        this.drift.set(command, { at: Date.now(), binary })
      }
      // The caller verified the account immediately before; one identity check
      // after the read covers a switch during or since, without a second whoami.
      let result = await this.cli.call(binary, plan.argv, s)
      if (result.status === 'error' && throttled.test(JSON.stringify([result.data, result.errors]))) {
        await delay(1500, undefined, { signal: s }).catch(() => {})
        s.throwIfAborted()
        result = await this.cli.call(binary, plan.argv, s)
      }
      if ((await this.auth.identity(binary, s)).key !== account) throw new Error(changed)
      // A finished parse task reports per-file failures (with Baidu's own reason)
      // as structured JSON behind a non-zero exit; the clue parser reads them.
      const body = record(result.data)
      const taskReport = command.startsWith('get-content') && typeof body.code === 'number' && 'data' in body
      if (!['ok', 'partial'].includes(result.status) && !(result.status === 'error' && taskReport)) throw new Error(`bdpan ${command}: ${result.status}，请检查权限或重新定位 / Check access or locate again`)
      return sanitized(result).data
    })
  }

  execute(input: unknown, call: Call) {
    return this.serial(call.signal, async signal => {
      const request = record(input)
      const { command, cursor, pwdRef } = request
      if (!call.session) throw new Error('需要会话 / Session required')
      if (typeof cursor === 'string') {
        checkFields(request, ['cursor'])
        const identity = await this.auth.identity(await this.binary(signal), signal)
        return this.auth.transient.next(cursor, `${call.session}:${identity.key ?? identity.status}`)
      }
      checkFields(request, ['command', 'args', 'options', 'pwdRef'])
      if (typeof command !== 'string' || (request.args !== undefined && !Array.isArray(request.args)) ||
        (request.options !== undefined && record(request.options) !== request.options)) throw new Error('命令参数无效 / Invalid arguments')
      const args = [...(request.args ?? [])] as string[]
      const options = { ...record(request.options) }
      if (Object.hasOwn(options, 'pwd')) throw new Error('请使用临时引用 / Use pwdRef')
      const initial = prepare(command, args, options)
      if (command === 'login') return { status: 'user_required', data: notLoggedIn, errors: [], exitCode: null }
      const binary = await this.binary(signal)
      await this.cli.match(binary, command, signal)
      const identity = await this.auth.identity(binary, signal)
      const owner = `${call.session}:${identity.key ?? identity.status}`
      if (command === 'whoami') {
        const { status, account, result } = identity
        return { ...sanitized(result), data: {
          status, authenticated: status === 'connected', ...(account ? { account } : {}),
        } }
      }
      if (!management(command) && command !== 'logout' && identity.status !== 'connected') throw new Error(notLoggedIn)
      if (pwdRef !== undefined) {
        if (typeof pwdRef !== 'string' || !identity.key) throw new Error('无效引用 / Invalid reference')
        // Validate the command accepts a passcode before consuming the handle.
        prepare(command, args, { ...options, pwd: 'Ab12' })
        options.pwd = this.auth.transient.passwords.take(pwdRef).value
      }
      const validate = async () => {
        const access = call.access()
        access.signal = signal
        access.protectedPaths = [...(access.protectedPaths ?? []), binary, this.cli.directory]
        await protectPaths(command, args, options, access)
        return { ...prepare(command, args, options), access }
      }
      let plan = await validate()
      if (initial.risk) {
        const reason = [initial.risk, `CLI: ${binary}；${this.cli.config.scope}；${identity.account ?? identity.status}`,
          JSON.stringify({ command, args, options: { ...options, pwd: options.pwd ? '***' : undefined } })].join('\n')
        if (!await call.approve(reason)) throw new Error('未获得用户确认，未执行 / Approval denied or unavailable')
        signal.throwIfAborted()
        if (await this.binary(signal) !== binary) throw new Error(changed)
        const verified = await this.auth.identity(binary, signal)
        if (identity.key !== verified.key || identity.status !== verified.status) throw new Error(changed)
        const rechecked = await validate()
        if (JSON.stringify(rechecked.argv) !== JSON.stringify(plan.argv)) throw new Error(changed)
        plan = rechecked
        if (command === 'rm' && !options.force) plan.argv.push('--force')
      }
      const result: RunResult = await this.cli.call(binary, plan.argv, signal, plan.text, plan.access, 300_000)
      if (command === 'logout') this.auth.clear()
      if (initial.risk && ['cancelled', 'timeout'].includes(result.status)) result.errors.push('操作可能已生效，请核对后再决定是否重试 / Verify before retrying')
      return this.auth.transient.start(sanitized(result, options.pwd as string | undefined), owner)
    })
  }
}
