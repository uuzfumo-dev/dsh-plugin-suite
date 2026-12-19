import * as React from 'react'

export function WorkbenchIcon({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M9 3h6M10 3v5.2L5.4 16.5A2.5 2.5 0 0 0 7.55 20h8.9a2.5 2.5 0 0 0 2.15-3.5L14 8.2V3"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M7.5 15h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="10.2" cy="17.3" r="0.9" fill="currentColor" />
      <circle cx="14.1" cy="16.9" r="1.1" fill="#10B981" />
    </svg>
  )
}

export function WorkbenchSidebarPanelIcon({ size = 18, className }: { size?: number; active?: boolean; className?: string }) {
  return <WorkbenchIcon size={size} className={className} />
}

export function WorkbenchTabTitle() {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      <WorkbenchIcon size={14} />
      <span>实验工作台</span>
    </span>
  )
}
