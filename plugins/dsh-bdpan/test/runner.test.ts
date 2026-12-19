import assert from 'node:assert/strict'
import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import { locate, run } from '../src/runner.ts'
import type { Access } from '../src/paths.ts'

// Node itself acts as the mock CLI. Tests never use a real account or PATH binary.
const mock = (code: string, args: string[] = []) => run(process.execPath, ['-e', code, '--', ...args])

test('explicit CLI requires an absolute path and a trusted executable; no fallback', { skip: process.platform === 'win32' }, async t => {
  const tmp = await realpath(tmpdir())
  const directory = await mkdtemp(join(tmp, 'bdpan-locate-'))
  const path = join(directory, 'bdpan')
  const original = process.env.PATH
  t.after(async () => {
    process.env.PATH = original
    assert.ok(directory.startsWith(join(tmp, 'bdpan-locate-')))
    await rm(directory, { recursive: true, force: true })
  })
  await assert.rejects(locate('bdpan'))
  await assert.rejects(locate(process.execPath))
  await assert.rejects(locate(path))
  await writeFile(path, `#!${process.execPath}\nconsole.log('mock')`, { mode: 0o600 })
  await assert.rejects(locate(path))
  await chmod(path, 0o777)
  await assert.rejects(locate(path))
  await chmod(path, 0o755)
  assert.equal(await locate(path), path)
  assert.equal((await run(path, ['version'])).data, 'mock\n')
  process.env.PATH = ['', '.', directory].join(delimiter)
  await assert.rejects(locate(), /PATH/)
  await chmod(directory, 0o777)
  await assert.rejects(locate(path))
  await chmod(directory, 0o700)
  const link = join(directory, 'link')
  await symlink(directory, link)
  assert.equal(await locate(join(link, 'bdpan')), path)
})

test('arguments are passed literally, without a shell; non-JSON output is unchanged', async () => {
  const args = ['a (中).txt', '$(echo unwanted)', '*', '; echo 1', 'x"y', '--flag', '']
  assert.deepEqual(await mock('console.log(JSON.stringify(process.argv.slice(1)))', args),
    { status: 'ok', exitCode: 0, data: args, errors: [] })
  const script = '\n# completion\r\n$SHELL > /dev/null\n\n'
  const output = await mock('process.stdout.write(process.argv[1])', [script])
  assert.equal(output.data, script)
})

test('JSON reviver preserves unsafe integer tokens, fsid variants, task IDs and opaque text', async () => {
  const raw = String.raw`{"data":{"task_id":9223372036854775807,"fsid":9,"fs_id":18446744073709551615,"fsids":[3,9007199254740993],"size":999999999999999999999,"n":7,"content":"\"fsid\":18446744073709551615"}}`
  const output = await mock('process.stdout.write(process.argv[1])', [raw])
  assert.equal(output.status, 'ok')
  assert.equal(output.taskId, '9223372036854775807')
  assert.deepEqual(output.data, { data: {
    task_id: '9223372036854775807', fsid: '9', fs_id: '18446744073709551615', fsids: ['3', '9007199254740993'],
    size: '999999999999999999999', n: 7, content: '"fsid":18446744073709551615',
  } })
})

test('mixed item errors beat nonzero exit, while a failed batch is not partial', async () => {
  const rows = [{ fsid: 1, content: 'ok' }, { fsid: 2, error: 'unavailable' }]
  const response = await mock('process.stdout.write(process.argv[1]); process.exitCode = 2', [JSON.stringify({ results: rows })])
  assert.equal(response.exitCode, 2)
  assert.equal(response.status, 'partial')
  assert.deepEqual(response.errors, [{ fsid: '2', error: 'unavailable' }])
  assert.equal((await mock(`console.log(' {"data":{"status":"partial","errors":["truncated"]}} ')`)).status, 'partial')
  assert.equal((await mock(`console.log('[{"error":"no"},{"success":false}]')`)).status, 'error')
  assert.equal((await mock(`console.log('{"errno":-6,"message":"failed"}')`)).status, 'error')
  assert.equal((await mock(`console.log('{"status":{"toString":true},"success_count":{"toString":null}}')`)).status, 'ok')
})

test('distinguishes spawn failure, stderr, signal exit and oversized output', async () => {
  const missing = await run(join(tmpdir(), 'missing-bdpan', 'does-not-exist'), [])
  assert.equal(missing.status, 'error')
  assert.equal(missing.exitCode, null)
  const error = await mock('console.error("oops"); process.exitCode=7')
  assert.deepEqual(error, { status: 'error', data: '', errors: ['oops\n'], exitCode: 7 })
  assert.equal((await mock('process.kill(process.pid, "SIGTERM")')).status, 'error')
  const overflow = await mock('process.stdout.write("x".repeat(17 * 1024 * 1024))')
  assert.equal(overflow.status, 'error')
  assert.match(String(overflow.errors), /16 MiB/)
})

test('pre-abort, in-flight cancellation and timeout stop the mock CLI', { timeout: 8_000 }, async () => {
  const args = ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)']
  assert.equal((await run(process.execPath, args, { signal: AbortSignal.abort() })).status, 'cancelled')
  const active = new AbortController()
  const call = run(process.execPath, args, { signal: active.signal })
  setTimeout(() => active.abort(), 100)
  assert.equal((await call).status, 'cancelled')
  const result = await run(process.execPath, args, { timeoutMs: 150 })
  assert.equal(result.status, 'timeout')
  assert.equal(result.exitCode, null)
})

test('sandbox resolution fails closed without a complete wrapper and never retries', async () => {
  const access: Access = { mode: 'workspace-write', workspaceRoot: process.cwd() }
  const mockBinary = join(process.cwd(), 'never-invoke-bdpan')
  const argv = ['download', '/remote', join(process.cwd(), 'dest'), '--json']
  const call = () => run(mockBinary, argv, { access, command: 'download' })
  assert.match(String((await call()).errors), /沙箱/)
  access.confine = async argv => ({ enforcement: 'full', argv: [...argv] })
  assert.match(String((await call()).errors), /沙箱/)
  access.confine = async () => ({ enforcement: 'partial', argv: [process.execPath, '--version'] })
  assert.match(String((await call()).errors), /沙箱/)
  access.confine = async () => { throw new Error('SANDBOX_UNAVAILABLE') }
  assert.deepEqual((await call()).errors, ['SANDBOX_UNAVAILABLE'])
  access.confine = () => new Promise(() => {})
  assert.equal((await run(mockBinary, argv, { access, timeoutMs: 30 })).status, 'timeout')
  access.confine = async (input, signal) => {
    assert.ok(signal)
    assert.deepEqual(input, [mockBinary, ...argv])
    return { enforcement: 'full', argv: [process.execPath, '-e', 'console.log("confined")'] }
  }
  assert.equal((await call()).data, 'confined\n')
})
