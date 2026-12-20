# 本地维护说明

基于 [dsh-codex-oauth 0.3.1](https://www.npmjs.com/package/dsh-codex-oauth/v/0.3.1) 发布包（MIT）。本地调整了上下文压缩请求的 `maxTokens` 处理，并为模型调用加入断网重连、认证恢复与等待状态提示。

发布包不含开发测试。`build-client.mjs` 和 `verify-live.mjs` 来自 npm 标记的[源码提交](https://github.com/eons2long/dsh-codex-oauth/tree/ca5b8b42d8148786bfc881cdca61db69460ac1fe/scripts)，该提交清单仍为 0.3.0；未采用其运行代码。`npm test` 只构建客户端并运行本地回归测试，不代表上游完整测试。`npm run test:live` 会使用真实账号和额度，请按需手动运行。
