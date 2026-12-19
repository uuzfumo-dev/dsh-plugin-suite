/**
 * One HTTP request to the DeepSeek OCR API and the classification of its outcome.
 *
 * The endpoint keeps the connection alive with leading newlines until the JSON
 * result is ready, so the body is read as a stream and parsed as one JSON
 * document. Classification is pure over the status, body, and request id; the
 * caller decides which credential to retry with.
 */
import { buildMultipart } from './multipart.js'
import { validateOcrResult } from './format.js'

class ResponseTooLarge extends Error {}

const MESSAGE_LIMIT = 300

const STATUS_CODES = new Map([
  [400, 'OCR_REQUEST_REJECTED'],
  [402, 'OCR_QUOTA_EXHAUSTED'],
  [408, 'OCR_UPLOAD_TIMEOUT'],
  [413, 'OCR_FILE_TOO_LARGE'],
  [429, 'OCR_RATE_LIMITED'],
  [500, 'OCR_SERVER_ERROR'],
  [503, 'OCR_SERVER_BUSY'],
  [504, 'OCR_REQUEST_TIMEOUT'],
  [404, 'OCR_ENDPOINT_NOT_FOUND'],
])

function clip(value, limit = MESSAGE_LIMIT) {
  const text = String(value).replace(/\s+/gu, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function describeTransportError(error) {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause instanceof Error ? error.cause.message : undefined
  return cause === undefined ? error.message : `${error.message} (${cause})`
}

function readRequestId(response) {
  for (const header of ['x-request-id', 'x-ds-request-id', 'x-deepseek-request-id', 'request-id', 'cf-ray']) {
    const value = response.headers.get(header)
    if (value !== null && value.trim() !== '') return value.trim().slice(0, 200)
  }
  return undefined
}

async function cancelBody(response) {
  try {
    await response.body?.cancel()
  } catch {
    // The status already decided the outcome; a body that cannot be cancelled is harmless.
  }
}

async function readBounded(response, limit) {
  if (response.body === null) return ''
  const chunks = []
  let total = 0
  for await (const chunk of response.body) {
    total += chunk.byteLength
    if (total > limit) throw new ResponseTooLarge(`the response exceeds ${limit} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Extract the documented `{ error: { message, type, code } }` envelope, or a bare `{ message }` body. */
function parseErrorEnvelope(text) {
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isRecord(json)) return undefined
  const candidate = isRecord(json.error) ? json.error : json
  const message = typeof candidate.message === 'string' ? candidate.message : undefined
  const type = typeof candidate.type === 'string' ? candidate.type : undefined
  const code = typeof candidate.code === 'string' ? candidate.code : undefined
  if (message === undefined && type === undefined && code === undefined) return undefined
  return { message, type, code }
}

/**
 * Classify a service error by its documented message and type. The service
 * reports a file problem as HTTP 400 before recognition starts, but the same
 * problem can arrive as an HTTP 200 `{ error }` body after recognition starts;
 * both paths must produce the same specific code.
 */
function classifyCause(message, type = '', code = '') {
  const text = `${type} ${code} ${message}`
  if (/password-protected/iu.test(text)) return 'OCR_FILE_PASSWORD_PROTECTED'
  if (/more than 1000 pages/iu.test(text)) return 'OCR_TOO_MANY_PAGES'
  if (/image could not be decoded/iu.test(text)) return 'OCR_FILE_CORRUPT'
  if (/could not be parsed/iu.test(text)) return 'OCR_FILE_CORRUPT'
  if (/format is not supported/iu.test(text)) return 'OCR_UNSUPPORTED_FILE'
  if (/file is too large/iu.test(text)) return 'OCR_FILE_TOO_LARGE'
  if (/gateway_timeout|did not finish in time|did not finish within 180/iu.test(text)) return 'OCR_RECOGNITION_TIMEOUT'
  if (/temporarily unavailable/iu.test(text)) return 'OCR_SERVER_BUSY'
  if (/internal server error/iu.test(text)) return 'OCR_SERVER_ERROR'
  if (/rate limit|too many requests/iu.test(text)) return 'OCR_RATE_LIMITED'
  if (/insufficient|quota|balance/iu.test(text)) return 'OCR_QUOTA_EXHAUSTED'
  if (/invalid_request_error|invalid request/iu.test(text)) return 'OCR_REQUEST_REJECTED'
  return undefined
}

function diagnosticFromEnvelope(status, error, rawLength) {
  if (error === undefined) {
    return `HTTP ${status}${rawLength === 0 ? ' with an empty body' : ' with a non-JSON body'}`
  }
  const head = `HTTP ${status}`
  const message = error.message === undefined ? '' : `: ${clip(error.message)}`
  const fields = [
    error.type === undefined ? '' : `type=${clip(error.type, 80)}`,
    error.code === undefined ? '' : `code=${clip(error.code, 80)}`,
  ].filter(Boolean)
  return `${head}${message}${fields.length === 0 ? '' : ` (${fields.join(', ')})`}`
}

function classifyFailure(status, text, requestId) {
  const error = parseErrorEnvelope(text)
  const message = error?.message ?? ''
  const diagnostic = diagnosticFromEnvelope(status, error, text.length)
  const code = status === 400
    ? classifyCause(message) ?? 'OCR_REQUEST_REJECTED'
    : STATUS_CODES.get(status) ?? (status >= 500 ? 'OCR_SERVER_ERROR' : 'OCR_REQUEST_REJECTED')
  return {
    kind: 'failed',
    code,
    status,
    requestId,
    diagnostic,
    serverError: error === undefined
      ? undefined
      : { message: error.message === undefined ? undefined : clip(error.message), type: error.type, code: error.code },
  }
}

function classifyServiceError(error, requestId) {
  const message = typeof error.message === 'string' ? error.message : ''
  const type = typeof error.type === 'string' ? error.type : ''
  const serverCode = typeof error.code === 'string' ? error.code : ''
  const failure = classifyCause(message, type, serverCode) ?? 'OCR_RECOGNITION_FAILED'
  const diagnostic = `HTTP 200 error${type === '' ? '' : ` ${clip(type, 80)}`}${message === '' ? '' : `: ${clip(message)}`}`
  return {
    kind: 'failed',
    code: failure,
    status: 200,
    requestId,
    diagnostic,
    serverError: {
      message: message === '' ? undefined : clip(message),
      type: type === '' ? undefined : clip(type, 80),
      code: serverCode === '' ? undefined : clip(serverCode, 80),
    },
  }
}

function classifySuccess(text, requestId) {
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return {
      kind: 'failed',
      code: 'OCR_RESPONSE_INVALID',
      status: 200,
      requestId,
      diagnostic: `HTTP 200 body is not JSON (${text.length} bytes)`,
    }
  }
  if (isRecord(json) && isRecord(json.error)) return classifyServiceError(json.error, requestId)
  const checked = validateOcrResult(json)
  if (!checked.ok) {
    return {
      kind: 'failed',
      code: 'OCR_RESPONSE_INVALID',
      status: 200,
      requestId,
      diagnostic: `HTTP 200 ${checked.reason}`,
    }
  }
  return { kind: 'result', result: checked.value, status: 200, requestId }
}

/**
 * Send one OCR request.
 *
 * @param {object} request - request fields.
 * @param {string} request.endpoint - absolute OCR endpoint.
 * @param {Readonly<Record<string, string>>} request.headers - authentication headers; never logged.
 * @param {'text_recognition' | 'rich_layout_recognition'} request.purpose - recognition mode.
 * @param {Uint8Array} request.bytes - file bytes.
 * @param {string} request.fileName - file name sent with the part.
 * @param {string} request.mimeType - declared part content type.
 * @param {number} request.timeoutMs - whole-request deadline, including body read.
 * @param {number} request.maxResponseBytes - inclusive response body bound.
 * @param {AbortSignal} request.signal - caller cancellation.
 * @param {AbortSignal} [request.revoked] - aborts when the credential owner withdraws it.
 * @param {typeof fetch} [request.fetchImpl] - fetch implementation for tests.
 * @param {string} [request.boundary] - multipart boundary for tests.
 * @returns {Promise<object>} classified outcome:
 *   `{ kind: 'result' | 'credentials-rejected' | 'revoked' | 'failed', ... }`.
 */
export async function requestOcr(request) {
  const {
    endpoint,
    headers,
    purpose,
    bytes,
    fileName,
    mimeType,
    timeoutMs,
    maxResponseBytes,
    signal,
    revoked,
    fetchImpl = globalThis.fetch,
    boundary,
  } = request
  const { body, contentType } = buildMultipart({ purpose, fileName, mimeType, bytes, boundary })
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = AbortSignal.any(revoked === undefined ? [signal, timeout] : [signal, timeout, revoked])
  const interrupted = error => {
    signal.throwIfAborted()
    if (revoked?.aborted === true) return { kind: 'revoked' }
    if (timeout.aborted) {
      return {
        kind: 'failed',
        code: 'OCR_REQUEST_TIMEOUT',
        diagnostic: `no response within ${timeoutMs} ms`,
      }
    }
    return {
      kind: 'failed',
      code: 'OCR_SERVICE_UNAVAILABLE',
      diagnostic: `the request failed: ${describeTransportError(error)}`,
    }
  }

  let response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      body,
      redirect: 'error',
      signal: combined,
      headers: { ...headers, 'content-type': contentType },
    })
  } catch (error) {
    return interrupted(error)
  }

  const requestId = readRequestId(response)
  if (response.status === 401) {
    await cancelBody(response)
    return { kind: 'credentials-rejected', status: 401, requestId, diagnostic: 'HTTP 401' }
  }
  if (response.status >= 300 && response.status < 400) {
    await cancelBody(response)
    return {
      kind: 'failed',
      code: 'OCR_ENDPOINT_NOT_FOUND',
      status: response.status,
      requestId,
      diagnostic: `HTTP ${response.status} redirect; the configured base URL does not serve the OCR endpoint directly`,
    }
  }

  let text
  try {
    text = await readBounded(response, maxResponseBytes)
  } catch (error) {
    if (error instanceof ResponseTooLarge) {
      await cancelBody(response)
      return {
        kind: 'failed',
        code: 'OCR_RESPONSE_TOO_LARGE',
        status: response.status,
        requestId,
        diagnostic: error.message,
      }
    }
    return interrupted(error)
  }

  if (response.status === 200) return classifySuccess(text, requestId)
  return classifyFailure(response.status, text, requestId)
}
