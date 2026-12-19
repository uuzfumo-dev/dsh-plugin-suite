import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createSelfMaintainedStore, type StorageLike } from '../src/store.ts'
import { STORAGE_KEY } from '../src/shared.ts'

function createMemoryStorage(initial?: Record<string, string>): StorageLike {
  const map = new Map<string, string>(Object.entries(initial ?? {}))
  return {
    getItem(key: string) { return map.get(key) ?? null },
    setItem(key: string, value: string) { map.set(key, value) },
  }
}

describe('createSelfMaintainedStore', () => {
  it('hydrates from localStorage, syncs with Host, and supports optimistic two-way moves', async () => {
    const storage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify({ version: 1, packages: ['dsh-bdpan'] }),
    })

    const calls: Array<{ action: string; packageName?: string; target?: string; packages?: string[] }> = []
    let hostPackages = ['dsh-bdpan', 'dsh-streaming-latex']

    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        action: string
        packageName?: string
        target?: string
        packages?: string[]
      }
      calls.push(body)
      if (body.action === 'move' && body.packageName) {
        if (body.target === 'self-maintained') {
          if (!hostPackages.includes(body.packageName)) hostPackages = [...hostPackages, body.packageName]
        } else {
          hostPackages = hostPackages.filter(p => p !== body.packageName)
        }
      } else if (body.action === 'set' && Array.isArray(body.packages)) {
        hostPackages = [...body.packages]
      }
      return new Response(
        JSON.stringify({ packages: hostPackages, initialized: true, updatedAt: Date.now() }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const store = createSelfMaintainedStore({ fetchImpl, storage, win: null })
    // Immediately hydrated from localStorage before Host settles.
    assert.equal(store.has('dsh-bdpan'), true)
    assert.equal(store.has('dsh-streaming-latex'), false)

    // Wait for initial Host list sync.
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(store.has('dsh-streaming-latex'), true)
    assert.equal(calls[0]?.action, 'list')

    let notified = 0
    const unsub = store.subscribe(() => { notified += 1 })

    // Move back to installed optimistically.
    store.move('dsh-bdpan', 'installed')
    assert.equal(store.has('dsh-bdpan'), false)
    assert.equal(notified, 1)

    // Move another into self-maintained.
    store.move('dsh-whale-widget', 'self-maintained')
    assert.equal(store.has('dsh-whale-widget'), true)
    assert.equal(notified, 2)

    await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual([...store.getSnapshot()], ['dsh-streaming-latex', 'dsh-whale-widget'])

    unsub()
    store.dispose()
  })

  it('seeds uninitialized Host storage from localStorage cache', async () => {
    const storage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify({ version: 1, packages: ['dsh-bdpan'] }),
    })
    let seededPackages: string[] | null = null
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { action: string; packages?: string[] }
      if (body.action === 'list') {
        return new Response(JSON.stringify({ packages: [], initialized: false, updatedAt: 0 }), { status: 200 })
      }
      if (body.action === 'set') {
        seededPackages = body.packages ?? []
        return new Response(JSON.stringify({ packages: seededPackages, initialized: true, updatedAt: Date.now() }), { status: 200 })
      }
      return new Response('{}', { status: 400 })
    }

    const store = createSelfMaintainedStore({ fetchImpl, storage, win: null })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual(seededPackages, ['dsh-bdpan'])
    assert.equal(store.has('dsh-bdpan'), true)
    store.dispose()
  })
})
