/**
 * Client `@` completion source for managed plugins (FR-4).
 *
 * Registered via `ctx.inputTriggers.registerSource({ trigger: '@', name: 'dsh-tool-manager', ... })`.
 * - Lists currently managed & enabled plugins, filtered live by displayName, aliases, pluginId, moduleName.
 * - Inserts a composer chip whose `codec.serialize()` emits `[dsh-plugin:<pluginId> | <displayName>]`
 *   and whose `codec.clipboardText()` emits `@<displayName>`.
 */
import type * as React from 'react'
import { formatPluginRef, formatPluginRefClipboardText } from '../shared/ref-format.ts'
import type { MentionCandidatePlugin } from '../shared/types.ts'
import type { InputTriggerSource } from './types.ts'

export const MENTION_SOURCE_NAME = 'dsh-tool-manager'

export interface MentionSourceDeps {
  readonly listManagedPlugins: (signal: AbortSignal) => Promise<readonly MentionCandidatePlugin[]>
  readonly t: (key: string, params?: Record<string, string | number>) => string
  readonly icon?: React.ComponentType<{ size?: number }>
}

function matchesQuery(plugin: MentionCandidatePlugin, needle: string): boolean {
  if (!needle) return true
  const haystacks = [
    plugin.displayName,
    plugin.pluginId,
    plugin.moduleName,
    plugin.description,
    ...plugin.aliases,
  ]
  return haystacks.some(value => value && value.toLowerCase().includes(needle))
}

function matchRank(plugin: MentionCandidatePlugin, needle: string): number {
  if (!needle) return 0
  if (plugin.displayName.toLowerCase() === needle || plugin.aliases.some(a => a.toLowerCase() === needle)) return 3
  if (plugin.displayName.toLowerCase().startsWith(needle) || plugin.aliases.some(a => a.toLowerCase().startsWith(needle))) return 2
  if (plugin.pluginId.toLowerCase().includes(needle) || plugin.moduleName.toLowerCase().includes(needle)) return 1
  return 0
}

export function createManagedPluginMentionSource(deps: MentionSourceDeps): InputTriggerSource {
  return {
    trigger: '@',
    name: MENTION_SOURCE_NAME,
    order: 2,
    showGroupTitle: false,

    async candidates(_session, { query, signal }) {
      let plugins: readonly MentionCandidatePlugin[]
      try {
        plugins = await deps.listManagedPlugins(signal)
      } catch {
        return []
      }
      if (signal.aborted) return []

      const needle = query.trim().toLowerCase()
      const section = deps.t('mention.section')

      return plugins
        .filter(p => p.enabled && matchesQuery(p, needle))
        .sort((a, b) => matchRank(b, needle) - matchRank(a, needle) || a.displayName.localeCompare(b.displayName))
        .map(plugin => {
          const { marker, label } = formatPluginRef({
            pluginId: plugin.pluginId,
            displayName: plugin.displayName,
          })
          const descParts: string[] = []
          if (plugin.aliases.length > 0) {
            descParts.push(plugin.aliases.slice(0, 3).join(', '))
          }
          descParts.push(deps.t('mention.toolsSuffix', { count: plugin.toolCount }))
          if (plugin.hasCustomRefMatcher) {
            descParts.push(deps.t('mention.customRefTag'))
          }
          return {
            name: plugin.pluginId,
            label,
            description: descParts.join(' · '),
            ...(deps.icon ? { icon: deps.icon } : {}),
            section,
            value: marker,
          }
        })
    },

    onPick({ candidate }) {
      if (!candidate.value) return undefined
      const label = candidate.label ?? candidate.name
      return {
        insert: {
          source: MENTION_SOURCE_NAME,
          ref: candidate.value,
          label,
          clipboardText: formatPluginRefClipboardText(candidate.value),
        },
      }
    },

    codec: {
      clipboardText(ref: string): string {
        return formatPluginRefClipboardText(ref)
      },
      serialize(ref: string): Promise<string> {
        return Promise.resolve(ref)
      },
    },
  }
}
