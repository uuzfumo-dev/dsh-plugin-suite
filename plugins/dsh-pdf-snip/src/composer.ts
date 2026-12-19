/**
 * Composer delivery for PDF region captures:
 * 1. Attach the cropped PNG to the active session's composer draft via DSH's
 *    `conversation.createDrafts` + `conversation.input.for(actx).addAttachments`.
 * 2. Insert a structured page-reference chip (`@file.pdf p.12`) via
 *    `input.insertReference` (with plain-text fallback and chip-safe offset
 *    folding matching DSH's detect/clipboard dual projection).
 * 3. Fall back to writing the PNG to the system clipboard when the composer is
 *    unavailable, locked, or read-only.
 */
import { baseNameOf } from './crop.ts'
import type {
  DraftOccurrence,
  DshClientContext,
  InputSnapshot,
  ReferenceInsertPayload,
} from './types.ts'

export interface DeliveryResult {
  readonly mode: 'attached' | 'clipboard' | 'failed'
  readonly chipInserted: boolean
  readonly label: string
  readonly reason?: string
}

/**
 * Compute a workspace-relative path (POSIX slashes) when `absolutePath` sits
 * strictly inside `root`, or `undefined` otherwise.
 */
export function workspaceRelativePath(root: string | undefined, absolutePath: string): string | undefined {
  if (root === undefined || root === '') return undefined
  const normRoot = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const normPath = absolutePath.replace(/\\/g, '/')
  if (normRoot === '' || normPath === normRoot) return undefined
  const prefix = `${normRoot}/`
  if (!normPath.startsWith(prefix)) return undefined
  const rel = normPath.slice(prefix.length).replace(/^\/+/, '')
  return rel === '' ? undefined : rel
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
 * both reference chips and a claimed `/command` prefix chip.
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

function resolveDisplayPath(ctx: DshClientContext, sessionId: string, absolutePath: string): string {
  try {
    const wsSnapshot = ctx.get('workspaces')?.list?.getSnapshot()
    const wsRoot = wsSnapshot?.phase === 'ready' && wsSnapshot.state === 'idle'
      ? wsSnapshot.items?.find(item => item.sessionIds.includes(sessionId))?.path
      : undefined
    const relFromWs = workspaceRelativePath(wsRoot, absolutePath)
    if (relFromWs !== undefined) return relFromWs

    const cwd = ctx.sessions.list?.getSnapshot()?.byId?.[sessionId]?.cwd
    const relFromCwd = workspaceRelativePath(cwd, absolutePath)
    if (relFromCwd !== undefined) return relFromCwd
  } catch {
    // Fall back to basename below.
  }
  return baseNameOf(absolutePath)
}

function insertPageChipOrText(
  ctx: DshClientContext,
  sessionId: string,
  label: string,
  modelText: string,
): boolean {
  try {
    const actx = ctx.sessions.scope?.(sessionId)
    const conversation = ctx.get('conversation')
    if (actx === undefined || conversation?.input === undefined) return false
    const input = conversation.input.for(actx)
    const snapshot = input.state.getSnapshot()
    if (snapshot.phase === 'adjudicating' || snapshot.phase === 'submitting' || snapshot.phase === 'sending') {
      return false
    }

    // Primary path: structured reference chip via DSH's built-in 'reference' codec.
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
        clipboardText: modelText,
      }
      try {
        const applied = input.insertReference(chip, { draftRev: rev, start, end: start })
        if (applied) return true
      } catch {
        const now = input.state.getSnapshot().draftRev
        if (now !== undefined && now !== before) return true
      }
    }

    // Fallback: plain-text append preserving existing chips when present.
    const latest = input.state.getSnapshot()
    const hasChips = (latest.occurrences?.length ?? 0) > 0 || latest.phase === 'claimed'
    if (hasChips) {
      if (latest.draftRev === undefined) return false
      const at = appendOffset(latest)
      actx.emit?.('slash/input-insert-text', {
        text: `${leadFor(latest.draft)}${modelText} `,
        span: { draftRev: latest.draftRev, start: at, end: at },
      })
      return input.state.getSnapshot().draftRev !== latest.draftRev
    }

    if (input.setDraft !== undefined) {
      input.setDraft(`${latest.draft}${leadFor(latest.draft)}${modelText} `)
      return true
    }
    return false
  } catch (error) {
    console.warn('[dsh-pdf-snip] page reference insert failed:', error)
    return false
  }
}

export async function copyPngToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || navigator.clipboard?.write === undefined || typeof ClipboardItem === 'undefined') {
      return false
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch (error) {
    console.warn('[dsh-pdf-snip] clipboard write failed:', error)
    return false
  }
}

/**
 * Attach the cropped PNG image to the session's composer and insert its page
 * reference chip. Falls back to copying the PNG to the clipboard when the
 * composer is unavailable, locked, or read-only.
 */
export async function deliverSnipToComposer(
  ctx: DshClientContext,
  sessionId: string,
  absolutePath: string,
  file: File,
  blob: Blob,
  pageTag: string,
  clipboardWriter: (blob: Blob) => Promise<boolean> = copyPngToClipboard,
): Promise<DeliveryResult> {
  const fileName = baseNameOf(absolutePath)
  const displayPath = resolveDisplayPath(ctx, sessionId, absolutePath)
  const label = `${fileName} ${pageTag}`
  const modelText = `[${displayPath} ${pageTag}]`

  const fallbackToClipboard = async (reason: string): Promise<DeliveryResult> => {
    const copied = await clipboardWriter(blob)
    if (copied) {
      return { mode: 'clipboard', chipInserted: false, label, reason }
    }
    return { mode: 'failed', chipInserted: false, label, reason }
  }

  try {
    const actx = ctx.sessions.scope?.(sessionId)
    const conversation = ctx.get('conversation')
    if (actx === undefined || conversation?.input === undefined || conversation.createDrafts === undefined) {
      return fallbackToClipboard('conversation-unavailable')
    }

    const binding = ctx.sessions.binding?.(sessionId)
    const subagent = binding?.session?.getSnapshot()?.subagent ?? null
    const continuable = subagent?.address?.mode === 'continuable' && subagent.parentAvailable === true
    if (subagent !== null && !continuable) {
      return fallbackToClipboard('session-readonly')
    }
    const ordinary = subagent === null

    const input = conversation.input.for(actx)
    if (input.addAttachments === undefined) {
      return fallbackToClipboard('attachments-unavailable')
    }

    const { phase } = input.state.getSnapshot()
    if (phase === 'adjudicating' || phase === 'submitting' || phase === 'sending') {
      return fallbackToClipboard('composer-locked')
    }

    const drafts = conversation.createDrafts(sessionId, [file], ordinary)
    if (drafts.length === 0) {
      return fallbackToClipboard('draft-create-failed')
    }

    let added = false
    try {
      added = input.addAttachments(drafts.map(d => d.id))
    } catch (error) {
      conversation.releaseDraftAttachments?.(drafts)
      throw error
    }

    if (!added) {
      conversation.releaseDraftAttachments?.(drafts)
      return fallbackToClipboard('composer-refused')
    }

    const chipInserted = insertPageChipOrText(ctx, sessionId, label, modelText)
    try {
      input.focus?.()
    } catch {
      // Focusing is best-effort.
    }
    return { mode: 'attached', chipInserted, label }
  } catch (error) {
    console.warn('[dsh-pdf-snip] attach failed, falling back to clipboard:', error)
    return fallbackToClipboard(error instanceof Error ? error.message : 'attach-error')
  }
}
