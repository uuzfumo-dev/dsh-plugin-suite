# bdpan 3.9.0 命令覆盖与验证边界

本机 `--version` 与递归 `--help` 比对通过：**25 个顶层命令、10 个下级命令，连同根共 36 个帮助页**。`--json` 放在帮助开关前或后，36 页 stdout、stderr 都与普通帮助一致。CLI 在 `login --help` 的 stderr 列出的三个旧授权开关仅作停用提示。

## 如何调用

`bdpan_help({"command":"transfer select"})` 查看示例、约束和原始帮助。`bdpan` 使用完整 `command` 路径、字符串数组 `args`、键名不含 `--` 的 `options`。例如：

```json
{"command":"search-content","args":["预算"],"options":{"file-types":["pdf","docx"],"page-size":10}}
```

不要拼 Shell。使用长选项键，布尔值 `false` 不发开关；整数传 JSON 数字，文件 ID 一律用十进制字符串。`file-types` 和 `fsid` 可传字符串数组或逗号列表，前者合并为 CSV，后者展开为多个 `--fsid`。分享提取码只使用用户在设置页创建的临时引用，传工具顶层 `pwdRef`，**不传 `options.pwd`、`p` 或含提取码的链接**。仅接受 `pan.baidu.com`、`yun.baidu.com` 的 HTTPS `/s/…`、`/share/init?surl=…` 或 `/share/link?shareid=…&uk=…` 链接，不接受其他跟踪参数。

## 逐项映射

下表将 CLI 同名短选项记在括号中，**不代表工具可用短键**。本地选项共 36 个「命令 × 选项」组合（25 个不同长名），另有 6 个从父命令继承的业务选项组合；不含通用 `help(-h)` 和全局开关。`确认` 表示返回非空风险说明，由 Host 执行权限和确认策略，不代表本模块直接运行命令。`force` 不代替用户确认。

| 命令 | 位置参数（顺序） | 本地及继承业务选项 | 策略和注意事项 |
|---|---|---|---|
| `aippt` | 主题 [标题] [页数] [style] [scene] [color] | channel | 确认；页数区间、风格、场景、颜色按帮助枚举，可用「默认」跳过中间的风格或场景 |
| `completion` | — | — | 文本；选择下级命令生成补全 |
| `completion bash`、`completion fish`、`completion powershell`、`completion zsh` | — | 各有 no-descriptions | 仅返回脚本，不执行 |
| `cp`、`mv` | 源、目标目录 | — | 确认；网盘路径 |
| `download` | 网盘路径或分享链接、本地路径 | pwd(-p)、transfer-dir(-t) | 确认；选项仅用于分享下载，涉及转存和本地写入 |
| `get-content` | fsid × 1–5 | page-start、page-end | 读取或创建解析任务；页码从 1 开始、仅限单文件，结束页不早于起始页 |
| `get-content-result` | taskid | — | 读取；关注 running、partial、failed、过长正文的限时链接 |
| `help` | [已知命令路径，按层拆分] | — | 文本；如 `["transfer","list"]` |
| `install` | [版本] | force(-f) | 确认；安装 CLI |
| `login` | — | — | 仅引导用户去设置阅读须知并授权 |
| `logout` | — | — | 确认；清除所选配置的登录信息 |
| `ls` | [目录] | desc、folder、limit、order、start | 读取；limit ≥ 1、start ≥ 0，排序 name/time/size |
| `mkdir` | 路径 | — | 确认；创建网盘目录 |
| `quota` | — | — | 读取；账号总容量而非应用目录用量 |
| `rename` | 路径、新名称 | — | 确认；新名称不能是路径 |
| `rm` | 路径 × 1+ | force(-f) | 确认；禁止删除根目录 |
| `search` | 关键词 | category、dir-only、no-dir、page、page-size | 读取；分类 1–7，两个目录选项互斥，页码 ≥ 1，每页 1–50 |
| `search-content` | 关键词 | dir、dir-fsid、file-types、page-size | 读取；两个目录条件互斥，1–50 条片段，需要 SVIP，非全量翻页 |
| `share` | 路径 × 1+ | period(-d) | 确认；可能付费，0 永久或 1/7/30 天 |
| `transfer` | 分享链接 | dir(-d)、pwd(-p) | 确认；绝对目标路径与相对应用目录路径语义不同 |
| `transfer list` | 分享链接 | page、page-size、source-dir；继承 pwd(-p) | 读取；页码 ≥ 1，每页 1–100 |
| `transfer select` | 分享链接 | dir(-d)、fsid；继承 pwd(-p) | 确认；必须指定一个或多个 fsid |
| `update` | — | force(-f) | 确认；检查并更新 |
| `update apply`、`update rollback` | — | 各继承 force(-f) | 确认；应用或回滚版本 |
| `update check`、`update list` | — | 各继承 force(-f) | 只查可用更新或本地版本 |
| `upload` | 本地路径、网盘目标路径 | overwrite | 确认；Host 检查单文件目标不能以 `/` 结尾、目录不能覆盖 |
| `version` | — | check | 读取版本；可查新版本 |
| `vip` | — | — | 仅返回会员入口，不代付 |
| `whoami` | — | — | 查询授权状态 |

### 根及全局参数

根帮助中 15 个开关均不开放给模型直接赋值。除 `help` 和 `version` 外，13 个全局开关由子命令继承；子命令的 `help` 为本地开关。

| 开关 | 归属 |
|---|---|
| `--help/-h`、`--version/-v` | Host 探测；Agent 使用帮助工具或 `version` 命令 |
| `--json`、`--no-check-update`、`--config-path` | Host 管理格式、自动检查及授权配置范围 |
| `--auth-confirmed` | 仅用户在设置页明确同意后由 Host 传入 |
| `--auth-flow`、`--skill-name`、`--skill-version`、`--agentname` | Host 保留，Agent 不得伪造授权来源 |
| `--anonymous-id`、`--session-id`、`--session-input`、`--traceid`、`--uid` | Host 保留，不由工具透传 |

`--get-auth-url`、`--set-code-stdin`、`--accept-disclaimer` 已停用，不注册为可用选项。`pwd` 非全局开关，其真实值仅供 Host 用临时引用解析后内部传入，限定 4 位字母数字。

## 复核与升级

在源码包目录运行：

```sh
npx tsx scripts/catalog.ts                    # 或 npm run check:cli，只探测帮助及版本
npx tsx --test test/catalog.test.ts          # 离线校验，不执行业务命令
```

`src/help.json` 保存版本、各级 stdout（换行规范为 LF）及非空 stderr。`scripts/catalog.ts` 从根帮助递归发现命令，独立对照 `src/catalog-spec.ts`，检查命令树、位置参数、命令别名、短选项、选项类型和继承关系，再逐页对照完整快照；发现差异返回非零并报告位置。升级时先查看差异，人工审查权限、参数语义及校验规则，更新策略和测试；审查通过后才运行 `npx tsx scripts/catalog.ts --write` 保存新基线，再复查快照差异。结构或版本未映射时 `--write` 也会拒绝覆盖。

离线测试覆盖 35 个命令的 argv、风险、帮助示例和参数拒绝，另有快照、模拟升级差异、可选参数及边界用例。**帮助覆盖不等同于实机业务验证**：本检查未操作账号、读写用户文件、调用付费接口或安装更新。`get-content` 的正文说明称 Excel 支持分页，而选项说明明确排除 Excel；未实测前不保证 Excel 分页。登录链接、授权领取、会员权限与服务端结果须在相应环境另行验证。
