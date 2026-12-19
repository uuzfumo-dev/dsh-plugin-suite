import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkTrackedItem, previewIndexCatalog, type CheckContext, type FetchFn } from './checkers.ts'
import {
  classifyBundleSource,
  extractPinnedCommit,
  isValidIndexUrl,
  isValidPackageName,
  normalizeRegistryUrl,
  parseGithubTarget,
} from './parsers.ts'
import {
  effectivePackageName,
  MAX_ITEMS,
  type GithubTrackMode,
  type IndexPreviewPlugin,
  type InstalledBundleSnapshot,
  type MarketIndexInfo,
  type PersistedTrackerState,
  type TrackedItemInput,
  type TrackedPlugin,
  type TrackerSettings,
  type TrackerSnapshotPayload,
} from './shared.ts'
import { maskSecretToken, type TrackerStorage } from './storage.ts'

export interface HostServices {
  getPluginManager: () => any
  getPluginMarket: () => any
  fetchFn?: FetchFn
}

const VALID_GITHUB_MODES = new Set<GithubTrackMode>(['auto', 'release', 'tag', 'commit', 'package-json'])

function resolveLocalizedMetaTitle(meta: any): string | undefined {
  if (!meta || typeof meta !== 'object') return undefined
  const title = meta.title
  if (typeof title === 'string') return title.trim() || undefined
  if (title && typeof title === 'object') {
    for (const key of ['zh', 'zh-CN', 'en', 'en-US']) {
      if (typeof title[key] === 'string' && title[key].trim()) return title[key].trim()
    }
    for (const v of Object.values(title)) {
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
  }
  return undefined
}

async function detectLocalRepoUrl(source: string | undefined): Promise<string | undefined> {
  if (!source) return undefined
  // Direct git source (github:owner/repo, git+https://github.com/...)
  const fromSpec = parseGithubTarget(source)
  if (fromSpec) return fromSpec.repoUrl

  // Local link:/path or file:/path -> inspect package.json repository field
  if (source.startsWith('link:') || source.startsWith('file:')) {
    const dir = source.replace(/^(?:link:|file:)/, '')
    try {
      const raw = await readFile(join(dir, 'package.json'), 'utf8')
      const pkg = JSON.parse(raw)
      const repoField = typeof pkg.repository === 'string'
        ? pkg.repository
        : typeof pkg.repository?.url === 'string' ? pkg.repository.url : undefined
      if (repoField) {
        const parsed = parseGithubTarget(repoField)
        if (parsed) return parsed.repoUrl
      }
      if (typeof pkg.homepage === 'string') {
        const parsed = parseGithubTarget(pkg.homepage)
        if (parsed) return parsed.repoUrl
      }
    } catch {
      // ignore unreadable local manifests
    }
  }
  return undefined
}

export function normalizeItemInput(input: TrackedItemInput, existing?: TrackedPlugin): TrackedPlugin {
  const now = new Date().toISOString()
  const id = existing?.id ?? (input.id?.trim() || randomUUID())
  const notes = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim().slice(0, 500) : undefined
  const localVersionOverride = typeof input.localVersionOverride === 'string' && input.localVersionOverride.trim()
    ? input.localVersionOverride.trim().slice(0, 64)
    : undefined
  const explicitPkg = input.packageName?.trim()
  if (explicitPkg && !isValidPackageName(explicitPkg)) {
    throw new Error('Invalid package name format')
  }

  if (input.kind === 'npm') {
    const npmPackage = (input.npmPackage ?? explicitPkg ?? '').trim()
    if (!isValidPackageName(npmPackage)) {
      throw new Error('Please provide a valid npm package name')
    }
    const registry = input.registry?.trim() ? normalizeRegistryUrl(input.registry) : undefined
    if (input.registry?.trim() && !registry) {
      throw new Error('Invalid npm registry URL')
    }
    const distTag = input.distTag?.trim() ? input.distTag.trim().slice(0, 64) : undefined
    const label = input.label?.trim() || npmPackage
    return {
      id,
      kind: 'npm',
      label,
      packageName: explicitPkg || npmPackage,
      npmPackage,
      ...(registry ? { registry } : {}),
      ...(distTag ? { distTag } : {}),
      ...(localVersionOverride ? { localVersionOverride } : {}),
      ...(notes ? { notes } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(existing?.lastCheckedAt ? { lastCheckedAt: existing.lastCheckedAt } : {}),
      ...(existing?.lastResult ? { lastResult: existing.lastResult } : {}),
    }
  }

  if (input.kind === 'github') {
    const rawRepo = (input.repoUrl ?? '').trim()
    const parsed = parseGithubTarget(rawRepo)
    if (!parsed) {
      throw new Error('Please provide a valid GitHub repository URL (e.g. https://github.com/owner/repo)')
    }
    const branch = input.branch?.trim() || parsed.branch
    const subpath = input.subpath?.trim()?.replace(/^\/+|\/+$/g, '') || parsed.subpath
    const githubMode: GithubTrackMode = input.githubMode && VALID_GITHUB_MODES.has(input.githubMode)
      ? input.githubMode
      : 'auto'
    const label = input.label?.trim() || explicitPkg || `${parsed.owner}/${parsed.repo}`
    return {
      id,
      kind: 'github',
      label,
      ...(explicitPkg ? { packageName: explicitPkg } : {}),
      repoUrl: parsed.repoUrl,
      owner: parsed.owner,
      repo: parsed.repo,
      ...(branch ? { branch } : {}),
      ...(subpath ? { subpath } : {}),
      githubMode,
      ...(localVersionOverride ? { localVersionOverride } : {}),
      ...(notes ? { notes } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(existing?.lastCheckedAt ? { lastCheckedAt: existing.lastCheckedAt } : {}),
      ...(existing?.lastResult ? { lastResult: existing.lastResult } : {}),
    }
  }

  if (input.kind === 'index') {
    const indexUrl = (input.indexUrl ?? '').trim()
    if (!isValidIndexUrl(indexUrl)) {
      throw new Error('Please provide a valid index source URL (https:// or git+https://)')
    }
    const indexPluginName = (input.indexPluginName ?? explicitPkg ?? '').trim()
    if (!isValidPackageName(indexPluginName)) {
      throw new Error('Please provide a valid plugin package name from the index')
    }
    const label = input.label?.trim() || indexPluginName
    return {
      id,
      kind: 'index',
      label,
      packageName: explicitPkg || indexPluginName,
      indexUrl,
      indexPluginName,
      ...(localVersionOverride ? { localVersionOverride } : {}),
      ...(notes ? { notes } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(existing?.lastCheckedAt ? { lastCheckedAt: existing.lastCheckedAt } : {}),
      ...(existing?.lastResult ? { lastResult: existing.lastResult } : {}),
    }
  }

  throw new Error('Unsupported tracker source kind')
}

export interface TrackerHostService {
  getSnapshot(): Promise<TrackerSnapshotPayload>
  addItem(input: TrackedItemInput, checkImmediately?: boolean): Promise<{ item: TrackedPlugin; snapshot: TrackerSnapshotPayload }>
  updateItem(id: string, input: TrackedItemInput, checkImmediately?: boolean): Promise<{ item: TrackedPlugin; snapshot: TrackerSnapshotPayload }>
  setLocalVersion(id: string, localVersion: string | null): Promise<{ item: TrackedPlugin; snapshot: TrackerSnapshotPayload }>
  removeItem(id: string): Promise<TrackerSnapshotPayload>
  importItems(inputs: readonly TrackedItemInput[], checkImmediately?: boolean): Promise<{ added: number; skipped: number; snapshot: TrackerSnapshotPayload }>
  checkItem(id: string): Promise<{ item: TrackedPlugin; snapshot: TrackerSnapshotPayload }>
  checkAll(): Promise<TrackerSnapshotPayload>
  updateSettings(patch: Partial<TrackerSettings> & { githubToken?: string | null }): Promise<TrackerSnapshotPayload>
  previewIndex(indexUrl: string): Promise<{ title?: string; plugins: IndexPreviewPlugin[] }>
  startAutoCheckTimer(): () => void
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      results[idx] = await worker(items[idx])
    }
  })
  await Promise.all(runners)
  return results
}

function itemDedupeKey(item: TrackedPlugin): string {
  if (item.kind === 'npm') return `npm::${item.npmPackage}::${item.registry ?? ''}::${item.distTag ?? ''}`
  if (item.kind === 'github') return `github::${item.owner}/${item.repo}::${item.branch ?? ''}::${item.subpath ?? ''}`
  return `index::${item.indexUrl}::${item.indexPluginName}`
}

export function createTrackerHostService(storage: TrackerStorage, services: HostServices): TrackerHostService {
  let checkAllInFlight: Promise<TrackerSnapshotPayload> | null = null
  let timerHandle: ReturnType<typeof setInterval> | null = null

  const listInstalledBundles = async (): Promise<InstalledBundleSnapshot[]> => {
    const pm = services.getPluginManager()
    if (!pm || typeof pm.listBundles !== 'function') return []
    try {
      const bundles = await pm.listBundles({})
      if (!Array.isArray(bundles)) return []
      const snapshots: InstalledBundleSnapshot[] = []
      for (const b of bundles) {
        if (!b || typeof b.name !== 'string') continue
        const source = typeof b.source === 'string' ? b.source : undefined
        const sourceType = classifyBundleSource(source, Boolean(b.official), b.update)
        const pinnedCommit = extractPinnedCommit(source)
        const detectedRepoUrl = b.installed && !b.official
          ? await detectLocalRepoUrl(source)
          : undefined
        snapshots.push({
          name: b.name,
          title: resolveLocalizedMetaTitle(b.meta),
          version: typeof b.version === 'string' ? b.version : undefined,
          installed: Boolean(b.installed),
          enabled: Boolean(b.enabled),
          official: Boolean(b.official),
          source,
          sourceType,
          pinnedCommit,
          update: b.update === 'registry' || b.update === 'git' ? b.update : undefined,
          detectedRepoUrl,
        })
      }
      return snapshots
    } catch {
      return []
    }
  }

  const listConfiguredIndexes = async (): Promise<MarketIndexInfo[]> => {
    const market = services.getPluginMarket()
    if (!market || typeof market.listIndexes !== 'function') return []
    try {
      const list = await market.listIndexes()
      if (!Array.isArray(list)) return []
      return list
        .filter((entry) => entry && typeof entry.url === 'string')
        .map((entry) => ({
          url: entry.url,
          title: typeof entry.title === 'string' ? entry.title : resolveLocalizedMetaTitle({ title: entry.title }),
          description: typeof entry.description === 'string'
            ? entry.description
            : resolveLocalizedMetaTitle({ title: entry.description }),
          error: typeof entry.error === 'string' ? entry.error : undefined,
        }))
    } catch {
      return []
    }
  }

  const buildCheckContext = async (state: PersistedTrackerState): Promise<CheckContext> => {
    const secrets = await storage.readSecrets()
    const pm = services.getPluginManager()
    const dshRegistries: string[] = []
    if (pm && typeof pm.registries === 'function') {
      try {
        const regInfo = await pm.registries()
        if (typeof regInfo?.active === 'string') dshRegistries.push(regInfo.active)
        if (typeof regInfo?.configured === 'string') dshRegistries.push(regInfo.configured)
        if (Array.isArray(regInfo?.fallbacks)) {
          for (const f of regInfo.fallbacks) {
            if (typeof f === 'string') dshRegistries.push(f)
          }
        }
      } catch {
        // ignore
      }
    }
    return {
      fetchFn: services.fetchFn,
      settings: state.settings,
      githubToken: secrets.githubToken,
      dshRegistries,
      pluginMarket: services.getPluginMarket() ?? undefined,
    }
  }

  const buildSnapshot = async (state?: PersistedTrackerState): Promise<TrackerSnapshotPayload> => {
    const current = state ?? (await storage.readState())
    const [secrets, installedBundles, configuredIndexes] = await Promise.all([
      storage.readSecrets(),
      listInstalledBundles(),
      listConfiguredIndexes(),
    ])
    return {
      items: current.items,
      settings: current.settings,
      hasGithubToken: Boolean(secrets.githubToken),
      githubTokenHint: maskSecretToken(secrets.githubToken),
      installedBundles,
      configuredIndexes,
      updatedAt: current.updatedAt,
    }
  }

  const checkAllImpl = async (): Promise<TrackerSnapshotPayload> => {
    if (checkAllInFlight) return await checkAllInFlight
    const run = (async () => {
      const state = await storage.readState()
      if (state.items.length === 0) return await buildSnapshot(state)
      const ctx = await buildCheckContext(state)
      const results = await runWithConcurrency(state.items, 4, async (item) => {
        const result = await checkTrackedItem(item, ctx)
        return { id: item.id, result }
      })
      const byId = new Map(results.map((r) => [r.id, r.result]))
      const updated = await storage.updateState((cur) => ({
        ...cur,
        items: cur.items.map((item) => {
          const result = byId.get(item.id)
          if (!result) return item
          return {
            ...item,
            lastCheckedAt: result.checkedAt,
            lastResult: result,
          }
        }),
      }))
      return await buildSnapshot(updated)
    })()

    checkAllInFlight = run
    try {
      return await run
    } finally {
      checkAllInFlight = null
    }
  }

  const rescheduleTimer = async () => {
    if (timerHandle) {
      clearInterval(timerHandle)
      timerHandle = null
    }
    const state = await storage.readState()
    const mins = state.settings.autoCheckIntervalMinutes
    if (mins > 0) {
      const ms = Math.max(5, mins) * 60 * 1000
      timerHandle = setInterval(() => {
        checkAllImpl().catch(() => undefined)
      }, ms)
      if (typeof timerHandle.unref === 'function') timerHandle.unref()
    }
  }

  return {
    async getSnapshot(): Promise<TrackerSnapshotPayload> {
      return await buildSnapshot()
    },

    async addItem(input: TrackedItemInput, checkImmediately = true) {
      let item = normalizeItemInput(input)
      const state = await storage.updateState((cur) => {
        if (cur.items.length >= MAX_ITEMS) {
          throw new Error(`Maximum tracked plugin limit (${MAX_ITEMS}) reached`)
        }
        return {
          ...cur,
          items: [item, ...cur.items],
        }
      })

      if (checkImmediately) {
        const ctx = await buildCheckContext(state)
        const result = await checkTrackedItem(item, ctx)
        const checkedState = await storage.updateState((cur) => ({
          ...cur,
          items: cur.items.map((it) => (it.id === item.id ? { ...it, lastCheckedAt: result.checkedAt, lastResult: result } : it)),
        }))
        item = checkedState.items.find((it) => it.id === item.id) ?? item
        return { item, snapshot: await buildSnapshot(checkedState) }
      }

      return { item, snapshot: await buildSnapshot(state) }
    },

    async updateItem(id: string, input: TrackedItemInput, checkImmediately = true) {
      let updatedItem: TrackedPlugin | undefined
      const state = await storage.updateState((cur) => {
        const existing = cur.items.find((it) => it.id === id)
        if (!existing) throw new Error('Tracked item not found')
        const next = normalizeItemInput({ ...input, id }, existing)
        // Clear stale result if core source changed
        const sourceChanged = itemDedupeKey(existing) !== itemDedupeKey(next)
          || existing.githubMode !== next.githubMode
        updatedItem = sourceChanged
          ? { ...next, lastCheckedAt: undefined, lastResult: undefined }
          : next
        return {
          ...cur,
          items: cur.items.map((it) => (it.id === id ? updatedItem! : it)),
        }
      })

      if (checkImmediately && updatedItem) {
        const target = updatedItem
        const ctx = await buildCheckContext(state)
        const result = await checkTrackedItem(target, ctx)
        const checkedState = await storage.updateState((cur) => ({
          ...cur,
          items: cur.items.map((it) => (it.id === target.id ? { ...it, lastCheckedAt: result.checkedAt, lastResult: result } : it)),
        }))
        updatedItem = checkedState.items.find((it) => it.id === target.id) ?? target
        return { item: updatedItem, snapshot: await buildSnapshot(checkedState) }
      }

      return { item: updatedItem!, snapshot: await buildSnapshot(state) }
    },

    async setLocalVersion(id: string, localVersion: string | null) {
      let updatedItem: TrackedPlugin | undefined
      const cleaned = typeof localVersion === 'string' && localVersion.trim()
        ? localVersion.trim().slice(0, 64)
        : undefined
      const state = await storage.updateState((cur) => {
        const existing = cur.items.find((it) => it.id === id)
        if (!existing) throw new Error('Tracked item not found')
        const { localVersionOverride: _removed, ...rest } = existing
        updatedItem = {
          ...rest,
          ...(cleaned ? { localVersionOverride: cleaned } : {}),
          updatedAt: new Date().toISOString(),
        }
        return {
          ...cur,
          items: cur.items.map((it) => (it.id === id ? updatedItem! : it)),
        }
      })
      return { item: updatedItem!, snapshot: await buildSnapshot(state) }
    },

    async removeItem(id: string): Promise<TrackerSnapshotPayload> {
      const updated = await storage.updateState((cur) => ({
        ...cur,
        items: cur.items.filter((it) => it.id !== id),
      }))
      return await buildSnapshot(updated)
    },

    async importItems(inputs: readonly TrackedItemInput[], checkImmediately = true) {
      let addedItems: TrackedPlugin[] = []
      let skipped = 0
      const state = await storage.updateState((cur) => {
        const existingKeys = new Set(cur.items.map(itemDedupeKey))
        const nextItems = [...cur.items]
        const created: TrackedPlugin[] = []

        for (const rawInput of inputs) {
          if (nextItems.length >= MAX_ITEMS) {
            skipped++
            continue
          }
          try {
            const candidate = normalizeItemInput(rawInput)
            const key = itemDedupeKey(candidate)
            if (existingKeys.has(key)) {
              skipped++
              continue
            }
            existingKeys.add(key)
            nextItems.unshift(candidate)
            created.push(candidate)
          } catch {
            skipped++
          }
        }
        addedItems = created
        return { ...cur, items: nextItems }
      })

      if (checkImmediately && addedItems.length > 0) {
        const ctx = await buildCheckContext(state)
        const results = await runWithConcurrency(addedItems, 4, async (item) => ({
          id: item.id,
          result: await checkTrackedItem(item, ctx),
        }))
        const byId = new Map(results.map((r) => [r.id, r.result]))
        const checkedState = await storage.updateState((cur) => ({
          ...cur,
          items: cur.items.map((it) => {
            const result = byId.get(it.id)
            return result ? { ...it, lastCheckedAt: result.checkedAt, lastResult: result } : it
          }),
        }))
        return {
          added: addedItems.length,
          skipped,
          snapshot: await buildSnapshot(checkedState),
        }
      }

      return {
        added: addedItems.length,
        skipped,
        snapshot: await buildSnapshot(state),
      }
    },

    async checkItem(id: string) {
      const state = await storage.readState()
      const existing = state.items.find((it) => it.id === id)
      if (!existing) throw new Error('Tracked item not found')
      const ctx = await buildCheckContext(state)
      const result = await checkTrackedItem(existing, ctx)
      const updated = await storage.updateState((cur) => ({
        ...cur,
        items: cur.items.map((it) => (it.id === id ? { ...it, lastCheckedAt: result.checkedAt, lastResult: result } : it)),
      }))
      const item = updated.items.find((it) => it.id === id) ?? { ...existing, lastCheckedAt: result.checkedAt, lastResult: result }
      return { item, snapshot: await buildSnapshot(updated) }
    },

    async checkAll(): Promise<TrackerSnapshotPayload> {
      return await checkAllImpl()
    },

    async updateSettings(patch: Partial<TrackerSettings> & { githubToken?: string | null }) {
      if (patch.defaultRegistry !== undefined && patch.defaultRegistry.trim()) {
        const norm = normalizeRegistryUrl(patch.defaultRegistry)
        if (!norm) throw new Error('Invalid default registry URL')
      }

      if (patch.githubToken !== undefined) {
        if (patch.githubToken === null || patch.githubToken === '') {
          await storage.writeSecrets({})
        } else if (typeof patch.githubToken === 'string') {
          await storage.writeSecrets({ githubToken: patch.githubToken.trim() })
        }
      }

      const updated = await storage.updateState((cur) => ({
        ...cur,
        settings: {
          autoCheckIntervalMinutes: patch.autoCheckIntervalMinutes !== undefined
            ? Math.max(0, Math.min(10080, Math.round(Number(patch.autoCheckIntervalMinutes) || 0)))
            : cur.settings.autoCheckIntervalMinutes,
          defaultRegistry: patch.defaultRegistry !== undefined
            ? (patch.defaultRegistry.trim() ? normalizeRegistryUrl(patch.defaultRegistry)! : '')
            : cur.settings.defaultRegistry,
          includePrerelease: patch.includePrerelease !== undefined
            ? Boolean(patch.includePrerelease)
            : cur.settings.includePrerelease,
        },
      }))
      await rescheduleTimer()
      return await buildSnapshot(updated)
    },

    async previewIndex(indexUrl: string): Promise<{ title?: string; plugins: IndexPreviewPlugin[] }> {
      const cleanUrl = indexUrl.trim()
      if (!isValidIndexUrl(cleanUrl)) {
        throw new Error('Invalid index source URL')
      }
      const state = await storage.readState()
      const [ctx, bundles] = await Promise.all([
        buildCheckContext(state),
        listInstalledBundles(),
      ])
      const installedNames = new Set(bundles.filter((b) => b.installed).map((b) => b.name))
      const trackedKeys = new Set(
        state.items
          .filter((it) => it.kind === 'index' && it.indexUrl && effectivePackageName(it))
          .map((it) => `${it.indexUrl}::${effectivePackageName(it)}`),
      )
      return await previewIndexCatalog(cleanUrl, ctx, installedNames, trackedKeys)
    },

    startAutoCheckTimer(): () => void {
      rescheduleTimer().catch(() => undefined)
      return () => {
        if (timerHandle) {
          clearInterval(timerHandle)
          timerHandle = null
        }
      }
    },
  }
}
