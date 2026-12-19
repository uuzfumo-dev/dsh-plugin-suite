import * as React from 'react'
import type { GmailLocaleKey } from '../../shared/locale.ts'
import type { GmailDraftSummary, GmailThreadSummary } from '../../shared/types.ts'

function formatRelativeTime(ts: number, fallback: string): string {
  if (!ts) return fallback.slice(0, 16)
  const d = new Date(ts)
  const now = new Date()
  const diffMs = now.getTime() - d.getTime()
  if (diffMs < 60_000) return '刚刚'
  if (diffMs < 3600_000) return `${Math.floor(diffMs / 60_000)}m`
  if (d.toDateString() === now.toDateString()) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}/${d.getDate()}`
  }
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export interface ThreadListProps {
  readonly isDraftsView: boolean
  readonly threads: readonly GmailThreadSummary[]
  readonly drafts: readonly GmailDraftSummary[]
  readonly selectedIds: ReadonlySet<string>
  readonly hasMore: boolean
  readonly loading: boolean
  readonly t: (key: GmailLocaleKey) => string
  readonly onToggleSelect: (id: string) => void
  readonly onClearSelection: () => void
  readonly onOpenThread: (threadId: string) => void
  readonly onOpenDraft: (draftId: string) => void
  readonly onDeleteDraft: (draftId: string) => void
  readonly onQuoteThread: (thread: GmailThreadSummary) => void
  readonly onBulkQuote: () => void
  readonly onToggleRead: (thread: GmailThreadSummary) => void
  readonly onToggleStar: (thread: GmailThreadSummary) => void
  readonly onArchive: (threadIds: readonly string[]) => void
  readonly onTrash: (threadIds: readonly string[], untrash?: boolean) => void
  readonly onBulkMarkRead: () => void
  readonly onLoadMore: () => void
  readonly isTrashView: boolean
}

export function ThreadList({
  isDraftsView,
  threads,
  drafts,
  selectedIds,
  hasMore,
  loading,
  t,
  onToggleSelect,
  onClearSelection,
  onOpenThread,
  onOpenDraft,
  onDeleteDraft,
  onQuoteThread,
  onBulkQuote,
  onToggleRead,
  onToggleStar,
  onArchive,
  onTrash,
  onBulkMarkRead,
  onLoadMore,
  isTrashView,
}: ThreadListProps) {
  if (isDraftsView) {
    return (
      <div className="dsh-gmail-scroll">
        {drafts.length === 0 && !loading && (
          <div className="dsh-gmail-empty">{t('empty.noThreads')}</div>
        )}
        {drafts.map(draft => (
          <div
            key={draft.id}
            className="dsh-gmail-thread-item"
            onClick={() => onOpenDraft(draft.id)}
          >
            <div className="dsh-gmail-thread-main">
              <div className="dsh-gmail-thread-top">
                <span className="dsh-gmail-sender">
                  <span style={{ color: 'var(--dsw-alias-state-error-primary, #d93025)', marginRight: 6 }}>[草稿]</span>
                  {draft.to || '(未填写收件人)'}
                </span>
                <span className="dsh-gmail-time">{formatRelativeTime(draft.internalDate, '')}</span>
              </div>
              <div className="dsh-gmail-subject">{draft.subject || '(无主题)'}</div>
              <div className="dsh-gmail-snippet">{draft.snippet}</div>
              <div className="dsh-gmail-row-actions" onClick={e => e.stopPropagation()}>
                <button type="button" className="dsh-gmail-btn sm" onClick={() => onOpenDraft(draft.id)}>
                  编辑草稿
                </button>
                <button type="button" className="dsh-gmail-btn sm danger" onClick={() => onDeleteDraft(draft.id)}>
                  删除草稿
                </button>
              </div>
            </div>
          </div>
        ))}
        {hasMore && (
          <div style={{ padding: 12, textAlign: 'center' }}>
            <button type="button" className="dsh-gmail-btn" disabled={loading} onClick={onLoadMore}>
              {loading ? '…' : t('action.loadMore')}
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      {selectedIds.size > 0 && (
        <div className="dsh-gmail-bulkbar">
          <span>已选 {selectedIds.size}</span>
          <button type="button" className="dsh-gmail-btn primary sm" onClick={onBulkQuote}>
            引用所选 ({selectedIds.size})
          </button>
          <button type="button" className="dsh-gmail-btn sm" onClick={onBulkMarkRead}>
            {t('action.markRead')}
          </button>
          <button type="button" className="dsh-gmail-btn sm" onClick={() => onArchive([...selectedIds])}>
            {t('action.archive')}
          </button>
          <button
            type="button"
            className="dsh-gmail-btn sm danger"
            onClick={() => onTrash([...selectedIds], isTrashView)}
          >
            {isTrashView ? t('action.untrash') : t('action.trash')}
          </button>
          <button type="button" className="dsh-gmail-btn sm" onClick={onClearSelection}>
            ✕
          </button>
        </div>
      )}

      <div className="dsh-gmail-scroll">
        {threads.length === 0 && !loading && (
          <div className="dsh-gmail-empty">{t('empty.noThreads')}</div>
        )}
        {threads.map(thread => {
          const checked = selectedIds.has(thread.id)
          const participantsText = thread.participants.slice(0, 3).join(', ') || '(Unknown)'
          return (
            <div
              key={thread.id}
              className={`dsh-gmail-thread-item ${thread.isUnread ? 'unread' : ''}`}
              onClick={() => onOpenThread(thread.id)}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => onToggleSelect(thread.id)}
                onClick={e => e.stopPropagation()}
                style={{ marginTop: 3, flex: 'none' }}
                aria-label={`Select ${thread.subject}`}
              />
              <div className="dsh-gmail-thread-main">
                <div className="dsh-gmail-thread-top">
                  <span className="dsh-gmail-sender">
                    {thread.isUnread && <span className="dsh-gmail-dot" />}
                    {participantsText}
                    {thread.messageCount > 1 && (
                      <span style={{ opacity: 0.65, marginLeft: 4 }}>({thread.messageCount})</span>
                    )}
                  </span>
                  <span className="dsh-gmail-time">
                    {thread.hasAttachments ? '📎 ' : ''}
                    {formatRelativeTime(thread.lastInternalDate, thread.lastDate)}
                  </span>
                </div>
                <div className="dsh-gmail-subject">{thread.subject || '(无主题)'}</div>
                <div className="dsh-gmail-snippet">{thread.snippet}</div>
                <div className="dsh-gmail-row-actions" onClick={e => e.stopPropagation()}>
                  <button
                    type="button"
                    className="dsh-gmail-btn primary sm"
                    onClick={() => onQuoteThread(thread)}
                  >
                    ❝ {t('action.quote')}
                  </button>
                  <button
                    type="button"
                    className="dsh-gmail-btn sm"
                    onClick={() => onToggleStar(thread)}
                    title={thread.isStarred ? t('action.unstar') : t('action.star')}
                  >
                    {thread.isStarred ? '★' : '☆'}
                  </button>
                  <button
                    type="button"
                    className="dsh-gmail-btn sm"
                    onClick={() => onToggleRead(thread)}
                  >
                    {thread.isUnread ? t('action.markRead') : t('action.markUnread')}
                  </button>
                  {!isTrashView && (
                    <button
                      type="button"
                      className="dsh-gmail-btn sm"
                      onClick={() => onArchive([thread.id])}
                    >
                      {t('action.archive')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="dsh-gmail-btn sm danger"
                    onClick={() => onTrash([thread.id], isTrashView)}
                  >
                    {isTrashView ? t('action.untrash') : t('action.trash')}
                  </button>
                </div>
              </div>
            </div>
          )
        })}

        {hasMore && (
          <div style={{ padding: 12, textAlign: 'center' }}>
            <button type="button" className="dsh-gmail-btn" disabled={loading} onClick={onLoadMore}>
              {loading ? '…' : t('action.loadMore')}
            </button>
          </div>
        )}
      </div>
    </>
  )
}
