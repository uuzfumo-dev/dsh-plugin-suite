/**
 * Per-Session / Per-Agent Tool Isolation & Synchronous Pre-Step Activation Manager (FR-2, FR-4, FR-5, FR-6).
 *
 * Guarantees:
 * - Hides managed plugins' inherited tools per `(agent, pluginId)` via `agent.ctx.tools.restrict({ deny })`.
 * - Activates matched plugins SYNCHRONOUSLY inside `agent/inbox/claimed` (5ms target, no disk/network I/O)
 *   before `ToolStep.capture()` & `systemPrompt.assemble()` run, so tools are callable on Step 1.
 * - Persists activated plugin IDs per session in `sessions.json` for seamless resume.
 * - Implements configurable Subagent inheritance policy (off by default; snapshot on creation when on).
 * - Reconciles active agents dynamically on config changes, re-indexing, plugin disable/unload, or `tools/change`.
 * - Disposes ALL restriction handles cleanly on `agent/disposed` and on plugin unload (zero residue, AC-9).
 */
import { findAllPluginRefs } from '../shared/ref-format.ts'
import type { AgentLike, UserMessageLike } from '../shared/types.ts'
import type { CatalogPluginRecord, PluginCatalog } from './catalog.ts'
import { MATCH_BUDGET_MS, type ContributionRegistry } from './service.ts'
import type { ToolManagerStore } from './store.ts'

interface PluginRestrictionHandle {
  readonly denyKey: string
  readonly tools: readonly string[]
  readonly dispose: () => void
}

interface ManagedAgentState {
  readonly agent: AgentLike
  readonly sessionId: string
  readonly restrictions: Map<string, PluginRestrictionHandle>
}

export function extractUserMessageText(message: UserMessageLike | undefined): string {
  if (!message) return ''
  const { content } = message
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

export function getAgentSessionId(agent: AgentLike): string {
  if (typeof agent.session?.id === 'string' && agent.session.id.trim()) {
    return agent.session.id.trim()
  }
  return agent.id
}

export interface SessionManagerDeps {
  readonly store: ToolManagerStore
  readonly catalog: PluginCatalog
  readonly contributions: ContributionRegistry
  readonly warn?: (message: string) => void
}

export class SessionManager {
  private readonly store: ToolManagerStore
  private readonly catalog: PluginCatalog
  private readonly contributions: ContributionRegistry
  private readonly warn: (message: string) => void

  private readonly activeAgents = new Map<string, ManagedAgentState>()
  private reconcilingDepth = 0
  private disposed = false

  constructor(deps: SessionManagerDeps) {
    this.store = deps.store
    this.catalog = deps.catalog
    this.contributions = deps.contributions
    this.warn = deps.warn ?? (() => {})
  }

  getActiveSessionCount(): number {
    return this.activeAgents.size
  }

  isPluginActivatedInSession(sessionId: string | undefined, pluginId: string): boolean {
    if (!sessionId) return false
    return this.store.getSessionActivatedPlugins(sessionId).includes(pluginId)
  }

  getActivatedPluginIds(sessionId: string | undefined): readonly string[] {
    if (!sessionId) return []
    return this.store.getSessionActivatedPlugins(sessionId)
  }

  /**
   * Called on `agent/created` (runs serially before the first turn starts).
   * Handles resume persistence and subagent inheritance policy, then applies initial restrictions.
   */
  handleAgentCreated(agent: AgentLike): void {
    if (this.disposed || !agent) return
    const sessionId = getAgentSessionId(agent)
    if (!sessionId) return

    // Subagent inheritance policy (FR-6.3 & AC-10):
    // Only applies when this session does not already have its own persisted activation record.
    if (!this.store.hasSessionRecord(sessionId)) {
      const header = agent.session?.header
      const isSubagent = header?.origin === 'subagent'
      const parentSessionId = typeof header?.parentSession === 'string' ? header.parentSession.trim() : ''
      if (isSubagent && parentSessionId && this.store.getSubagentInheritParentActivations()) {
        const parentSnapshot = this.store.getSessionActivatedPlugins(parentSessionId)
        if (parentSnapshot.length > 0) {
          this.store.setSessionActivatedPluginsSync(sessionId, parentSnapshot)
        }
      }
    }

    let state = this.activeAgents.get(sessionId)
    if (state && state.agent !== agent) {
      // Previous agent instance for same session wasn't disposed yet; clean up stale handles.
      this.releaseAllRestrictionsForState(state)
      state = undefined
    }
    if (!state) {
      state = {
        agent,
        sessionId,
        restrictions: new Map(),
      }
      this.activeAgents.set(sessionId, state)
    }

    this.reconcileAgent(state)
  }

  /**
   * Called on `agent/disposed`: releases in-memory handles while keeping persisted session activations for resume.
   */
  handleAgentDisposed(agent: AgentLike): void {
    if (!agent) return
    const sessionId = getAgentSessionId(agent)
    const state = this.activeAgents.get(sessionId)
    if (!state) return
    if (state.agent !== agent) return
    this.releaseAllRestrictionsForState(state)
    this.activeAgents.delete(sessionId)
  }

  /**
   * Called synchronously on `agent/inbox/claimed` BEFORE `ToolStep.capture()` & `systemPrompt.assemble()`.
   * Strictly synchronous, zero blocking I/O, and fully fault-isolated (FR-4, FR-5, FR-6).
   */
  handleInboxClaimed(agent: AgentLike, message: UserMessageLike): readonly string[] {
    if (this.disposed || !agent || !message) return []

    try {
      const sessionId = getAgentSessionId(agent)
      if (!sessionId) return []

      // Ensure agent is tracked even if it existed prior to plugin hot-load.
      if (!this.activeAgents.has(sessionId)) {
        this.handleAgentCreated(agent)
      }

      const managedEnabled = this.catalog.listManagedPlugins(true)
      const managedById = new Map<string, CatalogPluginRecord>()
      for (const plugin of managedEnabled) {
        managedById.set(plugin.pluginId, plugin)
      }
      // Changes inside an included registry may not emit tools/change. Align this
      // agent's restrictions with the same snapshot used for matching below.
      const state = this.activeAgents.get(sessionId)
      if (state && !this.reconcilingDepth) {
        this.withReconcileGuard(() => this.reconcileAgentWithMap(state, managedById))
      }
      const text = extractUserMessageText(message)
      if (!text || managedEnabled.length === 0) return []

      const alreadyActivated = new Set(this.store.getSessionActivatedPlugins(sessionId))
      const toActivate = new Set<string>()

      // 1. FR-4: Structured `@` chip markers ONLY (`[dsh-plugin:<pluginId> | <displayName>]`).
      // Never performs heuristic plain-text `@word` parsing (AC-3).
      const refs = findAllPluginRefs(text)
      for (const ref of refs) {
        const target = managedById.get(ref.pluginId)
        if (target) {
          toActivate.add(target.pluginId)
        }
      }

      // 2. FR-5: Optional collaborative `matchMessage` hooks for managed, not-yet-activated plugins.
      const deadline = performance.now() + MATCH_BUDGET_MS
      for (const plugin of managedEnabled) {
        if (alreadyActivated.has(plugin.pluginId) || toActivate.has(plugin.pluginId)) {
          continue
        }
        if (!plugin.hasCustomRefMatcher) continue
        if (performance.now() >= deadline) {
          this.warn('Collaborative matchMessage budget exhausted; skipping remaining matchers for this message')
          break
        }
        if (this.contributions.matchMessageForPlugin(plugin.pluginId, text, deadline)) {
          toActivate.add(plugin.pluginId)
        }
      }

      // 3. Synchronously unlock all matched plugins before ToolStep.capture().
      const unlocked: string[] = []
      for (const pluginId of toActivate) {
        const res = this.enablePluginForAgent(agent, pluginId)
        if (res.newlyEnabled) {
          unlocked.push(pluginId)
        }
      }
      return unlocked
    } catch (err) {
      this.warn(`Unexpected error in agent/inbox/claimed handler (isolated): ${err instanceof Error ? err.message : String(err)}`)
      return []
    }
  }

  /**
   * Synchronously enables a managed plugin's entire tool group for a single agent/session.
   * Idempotent; persists asynchronously in background.
   */
  enablePluginForAgent(
    agent: AgentLike,
    pluginId: string,
  ): { readonly newlyEnabled: boolean } {
    const sessionId = getAgentSessionId(agent)
    const id = pluginId.trim()
    if (!sessionId || !id) return { newlyEnabled: false }

    const addedToStore = this.store.addSessionActivatedPlugin(sessionId, id)
    let liftedRestriction = false

    const state = this.activeAgents.get(sessionId)
    if (state) {
      const handle = state.restrictions.get(id)
      if (handle) {
        state.restrictions.delete(id)
        liftedRestriction = true
        this.withReconcileGuard(() => {
          this.safeDisposeHandle(handle, id)
        })
      }
    }

    return { newlyEnabled: addedToStore || liftedRestriction }
  }

  /**
   * Reconcile tool restrictions for all active agents (e.g. after config update,
   * plugin disable/unload, hot-reload adding new tools, or `tools/change`).
   * Safe to call from `tools/change` listeners: ignores self-induced re-entrant calls and never throws.
   */
  reconcileAllAgents(): void {
    if (this.disposed || this.reconcilingDepth > 0) return
    const managedEnabled = this.catalog.listManagedPlugins(true)
    const managedMap = new Map<string, CatalogPluginRecord>()
    for (const plugin of managedEnabled) {
      managedMap.set(plugin.pluginId, plugin)
    }

    this.withReconcileGuard(() => {
      for (const state of this.activeAgents.values()) {
        this.reconcileAgentWithMap(state, managedMap)
      }
    })
  }

  private reconcileAgent(state: ManagedAgentState): void {
    if (this.disposed || this.reconcilingDepth > 0) return
    const managedEnabled = this.catalog.listManagedPlugins(true)
    const managedMap = new Map<string, CatalogPluginRecord>()
    for (const plugin of managedEnabled) {
      managedMap.set(plugin.pluginId, plugin)
    }
    this.withReconcileGuard(() => {
      this.reconcileAgentWithMap(state, managedMap)
    })
  }

  private reconcileAgentWithMap(
    state: ManagedAgentState,
    managedMap: ReadonlyMap<string, CatalogPluginRecord>,
  ): void {
    const activated = new Set(this.store.getSessionActivatedPlugins(state.sessionId))

    // 1. Release restrictions for plugins that are no longer managed, are disabled,
    //    have been activated in this session, or have 0 known tools.
    for (const [pluginId, handle] of [...state.restrictions.entries()]) {
      const plugin = managedMap.get(pluginId)
      if (!plugin || activated.has(pluginId) || plugin.toolNames.length === 0) {
        state.restrictions.delete(pluginId)
        this.safeDisposeHandle(handle, pluginId)
      }
    }

    // 2. Apply or update restrictions for managed, enabled, unactivated plugins.
    const scopedTools = typeof state.agent.ctx?.get === 'function'
      ? state.agent.ctx.get('tools')
      : state.agent.ctx?.tools
    const restrictFn = scopedTools?.restrict
    if (typeof restrictFn !== 'function') return

    for (const [pluginId, plugin] of managedMap.entries()) {
      if (activated.has(pluginId)) continue
      if (plugin.toolNames.length === 0) continue

      const denyList = [...plugin.toolNames]
      const denyKey = denyList.join('\0')
      const existing = state.restrictions.get(pluginId)
      if (existing && existing.denyKey === denyKey) continue

      // Apply the new restriction BEFORE disposing the old one to prevent any transient leak window.
      let nextDispose: (() => void) | undefined
      try {
        nextDispose = scopedTools.restrict({ deny: denyList })
      } catch (err) {
        this.warn(`Failed to apply tools.restrict() for plugin "${pluginId}" on session "${state.sessionId}": ${err instanceof Error ? err.message : String(err)}`)
        continue
      }

      if (typeof nextDispose === 'function') {
        state.restrictions.set(pluginId, {
          denyKey,
          tools: denyList,
          dispose: nextDispose,
        })
        if (existing) {
          this.safeDisposeHandle(existing, pluginId)
        }
      }
    }
  }

  private withReconcileGuard(fn: () => void): void {
    this.reconcilingDepth++
    try {
      fn()
    } finally {
      this.reconcilingDepth--
    }
  }

  private releaseAllRestrictionsForState(state: ManagedAgentState): void {
    this.withReconcileGuard(() => {
      for (const [pluginId, handle] of [...state.restrictions.entries()]) {
        state.restrictions.delete(pluginId)
        this.safeDisposeHandle(handle, pluginId)
      }
    })
  }

  private safeDisposeHandle(handle: PluginRestrictionHandle, pluginId: string): void {
    try {
      handle.dispose()
    } catch (err) {
      this.warn(`Failed to dispose restriction for "${pluginId}": ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * Release every restriction on every active agent immediately on plugin unload (AC-9).
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const state of this.activeAgents.values()) {
      this.releaseAllRestrictionsForState(state)
    }
    this.activeAgents.clear()
  }
}
