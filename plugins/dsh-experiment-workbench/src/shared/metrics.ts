/**
 * Provenance-linked statistical aggregation & report builder (PRD Section 5 & Path A / T07).
 *
 * Strict methodological guarantees:
 * 1. Missing or failed observations are NEVER filled with zero.
 * 2. Retries (multiple Attempts on one Run) NEVER increase independent sample count.
 * 3. Paired comparisons explicitly preserve reversed pairs (e.g. seed 22: -1 pp) and refuse to
 *    declare a prespecified judgment when complete pairs fall below `minCompletePairs`.
 * 4. Every numeric result emits clickable provenance (`ClaimInputRef[]`, formula, evidence IDs).
 */
import type {
  ApprovalRecord,
  ArchiveNote,
  AttemptRecord,
  Batch,
  ClaimInputRef,
  ClaimRecord,
  EvidenceRecord,
  Experiment,
  GroupSummaryResult,
  PairedRowResult,
  PlanRevision,
  ReportCompletionCounts,
  ReportDocument,
  RunRecord,
  ThresholdComparator,
} from './types.ts'

function extractNumericMetric(run: RunRecord, key: string): number | null {
  if (run.status !== 'succeeded' || !run.metrics) return null
  const val = run.metrics[key]
  if (typeof val === 'number' && Number.isFinite(val)) return val
  return null
}

function roundNum(n: number, digits = 4): number {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

export function formatNumber(n: number | null, digits = 2): string {
  if (n === null || !Number.isFinite(n)) return '缺失'
  const rounded = roundNum(n, digits)
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(digits).replace(/\.?0+$/, '')
}

export function formatSigned(n: number | null, digits = 2): string {
  if (n === null || !Number.isFinite(n)) return '缺失'
  const s = formatNumber(n, digits)
  return n > 0 ? `+${s}` : s
}

function sampleSd(values: readonly number[]): number | null {
  if (values.length < 2) return null
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1)
  return Math.sqrt(variance)
}

function compareThreshold(value: number, comparator: ThresholdComparator, threshold: number): boolean {
  const eps = 1e-9
  switch (comparator) {
    case '>=': return value >= threshold - eps
    case '>': return value > threshold + eps
    case '<=': return value <= threshold + eps
    case '<': return value < threshold - eps
  }
}

export interface BuildReportInput {
  readonly experiment: Experiment
  readonly revision: PlanRevision
  readonly approval: ApprovalRecord | null
  readonly batch: Batch | null
  readonly runs: readonly RunRecord[]
  readonly attempts: readonly AttemptRecord[]
  readonly evidence: readonly EvidenceRecord[]
  readonly manualClaims: readonly ClaimRecord[]
  readonly archiveNotes: readonly ArchiveNote[]
  readonly generatedAt?: string
}

export function buildReportDocument(input: BuildReportInput): ReportDocument {
  const {
    experiment,
    revision,
    approval,
    batch,
    runs,
    attempts,
    evidence,
    manualClaims,
    archiveNotes,
  } = input
  const generatedAt = input.generatedAt ?? new Date().toISOString()
  const plan = revision.plan
  const pm = plan.decisionRules.primaryMetric
  const groups = plan.groupsAndSamples.groups
  const diffUnit = pm.diffUnit ?? pm.unit

  // Index latest attempt & metrics evidence per run for click-to-provenance
  const latestAttemptByRun = new Map<string, AttemptRecord>()
  for (const att of attempts) {
    const prev = latestAttemptByRun.get(att.runId)
    if (!prev || att.attemptNumber >= prev.attemptNumber) {
      latestAttemptByRun.set(att.runId, att)
    }
  }
  const metricsEvidenceByRun = new Map<string, EvidenceRecord>()
  for (const ev of evidence) {
    if (ev.runId && (ev.kind === 'metrics_file' || ev.kind === 'stdout_record')) {
      metricsEvidenceByRun.set(ev.runId, ev)
    }
  }

  // Completion counts (retries NEVER inflate independent sample count!)
  const plannedCount = revision.plannedRuns.length
  const succeededRuns = runs.filter(r => r.status === 'succeeded')
  const failedRuns = runs.filter(r => r.status === 'failed')
  const excludedRuns = runs.filter(r => r.status === 'excluded')
  const stoppedRuns = runs.filter(r => r.status === 'stopped')
  const notRunRuns = runs.filter(r => r.status === 'not_run' || r.status === 'pending')
  const attemptedRunIds = new Set(attempts.map(a => a.runId))
  const extraRetries = Math.max(0, attempts.length - attemptedRunIds.size)

  const completion: ReportCompletionCounts = {
    planned: plannedCount,
    attemptedRuns: attemptedRunIds.size,
    totalAttempts: attempts.length,
    succeeded: succeededRuns.length,
    failed: failedRuns.length,
    excluded: excludedRuns.length,
    notRun: batch ? notRunRuns.length : plannedCount,
    stopped: stoppedRuns.length,
    retryCountNote: extraRetries > 0
      ? `共发生 ${extraRetries} 次重试（总尝试 ${attempts.length} 次，覆盖 ${attemptedRunIds.size} 个实验单位）；重试计入预算，不增加独立样本数。`
      : `总尝试 ${attempts.length} 次，无重复重试；独立样本数严格按实验单位计数。`,
  }

  // Per-group summary
  const groupSummaries: GroupSummaryResult[] = groups.map(group => {
    const groupRuns = runs.filter(r => r.groupId === group.id)
    const plannedInGroup = revision.plannedRuns.filter(r => r.groupId === group.id).length
    const numericValues: number[] = []
    let missingCount = 0

    for (const run of groupRuns) {
      const val = extractNumericMetric(run, pm.key)
      if (val !== null) {
        numericValues.push(val)
      } else {
        missingCount += 1
      }
    }
    if (groupRuns.length < plannedInGroup) {
      missingCount += plannedInGroup - groupRuns.length
    }

    const mean = numericValues.length > 0
      ? roundNum(numericValues.reduce((a, b) => a + b, 0) / numericValues.length)
      : null
    const sd = sampleSd(numericValues)

    return {
      groupId: group.id,
      groupName: group.name,
      plannedCount: plannedInGroup,
      succeededCount: groupRuns.filter(r => r.status === 'succeeded').length,
      failedCount: groupRuns.filter(r => r.status === 'failed').length,
      excludedCount: groupRuns.filter(r => r.status === 'excluded').length,
      notRunCount: groupRuns.filter(r => r.status === 'not_run' || r.status === 'pending').length + Math.max(0, plannedInGroup - groupRuns.length),
      numericValues,
      missingCount,
      mean,
      sd: sd !== null ? roundNum(sd) : null,
      min: numericValues.length > 0 ? Math.min(...numericValues) : null,
      max: numericValues.length > 0 ? Math.max(...numericValues) : null,
    }
  })

  // Paired comparison (if paired_mean_diff or >= 2 groups with pairing)
  const baselineGroupId = pm.baselineGroupId ?? groups[0]?.id ?? 'A'
  const treatmentGroupId = pm.treatmentGroupId ?? groups[1]?.id ?? groups[0]?.id ?? 'B'
  const isPaired =
    pm.aggregationFormula === 'paired_mean_diff'
    || plan.groupsAndSamples.allocationMethod === 'paired_by_seed'
    || plan.groupsAndSamples.allocationMethod === 'paired_by_unit'

  const pairedRows: PairedRowResult[] = []
  const unitKeys: Array<{ pairKey: string; seed: string | number | null }> = []
  const seenUnits = new Set<string>()
  for (const pr of revision.plannedRuns) {
    if (!seenUnits.has(pr.unitId)) {
      seenUnits.add(pr.unitId)
      unitKeys.push({ pairKey: pr.unitId, seed: pr.seed })
    }
  }

  if (isPaired && groups.length >= 2) {
    for (const { pairKey, seed } of unitKeys) {
      const baseRun = runs.find(r => r.groupId === baselineGroupId && r.unitId === pairKey)
      const treatRun = runs.find(r => r.groupId === treatmentGroupId && r.unitId === pairKey)

      const baseVal = baseRun ? extractNumericMetric(baseRun, pm.key) : null
      const treatVal = treatRun ? extractNumericMetric(treatRun, pm.key) : null

      const complete = baseVal !== null && treatVal !== null
      const diff = complete ? roundNum(treatVal - baseVal) : null
      const reversed =
        diff !== null
        && (
          (pm.direction === 'higher_is_better' && diff < 0)
          || (pm.direction === 'lower_is_better' && diff > 0)
        )

      let note: string | null = null
      if (!complete) {
        const missingParts: string[] = []
        if (baseVal === null) missingParts.push(`${baselineGroupId} 组缺失`)
        if (treatVal === null) missingParts.push(`${treatmentGroupId} 组缺失`)
        note = `${missingParts.join('、')}（未填零，不计入完整配对）`
      } else if (reversed) {
        note = `反向结果（${treatmentGroupId} − ${baselineGroupId} = ${formatSigned(diff)} ${diffUnit}）`
      }

      pairedRows.push({
        pairKey,
        seed,
        baselineRunId: baseRun?.id ?? null,
        baselineAttemptId: baseRun ? (latestAttemptByRun.get(baseRun.id)?.id ?? null) : null,
        baselineEvidenceId: baseRun ? (metricsEvidenceByRun.get(baseRun.id)?.id ?? null) : null,
        baselineValue: baseVal,
        baselineStatus: baseRun?.status ?? 'missing',
        treatmentRunId: treatRun?.id ?? null,
        treatmentAttemptId: treatRun ? (latestAttemptByRun.get(treatRun.id)?.id ?? null) : null,
        treatmentEvidenceId: treatRun ? (metricsEvidenceByRun.get(treatRun.id)?.id ?? null) : null,
        treatmentValue: treatVal,
        treatmentStatus: treatRun?.status ?? 'missing',
        diff,
        complete,
        reversed,
        note,
      })
    }
  }

  const completePairs = pairedRows.filter(r => r.complete && r.diff !== null)
  const reversedPairKeys = completePairs.filter(r => r.reversed).map(r => r.pairKey)
  const expectedPairsCount = isPaired ? unitKeys.length : 0
  const minCompletePairs = pm.minCompletePairs ?? expectedPairsCount

  // Compute primary aggregate & decision outcome
  let aggFormula = ''
  let aggValue: number | null = null
  let uncertaintyText = ''
  let decisionOutcome: ReportDocument['primaryAggregate']['decisionOutcome'] = 'not_evaluated'
  let decisionText = ''
  const caveats: string[] = []
  const claimInputs: ClaimInputRef[] = []
  const claimEvidenceIds = new Set<string>()
  const missingGaps: string[] = []

  if (!batch) {
    aggFormula = '尚未执行批次（仅方案预览）'
    uncertaintyText = '未执行，无观测值'
    decisionOutcome = 'not_evaluated'
    decisionText = '尚未执行实验，暂无判定结论。'
  } else if (isPaired && groups.length >= 2) {
    for (const row of pairedRows) {
      const seedLabel = row.seed !== null ? `种子 ${row.seed}` : row.pairKey
      if (row.baselineEvidenceId) claimEvidenceIds.add(row.baselineEvidenceId)
      if (row.treatmentEvidenceId) claimEvidenceIds.add(row.treatmentEvidenceId)

      claimInputs.push({
        label: `${baselineGroupId} 组 · ${seedLabel}`,
        value: row.baselineValue,
        unit: pm.unit,
        groupId: baselineGroupId,
        seed: row.seed,
        runId: row.baselineRunId,
        attemptId: row.baselineAttemptId,
        evidenceId: row.baselineEvidenceId,
        missing: row.baselineValue === null,
      })
      claimInputs.push({
        label: `${treatmentGroupId} 组 · ${seedLabel}`,
        value: row.treatmentValue,
        unit: pm.unit,
        groupId: treatmentGroupId,
        seed: row.seed,
        runId: row.treatmentRunId,
        attemptId: row.treatmentAttemptId,
        evidenceId: row.treatmentEvidenceId,
        missing: row.treatmentValue === null,
      })
      if (!row.complete) {
        missingGaps.push(`${seedLabel} 配对不完整：${row.note ?? '缺少运行记录'}`)
      }
    }

    if (completePairs.length > 0) {
      const diffs = completePairs.map(r => r.diff as number)
      const sum = diffs.reduce((a, b) => a + b, 0)
      aggValue = roundNum(sum / diffs.length)
      const expr = diffs.map(d => (d < 0 ? `(${formatNumber(d)})` : formatNumber(d))).join(' + ')
      aggFormula = `(${expr}) / ${diffs.length} = ${formatSigned(aggValue)} ${diffUnit}`

      const sd = sampleSd(diffs)
      const minD = Math.min(...diffs)
      const maxD = Math.max(...diffs)
      uncertaintyText = sd !== null
        ? `配对差范围 [${formatSigned(minD)}, ${formatSigned(maxD)}] ${diffUnit}，样本标准差 SD = ${formatNumber(sd)} ${diffUnit}（n = ${diffs.length} 对，小样本仅供按预定规则初筛）`
        : `n = ${diffs.length} 对，样本量不足以估计方差`
    } else {
      aggFormula = `完整配对 0 / ${expectedPairsCount}，无法计算配对均值`
      uncertaintyText = '无完整配对观测'
    }

    if (completePairs.length < minCompletePairs) {
      decisionOutcome = 'inconclusive'
      decisionText = `仅 ${completePairs.length}/${minCompletePairs} 对完整（缺少完整配对），按预定规则暂不可作出判定：${plan.decisionRules.actionIfIncomplete}`
      caveats.push(`缺失值未填零；完整配对数 ${completePairs.length} 低于门槛 ${minCompletePairs}。`)
    } else if (aggValue !== null && pm.threshold !== undefined && pm.thresholdComparator) {
      const met = compareThreshold(aggValue, pm.thresholdComparator, pm.threshold)
      decisionOutcome = met ? 'met' : 'not_met'
      if (met) {
        decisionText = `已完成 ${completePairs.length}/${minCompletePairs} 对，平均配对差 ${formatSigned(aggValue)} ${diffUnit}（满足 ${pm.thresholdComparator} ${pm.threshold} ${diffUnit} 门槛）：${plan.decisionRules.actionIfMet}`
      } else {
        decisionText = `已完成 ${completePairs.length}/${minCompletePairs} 对，平均配对差 ${formatSigned(aggValue)} ${diffUnit}（未满足 ${pm.thresholdComparator} ${pm.threshold} ${diffUnit} 门槛）：${plan.decisionRules.actionIfNotMet}`
      }
    } else {
      decisionOutcome = 'not_evaluated'
      decisionText = `已完成 ${completePairs.length} 对，平均配对差 ${formatSigned(aggValue)} ${diffUnit}（未设置自动数值门槛，按探索性规则人工评审）。`
    }

    if (reversedPairKeys.length > 0) {
      const revLabels = pairedRows
        .filter(r => r.reversed)
        .map(r => `${r.seed !== null ? `种子 ${r.seed}` : r.pairKey}（${formatSigned(r.diff)} ${diffUnit}）`)
        .join('、')
      caveats.push(`保留反向结果：${revLabels}。样本存在方向不一致，不得据此宣称处理普遍有效。`)
    }
  } else {
    // Non-paired group mean diff
    const baseSummary = groupSummaries.find(g => g.groupId === baselineGroupId)
    const treatSummary = groupSummaries.find(g => g.groupId === treatmentGroupId)
    for (const run of runs) {
      const val = extractNumericMetric(run, pm.key)
      const ev = metricsEvidenceByRun.get(run.id)
      if (ev) claimEvidenceIds.add(ev.id)
      claimInputs.push({
        label: `${run.groupName} · ${run.unitId}`,
        value: val,
        unit: pm.unit,
        groupId: run.groupId,
        seed: run.seed,
        runId: run.id,
        attemptId: latestAttemptByRun.get(run.id)?.id ?? null,
        evidenceId: ev?.id ?? null,
        missing: val === null,
      })
      if (val === null) {
        missingGaps.push(`${run.runKey} 缺少主指标 ${pm.name}（状态：${run.status}）`)
      }
    }

    const minPerGroup = pm.minCompleteRunsPerGroup ?? 1
    const baseOk = baseSummary && baseSummary.numericValues.length >= minPerGroup && baseSummary.mean !== null
    const treatOk = treatSummary && treatSummary.numericValues.length >= minPerGroup && treatSummary.mean !== null
    if (baseOk && treatOk) {
      aggValue = roundNum((treatSummary.mean as number) - (baseSummary.mean as number))
      aggFormula = `${formatNumber(treatSummary.mean)} − ${formatNumber(baseSummary.mean)} = ${formatSigned(aggValue)} ${diffUnit}`
      uncertaintyText = `${baselineGroupId}: n=${baseSummary.numericValues.length} (SD=${formatNumber(baseSummary.sd)}); ${treatmentGroupId}: n=${treatSummary.numericValues.length} (SD=${formatNumber(treatSummary.sd)})`
      if (pm.threshold !== undefined && pm.thresholdComparator) {
        const met = compareThreshold(aggValue, pm.thresholdComparator, pm.threshold)
        decisionOutcome = met ? 'met' : 'not_met'
        decisionText = met ? plan.decisionRules.actionIfMet : plan.decisionRules.actionIfNotMet
      }
    } else {
      aggFormula = '有效组样本不足，无法计算组间差'
      uncertaintyText = '存在缺失或未完成组'
      decisionOutcome = 'inconclusive'
      decisionText = `有效样本不足（每组至少需 ${minPerGroup} 个有效值）：${plan.decisionRules.actionIfIncomplete}`
    }
  }

  // Always carry scope narrowing caveat if originalQuestion !== actualQuestion
  if (plan.originalQuestion.trim() !== plan.actualQuestion.trim()) {
    caveats.push(`问题范围提示：本实验回答的是「${plan.actualQuestion}」，不能直接回答原问题「${plan.originalQuestion}」。`)
  }
  for (const lim of Array.isArray(plan.design?.limitations) ? plan.design.limitations : []) {
    if (!caveats.includes(lim)) caveats.push(lim)
  }

  // Check if any run has unverified in-program config
  const unverifiedRuns = runs.filter(r => r.status === 'succeeded' && r.configVerification === 'unverified_in_program')
  if (unverifiedRuns.length > 0) {
    caveats.push(`有 ${unverifiedRuns.length} 次运行仅掌握启动参数，程序内未回报实际生效配置（标为“程序内未核实”）。`)
  }
  const mismatchRuns = runs.filter(r => r.configVerification === 'mismatch')
  if (mismatchRuns.length > 0) {
    caveats.push(`警告：有 ${mismatchRuns.length} 次运行的程序实测配置与批准快照存在差异，需人工复核。`)
  }

  // Auto-generated Claims strictly separated by ClaimType (PRD Section 5.4)
  const autoClaims: ClaimRecord[] = []
  if (batch) {
    autoClaims.push({
      id: `claim-obs-primary-${batch.id}`,
      experimentId: experiment.id,
      batchId: batch.id,
      claimType: 'observed_fact',
      title: `主指标汇总：${pm.name}`,
      text: isPaired
        ? `在 ${expectedPairsCount} 对计划配对中完成 ${completePairs.length} 对，平均配对差（${treatmentGroupId} − ${baselineGroupId}）为 ${formatSigned(aggValue)} ${diffUnit}。${reversedPairKeys.length > 0 ? `其中 ${reversedPairKeys.length} 对呈现反向结果。` : ''}`
        : `主指标组间均值差（${treatmentGroupId} − ${baselineGroupId}）为 ${formatSigned(aggValue)} ${diffUnit}。`,
      formula: aggFormula,
      numericValue: aggValue,
      unit: diffUnit,
      inputs: claimInputs,
      evidenceIds: [...claimEvidenceIds],
      missingGaps,
      createdBy: 'system',
      createdAt: generatedAt,
    })

    // Per-pair clickable observed facts
    for (const row of pairedRows) {
      const seedLabel = row.seed !== null ? `种子 ${row.seed}` : row.pairKey
      const evIds = [row.baselineEvidenceId, row.treatmentEvidenceId].filter((x): x is string => Boolean(x))
      autoClaims.push({
        id: `claim-obs-pair-${batch.id}-${row.pairKey}`,
        experimentId: experiment.id,
        batchId: batch.id,
        claimType: 'observed_fact',
        title: `配对观测 · ${seedLabel}`,
        text: row.complete
          ? `${baselineGroupId} = ${formatNumber(row.baselineValue)}${pm.unit}，${treatmentGroupId} = ${formatNumber(row.treatmentValue)}${pm.unit}，差值 ${formatSigned(row.diff)} ${diffUnit}${row.reversed ? '（反向结果）' : ''}。`
          : `${seedLabel} 配对不完整：${row.note ?? '缺失观测'}。`,
        formula: row.complete
          ? `${formatNumber(row.treatmentValue)} − ${formatNumber(row.baselineValue)} = ${formatSigned(row.diff)} ${diffUnit}`
          : '缺失值未填零，不计算差值',
        numericValue: row.diff,
        unit: diffUnit,
        inputs: [
          {
            label: `${baselineGroupId} 组 · ${seedLabel}`,
            value: row.baselineValue,
            unit: pm.unit,
            groupId: baselineGroupId,
            seed: row.seed,
            runId: row.baselineRunId,
            attemptId: row.baselineAttemptId,
            evidenceId: row.baselineEvidenceId,
            missing: row.baselineValue === null,
          },
          {
            label: `${treatmentGroupId} 组 · ${seedLabel}`,
            value: row.treatmentValue,
            unit: pm.unit,
            groupId: treatmentGroupId,
            seed: row.seed,
            runId: row.treatmentRunId,
            attemptId: row.treatmentAttemptId,
            evidenceId: row.treatmentEvidenceId,
            missing: row.treatmentValue === null,
          },
        ],
        evidenceIds: evIds,
        missingGaps: row.complete ? [] : [row.note ?? '缺少配对记录'],
        createdBy: 'system',
        createdAt: generatedAt,
      })
    }

    autoClaims.push({
      id: `claim-decision-primary-${batch.id}`,
      experimentId: experiment.id,
      batchId: batch.id,
      claimType: 'prespecified_decision',
      title: '按预定判断规则得出的结论',
      text: decisionText,
      formula: pm.threshold !== undefined && pm.thresholdComparator
        ? `规则：完整配对 >= ${minCompletePairs} 且均值 ${pm.thresholdComparator} ${pm.threshold} ${diffUnit}；实测：${completePairs.length}/${minCompletePairs} 对，均值 ${formatSigned(aggValue)} ${diffUnit}`
        : aggFormula,
      numericValue: aggValue,
      unit: diffUnit,
      inputs: claimInputs,
      evidenceIds: [...claimEvidenceIds],
      missingGaps,
      createdBy: 'system',
      createdAt: generatedAt,
    })
  }

  // Secondary metrics summary table
  const secondaryMetricsTable = plan.decisionRules.secondaryMetrics.map(sm => {
    const byGroup: Record<string, { readonly mean: number | null; readonly n: number; readonly missing: number }> = {}
    for (const group of groups) {
      const groupRuns = runs.filter(r => r.groupId === group.id)
      const vals: number[] = []
      let miss = 0
      for (const r of groupRuns) {
        const v = extractNumericMetric(r, sm.key)
        if (v !== null) vals.push(v)
        else miss += 1
      }
      byGroup[group.id] = {
        mean: vals.length > 0 ? roundNum(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
        n: vals.length,
        missing: miss,
      }
    }
    return {
      metricKey: sm.key,
      metricName: sm.name,
      unit: sm.unit,
      byGroup,
    }
  })

  // Competing explanations & next discriminating experiment
  const hypotheses = Array.isArray(plan.design?.hypotheses) ? plan.design.hypotheses : []
  const competingExplanations = hypotheses
    .filter(h => h.competing)
    .map(h => `${h.statement}（预测：${h.prediction}）`)

  const nextDiscriminatingExperiment = competingExplanations.length > 0
    ? `下一步建议：针对竞争解释设计独立分支（例如固定额外变量或补充对照组，或扩大种子数），避免在同批数据上做事后覆盖。`
    : '下一步建议：如满足预定门槛，基于当前归档方案「分支」扩大样本规模或补充对照维度。'

  // Reproduction prerequisites
  const reproductionPrerequisites: string[] = []
  if (plan.executionManifest.adapter === 'plan-only') {
    reproductionPrerequisites.push('当前方案为仅规划模式（plan-only），执行前需先确认目标环境与引擎接口可用。')
  }
  if (plan.executionManifest.codeVersion.commit) {
    reproductionPrerequisites.push(`代码版本：${plan.executionManifest.codeVersion.commit}${plan.executionManifest.codeVersion.dirty ? '（存在未提交改动）' : ''}`)
  } else {
    reproductionPrerequisites.push('未记录 Git Commit，复现前需手动核对代码版本与入口脚本。')
  }
  for (const inp of plan.executionManifest.inputs) {
    reproductionPrerequisites.push(
      `输入数据：${inp.label}（${inp.path}${inp.sha256 ? `，SHA-256: ${inp.sha256.slice(0, 12)}…` : '，未哈希'}${inp.externalNote ? `；获取说明：${inp.externalNote}` : ''}）`,
    )
  }
  for (const att of plan.domainSupplement.attachments) {
    reproductionPrerequisites.push(
      `领域附件：${att.label}（${att.pathOrUri}${att.sha256 ? `，SHA-256: ${att.sha256.slice(0, 12)}…` : ''}${att.externalAcquisitionNote ? `；获取说明：${att.externalAcquisitionNote}` : ''}）`,
    )
  }

  return {
    experimentId: experiment.id,
    experimentTitle: experiment.title,
    project: experiment.project,
    version: revision.version,
    batchId: batch?.id ?? null,
    batchStatus: batch?.status ?? 'not_executed',
    approval,
    generatedAt,
    originalQuestion: plan.originalQuestion,
    actualQuestion: plan.actualQuestion,
    scopeAlignment: plan.scopeAlignment,
    decisionRules: plan.decisionRules,
    completion,
    groupSummaries,
    pairedRows,
    completePairsCount: completePairs.length,
    expectedPairsCount,
    primaryAggregate: {
      formula: aggFormula,
      value: aggValue,
      unit: diffUnit,
      uncertaintyText,
      decisionOutcome,
      decisionText,
      reversedPairKeys,
      caveats,
    },
    secondaryMetricsTable,
    claims: [...autoClaims, ...manualClaims],
    competingExplanations,
    nextDiscriminatingExperiment,
    evidence: [...evidence],
    reproductionPrerequisites,
    domainKeyFields: plan.domainSupplement.fields.filter(f => f.keyInDiffAndReport),
    archiveNotes: [...archiveNotes],
  }
}
