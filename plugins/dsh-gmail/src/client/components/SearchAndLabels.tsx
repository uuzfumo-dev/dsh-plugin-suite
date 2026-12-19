import * as React from 'react'
import type { GmailLocaleKey } from '../../shared/locale.ts'
import type { GmailLabel } from '../../shared/types.ts'

export type GmailMailboxView =
  | 'INBOX'
  | 'UNREAD'
  | 'STARRED'
  | 'SENT'
  | 'DRAFTS'
  | 'ALL'
  | 'TRASH'
  | 'SPAM'
  | `LABEL:${string}`

export interface QuickFilterFlags {
  readonly unread: boolean
  readonly hasAttachment: boolean
  readonly starred: boolean
  readonly last7d: boolean
}

export interface SearchAndLabelsProps {
  readonly query: string
  readonly filters: QuickFilterFlags
  readonly activeView: GmailMailboxView
  readonly labels: readonly GmailLabel[]
  readonly t: (key: GmailLocaleKey) => string
  readonly onQueryChange: (q: string) => void
  readonly onSubmitSearch: () => void
  readonly onToggleFilter: (key: keyof QuickFilterFlags) => void
  readonly onSelectView: (view: GmailMailboxView) => void
}

export function SearchAndLabels({
  query,
  filters,
  activeView,
  labels,
  t,
  onQueryChange,
  onSubmitSearch,
  onToggleFilter,
  onSelectView,
}: SearchAndLabelsProps) {
  const labelById = React.useMemo(() => {
    const map = new Map<string, GmailLabel>()
    for (const l of labels) map.set(l.id, l)
    return map
  }, [labels])

  const userLabels = React.useMemo(
    () => labels.filter(l => l.type === 'user').sort((a, b) => a.name.localeCompare(b.name)),
    [labels],
  )

  const navItems: { view: GmailMailboxView; label: string; count?: number }[] = [
    { view: 'INBOX', label: t('nav.inbox'), count: labelById.get('INBOX')?.threadsUnread ?? labelById.get('INBOX')?.messagesUnread },
    { view: 'UNREAD', label: t('nav.unread'), count: labelById.get('UNREAD')?.threadsTotal },
    { view: 'STARRED', label: t('nav.starred'), count: labelById.get('STARRED')?.threadsTotal },
    { view: 'SENT', label: t('nav.sent') },
    { view: 'DRAFTS', label: t('nav.drafts'), count: labelById.get('DRAFT')?.messagesTotal },
    { view: 'ALL', label: t('nav.all') },
    { view: 'TRASH', label: t('nav.trash') },
  ]

  const selectedCustomLabelId = activeView.startsWith('LABEL:') ? activeView.slice(6) : ''

  return (
    <>
      <div className="dsh-gmail-searchbar">
        <form
          className="dsh-gmail-search-row"
          onSubmit={e => {
            e.preventDefault()
            onSubmitSearch()
          }}
        >
          <input
            className="dsh-gmail-input"
            value={query}
            onChange={e => onQueryChange(e.currentTarget.value)}
            placeholder={t('search.placeholder')}
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="dsh-gmail-btn sm"
              onClick={() => {
                onQueryChange('')
                setTimeout(onSubmitSearch, 0)
              }}
              aria-label="Clear search"
            >
              ✕
            </button>
          )}
          <button type="submit" className="dsh-gmail-btn sm">
            🔍
          </button>
        </form>

        <div className="dsh-gmail-chip-row">
          <button
            type="button"
            className={`dsh-gmail-chip ${filters.unread ? 'active' : ''}`}
            onClick={() => onToggleFilter('unread')}
          >
            {t('filter.unread')}
          </button>
          <button
            type="button"
            className={`dsh-gmail-chip ${filters.hasAttachment ? 'active' : ''}`}
            onClick={() => onToggleFilter('hasAttachment')}
          >
            📎 {t('filter.hasAttachment')}
          </button>
          <button
            type="button"
            className={`dsh-gmail-chip ${filters.starred ? 'active' : ''}`}
            onClick={() => onToggleFilter('starred')}
          >
            ★ {t('filter.starred')}
          </button>
          <button
            type="button"
            className={`dsh-gmail-chip ${filters.last7d ? 'active' : ''}`}
            onClick={() => onToggleFilter('last7d')}
          >
            {t('filter.last7d')}
          </button>
        </div>
      </div>

      <div className="dsh-gmail-navstrip">
        {navItems.map(item => (
          <button
            key={item.view}
            type="button"
            className={`dsh-gmail-navbtn ${activeView === item.view ? 'active' : ''}`}
            onClick={() => onSelectView(item.view)}
          >
            <span>{item.label}</span>
            {typeof item.count === 'number' && item.count > 0 && (
              <span className="dsh-gmail-count">{item.count}</span>
            )}
          </button>
        ))}

        {userLabels.length > 0 && (
          <select
            className="dsh-gmail-select"
            style={{ minHeight: 24, padding: '1px 6px', fontSize: 11.5 }}
            value={selectedCustomLabelId}
            onChange={e => {
              const id = e.currentTarget.value
              if (id) onSelectView(`LABEL:${id}`)
            }}
            aria-label={t('nav.labels')}
          >
            <option value="">{t('nav.labels')}…</option>
            {userLabels.map(label => (
              <option key={label.id} value={label.id}>
                {label.name}
                {typeof label.threadsUnread === 'number' && label.threadsUnread > 0 ? ` (${label.threadsUnread})` : ''}
              </option>
            ))}
          </select>
        )}
      </div>
    </>
  )
}
