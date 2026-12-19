/** Model-facing text for one successful OCR result. */

/**
 * Render the canonical result as bounded, page-oriented prose.
 * @param {object} value - canonical OCR result.
 * @returns {string} model content.
 */
export function renderOcrResult(value) {
  const shown = value.pages.length === value.pageCount
    ? `${value.pageCount} page(s)`
    : `${value.pages.length} of ${value.pageCount} page(s)`
  const lines = [
    `DeepSeek OCR: ${value.name} - ${shown}, ${value.bytes} bytes, purpose ${value.purpose}, format ${value.format}.`,
    `Endpoint: ${value.endpoint}. Tokens: ${value.usage.inputTokens} in / ${value.usage.outputTokens} out.`,
  ]
  for (const page of value.pages) {
    lines.push('')
    lines.push(`--- page ${page.index + 1} ---`)
    lines.push(page.text.length === 0 ? '(no text recognized on this page)' : page.text)
  }
  if (value.incompletePages.length > 0) {
    lines.push('')
    lines.push(`Warning: page(s) ${value.incompletePages.join(', ')} reached the output limit (finish_reason "length"); their text is incomplete.`)
  }
  return lines.join('\n')
}
