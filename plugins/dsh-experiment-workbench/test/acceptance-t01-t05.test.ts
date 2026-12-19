import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { WorkbenchService } from '../src/host/service.ts'
import { WorkbenchStore } from '../src/host/store.ts'
import { WORKBENCH_TOOL_NAMES } from '../src/host/tools.ts'
import { reviewAuthorizations } from '../src/shared/authorizations.ts'
import { createPathAPlan, createPathBGuidedGrowthPlan } from '../src/shared/seeds.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDirs: string[] = []

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exp-wb-t01-'))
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

describe('PRD Acceptance T01–T05: Review, Gates, Diffs, Idempotency, Preflight', () => {
  it('T01: Standalone review card explains comparison, decision rule, resource cap, and unanswerable limitation without chat', () => {
    const { store, service } = makeEnv()
    try {
      const detail = service.seedPathA({ mode: 'fixture-simulator' })
      const plan = detail.selectedRevision.plan

      assert.equal(detail.selectedRevision.version, 2)
      assert.equal(detail.selectedRevision.plannedRuns.length, 6)
      assert.match(plan.comparisonSummary, /16.*32/)
      assert.match(plan.decisionRuleSummary, /2 个百分点/)
      assert.match(plan.costSummary, /60 分钟/)
      assert.match(plan.limitationsSummary, /有无慢速记忆/)
      assert.notEqual(plan.originalQuestion, plan.actualQuestion)
      assert.equal(detail.approvalGate.scopeMismatchUnresolved, true)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('T02: Unapproved, scope-unaligned, blocker-unresolved, stale-page, unenforceable-limit, or Agent-initiated approval launches ZERO runs', () => {
    const { store, service } = makeEnv()
    try {
      // Zero Agent tools exist for approving or starting batches
      for (const name of WORKBENCH_TOOL_NAMES) {
        assert.doesNotMatch(name, /approve|launch|start|exec/i)
      }

      const detail = service.seedPathA({ mode: 'fixture-simulator' })
      const expId = detail.experiment.id
      const rev = detail.selectedRevision

      // 1. Agent cannot approve
      assert.throws(
        () => service.approveAndOptionallyLaunch({
          experimentId: expId,
          version: rev.version,
          contentDigest: rev.contentDigest,
          idempotencyKey: 'agent-attempt-1',
          confirmedAuthorizations: reviewAuthorizations(rev.plan).map(item => item.id),
          actor: 'agent',
        }),
        (err: any) => err?.code === 'FORBIDDEN',
      )

      // 2. Scope mismatch blocks researcher approval
      assert.throws(
        () => service.approveAndOptionallyLaunch({
          experimentId: expId,
          version: rev.version,
          contentDigest: rev.contentDigest,
          idempotencyKey: 'scope-blocked-1',
          confirmedAuthorizations: reviewAuthorizations(rev.plan).map(item => item.id),
          actor: 'researcher',
        }),
        (err: any) => err?.code === 'SCOPE_MISMATCH_UNRESOLVED',
      )

      // Resolve scope by accepting narrowed question (originalQuestion preserved!)
      const resolvedRev = service.resolveScopeMismatch({
        experimentId: expId,
        resolution: 'accepted_narrowed',
        decisionNote: '先验证更新周期差异',
        actor: 'researcher',
      })
      assert.equal(resolvedRev.plan.originalQuestion, '慢速记忆有没有用？')
      assert.equal(resolvedRev.plan.scopeAlignment.resolution, 'accepted_narrowed')

      // 3. Add researcher blocking comment -> blocks approval
      const blocker = service.addReviewComment({
        experimentId: expId,
        version: resolvedRev.version,
        fieldPath: 'groupsAndSamples.seeds',
        fieldLabel: '随机种子',
        capturedValue: [11, 22, 33],
        kind: 'blocker',
        question: '确认三个种子均未参与调参？',
        blocking: true,
        actor: 'researcher',
      })

      // Agent answers the question, but CANNOT clear blocking status!
      service.answerReviewComment({
        threadId: blocker.id,
        answer: '已核实三个种子均为全新测试种子。',
        actor: 'agent',
      })
      assert.throws(
        () => service.setReviewBlockerState({ threadId: blocker.id, resolved: true, actor: 'agent' }),
        (err: any) => err?.code === 'FORBIDDEN',
      )
      assert.throws(
        () => service.approveAndOptionallyLaunch({
          experimentId: expId,
          version: resolvedRev.version,
          contentDigest: resolvedRev.contentDigest,
          idempotencyKey: 'blocker-blocked-1',
          confirmedAuthorizations: reviewAuthorizations(resolvedRev.plan).map(item => item.id),
          actor: 'researcher',
        }),
        (err: any) => err?.code === 'UNRESOLVED_BLOCKERS',
      )

      // 4. Stale contentDigest (old page) -> blocks approval even after resolving blocker
      service.setReviewBlockerState({ threadId: blocker.id, resolved: true, actor: 'researcher' })
      assert.throws(
        () => service.approveAndOptionallyLaunch({
          experimentId: expId,
          version: resolvedRev.version,
          contentDigest: 'stale-old-digest',
          idempotencyKey: 'stale-page-1',
          confirmedAuthorizations: reviewAuthorizations(resolvedRev.plan).map(item => item.id),
          actor: 'researcher',
        }),
        (err: any) => err?.code === 'STALE_REVISION',
      )

      // 5. Unenforceable required hard limit blocks approval
      const badLimitPlan = createPathAPlan({ mode: 'local-process', workingDir: PLUGIN_ROOT })
      const badExp = service.createDraft({
        project: 'hard-limit-check',
        title: '无法强制断网测试',
        plan: {
          ...badLimitPlan,
          scopeAlignment: { aligned: true, resolution: 'accepted_narrowed' },
          originalQuestion: badLimitPlan.actualQuestion,
          budgetAndAuthorization: {
            ...badLimitPlan.budgetAndAuthorization,
            networkAccess: {
              allowed: false,
              enforcement: 'estimated',
              requiredEnforced: true,
              note: '要求强制断网',
            },
          },
        },
        actor: 'agent',
        submitImmediately: true,
      })
      assert.throws(
        () => service.approveAndOptionallyLaunch({
          experimentId: badExp.experiment.id,
          version: 1,
          contentDigest: badExp.revision.contentDigest,
          idempotencyKey: 'bad-limit-1',
          confirmedAuthorizations: reviewAuthorizations(badExp.revision.plan).map(item => item.id),
          actor: 'researcher',
        }),
        (err: any) => err?.code === 'UNENFORCEABLE_HARD_LIMIT',
      )

      // Confirm ZERO batches were created across all rejected attempts!
      assert.equal(store.listBatches(expId).length, 0)
      assert.equal(store.listBatches(badExp.experiment.id).length, 0)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('Authorizations reflect the adapter, paths, retry limits, network and paid services', () => {
    const local = createPathAPlan({ mode: 'local-process', workingDir: '/work', scriptPath: 'task.js', inputDataPath: 'in.json' })
    const items = reviewAuthorizations(local)
    assert.match(items.find(item => item.id === 'read-inputs')!.detail, /in\.json/)
    assert.match(items.find(item => item.id === 'local-process')!.detail, /\/work.*task\.js/)
    assert.match(items.find(item => item.id === 'write-artifacts')!.detail, /plugins-data/)
    assert.ok(items.some(item => item.id === 'retry-io'))
    assert.ok(!items.some(item => ['network', 'extra-cost', 'fixture-simulator'].includes(item.id)))
    const budget = local.budgetAndAuthorization
    const paid = reviewAuthorizations({ ...local, budgetAndAuthorization: {
      ...budget,
      maxAttemptsPerRun: { ...budget.maxAttemptsPerRun, value: 1 },
      networkAccess: { ...budget.networkAccess, allowed: true, note: '仅访问研究服务' },
      extraCost: { expected: true, estimate: '12 元', note: '计算费用' },
    } })
    assert.ok(!paid.some(item => item.id === 'retry-io'))
    assert.match(paid.find(item => item.id === 'network')!.detail, /研究服务/)
    assert.match(paid.find(item => item.id === 'extra-cost')!.detail, /12 元/)
    const fixture = reviewAuthorizations(createPathAPlan({ mode: 'fixture-simulator' }))
    assert.ok(fixture.some(item => item.id === 'fixture-simulator'))
    assert.ok(!fixture.some(item => ['local-process', 'read-inputs', 'read-code'].includes(item.id)))
  })

  it('Plan-only consent covers the actual snapshot reads and freeze, never execution privileges', () => {
    const { dir, store, service } = makeEnv()
    try {
      const base = createPathBGuidedGrowthPlan()
      const plan = {
        ...base,
        scopeAlignment: { ...base.scopeAlignment, resolution: 'accepted_narrowed' as const },
        budgetAndAuthorization: createPathAPlan({ mode: 'fixture-simulator' }).budgetAndAuthorization,
      }
      const items = reviewAuthorizations(plan)
      const ids = items.map(item => item.id)
      assert.deepEqual(ids, ['freeze', 'read-inputs'])
      assert.match(items[1]!.detail, /ggsave/)
      assert.deepEqual(reviewAuthorizations({ ...plan, executionManifest: {
        ...plan.executionManifest, inputs: [],
      } }).map(item => item.id), ['freeze'])
      const { experiment, revision } = service.createDraft({
        project: 'consent', title: '仅冻结方案', plan, workspaceRoot: dir, actor: 'agent', submitImmediately: true,
      })
      const params = {
        experimentId: experiment.id, version: revision.version, contentDigest: revision.contentDigest,
        actor: 'researcher' as const, idempotencyKey: 'plan-only', launch: false,
      }
      assert.throws(() => service.approveAndOptionallyLaunch({ ...params, confirmedAuthorizations: ['freeze'] }),
        { code: 'AUTHORIZATION_MISMATCH' })
      const approved = service.approveAndOptionallyLaunch({ ...params, confirmedAuthorizations: ids })
      assert.equal(approved.batch, null)
      assert.equal(store.listBatches(experiment.id).length, 0)
      assert.ok(store.getRevision(experiment.id, revision.version)?.frozen)
      assert.throws(() => service.approveAndOptionallyLaunch({ ...params, confirmedAuthorizations: ids, contentDigest: 'stale' }),
        { code: 'IDEMPOTENCY_CONFLICT' })
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('T03: Revising seeds from 3 to 5 shows 6 -> 10 run count diff, scaled budget, and preserves comments on old version', () => {
    const { store, service } = makeEnv()
    try {
      const detail = service.seedPathA({ mode: 'fixture-simulator' })
      const expId = detail.experiment.id
      const v2 = detail.selectedRevision

      // Pin a researcher question to v2
      service.addReviewComment({
        experimentId: expId,
        version: 2,
        fieldPath: 'groupsAndSamples.seeds',
        fieldLabel: '随机种子清单',
        capturedValue: [11, 22, 33],
        kind: 'why',
        question: '为什么只用 3 个种子？能否扩大到 5 个种子？',
        actor: 'researcher',
      })

      const v3Plan = createPathAPlan({
        mode: 'fixture-simulator',
        seeds: [11, 22, 33, 44, 55],
      })
      const { revision: v3, diff } = service.revisePlan({
        experimentId: expId,
        nextPlan: v3Plan,
        changeSummary: '追问后将每组种子由 3 个增至 5 个',
        actor: 'agent',
        submitForReview: true,
      })

      assert.equal(v3.version, 3)
      assert.equal(v3.status, 'in_review')
      assert.equal(diff.runCountBefore, 6)
      assert.equal(diff.runCountAfter, 10)
      assert.equal(diff.estimatedMinBefore, 30)
      assert.equal(diff.estimatedMinAfter, 50)
      assert.equal(diff.estimatedMaxBefore, 45)
      assert.equal(diff.estimatedMaxAfter, 75)
      assert.equal(diff.oldVersionCommentsCount, 1)

      // Verify old v2 comments stay pinned to v2 and do not silently move to v3
      const allReviews = store.listReviews(expId)
      assert.equal(allReviews.filter(r => r.version === 2).length, 1)
      assert.equal(allReviews.filter(r => r.version === 3).length, 0)
      assert.equal(v2.plannedRuns.length, 6)
      assert.equal(v3.plannedRuns.length, 10)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('T04: Double-clicking approve & refreshing page produces strictly ONE batch matching the frozen snapshot', async () => {
    const { store, service } = makeEnv()
    try {
      const detail = service.seedPathA({ mode: 'fixture-simulator' })
      const expId = detail.experiment.id
      const rev = service.resolveScopeMismatch({
        experimentId: expId,
        resolution: 'accepted_narrowed',
        actor: 'researcher',
      })

      const first = service.approveAndOptionallyLaunch({
        experimentId: expId,
        version: rev.version,
        contentDigest: rev.contentDigest,
        confirmedAuthorizations: reviewAuthorizations(rev.plan).map(item => item.id),
        idempotencyKey: 'double-click-idem-key',
        actor: 'researcher',
        launch: true,
      })
      // Second call with same idempotencyKey (double click)
      const second = service.approveAndOptionallyLaunch({
        experimentId: expId,
        version: rev.version,
        contentDigest: rev.contentDigest,
        confirmedAuthorizations: reviewAuthorizations(rev.plan).map(item => item.id),
        idempotencyKey: 'double-click-idem-key',
        actor: 'researcher',
        launch: true,
      })
      // Third call simulating refreshed browser tab with fresh idempotencyKey on the exact same frozen revision
      const third = service.approveAndOptionallyLaunch({
        experimentId: expId,
        version: rev.version,
        contentDigest: rev.contentDigest,
        idempotencyKey: 'refreshed-tab-key',
        confirmedAuthorizations: reviewAuthorizations(rev.plan).map(item => item.id),
        actor: 'researcher',
        launch: true,
      })

      assert.equal(first.deduplicated, false)
      assert.equal(second.deduplicated, true)
      assert.equal(third.deduplicated, true)
      assert.equal(first.batch?.id, second.batch?.id)
      assert.equal(first.batch?.id, third.batch?.id)
      assert.equal(store.listBatches(expId).length, 1)
      assert.equal(store.listApprovals(expId).length, 1)

      if (first.batch) {
        await service.executor.waitForBatch(first.batch.id)
      }
      const runs = store.listRuns(first.batch!.id)
      assert.equal(runs.length, 6)
      assert.equal(fs.existsSync(first.approval.snapshotPath), true)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('T05: Replacing/modifying an input file after approval blocks launch before starting any run and lists diffs', async () => {
    const { dir, store, service } = makeEnv()
    try {
      // Copy dataset into temp workspace so we can safely tamper with it after approval
      const tempDatasetPath = path.join(dir, 'dataset.json')
      fs.copyFileSync(
        path.join(PLUGIN_ROOT, 'examples', 'memory-recall-dataset.json'),
        tempDatasetPath,
      )

      const plan = createPathAPlan({
        mode: 'local-process',
        workingDir: PLUGIN_ROOT,
        scriptPath: path.join(PLUGIN_ROOT, 'examples', 'memory-recall-sim.mjs'),
        inputDataPath: tempDatasetPath,
      })
      const alignedPlan = {
        ...plan,
        scopeAlignment: { ...plan.scopeAlignment, resolution: 'accepted_narrowed' as const },
      }

      const { experiment, revision } = service.createDraft({
        project: 'preflight-test',
        title: '启动前输入文件篡改拦截测试',
        workspaceRoot: PLUGIN_ROOT,
        plan: alignedPlan,
        actor: 'agent',
        submitImmediately: true,
      })

      // Approve and freeze snapshot (do NOT launch immediately so we can tamper between approval & launch)
      const { batch } = service.approveAndOptionallyLaunch({
        experimentId: experiment.id,
        version: revision.version,
        contentDigest: revision.contentDigest,
        idempotencyKey: 't05-idem',
        confirmedAuthorizations: reviewAuthorizations(revision.plan).map(item => item.id),
        actor: 'researcher',
        launch: false,
      })
      assert.ok(batch)

      // Tamper with the input dataset file AFTER approval!
      fs.writeFileSync(tempDatasetPath, JSON.stringify({ tampered: true, canonicalRecall: {} }), 'utf8')

      // Launch approved batch -> preflight MUST intercept!
      await service.launchApprovedBatch(batch.id, 'researcher')

      const updatedBatch = store.getBatch(batch.id)!
      assert.equal(updatedBatch.preflightStatus, 'blocked')
      assert.equal(updatedBatch.status, 'failed')
      assert.equal(updatedBatch.preflightDiffs.length, 1)
      assert.equal(updatedBatch.preflightDiffs[0]?.kind, 'input_modified')
      assert.equal(updatedBatch.preflightDiffs[0]?.path, tempDatasetPath)
      assert.equal(updatedBatch.preflightDiffs[0]?.affectedRunKeys.length, 6)

      // ZERO attempts launched!
      assert.equal(store.listAttemptsByBatch(batch.id).length, 0)
      assert.ok(store.listRuns(batch.id).every(r => r.status === 'not_run'))
    } finally {
      service.dispose()
      store.close()
    }
  })
})
