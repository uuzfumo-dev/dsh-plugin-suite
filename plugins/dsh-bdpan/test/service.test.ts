import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { Cli } from '../src/cli.ts'
import { rawHelp } from '../src/catalog.ts'
import { BdpanService, type Call } from '../src/service.ts'
import type { RunResult } from '../src/runner.ts'

const link = 'https://pan.baidu.com/s/1Example'
const authLink = 'https://pan.baidu.com/oauth/2.0/authorize?client_id=1&state=x'

interface Account {
  signedIn: boolean
  pending: boolean
  uk: string
  name: string
  quotaError?: boolean
  loginUrl?: string
  version?: string
  raw?: (command: string, argv: string[], signal?: AbortSignal) => Promise<RunResult> | RunResult
}

function ok(data: unknown): RunResult {
  return { status: 'ok', data, errors: [], exitCode: 0 }
}

function lossless(value: unknown) {
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value, 'tool results must not contain undefined or non-JSON values')
}

async function harness(t: { after(fn: () => unknown): void }, initial: Partial<Account> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-bdpan-service-'))
  t.after(async () => {
    assert.equal(basename(directory).startsWith('dsh-bdpan-service-'), true)
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))
    await rm(directory, { recursive: true, force: true })
  })
  const account: Account = { signedIn: false, pending: false, uk: '1001', name: '张三', ...initial }
  const calls: { argv: string[]; command: string; help?: boolean; signal?: AbortSignal; timeoutMs?: number }[] = []
  const invocations = { login: 0, logout: 0 }
  const binary = '/trusted/bin/bdpan'

  async function invoke(_binary: string, argv: string[], options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<RunResult> {
    const helpIndex = argv.indexOf('--help')
    const words: string[] = []
    if (helpIndex >= 0) {
      for (const part of argv.slice(0, helpIndex)) {
        if (part.startsWith('-')) break
        words.push(part)
      }
      const command = words.join(' ')
      calls.push({ argv, command, help: true, signal: options.signal, timeoutMs: options.timeoutMs })
      return ok(rawHelp(command))
    }
    let command = argv[0]
    if (command === 'update' || command === 'transfer' || command === 'completion') {
      if (argv[1] && !argv[1].startsWith('-')) command = `${command} ${argv[1]}`
    }
    calls.push({ argv, command, signal: options.signal, timeoutMs: options.timeoutMs })
    if (command === 'version') return ok({ version: account.version ?? '3.9.0' })
    if (command === 'help') {
      const words: string[] = []
      for (let i = 1; i < argv.length && !argv[i].startsWith('-'); i++) words.push(argv[i])
      const path = words.join(' ')
      return ok(rawHelp(path))
    }
    if (command === 'login') {
      invocations.login++
      return ok({ authorization_url: account.loginUrl ?? authLink })
    }
    if (command === 'logout') {
      invocations.logout++
      account.signedIn = false
      account.pending = false
      return ok({ success: true })
    }
    if (command === 'whoami') {
      if (account.pending) return ok({ pending_authorization: true })
      if (account.signedIn) {
        return ok({ authenticated: true, has_valid_token: true, uk: account.uk, netdisk_name: account.name })
      }
      return ok({ authenticated: false, has_valid_token: false })
    }
    if (command === 'quota') {
      if (account.quotaError) return { status: 'error', data: null, errors: ['network unavailable'], exitCode: 1 }
      if (account.pending) {
        if (!argv.includes('--auth-confirmed')) {
          return { status: 'error', data: { status: 'confirmation_required' }, errors: ['confirmation_required'], exitCode: 1 }
        }
        return { status: 'error', data: { status: 'authorization_required', auth_url: authLink }, errors: ['authorization_required'], exitCode: 1 }
      }
      if (!account.signedIn) {
        return { status: 'error', data: { status: 'confirmation_required' }, errors: ['confirmation_required'], exitCode: 1 }
      }
      return ok({ total_bytes: 1000, used_bytes: 250 })
    }
    if (account.raw) return account.raw(command, argv, options.signal)
    return ok({ command, argv })
  }

  const cli = new Cli({ path: '', scope: 'private' }, directory, invoke, async () => binary)
  const service = new BdpanService(cli)
  t.after(() => service.dispose())
  return { account, calls, invocations, binary, cli, service, directory }
}

function caller(
  service: BdpanService,
  overrides: Partial<Call> & { approvals?: string[]; decision?: boolean | ((reason: string) => Promise<boolean> | boolean) } = {},
): Call & { approvals: string[] } {
  const approvals: string[] = []
  return {
    session: overrides.session ?? 'session-a',
    signal: overrides.signal ?? new AbortController().signal,
    access: overrides.access ?? (() => ({})),
    approvals,
    async approve(reason: string) {
      approvals.push(reason)
      if (typeof overrides.decision === 'function') return overrides.decision(reason)
      return overrides.decision ?? true
    },
  }
}

test('settings: login link is not sign-in; check claims only after CLI confirmation; cancel and reopen stop auto-wait', async t => {
  const h = await harness(t)
  const signal = new AbortController().signal
  let state = await h.service.settings('status', signal)
  assert.deepEqual({ status: state.status, version: state.version, binary: state.binary }, { status: 'signedOut', version: '3.9.0', binary: h.binary })

  state = await h.service.settings('login', signal, undefined, state.context)
  assert.equal(state.status, 'waiting')
  assert.equal(state.pending, true)
  assert.equal(state.url, authLink)
  assert.equal(h.invocations.login, 1)
  const loginCall = h.calls.find(c => c.command === 'login' && !c.help)!
  assert.ok(loginCall.argv.includes('--auth-confirmed'))
  assert.ok(loginCall.argv.includes('--auth-flow'))
  assert.ok(loginCall.argv.includes('cli'))
  assert.equal(loginCall.argv[loginCall.argv.indexOf('--skill-name') + 1], 'baidu-drive')
  assert.equal(loginCall.argv[loginCall.argv.indexOf('--skill-version') + 1], '1.7.8')
  assert.ok(loginCall.argv.includes('--json'))
  assert.ok(loginCall.argv.includes('--no-check-update'))
  assert.ok(loginCall.argv.includes('--config-path'))

  h.account.pending = true
  state = await h.service.settings('login', signal, undefined, state.context)
  assert.equal(state.status, 'waiting')
  assert.equal(h.invocations.login, 1, 'a second login must not create a concurrent flow')
  state = await h.service.settings('check', signal)
  assert.equal(state.status, 'waiting')
  assert.equal(state.pending, true, 'a checked pending grant may keep the bounded wait')
  const claim = h.calls.filter(c => c.command === 'quota' && !c.help).at(-1)!
  assert.ok(claim.argv.includes('--auth-confirmed'), 'the explicit check carries the user consent to the claiming command')
  assert.ok(claim.argv.includes('--skill-name'))
  assert.ok(claim.argv.includes('--skill-version'))

  state = await h.service.settings('cancel', signal)
  assert.equal(state.status, 'signedOut')
  assert.equal(state.pending, false)
  state = await h.service.settings('status', signal)
  assert.equal(state.status, 'expired')
  assert.equal(state.pending, false, 'a pending grant after a restart or cancel must wait for an explicit check')

  h.account.pending = false
  h.account.signedIn = true
  state = await h.service.settings('check', signal)
  assert.equal(state.status, 'connected')
  assert.equal(state.account, '张***')
  assert.deepEqual(state.quota, { total: 1000, used: 250 })
  assert.equal(state.pending, false)

  const context = state.context!
  await assert.rejects(h.service.settings('logout', signal, undefined, 'stale'), /changed/)
  assert.equal(h.invocations.logout, 0)
  state = await h.service.settings('logout', signal, undefined, context)
  assert.equal(state.status, 'signedOut')
  assert.equal(h.invocations.logout, 1)
  assert.ok(h.calls.find(c => c.command === 'logout' && !c.help)!.argv.includes('--json'))
})

test('settings: rejected, expired, network and quota failures retain truthful state', async t => {
  const h = await harness(t)
  const signal = new AbortController().signal
  const offline = await h.service.settings('status', signal)
  h.account.loginUrl = 'https://evil.example.test/oauth'
  let state = await h.service.settings('login', signal, undefined, offline.context)
  assert.equal(state.status, 'error')
  assert.equal(state.url, undefined)
  assert.equal(state.pending, false)

  h.account.loginUrl = 'http://pan.baidu.com/oauth'
  state = await h.service.settings('login', signal, undefined, offline.context)
  assert.equal(state.url, undefined)
  assert.equal(state.pending, false)

  h.account.signedIn = true
  h.account.quotaError = true
  state = await h.service.settings('status', signal)
  assert.equal(state.status, 'connected')
  assert.equal(state.account, '张***')
  assert.equal(state.quota, undefined, 'a quota failure does not sign the user out')

  h.account.signedIn = false
  h.account.pending = true
  const restarted = await h.service.settings('status', signal)
  assert.equal(restarted.status, 'expired')
  assert.equal(restarted.pending, false)
  h.account.loginUrl = authLink
  // After a Host restart the old link is gone; an explicit new login is allowed.
  const loginCalls = h.invocations.login
  state = await h.service.settings('login', signal, undefined, restarted.context)
  assert.equal(state.status, 'waiting')
  assert.equal(state.pending, true)
  assert.equal(state.url, authLink)
  assert.equal(h.invocations.login, loginCalls + 1)
  h.account.quotaError = true
  state = await h.service.settings('check', signal)
  assert.equal(state.status, 'network')
  assert.equal(state.pending, true, 'an active consented flow keeps its check button after a network failure')
  await h.service.settings('cancel', signal)
})

test('secret references are context-bound, single-use, one-time and never echoed', async t => {
  const h = await harness(t, { signedIn: true })
  const signal = new AbortController().signal
  const state = await h.service.settings('status', signal)
  const context = state.context!
  await assert.rejects(h.service.settings('secret', signal, 'Ab12', 'old'), /changed/)
  let issued = await h.service.settings('secret', signal, 'Ab12', context)
  assert.equal(typeof issued.pwdRef, 'string')
  assert.equal(JSON.stringify(issued).includes('Ab12'), false)
  assert.equal(h.calls.some(c => c.argv.includes('Ab12')), false, 'passcode is not passed to whoami/quota')

  const call = caller(h.service)
  // An unrelated command must reject without consuming the one-use handle.
  await assert.rejects(h.service.execute({ command: 'ls', args: ['/'], pwdRef: issued.pwdRef }, call), /不接受此选项/)
  const result = await h.service.execute({
    command: 'transfer list', args: [link], pwdRef: issued.pwdRef,
  }, call)
  assert.equal(result.status, 'ok')
  assert.equal(call.approvals.length, 0, 'transfer list is read-only')
  const transfer = h.calls.filter(c => c.command === 'transfer list').at(-1)!
  assert.ok(transfer.argv.includes('--pwd'))
  assert.equal(transfer.argv[transfer.argv.indexOf('--pwd') + 1], 'Ab12')
  await assert.rejects(h.service.execute({ command: 'transfer list', args: [link], pwdRef: issued.pwdRef }, call), /过期或无效/)

  // A missing stable account identifier fails closed rather than binding to a display name.
  h.account.uk = ''
  const nameless = await h.service.settings('status', signal)
  issued = await h.service.settings('secret', signal, 'Ab12', nameless.context)
  assert.equal(issued.pwdRef, undefined)
})

test('tools: validation, approval and revalidation, rm force and login delegation', async t => {
  const h = await harness(t, { signedIn: true })
  const call = caller(h.service)
  const login = await h.service.execute({ command: 'login' }, call)
  assert.ok(login && (login as any).status === 'user_required')
  lossless(login)
  assert.equal(h.invocations.login, 0)

  await assert.rejects(h.service.execute({ command: 'ls', args: ['/'], options: { json: true } }, call), /不接受/)
  await assert.rejects(h.service.execute({ command: 'ls', args: ['/'], options: { pwd: 'Ab12' } }, call), /pwdRef/)
  await assert.rejects(h.service.execute({ command: 'share', args: ['/a'], options: { period: 2 } }, call), /仅支持/)
  await assert.rejects(h.service.execute({ command: 'get-content', args: ['0'] }, call), /fsid/)

  const denied = caller(h.service, { decision: false })
  await assert.rejects(h.service.execute({ command: 'mkdir', args: ['/new'] }, denied), /未获得用户确认/)
  assert.equal(h.calls.filter(c => c.command === 'mkdir' && !c.help).length, 0)
  const approval = caller(h.service)
  const made = await h.service.execute({ command: 'mkdir', args: ['/new'] }, approval)
  assert.equal(made.status, 'ok')
  lossless(made)
  assert.equal(approval.approvals.length, 1)
  assert.match(approval.approvals[0], /创建目录/)
  assert.match(approval.approvals[0], /\/new/)
  assert.equal(h.calls.filter(c => c.command === 'mkdir' && !c.help)[0].argv.includes('--force'), false)

  const rm = caller(h.service)
  await h.service.execute({ command: 'rm', args: ['/old'] }, rm)
  const rmFinal = h.calls.filter(c => c.command === 'rm' && !c.help).at(-1)!
  assert.equal(rmFinal.argv.filter(x => x === '--force').length, 1, 'Host adds force only after approval')
  assert.equal(rm.approvals.length, 1)

  const changed = caller(h.service, { decision: async () => { h.account.uk = '2002'; return true } })
  await assert.rejects(h.service.execute({ command: 'mv', args: ['/a', '/b'] }, changed), /变更/)
  assert.equal(h.calls.filter(c => c.command === 'mv' && !c.help).length, 0)
  h.account.uk = '1001'
})

test('tools: JSON is sanitized, ids stay strings, large results page, writes warn after timeout', async t => {
  const h = await harness(t, {
    signedIn: true,
    raw(command) {
      if (command === 'ls') return ok({ data: { list: [{ fsid: '9007199254740993', token: 'token-value', server_filename: 'a' }] }, access_token: 'secret' })
      if (command === 'whoami') return ok({ authenticated: true, has_valid_token: true, uk: '1001', netdisk_name: '张三', token: 'leak' })
      if (command === 'quota') return ok({ total_bytes: 1000, used_bytes: 100 })
      return ok({ ok: true })
    },
  })
  const call = caller(h.service)
  const listed = await h.service.execute({ command: 'ls', args: ['/'], options: { limit: 2 } }, call) as any
  lossless(listed)
  const json = JSON.stringify(listed)
  assert.match(json, /9007199254740993/)
  assert.equal(json.includes('token-value'), false)
  assert.equal(json.includes('secret'), false)
  const ls = h.calls.filter(c => c.command === 'ls' && !c.help).at(-1)!
  assert.deepEqual(ls.argv.slice(0, 4), ['ls', '/', '--limit', '2'])
  assert.ok(ls.argv.includes('--json'))
  assert.equal(ls.timeoutMs, 300_000)

  const identity = await h.service.execute({ command: 'whoami' }, call) as any
  lossless(identity)
  assert.deepEqual(identity.data, { status: 'connected', account: '张***', authenticated: true })
  assert.equal(JSON.stringify(identity).includes('leak'), false)
  h.account.signedIn = false
  const signedOut = await h.service.execute({ command: 'whoami' }, call) as any
  lossless(signedOut)
  assert.deepEqual(signedOut.data, { status: 'signedOut', authenticated: false })
  h.account.signedIn = true
  const help = await h.service.execute({ command: 'help' }, call) as any
  lossless(help)
  assert.equal(help.status, 'ok')
  assert.equal(typeof help.data, 'string')

  h.account.raw = command => {
    if (command === 'ls') return ok({ text: '文'.repeat(30_000), token: 'drop-me' })
    return ok({ ok: true })
  }
  const first = await h.service.execute({ command: 'ls', args: ['/'] }, call) as any
  lossless(first)
  assert.equal(first.format, 'json')
  let joined = first.chunk
  let cursor = first.cursor
  let pages = 1
  while (cursor) {
    const next = await h.service.execute({ cursor }, call) as any
    lossless(next)
    joined += next.chunk
    cursor = next.cursor
    pages++
    assert.ok(pages < 20)
  }
  assert.ok(pages > 1)
  assert.equal((JSON.parse(joined) as any).data.text, '文'.repeat(30_000))
  assert.equal(joined.includes('drop-me'), false)

  const issued = await h.service.settings('secret', new AbortController().signal, 'Ab12', ((await h.service.settings('status', new AbortController().signal)).context))
  const firstAgain = await h.service.execute({ command: 'ls', args: ['/'] }, call) as any
  const cursorAgain = firstAgain.cursor!
  await assert.rejects(h.service.execute({ cursor: cursorAgain }, caller(h.service, { session: 'other' })), /不匹配/)
  h.account.uk = '2002'
  await assert.rejects(h.service.execute({ cursor: cursorAgain }, call), /过期|不匹配/)
  h.account.uk = '1001'
  assert.equal(typeof issued.pwdRef, 'string')
  assert.equal(typeof cursorAgain, 'string')

  h.account.raw = command => command === 'rm'
    ? { status: 'timeout', data: null, errors: ['timed out'], exitCode: null }
    : ok({ ok: true })
  const timed = await h.service.execute({ command: 'rm', args: ['/x'] }, caller(h.service)) as any
  lossless(timed)
  assert.equal(timed.status, 'timeout')
  assert.match(JSON.stringify(timed.errors), /可能已生效|Verify/)
})

test('tools: incompatible CLI, missing policy and cancellation fail closed', async t => {
  const h = await harness(t, { signedIn: true })
  h.account.version = '3.9.1'
  await assert.rejects(h.service.execute({ command: 'ls', args: ['/'] }, caller(h.service)), /需要 3\.9\.0/)
  h.account.version = '3.9.0'

  const started = Promise.withResolvers<void>()
  h.account.raw = (command, _argv, signal) => {
    if (command !== 'ls') return ok({ ok: true })
    started.resolve()
    return new Promise((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }
  const controller = new AbortController()
  const pending = h.service.execute({ command: 'ls', args: ['/'] }, caller(h.service, { signal: controller.signal }))
  await started.promise
  controller.abort(new Error('user cancelled'))
  await assert.rejects(pending, /user cancelled/)

  h.account.raw = () => ok({ ok: true })
  const noAccess = caller(h.service, { access: () => ({}) })
  await assert.rejects(h.service.execute({ command: 'upload', args: ['/tmp/a', '/remote'] }, noAccess), /文件权限/)
  assert.equal(h.calls.filter(c => c.command === 'upload' && !c.help).length, 0)
})

test('clue reads: memoized probe and drift, one identity check, one retry when throttled', async t => {
  const h = await harness(t, { signedIn: true })
  let throttled = 0
  h.account.raw = command => {
    if (command !== 'ls') return ok({ ok: true })
    throttled++
    return throttled === 1
      ? { status: 'error', data: null, errors: ['列表请求失败: scene: list: file list: baidupan: API error errno=20013'], exitCode: 1 }
      : ok([{ fsid: '7', path: '/apps/bdpan/x', server_filename: 'x', isdir: 0, size: 1 }])
  }
  const key = await h.service.account()
  const count = (command: string, help = false) => h.calls.filter(c => c.command === command && Boolean(c.help) === help).length
  const before = { version: count('version'), help: count('ls', true), whoami: count('whoami'), ls: count('ls') }
  assert.deepEqual(await h.service.query(key, 'ls', ['/x'], {}), [{ fsid: '7', path: '/apps/bdpan/x', server_filename: 'x', isdir: 0, size: 1 }])
  assert.equal(count('ls') - before.ls, 2, 'a throttled read is retried once')
  assert.equal(count('whoami') - before.whoami, 1, 'no second whoami before the read')
  await h.service.query(key, 'ls', ['/x'], {})
  assert.equal(count('version'), before.version + 1, 'the binary probe is memoized across reads')
  assert.equal(count('ls', true), before.help + 1, 'the help drift check is memoized per command')
  assert.equal(count('ls') - before.ls, 3)
  h.account.signedIn = false
  await assert.rejects(h.service.query(key, 'ls', ['/x'], {}), /Account changed/)
})

test('clue reads: a finished parse task passes its per-file failure through; other error exits still throw', async t => {
  const h = await harness(t, { signedIn: true })
  const key = await h.service.account()
  h.account.raw = command => command === 'get-content-result'
    ? { status: 'error', data: { code: 1, data: { task_id: 't1', status: 'failed', files: [{ fs_id: '7', error: '当日读取页数已达上限 200 页（错误码 40108）' }] }, error: '1/1 个文件读取失败' }, errors: [{ fs_id: '7', error: 'x' }], exitCode: 1 }
    : ok({ code: 0, data: [{ fs_id: '7', task_id: 't1' }], error: '' })
  assert.deepEqual(await h.service.query(key, 'get-content-result', ['t1'], {}),
    { code: 1, data: { task_id: 't1', status: 'failed', files: [{ fs_id: '7', error: '当日读取页数已达上限 200 页（错误码 40108）' }] }, error: '1/1 个文件读取失败' })
  h.account.raw = command => command === 'ls'
    ? { status: 'error', data: { code: 1, data: null, error: 'baidupan: API error errno=-9' }, errors: [], exitCode: 1 }
    : ok({ code: 0, data: [{ fs_id: '7', task_id: 't1' }], error: '' })
  await assert.rejects(h.service.query(key, 'ls', ['/x'], {}), /bdpan ls: error/)
  h.account.raw = command => command === 'get-content'
    ? { status: 'timeout', data: { code: 1, data: null, error: 'late' }, errors: ['timeout'], exitCode: null }
    : ok({})
  // Only a process that exited is a report; a timeout is never read as one.
  await assert.rejects(h.service.query(key, 'get-content', ['7'], {}), /bdpan get-content: timeout/)
})
