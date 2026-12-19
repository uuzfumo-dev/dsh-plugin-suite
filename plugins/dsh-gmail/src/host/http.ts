/**
 * Owner-only HTTP routes mounted under `ctx.webServer` (`/api/dsh-gmail*`).
 * Enforces owner principal, same-origin Origin / Sec-Fetch-Site checks, and strict body limits.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GmailScopeMode, GmailVacationSettings } from '../shared/types.ts'
import {
  parseGoogleCredentialsJson,
  renderCallbackHtml,
  type GmailAuthManager,
} from './auth.ts'
import { GmailApiError, type GmailClient } from './gmail-client.ts'
import type { MimeAttachmentInput } from './mime.ts'
import {
  resolveSessionPermissionById,
  type DshPermissionContextLike,
} from './permission-guard.ts'
import type { GmailStore } from './store.ts'

export interface HttpPeer {
  readonly principal: { readonly kind: string }
  readonly signal?: AbortSignal
}

const MAX_STANDARD_BODY_BYTES = 256 * 1024
const MAX_UPLOAD_BODY_BYTES = 32 * 1024 * 1024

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

export function isSameOriginOwnerGet(req: IncomingMessage, peer?: HttpPeer): boolean {
  if (peer?.principal?.kind !== 'owner') return false
  const secFetchSite = req.headers['sec-fetch-site']
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') return false
  const origin = req.headers.origin
  if (origin) {
    if (!URL.canParse(origin) || new URL(origin).host !== req.headers.host) return false
  }
  return true
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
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

class HttpStatusError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
}

function asStrArr(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(s => s.trim())
}

function parseInlineAttachments(raw: unknown): MimeAttachmentInput[] {
  if (!Array.isArray(raw)) return []
  const out: MimeAttachmentInput[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const filename = asStr(obj.filename)
    const mimeType = asStr(obj.mimeType) ?? 'application/octet-stream'
    const contentBase64 = typeof obj.contentBase64 === 'string' ? obj.contentBase64 : ''
    if (!filename || !contentBase64) continue
    out.push({
      filename,
      mimeType,
      content: Buffer.from(contentBase64, 'base64'),
    })
  }
  return out
}

export interface GmailHttpRoutesDeps {
  ctx: DshPermissionContextLike
  store: GmailStore
  auth: GmailAuthManager
  client: GmailClient
}

export function createGmailHttpRoutes(deps: GmailHttpRoutesDeps) {
  const { ctx, store, auth, client } = deps

  const rpcRoute = {
    kind: 'exact' as const,
    path: '/api/dsh-gmail',
    auth: 'required' as const,
    async handler(req: IncomingMessage, res: ServerResponse, peer?: HttpPeer) {
      if (!isSameOriginOwnerPost(req, peer)) {
        return sendJson(res, 403, { error: '仅限本机配置所有者 / Owner only' })
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { error: 'POST only' })
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        return sendJson(res, 400, { error: 'Content-Type must be application/json' })
      }

      const closed = new AbortController()
      res.once('close', () => closed.abort())
      const signal = peer?.signal ? AbortSignal.any([closed.signal, peer.signal]) : closed.signal

      try {
        const contentLength = Number(req.headers['content-length'] ?? 0)
        const allowLarge = Number.isFinite(contentLength) && contentLength > MAX_STANDARD_BODY_BYTES
        const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES)
        const action = asStr(body.action)
        if (!action) {
          return sendJson(res, 400, { error: 'Missing action' })
        }

        const uploadActions = new Set([
          'messages.send',
          'messages.reply',
          'messages.forward',
          'drafts.create',
          'drafts.update',
        ])
        if (allowLarge && !uploadActions.has(action)) {
          return sendJson(res, 413, { error: 'Payload too large for this action' })
        }

        switch (action) {
          // ---- Settings & OAuth ----
          case 'settings.get': {
            return sendJson(res, 200, await auth.getSettingsState())
          }
          case 'settings.save': {
            const proxyUrl = typeof body.proxyUrl === 'string' ? auth.validateProxyInput(body.proxyUrl) : undefined
            const scopeMode = body.scopeMode === 'modify' || body.scopeMode === 'full' ? (body.scopeMode as GmailScopeMode) : undefined
            const defaultMaxBodyChars = typeof body.defaultMaxBodyChars === 'number' ? body.defaultMaxBodyChars : undefined
            await store.updateOAuthAndSettings({
              clientId: typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId : undefined,
              clientSecret: typeof body.clientSecret === 'string' && body.clientSecret.trim() ? body.clientSecret : undefined,
              proxyUrl,
              scopeMode,
              defaultMaxBodyChars,
            })
            return sendJson(res, 200, await auth.getSettingsState())
          }
          case 'settings.importCredentials': {
            const rawJson = typeof body.credentialsJson === 'string' ? body.credentialsJson : ''
            const parsed = parseGoogleCredentialsJson(rawJson)
            await store.updateOAuthAndSettings({
              clientId: parsed.clientId,
              clientSecret: parsed.clientSecret,
            })
            return sendJson(res, 200, await auth.getSettingsState())
          }
          case 'oauth.start': {
            const scopeMode = body.scopeMode === 'modify' || body.scopeMode === 'full' ? (body.scopeMode as GmailScopeMode) : undefined
            const useWebServerCallback = body.useWebServerCallback === true
            const origin = req.headers.origin
            const started = await auth.startOAuth({
              scopeMode,
              useWebServerCallback,
              webCallbackOrigin: origin,
            })
            return sendJson(res, 200, {
              ...started,
              stateSnapshot: await auth.getSettingsState(),
            })
          }
          case 'oauth.complete': {
            const account = await auth.completeOAuth({
              code: asStr(body.code),
              state: asStr(body.state),
              codeOrUrl: typeof body.codeOrUrl === 'string' ? body.codeOrUrl : undefined,
            })
            return sendJson(res, 200, {
              account,
              stateSnapshot: await auth.getSettingsState(),
            })
          }
          case 'oauth.cancel': {
            auth.cancelPendingAuth()
            return sendJson(res, 200, await auth.getSettingsState())
          }
          case 'accounts.setDefault': {
            const email = asStr(body.email)
            if (!email) throw new HttpStatusError(400, 'Missing email')
            await store.setDefaultAccount(email)
            return sendJson(res, 200, await auth.getSettingsState())
          }
          case 'accounts.remove': {
            const email = asStr(body.email)
            if (!email) throw new HttpStatusError(400, 'Missing email')
            await auth.revokeAndRemoveAccount(email)
            return sendJson(res, 200, await auth.getSettingsState())
          }
          case 'accounts.test': {
            const result = await auth.testConnection(asStr(body.account))
            return sendJson(res, 200, result)
          }

          // ---- Session permission badge ----
          case 'session.permission': {
            const permission = resolveSessionPermissionById(ctx, asStr(body.sessionId))
            return sendJson(res, 200, { permission })
          }

          // ---- Gmail Browse & Read ----
          case 'labels.list': {
            return sendJson(res, 200, await client.listLabels({
              account: asStr(body.account),
              includeCounts: body.includeCounts !== false,
              signal,
            }))
          }
          case 'labels.create': {
            const name = asStr(body.name)
            if (!name) throw new HttpStatusError(400, 'Missing label name')
            return sendJson(res, 200, await client.createLabel({
              account: asStr(body.account),
              name,
              textColor: asStr(body.textColor),
              backgroundColor: asStr(body.backgroundColor),
              signal,
            }))
          }
          case 'labels.update': {
            const labelId = asStr(body.labelId)
            if (!labelId) throw new HttpStatusError(400, 'Missing labelId')
            return sendJson(res, 200, await client.updateLabel({
              account: asStr(body.account),
              labelId,
              name: asStr(body.name),
              textColor: asStr(body.textColor),
              backgroundColor: asStr(body.backgroundColor),
              signal,
            }))
          }
          case 'labels.delete': {
            const labelId = asStr(body.labelId)
            if (!labelId) throw new HttpStatusError(400, 'Missing labelId')
            return sendJson(res, 200, await client.deleteLabel({
              account: asStr(body.account),
              labelId,
              signal,
            }))
          }
          case 'threads.search': {
            return sendJson(res, 200, await client.searchThreads({
              account: asStr(body.account),
              q: asStr(body.q),
              labelIds: asStrArr(body.labelIds),
              includeSpamTrash: body.includeSpamTrash === true,
              maxResults: typeof body.maxResults === 'number' ? body.maxResults : 20,
              pageToken: asStr(body.pageToken),
              signal,
            }))
          }
          case 'threads.get': {
            const threadId = asStr(body.threadId)
            if (!threadId) throw new HttpStatusError(400, 'Missing threadId')
            return sendJson(res, 200, await client.getThread({
              account: asStr(body.account),
              threadId,
              mode: body.mode === 'summary' ? 'summary' : 'full',
              maxBodyCharsPerMessage: typeof body.maxBodyCharsPerMessage === 'number' ? body.maxBodyCharsPerMessage : 100_000,
              signal,
            }))
          }
          case 'messages.get': {
            const messageId = asStr(body.messageId)
            if (!messageId) throw new HttpStatusError(400, 'Missing messageId')
            return sendJson(res, 200, await client.getMessage({
              account: asStr(body.account),
              messageId,
              format: 'full',
              maxBodyChars: typeof body.maxBodyChars === 'number' ? body.maxBodyChars : 100_000,
              signal,
            }))
          }

          // ---- Gmail Human UI Write Actions (owner-only, not restricted by Agent read-only preset) ----
          case 'messages.modify': {
            return sendJson(res, 200, await client.modifyMessages({
              account: asStr(body.account),
              messageIds: asStrArr(body.messageIds),
              threadIds: asStrArr(body.threadIds),
              addLabelIds: asStrArr(body.addLabelIds),
              removeLabelIds: asStrArr(body.removeLabelIds),
              signal,
            }))
          }
          case 'messages.trash': {
            return sendJson(res, 200, await client.trashOrUntrash({
              account: asStr(body.account),
              action: body.untrash === true ? 'untrash' : 'trash',
              messageIds: asStrArr(body.messageIds),
              threadIds: asStrArr(body.threadIds),
              signal,
            }))
          }
          case 'messages.delete': {
            if (body.confirmPermanent !== true) {
              throw new HttpStatusError(400, 'confirmPermanent must be true')
            }
            return sendJson(res, 200, await client.deletePermanent({
              account: asStr(body.account),
              messageIds: asStrArr(body.messageIds),
              threadIds: asStrArr(body.threadIds),
              signal,
            }))
          }
          case 'messages.send': {
            const to = asStr(body.to)
            const subject = typeof body.subject === 'string' ? body.subject : ''
            if (!to) throw new HttpStatusError(400, 'Missing recipient "to"')
            return sendJson(res, 200, await client.sendMessage({
              account: asStr(body.account),
              to,
              cc: asStr(body.cc),
              bcc: asStr(body.bcc),
              subject,
              textBody: typeof body.textBody === 'string' ? body.textBody : undefined,
              htmlBody: typeof body.htmlBody === 'string' ? body.htmlBody : undefined,
              fromAlias: asStr(body.fromAlias),
              threadId: asStr(body.threadId),
              inReplyTo: asStr(body.inReplyTo),
              references: asStr(body.references),
              attachments: parseInlineAttachments(body.attachments),
              signal,
            }))
          }
          case 'messages.reply': {
            const messageId = asStr(body.messageId)
            if (!messageId) throw new HttpStatusError(400, 'Missing messageId')
            return sendJson(res, 200, await client.replyMessage({
              account: asStr(body.account),
              messageId,
              replyAll: body.replyAll === true,
              textBody: typeof body.textBody === 'string' ? body.textBody : undefined,
              htmlBody: typeof body.htmlBody === 'string' ? body.htmlBody : undefined,
              cc: asStr(body.cc),
              bcc: asStr(body.bcc),
              fromAlias: asStr(body.fromAlias),
              attachments: parseInlineAttachments(body.attachments),
              signal,
            }))
          }
          case 'messages.forward': {
            const messageId = asStr(body.messageId)
            const to = asStr(body.to)
            if (!messageId || !to) throw new HttpStatusError(400, 'Missing messageId or to')
            return sendJson(res, 200, await client.forwardMessage({
              account: asStr(body.account),
              messageId,
              to,
              cc: asStr(body.cc),
              bcc: asStr(body.bcc),
              note: typeof body.note === 'string' ? body.note : undefined,
              includeOriginalAttachments: body.includeOriginalAttachments !== false,
              fromAlias: asStr(body.fromAlias),
              attachments: parseInlineAttachments(body.attachments),
              signal,
            }))
          }
          case 'drafts.list': {
            return sendJson(res, 200, await client.listDrafts({
              account: asStr(body.account),
              q: asStr(body.q),
              maxResults: typeof body.maxResults === 'number' ? body.maxResults : 20,
              pageToken: asStr(body.pageToken),
              signal,
            }))
          }
          case 'drafts.get': {
            const draftId = asStr(body.draftId)
            if (!draftId) throw new HttpStatusError(400, 'Missing draftId')
            return sendJson(res, 200, await client.getDraft({
              account: asStr(body.account),
              draftId,
              signal,
            }))
          }
          case 'drafts.create': {
            return sendJson(res, 200, await client.createDraft({
              account: asStr(body.account),
              to: typeof body.to === 'string' ? body.to : '',
              cc: asStr(body.cc),
              bcc: asStr(body.bcc),
              subject: typeof body.subject === 'string' ? body.subject : '',
              textBody: typeof body.textBody === 'string' ? body.textBody : undefined,
              htmlBody: typeof body.htmlBody === 'string' ? body.htmlBody : undefined,
              fromAlias: asStr(body.fromAlias),
              threadId: asStr(body.threadId),
              inReplyTo: asStr(body.inReplyTo),
              references: asStr(body.references),
              attachments: parseInlineAttachments(body.attachments),
              signal,
            }))
          }
          case 'drafts.update': {
            const draftId = asStr(body.draftId)
            if (!draftId) throw new HttpStatusError(400, 'Missing draftId')
            return sendJson(res, 200, await client.updateDraft({
              account: asStr(body.account),
              draftId,
              to: typeof body.to === 'string' ? body.to : '',
              cc: asStr(body.cc),
              bcc: asStr(body.bcc),
              subject: typeof body.subject === 'string' ? body.subject : '',
              textBody: typeof body.textBody === 'string' ? body.textBody : undefined,
              htmlBody: typeof body.htmlBody === 'string' ? body.htmlBody : undefined,
              fromAlias: asStr(body.fromAlias),
              threadId: asStr(body.threadId),
              attachments: parseInlineAttachments(body.attachments),
              signal,
            }))
          }
          case 'drafts.send': {
            const draftId = asStr(body.draftId)
            if (!draftId) throw new HttpStatusError(400, 'Missing draftId')
            return sendJson(res, 200, await client.sendDraft({
              account: asStr(body.account),
              draftId,
              signal,
            }))
          }
          case 'drafts.delete': {
            const draftId = asStr(body.draftId)
            if (!draftId) throw new HttpStatusError(400, 'Missing draftId')
            return sendJson(res, 200, await client.deleteDraft({
              account: asStr(body.account),
              draftId,
              signal,
            }))
          }
          case 'mailbox.settings': {
            return sendJson(res, 200, await client.getMailboxSettings({
              account: asStr(body.account),
              section: 'all',
              signal,
            }))
          }
          case 'filters.create': {
            const criteria = (body.criteria && typeof body.criteria === 'object' ? body.criteria : {}) as Record<string, unknown>
            const filterAction = (body.filterAction && typeof body.filterAction === 'object' ? body.filterAction : {}) as Record<string, unknown>
            return sendJson(res, 200, await client.createFilter({
              account: asStr(body.account),
              criteria,
              action: filterAction,
              signal,
            }))
          }
          case 'filters.delete': {
            const filterId = asStr(body.filterId)
            if (!filterId) throw new HttpStatusError(400, 'Missing filterId')
            return sendJson(res, 200, await client.deleteFilter({
              account: asStr(body.account),
              filterId,
              signal,
            }))
          }
          case 'vacation.update': {
            const v = (body.vacation && typeof body.vacation === 'object' ? body.vacation : {}) as Record<string, unknown>
            const vacation: GmailVacationSettings = {
              enableAutoReply: Boolean(v.enableAutoReply),
              responseSubject: asStr(v.responseSubject),
              responseBodyPlainText: typeof v.responseBodyPlainText === 'string' ? v.responseBodyPlainText : undefined,
              restrictToContacts: typeof v.restrictToContacts === 'boolean' ? v.restrictToContacts : undefined,
              restrictToDomain: typeof v.restrictToDomain === 'boolean' ? v.restrictToDomain : undefined,
            }
            return sendJson(res, 200, await client.updateVacation({
              account: asStr(body.account),
              vacation,
              signal,
            }))
          }
          case 'attachments.fetch': {
            const messageId = asStr(body.messageId)
            const attachmentId = asStr(body.attachmentId)
            if (!messageId || !attachmentId) {
              throw new HttpStatusError(400, 'Missing messageId or attachmentId')
            }
            const { account, buffer, size } = await client.getAttachment({
              account: asStr(body.account),
              messageId,
              attachmentId,
              signal,
            })
            return sendJson(res, 200, {
              account,
              size,
              contentBase64: buffer.toString('base64'),
            })
          }
          default:
            return sendJson(res, 400, { error: `Unknown action: ${action}` })
        }
      } catch (err) {
        if (err instanceof HttpStatusError) {
          return sendJson(res, err.status, { error: err.message })
        }
        if (err instanceof GmailApiError) {
          const status = err.status >= 400 && err.status < 600 ? err.status : 502
          return sendJson(res, status, { error: err.message, code: err.code })
        }
        const msg = err instanceof Error ? err.message : 'Internal error'
        return sendJson(res, 500, { error: msg })
      }
    },
  }

  const attachmentDownloadRoute = {
    kind: 'exact' as const,
    path: '/api/dsh-gmail/attachment',
    auth: 'required' as const,
    async handler(req: IncomingMessage, res: ServerResponse, peer?: HttpPeer) {
      if (!isSameOriginOwnerGet(req, peer)) {
        return sendJson(res, 403, { error: 'Owner only' })
      }
      if (req.method !== 'GET') {
        return sendJson(res, 405, { error: 'GET only' })
      }
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const account = url.searchParams.get('account') || undefined
        const messageId = url.searchParams.get('messageId') || ''
        const attachmentId = url.searchParams.get('attachmentId') || ''
        const filename = (url.searchParams.get('filename') || 'attachment.bin').replace(/[\r\n"\\]/g, '_')
        const mimeType = (url.searchParams.get('mimeType') || 'application/octet-stream').replace(/[\r\n]/g, '')
        if (!messageId || !attachmentId) {
          return sendJson(res, 400, { error: 'Missing messageId or attachmentId' })
        }
        const { buffer } = await client.getAttachment({ account, messageId, attachmentId })
        if (res.destroyed || res.writableEnded) return
        res.writeHead(200, {
          'Content-Type': mimeType,
          'Content-Length': String(buffer.length),
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(buffer)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Download failed'
        return sendJson(res, 500, { error: msg })
      }
    },
  }

  const oauthCallbackRoute = {
    kind: 'exact' as const,
    path: '/api/dsh-gmail/oauth/callback',
    auth: 'required' as const,
    async handler(req: IncomingMessage, res: ServerResponse, peer?: HttpPeer) {
      if (peer?.principal?.kind !== 'owner') {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(renderCallbackHtml(false, '仅限本机所有者完成 OAuth 授权。'))
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const errParam = url.searchParams.get('error')
      const code = url.searchParams.get('code') ?? ''
      const state = url.searchParams.get('state') ?? ''
      if (errParam) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(renderCallbackHtml(false, `Google 授权失败或已取消：${errParam}`))
        return
      }
      try {
        const account = await auth.completeOAuth({ code, state })
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(renderCallbackHtml(true, `已成功连接 Gmail 账号：${account.email}。现在可以关闭此页面并返回 DSH。`))
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        const msg = err instanceof Error ? err.message : String(err)
        res.end(renderCallbackHtml(false, `授权完成失败：${msg}`))
      }
    },
  }

  return [rpcRoute, attachmentDownloadRoute, oauthCallbackRoute] as const
}
