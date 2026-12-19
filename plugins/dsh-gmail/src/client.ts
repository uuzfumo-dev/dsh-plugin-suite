/**
 * Browser client entry point for `dsh-gmail`.
 * 1. Mounts scoped theme-aware styles.
 * 2. Registers Settings section (`settings.section` / `settings.section.icon`).
 * 3. Registers Right-Sidebar Tab (`kind: 'gmail'`, `sidebarRightTabs`, `sidebar.right.pane.tab`, `sidebar.right.pane.tab.title`).
 * 4. Registers `uiConversation.userText` rule + `conversation.user.text.node` chip renderer for clickable jump-back.
 */
import { GmailRefChip } from './client/GmailRefChip.tsx'
import { GmailTabBody } from './client/GmailTabBody.tsx'
import { mountGmailSettings } from './client/settings.tsx'
import { mountGmailStyles } from './client/styles.ts'
import {
  createGmailTabDefinition,
  GMAIL_TAB_ID,
  GMAIL_TAB_KIND,
  GmailTabTitle,
} from './client/tab-definition.tsx'
import type { DshClientContext } from './client/types.ts'
import { GMAIL_USER_TEXT_ID, gmailReferenceRule } from './client/user-text-rule.ts'
import { GMAIL_LOCALE_NAMESPACE } from './shared/locale.ts'
import type { ParsedGmailRef } from './shared/ref-format.ts'

export const inject = ['slots', 'locale']

export function apply(ctx: DshClientContext): void {
  ctx.effect(() => mountGmailStyles(), 'dsh-gmail: styles')

  // Settings UI (OAuth / Proxy / Multi-account management)
  mountGmailSettings(ctx)

  const locale = ctx.get('locale')
  const t = locale?.bind ? locale.bind(GMAIL_LOCALE_NAMESPACE) : (k: string) => k

  // Right-sidebar tab registration via Cordis inject (never access uninjected ctx properties directly)
  const mountRightSidebar = (scope: DshClientContext) => {
    const tabs = scope.get('sidebarRightTabs')
    if (tabs) {
      scope.effect(
        () => tabs.register(createGmailTabDefinition(t)),
        'dsh-gmail: right sidebar tab type',
      )
    }

    scope.effect(
      () => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab',
        key: GMAIL_TAB_ID,
        locale: GMAIL_LOCALE_NAMESPACE,
        inject: (sessionId: string) => ({ ctx: scope, sessionId }),
      }, GmailTabBody)),
      'dsh-gmail: right sidebar tab body',
    )

    scope.effect(
      () => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: GMAIL_TAB_ID,
        inject: () => ({}),
      }, GmailTabTitle)),
      'dsh-gmail: right sidebar tab title',
    )
  }

  if (ctx.inject) {
    ctx.inject(['sidebarRightTabs', 'sidebarRight'], (scope: DshClientContext) => {
      mountRightSidebar(scope)
    })
  } else if (ctx.get('sidebarRightTabs')) {
    mountRightSidebar(ctx)
  }

  // Sent-message bubble chip parser & clickable jump-back node
  const mountUserText = (scope: DshClientContext) => {
    const uiConversation = scope.get('uiConversation')
    if (uiConversation?.userText?.register) {
      scope.effect(
        () => uiConversation.userText!.register(gmailReferenceRule),
        'dsh-gmail: user-text rule',
      )
    }

    scope.effect(
      () => scope.slots.inject('conversation.user.text.node', () => scope.slots.register({
        name: 'conversation.user.text.node',
        key: GMAIL_USER_TEXT_ID,
        priority: 100,
        inject: (sessionId: string) => ({
          openGmailRef: (ref: ParsedGmailRef) => {
            const sidebarRight = scope.get('sidebarRight')
            const params = {
              account: ref.account,
              threadId: ref.threadId,
              messageId: ref.messageId,
            }
            if (sidebarRight?.openTabIn) {
              sidebarRight.openTabIn(sessionId, GMAIL_TAB_KIND, { params, revealIfOpened: true })
            } else {
              sidebarRight?.openTab?.(GMAIL_TAB_KIND, { params, revealIfOpened: true })
            }
          },
        }),
      }, GmailRefChip)),
      'dsh-gmail: user-text node',
    )
  }

  if (ctx.inject) {
    ctx.inject(['uiConversation'], (scope: DshClientContext) => {
      mountUserText(scope)
    })
  } else if (ctx.get('uiConversation')) {
    mountUserText(ctx)
  }
}
