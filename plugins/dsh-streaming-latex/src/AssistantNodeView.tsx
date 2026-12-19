import * as React from 'react'
import { memo, useCallback, useMemo } from 'react'
import { buildMarkdownLabels, type TranslateFn } from './helpers.ts'
import { StreamingAssistantMarkdown, type AssistantBlock } from './AssistantMarkdown.tsx'
import { StreamingMathMarkdown } from './StreamingMathMarkdown.tsx'

/**
 * Shadow renderer for `conversation.chat.reasoning.body` (priority 50 vs
 * official priority 100): renders completed LaTeX while reasoning streams and
 * delegates settled reasoning to the official `conversation.chat.reasoning.content`
 * Factory.
 */
export const StreamingReasoningBody = memo(function StreamingReasoningBody({
  text,
  running,
  renderFactorySlot,
  t,
}: {
  rawText: string
  text: string
  running: boolean
  renderFactorySlot: (name: string, props: Record<string, unknown>) => React.ReactNode
  t: TranslateFn
}) {
  const labels = useMemo(() => buildMarkdownLabels(t), [t])
  if (!running) {
    return renderFactorySlot('conversation.chat.reasoning.content', { text, running: false })
  }
  return (
    <StreamingMathMarkdown
      text={text}
      streaming={true}
      labels={labels}
      variant="compact"
    />
  )
})

/**
 * Shadow renderer for `conversation.chat.node` (`key: 'assistant-step'`,
 * priority -10 vs official priority 0).
 */
export const StreamingAssistantNodeView = memo(function StreamingAssistantNodeView({
  node,
  groupPart,
  useDisclosure,
  useGroupAction,
  useTurnData,
  turnProcess,
  openFile,
  loadImage,
  fileMentions,
  usePresentation,
  renderFactorySlot,
  t,
  sessionId,
  useContextMenu,
  resolveFilePath,
}: {
  node: {
    location: { kind: string; turn?: { status: string } }
    data: {
      blocks: readonly AssistantBlock[]
      status: 'running' | 'settled' | 'interrupted'
      step: number
      finalNode?: { seq: number; messageId?: string }
    }
  }
  groupPart?: string | undefined
  useDisclosure: () => { expanded: boolean; toggle: () => void }
  useGroupAction: (hidden: boolean, reveal: () => void) => React.RefCallback<HTMLElement>
  useTurnData: (key: string) => any
  turnProcess?: {
    foldable: boolean
    open: boolean
    spec: { answerStep?: number; inlineReasoning?: boolean }
    setOpen: (open: boolean) => void
  } | undefined
  openFile: (path: string, options?: { line?: number }) => void
  loadImage: unknown
  fileMentions: (
    owner: { turn: unknown; seq: number; openFile: (path: string, options?: { line?: number }) => void },
    getFileTriggerProps: (path: string) => any,
  ) => any
  usePresentation: <T>(selector: (policy: any) => T) => T
  renderFactorySlot: (name: string, props: Record<string, unknown>) => React.ReactNode
  t: TranslateFn
  sessionId: string
  useContextMenu: () => { getTriggerProps: (factory: () => unknown) => any }
  resolveFilePath: (path: string) => string
}) {
  const { getTriggerProps } = useContextMenu()
  const getFileTriggerProps = useCallback((path: string) => getTriggerProps(() => ({
    kind: 'file',
    value: { sessionId, path: resolveFilePath(path) },
  })), [getTriggerProps, sessionId, resolveFilePath])

  const data = node.data
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const tail = useTurnData('turn-tail')

  const owner = useMemo(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode?.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile }
  }, [data.finalNode, openFile, tail, turn])

  const mentions = useMemo(
    () => (owner === undefined ? undefined : fileMentions(owner, getFileTriggerProps)),
    [fileMentions, owner, getFileTriggerProps],
  )

  const keepReplies = usePresentation(policy => policy?.foldedReplies === 'all')
  const reasoningHidden = turnProcess !== undefined
    && turnProcess.foldable
    && (
      keepReplies
        ? groupPart !== 'reasoning'
        : turnProcess.spec.answerStep === data.step && Boolean(turnProcess.spec.inlineReasoning)
    )
    && !turnProcess.open

  const revealProcess = useCallback(() => {
    turnProcess?.setOpen(true)
  }, [turnProcess])

  return (
    <StreamingAssistantMarkdown
      blocks={data.blocks}
      groupPart={groupPart}
      useDisclosure={useDisclosure}
      streaming={data.status === 'running'}
      textInteractionSource={data.status === 'settled' && data.finalNode?.messageId !== undefined}
      interrupted={data.status === 'interrupted'}
      loadImage={loadImage}
      reasoningHidden={reasoningHidden}
      useGroupAction={useGroupAction}
      usePresentation={usePresentation}
      renderFactorySlot={renderFactorySlot}
      revealProcess={revealProcess}
      mentions={mentions}
      t={t}
    />
  )
})
