/**
 * Lightweight, zero-dependency SemVer parser and comparator.
 * Handles optional leading `v`, prerelease identifiers, and build metadata.
 */

export interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (number | string)[]
  readonly raw: string
  readonly normalized: string
}

const SEMVER_RE = /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/

export function parseSemver(input: string | undefined | null): ParsedSemver | null {
  if (!input || typeof input !== 'string') return null
  const trimmed = input.trim()
  const match = SEMVER_RE.exec(trimmed)
  if (!match) return null

  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null
  }

  const prerelease: (number | string)[] = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : []

  const normalized = `${major}.${minor}.${patch}${match[4] ? `-${match[4]}` : ''}`
  return { major, minor, patch, prerelease, raw: trimmed, normalized }
}

export function isPrereleaseVersion(input: string | undefined | null): boolean {
  const parsed = parseSemver(input)
  return parsed ? parsed.prerelease.length > 0 : false
}

/**
 * Compare two SemVer strings:
 * - > 0 if `a > b`
 * - < 0 if `a < b`
 * - 0 if equal
 * - null if either is not a valid SemVer string
 */
export function compareSemver(a: string | undefined | null, b: string | undefined | null): number | null {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return null

  if (pa.major !== pb.major) return pa.major - pb.major
  if (pa.minor !== pb.minor) return pa.minor - pb.minor
  if (pa.patch !== pb.patch) return pa.patch - pb.patch

  const aPre = pa.prerelease
  const bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1

  const len = Math.max(aPre.length, bPre.length)
  for (let i = 0; i < len; i++) {
    const ai = aPre[i]
    const bi = bPre[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    if (ai === bi) continue
    const aNum = typeof ai === 'number'
    const bNum = typeof bi === 'number'
    if (aNum && bNum) return ai - bi
    if (aNum) return -1
    if (bNum) return 1
    return ai < bi ? -1 : 1
  }
  return 0
}

export function normalizeVersionDisplay(version: string | undefined | null): string {
  if (!version) return ''
  const parsed = parseSemver(version)
  return parsed ? parsed.normalized : version.trim()
}
