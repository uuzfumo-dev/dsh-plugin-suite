import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { differences, type Snapshot } from '../scripts/catalog-check.ts'
import { catalog, globals } from '../src/catalog-spec.ts'
import { commands, help, prepare, rawHelp } from '../src/catalog.ts'
import snapshot from '../src/help.json' with { type: 'json' }

const url = 'https://pan.baidu.com/s/1Example'
const id = '9007199254740993'
type Case = [args: string[], options: Record<string, unknown>, expectedFlags: string[], confirm: boolean]
const cases: Record<string, Case> = {
  aippt: [['主题', '标题', '40+', '默认', '工作汇报', '白色'], { channel: 'local' }, ['--channel', 'local'], true],
  completion: [[], {}, [], false],
  ...Object.fromEntries(['bash', 'fish', 'powershell', 'zsh'].map(shell => [
    `completion ${shell}`, [[], { 'no-descriptions': true }, ['--no-descriptions'], false] satisfies Case,
  ])),
  cp: [['a b', '/'], {}, [], true],
  download: [[url, './folder'], { pwd: 'ab12', 'transfer-dir': '/d' }, ['--pwd', 'ab12', '--transfer-dir', '/d'], true],
  'get-content': [[id], { 'page-start': 2, 'page-end': 5 }, ['--page-start', '2', '--page-end', '5'], false],
  'get-content-result': [['abc123'], {}, [], false],
  help: [['transfer', 'list'], {}, [], false],
  install: [['3.9.0'], { force: true }, ['--force'], true],
  login: [[], {}, [], true], logout: [[], {}, [], true],
  ls: [['/a'], { desc: true, folder: true, limit: 20, order: 'time', start: 0 }, ['--desc', '--folder', '--limit', '20', '--order', 'time', '--start', '0'], false],
  mkdir: [['folder'], {}, [], true], mv: [['a', 'b'], {}, [], true], quota: [[], {}, [], false],
  rename: [['a', '文件 (1).zip'], {}, [], true], rm: [['a', 'b'], { force: true }, ['--force'], true],
  search: [['$(text); & *'], { category: 7, 'dir-only': false, 'no-dir': true, page: 2, 'page-size': 50 }, ['--category', '7', '--no-dir', '--page', '2', '--page-size', '50'], false],
  'search-content': [['query'], { 'dir-fsid': id, 'file-types': ['pdf', 'md'], 'page-size': 10 }, ['--dir-fsid', id, '--file-types', 'pdf,md', '--page-size', '10'], false],
  share: [['a', 'b'], { period: 0 }, ['--period', '0'], true],
  transfer: [[url], { dir: '/d', pwd: 'A123' }, ['--dir', '/d', '--pwd', 'A123'], true],
  'transfer list': [[url], { page: 2, 'page-size': 100, 'source-dir': '', pwd: '1234' }, ['--page', '2', '--page-size', '100', '--source-dir', '', '--pwd', '1234'], false],
  'transfer select': [[url], { fsid: [id, '2,3'], dir: 'dir', pwd: '1234' }, ['--fsid', id, '--fsid', '2', '--fsid', '3', '--dir', 'dir', '--pwd', '1234'], true],
  update: [[], { force: true }, ['--force'], true],
  'update apply': [[], { force: true }, ['--force'], true],
  'update check': [[], { force: true }, ['--force'], false],
  'update list': [[], { force: true }, ['--force'], false],
  'update rollback': [[], { force: true }, ['--force'], true],
  upload: [['./a b', 'a b'], { overwrite: true }, ['--overwrite'], true],
  version: [[], { check: true }, ['--check'], false], vip: [[], {}, [], false], whoami: [[], {}, [], false],
}

for (const [command, [args, options, flags, confirm]] of Object.entries(cases)) {
  test(`catalog ${command}: argv, policy, help and rejection`, () => {
    const result = prepare(command, args, options)
    assert.deepEqual(result.argv, [...command.split(' '), ...args, ...flags])
    assert.equal(!!result.risk, confirm)
    assert.equal(result.text, command === 'help' || command.startsWith('completion'))
    const page = help(command)
    assert.ok(page.includes(rawHelp(command).trimEnd()))
    const example = JSON.parse(page.match(/^示例：bdpan\((.*)\)$/m)![1])
    assert.equal(example.command, command)
    prepare(example.command, example.args, example.options ?? {})
    const { flags: local, inherited } = catalog[command]
    for (const key of Object.keys({ ...local, ...inherited })) {
      assert.ok(Object.hasOwn(options, key) || (command === 'search-content' && key === 'dir'), `${command}: untested --${key}`)
      assert.throws(() => prepare(command, args, { ...options, [key]: null }))
    }
    for (const name of [...Object.keys(globals), 'help', 'version', 'h', 'v', 'p', 'f', 'pwdRef', 'get-auth-url',
      'accept-disclaimer', 'set-code-stdin', 'unknown', '--force', 'constructor', '__proto__', 'toString']) {
      assert.throws(() => prepare(command, args, { ...options, [name]: true }))
    }
    for (const arg of ['--config-path=/etc', '-f', '', 'a\0b', 'a\nb']) {
      assert.throws(() => prepare(command, [...args, arg], options))
    }
  })
}

test('catalog: snapshot coverage and global policies', () => {
  assert.deepEqual(differences(snapshot), [])
  assert.deepEqual([...commands].sort(), Object.keys(cases).sort())
  assert.equal(commands.filter(command => !command.includes(' ')).length, 25)
  assert.equal(commands.length, 35)
  assert.equal(rawHelp(''), snapshot.pages[''])
  assert.match(snapshot.warnings.login, /已停用/)
  for (const key of Object.keys(globals)) assert.ok(help().includes(`--${key}：`))
  assert.match(help('transfer list'), /pwdRef/)
  assert.match(help('get-content'), /Excel.*矛盾/)
  for (const invalid of ['constructor', '__proto__', 'NEW', 'ls --json', 'help sub', 'transfer  select']) {
    assert.throws(() => prepare(invalid, [], {}))
    assert.throws(() => help(invalid))
    assert.throws(() => rawHelp(invalid))
  }
})

test('catalog: detect new commands, positional changes, aliases, types, inherited flags and prose drift', () => {
  const modified: Snapshot = structuredClone(snapshot)
  modified.version = '3.9.1'
  modified.pages[''] = modified.pages[''].replace('Available Commands:', 'Available Commands:\n  new-command        new')
  modified.pages['new-command'] = 'usage'
  modified.pages.ls = modified.pages.ls.replace('[path]', '<path>').replace('--limit int', '--limit string') + '\nAliases:\n  ls, list\n'
  modified.pages['transfer list'] = modified.pages['transfer list'].replace('-p, --pwd', '-s, --pwd')
  modified.pages.quota += 'New detail\n'
  modified.warnings.login += 'New warning\n'
  const changes = differences(modified, snapshot).join('\n')
  for (const needle of ['version:', 'commands:', 'bdpan children:', 'ls usage:', 'ls aliases:', 'ls flags:', 'transfer list inherited:', 'quota pages:', 'login warnings:']) {
    assert.ok(changes.includes(needle), changes)
  }
})

test('catalog: additional option variants, partial content and risk notes', () => {
  assert.deepEqual(prepare('search-content', ['a'], { dir: '/', 'file-types': 'pdf, txt' }).argv, ['search-content', 'a', '--dir', '/', '--file-types', 'pdf,txt'])
  assert.deepEqual(prepare('search', ['a'], { 'dir-only': true }).argv, ['search', 'a', '--dir-only'])
  assert.deepEqual(prepare('get-content', [id, '2', '3', '4', '5'], {}).argv, ['get-content', id, '2', '3', '4', '5'])
  assert.match(prepare('share', ['a'], { period: 0 }).risk!, /永久/)
  assert.match(prepare('upload', ['a', 'b'], { overwrite: true }).risk!, /覆盖/)
  assert.match(prepare('download', [url, 'b'], {}).risk!, /转存/)
  assert.doesNotMatch(prepare('download', ['a', 'b'], {}).risk!, /转存/)
  assert.deepEqual(prepare('help', [], {}).argv, ['help'])
  assert.deepEqual(prepare('rm', ['a'], {}).argv, ['rm', 'a'])
})

test('catalog: reject unsafe, conflicting and out-of-range inputs', () => {
  const bad: [string, string[], Record<string, unknown>?][] = [
    ['help', ['transfer select']], ['help', ['unknown']], ['install', ['../file']], ['upload', ['a']],
    ['ls', ['/'], { limit: 0 }], ['ls', [], { start: -1 }], ['ls', [], { order: 'date' }], ['ls', [], { folder: 'true' }],
    ['ls', [], { limit: 1.5 }], ['ls', [], { limit: NaN }], ['ls', [], { limit: 1e30 }],
    ['search', ['a'], { category: 8 }], ['search', ['a'], { page: 0 }], ['search', ['a'], { 'page-size': 51 }],
    ['search', ['a'], { 'no-dir': true, 'dir-only': true }], ['search-content', ['a'], { dir: '/', 'dir-fsid': '1' }],
    ['search-content', ['a'], { 'file-types': ['pdf', '--json'] }], ['search-content', ['a'], { 'dir-fsid': 123 }],
    ['get-content', ['1', '2'], { 'page-end': 5 }], ['get-content', ['1'], { 'page-start': 3, 'page-end': 2 }],
    ['get-content', ['1', '2', '3', '4', '5', '6']], ['get-content', ['18446744073709551616']], ['get-content', ['1e5']],
    ['aippt', ['主题', '标题', '11']], ['aippt', ['主题', '标题', '1-10', '绿色']], ['aippt', ['主题'], { channel: '--help' }],
    ['rm', ['/']], ['share', ['.']], ['share', ['a'], { period: 2 }], ['mv', ['a', 'a/../b']], ['rename', ['a', 'b/c']],
    ['cp', ['https://example.com', 'a']], ['mkdir', ['a\\b']], ['transfer', [url], { dir: '../outside' }],
    ['transfer select', [url]], ['transfer select', [url], { fsid: [] }], ['transfer select', [url], { fsid: '1,,2' }],
    ['transfer list', [url], { 'page-size': 101 }], ['transfer list', [url], { pwd: 'abc ' }], ['transfer', [url], { pwd: '12345' }],
    ['download', ['remote', 'local'], { pwd: '1234' }], ['download', ['remote', 'local'], { 'transfer-dir': 'a' }],
    ['transfer', [url + '?pwd=abcd']], ['download', [url + '?%70wd=abcd', 'a']], ['download', ['https://example.com/s/1', 'a']],
    ['transfer', ['https://pan.baidu.com@foo.example/s/1']], ['transfer list', ['https://pan.baidu.com/s/1#pwd=abcd']],
  ]
  for (const [command, args, options = {}] of bad) {
    assert.throws(() => prepare(command, args, options), `unexpectedly accepted ${command}`)
  }
  assert.throws(() => prepare('ls', [], Object.create({ force: true })))
  assert.throws(() => prepare('ls', ['-h'], {}))
  assert.throws(() => prepare('ls', [1 as any], {}))
})
