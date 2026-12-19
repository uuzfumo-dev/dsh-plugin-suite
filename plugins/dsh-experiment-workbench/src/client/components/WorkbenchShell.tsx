/**
 * Root Workbench Shell shared by both:
 * 1. Global full-width panel (`main[key="experiments"]`, with "返回对话" restoring chat scrollTop)
 * 2. Right-sidebar docked/floating tab (`sidebar.right.pane.tab`, side-by-side with chat)
 */
import * as React from 'react'
import { workbenchMessages } from '../../shared/locale.ts'
import type { ExperimentDetailPayload, ExperimentListItem, HostCoverageInfo } from '../../shared/types.ts'
import { workbenchApi } from '../api.ts'
import { WorkbenchIcon } from '../icons.tsx'
import {
  getWorkbenchNavState,
  returnToConversation,
  setWorkbenchSelection,
  subscribeWorkbenchNav,
  type WorkbenchTabView,
} from '../navigation.ts'
import type { DshClientContext } from '../types.ts'
import { ReportView } from './ReportView.tsx'
import { ReviewView } from './ReviewView.tsx'
import { RunView } from './RunView.tsx'

export interface WorkbenchShellProps {
  readonly ctx: DshClientContext
  readonly mode: 'main' | 'sidebar'
  readonly sessionId?: string | null
  readonly initialParams?: {
    readonly experimentId?: string | null
    readonly version?: number | null
    readonly view?: WorkbenchTabView
    readonly highlightFieldPath?: string | null
  }
}

export function WorkbenchShell({ ctx, mode, sessionId, initialParams }: WorkbenchShellProps) {
  const dict = workbenchMessages.zh as Record<string, string>
  const [nav, setNav] = React.useState(() => getWorkbenchNavState())
  const [items, setItems] = React.useState<ExperimentListItem[]>([])
  const [hostCoverage, setHostCoverage] = React.useState<HostCoverageInfo | null>(null)
  const [detail, setDetail] = React.useState<ExperimentDetailPayload | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [toast, setToast] = React.useState<{ msg: string; tone: 'info' | 'warn' | 'error' | 'success' } | null>(null)

  // Filters for Experiment List (PRD Section 3.1)
  const [projectFilter, setProjectFilter] = React.useState('all')
  const [statusFilter, setStatusFilter] = React.useState('all')
  const [queryText, setQueryText] = React.useState('')

  const notify = React.useCallback((msg: string, tone: 'info' | 'warn' | 'error' | 'success' = 'info') => {
    setToast({ msg, tone })
  }, [])

  React.useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  React.useEffect(() => subscribeWorkbenchNav(() => setNav(getWorkbenchNavState())), [])

  React.useEffect(() => {
    if (initialParams?.experimentId) {
      setWorkbenchSelection({
        experimentId: initialParams.experimentId,
        version: initialParams.version ?? null,
        view: initialParams.view ?? 'review',
        highlightFieldPath: initialParams.highlightFieldPath ?? null,
      })
    }
  }, [initialParams?.experimentId, initialParams?.version, initialParams?.view, initialParams?.highlightFieldPath])

  const loadList = React.useCallback(async () => {
    try {
      const res = await workbenchApi.listExperiments({
        project: projectFilter !== 'all' ? projectFilter : undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        query: queryText.trim() || undefined,
      })
      setItems(res.items)
      setHostCoverage(res.hostCoverage)
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载实验列表失败', 'error')
    }
  }, [projectFilter, statusFilter, queryText, notify])

  const loadDetail = React.useCallback(async (expId: string, version?: number | null) => {
    setLoading(true)
    try {
      const d = await workbenchApi.getExperiment(expId, version ?? undefined)
      setDetail(d)
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载实验详情失败', 'error')
    } finally {
      setLoading(false)
    }
  }, [notify])

  React.useEffect(() => {
    void loadList()
  }, [loadList])

  React.useEffect(() => {
    if (nav.experimentId) {
      void loadDetail(nav.experimentId, nav.version)
    } else {
      setDetail(null)
    }
  }, [nav.experimentId, nav.version, nav.revisionCounter, loadDetail])

  // Poll live status while an experiment batch is running or pending
  React.useEffect(() => {
    const batchStatus = detail?.activeBatch?.status
    if (!detail || (batchStatus !== 'running' && batchStatus !== 'pending')) return
    const timer = setInterval(() => {
      void workbenchApi.getExperiment(detail.experiment.id, detail.selectedRevision.version, detail.activeBatch?.id)
        .then(fresh => {
          setDetail(fresh)
          if (fresh.activeBatch?.status !== 'running' && fresh.activeBatch?.status !== 'pending') {
            void loadList()
          }
        })
        .catch(() => {})
    }, 1000)
    return () => clearInterval(timer)
  }, [detail?.experiment.id, detail?.selectedRevision.version, detail?.activeBatch?.id, detail?.activeBatch?.status, loadList])

  const handleOpenExperiment = (experimentId: string, view: WorkbenchTabView = 'review', version?: number | null) => {
    setWorkbenchSelection({
      experimentId,
      version: version ?? null,
      view,
      highlightFieldPath: null,
    })
  }

  const handleUpdatedDetail = (next: ExperimentDetailPayload) => {
    setDetail(next)
    void loadList()
  }

  const projects = React.useMemo(() => {
    const set = new Set<string>()
    for (const item of items) set.add(item.experiment.project)
    return [...set].sort()
  }, [items])

  const handleSeedPathA = async (adapterMode: 'fixture-simulator' | 'local-process') => {
    setLoading(true)
    try {
      const created = await workbenchApi.seedPathA(adapterMode, { sourceSessionId: sessionId ?? nav.lastSessionId })
      await loadList()
      setDetail(created)
      setWorkbenchSelection({ experimentId: created.experiment.id, version: created.selectedRevision.version, view: 'review' })
      notify(
        adapterMode === 'local-process'
          ? `已载入路径 A（本地无 GPU 真实脚本）：${created.experiment.id} v2`
          : `已载入路径 A（固定数据模拟器）：${created.experiment.id} v2`,
        'success',
      )
    } catch (err) {
      notify(err instanceof Error ? err.message : '载入示例 A 失败', 'error')
    } finally {
      setLoading(false)
    }
  }

  const handleSeedPathB = async () => {
    setLoading(true)
    try {
      const res = await workbenchApi.seedPathB({ sourceSessionId: sessionId ?? nav.lastSessionId, includeBranches: true })
      await loadList()
      setDetail(res.main)
      setWorkbenchSelection({ experimentId: res.main.experiment.id, version: res.main.selectedRevision.version, view: 'review' })
      notify(`已载入路径 B（Guided Growth 草案 + 道路连通性交叉分支 + 玩家试玩批次）`, 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '载入示例 B 失败', 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={`dsh-exp-root${mode === 'sidebar' ? ' dsh-exp-sidebar' : ''}`}>
      {/* Main Workbench Navigation Bar */}
      <div className="dsh-exp-topbar">
        <div className="dsh-exp-topbar-left">
          {mode === 'main' && (
            <button
              type="button"
              className="dsh-exp-btn dsh-exp-btn-sm"
              onClick={() => returnToConversation(ctx)}
              title="返回对话并恢复原来的滚动位置"
            >
              ← 返回对话
            </button>
          )}
          <button
            type="button"
            className="dsh-exp-btn dsh-exp-btn-sm"
            onClick={() => setWorkbenchSelection({ experimentId: null, version: null, highlightFieldPath: null })}
          >
            <WorkbenchIcon size={15} />
            <span>全部实验 ({items.length})</span>
          </button>
          {detail && (
            <>
              <span className="dsh-exp-muted">/</span>
              <strong>{detail.experiment.id}</strong>
              <span style={{ fontWeight: 500 }}>{detail.experiment.title}</span>
              <span className="dsh-exp-badge">
                {dict[`status.${detail.experiment.status}`] ?? detail.experiment.status}
              </span>
            </>
          )}
        </div>

        <div className="dsh-exp-topbar-right">
          {detail && (
            <div className="dsh-exp-tabs">
              <button
                type="button"
                className={`dsh-exp-tab ${nav.view === 'review' ? 'active' : ''}`}
                onClick={() => setWorkbenchSelection({ view: 'review' })}
              >
                方案审查
              </button>
              <button
                type="button"
                className={`dsh-exp-tab ${nav.view === 'run' ? 'active' : ''}`}
                onClick={() => setWorkbenchSelection({ view: 'run' })}
              >
                运行监控{detail.activeBatch ? ` (${dict[`batch.${detail.activeBatch.status}`] ?? detail.activeBatch.status})` : ''}
              </button>
              <button
                type="button"
                className={`dsh-exp-tab ${nav.view === 'report' ? 'active' : ''}`}
                onClick={() => setWorkbenchSelection({ view: 'report' })}
              >
                证据报告
              </button>
            </div>
          )}
          <button
            type="button"
            className="dsh-exp-btn dsh-exp-btn-sm"
            onClick={() => {
              void loadList()
              if (detail) void loadDetail(detail.experiment.id, detail.selectedRevision.version)
            }}
          >
            刷新
          </button>
        </div>
      </div>

      {/* Inline Toast Banner */}
      {toast && (
        <div
          style={{
            padding: '8px 16px',
            fontSize: 12.5,
            background: toast.tone === 'error'
              ? 'rgba(220,38,38,0.12)'
              : toast.tone === 'warn'
                ? 'rgba(217,119,6,0.14)'
                : toast.tone === 'success'
                  ? 'rgba(22,163,74,0.12)'
                  : 'rgba(37,99,235,0.1)',
            borderBottom: '1px solid rgba(128,128,128,0.2)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{toast.msg}</span>
          <button type="button" className="dsh-exp-btn dsh-exp-btn-xs" onClick={() => setToast(null)}>关闭</button>
        </div>
      )}

      {/* Main Content Area: List or Active Experiment View */}
      {!detail ? (
        <div className="dsh-exp-body">
          {/* Quick Seed & Filter Toolbar */}
          <div className="dsh-exp-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <h2 className="dsh-exp-title">实验工作台 · 优先处理待你审查与核实的事项</h2>
                <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
                  脱离聊天记录，在开跑前看清“比较什么、怎么判断、哪些结果仍然说不清”，结束后从任一结论回到原始运行与产物。
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" className="dsh-exp-btn dsh-exp-btn-primary dsh-exp-btn-sm" disabled={loading} onClick={() => void handleSeedPathA('local-process')}>
                  + 载入示例 A（本地真实脚本）
                </button>
                <button type="button" className="dsh-exp-btn dsh-exp-btn-sm" disabled={loading} onClick={() => void handleSeedPathA('fixture-simulator')}>
                  + 示例 A（固定数据模拟器）
                </button>
                <button type="button" className="dsh-exp-btn dsh-exp-btn-sm" disabled={loading} onClick={() => void handleSeedPathB()}>
                  + 载入示例 B（Guided Growth）
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                className="dsh-exp-input"
                style={{ flex: 1, minWidth: 140 }}
                placeholder="按编号、标题、项目或研究问题搜索…"
                value={queryText}
                onChange={e => setQueryText(e.target.value)}
              />
              <select className="dsh-exp-select" value={projectFilter} onChange={e => setProjectFilter(e.target.value)}>
                <option value="all">全部项目</option>
                {projects.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <select className="dsh-exp-select" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                <option value="all">全部状态</option>
                <option value="in_review">待审查</option>
                <option value="draft">草案</option>
                <option value="running">运行中</option>
                <option value="completed">已完成</option>
                <option value="archived">已归档</option>
                <option value="changes_requested">待修改</option>
                <option value="abandoned">已放弃</option>
              </select>
            </div>
          </div>

          {/* Experiment List */}
          {items.length === 0 ? (
            <div className="dsh-exp-card" style={{ textAlign: 'center', padding: 28 }}>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>还没有实验草案</div>
              <div className="dsh-exp-muted" style={{ fontSize: 12.5 }}>
                可以在对话中让 Agent 使用 <span className="dsh-exp-code">experiment_create_draft</span> 起草方案，或点击上方按钮一键载入路径 A / 路径 B 示例实验。
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {items.map(item => (
                <div
                  key={item.experiment.id}
                  className={`dsh-exp-list-row ${item.needsMyAttention ? 'attention' : ''}`}
                  onClick={() => handleOpenExperiment(
                    item.experiment.id,
                    item.activeBatchStatus === 'running' || item.activeBatchStatus === 'needs_verification'
                      ? 'run'
                      : item.experiment.status === 'archived' || item.experiment.status === 'completed'
                        ? 'report'
                        : 'review',
                  )}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 200px', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong>{item.experiment.id}</strong>
                      <span style={{ fontWeight: 600 }}>{item.experiment.title}</span>
                      <span className="dsh-exp-badge">v{item.experiment.currentVersion}</span>
                      <span className="dsh-exp-badge dsh-exp-badge-info">{item.experiment.project}</span>
                      <span className={`dsh-exp-badge ${item.experiment.status === 'archived' ? 'dsh-exp-badge-success' : item.needsMyAttention ? 'dsh-exp-badge-warn' : ''}`}>
                        {dict[`status.${item.experiment.status}`] ?? item.experiment.status}
                      </span>
                      {item.needsMyAttention && item.attentionReason && (
                        <span className="dsh-exp-badge dsh-exp-badge-warn">待你处理：{item.attentionReason}</span>
                      )}
                    </div>
                    <div className="dsh-exp-muted" style={{ fontSize: 12 }}>
                      计划运行 {item.plannedRunCount} 次
                      {item.experiment.parentExperimentId ? ` · 来源 ${item.experiment.parentExperimentId} v${item.experiment.parentVersion}` : ''}
                      {item.activeBatchStatus ? ` · 最新批次：${dict[`batch.${item.activeBatchStatus}`] ?? item.activeBatchStatus}` : ''}
                      {` · 更新于 ${item.experiment.updatedAt.slice(0, 19).replace('T', ' ')}`}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="dsh-exp-btn dsh-exp-btn-sm"
                      onClick={e => { e.stopPropagation(); handleOpenExperiment(item.experiment.id, 'review') }}
                    >
                      审查
                    </button>
                    {item.activeBatchStatus && (
                      <button
                        type="button"
                        className="dsh-exp-btn dsh-exp-btn-sm"
                        onClick={e => { e.stopPropagation(); handleOpenExperiment(item.experiment.id, 'report') }}
                      >
                        报告
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {hostCoverage && (
            <div className="dsh-exp-card" style={{ fontSize: 12 }}>
              <strong>宿主边界覆盖说明：</strong>{hostCoverage.summary}
            </div>
          )}
        </div>
      ) : nav.view === 'review' ? (
        <ReviewView
          ctx={ctx}
          detail={detail}
          highlightFieldPath={nav.highlightFieldPath}
          sessionId={sessionId ?? nav.lastSessionId}
          onUpdated={handleUpdatedDetail}
          onApprovedSwitchToRun={(next) => {
            handleUpdatedDetail(next)
            setWorkbenchSelection({ view: 'run' })
          }}
          onSelectVersion={(v) => setWorkbenchSelection({ version: v, highlightFieldPath: null })}
          onNotify={notify}
        />
      ) : nav.view === 'run' ? (
        <RunView
          detail={detail}
          onUpdated={handleUpdatedDetail}
          onSwitchToReport={() => setWorkbenchSelection({ view: 'report' })}
          onNotify={notify}
        />
      ) : (
        <ReportView
          detail={detail}
          onUpdated={handleUpdatedDetail}
          onOpenExperiment={(id) => handleOpenExperiment(id, 'review')}
          onNotify={notify}
        />
      )}
    </div>
  )
}
