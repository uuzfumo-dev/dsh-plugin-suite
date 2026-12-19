/**
 * Client-side DSH Cordis service type shapes (zero runtime imports from internal DSH packages).
 */
import type * as React from 'react'

export interface DraftOccurrence {
  readonly offset: number
  readonly length: number
}

export interface InputSnapshot {
  readonly draft: string
  readonly phase?: string
  readonly draftRev?: number
  readonly occurrences?: readonly DraftOccurrence[]
  readonly claim?: { readonly token: string }
}

export interface ReferenceInsertPayload {
  readonly source: string
  readonly ref: string
  readonly label: string
  readonly appearance?: 'file' | 'folder' | 'session' | 'skill' | 'command'
  readonly clipboardText: string
}

export interface SessionInputLike {
  readonly state: { getSnapshot(): InputSnapshot }
  insertReference?(ref: ReferenceInsertPayload, span: { draftRev: number; start: number; end: number }): boolean
  setDraft?(text: string): void
  focus?(): void
}

export interface SidebarRightTabDefinition {
  readonly id: string
  readonly kind: string
  readonly priority?: 'extension' | 'builtin' | 'fallback'
  readonly keepMounted?: boolean
  readonly title: (address: string) => string
  readonly guide?: readonly {
    readonly id: string
    readonly order: number
    readonly title: () => string
    readonly description?: () => string
    readonly icon?: React.ComponentType<{ size?: number; className?: string }>
  }[]
}

export interface SidebarRightTabsService {
  register(def: SidebarRightTabDefinition): () => void
}

export interface SidebarRightService {
  openTab?(kind: string, options?: { params?: Record<string, unknown>; revealIfOpened?: boolean }): void
  openTabIn?(sessionId: string, kind: string, options?: { params?: Record<string, unknown>; revealIfOpened?: boolean }): void
}

export interface LayoutServiceLike {
  selectPanel(panelId: string | null): void
  readonly panelInfo?: {
    getSnapshot(): { readonly activePanelId: string | null }
    subscribe(listener: () => void): () => void
  }
}

export interface UserTextTransformRule {
  readonly id: string
  readonly priority?: number
  readonly transform: (nodes: readonly any[]) => readonly any[]
}

export interface DshClientContext {
  readonly slots: {
    inject(slotName: string, callback: () => (() => void) | void): () => void
    register(options: Record<string, unknown>, component: React.ComponentType<any>): () => void
  }
  readonly locale?: {
    register?(ns: string, dicts: Record<string, Record<string, string>>): () => void
    bind?(ns: string): (key: string, params?: Record<string, string | number>) => string
    getLocale?(): string
  }
  readonly layout?: LayoutServiceLike
  readonly sidebarRightTabs?: SidebarRightTabsService
  readonly sidebarRight?: SidebarRightService
  readonly uiConversation?: {
    readonly userText?: {
      register(rule: UserTextTransformRule): () => void
    }
  }
  get(name: 'locale'): DshClientContext['locale']
  get(name: 'layout'): LayoutServiceLike | undefined
  get(name: 'sidebarRightTabs'): SidebarRightTabsService | undefined
  get(name: 'sidebarRight'): SidebarRightService | undefined
  get(name: 'uiConversation'): DshClientContext['uiConversation']
  get(name: 'sessions'): any
  get(name: 'conversation'): any
  get(name: string): any
  effect(callback: () => (() => void) | void, label?: string): void
  inject?(deps: readonly string[], callback: (scope: DshClientContext) => void): unknown
  on?(event: string, listener: (...args: any[]) => void): () => void
}
