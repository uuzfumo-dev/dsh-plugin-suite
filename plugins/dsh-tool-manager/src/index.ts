/**
 * Host entry point for `dsh-tool-manager` (pure external Cordis plugin).
 *
 * Capabilities:
 * 1. Reversible Layer-1 observer on `ctx.tools` (`register` / `include`) via `Symbol.for('cordis.original')`.
 * 2. Optional Cordis Service `ctx.toolManager` (`registerContribution`) for collaborative custom-reference sync.
 * 3. Per-session tool isolation (`agent.ctx.tools.restrict`), synchronous pre-step unlock on `agent/inbox/claimed`,
 *    session resume persistence, and configurable Subagent inheritance policy.
 * 4. 2 permanent meta-tools (`tool_manager_search`, `tool_manager_enable`) + minimal per-session guidance;
 *    ZERO proxy execution tools.
 * 5. Owner-only HTTP RPC route (`/api/dsh-tool-manager`) mounted whenever `webServer` is available.
 */
import {
  PLUGIN_NAME,
  TOOL_MANAGER_SERVICE_NAME,
  type AgentLike,
  type ManagedPluginContribution,
  type ManagedPluginReferenceMatchInput,
  type ToolManagerService,
  type UserMessageLike,
} from './shared/types.ts'
import { PluginCatalog, type PluginPackagesLike } from './host/catalog.ts'
import { createToolManagerHttpRoute } from './host/http.ts'
import { ToolsOwnershipObserver, type LoaderLike, type ToolsServiceLike } from './host/observer.ts'
import { ContributionRegistry } from './host/service.ts'
import { SessionManager } from './host/session-manager.ts'
import { resolveDefaultDataDir, ToolManagerStore } from './host/store.ts'
import { registerToolManagerTools } from './host/tools.ts'

export const name = PLUGIN_NAME
export const inject = ['tools']

export type {
  ManagedPluginContribution,
  ManagedPluginReferenceMatchInput,
  ToolManagerService,
}
export { TOOL_MANAGER_SERVICE_NAME }

export interface ToolManagerPluginConfig {
  readonly dataDir?: string
}

export interface ToolManagerHostContext {
  readonly tools: ToolsServiceLike
  readonly fiber?: unknown
  get?(serviceName: string): any
  provide?(serviceName: string, value: unknown): () => void
  on?(event: string, listener: (...args: any[]) => any, options?: { global?: boolean; prepend?: boolean }): () => void
  effect(callback: () => (() => void) | void, label?: string): void
  inject?(deps: readonly string[], callback: (scope: any) => void): unknown
  logger?(name?: string): { warn?(...args: unknown[]): void; info?(...args: unknown[]): void }
}

function resolveDataDir(ctx: ToolManagerHostContext, config: ToolManagerPluginConfig): string {
  if (typeof config.dataDir === 'string' && config.dataDir.trim()) {
    return config.dataDir.trim()
  }
  const dshHomePath = ctx.get?.('dshHomePath')
  if (typeof dshHomePath === 'function') {
    try {
      const resolved = dshHomePath('plugins-data', PLUGIN_NAME)
      if (typeof resolved === 'string' && resolved.trim()) {
        return resolved.trim()
      }
    } catch {
      // fall through
    }
  }
  return resolveDefaultDataDir()
}

export function apply(ctx: ToolManagerHostContext, config: ToolManagerPluginConfig = {}): void {
  const logger = typeof ctx.logger === 'function' ? ctx.logger(PLUGIN_NAME) : undefined
  const warn = (message: string) => {
    if (typeof logger?.warn === 'function') {
      logger.warn(message)
    } else {
      console.warn(`[${PLUGIN_NAME}] ${message}`)
    }
  }

  const getLoader = (): LoaderLike | undefined => ctx.get?.('loader') as LoaderLike | undefined
  const getPluginPackages = (): PluginPackagesLike | undefined => ctx.get?.('pluginPackages') as PluginPackagesLike | undefined
  const getTools = (): ToolsServiceLike | undefined => ctx.tools

  let selfEntryId: string | undefined
  try {
    const loader = getLoader()
    if (loader?.locate && ctx.fiber) {
      selfEntryId = loader.locate(ctx.fiber)
    }
  } catch {
    selfEntryId = undefined
  }

  const store = new ToolManagerStore(resolveDataDir(ctx, config), warn)

  let catalog!: PluginCatalog
  let sessionManager!: SessionManager

  const observer = new ToolsOwnershipObserver({
    tools: ctx.tools,
    locateOwner: (callerCtx) => catalog.locateContextOwner(callerCtx),
    selfEntryId,
    onOwnershipChanged: (entryId, moduleName) => {
      catalog.syncObservedEntryToCache(entryId, moduleName)
      sessionManager.reconcileAllAgents()
    },
    warn,
  })

  const contributions = new ContributionRegistry({
    locateCaller: (callerCtx) => catalog.locateContextOwner(callerCtx),
    onChange: () => {
      sessionManager.reconcileAllAgents()
    },
    warn,
  })

  catalog = new PluginCatalog({
    getLoader,
    getPluginPackages,
    getTools,
    store,
    observer,
    contributions,
    selfEntryId,
    warn,
    onCatalogChanged: () => {
      sessionManager?.reconcileAllAgents()
    },
  })

  sessionManager = new SessionManager({
    store,
    catalog,
    contributions,
    warn,
  })

  // 1. Install Layer-1 reversible observer (restores ToolsService on unload).
  ctx.effect(() => observer.install(), `${PLUGIN_NAME}: tools-observer`)

  // 2. Expose optional Cordis service `ctx.toolManager` (FR-5).
  if (typeof ctx.provide === 'function') {
    const serviceObj = contributions.createCordisService(ctx)
    ctx.provide(TOOL_MANAGER_SERVICE_NAME, serviceObj)
  }

  // 3. Release all active restrictions & flush timers cleanly on unload (AC-9).
  ctx.effect(() => () => {
    sessionManager.dispose()
    contributions.clear()
    store.dispose()
  }, `${PLUGIN_NAME}: lifecycle-cleanup`)

  // 4. Hook Agent & Tools lifecycle events (FR-2, FR-4, FR-5, FR-6).
  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', (payload: { agent?: AgentLike } | undefined) => {
      try {
        if (payload?.agent) {
          sessionManager.handleAgentCreated(payload.agent)
        }
      } catch (err) {
        warn(`agent/created handler failed (isolated): ${err instanceof Error ? err.message : String(err)}`)
      }
      return undefined
    }, { global: true })

    ctx.on('agent/disposed', (payload: { agent?: AgentLike } | undefined) => {
      try {
        if (payload?.agent) {
          sessionManager.handleAgentDisposed(payload.agent)
        }
      } catch (err) {
        warn(`agent/disposed handler failed (isolated): ${err instanceof Error ? err.message : String(err)}`)
      }
    }, { global: true })

    ctx.on('agent/inbox/claimed', (payload: { agent?: AgentLike; message?: UserMessageLike } | undefined) => {
      if (payload?.agent && payload?.message) {
        sessionManager.handleInboxClaimed(payload.agent, payload.message)
      }
    }, { global: true })

    // Never throw inside `tools/change` listeners (ToolsService treats listener errors as fatal).
    ctx.on('tools/change', () => {
      try {
        sessionManager.reconcileAllAgents()
      } catch (err) {
        warn(`tools/change reconciliation failed (isolated): ${err instanceof Error ? err.message : String(err)}`)
      }
    }, { global: true })
  }

  // Adopt any already-live agents (e.g. when `dsh-tool-manager` is hot-loaded into an active profile).
  try {
    const existingAgents = ctx.get?.('agents')?.list?.()
    if (Array.isArray(existingAgents)) {
      for (const agent of existingAgents) {
        if (agent) sessionManager.handleAgentCreated(agent as AgentLike)
      }
    }
  } catch (err) {
    warn(`Failed to adopt pre-existing agents: ${err instanceof Error ? err.message : String(err)}`)
  }

  // 5. Register the 2 permanent meta-tools + per-session minimal guidance (FR-3).
  registerToolManagerTools(ctx, catalog, sessionManager)

  // 6. Mount owner-only HTTP management API whenever WebServer is present (FR-1.3).
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scope: any) => {
      const route = createToolManagerHttpRoute({ store, catalog, sessionManager })
      scope.effect(
        () => scope.webServer.register(route),
        `${PLUGIN_NAME}: http ${route.path}`,
      )
    })
  }
}
