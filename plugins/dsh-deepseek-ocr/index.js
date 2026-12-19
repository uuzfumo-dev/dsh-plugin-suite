/**
 * DeepSeek OCR tool: upload one PDF, Word, PowerPoint, or image file to the
 * official DeepSeek OCR API and return the recognized text page by page.
 *
 * Authentication goes through `ctx.deepseekAuth`, so the plugin uses the same
 * DeepSeek API key (or, in `auto` mode, the same account sign-in) as DSH's
 * model routes and `/v1/tools/` consumers. Files are read through `ctx.fs` and
 * never written back.
 */
import z from '@deepseek-ai/schemastery'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { buildAuthEntries, missingAuthFailure, nextAuthorization } from './lib/auth.js'
import {
  OcrError, buildFailure, describeEndpoint, errorText,
} from './lib/errors.js'
import { inspectOcrFile, readOcrFileBytes } from './lib/file.js'
import {
  FORMATS, PURPOSES, filterPages, parsePageSelection, stripLayoutMarkers,
} from './lib/format.js'
import { renderOcrResult } from './lib/render.js'
import { requestOcr } from './lib/request.js'

export const name = 'deepseek-ocr'

/** Required services; `deepseekAuth` picks the credential, `fs` reads the input. */
export const inject = ['tools', 'fs', 'workingDirectory', 'deepseekAuth']

const LOG_TAG = '[deepseek-ocr]'
const AUTH_MODES = Object.freeze(['auto', 'api-key'])

/** Plugin configuration; every field has a default so an empty row is valid. */
export const Config = z.object({
  authMode: z.union([z.const('auto'), z.const('api-key')]).default('auto'),
  defaultPurpose: z.union([z.const('text_recognition'), z.const('rich_layout_recognition')]).default('text_recognition'),
  timeoutMs: z.natural().min(1000).max(600_000).default(300_000),
  maxFileBytes: z.natural().min(1).max(104_857_600).default(104_857_600),
  maxResponseBytes: z.natural().min(1024).max(268_435_456).default(67_108_864),
})

function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function resolveOptions(config) {
  const value = config ?? {}
  return {
    authMode: AUTH_MODES.includes(value.authMode) ? value.authMode : 'auto',
    defaultPurpose: PURPOSES.includes(value.defaultPurpose) ? value.defaultPurpose : 'text_recognition',
    timeoutMs: positiveInteger(value.timeoutMs, 300_000),
    maxFileBytes: positiveInteger(value.maxFileBytes, 104_857_600),
    maxResponseBytes: positiveInteger(value.maxResponseBytes, 67_108_864),
  }
}

/**
 * Explain a rejected credential. The plugin never calls `reject()` for an
 * account credential, because the official OCR guide only documents API-key
 * authentication; invalidating a working DSH sign-in over an undocumented
 * endpoint behavior would be worse than a precise error.
 */
function authRejectedFailure(path, authorization, outcome, fallback) {
  const isAccount = authorization.kind === 'account'
  const reference = authorization.reference === undefined ? undefined : String(authorization.reference)
  const fallbackNote = fallback.unresolved.length > 0
    ? ` The ${fallback.unresolved[0].kind} connection also did not resolve: ${errorText(fallback.unresolved[0].error)}.`
    : ''
  const reason = isAccount
    ? 'the DeepSeek account sign-in was rejected by the OCR endpoint'
    : `the DeepSeek API key${reference === undefined ? '' : ` from "${reference}"`} was rejected by the OCR endpoint`
  const hint = isAccount
    ? 'The OCR API documents API-key authentication. Add a DeepSeek API key in Settings → Models (DeepSeek official) or set DEEPSEEK_API_KEY, then retry; the account sign-in was left untouched.'
      + fallbackNote
    : `Replace the stored key with a valid DeepSeek API key and retry.${fallbackNote}`
  return buildFailure({
    path,
    code: 'OCR_AUTH_REJECTED',
    reason,
    status: 401,
    endpoint: authorization.endpoint,
    requestId: outcome.requestId,
    hint,
  })
}

function requestFailure(path, authorization, outcome) {
  console.error(
    LOG_TAG,
    `OCR request failed (${outcome.code}, status ${outcome.status ?? 'n/a'}`
    + `${outcome.requestId === undefined ? '' : `, request id ${outcome.requestId}`}): ${outcome.diagnostic}`,
  )
  return buildFailure({
    path,
    code: outcome.code,
    reason: outcome.diagnostic,
    endpoint: authorization.endpoint,
    requestId: outcome.requestId,
  })
}

function revokedFailure(path, authorization) {
  return buildFailure({
    path,
    code: 'OCR_AUTH_REVOKED',
    reason: 'the DeepSeek account signed out while the OCR request was running',
    endpoint: authorization.endpoint,
    hint: 'Sign in to DeepSeek again, or configure an API key, then retry.',
  })
}

async function runOcr(ctx, options, args, exec, started) {
  if (typeof args.path !== 'string' || args.path.trim() === '') {
    throw new ToolArgsError(['path must be a non-empty string'])
  }
  const path = args.path
  const purpose = args.purpose ?? options.defaultPurpose
  const format = args.format ?? 'text'
  if (!PURPOSES.includes(purpose)) {
    throw new ToolArgsError([`purpose must be one of ${PURPOSES.join(', ')}`])
  }
  if (!FORMATS.includes(format)) {
    throw new ToolArgsError([`format must be one of ${FORMATS.join(', ')}`])
  }
  const selection = parsePageSelection(args.pages)
  if (!selection.ok) throw new ToolArgsError([selection.reason])

  // Inspect before touching credentials or reading bytes: a typo in the path
  // fails without a network request, and an oversized file is rejected before
  // it is buffered or uploaded.
  const inspected = await inspectOcrFile(ctx, exec, path, options.maxFileBytes)
  const entries = buildAuthEntries(ctx, options.authMode, path)
  const first = await nextAuthorization(entries, 0, exec.signal, path)
  if (first.authorization === undefined) {
    throw await missingAuthFailure(ctx, entries, options.authMode, path, first.unresolved)
  }
  const bytes = await readOcrFileBytes(ctx, exec, inspected, path, options.maxFileBytes)

  let authorization = first.authorization
  let nextIndex = first.index + 1
  let outcome
  for (;;) {
    outcome = await requestOcr({
      endpoint: authorization.endpoint,
      headers: authorization.headers,
      purpose,
      bytes,
      fileName: inspected.name,
      mimeType: inspected.mimeType,
      timeoutMs: options.timeoutMs,
      maxResponseBytes: options.maxResponseBytes,
      signal: exec.signal,
      revoked: authorization.revoked,
    })
    if (outcome.kind !== 'credentials-rejected') break
    console.error(
      LOG_TAG,
      `${describeEndpoint(authorization.endpoint)} rejected the ${authorization.kind} credential`
      + `${outcome.requestId === undefined ? '' : ` (request id ${outcome.requestId})`}`,
    )
    const fallback = await nextAuthorization(entries, nextIndex, exec.signal, path)
    if (fallback.authorization === undefined) {
      throw authRejectedFailure(path, authorization, outcome, fallback)
    }
    console.error(LOG_TAG, `retrying the OCR request with the ${fallback.authorization.kind} credential`)
    authorization = fallback.authorization
    nextIndex = fallback.index + 1
  }

  if (outcome.kind === 'revoked') throw revokedFailure(path, authorization)
  if (outcome.kind === 'failed') throw requestFailure(path, authorization, outcome)
  if (outcome.kind !== 'result') {
    throw buildFailure({
      path,
      code: 'OCR_INTERNAL_ERROR',
      reason: `the request returned an unknown outcome ${JSON.stringify(outcome.kind)}`,
    })
  }

  const filtered = filterPages(outcome.result.pages, selection.pages)
  if (!filtered.ok) {
    throw buildFailure({
      path,
      code: 'OCR_PAGE_OUT_OF_RANGE',
      reason: filtered.reason,
      hint: 'Use 1-based page numbers within the document page count.',
    })
  }
  const pages = filtered.pages.map(page => ({
    index: page.index,
    text: format === 'markup' ? page.text : stripLayoutMarkers(page.text),
    finishReason: page.finishReason,
  }))
  const incompletePages = outcome.result.pages
    .filter(page => page.finishReason === 'length')
    .map(page => page.index + 1)
  return {
    file: inspected.target.displayPath,
    name: inspected.name,
    bytes: bytes.byteLength,
    id: outcome.result.id,
    purpose: outcome.result.purpose,
    format,
    pageCount: outcome.result.pageCount,
    pages,
    incompletePages,
    complete: incompletePages.length === 0,
    usage: outcome.result.usage,
    endpoint: describeEndpoint(authorization.endpoint),
    elapsedMs: Math.max(0, Math.round(performance.now() - started)),
  }
}

/**
 * Register the `ocr` tool. Arguments are validated by `defineTool`; runtime
 * checks cover the path, page selection, and values the schema already limits.
 * @param {object} ctx - Host context with the tool, filesystem, working-directory, and DeepSeek auth services.
 * @param {object} config - validated plugin configuration.
 */
export function apply(ctx, config) {
  const options = resolveOptions(config)
  ctx.tools.register(defineTool({
    name: 'ocr',
    description: 'Recognize text in a PDF, Word, PowerPoint, or image file with DeepSeek OCR. '
      + 'The file is uploaded to the DeepSeek deployment selected by your DeepSeek credential. '
      + 'Returns the recognized text per page; use format "markup" to keep layout markers and normalized coordinates.',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'File to OCR. Supports PDF, DOC/DOCX, PPT/PPTX, PNG, JPEG, WebP, GIF, BMP, TIFF. '
          + 'Relative paths resolve from the session working directory; the file is not modified.',
      },
      purpose: {
        type: 'string',
        enum: PURPOSES,
        description: 'text_recognition: extract text from Word/PowerPoint without images directly, recognize other files page by page. '
          + 'rich_layout_recognition: recognize every page of every file. Default text_recognition.',
      },
      format: {
        type: 'string',
        enum: FORMATS,
        description: 'text: readable text with <|ref|>/<|box|> layout markers removed. '
          + 'markup: the service\'s raw per-page output, including markers and 0-1000 normalized coordinates. Default text.',
      },
      pages: {
        type: 'string',
        description: 'Optional 1-based page selection such as "1-3,7". Billing still covers every page; only selected pages are returned.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          file: { type: 'string', required: true, description: 'Canonical path in the filesystem execution world.' },
          name: { type: 'string', required: true },
          bytes: { type: 'integer', required: true },
          id: { type: 'string', required: true, description: 'OCR result id from the service.' },
          purpose: { type: 'string', enum: PURPOSES, required: true },
          format: { type: 'string', enum: FORMATS, required: true },
          pageCount: { type: 'integer', required: true, description: 'Total pages in the document.' },
          pages: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'integer', required: true, description: '0-based page index from the service.' },
                text: { type: 'string', required: true },
                finishReason: { type: 'string', enum: ['stop', 'length'], required: true },
              },
            },
          },
          incompletePages: {
            type: 'array',
            required: true,
            items: { type: 'integer' },
            description: '1-based pages whose output reached the limit; their text is incomplete.',
          },
          complete: { type: 'boolean', required: true },
          usage: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              inputTokens: { type: 'integer', required: true },
              outputTokens: { type: 'integer', required: true },
              totalTokens: { type: 'integer', required: true },
            },
          },
          endpoint: { type: 'string', required: true },
          elapsedMs: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderOcrResult(value) }],
    },
    async execute(args, exec) {
      const started = performance.now()
      const displayPath = typeof args.path === 'string' && args.path.trim() !== '' ? args.path : '<missing path>'
      try {
        return await runOcr(ctx, options, args, exec, started)
      } catch (error) {
        if (error instanceof OcrError || error instanceof ToolArgsError) throw error
        if (exec.signal.aborted) exec.signal.throwIfAborted()
        if (error instanceof Error && error.name === 'AbortError') throw error
        throw buildFailure({
          path: displayPath,
          code: 'OCR_INTERNAL_ERROR',
          reason: `unexpected failure: ${errorText(error)}`,
          cause: error,
        })
      }
    },
  }))
}
