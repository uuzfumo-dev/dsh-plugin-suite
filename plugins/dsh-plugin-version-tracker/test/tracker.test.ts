import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkGithubRepo, checkIndexSource, checkNpmPackage, previewIndexCatalog } from '../src/checkers.ts'
import { createTrackerHostService } from '../src/host-service.ts'
import { extractPinnedCommit, isValidIndexUrl, isValidPackageName, parseGithubTarget } from '../src/parsers.ts'
import { compareSemver, isPrereleaseVersion, parseSemver } from '../src/semver.ts'
import { DEFAULT_SETTINGS, evaluateVersionStatus, type InstalledBundleSnapshot, type TrackedPlugin } from '../src/shared.ts'
import { createTrackerStorage, maskSecretToken } from '../src/storage.ts'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

test('semver parsing and comparison', () => {
  assert.equal(parseSemver('v1.2.3')?.normalized, '1.2.3')
  assert.equal(compareSemver('1.2.0', '1.1.9')! > 0, true)
  assert.equal(compareSemver('0.3.0', '0.3.0-rc.2')! > 0, true)
  assert.equal(compareSemver('0.3.0-rc.3', '0.3.0-rc.2')! > 0, true)
  assert.equal(compareSemver('1.0.0', 'v1.0.0'), 0)
  assert.equal(isPrereleaseVersion('1.0.0-beta.1'), true)
  assert.equal(isPrereleaseVersion('1.0.0'), false)
})

test('github URL and package parsers', () => {
  const gh1 = parseGithubTarget('https://github.com/acme/dsh-demo/tree/dev/packages/plug')
  assert.deepEqual(gh1, {
    owner: 'acme',
    repo: 'dsh-demo',
    repoUrl: 'https://github.com/acme/dsh-demo',
    branch: 'dev',
    subpath: 'packages/plug',
  })

  const gh2 = parseGithubTarget('github:kingcharleslzy-ai/dsh-purge#55dc7f6a77f03fc7c00fb4b7d1f0ad14735d98ff')
  assert.equal(gh2?.owner, 'kingcharleslzy-ai')
  assert.equal(gh2?.repo, 'dsh-purge')
  assert.equal(gh2?.branch, undefined)

  const gh3 = parseGithubTarget('owner/repo')
  assert.equal(gh3?.repoUrl, 'https://github.com/owner/repo')

  assert.equal(
    extractPinnedCommit('github:a/b#55dc7f6a77f03fc7c00fb4b7d1f0ad14735d98ff'),
    '55dc7f6a77f03fc7c00fb4b7d1f0ad14735d98ff',
  )
  assert.equal(isValidPackageName('@deepseek-ai/dsh-notion'), true)
  assert.equal(isValidPackageName('bad package'), false)
  assert.equal(isValidIndexUrl('https://example.com/index.json'), true)
  assert.equal(isValidIndexUrl('git+https://github.com/acme/index.git'), true)
  assert.equal(isValidIndexUrl('file:///etc/passwd'), false)
})

test('checkNpmPackage falls back across registries and respects prerelease setting', async () => {
  const calls: string[] = []
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input)
    calls.push(url)
    if (url.startsWith('https://registry.npmjs.org/')) {
      return jsonResponse({}, 503)
    }
    return jsonResponse({
      name: 'dsh-qq-tools',
      description: 'QQ tools for DSH',
      'dist-tags': { latest: '0.11.0', next: '0.12.0-beta.1' },
      versions: {
        '0.10.5': {},
        '0.11.0': { description: 'Latest stable' },
        '0.12.0-beta.1': {},
      },
      time: {
        '0.11.0': '2026-12-10T00:00:00.000Z',
        '0.12.0-beta.1': '2026-12-12T00:00:00.000Z',
      },
    })
  }

  const item: TrackedPlugin = {
    id: '1',
    kind: 'npm',
    label: 'dsh-qq-tools',
    packageName: 'dsh-qq-tools',
    npmPackage: 'dsh-qq-tools',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  }

  const stable = await checkNpmPackage(item, { fetchFn: mockFetch, settings: DEFAULT_SETTINGS })
  assert.equal(stable.status, 'ok')
  assert.equal(stable.latestVersion, '0.11.0')
  assert.equal(stable.installSpec, 'dsh-qq-tools@0.11.0')
  assert.equal(calls.length, 2)

  const pre = await checkNpmPackage(item, {
    fetchFn: mockFetch,
    settings: { ...DEFAULT_SETTINGS, includePrerelease: true },
  })
  assert.equal(pre.latestVersion, '0.12.0-beta.1')
})

test('checkGithubRepo auto & commit modes produce pinned git installSpec', async () => {
  const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input)
    if (url.endsWith('/repos/acme/my-plugin')) {
      return jsonResponse({ default_branch: 'main' })
    }
    if (url.includes('/releases?')) {
      return jsonResponse([
        {
          tag_name: 'v1.4.0',
          name: 'Release 1.4.0',
          html_url: 'https://github.com/acme/my-plugin/releases/tag/v1.4.0',
          published_at: '2026-12-15T10:00:00Z',
          body: 'Fixed bugs',
          draft: false,
          prerelease: false,
        },
      ])
    }
    if (url.includes('/commits/v1.4.0')) {
      return jsonResponse({ sha })
    }
    if (url.includes('/commits?')) {
      return jsonResponse([
        {
          sha,
          html_url: `https://github.com/acme/my-plugin/commit/${sha}`,
          commit: { message: 'feat: release 1.4.0', committer: { date: '2026-12-15T09:55:00Z' } },
        },
      ])
    }
    if (url.includes('raw.githubusercontent.com')) {
      return jsonResponse({ name: 'dsh-my-plugin', version: '1.4.0' })
    }
    return jsonResponse({}, 404)
  }

  const item: TrackedPlugin = {
    id: '2',
    kind: 'github',
    label: 'my-plugin',
    packageName: 'dsh-my-plugin',
    repoUrl: 'https://github.com/acme/my-plugin',
    owner: 'acme',
    repo: 'my-plugin',
    githubMode: 'auto',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  }

  const res = await checkGithubRepo(item, { fetchFn: mockFetch, settings: DEFAULT_SETTINGS })
  assert.equal(res.status, 'ok')
  assert.equal(res.latestVersion, '1.4.0')
  assert.equal(res.latestCommit, sha)
  assert.equal(res.installSpec, `git+https://github.com/acme/my-plugin.git#${sha}`)
  assert.equal(res.extraVersions?.release, '1.4.0')
  assert.equal(res.extraVersions?.packageJson, '1.4.0')

  const bundle: InstalledBundleSnapshot = {
    name: 'dsh-my-plugin',
    version: '1.3.0',
    installed: true,
    enabled: true,
    official: false,
    sourceType: 'git',
    update: 'git',
    pinnedCommit: '0000000000000000000000000000000000000000',
  }
  assert.equal(evaluateVersionStatus({ ...item, lastResult: res }, bundle), 'update-available')
})

test('checkIndexSource & previewIndexCatalog parse DSH market index format 1', async () => {
  const commit = '1111222233334444555566667777888899990000'
  const mockFetch: typeof fetch = async () =>
    jsonResponse({
      version: 1,
      title: { zh: '社区索引', en: 'Community Index' },
      plugins: [
        {
          name: 'dsh-demo',
          title: { zh: '演示插件' },
          description: { zh: '一个测试插件' },
          versions: [
            {
              version: '0.1.0',
              publishTimestamp: 1700000000,
              source: { kind: 'git', url: 'https://github.com/acme/dsh-demo', commit },
            },
            {
              version: '0.2.0',
              publishTimestamp: 1710000000,
              source: { kind: 'git', url: 'https://github.com/acme/dsh-demo', commit, path: 'packages/demo' },
            },
          ],
        },
      ],
    })

  const indexUrl = 'https://example.com/index.json'
  const preview = await previewIndexCatalog(indexUrl, { fetchFn: mockFetch, settings: DEFAULT_SETTINGS }, new Set(['dsh-demo']), new Set())
  assert.equal(preview.title, '社区索引')
  assert.equal(preview.plugins.length, 1)
  assert.equal(preview.plugins[0].latestVersion, '0.2.0')
  assert.equal(preview.plugins[0].installed, true)

  const check = await checkIndexSource(
    {
      id: '3',
      kind: 'index',
      label: 'dsh-demo',
      packageName: 'dsh-demo',
      indexUrl,
      indexPluginName: 'dsh-demo',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    { fetchFn: mockFetch, settings: DEFAULT_SETTINGS },
  )
  assert.equal(check.status, 'ok')
  assert.equal(check.latestVersion, '0.2.0')
  assert.equal(check.installSpec, `git+https://github.com/acme/dsh-demo.git#${commit}&path:/packages/demo`)
})

test('storage persistence, token masking, and host service CRUD & import deduplication', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vt-test-'))
  try {
    const storage = createTrackerStorage(join(dir, 'state.json'), join(dir, 'secrets.json'))
    const service = createTrackerHostService(storage, {
      getPluginManager: () => ({
        listBundles: async () => [
          {
            name: 'dsh-qq-tools',
            version: '0.10.5',
            installed: true,
            enabled: true,
            official: false,
            source: '0.10.5',
            update: 'registry',
          },
        ],
      }),
      getPluginMarket: () => null,
      fetchFn: async () =>
        jsonResponse({
          'dist-tags': { latest: '0.11.0' },
          versions: { '0.11.0': {} },
          time: { '0.11.0': '2026-12-16T00:00:00Z' },
        }),
    })

    const added = await service.addItem({ kind: 'npm', npmPackage: 'dsh-qq-tools' }, true)
    assert.equal(added.item.lastResult?.latestVersion, '0.11.0')
    assert.equal(added.snapshot.items.length, 1)

    // Duplicate import should be skipped
    const imported = await service.importItems([
      { kind: 'npm', npmPackage: 'dsh-qq-tools' },
      { kind: 'npm', npmPackage: '@tt-a1i/archify-dsh' },
    ], false)
    assert.equal(imported.added, 1)
    assert.equal(imported.skipped, 1)

    // Token saved securely and only hint returned
    const settingsSnap = await service.updateSettings({
      autoCheckIntervalMinutes: 360,
      githubToken: 'ghp_1234567890abcdef',
    })
    assert.equal(settingsSnap.hasGithubToken, true)
    assert.equal(settingsSnap.githubTokenHint, maskSecretToken('ghp_1234567890abcdef'))
    assert.equal(settingsSnap.settings.autoCheckIntervalMinutes, 360)

    const clearedSnap = await service.updateSettings({ githubToken: null })
    assert.equal(clearedSnap.hasGithubToken, false)

    // Manual local version override works even when upstream is not installed
    const unmounted = await service.addItem({
      kind: 'npm',
      npmPackage: 'upstream-not-mounted',
      localVersionOverride: '0.10.0',
    }, true)
    assert.equal(unmounted.item.localVersionOverride, '0.10.0')
    assert.equal(unmounted.item.lastResult?.availableVersions?.[0]?.version, '0.11.0')
    assert.equal(evaluateVersionStatus(unmounted.item, undefined), 'update-available')

    // Syncing manual local version to remote latest turns status to up-to-date
    const synced = await service.setLocalVersion(unmounted.item.id, '0.11.0')
    assert.equal(synced.item.localVersionOverride, '0.11.0')
    assert.equal(evaluateVersionStatus(synced.item, undefined), 'up-to-date')

    // Commit SHA manual override supports short/full prefix matching
    const commitSynced = evaluateVersionStatus(
      {
        ...unmounted.item,
        localVersionOverride: 'a1b2c3d',
        lastResult: {
          status: 'ok',
          checkedAt: '2026-12-18T00:00:00Z',
          latestVersion: 'a1b2c3d',
          latestCommit: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        },
      },
      undefined,
    )
    assert.equal(commitSynced, 'up-to-date')

    const commitOutdated = evaluateVersionStatus(
      {
        ...unmounted.item,
        localVersionOverride: '1111111',
        lastResult: {
          status: 'ok',
          checkedAt: '2026-12-18T00:00:00Z',
          latestVersion: 'a1b2c3d',
          latestCommit: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        },
      },
      undefined,
    )
    assert.equal(commitOutdated, 'update-available')

    // Clearing manual override reverts to auto (not-installed)
    const clearedOverride = await service.setLocalVersion(unmounted.item.id, null)
    assert.equal(clearedOverride.item.localVersionOverride, undefined)
    assert.equal(evaluateVersionStatus(clearedOverride.item, undefined), 'not-installed')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
