import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { PluginCatalog } from '../src/host/catalog.ts'
import { createToolManagerHttpRoute, isSameOriginOwnerPost } from '../src/host/http.ts'
import { ToolsOwnershipObserver } from '../src/host/observer.ts'
import { ContributionRegistry } from '../src/host/service.ts'
import { SessionManager } from '../src/host/session-manager.ts'
import { ToolManagerStore } from '../src/host/store.ts'

function makeReq(opts: {
  method?: string
  headers?: Record<string, string>
  body?: string
}) {
  const body = opts.body ?? '{}'
  return {
    method: opts.method ?? 'POST',
    headers: {
      host: '127.0.0.1:4321',
      origin: 'http://127.0.0.1:4321',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      ...opts.headers,
    },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body, 'utf8')
    },
  } as any
}

function makeRes() {
  const out = { status: 0, headers: {} as Record<string, string>, body: '' }
  const res: any = {
    destroyed: false,
    writableEnded: false,
    writeHead(status: number, headers: Record<string, string>) {
      out.status = status
      out.headers = headers
    },
    end(chunk: string) {
      out.body = chunk
      this.writableEnded = true
    },
  }
  return { res, out }
}

test('isSameOriginOwnerPost enforces owner principal, same-origin Origin, and Sec-Fetch-Site', () => {
  const validReq = makeReq({})
  assert.equal(isSameOriginOwnerPost(validReq, { principal: { kind: 'owner' } }), true)
  assert.equal(isSameOriginOwnerPost(validReq, { principal: { kind: 'guest' } }), false)
  assert.equal(isSameOriginOwnerPost(validReq, undefined), false)

  const crossOrigin = makeReq({ headers: { origin: 'https://evil.example' } })
  assert.equal(isSameOriginOwnerPost(crossOrigin, { principal: { kind: 'owner' } }), false)

  const crossSite = makeReq({ headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(isSameOriginOwnerPost(crossSite, { principal: { kind: 'owner' } }), false)

  const missingOrigin = makeReq({ headers: { origin: '' } })
  assert.equal(isSameOriginOwnerPost(missingOrigin, { principal: { kind: 'owner' } }), false)
})

test('HTTP route enforces auth, method, content-type, payload limits, and validates RPC inputs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tm-http-'))
  try {
    const store = new ToolManagerStore(dir)
    const observer = new ToolsOwnershipObserver({
      tools: { register: () => () => {} },
      locateOwner: () => undefined,
      onOwnershipChanged: () => {},
    })
    const contributions = new ContributionRegistry({
      locateCaller: () => undefined,
      onChange: () => {},
    })
    const catalog = new PluginCatalog({
      getLoader: () => ({ entries: () => [] }),
      getPluginPackages: () => undefined,
      getTools: () => undefined,
      store,
      observer,
      contributions,
    })
    const sessionManager = new SessionManager({ store, catalog, contributions })
    const route = createToolManagerHttpRoute({ store, catalog, sessionManager })
    const owner = { principal: { kind: 'owner' } }

    // 403 for non-owner
    {
      const { res, out } = makeRes()
      await route.handler(makeReq({ body: JSON.stringify({ action: 'state.get' }) }), res, { principal: { kind: 'remote' } })
      assert.equal(out.status, 403)
    }

    // 405 for GET
    {
      const { res, out } = makeRes()
      await route.handler(makeReq({ method: 'GET' }), res, owner)
      assert.equal(out.status, 405)
    }

    // 400 for wrong Content-Type
    {
      const { res, out } = makeRes()
      await route.handler(makeReq({ headers: { 'content-type': 'text/plain' } }), res, owner)
      assert.equal(out.status, 400)
    }

    // 413 for oversized payload (> 256KB)
    {
      const { res, out } = makeRes()
      const huge = JSON.stringify({ action: 'state.get', pad: 'x'.repeat(300 * 1024) })
      await route.handler(makeReq({ body: huge }), res, owner)
      assert.equal(out.status, 413)
    }

    // 400 for unknown action
    {
      const { res, out } = makeRes()
      await route.handler(makeReq({ body: JSON.stringify({ action: 'unknown.op' }) }), res, owner)
      assert.equal(out.status, 400)
    }

    // 200 for valid state.get & policy.update
    {
      const { res, out } = makeRes()
      await route.handler(makeReq({ body: JSON.stringify({ action: 'policy.update', subagentInheritParentActivations: true }) }), res, owner)
      assert.equal(out.status, 200)
      assert.equal(out.headers['Cache-Control'], 'no-store')
      const data = JSON.parse(out.body)
      assert.equal(data.subagentInheritParentActivations, true)
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
