/**
 * Structural TypeScript interfaces for DSH client services consumed by `dsh-gmail`.
 * Kept standalone so the plugin builds without bundling DSH internal packages.
 */
import type { ComponentType } from 'react'
import type { GmailTabParams } from '../shared/types.ts'

export interface SlotRegistration {
  readonly name: string
  readonly id?: string
  readonly key?: string
  readonly order?: number
  readonly priority?: number
  readonly locale?: string
  readonly label?: () => string
  readonly inject?: (sessionId: string, actions?: unknown) => Record<string, unknown>
}

export interface SlotsService {
  inject(slotName: string, factory: () => () => void): () => void
  register(definition: SlotRegistration, component: unknown): () => void
}

export interface SidebarRightGuideEntry {
  readonly id: string
  readonly order: number
  readonly title: () => string
  readonly description?: () => string
  readonly icon?: ComponentType<{ size?: number; className?: string }>
}

export interface SidebarRightTabDefinition {
  readonly id: string
  readonly kind: string
  readonly multiple?: boolean
  readonly keepMounted?: boolean
  readonly priority?: 'extension' | 'builtin' | 'fallback'
  readonly title: (address: string) => string
  readonly guide?: readonly SidebarRightGuideEntry[]
}

export interface SidebarRightTabsService {
  register(definition: SidebarRightTabDefinition): () => void
}

export interface SidebarRightService {
  openTab?(kind: string, options?: { readonly params?: GmailTabParams; readonly revealIfOpened?: boolean }): void
  openTabIn?(sessionId: string, kind: string, options?: { readonly params?: GmailTabParams; readonly revealIfOpened?: boolean }): void
}

export interface SidebarRightTabInfo {
  readonly tab: {
    readonly id: string
    readonly title: string
    readonly visible: boolean
    readonly navigation: {
      readonly address: string
      readonly params?: GmailTabParams
      readonly revision: number
    }
    readonly signal: AbortSignal
    readonly actions: {
      bindCommands(commands: { readonly refresh?: () => void }): () => void
      openTab?(kind: string, options?: { readonly params?: GmailTabParams }): void
      close(): void
    }
  }
}

export type UseSidebarRightTabInfo = () => SidebarRightTabInfo

export interface SessionSubagentState {
  readonly address?: { readonly mode?: string }
  readonly parentAvailable?: boolean
}

export interface SessionBinding {
  readonly session?: {
    getSnapshot(): { readonly subagent?: SessionSubagentState | null }
  }
}

export interface SessionContext {
  emit?(eventName: string, payload: unknown): void
}

export interface SessionsService {
  scope?(sessionId: string): SessionContext | undefined
  binding?(sessionId: string): SessionBinding | undefined
}

export interface DraftOccurrence {
  readonly offset: number
  readonly length: number
}

export interface InputSnapshot {
  readonly draft: string
  readonly draftRev?: number
  readonly occurrences?: readonly DraftOccurrence[]
  readonly phase?: 'plain' | 'adjudicating' | 'claimed' | 'submitting' | 'sending'
  readonly claim?: { readonly token: string }
}

export interface ReferenceInsertPayload {
  readonly source: string
  readonly ref: string
  readonly label: string
  readonly appearance?: 'file' | 'folder' | 'session'
  readonly clipboardText: string
}

export interface SessionInputFacade {
  readonly state: {
    getSnapshot(): InputSnapshot
  }
  insertReference?(
    ref: ReferenceInsertPayload,
    span: { readonly start: number; readonly end: number; readonly draftRev: number },
  ): boolean
  setDraft?(text: string): void
  addAttachments?(ids: readonly string[]): boolean
  focus?(): void
  notify?(level: 'info' | 'error', text: string): void
}

export interface DraftAttachmentHandle {
  readonly id: string
}

export interface ConversationService {
  readonly input?: {
    for(actx: SessionContext): SessionInputFacade
  }
  createDrafts?(
    sessionId: string,
    files: readonly File[],
    uploadImages: boolean,
  ): readonly DraftAttachmentHandle[]
  releaseDraftAttachments?(attachments: readonly DraftAttachmentHandle[]): void
}

export interface LocaleService {
  register?(namespace: string, messages: Record<string, Record<string, string>>): () => void
  bind?(namespace: string): (key: string) => string
  readonly current?: {
    getSnapshot?(): string
    subscribe?(listener: () => void): () => void
  }
}

export interface UiConversationService {
  readonly userText?: {
    register(rule: unknown): () => void
  }
}

export interface DshClientContext {
  readonly slots: SlotsService
  readonly sessions?: SessionsService
  readonly locale?: LocaleService
  readonly sidebarRight?: SidebarRightService
  readonly sidebarRightTabs?: SidebarRightTabsService
  readonly uiConversation?: UiConversationService
  effect(callback: () => (() => void) | void, label?: string): void
  inject?(deps: readonly string[], callback: (scope: any) => void): void
  get(name: 'conversation'): ConversationService | undefined
  get(name: 'uiConversation'): UiConversationService | undefined
  get(name: 'sidebarRight'): SidebarRightService | undefined
  get(name: 'sidebarRightTabs'): SidebarRightTabsService | undefined
  get(name: 'sessions'): SessionsService | undefined
  get(name: 'locale'): LocaleService | undefined
  get(name: 'settings'): { open?(sectionId?: string): void } | undefined
  get(name: string): unknown
}
