# dsh-session-md-export

把 DeepSeek Harness 的会话**一键导出成可读的 Markdown**。

> One-click export of a DeepSeek Harness session as a readable Markdown file — dialogue only, no tool noise.

[![npm](https://img.shields.io/npm/v/dsh-session-md-export)](https://www.npmjs.com/package/dsh-session-md-export)
[![license](https://img.shields.io/npm/l/dsh-session-md-export)](./LICENSE)
[![开放插件市场](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.org%2Fbadge%2Fdsh-session-md-export.json)](https://dshopen.org/zh/plugins/dsh-session-md-export/)

## 它解决什么

DSH 内置的 `/export` 下载的是**会话日志 ZIP**（原始 JSONL + 附件），面向备份和排障，人读不了。

这个插件补的是另一条腿：你要的是**能直接读、能贴进 Obsidian/Notion/飞书、能喂给另一个模型**的那份 Markdown。所以它只保留对话本身，把所有工具调用、工具输出、思考过程、系统提示都丢掉。

## 安装

这是面向 DSH 0.3 的本地适配版。在 DSH「插件 → 添加插件」填写本目录的绝对路径，安装到当前配置。不要用上游 npm 包名代替本地路径：上游 0.1.0 不接受 DSH 0.3。

## 使用

两种方式，行为完全一样：

- **会话头部按钮**：点击会话标题栏右侧的「下载对话为 Markdown」图标。
- **命令**：在输入框敲 `/md`。

文件名是 `<会话标题>-<yyyyMMdd-HHmm>.md`，中文标题走 RFC 5987 编码，不会乱码。

## 导出内容

| 保留 | 丢弃 |
| --- | --- |
| 用户消息正文 | 工具调用与工具结果 |
| 助手正文 | 思考过程（reasoning） |
| `ask_user_question` 的问答 | 系统提示、注入的运行时上下文 |
| 压缩点标记 | 命令、任务、重试等日志事件 |

`ask_user_question` 是唯一的例外：它的回答只存在工具结果里，但那是**用户说的话**，丢掉会让记录失真，所以按「问题短标签：答案」还原成用户发言。

## 输出示例

```markdown
# 帮我把这个会话导出成 Markdown。

> session-fixture · 2025-10-21 06:40

**👤 用户**

帮我把这个会话导出成 Markdown。

**🤖 助手**

先看看当前会话的日志结构。

结构清楚了，直接渲染就行。

**👤 用户**

格式：Markdown
还有什么要补充的？：越简单越好
```

完整示例见 [docs/sample.md](docs/sample.md)。

设计取舍（为什么没有 frontmatter、为什么不给工具摘要、为什么不做 full 档）见 [docs/design.md](docs/design.md)。

## 两条提醒

- **issue 里请勿附带真实会话的导出文件或日志**，复现问题用合成数据即可。
- **导出的 Markdown 忠实保留你在会话里输入过的全部内容**（可能含密钥、内部信息），对外分享前请自查。

## 兼容性

- 本地适配版声明 `^0.3.0-rc.2`，目标版本为 DSH `0.3.0-rc.2`。导出路由与 DSH 内置「复制为 Markdown」相互独立。
- 只在 Web 界面提供按钮；命令与下载路由同样只在 Web 载体上注册。

## 开发

```bash
npm test
```

测试是自包含的：`test/fixture.jsonl` 是一份合成会话日志，不依赖本机任何会话，覆盖渲染、边界情况和路由装配。

本地适配版安装后，可在目标 DSH 的终端中运行 `"$DSH_NODE_EXECUTABLE" test/dsh-compat.test.mjs`。它用本机 DSH 的路由与命令运行时验证插件和内置导出可以同时使用，并检查卸载是否清理注册；测试不启动服务、不读取真实会话。

## 许可证

[MIT](./LICENSE)
