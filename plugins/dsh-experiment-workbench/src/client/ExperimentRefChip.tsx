import * as React from 'react'
import type { ParsedExperimentFieldRef } from '../shared/ref-format.ts'

export interface ExperimentRefChipProps {
  readonly node?: { readonly ref?: ParsedExperimentFieldRef }
  readonly openExperimentRef?: (ref: ParsedExperimentFieldRef) => void
}

export function ExperimentRefChip({ node, openExperimentRef }: ExperimentRefChipProps) {
  const ref = node?.ref
  if (!ref) return null
  const label = ref.summary
    ? `${ref.experimentId} v${ref.version} · ${ref.summary}`
    : `${ref.experimentId} v${ref.version}${ref.fieldPath ? ` (${ref.fieldPath})` : ''}`

  return (
    <button
      type="button"
      className="dsh-exp-btn dsh-exp-btn-sm"
      title={`点击跳转到实验工作台 ${ref.experimentId} v${ref.version} ${ref.fieldPath}`}
      onClick={() => openExperimentRef?.(ref)}
    >{label}</button>
  )
}
