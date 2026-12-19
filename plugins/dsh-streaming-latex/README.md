# dsh-streaming-latex

在 DeepSeek Harness (DSH) 流式输出期间，提前使用 DSH 内置 KaTeX 渲染**已经闭合的 LaTeX 公式**（覆盖**正文**与**思考过程**），未闭合或残缺公式仍保持源码文本显示，不闪烁报错。

## 特性

- **零额外 KaTeX 体积**：直接复用 `@deepseek-ai/dsh-client-ui-primitives/client` 的 `MarkdownText` 与内置 KaTeX/字体/主题样式。
- **增量分段冻结**：已完成的顶层段落与多行公式块自动冻结并用 `React.memo` 缓存，后续 token 仅更新尾部段落；无公式的普通流式消息完全走 DSH 原生渲染路径。
- **未闭合多行公式 & 代码围栏保护**：
  - 跨空行的未闭合 `$$...$$`、`\[...\]` 不会提前切分；
  - 末尾未闭合的代码围栏保留 DSH 原生流式 Shiki 增量高亮；
  - 仅覆盖正文（`conversation.chat.node` / `assistant-step`）与思考过程（`conversation.chat.reasoning.body`），不改动 `` ```math `` 围栏。
- **输出完成无缝切回原生**：消息落定（settled）后直接交由原生 `MarkdownText` 全量渲染，完整保留引用链接、脚注、文件提及与本地图片预览。

## 开发与校验

```bash
npm install
npm run check
```

## 安装到本地 DSH Profile

在 `~/.dsh/profiles/web/package.json` 的 `dependencies` 中链接本目录并在 `dsh.profile.bundles` 中加入 `dsh-streaming-latex`，或使用 `dsh` 插件安装命令安装后重启 DSH Web 服务。
