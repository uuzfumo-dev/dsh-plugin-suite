# 更新日志 / Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [语义化版本](https://semver.org/lang/zh-CN/) 规范。  
This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.4] - 2026-12-19

### 中文

#### 修复
- Codex 连续发送的多条消息现在分段显示。进度说明不再和最终答复连在一起，答复开头的 Markdown 标题也能正常显示。

### English

#### Fixed
- DSH now displays consecutive Codex messages in separate text blocks. Progress updates no longer run into the final answer, and Markdown headings at the start of the answer render correctly.

## [0.1.3] - 2026-12-15

### 中文

#### 精简预设与降低标准模式干扰
- **移除独立的 `External Agent` 预设**：直接在 DSH 标准模式（或其它原生模式）的模型菜单里选择 Antigravity / Codex 即可对话；派发 Codex / Antigravity 子对话与外部 `/btw` 时自动复用 DSH 内置的 `chat` 预设（不加载 DSH 本地文件/终端/技能工具，也不在模式菜单中增加多余项），派发 DeepSeek 子对话继续使用 `standard` 预设。旧配置中的 `presetId: "external-agent"` 自动迁移为 `chat`。
- **斜杠命令按当前选中模型动态切换**：监听会话的 `model/selection` 事件，切到 Antigravity 时挂载外部 `/compact` 与 Antigravity 专属命令（`/boost`、`/swarm` 等），切到 Codex 时仅挂载 Codex `/compact`（不再混入 Antigravity 命令），切回 DeepSeek 时立即卸载全部外部命令、完整还原原生命令。
- **懒挂载 `/btw` 父会话守卫**：仅在真正发起 `/btw` 时才为父会话挂载静默回传守卫，不再对普通标准模式会话包装 `followup`/`steer`/`inject`。

#### DSH 0.3 适配
- **支持 DSH `0.3.0-rc.1+` 与 Node 24+**：版本要求更新为 `engines.dsh >=0.3.0-rc.1 <0.4.0` 与 `engines.node ^24.22.3 || >=26.13.1`。
- **修复外部引擎工具轨迹写入**：优先从 `@deepseek-ai/dsh-session-store` 解析 `appendPluginRecord`，恢复外部引擎调用在折叠抽屉中的结构化工具行与变更卡片。
- **对齐官方子代理模型、委派深度与工具按域注册**：原生子任务遵守 `subagentModelSelection` 的允许列表与默认模型，非 DeepSeek 供应商不再误标为 `[DeepSeek]`；`maxDepth = 0` 时禁止委派（用户主动发起的 `/btw` 不受阻）；改用 `ctx.tools.include()` 按会话范围暴露 `dsh_*` 工具，关闭跨引擎子对话或达到最大深度时不再向原生模型注入工具定义或系统提示词。
- **跟进 DSH 0.3 会话、审批与前端 API 变更**：审批卡改用 `remember` 回调以适配新版「记住选择」勾选框；会话与历史读取改用 `session.deriveMessages()`、`session.snapshotEvents()` 与 `sessionPersistence.open/stat`；前端移除已废弃的 `sessions.refreshSubagents`/`openSubagent` 调用；更新 `/btw` 命令提示，去掉过时的只读说明。

#### 旁问分支的读写
- **`/btw` 旁问沿用主对话的权限，不再固定只读**：旁问建立时接续主对话当时的权限预设，之后是它自己的，可以在旁问标签页里改。主对话是完全权限时，旁问直接读写，不出审批卡。DSH 不允许子会话自己弹卡，所以旁问需要审批时卡片弹在主对话里，命令、文件变更、向用户提问都是这样；卡片上写明来自哪条旁问。主对话的计划模式不传给旁问。
- **旁问转为独立会话后，权限跟着原对话走**：从 `/btw` 分支转出的独立会话用的是原主对话的权限预设；原对话没加载或它的预设无法对应时，用 Profile 的默认预设。

#### 主机额度
- **Antigravity 报 429 后能记下主机的额度冷却了**：之前回调里引用了一个未声明的变量，报错被吞掉，冷却状态没有写入。

### English

#### Simplified Preset & Lower Standard-Mode Footprint
- **Removed the separate `External Agent` preset**: select Antigravity or Codex directly from the model picker in Standard (or any native) mode. Delegated Codex/Antigravity subagents and external `/btw` threads now use DSH's built-in `chat` preset (no DSH local file/shell/skill tools or extra preset in the picker), while DeepSeek subagents continue using `standard`. Existing configs with `presetId: "external-agent"` migrate automatically to `chat`.
- **Model-driven slash commands**: listen for `model/selection` events so Antigravity gets `/compact` plus Antigravity commands, Codex gets only Codex `/compact` (no Antigravity command clutter), and switching back to DeepSeek disposes all external commands cleanly.
- **Lazy `/btw` settlement guard**: attach the parent wakeup guard only when a `[BTW]` side thread is actually opened, leaving ordinary Standard-mode sessions untouched.

#### DSH 0.3 Compatibility
- **Support DSH `0.3.0-rc.1+` and Node 24+**: updated `engines.dsh` to `>=0.3.0-rc.1 <0.4.0` and `engines.node` to `^24.22.3 || >=26.13.1`.
- **Restore structured tool rows for external engines**: resolve `appendPluginRecord` from `@deepseek-ai/dsh-session-store` first so external tool trajectories and changed-files cards render as structured rows instead of falling back to plain thinking text.
- **Honor official subagent model policy, delegation depth, and scoped tools**: native subagents now follow `subagentModelSelection` allowed routes and default route and display the actual model/provider tag instead of hardcoding `[DeepSeek]`; `maxDepth = 0` blocks model delegation while keeping user-initiated `/btw` usable; native `dsh_*` tools now register via `ctx.tools.include()` so disabling cross-engine subagents or hitting `maxDepth` removes both tool definitions and prompt guidance cleanly.
- **Adapt to DSH 0.3 session, approval, and client API changes**: migrated approval cards from `onAlways` to `remember`, moved session reads to `session.deriveMessages()` / `session.snapshotEvents()` and `sessionPersistence.open/stat`, removed deprecated client `sessions.refreshSubagents`/`openSubagent` calls, and updated `/btw` command text to reflect inherited permissions.

#### Side Thread Access
- **`/btw` side questions take the main conversation's permissions instead of a fixed read-only mode**: when a side question opens, it takes the main conversation's permission preset at that moment; afterwards the mode is its own and can be changed from its tab. Under full access the side question reads and writes directly, with no approval card. DSH does not let a child session raise a card itself, so a side question's approvals appear in the main conversation: commands, file changes, and user questions alike. Each card names the side thread it came from. Plan mode is not carried over.
- **A side thread promoted to a standalone session keeps the origin conversation's permissions**: the session forked from a `/btw` branch takes the preset of the conversation the branch was opened from, or the profile default when that conversation is not loaded or is on a custom preset.

#### Host Quotas
- **Antigravity quota cooldowns are recorded after a 429**: the callback referenced an undeclared variable and the error was swallowed, so the cooldown was never written.

## [0.1.2] - 2026-12-03

### 中文

#### 子对话事件唤醒与主机额度展示
- **跨引擎子对话改为默认后台运行、完成后自动唤醒**：`dsh_spawn_subagent` 现在默认后台启动（`wait=false`、`delivery: 'parent'`），派发后主对话立刻结束当前轮次，不用再循环调用 `dsh_wait_subagent` 干等。每个子对话完成时，DSH 会自动唤醒父对话送达结果（空闲时走 `followup`，运行中走 `steer`）。显式传入 `wait=true` 时若等待超时，会在后台补一次 `subagent-settled` 通知并防止重复投递；`dsh_wait_subagent` 改为多子对话并发等待；`dsh_send_subagent_message` 给运行中的同步子对话发追问时也会挂载自动唤醒。
- **主机卡片新增 Antigravity 与 Codex 实时额度**：打开 **设置 → 外部 Agent**，已登录的本机卡片会自动显示两个引擎的剩余额度，SSH 主机卡片展开时自动查询，每个引擎卡片右上角支持手动刷新。Antigravity 显示套餐等级、Gemini 与 Claude / GPT 的 5 小时和周限额及重置倒计时，Token 过期时通过 `agy acp` 自动刷新（不硬编码 OAuth 密钥），SSH 远端经 stdin 运行 Python 探针查询；Codex 读取官方 `account/rateLimits/read` 并合并实时推送，显示套餐、5 小时/周限额与可用重置次数。界面全部使用 DSH 原生组件和主题变量，适配浅/深色、中英双语和 `640px` 窄屏。

#### 原生交互细节与运行时对齐
- **设置页与主机卡片去原生 HTML 控件**：模型、思考强度和平台下拉全部改用 DSH 原生 `Menu`；高级设置和 SSH 挂载列表改为受控折叠按钮；已登录的 Antigravity 和 Codex 统一为单行「探测 + 管理登录 ▾」布局，退出登录仍需行内二次确认。
- **子对话行直跳右侧栏，搜索与网页接入原生块**：派发/追问子对话的工具行改为结构化摘要并附带单行「打开子对话」按钮（直接打开右侧栏对应子对话），图标对齐 DSH 原生双人图标；搜索、文件查找和网页工具按输出结构渲染原生 `SearchBlock` / `WebBlock`，无法解析时回退原纯文本输出。
- **命令流式输出与编辑回滚同步**：Codex（`item/commandExecution/outputDelta`）和 Antigravity 在命令运行中按 200ms 节流将最近 64 KiB 输出实时推入 `TerminalBlock`；在 DSH 里编辑重发或回滚历史消息时，两个引擎都会检测轮次指纹变化并自动新建后端线程重新播种截断后的上下文（正常续聊、自动唤醒、`/compact` 和 `/btw` 不受影响）。

#### 权限边界与子对话稳定性
- **修复委派子代理权限反转与后台静默挂死**：区分 `danger-full-access + never`（自动放行）与 `workspace-write + never`（禁止弹窗且越界立即拒绝）；无人值守子代理（`origin === 'subagent'`）在 Antigravity、Codex 及自动化写操作触发越界审批时立即 fail-closed 拒绝，不再向未打开的右侧栏发送审批卡导致父会话干等超时。
- **修复 Codex `/plan <task>` 伪只读**：在 Codex 会话执行 `/plan` 时同步启用原生 Plan 模式（在未挂载 `planMode` 服务的预设下自动切入只读沙箱兜底），并与 `/plan off` 对称退出。

#### 跨引擎连续性与连接兼容
- **打通主会话跨引擎双向续接**：同一会话从 Codex / DeepSeek 切换至 Antigravity（或切换主机）时自动播种前序对话历史；`links.json` 兼容按引擎分槽保留各自线程/会话句柄，来回切换不丢原线程。
- **SSH 远端文件预览容忍登录 Banner**：`readRemoteFile` 不再因远端 `/etc/profile` 或 PAM 输出前导欢迎词而报预览失败。
- **Codex 隔离凭证与环境变量加固**：本机、SSH 及登录流程的 Codex 启动参数统一前置 `-c cli_auth_credentials_store="file"`，防止与宿主系统钥匙串/凭据管理器互踩；本机启动默认剥离宿主继承的 `OPENAI_API_KEY`（在主机 `env` 显式配置时保留），避免劫持 OAuth 登录态。

#### 诊断与安全守卫
- **修复客户端模块注册 ID 与包名不一致**：`scripts/build-client.mjs` 改为从 `package.json` 自动读取包名（`@gufch3/dsh-multi-agent`）写入 `__ModuleLoader__.load`，修复 v0.1.1 切换 scoped 包名后客户端设置页与 SSH 远端文件预览无法加载的问题，并在单测中锁定契约。
- **Antigravity 429/403 错误分类提示**：针对 RPC 报错与 `agy` 本轮 stderr 识别 `429 RESOURCE_EXHAUSTED`（`RATE_LIMIT`）与 `403 TOS_VIOLATION`（`AUTH`）并输出清晰中英文诊断提示，不扫描回复正文、不自动中断瞬时重试。
- **HTTP 接口体积上限与契约测试门禁**：管理接口 `readJsonBody` 新增 256 KiB 上限并返回 HTTP `413`，同时为管理类 POST 补齐同源与 `application/json` 纵深校验；测试套件升级为针对真实 `@deepseek-ai/dsh-client-ui-primitives` 导出表的严格符号契约校验与 MCP Schema `< 32 KiB` 断言。

### English

#### Event-Driven Subagent Wakeups & Live Host Quotas
- **Background subagents wake the parent automatically**: `dsh_spawn_subagent` now defaults to background delivery (`wait=false`, `delivery: 'parent'`). The parent turn finishes immediately without polling `dsh_wait_subagent`, and DSH wakes the parent as each child finishes (`followup` when idle, `steer` when busy). Explicit `wait=true` timeouts fall back to a single deduplicated `subagent-settled` notice; `dsh_wait_subagent` waits concurrently across multiple children under one deadline; and `dsh_send_subagent_message` arms automatic wakeup for running synchronous children.
- **Live Antigravity and Codex quotas on Host Cards (Local + SSH)**: Open **Settings → External Agents** to view remaining quotas directly under signed-in engines (local loads automatically, SSH hosts load on expand, and each engine has a manual refresh button). Antigravity displays plan tier, Gemini and Claude/GPT 5h/weekly meters, and reset countdowns, refreshing expired tokens via `agy acp` with no hardcoded OAuth secrets (and via an SSH stdin Python probe for remote hosts). Codex reads `account/rateLimits/read` and merges live `account/rateLimits/updated` pushes, showing plan tier, 5h/weekly windows, and available reset credits. Styled with native DSH UI primitives and theme tokens for Light/Dark, EN/ZH, and `640px` viewports.

#### Native Controls, Tool Blocks & Session Sync
- **Native DSH controls across Settings and Host Cards**: Replaced remaining raw `<select>` dropdowns (model, reasoning effort, host platform) with DSH `Menu` portals and replaced `<details>` blocks (Advanced settings, SSH mounts) with controlled disclosure buttons. Signed-in Antigravity and Codex cards now share the same single-row Probe + Manage sign-in layout with inline sign-out confirmation.
- **Clickable subagent rows and native `SearchBlock` / `WebBlock`**: Subagent tool rows now render a structured summary with a one-click button to open the child conversation directly in the right sidebar (using DSH's native people icon). Search, glob, and web tool outputs render via native `SearchBlock` and `WebBlock`, falling back cleanly when unstructured.
- **Live command output streaming and rewind/edit sync**: Codex (`item/commandExecution/outputDelta`) and Antigravity stream the latest 64 KiB of running command output into `TerminalBlock` (throttled to 200ms). Editing and resending or rewinding an earlier message in DSH is detected via turn fingerprints so both engines automatically spin up a fresh backend session seeded from the updated history without false resets on wakeups, `/compact`, or `/btw`.

#### Permission Boundaries & Subagent Reliability
- **Fix delegated subagent permission inversion and background hangs**: Distinguish `danger-full-access + never` (auto-approve) from `workspace-write + never` (fail-closed without prompting). Unattended subagents (`origin === 'subagent'`) now fail closed immediately on out-of-scope Antigravity, Codex, and automation write approvals instead of hanging for 90s waiting on an unseen approval card.
- **Enforce real read-only mode on Codex `/plan`**: Running `/plan` in Codex sessions now enables native Plan Mode (with a read-only sandbox fallback when the preset omits `planMode`) instead of relying solely on prompt wording, symmetrically cleared by `/plan off`.

#### Cross-Engine Continuity & Connectivity
- **Bidirectional cross-engine handoff & per-engine link retention**: Switching a session from Codex/DeepSeek to Antigravity (or across hosts) now seeds prior visible history automatically, and `links.json` preserves per-engine handles (`byEngine`) so switching back reuses the original thread/session while keeping legacy files compatible.
- **Tolerate SSH login banners in remote file preview**: `readRemoteFile` now skips leading `/etc/profile` or PAM greeting lines before the preview header while preserving strict payload validation.
- **Codex isolated credential store & env hygiene**: Local, SSH, and login Codex spawns all pass `-c cli_auth_credentials_store="file"` to prevent OS keychain collisions, and local Codex spawns strip host-inherited `OPENAI_API_KEY` unless explicitly configured in `host.env`.

#### Diagnostics & Safety Guards
- **Fix client bundle module ID mismatch after package scoping**: `scripts/build-client.mjs` now derives the `__ModuleLoader__.load` module `id` directly from `package.json` (`@gufch3/dsh-multi-agent`), fixing client settings UI and SSH file-preview loading under the scoped package name and locking the invariant in `test/smoke.mjs`.
- **Antigravity 429/403 classification**: Classify RPC errors and turn-scoped `agy` stderr for `429 RESOURCE_EXHAUSTED` (`RATE_LIMIT`) and `403 TOS_VIOLATION` (`AUTH`) with bilingual troubleshooting hints without scanning assistant text or auto-cancelling transient retries.
- **256 KiB / HTTP `413` body guard & strict test contracts**: Cap JSON request bodies at 256 KiB with HTTP `413`, enforce same-origin and `application/json` checks on management POST routes, verify every imported `@deepseek-ai/dsh-client-ui-primitives` symbol against the real export table, and assert `MCP_TOOLS` stays under 32 KiB.

## [0.1.1] - 2026-12-01

### 中文

#### 变更审查与文件预览
- **回复下方显示文件变更卡片**：当轮修改的文件会以 DSH 原生收起态卡片显示在回复下方，悬停可预览改动，点击在右侧栏打开完整的差异审查标签页（已有 DSH 原生改动卡片时不再重复显示）。
- **SSH 远端文件右侧栏预览**：SSH 会话里的文件链接现在直接在右侧栏只读标签页中打开并高亮显示（仍受工作区路径限制），不再弹出旧版窗口。
- **本机 `file://` 链接直接跳行**：回复中的本机 `file://` 链接会自动转为 DSH 原生文件链接，点击即可在右侧栏打开并定位到对应行号。

#### 模型与上下文
- **模型列表自动刷新与保存**：启动后、每 6 小时、点击设置页刷新、测试主机连接或登录成功后，插件会自动拉取 Antigravity 和 Codex 的最新可用模型并保存到 `catalogs.json`；内置默认列表中已下线的模型也已清理。
- **更准确的上下文窗口与占用显示**：根据引擎返回的真实用量，按主机和模型记录上下文上限；首轮对话中会实时更新占用比例，同时修正了推理 Token 在非缓存输入中的计算。

#### 界面与稳定性
- **全面改用 DSH `0.2.2-rc.5` 原生组件**：工具调用行、目录选择器、设置页、主机与挂载管理和 `/btw` 操作栏全部改用 DSH 公开组件与主题颜色变量，去除了硬编码颜色，并删掉了旧版日志迁移脚本。
- **修复可选服务缺失时的报错**：修复 7 处访问未挂载 Cordis 可选服务时的写法，避免可选服务缺失时触发警告或异常。
- **修复界面细节**：修正引擎设置中「全部显示」按钮的显隐判断；切换界面语言时，已打开的差异审查标签页标题会即时更新。

### English

#### Change Review & File Previews
- **Native changed-files card below replies**: Edited files now appear under the reply in DSH's collapsed changed-files card with hover previews and click-to-open right-sidebar diff tabs (hidden automatically when DSH renders its own deliverables card).
- **Right-sidebar SSH file previews**: Clicking a file link in an SSH session now opens a syntax-highlighted read-only tab in the right sidebar—confined to the mounted workspace—instead of a modal dialog.
- **Line-jump local `file://` links**: Local `file://` links in replies convert to native DSH file links and jump straight to the target line in the right sidebar.

#### Models & Context
- **Automatic model list refresh and persistence**: Available Antigravity and Codex models are saved to `catalogs.json` and refreshed after startup, every 6 hours, on manual refresh, on host probe, and after sign-in. Retired fallback defaults have been removed.
- **Accurate context window and occupancy**: Context limits are learned per host and model from live engine usage, updated mid-turn on Turn 1, and corrected for reasoning tokens in uncached input counts.

#### UI & Stability
- **DSH `0.2.2-rc.5` native UI alignment**: Tool rows, the directory picker, settings, host/mount controls, and the `/btw` dock now use official DSH UI primitives and theme tokens with no hardcoded colors. Removed the legacy tool-log migration script.
- **Safe optional Cordis service lookups**: Fixed 7 fallback lookups so missing optional services never trigger Cordis getter warnings or errors.
- **UI fixes**: Fixed the visibility condition for the "Show all" models button, and updated open diff-review tab titles immediately when switching between Chinese and English.

## [0.1.0] - 2026-11-30

### 中文

- **双外部 Agent 引擎**：在 DSH 原生对话中接入 Antigravity（`agy acp`）和 Codex（`codex app-server`），支持按引擎配置默认模型、思考强度与可见模型。
- **本机与 SSH 远端主机**：按主机和引擎隔离登录态，支持导入 `~/.ssh/config`、连接与 CLI 检测、行内账号显示，以及本机与 SSH 工作区目录浏览和挂载。
- **原生权限、审批与提问**：将 DSH 权限预设与 Plan 模式映射为引擎策略，使用原生审批卡和提问卡处理交互，并按会话依次排队。
- **跨引擎子对话与可选自动化**：通过本地鉴权 MCP（远端经 SSH `-R` 转发）创建和联动原生子对话，并可按需开启定时任务与后台作业桥接。
- **只读 `/btw` 旁问**：在右侧栏打开只读 `[BTW]` 子对话（支持 `@codex`、`@gemini`、`@deepseek` 及主机/挂载名），支持填回、发回或转为独立对话。
- **主对话附件与工具记录**：支持向双引擎发送图片和本机/SSH 文件附件，以可折叠的单行记录展示工具调用、退出码与错误信息。
- **双语界面与运行保护**：随 DSH 语言切换完整中英文界面，活跃轮次期间延迟释放进程，附带 Node.js 20/22 CI 检查。

### English

- **Dual external agent engines**: Run Antigravity (`agy acp`) and Codex (`codex app-server`) inside native DSH conversations with per-engine default models, reasoning effort, and model visibility controls.
- **Local and SSH remote hosts**: Isolate credentials per host and engine, import `~/.ssh/config`, probe connections and CLIs, show signed-in accounts inline, and browse or mount local and SSH workspaces.
- **Native permissions, approvals, and questions**: Map DSH permission presets and Plan Mode to engine policies, and handle approvals and interactive questions through native DSH cards queued per session.
- **Cross-engine subagents and opt-in automation**: Spawn and message native child conversations across engines and hosts via loopback-authenticated MCP (over SSH `-R` for remote hosts), with opt-in schedules and background jobs.
- **Read-only `/btw` side threads**: Open read-only `[BTW]` child conversations in the right sidebar (`@codex`, `@gemini`, `@deepseek`, or host/mount targets) with dock actions to insert back, send back, or promote.
- **Attachments and compact tool rows**: Pass images and local/SSH files to both engines and show collapsible single-line tool rows with exit codes and error highlights.
- **Bilingual UI and lifecycle safety**: Full Simplified Chinese and English UI following `ctx.locale`, deferred process disposal during active turns, and Node.js 20/22 CI checks.
