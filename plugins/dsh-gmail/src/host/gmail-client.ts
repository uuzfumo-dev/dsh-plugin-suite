/**
 * Gmail API v1 client built on Node native `fetch` + `ProxyFetchClient`.
 * Covers search, messages, threads, attachments, drafts, send/reply/forward,
 * labels, batch modify, trash/untrash, permanent delete, filters, settings, and history.
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type {
  GmailDraftDetail,
  GmailDraftSummary,
  GmailFilter,
  GmailLabel,
  GmailMessageDetail,
  GmailMessageSummary,
  GmailProfile,
  GmailSendAs,
  GmailThreadDetail,
  GmailThreadSummary,
  GmailVacationSettings,
} from '../shared/types.ts'
import type { GmailAuthManager } from './auth.ts'
import {
  buildRawMimeMessage,
  buildReplyAddressing,
  decodeBase64Url,
  ensureSubjectPrefix,
  extractHeaderMap,
  parseGmailPayload,
  type GmailRawPart,
  type MimeAttachmentInput,
} from './mime.ts'
import type { ProxyFetchClient } from './proxy.ts'
import { htmlToReadableText, sliceBodyText } from './sanitize.ts'
import type { GmailStore } from './store.ts'

export const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'

const METADATA_HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID', 'In-Reply-To', 'References', 'Reply-To']

interface RawGmailMessage {
  id: string
  threadId: string
  labelIds?: string[]
  snippet?: string
  historyId?: string
  internalDate?: string
  sizeEstimate?: number
  payload?: GmailRawPart
  raw?: string
}

interface RawGmailThread {
  id: string
  snippet?: string
  historyId?: string
  messages?: RawGmailMessage[]
}

export class GmailApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'GmailApiError'
    this.status = status
    this.code = code
  }
}

export interface GmailClientOptions {
  apiBase?: string
  maxRetries?: number
  retryDelayMs?: (attempt: number) => number
}

function defaultRetryDelay(attempt: number): number {
  return Math.min(8000, 400 * 2 ** attempt)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer)
        reject(signal.reason ?? new Error('Aborted'))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

function hasAttachmentsInPart(part: GmailRawPart | undefined): boolean {
  if (!part) return false
  if (part.body?.attachmentId) return true
  if (Array.isArray(part.parts)) {
    return part.parts.some(hasAttachmentsInPart)
  }
  return false
}

function toMessageSummary(raw: RawGmailMessage): GmailMessageSummary {
  const headers = extractHeaderMap(raw.payload?.headers)
  const labelIds = raw.labelIds ?? []
  const internalDate = raw.internalDate ? Number(raw.internalDate) : 0
  return {
    id: raw.id,
    threadId: raw.threadId,
    labelIds,
    snippet: raw.snippet ?? '',
    internalDate: Number.isFinite(internalDate) ? internalDate : 0,
    sizeEstimate: raw.sizeEstimate,
    isUnread: labelIds.includes('UNREAD'),
    isStarred: labelIds.includes('STARRED'),
    hasAttachments: hasAttachmentsInPart(raw.payload),
    from: headers.from ?? '',
    to: headers.to ?? '',
    subject: headers.subject ?? '(No subject)',
    date: headers.date ?? (internalDate ? new Date(internalDate).toISOString() : ''),
  }
}

function toMessageDetail(
  raw: RawGmailMessage,
  maxBodyChars: number,
  bodyOffset = 0,
): GmailMessageDetail {
  const summary = toMessageSummary(raw)
  const headers = extractHeaderMap(raw.payload?.headers)
  const parsed = parseGmailPayload(raw.payload)
  const preferredText = parsed.textBody || (parsed.htmlBody ? htmlToReadableText(parsed.htmlBody) : summary.snippet)
  const sliced = sliceBodyText(preferredText, maxBodyChars, bodyOffset)
  return {
    ...summary,
    hasAttachments: parsed.attachments.length > 0 || summary.hasAttachments,
    headers,
    textBody: parsed.textBody,
    htmlBody: parsed.htmlBody,
    renderedText: sliced.text,
    truncated: sliced.truncated,
    totalBodyChars: sliced.totalChars,
    bodyOffset: sliced.offset,
    attachments: parsed.attachments,
    raw: raw.raw,
  }
}

function toThreadSummary(raw: RawGmailThread): GmailThreadSummary {
  const msgs = raw.messages ?? []
  const first = msgs[0]
  const last = msgs[msgs.length - 1]
  const labelSet = new Set<string>()
  const participants: string[] = []
  const seenParticipants = new Set<string>()
  let hasAttachments = false

  for (const m of msgs) {
    for (const l of m.labelIds ?? []) labelSet.add(l)
    if (hasAttachmentsInPart(m.payload)) hasAttachments = true
    const headers = extractHeaderMap(m.payload?.headers)
    if (headers.from) {
      const display = headers.from.replace(/<[^>]+>/g, '').replace(/"/g, '').trim() || headers.from
      if (!seenParticipants.has(display)) {
        seenParticipants.add(display)
        participants.push(display)
      }
    }
  }

  const firstHeaders = extractHeaderMap(first?.payload?.headers)
  const lastHeaders = extractHeaderMap(last?.payload?.headers)
  const lastInternalDate = last?.internalDate ? Number(last.internalDate) : 0
  const labelIds = [...labelSet]

  return {
    id: raw.id,
    snippet: last?.snippet ?? raw.snippet ?? '',
    historyId: raw.historyId,
    messageCount: msgs.length,
    isUnread: labelSet.has('UNREAD'),
    isStarred: labelSet.has('STARRED'),
    hasAttachments,
    labelIds,
    subject: firstHeaders.subject ?? lastHeaders.subject ?? '(No subject)',
    participants,
    lastDate: lastHeaders.date ?? (lastInternalDate ? new Date(lastInternalDate).toISOString() : ''),
    lastInternalDate: Number.isFinite(lastInternalDate) ? lastInternalDate : 0,
  }
}

export class GmailClient {
  private readonly store: GmailStore
  private readonly auth: GmailAuthManager
  private readonly httpClient: ProxyFetchClient
  private readonly apiBase: string
  private readonly maxRetries: number
  private readonly retryDelayMs: (attempt: number) => number

  constructor(
    store: GmailStore,
    auth: GmailAuthManager,
    httpClient: ProxyFetchClient,
    options: GmailClientOptions = {},
  ) {
    this.store = store
    this.auth = auth
    this.httpClient = httpClient
    this.apiBase = (options.apiBase ?? GMAIL_API_BASE).replace(/\/$/, '')
    this.maxRetries = options.maxRetries ?? 3
    this.retryDelayMs = options.retryDelayMs ?? defaultRetryDelay
  }

  private async request<T>(
    accountName: string | undefined,
    endpointPath: string,
    options: {
      method?: string
      query?: Record<string, string | number | boolean | readonly string[] | undefined>
      body?: unknown
      signal?: AbortSignal
    } = {},
  ): Promise<{ account: string; data: T }> {
    const data = await this.store.load()
    const proxyUrl = data.settings.proxyUrl

    const url = new URL(`${this.apiBase}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`)
    if (options.query) {
      for (const [key, val] of Object.entries(options.query)) {
        if (val === undefined || val === '') continue
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item !== undefined && item !== '') url.searchParams.append(key, String(item))
          }
        } else {
          url.searchParams.set(key, String(val))
        }
      }
    }

    let forcedRefresh = false
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const { account, accessToken } = await this.auth.getValidAccessToken(accountName, forcedRefresh)
      forcedRefresh = false

      const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      }
      let serializedBody: string | undefined
      if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json'
        serializedBody = JSON.stringify(options.body)
      }

      const res = await this.httpClient.fetch(
        url,
        {
          method: options.method ?? 'GET',
          headers,
          body: serializedBody,
          signal: options.signal,
        },
        proxyUrl,
      )

      if (res.status === 401 && attempt === 0) {
        forcedRefresh = true
        continue
      }

      if ((res.status === 429 || (res.status >= 500 && res.status <= 599)) && attempt < this.maxRetries) {
        const retryAfter = res.headers.get('retry-after')
        const parsedRetrySec = retryAfter ? Number(retryAfter) : Number.NaN
        const waitMs = Number.isFinite(parsedRetrySec) && parsedRetrySec > 0
          ? Math.min(15_000, parsedRetrySec * 1000)
          : this.retryDelayMs(attempt)
        await sleep(waitMs, options.signal)
        continue
      }

      if (res.status === 204) {
        return { account: account.email, data: undefined as T }
      }

      const text = await res.text()
      let json: unknown = undefined
      if (text) {
        try {
          json = JSON.parse(text)
        } catch {
          json = text
        }
      }

      if (!res.ok) {
        const errObj = (json && typeof json === 'object' ? (json as { error?: { message?: string; status?: string } }).error : undefined)
        const msg = errObj?.message || (typeof json === 'string' && json.slice(0, 300)) || `Gmail API HTTP ${res.status}`
        if (res.status === 403 && /insufficient/i.test(msg)) {
          throw new GmailApiError(
            403,
            `${msg} (Account "${account.email}" may need "full" scope in Settings → Gmail for permanent deletion.)`,
            errObj?.status,
          )
        }
        throw new GmailApiError(res.status, msg, errObj?.status)
      }

      return { account: account.email, data: json as T }
    }

    throw new GmailApiError(500, 'Gmail API request exhausted retries')
  }

  async getDefaultMaxBodyChars(): Promise<number> {
    const data = await this.store.load()
    return data.settings.defaultMaxBodyChars
  }

  async getProfile(account?: string, signal?: AbortSignal): Promise<{ account: string; profile: GmailProfile }> {
    const { account: resolved, data } = await this.request<GmailProfile>(account, '/profile', { signal })
    return { account: resolved, profile: data }
  }

  async searchThreads(params: {
    account?: string
    q?: string
    labelIds?: readonly string[]
    includeSpamTrash?: boolean
    maxResults?: number
    pageToken?: string
    signal?: AbortSignal
  }): Promise<{
    account: string
    threads: GmailThreadSummary[]
    nextPageToken?: string
    resultSizeEstimate: number
  }> {
    const maxResults = Math.max(1, Math.min(50, params.maxResults ?? 20))
    const { account, data } = await this.request<{
      threads?: { id: string; snippet?: string; historyId?: string }[]
      nextPageToken?: string
      resultSizeEstimate?: number
    }>(params.account, '/threads', {
      query: {
        q: params.q,
        labelIds: params.labelIds,
        includeSpamTrash: params.includeSpamTrash ? 'true' : undefined,
        maxResults,
        pageToken: params.pageToken,
      },
      signal: params.signal,
    })

    const ids = data.threads ?? []
    const detailed = await mapWithConcurrency(ids, 6, async item => {
      const { data: thread } = await this.request<RawGmailThread>(account, `/threads/${encodeURIComponent(item.id)}`, {
        query: {
          format: 'metadata',
          metadataHeaders: METADATA_HEADERS,
        },
        signal: params.signal,
      })
      return toThreadSummary(thread)
    })

    return {
      account,
      threads: detailed,
      nextPageToken: data.nextPageToken,
      resultSizeEstimate: data.resultSizeEstimate ?? detailed.length,
    }
  }

  async searchMessages(params: {
    account?: string
    q?: string
    labelIds?: readonly string[]
    includeSpamTrash?: boolean
    maxResults?: number
    pageToken?: string
    signal?: AbortSignal
  }): Promise<{
    account: string
    messages: GmailMessageSummary[]
    nextPageToken?: string
    resultSizeEstimate: number
  }> {
    const maxResults = Math.max(1, Math.min(50, params.maxResults ?? 20))
    const { account, data } = await this.request<{
      messages?: { id: string; threadId: string }[]
      nextPageToken?: string
      resultSizeEstimate?: number
    }>(params.account, '/messages', {
      query: {
        q: params.q,
        labelIds: params.labelIds,
        includeSpamTrash: params.includeSpamTrash ? 'true' : undefined,
        maxResults,
        pageToken: params.pageToken,
      },
      signal: params.signal,
    })

    const ids = data.messages ?? []
    const detailed = await mapWithConcurrency(ids, 6, async item => {
      const { data: msg } = await this.request<RawGmailMessage>(account, `/messages/${encodeURIComponent(item.id)}`, {
        query: {
          format: 'metadata',
          metadataHeaders: METADATA_HEADERS,
        },
        signal: params.signal,
      })
      return toMessageSummary(msg)
    })

    return {
      account,
      messages: detailed,
      nextPageToken: data.nextPageToken,
      resultSizeEstimate: data.resultSizeEstimate ?? detailed.length,
    }
  }

  async getMessage(params: {
    account?: string
    messageId: string
    format?: 'full' | 'metadata' | 'raw'
    maxBodyChars?: number
    bodyOffset?: number
    signal?: AbortSignal
  }): Promise<{ account: string; message: GmailMessageDetail }> {
    const format = params.format ?? 'full'
    const maxChars = params.maxBodyChars ?? (await this.getDefaultMaxBodyChars())
    const { account, data } = await this.request<RawGmailMessage>(
      params.account,
      `/messages/${encodeURIComponent(params.messageId)}`,
      {
        query: {
          format,
          metadataHeaders: format === 'metadata' ? METADATA_HEADERS : undefined,
        },
        signal: params.signal,
      },
    )
    return {
      account,
      message: toMessageDetail(data, maxChars, params.bodyOffset ?? 0),
    }
  }

  async getThread(params: {
    account?: string
    threadId: string
    mode?: 'full' | 'summary'
    maxBodyCharsPerMessage?: number
    signal?: AbortSignal
  }): Promise<{ account: string; thread: GmailThreadDetail }> {
    const mode = params.mode ?? 'full'
    const defaultMax = await this.getDefaultMaxBodyChars()
    const perMessageMax = params.maxBodyCharsPerMessage ?? (mode === 'summary' ? 600 : Math.min(defaultMax, 12_000))
    const { account, data } = await this.request<RawGmailThread>(
      params.account,
      `/threads/${encodeURIComponent(params.threadId)}`,
      {
        query: {
          format: mode === 'summary' ? 'metadata' : 'full',
          metadataHeaders: mode === 'summary' ? METADATA_HEADERS : undefined,
        },
        signal: params.signal,
      },
    )
    const rawMsgs = data.messages ?? []
    const messages = rawMsgs.map(m => toMessageDetail(m, perMessageMax, 0))
    const labelSet = new Set<string>()
    for (const m of messages) {
      for (const l of m.labelIds) labelSet.add(l)
    }
    return {
      account,
      thread: {
        id: data.id,
        historyId: data.historyId,
        subject: messages[0]?.subject ?? '(No subject)',
        labelIds: [...labelSet],
        messageCount: messages.length,
        messages,
      },
    }
  }

  async getAttachment(params: {
    account?: string
    messageId: string
    attachmentId: string
    signal?: AbortSignal
  }): Promise<{ account: string; buffer: Buffer; size: number }> {
    const { account, data } = await this.request<{ size?: number; data?: string }>(
      params.account,
      `/messages/${encodeURIComponent(params.messageId)}/attachments/${encodeURIComponent(params.attachmentId)}`,
      { signal: params.signal },
    )
    const buffer = data.data ? decodeBase64Url(data.data) : Buffer.alloc(0)
    return { account, buffer, size: data.size ?? buffer.length }
  }

  async downloadAttachmentToPath(params: {
    account?: string
    messageId: string
    attachmentId: string
    filename?: string
    savePath?: string
    signal?: AbortSignal
  }): Promise<{ account: string; savedPath: string; filename: string; mimeType: string; size: number; buffer: Buffer }> {
    const { account, message } = await this.getMessage({
      account: params.account,
      messageId: params.messageId,
      format: 'full',
      maxBodyChars: 500,
      signal: params.signal,
    })
    const meta = message.attachments.find(a => a.attachmentId === params.attachmentId)
    const filename = (params.filename || meta?.filename || 'attachment.bin').replace(/[/\\:*?"<>|]/g, '_')
    const mimeType = meta?.mimeType || 'application/octet-stream'

    const { buffer } = await this.getAttachment({
      account,
      messageId: params.messageId,
      attachmentId: params.attachmentId,
      signal: params.signal,
    })

    let targetPath: string
    if (params.savePath && params.savePath.trim()) {
      targetPath = path.resolve(params.savePath.trim())
      await fs.mkdir(path.dirname(targetPath), { recursive: true })
    } else {
      const dir = path.join(this.store.attachmentsDir, params.messageId.replace(/[^a-zA-Z0-9_-]/g, '_'))
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      targetPath = path.join(dir, filename)
    }

    await fs.writeFile(targetPath, buffer)
    return {
      account,
      savedPath: targetPath,
      filename,
      mimeType,
      size: buffer.length,
      buffer,
    }
  }

  async listLabels(params: { account?: string; includeCounts?: boolean; signal?: AbortSignal } = {}): Promise<{
    account: string
    labels: GmailLabel[]
  }> {
    const { account, data } = await this.request<{ labels?: GmailLabel[] }>(params.account, '/labels', {
      signal: params.signal,
    })
    const baseLabels = data.labels ?? []
    if (!params.includeCounts) {
      return { account, labels: baseLabels }
    }
    const detailed = await mapWithConcurrency(baseLabels, 8, async label => {
      try {
        const { data: full } = await this.request<GmailLabel>(account, `/labels/${encodeURIComponent(label.id)}`, {
          signal: params.signal,
        })
        return full
      } catch {
        return label
      }
    })
    return { account, labels: detailed }
  }

  async createLabel(params: {
    account?: string
    name: string
    labelListVisibility?: 'labelShow' | 'labelShowIfUnread' | 'labelHide'
    messageListVisibility?: 'show' | 'hide'
    textColor?: string
    backgroundColor?: string
    signal?: AbortSignal
  }): Promise<{ account: string; label: GmailLabel }> {
    const body: Record<string, unknown> = {
      name: params.name,
      labelListVisibility: params.labelListVisibility ?? 'labelShow',
      messageListVisibility: params.messageListVisibility ?? 'show',
    }
    if (params.textColor && params.backgroundColor) {
      body.color = { textColor: params.textColor, backgroundColor: params.backgroundColor }
    }
    const { account, data } = await this.request<GmailLabel>(params.account, '/labels', {
      method: 'POST',
      body,
      signal: params.signal,
    })
    return { account, label: data }
  }

  async updateLabel(params: {
    account?: string
    labelId: string
    name?: string
    labelListVisibility?: 'labelShow' | 'labelShowIfUnread' | 'labelHide'
    messageListVisibility?: 'show' | 'hide'
    textColor?: string
    backgroundColor?: string
    signal?: AbortSignal
  }): Promise<{ account: string; label: GmailLabel }> {
    const body: Record<string, unknown> = {}
    if (params.name) body.name = params.name
    if (params.labelListVisibility) body.labelListVisibility = params.labelListVisibility
    if (params.messageListVisibility) body.messageListVisibility = params.messageListVisibility
    if (params.textColor && params.backgroundColor) {
      body.color = { textColor: params.textColor, backgroundColor: params.backgroundColor }
    }
    const { account, data } = await this.request<GmailLabel>(
      params.account,
      `/labels/${encodeURIComponent(params.labelId)}`,
      { method: 'PATCH', body, signal: params.signal },
    )
    return { account, label: data }
  }

  async deleteLabel(params: { account?: string; labelId: string; signal?: AbortSignal }): Promise<{ account: string }> {
    const { account } = await this.request<void>(
      params.account,
      `/labels/${encodeURIComponent(params.labelId)}`,
      { method: 'DELETE', signal: params.signal },
    )
    return { account }
  }

  async listDrafts(params: {
    account?: string
    q?: string
    maxResults?: number
    pageToken?: string
    signal?: AbortSignal
  } = {}): Promise<{ account: string; drafts: GmailDraftSummary[]; nextPageToken?: string; resultSizeEstimate: number }> {
    const maxResults = Math.max(1, Math.min(50, params.maxResults ?? 20))
    const { account, data } = await this.request<{
      drafts?: { id: string; message?: { id: string; threadId?: string } }[]
      nextPageToken?: string
      resultSizeEstimate?: number
    }>(params.account, '/drafts', {
      query: { q: params.q, maxResults, pageToken: params.pageToken },
      signal: params.signal,
    })

    const items = data.drafts ?? []
    const drafts = await mapWithConcurrency(items, 6, async item => {
      const { data: full } = await this.request<{ id: string; message: RawGmailMessage }>(
        account,
        `/drafts/${encodeURIComponent(item.id)}`,
        { query: { format: 'metadata' }, signal: params.signal },
      )
      const summary = toMessageSummary(full.message)
      return {
        id: full.id,
        messageId: summary.id,
        threadId: summary.threadId,
        subject: summary.subject,
        to: summary.to,
        snippet: summary.snippet,
        internalDate: summary.internalDate,
      }
    })

    return {
      account,
      drafts,
      nextPageToken: data.nextPageToken,
      resultSizeEstimate: data.resultSizeEstimate ?? drafts.length,
    }
  }

  async getDraft(params: { account?: string; draftId: string; maxBodyChars?: number; signal?: AbortSignal }): Promise<{
    account: string
    draft: GmailDraftDetail
  }> {
    const maxChars = params.maxBodyChars ?? (await this.getDefaultMaxBodyChars())
    const { account, data } = await this.request<{ id: string; message: RawGmailMessage }>(
      params.account,
      `/drafts/${encodeURIComponent(params.draftId)}`,
      { query: { format: 'full' }, signal: params.signal },
    )
    return {
      account,
      draft: {
        id: data.id,
        message: toMessageDetail(data.message, maxChars, 0),
      },
    }
  }

  private async loadLocalAttachments(paths?: readonly string[]): Promise<MimeAttachmentInput[]> {
    if (!paths || paths.length === 0) return []
    const loaded: MimeAttachmentInput[] = []
    for (const filePath of paths) {
      const resolved = path.resolve(filePath)
      const content = await fs.readFile(resolved)
      loaded.push({
        filename: path.basename(resolved),
        mimeType: guessMimeType(resolved),
        content,
      })
    }
    return loaded
  }

  async sendMessage(params: {
    account?: string
    to: string
    cc?: string
    bcc?: string
    subject: string
    textBody?: string
    htmlBody?: string
    fromAlias?: string
    replyTo?: string
    threadId?: string
    inReplyTo?: string
    references?: string
    attachmentPaths?: readonly string[]
    attachments?: readonly MimeAttachmentInput[]
    signal?: AbortSignal
  }): Promise<{ account: string; id: string; threadId: string; labelIds: readonly string[] }> {
    const fileAttachments = await this.loadLocalAttachments(params.attachmentPaths)
    const allAttachments = [...(params.attachments ?? []), ...fileAttachments]
    const { encoded } = buildRawMimeMessage({
      from: params.fromAlias,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      replyTo: params.replyTo,
      subject: params.subject,
      textBody: params.textBody,
      htmlBody: params.htmlBody,
      inReplyTo: params.inReplyTo,
      references: params.references,
      attachments: allAttachments,
    })

    const body: Record<string, unknown> = { raw: encoded }
    if (params.threadId) body.threadId = params.threadId

    const { account, data } = await this.request<{ id: string; threadId: string; labelIds?: string[] }>(
      params.account,
      '/messages/send',
      { method: 'POST', body, signal: params.signal },
    )
    return { account, id: data.id, threadId: data.threadId, labelIds: data.labelIds ?? [] }
  }

  async replyMessage(params: {
    account?: string
    messageId: string
    replyAll?: boolean
    textBody?: string
    htmlBody?: string
    cc?: string
    bcc?: string
    fromAlias?: string
    attachmentPaths?: readonly string[]
    attachments?: readonly MimeAttachmentInput[]
    signal?: AbortSignal
  }): Promise<{ account: string; id: string; threadId: string; labelIds: readonly string[] }> {
    const { account, message } = await this.getMessage({
      account: params.account,
      messageId: params.messageId,
      format: 'metadata',
      signal: params.signal,
    })
    const addressing = buildReplyAddressing(message.headers, account, Boolean(params.replyAll))
    const mergedCc = [addressing.cc, params.cc].filter(Boolean).join(', ') || undefined
    return this.sendMessage({
      account,
      to: addressing.to,
      cc: mergedCc,
      bcc: params.bcc,
      subject: addressing.subject,
      textBody: params.textBody,
      htmlBody: params.htmlBody,
      fromAlias: params.fromAlias,
      threadId: message.threadId,
      inReplyTo: addressing.inReplyTo,
      references: addressing.references,
      attachmentPaths: params.attachmentPaths,
      attachments: params.attachments,
      signal: params.signal,
    })
  }

  async forwardMessage(params: {
    account?: string
    messageId: string
    to: string
    cc?: string
    bcc?: string
    note?: string
    includeOriginalAttachments?: boolean
    fromAlias?: string
    attachmentPaths?: readonly string[]
    attachments?: readonly MimeAttachmentInput[]
    signal?: AbortSignal
  }): Promise<{ account: string; id: string; threadId: string; labelIds: readonly string[] }> {
    const { account, message } = await this.getMessage({
      account: params.account,
      messageId: params.messageId,
      format: 'full',
      maxBodyChars: 100_000,
      signal: params.signal,
    })

    const forwardedHeader = [
      '---------- Forwarded message ---------',
      `From: ${message.from}`,
      `Date: ${message.date}`,
      `Subject: ${message.subject}`,
      `To: ${message.to}`,
    ].join('\n')

    const textBody = [params.note?.trim(), forwardedHeader, message.renderedText]
      .filter(Boolean)
      .join('\n\n')

    const inheritedAttachments: MimeAttachmentInput[] = []
    if (params.includeOriginalAttachments !== false && message.attachments.length > 0) {
      for (const att of message.attachments) {
        const { buffer } = await this.getAttachment({
          account,
          messageId: params.messageId,
          attachmentId: att.attachmentId,
          signal: params.signal,
        })
        inheritedAttachments.push({
          filename: att.filename,
          mimeType: att.mimeType,
          content: buffer,
        })
      }
    }

    return this.sendMessage({
      account,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      subject: ensureSubjectPrefix(message.subject, 'Fwd:'),
      textBody,
      fromAlias: params.fromAlias,
      attachmentPaths: params.attachmentPaths,
      attachments: [...inheritedAttachments, ...(params.attachments ?? [])],
      signal: params.signal,
    })
  }

  async createDraft(params: {
    account?: string
    to: string
    cc?: string
    bcc?: string
    subject: string
    textBody?: string
    htmlBody?: string
    fromAlias?: string
    threadId?: string
    inReplyTo?: string
    references?: string
    attachmentPaths?: readonly string[]
    attachments?: readonly MimeAttachmentInput[]
    signal?: AbortSignal
  }): Promise<{ account: string; id: string; messageId: string; threadId?: string }> {
    const fileAttachments = await this.loadLocalAttachments(params.attachmentPaths)
    const { encoded } = buildRawMimeMessage({
      from: params.fromAlias,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      subject: params.subject,
      textBody: params.textBody,
      htmlBody: params.htmlBody,
      inReplyTo: params.inReplyTo,
      references: params.references,
      attachments: [...(params.attachments ?? []), ...fileAttachments],
    })
    const message: Record<string, unknown> = { raw: encoded }
    if (params.threadId) message.threadId = params.threadId

    const { account, data } = await this.request<{ id: string; message: { id: string; threadId?: string } }>(
      params.account,
      '/drafts',
      { method: 'POST', body: { message }, signal: params.signal },
    )
    return { account, id: data.id, messageId: data.message.id, threadId: data.message.threadId }
  }

  async updateDraft(params: {
    account?: string
    draftId: string
    to: string
    cc?: string
    bcc?: string
    subject: string
    textBody?: string
    htmlBody?: string
    fromAlias?: string
    threadId?: string
    attachmentPaths?: readonly string[]
    attachments?: readonly MimeAttachmentInput[]
    signal?: AbortSignal
  }): Promise<{ account: string; id: string; messageId: string; threadId?: string }> {
    const fileAttachments = await this.loadLocalAttachments(params.attachmentPaths)
    const { encoded } = buildRawMimeMessage({
      from: params.fromAlias,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      subject: params.subject,
      textBody: params.textBody,
      htmlBody: params.htmlBody,
      attachments: [...(params.attachments ?? []), ...fileAttachments],
    })
    const message: Record<string, unknown> = { raw: encoded }
    if (params.threadId) message.threadId = params.threadId

    const { account, data } = await this.request<{ id: string; message: { id: string; threadId?: string } }>(
      params.account,
      `/drafts/${encodeURIComponent(params.draftId)}`,
      { method: 'PUT', body: { id: params.draftId, message }, signal: params.signal },
    )
    return { account, id: data.id, messageId: data.message.id, threadId: data.message.threadId }
  }

  async sendDraft(params: { account?: string; draftId: string; signal?: AbortSignal }): Promise<{
    account: string
    id: string
    threadId: string
    labelIds: readonly string[]
  }> {
    const { account, data } = await this.request<{ id: string; threadId: string; labelIds?: string[] }>(
      params.account,
      '/drafts/send',
      { method: 'POST', body: { id: params.draftId }, signal: params.signal },
    )
    return { account, id: data.id, threadId: data.threadId, labelIds: data.labelIds ?? [] }
  }

  async deleteDraft(params: { account?: string; draftId: string; signal?: AbortSignal }): Promise<{ account: string }> {
    const { account } = await this.request<void>(
      params.account,
      `/drafts/${encodeURIComponent(params.draftId)}`,
      { method: 'DELETE', signal: params.signal },
    )
    return { account }
  }

  async modifyMessages(params: {
    account?: string
    messageIds?: readonly string[]
    threadIds?: readonly string[]
    addLabelIds?: readonly string[]
    removeLabelIds?: readonly string[]
    signal?: AbortSignal
  }): Promise<{ account: string; modifiedCount: number }> {
    const addLabelIds = params.addLabelIds ?? []
    const removeLabelIds = params.removeLabelIds ?? []
    let resolvedAccount = params.account ?? ''
    let modifiedCount = 0

    if (params.messageIds && params.messageIds.length > 0) {
      if (params.messageIds.length === 1) {
        const res = await this.request(
          params.account,
          `/messages/${encodeURIComponent(params.messageIds[0])}/modify`,
          { method: 'POST', body: { addLabelIds, removeLabelIds }, signal: params.signal },
        )
        resolvedAccount = res.account
        modifiedCount += 1
      } else {
        const res = await this.request(params.account, '/messages/batchModify', {
          method: 'POST',
          body: { ids: [...params.messageIds], addLabelIds, removeLabelIds },
          signal: params.signal,
        })
        resolvedAccount = res.account
        modifiedCount += params.messageIds.length
      }
    }

    if (params.threadIds && params.threadIds.length > 0) {
      for (const tid of params.threadIds) {
        const res = await this.request(
          resolvedAccount || params.account,
          `/threads/${encodeURIComponent(tid)}/modify`,
          { method: 'POST', body: { addLabelIds, removeLabelIds }, signal: params.signal },
        )
        resolvedAccount = res.account
        modifiedCount += 1
      }
    }

    return { account: resolvedAccount, modifiedCount }
  }

  async trashOrUntrash(params: {
    account?: string
    action: 'trash' | 'untrash'
    messageIds?: readonly string[]
    threadIds?: readonly string[]
    signal?: AbortSignal
  }): Promise<{ account: string; affectedCount: number }> {
    let resolvedAccount = params.account ?? ''
    let affectedCount = 0
    const verb = params.action === 'trash' ? 'trash' : 'untrash'

    for (const mid of params.messageIds ?? []) {
      const res = await this.request(
        resolvedAccount || params.account,
        `/messages/${encodeURIComponent(mid)}/${verb}`,
        { method: 'POST', signal: params.signal },
      )
      resolvedAccount = res.account
      affectedCount += 1
    }
    for (const tid of params.threadIds ?? []) {
      const res = await this.request(
        resolvedAccount || params.account,
        `/threads/${encodeURIComponent(tid)}/${verb}`,
        { method: 'POST', signal: params.signal },
      )
      resolvedAccount = res.account
      affectedCount += 1
    }

    return { account: resolvedAccount, affectedCount }
  }

  async deletePermanent(params: {
    account?: string
    messageIds?: readonly string[]
    threadIds?: readonly string[]
    signal?: AbortSignal
  }): Promise<{ account: string; deletedCount: number }> {
    let resolvedAccount = params.account ?? ''
    let deletedCount = 0

    if (params.messageIds && params.messageIds.length > 0) {
      if (params.messageIds.length === 1) {
        const res = await this.request(
          params.account,
          `/messages/${encodeURIComponent(params.messageIds[0])}`,
          { method: 'DELETE', signal: params.signal },
        )
        resolvedAccount = res.account
        deletedCount += 1
      } else {
        const res = await this.request(params.account, '/messages/batchDelete', {
          method: 'POST',
          body: { ids: [...params.messageIds] },
          signal: params.signal,
        })
        resolvedAccount = res.account
        deletedCount += params.messageIds.length
      }
    }

    for (const tid of params.threadIds ?? []) {
      const res = await this.request(
        resolvedAccount || params.account,
        `/threads/${encodeURIComponent(tid)}`,
        { method: 'DELETE', signal: params.signal },
      )
      resolvedAccount = res.account
      deletedCount += 1
    }

    return { account: resolvedAccount, deletedCount }
  }

  async listFilters(account?: string, signal?: AbortSignal): Promise<{ account: string; filters: GmailFilter[] }> {
    const { account: resolved, data } = await this.request<{ filter?: GmailFilter[] }>(account, '/settings/filters', { signal })
    return { account: resolved, filters: data.filter ?? [] }
  }

  async createFilter(params: {
    account?: string
    criteria: NonNullable<GmailFilter['criteria']>
    action: NonNullable<GmailFilter['action']>
    signal?: AbortSignal
  }): Promise<{ account: string; filter: GmailFilter }> {
    const { account, data } = await this.request<GmailFilter>(params.account, '/settings/filters', {
      method: 'POST',
      body: { criteria: params.criteria, action: params.action },
      signal: params.signal,
    })
    return { account, filter: data }
  }

  async deleteFilter(params: { account?: string; filterId: string; signal?: AbortSignal }): Promise<{ account: string }> {
    const { account } = await this.request<void>(
      params.account,
      `/settings/filters/${encodeURIComponent(params.filterId)}`,
      { method: 'DELETE', signal: params.signal },
    )
    return { account }
  }

  async listSendAs(account?: string, signal?: AbortSignal): Promise<{ account: string; sendAs: GmailSendAs[] }> {
    const { account: resolved, data } = await this.request<{ sendAs?: GmailSendAs[] }>(account, '/settings/sendAs', { signal })
    return { account: resolved, sendAs: data.sendAs ?? [] }
  }

  async listForwardingAddresses(account?: string, signal?: AbortSignal): Promise<{ account: string; forwardingAddresses: unknown[] }> {
    const { account: resolved, data } = await this.request<{ forwardingAddresses?: unknown[] }>(
      account,
      '/settings/forwardingAddresses',
      { signal },
    )
    return { account: resolved, forwardingAddresses: data.forwardingAddresses ?? [] }
  }

  async getVacation(account?: string, signal?: AbortSignal): Promise<{ account: string; vacation: GmailVacationSettings }> {
    const { account: resolved, data } = await this.request<GmailVacationSettings>(account, '/settings/vacation', { signal })
    return { account: resolved, vacation: data }
  }

  async updateVacation(params: {
    account?: string
    vacation: GmailVacationSettings
    signal?: AbortSignal
  }): Promise<{ account: string; vacation: GmailVacationSettings }> {
    const { account, data } = await this.request<GmailVacationSettings>(params.account, '/settings/vacation', {
      method: 'PUT',
      body: params.vacation,
      signal: params.signal,
    })
    return { account, vacation: data }
  }

  async getMailboxSettings(params: {
    account?: string
    section: 'all' | 'filters' | 'sendAs' | 'forwarding' | 'vacation' | 'imap' | 'pop' | 'language' | 'history'
    startHistoryId?: string
    maxResults?: number
    pageToken?: string
    signal?: AbortSignal
  }): Promise<{ account: string; data: Record<string, unknown> }> {
    const { account, section, signal } = params
    if (section === 'filters') {
      const r = await this.listFilters(account, signal)
      return { account: r.account, data: { filters: r.filters } }
    }
    if (section === 'sendAs') {
      const r = await this.listSendAs(account, signal)
      return { account: r.account, data: { sendAs: r.sendAs } }
    }
    if (section === 'forwarding') {
      const r = await this.listForwardingAddresses(account, signal)
      return { account: r.account, data: { forwardingAddresses: r.forwardingAddresses } }
    }
    if (section === 'vacation') {
      const r = await this.getVacation(account, signal)
      return { account: r.account, data: { vacation: r.vacation } }
    }
    if (section === 'imap') {
      const r = await this.request<Record<string, unknown>>(account, '/settings/imap', { signal })
      return { account: r.account, data: { imap: r.data } }
    }
    if (section === 'pop') {
      const r = await this.request<Record<string, unknown>>(account, '/settings/pop', { signal })
      return { account: r.account, data: { pop: r.data } }
    }
    if (section === 'language') {
      const r = await this.request<Record<string, unknown>>(account, '/settings/language', { signal })
      return { account: r.account, data: { language: r.data } }
    }
    if (section === 'history') {
      if (!params.startHistoryId) {
        throw new Error('startHistoryId is required when section is "history"')
      }
      const r = await this.request<Record<string, unknown>>(account, '/history', {
        query: {
          startHistoryId: params.startHistoryId,
          maxResults: params.maxResults ?? 50,
          pageToken: params.pageToken,
        },
        signal,
      })
      return { account: r.account, data: { history: r.data } }
    }

    // section === 'all'
    const [filters, sendAs, vacation, imap, pop, language] = await Promise.all([
      this.listFilters(account, signal).catch(() => ({ account: account ?? '', filters: [] })),
      this.listSendAs(account, signal).catch(() => ({ account: account ?? '', sendAs: [] })),
      this.getVacation(account, signal).catch(() => ({ account: account ?? '', vacation: { enableAutoReply: false } })),
      this.request<Record<string, unknown>>(account, '/settings/imap', { signal }).catch(() => ({ account: account ?? '', data: {} })),
      this.request<Record<string, unknown>>(account, '/settings/pop', { signal }).catch(() => ({ account: account ?? '', data: {} })),
      this.request<Record<string, unknown>>(account, '/settings/language', { signal }).catch(() => ({ account: account ?? '', data: {} })),
    ])
    const resolvedAccount = filters.account || sendAs.account || vacation.account || account || ''
    return {
      account: resolvedAccount,
      data: {
        filters: filters.filters,
        sendAs: sendAs.sendAs,
        vacation: vacation.vacation,
        imap: imap.data,
        pop: pop.data,
        language: language.data,
      },
    }
  }
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  const map: Record<string, string> = {
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.csv': 'text/csv',
    '.json': 'application/json',
    '.xml': 'application/xml',
    '.html': 'text/html',
    '.htm': 'text/html',
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.zip': 'application/zip',
    '.gz': 'application/gzip',
    '.tar': 'application/x-tar',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  }
  return map[ext] ?? 'application/octet-stream'
}
