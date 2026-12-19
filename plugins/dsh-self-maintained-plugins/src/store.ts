import {
  API_PATH,
  applyMove,
  normalizePackageList,
  STORAGE_KEY,
  type ApiRequest,
  type GroupState,
  type GroupTarget,
} from './shared.ts'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface SelfMaintainedStoreOptions {
  readonly fetchImpl?: FetchLike
  readonly storage?: StorageLike | null
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null
}

export interface SelfMaintainedStore {
  getSnapshot(): ReadonlySet<string>
  subscribe(listener: () => void): () => void
  has(packageName: string): boolean
  move(packageName: string, target: GroupTarget): void
  refresh(): Promise<void>
  dispose(): void
}

function readLocalCache(storage: StorageLike | null): string[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) return normalizePackageList(parsed)
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { packages?: unknown }).packages)) {
      return normalizePackageList((parsed as { packages?: unknown }).packages)
    }
    return []
  } catch {
    return []
  }
}

function writeLocalCache(storage: StorageLike | null, packages: readonly string[]): void {
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, packages: [...packages] }))
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function samePackages(a: ReadonlySet<string>, b: readonly string[]): boolean {
  if (a.size !== b.length) return false
  for (const item of b) {
    if (!a.has(item)) return false
  }
  return true
}

export function createSelfMaintainedStore(options: SelfMaintainedStoreOptions = {}): SelfMaintainedStore {
  const fetchImpl: FetchLike | undefined = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined)
  const storage: StorageLike | null = options.storage !== undefined
    ? options.storage
    : (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null)
  const win = options.win !== undefined
    ? options.win
    : (typeof globalThis.window !== 'undefined' ? globalThis.window : null)

  let packages: string[] = readLocalCache(storage)
  let snapshot: ReadonlySet<string> = new Set(packages)
  let localMutationGen = 0
  let writeTail: Promise<void> = Promise.resolve()
  let disposed = false
  let lastFocusRefreshAt = 0
  const listeners = new Set<() => void>()
  const activeControllers = new Set<AbortController>()

  function emit(): void {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // Never allow one subscriber failure to break other subscribers.
      }
    }
  }

  function commitLocal(nextList: readonly string[], persistCache = true): void {
    const normalized = normalizePackageList(nextList)
    if (samePackages(snapshot, normalized) && packages.length === normalized.length && packages.every((v, i) => v === normalized[i])) {
      return
    }
    packages = normalized
    snapshot = new Set(normalized)
    if (persistCache) writeLocalCache(storage, normalized)
    emit()
  }

  async function requestHost(body: ApiRequest): Promise<GroupState | null> {
    if (!fetchImpl || disposed) return null
    const controller = new AbortController()
    activeControllers.add(controller)
    try {
      const response = await fetchImpl(API_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) return null
      const data = await response.json().catch(() => null) as Partial<GroupState> | null
      if (!data || !Array.isArray(data.packages)) return null
      return {
        packages: normalizePackageList(data.packages),
        initialized: Boolean(data.initialized),
        updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : 0,
      }
    } catch {
      return null
    } finally {
      activeControllers.delete(controller)
    }
  }

  async function refresh(): Promise<void> {
    if (disposed) return
    const genAtStart = localMutationGen
    const state = await requestHost({ action: 'list' })
    if (disposed || state === null) return
    // A user mutation happened while the list request was in flight; let the write settle instead.
    if (genAtStart !== localMutationGen) return
    if (!state.initialized && packages.length > 0) {
      // Seed Host storage from local cache once when the Host file does not exist yet.
      const seedGen = ++localMutationGen
      const seeded = await requestHost({ action: 'set', packages })
      if (!disposed && seeded && seedGen === localMutationGen) {
        commitLocal(seeded.packages)
      }
      return
    }
    commitLocal(state.packages)
  }

  function move(packageName: string, target: GroupTarget): void {
    if (disposed) return
    const next = applyMove(packages, packageName, target)
    if (samePackages(snapshot, next)) return
    const gen = ++localMutationGen
    commitLocal(next)

    const task = writeTail.then(async () => {
      if (disposed) return
      const state = await requestHost({ action: 'move', packageName, target })
      if (disposed || !state) return
      if (gen === localMutationGen) {
        commitLocal(state.packages)
      }
    })
    writeTail = task.then(() => {}, () => {})
  }

  const onStorage = (event: Event): void => {
    const storageEvent = event as StorageEvent
    if (storageEvent.key !== STORAGE_KEY) return
    commitLocal(readLocalCache(storage), false)
  }

  const onFocus = (): void => {
    const now = Date.now()
    if (now - lastFocusRefreshAt < 2_000) return
    lastFocusRefreshAt = now
    void refresh()
  }

  if (win) {
    win.addEventListener('storage', onStorage)
    win.addEventListener('focus', onFocus)
  }

  // Trigger initial sync from Host asynchronously.
  void refresh()

  return {
    getSnapshot() {
      return snapshot
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    has(packageName: string) {
      return snapshot.has(packageName)
    },
    move,
    refresh,
    dispose() {
      disposed = true
      if (win) {
        win.removeEventListener('storage', onStorage)
        win.removeEventListener('focus', onFocus)
      }
      for (const controller of activeControllers) {
        controller.abort()
      }
      activeControllers.clear()
      listeners.clear()
    },
  }
}
