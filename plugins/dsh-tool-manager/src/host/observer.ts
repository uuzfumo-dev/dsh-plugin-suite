/**
 * Layer 1 Ownership Discovery: Reversible live observer on DSH `ToolsService`.
 *
 * Wraps `register()` and `include()` on the underlying `ToolsService` target
 * (unwrapped via `Symbol.for('cordis.original')`) inside a Cordis `ctx.effect`
 * so Cordis's traceable proxy still binds `this.ctx` to the caller plugin's
 * shadowed Context. From `this.ctx.fiber` + `ctx.loader.locate(fiber)` we record
 * exact `entryId -> toolNames` ownership, and restore original methods cleanly
 * on unload with zero residue.
 */
import { isReservedToolName } from './protected-plugins.ts'

export const CORDIS_ORIGINAL = Symbol.for('cordis.original')

export interface ToolDefinitionLike {
  readonly name: string
  readonly description?: string
  readonly [key: string]: unknown
}

export interface ToolRegistrySourceLike {
  get?(name: string, scope?: unknown): ToolDefinitionLike | undefined
  getAll(scope?: unknown): readonly ToolDefinitionLike[]
}

export interface LoaderEntryLike {
  readonly id: string
  readonly disabled: boolean
  readonly options: {
    readonly id?: string
    readonly name: string
    readonly group?: boolean | null
    readonly config?: unknown
  }
  readonly parent?: {
    readonly tree?: {
      readonly ctx?: {
        readonly baseUrl?: string
      }
    }
  }
  readonly fiber?: {
    readonly uid?: number | null
    readonly state?: number
    update?(config?: unknown, noSave?: boolean): Promise<void> | void
    await?(): Promise<unknown>
  }
  init?(): Promise<unknown> | unknown
}

export interface LoaderLike {
  entries(): Iterable<LoaderEntryLike>
  locate?(fiber?: unknown): string | undefined
  resolve?(id: string): LoaderEntryLike | undefined
}

export interface ToolsServiceLike {
  register(tool: ToolDefinitionLike): () => void
  include?(registry: ToolRegistrySourceLike): () => void
  get?(name: string, scope?: unknown): ToolDefinitionLike | undefined
  getAll?(scope?: unknown): readonly ToolDefinitionLike[]
}

export interface OwnerLocation {
  readonly entryId: string
  readonly moduleName: string
}

export interface LiveToolSnapshot {
  readonly toolNames: readonly string[]
  readonly toolSummaries: Record<string, string>
}

export interface LiveOwnership {
  readonly byEntry: ReadonlyMap<string, LiveToolSnapshot>
  readonly names: ReadonlySet<string>
}

export function extractFirstLineSummary(description: string | undefined, maxLen = 160): string {
  if (!description) return ''
  const firstLine = description
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean) ?? ''
  if (firstLine.length <= maxLen) return firstLine
  return `${firstLine.slice(0, Math.max(1, maxLen - 1))}…`
}

export interface ToolsObserverOptions {
  readonly tools: ToolsServiceLike
  readonly locateOwner: (callerCtx: any) => OwnerLocation | undefined
  readonly selfEntryId?: string
  readonly onOwnershipChanged: (entryId: string, moduleName: string) => void
  readonly warn?: (message: string) => void
}

export class ToolsOwnershipObserver {
  private readonly rawTools: Record<string, any>
  private readonly locateOwner: (callerCtx: any) => OwnerLocation | undefined
  private readonly selfEntryId?: string
  private readonly onOwnershipChanged: (entryId: string, moduleName: string) => void
  private readonly warn: (message: string) => void

  private installed = false
  private disposed = false
  private origRegisterDesc: PropertyDescriptor | undefined
  private origIncludeDesc: PropertyDescriptor | undefined

  /** entryId -> moduleName (last known) */
  private readonly moduleNames = new Map<string, string>()
  /** entryId -> Map<toolName, Set<registrationToken>> */
  private readonly liveRegistered = new Map<string, Map<string, Set<symbol>>>()
  /** entryId -> Map<includeToken, ToolRegistrySourceLike> */
  private readonly liveIncludes = new Map<string, Map<symbol, ToolRegistrySourceLike>>()
  /** toolName -> one-line summary */
  private readonly summaries = new Map<string, string>()
  /** entries observed calling register/include or explicitly marked as probed during this process */
  private readonly observedEntries = new Set<string>()
  /** guard to avoid reading included registries re-entrantly */
  private readingIncludes = false

  constructor(options: ToolsObserverOptions) {
    this.rawTools = ((options.tools as any)?.[CORDIS_ORIGINAL] ?? options.tools) as Record<string, any>
    this.locateOwner = options.locateOwner
    this.selfEntryId = options.selfEntryId
    this.onOwnershipChanged = options.onOwnershipChanged
    this.warn = options.warn ?? (() => {})
  }

  install(): () => void {
    if (this.installed || this.disposed) return () => this.dispose()
    this.installed = true

    const target = this.rawTools
    if (!target || typeof target !== 'object') {
      return () => this.dispose()
    }

    const origRegister = target.register
    if (typeof origRegister === 'function') {
      this.origRegisterDesc = Object.getOwnPropertyDescriptor(target, 'register')
      const observer = this
      Object.defineProperty(target, 'register', {
        configurable: true,
        writable: true,
        enumerable: this.origRegisterDesc?.enumerable ?? false,
        value: function observedRegister(this: any, tool: ToolDefinitionLike): () => void {
          const callerCtx = this?.ctx
          const origDispose = origRegister.call(this, tool)
          if (observer.disposed) return origDispose
          try {
            return observer.trackRegisteredTool(callerCtx, tool, origDispose)
          } catch (err) {
            observer.warn(`Observer register tracking failed: ${err instanceof Error ? err.message : String(err)}`)
            return origDispose
          }
        },
      })
    }

    const origInclude = target.include
    if (typeof origInclude === 'function') {
      this.origIncludeDesc = Object.getOwnPropertyDescriptor(target, 'include')
      const observer = this
      Object.defineProperty(target, 'include', {
        configurable: true,
        writable: true,
        enumerable: this.origIncludeDesc?.enumerable ?? false,
        value: function observedInclude(this: any, registry: ToolRegistrySourceLike): () => void {
          const callerCtx = this?.ctx
          const origDispose = origInclude.call(this, registry)
          if (observer.disposed) return origDispose
          try {
            return observer.trackIncludedRegistry(callerCtx, registry, origDispose)
          } catch (err) {
            observer.warn(`Observer include tracking failed: ${err instanceof Error ? err.message : String(err)}`)
            return origDispose
          }
        },
      })
    }

    return () => this.dispose()
  }

  private trackRegisteredTool(
    callerCtx: any,
    tool: ToolDefinitionLike,
    origDispose: () => void,
  ): () => void {
    const toolName = typeof tool?.name === 'string' ? tool.name.trim() : ''
    if (!toolName || isReservedToolName(toolName)) {
      return origDispose
    }

    const owner = this.safeLocateOwner(callerCtx)
    // Protected entries still supply evidence against foreign claims. The catalog
    // excludes them from management and persistence.
    if (!owner || owner.entryId === this.selfEntryId) {
      return origDispose
    }

    const token = Symbol(`reg:${owner.entryId}:${toolName}`)
    this.moduleNames.set(owner.entryId, owner.moduleName)
    this.observedEntries.add(owner.entryId)

    let byTool = this.liveRegistered.get(owner.entryId)
    if (!byTool) {
      byTool = new Map()
      this.liveRegistered.set(owner.entryId, byTool)
    }
    let tokens = byTool.get(toolName)
    if (!tokens) {
      tokens = new Set()
      byTool.set(toolName, tokens)
    }
    tokens.add(token)

    const summary = extractFirstLineSummary(tool.description)
    if (summary) this.summaries.set(toolName, summary)

    this.notifyChangeSafe(owner.entryId, owner.moduleName)

    let removed = false
    const removeRecord = () => {
      if (removed || this.disposed) return
      removed = true
      const entryTools = this.liveRegistered.get(owner.entryId)
      const toolTokens = entryTools?.get(toolName)
      if (toolTokens) {
        toolTokens.delete(token)
        if (toolTokens.size === 0) entryTools!.delete(toolName)
        if (entryTools!.size === 0) this.liveRegistered.delete(owner.entryId)
      }
      this.notifyChangeSafe(owner.entryId, owner.moduleName)
    }

    // Bind cleanup to caller's Cordis fiber so automatic unload cleans up live records.
    if (typeof callerCtx?.effect === 'function') {
      try {
        callerCtx.effect(() => removeRecord, `dsh-tool-manager: observe ${toolName}`)
      } catch {
        // Ignore if callerCtx cannot accept effects
      }
    }

    return () => {
      removeRecord()
      return origDispose()
    }
  }

  private trackIncludedRegistry(
    callerCtx: any,
    registry: ToolRegistrySourceLike,
    origDispose: () => void,
  ): () => void {
    if (!registry || typeof registry.getAll !== 'function') {
      return origDispose
    }
    const owner = this.safeLocateOwner(callerCtx)
    if (!owner || owner.entryId === this.selfEntryId) {
      return origDispose
    }

    const token = Symbol(`inc:${owner.entryId}`)
    this.moduleNames.set(owner.entryId, owner.moduleName)
    this.observedEntries.add(owner.entryId)

    let entryIncludes = this.liveIncludes.get(owner.entryId)
    if (!entryIncludes) {
      entryIncludes = new Map()
      this.liveIncludes.set(owner.entryId, entryIncludes)
    }
    entryIncludes.set(token, registry)

    // Snapshot summaries safely outside ToolsService's read lock
    this.sampleRegistrySummaries(registry)
    this.notifyChangeSafe(owner.entryId, owner.moduleName)

    let removed = false
    const removeRecord = () => {
      if (removed || this.disposed) return
      removed = true
      const map = this.liveIncludes.get(owner.entryId)
      if (map) {
        map.delete(token)
        if (map.size === 0) this.liveIncludes.delete(owner.entryId)
      }
      this.notifyChangeSafe(owner.entryId, owner.moduleName)
    }

    if (typeof callerCtx?.effect === 'function') {
      try {
        callerCtx.effect(() => removeRecord, 'dsh-tool-manager: observe include')
      } catch {
        // Ignore if callerCtx cannot accept effects
      }
    }

    return () => {
      removeRecord()
      return origDispose()
    }
  }

  private sampleRegistrySummaries(registry: ToolRegistrySourceLike): readonly ToolDefinitionLike[] {
    if (this.readingIncludes) return []
    this.readingIncludes = true
    try {
      const defs = registry.getAll()
      if (!Array.isArray(defs)) return []
      for (const def of defs) {
        if (def && typeof def.name === 'string' && !isReservedToolName(def.name)) {
          const summary = extractFirstLineSummary(def.description)
          if (summary) this.summaries.set(def.name, summary)
        }
      }
      return defs
    } catch {
      return []
    } finally {
      this.readingIncludes = false
    }
  }

  private safeLocateOwner(callerCtx: any): OwnerLocation | undefined {
    try {
      return this.locateOwner(callerCtx)
    } catch {
      return undefined
    }
  }

  private notifyChangeSafe(entryId: string, moduleName: string): void {
    try {
      this.onOwnershipChanged(entryId, moduleName)
    } catch (err) {
      this.warn(`Observer change callback failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Mark an entry as freshly probed during this runtime (even if it registered 0 tools). */
  markObserved(entryId: string, moduleName?: string): void {
    this.observedEntries.add(entryId)
    if (moduleName) this.moduleNames.set(entryId, moduleName)
  }

  hasObserved(entryId: string): boolean {
    return this.observedEntries.has(entryId)
  }

  getObservedEntryIds(): string[] {
    return [...this.observedEntries]
  }

  getToolSummary(toolName: string): string | undefined {
    return this.summaries.get(toolName)
  }

  /** Sample each live inclusion once per catalog read. Its contents can change
   * without tools/change. Never infer an owner from a cache or a contribution. */
  snapshotOwnership(): LiveOwnership {
    const byEntry = new Map<string, LiveToolSnapshot>()
    const names = new Set<string>()
    for (const entryId of this.observedEntries) {
      const snapshot = this.getLiveSnapshot(entryId)
      byEntry.set(entryId, snapshot)
      for (const name of snapshot.toolNames) names.add(name)
    }
    return { byEntry, names }
  }

  getLiveSnapshot(entryId: string): LiveToolSnapshot {
    const names = new Set<string>()
    const summaries: Record<string, string> = {}

    const direct = this.liveRegistered.get(entryId)
    if (direct) {
      for (const toolName of direct.keys()) {
        if (!isReservedToolName(toolName)) {
          names.add(toolName)
          const s = this.summaries.get(toolName)
          if (s) summaries[toolName] = s
        }
      }
    }

    const includes = this.liveIncludes.get(entryId)
    if (includes) {
      for (const registry of includes.values()) {
        const defs = this.sampleRegistrySummaries(registry)
        for (const def of defs) {
          if (def && typeof def.name === 'string' && !isReservedToolName(def.name)) {
            names.add(def.name)
            const s = extractFirstLineSummary(def.description) || this.summaries.get(def.name)
            if (s) summaries[def.name] = s
          }
        }
      }
    }

    return {
      toolNames: [...names].sort(),
      toolSummaries: summaries,
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    const target = this.rawTools
    if (this.installed && target && typeof target === 'object') {
      if (this.origRegisterDesc) {
        Object.defineProperty(target, 'register', this.origRegisterDesc)
      } else if (Object.prototype.hasOwnProperty.call(target, 'register')) {
        delete target.register
      }
      if (this.origIncludeDesc) {
        Object.defineProperty(target, 'include', this.origIncludeDesc)
      } else if (Object.prototype.hasOwnProperty.call(target, 'include')) {
        delete target.include
      }
    }

    this.installed = false
    this.liveRegistered.clear()
    this.liveIncludes.clear()
    this.summaries.clear()
    this.observedEntries.clear()
    this.moduleNames.clear()
  }
}
