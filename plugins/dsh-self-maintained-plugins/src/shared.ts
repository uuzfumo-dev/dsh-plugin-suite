export const PLUGIN_ID = 'dsh-self-maintained-plugins'
export const API_PATH = '/api/dsh-self-maintained-plugins'
export const STORAGE_KEY = 'dsh-self-maintained-plugins:v1'
export const MAX_PACKAGES = 500

export type GroupTarget = 'installed' | 'self-maintained'

export interface GroupState {
  readonly packages: readonly string[]
  readonly initialized: boolean
  readonly updatedAt: number
}

export type ApiRequest =
  | { readonly action: 'list' }
  | { readonly action: 'move'; readonly packageName: string; readonly target: GroupTarget }
  | { readonly action: 'set'; readonly packages: readonly string[] }

const PACKAGE_NAME_RE = /^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/

/** Validate an npm / DSH plugin package name without accepting path traversal or control chars. */
export function isValidPackageName(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > 214) return false
  if (value.includes('..') || value.startsWith('.') || value.endsWith('.')) return false
  return PACKAGE_NAME_RE.test(value)
}

/** Deduplicate and filter a list of package names while preserving insertion order. */
export function normalizePackageList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (!isValidPackageName(item) || seen.has(item)) continue
    seen.add(item)
    result.push(item)
    if (result.length >= MAX_PACKAGES) break
  }
  return result
}

/** Pure state transition: move a package into either 'self-maintained' or 'installed'. */
export function applyMove(
  packages: readonly string[],
  packageName: string,
  target: GroupTarget,
): string[] {
  const current = normalizePackageList(packages)
  if (!isValidPackageName(packageName)) return current
  if (target === 'self-maintained') {
    if (current.includes(packageName)) return current
    if (current.length >= MAX_PACKAGES) return current
    return [...current, packageName]
  }
  return current.filter(name => name !== packageName)
}

/** Partition visible installed bundle names into regular installed vs self-maintained groups. */
export function partitionPackages(
  allPackageNames: readonly string[],
  selfMaintained: ReadonlySet<string>,
): { installed: string[]; selfMaintained: string[] } {
  const installed: string[] = []
  const maintained: string[] = []
  for (const name of allPackageNames) {
    if (selfMaintained.has(name)) maintained.push(name)
    else installed.push(name)
  }
  return { installed, selfMaintained: maintained }
}

/** Sanitize a profile name for use as a JSON filename component. */
export function sanitizeProfileName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) return 'default'
  const cleaned = name.trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : 'default'
}
