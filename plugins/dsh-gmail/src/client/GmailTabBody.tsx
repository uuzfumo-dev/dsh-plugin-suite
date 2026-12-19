import * as React from 'react'
import { createTranslator } from '../shared/locale.ts'
import type {
  GmailAccountSummary,
  GmailAttachmentMeta,
  GmailDraftSummary,
  GmailLabel,
  GmailMessageDetail,
  GmailPermissionStatus,
  GmailThreadDetail,
  GmailThreadSummary,
} from '../shared/types.ts'
import { gmailApi } from './api.ts'
import {
  deliverBulkGmailQuotes,
  deliverGmailAttachmentQuote,
  deliverGmailQuote,
} from './composer.ts'
import { AccountBar } from './components/AccountBar.tsx'
import { ComposeModal, type ComposeInitialState } from './components/ComposeModal.tsx'
import { ManageDrawer } from './components/ManageDrawer.tsx'
import {
  SearchAndLabels,
  type GmailMailboxView,
  type QuickFilterFlags,
} from './components/SearchAndLabels.tsx'
import { ThreadDetail } from './components/ThreadDetail.tsx'
import { ThreadList } from './components/ThreadList.tsx'
import type { DshClientContext, UseSidebarRightTabInfo } from './types.ts'

export interface GmailTabBodyProps {
  readonly ctx: DshClientContext
  readonly sessionId: string
  readonly useTabInfo: UseSidebarRightTabInfo
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const buf = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function buildEffectiveQuery(rawQuery: string, view: GmailMailboxView, filters: QuickFilterFlags): {
  q?: string
  labelIds?: string[]
  includeSpamTrash?: boolean
} {
  const tokens: string[] = []
  const trimmed = rawQuery.trim()
  if (trimmed) tokens.push(trimmed)
  if (filters.unread) tokens.push('is:unread')
  if (filters.hasAttachment) tokens.push('has:attachment')
  if (filters.starred) tokens.push('is:starred')
  if (filters.last7d) tokens.push('newer_than:7d')

  let labelIds: string[] | undefined
  let includeSpamTrash = false

  switch (view) {
    case 'INBOX': labelIds = ['INBOX']; break
    case 'UNREAD': labelIds = ['UNREAD']; break
    case 'STARRED': labelIds = ['STARRED']; break
    case 'SENT': labelIds = ['SENT']; break
    case 'TRASH': labelIds = ['TRASH']; includeSpamTrash = true; break
    case 'SPAM': labelIds = ['SPAM']; includeSpamTrash = true; break
    case 'ALL': break
    case 'DRAFTS': break
    default:
      if (view.startsWith('LABEL:')) {
        labelIds = [view.slice(6)]
      }
  }

  return {
    q: tokens.length > 0 ? tokens.join(' ') : undefined,
    labelIds,
    includeSpamTrash,
  }
}

export function GmailTabBody({ ctx, sessionId, useTabInfo }: GmailTabBodyProps) {
  const { tab } = useTabInfo()
  const lang = ctx.get('locale')?.current?.getSnapshot?.()
  const t = React.useMemo(() => createTranslator(lang), [lang])

  const [accounts, setAccounts] = React.useState<GmailAccountSummary[]>([])
  const [activeAccount, setActiveAccount] = React.useState<string>('')
  const [permission, setPermission] = React.useState<GmailPermissionStatus | null>(null)
  const [labels, setLabels] = React.useState<GmailLabel[]>([])
  const [activeView, setActiveView] = React.useState<GmailMailboxView>('INBOX')
  const [query, setQuery] = React.useState('')
  const [filters, setFilters] = React.useState<QuickFilterFlags>({
    unread: false,
    hasAttachment: false,
    starred: false,
    last7d: false,
  })
  const [threads, setThreads] = React.useState<GmailThreadSummary[]>([])
  const [drafts, setDrafts] = React.useState<GmailDraftSummary[]>([])
  const [nextPageToken, setNextPageToken] = React.useState<string | undefined>()
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set())
  const [openThread, setOpenThread] = React.useState<GmailThreadDetail | null>(null)
  const [focusMessageId, setFocusMessageId] = React.useState<string | undefined>()
  const [composeState, setComposeState] = React.useState<ComposeInitialState | null>(null)
  const [showManage, setShowManage] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [toast, setToast] = React.useState<{ text: string; isError?: boolean } | null>(null)

  const toastTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showToast = React.useCallback((text: string, isError = false) => {
    setToast({ text, isError })
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 3500)
  }, [])

  React.useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current)
  }, [])

  const loadPermission = React.useCallback(async () => {
    try {
      const res = await gmailApi.getSessionPermission(sessionId)
      setPermission(res.permission)
    } catch {
      // Non-fatal.
    }
  }, [sessionId])

  const loadAccounts = React.useCallback(async (): Promise<string> => {
    const settings = await gmailApi.getSettings()
    setAccounts([...settings.accounts])
    const resolved = activeAccount && settings.accounts.some(a => a.email === activeAccount)
      ? activeAccount
      : (settings.defaultAccount ?? settings.accounts[0]?.email ?? '')
    setActiveAccount(resolved)
    return resolved
  }, [activeAccount])

  const loadLabels = React.useCallback(async (account: string) => {
    if (!account) {
      setLabels([])
      return
    }
    try {
      const res = await gmailApi.listLabels(account, true)
      setLabels(res.labels)
    } catch {
      // Label count errors should not block mail list.
    }
  }, [])

  const loadList = React.useCallback(async (
    account: string,
    view: GmailMailboxView,
    qText: string,
    qFilters: QuickFilterFlags,
    pageToken?: string,
  ) => {
    if (!account) {
      setThreads([])
      setDrafts([])
      setNextPageToken(undefined)
      return
    }
    setLoading(true)
    try {
      if (view === 'DRAFTS') {
        const res = await gmailApi.listDrafts({ account, q: qText.trim() || undefined, pageToken })
        setDrafts(prev => (pageToken ? [...prev, ...res.drafts] : res.drafts))
        setNextPageToken(res.nextPageToken)
      } else {
        const effective = buildEffectiveQuery(qText, view, qFilters)
        const res = await gmailApi.searchThreads({
          account,
          q: effective.q,
          labelIds: effective.labelIds,
          includeSpamTrash: effective.includeSpamTrash,
          maxResults: 20,
          pageToken,
        })
        setThreads(prev => (pageToken ? [...prev, ...res.threads] : res.threads))
        setNextPageToken(res.nextPageToken)
      }
      if (!pageToken) setSelectedIds(new Set())
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    } finally {
      setLoading(false)
    }
  }, [showToast])

  const openThreadById = React.useCallback(async (account: string, threadId: string, messageId?: string) => {
    if (!account || !threadId) return
    setLoading(true)
    try {
      const res = await gmailApi.getThread({ account, threadId })
      setOpenThread(res.thread)
      setFocusMessageId(messageId)
      // Automatically mark unread thread as read on open (best-effort)
      if (res.thread.labelIds.includes('UNREAD')) {
        void gmailApi.modifyMessages({
          account,
          threadIds: [threadId],
          removeLabelIds: ['UNREAD'],
        }).then(() => {
          setThreads(prev => prev.map(th => (th.id === threadId ? { ...th, isUnread: false } : th)))
        }).catch(() => {})
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    } finally {
      setLoading(false)
    }
  }, [showToast])

  const refreshAll = React.useCallback(async () => {
    await loadPermission()
    const acct = await loadAccounts()
    if (!acct) return
    await Promise.all([
      loadLabels(acct),
      openThread
        ? openThreadById(acct, openThread.id, focusMessageId)
        : loadList(acct, activeView, query, filters),
    ])
  }, [loadPermission, loadAccounts, loadLabels, openThread, openThreadById, focusMessageId, loadList, activeView, query, filters])

  // Bind DSH right-sidebar native refresh command & shortcut.
  React.useEffect(() => {
    return tab.actions.bindCommands({ refresh: () => { void refreshAll() } })
  }, [tab.actions, refreshAll])

  // Initial load.
  const initializedRef = React.useRef(false)
  React.useEffect(() => {
    if (initializedRef.current) return
    initializedRef.current = true
    void (async () => {
      await loadPermission()
      const acct = await loadAccounts()
      if (acct) {
        await Promise.all([
          loadLabels(acct),
          loadList(acct, activeView, query, filters),
        ])
      }
    })()
  }, [loadPermission, loadAccounts, loadLabels, loadList, activeView, query, filters])

  // Keep Agent permission badge synchronized while visible.
  React.useEffect(() => {
    if (!tab.visible) return
    void loadPermission()
    const timer = setInterval(() => {
      void loadPermission()
    }, 4000)
    return () => clearInterval(timer)
  }, [tab.visible, loadPermission])

  // Handle jump-back navigation params from clicked chat chips (`sidebarRight.openTab('gmail', { params })`).
  const lastNavRevisionRef = React.useRef<number>(-1)
  React.useEffect(() => {
    const nav = tab.navigation
    if (!nav || nav.revision === lastNavRevisionRef.current) return
    lastNavRevisionRef.current = nav.revision
    const params = nav.params
    if (!params) return

    void (async () => {
      const targetAccount = params.account || activeAccount || (await loadAccounts())
      if (!targetAccount) return
      if (params.account && params.account !== activeAccount) {
        setActiveAccount(params.account)
        void loadLabels(params.account)
      }
      if (params.query) {
        setQuery(params.query)
        setOpenThread(null)
        await loadList(targetAccount, 'ALL', params.query, filters)
        return
      }
      if (params.threadId) {
        await openThreadById(targetAccount, params.threadId, params.messageId)
        return
      }
      if (params.messageId) {
        try {
          const msgRes = await gmailApi.getMessage({ account: targetAccount, messageId: params.messageId })
          await openThreadById(targetAccount, msgRes.message.threadId, msgRes.message.id)
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), true)
        }
      }
    })()
  }, [tab.navigation, activeAccount, loadAccounts, loadLabels, loadList, filters, openThreadById, showToast])

  function handleSelectAccount(email: string) {
    setActiveAccount(email)
    setOpenThread(null)
    setSelectedIds(new Set())
    void loadLabels(email)
    void loadList(email, activeView, query, filters)
  }

  function handleSelectView(view: GmailMailboxView) {
    setActiveView(view)
    setOpenThread(null)
    void loadList(activeAccount, view, query, filters)
  }

  function handleToggleFilter(key: keyof QuickFilterFlags) {
    const next = { ...filters, [key]: !filters[key] }
    setFilters(next)
    setOpenThread(null)
    void loadList(activeAccount, activeView, query, next)
  }

  async function handleQuoteThreadSummary(thread: GmailThreadSummary) {
    const res = await deliverGmailQuote(ctx, sessionId, {
      kind: 'thread',
      account: activeAccount,
      threadId: thread.id,
      count: thread.messageCount,
      subject: thread.subject,
      participants: thread.participants,
    })
    if (res.mode === 'inserted') showToast(t('status.quoted'))
    else if (res.mode === 'clipboard') showToast(t('status.copiedFallback'))
    else showToast(t('status.quoteFailed'), true)
  }

  async function handleQuoteThreadDetail(thread: GmailThreadDetail) {
    const participants = Array.from(new Set(thread.messages.map(m => m.from).filter(Boolean)))
    const res = await deliverGmailQuote(ctx, sessionId, {
      kind: 'thread',
      account: activeAccount,
      threadId: thread.id,
      count: thread.messageCount,
      subject: thread.subject,
      participants,
    })
    if (res.mode === 'inserted') showToast(t('status.quoted'))
    else if (res.mode === 'clipboard') showToast(t('status.copiedFallback'))
    else showToast(t('status.quoteFailed'), true)
  }

  async function handleQuoteMessage(msg: GmailMessageDetail) {
    const res = await deliverGmailQuote(ctx, sessionId, {
      kind: 'message',
      account: activeAccount,
      messageId: msg.id,
      threadId: msg.threadId,
      subject: msg.subject,
      from: msg.from,
      date: msg.date,
    })
    if (res.mode === 'inserted') showToast(t('status.quoted'))
    else if (res.mode === 'clipboard') showToast(t('status.copiedFallback'))
    else showToast(t('status.quoteFailed'), true)
  }

  async function handleQuoteAttachment(msg: GmailMessageDetail, att: GmailAttachmentMeta) {
    setLoading(true)
    try {
      const fetched = await gmailApi.fetchAttachmentBase64({
        account: activeAccount,
        messageId: msg.id,
        attachmentId: att.attachmentId,
      })
      const bytes = base64ToUint8Array(fetched.contentBase64)
      const file = new File([bytes], att.filename, { type: att.mimeType || 'application/octet-stream' })
      const res = await deliverGmailAttachmentQuote(
        ctx,
        sessionId,
        {
          kind: 'attachment',
          account: activeAccount,
          messageId: msg.id,
          threadId: msg.threadId,
          attachmentId: att.attachmentId,
          filename: att.filename,
          subject: msg.subject,
        },
        file,
      )
      if (res.mode === 'attached') showToast(`已附加附件并插入引用：${att.filename}`)
      else if (res.mode === 'inserted') showToast(t('status.quoted'))
      else if (res.mode === 'clipboard') showToast(t('status.copiedFallback'))
      else showToast(t('status.quoteFailed'), true)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    } finally {
      setLoading(false)
    }
  }

  async function handleBulkQuote() {
    const selected = threads.filter(th => selectedIds.has(th.id))
    if (selected.length === 0) return
    const res = await deliverBulkGmailQuotes(
      ctx,
      sessionId,
      selected.map(th => ({
        kind: 'thread' as const,
        account: activeAccount,
        threadId: th.id,
        count: th.messageCount,
        subject: th.subject,
        participants: th.participants,
      })),
    )
    if (res.insertedCount > 0) {
      showToast(`已插入 ${res.insertedCount} 条邮件会话引用`)
      setSelectedIds(new Set())
    } else if (res.fallbackClipboard) {
      showToast(t('status.copiedFallback'))
    } else {
      showToast(t('status.quoteFailed'), true)
    }
  }

  async function handleToggleRead(thread: GmailThreadSummary) {
    try {
      await gmailApi.modifyMessages({
        account: activeAccount,
        threadIds: [thread.id],
        addLabelIds: thread.isUnread ? undefined : ['UNREAD'],
        removeLabelIds: thread.isUnread ? ['UNREAD'] : undefined,
      })
      setThreads(prev => prev.map(th => (th.id === thread.id ? { ...th, isUnread: !th.isUnread } : th)))
      void loadLabels(activeAccount)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    }
  }

  async function handleToggleStar(thread: GmailThreadSummary) {
    try {
      await gmailApi.modifyMessages({
        account: activeAccount,
        threadIds: [thread.id],
        addLabelIds: thread.isStarred ? undefined : ['STARRED'],
        removeLabelIds: thread.isStarred ? ['STARRED'] : undefined,
      })
      setThreads(prev => prev.map(th => (th.id === thread.id ? { ...th, isStarred: !th.isStarred } : th)))
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    }
  }

  async function handleArchive(threadIds: readonly string[]) {
    try {
      await gmailApi.modifyMessages({
        account: activeAccount,
        threadIds,
        removeLabelIds: ['INBOX'],
      })
      setThreads(prev => prev.filter(th => !threadIds.includes(th.id)))
      setSelectedIds(new Set())
      if (openThread && threadIds.includes(openThread.id)) setOpenThread(null)
      void loadLabels(activeAccount)
      showToast('已归档 / Archived')
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    }
  }

  async function handleTrash(threadIds: readonly string[], untrash = false) {
    try {
      await gmailApi.trashMessages({ account: activeAccount, threadIds, untrash })
      setThreads(prev => prev.filter(th => !threadIds.includes(th.id)))
      setSelectedIds(new Set())
      if (openThread && threadIds.includes(openThread.id)) setOpenThread(null)
      void loadLabels(activeAccount)
      showToast(untrash ? '已从回收站恢复 / Restored' : '已移入回收站 / Moved to Trash')
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    }
  }

  async function handleBulkMarkRead() {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    try {
      await gmailApi.modifyMessages({ account: activeAccount, threadIds: ids, removeLabelIds: ['UNREAD'] })
      setThreads(prev => prev.map(th => (selectedIds.has(th.id) ? { ...th, isUnread: false } : th)))
      setSelectedIds(new Set())
      void loadLabels(activeAccount)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    }
  }

  async function handleOpenDraft(draftId: string) {
    setLoading(true)
    try {
      const res = await gmailApi.getDraft({ account: activeAccount, draftId })
      const msg = res.draft.message
      setComposeState({
        mode: 'draft',
        account: activeAccount,
        draftId: res.draft.id,
        to: msg.to,
        cc: msg.headers.cc,
        bcc: msg.headers.bcc,
        subject: msg.subject === '(No subject)' ? '' : msg.subject,
        textBody: msg.textBody || msg.renderedText,
      })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    } finally {
      setLoading(false)
    }
  }

  async function handleDeleteDraft(draftId: string) {
    try {
      await gmailApi.deleteDraft({ account: activeAccount, draftId })
      setDrafts(prev => prev.filter(d => d.id !== draftId))
      showToast('草稿已删除 / Draft deleted')
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true)
    }
  }

  function handleOpenSettings() {
    const settingsSvc = ctx.get('settings')
    if (settingsSvc?.open) {
      settingsSvc.open('dsh-gmail')
      return
    }
    showToast('请点击左侧/右上角「设置 → Gmail」进行账号与 OAuth 配置')
  }

  const inboxUnread = labels.find(l => l.id === 'INBOX')?.threadsUnread

  return (
    <div className="dsh-gmail-root">
      <AccountBar
        accounts={accounts}
        activeAccount={activeAccount}
        unreadTotal={inboxUnread}
        permission={permission}
        loading={loading}
        t={t}
        onSelectAccount={handleSelectAccount}
        onCompose={() => setComposeState({ mode: 'new', account: activeAccount })}
        onRefresh={() => { void refreshAll() }}
        onOpenManage={() => setShowManage(true)}
        onOpenSettings={handleOpenSettings}
      />

      {accounts.length === 0 ? (
        <div className="dsh-gmail-empty">
          <strong>{t('empty.noAccount')}</strong>
          <p style={{ margin: 0, maxWidth: 300, fontSize: 12.5 }}>{t('empty.noAccountHint')}</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="dsh-gmail-btn primary" onClick={handleOpenSettings}>
              {t('action.settings')}
            </button>
            <button type="button" className="dsh-gmail-btn" onClick={() => { void refreshAll() }}>
              {t('action.refresh')}
            </button>
          </div>
        </div>
      ) : openThread ? (
        <ThreadDetail
          account={activeAccount}
          thread={openThread}
          focusMessageId={focusMessageId}
          labels={labels}
          t={t}
          onBack={() => { setOpenThread(null); setFocusMessageId(undefined) }}
          onQuoteThread={th => { void handleQuoteThreadDetail(th) }}
          onQuoteMessage={m => { void handleQuoteMessage(m) }}
          onQuoteAttachment={(m, att) => { void handleQuoteAttachment(m, att) }}
          onReply={(m, replyAll) => setComposeState({
            mode: replyAll ? 'replyAll' : 'reply',
            account: activeAccount,
            replyMessage: m,
          })}
          onForward={m => setComposeState({
            mode: 'forward',
            account: activeAccount,
            replyMessage: m,
          })}
          onArchiveThread={() => { void handleArchive([openThread.id]) }}
          onTrashThread={untrash => { void handleTrash([openThread.id], untrash) }}
          onMarkThreadUnread={() => {
            void gmailApi.modifyMessages({
              account: activeAccount,
              threadIds: [openThread.id],
              addLabelIds: ['UNREAD'],
            }).then(() => {
              setOpenThread(null)
              void loadList(activeAccount, activeView, query, filters)
              void loadLabels(activeAccount)
            })
          }}
          onToggleLabel={(labelId, add) => {
            void gmailApi.modifyMessages({
              account: activeAccount,
              threadIds: [openThread.id],
              addLabelIds: add ? [labelId] : undefined,
              removeLabelIds: add ? undefined : [labelId],
            }).then(() => openThreadById(activeAccount, openThread.id, focusMessageId))
          }}
        />
      ) : (
        <>
          <SearchAndLabels
            query={query}
            filters={filters}
            activeView={activeView}
            labels={labels}
            t={t}
            onQueryChange={setQuery}
            onSubmitSearch={() => { void loadList(activeAccount, activeView, query, filters) }}
            onToggleFilter={handleToggleFilter}
            onSelectView={handleSelectView}
          />
          <ThreadList
            isDraftsView={activeView === 'DRAFTS'}
            isTrashView={activeView === 'TRASH'}
            threads={threads}
            drafts={drafts}
            selectedIds={selectedIds}
            hasMore={Boolean(nextPageToken)}
            loading={loading}
            t={t}
            onToggleSelect={id => {
              setSelectedIds(prev => {
                const next = new Set(prev)
                if (next.has(id)) next.delete(id)
                else next.add(id)
                return next
              })
            }}
            onClearSelection={() => setSelectedIds(new Set())}
            onOpenThread={tid => { void openThreadById(activeAccount, tid) }}
            onOpenDraft={did => { void handleOpenDraft(did) }}
            onDeleteDraft={did => { void handleDeleteDraft(did) }}
            onQuoteThread={th => { void handleQuoteThreadSummary(th) }}
            onBulkQuote={() => { void handleBulkQuote() }}
            onToggleRead={th => { void handleToggleRead(th) }}
            onToggleStar={th => { void handleToggleStar(th) }}
            onArchive={ids => { void handleArchive(ids) }}
            onTrash={(ids, untrash) => { void handleTrash(ids, untrash) }}
            onBulkMarkRead={() => { void handleBulkMarkRead() }}
            onLoadMore={() => { void loadList(activeAccount, activeView, query, filters, nextPageToken) }}
          />
        </>
      )}

      {composeState && (
        <ComposeModal
          initial={composeState}
          accounts={accounts}
          t={t}
          onClose={() => setComposeState(null)}
          onDone={msg => {
            setComposeState(null)
            showToast(msg)
            void refreshAll()
          }}
        />
      )}

      {showManage && activeAccount && (
        <ManageDrawer
          account={activeAccount}
          labels={labels}
          onClose={() => setShowManage(false)}
          onChanged={msg => {
            showToast(msg)
            void loadLabels(activeAccount)
          }}
        />
      )}

      {toast && (
        <div className={`dsh-gmail-toast ${toast.isError ? 'error' : ''}`} role="status">
          <span>{toast.text}</span>
          <button
            type="button"
            style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0 }}
            onClick={() => setToast(null)}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  )
}
