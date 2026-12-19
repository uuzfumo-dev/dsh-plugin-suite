/**
 * Pure domain utilities shared by Host and Web Client:
 * - Canonical deterministic JSON serialization
 * - Run manifest expansion (`expandPlannedRuns`)
 * - Approval gate & hard-limit enforceability checks (`evaluateApprovalGate`)
 * - Structured plan diffing (`diffRevisions`) including run count, budget, scope, and key domain fields
 */
import type {
  ApprovalGateStatus,
  ExecutionAdapterKind,
  ExperimentPlan,
  FieldDiffEntry,
  JsonValue,
  PlannedRunSpec,
  PlanRevision,
  ReviewThread,
  RevisionDiffSummary,
} from './types.ts'

export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null'
    return Object.is(value, -0) ? '0' : JSON.stringify(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>)
      .filter(k => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
    const entries = keys.map(k => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(String(value))
}

export function toLosslessJson(value: unknown): JsonValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) {
    return value.map(item => toLosslessJson(item))
  }
  if (typeof value === 'object') {
    const out: Record<string, JsonValue> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue
      out[k] = toLosslessJson(v)
    }
    return out
  }
  return String(value)
}

/**
 * Expand `groupsAndSamples` into the concrete per-run manifest list.
 * Respects explicit `plannedRuns` if provided and non-empty; otherwise expands deterministically
 * by pairing seeds/replicates across groups.
 */
export function expandPlannedRuns(plan: ExperimentPlan): PlannedRunSpec[] {
  const gs = plan.groupsAndSamples
  if (Array.isArray(gs.plannedRuns) && gs.plannedRuns.length > 0) {
    return gs.plannedRuns.map((run, idx) => ({
      ...run,
      runIndex: idx + 1,
    }))
  }

  const seeds: (string | number | null)[] =
    gs.seeds.length > 0
      ? [...gs.seeds]
      : Array.from({ length: Math.max(1, gs.replicatesPerGroup) }, (_, i) => i + 1)

  const runs: PlannedRunSpec[] = []
  let runIndex = 0

  // Interleave by seed/replicate for paired designs so pair 1 completes before pair 2 starts
  const isPaired = gs.allocationMethod === 'paired_by_seed' || gs.allocationMethod === 'paired_by_unit'
  if (isPaired) {
    for (let sIdx = 0; sIdx < seeds.length; sIdx++) {
      const seed = seeds[sIdx] ?? null
      for (const group of gs.groups) {
        runIndex += 1
        const unitId = seed !== null ? `seed-${seed}` : `rep-${sIdx + 1}`
        const runKey = `${group.id}_${unitId}`
        const params: Record<string, JsonValue> = {
          ...group.heldConstant,
          ...group.changedVariables,
          group: group.id,
          ...(seed !== null ? { seed } : {}),
        }
        runs.push({
          runIndex,
          runKey,
          groupId: group.id,
          groupName: group.name,
          unitId,
          seed,
          params,
          purpose: `执行 ${group.name}（${unitId}）：${group.description}`,
          expectedOutputFile: `${runKey}.metrics.json`,
        })
      }
    }
  } else {
    for (const group of gs.groups) {
      for (let sIdx = 0; sIdx < seeds.length; sIdx++) {
        const seed = seeds[sIdx] ?? null
        runIndex += 1
        const unitId = seed !== null ? `seed-${seed}` : `rep-${sIdx + 1}`
        const runKey = `${group.id}_${unitId}`
        const params: Record<string, JsonValue> = {
          ...group.heldConstant,
          ...group.changedVariables,
          group: group.id,
          ...(seed !== null ? { seed } : {}),
        }
        runs.push({
          runIndex,
          runKey,
          groupId: group.id,
          groupName: group.name,
          unitId,
          seed,
          params,
          purpose: `执行 ${group.name}（${unitId}）：${group.description}`,
          expectedOutputFile: `${runKey}.metrics.json`,
        })
      }
    }
  }

  return runs
}

/**
 * Determine which hard limits cannot be enforced by a given local adapter (PRD Section 3.4).
 */
export function checkUnenforceableHardLimits(plan: ExperimentPlan): string[] {
  const issues: string[] = []
  const adapter: ExecutionAdapterKind = plan.executionManifest.adapter
  const budget = plan.budgetAndAuthorization

  // Local process adapter cannot guarantee kernel-level network blocking on its own without an external sandbox.
  if (
    !budget.networkAccess.allowed
    && budget.networkAccess.requiredEnforced === true
    && adapter === 'local-process'
  ) {
    issues.push('网络隔离标记为硬约束（requiredEnforced），但首版 local-process 执行器无法提供内核级断网强制隔离')
  }

  if (budget.maxRuns.requiredEnforced === true && budget.maxRuns.enforcement !== 'enforced') {
    issues.push(`最大运行次数上限仅声明为「${budget.maxRuns.enforcement}」，未设为可强制执行`)
  }
  if (budget.batchTimeoutSeconds.requiredEnforced === true && budget.batchTimeoutSeconds.enforcement !== 'enforced') {
    issues.push(`批次超时上限仅声明为「${budget.batchTimeoutSeconds.enforcement}」，未设为可强制执行`)
  }
  if (budget.runTimeoutSeconds.requiredEnforced === true && budget.runTimeoutSeconds.enforcement !== 'enforced') {
    issues.push(`单次运行超时上限仅声明为「${budget.runTimeoutSeconds.enforcement}」，未设为可强制执行`)
  }

  const runs = expandPlannedRuns(plan)
  if (runs.length > budget.maxRuns.value) {
    issues.push(`展开后的运行清单共 ${runs.length} 次，超出最大运行次数上限 ${budget.maxRuns.value} 次`)
  }

  return issues
}

/**
 * Validate structural design completeness (PRD Section 3.4).
 */
export function validatePlanCompleteness(plan: ExperimentPlan): string[] {
  const issues: string[] = []
  if (!plan.originalQuestion.trim()) issues.push('缺少原问题（originalQuestion）')
  if (!plan.actualQuestion.trim()) issues.push('缺少实际可回答的问题（actualQuestion）')
  if (plan.groupsAndSamples.groups.length === 0) issues.push('至少需要定义一个实验分组')

  if (plan.design.studyType === 'exploratory') {
    if (!plan.design.exploratoryObservationGoal?.trim() && !plan.decisionRuleSummary.trim()) {
      issues.push('探索性实验必须说明想观察什么以及如何决定后续行动')
    }
  } else if (plan.design.studyType === 'confirmatory') {
    if (!plan.design.confirmatoryAnalysisPlan?.trim()) {
      issues.push('验证性实验必须预先说明分析方法与不确定性处理')
    }
  }

  if (!plan.decisionRules.primaryMetric.name.trim() || !plan.decisionRules.primaryMetric.key.trim()) {
    issues.push('缺少主指标定义（名称与键名）')
  }
  if (!plan.decisionRules.primaryMetric.missingRule.trim()) {
    issues.push('缺少主指标的缺失值处理规则')
  }

  return issues
}

/**
 * Detect whether originalQuestion and actualQuestion diverge and remain unresolved (PRD Section 3.2).
 */
export function isScopeMismatchUnresolved(plan: ExperimentPlan): boolean {
  const sameText = plan.originalQuestion.trim() === plan.actualQuestion.trim()
  const aligned = plan.scopeAlignment.aligned && sameText
  if (aligned) return false
  return plan.scopeAlignment.resolution === 'unresolved'
}

/**
 * Compute full approval & launch gate status for a revision (PRD Sections 3.2, 3.3, 3.4, 4.1 & T02).
 */
export function evaluateApprovalGate(params: {
  readonly revision: PlanRevision
  readonly currentVersion: number
  readonly reviews: readonly ReviewThread[]
  readonly expectedContentDigest?: string
  readonly experimentStatus?: string
}): ApprovalGateStatus {
  const { revision, currentVersion, reviews, expectedContentDigest, experimentStatus } = params
  const reasons: string[] = []

  const staleVersion =
    revision.version !== currentVersion
    || (expectedContentDigest !== undefined && expectedContentDigest !== revision.contentDigest)

  if (staleVersion) {
    reasons.push(`页面展示的是旧版本（v${revision.version}，当前最新为 v${currentVersion}）或内容摘要已过期，请刷新后重审`)
  }

  if (experimentStatus === 'archived') {
    reasons.push('实验已归档（只读），不可批准执行；请先选择「复现」或「分支」创建新草案')
  } else if (experimentStatus === 'abandoned') {
    reasons.push('实验已放弃，不可批准执行')
  }

  if (revision.status !== 'in_review') {
    const labelMap: Record<string, string> = {
      draft: '草案尚未提交审查（状态：草案）',
      changes_requested: '方案已退回要求修改，需提交新版本后再审查批准',
      approved: '该版本已批准并冻结',
      withdrawn: '该版本已撤回',
      superseded: '该版本已被新版本替代',
    }
    reasons.push(labelMap[revision.status] ?? `当前版本状态（${revision.status}）不可批准`)
  }

  const unresolvedBlockers = reviews.filter(
    r => r.version === revision.version && r.blocking && !r.resolved,
  )
  if (unresolvedBlockers.length > 0) {
    reasons.push(`仍有 ${unresolvedBlockers.length} 项“批准前必须解决”的阻塞问题未由研究者解除`)
  }

  const scopeMismatchUnresolved = isScopeMismatchUnresolved(revision.plan)
  if (scopeMismatchUnresolved) {
    reasons.push('原问题与当前实验可回答的问题存在差异，请先选择「接受缩小后的问题」或「补充对照组」')
  }

  const completenessIssues = validatePlanCompleteness(revision.plan)
  for (const issue of completenessIssues) reasons.push(issue)

  const unenforceableHardLimits = checkUnenforceableHardLimits(revision.plan)
  for (const issue of unenforceableHardLimits) reasons.push(issue)

  const canApprove = reasons.length === 0
  const canExecute = canApprove && revision.plan.executionManifest.adapter !== 'plan-only' && revision.plannedRuns.length > 0

  return {
    canApprove,
    canExecute,
    reasons,
    unresolvedBlockers,
    scopeMismatchUnresolved,
    unenforceableHardLimits,
    staleVersion,
  }
}

/**
 * Compute structured revision diff between two PlanRevisions (PRD Sections 3.3, 3.4, T03, T08).
 */
export function diffRevisions(
  fromRev: PlanRevision,
  toRev: PlanRevision,
  oldVersionCommentsCount = 0,
): RevisionDiffSummary {
  const diffs: FieldDiffEntry[] = []

  const compareField = (
    fieldPath: string,
    fieldLabel: string,
    category: FieldDiffEntry['category'],
    oldVal: unknown,
    newVal: unknown,
  ) => {
    if (canonicalJson(oldVal) !== canonicalJson(newVal)) {
      diffs.push({
        fieldPath,
        fieldLabel,
        category,
        oldValue: toLosslessJson(oldVal),
        newValue: toLosslessJson(newVal),
      })
    }
  }

  const a = fromRev.plan
  const b = toRev.plan

  compareField('originalQuestion', '原问题', 'question', a.originalQuestion, b.originalQuestion)
  compareField('actualQuestion', '实际可回答的问题', 'question', a.actualQuestion, b.actualQuestion)
  compareField('scopeAlignment.resolution', '问题范围对齐决议', 'question', a.scopeAlignment.resolution, b.scopeAlignment.resolution)
  compareField('comparisonSummary', '实验方法概述', 'question', a.comparisonSummary, b.comparisonSummary)
  compareField('rationale', '方法选择依据', 'question', a.rationale, b.rationale)
  compareField('decisionRuleSummary', '结果判定标准', 'rules', a.decisionRuleSummary, b.decisionRuleSummary)
  compareField('limitationsSummary', '设计局限与结论边界', 'design', a.limitationsSummary, b.limitationsSummary)
  compareField('costSummary', '预算概述', 'budget', a.costSummary, b.costSummary)

  compareField('design.studyType', '研究类型（探索/验证）', 'design', a.design.studyType, b.design.studyType)
  compareField('design.purpose', '实验目的', 'design', a.design.purpose, b.design.purpose)
  compareField('design.expectedResults', '预期结果', 'design', a.design.expectedResults, b.design.expectedResults)
  compareField('design.failureConditions', '失败条件', 'design', a.design.failureConditions, b.design.failureConditions)
  compareField('design.previousExperiments', '先前实验概述', 'design', a.design.previousExperiments, b.design.previousExperiments)
  compareField('design.steps', '实验步骤', 'design', a.design.steps, b.design.steps)
  compareField('design.exploratoryObservationGoal', '探索性观察目标', 'design', a.design.exploratoryObservationGoal, b.design.exploratoryObservationGoal)
  compareField('design.confirmatoryAnalysisPlan', '验证性分析计划', 'design', a.design.confirmatoryAnalysisPlan, b.design.confirmatoryAnalysisPlan)
  compareField('design.hypotheses', '假设与竞争解释', 'design', a.design.hypotheses, b.design.hypotheses)
  compareField('design.limitations', '设计局限', 'design', a.design.limitations, b.design.limitations)

  compareField('groupsAndSamples.groups', '实验分组与变量设定', 'groups', a.groupsAndSamples.groups, b.groupsAndSamples.groups)
  compareField('groupsAndSamples.sampleSource', '样本来源', 'groups', a.groupsAndSamples.sampleSource, b.groupsAndSamples.sampleSource)
  compareField('groupsAndSamples.replicatesPerGroup', '每组重复数', 'groups', a.groupsAndSamples.replicatesPerGroup, b.groupsAndSamples.replicatesPerGroup)
  compareField('groupsAndSamples.seeds', '随机种子 / 分配清单', 'groups', a.groupsAndSamples.seeds, b.groupsAndSamples.seeds)
  compareField('groupsAndSamples.allocationMethod', '分配方式', 'groups', a.groupsAndSamples.allocationMethod, b.groupsAndSamples.allocationMethod)
  compareField('groupsAndSamples.allocationNote', '分组依据', 'groups', a.groupsAndSamples.allocationNote, b.groupsAndSamples.allocationNote)
  compareField('plannedRuns.length', '总运行次数', 'groups', fromRev.plannedRuns.length, toRev.plannedRuns.length)

  compareField('decisionRules.primaryMetric', '主指标定义与判断规则', 'rules', a.decisionRules.primaryMetric, b.decisionRules.primaryMetric)
  compareField('decisionRules.secondaryMetrics', '次指标列表', 'rules', a.decisionRules.secondaryMetrics, b.decisionRules.secondaryMetrics)
  compareField('decisionRules.stoppingRules', '停止条件', 'rules', a.decisionRules.stoppingRules, b.decisionRules.stoppingRules)

  compareField('executionManifest.adapter', '执行适配器', 'execution', a.executionManifest.adapter, b.executionManifest.adapter)
  compareField('executionManifest.entrypoint', '执行入口', 'execution', a.executionManifest.entrypoint, b.executionManifest.entrypoint)
  compareField('executionManifest.argsTemplate', '启动参数模板', 'execution', a.executionManifest.argsTemplate, b.executionManifest.argsTemplate)
  compareField('executionManifest.inputs', '输入数据清单', 'execution', a.executionManifest.inputs, b.executionManifest.inputs)
  compareField('executionManifest.environment', '实验环境', 'execution', a.executionManifest.environment, b.executionManifest.environment)

  compareField('budgetAndAuthorization.estimatedDurationMin', '预计最短耗时（分钟）', 'budget', a.budgetAndAuthorization.estimatedDurationMin, b.budgetAndAuthorization.estimatedDurationMin)
  compareField('budgetAndAuthorization.estimatedDurationMax', '预计最长耗时（分钟）', 'budget', a.budgetAndAuthorization.estimatedDurationMax, b.budgetAndAuthorization.estimatedDurationMax)
  compareField('budgetAndAuthorization.estimationBasis', '用时估算依据', 'budget', a.budgetAndAuthorization.estimationBasis, b.budgetAndAuthorization.estimationBasis)
  compareField('budgetAndAuthorization.resourceEstimate', '预计资源占用', 'budget', a.budgetAndAuthorization.resourceEstimate, b.budgetAndAuthorization.resourceEstimate)
  compareField('budgetAndAuthorization.extraCost', '额外费用', 'budget', a.budgetAndAuthorization.extraCost, b.budgetAndAuthorization.extraCost)
  compareField('budgetAndAuthorization.maxRuns', '最大运行次数上限', 'budget', a.budgetAndAuthorization.maxRuns, b.budgetAndAuthorization.maxRuns)
  compareField('budgetAndAuthorization.maxAttemptsPerRun', '单次运行尝试上限', 'budget', a.budgetAndAuthorization.maxAttemptsPerRun, b.budgetAndAuthorization.maxAttemptsPerRun)
  compareField('budgetAndAuthorization.batchTimeoutSeconds', '批次限时（秒）', 'budget', a.budgetAndAuthorization.batchTimeoutSeconds, b.budgetAndAuthorization.batchTimeoutSeconds)
  compareField('budgetAndAuthorization.runTimeoutSeconds', '单次运行限时（秒）', 'budget', a.budgetAndAuthorization.runTimeoutSeconds, b.budgetAndAuthorization.runTimeoutSeconds)
  compareField('budgetAndAuthorization.allowedWriteRoots', '允许写入的目录', 'budget', a.budgetAndAuthorization.allowedWriteRoots, b.budgetAndAuthorization.allowedWriteRoots)
  compareField('budgetAndAuthorization.networkAccess', '网络访问', 'budget', a.budgetAndAuthorization.networkAccess, b.budgetAndAuthorization.networkAccess)
  compareField('budgetAndAuthorization.allowedAutoActions', '允许的自动处置', 'budget', a.budgetAndAuthorization.allowedAutoActions, b.budgetAndAuthorization.allowedAutoActions)

  // Key domain fields explicitly enter version diffs (PRD Section 3.4)
  const oldDomainMap = new Map(a.domainSupplement.fields.map(f => [f.key, f]))
  const newDomainMap = new Map(b.domainSupplement.fields.map(f => [f.key, f]))
  const allDomainKeys = new Set([...oldDomainMap.keys(), ...newDomainMap.keys()])
  for (const key of allDomainKeys) {
    const oldF = oldDomainMap.get(key)
    const newF = newDomainMap.get(key)
    if (oldF?.keyInDiffAndReport || newF?.keyInDiffAndReport) {
      compareField(
        `domainSupplement.fields.${key}`,
        `领域字段 · ${newF?.label ?? oldF?.label ?? key}`,
        'domain',
        oldF?.value ?? null,
        newF?.value ?? null,
      )
    }
  }

  const scopeChanged =
    canonicalJson(a.originalQuestion) !== canonicalJson(b.originalQuestion)
    || canonicalJson(a.actualQuestion) !== canonicalJson(b.actualQuestion)
    || canonicalJson(a.limitationsSummary) !== canonicalJson(b.limitationsSummary)
    || a.scopeAlignment.resolution !== b.scopeAlignment.resolution

  const primaryMetricOrSampleChanged =
    canonicalJson(a.decisionRules.primaryMetric) !== canonicalJson(b.decisionRules.primaryMetric)
    || canonicalJson(a.groupsAndSamples.seeds) !== canonicalJson(b.groupsAndSamples.seeds)
    || canonicalJson(a.groupsAndSamples.sampleSource) !== canonicalJson(b.groupsAndSamples.sampleSource)
    || canonicalJson(a.groupsAndSamples.groups) !== canonicalJson(b.groupsAndSamples.groups)

  return {
    experimentId: toRev.experimentId,
    fromVersion: fromRev.version,
    toVersion: toRev.version,
    changeSummary: toRev.changeSummary,
    runCountBefore: fromRev.plannedRuns.length,
    runCountAfter: toRev.plannedRuns.length,
    estimatedMinBefore: a.budgetAndAuthorization.estimatedDurationMin,
    estimatedMinAfter: b.budgetAndAuthorization.estimatedDurationMin,
    estimatedMaxBefore: a.budgetAndAuthorization.estimatedDurationMax,
    estimatedMaxAfter: b.budgetAndAuthorization.estimatedDurationMax,
    scopeChanged,
    primaryMetricOrSampleChanged,
    fieldDiffs: diffs,
    oldVersionCommentsCount,
  }
}

/**
 * Helper to scale budget estimates proportionally when replicate/seed count changes.
 */
export function scaleEstimatedCost(
  plan: ExperimentPlan,
  oldRunCount: number,
  newRunCount: number,
): { min: number; max: number } {
  if (oldRunCount <= 0 || newRunCount <= 0) {
    return {
      min: plan.budgetAndAuthorization.estimatedDurationMin,
      max: plan.budgetAndAuthorization.estimatedDurationMax,
    }
  }
  const ratio = newRunCount / oldRunCount
  return {
    min: Math.round(plan.budgetAndAuthorization.estimatedDurationMin * ratio),
    max: Math.round(plan.budgetAndAuthorization.estimatedDurationMax * ratio),
  }
}
