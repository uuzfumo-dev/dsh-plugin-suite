import * as React from 'react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  MarkdownFileMentions,
  MarkdownLabels,
  MarkdownPathImages,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { splitStreamingMarkdown } from './markdown-splitter.ts'

export interface StreamingMathMarkdownProps {
  text: string
  streaming: boolean
  labels: MarkdownLabels
  fileMentions?: MarkdownFileMentions | undefined
  pathImages?: MarkdownPathImages | undefined
  variant?: 'body' | 'compact'
  textInteractionSource?: boolean
}

const TAIL_THROTTLE_MS = 48
const TAIL_THROTTLE_MIN_CHARS = 300

/**
 * Leading + trailing throttle for long math-bearing streaming tails so rapid
 * token bursts (e.g. 100+ tok/s) never saturate the main thread with repeated
 * KaTeX parses, while short tails and non-throttled states update immediately.
 */
function useThrottledTail(value: string, enabled: boolean): string {
  const [displayed, setDisplayed] = useState(value)
  const lastEmitRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestRef = useRef(value)
  latestRef.current = value

  useEffect(() => {
    if (!enabled) {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      setDisplayed(value)
      lastEmitRef.current = performance.now()
      return
    }

    const now = performance.now()
    const elapsed = now - lastEmitRef.current
    if (elapsed >= TAIL_THROTTLE_MS) {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      lastEmitRef.current = now
      setDisplayed(value)
      return
    }

    if (timerRef.current === null) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        lastEmitRef.current = performance.now()
        setDisplayed(latestRef.current)
      }, TAIL_THROTTLE_MS - elapsed)
    }
  }, [value, enabled])

  useEffect(() => () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  return enabled ? displayed : value
}

const MemoSegment = memo(function MemoSegment({
  text,
  renderMath,
  labels,
  variant,
}: {
  text: string
  renderMath: boolean
  labels: MarkdownLabels
  variant: 'body' | 'compact'
}) {
  return (
    <div className="dsh-sl-seg">
      <MarkdownText
        text={text}
        streaming={!renderMath}
        labels={labels}
        variant={variant}
      />
    </div>
  )
})

const ActiveTailSegment = memo(function ActiveTailSegment({
  text,
  renderMath,
  labels,
  variant,
}: {
  text: string
  renderMath: boolean
  labels: MarkdownLabels
  variant: 'body' | 'compact'
}) {
  const shouldThrottle = renderMath && text.length >= TAIL_THROTTLE_MIN_CHARS
  const effectiveText = useThrottledTail(text, shouldThrottle)
  return (
    <div className="dsh-sl-seg">
      <MarkdownText
        text={effectiveText}
        streaming={!renderMath}
        labels={labels}
        variant={variant}
      />
    </div>
  )
})

/**
 * Drop-in replacement for DSH's `MarkdownText` that renders completed LaTeX
 * formulas via KaTeX during streaming while delegating settled messages and
 * non-math streams directly to native `MarkdownText`.
 */
export const StreamingMathMarkdown = memo(function StreamingMathMarkdown({
  text,
  streaming,
  labels,
  fileMentions,
  pathImages,
  variant = 'body',
  textInteractionSource = false,
}: StreamingMathMarkdownProps) {
  const segments = useMemo(
    () => (streaming ? splitStreamingMarkdown(text) : null),
    [streaming, text],
  )

  if (!streaming) {
    return (
      <MarkdownText
        text={text}
        streaming={false}
        labels={labels}
        fileMentions={fileMentions}
        pathImages={pathImages}
        variant={variant}
        textInteractionSource={textInteractionSource}
      />
    )
  }

  if (segments === null || segments.length === 0) {
    return (
      <MarkdownText
        text={text}
        streaming={true}
        labels={labels}
        variant={variant}
        textInteractionSource={textInteractionSource}
      />
    )
  }

  const anyCompletedMath = segments.some(seg => seg.hasCompletedMath)
  if (!anyCompletedMath) {
    return (
      <MarkdownText
        text={text}
        streaming={true}
        labels={labels}
        variant={variant}
        textInteractionSource={textInteractionSource}
      />
    )
  }

  return (
    <div className="dsh-sl-stream" data-variant={variant}>
      {segments.map(seg => (
        seg.isTail
          ? (
            <ActiveTailSegment
              key={seg.key}
              text={seg.text}
              renderMath={!seg.isOpenFence && seg.hasCompletedMath}
              labels={labels}
              variant={variant}
            />
          )
          : (
            <MemoSegment
              key={seg.key}
              text={seg.text}
              renderMath={!seg.isOpenFence && seg.hasCompletedMath}
              labels={labels}
              variant={variant}
            />
          )
      ))}
    </div>
  )
})
