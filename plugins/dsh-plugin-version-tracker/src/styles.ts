const STYLE_ID = 'dsh-plugin-version-tracker-styles'

const CSS_TEXT = `
.dsh-vt-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dsh-vt-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.dsh-vt-search {
  flex: 1;
  min-width: 180px;
}

.dsh-vt-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dsh-vt-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dsh-vt-pill-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dsh-vt-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  font-size: 12px;
  line-height: 18px;
}

.dsh-vt-banner-info {
  background: var(--dsw-alias-bg-secondary, rgba(128, 128, 128, 0.1));
  color: var(--dsw-alias-label-secondary);
}

.dsh-vt-banner-error {
  background: var(--dsw-alias-state-error-tertiary, rgba(220, 38, 38, 0.12));
  color: var(--dsw-alias-state-error-primary, #ef4444);
}

.dsh-vt-cards {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.dsh-vt-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-xl, 14px);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
  background: var(--dsw-alias-bg-layer-2, transparent);
  transition: background-color 140ms ease, border-color 140ms ease;
}

.dsh-vt-card:hover {
  background: var(--dsw-alias-bg-hover, rgba(128, 128, 128, 0.06));
  border-color: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28));
}

.dsh-vt-card-update {
  border-color: var(--dsw-alias-state-warn-secondary, rgba(245, 158, 11, 0.45));
}

.dsh-vt-card-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dsh-vt-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dsh-vt-title-btn {
  border: none;
  background: transparent;
  padding: 0;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  text-align: left;
  overflow-wrap: anywhere;
}

.dsh-vt-title-btn:hover {
  text-decoration: underline;
}

.dsh-vt-versions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}

.dsh-vt-ver-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-secondary, rgba(128, 128, 128, 0.1));
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
}

.dsh-vt-ver-chip-new {
  background: var(--dsw-alias-state-warn-tertiary, rgba(245, 158, 11, 0.16));
  color: var(--dsw-alias-state-warn-primary, #f59e0b);
  font-weight: 600;
}

.dsh-vt-ver-chip-btn {
  border: 1px dashed transparent;
  color: inherit;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.dsh-vt-ver-chip-btn:hover {
  border-color: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.4));
  background: var(--dsw-alias-bg-hover, rgba(128, 128, 128, 0.16));
}

.dsh-vt-ver-chip-manual {
  border-color: var(--dsw-alias-brand-primary, rgba(77, 107, 254, 0.45));
}

.dsh-vt-arrow {
  color: var(--dsw-alias-label-tertiary);
}

.dsh-vt-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}

.dsh-vt-mono {
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
}

.dsh-vt-error-inline {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary, #ef4444);
  overflow-wrap: anywhere;
}

.dsh-vt-card-actions {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}

.dsh-vt-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 36px 20px;
  border-radius: var(--dsw-radius-xl, 14px);
  border: 1px dashed var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25));
  color: var(--dsw-alias-label-tertiary);
}

.dsh-vt-empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dsh-vt-empty-desc {
  margin: 0;
  max-width: 440px;
  font-size: 13px;
  line-height: 20px;
}

.dsh-vt-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dsh-vt-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dsh-vt-field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.dsh-vt-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}

.dsh-vt-hint {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-vt-select {
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-md, 10px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  outline: none;
}

.dsh-vt-select:focus {
  border-color: var(--dsw-alias-brand-primary, #4d6bfe);
}

.dsh-vt-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
}

.dsh-vt-modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.dsh-vt-import-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 320px;
  overflow-y: auto;
  padding-right: 2px;
}

.dsh-vt-import-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 10px;
  border-radius: var(--dsw-radius-md, 10px);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
  cursor: pointer;
}

.dsh-vt-import-row:hover {
  background: var(--dsw-alias-bg-hover, rgba(128, 128, 128, 0.06));
}

.dsh-vt-import-row-disabled {
  opacity: 0.55;
  cursor: default;
}

.dsh-vt-import-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.dsh-vt-import-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dsh-vt-detail-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  border-radius: var(--dsw-radius-xl, 14px);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
  background: var(--dsw-alias-bg-layer-2, transparent);
}

.dsh-vt-detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
}

.dsh-vt-detail-stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-secondary, rgba(128, 128, 128, 0.08));
}

.dsh-vt-detail-notes {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-secondary, rgba(128, 128, 128, 0.08));
  font-size: 12.5px;
  line-height: 19px;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.dsh-vt-code-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-secondary, rgba(128, 128, 128, 0.1));
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.dsh-vt-plugin-detail-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 16px;
  padding: 14px 16px;
  border-radius: var(--dsw-radius-xl, 14px);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
}

.dsh-vt-spin {
  animation: dsh-vt-spin-anim 0.9s linear infinite;
}

@keyframes dsh-vt-spin-anim {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@media (max-width: 640px) {
  .dsh-vt-card {
    flex-direction: column;
  }
  .dsh-vt-card-actions {
    width: 100%;
    justify-content: flex-start;
  }
  .dsh-vt-field-row {
    grid-template-columns: 1fr;
  }
}
`

export function mountTrackerStyles(doc: Document): () => void {
  const existing = doc.getElementById(STYLE_ID)
  if (existing) existing.remove()
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS_TEXT
  doc.head.appendChild(style)
  return () => {
    style.remove()
  }
}
