/**
 * Scoped stylesheet for `dsh-pdf-snip`, aligned with DSH's `--dsw-*`
 * design tokens and `TextPreview.module.css` header button dimensions.
 */
export const STYLE_ID = 'dsh-pdf-snip-styles'

export const PLUGIN_STYLES = `
/* Header action button matching TextPreview's 28x28 .tool controls */
.dsh-ps-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 6px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  line-height: 1;
  background: transparent;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;
}

.dsh-ps-btn svg {
  width: 15px;
  height: 15px;
  display: block;
}

@media (hover: hover) {
  .dsh-ps-btn:hover:not(:disabled) {
    color: var(--dsw-alias-label-primary, #111827);
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
  }
}

.dsh-ps-btn:disabled {
  opacity: 0.38;
  cursor: default;
}

.dsh-ps-btn[data-active='true'] {
  color: var(--dsw-alias-brand-primary, #4d6bfe);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 14%, transparent);
}

/* Viewport-fixed overlay clipped strictly to the PDF scrollport */
.dsh-ps-overlay {
  position: fixed;
  z-index: 950;
  overflow: hidden;
  cursor: crosshair;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  box-sizing: border-box;
  outline: 1.5px solid color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 55%, transparent);
  outline-offset: -1.5px;
}

/* Soft scrim when idle (before dragging begins) */
.dsh-ps-scrim {
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.14);
  pointer-events: none;
}

/* Selection rectangle with surrounding dim cutout */
.dsh-ps-selection {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px solid var(--dsw-alias-brand-primary, #4d6bfe);
  background: rgba(77, 107, 254, 0.06);
  box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.3);
  pointer-events: none;
}

/* Corner handles for visual clarity */
.dsh-ps-selection::before,
.dsh-ps-selection::after {
  content: '';
  position: absolute;
  width: 6px;
  height: 6px;
  border-radius: 1.5px;
  background: var(--dsw-alias-brand-primary, #4d6bfe);
  box-shadow: 0 0 0 1px #ffffff;
}

.dsh-ps-selection::before {
  top: -3.5px;
  left: -3.5px;
}

.dsh-ps-selection::after {
  bottom: -3.5px;
  right: -3.5px;
}

/* Floating top hint pill */
.dsh-ps-hint {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100% - 24px);
  padding: 5px 12px;
  color: #ffffff;
  font-size: 12px;
  font-family: var(--dsw-font-family, system-ui, sans-serif);
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  background: rgba(15, 23, 42, 0.84);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 999px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
  pointer-events: none;
  backdrop-filter: blur(6px);
}

.dsh-ps-hint kbd {
  padding: 1px 5px;
  font-size: 11px;
  font-family: inherit;
  background: rgba(255, 255, 255, 0.16);
  border-radius: 4px;
}

/* Live size & page badge while dragging */
.dsh-ps-badge {
  position: absolute;
  padding: 2px 7px;
  color: #ffffff;
  font-size: 11px;
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  line-height: 1.4;
  white-space: nowrap;
  background: rgba(15, 23, 42, 0.86);
  border-radius: 4px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.24);
  pointer-events: none;
}

/* Floating bottom toast for capture feedback */
.dsh-ps-toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  z-index: 1100;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(460px, calc(100vw - 32px));
  padding: 8px 14px;
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 13px;
  font-family: var(--dsw-font-family, system-ui, sans-serif);
  line-height: 1.45;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  border-radius: var(--dsw-radius-md, 10px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);
  pointer-events: none;
  animation: dsh-ps-toast-in 160ms ease-out;
}

.dsh-ps-toast[data-tone='error'] {
  border-color: color-mix(in srgb, #ef4444 45%, var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)));
}

.dsh-ps-toast-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary, #4d6bfe);
}

.dsh-ps-toast[data-tone='warn'] .dsh-ps-toast-dot {
  background: #f59e0b;
}

.dsh-ps-toast[data-tone='error'] .dsh-ps-toast-dot {
  background: #ef4444;
}

@keyframes dsh-ps-toast-in {
  from {
    opacity: 0;
    transform: translate(-50%, 6px);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0);
  }
}
`

export function mountPluginStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.getElementById(STYLE_ID)
  if (existing !== null) {
    existing.textContent = PLUGIN_STYLES
    return () => {
      existing.remove()
    }
  }
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = PLUGIN_STYLES
  document.head.appendChild(style)
  return () => {
    style.remove()
  }
}
