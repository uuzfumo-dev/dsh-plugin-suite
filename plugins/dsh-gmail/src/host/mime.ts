/**
 * RFC 2822 / RFC 2047 / MIME encoding and Gmail payload parsing utilities.
 */
import * as crypto from 'node:crypto'
import type { GmailAttachmentMeta, GmailMessageHeaderMap } from '../shared/types.ts'

export interface GmailRawHeader {
  readonly name?: string
  readonly value?: string
}

export interface GmailRawBody {
  readonly attachmentId?: string
  readonly size?: number
  readonly data?: string
}

export interface GmailRawPart {
  readonly partId?: string
  readonly mimeType?: string
  readonly filename?: string
  readonly headers?: readonly GmailRawHeader[]
  readonly body?: GmailRawBody
  readonly parts?: readonly GmailRawPart[]
}

export function encodeBase64Url(input: string | Buffer | Uint8Array): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input)
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
  const pad = normalized.length % 4
  const padded = pad === 0 ? normalized : normalized + '='.repeat(4 - pad)
  return Buffer.from(padded, 'base64')
}

export function decodeBase64UrlUtf8(input: string | undefined): string {
  if (!input) return ''
  return decodeBase64Url(input).toString('utf8')
}

export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

/**
 * RFC 2047 UTF-8 Base64 header encoding for non-ASCII strings (Chinese, Emoji, etc.).
 */
export function encodeMimeWord(value: string): string {
  const clean = sanitizeHeaderValue(value)
  if (!clean) return ''
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  // Split into chunks <= 45 UTF-8 bytes so each encoded-word stays under RFC 2047's 75-char limit.
  const chunks: string[] = []
  let current = ''
  let currentBytes = 0
  for (const ch of clean) {
    const chBytes = Buffer.byteLength(ch, 'utf8')
    if (currentBytes + chBytes > 45 && current.length > 0) {
      chunks.push(`=?UTF-8?B?${Buffer.from(current, 'utf8').toString('base64')}?=`)
      current = ch
      currentBytes = chBytes
    } else {
      current += ch
      currentBytes += chBytes
    }
  }
  if (current.length > 0) {
    chunks.push(`=?UTF-8?B?${Buffer.from(current, 'utf8').toString('base64')}?=`)
  }
  return chunks.join('\r\n ')
}

/**
 * Encode an address list header while preserving email addresses in angle brackets
 * and RFC 2047 encoding non-ASCII display names.
 */
export function encodeAddressHeader(value: string): string {
  const clean = sanitizeHeaderValue(value)
  if (!clean) return ''
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  const items = splitAddressList(clean)
  return items
    .map(item => {
      const m = /^(.*?)<([^<>]+)>$/.exec(item.trim())
      if (!m) return item.trim()
      const display = m[1].trim().replace(/^"(.*)"$/, '$1')
      const addr = m[2].trim()
      if (!display) return `<${addr}>`
      if (/^[\x20-\x7e]*$/.test(display)) {
        const quoted = /[",;()<>@:\\[\]]/.test(display) ? `"${display.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : display
        return `${quoted} <${addr}>`
      }
      return `${encodeMimeWord(display)} <${addr}>`
    })
    .join(', ')
}

export function splitAddressList(raw: string): string[] {
  const result: string[] = []
  let current = ''
  let inQuotes = false
  let angleDepth = 0
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '"' && raw[i - 1] !== '\\') {
      inQuotes = !inQuotes
      current += ch
    } else if (!inQuotes && ch === '<') {
      angleDepth++
      current += ch
    } else if (!inQuotes && ch === '>' && angleDepth > 0) {
      angleDepth--
      current += ch
    } else if (!inQuotes && angleDepth === 0 && ch === ',') {
      if (current.trim()) result.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) result.push(current.trim())
  return result
}

export function extractEmailAddress(raw: string): string {
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(raw)
  if (angle) return angle[1].trim().toLowerCase()
  const bare = /([^\s,;<>"]+@[^\s,;<>"]+)/.exec(raw)
  return bare ? bare[1].trim().toLowerCase() : raw.trim().toLowerCase()
}

export function extractHeaderMap(headers: readonly GmailRawHeader[] | undefined): GmailMessageHeaderMap {
  const map: Record<string, string> = {}
  for (const h of headers ?? []) {
    if (!h.name || h.value === undefined) continue
    const lower = h.name.toLowerCase()
    if (!(lower in map)) {
      map[lower] = h.value
    }
  }
  return {
    from: map['from'],
    to: map['to'],
    cc: map['cc'],
    bcc: map['bcc'],
    subject: map['subject'],
    date: map['date'],
    messageId: map['message-id'],
    inReplyTo: map['in-reply-to'],
    references: map['references'],
    replyTo: map['reply-to'],
    listUnsubscribe: map['list-unsubscribe'],
  }
}

export interface ParsedMimePayload {
  readonly textBody: string
  readonly htmlBody: string
  readonly attachments: readonly GmailAttachmentMeta[]
}

function getHeader(headers: readonly GmailRawHeader[] | undefined, name: string): string | undefined {
  const target = name.toLowerCase()
  for (const h of headers ?? []) {
    if (h.name?.toLowerCase() === target) return h.value
  }
  return undefined
}

export function parseGmailPayload(payload: GmailRawPart | undefined): ParsedMimePayload {
  const textParts: string[] = []
  const htmlParts: string[] = []
  const attachments: GmailAttachmentMeta[] = []

  const walk = (part: GmailRawPart | undefined): void => {
    if (!part) return
    const mimeType = (part.mimeType ?? '').toLowerCase()
    const disposition = (getHeader(part.headers, 'content-disposition') ?? '').toLowerCase()
    const contentIdRaw = getHeader(part.headers, 'content-id')
    const contentId = contentIdRaw ? contentIdRaw.replace(/^<|>$/g, '').trim() : undefined
    const filename = (part.filename ?? '').trim()

    const isAttachment = Boolean(part.body?.attachmentId) ||
      disposition.includes('attachment') ||
      (filename.length > 0 && !mimeType.startsWith('multipart/'))

    if (isAttachment && part.body?.attachmentId) {
      attachments.push({
        attachmentId: part.body.attachmentId,
        filename: filename || `attachment-${attachments.length + 1}`,
        mimeType: part.mimeType || 'application/octet-stream',
        size: part.body.size ?? 0,
        contentId,
        isInline: disposition.includes('inline') || Boolean(contentId),
      })
      return
    }

    if (mimeType === 'text/plain' && part.body?.data && !disposition.includes('attachment')) {
      textParts.push(decodeBase64UrlUtf8(part.body.data))
      return
    }

    if (mimeType === 'text/html' && part.body?.data && !disposition.includes('attachment')) {
      htmlParts.push(decodeBase64UrlUtf8(part.body.data))
      return
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        walk(child)
      }
    }
  }

  walk(payload)

  return {
    textBody: textParts.join('\n\n').trim(),
    htmlBody: htmlParts.join('\n').trim(),
    attachments,
  }
}

export interface MimeAttachmentInput {
  readonly filename: string
  readonly mimeType: string
  readonly content: Buffer
}

export interface BuildMimeOptions {
  readonly from?: string
  readonly to: string
  readonly cc?: string
  readonly bcc?: string
  readonly replyTo?: string
  readonly subject: string
  readonly textBody?: string
  readonly htmlBody?: string
  readonly inReplyTo?: string
  readonly references?: string
  readonly attachments?: readonly MimeAttachmentInput[]
}

function wrapBase64(buf: Buffer): string {
  const b64 = buf.toString('base64')
  const lines: string[] = []
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76))
  }
  return lines.join('\r\n')
}

function formatFilenameParams(filename: string): { nameParam: string; filenameParam: string } {
  const clean = sanitizeHeaderValue(filename).replace(/["\\]/g, '_') || 'attachment'
  const asciiFallback = clean.replace(/[^\x20-\x7e]/g, '_') || 'attachment'
  const encoded = encodeURIComponent(clean)
  if (/^[\x20-\x7e]*$/.test(clean)) {
    return {
      nameParam: `name="${clean}"`,
      filenameParam: `filename="${clean}"`,
    }
  }
  return {
    nameParam: `name="${encodeMimeWord(clean)}"`,
    filenameParam: `filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
  }
}

function makeBoundary(prefix: string): string {
  return `----=_DSH_Gmail_${prefix}_${crypto.randomBytes(10).toString('hex')}`
}

/**
 * Build a complete RFC 2822 / MIME email and return both raw string and base64url encoded string.
 */
export function buildRawMimeMessage(options: BuildMimeOptions): { raw: string; encoded: string } {
  const headers: string[] = []
  if (options.from) headers.push(`From: ${encodeAddressHeader(options.from)}`)
  headers.push(`To: ${encodeAddressHeader(options.to)}`)
  if (options.cc && options.cc.trim()) headers.push(`Cc: ${encodeAddressHeader(options.cc)}`)
  if (options.bcc && options.bcc.trim()) headers.push(`Bcc: ${encodeAddressHeader(options.bcc)}`)
  if (options.replyTo && options.replyTo.trim()) headers.push(`Reply-To: ${encodeAddressHeader(options.replyTo)}`)
  headers.push(`Subject: ${encodeMimeWord(options.subject)}`)
  if (options.inReplyTo && options.inReplyTo.trim()) {
    headers.push(`In-Reply-To: ${sanitizeHeaderValue(options.inReplyTo)}`)
  }
  if (options.references && options.references.trim()) {
    headers.push(`References: ${sanitizeHeaderValue(options.references)}`)
  }
  headers.push(`Date: ${new Date().toUTCString()}`)
  headers.push('MIME-Version: 1.0')

  const hasText = typeof options.textBody === 'string' && options.textBody.length > 0
  const hasHtml = typeof options.htmlBody === 'string' && options.htmlBody.length > 0
  const attachments = options.attachments ?? []

  const buildBodySection = (): { contentTypeHeader: string; bodyContent: string } => {
    if (hasText && hasHtml) {
      const altBoundary = makeBoundary('alt')
      const parts = [
        `--${altBoundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(Buffer.from(options.textBody!, 'utf8')),
        `--${altBoundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(Buffer.from(options.htmlBody!, 'utf8')),
        `--${altBoundary}--`,
      ]
      return {
        contentTypeHeader: `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        bodyContent: parts.join('\r\n'),
      }
    }

    if (hasHtml) {
      return {
        contentTypeHeader: 'Content-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64',
        bodyContent: wrapBase64(Buffer.from(options.htmlBody!, 'utf8')),
      }
    }

    return {
      contentTypeHeader: 'Content-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64',
      bodyContent: wrapBase64(Buffer.from(options.textBody ?? '', 'utf8')),
    }
  }

  let raw: string
  if (attachments.length === 0) {
    const body = buildBodySection()
    raw = `${headers.join('\r\n')}\r\n${body.contentTypeHeader}\r\n\r\n${body.bodyContent}`
  } else {
    const mixedBoundary = makeBoundary('mixed')
    const body = buildBodySection()
    const chunks: string[] = [
      ...headers,
      `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
      '',
      `--${mixedBoundary}`,
      body.contentTypeHeader,
      '',
      body.bodyContent,
    ]
    for (const att of attachments) {
      const mimeType = sanitizeHeaderValue(att.mimeType || 'application/octet-stream')
      const { nameParam, filenameParam } = formatFilenameParams(att.filename)
      chunks.push(
        `--${mixedBoundary}`,
        `Content-Type: ${mimeType}; ${nameParam}`,
        `Content-Disposition: attachment; ${filenameParam}`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(att.content),
      )
    }
    chunks.push(`--${mixedBoundary}--`)
    raw = chunks.join('\r\n')
  }

  return { raw, encoded: encodeBase64Url(raw) }
}

export function ensureSubjectPrefix(subject: string, prefix: 'Re:' | 'Fwd:'): string {
  const clean = sanitizeHeaderValue(subject)
  if (!clean) return prefix
  const re = prefix === 'Re:' ? /^re\s*:/i : /^(?:fwd|fw)\s*:/i
  return re.test(clean) ? clean : `${prefix} ${clean}`
}

export function buildReplyAddressing(
  originalHeaders: GmailMessageHeaderMap,
  selfEmail: string,
  replyAll: boolean,
): { to: string; cc?: string; subject: string; inReplyTo?: string; references?: string } {
  const selfLower = selfEmail.trim().toLowerCase()
  const primaryReplyTarget = originalHeaders.replyTo?.trim() || originalHeaders.from?.trim() || ''
  const toList = splitAddressList(primaryReplyTarget)
  const seen = new Set<string>(toList.map(extractEmailAddress))

  let cc: string | undefined
  if (replyAll) {
    const ccCandidates = [
      ...splitAddressList(originalHeaders.to ?? ''),
      ...splitAddressList(originalHeaders.cc ?? ''),
    ]
    const filteredCc: string[] = []
    for (const candidate of ccCandidates) {
      const addr = extractEmailAddress(candidate)
      if (!addr || addr === selfLower || seen.has(addr)) continue
      seen.add(addr)
      filteredCc.push(candidate)
    }
    if (filteredCc.length > 0) cc = filteredCc.join(', ')
  }

  const inReplyTo = originalHeaders.messageId?.trim() || undefined
  const refParts: string[] = []
  if (originalHeaders.references?.trim()) {
    refParts.push(originalHeaders.references.trim())
  }
  if (inReplyTo && !refParts.join(' ').includes(inReplyTo)) {
    refParts.push(inReplyTo)
  }

  return {
    to: toList.join(', ') || originalHeaders.to || selfEmail,
    cc,
    subject: ensureSubjectPrefix(originalHeaders.subject ?? '', 'Re:'),
    inReplyTo,
    references: refParts.length > 0 ? refParts.join(' ') : undefined,
  }
}
