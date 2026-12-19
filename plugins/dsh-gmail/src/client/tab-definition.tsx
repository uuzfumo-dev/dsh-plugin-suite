import * as React from 'react'
import type { SidebarRightTabDefinition } from './types.ts'

export const GMAIL_TAB_ID = 'dsh-gmail'
export const GMAIL_TAB_KIND = 'gmail'

export function GmailGuideIcon({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" stroke="#EA4335" strokeWidth="1.8" />
      <path d="M3.8 6.8L12 12.8L20.2 6.8" stroke="#EA4335" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function GmailTabTitle() {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      <GmailGuideIcon size={14} />
      <span>Gmail</span>
    </span>
  )
}

export function createGmailTabDefinition(t: (key: string) => string): SidebarRightTabDefinition {
  return {
    id: GMAIL_TAB_ID,
    kind: GMAIL_TAB_KIND,
    priority: 'extension',
    keepMounted: true,
    title: () => t('tab.title') || 'Gmail',
    guide: [
      {
        id: 'open',
        order: 45,
        title: () => t('guide.title') || 'Gmail',
        description: () => t('guide.description') || 'Browse multi-account mail & quote to chat',
        icon: GmailGuideIcon,
      },
    ],
  }
}
