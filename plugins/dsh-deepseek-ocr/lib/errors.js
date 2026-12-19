/**
 * Stable OCR failure vocabulary and message construction.
 *
 * Every failure the plugin classifies itself carries one code from
 * `OCR_ERROR_CODES`. The code is both recorded on the tool result and repeated
 * in the model-facing message, so a user can quote one token when asking for
 * help. Messages always name the input path, the endpoint and HTTP status when
 * known, the service's own diagnostic, and the request id when the deployment
 * returned one. They never contain credentials or file bytes.
 */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Path of the official DeepSeek OCR API under the origin of the credential's deployment. */
export const OCR_PATH = '/v1/tools/ocr'

/**
 * Every failure class this plugin reports.
 *
 * The codes are persisted contract: the UI may show them, users quote them,
 * and tests assert them. Do not rename one without a migration.
 */
export const OCR_ERROR_CODES = Object.freeze([
  'OCR_INTERNAL_ERROR',
  'OCR_FILE_NOT_FOUND',
  'OCR_FILE_NOT_REGULAR',
  'OCR_FILE_TOO_LARGE',
  'OCR_FILE_EMPTY',
  'OCR_FILE_UNREADABLE',
  'OCR_FILE_CHANGED',
  'OCR_AUTH_NOT_CONFIGURED',
  'OCR_AUTH_API_KEY_REQUIRED',
  'OCR_AUTH_INVALID_KEY',
  'OCR_AUTH_REJECTED',
  'OCR_AUTH_REVOKED',
  'OCR_AUTH_CONNECTION_INVALID',
  'OCR_AUTH_RESOLUTION_FAILED',
  'OCR_UNSUPPORTED_FILE',
  'OCR_FILE_PASSWORD_PROTECTED',
  'OCR_FILE_CORRUPT',
  'OCR_TOO_MANY_PAGES',
  'OCR_PAGE_OUT_OF_RANGE',
  'OCR_REQUEST_REJECTED',
  'OCR_QUOTA_EXHAUSTED',
  'OCR_UPLOAD_TIMEOUT',
  'OCR_RATE_LIMITED',
  'OCR_SERVER_BUSY',
  'OCR_SERVER_ERROR',
  'OCR_ENDPOINT_NOT_FOUND',
  'OCR_REQUEST_TIMEOUT',
  'OCR_SERVICE_UNAVAILABLE',
  'OCR_RESPONSE_INVALID',
  'OCR_RESPONSE_TOO_LARGE',
  'OCR_RECOGNITION_TIMEOUT',
  'OCR_RECOGNITION_FAILED',
])

/** A classified OCR failure. `code` is one of {@link OCR_ERROR_CODES}. */
export class OcrError extends HarnessError {
  /**
   * @param message - model-facing text naming the path, code, and safe next step.
   * @param code - stable failure class.
   * @param options - standard `cause` chaining.
   */
  constructor(message, code, options) {
    super(message, code, options)
    this.name = 'OcrError'
  }
}

/** Default safe next step for each code; callers may override with a more specific one. */
const HINTS = Object.freeze({
  OCR_INTERNAL_ERROR: 'This is a plugin defect; include the cause above when reporting it.',
  OCR_FILE_NOT_FOUND: 'Check the path; relative paths resolve from the session working directory.',
  OCR_FILE_NOT_REGULAR: 'Pass a regular file, not a directory, socket, or device.',
  OCR_FILE_TOO_LARGE: 'The OCR API accepts files up to 100 MiB; split or compress the file.',
  OCR_FILE_EMPTY: 'The file is empty; pass a file with content.',
  OCR_FILE_UNREADABLE: 'Check the file permissions and the active DSH sandbox policy.',
  OCR_FILE_CHANGED: 'The file changed while it was being read; retry when no process is writing it.',
  OCR_AUTH_NOT_CONFIGURED: 'Sign in to DeepSeek or configure an API key in Settings → Models (DeepSeek official), then retry.',
  OCR_AUTH_API_KEY_REQUIRED: 'Add a DeepSeek API key in Settings → Models (DeepSeek official) or set DEEPSEEK_API_KEY, then retry.',
  OCR_AUTH_INVALID_KEY: 'Replace the stored key with the raw key; it must be non-empty and contain only characters an HTTP header can carry.',
  OCR_AUTH_REJECTED: 'Re-enter the DeepSeek API key, or sign in again, then retry.',
  OCR_AUTH_REVOKED: 'Sign in to DeepSeek again, or configure an API key, then retry.',
  OCR_AUTH_CONNECTION_INVALID: 'Fix the DeepSeek base URL in Settings → Models (DeepSeek official) or in DEEPSEEK_BASE_URL, then retry.',
  OCR_AUTH_RESOLUTION_FAILED: 'Check the DSH credential store and retry; include the cause above when reporting.',
  OCR_UNSUPPORTED_FILE: 'Supported formats: PDF, DOC/DOCX, PPT/PPTX, PNG, JPEG, WebP, GIF, BMP, TIFF. Convert the file and retry.',
  OCR_FILE_PASSWORD_PROTECTED: 'Remove the document password and upload it again.',
  OCR_FILE_CORRUPT: 'Repair or re-export the file, or convert it to a supported format; an image must decode.',
  OCR_TOO_MANY_PAGES: 'The OCR API accepts up to 1,000 pages per file; split the document.',
  OCR_PAGE_OUT_OF_RANGE: 'Use 1-based page numbers within the document page count.',
  OCR_REQUEST_REJECTED: 'Check the file and the purpose value; the service rejected the request.',
  OCR_QUOTA_EXHAUSTED: 'Top up the DeepSeek account that owns the credential, then retry.',
  OCR_UPLOAD_TIMEOUT: 'Upload must finish within 120 s and must not pause for more than 30 s; retry on a faster connection or with a smaller file.',
  OCR_RATE_LIMITED: 'Each account may run up to 15 OCR jobs at once; wait for other jobs to finish and retry.',
  OCR_SERVER_BUSY: 'The service is temporarily unavailable; retry later.',
  OCR_SERVER_ERROR: 'The service failed internally; retry later and include the request id when reporting.',
  OCR_ENDPOINT_NOT_FOUND: 'The configured DeepSeek deployment does not serve /v1/tools/ocr; check the base URL and the deployment version.',
  OCR_REQUEST_TIMEOUT: 'One OCR request must finish within 180 s including upload; use a smaller file or retry.',
  OCR_SERVICE_UNAVAILABLE: 'Check network connectivity, proxy settings, and the DeepSeek base URL, then retry.',
  OCR_RESPONSE_INVALID: 'The deployment returned an unexpected OCR body; update the plugin or check the base URL.',
  OCR_RESPONSE_TOO_LARGE: 'The response exceeded the configured maxResponseBytes; raise it or split the document.',
  OCR_RECOGNITION_TIMEOUT: 'The service accepted the file but did not finish in time; use a smaller file and retry.',
  OCR_RECOGNITION_FAILED: 'The service failed after accepting the file; retry later and include the request id and error type when reporting.',
})

/** @param {string} code - failure class. @returns {string | undefined} the default next step. */
export function hintFor(code) {
  return HINTS[code]
}

/** Collapse a diagnostic to one bounded line so a gateway page cannot flood the tool result. */
export function clip(value, limit = 240) {
  const text = String(value).replace(/\s+/gu, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/** Readable text from any thrown value, without assuming it is an `Error`. */
export function errorText(error) {
  if (error instanceof Error) return error.message
  if (error !== null && typeof error === 'object' && typeof error.message === 'string') return error.message
  return String(error)
}

/** Show only the origin and path of an endpoint; query strings and fragments stay out of diagnostics. */
export function describeEndpoint(value) {
  if (typeof value !== 'string') return String(value)
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}`
  } catch {
    return value
  }
}

/**
 * Build a classified failure.
 *
 * @param {object} failure - failure fields.
 * @param {string} failure.path - input path the call named.
 * @param {string} failure.code - stable code from {@link OCR_ERROR_CODES}.
 * @param {string} failure.reason - what failed, without a trailing period.
 * @param {number} [failure.status] - HTTP status, when the failure came from a response.
 * @param {string} [failure.endpoint] - deployment endpoint, already stripped of secrets.
 * @param {string} [failure.requestId] - deployment request id, when supplied.
 * @param {string} [failure.hint] - safe next step overriding {@link hintFor}.
 * @param {unknown} [failure.cause] - underlying error.
 * @returns {OcrError} the failure.
 */
export function buildFailure({ path, code, reason, status, endpoint, requestId, hint, cause }) {
  const cleanReason = String(reason).trim().replace(/\.$/u, '') || code
  let message = `cannot OCR "${path}": ${cleanReason} [${code}]`
  if (status !== undefined) message += ` (HTTP ${status})`
  if (endpoint !== undefined && endpoint !== '') message += ` (endpoint ${describeEndpoint(endpoint)})`
  if (requestId !== undefined && requestId !== '') message += ` (request id ${requestId})`
  const advice = hint ?? hintFor(code)
  if (advice !== undefined) message += `. ${advice}`
  return new OcrError(message, code, cause === undefined ? undefined : { cause })
}
