/**
 * Scoped theme-aware CSS for `dsh-gmail` right-sidebar tab and settings page.
 */

const STYLE_ELEMENT_ID = 'dsh-gmail-styles'

const CSS_TEXT = `
.dsh-gmail-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #1f2328);
  font-size: 13px;
  line-height: 1.45;
  position: relative;
}
.dsh-gmail-root *, .dsh-gmail-settings * {
  box-sizing: border-box;
}
.dsh-gmail-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 28px;
  padding: 3px 9px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.12s, background 0.12s;
}
.dsh-gmail-btn:hover:not(:disabled) {
  border-color: var(--dsw-alias-brand-primary, #4d6bfe);
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
}
.dsh-gmail-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.dsh-gmail-btn.primary {
  background: var(--dsw-alias-label-primary, #1f2328);
  border-color: var(--dsw-alias-label-primary, #1f2328);
  color: var(--dsw-alias-bg-base, #ffffff);
  font-weight: 500;
}
.dsh-gmail-btn.primary:hover:not(:disabled) {
  opacity: 0.88;
  background: var(--dsw-alias-label-primary, #1f2328);
  border-color: var(--dsw-alias-label-primary, #1f2328);
  color: var(--dsw-alias-bg-base, #ffffff);
}
.dsh-gmail-btn.danger {
  color: var(--dsw-alias-state-error-primary, #d93025);
}
.dsh-gmail-btn.sm {
  min-height: 24px;
  padding: 2px 7px;
  font-size: 11.5px;
}
.dsh-gmail-btn.icon-only {
  padding: 3px 6px;
  min-width: 26px;
}
.dsh-gmail-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.18));
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.dsh-gmail-select, .dsh-gmail-input, .dsh-gmail-textarea {
  font: inherit;
  font-size: 12.5px;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, transparent);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  border-radius: 7px;
  padding: 4px 8px;
  min-height: 28px;
  min-width: 0;
}
.dsh-gmail-select:focus, .dsh-gmail-input:focus, .dsh-gmail-textarea:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary, #4d6bfe);
}
.dsh-gmail-select option {
  background: var(--dsw-alias-bg-base, #1f2328);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsh-gmail-account-select {
  flex: 1 1 150px;
  max-width: 240px;
  text-overflow: ellipsis;
}
.dsh-gmail-perm-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid transparent;
  white-space: nowrap;
}
.dsh-gmail-perm-badge.full {
  background: rgba(24, 128, 56, 0.12);
  color: var(--dsw-alias-state-success-primary, #188038);
  border-color: rgba(24, 128, 56, 0.25);
}
.dsh-gmail-perm-badge.auto {
  background: rgba(217, 119, 6, 0.14);
  color: var(--dsw-alias-state-warn-primary, #b45309);
  border-color: rgba(217, 119, 6, 0.28);
}
.dsh-gmail-perm-badge.read-only {
  background: rgba(100, 116, 139, 0.14);
  color: var(--dsw-alias-label-secondary, #475569);
  border-color: rgba(100, 116, 139, 0.25);
}
.dsh-gmail-searchbar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.16));
}
.dsh-gmail-search-row {
  display: flex;
  gap: 6px;
}
.dsh-gmail-search-row input {
  flex: 1;
}
.dsh-gmail-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
}
.dsh-gmail-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-secondary, inherit);
  cursor: pointer;
}
.dsh-gmail-chip.active {
  background: rgba(77, 107, 254, 0.13);
  border-color: var(--dsw-alias-brand-primary, #4d6bfe);
  color: var(--dsw-alias-brand-primary, #4d6bfe);
  font-weight: 500;
}
.dsh-gmail-navstrip {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  padding: 6px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.16));
  scrollbar-width: thin;
}
.dsh-gmail-navbtn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.dsh-gmail-navbtn:hover {
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.1));
}
.dsh-gmail-navbtn.active {
  background: var(--dsw-alias-bg-layer-2, rgba(77,107,254,0.12));
  color: var(--dsw-alias-label-primary, inherit);
  border-color: var(--dsw-alias-border-l2, rgba(128,128,128,0.25));
  font-weight: 600;
}
.dsh-gmail-count {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(77, 107, 254, 0.16);
  color: var(--dsw-alias-brand-primary, #4d6bfe);
}
.dsh-gmail-bulkbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: var(--dsw-alias-bg-layer-2, rgba(77,107,254,0.08));
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.16));
  font-size: 12px;
}
.dsh-gmail-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.dsh-gmail-thread-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.12));
  cursor: pointer;
  transition: background 0.1s;
}
.dsh-gmail-thread-item:hover {
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
}
.dsh-gmail-thread-item.unread {
  background: rgba(77, 107, 254, 0.04);
}
.dsh-gmail-thread-main {
  flex: 1 1 auto;
  min-width: 0;
}
.dsh-gmail-thread-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.dsh-gmail-sender {
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary, inherit);
}
.dsh-gmail-thread-item.unread .dsh-gmail-sender,
.dsh-gmail-thread-item.unread .dsh-gmail-subject {
  font-weight: 600;
}
.dsh-gmail-time {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  white-space: nowrap;
}
.dsh-gmail-subject {
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 2px;
}
.dsh-gmail-snippet {
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 2px;
}
.dsh-gmail-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 5px;
}
.dsh-gmail-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary, #4d6bfe);
  margin-right: 5px;
  flex: none;
}
.dsh-gmail-detail-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.16));
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.dsh-gmail-detail-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.dsh-gmail-msg-card {
  margin: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.2));
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  overflow: hidden;
}
.dsh-gmail-msg-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 6px;
  padding: 9px 11px;
  cursor: pointer;
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.05));
}
.dsh-gmail-msg-body {
  padding: 10px 12px;
}
.dsh-gmail-plain {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: inherit;
  font-size: 12.5px;
  margin: 0;
}
.dsh-gmail-iframe {
  width: 100%;
  min-height: 220px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.18));
  border-radius: 8px;
  background: #ffffff;
}
.dsh-gmail-attachments {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed var(--dsw-alias-border-l1, rgba(128,128,128,0.22));
}
.dsh-gmail-att-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
}
.dsh-gmail-att-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
}
.dsh-gmail-toast {
  position: sticky;
  bottom: 8px;
  margin: 8px 10px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-label-primary, #1f2328);
  color: var(--dsw-alias-bg-base, #ffffff);
  font-size: 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  z-index: 20;
}
.dsh-gmail-toast.error {
  background: var(--dsw-alias-state-error-primary, #d93025);
  color: #ffffff;
}
.dsh-gmail-empty {
  padding: 28px 16px;
  text-align: center;
  color: var(--dsw-alias-label-secondary, #6b7280);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.dsh-gmail-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.36);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  z-index: 30;
}
.dsh-gmail-modal {
  width: 100%;
  max-width: 520px;
  max-height: 92%;
  overflow-y: auto;
  background: var(--dsw-alias-bg-base, #ffffff);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  border-radius: 12px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.2);
}
.dsh-gmail-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.dsh-gmail-field label {
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-weight: 500;
}
.dsh-gmail-settings {
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 13.5px;
  line-height: 1.55;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.dsh-gmail-settings section {
  padding-top: 14px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.2));
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dsh-gmail-settings section:first-of-type {
  border-top: none;
  padding-top: 0;
}
.dsh-gmail-settings h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.dsh-gmail-settings p {
  margin: 0;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 12.5px;
}
.dsh-gmail-settings .box {
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dsh-gmail-settings .row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.dsh-gmail-settings .between {
  justify-content: space-between;
}
.dsh-gmail-settings .acc-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.2));
  background: var(--dsw-alias-bg-layer-1, transparent);
}
`

export function mountGmailStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  let el = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ELEMENT_ID
    el.textContent = CSS_TEXT
    document.head.appendChild(el)
  }
  return () => {
    const existing = document.getElementById(STYLE_ELEMENT_ID)
    if (existing) existing.remove()
  }
}
