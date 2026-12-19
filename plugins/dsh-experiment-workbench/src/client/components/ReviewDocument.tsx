import * as React from 'react'
import { WORKBENCH_LOCALE_NAMESPACE, workbenchMessages } from '../../shared/locale.ts'
import type { ExperimentDetailPayload, JsonValue, LimitEnforcement } from '../../shared/types.ts'
import type { reviewAuthorizations } from '../../shared/authorizations.ts'
import { formatValuePreview } from '../../shared/ref-format.ts'
import { setWorkbenchSelection } from '../navigation.ts'
import type { DshClientContext } from '../types.ts'

interface DocumentProps {
  ctx: DshClientContext
  detail: ExperimentDetailPayload
  field: (path: string, label: string, value: unknown, body: React.ReactNode, mode?: string) => React.ReactNode
  canEdit: boolean
  resolveScope: (choice: 'accepted_narrowed' | 'added_control') => Promise<void>
  authorizations: ReturnType<typeof reviewAuthorizations>
  checked: readonly string[]
  onCheck: (id: string) => void
}

function variables(values: Readonly<Record<string, JsonValue>>) {
  return Object.entries(values).map(([name, value]) => `${name} = ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('；') || '—'
}

function PriorWork({ detail }: Pick<DocumentProps, 'detail'>) {
  const { experiment, parentDiff } = detail
  const { parentExperimentId, parentVersion } = experiment
  if (!parentExperimentId) return null
  return <div className="dsh-exp-prior">
    <div className="dsh-exp-version">
      <strong>{experiment.branchKind === 'reproduce' ? '复现自' : '分支自'} {parentExperimentId} · v{parentVersion}</strong>
      <button type="button" className="dsh-exp-link" onClick={() => setWorkbenchSelection({
        experimentId: parentExperimentId, version: parentVersion, view: 'review', highlightFieldPath: null,
      })}>查看原实验 →</button>
    </div>
    {parentDiff && <details className="dsh-exp-accordion">
      <summary>与来源方案比较 · {parentDiff.fieldDiffs.length} 项差异 · 运行 {parentDiff.runCountBefore} → {parentDiff.runCountAfter} 次</summary>
      <ul>{parentDiff.fieldDiffs.map(d => <li key={d.fieldPath}>
        <strong>{d.fieldLabel}：</strong><del>{formatValuePreview(d.oldValue)}</del> → {formatValuePreview(d.newValue)}
      </li>)}</ul>
    </details>}
  </div>
}

function BudgetTable({ detail }: Pick<DocumentProps, 'detail'>) {
  const { selectedRevision: { plan, plannedRuns } } = detail
  const budget = plan.budgetAndAuthorization
  const { maxRuns, maxAttemptsPerRun, batchTimeoutSeconds, runTimeoutSeconds, networkAccess, extraCost } = budget
  const rows: [string, string, string, LimitEnforcement, boolean?, string?][] = [
    ['实验用时', `${budget.estimatedDurationMin}–${budget.estimatedDurationMax} 分钟`, `${batchTimeoutSeconds.value} 秒 / 批次`, batchTimeoutSeconds.enforcement, batchTimeoutSeconds.requiredEnforced, batchTimeoutSeconds.note],
    ['单次用时', '未单列', `${runTimeoutSeconds.value} 秒`, runTimeoutSeconds.enforcement, runTimeoutSeconds.requiredEnforced, runTimeoutSeconds.note],
    ['运行次数', `${plannedRuns.length} 次`, `${maxRuns.value} ${maxRuns.unit}`, maxRuns.enforcement, maxRuns.requiredEnforced, maxRuns.note],
    ['单次尝试数', budget.allowedAutoActions.retryTransientIo ? '按需重试' : '不自动重试', `${maxAttemptsPerRun.value} ${maxAttemptsPerRun.unit}`, maxAttemptsPerRun.enforcement, maxAttemptsPerRun.requiredEnforced, maxAttemptsPerRun.note],
    ['网络访问', networkAccess.note, networkAccess.allowed ? '允许联网' : '禁止联网', networkAccess.enforcement, networkAccess.requiredEnforced],
    ['额外费用', extraCost.estimate || '未估算', '未设定', 'estimated', false, extraCost.note],
  ]
  return <div className="dsh-exp-table-wrap">
    <table className="dsh-exp-table dsh-exp-budget-table">
      <thead><tr><th>项目</th><th>预计消耗 / 说明</th><th>上限或约束</th><th>落实级别</th></tr></thead>
      <tbody>{rows.map(([name, estimate, limit, level, required, note]) => <tr key={name}>
        <th scope="row">{name}</th><td>{estimate}{note && <div className="dsh-exp-muted">{note}</div>}</td><td>{limit}</td>
        <td><span className={`dsh-exp-level-${level}`}>{workbenchMessages.zh[`enforcement.${level}`]}</span>{required && ' · 硬约束'}</td>
      </tr>)}</tbody>
    </table>
  </div>
}

function Checklist({ detail, authorizations, checked, canEdit, onCheck }: DocumentProps) {
  const rev = detail.selectedRevision
  const inReview = rev.status === 'in_review' && !rev.frozen && !detail.approvalGate.staleVersion && detail.experiment.status === 'in_review'
  const record = detail.events.find(e => e.eventType === 'plan.approved' && e.version === rev.version)?.payload
  const confirmed = record?.confirmedAuthorizations
  // Never present today's generated descriptions as historical consent.
  const items = rev.frozen ? (Array.isArray(record?.authorizationItems) ? record.authorizationItems : []) : authorizations
  return <div data-authorizations="">
    <div className="dsh-exp-muted">
      {inReview ? `请逐项核对并勾选，已确认 ${checked.length}/${authorizations.length}。勾选不会启动实验，仅在批准本版本时生效。`
        : rev.frozen ? (Array.isArray(confirmed) ? '本版本已批准并冻结，以下为批准时确认的项目。' : '方案已冻结，未找到逐项授权记录。')
        : '当前仅供查阅，请在最新版本进入待审查状态后逐项确认。'}
    </div>
    {items.map(item => <div className="dsh-exp-consent" key={item.id}>
      <label>
        {inReview && <input type="checkbox" checked={checked.includes(item.id)} disabled={!canEdit} onChange={() => onCheck(item.id)} />}
        {Array.isArray(confirmed) && confirmed.includes(item.id) && <span className="dsh-exp-level-enforced">已确认</span>}
        <strong>{item.title}</strong>
      </label>
      <div className="dsh-exp-consent-risk">{item.risk}</div>
      <details className="dsh-exp-accordion">
        <summary>查看授权范围与用途</summary>
        <div>{item.detail}</div>
      </details>
    </div>)}
  </div>
}

export function ReviewDocument(props: DocumentProps) {
  const { ctx, detail, field, canEdit, resolveScope } = props
  const { selectedRevision: { plan, plannedRuns }, approvalGate } = detail
  const { design, groupsAndSamples: samples, executionManifest: manifest, decisionRules: rules,
    domainSupplement: domain, budgetAndAuthorization: budget, scopeAlignment: scope } = plan
  const metric = rules.primaryMetric
  const hypotheses = Array.isArray(design.hypotheses) ? design.hypotheses : []
  const limitations = Array.isArray(design.limitations) ? design.limitations : []
  const paired = metric.aggregationFormula === 'paired_mean_diff' || samples.allocationMethod.startsWith('paired_by_')
  const baseline = metric.baselineGroupId ?? samples.groups[0]?.id
  const treatment = metric.treatmentGroupId ?? samples.groups[1]?.id
  const { environment, codeVersion, metricSource } = manifest
  const actions = budget.allowedAutoActions
  const translate = ctx.get('locale')?.bind?.(WORKBENCH_LOCALE_NAMESPACE)
  const heading = (number: string, key: keyof typeof workbenchMessages.zh) => {
    const Heading = number.includes('.') ? 'h3' : 'h2'
    const translated = translate?.(key)
    return <Heading><span>{number}</span>{translated && translated !== key ? translated : workbenchMessages.zh[key]}</Heading>
  }
  const text = (path: string, label: string, value?: string, fallback = '方案未说明') =>
    field(path, label, value, value?.trim() ? <span className="dsh-exp-prose">{value}</span> : <span className="dsh-exp-muted">{fallback}</span>)
  const hasDiff = plan.originalQuestion.trim() !== plan.actualQuestion.trim()
  const counts = new Map<string, number>()
  for (const run of plannedRuns) counts.set(run.groupId, (counts.get(run.groupId) ?? 0) + 1)
  const allocation = { paired_by_seed: '按种子配对', paired_by_unit: '按实验单位配对', randomized: '随机分配', blocked: '区组分配', custom: '自定义' }
  return <article className="dsh-exp-document">
    <section>
      {heading('01', 'review.question')}
      <div className="dsh-exp-questions">
        {field('originalQuestion', '原始研究问题', plan.originalQuestion, plan.originalQuestion, 'question')}
        {field('actualQuestion', '本次实验能够回答的问题', plan.actualQuestion, plan.actualQuestion, 'question')}
      </div>
      {(hasDiff || scope.decisionNote || approvalGate.scopeMismatchUnresolved) && <div className="dsh-exp-scope">
        <strong>{approvalGate.scopeMismatchUnresolved ? '问题范围有变化，批准前须确认' : '问题范围已确认'}</strong>
        {scope.discrepancyNote && <div>{scope.discrepancyNote}</div>}
        {scope.decisionNote && <div>决策记录：{scope.decisionNote} {scope.resolvedAt}</div>}
        {approvalGate.scopeMismatchUnresolved && <div className="dsh-exp-version">
          <button type="button" className="dsh-exp-btn" disabled={!canEdit} onClick={() => void resolveScope('accepted_narrowed')}>接受缩小后的问题</button>
          <button type="button" className="dsh-exp-btn" disabled={!canEdit} onClick={() => void resolveScope('added_control')}>补充对照组</button>
        </div>}
      </div>}
    </section>
    <section>
      {heading('02', 'review.overview')}
      {field('design', '研究类型', design, design.studyType === 'confirmatory' ? '验证性实验' : '探索性实验')}
      {design.purpose ? text('design.purpose', '实验目的', design.purpose) : text('design.exploratoryObservationGoal', '实验目的', design.exploratoryObservationGoal, '未单列，见本次实验能够回答的问题')}
      {text('comparisonSummary', '实验方法概述', plan.comparisonSummary)}
      {text('rationale', '方法选择依据', plan.rationale)}
      {design.expectedResults ? text('design.expectedResults', '预期结果', design.expectedResults) :
        field('design.expectedResults', '预期结果', null, hypotheses.length ? '见下方各假设的预测' : '未预设结果')}
      {hypotheses.length > 0 && field('design.hypotheses', '假设与竞争解释', hypotheses,
        hypotheses.map(h => <div key={h.id}><strong>{h.id} · {h.competing ? '竞争解释' : '主假设'}：</strong>{h.statement}<div className="dsh-exp-muted">预测：{h.prediction}</div></div>))}
      {text('decisionRuleSummary', '结果判定标准', plan.decisionRuleSummary)}
      {field('design.failureConditions', '失败条件', design.failureConditions, design.failureConditions?.length ? design.failureConditions.join('；') : <span className="dsh-exp-muted">未单列实验失效条件。未达到预期不等于实验失败。</span>)}
      {text('limitationsSummary', '设计局限与结论边界', plan.limitationsSummary)}
      {limitations.length > 0 && field('design.limitations', '具体限制', limitations, limitations.join('；'))}
    </section>
    <section>
      {heading('03', 'review.history')}
      <PriorWork detail={detail} />
      {text('design.previousExperiments', '先前实验概述', design.previousExperiments, detail.experiment.parentExperimentId ? '未补充来源实验的发现或待验证问题' : '暂无先前实验记录')}
    </section>
    <section>
      {heading('04', 'review.method')}
      {heading('4.1', 'review.environment')}
      {field('executionManifest', '运行环境', manifest, <>
        <div>{[environment.runtime, environment.hardware, environment.packages].filter(Boolean).join(' · ') || '未指定软硬件环境'}</div>
        <div>执行方式：{{'plan-only':'仅冻结方案', 'local-process':'本地进程', 'fixture-simulator':'固定数据模拟器'}[manifest.adapter]}</div>
        <details className="dsh-exp-accordion">
          <summary>执行入口、代码版本与文件清单</summary>
          <div>入口：{manifest.entrypoint || '—'} {manifest.argsTemplate.join(' ')}</div>
          <div>工作目录：{manifest.workingDir} · 输出目录：{manifest.outputDir}</div>
          <div>代码：{codeVersion.commit ?? '未指定提交'} · 分支 {codeVersion.branch ?? '—'} · 本地变更 {String(codeVersion.dirty ?? '—')}</div>
          <div>输入文件：{!manifest.inputs.length && '未声明'}</div>
          {manifest.inputs.map((i,n) => <div key={n}>{i.label} · {i.path} {i.sha256} {i.externalNote}</div>)}
          <div>预期产物：{manifest.expectedArtifacts.map(a => `${a.name} (${a.pathPattern})`).join('；') || '未声明'}</div>
        </details>
      </>)}
      {heading('4.2', 'review.samples')}
      {text('groupsAndSamples.sampleSource', '样本来源', samples.sampleSource)}
      {text('groupsAndSamples.experimentalUnit', '实验单位', samples.experimentalUnit)}
      {field('groupsAndSamples', '分组依据', samples, [allocation[samples.allocationMethod], samples.allocationNote, samples.pairingKey && `配对键：${samples.pairingKey}`].filter(Boolean).join(' · '))}
      {field('groupsAndSamples.seeds', '种子与重复', samples.seeds, samples.seeds.length ? samples.seeds.join('、') : `每组 ${samples.replicatesPerGroup} 次重复`)}
      {field('groupsAndSamples.groups', `共 ${samples.groups.length} 组`, samples.groups,
        <div className="dsh-exp-table-wrap"><table className="dsh-exp-table dsh-exp-groups">
          <thead><tr><th>分组</th><th>运行数</th><th>改变项</th><th>保持项</th></tr></thead>
          <tbody>{samples.groups.map(g => <tr key={g.id}><td><strong>{g.name}</strong><div className="dsh-exp-muted">{g.description}</div></td>
            <td>{counts.get(g.id) ?? 0}</td><td>{variables(g.changedVariables)}</td><td>{variables(g.heldConstant)}</td></tr>)}</tbody>
        </table></div>, 'block')}
      {heading('4.3', 'review.steps')}
      {field('design.steps', '实验步骤', design.steps, design.steps?.length ? <ol>{design.steps.map((step,i) => <li key={i}>{step}</li>)}</ol> : '未单列实验步骤，以下为当前计划的运行清单。')}
      <details className="dsh-exp-accordion">
        <summary>完整运行清单 · {plannedRuns.length} 次运行</summary>
        <div className="dsh-exp-table-wrap"><table className="dsh-exp-table dsh-exp-runs">
          <thead><tr><th>#</th><th>运行标识</th><th>分组</th><th>种子 / 单位</th><th>最终参数</th></tr></thead>
          <tbody>{plannedRuns.map(r => <tr key={r.runKey}><td>{r.runIndex}</td><td>{r.runKey}</td><td>{r.groupName}</td><td>{r.seed ?? r.unitId}</td><td>{variables(r.params)}</td></tr>)}</tbody>
        </table></div>
      </details>
      {heading('4.4', 'review.analysis')}
      {field('decisionRules.primaryMetric', '主指标', metric, <>
        <strong>{metric.name}</strong>（{metric.key}，{metric.unit}，{{ higher_is_better: '越高越好', lower_is_better: '越低越好', target_range: '目标区间' }[metric.direction]}）
        <div>测量时点：{metric.measurementPoint} · 来源：{metricSource.kind} {metricSource.pathPattern}</div>
        <div>聚合方法：{metric.aggregationDescription}</div>
        {baseline && treatment && <div>比较方向：{treatment}（处理组）− {baseline}（基线组）</div>}
        {paired && <div>最低完整配对数：{metric.minCompletePairs ?? new Set(plannedRuns.map(r => r.unitId)).size} 对</div>}
        {(!paired || metric.minCompleteRunsPerGroup != null) && <div>每组最低完整运行数：{metric.minCompleteRunsPerGroup ?? 1} 次</div>}
        {metric.threshold != null && <div>判定阈值：{metric.thresholdComparator} {metric.threshold} {metric.diffUnit ?? metric.unit}</div>}
        <div>缺失处理：{metric.missingRule}</div><div>排除规则：{metric.exclusionRule}</div>
        {metric.undefinedCondition && <div>未定义条件：{metric.undefinedCondition}</div>}
      </>)}
      {rules.secondaryMetrics.length > 0 && field('decisionRules.secondaryMetrics', '次指标', rules.secondaryMetrics, rules.secondaryMetrics.map(m => <div key={m.key}>{m.name}（{m.unit}，{m.measurementPoint}）：{m.description}</div>))}
      {design.confirmatoryAnalysisPlan && text('design.confirmatoryAnalysisPlan', '预先分析计划', design.confirmatoryAnalysisPlan)}
      {design.purpose && design.exploratoryObservationGoal && text('design.exploratoryObservationGoal', '观察与后续决策', design.exploratoryObservationGoal)}
      {field('decisionRules', '结果处理', rules, <><div>达到标准：{rules.actionIfMet}</div><div>未达标准：{rules.actionIfNotMet}</div><div>数据不足：{rules.actionIfIncomplete}</div></>)}
      {field('decisionRules.stoppingRules', '停止条件', rules.stoppingRules, rules.stoppingRules.join('；') || '未指定')}
      {heading('4.5', 'review.supplement')}
      {field('domainSupplement', domain.domainName || '领域补充', domain, <>
        {!domain.fields.length && !domain.attachments.length && <span className="dsh-exp-muted">无补充字段或附件</span>}
        {domain.fields.map(f => <div key={f.key}><strong>{f.label}：</strong>{typeof f.value === 'string' ? f.value : JSON.stringify(f.value)} {f.unit}
          <div className="dsh-exp-muted">{f.description} · {f.key} ({f.type}) {f.keyInDiffAndReport && ' · 纳入差异与报告'}</div></div>)}
        {domain.attachments.map(a => <div key={a.id}><strong>{a.label} [{a.kind}]：</strong>{a.pathOrUri} · {a.description} {a.externalAcquisitionNote}</div>)}
      </>)}
    </section>
    <section>
      {heading('05', 'review.budget')}
      {heading('5.1', 'review.cost')}
      {text('costSummary', '预算概述', plan.costSummary)}
      {text('budgetAndAuthorization.estimationBasis', '用时估算依据', budget.estimationBasis)}
      {text('budgetAndAuthorization.resourceEstimate', '资源占用分析', budget.resourceEstimate, '未提供资源占用估算')}
      {field('budgetAndAuthorization', '费用与约束明细', budget, <BudgetTable detail={detail} />, 'block')}
      {field('budgetAndAuthorization.allowedAutoActions', '自动处置', actions, <>
        临时读取失败：{actions.retryTransientIo ? `按原配置最多重试 ${Math.max(0, Math.min(actions.maxTransientRetries, budget.maxAttemptsPerRun.value - 1))} 次` : '不重试'}；内存不足时{actions.pauseOnOom ? '暂停队列' : '不自动暂停'}；禁止自动改参。
      </>)}
      {heading('5.2', 'review.permissions')}
      <Checklist {...props} />
      <p className="dsh-exp-muted"><strong>执行边界：</strong>{detail.hostCoverage.summary}</p>
    </section>
  </article>
}
