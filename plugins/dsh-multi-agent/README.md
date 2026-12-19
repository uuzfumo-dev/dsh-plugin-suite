# @gufch3/dsh-multi-agent

简体中文 | [English](./README.en.md)

**跨机器、跨引擎，依然是原汁原味的 DeepSeek Harness。**

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）里直接运行 **Antigravity**（Gemini / Claude / GPT）和 **OpenAI Codex**，覆盖本机与 SSH 远端主机，所有交互保持 DSH 原生风格。

## 核心特点

### 任意主机，打开即用
- **本机与 SSH 统一管理**：从 `~/.ssh/config` 导入或手动添加远端主机，在同一个目录选择器里浏览和挂载本机与 SSH 工作区。
- **独立账号与实时额度**：按主机和引擎隔离登录态，互不干扰；在主机卡片里直接查看 Antigravity 和 Codex 的剩余额度与重置倒计时，本机与 SSH 远端都支持。

### 多引擎协作，不只是切模型
- **同会话自由切换**：在同一个对话里随时在 Antigravity、Codex 和 DeepSeek 之间切换，自动承接前序对话并保留各自线程。
- **异步跨引擎子对话**：跨引擎、跨主机派发后台子任务，主对话无需轮询等待；每个子对话完成后，DSH 自动唤醒父对话送达结果。
- **`/btw` 旁问**：输入 `/btw <问题>`（或 `/btw @codex <问题>`）在右侧栏临时追问，不打断主对话。旁问沿用主对话的权限，主对话是完全权限时可以直接读写；满意后一键填回、发回或转为独立会话。

### 贴合 DSH 原生表现
- **零外部依赖，界面一致**：无运行时第三方依赖（`dependencies: {}`），全部界面复用 DSH `0.3+` 原生组件与主题变量，适配浅/深色、中英文和窄屏。
- **完整原生工作流**：支持图片与文件附件、回复下方收起态变更卡片与右侧栏 Diff 审查、本机与 SSH 文件右侧栏预览、真实上下文占比、原生审批卡与提问卡，以及 Codex 真只读 `/plan` 模式。
- **按需扩展，零打扰默认**：不改动现有的默认预设和默认模型；定时任务与后台作业桥接（`dsh_schedule` / `dsh_job`）、左侧栏快捷入口和宿主自重启均默认关闭，按需开启。

## 界面预览

| 设置页、SSH 主机与双引擎实时额度 | 统一本机 / SSH 工作区目录选择器 |
| :---: | :---: |
| ![设置页、SSH 主机与双引擎实时额度](./assets/screenshot-settings.png) | ![统一本机 / SSH 工作区目录选择器](./assets/screenshot-directory.png) |

| 原生文件变更卡片与右侧栏 Diff 审查 | 异步跨引擎子对话自动唤醒与 `/btw` 旁问 |
| :---: | :---: |
| ![原生文件变更卡片与右侧栏 Diff 审查](./assets/screenshot-diff-review.png) | ![异步跨引擎子对话自动唤醒与 /btw 旁问](./assets/screenshot-subagent-btw.png) |

## 安装

将 `<profile>` 替换为 DSH Web 或 Desktop 当前使用的 profile（如 `web`）：

```sh
# 通过 npm 安装
dsh plugin --profile <profile> add @gufch3/dsh-multi-agent
```

```sh
# 或安装 GitHub Release 最新预构建包
dsh plugin --profile <profile> add https://github.com/gufch3/dsh-multi-agent/releases/latest/download/dsh-multi-agent.tgz
```

也可在 `dshmarket`（[DSH Plugin Market](https://github.com/dsh-market/dsh-market)）中搜索 `@gufch3/dsh-multi-agent` 安装。

## 上手三步

1. 打开 **设置 → 外部 Agent**，启用已安装的引擎并选择默认模型与思考强度（模型列表会自动从 CLI 刷新）。
2. 在 **主机** 里展开本机或添加 SSH 主机，点击 **探测** 后完成登录（Codex 支持浏览器 OAuth、设备码和 API Key），登录后即可在卡片下方看到实时额度。
3. 点左侧栏 **添加工作区** 选择本机或 SSH 目录，在 **标准模式** 下直接选择 Antigravity 或 Codex 模型即可开始使用。

## 前置条件

- Node.js `^24.22.3 || >=26.13.1`，DSH `>=0.3.0-rc.1 <0.4.0`。
- 目标主机（本机或 SSH 远端）已安装 `agy` 或 `codex` CLI。
- 使用 SSH 工作区需要本机 OpenSSH 客户端及远端 POSIX `sh`、`base64`；使用远端子对话/自动化或 SSH Antigravity 额度查询需要远端有 `python3`。

## 安全、排错与卸载

外部 CLI 以本机 DSH 用户或远端 SSH 用户身份运行，DSH 权限预设会直接映射到底层策略；无人值守子对话触发越界写操作时直接拒绝。更多隔离与安全细节见 [SECURITY.md](./SECURITY.md)。

| 常见现象 | 排查方法 |
| --- | --- |
| SSH 密钥提示密码短语 | 用 `ssh-agent` 加载密钥，并确认运行 DSH 的用户可访问该 agent。 |
| 找不到 `agy` / `codex` | 确认目标主机可调用对应 CLI；若非交互式 SSH 的 `PATH` 不同，在主机卡片填写完整路径。 |
| Codex 登录 1455 端口被占 | 释放 1455 端口、按提示粘贴回调 URL，或改用设备码登录。 |
| 额度查询失败 | 检查该主机卡片的代理配置后点刷新图标重试；SSH Antigravity 额度需要远端安装 `python3`。 |
| SSH 禁用了端口转发 | 主对话会自动降级运行，依赖反向隧道的远端子对话与自动化工具暂不可用。 |

**卸载**：先在插件可用时取消其创建的定时/后台任务、退出登录并移除 SSH 挂载，再运行 `dsh plugin remove @gufch3/dsh-multi-agent`（或在市场卸载）。如需彻底清理数据，删除配置中的 `dataDir`（默认 `~/.dsh/plugins-data/dsh-multi-agent/`）及各 SSH 主机 `~/.dsh-agent-bridge/auth/clients/<id>/` 下的插件目录。

## 本地开发

```sh
npm run build:client
npm run check:client
npm test
npm pack
```

代码结构与提交流程见 [CONTRIBUTING.md](./CONTRIBUTING.md)，版本变化见 [CHANGELOG.md](./CHANGELOG.md)。
