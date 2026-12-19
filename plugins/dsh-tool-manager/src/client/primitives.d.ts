declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type * as React from 'react'

  export interface TagProps {
    readonly tone?: 'outline' | 'solid' | 'neutral' | 'quiet' | 'success' | 'info' | 'warning' | 'danger'
    readonly children?: React.ReactNode
    readonly className?: string
  }

  export const Tag: React.ComponentType<TagProps>

  export interface IconProps {
    readonly size?: number
    readonly className?: string
  }

  export const PluginArtworkDefault: React.ComponentType<IconProps>

  export interface ReferenceChipProps {
    readonly appearance?: 'file' | 'folder' | 'session' | 'skill' | 'command'
    readonly label: string
    readonly title?: string
    readonly onActivate?: () => void
  }

  export const ReferenceChip: React.ComponentType<ReferenceChipProps>
}
