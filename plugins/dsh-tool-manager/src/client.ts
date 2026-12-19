/**
 * Browser client entry point for `dsh-tool-manager`.
 *
 * 1. Mounts theme-aware scoped styles.
 * 2. Registers Settings UI (`settings.section` / `settings.section.icon`) + bilingual locale.
 * 3. Registers `@` completion trigger source (`dsh-tool-manager`) with structured chip codec.
 * 4. Registers `uiConversation.userText` rule + `conversation.user.text.node` chip renderer
 *    for `[dsh-plugin:<pluginId> | <displayName>]` in sent user message bubbles.
 */
import { PluginArtworkDefault } from '@deepseek-ai/dsh-client-ui-primitives'
import { invalidateMentionCache, toolManagerApi } from './client/api.ts'
import { createManagedPluginMentionSource } from './client/mention-source.ts'
import { PluginRefChip } from './client/PluginRefChip.tsx'
import { mountToolManagerSettings } from './client/settings.tsx'
import { mountToolManagerStyles } from './client/styles.ts'
import type { DshClientContext } from './client/types.ts'
import { PLUGIN_REF_USER_TEXT_ID, pluginRefUserTextRule } from './client/user-text-rule.ts'
import { formatMessage, TOOL_MANAGER_LOCALE_NAMESPACE, toolManagerMessages } from './shared/locale.ts'

export const inject = ['slots', 'locale']

export function apply(ctx: DshClientContext): void {
  ctx.effect(() => mountToolManagerStyles(), 'dsh-tool-manager: styles')

  // Register locale & Settings page section
  mountToolManagerSettings(ctx)

  const locale = ctx.get('locale')
  const t = (key: string, params?: Record<string, string | number>): string => {
    if (locale?.bind) {
      const bound = locale.bind(TOOL_MANAGER_LOCALE_NAMESPACE)
      const value = bound(key, params)
      if (value && value !== key) return value
    }
    const lang = locale?.getLocale?.()?.toLowerCase().startsWith('en') ? 'en' : 'zh'
    const dict = toolManagerMessages[lang] as Record<string, string>
    const fallback = (toolManagerMessages.en as Record<string, string>)[key] ?? key
    return formatMessage(dict[key] ?? fallback, params)
  }

  // Clear mention cache on connection reset
  if (typeof ctx.on === 'function') {
    ctx.effect(
      () => ctx.on!('connection/reset', () => invalidateMentionCache()),
      'dsh-tool-manager: reset mention cache',
    )
  }

  // Register `@` trigger source for managed plugins (FR-4)
  const mountMentionSource = (scope: DshClientContext) => {
    const inputTriggers = scope.get('inputTriggers') ?? scope.inputTriggers
    if (!inputTriggers?.registerSource) return
    const source = createManagedPluginMentionSource({
      listManagedPlugins: signal => toolManagerApi.listMentionCandidates(signal),
      t,
      icon: PluginArtworkDefault,
    })
    scope.effect(
      () => inputTriggers.registerSource(source),
      'dsh-tool-manager: @ mention source',
    )
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['inputTriggers'], (scope: DshClientContext) => {
      mountMentionSource(scope)
    })
  } else if (ctx.get('inputTriggers')) {
    mountMentionSource(ctx)
  }

  // Register sent-message bubble chip parser & renderer (FR-4)
  const mountUserText = (scope: DshClientContext) => {
    const uiConversation = scope.get('uiConversation') ?? scope.uiConversation
    if (uiConversation?.userText?.register) {
      scope.effect(
        () => uiConversation.userText!.register(pluginRefUserTextRule),
        'dsh-tool-manager: user-text rule',
      )
    }

    scope.effect(
      () => scope.slots.inject('conversation.user.text.node', () => scope.slots.register({
        name: 'conversation.user.text.node',
        key: PLUGIN_REF_USER_TEXT_ID,
        priority: 100,
      }, PluginRefChip)),
      'dsh-tool-manager: user-text chip',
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
