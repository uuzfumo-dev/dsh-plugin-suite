import * as React from 'react'
import type { GmailLocaleKey } from '../../shared/locale.ts'
import type {
  GmailAttachmentMeta,
  GmailLabel,
  GmailMessageDetail,
  GmailThreadDetail,
} from '../../shared/types.ts'
import { gmailApi } from '../api.ts'
import { HtmlMailFrame } from './HtmlMailFrame.tsx'

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export interface ThreadDetailProps {
  readonly account: string
  readonly thread: GmailThreadDetail
  readonly focusMessageId?: string
  readonly labels: readonly GmailLabel[]
  readonly t: (key: GmailLocaleKey) => string
  readonly onBack: () => void
  readonly onQuoteThread: (thread: GmailThreadDetail) => void
  readonly onQuoteMessage: (msg: GmailMessageDetail) => void
  readonly onQuoteAttachment: (msg: GmailMessageDetail, att: GmailAttachmentMeta) => void
  readonly onReply: (msg: GmailMessageDetail, replyAll: boolean) => void
  readonly onForward: (msg: GmailMessageDetail) => void
  readonly onArchiveThread: () => void
  readonly onTrashThread: (untrash?: boolean) => void
  readonly onMarkThreadUnread: () => void
  readonly onToggleLabel: (labelId: string, add: boolean) => void
}

export function ThreadDetail({
  account,
  thread,
  focusMessageId,
  labels,
  t,
  onBack,
  onQuoteThread,
  onQuoteMessage,
  onQuoteAttachment,
  onReply,
  onForward,
  onArchiveThread,
  onTrashThread,
  onMarkThreadUnread,
  onToggleLabel,
}: ThreadDetailProps) {
  const [expandedIds, setExpandedIds] = React.useState<Set<string>>(() => {
    const initial = new Set<string>()
    const last = thread.messages[thread.messages.length - 1]
    if (last) initial.add(last.id)
    for (const m of thread.messages) {
      if (m.isUnread || (focusMessageId && m.id === focusMessageId)) {
        initial.add(m.id)
      }
    }
    return initial
  })

  React.useEffect(() => {
    if (!focusMessageId) return
    setExpandedIds(prev => {
      if (prev.has(focusMessageId)) return prev
      const next = new Set(prev)
      next.add(focusMessageId)
      return next
    })
  }, [focusMessageId])

  const userLabels = React.useMemo(() => labels.filter(l => l.type === 'user'), [labels])
  const labelNameById = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const l of labels) map.set(l.id, l.name)
    return map
  }, [labels])

  const isInTrash = thread.labelIds.includes('TRASH')

  const toggleExpand = (id: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 }}>
      <div className="dsh-gmail-detail-header">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <button type="button" className="dsh-gmail-btn sm" onClick={onBack}>
            ← {t('action.back')}
          </button>
          <button type="button" className="dsh-gmail-btn primary sm" onClick={() => onQuoteThread(thread)}>
            ❝ {t('action.quoteThread')} ({thread.messageCount})
          </button>
          {!isInTrash && (
            <button type="button" className="dsh-gmail-btn sm" onClick={onArchiveThread}>
              {t('action.archive')}
            </button>
          )}
          <button type="button" className="dsh-gmail-btn sm" onClick={onMarkThreadUnread}>
            {t('action.markUnread')}
          </button>
          <button type="button" className="dsh-gmail-btn sm danger" onClick={() => onTrashThread(isInTrash)}>
            {isInTrash ? t('action.untrash') : t('action.trash')}
          </button>
        </div>

        <h3 className="dsh-gmail-detail-title">{thread.subject || '(无主题)'}</h3>

        <div className="dsh-gmail-chip-row">
          {thread.labelIds
            .filter(id => !['UNREAD', 'SENT', 'CATEGORY_PERSONAL'].includes(id))
            .map(id => {
              const isUser = userLabels.some(l => l.id === id)
              return (
                <span key={id} className="dsh-gmail-chip" style={{ cursor: 'default' }}>
                  <span>{labelNameById.get(id) ?? id}</span>
                  {isUser && (
                    <button
                      type="button"
                      style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, color: 'inherit' }}
                      onClick={() => onToggleLabel(id, false)}
                      aria-label={`Remove label ${id}`}
                    >
                      ×
                    </button>
                  )}
                </span>
              )
            })}

          {userLabels.length > 0 && (
            <select
              className="dsh-gmail-select"
              style={{ minHeight: 22, padding: '0 6px', fontSize: 11 }}
              value=""
              onChange={e => {
                const id = e.currentTarget.value
                if (id) onToggleLabel(id, !thread.labelIds.includes(id))
              }}
              aria-label="Add label"
            >
              <option value="">+ 标签…</option>
              {userLabels.map(l => (
                <option key={l.id} value={l.id}>
                  {thread.labelIds.includes(l.id) ? `✓ ${l.name}` : l.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <div className="dsh-gmail-scroll">
        {thread.messages.map(msg => {
          const expanded = expandedIds.has(msg.id)
          const highlighted = focusMessageId === msg.id
          return (
            <article
              key={msg.id}
              className="dsh-gmail-msg-card"
              style={highlighted ? { borderColor: 'var(--dsw-alias-brand-primary, #4d6bfe)' } : undefined}
            >
              <div className="dsh-gmail-msg-head" onClick={() => toggleExpand(msg.id)}>
                <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                  <div style={{ fontWeight: 600, fontSize: 12.5, overflowWrap: 'anywhere' }}>
                    {msg.from || '(Unknown sender)'}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--dsw-alias-label-secondary, #6b7280)', overflowWrap: 'anywhere' }}>
                    To: {msg.to || '-'}
                    {msg.headers.cc ? ` · Cc: ${msg.headers.cc}` : ''}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7280)' }}>
                    {msg.date}
                  </div>
                </div>
                <div
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}
                  onClick={e => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="dsh-gmail-btn primary sm"
                    onClick={() => onQuoteMessage(msg)}
                  >
                    ❝ {t('action.quoteMsg')}
                  </button>
                  <button type="button" className="dsh-gmail-btn sm" onClick={() => onReply(msg, false)}>
                    {t('action.reply')}
                  </button>
                  <button type="button" className="dsh-gmail-btn sm" onClick={() => onReply(msg, true)}>
                    {t('action.replyAll')}
                  </button>
                  <button type="button" className="dsh-gmail-btn sm" onClick={() => onForward(msg)}>
                    {t('action.forward')}
                  </button>
                </div>
              </div>

              {expanded ? (
                <div className="dsh-gmail-msg-body">
                  <HtmlMailFrame
                    htmlBody={msg.htmlBody}
                    plainText={msg.renderedText || msg.textBody || msg.snippet}
                    t={t}
                  />

                  {msg.attachments.length > 0 && (
                    <div className="dsh-gmail-attachments">
                      <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #6b7280)' }}>
                        📎 附件 ({msg.attachments.length})
                      </div>
                      {msg.attachments.map(att => (
                        <div key={att.attachmentId} className="dsh-gmail-att-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="dsh-gmail-att-name" title={att.filename}>
                              {att.filename}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7280)' }}>
                              {att.mimeType} · {formatBytes(att.size)}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 4, flex: 'none' }}>
                            <a
                              className="dsh-gmail-btn sm"
                              href={gmailApi.attachmentDownloadUrl({
                                account,
                                messageId: msg.id,
                                attachmentId: att.attachmentId,
                                filename: att.filename,
                                mimeType: att.mimeType,
                              })}
                              download={att.filename}
                              style={{ textDecoration: 'none' }}
                            >
                              {t('action.download')}
                            </a>
                            <button
                              type="button"
                              className="dsh-gmail-btn primary sm"
                              onClick={() => onQuoteAttachment(msg, att)}
                            >
                              ❝ {t('action.quoteAttachment')}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ padding: '6px 11px', fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b7280)' }}>
                  {msg.snippet}
                </div>
              )}
            </article>
          )
        })}
      </div>
    </div>
  )
}
