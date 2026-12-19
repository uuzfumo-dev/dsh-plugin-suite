/**
 * Structural TypeScript interfaces for the DSH client services consumed by
 * `dsh-pdf-snip`. Kept dependency-free so the plugin compiles standalone
 * without pulling DSH workspace packages at runtime.
 */

export interface SlotRegistration {
  readonly name: string
  readonly id?: string
  readonly key?: string
  readonly order?: number
  readonly priority?: number
  readonly locale?: string
  readonly inject?: (sessionId: string, actions?: unknown) => Record<string, unknown>
}

export interface SlotsService {
  inject(slotName: string, factory: () => () => void): () => void
  register(definition: SlotRegistration, component: unknown): () => void
}

export interface SessionSubagentState {
  readonly address?: { readonly mode?: string }
  readonly parentAvailable?: boolean
}

export interface SessionSnapshot {
  readonly subagent?: SessionSubagentState | null
}

export interface SessionBinding {
  readonly session?: {
    getSnapshot(): SessionSnapshot
  }
}

export interface SessionsListSnapshot {
  readonly byId?: Readonly<Record<string, { readonly cwd?: string } | undefined>>
}

export interface SessionsService {
  scope?(sessionId: string): SessionContext | undefined
  binding?(sessionId: string): SessionBinding | undefined
  readonly list?: {
    getSnapshot(): SessionsListSnapshot
  }
}

export interface SessionContext {
  emit?(eventName: string, payload: unknown): void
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

export interface WorkspaceItem {
  readonly path: string
  readonly sessionIds: readonly string[]
}

export interface WorkspacesListSnapshot {
  readonly phase?: string
  readonly state?: string
  readonly items?: readonly WorkspaceItem[]
}

export interface WorkspacesService {
  readonly list?: {
    getSnapshot(): WorkspacesListSnapshot
  }
}

export interface LocaleService {
  readonly current?: {
    getSnapshot?(): string
  }
}

export interface UiConversationService {
  readonly userText?: {
    register(rule: unknown): () => void
  }
}

export interface SidebarRightService {
  openResource?(address: string): void
}

export interface DshClientContext {
  readonly slots: SlotsService
  readonly sessions: SessionsService
  readonly uiConversation?: UiConversationService
  effect(callback: () => (() => void) | void, label?: string): void
  get(name: 'conversation'): ConversationService | undefined
  get(name: 'uiConversation'): UiConversationService | undefined
  get(name: 'sidebarRight'): SidebarRightService | undefined
  get(name: 'workspaces'): WorkspacesService | undefined
  get(name: 'locale'): LocaleService | undefined
  get(name: string): unknown
}

export interface DocumentActionSlotProps {
  readonly sessionId: string
  readonly absolutePath: string
  readonly ctx: DshClientContext
}
