/**
 * Click-to-quote delivery into DSH's active session composer:
 * 1. Inserts structured Gmail reference chips (`insertReference`) with chip-safe
 *    offset folding (`foldClipboardOffset` / `appendOffset`) matching DSH's
 *    detect/clipboard dual projection.
 * 2. For attachments, downloads the attachment bytes from Host, constructs a
 *    browser `File`, attaches it via `conversation.createDrafts` +
 *    `input.addAttachments`, and inserts its structured reference chip.
 * 3. Gracefully falls back to clipboard text copy when the composer is
 *    unavailable, locked, or read-only.
 */
import { formatGmailRef, type GmailAttachmentRefInput, type GmailRefInput } from '../shared/ref-format.ts'
import type {
  DraftOccurrence,
  DshClientContext,
  InputSnapshot,
  ReferenceInsertPayload,
} from './types.ts'

export interface QuoteDeliveryResult {
  readonly mode: 'inserted' | 'attached' | 'clipboard' | 'failed'
  readonly chipInserted: boolean
  readonly label: string
  readonly modelText: string
  readonly reason?: string
}

function leadFor(draft: string): string {
  if (draft.trim() === '') return ''
  return /\s$/.test(draft) ? '' : ' '
}

/**
 * Fold a clipboard-projection offset to DSH's detect-projection offset
 * (where every reference chip occupies a single U+FFFC placeholder).
 */
export function foldClipboardOffset(
  draft: string,
  occurrences: readonly DraftOccurrence[],
  offset: number,
): number {
  const target = Math.max(0, Math.min(offset, draft.length))
  let shrink = 0
  for (const occ of occurrences) {
    const end = occ.offset + occ.length
    if (target >= end) {
      shrink += occ.length - 1
      continue
    }
    if (target > occ.offset) {
      return occ.offset - shrink + 1
    }
    break
  }
  return target - shrink
}

/**
 * Compute the detect-projection offset at the end of the draft, accounting for
 * both existing reference chips and a claimed `/command` prefix chip.
 */
export function appendOffset(snapshot: InputSnapshot): number {
  const { draft, claim } = snapshot
  const occurrences = snapshot.occurrences ?? []
  const token = snapshot.phase === 'claimed' && claim !== undefined && draft.startsWith(claim.token.trimEnd())
    ? claim.token.trimEnd()
    : ''
  if (token === '') return foldClipboardOffset(draft, occurrences, draft.length)
  const rest = draft.slice(token.length)
  const offsetInRest = occurrences
    .filter(occ => occ.offset >= token.length)
    .map(occ => ({ offset: occ.offset - token.length, length: occ.length }))
  return 1 + foldClipboardOffset(rest, offsetInRest, rest.length)
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || navigator.clipboard?.writeText === undefined) {
      return false
    }
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

function isSessionWritable(ctx: DshClientContext, sessionId: string): { writable: boolean; ordinary: boolean } {
  const sessions = ctx.get('sessions')
  const binding = sessions?.binding?.(sessionId)
  const subagent = binding?.session?.getSnapshot()?.subagent ?? null
  const continuable = subagent?.address?.mode === 'continuable' && subagent.parentAvailable === true
  if (subagent !== null && !continuable) {
    return { writable: false, ordinary: false }
  }
  return { writable: true, ordinary: subagent === null }
}

function insertSingleChip(
  ctx: DshClientContext,
  sessionId: string,
  label: string,
  modelText: string,
): { ok: boolean; reason?: string } {
  const sessions = ctx.get('sessions')
  const actx = sessions?.scope?.(sessionId)
  const conversation = ctx.get('conversation')
  if (actx === undefined || conversation?.input === undefined) {
    return { ok: false, reason: 'conversation-unavailable' }
  }
  const { writable } = isSessionWritable(ctx, sessionId)
  if (!writable) {
    return { ok: false, reason: 'session-readonly' }
  }

  const input = conversation.input.for(actx)
  const snapshot = input.state.getSnapshot()
  if (snapshot.phase === 'adjudicating' || snapshot.phase === 'submitting' || snapshot.phase === 'sending') {
    return { ok: false, reason: 'composer-locked' }
  }

  if (input.insertReference !== undefined && snapshot.draftRev !== undefined) {
    let rev = snapshot.draftRev
    let start = appendOffset(snapshot)
    if (leadFor(snapshot.draft) !== '') {
      actx.emit?.('slash/input-insert-text', {
        text: ' ',
        span: { draftRev: rev, start, end: start },
      })
      const afterSpace = input.state.getSnapshot()
      if (afterSpace.draftRev !== undefined && afterSpace.draftRev !== rev) {
        rev = afterSpace.draftRev
        start += 1
      }
    }
    const before = rev
    const chip: ReferenceInsertPayload = {
      source: 'reference',
      ref: modelText,
      label,
      appearance: 'file',
      clipboardText: modelText,
    }
    try {
      const applied = input.insertReference(chip, { draftRev: rev, start, end: start })
      if (applied) {
        try { input.focus?.() } catch {}
        return { ok: true }
      }
    } catch {
      const now = input.state.getSnapshot().draftRev
      if (now !== undefined && now !== before) {
        try { input.focus?.() } catch {}
        return { ok: true }
      }
    }
  }

  // Fallback to plain-text append preserving existing chips.
  const latest = input.state.getSnapshot()
  const hasChips = (latest.occurrences?.length ?? 0) > 0 || latest.phase === 'claimed'
  if (hasChips) {
    if (latest.draftRev === undefined) return { ok: false, reason: 'missing-draft-rev' }
    const at = appendOffset(latest)
    actx.emit?.('slash/input-insert-text', {
      text: `${leadFor(latest.draft)}${modelText} `,
      span: { draftRev: latest.draftRev, start: at, end: at },
    })
    const changed = input.state.getSnapshot().draftRev !== latest.draftRev
    if (changed) {
      try { input.focus?.() } catch {}
      return { ok: true }
    }
    return { ok: false, reason: 'plain-insert-failed' }
  }

  if (input.setDraft !== undefined) {
    input.setDraft(`${latest.draft}${leadFor(latest.draft)}${modelText} `)
    try { input.focus?.() } catch {}
    return { ok: true }
  }

  return { ok: false, reason: 'composer-unsupported' }
}

/**
 * Insert a Gmail message/thread reference chip into the active session composer.
 */
export async function deliverGmailQuote(
  ctx: DshClientContext,
  sessionId: string,
  refInput: GmailRefInput,
  clipboardWriter: (text: string) => Promise<boolean> = copyTextToClipboard,
): Promise<QuoteDeliveryResult> {
  const { label, modelText } = formatGmailRef(refInput)
  try {
    const inserted = insertSingleChip(ctx, sessionId, label, modelText)
    if (inserted.ok) {
      return { mode: 'inserted', chipInserted: true, label, modelText }
    }
    const copied = await clipboardWriter(modelText)
    return {
      mode: copied ? 'clipboard' : 'failed',
      chipInserted: false,
      label,
      modelText,
      reason: inserted.reason,
    }
  } catch (err) {
    const copied = await clipboardWriter(modelText)
    return {
      mode: copied ? 'clipboard' : 'failed',
      chipInserted: false,
      label,
      modelText,
      reason: err instanceof Error ? err.message : 'insert-error',
    }
  }
}

/**
 * Batch insert multiple Gmail reference chips into the composer.
 */
export async function deliverBulkGmailQuotes(
  ctx: DshClientContext,
  sessionId: string,
  inputs: readonly GmailRefInput[],
  clipboardWriter: (text: string) => Promise<boolean> = copyTextToClipboard,
): Promise<{ insertedCount: number; total: number; fallbackClipboard: boolean }> {
  let insertedCount = 0
  const missedTexts: string[] = []
  for (const item of inputs) {
    const { label, modelText } = formatGmailRef(item)
    const res = insertSingleChip(ctx, sessionId, label, modelText)
    if (res.ok) insertedCount++
    else missedTexts.push(modelText)
  }
  if (insertedCount === 0 && missedTexts.length > 0) {
    const copied = await clipboardWriter(missedTexts.join('\n'))
    return { insertedCount: 0, total: inputs.length, fallbackClipboard: copied }
  }
  return { insertedCount, total: inputs.length, fallbackClipboard: false }
}

/**
 * Attach a downloaded Gmail attachment File to the active composer draft and
 * insert a structured attachment reference chip.
 */
export async function deliverGmailAttachmentQuote(
  ctx: DshClientContext,
  sessionId: string,
  refInput: GmailAttachmentRefInput,
  file: File,
  clipboardWriter: (text: string) => Promise<boolean> = copyTextToClipboard,
): Promise<QuoteDeliveryResult> {
  const { label, modelText } = formatGmailRef(refInput)
  try {
    const sessions = ctx.get('sessions')
    const actx = sessions?.scope?.(sessionId)
    const conversation = ctx.get('conversation')
    if (actx === undefined || conversation?.input === undefined || conversation.createDrafts === undefined) {
      return deliverGmailQuote(ctx, sessionId, refInput, clipboardWriter)
    }

    const { writable, ordinary } = isSessionWritable(ctx, sessionId)
    if (!writable) {
      const copied = await clipboardWriter(modelText)
      return { mode: copied ? 'clipboard' : 'failed', chipInserted: false, label, modelText, reason: 'session-readonly' }
    }

    const input = conversation.input.for(actx)
    const { phase } = input.state.getSnapshot()
    if (phase === 'adjudicating' || phase === 'submitting' || phase === 'sending') {
      const copied = await clipboardWriter(modelText)
      return { mode: copied ? 'clipboard' : 'failed', chipInserted: false, label, modelText, reason: 'composer-locked' }
    }

    let attached = false
    if (input.addAttachments !== undefined) {
      const drafts = conversation.createDrafts(sessionId, [file], ordinary)
      if (drafts.length > 0) {
        try {
          attached = input.addAttachments(drafts.map(d => d.id))
        } catch (err) {
          conversation.releaseDraftAttachments?.(drafts)
          throw err
        }
        if (!attached) {
          conversation.releaseDraftAttachments?.(drafts)
        }
      }
    }

    const chip = insertSingleChip(ctx, sessionId, label, modelText)
    if (attached) {
      return { mode: 'attached', chipInserted: chip.ok, label, modelText }
    }
    if (chip.ok) {
      return { mode: 'inserted', chipInserted: true, label, modelText, reason: 'attachment-not-accepted' }
    }
    const copied = await clipboardWriter(modelText)
    return {
      mode: copied ? 'clipboard' : 'failed',
      chipInserted: false,
      label,
      modelText,
      reason: chip.reason ?? 'attach-failed',
    }
  } catch (err) {
    const copied = await clipboardWriter(modelText)
    return {
      mode: copied ? 'clipboard' : 'failed',
      chipInserted: false,
      label,
      modelText,
      reason: err instanceof Error ? err.message : 'attach-error',
    }
  }
}
