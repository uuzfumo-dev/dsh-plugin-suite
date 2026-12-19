import * as React from 'react'

export function RefreshIcon({ spin = false }: { readonly spin?: boolean }): React.ReactNode {
  return (
    <svg
      viewBox="0 0 16 16"
      width={14}
      height={14}
      fill="none"
      aria-hidden="true"
      className={spin ? 'dsh-vt-spin' : undefined}
    >
      <path
        d="M13.5 8a5.5 5.5 0 1 1-1.45-3.72M13.5 2.75v2.75h-2.75"
        stroke="currentColor"
        strokeWidth={1.45}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function PlusIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" width={14} height={14} fill="none" aria-hidden="true">
      <path d="M8 3.25v9.5M3.25 8h9.5" stroke="currentColor" strokeWidth={1.55} strokeLinecap="round" />
    </svg>
  )
}

export function ImportIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" width={14} height={14} fill="none" aria-hidden="true">
      <path
        d="M8 2.75v7.5M5.25 7.5 8 10.25 10.75 7.5M3 12.75h10"
        stroke="currentColor"
        strokeWidth={1.45}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function SettingsIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" width={14} height={14} fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="2.25" stroke="currentColor" strokeWidth={1.4} />
      <path
        d="M8 2.25v1.35M8 12.4v1.35M2.25 8h1.35M12.4 8h1.35M3.93 3.93l.96.96M11.11 11.11l.96.96M12.07 3.93l-.96.96M4.89 11.11l-.96.96"
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinecap="round"
      />
    </svg>
  )
}

export function SearchIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" width={14} height={14} fill="none" aria-hidden="true">
      <circle cx="7.25" cy="7.25" r="4.5" stroke="currentColor" strokeWidth={1.45} />
      <path d="M10.75 10.75 13.75 13.75" stroke="currentColor" strokeWidth={1.45} strokeLinecap="round" />
    </svg>
  )
}

export function ExternalLinkIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" width={13} height={13} fill="none" aria-hidden="true">
      <path
        d="M9.5 3h3.5v3.5M13 3l-5.5 5.5M6.5 4.5H4a1.5 1.5 0 0 0-1.5 1.5v6A1.5 1.5 0 0 0 4 13.5h6a1.5 1.5 0 0 0 1.5-1.5V9.5"
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function EditIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" width={13} height={13} fill="none" aria-hidden="true">
      <path
        d="M11.2 2.8a1.4 1.4 0 0 1 2 2L6 12l-3 .75.75-3 7.45-6.95Z"
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function TrashIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" width={13} height={13} fill="none" aria-hidden="true">
      <path
        d="M3 4.5h10M6 4.5V3.25A.75.75 0 0 1 6.75 2.5h2.5a.75.75 0 0 1 .75.75V4.5M4.5 4.5l.6 8.2a1 1 0 0 0 1 .93h3.8a1 1 0 0 0 1-.93l.6-8.2"
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function CopyIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" width={13} height={13} fill="none" aria-hidden="true">
      <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" stroke="currentColor" strokeWidth={1.35} />
      <path
        d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinecap="round"
      />
    </svg>
  )
}
