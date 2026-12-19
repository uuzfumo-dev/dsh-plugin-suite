/** Run against the installed DSH runtime and the linked plugin, without a server or real session. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { DSH_INSTALL_DIR, DSH_PROFILE_DIR } = process.env
assert.ok(DSH_INSTALL_DIR && DSH_PROFILE_DIR, 'Run in the target DSH profile shell')
const runtime = createRequire(join(DSH_INSTALL_DIR, 'package.json'))
const profile = createRequire(join(DSH_PROFILE_DIR, 'package.json'))
const load = (name) => import(runtime.resolve(name))
const [{ Context }, connection, { CommandRuntime }, official, addon] = await Promise.all([
  load('@deepseek-ai/cordis'),
  load('@deepseek-ai/dsh-client-connection'),
  load('@deepseek-ai/dsh-commands'),
  load('@deepseek-ai/dsh-session-log-export'),
  import(profile.resolve('dsh-session-md-export')),
])
const [session, ...events] = readFileSync(new URL('./fixture.jsonl', import.meta.url), 'utf8')
  .trim().split('\n').map((line) => JSON.parse(line))
const root = new Context()
const seed = root.plugin({ apply: (ctx) => {
  ctx.provide('sessionQuery', { readSession: async (id) => {
    if (id !== session.id) throw Object.assign(new Error('absent'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
    return { session, events }
  } })
} })
const fibers = [seed]
try {
  await seed
  for (const plugin of [connection, CommandRuntime, official, addon]) {
    const fiber = root.plugin(plugin)
    fibers.push(fiber)
    await fiber
  }
  const host = root.get('connection')
  assert.ok(host)
  const handler = host.createSharedFetchHandler('/api')
  const read = (path, method = 'GET') => {
    const url = new URL(`/api/${path}`, 'http://127.0.0.1')
    url.searchParams.set('sessionId', session.id)
    return handler.fetch(new Request(url, { method }), host.browserPeer)
  }
  const original = await read('session.markdown')
  assert.equal(original.status, 200)
  assert.equal(original.headers.get('content-disposition'), null)
  await original.text()
  const md = await read('session.markdown-dialogue')
  assert.equal(md.status, 200)
  assert.match(md.headers.get('content-disposition'), /attachment;.*filename\*=/)
  const body = await md.text()
  assert.match(body, /帮我把这个会话导出成 Markdown。/u)
  assert.match(body, /越简单越好/u)
  assert.doesNotMatch(body, /INJECTED CONTEXT|TOOL NOISE/u)
  const head = await read('session.markdown-dialogue', 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')

  const lifecycle = []
  const agent = { id: session.id, ctx: root, session: { append: (type, data) => lifecycle.push({ type, data }) } }
  const commands = root.get('commands')
  for (const [line, kind] of [['/md', 'success'], ['/md extra', 'error'], ['/export', 'success']]) {
    const outcome = await commands.execute(agent, line, [], new AbortController().signal)
    assert.equal(outcome?.result.kind, kind, line)
  }
  assert.equal(lifecycle.length, 6)

  await fibers.pop().dispose()
  assert.equal((await read('session.markdown-dialogue')).status, 404)
  assert.equal((await read('session.markdown')).status, 200)
  assert.equal(commands.find(agent, 'md'), undefined)
  console.log('PASS: installed Markdown export and built-in exports coexist; GET, HEAD, /md and unload pass.')
} finally {
  for (const fiber of fibers.reverse()) await fiber.dispose()
}
