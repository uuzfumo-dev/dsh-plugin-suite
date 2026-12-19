/**
 * Host Cordis plugin entry point for `dsh-experiment-workbench`.
 *
 * Capabilities:
 * 1. Local SQLite persistence (`$DSH_HOME/plugins-data/dsh-experiment-workbench/workbench.db`) +
 *    artifact/snapshot storage + crash/restart `needs_verification` recovery.
 * 2. Host permission & independent shell coverage inspection (PRD Section 4.1).
 * 3. Agent tools (`experiment_*`) strictly without approval/execution privileges.
 * 4. Owner-only same-origin HTTP API (`/api/dsh-experiment-workbench` & `/export`).
 * 5. Optional Cordis event broadcasts (`experiment-workbench/event`) + optional `dsh-tool-manager` V1 integration.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findNextExperimentFieldRef } from './shared/ref-format.ts'
import { PLUGIN_NAME, type HostCoverageInfo } from './shared/types.ts'
import { createWorkbenchHttpRoutes } from './host/http.ts'
import { WorkbenchService } from './host/service.ts'
import { resolveDefaultDataDir, WorkbenchStore } from './host/store.ts'
import { registerWorkbenchTools, WORKBENCH_TOOL_NAMES } from './host/tools.ts'

export const name = PLUGIN_NAME
export const inject = ['tools']

export interface WorkbenchPluginConfig {
  readonly dataDir?: string
}

export interface WorkbenchHostContext {
  readonly tools: {
    register(tool: any): () => void
    getAll?(scope?: unknown): readonly { readonly name: string }[]
    readonly names?: Iterable<string> | ((scope?: unknown) => unknown)
    list?(): readonly { readonly name: string }[]
  }
  get?(serviceName: string): any
  emit?(event: string, ...args: any[]): void
  effect(callback: () => (() => void) | void, label?: string): void
  inject?(deps: readonly string[], callback: (scope: any) => void): unknown
  logger?(name?: string): { warn?(...args: unknown[]): void; info?(...args: unknown[]): void }
}

function resolvePluginRootDir(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    // Works from both `src/index.ts` and bundled `dist/index.js`
    return path.resolve(here, '..')
  } catch {
    return process.cwd()
  }
}

function resolveDataDir(ctx: WorkbenchHostContext, config: WorkbenchPluginConfig): string {
  if (typeof config.dataDir === 'string' && config.dataDir.trim()) {
    return config.dataDir.trim()
  }
  const dshHomePath = ctx.get?.('dshHomePath')
  if (typeof dshHomePath === 'function') {
    try {
      const resolved = dshHomePath('plugins-data', PLUGIN_NAME)
      if (typeof resolved === 'string' && resolved.trim()) return resolved.trim()
    } catch {
      // fall through
    }
  }
  return resolveDefaultDataDir()
}

function inspectHostCoverage(ctx: WorkbenchHostContext): HostCoverageInfo {
  const shellToolPatterns = /^(bash|run_command|shell|terminal|pwsh|powershell|exec|run_code|cua_run_code)/i
  const detectedSet = new Set<string>()
  const collectName = (toolName: unknown) => {
    if (typeof toolName === 'string' && shellToolPatterns.test(toolName)) {
      detectedSet.add(toolName)
    }
  }
  try {
    if (typeof ctx.tools?.getAll === 'function') {
      for (const tool of ctx.tools.getAll()) collectName(tool?.name)
    }
    if (typeof ctx.tools?.names === 'function') {
      const res: any = ctx.tools.names()
      if (Array.isArray(res)) {
        for (const n of res) collectName(n)
      } else if (res && typeof res === 'object') {
        for (const key of ['known', 'visible', 'declared']) {
          if (res[key] && typeof res[key][Symbol.iterator] === 'function') {
            for (const n of res[key]) collectName(n)
          }
        }
      }
    } else if (ctx.tools?.names && typeof (ctx.tools.names as any)[Symbol.iterator] === 'function') {
      for (const n of ctx.tools.names as Iterable<string>) collectName(n)
    }
    const list = ctx.tools?.list?.()
    if (Array.isArray(list)) {
      for (const tool of list) collectName(tool?.name)
    }
  } catch {
    // ignore tool enumeration errors
  }
  const detectedShellTools = [...detectedSet].sort()

  let permissionPreset: string | null = null
  try {
    const perm = ctx.get?.('permission') ?? ctx.get?.('permissionPresets')
    if (typeof perm?.currentPreset === 'string') permissionPreset = perm.currentPreset
    else if (typeof perm?.getDefaultPreset === 'function') permissionPreset = perm.getDefaultPreset() ?? null
  } catch {
    permissionPreset = null
  }

  const independentShellAvailable = detectedShellTools.length > 0
  const summary = independentShellAvailable
    ? `工作台仅覆盖托管实验入口；检测到宿主开放了独立执行工具（${detectedShellTools.slice(0, 4).join(', ')}），通过独立终端绕过工作台运行的代码不受本插件全局拦截，且不会获得「事前已批准」标记。`
    : '未检测到开放的独立终端工具；实验执行受限于工作台托管入口，所有托管运行均须经研究者批准并核对快照。'

  return {
    managedOnly: true,
    independentShellAvailable,
    detectedShellTools,
    permissionPreset,
    summary,
  }
}

export function apply(ctx: WorkbenchHostContext, config: WorkbenchPluginConfig = {}): void {
  const logger = typeof ctx.logger === 'function' ? ctx.logger(PLUGIN_NAME) : undefined
  const warn = (message: string) => {
    if (typeof logger?.warn === 'function') logger.warn(message)
    else console.warn(`[${PLUGIN_NAME}] ${message}`)
  }

  const store = new WorkbenchStore(resolveDataDir(ctx, config))
  const service = new WorkbenchService({
    store,
    pluginRootDir: resolvePluginRootDir(),
    coverageProvider: {
      inspectHostCoverage: () => inspectHostCoverage(ctx),
    },
    eventBus: typeof ctx.emit === 'function'
      ? { emit: (eventName, payload) => ctx.emit!(eventName, payload) }
      : undefined,
  })

  ctx.effect(() => () => {
    service.dispose()
    store.close()
  }, `${PLUGIN_NAME}: lifecycle-cleanup`)

  // Register Agent tools (strictly non-approving & non-executing)
  registerWorkbenchTools(ctx, service)

  // Mount owner-only HTTP routes whenever `webServer` is available
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scope: any) => {
      const routes = createWorkbenchHttpRoutes(service)
      for (const route of routes) {
        scope.effect(
          () => scope.webServer.register(route),
          `${PLUGIN_NAME}: http ${route.path}`,
        )
      }
    })

    // Optional collaborative integration with `dsh-tool-manager` (zero hard dependency)
    ctx.inject(['toolManager'], (scope: any) => {
      try {
        const manager = scope.toolManager
        if (manager?.protocolVersion === 1 && Array.isArray(manager.capabilities) && manager.capabilities.includes('syncTextMatcher')) {
          const reg = manager.tryRegisterContribution({
            protocolVersion: 1,
            displayName: '实验工作台',
            aliases: ['experiment', 'workbench', '实验', '实验工作台'],
            description: '实验方案起草、修订、追问答复与证据解读工具',
            toolNames: [...WORKBENCH_TOOL_NAMES],
            matchMessage: ({ text }: { text: string }) => findNextExperimentFieldRef(text) !== undefined,
          })
          if (reg?.ok && typeof reg.dispose === 'function') {
            scope.effect(() => reg.dispose, `${PLUGIN_NAME}: tool-manager-contribution`)
          }
        }
      } catch (err) {
        warn(`Optional dsh-tool-manager registration skipped: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
  }
}

export { WorkbenchService, WorkbenchStore }
