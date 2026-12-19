# `dsh-gmail`

DeepSeek Harness (`dsh ^0.3.0-rc.2`) 多账号 Gmail 插件，基于 **Gmail API v1（OAuth 2.0 PKCE）** 与 Node 原生 `fetch` + `undici.ProxyAgent` 构建。

## 核心能力

- **多账号 OAuth 2.0 管理**：支持绑定、切换、测试、注销多个 Gmail 账号，支持默认账号（单账号开箱即用，Agent 工具 `account` 参数可省略），凭据与 Token 以 `0600` 权限落盘于 `~/.dsh/plugins-data/dsh-gmail/accounts.json`。
- **会话权限实时联动**：
  - `danger-full-access`：直接放行所有读写与管理操作（永久删除仍要求 `confirmPermanent: true`）
  - `auto`：只读直接放行，写入与删除走 DSH `ctx.approval.request` 审批链
  - `workspace-write` / `read-only`：强制只读，所有写操作直接硬拒绝且不弹窗
- **右侧栏独立 Gmail Tab（`kind: 'gmail'`）**：账号切换器、当前会话 Agent 权限徽章、搜索与快捷筛选、标签导航与未读计数、会话列表与批量操作、安全沙箱 HTML 邮件预览（默认拦截远程追踪图片）、写信/回复/转发/草稿、标签与过滤规则/假期自动回复管理抽屉。
- **一键点击引用与气泡回跳**：
  - 支持在会话列表、会话详情、单封邮件、单个附件一键「引用」到当前对话输入框（插入结构化引用芯片，附件同时下载并挂载为草稿附件）。
  - 发送后的 `[gmail:...]` 文本自动渲染为可点击芯片，点击直接跳回右侧栏精准定位到原账号与原邮件。
- **22 个高内聚 Agent 工具**：10 个只读工具 + 12 个写入/管理工具，覆盖搜索、阅读、会话、附件、草稿、发信、回复、转发、标签、批量整理、回收站、永久删除、过滤器、别名、自动回复与增量历史。

---

## Google Cloud OAuth 配置步骤

1. 打开 [Google Cloud Console](https://console.cloud.google.com/)，创建或选择一个项目。
2. 前往 **APIs & Services → Library**，搜索并启用 **Gmail API**。
3. 前往 **APIs & Services → OAuth consent screen**：
   - 个人 `@gmail.com` 账号选择 **External**，并将你计划连接的 Gmail 邮箱添加到 **Test users**。
   - 企业/教育 Google Workspace 账号推荐选择 **Internal**（Refresh Token 不会 7 天过期）。
4. 前往 **APIs & Services → Credentials → Create Credentials → OAuth client ID**：
   - Application type 选择 **Desktop app**（自动支持 `http://127.0.0.1:<随机端口>/oauth/callback` 本机回环回调，无需公网域名）。
   - 下载 `credentials.json` 或复制 Client ID 与 Client Secret。
5. 在 DSH 中打开 **设置 → Gmail**：
   - 导入 `credentials.json`（或手动填入 Client ID / Client Secret）。
   - 如需代理，填写 HTTP(S) 代理地址（如 `http://127.0.0.1:7890`；留空则自动读取 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`）。
   - 点击 **保存配置**，然后点击 **+ 添加 Gmail 账号** 在浏览器完成 Google 授权（远程 SSH 无本机浏览器时可粘贴回调 URL 或授权码手动完成）。

> **提示（Testing 模式 7 天过期）**：Google Cloud OAuth 应用处于 `Testing` 状态时，Google 签发的 Refresh Token 会在 **7 天后失效**。失效时插件会给出清晰重连提示，重新点击授权即可恢复。

---

## 构建与校验

```bash
npm install
npm run check
```

`npm run check` 会依次执行 TypeScript 类型检查（`tsc --noEmit`）、esbuild 双端构建（`dist/index.js` + `dist/client.js`）以及全部自动化单元测试（`node --test test/*.test.ts`）。
