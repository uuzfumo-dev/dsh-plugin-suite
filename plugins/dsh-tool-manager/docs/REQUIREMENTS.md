# `dsh-tool-manager` 插件工具管理器 — 需求文档

- **插件名称**：`dsh-tool-manager`（插件工具管理器）
- **插件形态**：纯外部 DSH 插件（Host + Web Client，不修改任何 DSH 内核或内置包代码）
- **目标平台**：DeepSeek Harness (`^0.3.0-rc.2`)
- **文档状态**：已确认（Confirmed v1）

---

## 1. 背景与目标

### 1.1 背景
随着 DSH 安装的外部插件增多（如 Gmail、百度网盘、OCR 等各含数个至数十个工具的插件），直接将所有已启用插件的工具全部暴露给模型会带来两个问题：
1. **上下文膨胀**：大量低频工具的 JSON Schema 与 `guidance` 提示词在每次请求中持续消耗 Token。
2. **工具选择干扰**：工具列表过长会降低模型选择高频核心工具的准确率。

另一方面，用户又不希望直接“禁用”这些插件——因为它们的非工具能力（右侧栏面板、设置页、OAuth 维护、点击引用到输入框、后台状态等）仍需保持在线可用。

### 1.2 核心目标
设计并实现 `dsh-tool-manager` 插件工具管理器，实现以下目标：
1. **托管但不停用**：用户可将选定的不常用插件纳入托管；这些插件继续保持启用，仅其 Agent 工具默认不暴露在模型上下文中。
2. **Agent 自主发现与启用**：向模型提供精简的搜索与启用工具，使 Agent 能按关键词检索被托管插件并按需启用。
3. **显式 `@` 引用前置直用**：用户在输入中直接 `@插件`（如 `@Gmail 帮我总结最近的邮件`）时，在模型调用之前启用该插件的全部工具，当步直接可用。
4. **插件自定义引用前置直用（可选协作扩展点）**：通过可选协作扩展点，当用户使用受托管插件自行注册的引用（如 `[引用了某个Gmail邮件] 帮我总结这篇邮件`）时，在模型调用之前启用该插件的全部工具，当步直接可用。
5. **会话内持久有效、跨会话隔离**：工具一旦在某会话启用，在该会话生命周期内保持启用，且不影响其他会话。
6. **严守宿主执行与安全契约**：**禁用代理调用路径**；所有被托管插件的工具在激活后，均按真实工具身份由模型直接走宿主 `ctx.tools.execute()` 分发，完整保留审批、守卫、审计、UI 展示、执行主机、取消与错误处理。

### 1.3 非目标与红线约束（Non-Goals & Invariants）
- **禁止提供代理执行工具**（如 `tool_manager_call` / `invoke_tool`）：因 DSH 架构下代理路径无法在不破坏 `tool/call` & `tool/result` 审计契约、`dsh-tool-exec-host` 包装、并发屏障分类与审批关联的前提下 100% 等价宿主分发，本插件明确禁用代理调用。
- **不修改 DSH 核心代码**：严格作为纯外部 Cordis 插件，仅使用公开/受支持的宿主与客户端扩展点，卸载后完整回滚无残留。
- **不强制第三方插件适配**：未接入协作扩展点的插件同样可以被托管，并完整支持 `@插件` 引用与 Agent 搜索启用。

---

## 2. 术语定义

| 术语 | 定义 |
|---|---|
| **受管插件（Managed Plugin）** | 被用户在 `dsh-tool-manager` 中勾选纳入托管的已启用插件。 |
| **会话激活（Session Activation）** | 针对单个活跃 `Agent`（对应一个 Session）解除某受管插件工具隐藏的操作。 |
| **归属索引（Ownership Index）** | 插件实例（`entryId`）与其注册工具名列表之间的映射关系。 |
| **可选协作扩展点（Collaborative Extension Point）** | `dsh-tool-manager` 暴露的可选 Cordis 服务 `ctx.toolManager`，供受管插件自愿注册引用识别器与元信息。 |
| **`ToolStep` 边界** | DSH `ReactLoopAgent.preStep()` 在每次模型调用前执行 `ToolStep.capture(ctx.tools, agent)` 冻结当步可见工具快照的时刻。 |

---

## 3. 功能需求

### FR-1：插件托管配置与管理界面

1. **插件清单读取**：
   - Host 侧从 `ctx.loader.entries()` 读取当前 Profile 的非组插件条目，并结合 `pluginPackages.metaOf()` 获取本地化名称、描述、图标与运行状态。
   - 自动排除不可托管条目：
     - `dsh-tool-manager` 自身；
     - DSH 内核/基础设施及根工具注册表插件（如 `dsh-tools`、`dsh-tool-registry-native`、`dsh-tool-registry-ptc`、`dsh-agent-loop` 等内置只读保护列表）。
2. **托管管理 UI（Settings 页）**：
   - 在 DSH 设置页注册专属配置卡片/分区（支持中英文 locale）。
   - 提供全局策略开关：**子 Agent（Subagent）继承父会话已激活插件**（默认关闭，即子 Agent 默认保持隐藏；开启后新建子 Agent 自动继承父会话已激活的受管插件集合）。
   - 支持勾选/取消勾选任意可托管插件纳入托管；勾选存量插件或点击“重新索引”时展示“正在索引工具”状态提示。
   - 展示每个受管插件的：
     - 显示名、包名、启用状态；
     - 已识别的工具数量及展开后的工具名列表；
     - 自定义 `@` 别名列表（如为 `dsh-gmail` 配置 `Gmail`、`邮箱`）；
     - 是否已接入协作引用扩展点（显示“支持自定义引用联动 / 仅 `@` 与搜索”状态徽标）；
     - 操作按钮：**重新索引工具**、**手动补充/编辑工具名（兜底）**。
3. **持久化存储**：
   - 托管配置、归属索引缓存与会话激活状态均持久化至插件自有数据目录（默认 `$DSH_HOME/plugins-data/dsh-tool-manager/`），不侵入 DSH Session 日志结构。
   - 提供 owner-only 鉴权的 HTTP 管理端点供前端设置页读写（无 WebServer 的 Headless/CLI 环境仍可从配置文件加载运行）。

---

### FR-2：工具隔离隐藏与归属发现（纯外部插件方案）

1. **按会话与插件维度隐藏工具**：
   - 监听 `agent/created` 事件（DSH 在首个 turn 启动前串行等待完成）。
   - 对每个受管插件 `P`（且尚未在当前会话激活），通过 `agent.ctx.tools.restrict({ deny: toolNamesOf(P) })` 施加隐藏限制，并按 `(agent, pluginId)` 保存对应的 `dispose()` 句柄。
   - **效果**：
     - `P` 本身保持启用，UI、HTTP API、后台服务、点击引用等功能均不受影响；
     - `ctx.tools.getAll(agent)` 中不包含 `P` 的工具；
     - `P` 工具自带的 `guidance` 提示词段自动隐藏；
     - Native 根注册表与 PTC 根注册表（`run_code` 绑定）下均一致隐藏。
   - 激活插件 `P` 时，仅调用该 `(agent, P)` 的 `dispose()`：
     - 立即为该会话恢复 `P` 的全部真实 `ToolDefinition`；
     - 不影响同一会话其他未激活插件；
     - 不影响其他并发或新建会话。
2. **插件 → 工具归属发现（三层策略，零核心改动）**：
   - **第一层：实时注册观测（Observer）**
     - 插件激活期间，在 `ctx.effect` 内对当前 `ctx.tools` 实例的 `register` / `include` 进行可逆观测包装；调用发生时通过 Cordis 调用方上下文 `callerCtx.fiber` 与 `ctx.loader.locate(fiber)` 精确记录 `entryId / moduleName -> toolNames`。
     - 插件卸载时自动完整还原原方法。
   - **第二层：协作扩展点自声明（Self-Declaration）**
     - 插件可申报自身的别名、简介及可选工具清单。工具清单仅作为补充提示，按 FR-5 的当前观测证据排除冲突。
   - **第三层：存量插件受控探测 + 持久化缓存 + 手动兜底**
     - 针对加载顺序早于 `dsh-tool-manager`、尚未被第一层观测到且未接入协作扩展点的存量插件：用户将其勾选纳入托管或点击“重新索引”时，管理器对该插件执行一次受控热重载以自动采集精确工具集合并写入持久化缓存（UI 提示“正在索引工具”）；若目标插件不支持热重载或重载失败，自动回退到手动填写工具名兜底。
     - 下次 DSH 启动时，即使 `dsh-tool-manager` 晚于受管插件加载，也可先依据持久化缓存立即隐藏工具，避免首轮泄漏；后续观测到新变化时自动增量更新缓存。
     - 支持在配置中手动覆盖/补充某插件的工具名（兜底方案）。
3. **动态生命周期一致性**：
   - 监听 `tools/change` 与插件状态变化：
     - 受管插件被禁用、卸载或用户取消托管时，立即释放所有活跃会话中对应的 `restrict` disposer；
     - 受管插件热重载并新增工具时，对尚未激活该插件的活跃会话自动补齐新工具的隐藏限制。
4. **已知 DSH 作用域边界（文档与 UI 需明示）**：
   - `agent.ctx.tools.restrict()` 仅作用于继承层工具（插件通过全局 `ctx.tools.register()` / `ctx.tools.include()` 注册的工具，涵盖绝大多数常规插件及 `AgentToolRegistry`）。
   - 若某个插件绕过全局层、直接往 `agent.ctx` 自身层注册工具，DSH 自身作用域规则决定其不受 `restrict` 屏蔽；此类工具不在隐藏承诺范围内。

---

### FR-3：Agent 关键词搜索与按需启用

1. **常驻元工具（仅 2 个，严禁代理执行工具）**：
   - **`tool_manager_search`**
     - 输入：`query: string`（关键词，支持空格分词多词匹配；留空时列出全部受管插件概览）、`includeActivated?: boolean`（默认 `true`）。
     - 行为：在受管插件的 `pluginId`、显示名、别名、插件描述、工具名、工具首行描述中执行关键词检索与相关性排序。
     - 输出：匹配的受管插件列表，每项包含 `pluginId`、`displayName`、`aliases`、`activated`（当前会话是否已启用）、插件简介，以及该插件下的工具名和一句话摘要（不包含完整参数 Schema，避免浪费 Token）。
     - 并发属性：`isConcurrencySafe: () => true`（纯只读查询）。
   - **`tool_manager_enable`**
     - 输入：`plugins?: string[]`（插件 ID 或别名）、`tools?: string[]`（工具名，自动反查所属受管插件）。两者至少传其一。
     - 激活粒度：**统一按所属插件整组启用**（即使传入单个工具名，也启用该工具所属插件的全部工具，与 `@` 和引用触发语义保持一致）。
     - 行为：校验目标存在性；在当前 `exec.agent` 上逐一解除对应插件的 `restrict` disposer 并持久化记录为会话已激活。
     - 输出：本次新启用的插件及其完整工具名列表、此前已启用的插件列表（幂等）、未匹配项提示。
     - 生效时机：在当前 step 返回结果后，紧随其后的下一个 step 开始前 `ToolStep.capture()` 自动包含这些真实工具，模型即可按真实工具名直调。
2. **极简提示词引导（`guidance`）**：
   - 挂载在 `tool_manager_search` 的 `guidance` 上：仅当当前会话仍存在未激活的受管插件时渲染一段极简清单（仅列插件显示名/别名与“需要时先搜索或启用”的一句话说明）；当全部受管插件均已激活或无受管插件时返回空字符串，不占任何 Token。

---

### FR-4：直接 `@` 引用插件（客户端 `@` 补全与 Chip，前置激活）

1. **客户端 `@` 补全与 Chip 展示**：
   - 通过 `ctx.inputTriggers.registerSource({ trigger: '@', name: 'dsh-tool-manager', ... })` 注册 `@` 触发源。
   - 候选列表展示当前已纳入托管的插件（显示名称、别名、图标、工具数与状态提示），支持按显示名、别名、包名实时过滤。
   - 选中候选后插入引用 Chip（例如标签为 `Gmail`），提交时由 `codec.serialize()` 序列化为无歧义的结构化引用标记（如 `[dsh-plugin:<pluginId> | <displayName>]`），剪贴板文本为 `@<displayName>`（如 `@Gmail`）。
   - 通过 `uiConversation.userText.register(...)` 与 `conversation.user.text.node` 在已发送用户消息中识别该结构化标记并还原渲染为插件引用 Chip。
2. **Host 侧精准识别（不解析手打纯文本 `@`）**：
   - Host 侧**仅识别**上述由 `@` 补全 Chip 序列化出的无歧义结构化引用标记（提取 `pluginId`），**不做**普通纯文本 `@关键词` 启发式解析，从根源避免与邮箱地址、代码注解、日志片段或 `@用户名` 冲突。
   - 命中任意受管插件的结构化引用标记后，**启用该插件的全部工具**。

---

### FR-5：受托管插件自定义引用联动（可选协作扩展点）

1. **服务契约（`ctx.toolManager`）**：
   - `dsh-tool-manager` 注册为 Cordis Service（服务名 `toolManager`），向同进程其他 Host 插件暴露可选协作接口：
     ```ts
      export interface ManagedPluginReferenceMatchInput { readonly text: string }

      export interface ContributionV1 {
        readonly protocolVersion: 1
       /** 显示名与别名（用于 @ 引用与搜索） */
       readonly displayName?: string
       readonly aliases?: readonly string[]
       /** 插件功能摘要（用于搜索） */
       readonly description?: string
       /** 可选：显式声明工具名列表，补充归属索引 */
       readonly toolNames?: readonly string[]
       /**
        * 同步判断一条用户消息是否包含本插件的引用。
        * 必须为纯同步、无副作用、快返回函数；抛出异常将被管理器隔离并记录告警。
        */
       readonly matchMessage?: (input: ManagedPluginReferenceMatchInput) => boolean
     }

      export interface ToolManagerService {
        readonly protocolVersion: 1
        readonly capabilities: readonly string[]
        tryRegisterContribution(contribution: ManagedPluginContribution): RegistrationResult
       /** 注册插件协作贡献，返回 Cordis effect disposer，随插件卸载自动注销 */
       registerContribution(contribution: ManagedPluginContribution): () => void
      }
      ```
   - 完整类型以 [protocol.d.ts](../protocol.d.ts) 为准。`protocolVersion` 独立于插件版本。能力标记为 `metadata`、`toolHints`、`syncTextMatcher`、`registrationResult`。V1 允许新增可选字段；不支持的版本拒绝注册。`tryRegisterContribution` 返回成功时的条目 ID 和注销函数，或结构化错误码。旧接口失败时告警并返回空注销函数。
   - 唯一归属键为 Cordis 调用方的 Loader 条目 ID，无法定位时拒绝；不以包名关联注册或解析 Chip。无版本注册继续兼容，但旧 `pluginId` 只能与真实条目 ID 一致，V1 不接受该字段。旧回调如依赖 `agent` 或 `message`，须迁移为仅解析 `text`。
   - **增量归属**：只依据 DSH 注册与包含的当前观测记录排除其他条目的冲突声明和自动缓存；无证据时保留为未验证提示，不按命名、前缀或外部清单推断。注销后撤销对应证据；动态包含在读取目录时重新采样，领取消息时同步限制。新观测和探测缓存仅写入实测工具，用户手工设置不被覆盖。
2. **零强耦合接入方式**：
   - 第三方/自维护插件通过可选注入接入，不将 `dsh-tool-manager` 设为硬依赖：
     ```ts
      ctx.inject(['toolManager'], (scope) => {
        if (scope.toolManager.protocolVersion !== 1 || !scope.toolManager.capabilities.includes('syncTextMatcher')) return
        scope.toolManager.registerContribution({
          protocolVersion: 1,
         displayName: 'Gmail',
         aliases: ['gmail', '邮箱'],
         matchMessage: ({ text }) => findNextGmailRef(text) !== undefined,
       })
     })
     ```
   - 当环境未安装或禁用 `dsh-tool-manager` 时，上述回调不会执行，被托管插件零报错、完全正常运行。
3. **执行约束与容错**：
   - 仅当注册方插件当前处于“受管且在本会话未激活”状态时，才会执行其 `matchMessage`。
    - 回调只收到冻结的 `{ text }`，仅同步返回 `true` 时激活。抛错、非布尔值、Promise、JS 超时均按未命中处理，连续三次失败停用该回调至重新注册。单次 JS 限时 3ms，整条消息匹配预算 5ms，耗尽则跳过剩余回调，不影响显式 Chip。此机制仅适用于可信同进程插件，不是沙箱，无法强制终止原生阻塞或已派发的异步操作。
   - 若插件卸载，其通过 `registerContribution` 注册的匹配器随 Cordis effect 自动清理。
4. **首期参考适配样例（验证用，非核心强依赖）**：
   - `dsh-gmail`：复用其 `findNextGmailRef(text)` 识别 `[gmail:<account> msg:... | ...]` / thread / attachment 引用，命中即启用全部 Gmail 工具。

---

### FR-6：前置启用时机与会话内持久保持

1. **前置触发时机（模型调用之前、当步生效）**：
   - 监听 `agent/inbox/claimed` 事件。
   - **时序保障**：在 DSH `ReactLoopAgent.preStep()` 中，`this.inbox.claim()` 同步触发 `agent/inbox/claimed`，紧随其后才调用 `ToolStep.capture(ctx.tools, agent)` 与 `systemPrompt.assemble()`。
   - 在 `agent/inbox/claimed` 回调内**同步**执行：
     1. 提取该消息中的文本内容；
     2. 解析 `@` 补全 Chip 序列化出的结构化插件引用标记（FR-4）；
     3. 执行受管且未激活插件的协作 `matchMessage`（FR-5）；
     4. 对所有命中的插件同步调用 `enablePluginForAgent(agent, pluginId)`，释放其 `restrict` disposer。
   - **效果**：
     - 用户通过 `@` 补全选中插件 Chip（如 `@Gmail 帮我总结最近的邮件`）或使用受管插件引用（如 `[引用了某个Gmail邮件] 帮我总结这篇邮件`）后，在**当次模型调用前**工具即已解锁，模型在第 1 步即可直接调用 Gmail 工具，无需多走一轮“搜索/启用”往返。
     - `agent/inbox/claimed` 覆盖 `followup`、`steer`、`inject` 全部输入路径。
2. **会话内持久保持**：
   - 激活集按 `sessionId` / `agent` 维系：一旦某受管插件通过 `@` 引用、插件自定义引用或 `tool_manager_enable` 被启用，在本会话后续所有 step 与 turn 中持续保持启用，不再重复隐藏。
   - 不同会话之间完全隔离：会话 A 启用了 Gmail，会话 B 仍保持 Gmail 隐藏。
   - `agent/disposed` 时释放内存中的活跃会话句柄与状态，防止内存泄漏。
3. **会话恢复（Resume）与子 Agent 继承策略**：
   - 将每个会话已激活的受管插件 ID 集合持久化保存在插件自有数据目录（`$DSH_HOME/plugins-data/dsh-tool-manager/`），零侵入 Session 日志。
   - 当 DSH 重启并恢复（resume）历史会话时，在 `agent/created` 阶段读取该 `sessionId` 的已激活集合并跳过对应插件的 `restrict` 隐藏，保持“会话内持续启用”体验不中断。
   - **子 Agent（Subagent）策略**：在 `agent/created` 阶段检测 `agent.session.header.parentSession`（及 `origin === 'subagent'`）：
     - **默认关闭继承（默认行为）**：新建子 Agent 独立初始化，默认隐藏所有受管插件工具，按需再启用，避免污染子 Agent 上下文。
     - **设置中开启继承**：当用户在设置页开启“子 Agent 继承父会话已激活插件”时，新建子 Agent 自动复制其 `parentSession` 当前已激活的受管插件集合并跳过对应隐藏（创建后再由父会话新激活的插件不会隐式反向扩散，保持快照语义清晰）。

---

## 4. 非功能需求与安全要求

| 维度 | 要求 |
|---|---|
| **宿主执行安全（强制）** | 严禁任何代理调用路径；所有受管工具激活后均由模型直接按真实工具名经宿主 `ctx.tools.execute()` 调用，100% 保留审批、权限预设、单调守卫、`tool/call` & `tool/result` 审计、`presentCall`/`presentResult` UI、执行主机 `resolveHost`、取消与错误处理。 |
| **前置延迟** | `agent/inbox/claimed` 总耗时目标 5ms；回调预算非整步硬实时保证。禁止在其中发起网络/磁盘 I/O。 |
| **故障隔离** | 协作插件的 `matchMessage` 抛错、归属索引缺失、缓存损坏等异常均降级告警，绝不阻塞 Agent 正常对话或导致 `preStep` 失败。 |
| **可逆性与卸载安全** | 禁用或卸载 `dsh-tool-manager` 时，自动解除所有 `restrict`、恢复被观测的 `ctx.tools` 方法、注销 `@` 源与设置页，所有插件立即恢复正常直出。 |
| **PTC 与原生双模式兼容** | 底层依赖 `ToolsService` 层的 `restrict`，在 Native root 与 PTC root（`run_code`）下行为完全一致。 |
| **权限保护** | 设置页 HTTP API 遵循 DSH owner-only 鉴权，拒绝未授权跨源或非本地宿主调用；输入做严格校验。 |

---

## 5. 验收标准（Acceptance Criteria）

1. **AC-1 托管隐藏与非工具能力存活**：将 `dsh-gmail` 纳入托管后，新建会话中模型可见工具列表不含任何 `gmail_*` 工具、系统提示词不含 Gmail 工具指引；但 Gmail 右侧栏、设置页、点击引用等功能全部正常。
2. **AC-2 `@` 补全引用当步直用**：在新会话输入框中通过 `@` 补全菜单选择 `Gmail` 插入插件引用 Chip 并发送，第 1 次模型请求中即已包含 `dsh-gmail` 的全部工具，模型可直接调用，无需额外激活轮次；已发送消息气泡正确渲染为插件引用 Chip。
3. **AC-3 普通纯文本 `@` 不误触发**：在新会话发送纯文本 `联系我 alice@gmail.com` 或未选 Chip 直接手打的 `@Gmail`，不会误触发 Gmail 插件前置启用。
4. **AC-4 协作引用当步直用**：`dsh-gmail` 接入 `ctx.toolManager.registerContribution` 后，在未启用 Gmail 工具的新会话中发送 `[gmail:...] 帮我总结这篇邮件`，第 1 次模型请求前即启用 `dsh-gmail` 全部工具。
5. **AC-5 Agent 搜索与启用**：在新会话未提 `@` 且未用引用时，向 Agent 提问“帮我查一下最近一封邮件”，Agent 可通过 `tool_manager_search` 发现 Gmail 并调用 `tool_manager_enable` 启用，在下一步直接调用真实 Gmail 工具完成任务。
6. **AC-6 会话内保持与跨会话隔离**：会话 A 启用 Gmail 后，会话 A 后续多轮普通提问（不再带 `@` 或引用）仍可直接使用 Gmail 工具；同时会话 B 中 Gmail 仍保持隐藏。
7. **AC-7 重启恢复保持**：重启 DSH 并恢复会话 A，Gmail 工具在会话 A 中仍保持启用。
8. **AC-8 宿主分发与安全契约验证**：激活后的敏感写操作（如 `gmail_send_message`）完整触发宿主审批弹窗、权限预设拦截、`tools/pre-execute` 守卫、取消中止与真实 `tool/call`/`tool/result` 日志；插件内不存在任何代理调用工具。
9. **AC-9 卸载零残留**：禁用或卸载 `dsh-tool-manager` 后，所有原受管插件工具立即对活跃及新建会话恢复正常暴露。
10. **AC-10 子 Agent 继承策略开关**：父会话已激活 Gmail 后，在默认设置下派生的子 Agent 中 Gmail 工具保持隐藏；在设置页开启“子 Agent 继承父会话已激活插件”后，新派生的子 Agent 直接拥有已激活的 Gmail 工具。

---

## 6. 已确认的设计决策（Decision Log）

| # | 决策项 | 已确认方案 |
|---|---|---|
| 1 | 插件形态 | 纯外部 DSH 插件，不修改任何 DSH 核心代码。 |
| 2 | 代理调用路径 | **彻底禁用**；激活后模型直接按真实工具身份走宿主 `ctx.tools.execute()` 分发。 |
| 3 | `@` 引用识别方式 | **仅采用客户端 `@` 补全与结构化 Chip**；不做 Host 侧手打纯文本 `@` 启发式解析。 |
| 4 | 插件自定义引用联动 | 通过**可选协作扩展点** `ctx.toolManager.registerContribution` 同步匹配，零强耦合。 |
| 5 | 存量插件归属探测 | 勾选托管或点击“重新索引”时允许执行一次受控热重载采集工具列表并持久化缓存（UI 提示“正在索引工具”）；不支持热重载时回退手动配置。 |
| 6 | 子 Agent 继承策略 | **默认保持隐藏**，并在设置页提供开关可切换为**默认继承父会话已激活集合**。 |
| 7 | 会话激活状态持久化 | 存于插件自有数据目录 `$DSH_HOME/plugins-data/dsh-tool-manager/`，零侵入 DSH Session 日志。 |
| 8 | `tool_manager_enable` 粒度 | **统一按插件整组启用**（传入单个工具名时启用所属插件全部工具）。 |
