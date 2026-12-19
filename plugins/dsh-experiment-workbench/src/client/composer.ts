/**
 * "引用到对话" (Quote field to DSH chat composer) delivery with graceful clipboard fallback (PRD Section 3.3).
 *
 * Reuses DSH v0.3.0-rc.2's chip-safe composer insertion (`insertReference` + detect-projection offset folding)
 * and falls back to clipboard copy + visible copyable text when no active writable session composer is available.
 */
import { formatExperimentFieldRef, type ExperimentFieldRefInput } from '../shared/ref-format.ts'
import type { DraftOccurrence, DshClientContext, InputSnapshot, ReferenceInsertPayload } from './types.ts'

export interface FieldQuoteResult {
  readonly mode: 'inserted' | 'clipboard' | 'fallback_text'
  readonly label: string
  readonly modelText: string
  readonly copyableText: string
  readonly reason?: string
}

function leadFor(draft: string): string {
  if (draft.trim() === '') return ''
  return /\s$/.test(draft) ? '' : ' '
}

function foldClipboardOffset(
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

function appendOffset(snapshot: InputSnapshot): number {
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

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through
  }
  return false
}

function resolveTargetSessionId(ctx: DshClientContext, preferredSessionId?: string | null): string | null {
  if (preferredSessionId) return preferredSessionId
  try {
    const sessions = ctx.get('sessions')
    const current = sessions?.current?.getSnapshot?.()
    if (typeof current === 'string' && current) return current
    if (typeof current?.sessionId === 'string' && current.sessionId) return current.sessionId
    if (typeof current?.id === 'string' && current.id) return current.id
  } catch {
    // ignore
  }
  return null
}

function tryInsertIntoComposer(
  ctx: DshClientContext,
  sessionId: string,
  label: string,
  modelText: string,
  promptSuffix?: string,
): { ok: boolean; reason?: string } {
  const sessions = ctx.get('sessions')
  const actx = sessions?.scope?.(sessionId)
  const conversation = ctx.get('conversation')
  if (!actx || !conversation?.input?.for) {
    return { ok: false, reason: 'conversation-unavailable' }
  }

  const input = conversation.input.for(actx)
  const snapshot: InputSnapshot = input.state.getSnapshot()
  if (snapshot.phase === 'adjudicating' || snapshot.phase === 'submitting' || snapshot.phase === 'sending') {
    return { ok: false, reason: 'composer-locked' }
  }

  const extraText = promptSuffix ? ` ${promptSuffix}` : ''

  if (input.insertReference && snapshot.draftRev !== undefined) {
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
        if (extraText) {
          const afterChip = input.state.getSnapshot()
          if (afterChip.draftRev !== undefined) {
            const at = appendOffset(afterChip)
            actx.emit?.('slash/input-insert-text', {
              text: extraText,
              span: { draftRev: afterChip.draftRev, start: at, end: at },
            })
          }
        }
        try { input.focus?.() } catch {}
        return { ok: true }
      }
    } catch {
      // fall through to setDraft
    }
  }

  if (input.setDraft) {
    const latest = input.state.getSnapshot()
    input.setDraft(`${latest.draft}${leadFor(latest.draft)}${modelText}${extraText} `)
    try { input.focus?.() } catch {}
    return { ok: true }
  }

  return { ok: false, reason: 'composer-unsupported' }
}

export async function quoteFieldToConversation(
  ctx: DshClientContext,
  refInput: ExperimentFieldRefInput,
  options?: { readonly sessionId?: string | null; readonly promptSuffix?: string },
): Promise<FieldQuoteResult> {
  const { label, modelText, copyableText } = formatExperimentFieldRef(refInput)
  const fullText = options?.promptSuffix ? `${modelText} ${options.promptSuffix}` : modelText
  const targetSessionId = resolveTargetSessionId(ctx, options?.sessionId)

  if (targetSessionId) {
    try {
      const res = tryInsertIntoComposer(ctx, targetSessionId, label, modelText, options?.promptSuffix)
      if (res.ok) {
        return { mode: 'inserted', label, modelText: fullText, copyableText }
      }
    } catch {
      // fall through
    }
  }

  const copied = await copyToClipboard(fullText)
  return {
    mode: copied ? 'clipboard' : 'fallback_text',
    label,
    modelText: fullText,
    copyableText: fullText,
    reason: targetSessionId ? 'composer-unavailable' : 'no-active-session',
  }
}
