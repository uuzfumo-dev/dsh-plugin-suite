import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Settings } from './cli'
import { locate } from './runner'
import { record } from './results'
import type { BdpanService } from './service'

interface Peer { principal: { kind: string }; signal: AbortSignal }

export function route(service: BdpanService, save: (next: Settings) => Promise<void>) {
  return {
    kind: 'exact', path: '/api/dsh-bdpan', auth: 'required',
    async handler(req: IncomingMessage, res: ServerResponse, peer?: Peer) {
      const send = (code: number, data: unknown) => {
        if (res.destroyed || res.writableEnded) return
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        res.end(JSON.stringify(data))
      }
      const invalid = () => send(400, { error: '请求无效 / Invalid request' })
      const origin = req.headers.origin
      if (peer?.principal.kind !== 'owner' || !origin || !URL.canParse(origin) || new URL(origin).host !== req.headers.host ||
          !/^https?:\/\//.test(origin) || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
        return send(403, { error: '仅限本机配置所有者 / Owner only' })
      }
      if (req.method !== 'POST') return send(405, { error: 'POST only' })
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return invalid()
      const closed = new AbortController()
      res.once('close', () => closed.abort())
      const signal = AbortSignal.any([closed.signal, peer.signal])
      let body: Record<string, unknown>
      try {
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 8192) return invalid()
        }
        body = record(JSON.parse(raw))
      } catch { return invalid() }
      const { action, path, scope, confirmed, pwd, context } = body
      if (['login', 'logout', 'secret', 'configure'].includes(String(action)) && !service.auth.accepts(context)) {
        return send(409, { error: '请刷新后重新确认 / Refresh and confirm again' })
      }
      const only = (...extras: string[]) => Object.keys(body).every(k => k === 'action' || extras.includes(k))
      try {
        switch (action) {
          case 'configure': {
            if (!only('confirmed', 'path', 'scope', 'context') || confirmed !== true || typeof path !== 'string' ||
                (scope !== 'private' && scope !== 'system')) return invalid()
            if (path) {
              try { await locate(path) } catch { return send(400, { error: '请指定可信 bdpan 的可执行绝对路径 / Check the absolute path to bdpan' }) }
            }
            await save({ path, scope })
            return send(200, { path, scope, status: 'signedOut' }) // Client reads effective state after reconciliation.
          }
          case 'login': case 'logout':
            if (!only('confirmed', 'context') || confirmed !== true) return invalid()
            break
          case 'secret':
            if (!only('pwd', 'context') || typeof pwd !== 'string' || !/^[a-zA-Z0-9]{4}$/.test(pwd)) return invalid()
            break
          case 'status': case 'check': case 'cancel':
            if (!only()) return invalid()
            break
          default: return invalid()
        }
        const state = await service.settings(action, signal, typeof pwd === 'string' ? pwd : undefined, typeof context === 'string' ? context : undefined)
        if (action === 'secret' && !state.pwdRef) return send(409, { error: '无法核实登录账号 / Cannot verify account' })
        return send(200, state)
      } catch {
        // No process output, authorization URL or raw configuration errors reach diagnostics.
        return send(500, { error: '操作失败，请检查配置后刷新 / Check configuration and refresh' })
      }
    },
  } as const
}
