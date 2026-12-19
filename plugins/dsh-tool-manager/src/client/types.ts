/**
 * Structural TypeScript definitions for DSH web client services used by `dsh-tool-manager`.
 */
import type * as React from 'react'
import type { LocalizedText } from '../shared/types.ts'

export interface DshLocaleService {
  register?(namespace: string, messages: Record<string, Record<string, string>>): () => void
  bind?(namespace: string): (key: string, params?: Record<string, string | number>) => string
  getLocale?(): string
  resolveText?(text: LocalizedText): string
}

export interface DshSlotsService {
  inject(slotName: string, factory: () => (() => void) | void): () => void
  register(
    options: Record<string, unknown>,
    component: React.ComponentType<any>,
  ): () => void
}

export interface InputTriggerCandidate {
  readonly name: string
  readonly label?: string
  readonly description?: string
  readonly icon?: 'file' | 'folder' | 'session' | React.ComponentType<{ size?: number }>
  readonly hint?: string
  readonly section?: string
  readonly value?: string
  readonly drill?: boolean
}

export interface CandidateRequest {
  readonly query: string
  readonly quoted?: boolean
  readonly position: 'leading' | 'inline'
  readonly drilled: boolean
  readonly signal: AbortSignal
}

export interface InputTriggerPick {
  readonly candidate: InputTriggerCandidate
  readonly session: { readonly sessionId: string }
  readonly position: 'leading' | 'inline'
  readonly via: 'menu' | 'space' | 'enter'
  readonly action: 'pick' | 'drill'
  readonly span: { readonly start: number; readonly end: number; readonly draftRev: number }
}

export interface ReferenceInsert {
  readonly source: string
  readonly ref: string
  readonly label: string
  readonly appearance?: 'session' | 'file' | 'folder'
  readonly clipboardText: string
}

export interface ReferenceCodec {
  clipboardText(ref: string): string
  serialize(ref: string, signal: AbortSignal): Promise<string>
}

export interface InputTriggerSource {
  readonly trigger: '/' | '@'
  readonly name: string
  readonly order?: number
  readonly showGroupTitle?: boolean
  candidates(
    session: { readonly sessionId: string },
    req: CandidateRequest,
  ): Promise<readonly InputTriggerCandidate[]>
  onPick(pick: InputTriggerPick):
    | { readonly insert: ReferenceInsert }
    | { readonly text: string; readonly continue?: boolean }
    | 'handled'
    | undefined
  openReference?(
    session: { readonly sessionId: string },
    reference: Pick<ReferenceInsert, 'ref' | 'appearance'>,
  ): boolean
  readonly codec?: ReferenceCodec
}

export interface DshInputTriggersService {
  registerSource(src: InputTriggerSource): () => void
}

export interface UserTextRuleLike<Data = unknown> {
  readonly id: string
  readonly order: number
  match(this: void, text: string, from: number): {
    readonly id: string
    readonly start: number
    readonly end: number
    readonly data: Data
  } | undefined
}

export interface DshUiConversationService {
  readonly userText?: {
    register(rule: UserTextRuleLike<any>): () => void
  }
}

export interface DshClientContext {
  readonly slots: DshSlotsService
  readonly inputTriggers?: DshInputTriggersService
  readonly uiConversation?: DshUiConversationService
  get(name: 'locale'): DshLocaleService | undefined
  get(name: 'inputTriggers'): DshInputTriggersService | undefined
  get(name: 'uiConversation'): DshUiConversationService | undefined
  get(name: string): any
  effect(callback: () => (() => void) | void, label?: string): void
  inject?(deps: readonly string[], callback: (scope: DshClientContext) => void): unknown
  on?(event: string, listener: (...args: any[]) => void): () => void
}
