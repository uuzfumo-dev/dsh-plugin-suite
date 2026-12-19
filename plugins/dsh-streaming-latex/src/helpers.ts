/**
 * Browser-safe helpers mirrored from DSH's chat and workspace utilities so the
 * plugin bundle has zero undeclared runtime externals.
 */
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'

export type TranslateFn = (key: string, params?: Record<string, unknown>) => string

/** Build complete Markdown chrome labels from the `chat` locale seat. */
export function buildMarkdownLabels(t: TranslateFn): MarkdownLabels {
  return {
    code: {
      copyLabel: t('copy'),
      copiedLabel: t('copied'),
      toolbarLabels: {
        codeLabel: t('codeBlock.title'),
        wrapLabel: t('codeBlock.wrap'),
        unwrapLabel: t('codeBlock.unwrap'),
      },
    },
    footnotes: t('markdown.footnotes'),
  }
}

function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

function isAbsoluteWorkspacePath(path: string): boolean {
  return path.startsWith('/') || isWindowsStylePath(path)
}

export function resolveWorkspacePath(cwd: string | undefined, path: string): string {
  if (isAbsoluteWorkspacePath(path)) return path
  if (cwd === undefined || cwd === '') return path
  const separator = isWindowsStylePath(cwd) && cwd.includes('\\') ? '\\' : '/'
  const base = cwd.replace(/[/\\]+$/, '')
  const relative = path.replace(/^(?:\.?[/\\])+/, '')
  return `${base}${separator}${relative}`
}

function fileMediaUrl(base: string, path: string): string | undefined {
  if (
    (!/^https?:/u.test(base) && !base.startsWith('dsh-app://app/'))
    || !isAbsoluteWorkspacePath(path)
    || /^[/\\]{2}/u.test(path)
    || /[\u0000-\u001f\u007f]/u.test(path)
  ) {
    return undefined
  }
  return new URL(`api/file?path=${encodeURIComponent(path)}`, base).href
}

export function localPathMediaUrl(base: string, value: string): string | undefined {
  let path: string
  try {
    path = decodeURIComponent(value.split(/[?#]/u)[0] ?? '')
  } catch {
    return undefined
  }
  return fileMediaUrl(base, path)
}

function projectedString(values: object | undefined, key: string): string | undefined {
  if (values === undefined) return undefined
  const value: unknown = Reflect.get(values, key)
  return typeof value === 'string' ? value : undefined
}

export function resolveSessionDirectory(sessions: any, sessionId: string): string | undefined {
  try {
    const live: unknown = sessions?.binding?.(sessionId)?.session?.projections?.faceOf?.('workingDirectory')?.getSnapshot?.()
    if (typeof live === 'string') return live
    const state = sessions?.list?.getSnapshot?.()
    if (!state) return undefined
    return projectedString(state.projectionsBySession?.[sessionId]?.values, 'workingDirectory')
      ?? projectedString(state.byId?.[sessionId]?.projectionValues, 'workingDirectory')
      ?? state.byId?.[sessionId]?.cwd
  } catch {
    return undefined
  }
}

export function sessionFilePath(ctx: any, sessionId: string): (path: string) => string {
  return (path: string) => resolveWorkspacePath(resolveSessionDirectory(ctx.sessions, sessionId), path)
}

/** Strip leading `<signature>...</signature>` blocks from reasoning text, matching DSH. */
export function reasoningText(text: string): string {
  if (text[0] !== '<') return text
  const opening = '<signature>'
  if (opening.startsWith(text)) return ''
  if (!text.startsWith(opening)) return text
  const closing = '</signature>'
  const end = text.indexOf(closing, opening.length)
  if (end === -1) return ''
  let start = end + closing.length
  while (start < text.length) {
    if (text[start] === '\n') start++
    else if (text[start] === '\r' && text[start + 1] === '\n') start += 2
    else break
  }
  return text.slice(start)
}
