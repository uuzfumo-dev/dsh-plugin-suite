import * as React from 'react'
import type { GmailFilter, GmailLabel, GmailVacationSettings } from '../../shared/types.ts'
import { gmailApi } from '../api.ts'

export interface ManageDrawerProps {
  readonly account: string
  readonly labels: readonly GmailLabel[]
  readonly onClose: () => void
  readonly onChanged: (notice: string) => void
}

export function ManageDrawer({ account, labels, onClose, onChanged }: ManageDrawerProps) {
  const [tab, setTab] = React.useState<'labels' | 'filters' | 'vacation'>('labels')
  const [newLabelName, setNewLabelName] = React.useState('')
  const [filters, setFilters] = React.useState<GmailFilter[]>([])
  const [filterFrom, setFilterFrom] = React.useState('')
  const [filterQuery, setFilterQuery] = React.useState('')
  const [filterAddLabel, setFilterAddLabel] = React.useState('')
  const [filterArchive, setFilterArchive] = React.useState(false)
  const [vacation, setVacation] = React.useState<GmailVacationSettings>({
    enableAutoReply: false,
    responseSubject: '',
    responseBodyPlainText: '',
    restrictToContacts: false,
  })
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string>()

  const userLabels = React.useMemo(
    () => labels.filter(l => l.type === 'user').sort((a, b) => a.name.localeCompare(b.name)),
    [labels],
  )

  const loadMailboxSettings = React.useCallback(async () => {
    setBusy(true)
    setError(undefined)
    try {
      const res = await gmailApi.getMailboxSettings(account)
      setFilters(res.data.filters ?? [])
      if (res.data.vacation) {
        setVacation({
          enableAutoReply: Boolean(res.data.vacation.enableAutoReply),
          responseSubject: res.data.vacation.responseSubject ?? '',
          responseBodyPlainText: res.data.vacation.responseBodyPlainText ?? '',
          restrictToContacts: Boolean(res.data.vacation.restrictToContacts),
        })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [account])

  React.useEffect(() => {
    void loadMailboxSettings()
  }, [loadMailboxSettings])

  async function handleCreateLabel(e: React.FormEvent) {
    e.preventDefault()
    if (!newLabelName.trim()) return
    setBusy(true)
    setError(undefined)
    try {
      await gmailApi.createLabel({ account, name: newLabelName.trim() })
      setNewLabelName('')
      onChanged('标签已创建 / Label created')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteLabel(labelId: string) {
    setBusy(true)
    setError(undefined)
    try {
      await gmailApi.deleteLabel({ account, labelId })
      onChanged('标签已删除 / Label deleted')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateFilter(e: React.FormEvent) {
    e.preventDefault()
    const criteria: Record<string, unknown> = {}
    if (filterFrom.trim()) criteria.from = filterFrom.trim()
    if (filterQuery.trim()) criteria.query = filterQuery.trim()
    const filterAction: Record<string, unknown> = {}
    if (filterAddLabel) filterAction.addLabelIds = [filterAddLabel]
    if (filterArchive) filterAction.removeLabelIds = ['INBOX']
    if (Object.keys(criteria).length === 0 || Object.keys(filterAction).length === 0) {
      setError('请至少填写一个匹配条件与一个动作 / Provide criteria and an action')
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      await gmailApi.createFilter({ account, criteria, filterAction })
      setFilterFrom('')
      setFilterQuery('')
      setFilterAddLabel('')
      setFilterArchive(false)
      await loadMailboxSettings()
      onChanged('过滤规则已创建 / Filter created')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteFilter(filterId: string) {
    setBusy(true)
    setError(undefined)
    try {
      await gmailApi.deleteFilter({ account, filterId })
      await loadMailboxSettings()
      onChanged('过滤规则已删除 / Filter deleted')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveVacation(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      await gmailApi.updateVacation({ account, vacation })
      onChanged('自动回复设置已更新 / Vacation settings saved')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dsh-gmail-modal-backdrop" onClick={onClose}>
      <div className="dsh-gmail-modal" onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>标签与邮箱规则 ({account})</strong>
          <button type="button" className="dsh-gmail-btn sm" onClick={onClose}>✕</button>
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className={`dsh-gmail-btn sm ${tab === 'labels' ? 'primary' : ''}`} onClick={() => setTab('labels')}>
            标签 ({userLabels.length})
          </button>
          <button type="button" className={`dsh-gmail-btn sm ${tab === 'filters' ? 'primary' : ''}`} onClick={() => setTab('filters')}>
            过滤器 ({filters.length})
          </button>
          <button type="button" className={`dsh-gmail-btn sm ${tab === 'vacation' ? 'primary' : ''}`} onClick={() => setTab('vacation')}>
            自动回复
          </button>
        </div>

        {error && <div style={{ color: 'var(--dsw-alias-state-error-primary, #d93025)', fontSize: 12 }}>{error}</div>}

        {tab === 'labels' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <form onSubmit={handleCreateLabel} style={{ display: 'flex', gap: 6 }}>
              <input
                className="dsh-gmail-input"
                style={{ flex: 1 }}
                value={newLabelName}
                onChange={e => setNewLabelName(e.currentTarget.value)}
                placeholder="新标签名（如 Work/Urgent）"
              />
              <button type="submit" className="dsh-gmail-btn primary sm" disabled={busy || !newLabelName.trim()}>
                新建
              </button>
            </form>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 280, overflowY: 'auto' }}>
              {userLabels.length === 0 && <p style={{ fontSize: 12, opacity: 0.7 }}>暂无自定义标签</p>}
              {userLabels.map(l => (
                <div key={l.id} className="dsh-gmail-att-row">
                  <span>{l.name}</span>
                  <button type="button" className="dsh-gmail-btn sm danger" disabled={busy} onClick={() => handleDeleteLabel(l.id)}>
                    删除
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'filters' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <form onSubmit={handleCreateFilter} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input
                className="dsh-gmail-input"
                value={filterFrom}
                onChange={e => setFilterFrom(e.currentTarget.value)}
                placeholder="发件人包含（如 @github.com）"
              />
              <input
                className="dsh-gmail-input"
                value={filterQuery}
                onChange={e => setFilterQuery(e.currentTarget.value)}
                placeholder="附加搜索条件（如 subject:invoice）"
              />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <select
                  className="dsh-gmail-select"
                  value={filterAddLabel}
                  onChange={e => setFilterAddLabel(e.currentTarget.value)}
                >
                  <option value="">自动添加标签（可选）</option>
                  {userLabels.map(l => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={filterArchive}
                    onChange={e => setFilterArchive(e.currentTarget.checked)}
                  />
                  跳过收件箱（归档）
                </label>
              </div>
              <button type="submit" className="dsh-gmail-btn primary sm" disabled={busy}>
                创建过滤规则
              </button>
            </form>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
              {filters.length === 0 && <p style={{ fontSize: 12, opacity: 0.7 }}>暂无过滤器</p>}
              {filters.map(f => (
                <div key={f.id} className="dsh-gmail-att-row">
                  <div style={{ fontSize: 11.5, minWidth: 0, overflowWrap: 'anywhere' }}>
                    <div>条件: {JSON.stringify(f.criteria ?? {})}</div>
                    <div style={{ opacity: 0.75 }}>动作: {JSON.stringify(f.action ?? {})}</div>
                  </div>
                  <button type="button" className="dsh-gmail-btn sm danger" disabled={busy} onClick={() => handleDeleteFilter(f.id)}>
                    删除
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'vacation' && (
          <form onSubmit={handleSaveVacation} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={vacation.enableAutoReply}
                onChange={e => setVacation(v => ({ ...v, enableAutoReply: e.currentTarget.checked }))}
              />
              开启假期自动回复 / Enable Vacation Auto-Responder
            </label>
            <div className="dsh-gmail-field">
              <label>回复主题 / Subject</label>
              <input
                className="dsh-gmail-input"
                value={vacation.responseSubject ?? ''}
                onChange={e => setVacation(v => ({ ...v, responseSubject: e.currentTarget.value }))}
              />
            </div>
            <div className="dsh-gmail-field">
              <label>回复正文 / Plain Text Message</label>
              <textarea
                className="dsh-gmail-textarea"
                rows={4}
                value={vacation.responseBodyPlainText ?? ''}
                onChange={e => setVacation(v => ({ ...v, responseBodyPlainText: e.currentTarget.value }))}
              />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={Boolean(vacation.restrictToContacts)}
                onChange={e => setVacation(v => ({ ...v, restrictToContacts: e.currentTarget.checked }))}
              />
              仅回复联系人 / Only send to people in my Contacts
            </label>
            <button type="submit" className="dsh-gmail-btn primary sm" disabled={busy}>
              保存自动回复设置
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
