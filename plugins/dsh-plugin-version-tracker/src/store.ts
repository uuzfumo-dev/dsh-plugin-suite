import {
  API_PATH,
  DEFAULT_SETTINGS,
  effectivePackageName,
  evaluateVersionStatus,
  type IndexPreviewPlugin,
  type InstalledBundleSnapshot,
  type MarketIndexInfo,
  type TrackedItemInput,
  type TrackedPlugin,
  type TrackerSettings,
  type TrackerSnapshotPayload,
  type VersionStatus,
} from './shared.ts'

export interface TrackerStoreSnapshot {
  readonly loaded: boolean
  readonly loading: boolean
  readonly checkingAll: boolean
  readonly checkingIds: ReadonlySet<string>
  readonly items: readonly TrackedPlugin[]
  readonly settings: TrackerSettings
  readonly hasGithubToken: boolean
  readonly githubTokenHint?: string
  readonly installedBundles: readonly InstalledBundleSnapshot[]
  readonly configuredIndexes: readonly MarketIndexInfo[]
  readonly error?: string
  readonly notice?: string
}

export interface TrackerStore {
  getSnapshot(): TrackerStoreSnapshot
  subscribe(listener: () => void): () => void
  refresh(): Promise<void>
  addItem(input: TrackedItemInput, checkImmediately?: boolean): Promise<TrackedPlugin>
  updateItem(id: string, input: TrackedItemInput, checkImmediately?: boolean): Promise<TrackedPlugin>
  setLocalVersion(id: string, localVersion: string | null): Promise<TrackedPlugin>
  removeItem(id: string): Promise<void>
  importItems(inputs: readonly TrackedItemInput[], checkImmediately?: boolean): Promise<{ added: number; skipped: number }>
  checkItem(id: string): Promise<void>
  checkAll(): Promise<void>
  updateSettings(patch: Partial<TrackerSettings> & { githubToken?: string | null }): Promise<void>
  previewIndex(indexUrl: string): Promise<{ title?: string; plugins: IndexPreviewPlugin[] }>
  clearMessages(): void
  setNotice(message: string): void
  getBundleByName(name: string | undefined): InstalledBundleSnapshot | undefined
  findItemsForPackage(packageName: string): readonly { item: TrackedPlugin; status: VersionStatus }[]
  dispose(): void
}

async function postApi<T>(payload: Record<string, unknown>): Promise<T> {
  const res = await fetch(API_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(typeof data?.error === 'string' ? data.error : `HTTP ${res.status}`)
  }
  return data as T
}

export function createTrackerStore(): TrackerStore {
  const listeners = new Set<() => void>()
  let disposed = false
  let bundleIndex = new Map<string, InstalledBundleSnapshot>()
  let noticeTimer: ReturnType<typeof setTimeout> | null = null

  let state: TrackerStoreSnapshot = {
    loaded: false,
    loading: false,
    checkingAll: false,
    checkingIds: new Set<string>(),
    items: [],
    settings: { ...DEFAULT_SETTINGS },
    hasGithubToken: false,
    installedBundles: [],
    configuredIndexes: [],
  }

  const emit = () => {
    if (disposed) return
    for (const fn of listeners) {
      try {
        fn()
      } catch {
        // isolate subscriber errors
      }
    }
  }

  const applyPayload = (payload: TrackerSnapshotPayload, extra?: Partial<TrackerStoreSnapshot>) => {
    bundleIndex = new Map(payload.installedBundles.map((b) => [b.name, b]))
    state = {
      ...state,
      loaded: true,
      loading: false,
      items: payload.items,
      settings: payload.settings,
      hasGithubToken: payload.hasGithubToken,
      githubTokenHint: payload.githubTokenHint,
      installedBundles: payload.installedBundles,
      configuredIndexes: payload.configuredIndexes,
      error: undefined,
      ...extra,
    }
    emit()
  }

  const setPatch = (patch: Partial<TrackerStoreSnapshot>) => {
    state = { ...state, ...patch }
    emit()
  }

  const setNotice = (message: string) => {
    if (noticeTimer) clearTimeout(noticeTimer)
    setPatch({ notice: message })
    noticeTimer = setTimeout(() => {
      noticeTimer = null
      if (!disposed) setPatch({ notice: undefined })
    }, 5000)
  }

  const refresh = async (): Promise<void> => {
    setPatch({ loading: true, error: undefined })
    try {
      const payload = await postApi<TrackerSnapshotPayload>({ action: 'snapshot' })
      applyPayload(payload)
    } catch (err) {
      setPatch({
        loaded: true,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // Trigger initial load immediately so detail badges have live data
  void refresh()

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    refresh,

    async addItem(input, checkImmediately = true) {
      const res = await postApi<{ item: TrackedPlugin; snapshot: TrackerSnapshotPayload }>({
        action: 'add',
        item: input,
        checkImmediately,
      })
      applyPayload(res.snapshot)
      return res.item
    },

    async updateItem(id, input, checkImmediately = true) {
      const res = await postApi<{ item: TrackedPlugin; snapshot: TrackerSnapshotPayload }>({
        action: 'update',
        id,
        item: input,
        checkImmediately,
      })
      applyPayload(res.snapshot)
      return res.item
    },

    async setLocalVersion(id, localVersion) {
      const res = await postApi<{ item: TrackedPlugin; snapshot: TrackerSnapshotPayload }>({
        action: 'set-local-version',
        id,
        localVersion,
      })
      applyPayload(res.snapshot)
      return res.item
    },

    async removeItem(id) {
      const snapshot = await postApi<TrackerSnapshotPayload>({ action: 'remove', id })
      applyPayload(snapshot)
    },

    async importItems(inputs, checkImmediately = true) {
      const res = await postApi<{ added: number; skipped: number; snapshot: TrackerSnapshotPayload }>({
        action: 'import',
        items: inputs,
        checkImmediately,
      })
      applyPayload(res.snapshot)
      return { added: res.added, skipped: res.skipped }
    },

    async checkItem(id) {
      const nextChecking = new Set(state.checkingIds)
      nextChecking.add(id)
      setPatch({ checkingIds: nextChecking, error: undefined })
      try {
        const res = await postApi<{ item: TrackedPlugin; snapshot: TrackerSnapshotPayload }>({
          action: 'check',
          id,
        })
        const afterChecking = new Set(state.checkingIds)
        afterChecking.delete(id)
        applyPayload(res.snapshot, { checkingIds: afterChecking })
      } catch (err) {
        const afterChecking = new Set(state.checkingIds)
        afterChecking.delete(id)
        setPatch({
          checkingIds: afterChecking,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    },

    async checkAll() {
      if (state.checkingAll) return
      setPatch({ checkingAll: true, error: undefined })
      try {
        const snapshot = await postApi<TrackerSnapshotPayload>({ action: 'check-all' })
        applyPayload(snapshot, { checkingAll: false })
      } catch (err) {
        setPatch({
          checkingAll: false,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    },

    async updateSettings(patch) {
      const snapshot = await postApi<TrackerSnapshotPayload>({ action: 'settings', settings: patch })
      applyPayload(snapshot)
    },

    async previewIndex(indexUrl) {
      return await postApi<{ title?: string; plugins: IndexPreviewPlugin[] }>({
        action: 'preview-index',
        indexUrl,
      })
    },

    clearMessages() {
      setPatch({ error: undefined, notice: undefined })
    },

    setNotice,

    getBundleByName(name) {
      if (!name) return undefined
      return bundleIndex.get(name)
    },

    findItemsForPackage(packageName) {
      const bundle = bundleIndex.get(packageName)
      return state.items
        .filter((item) => effectivePackageName(item) === packageName)
        .map((item) => ({
          item,
          status: evaluateVersionStatus(item, bundle),
        }))
    },

    dispose() {
      disposed = true
      if (noticeTimer) clearTimeout(noticeTimer)
      listeners.clear()
    },
  }
}
