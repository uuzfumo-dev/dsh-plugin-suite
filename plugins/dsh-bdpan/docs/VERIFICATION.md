# 实施与验证报告

## 环境与安装

- 2026-12-16 实测：DSH Web `0.3.0-rc.2`、Node `v26.15.0`、本机 `bdpan 3.9.0`、Better Sidebar `0.35.1`。
- 插件包位于 `dsh-bdpan/`，通过 DSH 插件管理器以本地目录安装。首次 `install_bundle` 返回 `application: "applied"`、`warnings: []`；更新并重新构建后，对 `include:dsh-bdpan` 执行 `set_plugin(enabled: true)` 重新组合，返回 `application: "applied"`。
- 当前 Web 配置 `web` 中 `include:dsh-bdpan` 状态为 `enabled: true`、`fiberPhase: "active"`。
- 实时 Client 插槽检查确认 `settings.section` 中存在 `registrant: "Nv"` 下的 `id: "dsh-bdpan"`、`order: 110`、`active: true`。设置导航中会与已挂载的 Better Sidebar 相邻显示；实际页面布局和无障碍表现仍需浏览器确认。

## 自动化验证

最终在包目录运行 `npm run typecheck`、`npm test`、`DSH_SIDEBAR_SMOKE=1 npx tsx --test test/clues.test.ts`、`npm run build` 和 `npm pack --dry-run`，结果见本节及 CI 输出。常规 `npm test` 通过 **77** 项，另有 1 项实际 Better Sidebar 集成测试在未设置环境变量时跳过；设置 `DSH_SIDEBAR_SMOKE=1` 后该项通过（共 7 项线索测试全部通过）。

覆盖内容：

- 36 个帮助快照、25 个顶层 + 10 个下级命令、局部选项、继承选项与 13 个全局开关策略；命令树、别名、位置参数和帮助文本漂移检测；危险、冲突、越界和 Shell 注入输入拒绝。
- 模拟 CLI 执行器：参数逐项传递、禁用 Shell、退出码与部分成功、无损 JSON 大整数、16 MiB 输出上限、超时、取消、进程组清理及 DSH 进程沙箱失败关闭。
- 服务与工具：登录不把链接当成功；待确认、取消、重启后手动检查、授权过期、网络错误；已登录但容量失败时保持登录；上下文绑定和跨账号变更拒绝；一次性 `pwdRef`、不落日志及不消费错误命令引用；写风险确认、拒绝不执行、`rm` 仅在确认后追加 `--force`；大结果分段及会话/账号绑定；工具结果均为无损 JSON。
- 设置路由：仅所有者和同源请求；POST/JSON 校验；8 KiB 请求上限；配置路径验证与持久化；不泄漏原始错误、令牌或提取码。
- 设置客户端：登录单飞、显式检查领取、网络错误保留链接、重开恢复、取消并发、URL 校验、更新上下文、配置保存后重新读取、409 提示、临时引用五分钟过期、账号变化清理。
- 可选线索：无侧边栏、旧接口、能力缺失、冲突、延迟注册、卸载和重新启用；只读目录/搜索/正文检索/预览；专用 `bdpan:` 引用、账号隔离、分页、失效与权限错误、异步任务、无签名 URL/片段泄漏、取消请求。实际安装的 Better Sidebar 服务测试覆盖浏览、搜索、`ensure`、收藏、集合、会话绑定、Token 读取、卸载/重载和切换账号拒绝。
- 文档与资源：中英文元数据、SVG 图标、构建产物语法和客户端模块加载器导出（`id: dsh-bdpan`、`inject: ["slots","locale"]`、`apply` 函数）。

## 已做实机核验

- DSH 实时工具清单在当前会话出现 `bdpan` 与 `bdpan_help`，证明 Host 插件实际激活并注册两个工具。
- 调用 `bdpan_help({})` 与 `bdpan_help({command:"ls"})` 返回本机帮助、示例及策略。
- 使用插件独立配置调用 `bdpan({command:"whoami"})` 返回 `status: "ok"`、`data: {status: "signedOut", authenticated: false}`，验证版本/帮助一致性检查和未登录状态的真实响应。
- 在临时隔离配置中实测 3.9.0 授权命令：未携带兼容 Skill 声明时返回 `upgrade_required`；Host 在用户同意后传入 `--auth-confirmed --auth-flow cli --skill-name baidu-drive --skill-version 1.7.8`，命令返回 `authorization_required` 及 `https://pan.baidu.com/union/oauth/authorize?...` 链接。服务将该响应当作等待授权而非错误。实测尚未完成授权时，带 `--auth-confirmed` 的业务领取命令会返回新的链接并覆盖配置中的待授权项，因此插件改为仅响应显式的检查操作，不进行后台领取轮询。
- 对 `http://127.0.0.1:3080/api/dsh-bdpan` 的未授权 `POST` 返回 `401 Unauthorized`，说明 Web 鉴权前置生效；设置页路由完整交互由同源自动化测试覆盖。

## 未实机验证及需用户确认

- 未进行真实百度用户授权、领取真实授权结果或读取用户容量；真实登录流程需用户在设置页阅读须知并同意后完成，再点击检查确认结果。
- 未对真实网盘执行上传、下载、删除、移动、重命名、分享、转存、AI 创作或付费调用；这些路径以模拟 CLI 及权限拒绝测试验证。
- 未在浏览器中打开已安装插件检查实际视觉、焦点、浅色/深色主题、控制台错误或移动端布局；当前只能确认模块加载、插槽实时注册与导出。
- 未执行真实 Office/PDF 解析任务、SVIP 正文检索或真实网盘线索的 `@` 引用闭环；闭环的 Host 服务与 Better Sidebar 持久化/读取已用测试服务验证，真实内容响应字段仍需授权账号确认。
- 未执行 CLI 安装、升级、回滚；版本不兼容或帮助漂移时按设计停止执行。
- `bdpan 3.9.0` 关于 Excel 分页的帮助说明自相矛盾，未实测前不保证该组合。
- Better Sidebar `0.35.1` 没有公开的全局线索缓存失效方法；切换账号或配置后需刷新页面/线索，插件不会删除侧边栏保存的线索。
- 若登录响应缺少稳定账号标识（如 `uk`/`uid`/`userId`/`username`），线索和设置中的临时提取码引用会失败关闭，避免用显示名称作账号隔离边界。
