import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ContributionRegistry } from '../src/host/service.ts'
import type { ToolManagerService } from 'dsh-tool-manager/protocol'

function fixture() {
  const warnings: string[] = []
  const registry = new ContributionRegistry({
    locateCaller: ctx => ctx,
    onChange() {},
    warn: line => warnings.push(line),
  })
  const service = registry.createCordisService({ entryId: 'a', moduleName: 'pkg' })
  const matches = (id = 'a', deadline = performance.now() + 100) =>
    registry.matchMessageForPlugin(id, 'private text', deadline)
  return { service, registry, warnings, matches }
}

test('V1 rejects incompatible or forged registrations; legacy disposers remain idempotent', () => {
  const { service, registry, warnings, matches } = fixture()
  assert.equal(service.protocolVersion, 1)
  assert.ok(service.capabilities.includes('syncTextMatcher'))
  assert.equal(Object.isFrozen(service.capabilities), true)
  for (const [value, code] of [
    [{ protocolVersion: 2 }, 'unsupported-version'],
    [{ pluginId: 'other' }, 'identity-mismatch'],
    [{ protocolVersion: 1, pluginId: 'a' }, 'identity-mismatch'],
    [{ matchMessage: 'yes' }, 'invalid-contribution'],
    [{ toolNames: [42] }, 'invalid-contribution'],
  ] as const) {
    assert.deepEqual(service.tryRegisterContribution(value as any), { ok: false, code })
  }
  const missing = registry.createCordisService(undefined)
  assert.deepEqual(missing.tryRegisterContribution({ pluginId: 'a' }), { ok: false, code: 'unknown-caller' })
  service.registerContribution({ pluginId: 'b', matchMessage: () => true })()
  assert.equal(warnings.length, 1)
  assert.equal(matches('b'), false)
  assert.equal(registry.getForPlugin('a').length, 0)
  const dispose = service.registerContribution({ pluginId: 'a', matchMessage: () => true })
  assert.equal(matches(), true)
  dispose()
  dispose()
  assert.equal(matches(), false)
  registry.clear()
  assert.deepEqual(service.tryRegisterContribution({}), { ok: false, code: 'inactive-context' })
})

test('text-only frozen input; bad results, throws and rejected Promises cannot affect the next matcher', async () => {
  const { service, matches, warnings } = fixture()
  for (const matchMessage of [
    () => { throw new Error('private text') },
    () => 'true',
    () => Promise.reject(new Error('private text')),
    () => Promise.resolve(true),
    (input: any) => { input.text = 'corrupt'; return true },
  ]) service.registerContribution({ matchMessage } as any)
  let received: unknown
  const result = service.tryRegisterContribution({ protocolVersion: 1, matchMessage(input) {
    received = input
    return true
  } })
  assert.ok(result.ok)
  assert.equal(result.entryId, 'a')
  assert.equal(matches(), true)
  assert.deepEqual(received, { text: 'private text' })
  assert.ok(Object.isFrozen(received))
  assert.equal(warnings.length, 5)
  assert.ok(!warnings.join('').includes('private text'))
  result.dispose()
  assert.equal(matches(), false)
  await new Promise(resolve => setImmediate(resolve))
})

test('interrupts a CPU loop, skips expired budgets and disables only the faulty matcher', () => {
  const { service, registry, matches, warnings } = fixture()
  let started = 0
  let finished = 0
  service.registerContribution({ matchMessage: () => {
    started++
    const stop = performance.now() + 200
    while (performance.now() < stop) { /* finite guard if interruption regresses */ }
    finished++
    return true
  } })
  assert.equal(registry.matchMessageForPlugin('a', 'text', performance.now() - 1), false)
  assert.equal(started, 0)
  assert.equal(matches(), false)
  // Three strikes disable the loop; later calls never start it again.
  for (let i = 0; i < 4; i++) assert.equal(matches(), false)
  assert.equal(started, 3)
  assert.equal(finished, 0)
  assert.match(warnings.at(-1)!, /disabled/)
  // The healthy matcher runs under the same short V8 timeout, right after the
  // loop was halted; a loaded CI runner can stall the thread past it and get
  // one call interrupted spuriously. Retry with a fresh registration (a
  // spurious timeout strikes that registration only) until the healthy answer
  // is observed: only the faulty matcher must stay disabled.
  let healthy = false
  for (let attempt = 0; attempt < 20 && !healthy; attempt++) {
    const dispose = service.registerContribution({ matchMessage: () => true })
    healthy = matches('a', performance.now() + 5_000)
    dispose()
  }
  assert.equal(healthy, true)
  assert.equal(started, 3)
})

test('installed Cordis: optional injection locates the owning parent and cleans up on unload', {
  skip: !process.env.DSH_INSTALL_DIR,
}, async () => {
  const resolve = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`).resolve
  const { Context } = await import(resolve('@deepseek-ai/cordis'))
  const { Loader } = await import(resolve('@deepseek-ai/cordis-plugin-loader'))
  const root = new Context()
  const registry = new ContributionRegistry({
    locateCaller: ctx => ({ entryId: Loader.prototype.locate(ctx.fiber) }), onChange() {},
  })
  try {
    const client = root.plugin((ctx: any) => {
      ctx.fiber.entry = { id: 'parent' }
      ctx.inject(['toolManager'], (scope: { toolManager: ToolManagerService }) => {
        scope.toolManager.tryRegisterContribution({ protocolVersion: 1, displayName: 'Bound' })
      })
    })
    await client
    assert.equal(registry.getForPlugin('parent').length, 0)
    root.provide('toolManager', registry.createCordisService(root))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(registry.getForPlugin('parent')[0]?.displayName, 'Bound')
    await client.dispose()
    assert.equal(registry.getForPlugin('parent').length, 0)
  } finally {
    await root.fiber.dispose()
  }
})
