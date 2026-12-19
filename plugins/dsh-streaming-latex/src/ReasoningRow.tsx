import * as React from 'react'
import { memo, useMemo } from 'react'
import {
  DisclosureRow,
  IconThinkOutlineRegular,
  TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { reasoningText, type TranslateFn } from './helpers.ts'
import { StreamingMathMarkdown } from './StreamingMathMarkdown.tsx'

const THINK_ICON = <IconThinkOutlineRegular size={14} />

function firstLine(text: string): string {
  const newline = text.indexOf('\n')
  return newline === -1 ? text : text.slice(0, newline)
}

function latestCompletedParagraphFirstLine(text: string): string {
  let summary = ''
  let paragraphStart = 0
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g
  while (true) {
    const nextParagraph = separator.exec(text)
    const paragraphEnd = nextParagraph === null
      ? text.length
      : nextParagraph.index + nextParagraph[0].indexOf('\n')
    const newline = text.indexOf('\n', paragraphStart)
    if (newline !== -1 && newline <= paragraphEnd) {
      const candidate = text.slice(paragraphStart, newline).trim()
      if (candidate !== '') summary = candidate
    }
    if (nextParagraph === null) return summary
    paragraphStart = nextParagraph.index + nextParagraph[0].length
  }
}

export interface StreamingReasoningRowProps {
  text: string
  running: boolean
  textInteractionSource?: boolean
  labels: MarkdownLabels
  useDisclosure: () => { expanded: boolean; toggle: () => void }
  usePresentation: <T>(selector: (policy: { settledReasoningPreview?: boolean }) => T) => T
  renderFactorySlot: (name: string, props: Record<string, unknown>) => React.ReactNode
  t: TranslateFn
}

/**
 * Reasoning disclosure matching DSH's official ReasoningRow, rendering
 * completed LaTeX formulas while reasoning streams and delegating settled
 * reasoning to DSH's official `conversation.chat.reasoning.content` Factory.
 */
export const StreamingReasoningRow = memo(function StreamingReasoningRow({
  text: rawText,
  running,
  textInteractionSource = false,
  labels,
  useDisclosure,
  usePresentation,
  renderFactorySlot,
  t,
}: StreamingReasoningRowProps) {
  const { expanded, toggle } = useDisclosure()
  const { text, hidden } = useMemo(() => {
    const prepared = reasoningText(rawText)
    return { text: prepared, hidden: prepared !== rawText && prepared.trim() === '' }
  }, [rawText])

  const summaryText = running ? latestCompletedParagraphFirstLine(text) : firstLine(text)
  const summary = useMemo(() => summaryText.replaceAll('**', ''), [summaryText])
  const preview = usePresentation(
    policy => !expanded && summary !== '' && (running || Boolean(policy?.settledReasoningPreview)),
  )

  const collapsedContent = useMemo(() => (
    <>
      <span className="dsh-sl-think-sep" data-shimmer-decoration aria-hidden />
      <span className="dsh-sl-think-summary" data-streaming={running || undefined}>
        <span className="dsh-sl-think-summary-text">
          <TextShimmer>{summary}</TextShimmer>
        </span>
      </span>
    </>
  ), [running, summary])

  const content = useMemo(() => {
    if (!expanded) return undefined
    const body = running
      ? (
        <StreamingMathMarkdown
          text={text}
          streaming={true}
          labels={labels}
          variant="compact"
        />
      )
      : renderFactorySlot('conversation.chat.reasoning.content', { text, running: false })
    return (
      <div
        className="dsh-sl-think-body"
        data-text-interaction-source={textInteractionSource && !running ? '' : undefined}
      >
        {body}
      </div>
    )
  }, [expanded, labels, renderFactorySlot, running, text, textInteractionSource])

  if (hidden) return null

  return (
    <div
      className="dsh-sl-think-root"
      data-variant="think"
      data-state={running ? 'running' : 'ok'}
      data-expanded={expanded || undefined}
      data-preview={preview || undefined}
    >
      {running && <span className="dsh-sl-sr-only">{t('row.running')}</span>}
      <DisclosureRow
        rowClassName="dsh-sl-think-row"
        leadingClassName="dsh-sl-think-leading"
        titleClassName="dsh-sl-think-title"
        icon={THINK_ICON}
        title={t('message.think')}
        running={running}
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={collapsedContent}
      >
        {content}
      </DisclosureRow>
    </div>
  )
})
