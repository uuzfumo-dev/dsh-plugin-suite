/**
 * Atomic JSON persistence for `dsh-tool-manager` under `$DSH_HOME/plugins-data/dsh-tool-manager/`.
 *
 * Files:
 * - `config.json`: managed plugin configs, custom aliases, manual tool fallbacks, subagent policy.
 * - `index-cache.json`: cached ownership index (tool names + summaries) so cold start hides tools immediately.
 * - `sessions.json`: per-session activated managed plugin sets for resume persistence.
 *
 * Initial load is synchronous so `agent/created` and `agent/inbox/claimed` never race on cold start;
 * all runtime mutations update in-memory state synchronously and persist asynchronously via atomic
 * temp-file + rename queues so `agent/inbox/claimed` performs zero blocking disk I/O.
 */
import * as crypto from 'node:crypto'
import * as fsSync from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  PLUGIN_NAME,
  type CachedPluginIndexEntry,
  type ManagedPluginUserConfig,
  type PersistedSessionActivation,
  type ToolManagerConfigData,
  type ToolManagerIndexCacheData,
  type ToolManagerSessionsData,
} from '../shared/types.ts'
import { isReservedToolName } from './protected-plugins.ts'

const MAX_PERSISTED_SESSIONS = 500
const MAX_ALIASES_PER_PLUGIN = 32
const MAX_MANUAL_TOOLS_PER_PLUGIN = 200

export function resolveDefaultDataDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string {
  const dshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim()
    ? env.DSH_HOME.trim()
    : path.join(homeDir, '.dsh')
  return path.join(dshHome, 'plugins-data', PLUGIN_NAME)
}

export function normalizeStringList(
  values: readonly unknown[] | undefined,
  maxItems: number,
  filter?: (value: string) => boolean,
): string[] {
  if (!Array.isArray(values)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (filter && !filter(trimmed)) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= maxItems) break
  }
  return out
}

function emptyConfig(): ToolManagerConfigData {
  return {
    version: 1,
    subagentInheritParentActivations: false,
    plugins: {},
    updatedAt: Date.now(),
  }
}

function emptyIndexCache(): ToolManagerIndexCacheData {
  return {
    version: 1,
    entries: {},
    updatedAt: Date.now(),
  }
}

function emptySessions(): ToolManagerSessionsData {
  return {
    version: 1,
    sessions: {},
    updatedAt: Date.now(),
  }
}

function normalizeConfig(raw: unknown): ToolManagerConfigData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyConfig()
  const obj = raw as Record<string, unknown>
  const plugins: Record<string, ManagedPluginUserConfig> = {}
  if (obj.plugins && typeof obj.plugins === 'object' && !Array.isArray(obj.plugins)) {
    for (const [key, value] of Object.entries(obj.plugins as Record<string, unknown>)) {
      const pluginId = key.trim()
      if (!pluginId || !value || typeof value !== 'object' || Array.isArray(value)) continue
      const item = value as Record<string, unknown>
      plugins[pluginId] = {
        managed: item.managed === true,
        aliases: normalizeStringList(item.aliases as unknown[], MAX_ALIASES_PER_PLUGIN),
        manualTools: normalizeStringList(
          item.manualTools as unknown[],
          MAX_MANUAL_TOOLS_PER_PLUGIN,
          name => !isReservedToolName(name),
        ),
      }
    }
  }
  return {
    version: 1,
    subagentInheritParentActivations: obj.subagentInheritParentActivations === true,
    plugins,
    updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
  }
}

function normalizeIndexCache(raw: unknown): ToolManagerIndexCacheData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyIndexCache()
  const obj = raw as Record<string, unknown>
  const entries: Record<string, CachedPluginIndexEntry> = {}
  if (obj.entries && typeof obj.entries === 'object' && !Array.isArray(obj.entries)) {
    for (const [key, value] of Object.entries(obj.entries as Record<string, unknown>)) {
      const pluginId = key.trim()
      if (!pluginId || !value || typeof value !== 'object' || Array.isArray(value)) continue
      const item = value as Record<string, unknown>
      const toolNames = normalizeStringList(
        item.toolNames as unknown[],
        500,
        name => !isReservedToolName(name),
      )
      const toolSummaries: Record<string, string> = {}
      if (item.toolSummaries && typeof item.toolSummaries === 'object' && !Array.isArray(item.toolSummaries)) {
        for (const [tName, tSummary] of Object.entries(item.toolSummaries as Record<string, unknown>)) {
          if (typeof tSummary === 'string' && tName.trim()) {
            toolSummaries[tName.trim()] = tSummary.trim().slice(0, 240)
          }
        }
      }
      const source = item.source === 'probe' || item.source === 'contribution' ? item.source : 'observer'
      entries[pluginId] = {
        pluginId,
        moduleName: typeof item.moduleName === 'string' && item.moduleName.trim() ? item.moduleName.trim() : pluginId,
        toolNames,
        toolSummaries,
        indexedAt: typeof item.indexedAt === 'number' && Number.isFinite(item.indexedAt) ? item.indexedAt : Date.now(),
        source,
      }
    }
  }
  return {
    version: 1,
    entries,
    updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
  }
}

function normalizeSessions(raw: unknown): ToolManagerSessionsData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptySessions()
  const obj = raw as Record<string, unknown>
  const sessions: Record<string, PersistedSessionActivation> = {}
  if (obj.sessions && typeof obj.sessions === 'object' && !Array.isArray(obj.sessions)) {
    for (const [sid, value] of Object.entries(obj.sessions as Record<string, unknown>)) {
      const sessionId = sid.trim()
      if (!sessionId || !value || typeof value !== 'object' || Array.isArray(value)) continue
      const item = value as Record<string, unknown>
      const plugins = normalizeStringList(item.plugins as unknown[], 200)
      sessions[sessionId] = {
        plugins,
        updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
      }
    }
  }
  return {
    version: 1,
    sessions,
    updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
  }
}

function readJsonSyncSafe<T>(
  filePath: string,
  normalize: (raw: unknown) => T,
  fallback: () => T,
  warn: (message: string) => void,
): T {
  try {
    const content = fsSync.readFileSync(filePath, 'utf8')
    return normalize(JSON.parse(content))
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      warn(`Failed to read ${path.basename(filePath)}; falling back to defaults: ${err instanceof Error ? err.message : String(err)}`)
    }
    return fallback()
  }
}

export class ToolManagerStore {
  readonly dataDir: string
  readonly configPath: string
  readonly indexCachePath: string
  readonly sessionsPath: string

  private config: ToolManagerConfigData
  private indexCache: ToolManagerIndexCacheData
  private sessions: ToolManagerSessionsData
  private readonly warn: (message: string) => void

  private configChain: Promise<void> = Promise.resolve()
  private indexChain: Promise<void> = Promise.resolve()
  private sessionsChain: Promise<void> = Promise.resolve()
  private indexFlushTimer: ReturnType<typeof setTimeout> | null = null

  constructor(dataDir: string = resolveDefaultDataDir(), warn: (message: string) => void = () => {}) {
    this.dataDir = dataDir
    this.configPath = path.join(dataDir, 'config.json')
    this.indexCachePath = path.join(dataDir, 'index-cache.json')
    this.sessionsPath = path.join(dataDir, 'sessions.json')
    this.warn = warn

    this.config = readJsonSyncSafe(this.configPath, normalizeConfig, emptyConfig, warn)
    this.indexCache = readJsonSyncSafe(this.indexCachePath, normalizeIndexCache, emptyIndexCache, warn)
    this.sessions = readJsonSyncSafe(this.sessionsPath, normalizeSessions, emptySessions, warn)
  }

  private async writeAtomic(filePath: string, data: unknown): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 })
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    const payload = `${JSON.stringify(data, null, 2)}\n`
    try {
      await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
      await fs.rename(tmpPath, filePath)
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {})
      throw err
    }
  }

  private enqueueConfigPersist(): Promise<void> {
    const snapshot = structuredClone(this.config)
    this.configChain = this.configChain
      .then(() => this.writeAtomic(this.configPath, snapshot))
      .catch(err => {
        this.warn(`Failed to persist config.json: ${err instanceof Error ? err.message : String(err)}`)
      })
    return this.configChain
  }

  private enqueueIndexPersist(): Promise<void> {
    const snapshot = structuredClone(this.indexCache)
    this.indexChain = this.indexChain
      .then(() => this.writeAtomic(this.indexCachePath, snapshot))
      .catch(err => {
        this.warn(`Failed to persist index-cache.json: ${err instanceof Error ? err.message : String(err)}`)
      })
    return this.indexChain
  }

  private enqueueSessionsPersist(): Promise<void> {
    const snapshot = structuredClone(this.sessions)
    this.sessionsChain = this.sessionsChain
      .then(() => this.writeAtomic(this.sessionsPath, snapshot))
      .catch(err => {
        this.warn(`Failed to persist sessions.json: ${err instanceof Error ? err.message : String(err)}`)
      })
    return this.sessionsChain
  }

  // ---- Config ----

  getConfig(): ToolManagerConfigData {
    return this.config
  }

  getSubagentInheritParentActivations(): boolean {
    return this.config.subagentInheritParentActivations
  }

  async setSubagentInheritParentActivations(enabled: boolean): Promise<void> {
    this.config = {
      ...this.config,
      subagentInheritParentActivations: Boolean(enabled),
      updatedAt: Date.now(),
    }
    await this.enqueueConfigPersist()
  }

  getPluginConfig(pluginId: string): ManagedPluginUserConfig {
    return this.config.plugins[pluginId] ?? {
      managed: false,
      aliases: [],
      manualTools: [],
    }
  }

  isManaged(pluginId: string): boolean {
    return this.config.plugins[pluginId]?.managed === true
  }

  getManagedPluginIds(): string[] {
    return Object.entries(this.config.plugins)
      .filter(([, cfg]) => cfg.managed)
      .map(([id]) => id)
  }

  async updatePluginConfig(
    pluginId: string,
    patch: Partial<ManagedPluginUserConfig>,
  ): Promise<ManagedPluginUserConfig> {
    const id = pluginId.trim()
    if (!id) throw new Error('pluginId is required')
    const current = this.getPluginConfig(id)
    const next: ManagedPluginUserConfig = {
      managed: patch.managed !== undefined ? Boolean(patch.managed) : current.managed,
      aliases: patch.aliases !== undefined
        ? normalizeStringList(patch.aliases, MAX_ALIASES_PER_PLUGIN)
        : current.aliases,
      manualTools: patch.manualTools !== undefined
        ? normalizeStringList(patch.manualTools, MAX_MANUAL_TOOLS_PER_PLUGIN, n => !isReservedToolName(n))
        : current.manualTools,
    }
    const nextPlugins = { ...this.config.plugins }
    if (!next.managed && next.aliases.length === 0 && next.manualTools.length === 0) {
      delete nextPlugins[id]
    } else {
      nextPlugins[id] = next
    }
    this.config = {
      ...this.config,
      plugins: nextPlugins,
      updatedAt: Date.now(),
    }
    await this.enqueueConfigPersist()
    return next
  }

  // ---- Ownership Index Cache ----

  getIndexCacheEntry(pluginId: string): CachedPluginIndexEntry | undefined {
    return this.indexCache.entries[pluginId]
  }

  getAllIndexCacheEntries(): Readonly<Record<string, CachedPluginIndexEntry>> {
    return this.indexCache.entries
  }

  /**
   * Update ownership index cache in memory and schedule persistence.
   * Use `immediate = true` after an explicit re-index probe; use debounced mode for live observer bursts.
   */
  setIndexCacheEntry(
    entry: Omit<CachedPluginIndexEntry, 'indexedAt'> & { readonly indexedAt?: number },
    immediate = false,
  ): Promise<void> | void {
    const cleanTools = normalizeStringList(entry.toolNames, 500, n => !isReservedToolName(n))
    const cleanSummaries: Record<string, string> = {}
    for (const [name, summary] of Object.entries(entry.toolSummaries)) {
      if (!isReservedToolName(name) && typeof summary === 'string') {
        cleanSummaries[name] = summary.trim().slice(0, 240)
      }
    }
    const existing = this.indexCache.entries[entry.pluginId]
    const nextEntry: CachedPluginIndexEntry = {
      pluginId: entry.pluginId,
      moduleName: entry.moduleName || existing?.moduleName || entry.pluginId,
      toolNames: cleanTools,
      toolSummaries: cleanSummaries,
      indexedAt: entry.indexedAt ?? Date.now(),
      source: entry.source,
    }

    const unchanged = existing
      && existing.moduleName === nextEntry.moduleName
      && existing.source === nextEntry.source
      && existing.toolNames.length === nextEntry.toolNames.length
      && existing.toolNames.every((t, i) => t === nextEntry.toolNames[i])
      && Object.keys(existing.toolSummaries).length === Object.keys(nextEntry.toolSummaries).length
      && Object.entries(nextEntry.toolSummaries).every(([k, v]) => existing.toolSummaries[k] === v)

    this.indexCache = {
      ...this.indexCache,
      entries: {
        ...this.indexCache.entries,
        [entry.pluginId]: nextEntry,
      },
      updatedAt: Date.now(),
    }

    if (immediate) {
      if (this.indexFlushTimer) {
        clearTimeout(this.indexFlushTimer)
        this.indexFlushTimer = null
      }
      return this.enqueueIndexPersist()
    }

    if (unchanged) return

    if (!this.indexFlushTimer) {
      this.indexFlushTimer = setTimeout(() => {
        this.indexFlushTimer = null
        void this.enqueueIndexPersist()
      }, 150)
      this.indexFlushTimer.unref?.()
    }
  }

  // ---- Per-Session Activation State ----

  hasSessionRecord(sessionId: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.sessions.sessions, sessionId)
  }

  getSessionActivatedPlugins(sessionId: string): readonly string[] {
    return this.sessions.sessions[sessionId]?.plugins ?? []
  }

  /**
   * Synchronously records a plugin as activated for `sessionId` and persists asynchronously.
   * Returns `true` if newly added, `false` if already activated.
   */
  addSessionActivatedPlugin(sessionId: string, pluginId: string): boolean {
    const sid = sessionId.trim()
    const pid = pluginId.trim()
    if (!sid || !pid) return false
    const existing = this.sessions.sessions[sid]?.plugins ?? []
    if (existing.includes(pid)) return false
    const nextPlugins = [...existing, pid]
    this.setSessionActivatedPluginsSync(sid, nextPlugins)
    return true
  }

  /**
   * Synchronously sets the activated plugin snapshot for `sessionId` (used for subagent inheritance)
   * and persists asynchronously.
   */
  setSessionActivatedPluginsSync(sessionId: string, pluginIds: readonly string[]): void {
    const sid = sessionId.trim()
    if (!sid) return
    const clean = normalizeStringList(pluginIds, 200)
    const nextSessions: Record<string, PersistedSessionActivation> = {
      ...this.sessions.sessions,
      [sid]: {
        plugins: clean,
        updatedAt: Date.now(),
      },
    }

    // Prune oldest records if exceeding cap
    const keys = Object.keys(nextSessions)
    if (keys.length > MAX_PERSISTED_SESSIONS) {
      keys.sort((a, b) => (nextSessions[a]?.updatedAt ?? 0) - (nextSessions[b]?.updatedAt ?? 0))
      const toDrop = keys.length - MAX_PERSISTED_SESSIONS
      for (let i = 0; i < toDrop; i++) {
        const dropKey = keys[i]
        if (dropKey && dropKey !== sid) delete nextSessions[dropKey]
      }
    }

    this.sessions = {
      version: 1,
      sessions: nextSessions,
      updatedAt: Date.now(),
    }
    void this.enqueueSessionsPersist()
  }

  async flush(): Promise<void> {
    if (this.indexFlushTimer) {
      clearTimeout(this.indexFlushTimer)
      this.indexFlushTimer = null
      void this.enqueueIndexPersist()
    }
    await Promise.all([this.configChain, this.indexChain, this.sessionsChain])
  }

  dispose(): void {
    if (this.indexFlushTimer) {
      clearTimeout(this.indexFlushTimer)
      this.indexFlushTimer = null
      void this.enqueueIndexPersist()
    }
  }
}
