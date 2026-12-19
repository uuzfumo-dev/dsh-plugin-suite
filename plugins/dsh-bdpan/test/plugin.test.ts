import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/index.ts'

test('plugin entry registers both tools, keeps the web route optional and disposes cleanly', () => {
  const tools = new Map<string, any>()
  const routes: any[] = []
  const cleanups: (() => void)[] = []
  const injects: string[][] = []
  let webRegistered = 0
  function effect(fn: () => unknown) {
    const dispose = fn()
    if (typeof dispose === 'function') cleanups.push(dispose as () => void)
    return dispose
  }
  const ctx = {
    effect,
    tools: {
      register(tool: any) {
        assert.equal(tools.has(tool.name), false)
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    fiber: { entry: { id: 'dsh-bdpan' } },
    get() { return undefined },
    inject(deps: string[], callback: (scope: any) => void) {
      injects.push(deps)
      if (deps.includes('webServer')) {
        callback({
          effect,
          webServer: {
            register(route: any) {
              webRegistered++
              routes.push(route)
              return () => { routes.splice(routes.indexOf(route), 1) }
            },
          },
        })
      }
      // betterSidebarClues is optional and intentionally absent here.
    },
  }
  apply(ctx, {})
  assert.deepEqual([...tools.keys()].sort(), ['bdpan', 'bdpan_help'])
  assert.equal(tools.get('bdpan').host, 'independent')
  assert.equal(tools.get('bdpan_help').host, 'independent')
  assert.equal(tools.get('bdpan').parameters.additionalProperties, false)
  assert.deepEqual(tools.get('bdpan').output.render({}, { ok: true }), [{ type: 'text', text: '{"ok":true}' }])
  assert.equal(webRegistered, 1)
  assert.equal(routes[0].path, '/api/dsh-bdpan')
  assert.equal(routes[0].auth, 'required')
  assert.deepEqual(injects.find(deps => deps.includes('betterSidebarClues')), ['betterSidebarClues'])
  assert.ok(injects.some(deps => deps.includes('webServer')))

  for (const dispose of cleanups.reverse()) dispose()
  assert.equal(tools.size, 0)
  assert.equal(routes.length, 0)
})

test('plugin can load its tools without a Web carrier', () => {
  const tools = new Map<string, any>()
  const injects: string[][] = []
  const cleanups: (() => void)[] = []
  const ctx = {
    effect(fn: () => unknown) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose as () => void)
      return dispose
    },
    tools: { register(tool: any) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    fiber: { entry: { id: 'dsh-bdpan' } },
    get() { return undefined },
    inject(deps: string[]) { injects.push(deps) },
  }
  apply(ctx, {})
  assert.deepEqual([...tools.keys()].sort(), ['bdpan', 'bdpan_help'])
  assert.ok(injects.some(deps => deps.includes('webServer')))
  for (const dispose of cleanups.reverse()) dispose()
  assert.equal(tools.size, 0)
})
