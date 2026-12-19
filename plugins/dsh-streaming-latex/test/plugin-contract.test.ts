import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import React from 'react'
import { apply as nodeApply } from '../src/index.ts'
import { reasoningText, localPathMediaUrl, resolveWorkspacePath } from '../src/helpers.ts'

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)))

describe('dsh-streaming-latex plugin contract', () => {
  it('declares valid DSH client manifest and exports', () => {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
    assert.equal(pkg.name, 'dsh-streaming-latex')
    assert.equal(pkg.exports['.'], './dist/index.js')
    assert.equal(pkg.exports['./client'], './dist/client.js')
    assert.equal(pkg.dsh.client.platform, 'web')
    assert.deepEqual(pkg.dsh.client.inject, [
      '@deepseek-ai/dsh-client-ui-renderer',
      '@deepseek-ai/dsh-client-ui-chat',
      '@deepseek-ai/dsh-api-session-controller',
    ])
    assert.equal(typeof nodeApply, 'function')
  })

  it('loads dist/client.js via __ModuleLoader__, requires only approved externals, and registers slots cleanly', () => {
    const bundleCode = readFileSync(join(rootDir, 'dist/client.js'), 'utf8')
    let registered: { id: string; factory: (req: (id: string) => unknown) => any } | null = null

    vm.runInNewContext(bundleCode, {
      window: {
        __ModuleLoader__: {
          load(entry: { id: string; factory: (req: (id: string) => unknown) => any }) {
            registered = entry
          },
        },
      },
      console,
      performance,
      setTimeout,
      clearTimeout,
      document: undefined,
    })

    assert.ok(registered !== null)
    const entry = registered as { id: string; factory: (req: (id: string) => unknown) => any }
    assert.equal(entry.id, 'dsh-streaming-latex')

    const requestedModules: string[] = []
    const fakePrimitives = {
      MarkdownText: React.memo((props: { text: string }) => React.createElement('div', null, props.text)),
      JsonBlock: () => null,
      DisclosureRow: () => null,
      IconThinkOutlineRegular: () => null,
      TextShimmer: () => null,
    }

    const plugin = entry.factory((id: string) => {
      requestedModules.push(id)
      if (id === 'react') return React
      if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return fakePrimitives
      throw new Error(`Unexpected external require: ${id}`)
    })

    assert.deepEqual([...new Set(requestedModules)].sort(), [
      '@deepseek-ai/dsh-client-ui-primitives/client',
      'react',
    ])
    assert.deepEqual([...plugin.inject], ['slots', 'sessions'])

    const registrations: Array<{ slot: string; options: Record<string, unknown>; component: unknown }> = []
    const ctx = {
      effect(fn: () => void | (() => void)) {
        const d = fn()
        return () => { if (typeof d === 'function') d() }
      },
      get() { return undefined },
      sessions: undefined,
      slots: {
        inject(_slot: string, fn: () => () => void) {
          return fn()
        },
        register(options: Record<string, unknown>, component: unknown) {
          registrations.push({ slot: String(options.name), options, component })
          return () => {}
        },
      },
    }

    plugin.apply(ctx)

    assert.equal(registrations.length, 2)
    const reasoning = registrations.find(r => r.slot === 'conversation.chat.reasoning.body')
    const assistant = registrations.find(r => r.slot === 'conversation.chat.node')

    assert.ok(reasoning)
    assert.equal(reasoning.options.priority, 50)
    assert.equal(reasoning.options.locale, 'chat')
    assert.equal('children' in reasoning.options, false)

    assert.ok(assistant)
    assert.equal(assistant.options.key, 'assistant-step')
    assert.equal(assistant.options.priority, -10)
    assert.equal(assistant.options.locale, 'chat')
    assert.equal('children' in assistant.options, false)
    assert.equal(typeof assistant.options.inject, 'function')
  })

  it('helpers strip reasoning signatures and resolve workspace/media paths', () => {
    assert.equal(reasoningText('<signature>abc</signature>\n\nHello $x$'), 'Hello $x$')
    assert.equal(reasoningText('<signature>incomplete'), '')
    assert.equal(reasoningText('Plain reasoning'), 'Plain reasoning')
    assert.equal(resolveWorkspacePath('/repo', './src/a.ts'), '/repo/src/a.ts')
    assert.equal(resolveWorkspacePath('/repo', '/abs/b.ts'), '/abs/b.ts')
    assert.equal(
      localPathMediaUrl('http://localhost:3000/', '/tmp/plot.png'),
      'http://localhost:3000/api/file?path=%2Ftmp%2Fplot.png',
    )
  })
})
