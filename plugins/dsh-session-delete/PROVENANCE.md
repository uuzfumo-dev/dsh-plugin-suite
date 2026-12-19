# 来源与维护说明

本仓库是 `@xrn1997/dsh-session-delete@0.21.0` 的自维护分支，创建于 2026-12-17。

- 上游：[xrn1997/dsh-session-delete 在 0.21.0 的源码提交](https://github.com/xrn1997/dsh-session-delete/commit/c811926094a1a46d5c456e25e3ddcd11169abd2c)（Apache-2.0，见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。
- 相对上游的改动：包名和客户端模块 ID 从 `@xrn1997/dsh-session-delete` 改为 `dsh-session-delete`，同步源码、类型和测试；`package.json` 标为 `private`，移除 `publishConfig` 和自动 `prepack`，不经 npm 发布，以 `pnpm pack` 产出的 tarball 分发。修改源码后需先执行 `pnpm build` 再打包。Loader 条目 id 仍为 `xrn1997-session-delete`，可调项和 Agent 权限按新版接入宿主设置服务。
- 本仓库不含上游的 `AGENTS.md`（上游的发版流程与工单约定）与 `.github/`（CI 与 issue 模板）；`.gitignore` 与 `.gitattributes` 原样沿用上游。本文件代替 `AGENTS.md` 承担维护说明。
- `@deepseek-ai/schemastery` 是 peer 依赖，运行时由宿主提供；开发目录里 `node_modules/@deepseek-ai/schemastery` 可以是指向某个 DSH profile 内已安装副本的符号链接，该链接不随包分发。

## 验证环境

本仓库在以下环境完成开发与验证，`pnpm gates`（格式、类型、lint、分层与循环检查、文档链接、i18n、包形、全部单元与集成测试、构建与打包预演）在该环境下全部通过：

| 项目 | 版本 |
| --- | --- |
| 操作系统 | Ubuntu 26.04.1 LTS（linux-x64） |
| Node.js | v26.15.0（`engines.node` 要求 `>= 24`） |
| pnpm | 11.25.0（`packageManager` 字段指定） |
| DSH | 0.3.0-rc.4（兼容窗口见 [README.md 的「兼容性」](README.md#兼容性)） |

其它操作系统、Node.js 与 DSH 版本组合未经验证。
