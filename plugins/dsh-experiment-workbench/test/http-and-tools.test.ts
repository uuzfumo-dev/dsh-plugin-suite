import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createWorkbenchHttpRoutes, isSameOriginOwnerRequest } from '../src/host/http.ts'
import { WorkbenchService } from '../src/host/service.ts'
import { WorkbenchStore } from '../src/host/store.ts'
import { registerWorkbenchTools } from '../src/host/tools.ts'
import { reviewAuthorizations } from '../src/shared/authorizations.ts'
import { formatExperimentFieldRef, parseExperimentFieldRefs } from '../src/shared/ref-format.ts'
import { experimentRefUserTextRule, EXP_REF_USER_TEXT_ID } from '../src/client/user-text-rule.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDirs: string[] = []

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exp-wb-http-'))
  tempDirs.push(dir)
  const store = new WorkbenchStore(dir)
  const service = new WorkbenchService({ store, pluginRootDir: PLUGIN_ROOT })
  return { dir, store, service }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function mockRequest(opts: {
  method?: string
  host?: string
  origin?: string
  secFetchSite?: string
  contentType?: string
  body?: unknown
}) {
  const raw = opts.body !== undefined ? JSON.stringify(opts.body) : ''
  const stream = Readable.from([Buffer.from(raw, 'utf8')]) as any
  stream.method = opts.method ?? 'POST'
  stream.headers = {
    ...(opts.host !== undefined ? { host: opts.host } : { host: '127.0.0.1:8080' }),
    ...(opts.origin !== undefined ? { origin: opts.origin } : { origin: 'http://127.0.0.1:8080' }),
    ...(opts.secFetchSite !== undefined ? { 'sec-fetch-site': opts.secFetchSite } : { 'sec-fetch-site': 'same-origin' }),
    ...(opts.contentType !== undefined ? { 'content-type': opts.contentType } : { 'content-type': 'application/json' }),
  }
  return stream
}

function mockResponse() {
  let status = 0
  let headers: Record<string, string> = {}
  const chunks: Buffer[] = []
  return {
    destroyed: false,
    writableEnded: false,
    writeHead(s: number, h: Record<string, string>) {
      status = s
      headers = h
    },
    end(data?: Buffer | string) {
      if (data !== undefined) chunks.push(typeof data === 'string' ? Buffer.from(data, 'utf8') : data)
      this.writableEnded = true
    },
    get result() {
      const buf = Buffer.concat(chunks)
      return { status, headers, buf, json: () => JSON.parse(buf.toString('utf8')) }
    },
  }
}

describe('HTTP Owner Auth, Agent Tool Security Boundaries & Field Reference Codec', () => {
  it('Enforces strict owner same-origin checks on HTTP RPC & export routes', async () => {
    const { store, service } = makeEnv()
    try {
      const [rpcRoute] = createWorkbenchHttpRoutes(service)
      const ownerPeer = { principal: { kind: 'owner' } }
      const guestPeer = { principal: { kind: 'guest' } }

      assert.equal(isSameOriginOwnerRequest(mockRequest({}), ownerPeer), true)
      assert.equal(isSameOriginOwnerRequest(mockRequest({}), guestPeer), false)
      assert.equal(isSameOriginOwnerRequest(mockRequest({ origin: 'https://evil.example' }), ownerPeer), false)
      assert.equal(isSameOriginOwnerRequest(mockRequest({ secFetchSite: 'cross-site' }), ownerPeer), false)

      const resDenied = mockResponse()
      await rpcRoute!.handler(mockRequest({ body: { action: 'experiments.list' } }), resDenied as any, guestPeer)
      assert.equal(resDenied.result.status, 403)

      const resOk = mockResponse()
      await rpcRoute!.handler(mockRequest({ body: { action: 'experiments.list' } }), resOk as any, ownerPeer)
      assert.equal(resOk.result.status, 200)
      assert.equal(Array.isArray(resOk.result.json().items), true)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('plan.approve requires exact confirmation before freezing or deduplicating, and audits the reviewed scopes', async () => {
    const { store, service } = makeEnv()
    try {
      const [route] = createWorkbenchHttpRoutes(service)
      const { experiment } = service.seedPathA({ mode: 'fixture-simulator' })
      const revision = service.resolveScopeMismatch({
        experimentId: experiment.id, resolution: 'accepted_narrowed', actor: 'researcher',
      })
      const items = reviewAuthorizations(revision.plan)
      const ids = items.map(item => item.id)
      const approve = async (confirmedAuthorizations: unknown, key = 'consent', kind = 'owner') => {
        const res = mockResponse()
        const req = mockRequest({ body: {
          action: 'plan.approve', experimentId: experiment.id, version: revision.version,
          contentDigest: revision.contentDigest, idempotencyKey: key, launch: false,
          confirmedAuthorizations, authorizationItems: [{ id: 'fake' }],
        } })
        await route!.handler(req, res as any, { principal: { kind } })
        return res.result
      }

      assert.equal((await approve(ids, 'guest', 'guest')).status, 403)
      for (const invalid of [undefined, null, ids.join(','), [], ids.slice(1), [...ids, 'extra'],
        [...ids, ids[0]], [...ids.slice(1), ids[1]], [...ids.slice(1), 'unknown'], [...ids.slice(1), 42]]) {
        const rejected = await approve(invalid)
        assert.equal(rejected.status, 400)
        assert.equal(rejected.json().code, 'AUTHORIZATION_MISMATCH')
      }
      assert.equal(store.listApprovals(experiment.id).length, 0)
      assert.equal(store.listBatches(experiment.id).length, 0)
      assert.equal(store.getRevision(experiment.id, revision.version)?.frozen, false)

      const ok = await approve([...ids].reverse())
      assert.equal(ok.status, 200)
      assert.equal(ok.json().batch.status, 'pending')
      assert.equal((await approve([])).status, 400)
      assert.equal((await approve(ids)).json().deduplicated, true)
      assert.equal((await approve(ids, 'another-key')).json().deduplicated, true)
      assert.equal(store.listBatches(experiment.id).length, 1)
      assert.equal(store.listAttemptsByBatch(ok.json().batch.id).length, 0)
      const events = store.listEvents(experiment.id).filter(e => e.eventType === 'plan.approved')
      assert.equal(events.length, 1)
      assert.deepEqual(events[0]!.payload.confirmedAuthorizations, ids)
      assert.deepEqual(events[0]!.payload.authorizationItems, items)
      const snapshot = JSON.parse(fs.readFileSync(ok.json().approval.snapshotPath, 'utf8'))
      assert.deepEqual(snapshot.authorizationItems, items)

      // Export route returns ZIP and records an experiment.exported audit event
      const [, exportRoute] = createWorkbenchHttpRoutes(service)
      const exportRes = mockResponse()
      await exportRoute!.handler(
        mockRequest({ body: { experimentId: experiment.id, version: revision.version } }),
        exportRes as any,
        { principal: { kind: 'owner' } },
      )
      assert.equal(exportRes.result.status, 200)
      assert.equal(exportRes.result.headers['Content-Type'], 'application/zip')
      assert.ok(exportRes.result.buf.length > 100)
      const exportedEvents = store.listEvents(experiment.id).filter(e => e.eventType === 'experiment.exported')
      assert.equal(exportedEvents.length, 1)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('Agent tools can draft, revise, answer review, and add post-hoc claims without approval or blocker-override powers', async () => {
    const { store, service } = makeEnv()
    try {
      const registered = new Map<string, any>()
      const mockCtx = {
        tools: {
          register(tool: any) {
            registered.set(tool.name, tool)
            return () => registered.delete(tool.name)
          },
        },
        effect(cb: () => (() => void) | void) { cb() },
      }
      registerWorkbenchTools(mockCtx, service)

      const draft = await registered.get('experiment_create_draft').execute({
        title: '审查字段测试', purpose: '比较两组', previousExperiments: '上轮缺少对照', expectedResults: '组间差异较小',
        failureConditions: ['配置未生效'], steps: ['检查输入', '分组记录'], resourceEstimate: '峰值内存待测',
      }, {})
      const plan = service.getExperimentDetail(draft.experimentId).selectedRevision.plan
      assert.equal(plan.design.purpose, '比较两组')
      assert.equal(plan.design.previousExperiments, '上轮缺少对照')
      assert.equal(plan.design.expectedResults, '组间差异较小')
      assert.deepEqual(plan.design.failureConditions, ['配置未生效'])
      assert.deepEqual(plan.design.steps, ['检查输入', '分组记录'])
      assert.equal(plan.budgetAndAuthorization.resourceEstimate, '峰值内存待测')

      // Agent drafts Path A
      const created = await registered.get('experiment_create_draft').execute(
        { title: 'Agent 起草实验', project: 'slow-memory', template: 'path_a_fixture' },
        { agent: { session: { id: 'sess-123' } } },
      )
      assert.equal(created.cardType, 'experiment_workbench_card')
      assert.equal(created.version, 1)
      assert.equal(created.plannedRunCount, 6)
      assert.equal(store.listBatches(created.experimentId).length, 0)

      // Agent revises seeds -> v2
      const revised = await registered.get('experiment_revise_plan').execute(
        { experimentId: created.experimentId, changeSummary: '扩增至 5 种子', seeds: [11, 22, 33, 44, 55] },
        {},
      )
      assert.equal(revised.version, 2)
      assert.equal(revised.plannedRunCount, 10)
      assert.equal(revised.diffSummary.runCountBefore, 6)
      assert.equal(revised.diffSummary.runCountAfter, 10)

      // Researcher adds a blocking question; Agent answers it; blocker stays unresolved!
      const blocker = service.addReviewComment({
        experimentId: created.experimentId,
        version: 2,
        fieldPath: 'groupsAndSamples.seeds',
        fieldLabel: '种子',
        capturedValue: [11, 22, 33, 44, 55],
        kind: 'blocker',
        question: '确认成本上限是否覆盖 10 次运行？',
        blocking: true,
        actor: 'researcher',
      })
      const ans = await registered.get('experiment_answer_review').execute(
        { threadId: blocker.id, answer: '预计耗时约 50–75 分钟，建议将批次上限调至 90 分钟。' },
        {},
      )
      assert.equal(ans.blocking, true)
      assert.equal(ans.resolved, false)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('Normalizes missing design.hypotheses on revisePlan and reads legacy revisions without crashing', async () => {
    const { store, service } = makeEnv()
    try {
      const registered = new Map<string, any>()
      registerWorkbenchTools({
        tools: { register: (tool: any) => { registered.set(tool.name, tool); return () => {} } },
        effect(cb) { cb() },
      }, service)

      const created = await registered.get('experiment_create_draft').execute(
        { project: 'legacy-check', title: 'Missing hypotheses regression', seeds: [1, 2] },
        { sessionId: 'sess-legacy' },
      )
      const initial = service.getExperimentDetail(created.experimentId)
      const { hypotheses: _dropHypotheses, limitations: _dropLimitations, ...designWithoutArrays } = initial.selectedRevision.plan.design
      const planMissingArrays = {
        ...initial.selectedRevision.plan,
        design: designWithoutArrays as any,
      }

      // revisePlan normalizes missing design arrays instead of storing undefined
      await registered.get('experiment_revise_plan').execute(
        { experimentId: created.experimentId, changeSummary: 'omit hypotheses', nextPlan: planMissingArrays },
        {},
      )
      const v2Detail = await registered.get('experiment_get').execute({ experimentId: created.experimentId }, {})
      assert.deepEqual(v2Detail.plan.design.hypotheses, [])
      assert.deepEqual(v2Detail.plan.design.limitations, [])

      // Legacy revision already persisted in SQLite with undefined design.hypotheses still reads cleanly
      const legacyRev = store.getRevision(created.experimentId, 2)!
      store.updateRevision({ ...legacyRev, plan: planMissingArrays })
      const legacyDetail = await registered.get('experiment_get').execute({ experimentId: created.experimentId }, {})
      assert.equal(legacyDetail.version, 2)
      assert.deepEqual(service.getExperimentDetail(created.experimentId).report?.competingExplanations, [])
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('Field reference codec formats, parses, and transforms user-text nodes cleanly', () => {
    const formatted = formatExperimentFieldRef({
      experimentId: 'EXP-001',
      version: 2,
      fieldPath: 'groupsAndSamples.seeds',
      fieldLabel: '随机种子',
      valuePreview: '[11, 22, 33]',
    })
    assert.equal(formatted.modelText, '[dsh-exp:EXP-001@v2:groupsAndSamples.seeds | 随机种子: [11, 22, 33)]')

    const sample = `请解释 ${formatted.modelText} 为什么只选了 3 个？`
    const parsed = parseExperimentFieldRefs(sample)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0]?.experimentId, 'EXP-001')
    assert.equal(parsed[0]?.version, 2)
    assert.equal(parsed[0]?.fieldPath, 'groupsAndSamples.seeds')

    const nodes = experimentRefUserTextRule.transform([{ type: 'text', text: sample }])
    assert.equal(nodes.length, 3)
    assert.equal(nodes[1]?.type, EXP_REF_USER_TEXT_ID)
    assert.equal(nodes[1]?.ref?.experimentId, 'EXP-001')
  })

  it('Built dist/index.js plugin mounts cleanly on a DSH Host context and disposes without leaks', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exp-wb-dist-'))
    tempDirs.push(dir)
    const distUrl = pathToFileURL(path.join(PLUGIN_ROOT, 'dist', 'index.js')).href
    const mod: any = await import(distUrl)
    assert.equal(mod.name, 'dsh-experiment-workbench')
    assert.deepEqual(mod.inject, ['tools'])
    assert.equal(typeof mod.apply, 'function')

    const tools: string[] = []
    const routes: string[] = []
    const disposers: Array<() => void> = []

    const mockCtx = {
      tools: {
        register(tool: any) {
          tools.push(tool.name)
          return () => {}
        },
        list() {
          return [{ name: 'bash' }, { name: 'read_file' }]
        },
      },
      effect(cb: () => (() => void) | void) {
        const d = cb()
        if (typeof d === 'function') disposers.push(d)
      },
      inject(deps: readonly string[], cb: (scope: any) => void) {
        if (deps.includes('webServer')) {
          cb({
            webServer: {
              register(route: any) {
                routes.push(route.path)
                return () => {}
              },
            },
            effect(cb2: () => (() => void) | void) {
              const d = cb2()
              if (typeof d === 'function') disposers.push(d)
            },
          })
        }
      },
      emit() {},
    }

    mod.apply(mockCtx, { dataDir: dir })
    assert.equal(tools.length, 8)
    assert.deepEqual(routes, ['/api/dsh-experiment-workbench', '/api/dsh-experiment-workbench/export'])

    for (const d of disposers) d()
  })

  it('Built dist/client.js registers with DSH __ModuleLoader__ and exports inject & apply', () => {
    const clientCode = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'client.js'), 'utf8')
    let loadedModule: { id: string; factory: (req: (id: string) => any) => any } | null = null
    const mockWindow = {
      __ModuleLoader__: {
        load(entry: any) {
          loadedModule = entry
        },
      },
    }
    const runner = new Function('window', clientCode)
    runner(mockWindow)
    assert.ok(loadedModule)
    assert.equal((loadedModule as any).id, 'dsh-experiment-workbench')

    const fakeRequire = (id: string) => {
      if (id === 'react') return { createElement: () => null, Fragment: Symbol('Fragment') }
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return { ReferenceChip: () => null, Tag: () => null }
      throw new Error(`Unexpected browser require: ${id}`)
    }
    const exported = (loadedModule as any).factory(fakeRequire)
    assert.deepEqual(exported.inject, ['slots', 'locale'])
    assert.equal(typeof exported.apply, 'function')
  })
})
