import { expandPlannedRuns } from './plan-utils.ts'
import type { ExperimentPlan } from './types.ts'

type ReviewAuthorization = { id: string; title: string; detail: string; risk: string }

/** Stable item IDs are scoped to a single plan revision and content digest. */
export function reviewAuthorizations(plan: ExperimentPlan): ReviewAuthorization[] {
  const { executionManifest: manifest, budgetAndAuthorization: budget } = plan
  const workingDir = manifest.workingDir || '.'
  const items: ReviewAuthorization[] = [{
    id: 'freeze',
    title: '冻结当前方案并保存审批快照',
    detail: '在工作台实验目录创建快照目录，保存方案、运行清单、文件摘要及审批记录。'
      + (manifest.adapter === 'plan-only' ? '仅冻结方案，不创建执行批次。' : ''),
    risk: '快照会保留参数和文件路径；冻结后如需修改，必须创建新版本。',
  }]

  // Snapshot creation hashes declared inputs even for a plan-only revision.
  if (manifest.inputs.length) {
    items.push({
      id: 'read-inputs',
      title: `读取 ${manifest.inputs.length} 个声明的输入文件`,
      detail: `相对路径以 ${workingDir} 为基准，读取文件计算 SHA-256：${manifest.inputs.map(i => `${i.label}（${i.path}）`).join('、')}`,
      risk: '计算摘要需读取文件内容，快照会记录文件路径、大小和摘要。',
    })
  }
  if (manifest.adapter === 'plan-only') return items

  const local = manifest.adapter === 'local-process'
  const runCount = expandPlannedRuns(plan).length
  if (local) {
    items.push({
      id: 'read-code',
      title: '核对入口文件与代码版本',
      detail: `在 ${workingDir} 核对 ${manifest.entrypoint} 对应的入口文件摘要，查询 Git 提交、分支与工作区状态。`,
      risk: '审批快照可能包含尚未提交或未跟踪的文件名。',
    }, {
      id: 'local-process',
      title: `启动本地进程，串行运行 ${runCount} 次`,
      detail: `工作目录：${workingDir}；命令与参数模板：${JSON.stringify([manifest.entrypoint, ...manifest.argsTemplate])}`,
      risk: '子进程继承宿主环境和本机权限，工作台不提供文件系统沙箱。'
        + (budget.networkAccess.allowed ? '' : '方案禁止联网，但本地执行器不能强制断网。'),
    })
  } else {
    items.push({
      id: 'fixture-simulator',
      title: `使用内置模拟器运行 ${runCount} 次`,
      detail: '按方案中的固定数据和模拟行为生成结果，不启动外部实验程序。',
      risk: '模拟结果只能用于验证流程，不能作为真实实验观测。',
    })
  }

  items.push({
    id: 'write-artifacts',
    title: '写入实验产物与日志',
    detail: `在工作台批次目录保存指标、配置与日志。方案声明的写入范围：${budget.allowedWriteRoots.join('、') || '未指定'}；输出目录：${manifest.outputDir || '未指定'}。`,
    risk: '文件会占用磁盘，日志和配置可能包含敏感数据。',
  }, {
    id: 'resources',
    title: '使用本机计算资源',
    detail: `${manifest.environment.hardware || '硬件规格未指定'}；计划上限 ${budget.maxRuns.value} 次，单次超时 ${budget.runTimeoutSeconds.value} 秒，批次超时 ${budget.batchTimeoutSeconds.value} 秒。`,
    risk: '运行期间可能影响其他任务；超时设置不能限制内存或处理器占用。',
  })

  const actions = budget.allowedAutoActions
  const retries = Math.min(actions.maxTransientRetries, budget.maxAttemptsPerRun.value - 1)
  if (actions.retryTransientIo && retries > 0) {
    items.push({
      id: 'retry-io',
      title: '允许临时读写失败后自动重试',
      detail: `每次运行按原配置最多重试 ${retries} 次，不自动调整实验参数。`,
      risk: '重试会额外消耗时间与资源，不增加独立样本数。',
    })
  }
  if (budget.networkAccess.allowed) {
    items.push({
      id: 'network',
      title: '允许访问网络',
      detail: budget.networkAccess.note || '方案未说明目标地址或用途。',
      risk: '网络请求可能将实验数据发送到外部服务。',
    })
  }
  if (budget.extraCost.expected) {
    items.push({
      id: 'extra-cost',
      title: '确认额外费用',
      detail: `预计费用：${budget.extraCost.estimate || '未提供'}。${budget.extraCost.note}`,
      risk: '估算不是强制扣费上限，实际费用可能高于预期。',
    })
  }
  return items
}
