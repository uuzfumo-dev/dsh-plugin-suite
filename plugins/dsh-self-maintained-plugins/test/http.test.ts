import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createGroupRoute, type RoutePeer } from '../src/http.ts'
import { createGroupStorage } from '../src/storage.ts'

function mockReq(options: {
  method?: string
  headers?: Record<string, string>
  body?: string
}): IncomingMessage {
  const stream = Readable.from(options.body !== undefined ? [options.body] : [])
  return Object.assign(stream, {
    method: options.method ?? 'POST',
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      ...options.headers,
    },
  }) as unknown as IncomingMessage
}

function mockRes() {
  let statusCode = 0
  let rawBody = ''
  const fake = {
    destroyed: false,
    writableEnded: false,
    writeHead(code: number) {
      statusCode = code
      return fake
    },
    end(chunk?: string) {
      if (chunk) rawBody += chunk
      fake.writableEnded = true
      return fake
    },
  }
  const res = fake as unknown as ServerResponse
  return {
    res,
    get statusCode() { return statusCode },
    json() { return JSON.parse(rawBody) as Record<string, unknown> },
  }
}

const ownerPeer: RoutePeer = { principal: { kind: 'owner' } }

describe('createGroupRoute', () => {
  it('enforces owner same-origin, POST, and validates payloads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sm-http-'))
    try {
      const storage = createGroupStorage(join(dir, 'web.json'))
      const route = createGroupRoute(storage)

      // Reject non-owner
      {
        const out = mockRes()
        await route.handler(mockReq({ body: JSON.stringify({ action: 'list' }) }), out.res, { principal: { kind: 'guest' } })
        assert.equal(out.statusCode, 403)
      }

      // Reject cross-origin
      {
        const out = mockRes()
        await route.handler(
          mockReq({ headers: { origin: 'https://evil.example' }, body: JSON.stringify({ action: 'list' }) }),
          out.res,
          ownerPeer,
        )
        assert.equal(out.statusCode, 403)
      }

      // Reject GET
      {
        const out = mockRes()
        await route.handler(mockReq({ method: 'GET' }), out.res, ownerPeer)
        assert.equal(out.statusCode, 405)
      }

      // Happy path: list -> move to self-maintained -> move back to installed -> set
      {
        const out = mockRes()
        await route.handler(mockReq({ body: JSON.stringify({ action: 'list' }) }), out.res, ownerPeer)
        assert.equal(out.statusCode, 200)
        assert.deepEqual(out.json().packages, [])
      }
      {
        const out = mockRes()
        await route.handler(
          mockReq({ body: JSON.stringify({ action: 'move', packageName: 'dsh-bdpan', target: 'self-maintained' }) }),
          out.res,
          ownerPeer,
        )
        assert.equal(out.statusCode, 200)
        assert.deepEqual(out.json().packages, ['dsh-bdpan'])
      }
      {
        const out = mockRes()
        await route.handler(
          mockReq({ body: JSON.stringify({ action: 'move', packageName: 'dsh-bdpan', target: 'installed' }) }),
          out.res,
          ownerPeer,
        )
        assert.equal(out.statusCode, 200)
        assert.deepEqual(out.json().packages, [])
      }
      {
        const out = mockRes()
        await route.handler(
          mockReq({ body: JSON.stringify({ action: 'move', packageName: '../bad', target: 'self-maintained' }) }),
          out.res,
          ownerPeer,
        )
        assert.equal(out.statusCode, 400)
      }
      {
        const out = mockRes()
        await route.handler(
          mockReq({ body: JSON.stringify({ action: 'set', packages: ['dsh-a', 'dsh-b'] }) }),
          out.res,
          ownerPeer,
        )
        assert.equal(out.statusCode, 200)
        assert.deepEqual(out.json().packages, ['dsh-a', 'dsh-b'])
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
