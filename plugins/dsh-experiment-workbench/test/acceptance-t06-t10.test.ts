import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildOfflineExportZip, previewOfflineExport } from '../src/host/exporter.ts'
import { sha256File } from '../src/host/snapshot.ts'
import { WorkbenchService } from '../src/host/service.ts'
import { WorkbenchStore } from '../src/host/store.ts'
import { reviewAuthorizations } from '../src/shared/authorizations.ts'
import { createPathAPlan } from '../src/shared/seeds.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDirs: string[] = []

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-exp-wb-t06-'))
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

describe('PRD Acceptance T06–T10: Faults, Path A Real Runner, Archive/Branch, Offline ZIP, Path B', () => {
  it('T06: OOM pauses queue without silent param changes; transient I/O retries with same config; stop confirms exit; restart marks needs_verification', async () => {
    const { dir, store, service } = makeEnv()
    try {
      // --- 6A: OOM injection ---
      const baseOomPlan = createPathAPlan({ mode: 'fixture-simulator' })
      const oomPlan = {
        ...baseOomPlan,
        scopeAlignment: { ...baseOomPlan.scopeAlignment, resolution: 'accepted_narrowed' as const },
        executionManifest: {
          ...baseOomPlan.executionManifest,
          fixtureConfig: {
            ...baseOomPlan.executionManifest.fixtureConfig,
            perRunBehaviors: {
              'B_seed-11': { failMode: 'oom' as const, delayMs: 5 },
            },
          },
        },
      }
      const oomExp = service.createDraft({
        project: 'fault-tests',
        title: 'OOM 注入测试',
        plan: oomPlan,
        actor: 'agent',
        submitImmediately: true,
      })
      const oomAppr = service.approveAndOptionallyLaunch({
        experimentId: oomExp.experiment.id,
        version: 1,
        contentDigest: oomExp.revision.contentDigest,
        idempotencyKey: 't06-oom',
        confirmedAuthorizations: reviewAuthorizations(oomExp.revision.plan).map(item => item.id),
        actor: 'researcher',
        launch: true,
      })
      await service.executor.waitForBatch(oomAppr.batch!.id)
      const oomBatch = store.getBatch(oomAppr.batch!.id)!
      const oomRuns = store.listRuns(oomBatch.id)
      const oomAttempts = store.listAttemptsByBatch(oomBatch.id)

      assert.equal(oomBatch.status, 'paused_queue')
      assert.equal(oomRuns[0]?.status, 'succeeded') // A_seed-11 data preserved!
      assert.equal(oomRuns[1]?.status, 'failed')    // B_seed-11 failed with OOM
      assert.equal(oomAttempts.find(a => a.runId === oomRuns[1]?.id)?.status, 'oom')
      // Remaining 4 runs stayed pending (not silently retried with halved batch size!)
      assert.equal(oomRuns.filter(r => r.status === 'pending').length, 4)

      // --- 6B: Transient I/O retry (same config, retry does NOT increase independent sample count) ---
      const retryPlan = {
        ...baseOomPlan,
        scopeAlignment: { ...baseOomPlan.scopeAlignment, resolution: 'accepted_narrowed' as const },
        executionManifest: {
          ...baseOomPlan.executionManifest,
          fixtureConfig: {
            ...baseOomPlan.executionManifest.fixtureConfig,
            perRunBehaviors: {
              'A_seed-11': { failMode: 'transient_io' as const, failAttempts: 1, delayMs: 5 },
            },
          },
        },
      }
      const retryExp = service.createDraft({
        project: 'fault-tests',
        title: '临时读取失败有限重试测试',
        plan: retryPlan,
        actor: 'agent',
        submitImmediately: true,
      })
      const retryAppr = service.approveAndOptionallyLaunch({
        experimentId: retryExp.experiment.id,
        version: 1,
        contentDigest: retryExp.revision.contentDigest,
        idempotencyKey: 't06-retry',
        confirmedAuthorizations: reviewAuthorizations(retryExp.revision.plan).map(item => item.id),
        actor: 'researcher',
        launch: true,
      })
      await service.executor.waitForBatch(retryAppr.batch!.id)
      const retryDetail = service.getExperimentDetail(retryExp.experiment.id)
      assert.equal(retryDetail.activeBatch?.status, 'completed')
      assert.equal(retryDetail.report?.completion.totalAttempts, 7) // 6 runs + 1 retry attempt
      assert.equal(retryDetail.report?.completion.succeeded, 6)     // still 6 independent samples!
      assert.equal(retryDetail.report?.completePairsCount, 3)

      // --- 6C: Real OS process Immediate Stop confirms process exit ---
      const slowPlan = createPathAPlan({
        mode: 'local-process',
        workingDir: PLUGIN_ROOT,
        scriptPath: path.join(PLUGIN_ROOT, 'examples', 'memory-recall-sim.mjs'),
        inputDataPath: path.join(PLUGIN_ROOT, 'examples', 'memory-recall-dataset.json'),
      })
      const slowExp = service.createDraft({
        project: 'fault-tests',
        title: '真实进程立即停止测试',
        workspaceRoot: PLUGIN_ROOT,
        plan: {
          ...slowPlan,
          scopeAlignment: { ...slowPlan.scopeAlignment, resolution: 'accepted_narrowed' as const },
          executionManifest: {
            ...slowPlan.executionManifest,
            argsTemplate: [...slowPlan.executionManifest.argsTemplate, '--simulate-delay-ms', '4000'],
          },
        },
        actor: 'agent',
        submitImmediately: true,
      })
      const slowAppr = service.approveAndOptionallyLaunch({
        experimentId: slowExp.experiment.id,
        version: 1,
        contentDigest: slowExp.revision.contentDigest,
        idempotencyKey: 't06-stop',
        confirmedAuthorizations: reviewAuthorizations(slowExp.revision.plan).map(item => item.id),
        actor: 'researcher',
        launch: true,
      })
      // Wait briefly for child process to start
      await new Promise(r => setTimeout(r, 250))
      const stoppedBatch = await service.executor.requestStopBatch(slowAppr.batch!.id)
      assert.equal(stoppedBatch.status, 'stopped')
      const stoppedAttempts = store.listAttemptsByBatch(stoppedBatch.id)
      assert.ok(stoppedAttempts.length >= 1)
      assert.equal(stoppedAttempts[0]?.processExitConfirmed, true)

      // --- 6D: Real process omitting effective config MUST be marked unverified_in_program ---
      const unverifiedExp = service.createDraft({
        project: 'fault-tests',
        title: '程序内未核实测试',
        workspaceRoot: PLUGIN_ROOT,
        plan: {
          ...slowPlan,
          scopeAlignment: { ...slowPlan.scopeAlignment, resolution: 'accepted_narrowed' as const },
          groupsAndSamples: { ...slowPlan.groupsAndSamples, seeds: [11], replicatesPerGroup: 1 },
          executionManifest: {
            ...slowPlan.executionManifest,
            argsTemplate: [...slowPlan.executionManifest.argsTemplate, '--simulate-delay-ms', '10', '--omit-effective-config'],
          },
        },
        actor: 'agent',
        submitImmediately: true,
      })
      const unvAppr = service.approveAndOptionallyLaunch({
        experimentId: unverifiedExp.experiment.id,
        version: 1,
        contentDigest: unverifiedExp.revision.contentDigest,
        idempotencyKey: 't06-unverified',
        confirmedAuthorizations: reviewAuthorizations(unverifiedExp.revision.plan).map(item => item.id),
        actor: 'researcher',
        launch: true,
      })
      await service.executor.waitForBatch(unvAppr.batch!.id)
      const unvRuns = store.listRuns(unvAppr.batch!.id)
      assert.equal(unvRuns.length, 2)
      for (const r of unvRuns) {
        assert.equal(r.status, 'succeeded')
        assert.equal(r.configVerification, 'unverified_in_program') // NEVER verified_match!
      }

      // --- 6E: Plugin restart / lost heartbeat marks running batch as needs_verification ---
      // Simulate an in-flight running batch persisted right before crash/restart
      store.updateBatch({ ...oomBatch, status: 'running', endedAt: null })
      service.dispose()
      store.close()

      const store2 = new WorkbenchStore(dir)
      const service2 = new WorkbenchService({ store: store2, pluginRootDir: PLUGIN_ROOT })
      try {
        const recovered = store2.getBatch(oomBatch.id)!
        assert.equal(recovered.status, 'needs_verification')
        assert.equal(service2.executor.isBatchActive(oomBatch.id), false) // Did NOT auto-rerun!
        const verified = service2.executor.verifyNeedsVerificationBatch(oomBatch.id)
        assert.equal(verified.batch.status, 'partially_completed')
      } finally {
        service2.dispose()
        store2.close()
      }
    } catch (err) {
      service.dispose()
      store.close()
      throw err
    }
  })

  it('T07 + Path A Real Local Runner: Complete (+2 pp, preserves seed 22 reversal), missing B seed 33 (inconclusive, never 0), and 6 real local Node runs with clickable provenance', async () => {
    const { store, service } = makeEnv()
    try {
      // 1. Real local zero-GPU runner (examples/memory-recall-sim.mjs) — 2 periods x 3 seeds = 6 real files!
      const localSeed = service.seedPathA({ mode: 'local-process' })
      const resolved = service.resolveScopeMismatch({
        experimentId: localSeed.experiment.id,
        resolution: 'accepted_narrowed',
        actor: 'researcher',
      })
      const appr = service.approveAndOptionallyLaunch({
        experimentId: localSeed.experiment.id,
        version: resolved.version,
        contentDigest: resolved.contentDigest,
        idempotencyKey: 't07-local-runner',
        confirmedAuthorizations: reviewAuthorizations(resolved.plan).map(item => item.id),
        actor: 'researcher',
        launch: true,
      })
      await service.executor.waitForBatch(appr.batch!.id)

      const detail = service.getExperimentDetail(localSeed.experiment.id)
      const report = detail.report!

      assert.equal(detail.activeBatch?.status, 'completed')
      assert.equal(detail.runs.length, 6)
      assert.ok(detail.runs.every(r => r.status === 'succeeded' && r.configVerification === 'verified_match'))

      // Exact Path A numbers: (+4 - 1 + 3) / 3 = +2 percentage points
      assert.equal(report.completePairsCount, 3)
      assert.equal(report.primaryAggregate.value, 2)
      assert.equal(report.primaryAggregate.decisionOutcome, 'met')
      assert.deepEqual(report.primaryAggregate.reversedPairKeys, ['seed-22'])
      assert.ok(report.primaryAggregate.caveats.some(c => c.includes('种子 22') && c.includes('不得据此宣称')))

      // Clickable primary claim points back to all 6 raw runs, attempts, and on-disk metric files!
      const primaryClaim = report.claims.find(c => c.id.startsWith('claim-obs-primary'))!
      assert.ok(primaryClaim)
      assert.equal(primaryClaim.inputs.length, 6)
      assert.ok(primaryClaim.formula?.includes('(4 + (-1) + 3) / 3 = +2'))
      for (const inp of primaryClaim.inputs) {
        assert.ok(inp.runId)
        assert.ok(inp.attemptId)
        assert.ok(inp.evidenceId)
        const ev = detail.evidence.find(e => e.id === inp.evidenceId)!
        assert.ok(ev.path && fs.existsSync(ev.path))
        assert.ok(ev.sha256)
      }

      // 2. Delete/exclude B group seed 33 -> only 2 complete pairs, decision MUST be inconclusive (NEVER 0!)
      const bSeed33Run = detail.runs.find(r => r.runKey === 'B_seed-33')!
      service.excludeRun({
        runId: bSeed33Run.id,
        reason: '测试删除 B 组种子 33 后的缺对不判定规则',
        actor: 'researcher',
      })
      const afterMissing = service.getExperimentDetail(localSeed.experiment.id)
      const missingReport = afterMissing.report!

      assert.equal(missingReport.completePairsCount, 2)
      assert.equal(missingReport.primaryAggregate.decisionOutcome, 'inconclusive')
      assert.match(missingReport.primaryAggregate.decisionText, /仅 2\/3 对完整.*暂不可作出判定/)
      const seed33Row = missingReport.pairedRows.find(r => r.pairKey === 'seed-33')!
      assert.equal(seed33Row.treatmentValue, null) // NEVER 0!
      assert.equal(seed33Row.diff, null)
      assert.equal(seed33Row.complete, false)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('T08 + T09: Archive is read-only with append-only notes; branch highlights diff with zero inherited approval; offline ZIP passes unzip & SHA-256 checks without DSH', async () => {
    const { dir, store, service } = makeEnv()
    try {
      const seeded = service.seedPathA({ mode: 'fixture-simulator' })
      const resolved = service.resolveScopeMismatch({
        experimentId: seeded.experiment.id,
        resolution: 'accepted_narrowed',
        actor: 'researcher',
      })
      const appr = service.approveAndOptionallyLaunch({
        experimentId: seeded.experiment.id,
        version: resolved.version,
        contentDigest: resolved.contentDigest,
        idempotencyKey: 't08-run',
        confirmedAuthorizations: reviewAuthorizations(resolved.plan).map(item => item.id),
        actor: 'researcher',
        launch: true,
      })
      await service.executor.waitForBatch(appr.batch!.id)

      // Archive experiment with researcher opinion
      service.archiveExperiment({
        experimentId: seeded.experiment.id,
        summary: '初筛恰好达标 +2 pp，但种子 22 反向且缺少无记忆对照，先归档再分支扩大种子。',
        actor: 'researcher',
      })

      // Archived experiment rejects mutations
      assert.throws(
        () => service.revisePlan({
          experimentId: seeded.experiment.id,
          nextPlan: resolved.plan,
          changeSummary: '尝试篡改归档',
          actor: 'researcher',
        }),
        (err: any) => err?.code === 'EXPERIMENT_ARCHIVED',
      )

      // Append-only note succeeds
      service.appendArchiveNote({
        experimentId: seeded.experiment.id,
        content: '补充：团队评审同意下一步先做 10 种子与等计算量对照。',
        actor: 'researcher',
      })

      const archivedBeforeBranch = service.getExperimentDetail(seeded.experiment.id)
      assert.equal(archivedBeforeBranch.archiveNotes.length, 2)

      // Branch from archived experiment modifying update_period 32 -> 64
      const modifiedPlan = structuredClone(resolved.plan)
      const groups = modifiedPlan.groupsAndSamples.groups.map(g =>
        g.id === 'B' ? { ...g, changedVariables: { update_period: 64 } } : g,
      )
      const branched = service.reproduceOrBranch({
        sourceExperimentId: seeded.experiment.id,
        sourceVersion: 2,
        kind: 'branch',
        changeSummary: '将 B 组周期从 32 调整为 64 探索更慢更新',
        modifiedPlan: {
          ...modifiedPlan,
          groupsAndSamples: { ...modifiedPlan.groupsAndSamples, groups, plannedRuns: undefined },
        },
        actor: 'researcher',
      })

      const branchDetail = service.getExperimentDetail(branched.experiment.id)
      assert.equal(branchDetail.experiment.parentExperimentId, seeded.experiment.id)
      assert.equal(branchDetail.experiment.parentVersion, 2)
      assert.equal(branchDetail.approvals.length, 0) // NO inherited approval!
      assert.equal(branchDetail.approvalGate.canApprove, false) // Still draft!
      assert.ok(branchDetail.parentDiff && branchDetail.parentDiff.fieldDiffs.length > 0)

      // Original archived report remains completely unchanged!
      const archivedAfterBranch = service.getExperimentDetail(seeded.experiment.id)
      assert.equal(archivedAfterBranch.report?.primaryAggregate.value, 2)
      assert.equal(archivedAfterBranch.experiment.status, 'archived')

      // --- T09: Offline ZIP Export ---
      const preview = previewOfflineExport(archivedAfterBranch)
      assert.ok(preview.files.some(f => f.relativePath === 'README.md'))
      assert.ok(preview.files.some(f => f.relativePath === 'runs/metrics.csv'))
      assert.ok(preview.files.some(f => f.relativePath === 'CHECKSUMS.sha256'))
      assert.ok(preview.excluded.some(e => e.target.includes('credentials')))

      const { filename, buffer } = buildOfflineExportZip(archivedAfterBranch)
      const zipPath = path.join(dir, filename)
      const extractDir = path.join(dir, 'extracted-offline')
      fs.writeFileSync(zipPath, buffer)
      fs.mkdirSync(extractDir, { recursive: true })

      // Validate ZIP integrity & extract with standard OS `unzip` (zero DSH dependency!)
      execFileSync('unzip', ['-q', zipPath, '-d', extractDir])

      const readme = fs.readFileSync(path.join(extractDir, 'README.md'), 'utf8')
      const planSummaryMd = fs.readFileSync(path.join(extractDir, 'plan', 'plan-summary.md'), 'utf8')
      const revisionHistoryMd = fs.readFileSync(path.join(extractDir, 'plan', 'revision-history.md'), 'utf8')
      const timelineMd = fs.readFileSync(path.join(extractDir, 'process', 'timeline.md'), 'utf8')
      const auditJson = JSON.parse(fs.readFileSync(path.join(extractDir, 'process', 'audit.json'), 'utf8'))
      const reportMd = fs.readFileSync(path.join(extractDir, 'report', 'report.md'), 'utf8')
      const metricsCsv = fs.readFileSync(path.join(extractDir, 'runs', 'metrics.csv'), 'utf8')
      const checksums = fs.readFileSync(path.join(extractDir, 'CHECKSUMS.sha256'), 'utf8')

      assert.match(readme, /慢速记忆/)
      assert.match(readme, /process\/timeline\.md/)
      assert.match(readme, /已逐项确认 \d+ 项授权/)
      // 5-chapter review plan summary & newly added structured fields
      assert.match(planSummaryMd, /## 01 研究问题/)
      assert.match(planSummaryMd, /## 02 实验概述/)
      assert.match(planSummaryMd, /## 03 先前实验与研究依据/)
      assert.match(planSummaryMd, /## 04 实验方法/)
      assert.match(planSummaryMd, /## 05 预算与授权/)
      assert.match(planSummaryMd, /比较两种慢速记忆更新周期/) // design.purpose
      assert.match(planSummaryMd, /预期结果/)
      assert.match(planSummaryMd, /失败条件/)
      assert.match(planSummaryMd, /内存峰值与磁盘占用尚未估算/) // resourceEstimate
      assert.match(planSummaryMd, /批准时逐项确认的授权条款/)
      assert.match(planSummaryMd, /冻结当前方案并保存审批快照/)
      assert.match(revisionHistoryMd, /已逐项确认授权/)
      // Full chronological process audit & historical consent
      assert.match(timelineMd, /完整事件时间线/)
      assert.match(timelineMd, /plan\.approved/)
      assert.match(timelineMd, /experiment\.archived/)
      assert.equal(auditJson.experiment.id, seeded.experiment.id)
      assert.equal('workspaceRoot' in auditJson.experiment, false)
      assert.equal('sourceSessionId' in auditJson.experiment, false)
      assert.equal(auditJson.approvals.length, 1)
      assert.equal(auditJson.approvals[0].consentRecordSource, 'event')
      assert.deepEqual(
        auditJson.approvals[0].confirmedAuthorizations,
        reviewAuthorizations(resolved.plan).map(item => item.id),
      )
      assert.equal(auditJson.approvals[0].authorizationItems.length, reviewAuthorizations(resolved.plan).length)
      assert.ok(auditJson.events.length >= 10)
      assert.ok(auditJson.events.findIndex((e: any) => e.eventType === 'plan.approved') < auditJson.events.findIndex((e: any) => e.eventType === 'experiment.archived'))
      // Report includes secondary metrics, consent summary, and primary calculation
      assert.match(reportMd, /\(4 \+ \(-1\) \+ 3\) \/ 3 = \+2/)
      assert.match(reportMd, /次指标分组汇总/)
      assert.match(reportMd, /慢速状态更新次数/)
      assert.match(reportMd, /逐项确认授权/)
      assert.match(metricsCsv, /A_seed-11.*70/)
      assert.match(metricsCsv, /B_seed-22.*74/)

      // Verify EVERY file listed in CHECKSUMS.sha256 matches its exact extracted SHA-256 and uses relative paths!
      const lines = checksums.trim().split('\n')
      assert.ok(lines.length >= 10)
      for (const line of lines) {
        const [expectedHash, relPath] = line.split(/\s{2,}/)
        assert.ok(relPath && !relPath.startsWith('/') && !relPath.includes('..'))
        const actual = sha256File(path.join(extractDir, relPath))
        assert.equal(actual.exists, true, `Missing extracted file: ${relPath}`)
        assert.equal(actual.sha256, expectedHash, `SHA-256 mismatch for ${relPath}`)
      }
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('T10: Path B (Guided Growth) expresses maps, save hashes, player cohort isolation, 2x2 branch & offline export without core schema changes', () => {
    const { dir, store, service } = makeEnv()
    try {
      const { main, roadBranch, playerBatch } = service.seedPathB({ includeBranches: true })
      assert.ok(roadBranch && playerBatch)

      // Main Path B stays draft because engine configurability is unverified
      assert.equal(main.experiment.status, 'draft')
      assert.equal(main.selectedRevision.plan.executionManifest.adapter, 'plan-only')
      const domainKeys = main.selectedRevision.plan.domainSupplement.fields.map(f => f.key)
      for (const requiredKey of ['engine_config_verified', 'game_session_id', 'game_build_commit', 'map_id', 'save_id', 'save_sha256', 'platform', 'key_turn_checkpoints', 'player_cohort_note']) {
        assert.ok(domainKeys.includes(requiredKey), `Missing Path B domain field: ${requiredKey}`)
      }
      assert.match(main.selectedRevision.plan.decisionRules.primaryMetric.undefinedCondition ?? '', /< 2/)
      assert.ok(main.selectedRevision.plan.decisionRules.secondaryMetrics.some(m => m.key === 'building_count'))

      // 2x2 Road Connectivity × Distance branch has 4 groups x 3 seeds = 12 runs, inherits ZERO approvals
      assert.equal(roadBranch.experiment.parentExperimentId, main.experiment.id)
      assert.equal(roadBranch.selectedRevision.plannedRuns.length, 12)
      assert.equal(roadBranch.approvals.length, 0)
      assert.ok(roadBranch.parentDiff && roadBranch.parentDiff.fieldDiffs.length > 0)

      // Player playtest batch isolates anonymous participants & counterbalanced order
      assert.equal(playerBatch.experiment.parentExperimentId, main.experiment.id)
      assert.ok(playerBatch.selectedRevision.plan.domainSupplement.fields.some(f => f.key === 'player_protocol'))

      // Offline ZIP works cleanly for Path B even without running the game engine!
      const { buffer } = buildOfflineExportZip(roadBranch)
      const zipPath = path.join(dir, 'guided-growth.zip')
      const extractDir = path.join(dir, 'guided-growth-out')
      fs.writeFileSync(zipPath, buffer)
      fs.mkdirSync(extractDir, { recursive: true })
      execFileSync('unzip', ['-q', zipPath, '-d', extractDir])

      const reportMd = fs.readFileSync(path.join(extractDir, 'report', 'report.md'), 'utf8')
      const planSummaryMd = fs.readFileSync(path.join(extractDir, 'plan', 'plan-summary.md'), 'utf8')
      const revisionHistoryMd = fs.readFileSync(path.join(extractDir, 'plan', 'revision-history.md'), 'utf8')
      const auditJson = JSON.parse(fs.readFileSync(path.join(extractDir, 'process', 'audit.json'), 'utf8'))
      assert.match(reportMd, /建筑总数/)
      assert.match(reportMd, /save-gg-turn0-baseline/)
      assert.match(reportMd, /竞争解释/)
      // Branched experiment preserves lineage & parentDiff and marks pending authorizations as unapproved
      assert.match(planSummaryMd, new RegExp(`分支自 \`${main.experiment.id}\` v1`))
      assert.match(planSummaryMd, /尚未批准/)
      assert.match(planSummaryMd, /\[待确认\]/)
      assert.match(revisionHistoryMd, /来源实验与父版本差异/)
      assert.equal(auditJson.experiment.parentExperimentId, main.experiment.id)
      assert.equal(auditJson.experiment.branchKind, 'branch')
      assert.ok(auditJson.parentDiff && auditJson.parentDiff.fieldDiffs.length > 0)
    } finally {
      service.dispose()
      store.close()
    }
  })

  it('Export ZIP reflects evidence exclusions/missing files in Markdown, aligns version with executed batch, and never fabricates missing historical consent', async () => {
    const { dir, store, service } = makeEnv()
    try {
      const localSeed = service.seedPathA({ mode: 'local-process' })
      const resolved = service.resolveScopeMismatch({
        experimentId: localSeed.experiment.id,
        resolution: 'accepted_narrowed',
        actor: 'researcher',
      })
      const appr = service.approveAndOptionallyLaunch({
        experimentId: localSeed.experiment.id,
        version: resolved.version,
        contentDigest: resolved.contentDigest,
        idempotencyKey: 'export-consistency-1',
        confirmedAuthorizations: reviewAuthorizations(resolved.plan).map(item => item.id),
        actor: 'researcher',
        launch: true,
      })
      await service.executor.waitForBatch(appr.batch!.id)

      // Exclude one run to verify anomaly/exclusion visibility in report.md
      const afterRun = service.getExperimentDetail(localSeed.experiment.id)
      const bSeed33 = afterRun.runs.find(r => r.runKey === 'B_seed-33')!
      service.excludeRun({ runId: bSeed33.id, reason: '人工复核排除该运行', actor: 'researcher' })

      // Remove one on-disk evidence file & inject a sensitive-named evidence entry to test ordering in README/reproduction/report
      const firstLog = afterRun.evidence.find(e => e.kind === 'log' && e.path)!
      fs.rmSync(firstLog.path!, { force: true })
      const secretPath = path.join(dir, 'api_token_secret.txt')
      fs.writeFileSync(secretPath, 'should-not-be-exported', 'utf8')
      store.insertEvidence({
        id: 'ev-secret-test',
        experimentId: localSeed.experiment.id,
        batchId: appr.batch!.id,
        runId: null,
        attemptId: null,
        kind: 'artifact',
        label: '敏感凭据测试文件',
        path: secretPath,
        sha256: null,
        sizeBytes: 22,
        metricPointer: null,
        missingReason: null,
        createdAt: new Date().toISOString(),
      })

      // Create an unexecuted v3 draft AFTER v2 batch ran -> export must align plan/runs/report on v2 while revision-history keeps v3
      service.revisePlan({
        experimentId: localSeed.experiment.id,
        nextPlan: createPathAPlan({ mode: 'local-process', seeds: [11, 22, 33, 44] }),
        changeSummary: '新增 v3 草案（尚未执行）',
        actor: 'agent',
        submitForReview: false,
      })

      const detailWithV3 = service.getExperimentDetail(localSeed.experiment.id)
      const { buffer, preview } = buildOfflineExportZip(detailWithV3)
      assert.equal(preview.version, 2)
      assert.ok(preview.files.some(f => f.relativePath === 'plan/plan-v2.json'))
      assert.ok(!preview.files.some(f => f.relativePath === 'plan/plan-v3.json'))
      assert.ok(!preview.files.some(f => f.relativePath.includes('api_token_secret')))

      const zipPath = path.join(dir, 'consistency.zip')
      const extractDir = path.join(dir, 'consistency-out')
      fs.writeFileSync(zipPath, buffer)
      fs.mkdirSync(extractDir, { recursive: true })
      execFileSync('unzip', ['-q', zipPath, '-d', extractDir])

      const readme = fs.readFileSync(path.join(extractDir, 'README.md'), 'utf8')
      const reproMd = fs.readFileSync(path.join(extractDir, 'environment', 'reproduction.md'), 'utf8')
      const reportMd = fs.readFileSync(path.join(extractDir, 'report', 'report.md'), 'utf8')
      const revHistory = fs.readFileSync(path.join(extractDir, 'plan', 'revision-history.md'), 'utf8')
      const manifest = JSON.parse(fs.readFileSync(path.join(extractDir, 'MANIFEST.json'), 'utf8'))

      assert.equal(manifest.version, 2)
      assert.equal(manifest.latestVersion, 3)
      // Evidence-level missing & excluded items MUST appear in README.md and reproduction.md (not only MANIFEST.json)
      assert.match(readme, /api_token_secret\.txt/)
      assert.match(readme, /证据文件在磁盘缺失/)
      assert.match(reproMd, /证据文件在磁盘缺失/)
      // Report reflects excluded run & evidence table with relative paths and statuses
      assert.match(reportMd, /人工复核排除该运行/)
      assert.match(reportMd, /证据产物清单/)
      assert.match(reportMd, /已排除/)
      assert.match(reportMd, /磁盘缺失/)
      assert.match(revHistory, /## v3/)

      // Verify historical consent invariant: if approval event & snapshot lack historical items, never fabricate them
      fs.rmSync(appr.approval.snapshotPath, { force: true })
      const strippedDetail = {
        ...detailWithV3,
        events: detailWithV3.events.filter(e => e.eventType !== 'plan.approved'),
      }
      const { buffer: strippedBuf } = buildOfflineExportZip(strippedDetail)
      const strippedZip = path.join(dir, 'stripped.zip')
      const strippedOut = path.join(dir, 'stripped-out')
      fs.writeFileSync(strippedZip, strippedBuf)
      fs.mkdirSync(strippedOut, { recursive: true })
      execFileSync('unzip', ['-q', strippedZip, '-d', strippedOut])
      const strippedPlanMd = fs.readFileSync(path.join(strippedOut, 'plan', 'plan-summary.md'), 'utf8')
      const strippedAudit = JSON.parse(fs.readFileSync(path.join(strippedOut, 'process', 'audit.json'), 'utf8'))
      assert.match(strippedPlanMd, /未找到历史逐项授权记录/)
      assert.equal(strippedAudit.approvals[0].consentRecordSource, 'missing')
      assert.equal(strippedAudit.approvals[0].authorizationItems, null)
    } finally {
      service.dispose()
      store.close()
    }
  })
})
