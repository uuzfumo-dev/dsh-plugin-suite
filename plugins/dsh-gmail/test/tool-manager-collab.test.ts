import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { apply } from '../src/index.ts'

test('dsh-gmail runs cleanly when toolManager is absent (zero hard dependency)', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-gmail-nocollab-'))
  const cleanups: Array<() => void> = []
  const registeredTools: string[] = []
  try {
    apply({
      tools: {
        register(tool: any) {
          registeredTools.push(tool.name)
          return () => {}
        },
      },
      effect(cb: () => (() => void) | void) {
        const d = cb()
        if (typeof d === 'function') cleanups.push(d)
      },
      inject(_deps: readonly string[], _cb: (scope: any) => void) {
        // Simulates profile without toolManager or webServer
      },
    } as any, { dataDir })

    assert.equal(registeredTools.length, 22)
  } finally {
    while (cleanups.length > 0) cleanups.pop()?.()
    await fs.rm(dataDir, { recursive: true, force: true })
  }
})

test('dsh-gmail registers V1 collaborative contribution when toolManager is present', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-gmail-collab-'))
  const cleanups: Array<() => void> = []
  let capturedContribution: any = null
  let disposed = 0
  try {
    apply({
      tools: {
        register() {
          return () => {}
        },
      },
      effect(cb: () => (() => void) | void) {
        const d = cb()
        if (typeof d === 'function') cleanups.push(d)
      },
      inject(deps: readonly string[], cb: (scope: any) => void) {
        if (deps.includes('toolManager')) {
          cb({
            effect(fn: () => (() => void) | void) {
              const d = fn()
              if (typeof d === 'function') cleanups.push(d)
            },
            toolManager: {
              protocolVersion: 1,
              capabilities: ['metadata', 'toolHints', 'syncTextMatcher', 'registrationResult'],
              tryRegisterContribution(contribution: any) {
                capturedContribution = contribution
                return { ok: true, entryId: 'include:dsh-gmail', dispose: () => { disposed++ } }
              },
            },
          })
        }
      },
    } as any, { dataDir })

    assert.ok(capturedContribution)
    assert.equal(capturedContribution.protocolVersion, 1)
    assert.equal('pluginId' in capturedContribution, false)
    assert.equal(capturedContribution.displayName, 'Gmail')
    assert.ok(capturedContribution.aliases.includes('gmail'))
    assert.ok(capturedContribution.aliases.includes('邮箱'))
    assert.equal(capturedContribution.toolNames.length, 22)
    assert.ok(capturedContribution.toolNames.includes('gmail_search'))
    assert.ok(capturedContribution.toolNames.includes('gmail_send'))

    assert.equal(
      capturedContribution.matchMessage({ text: '[gmail:alice@gmail.com msg:m1 thread:t1 | Hello] 总结这封邮件' }),
      true,
    )
    assert.equal(
      capturedContribution.matchMessage({ text: '[gmail:alice@gmail.com thread:t1 count:3 | Project] 查看会话' }),
      true,
    )
    assert.equal(
      capturedContribution.matchMessage({ text: '[gmail:alice@gmail.com msg:m1 thread:t1 att:a1 | report.pdf | Q4] 查看附件' }),
      true,
    )
    assert.equal(
      capturedContribution.matchMessage({ text: '联系我 alice@gmail.com' }),
      false,
    )
    assert.equal(
      capturedContribution.matchMessage({ text: '@Gmail 查邮件' }),
      false,
    )
    assert.equal(
      capturedContribution.matchMessage({ text: null as any }),
      false,
    )
  } finally {
    while (cleanups.length > 0) cleanups.pop()?.()
    await fs.rm(dataDir, { recursive: true, force: true })
  }
  assert.equal(disposed, 1)
})

test('dsh-gmail skips incompatible toolManager versions and isolates declines or throws', async () => {
  const warnings: string[] = []
  const cases = [
    { protocolVersion: 2, capabilities: ['syncTextMatcher', 'registrationResult'], tryRegisterContribution: () => assert.fail('must skip v2') },
    { protocolVersion: 1, capabilities: ['metadata'], tryRegisterContribution: () => assert.fail('must skip missing syncTextMatcher') },
    { protocolVersion: 1, capabilities: ['syncTextMatcher'], tryRegisterContribution: () => assert.fail('must skip missing registrationResult') },
    { registerContribution: () => assert.fail('must not downgrade to legacy API') },
    {
      protocolVersion: 1,
      capabilities: ['syncTextMatcher', 'registrationResult'],
      tryRegisterContribution: () => ({ ok: false, code: 'unknown-caller' }),
    },
    {
      protocolVersion: 1,
      capabilities: ['syncTextMatcher', 'registrationResult'],
      tryRegisterContribution: () => { throw new Error('broken registry') },
    },
  ]

  for (const manager of cases) {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-gmail-collab-bad-'))
    const cleanups: Array<() => void> = []
    const registeredTools: string[] = []
    try {
      apply({
        tools: {
          register(tool: any) {
            registeredTools.push(tool.name)
            return () => {}
          },
        },
        effect(cb: () => (() => void) | void) {
          const d = cb()
          if (typeof d === 'function') cleanups.push(d)
        },
        inject(deps: readonly string[], cb: (scope: any) => void) {
          if (deps.includes('toolManager')) {
            cb({
              logger: () => ({ warn: (msg: string) => warnings.push(msg) }),
              toolManager: manager,
            })
          }
        },
      } as any, { dataDir })
      assert.equal(registeredTools.length, 22)
    } finally {
      while (cleanups.length > 0) cleanups.pop()?.()
      await fs.rm(dataDir, { recursive: true, force: true })
    }
  }

  assert.equal(warnings.length, 2)
  assert.match(warnings[0]!, /unknown-caller/)
  assert.match(warnings[1]!, /unavailable/)
})
