/**
 * Typed browser client for `/api/dsh-gmail` owner-only Host endpoints.
 */
import type {
  GmailAccountSummary,
  GmailComposePayload,
  GmailDraftDetail,
  GmailDraftSummary,
  GmailFilter,
  GmailLabel,
  GmailMessageDetail,
  GmailPermissionStatus,
  GmailScopeMode,
  GmailSendAs,
  GmailSettingsState,
  GmailThreadDetail,
  GmailThreadSummary,
  GmailVacationSettings,
} from '../shared/types.ts'

export class GmailClientRpcError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function rpc<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/api/dsh-gmail', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { error: text }
    }
  }
  if (!res.ok) {
    throw new GmailClientRpcError(
      res.status,
      typeof parsed.error === 'string' ? parsed.error : `HTTP ${res.status}`,
    )
  }
  return parsed as T
}

export const gmailApi = {
  getSettings(signal?: AbortSignal) {
    return rpc<GmailSettingsState>({ action: 'settings.get' }, signal)
  },
  saveSettings(patch: {
    clientId?: string
    clientSecret?: string
    proxyUrl?: string
    scopeMode?: GmailScopeMode
    defaultMaxBodyChars?: number
  }) {
    return rpc<GmailSettingsState>({ action: 'settings.save', ...patch })
  },
  importCredentials(credentialsJson: string) {
    return rpc<GmailSettingsState>({ action: 'settings.importCredentials', credentialsJson })
  },
  startOAuth(options?: { scopeMode?: GmailScopeMode; useWebServerCallback?: boolean }) {
    return rpc<{
      state: string
      authUrl: string
      redirectUri: string
      expiresAt: number
      mode: 'loopback' | 'webserver'
      stateSnapshot: GmailSettingsState
    }>({ action: 'oauth.start', ...options })
  },
  completeOAuth(input: { codeOrUrl?: string; code?: string; state?: string }) {
    return rpc<{ account: GmailAccountSummary; stateSnapshot: GmailSettingsState }>({
      action: 'oauth.complete',
      ...input,
    })
  },
  cancelOAuth() {
    return rpc<GmailSettingsState>({ action: 'oauth.cancel' })
  },
  setDefaultAccount(email: string) {
    return rpc<GmailSettingsState>({ action: 'accounts.setDefault', email })
  },
  removeAccount(email: string) {
    return rpc<GmailSettingsState>({ action: 'accounts.remove', email })
  },
  testAccount(account?: string) {
    return rpc<{
      ok: boolean
      account?: string
      messagesTotal?: number
      threadsTotal?: number
      proxyUsed: string
      error?: string
    }>({ action: 'accounts.test', account })
  },
  getSessionPermission(sessionId: string, signal?: AbortSignal) {
    return rpc<{ permission: GmailPermissionStatus }>({ action: 'session.permission', sessionId }, signal)
  },
  listLabels(account?: string, includeCounts = true, signal?: AbortSignal) {
    return rpc<{ account: string; labels: GmailLabel[] }>(
      { action: 'labels.list', account, includeCounts },
      signal,
    )
  },
  createLabel(params: { account?: string; name: string; textColor?: string; backgroundColor?: string }) {
    return rpc<{ account: string; label: GmailLabel }>({ action: 'labels.create', ...params })
  },
  updateLabel(params: { account?: string; labelId: string; name?: string; textColor?: string; backgroundColor?: string }) {
    return rpc<{ account: string; label: GmailLabel }>({ action: 'labels.update', ...params })
  },
  deleteLabel(params: { account?: string; labelId: string }) {
    return rpc<{ account: string }>({ action: 'labels.delete', ...params })
  },
  searchThreads(params: {
    account?: string
    q?: string
    labelIds?: readonly string[]
    includeSpamTrash?: boolean
    maxResults?: number
    pageToken?: string
  }, signal?: AbortSignal) {
    return rpc<{
      account: string
      threads: GmailThreadSummary[]
      nextPageToken?: string
      resultSizeEstimate: number
    }>({ action: 'threads.search', ...params }, signal)
  },
  getThread(params: { account?: string; threadId: string }, signal?: AbortSignal) {
    return rpc<{ account: string; thread: GmailThreadDetail }>({ action: 'threads.get', ...params }, signal)
  },
  getMessage(params: { account?: string; messageId: string }, signal?: AbortSignal) {
    return rpc<{ account: string; message: GmailMessageDetail }>({ action: 'messages.get', ...params }, signal)
  },
  modifyMessages(params: {
    account?: string
    messageIds?: readonly string[]
    threadIds?: readonly string[]
    addLabelIds?: readonly string[]
    removeLabelIds?: readonly string[]
  }) {
    return rpc<{ account: string; modifiedCount: number }>({ action: 'messages.modify', ...params })
  },
  trashMessages(params: {
    account?: string
    untrash?: boolean
    messageIds?: readonly string[]
    threadIds?: readonly string[]
  }) {
    return rpc<{ account: string; affectedCount: number }>({ action: 'messages.trash', ...params })
  },
  sendMessage(payload: GmailComposePayload) {
    return rpc<{ account: string; id: string; threadId: string }>({ action: 'messages.send', ...payload })
  },
  replyMessage(params: {
    account?: string
    messageId: string
    replyAll?: boolean
    textBody?: string
    htmlBody?: string
    cc?: string
    bcc?: string
    fromAlias?: string
    attachments?: GmailComposePayload['attachments']
  }) {
    return rpc<{ account: string; id: string; threadId: string }>({ action: 'messages.reply', ...params })
  },
  forwardMessage(params: {
    account?: string
    messageId: string
    to: string
    cc?: string
    bcc?: string
    note?: string
    includeOriginalAttachments?: boolean
    fromAlias?: string
    attachments?: GmailComposePayload['attachments']
  }) {
    return rpc<{ account: string; id: string; threadId: string }>({ action: 'messages.forward', ...params })
  },
  listDrafts(params: { account?: string; q?: string; maxResults?: number; pageToken?: string }, signal?: AbortSignal) {
    return rpc<{ account: string; drafts: GmailDraftSummary[]; nextPageToken?: string; resultSizeEstimate: number }>(
      { action: 'drafts.list', ...params },
      signal,
    )
  },
  getDraft(params: { account?: string; draftId: string }, signal?: AbortSignal) {
    return rpc<{ account: string; draft: GmailDraftDetail }>({ action: 'drafts.get', ...params }, signal)
  },
  createDraft(payload: GmailComposePayload) {
    return rpc<{ account: string; id: string; messageId: string; threadId?: string }>({ action: 'drafts.create', ...payload })
  },
  updateDraft(params: GmailComposePayload & { draftId: string }) {
    return rpc<{ account: string; id: string; messageId: string; threadId?: string }>({ action: 'drafts.update', ...params })
  },
  sendDraft(params: { account?: string; draftId: string }) {
    return rpc<{ account: string; id: string; threadId: string }>({ action: 'drafts.send', ...params })
  },
  deleteDraft(params: { account?: string; draftId: string }) {
    return rpc<{ account: string }>({ action: 'drafts.delete', ...params })
  },
  getMailboxSettings(account?: string, signal?: AbortSignal) {
    return rpc<{
      account: string
      data: {
        filters?: GmailFilter[]
        sendAs?: GmailSendAs[]
        vacation?: GmailVacationSettings
      }
    }>({ action: 'mailbox.settings', account }, signal)
  },
  createFilter(params: {
    account?: string
    criteria: Record<string, unknown>
    filterAction: Record<string, unknown>
  }) {
    return rpc<{ account: string; filter: GmailFilter }>({ action: 'filters.create', ...params })
  },
  deleteFilter(params: { account?: string; filterId: string }) {
    return rpc<{ account: string }>({ action: 'filters.delete', ...params })
  },
  updateVacation(params: { account?: string; vacation: GmailVacationSettings }) {
    return rpc<{ account: string; vacation: GmailVacationSettings }>({ action: 'vacation.update', ...params })
  },
  fetchAttachmentBase64(params: { account?: string; messageId: string; attachmentId: string }) {
    return rpc<{ account: string; size: number; contentBase64: string }>({ action: 'attachments.fetch', ...params })
  },
  attachmentDownloadUrl(params: {
    account?: string
    messageId: string
    attachmentId: string
    filename: string
    mimeType: string
  }): string {
    const q = new URLSearchParams({
      messageId: params.messageId,
      attachmentId: params.attachmentId,
      filename: params.filename,
      mimeType: params.mimeType,
    })
    if (params.account) q.set('account', params.account)
    return `/api/dsh-gmail/attachment?${q.toString()}`
  },
}
