declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type * as React from 'react'

  export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'toolbar'

  export const Button: React.ForwardRefExoticComponent<
    {
      variant?: ButtonVariant
      size?: 'md' | 'sm'
      icon?: React.ReactNode
      className?: string | undefined
      children?: React.ReactNode
    } & React.ButtonHTMLAttributes<HTMLButtonElement> & React.RefAttributes<HTMLButtonElement>
  >

  export type TagTone =
    | 'outline'
    | 'solid'
    | 'neutral'
    | 'quiet'
    | 'success'
    | 'info'
    | 'warning'
    | 'danger'

  export const Tag: React.ComponentType<{
    tone?: TagTone
    className?: string | undefined
    children?: React.ReactNode
  }>
}
