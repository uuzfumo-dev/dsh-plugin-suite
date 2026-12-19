import { normalizeRegistryUrl, parseGithubTarget } from './parsers.ts'
import { compareSemver, isPrereleaseVersion, normalizeVersionDisplay, parseSemver } from './semver.ts'
import {
  shortSha,
  type ExtraVersionSignals,
  type GithubTrackMode,
  type IndexPreviewPlugin,
  type RemoteVersionOption,
  type TrackedPlugin,
  type TrackerSettings,
  type VersionCheckResult,
} from './shared.ts'

export const OFFICIAL_NPM_REGISTRY = 'https://registry.npmjs.org/'
export const NPMMIRROR_REGISTRY = 'https://registry.npmmirror.com/'
const REQUEST_TIMEOUT_MS = 15_000
const MAX_JSON_BYTES = 16 * 1024 * 1024
const USER_AGENT = 'dsh-plugin-version-tracker/0.1.0'

export type FetchFn = typeof fetch

export interface CheckContext {
  readonly fetchFn?: FetchFn
  readonly settings: TrackerSettings
  readonly githubToken?: string
  readonly dshRegistries?: readonly string[]
  readonly pluginMarket?: {
    listIndexes?: () => Promise<readonly { url: string; title?: unknown; description?: unknown; error?: string }[]>
    entry?: (url: string, name: string) => Promise<any>
    search?: (url: string, query: Record<string, unknown>) => Promise<any>
  }
}

function truncateText(text: string | undefined, maxLen = 500): string | undefined {
  if (!text) return undefined
  const clean = text.trim()
  if (!clean) return undefined
  return clean.length > maxLen ? `${clean.slice(0, maxLen).trimEnd()}…` : clean
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as any).cause
    if (cause instanceof Error && cause.message && !err.message.includes(cause.message)) {
      return `${err.message}: ${cause.message}`
    }
    return err.message
  }
  return String(err)
}

async function fetchJson(
  fetchFn: FetchFn,
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<{ status: number; ok: boolean; headers: Headers; data?: any; text?: string }> {
  const res = await fetchFn(url, {
    method: 'GET',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  })
  const contentLength = Number(res.headers.get('content-length') ?? 0)
  if (contentLength > MAX_JSON_BYTES) {
    throw new Error(`Response too large (${contentLength} bytes)`)
  }
  const text = await res.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_JSON_BYTES) {
    throw new Error('Response exceeded maximum allowed size')
  }
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    data = undefined
  }
  return { status: res.status, ok: res.ok, headers: res.headers, data, text }
}

function resolveLocalizedString(val: unknown): string | undefined {
  if (typeof val === 'string') return val.trim() || undefined
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>
    for (const key of ['zh', 'zh-CN', 'en', 'en-US']) {
      if (typeof rec[key] === 'string' && rec[key].trim()) return rec[key].trim()
    }
    for (const v of Object.values(rec)) {
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
  }
  return undefined
}

function buildNpmRegistryPlan(itemRegistry: string | undefined, ctx: CheckContext): string[] {
  const candidates: string[] = []
  const pushUnique = (u: string | undefined) => {
    const norm = normalizeRegistryUrl(u)
    if (norm && !candidates.includes(norm)) candidates.push(norm)
  }
  if (itemRegistry) {
    pushUnique(itemRegistry)
    // Only fall back to public registries if the explicit registry itself is a public registry
    if (candidates[0] === OFFICIAL_NPM_REGISTRY || candidates[0] === NPMMIRROR_REGISTRY) {
      pushUnique(OFFICIAL_NPM_REGISTRY)
      pushUnique(NPMMIRROR_REGISTRY)
    }
    return candidates
  }
  pushUnique(ctx.settings.defaultRegistry)
  if (ctx.dshRegistries) {
    for (const r of ctx.dshRegistries) pushUnique(r)
  }
  pushUnique(OFFICIAL_NPM_REGISTRY)
  pushUnique(NPMMIRROR_REGISTRY)
  return candidates
}

/**
 * Check latest version of an npm package across configured/fallback registries.
 */
export async function checkNpmPackage(item: TrackedPlugin, ctx: CheckContext): Promise<VersionCheckResult> {
  const fetchFn = ctx.fetchFn ?? fetch
  const checkedAt = new Date().toISOString()
  const pkgName = (item.npmPackage ?? item.packageName ?? '').trim()
  if (!pkgName) {
    return { status: 'error', checkedAt, error: 'Missing npm package name' }
  }

  const registries = buildNpmRegistryPlan(item.registry, ctx)
  const encodedPkg = encodeURIComponent(pkgName).replace(/^%40/, '@')
  const errors: string[] = []

  for (const registry of registries) {
    const url = `${registry}${encodedPkg}`
    try {
      const res = await fetchJson(fetchFn, url)
      if (!res.ok) {
        if (res.status === 404) {
          errors.push(`${registry}: 404 Not Found`)
        } else {
          errors.push(`${registry}: HTTP ${res.status}`)
        }
        continue
      }
      const doc = res.data
      if (!doc || typeof doc !== 'object') {
        errors.push(`${registry}: Invalid JSON response`)
        continue
      }

      const distTags: Record<string, string> = doc['dist-tags'] && typeof doc['dist-tags'] === 'object'
        ? doc['dist-tags']
        : {}
      const versionsObj: Record<string, any> = doc.versions && typeof doc.versions === 'object'
        ? doc.versions
        : {}
      const allVersions = Object.keys(versionsObj).filter((v) => parseSemver(v) !== null)
      allVersions.sort((a, b) => (compareSemver(b, a) ?? 0))

      const requestedTag = item.distTag?.trim()
      let latestVersion: string | undefined

      if (requestedTag && typeof distTags[requestedTag] === 'string') {
        latestVersion = distTags[requestedTag]
      } else if (!requestedTag) {
        if (ctx.settings.includePrerelease) {
          latestVersion = allVersions[0] ?? distTags.latest
        } else {
          const stable = allVersions.find((v) => !isPrereleaseVersion(v))
          latestVersion = distTags.latest && !isPrereleaseVersion(distTags.latest)
            ? (stable && (compareSemver(stable, distTags.latest) ?? 0) > 0 ? stable : distTags.latest)
            : (stable ?? distTags.latest ?? allVersions[0])
        }
      } else {
        errors.push(`${registry}: dist-tag "${requestedTag}" not found`)
        continue
      }

      if (!latestVersion) {
        errors.push(`${registry}: No publishable versions found`)
        continue
      }

      const timeMap: Record<string, string> = doc.time && typeof doc.time === 'object' ? doc.time : {}
      const publishedAt = typeof timeMap[latestVersion] === 'string' ? timeMap[latestVersion] : undefined
      const versionMeta = versionsObj[latestVersion]
      const description = typeof versionMeta?.description === 'string'
        ? versionMeta.description
        : typeof doc.description === 'string' ? doc.description : undefined

      const releaseUrl = registry === NPMMIRROR_REGISTRY
        ? `https://npmmirror.com/package/${pkgName}`
        : `https://www.npmjs.com/package/${pkgName}/v/${encodeURIComponent(latestVersion)}`

      const filteredVersions = ctx.settings.includePrerelease
        ? allVersions
        : allVersions.filter((v) => !isPrereleaseVersion(v) || v === latestVersion)
      const availableVersions: RemoteVersionOption[] = filteredVersions.slice(0, 30).map((v) => ({
        version: normalizeVersionDisplay(v),
        ...(typeof timeMap[v] === 'string' ? { publishedAt: timeMap[v] } : {}),
      }))

      return {
        status: 'ok',
        checkedAt,
        latestVersion: normalizeVersionDisplay(latestVersion),
        publishedAt,
        releaseTitle: requestedTag ? `${pkgName}@${latestVersion} (${requestedTag})` : `${pkgName}@${latestVersion}`,
        releaseUrl,
        releaseNotes: truncateText(description, 320),
        installSpec: `${pkgName}@${latestVersion}`,
        installRegistry: registry,
        sourceKind: 'npm',
        availableVersions,
      }
    } catch (err) {
      errors.push(`${registry}: ${errorMessage(err)}`)
    }
  }

  return {
    status: 'error',
    checkedAt,
    error: errors.join(' | ') || 'Failed to query npm registry',
  }
}

function buildGithubInstallSpec(owner: string, repo: string, commitSha: string, subpath?: string): string {
  const base = `git+https://github.com/${owner}/${repo}.git#${commitSha}`
  if (subpath) {
    const clean = subpath.replace(/^\/+|\/+$/g, '')
    if (clean) return `${base}&path:/${clean}`
  }
  return base
}

async function fetchGithubPackageJson(
  fetchFn: FetchFn,
  owner: string,
  repo: string,
  ref: string,
  subpath: string | undefined,
  ghHeaders: Record<string, string>,
  hasToken: boolean,
): Promise<{ name?: string; version?: string } | null> {
  const relPath = subpath ? `${subpath.replace(/^\/+|\/+$/g, '')}/package.json` : 'package.json'

  // Try raw.githubusercontent.com first when unauthenticated (no GitHub API rate limit!)
  if (!hasToken) {
    try {
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${relPath}`
      const res = await fetchJson(fetchFn, rawUrl, { Accept: 'application/json, text/plain' })
      if (res.ok && res.data && typeof res.data === 'object') {
        return {
          name: typeof res.data.name === 'string' ? res.data.name : undefined,
          version: typeof res.data.version === 'string' ? res.data.version : undefined,
        }
      }
    } catch {
      // fall through
    }
  }

  // Fallback to GitHub Contents API (works with private repos when token is set)
  try {
    const apiPath = relPath.split('/').map(encodeURIComponent).join('/')
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${apiPath}?ref=${encodeURIComponent(ref)}`
    const res = await fetchJson(fetchFn, apiUrl, ghHeaders)
    if (res.ok && res.data && typeof res.data.content === 'string') {
      const decoded = Buffer.from(res.data.content.replace(/\s+/g, ''), 'base64').toString('utf8')
      const pkg = JSON.parse(decoded)
      return {
        name: typeof pkg.name === 'string' ? pkg.name : undefined,
        version: typeof pkg.version === 'string' ? pkg.version : undefined,
      }
    }
  } catch {
    // ignore
  }
  return null
}

/**
 * Check latest version / commit / release / package.json on a GitHub repository.
 */
export async function checkGithubRepo(item: TrackedPlugin, ctx: CheckContext): Promise<VersionCheckResult> {
  const fetchFn = ctx.fetchFn ?? fetch
  const checkedAt = new Date().toISOString()

  const parsed = item.owner && item.repo
    ? {
      owner: item.owner,
      repo: item.repo,
      repoUrl: item.repoUrl ?? `https://github.com/${item.owner}/${item.repo}`,
      branch: item.branch,
      subpath: item.subpath,
    }
    : parseGithubTarget(item.repoUrl ?? '')

  if (!parsed) {
    return { status: 'error', checkedAt, error: 'Invalid GitHub repository URL' }
  }

  const { owner, repo, repoUrl } = parsed
  const branchOverride = item.branch?.trim() || parsed.branch
  const subpath = item.subpath?.trim() || parsed.subpath
  const mode: GithubTrackMode = item.githubMode ?? 'auto'
  const hasToken = Boolean(ctx.githubToken?.trim())
  const ghHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(hasToken ? { Authorization: `Bearer ${ctx.githubToken!.trim()}` } : {}),
  }

  const checkRateLimitError = (res: { status: number; headers: Headers; data?: any }): string | null => {
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      return 'GitHub API rate limit exceeded (configure a GitHub Token in Settings to increase limit)'
    }
    if (res.status === 401) {
      return 'GitHub API authentication failed (check your GitHub Token in Settings)'
    }
    if (res.status === 404) {
      return `GitHub repository ${owner}/${repo} not found or private`
    }
    return null
  }

  try {
    // Resolve default branch if needed
    let branch = branchOverride
    if (!branch && (mode === 'auto' || mode === 'commit' || mode === 'package-json')) {
      const repoRes = await fetchJson(fetchFn, `https://api.github.com/repos/${owner}/${repo}`, ghHeaders)
      const rlErr = checkRateLimitError(repoRes)
      if (rlErr) return { status: 'error', checkedAt, error: rlErr }
      if (repoRes.ok && typeof repoRes.data?.default_branch === 'string') {
        branch = repoRes.data.default_branch
      } else {
        branch = 'main'
      }
    }

    let releaseInfo: {
      version: string
      tagName: string
      title?: string
      url?: string
      publishedAt?: string
      notes?: string
    } | undefined

    let tagInfo: {
      version: string
      tagName: string
      commitSha?: string
      url: string
    } | undefined

    let commitInfo: {
      sha: string
      message?: string
      date?: string
      url: string
    } | undefined

    let pkgJsonInfo: { name?: string; version?: string } | null = null
    const collectedVersions: RemoteVersionOption[] = []
    const seenVersions = new Set<string>()
    const pushOption = (opt: RemoteVersionOption) => {
      const key = `${opt.version}::${opt.commit ?? ''}`
      if (seenVersions.has(key)) return
      seenVersions.add(key)
      collectedVersions.push(opt)
    }

    // 1. Releases
    if (mode === 'auto' || mode === 'release') {
      const relRes = await fetchJson(
        fetchFn,
        `https://api.github.com/repos/${owner}/${repo}/releases?per_page=20`,
        ghHeaders,
      )
      const rlErr = checkRateLimitError(relRes)
      if (rlErr) return { status: 'error', checkedAt, error: rlErr }
      if (relRes.ok && Array.isArray(relRes.data)) {
        const usable = relRes.data.filter((r: any) => !r.draft && (ctx.settings.includePrerelease || !r.prerelease))
        for (const r of usable.slice(0, 20)) {
          if (typeof r?.tag_name !== 'string') continue
          const ver = normalizeVersionDisplay(r.tag_name)
          pushOption({
            version: ver,
            publishedAt: typeof r.published_at === 'string' ? r.published_at : r.created_at,
            label: typeof r.name === 'string' && r.name.trim() && r.name.trim() !== r.tag_name
              ? r.name.trim()
              : undefined,
          })
        }
        const pick = usable[0]
        if (pick && typeof pick.tag_name === 'string') {
          releaseInfo = {
            version: normalizeVersionDisplay(pick.tag_name),
            tagName: pick.tag_name,
            title: typeof pick.name === 'string' && pick.name.trim() ? pick.name.trim() : pick.tag_name,
            url: typeof pick.html_url === 'string' ? pick.html_url : `${repoUrl}/releases/tag/${encodeURIComponent(pick.tag_name)}`,
            publishedAt: typeof pick.published_at === 'string' ? pick.published_at : pick.created_at,
            notes: truncateText(typeof pick.body === 'string' ? pick.body : undefined, 600),
          }
        }
      }
    }

    // 2. Tags (always for 'tag'; for 'auto' if no release or to resolve release commit SHA)
    if (mode === 'tag' || (mode === 'auto' && !releaseInfo)) {
      const tagRes = await fetchJson(
        fetchFn,
        `https://api.github.com/repos/${owner}/${repo}/tags?per_page=30`,
        ghHeaders,
      )
      const rlErr = checkRateLimitError(tagRes)
      if (rlErr) return { status: 'error', checkedAt, error: rlErr }
      if (tagRes.ok && Array.isArray(tagRes.data) && tagRes.data.length > 0) {
        const semverTags = tagRes.data
          .filter((t: any) => typeof t?.name === 'string' && parseSemver(t.name) !== null)
          .filter((t: any) => ctx.settings.includePrerelease || !isPrereleaseVersion(t.name))
          .sort((a: any, b: any) => (compareSemver(b.name, a.name) ?? 0))
        const orderedTags = semverTags.length > 0 ? semverTags : tagRes.data
        for (const t of orderedTags.slice(0, 25)) {
          if (typeof t?.name !== 'string') continue
          pushOption({
            version: normalizeVersionDisplay(t.name),
            ...(typeof t.commit?.sha === 'string' ? { commit: t.commit.sha } : {}),
          })
        }
        const chosen = orderedTags[0]
        if (chosen && typeof chosen.name === 'string') {
          tagInfo = {
            version: normalizeVersionDisplay(chosen.name),
            tagName: chosen.name,
            commitSha: typeof chosen.commit?.sha === 'string' ? chosen.commit.sha : undefined,
            url: `${repoUrl}/releases/tag/${encodeURIComponent(chosen.name)}`,
          }
        }
      }
    }

    // Resolve commit SHA for release tag if needed
    let releaseCommitSha: string | undefined
    if (releaseInfo) {
      try {
        const refRes = await fetchJson(
          fetchFn,
          `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(releaseInfo.tagName)}`,
          ghHeaders,
        )
        if (refRes.ok && typeof refRes.data?.sha === 'string') {
          releaseCommitSha = refRes.data.sha
        }
      } catch {
        // optional
      }
    }

    // 3. Branch Commit & package.json
    if (mode === 'auto' || mode === 'commit' || mode === 'package-json') {
      const refName = branch || 'main'
      const perPage = mode === 'commit' || (!releaseInfo && !tagInfo) ? '15' : '5'
      const commitQuery = new URLSearchParams({ sha: refName, per_page: perPage })
      if (subpath) commitQuery.set('path', subpath)
      const commitRes = await fetchJson(
        fetchFn,
        `https://api.github.com/repos/${owner}/${repo}/commits?${commitQuery.toString()}`,
        ghHeaders,
      )
      const rlErr = checkRateLimitError(commitRes)
      if (rlErr) return { status: 'error', checkedAt, error: rlErr }
      if (commitRes.ok && Array.isArray(commitRes.data) && commitRes.data[0]) {
        const c = commitRes.data[0]
        if (typeof c.sha === 'string') {
          commitInfo = {
            sha: c.sha,
            message: typeof c.commit?.message === 'string' ? c.commit.message : undefined,
            date: typeof c.commit?.committer?.date === 'string'
              ? c.commit.committer.date
              : typeof c.commit?.author?.date === 'string' ? c.commit.author.date : undefined,
            url: typeof c.html_url === 'string' ? c.html_url : `${repoUrl}/commit/${c.sha}`,
          }
        }
        if (mode === 'commit' || (!releaseInfo && !tagInfo)) {
          for (const itemCommit of commitRes.data.slice(0, 15)) {
            if (typeof itemCommit?.sha !== 'string') continue
            const msg = typeof itemCommit.commit?.message === 'string'
              ? itemCommit.commit.message.split('\n')[0]?.trim().slice(0, 80)
              : undefined
            const dt = typeof itemCommit.commit?.committer?.date === 'string'
              ? itemCommit.commit.committer.date
              : typeof itemCommit.commit?.author?.date === 'string' ? itemCommit.commit.author.date : undefined
            pushOption({
              version: shortSha(itemCommit.sha),
              commit: itemCommit.sha,
              publishedAt: dt,
              label: msg,
            })
          }
        }
      }

      if (mode === 'auto' || mode === 'package-json') {
        pkgJsonInfo = await fetchGithubPackageJson(
          fetchFn,
          owner,
          repo,
          commitInfo?.sha ?? refName,
          subpath,
          ghHeaders,
          hasToken,
        )
        if (pkgJsonInfo?.version) {
          const pkgVer = normalizeVersionDisplay(pkgJsonInfo.version)
          if (!collectedVersions.some((v) => v.version === pkgVer)) {
            collectedVersions.unshift({
              version: pkgVer,
              ...(commitInfo?.sha ? { commit: commitInfo.sha } : {}),
              ...(commitInfo?.date ? { publishedAt: commitInfo.date } : {}),
              label: 'package.json',
            })
          }
        }
      }
    }

    const extraVersions: ExtraVersionSignals = {
      ...(releaseInfo ? { release: releaseInfo.version } : {}),
      ...(tagInfo ? { tag: tagInfo.version } : {}),
      ...(pkgJsonInfo?.version ? { packageJson: normalizeVersionDisplay(pkgJsonInfo.version) } : {}),
      ...(commitInfo ? { commitShort: shortSha(commitInfo.sha) } : {}),
    }

    const availableVersions = collectedVersions.slice(0, 30)

    if (mode === 'release') {
      if (!releaseInfo) {
        return { status: 'error', checkedAt, error: 'No GitHub Releases found in this repository' }
      }
      const commitSha = releaseCommitSha ?? commitInfo?.sha
      return {
        status: 'ok',
        checkedAt,
        latestVersion: releaseInfo.version,
        latestCommit: commitSha,
        publishedAt: releaseInfo.publishedAt,
        releaseTitle: releaseInfo.title,
        releaseUrl: releaseInfo.url,
        releaseNotes: releaseInfo.notes,
        installSpec: commitSha ? buildGithubInstallSpec(owner, repo, commitSha, subpath) : undefined,
        sourceKind: 'git',
        extraVersions,
        availableVersions,
      }
    }

    if (mode === 'tag') {
      if (!tagInfo) {
        return { status: 'error', checkedAt, error: 'No Git tags found in this repository' }
      }
      return {
        status: 'ok',
        checkedAt,
        latestVersion: tagInfo.version,
        latestCommit: tagInfo.commitSha,
        releaseTitle: tagInfo.tagName,
        releaseUrl: tagInfo.url,
        installSpec: tagInfo.commitSha ? buildGithubInstallSpec(owner, repo, tagInfo.commitSha, subpath) : undefined,
        sourceKind: 'git',
        extraVersions,
        availableVersions,
      }
    }

    if (mode === 'commit') {
      if (!commitInfo) {
        return { status: 'error', checkedAt, error: `No commits found on branch "${branch ?? 'default'}"` }
      }
      const firstLine = commitInfo.message?.split('\n')[0]?.trim()
      return {
        status: 'ok',
        checkedAt,
        latestVersion: shortSha(commitInfo.sha),
        latestCommit: commitInfo.sha,
        publishedAt: commitInfo.date,
        releaseTitle: firstLine || shortSha(commitInfo.sha),
        releaseUrl: commitInfo.url,
        releaseNotes: truncateText(commitInfo.message, 600),
        installSpec: buildGithubInstallSpec(owner, repo, commitInfo.sha, subpath),
        sourceKind: 'git',
        extraVersions,
        availableVersions,
      }
    }

    if (mode === 'package-json') {
      if (!pkgJsonInfo?.version) {
        return {
          status: 'error',
          checkedAt,
          error: `Could not read version from ${subpath ? `${subpath}/package.json` : 'package.json'}`,
        }
      }
      const firstLine = commitInfo?.message?.split('\n')[0]?.trim()
      return {
        status: 'ok',
        checkedAt,
        latestVersion: normalizeVersionDisplay(pkgJsonInfo.version),
        latestCommit: commitInfo?.sha,
        publishedAt: commitInfo?.date,
        releaseTitle: firstLine ? `v${normalizeVersionDisplay(pkgJsonInfo.version)} · ${firstLine}` : `v${normalizeVersionDisplay(pkgJsonInfo.version)}`,
        releaseUrl: commitInfo?.url ?? `${repoUrl}/blob/${encodeURIComponent(branch ?? 'main')}/${subpath ? `${subpath}/` : ''}package.json`,
        releaseNotes: truncateText(commitInfo?.message, 600),
        installSpec: commitInfo?.sha ? buildGithubInstallSpec(owner, repo, commitInfo.sha, subpath) : undefined,
        sourceKind: 'git',
        extraVersions,
        availableVersions,
      }
    }

    // Auto mode: prefer Release -> Tag -> package.json -> Commit SHA,
    // OR if package.json version is strictly newer than Release/Tag, surface package.json + commit!
    let bestVersion: string | undefined
    let bestCommit: string | undefined
    let bestUrl: string | undefined
    let bestDate: string | undefined
    let bestTitle: string | undefined
    let bestNotes: string | undefined

    if (releaseInfo) {
      bestVersion = releaseInfo.version
      bestCommit = releaseCommitSha ?? commitInfo?.sha
      bestUrl = releaseInfo.url
      bestDate = releaseInfo.publishedAt
      bestTitle = releaseInfo.title
      bestNotes = releaseInfo.notes
    } else if (tagInfo) {
      bestVersion = tagInfo.version
      bestCommit = tagInfo.commitSha ?? commitInfo?.sha
      bestUrl = tagInfo.url
      bestTitle = tagInfo.tagName
    }

    if (pkgJsonInfo?.version) {
      const pkgVer = normalizeVersionDisplay(pkgJsonInfo.version)
      const cmp = bestVersion ? compareSemver(pkgVer, bestVersion) : 1
      if (!bestVersion || (cmp !== null && cmp > 0)) {
        bestVersion = pkgVer
        bestCommit = commitInfo?.sha ?? bestCommit
        bestUrl = commitInfo?.url ?? bestUrl ?? repoUrl
        bestDate = commitInfo?.date ?? bestDate
        bestTitle = commitInfo?.message?.split('\n')[0]?.trim() || `v${pkgVer}`
        bestNotes = truncateText(commitInfo?.message, 600) ?? bestNotes
      }
    }

    if (!bestVersion && commitInfo) {
      bestVersion = shortSha(commitInfo.sha)
      bestCommit = commitInfo.sha
      bestUrl = commitInfo.url
      bestDate = commitInfo.date
      bestTitle = commitInfo.message?.split('\n')[0]?.trim() || shortSha(commitInfo.sha)
      bestNotes = truncateText(commitInfo.message, 600)
    }

    if (!bestVersion) {
      return { status: 'error', checkedAt, error: 'Could not determine version from GitHub repository' }
    }

    return {
      status: 'ok',
      checkedAt,
      latestVersion: bestVersion,
      latestCommit: bestCommit,
      publishedAt: bestDate,
      releaseTitle: bestTitle,
      releaseUrl: bestUrl ?? repoUrl,
      releaseNotes: bestNotes,
      installSpec: bestCommit ? buildGithubInstallSpec(owner, repo, bestCommit, subpath) : undefined,
      sourceKind: 'git',
      extraVersions,
      availableVersions,
    }
  } catch (err) {
    return { status: 'error', checkedAt, error: errorMessage(err) }
  }
}

/**
 * Convert various index URLs (direct HTTP JSON, GitHub repo/blob URL, git+https://github.com/...)
 * into fetchable raw JSON candidate URLs.
 */
function resolveIndexFetchCandidates(rawUrl: string): string[] {
  const trimmed = rawUrl.trim()
  const candidates: string[] = []

  // git+https://github.com/owner/repo.git?path=foo/index.json&ref=main
  if (/^git\+https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed.slice(4))
      if (parsed.hostname.toLowerCase() === 'github.com') {
        const segs = parsed.pathname.split('/').filter(Boolean)
        if (segs.length >= 2) {
          const owner = segs[0]
          const repo = segs[1].replace(/\.git$/i, '')
          const filePath = (parsed.searchParams.get('path') || 'index.json').replace(/^\/+/, '')
          const ref = parsed.searchParams.get('ref')
          if (ref) {
            candidates.push(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${filePath}`)
          } else {
            candidates.push(`https://raw.githubusercontent.com/${owner}/${repo}/main/${filePath}`)
            candidates.push(`https://raw.githubusercontent.com/${owner}/${repo}/master/${filePath}`)
          }
        }
      }
    } catch {
      // ignore
    }
    return candidates
  }

  // GitHub web URL: https://github.com/owner/repo/blob/main/index.json or https://github.com/owner/repo
  try {
    const u = new URL(trimmed)
    if (u.hostname.toLowerCase() === 'github.com') {
      const segs = u.pathname.split('/').filter(Boolean)
      if (segs.length >= 4 && segs[2] === 'blob') {
        const owner = segs[0]
        const repo = segs[1].replace(/\.git$/i, '')
        const ref = segs[3]
        const filePath = segs.slice(4).join('/')
        candidates.push(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${filePath}`)
        return candidates
      }
      if (segs.length >= 2) {
        const owner = segs[0]
        const repo = segs[1].replace(/\.git$/i, '')
        candidates.push(`https://raw.githubusercontent.com/${owner}/${repo}/main/index.json`)
        candidates.push(`https://raw.githubusercontent.com/${owner}/${repo}/master/index.json`)
        return candidates
      }
    }
  } catch {
    // ignore
  }

  candidates.push(trimmed)
  return candidates
}

interface ParsedIndexPluginRecord {
  readonly name: string
  readonly title: string
  readonly description?: string
  readonly homepage?: string
  readonly repositoryUrl?: string
  readonly versions: readonly {
    readonly version: string
    readonly publishedAt?: string
    readonly installSpec?: string
    readonly installRegistry?: string
    readonly sourceKind?: 'npm' | 'git'
    readonly commitSha?: string
  }[]
}

function buildIndexVersionInstall(name: string, verObj: any): {
  installSpec?: string
  installRegistry?: string
  sourceKind?: 'npm' | 'git'
  commitSha?: string
} {
  // Handle DSH pluginMarket.entry() already-computed `install` field
  if (verObj?.install && typeof verObj.install.spec === 'string') {
    const spec: string = verObj.install.spec
    const isGit = spec.startsWith('git+') || spec.startsWith('github:')
    const hashIdx = spec.indexOf('#')
    const commit = hashIdx >= 0 ? spec.slice(hashIdx + 1).split('&')[0] : undefined
    return {
      installSpec: spec,
      installRegistry: typeof verObj.install.registry === 'string' ? verObj.install.registry : undefined,
      sourceKind: isGit ? 'git' : 'npm',
      commitSha: commit && /^[0-9a-f]{40}$/i.test(commit) ? commit.toLowerCase() : undefined,
    }
  }

  // Handle raw DSH Market Index Format 1 `source` field
  const src = verObj?.source
  if (src && typeof src === 'object') {
    if (src.kind === 'npm') {
      return {
        installSpec: `${name}@${verObj.version}`,
        installRegistry: typeof src.registry === 'string' ? src.registry : undefined,
        sourceKind: 'npm',
      }
    }
    if (src.kind === 'git' && typeof src.url === 'string' && typeof src.commit === 'string') {
      const cleanUrl = src.url.endsWith('.git') ? src.url : `${src.url}.git`
      const gitPrefix = cleanUrl.startsWith('git+') ? cleanUrl : `git+${cleanUrl}`
      const pathSuffix = typeof src.path === 'string' && src.path.trim()
        ? `&path:/${src.path.trim().replace(/^\/+|\/+$/g, '')}`
        : ''
      return {
        installSpec: `${gitPrefix}#${src.commit}${pathSuffix}`,
        sourceKind: 'git',
        commitSha: /^[0-9a-f]{40}$/i.test(src.commit) ? src.commit.toLowerCase() : undefined,
      }
    }
  }

  if (typeof verObj?.version === 'string') {
    return {
      installSpec: `${name}@${verObj.version}`,
      sourceKind: 'npm',
    }
  }
  return {}
}

function parseRawIndexPlugins(doc: any): { title?: string; plugins: ParsedIndexPluginRecord[] } {
  const rawPlugins: any[] = Array.isArray(doc?.plugins)
    ? doc.plugins
    : Array.isArray(doc) ? doc : []
  const plugins: ParsedIndexPluginRecord[] = []

  for (const entry of rawPlugins) {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string') continue
    const name = entry.name.trim()
    if (!name) continue
    const title = resolveLocalizedString(entry.title) ?? name
    const description = resolveLocalizedString(entry.description)
    const homepage = typeof entry.homepage === 'string' ? entry.homepage : undefined
    const repositoryUrl = typeof entry.repository === 'string'
      ? entry.repository
      : typeof entry.repository?.url === 'string' ? entry.repository.url : undefined

    const rawVersions: any[] = Array.isArray(entry.versions) ? entry.versions : []
    const versions = rawVersions
      .filter((v) => v && typeof v === 'object' && typeof v.version === 'string')
      .map((v) => {
        const inst = buildIndexVersionInstall(name, v)
        const ts = typeof v.publishTimestamp === 'number'
          ? new Date(v.publishTimestamp > 1e12 ? v.publishTimestamp : v.publishTimestamp * 1000).toISOString()
          : typeof v.publishTimestamp === 'string'
            ? v.publishTimestamp
            : typeof v.publishedAt === 'string' ? v.publishedAt : undefined
        return {
          version: normalizeVersionDisplay(v.version),
          publishedAt: ts,
          ...inst,
        }
      })
      .sort((a, b) => (compareSemver(b.version, a.version) ?? 0))

    plugins.push({ name, title, description, homepage, repositoryUrl, versions })
  }

  return {
    title: resolveLocalizedString(doc?.title),
    plugins,
  }
}

function pickBestIndexVersion(
  versions: ParsedIndexPluginRecord['versions'],
  includePrerelease: boolean,
) {
  if (versions.length === 0) return undefined
  if (includePrerelease) return versions[0]
  return versions.find((v) => !isPrereleaseVersion(v.version)) ?? versions[0]
}

async function loadIndexPlugins(
  indexUrl: string,
  ctx: CheckContext,
  refresh = false,
): Promise<{ title?: string; plugins: ParsedIndexPluginRecord[] }> {
  const fetchFn = ctx.fetchFn ?? fetch

  // 1. If DSH's pluginMarket has this exact index configured, query through it first
  if (ctx.pluginMarket?.listIndexes && ctx.pluginMarket?.search) {
    try {
      const configured = await ctx.pluginMarket.listIndexes()
      if (configured.some((x) => x.url === indexUrl)) {
        const allPlugins: ParsedIndexPluginRecord[] = []
        let offset = 0
        let fetchedAt: unknown
        let title: string | undefined
        for (let page = 0; page < 20; page++) {
          const res = await ctx.pluginMarket.search(indexUrl, {
            offset,
            limit: 100,
            ...(page === 0 && refresh ? { refresh: true } : {}),
            ...(fetchedAt !== undefined ? { fetchedAt } : {}),
          })
          if (page === 0) {
            title = resolveLocalizedString(res?.title)
            fetchedAt = res?.fetchedAt
          }
          const parsed = parseRawIndexPlugins({ plugins: res?.plugins ?? res?.items ?? [] })
          allPlugins.push(...parsed.plugins)
          if (typeof res?.nextOffset === 'number' && res.nextOffset > offset) {
            offset = res.nextOffset
          } else {
            break
          }
        }
        return { title, plugins: allPlugins }
      }
    } catch {
      // Fall back to direct HTTP/GitHub fetch below
    }
  }

  // 2. Direct HTTP(S) / GitHub raw fetch
  const candidates = resolveIndexFetchCandidates(indexUrl)
  const errors: string[] = []
  for (const candidateUrl of candidates) {
    try {
      const headers: Record<string, string> = {}
      if (candidateUrl.includes('githubusercontent.com') && ctx.githubToken?.trim()) {
        headers.Authorization = `Bearer ${ctx.githubToken.trim()}`
      }
      const res = await fetchJson(fetchFn, candidateUrl, headers)
      if (!res.ok) {
        errors.push(`HTTP ${res.status} (${candidateUrl})`)
        continue
      }
      if (!res.data || typeof res.data !== 'object') {
        errors.push(`Invalid JSON (${candidateUrl})`)
        continue
      }
      return parseRawIndexPlugins(res.data)
    } catch (err) {
      errors.push(`${candidateUrl}: ${errorMessage(err)}`)
    }
  }

  throw new Error(errors.join(' | ') || `Failed to fetch index: ${indexUrl}`)
}

export async function previewIndexCatalog(
  indexUrl: string,
  ctx: CheckContext,
  installedNames: ReadonlySet<string>,
  trackedKeys: ReadonlySet<string>,
): Promise<{ title?: string; plugins: IndexPreviewPlugin[] }> {
  const { title, plugins } = await loadIndexPlugins(indexUrl, ctx, true)
  return {
    title,
    plugins: plugins.map((p) => {
      const best = pickBestIndexVersion(p.versions, ctx.settings.includePrerelease)
      return {
        name: p.name,
        title: p.title,
        description: p.description,
        latestVersion: best?.version,
        publishedAt: best?.publishedAt,
        repositoryUrl: p.repositoryUrl,
        installed: installedNames.has(p.name),
        alreadyTracked: trackedKeys.has(`${indexUrl}::${p.name}`),
      }
    }),
  }
}

/**
 * Check a single plugin's latest version from a DSH Market Index source.
 */
export async function checkIndexSource(item: TrackedPlugin, ctx: CheckContext): Promise<VersionCheckResult> {
  const checkedAt = new Date().toISOString()
  const indexUrl = item.indexUrl?.trim()
  const pluginName = (item.indexPluginName ?? item.packageName ?? '').trim()
  if (!indexUrl || !pluginName) {
    return { status: 'error', checkedAt, error: 'Missing index URL or plugin package name' }
  }

  try {
    // Fast path via DSH pluginMarket.entry when configured
    if (ctx.pluginMarket?.listIndexes && ctx.pluginMarket?.entry) {
      try {
        const configured = await ctx.pluginMarket.listIndexes()
        if (configured.some((x) => x.url === indexUrl)) {
          // Trigger refresh via search(limit:1, refresh:true) or direct entry
          if (ctx.pluginMarket.search) {
            await ctx.pluginMarket.search(indexUrl, { text: pluginName, limit: 1, offset: 0, refresh: true }).catch(() => undefined)
          }
          const entry = await ctx.pluginMarket.entry(indexUrl, pluginName)
          if (entry) {
            const parsed = parseRawIndexPlugins({ plugins: [entry] }).plugins[0]
            const best = parsed ? pickBestIndexVersion(parsed.versions, ctx.settings.includePrerelease) : undefined
            if (parsed && best) {
              const availableVersions: RemoteVersionOption[] = parsed.versions.slice(0, 30).map((v) => ({
                version: v.version,
                ...(v.commitSha ? { commit: v.commitSha } : {}),
                ...(v.publishedAt ? { publishedAt: v.publishedAt } : {}),
              }))
              return {
                status: 'ok',
                checkedAt,
                latestVersion: best.version,
                latestCommit: best.commitSha,
                publishedAt: best.publishedAt,
                releaseTitle: `${parsed.title} v${best.version}`,
                releaseUrl: parsed.homepage ?? parsed.repositoryUrl ?? (indexUrl.startsWith('http') ? indexUrl : undefined),
                releaseNotes: truncateText(parsed.description, 320),
                installSpec: best.installSpec,
                installRegistry: best.installRegistry,
                sourceKind: best.sourceKind,
                availableVersions,
              }
            }
          }
        }
      } catch {
        // fallback to loadIndexPlugins
      }
    }

    const { plugins } = await loadIndexPlugins(indexUrl, ctx, true)
    const found = plugins.find((p) => p.name === pluginName)
    if (!found) {
      return {
        status: 'error',
        checkedAt,
        error: `Plugin "${pluginName}" not found in index`,
      }
    }

    const best = pickBestIndexVersion(found.versions, ctx.settings.includePrerelease)
    if (!best) {
      return {
        status: 'error',
        checkedAt,
        error: `Plugin "${pluginName}" has no versions listed in index`,
      }
    }

    const availableVersions: RemoteVersionOption[] = found.versions.slice(0, 30).map((v) => ({
      version: v.version,
      ...(v.commitSha ? { commit: v.commitSha } : {}),
      ...(v.publishedAt ? { publishedAt: v.publishedAt } : {}),
    }))

    return {
      status: 'ok',
      checkedAt,
      latestVersion: best.version,
      latestCommit: best.commitSha,
      publishedAt: best.publishedAt,
      releaseTitle: `${found.title} v${best.version}`,
      releaseUrl: found.homepage ?? found.repositoryUrl ?? (indexUrl.startsWith('http') ? indexUrl : undefined),
      releaseNotes: truncateText(found.description, 320),
      installSpec: best.installSpec,
      installRegistry: best.installRegistry,
      sourceKind: best.sourceKind,
      availableVersions,
    }
  } catch (err) {
    return { status: 'error', checkedAt, error: errorMessage(err) }
  }
}

export async function checkTrackedItem(item: TrackedPlugin, ctx: CheckContext): Promise<VersionCheckResult> {
  switch (item.kind) {
    case 'npm':
      return await checkNpmPackage(item, ctx)
    case 'github':
      return await checkGithubRepo(item, ctx)
    case 'index':
      return await checkIndexSource(item, ctx)
    default:
      return { status: 'error', checkedAt: new Date().toISOString(), error: `Unsupported source kind` }
  }
}
