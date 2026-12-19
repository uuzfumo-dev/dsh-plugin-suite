# DeepSeek OCR 插件错误码

所有由插件自行分类的失败都带一个稳定错误码，并同时出现在工具结果的 `code`（`OcrError`）和模型可见消息的 `[OCR_...]` 标记里。消息依次给出：输入路径、原因、错误码、HTTP 状态（如有）、端点（如有）、请求 ID（如有）、处理建议。凭据和文件内容不会出现在任何错误消息或日志里。

## 文件与参数

| 错误码 | 触发条件 | 处理方式 |
|---|---|---|
| `OCR_FILE_NOT_FOUND` | 路径不存在，或相对路径相对会话工作目录解析后不存在 | 检查路径；相对路径从会话工作目录解析 |
| `OCR_FILE_NOT_REGULAR` | 路径是目录、设备、套接字等非普通文件 | 传入普通文件 |
| `OCR_FILE_TOO_LARGE` | 文件超过配置上限（默认也是 API 的 100 MiB 上限），或服务返回 413 | 拆分或压缩文件 |
| `OCR_FILE_EMPTY` | 文件大小为 0 | 传入有内容的文件 |
| `OCR_FILE_UNREADABLE` | 文件系统拒绝读取（`FS_PERMISSION_DENIED`、`FS_SANDBOX_DENIED`、IO 错误等） | 检查文件权限和当前 DSH 沙箱策略 |
| `OCR_FILE_CHANGED` | 读取期间文件版本或大小变化 | 停止写入后重试 |
| `OCR_UNSUPPORTED_FILE` | 服务返回 400，或在 200 错误体中报告文件格式不受支持 | 转为 PDF、DOC/DOCX、PPT/PPTX、PNG、JPEG、WebP、GIF、BMP 或 TIFF |
| `OCR_FILE_PASSWORD_PROTECTED` | 服务返回 400 或 200 错误体，文档有打开密码 | 移除密码后重试 |
| `OCR_FILE_CORRUPT` | 服务返回 400 或 200 错误体，文件无法解析或图片无法解码 | 修复/重新导出文件，或转换格式 |
| `OCR_TOO_MANY_PAGES` | 服务返回 400 或 200 错误体，文档超过 1,000 页 | 拆分文档 |
| `OCR_PAGE_OUT_OF_RANGE` | `pages` 选择超出实际页数 | 使用 1 起始、在页数范围内的页码 |

## 凭据

| 错误码 | 触发条件 | 处理方式 |
|---|---|---|
| `OCR_AUTH_NOT_CONFIGURED` | 没有任何可用的 DeepSeek 凭据（`auto` 模式会同时检查账号登录和 API key） | 在 DSH 中登录 DeepSeek，或配置 API key |
| `OCR_AUTH_API_KEY_REQUIRED` | `authMode: "api-key"` 且只有账号登录；OCR 官方文档只记录 API key 鉴权 | 添加 API key，或把 `authMode` 改为 `"auto"` |
| `OCR_AUTH_INVALID_KEY` | 凭据存在但为空、含 HTTP 头无法承载的字符，或读取凭据存储失败前就被判定为不可用 | 用原始 key 覆盖该引用（消息里会指出引用名，如 `DEEPSEEK_API_KEY`） |
| `OCR_AUTH_REJECTED` | 端点返回 HTTP 401，账号登录或 API key 被拒 | 重新输入 API key，或重新登录；账号凭据不会被插件清空 |
| `OCR_AUTH_REVOKED` | 请求期间账号退出登录 | 重新登录或改用 API key |
| `OCR_AUTH_CONNECTION_INVALID` | `deepseek-official` 路由或 `DEEPSEEK_BASE_URL` 的 base URL 无法解析 | 在“设置 → 模型（DeepSeek 官方）”或 `DEEPSEEK_BASE_URL` 修正 URL |
| `OCR_AUTH_RESOLUTION_FAILED` | 读取凭据存储或其他认证步骤异常 | 检查 DSH 凭据存储并重试 |

## 请求与服务

| 错误码 | 触发条件 | 处理方式 |
|---|---|---|
| `OCR_REQUEST_REJECTED` | 其他 4xx，通常是参数或文件请求被服务拒绝 | 检查文件和 `purpose` |
| `OCR_QUOTA_EXHAUSTED` | HTTP 402，余额不足 | 为凭据所属 DeepSeek 账号充值 |
| `OCR_UPLOAD_TIMEOUT` | HTTP 408，上传超过 120 秒或停顿超过 30 秒 | 换更快网络或缩小文件后重试 |
| `OCR_RATE_LIMITED` | HTTP 429，同一账号并发识别超过 15 个 | 等待其他任务结束后重试 |
| `OCR_SERVER_BUSY` | HTTP 503，服务繁忙 | 稍后重试 |
| `OCR_SERVER_ERROR` | HTTP 500 或其他 5xx | 稍后重试；反馈时附请求 ID |
| `OCR_ENDPOINT_NOT_FOUND` | HTTP 404 或重定向，当前 base URL 不提供 `/v1/tools/ocr` | 检查 base URL 和部署版本 |
| `OCR_REQUEST_TIMEOUT` | 客户端超时，或 HTTP 504；单次请求（含上传）上限 180 秒 | 缩小文件后重试 |
| `OCR_SERVICE_UNAVAILABLE` | 网络、DNS、TLS、代理或 fetch 层失败 | 检查网络、代理和 base URL |
| `OCR_RESPONSE_INVALID` | 200 响应不是 JSON、JSON 形状不符合 `ocr.result`，或字段类型错误 | 检查 base URL；可能需要更新插件以适配新 API |
| `OCR_RESPONSE_TOO_LARGE` | 响应超过配置的 `maxResponseBytes`（默认 64 MiB） | 提高上限或拆分文档 |
| `OCR_RECOGNITION_TIMEOUT` | 200 但响应体是 `gateway_timeout_error` / “did not finish in time” | 缩小文件后重试 |
| `OCR_RECOGNITION_FAILED` | 200 但响应体是其他错误对象 | 稍后重试；反馈时附请求 ID、`type` 和 `code` |
| `OCR_INTERNAL_ERROR` | 插件未预期的异常，兜底分类 | 反馈时附完整消息和操作步骤 |

## 不计为错误的情况

`pages[].finish_reason` 为 `length` 时，服务成功返回但该页文本达到输出上限。工具结果仍是成功值，`complete` 为 `false`，`incompletePages` 列出对应 1 起始页码，模型可见文本末尾也会有 `Warning:` 提示。
