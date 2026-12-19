# DeepSeek OCR for DSH

复用 DSH 已配置的 DeepSeek 凭据，通过 DeepSeek 官方 OCR API 识别 PDF、Word、PowerPoint 和图片，并注册模型工具 `ocr`。按页返回文字，所有可预期失败都带稳定的 `OCR_*` 错误码、HTTP 状态、端点、请求 ID 和中文/英文排障建议。

## 功能

- 调用官方接口 `POST /v1/tools/ocr`，使用 `multipart/form-data` 的 `file` 与 `purpose` 两个字段；不经过对话模型，也不使用聊天补全模拟 OCR。
- 复用 `ctx.deepseekAuth`：自动使用 DSH 的 DeepSeek API key（`deepseek-official` 路由设置或 `DEEPSEEK_API_KEY`），并可选用 DeepSeek 账号登录。
- 支持 PDF、DOC/DOCX、PPT/PPTX、PNG、JPEG、WebP、GIF、BMP、TIFF。
- 按页返回文字；`format: "markup"` 保留官方的 `<|ref|>`、`<|box|>` 标记和 0–1000 归一化坐标。
- `pages` 参数只返回选中的页码，便于控制模型上下文；计费仍按整份文件的成功页数计算。
- 文件通过 `ctx.fs` 读取，遵循会话工作目录、文件系统后端和沙箱权限；插件不修改文件。
- `finish_reason: "length"` 不当作失败：结果仍成功，`complete` 为 `false`，`incompletePages` 和 `Warning:` 行明确标出不完整页。

## 鉴权

官方 OCR 指南记录的鉴权方式是 `Authorization: Bearer <DeepSeek API Key>`。本插件始终接受 API key；配置项 `authMode` 控制顺序：

| `authMode` | 行为 |
|---|---|
| `auto`（默认） | 先尝试 DSH 的 DeepSeek 账号登录，再尝试 API key。与 DSH 其他 `/v1/tools/` 消费方一致。账号凭据被端点拒绝时，若配置了 API key 则自动改用 API key 重试一次。 |
| `api-key` | 只使用官方文档化的 API key。只有账号登录时会报 `OCR_AUTH_API_KEY_REQUIRED`，不会把账号 token 发给 OCR 端点。 |

凭据来源由 `ctx.deepseekAuth` 决定：挂载 `deepseek-official` 模型路由时使用该路由设置里的 base URL 和 key 引用（“设置 → 模型”里编辑的那份）；未挂载时使用启动环境的 `DEEPSEEK_API_KEY` 和 `https://api.deepseek.com`。账号登录的凭据只会发往其所属部署的 origin，不会发往其他域名。

账号凭据返回 401 时，插件**不会**调用 `reject()` 清空 DSH 登录状态：OCR API 是否接受账号 token 并未在官方文档中说明，把用户踢下线比返回一个精确错误更糟。错误会明确写出“账号登录被拒”，并提示改用 API key。

## 使用

安装并启用后，模型会看到 `ocr` 工具。示例：

```text
用 ocr 识别 C:\docs\contract.pdf，只返回第 1-3 页。
```

```json
{ "path": "C:\\docs\\contract.pdf", "purpose": "text_recognition", "format": "text", "pages": "1-3" }
```

参数：

| 参数 | 必填 | 说明 |
|---|---|---|
| `path` | 是 | 文件路径；相对路径从会话工作目录解析；不修改文件。 |
| `purpose` | 否 | `text_recognition`（默认）或 `rich_layout_recognition`。前者对不含图片的 Word/PowerPoint 直接提取文字，其余文件逐页识别；后者所有文件逐页识别。 |
| `format` | 否 | `text`（默认，去掉已知布局标记）或 `markup`（服务原始输出，含标记和坐标）。 |
| `pages` | 否 | 1 起始的页码选择，如 `1-3,7`；只影响返回页，不影响计费。 |

成功结果的模型可见文本形如：

```text
DeepSeek OCR: contract.pdf - 3 page(s), 84213 bytes, purpose text_recognition, format text.
Endpoint: https://api.deepseek.com/v1/tools/ocr. Tokens: 1536 in / 412 out.

--- page 1 ---
...
```

## 配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `authMode` | `auto` | `auto` 或 `api-key`，见上文。 |
| `defaultPurpose` | `text_recognition` | 模型未传 `purpose` 时使用。 |
| `timeoutMs` | `300000` | 单次请求的总超时，包含上传、识别和响应体读取；API 自身总时长上限为 180 秒。 |
| `maxFileBytes` | `104857600` | 本地文件字节上限，默认等于 API 的 100 MiB。 |
| `maxResponseBytes` | `67108864` | 响应体字节上限，防止异常大的响应占满内存。 |

配置通过 DSH 的插件配置行写入，例如：

```yaml
- insert:
    - id: deepseek-ocr
      name: dsh-deepseek-ocr
      config:
        authMode: auto
        timeoutMs: 300000
```

## 错误

所有插件自行分类的失败都带一个稳定错误码，同时出现在工具结果和消息的 `[OCR_...]` 中。消息包含输入路径、原因、HTTP 状态、端点、请求 ID 和处理建议；不会包含凭据或文件内容。

完整的 32 个错误码、触发条件和处理方式见 [docs/ERRORS.zh.md](docs/ERRORS.zh.md)（English: [docs/ERRORS.md](docs/ERRORS.md)）。按类别快速定位：

- 文件/参数：`OCR_FILE_NOT_FOUND`、`OCR_FILE_NOT_REGULAR`、`OCR_FILE_TOO_LARGE`、`OCR_FILE_EMPTY`、`OCR_FILE_UNREADABLE`、`OCR_FILE_CHANGED`、`OCR_UNSUPPORTED_FILE`、`OCR_FILE_PASSWORD_PROTECTED`、`OCR_FILE_CORRUPT`、`OCR_TOO_MANY_PAGES`、`OCR_PAGE_OUT_OF_RANGE`。
- 凭据：`OCR_AUTH_NOT_CONFIGURED`、`OCR_AUTH_API_KEY_REQUIRED`、`OCR_AUTH_INVALID_KEY`、`OCR_AUTH_REJECTED`、`OCR_AUTH_REVOKED`、`OCR_AUTH_CONNECTION_INVALID`、`OCR_AUTH_RESOLUTION_FAILED`。
- 请求/服务：`OCR_REQUEST_REJECTED`、`OCR_QUOTA_EXHAUSTED`、`OCR_UPLOAD_TIMEOUT`、`OCR_RATE_LIMITED`、`OCR_SERVER_BUSY`、`OCR_SERVER_ERROR`、`OCR_ENDPOINT_NOT_FOUND`、`OCR_REQUEST_TIMEOUT`、`OCR_SERVICE_UNAVAILABLE`、`OCR_RESPONSE_INVALID`、`OCR_RESPONSE_TOO_LARGE`、`OCR_RECOGNITION_TIMEOUT`、`OCR_RECOGNITION_FAILED`、`OCR_INTERNAL_ERROR`。

常见定位路径：

- `OCR_AUTH_NOT_CONFIGURED` / `OCR_AUTH_API_KEY_REQUIRED`：到“设置 → 模型（DeepSeek 官方）”填写 API key，或在启动环境设置 `DEEPSEEK_API_KEY`。
- `OCR_AUTH_REJECTED`：API key 或账号 token 被端点拒绝；先换有效 API key。账号登录不会被清空。
- `OCR_ENDPOINT_NOT_FOUND`：当前 base URL 不提供 `/v1/tools/ocr`；检查“设置 → 模型”的 base URL 或 `DEEPSEEK_BASE_URL`。
- `OCR_FILE_NOT_FOUND`：相对路径从会话工作目录解析；先用 `read` 或绝对路径确认文件存在。
- `OCR_RESPONSE_INVALID`：服务返回了非 `ocr.result` 的 200 响应；检查 base URL 是否为 DeepSeek 官方或兼容部署，必要时更新插件。

## 限制与计费

- 单文件最多 100 MiB；文档最多 1,000 页。
- 上传需在 120 秒内完成，中途停顿不超过 30 秒；从开始上传到返回结果的总时长上限为 180 秒。
- 每个账号最多同时进行 15 个识别，与对话模型分开计算。
- 按成功识别的页数计费，官方价格为 1.5 元/1,000 页；失败或超时不计费。客户端断开不会取消识别，已完成的仍会计费。
- `pages` 只裁剪返回内容，不会减少计费页数。
- 本插件不重试已提交的识别请求：OCR 没有幂等键且按页计费，自动重放可能重复计费；只有账号凭据返回 401 时会改用 API key 重试一次。

## 隐私

文件会上传到所选 DeepSeek 凭据对应的部署，用于识别；官方说明文件不会存入 Files API，也不会交给对话模型。插件不写入工作区文件，错误消息和日志不包含凭据或文件字节。

## 安装与验证

本目录是一个 DSH bundle。可使用 Plugin Manager 的“添加插件”安装本地目录，或由 `plugin_manager` 的 `install_bundle` 安装绝对路径。安装后插件行名为 `deepseek-ocr`，显示标题为“DeepSeek OCR 文档识别”/“DeepSeek OCR”。

离线测试覆盖 multipart 编码、布局标记清理、页码解析、响应校验、状态码分类、200 错误体、超时、取消、凭据撤回和响应过大：

```bash
npm test
```

真实验证记录（2026-12-14）：

- 使用 DSH 已配置的 DeepSeek 凭据实际识别 `tests/fixtures/ocr-sample.png`，成功返回 1 页文字，端点 `https://api.deepseek.com/v1/tools/ocr`。
- `authMode: "api-key"` 下同样成功，确认官方文档化的 API key 路径可用。
- 实际触发并核对了 `OCR_FILE_NOT_FOUND`、`OCR_FILE_NOT_REGULAR`、`OCR_PAGE_OUT_OF_RANGE`，以及服务以 HTTP 200 错误体返回不支持格式时的 `OCR_UNSUPPORTED_FILE`。
- 23 个离线测试覆盖 multipart、响应校验、状态码/200 错误体分类、超时、取消、凭据撤回、响应过大和网络失败。

## English summary

`dsh-deepseek-ocr` registers an `ocr` tool that sends PDF, Word, PowerPoint, and image files to the official DeepSeek OCR API (`POST /v1/tools/ocr`) through `ctx.deepseekAuth`, reusing the DeepSeek credential already configured in DSH. It returns per-page text, optionally keeps the documented layout markers and normalized coordinates, and classifies every expected failure with a stable `OCR_*` code plus the path, HTTP status, endpoint, request id, and a safe next step. Files are read through `ctx.fs`; credentials and file bytes never enter messages or logs. Limits and billing follow the official guide: 100 MiB per file, 1,000 pages, 180 seconds per request, 15 concurrent jobs per account, and 1.5 CNY per 1,000 recognized pages.
