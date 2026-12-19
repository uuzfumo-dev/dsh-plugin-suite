/**
 * Local serial batch executor (`local-process` + `fixture-simulator`).
 *
 * Security & methodological invariants:
 * - Accepts ONLY a persisted approved `batchId`; reads invocations EXCLUSIVELY from the frozen
 *   approval snapshot (never accepts launch-time command overrides).
 * - Performs pre-flight SHA-256 & git verification before starting ANY run (T05).
 * - Never silently alters parameters on failure/OOM (T06).
 * - Only retries transient I/O errors when explicitly authorized in frozen plan, with identical config.
 * - Marks effective config as `unverified_in_program` unless the experiment program explicitly
 *   reports its effective parameters back (PRD Section 4.1).
 * - Immediate Stop confirms OS process exit before transitioning batch status to `stopped` (PRD Section 4.2).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { canonicalJson, toLosslessJson } from '../shared/plan-utils.ts'
import type {
  AttemptRecord,
  Batch,
  ConfigDiffItem,
  ConfigVerificationStatus,
  ExecutionManifestSnapshot,
  FrozenRunInvocation,
  JsonValue,
  PlanRevision,
  RunRecord,
  WorkbenchEvent,
} from '../shared/types.ts'
import { sha256File, verifyPreflightAgainstSnapshot } from './snapshot.ts'
import type { WorkbenchStore } from './store.ts'

const OOM_PATTERNS = [
  /cuda\s+out\s+of\s+memory/i,
  /outofmemoryerror/i,
  /out\s+of\s+memory/i,
  /\boom\b/i,
  /enomem/i,
  /memory\s+allocation\s+failed/i,
]

const TRANSIENT_IO_PATTERNS = [
  /\beagain\b/i,
  /\bebusy\b/i,
  /\betimedout\b/i,
  /transient.*read/i,
  /temporary\s+read\s+failure/i,
  /temporarily\s+unavailable/i,
]

function isOomFailure(stderr: string, exitCode: number | null): boolean {
  if (exitCode === 137) return true
  return OOM_PATTERNS.some(re => re.test(stderr))
}

function isTransientIoFailure(stderr: string, exitCode: number | null): boolean {
  if (exitCode === 75) return true
  return TRANSIENT_IO_PATTERNS.some(re => re.test(stderr))
}

function tailString(text: string, maxChars = 4000): string {
  if (text.length <= maxChars) return text
  return text.slice(text.length - maxChars)
}

export function comparePlannedVsEffectiveParams(
  planned: Readonly<Record<string, JsonValue>>,
  effective: Readonly<Record<string, JsonValue>> | null,
): { status: ConfigVerificationStatus; diffs: ConfigDiffItem[] } {
  if (!effective || typeof effective !== 'object') {
    // PRD Section 4.1: If only launch args are known, MUST mark "unverified_in_program", NEVER "verified_match"
    return { status: 'unverified_in_program', diffs: [] }
  }
  const diffs: ConfigDiffItem[] = []
  for (const [key, plannedVal] of Object.entries(planned)) {
    const effVal = effective[key]
    if (effVal === undefined) {
      diffs.push({ key, planned: plannedVal, effective: null })
      continue
    }
    if (canonicalJson(plannedVal) !== canonicalJson(effVal)) {
      diffs.push({ key, planned: plannedVal, effective: effVal })
    }
  }
  return {
    status: diffs.length === 0 ? 'verified_match' : 'mismatch',
    diffs,
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err: any) {
    return err?.code === 'EPERM'
  }
}

function terminateProcessTree(child: ChildProcess, graceMs = 1200): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    const pid = child.pid
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(killTimer)
      clearTimeout(fallbackTimer)
      resolve()
    }
    child.once('close', finish)
    child.once('exit', finish)

    if (pid) {
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {
        try {
          child.kill('SIGTERM')
        } catch {
          // ignore
        }
      }
    } else {
      try {
        child.kill('SIGTERM')
      } catch {
        // ignore
      }
    }

    const killTimer = setTimeout(() => {
      if (done) return
      if (pid) {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          try {
            child.kill('SIGKILL')
          } catch {
            // ignore
          }
        }
      } else {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }
    }, graceMs)

    const fallbackTimer = setTimeout(() => {
      finish()
    }, graceMs + 2500)
  })
}

interface ActiveBatchControl {
  batchId: string
  pauseRequested: boolean
  stopRequested: boolean
  activeChild: ChildProcess | null
  activeStopAbort: AbortController | null
  completionPromise: Promise<void>
  stopConfirmResolvers: Array<() => void>
}

export interface ExecutorHooks {
  readonly onEvent?: (event: WorkbenchEvent) => void
  readonly onBatchFinalized?: (batchId: string) => void
}

export class LocalBatchExecutor {
  private readonly store: WorkbenchStore
  private readonly hooks: ExecutorHooks
  private readonly activeBatches = new Map<string, ActiveBatchControl>()
  private readonly fixtureAttemptsSeen = new Map<string, number>()

  constructor(store: WorkbenchStore, hooks: ExecutorHooks = {}) {
    this.store = store
    this.hooks = hooks
  }

  private emitEvent(event: WorkbenchEvent): void {
    this.store.insertEvent(event)
    try {
      this.hooks.onEvent?.(event)
    } catch {
      // Event listeners must never break execution state machine
    }
  }

  isBatchActive(batchId: string): boolean {
    return this.activeBatches.has(batchId)
  }

  async waitForBatch(batchId: string): Promise<void> {
    const active = this.activeBatches.get(batchId)
    if (active) {
      await active.completionPromise
    }
  }

  /**
   * Launch an already-approved, already-created batch asynchronously.
   * Safe against duplicate calls (returns existing active promise if already running).
   */
  startBatch(batchId: string): Promise<void> {
    const existing = this.activeBatches.get(batchId)
    if (existing) return existing.completionPromise

    const control: ActiveBatchControl = {
      batchId,
      pauseRequested: false,
      stopRequested: false,
      activeChild: null,
      activeStopAbort: null,
      completionPromise: Promise.resolve(),
      stopConfirmResolvers: [],
    }
    this.activeBatches.set(batchId, control)

    control.completionPromise = this.runBatchLoop(batchId, control)
      .catch((err) => {
        const batch = this.store.getBatch(batchId)
        if (batch && (batch.status === 'running' || batch.status === 'pending')) {
          const now = new Date().toISOString()
          this.store.transaction(() => {
            this.store.updateBatch({
              ...batch,
              status: 'failed',
              endedAt: now,
              exitReason: `执行器内部异常：${err instanceof Error ? err.message : String(err)}`,
            })
            const exp = this.store.getExperiment(batch.experimentId)
            if (exp && exp.status !== 'archived') {
              this.store.updateExperiment({ ...exp, status: 'completed', updatedAt: now })
            }
            this.emitEvent({
              id: crypto.randomUUID(),
              experimentId: batch.experimentId,
              version: batch.version,
              batchId: batch.id,
              runId: null,
              attemptId: null,
              timestamp: now,
              actor: 'executor',
              eventType: 'batch.ended',
              targetType: 'batch',
              targetId: batch.id,
              summary: `批次 ${batch.id} 异常终止：${err instanceof Error ? err.message : String(err)}`,
              payload: { status: 'failed' },
            })
          })
        }
      })
      .finally(() => {
        this.activeBatches.delete(batchId)
        for (const resolve of control.stopConfirmResolvers) resolve()
        try {
          this.hooks.onBatchFinalized?.(batchId)
        } catch {
          // ignore
        }
      })

    return control.completionPromise
  }

  /**
   * Pause queue after current run finishes (PRD Section 4.2 & 4.3).
   */
  requestPauseQueue(batchId: string): Batch {
    const batch = this.store.getBatch(batchId)
    if (!batch) throw new Error(`Batch not found: ${batchId}`)
    const now = new Date().toISOString()
    const control = this.activeBatches.get(batchId)
    if (control) {
      control.pauseRequested = true
    }
    const updated: Batch = {
      ...batch,
      pauseQueueRequestedAt: batch.pauseQueueRequestedAt ?? now,
      status: batch.status === 'pending' ? 'paused_queue' : batch.status,
    }
    this.store.transaction(() => {
      this.store.updateBatch(updated)
      this.emitEvent({
        id: crypto.randomUUID(),
        experimentId: batch.experimentId,
        version: batch.version,
        batchId: batch.id,
        runId: null,
        attemptId: null,
        timestamp: now,
        actor: 'researcher',
        eventType: 'batch.pause_requested',
        targetType: 'batch',
        targetId: batch.id,
        summary: '研究者请求「本次结束后暂停队列」，当前运行结束后将不再启动后续任务',
        payload: {},
      })
    })
    return updated
  }

  /**
   * Immediately stop a running batch and wait until child process exit is OS-confirmed (PRD Section 4.2 & T06).
   */
  async requestStopBatch(batchId: string): Promise<Batch> {
    const batch = this.store.getBatch(batchId)
    if (!batch) throw new Error(`Batch not found: ${batchId}`)
    const now = new Date().toISOString()
    const control = this.activeBatches.get(batchId)

    this.store.transaction(() => {
      this.store.updateBatch({
        ...batch,
        stopRequestedAt: batch.stopRequestedAt ?? now,
      })
      this.emitEvent({
        id: crypto.randomUUID(),
        experimentId: batch.experimentId,
        version: batch.version,
        batchId: batch.id,
        runId: null,
        attemptId: null,
        timestamp: now,
        actor: 'researcher',
        eventType: 'batch.stop_requested',
        targetType: 'batch',
        targetId: batch.id,
        summary: '研究者请求「立即停止批次」，正在终止活动进程并等待退出确认',
        payload: {},
      })
    })

    if (control) {
      control.stopRequested = true
      control.activeStopAbort?.abort()
      if (control.activeChild) {
        await terminateProcessTree(control.activeChild)
      }
      await control.completionPromise
    } else if (batch.status === 'pending' || batch.status === 'paused_queue') {
      const doneAt = new Date().toISOString()
      this.store.transaction(() => {
        const runs = this.store.listRuns(batch.id)
        for (const r of runs) {
          if (r.status === 'pending') {
            this.store.updateRun({ ...r, status: 'not_run' })
          }
        }
        this.store.updateBatch({
          ...batch,
          status: 'stopped',
          stopRequestedAt: batch.stopRequestedAt ?? now,
          endedAt: doneAt,
          exitReason: '研究者在队列暂停/待启动状态下停止批次',
        })
        const exp = this.store.getExperiment(batch.experimentId)
        if (exp && exp.status !== 'archived') {
          this.store.updateExperiment({ ...exp, status: 'completed', updatedAt: doneAt })
        }
        this.emitEvent({
          id: crypto.randomUUID(),
          experimentId: batch.experimentId,
          version: batch.version,
          batchId: batch.id,
          runId: null,
          attemptId: null,
          timestamp: doneAt,
          actor: 'executor',
          eventType: 'batch.ended',
          targetType: 'batch',
          targetId: batch.id,
          summary: `批次 ${batch.id} 已确认停止`,
          payload: { status: 'stopped' },
        })
      })
    }

    return this.store.getBatch(batchId)!
  }

  /**
   * Reconcile a `needs_verification` batch by checking OS process liveness and on-disk artifacts (PRD Section 4.3).
   * Never auto-reruns or fabricates completion!
   */
  verifyNeedsVerificationBatch(batchId: string): {
    readonly batch: Batch
    readonly findings: readonly string[]
  } {
    const batch = this.store.getBatch(batchId)
    if (!batch) throw new Error(`Batch not found: ${batchId}`)
    const now = new Date().toISOString()
    const findings: string[] = []
    const attempts = this.store.listAttemptsByBatch(batchId)
    const runs = this.store.listRuns(batchId)
    let anyAlive = false

    this.store.transaction(() => {
      for (const att of attempts) {
        if (att.status !== 'needs_verification' && att.status !== 'running' && att.status !== 'starting') continue
        const alive = att.pid !== null && isPidAlive(att.pid)
        if (alive) {
          anyAlive = true
          findings.push(`尝试 ${att.id}（PID ${att.pid}）仍在运行中，请先手动停止或等待其退出后再核实`)
        } else {
          const run = runs.find(r => r.id === att.runId)
          const hasArtifacts = run ? run.artifactPaths.some(p => fs.existsSync(p)) : false
          findings.push(
            `尝试 ${att.id}（PID ${att.pid ?? '无'}）进程已不在运行；磁盘产物${hasArtifacts ? '存在部分文件（未自动认定完成）' : '缺失'}`,
          )
          this.store.updateAttempt({
            ...att,
            status: 'stopped',
            processExitConfirmed: true,
            endedAt: att.endedAt ?? now,
            exitReason: '重启后核实：进程已退出，未自动推断完成',
          })
          if (run && run.status === 'running') {
            this.store.updateRun({
              ...run,
              status: 'failed',
              endedAt: run.endedAt ?? now,
              exclusionReason: '插件重启/连接中断导致运行状态中断，核实后保留部分产物但不计为成功样本',
            })
          }
        }
      }

      if (!anyAlive) {
        for (const r of runs) {
          if (r.status === 'pending') {
            this.store.updateRun({ ...r, status: 'not_run' })
          }
        }
        const refreshedRuns = this.store.listRuns(batchId)
        const succeededCount = refreshedRuns.filter(r => r.status === 'succeeded').length
        const nextStatus = succeededCount > 0 ? 'partially_completed' : 'stopped'
        this.store.updateBatch({
          ...batch,
          status: nextStatus,
          endedAt: now,
          exitReason: `核实完成：${findings.join('；') || '无活动进程残留'}`,
        })
        const exp = this.store.getExperiment(batch.experimentId)
        if (exp && exp.status !== 'archived') {
          this.store.updateExperiment({ ...exp, status: 'completed', updatedAt: now })
        }
      }

      this.emitEvent({
        id: crypto.randomUUID(),
        experimentId: batch.experimentId,
        version: batch.version,
        batchId: batch.id,
        runId: null,
        attemptId: null,
        timestamp: now,
        actor: 'researcher',
        eventType: 'batch.verified',
        targetType: 'batch',
        targetId: batch.id,
        summary: anyAlive
          ? `核实发现仍有活动进程存活，批次 ${batch.id} 维持「状态待核实」`
          : `核实完成：无活动进程残留，批次 ${batch.id} 归结为终态（保留已有数据，未自动重跑）`,
        payload: { anyAlive, findings },
      })
    })

    return {
      batch: this.store.getBatch(batchId)!,
      findings,
    }
  }

  /**
   * Clean shutdown on plugin unload: kills nothing unexpectedly unless needed, just clears local handles.
   */
  dispose(): void {
    for (const control of this.activeBatches.values()) {
      control.stopRequested = true
      control.activeStopAbort?.abort()
    }
  }

  private async runBatchLoop(batchId: string, control: ActiveBatchControl): Promise<void> {
    const batch = this.store.getBatch(batchId)
    if (!batch) return
    const revision = this.store.getRevisionById(batch.revisionId)
    const approval = this.store.getApproval(batch.approvalId)
    if (!revision || !approval || !revision.frozenManifest) {
      throw new Error(`Batch ${batchId} is missing approved frozen manifest`)
    }

    // Load frozen manifest from immutable approval snapshot on disk if present
    let frozenManifest: ExecutionManifestSnapshot = revision.frozenManifest
    if (approval.snapshotPath && fs.existsSync(approval.snapshotPath)) {
      try {
        const snap = JSON.parse(fs.readFileSync(approval.snapshotPath, 'utf8'))
        if (snap?.frozenManifest?.manifestDigest === approval.manifestDigest) {
          frozenManifest = snap.frozenManifest
        }
      } catch {
        // Fall back to DB frozen manifest if disk read fails, and flag preflight error below if corrupted
      }
    }

    // 1. Pre-flight integrity verification BEFORE starting any run (PRD Section 4.1 & T05)
    const preflightDiffs = verifyPreflightAgainstSnapshot(frozenManifest)
    if (preflightDiffs.length > 0) {
      const now = new Date().toISOString()
      this.store.transaction(() => {
        const runs = this.store.listRuns(batchId)
        for (const r of runs) {
          if (r.status === 'pending') {
            this.store.updateRun({ ...r, status: 'not_run' })
          }
        }
        this.store.updateBatch({
          ...batch,
          status: 'failed',
          preflightStatus: 'blocked',
          preflightDiffs,
          endedAt: now,
          exitReason: `启动前核对拦截：发现 ${preflightDiffs.length} 处代码/输入与批准快照不一致`,
        })
        const exp = this.store.getExperiment(batch.experimentId)
        if (exp && exp.status !== 'archived') {
          this.store.updateExperiment({ ...exp, status: 'completed', updatedAt: now })
        }
        this.emitEvent({
          id: crypto.randomUUID(),
          experimentId: batch.experimentId,
          version: batch.version,
          batchId: batch.id,
          runId: null,
          attemptId: null,
          timestamp: now,
          actor: 'executor',
          eventType: 'batch.preflight_blocked',
          targetType: 'batch',
          targetId: batch.id,
          summary: `启动前核对拦截：${preflightDiffs.map(d => d.message).join('；')}`,
          payload: {
            diffCount: preflightDiffs.length,
            paths: preflightDiffs.map(d => d.path),
          },
        })
      })
      return
    }

    const startTime = Date.now()
    const startedAt = new Date(startTime).toISOString()
    const budget = revision.plan.budgetAndAuthorization
    const batchDeadlineMs = startTime + Math.max(1, budget.batchTimeoutSeconds.value) * 1000
    const batchArtifactDir = path.join(this.store.getExperimentArtifactDir(batch.experimentId), 'batches', batch.id)
    const logsDir = path.join(batchArtifactDir, 'logs')
    fs.mkdirSync(logsDir, { recursive: true })

    // Transition batch to running
    this.store.transaction(() => {
      const cur = this.store.getBatch(batchId)!
      this.store.updateBatch({
        ...cur,
        status: 'running',
        preflightStatus: 'passed',
        preflightDiffs: [],
        startedAt,
        lastHeartbeatAt: startedAt,
      })
      const exp = this.store.getExperiment(batch.experimentId)
      if (exp && exp.status !== 'archived') {
        this.store.updateExperiment({ ...exp, status: 'running', updatedAt: startedAt })
      }
      this.emitEvent({
        id: crypto.randomUUID(),
        experimentId: batch.experimentId,
        version: batch.version,
        batchId: batch.id,
        runId: null,
        attemptId: null,
        timestamp: startedAt,
        actor: 'executor',
        eventType: 'batch.started',
        targetType: 'batch',
        targetId: batch.id,
        summary: `批次 ${batch.id} 通过启动前核对，开始串行执行 ${frozenManifest.runs.length} 次运行`,
        payload: { runCount: frozenManifest.runs.length, adapter: frozenManifest.adapter },
      })
    })

    const runs = this.store.listRuns(batchId)
    const invByKey = new Map<string, FrozenRunInvocation>(
      frozenManifest.runs.map(inv => [inv.runKey, inv]),
    )

    let pausedDueToOom = false
    let timedOutBatch = false

    for (const run of runs) {
      if (run.status !== 'pending') continue

      if (control.stopRequested) {
        break
      }
      if (control.pauseRequested) {
        break
      }
      if (Date.now() >= batchDeadlineMs) {
        timedOutBatch = true
        break
      }

      const invocation = invByKey.get(run.runKey)
      if (!invocation) {
        const now = new Date().toISOString()
        this.store.updateRun({
          ...run,
          status: 'failed',
          endedAt: now,
          exclusionReason: '批准快照中缺少对应的运行清单项',
        })
        continue
      }

      const outcome = await this.executeSingleRun({
        batchId,
        revision,
        run,
        invocation,
        logsDir,
        batchDeadlineMs,
        control,
      })

      if (outcome.hitBatchTimeout) {
        timedOutBatch = true
        break
      }
      if (outcome.pauseQueueForOom) {
        pausedDueToOom = true
        control.pauseRequested = true
        break
      }
      if (control.stopRequested || control.pauseRequested) {
        break
      }
    }

    // Finalize batch status
    const endAt = new Date().toISOString()
    this.store.transaction(() => {
      const latestBatch = this.store.getBatch(batchId)!
      const latestRuns = this.store.listRuns(batchId)
      const pendingRuns = latestRuns.filter(r => r.status === 'pending')
      const succeededCount = latestRuns.filter(r => r.status === 'succeeded').length
      const failedCount = latestRuns.filter(r => r.status === 'failed').length

      let finalStatus: Batch['status']
      let exitReason: string

      if (control.stopRequested) {
        for (const r of pendingRuns) this.store.updateRun({ ...r, status: 'not_run' })
        finalStatus = 'stopped'
        exitReason = `研究者立即停止批次（已确认进程退出），保留 ${succeededCount} 次已完成运行`
      } else if (timedOutBatch) {
        for (const r of pendingRuns) this.store.updateRun({ ...r, status: 'not_run' })
        finalStatus = succeededCount > 0 ? 'partially_completed' : 'failed'
        exitReason = `达到批次硬性时间上限（${budget.batchTimeoutSeconds.value} 秒），已终止托管批次并保留 ${succeededCount} 次已完成运行；追加预算需重新审查`
      } else if (pausedDueToOom) {
        finalStatus = 'paused_queue'
        exitReason = `检测到显存不足（OOM），已暂停剩余 ${pendingRuns.length} 次排队任务；保留 ${succeededCount} 次已完成数据，严禁静默修改参数`
      } else if (control.pauseRequested && pendingRuns.length > 0) {
        finalStatus = 'paused_queue'
        exitReason = `队列已在当前运行结束后暂停，剩余 ${pendingRuns.length} 次运行待处理`
      } else if (failedCount === 0 && pendingRuns.length === 0) {
        finalStatus = 'completed'
        exitReason = `全部 ${succeededCount}/${latestRuns.length} 次运行完成`
      } else if (succeededCount > 0) {
        for (const r of pendingRuns) this.store.updateRun({ ...r, status: 'not_run' })
        finalStatus = 'partially_completed'
        exitReason = `部分完成：成功 ${succeededCount} 次，失败 ${failedCount} 次`
      } else {
        for (const r of pendingRuns) this.store.updateRun({ ...r, status: 'not_run' })
        finalStatus = 'failed'
        exitReason = `批次失败：成功 0 次，失败 ${failedCount} 次`
      }

      this.store.updateBatch({
        ...latestBatch,
        status: finalStatus,
        endedAt: finalStatus === 'paused_queue' ? null : endAt,
        lastHeartbeatAt: endAt,
        exitReason,
      })

      const exp = this.store.getExperiment(latestBatch.experimentId)
      if (exp && exp.status !== 'archived') {
        const nextExpStatus = finalStatus === 'paused_queue' ? 'running' : 'completed'
        this.store.updateExperiment({ ...exp, status: nextExpStatus, updatedAt: endAt })
      }

      this.emitEvent({
        id: crypto.randomUUID(),
        experimentId: latestBatch.experimentId,
        version: latestBatch.version,
        batchId: latestBatch.id,
        runId: null,
        attemptId: null,
        timestamp: endAt,
        actor: 'executor',
        eventType: 'batch.ended',
        targetType: 'batch',
        targetId: latestBatch.id,
        summary: `批次 ${latestBatch.id} 状态更新为「${finalStatus}」：${exitReason}`,
        payload: {
          status: finalStatus,
          succeededCount,
          failedCount,
          remainingPending: pendingRuns.length,
        },
      })
    })
  }

  private async executeSingleRun(params: {
    batchId: string
    revision: PlanRevision
    run: RunRecord
    invocation: FrozenRunInvocation
    logsDir: string
    batchDeadlineMs: number
    control: ActiveBatchControl
  }): Promise<{ hitBatchTimeout: boolean; pauseQueueForOom: boolean }> {
    const { batchId, revision, run, invocation, logsDir, batchDeadlineMs, control } = params
    const budget = revision.plan.budgetAndAuthorization
    const maxAttempts = Math.max(1, budget.maxAttemptsPerRun.value)
    const maxTransientRetries = budget.allowedAutoActions.retryTransientIo
      ? Math.max(0, budget.allowedAutoActions.maxTransientRetries)
      : 0

    const runStartedAt = new Date().toISOString()
    this.store.transaction(() => {
      this.store.updateRun({
        ...run,
        status: 'running',
        startedAt: runStartedAt,
      })
      const b = this.store.getBatch(batchId)!
      this.store.updateBatch({ ...b, lastHeartbeatAt: runStartedAt })
      this.emitEvent({
        id: crypto.randomUUID(),
        experimentId: run.experimentId,
        version: revision.version,
        batchId,
        runId: run.id,
        attemptId: null,
        timestamp: runStartedAt,
        actor: 'executor',
        eventType: 'run.started',
        targetType: 'run',
        targetId: run.id,
        summary: `开始执行 #${run.runIndex} ${run.groupName}（${run.unitId}）`,
        payload: { runKey: run.runKey, groupId: run.groupId, seed: run.seed },
      })
    })

    let attemptNumber = 0
    let transientRetriesUsed = 0

    while (attemptNumber < maxAttempts) {
      if (control.stopRequested) {
        const now = new Date().toISOString()
        this.store.updateRun({ ...this.store.getRun(run.id)!, status: 'stopped', endedAt: now })
        return { hitBatchTimeout: false, pauseQueueForOom: false }
      }
      const remainingBatchMs = batchDeadlineMs - Date.now()
      if (remainingBatchMs <= 0) {
        const now = new Date().toISOString()
        this.store.updateRun({ ...this.store.getRun(run.id)!, status: 'not_run', endedAt: now })
        return { hitBatchTimeout: true, pauseQueueForOom: false }
      }

      attemptNumber += 1
      const attemptId = `att-${crypto.randomUUID().slice(0, 8)}`
      const logPath = path.join(logsDir, `${run.runKey}.attempt-${attemptNumber}.log`)
      const attStartedAt = new Date().toISOString()

      const initialAttempt: AttemptRecord = {
        id: attemptId,
        runId: run.id,
        batchId,
        experimentId: run.experimentId,
        attemptNumber,
        pid: null,
        pgid: null,
        status: 'starting',
        exitCode: null,
        exitSignal: null,
        exitReason: null,
        logPath,
        stdoutTail: '',
        stderrTail: '',
        reportedEffectiveParams: null,
        reportedMetrics: null,
        processExitConfirmed: false,
        startedAt: attStartedAt,
        endedAt: null,
      }
      this.store.insertAttempt(initialAttempt)

      const effectiveTimeoutMs = Math.min(
        Math.max(1000, budget.runTimeoutSeconds.value * 1000),
        remainingBatchMs,
      )

      const result = revision.plan.executionManifest.adapter === 'fixture-simulator'
        ? await this.runFixtureAttempt({
            revision,
            run,
            invocation,
            attempt: initialAttempt,
            timeoutMs: effectiveTimeoutMs,
            control,
          })
        : await this.runLocalProcessAttempt({
            run,
            invocation,
            attempt: initialAttempt,
            timeoutMs: effectiveTimeoutMs,
            control,
          })

      const attEndedAt = new Date().toISOString()
      const hitBatchTimeout = result.timedOut && Date.now() >= batchDeadlineMs

      // Persist log file & evidence
      fs.mkdirSync(path.dirname(logPath), { recursive: true })
      fs.writeFileSync(
        logPath,
        `# Run ${run.runKey} (Attempt ${attemptNumber})\n# Command: ${invocation.command} ${invocation.args.join(' ')}\n\n--- STDOUT ---\n${result.stdout}\n\n--- STDERR ---\n${result.stderr}\n`,
        'utf8',
      )
      const logHash = sha256File(logPath)
      this.store.insertEvidence({
        id: `ev-log-${attemptId}`,
        experimentId: run.experimentId,
        batchId,
        runId: run.id,
        attemptId,
        kind: 'log',
        label: `${run.runKey} 第 ${attemptNumber} 次尝试日志`,
        path: logPath,
        sha256: logHash.sha256,
        sizeBytes: logHash.sizeBytes,
        metricPointer: null,
        missingReason: null,
        createdAt: attEndedAt,
      })

      if (result.stopped) {
        this.store.transaction(() => {
          this.store.updateAttempt({
            ...initialAttempt,
            pid: result.pid,
            pgid: result.pid,
            status: 'stopped',
            exitCode: result.exitCode,
            exitSignal: result.exitSignal,
            exitReason: '研究者立即停止，进程已确认退出',
            stdoutTail: tailString(result.stdout),
            stderrTail: tailString(result.stderr),
            processExitConfirmed: true,
            endedAt: attEndedAt,
          })
          this.store.updateRun({
            ...this.store.getRun(run.id)!,
            status: 'stopped',
            endedAt: attEndedAt,
            artifactPaths: [logPath],
          })
        })
        return { hitBatchTimeout: false, pauseQueueForOom: false }
      }

      if (result.timedOut) {
        this.store.transaction(() => {
          this.store.updateAttempt({
            ...initialAttempt,
            pid: result.pid,
            pgid: result.pid,
            status: 'timed_out',
            exitCode: result.exitCode,
            exitSignal: result.exitSignal,
            exitReason: hitBatchTimeout ? '达到批次硬性时间上限并终止进程' : '达到单次运行超时上限并终止进程',
            stdoutTail: tailString(result.stdout),
            stderrTail: tailString(result.stderr),
            processExitConfirmed: true,
            endedAt: attEndedAt,
          })
          this.store.updateRun({
            ...this.store.getRun(run.id)!,
            status: 'failed',
            endedAt: attEndedAt,
            exclusionReason: hitBatchTimeout ? '批次超时终止' : '单次运行超时终止',
            artifactPaths: [logPath],
          })
          this.emitEvent({
            id: crypto.randomUUID(),
            experimentId: run.experimentId,
            version: revision.version,
            batchId,
            runId: run.id,
            attemptId,
            timestamp: attEndedAt,
            actor: 'executor',
            eventType: 'deviation.detected',
            targetType: 'attempt',
            targetId: attemptId,
            summary: `${run.runKey} 超时终止，已保留日志与已完成数据`,
            payload: { kind: 'timeout', hitBatchTimeout },
          })
        })
        return { hitBatchTimeout, pauseQueueForOom: false }
      }

      if (result.isOom) {
        this.store.transaction(() => {
          this.store.updateAttempt({
            ...initialAttempt,
            pid: result.pid,
            pgid: result.pid,
            status: 'oom',
            exitCode: result.exitCode,
            exitSignal: result.exitSignal,
            exitReason: '显存不足（OOM），已停止继续并保留已完成数据（不静默改参）',
            stdoutTail: tailString(result.stdout),
            stderrTail: tailString(result.stderr),
            processExitConfirmed: true,
            endedAt: attEndedAt,
          })
          this.store.updateRun({
            ...this.store.getRun(run.id)!,
            status: 'failed',
            endedAt: attEndedAt,
            exclusionReason: '显存不足（OOM）失败；如需调整 batch size 请创建新版本并单独重审，旧数据保留且默认分开分析',
            artifactPaths: [logPath],
          })
          this.emitEvent({
            id: crypto.randomUUID(),
            experimentId: run.experimentId,
            version: revision.version,
            batchId,
            runId: run.id,
            attemptId,
            timestamp: attEndedAt,
            actor: 'executor',
            eventType: 'deviation.detected',
            targetType: 'attempt',
            targetId: attemptId,
            summary: `${run.runKey} 发生显存不足（OOM），已记录失败并暂停后续队列（禁止静默减半 batch size）`,
            payload: {
              kind: 'oom',
              recommendation: '保留旧数据并默认分开分析；提交新版本展示新旧参数及比较风险后再批准执行',
            },
          })
        })
        return { hitBatchTimeout: false, pauseQueueForOom: budget.allowedAutoActions.pauseOnOom }
      }

      if (result.isTransientIo) {
        const canRetry =
          budget.allowedAutoActions.retryTransientIo
          && transientRetriesUsed < maxTransientRetries
          && attemptNumber < maxAttempts

        this.store.transaction(() => {
          this.store.updateAttempt({
            ...initialAttempt,
            pid: result.pid,
            pgid: result.pid,
            status: 'transient_io_failed',
            exitCode: result.exitCode,
            exitSignal: result.exitSignal,
            exitReason: canRetry
              ? `临时读取失败，将按原冻结配置进行第 ${attemptNumber + 1} 次尝试（独立记录并计入预算）`
              : '临时读取失败，已达允许重试上限或方案未允许自动重试',
            stdoutTail: tailString(result.stdout),
            stderrTail: tailString(result.stderr),
            processExitConfirmed: true,
            endedAt: attEndedAt,
          })
          this.emitEvent({
            id: crypto.randomUUID(),
            experimentId: run.experimentId,
            version: revision.version,
            batchId,
            runId: run.id,
            attemptId,
            timestamp: attEndedAt,
            actor: 'executor',
            eventType: 'deviation.detected',
            targetType: 'attempt',
            targetId: attemptId,
            summary: canRetry
              ? `${run.runKey} 遇到临时读取失败，按原配置触发有限重试（重试不增加独立样本数）`
              : `${run.runKey} 遇到临时读取失败且无法继续重试`,
            payload: { kind: 'transient_io', attemptNumber, willRetry: canRetry },
          })
        })

        if (canRetry) {
          transientRetriesUsed += 1
          continue
        }
        this.store.updateRun({
          ...this.store.getRun(run.id)!,
          status: 'failed',
          endedAt: attEndedAt,
          exclusionReason: '临时读取失败且已达重试上限',
          artifactPaths: [logPath],
        })
        return { hitBatchTimeout: false, pauseQueueForOom: false }
      }

      if (result.exitCode !== 0 || result.missingMetric) {
        const reason = result.missingMetric
          ? '运行结束但未产生有效主指标记录（缺失值严禁填零）'
          : `进程非零退出（exitCode=${result.exitCode ?? 'null'}）`
        this.store.transaction(() => {
          this.store.updateAttempt({
            ...initialAttempt,
            pid: result.pid,
            pgid: result.pid,
            status: 'failed',
            exitCode: result.exitCode,
            exitSignal: result.exitSignal,
            exitReason: reason,
            stdoutTail: tailString(result.stdout),
            stderrTail: tailString(result.stderr),
            processExitConfirmed: true,
            endedAt: attEndedAt,
          })
          this.store.updateRun({
            ...this.store.getRun(run.id)!,
            status: 'failed',
            endedAt: attEndedAt,
            exclusionReason: reason,
            artifactPaths: [logPath],
          })
          this.emitEvent({
            id: crypto.randomUUID(),
            experimentId: run.experimentId,
            version: revision.version,
            batchId,
            runId: run.id,
            attemptId,
            timestamp: attEndedAt,
            actor: 'executor',
            eventType: 'run.completed',
            targetType: 'run',
            targetId: run.id,
            summary: `${run.runKey} 运行失败：${reason}`,
            payload: { status: 'failed', exitCode: result.exitCode },
          })
        })
        return { hitBatchTimeout: false, pauseQueueForOom: false }
      }

      // Success path: compare planned vs reported effective parameters!
      const { status: configVerification, diffs: configDiffs } = comparePlannedVsEffectiveParams(
        run.plannedParams,
        result.effectiveParams,
      )

      const artifactPaths = [logPath]
      if (result.metricsFilePath && fs.existsSync(result.metricsFilePath)) {
        artifactPaths.push(result.metricsFilePath)
      }
      if (result.effectiveConfigFilePath && fs.existsSync(result.effectiveConfigFilePath)) {
        artifactPaths.push(result.effectiveConfigFilePath)
      }

      this.store.transaction(() => {
        this.store.updateAttempt({
          ...initialAttempt,
          pid: result.pid,
          pgid: result.pid,
          status: 'succeeded',
          exitCode: 0,
          exitSignal: null,
          exitReason: '正常退出',
          stdoutTail: tailString(result.stdout),
          stderrTail: tailString(result.stderr),
          reportedEffectiveParams: result.effectiveParams,
          reportedMetrics: result.metrics,
          processExitConfirmed: true,
          endedAt: attEndedAt,
        })
        this.store.updateRun({
          ...this.store.getRun(run.id)!,
          status: 'succeeded',
          effectiveParams: result.effectiveParams,
          configVerification,
          configDiffs,
          metrics: result.metrics,
          artifactPaths,
          endedAt: attEndedAt,
        })

        if (result.metricsFilePath && fs.existsSync(result.metricsFilePath)) {
          const mh = sha256File(result.metricsFilePath)
          this.store.insertEvidence({
            id: `ev-metrics-${attemptId}`,
            experimentId: run.experimentId,
            batchId,
            runId: run.id,
            attemptId,
            kind: 'metrics_file',
            label: `${run.runKey} 指标文件`,
            path: result.metricsFilePath,
            sha256: mh.sha256,
            sizeBytes: mh.sizeBytes,
            metricPointer: `metrics.${revision.plan.decisionRules.primaryMetric.key}`,
            missingReason: null,
            createdAt: attEndedAt,
          })
        }
        if (result.effectiveConfigFilePath && fs.existsSync(result.effectiveConfigFilePath)) {
          const ch = sha256File(result.effectiveConfigFilePath)
          this.store.insertEvidence({
            id: `ev-cfg-${attemptId}`,
            experimentId: run.experimentId,
            batchId,
            runId: run.id,
            attemptId,
            kind: 'config_snapshot',
            label: `${run.runKey} 程序实测配置回执`,
            path: result.effectiveConfigFilePath,
            sha256: ch.sha256,
            sizeBytes: ch.sizeBytes,
            metricPointer: null,
            missingReason: null,
            createdAt: attEndedAt,
          })
        }

        if (configVerification === 'mismatch') {
          this.emitEvent({
            id: crypto.randomUUID(),
            experimentId: run.experimentId,
            version: revision.version,
            batchId,
            runId: run.id,
            attemptId,
            timestamp: attEndedAt,
            actor: 'executor',
            eventType: 'deviation.detected',
            targetType: 'run',
            targetId: run.id,
            summary: `${run.runKey} 程序实测配置与批准快照存在 ${configDiffs.length} 项差异`,
            payload: { kind: 'config_mismatch', diffKeys: configDiffs.map(d => d.key) },
          })
        }

        const latestBatch = this.store.getBatch(batchId)!
        this.store.updateBatch({ ...latestBatch, lastHeartbeatAt: attEndedAt })

        this.emitEvent({
          id: crypto.randomUUID(),
          experimentId: run.experimentId,
          version: revision.version,
          batchId,
          runId: run.id,
          attemptId,
          timestamp: attEndedAt,
          actor: 'executor',
          eventType: 'run.completed',
          targetType: 'run',
          targetId: run.id,
          summary: `${run.runKey} 完成（配置核对：${configVerification === 'verified_match' ? '完全一致' : configVerification === 'unverified_in_program' ? '程序内未核实' : '存在差异'}）`,
          payload: {
            status: 'succeeded',
            configVerification,
            primaryMetric: result.metrics?.[revision.plan.decisionRules.primaryMetric.key] ?? null,
          },
        })
      })

      return { hitBatchTimeout: false, pauseQueueForOom: false }
    }

    return { hitBatchTimeout: false, pauseQueueForOom: false }
  }

  private async runLocalProcessAttempt(params: {
    run: RunRecord
    invocation: FrozenRunInvocation
    attempt: AttemptRecord
    timeoutMs: number
    control: ActiveBatchControl
  }): Promise<{
    pid: number | null
    exitCode: number | null
    exitSignal: string | null
    stdout: string
    stderr: string
    stopped: boolean
    timedOut: boolean
    isOom: boolean
    isTransientIo: boolean
    missingMetric: boolean
    metrics: Readonly<Record<string, JsonValue>> | null
    effectiveParams: Readonly<Record<string, JsonValue>> | null
    metricsFilePath: string | null
    effectiveConfigFilePath: string | null
  }> {
    const { invocation, attempt, timeoutMs, control } = params
    fs.mkdirSync(path.dirname(invocation.outputFile), { recursive: true })
    fs.mkdirSync(path.dirname(invocation.effectiveConfigFile), { recursive: true })

    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false

      const child = spawn(invocation.command, [...invocation.args], {
        cwd: invocation.workingDir,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      control.activeChild = child
      const pid = child.pid ?? null
      this.store.updateAttempt({
        ...attempt,
        pid,
        pgid: pid,
        status: 'running',
      })

      const heartbeatInterval = setInterval(() => {
        const b = this.store.getBatch(attempt.batchId)
        if (b) {
          this.store.updateBatch({ ...b, lastHeartbeatAt: new Date().toISOString() })
        }
      }, 2000)

      const timer = setTimeout(() => {
        timedOut = true
        void terminateProcessTree(child)
      }, timeoutMs)

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })

      const finish = (exitCode: number | null, exitSignal: string | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearInterval(heartbeatInterval)
        if (control.activeChild === child) control.activeChild = null

        const stopped = control.stopRequested
        const isOom = !stopped && !timedOut && exitCode !== 0 && isOomFailure(stderr, exitCode)
        const isTransientIo = !stopped && !timedOut && !isOom && exitCode !== 0 && isTransientIoFailure(stderr, exitCode)

        let metrics: Readonly<Record<string, JsonValue>> | null = null
        let effectiveParams: Readonly<Record<string, JsonValue>> | null = null
        let metricsFilePath: string | null = null
        let effectiveConfigFilePath: string | null = null
        let missingMetric = false

        if (exitCode === 0 && !stopped && !timedOut) {
          if (fs.existsSync(invocation.outputFile)) {
            metricsFilePath = invocation.outputFile
            try {
              const parsed = JSON.parse(fs.readFileSync(invocation.outputFile, 'utf8'))
              const rawMetrics = parsed?.metrics && typeof parsed.metrics === 'object' ? parsed.metrics : parsed
              if (rawMetrics && typeof rawMetrics === 'object' && !Array.isArray(rawMetrics)) {
                metrics = toLosslessJson(rawMetrics) as Record<string, JsonValue>
              }
              if (parsed?.effective_params && typeof parsed.effective_params === 'object') {
                effectiveParams = toLosslessJson(parsed.effective_params) as Record<string, JsonValue>
              }
            } catch {
              missingMetric = true
            }
          } else {
            missingMetric = true
          }

          if (fs.existsSync(invocation.effectiveConfigFile)) {
            effectiveConfigFilePath = invocation.effectiveConfigFile
            try {
              const parsedCfg = JSON.parse(fs.readFileSync(invocation.effectiveConfigFile, 'utf8'))
              if (parsedCfg && typeof parsedCfg === 'object' && !Array.isArray(parsedCfg)) {
                effectiveParams = toLosslessJson(parsedCfg) as Record<string, JsonValue>
              }
            } catch {
              // keep previous effectiveParams or null
            }
          }
        }

        resolve({
          pid,
          exitCode,
          exitSignal,
          stdout,
          stderr,
          stopped,
          timedOut,
          isOom,
          isTransientIo,
          missingMetric,
          metrics,
          effectiveParams,
          metricsFilePath,
          effectiveConfigFilePath,
        })
      }

      child.on('error', (err) => {
        stderr += `\nSpawn error: ${err.message}`
        finish(1, null)
      })
      child.on('close', (code, signal) => {
        finish(code, signal)
      })
    })
  }

  private async runFixtureAttempt(params: {
    revision: PlanRevision
    run: RunRecord
    invocation: FrozenRunInvocation
    attempt: AttemptRecord
    timeoutMs: number
    control: ActiveBatchControl
  }): Promise<{
    pid: number | null
    exitCode: number | null
    exitSignal: string | null
    stdout: string
    stderr: string
    stopped: boolean
    timedOut: boolean
    isOom: boolean
    isTransientIo: boolean
    missingMetric: boolean
    metrics: Readonly<Record<string, JsonValue>> | null
    effectiveParams: Readonly<Record<string, JsonValue>> | null
    metricsFilePath: string | null
    effectiveConfigFilePath: string | null
  }> {
    const { revision, run, invocation, attempt, timeoutMs, control } = params
    const fixture = revision.plan.executionManifest.fixtureConfig
    const behavior = fixture?.perRunBehaviors?.[run.runKey]
    const delayMs = behavior?.delayMs ?? 15

    const abortController = new AbortController()
    control.activeStopAbort = abortController

    this.store.updateAttempt({ ...attempt, status: 'running' })

    const attemptCounterKey = `${attempt.batchId}:${run.runKey}`
    const seen = (this.fixtureAttemptsSeen.get(attemptCounterKey) ?? 0) + 1
    this.fixtureAttemptsSeen.set(attemptCounterKey, seen)

    // Sleep respecting stop and timeout
    let timedOut = false
    if (delayMs > 0) {
      await new Promise<void>((resolve) => {
        const effectiveDelay = Math.min(delayMs, timeoutMs + 50)
        const waitTimer = setTimeout(() => {
          if (effectiveDelay > timeoutMs) timedOut = true
          resolve()
        }, Math.min(delayMs, timeoutMs))
        const onAbort = () => {
          clearTimeout(waitTimer)
          resolve()
        }
        abortController.signal.addEventListener('abort', onAbort, { once: true })
      })
    }

    if (control.activeStopAbort === abortController) control.activeStopAbort = null

    if (control.stopRequested) {
      return {
        pid: null,
        exitCode: 143,
        exitSignal: 'SIGTERM',
        stdout: `[fixture] ${run.runKey} interrupted by researcher stop`,
        stderr: '',
        stopped: true,
        timedOut: false,
        isOom: false,
        isTransientIo: false,
        missingMetric: false,
        metrics: null,
        effectiveParams: null,
        metricsFilePath: null,
        effectiveConfigFilePath: null,
      }
    }

    if (behavior?.failMode === 'timeout' || timedOut) {
      return {
        pid: null,
        exitCode: 124,
        exitSignal: 'SIGTERM',
        stdout: behavior?.stdout ?? `[fixture] ${run.runKey} started`,
        stderr: behavior?.stderr ?? 'Simulated timeout exceeded',
        stopped: false,
        timedOut: true,
        isOom: false,
        isTransientIo: false,
        missingMetric: false,
        metrics: null,
        effectiveParams: null,
        metricsFilePath: null,
        effectiveConfigFilePath: null,
      }
    }

    const failLimit = behavior?.failAttempts ?? 99
    if (behavior?.failMode === 'oom' && seen <= failLimit) {
      return {
        pid: null,
        exitCode: 137,
        exitSignal: null,
        stdout: behavior.stdout ?? `[fixture] ${run.runKey} starting training...`,
        stderr: behavior.stderr ?? 'RuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB',
        stopped: false,
        timedOut: false,
        isOom: true,
        isTransientIo: false,
        missingMetric: false,
        metrics: null,
        effectiveParams: null,
        metricsFilePath: null,
        effectiveConfigFilePath: null,
      }
    }

    if (behavior?.failMode === 'transient_io' && seen <= failLimit) {
      return {
        pid: null,
        exitCode: 75,
        exitSignal: null,
        stdout: behavior.stdout ?? `[fixture] ${run.runKey} reading shard...`,
        stderr: behavior.stderr ?? 'EAGAIN: temporary read failure on shard 0',
        stopped: false,
        timedOut: false,
        isOom: false,
        isTransientIo: true,
        missingMetric: false,
        metrics: null,
        effectiveParams: null,
        metricsFilePath: null,
        effectiveConfigFilePath: null,
      }
    }

    if (behavior?.failMode === 'error' && seen <= failLimit) {
      return {
        pid: null,
        exitCode: 1,
        exitSignal: null,
        stdout: behavior.stdout ?? '',
        stderr: behavior.stderr ?? 'Simulated run error',
        stopped: false,
        timedOut: false,
        isOom: false,
        isTransientIo: false,
        missingMetric: false,
        metrics: null,
        effectiveParams: null,
        metricsFilePath: null,
        effectiveConfigFilePath: null,
      }
    }

    const rawMetrics = fixture?.perRunMetrics?.[run.runKey] ?? null
    if (behavior?.failMode === 'missing_metric' || !rawMetrics) {
      return {
        pid: null,
        exitCode: 0,
        exitSignal: null,
        stdout: behavior?.stdout ?? `[fixture] ${run.runKey} finished without metric file`,
        stderr: behavior?.stderr ?? 'Missing metric record (not filled with 0)',
        stopped: false,
        timedOut: false,
        isOom: false,
        isTransientIo: false,
        missingMetric: true,
        metrics: null,
        effectiveParams: null,
        metricsFilePath: null,
        effectiveConfigFilePath: null,
      }
    }

    // Write real metric JSON & effective config receipt files to disk so evidence provenance & ZIP export work identically!
    const hasExplicitEffective = fixture?.perRunEffectiveParams && run.runKey in fixture.perRunEffectiveParams
    const effectiveParams: Readonly<Record<string, JsonValue>> | null = hasExplicitEffective
      ? (fixture!.perRunEffectiveParams![run.runKey] ?? null)
      : run.plannedParams

    fs.mkdirSync(path.dirname(invocation.outputFile), { recursive: true })
    const metricsPayload = {
      runKey: run.runKey,
      groupId: run.groupId,
      seed: run.seed,
      metrics: rawMetrics,
      ...(effectiveParams ? { effective_params: effectiveParams } : {}),
      simulator: 'fixture-simulator',
      generated_at: new Date().toISOString(),
    }
    fs.writeFileSync(invocation.outputFile, JSON.stringify(metricsPayload, null, 2), 'utf8')

    let effectiveConfigFilePath: string | null = null
    if (effectiveParams) {
      fs.mkdirSync(path.dirname(invocation.effectiveConfigFile), { recursive: true })
      fs.writeFileSync(invocation.effectiveConfigFile, JSON.stringify(effectiveParams, null, 2), 'utf8')
      effectiveConfigFilePath = invocation.effectiveConfigFile
    }

    return {
      pid: null,
      exitCode: 0,
      exitSignal: null,
      stdout: behavior?.stdout ?? JSON.stringify({ stage: 'done', runKey: run.runKey, metrics: rawMetrics }),
      stderr: behavior?.stderr ?? '',
      stopped: false,
      timedOut: false,
      isOom: false,
      isTransientIo: false,
      missingMetric: false,
      metrics: toLosslessJson(rawMetrics) as Record<string, JsonValue>,
      effectiveParams,
      metricsFilePath: invocation.outputFile,
      effectiveConfigFilePath,
    }
  }
}
