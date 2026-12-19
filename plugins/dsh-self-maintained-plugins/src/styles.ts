const STYLE_ATTR = 'data-dsh-self-maintained-styles'

const PLUGIN_CSS = `
/* Layout ordering inside the native Installed Plugins <ul class="cards"> without reparenting any React node. */
[data-dsh-sm-list="true"] > li[data-dsh-sm-group="installed"] {
  order: 10;
}

[data-dsh-sm-list="true"] > li[data-dsh-sm-role="empty-installed"] {
  order: 15;
}

[data-dsh-sm-list="true"] > li[data-dsh-sm-role="self-header"] {
  order: 20;
}

[data-dsh-sm-list="true"] > li[data-dsh-sm-group="self-maintained"] {
  order: 30;
}

[data-dsh-sm-list="true"] > li[data-dsh-sm-role="empty-self"] {
  order: 35;
}

[data-dsh-sm-list="true"] > li[data-dsh-sm-injected="true"][hidden] {
  display: none !important;
}

/* Native-matching section header for "自维护插件" inside the bundles list. */
[data-dsh-sm-list="true"] > li[data-dsh-sm-role="self-header"] {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 30px;
  margin-bottom: 6px;
  padding: 2px 0;
  border-radius: var(--dsw-radius-md, 8px);
  list-style: none;
  transition: background-color 140ms ease, box-shadow 140ms ease;
}

.dsh-sm-group-title {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dsh-sm-group-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-interactive-bg-hover);
  user-select: none;
}

[data-plugin-group="bundles"][data-dsh-sm-enhanced="true"] > div:first-child {
  border-radius: var(--dsw-radius-md, 8px);
  transition: background-color 140ms ease, box-shadow 140ms ease;
}

[data-plugin-group="bundles"][data-dsh-sm-enhanced="true"] > div:first-child > h3 {
  flex: 0 1 auto;
}

/* Empty-state placeholder & drop target for either group. */
[data-dsh-sm-list="true"] > li[data-dsh-sm-role="empty-installed"],
[data-dsh-sm-list="true"] > li[data-dsh-sm-role="empty-self"] {
  margin: 0;
  padding: 14px 16px;
  border: 1px dashed var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-xl, 12px);
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary);
  list-style: none;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}

/* Move button sitting cleanly inside .cardEnd alongside the native EnableSwitch. */
button[data-dsh-sm-move-btn="true"] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  font-weight: 400;
  white-space: nowrap;
  cursor: pointer;
  flex: none;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, opacity 120ms ease;
}

button[data-dsh-sm-move-btn="true"] svg {
  flex: none;
  width: 13px;
  height: 13px;
}

button[data-dsh-sm-move-btn="true"]:active {
  background: var(--dsw-alias-interactive-bg-active);
}

button[data-dsh-sm-move-btn="true"]:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

@media (hover: hover) {
  button[data-dsh-sm-move-btn="true"] {
    opacity: 0.78;
  }

  li[data-plugin-package]:hover button[data-dsh-sm-move-btn="true"],
  li[data-plugin-package]:focus-within button[data-dsh-sm-move-btn="true"],
  button[data-dsh-sm-move-btn="true"]:hover,
  button[data-dsh-sm-move-btn="true"]:focus-visible {
    opacity: 1;
  }

  button[data-dsh-sm-move-btn="true"]:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
    border-color: var(--dsw-alias-border-l2, var(--dsw-alias-border-l3));
  }
}

@media (max-width: 560px) {
  button[data-dsh-sm-move-btn="true"] {
    width: 28px;
    padding: 0;
  }

  button[data-dsh-sm-move-btn="true"] .dsh-sm-move-label {
    display: none;
  }
}

/* Drag-and-drop & move arrival feedback. */
[data-dsh-sm-list="true"] > li[data-dsh-sm-dragging="true"] {
  opacity: 0.45;
}

[data-dsh-sm-drop-active="true"] {
  box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--dsw-alias-state-business-primary) 55%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, transparent) !important;
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 55%, transparent) !important;
}

[data-dsh-sm-list="true"] > li[data-dsh-sm-just-moved="true"] {
  animation: dsh-sm-just-moved 900ms ease-out;
}

@keyframes dsh-sm-just-moved {
  0%, 35% {
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 36%, transparent);
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
}

@media (prefers-reduced-motion: reduce) {
  [data-dsh-sm-list="true"] > li[data-dsh-sm-just-moved="true"] {
    animation: none;
  }
}
`

export function mountPluginStyles(doc: Document = document): () => void {
  const existing = doc.head.querySelector(`style[${STYLE_ATTR}]`)
  if (existing) existing.remove()
  const style = doc.createElement('style')
  style.setAttribute(STYLE_ATTR, 'true')
  style.textContent = PLUGIN_CSS
  doc.head.appendChild(style)
  return () => {
    style.remove()
  }
}
