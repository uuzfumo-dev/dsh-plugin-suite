/**
 * Minimal `multipart/form-data` encoder for the OCR API.
 *
 * The API requires exactly two fields, `file` and `purpose`, and judges the
 * file by its bytes, not by the declared MIME type. The body is assembled as
 * bytes instead of `FormData` so tests can inspect it and so a cancelled
 * upload never leaves an unhandled `FormData` pump rejection.
 */
import { randomUUID } from 'node:crypto'

const encoder = new TextEncoder()

/** Limit the name sent to the service; keep the extension so diagnostics stay useful. */
const MAX_NAME_LENGTH = 180

/**
 * Keep only the final path segment and remove characters that cannot appear in
 * a quoted `filename` parameter.
 * @param {string} value - caller-provided file name.
 * @returns {string} a safe name with an extension when one was present.
 */
export function sanitizeFileName(value) {
  let name = String(value).split(/[\\/]/u).pop() ?? ''
  name = name.replace(/[\u0000-\u001f\u007f"]/gu, '_').trim()
  if (name.length === 0) name = 'upload.bin'
  if (name.length > MAX_NAME_LENGTH) {
    const dot = name.lastIndexOf('.')
    const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : ''
    name = `${name.slice(0, MAX_NAME_LENGTH - extension.length)}${extension}`
  }
  return name
}

/** ASCII fallback for the legacy `filename` parameter; `filename*` carries the real name. */
function asciiFallback(name) {
  const fallback = name.replace(/[^\x20-\x7e]/gu, '_').replace(/["\\]/gu, '_')
  return fallback.length === 0 ? 'upload.bin' : fallback
}

/** RFC 5987 encoding for `filename*`, which keeps non-ASCII names intact. */
function encodeRfc5987(name) {
  return encodeURIComponent(name).replace(/['()*]/gu, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
}

/**
 * Encode the two required OCR fields.
 *
 * @param {object} input - multipart fields.
 * @param {'text_recognition' | 'rich_layout_recognition'} input.purpose - recognition mode.
 * @param {string} input.fileName - original file name, including its extension.
 * @param {string} input.mimeType - declared content type.
 * @param {Uint8Array} input.bytes - exact file bytes.
 * @param {string} [input.boundary] - boundary override for deterministic tests.
 * @returns {{ body: Uint8Array, contentType: string }} encoded body and content type.
 */
export function buildMultipart({ purpose, fileName, mimeType, bytes, boundary = `----dsh-ocr-${randomUUID()}` }) {
  const safeName = sanitizeFileName(fileName)
  const fallback = asciiFallback(safeName)
  const encoded = encodeRfc5987(safeName)
  const head = encoder.encode(
    `--${boundary}\r\n`
    + 'Content-Disposition: form-data; name="purpose"\r\n\r\n'
    + `${purpose}\r\n`
    + `--${boundary}\r\n`
    + `Content-Disposition: form-data; name="file"; filename="${fallback}"; filename*=UTF-8''${encoded}\r\n`
    + `Content-Type: ${mimeType}\r\n\r\n`,
  )
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`)
  const body = new Uint8Array(head.byteLength + bytes.byteLength + tail.byteLength)
  body.set(head, 0)
  body.set(bytes, head.byteLength)
  body.set(tail, head.byteLength + bytes.byteLength)
  return { body, contentType: `multipart/form-data; boundary=${boundary}` }
}
