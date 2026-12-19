import * as React from 'react'
import { ReferenceChip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ParsedGmailRef } from '../shared/ref-format.ts'

export interface GmailRefChipProps {
  readonly node: { readonly data: ParsedGmailRef }
  readonly raw: string
  readonly interactive?: boolean
  readonly openGmailRef: (ref: ParsedGmailRef) => void
}

/**
 * Clickable sent-message chip rendered via `conversation.user.text.node` (key: `dsh-gmail-ref`).
 * Clicking jumps straight to the corresponding account/thread/message in the right-sidebar Gmail tab.
 */
export function GmailRefChip({
  node,
  raw,
  interactive,
  openGmailRef,
}: GmailRefChipProps): React.ReactNode {
  const ref = node.data
  return (
    <ReferenceChip
      appearance="file"
      label={ref.label}
      title={raw}
      {...(interactive ? { onActivate: () => openGmailRef(ref) } : {})}
    />
  )
}
