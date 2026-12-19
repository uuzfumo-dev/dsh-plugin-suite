/**
 * Theme-aware scoped styles for `dsh-experiment-workbench`.
 * Uses DSH `--dsw-alias-*` tokens with clean fallbacks for both Light and Dark themes.
 */

const STYLE_ELEMENT_ID = 'dsh-experiment-workbench-styles'

const CSS = `
.dsh-exp-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary, #1f2328);
  background: var(--dsw-alias-bg-base, #ffffff);
  font-size: 13px;
  line-height: 1.55;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.dsh-exp-root *,
.dsh-exp-root *::before,
.dsh-exp-root *::after {
  box-sizing: border-box;
}

.dsh-exp-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  max-width: 100%;
  min-width: 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.04));
  flex-shrink: 0;
  flex-wrap: wrap;
}

.dsh-exp-sidebar .dsh-exp-topbar {
  padding: 8px 12px;
}

.dsh-exp-topbar-left, .dsh-exp-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-title {
  font-size: 15px;
  font-weight: 600;
  margin: 0;
  color: var(--dsw-alias-label-primary, #1f2328);
}

.dsh-exp-muted {
  color: var(--dsw-alias-label-secondary, #656d76);
}

.dsh-exp-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  max-width: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dsh-exp-sidebar .dsh-exp-body {
  padding: 12px;
  gap: 10px;
}

.dsh-exp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28));
  background: var(--dsw-alias-bg-base, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
}

.dsh-exp-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
}

.dsh-exp-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.dsh-exp-btn-primary {
  background: var(--dsw-alias-state-business-primary, #2563eb);
  border-color: var(--dsw-alias-state-business-primary, #2563eb);
  color: #ffffff;
}

.dsh-exp-btn-primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--dsw-alias-state-business-primary, #2563eb);
}

.dsh-exp-btn-danger {
  border-color: #dc2626;
  color: #dc2626;
}

.dsh-exp-btn-danger:hover:not(:disabled) {
  background: rgba(220, 38, 38, 0.08);
}

.dsh-exp-btn-sm {
  padding: 3px 8px;
  font-size: 11.5px;
}

.dsh-exp-btn-xs {
  padding: 2px 6px;
  font-size: 11px;
  border-radius: 5px;
}

.dsh-exp-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
  max-width: 100%;
  flex-wrap: wrap;
}

.dsh-exp-tab {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #656d76);
  padding: 4px 11px;
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
}

.dsh-exp-tab.active {
  background: var(--dsw-alias-bg-base, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.dsh-exp-card {
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.03));
  border-radius: 10px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-sidebar .dsh-exp-card {
  padding: 11px 12px;
}

.dsh-exp-card > * {
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-card-warn {
  border-color: #d97706;
  background: rgba(217, 119, 6, 0.07);
}

.dsh-exp-card-danger {
  border-color: #dc2626;
  background: rgba(220, 38, 38, 0.07);
}

.dsh-exp-card-success {
  border-color: #16a34a;
  background: rgba(22, 163, 74, 0.07);
}

.dsh-exp-card-info {
  border-color: var(--dsw-alias-state-business-primary, #2563eb);
  background: rgba(37, 99, 235, 0.06);
}

.dsh-exp-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.25));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
}

.dsh-exp-badge-info { color: #2563eb; border-color: rgba(37, 99, 235, 0.35); background: rgba(37, 99, 235, 0.1); }
.dsh-exp-badge-warn { color: #b45309; border-color: rgba(217, 119, 6, 0.4); background: rgba(217, 119, 6, 0.12); }
.dsh-exp-badge-danger { color: #dc2626; border-color: rgba(220, 38, 38, 0.4); background: rgba(220, 38, 38, 0.12); }
.dsh-exp-badge-success { color: #15803d; border-color: rgba(22, 163, 74, 0.4); background: rgba(22, 163, 74, 0.12); }

.dsh-exp-body.dsh-exp-review-scroll { display: block; scroll-padding-block: 16px; }
.dsh-exp-proposal {
  max-width: 980px;
  margin: 0 auto;
  container: proposal / inline-size;
  padding-bottom: 32px;
}
.dsh-exp-proposal > .dsh-exp-card { margin-top: 12px; }
.dsh-exp-version, .dsh-exp-progress {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  max-width: 100%;
  gap: 6px 10px;
}
.dsh-exp-version > * { max-width: 100%; }
.dsh-exp-document { line-height: 1.75; font-size: 14px; }
.dsh-exp-document section { margin-top: 30px; }
.dsh-exp-document section:first-child { margin-top: 20px; }
.dsh-exp-document h2, .dsh-exp-document h3 {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 650;
  color: var(--dsw-alias-label-primary);
}
.dsh-exp-document h2 { padding-bottom: 7px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.dsh-exp-document h3 { margin-top: 18px; font-size: 15px; }
.dsh-exp-document h2 span, .dsh-exp-document h3 span {
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-brand-primary);
}
.dsh-exp-document ol, .dsh-exp-document ul { padding-left: 1.4em; margin: 0; }
.dsh-exp-document li + li { margin-top: 5px; }
.dsh-exp-document li::marker { color: var(--dsw-alias-brand-primary); }
.dsh-exp-document .dsh-exp-accordion summary { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; }
.dsh-exp-document .dsh-exp-accordion summary:hover { color: var(--dsw-alias-brand-primary); }
.dsh-exp-questions { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.dsh-exp-paragraph {
  display: grid;
  grid-template-columns: 9em minmax(0, 1fr) auto;
  align-items: start;
  column-gap: 12px;
  min-width: 0;
  padding-block: 9px;
}
.dsh-exp-paragraph + .dsh-exp-paragraph:not(.dsh-exp-question) { border-top: 1px solid var(--dsw-alias-border-l1); }
.dsh-exp-field-label { color: var(--dsw-alias-label-secondary); font-size: 13px; font-weight: 550; }
.dsh-exp-field-body { min-width: 0; }
.dsh-exp-prose { white-space: pre-line; }
.dsh-exp-annotations { grid-column: 1 / -1; min-width: 0; }
.dsh-exp-annotations:not(:empty) { margin-top: 8px; }
.dsh-exp-question, .dsh-exp-block { grid-template-columns: minmax(0,1fr) auto; }
.dsh-exp-question .dsh-exp-field-body, .dsh-exp-block .dsh-exp-field-body {
  grid-row: 2;
  grid-column: 1 / -1;
  margin-top: 7px;
}
.dsh-exp-question .dsh-exp-field-body { font-size: 16px; font-weight: 550; }
.dsh-exp-scope, .dsh-exp-prior {
  padding: 8px 12px;
  border-inline-start: 3px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 13px;
}
.dsh-exp-scope .dsh-exp-version { margin-top: 6px; }
.dsh-exp-field-actions { display: flex; flex-wrap: wrap; gap: 2px; }
.dsh-exp-field-actions .dsh-exp-btn, .dsh-exp-link {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-brand-primary);
  background: transparent;
  border: 0;
  cursor: pointer;
  padding: 3px 4px;
}
.dsh-exp-link:hover { text-decoration: underline; }
@media (hover:hover) and (pointer:fine) {
  .dsh-exp-paragraph:not(:hover,:focus-within,.dsh-exp-highlight) .dsh-exp-field-actions { opacity: 0; }
}
.dsh-exp-highlight { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; border-radius: 4px; }
.dsh-exp-document .dsh-exp-runs { min-width: 550px; }
.dsh-exp-document .dsh-exp-groups { min-width: 400px; }
.dsh-exp-document .dsh-exp-budget-table { min-width: 400px; }
.dsh-exp-document .dsh-exp-budget-table th, .dsh-exp-document .dsh-exp-groups th { white-space: nowrap; }
.dsh-exp-document .dsh-exp-budget-table th[scope=row] { background: transparent; }
.dsh-exp-level-estimated, .dsh-exp-review-warning { color: var(--dsw-alias-state-warn-primary); }
.dsh-exp-level-monitored { color: var(--dsw-alias-brand-primary); }
.dsh-exp-level-enforced { color: var(--dsw-alias-state-success-primary); }
.dsh-exp-consent { padding-block: 10px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dsh-exp-consent label { display: flex; align-items: baseline; gap: 9px; }
.dsh-exp-consent label:has(input:not(:disabled)) { cursor: pointer; }
.dsh-exp-consent input { width: 15px; height: 15px; margin: 0; flex-shrink: 0; align-self: center; accent-color: var(--dsw-alias-brand-primary); }
.dsh-exp-consent details { padding-inline-start: 24px; font-size: 13px; }
.dsh-exp-consent-risk { padding-inline-start: 24px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-exp-document [data-authorizations] > .dsh-exp-muted, .dsh-exp-document p { font-size: 12px; }
.dsh-exp-footer-bar.dsh-exp-review-footer { max-height: 36%; overflow-y: auto; gap: 6px 12px; font-size: 12px; }
.dsh-exp-review-footer .dsh-exp-link { padding: 0; }
@container proposal (max-width: 740px) {
  .dsh-exp-document { font-size: 13px; }
  .dsh-exp-document .dsh-exp-paragraph { grid-template-columns: minmax(0,1fr) auto; }
  .dsh-exp-document .dsh-exp-field-body { grid-row: 2; grid-column: 1 / -1; margin-top: 4px; }
  .dsh-exp-questions { grid-template-columns: minmax(0,1fr); gap: 0; }
  .dsh-exp-question .dsh-exp-field-body { font-size: 15px; }
  .dsh-exp-document section { margin-top: 22px; }
  .dsh-exp-document h2 { font-size: 16px; }
}
@container proposal (max-width: 440px) {
  .dsh-exp-document .dsh-exp-paragraph { display: flex; flex-direction: column; align-items: stretch; }
  .dsh-exp-document .dsh-exp-field-actions { opacity: 1 !important; margin-top: 4px; }
  .dsh-exp-document .dsh-exp-field-actions button { padding: 4px 8px 4px 0; }
  .dsh-exp-document .dsh-exp-consent details, .dsh-exp-consent-risk { padding-inline-start: 0; }
}

.dsh-exp-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-grid-3 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-grid-2 > *,
.dsh-exp-grid-3 > * {
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-table-wrap {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}

.dsh-exp-table {
  width: 100%;
  max-width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.dsh-exp-table th,
.dsh-exp-table td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.dsh-exp-table th {
  font-weight: 600;
  color: var(--dsw-alias-label-secondary, #57606a);
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06));
}

.dsh-exp-compact-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-compact-item {
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
  border-radius: 8px;
  background: var(--dsw-alias-bg-base, rgba(128, 128, 128, 0.03));
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
  font-size: 12px;
}

.dsh-exp-compact-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.dsh-exp-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.dsh-exp-clickable-num {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px dashed rgba(37, 99, 235, 0.5);
  background: rgba(37, 99, 235, 0.08);
  color: var(--dsw-alias-state-business-primary, #2563eb);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.dsh-exp-clickable-num:hover {
  background: rgba(37, 99, 235, 0.16);
}

.dsh-exp-footer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 16px;
  max-width: 100%;
  min-width: 0;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.05));
  flex-shrink: 0;
  flex-wrap: wrap;
}

.dsh-exp-sidebar .dsh-exp-footer-bar {
  padding: 10px 12px;
}

.dsh-exp-input,
.dsh-exp-textarea,
.dsh-exp-select {
  padding: 6px 9px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3));
  background: var(--dsw-alias-bg-base, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  font-size: 12.5px;
  font-family: inherit;
  max-width: 100%;
  min-width: 0;
}

.dsh-exp-textarea {
  width: 100%;
  min-height: 68px;
  resize: vertical;
  box-sizing: border-box;
}

.dsh-exp-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
  padding: 2px 5px;
  border-radius: 4px;
  max-width: 100%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.dsh-exp-pre {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.09));
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  border-radius: 7px;
  padding: 10px;
  max-width: 100%;
  overflow-x: auto;
  max-height: 260px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  margin: 0;
}

.dsh-exp-list-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.03));
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}

.dsh-exp-list-row:hover {
  border-color: var(--dsw-alias-state-business-primary, #2563eb);
  background: rgba(37, 99, 235, 0.04);
}

.dsh-exp-list-row.attention {
  border-left: 3px solid #d97706;
}

.dsh-exp-chat-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.26));
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.05));
  margin: 4px 0;
  flex-wrap: wrap;
}

.dsh-exp-accordion {
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-accordion > div {
  min-width: 0;
  max-width: 100%;
}

.dsh-exp-accordion summary {
  cursor: pointer;
  font-weight: 600;
  padding: 4px 0;
  user-select: none;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.dsh-exp-diff-old {
  color: #b91c1c;
  text-decoration: line-through;
  background: rgba(220, 38, 38, 0.08);
  padding: 1px 4px;
  border-radius: 4px;
}

.dsh-exp-diff-new {
  color: #15803d;
  background: rgba(22, 163, 74, 0.1);
  padding: 1px 4px;
  border-radius: 4px;
}

.dsh-exp-thread {
  border-left: 3px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35));
  padding: 6px 10px;
  margin-top: 6px;
  background: var(--dsw-alias-bg-base, rgba(128, 128, 128, 0.03));
  border-radius: 0 6px 6px 0;
  font-size: 12px;
}

.dsh-exp-thread.blocking {
  border-left-color: #dc2626;
  background: rgba(220, 38, 38, 0.05);
}

.dsh-exp-thread.resolved {
  border-left-color: #16a34a;
  opacity: 0.85;
}

.dsh-exp-modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.42);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
  padding: 18px;
}

.dsh-exp-modal {
  width: min(760px, 95vw);
  max-height: 88vh;
  overflow-y: auto;
  background: var(--dsw-alias-bg-base, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.25));
  border-radius: 12px;
  padding: 16px 18px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.26);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
`

export function mountWorkbenchStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  let el = document.getElementById(STYLE_ELEMENT_ID)
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ELEMENT_ID
    document.head.appendChild(el)
  }
  el.textContent = CSS
  return () => {
    const existing = document.getElementById(STYLE_ELEMENT_ID)
    existing?.remove()
  }
}
