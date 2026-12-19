/**
 * Pure encoding, parsing, and scanning for structured `@` plugin reference chips:
 *
 * - Serialized marker (wire / model text):
 *   `[dsh-plugin:<pluginId> | <displayName>]`
 * - Clipboard text:
 *   `@<displayName>`
 *
 * Host ONLY recognizes this unambiguous structured marker (never plain-text `@word`
 * or email addresses like `alice@gmail.com`) per FR-4 and AC-3.
 */

export interface PluginRefInput {
  readonly pluginId: string
  readonly displayName: string
}

export interface ParsedPluginRef {
  readonly pluginId: string
  readonly displayName: string
  readonly label: string
  readonly clipboardText: string
  readonly raw: string
}

export interface PluginRefMatch {
  readonly start: number
  readonly end: number
  readonly data: ParsedPluginRef
}

/**
 * Valid pluginId token: non-empty, no whitespace, brackets, pipes, or control chars.
 */
const VALID_PLUGIN_ID_RE = /^[^\s[\]|\\\u0000-\u001f]+$/u

/**
 * Matches `[dsh-plugin:<pluginId> | <displayName>]` or `[dsh-plugin:<pluginId>]` on a single line.
 */
const PLUGIN_REF_RE = /\[dsh-plugin:([^\s[\]|\\\u0000-\u001f]+)(?:[ \t]*\|[ \t]*([^[\]\r\n|]+?))?[ \t]*\]/gu

function cleanDisplayName(value: string | undefined, fallback: string, maxLen = 80): string {
  const raw = (value ?? '').trim() || fallback
  const cleaned = raw
    .replace(/[\r\n\t\u0000-\u001f]+/g, ' ')
    .replace(/[[\]|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return fallback
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(1, maxLen - 1))}…`
}

export function cleanPluginId(pluginId: string): string {
  const trimmed = pluginId.trim()
  if (!trimmed || !VALID_PLUGIN_ID_RE.test(trimmed)) {
    throw new Error(`Invalid pluginId for reference marker: "${pluginId}"`)
  }
  return trimmed
}

export function formatPluginRef(input: PluginRefInput): {
  readonly marker: string
  readonly label: string
  readonly clipboardText: string
} {
  const pluginId = cleanPluginId(input.pluginId)
  const displayName = cleanDisplayName(input.displayName, pluginId)
  return {
    marker: `[dsh-plugin:${pluginId} | ${displayName}]`,
    label: displayName,
    clipboardText: `@${displayName}`,
  }
}

export function parsePluginRefTag(raw: string): ParsedPluginRef | undefined {
  if (!raw.startsWith('[dsh-plugin:') || !raw.endsWith(']')) return undefined
  if (/[\r\n]/.test(raw)) return undefined
  const inner = raw.slice('[dsh-plugin:'.length, -1)
  const pipeIdx = inner.indexOf('|')
  let pluginId: string
  let displayNameRaw: string

  if (pipeIdx === -1) {
    pluginId = inner.trim()
    displayNameRaw = pluginId
  } else {
    // Reject extra pipes to avoid malformed / spoofed tags
    if (inner.indexOf('|', pipeIdx + 1) !== -1) return undefined
    pluginId = inner.slice(0, pipeIdx).trim()
    displayNameRaw = inner.slice(pipeIdx + 1).trim()
  }

  if (!pluginId || !VALID_PLUGIN_ID_RE.test(pluginId)) return undefined
  if (/[\r\n[\]]/.test(displayNameRaw)) return undefined

  const displayName = cleanDisplayName(displayNameRaw, pluginId)
  return {
    pluginId,
    displayName,
    label: displayName,
    clipboardText: `@${displayName}`,
    raw,
  }
}

export function formatPluginRefClipboardText(ref: string): string {
  const parsed = parsePluginRefTag(ref)
  return parsed ? parsed.clipboardText : ref
}

export function findNextPluginRef(text: string, from = 0): PluginRefMatch | undefined {
  if (!text || from >= text.length) return undefined
  PLUGIN_REF_RE.lastIndex = Math.max(0, from)
  for (let m = PLUGIN_REF_RE.exec(text); m !== null; m = PLUGIN_REF_RE.exec(text)) {
    const parsed = parsePluginRefTag(m[0])
    if (parsed) {
      return {
        start: m.index,
        end: m.index + m[0].length,
        data: parsed,
      }
    }
  }
  return undefined
}

export function findAllPluginRefs(text: string): ParsedPluginRef[] {
  const results: ParsedPluginRef[] = []
  let cursor = 0
  while (cursor < text.length) {
    const match = findNextPluginRef(text, cursor)
    if (!match) break
    results.push(match.data)
    cursor = match.end
  }
  return results
}
