/**
 * Structured reference codec for citing an experiment revision field in DSH chat.
 *
 * Format: `[dsh-exp:EXP-001@v2:groupsAndSamples.seeds | 种子列表: [11, 22, 33]]`
 * Clipboard/fallback text stays fully human-readable even outside DSH.
 */

export interface ExperimentFieldRefInput {
  readonly experimentId: string
  readonly version: number
  readonly fieldPath: string
  readonly fieldLabel: string
  readonly valuePreview: string
}

export interface ParsedExperimentFieldRef {
  readonly raw: string
  readonly experimentId: string
  readonly version: number
  readonly fieldPath: string
  readonly summary: string
  readonly start: number
  readonly end: number
}

const EXP_REF_PATTERN = /\[dsh-exp:([A-Za-z0-9_-]+)@v(\d+)(?::([A-Za-z0-9_.\[\]-]+))?(?:\s*\|\s*([^\]]*))?\]/g

function sanitizeInline(text: string, maxLen = 90): string {
  const clean = text.replace(/[\r\n\t]+/g, ' ').replace(/\]/g, ')').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

export function formatValuePreview(value: unknown): string {
  if (value === null || value === undefined) return '（未填写）'
  if (typeof value === 'string') return sanitizeInline(value, 72)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return sanitizeInline(JSON.stringify(value), 72)
  } catch {
    return String(value)
  }
}

export function formatExperimentFieldRef(input: ExperimentFieldRefInput): {
  readonly label: string
  readonly modelText: string
  readonly copyableText: string
} {
  const safePath = input.fieldPath.replace(/[^A-Za-z0-9_.\[\]-]/g, '')
  const safeLabel = sanitizeInline(input.fieldLabel, 40)
  const safeVal = sanitizeInline(input.valuePreview, 70)
  const summary = safeVal ? `${safeLabel}: ${safeVal}` : safeLabel
  const modelText = `[dsh-exp:${input.experimentId}@v${input.version}:${safePath} | ${summary}]`
  const label = `${input.experimentId} v${input.version} · ${safeLabel}`
  const copyableText = `引用实验字段 ${modelText}`
  return { label, modelText, copyableText }
}

export function parseExperimentFieldRefs(text: string): ParsedExperimentFieldRef[] {
  const out: ParsedExperimentFieldRef[] = []
  EXP_REF_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = EXP_REF_PATTERN.exec(text)) !== null) {
    const version = Number.parseInt(match[2] ?? '1', 10)
    if (!Number.isFinite(version) || version < 1) continue
    out.push({
      raw: match[0],
      experimentId: match[1] ?? '',
      version,
      fieldPath: match[3] ?? '',
      summary: (match[4] ?? '').trim(),
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return out
}

export function findNextExperimentFieldRef(text: string): ParsedExperimentFieldRef | undefined {
  EXP_REF_PATTERN.lastIndex = 0
  const match = EXP_REF_PATTERN.exec(text)
  if (!match) return undefined
  const version = Number.parseInt(match[2] ?? '1', 10)
  if (!Number.isFinite(version) || version < 1) return undefined
  return {
    raw: match[0],
    experimentId: match[1] ?? '',
    version,
    fieldPath: match[3] ?? '',
    summary: (match[4] ?? '').trim(),
    start: match.index,
    end: match.index + match[0].length,
  }
}
