/**
 * Agent tools registered on DSH `ctx.tools`.
 *
 * SECURITY INVARIANT (PRD Section 4.1 & T02):
 * - ZERO tools exist for approving a plan, launching a batch, or resolving researcher blocking issues!
 * - Agent can ONLY: list/inspect experiments, create drafts, submit for review, propose new revisions,
 *   answer review questions (never clearing `blocking`/`resolved`), add `agent_interpretation` or
 *   `post_hoc_finding` claims, and draft reproduce/branch proposals.
 * - Tool outputs carry concise experiment card metadata (`experimentId`, `title`, `version`, `status`,
 *   `plannedRunCount`) so the Web Client `tool.call.toolview` renders an interactive chat card directly!
 */
import { toLosslessJson } from '../shared/plan-utils.ts'
import { createPathAPlan, createPathBGuidedGrowthPlan } from '../shared/seeds.ts'
import type { ExperimentPlan } from '../shared/types.ts'
import type { WorkbenchService } from './service.ts'

export const TOOL_EXPERIMENT_LIST = 'experiment_list'
export const TOOL_EXPERIMENT_GET = 'experiment_get'
export const TOOL_EXPERIMENT_CREATE_DRAFT = 'experiment_create_draft'
export const TOOL_EXPERIMENT_SUBMIT_REVIEW = 'experiment_submit_for_review'
export const TOOL_EXPERIMENT_REVISE_PLAN = 'experiment_revise_plan'
export const TOOL_EXPERIMENT_ANSWER_REVIEW = 'experiment_answer_review'
export const TOOL_EXPERIMENT_ADD_CLAIM = 'experiment_add_claim'
export const TOOL_EXPERIMENT_BRANCH = 'experiment_branch'

export const WORKBENCH_TOOL_NAMES = [
  TOOL_EXPERIMENT_LIST,
  TOOL_EXPERIMENT_GET,
  TOOL_EXPERIMENT_CREATE_DRAFT,
  TOOL_EXPERIMENT_SUBMIT_REVIEW,
  TOOL_EXPERIMENT_REVISE_PLAN,
  TOOL_EXPERIMENT_ANSWER_REVIEW,
  TOOL_EXPERIMENT_ADD_CLAIM,
  TOOL_EXPERIMENT_BRANCH,
] as const

export interface ToolHostContextLike {
  readonly tools: {
    register(tool: any): () => void
  }
  effect(callback: () => (() => void) | void, label?: string): void
}

function asObj(input: unknown): Record<string, any> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  return input as Record<string, any>
}

function getSessionId(exec: any): string | null {
  const id = exec?.agent?.session?.id ?? exec?.agent?.sessionId ?? exec?.sessionId
  return typeof id === 'string' && id.trim() ? id.trim() : null
}

function renderJsonText(_args: unknown, value: unknown) {
  return [{
    type: 'text' as const,
    text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  }]
}

function buildMinimalPlanFromPrompt(args: Record<string, any>): ExperimentPlan {
  if (args.plan && typeof args.plan === 'object') {
    return args.plan as ExperimentPlan
  }
  if (args.template === 'path_a_fixture') {
    return createPathAPlan({ mode: 'fixture-simulator' })
  }
  if (args.template === 'path_a_local') {
    return createPathAPlan({ mode: 'local-process' })
  }
  if (args.template === 'path_b_guided_growth') {
    return createPathBGuidedGrowthPlan()
  }

  const originalQuestion = String(args.originalQuestion ?? args.question ?? '待澄清研究问题')
  const actualQuestion = String(args.actualQuestion ?? originalQuestion)
  const aligned = originalQuestion.trim() === actualQuestion.trim()
  const seeds = Array.isArray(args.seeds) && args.seeds.length > 0 ? args.seeds : [11, 22, 33]
  const groups = Array.isArray(args.groups) && args.groups.length > 0
    ? args.groups
    : [
        { id: 'A', name: 'A 组（基线）', description: '基线设定', changedVariables: { variant: 'A' }, heldConstant: {} },
        { id: 'B', name: 'B 组（处理）', description: '待测设定', changedVariables: { variant: 'B' }, heldConstant: {} },
      ]

  return {
    originalQuestion,
    actualQuestion,
    scopeAlignment: {
      aligned,
      discrepancyNote: aligned ? undefined : '原问题与当前设计直接可回答的问题范围存在差异，请在工作台确认。',
      resolution: aligned ? 'accepted_narrowed' : 'unresolved',
    },
    comparisonSummary: String(args.comparisonSummary ?? `比较 ${groups.map((g: any) => g.name).join(' vs ')}，每组 ${seeds.length} 次重复，共 ${groups.length * seeds.length} 次运行。`),
    rationale: String(args.rationale ?? '通过固定无关变量与配对比较降低随机波动影响。'),
    decisionRuleSummary: String(args.decisionRuleSummary ?? '全部配对完成后按主指标门槛判定是否进入下一阶段；缺对时不判定。'),
    limitationsSummary: String(args.limitationsSummary ?? '探索性小样本仅用于初筛，不能直接宣称普遍有效。'),
    costSummary: String(args.costSummary ?? `预计共 ${groups.length * seeds.length} 次串行运行，单机本地执行。`),
    design: {
      studyType: args.studyType === 'confirmatory' ? 'confirmatory' : 'exploratory',
      purpose: typeof args.purpose === 'string' ? args.purpose : undefined,
      previousExperiments: typeof args.previousExperiments === 'string' ? args.previousExperiments : undefined,
      expectedResults: typeof args.expectedResults === 'string' ? args.expectedResults : undefined,
      failureConditions: Array.isArray(args.failureConditions) ? args.failureConditions.map(String) : undefined,
      steps: Array.isArray(args.steps) ? args.steps.map(String) : undefined,
      exploratoryObservationGoal: String(args.exploratoryObservationGoal ?? '观察主指标方向与配对稳定性，决定是否扩大样本。'),
      confirmatoryAnalysisPlan: args.studyType === 'confirmatory' ? String(args.confirmatoryAnalysisPlan ?? '预先指定配对差均值与置信区间分析') : undefined,
      hypotheses: Array.isArray(args.hypotheses) ? args.hypotheses : [],
      limitations: Array.isArray(args.limitations) ? args.limitations : ['小样本初筛，需结合后续验证实验确认'],
    },
    groupsAndSamples: {
      groups,
      sampleSource: String(args.sampleSource ?? '固定评测样本集'),
      experimentalUnit: String(args.experimentalUnit ?? '单个随机种子的独立运行'),
      replicatesPerGroup: seeds.length,
      seeds,
      allocationMethod: 'paired_by_seed',
      pairingKey: 'seed',
    },
    decisionRules: {
      primaryMetric: {
        name: String(args.primaryMetricName ?? '主指标'),
        key: String(args.primaryMetricKey ?? 'primary_metric'),
        unit: String(args.primaryMetricUnit ?? '%'),
        diffUnit: String(args.primaryMetricDiffUnit ?? '个百分点'),
        direction: 'higher_is_better',
        measurementPoint: String(args.measurementPoint ?? '运行结束时统一评测'),
        aggregationFormula: 'paired_mean_diff',
        aggregationDescription: '同种子配对差均值，缺失值严禁填零',
        baselineGroupId: groups[0]?.id ?? 'A',
        treatmentGroupId: groups[1]?.id ?? groups[0]?.id ?? 'B',
        threshold: typeof args.threshold === 'number' ? args.threshold : 2,
        thresholdComparator: '>=',
        minCompletePairs: seeds.length,
        missingRule: '缺失值严禁填零；缺对时不作出判定',
        exclusionRule: '仅在进程崩溃、OOM 或配置校验不符时排除并记录原因',
      },
      secondaryMetrics: [],
      stoppingRules: ['出现 OOM 或超时上限时立即暂停/停止并保留已完成数据'],
      actionIfMet: '值得扩大样本或补充对照实验',
      actionIfNotMet: '暂不扩大样本，先复盘失败/反向记录',
      actionIfIncomplete: '暂不判定，先补齐缺失配对原因分析',
    },
    executionManifest: {
      adapter: args.adapter === 'local-process' || args.adapter === 'fixture-simulator' ? args.adapter : 'plan-only',
      entrypoint: String(args.entrypoint ?? 'plan-only'),
      argsTemplate: Array.isArray(args.argsTemplate) ? args.argsTemplate : [],
      workingDir: String(args.workingDir ?? '.'),
      codeVersion: {},
      inputs: [],
      environment: {},
      outputDir: 'runs',
      expectedArtifacts: [],
      metricSource: { kind: 'manual' },
    },
    budgetAndAuthorization: {
      resourceEstimate: typeof args.resourceEstimate === 'string' ? args.resourceEstimate : undefined,
      estimatedDurationMin: Number(args.estimatedDurationMin ?? 10),
      estimatedDurationMax: Number(args.estimatedDurationMax ?? 20),
      estimationBasis: String(args.estimationBasis ?? '初步估算'),
      maxRuns: { value: Math.max(groups.length * seeds.length, 10), unit: '次', enforcement: 'enforced', requiredEnforced: true },
      maxAttemptsPerRun: { value: 2, unit: '次', enforcement: 'enforced', requiredEnforced: true },
      batchTimeoutSeconds: { value: 3600, unit: '秒', enforcement: 'enforced', requiredEnforced: true },
      runTimeoutSeconds: { value: 900, unit: '秒', enforcement: 'enforced', requiredEnforced: true },
      allowedWriteRoots: ['plugins-data/dsh-experiment-workbench'],
      networkAccess: { allowed: false, enforcement: 'estimated', note: '默认不联网' },
      extraCost: { expected: false, estimate: '0 元', note: '无额外费用' },
      allowedAutoActions: {
        retryTransientIo: false,
        maxTransientRetries: 0,
        pauseOnOom: true,
        allowAutoParamChange: false,
      },
    },
    domainSupplement: {
      domainName: typeof args.domainName === 'string' ? args.domainName : undefined,
      fields: Array.isArray(args.domainFields) ? args.domainFields : [],
      attachments: Array.isArray(args.domainAttachments) ? args.domainAttachments : [],
    },
  }
}

export function registerWorkbenchTools(ctx: ToolHostContextLike, service: WorkbenchService): void {
  const listTool = {
    name: TOOL_EXPERIMENT_LIST,
    host: 'independent' as const,
    description: 'List experiments in the DSH Experiment Workbench, optionally filtered by project, status, or keyword. Items requiring the researcher\'s attention appear first.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Optional project filter.' },
        status: { type: 'string', description: 'Optional status filter (draft, in_review, running, completed, archived, etc.).' },
        query: { type: 'string', description: 'Optional keyword search.' },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJsonText },
    isConcurrencySafe: () => true,
    async execute(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const items = service.listExperiments({
        project: typeof args.project === 'string' ? args.project : undefined,
        status: typeof args.status === 'string' ? args.status : undefined,
        query: typeof args.query === 'string' ? args.query : undefined,
      })
      return toLosslessJson({
        count: items.length,
        experiments: items.map(item => ({
          experimentId: item.experiment.id,
          project: item.experiment.project,
          title: item.experiment.title,
          version: item.experiment.currentVersion,
          status: item.experiment.status,
          latestRevisionStatus: item.latestRevisionStatus,
          plannedRunCount: item.plannedRunCount,
          needsMyAttention: item.needsMyAttention,
          attentionReason: item.attentionReason,
          unresolvedBlockersCount: item.unresolvedBlockersCount,
          scopeMismatchUnresolved: item.scopeMismatchUnresolved,
        })),
      })
    },
  }

  const getTool = {
    name: TOOL_EXPERIMENT_GET,
    host: 'independent' as const,
    description: 'Inspect an experiment in the Workbench including its current plan revision, review threads, approval gate, batch status, and evidence report.',
    parameters: {
      type: 'object',
      properties: {
        experimentId: { type: 'string', description: 'Experiment ID such as EXP-001.' },
        version: { type: 'integer', description: 'Optional specific revision version.' },
      },
      required: ['experimentId'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJsonText },
    isConcurrencySafe: () => true,
    async execute(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const detail = service.getExperimentDetail(
        String(args.experimentId),
        typeof args.version === 'number' ? args.version : undefined,
      )
      return toLosslessJson({
        cardType: 'experiment_workbench_card',
        experimentId: detail.experiment.id,
        project: detail.experiment.project,
        title: detail.experiment.title,
        version: detail.selectedRevision.version,
        status: detail.experiment.status,
        revisionStatus: detail.selectedRevision.status,
        plannedRunCount: detail.selectedRevision.plannedRuns.length,
        approvalGate: detail.approvalGate,
        hostCoverage: detail.hostCoverage,
        plan: detail.selectedRevision.plan,
        reviews: detail.reviews,
        activeBatch: detail.activeBatch,
        reportSummary: detail.report ? {
          completion: detail.report.completion,
          primaryAggregate: detail.report.primaryAggregate,
          pairedRows: detail.report.pairedRows,
        } : null,
      })
    },
  }

  const createDraftTool = {
    name: TOOL_EXPERIMENT_CREATE_DRAFT,
    host: 'independent' as const,
    description: 'Create a new Experiment Workbench draft or review card (NEVER executes any workload). Always use this to put the experiment design before execution so the researcher can inspect, question, revise, and approve in the Workbench.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier (e.g. slow-memory, guided-growth).' },
        title: { type: 'string', description: 'Concise experiment title.' },
        template: {
          type: 'string',
          enum: ['path_a_fixture', 'path_a_local', 'path_b_guided_growth'],
          description: 'Optional built-in template shortcut.',
        },
        originalQuestion: { type: 'string', description: 'Original researcher question.' },
        actualQuestion: { type: 'string', description: 'Actual question this experiment can answer.' },
        purpose: { type: 'string', description: 'Study objective for a non-template draft.' },
        previousExperiments: { type: 'string', description: 'Prior evidence, open questions and changes from earlier studies, if known.' },
        expectedResults: { type: 'string', description: 'Prediction, distinct from the decision rule.' },
        failureConditions: { type: 'array', items: { type: 'string' }, description: 'Conditions invalidating the experiment, not a negative result.' },
        steps: { type: 'array', items: { type: 'string' }, description: 'Ordered experimental procedure.' },
        resourceEstimate: { type: 'string', description: 'Estimated compute, memory, storage or other resource requirements.' },
        comparisonSummary: { type: 'string', description: 'Plain-language comparison summary.' },
        rationale: { type: 'string', description: 'Why compare this way.' },
        decisionRuleSummary: { type: 'string', description: 'What result would change our judgment.' },
        limitationsSummary: { type: 'string', description: 'What this experiment still cannot answer.' },
        costSummary: { type: 'string', description: 'Expected duration, resource usage, and hard caps.' },
        plan: { type: 'object', description: 'Optional full structured ExperimentPlan object.' },
        submitForReview: { type: 'boolean', description: 'If true, immediately place into in_review status (default true).' },
        changeSummary: { type: 'string', description: 'Summary note for v1.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJsonText },
    isConcurrencySafe: () => false,
    async execute(rawArgs: unknown, exec: any) {
      const args = asObj(rawArgs)
      const plan = buildMinimalPlanFromPrompt(args)
      const { experiment, revision } = service.createDraft({
        project: typeof args.project === 'string' && args.project.trim() ? args.project : 'default',
        title: String(args.title),
        sourceSessionId: getSessionId(exec),
        plan,
        changeSummary: typeof args.changeSummary === 'string' ? args.changeSummary : 'Agent 创建初始实验方案',
        actor: 'agent',
        submitImmediately: args.submitForReview !== false,
      })
      return toLosslessJson({
        cardType: 'experiment_workbench_card',
        experimentId: experiment.id,
        project: experiment.project,
        title: experiment.title,
        version: revision.version,
        status: experiment.status,
        revisionStatus: revision.status,
        plannedRunCount: revision.plannedRuns.length,
        originalQuestion: revision.plan.originalQuestion,
        actualQuestion: revision.plan.actualQuestion,
        note: '草案已创建并在工作台就绪，不会自动执行。请引导研究者在实验工作台审查并批准。',
      })
    },
  }

  const submitReviewTool = {
    name: TOOL_EXPERIMENT_SUBMIT_REVIEW,
    host: 'independent' as const,
    description: 'Submit an experiment draft revision for researcher review (never approves or executes).',
    parameters: {
      type: 'object',
      properties: {
        experimentId: { type: 'string', description: 'Experiment ID.' },
      },
      required: ['experimentId'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJsonText },
    isConcurrencySafe: () => false,
    async execute(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const rev = service.submitForReview(String(args.experimentId), 'agent')
      const exp = service.store.getExperiment(rev.experimentId)!
      return toLosslessJson({
        cardType: 'experiment_workbench_card',
        experimentId: exp.id,
        project: exp.project,
        title: exp.title,
        version: rev.version,
        status: exp.status,
        revisionStatus: rev.status,
        plannedRunCount: rev.plannedRuns.length,
      })
    },
  }

  const revisePlanTool = {
    name: TOOL_EXPERIMENT_REVISE_PLAN,
    host: 'independent' as const,
    description: 'Create a new plan revision for an existing experiment with explicit rationale and diff. Preserves prior review comments on the older version and never grants approval.',
    parameters: {
      type: 'object',
      properties: {
        experimentId: { type: 'string', description: 'Experiment ID.' },
        changeSummary: { type: 'string', description: 'Why this revision was created.' },
        nextPlan: { type: 'object', description: 'Full updated ExperimentPlan.' },
        seeds: { type: 'array', items: { oneOf: [{ type: 'number' }, { type: 'string' }] }, description: 'Optional shortcut to update seeds without supplying full nextPlan.' },
        title: { type: 'string', description: 'Optional updated title.' },
        submitForReview: { type: 'boolean', description: 'Submit new revision for review immediately (default true).' },
      },
      required: ['experimentId', 'changeSummary'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJsonText },
    isConcurrencySafe: () => false,
    async execute(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const detail = service.getExperimentDetail(String(args.experimentId))
      let nextPlan: ExperimentPlan
      if (args.nextPlan && typeof args.nextPlan === 'object') {
        nextPlan = args.nextPlan as ExperimentPlan
      } else if (Array.isArray(args.seeds) && args.seeds.length > 0) {
        const cur = detail.selectedRevision.plan
        nextPlan = {
          ...cur,
          groupsAndSamples: {
            ...cur.groupsAndSamples,
            replicatesPerGroup: args.seeds.length,
            seeds: args.seeds,
            plannedRuns: undefined,
          },
          decisionRules: {
            ...cur.decisionRules,
            primaryMetric: {
              ...cur.decisionRules.primaryMetric,
              minCompletePairs: args.seeds.length,
            },
          },
        }
      } else {
        throw new Error('Provide either "nextPlan" or "seeds" to create a revision.')
      }

      const { revision, diff } = service.revisePlan({
        experimentId: detail.experiment.id,
        nextPlan,
        changeSummary: String(args.changeSummary),
        actor: 'agent',
        submitForReview: args.submitForReview !== false,
        title: typeof args.title === 'string' ? args.title : undefined,
      })

      return toLosslessJson({
        cardType: 'experiment_workbench_card',
        experimentId: detail.experiment.id,
        project: detail.experiment.project,
        title: typeof args.title === 'string' ? args.title : detail.experiment.title,
        version: revision.version,
        status: revision.status,
        revisionStatus: revision.status,
        plannedRunCount: revision.plannedRuns.length,
        diffSummary: {
          runCountBefore: diff.runCountBefore,
          runCountAfter: diff.runCountAfter,
          changedFields: diff.fieldDiffs.map(d => d.fieldLabel),
          oldVersionCommentsCount: diff.oldVersionCommentsCount,
        },
      })
    },
  }

  const answerReviewTool = {
    name: TOOL_EXPERIMENT_ANSWER_REVIEW,
    host: 'independent' as const,
    description: 'Answer a researcher\'s field question in the Experiment Workbench. Does not mutate the plan and CANNOT clear blocking status (only the researcher can resolve blockers). If evidence is missing, explicitly state "暂未知" and propose a measurement method.',
    parameters: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'Review thread ID.' },
        answer: { type: 'string', description: 'Clear, grounded explanation answering the question.' },
      },
      required: ['threadId', 'answer'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJsonText },
    isConcurrencySafe: () => false,
    async execute(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const thread = service.answerReviewComment({
        threadId: String(args.threadId),
        answer: String(args.answer),
        actor: 'agent',
      })
      return toLosslessJson({
        threadId: thread.id,
        experimentId: thread.experimentId,
        version: thread.version,
        fieldPath: thread.fieldPath,
        blocking: thread.blocking,
        resolved: thread.resolved,
        note: '答复已保存。普通问答不会修改方案，阻塞状态需由研究者本人解除。',
      })
    },
  }

  const addClaimTool = {
    name: TOOL_EXPERIMENT_ADD_CLAIM,
    host: 'independent' as const,
    description: 'Attach an agent_interpretation or post_hoc_finding claim to a batch report. Cannot overwrite system-computed observed_fact or prespecified_decision.',
    parameters: {
      type: 'object',
      properties: {
        experimentId: { type: 'string' },
        batchId: { type: 'string' },
        claimType: { type: 'string', enum: ['agent_interpretation', 'post_hoc_finding'] },
        title: { type: 'string' },
        text: { type: 'string' },
        evidenceIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['experimentId', 'batchId', 'claimType', 'title', 'text'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJsonText },
    isConcurrencySafe: () => false,
    async execute(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const claim = service.addClaim({
        experimentId: String(args.experimentId),
        batchId: String(args.batchId),
        claimType: args.claimType === 'post_hoc_finding' ? 'post_hoc_finding' : 'agent_interpretation',
        title: String(args.title),
        text: String(args.text),
        evidenceIds: Array.isArray(args.evidenceIds) ? args.evidenceIds.map(String) : [],
        actor: 'agent',
      })
      return toLosslessJson({ claim })
    },
  }

  const branchTool = {
    name: TOOL_EXPERIMENT_BRANCH,
    host: 'independent' as const,
    description: 'Create a new draft experiment by reproducing or branching an existing experiment version. Preserves lineage and NEVER inherits execution approval.',
    parameters: {
      type: 'object',
      properties: {
        sourceExperimentId: { type: 'string' },
        sourceVersion: { type: 'integer' },
        kind: { type: 'string', enum: ['reproduce', 'branch'] },
        newTitle: { type: 'string' },
        changeSummary: { type: 'string' },
        modifiedPlan: { type: 'object' },
      },
      required: ['sourceExperimentId', 'kind'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: renderJsonText },
    isConcurrencySafe: () => false,
    async execute(rawArgs: unknown) {
      const args = asObj(rawArgs)
      const res = service.reproduceOrBranch({
        sourceExperimentId: String(args.sourceExperimentId),
        sourceVersion: typeof args.sourceVersion === 'number' ? args.sourceVersion : undefined,
        kind: args.kind === 'reproduce' ? 'reproduce' : 'branch',
        newTitle: typeof args.newTitle === 'string' ? args.newTitle : undefined,
        changeSummary: typeof args.changeSummary === 'string' ? args.changeSummary : undefined,
        modifiedPlan: args.modifiedPlan && typeof args.modifiedPlan === 'object' ? args.modifiedPlan as ExperimentPlan : undefined,
        actor: 'agent',
        submitForReview: false,
      })
      return toLosslessJson({
        cardType: 'experiment_workbench_card',
        experimentId: res.experiment.id,
        project: res.experiment.project,
        title: res.experiment.title,
        version: res.revision.version,
        status: res.experiment.status,
        revisionStatus: res.revision.status,
        plannedRunCount: res.revision.plannedRuns.length,
        parentExperimentId: res.experiment.parentExperimentId,
        parentVersion: res.experiment.parentVersion,
        missingPrerequisites: res.missingPrerequisites,
      })
    },
  }

  for (const tool of [
    listTool,
    getTool,
    createDraftTool,
    submitReviewTool,
    revisePlanTool,
    answerReviewTool,
    addClaimTool,
    branchTool,
  ]) {
    ctx.effect(() => ctx.tools.register(tool), `dsh-experiment-workbench: register ${tool.name}`)
  }
}
