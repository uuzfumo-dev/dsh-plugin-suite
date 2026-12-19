import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TrackerHostService } from './host-service.ts'
import { API_PATH, type TrackedItemInput } from './shared.ts'

export interface RoutePeer {
  principal?: { kind?: string }
  signal?: AbortSignal
}

const MAX_BODY_BYTES = 256 * 1024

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

export function createTrackerRoute(service: TrackerHostService) {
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
          case 'snapshot': {
            const snapshot = await service.getSnapshot()
            return sendJson(res, 200, snapshot)
          }
          case 'add': {
            const item = body.item as TrackedItemInput | undefined
            if (!item || typeof item !== 'object') {
              return sendJson(res, 400, { error: 'Missing item payload' })
            }
            const checkImmediately = body.checkImmediately !== false
            const result = await service.addItem(item, checkImmediately)
            return sendJson(res, 200, result)
          }
          case 'update': {
            const id = typeof body.id === 'string' ? body.id : ''
            const item = body.item as TrackedItemInput | undefined
            if (!id || !item || typeof item !== 'object') {
              return sendJson(res, 400, { error: 'Missing id or item payload' })
            }
            const checkImmediately = body.checkImmediately !== false
            const result = await service.updateItem(id, item, checkImmediately)
            return sendJson(res, 200, result)
          }
          case 'set-local-version': {
            const id = typeof body.id === 'string' ? body.id : ''
            if (!id) return sendJson(res, 400, { error: 'Missing id' })
            const localVersion = typeof body.localVersion === 'string' ? body.localVersion : null
            const result = await service.setLocalVersion(id, localVersion)
            return sendJson(res, 200, result)
          }
          case 'remove': {
            const id = typeof body.id === 'string' ? body.id : ''
            if (!id) return sendJson(res, 400, { error: 'Missing id' })
            const snapshot = await service.removeItem(id)
            return sendJson(res, 200, snapshot)
          }
          case 'import': {
            const items = Array.isArray(body.items) ? (body.items as TrackedItemInput[]) : null
            if (!items) return sendJson(res, 400, { error: 'Missing items array' })
            const checkImmediately = body.checkImmediately !== false
            const result = await service.importItems(items, checkImmediately)
            return sendJson(res, 200, result)
          }
          case 'check': {
            const id = typeof body.id === 'string' ? body.id : ''
            if (!id) return sendJson(res, 400, { error: 'Missing id' })
            const result = await service.checkItem(id)
            return sendJson(res, 200, result)
          }
          case 'check-all': {
            const snapshot = await service.checkAll()
            return sendJson(res, 200, snapshot)
          }
          case 'settings': {
            const settings = body.settings as Record<string, unknown> | undefined
            if (!settings || typeof settings !== 'object') {
              return sendJson(res, 400, { error: 'Missing settings object' })
            }
            const snapshot = await service.updateSettings(settings as any)
            return sendJson(res, 200, snapshot)
          }
          case 'preview-index': {
            const indexUrl = typeof body.indexUrl === 'string' ? body.indexUrl : ''
            if (!indexUrl) return sendJson(res, 400, { error: 'Missing indexUrl' })
            const preview = await service.previewIndex(indexUrl)
            return sendJson(res, 200, preview)
          }
          default:
            return sendJson(res, 400, { error: 'Unknown action' })
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Request failed'
        const isClientError = /invalid|missing|please provide|not found|limit/i.test(message)
        return sendJson(res, isClientError ? 400 : 500, { error: message })
      }
    },
  }
}
