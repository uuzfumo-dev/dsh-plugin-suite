/**
 * Shared types between Host (Cordis plugin) and Web Client (React 19).
 */

export type GmailScopeMode = 'full' | 'modify'

export type GmailAccessLevel = 'read' | 'write' | 'destructive'

export type GmailEffectivePermissionMode = 'full' | 'auto' | 'read-only'

export interface GmailPermissionStatus {
  readonly preset: string
  readonly sandboxMode: string
  readonly approvalPolicy: string
  readonly effectiveMode: GmailEffectivePermissionMode
  readonly canRead: boolean
  readonly canWrite: boolean
  readonly requiresApprovalForWrite: boolean
}

export interface GmailAccountSummary {
  readonly email: string
  readonly displayName?: string
  readonly isDefault: boolean
  readonly scopeMode: GmailScopeMode
  readonly scopes: readonly string[]
  readonly status: 'connected' | 'expired' | 'error'
  readonly expiresAt: number
  readonly addedAt: number
  readonly lastUsedAt?: number
  readonly lastError?: string
}

export interface GmailSettingsState {
  readonly hasClientId: boolean
  readonly hasClientSecret: boolean
  readonly clientIdPreview: string
  readonly proxyUrl: string
  readonly envProxyDetected: string
  readonly scopeMode: GmailScopeMode
  readonly defaultMaxBodyChars: number
  readonly defaultAccount: string | null
  readonly accounts: readonly GmailAccountSummary[]
  readonly pendingAuth: {
    readonly state: string
    readonly authUrl: string
    readonly redirectUri: string
    readonly expiresAt: number
    readonly mode: 'loopback' | 'webserver'
  } | null
}

export interface GmailAddress {
  readonly name?: string
  readonly email: string
  readonly raw: string
}

export interface GmailAttachmentMeta {
  readonly attachmentId: string
  readonly filename: string
  readonly mimeType: string
  readonly size: number
  readonly contentId?: string
  readonly isInline?: boolean
}

export interface GmailMessageHeaderMap {
  readonly from?: string
  readonly to?: string
  readonly cc?: string
  readonly bcc?: string
  readonly subject?: string
  readonly date?: string
  readonly messageId?: string
  readonly inReplyTo?: string
  readonly references?: string
  readonly replyTo?: string
  readonly listUnsubscribe?: string
}

export interface GmailMessageSummary {
  readonly id: string
  readonly threadId: string
  readonly labelIds: readonly string[]
  readonly snippet: string
  readonly internalDate: number
  readonly sizeEstimate?: number
  readonly isUnread: boolean
  readonly isStarred: boolean
  readonly hasAttachments: boolean
  readonly from: string
  readonly to: string
  readonly subject: string
  readonly date: string
}

export interface GmailMessageDetail extends GmailMessageSummary {
  readonly headers: GmailMessageHeaderMap
  readonly textBody: string
  readonly htmlBody: string
  readonly renderedText: string
  readonly truncated: boolean
  readonly totalBodyChars: number
  readonly bodyOffset: number
  readonly attachments: readonly GmailAttachmentMeta[]
  readonly raw?: string
}

export interface GmailThreadSummary {
  readonly id: string
  readonly snippet: string
  readonly historyId?: string
  readonly messageCount: number
  readonly isUnread: boolean
  readonly isStarred: boolean
  readonly hasAttachments: boolean
  readonly labelIds: readonly string[]
  readonly subject: string
  readonly participants: readonly string[]
  readonly lastDate: string
  readonly lastInternalDate: number
}

export interface GmailThreadDetail {
  readonly id: string
  readonly historyId?: string
  readonly subject: string
  readonly labelIds: readonly string[]
  readonly messageCount: number
  readonly messages: readonly GmailMessageDetail[]
}

export interface GmailLabel {
  readonly id: string
  readonly name: string
  readonly type: 'system' | 'user'
  readonly messageListVisibility?: 'show' | 'hide'
  readonly labelListVisibility?: 'labelShow' | 'labelShowIfUnread' | 'labelHide'
  readonly messagesTotal?: number
  readonly messagesUnread?: number
  readonly threadsTotal?: number
  readonly threadsUnread?: number
  readonly color?: {
    readonly textColor?: string
    readonly backgroundColor?: string
  }
}

export interface GmailDraftSummary {
  readonly id: string
  readonly messageId: string
  readonly threadId?: string
  readonly subject: string
  readonly to: string
  readonly snippet: string
  readonly internalDate: number
}

export interface GmailDraftDetail {
  readonly id: string
  readonly message: GmailMessageDetail
}

export interface GmailFilter {
  readonly id: string
  readonly criteria?: {
    readonly from?: string
    readonly to?: string
    readonly subject?: string
    readonly query?: string
    readonly negatedQuery?: string
    readonly hasAttachment?: boolean
    readonly excludeChats?: boolean
    readonly size?: number
    readonly sizeComparison?: 'larger' | 'smaller'
  }
  readonly action?: {
    readonly addLabelIds?: readonly string[]
    readonly removeLabelIds?: readonly string[]
    readonly forward?: string
  }
}

export interface GmailSendAs {
  readonly sendAsEmail: string
  readonly displayName?: string
  readonly replyToAddress?: string
  readonly signature?: string
  readonly isPrimary?: boolean
  readonly isDefault?: boolean
  readonly treatAsAlias?: boolean
  readonly verificationStatus?: string
}

export interface GmailVacationSettings {
  readonly enableAutoReply: boolean
  readonly responseSubject?: string
  readonly responseBodyPlainText?: string
  readonly responseBodyHtml?: string
  readonly restrictToContacts?: boolean
  readonly restrictToDomain?: boolean
  readonly startTime?: string
  readonly endTime?: string
}

export interface GmailProfile {
  readonly emailAddress: string
  readonly messagesTotal: number
  readonly threadsTotal: number
  readonly historyId: string
}

export interface GmailTabParams {
  readonly account?: string
  readonly threadId?: string
  readonly messageId?: string
  readonly query?: string
}

export interface GmailComposePayload {
  readonly account?: string
  readonly to: string
  readonly cc?: string
  readonly bcc?: string
  readonly subject: string
  readonly textBody?: string
  readonly htmlBody?: string
  readonly fromAlias?: string
  readonly threadId?: string
  readonly inReplyTo?: string
  readonly references?: string
  readonly attachments?: readonly {
    readonly filename: string
    readonly mimeType: string
    readonly contentBase64: string
  }[]
}
