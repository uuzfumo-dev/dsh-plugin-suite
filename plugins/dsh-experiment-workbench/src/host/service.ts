/**
 * Core business service for `dsh-experiment-workbench`.
 *
 * Enforces all authority boundaries, state machines, version freezing, idempotent approvals,
 * reporting, archiving, append-only notes, reproducing/branching, and built-in Path A / Path B seeds.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { reviewAuthorizations } from '../shared/authorizations.ts'
import { buildReportDocument } from '../shared/metrics.ts'
import {
  diffRevisions,
  evaluateApprovalGate,
  expandPlannedRuns,
  isScopeMismatchUnresolved,
  scaleEstimatedCost,
  toLosslessJson,
} from '../shared/plan-utils.ts'
import {
  createPathAPlan,
  createPathBGuidedGrowthPlan,
  createPathBPlayerPlaytestPlan,
  createPathBRoadConnectivityBranchPlan,
} from '../shared/seeds.ts'
import {
  WORKBENCH_EVENT_NAME,
  type ActorRole,
  type ApprovalRecord,
  type ArchiveNote,
  type Batch,
  type ClaimRecord,
  type ClaimType,
  type Experiment,
  type ExperimentDetailPayload,
  type ExperimentListItem,
  type ExperimentPlan,
  type HostCoverageInfo,
  type JsonValue,
  type PlanRevision,
  type ReportDocument,
  type ReviewThread,
  type ReviewThreadKind,
  type RevisionDiffSummary,
  type RunRecord,
  type ScopeResolution,
  type WorkbenchEvent,
} from '../shared/types.ts'
import { LocalBatchExecutor } from './executor.ts'
import {
  buildFrozenManifest,
  computeRevisionContentDigest,
  writeApprovalSnapshotFile,
} from './snapshot.ts'
import type { WorkbenchStore } from './store.ts'

export class WorkbenchError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: unknown

  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message)
    this.code = code
    this.status = status
    this.details = details
  }
}

export interface HostCoverageProvider {
  inspectHostCoverage(): HostCoverageInfo
}

export interface WorkbenchEventBus {
  emit(eventName: string, payload: unknown): void
}

export interface WorkbenchServiceOptions {
  readonly store: WorkbenchStore
  readonly pluginRootDir: string
  readonly coverageProvider?: HostCoverageProvider
  readonly eventBus?: WorkbenchEventBus
}

const DEFAULT_HOST_COVERAGE: HostCoverageInfo = {
  managedOnly: true,
  independentShellAvailable: true,
  detectedShellTools: ['bash', 'terminal'],
  permissionPreset: null,
  summary: '当前仅对实验工作台托管入口强制审批与核对；若宿主同时开放独立终端工具，独立终端中的运行不受工作台拦截，且不会获得「事前已批准」标记。',
}

export class WorkbenchService {
  readonly store: WorkbenchStore
  readonly executor: LocalBatchExecutor
  readonly pluginRootDir: string
  private readonly coverageProvider?: HostCoverageProvider
  private readonly eventBus?: WorkbenchEventBus

  constructor(options: WorkbenchServiceOptions) {
    this.store = options.store
    this.pluginRootDir = options.pluginRootDir
    this.coverageProvider = options.coverageProvider
    this.eventBus = options.eventBus
    this.executor = new LocalBatchExecutor(this.store, {
      onEvent: (event) => this.broadcastEvent(event),
    })

    // Reconcile any interrupted batches from a previous process crash/restart (PRD Section 4.3)
    const recovered = this.store.reconcileInterruptedOnStartup()
    for (const batch of recovered) {
      this.broadcastEvent({
        id: crypto.randomUUID(),
        experimentId: batch.experimentId,
        version: batch.version,
        batchId: batch.id,
        runId: null,
        attemptId: null,
        timestamp: new Date().toISOString(),
        actor: 'system',
        eventType: 'batch.needs_verification',
        targetType: 'batch',
        targetId: batch.id,
        summary: `批次 ${batch.id} 处于「状态待核实」`,
        payload: {},
      })
    }
  }

  dispose(): void {
    this.executor.dispose()
  }

  getHostCoverage(): HostCoverageInfo {
    try {
      return this.coverageProvider?.inspectHostCoverage() ?? DEFAULT_HOST_COVERAGE
    } catch {
      return DEFAULT_HOST_COVERAGE
    }
  }

  private broadcastEvent(event: WorkbenchEvent): void {
    if (!this.eventBus) return
    // PRD Section 6: Event broadcasts carry only necessary IDs & summary; receiving broadcast grants NO execution permission.
    try {
      this.eventBus.emit(WORKBENCH_EVENT_NAME, {
        eventId: event.id,
        experimentId: event.experimentId,
        version: event.version,
        batchId: event.batchId,
        eventType: event.eventType,
        actor: event.actor,
        timestamp: event.timestamp,
        summary: event.summary,
      })
    } catch {
      // Never allow external subscriber failure to break workbench
    }
  }

  private recordEvent(event: Omit<WorkbenchEvent, 'id' | 'timestamp'> & { id?: string; timestamp?: string }): WorkbenchEvent {
    const full: WorkbenchEvent = {
      id: event.id ?? crypto.randomUUID(),
      timestamp: event.timestamp ?? new Date().toISOString(),
      ...event,
    }
    this.store.insertEvent(full)
    this.broadcastEvent(full)
    return full
  }

  // ---- List & Detail ----

  listExperiments(filter?: {
    readonly project?: string
    readonly status?: string
    readonly query?: string
  }): ExperimentListItem[] {
    const all = this.store.listExperiments()
    const items: ExperimentListItem[] = []

    for (const exp of all) {
      if (filter?.project && filter.project !== 'all' && exp.project !== filter.project) continue
      if (filter?.status && filter.status !== 'all' && exp.status !== filter.status) continue

      const latestRev = this.store.getRevision(exp.id, exp.currentVersion)
      const reviews = this.store.listReviews(exp.id)
      const batches = this.store.listBatches(exp.id)
      const activeBatch = batches[0] ?? null

      if (filter?.query && filter.query.trim()) {
        const q = filter.query.trim().toLowerCase()
        const hay = [
          exp.id,
          exp.title,
          exp.project,
          latestRev?.plan.originalQuestion ?? '',
          latestRev?.plan.actualQuestion ?? '',
        ].join(' ').toLowerCase()
        if (!hay.includes(q)) continue
      }

      const unresolvedBlockersCount = latestRev
        ? reviews.filter(r => r.version === latestRev.version && r.blocking && !r.resolved).length
        : 0
      const scopeMismatchUnresolved = latestRev ? isScopeMismatchUnresolved(latestRev.plan) : false

      let needsMyAttention = false
      let attentionReason: string | null = null
      if (activeBatch?.status === 'needs_verification') {
        needsMyAttention = true
        attentionReason = '批次状态待核实'
      } else if (activeBatch?.status === 'paused_queue') {
        needsMyAttention = true
        attentionReason = '队列已暂停，需决策'
      } else if (latestRev?.status === 'in_review') {
        needsMyAttention = true
        if (unresolvedBlockersCount > 0) attentionReason = `待审查（${unresolvedBlockersCount} 项阻塞问题）`
        else if (scopeMismatchUnresolved) attentionReason = '待审查（需确认缩小后的问题或补对照组）'
        else attentionReason = '待你审查与批准'
      } else if (exp.status === 'completed' && !exp.archivedAt) {
        needsMyAttention = true
        attentionReason = '已完成，待审阅报告与归档'
      }

      items.push({
        experiment: exp,
        latestRevisionStatus: latestRev?.status ?? 'draft',
        plannedRunCount: latestRev?.plannedRuns.length ?? 0,
        unresolvedBlockersCount,
        scopeMismatchUnresolved,
        activeBatchStatus: activeBatch?.status ?? null,
        needsMyAttention,
        attentionReason,
      })
    }

    // Priority sort: needsMyAttention first, then updatedAt DESC (PRD Section 3.1)
    items.sort((a, b) => {
      if (a.needsMyAttention !== b.needsMyAttention) return a.needsMyAttention ? -1 : 1
      return b.experiment.updatedAt.localeCompare(a.experiment.updatedAt)
    })

    return items
  }

  getExperimentDetail(
    experimentId: string,
    version?: number,
    batchId?: string,
    options?: { readonly eventsLimit?: number },
  ): ExperimentDetailPayload {
    const experiment = this.store.getExperiment(experimentId)
    if (!experiment) {
      throw new WorkbenchError('NOT_FOUND', `Experiment not found: ${experimentId}`, 404)
    }
    const revisions = this.store.listRevisions(experimentId)
    if (revisions.length === 0) {
      throw new WorkbenchError('CORRUPT_STATE', `Experiment ${experimentId} has no plan revisions`, 500)
    }

    const selectedRevision =
      (version !== undefined ? revisions.find(r => r.version === version) : undefined)
      ?? revisions.find(r => r.version === experiment.currentVersion)
      ?? revisions[revisions.length - 1]!

    const reviews = this.store.listReviews(experimentId)
    const approvals = this.store.listApprovals(experimentId)
    const batches = this.store.listBatches(experimentId)
    const activeBatch =
      (batchId ? batches.find(b => b.id === batchId) : undefined)
      ?? batches.find(b => b.revisionId === selectedRevision.id)
      ?? batches[0]
      ?? null

    const runs = activeBatch ? this.store.listRuns(activeBatch.id) : []
    const attempts = activeBatch ? this.store.listAttemptsByBatch(activeBatch.id) : []
    const evidence = activeBatch ? this.store.listEvidenceByBatch(activeBatch.id) : []
    const claims = activeBatch ? this.store.listClaimsByBatch(activeBatch.id) : []
    const archiveNotes = this.store.listArchiveNotes(experimentId)
    const events = this.store.listEvents(experimentId, options?.eventsLimit ?? 200)
    const hostCoverage = this.getHostCoverage()

    const approvalGate = evaluateApprovalGate({
      revision: selectedRevision,
      currentVersion: experiment.currentVersion,
      reviews,
      experimentStatus: experiment.status,
    })

    // Generate live report whenever a batch exists OR for plan-only offline inspection
    const reportRevision = activeBatch
      ? (revisions.find(r => r.id === activeBatch.revisionId) ?? selectedRevision)
      : selectedRevision
    const reportApproval = activeBatch
      ? (approvals.find(a => a.id === activeBatch.approvalId) ?? null)
      : (approvals.find(a => a.revisionId === reportRevision.id) ?? null)

    const report = buildReportDocument({
      experiment,
      revision: reportRevision,
      approval: reportApproval,
      batch: activeBatch,
      runs,
      attempts,
      evidence,
      manualClaims: claims,
      archiveNotes,
    })

    // If branched from a parent experiment, compute diff against parent revision (T08!)
    let parentDiff: RevisionDiffSummary | null = null
    if (experiment.parentExperimentId && experiment.parentVersion !== null) {
      const parentRev = this.store.getRevision(experiment.parentExperimentId, experiment.parentVersion)
      if (parentRev) {
        const parentReviews = this.store.listReviews(experiment.parentExperimentId)
          .filter(r => r.version === parentRev.version).length
        parentDiff = diffRevisions(parentRev, selectedRevision, parentReviews)
      }
    }

    return {
      experiment,
      revisions,
      selectedRevision,
      reviews,
      approvals,
      batches,
      activeBatch,
      runs,
      attempts,
      evidence,
      claims,
      archiveNotes,
      events,
      approvalGate,
      hostCoverage,
      report,
      parentDiff,
    }
  }

  diffVersions(experimentId: string, fromVersion: number, toVersion: number): RevisionDiffSummary {
    const fromRev = this.store.getRevision(experimentId, fromVersion)
    const toRev = this.store.getRevision(experimentId, toVersion)
    if (!fromRev || !toRev) {
      throw new WorkbenchError('NOT_FOUND', `Revisions v${fromVersion}/v${toVersion} not found for ${experimentId}`, 404)
    }
    const oldComments = this.store.listReviews(experimentId).filter(r => r.version === fromVersion).length
    return diffRevisions(fromRev, toRev, oldComments)
  }

  // ---- Draft, Submit, Revise, Withdraw, Abandon ----

  createDraft(params: {
    readonly id?: string
    readonly project: string
    readonly title: string
    readonly sourceSessionId?: string | null
    readonly workspaceRoot?: string | null
    readonly plan: ExperimentPlan
    readonly changeSummary?: string
    readonly actor?: ActorRole
    readonly submitImmediately?: boolean
    readonly parentExperimentId?: string | null
    readonly parentVersion?: number | null
    readonly branchKind?: 'reproduce' | 'branch' | null
  }): { experiment: Experiment; revision: PlanRevision } {
    const actor = params.actor ?? 'agent'
    const now = new Date().toISOString()
    const expId = params.id?.trim() || this.store.nextExperimentId()
    const plannedRuns = expandPlannedRuns(params.plan)
    const contentDigest = computeRevisionContentDigest(params.plan, plannedRuns)
    const initialStatus = params.submitImmediately ? 'in_review' : 'draft'

    const experiment: Experiment = {
      id: expId,
      project: params.project.trim() || 'default',
      title: params.title.trim(),
      sourceSessionId: params.sourceSessionId ?? null,
      parentExperimentId: params.parentExperimentId ?? null,
      parentVersion: params.parentVersion ?? null,
      branchKind: params.branchKind ?? null,
      status: initialStatus,
      currentVersion: 1,
      workspaceRoot: params.workspaceRoot ?? null,
      archivedAt: null,
      archivedBy: null,
      archiveSummary: null,
      createdAt: now,
      updatedAt: now,
    }

    const revision: PlanRevision = {
      id: `${expId}:v1`,
      experimentId: expId,
      version: 1,
      parentVersion: null,
      status: initialStatus,
      frozen: false,
      changeSummary: params.changeSummary?.trim() || '初始草案',
      plan: params.plan,
      plannedRuns,
      frozenManifest: null,
      contentDigest,
      createdBy: actor,
      createdAt: now,
    }

    this.store.transaction(() => {
      this.store.insertExperiment(experiment)
      this.store.insertRevision(revision)
      this.recordEvent({
        experimentId: expId,
        version: 1,
        batchId: null,
        runId: null,
        attemptId: null,
        actor,
        eventType: initialStatus === 'in_review' ? 'plan.submitted' : 'plan.drafted',
        targetType: 'revision',
        targetId: revision.id,
        summary: initialStatus === 'in_review'
          ? `创建实验 ${expId}「${experiment.title}」并提交 v1 审查（计划运行 ${plannedRuns.length} 次）`
          : `创建实验草案 ${expId}「${experiment.title}」v1（计划运行 ${plannedRuns.length} 次）`,
        payload: {
          title: experiment.title,
          project: experiment.project,
          plannedRunCount: plannedRuns.length,
          adapter: params.plan.executionManifest.adapter,
        },
      })
    })

    return { experiment, revision }
  }

  submitForReview(experimentId: string, actor: ActorRole = 'agent'): PlanRevision {
    const exp = this.requireMutableExperiment(experimentId)
    const rev = this.store.getRevision(experimentId, exp.currentVersion)
    if (!rev) throw new WorkbenchError('NOT_FOUND', 'Current revision not found', 404)
    if (rev.frozen) throw new WorkbenchError('REVISION_FROZEN', '已批准冻结的版本不可重新提交，请创建新版本', 409)
    if (rev.status === 'in_review') return rev

    const now = new Date().toISOString()
    const nextRev: PlanRevision = { ...rev, status: 'in_review' }
    this.store.transaction(() => {
      this.store.updateRevision(nextRev)
      this.store.updateExperiment({ ...exp, status: 'in_review', updatedAt: now })
      this.recordEvent({
        experimentId,
        version: rev.version,
        batchId: null,
        runId: null,
        attemptId: null,
        actor,
        eventType: 'plan.submitted',
        targetType: 'revision',
        targetId: rev.id,
        summary: `提交 ${experimentId} v${rev.version} 进入待审查`,
        payload: { plannedRunCount: rev.plannedRuns.length },
      })
    })
    return nextRev
  }

  revisePlan(params: {
    readonly experimentId: string
    readonly nextPlan: ExperimentPlan
    readonly changeSummary: string
    readonly actor: ActorRole
    readonly submitForReview?: boolean
    readonly title?: string
  }): { revision: PlanRevision; diff: RevisionDiffSummary } {
    const exp = this.requireMutableExperiment(params.experimentId)
    const prevRev = this.store.getRevision(exp.id, exp.currentVersion)
    if (!prevRev) throw new WorkbenchError('NOT_FOUND', 'Previous revision not found', 404)

    const now = new Date().toISOString()
    const nextVersion = exp.currentVersion + 1
    // Always re-expand planned runs unless nextPlan explicitly supplies custom plannedRuns
    const normalizedPlan: ExperimentPlan = {
      ...params.nextPlan,
      design: {
        ...params.nextPlan.design,
        hypotheses: Array.isArray(params.nextPlan.design?.hypotheses) ? params.nextPlan.design.hypotheses : [],
        limitations: Array.isArray(params.nextPlan.design?.limitations) ? params.nextPlan.design.limitations : [],
      },
      groupsAndSamples: {
        ...params.nextPlan.groupsAndSamples,
        plannedRuns: undefined,
      },
    }
    const plannedRuns = expandPlannedRuns(normalizedPlan)
    const contentDigest = computeRevisionContentDigest(normalizedPlan, plannedRuns)
    const nextStatus = params.submitForReview !== false ? 'in_review' : 'draft'

    const nextRev: PlanRevision = {
      id: `${exp.id}:v${nextVersion}`,
      experimentId: exp.id,
      version: nextVersion,
      parentVersion: prevRev.version,
      status: nextStatus,
      frozen: false,
      changeSummary: params.changeSummary.trim() || `修订至 v${nextVersion}`,
      plan: normalizedPlan,
      plannedRuns,
      frozenManifest: null,
      contentDigest,
      createdBy: params.actor,
      createdAt: now,
    }

    const oldComments = this.store.listReviews(exp.id).filter(r => r.version === prevRev.version).length
    const diff = diffRevisions(prevRev, nextRev, oldComments)

    this.store.transaction(() => {
      // Mark previous non-frozen revision superseded; approved revisions stay approved & frozen!
      if (!prevRev.frozen && (prevRev.status === 'draft' || prevRev.status === 'in_review' || prevRev.status === 'changes_requested')) {
        this.store.updateRevision({ ...prevRev, status: 'superseded' })
      }
      this.store.insertRevision(nextRev)
      this.store.updateExperiment({
        ...exp,
        title: params.title?.trim() || exp.title,
        status: nextStatus,
        currentVersion: nextVersion,
        updatedAt: now,
      })
      this.recordEvent({
        experimentId: exp.id,
        version: nextVersion,
        batchId: null,
        runId: null,
        attemptId: null,
        actor: params.actor,
        eventType: 'plan.revised',
        targetType: 'revision',
        targetId: nextRev.id,
        summary: `生成新版本 v${nextVersion}（${prevRev.plannedRuns.length} → ${nextRev.plannedRuns.length} 次运行）：${nextRev.changeSummary}`,
        payload: {
          fromVersion: prevRev.version,
          toVersion: nextVersion,
          runCountBefore: diff.runCountBefore,
          runCountAfter: diff.runCountAfter,
          changedFieldCount: diff.fieldDiffs.length,
        },
      })
    })

    return { revision: nextRev, diff }
  }

  requestChanges(experimentId: string, reason: string, actor: ActorRole = 'researcher'): PlanRevision {
    const exp = this.requireMutableExperiment(experimentId)
    const rev = this.store.getRevision(experimentId, exp.currentVersion)
    if (!rev) throw new WorkbenchError('NOT_FOUND', 'Revision not found', 404)
    if (rev.frozen) throw new WorkbenchError('REVISION_FROZEN', '已批准冻结版本不可退回修改，请创建新版本', 409)
    const now = new Date().toISOString()
    const nextRev: PlanRevision = { ...rev, status: 'changes_requested' }
    this.store.transaction(() => {
      this.store.updateRevision(nextRev)
      this.store.updateExperiment({ ...exp, status: 'changes_requested', updatedAt: now })
      this.recordEvent({
        experimentId,
        version: rev.version,
        batchId: null,
        runId: null,
        attemptId: null,
        actor,
        eventType: 'plan.changes_requested',
        targetType: 'revision',
        targetId: rev.id,
        summary: `研究者要求修改 v${rev.version}：${reason || '请按审查意见修订方案'}`,
        payload: { reason },
      })
    })
    return nextRev
  }

  saveDraftHold(experimentId: string, actor: ActorRole = 'researcher'): PlanRevision {
    const exp = this.requireMutableExperiment(experimentId)
    const rev = this.store.getRevision(experimentId, exp.currentVersion)
    if (!rev) throw new WorkbenchError('NOT_FOUND', 'Revision not found', 404)
    if (rev.frozen) return rev
    const now = new Date().toISOString()
    const nextRev: PlanRevision = { ...rev, status: 'draft' }
    this.store.transaction(() => {
      this.store.updateRevision(nextRev)
      this.store.updateExperiment({ ...exp, status: 'draft', updatedAt: now })
      this.recordEvent({
        experimentId,
        version: rev.version,
        batchId: null,
        runId: null,
        attemptId: null,
        actor,
        eventType: 'plan.withdrawn',
        targetType: 'revision',
        targetId: rev.id,
        summary: `暂存 ${experimentId} v${rev.version} 为草案`,
        payload: {},
      })
    })
    return nextRev
  }

  abandonExperiment(experimentId: string, reason: string, actor: ActorRole = 'researcher'): Experiment {
    const exp = this.requireMutableExperiment(experimentId)
    const rev = this.store.getRevision(experimentId, exp.currentVersion)
    const now = new Date().toISOString()
    const nextExp: Experiment = { ...exp, status: 'abandoned', updatedAt: now }
    this.store.transaction(() => {
      if (rev && !rev.frozen) {
        this.store.updateRevision({ ...rev, status: 'withdrawn' })
      }
      this.store.updateExperiment(nextExp)
      this.recordEvent({
        experimentId,
        version: exp.currentVersion,
        batchId: null,
        runId: null,
        attemptId: null,
        actor,
        eventType: 'plan.abandoned',
        targetType: 'experiment',
        targetId: experimentId,
        summary: `放弃实验 ${experimentId}：${reason || '研究者决定放弃'}`,
        payload: { reason },
      })
    })
    return nextExp
  }

  // ---- Scope Alignment Resolution (PRD Section 3.2) ----

  resolveScopeMismatch(params: {
    readonly experimentId: string
    readonly resolution: Exclude<ScopeResolution, 'unresolved'>
    readonly decisionNote?: string
    readonly actor: ActorRole
  }): PlanRevision {
    if (params.actor !== 'researcher') {
      throw new WorkbenchError('FORBIDDEN', '只有研究者可以确认问题范围对齐或决定补充对照组', 403)
    }
    const exp = this.requireMutableExperiment(params.experimentId)
    const rev = this.store.getRevision(exp.id, exp.currentVersion)
    if (!rev) throw new WorkbenchError('NOT_FOUND', 'Revision not found', 404)
    if (rev.frozen) throw new WorkbenchError('REVISION_FROZEN', '已冻结版本不可修改', 409)

    const now = new Date().toISOString()

    if (params.resolution === 'accepted_narrowed') {
      // Keep originalQuestion AND record decision (PRD Section 3.2)
      const nextPlan: ExperimentPlan = {
        ...rev.plan,
        scopeAlignment: {
          ...rev.plan.scopeAlignment,
          resolution: 'accepted_narrowed',
          resolvedBy: 'researcher',
          resolvedAt: now,
          decisionNote: params.decisionNote?.trim() || '研究者接受缩小后的可回答问题，保留原问题与本项决策记录。',
        },
      }
      const nextDigest = computeRevisionContentDigest(nextPlan, rev.plannedRuns)
      const nextRev: PlanRevision = { ...rev, plan: nextPlan, contentDigest: nextDigest }

      this.store.transaction(() => {
        this.store.updateRevision(nextRev)
        this.store.updateExperiment({ ...exp, updatedAt: now })
        this.recordEvent({
          experimentId: exp.id,
          version: rev.version,
          batchId: null,
          runId: null,
          attemptId: null,
          actor: 'researcher',
          eventType: 'scope.resolved',
          targetType: 'revision',
          targetId: rev.id,
          summary: `研究者接受缩小后的问题（保留原问题「${rev.plan.originalQuestion}」）`,
          payload: { resolution: 'accepted_narrowed', decisionNote: nextPlan.scopeAlignment.decisionNote ?? '' },
        })
      })
      return nextRev
    }

    // `added_control`: create a new revision adding a "C 组（无慢速记忆基线对照）" and aligning the question!
    const existingGroups = rev.plan.groupsAndSamples.groups
    const controlId = existingGroups.some(g => g.id === 'C') ? `CTRL_${existingGroups.length + 1}` : 'C'
    const baseHeld = existingGroups[0]?.heldConstant ?? {}
    const controlGroup = {
      id: controlId,
      name: `${controlId} 组（基线对照组）`,
      description: '补充对照组以直接回答原问题',
      changedVariables: { control_baseline: true, update_period: 0 },
      heldConstant: baseHeld,
    }
    const newGroups = [...existingGroups, controlGroup]
    const oldRunCount = rev.plannedRuns.length
    const newRunCount = newGroups.length * Math.max(1, rev.plan.groupsAndSamples.seeds.length || rev.plan.groupsAndSamples.replicatesPerGroup)
    const scaled = scaleEstimatedCost(rev.plan, oldRunCount, newRunCount)

    const nextPlan: ExperimentPlan = {
      ...rev.plan,
      actualQuestion: rev.plan.originalQuestion,
      scopeAlignment: {
        aligned: true,
        discrepancyNote: undefined,
        resolution: 'added_control',
        resolvedBy: 'researcher',
        resolvedAt: now,
        decisionNote: params.decisionNote?.trim() || `已补充基线对照组 ${controlGroup.name} 以对齐原问题。`,
      },
      comparisonSummary: `${rev.plan.comparisonSummary} 新增 ${controlGroup.name}，共 ${newRunCount} 次运行。`,
      groupsAndSamples: {
        ...rev.plan.groupsAndSamples,
        groups: newGroups,
        plannedRuns: undefined,
      },
      budgetAndAuthorization: {
        ...rev.plan.budgetAndAuthorization,
        estimatedDurationMin: scaled.min,
        estimatedDurationMax: scaled.max,
        maxRuns: {
          ...rev.plan.budgetAndAuthorization.maxRuns,
          value: Math.max(rev.plan.budgetAndAuthorization.maxRuns.value, newRunCount),
        },
      },
    }

    const { revision } = this.revisePlan({
      experimentId: exp.id,
      nextPlan,
      changeSummary: `补充对照组「${controlGroup.name}」以对齐原问题（总运行次数 ${oldRunCount} → ${newRunCount}）`,
      actor: 'researcher',
      submitForReview: true,
    })
    return revision
  }

  // ---- Field-Level Review & Blockers (PRD Section 3.3) ----

  addReviewComment(params: {
    readonly experimentId: string
    readonly version: number
    readonly fieldPath: string
    readonly fieldLabel: string
    readonly capturedValue: JsonValue
    readonly kind: ReviewThreadKind
    readonly question: string
    readonly blocking?: boolean
    readonly actor: ActorRole
  }): ReviewThread {
    const exp = this.store.getExperiment(params.experimentId)
    if (!exp) throw new WorkbenchError('NOT_FOUND', `Experiment not found: ${params.experimentId}`, 404)
    const rev = this.store.getRevision(exp.id, params.version)
    if (!rev) throw new WorkbenchError('NOT_FOUND', `Revision v${params.version} not found`, 404)

    const now = new Date().toISOString()
    // Only researcher can mark a comment as blocking approval
    const blocking = params.actor === 'researcher' && Boolean(params.blocking)

    const thread: ReviewThread = {
      id: `rev-${crypto.randomUUID().slice(0, 8)}`,
      experimentId: exp.id,
      version: params.version,
      fieldPath: params.fieldPath,
      fieldLabel: params.fieldLabel,
      capturedValue: toLosslessJson(params.capturedValue),
      kind: params.kind,
      question: params.question.trim(),
      answer: null,
      answeredBy: null,
      answeredAt: null,
      blocking,
      resolved: false,
      resolvedBy: null,
      resolvedAt: null,
      createdBy: params.actor,
      createdAt: now,
    }

    this.store.transaction(() => {
      this.store.insertReview(thread)
      this.recordEvent({
        experimentId: exp.id,
        version: params.version,
        batchId: null,
        runId: null,
        attemptId: null,
        actor: params.actor,
        eventType: 'review.commented',
        targetType: 'review',
        targetId: thread.id,
        summary: `在 v${params.version} 字段「${thread.fieldLabel}」添加${blocking ? '【阻塞】' : ''}追问：${thread.question.slice(0, 80)}`,
        payload: { fieldPath: thread.fieldPath, kind: thread.kind, blocking },
      })
    })
    return thread
  }

  answerReviewComment(params: {
    readonly threadId: string
    readonly answer: string
    readonly actor: ActorRole
  }): ReviewThread {
    const thread = this.store.getReview(params.threadId)
    if (!thread) throw new WorkbenchError('NOT_FOUND', `Review thread not found: ${params.threadId}`, 404)
    const now = new Date().toISOString()
    // Answering NEVER automatically clears `blocking` or sets `resolved = true` (PRD Section 3.3!)
    const updated: ReviewThread = {
      ...thread,
      answer: params.answer.trim(),
      answeredBy: params.actor,
      answeredAt: now,
    }
    this.store.transaction(() => {
      this.store.updateReview(updated)
      this.recordEvent({
        experimentId: thread.experimentId,
        version: thread.version,
        batchId: null,
        runId: null,
        attemptId: null,
        actor: params.actor,
        eventType: 'review.answered',
        targetType: 'review',
        targetId: thread.id,
        summary: `${params.actor === 'agent' ? 'Agent' : '研究者'}答复了「${thread.fieldLabel}」的追问（普通问答不修改方案，亦不自动解除阻塞）`,
        payload: { fieldPath: thread.fieldPath },
      })
    })
    return updated
  }

  setReviewBlockerState(params: {
    readonly threadId: string
    readonly blocking?: boolean
    readonly resolved?: boolean
    readonly actor: ActorRole
  }): ReviewThread {
    // PRD Section 3.3: ONLY the researcher can mark/resolve blocking review items!
    if (params.actor !== 'researcher') {
      throw new WorkbenchError('FORBIDDEN', '只有研究者可以设置或解除“批准前必须解决”阻塞状态', 403)
    }
    const thread = this.store.getReview(params.threadId)
    if (!thread) throw new WorkbenchError('NOT_FOUND', `Review thread not found: ${params.threadId}`, 404)
    const now = new Date().toISOString()
    const nextBlocking = params.blocking !== undefined ? params.blocking : thread.blocking
    const nextResolved = params.resolved !== undefined ? params.resolved : thread.resolved

    const updated: ReviewThread = {
      ...thread,
      blocking: nextBlocking,
      resolved: nextResolved,
      resolvedBy: nextResolved ? 'researcher' : null,
      resolvedAt: nextResolved ? now : null,
    }

    this.store.transaction(() => {
      this.store.updateReview(updated)
      this.recordEvent({
        experimentId: thread.experimentId,
        version: thread.version,
        batchId: null,
        runId: null,
        attemptId: null,
        actor: 'researcher',
        eventType: nextResolved ? 'review.blocker_resolved' : 'review.blocker_toggled',
        targetType: 'review',
        targetId: thread.id,
        summary: nextResolved
          ? `研究者解除了「${thread.fieldLabel}」的阻塞问题`
          : `研究者更新了「${thread.fieldLabel}」阻塞状态（blocking=${nextBlocking}）`,
        payload: { blocking: nextBlocking, resolved: nextResolved },
      })
    })
    return updated
  }

  // ---- Researcher-Only Idempotent Approval & Execution Launch (PRD Sections 4.1, T02, T04) ----

  approveAndOptionallyLaunch(params: {
    readonly experimentId: string
    readonly version: number
    readonly contentDigest: string
    readonly idempotencyKey: string
    readonly confirmedAuthorizations: readonly string[]
    readonly actor: ActorRole
    readonly launch?: boolean
    readonly supersedesBatchId?: string | null
  }): { approval: ApprovalRecord; batch: Batch | null; deduplicated: boolean } {
    // Hard security boundary: Agent CANNOT approve!
    if (params.actor !== 'researcher') {
      throw new WorkbenchError('FORBIDDEN', 'Agent 不能自行授予实验批准；必须由研究者通过界面显式批准', 403)
    }

    const idempotencyKey = params.idempotencyKey.trim()
    if (!idempotencyKey) {
      throw new WorkbenchError('INVALID_INPUT', '缺少幂等键 idempotencyKey', 400)
    }

    const exp = this.store.getExperiment(params.experimentId)
    if (!exp) throw new WorkbenchError('NOT_FOUND', `Experiment not found: ${params.experimentId}`, 404)

    const rev = this.store.getRevision(exp.id, params.version)
    if (!rev) throw new WorkbenchError('NOT_FOUND', `Revision v${params.version} not found`, 404)

    // 1. Require exact consent even on retries. Never trust item descriptions from the client.
    if (!['plan-only', 'fixture-simulator', 'local-process'].includes(rev.plan.executionManifest.adapter)) {
      throw new WorkbenchError('INVALID_INPUT', '未知执行方式，无法核实授权范围', 400)
    }
    const authorizationItems = reviewAuthorizations(rev.plan)
    const confirmedAuthorizations = authorizationItems.map(item => item.id)
    const submitted = params.confirmedAuthorizations
    if (!Array.isArray(submitted) || submitted.length !== confirmedAuthorizations.length
      || !confirmedAuthorizations.every(id => submitted.includes(id))) {
      throw new WorkbenchError('AUTHORIZATION_MISMATCH', '请逐项确认当前版本的全部授权，不得遗漏、重复或添加其他授权。', 400)
    }

    // 2. If this exact revision was ALREADY approved (e.g. second tab/click with different key),
    //    enforce "批准一次对应一个确定批次" and return existing approval + batch idempotently!
    const findDuplicate = () => {
      const byKey = this.store.getApprovalByIdempotencyKey(idempotencyKey)
      if (byKey && (byKey.revisionId !== rev.id || byKey.contentDigest !== params.contentDigest)) {
        throw new WorkbenchError('IDEMPOTENCY_CONFLICT', '此幂等键已绑定其他版本或内容摘要，请刷新后重审', 409)
      }
      const approval = byKey ?? this.store.getApprovalByRevisionId(rev.id)
      if (approval && approval.contentDigest !== params.contentDigest) {
        throw new WorkbenchError('ALREADY_APPROVED', `版本 v${rev.version} 已批准并冻结，请创建新版本后再审查批准`, 409)
      }
      return approval
    }
    const existing = findDuplicate()
    if (existing) {
      return { approval: existing, batch: this.store.getBatchByApprovalId(existing.id), deduplicated: true }
    }

    // 3. Evaluate all approval gate checks (T02: stale version, blockers, scope mismatch, hard limits, status)
    const reviews = this.store.listReviews(exp.id)
    const gate = evaluateApprovalGate({
      revision: rev,
      currentVersion: exp.currentVersion,
      reviews,
      expectedContentDigest: params.contentDigest,
      experimentStatus: exp.status,
    })

    if (!gate.canApprove) {
      const code = gate.staleVersion
        ? 'STALE_REVISION'
        : gate.unresolvedBlockers.length > 0
          ? 'UNRESOLVED_BLOCKERS'
          : gate.scopeMismatchUnresolved
            ? 'SCOPE_MISMATCH_UNRESOLVED'
            : gate.unenforceableHardLimits.length > 0
              ? 'UNENFORCEABLE_HARD_LIMIT'
              : 'APPROVAL_BLOCKED'
      throw new WorkbenchError(code, gate.reasons.join('；'), 409, gate)
    }

    const shouldCreateBatch = rev.plan.executionManifest.adapter !== 'plan-only'
    const shouldAutoLaunch = shouldCreateBatch && params.launch !== false
    const now = new Date().toISOString()
    const approvalId = `appr-${crypto.randomUUID().slice(0, 8)}`
    const batchId = shouldCreateBatch ? this.store.nextBatchId() : null
    const expArtifactDir = this.store.getExperimentArtifactDir(exp.id)
    const batchArtifactDir = batchId
      ? path.join(expArtifactDir, 'batches', batchId)
      : path.join(expArtifactDir, 'revisions', `v${rev.version}`)

    const frozenManifest = buildFrozenManifest(rev, batchArtifactDir, exp.workspaceRoot)
    const hostCoverage = this.getHostCoverage()

    const frozenRevision: PlanRevision = {
      ...rev,
      status: 'approved',
      frozen: true,
      frozenManifest,
    }

    const snapshotPath = writeApprovalSnapshotFile(
      path.join(expArtifactDir, 'revisions'),
      rev.version,
      {
        approvalId,
        experimentId: exp.id,
        version: rev.version,
        contentDigest: rev.contentDigest,
        manifestDigest: frozenManifest.manifestDigest,
        approvedBy: 'researcher',
        approvedAt: now,
        confirmedAuthorizations,
        authorizationItems,
        hostCoverage,
        plan: rev.plan,
        plannedRuns: rev.plannedRuns,
        frozenManifest,
      },
    )

    const approval: ApprovalRecord = {
      id: approvalId,
      experimentId: exp.id,
      revisionId: rev.id,
      version: rev.version,
      contentDigest: rev.contentDigest,
      manifestDigest: frozenManifest.manifestDigest,
      approvedRunCount: rev.plannedRuns.length,
      approvedBy: 'researcher',
      idempotencyKey,
      snapshotPath,
      hostCoverage,
      approvedAt: now,
    }

    let createdBatch: Batch | null = null

    try {
      this.store.transaction(() => {
        // Re-check inside exclusive SQLite transaction for strict concurrency safety (T04!)
        const dup = findDuplicate()
        if (dup) {
          throw Object.assign(new Error('DEDUP'), { existingApproval: dup })
        }

        this.store.updateRevision(frozenRevision)
        this.store.insertApproval(approval)
        this.store.updateExperiment({
          ...exp,
          status: shouldCreateBatch ? 'approved' : 'completed',
          updatedAt: now,
        })

        this.recordEvent({
          experimentId: exp.id,
          version: rev.version,
          batchId,
          runId: null,
          attemptId: null,
          actor: 'researcher',
          eventType: 'plan.approved',
          targetType: 'approval',
          targetId: approval.id,
          summary: shouldCreateBatch
            ? `研究者批准 v${rev.version}（共 ${rev.plannedRuns.length} 次运行），已冻结快照并创建批次 ${batchId}`
            : `研究者批准并冻结 v${rev.version}（plan-only，不启动执行器）`,
          payload: {
            approvalId: approval.id,
            batchId,
            manifestDigest: frozenManifest.manifestDigest,
            approvedRunCount: rev.plannedRuns.length,
            confirmedAuthorizations,
            authorizationItems,
          },
        })

        if (batchId) {
          createdBatch = {
            id: batchId,
            experimentId: exp.id,
            revisionId: rev.id,
            version: rev.version,
            approvalId: approval.id,
            status: 'pending',
            supersedesBatchId: params.supersedesBatchId ?? null,
            preApprovedBadge: true,
            hostCoverage,
            preflightStatus: 'pending',
            preflightDiffs: [],
            startedAt: null,
            endedAt: null,
            lastHeartbeatAt: null,
            pauseQueueRequestedAt: null,
            stopRequestedAt: null,
            exitReason: null,
            createdAt: now,
          }
          this.store.insertBatch(createdBatch)

          for (const runSpec of rev.plannedRuns) {
            const runRecord: RunRecord = {
              id: `run-${batchId.toLowerCase()}-${String(runSpec.runIndex).padStart(2, '0')}`,
              batchId,
              experimentId: exp.id,
              runIndex: runSpec.runIndex,
              runKey: runSpec.runKey,
              groupId: runSpec.groupId,
              groupName: runSpec.groupName,
              unitId: runSpec.unitId,
              seed: runSpec.seed,
              purpose: runSpec.purpose,
              plannedParams: runSpec.params,
              effectiveParams: null,
              configVerification: 'pending',
              configDiffs: [],
              status: 'pending',
              exclusionReason: null,
              metrics: null,
              artifactPaths: [],
              startedAt: null,
              endedAt: null,
            }
            this.store.insertRun(runRecord)
          }
        }
      })
    } catch (err: any) {
      if (err?.existingApproval) {
        const existingApproval = err.existingApproval as ApprovalRecord
        return {
          approval: existingApproval,
          batch: this.store.getBatchByApprovalId(existingApproval.id),
          deduplicated: true,
        }
      }
      throw err
    }

    // Launch asynchronously unless caller explicitly asked only to create the pending batch (e.g. T05 preflight test)
    if (createdBatch && shouldAutoLaunch) {
      void this.executor.startBatch((createdBatch as Batch).id)
    }

    return { approval, batch: createdBatch, deduplicated: false }
  }

  /**
   * Explicitly start an already-approved `pending` batch (always researcher-gated).
   */
  launchApprovedBatch(batchId: string, actor: ActorRole): Promise<void> {
    if (actor !== 'researcher') {
      throw new WorkbenchError('FORBIDDEN', '只有研究者可以启动已批准的批次', 403)
    }
    const batch = this.store.getBatch(batchId)
    if (!batch) throw new WorkbenchError('NOT_FOUND', `Batch not found: ${batchId}`, 404)
    const approval = this.store.getApproval(batch.approvalId)
    if (!approval) {
      throw new WorkbenchError('NO_APPROVAL', '批次缺少有效批准记录，拒绝启动', 403)
    }
    if (batch.status !== 'pending') {
      throw new WorkbenchError('INVALID_STATE', `批次当前状态为 ${batch.status}，不可重复启动`, 409)
    }
    return this.executor.startBatch(batchId)
  }

  /**
   * Mark a single run as excluded or remove its metric record (e.g. for T07 missing-pair verification
   * or researcher-documented run exclusion).
   */
  excludeRun(params: {
    readonly runId: string
    readonly reason: string
    readonly actor: ActorRole
  }): RunRecord {
    if (params.actor !== 'researcher') {
      throw new WorkbenchError('FORBIDDEN', '只有研究者可以排除运行记录', 403)
    }
    const run = this.store.getRun(params.runId)
    if (!run) throw new WorkbenchError('NOT_FOUND', `Run not found: ${params.runId}`, 404)
    const exp = this.requireMutableExperiment(run.experimentId)
    const now = new Date().toISOString()
    const updated: RunRecord = {
      ...run,
      status: 'excluded',
      exclusionReason: params.reason.trim() || '研究者按排除规则标记为排除',
      metrics: null,
    }
    this.store.transaction(() => {
      this.store.updateRun(updated)
      this.store.deleteMetricsEvidenceForRun(run.id)
      this.recordEvent({
        experimentId: exp.id,
        version: exp.currentVersion,
        batchId: run.batchId,
        runId: run.id,
        attemptId: null,
        actor: 'researcher',
        eventType: 'run.excluded',
        targetType: 'run',
        targetId: run.id,
        summary: `研究者排除了运行 ${run.runKey}：${updated.exclusionReason}`,
        payload: { runKey: run.runKey, reason: updated.exclusionReason ?? '' },
      })
    })
    return updated
  }

  /**
   * Add a manual claim (`agent_interpretation` or `post_hoc_finding`).
   * Strictly enforces PRD Section 4.3 & 5.4: Agent/post-hoc claims can NEVER overwrite
   * `observed_fact` or `prespecified_decision`!
   */
  addClaim(params: {
    readonly experimentId: string
    readonly batchId: string
    readonly claimType: ClaimType
    readonly title: string
    readonly text: string
    readonly formula?: string | null
    readonly evidenceIds?: readonly string[]
    readonly actor: ActorRole
  }): ClaimRecord {
    const exp = this.requireMutableExperiment(params.experimentId)
    const batch = this.store.getBatch(params.batchId)
    if (!batch || batch.experimentId !== exp.id) {
      throw new WorkbenchError('NOT_FOUND', `Batch ${params.batchId} not found`, 404)
    }
    if (params.claimType === 'observed_fact' || params.claimType === 'prespecified_decision') {
      throw new WorkbenchError(
        'FORBIDDEN_CLAIM_TYPE',
        '观测事实与按预定规则判断由系统根据获批规则与原始证据自动生成，不可手工覆盖；请使用 agent_interpretation 或 post_hoc_finding。',
        400,
      )
    }
    const now = new Date().toISOString()
    const claim: ClaimRecord = {
      id: `claim-${crypto.randomUUID().slice(0, 8)}`,
      experimentId: exp.id,
      batchId: batch.id,
      claimType: params.claimType,
      title: params.title.trim(),
      text: params.text.trim(),
      formula: params.formula ?? null,
      numericValue: null,
      unit: null,
      inputs: [],
      evidenceIds: [...(params.evidenceIds ?? [])],
      missingGaps: [],
      createdBy: params.actor,
      createdAt: now,
    }
    this.store.transaction(() => {
      this.store.insertClaim(claim)
      this.recordEvent({
        experimentId: exp.id,
        version: batch.version,
        batchId: batch.id,
        runId: null,
        attemptId: null,
        actor: params.actor,
        eventType: 'claim.added',
        targetType: 'claim',
        targetId: claim.id,
        summary: `添加${claim.claimType === 'post_hoc_finding' ? '事后探索发现' : 'Agent 解释'}：「${claim.title}」`,
        payload: { claimType: claim.claimType },
      })
    })
    return claim
  }

  // ---- Archive, Append-Only Notes, Reproduce & Branch (PRD Section 5 & T08) ----

  archiveExperiment(params: {
    readonly experimentId: string
    readonly summary: string
    readonly actor: ActorRole
  }): Experiment {
    if (params.actor !== 'researcher') {
      throw new WorkbenchError('FORBIDDEN', '只有研究者可以归档实验', 403)
    }
    const exp = this.store.getExperiment(params.experimentId)
    if (!exp) throw new WorkbenchError('NOT_FOUND', `Experiment not found: ${params.experimentId}`, 404)
    if (exp.status === 'archived') return exp

    const activeBatches = this.store.listBatches(exp.id).filter(b => b.status === 'running')
    if (activeBatches.length > 0) {
      throw new WorkbenchError('BATCH_RUNNING', '尚有正在运行的批次，请先等待完成或停止后再归档', 409)
    }

    const now = new Date().toISOString()
    const updated: Experiment = {
      ...exp,
      status: 'archived',
      archivedAt: now,
      archivedBy: 'researcher',
      archiveSummary: params.summary.trim() || '研究者已审阅并归档。',
      updatedAt: now,
    }

    this.store.transaction(() => {
      this.store.updateExperiment(updated)
      if (params.summary.trim()) {
        this.store.insertArchiveNote({
          id: `note-${crypto.randomUUID().slice(0, 8)}`,
          experimentId: exp.id,
          author: '研究者',
          role: 'researcher',
          content: `[归档意见] ${params.summary.trim()}`,
          createdAt: now,
        })
      }
      this.recordEvent({
        experimentId: exp.id,
        version: exp.currentVersion,
        batchId: null,
        runId: null,
        attemptId: null,
        actor: 'researcher',
        eventType: 'experiment.archived',
        targetType: 'experiment',
        targetId: exp.id,
        summary: `实验 ${exp.id} 已归档（原记录转为只读，后续说明仅支持追加）`,
        payload: { archiveSummary: updated.archiveSummary ?? '' },
      })
    })

    return updated
  }

  appendArchiveNote(params: {
    readonly experimentId: string
    readonly content: string
    readonly author?: string
    readonly actor: ActorRole
  }): ArchiveNote {
    const exp = this.store.getExperiment(params.experimentId)
    if (!exp) throw new WorkbenchError('NOT_FOUND', `Experiment not found: ${params.experimentId}`, 404)
    if (!params.content.trim()) {
      throw new WorkbenchError('INVALID_INPUT', '补充说明内容不能为空', 400)
    }
    const now = new Date().toISOString()
    const note: ArchiveNote = {
      id: `note-${crypto.randomUUID().slice(0, 8)}`,
      experimentId: exp.id,
      author: params.author?.trim() || (params.actor === 'researcher' ? '研究者' : 'Agent'),
      role: params.actor,
      content: params.content.trim(),
      createdAt: now,
    }
    this.store.transaction(() => {
      this.store.insertArchiveNote(note)
      this.recordEvent({
        experimentId: exp.id,
        version: exp.currentVersion,
        batchId: null,
        runId: null,
        attemptId: null,
        actor: params.actor,
        eventType: 'experiment.note_appended',
        targetType: 'experiment',
        targetId: exp.id,
        summary: `追加归档补充说明（原记录保持只读）`,
        payload: { noteId: note.id },
      })
    })
    return note
  }

  reproduceOrBranch(params: {
    readonly sourceExperimentId: string
    readonly sourceVersion?: number
    readonly kind: 'reproduce' | 'branch'
    readonly newTitle?: string
    readonly changeSummary?: string
    readonly modifiedPlan?: ExperimentPlan
    readonly actor: ActorRole
    readonly submitForReview?: boolean
  }): {
    experiment: Experiment
    revision: PlanRevision
    diff: RevisionDiffSummary | null
    missingPrerequisites: string[]
  } {
    const sourceExp = this.store.getExperiment(params.sourceExperimentId)
    if (!sourceExp) {
      throw new WorkbenchError('NOT_FOUND', `Source experiment not found: ${params.sourceExperimentId}`, 404)
    }
    const version = params.sourceVersion ?? sourceExp.currentVersion
    const sourceRev = this.store.getRevision(sourceExp.id, version)
    if (!sourceRev) {
      throw new WorkbenchError('NOT_FOUND', `Source revision v${version} not found`, 404)
    }

    const nextPlan: ExperimentPlan = params.kind === 'branch' && params.modifiedPlan
      ? params.modifiedPlan
      : structuredClone(sourceRev.plan)

    const defaultTitle = params.kind === 'reproduce'
      ? `${sourceExp.title}（复现自 ${sourceExp.id} v${version}）`
      : `${sourceExp.title}（分支自 ${sourceExp.id} v${version}）`

    // NEVER inherit approval! Always starts as draft / in_review with frozen=false!
    const created = this.createDraft({
      project: sourceExp.project,
      title: params.newTitle?.trim() || defaultTitle,
      sourceSessionId: sourceExp.sourceSessionId,
      workspaceRoot: sourceExp.workspaceRoot,
      plan: nextPlan,
      changeSummary: params.changeSummary?.trim()
        || (params.kind === 'reproduce'
          ? `完整复现 ${sourceExp.id} v${version} 的配置（未继承原批准授权）`
          : `从 ${sourceExp.id} v${version} 创建分支并修改方案（未继承原批准授权）`),
      actor: params.actor,
      submitImmediately: params.submitForReview === true,
      parentExperimentId: sourceExp.id,
      parentVersion: version,
      branchKind: params.kind,
    })

    // Check reproduction prerequisites (missing local input files or unverified code)
    const missingPrerequisites: string[] = []
    const baseDir = sourceExp.workspaceRoot ?? process.cwd()
    for (const inp of nextPlan.executionManifest.inputs) {
      const resolved = path.isAbsolute(inp.path) ? inp.path : path.resolve(baseDir, inp.path)
      if (!fs.existsSync(resolved)) {
        missingPrerequisites.push(`缺少输入数据文件：${inp.label}（${inp.path}）${inp.externalNote ? ` — ${inp.externalNote}` : ''}`)
      }
    }
    if (nextPlan.executionManifest.adapter === 'local-process') {
      const scriptArg = nextPlan.executionManifest.argsTemplate[0]
      if (scriptArg && !scriptArg.startsWith('-')) {
        const resolved = path.isAbsolute(scriptArg) ? scriptArg : path.resolve(baseDir, scriptArg)
        if (!fs.existsSync(resolved)) {
          missingPrerequisites.push(`缺少本地执行脚本：${scriptArg}`)
        }
      }
    }
    if (!nextPlan.executionManifest.codeVersion.commit) {
      missingPrerequisites.push('来源方案未固定 Git Commit，复现前请确认代码版本一致')
    }

    const oldComments = this.store.listReviews(sourceExp.id).filter(r => r.version === version).length
    const diff = diffRevisions(sourceRev, created.revision, oldComments)

    this.recordEvent({
      experimentId: created.experiment.id,
      version: 1,
      batchId: null,
      runId: null,
      attemptId: null,
      actor: params.actor,
      eventType: 'experiment.branched',
      targetType: 'experiment',
      targetId: created.experiment.id,
      summary: `从 ${sourceExp.id} v${version} 创建${params.kind === 'reproduce' ? '复现' : '分支'}草案 ${created.experiment.id}（不继承原批准）`,
      payload: {
        parentExperimentId: sourceExp.id,
        parentVersion: version,
        branchKind: params.kind,
        diffCount: diff.fieldDiffs.length,
        missingPrerequisitesCount: missingPrerequisites.length,
      },
    })

    return {
      experiment: created.experiment,
      revision: created.revision,
      diff,
      missingPrerequisites,
    }
  }

  recordExport(params: {
    readonly experimentId: string
    readonly version: number
    readonly batchId: string | null
    readonly filename: string
    readonly fileCount: number
    readonly totalBytes: number
    readonly actor?: ActorRole
  }): WorkbenchEvent {
    return this.recordEvent({
      experimentId: params.experimentId,
      version: params.version,
      batchId: params.batchId,
      runId: null,
      attemptId: null,
      actor: params.actor ?? 'researcher',
      eventType: 'experiment.exported',
      targetType: 'export',
      targetId: params.filename,
      summary: `导出离线复核包 ${params.filename}（共 ${params.fileCount} 个文件）`,
      payload: {
        filename: params.filename,
        fileCount: params.fileCount,
        totalBytes: params.totalBytes,
      },
    })
  }

  // ---- Built-in Demo / Seed Creators (Path A & Path B) ----

  seedPathA(options?: {
    readonly mode?: 'fixture-simulator' | 'local-process'
    readonly sourceSessionId?: string | null
    readonly omitBSeed33?: boolean
  }): ExperimentDetailPayload {
    const mode = options?.mode ?? 'fixture-simulator'
    const v1Plan = createPathAPlan({
      mode,
      workingDir: this.pluginRootDir,
      scriptPath: path.join(this.pluginRootDir, 'examples', 'memory-recall-sim.mjs'),
      inputDataPath: path.join(this.pluginRootDir, 'examples', 'memory-recall-dataset.json'),
      seeds: [11, 22],
      omitBSeed33: options?.omitBSeed33,
    })

    const { experiment } = this.createDraft({
      project: 'slow-memory',
      title: mode === 'local-process'
        ? '慢速记忆更新周期与延迟召回（本地真实脚本）'
        : '慢速记忆更新周期与延迟召回',
      sourceSessionId: options?.sourceSessionId ?? null,
      workspaceRoot: this.pluginRootDir,
      plan: v1Plan,
      changeSummary: '初始方案 v1：每组先用 2 个种子试探',
      actor: 'agent',
      submitImmediately: true,
    })

    // Add a v1 researcher question so v1 -> v2 shows pinned comments on old version!
    const thread = this.addReviewComment({
      experimentId: experiment.id,
      version: 1,
      fieldPath: 'groupsAndSamples.seeds',
      fieldLabel: '随机种子列表',
      capturedValue: [11, 22],
      kind: 'why',
      question: '为什么只用 2 个种子？能不能至少用 3 个种子配对？',
      blocking: false,
      actor: 'researcher',
    })
    this.answerReviewComment({
      threadId: thread.id,
      answer: 'v1 最初按最小探索预算设为 2 个种子；增加到 3 个种子（11, 22, 33）总运行次数由 4 次增至 6 次，能在不显著拉高成本的前提下检出单个种子的方向波动。已修订为 v2。',
      actor: 'agent',
    })

    const v2Plan = createPathAPlan({
      mode,
      workingDir: this.pluginRootDir,
      scriptPath: path.join(this.pluginRootDir, 'examples', 'memory-recall-sim.mjs'),
      inputDataPath: path.join(this.pluginRootDir, 'examples', 'memory-recall-dataset.json'),
      seeds: [11, 22, 33],
      omitBSeed33: options?.omitBSeed33,
    })

    this.revisePlan({
      experimentId: experiment.id,
      nextPlan: v2Plan,
      changeSummary: '按研究者追问将每组种子由 2 个扩充至 3 个（11, 22, 33），总运行次数 4 → 6 次',
      actor: 'agent',
      submitForReview: true,
    })

    return this.getExperimentDetail(experiment.id)
  }

  seedPathB(options?: {
    readonly sourceSessionId?: string | null
    readonly includeBranches?: boolean
  }): { main: ExperimentDetailPayload; roadBranch?: ExperimentDetailPayload; playerBatch?: ExperimentDetailPayload } {
    const plan = createPathBGuidedGrowthPlan()
    const { experiment } = this.createDraft({
      project: 'guided-growth',
      title: 'Guided Growth · 回收距离与城市聚集程度',
      sourceSessionId: options?.sourceSessionId ?? null,
      workspaceRoot: this.pluginRootDir,
      plan,
      changeSummary: '初始草案（待核实目标游戏版本回收距离可配置性，未假定引擎已有对应接口）',
      actor: 'agent',
      submitImmediately: false,
    })

    const mainDetail = this.getExperimentDetail(experiment.id)
    if (!options?.includeBranches) return { main: mainDetail }

    const road = this.reproduceOrBranch({
      sourceExperimentId: experiment.id,
      sourceVersion: 1,
      kind: 'branch',
      newTitle: 'Guided Growth · 回收距离 × 初始道路连通性（2×2 交叉分支）',
      changeSummary: '另建 2×2 交叉分支，检验道路连通性是否调节回收距离效应',
      modifiedPlan: createPathBRoadConnectivityBranchPlan(plan),
      actor: 'agent',
      submitForReview: true,
    })

    const player = this.reproduceOrBranch({
      sourceExperimentId: experiment.id,
      sourceVersion: 1,
      kind: 'branch',
      newTitle: 'Guided Growth · 人类玩家试玩独立批次',
      changeSummary: '另建人类玩家试玩批次（记录匿名参与者编号、试玩顺序与干预，与自动策略隔离）',
      modifiedPlan: createPathBPlayerPlaytestPlan(plan),
      actor: 'agent',
      submitForReview: false,
    })

    return {
      main: mainDetail,
      roadBranch: this.getExperimentDetail(road.experiment.id),
      playerBatch: this.getExperimentDetail(player.experiment.id),
    }
  }

  // ---- Internal helpers ----

  private requireMutableExperiment(experimentId: string): Experiment {
    const exp = this.store.getExperiment(experimentId)
    if (!exp) throw new WorkbenchError('NOT_FOUND', `Experiment not found: ${experimentId}`, 404)
    if (exp.status === 'archived') {
      throw new WorkbenchError(
        'EXPERIMENT_ARCHIVED',
        `实验 ${experimentId} 已归档为只读，不能直接修改；请追加补充说明，或选择「复现」/「分支」创建新草案。`,
        409,
      )
    }
    return exp
  }
}
