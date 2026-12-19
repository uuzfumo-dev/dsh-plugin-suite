/**
 * Theme-aware scoped styles for `dsh-tool-manager` Settings UI and sent-message chips.
 */

const STYLE_ELEMENT_ID = 'dsh-tool-manager-styles'

const CSS = `
.dsh-tm-settings {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--dsw-alias-label-primary, #1f2328);
  font-size: 13px;
  line-height: 1.5;
}

.dsh-tm-settings h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, #1f2328);
}

.dsh-tm-settings p {
  margin: 0;
  color: var(--dsw-alias-label-secondary, #656d76);
}

.dsh-tm-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dsh-tm-row.between {
  justify-content: space-between;
}

.dsh-tm-card {
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.04));
  border-radius: 10px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dsh-tm-card.managed {
  border-color: var(--dsw-alias-state-business-primary, #3b6ef6);
}

.dsh-tm-policy {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}

.dsh-tm-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
  flex-shrink: 0;
}

.dsh-tm-switch input[type="checkbox"] {
  width: 16px;
  height: 16px;
  accent-color: var(--dsw-alias-state-business-primary, #3b6ef6);
  cursor: pointer;
}

.dsh-tm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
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

.dsh-tm-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
}

.dsh-tm-btn:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}

.dsh-tm-btn.primary {
  background: var(--dsw-alias-button-primary-fill, #3b6ef6);
  border-color: var(--dsw-alias-button-primary-fill, #3b6ef6);
  color: var(--dsw-alias-label-primary-foreground, #ffffff);
}

.dsh-tm-btn.primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill, #3b6ef6));
  border-color: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill, #3b6ef6));
}

.dsh-tm-btn.sm {
  padding: 3px 9px;
  font-size: 12px;
}

.dsh-tm-btn.active-tab {
  background: var(--dsw-alias-button-primary-fill, #3b6ef6);
  border-color: var(--dsw-alias-button-primary-fill, #3b6ef6);
  color: var(--dsw-alias-label-primary-foreground, #ffffff);
}

.dsh-tm-btn.active-tab:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill, #3b6ef6));
  border-color: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill, #3b6ef6));
}

.dsh-tm-input,
.dsh-tm-textarea {
  width: 100%;
  box-sizing: border-box;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28));
  background: var(--dsw-alias-bg-base, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  padding: 6px 10px;
  font-size: 12.5px;
  font-family: inherit;
}

.dsh-tm-textarea {
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.dsh-tm-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.08));
  color: var(--dsw-alias-label-secondary, #656d76);
}

.dsh-tm-badge.brand {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3b6ef6) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3b6ef6) 12%, transparent);
  color: var(--dsw-alias-state-business-primary, #3b6ef6);
}

.dsh-tm-badge.success {
  border-color: rgba(24, 128, 56, 0.32);
  background: rgba(24, 128, 56, 0.11);
  color: var(--dsw-alias-state-success-primary, #188038);
}

.dsh-tm-badge.warn {
  border-color: rgba(217, 119, 6, 0.34);
  background: rgba(217, 119, 6, 0.12);
  color: var(--dsw-alias-state-warn-primary, #b45309);
}

.dsh-tm-badge.danger {
  border-color: rgba(217, 48, 37, 0.34);
  background: rgba(217, 48, 37, 0.11);
  color: var(--dsw-alias-state-error-primary, #d93025);
}

.dsh-tm-plugin-icon {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  object-fit: contain;
  flex-shrink: 0;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.08));
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dsh-tm-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, #656d76);
}

.dsh-tm-tools-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06));
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.16));
}

.dsh-tm-tool-item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.dsh-tm-tool-name {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
}

.dsh-tm-tool-summary {
  color: var(--dsw-alias-label-secondary, #656d76);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-tm-subform {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06));
  border: 1px dashed var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3));
}

.dsh-tm-notice {
  padding: 8px 11px;
  border-radius: 8px;
  font-size: 12.5px;
}

.dsh-tm-notice.ok {
  background: rgba(24, 128, 56, 0.1);
  color: var(--dsw-alias-state-success-primary, #188038);
}

.dsh-tm-notice.err {
  background: rgba(217, 48, 37, 0.1);
  color: var(--dsw-alias-state-error-primary, #d93025);
}

.dsh-tm-notice.info {
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.06));
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  color: var(--dsw-alias-label-secondary, #656d76);
}

.dsh-tm-msg-chip {
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
  margin: 0 2px;
}

.dsh-tm-msg-chip-content {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
`

export function mountToolManagerStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  let el = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ELEMENT_ID
    el.textContent = CSS
    document.head.appendChild(el)
  }
  return () => {
    const existing = document.getElementById(STYLE_ELEMENT_ID)
    if (existing) existing.remove()
  }
}
