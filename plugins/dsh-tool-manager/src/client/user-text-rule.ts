/**
 * Pure `uiConversation.userText` rule matching sent `[dsh-plugin:<pluginId> | <displayName>]`
 * structured markers so they render as plugin reference chips in chat bubbles (FR-4).
 */
import { findNextPluginRef, type ParsedPluginRef } from '../shared/ref-format.ts'
import type { UserTextRuleLike } from './types.ts'

export const PLUGIN_REF_USER_TEXT_ID = 'dsh-tool-manager-plugin'

export const pluginRefUserTextRule: UserTextRuleLike<ParsedPluginRef> = {
  id: PLUGIN_REF_USER_TEXT_ID,
  order: 22,
  match(text, from) {
    const found = findNextPluginRef(text, from)
    if (!found) return undefined
    return {
      id: PLUGIN_REF_USER_TEXT_ID,
      start: found.start,
      end: found.end,
      data: found.data,
    }
  },
}
