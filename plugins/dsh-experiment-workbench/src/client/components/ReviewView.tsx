/** Versioned proposal review. Field references and comments always retain the original plan path. */
import { reviewAuthorizations } from '../../shared/authorizations.ts'
import { ReviewDocument } from './ReviewDocument.tsx'
import * as React from 'react'
import { workbenchMessages } from '../../shared/locale.ts'
import { scaleEstimatedCost } from '../../shared/plan-utils.ts'
import { formatValuePreview } from '../../shared/ref-format.ts'
import type {
  ExperimentDetailPayload,
  ExperimentPlan,
  JsonValue,
  ReviewThread,
  ReviewThreadKind,
  RevisionDiffSummary,
} from '../../shared/types.ts'
import { workbenchApi, WorkbenchApiError } from '../api.ts'
import { quoteFieldToConversation } from '../composer.ts'
import type { DshClientContext } from '../types.ts'

export interface ReviewViewProps {
  readonly ctx: DshClientContext
  readonly detail: ExperimentDetailPayload
  readonly highlightFieldPath: string | null
  readonly sessionId: string | null
  readonly onUpdated: (detail: ExperimentDetailPayload) => void
  readonly onApprovedSwitchToRun: (detail: ExperimentDetailPayload) => void
  readonly onSelectVersion: (version: number) => void
  readonly onNotify: (msg: string, tone?: 'info' | 'warn' | 'error' | 'success') => void
}

export function ReviewView({
  ctx,
  detail,
  highlightFieldPath,
  sessionId,
  onUpdated,
  onApprovedSwitchToRun,
  onSelectVersion,
  onNotify,
}: ReviewViewProps) {
  const { experiment, revisions, selectedRevision, reviews, approvalGate } = detail
  const plan = selectedRevision.plan
  const versionReviews = reviews.filter(r => r.version === selectedRevision.version)
  const isArchived = experiment.status === 'archived'

  const canEdit = !isArchived && experiment.status !== 'abandoned' && !selectedRevision.frozen && !approvalGate.staleVersion
  const scrollPane = React.useRef<HTMLDivElement>(null)
  const authorizations = React.useMemo(() => reviewAuthorizations(plan), [plan])
  const jumpTo = (selector: string) => {
    const target = scrollPane.current?.querySelector<HTMLElement>(selector)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center' })
  }
  const [confirmation, setConfirmation] = React.useState<{ key: string; ids: string[] }>({ key: '', ids: [] })
  const key = `${experiment.id}:${selectedRevision.version}:${selectedRevision.contentDigest}:${selectedRevision.status}`
  const checked = confirmation.key === key ? confirmation.ids : []
  const complete = authorizations.length > 0 && authorizations.every(item => checked.includes(item.id))
  const toggleAuthorization = (id: string) => setConfirmation({ key, ids: checked.includes(id)
    ? checked.filter(value => value !== id) : [...checked, id] })
  const [busy, setBusy] = React.useState(false)
  const [activeCommentField, setActiveCommentField] = React.useState<{
    fieldPath: string
    fieldLabel: string
    capturedValue: JsonValue
    kind: ReviewThreadKind
  } | null>(null)
  const [commentQuestion, setCommentQuestion] = React.useState('')
  const [commentBlocking, setCommentBlocking] = React.useState(false)
  const [fallbackCopyText, setFallbackCopyText] = React.useState<{ path: string; text: string } | null>(null)

  // Version Diff viewer state
  const [showDiff, setShowDiff] = React.useState(false)
  const [diffFromVersion, setDiffFromVersion] = React.useState<number>(() =>
    Math.max(1, selectedRevision.version - 1),
  )
  const [diffData, setDiffData] = React.useState<RevisionDiffSummary | null>(null)

  // Quick Revision Editor modal (supports T03: e.g. changing 3 seeds -> 5 seeds directly in UI)
  const [showReviseModal, setShowReviseModal] = React.useState(false)
  const [editSeedsText, setEditSeedsText] = React.useState('')
  const [editChangeSummary, setEditChangeSummary] = React.useState('')
  const [editDecisionSummary, setEditDecisionSummary] = React.useState('')
  const [editBatchTimeoutSec, setEditBatchTimeoutSec] = React.useState(3600)

  // Stable approval idempotency key bound to (expId, version, contentDigest) so double-click is strictly idempotent (T04!)
  const approvalIdemKey = React.useMemo(
    () => `approve:${experiment.id}:v${selectedRevision.version}:${selectedRevision.contentDigest.slice(0, 16)}`,
    [experiment.id, selectedRevision.version, selectedRevision.contentDigest],
  )

  React.useEffect(() => {
    setActiveCommentField(null)
    setFallbackCopyText(null)
    setShowReviseModal(false)
    setConfirmation({key: '', ids: []})
    setDiffFromVersion(selectedRevision.version === 1 ? 2 : selectedRevision.version - 1)
    setDiffData(null)
    scrollPane.current?.scrollTo(0, 0)
  }, [key])

  React.useEffect(() => {
    if (highlightFieldPath) scrollPane.current?.querySelector('.dsh-exp-highlight')?.scrollIntoView({block: 'center'})
  }, [highlightFieldPath, key])

  const loadDiff = React.useCallback(async (fromV: number, toV: number) => {
    if (fromV === toV) {
      setDiffData(null)
      return
    }
    try {
      const d = await workbenchApi.diffVersions(experiment.id, fromV, toV)
      setDiffData(d)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '加载版本差异失败', 'error')
    }
  }, [experiment.id, onNotify])

  React.useEffect(() => {
    if (showDiff && diffFromVersion !== selectedRevision.version) {
      void loadDiff(diffFromVersion, selectedRevision.version)
    }
  }, [showDiff, diffFromVersion, selectedRevision.version, loadDiff])

  const handleQuoteField = async (
    fieldPath: string,
    fieldLabel: string,
    value: unknown,
    promptSuffix?: string,
  ) => {
    const res = await quoteFieldToConversation(
      ctx,
      {
        experimentId: experiment.id,
        version: selectedRevision.version,
        fieldPath,
        fieldLabel,
        valuePreview: formatValuePreview(value),
      },
      { sessionId: sessionId ?? experiment.sourceSessionId, promptSuffix },
    )
    if (res.mode === 'inserted') {
      setFallbackCopyText(null)
      onNotify(`已引用「${fieldLabel}」到对话输入框`, 'success')
    } else if (res.mode === 'clipboard') {
      setFallbackCopyText(null)
      onNotify(`当前无法直接插入输入框，已复制字段引用到剪贴板`, 'info')
    } else {
      setFallbackCopyText({path: fieldPath, text: res.copyableText})
      onNotify(`请复制「${fieldLabel}」下方的引用文本到对话`, 'warn')
    }
  }

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeCommentField || !commentQuestion.trim()) return
    setBusy(true)
    try {
      const res = await workbenchApi.addComment({
        experimentId: experiment.id,
        version: selectedRevision.version,
        fieldPath: activeCommentField.fieldPath,
        fieldLabel: activeCommentField.fieldLabel,
        capturedValue: activeCommentField.capturedValue,
        kind: activeCommentField.kind,
        question: commentQuestion.trim(),
        blocking: commentBlocking,
      })
      onUpdated(res.detail)
      setActiveCommentField(null)
      setCommentQuestion('')
      setCommentBlocking(false)
      onNotify(commentBlocking ? '已记录阻塞问题（批准前必须由研究者解除）' : '已记录字段追问', 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '提交追问失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleToggleBlocker = async (thread: ReviewThread, opts: { blocking?: boolean; resolved?: boolean }) => {
    setBusy(true)
    try {
      const res = await workbenchApi.setBlocker(thread.id, opts)
      onUpdated(res.detail)
      onNotify(opts.resolved ? '已解除该阻塞项' : '已更新阻塞状态', 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleResolveScope = async (resolution: 'accepted_narrowed' | 'added_control') => {
    setBusy(true)
    try {
      const next = await workbenchApi.resolveScope(experiment.id, resolution)
      onUpdated(next)
      onNotify(
        resolution === 'accepted_narrowed'
          ? '已接受缩小后的可回答问题，原问题与决策记录已保留'
          : '已创建包含对照组的新版本，请重新审查差异与运行次数',
        'success',
      )
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '处理问题范围失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleApprove = async () => {
    if (busy || !complete || !approvalGate.canApprove || !canEdit) return
    setBusy(true)
    try {
      const res = await workbenchApi.approvePlan({
        experimentId: experiment.id,
        version: selectedRevision.version,
        contentDigest: selectedRevision.contentDigest,
        idempotencyKey: approvalIdemKey,
        confirmedAuthorizations: checked,
        launch: true,
      })
      onUpdated(res.detail)
      if (res.batch) {
        onNotify(
          res.deduplicated
            ? `已复用同一批准批次 ${res.batch.id}（防重复触发）`
            : `已批准 v${selectedRevision.version} 并启动批次 ${res.batch.id}`,
          'success',
        )
        onApprovedSwitchToRun(res.detail)
      } else {
        onNotify(`已批准并冻结 v${selectedRevision.version}（plan-only 模式，未启动执行器）`, 'success')
      }
    } catch (err) {
      if (err instanceof WorkbenchApiError && err.code === 'STALE_REVISION') {
        onNotify('页面版本已过期，正在刷新最新方案，请刷新后重新审查', 'warn')
        try {
          const fresh = await workbenchApi.getExperiment(experiment.id)
          onUpdated(fresh)
        } catch {
          // ignore
        }
      } else {
        onNotify(err instanceof Error ? err.message : '批准失败', 'error')
      }
    } finally {
      setBusy(false)
    }
  }

  const handleOpenReviseModal = () => {
    setEditSeedsText(plan.groupsAndSamples.seeds.join(', '))
    setEditChangeSummary('')
    setEditDecisionSummary(plan.decisionRuleSummary)
    setEditBatchTimeoutSec(plan.budgetAndAuthorization.batchTimeoutSeconds.value)
    setShowReviseModal(true)
  }

  const handleSubmitRevision = async (e: React.FormEvent) => {
    e.preventDefault()
    const rawSeeds = editSeedsText
      .split(/[,，\s]+/)
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => (/^-?\d+$/.test(s) ? Number(s) : s))
    if (rawSeeds.length === 0) {
      onNotify('请至少填写一个种子或重复标识', 'warn')
      return
    }
    const oldRunCount = selectedRevision.plannedRuns.length
    const newRunCount = plan.groupsAndSamples.groups.length * rawSeeds.length
    const scaled = scaleEstimatedCost(plan, oldRunCount, newRunCount)

    const nextPlan: ExperimentPlan = {
      ...plan,
      comparisonSummary: `每组使用 ${rawSeeds.length} 个种子（${rawSeeds.join(', ')}），共 ${plan.groupsAndSamples.groups.length} 组，合计 ${newRunCount} 次运行。`,
      decisionRuleSummary: editDecisionSummary.trim() || plan.decisionRuleSummary,
      costSummary: `预计 ${scaled.min}–${scaled.max} 分钟（随运行次数 ${oldRunCount} → ${newRunCount} 按比例更新），单机串行，批次限时 ${Math.round(editBatchTimeoutSec / 60)} 分钟。`,
      groupsAndSamples: {
        ...plan.groupsAndSamples,
        replicatesPerGroup: rawSeeds.length,
        seeds: rawSeeds,
        plannedRuns: undefined,
      },
      decisionRules: {
        ...plan.decisionRules,
        primaryMetric: {
          ...plan.decisionRules.primaryMetric,
          minCompletePairs: rawSeeds.length,
        },
      },
      budgetAndAuthorization: {
        ...plan.budgetAndAuthorization,
        estimatedDurationMin: scaled.min,
        estimatedDurationMax: scaled.max,
        maxRuns: {
          ...plan.budgetAndAuthorization.maxRuns,
          value: Math.max(plan.budgetAndAuthorization.maxRuns.value, newRunCount),
        },
        batchTimeoutSeconds: {
          ...plan.budgetAndAuthorization.batchTimeoutSeconds,
          value: Math.max(30, Number(editBatchTimeoutSec) || 3600),
        },
      },
    }

    setBusy(true)
    try {
      const res = await workbenchApi.revisePlan({
        experimentId: experiment.id,
        changeSummary: editChangeSummary.trim() || `更新种子清单为 [${rawSeeds.join(', ')}]（总运行 ${oldRunCount} → ${newRunCount} 次）`,
        nextPlan,
        submitForReview: true,
      })
      onUpdated(res.detail)
      setDiffData(res.diff)
      setShowDiff(true)
      setShowReviseModal(false)
      onNotify(`已生成新版本 v${res.detail.selectedRevision.version}（运行次数 ${res.diff.runCountBefore} → ${res.diff.runCountAfter}）`, 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '提交修订失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const renderFieldActionButtons = (
    fieldPath: string,
    fieldLabel: string,
    value: unknown,
  ) => (
    <div className="dsh-exp-field-actions" role="group" aria-label={`${fieldLabel}的审查操作`}>
      {canEdit && <button
        type="button"
        className="dsh-exp-btn dsh-exp-btn-xs"
        onClick={() => {
          setActiveCommentField({
            fieldPath,
            fieldLabel,
            capturedValue: (value ?? null) as JsonValue,
            kind: 'why',
          })
          setCommentQuestion(`为什么「${fieldLabel}」采用当前设定？有什么依据，如果不这样设会改变什么？`)
          setCommentBlocking(false)
        }}
      >
        追问
      </button>}
      <button
        type="button"
        className="dsh-exp-btn dsh-exp-btn-xs"
        onClick={() => void handleQuoteField(fieldPath, fieldLabel, value)}
      >
        引用到对话
      </button>
      {canEdit && (
        <button
          type="button"
          className="dsh-exp-btn dsh-exp-btn-xs"
          onClick={() => {
            setActiveCommentField({
              fieldPath,
              fieldLabel,
              capturedValue: (value ?? null) as JsonValue,
              kind: 'suggestion',
            })
            setCommentQuestion(`建议修改「${fieldLabel}」：`)
            setCommentBlocking(true)
          }}
        >
          建议修改
        </button>
      )}
    </div>
  )

  const renderFieldThreads = (fieldPath: string) => {
    const fieldThreads = versionReviews.filter(r => r.fieldPath === fieldPath)
    if (fieldThreads.length === 0) return null
    return (
      <>
        {fieldThreads.map(thread => (
          <div
            key={thread.id}
            className={`dsh-exp-thread ${thread.blocking && !thread.resolved ? 'blocking' : ''} ${thread.resolved ? 'resolved' : ''}`}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <div>
                <strong>{thread.createdBy === 'researcher' ? '研究者' : 'Agent'}</strong>
                <span className="dsh-exp-muted"> · v{thread.version} · </span>
                {thread.blocking && !thread.resolved && <span className="dsh-exp-badge dsh-exp-badge-danger">批准前必须解决</span>}
                {thread.blocking && thread.resolved && <span className="dsh-exp-badge dsh-exp-badge-success">研究者已解除</span>}
              </div>
              {thread.blocking && !thread.resolved && canEdit && (
                <button
                  type="button"
                  className="dsh-exp-btn dsh-exp-btn-xs"
                  disabled={busy}
                  onClick={() => void handleToggleBlocker(thread, { resolved: true })}
                >
                  解除阻塞
                </button>
              )}
              {!thread.blocking && !thread.resolved && canEdit && (
                <button
                  type="button"
                  className="dsh-exp-btn dsh-exp-btn-xs"
                  disabled={busy}
                  onClick={() => void handleToggleBlocker(thread, { blocking: true })}
                >
                  标为批准前必须解决
                </button>
              )}
            </div>
            <div style={{ marginTop: 4 }}>{thread.question}</div>
            {thread.answer && (
              <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px dashed var(--dsw-alias-border-l2)' }}>
                <strong>{thread.answeredBy === 'agent' ? 'Agent 答复' : '补充答复'}：</strong>
                <span>{thread.answer}</span>
              </div>
            )}
          </div>
        ))}
      </>
    )
  }

  const renderComment = (fieldPath: string) => (
    <>
        {activeCommentField?.fieldPath === fieldPath && (
          <form className="dsh-exp-card dsh-exp-card-info" onSubmit={handleSubmitComment}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>
                对 v{selectedRevision.version} 字段「{activeCommentField.fieldLabel}」发起追问
              </strong>
              <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setActiveCommentField(null)}>
                取消
              </button>
            </div>
            <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
              字段路径：<span className="dsh-exp-code">{activeCommentField.fieldPath}</span> ｜ 当时值：{formatValuePreview(activeCommentField.capturedValue)}
            </div>
            <textarea
              className="dsh-exp-textarea"
              autoFocus
              aria-label="追问或修改建议"
              value={commentQuestion}
              onChange={e => setCommentQuestion(e.target.value)}
              placeholder="输入你的追问或修改建议…"
              required
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={commentBlocking}
                  onChange={e => setCommentBlocking(e.target.checked)}
                />
                <span>标为「批准前必须解决」（仅研究者本人可解除）</span>
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="dsh-exp-btn dsh-exp-btn-sm"
                  onClick={() => void handleQuoteField(
                    activeCommentField.fieldPath,
                    activeCommentField.fieldLabel,
                    activeCommentField.capturedValue,
                    commentQuestion,
                  )}
                >
                  同时引用到对话
                </button>
                <button type="submit" className="dsh-exp-btn dsh-exp-btn-primary dsh-exp-btn-sm" disabled={busy}>
                  保存追问
                </button>
              </div>
            </div>
          </form>
        )}
    </>
  )

  const renderField = (path: string, label: string, value: unknown, body: React.ReactNode, mode = 'row') => (
    <div data-field={path} className={`dsh-exp-paragraph dsh-exp-${mode}${highlightFieldPath === path ? ' dsh-exp-highlight' : ''}`}>
      <div className="dsh-exp-field-label">{label}</div>
      <div className="dsh-exp-field-body">{body}</div>
      {renderFieldActionButtons(path, label, value)}
      <div className="dsh-exp-annotations">
        {renderComment(path)}
        {fallbackCopyText?.path === path && <div>
          <textarea className="dsh-exp-textarea" autoFocus readOnly aria-label="可复制的字段引用" onFocus={e => e.target.select()} value={fallbackCopyText.text} />
          <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setFallbackCopyText(null)}>关闭引用</button>
        </div>}
        {renderFieldThreads(path)}
      </div>
    </div>
  )

  const isPlanOnly = plan.executionManifest.adapter === 'plan-only'
  const runCount = selectedRevision.plannedRuns.length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0 }}>
      <div className="dsh-exp-body dsh-exp-review-scroll" ref={scrollPane}>
        <div className="dsh-exp-proposal">
        {/* Version & Lineage Bar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div className="dsh-exp-version">
            <label style={{ fontSize: 12 }} className="dsh-exp-muted">版本：</label>
            <select
              className="dsh-exp-select"
              aria-label="方案版本"
              disabled={busy}
              value={selectedRevision.version}
              onChange={e => onSelectVersion(Number(e.target.value))}
            >
              {revisions.map(r => (
                <option key={r.id} value={r.version}>
                  v{r.version} · {(workbenchMessages.zh as Record<string, string>)[`status.${r.status}`] ?? r.status}
                  {r.frozen ? '（已冻结）' : ''} ({r.plannedRuns.length} 次)
                </option>
              ))}
            </select>
            {revisions.length > 1 && (
              <button
                type="button"
                className="dsh-exp-btn dsh-exp-btn-sm"
                onClick={() => setShowDiff(v => !v)}
              >
                {showDiff ? '收起版本差异' : `查看版本差异（共 ${revisions.length} 版）`}
              </button>
            )}
            {!isArchived && !approvalGate.staleVersion && (
              <button
                type="button"
                className="dsh-exp-btn dsh-exp-btn-sm"
                onClick={handleOpenReviseModal}
              >
                修订方案 / 调整种子数
              </button>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {experiment.parentExperimentId && (
              <span className="dsh-exp-badge dsh-exp-badge-info">
                {experiment.branchKind === 'reproduce' ? '复现自' : '分支自'} {experiment.parentExperimentId} v{experiment.parentVersion}（未继承批准）
              </span>
            )}
            <span className="dsh-exp-code" title="方案内容 SHA-256 摘要">
              摘要 {selectedRevision.contentDigest.slice(0, 12)}
            </span>
          </div>
        </div>

        {/* Version Diff Panel (PRD Section 3.3 & T03) */}
        {showDiff && revisions.length > 1 && (
          <div className="dsh-exp-card dsh-exp-card-info">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong>版本差异对比</strong>
                <select
                  className="dsh-exp-select"
                  value={diffFromVersion}
                  onChange={e => setDiffFromVersion(Number(e.target.value))}
                >
                  {revisions
                    .filter(r => r.version !== selectedRevision.version)
                    .map(r => (
                      <option key={r.id} value={r.version}>v{r.version}</option>
                    ))}
                </select>
                <span>→ v{selectedRevision.version}</span>
              </div>
              <span className="dsh-exp-muted" style={{ fontSize: 12 }}>
                修订说明：{selectedRevision.changeSummary}
              </span>
            </div>

            {diffData && (
              <>
                <div className="dsh-exp-grid-3" style={{ fontSize: 12.5 }}>
                  <div>
                    <span className="dsh-exp-muted">运行次数变化：</span>
                    <strong>{diffData.runCountBefore} → {diffData.runCountAfter} 次</strong>
                  </div>
                  <div>
                    <span className="dsh-exp-muted">预计耗时变化：</span>
                    <strong>{diffData.estimatedMinBefore}–{diffData.estimatedMaxBefore} → {diffData.estimatedMinAfter}–{diffData.estimatedMaxAfter} 分钟</strong>
                  </div>
                  <div>
                    <span className="dsh-exp-muted">原版本固定评论：</span>
                    <strong>{diffData.oldVersionCommentsCount} 条（保留在 v{diffData.fromVersion}）</strong>
                  </div>
                </div>
                {diffData.fieldDiffs.length === 0 ? (
                  <div className="dsh-exp-muted">两版本字段无实质变化。</div>
                ) : (
                  <div className="dsh-exp-table-wrap">
                    <table className="dsh-exp-table">
                      <thead>
                        <tr>
                          <th>字段</th>
                          <th>v{diffData.fromVersion} 旧值</th>
                          <th>v{diffData.toVersion} 新值</th>
                        </tr>
                      </thead>
                      <tbody>
                        {diffData.fieldDiffs.map(fd => (
                          <tr key={fd.fieldPath}>
                            <td>
                              <strong>{fd.fieldLabel}</strong>
                              <div className="dsh-exp-muted" style={{ fontSize: 11 }}>{fd.fieldPath}</div>
                            </td>
                            <td><span className="dsh-exp-diff-old">{formatValuePreview(fd.oldValue)}</span></td>
                            <td><span className="dsh-exp-diff-new">{formatValuePreview(fd.newValue)}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <ReviewDocument key={key} ctx={ctx} detail={detail} field={renderField}
          canEdit={canEdit && !busy} resolveScope={handleResolveScope}
          authorizations={authorizations} checked={checked} onCheck={toggleAuthorization} />
        </div>
      </div>

      {/* Sticky Bottom Action Bar (PRD Section 3.2) */}
      <div className="dsh-exp-footer-bar dsh-exp-review-footer">
        <div style={{ flex: '1 1 180px', minWidth: 0 }}>
          {canEdit && selectedRevision.status === 'in_review' && (
            <div className="dsh-exp-progress" aria-live="polite">
              {approvalGate.scopeMismatchUnresolved && <button type="button" className="dsh-exp-link" onClick={() => jumpTo('.dsh-exp-scope button')}>确认研究范围</button>}
              {approvalGate.unresolvedBlockers.length > 0 && (
                <button className="dsh-exp-link" type="button" onClick={() => jumpTo('.dsh-exp-thread.blocking button')}>
                  {approvalGate.unresolvedBlockers.length} 项阻塞问题
                </button>
              )}
              <button className="dsh-exp-link" type="button" onClick={() => jumpTo(complete ? '[data-authorizations] input' : '[data-authorizations] input:not(:checked)')}>
                {complete ? '已确认授权' : '前往确认授权'} {checked.length}/{authorizations.length}
              </button>
            </div>
          )}
          {!approvalGate.canApprove && approvalGate.reasons.length > 0 ? (
            <div className="dsh-exp-review-warning">
              <strong>当前不可批准：</strong>{approvalGate.reasons.join('；')}
            </div>
          ) : (
            <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
              批准将绑定当前页面版本 v{selectedRevision.version}（摘要 {selectedRevision.contentDigest.slice(0, 10)}）并冻结快照。
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {selectedRevision.status === 'draft' && canEdit && (
            <button
              type="button"
              className="dsh-exp-btn dsh-exp-btn-primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  const next = await workbenchApi.submitForReview(experiment.id)
                  onUpdated(next)
                  onNotify('已提交进入待审查状态', 'success')
                } catch (err) {
                  onNotify(err instanceof Error ? err.message : '提交审查失败', 'error')
                } finally {
                  setBusy(false)
                }
              }}
            >
              提交审查
            </button>
          )}
          <button
            type="button"
            className="dsh-exp-btn dsh-exp-btn-primary"
            disabled={busy || !canEdit || !approvalGate.canApprove || !complete}
            title={approvalGate.canApprove ? (complete ? '研究者批准当前版本' : '请先逐项确认授权清单') : approvalGate.reasons.join('\n')}
            onClick={() => void handleApprove()}
          >
            {isPlanOnly ? `批准并冻结方案（${runCount} 次计划，不启动执行）` : `批准并运行 ${runCount} 次`}
          </button>
          <button
            type="button"
            className="dsh-exp-btn"
            disabled={busy || !canEdit}
            onClick={async () => {
              const reason = window.prompt('请输入要求修改的意见：', '请根据审查意见补充修改并提交新版本')
              if (reason === null) return
              setBusy(true)
              try {
                const next = await workbenchApi.requestChanges(experiment.id, reason)
                onUpdated(next)
                onNotify('已退回要求修改', 'info')
              } catch (err) {
                onNotify(err instanceof Error ? err.message : '操作失败', 'error')
              } finally {
                setBusy(false)
              }
            }}
          >
            要求修改
          </button>
          <button
            type="button"
            className="dsh-exp-btn"
            disabled={busy || !canEdit}
            onClick={async () => {
              setBusy(true)
              try {
                const next = await workbenchApi.saveDraft(experiment.id)
                onUpdated(next)
                onNotify('已暂存为草案', 'info')
              } catch (err) {
                onNotify(err instanceof Error ? err.message : '暂存失败', 'error')
              } finally {
                setBusy(false)
              }
            }}
          >
            暂存
          </button>
          <button
            type="button"
            className="dsh-exp-btn dsh-exp-btn-danger"
            disabled={busy || !canEdit}
            onClick={async () => {
              const reason = window.prompt('确认放弃该实验？可填写原因：', '研究者决定放弃')
              if (reason === null) return
              setBusy(true)
              try {
                const next = await workbenchApi.abandon(experiment.id, reason)
                onUpdated(next)
                onNotify('已放弃该实验', 'warn')
              } catch (err) {
                onNotify(err instanceof Error ? err.message : '放弃失败', 'error')
              } finally {
                setBusy(false)
              }
            }}
          >
            放弃
          </button>
        </div>
      </div>

      {/* Quick Revision Modal (T03: change seeds / timeout / rule -> new version + diff!) */}
      {showReviseModal && (
        <div className="dsh-exp-modal-backdrop" onClick={() => setShowReviseModal(false)}>
          <form className="dsh-exp-modal" onClick={e => e.stopPropagation()} onSubmit={handleSubmitRevision}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>提交新版本（当前 v{selectedRevision.version} → v{experiment.currentVersion + 1}）</h3>
              <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setShowReviseModal(false)}>关闭</button>
            </div>
            <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
              提交修订后将自动展开新的运行清单、更新耗时估算并展示版本差异；旧版本评论仍固定在原版本上。
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong>随机种子 / 重复清单（逗号分隔，例如 11, 22, 33, 44, 55）</strong>
              <input
                className="dsh-exp-input"
                value={editSeedsText}
                onChange={e => setEditSeedsText(e.target.value)}
                required
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong>批次硬性超时上限（秒）</strong>
              <input
                type="number"
                className="dsh-exp-input"
                value={editBatchTimeoutSec}
                onChange={e => setEditBatchTimeoutSec(Number(e.target.value))}
                min={30}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong>判断规则摘要</strong>
              <textarea
                className="dsh-exp-textarea"
                value={editDecisionSummary}
                onChange={e => setEditDecisionSummary(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong>本次修订理由</strong>
              <input
                className="dsh-exp-input"
                value={editChangeSummary}
                onChange={e => setEditChangeSummary(e.target.value)}
                placeholder="例如：追问后将每组种子由 3 个扩充至 5 个"
                required
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="dsh-exp-btn" onClick={() => setShowReviseModal(false)}>取消</button>
              <button type="submit" className="dsh-exp-btn dsh-exp-btn-primary" disabled={busy}>生成新版本并查看差异</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
