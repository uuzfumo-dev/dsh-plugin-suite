/**
 * Offline self-contained ZIP package builder & pre-export preview (PRD Section 5 & T09).
 *
 * Guarantees:
 * - Strictly relative paths inside the ZIP.
 * - Independent standalone README.md, 5-chapter plan summary (aligned with ReviewDocument),
 *   revision history & parent-branch diff, approval & itemized consent audit, full chronological
 *   process timeline, report (including secondary metrics, anomalies & evidence index), run manifest,
 *   metrics.csv (missing values NEVER filled with 0), reproduction notes, selected evidence,
 *   and CHECKSUMS.sha256 + MANIFEST.json.
 * - Default exclusions: credentials/keys, private chats, raw PII, large model checkpoints (>10MB).
 * - External datasets/assets documented with version & acquisition notes; never auto-sent.
 * - Historical consent invariant: NEVER presents today's generated descriptions as historical consent.
 */
import fs from 'node:fs'
import path from 'node:path'
import { reviewAuthorizations } from '../shared/authorizations.ts'
import { workbenchMessages } from '../shared/locale.ts'
import { formatNumber, formatSigned } from '../shared/metrics.ts'
import { diffRevisions } from '../shared/plan-utils.ts'
import type {
  ApprovalRecord,
  AttemptRecord,
  ExperimentDetailPayload,
  ExportExcludedItem,
  ExportFileEntry,
  ExportPreview,
  JsonValue,
  LimitEnforcement,
  PlanRevision,
  ReportDocument,
  WorkbenchEvent,
} from '../shared/types.ts'
import { sha256Buffer } from './snapshot.ts'
import { buildZipBuffer, type ZipInputEntry } from './zip.ts'

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024 // 10 MB cap for offline share bundle

const SENSITIVE_NAME_PATTERNS = [
  /(^|[\/\\])\.env(\.|$)/i,
  /credentials?/i,
  /secret/i,
  /\.pem$/i,
  /\.key$/i,
  /token/i,
  /private[-_]?chat/i,
  /session[-_]?transcript/i,
  /\bpii\b/i,
  /personal[-_]?data/i,
]

const LARGE_MODEL_EXT_PATTERNS = [
  /\.(pt|pth|ckpt|safetensors|onnx|gguf|weights|h5|pb|tar\.gz|zip)$/i,
]

interface AuthorizationItemRecord {
  readonly id: string
  readonly title: string
  readonly detail: string
  readonly risk: string
}

interface ApprovalConsentAudit {
  readonly approval: ApprovalRecord | null
  readonly confirmedAuthorizations: readonly string[] | null
  readonly authorizationItems: readonly AuthorizationItemRecord[] | null
  readonly source: 'event' | 'snapshot' | 'missing' | 'not_approved'
}

interface EvidencePackStatus {
  readonly relativePath: string | null
  readonly status: 'included' | 'excluded' | 'missing' | 'no_file'
  readonly reason?: string
}

const ADAPTER_LABELS: Record<string, string> = {
  'plan-only': '仅冻结方案（plan-only）',
  'local-process': '本地进程（local-process）',
  'fixture-simulator': '固定数据模拟器（fixture-simulator）',
}

const ALLOCATION_LABELS: Record<string, string> = {
  paired_by_seed: '按种子配对',
  paired_by_unit: '按实验单位配对',
  randomized: '随机分配',
  blocked: '区组分配',
  custom: '自定义',
}

const DIRECTION_LABELS: Record<string, string> = {
  higher_is_better: '越高越好',
  lower_is_better: '越低越好',
  target_range: '目标区间',
}

const SCOPE_RESOLUTION_LABELS: Record<string, string> = {
  unresolved: '未处理',
  accepted_narrowed: '接受缩小后的问题',
  added_control: '补充对照组',
}

const dictZh = workbenchMessages.zh as Record<string, string>

function mdCell(value: unknown): string {
  if (value === null || value === undefined) return '—'
  const str = typeof value === 'string' ? value : JSON.stringify(value)
  return str.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

function formatVariables(values: Readonly<Record<string, JsonValue>> | undefined): string {
  if (!values) return '—'
  const entries = Object.entries(values)
  if (entries.length === 0) return '—'
  return entries
    .map(([name, value]) => `${name} = ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join('；')
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

function isAuthorizationItem(v: unknown): v is AuthorizationItemRecord {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const obj = v as Record<string, unknown>
  return (
    typeof obj.id === 'string'
    && typeof obj.title === 'string'
    && typeof obj.detail === 'string'
    && typeof obj.risk === 'string'
  )
}

function parseAuthorizationItems(raw: unknown): AuthorizationItemRecord[] | null {
  if (!Array.isArray(raw)) return null
  const valid = raw.filter(isAuthorizationItem)
  return valid.length === raw.length ? valid : null
}

function parseConfirmedIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  return raw.every(item => typeof item === 'string') ? [...raw] : null
}

/**
 * Resolve the canonical revision & batch for export so plan, report, runs, and CSV
 * always describe the exact same revision (preventing version/batch mismatch).
 */
function resolveExportRevision(detail: ExperimentDetailPayload): PlanRevision {
  if (detail.activeBatch) {
    const matched = detail.revisions.find(r => r.id === detail.activeBatch!.revisionId)
    if (matched) return matched
  }
  return detail.selectedRevision
}

/**
 * Extract historical researcher consent for an approved revision from the `plan.approved`
 * audit event or the immutable approval snapshot file on disk.
 * Never fabricates historical consent from current `reviewAuthorizations()` templates.
 */
function resolveHistoricalConsent(
  detail: ExperimentDetailPayload,
  version: number,
  approval: ApprovalRecord | null,
): ApprovalConsentAudit {
  const approvedEvent = detail.events.find(e =>
    e.eventType === 'plan.approved'
    && (approval ? e.targetId === approval.id : e.version === version),
  ) ?? detail.events.find(e => e.eventType === 'plan.approved' && e.version === version)

  if (approvedEvent) {
    const confirmed = parseConfirmedIds(approvedEvent.payload?.confirmedAuthorizations)
    const items = parseAuthorizationItems(approvedEvent.payload?.authorizationItems)
    if (confirmed || items) {
      return {
        approval,
        confirmedAuthorizations: confirmed,
        authorizationItems: items,
        source: 'event',
      }
    }
  }

  if (approval?.snapshotPath && fs.existsSync(approval.snapshotPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(approval.snapshotPath, 'utf8')) as Record<string, unknown>
      const confirmed = parseConfirmedIds(parsed?.confirmedAuthorizations)
      const items = parseAuthorizationItems(parsed?.authorizationItems)
      if (confirmed || items) {
        return {
          approval,
          confirmedAuthorizations: confirmed,
          authorizationItems: items,
          source: 'snapshot',
        }
      }
    } catch {
      // Fall through to missing historical consent notice
    }
  }

  if (approval) {
    return {
      approval,
      confirmedAuthorizations: null,
      authorizationItems: null,
      source: 'missing',
    }
  }

  return {
    approval: null,
    confirmedAuthorizations: null,
    authorizationItems: null,
    source: 'not_approved',
  }
}

function sortEventsChronologically(events: readonly WorkbenchEvent[]): WorkbenchEvent[] {
  return events
    .map((event, idx) => ({ event, idx }))
    .sort((a, b) => {
      const cmp = a.event.timestamp.localeCompare(b.event.timestamp)
      // `store.listEvents` returns newest-first; tie-break in reverse original index to preserve chronological order
      return cmp !== 0 ? cmp : b.idx - a.idx
    })
    .map(item => item.event)
}

function buildMetricsCsv(detail: ExperimentDetailPayload, rev: PlanRevision): string {
  const pmKey = rev.plan.decisionRules.primaryMetric.key
  const smKeys = (Array.isArray(rev.plan.decisionRules.secondaryMetrics)
    ? rev.plan.decisionRules.secondaryMetrics
    : []
  ).map(m => m.key)
  const metricKeys = [pmKey, ...smKeys.filter(k => k !== pmKey)]

  const headers = [
    'run_index',
    'run_key',
    'group_id',
    'group_name',
    'unit_id',
    'seed',
    'status',
    'config_verification',
    'exclusion_reason',
    ...metricKeys,
  ]

  const rows: string[] = [headers.map(csvCell).join(',')]
  const sourceRuns = detail.runs.length > 0 ? detail.runs : []

  if (sourceRuns.length === 0) {
    // Emit planned manifest rows with blank metric cells so offline readers can inspect structure
    for (const pr of rev.plannedRuns) {
      rows.push([
        pr.runIndex,
        pr.runKey,
        pr.groupId,
        pr.groupName,
        pr.unitId,
        pr.seed ?? '',
        'not_run',
        'pending',
        '',
        ...metricKeys.map(() => ''),
      ].map(csvCell).join(','))
    }
  } else {
    for (const run of sourceRuns) {
      // Missing metrics stay strictly blank (never filled with 0!)
      const metricValues = metricKeys.map(k => {
        if (run.status !== 'succeeded' || !run.metrics) return ''
        const v = run.metrics[k]
        return v === null || v === undefined ? '' : v
      })
      rows.push([
        run.runIndex,
        run.runKey,
        run.groupId,
        run.groupName,
        run.unitId,
        run.seed ?? '',
        run.status,
        run.configVerification,
        run.exclusionReason ?? '',
        ...metricValues,
      ].map(csvCell).join(','))
    }
  }

  return `${rows.join('\n')}\n`
}

function renderReportMarkdown(
  detail: ExperimentDetailPayload,
  rev: PlanRevision,
  report: ReportDocument,
  consent: ApprovalConsentAudit,
  evidenceIndex: ReadonlyMap<string, EvidencePackStatus>,
): string {
  const lines: string[] = []
  const pm = report.decisionRules.primaryMetric
  const diffUnit = pm.diffUnit ?? pm.unit
  const batch = detail.activeBatch
  const failureConditions = Array.isArray(rev.plan.design?.failureConditions) ? rev.plan.design.failureConditions : []
  const stoppingRules = Array.isArray(report.decisionRules.stoppingRules) ? report.decisionRules.stoppingRules : []

  lines.push(`# ${report.experimentId} · ${report.experimentTitle}（v${report.version}）`)
  lines.push('')
  lines.push(`- 项目：\`${report.project}\``)
  lines.push(`- 实验状态：\`${detail.experiment.status}\`（${dictZh[`status.${detail.experiment.status}`] ?? detail.experiment.status}）`)
  if (detail.experiment.parentExperimentId) {
    const kindLabel = detail.experiment.branchKind === 'reproduce' ? '复现自' : '分支自'
    lines.push(`- 来源实验：${kindLabel} \`${detail.experiment.parentExperimentId}\` v${detail.experiment.parentVersion ?? '?'}`)
  }
  lines.push(`- 批次编号：\`${report.batchId ?? '未执行（仅方案）'}\`（状态：\`${report.batchStatus}\`${report.batchStatus !== 'not_executed' ? ` / ${dictZh[`batch.${report.batchStatus}`] ?? report.batchStatus}` : ''}）`)
  if (batch?.exitReason) {
    lines.push(`- 批次结束说明：${batch.exitReason}`)
  }
  if (detail.experiment.archivedAt) {
    lines.push(`- 归档时间：${detail.experiment.archivedAt}（归档人：${detail.experiment.archivedBy ?? 'researcher'}）`)
  }
  lines.push(`- 报告生成时间：${report.generatedAt}`)
  if (report.approval) {
    lines.push(`- 批准记录：\`${report.approval.id}\`（由 ${report.approval.approvedBy} 于 ${report.approval.approvedAt} 批准，清单摘要 \`${report.approval.manifestDigest.slice(0, 16)}…\`）`)
    if (consent.authorizationItems && consent.authorizationItems.length > 0) {
      const titles = consent.authorizationItems.map(item => `${item.title}（\`${item.id}\`）`).join('；')
      lines.push(`- 逐项确认授权（共 ${consent.authorizationItems.length} 项）：${titles}`)
    } else if (consent.confirmedAuthorizations && consent.confirmedAuthorizations.length > 0) {
      lines.push(`- 逐项确认授权 ID（共 ${consent.confirmedAuthorizations.length} 项）：${consent.confirmedAuthorizations.map(id => `\`${id}\``).join('、')}`)
    } else {
      lines.push('- 逐项确认授权：未找到历史逐项授权记录')
    }
  } else {
    lines.push('- 批准记录：尚未批准')
  }
  lines.push('')

  // 1. Original Question & Prespecified Decision Rules
  lines.push('## 1. 原定问题与判断规则')
  lines.push('')
  lines.push(`- **原问题**：${report.originalQuestion}`)
  lines.push(`- **实际可回答的问题**：${report.actualQuestion}`)
  if (report.originalQuestion.trim() !== report.actualQuestion.trim() || report.scopeAlignment.decisionNote) {
    const resLabel = SCOPE_RESOLUTION_LABELS[report.scopeAlignment.resolution] ?? report.scopeAlignment.resolution
    lines.push(`- **问题范围对齐决议**：\`${report.scopeAlignment.resolution}\`（${resLabel}）${report.scopeAlignment.decisionNote ? ` — ${report.scopeAlignment.decisionNote}` : ''}${report.scopeAlignment.resolvedAt ? `（${report.scopeAlignment.resolvedAt}）` : ''}`)
  }
  lines.push(`- **主指标**：${pm.name}（\`${pm.key}\`，单位：${pm.unit}，方向：${DIRECTION_LABELS[pm.direction] ?? pm.direction}）`)
  lines.push(`- **测量时点**：${pm.measurementPoint}`)
  lines.push(`- **聚合公式**：${pm.aggregationDescription}`)
  lines.push(`- **缺失与排除规则**：${pm.missingRule}；排除规则：${pm.exclusionRule}`)
  if (pm.undefinedCondition) {
    lines.push(`- **未定义条件**：${pm.undefinedCondition}`)
  }
  if (failureConditions.length > 0) {
    lines.push(`- **实验失败条件**：${failureConditions.join('；')}`)
  }
  if (stoppingRules.length > 0) {
    lines.push(`- **停止条件**：${stoppingRules.join('；')}`)
  }
  lines.push(`- **行动规则**：达标 → ${report.decisionRules.actionIfMet}；未达标 → ${report.decisionRules.actionIfNotMet}；不完整 → ${report.decisionRules.actionIfIncomplete}`)
  lines.push('')

  // 2. Actual Completion
  lines.push('## 2. 实际完成情况')
  lines.push('')
  lines.push('| 计划运行 | 已尝试单位 | 总尝试次数 | 成功 | 失败 | 排除 | 已停止 | 未运行 |')
  lines.push('|---:|---:|---:|---:|---:|---:|---:|---:|')
  lines.push(`| ${report.completion.planned} | ${report.completion.attemptedRuns} | ${report.completion.totalAttempts} | ${report.completion.succeeded} | ${report.completion.failed} | ${report.completion.excluded} | ${report.completion.stopped} | ${report.completion.notRun} |`)
  lines.push('')
  lines.push(`> ${report.completion.retryCountNote}`)
  lines.push('')

  // Preflight blocks & execution anomalies / retries / config deviations
  if (batch && (batch.preflightStatus === 'blocked' || batch.preflightDiffs.length > 0)) {
    lines.push('### 启动前完整性拦截记录')
    lines.push('')
    lines.push(`- 启动前校验状态：\`${batch.preflightStatus}\``)
    for (const diff of batch.preflightDiffs) {
      lines.push(`- [${diff.kind}] ${diff.message}（受影响运行：${diff.affectedRunKeys.join(', ') || '全部'}）`)
    }
    lines.push('')
  }

  const attemptsByRun = new Map<string, AttemptRecord[]>()
  for (const att of detail.attempts) {
    const list = attemptsByRun.get(att.runId) ?? []
    list.push(att)
    attemptsByRun.set(att.runId, list)
  }
  const notableRuns = detail.runs.filter(r => {
    const runAttempts = attemptsByRun.get(r.id) ?? []
    return (
      r.status !== 'succeeded'
      || r.configVerification === 'mismatch'
      || r.configVerification === 'unverified_in_program'
      || runAttempts.length > 1
    )
  })
  if (notableRuns.length > 0) {
    lines.push('### 异常、重试与配置核对明细')
    lines.push('')
    lines.push('| Run Key | 状态 | 尝试次数 | 配置核对 | 说明 / 偏差与排除原因 |')
    lines.push('|---|---|---:|---|---|')
    for (const r of notableRuns) {
      const runAttempts = attemptsByRun.get(r.id) ?? []
      const lastAttempt = runAttempts[runAttempts.length - 1]
      const notes: string[] = []
      if (r.exclusionReason) notes.push(`排除：${r.exclusionReason}`)
      if (r.configDiffs.length > 0) {
        notes.push(`参数差异：${r.configDiffs.map(d => `${d.key}(${JSON.stringify(d.planned)}→${JSON.stringify(d.effective)})`).join('、')}`)
      }
      if (runAttempts.length > 1) {
        notes.push(`尝试记录：${runAttempts.map(a => `#${a.attemptNumber}:${a.status}`).join(' → ')}`)
      } else if (lastAttempt?.exitReason && r.status !== 'succeeded') {
        notes.push(lastAttempt.exitReason)
      }
      const statusLabel = dictZh[`run.${r.status}`] ?? r.status
      const cfgLabel = dictZh[`config.${r.configVerification}`] ?? r.configVerification
      lines.push(`| \`${r.runKey}\` | ${statusLabel}（\`${r.status}\`） | ${runAttempts.length} | ${cfgLabel} | ${mdCell(notes.join('；') || '—')} |`)
    }
    lines.push('')
  }

  // 3. Primary Results
  lines.push('## 3. 主要结果')
  lines.push('')
  if (report.pairedRows.length > 0) {
    lines.push(`### 配对观测表（主指标：${pm.name}，单位：${pm.unit}）`)
    lines.push('')
    lines.push(`| 配对单位 / 种子 | 基线组（${pm.baselineGroupId ?? 'A'}） | 处理组（${pm.treatmentGroupId ?? 'B'}） | 差值（${diffUnit}） | 状态与备注 |`)
    lines.push('|---|---:|---:|---:|---|')
    for (const row of report.pairedRows) {
      const baseStr = row.baselineValue !== null ? `${formatNumber(row.baselineValue)}${pm.unit}` : '缺失（未填零）'
      const treatStr = row.treatmentValue !== null ? `${formatNumber(row.treatmentValue)}${pm.unit}` : '缺失（未填零）'
      const diffStr = row.diff !== null ? `${formatSigned(row.diff)} ${diffUnit}` : '未定义（缺对）'
      lines.push(`| ${mdCell(row.seed ?? row.pairKey)} | ${baseStr} | ${treatStr} | ${diffStr} | ${mdCell(row.note ?? '完整配对')} |`)
    }
    lines.push('')
  }

  lines.push('### 分组汇总')
  lines.push('')
  lines.push(`| 分组 | 计划 | 成功 | 缺失 | 均值（${pm.unit}） | 样本标准差 | 范围 |`)
  lines.push('|---|---:|---:|---:|---:|---:|---|')
  for (const gs of report.groupSummaries) {
    const range = gs.min !== null && gs.max !== null ? `[${formatNumber(gs.min)}, ${formatNumber(gs.max)}]` : '—'
    lines.push(`| ${mdCell(gs.groupName)} | ${gs.plannedCount} | ${gs.succeededCount} | ${gs.missingCount} | ${formatNumber(gs.mean)} | ${formatNumber(gs.sd)} | ${range} |`)
  }
  lines.push('')
  lines.push(`- **汇总计算式**：\`${report.primaryAggregate.formula}\``)
  lines.push(`- **不确定性描述**：${report.primaryAggregate.uncertaintyText}`)
  lines.push(`- **完整配对**：${report.completePairsCount} / ${report.expectedPairsCount}`)
  lines.push('')

  if (report.secondaryMetricsTable.length > 0) {
    lines.push('### 次指标分组汇总')
    lines.push('')
    const groups = rev.plan.groupsAndSamples.groups
    lines.push(`| 次指标 | 单位 | ${groups.map(g => mdCell(g.name)).join(' | ')} |`)
    lines.push(`|---|---|${groups.map(() => '---:').join('|')}|`)
    for (const sm of report.secondaryMetricsTable) {
      const cols = groups.map(g => {
        const cell = sm.byGroup[g.id]
        if (!cell) return '—'
        return `${formatNumber(cell.mean)}（n=${cell.n}${cell.missing > 0 ? `, 缺失=${cell.missing}` : ''}）`
      })
      lines.push(`| ${mdCell(sm.metricName)}（\`${sm.metricKey}\`） | ${mdCell(sm.unit)} | ${cols.join(' | ')} |`)
    }
    lines.push('')
  }

  // 4. Conclusions & Limitations (strictly separated)
  lines.push('## 4. 结论与局限')
  lines.push('')
  const bucketLabels: Record<string, string> = {
    observed_fact: '观测事实',
    prespecified_decision: '按预定规则得到的判断',
    agent_interpretation: 'Agent 的解释',
    post_hoc_finding: '事后探索发现（不能覆盖原判断）',
  }
  for (const type of ['observed_fact', 'prespecified_decision', 'agent_interpretation', 'post_hoc_finding'] as const) {
    const groupClaims = report.claims.filter(c => c.claimType === type)
    lines.push(`### ${bucketLabels[type]}`)
    lines.push('')
    if (groupClaims.length === 0) {
      lines.push('- （无）')
    } else {
      for (const c of groupClaims) {
        lines.push(`- **${c.title}**：${c.text}${c.formula ? `（计算式：\`${c.formula}\`）` : ''}`)
        if (c.missingGaps.length > 0) {
          lines.push(`  - 证据缺口：${c.missingGaps.join('；')}`)
        }
      }
    }
    lines.push('')
  }

  lines.push('### 局限与注意事项')
  lines.push('')
  for (const cav of report.primaryAggregate.caveats) {
    lines.push(`- ${cav}`)
  }
  lines.push('')
  lines.push('### 竞争解释与下一步最能区分它们的实验')
  lines.push('')
  if (report.competingExplanations.length > 0) {
    for (const ce of report.competingExplanations) lines.push(`- ${ce}`)
  } else {
    lines.push('- 未列出额外竞争解释')
  }
  lines.push(`- ${report.nextDiscriminatingExperiment}`)
  lines.push('')

  // 5. Evidence, Domain Key Fields & Reproduction
  lines.push('## 5. 证据、领域关键字段与复现前提')
  lines.push('')
  if (report.domainKeyFields.length > 0) {
    lines.push('### 领域关键字段')
    lines.push('')
    for (const f of report.domainKeyFields) {
      lines.push(`- **${f.label}**（\`${f.key}\`）：\`${JSON.stringify(f.value)}\`${f.unit ? ` ${f.unit}` : ''} — ${f.description}`)
    }
    lines.push('')
  }

  if (report.evidence.length > 0) {
    lines.push('### 证据产物清单')
    lines.push('')
    const runKeyById = new Map(detail.runs.map(r => [r.id, r.runKey]))
    lines.push('| 证据项 | 类型 | 关联运行 | 大小 | SHA-256 | 包内相对路径 / 状态 |')
    lines.push('|---|---|---|---:|---|---|')
    for (const ev of report.evidence) {
      const pack = evidenceIndex.get(ev.id)
      const loc = pack?.relativePath
        ? `[${pack.relativePath}](../${pack.relativePath})`
        : pack?.status === 'excluded'
          ? `已排除（${pack.reason ?? '过滤规则'}）`
          : pack?.status === 'missing'
            ? `磁盘缺失（${pack.reason ?? '文件不存在'}）`
            : ev.missingReason ?? '无独立文件'
      const runKey = ev.runId ? (runKeyById.get(ev.runId) ?? ev.runId) : '—'
      lines.push(`| ${mdCell(ev.label)} | \`${ev.kind}\` | \`${runKey}\` | ${formatBytes(ev.sizeBytes)} | \`${ev.sha256 ? `${ev.sha256.slice(0, 14)}…` : '缺失'}\` | ${mdCell(loc)} |`)
    }
    lines.push('')
  }

  lines.push('### 复现前提')
  lines.push('')
  for (const req of report.reproductionPrerequisites) {
    lines.push(`- ${req}`)
  }
  lines.push('')

  if (report.archiveNotes.length > 0) {
    lines.push('### 归档与追加说明（只读归档后的追加记录）')
    lines.push('')
    for (const note of report.archiveNotes) {
      lines.push(`- [${note.createdAt}] **${note.author}**：${note.content}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

function renderPlanSummaryMarkdown(
  detail: ExperimentDetailPayload,
  rev: PlanRevision,
  consent: ApprovalConsentAudit,
): string {
  const plan = rev.plan
  const design = plan.design
  const samples = plan.groupsAndSamples
  const rules = plan.decisionRules
  const metric = rules.primaryMetric
  const manifest = plan.executionManifest
  const budget = plan.budgetAndAuthorization
  const domain = plan.domainSupplement
  const scope = plan.scopeAlignment

  const hypotheses = Array.isArray(design?.hypotheses) ? design.hypotheses : []
  const limitations = Array.isArray(design?.limitations) ? design.limitations : []
  const failureConditions = Array.isArray(design?.failureConditions) ? design.failureConditions : []
  const steps = Array.isArray(design?.steps) ? design.steps : []
  const secondaryMetrics = Array.isArray(rules?.secondaryMetrics) ? rules.secondaryMetrics : []
  const stoppingRules = Array.isArray(rules?.stoppingRules) ? rules.stoppingRules : []
  const domainFields = Array.isArray(domain?.fields) ? domain.fields : []
  const domainAttachments = Array.isArray(domain?.attachments) ? domain.attachments : []

  const countsByGroup = new Map<string, number>()
  for (const run of rev.plannedRuns) {
    countsByGroup.set(run.groupId, (countsByGroup.get(run.groupId) ?? 0) + 1)
  }

  const paired = metric.aggregationFormula === 'paired_mean_diff' || samples.allocationMethod.startsWith('paired_by_')
  const baseline = metric.baselineGroupId ?? samples.groups[0]?.id
  const treatment = metric.treatmentGroupId ?? samples.groups[1]?.id
  const hasScopeDiff = plan.originalQuestion.trim() !== plan.actualQuestion.trim()
  const actions = budget.allowedAutoActions
  const effectiveRetries = Math.max(0, Math.min(actions.maxTransientRetries, budget.maxAttemptsPerRun.value - 1))

  const lines: string[] = [
    `# 实验方案文档 · ${detail.experiment.id} v${rev.version}`,
    '',
    `> 标题：${detail.experiment.title} ｜ 项目：${detail.experiment.project} ｜ 版本状态：${dictZh[`status.${rev.status}`] ?? rev.status}（\`${rev.status}\`${rev.frozen ? ' · 已冻结' : ''}） ｜ 内容摘要：\`${rev.contentDigest.slice(0, 16)}…\``,
  ]
  if (rev.version !== detail.experiment.currentVersion) {
    lines.push(`> 注：本方案文档对应当前导出批次的 v${rev.version}；实验当前最新版本为 v${detail.experiment.currentVersion}，完整版本变更见 [revision-history.md](revision-history.md)。`)
  }
  lines.push('')

  // 01 研究问题
  lines.push('## 01 研究问题')
  lines.push('')
  lines.push(`- **原始研究问题**：${plan.originalQuestion}`)
  lines.push(`- **本次实验能够回答的问题**：${plan.actualQuestion}`)
  if (hasScopeDiff || scope.discrepancyNote || scope.decisionNote) {
    const resLabel = SCOPE_RESOLUTION_LABELS[scope.resolution] ?? scope.resolution
    lines.push(`- **问题范围对齐状态**：${resLabel}（\`${scope.resolution}\`）`)
    if (scope.discrepancyNote) lines.push(`- **范围差异说明**：${scope.discrepancyNote}`)
    if (scope.decisionNote) {
      lines.push(`- **研究者决策记录**：${scope.decisionNote}${scope.resolvedAt ? `（${scope.resolvedBy ?? 'researcher'} · ${scope.resolvedAt}）` : ''}`)
    }
  }
  lines.push('')

  // 02 实验概述
  lines.push('## 02 实验概述')
  lines.push('')
  lines.push(`- **研究类型**：${design.studyType === 'confirmatory' ? '验证性实验（confirmatory）' : '探索性实验（exploratory）'}`)
  lines.push(`- **实验目的**：${design.purpose?.trim() || design.exploratoryObservationGoal?.trim() || '未单列，见本次实验能够回答的问题'}`)
  lines.push(`- **实验方法概述**：${plan.comparisonSummary}`)
  lines.push(`- **方法选择依据**：${plan.rationale}`)
  lines.push(`- **预期结果**：${design.expectedResults?.trim() || (hypotheses.length > 0 ? '见下方各假设的预测' : '未预设结果')}`)
  if (hypotheses.length > 0) {
    lines.push('- **假设与竞争解释**：')
    for (const h of hypotheses) {
      lines.push(`  - **${h.id}（${h.competing ? '竞争解释' : '主假设'}）**：${h.statement} — 预测：${h.prediction}`)
    }
  }
  lines.push(`- **结果判定标准**：${plan.decisionRuleSummary}`)
  lines.push(`- **失败条件**：${failureConditions.length > 0 ? failureConditions.join('；') : '未单列实验失效条件。未达到预期不等于实验失败。'}`)
  lines.push(`- **设计局限与结论边界**：${plan.limitationsSummary}`)
  if (limitations.length > 0) {
    lines.push('- **具体限制**：')
    for (const lim of limitations) lines.push(`  - ${lim}`)
  }
  lines.push('')

  // 03 先前实验与研究依据
  lines.push('## 03 先前实验与研究依据')
  lines.push('')
  if (detail.experiment.parentExperimentId) {
    const kindLabel = detail.experiment.branchKind === 'reproduce' ? '复现自' : '分支自'
    lines.push(`- **来源实验**：${kindLabel} \`${detail.experiment.parentExperimentId}\` v${detail.experiment.parentVersion ?? '?'}`)
    if (detail.parentDiff) {
      const pd = detail.parentDiff
      lines.push(`- **与来源方案差异**：共 ${pd.fieldDiffs.length} 项字段差异，运行次数 ${pd.runCountBefore} → ${pd.runCountAfter} 次，预计耗时 ${pd.estimatedMinBefore}–${pd.estimatedMaxBefore} → ${pd.estimatedMinAfter}–${pd.estimatedMaxAfter} 分钟`)
      for (const fd of pd.fieldDiffs) {
        lines.push(`  - **${fd.fieldLabel}**（\`${fd.fieldPath}\`）：\`${JSON.stringify(fd.oldValue)}\` → \`${JSON.stringify(fd.newValue)}\``)
      }
    }
  }
  lines.push(`- **先前实验概述**：${design.previousExperiments?.trim() || (detail.experiment.parentExperimentId ? '未补充来源实验的发现或待验证问题' : '暂无先前实验记录')}`)
  lines.push('')

  // 04 实验方法
  lines.push('## 04 实验方法')
  lines.push('')
  lines.push('### 4.1 实验环境')
  lines.push('')
  lines.push(`- **执行方式**：${ADAPTER_LABELS[manifest.adapter] ?? manifest.adapter}`)
  lines.push(`- **软硬件环境**：${[manifest.environment.runtime, manifest.environment.hardware, manifest.environment.packages].filter(Boolean).join(' · ') || '未指定软硬件环境'}`)
  lines.push(`- **入口与参数模板**：\`${manifest.entrypoint || '—'} ${manifest.argsTemplate.join(' ')}\``.trim())
  lines.push(`- **工作目录 / 输出目录**：\`${manifest.workingDir}\` / \`${manifest.outputDir}\``)
  lines.push(`- **代码版本**：commit=\`${rev.frozenManifest?.gitHead ?? manifest.codeVersion.commit ?? '未指定提交'}\`，branch=\`${rev.frozenManifest?.gitBranch ?? manifest.codeVersion.branch ?? '—'}\`，dirty=\`${String(rev.frozenManifest?.gitDirty ?? manifest.codeVersion.dirty ?? '—')}\``)
  if (manifest.inputs.length > 0) {
    lines.push('- **输入文件**：')
    for (const inp of manifest.inputs) {
      lines.push(`  - **${inp.label}**：\`${inp.path}\`${inp.sha256 ? `（SHA-256: \`${inp.sha256}\`）` : ''}${inp.externalNote ? ` — ${inp.externalNote}` : ''}`)
    }
  } else {
    lines.push('- **输入文件**：未声明')
  }
  lines.push(`- **预期产物**：${manifest.expectedArtifacts.map(a => `${a.name}（\`${a.pathPattern}\`）`).join('；') || '未声明'}`)
  lines.push('')

  lines.push('### 4.2 分组与样本')
  lines.push('')
  lines.push(`- **样本来源**：${samples.sampleSource}`)
  lines.push(`- **实验单位**：${samples.experimentalUnit}`)
  lines.push(`- **分组依据**：${[ALLOCATION_LABELS[samples.allocationMethod] ?? samples.allocationMethod, samples.allocationNote, samples.pairingKey ? `配对键：${samples.pairingKey}` : null].filter(Boolean).join(' · ')}`)
  lines.push(`- **种子与重复**：${samples.seeds.length > 0 ? samples.seeds.join('、') : `每组 ${samples.replicatesPerGroup} 次重复`}`)
  lines.push('')
  lines.push('| 分组 | 运行数 | 改变项 | 保持项 | 说明 |')
  lines.push('|---|---:|---|---|---|')
  for (const g of samples.groups) {
    lines.push(`| ${mdCell(g.name)}（\`${g.id}\`） | ${countsByGroup.get(g.id) ?? 0} | ${mdCell(formatVariables(g.changedVariables))} | ${mdCell(formatVariables(g.heldConstant))} | ${mdCell(g.description)} |`)
  }
  lines.push('')

  lines.push('### 4.3 实验步骤与完整运行清单')
  lines.push('')
  if (steps.length > 0) {
    steps.forEach((step, idx) => {
      lines.push(`${idx + 1}. ${step}`)
    })
  } else {
    lines.push('- 未单列实验步骤，以下为当前计划的运行清单。')
  }
  lines.push('')
  lines.push('| 序号 | Run Key | 分组 | 单位 | 种子 | 参数 |')
  lines.push('|---:|---|---|---|---|---|')
  for (const r of rev.plannedRuns) {
    lines.push(`| ${r.runIndex} | \`${r.runKey}\` | ${mdCell(r.groupName)} | ${mdCell(r.unitId)} | ${mdCell(r.seed ?? '—')} | \`${mdCell(JSON.stringify(r.params))}\` |`)
  }
  lines.push('')

  lines.push('### 4.4 数据采集与分析方法')
  lines.push('')
  lines.push(`- **主指标**：${metric.name}（\`${metric.key}\`，单位：${metric.unit}，方向：${DIRECTION_LABELS[metric.direction] ?? metric.direction}）`)
  lines.push(`- **测量时点与来源**：${metric.measurementPoint}（来源：\`${manifest.metricSource.kind}\`${manifest.metricSource.pathPattern ? ` \`${manifest.metricSource.pathPattern}\`` : ''}）`)
  lines.push(`- **聚合方法**：${metric.aggregationDescription}`)
  if (baseline && treatment) {
    lines.push(`- **比较方向**：${treatment}（处理组） − ${baseline}（基线组）`)
  }
  if (paired) {
    lines.push(`- **最低完整配对数**：${metric.minCompletePairs ?? new Set(rev.plannedRuns.map(r => r.unitId)).size} 对`)
  }
  if (!paired || metric.minCompleteRunsPerGroup != null) {
    lines.push(`- **每组最低完整运行数**：${metric.minCompleteRunsPerGroup ?? 1} 次`)
  }
  if (metric.threshold != null) {
    lines.push(`- **判定阈值**：${metric.thresholdComparator ?? ''} ${metric.threshold} ${metric.diffUnit ?? metric.unit}`.trim())
  }
  lines.push(`- **缺失处理**：${metric.missingRule}`)
  lines.push(`- **排除规则**：${metric.exclusionRule}`)
  if (metric.undefinedCondition) {
    lines.push(`- **未定义条件**：${metric.undefinedCondition}`)
  }
  if (secondaryMetrics.length > 0) {
    lines.push('- **次指标**：')
    for (const sm of secondaryMetrics) {
      lines.push(`  - **${sm.name}**（\`${sm.key}\`，${sm.unit}，${sm.measurementPoint}）：${sm.description}`)
    }
  }
  if (design.confirmatoryAnalysisPlan) {
    lines.push(`- **预先分析计划**：${design.confirmatoryAnalysisPlan}`)
  }
  if (design.purpose && design.exploratoryObservationGoal) {
    lines.push(`- **观察与后续决策**：${design.exploratoryObservationGoal}`)
  }
  lines.push(`- **结果处理**：达到标准 → ${rules.actionIfMet}；未达标准 → ${rules.actionIfNotMet}；数据不足 → ${rules.actionIfIncomplete}`)
  lines.push(`- **停止条件**：${stoppingRules.length > 0 ? stoppingRules.join('；') : '未指定'}`)
  lines.push('')

  lines.push('### 4.5 领域补充与附件')
  lines.push('')
  if (domain.domainName) {
    lines.push(`- **领域名称**：${domain.domainName}`)
  }
  if (domainFields.length === 0 && domainAttachments.length === 0) {
    lines.push('- 无补充字段或附件')
  } else {
    for (const f of domainFields) {
      lines.push(`- **${f.label}**（\`${f.key}\`，${f.type}）：\`${JSON.stringify(f.value)}\`${f.unit ? ` ${f.unit}` : ''} — ${f.description}${f.keyInDiffAndReport ? '（纳入差异与报告）' : ''}`)
    }
    for (const a of domainAttachments) {
      lines.push(`- **附件 · ${a.label}** [${a.kind}]：\`${a.pathOrUri}\` — ${a.description}${a.externalAcquisitionNote ? `（获取说明：${a.externalAcquisitionNote}）` : ''}（导出打包：${a.includeInExport ? '是' : '否'}）`)
    }
  }
  lines.push('')

  // 05 预算与授权
  lines.push('## 05 预算与授权')
  lines.push('')
  lines.push('### 5.1 预计用时、资源与费用')
  lines.push('')
  lines.push(`- **预算概述**：${plan.costSummary}`)
  lines.push(`- **用时估算依据**：${budget.estimationBasis}`)
  lines.push(`- **资源占用分析**：${budget.resourceEstimate?.trim() || '未提供资源占用估算'}`)
  lines.push(`- **自动处置规则**：临时读取失败：${actions.retryTransientIo ? `按原配置最多重试 ${effectiveRetries} 次` : '不重试'}；内存不足时${actions.pauseOnOom ? '暂停队列' : '不自动暂停'}；禁止自动改参。`)
  lines.push('')

  const budgetRows: Array<[string, string, string, LimitEnforcement, boolean | undefined]> = [
    ['实验用时', `${budget.estimatedDurationMin}–${budget.estimatedDurationMax} 分钟${budget.batchTimeoutSeconds.note ? `（${budget.batchTimeoutSeconds.note}）` : ''}`, `${budget.batchTimeoutSeconds.value} 秒 / 批次`, budget.batchTimeoutSeconds.enforcement, budget.batchTimeoutSeconds.requiredEnforced],
    ['单次用时', `未单列${budget.runTimeoutSeconds.note ? `（${budget.runTimeoutSeconds.note}）` : ''}`, `${budget.runTimeoutSeconds.value} 秒`, budget.runTimeoutSeconds.enforcement, budget.runTimeoutSeconds.requiredEnforced],
    ['运行次数', `${rev.plannedRuns.length} 次${budget.maxRuns.note ? `（${budget.maxRuns.note}）` : ''}`, `${budget.maxRuns.value} ${budget.maxRuns.unit}`, budget.maxRuns.enforcement, budget.maxRuns.requiredEnforced],
    ['单次尝试数', `${actions.retryTransientIo ? '按需重试' : '不自动重试'}${budget.maxAttemptsPerRun.note ? `（${budget.maxAttemptsPerRun.note}）` : ''}`, `${budget.maxAttemptsPerRun.value} ${budget.maxAttemptsPerRun.unit}`, budget.maxAttemptsPerRun.enforcement, budget.maxAttemptsPerRun.requiredEnforced],
    ['网络访问', budget.networkAccess.note, budget.networkAccess.allowed ? '允许联网' : '禁止联网', budget.networkAccess.enforcement, budget.networkAccess.requiredEnforced],
    ['额外费用', `${budget.extraCost.estimate || '未估算'}${budget.extraCost.note ? `（${budget.extraCost.note}）` : ''}`, '未设定', 'estimated', false],
  ]
  lines.push('| 项目 | 预计消耗 / 说明 | 上限或约束 | 落实级别 |')
  lines.push('|---|---|---|---|')
  for (const [name, estimate, limit, level, required] of budgetRows) {
    const levelLabel = `${dictZh[`enforcement.${level}`] ?? level}${required ? ' · 硬约束' : ''}`
    lines.push(`| ${name} | ${mdCell(estimate)} | ${mdCell(limit)} | ${levelLabel} |`)
  }
  lines.push('')

  lines.push('### 5.2 授权清单与批准状态')
  lines.push('')
  if (rev.frozen) {
    if (consent.approval) {
      lines.push(`- **批准状态**：已由 ${consent.approval.approvedBy} 于 ${consent.approval.approvedAt} 批准并冻结（批准 ID：\`${consent.approval.id}\`，清单摘要：\`${consent.approval.manifestDigest.slice(0, 16)}…\`）`)
    } else {
      lines.push('- **批准状态**：本版本已冻结')
    }
    if (consent.authorizationItems && consent.authorizationItems.length > 0) {
      lines.push('- **批准时逐项确认的授权条款**（历史记录）：')
      for (const item of consent.authorizationItems) {
        const confirmedMark = consent.confirmedAuthorizations?.includes(item.id) ? '已确认' : '记录在案'
        lines.push(`  - [${confirmedMark}] **${item.title}**（\`${item.id}\`）`)
        lines.push(`    - 授权范围与用途：${item.detail}`)
        lines.push(`    - 风险提示：${item.risk}`)
      }
    } else if (consent.confirmedAuthorizations && consent.confirmedAuthorizations.length > 0) {
      lines.push(`- **批准时确认的授权 ID**：${consent.confirmedAuthorizations.map(id => `\`${id}\``).join('、')}`)
    } else {
      lines.push('- 方案已冻结，未找到历史逐项授权记录（为避免篡改历史同意口径，不以当前规则回填）。')
    }
  } else {
    const pendingItems = reviewAuthorizations(plan)
    lines.push(`- **批准状态**：尚未批准（当前为 \`${rev.status}\`），以下为本版本待研究者逐项确认的授权清单（共 ${pendingItems.length} 项）：`)
    for (const item of pendingItems) {
      lines.push(`  - [待确认] **${item.title}**（\`${item.id}\`）`)
      lines.push(`    - 授权范围与用途：${item.detail}`)
      lines.push(`    - 风险提示：${item.risk}`)
    }
  }
  lines.push(`- **执行边界**：${detail.hostCoverage.summary}`)
  lines.push('')

  return lines.join('\n')
}

function renderRevisionHistoryMarkdown(detail: ExperimentDetailPayload): string {
  const lines: string[] = [`# 修订历史与审查记录 · ${detail.experiment.id}`, '']

  if (detail.experiment.parentExperimentId) {
    const kindLabel = detail.experiment.branchKind === 'reproduce' ? '复现自' : '分支自'
    lines.push('## 来源实验与父版本差异')
    lines.push('')
    lines.push(`- 来源：${kindLabel} \`${detail.experiment.parentExperimentId}\` v${detail.experiment.parentVersion ?? '?'}（未继承原执行批准）`)
    if (detail.parentDiff) {
      const pd = detail.parentDiff
      lines.push(`- 相对父版本变化：运行次数 ${pd.runCountBefore} → ${pd.runCountAfter}，预计耗时 ${pd.estimatedMinBefore}–${pd.estimatedMaxBefore} → ${pd.estimatedMinAfter}–${pd.estimatedMaxAfter} 分钟，变更字段 ${pd.fieldDiffs.length} 项`)
      for (const fd of pd.fieldDiffs) {
        lines.push(`  - **${fd.fieldLabel}**（\`${fd.fieldPath}\`）：\`${JSON.stringify(fd.oldValue)}\` → \`${JSON.stringify(fd.newValue)}\``)
      }
    }
    lines.push('')
  }

  for (let i = 0; i < detail.revisions.length; i++) {
    const rev = detail.revisions[i]!
    lines.push(`## v${rev.version}（${rev.status}${rev.frozen ? ' · 已冻结' : ''}）`)
    lines.push(`- 创建人：${rev.createdBy} ｜ 时间：${rev.createdAt} ｜ 摘要：\`${rev.contentDigest.slice(0, 16)}…\``)
    lines.push(`- 变更理由：${rev.changeSummary}`)
    lines.push(`- 计划运行次数：${rev.plannedRuns.length}`)

    if (i > 0) {
      const prev = detail.revisions[i - 1]!
      const oldCommentsCount = detail.reviews.filter(r => r.version === prev.version).length
      const d = diffRevisions(prev, rev, oldCommentsCount)
      lines.push(`- 相对 v${prev.version} 变化：运行次数 ${d.runCountBefore} → ${d.runCountAfter}，预计耗时 ${d.estimatedMinBefore}–${d.estimatedMaxBefore} → ${d.estimatedMinAfter}–${d.estimatedMaxAfter} 分钟，变更字段 ${d.fieldDiffs.length} 项`)
      for (const fd of d.fieldDiffs) {
        lines.push(`  - **${fd.fieldLabel}**（\`${fd.fieldPath}\`）：\`${JSON.stringify(fd.oldValue)}\` → \`${JSON.stringify(fd.newValue)}\``)
      }
    }

    const revReviews = detail.reviews.filter(r => r.version === rev.version)
    if (revReviews.length > 0) {
      lines.push('- 固定在该版本的审查追问：')
      for (const t of revReviews) {
        const stateTag = t.blocking
          ? (t.resolved ? `已解除阻塞 · ${t.resolvedBy ?? 'researcher'} ${t.resolvedAt ?? ''}`.trim() : '未解除阻塞')
          : t.kind
        lines.push(`  - [${stateTag}] **${t.fieldLabel}**（\`${t.fieldPath}\`，当时值：\`${JSON.stringify(t.capturedValue)}\`）：${t.question}（${t.createdBy} · ${t.createdAt}）`)
        if (t.answer) {
          lines.push(`    - 答复（${t.answeredBy}${t.answeredAt ? ` · ${t.answeredAt}` : ''}）：${t.answer}`)
        }
      }
    }

    const revApproval = detail.approvals.find(a => a.revisionId === rev.id) ?? null
    if (revApproval) {
      const revConsent = resolveHistoricalConsent(detail, rev.version, revApproval)
      lines.push(`- 批准记录：\`${revApproval.id}\`（由 ${revApproval.approvedBy} 于 ${revApproval.approvedAt} 批准，清单摘要 \`${revApproval.manifestDigest.slice(0, 16)}…\`）`)
      if (revConsent.authorizationItems && revConsent.authorizationItems.length > 0) {
        lines.push(`  - 已逐项确认授权（${revConsent.authorizationItems.length} 项）：${revConsent.authorizationItems.map(item => `${item.title}（\`${item.id}\`）`).join('；')}`)
      } else if (revConsent.confirmedAuthorizations && revConsent.confirmedAuthorizations.length > 0) {
        lines.push(`  - 已逐项确认授权 ID：${revConsent.confirmedAuthorizations.map(id => `\`${id}\``).join('、')}`)
      }
    }
    lines.push('')
  }
  return lines.join('\n')
}

function renderProcessTimelineMarkdown(
  detail: ExperimentDetailPayload,
  chronologicalEvents: readonly WorkbenchEvent[],
  approvalAudits: readonly ApprovalConsentAudit[],
): string {
  const exp = detail.experiment
  const lines: string[] = [
    `# 实验过程与审计时间线 · ${exp.id}`,
    '',
    `- 实验标题：${exp.title}`,
    `- 项目：\`${exp.project}\``,
    `- 当前状态：\`${exp.status}\`（${dictZh[`status.${exp.status}`] ?? exp.status}），当前最新版本：v${exp.currentVersion}`,
    `- 创建时间：${exp.createdAt} ｜ 最近更新时间：${exp.updatedAt}`,
  ]
  if (exp.parentExperimentId) {
    const kindLabel = exp.branchKind === 'reproduce' ? '复现自' : '分支自'
    lines.push(`- 实验血缘：${kindLabel} \`${exp.parentExperimentId}\` v${exp.parentVersion ?? '?'}`)
  }
  if (exp.archivedAt) {
    lines.push(`- 归档记录：由 ${exp.archivedBy ?? 'researcher'} 于 ${exp.archivedAt} 归档${exp.archiveSummary ? `（${exp.archiveSummary}）` : ''}`)
  }
  lines.push('')

  lines.push('## 批准与逐项授权记录')
  lines.push('')
  if (approvalAudits.length === 0) {
    lines.push('- 尚无批准记录。')
  } else {
    for (const audit of approvalAudits) {
      const appr = audit.approval!
      lines.push(`### v${appr.version} · 批准 \`${appr.id}\``)
      lines.push('')
      lines.push(`- 批准人：${appr.approvedBy} ｜ 批准时间：${appr.approvedAt} ｜ 批准运行次数：${appr.approvedRunCount}`)
      lines.push(`- 方案摘要：\`${appr.contentDigest}\``)
      lines.push(`- 冻结清单摘要：\`${appr.manifestDigest}\``)
      lines.push(`- 宿主覆盖范围：${appr.hostCoverage.summary}`)
      if (audit.authorizationItems && audit.authorizationItems.length > 0) {
        lines.push(`- 逐项确认授权（共 ${audit.authorizationItems.length} 项，来源：${audit.source}）：`)
        for (const item of audit.authorizationItems) {
          lines.push(`  - **${item.title}**（\`${item.id}\`）：${item.detail}（风险：${item.risk}）`)
        }
      } else if (audit.confirmedAuthorizations && audit.confirmedAuthorizations.length > 0) {
        lines.push(`- 逐项确认授权 ID：${audit.confirmedAuthorizations.map(id => `\`${id}\``).join('、')}`)
      } else {
        lines.push('- 逐项确认授权：未找到历史逐项授权记录')
      }
      lines.push('')
    }
  }

  lines.push('## 执行批次总览')
  lines.push('')
  if (detail.batches.length === 0) {
    lines.push('- 尚无执行批次。')
  } else {
    lines.push('| 批次 ID | 版本 | 状态 | 启动前校验 | 开始时间 | 结束时间 | 备注 / 退出原因 |')
    lines.push('|---|---|---|---|---|---|---|')
    for (const b of detail.batches) {
      const statusLabel = dictZh[`batch.${b.status}`] ?? b.status
      const note = [
        b.supersedesBatchId ? `接替 ${b.supersedesBatchId}` : null,
        b.preflightDiffs.length > 0 ? `启动前拦截 ${b.preflightDiffs.length} 项差异` : null,
        b.exitReason,
      ].filter(Boolean).join('；') || '—'
      lines.push(`| \`${b.id}\` | v${b.version} | ${statusLabel}（\`${b.status}\`） | \`${b.preflightStatus}\` | ${b.startedAt ?? '—'} | ${b.endedAt ?? '—'} | ${mdCell(note)} |`)
    }
  }
  lines.push('')

  lines.push('## 完整事件时间线（按时间正序）')
  lines.push('')
  if (chronologicalEvents.length === 0) {
    lines.push('- 暂无审计事件记录。')
  } else {
    lines.push('| 时间 | 操作者 | 事件类型 | 关联对象 | 摘要 |')
    lines.push('|---|---|---|---|---|')
    for (const ev of chronologicalEvents) {
      const scopeRef = [
        ev.version !== null ? `v${ev.version}` : null,
        ev.batchId,
        ev.runId,
      ].filter(Boolean).join(' / ') || ev.targetId
      lines.push(`| ${ev.timestamp} | \`${ev.actor}\` | \`${ev.eventType}\` | \`${mdCell(scopeRef)}\` | ${mdCell(ev.summary)} |`)
    }
  }
  lines.push('')

  return lines.join('\n')
}

function renderReadmeMarkdown(
  detail: ExperimentDetailPayload,
  rev: PlanRevision,
  report: ReportDocument,
  consent: ApprovalConsentAudit,
  excluded: readonly ExportExcludedItem[],
  missingMaterials: readonly string[],
): string {
  const lines: string[] = [
    `# ${detail.experiment.id} · ${detail.experiment.title}（离线复核包）`,
    '',
    '本压缩包由 **DSH 实验工作台（dsh-experiment-workbench）** 生成，所有路径均为相对路径，无需安装 DSH 即可独立阅读、核算主指标、回溯审批授权与实验过程，并检查复现前提。',
    '',
    '## 目录导览',
    '',
    '- [report/report.md](report/report.md) — 完整证据报告（问题、规则、实际完成、异常与偏差、主次指标结果、结论与局限、证据链）',
    '- [plan/plan-summary.md](plan/plan-summary.md) — 五章方案审查文档（研究问题、实验概述、先前实验、实验方法、预算与逐项授权、完整运行清单）',
    '- [plan/revision-history.md](plan/revision-history.md) — 来源差异、版本修订历史、审查追问与批准记录',
    '- [process/timeline.md](process/timeline.md) — 实验全过程审计时间线、逐项授权记录与批次总览',
    '- [process/audit.json](process/audit.json) — 实验血缘、父版本差异、审批授权与完整事件流结构化 JSON',
    '- [runs/metrics.csv](runs/metrics.csv) — 可直接用表格/脚本核算的主次指标 CSV（缺失值留空，严禁填零）',
    '- [runs/manifest.json](runs/manifest.json) — 冻结执行清单与运行记录',
    '- [runs/effective-configs.json](runs/effective-configs.json) — 计划参数 vs 程序实测配置核对表',
    '- [environment/reproduction.md](environment/reproduction.md) — 环境、代码版本、外部数据说明与缺失材料清单',
    '- [CHECKSUMS.sha256](CHECKSUMS.sha256) — 包内所有文件的 SHA-256 校验清单',
    '',
    '## 核心结论速览',
    '',
    `- **导出版本**：v${rev.version}${rev.version !== detail.experiment.currentVersion ? `（实验当前最新版本为 v${detail.experiment.currentVersion}）` : ''} ｜ 批次：\`${detail.activeBatch?.id ?? '未执行'}\``,
    `- **原问题**：${report.originalQuestion}`,
    `- **实际可回答的问题**：${report.actualQuestion}`,
    `- **主指标汇总**：\`${report.primaryAggregate.formula}\``,
    `- **按预定规则判断**：${report.primaryAggregate.decisionText}`,
    `- **主要局限**：${rev.plan.limitationsSummary}`,
  ]

  if (detail.experiment.parentExperimentId) {
    const kindLabel = detail.experiment.branchKind === 'reproduce' ? '复现自' : '分支自'
    lines.push(`- **来源实验**：${kindLabel} \`${detail.experiment.parentExperimentId}\` v${detail.experiment.parentVersion ?? '?'}`)
  }
  if (report.approval) {
    const consentCount = consent.authorizationItems?.length ?? consent.confirmedAuthorizations?.length ?? 0
    lines.push(`- **批准与授权**：由 ${report.approval.approvedBy} 于 ${report.approval.approvedAt} 批准（\`${report.approval.id}\`）${consentCount > 0 ? `，已逐项确认 ${consentCount} 项授权` : ''}`)
  }
  lines.push('')

  if (missingMaterials.length > 0) {
    lines.push('## 缺失的复现材料 / 外部资产说明')
    lines.push('')
    for (const m of missingMaterials) lines.push(`- ${m}`)
    lines.push('')
  }

  if (excluded.length > 0) {
    lines.push('## 默认排除项（隐私与体积保护）')
    lines.push('')
    for (const ex of excluded) lines.push(`- \`${ex.target}\`：${ex.reason}`)
    lines.push('')
  }

  return lines.join('\n')
}

function renderReproductionMarkdown(
  detail: ExperimentDetailPayload,
  rev: PlanRevision,
  missingMaterials: readonly string[],
): string {
  const em = rev.plan.executionManifest
  const lines: string[] = [
    `# 环境与复现说明 · ${detail.experiment.id} v${rev.version}`,
    '',
    `- 执行适配器：\`${em.adapter}\``,
    `- 执行入口：\`${em.entrypoint}\``,
    `- 参数模板：\`${em.argsTemplate.join(' ')}\``,
    `- 运行环境：${em.environment.runtime ?? '未注明'}`,
    `- 依赖包：${em.environment.packages ?? '未注明'}`,
    `- 硬件环境：${em.environment.hardware ?? '未注明'}`,
    `- 代码版本：commit=\`${rev.frozenManifest?.gitHead ?? em.codeVersion.commit ?? '未记录'}\`，branch=\`${rev.frozenManifest?.gitBranch ?? em.codeVersion.branch ?? '未记录'}\`，dirty=\`${String(rev.frozenManifest?.gitDirty ?? em.codeVersion.dirty ?? '未知')}\``,
    `- 宿主权限覆盖范围：${detail.hostCoverage.summary}`,
    '',
    '## 输入数据与外部获取说明',
    '',
  ]
  if (em.inputs.length === 0) {
    lines.push('- （未声明外部输入文件）')
  } else {
    for (const inp of em.inputs) {
      lines.push(`- **${inp.label}**：\`${inp.path}\`${inp.sha256 ? `（SHA-256: \`${inp.sha256}\`）` : ''}${inp.externalNote ? ` — ${inp.externalNote}` : ''}`)
    }
  }
  lines.push('')
  lines.push('## 缺失复现材料清单')
  lines.push('')
  if (missingMaterials.length === 0) {
    lines.push('- 无已知缺失材料')
  } else {
    for (const m of missingMaterials) lines.push(`- ${m}`)
  }
  lines.push('')
  return lines.join('\n')
}

function assembleExportEntries(detail: ExperimentDetailPayload): {
  entries: ZipInputEntry[]
  excluded: ExportExcludedItem[]
  missingMaterials: string[]
  suggestedFilename: string
  version: number
} {
  const report = detail.report!
  const rev = resolveExportRevision(detail)
  const em = rev.plan.executionManifest

  const excluded: ExportExcludedItem[] = [
    { target: 'credentials / API keys / tokens', reason: '默认排除凭据与密钥文件' },
    { target: 'private DSH conversation logs', reason: '默认排除私人完整对话记录，仅保留结构化方案与审查字段' },
    { target: 'raw PII / personal participant data', reason: '默认排除原始个人资料，仅保留匿名编号' },
  ]
  const missingMaterials: string[] = []

  if (!rev.frozenManifest?.gitHead && !em.codeVersion.commit) {
    missingMaterials.push('未捕获 Git Commit SHA，独立复现前需手动核对代码快照')
  }
  if (em.adapter === 'plan-only') {
    missingMaterials.push('方案为 plan-only（未接入实际执行器），包内仅包含方案设计、差异、审查记录与复现前提')
  }
  if (!detail.activeBatch) {
    missingMaterials.push('尚无已执行的批次记录，runs/metrics.csv 仅含计划占位行')
  }

  for (const inp of em.inputs) {
    const resolved = path.isAbsolute(inp.path)
      ? inp.path
      : path.resolve(detail.experiment.workspaceRoot ?? process.cwd(), inp.path)
    if (!fs.existsSync(resolved)) {
      missingMaterials.push(`外部输入文件未打包（本地不存在或属外部资产）：${inp.label}（${inp.path}）${inp.externalNote ? `；获取方式：${inp.externalNote}` : ''}`)
    }
  }

  const attachments = Array.isArray(rev.plan.domainSupplement?.attachments)
    ? rev.plan.domainSupplement.attachments
    : []
  for (const att of attachments) {
    if (!att.includeInExport) {
      excluded.push({
        target: att.pathOrUri,
        reason: `领域附件默认不打包（${att.externalAcquisitionNote ?? att.description}）`,
      })
      missingMaterials.push(`未打包领域附件：${att.label}（${att.pathOrUri}）${att.externalAcquisitionNote ? ` — ${att.externalAcquisitionNote}` : ''}`)
    } else if (att.sizeBytes && att.sizeBytes > MAX_ATTACHMENT_BYTES) {
      excluded.push({
        target: att.pathOrUri,
        reason: `体积超过 ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB 离线包上限`,
      })
      missingMaterials.push(`大体积附件已排除：${att.label}（${att.pathOrUri}）`)
    }
  }

  // Scan evidence BEFORE rendering README.md / report.md / reproduction.md so exclusions &
  // missing files are accurately reflected in both Markdown docs and MANIFEST.json.
  const evidenceEntries: ZipInputEntry[] = []
  const evidenceIndex = new Map<string, EvidencePackStatus>()
  const usedEvidenceNames = new Set<string>()
  for (const ev of detail.evidence) {
    if (!ev.path) {
      evidenceIndex.set(ev.id, { relativePath: null, status: 'no_file', reason: ev.missingReason ?? undefined })
      continue
    }
    if (SENSITIVE_NAME_PATTERNS.some(re => re.test(ev.path!))) {
      const reason = '命中凭据/敏感信息过滤规则'
      excluded.push({ target: path.basename(ev.path), reason })
      evidenceIndex.set(ev.id, { relativePath: null, status: 'excluded', reason })
      continue
    }
    if (LARGE_MODEL_EXT_PATTERNS.some(re => re.test(ev.path!))) {
      const reason = '默认排除大体积模型/二进制归档文件'
      excluded.push({ target: path.basename(ev.path), reason })
      evidenceIndex.set(ev.id, { relativePath: null, status: 'excluded', reason })
      continue
    }
    if (!fs.existsSync(ev.path)) {
      const reason = `证据文件在磁盘缺失：${ev.label}（${path.basename(ev.path)}）`
      missingMaterials.push(reason)
      evidenceIndex.set(ev.id, { relativePath: null, status: 'missing', reason: '本地磁盘文件缺失' })
      continue
    }
    const stat = fs.statSync(ev.path)
    if (stat.size > MAX_ATTACHMENT_BYTES) {
      const reason = `文件体积（${stat.size} B）超过离线包上限`
      excluded.push({ target: path.basename(ev.path), reason })
      evidenceIndex.set(ev.id, { relativePath: null, status: 'excluded', reason })
      continue
    }
    let safeName = path.basename(ev.path).replace(/[^A-Za-z0-9._-]/g, '_')
    if (usedEvidenceNames.has(safeName)) {
      safeName = `${ev.id}_${safeName}`
    }
    usedEvidenceNames.add(safeName)
    const relativePath = `evidence/${safeName}`
    evidenceEntries.push({
      relativePath,
      content: fs.readFileSync(ev.path),
    })
    evidenceIndex.set(ev.id, { relativePath, status: 'included' })
  }

  const approvalForRev = report.approval
    ?? detail.approvals.find(a => a.revisionId === rev.id)
    ?? null
  const revConsent = resolveHistoricalConsent(detail, rev.version, approvalForRev)
  const approvalAudits = detail.approvals.map(a => resolveHistoricalConsent(detail, a.version, a))
  const chronologicalEvents = sortEventsChronologically(detail.events)

  const sanitizedExperiment = {
    id: detail.experiment.id,
    project: detail.experiment.project,
    title: detail.experiment.title,
    parentExperimentId: detail.experiment.parentExperimentId,
    parentVersion: detail.experiment.parentVersion,
    branchKind: detail.experiment.branchKind,
    status: detail.experiment.status,
    currentVersion: detail.experiment.currentVersion,
    archivedAt: detail.experiment.archivedAt,
    archivedBy: detail.experiment.archivedBy,
    archiveSummary: detail.experiment.archiveSummary,
    createdAt: detail.experiment.createdAt,
    updatedAt: detail.experiment.updatedAt,
  }

  const auditJson = JSON.stringify({
    experiment: sanitizedExperiment,
    exportedVersion: rev.version,
    parentDiff: detail.parentDiff,
    approvals: approvalAudits.map(audit => {
      const { snapshotPath, ...rest } = audit.approval!
      return {
        ...rest,
        snapshotFilename: snapshotPath ? path.basename(snapshotPath) : null,
        confirmedAuthorizations: audit.confirmedAuthorizations,
        authorizationItems: audit.authorizationItems,
        consentRecordSource: audit.source,
      }
    }),
    batches: detail.batches,
    events: chronologicalEvents,
    hostCoverage: detail.hostCoverage,
    archiveNotes: detail.archiveNotes,
  }, null, 2)

  const baseEntries: ZipInputEntry[] = [
    { relativePath: 'README.md', content: renderReadmeMarkdown(detail, rev, report, revConsent, excluded, missingMaterials) },
    { relativePath: 'plan/plan-summary.md', content: renderPlanSummaryMarkdown(detail, rev, revConsent) },
    { relativePath: `plan/plan-v${rev.version}.json`, content: JSON.stringify(rev, null, 2) },
    { relativePath: 'plan/revision-history.md', content: renderRevisionHistoryMarkdown(detail) },
    { relativePath: 'plan/reviews.json', content: JSON.stringify(detail.reviews, null, 2) },
    { relativePath: 'process/timeline.md', content: renderProcessTimelineMarkdown(detail, chronologicalEvents, approvalAudits) },
    { relativePath: 'process/audit.json', content: auditJson },
    { relativePath: 'report/report.md', content: renderReportMarkdown(detail, rev, report, revConsent, evidenceIndex) },
    { relativePath: 'report/report.json', content: JSON.stringify(report, null, 2) },
    {
      relativePath: 'runs/manifest.json',
      content: JSON.stringify({
        experimentId: detail.experiment.id,
        version: rev.version,
        batch: detail.activeBatch,
        plannedRuns: rev.plannedRuns,
        runs: detail.runs,
        attempts: detail.attempts,
      }, null, 2),
    },
    { relativePath: 'runs/metrics.csv', content: buildMetricsCsv(detail, rev) },
    {
      relativePath: 'runs/effective-configs.json',
      content: JSON.stringify(
        detail.runs.map(r => ({
          runId: r.id,
          runKey: r.runKey,
          groupId: r.groupId,
          seed: r.seed,
          configVerification: r.configVerification,
          plannedParams: r.plannedParams,
          effectiveParams: r.effectiveParams,
          configDiffs: r.configDiffs,
        })),
        null,
        2,
      ),
    },
    { relativePath: 'environment/reproduction.md', content: renderReproductionMarkdown(detail, rev, missingMaterials) },
    ...evidenceEntries,
  ]

  // Compute CHECKSUMS.sha256 & MANIFEST.json covering every file in the ZIP
  const manifestFiles: ExportFileEntry[] = baseEntries.map(entry => {
    const buf = typeof entry.content === 'string' ? Buffer.from(entry.content, 'utf8') : entry.content
    return {
      relativePath: entry.relativePath,
      sizeBytes: buf.length,
      kind: entry.relativePath.split('/')[0] ?? 'root',
      sha256: sha256Buffer(buf),
    }
  })

  const checksumsText = `${manifestFiles.map(f => `${f.sha256}  ${f.relativePath}`).join('\n')}\n`
  const manifestJson = JSON.stringify({
    format: 'dsh-experiment-workbench-offline-export/v1',
    experimentId: detail.experiment.id,
    version: rev.version,
    latestVersion: detail.experiment.currentVersion,
    batchId: detail.activeBatch?.id ?? null,
    approvalId: approvalForRev?.id ?? null,
    confirmedAuthorizationsCount: revConsent.confirmedAuthorizations?.length ?? null,
    parentExperimentId: detail.experiment.parentExperimentId,
    parentVersion: detail.experiment.parentVersion,
    branchKind: detail.experiment.branchKind,
    exportedAt: new Date().toISOString(),
    files: manifestFiles,
    excluded,
    missingMaterials,
  }, null, 2)

  const entries: ZipInputEntry[] = [
    ...baseEntries,
    { relativePath: 'CHECKSUMS.sha256', content: checksumsText },
    { relativePath: 'MANIFEST.json', content: manifestJson },
  ]

  const safeExpId = detail.experiment.id.replace(/[^A-Za-z0-9_-]/g, '_')
  const suggestedFilename = `${safeExpId}-v${rev.version}${detail.activeBatch ? `-${detail.activeBatch.id}` : ''}-offline-bundle.zip`

  return { entries, excluded, missingMaterials, suggestedFilename, version: rev.version }
}

export function previewOfflineExport(detail: ExperimentDetailPayload): ExportPreview {
  const { entries, excluded, missingMaterials, suggestedFilename, version } = assembleExportEntries(detail)
  const files: ExportFileEntry[] = entries.map(entry => {
    const buf = typeof entry.content === 'string' ? Buffer.from(entry.content, 'utf8') : entry.content
    return {
      relativePath: entry.relativePath,
      sizeBytes: buf.length,
      kind: entry.relativePath.split('/')[0] ?? 'root',
      sha256: sha256Buffer(buf),
    }
  })
  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0)

  return {
    experimentId: detail.experiment.id,
    version,
    batchId: detail.activeBatch?.id ?? null,
    suggestedFilename,
    files,
    totalBytes,
    excluded,
    missingMaterials,
  }
}

export function buildOfflineExportZip(detail: ExperimentDetailPayload): {
  filename: string
  buffer: Buffer
  preview: ExportPreview
} {
  const { entries, excluded, missingMaterials, suggestedFilename, version } = assembleExportEntries(detail)
  const buffer = buildZipBuffer(entries)
  const files: ExportFileEntry[] = entries.map(entry => {
    const buf = typeof entry.content === 'string' ? Buffer.from(entry.content, 'utf8') : entry.content
    return {
      relativePath: entry.relativePath,
      sizeBytes: buf.length,
      kind: entry.relativePath.split('/')[0] ?? 'root',
      sha256: sha256Buffer(buf),
    }
  })
  const preview: ExportPreview = {
    experimentId: detail.experiment.id,
    version,
    batchId: detail.activeBatch?.id ?? null,
    suggestedFilename,
    files,
    totalBytes: files.reduce((sum, f) => sum + f.sizeBytes, 0),
    excluded,
    missingMaterials,
  }

  return { filename: suggestedFilename, buffer, preview }
}
