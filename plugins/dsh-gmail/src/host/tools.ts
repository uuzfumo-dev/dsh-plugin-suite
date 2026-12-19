/**
 * Registration of all 22 high-cohesion Gmail Agent tools (10 read-only + 12 write/destructive).
 * All tools support optional `account` (omitted => default connected account) and enforce
 * real-time session permissions via `permission-guard.ts`.
 */
import type { GmailAccessLevel, GmailVacationSettings } from '../shared/types.ts'
import type { GmailClient } from './gmail-client.ts'
import {
  enforceGmailAccess,
  resolveSessionPermission,
  type DshPermissionContextLike,
  type DshToolExecution,
} from './permission-guard.ts'
import { withUntrustedNotice } from './sanitize.ts'
import type { GmailStore } from './store.ts'

export interface DshToolRegistration {
  readonly name: string
  readonly host: 'independent'
  readonly timeoutMs?: number
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(_args: unknown, value: unknown): { type: 'text'; text: string }[]
  }
  execute(args: unknown, exec: DshToolExecution): Promise<unknown>
}

export interface DshToolsContextLike extends DshPermissionContextLike {
  readonly tools: {
    register(tool: DshToolRegistration): () => void
  }
  effect(callback: () => (() => void) | void, label?: string): void
}

interface ToolSpec {
  readonly name: string
  readonly level: GmailAccessLevel
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly timeoutMs?: number
  readonly summarizeAction?: (args: Record<string, unknown>) => string
  readonly handler: (args: Record<string, unknown>, exec: DshToolExecution) => Promise<unknown>
}

const genericOutput = {
  schema: { type: 'object', additionalProperties: true },
  render(_args: unknown, value: unknown) {
    return [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
  },
}

/**
 * Strip `undefined` object properties and normalize non-lossless numbers (`-0`, `NaN`, `Infinity`)
 * so every tool result satisfies DSH's strict lossless-JSON session log validation.
 */
export function toLosslessJson(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) {
    return value.map(item => (item === undefined ? null : toLosslessJson(item)))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val === undefined) continue
      out[key] = toLosslessJson(val)
    }
    return out
  }
  return String(value)
}

function asObj(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  return input as Record<string, unknown>
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
}

function reqStr(args: Record<string, unknown>, key: string): string {
  const val = optStr(args[key])
  if (!val) throw new Error(`Missing required parameter "${key}"`)
  return val
}

function optNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function optBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined
}

function optStrArr(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out = v.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(s => s.trim())
  return out.length > 0 ? out : undefined
}

const ACCOUNT_PROP = {
  type: 'string',
  description: 'Optional connected Gmail account email. Omit to use the default connected account.',
}

export function buildGmailToolSpecs(
  ctx: DshPermissionContextLike,
  store: GmailStore,
  client: GmailClient,
): readonly ToolSpec[] {
  return [
    // ==================== 10 READ-ONLY TOOLS ====================
    {
      name: 'gmail_accounts',
      level: 'read',
      description: 'List connected Gmail accounts, default account, token status, and the effective Gmail permission mode for the current DSH session.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async handler(_args, exec) {
        const accounts = await store.listAccounts()
        const data = await store.load()
        const permission = resolveSessionPermission(ctx, exec.agent?.session)
        return {
          defaultAccount: data.defaultAccount,
          accounts,
          sessionPermission: permission,
        }
      },
    },
    {
      name: 'gmail_profile',
      level: 'read',
      description: 'Get Gmail profile statistics (email address, total messages, total threads, current historyId).',
      parameters: {
        type: 'object',
        properties: { account: ACCOUNT_PROP },
        additionalProperties: false,
      },
      async handler(args, exec) {
        return client.getProfile(optStr(args.account), exec.signal)
      },
    },
    {
      name: 'gmail_search',
      level: 'read',
      description: 'Search Gmail threads or messages using native Gmail search syntax (e.g. from:, to:, subject:, has:attachment, is:unread, newer_than:7d, label:). Returns compact summaries and nextPageToken.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          q: { type: 'string', description: 'Gmail search query string.' },
          labelIds: { type: 'array', items: { type: 'string' }, description: 'Filter by label IDs (e.g. ["INBOX", "UNREAD"]).' },
          includeSpamTrash: { type: 'boolean', description: 'Include SPAM and TRASH messages (default false).' },
          mode: { type: 'string', enum: ['threads', 'messages'], description: 'Return grouped threads (default) or individual messages.' },
          maxResults: { type: 'number', description: 'Max items per page (1-50, default 20).' },
          pageToken: { type: 'string', description: 'Pagination token from a previous search.' },
        },
        additionalProperties: false,
      },
      async handler(args, exec) {
        const mode = optStr(args.mode) === 'messages' ? 'messages' : 'threads'
        const common = {
          account: optStr(args.account),
          q: optStr(args.q),
          labelIds: optStrArr(args.labelIds),
          includeSpamTrash: optBool(args.includeSpamTrash),
          maxResults: optNum(args.maxResults),
          pageToken: optStr(args.pageToken),
          signal: exec.signal,
        }
        const res = mode === 'messages'
          ? await client.searchMessages(common)
          : await client.searchThreads(common)
        return withUntrustedNotice(res)
      },
    },
    {
      name: 'gmail_get_message',
      level: 'read',
      description: 'Read a single Gmail message with headers, extracted readable body (supports pagination via maxBodyChars/bodyOffset), and attachment metadata. When a user message contains a [gmail:<account> msg:<messageId> ...] reference chip, call this tool directly.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          messageId: { type: 'string', description: 'Gmail message ID.' },
          format: { type: 'string', enum: ['full', 'metadata', 'raw'], description: 'Gmail response format (default "full").' },
          maxBodyChars: { type: 'number', description: 'Maximum body characters returned per call.' },
          bodyOffset: { type: 'number', description: 'Character offset to continue reading a truncated body.' },
        },
        required: ['messageId'],
        additionalProperties: false,
      },
      async handler(args, exec) {
        const formatRaw = optStr(args.format)
        const format = formatRaw === 'metadata' || formatRaw === 'raw' ? formatRaw : 'full'
        const res = await client.getMessage({
          account: optStr(args.account),
          messageId: reqStr(args, 'messageId'),
          format,
          maxBodyChars: optNum(args.maxBodyChars),
          bodyOffset: optNum(args.bodyOffset),
          signal: exec.signal,
        })
        return withUntrustedNotice({
          account: res.account,
          message: {
            id: res.message.id,
            threadId: res.message.threadId,
            labelIds: res.message.labelIds,
            from: res.message.from,
            to: res.message.to,
            cc: res.message.headers.cc,
            subject: res.message.subject,
            date: res.message.date,
            messageIdHeader: res.message.headers.messageId,
            inReplyTo: res.message.headers.inReplyTo,
            isUnread: res.message.isUnread,
            isStarred: res.message.isStarred,
            body: res.message.renderedText,
            truncated: res.message.truncated,
            totalBodyChars: res.message.totalBodyChars,
            bodyOffset: res.message.bodyOffset,
            attachments: res.message.attachments,
            ...(format === 'raw' ? { raw: res.message.raw } : {}),
          },
        })
      },
    },
    {
      name: 'gmail_get_thread',
      level: 'read',
      description: 'Read an entire Gmail conversation thread chronologically. Supports "full" mode (default) and "summary" mode for long threads. When a user message contains a [gmail:<account> thread:<threadId> ...] reference chip, call this tool directly.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          threadId: { type: 'string', description: 'Gmail thread ID.' },
          mode: { type: 'string', enum: ['full', 'summary'], description: 'Use "summary" for long threads to inspect headers/snippets first.' },
          maxBodyCharsPerMessage: { type: 'number', description: 'Maximum body characters per message.' },
        },
        required: ['threadId'],
        additionalProperties: false,
      },
      async handler(args, exec) {
        const mode = optStr(args.mode) === 'summary' ? 'summary' : 'full'
        const res = await client.getThread({
          account: optStr(args.account),
          threadId: reqStr(args, 'threadId'),
          mode,
          maxBodyCharsPerMessage: optNum(args.maxBodyCharsPerMessage),
          signal: exec.signal,
        })
        return withUntrustedNotice({
          account: res.account,
          thread: {
            id: res.thread.id,
            subject: res.thread.subject,
            labelIds: res.thread.labelIds,
            messageCount: res.thread.messageCount,
            messages: res.thread.messages.map(m => ({
              id: m.id,
              from: m.from,
              to: m.to,
              cc: m.headers.cc,
              date: m.date,
              subject: m.subject,
              labelIds: m.labelIds,
              body: m.renderedText,
              truncated: m.truncated,
              totalBodyChars: m.totalBodyChars,
              attachments: m.attachments,
            })),
          },
        })
      },
    },
    {
      name: 'gmail_get_attachment',
      level: 'read',
      description: 'Download a Gmail attachment to disk (plugin cache directory by default, or optional savePath) and optionally preview small text/JSON/CSV files inline. Works directly with [gmail:<account> msg:... att:...] references.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          messageId: { type: 'string', description: 'Gmail message ID.' },
          attachmentId: { type: 'string', description: 'Attachment ID from gmail_get_message or gmail_get_thread.' },
          filename: { type: 'string', description: 'Optional override filename.' },
          savePath: { type: 'string', description: 'Optional absolute path to save the attachment.' },
          previewText: { type: 'boolean', description: 'If true and attachment is small text/JSON/CSV (<=32KB), include UTF-8 preview.' },
        },
        required: ['messageId', 'attachmentId'],
        additionalProperties: false,
      },
      async handler(args, exec) {
        const res = await client.downloadAttachmentToPath({
          account: optStr(args.account),
          messageId: reqStr(args, 'messageId'),
          attachmentId: reqStr(args, 'attachmentId'),
          filename: optStr(args.filename),
          savePath: optStr(args.savePath),
          signal: exec.signal,
        })
        let textPreview: string | undefined
        const wantPreview = optBool(args.previewText) !== false
        const looksText = /^text\/|json|xml|csv|yaml|markdown|javascript/i.test(res.mimeType) ||
          /\.(txt|md|json|csv|xml|yml|yaml|log|ts|js|py)$/i.test(res.filename)
        if (wantPreview && looksText && res.size <= 32_768) {
          textPreview = res.buffer.toString('utf8')
        }
        return withUntrustedNotice({
          account: res.account,
          savedPath: res.savedPath,
          filename: res.filename,
          mimeType: res.mimeType,
          size: res.size,
          ...(textPreview !== undefined ? { textPreview } : {}),
        })
      },
    },
    {
      name: 'gmail_list_labels',
      level: 'read',
      description: 'List all system and user Gmail labels, optionally including unread/total message and thread counts and colors.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          includeCounts: { type: 'boolean', description: 'Fetch detailed unread/total counts for each label (default true).' },
        },
        additionalProperties: false,
      },
      async handler(args, exec) {
        return client.listLabels({
          account: optStr(args.account),
          includeCounts: optBool(args.includeCounts) ?? true,
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_list_drafts',
      level: 'read',
      description: 'List Gmail drafts with subject, recipients, and snippet (supports search query q and pagination).',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          q: { type: 'string', description: 'Optional Gmail search query.' },
          maxResults: { type: 'number', description: 'Max drafts to return (1-50, default 20).' },
          pageToken: { type: 'string', description: 'Pagination token.' },
        },
        additionalProperties: false,
      },
      async handler(args, exec) {
        const res = await client.listDrafts({
          account: optStr(args.account),
          q: optStr(args.q),
          maxResults: optNum(args.maxResults),
          pageToken: optStr(args.pageToken),
          signal: exec.signal,
        })
        return withUntrustedNotice(res)
      },
    },
    {
      name: 'gmail_get_draft',
      level: 'read',
      description: 'Read a single Gmail draft in full, including recipients, subject, body, and attachments.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          draftId: { type: 'string', description: 'Draft ID.' },
          maxBodyChars: { type: 'number', description: 'Max body characters to return.' },
        },
        required: ['draftId'],
        additionalProperties: false,
      },
      async handler(args, exec) {
        const res = await client.getDraft({
          account: optStr(args.account),
          draftId: reqStr(args, 'draftId'),
          maxBodyChars: optNum(args.maxBodyChars),
          signal: exec.signal,
        })
        return withUntrustedNotice(res)
      },
    },
    {
      name: 'gmail_get_settings',
      level: 'read',
      description: 'Read Gmail mailbox settings (filters, sendAs aliases, forwarding addresses, vacation responder, IMAP/POP/language) or incremental mailbox history starting from startHistoryId.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          section: {
            type: 'string',
            enum: ['all', 'filters', 'sendAs', 'forwarding', 'vacation', 'imap', 'pop', 'language', 'history'],
            description: 'Settings section to read (default "all"). Use "history" with startHistoryId for incremental changes.',
          },
          startHistoryId: { type: 'string', description: 'Required when section is "history".' },
          maxResults: { type: 'number', description: 'Max history records (when section="history").' },
          pageToken: { type: 'string', description: 'Pagination token (when section="history").' },
        },
        additionalProperties: false,
      },
      async handler(args, exec) {
        const sectionRaw = optStr(args.section) ?? 'all'
        const allowed = ['all', 'filters', 'sendAs', 'forwarding', 'vacation', 'imap', 'pop', 'language', 'history'] as const
        const section = (allowed as readonly string[]).includes(sectionRaw)
          ? (sectionRaw as (typeof allowed)[number])
          : 'all'
        const res = await client.getMailboxSettings({
          account: optStr(args.account),
          section,
          startHistoryId: optStr(args.startHistoryId),
          maxResults: optNum(args.maxResults),
          pageToken: optStr(args.pageToken),
          signal: exec.signal,
        })
        return withUntrustedNotice(res)
      },
    },

    // ==================== 12 WRITE & DESTRUCTIVE TOOLS ====================
    {
      name: 'gmail_send',
      level: 'write',
      description: 'Send a new email via Gmail (supports to/cc/bcc, plain text and/or HTML body, local file attachments, and Send-As alias). Requires danger-full-access or approval in auto mode.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          to: { type: 'string', description: 'Recipient email address(es), comma-separated.' },
          cc: { type: 'string', description: 'Optional CC email address(es).' },
          bcc: { type: 'string', description: 'Optional BCC email address(es).' },
          subject: { type: 'string', description: 'Email subject.' },
          textBody: { type: 'string', description: 'Plain text email body.' },
          htmlBody: { type: 'string', description: 'Optional HTML email body.' },
          fromAlias: { type: 'string', description: 'Optional verified Send-As address.' },
          attachmentPaths: { type: 'array', items: { type: 'string' }, description: 'Optional local file paths to attach.' },
        },
        required: ['to', 'subject'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `Send email to "${optStr(args.to) ?? ''}" with subject "${optStr(args.subject) ?? ''}"`
      },
      async handler(args, exec) {
        return client.sendMessage({
          account: optStr(args.account),
          to: reqStr(args, 'to'),
          cc: optStr(args.cc),
          bcc: optStr(args.bcc),
          subject: reqStr(args, 'subject'),
          textBody: typeof args.textBody === 'string' ? args.textBody : undefined,
          htmlBody: typeof args.htmlBody === 'string' ? args.htmlBody : undefined,
          fromAlias: optStr(args.fromAlias),
          attachmentPaths: optStrArr(args.attachmentPaths),
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_reply',
      level: 'write',
      description: 'Reply or Reply All to an existing Gmail message, automatically setting threadId, In-Reply-To, References, and Re: subject. Requires danger-full-access or approval in auto mode.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          messageId: { type: 'string', description: 'ID of the Gmail message being replied to.' },
          replyAll: { type: 'boolean', description: 'Reply to all recipients (default false).' },
          textBody: { type: 'string', description: 'Plain text reply body.' },
          htmlBody: { type: 'string', description: 'Optional HTML reply body.' },
          cc: { type: 'string', description: 'Additional CC addresses.' },
          bcc: { type: 'string', description: 'Optional BCC addresses.' },
          fromAlias: { type: 'string', description: 'Optional verified Send-As address.' },
          attachmentPaths: { type: 'array', items: { type: 'string' }, description: 'Optional local file paths to attach.' },
        },
        required: ['messageId'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `${args.replyAll ? 'Reply All' : 'Reply'} to message ${optStr(args.messageId) ?? ''}`
      },
      async handler(args, exec) {
        return client.replyMessage({
          account: optStr(args.account),
          messageId: reqStr(args, 'messageId'),
          replyAll: optBool(args.replyAll),
          textBody: typeof args.textBody === 'string' ? args.textBody : undefined,
          htmlBody: typeof args.htmlBody === 'string' ? args.htmlBody : undefined,
          cc: optStr(args.cc),
          bcc: optStr(args.bcc),
          fromAlias: optStr(args.fromAlias),
          attachmentPaths: optStrArr(args.attachmentPaths),
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_forward',
      level: 'write',
      description: 'Forward an existing Gmail message to new recipient(s), optionally preserving original attachments and adding a note or extra local attachments.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          messageId: { type: 'string', description: 'Original Gmail message ID to forward.' },
          to: { type: 'string', description: 'Recipient email address(es).' },
          cc: { type: 'string', description: 'Optional CC addresses.' },
          bcc: { type: 'string', description: 'Optional BCC addresses.' },
          note: { type: 'string', description: 'Optional message prepended above the forwarded email.' },
          includeOriginalAttachments: { type: 'boolean', description: 'Include attachments from the original email (default true).' },
          fromAlias: { type: 'string', description: 'Optional verified Send-As address.' },
          attachmentPaths: { type: 'array', items: { type: 'string' }, description: 'Additional local file paths to attach.' },
        },
        required: ['messageId', 'to'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `Forward message ${optStr(args.messageId) ?? ''} to "${optStr(args.to) ?? ''}"`
      },
      async handler(args, exec) {
        return client.forwardMessage({
          account: optStr(args.account),
          messageId: reqStr(args, 'messageId'),
          to: reqStr(args, 'to'),
          cc: optStr(args.cc),
          bcc: optStr(args.bcc),
          note: typeof args.note === 'string' ? args.note : undefined,
          includeOriginalAttachments: optBool(args.includeOriginalAttachments),
          fromAlias: optStr(args.fromAlias),
          attachmentPaths: optStrArr(args.attachmentPaths),
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_create_draft',
      level: 'write',
      description: 'Create a new Gmail draft (optionally attached to a threadId as a reply draft, with attachments).',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          to: { type: 'string', description: 'Recipient email address(es).' },
          cc: { type: 'string', description: 'Optional CC.' },
          bcc: { type: 'string', description: 'Optional BCC.' },
          subject: { type: 'string', description: 'Subject line.' },
          textBody: { type: 'string', description: 'Plain text body.' },
          htmlBody: { type: 'string', description: 'Optional HTML body.' },
          fromAlias: { type: 'string', description: 'Optional Send-As address.' },
          threadId: { type: 'string', description: 'Optional threadId for a reply draft.' },
          inReplyTo: { type: 'string', description: 'Optional In-Reply-To Message-ID header.' },
          references: { type: 'string', description: 'Optional References header.' },
          attachmentPaths: { type: 'array', items: { type: 'string' }, description: 'Optional local file paths to attach.' },
        },
        required: ['to', 'subject'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `Create draft to "${optStr(args.to) ?? ''}" with subject "${optStr(args.subject) ?? ''}"`
      },
      async handler(args, exec) {
        return client.createDraft({
          account: optStr(args.account),
          to: reqStr(args, 'to'),
          cc: optStr(args.cc),
          bcc: optStr(args.bcc),
          subject: reqStr(args, 'subject'),
          textBody: typeof args.textBody === 'string' ? args.textBody : undefined,
          htmlBody: typeof args.htmlBody === 'string' ? args.htmlBody : undefined,
          fromAlias: optStr(args.fromAlias),
          threadId: optStr(args.threadId),
          inReplyTo: optStr(args.inReplyTo),
          references: optStr(args.references),
          attachmentPaths: optStrArr(args.attachmentPaths),
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_update_draft',
      level: 'write',
      description: 'Update an existing Gmail draft with new recipients, subject, body, or attachments.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          draftId: { type: 'string', description: 'Existing draft ID.' },
          to: { type: 'string', description: 'Recipient email address(es).' },
          cc: { type: 'string', description: 'Optional CC.' },
          bcc: { type: 'string', description: 'Optional BCC.' },
          subject: { type: 'string', description: 'Subject line.' },
          textBody: { type: 'string', description: 'Plain text body.' },
          htmlBody: { type: 'string', description: 'Optional HTML body.' },
          fromAlias: { type: 'string', description: 'Optional Send-As address.' },
          threadId: { type: 'string', description: 'Optional threadId.' },
          attachmentPaths: { type: 'array', items: { type: 'string' }, description: 'Optional local file paths to attach.' },
        },
        required: ['draftId', 'to', 'subject'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `Update draft ${optStr(args.draftId) ?? ''} (subject: "${optStr(args.subject) ?? ''}")`
      },
      async handler(args, exec) {
        return client.updateDraft({
          account: optStr(args.account),
          draftId: reqStr(args, 'draftId'),
          to: reqStr(args, 'to'),
          cc: optStr(args.cc),
          bcc: optStr(args.bcc),
          subject: reqStr(args, 'subject'),
          textBody: typeof args.textBody === 'string' ? args.textBody : undefined,
          htmlBody: typeof args.htmlBody === 'string' ? args.htmlBody : undefined,
          fromAlias: optStr(args.fromAlias),
          threadId: optStr(args.threadId),
          attachmentPaths: optStrArr(args.attachmentPaths),
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_send_draft',
      level: 'write',
      description: 'Send an existing Gmail draft by draftId.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          draftId: { type: 'string', description: 'Draft ID to send.' },
        },
        required: ['draftId'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `Send existing draft ${optStr(args.draftId) ?? ''}`
      },
      async handler(args, exec) {
        return client.sendDraft({
          account: optStr(args.account),
          draftId: reqStr(args, 'draftId'),
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_delete_draft',
      level: 'write',
      description: 'Delete an existing Gmail draft by draftId.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          draftId: { type: 'string', description: 'Draft ID to delete.' },
        },
        required: ['draftId'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `Delete draft ${optStr(args.draftId) ?? ''}`
      },
      async handler(args, exec) {
        const res = await client.deleteDraft({
          account: optStr(args.account),
          draftId: reqStr(args, 'draftId'),
          signal: exec.signal,
        })
        return { ...res, deleted: true, draftId: reqStr(args, 'draftId') }
      },
    },
    {
      name: 'gmail_modify_messages',
      level: 'write',
      description: 'Modify labels on one or many messages/threads (mark read/unread, star/unstar, archive, move to inbox, mark spam, or add/remove custom label IDs).',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          messageIds: { type: 'array', items: { type: 'string' }, description: 'Message IDs to modify.' },
          threadIds: { type: 'array', items: { type: 'string' }, description: 'Thread IDs to modify.' },
          addLabelIds: { type: 'array', items: { type: 'string' }, description: 'Label IDs to add (e.g. STARRED, UNREAD, SPAM, Label_1).' },
          removeLabelIds: { type: 'array', items: { type: 'string' }, description: 'Label IDs to remove (e.g. INBOX to archive, UNREAD to mark read).' },
          presetAction: {
            type: 'string',
            enum: ['mark_read', 'mark_unread', 'star', 'unstar', 'archive', 'move_to_inbox', 'mark_spam', 'not_spam'],
            description: 'Optional convenience action merged with addLabelIds/removeLabelIds.',
          },
        },
        additionalProperties: false,
      },
      summarizeAction(args) {
        const count = (optStrArr(args.messageIds)?.length ?? 0) + (optStrArr(args.threadIds)?.length ?? 0)
        return `Modify ${count} message(s)/thread(s) (${optStr(args.presetAction) ?? `add=${JSON.stringify(args.addLabelIds ?? [])}, remove=${JSON.stringify(args.removeLabelIds ?? [])}`})`
      },
      async handler(args, exec) {
        const messageIds = optStrArr(args.messageIds)
        const threadIds = optStrArr(args.threadIds)
        if (!messageIds && !threadIds) {
          throw new Error('Provide at least one of "messageIds" or "threadIds"')
        }
        const add = new Set(optStrArr(args.addLabelIds) ?? [])
        const remove = new Set(optStrArr(args.removeLabelIds) ?? [])
        switch (optStr(args.presetAction)) {
          case 'mark_read': remove.add('UNREAD'); break
          case 'mark_unread': add.add('UNREAD'); break
          case 'star': add.add('STARRED'); break
          case 'unstar': remove.add('STARRED'); break
          case 'archive': remove.add('INBOX'); break
          case 'move_to_inbox': add.add('INBOX'); remove.delete('INBOX'); break
          case 'mark_spam': add.add('SPAM'); remove.add('INBOX'); break
          case 'not_spam': remove.add('SPAM'); add.add('INBOX'); break
        }
        if (add.size === 0 && remove.size === 0) {
          throw new Error('Specify addLabelIds, removeLabelIds, or presetAction')
        }
        return client.modifyMessages({
          account: optStr(args.account),
          messageIds,
          threadIds,
          addLabelIds: [...add],
          removeLabelIds: [...remove],
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_trash_messages',
      level: 'write',
      description: 'Move message(s) or thread(s) to Trash, or restore them from Trash (action: "trash" | "untrash").',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          action: { type: 'string', enum: ['trash', 'untrash'], description: '"trash" (default) or "untrash".' },
          messageIds: { type: 'array', items: { type: 'string' }, description: 'Message IDs.' },
          threadIds: { type: 'array', items: { type: 'string' }, description: 'Thread IDs.' },
        },
        additionalProperties: false,
      },
      summarizeAction(args) {
        const count = (optStrArr(args.messageIds)?.length ?? 0) + (optStrArr(args.threadIds)?.length ?? 0)
        return `${optStr(args.action) === 'untrash' ? 'Untrash' : 'Move to Trash'} ${count} message(s)/thread(s)`
      },
      async handler(args, exec) {
        const messageIds = optStrArr(args.messageIds)
        const threadIds = optStrArr(args.threadIds)
        if (!messageIds && !threadIds) {
          throw new Error('Provide at least one of "messageIds" or "threadIds"')
        }
        const action = optStr(args.action) === 'untrash' ? 'untrash' : 'trash'
        return client.trashOrUntrash({
          account: optStr(args.account),
          action,
          messageIds,
          threadIds,
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_delete_messages',
      level: 'destructive',
      description: 'PERMANENTLY and irreversibly delete message(s) or thread(s), bypassing Trash. Requires confirmPermanent: true and full Gmail scope.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          messageIds: { type: 'array', items: { type: 'string' }, description: 'Message IDs to permanently delete.' },
          threadIds: { type: 'array', items: { type: 'string' }, description: 'Thread IDs to permanently delete.' },
          confirmPermanent: { type: 'boolean', description: 'Must be explicitly set to true to confirm irreversible deletion.' },
        },
        required: ['confirmPermanent'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        const count = (optStrArr(args.messageIds)?.length ?? 0) + (optStrArr(args.threadIds)?.length ?? 0)
        return `Permanently delete ${count} message(s)/thread(s) (cannot be recovered)`
      },
      async handler(args, exec) {
        if (args.confirmPermanent !== true) {
          throw new Error('Refusing permanent delete: set confirmPermanent: true explicitly to proceed.')
        }
        const messageIds = optStrArr(args.messageIds)
        const threadIds = optStrArr(args.threadIds)
        if (!messageIds && !threadIds) {
          throw new Error('Provide at least one of "messageIds" or "threadIds"')
        }
        return client.deletePermanent({
          account: optStr(args.account),
          messageIds,
          threadIds,
          signal: exec.signal,
        })
      },
    },
    {
      name: 'gmail_manage_label',
      level: 'write',
      description: 'Create, update (rename/color/visibility), or delete a custom Gmail label.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          operation: { type: 'string', enum: ['create', 'update', 'delete'], description: 'Label operation.' },
          labelId: { type: 'string', description: 'Required for "update" and "delete".' },
          name: { type: 'string', description: 'Label name (required for "create", optional for "update").' },
          labelListVisibility: { type: 'string', enum: ['labelShow', 'labelShowIfUnread', 'labelHide'] },
          messageListVisibility: { type: 'string', enum: ['show', 'hide'] },
          textColor: { type: 'string', description: 'Hex text color supported by Gmail API (e.g. "#000000").' },
          backgroundColor: { type: 'string', description: 'Hex background color supported by Gmail API (e.g. "#fb4c2f").' },
        },
        required: ['operation'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `Label ${optStr(args.operation) ?? ''}: ${optStr(args.name) ?? optStr(args.labelId) ?? ''}`
      },
      async handler(args, exec) {
        const op = reqStr(args, 'operation')
        if (op === 'create') {
          return client.createLabel({
            account: optStr(args.account),
            name: reqStr(args, 'name'),
            labelListVisibility: optStr(args.labelListVisibility) as 'labelShow' | 'labelShowIfUnread' | 'labelHide' | undefined,
            messageListVisibility: optStr(args.messageListVisibility) as 'show' | 'hide' | undefined,
            textColor: optStr(args.textColor),
            backgroundColor: optStr(args.backgroundColor),
            signal: exec.signal,
          })
        }
        if (op === 'update') {
          return client.updateLabel({
            account: optStr(args.account),
            labelId: reqStr(args, 'labelId'),
            name: optStr(args.name),
            labelListVisibility: optStr(args.labelListVisibility) as 'labelShow' | 'labelShowIfUnread' | 'labelHide' | undefined,
            messageListVisibility: optStr(args.messageListVisibility) as 'show' | 'hide' | undefined,
            textColor: optStr(args.textColor),
            backgroundColor: optStr(args.backgroundColor),
            signal: exec.signal,
          })
        }
        if (op === 'delete') {
          const res = await client.deleteLabel({
            account: optStr(args.account),
            labelId: reqStr(args, 'labelId'),
            signal: exec.signal,
          })
          return { ...res, deleted: true, labelId: reqStr(args, 'labelId') }
        }
        throw new Error(`Unsupported label operation: ${op}`)
      },
    },
    {
      name: 'gmail_manage_settings',
      level: 'write',
      description: 'Manage Gmail filters (create/delete automatic rules) or update the Vacation Auto-Responder settings.',
      parameters: {
        type: 'object',
        properties: {
          account: ACCOUNT_PROP,
          operation: {
            type: 'string',
            enum: ['create_filter', 'delete_filter', 'update_vacation'],
            description: 'Settings write operation.',
          },
          filterId: { type: 'string', description: 'Required for delete_filter.' },
          criteria: {
            type: 'object',
            description: 'Filter criteria for create_filter (from, to, subject, query, negatedQuery, hasAttachment, excludeChats, size, sizeComparison).',
            additionalProperties: true,
          },
          action: {
            type: 'object',
            description: 'Filter action for create_filter (addLabelIds, removeLabelIds, forward).',
            additionalProperties: true,
          },
          vacation: {
            type: 'object',
            description: 'Vacation responder payload for update_vacation (enableAutoReply, responseSubject, responseBodyPlainText, responseBodyHtml, restrictToContacts, restrictToDomain, startTime, endTime).',
            additionalProperties: true,
          },
        },
        required: ['operation'],
        additionalProperties: false,
      },
      summarizeAction(args) {
        return `Update Gmail settings: ${optStr(args.operation) ?? ''}`
      },
      async handler(args, exec) {
        const op = reqStr(args, 'operation')
        if (op === 'create_filter') {
          const criteria = asObj(args.criteria)
          const action = asObj(args.action)
          if (Object.keys(criteria).length === 0 || Object.keys(action).length === 0) {
            throw new Error('create_filter requires non-empty "criteria" and "action" objects')
          }
          return client.createFilter({
            account: optStr(args.account),
            criteria,
            action,
            signal: exec.signal,
          })
        }
        if (op === 'delete_filter') {
          const res = await client.deleteFilter({
            account: optStr(args.account),
            filterId: reqStr(args, 'filterId'),
            signal: exec.signal,
          })
          return { ...res, deleted: true, filterId: reqStr(args, 'filterId') }
        }
        if (op === 'update_vacation') {
          const v = asObj(args.vacation)
          const vacation: GmailVacationSettings = {
            enableAutoReply: Boolean(v.enableAutoReply),
            responseSubject: optStr(v.responseSubject),
            responseBodyPlainText: typeof v.responseBodyPlainText === 'string' ? v.responseBodyPlainText : undefined,
            responseBodyHtml: typeof v.responseBodyHtml === 'string' ? v.responseBodyHtml : undefined,
            restrictToContacts: optBool(v.restrictToContacts),
            restrictToDomain: optBool(v.restrictToDomain),
            startTime: optStr(v.startTime),
            endTime: optStr(v.endTime),
          }
          return client.updateVacation({
            account: optStr(args.account),
            vacation,
            signal: exec.signal,
          })
        }
        throw new Error(`Unsupported settings operation: ${op}`)
      },
    },
  ]
}

export function registerGmailTools(
  ctx: DshToolsContextLike,
  store: GmailStore,
  client: GmailClient,
): readonly string[] {
  const specs = buildGmailToolSpecs(ctx, store, client)
  for (const spec of specs) {
    ctx.effect(
      () =>
        ctx.tools.register({
          name: spec.name,
          host: 'independent',
          timeoutMs: spec.timeoutMs ?? 120_000,
          description: spec.description,
          parameters: spec.parameters,
          output: genericOutput,
          async execute(rawArgs: unknown, exec: DshToolExecution) {
            const args = asObj(rawArgs)
            const summary = spec.summarizeAction ? spec.summarizeAction(args) : spec.name
            await enforceGmailAccess(ctx, exec, spec.level, spec.name, summary)
            const result = await spec.handler(args, exec)
            return toLosslessJson(result)
          },
        }),
      `dsh-gmail: tool ${spec.name}`,
    )
  }
  return specs.map(spec => spec.name)
}
