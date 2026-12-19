import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyMove,
  isValidPackageName,
  normalizePackageList,
  partitionPackages,
  sanitizeProfileName,
} from '../src/shared.ts'
import { createGroupStorage } from '../src/storage.ts'

describe('shared helpers', () => {
  it('validates npm and DSH package names safely', () => {
    assert.equal(isValidPackageName('dsh-bdpan'), true)
    assert.equal(isValidPackageName('@gufch3/dsh-multi-agent'), true)
    assert.equal(isValidPackageName('dsh_plugin.v2'), true)
    assert.equal(isValidPackageName(''), false)
    assert.equal(isValidPackageName('../etc/passwd'), false)
    assert.equal(isValidPackageName('pkg name'), false)
    assert.equal(isValidPackageName('pkg<script>'), false)
    assert.equal(isValidPackageName(null), false)
  })

  it('normalizes and deduplicates lists preserving order', () => {
    assert.deepEqual(
      normalizePackageList(['dsh-a', 'dsh-b', 'dsh-a', '../bad', '@scope/dsh-c']),
      ['dsh-a', 'dsh-b', '@scope/dsh-c'],
    )
  })

  it('applies two-way moves cleanly and idempotently', () => {
    const step1 = applyMove([], 'dsh-bdpan', 'self-maintained')
    assert.deepEqual(step1, ['dsh-bdpan'])

    const step2 = applyMove(step1, 'dsh-bdpan', 'self-maintained')
    assert.deepEqual(step2, ['dsh-bdpan'])

    const step3 = applyMove(step2, 'dsh-streaming-latex', 'self-maintained')
    assert.deepEqual(step3, ['dsh-bdpan', 'dsh-streaming-latex'])

    const step4 = applyMove(step3, 'dsh-bdpan', 'installed')
    assert.deepEqual(step4, ['dsh-streaming-latex'])

    const step5 = applyMove(step4, 'dsh-bdpan', 'installed')
    assert.deepEqual(step5, ['dsh-streaming-latex'])
  })

  it('partitions visible packages into installed vs self-maintained', () => {
    const result = partitionPackages(
      ['dsh-a', 'dsh-b', 'dsh-c'],
      new Set(['dsh-b', 'dsh-uninstalled']),
    )
    assert.deepEqual(result.installed, ['dsh-a', 'dsh-c'])
    assert.deepEqual(result.selfMaintained, ['dsh-b'])
  })

  it('sanitizes profile names', () => {
    assert.equal(sanitizeProfileName('web'), 'web')
    assert.equal(sanitizeProfileName('my/profile:1'), 'my_profile_1')
    assert.equal(sanitizeProfileName('..'), 'default')
    assert.equal(sanitizeProfileName(''), 'default')
  })
})

describe('createGroupStorage', () => {
  it('persists two-way moves atomically and handles concurrent writes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sm-test-'))
    try {
      const filePath = join(dir, 'nested', 'web.json')
      const storage = createGroupStorage(filePath)

      const initial = await storage.read()
      assert.equal(initial.initialized, false)
      assert.deepEqual(initial.packages, [])

      // Fire concurrent moves and verify serialization keeps all updates.
      await Promise.all([
        storage.move('dsh-bdpan', 'self-maintained'),
        storage.move('dsh-streaming-latex', 'self-maintained'),
        storage.move('@gufch3/dsh-multi-agent', 'self-maintained'),
      ])

      const afterAdd = await storage.read()
      assert.equal(afterAdd.initialized, true)
      assert.deepEqual(afterAdd.packages, ['dsh-bdpan', 'dsh-streaming-latex', '@gufch3/dsh-multi-agent'])

      // Move one back to installed.
      const afterBack = await storage.move('dsh-streaming-latex', 'installed')
      assert.deepEqual(afterBack.packages, ['dsh-bdpan', '@gufch3/dsh-multi-agent'])

      // Re-instantiate storage to verify persistence across restarts.
      const storage2 = createGroupStorage(filePath)
      const reloaded = await storage2.read()
      assert.equal(reloaded.initialized, true)
      assert.deepEqual(reloaded.packages, ['dsh-bdpan', '@gufch3/dsh-multi-agent'])

      // Verify clean JSON on disk.
      const disk = JSON.parse(await readFile(filePath, 'utf8')) as { version: number; packages: string[] }
      assert.equal(disk.version, 1)
      assert.deepEqual(disk.packages, ['dsh-bdpan', '@gufch3/dsh-multi-agent'])

      // Verify corrupt file recovery never throws.
      await writeFile(filePath, '{not-json', 'utf8')
      const recovered = await storage2.read()
      assert.equal(recovered.initialized, false)
      assert.deepEqual(recovered.packages, [])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
