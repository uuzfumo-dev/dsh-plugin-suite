/**
 * Pure transformations for OCR arguments and responses.
 *
 * Layout markers are part of the documented output, not noise: pages
 * recognized one by one keep `<|ref|>`/`<|box|>` markers and normalized
 * coordinates. `format: "text"` removes only those known markers for
 * readability; `format: "markup"` returns the service output untouched.
 */

/** Recognition purposes accepted by the official OCR API. */
export const PURPOSES = Object.freeze(['text_recognition', 'rich_layout_recognition'])

/** Model-facing output formats. */
export const FORMATS = Object.freeze(['text', 'markup'])

const BOX_MARKER = /<[｜|]box[｜|]>\s*\[\[[^\]]*\]\]\s*<[｜|]\/box[｜|]>/gu
const REF_MARKER = /<[｜|]\/?ref[｜|]>/gu

/**
 * Remove the documented layout markers while keeping the recognized text.
 * Both the full-width bar (`｜`, as printed in the guide) and ASCII `|` are
 * accepted, because gateways have been observed to normalize one to the other.
 * @param {string} text - raw page text.
 * @returns {string} readable text.
 */
export function stripLayoutMarkers(text) {
  return String(text)
    .replace(BOX_MARKER, '')
    .replace(REF_MARKER, '')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * Parse a 1-based page selection such as `1-3,7`.
 * @param {unknown} raw - the model-provided `pages` argument.
 * @returns {{ ok: true, pages: Set<number> | null } | { ok: false, reason: string }} parsed selection,
 *   where `null` means every page.
 */
export function parsePageSelection(raw) {
  if (raw === undefined || raw === null) return { ok: true, pages: null }
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, reason: 'pages must be a non-empty selection such as "1-3,7"' }
  }
  const pages = new Set()
  for (const item of raw.split(/[,，]/u)) {
    const part = item.trim()
    if (part === '') return { ok: false, reason: `pages contains an empty item: ${JSON.stringify(raw)}` }
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/u.exec(part)
    if (match === null) return { ok: false, reason: `page item "${part}" must be a page number or a range such as "2-5"` }
    const start = Number(match[1])
    const end = match[2] === undefined ? start : Number(match[2])
    if (start < 1 || end < 1 || start > 1000 || end > 1000) {
      return { ok: false, reason: 'page numbers must be between 1 and 1000' }
    }
    if (end < start) return { ok: false, reason: `page range "${part}" ends before it starts` }
    for (let page = start; page <= end; page += 1) pages.add(page)
  }
  return { ok: true, pages }
}

/**
 * Keep only selected pages, rejecting a selection the document cannot satisfy.
 * @param {Array<{ index: number }>} pages - 0-based pages from the service.
 * @param {Set<number> | null} selected - 1-based selection, or null for all.
 * @returns {{ ok: true, pages: Array<object> } | { ok: false, reason: string }} filtered pages.
 */
export function filterPages(pages, selected) {
  if (selected === null) return { ok: true, pages }
  const available = new Set(pages.map(page => page.index + 1))
  const missing = [...selected].filter(page => !available.has(page)).sort((left, right) => left - right)
  if (missing.length > 0) {
    const shown = missing.slice(0, 10).join(', ')
    return {
      ok: false,
      reason: `page(s) ${shown}${missing.length > 10 ? '…' : ''} do not exist; the document has ${pages.length} page(s)`,
    }
  }
  return { ok: true, pages: pages.filter(page => selected.has(page.index + 1)) }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateUsage(value) {
  if (!isRecord(value)) return { ok: false, reason: 'usage is not an object' }
  for (const key of ['input_tokens', 'output_tokens', 'total_tokens']) {
    if (!Number.isInteger(value[key]) || value[key] < 0) {
      return { ok: false, reason: `usage.${key} is not a non-negative integer` }
    }
  }
  return {
    ok: true,
    value: {
      inputTokens: value.input_tokens,
      outputTokens: value.output_tokens,
      totalTokens: value.total_tokens,
    },
  }
}

/**
 * Validate the documented `ocr.result` object and normalize it to camelCase.
 * @param {unknown} json - parsed response body.
 * @returns {{ ok: true, value: object } | { ok: false, reason: string }} normalized result or a precise shape error.
 */
export function validateOcrResult(json) {
  if (!isRecord(json)) return { ok: false, reason: 'the response body is not a JSON object' }
  if (json.object !== 'ocr.result') {
    return { ok: false, reason: `object is ${JSON.stringify(json.object)}, expected "ocr.result"` }
  }
  if (typeof json.id !== 'string' || json.id.length === 0) return { ok: false, reason: 'id is not a non-empty string' }
  if (!Number.isInteger(json.created)) return { ok: false, reason: 'created is not an integer' }
  if (!PURPOSES.includes(json.purpose)) {
    return { ok: false, reason: `purpose is ${JSON.stringify(json.purpose)}, expected one of ${PURPOSES.join(', ')}` }
  }
  if (!Number.isInteger(json.page_count) || json.page_count < 0) {
    return { ok: false, reason: 'page_count is not a non-negative integer' }
  }
  if (!Array.isArray(json.pages)) return { ok: false, reason: 'pages is not an array' }
  if (json.page_count !== json.pages.length) {
    return { ok: false, reason: `page_count is ${json.page_count} but pages has ${json.pages.length} entries` }
  }
  const pages = []
  for (let index = 0; index < json.pages.length; index += 1) {
    const page = json.pages[index]
    if (!isRecord(page)) return { ok: false, reason: `pages[${index}] is not an object` }
    if (page.index !== index) {
      return { ok: false, reason: `pages[${index}].index is ${JSON.stringify(page.index)}; pages must be sequential from 0` }
    }
    if (typeof page.text !== 'string') return { ok: false, reason: `pages[${index}].text is not a string` }
    if (page.finish_reason !== 'stop' && page.finish_reason !== 'length') {
      return { ok: false, reason: `pages[${index}].finish_reason is ${JSON.stringify(page.finish_reason)}` }
    }
    pages.push({ index, text: page.text, finishReason: page.finish_reason })
  }
  const usage = validateUsage(json.usage)
  if (!usage.ok) return { ok: false, reason: usage.reason }
  return {
    ok: true,
    value: {
      id: json.id,
      purpose: json.purpose,
      pageCount: json.page_count,
      pages,
      usage: usage.value,
    },
  }
}
