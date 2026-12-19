import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { State } from '../src/protocol.ts'
import { post, settingsSession, validCode, type View } from '../src/settings-session.ts'

const login = { action: 'login', confirmed: true } as const
const url = 'https://pan.baidu.com/authorize?example=1'
const base: State = { path: '', scope: 'private', status: 'signedOut' }
const pending: State = { ...base, status: 'waiting', pending: true, url }
const connected: State = { ...base, status: 'connected', account: 'a***' }

function setup(t: TestContext, send: typeof post) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const history: View[] = []
  const session = settingsSession(view => history.push(view), send)
  t.after(session.dispose)
  return { ...session, history, view: () => history.at(-1)! }
}

test('login is single-flight; the check button claims once and a network error keeps the link', async t => {
  const requests: string[] = []
  const { run, view } = setup(t, async ({ action }) => {
    requests.push(action)
    if (action === 'login') return pending
    if (requests.length === 2) return { ...base, status: 'network', pending: true }
    return connected
  })
  await Promise.all([run(login), run(login)])
  await run(login)
  assert.equal(view().state?.url, url)
  assert.deepEqual(requests, ['login'])
  // bdpan 3.9.0 rotates a pending link when claiming before authorization;
  // waiting for a click is deliberate, not an automatic poll.
  t.mock.timers.tick(600_000)
  assert.deepEqual(requests, ['login'])
  await run({ action: 'check' })
  assert.equal(view().state?.status, 'network')
  assert.equal(view().state?.url, url)
  await run({ action: 'check' })
  assert.equal(view().state?.account, 'a***')
  assert.equal(view().state?.url, undefined)
  t.mock.timers.tick(600_000)
  assert.deepEqual(requests, ['login', 'check', 'check'])
})

test('reopening shows a pending flow without recovering its link; manual checks still work', async t => {
  let checks = 0
  const { run, view } = setup(t, async ({ action }) => {
    if (action === 'status') return { ...pending, url: undefined }
    if (action === 'check' && ++checks > 0) return { ...base, status: 'expired' }
    return pending
  })
  await run({ action: 'status' })
  assert.equal(view().state?.url, undefined)
  assert.equal(view().state?.status, 'waiting')
  for (let i = 0; i < 15; i++) t.mock.timers.tick(20_000)
  assert.equal(checks, 0, 'reopening must not issue a claim or rotate the link in the background')
  await run({ action: 'check' })
  assert.equal(checks, 1)
  assert.equal(view().state?.status, 'expired')
  assert.equal(view().paused, false)
})

test('cancel aborts an active check; an out-of-order reply cannot restore waiting', async t => {
  let resolve!: (state: State) => void
  let aborted = false
  const { run, view } = setup(t, async ({ action }, signal) => {
    if (action === 'login') return pending
    if (action === 'cancel') return base
    signal.addEventListener('abort', () => { aborted = true })
    return new Promise(res => { resolve = res })
  })
  await run(login)
  const check = run({ action: 'check' })
  await run({ action: 'cancel' })
  assert.equal(aborted, true)
  resolve(pending)
  await check
  t.mock.timers.tick(60_000)
  assert.equal(view().state?.status, 'signedOut')
  assert.equal(view().state?.url, undefined)
})

test('unsafe URLs are never rendered and disposing drops pending work', async t => {
  let link = ''
  const { run, view, dispose, history } = setup(t, async ({ action }) =>
    action === 'login' ? { ...pending, url: link } : base)
  for (link of ['http://pan.baidu.com', 'https://pan.baidu.com.bad.test', 'https://x@pan.baidu.com',
    'https://passport.baidu.com:8080', 'javascript:void(0)', 'not a URL']) {
    await run(login)
    assert.equal(view().state?.url, undefined)
    assert.equal(view().failed, 'badLink')
    await run({ action: 'cancel' })
  }
  link = url
  await run(login)
  const count = history.length
  dispose()
  t.mock.timers.tick(600_000)
  assert.equal(history.length, count)
})

test('configure re-reads the effective scope and does not replay a failed write', async t => {
  const actions: string[] = []
  const { run, view } = setup(t, async ({ action }) => {
    actions.push(action)
    if (actions.length > 2) throw new Error('transport failed')
    return action === 'configure' ? base : { ...base, scope: 'system' }
  })
  await run({ action: 'configure', scope: 'system', path: '', confirmed: true })
  assert.equal(view().state?.scope, 'system')
  await run({ action: 'logout', confirmed: true })
  assert.equal(view().failed, 'offline')
  t.mock.timers.tick(60_000)
  assert.deepEqual(actions, ['configure', 'status', 'logout'])
})

test('mutations carry the latest displayed context; reads never replay it', async t => {
  const wire: Array<[string, string | undefined]> = []
  const { run } = setup(t, async ({ action, context }) => {
    wire.push([action, context])
    const state = action === 'login' ? pending : ['secret', 'check'].includes(action) ? connected : base
    return { ...state, context: `context-${wire.length}` }
  })
  await run({ action: 'status' })
  await run(login)
  await run({ action: 'check' })
  await run({ action: 'secret', pwd: 'Ab12' })
  await run({ action: 'logout', confirmed: true })
  await run({ action: 'configure', scope: 'private', path: '', confirmed: true })
  assert.deepEqual(wire, [
    ['status', undefined], ['login', 'context-1'], ['check', undefined], ['secret', 'context-3'],
    ['logout', 'context-4'], ['configure', 'context-5'], ['status', undefined],
  ])
})

test('secret uses same-origin JSON, clears the reference and does not echo passcodes', async t => {
  for (const code of ['xyz', '12345', 'ab 1', '中文中文', '1a2b\n']) assert.equal(validCode(code), false)
  assert.equal(validCode('aB42'), true)
  let status = 200
  t.mock.method(globalThis, 'fetch', async (endpoint: string, init: RequestInit) => {
    assert.equal(endpoint, '/api/dsh-bdpan')
    assert.equal(init.method, 'POST')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('content-type'), 'application/json')
    assert.deepEqual(JSON.parse(String(init.body)), { action: 'secret', pwd: 'aB42' })
    if (status !== 200) return Response.json({ error: 'aB42' }, { status })
    return Response.json({ ...connected, pwdRef: 'one-use' })
  })
  const { run, view, history } = setup(t, post)
  await run({ action: 'secret', pwd: 'aB42' })
  assert.equal(view().state?.pwdRef, 'one-use')
  t.mock.timers.tick(300_000)
  assert.equal(view().state?.pwdRef, undefined)
  status = 409
  await run({ action: 'secret', pwd: 'aB42' })
  assert.equal(view().failed, 'noReference')
  status = 403
  await run({ action: 'secret', pwd: 'aB42' })
  assert.equal(view().failed, 'denied')
  assert.doesNotMatch(JSON.stringify(history), /aB42/)
})

test('stale mutation context reports a refresh and a failed configure keeps the prior state', async t => {
  t.mock.method(globalThis, 'fetch', async (_endpoint: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body))
    if (request.action === 'status') return Response.json({ ...base, path: '/old', context: 'c1' })
    return Response.json({ error: 'changed' }, { status: 409 })
  })
  const { run, view } = setup(t, post)
  await run({ action: 'status' })
  assert.equal(await run({ action: 'configure', path: '/new', scope: 'system', confirmed: true }), false)
  assert.equal(view().failed, 'changed')
  assert.equal(view().state?.path, '/old')
  assert.equal(await run(login), false)
  assert.equal(view().failed, 'changed')
  // The write failed; the session does not follow up with a second status read.
  assert.equal(view().state?.path, '/old')
})
