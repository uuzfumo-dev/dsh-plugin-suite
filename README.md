# DSH Plugin Suite

这里集中维护多个 DeepSeek Harness（DSH）插件。每个插件位于 [plugins/](plugins/) 下的独立目录，安装、构建和测试方式以各插件的 README 为准。

> 本项目主要通过 AI 辅助开发（Vibe Coding）完成，源于个人日常使用需求，目前仍处于实验阶段。欢迎反馈问题及贡献改进。

## 本地开发

进入目标插件目录，先查看 `package.json` 中的脚本和依赖。对于带有 `package-lock.json` 的插件，可运行：

```sh
npm ci
npm run build --if-present
npm test --if-present
```

部分插件直接使用 `lib/` 下的代码，请保留这些文件。不要提交本地凭据、真实会话数据或打包产物。

## GitHub Actions

- [CI](.github/workflows/ci.yml)：分支推送和 PR 在 Node.js 24 下按变更选择插件，首次推送、公共配置变更和无法获取基线时全量检查。每周一北京时间 03:17 在 Node.js 24、26 下全量检查。手动输入 `all` 或逗号分隔的插件目录名。
- 只在同步上游版本时更新版本号。维护者核实上游来源后为相关 PR 加 `upstream-sync` 标签；直接推送只能告警。建议保护默认分支，要求 PR 和 CI 的 `Summary` 检查通过，限制标签和工作流修改权限。
- [Package and Release](.github/workflows/package.yml)：在 Actions 中选择 **Run workflow**。默认仅生成保留 14 天的 Artifact。`plugins` 可填 `dsh-gmail,dsh-bdpan`，或用 `all` 选择[分发白名单](.github/plugins.json)全部插件。构建和测试不可跳过。下载并解压后在产物目录运行 `sha256sum -c SHA256SUMS`。
- 正式发布前，在仓库 **Settings → Environments → release** 设置审批人及默认分支限制；仅声明环境名不会自动要求审批。确认默认分支 CI 结果后，选择默认分支、`all` 并勾选 `publish`。审批后从同一批产物创建 `suite-YYYY.MM.DD.<运行编号>` 快照，附带插件包、版本与提交清单和校验值。不修改插件版本，不发布到 npm。发布工作流独立运行，不会自动等待 CI。
- [Dependabot](.github/dependabot.yml) 每周检查 GitHub Actions 的固定提交引用，不更新插件依赖。

**公开仓库前请先核对整个源码树的再分发权限。** 白名单只控制工作流上传的产物，不会过滤 Git 历史或 GitHub 为标签自动生成的源码归档。授权未确认的素材应在首次公开推送前排除，或继续使用私有仓库。

## 许可与来源

本仓库收录原创插件和第三方插件。**根目录的 [MIT 许可证](LICENSE) 不代表仓库中的所有内容均按 MIT 授权。**

### 原创内容

除另有声明外，`uuzfumo-dev` 在本仓库中创作并有权授权的插件、公共代码、脚本和文档均采用 MIT 许可证。每个原创插件目录均附有独立的 `LICENSE` 文件。分发这些作品的副本或实质性部分时，请保留版权声明和 MIT 许可声明。

### 第三方内容

第三方插件、依赖、代码片段和素材的版权归各自的权利人所有。根目录的 MIT 许可证不替代或变更其原有许可，即使相关内容被纳入原创插件也是如此。

使用或再分发前，请查阅对应插件的 `LICENSE`、第三方声明及具体文件或素材的授权说明。例如：

- `dsh-session-delete` 的主体代码采用 [Apache-2.0](plugins/dsh-session-delete/LICENSE)，其中的第三方组件另见[第三方声明](plugins/dsh-session-delete/THIRD_PARTY_NOTICES.md)。
- `dsh-better-sidebar` 的代码采用 [MIT](plugins/dsh-better-sidebar/LICENSE)，客户端内联依赖及图标另见[第三方声明](plugins/dsh-better-sidebar/THIRD_PARTY_NOTICES.md)。
- `dsh-whale-widget` 的代码采用 [MIT](plugins/dsh-whale-widget/LICENSE)，但 `icon.png` 和 `assets/` 下的图片、动图、音效不在该许可范围内。按上游说明，图标仅用于标识本插件，其他素材仅供运行本插件使用。本分支尚未确认这些素材的再分发权限，详见[素材来源与许可范围](plugins/dsh-whale-widget/PROVENANCE.md)。
