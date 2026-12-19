/**
 * URL and package spec parsers for GitHub repositories, npm packages,
 * DSH plugin market index sources, and installed bundle specs.
 */

export interface ParsedGithubTarget {
  readonly owner: string
  readonly repo: string
  readonly repoUrl: string
  readonly branch?: string
  readonly subpath?: string
}

const VALID_GH_SEGMENT = /^[A-Za-z0-9_.-]+$/
const VALID_PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/
const FULL_SHA_RE = /^[0-9a-f]{40}$/i

export function isValidPackageName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 214 && VALID_PACKAGE_NAME.test(value.trim())
}

export function normalizeRegistryUrl(value: string | undefined | null): string | undefined {
  if (!value || typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
    const normalized = parsed.toString()
    return normalized.endsWith('/') ? normalized : `${normalized}/`
  } catch {
    return undefined
  }
}

export function isValidIndexUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 1024) return false
  if (/^git\+https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed.slice(4))
      return u.protocol === 'https:' || u.protocol === 'http:'
    } catch {
      return false
    }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed)
      return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password
    } catch {
      return false
    }
  }
  return false
}

function cleanRepoName(raw: string): string {
  return raw.replace(/\.git$/i, '').trim()
}

/**
 * Parse various GitHub repository URL/spec forms:
 * - https://github.com/owner/repo
 * - https://github.com/owner/repo.git
 * - https://github.com/owner/repo/tree/main/packages/foo
 * - https://github.com/owner/repo/blob/main/packages/foo/package.json
 * - https://github.com/owner/repo/releases
 * - git+https://github.com/owner/repo.git#<ref>&path:/sub/dir
 * - github:owner/repo[#ref]
 * - owner/repo
 */
export function parseGithubTarget(input: string): ParsedGithubTarget | null {
  const trimmed = input.trim()
  if (!trimmed) return null

  // Shorthand: github:owner/repo[#ref]
  if (/^github:/i.test(trimmed)) {
    const rest = trimmed.slice('github:'.length)
    const [repoPart, hashPart] = rest.split('#')
    const segments = repoPart.split('/').filter(Boolean)
    if (segments.length < 2) return null
    const owner = segments[0]
    const repo = cleanRepoName(segments[1])
    if (!VALID_GH_SEGMENT.test(owner) || !VALID_GH_SEGMENT.test(repo)) return null

    let branch: string | undefined
    let subpath: string | undefined
    if (hashPart) {
      const parts = hashPart.split('&')
      if (parts[0] && !FULL_SHA_RE.test(parts[0]) && !parts[0].startsWith('path:')) {
        branch = parts[0]
      }
      for (const p of parts) {
        if (p.startsWith('path:')) {
          const sp = p.slice('path:'.length).replace(/^\/+|\/+$/g, '')
          if (sp) subpath = sp
        }
      }
    }
    return {
      owner,
      repo,
      repoUrl: `https://github.com/${owner}/${repo}`,
      ...(branch ? { branch } : {}),
      ...(subpath ? { subpath } : {}),
    }
  }

  // Bare owner/repo shorthand
  if (!trimmed.includes('://') && !trimmed.startsWith('git@')) {
    const segments = trimmed.split('/').filter(Boolean)
    if (segments.length === 2) {
      const owner = segments[0]
      const repo = cleanRepoName(segments[1])
      if (VALID_GH_SEGMENT.test(owner) && VALID_GH_SEGMENT.test(repo) && !owner.includes('.')) {
        return {
          owner,
          repo,
          repoUrl: `https://github.com/${owner}/${repo}`,
        }
      }
    }
  }

  // SSH form: git@github.com:owner/repo.git
  const sshMatch = /^(?:ssh:\/\/)?git@github\.com[:/]([^/]+)\/([^#?]+)/i.exec(trimmed)
  if (sshMatch) {
    const owner = sshMatch[1]
    const repo = cleanRepoName(sshMatch[2])
    if (VALID_GH_SEGMENT.test(owner) && VALID_GH_SEGMENT.test(repo)) {
      return {
        owner,
        repo,
        repoUrl: `https://github.com/${owner}/${repo}`,
      }
    }
  }

  // HTTP(S) / git+https URL
  const normalizedUrl = trimmed.replace(/^git\+/i, '')
  let url: URL
  try {
    url = new URL(normalizedUrl)
  } catch {
    return null
  }
  if (url.hostname.toLowerCase() !== 'github.com' && url.hostname.toLowerCase() !== 'www.github.com') {
    return null
  }

  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length < 2) return null
  const owner = segments[0]
  const repo = cleanRepoName(segments[1])
  if (!VALID_GH_SEGMENT.test(owner) || !VALID_GH_SEGMENT.test(repo)) return null

  let branch: string | undefined
  let subpath: string | undefined

  if ((segments[2] === 'tree' || segments[2] === 'blob') && segments.length >= 4) {
    branch = decodeURIComponent(segments[3])
    const restParts = segments.slice(4).map((s) => decodeURIComponent(s))
    if (segments[2] === 'blob' && restParts.length > 0 && restParts[restParts.length - 1] === 'package.json') {
      restParts.pop()
    }
    if (restParts.length > 0) {
      subpath = restParts.join('/')
    }
  }

  if (url.hash && url.hash.length > 1) {
    const hashParts = url.hash.slice(1).split('&')
    for (const part of hashParts) {
      if (part.startsWith('path:')) {
        const sp = part.slice('path:'.length).replace(/^\/+|\/+$/g, '')
        if (sp) subpath = sp
      } else if (!branch && part && !FULL_SHA_RE.test(part)) {
        branch = part
      }
    }
  }

  const queryPath = url.searchParams.get('path')
  if (queryPath && !subpath) {
    const sp = queryPath.replace(/^\/+|\/+$/g, '')
    if (sp) subpath = sp
  }

  return {
    owner,
    repo,
    repoUrl: `https://github.com/${owner}/${repo}`,
    ...(branch ? { branch } : {}),
    ...(subpath ? { subpath } : {}),
  }
}

/**
 * Extract a 40-char pinned git commit SHA from a DSH bundle `source` spec, if present.
 */
export function extractPinnedCommit(source: string | undefined): string | undefined {
  if (!source) return undefined
  const hashIdx = source.indexOf('#')
  if (hashIdx === -1) return undefined
  const hashPart = source.slice(hashIdx + 1)
  const first = hashPart.split('&')[0]?.trim()
  if (first && FULL_SHA_RE.test(first)) {
    return first.toLowerCase()
  }
  return undefined
}

export function classifyBundleSource(
  source: string | undefined,
  official: boolean,
  update: 'registry' | 'git' | undefined,
): 'registry' | 'git' | 'link' | 'official' | 'other' {
  if (official) return 'official'
  if (!source) return 'other'
  if (source.startsWith('link:') || source.startsWith('file:')) return 'link'
  if (update === 'git' || /^(?:github:|gitlab:|bitbucket:|git\+|ssh:\/\/|https?:\/\/.*\.git)/i.test(source)) {
    return 'git'
  }
  if (update === 'registry' || !source.includes('://')) return 'registry'
  return 'other'
}
