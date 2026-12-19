/**
 * Typed same-origin HTTP client for `dsh-experiment-workbench`.
 */
import {
  WORKBENCH_EXPORT_PATH,
  WORKBENCH_HTTP_PATH,
  type ApprovalRecord,
  type Batch,
  type EvidenceRecord,
  type ExperimentDetailPayload,
  type ExperimentListItem,
  type ExperimentPlan,
  type ExportPreview,
  type HostCoverageInfo,
  type JsonValue,
  type ReviewThread,
  type ReviewThreadKind,
  type RevisionDiffSummary,
  type ScopeResolution,
} from '../shared/types.ts'

export class WorkbenchApiError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: unknown

  constructor(message: string, code: string, status: number, details?: unknown) {
    super(message)
    this.code = code
    this.status = status
    this.details = details
  }
}

async function rpc<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(WORKBENCH_HTTP_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(payload),
    signal,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new WorkbenchApiError(
      typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`,
      typeof data?.code === 'string' ? data.code : 'HTTP_ERROR',
      res.status,
      data?.details,
    )
  }
  return data as T
}

export const workbenchApi = {
  listExperiments(filter?: { project?: string; status?: string; query?: string }, signal?: AbortSignal) {
    return rpc<{ items: ExperimentListItem[]; hostCoverage: HostCoverageInfo }>(
      { action: 'experiments.list', ...filter },
      signal,
    )
  },

  getExperiment(experimentId: string, version?: number, batchId?: string, signal?: AbortSignal) {
    return rpc<ExperimentDetailPayload>(
      { action: 'experiment.get', experimentId, version, batchId },
      signal,
    )
  },

  seedPathA(mode: 'fixture-simulator' | 'local-process', options?: { sourceSessionId?: string | null; omitBSeed33?: boolean }) {
    return rpc<ExperimentDetailPayload>({
      action: 'experiment.seedPathA',
      mode,
      sourceSessionId: options?.sourceSessionId ?? null,
      omitBSeed33: options?.omitBSeed33 ?? false,
    })
  },

  seedPathB(options?: { sourceSessionId?: string | null; includeBranches?: boolean }) {
    return rpc<{ main: ExperimentDetailPayload; roadBranch?: ExperimentDetailPayload; playerBatch?: ExperimentDetailPayload }>({
      action: 'experiment.seedPathB',
      sourceSessionId: options?.sourceSessionId ?? null,
      includeBranches: options?.includeBranches !== false,
    })
  },

  submitForReview(experimentId: string) {
    return rpc<ExperimentDetailPayload>({ action: 'experiment.submitForReview', experimentId })
  },

  revisePlan(params: {
    experimentId: string
    changeSummary: string
    nextPlan: ExperimentPlan
    title?: string
    submitForReview?: boolean
  }) {
    return rpc<{ diff: RevisionDiffSummary; detail: ExperimentDetailPayload }>({
      action: 'experiment.revise',
      ...params,
    })
  },

  diffVersions(experimentId: string, fromVersion: number, toVersion: number) {
    return rpc<RevisionDiffSummary>({
      action: 'experiment.diff',
      experimentId,
      fromVersion,
      toVersion,
    })
  },

  requestChanges(experimentId: string, reason: string) {
    return rpc<ExperimentDetailPayload>({ action: 'experiment.requestChanges', experimentId, reason })
  },

  saveDraft(experimentId: string) {
    return rpc<ExperimentDetailPayload>({ action: 'experiment.saveDraft', experimentId })
  },

  abandon(experimentId: string, reason: string) {
    return rpc<ExperimentDetailPayload>({ action: 'experiment.abandon', experimentId, reason })
  },

  resolveScope(experimentId: string, resolution: Exclude<ScopeResolution, 'unresolved'>, decisionNote?: string) {
    return rpc<ExperimentDetailPayload>({ action: 'scope.resolve', experimentId, resolution, decisionNote })
  },

  addComment(params: {
    experimentId: string
    version: number
    fieldPath: string
    fieldLabel: string
    capturedValue: JsonValue
    kind: ReviewThreadKind
    question: string
    blocking?: boolean
  }) {
    return rpc<{ thread: ReviewThread; detail: ExperimentDetailPayload }>({
      action: 'review.comment',
      ...params,
    })
  },

  answerComment(threadId: string, answer: string) {
    return rpc<{ thread: ReviewThread; detail: ExperimentDetailPayload }>({
      action: 'review.answer',
      threadId,
      answer,
    })
  },

  setBlocker(threadId: string, opts: { blocking?: boolean; resolved?: boolean }) {
    return rpc<{ thread: ReviewThread; detail: ExperimentDetailPayload }>({
      action: 'review.setBlocker',
      threadId,
      ...opts,
    })
  },

  approvePlan(params: {
    experimentId: string
    version: number
    contentDigest: string
    idempotencyKey: string
    confirmedAuthorizations: readonly string[]
    launch?: boolean
  }) {
    return rpc<{
      approval: ApprovalRecord
      batch: Batch | null
      deduplicated: boolean
      detail: ExperimentDetailPayload
    }>({
      action: 'plan.approve',
      ...params,
    })
  },

  pauseQueue(batchId: string) {
    return rpc<ExperimentDetailPayload>({ action: 'batch.pauseQueue', batchId })
  },

  stopBatch(batchId: string) {
    return rpc<ExperimentDetailPayload>({ action: 'batch.stop', batchId })
  },

  verifyBatch(batchId: string) {
    return rpc<{ findings: string[]; detail: ExperimentDetailPayload }>({ action: 'batch.verify', batchId })
  },

  excludeRun(runId: string, reason: string) {
    return rpc<ExperimentDetailPayload>({ action: 'run.exclude', runId, reason })
  },

  addClaim(params: {
    experimentId: string
    batchId: string
    claimType: 'agent_interpretation' | 'post_hoc_finding'
    title: string
    text: string
    evidenceIds?: string[]
  }) {
    return rpc<ExperimentDetailPayload>({ action: 'claim.add', ...params })
  },

  archiveExperiment(experimentId: string, summary: string) {
    return rpc<ExperimentDetailPayload>({ action: 'experiment.archive', experimentId, summary })
  },

  appendArchiveNote(experimentId: string, content: string) {
    return rpc<ExperimentDetailPayload>({ action: 'experiment.appendNote', experimentId, content })
  },

  branchExperiment(params: {
    sourceExperimentId: string
    sourceVersion?: number
    kind: 'reproduce' | 'branch'
    newTitle?: string
    changeSummary?: string
    modifiedPlan?: ExperimentPlan
    submitForReview?: boolean
  }) {
    return rpc<{ detail: ExperimentDetailPayload; missingPrerequisites: string[] }>({
      action: 'experiment.branch',
      ...params,
    })
  },

  readEvidence(experimentId: string, evidenceId: string, batchId?: string) {
    return rpc<{ evidence: EvidenceRecord; exists: boolean; content: string }>({
      action: 'evidence.read',
      experimentId,
      evidenceId,
      batchId,
    })
  },

  previewExport(experimentId: string, version?: number, batchId?: string) {
    return rpc<ExportPreview>({
      action: 'export.preview',
      experimentId,
      version,
      batchId,
    })
  },

  async downloadExportZip(experimentId: string, version?: number, batchId?: string, suggestedFilename?: string): Promise<void> {
    const res = await fetch(WORKBENCH_EXPORT_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ experimentId, version, batchId }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new WorkbenchApiError(
        typeof data?.error === 'string' ? data.error : `Export failed (${res.status})`,
        'EXPORT_ERROR',
        res.status,
      )
    }
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    try {
      const a = document.createElement('a')
      a.href = url
      a.download = suggestedFilename || `${experimentId}-offline-bundle.zip`
      document.body.appendChild(a)
      a.click()
      a.remove()
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
  },
}
