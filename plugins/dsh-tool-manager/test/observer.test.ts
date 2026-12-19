import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { CORDIS_ORIGINAL, ToolsOwnershipObserver, type ToolDefinitionLike } from '../src/host/observer.ts'

test('ToolsOwnershipObserver unwraps Cordis proxy, observes register & include, and restores cleanly on dispose', () => {
  const registered = new Map<string, ToolDefinitionLike>()
  const included: Array<{ getAll(): readonly ToolDefinitionLike[] }> = []

  class FakeToolsService {
    ctx: any = { fiber: { id: 'root' } }
    register(this: any, tool: ToolDefinitionLike): () => void {
      registered.set(tool.name, tool)
      return () => {
        registered.delete(tool.name)
      }
    }
    include(this: any, reg: { getAll(): readonly ToolDefinitionLike[] }): () => void {
      included.push(reg)
      return () => {
        const idx = included.indexOf(reg)
        if (idx >= 0) included.splice(idx, 1)
      }
    }
  }

  const rawTools = new FakeToolsService()
  // Simulate Cordis traceable proxy exposing Symbol.for('cordis.original') and shadowing `this.ctx`
  const makeProxyForCaller = (callerCtx: any) => new Proxy(rawTools, {
    get(target, prop) {
      if (prop === CORDIS_ORIGINAL) return target
      const val = (target as any)[prop]
      if (typeof val === 'function') {
        return (...args: any[]) => val.apply({ ctx: callerCtx }, args)
      }
      return val
    },
  })

  const changes: string[] = []
  const observer = new ToolsOwnershipObserver({
    tools: makeProxyForCaller({ fiber: { entry: { id: 'dsh-tool-manager', options: { name: 'dsh-tool-manager' } } } }),
    selfEntryId: 'dsh-tool-manager',
    locateOwner: (callerCtx) => {
      const id = callerCtx?.fiber?.entry?.id
      const name = callerCtx?.fiber?.entry?.options?.name
      return id ? { entryId: id, moduleName: name ?? id } : undefined
    },
    onOwnershipChanged: (entryId) => changes.push(entryId),
  })

  const disposeObserver = observer.install()

  // Simulate Gmail plugin registering tools via its shadowed proxy
  const gmailCleanupFns: Array<() => void> = []
  const gmailCtx = {
    fiber: { entry: { id: 'dsh-gmail', options: { name: 'dsh-gmail' } } },
    effect(cb: () => (() => void) | void) {
      const cleanup = cb()
      if (typeof cleanup === 'function') gmailCleanupFns.push(cleanup)
    },
  }
  const gmailToolsProxy = makeProxyForCaller(gmailCtx)
  const disposeSearch = gmailToolsProxy.register({
    name: 'gmail_search',
    description: 'Search Gmail messages\nSecond line details',
  })
  const disposeSend = gmailToolsProxy.register({
    name: 'gmail_send_message',
    description: 'Send email',
  })

  // Simulate another plugin calling include()
  const mcpCtx = {
    fiber: { entry: { id: 'my-mcp', options: { name: 'my-mcp' } } },
  }
  const mcpToolsProxy = makeProxyForCaller(mcpCtx)
  const disposeInclude = mcpToolsProxy.include({
    getAll: () => [{ name: 'mcp_query', description: 'Run MCP query' }],
  })

  // Self tools & protected tools must be ignored
  const selfProxy = makeProxyForCaller({
    fiber: { entry: { id: 'dsh-tool-manager', options: { name: 'dsh-tool-manager' } } },
  })
  selfProxy.register({ name: 'tool_manager_search', description: 'Search' })

  assert.equal(observer.hasObserved('dsh-gmail'), true)
  const gmailSnap = observer.getLiveSnapshot('dsh-gmail')
  assert.deepEqual(gmailSnap.toolNames, ['gmail_search', 'gmail_send_message'])
  assert.equal(gmailSnap.toolSummaries.gmail_search, 'Search Gmail messages')

  const mcpSnap = observer.getLiveSnapshot('my-mcp')
  assert.deepEqual(mcpSnap.toolNames, ['mcp_query'])
  assert.equal(mcpSnap.toolSummaries.mcp_query, 'Run MCP query')

  assert.equal(observer.hasObserved('dsh-tool-manager'), false)
  assert.ok(changes.includes('dsh-gmail'))

  // Disposing a registered tool removes it from live snapshot
  disposeSend()
  assert.deepEqual(observer.getLiveSnapshot('dsh-gmail').toolNames, ['gmail_search'])

  disposeSearch()
  disposeInclude()
  assert.deepEqual(observer.getLiveSnapshot('dsh-gmail').toolNames, [])
  assert.deepEqual(observer.getLiveSnapshot('my-mcp').toolNames, [])

  // Disposing observer restores rawTools own properties completely (zero residue)
  disposeObserver()
  assert.equal(Object.prototype.hasOwnProperty.call(rawTools, 'register'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(rawTools, 'include'), false)
})

test('installed DSH ToolsService reports register/include evidence and removes it on fiber disposal', {
  skip: !process.env.DSH_INSTALL_DIR,
}, async () => {
  const resolve = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`).resolve
  const { Context } = await import(resolve('@deepseek-ai/cordis'))
  const { Loader } = await import(resolve('@deepseek-ai/cordis-plugin-loader'))
  const { ToolsService } = await import(resolve('@deepseek-ai/dsh-tools'))
  const root = new Context()
  try {
    root.provide('systemPrompt', { tools() {} })
    await root.plugin(ToolsService)
    const observer = new ToolsOwnershipObserver({
      tools: root.get('tools'),
      locateOwner: ctx => ({ entryId: Loader.prototype.locate(ctx.fiber), moduleName: 'demo' }),
      onOwnershipChanged() {},
    })
    const release = observer.install()
    const def = (name: string) => ({
      name, description: 'demo', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}),
    })
    const client = root.plugin(Object.assign((ctx: any) => {
      ctx.fiber.entry = { id: 'demo-1' }
      ctx.tools.register(def('a'))
      const b = def('b')
      ctx.tools.include({ getAll: () => [b], get: (name: string) => name === 'b' ? b : undefined })
    }, { inject: ['tools'] }))
    await client
    assert.deepEqual(observer.snapshotOwnership().byEntry.get('demo-1')?.toolNames, ['a', 'b'])
    await client.dispose()
    assert.equal(observer.snapshotOwnership().names.size, 0)
    release()
  } finally {
    await root.fiber.dispose()
  }
})
