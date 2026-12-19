/**
 * Report, Evidence Provenance, Archiving, Branching & Offline Export View (PRD Section 5 & T07–T09).
 *
 * Strictly follows the 5-section reading order:
 * 1. 原定问题与判断规则 (references approved snapshot, version & approval timestamp)
 * 2. 实际完成情况 (planned/attempted/succeeded/failed/excluded/not_run; retries ≠ independent samples)
 * 3. 主要结果 (raw group observations, paired table, unit, diff, uncertainty; missing ≠ 0)
 * 4. 结论与局限 (strictly separated: observed_fact / prespecified_decision / agent_interpretation / post_hoc_finding)
 * 5. 证据与复现 (clicking ANY numeric result opens Evidence Provenance Inspector -> formula, inputs, run, config, log, artifact)
 */
import * as React from 'react'
import { workbenchMessages } from '../../shared/locale.ts'
import { formatNumber, formatSigned } from '../../shared/metrics.ts'
import type {
  ClaimRecord,
  ExperimentDetailPayload,
  ExperimentPlan,
  ExportPreview,
} from '../../shared/types.ts'
import { workbenchApi } from '../api.ts'

export interface ReportViewProps {
  readonly detail: ExperimentDetailPayload
  readonly onUpdated: (detail: ExperimentDetailPayload) => void
  readonly onOpenExperiment: (experimentId: string) => void
  readonly onNotify: (msg: string, tone?: 'info' | 'warn' | 'error' | 'success') => void
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function ReportView({ detail, onUpdated, onOpenExperiment, onNotify }: ReportViewProps) {
  const { experiment, selectedRevision, activeBatch, runs, attempts, evidence, report } = detail
  const isArchived = experiment.status === 'archived'
  const dict = workbenchMessages.zh as Record<string, string>

  const [busy, setBusy] = React.useState(false)
  const [selectedClaim, setSelectedClaim] = React.useState<ClaimRecord | null>(null)
  const [loadedArtifact, setLoadedArtifact] = React.useState<{
    evidenceId: string
    label: string
    path: string | null
    sha256: string | null
    content: string
  } | null>(null)

  // Archive & Append-only notes state
  const [archiveSummary, setArchiveSummary] = React.useState('')
  const [appendNoteText, setAppendNoteText] = React.useState('')

  // Add manual claim state
  const [showAddClaim, setShowAddClaim] = React.useState(false)
  const [newClaimType, setNewClaimType] = React.useState<'agent_interpretation' | 'post_hoc_finding'>('post_hoc_finding')
  const [newClaimTitle, setNewClaimTitle] = React.useState('')
  const [newClaimText, setNewClaimText] = React.useState('')

  // Branch modal state (T08)
  const [showBranchModal, setShowBranchModal] = React.useState(false)
  const [branchTitle, setBranchTitle] = React.useState('')
  const [branchChangeSummary, setBranchChangeSummary] = React.useState('')
  const [branchSeeds, setBranchSeeds] = React.useState('')
  const [branchParamKey, setBranchParamKey] = React.useState('')
  const [branchParamValue, setBranchParamValue] = React.useState('')

  // Export preview modal state (T09)
  const [exportPreview, setExportPreview] = React.useState<ExportPreview | null>(null)

  if (!report) {
    return (
      <div className="dsh-exp-body">
        <div className="dsh-exp-card">暂无可展示的报告数据。</div>
      </div>
    )
  }

  const pm = report.decisionRules.primaryMetric
  const diffUnit = pm.diffUnit ?? pm.unit

  const handleInspectArtifact = async (evidenceId: string) => {
    try {
      const res = await workbenchApi.readEvidence(experiment.id, evidenceId, activeBatch?.id)
      setLoadedArtifact({
        evidenceId,
        label: res.evidence.label,
        path: res.evidence.path,
        sha256: res.evidence.sha256,
        content: res.exists ? res.content : '（证据文件在本地磁盘缺失）',
      })
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '读取证据文件失败', 'error')
    }
  }

  const handleOpenExportPreview = async () => {
    setBusy(true)
    try {
      const preview = await workbenchApi.previewExport(
        experiment.id,
        report.version,
        activeBatch?.id,
      )
      setExportPreview(preview)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '生成导出预览失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleDownloadExport = async () => {
    if (!exportPreview) return
    setBusy(true)
    try {
      await workbenchApi.downloadExportZip(
        experiment.id,
        report.version,
        activeBatch?.id,
        exportPreview.suggestedFilename,
      )
      onNotify(`已导出离线 ZIP：${exportPreview.suggestedFilename}（未自动发送给任何外部服务）`, 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '下载 ZIP 失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleReproduce = async () => {
    setBusy(true)
    try {
      const res = await workbenchApi.branchExperiment({
        sourceExperimentId: experiment.id,
        sourceVersion: selectedRevision.version,
        kind: 'reproduce',
        submitForReview: false,
      })
      onNotify(
        `已创建复现草案 ${res.detail.experiment.id}（同配置，未继承原批准）${res.missingPrerequisites.length > 0 ? `；提示 ${res.missingPrerequisites.length} 项复现前提` : ''}`,
        'success',
      )
      onOpenExperiment(res.detail.experiment.id)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建复现失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleOpenBranchModal = () => {
    setBranchTitle(`${experiment.title}（分支）`)
    setBranchChangeSummary('修改参数以验证后续假设')
    setBranchSeeds(selectedRevision.plan.groupsAndSamples.seeds.join(', '))
    const firstChanged = selectedRevision.plan.groupsAndSamples.groups[1]?.changedVariables
      ?? selectedRevision.plan.groupsAndSamples.groups[0]?.changedVariables
      ?? {}
    const firstKey = Object.keys(firstChanged)[0] ?? ''
    setBranchParamKey(firstKey)
    setBranchParamValue(firstKey ? String(firstChanged[firstKey]) : '')
    setShowBranchModal(true)
  }

  const handleSubmitBranch = async (e: React.FormEvent) => {
    e.preventDefault()
    const basePlan = selectedRevision.plan
    const nextSeeds = branchSeeds
      .split(/[,，\s]+/)
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => (/^-?\d+$/.test(s) ? Number(s) : s))
    const parsedParamVal = /^-?\d+(\.\d+)?$/.test(branchParamValue.trim())
      ? Number(branchParamValue.trim())
      : branchParamValue.trim()

    const nextGroups = basePlan.groupsAndSamples.groups.map((g, idx) => {
      if (idx === basePlan.groupsAndSamples.groups.length - 1 && branchParamKey.trim()) {
        return {
          ...g,
          changedVariables: {
            ...g.changedVariables,
            [branchParamKey.trim()]: parsedParamVal,
          },
        }
      }
      return g
    })

    const modifiedPlan: ExperimentPlan = {
      ...basePlan,
      groupsAndSamples: {
        ...basePlan.groupsAndSamples,
        groups: nextGroups,
        seeds: nextSeeds.length > 0 ? nextSeeds : basePlan.groupsAndSamples.seeds,
        replicatesPerGroup: nextSeeds.length > 0 ? nextSeeds.length : basePlan.groupsAndSamples.replicatesPerGroup,
        plannedRuns: undefined,
      },
    }

    setBusy(true)
    try {
      const res = await workbenchApi.branchExperiment({
        sourceExperimentId: experiment.id,
        sourceVersion: selectedRevision.version,
        kind: 'branch',
        newTitle: branchTitle.trim() || undefined,
        changeSummary: branchChangeSummary.trim() || undefined,
        modifiedPlan,
        submitForReview: false,
      })
      setShowBranchModal(false)
      onNotify(`已从 ${experiment.id} v${selectedRevision.version} 分支新草案 ${res.detail.experiment.id}（原报告不变，无执行授权）`, 'success')
      onOpenExperiment(res.detail.experiment.id)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建分支失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const primaryObsClaim = report.claims.find(c => c.claimType === 'observed_fact' && c.id.startsWith('claim-obs-primary'))
  const decisionClaim = report.claims.find(c => c.claimType === 'prespecified_decision')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0 }}>
      {/* Report Action Bar */}
      <div className="dsh-exp-topbar">
        <div className="dsh-exp-topbar-left">
          <strong>证据报告 · {experiment.id} v{report.version}</strong>
          {isArchived && <span className="dsh-exp-badge dsh-exp-badge-success">已归档（只读）</span>}
          {activeBatch && (
            <span className="dsh-exp-badge dsh-exp-badge-info">
              {activeBatch.id} · {dict[`batch.${activeBatch.status}`] ?? activeBatch.status}
            </span>
          )}
        </div>
        <div className="dsh-exp-topbar-right">
          <button type="button" className="dsh-exp-btn dsh-exp-btn-sm" disabled={busy} onClick={() => void handleReproduce()}>
            复现为新草案
          </button>
          <button type="button" className="dsh-exp-btn dsh-exp-btn-sm" disabled={busy} onClick={handleOpenBranchModal}>
            分支并修改
          </button>
          <button type="button" className="dsh-exp-btn dsh-exp-btn-primary dsh-exp-btn-sm" disabled={busy} onClick={() => void handleOpenExportPreview()}>
            离线导出 ZIP
          </button>
        </div>
      </div>

      <div className="dsh-exp-body">
        {/* Section 1: 原定问题与判断规则 */}
        <div className="dsh-exp-card">
          <h3 style={{ margin: 0, fontSize: 14 }}>1. 原定问题与判断规则</h3>
          <div className="dsh-exp-grid-2" style={{ fontSize: 12.5 }}>
            <div><strong>原问题：</strong>{report.originalQuestion}</div>
            <div><strong>实际可回答的问题：</strong>{report.actualQuestion}</div>
            <div>
              <strong>获批快照：</strong>
              {report.approval
                ? `v${report.approval.version} · 批准于 ${report.approval.approvedAt} · 摘要 ${report.approval.manifestDigest.slice(0, 12)}…`
                : '尚未批准（方案预览）'}
            </div>
            <div>
              <strong>主指标：</strong>{pm.name}（{pm.unit}，{pm.direction}）
            </div>
          </div>
          <div style={{ fontSize: 12.5 }}>
            <div><strong>聚合公式：</strong>{pm.aggregationDescription}</div>
            <div><strong>缺失与排除规则：</strong>{pm.missingRule}；{pm.exclusionRule}</div>
            {pm.undefinedCondition && <div><strong>未定义条件：</strong>{pm.undefinedCondition}</div>}
          </div>
        </div>

        {/* Section 2: 实际完成情况 */}
        <div className="dsh-exp-card">
          <h3 style={{ margin: 0, fontSize: 14 }}>2. 实际完成情况</h3>
          <div className="dsh-exp-table-wrap">
            <table className="dsh-exp-table">
              <thead>
                <tr>
                  <th className="dsh-exp-num">计划运行</th>
                  <th className="dsh-exp-num">已尝试单位</th>
                  <th className="dsh-exp-num">总尝试次数</th>
                  <th className="dsh-exp-num">成功</th>
                  <th className="dsh-exp-num">失败</th>
                  <th className="dsh-exp-num">排除</th>
                  <th className="dsh-exp-num">已停止</th>
                  <th className="dsh-exp-num">未运行</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="dsh-exp-num"><strong>{report.completion.planned}</strong></td>
                  <td className="dsh-exp-num">{report.completion.attemptedRuns}</td>
                  <td className="dsh-exp-num">{report.completion.totalAttempts}</td>
                  <td className="dsh-exp-num" style={{ color: '#15803d', fontWeight: 600 }}>{report.completion.succeeded}</td>
                  <td className="dsh-exp-num" style={{ color: report.completion.failed > 0 ? '#dc2626' : undefined }}>{report.completion.failed}</td>
                  <td className="dsh-exp-num">{report.completion.excluded}</td>
                  <td className="dsh-exp-num">{report.completion.stopped}</td>
                  <td className="dsh-exp-num">{report.completion.notRun}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="dsh-exp-muted" style={{ fontSize: 12 }}>{report.completion.retryCountNote}</div>
        </div>

        {/* Section 3: 主要结果 (Clickable numeric provenance!) */}
        <div className="dsh-exp-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: 14 }}>3. 主要结果（点击任一数值可溯源至原始记录与产物）</h3>
            {primaryObsClaim && (
              <button
                type="button"
                className="dsh-exp-clickable-num"
                onClick={() => { setSelectedClaim(primaryObsClaim); setLoadedArtifact(null) }}
                title="点击查看汇总计算式与全部输入运行记录"
              >
                均值差：{formatSigned(report.primaryAggregate.value)} {diffUnit}（查证据）
              </button>
            )}
          </div>

          <div style={{ fontSize: 12.5 }}>
            <div><strong>汇总计算式：</strong><span className="dsh-exp-code">{report.primaryAggregate.formula}</span></div>
            <div><strong>不确定性描述：</strong>{report.primaryAggregate.uncertaintyText}</div>
          </div>

          {report.pairedRows.length > 0 && (
            <div className="dsh-exp-table-wrap">
              <table className="dsh-exp-table">
                <thead>
                  <tr>
                    <th>配对单位 / 种子</th>
                    <th className="dsh-exp-num">基线组（{pm.baselineGroupId ?? 'A'}）</th>
                    <th className="dsh-exp-num">处理组（{pm.treatmentGroupId ?? 'B'}）</th>
                    <th className="dsh-exp-num">差值（{diffUnit}）</th>
                    <th>备注</th>
                    {!isArchived && activeBatch && <th>核对操作</th>}
                  </tr>
                </thead>
                <tbody>
                  {report.pairedRows.map(row => {
                    const pairClaim = report.claims.find(c => c.id === `claim-obs-pair-${activeBatch?.id}-${row.pairKey}`)
                    return (
                      <tr key={row.pairKey}>
                        <td><strong>{row.seed ?? row.pairKey}</strong></td>
                        <td className="dsh-exp-num">
                          {row.baselineValue !== null
                            ? `${formatNumber(row.baselineValue)}${pm.unit}`
                            : <span style={{ color: '#b45309' }}>缺失（未填零）</span>}
                        </td>
                        <td className="dsh-exp-num">
                          {row.treatmentValue !== null
                            ? `${formatNumber(row.treatmentValue)}${pm.unit}`
                            : <span style={{ color: '#b45309' }}>缺失（未填零）</span>}
                        </td>
                        <td className="dsh-exp-num">
                          {pairClaim ? (
                            <button
                              type="button"
                              className="dsh-exp-clickable-num"
                              onClick={() => { setSelectedClaim(pairClaim); setLoadedArtifact(null) }}
                            >
                              {row.diff !== null ? `${formatSigned(row.diff)} ${diffUnit}` : '未定义'}
                            </button>
                          ) : (
                            row.diff !== null ? `${formatSigned(row.diff)} ${diffUnit}` : '未定义'
                          )}
                        </td>
                        <td style={{ fontSize: 12 }}>
                          {row.reversed && <span className="dsh-exp-badge dsh-exp-badge-warn" style={{ marginRight: 6 }}>反向结果</span>}
                          {row.note ?? '完整配对'}
                        </td>
                        {!isArchived && activeBatch && (
                          <td>
                            {row.treatmentRunId && row.treatmentValue !== null && (
                              <button
                                type="button"
                                className="dsh-exp-btn dsh-exp-btn-xs"
                                disabled={busy}
                                title="排除该次运行记录（缺失值不填零）"
                                onClick={async () => {
                                  const reason = window.prompt(`排除 ${pm.treatmentGroupId ?? 'B'} 组 ${row.pairKey} 的原因：`, '缺失或异常记录排除')
                                  if (reason === null) return
                                  setBusy(true)
                                  try {
                                    const next = await workbenchApi.excludeRun(row.treatmentRunId!, reason)
                                    onUpdated(next)
                                    onNotify(`已排除 ${row.pairKey} 的记录，报告已实时重算`, 'info')
                                  } catch (err) {
                                    onNotify(err instanceof Error ? err.message : '排除失败', 'error')
                                  } finally {
                                    setBusy(false)
                                  }
                                }}
                              >
                                排除此条
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Group Summaries */}
          <div className="dsh-exp-table-wrap">
            <table className="dsh-exp-table">
              <thead>
                <tr>
                  <th>分组</th>
                  <th className="dsh-exp-num">有效样本</th>
                  <th className="dsh-exp-num">缺失</th>
                  <th className="dsh-exp-num">均值（{pm.unit}）</th>
                  <th className="dsh-exp-num">标准差 SD</th>
                  <th>范围</th>
                </tr>
              </thead>
              <tbody>
                {report.groupSummaries.map(gs => (
                  <tr key={gs.groupId}>
                    <td><strong>{gs.groupName}</strong></td>
                    <td className="dsh-exp-num">{gs.numericValues.length}</td>
                    <td className="dsh-exp-num">{gs.missingCount}</td>
                    <td className="dsh-exp-num">{formatNumber(gs.mean)}</td>
                    <td className="dsh-exp-num">{formatNumber(gs.sd)}</td>
                    <td>{gs.min !== null && gs.max !== null ? `[${formatNumber(gs.min)}, ${formatNumber(gs.max)}]` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {report.secondaryMetricsTable.length > 0 && (
            <details className="dsh-exp-accordion">
              <summary style={{ fontSize: 12.5 }}>次指标汇总（单列，共 {report.secondaryMetricsTable.length} 项）</summary>
              <div className="dsh-exp-table-wrap" style={{ marginTop: 6 }}>
                <table className="dsh-exp-table">
                  <thead>
                    <tr>
                      <th>次指标</th>
                      {report.groupSummaries.map(g => <th key={g.groupId} className="dsh-exp-num">{g.groupName}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {report.secondaryMetricsTable.map(sm => (
                      <tr key={sm.metricKey}>
                        <td><strong>{sm.metricName}</strong>（{sm.unit}）</td>
                        {report.groupSummaries.map(g => {
                          const cell = sm.byGroup[g.groupId]
                          return (
                            <td key={g.groupId} className="dsh-exp-num">
                              {cell && cell.n > 0 ? `${formatNumber(cell.mean)} (n=${cell.n})` : '缺失'}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </div>

        {/* Section 4: 结论与局限 (Strictly separated 4 claim types!) */}
        <div className="dsh-exp-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: 14 }}>4. 结论与局限（严格区分四类表述）</h3>
            {!isArchived && activeBatch && (
              <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setShowAddClaim(v => !v)}>
                + 添加解释 / 事后探索发现
              </button>
            )}
          </div>

          {decisionClaim && (
            <div className={`dsh-exp-card ${report.primaryAggregate.decisionOutcome === 'met' ? 'dsh-exp-card-success' : report.primaryAggregate.decisionOutcome === 'inconclusive' ? 'dsh-exp-card-warn' : 'dsh-exp-card-info'}`}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="dsh-exp-badge dsh-exp-badge-info">按预定规则得到的判断</span>
                <button
                  type="button"
                  className="dsh-exp-btn dsh-exp-btn-xs"
                  onClick={() => { setSelectedClaim(decisionClaim); setLoadedArtifact(null) }}
                >
                  查看规则与证据链
                </button>
              </div>
              <div style={{ fontWeight: 600 }}>{report.primaryAggregate.decisionText}</div>
            </div>
          )}

          {showAddClaim && activeBatch && (
            <form
              className="dsh-exp-card dsh-exp-card-info"
              onSubmit={async (e) => {
                e.preventDefault()
                if (!newClaimTitle.trim() || !newClaimText.trim()) return
                setBusy(true)
                try {
                  const next = await workbenchApi.addClaim({
                    experimentId: experiment.id,
                    batchId: activeBatch.id,
                    claimType: newClaimType,
                    title: newClaimTitle.trim(),
                    text: newClaimText.trim(),
                  })
                  onUpdated(next)
                  setShowAddClaim(false)
                  setNewClaimTitle('')
                  setNewClaimText('')
                  onNotify('已记录补充发现（不覆盖预定判断）', 'success')
                } catch (err) {
                  onNotify(err instanceof Error ? err.message : '添加失败', 'error')
                } finally {
                  setBusy(false)
                }
              }}
            >
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <label>分类：</label>
                <select
                  className="dsh-exp-select"
                  value={newClaimType}
                  onChange={e => setNewClaimType(e.target.value as any)}
                >
                  <option value="post_hoc_finding">事后探索发现（不能覆盖原判断）</option>
                  <option value="agent_interpretation">Agent / 研究者解释</option>
                </select>
              </div>
              <input
                className="dsh-exp-input"
                placeholder="标题"
                value={newClaimTitle}
                onChange={e => setNewClaimTitle(e.target.value)}
                required
              />
              <textarea
                className="dsh-exp-textarea"
                placeholder="说明观察线索与局限…"
                value={newClaimText}
                onChange={e => setNewClaimText(e.target.value)}
                required
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="dsh-exp-btn dsh-exp-btn-sm" onClick={() => setShowAddClaim(false)}>取消</button>
                <button type="submit" className="dsh-exp-btn dsh-exp-btn-primary dsh-exp-btn-sm" disabled={busy}>保存</button>
              </div>
            </form>
          )}

          <div className="dsh-exp-grid-2">
            {(['observed_fact', 'prespecified_decision', 'agent_interpretation', 'post_hoc_finding'] as const).map(type => {
              const list = report.claims.filter(c => c.claimType === type)
              return (
                <div key={type} className="dsh-exp-card" style={{ padding: 10 }}>
                  <div style={{ fontWeight: 600, fontSize: 12.5 }}>{dict[`claim.${type}`] ?? type}</div>
                  {list.length === 0 ? (
                    <div className="dsh-exp-muted" style={{ fontSize: 12 }}>（无）</div>
                  ) : (
                    list.map(c => (
                      <div key={c.id} style={{ fontSize: 12, borderTop: '1px solid rgba(128,128,128,0.14)', paddingTop: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                          <strong>{c.title}</strong>
                          {(c.formula || c.inputs.length > 0 || c.evidenceIds.length > 0) && (
                            <button
                              type="button"
                              className="dsh-exp-btn dsh-exp-btn-xs"
                              onClick={() => { setSelectedClaim(c); setLoadedArtifact(null) }}
                            >
                              溯源
                            </button>
                          )}
                        </div>
                        <div>{c.text}</div>
                        {c.missingGaps.length > 0 && (
                          <div style={{ color: '#b45309', marginTop: 2 }}>证据缺口：{c.missingGaps.join('；')}</div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )
            })}
          </div>

          <div style={{ fontSize: 12.5 }}>
            <strong>局限与竞争解释：</strong>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {report.primaryAggregate.caveats.map((c, idx) => <li key={`cav-${idx}`}>{c}</li>)}
              {report.competingExplanations.map((c, idx) => <li key={`ce-${idx}`}>[竞争解释] {c}</li>)}
            </ul>
            <div style={{ marginTop: 6 }}><strong>下一步最能区分竞争解释的实验：</strong>{report.nextDiscriminatingExperiment}</div>
          </div>
        </div>

        {/* Section 5: 证据与复现 */}
        <div className="dsh-exp-card">
          <h3 style={{ margin: 0, fontSize: 14 }}>5. 证据与复现（共 {evidence.length} 项证据产物）</h3>
          {report.domainKeyFields.length > 0 && (
            <div style={{ fontSize: 12.5 }}>
              <strong>领域关键字段：</strong>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                {report.domainKeyFields.map(f => (
                  <span key={f.key} className="dsh-exp-badge">
                    {f.label}: {JSON.stringify(f.value)}{f.unit ? ` ${f.unit}` : ''}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div style={{ fontSize: 12.5 }}>
            <strong>复现前提：</strong>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {report.reproductionPrerequisites.map((p, idx) => <li key={idx}>{p}</li>)}
            </ul>
          </div>

          {evidence.length > 0 && (
            <div className="dsh-exp-table-wrap">
              <table className="dsh-exp-table">
                <thead>
                  <tr>
                    <th>证据项</th>
                    <th>类型</th>
                    <th>校验值 SHA-256</th>
                    <th className="dsh-exp-num">大小</th>
                    <th>查看</th>
                  </tr>
                </thead>
                <tbody>
                  {evidence.map(ev => (
                    <tr key={ev.id}>
                      <td>{ev.label}</td>
                      <td><span className="dsh-exp-code">{ev.kind}</span></td>
                      <td><span className="dsh-exp-code">{ev.sha256 ? `${ev.sha256.slice(0, 14)}…` : '缺失'}</span></td>
                      <td className="dsh-exp-num">{ev.sizeBytes !== null ? formatBytes(ev.sizeBytes) : '—'}</td>
                      <td>
                        <button
                          type="button"
                          className="dsh-exp-btn dsh-exp-btn-xs"
                          onClick={() => void handleInspectArtifact(ev.id)}
                        >
                          查看内容
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {loadedArtifact && (
            <div className="dsh-exp-card dsh-exp-card-info">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>证据文件内容 · {loadedArtifact.label}</strong>
                <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setLoadedArtifact(null)}>关闭</button>
              </div>
              <div className="dsh-exp-muted" style={{ fontSize: 11.5 }}>
                路径：{loadedArtifact.path ?? '—'} ｜ SHA-256：{loadedArtifact.sha256 ?? '—'}
              </div>
              <pre className="dsh-exp-pre">{loadedArtifact.content}</pre>
            </div>
          )}
        </div>

        {/* Archive & Append-only Researcher Notes (PRD Section 5 & T08) */}
        <div className="dsh-exp-card">
          <h3 style={{ margin: 0, fontSize: 14 }}>
            {isArchived ? '已归档只读记录 · 追加补充说明' : '研究者独立意见与归档'}
          </h3>
          {!isArchived ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <textarea
                className="dsh-exp-textarea"
                placeholder="填写你的独立判断或复盘意见（归档后原方案与报告将转为只读，后续只能追加说明）…"
                value={archiveSummary}
                onChange={e => setArchiveSummary(e.target.value)}
              />
              <div>
                <button
                  type="button"
                  className="dsh-exp-btn dsh-exp-btn-primary dsh-exp-btn-sm"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      const next = await workbenchApi.archiveExperiment(experiment.id, archiveSummary)
                      onUpdated(next)
                      setArchiveSummary('')
                      onNotify(`实验 ${experiment.id} 已归档为只读`, 'success')
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : '归档失败', 'error')
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  添加独立意见并归档
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
                归档时间：{experiment.archivedAt} ｜ 原记录已锁定只读。如需继续探索请使用顶部「复现为新草案」或「分支并修改」。
              </div>
              {report.archiveNotes.map(note => (
                <div key={note.id} className="dsh-exp-thread">
                  <strong>{note.author}</strong> <span className="dsh-exp-muted">· {note.createdAt}</span>
                  <div style={{ marginTop: 3 }}>{note.content}</div>
                </div>
              ))}
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="dsh-exp-input"
                  style={{ flex: 1 }}
                  placeholder="追加新的补充说明（仅追加，不修改原记录）…"
                  value={appendNoteText}
                  onChange={e => setAppendNoteText(e.target.value)}
                />
                <button
                  type="button"
                  className="dsh-exp-btn dsh-exp-btn-sm"
                  disabled={busy || !appendNoteText.trim()}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      const next = await workbenchApi.appendArchiveNote(experiment.id, appendNoteText.trim())
                      onUpdated(next)
                      setAppendNoteText('')
                      onNotify('已追加补充说明', 'success')
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : '追加失败', 'error')
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  追加说明
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Evidence Provenance Inspector Modal (PRD Section 5.5 & T07!) */}
      {selectedClaim && (
        <div className="dsh-exp-modal-backdrop" onClick={() => setSelectedClaim(null)}>
          <div className="dsh-exp-modal" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>证据溯源 · {selectedClaim.title}</h3>
              <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setSelectedClaim(null)}>关闭</button>
            </div>
            <div>
              <span className="dsh-exp-badge dsh-exp-badge-info">{dict[`claim.${selectedClaim.claimType}`] ?? selectedClaim.claimType}</span>
            </div>
            <div>{selectedClaim.text}</div>
            {selectedClaim.formula && (
              <div>
                <strong>计算式：</strong><span className="dsh-exp-code">{selectedClaim.formula}</span>
              </div>
            )}
            {selectedClaim.missingGaps.length > 0 && (
              <div className="dsh-exp-card dsh-exp-card-warn" style={{ fontSize: 12 }}>
                <strong>证据缺口：</strong>{selectedClaim.missingGaps.join('；')}
              </div>
            )}
            {selectedClaim.inputs.length > 0 && (
              <div>
                <strong>输入原始记录与对应运行：</strong>
                <div className="dsh-exp-table-wrap" style={{ marginTop: 6 }}>
                  <table className="dsh-exp-table">
                    <thead>
                      <tr>
                        <th>记录</th>
                        <th className="dsh-exp-num">观测值</th>
                        <th>运行 / 配置核对</th>
                        <th>产物与日志</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedClaim.inputs.map((inp, idx) => {
                        const run = runs.find(r => r.id === inp.runId)
                        const att = attempts.find(a => a.id === inp.attemptId)
                        const logEv = evidence.find(e => e.runId === inp.runId && e.kind === 'log')
                        return (
                          <tr key={idx}>
                            <td><strong>{inp.label}</strong></td>
                            <td className="dsh-exp-num">
                              {inp.missing ? <span style={{ color: '#b45309' }}>缺失（未填零）</span> : `${String(inp.value)}${inp.unit ?? ''}`}
                            </td>
                            <td style={{ fontSize: 12 }}>
                              {run ? (
                                <>
                                  <span className="dsh-exp-code">{run.runKey}</span>
                                  {' · '}
                                  {dict[`config.${run.configVerification}`] ?? run.configVerification}
                                  {att ? ` · 尝试 #${att.attemptNumber}` : ''}
                                </>
                              ) : '无运行记录'}
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                {inp.evidenceId && (
                                  <button
                                    type="button"
                                    className="dsh-exp-btn dsh-exp-btn-xs"
                                    onClick={() => void handleInspectArtifact(inp.evidenceId!)}
                                  >
                                    指标文件
                                  </button>
                                )}
                                {logEv && (
                                  <button
                                    type="button"
                                    className="dsh-exp-btn dsh-exp-btn-xs"
                                    onClick={() => void handleInspectArtifact(logEv.id)}
                                  >
                                    原始日志
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {loadedArtifact && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                  {loadedArtifact.label}（SHA-256: {loadedArtifact.sha256?.slice(0, 14) ?? '—'}…）
                </div>
                <pre className="dsh-exp-pre">{loadedArtifact.content}</pre>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Branch Modal (T08) */}
      {showBranchModal && (
        <div className="dsh-exp-modal-backdrop" onClick={() => setShowBranchModal(false)}>
          <form className="dsh-exp-modal" onClick={e => e.stopPropagation()} onSubmit={handleSubmitBranch}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>从 {experiment.id} v{selectedRevision.version} 创建分支</h3>
              <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setShowBranchModal(false)}>关闭</button>
            </div>
            <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
              原实验记录与报告保持完全不变；新分支保留父版本来源、突出显示差异，且<strong>不继承原执行批准</strong>。
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong>新分支标题</strong>
              <input className="dsh-exp-input" value={branchTitle} onChange={e => setBranchTitle(e.target.value)} required />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong>修改说明</strong>
              <input className="dsh-exp-input" value={branchChangeSummary} onChange={e => setBranchChangeSummary(e.target.value)} required />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong>种子 / 重复清单</strong>
              <input className="dsh-exp-input" value={branchSeeds} onChange={e => setBranchSeeds(e.target.value)} />
            </label>
            {branchParamKey && (
              <div className="dsh-exp-grid-2">
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <strong>调整处理组参数名</strong>
                  <input className="dsh-exp-input" value={branchParamKey} onChange={e => setBranchParamKey(e.target.value)} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <strong>调整后参数值</strong>
                  <input className="dsh-exp-input" value={branchParamValue} onChange={e => setBranchParamValue(e.target.value)} />
                </label>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="dsh-exp-btn" onClick={() => setShowBranchModal(false)}>取消</button>
              <button type="submit" className="dsh-exp-btn dsh-exp-btn-primary" disabled={busy}>创建分支草案</button>
            </div>
          </form>
        </div>
      )}

      {/* Offline Export Preview Modal (PRD Section 5 & T09) */}
      {exportPreview && (
        <div className="dsh-exp-modal-backdrop" onClick={() => setExportPreview(null)}>
          <div className="dsh-exp-modal" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>离线分享包预览 · {exportPreview.suggestedFilename}</h3>
              <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setExportPreview(null)}>关闭</button>
            </div>
            <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
              共 {exportPreview.files.length} 个文件，原始体积约 {formatBytes(exportPreview.totalBytes)}，全部使用相对路径。导出仅保存在本地，不会自动发送。
            </div>
            <div className="dsh-exp-table-wrap">
              <table className="dsh-exp-table">
                <thead>
                  <tr>
                    <th>相对路径</th>
                    <th className="dsh-exp-num">大小</th>
                    <th>SHA-256</th>
                  </tr>
                </thead>
                <tbody>
                  {exportPreview.files.map(f => (
                    <tr key={f.relativePath}>
                      <td><span className="dsh-exp-code">{f.relativePath}</span></td>
                      <td className="dsh-exp-num">{formatBytes(f.sizeBytes)}</td>
                      <td><span className="dsh-exp-code">{f.sha256?.slice(0, 12) ?? '—'}…</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {exportPreview.missingMaterials.length > 0 && (
              <div className="dsh-exp-card dsh-exp-card-warn" style={{ fontSize: 12 }}>
                <strong>缺失复现材料与外部获取说明：</strong>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {exportPreview.missingMaterials.map((m, i) => <li key={i}>{m}</li>)}
                </ul>
              </div>
            )}

            <div className="dsh-exp-card" style={{ fontSize: 12 }}>
              <strong>默认排除项（隐私与体积保护）：</strong>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {exportPreview.excluded.map((ex, i) => (
                  <li key={i}><span className="dsh-exp-code">{ex.target}</span> — {ex.reason}</li>
                ))}
              </ul>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="dsh-exp-btn" onClick={() => setExportPreview(null)}>取消</button>
              <button type="button" className="dsh-exp-btn dsh-exp-btn-primary" disabled={busy} onClick={() => void handleDownloadExport()}>
                确认下载 ZIP
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
