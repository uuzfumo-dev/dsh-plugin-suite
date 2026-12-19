/**
 * Scoped stylesheet mirroring DSH's AssistantMarkdown, ReasoningRow, and
 * MarkdownText vertical rhythm using DSH's own `--dsw-*` / `--dsh-*` tokens.
 */
export const PLUGIN_STYLES = `
/* Streaming Markdown segments wrapper: reproduces native MarkdownText block rhythm */
.dsh-sl-stream {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.dsh-sl-stream[data-variant="compact"] {
  gap: 4px;
}

.dsh-sl-seg {
  min-width: 0;
}

/* Native body Markdown gives h1-h3 32px top margin (16px gap + 16px extra) */
.dsh-sl-stream[data-variant="body"] > .dsh-sl-seg + .dsh-sl-seg:has(> div > :is(h1, h2, h3):first-child) {
  margin-top: 16px;
}

.dsh-sl-stream[data-variant="compact"] > .dsh-sl-seg + .dsh-sl-seg:has(> div > :is(h1, h2, h3, h4, h5, h6):first-child) {
  margin-top: 4px;
}

/* AssistantMarkdown layout parity */
.dsh-sl-root {
  display: flex;
  flex-direction: column;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-primary);
}

.dsh-sl-body {
  --dsh-assistant-block-gap: 16px;
  display: flex;
  flex-direction: column;
  gap: var(--dsh-assistant-block-gap);
}

[data-chat-group-part="reasoning"] .dsh-sl-body {
  --dsh-assistant-block-gap: 4px;
}

.dsh-sl-body > :where(:not(.dsh-sl-reasoning)) .md-table-wide {
  overflow-x: auto;
  padding-bottom: 0;
}

.dsh-sl-body > :where(:not(.dsh-sl-reasoning)) .md-table-wide > table {
  width: auto;
  max-width: none;
}

.dsh-sl-body > :where(:not(.dsh-sl-reasoning)) .md-table-wide > table th:last-child {
  padding-right: 0;
}

.dsh-sl-body > [data-turn-process-inline][hidden],
.dsh-sl-body > .dsh-sl-reasoning:empty {
  margin-bottom: calc(-1 * var(--dsh-assistant-block-gap));
}

.dsh-sl-stopped {
  align-self: flex-start;
  padding: 0 6px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 18px;
}

/* ReasoningRow layout parity */
.dsh-sl-think-root {
  display: flex;
  flex-direction: column;
}

.dsh-sl-think-root:not([data-expanded]) {
  contain: size layout;
  height: calc(24px + var(--dsh-content-font-delta, 0px));
}

.dsh-sl-think-row {
  overflow: hidden;
}

.dsh-sl-think-root[data-expanded] [data-open] [data-disclosure-header] {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--dsw-alias-bg-base);
}

.dsh-sl-think-leading {
  flex-shrink: 0;
}

.dsh-sl-think-title {
  font-weight: 400;
}

.dsh-sl-think-sep {
  flex: none;
  width: 2px;
  height: 2px;
  margin: 0 8px;
  border-radius: 1px;
  background: var(--dsw-alias-label-caption);
}

.dsh-sl-think-summary {
  min-width: 0;
  overflow: hidden;
  flex: 1 1 auto;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  white-space: nowrap;
}

.dsh-sl-think-summary-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dsh-sl-think-summary[data-streaming] {
  mask-image: linear-gradient(to right, black calc(100% - 48px), transparent);
}

.dsh-sl-think-summary[data-streaming] .dsh-sl-think-summary-text {
  overflow: visible;
  text-overflow: clip;
}

.dsh-sl-think-root:not([data-preview]) .dsh-sl-think-sep,
.dsh-sl-think-root:not([data-preview]) .dsh-sl-think-summary {
  display: none;
}

.dsh-sl-think-body {
  padding: 4px 0 4px calc(22px + var(--dsh-content-font-delta, 0px));
  min-width: 0;
}

.dsh-sl-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
`

const STYLE_ATTR = 'data-dsh-streaming-latex'

export function mountPluginStyles(): () => void {
  if (typeof document === 'undefined' || !document.head) return () => {}
  let el = document.head.querySelector(`style[${STYLE_ATTR}]`) as HTMLStyleElement | null
  if (el !== null) {
    el.textContent = PLUGIN_STYLES
    return () => { el?.remove() }
  }
  el = document.createElement('style')
  el.setAttribute(STYLE_ATTR, '')
  el.textContent = PLUGIN_STYLES
  document.head.appendChild(el)
  return () => { el?.remove() }
}
