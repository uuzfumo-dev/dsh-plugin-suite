import * as React from 'react'
import type { GmailLocaleKey } from '../../shared/locale.ts'
import type { GmailAccountSummary, GmailPermissionStatus } from '../../shared/types.ts'

export interface AccountBarProps {
  readonly accounts: readonly GmailAccountSummary[]
  readonly activeAccount: string
  readonly unreadTotal?: number
  readonly permission: GmailPermissionStatus | null
  readonly loading: boolean
  readonly t: (key: GmailLocaleKey) => string
  readonly onSelectAccount: (email: string) => void
  readonly onCompose: () => void
  readonly onRefresh: () => void
  readonly onOpenManage: () => void
  readonly onOpenSettings: () => void
}

export function AccountBar({
  accounts,
  activeAccount,
  unreadTotal,
  permission,
  loading,
  t,
  onSelectAccount,
  onCompose,
  onRefresh,
  onOpenManage,
  onOpenSettings,
}: AccountBarProps) {
  const permMode = permission?.effectiveMode ?? 'read-only'
  const permLabel = permMode === 'full'
    ? t('perm.full')
    : permMode === 'auto'
      ? t('perm.auto')
      : t('perm.readOnly')
  const permTip = permMode === 'full'
    ? t('perm.fullTip')
    : permMode === 'auto'
      ? t('perm.autoTip')
      : t('perm.readOnlyTip')

  return (
    <div className="dsh-gmail-topbar">
      {accounts.length > 0 ? (
        <select
          className="dsh-gmail-select dsh-gmail-account-select"
          value={activeAccount}
          onChange={e => onSelectAccount(e.currentTarget.value)}
          aria-label="Gmail Account"
        >
          {accounts.map(acc => (
            <option key={acc.email} value={acc.email}>
              {acc.email}
              {acc.isDefault ? ' ★' : ''}
              {acc.email === activeAccount && typeof unreadTotal === 'number' && unreadTotal > 0 ? ` (${unreadTotal})` : ''}
              {acc.status === 'expired' ? ' [!]' : ''}
            </option>
          ))}
        </select>
      ) : (
        <span style={{ fontWeight: 600, fontSize: 13 }}>Gmail</span>
      )}

      <span className={`dsh-gmail-perm-badge ${permMode}`} title={permTip}>
        {permLabel}
      </span>

      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
        {accounts.length > 0 && (
          <>
            <button type="button" className="dsh-gmail-btn primary sm" onClick={onCompose}>
              + {t('action.compose')}
            </button>
            <button type="button" className="dsh-gmail-btn sm" onClick={onOpenManage} title={t('action.manage')}>
              {t('action.manage')}
            </button>
            <button
              type="button"
              className="dsh-gmail-btn sm icon-only"
              disabled={loading}
              onClick={onRefresh}
              title={t('action.refresh')}
              aria-label={t('action.refresh')}
            >
              ↻
            </button>
          </>
        )}
        <button
          type="button"
          className="dsh-gmail-btn sm"
          onClick={onOpenSettings}
          title={t('action.settings')}
        >
          ⚙
        </button>
      </div>
    </div>
  )
}
