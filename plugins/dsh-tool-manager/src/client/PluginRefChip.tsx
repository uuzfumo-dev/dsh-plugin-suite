/**
 * Sent-message chip rendered via `conversation.user.text.node` (key: `dsh-tool-manager-plugin`, FR-4).
 */
import * as React from 'react'
import { PluginArtworkDefault, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ParsedPluginRef } from '../shared/ref-format.ts'

export interface PluginRefChipProps {
  readonly node: { readonly data: ParsedPluginRef }
  readonly raw: string
}

export function PluginRefChip({ node, raw }: PluginRefChipProps): React.ReactNode {
  const ref = node.data
  return (
    <span className="dsh-tm-msg-chip" title={raw}>
      <Tag tone="info">
        <span className="dsh-tm-msg-chip-content">
          <PluginArtworkDefault size={14} />
          <span>@{ref.displayName}</span>
        </span>
      </Tag>
    </span>
  )
}
