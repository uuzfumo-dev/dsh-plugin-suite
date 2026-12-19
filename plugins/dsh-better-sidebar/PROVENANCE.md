# 本地维护说明

客户端内联依赖及图标的许可见 [第三方声明](THIRD_PARTY_NOTICES.md)，分发时请一并保留。升级上游或重新构建后，请核对 `lib/client*.js` 中的包路径和版本、`pnpm-lock.yaml` 中 Mermaid 的运行依赖及 `react-icons` 使用的图标集。按对应版本的 npm 发布包更新许可原文（`fastdom`、`strictdom` 见各自 README 的 License 章节），并检查打包清单。

基于 [omdsh-dev/DSH-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) 0.35.1（MIT）。保留本地 `src/clues` 修改和已构建的 `lib`，不自动执行上游的安装时构建或发布钩子。开发时在本目录用 pnpm 安装锁定依赖，再执行 `pnpm build`、`pnpm test`。运行依赖 `ws` 由包管理器安装。

测试相对上游的本地调整（适配套件仓库布局与中文系统 locale）：`tests/contracts/dsh-baseline.spec.ts` 仅在插件自带 `.github/workflows/ci.yml` 时校验 CI 配置；`tests/core/smoke.spec.ts` 中依赖仓库提交历史、仓库根身份与 git 提交者身份的用例改用临时 scratch 仓库；`tests/core/builtins.spec.ts` 与 `tests/sidechat/selection-quote.spec.ts` 固定 `navigator.language` 为 `en-US` 后再断言英文文案。
