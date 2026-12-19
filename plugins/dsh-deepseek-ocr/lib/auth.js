/**
 * Credential selection for the OCR request.
 *
 * The official OCR guide documents `Authorization: Bearer <DeepSeek API Key>`.
 * The plugin therefore always accepts the API key; `authMode: "auto"` also
 * tries the DSH DeepSeek account sign-in first, matching the other
 * `/v1/tools/` consumers in DSH. A rejected account credential is never
 * invalidated here: the plugin retries with an API key when one is configured
 * and otherwise reports exactly which credential was rejected.
 */
import { DeepSeekAuthError } from '@deepseek-ai/dsh-deepseek-auth'
import { errorText, buildFailure, OCR_PATH } from './errors.js'

/** Reported as the consumer in authentication diagnostics. */
export const CONSUMER = 'deepseek-ocr'

/** Credential kinds in the order the active mode tries them. */
export function authKinds(mode) {
  return mode === 'api-key' ? ['api-key'] : ['account', 'api-key']
}

/**
 * Build one entry per credential candidate, in attempt order. `billing` is
 * passed per kind so `candidates()` returns that kind alone; `accepts` still
 * lists every kind the API can take.
 *
 * @param {object} ctx - plugin context with `deepseekAuth`.
 * @param {'auto' | 'api-key'} mode - configured authentication mode.
 * @param {string} path - input path for diagnostics.
 * @returns {Array<{ kind: string, candidate: object }>} attempt entries.
 */
export function buildAuthEntries(ctx, mode, path) {
  const kinds = authKinds(mode)
  const entries = []
  for (const kind of kinds) {
    let candidates
    try {
      candidates = ctx.deepseekAuth.candidates({
        consumer: CONSUMER,
        accepts: kinds,
        billing: kind,
        destination: { path: OCR_PATH },
      })
    } catch (error) {
      throw buildFailure({
        path,
        code: 'OCR_AUTH_RESOLUTION_FAILED',
        reason: `could not inspect the ${kind} credential deployment: ${errorText(error)}`,
        cause: error,
      })
    }
    for (const candidate of candidates) entries.push({ kind, candidate })
  }
  return entries
}

/**
 * Resolve the next credential that is configured, starting at `start`.
 * A missing credential is not an error here; the caller turns the final state
 * into a precise failure. A malformed key and a broken credential store are
 * errors immediately because retrying cannot fix them.
 *
 * @param {Array<{ kind: string, candidate: object }>} entries - attempt entries.
 * @param {number} start - first entry to examine.
 * @param {AbortSignal} signal - caller cancellation.
 * @param {string} path - input path for diagnostics.
 * @returns {Promise<{ authorization?: object, index: number, unresolved: object[] }>} resolution result.
 */
export async function nextAuthorization(entries, start, signal, path) {
  const unresolved = []
  for (let index = start; index < entries.length; index += 1) {
    const { kind, candidate } = entries[index]
    if ('unresolved' in candidate) {
      unresolved.push(candidate)
      continue
    }
    let authorization
    try {
      authorization = await candidate.resolve(signal)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof DeepSeekAuthError && error.code === 'INVALID_CREDENTIAL') {
        throw buildFailure({
          path,
          code: 'OCR_AUTH_INVALID_KEY',
          reason: error.message,
          hint: 'Replace the stored key with the raw key; it must be non-empty and contain only characters an HTTP header can carry.',
          cause: error,
        })
      }
      if (error instanceof DeepSeekAuthError && error.code === 'UNRESOLVED_CONNECTION') {
        unresolved.push({ kind, unresolved: 'connection', error })
        continue
      }
      throw buildFailure({
        path,
        code: 'OCR_AUTH_RESOLUTION_FAILED',
        reason: `could not read the ${kind} credential: ${errorText(error)}`,
        cause: error,
      })
    }
    if (authorization !== undefined) return { authorization, index, unresolved }
  }
  return { authorization: undefined, index: entries.length, unresolved }
}

function apiKeyReference(entries) {
  for (const entry of entries) {
    if (entry.kind !== 'api-key' || !('reference' in entry.candidate)) continue
    const reference = entry.candidate.reference
    if (reference !== undefined) return String(reference)
  }
  return 'DEEPSEEK_API_KEY'
}

function endpointOf(entries) {
  for (const entry of entries) {
    if ('endpoint' in entry.candidate) return entry.candidate.endpoint
  }
  return undefined
}

async function accountStatus(ctx) {
  const service = ctx.get('deepseekAccount')
  if (service === undefined) return undefined
  try {
    const state = await service.getState()
    return state?.status
  } catch {
    return undefined
  }
}

/**
 * Explain why no credential could be resolved, naming the exact reference and
 * the difference between "nothing configured" and "account present but OCR
 * needs an API key".
 *
 * @param {object} ctx - plugin context.
 * @param {Array<{ kind: string, candidate: object }>} entries - attempt entries.
 * @param {'auto' | 'api-key'} mode - configured mode.
 * @param {string} path - input path.
 * @param {object[]} unresolved - unresolved candidates collected by {@link nextAuthorization}.
 * @returns {Promise<import('./errors.js').OcrError>} failure to throw.
 */
export async function missingAuthFailure(ctx, entries, mode, path, unresolved) {
  const endpoint = endpointOf(entries)
  const reference = apiKeyReference(entries)
  if (unresolved.length > 0) {
    const first = unresolved[0]
    return buildFailure({
      path,
      code: 'OCR_AUTH_CONNECTION_INVALID',
      reason: `the DeepSeek ${first.kind} ${first.unresolved} does not resolve: ${errorText(first.error)}`,
      hint: 'Fix the DeepSeek base URL in Settings → Models (DeepSeek official) or in DEEPSEEK_BASE_URL, then retry.',
    })
  }
  const status = await accountStatus(ctx)
  if (mode === 'api-key' && status === 'credential-stored') {
    return buildFailure({
      path,
      code: 'OCR_AUTH_API_KEY_REQUIRED',
      reason: 'no DeepSeek API key is configured; the OCR API documents API-key authentication and authMode is "api-key", so the existing DeepSeek account sign-in is not used',
      endpoint,
      hint: `Add an API key in Settings → Models (DeepSeek official) or set ${reference}, then retry; or set authMode to "auto" to try the account sign-in first.`,
    })
  }
  if (mode === 'api-key') {
    return buildFailure({
      path,
      code: 'OCR_AUTH_NOT_CONFIGURED',
      reason: `no DeepSeek API key is configured (reference "${reference}"); authMode is "api-key"`,
      endpoint,
      hint: `Add a DeepSeek API key in Settings → Models (DeepSeek official) or set ${reference}, then retry.`,
    })
  }
  return buildFailure({
    path,
    code: 'OCR_AUTH_NOT_CONFIGURED',
    reason: `no DeepSeek account sign-in or API key is configured (API key reference "${reference}")`,
    endpoint,
    hint: `Sign in to DeepSeek in DSH, or configure an API key in Settings → Models (DeepSeek official) or set ${reference}, then retry.`,
  })
}
