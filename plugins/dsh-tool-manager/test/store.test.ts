import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { ToolManagerStore } from '../src/host/store.ts'

async function makeTempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tm-store-'))
}

test('ToolManagerStore persists config, index cache, and session activations across restarts', async () => {
  const dir = await makeTempDir()
  try {
    const store1 = new ToolManagerStore(dir)
    assert.equal(store1.getSubagentInheritParentActivations(), false)

    await store1.setSubagentInheritParentActivations(true)
    await store1.updatePluginConfig('dsh-gmail', {
      managed: true,
      aliases: ['Gmail', '邮箱', 'Gmail'],
      manualTools: ['gmail_search', 'run_code', 'tool_manager_search', 'gmail_send_message'],
    })
    await store1.setIndexCacheEntry({
      pluginId: 'dsh-gmail',
      moduleName: 'dsh-gmail',
      toolNames: ['gmail_search', 'gmail_get_message', 'run_code'],
      toolSummaries: { gmail_search: 'Search Gmail messages' },
      source: 'probe',
    }, true)
    assert.equal(store1.addSessionActivatedPlugin('sess-1', 'dsh-gmail'), true)
    assert.equal(store1.addSessionActivatedPlugin('sess-1', 'dsh-gmail'), false)
    await store1.flush()

    // Reload fresh store from disk
    const store2 = new ToolManagerStore(dir)
    assert.equal(store2.getSubagentInheritParentActivations(), true)
    const cfg = store2.getPluginConfig('dsh-gmail')
    assert.equal(cfg.managed, true)
    assert.deepEqual(cfg.aliases, ['Gmail', '邮箱'])
    // Reserved tools stripped cleanly
    assert.deepEqual(cfg.manualTools, ['gmail_search', 'gmail_send_message'])

    const cached = store2.getIndexCacheEntry('dsh-gmail')
    assert.ok(cached)
    assert.deepEqual(cached.toolNames, ['gmail_search', 'gmail_get_message'])
    assert.equal(cached.toolSummaries.gmail_search, 'Search Gmail messages')
    assert.deepEqual(store2.getSessionActivatedPlugins('sess-1'), ['dsh-gmail'])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('ToolManagerStore recovers cleanly from corrupted JSON files without crashing', async () => {
  const dir = await makeTempDir()
  try {
    await fs.writeFile(path.join(dir, 'config.json'), '{not valid json', 'utf8')
    await fs.writeFile(path.join(dir, 'index-cache.json'), '[]', 'utf8')
    await fs.writeFile(path.join(dir, 'sessions.json'), 'broken', 'utf8')

    const warnings: string[] = []
    const store = new ToolManagerStore(dir, msg => warnings.push(msg))
    assert.equal(store.getSubagentInheritParentActivations(), false)
    assert.deepEqual(store.getManagedPluginIds(), [])
    assert.deepEqual(store.getSessionActivatedPlugins('any'), [])
    assert.ok(warnings.length >= 2)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
