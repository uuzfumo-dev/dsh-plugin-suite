import type { IncomingMessage, ServerResponse } from 'node:http'
import { API_PATH, isValidPackageName, MAX_PACKAGES, type GroupTarget } from './shared.ts'
import type { GroupStorage } from './storage.ts'

export interface RoutePeer {
  principal?: { kind?: string }
  signal?: AbortSignal
}

const MAX_BODY_BYTES = 65_536

function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin || !URL.canParse(origin)) return false
  const parsed = new URL(origin)
  if (!/^https?:$/.test(parsed.protocol)) return false
  if (parsed.host !== req.headers.host) return false
  const fetchSite = req.headers['sec-fetch-site']
  if (fetchSite && fetchSite !== 'same-origin') return false
  return true
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(data))
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  let raw = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    raw += chunk
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

export function createGroupRoute(storage: GroupStorage) {
  return {
    kind: 'exact' as const,
    path: API_PATH,
    auth: 'required' as const,
    async handler(req: IncomingMessage, res: ServerResponse, peer?: RoutePeer): Promise<void> {
      if (peer?.principal?.kind !== 'owner' || !isSameOrigin(req)) {
        return sendJson(res, 403, { error: 'Owner same-origin requests only' })
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { error: 'POST only' })
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        return sendJson(res, 400, { error: 'Expected application/json' })
      }

      const body = await readJsonBody(req)
      if (!body) {
        return sendJson(res, 400, { error: 'Invalid JSON body' })
      }

      try {
        switch (body.action) {
          case 'list': {
            const state = await storage.read()
            return sendJson(res, 200, state)
          }
          case 'move': {
            const { packageName, target } = body
            if (!isValidPackageName(packageName) || (target !== 'installed' && target !== 'self-maintained')) {
              return sendJson(res, 400, { error: 'Invalid packageName or target' })
            }
            const state = await storage.move(packageName, target as GroupTarget)
            return sendJson(res, 200, state)
          }
          case 'set': {
            const { packages } = body
            if (!Array.isArray(packages) || packages.length > MAX_PACKAGES || !packages.every(isValidPackageName)) {
              return sendJson(res, 400, { error: 'Invalid packages array' })
            }
            const state = await storage.set(packages)
            return sendJson(res, 200, state)
          }
          default:
            return sendJson(res, 400, { error: 'Unknown action' })
        }
      } catch {
        return sendJson(res, 500, { error: 'Failed to update self-maintained plugin groups' })
      }
    },
  }
}
