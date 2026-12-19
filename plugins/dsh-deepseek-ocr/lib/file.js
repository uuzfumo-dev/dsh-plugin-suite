/**
 * Resolve, inspect, and read the input through the DSH filesystem service, so
 * paths follow the session working directory and the backend's sandbox rules.
 */
import { basename, extname } from 'node:path'
import { FsError } from '@deepseek-ai/dsh-fs'
import { buildFailure, errorText } from './errors.js'

const MIME_TYPES = Object.freeze({
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
})

/** Declared MIME type for a file name; the service judges the real format by content. */
export function mimeTypeFor(name) {
  return MIME_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream'
}

async function sessionDirectory(ctx, exec, path) {
  if (exec.agent === undefined) return undefined
  try {
    return await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  } catch (error) {
    exec.signal.throwIfAborted()
    throw buildFailure({
      path,
      code: 'OCR_FILE_UNREADABLE',
      reason: `the session working directory is unavailable: ${errorText(error)}`,
      cause: error,
    })
  }
}

function mapFsError(error, path, signal, action) {
  signal.throwIfAborted()
  if (error instanceof FsError) {
    switch (error.code) {
      case 'FS_NOT_FOUND':
        return buildFailure({ path, code: 'OCR_FILE_NOT_FOUND', reason: 'the file does not exist', cause: error })
      case 'FS_NOT_REGULAR_FILE':
        return buildFailure({ path, code: 'OCR_FILE_NOT_REGULAR', reason: 'the path is not a regular file', cause: error })
      case 'FS_TOO_LARGE':
        return buildFailure({
          path,
          code: 'OCR_FILE_TOO_LARGE',
          reason: 'the file exceeds the configured or service maximum',
          cause: error,
        })
      case 'FS_PERMISSION_DENIED':
      case 'FS_SANDBOX_DENIED':
        return buildFailure({
          path,
          code: 'OCR_FILE_UNREADABLE',
          reason: `the filesystem denied access (${error.code}): ${error.message}`,
          cause: error,
        })
      case 'FS_ABORTED':
        signal.throwIfAborted()
        return buildFailure({
          path,
          code: 'OCR_FILE_UNREADABLE',
          reason: 'the filesystem read was aborted',
          cause: error,
        })
      default:
        return buildFailure({
          path,
          code: 'OCR_FILE_UNREADABLE',
          reason: `could not ${action} (${error.code}): ${error.message}`,
          cause: error,
        })
    }
  }
  return buildFailure({
    path,
    code: 'OCR_FILE_UNREADABLE',
    reason: `could not ${action}: ${errorText(error)}`,
    cause: error,
  })
}

/**
 * Resolve the path and check its type and size before any credential or byte
 * read, so a missing or oversized file fails without touching the network.
 *
 * @param {object} ctx - plugin context with the filesystem and working-directory services.
 * @param {object} exec - tool execution (agent and signal).
 * @param {string} path - model-provided path.
 * @param {number} maxBytes - configured file byte limit.
 * @returns {Promise<{ target: object, info: object, name: string, mimeType: string }>} inspected file.
 */
export async function inspectOcrFile(ctx, exec, path, maxBytes) {
  const cwd = await sessionDirectory(ctx, exec, path)
  const resolveOptions = cwd === undefined ? { signal: exec.signal } : { cwd, signal: exec.signal }
  let target
  try {
    target = await ctx.fs.resolve(path, resolveOptions)
  } catch (error) {
    throw mapFsError(error, path, exec.signal, 'resolve the path')
  }
  exec.signal.throwIfAborted()
  let info
  try {
    info = await ctx.fs.stat(target, exec.signal)
  } catch (error) {
    throw mapFsError(error, path, exec.signal, 'read the file metadata')
  }
  if (info === undefined) {
    throw buildFailure({ path, code: 'OCR_FILE_NOT_FOUND', reason: 'the file does not exist' })
  }
  if (info.type !== 'file') {
    throw buildFailure({
      path,
      code: 'OCR_FILE_NOT_REGULAR',
      reason: `the path is a ${info.type}, not a regular file`,
    })
  }
  if (info.size === 0) {
    throw buildFailure({ path, code: 'OCR_FILE_EMPTY', reason: 'the file is empty' })
  }
  if (info.size !== undefined && info.size > maxBytes) {
    throw buildFailure({
      path,
      code: 'OCR_FILE_TOO_LARGE',
      reason: `the file is ${info.size} bytes; the configured limit is ${maxBytes} bytes`,
    })
  }
  const name = basename(target.displayPath) || basename(path) || 'upload.bin'
  return { target, info, name, mimeType: mimeTypeFor(name) }
}

/**
 * Read the bytes and prove the file did not change between inspection and read.
 * @param {object} ctx - plugin context.
 * @param {object} exec - tool execution.
 * @param {{ target: object, info: object }} inspected - result of {@link inspectOcrFile}.
 * @param {string} path - model-provided path for diagnostics.
 * @param {number} maxBytes - configured file byte limit.
 * @returns {Promise<Uint8Array>} exact file bytes.
 */
export async function readOcrFileBytes(ctx, exec, inspected, path, maxBytes) {
  let bytes
  try {
    bytes = await ctx.fs.readBytes(inspected.target, exec.signal, maxBytes)
  } catch (error) {
    throw mapFsError(error, path, exec.signal, 'read the file')
  }
  exec.signal.throwIfAborted()
  if (bytes.byteLength === 0) {
    throw buildFailure({ path, code: 'OCR_FILE_EMPTY', reason: 'the file is empty' })
  }
  if (inspected.info.size !== undefined && bytes.byteLength !== inspected.info.size) {
    throw buildFailure({
      path,
      code: 'OCR_FILE_CHANGED',
      reason: `the file size changed from ${inspected.info.size} to ${bytes.byteLength} bytes while it was being read`,
    })
  }
  let after
  try {
    after = await ctx.fs.stat(inspected.target, exec.signal)
  } catch (error) {
    throw mapFsError(error, path, exec.signal, 'recheck the file metadata')
  }
  if (after === undefined || after.version !== inspected.info.version) {
    throw buildFailure({
      path,
      code: 'OCR_FILE_CHANGED',
      reason: 'the file changed while it was being read; retry when no process is writing it',
    })
  }
  return bytes
}
