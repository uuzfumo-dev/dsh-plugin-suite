/**
 * Registration of the 2 permanent meta-tools (`tool_manager_search`, `tool_manager_enable`)
 * and per-session minimal system prompt guidance (FR-3).
 *
 * SECURITY INVARIANT (Section 1.3 & AC-8):
 * NO proxy execution tool (such as `tool_manager_call` / `invoke_tool`) is ever registered.
 * Once enabled, managed plugins' real tools are directly exposed and dispatched by DSH host
 * `ctx.tools.execute()` with full approval, guard, audit, presentation, and cancellation parity.
 */
import { META_TOOL_ENABLE, META_TOOL_SEARCH, type AgentLike } from '../shared/types.ts'
import type { CatalogPluginRecord, PluginCatalog } from './catalog.ts'
import { getAgentSessionId, type SessionManager } from './session-manager.ts'

export interface ToolRunContextLike {
  readonly agent?: AgentLike
  readonly callId?: string
  readonly signal?: AbortSignal
}

export interface SystemPromptSectionInput {
  readonly name: string
  readonly order: number
  readonly interpolate?: boolean
  readonly text: string | ((context: PromptAssembleContextLike) => string)
}

export interface PromptAssembleContextLike {
  readonly session?: { readonly id?: string }
  readonly agent?: AgentLike
  readonly scope?: unknown
  readonly toolStep?: { readonly declarations?: readonly { readonly name: string }[] }
}

export interface SystemPromptServiceLike {
  section(definition: SystemPromptSectionInput): () => void
  getSectionOrder?(name: string): number
}

export interface MetaToolsHostContext {
  readonly tools: {
    register(tool: any): () => void
  }
  effect(callback: () => (() => void) | void, label?: string): void
  inject?(deps: readonly string[], callback: (scope: any) => void): unknown
  get?(name: string): any
}

/**
 * Strip `undefined` object properties and normalize non-lossless numbers (`-0`, `NaN`, `Infinity`)
 * so every tool result satisfies DSH's strict lossless-JSON session log validation.
 */
export function toLosslessJson(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) {
    return value.map(item => (item === undefined ? null : toLosslessJson(item)))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val === undefined) continue
      out[key] = toLosslessJson(val)
    }
    return out
  }
  return String(value)
}

function asObj(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  return input as Record<string, unknown>
}

function asStringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  return input
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map(item => item.trim())
}

function scorePluginMatch(plugin: CatalogPluginRecord, terms: readonly string[]): {
  readonly matchedTerms: number
  readonly score: number
} {
  if (terms.length === 0) return { matchedTerms: 0, score: 1 }

  const idLower = plugin.pluginId.toLowerCase()
  const modLower = plugin.moduleName.toLowerCase()
  const displayLower = plugin.displayName.toLowerCase()
  const descLower = plugin.description.toLowerCase()
  const aliasLowers = plugin.aliases.map(a => a.toLowerCase())
  const toolLowers = plugin.tools.map(t => ({
    name: t.name.toLowerCase(),
    summary: t.summary.toLowerCase(),
  }))

  let matchedTerms = 0
  let totalScore = 0

  for (const term of terms) {
    let bestTermScore = 0
    if (idLower === term || modLower === term || displayLower === term || aliasLowers.includes(term)) {
      bestTermScore = Math.max(bestTermScore, 100)
    } else {
      if (displayLower.startsWith(term) || aliasLowers.some(a => a.startsWith(term))) {
        bestTermScore = Math.max(bestTermScore, 75)
      }
      if (idLower.includes(term) || modLower.includes(term) || displayLower.includes(term) || aliasLowers.some(a => a.includes(term))) {
        bestTermScore = Math.max(bestTermScore, 60)
      }
      if (toolLowers.some(t => t.name === term)) {
        bestTermScore = Math.max(bestTermScore, 80)
      } else if (toolLowers.some(t => t.name.includes(term))) {
        bestTermScore = Math.max(bestTermScore, 45)
      }
      if (descLower.includes(term)) {
        bestTermScore = Math.max(bestTermScore, 25)
      }
      if (toolLowers.some(t => t.summary.includes(term))) {
        bestTermScore = Math.max(bestTermScore, 20)
      }
    }

    if (bestTermScore > 0) {
      matchedTerms++
      totalScore += bestTermScore
    }
  }

  return { matchedTerms, score: totalScore }
}

/**
 * Render minimal system-prompt guidance for the viewing session (FR-3.2).
 * Returns empty string (`""`, 0 tokens) when there are no unactivated managed plugins
 * or when `tool_manager_search` is unavailable in the viewing step (e.g. tool-less chat preset).
 */
export function buildSessionGuidanceText(
  catalog: PluginCatalog,
  sessionManager: SessionManager,
  context?: PromptAssembleContextLike,
): string {
  // If toolStep declarations are present and offer neither tool_manager_search nor run_code (PTC),
  // the current preset has no access to tool_manager_search — emit zero guidance tokens.
  const declared = context?.toolStep?.declarations
  if (Array.isArray(declared)) {
    const canCallMetaTool = declared.some(d => d.name === META_TOOL_SEARCH || d.name === 'run_code')
    if (!canCallMetaTool) return ''
  }

  const sessionId = context?.session?.id
    ?? (context?.agent ? getAgentSessionId(context.agent) : undefined)
    ?? (typeof (context?.scope as any)?.id === 'string' ? (context?.scope as any).id : undefined)

  const unactivated = catalog
    .listManagedPlugins(true)
    .filter(p => !sessionManager.isPluginActivatedInSession(sessionId, p.pluginId))

  if (unactivated.length === 0) return ''

  const items = unactivated.map(p => {
    const aliasText = p.aliases.length > 0 ? ` (${p.aliases.slice(0, 4).join(', ')})` : ''
    return `- ${p.displayName}${aliasText}`
  })

  return [
    '## Managed Plugin Tools (On-Demand)',
    'The following enabled plugins currently have their tools hidden to keep context focused:',
    ...items,
    `When a user request needs capabilities from these plugins, call \`${META_TOOL_SEARCH}\` to discover relevant tools and \`${META_TOOL_ENABLE}\` to activate the plugin for this session; its real tools will be directly available on the next step.`,
  ].join('\n')
}

export function registerToolManagerTools(
  ctx: MetaToolsHostContext,
  catalog: PluginCatalog,
  sessionManager: SessionManager,
): void {
  const searchTool = {
    name: META_TOOL_SEARCH,
    host: 'independent' as const,
    description: 'Search managed plugins whose Agent tools are hidden by default. Pass keywords (space-separated) or an empty string to list all managed plugins with concise tool summaries (without full parameter schemas).',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search keywords (space-separated multi-term supported). Pass "" to list all managed plugins.',
        },
        includeActivated: {
          type: 'boolean',
          description: 'Whether to include managed plugins already activated in this session (default true).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args: unknown, value: unknown) {
        return [{
          type: 'text' as const,
          text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
        }]
      },
    },
    isConcurrencySafe(): boolean {
      return true
    },
    presentCall(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const q = typeof args.query === 'string' ? args.query.trim() : ''
      return {
        card: 'generic' as const,
        title: META_TOOL_SEARCH,
        subtitle: q ? `query: "${q}"` : 'list all managed plugins',
      }
    },
    async execute(rawArgs: unknown, exec: ToolRunContextLike) {
      const args = asObj(rawArgs)
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      const includeActivated = args.includeActivated !== false
      const sessionId = exec.agent ? getAgentSessionId(exec.agent) : undefined

      const allManaged = catalog.listManagedPlugins(true)
      const candidates = allManaged.filter(p => {
        const activated = sessionManager.isPluginActivatedInSession(sessionId, p.pluginId)
        return includeActivated || !activated
      })

      const terms = query
        ? query.toLowerCase().split(/\s+/).filter(Boolean)
        : []

      let matched: Array<{ plugin: CatalogPluginRecord; score: number; matchedTerms: number }>
      if (terms.length === 0) {
        matched = candidates.map(plugin => ({ plugin, score: 1, matchedTerms: 0 }))
      } else {
        const scored = candidates
          .map(plugin => ({ plugin, ...scorePluginMatch(plugin, terms) }))
          .filter(item => item.matchedTerms > 0)

        // Prefer plugins matching ALL terms; if none match all terms, fall back to partial matches ranked by matchedTerms then score.
        const allTermMatches = scored.filter(item => item.matchedTerms === terms.length)
        matched = allTermMatches.length > 0 ? allTermMatches : scored
      }

      matched.sort((a, b) => {
        if (b.matchedTerms !== a.matchedTerms) return b.matchedTerms - a.matchedTerms
        if (b.score !== a.score) return b.score - a.score
        const aAct = sessionManager.isPluginActivatedInSession(sessionId, a.plugin.pluginId)
        const bAct = sessionManager.isPluginActivatedInSession(sessionId, b.plugin.pluginId)
        if (aAct !== bAct) return aAct ? 1 : -1
        return a.plugin.displayName.localeCompare(b.plugin.displayName)
      })

      return toLosslessJson({
        query,
        totalManaged: allManaged.length,
        matchedCount: matched.length,
        plugins: matched.map(({ plugin }) => ({
          pluginId: plugin.pluginId,
          moduleName: plugin.moduleName,
          displayName: plugin.displayName,
          aliases: [...plugin.aliases],
          activated: sessionManager.isPluginActivatedInSession(sessionId, plugin.pluginId),
          description: plugin.description,
          toolCount: plugin.tools.length,
          tools: plugin.tools.map(t => ({
            name: t.name,
            summary: t.summary,
          })),
        })),
      })
    },
  }

  const enableTool = {
    name: META_TOOL_ENABLE,
    host: 'independent' as const,
    description: 'Activate one or more managed plugins for the current session so their real tools become directly callable starting on the next step. Activation is always at the owning plugin granularity (passing a tool name activates its entire owning plugin).',
    parameters: {
      type: 'object',
      properties: {
        plugins: {
          type: 'array',
          items: { type: 'string' },
          description: 'Managed plugin IDs, package names, display names, or aliases to enable.',
        },
        tools: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tool names whose owning managed plugin(s) should be enabled (enables all tools of the owning plugin).',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args: unknown, value: unknown) {
        return [{
          type: 'text' as const,
          text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
        }]
      },
    },
    isConcurrencySafe(): boolean {
      return false
    },
    presentCall(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const targets = [...asStringArray(args.plugins), ...asStringArray(args.tools)]
      return {
        card: 'generic' as const,
        title: META_TOOL_ENABLE,
        subtitle: targets.length > 0 ? targets.join(', ') : 'enable managed plugins',
      }
    },
    async execute(rawArgs: unknown, exec: ToolRunContextLike) {
      const args = asObj(rawArgs)
      const pluginQueries = asStringArray(args.plugins)
      const toolQueries = asStringArray(args.tools)

      if (pluginQueries.length === 0 && toolQueries.length === 0) {
        throw new Error('Provide at least one item in "plugins" or "tools".')
      }
      if (!exec.agent) {
        throw new Error('Cannot activate managed plugins without an active agent session context.')
      }

      const resolvedPlugins = new Map<string, CatalogPluginRecord>()
      const unmatchedPlugins: string[] = []
      const unmatchedTools: string[] = []

      for (const pq of pluginQueries) {
        const found = catalog.resolveManagedPlugin(pq)
        if (found) {
          resolvedPlugins.set(found.pluginId, found)
        } else {
          unmatchedPlugins.push(pq)
        }
      }

      for (const tq of toolQueries) {
        const found = catalog.findManagedPluginByTool(tq)
        if (found) {
          resolvedPlugins.set(found.pluginId, found)
        } else {
          unmatchedTools.push(tq)
        }
      }

      const newlyEnabled: Array<{ pluginId: string; displayName: string; tools: string[] }> = []
      const alreadyEnabled: Array<{ pluginId: string; displayName: string; tools: string[] }> = []
      const disabled: Array<{ pluginId: string; displayName: string }> = []

      for (const plugin of resolvedPlugins.values()) {
        if (!plugin.enabled) {
          disabled.push({
            pluginId: plugin.pluginId,
            displayName: plugin.displayName,
          })
          continue
        }

        const outcome = sessionManager.enablePluginForAgent(exec.agent, plugin.pluginId)
        const summary = {
          pluginId: plugin.pluginId,
          displayName: plugin.displayName,
          tools: [...plugin.toolNames],
        }
        if (outcome.newlyEnabled) {
          newlyEnabled.push(summary)
        } else {
          alreadyEnabled.push(summary)
        }
      }

      return toLosslessJson({
        newlyEnabled,
        alreadyEnabled,
        disabled,
        unmatched: {
          plugins: unmatchedPlugins,
          tools: unmatchedTools,
        },
        note: newlyEnabled.length > 0
          ? 'The newly enabled plugins\' real tools are now unlocked for this session and directly callable starting on the next step.'
          : alreadyEnabled.length > 0
            ? 'Requested plugin(s) were already enabled in this session; their real tools are directly callable.'
            : 'No managed plugins were enabled. Check unmatched or disabled items.',
      })
    },
  }

  ctx.effect(() => ctx.tools.register(searchTool), `dsh-tool-manager: register ${META_TOOL_SEARCH}`)
  ctx.effect(() => ctx.tools.register(enableTool), `dsh-tool-manager: register ${META_TOOL_ENABLE}`)

  // Register per-session dynamic guidance section on `systemPrompt` whenever available (FR-3.2).
  const mountGuidance = (systemPrompt: SystemPromptServiceLike, scope: { effect(cb: () => (() => void) | void, label?: string): void }) => {
    const baseOrder = typeof systemPrompt.getSectionOrder === 'function'
      ? systemPrompt.getSectionOrder('MCP_SERVERS') + 50
      : 3150
    scope.effect(
      () => systemPrompt.section({
        name: `tool:${META_TOOL_SEARCH}`,
        order: baseOrder,
        interpolate: false,
        text: (context: PromptAssembleContextLike) => buildSessionGuidanceText(catalog, sessionManager, context),
      }),
      `dsh-tool-manager: guidance ${META_TOOL_SEARCH}`,
    )
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], (scope: any) => {
      if (scope?.systemPrompt && typeof scope.systemPrompt.section === 'function') {
        mountGuidance(scope.systemPrompt, scope)
      }
    })
  } else {
    const sp = ctx.get?.('systemPrompt') as SystemPromptServiceLike | undefined
    if (sp && typeof sp.section === 'function') {
      mountGuidance(sp, ctx)
    }
  }
}
