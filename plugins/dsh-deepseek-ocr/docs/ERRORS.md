# DeepSeek OCR plugin error codes

Every failure the plugin classifies itself carries one stable code, recorded on the tool result (`OcrError.code`) and repeated in the model-facing message as `[OCR_...]`. The message names the input path, reason, code, HTTP status, endpoint, request id when available, and a safe next step. Credentials and file bytes never appear in messages or logs.

## Files and arguments

| Code | Trigger | Fix |
|---|---|---|
| `OCR_FILE_NOT_FOUND` | The resolved path does not exist | Check the path; relative paths resolve from the session working directory |
| `OCR_FILE_NOT_REGULAR` | The path is a directory, device, socket, or other non-file | Pass a regular file |
| `OCR_FILE_TOO_LARGE` | The file exceeds the configured limit (default 100 MiB, also the API limit), or the service returns 413 | Split or compress the file |
| `OCR_FILE_EMPTY` | The file has zero bytes | Pass a file with content |
| `OCR_FILE_UNREADABLE` | The filesystem denied the read (`FS_PERMISSION_DENIED`, `FS_SANDBOX_DENIED`, I/O error) | Check permissions and the active DSH sandbox policy |
| `OCR_FILE_CHANGED` | The file version or size changed while it was read | Retry when nothing is writing it |
| `OCR_UNSUPPORTED_FILE` | HTTP 400, or an HTTP 200 `{ error }` body, reports an unsupported format | Convert to PDF, DOC/DOCX, PPT/PPTX, PNG, JPEG, WebP, GIF, BMP, or TIFF |
| `OCR_FILE_PASSWORD_PROTECTED` | HTTP 400 or an HTTP 200 `{ error }` body reports a password-protected document | Remove the password and retry |
| `OCR_FILE_CORRUPT` | HTTP 400 or an HTTP 200 `{ error }` body reports an unparseable file or undecodable image | Repair or re-export the file, or convert it |
| `OCR_TOO_MANY_PAGES` | HTTP 400 or an HTTP 200 `{ error }` body reports more than 1,000 pages | Split the document |
| `OCR_PAGE_OUT_OF_RANGE` | The `pages` selection exceeds the document | Use 1-based pages inside the page count |

## Credentials

| Code | Trigger | Fix |
|---|---|---|
| `OCR_AUTH_NOT_CONFIGURED` | No DeepSeek credential is available (`auto` checks both account sign-in and API key) | Sign in to DeepSeek in DSH, or configure an API key |
| `OCR_AUTH_API_KEY_REQUIRED` | `authMode: "api-key"` and only the account sign-in exists; the official OCR docs document API-key authentication | Add an API key, or set `authMode` to `"auto"` |
| `OCR_AUTH_INVALID_KEY` | The credential is blank, contains characters an HTTP header cannot carry, or the store failed | Replace the reference named in the message (for example `DEEPSEEK_API_KEY`) with the raw key |
| `OCR_AUTH_REJECTED` | HTTP 401: the account sign-in or API key was rejected | Re-enter the API key or sign in again; the plugin never clears the account credential |
| `OCR_AUTH_REVOKED` | The account signed out while the request was running | Sign in again or use an API key |
| `OCR_AUTH_CONNECTION_INVALID` | The `deepseek-official` route or `DEEPSEEK_BASE_URL` base URL does not resolve | Fix the base URL in Settings → Models (DeepSeek official) or `DEEPSEEK_BASE_URL` |
| `OCR_AUTH_RESOLUTION_FAILED` | Reading the credential store or another authentication step failed | Check the DSH credential store and retry |

## Requests and service

| Code | Trigger | Fix |
|---|---|---|
| `OCR_REQUEST_REJECTED` | Another 4xx rejected the request | Check the file and `purpose` |
| `OCR_QUOTA_EXHAUSTED` | HTTP 402: insufficient balance | Top up the DeepSeek account that owns the credential |
| `OCR_UPLOAD_TIMEOUT` | HTTP 408: upload exceeded 120 s or paused more than 30 s | Retry on a faster connection or with a smaller file |
| `OCR_RATE_LIMITED` | HTTP 429: more than 15 concurrent OCR jobs | Wait for other jobs and retry |
| `OCR_SERVER_BUSY` | HTTP 503 | Retry later |
| `OCR_SERVER_ERROR` | HTTP 500 or another 5xx | Retry later; include the request id when reporting |
| `OCR_ENDPOINT_NOT_FOUND` | HTTP 404 or a redirect: the base URL does not serve `/v1/tools/ocr` | Check the base URL and deployment version |
| `OCR_REQUEST_TIMEOUT` | Client deadline or HTTP 504; one request including upload is limited to 180 s | Use a smaller file and retry |
| `OCR_SERVICE_UNAVAILABLE` | Network, DNS, TLS, proxy, or fetch failure | Check connectivity, proxy, and the base URL |
| `OCR_RESPONSE_INVALID` | The 200 body is not JSON or does not match `ocr.result` | Check the base URL; the plugin may need an update |
| `OCR_RESPONSE_TOO_LARGE` | The response exceeds `maxResponseBytes` (default 64 MiB) | Raise the limit or split the document |
| `OCR_RECOGNITION_TIMEOUT` | HTTP 200 with `gateway_timeout_error` or "did not finish in time" | Use a smaller file and retry |
| `OCR_RECOGNITION_FAILED` | HTTP 200 with another error object | Retry later; include the request id, `type`, and `code` |
| `OCR_INTERNAL_ERROR` | An unexpected plugin failure caught at the boundary | Report the full message and steps |

## Not an error

`pages[].finish_reason: "length"` means the service succeeded but the page text reached the output limit. The result is successful, `complete` is `false`, `incompletePages` lists the 1-based pages, and the model-facing text ends with a `Warning:` line.
