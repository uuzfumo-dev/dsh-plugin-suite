import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { route } from '../src/http.ts'
import type { Settings } from '../src/cli.ts'
import type { State } from '../src/protocol.ts'
import type { BdpanService } from '../src/service.ts'

class Response extends EventEmitter {
  status = 0
  body = ''
  destroyed = false
  writableEnded = false
  writeHead(status: number) { this.status = status }
  end(data: string) { this.body += String(data); this.writableEnded = true }
  json() { return JSON.parse(this.body) }
}

function request(body: unknown, options: {
  method?: string; headers?: Record<string, string>; raw?: string
} = {}) {
  const req = Readable.from([options.raw ?? JSON.stringify(body)])
  Object.assign(req, {
    method: options.method ?? 'POST',
    headers: {
      host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080',
      'content-type': 'application/json', 'sec-fetch-site': 'same-origin',
      ...options.headers,
    },
  })
  return req
}

function fixture(t: { after(fn: () => unknown): void }, answer?: (action: string, pwd?: string) => Promise<State>) {
  const calls: { action: string; context?: string; pwd?: string }[] = []
  const saves: Settings[] = []
  const base: State = { path: '', scope: 'private', status: 'signedOut', context: 'instance.context' }
  const service = {
    auth: { accepts: (context: unknown) => typeof context === 'string' && context.startsWith('instance.') },
    async settings(action: string, _signal: AbortSignal, pwd?: string, context?: string) {
      calls.push({ action, context, pwd })
      if (answer) return answer(action, pwd)
      return action === 'secret' && pwd === 'No00' ? base : { ...base, pwdRef: action === 'secret' ? 'reference' : undefined }
    },
  } as unknown as BdpanService
  const save = async (next: Settings) => { saves.push(next) }
  const handler = route(service, save)
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  async function send(body: unknown, options: {
    method?: string; headers?: Record<string, string>; raw?: string; caller?: typeof peer
  } = {}) {
    const res = new Response()
    await handler.handler(
      request(body, options) as any,
      res as any,
      options.caller === undefined ? peer : options.caller,
    )
    return { status: res.status, body: res.body, json: () => res.json() }
  }
  t.after(() => {})
  return { calls, saves, send, peer }
}

test('route: owner, same-origin, method, content type and bounded JSON are enforced', async t => {
  const f = fixture(t)
  const valid = { action: 'status' }
  assert.equal((await f.send(valid, { caller: { principal: { kind: 'guest' }, signal: new AbortController().signal } })).status, 403)
  assert.equal((await f.send(valid, { headers: { origin: '' } })).status, 403)
  assert.equal((await f.send(valid, { headers: { origin: 'https://evil.test' } })).status, 403)
  assert.equal((await f.send(valid, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await f.send(valid, { method: 'GET' })).status, 405)
  assert.equal((await f.send(valid, { headers: { 'content-type': 'text/plain' } })).status, 400)
  assert.equal((await f.send(valid, { raw: '{broken' })).status, 400)
  assert.equal((await f.send(valid, { raw: JSON.stringify({ action: 'status', pad: 'x'.repeat(8200) }) })).status, 400)
  assert.equal((await f.send({ action: 'run', command: 'rm' })).status, 400)
  assert.equal((await f.send({ action: 'status', extra: true })).status, 400)
  assert.equal(f.calls.length, 0)
  const ok = await f.send(valid)
  assert.equal(ok.status, 200)
  assert.equal(ok.json().context, 'instance.context')
  assert.equal(f.calls[0].action, 'status')
})

test('route: confirmations bind context, configure persists only validated settings, secret returns opaque references', async t => {
  const f = fixture(t)
  for (const [body, status] of [
    [{ action: 'login', confirmed: true }, 409],
    [{ action: 'login', confirmed: false, context: 'instance.context' }, 400],
    [{ action: 'logout', confirmed: true, context: 'other-instance.context' }, 409],
    [{ action: 'logout', confirmed: true, context: 'instance.context' }, 200],
    [{ action: 'configure', path: '', scope: 'private', confirmed: true, context: 'instance.context' }, 200],
    [{ action: 'configure', path: '/definitely-missing/bdpan', scope: 'system', confirmed: true, context: 'instance.context' }, 400],
    [{ action: 'configure', path: '', scope: 'bogus', confirmed: true, context: 'instance.context' }, 400],
    [{ action: 'secret', pwd: 'ab1', context: 'instance.context' }, 400],
    [{ action: 'secret', pwd: 'Ab12', context: 'instance.context' }, 200],
    [{ action: 'secret', pwd: 'No00', context: 'instance.context' }, 409],
  ] as const) {
    const result = await f.send(body)
    assert.equal(result.status, status, JSON.stringify(body))
    assert.equal(result.body.includes('Ab12'), false)
  }
  assert.deepEqual(f.saves, [{ path: '', scope: 'private' }])
  assert.deepEqual(f.calls.map(c => c.action), ['logout', 'secret', 'secret'])
  assert.equal(f.calls.at(-1)!.pwd, 'No00')
})

test('route: service failures and passcodes do not leak in responses', async t => {
  const f = fixture(t, async () => { throw new Error('raw token secret-value') })
  const failed = await f.send({ action: 'secret', pwd: 'Ab12', context: 'instance.context' })
  assert.equal(failed.status, 500)
  assert.equal(failed.body.includes('secret-value'), false)
  assert.equal(failed.body.includes('Ab12'), false)
  const aborted = fixture(t, async (action, pwd) => {
    assert.equal(action, 'secret')
    assert.equal(pwd, 'Ab12')
    return { path: '', scope: 'system', status: 'connected', context: 'instance.context', pwdRef: 'one-use' }
  })
  const ok = await aborted.send({ action: 'secret', pwd: 'Ab12', context: 'instance.context' })
  assert.equal(ok.status, 200)
  assert.equal(ok.json().pwdRef, 'one-use')
  assert.equal(ok.body.includes('Ab12'), false)
})
