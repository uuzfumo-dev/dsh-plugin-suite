/**
 * Local SQLite persistence layer for `dsh-experiment-workbench` using Node's built-in `node:sqlite`.
 *
 * Guarantees:
 * - WAL mode & foreign key enforcement.
 * - Transactional consistency (`BEGIN IMMEDIATE`) between state mutations and audit `events`.
 * - Hard SQLite uniqueness constraints on `approvals(revision_id)`, `approvals(idempotency_key)`,
 *   and `batches(approval_id)` so double-click / refresh / redelivery can NEVER create a second batch (T04).
 * - Startup crash-recovery marks in-flight batches/attempts as `needs_verification` ("状态待核实"),
 *   never auto-restarting or inferring completion (PRD Section 4.3).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  PLUGIN_NAME,
  type ApprovalRecord,
  type ArchiveNote,
  type AttemptRecord,
  type Batch,
  type ClaimRecord,
  type EvidenceRecord,
  type Experiment,
  type PlanRevision,
  type ReviewThread,
  type RunRecord,
  type WorkbenchEvent,
} from '../shared/types.ts'

export function resolveDefaultDataDir(): string {
  const dshHome = process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
  return path.join(dshHome, 'plugins-data', PLUGIN_NAME)
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export class WorkbenchStore {
  readonly dataDir: string
  readonly dbPath: string
  readonly artifactsDir: string
  private readonly db: DatabaseSync
  private inTx = false

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir)
    this.dbPath = path.join(this.dataDir, 'workbench.db')
    this.artifactsDir = path.join(this.dataDir, 'artifacts')
    fs.mkdirSync(this.dataDir, { recursive: true })
    fs.mkdirSync(this.artifactsDir, { recursive: true })

    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS experiments (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        title TEXT NOT NULL,
        source_session_id TEXT,
        parent_experiment_id TEXT,
        parent_version INTEGER,
        branch_kind TEXT,
        status TEXT NOT NULL,
        current_version INTEGER NOT NULL,
        workspace_root TEXT,
        archived_at TEXT,
        archived_by TEXT,
        archive_summary TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plan_revisions (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        parent_version INTEGER,
        status TEXT NOT NULL,
        frozen INTEGER NOT NULL DEFAULT 0,
        change_summary TEXT NOT NULL,
        plan_json TEXT NOT NULL,
        planned_runs_json TEXT NOT NULL,
        frozen_manifest_json TEXT,
        content_digest TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(experiment_id, version)
      );

      CREATE TABLE IF NOT EXISTS review_threads (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        field_path TEXT NOT NULL,
        field_label TEXT NOT NULL,
        captured_value_json TEXT NOT NULL,
        kind TEXT NOT NULL,
        question TEXT NOT NULL,
        answer TEXT,
        answered_by TEXT,
        answered_at TEXT,
        blocking INTEGER NOT NULL DEFAULT 0,
        resolved INTEGER NOT NULL DEFAULT 0,
        resolved_by TEXT,
        resolved_at TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        revision_id TEXT NOT NULL UNIQUE REFERENCES plan_revisions(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        content_digest TEXT NOT NULL,
        manifest_digest TEXT NOT NULL,
        approved_run_count INTEGER NOT NULL,
        approved_by TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        snapshot_path TEXT NOT NULL,
        host_coverage_json TEXT NOT NULL,
        approved_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS batches (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        revision_id TEXT NOT NULL REFERENCES plan_revisions(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        approval_id TEXT NOT NULL UNIQUE REFERENCES approvals(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        supersedes_batch_id TEXT,
        pre_approved_badge INTEGER NOT NULL DEFAULT 1,
        host_coverage_json TEXT NOT NULL,
        preflight_status TEXT NOT NULL,
        preflight_diffs_json TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT,
        last_heartbeat_at TEXT,
        pause_queue_requested_at TEXT,
        stop_requested_at TEXT,
        exit_reason TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        run_index INTEGER NOT NULL,
        run_key TEXT NOT NULL,
        group_id TEXT NOT NULL,
        group_name TEXT NOT NULL,
        unit_id TEXT NOT NULL,
        seed_json TEXT NOT NULL,
        purpose TEXT NOT NULL,
        planned_params_json TEXT NOT NULL,
        effective_params_json TEXT,
        config_verification TEXT NOT NULL,
        config_diffs_json TEXT NOT NULL,
        status TEXT NOT NULL,
        exclusion_reason TEXT,
        metrics_json TEXT,
        artifact_paths_json TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT,
        UNIQUE(batch_id, run_index)
      );

      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        attempt_number INTEGER NOT NULL,
        pid INTEGER,
        pgid INTEGER,
        status TEXT NOT NULL,
        exit_code INTEGER,
        exit_signal TEXT,
        exit_reason TEXT,
        log_path TEXT,
        stdout_tail TEXT NOT NULL DEFAULT '',
        stderr_tail TEXT NOT NULL DEFAULT '',
        reported_effective_params_json TEXT,
        reported_metrics_json TEXT,
        process_exit_confirmed INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        UNIQUE(run_id, attempt_number)
      );

      CREATE TABLE IF NOT EXISTS evidence (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        run_id TEXT,
        attempt_id TEXT,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        path TEXT,
        sha256 TEXT,
        size_bytes INTEGER,
        metric_pointer TEXT,
        missing_reason TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS claims (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        claim_type TEXT NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        formula TEXT,
        numeric_value REAL,
        unit TEXT,
        inputs_json TEXT NOT NULL,
        evidence_ids_json TEXT NOT NULL,
        missing_gaps_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS archive_notes (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        author TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
        version INTEGER,
        batch_id TEXT,
        run_id TEXT,
        attempt_id TEXT,
        timestamp TEXT NOT NULL,
        actor TEXT NOT NULL,
        event_type TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_revisions_exp ON plan_revisions(experiment_id, version);
      CREATE INDEX IF NOT EXISTS idx_reviews_exp ON review_threads(experiment_id, version);
      CREATE INDEX IF NOT EXISTS idx_batches_exp ON batches(experiment_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_runs_batch ON runs(batch_id, run_index);
      CREATE INDEX IF NOT EXISTS idx_attempts_run ON attempts(run_id, attempt_number);
      CREATE INDEX IF NOT EXISTS idx_evidence_batch ON evidence(batch_id);
      CREATE INDEX IF NOT EXISTS idx_events_exp ON events(experiment_id, timestamp);
    `)
  }

  close(): void {
    this.db.close()
  }

  transaction<T>(fn: () => T): T {
    if (this.inTx) return fn()
    this.inTx = true
    this.db.exec('BEGIN IMMEDIATE;')
    try {
      const result = fn()
      this.db.exec('COMMIT;')
      return result
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;')
      } catch {
        // ignore rollback error
      }
      throw err
    } finally {
      this.inTx = false
    }
  }

  getExperimentArtifactDir(experimentId: string): string {
    const dir = path.join(this.artifactsDir, experimentId)
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  nextExperimentId(): string {
    const rows = this.db.prepare('SELECT id FROM experiments').all() as Array<{ id: string }>
    let maxNum = 0
    for (const row of rows) {
      const match = /^EXP-(\d+)$/i.exec(row.id)
      if (match) {
        const n = Number.parseInt(match[1] ?? '0', 10)
        if (n > maxNum) maxNum = n
      }
    }
    return `EXP-${String(maxNum + 1).padStart(3, '0')}`
  }

  nextBatchId(): string {
    const rows = this.db.prepare('SELECT id FROM batches').all() as Array<{ id: string }>
    let maxNum = 0
    for (const row of rows) {
      const match = /^BATCH-(\d+)$/i.exec(row.id)
      if (match) {
        const n = Number.parseInt(match[1] ?? '0', 10)
        if (n > maxNum) maxNum = n
      }
    }
    return `BATCH-${String(maxNum + 1).padStart(3, '0')}`
  }

  // ---- Experiments ----

  insertExperiment(exp: Experiment): void {
    this.db.prepare(`
      INSERT INTO experiments (
        id, project, title, source_session_id, parent_experiment_id, parent_version,
        branch_kind, status, current_version, workspace_root, archived_at, archived_by,
        archive_summary, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      exp.id,
      exp.project,
      exp.title,
      exp.sourceSessionId,
      exp.parentExperimentId,
      exp.parentVersion,
      exp.branchKind,
      exp.status,
      exp.currentVersion,
      exp.workspaceRoot,
      exp.archivedAt,
      exp.archivedBy,
      exp.archiveSummary,
      exp.createdAt,
      exp.updatedAt,
    )
  }

  updateExperiment(exp: Experiment): void {
    this.db.prepare(`
      UPDATE experiments
      SET project = ?, title = ?, status = ?, current_version = ?, workspace_root = ?,
          archived_at = ?, archived_by = ?, archive_summary = ?, updated_at = ?
      WHERE id = ?
    `).run(
      exp.project,
      exp.title,
      exp.status,
      exp.currentVersion,
      exp.workspaceRoot,
      exp.archivedAt,
      exp.archivedBy,
      exp.archiveSummary,
      exp.updatedAt,
      exp.id,
    )
  }

  getExperiment(id: string): Experiment | null {
    const row = this.db.prepare('SELECT * FROM experiments WHERE id = ?').get(id) as Record<string, any> | undefined
    return row ? this.mapExperiment(row) : null
  }

  listExperiments(): Experiment[] {
    const rows = this.db.prepare('SELECT * FROM experiments ORDER BY updated_at DESC').all() as Record<string, any>[]
    return rows.map(r => this.mapExperiment(r))
  }

  private mapExperiment(r: Record<string, any>): Experiment {
    return {
      id: r.id,
      project: r.project,
      title: r.title,
      sourceSessionId: r.source_session_id ?? null,
      parentExperimentId: r.parent_experiment_id ?? null,
      parentVersion: r.parent_version ?? null,
      branchKind: r.branch_kind ?? null,
      status: r.status,
      currentVersion: r.current_version,
      workspaceRoot: r.workspace_root ?? null,
      archivedAt: r.archived_at ?? null,
      archivedBy: r.archived_by ?? null,
      archiveSummary: r.archive_summary ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }
  }

  // ---- PlanRevisions ----

  insertRevision(rev: PlanRevision): void {
    this.db.prepare(`
      INSERT INTO plan_revisions (
        id, experiment_id, version, parent_version, status, frozen, change_summary,
        plan_json, planned_runs_json, frozen_manifest_json, content_digest, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      rev.id,
      rev.experimentId,
      rev.version,
      rev.parentVersion,
      rev.status,
      rev.frozen ? 1 : 0,
      rev.changeSummary,
      JSON.stringify(rev.plan),
      JSON.stringify(rev.plannedRuns),
      rev.frozenManifest ? JSON.stringify(rev.frozenManifest) : null,
      rev.contentDigest,
      rev.createdBy,
      rev.createdAt,
    )
  }

  updateRevision(rev: PlanRevision): void {
    this.db.prepare(`
      UPDATE plan_revisions
      SET status = ?, frozen = ?, change_summary = ?, plan_json = ?, planned_runs_json = ?,
          frozen_manifest_json = ?, content_digest = ?
      WHERE id = ?
    `).run(
      rev.status,
      rev.frozen ? 1 : 0,
      rev.changeSummary,
      JSON.stringify(rev.plan),
      JSON.stringify(rev.plannedRuns),
      rev.frozenManifest ? JSON.stringify(rev.frozenManifest) : null,
      rev.contentDigest,
      rev.id,
    )
  }

  getRevision(experimentId: string, version: number): PlanRevision | null {
    const row = this.db.prepare(
      'SELECT * FROM plan_revisions WHERE experiment_id = ? AND version = ?',
    ).get(experimentId, version) as Record<string, any> | undefined
    return row ? this.mapRevision(row) : null
  }

  getRevisionById(id: string): PlanRevision | null {
    const row = this.db.prepare('SELECT * FROM plan_revisions WHERE id = ?').get(id) as Record<string, any> | undefined
    return row ? this.mapRevision(row) : null
  }

  listRevisions(experimentId: string): PlanRevision[] {
    const rows = this.db.prepare(
      'SELECT * FROM plan_revisions WHERE experiment_id = ? ORDER BY version ASC',
    ).all(experimentId) as Record<string, any>[]
    return rows.map(r => this.mapRevision(r))
  }

  private mapRevision(r: Record<string, any>): PlanRevision {
    return {
      id: r.id,
      experimentId: r.experiment_id,
      version: r.version,
      parentVersion: r.parent_version ?? null,
      status: r.status,
      frozen: r.frozen === 1,
      changeSummary: r.change_summary,
      plan: parseJson(r.plan_json, {} as any),
      plannedRuns: parseJson(r.planned_runs_json, []),
      frozenManifest: r.frozen_manifest_json ? parseJson(r.frozen_manifest_json, null) : null,
      contentDigest: r.content_digest,
      createdBy: r.created_by,
      createdAt: r.created_at,
    }
  }

  // ---- ReviewThreads ----

  insertReview(thread: ReviewThread): void {
    this.db.prepare(`
      INSERT INTO review_threads (
        id, experiment_id, version, field_path, field_label, captured_value_json,
        kind, question, answer, answered_by, answered_at, blocking, resolved,
        resolved_by, resolved_at, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      thread.id,
      thread.experimentId,
      thread.version,
      thread.fieldPath,
      thread.fieldLabel,
      JSON.stringify(thread.capturedValue),
      thread.kind,
      thread.question,
      thread.answer,
      thread.answeredBy,
      thread.answeredAt,
      thread.blocking ? 1 : 0,
      thread.resolved ? 1 : 0,
      thread.resolvedBy,
      thread.resolvedAt,
      thread.createdBy,
      thread.createdAt,
    )
  }

  updateReview(thread: ReviewThread): void {
    this.db.prepare(`
      UPDATE review_threads
      SET answer = ?, answered_by = ?, answered_at = ?, blocking = ?,
          resolved = ?, resolved_by = ?, resolved_at = ?
      WHERE id = ?
    `).run(
      thread.answer,
      thread.answeredBy,
      thread.answeredAt,
      thread.blocking ? 1 : 0,
      thread.resolved ? 1 : 0,
      thread.resolvedBy,
      thread.resolvedAt,
      thread.id,
    )
  }

  getReview(id: string): ReviewThread | null {
    const row = this.db.prepare('SELECT * FROM review_threads WHERE id = ?').get(id) as Record<string, any> | undefined
    return row ? this.mapReview(row) : null
  }

  listReviews(experimentId: string): ReviewThread[] {
    const rows = this.db.prepare(
      'SELECT * FROM review_threads WHERE experiment_id = ? ORDER BY created_at ASC',
    ).all(experimentId) as Record<string, any>[]
    return rows.map(r => this.mapReview(r))
  }

  private mapReview(r: Record<string, any>): ReviewThread {
    return {
      id: r.id,
      experimentId: r.experiment_id,
      version: r.version,
      fieldPath: r.field_path,
      fieldLabel: r.field_label,
      capturedValue: parseJson(r.captured_value_json, null),
      kind: r.kind,
      question: r.question,
      answer: r.answer ?? null,
      answeredBy: r.answered_by ?? null,
      answeredAt: r.answered_at ?? null,
      blocking: r.blocking === 1,
      resolved: r.resolved === 1,
      resolvedBy: r.resolved_by ?? null,
      resolvedAt: r.resolved_at ?? null,
      createdBy: r.created_by,
      createdAt: r.created_at,
    }
  }

  // ---- Approvals ----

  insertApproval(record: ApprovalRecord): void {
    this.db.prepare(`
      INSERT INTO approvals (
        id, experiment_id, revision_id, version, content_digest, manifest_digest,
        approved_run_count, approved_by, idempotency_key, snapshot_path,
        host_coverage_json, approved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.experimentId,
      record.revisionId,
      record.version,
      record.contentDigest,
      record.manifestDigest,
      record.approvedRunCount,
      record.approvedBy,
      record.idempotencyKey,
      record.snapshotPath,
      JSON.stringify(record.hostCoverage),
      record.approvedAt,
    )
  }

  getApprovalByIdempotencyKey(key: string): ApprovalRecord | null {
    const row = this.db.prepare('SELECT * FROM approvals WHERE idempotency_key = ?').get(key) as Record<string, any> | undefined
    return row ? this.mapApproval(row) : null
  }

  getApprovalByRevisionId(revisionId: string): ApprovalRecord | null {
    const row = this.db.prepare('SELECT * FROM approvals WHERE revision_id = ?').get(revisionId) as Record<string, any> | undefined
    return row ? this.mapApproval(row) : null
  }

  getApproval(id: string): ApprovalRecord | null {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as Record<string, any> | undefined
    return row ? this.mapApproval(row) : null
  }

  listApprovals(experimentId: string): ApprovalRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM approvals WHERE experiment_id = ? ORDER BY approved_at DESC',
    ).all(experimentId) as Record<string, any>[]
    return rows.map(r => this.mapApproval(r))
  }

  private mapApproval(r: Record<string, any>): ApprovalRecord {
    return {
      id: r.id,
      experimentId: r.experiment_id,
      revisionId: r.revision_id,
      version: r.version,
      contentDigest: r.content_digest,
      manifestDigest: r.manifest_digest,
      approvedRunCount: r.approved_run_count,
      approvedBy: r.approved_by,
      idempotencyKey: r.idempotency_key,
      snapshotPath: r.snapshot_path,
      hostCoverage: parseJson(r.host_coverage_json, {
        managedOnly: true,
        independentShellAvailable: true,
        detectedShellTools: [],
        permissionPreset: null,
        summary: '',
      }),
      approvedAt: r.approved_at,
    }
  }

  // ---- Batches ----

  insertBatch(batch: Batch): void {
    this.db.prepare(`
      INSERT INTO batches (
        id, experiment_id, revision_id, version, approval_id, status,
        supersedes_batch_id, pre_approved_badge, host_coverage_json,
        preflight_status, preflight_diffs_json, started_at, ended_at,
        last_heartbeat_at, pause_queue_requested_at, stop_requested_at,
        exit_reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      batch.id,
      batch.experimentId,
      batch.revisionId,
      batch.version,
      batch.approvalId,
      batch.status,
      batch.supersedesBatchId,
      batch.preApprovedBadge ? 1 : 0,
      JSON.stringify(batch.hostCoverage),
      batch.preflightStatus,
      JSON.stringify(batch.preflightDiffs),
      batch.startedAt,
      batch.endedAt,
      batch.lastHeartbeatAt,
      batch.pauseQueueRequestedAt,
      batch.stopRequestedAt,
      batch.exitReason,
      batch.createdAt,
    )
  }

  updateBatch(batch: Batch): void {
    this.db.prepare(`
      UPDATE batches
      SET status = ?, preflight_status = ?, preflight_diffs_json = ?,
          started_at = ?, ended_at = ?, last_heartbeat_at = ?,
          pause_queue_requested_at = ?, stop_requested_at = ?, exit_reason = ?
      WHERE id = ?
    `).run(
      batch.status,
      batch.preflightStatus,
      JSON.stringify(batch.preflightDiffs),
      batch.startedAt,
      batch.endedAt,
      batch.lastHeartbeatAt,
      batch.pauseQueueRequestedAt,
      batch.stopRequestedAt,
      batch.exitReason,
      batch.id,
    )
  }

  getBatch(id: string): Batch | null {
    const row = this.db.prepare('SELECT * FROM batches WHERE id = ?').get(id) as Record<string, any> | undefined
    return row ? this.mapBatch(row) : null
  }

  getBatchByApprovalId(approvalId: string): Batch | null {
    const row = this.db.prepare('SELECT * FROM batches WHERE approval_id = ?').get(approvalId) as Record<string, any> | undefined
    return row ? this.mapBatch(row) : null
  }

  listBatches(experimentId: string): Batch[] {
    const rows = this.db.prepare(
      'SELECT * FROM batches WHERE experiment_id = ? ORDER BY created_at DESC',
    ).all(experimentId) as Record<string, any>[]
    return rows.map(r => this.mapBatch(r))
  }

  listBatchesByStatuses(statuses: readonly string[]): Batch[] {
    if (statuses.length === 0) return []
    const placeholders = statuses.map(() => '?').join(', ')
    const rows = this.db.prepare(
      `SELECT * FROM batches WHERE status IN (${placeholders})`,
    ).all(...statuses) as Record<string, any>[]
    return rows.map(r => this.mapBatch(r))
  }

  private mapBatch(r: Record<string, any>): Batch {
    return {
      id: r.id,
      experimentId: r.experiment_id,
      revisionId: r.revision_id,
      version: r.version,
      approvalId: r.approval_id,
      status: r.status,
      supersedesBatchId: r.supersedes_batch_id ?? null,
      preApprovedBadge: r.pre_approved_badge === 1,
      hostCoverage: parseJson(r.host_coverage_json, {
        managedOnly: true,
        independentShellAvailable: true,
        detectedShellTools: [],
        permissionPreset: null,
        summary: '',
      }),
      preflightStatus: r.preflight_status,
      preflightDiffs: parseJson(r.preflight_diffs_json, []),
      startedAt: r.started_at ?? null,
      endedAt: r.ended_at ?? null,
      lastHeartbeatAt: r.last_heartbeat_at ?? null,
      pauseQueueRequestedAt: r.pause_queue_requested_at ?? null,
      stopRequestedAt: r.stop_requested_at ?? null,
      exitReason: r.exit_reason ?? null,
      createdAt: r.created_at,
    }
  }

  // ---- Runs ----

  insertRun(run: RunRecord): void {
    this.db.prepare(`
      INSERT INTO runs (
        id, batch_id, experiment_id, run_index, run_key, group_id, group_name,
        unit_id, seed_json, purpose, planned_params_json, effective_params_json,
        config_verification, config_diffs_json, status, exclusion_reason,
        metrics_json, artifact_paths_json, started_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      run.id,
      run.batchId,
      run.experimentId,
      run.runIndex,
      run.runKey,
      run.groupId,
      run.groupName,
      run.unitId,
      JSON.stringify(run.seed),
      run.purpose,
      JSON.stringify(run.plannedParams),
      run.effectiveParams ? JSON.stringify(run.effectiveParams) : null,
      run.configVerification,
      JSON.stringify(run.configDiffs),
      run.status,
      run.exclusionReason,
      run.metrics ? JSON.stringify(run.metrics) : null,
      JSON.stringify(run.artifactPaths),
      run.startedAt,
      run.endedAt,
    )
  }

  updateRun(run: RunRecord): void {
    this.db.prepare(`
      UPDATE runs
      SET effective_params_json = ?, config_verification = ?, config_diffs_json = ?,
          status = ?, exclusion_reason = ?, metrics_json = ?, artifact_paths_json = ?,
          started_at = ?, ended_at = ?
      WHERE id = ?
    `).run(
      run.effectiveParams ? JSON.stringify(run.effectiveParams) : null,
      run.configVerification,
      JSON.stringify(run.configDiffs),
      run.status,
      run.exclusionReason,
      run.metrics ? JSON.stringify(run.metrics) : null,
      JSON.stringify(run.artifactPaths),
      run.startedAt,
      run.endedAt,
      run.id,
    )
  }

  getRun(id: string): RunRecord | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Record<string, any> | undefined
    return row ? this.mapRun(row) : null
  }

  listRuns(batchId: string): RunRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM runs WHERE batch_id = ? ORDER BY run_index ASC',
    ).all(batchId) as Record<string, any>[]
    return rows.map(r => this.mapRun(r))
  }

  private mapRun(r: Record<string, any>): RunRecord {
    return {
      id: r.id,
      batchId: r.batch_id,
      experimentId: r.experiment_id,
      runIndex: r.run_index,
      runKey: r.run_key,
      groupId: r.group_id,
      groupName: r.group_name,
      unitId: r.unit_id,
      seed: parseJson(r.seed_json, null),
      purpose: r.purpose,
      plannedParams: parseJson(r.planned_params_json, {}),
      effectiveParams: r.effective_params_json ? parseJson(r.effective_params_json, null) : null,
      configVerification: r.config_verification,
      configDiffs: parseJson(r.config_diffs_json, []),
      status: r.status,
      exclusionReason: r.exclusion_reason ?? null,
      metrics: r.metrics_json ? parseJson(r.metrics_json, null) : null,
      artifactPaths: parseJson(r.artifact_paths_json, []),
      startedAt: r.started_at ?? null,
      endedAt: r.ended_at ?? null,
    }
  }

  // ---- Attempts ----

  insertAttempt(att: AttemptRecord): void {
    this.db.prepare(`
      INSERT INTO attempts (
        id, run_id, batch_id, experiment_id, attempt_number, pid, pgid, status,
        exit_code, exit_signal, exit_reason, log_path, stdout_tail, stderr_tail,
        reported_effective_params_json, reported_metrics_json, process_exit_confirmed,
        started_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      att.id,
      att.runId,
      att.batchId,
      att.experimentId,
      att.attemptNumber,
      att.pid,
      att.pgid,
      att.status,
      att.exitCode,
      att.exitSignal,
      att.exitReason,
      att.logPath,
      att.stdoutTail,
      att.stderrTail,
      att.reportedEffectiveParams ? JSON.stringify(att.reportedEffectiveParams) : null,
      att.reportedMetrics ? JSON.stringify(att.reportedMetrics) : null,
      att.processExitConfirmed ? 1 : 0,
      att.startedAt,
      att.endedAt,
    )
  }

  updateAttempt(att: AttemptRecord): void {
    this.db.prepare(`
      UPDATE attempts
      SET pid = ?, pgid = ?, status = ?, exit_code = ?, exit_signal = ?, exit_reason = ?,
          log_path = ?, stdout_tail = ?, stderr_tail = ?,
          reported_effective_params_json = ?, reported_metrics_json = ?,
          process_exit_confirmed = ?, ended_at = ?
      WHERE id = ?
    `).run(
      att.pid,
      att.pgid,
      att.status,
      att.exitCode,
      att.exitSignal,
      att.exitReason,
      att.logPath,
      att.stdoutTail,
      att.stderrTail,
      att.reportedEffectiveParams ? JSON.stringify(att.reportedEffectiveParams) : null,
      att.reportedMetrics ? JSON.stringify(att.reportedMetrics) : null,
      att.processExitConfirmed ? 1 : 0,
      att.endedAt,
      att.id,
    )
  }

  listAttemptsByBatch(batchId: string): AttemptRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM attempts WHERE batch_id = ? ORDER BY started_at ASC, attempt_number ASC',
    ).all(batchId) as Record<string, any>[]
    return rows.map(r => this.mapAttempt(r))
  }

  listAttemptsByRun(runId: string): AttemptRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM attempts WHERE run_id = ? ORDER BY attempt_number ASC',
    ).all(runId) as Record<string, any>[]
    return rows.map(r => this.mapAttempt(r))
  }

  private mapAttempt(r: Record<string, any>): AttemptRecord {
    return {
      id: r.id,
      runId: r.run_id,
      batchId: r.batch_id,
      experimentId: r.experiment_id,
      attemptNumber: r.attempt_number,
      pid: r.pid ?? null,
      pgid: r.pgid ?? null,
      status: r.status,
      exitCode: r.exit_code ?? null,
      exitSignal: r.exit_signal ?? null,
      exitReason: r.exit_reason ?? null,
      logPath: r.log_path ?? null,
      stdoutTail: r.stdout_tail ?? '',
      stderrTail: r.stderr_tail ?? '',
      reportedEffectiveParams: r.reported_effective_params_json ? parseJson(r.reported_effective_params_json, null) : null,
      reportedMetrics: r.reported_metrics_json ? parseJson(r.reported_metrics_json, null) : null,
      processExitConfirmed: r.process_exit_confirmed === 1,
      startedAt: r.started_at,
      endedAt: r.ended_at ?? null,
    }
  }

  // ---- Evidence ----

  insertEvidence(ev: EvidenceRecord): void {
    this.db.prepare(`
      INSERT INTO evidence (
        id, experiment_id, batch_id, run_id, attempt_id, kind, label,
        path, sha256, size_bytes, metric_pointer, missing_reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ev.id,
      ev.experimentId,
      ev.batchId,
      ev.runId,
      ev.attemptId,
      ev.kind,
      ev.label,
      ev.path,
      ev.sha256,
      ev.sizeBytes,
      ev.metricPointer,
      ev.missingReason,
      ev.createdAt,
    )
  }

  listEvidenceByBatch(batchId: string): EvidenceRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM evidence WHERE batch_id = ? ORDER BY created_at ASC',
    ).all(batchId) as Record<string, any>[]
    return rows.map(r => this.mapEvidence(r))
  }

  deleteMetricsEvidenceForRun(runId: string): void {
    this.db.prepare(
      `DELETE FROM evidence WHERE run_id = ? AND kind IN ('metrics_file', 'stdout_record')`,
    ).run(runId)
  }

  private mapEvidence(r: Record<string, any>): EvidenceRecord {
    return {
      id: r.id,
      experimentId: r.experiment_id,
      batchId: r.batch_id,
      runId: r.run_id ?? null,
      attemptId: r.attempt_id ?? null,
      kind: r.kind,
      label: r.label,
      path: r.path ?? null,
      sha256: r.sha256 ?? null,
      sizeBytes: r.size_bytes ?? null,
      metricPointer: r.metric_pointer ?? null,
      missingReason: r.missing_reason ?? null,
      createdAt: r.created_at,
    }
  }

  // ---- Claims ----

  insertClaim(claim: ClaimRecord): void {
    this.db.prepare(`
      INSERT INTO claims (
        id, experiment_id, batch_id, claim_type, title, text, formula,
        numeric_value, unit, inputs_json, evidence_ids_json, missing_gaps_json,
        created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      claim.id,
      claim.experimentId,
      claim.batchId,
      claim.claimType,
      claim.title,
      claim.text,
      claim.formula,
      claim.numericValue,
      claim.unit,
      JSON.stringify(claim.inputs),
      JSON.stringify(claim.evidenceIds),
      JSON.stringify(claim.missingGaps),
      claim.createdBy,
      claim.createdAt,
    )
  }

  listClaimsByBatch(batchId: string): ClaimRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM claims WHERE batch_id = ? ORDER BY created_at ASC',
    ).all(batchId) as Record<string, any>[]
    return rows.map(r => this.mapClaim(r))
  }

  private mapClaim(r: Record<string, any>): ClaimRecord {
    return {
      id: r.id,
      experimentId: r.experiment_id,
      batchId: r.batch_id,
      claimType: r.claim_type,
      title: r.title,
      text: r.text,
      formula: r.formula ?? null,
      numericValue: typeof r.numeric_value === 'number' ? r.numeric_value : null,
      unit: r.unit ?? null,
      inputs: parseJson(r.inputs_json, []),
      evidenceIds: parseJson(r.evidence_ids_json, []),
      missingGaps: parseJson(r.missing_gaps_json, []),
      createdBy: r.created_by,
      createdAt: r.created_at,
    }
  }

  // ---- Archive Notes (append-only) ----

  insertArchiveNote(note: ArchiveNote): void {
    this.db.prepare(`
      INSERT INTO archive_notes (id, experiment_id, author, role, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(note.id, note.experimentId, note.author, note.role, note.content, note.createdAt)
  }

  listArchiveNotes(experimentId: string): ArchiveNote[] {
    const rows = this.db.prepare(
      'SELECT * FROM archive_notes WHERE experiment_id = ? ORDER BY created_at ASC',
    ).all(experimentId) as Record<string, any>[]
    return rows.map(r => ({
      id: r.id,
      experimentId: r.experiment_id,
      author: r.author,
      role: r.role,
      content: r.content,
      createdAt: r.created_at,
    }))
  }

  // ---- Events ----

  insertEvent(event: WorkbenchEvent): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO events (
        id, experiment_id, version, batch_id, run_id, attempt_id,
        timestamp, actor, event_type, target_type, target_id, summary, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.id,
      event.experimentId,
      event.version,
      event.batchId,
      event.runId,
      event.attemptId,
      event.timestamp,
      event.actor,
      event.eventType,
      event.targetType,
      event.targetId,
      event.summary,
      JSON.stringify(event.payload),
    )
  }

  listEvents(experimentId: string, limit = 200): WorkbenchEvent[] {
    const rows = this.db.prepare(
      'SELECT * FROM events WHERE experiment_id = ? ORDER BY timestamp DESC LIMIT ?',
    ).all(experimentId, limit) as Record<string, any>[]
    return rows.map(r => ({
      id: r.id,
      experimentId: r.experiment_id,
      version: r.version ?? null,
      batchId: r.batch_id ?? null,
      runId: r.run_id ?? null,
      attemptId: r.attempt_id ?? null,
      timestamp: r.timestamp,
      actor: r.actor,
      eventType: r.event_type,
      targetType: r.target_type,
      targetId: r.target_id,
      summary: r.summary,
      payload: parseJson(r.payload_json, {}),
    }))
  }

  /**
   * Startup crash/restart recovery (PRD Section 4.3 & T06):
   * Any batch still marked `running` or `paused_queue` when the Host boots is transitioned
   * to `needs_verification` ("状态待核实"). Never auto-reruns or assumes completion!
   */
  reconcileInterruptedOnStartup(): Batch[] {
    const activeBatches = this.listBatchesByStatuses(['running', 'paused_queue'])
    if (activeBatches.length === 0) return []
    const now = new Date().toISOString()
    const updated: Batch[] = []

    this.transaction(() => {
      for (const batch of activeBatches) {
        const nextBatch: Batch = {
          ...batch,
          status: 'needs_verification',
          exitReason: '插件重启或心跳中断，执行状态待核实（已禁止自动重跑或推断完成）',
        }
        this.updateBatch(nextBatch)
        updated.push(nextBatch)

        const attempts = this.listAttemptsByBatch(batch.id)
        for (const att of attempts) {
          if (att.status === 'starting' || att.status === 'running') {
            this.updateAttempt({
              ...att,
              status: 'needs_verification',
              exitReason: '插件重启或心跳丢失，需核对进程与产物',
            })
          }
        }

        this.insertEvent({
          id: crypto.randomUUID(),
          experimentId: batch.experimentId,
          version: batch.version,
          batchId: batch.id,
          runId: null,
          attemptId: null,
          timestamp: now,
          actor: 'system',
          eventType: 'batch.needs_verification',
          targetType: 'batch',
          targetId: batch.id,
          summary: `检测到插件重启或连接中断，批次 ${batch.id} 标记为「状态待核实」，等待核对执行器与产物`,
          payload: { previousStatus: batch.status },
        })
      }
    })

    return updated
  }
}
