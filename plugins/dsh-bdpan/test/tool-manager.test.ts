import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/index.ts'
import { sourceId } from '../src/clues-shared.ts'
import { hasBdpanRef, mountToolManager } from '../src/tool-manager.ts'

test('hasBdpanRef matches canonical bdpan:/ references and rejects lookalikes or plain text', () => {
  for (const text of [
    'bdpan:/',
    'bdpan:/笔记.md',
    'bdpan:/项目/',
    '帮我读 bdpan:/项目/报告.pdf',
    '帮我读bdpan:/项目/报告.pdf',
    '看看(bdpan:/项目/)和「bdpan:/笔记.md」',
    '对比 `bdpan:/a.txt` 和 `bdpan:/b.txt`',
    'bdpan:/项目/我的 报告 (1).pdf',
    '第一行\n第二行 bdpan:/目录/文件.docx',
  ]) {
    assert.equal(hasBdpanRef(text), true, `expected match for: ${text}`)
  }

  for (const text of [
    '',
    'bdpan',
    '@bdpan 查文件',
    '百度网盘 帮我找报告',
    'bdpan:content:预算',
    'bdpan://example.com/file',
    'mybdpan:/file',
    'not-bdpan:/file',
    'foo.bdpan:/file',
    'foo:bdpan:/file',
    'https://example.com/bdpan:/file',
    '/apps/bdpan/笔记.md',
    'https://pan.baidu.com/s/1abc',
    'bdpan:\\windows\\path',
    'BDPAN:/笔记.md',
    null as any,
  ]) {
    assert.equal(hasBdpanRef(text), false, `expected no match for: ${String(text)}`)
  }
})

test('dsh-bdpan registers V1 collaborative contribution and disposes cleanly', () => {
  const tools = new Map<string, any>()
  const cleanups: (() => void)[] = []
  let captured: any = null
  let disposed = 0
  const effect = (fn: () => unknown) => {
    const d = fn()
    if (typeof d === 'function') cleanups.push(d as () => void)
    return d
  }

  apply({
    effect,
    tools: {
      register(tool: any) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    get() { return undefined },
    inject(deps: string[], cb: (scope: any) => void) {
      if (deps.includes('toolManager')) {
        cb({
          effect,
          toolManager: {
            protocolVersion: 1,
            capabilities: ['metadata', 'toolHints', 'syncTextMatcher', 'registrationResult'],
            tryRegisterContribution(contribution: any) {
              captured = contribution
              return { ok: true, entryId: 'include:dsh-bdpan', dispose: () => { disposed++ } }
            },
          },
        })
      }
    },
  }, {})

  assert.deepEqual([...tools.keys()].sort(), ['bdpan', 'bdpan_help'])
  assert.ok(captured)
  assert.equal(captured.protocolVersion, 1)
  assert.equal('pluginId' in captured, false)
  assert.equal(captured.displayName, '百度网盘')
  assert.ok(captured.aliases.includes('bdpan'))
  assert.ok(captured.aliases.includes('百度网盘'))
  assert.deepEqual(captured.toolNames, ['bdpan_help', 'bdpan'])
  assert.equal(captured.matchMessage({ text: '总结 bdpan:/项目/报告.pdf' }), true)
  assert.equal(captured.matchMessage({ text: '[[dsh-clue:clue-from-other-source]]' }), false)
  assert.equal(captured.matchMessage({ text: '@bdpan 查文件' }), false)

  while (cleanups.length > 0) cleanups.pop()?.()
  assert.equal(disposed, 1)
  assert.equal(tools.size, 0)
})

test('dsh-bdpan delegates clue token matching to optional betterSidebarClues sync lookup and isolates errors/unload', () => {
  const clueCleanups: (() => void)[] = []
  const tmCleanups: (() => void)[] = []
  let captured: any = null
  let shouldThrow = false
  const owned = new Set(['[[dsh-clue:bdpan-1]]', '[[dsh-cluepack:pack-1]]', '[[dsh-clue-snapshot:snap-1]]'])
  const effectTo = (bucket: (() => void)[]) => (fn: () => unknown) => {
    const d = fn()
    if (typeof d === 'function') bucket.push(d as () => void)
    return d
  }

  mountToolManager({
    inject(deps: string[], cb: (scope: any) => void) {
      if (deps.includes('betterSidebarClues')) {
        cb({
          effect: effectTo(clueCleanups),
          betterSidebarClues: {
            matchesSourceReference(id: string, text: string) {
              assert.equal(id, sourceId)
              if (shouldThrow) throw new Error('boom')
              return [...owned].some(tok => text.includes(tok))
            },
          },
        })
      }
      if (deps.includes('toolManager')) {
        cb({
          effect: effectTo(tmCleanups),
          toolManager: {
            protocolVersion: 1,
            capabilities: ['metadata', 'toolHints', 'syncTextMatcher', 'registrationResult'],
            tryRegisterContribution(contribution: any) {
              captured = contribution
              return { ok: true, entryId: 'include:dsh-bdpan', dispose: () => {} }
            },
          },
        })
      }
    },
  }, ['bdpan_help', 'bdpan'])

  assert.equal(captured.matchMessage({ text: '分析 [[dsh-clue:bdpan-1]]' }), true)
  assert.equal(captured.matchMessage({ text: '分析 [[dsh-cluepack:pack-1]]' }), true)
  assert.equal(captured.matchMessage({ text: '分析 [[dsh-clue-snapshot:snap-1]]' }), true)
  assert.equal(captured.matchMessage({ text: '分析 [[dsh-clue:other-1]]' }), false)

  shouldThrow = true
  assert.equal(captured.matchMessage({ text: '分析 [[dsh-clue:bdpan-1]]' }), false)
  assert.equal(captured.matchMessage({ text: '分析 bdpan:/a.md' }), true)

  shouldThrow = false
  while (clueCleanups.length > 0) clueCleanups.pop()?.()
  assert.equal(captured.matchMessage({ text: '分析 [[dsh-clue:bdpan-1]]' }), false)
  assert.equal(captured.matchMessage({ text: '分析 bdpan:/a.md' }), true)
  while (tmCleanups.length > 0) tmCleanups.pop()?.()
})

test('mountToolManager skips absent/incompatible services and isolates declines or throws', () => {
  mountToolManager({}, ['bdpan_help', 'bdpan'])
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
    mountToolManager({
      inject(deps: string[], cb: (scope: any) => void) {
        if (!deps.includes('toolManager')) return
        assert.deepEqual(deps, ['toolManager'])
        cb({
          logger: () => ({ warn: (msg: string) => warnings.push(msg) }),
          toolManager: manager,
        })
      },
    }, ['bdpan_help', 'bdpan'])
  }

  assert.equal(warnings.length, 2)
  assert.match(warnings[0]!, /unknown-caller/)
  assert.match(warnings[1]!, /unavailable/)
})
