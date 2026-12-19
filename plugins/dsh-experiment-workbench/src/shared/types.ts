/**
 * Shared domain types for `dsh-experiment-workbench` (P0).
 *
 * Covers the six core entities specified in PRD Section 6:
 * - Experiment
 * - PlanRevision (with structured ExperimentPlan & frozen ExecutionManifestSnapshot)
 * - ReviewThread & ApprovalRecord
 * - Batch / Run / Attempt
 * - Evidence / Claim / ReportDocument / ArchiveNote
 * - WorkbenchEvent
 */

export const PLUGIN_NAME = 'dsh-experiment-workbench'
export const WORKBENCH_HTTP_PATH = '/api/dsh-experiment-workbench'
export const WORKBENCH_EXPORT_PATH = '/api/dsh-experiment-workbench/export'
export const WORKBENCH_EVENT_NAME = 'experiment-workbench/event'
export const WORKBENCH_PANEL_ID = 'experiments'
export const WORKBENCH_TAB_ID = 'dsh-experiment-workbench'
export const WORKBENCH_TAB_KIND = 'experiments'

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonObject | JsonArray
export interface JsonObject {
  readonly [key: string]: JsonValue
}
export type JsonArray = readonly JsonValue[]

export type ActorRole = 'researcher' | 'agent' | 'system' | 'executor'

export type ExperimentStatus =
  | 'draft'
  | 'in_review'
  | 'changes_requested'
  | 'approved'
  | 'running'
  | 'completed'
  | 'archived'
  | 'abandoned'

export type RevisionStatus =
  | 'draft'
  | 'in_review'
  | 'changes_requested'
  | 'approved'
  | 'withdrawn'
  | 'superseded'

export type BatchStatus =
  | 'pending'
  | 'running'
  | 'paused_queue'
  | 'needs_verification'
  | 'completed'
  | 'partially_completed'
  | 'failed'
  | 'stopped'

export type RunStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'excluded'
  | 'not_run'
  | 'stopped'

export type AttemptStatus =
  | 'starting'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'stopped'
  | 'timed_out'
  | 'oom'
  | 'transient_io_failed'
  | 'needs_verification'

export type ConfigVerificationStatus =
  | 'pending'
  | 'verified_match'
  | 'mismatch'
  | 'unverified_in_program'

export type LimitEnforcement = 'estimated' | 'monitored' | 'enforced'

export type ExecutionAdapterKind = 'local-process' | 'fixture-simulator' | 'plan-only'

export type ScopeResolution = 'unresolved' | 'accepted_narrowed' | 'added_control'

export interface ScopeAlignment {
  readonly aligned: boolean
  readonly discrepancyNote?: string
  readonly resolution: ScopeResolution
  readonly resolvedBy?: ActorRole
  readonly resolvedAt?: string
  readonly decisionNote?: string
}

export interface HypothesisSpec {
  readonly id: string
  readonly statement: string
  readonly prediction: string
  readonly competing: boolean
}

export interface StudyDesignSpec {
  readonly studyType: 'exploratory' | 'confirmatory'
  readonly purpose?: string
  readonly expectedResults?: string
  readonly failureConditions?: readonly string[]
  readonly previousExperiments?: string
  readonly steps?: readonly string[]
  readonly exploratoryObservationGoal?: string
  readonly confirmatoryAnalysisPlan?: string
  readonly hypotheses: readonly HypothesisSpec[]
  readonly limitations: readonly string[]
  readonly notApplicableJustifications?: Readonly<Record<string, string>>
}

export interface ExperimentGroupSpec {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly changedVariables: Readonly<Record<string, JsonValue>>
  readonly heldConstant: Readonly<Record<string, JsonValue>>
}

export interface PlannedRunSpec {
  readonly runIndex: number
  readonly runKey: string
  readonly groupId: string
  readonly groupName: string
  readonly unitId: string
  readonly seed: string | number | null
  readonly params: Readonly<Record<string, JsonValue>>
  readonly purpose: string
  readonly expectedOutputFile: string
}

export interface GroupsAndSamplesSpec {
  readonly groups: readonly ExperimentGroupSpec[]
  readonly sampleSource: string
  readonly experimentalUnit: string
  readonly replicatesPerGroup: number
  readonly seeds: readonly (string | number)[]
  readonly allocationMethod: 'paired_by_seed' | 'paired_by_unit' | 'randomized' | 'blocked' | 'custom'
  readonly allocationNote?: string
  readonly pairingKey?: string
  readonly plannedRuns?: readonly PlannedRunSpec[]
}

export type MetricDirection = 'higher_is_better' | 'lower_is_better' | 'target_range'
export type AggregationFormulaKind = 'paired_mean_diff' | 'group_mean_diff' | 'median_diff' | 'custom'
export type ThresholdComparator = '>=' | '>' | '<=' | '<'

export interface PrimaryMetricSpec {
  readonly name: string
  readonly key: string
  readonly unit: string
  readonly diffUnit?: string
  readonly direction: MetricDirection
  readonly measurementPoint: string
  readonly aggregationFormula: AggregationFormulaKind
  readonly aggregationDescription: string
  readonly baselineGroupId?: string
  readonly treatmentGroupId?: string
  readonly threshold?: number
  readonly thresholdComparator?: ThresholdComparator
  readonly minCompletePairs?: number
  readonly minCompleteRunsPerGroup?: number
  readonly undefinedCondition?: string
  readonly missingRule: string
  readonly exclusionRule: string
}

export interface SecondaryMetricSpec {
  readonly name: string
  readonly key: string
  readonly unit: string
  readonly direction?: MetricDirection
  readonly measurementPoint: string
  readonly description: string
}

export interface DecisionRulesSpec {
  readonly primaryMetric: PrimaryMetricSpec
  readonly secondaryMetrics: readonly SecondaryMetricSpec[]
  readonly stoppingRules: readonly string[]
  readonly actionIfMet: string
  readonly actionIfNotMet: string
  readonly actionIfIncomplete: string
}

export interface CodeVersionSpec {
  readonly commit?: string
  readonly branch?: string
  readonly dirty?: boolean
  readonly dirtyDiffSummary?: string
  readonly trackedFiles?: readonly string[]
}

export interface InputAssetSpec {
  readonly path: string
  readonly label: string
  readonly sha256?: string
  readonly required: boolean
  readonly externalNote?: string
}

export interface ExpectedArtifactSpec {
  readonly name: string
  readonly pathPattern: string
  readonly required: boolean
  readonly kind: 'metrics' | 'log' | 'config' | 'report' | 'media' | 'other'
}

export interface ExecutionManifestSpec {
  readonly adapter: ExecutionAdapterKind
  readonly entrypoint: string
  readonly argsTemplate: readonly string[]
  readonly workingDir: string
  readonly codeVersion: CodeVersionSpec
  readonly inputs: readonly InputAssetSpec[]
  readonly environment: {
    readonly runtime?: string
    readonly packages?: string
    readonly hardware?: string
    readonly envVarsAllowlist?: readonly string[]
  }
  readonly outputDir: string
  readonly expectedArtifacts: readonly ExpectedArtifactSpec[]
  readonly metricSource: {
    readonly kind: 'json-file' | 'jsonl-stdout' | 'fixture' | 'manual'
    readonly pathPattern?: string
    readonly effectiveConfigField?: string
  }
  /** Optional fixture data for Path A / deterministic tests (never substitutes real local runner verification). */
  readonly fixtureConfig?: {
    readonly perRunMetrics?: Readonly<Record<string, Readonly<Record<string, JsonValue>>>>
    readonly perRunEffectiveParams?: Readonly<Record<string, Readonly<Record<string, JsonValue>> | null>>
    readonly perRunBehaviors?: Readonly<Record<string, {
      readonly delayMs?: number
      readonly failMode?: 'oom' | 'transient_io' | 'error' | 'timeout' | 'missing_metric'
      readonly failAttempts?: number
      readonly stderr?: string
      readonly stdout?: string
    }>>
  }
}

export interface LimitSpec {
  readonly value: number
  readonly unit: string
  readonly enforcement: LimitEnforcement
  readonly requiredEnforced?: boolean
  readonly note?: string
}

export interface BudgetAndAuthorizationSpec {
  readonly estimatedDurationMin: number
  readonly estimatedDurationMax: number
  readonly estimationBasis: string
  readonly resourceEstimate?: string
  readonly maxRuns: LimitSpec
  readonly maxAttemptsPerRun: LimitSpec
  readonly batchTimeoutSeconds: LimitSpec
  readonly runTimeoutSeconds: LimitSpec
  readonly allowedWriteRoots: readonly string[]
  readonly networkAccess: {
    readonly allowed: boolean
    readonly enforcement: LimitEnforcement
    readonly requiredEnforced?: boolean
    readonly note: string
  }
  readonly extraCost: {
    readonly expected: boolean
    readonly estimate: string
    readonly note: string
  }
  readonly allowedAutoActions: {
    readonly retryTransientIo: boolean
    readonly maxTransientRetries: number
    readonly pauseOnOom: boolean
    /** P0 invariant: automatic parameter change is strictly prohibited. */
    readonly allowAutoParamChange: false
  }
}

export interface DomainFieldSpec {
  readonly key: string
  readonly label: string
  readonly type: 'string' | 'number' | 'boolean' | 'enum' | 'json' | 'date' | 'ref'
  readonly value: JsonValue
  readonly unit?: string
  readonly description: string
  readonly keyInDiffAndReport: boolean
}

export interface DomainAttachmentSpec {
  readonly id: string
  readonly label: string
  readonly kind: 'savefile' | 'map' | 'replay' | 'screenshot' | 'dataset' | 'doc' | 'other'
  readonly pathOrUri: string
  readonly sha256?: string
  readonly description: string
  readonly includeInExport: boolean
  readonly sizeBytes?: number
  readonly externalAcquisitionNote?: string
}

export interface DomainSupplementSpec {
  readonly domainName?: string
  readonly fields: readonly DomainFieldSpec[]
  readonly attachments: readonly DomainAttachmentSpec[]
}

export interface ExperimentPlan {
  readonly originalQuestion: string
  readonly actualQuestion: string
  readonly scopeAlignment: ScopeAlignment
  readonly comparisonSummary: string
  readonly rationale: string
  readonly decisionRuleSummary: string
  readonly limitationsSummary: string
  readonly costSummary: string
  readonly design: StudyDesignSpec
  readonly groupsAndSamples: GroupsAndSamplesSpec
  readonly decisionRules: DecisionRulesSpec
  readonly executionManifest: ExecutionManifestSpec
  readonly budgetAndAuthorization: BudgetAndAuthorizationSpec
  readonly domainSupplement: DomainSupplementSpec
}

export interface FrozenInputDigest {
  readonly path: string
  readonly label: string
  readonly exists: boolean
  readonly sha256: string | null
  readonly sizeBytes: number | null
  readonly required: boolean
}

export interface FrozenRunInvocation {
  readonly runIndex: number
  readonly runKey: string
  readonly groupId: string
  readonly groupName: string
  readonly unitId: string
  readonly seed: string | number | null
  readonly purpose: string
  readonly params: Readonly<Record<string, JsonValue>>
  readonly command: string
  readonly args: readonly string[]
  readonly workingDir: string
  readonly outputFile: string
  readonly effectiveConfigFile: string
}

export interface ExecutionManifestSnapshot {
  readonly adapter: ExecutionAdapterKind
  readonly capturedAt: string
  readonly workingDir: string
  readonly entrypointPath: string
  readonly entrypointSha256: string | null
  readonly gitHead: string | null
  readonly gitBranch: string | null
  readonly gitDirty: boolean | null
  readonly gitDirtyFiles: readonly string[]
  readonly inputs: readonly FrozenInputDigest[]
  readonly runs: readonly FrozenRunInvocation[]
  readonly manifestDigest: string
}

export interface Experiment {
  readonly id: string
  readonly project: string
  readonly title: string
  readonly sourceSessionId: string | null
  readonly parentExperimentId: string | null
  readonly parentVersion: number | null
  readonly branchKind: 'reproduce' | 'branch' | null
  readonly status: ExperimentStatus
  readonly currentVersion: number
  readonly workspaceRoot: string | null
  readonly archivedAt: string | null
  readonly archivedBy: ActorRole | null
  readonly archiveSummary: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface PlanRevision {
  readonly id: string
  readonly experimentId: string
  readonly version: number
  readonly parentVersion: number | null
  readonly status: RevisionStatus
  readonly frozen: boolean
  readonly changeSummary: string
  readonly plan: ExperimentPlan
  readonly plannedRuns: readonly PlannedRunSpec[]
  readonly frozenManifest: ExecutionManifestSnapshot | null
  readonly contentDigest: string
  readonly createdBy: ActorRole
  readonly createdAt: string
}

export type ReviewThreadKind = 'why' | 'suggestion' | 'blocker' | 'note'

export interface ReviewThread {
  readonly id: string
  readonly experimentId: string
  readonly version: number
  readonly fieldPath: string
  readonly fieldLabel: string
  readonly capturedValue: JsonValue
  readonly kind: ReviewThreadKind
  readonly question: string
  readonly answer: string | null
  readonly answeredBy: ActorRole | null
  readonly answeredAt: string | null
  readonly blocking: boolean
  readonly resolved: boolean
  readonly resolvedBy: 'researcher' | null
  readonly resolvedAt: string | null
  readonly createdBy: ActorRole
  readonly createdAt: string
}

export interface HostCoverageInfo {
  readonly managedOnly: boolean
  readonly independentShellAvailable: boolean
  readonly detectedShellTools: readonly string[]
  readonly permissionPreset: string | null
  readonly summary: string
}

export interface ApprovalRecord {
  readonly id: string
  readonly experimentId: string
  readonly revisionId: string
  readonly version: number
  readonly contentDigest: string
  readonly manifestDigest: string
  readonly approvedRunCount: number
  readonly approvedBy: 'researcher'
  readonly idempotencyKey: string
  readonly snapshotPath: string
  readonly hostCoverage: HostCoverageInfo
  readonly approvedAt: string
}

export interface PreflightDiffItem {
  readonly kind: 'input_modified' | 'input_missing' | 'entrypoint_modified' | 'git_head_changed' | 'git_dirty_changed' | 'manifest_mismatch'
  readonly path: string
  readonly expected: string | null
  readonly actual: string | null
  readonly affectedRunKeys: readonly string[]
  readonly message: string
}

export interface Batch {
  readonly id: string
  readonly experimentId: string
  readonly revisionId: string
  readonly version: number
  readonly approvalId: string
  readonly status: BatchStatus
  readonly supersedesBatchId: string | null
  readonly preApprovedBadge: boolean
  readonly hostCoverage: HostCoverageInfo
  readonly preflightStatus: 'pending' | 'passed' | 'blocked'
  readonly preflightDiffs: readonly PreflightDiffItem[]
  readonly startedAt: string | null
  readonly endedAt: string | null
  readonly lastHeartbeatAt: string | null
  readonly pauseQueueRequestedAt: string | null
  readonly stopRequestedAt: string | null
  readonly exitReason: string | null
  readonly createdAt: string
}

export interface ConfigDiffItem {
  readonly key: string
  readonly planned: JsonValue
  readonly effective: JsonValue
}

export interface RunRecord {
  readonly id: string
  readonly batchId: string
  readonly experimentId: string
  readonly runIndex: number
  readonly runKey: string
  readonly groupId: string
  readonly groupName: string
  readonly unitId: string
  readonly seed: string | number | null
  readonly purpose: string
  readonly plannedParams: Readonly<Record<string, JsonValue>>
  readonly effectiveParams: Readonly<Record<string, JsonValue>> | null
  readonly configVerification: ConfigVerificationStatus
  readonly configDiffs: readonly ConfigDiffItem[]
  readonly status: RunStatus
  readonly exclusionReason: string | null
  readonly metrics: Readonly<Record<string, JsonValue>> | null
  readonly artifactPaths: readonly string[]
  readonly startedAt: string | null
  readonly endedAt: string | null
}

export interface AttemptRecord {
  readonly id: string
  readonly runId: string
  readonly batchId: string
  readonly experimentId: string
  readonly attemptNumber: number
  readonly pid: number | null
  readonly pgid: number | null
  readonly status: AttemptStatus
  readonly exitCode: number | null
  readonly exitSignal: string | null
  readonly exitReason: string | null
  readonly logPath: string | null
  readonly stdoutTail: string
  readonly stderrTail: string
  readonly reportedEffectiveParams: Readonly<Record<string, JsonValue>> | null
  readonly reportedMetrics: Readonly<Record<string, JsonValue>> | null
  readonly processExitConfirmed: boolean
  readonly startedAt: string
  readonly endedAt: string | null
}

export interface EvidenceRecord {
  readonly id: string
  readonly experimentId: string
  readonly batchId: string
  readonly runId: string | null
  readonly attemptId: string | null
  readonly kind: 'metrics_file' | 'log' | 'config_snapshot' | 'artifact' | 'stdout_record'
  readonly label: string
  readonly path: string | null
  readonly sha256: string | null
  readonly sizeBytes: number | null
  readonly metricPointer: string | null
  readonly missingReason: string | null
  readonly createdAt: string
}

export type ClaimType =
  | 'observed_fact'
  | 'prespecified_decision'
  | 'agent_interpretation'
  | 'post_hoc_finding'

export interface ClaimInputRef {
  readonly label: string
  readonly value: JsonValue
  readonly unit: string | null
  readonly groupId: string | null
  readonly seed: string | number | null
  readonly runId: string | null
  readonly attemptId: string | null
  readonly evidenceId: string | null
  readonly missing: boolean
}

export interface ClaimRecord {
  readonly id: string
  readonly experimentId: string
  readonly batchId: string
  readonly claimType: ClaimType
  readonly title: string
  readonly text: string
  readonly formula: string | null
  readonly numericValue: number | null
  readonly unit: string | null
  readonly inputs: readonly ClaimInputRef[]
  readonly evidenceIds: readonly string[]
  readonly missingGaps: readonly string[]
  readonly createdBy: ActorRole
  readonly createdAt: string
}

export interface ArchiveNote {
  readonly id: string
  readonly experimentId: string
  readonly author: string
  readonly role: ActorRole
  readonly content: string
  readonly createdAt: string
}

export type WorkbenchEventType =
  | 'plan.drafted'
  | 'plan.submitted'
  | 'plan.revised'
  | 'plan.changes_requested'
  | 'plan.withdrawn'
  | 'plan.abandoned'
  | 'review.commented'
  | 'review.answered'
  | 'review.blocker_toggled'
  | 'review.blocker_resolved'
  | 'scope.resolved'
  | 'plan.approved'
  | 'batch.preflight_blocked'
  | 'batch.started'
  | 'run.started'
  | 'run.completed'
  | 'run.excluded'
  | 'deviation.detected'
  | 'batch.pause_requested'
  | 'batch.stop_requested'
  | 'batch.ended'
  | 'batch.needs_verification'
  | 'batch.verified'
  | 'report.generated'
  | 'claim.added'
  | 'experiment.archived'
  | 'experiment.note_appended'
  | 'experiment.branched'
  | 'experiment.exported'

export interface WorkbenchEvent {
  readonly id: string
  readonly experimentId: string
  readonly version: number | null
  readonly batchId: string | null
  readonly runId: string | null
  readonly attemptId: string | null
  readonly timestamp: string
  readonly actor: ActorRole
  readonly eventType: WorkbenchEventType
  readonly targetType: 'experiment' | 'revision' | 'review' | 'approval' | 'batch' | 'run' | 'attempt' | 'claim' | 'export'
  readonly targetId: string
  readonly summary: string
  readonly payload: Readonly<Record<string, JsonValue>>
}

export interface FieldDiffEntry {
  readonly fieldPath: string
  readonly fieldLabel: string
  readonly oldValue: JsonValue
  readonly newValue: JsonValue
  readonly category: 'question' | 'design' | 'groups' | 'rules' | 'execution' | 'budget' | 'domain'
}

export interface RevisionDiffSummary {
  readonly experimentId: string
  readonly fromVersion: number
  readonly toVersion: number
  readonly changeSummary: string
  readonly runCountBefore: number
  readonly runCountAfter: number
  readonly estimatedMinBefore: number
  readonly estimatedMinAfter: number
  readonly estimatedMaxBefore: number
  readonly estimatedMaxAfter: number
  readonly scopeChanged: boolean
  readonly primaryMetricOrSampleChanged: boolean
  readonly fieldDiffs: readonly FieldDiffEntry[]
  readonly oldVersionCommentsCount: number
}

export interface ApprovalGateStatus {
  readonly canApprove: boolean
  readonly canExecute: boolean
  readonly reasons: readonly string[]
  readonly unresolvedBlockers: readonly ReviewThread[]
  readonly scopeMismatchUnresolved: boolean
  readonly unenforceableHardLimits: readonly string[]
  readonly staleVersion: boolean
}

export interface PairedRowResult {
  readonly pairKey: string
  readonly seed: string | number | null
  readonly baselineRunId: string | null
  readonly baselineAttemptId: string | null
  readonly baselineEvidenceId: string | null
  readonly baselineValue: number | null
  readonly baselineStatus: RunStatus | 'missing'
  readonly treatmentRunId: string | null
  readonly treatmentAttemptId: string | null
  readonly treatmentEvidenceId: string | null
  readonly treatmentValue: number | null
  readonly treatmentStatus: RunStatus | 'missing'
  readonly diff: number | null
  readonly complete: boolean
  readonly reversed: boolean
  readonly note: string | null
}

export interface GroupSummaryResult {
  readonly groupId: string
  readonly groupName: string
  readonly plannedCount: number
  readonly succeededCount: number
  readonly failedCount: number
  readonly excludedCount: number
  readonly notRunCount: number
  readonly numericValues: readonly number[]
  readonly missingCount: number
  readonly mean: number | null
  readonly sd: number | null
  readonly min: number | null
  readonly max: number | null
}

export interface ReportCompletionCounts {
  readonly planned: number
  readonly attemptedRuns: number
  readonly totalAttempts: number
  readonly succeeded: number
  readonly failed: number
  readonly excluded: number
  readonly notRun: number
  readonly stopped: number
  readonly retryCountNote: string
}

export interface ReportDocument {
  readonly experimentId: string
  readonly experimentTitle: string
  readonly project: string
  readonly version: number
  readonly batchId: string | null
  readonly batchStatus: BatchStatus | 'not_executed'
  readonly approval: ApprovalRecord | null
  readonly generatedAt: string
  readonly originalQuestion: string
  readonly actualQuestion: string
  readonly scopeAlignment: ScopeAlignment
  readonly decisionRules: DecisionRulesSpec
  readonly completion: ReportCompletionCounts
  readonly groupSummaries: readonly GroupSummaryResult[]
  readonly pairedRows: readonly PairedRowResult[]
  readonly completePairsCount: number
  readonly expectedPairsCount: number
  readonly primaryAggregate: {
    readonly formula: string
    readonly value: number | null
    readonly unit: string
    readonly uncertaintyText: string
    readonly decisionOutcome: 'met' | 'not_met' | 'inconclusive' | 'not_evaluated'
    readonly decisionText: string
    readonly reversedPairKeys: readonly string[]
    readonly caveats: readonly string[]
  }
  readonly secondaryMetricsTable: readonly {
    readonly metricKey: string
    readonly metricName: string
    readonly unit: string
    readonly byGroup: Readonly<Record<string, { readonly mean: number | null; readonly n: number; readonly missing: number }>>
  }[]
  readonly claims: readonly ClaimRecord[]
  readonly competingExplanations: readonly string[]
  readonly nextDiscriminatingExperiment: string
  readonly evidence: readonly EvidenceRecord[]
  readonly reproductionPrerequisites: readonly string[]
  readonly domainKeyFields: readonly DomainFieldSpec[]
  readonly archiveNotes: readonly ArchiveNote[]
}

export interface ExportFileEntry {
  readonly relativePath: string
  readonly sizeBytes: number
  readonly kind: string
  readonly sha256?: string
}

export interface ExportExcludedItem {
  readonly target: string
  readonly reason: string
}

export interface ExportPreview {
  readonly experimentId: string
  readonly version: number
  readonly batchId: string | null
  readonly suggestedFilename: string
  readonly files: readonly ExportFileEntry[]
  readonly totalBytes: number
  readonly excluded: readonly ExportExcludedItem[]
  readonly missingMaterials: readonly string[]
}

export interface ExperimentListItem {
  readonly experiment: Experiment
  readonly latestRevisionStatus: RevisionStatus
  readonly plannedRunCount: number
  readonly unresolvedBlockersCount: number
  readonly scopeMismatchUnresolved: boolean
  readonly activeBatchStatus: BatchStatus | null
  readonly needsMyAttention: boolean
  readonly attentionReason: string | null
}

export interface ExperimentDetailPayload {
  readonly experiment: Experiment
  readonly revisions: readonly PlanRevision[]
  readonly selectedRevision: PlanRevision
  readonly reviews: readonly ReviewThread[]
  readonly approvals: readonly ApprovalRecord[]
  readonly batches: readonly Batch[]
  readonly activeBatch: Batch | null
  readonly runs: readonly RunRecord[]
  readonly attempts: readonly AttemptRecord[]
  readonly evidence: readonly EvidenceRecord[]
  readonly claims: readonly ClaimRecord[]
  readonly archiveNotes: readonly ArchiveNote[]
  readonly events: readonly WorkbenchEvent[]
  readonly approvalGate: ApprovalGateStatus
  readonly hostCoverage: HostCoverageInfo
  readonly report: ReportDocument | null
  readonly parentDiff: RevisionDiffSummary | null
}
