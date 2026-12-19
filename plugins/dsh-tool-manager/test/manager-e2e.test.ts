import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { apply, type ToolManagerService } from '../src/index.ts'
import { CORDIS_ORIGINAL } from '../src/host/observer.ts'
import { CORDIS_TRACKER } from '../src/host/service.ts'
import { formatPluginRef } from '../src/shared/ref-format.ts'
import { META_TOOL_ENABLE, META_TOOL_SEARCH, type AgentLike, type UserMessageLike } from '../src/shared/types.ts'
import { createManagedPluginMentionSource } from '../src/client/mention-source.ts'
import { findNextGmailRef } from '../../dsh-gmail/src/shared/ref-format.ts'

/**
 * Lightweight, faithful DSH runtime test harness matching real Cordis + ToolsService +
 * SystemPrompt + AgentLoop `preStep()` timing (`agent/inbox/claimed` -> `ToolStep.capture` -> `systemPrompt.assemble`).
 */
class FakeDshHarness {
  readonly globalTools = new Map<string, any>()
  readonly agentRestrictions = new Map<string, Set<{ deny?: Set<string>; allow?: Set<string> }>>()
  readonly listeners = new Map<string, Set<(...args: any[]) => any>>()
  readonly services = new Map<string, any>()
  readonly promptSections = new Map<string, { name: string; order: number; text: (ctx: any) => string }>()
  readonly loaderEntries = new Map<string, any>()
  readonly pluginMetas = new Map<string, any>()
  readonly agents = new Map<string, AgentLike>()
  readonly httpRoutes = new Map<string, any>()
  readonly pendingInjects: Array<{ deps: readonly string[]; pluginCtx: any; cb: (scope: any) => void }> = []
  readonly rawTools: any

  constructor() {
    const harness = this
    class ToolsImpl {
      ctx: any = null
      register(this: any, tool: any): () => void {
        if (tool.name === 'run_code') throw new Error('run_code reserved')
        harness.globalTools.set(tool.name, tool)
        harness.emit('tools/change')
        return () => {
          if (harness.globalTools.get(tool.name) === tool) {
            harness.globalTools.delete(tool.name)
            harness.emit('tools/change')
          }
        }
      }
      include(this: any, reg: any): () => void {
        for (const def of reg.getAll()) harness.globalTools.set(def.name, def)
        harness.emit('tools/change')
        return () => {
          for (const def of reg.getAll()) harness.globalTools.delete(def.name)
          harness.emit('tools/change')
        }
      }
      get(name: string, agent?: AgentLike): any {
        return this.getAll(agent).find((t: any) => t.name === name)
      }
      getAll(agent?: AgentLike): any[] {
        const all = [...harness.globalTools.values()]
        if (!agent) return all
        const filters = harness.agentRestrictions.get(agent.id)
        if (!filters || filters.size === 0) return all
        return all.filter(tool => {
          for (const f of filters) {
            if (f.deny && f.deny.has(tool.name)) return false
            if (f.allow && !f.allow.has(tool.name)) return false
          }
          return true
        })
      }
    }
    this.rawTools = new ToolsImpl()
    this.services.set('loader', {
      entries: () => this.loaderEntries.values(),
      locate: (fiber: any) => fiber?.entry?.id,
      resolve: (id: string) => {
        const e = this.loaderEntries.get(id)
        if (!e) throw new Error(`Entry not found: ${id}`)
        return e
      },
    })
    this.services.set('pluginPackages', {
      metaOf: (specifier: string) => this.pluginMetas.get(specifier),
    })
    this.services.set('systemPrompt', {
      getSectionOrder: (name: string) => (name === 'MCP_SERVERS' ? 3100 : 2000),
      section: (def: { name: string; order: number; text: (ctx: any) => string }) => {
        this.promptSections.set(def.name, def)
        return () => {
          if (this.promptSections.get(def.name) === def) {
            this.promptSections.delete(def.name)
          }
        }
      },
    })
    this.services.set('webServer', {
      register: (route: any) => {
        this.httpRoutes.set(route.path, route)
        return () => {
          if (this.httpRoutes.get(route.path) === route) {
            this.httpRoutes.delete(route.path)
          }
        }
      },
    })
    this.services.set('agents', {
      list: () => [...this.agents.values()],
    })
  }

  emit(event: string, payload?: any): void {
    const set = this.listeners.get(event)
    if (!set) return
    for (const fn of [...set]) {
      fn(payload)
    }
  }

  private proxyForService(rawService: any, callerCtx: any): any {
    if (!rawService || typeof rawService !== 'object') return rawService
    const tracker = rawService[CORDIS_TRACKER]
    if (!tracker && rawService !== this.rawTools) return rawService
    const propName = tracker?.property ?? 'ctx'
    return new Proxy(rawService, {
      get(target, prop) {
        if (prop === CORDIS_ORIGINAL) return target
        const val = target[prop]
        if (typeof val === 'function') {
          return (...args: any[]) => val.apply(Object.assign(Object.create(target), { [propName]: callerCtx }), args)
        }
        return val
      },
    })
  }

  createPluginContext(entryId: string, moduleName = entryId, opts: {
    disabled?: boolean
    meta?: { title?: string | Record<string, string>; description?: string }
    onReload?: (pluginCtx: any) => void
  } = {}) {
    const cleanups: Array<() => void> = []
    const fiber: any = {
      uid: Math.floor(Math.random() * 100000) + 1,
      state: 2,
      entry: null as any,
      async update(_config?: unknown, _noSave?: boolean) {
        if (!opts.onReload) throw new Error('Reload not supported')
        // Run cleanup then re-apply
        while (cleanups.length > 0) cleanups.pop()?.()
        opts.onReload(pluginCtx)
      },
      async await() {},
    }

    const entry = {
      id: entryId,
      disabled: opts.disabled ?? false,
      options: { id: entryId, name: moduleName, group: false, config: {} },
      parent: { tree: { ctx: { baseUrl: 'file:///fake/' } } },
      fiber,
    }
    fiber.entry = entry
    this.loaderEntries.set(entryId, entry)
    if (opts.meta) this.pluginMetas.set(moduleName, opts.meta)

    const harness = this
    const pluginCtx: any = {
      fiber,
      get tools() {
        return harness.proxyForService(harness.rawTools, pluginCtx)
      },
      get(serviceName: string) {
        if (serviceName === 'tools') return pluginCtx.tools
        const svc = harness.services.get(serviceName)
        return harness.proxyForService(svc, pluginCtx)
      },
      provide(serviceName: string, value: unknown) {
        harness.services.set(serviceName, value)
        // Re-run reactive `inject` subscribers just like real Cordis when a service comes online
        for (const sub of harness.pendingInjects) {
          if (sub.deps.includes(serviceName) && sub.deps.every(d => d === 'tools' || harness.services.has(d))) {
            const scope: any = {
              ...sub.pluginCtx,
              fiber: sub.pluginCtx.fiber,
              effect: sub.pluginCtx.effect,
              get: sub.pluginCtx.get,
            }
            for (const d of sub.deps) scope[d] = sub.pluginCtx.get(d)
            sub.cb(scope)
          }
        }
        const dispose = () => {
          if (harness.services.get(serviceName) === value) {
            harness.services.delete(serviceName)
          }
        }
        cleanups.push(dispose)
        return dispose
      },
      on(event: string, listener: (...args: any[]) => any) {
        let set = harness.listeners.get(event)
        if (!set) {
          set = new Set()
          harness.listeners.set(event, set)
        }
        set.add(listener)
        const dispose = () => { set!.delete(listener) }
        cleanups.push(dispose)
        return dispose
      },
      effect(cb: () => (() => void) | void) {
        const d = cb()
        const dispose = typeof d === 'function' ? d : () => {}
        cleanups.push(dispose)
        return dispose
      },
      inject(deps: readonly string[], cb: (scope: any) => void) {
        harness.pendingInjects.push({ deps, pluginCtx, cb })
        if (deps.every(d => d === 'tools' || harness.services.has(d))) {
          const scope: any = {
            ...pluginCtx,
            fiber,
            effect: pluginCtx.effect,
            get: pluginCtx.get,
          }
          for (const d of deps) {
            scope[d] = pluginCtx.get(d)
          }
          cb(scope)
        }
      },
      disposeAll() {
        while (cleanups.length > 0) cleanups.pop()?.()
      },
      entry,
    }

    return pluginCtx
  }

  createAgent(sessionId: string, header: { parentSession?: string; origin?: string } = {}): AgentLike {
    const restrictions = new Set<{ deny?: Set<string>; allow?: Set<string> }>()
    this.agentRestrictions.set(sessionId, restrictions)
    const harness = this
    const agent: AgentLike = {
      id: sessionId,
      session: {
        id: sessionId,
        header: { id: sessionId, ...header },
      },
      ctx: {
        tools: {
          restrict(filter) {
            const compiled = {
              ...(filter.deny ? { deny: new Set(filter.deny) } : {}),
              ...(filter.allow ? { allow: new Set(filter.allow) } : {}),
            }
            restrictions.add(compiled)
            harness.emit('tools/change')
            return () => {
              restrictions.delete(compiled)
              harness.emit('tools/change')
            }
          },
        },
      },
    }
    this.agents.set(sessionId, agent)
    this.emit('agent/created', { agent, source: 'startup' })
    return agent
  }

  disposeAgent(agent: AgentLike): void {
    this.agents.delete(agent.id)
    this.emit('agent/disposed', { agent })
    this.agentRestrictions.delete(agent.id)
  }

  /**
   * Simulates ReactLoopAgent.preStep():
   * 1. Synchronously fires `agent/inbox/claimed`
   * 2. Captures ToolStep visible declarations via `tools.getAll(agent)`
   * 3. Assembles guidance section text
   */
  simulatePreStep(agent: AgentLike, text: string): {
    readonly elapsedMs: number
    readonly visibleTools: string[]
    readonly guidanceText: string
  } {
    const message: UserMessageLike = {
      id: `msg-${Math.random().toString(36).slice(2)}`,
      role: 'user',
      content: [{ type: 'text', text }],
    }
    const start = performance.now()
    this.emit('agent/inbox/claimed', { agent, message, turn: 1 })
    const elapsedMs = performance.now() - start

    const declarations = this.rawTools.getAll(agent)
    const visibleTools = declarations.map((t: any) => t.name).sort()
    const section = this.promptSections.get(`tool:${META_TOOL_SEARCH}`)
    const guidanceText = section
      ? section.text({
          agent,
          session: agent.session,
          scope: agent,
          toolStep: { declarations },
        })
      : ''
    return { elapsedMs, visibleTools, guidanceText }
  }

  async invokeHttp(payload: Record<string, unknown>): Promise<any> {
    const route = this.httpRoutes.get('/api/dsh-tool-manager')
    assert.ok(route, 'HTTP route should be registered')
    const rawBody = JSON.stringify(payload)
    const req: any = {
      method: 'POST',
      headers: {
        host: '127.0.0.1:4000',
        origin: 'http://127.0.0.1:4000',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(rawBody, 'utf8')
      },
    }
    let status = 0
    let bodyText = ''
    const res: any = {
      destroyed: false,
      writableEnded: false,
      writeHead(code: number) { status = code },
      end(chunk: string) { bodyText = chunk; this.writableEnded = true },
    }
    await route.handler(req, res, { principal: { kind: 'owner' } })
    assert.equal(status, 200, `Expected HTTP 200, got ${status}: ${bodyText}`)
    return JSON.parse(bodyText)
  }
}

async function makeTempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tm-e2e-'))
}

test('same package entries: incremental DSH evidence supersedes hints, including late and dynamic registrations', async () => {
  const dataDir = await makeTempDir()
  const h = new FakeDshHarness()
  const tm = h.createPluginContext('dsh-tool-manager')
  try {
    apply(tm, { dataDir })
    const a = h.createPluginContext('entry-a', 'shared-package')
    const b = h.createPluginContext('entry-b', 'shared-package')
    const tools = async () => {
      const { plugins } = await h.invokeHttp({ action: 'state.get' })
      return plugins.find((p: any) => p.pluginId === 'entry-a').tools.map((t: any) => t.name)
    }
    a.get('toolManager').registerContribution({
      protocolVersion: 1, displayName: 'A', toolNames: ['a', 'b', 'dynamic', 'unknown', 'core'],
      matchMessage: ({ text }: { text: string }) => text === 'activate-a',
    })
    a.tools.register({ name: 'a' })
    await h.invokeHttp({ action: 'plugin.setManaged', pluginId: 'entry-a', managed: true })
    const agent = h.createAgent('ownership')
    assert.deepEqual(await tools(), ['a', 'b', 'core', 'dynamic', 'unknown'])
    const removeB = b.tools.register({ name: 'b' })
    h.createPluginContext('tools', '@deepseek-ai/dsh-tools').tools.register({ name: 'core' })
    const entries: any[] = []
    const removeInclude = b.tools.include({ getAll: () => entries })
    const step = () => h.simulatePreStep(agent, 'ordinary').visibleTools
    assert.ok(step().includes('b'))
    assert.ok(step().includes('core'))
    assert.deepEqual(await tools(), ['a', 'dynamic', 'unknown'])
    // No tools/change notification for a new definition inside an inclusion.
    entries.push({ name: 'dynamic' })
    h.globalTools.set('dynamic', entries[0])
    assert.ok(step().includes('dynamic'))
    assert.deepEqual(await tools(), ['a', 'unknown'])
    removeInclude()
    removeB()
    assert.deepEqual(await tools(), ['a', 'b', 'dynamic', 'unknown'])
    b.tools.register({ name: 'b' })
    await h.invokeHttp({ action: 'plugin.setManaged', pluginId: 'entry-b', managed: true })
    const first = h.simulatePreStep(agent, '[dsh-plugin:shared-package | shared]').visibleTools
    assert.ok(!first.includes('a') && !first.includes('b'))
    const second = h.simulatePreStep(agent, 'activate-a').visibleTools
    assert.ok(second.includes('a') && !second.includes('b'))
    assert.ok(h.simulatePreStep(agent, '[dsh-plugin:entry-b | B]').visibleTools.includes('b'))
    tm.disposeAll()
    await new Promise(resolve => setTimeout(resolve, 40))
    const cache = JSON.parse(await fs.readFile(path.join(dataDir, 'index-cache.json'), 'utf8'))
    assert.deepEqual(cache.entries['entry-a'].toolNames, ['a'])
    assert.equal(cache.entries.tools, undefined)
  } finally {
    tm.disposeAll()
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('End-to-end AC-1..AC-10: hiding, @ chip sync unlock, plain text non-trigger, collaborative ref, search/enable, isolation, resume, subagents, unload zero-residue', async () => {
  const dataDir = await makeTempDir()
  try {
    const harness = new FakeDshHarness()

    // Protected core entry + normal third-party plugins
    harness.createPluginContext('tools', '@deepseek-ai/dsh-tools')

    // Load dsh-tool-manager
    const tmCtx = harness.createPluginContext('dsh-tool-manager', 'dsh-tool-manager')
    apply(tmCtx, { dataDir })

    // AC-8: Strictly verify ONLY 2 meta-tools exist (ZERO proxy execution tools!)
    const tmRegisteredTools = [...harness.globalTools.keys()].sort()
    assert.deepEqual(tmRegisteredTools, [META_TOOL_ENABLE, META_TOOL_SEARCH])

    // Load Gmail plugin AFTER tool-manager (Layer 1 observer + Layer 2 collaborative contribution)
    let gmailExecuteCount = 0
    const registerGmail = (gCtx: any) => {
      gCtx.effect(() => gCtx.tools.register({
        name: 'gmail_search',
        description: 'Search Gmail messages and threads',
        async execute() { gmailExecuteCount++; return { ok: true } },
      }))
      gCtx.effect(() => gCtx.tools.register({
        name: 'gmail_send_message',
        description: 'Send a Gmail email message',
        async execute() { gmailExecuteCount++; return { sent: true } },
      }))
    }
    const gmailCtx = harness.createPluginContext('dsh-gmail', 'dsh-gmail', {
      meta: { title: { zh: 'Gmail', en: 'Gmail' }, description: 'Gmail mail client' },
      onReload: registerGmail,
    })
    registerGmail(gmailCtx)

    // Register Gmail collaborative contribution via reactive ctx.inject(['toolManager']) (FR-5.4)
    gmailCtx.inject(['toolManager'], (scope: any) => {
      const tmService = scope.toolManager as ToolManagerService
      assert.ok(tmService, 'toolManager service must be provided')
      tmService.registerContribution({
        displayName: 'Gmail',
        aliases: ['gmail', '邮箱'],
        description: 'Multi-account Gmail access',
        matchMessage: ({ text }) => findNextGmailRef(text) !== undefined,
      })
    })

    // Load a second plugin (Baidu Netdisk) WITHOUT collaborative extension, plus a buggy throwing matcher plugin
    let bdpanToolVersion = 1
    const registerBdpan = (bCtx: any) => {
      bCtx.effect(() => bCtx.tools.register({
        name: 'bdpan_list',
        description: 'List Baidu Netdisk files',
      }))
      if (bdpanToolVersion >= 2) {
        bCtx.effect(() => bCtx.tools.register({
          name: 'bdpan_download',
          description: 'Download Baidu Netdisk file',
        }))
      }
    }
    const bdpanCtx = harness.createPluginContext('dsh-bdpan', 'dsh-bdpan', {
      meta: { title: '百度网盘', description: 'Cloud drive files' },
      onReload: registerBdpan,
    })
    registerBdpan(bdpanCtx)

    const buggyCtx = harness.createPluginContext('dsh-buggy', 'dsh-buggy', {
      meta: { title: 'Buggy Plugin' },
    })
    buggyCtx.effect(() => buggyCtx.tools.register({ name: 'buggy_tool', description: 'Buggy' }))
    ;(buggyCtx.get('toolManager') as ToolManagerService).registerContribution({
      displayName: 'Buggy',
      matchMessage: () => { throw new Error('boom inside matchMessage') },
    })

    // Manage Gmail, bdpan, and buggy via HTTP API (FR-1)
    const managedGmailRes = await harness.invokeHttp({ action: 'plugin.setManaged', pluginId: 'dsh-gmail', managed: true })
    assert.equal(managedGmailRes.snapshot.stats.managedCount, 1)
    await harness.invokeHttp({ action: 'plugin.setManaged', pluginId: 'dsh-bdpan', managed: true })
    await harness.invokeHttp({ action: 'plugin.setManaged', pluginId: 'dsh-buggy', managed: true })

    // Verify protected plugin (`tools`) is excluded from eligible list
    const state = await harness.invokeHttp({ action: 'state.get' })
    assert.equal(state.plugins.some((p: any) => p.pluginId === 'tools' || p.pluginId === 'dsh-tool-manager'), false)

    // AC-1: New session hides all managed plugin tools, while meta-tools stay visible
    const agentA = harness.createAgent('session-A')
    const stepA0 = harness.simulatePreStep(agentA, '今天天气怎么样？')
    assert.equal(stepA0.visibleTools.includes('gmail_search'), false)
    assert.equal(stepA0.visibleTools.includes('gmail_send_message'), false)
    assert.equal(stepA0.visibleTools.includes('bdpan_list'), false)
    assert.equal(stepA0.visibleTools.includes(META_TOOL_SEARCH), true)
    assert.equal(stepA0.visibleTools.includes(META_TOOL_ENABLE), true)
    assert.ok(stepA0.guidanceText.includes('Gmail'))
    assert.ok(stepA0.guidanceText.includes('百度网盘'))

    // AC-3: Plain text email & hand-typed @Gmail MUST NOT unlock Gmail
    const stepA1 = harness.simulatePreStep(agentA, '联系我 alice@gmail.com 或者直接 @Gmail 看邮件')
    assert.equal(stepA1.visibleTools.includes('gmail_search'), false)
    assert.equal(stepA1.visibleTools.includes('gmail_send_message'), false)

    // AC-2: Structured `@` chip marker unlocks Gmail SYNCHRONOUSLY before Step 1 (< 5ms)
    const gmailChip = formatPluginRef({ pluginId: 'dsh-gmail', displayName: 'Gmail' }).marker
    const stepA2 = harness.simulatePreStep(agentA, `${gmailChip} 帮我总结最近的邮件`)
    assert.ok(stepA2.elapsedMs < 50, `Expected fast sync pre-step unlock, got ${stepA2.elapsedMs}ms`)
    assert.equal(stepA2.visibleTools.includes('gmail_search'), true)
    assert.equal(stepA2.visibleTools.includes('gmail_send_message'), true)
    // Other managed plugins remain hidden!
    assert.equal(stepA2.visibleTools.includes('bdpan_list'), false)
    // Guidance no longer mentions Gmail (already enabled), still lists 百度网盘
    assert.equal(stepA2.guidanceText.includes('- Gmail'), false)
    assert.ok(stepA2.guidanceText.includes('百度网盘'))

    // AC-8: Activated real tool executes directly on ToolsService without proxy
    const realTool = harness.rawTools.get('gmail_send_message', agentA)
    assert.ok(realTool)
    await realTool.execute({}, { agent: agentA })
    assert.equal(gmailExecuteCount, 1)

    // AC-6: Session A keeps Gmail enabled on later plain turns; Session B keeps Gmail hidden
    const stepA3 = harness.simulatePreStep(agentA, '帮我回复刚才那封邮件')
    assert.equal(stepA3.visibleTools.includes('gmail_search'), true)

    const agentB = harness.createAgent('session-B')
    const stepB0 = harness.simulatePreStep(agentB, '普通对话')
    assert.equal(stepB0.visibleTools.includes('gmail_search'), false)
    assert.equal(stepB0.visibleTools.includes('gmail_send_message'), false)

    // AC-4: Collaborative custom Gmail reference unlocks Gmail before Step 1 (and buggy plugin error is isolated!)
    const stepB1 = harness.simulatePreStep(
      agentB,
      '[gmail:alice@gmail.com msg:m123 thread:t456 | Quarterly Report | from:bob@example.com] 总结这封邮件',
    )
    assert.equal(stepB1.visibleTools.includes('gmail_search'), true)
    assert.equal(stepB1.visibleTools.includes('gmail_send_message'), true)
    assert.equal(stepB1.visibleTools.includes('buggy_tool'), false)

    // AC-5: Agent search & group-granularity enable via meta-tools on fresh Session C
    const agentC = harness.createAgent('session-C')
    const searchTool = harness.rawTools.get(META_TOOL_SEARCH, agentC)
    const enableTool = harness.rawTools.get(META_TOOL_ENABLE, agentC)
    assert.equal(searchTool.isConcurrencySafe(), true)
    assert.equal(enableTool.isConcurrencySafe(), false)

    const searchResult = await searchTool.execute({ query: '邮箱' }, { agent: agentC })
    assert.equal(searchResult.matchedCount, 1)
    assert.equal(searchResult.plugins[0].pluginId, 'dsh-gmail')
    assert.equal(searchResult.plugins[0].activated, false)
    assert.equal(searchResult.plugins[0].tools.length, 2)
    // Ensure no full parameter schemas are dumped in search result
    assert.equal('parameters' in searchResult.plugins[0].tools[0], false)

    // Enable by a SINGLE tool name -> enables ENTIRE owning plugin (group granularity, Decision #8)
    const enableRes1 = await enableTool.execute({ tools: ['gmail_search'] }, { agent: agentC })
    assert.equal(enableRes1.newlyEnabled.length, 1)
    assert.equal(enableRes1.newlyEnabled[0].pluginId, 'dsh-gmail')
    assert.deepEqual(enableRes1.newlyEnabled[0].tools, ['gmail_search', 'gmail_send_message'])
    // Idempotent second call reports alreadyEnabled
    const enableRes2 = await enableTool.execute({ plugins: ['Gmail', 'nonexistent'] }, { agent: agentC })
    assert.equal(enableRes2.newlyEnabled.length, 0)
    assert.equal(enableRes2.alreadyEnabled.length, 1)
    assert.deepEqual(enableRes2.unmatched.plugins, ['nonexistent'])

    // Next step in Session C sees ALL Gmail tools
    const stepC1 = harness.simulatePreStep(agentC, 'continue')
    assert.equal(stepC1.visibleTools.includes('gmail_search'), true)
    assert.equal(stepC1.visibleTools.includes('gmail_send_message'), true)

    // Enable remaining managed plugins in Session C -> guidance returns "" (0 tokens!)
    await enableTool.execute({ plugins: ['dsh-bdpan', 'dsh-buggy'] }, { agent: agentC })
    const stepC2 = harness.simulatePreStep(agentC, 'all enabled now')
    assert.equal(stepC2.guidanceText, '')

    // Dynamic hot-reload adds a new tool (`bdpan_download`) -> automatically hidden in unactivated Session A!
    bdpanToolVersion = 2
    await harness.invokeHttp({ action: 'plugin.reindex', pluginId: 'dsh-bdpan' })
    const stepA4 = harness.simulatePreStep(agentA, 'still plain')
    assert.equal(stepA4.visibleTools.includes('bdpan_list'), false)
    assert.equal(stepA4.visibleTools.includes('bdpan_download'), false)

    // AC-10: Subagent inheritance policy
    // Default OFF: subagent of session-A (where Gmail is activated) keeps Gmail hidden
    const subOff = harness.createAgent('sub-off', { origin: 'subagent', parentSession: 'session-A' })
    const subOffStep = harness.simulatePreStep(subOff, 'subagent task')
    assert.equal(subOffStep.visibleTools.includes('gmail_search'), false)

    // Toggle ON: new subagent inherits snapshot of session-A's activated plugins (Gmail enabled, bdpan hidden)
    await harness.invokeHttp({ action: 'policy.update', subagentInheritParentActivations: true })
    const subOn = harness.createAgent('sub-on', { origin: 'subagent', parentSession: 'session-A' })
    const subOnStep = harness.simulatePreStep(subOn, 'subagent task')
    assert.equal(subOnStep.visibleTools.includes('gmail_search'), true)
    assert.equal(subOnStep.visibleTools.includes('bdpan_list'), false)

    // Activating bdpan later in Parent session-A MUST NOT leak retroactively into sub-on (snapshot semantics)
    await enableTool.execute({ plugins: ['dsh-bdpan'] }, { agent: agentA })
    const subOnLater = harness.simulatePreStep(subOn, 'later subagent step')
    assert.equal(subOnLater.visibleTools.includes('bdpan_list'), false)

    // Wait briefly for async background session persistence to flush
    await new Promise(resolve => setTimeout(resolve, 100))

    // AC-9: Unload dsh-tool-manager -> zero residue; active sessions immediately see all tools!
    tmCtx.disposeAll()
    const visibleAfterUnload = harness.rawTools.getAll(subOff).map((t: any) => t.name)
    assert.equal(visibleAfterUnload.includes('gmail_search'), true)
    assert.equal(visibleAfterUnload.includes('bdpan_list'), true)
    assert.equal(visibleAfterUnload.includes(META_TOOL_SEARCH), false)
    assert.equal(Object.prototype.hasOwnProperty.call(harness.rawTools, 'register'), false)

    // AC-7: Restart dsh-tool-manager with same dataDir and resume session-A -> Gmail & bdpan stay enabled!
    harness.disposeAgent(agentA)
    const tmCtx2 = harness.createPluginContext('dsh-tool-manager', 'dsh-tool-manager')
    apply(tmCtx2, { dataDir })
    const resumedA = harness.createAgent('session-A')
    const resumedStep = harness.simulatePreStep(resumedA, 'resumed plain question')
    assert.equal(resumedStep.visibleTools.includes('gmail_search'), true)
    assert.equal(resumedStep.visibleTools.includes('bdpan_list'), true)
    // Unactivated plugin (`buggy_tool`) is still hidden via persisted index-cache even BEFORE buggy reloaded!
    assert.equal(resumedStep.visibleTools.includes('buggy_tool'), false)

    // Client `@` mention source behavior check
    const mentionSource = createManagedPluginMentionSource({
      listManagedPlugins: async () => (await harness.invokeHttp({ action: 'mentions.list' })).plugins,
      t: (k, params) => `${k}${params ? `:${JSON.stringify(params)}` : ''}`,
    })
    const candidates = await mentionSource.candidates(
      { sessionId: 'session-A' },
      { query: '邮箱', position: 'inline', drilled: false, signal: new AbortController().signal },
    )
    assert.equal(candidates.length, 1)
    assert.equal(candidates[0]?.name, 'dsh-gmail')
    assert.equal(candidates[0]?.label, 'Gmail')

    const pickOutcome = mentionSource.onPick({
      candidate: candidates[0]!,
      session: { sessionId: 'session-A' },
      position: 'inline',
      via: 'menu',
      action: 'pick',
      span: { start: 0, end: 3, draftRev: 1 },
    }) as any
    assert.equal(pickOutcome.insert.source, 'dsh-tool-manager')
    assert.equal(pickOutcome.insert.label, 'Gmail')
    assert.equal(pickOutcome.insert.clipboardText, '@Gmail')
    assert.equal(
      await mentionSource.codec!.serialize(pickOutcome.insert.ref, new AbortController().signal),
      '[dsh-plugin:dsh-gmail | Gmail]',
    )
    assert.equal(mentionSource.codec!.clipboardText(pickOutcome.insert.ref), '@Gmail')

    tmCtx2.disposeAll()
    await new Promise(resolve => setTimeout(resolve, 40))
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

test('Layer 3 controlled re-index fallback to manual tools when plugin cannot hot-reload', async () => {
  const dataDir = await makeTempDir()
  try {
    const harness = new FakeDshHarness()
    // Pre-existing plugin loaded BEFORE dsh-tool-manager and does NOT support reload
    const legacyCtx = harness.createPluginContext('legacy-plugin', 'legacy-plugin', {
      meta: { title: 'Legacy Plugin' },
      // no onReload -> fiber.update throws!
    })
    legacyCtx.tools.register({ name: 'legacy_do_work', description: 'Legacy tool' })

    const tmCtx = harness.createPluginContext('dsh-tool-manager', 'dsh-tool-manager')
    apply(tmCtx, { dataDir })

    // Checking managed triggers auto-probe, which fails cleanly with fallbackManual: true
    const manageRes = await harness.invokeHttp({
      action: 'plugin.setManaged',
      pluginId: 'legacy-plugin',
      managed: true,
    })
    assert.equal(manageRes.reindex.ok, false)
    assert.equal(manageRes.reindex.fallbackManual, true)

    // User adds manual tool name as fallback
    await harness.invokeHttp({
      action: 'plugin.updateManualTools',
      pluginId: 'legacy-plugin',
      manualTools: ['legacy_do_work'],
    })

    // New session now hides `legacy_do_work`!
    const agent = harness.createAgent('legacy-sess')
    const step0 = harness.simulatePreStep(agent, 'hello')
    assert.equal(step0.visibleTools.includes('legacy_do_work'), false)

    // `@` structured chip unlocks it before Step 1
    const marker = formatPluginRef({ pluginId: 'legacy-plugin', displayName: 'Legacy Plugin' }).marker
    const step1 = harness.simulatePreStep(agent, `${marker} run legacy work`)
    assert.equal(step1.visibleTools.includes('legacy_do_work'), true)

    tmCtx.disposeAll()
    await new Promise(resolve => setTimeout(resolve, 40))
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
