declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type { HTMLAttributes, ReactNode } from 'react'

  export interface ReferenceChipProps {
    readonly appearance: 'file' | 'folder' | 'session' | 'skill' | 'command'
    readonly contextMenuProps?: Pick<HTMLAttributes<HTMLElement>, 'onContextMenu' | 'onKeyDown' | 'tabIndex'>
    readonly label: string
    readonly title: string
    readonly onActivate?: () => void
  }

  export function ReferenceChip(props: ReferenceChipProps): ReactNode
}
