/**
 * Pure `uiConversation.userText` rule matching sent `[gmail:...]` references
 * so they render as interactive chips in chat bubbles instead of raw text.
 */
import { findNextGmailRef, type ParsedGmailRef } from '../shared/ref-format.ts'

export const GMAIL_USER_TEXT_ID = 'dsh-gmail-ref'

export interface GmailUserTextNode {
  readonly id: typeof GMAIL_USER_TEXT_ID
  readonly start: number
  readonly end: number
  readonly data: ParsedGmailRef
}

export interface GmailUserTextRule {
  readonly id: typeof GMAIL_USER_TEXT_ID
  readonly order: number
  match(this: void, text: string, from: number): GmailUserTextNode | undefined
}

export const gmailReferenceRule: GmailUserTextRule = {
  id: GMAIL_USER_TEXT_ID,
  order: 24,
  match(text, from) {
    const found = findNextGmailRef(text, from)
    if (!found) return undefined
    return {
      id: GMAIL_USER_TEXT_ID,
      start: found.start,
      end: found.end,
      data: found.data,
    }
  },
}
