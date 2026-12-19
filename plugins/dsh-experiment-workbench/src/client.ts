/**
 * Browser client entry point for `dsh-experiment-workbench`.
 *
 * Mounts five cohesive DSH Web Client integrations:
 * 1. Scoped theme-aware styles + bilingual locale dictionary.
 * 2. Left-sidebar panel entry (`sidebar.panellist`) + full-width global panel (`main[key="experiments"]`)
 *    with exact chat scroll-position save/restore on "返回对话".
 * 3. Right-sidebar tab (`sidebarRightTabs` + `sidebar.right.pane.tab` + `sidebar.right.pane.tab.title`)
 *    for reviewing or monitoring an experiment side-by-side with chat.
 * 4. Rich inline chat cards (`tool.call.toolview`) for `experiment_create_draft`,
 *    `experiment_submit_for_review`, `experiment_revise_plan`, and `experiment_branch`.
 * 5. Sent-message field reference chips (`uiConversation.userText` + `conversation.user.text.node`)
 *    for clickable jump-back from `[dsh-exp:EXP-001@v2:fieldPath | ...]` tokens.
 */
import * as React from 'react'
import { WORKBENCH_LOCALE_NAMESPACE, workbenchMessages } from './shared/locale.ts'
import type { ParsedExperimentFieldRef } from './shared/ref-format.ts'
import {
  PLUGIN_NAME,
  WORKBENCH_PANEL_ID,
  WORKBENCH_TAB_ID,
  WORKBENCH_TAB_KIND,
} from './shared/types.ts'
import { ChatExperimentCard } from './client/ChatExperimentCard.tsx'
import { WorkbenchShell } from './client/components/WorkbenchShell.tsx'
import { ExperimentRefChip } from './client/ExperimentRefChip.tsx'
import { WorkbenchIcon, WorkbenchSidebarPanelIcon, WorkbenchTabTitle } from './client/icons.tsx'
import { openWorkbenchMainPanel, openWorkbenchRightSidebar } from './client/navigation.ts'
import { mountWorkbenchStyles } from './client/styles.ts'
import type { DshClientContext } from './client/types.ts'
import { EXP_REF_USER_TEXT_ID, experimentRefUserTextRule } from './client/user-text-rule.ts'

export const inject = ['slots', 'locale']

const CARD_TOOL_NAMES = [
  'experiment_create_draft',
  'experiment_submit_for_review',
  'experiment_revise_plan',
  'experiment_branch',
] as const

function WorkbenchMainPanel({ ctx }: { ctx: DshClientContext }) {
  return React.createElement(WorkbenchShell, { ctx, mode: 'main' })
}

function WorkbenchRightTabBody({
  ctx,
  sessionId,
  useTabInfo,
}: {
  ctx: DshClientContext
  sessionId?: string
  useTabInfo?: () => { tab?: { navigation?: { params?: Record<string, any> } } }
}) {
  const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : undefined
  const params = tabInfo?.tab?.navigation?.params
  return React.createElement(WorkbenchShell, {
    ctx,
    mode: 'sidebar',
    sessionId: sessionId ?? null,
    initialParams: params ? {
      experimentId: typeof params.experimentId === 'string' ? params.experimentId : null,
      version: typeof params.version === 'number' ? params.version : null,
      view: params.view === 'run' || params.view === 'report' ? params.view : 'review',
      highlightFieldPath: typeof params.highlightFieldPath === 'string' ? params.highlightFieldPath : null,
    } : undefined,
  })
}

export function apply(ctx: DshClientContext): void {
  ctx.effect(() => mountWorkbenchStyles(), `${PLUGIN_NAME}: styles`)

  const locale = ctx.get('locale')
  if (locale?.register) {
    ctx.effect(
      () => locale.register!(WORKBENCH_LOCALE_NAMESPACE, {
        zh: workbenchMessages.zh,
        en: workbenchMessages.en,
      }),
      `${PLUGIN_NAME}: locale`,
    )
  }

  const t = (key: string): string => {
    if (locale?.bind) {
      const bound = locale.bind(WORKBENCH_LOCALE_NAMESPACE)
      const val = bound(key)
      if (val && val !== key) return val
    }
    const lang = locale?.getLocale?.()?.toLowerCase().startsWith('en') ? 'en' : 'zh'
    return (workbenchMessages[lang] as Record<string, string>)[key] ?? key
  }

  // 1. Global Main Panel (`main[key="experiments"]`) + Left Sidebar Entry (`sidebar.panellist`)
  ctx.effect(
    () => ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: WORKBENCH_PANEL_ID,
      locale: WORKBENCH_LOCALE_NAMESPACE,
      inject: () => ({ ctx }),
    }, WorkbenchMainPanel)),
    `${PLUGIN_NAME}: main panel`,
  )

  ctx.effect(
    () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: WORKBENCH_PANEL_ID,
      order: 28,
      label: () => t('panel.title'),
      locale: WORKBENCH_LOCALE_NAMESPACE,
    }, WorkbenchSidebarPanelIcon)),
    `${PLUGIN_NAME}: sidebar panellist`,
  )

  // 2. Right-Sidebar Tab (`sidebarRightTabs` + `sidebar.right.pane.tab` + `sidebar.right.pane.tab.title`)
  const mountRightSidebar = (scope: DshClientContext) => {
    const tabs = scope.get('sidebarRightTabs')
    if (tabs) {
      scope.effect(
        () => tabs.register({
          id: WORKBENCH_TAB_ID,
          kind: WORKBENCH_TAB_KIND,
          priority: 'extension',
          keepMounted: true,
          title: () => t('tab.title'),
          guide: [
            {
              id: 'open',
              order: 42,
              title: () => t('guide.title'),
              description: () => t('guide.description'),
              icon: WorkbenchIcon,
            },
          ],
        }),
        `${PLUGIN_NAME}: right sidebar tab def`,
      )
    }

    scope.effect(
      () => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab',
        key: WORKBENCH_TAB_ID,
        locale: WORKBENCH_LOCALE_NAMESPACE,
        inject: (sessionId: string) => ({ ctx: scope, sessionId }),
      }, WorkbenchRightTabBody)),
      `${PLUGIN_NAME}: right sidebar tab body`,
    )

    scope.effect(
      () => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: WORKBENCH_TAB_ID,
        inject: () => ({}),
      }, WorkbenchTabTitle)),
      `${PLUGIN_NAME}: right sidebar tab title`,
    )
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sidebarRightTabs', 'sidebarRight'], (scope: DshClientContext) => {
      mountRightSidebar(scope)
    })
  } else if (ctx.get('sidebarRightTabs')) {
    mountRightSidebar(ctx)
  }

  // 3. Inline Chat Cards (`tool.call.toolview`) for experiment draft/revise/branch tools
  ctx.effect(
    () => ctx.slots.inject('tool.call.toolview', () => {
      const disposers = CARD_TOOL_NAMES.map(toolKey =>
        ctx.slots.register({
          name: 'tool.call.toolview',
          key: toolKey,
          priority: 90,
          inject: (sessionId: string) => ({
            sessionId,
            openInMain: (experimentId: string, version?: number | null) =>
              openWorkbenchMainPanel(ctx, { experimentId, version, view: 'review', sessionId }),
            openInSidebar: (experimentId: string, version?: number | null) =>
              openWorkbenchRightSidebar(ctx, { experimentId, version, view: 'review', sessionId }),
          }),
        }, ChatExperimentCard),
      )
      return () => {
        for (const d of disposers) d()
      }
    }),
    `${PLUGIN_NAME}: chat experiment cards`,
  )

  // 4. Sent-message field reference chip parser & clickable jump-back
  const mountUserText = (scope: DshClientContext) => {
    const uiConversation = scope.get('uiConversation')
    if (uiConversation?.userText?.register) {
      scope.effect(
        () => uiConversation.userText!.register(experimentRefUserTextRule),
        `${PLUGIN_NAME}: user-text rule`,
      )
    }

    scope.effect(
      () => scope.slots.inject('conversation.user.text.node', () => scope.slots.register({
        name: 'conversation.user.text.node',
        key: EXP_REF_USER_TEXT_ID,
        priority: 100,
        inject: (sessionId: string) => ({
          openExperimentRef: (ref: ParsedExperimentFieldRef) => {
            openWorkbenchMainPanel(scope, {
              experimentId: ref.experimentId,
              version: ref.version,
              view: 'review',
              highlightFieldPath: ref.fieldPath || null,
              sessionId,
            })
          },
        }),
      }, ExperimentRefChip)),
      `${PLUGIN_NAME}: user-text chip`,
    )
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['uiConversation'], (scope: DshClientContext) => {
      mountUserText(scope)
    })
  } else if (ctx.get('uiConversation')) {
    mountUserText(ctx)
  }
}
