/**
 * Pure user-text rule & workspace resource addressing for sent PDF/Office snip
 * references (`[path/to/file.pdf p.12]`, `[file.docx p.3-4]`).
 */
import { baseNameOf, isSnippablePath } from './crop.ts'

export const PDF_SNIP_USER_TEXT_ID = 'dsh-pdf-snip-ref'

export interface PdfSnipReferenceData {
  readonly path: string
  readonly pageTag: string
  readonly firstPage: number
  readonly label: string
}

export interface PdfSnipUserTextNode {
  readonly id: typeof PDF_SNIP_USER_TEXT_ID
  readonly start: number
  readonly end: number
  readonly data: PdfSnipReferenceData
}

export interface PdfSnipUserTextRule {
  readonly id: typeof PDF_SNIP_USER_TEXT_ID
  readonly order: number
  match(this: void, text: string, from: number): PdfSnipUserTextNode | undefined
}

// Matches `[<path> p.<pageSpec>]` where `<path>` has no brackets/newlines and
// ends with a snippable PDF/Office extension.
const SNIP_REF_RE = /\[([^[\]\n]+?)\s+(p\.(\d+)(?:-\d+|(?:,\d+)*))\]/gu

/**
 * Forward matcher registered into `ctx.uiConversation.userText` so sent user
 * messages keep PDF/Office page references rendered as native chips instead of
 * plain text.
 */
export const pdfSnipReferenceRule: PdfSnipUserTextRule = {
  id: PDF_SNIP_USER_TEXT_ID,
  order: 25,
  match(text, from) {
    SNIP_REF_RE.lastIndex = from
    for (let m = SNIP_REF_RE.exec(text); m !== null; m = SNIP_REF_RE.exec(text)) {
      const rawPath = m[1].trim()
      const pageTag = m[2]
      const firstPage = Number(m[3])
      if (rawPath === '' || !isSnippablePath(rawPath) || !Number.isInteger(firstPage) || firstPage <= 0) {
        continue
      }
      const label = `${baseNameOf(rawPath)} ${pageTag}`
      return {
        id: PDF_SNIP_USER_TEXT_ID,
        start: m.index,
        end: m.index + m[0].length,
        data: {
          path: rawPath,
          pageTag,
          firstPage,
          label,
        },
      }
    }
    return undefined
  },
}

function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

function isAbsoluteWorkspacePath(path: string): boolean {
  return path.startsWith('/') || isWindowsStylePath(path)
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

function encodePath(path: string): string {
  return path.split('/').map(encodeSegment).join('/')
}

/** Mirror of `@deepseek-ai/dsh-util-workspace-path`'s `sessionFileAddress`. */
export function sessionFileAddress(sessionId: string, path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  return `dsh-resource://file/session/${encodeSegment(sessionId)}/${encodePath(normalized)}`
}

/** Mirror of `@deepseek-ai/dsh-util-workspace-path`'s `fileAddressFor`. */
export function fileAddressFor(sessionId: string, cwd: string | undefined, path: string): string {
  const normalized = path.replace(/\\/g, '/')
  if (!isAbsoluteWorkspacePath(normalized)) return sessionFileAddress(sessionId, normalized)
  const root = cwd === undefined ? '' : cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  if (root !== '' && normalized === root) return sessionFileAddress(sessionId, '')
  if (root !== '' && normalized.startsWith(`${root}/`)) {
    return sessionFileAddress(sessionId, normalized.slice(root.length + 1))
  }
  return sessionFileAddress(sessionId, normalized)
}

/** Mirror of `@deepseek-ai/dsh-util-workspace-path`'s `resolveWorkspacePath`. */
export function resolveWorkspacePath(cwd: string | undefined, path: string): string {
  if (isAbsoluteWorkspacePath(path)) return path
  if (cwd === undefined || cwd === '') return path
  const separator = isWindowsStylePath(cwd) && cwd.includes('\\') ? '\\' : '/'
  const base = cwd.replace(/[/\\]+$/, '')
  const relative = path.replace(/^(?:\.?[/\\])+/, '')
  return `${base}${separator}${relative}`
}
