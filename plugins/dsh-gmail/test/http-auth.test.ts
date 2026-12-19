import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { GmailAuthManager } from '../src/host/auth.ts'
import { GmailClient } from '../src/host/gmail-client.ts'
import { createGmailHttpRoutes } from '../src/host/http.ts'
import type { DshPermissionContextLike } from '../src/host/permission-guard.ts'
import { ProxyFetchClient } from '../src/host/proxy.ts'
import { GmailStore } from '../src/host/store.ts'

function createMockReq(opts: {
  method?: string
  url?: string
  headers?: Record<string, string>
  body?: string
}) {
  const stream = Readable.from(opts.body ? [Buffer.from(opts.body, 'utf8')] : []) as any
  stream.method = opts.method ?? 'POST'
  stream.url = opts.url ?? '/api/dsh-gmail'
  stream.headers = opts.headers ?? {}
  return stream
}

function createMockRes() {
  const state = {
    status: 0,
    headers: {} as Record<string, string>,
    body: '',
    writableEnded: false,
    destroyed: false,
  }
  const res: any = {
    get writableEnded() { return state.writableEnded },
    get destroyed() { return state.destroyed },
    once() {},
    writeHead(status: number, headers: Record<string, string>) {
      state.status = status
      state.headers = headers
    },
    end(chunk?: string | Buffer) {
      if (chunk) state.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk
      state.writableEnded = true
    },
  }
  return { res, state }
}

describe('HTTP owner-only security boundary', () => {
  it('rejects non-owner, cross-origin, bad Sec-Fetch-Site, non-POST, non-JSON, and oversized bodies', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-gmail-http-'))
    try {
      const store = new GmailStore(tmpDir)
      const proxy = new ProxyFetchClient({ env: {} })
      const auth = new GmailAuthManager(store, proxy, { enableLoopbackServer: false })
      const client = new GmailClient(store, auth, proxy)
      const ctx: DshPermissionContextLike = { get: () => undefined }
      const [rpcRoute] = createGmailHttpRoutes({ ctx, store, auth, client })

      const validHeaders = {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      }

      // 1. Non-owner rejected with 403
      {
        const { res, state } = createMockRes()
        await rpcRoute.handler(
          createMockReq({ headers: validHeaders, body: JSON.stringify({ action: 'settings.get' }) }),
          res,
          { principal: { kind: 'guest' } },
        )
        assert.equal(state.status, 403)
      }

      // 2. Cross-origin rejected with 403
      {
        const { res, state } = createMockRes()
        await rpcRoute.handler(
          createMockReq({
            headers: { ...validHeaders, origin: 'https://evil.example.com' },
            body: JSON.stringify({ action: 'settings.get' }),
          }),
          res,
          { principal: { kind: 'owner' } },
        )
        assert.equal(state.status, 403)
      }

      // 3. Cross-site Sec-Fetch-Site rejected with 403
      {
        const { res, state } = createMockRes()
        await rpcRoute.handler(
          createMockReq({
            headers: { ...validHeaders, 'sec-fetch-site': 'cross-site' },
            body: JSON.stringify({ action: 'settings.get' }),
          }),
          res,
          { principal: { kind: 'owner' } },
        )
        assert.equal(state.status, 403)
      }

      // 4. Non-POST rejected with 405
      {
        const { res, state } = createMockRes()
        await rpcRoute.handler(
          createMockReq({ method: 'GET', headers: validHeaders }),
          res,
          { principal: { kind: 'owner' } },
        )
        assert.equal(state.status, 405)
      }

      // 5. Non-JSON Content-Type rejected with 400
      {
        const { res, state } = createMockRes()
        await rpcRoute.handler(
          createMockReq({
            headers: { ...validHeaders, 'content-type': 'text/plain' },
            body: '{"action":"settings.get"}',
          }),
          res,
          { principal: { kind: 'owner' } },
        )
        assert.equal(state.status, 400)
      }

      // 6. Oversized standard action rejected with 413
      {
        const huge = JSON.stringify({ action: 'settings.get', padding: 'a'.repeat(300_000) })
        const { res, state } = createMockRes()
        await rpcRoute.handler(
          createMockReq({
            headers: { ...validHeaders, 'content-length': String(huge.length) },
            body: huge,
          }),
          res,
          { principal: { kind: 'owner' } },
        )
        assert.equal(state.status, 413)
      }

      // 7. Legitimate owner same-origin POST succeeds with 200
      {
        const { res, state } = createMockRes()
        await rpcRoute.handler(
          createMockReq({
            headers: validHeaders,
            body: JSON.stringify({ action: 'settings.get' }),
          }),
          res,
          { principal: { kind: 'owner' } },
        )
        assert.equal(state.status, 200)
        const parsed = JSON.parse(state.body)
        assert.equal(Array.isArray(parsed.accounts), true)
      }

      auth.dispose()
      proxy.dispose()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
