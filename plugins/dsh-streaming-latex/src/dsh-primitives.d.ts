declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type * as React from 'react'

  export interface CodeToolbarLabels {
    codeLabel: string
    wrapLabel: string
    unwrapLabel: string
  }

  export interface MarkdownCodeLabels {
    copyLabel: string
    copiedLabel: string
    toolbarLabels?: CodeToolbarLabels | undefined
  }

  export interface MarkdownLabels {
    code: MarkdownCodeLabels
    footnotes: string
  }

  export interface MarkdownFileMentions {
    resolve(value: string): {
      open: () => void
      contextMenuProps?: Pick<React.HTMLAttributes<HTMLElement>, 'onContextMenu' | 'onKeyDown' | 'tabIndex'>
      label: string
      title: string
    } | undefined
  }

  export interface MarkdownPathImages {
    resolve(value: string): string | undefined
  }

  export const MarkdownText: React.MemoExoticComponent<(props: {
    text: string
    streaming?: boolean
    labels: MarkdownLabels
    fileMentions?: MarkdownFileMentions | undefined
    pathImages?: MarkdownPathImages | undefined
    variant?: 'body' | 'compact'
    omitHtml?: boolean
    textInteractionSource?: boolean
  }) => React.ReactNode>

  export const JsonBlock: React.ComponentType<{
    label: string
    payload: unknown
    truncatedLabel: (total: number) => string
  }>

  export const DisclosureRow: React.ComponentType<{
    rowClassName?: string
    leadingClassName?: string
    titleClassName?: string
    icon?: React.ReactNode
    title: string
    running?: boolean
    open: boolean
    expandable?: boolean
    expandOnRowClick?: boolean
    onToggle: () => void
    collapsedContent?: React.ReactNode
    children?: React.ReactNode
  }>

  export const IconThinkOutlineRegular: React.ComponentType<{ size?: number }>

  export const TextShimmer: React.ComponentType<{ children?: React.ReactNode }>
}
