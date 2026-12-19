/**
 * Run Monitor View (PRD Sections 4.1, 4.2, 4.3 & T05–T06).
 *
 * Fixed top header: current group, run index, succeeded/failed/pending counts, elapsed time,
 * remaining budget, last heartbeat, and `事前已批准` badge.
 * Three clean panels below:
 * 1. 正在做什么 (purpose + side-by-side planned vs effective params with "程序内未核实" guard)
 * 2. 观察到了什么 (group metrics table + provisional marker + expandable raw logs)
 * 3. 发生了什么变化 (chronological anomalies/actions + Pause Queue + Immediate Stop)
 */
import * as React from 'react'
import { workbenchMessages } from '../../shared/locale.ts'
import { formatNumber } from '../../shared/metrics.ts'
import type { ConfigVerificationStatus, ExperimentDetailPayload } from '../../shared/types.ts'
import { workbenchApi } from '../api.ts'

export interface RunViewProps {
  readonly detail: ExperimentDetailPayload
  readonly onUpdated: (detail: ExperimentDetailPayload) => void
  readonly onSwitchToReport: () => void
  readonly onNotify: (msg: string, tone?: 'info' | 'warn' | 'error' | 'success') => void
}

function formatDurationSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return m > 0 ? `${m}分${String(r).padStart(2, '0')}秒` : `${r}秒`
}

function configBadge(status: ConfigVerificationStatus) {
  const dict = workbenchMessages.zh as Record<string, string>
  const label = dict[`config.${status}`] ?? status
  const cls = status === 'verified_match'
    ? 'dsh-exp-badge dsh-exp-badge-success'
    : status === 'mismatch'
      ? 'dsh-exp-badge dsh-exp-badge-danger'
      : 'dsh-exp-badge dsh-exp-badge-warn'
  return <span className={cls}>{label}</span>
}

export function RunView({ detail, onUpdated, onSwitchToReport, onNotify }: RunViewProps) {
  const { activeBatch, runs, attempts, events, selectedRevision } = detail
  const [busy, setBusy] = React.useState(false)
  const [nowMs, setNowMs] = React.useState(() => Date.now())
  const [expandedRunLog, setExpandedRunLog] = React.useState<string | null>(null)
  const [verifyFindings, setVerifyFindings] = React.useState<string[] | null>(null)

  React.useEffect(() => {
    if (activeBatch?.status !== 'running') return
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [activeBatch?.status])

  if (!activeBatch) {
    return (
      <div className="dsh-exp-body">
        <div className="dsh-exp-card">
          <h3 style={{ margin: 0 }}>尚无运行中的批次</h3>
          <div className="dsh-exp-muted">
            请先在「方案审查」页面完成核对并由研究者点击批准，工作台才会创建并启动受托管的串行批次。
          </div>
        </div>
      </div>
    )
  }

  const dict = workbenchMessages.zh as Record<string, string>
  const pm = selectedRevision.plan.decisionRules.primaryMetric
  const budgetTimeoutSec = selectedRevision.plan.budgetAndAuthorization.batchTimeoutSeconds.value
  const startMs = activeBatch.startedAt ? Date.parse(activeBatch.startedAt) : null
  const endMs = activeBatch.endedAt ? Date.parse(activeBatch.endedAt) : null
  const elapsedSec = startMs ? ((endMs ?? nowMs) - startMs) / 1000 : 0
  const remainingSec = Math.max(0, budgetTimeoutSec - elapsedSec)

  const currentRun = runs.find(r => r.status === 'running')
    ?? runs.find(r => r.status === 'pending')
    ?? runs[runs.length - 1]
    ?? null
  const succeededCount = runs.filter(r => r.status === 'succeeded').length
  const failedCount = runs.filter(r => r.status === 'failed' || r.status === 'stopped').length
  const pendingCount = runs.filter(r => r.status === 'pending' || r.status === 'running').length

  const isRunning = activeBatch.status === 'running'
  const isTerminal = ['completed', 'partially_completed', 'failed', 'stopped'].includes(activeBatch.status)

  const handlePauseQueue = async () => {
    setBusy(true)
    try {
      const next = await workbenchApi.pauseQueue(activeBatch.id)
      onUpdated(next)
      onNotify('已请求「本次结束后暂停队列」', 'info')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '暂停队列失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleStopBatch = async () => {
    setBusy(true)
    try {
      const next = await workbenchApi.stopBatch(activeBatch.id)
      onUpdated(next)
      onNotify('进程已确认退出，批次已停止（已完成数据已保留）', 'warn')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '停止批次失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleVerify = async () => {
    setBusy(true)
    try {
      const res = await workbenchApi.verifyBatch(activeBatch.id)
      setVerifyFindings(res.findings)
      onUpdated(res.detail)
      onNotify('已完成执行器与磁盘产物核对', 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '核对失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  // Group metric table for Panel 2 ("观察到了什么")
  const groupStats = selectedRevision.plan.groupsAndSamples.groups.map(group => {
    const gRuns = runs.filter(r => r.groupId === group.id)
    const vals = gRuns
      .filter(r => r.status === 'succeeded' && typeof r.metrics?.[pm.key] === 'number')
      .map(r => r.metrics![pm.key] as number)
    const mean = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : null
    const incomplete = gRuns.filter(r => r.status !== 'succeeded').length
    return { group, gRuns, vals, mean, incomplete }
  })

  const batchEvents = events.filter(ev => ev.batchId === activeBatch.id || ev.eventType.startsWith('batch.') || ev.eventType.startsWith('deviation.') || ev.eventType.startsWith('run.'))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0 }}>
      {/* Fixed Top Status Strip (PRD Section 4.2) */}
      <div className="dsh-exp-topbar">
        <div className="dsh-exp-topbar-left">
          <strong>{activeBatch.id}</strong>
          <span className={`dsh-exp-badge ${activeBatch.status === 'completed' ? 'dsh-exp-badge-success' : activeBatch.status === 'needs_verification' || activeBatch.status === 'failed' ? 'dsh-exp-badge-danger' : 'dsh-exp-badge-info'}`}>
            {dict[`batch.${activeBatch.status}`] ?? activeBatch.status}
          </span>
          {activeBatch.preApprovedBadge && (
            <span className="dsh-exp-badge dsh-exp-badge-success" title="由实验工作台研究者显式批准并核对快照">
              事前已批准
            </span>
          )}
          {currentRun && (
            <span className="dsh-exp-muted">
              当前：{currentRun.groupName} · #{currentRun.runIndex}/{runs.length}
            </span>
          )}
        </div>
        <div className="dsh-exp-topbar-right" style={{ fontSize: 12 }}>
          <span>成功 <strong>{succeededCount}</strong> / 失败 <strong>{failedCount}</strong> / 待运行 <strong>{pendingCount}</strong></span>
          <span>｜ 已用 <strong>{formatDurationSec(elapsedSec)}</strong></span>
          <span>｜ 预算余量 <strong>{formatDurationSec(remainingSec)}</strong></span>
          {activeBatch.lastHeartbeatAt && (
            <span className="dsh-exp-muted">｜ 心跳 {activeBatch.lastHeartbeatAt.slice(11, 19)}</span>
          )}
          {isTerminal && (
            <button type="button" className="dsh-exp-btn dsh-exp-btn-primary dsh-exp-btn-sm" onClick={onSwitchToReport}>
              查看证据报告
            </button>
          )}
        </div>
      </div>

      <div className="dsh-exp-body">
        {/* Preflight Blocked Banner (T05!) */}
        {activeBatch.preflightStatus === 'blocked' && (
          <div className="dsh-exp-card dsh-exp-card-danger">
            <strong>启动前快照核对拦截（0 次运行已启动）</strong>
            <div>{activeBatch.exitReason}</div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
              {activeBatch.preflightDiffs.map((diff, idx) => (
                <li key={idx}>
                  <strong>{diff.message}</strong>
                  <div className="dsh-exp-muted">
                    受影响运行：{diff.affectedRunKeys.join(', ')}
                    {diff.expected ? ` ｜ 批准摘要：${diff.expected.slice(0, 12)}…` : ''}
                    {diff.actual ? ` ｜ 当前摘要：${diff.actual.slice(0, 12)}…` : ' ｜ 当前缺失'}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Needs Verification Banner (PRD Section 4.3 & T06) */}
        {activeBatch.status === 'needs_verification' && (
          <div className="dsh-exp-card dsh-exp-card-danger">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <strong>状态待核实（插件重启或心跳丢失）</strong>
                <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
                  工作台不会自动重跑或推断完成，请先核对执行器进程与磁盘产物。
                </div>
              </div>
              <button
                type="button"
                className="dsh-exp-btn dsh-exp-btn-primary dsh-exp-btn-sm"
                disabled={busy}
                onClick={() => void handleVerify()}
              >
                核对执行器与产物
              </button>
            </div>
            {verifyFindings && verifyFindings.length > 0 && (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
                {verifyFindings.map((f, i) => <li key={i}>{f}</li>)}
              </ul>
            )}
          </div>
        )}

        {/* Panel 1: 正在做什么 (Planned vs Effective Config side-by-side) */}
        <div className="dsh-exp-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 14 }}>1. 正在做什么</h3>
            {currentRun && configBadge(currentRun.configVerification)}
          </div>
          {currentRun ? (
            <>
              <div>
                <strong>当前步骤：</strong>#{currentRun.runIndex} {currentRun.runKey} — {currentRun.purpose}
              </div>
              <div className="dsh-exp-grid-2">
                <div>
                  <div className="dsh-exp-muted" style={{ fontSize: 12, marginBottom: 4 }}>计划参数（来自批准冻结快照）</div>
                  <pre className="dsh-exp-pre">{JSON.stringify(currentRun.plannedParams, null, 2)}</pre>
                </div>
                <div>
                  <div className="dsh-exp-muted" style={{ fontSize: 12, marginBottom: 4 }}>
                    实测参数（由实验程序回报）
                  </div>
                  {currentRun.effectiveParams ? (
                    <pre className="dsh-exp-pre">{JSON.stringify(currentRun.effectiveParams, null, 2)}</pre>
                  ) : (
                    <div className="dsh-exp-card dsh-exp-card-warn" style={{ fontSize: 12 }}>
                      {currentRun.configVerification === 'unverified_in_program'
                        ? '程序内未核实：仅掌握启动参数，程序未回报实际生效配置（禁止显示「完全一致」）。'
                        : '等待实验程序回报实际生效配置…'}
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="dsh-exp-muted">无运行项。</div>
          )}
        </div>

        {/* Panel 2: 观察到了什么 (Metrics Table + Provisional Badge + Expandable Logs) */}
        <div className="dsh-exp-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 14 }}>2. 观察到了什么（主指标：{pm.name}，单位：{pm.unit}）</h3>
            {isRunning && <span className="dsh-exp-badge dsh-exp-badge-warn">运行中 · 临时结果</span>}
          </div>

          <div className="dsh-exp-table-wrap">
            <table className="dsh-exp-table">
              <thead>
                <tr>
                  <th>分组</th>
                  <th className="dsh-exp-num">已完成样本</th>
                  <th className="dsh-exp-num">未完成项</th>
                  <th className="dsh-exp-num">当前均值（{pm.unit}）</th>
                  <th>单次观测明细</th>
                </tr>
              </thead>
              <tbody>
                {groupStats.map(({ group, gRuns, vals, mean, incomplete }) => (
                  <tr key={group.id}>
                    <td><strong>{group.name}</strong></td>
                    <td className="dsh-exp-num">{vals.length}</td>
                    <td className="dsh-exp-num">{incomplete}</td>
                    <td className="dsh-exp-num">{formatNumber(mean)}</td>
                    <td>
                      {gRuns.map(r => (
                        <span key={r.id} style={{ display: 'inline-block', marginRight: 8, fontSize: 12 }}>
                          {r.seed ?? r.unitId}:{' '}
                          <strong>
                            {r.status === 'succeeded' && typeof r.metrics?.[pm.key] === 'number'
                              ? `${formatNumber(r.metrics[pm.key] as number)}${pm.unit}`
                              : (dict[`run.${r.status}`] ?? r.status)}
                          </strong>
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ fontWeight: 600, fontSize: 12.5, marginTop: 4 }}>每次运行明细与原始日志</div>
          <div className="dsh-exp-table-wrap">
            <table className="dsh-exp-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Run Key</th>
                  <th>状态</th>
                  <th>配置核对</th>
                  <th className="dsh-exp-num">尝试次数</th>
                  <th className="dsh-exp-num">{pm.name}</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {runs.map(run => {
                  const runAttempts = attempts.filter(a => a.runId === run.id)
                  const isExpanded = expandedRunLog === run.id
                  return (
                    <React.Fragment key={run.id}>
                      <tr>
                        <td>{run.runIndex}</td>
                        <td><span className="dsh-exp-code">{run.runKey}</span></td>
                        <td>
                          <span className={`dsh-exp-badge ${run.status === 'succeeded' ? 'dsh-exp-badge-success' : run.status === 'failed' || run.status === 'excluded' ? 'dsh-exp-badge-danger' : 'dsh-exp-badge-info'}`}>
                            {dict[`run.${run.status}`] ?? run.status}
                          </span>
                        </td>
                        <td>{configBadge(run.configVerification)}</td>
                        <td className="dsh-exp-num">{runAttempts.length}</td>
                        <td className="dsh-exp-num">
                          {run.status === 'succeeded' && typeof run.metrics?.[pm.key] === 'number'
                            ? `${formatNumber(run.metrics[pm.key] as number)}${pm.unit}`
                            : '—'}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="dsh-exp-btn dsh-exp-btn-xs"
                            onClick={() => setExpandedRunLog(isExpanded ? null : run.id)}
                          >
                            {isExpanded ? '收起日志' : '展开日志'}
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={7}>
                            {runAttempts.length === 0 ? (
                              <div className="dsh-exp-muted">尚未产生进程尝试日志。</div>
                            ) : (
                              runAttempts.map(att => (
                                <div key={att.id} style={{ marginBottom: 8 }}>
                                  <div style={{ fontSize: 12, marginBottom: 4 }}>
                                    <strong>尝试 #{att.attemptNumber}</strong> ({att.status})
                                    {att.pid ? ` · PID ${att.pid}` : ''}
                                    {att.exitCode !== null ? ` · exit=${att.exitCode}` : ''}
                                    {att.exitReason ? ` · ${att.exitReason}` : ''}
                                  </div>
                                  <pre className="dsh-exp-pre">
                                    {`[STDOUT]\n${att.stdoutTail || '(empty)'}\n\n[STDERR]\n${att.stderrTail || '(empty)'}`}
                                  </pre>
                                </div>
                              ))
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Panel 3: 发生了什么变化 (Timeline + Pause Queue + Immediate Stop) */}
        <div className="dsh-exp-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: 14 }}>3. 发生了什么变化</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="dsh-exp-btn dsh-exp-btn-sm"
                disabled={busy || !isRunning || Boolean(activeBatch.pauseQueueRequestedAt)}
                onClick={() => void handlePauseQueue()}
              >
                {activeBatch.pauseQueueRequestedAt ? '已请求本次结束后暂停' : '本次结束后暂停队列'}
              </button>
              <button
                type="button"
                className="dsh-exp-btn dsh-exp-btn-danger dsh-exp-btn-sm"
                disabled={busy || isTerminal}
                onClick={() => void handleStopBatch()}
              >
                {busy && activeBatch.stopRequestedAt ? '正在确认进程退出…' : '立即停止批次'}
              </button>
            </div>
          </div>

          {activeBatch.exitReason && (
            <div className="dsh-exp-muted" style={{ fontSize: 12.5 }}>
              <strong>批次状态说明：</strong>{activeBatch.exitReason}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {batchEvents.length === 0 ? (
              <div className="dsh-exp-muted">暂无事件记录。</div>
            ) : (
              batchEvents.slice(0, 40).map(ev => (
                <div key={ev.id} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 12, borderBottom: '1px solid rgba(128,128,128,0.12)', paddingBottom: 5 }}>
                  <span className="dsh-exp-muted" style={{ flexShrink: 0 }}>{ev.timestamp.slice(11, 19)}</span>
                  <span className="dsh-exp-badge">{ev.actor}</span>
                  <span className="dsh-exp-code">{ev.eventType}</span>
                  <span style={{ minWidth: 0 }}>{ev.summary}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
