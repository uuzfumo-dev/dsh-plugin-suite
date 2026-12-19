/**
 * Owner-only same-origin HTTP JSON RPC endpoint mounted under `ctx.webServer` (`/api/dsh-tool-manager`).
 * Enforces owner principal, strict Origin / Sec-Fetch-Site same-origin checks, method & content-type
 * validation, body size cap, and strict input sanitization (FR-1.3 & NFR Security).
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  TOOL_MANAGER_HTTP_PATH,
  type ReindexPluginResult,
  type ToolManagerStateSnapshot,
} from '../shared/types.ts'
import type { PluginCatalog } from './catalog.ts'
import type { SessionManager } from './session-manager.ts'
import type { ToolManagerStore } from './store.ts'

export interface HttpPeer {
  readonly principal?: { readonly kind?: string }
  readonly signal?: AbortSignal
}

const MAX_BODY_BYTES = 256 * 1024

class HttpStatusError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(data))
}

export function isSameOriginOwnerPost(req: IncomingMessage, peer?: HttpPeer): boolean {
  if (peer?.principal?.kind !== 'owner') return false
  const host = req.headers.host
  const origin = req.headers.origin
  if (!host || !origin || !URL.canParse(origin)) return false
  if (!/^https?:\/\//i.test(origin)) return false
  if (new URL(origin).host !== host) return false
  const secFetchSite = req.headers['sec-fetch-site']
  if (secFetchSite && secFetchSite !== 'same-origin') return false
  return true
}

async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer)
    total += buf.length
    if (total > maxBytes) {
      throw new HttpStatusError(413, 'Request body too large')
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new HttpStatusError(400, 'Invalid JSON body')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpStatusError(400, 'Expected a JSON object body')
  }
  return parsed as Record<string, unknown>
}

function reqStr(v: unknown, field: string): string {
  if (typeof v !== 'string' || !v.trim()) {
    throw new HttpStatusError(400, `Missing or invalid "${field}"`)
  }
  return v.trim()
}

function parseStringList(v: unknown, field: string): string[] {
  if (!Array.isArray(v)) {
    throw new HttpStatusError(400, `"${field}" must be an array of strings`)
  }
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') {
      throw new HttpStatusError(400, `"${field}" must contain only strings`)
    }
    const trimmed = item.trim()
    if (trimmed) out.push(trimmed)
  }
  return out
}

export interface ToolManagerHttpDeps {
  readonly store: ToolManagerStore
  readonly catalog: PluginCatalog
  readonly sessionManager: SessionManager
}

export function buildStateSnapshot(deps: ToolManagerHttpDeps): ToolManagerStateSnapshot {
  const eligible = deps.catalog.listEligiblePlugins()
  const views = eligible.map(p => deps.catalog.toPluginView(p))
  const managedViews = views.filter(p => p.managed)
  const managedToolsCount = managedViews.reduce((sum, p) => sum + p.toolCount, 0)

  return {
    subagentInheritParentActivations: deps.store.getSubagentInheritParentActivations(),
    plugins: views,
    stats: {
      totalEligible: views.length,
      managedCount: managedViews.length,
      managedToolsCount,
      activeSessionsCount: deps.sessionManager.getActiveSessionCount(),
    },
    updatedAt: deps.store.getConfig().updatedAt,
  }
}

export function createToolManagerHttpRoute(deps: ToolManagerHttpDeps) {
  return {
    kind: 'exact' as const,
    path: TOOL_MANAGER_HTTP_PATH,
    auth: 'required' as const,
    async handler(req: IncomingMessage, res: ServerResponse, peer?: HttpPeer): Promise<void> {
      if (!isSameOriginOwnerPost(req, peer)) {
        return sendJson(res, 403, { error: 'Owner same-origin access required' })
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { error: 'POST only' })
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        return sendJson(res, 400, { error: 'Content-Type must be application/json' })
      }

      try {
        const body = await readJsonBody(req)
        const action = reqStr(body.action, 'action')

        switch (action) {
          case 'state.get': {
            return sendJson(res, 200, buildStateSnapshot(deps))
          }

          case 'mentions.list': {
            return sendJson(res, 200, {
              plugins: deps.catalog.listMentionCandidates(),
            })
          }

          case 'policy.update': {
            if (typeof body.subagentInheritParentActivations !== 'boolean') {
              throw new HttpStatusError(400, '"subagentInheritParentActivations" must be a boolean')
            }
            await deps.store.setSubagentInheritParentActivations(body.subagentInheritParentActivations)
            return sendJson(res, 200, buildStateSnapshot(deps))
          }

          case 'plugin.setManaged': {
            const pluginId = reqStr(body.pluginId, 'pluginId')
            if (typeof body.managed !== 'boolean') {
              throw new HttpStatusError(400, '"managed" must be a boolean')
            }
            const autoProbe = body.autoProbe !== false
            const { reindex } = await deps.catalog.setPluginManaged(pluginId, body.managed, { autoProbe })
            deps.sessionManager.reconcileAllAgents()
            return sendJson(res, 200, {
              ...(reindex ? { reindex } : {}),
              snapshot: buildStateSnapshot(deps),
            })
          }

          case 'plugin.updateAliases': {
            const pluginId = reqStr(body.pluginId, 'pluginId')
            const aliases = parseStringList(body.aliases, 'aliases')
            await deps.store.updatePluginConfig(pluginId, { aliases })
            return sendJson(res, 200, buildStateSnapshot(deps))
          }

          case 'plugin.updateManualTools': {
            const pluginId = reqStr(body.pluginId, 'pluginId')
            const manualTools = parseStringList(body.manualTools, 'manualTools')
            await deps.store.updatePluginConfig(pluginId, { manualTools })
            deps.sessionManager.reconcileAllAgents()
            return sendJson(res, 200, buildStateSnapshot(deps))
          }

          case 'plugin.reindex': {
            const pluginId = reqStr(body.pluginId, 'pluginId')
            const outcome = await deps.catalog.reindexPlugin(pluginId)
            deps.sessionManager.reconcileAllAgents()
            const response: ReindexPluginResult = {
              ...outcome,
              snapshot: buildStateSnapshot(deps),
            }
            return sendJson(res, 200, response)
          }

          default:
            throw new HttpStatusError(400, `Unknown action: ${action}`)
        }
      } catch (err) {
        if (err instanceof HttpStatusError) {
          return sendJson(res, err.status, { error: err.message })
        }
        const message = err instanceof Error ? err.message : 'Internal server error'
        return sendJson(res, 500, { error: message })
      }
    },
  }
}
