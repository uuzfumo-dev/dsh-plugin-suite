import * as React from 'react'
import { ReferenceChip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PdfSnipReferenceData } from './user-text-rule.ts'

export interface PdfSnipReferenceNodeProps {
  readonly node: { readonly data: PdfSnipReferenceData }
  readonly raw: string
  readonly interactive?: boolean
  readonly sessionId: string
  readonly useContextMenu?: () => {
    readonly getTriggerProps?: (target?: () => unknown) => Record<string, unknown>
  }
  readonly openPdfPage: (path: string, page: number) => void
  readonly resolveFilePath: (path: string) => string
}

/**
 * Sent-message chip rendered via `conversation.user.text.node` (keyed by
 * `PDF_SNIP_USER_TEXT_ID`). Keeps PDF/Office page references displayed as
 * clickable native DSH chips after sending instead of turning into plain text.
 */
export function PdfSnipReferenceNode({
  node,
  raw,
  interactive,
  sessionId,
  useContextMenu,
  openPdfPage,
  resolveFilePath,
}: PdfSnipReferenceNodeProps): React.ReactNode {
  const { path, firstPage, label } = node.data
  const contextMenuProps = useContextMenu?.()?.getTriggerProps?.(
    interactive
      ? () => ({ kind: 'file', value: { sessionId, path: resolveFilePath(path) } })
      : undefined,
  )

  return (
    <ReferenceChip
      appearance="file"
      label={label}
      title={raw}
      contextMenuProps={contextMenuProps}
      {...(interactive ? { onActivate: () => { openPdfPage(path, firstPage) } } : {})}
    />
  )
}

/**
 * Best-effort scroll to `[data-pdf-page="<page>"]` once the target PDF preview
 * tab finishes mounting in the right sidebar.
 */
export function scrollToOpenedPdfPage(address: string, page: number, timeoutMs = 3500): void {
  if (typeof document === 'undefined' || !Number.isInteger(page) || page <= 0) return

  const findPage = (): HTMLElement | null => {
    const previews = document.querySelectorAll<HTMLElement>('[data-textpreview-url]')
    for (const preview of previews) {
      if (preview.getAttribute('data-textpreview-url') !== address) continue
      const pageEl = preview.querySelector<HTMLElement>(`[data-pdf-page="${page}"]`)
      if (pageEl !== null) return pageEl
    }
    return null
  }

  const immediate = findPage()
  if (immediate !== null) {
    immediate.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return
  }

  const deadline = Date.now() + timeoutMs
  const observer = new MutationObserver(() => {
    const found = findPage()
    if (found !== null) {
      observer.disconnect()
      clearTimeout(timer)
      found.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    if (Date.now() >= deadline) {
      observer.disconnect()
      clearTimeout(timer)
    }
  })

  const timer = setTimeout(() => {
    observer.disconnect()
  }, timeoutMs)

  observer.observe(document.body, { childList: true, subtree: true })
}
