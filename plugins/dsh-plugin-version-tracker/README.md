# dsh-plugin-version-tracker

DeepSeek Harness (DSH) 插件版本追踪插件。通过 DSH 官方 `plugins.tab`、`plugins.detail.badge`、`plugins.detail.section` 扩展点挂载，在插件页提供独立的 **「版本追踪」** 标签页，并与本地已安装插件实时联动。

## 功能特性

- **三种版本追踪来源**：
  - **插件市场索引源**：支持直接复用 DSH 已配置的插件市场索引，或填写自定义 JSON / GitHub 索引 URL，支持在线预览列表并单个或批量导入追踪。
  - **npm 包名**：支持官方 npmjs / npmmirror / 自定义 registry，支持指定 `dist-tag` 与预发布版本开关。
  - **GitHub 链接**：支持 `https://github.com/owner/repo`、带分支/子目录路径的 URL、`github:owner/repo` 及 `owner/repo` 简写；支持 **自动识别**（Release → Tag → `package.json` → Commit）或手动指定仅追踪 Release / Tag / 分支 Commit / `package.json`。
- **与已安装插件联动**：
  - 自动读取当前 profile 的已安装插件列表，对比本地版本（含 Git 固定 Commit SHA、`link:` 本地维护插件）与远端最新版本。
  - 在已安装插件详情页通过 `plugins.detail.badge` 显示「有新版本」徽标，并通过 `plugins.detail.section` 展示远端版本与快捷检查按钮。
  - 支持直接唤起 DSH 原生安装/更新弹窗（或跳转到已安装插件详情页走官方 npm 更新流程）。
- **批量导入 & 定时检查**：
  - 一键从当前已安装的第三方插件自动识别并导入（自动区分 npm、Git 仓库和带 repository 字段的本地 `link:` 插件）。
  - 可选配置定时自动检查间隔（默认关闭）与本地 GitHub Token（仅保存在 `~/.dsh/plugins-data/dsh-plugin-version-tracker/<profile>.secrets.json`，权限 `0600`，不回传明文）。

## 开发与验证

```bash
npm install
npm run check
```
