/**
 * Built-in seed experiment templates corresponding directly to PRD Section 7:
 * - Path A: Memory Model Slow-Update Experiment (both fixture-simulator and real local Node script modes)
 * - Path B: Guided Growth Urban Clustering Experiment (plan-only draft, 2x2 branch helper, and player playtest template)
 */
import type { ExperimentPlan } from './types.ts'

export interface PathAOptions {
  readonly mode?: 'fixture-simulator' | 'local-process'
  readonly workingDir?: string
  readonly scriptPath?: string
  readonly inputDataPath?: string
  readonly omitBSeed33?: boolean
  readonly seeds?: readonly number[]
}

export function createPathAPlan(options: PathAOptions = {}): ExperimentPlan {
  const mode = options.mode ?? 'fixture-simulator'
  const seeds = options.seeds ?? [11, 22, 33]
  const workingDir = options.workingDir ?? '.'
  const scriptPath = options.scriptPath ?? 'examples/memory-recall-sim.mjs'
  const inputDataPath = options.inputDataPath ?? 'examples/memory-recall-dataset.json'
  const runCount = seeds.length * 2

  const fixtureMetrics: Record<string, Record<string, number>> = {
    'A_seed-11': { recall_512: 70, update_ops: 320, loss: 0.42 },
    'B_seed-11': { recall_512: 74, update_ops: 160, loss: 0.39 },
    'A_seed-22': { recall_512: 75, update_ops: 320, loss: 0.38 },
    'B_seed-22': { recall_512: 74, update_ops: 160, loss: 0.40 },
    'A_seed-33': { recall_512: 71, update_ops: 320, loss: 0.41 },
    ...(options.omitBSeed33 ? {} : { 'B_seed-33': { recall_512: 74, update_ops: 160, loss: 0.39 } }),
  }

  return {
    originalQuestion: '慢速记忆有没有用？',
    actualQuestion: '把慢速状态从每 16 步更新一次改为每 32 步一次，能否改善间隔 512 步的召回？',
    scopeAlignment: {
      aligned: false,
      discrepancyNote: '当前对比的是慢速状态更新周期（16 步 vs 32 步），不包含“无慢速记忆”对照组，因此无法直接回答“有无慢速记忆”的原问题。',
      resolution: 'unresolved',
    },
    comparisonSummary: `A 用每 16 步更新一次，B 用每 32 步更新一次。每组使用同样的 ${seeds.length} 个种子（${seeds.join(', ')}）和相同测试样本，共模拟 ${runCount} 次。`,
    rationale: '同一种子配对比较，降低初始化差异的影响。更慢的更新也可能漏掉要记住的信息，因此需要观察配对差值及单个种子的反向表现。',
    decisionRuleSummary: `${seeds.length} 对都完成且平均提升至少 2 个百分点，就值得扩大样本。否则暂不扩大。缺对时不判定。`,
    limitationsSummary: '两组状态更新次数不同，无法单独识别计算量的作用。这个实验也无法回答“有无慢速记忆”的原问题。',
    costSummary: mode === 'local-process'
      ? `本地无 GPU 轻量演示脚本，预计 1–2 分钟内完成 ${runCount} 次串行运行；批次限时 10 分钟，超时终止并保留已完成数据。`
      : `预计 ${Math.round(30 * runCount / 6)}–${Math.round(45 * runCount / 6)} 分钟，单机串行，批次限时 60 分钟。超时终止，保留已完成数据。`,
    design: {
      studyType: 'exploratory',
      purpose: '比较两种慢速记忆更新周期，判断是否值得扩大样本并补充无慢速记忆对照组。',
      expectedResults: '按主假设，周期为 32 步的 B 组在 512 步延迟召回率上平均高于周期为 16 步的 A 组；个别种子可能出现反向差异。',
      failureConditions: [
        '进程崩溃、内存不足（OOM）或实际参数与批准的配置不符时，排除该次运行。',
        '任一种子缺少有效的 A 或 B 组召回率时，不判定是否扩大样本。',
      ],
      steps: [
        mode === 'local-process' ? '核对本地模拟脚本和延迟召回数据集配置。' : '核对固定模拟数据中的组别和随机种子。',
        '按种子依次模拟 A、B 两组，核对实际生效参数。',
        '记录 512 步召回率、更新次数与损失，标明缺失或排除的运行。',
        '逐对计算召回率差值（B − A），检查反向差异，并在配对齐全时按均值判定是否扩大样本。',
      ],
      exploratoryObservationGoal: `观察更新周期从 16 步放慢到 32 步对 512 步延迟召回率的配对影响，决定是否值得扩大种子数与补充“无慢速记忆”对照组。`,
      hypotheses: [
        {
          id: 'H1',
          statement: '更慢的更新周期（32 步）减少慢速记忆被短期噪声覆写，从而提升 512 步远距召回率',
          prediction: 'B 组相对 A 组在同一种子上的 512 步召回率平均提升 >= +2 个百分点',
          competing: false,
        },
        {
          id: 'H2',
          statement: '竞争解释：更新周期变慢导致关键信息写入机会减少，反而降低部分样本召回',
          prediction: '部分种子或整体出现 B < A 的负向差值',
          competing: true,
        },
        {
          id: 'H3',
          statement: '竞争解释：两组慢速状态更新计算次数（update_ops）不同，差异可能来自计算量或梯度步频而非记忆半衰期本身',
          prediction: '即使召回变化，也无法在当前设计中区分“更新周期”与“更新计算量”的独立贡献',
          competing: true,
        },
      ],
      limitations: [
        '两组状态更新次数不同（320 vs 160），无法单独识别计算量的作用',
        '缺少“无慢速记忆”基线组，无法回答“有无慢速记忆”的原问题',
        `${seeds.length} 个种子属于探索性初筛样本量，发现正向信号后不得直接宣称普遍有效`,
      ],
      notApplicableJustifications: {
        noMemoryControl: '首轮先做低成本周期筛选；如研究者要求回答原问题，需在审查页点击「补充对照组」加入无慢速记忆基线组',
      },
    },
    groupsAndSamples: {
      groups: [
        {
          id: 'A',
          name: 'A 组（周期 16）',
          description: '慢速记忆状态每 16 步更新一次',
          changedVariables: { update_period: 16 },
          heldConstant: { recall_horizon: 512, batch_size: 32, eval_samples: 1000, dataset: 'delayed-recall-512-v1' },
        },
        {
          id: 'B',
          name: 'B 组（周期 32）',
          description: '慢速记忆状态每 32 步更新一次',
          changedVariables: { update_period: 32 },
          heldConstant: { recall_horizon: 512, batch_size: 32, eval_samples: 1000, dataset: 'delayed-recall-512-v1' },
        },
      ],
      sampleSource: 'delayed-recall-512-v1 固定评测集（1000 条间隔 512 步召回样本）',
      experimentalUnit: '固定随机种子的一次独立训练与评测运行（按同一种子配对）',
      replicatesPerGroup: seeds.length,
      seeds: [...seeds],
      allocationMethod: 'paired_by_seed',
      allocationNote: '同一随机种子分别运行 A 与 B，确保初始化与数据顺序完全一致',
      pairingKey: 'seed',
    },
    decisionRules: {
      primaryMetric: {
        name: '512 步延迟召回率',
        key: 'recall_512',
        unit: '%',
        diffUnit: '个百分点',
        direction: 'higher_is_better',
        measurementPoint: '训练结束后的固定评测集（delayed-recall-512-v1）',
        aggregationFormula: 'paired_mean_diff',
        aggregationDescription: '对每个完整配对种子计算 (B − A)，再取算术平均；缺失值严禁填零',
        baselineGroupId: 'A',
        treatmentGroupId: 'B',
        threshold: 2,
        thresholdComparator: '>=',
        minCompletePairs: seeds.length,
        missingRule: '缺失值严禁填零；任一组缺失时该种子不构成完整配对，完整配对不足时不作出扩大样本判定',
        exclusionRule: '仅在进程崩溃、OOM 或实际生效参数与批准快照不符时排除，并在报告中完整列明原因',
      },
      secondaryMetrics: [
        {
          name: '慢速状态更新次数',
          key: 'update_ops',
          unit: '次',
          measurementPoint: '单次运行全流程统计',
          description: '记录两组状态更新计算量差异，用于提醒计算量混淆',
        },
        {
          name: '评测集交叉熵损失',
          key: 'loss',
          unit: 'nats',
          direction: 'lower_is_better',
          measurementPoint: '训练结束后固定评测集',
          description: '辅助观察召回率变化是否伴随整体语言建模退化',
        },
      ],
      stoppingRules: [
        '出现显存不足（OOM）时立即暂停后续队列，保留已完成运行，不得静默修改 batch_size',
        '达到批次硬性时间上限时终止托管批次，保留已完成数据与部分产物',
      ],
      actionIfMet: '值得进入下一阶段：新建分支扩大种子数，并补充“无慢速记忆”及等计算量对照组',
      actionIfNotMet: '暂不扩大样本，先复盘反向种子日志或调整记忆写入机制后再设计新方案',
      actionIfIncomplete: '暂不作出扩大样本判定；需先核查缺失运行原因，必要时建立新版本重跑完整批次',
    },
    executionManifest: {
      adapter: mode,
      entrypoint: mode === 'local-process' ? process.execPath : 'fixture-simulator',
      argsTemplate: mode === 'local-process'
        ? [
            scriptPath,
            '--group', '{group}',
            '--period', '{update_period}',
            '--seed', '{seed}',
            '--horizon', '{recall_horizon}',
            '--batch-size', '{batch_size}',
            '--dataset', inputDataPath,
            '--output', '{output_file}',
            '--effective-config', '{effective_config_file}',
          ]
        : ['--group', '{group}', '--period', '{update_period}', '--seed', '{seed}'],
      workingDir,
      codeVersion: {
        branch: 'local-workbench',
        dirty: false,
        trackedFiles: mode === 'local-process' ? [scriptPath] : [],
      },
      inputs: mode === 'local-process'
        ? [
            {
              path: inputDataPath,
              label: '512 步延迟召回测试集配置',
              required: true,
              externalNote: '随插件 examples/ 目录提供，不依赖外部下载',
            },
          ]
        : [],
      environment: {
        runtime: mode === 'local-process' ? `Node.js ${process.version}` : 'Deterministic Fixture Simulator (No GPU)',
        packages: 'Zero external runtime dependencies',
        hardware: 'Local CPU (No GPU required)',
      },
      outputDir: 'runs',
      expectedArtifacts: [
        { name: '指标 JSON 文件', pathPattern: '{runKey}.metrics.json', required: true, kind: 'metrics' },
        { name: '实际生效配置回执', pathPattern: '{runKey}.effective-config.json', required: true, kind: 'config' },
        { name: '原始标准输出与错误日志', pathPattern: '{runKey}.log', required: true, kind: 'log' },
      ],
      metricSource: {
        kind: mode === 'local-process' ? 'json-file' : 'fixture',
        pathPattern: '{runKey}.metrics.json',
        effectiveConfigField: 'effective_params',
      },
      fixtureConfig: mode === 'fixture-simulator'
        ? {
            perRunMetrics: fixtureMetrics,
            perRunBehaviors: options.omitBSeed33
              ? {
                  'B_seed-33': {
                    failMode: 'missing_metric',
                    stderr: 'Simulated missing metric record for B group seed 33',
                  },
                }
              : {},
          }
        : undefined,
    },
    budgetAndAuthorization: {
      estimatedDurationMin: mode === 'local-process' ? 1 : Math.round(30 * runCount / 6),
      estimatedDurationMax: mode === 'local-process' ? 2 : Math.round(45 * runCount / 6),
      estimationBasis: mode === 'local-process'
        ? `每次本地模拟脚本耗时约 0.3–0.6 秒，共 ${runCount} 次串行运行`
        : `单次训练按 5–7.5 分钟估算，共 ${runCount} 次单机串行`,
      resourceEstimate: '本地 CPU 串行模拟，无需 GPU。需保存指标、配置回执和日志，内存峰值与磁盘占用尚未估算。',
      maxRuns: { value: Math.max(runCount, 12), unit: '次', enforcement: 'enforced', requiredEnforced: true },
      maxAttemptsPerRun: { value: 2, unit: '次', enforcement: 'enforced', requiredEnforced: true },
      batchTimeoutSeconds: { value: mode === 'local-process' ? 600 : 3600, unit: '秒', enforcement: 'enforced', requiredEnforced: true },
      runTimeoutSeconds: { value: mode === 'local-process' ? 120 : 900, unit: '秒', enforcement: 'enforced', requiredEnforced: true },
      allowedWriteRoots: ['plugins-data/dsh-experiment-workbench'],
      networkAccess: {
        allowed: false,
        enforcement: 'estimated',
        requiredEnforced: false,
        note: '本地脚本不主动发起网络请求（首版不做内核级断网强制隔离，标为估算/声明）',
      },
      extraCost: {
        expected: false,
        estimate: '0 元',
        note: '纯本机运行，不调用付费 API 或云端 GPU',
      },
      allowedAutoActions: {
        retryTransientIo: true,
        maxTransientRetries: 1,
        pauseOnOom: true,
        allowAutoParamChange: false,
      },
    },
    domainSupplement: {
      domainName: '序列记忆模型（Memory Architecture）',
      fields: [
        {
          key: 'recall_horizon_steps',
          label: '延迟召回间隔',
          type: 'number',
          value: 512,
          unit: 'steps',
          description: '目标信息写入与查询之间的固定步数间隔',
          keyInDiffAndReport: true,
        },
        {
          key: 'memory_slot_dim',
          label: '慢速状态维度',
          type: 'number',
          value: 256,
          unit: 'dims',
          description: '两组保持一致的慢速记忆隐藏状态维度',
          keyInDiffAndReport: true,
        },
      ],
      attachments: [],
    },
  }
}

export function createPathBGuidedGrowthPlan(): ExperimentPlan {
  return {
    originalQuestion: '回收距离是否改变城市聚集程度？',
    actualQuestion: '在固定地图、起始存档、初始道路布局与自动策略下，将回收距离从 4 格改为 8 格是否改变第 60 回合建筑最近邻平均直线距离？',
    scopeAlignment: {
      aligned: false,
      discrepancyNote: '原问题涵盖一般情境及玩家行为；本草案先在单一初始道路布局和自动策略下验证距离设定，且尚未确认目标游戏版本中回收距离规则的引擎可配置性，故暂保存为草案。',
      resolution: 'unresolved',
    },
    comparisonSummary: '固定地图（river-valley-01）、起始存档、初始道路布局与自动策略 bot-v2，比较回收距离 D4（4 格）与 D8（8 格）。以同一地图与 3 个随机种子配对，共 6 次对局，均在第 60 回合采样。',
    rationale: '同地图同种子配对可排除地形生成与随机事件序列差异；先使用确定性自动策略隔离规则机制，玩家试玩另建独立批次，避免把自动策略行为直接外推到真实玩家。',
    decisionRuleSummary: '3 对对局均完成且在第 60 回合平均最近邻直线距离差值绝对值 >= 0.5 地图格，同时建筑总数未发生 > 15% 偏移，才进一步建立「距离 × 初始道路连通性」交叉分支。',
    limitationsSummary: '1) 建筑总数变化本身会影响最近邻距离，解释时必须联合建筑总数分析；2) 单一道路布局无法判断道路连通性是否调节距离效应；3) 自动策略结果不能外推至人类玩家；4) 目标游戏版本是否暴露可配置回收距离接口尚未最终核实。',
    costSummary: '当前为规划审查草案（plan-only，不直接启动游戏引擎）。待核实游戏版本配置项后，再接入执行器或按独立批次人工/自动运行。',
    design: {
      studyType: 'exploratory',
      purpose: '在固定路网和自动策略下，观察回收距离变化对建筑聚集程度和建筑数量的影响。',
      expectedResults: '按主假设，第 60 回合时，短回收距离组（D4）的建筑平均最近邻距离小于长回收距离组（D8）。',
      failureConditions: [
        '若无法独立配置回收距离，则保留草案，不启动对局。',
        '排除存档哈希不匹配或回收距离设置未生效的对局。',
        '对局提前失败或第 60 回合建筑不足两栋时，主指标缺失，缺对不判定。',
      ],
      steps: [
        '先核实目标游戏版本的回收距离配置方式，校验起始存档。',
        '固定地图、初始路网与自动策略，按同一种子分别安排 D4、D8 对局。',
        '第 60 回合记录建筑布局、建筑总数及有效回收覆盖建筑占比。',
        '按种子计算平均最近邻距离的组间差值（D8 − D4），结合建筑总数变化判断是否追加路网对照。',
      ],
      exploratoryObservationGoal: '确认游戏版本回收距离机制后，观察距离阈值变化对城市空间聚集度与建筑总量的联合影响，并决定是否推进 2×2 道路连通性交叉实验及人类玩家试玩批次。',
      hypotheses: [
        {
          id: 'H1',
          statement: '缩短回收距离（4 格 vs 8 格）迫使建筑向回收站周围靠拢，降低最近邻平均直线距离（聚集度上升）',
          prediction: '第 60 回合 D4 组的建筑平均最近邻直线距离低于 D8 组至少 0.5 地图格',
          competing: false,
        },
        {
          id: 'H2',
          statement: '竞争解释（密度混淆）：回收距离改变影响了资源产出与建筑总数，建筑变多本身就会缩短最近邻距离，而非空间布局策略改变',
          prediction: '最近邻距离下降的同时建筑总数显著增加，控制建筑数量后聚集效应消失',
          competing: true,
        },
        {
          id: 'H3',
          statement: '竞争解释（道路交互）：初始道路连通性决定了可扩展地块，单一布局下观察到的差异可能是特定路网瓶颈所致',
          prediction: '需另建「距离 × 初始连通性」2×2 分支检验交互作用；当前单一布局无法回答该问题',
          competing: true,
        },
      ],
      limitations: [
        '建筑数量变化本身会影响最近邻平均直线距离，必须与建筑总数共同报告',
        '单一初始道路布局无法判断道路连通性是否改变距离规则的效果（需另建交叉分支）',
        '自动策略 bot-v2 的决策模式不能直接外推到真实玩家行为（玩家试玩须另建批次）',
        '目标游戏版本中回收距离规则的实际含义与可配置性待核实，不可假定引擎已有现成接口',
      ],
      notApplicableJustifications: {
        noEngineRunnerInV0: '首版仅完成方案审查、分支设计与离线阅读，暂不接入游戏引擎自动化运行器',
      },
    },
    groupsAndSamples: {
      groups: [
        {
          id: 'D4',
          name: '短回收距离（4 格）',
          description: '回收半径设为 4 地图格',
          changedVariables: { recycle_distance_tiles: 4 },
          heldConstant: {
            map_id: 'river-valley-01',
            start_save_id: 'save-gg-turn0-baseline',
            initial_road_layout: 'ring-single-bridge-v1',
            policy_mode: 'auto-bot-v2',
            observation_turn: 60,
          },
        },
        {
          id: 'D8',
          name: '长回收距离（8 格）',
          description: '回收半径设为 8 地图格',
          changedVariables: { recycle_distance_tiles: 8 },
          heldConstant: {
            map_id: 'river-valley-01',
            start_save_id: 'save-gg-turn0-baseline',
            initial_road_layout: 'ring-single-bridge-v1',
            policy_mode: 'auto-bot-v2',
            observation_turn: 60,
          },
        },
      ],
      sampleSource: 'Guided Growth 固定起始存档 save-gg-turn0-baseline（地图 river-valley-01）',
      experimentalUnit: '同一地图与随机种子的两次自动策略对局配对（观测至第 60 回合）',
      replicatesPerGroup: 3,
      seeds: [101, 202, 303],
      allocationMethod: 'paired_by_seed',
      allocationNote: '同一地图+起始存档+种子下分别跑 D4 与 D8；若后续做玩家试玩，须另建独立批次并记录匿名参与者编号、试玩顺序与干预',
      pairingKey: 'map_seed',
    },
    decisionRules: {
      primaryMetric: {
        name: '观测回合建筑平均最近邻直线距离',
        key: 'mean_nearest_building_dist_tiles',
        unit: '地图格',
        diffUnit: '地图格',
        direction: 'lower_is_better',
        measurementPoint: '第 60 回合结束时的完整城市布局快照',
        aggregationFormula: 'paired_mean_diff',
        aggregationDescription: '对第 60 回合中所有建筑计算到最近其他建筑的欧氏直线距离均值；按同地图同种子配对计算 (D8 − D4) 的均值',
        baselineGroupId: 'D4',
        treatmentGroupId: 'D8',
        threshold: 0.5,
        thresholdComparator: '>=',
        minCompletePairs: 3,
        undefinedCondition: '观测回合建筑总数 < 2 栋时，最近邻距离记为未定义（undefined / NULL），绝不可填零',
        missingRule: '建筑少于 2 栋或对局提前失败时记为未定义/缺失，严禁填零；缺对时不判定',
        exclusionRule: '若发现引擎实际未应用目标回收距离参数，或存档哈希不匹配，则排除该次运行',
      },
      secondaryMetrics: [
        {
          name: '观测回合建筑总数',
          key: 'building_count',
          unit: '栋',
          measurementPoint: '第 60 回合结束',
          description: '必须与主指标同时报告，用于识别建筑数量变化对最近邻距离的混淆效应',
        },
        {
          name: '有效回收覆盖建筑占比',
          key: 'recycled_building_ratio',
          unit: '%',
          measurementPoint: '第 60 回合结束',
          description: '核实距离参数是否真正在游戏规则中生效（操纵检验）',
        },
      ],
      stoppingRules: [
        '若核实目标游戏版本不支持独立配置回收距离，则维持草案状态，禁止启动假定接口的运行',
        '若自动策略在起始存档上出现确定性复现失败（同种子多次结果不一致），暂停批次排查非确定性来源',
      ],
      actionIfMet: '立项 2×2 分支（回收距离 × 初始道路连通性）以检验道路交互，并规划独立的人类玩家试玩批次',
      actionIfNotMet: '检查有效回收覆盖率操纵检验：若覆盖率无差异说明距离阈值未触及约束边界，需重新选定参数区间',
      actionIfIncomplete: '核查建筑数 < 2 或对局异常原因后补齐设计，不直接下结论',
    },
    executionManifest: {
      adapter: 'plan-only',
      entrypoint: 'manual-or-future-engine-adapter (待核实目标游戏版本配置接口)',
      argsTemplate: ['--map', '{map_id}', '--save', '{start_save_id}', '--seed', '{seed}', '--recycle-distance', '{recycle_distance_tiles}', '--turn', '{observation_turn}'],
      workingDir: '.',
      codeVersion: {
        commit: 'pending-engine-verification',
        branch: 'guided-growth-study',
        dirty: false,
      },
      inputs: [
        {
          path: 'saves/save-gg-turn0-baseline.ggsave',
          label: '起始存档（第 0 回合）',
          sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          required: true,
          externalNote: '外部游戏存档资产：需从 Guided Growth 研究资料库 v0.4 获取并校验 SHA-256',
        },
      ],
      environment: {
        runtime: 'Guided Growth Game Build (version TBD after config verification)',
        hardware: 'Desktop (Linux / Windows)',
      },
      outputDir: 'guided-growth-runs',
      expectedArtifacts: [
        { name: '第 60 回合布局指标快照', pathPattern: '{runKey}.turn60.metrics.json', required: true, kind: 'metrics' },
        { name: '对局录像索引', pathPattern: '{runKey}.replay.json', required: false, kind: 'media' },
        { name: '关键回合截图（第 20/40/60 回合）', pathPattern: '{runKey}.screenshots.json', required: false, kind: 'media' },
      ],
      metricSource: {
        kind: 'manual',
        pathPattern: '{runKey}.turn60.metrics.json',
      },
    },
    budgetAndAuthorization: {
      estimatedDurationMin: 20,
      estimatedDurationMax: 35,
      estimationBasis: '单局自动策略跑至第 60 回合约 3–5 分钟，6 局串行约 20–35 分钟（待接入执行器后实测）',
      resourceEstimate: '当前仅审查方案，不启动游戏。后续拟使用本地桌面环境，保存布局指标及可选的录像和截图索引；硬件负载与存储需求待实测。',
      maxRuns: { value: 12, unit: '局', enforcement: 'enforced', requiredEnforced: true },
      maxAttemptsPerRun: { value: 2, unit: '次', enforcement: 'enforced', requiredEnforced: true },
      batchTimeoutSeconds: { value: 3600, unit: '秒', enforcement: 'enforced', requiredEnforced: true },
      runTimeoutSeconds: { value: 600, unit: '秒', enforcement: 'enforced', requiredEnforced: true },
      allowedWriteRoots: ['guided-growth-runs'],
      networkAccess: { allowed: false, enforcement: 'estimated', note: '离线本地游戏对局，无需联网' },
      extraCost: { expected: false, estimate: '0 元', note: '无额外费用' },
      allowedAutoActions: {
        retryTransientIo: false,
        maxTransientRetries: 0,
        pauseOnOom: true,
        allowAutoParamChange: false,
      },
    },
    domainSupplement: {
      domainName: 'Guided Growth（城市生长游戏机制研究）',
      fields: [
        { key: 'engine_config_verified', label: '引擎回收距离接口已核实', type: 'boolean', value: false, description: '必须先确认目标版本游戏内回收距离规则的真实含义与可配置性', keyInDiffAndReport: true },
        { key: 'game_session_id', label: 'Game Session ID 规范', type: 'string', value: 'gg-study-2026-12-auto-01', description: '关联游戏内部对局日志与导出统计的会话标识', keyInDiffAndReport: true },
        { key: 'game_build_commit', label: '游戏版本 / Commit', type: 'string', value: 'guided-growth@v0.4.2-unverified', description: '目标游戏二进制版本号或源码 commit', keyInDiffAndReport: true },
        { key: 'map_id', label: '固定地图', type: 'string', value: 'river-valley-01', description: '地图资产标识', keyInDiffAndReport: true },
        { key: 'save_id', label: '起始存档 ID', type: 'string', value: 'save-gg-turn0-baseline', description: '统一起始存档名称', keyInDiffAndReport: true },
        { key: 'save_sha256', label: '起始存档哈希', type: 'string', value: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', description: '确保每次运行从完全相同的初始状态启动', keyInDiffAndReport: true },
        { key: 'platform', label: '运行平台', type: 'enum', value: 'linux-x64', description: '操作系统与图形/构建平台', keyInDiffAndReport: true },
        { key: 'key_turn_checkpoints', label: '关键观测回合节点', type: 'json', value: [0, 20, 40, 60], unit: '回合', description: '在哪些回合保存地图快照、建筑总数与截图', keyInDiffAndReport: true },
        { key: 'player_cohort_note', label: '玩家试玩隔离规则', type: 'string', value: '本批次仅含自动策略 bot-v2；人类玩家试玩须另建批次并记录匿名参与者编号、试玩顺序与主持人干预', description: '防止自动策略结果被错误外推至玩家行为', keyInDiffAndReport: true },
      ],
      attachments: [
        {
          id: 'att-gg-replay-index',
          label: '对局录像索引模板',
          kind: 'replay',
          pathOrUri: 'artifacts/replays/index.json',
          description: '记录每局录像路径、哈希与关键事件时间戳（大体积录像本身默认不打入离线 ZIP，仅导出索引）',
          includeInExport: false,
          externalAcquisitionNote: '录像文件体积较大，归档于本地实验目录 guided-growth-runs/replays/',
        },
        {
          id: 'att-gg-screenshot-index',
          label: '关键回合截图索引',
          kind: 'screenshot',
          pathOrUri: 'artifacts/screenshots/index.json',
          description: '第 20/40/60 回合城市俯视图索引',
          includeInExport: false,
          externalAcquisitionNote: '执行对局后生成于 guided-growth-runs/screenshots/',
        },
      ],
    },
  }
}

/**
 * Helper to create the 2x2 Road Connectivity × Recycle Distance factorial branch from Path B (PRD Section 7B).
 */
export function createPathBRoadConnectivityBranchPlan(basePlan: ExperimentPlan): ExperimentPlan {
  return {
    ...basePlan,
    originalQuestion: '道路连通性是否改变回收距离规则对城市聚集程度的影响？',
    actualQuestion: '在 2×2 交叉设计（回收距离 4/8 格 × 初始道路连通性 低/高）与自动策略 bot-v2 下，第 60 回合建筑平均最近邻直线距离是否存在交互效应？',
    scopeAlignment: {
      aligned: true,
      resolution: 'accepted_narrowed',
      decisionNote: '从单一道路布局主草案独立分支为 2×2 交叉设计，专门回答道路连通性与回收距离的交互问题。',
    },
    comparisonSummary: '2×2 因子交叉：回收距离（4 格 vs 8 格）× 初始道路连通性（单桥低连通 vs 网状高连通），共 4 组 × 3 种子 = 12 局配对比较。',
    design: {
      ...basePlan.design,
      purpose: '检验初始道路连通性是否改变回收距离对建筑聚集程度的影响。',
      exploratoryObservationGoal: '比较单桥与网状路网下的回收距离效应，同时观察建筑总数是否变化。',
      previousExperiments: `源方案的研究问题：${basePlan.actualQuestion} 本分支增加路网对照，不预设源方案的实验结果。`,
      expectedResults: '若存在交互作用，D8 与 D4 的平均最近邻距离之差将随初始路网而变化，方向待观察。',
      steps: [
        '核实回收距离配置及低、高连通两种初始路网。',
        '固定地图与自动策略，对每个种子安排两种路网与两种回收距离的四种组合。',
        '第 60 回合记录各组建筑总数、布局和有效回收覆盖建筑占比。',
        '分别计算两种路网下的距离差值（D8 − D4），比较差值是否随连通性变化。',
      ],
    },
    budgetAndAuthorization: {
      ...basePlan.budgetAndAuthorization,
      estimationBasis: '所列时长沿用源方案的预算，仅供参考；交叉设计增加了对局数量，需另行估算。',
    },
    groupsAndSamples: {
      ...basePlan.groupsAndSamples,
      groups: [
        {
          id: 'D4_LOW',
          name: '距离 4 格 × 低连通道路',
          description: '短回收距离 + 单桥低连通初始路网',
          changedVariables: { recycle_distance_tiles: 4, initial_road_connectivity: 'low_single_bridge' },
          heldConstant: { map_id: 'river-valley-01', policy_mode: 'auto-bot-v2', observation_turn: 60 },
        },
        {
          id: 'D8_LOW',
          name: '距离 8 格 × 低连通道路',
          description: '长回收距离 + 单桥低连通初始路网',
          changedVariables: { recycle_distance_tiles: 8, initial_road_connectivity: 'low_single_bridge' },
          heldConstant: { map_id: 'river-valley-01', policy_mode: 'auto-bot-v2', observation_turn: 60 },
        },
        {
          id: 'D4_HIGH',
          name: '距离 4 格 × 高连通道路',
          description: '短回收距离 + 多桥网状高连通初始路网',
          changedVariables: { recycle_distance_tiles: 4, initial_road_connectivity: 'high_grid_bridges' },
          heldConstant: { map_id: 'river-valley-01', policy_mode: 'auto-bot-v2', observation_turn: 60 },
        },
        {
          id: 'D8_HIGH',
          name: '距离 8 格 × 高连通道路',
          description: '长回收距离 + 多桥网状高连通初始路网',
          changedVariables: { recycle_distance_tiles: 8, initial_road_connectivity: 'high_grid_bridges' },
          heldConstant: { map_id: 'river-valley-01', policy_mode: 'auto-bot-v2', observation_turn: 60 },
        },
      ],
      plannedRuns: undefined,
    },
    domainSupplement: {
      ...basePlan.domainSupplement,
      fields: [
        ...basePlan.domainSupplement.fields.filter(f => f.key !== 'factorial_design'),
        {
          key: 'factorial_design',
          label: '交叉因子结构',
          type: 'string',
          value: '2x2 (recycle_distance [4,8] × road_connectivity [low,high])',
          description: '检验道路连通性对回收距离效应的调节作用',
          keyInDiffAndReport: true,
        },
      ],
    },
  }
}

/**
 * Helper to create a separate Player Playtest batch plan for Guided Growth (PRD Section 7B).
 */
export function createPathBPlayerPlaytestPlan(basePlan: ExperimentPlan): ExperimentPlan {
  return {
    ...basePlan,
    originalQuestion: '真实玩家在不同回收距离规则下是否呈现不同的城市聚集策略？',
    actualQuestion: '在交叉平衡试玩顺序下，匿名人类玩家在 D4（4 格）与 D8（8 格）存档中游玩至第 60 回合的建筑最近邻距离与建城策略差异？',
    scopeAlignment: {
      aligned: true,
      resolution: 'accepted_narrowed',
      decisionNote: '玩家试玩单独建批，与自动策略批次隔离分析，防止错误外推。',
    },
    comparisonSummary: '独立玩家试玩批次：每位匿名参与者按平衡顺序（AB / BA）试玩 D4 与 D8，记录参与者编号、试玩顺序与主持人干预日志。',
    design: {
      ...basePlan.design,
      purpose: '比较同一玩家在两种回收距离下的建筑聚集程度和建城策略。',
      exploratoryObservationGoal: '观察同一玩家在两种设定下的布局差异，并记录可能影响结果的试玩顺序和主持人干预。',
      previousExperiments: `源方案的研究问题：${basePlan.actualQuestion} 本分支单独收集玩家试玩数据，不与自动策略数据混算。`,
      expectedResults: '观察同一玩家在 D4 与 D8 下的布局和策略差异，不预设玩家行为与自动策略一致。',
      steps: [
        '核对回收距离设置和起始存档，按匿名参与者编号安排 D4、D8 的试玩顺序。',
        '请每位参与者按指定顺序试玩两种设定，记录实际顺序与主持人干预。',
        '第 60 回合记录建筑布局、建筑总数和建城策略。',
        '按参与者配对比较最近邻距离与建城策略，独立报告玩家结果。',
      ],
    },
    budgetAndAuthorization: {
      ...basePlan.budgetAndAuthorization,
      estimationBasis: '所列时长沿用源方案的自动对局预算，不能作为玩家试玩用时；试玩和主持人记录所需时间待估算。',
      resourceEstimate: '当前仅审查方案。后续需本地试玩设备、匿名参与者和主持人，保留布局与干预记录；设备负载和存储需求待实测。',
    },
    groupsAndSamples: {
      ...basePlan.groupsAndSamples,
      sampleSource: '匿名志愿者试玩（独立于自动策略 bot-v2）',
      experimentalUnit: '同一匿名参与者的配对试玩（AB/BA 平衡顺序）',
      seeds: ['P01', 'P02', 'P03'],
      allocationMethod: 'paired_by_unit',
      allocationNote: '按匿名参与者编号配对，交叉平衡 D4/D8 顺序以控制学习效应',
      pairingKey: 'participant_id',
      plannedRuns: undefined,
    },
    domainSupplement: {
      ...basePlan.domainSupplement,
      fields: [
        ...basePlan.domainSupplement.fields.filter(f => f.key !== 'player_protocol'),
        {
          key: 'player_protocol',
          label: '玩家试玩记录规范',
          type: 'json',
          value: {
            anonymous_participant_ids: ['P01', 'P02', 'P03'],
            counterbalanced_orders: { P01: 'D4->D8', P02: 'D8->D4', P03: 'D4->D8' },
            intervention_log_required: true,
            privacy_export_rule: '离线导出仅含匿名编号，默认排除原始个人资料',
          },
          description: '记录匿名参与者编号、试玩顺序和干预，禁止与自动策略数据混算',
          keyInDiffAndReport: true,
        },
      ],
    },
  }
}
