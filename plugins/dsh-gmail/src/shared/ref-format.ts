/**
 * Pure encoding and parsing for Gmail click-to-quote reference tags:
 *
 * - Single message:
 *   `[gmail:<account> msg:<messageId> thread:<threadId> | <subject> | from:<sender> | <date>]`
 * - Thread:
 *   `[gmail:<account> thread:<threadId> count:<N> | <subject> | participants:<...>]`
 * - Attachment:
 *   `[gmail:<account> msg:<messageId> thread:<threadId> att:<attachmentId> | <filename> | <subject>]`
 *   (thread:<threadId> is optional for backward compatibility with compact attachment refs)
 */

export type GmailRefKind = 'message' | 'thread' | 'attachment'

export interface GmailMessageRefInput {
  readonly kind: 'message'
  readonly account: string
  readonly messageId: string
  readonly threadId: string
  readonly subject: string
  readonly from?: string
  readonly date?: string
}

export interface GmailThreadRefInput {
  readonly kind: 'thread'
  readonly account: string
  readonly threadId: string
  readonly count: number
  readonly subject: string
  readonly participants?: readonly string[]
}

export interface GmailAttachmentRefInput {
  readonly kind: 'attachment'
  readonly account: string
  readonly messageId: string
  readonly threadId?: string
  readonly attachmentId: string
  readonly filename: string
  readonly subject?: string
}

export type GmailRefInput = GmailMessageRefInput | GmailThreadRefInput | GmailAttachmentRefInput

export interface ParsedGmailRef {
  readonly kind: GmailRefKind
  readonly account: string
  readonly threadId?: string
  readonly messageId?: string
  readonly attachmentId?: string
  readonly count?: number
  readonly subject?: string
  readonly from?: string
  readonly date?: string
  readonly filename?: string
  readonly participants?: string
  readonly label: string
  readonly raw: string
}

function cleanSegment(value: string | undefined, maxLen = 80): string {
  if (!value) return ''
  const singleLine = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[[\]|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (singleLine.length <= maxLen) return singleLine
  return `${singleLine.slice(0, Math.max(1, maxLen - 1))}…`
}

function truncateLabel(value: string, maxLen = 34): string {
  const trimmed = value.trim()
  if (trimmed.length <= maxLen) return trimmed
  return `${trimmed.slice(0, Math.max(1, maxLen - 1))}…`
}

export function buildGmailRefLabel(input: GmailRefInput): string {
  if (input.kind === 'attachment') {
    const name = cleanSegment(input.filename, 40) || 'attachment'
    return `Gmail附件: ${truncateLabel(name, 30)}`
  }
  const subject = cleanSegment(input.subject, 60) || '(无主题)'
  if (input.kind === 'thread') {
    const count = Number.isFinite(input.count) && input.count > 0 ? Math.floor(input.count) : 1
    return `Gmail会话(${count}): ${truncateLabel(subject, 26)}`
  }
  return `Gmail: ${truncateLabel(subject, 30)}`
}

export function formatGmailRef(input: GmailRefInput): { label: string; modelText: string } {
  const account = cleanSegment(input.account, 120).replace(/\s+/g, '')
  const label = buildGmailRefLabel(input)

  if (input.kind === 'message') {
    const parts = [
      `gmail:${account} msg:${cleanSegment(input.messageId, 128)} thread:${cleanSegment(input.threadId, 128)}`,
      cleanSegment(input.subject, 90) || '(No subject)',
    ]
    const from = cleanSegment(input.from, 60)
    if (from) parts.push(`from:${from}`)
    const date = cleanSegment(input.date, 40)
    if (date) parts.push(date)
    return { label, modelText: `[${parts.join(' | ')}]` }
  }

  if (input.kind === 'thread') {
    const count = Number.isFinite(input.count) && input.count > 0 ? Math.floor(input.count) : 1
    const parts = [
      `gmail:${account} thread:${cleanSegment(input.threadId, 128)} count:${count}`,
      cleanSegment(input.subject, 90) || '(No subject)',
    ]
    const participants = cleanSegment((input.participants ?? []).slice(0, 4).join(', '), 80)
    if (participants) parts.push(`participants:${participants}`)
    return { label, modelText: `[${parts.join(' | ')}]` }
  }

  const headTokens = [
    `gmail:${account}`,
    `msg:${cleanSegment(input.messageId, 128)}`,
  ]
  if (input.threadId) {
    headTokens.push(`thread:${cleanSegment(input.threadId, 128)}`)
  }
  headTokens.push(`att:${cleanSegment(input.attachmentId, 256)}`)
  const parts = [
    headTokens.join(' '),
    cleanSegment(input.filename, 80) || 'attachment',
  ]
  const subject = cleanSegment(input.subject, 70)
  if (subject) parts.push(subject)
  return { label, modelText: `[${parts.join(' | ')}]` }
}

const GMAIL_REF_RE = /\[gmail:([^\s[\]\n|]+)\s+([^\s[\]\n][^[\]\n]*)\]/gu

export function parseGmailRefTag(raw: string): ParsedGmailRef | undefined {
  if (!raw.startsWith('[gmail:') || !raw.endsWith(']')) return undefined
  const inner = raw.slice(1, -1)
  const segments = inner.split('|').map(s => s.trim())
  const header = segments[0]
  if (!header || !header.startsWith('gmail:')) return undefined

  const tokens = header.split(/\s+/).filter(Boolean)
  const account = tokens[0]?.slice('gmail:'.length) ?? ''
  if (!account || !account.includes('@')) return undefined

  let messageId: string | undefined
  let threadId: string | undefined
  let attachmentId: string | undefined
  let count: number | undefined

  for (const token of tokens.slice(1)) {
    if (token.startsWith('msg:')) {
      messageId = token.slice(4).trim() || undefined
    } else if (token.startsWith('thread:')) {
      threadId = token.slice(7).trim() || undefined
    } else if (token.startsWith('att:')) {
      attachmentId = token.slice(4).trim() || undefined
    } else if (token.startsWith('count:')) {
      const parsed = Number(token.slice(6))
      if (Number.isInteger(parsed) && parsed > 0) count = parsed
    }
  }

  if (!messageId && !threadId) return undefined

  let kind: GmailRefKind
  let subject: string | undefined
  let filename: string | undefined
  let from: string | undefined
  let date: string | undefined
  let participants: string | undefined

  if (attachmentId && messageId) {
    kind = 'attachment'
    filename = segments[1] || undefined
    subject = segments[2] || undefined
  } else if (messageId) {
    kind = 'message'
    subject = segments[1] || undefined
    for (const seg of segments.slice(2)) {
      if (seg.startsWith('from:')) {
        from = seg.slice(5).trim() || undefined
      } else if (!date && seg) {
        date = seg
      }
    }
  } else if (threadId) {
    kind = 'thread'
    subject = segments[1] || undefined
    for (const seg of segments.slice(2)) {
      if (seg.startsWith('participants:')) {
        participants = seg.slice('participants:'.length).trim() || undefined
      }
    }
  } else {
    return undefined
  }

  const label = kind === 'attachment'
    ? buildGmailRefLabel({ kind: 'attachment', account, messageId: messageId!, threadId, attachmentId: attachmentId!, filename: filename ?? 'attachment', subject })
    : kind === 'thread'
      ? buildGmailRefLabel({ kind: 'thread', account, threadId: threadId!, count: count ?? 1, subject: subject ?? '' })
      : buildGmailRefLabel({ kind: 'message', account, messageId: messageId!, threadId: threadId ?? '', subject: subject ?? '' })

  return {
    kind,
    account,
    threadId,
    messageId,
    attachmentId,
    count,
    subject,
    from,
    date,
    filename,
    participants,
    label,
    raw,
  }
}

export interface GmailRefMatch {
  readonly start: number
  readonly end: number
  readonly data: ParsedGmailRef
}

export function findNextGmailRef(text: string, from = 0): GmailRefMatch | undefined {
  GMAIL_REF_RE.lastIndex = from
  for (let m = GMAIL_REF_RE.exec(text); m !== null; m = GMAIL_REF_RE.exec(text)) {
    const parsed = parseGmailRefTag(m[0])
    if (parsed) {
      return {
        start: m.index,
        end: m.index + m[0].length,
        data: parsed,
      }
    }
  }
  return undefined
}
