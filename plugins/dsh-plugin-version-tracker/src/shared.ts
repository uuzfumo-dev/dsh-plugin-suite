import { compareSemver, normalizeVersionDisplay } from './semver.ts'

export const PLUGIN_ID = 'dsh-plugin-version-tracker'
export const API_PATH = '/api/dsh-plugin-version-tracker'
export const LOCALE_NS = 'dshPluginVersionTracker'
export const MAX_ITEMS = 200

export type TrackerSourceKind = 'index' | 'npm' | 'github'
export type GithubTrackMode = 'auto' | 'release' | 'tag' | 'commit' | 'package-json'
export type VersionStatus = 'update-available' | 'up-to-date' | 'local-newer' | 'not-installed' | 'error' | 'unchecked'

export interface ExtraVersionSignals {
  readonly release?: string
  readonly tag?: string
  readonly packageJson?: string
  readonly commitShort?: string
}

export interface RemoteVersionOption {
  readonly version: string
  readonly commit?: string
  readonly publishedAt?: string
  readonly label?: string
}

export interface VersionCheckResult {
  readonly status: 'ok' | 'error'
  readonly checkedAt: string
  readonly latestVersion?: string
  readonly latestCommit?: string
  readonly publishedAt?: string
  readonly releaseTitle?: string
  readonly releaseUrl?: string
  readonly releaseNotes?: string
  readonly installSpec?: string
  readonly installRegistry?: string
  readonly sourceKind?: 'npm' | 'git'
  readonly extraVersions?: ExtraVersionSignals
  readonly availableVersions?: readonly RemoteVersionOption[]
  readonly error?: string
}

export interface TrackedPlugin {
  readonly id: string
  readonly kind: TrackerSourceKind
  readonly label: string
  readonly packageName?: string
  // Index source fields
  readonly indexUrl?: string
  readonly indexPluginName?: string
  // npm fields
  readonly npmPackage?: string
  readonly registry?: string
  readonly distTag?: string
  // GitHub fields
  readonly repoUrl?: string
  readonly owner?: string
  readonly repo?: string
  readonly branch?: string
  readonly subpath?: string
  readonly githubMode?: GithubTrackMode
  // Common metadata
  readonly localVersionOverride?: string
  readonly notes?: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastCheckedAt?: string
  readonly lastResult?: VersionCheckResult
}

export interface TrackerSettings {
  readonly autoCheckIntervalMinutes: number
  readonly defaultRegistry: string
  readonly includePrerelease: boolean
}

export interface PersistedTrackerState {
  readonly version: 1
  readonly items: readonly TrackedPlugin[]
  readonly settings: TrackerSettings
  readonly updatedAt: string
}

export interface InstalledBundleSnapshot {
  readonly name: string
  readonly title?: string
  readonly version?: string
  readonly installed: boolean
  readonly enabled: boolean
  readonly official: boolean
  readonly source?: string
  readonly sourceType: 'registry' | 'git' | 'link' | 'official' | 'other'
  readonly pinnedCommit?: string
  readonly update?: 'registry' | 'git'
  readonly detectedRepoUrl?: string
}

export interface MarketIndexInfo {
  readonly url: string
  readonly title?: string
  readonly description?: string
  readonly error?: string
}

export interface IndexPreviewPlugin {
  readonly name: string
  readonly title: string
  readonly description?: string
  readonly latestVersion?: string
  readonly publishedAt?: string
  readonly repositoryUrl?: string
  readonly installed?: boolean
  readonly alreadyTracked?: boolean
}

export interface TrackerSnapshotPayload {
  readonly items: readonly TrackedPlugin[]
  readonly settings: TrackerSettings
  readonly hasGithubToken: boolean
  readonly githubTokenHint?: string
  readonly installedBundles: readonly InstalledBundleSnapshot[]
  readonly configuredIndexes: readonly MarketIndexInfo[]
  readonly updatedAt: string
}

export interface TrackedItemInput {
  readonly id?: string
  readonly kind: TrackerSourceKind
  readonly label?: string
  readonly packageName?: string
  readonly indexUrl?: string
  readonly indexPluginName?: string
  readonly npmPackage?: string
  readonly registry?: string
  readonly distTag?: string
  readonly repoUrl?: string
  readonly branch?: string
  readonly subpath?: string
  readonly githubMode?: GithubTrackMode
  readonly localVersionOverride?: string
  readonly notes?: string
}

export const DEFAULT_SETTINGS: TrackerSettings = {
  autoCheckIntervalMinutes: 0,
  defaultRegistry: '',
  includePrerelease: false,
}

export function createEmptyState(): PersistedTrackerState {
  return {
    version: 1,
    items: [],
    settings: { ...DEFAULT_SETTINGS },
    updatedAt: new Date().toISOString(),
  }
}

export function shortSha(sha: string | undefined): string {
  if (!sha) return ''
  return sha.slice(0, 7)
}

const COMMIT_LIKE_RE = /^#?[0-9a-f]{7,40}$/i

export function isCommitLike(value: string | undefined | null): boolean {
  return Boolean(value && COMMIT_LIKE_RE.test(value.trim()))
}

export function normalizeCommitLike(value: string): string {
  return value.trim().replace(/^#/, '').toLowerCase()
}

function commitsMatch(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  const na = normalizeCommitLike(a)
  const nb = normalizeCommitLike(b)
  return na === nb || na.startsWith(nb) || nb.startsWith(na)
}

/**
 * Determine comparison status between a tracked item's last check result
 * and either the user's manually selected local version or the matching
 * installed bundle in the current DSH profile.
 */
export function evaluateVersionStatus(
  item: TrackedPlugin,
  bundle: InstalledBundleSnapshot | undefined,
): VersionStatus {
  const result = item.lastResult
  if (!result) return 'unchecked'
  if (result.status === 'error') return 'error'

  const manualLocal = item.localVersionOverride?.trim()
  const remoteVersion = result.latestVersion

  // Manual local baseline version takes precedence (works even when upstream is not mounted)
  if (manualLocal) {
    if (isCommitLike(manualLocal)) {
      if (result.latestCommit) {
        return commitsMatch(manualLocal, result.latestCommit) ? 'up-to-date' : 'update-available'
      }
      if (remoteVersion && isCommitLike(remoteVersion)) {
        return commitsMatch(manualLocal, remoteVersion) ? 'up-to-date' : 'update-available'
      }
      return 'unchecked'
    }

    if (remoteVersion) {
      const cmp = compareSemver(remoteVersion, manualLocal)
      if (cmp !== null) {
        if (cmp > 0) return 'update-available'
        if (cmp < 0) return 'local-newer'
        return 'up-to-date'
      }
      if (normalizeVersionDisplay(remoteVersion) === normalizeVersionDisplay(manualLocal)) {
        return 'up-to-date'
      }
      return 'update-available'
    }
    return 'unchecked'
  }

  if (!bundle || !bundle.installed) return 'not-installed'

  const localVersion = bundle.version

  // If GitHub commit mode, or installed via pinned Git commit with a remote commit available
  if (item.kind === 'github' && item.githubMode === 'commit') {
    if (bundle.pinnedCommit && result.latestCommit) {
      return commitsMatch(bundle.pinnedCommit, result.latestCommit)
        ? 'up-to-date'
        : 'update-available'
    }
    // If local isn't pinned to a git commit (e.g. link:), compare semver if package.json version available
    if (result.extraVersions?.packageJson && localVersion) {
      const cmp = compareSemver(result.extraVersions.packageJson, localVersion)
      if (cmp !== null) {
        if (cmp > 0) return 'update-available'
        if (cmp < 0) return 'local-newer'
        return 'up-to-date'
      }
    }
    return 'unchecked'
  }

  // SemVer comparison first
  if (remoteVersion && localVersion) {
    const cmp = compareSemver(remoteVersion, localVersion)
    if (cmp !== null) {
      if (cmp > 0) return 'update-available'
      if (cmp < 0) return 'local-newer'
      // Same semver: if both have pinned commit SHAs and they differ, flag update available
      if (
        bundle.pinnedCommit
        && result.latestCommit
        && !commitsMatch(bundle.pinnedCommit, result.latestCommit)
      ) {
        return 'update-available'
      }
      return 'up-to-date'
    }
    if (normalizeVersionDisplay(remoteVersion) === normalizeVersionDisplay(localVersion)) {
      return 'up-to-date'
    }
  }

  // Commit fallback when version isn't semver
  if (bundle.pinnedCommit && result.latestCommit) {
    return commitsMatch(bundle.pinnedCommit, result.latestCommit)
      ? 'up-to-date'
      : 'update-available'
  }

  return 'unchecked'
}

export function effectivePackageName(item: TrackedPlugin): string | undefined {
  if (item.packageName?.trim()) return item.packageName.trim()
  if (item.kind === 'npm' && item.npmPackage?.trim()) return item.npmPackage.trim()
  if (item.kind === 'index' && item.indexPluginName?.trim()) return item.indexPluginName.trim()
  return undefined
}
