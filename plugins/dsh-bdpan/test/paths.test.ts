import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test, { type TestContext } from 'node:test'
import { protectPaths, type Access } from '../src/paths.ts'

async function fixture(t: TestContext) {
  const tmp = await realpath(tmpdir())
  const dir = await mkdtemp(join(tmp, 'bdpan-paths-'))
  t.after(async () => {
    assert.ok(dir.startsWith(join(tmp, 'bdpan-paths-')))
    await rm(dir, { recursive: true, force: true })
  })
  const workspaceRoot = join(dir, 'ws')
  const outside = join(dir, 'ws-adjacent')
  await mkdir(workspaceRoot)
  await mkdir(outside)
  await writeFile(join(workspaceRoot, 'a (1).txt'), 'text')
  const access: Access = { workspaceRoot, mode: 'workspace-write' }
  return { workspaceRoot, outside, access }
}

test('resolves only local paths against the calling Session without altering remote operands', async t => {
  const { access, workspaceRoot } = await fixture(t)
  const upload = ['./a (1).txt', 'report.txt']
  await protectPaths('upload', upload, { overwrite: true }, access)
  assert.deepEqual(upload, [join(workspaceRoot, 'a (1).txt'), 'report.txt'])
  const download = ['https://pan.baidu.com/s/1Example', './new/folder/']
  const options = { 'transfer-dir': '/dest' }
  await protectPaths('download', download, options, access)
  assert.deepEqual(download, ['https://pan.baidu.com/s/1Example', join(workspaceRoot, 'new', 'folder') + sep])
  assert.deepEqual(options, { 'transfer-dir': '/dest' })
  await protectPaths('download', download, options, access) // pre-spawn recheck is idempotent
  await assert.rejects(protectPaths('upload', ['a (1).txt', 'remote/'], {}, access), /单文件/)
  await assert.rejects(protectPaths('upload', ['.', 'remote/'], { overwrite: true }, access), /overwrite/)
  await assert.rejects(protectPaths('upload', ['missing', 'remote'], {}, access), /ENOENT/)
})

test('requires a local policy; enforces mode and physical workspace boundaries', async t => {
  const { access, outside } = await fixture(t)
  const target = join(outside, 'destination')
  await assert.rejects(protectPaths('download', ['remote', 'local'], {}, {}), /文件权限/)
  await assert.rejects(protectPaths('download', ['remote', 'local'], {}, { ...access, mode: 'read-only' }), /read-only/)
  await protectPaths('upload', ['a (1).txt', 'remote'], {}, { ...access, mode: 'read-only' })
  await assert.rejects(protectPaths('download', ['remote', target], {}, access), /超出/)
  await protectPaths('download', ['remote', target], {}, { ...access, additionalWritableRoots: [outside] })
  await protectPaths('download', ['remote', target], {}, { ...access, mode: 'danger-full-access' })
  await assert.rejects(protectPaths('download', ['remote', 'local'], {}, { ...access, additionalWritableRoots: [target] }))
  for (const path of ['../ws-adjacent', 'folder/../x', '\\server\\data', 'file:///etc/passwd', '~/.keys', 'bad\0name', '-flag']) {
    await assert.rejects(protectPaths('download', ['remote', path], {}, access))
  }
})

test('denies symlink ancestors, dangling destinations and links inside recursive transfers', { skip: process.platform === 'win32' }, async t => {
  const { access, workspaceRoot, outside } = await fixture(t)
  await symlink(outside, join(workspaceRoot, 'external'))
  await symlink(join(outside, 'missing'), join(workspaceRoot, 'dangling'))
  for (const path of ['external/new', 'dangling', '.']) {
    await assert.rejects(protectPaths('download', ['remote', path], {}, access), /链接/)
  }
  await assert.rejects(protectPaths('upload', ['.', 'remote'], {}, access), /链接/)
  await assert.rejects(protectPaths('upload', ['external', 'remote'], {}, { ...access, mode: 'danger-full-access' }), /链接/)
  await link(join(workspaceRoot, 'a (1).txt'), join(outside, 'alias'))
  await assert.rejects(protectPaths('download', ['remote', 'a (1).txt'], {}, access), /硬链接/)
})

test('rejects protected credentials, including a directory containing a protected file', async t => {
  const { access, workspaceRoot } = await fixture(t)
  access.protectedPaths = [join(workspaceRoot, 'a (1).txt'), join(workspaceRoot, '.config')]
  await assert.rejects(protectPaths('upload', ['.', 'remote'], {}, access), /受保护/)
  await assert.rejects(protectPaths('upload', ['a (1).txt', 'remote'], {}, access), /受保护/)
  await assert.rejects(protectPaths('download', ['remote', '.config/token'], {}, access), /受保护/)
  await assert.rejects(protectPaths('download', ['remote', 'safe'], {}, { ...access, signal: AbortSignal.abort() }), /abort/i)
})

test('protects the physical location of credentials even when configured via a link', { skip: process.platform === 'win32' }, async t => {
  const { access, outside, workspaceRoot } = await fixture(t)
  const alias = join(outside, 'alias')
  await symlink(workspaceRoot, alias)
  access.protectedPaths = [join(alias, 'token')]
  await assert.rejects(protectPaths('download', ['remote', 'token'], {}, access), /受保护/)
})

test('only full-access policy can modify installed CLI versions; remote ops need no file access', async () => {
  for (const command of ['update', 'update rollback', 'update apply', 'install']) {
    await assert.rejects(protectPaths(command, [], { force: true }, {}), /danger-full-access/)
    await assert.rejects(protectPaths(command, [], {}, { mode: 'workspace-write' }))
    await protectPaths(command, [], {}, { mode: 'danger-full-access' })
  }
  for (const command of ['version', 'ls', 'update check', 'update list']) await protectPaths(command, [], {}, {})
})
