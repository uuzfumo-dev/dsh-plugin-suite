declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type { ButtonHTMLAttributes, InputHTMLAttributes, KeyboardEventHandler, ReactNode } from 'react'

  export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'toolbar'
  export type TagTone = 'outline' | 'solid' | 'neutral' | 'quiet' | 'success' | 'info' | 'warning' | 'danger'

  export const Button: React.ForwardRefExoticComponent<
    {
      variant?: ButtonVariant
      size?: 'md' | 'sm'
      icon?: ReactNode
      className?: string | undefined
      children?: ReactNode
    } & ButtonHTMLAttributes<HTMLButtonElement> & React.RefAttributes<HTMLButtonElement>
  >

  export function Tag(props: {
    tone?: TagTone
    className?: string | undefined
    children?: ReactNode
  }): ReactNode

  export function Pill(props: {
    active?: boolean
    className?: string | undefined
    children?: ReactNode
  } & ButtonHTMLAttributes<HTMLButtonElement>): ReactNode

  export const Input: React.ForwardRefExoticComponent<
    {
      icon?: ReactNode
      className?: string
    } & InputHTMLAttributes<HTMLInputElement> & React.RefAttributes<HTMLInputElement>
  >

  export interface SegmentedControlOption<Value extends string> {
    value: Value
    label: string
    disabled?: boolean
    title?: string
  }

  export function SegmentedControl<Value extends string>(props: {
    id: string
    value: Value
    options: readonly SegmentedControlOption<Value>[]
    onChange: (next: Value) => void
    label: string
    disabled?: boolean
    className?: string | undefined
  }): ReactNode

  export function Switch(props: {
    checked: boolean
    onChange: (next: boolean) => void
    label: string
    disabled?: boolean
    title?: string | undefined
    className?: string | undefined
  }): ReactNode

  export function Modal(props: {
    open: boolean
    onClose: () => void
    title: string
    closeLabel: string
    tone?: 'warning'
    description?: string
    children?: ReactNode
    footer?: ReactNode
    className?: string
    contentClassName?: string
    onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>
  }): ReactNode
}
