import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mountClues, type Drive } from '../src/clues.ts'
import { currentClueError, resolveClueErrorModule } from '../src/clues-error.ts'
import { clueTokenRule, mountCluesDisplay, mountClueTokens, mountMentionSource } from '../src/clues-client.tsx'
import { sourceId } from '../src/clues-shared.ts'

const alice = 'a'.repeat(24), bob = 'b'.repeat(24)
const fsid = '18446744073709551614'
// The real CLI answers with paths inside its application directory (/apps/bdpan)
// and rejects every path outside it.
const md = { fs_id: fsid, path: '/apps/bdpan/笔记.md', server_filename: '笔记.md', isdir: 0, size: 42, url: 'sensitive' }
const folder = { fsid: 123, path: '/apps/bdpan/项目', server_filename: '项目', is_dir: true }
const image = { fsid: '124', path: '/apps/bdpan/项目/图.png', server_filename: '图.png', size: 700 }

function fixture(answer: Drive['query'], profileDir?: string) {
  let account = alice, registration: any, dispose!: () => void, accountChecks = 0, ready: Promise<void> | undefined
  const calls: Parameters<Drive['query']>[] = []
  const drive: Drive = {
    async account() { accountChecks++; return account },
    async query(...args) { calls.push(args); return answer(...args) },
  }
  const service = { registerSource(value: unknown) { registration = value; return () => { registration = undefined } } }
  // The Host publishes the active profile through the optional `pluginPackages` service.
  const mount = () => { ready = mountClues({ get(name: string) { return name === 'pluginPackages' && profileDir ? { resolution: { profileDir } } : undefined },
    inject([key]: string[], apply: Function) {
    assert.equal(key, 'betterSidebarClues')
    apply({ [key]: service, effect(fn: Function) { dispose = fn() } })
  } }, drive) }
  mount()
  return { drive, calls, mount, stop: () => dispose(), switch: () => { account = bob }, ready: () => ready,
    get checks() { return accountChecks }, get registration() { return registration }, get ops() { return registration.operations } }
}

test('optional services: absent, old, feature missing, conflicts, late registration and cleanup', () => {
  const f = fixture(async () => assert.fail('mount must not issue requests'))
  mountClues({}, f.drive)
  mountClues({ get(name: string) { if (name !== 'pluginPackages') assert.fail('only optional services may be read'); return undefined } }, f.drive)
  mountCluesDisplay({})
  const pending = new Map<string, Function>()
  const ctx = { inject([key]: string[], fn: Function) { pending.set(key, fn) } }
  mountClues(ctx, f.drive)
  mountCluesDisplay(ctx)
  function provide(key: string, value: unknown) {
    let cleanup!: () => void
    pending.get(key)!({ get: () => value, effect(fn: Function) { cleanup = fn() } })
    return cleanup
  }
  provide('betterSidebarClues', {})()
  provide('betterSidebarClues', { registerSource() { throw new Error('conflict') } })()
  let display: any
  const registered = () => display
  const clues = { registerSourceDisplay(d: unknown) { display = d; return () => { display = undefined } } }
  provide('betterSidebar', { features: [], clues })()
  provide('betterSidebar', { features: ['clues'], clues: {} })()
  assert.equal(display, undefined)
  for (let i = 0; i < 2; i++) {
    const release = provide('betterSidebar', { features: ['clues'], clues })
    assert.equal(registered().sourceId, 'dsh-bdpan:drive')
    assert.equal(typeof registered().icon, 'function')
    release()
    assert.equal(display, undefined)
  }
  assert.equal(f.checks, 0)
})

test('sent-message rule: forward clue tokens only, registered and released with the Sidebar', () => {
  const text = 'see [[dsh-clue:clue-1]] and [[dsh-cluepack:pack-1]] plus [[dsh-clue:clue-2]]'
  const found = []
  for (let at = 0; ; ) {
    const node: any = clueTokenRule.match(text, at)
    if (!node) break
    found.push([node.data.clueId, text.slice(node.start, node.end)])
    at = node.end
  }
  assert.deepEqual(found, [['clue-1', '[[dsh-clue:clue-1]]'], ['clue-2', '[[dsh-clue:clue-2]]']])
  assert.equal(clueTokenRule.match('[[dsh-clue:a b]]', 0), undefined)
  assert.equal(clueTokenRule.match('[[dsh-clue:x]]', 1), undefined)

  const pending = new Map<string, Function>()
  let rule: unknown, slot: any, released = 0, cleanup!: () => void
  const conversation = { userText: { register(value: unknown) { rule = value; return () => { released++ } } } }
  const scope = (extra: Record<string, unknown>) => ({
    inject([key]: string[], fn: Function) { pending.set(key, fn) },
    get: (key: string) => key === 'betterSidebar' ? { clues: { api: extra } } : undefined,
    uiConversation: conversation,
    slots: { register(options: unknown, component: any) { slot = { options, component }; return () => { released++ } },
      inject(_name: string, fn: Function) { const it = fn(); const dispose = it.next().value; return () => { dispose?.(); it.return() } } },
    effect(fn: Function) { return (cleanup = fn()) } })
  mountClueTokens({ inject([key]: string[], fn: Function) { pending.set(key, fn) } })
  // Without the Sidebar, the clue library, or the conversation registry, nothing is registered.
  pending.get('uiConversation')!({ ...scope({}), uiConversation: undefined })
  pending.get('betterSidebar')!({ betterSidebar: { features: ['clues'] }, effect(fn: Function) { cleanup = fn() } })
  assert.equal(rule, undefined)
  pending.get('betterSidebar')!(scope({}))
  assert.equal(rule, undefined)
  const withClues = scope({ clues: async () => ({ clues: [] }) })
  pending.get('uiConversation')!(withClues)
  pending.get('betterSidebar')!(withClues)
  assert.equal(rule, clueTokenRule)
  assert.equal(slot.options.name, 'conversation.user.text.node')
  assert.equal(slot.options.key, 'bdpan-clue')
  cleanup()
  assert.equal(released, 2)
})

test('@ menu: drive hits form their own section after the Host groups; pick stores a clue or falls back to the path', async () => {
  mountMentionSource({})
  const pending = new Map<string, Function>()
  mountMentionSource({ inject([key]: string[], fn: Function) { assert.equal(key, 'inputTriggers'); pending.set(key, fn) } })
  let source: any, disposed = 0, searches: unknown[] = [], fail = false, signal!: AbortSignal
  const ensured: unknown[] = []
  const src = () => source as any
  const inputTriggers = { registerSource(value: any) { source = value; return () => { disposed++ } } }
  const scope = (api: unknown, workspaces?: unknown) => ({
    inject([key]: string[], fn: Function) { pending.set(key, fn) },
    get: (key: string) => key === 'betterSidebar' ? { clues: api } : key === 'workspaces' ? workspaces : undefined,
    inputTriggers, effect(fn: Function) { return fn() } })
  const mount = (api: unknown, workspaces?: unknown) => {
    const s = scope(api, workspaces)
    pending.get('inputTriggers')!(s)
    pending.get('betterSidebar')!(s)
  }
  const workspaces = { list: { getSnapshot: () => ({ phase: 'ready', items: [{ workspaceId: 'ws', sessionIds: ['s'] }] }), subscribe() {} } }
  const hits = { items: [
    { typeId: `${sourceId}.directory`, title: '项目/', locator: { account: alice, fsid: '123', path: '/项目', directory: true } },
    { typeId: `${sourceId}.file`, title: '图.png', locator: { account: alice, fsid: '124', path: '/图.png', directory: false } },
    { title: 'no type' },
  ] }
  const api = {
    isSourceEnabled: () => true,
    async list(_ws: string, input: unknown, s: AbortSignal) { signal = s; searches.push(input); if (fail) throw new Error('signed out'); return hits },
    async search(_ws: string, input: unknown, s: AbortSignal) { signal = s; searches.push(input); if (fail) throw new Error('signed out'); return hits },
    async ensure(ws: string, input: unknown) { ensured.push([ws, input]); if (fail) throw new Error('offline'); return { clue: { id: 'clue-9' } } },
  }
  // Without the trigger registry, the Sidebar, or a ready workspace nothing is registered or listed.
  mount(undefined)
  pending.get('inputTriggers')!(scope({ api: { search: api.search } }))
  assert.equal(source, undefined)
  mount({ api })
  assert.equal(src().name, 'dsh-bdpan')
  assert.ok(src().order > 0 && src().showGroupTitle === false)
  assert.deepEqual(await src().candidates({ sessionId: 's' }, { query: '  ', signal: new AbortController().signal }), [])
  assert.deepEqual(await src().candidates({ sessionId: 's' }, { query: 'x', signal: new AbortController().signal }), [])
  assert.equal(searches.length, 0)
  mount({ api }, workspaces)
  const rows = await src().candidates({ sessionId: 's' }, { query: '项', signal: new AbortController().signal })
  assert.deepEqual(searches, [{ sourceId, query: '项', limit: 8 }])
  assert.equal(rows.length, 2)
  // An empty `@` lists the root instead of searching.
  const root = await src().candidates({ sessionId: 's' }, { query: '', signal: new AbortController().signal })
  assert.deepEqual(searches, [{ sourceId, query: '项', limit: 8 }, { sourceId, limit: 8 }])
  assert.deepEqual(root.map((row: any) => row.name), rows.map((row: any) => row.name))
  assert.equal(root[0].section, '百度网盘')
  assert.deepEqual([rows[0].name, rows[0].section, rows[0].icon, rows[0].drill], ['项目/', '百度网盘', 'folder', true])
  assert.deepEqual([rows[1].name, rows[1].section, typeof rows[1].icon, rows[1].drill], ['图.png', '百度网盘', 'function', undefined])
  const pick = { candidate: rows[0] }
  assert.deepEqual(src().onPick({ ...pick, action: 'drill' }), { text: 'bdpan:/项目/', continue: true })
  assert.deepEqual(src().onPick({ ...pick, action: 'pick' }), {
    insert: { source: 'dsh-bdpan', ref: rows[0].value, label: '项目/', appearance: 'folder', clipboardText: 'bdpan:/项目/' } })
  assert.equal(src().onPick({ candidate: { value: '{}' } }), undefined)
  // The sent text is the Sidebar's stable token; without a stored clue it is the plain path.
  assert.equal(await src().codec.serialize(rows[1].value, new AbortController().signal), '[[dsh-clue:clue-9]]')
  assert.deepEqual(ensured, [['ws', { sourceId, typeId: `${sourceId}.file`, locator: { account: alice, fsid: '124', path: '/图.png', directory: false },
    title: '图.png', appearance: 'file', label: '图.png' }]])
  assert.equal(src().codec.clipboardText(rows[1].value), 'bdpan:/图.png')
  fail = true
  assert.equal(await src().codec.serialize(rows[1].value, new AbortController().signal), 'bdpan:/图.png')
  assert.deepEqual(await src().candidates({ sessionId: 's' }, { query: '项', signal: new AbortController().signal }), [])
  assert.equal(typeof signal, 'object')
})

test('ls re-attaches the application directory the CLI is confined to', async () => {
  // Entering a folder before any root listing relies on the default directory.
  const direct = fixture(async (_, command, args) => {
    assert.equal(command, 'ls')
    return args[0] === '/apps/bdpan/项目' ? { data: [image] } : assert.fail(`CLI path ${args[0]} left the application directory`)
  })
  assert.deepEqual((await direct.ops.search({ query: 'bdpan:/项目/图.png' }, {})).items[0].locator, { account: alice, path: '/项目/图.png', directory: false, fsid: '124' })
  // An empty or foreign root listing leaves the default in force.
  const empty = fixture(async (_, command, args) => {
    assert.equal(command, 'ls')
    return args[0] === undefined ? { data: [] } : args[0] === '/apps/bdpan/项目' ? { data: [image] } : assert.fail(`CLI path ${args[0]}`)
  })
  assert.deepEqual(await empty.ops.list({}, {}), { items: [] })
  assert.equal((await empty.ops.list({ scope: { path: '/项目' } }, {})).items[0].locator.fsid, '124')
  // bdpan 3.9.0 answers an empty directory with the directory's own entry.
  const echo = fixture(async (_, command, args) => {
    assert.equal(command, 'ls')
    return args[0] === '/apps/bdpan/项目' ? { data: [{ fsid: '123', path: '/apps/bdpan/项目', server_filename: '项目', isdir: 1 }] } : { data: [folder] }
  })
  assert.deepEqual(await echo.ops.list({ scope: { path: '/项目' } }, {}), { items: [] })
  assert.match((await echo.ops.read({ typeId: `${sourceId}.directory`, locator: { account: alice, fsid: '123', path: '/项目', directory: true } }, {})).text, /可浏览目录项/)
})

test('resolve ignores foreign references without contacting Drive; explicit path navigation and listing cursors', async () => {
  const f = fixture(async (_, command, args, options) => {
    assert.equal(command, 'ls')
    assert.ok(args[0] === undefined || args[0].startsWith('/apps/bdpan/'), `CLI path ${args[0]} left the application directory`)
    if (args[0] === '/apps/bdpan/项目') return { data: [image] }
    const list = [md, folder].slice(Number(options.start), Number(options.start) + Number(options.limit))
    return { data: { list, has_more: list[0] === md && list.length === 1 } }
  })
  for (const text of ['report', './a', '/apps/bdpan/a', 'C:\\docs', 'https://pan.baidu.com/s/a']) {
    assert.equal(await f.ops.resolve({ text }, {}), undefined)
  }
  await assert.rejects(f.ops.resolve({ text: 'bdpan:/a/../x' }, {}))
  assert.equal(f.checks, 0)
  const first = await f.ops.list({ limit: 1 }, {})
  const hit = first.items[0]
  assert.deepEqual(hit.locator, { account: alice, path: '/笔记.md', directory: false, fsid })
  assert.equal(JSON.stringify(first).includes('sensitive'), false)
  assert.deepEqual(await f.ops.resolve({ text: 'bdpan:/笔记.md' }, {}), hit)
  const second = await f.ops.list({ limit: 1, cursor: first.nextCursor }, {})
  assert.equal(second.nextCursor, undefined)
  assert.equal(second.items[0].locator.fsid, '123')
  assert.equal(f.calls[2][3].start, 1)
  const scoped = await f.ops.list({ scope: { locator: second.items[0].locator } }, {})
  assert.deepEqual(await f.ops.search({ query: 'bdpan:/项目/' }, {}), scoped)
  assert.deepEqual((await f.ops.search({ query: 'bdpan:/项目/图.png' }, {})).items, scoped.items)
  assert.match((await f.ops.read(second.items[0], {})).text, /bdpan:\/项目\/图.png/)
  assert.match((await f.ops.read(scoped.items[0], {})).text, /700 B/)
  assert.equal(f.calls.every(c => c[1] === 'ls'), true)
  f.switch()
  await assert.rejects(f.ops.list({ limit: 1, cursor: first.nextCursor }, {}))
})

test('search pages by name, explicit bounded SVIP full-text search deduplicates and drops raw fragments', async () => {
  const f = fixture(async (_, command) => command === 'search-content'
    ? { data: { hits: [{ file: md, snippet: 'secret' }, { file: md }] } }
    : { files: [md], has_more: true })
  for (const query of ['/etc/passwd', 'D:\\file', '--config-path', 'bdpan:content:', 'https://example.org']) {
    assert.deepEqual(await f.ops.search({ query }, {}), { items: [] })
  }
  assert.equal(f.checks, 0)
  const first = await f.ops.search({ query: '笔记', limit: 100 }, {})
  await f.ops.search({ query: '笔记', limit: 100, cursor: first.nextCursor }, {})
  assert.deepEqual(f.calls[1].slice(1, 4), ['search', ['笔记'], { page: 2, 'page-size': 50 }])
  await assert.rejects(f.ops.search({ query: '其他', cursor: first.nextCursor }, {}))
  const content = await f.ops.search({ query: 'bdpan:content:正文', limit: 5 }, {})
  assert.deepEqual(f.calls[2].slice(1, 4), ['search-content', ['正文'], { 'page-size': 5 }])
  assert.deepEqual(content, { items: first.items, limited: true })
})

test('read-only identity, account mismatches, stale metadata, malformed responses and safe failures', async () => {
  const f = fixture(async () => ({ list: [{ ...folder, fsid: '555' }] }))
  const { descriptor, types, operations: ops } = f.registration
  assert.equal(descriptor.capabilities.portable, false)
  assert.equal(types.every((t: any) => t.capabilities.read && !t.capabilities.edit), true)
  assert.equal(ops.saveEdit, undefined)
  const locator = { account: alice, fsid: '123', directory: true, path: '/项目' }
  const ref = { locator, typeId: types[1].typeId }
  assert.deepEqual(ops.normalizeLocator({ ...locator, token: 'secret' }), locator)
  assert.equal(ops.locatorKey(locator), ops.locatorKey({ ...locator, path: '/新目录' }))
  assert.notEqual(ops.locatorKey(locator), ops.locatorKey({ ...locator, account: bob }))
  for (const bad of [Number(fsid), '0', '-1', '--uid', '1e3']) assert.throws(() => ops.normalizeLocator({ ...locator, fsid: bad }))
  await assert.rejects(ops.read(ref, {}), { code: 'ENOENT' })
  f.switch()
  await assert.rejects(ops.read(ref, {}), { code: 'EACCES' })
  await assert.rejects(ops.resolve({ locator, explicit: true }, {}), { code: 'EACCES' })
  assert.equal(f.calls.length, 1)
  for (const bad of [async () => ({}), async () => { throw new Error('secret') }]) {
    await assert.rejects(fixture(bad).ops.list({}, {}), e => !String(e).includes('secret'))
  }
})

const doc = (ext: string) => ({ typeId: `${sourceId}.file`, locator: { account: alice, path: `/文档.${ext}`, fsid, directory: false } })

test('sync Unicode text pages and async Office/PDF task results never leak signed URLs', async () => {
  const content = '字'.repeat(30000)
  const sync = fixture(async () => ({ data: { results: [{ fsid, content }] } }))
  const first = await sync.ops.read(doc('md'), {})
  const next = await sync.ops.read({ ...doc('md'), offset: first.nextOffset }, {})
  assert.equal(first.format, 'text/markdown')
  assert.equal(first.revision, next.revision)
  assert.equal(first.text + next.text, content)
  assert.equal(next.nextOffset, undefined)
  await assert.rejects(sync.ops.read({ ...doc('txt'), offset: 1 }, {}))
  const queue = [{ taskid: 'task-1' }, { status: 'running' }, { status: 'partial', files: [{ fsid, content: '第一页', truncated: true }] }]
  const task = fixture(async () => ({ data: queue.shift() }))
  const preview = await task.ops.read(doc('pdf'), {})
  assert.equal(preview.text, '第一页')
  assert.equal(preview.limited, true)
  assert.deepEqual(task.calls.map(c => c.slice(1, 3)), [['get-content', [fsid]], ['get-content-result', ['task-1']], ['get-content-result', ['task-1']]])
  for (const bad of [{ taskid: '--uid' }, { status: 'failed' }, { content: '', url: 'https://secret' }, { fsid: 99, content: 'secret' }]) {
    const f = fixture(async () => bad)
    await assert.rejects(f.ops.read(doc('xlsx'), {}), e => !String(e).includes('secret'))
    assert.equal(f.calls.length, 1)
  }
})

test('abort, hot unload and re-enable cancel in-flight CLI reads without retaining results', async () => {
  for (const unload of [false, true]) {
    const started = Promise.withResolvers<void>()
    const f = fixture(async (_, _cmd, _args, _opt, signal) => new Promise((_, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
      started.resolve()
    }))
    const controller = new AbortController()
    const op = f.ops.read(doc('docx'), { signal: controller.signal })
    await started.promise
    if (unload) f.stop(); else controller.abort()
    await assert.rejects(op, { name: 'AbortError' })
    assert.equal(f.calls[0][4]?.aborted, true)
    if (unload) { assert.equal(f.registration, undefined); f.mount(); assert.ok(f.registration) }
  }
})

test('bdpan 3.9.0 task envelopes: nested data, per-file failures with Baidu reasons, no link leak', async () => {
  const taskId = '32284b8c-b11b-45d1-bfc2-629b597ff1cc'
  const created = { code: 0, data: [{ fs_id: fsid, task_id: taskId, return_url: 'https://secret' }], error: '' }
  const report = (status: string, file: Record<string, unknown>) =>
    ({ code: 1, data: { task_id: taskId, status, files: [{ fs_id: fsid, return_url: 'https://secret', ...file }] }, error: '1/1 个文件读取失败' })
  const quota = report('failed', { error: '当日读取页数已达上限 200 页（错误码 40108）' })
  const f = fixture(async (_, command) => command === 'get-content' ? created : quota)
  await assert.rejects(f.ops.read(doc('pdf'), {}), (e: any) =>
    /40108/.test(e.message) && e.category === 'rate-limited' && !JSON.stringify(e).includes('secret'))
  assert.deepEqual(f.calls.map(c => c.slice(1, 3)), [['get-content', [fsid]], ['get-content-result', [taskId]]])
  const done = fixture(async (_, command) => command === 'get-content' ? created : report('succeeded', { content: '正文' }))
  assert.equal((await done.ops.read(doc('pdf'), {})).text, '正文')
  // A partial task names the failed file instead of polling the finished task again.
  const partial = fixture(async (_, command) => command === 'get-content' ? created : report('partial', { error: '无权限（错误码 20013）' }))
  await assert.rejects(partial.ops.read(doc('pdf'), {}), (e: any) => /20013/.test(e.message) && e.category === 'permission-denied')
  assert.equal(partial.calls.length, 2)
  // A rejected task creation without a file list surfaces the CLI's reason.
  const rejected = fixture(async () => ({ code: 1, data: null, error: 'baidupan: API error errno=20013' }))
  await assert.rejects(rejected.ops.read(doc('pdf'), {}), (e: any) => /20013/.test(e.message) && e.category === 'permission-denied')
})

// With the Sidebar installed, failures must cross as its own ClueError class.
test('failures are the installed Better Sidebar\'s ClueError', { skip: !process.env.DSH_PROFILE_DIR }, async () => {
  const f = fixture(async () => ({ code: 1, data: null, error: 'x' }), process.env.DSH_PROFILE_DIR)
  await f.ready()
  assert.equal(typeof currentClueError(), 'function')
  // The same resolution the Host half uses: the mounted fork first, the npm original as fallback.
  const { isClueError } = await import(pathToFileURL(resolveClueErrorModule(process.env.DSH_PROFILE_DIR)!).href)
  for (const [answer, category] of [[async () => ({ fs_id: 99, content: 'secret' }), 'not-found'], [async () => { throw new Error('secret') }, 'failed']] as const) {
    const error = await fixture(answer, process.env.DSH_PROFILE_DIR).ops.read(doc('pdf'), {}).catch((e: any) => e)
    assert.equal(isClueError(error), true)
    assert.equal(error.category, category)
    assert.equal(String(error.message).includes('secret'), false)
  }
})

// Explicit opt-in: only import trusted installed packages. All durable writes go
// to a fresh test store; this never connects to the active DSH process or bdpan.
test('installed Cordis and Better Sidebar: browse → pin/pack/bind → token → agent read → unload/reload', {
  skip: process.env.DSH_SIDEBAR_SMOKE !== '1', timeout: 10000,
}, async t => {
  const load = (root: string, id: string) => import(pathToFileURL(createRequire(join(root, 'package.json')).resolve(id)).href)
  const { Context } = await load(process.env.DSH_INSTALL_DIR!, '@deepseek-ai/cordis')
  const { createCluesService, parseReaderReference, readClueReference } = await import(pathToFileURL(resolveClueErrorModule(process.env.DSH_PROFILE_DIR)!).href)
  const root = await mkdtemp(join(tmpdir(), 'dsh-bdpan-clue-test-'))
  const ctx = new Context()
  const clues = createCluesService({ root })
  t.after(async () => {
    await ctx.fiber.dispose()
    clues.dispose()
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))
    assert.ok(basename(root).startsWith('dsh-bdpan-clue-test-'))
    await rm(root, { recursive: true, force: true })
  })
  const f = fixture(async (_, command) => command === 'get-content' ? { content: '实时内容', fsid } : { list: [md] })
  const plugin = await ctx.plugin((scope: any) => mountClues(scope, f.drive))
  assert.equal(clues.getSources().length, 0)
  const provide = () => ctx.plugin((scope: any) => { scope.provide('betterSidebarClues', clues) })
  const provider = await provide()
  const workspaceId = 'example'
  const [hit] = (await clues.list({ workspaceId, sourceId })).items
  assert.equal((await clues.search({ workspaceId, sourceId, query: '笔记' })).items[0].locator.fsid, fsid)
  assert.equal((await clues.read({ workspaceId, ...hit })).format, 'text/markdown')
  const clueId = (await clues.ensure({ workspaceId, ...hit })).clue.id
  assert.equal((await clues.ensure({ workspaceId, ...hit })).clue.id, clueId)
  assert.equal((await clues.addPin({ workspaceId, clueId })).pins.length, 1)
  const { pack } = await clues.createPack({ workspaceId, name: '资料', members: [clueId] })
  assert.equal((await clues.addBinding({ workspaceId, target: { kind: 'pack', packId: pack.id } })).bindings.length, 1)
  const read = (reference: string) => readClueReference({ workspaceId, token: parseReaderReference(reference) },
    { clues, sessionId: 'other-session', registry: { get: () => ({ id: workspaceId }) } })
  const token = `[[dsh-clue:${clueId}]]`
  assert.equal((await read(`[[dsh-cluepack:${pack.id}]]`)).members[0].clueId, clueId)
  assert.equal((await read(token)).text, '实时内容')
  await assert.rejects(clues.loadEdit({ workspaceId, clueId }), { category: 'unsupported' })
  await provider.dispose()
  assert.equal((await read(token)).status, 'error')
  await provide()
  assert.equal((await read(token)).text, '实时内容')
  f.switch()
  assert.equal((await read(token)).error.category, 'permission-denied')
  const bobHit = (await clues.list({ workspaceId, sourceId })).items[0]
  assert.notEqual((await clues.ensure({ workspaceId, ...bobHit })).clue.id, clueId)
  await plugin.dispose()
  assert.equal(clues.getSources().length, 0)
  assert.equal((await clues.listClues(workspaceId)).clues.length, 2)
})
