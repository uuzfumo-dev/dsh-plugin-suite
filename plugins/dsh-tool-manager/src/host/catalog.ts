/**
 * Plugin Inventory & 3-Layer Ownership Index Catalog (FR-1.1, FR-2.2).
 *
 * Combines:
 * - Cordis Loader entries (`ctx.loader.entries()`) + `pluginPackages.metaOf()`
 * - Layer 1: Live `ToolsOwnershipObserver`
 * - Layer 2: Collaborative `ContributionRegistry`
 * - Layer 3: Persisted `index-cache.json` + controlled hot-reload probe + manual tool fallback
 */
import type {
  LocalizedText,
  ManagedPluginView,
  ManagedToolInfo,
  MentionCandidatePlugin,
  PluginFiberPhase,
  ToolDiscoverySource,
} from '../shared/types.ts'
import {
  extractFirstLineSummary,
  type LiveOwnership,
  type LoaderEntryLike,
  type LoaderLike,
  type OwnerLocation,
  type ToolsOwnershipObserver,
  type ToolsServiceLike,
} from './observer.ts'
import { isBuiltinModuleName, isProtectedPlugin, isReservedToolName } from './protected-plugins.ts'
import type { ContributionRegistry, StoredContribution } from './service.ts'
import type { ToolManagerStore } from './store.ts'

const REINDEX_TIMEOUT_MS = 12_000

const FIBER_PHASE_MAP: Record<number, PluginFiberPhase> = {
  0: 'pending',
  1: 'loading',
  2: 'active',
  3: 'failed',
  4: null,
  5: 'unloading',
}

export interface PluginMetaLike {
  readonly title?: LocalizedText
  readonly description?: LocalizedText
  readonly icon?: string
}

export interface PluginPackagesLike {
  metaOf?(specifier: string, parentURL: string): PluginMetaLike | undefined
}

export interface CatalogPluginRecord {
  readonly pluginId: string
  readonly moduleName: string
  readonly displayName: string
  readonly localizedTitle?: LocalizedText
  readonly description: string
  readonly localizedDescription?: LocalizedText
  readonly icon?: string
  readonly enabled: boolean
  readonly fiberPhase: PluginFiberPhase
  readonly isBuiltin: boolean
  readonly managed: boolean
  readonly hasCollaborativeExtension: boolean
  readonly hasCustomRefMatcher: boolean
  readonly aliases: readonly string[]
  readonly contributedAliases: readonly string[]
  readonly customAliases: readonly string[]
  readonly manualTools: readonly string[]
  readonly tools: readonly ManagedToolInfo[]
  readonly toolNames: readonly string[]
  readonly toolCount: number
  readonly liveObserved: boolean
  readonly indexing: boolean
  readonly lastIndexedAt?: number
  readonly lastIndexError?: string
}

export interface ReindexOutcome {
  readonly ok: boolean
  readonly pluginId: string
  readonly toolNames: readonly string[]
  readonly fallbackManual: boolean
  readonly message?: string
  readonly error?: string
}

export function pickLocalizedString(text: LocalizedText | undefined, fallback = ''): string {
  if (!text) return fallback
  if (typeof text === 'string') return text.trim() || fallback
  for (const key of ['zh', 'zh-CN', 'en', 'en-US']) {
    const val = text[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  for (const val of Object.values(text)) {
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return fallback
}

function localizedStrings(text: LocalizedText | undefined): string[] {
  if (!text) return []
  if (typeof text === 'string') return text.trim() ? [text.trim()] : []
  return Object.values(text)
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map(v => v.trim())
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const v of values) {
    const t = v.trim()
    if (!t) continue
    const key = t.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(t)
  }
  return out
}

export interface PluginCatalogDeps {
  readonly getLoader: () => LoaderLike | undefined
  readonly getPluginPackages: () => PluginPackagesLike | undefined
  readonly getTools: () => ToolsServiceLike | undefined
  readonly store: ToolManagerStore
  readonly observer: ToolsOwnershipObserver
  readonly contributions: ContributionRegistry
  readonly selfEntryId?: string
  readonly warn?: (message: string) => void
  readonly onCatalogChanged?: () => void
}

export class PluginCatalog {
  private readonly getLoader: () => LoaderLike | undefined
  private readonly getPluginPackages: () => PluginPackagesLike | undefined
  private readonly getTools: () => ToolsServiceLike | undefined
  private readonly store: ToolManagerStore
  private readonly observer: ToolsOwnershipObserver
  private readonly contributions: ContributionRegistry
  private readonly selfEntryId?: string
  private readonly warn: (message: string) => void
  private readonly onCatalogChanged: () => void

  private readonly indexingEntries = new Set<string>()
  private readonly lastIndexErrors = new Map<string, string>()

  constructor(deps: PluginCatalogDeps) {
    this.getLoader = deps.getLoader
    this.getPluginPackages = deps.getPluginPackages
    this.getTools = deps.getTools
    this.store = deps.store
    this.observer = deps.observer
    this.contributions = deps.contributions
    this.selfEntryId = deps.selfEntryId
    this.warn = deps.warn ?? (() => {})
    this.onCatalogChanged = deps.onCatalogChanged ?? (() => {})
  }

  /** Locate owning entry for a Cordis context (used by Layer-1 observer & Layer-2 service). */
  locateContextOwner(callerCtx: any): OwnerLocation | undefined {
    const fiber = callerCtx?.fiber
    const loader = this.getLoader()
    let entryId: string | undefined

    if (loader && typeof loader.locate === 'function' && fiber) {
      try {
        entryId = loader.locate(fiber)
      } catch {
        // fallback below
      }
    }
    if (!entryId && typeof fiber?.entry?.id === 'string') {
      entryId = fiber.entry.id
    }
    if (!entryId) return undefined

    const entry = this.findEntryById(entryId)
    const moduleName = entry?.options?.name ?? (typeof fiber?.entry?.options?.name === 'string' ? fiber.entry.options.name : entryId)
    return { entryId, moduleName }
  }

  private listRawEntries(): LoaderEntryLike[] {
    const loader = this.getLoader()
    if (!loader || typeof loader.entries !== 'function') return []
    const out: LoaderEntryLike[] = []
    try {
      for (const entry of loader.entries()) {
        if (!entry || entry.options?.group) continue
        if (typeof entry.id !== 'string' || typeof entry.options?.name !== 'string') continue
        out.push(entry)
      }
    } catch (err) {
      this.warn(`Failed to iterate ctx.loader.entries(): ${err instanceof Error ? err.message : String(err)}`)
    }
    return out
  }

  findEntryById(entryId: string): LoaderEntryLike | undefined {
    const loader = this.getLoader()
    if (loader && typeof loader.resolve === 'function') {
      try {
        const resolved = loader.resolve(entryId)
        if (resolved && !resolved.options?.group) return resolved
      } catch {
        // resolve() throws on unknown IDs in cordis-plugin-loader; fall back to scan
      }
    }
    for (const entry of this.listRawEntries()) {
      if (entry.id === entryId) return entry
    }
    return undefined
  }

  /**
   * Read unscoped global tool descriptions safely to enrich summaries for cached/manual tools.
   */
  private readGlobalToolSummaries(): Map<string, string> {
    const map = new Map<string, string>()
    const tools = this.getTools()
    if (!tools || typeof tools.getAll !== 'function') return map
    try {
      const all = tools.getAll()
      if (Array.isArray(all)) {
        for (const def of all) {
          if (def && typeof def.name === 'string') {
            const summary = extractFirstLineSummary(def.description)
            if (summary) map.set(def.name, summary)
          }
        }
      }
    } catch {
      // Ignore if root registry is temporarily unavailable or viewing
    }
    return map
  }

  /**
   * Sync live observer changes into the persisted ownership cache so future cold starts
   * immediately hide managed plugins' tools even when `dsh-tool-manager` loads after them.
   */
  syncObservedEntryToCache(entryId: string, moduleName: string): void {
    if (isProtectedPlugin(entryId, moduleName, this.selfEntryId)) return
    const live = this.observer.getLiveSnapshot(entryId)

    // Avoid wiping an existing non-empty cache entry during plugin unload/disable transitions.
    const entry = this.findEntryById(entryId)
    if (live.toolNames.length === 0 && (!entry || entry.disabled)) {
      return
    }

    this.store.setIndexCacheEntry({
      pluginId: entryId,
      moduleName,
      toolNames: live.toolNames,
      toolSummaries: live.toolSummaries,
      source: 'observer',
    }, false)
  }

  /**
   * Build the unified catalog view of all manage-eligible plugins.
   */
  listEligiblePlugins(): CatalogPluginRecord[] {
    const entries = this.listRawEntries()
    const pluginPackages = this.getPluginPackages()
    const globalSummaries = this.readGlobalToolSummaries()
    const ownership = this.observer.snapshotOwnership()
    const result: CatalogPluginRecord[] = []
    const seenIds = new Set<string>()

    for (const entry of entries) {
      const entryId = entry.id
      const moduleName = entry.options.name
      if (isProtectedPlugin(entryId, moduleName, this.selfEntryId)) continue
      seenIds.add(entryId)

      const baseUrl = entry.parent?.tree?.ctx?.baseUrl
      let meta: PluginMetaLike | undefined
      if (baseUrl && pluginPackages && typeof pluginPackages.metaOf === 'function') {
        try {
          meta = pluginPackages.metaOf(moduleName, baseUrl)
        } catch {
          meta = undefined
        }
      }

      const record = this.buildPluginRecord({
        entryId,
        moduleName,
        enabled: !entry.disabled,
        fiberPhase: entry.fiber?.state !== undefined ? (FIBER_PHASE_MAP[entry.fiber.state] ?? null) : null,
        meta,
        globalSummaries,
        ownership,
      })
      result.push(record)
    }

    // Also include any managed plugin persisted in config that isn't currently loaded (so users can still view/unmanage it)
    for (const pluginId of this.store.getManagedPluginIds()) {
      if (seenIds.has(pluginId)) continue
      const cached = this.store.getIndexCacheEntry(pluginId)
      const moduleName = cached?.moduleName ?? pluginId
      if (isProtectedPlugin(pluginId, moduleName, this.selfEntryId)) continue
      result.push(this.buildPluginRecord({
        entryId: pluginId,
        moduleName,
        enabled: false,
        fiberPhase: null,
        meta: undefined,
        globalSummaries,
        ownership,
      }))
    }

    result.sort((a, b) => {
      if (a.managed !== b.managed) return a.managed ? -1 : 1
      if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      if ((a.toolCount > 0) !== (b.toolCount > 0)) return a.toolCount > 0 ? -1 : 1
      return a.displayName.localeCompare(b.displayName)
    })

    return result
  }

  getPlugin(pluginId: string): CatalogPluginRecord | undefined {
    return this.listEligiblePlugins().find(p => p.pluginId === pluginId)
  }

  listManagedPlugins(onlyEnabled = false): CatalogPluginRecord[] {
    return this.listEligiblePlugins().filter(p => p.managed && (!onlyEnabled || p.enabled))
  }

  listMentionCandidates(): MentionCandidatePlugin[] {
    return this.listManagedPlugins(true).map(p => ({
      pluginId: p.pluginId,
      moduleName: p.moduleName,
      displayName: p.displayName,
      description: p.description,
      aliases: p.aliases,
      toolCount: p.toolCount,
      hasCustomRefMatcher: p.hasCustomRefMatcher,
      enabled: p.enabled,
    }))
  }

  toPluginView(record: CatalogPluginRecord): ManagedPluginView {
    return {
      pluginId: record.pluginId,
      moduleName: record.moduleName,
      displayName: record.displayName,
      ...(record.localizedTitle !== undefined ? { localizedTitle: record.localizedTitle } : {}),
      description: record.description,
      ...(record.localizedDescription !== undefined ? { localizedDescription: record.localizedDescription } : {}),
      ...(record.icon !== undefined ? { icon: record.icon } : {}),
      enabled: record.enabled,
      fiberPhase: record.fiberPhase,
      isBuiltin: record.isBuiltin,
      managed: record.managed,
      hasCollaborativeExtension: record.hasCollaborativeExtension,
      hasCustomRefMatcher: record.hasCustomRefMatcher,
      aliases: record.aliases,
      contributedAliases: record.contributedAliases,
      customAliases: record.customAliases,
      manualTools: record.manualTools,
      tools: record.tools,
      toolCount: record.toolCount,
      liveObserved: record.liveObserved,
      indexing: record.indexing,
      ...(record.lastIndexedAt !== undefined ? { lastIndexedAt: record.lastIndexedAt } : {}),
      ...(record.lastIndexError !== undefined ? { lastIndexError: record.lastIndexError } : {}),
    }
  }

  private buildPluginRecord(input: {
    readonly entryId: string
    readonly moduleName: string
    readonly enabled: boolean
    readonly fiberPhase: PluginFiberPhase
    readonly meta?: PluginMetaLike
    readonly globalSummaries: Map<string, string>
    readonly ownership: LiveOwnership
  }): CatalogPluginRecord {
    const { entryId, moduleName, enabled, fiberPhase, meta, globalSummaries } = input
    const userCfg = this.store.getPluginConfig(entryId)
    const cache = this.store.getIndexCacheEntry(entryId)
    const contribs: StoredContribution[] = this.contributions.getForPlugin(entryId)

    const live = input.ownership.byEntry.get(entryId)
    const liveObserved = live !== undefined

    // Merge 3 layers of tool ownership
    const toolSources = new Map<string, Set<ToolDiscoverySource>>()
    const addTool = (name: string, source: ToolDiscoverySource) => {
      if (isReservedToolName(name)) return
      // Only positive evidence from a current DSH registration/inclusion can
      // contradict an automatic hint. No evidence means unknown, not invalid.
      if ((source === 'contribution' || source === 'cache') &&
          input.ownership.names.has(name) && !toolSources.get(name)?.has('live')) return
      let set = toolSources.get(name)
      if (!set) {
        set = new Set()
        toolSources.set(name, set)
      }
      set.add(source)
    }

    if (liveObserved) {
      for (const name of live.toolNames) addTool(name, 'live')
    } else if (cache) {
      for (const name of cache.toolNames) addTool(name, 'cache')
    }

    for (const c of contribs) {
      for (const name of c.toolNames) addTool(name, 'contribution')
    }

    for (const name of userCfg.manualTools) {
      addTool(name, 'manual')
    }

    const toolNames = [...toolSources.keys()].sort()
    const tools: ManagedToolInfo[] = toolNames.map(name => ({
      name,
      summary: live?.toolSummaries[name]
        || this.observer.getToolSummary(name)
        || globalSummaries.get(name)
        || cache?.toolSummaries[name]
        || '',
      sources: [...toolSources.get(name)!],
    }))

    const contribDisplayName = contribs.find(c => c.displayName)?.displayName
    const contribDescription = contribs.find(c => c.description)?.description
    const contributedAliases = dedupeStrings(contribs.flatMap(c => c.aliases))
    const customAliases = dedupeStrings(userCfg.aliases)
    const allAliases = dedupeStrings([...customAliases, ...contributedAliases])

    const displayName = contribDisplayName || pickLocalizedString(meta?.title, moduleName)
    const description = contribDescription || pickLocalizedString(meta?.description, '')

    return {
      pluginId: entryId,
      moduleName,
      displayName,
      localizedTitle: meta?.title,
      description,
      localizedDescription: meta?.description,
      icon: meta?.icon,
      enabled,
      fiberPhase,
      isBuiltin: isBuiltinModuleName(moduleName),
      managed: userCfg.managed,
      hasCollaborativeExtension: contribs.length > 0,
      hasCustomRefMatcher: contribs.some(c => this.contributions.hasMatcher(c)),
      aliases: allAliases,
      contributedAliases,
      customAliases,
      manualTools: userCfg.manualTools,
      tools,
      toolNames,
      toolCount: toolNames.length,
      liveObserved,
      indexing: this.indexingEntries.has(entryId),
      lastIndexedAt: cache?.indexedAt,
      lastIndexError: this.lastIndexErrors.get(entryId),
    }
  }

  /**
   * Resolve a plugin query (entryId, moduleName, displayName, localized title, or alias)
   * among managed plugins.
   */
  resolveManagedPlugin(query: string): CatalogPluginRecord | undefined {
    const raw = query.trim()
    if (!raw) return undefined
    const needle = raw.toLowerCase()
    const managed = this.listManagedPlugins(false)

    // 1. Exact entryId
    const exactId = managed.find(p => p.pluginId === raw)
    if (exactId) return exactId

    // A shared package name or alias cannot decide between loader instances.
    const candidates = managed.filter(p => {
      if (p.pluginId.toLowerCase() === needle || p.moduleName.toLowerCase() === needle) return true
      if (p.displayName.toLowerCase() === needle) return true
      if (localizedStrings(p.localizedTitle).some(t => t.toLowerCase() === needle)) return true
      if (p.aliases.some(a => a.toLowerCase() === needle)) return true
      return false
    })
    return candidates.length === 1 ? candidates[0] : undefined
  }

  /**
   * Reverse-lookup the managed plugin owning a given tool name (for `tool_manager_enable({ tools })`).
   */
  findManagedPluginByTool(toolName: string): CatalogPluginRecord | undefined {
    const needle = toolName.trim()
    if (!needle) return undefined
    const managed = this.listManagedPlugins(false)
    const exact = managed.filter(p => p.toolNames.includes(needle))
    if (exact.length) return exact.length === 1 ? exact[0] : undefined
    const lower = needle.toLowerCase()
    const matches = managed.filter(p => p.toolNames.some(t => t.toLowerCase() === lower))
    return matches.length === 1 ? matches[0] : undefined
  }

  /**
   * Layer 3 Controlled Hot-Reload Probing (FR-2.2):
   * Reloads a single plugin entry in-memory (`entry.fiber.update(config, true)` with `noSave = true`)
   * so our Layer 1 observer captures its exact tool registrations and persists them to `index-cache.json`.
   * On failure or timeout, preserves existing data and flags `fallbackManual: true`.
   */
  async reindexPlugin(pluginId: string): Promise<ReindexOutcome> {
    const id = pluginId.trim()
    const entry = this.findEntryById(id)
    if (!entry) {
      return {
        ok: false,
        pluginId: id,
        toolNames: this.getPlugin(id)?.toolNames ?? [],
        fallbackManual: true,
        error: `Plugin entry "${id}" not found in loader`,
      }
    }
    if (isProtectedPlugin(entry.id, entry.options.name, this.selfEntryId)) {
      return {
        ok: false,
        pluginId: id,
        toolNames: [],
        fallbackManual: false,
        error: `Plugin "${id}" is protected and cannot be managed`,
      }
    }
    if (entry.disabled) {
      return {
        ok: false,
        pluginId: id,
        toolNames: this.getPlugin(id)?.toolNames ?? [],
        fallbackManual: true,
        error: `Plugin "${id}" is currently disabled`,
      }
    }
    if (this.indexingEntries.has(id)) {
      return {
        ok: false,
        pluginId: id,
        toolNames: this.getPlugin(id)?.toolNames ?? [],
        fallbackManual: false,
        error: `Plugin "${id}" is already being indexed`,
      }
    }

    this.indexingEntries.add(id)
    this.lastIndexErrors.delete(id)
    this.onCatalogChanged()

    try {
      await this.runWithTimeout(async () => {
        if (entry.fiber && entry.fiber.uid !== null && typeof entry.fiber.update === 'function') {
          await entry.fiber.update(entry.options.config, true)
          if (typeof entry.fiber.await === 'function') {
            await entry.fiber.await()
          }
        } else if (typeof entry.init === 'function') {
          await entry.init()
        } else {
          throw new Error('Loader entry does not support controlled in-memory reload')
        }
      }, REINDEX_TIMEOUT_MS, `Re-indexing "${id}" timed out after ${REINDEX_TIMEOUT_MS}ms`)

      this.observer.markObserved(entry.id, entry.options.name)
      const live = this.observer.getLiveSnapshot(entry.id)
      // Never promote declarations to an observed/probed cache entry.
      const detected = live.toolNames

      await this.store.setIndexCacheEntry({
        pluginId: entry.id,
        moduleName: entry.options.name,
        toolNames: detected,
        toolSummaries: live.toolSummaries,
        source: 'probe',
      }, true)

      const merged = this.getPlugin(entry.id)?.toolNames ?? detected
      return {
        ok: true,
        pluginId: entry.id,
        toolNames: merged,
        fallbackManual: false,
        message: `Detected ${merged.length} tool(s)`,
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.lastIndexErrors.set(id, msg)
      this.warn(`Controlled re-index failed for "${id}": ${msg}`)
      return {
        ok: false,
        pluginId: id,
        toolNames: this.getPlugin(id)?.toolNames ?? [],
        fallbackManual: true,
        error: msg,
      }
    } finally {
      this.indexingEntries.delete(id)
      this.onCatalogChanged()
    }
  }

  /**
   * Toggle whether a plugin is managed. When turning ON a plugin that has never been live-observed
   * and has no cached/contributed/manual tools yet, automatically performs a controlled re-index probe
   * (FR-1.2 & FR-2.2).
   */
  async setPluginManaged(
    pluginId: string,
    managed: boolean,
    options: { readonly autoProbe?: boolean } = {},
  ): Promise<{ readonly reindex?: ReindexOutcome }> {
    const id = pluginId.trim()
    const entry = this.findEntryById(id)
    if (managed && entry && isProtectedPlugin(entry.id, entry.options.name, this.selfEntryId)) {
      throw new Error(`Plugin "${id}" is protected and cannot be managed`)
    }

    await this.store.updatePluginConfig(id, { managed })
    this.onCatalogChanged()

    if (managed && options.autoProbe !== false && entry && !entry.disabled) {
      const current = this.getPlugin(id)
      const needsProbe = !this.observer.hasObserved(id) && (!current || current.toolNames.length === 0)
      if (needsProbe) {
        const reindex = await this.reindexPlugin(id)
        return { reindex }
      }
    }

    return {}
  }

  private async runWithTimeout<T>(fn: () => Promise<T>, timeoutMs: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        fn(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(message)), timeoutMs)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
