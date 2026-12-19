import * as React from 'react'
import type { GmailLocaleKey } from '../../shared/locale.ts'
import type { GmailAccountSummary, GmailMessageDetail, GmailSendAs } from '../../shared/types.ts'
import { gmailApi } from '../api.ts'

export interface ComposeInitialState {
  readonly mode: 'new' | 'reply' | 'replyAll' | 'forward' | 'draft'
  readonly account: string
  readonly draftId?: string
  readonly replyMessage?: GmailMessageDetail
  readonly to?: string
  readonly cc?: string
  readonly bcc?: string
  readonly subject?: string
  readonly textBody?: string
}

export interface ComposeModalProps {
  readonly initial: ComposeInitialState
  readonly accounts: readonly GmailAccountSummary[]
  readonly t: (key: GmailLocaleKey) => string
  readonly onClose: () => void
  readonly onDone: (message: string) => void
}

interface AttachedFileItem {
  readonly filename: string
  readonly mimeType: string
  readonly size: number
  readonly contentBase64: string
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Failed to read file'))
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.readAsDataURL(file)
  })
}

export function ComposeModal({ initial, accounts, t, onClose, onDone }: ComposeModalProps) {
  const [account, setAccount] = React.useState(initial.account)
  const [sendAsList, setSendAsList] = React.useState<GmailSendAs[]>([])
  const [fromAlias, setFromAlias] = React.useState('')
  const [to, setTo] = React.useState(initial.to ?? '')
  const [cc, setCc] = React.useState(initial.cc ?? '')
  const [bcc, setBcc] = React.useState(initial.bcc ?? '')
  const [subject, setSubject] = React.useState(initial.subject ?? '')
  const [textBody, setTextBody] = React.useState(initial.textBody ?? '')
  const [includeOrigAtt, setIncludeOrigAtt] = React.useState(true)
  const [attachments, setAttachments] = React.useState<AttachedFileItem[]>([])
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string>()

  React.useEffect(() => {
    let alive = true
    void gmailApi.getMailboxSettings(account)
      .then(res => {
        if (!alive) return
        setSendAsList(res.data.sendAs ?? [])
      })
      .catch(() => {})
    return () => { alive = false }
  }, [account])

  async function handlePickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.currentTarget.files
    if (!files || files.length === 0) return
    const next: AttachedFileItem[] = []
    for (const file of Array.from(files)) {
      const contentBase64 = await fileToBase64(file)
      next.push({
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        contentBase64,
      })
    }
    setAttachments(prev => [...prev, ...next])
    e.currentTarget.value = ''
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      const payloadAtts = attachments.map(a => ({
        filename: a.filename,
        mimeType: a.mimeType,
        contentBase64: a.contentBase64,
      }))

      if ((initial.mode === 'reply' || initial.mode === 'replyAll') && initial.replyMessage) {
        await gmailApi.replyMessage({
          account,
          messageId: initial.replyMessage.id,
          replyAll: initial.mode === 'replyAll',
          cc: cc || undefined,
          bcc: bcc || undefined,
          fromAlias: fromAlias || undefined,
          textBody,
          attachments: payloadAtts,
        })
      } else if (initial.mode === 'forward' && initial.replyMessage) {
        if (!to.trim()) throw new Error('请输入收件人 / Recipient is required')
        await gmailApi.forwardMessage({
          account,
          messageId: initial.replyMessage.id,
          to: to.trim(),
          cc: cc || undefined,
          bcc: bcc || undefined,
          note: textBody,
          includeOriginalAttachments: includeOrigAtt,
          fromAlias: fromAlias || undefined,
          attachments: payloadAtts,
        })
      } else if (initial.mode === 'draft' && initial.draftId) {
        await gmailApi.updateDraft({
          account,
          draftId: initial.draftId,
          to: to.trim(),
          cc: cc || undefined,
          bcc: bcc || undefined,
          subject,
          textBody,
          fromAlias: fromAlias || undefined,
          attachments: payloadAtts,
        })
        await gmailApi.sendDraft({ account, draftId: initial.draftId })
      } else {
        if (!to.trim()) throw new Error('请输入收件人 / Recipient is required')
        await gmailApi.sendMessage({
          account,
          to: to.trim(),
          cc: cc || undefined,
          bcc: bcc || undefined,
          subject,
          textBody,
          fromAlias: fromAlias || undefined,
          attachments: payloadAtts,
        })
      }
      onDone(t('status.sent'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveDraft() {
    setBusy(true)
    setError(undefined)
    try {
      const payloadAtts = attachments.map(a => ({
        filename: a.filename,
        mimeType: a.mimeType,
        contentBase64: a.contentBase64,
      }))
      if (initial.draftId) {
        await gmailApi.updateDraft({
          account,
          draftId: initial.draftId,
          to,
          cc: cc || undefined,
          bcc: bcc || undefined,
          subject,
          textBody,
          fromAlias: fromAlias || undefined,
          attachments: payloadAtts,
        })
      } else {
        await gmailApi.createDraft({
          account,
          to,
          cc: cc || undefined,
          bcc: bcc || undefined,
          subject,
          textBody,
          fromAlias: fromAlias || undefined,
          threadId: initial.replyMessage?.threadId,
          inReplyTo: initial.replyMessage?.headers.messageId,
          references: initial.replyMessage?.headers.references,
          attachments: payloadAtts,
        })
      }
      onDone(t('status.draftSaved'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const title = initial.mode === 'reply'
    ? t('action.reply')
    : initial.mode === 'replyAll'
      ? t('action.replyAll')
      : initial.mode === 'forward'
        ? t('action.forward')
        : initial.mode === 'draft'
          ? '编辑草稿 / Edit Draft'
          : t('action.compose')

  const isReply = initial.mode === 'reply' || initial.mode === 'replyAll'

  return (
    <div className="dsh-gmail-modal-backdrop" onClick={onClose}>
      <form className="dsh-gmail-modal" onClick={e => e.stopPropagation()} onSubmit={handleSend}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>{title}</strong>
          <button type="button" className="dsh-gmail-btn sm" onClick={onClose}>✕</button>
        </div>

        {error && (
          <div style={{ color: 'var(--dsw-alias-state-error-primary, #d93025)', fontSize: 12 }}>
            {error}
          </div>
        )}

        <div className="dsh-gmail-field">
          <label>发件账号 / From Account</label>
          <select
            className="dsh-gmail-select"
            value={account}
            disabled={isReply || initial.mode === 'forward' || initial.mode === 'draft'}
            onChange={e => setAccount(e.currentTarget.value)}
          >
            {accounts.map(a => (
              <option key={a.email} value={a.email}>{a.email}</option>
            ))}
          </select>
        </div>

        {sendAsList.length > 1 && (
          <div className="dsh-gmail-field">
            <label>发件别名 / Send-As Alias</label>
            <select
              className="dsh-gmail-select"
              value={fromAlias}
              onChange={e => setFromAlias(e.currentTarget.value)}
            >
              <option value="">默认 ({account})</option>
              {sendAsList.map(alias => (
                <option key={alias.sendAsEmail} value={alias.sendAsEmail}>
                  {alias.displayName ? `${alias.displayName} <${alias.sendAsEmail}>` : alias.sendAsEmail}
                </option>
              ))}
            </select>
          </div>
        )}

        {!isReply && (
          <div className="dsh-gmail-field">
            <label>收件人 / To</label>
            <input
              className="dsh-gmail-input"
              value={to}
              onChange={e => setTo(e.currentTarget.value)}
              placeholder="alice@example.com, bob@example.com"
              required
            />
          </div>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <div className="dsh-gmail-field" style={{ flex: 1 }}>
            <label>抄送 / CC</label>
            <input className="dsh-gmail-input" value={cc} onChange={e => setCc(e.currentTarget.value)} />
          </div>
          <div className="dsh-gmail-field" style={{ flex: 1 }}>
            <label>密送 / BCC</label>
            <input className="dsh-gmail-input" value={bcc} onChange={e => setBcc(e.currentTarget.value)} />
          </div>
        </div>

        {!isReply && initial.mode !== 'forward' && (
          <div className="dsh-gmail-field">
            <label>主题 / Subject</label>
            <input
              className="dsh-gmail-input"
              value={subject}
              onChange={e => setSubject(e.currentTarget.value)}
              placeholder="邮件主题"
            />
          </div>
        )}

        <div className="dsh-gmail-field">
          <label>{initial.mode === 'forward' ? '转发附言 / Note' : '正文 / Body'}</label>
          <textarea
            className="dsh-gmail-textarea"
            rows={8}
            value={textBody}
            onChange={e => setTextBody(e.currentTarget.value)}
            placeholder="输入邮件内容…"
          />
        </div>

        {initial.mode === 'forward' && (initial.replyMessage?.attachments.length ?? 0) > 0 && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={includeOrigAtt}
              onChange={e => setIncludeOrigAtt(e.currentTarget.checked)}
            />
            保留原邮件附件 ({initial.replyMessage!.attachments.length})
          </label>
        )}

        <div className="dsh-gmail-field">
          <label>附件 / Attachments</label>
          <input type="file" multiple onChange={handlePickFiles} style={{ fontSize: 12 }} />
          {attachments.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
              {attachments.map((att, idx) => (
                <span key={`${att.filename}-${idx}`} className="dsh-gmail-chip" style={{ cursor: 'default' }}>
                  <span>{att.filename}</span>
                  <button
                    type="button"
                    style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
                    onClick={() => setAttachments(prev => prev.filter((_, i) => i !== idx))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 4 }}>
          <button type="button" className="dsh-gmail-btn" disabled={busy} onClick={onClose}>
            {t('action.cancel')}
          </button>
          <button type="button" className="dsh-gmail-btn" disabled={busy} onClick={handleSaveDraft}>
            {t('action.saveDraft')}
          </button>
          <button type="submit" className="dsh-gmail-btn primary" disabled={busy}>
            {busy ? '…' : t('action.send')}
          </button>
        </div>
      </form>
    </div>
  )
}
