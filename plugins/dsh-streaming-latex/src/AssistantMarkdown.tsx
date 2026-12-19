import * as React from 'react'
import { Fragment, memo, useCallback, useMemo } from 'react'
import { JsonBlock } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  MarkdownFileMentions,
  MarkdownPathImages,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { buildMarkdownLabels, localPathMediaUrl, type TranslateFn } from './helpers.ts'
import { StreamingMathMarkdown } from './StreamingMathMarkdown.tsx'
import { StreamingReasoningRow } from './ReasoningRow.tsx'

export type AssistantBlock =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'image'; attachment: unknown }
  | { kind: 'tool-call' }
  | { kind: string; block?: unknown; [key: string]: unknown }

export interface StreamingAssistantMarkdownProps {
  groupPart?: string | undefined
  useDisclosure: () => { expanded: boolean; toggle: () => void }
  blocks: readonly AssistantBlock[]
  streaming: boolean
  textInteractionSource?: boolean
  interrupted?: boolean | undefined
  reasoningHidden?: boolean | undefined
  useGroupAction: (hidden: boolean, reveal: () => void) => React.RefCallback<HTMLElement>
  usePresentation: <T>(selector: (policy: any) => T) => T
  revealProcess?: (() => void) | undefined
  mentions?: MarkdownFileMentions | undefined
  loadImage: unknown
  renderFactorySlot: (name: string, props: Record<string, unknown>) => React.ReactNode
  t: TranslateFn
}

const NOOP = (): void => {}

function ProcessReasoning({
  hidden,
  reveal,
  useGroupAction,
  children,
}: {
  hidden: boolean
  reveal?: (() => void) | undefined
  useGroupAction: (hidden: boolean, reveal: () => void) => React.RefCallback<HTMLElement>
  children: React.ReactNode
}) {
  const ref = useGroupAction(hidden, reveal ?? NOOP)
  return (
    <div
      ref={ref}
      className="dsh-sl-reasoning"
      data-turn-process-inline={hidden || undefined}
    >
      {children}
    </div>
  )
}

/**
 * Assistant response renderer matching DSH's official `AssistantMarkdown`,
 * upgrading streaming text and reasoning blocks to render completed LaTeX
 * formulas via KaTeX immediately while preserving native images, mentions,
 * reasoning disclosures, and settled rendering.
 */
export const StreamingAssistantMarkdown = memo(function StreamingAssistantMarkdown({
  blocks,
  streaming,
  textInteractionSource = false,
  interrupted,
  loadImage,
  groupPart,
  useDisclosure,
  reasoningHidden = false,
  usePresentation,
  revealProcess,
  mentions,
  renderFactorySlot,
  useGroupAction,
  t,
}: StreamingAssistantMarkdownProps) {
  const labels = useMemo(() => buildMarkdownLabels(t), [t])
  const pathImages = useMemo<MarkdownPathImages>(
    () => ({ resolve: value => localPathMediaUrl(document.baseURI, value) }),
    [],
  )
  const truncatedLabel = useCallback((total: number) => t('json.truncated', { total }), [t])

  const last = blocks.length - 1
  const hasVisible = streaming
    || interrupted === true
    || blocks.some(block => block.kind !== 'tool-call')
  if (!hasVisible) return null

  const rendered: React.ReactNode[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block === undefined) continue
    if (groupPart === 'reasoning' && block.kind !== 'reasoning') continue
    if (groupPart === 'response' && block.kind === 'reasoning') continue

    switch (block.kind) {
      case 'text':
        rendered.push(
          <StreamingMathMarkdown
            key={i}
            text={(block as { kind: 'text'; text: string }).text}
            streaming={streaming}
            labels={labels}
            fileMentions={mentions}
            pathImages={pathImages}
            textInteractionSource={textInteractionSource}
          />,
        )
        break
      case 'reasoning': {
        const text = (block as { kind: 'reasoning'; text: string }).text
        if (text.trim() === '') break
        rendered.push(
          <ProcessReasoning
            key={i}
            hidden={reasoningHidden}
            reveal={revealProcess}
            useGroupAction={useGroupAction}
          >
            <StreamingReasoningRow
              text={text}
              running={streaming && i === last}
              labels={labels}
              usePresentation={usePresentation}
              useDisclosure={useDisclosure}
              renderFactorySlot={renderFactorySlot}
              textInteractionSource={textInteractionSource}
              t={t}
            />
          </ProcessReasoning>,
        )
        break
      }
      case 'image': {
        const start = i
        const group: Array<{ attachment: unknown }> = [{ attachment: (block as { attachment: unknown }).attachment }]
        while (i + 1 < blocks.length) {
          const next = blocks[i + 1]
          if (next === undefined || next.kind !== 'image') break
          group.push({ attachment: (next as { attachment: unknown }).attachment })
          i += 1
        }
        rendered.push(
          <Fragment key={start}>
            {renderFactorySlot('conversation.images.content', {
              images: group,
              loadImage,
              align: 'start',
            })}
          </Fragment>,
        )
        break
      }
      case 'tool-call':
        break
      default:
        rendered.push(
          <JsonBlock
            key={i}
            label={t('message.unknownBlock')}
            payload={'block' in block ? block.block : block}
            truncatedLabel={truncatedLabel}
          />,
        )
    }
  }

  return (
    <div className="dsh-sl-root" data-streaming={streaming || undefined}>
      <div className="dsh-sl-body">
        {rendered}
        {interrupted
          && (
            groupPart === undefined
            || groupPart === 'response'
            || !blocks.some(block => block.kind !== 'reasoning' && block.kind !== 'tool-call')
          )
          && <span className="dsh-sl-stopped">{t('message.stopped')}</span>}
      </div>
    </div>
  )
})
