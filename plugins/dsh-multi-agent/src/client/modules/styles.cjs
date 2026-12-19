"use strict";

const STYLE_ID = 'dsh-agent-bridge/settings.css';
const CSS = `
  .dab-root {
    display: flex;
    flex-direction: column;
    gap: 20px;
    padding: 4px 2px 28px;
    color: var(--dsw-alias-label-primary);
    font-size: 13px;
    line-height: 1.5;
  }
  .dab-main-view {
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    padding: 24px 28px 40px;
    background: var(--dsw-alias-bg-layer-1);
    color: var(--dsw-alias-label-primary);
  }
  .dab-main-view-inner {
    max-width: 960px;
    margin: 0 auto;
  }
  .dab-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 12px;
    border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  }
  .dab-title {
    margin: 0;
    font-size: 17px;
    font-weight: 500;
    color: var(--dsw-alias-label-primary);
  }
  .dab-mono {
    font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
    font-size: 11.5px;
    word-break: break-all;
  }
  .dab-mono input {
    font-family: inherit;
    font-size: 12px;
  }
  .dab-nowrap {
    white-space: nowrap;
  }
  .dab-banner {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border-radius: var(--dsw-radius-md);
    font-size: 12.5px;
    border: 1px solid transparent;
  }
  .dab-banner-ok {
    background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
    border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent);
    color: var(--dsw-alias-state-success-primary);
  }
  .dab-banner-err {
    background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
    border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent);
    color: var(--dsw-alias-state-error-primary);
  }
  .dab-banner-warn {
    background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);
    border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 42%, transparent);
    color: var(--dsw-alias-state-warn-label);
  }
  .dab-header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .dab-restart-confirm {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    padding: 10px 12px;
    border-radius: var(--dsw-radius-md);
    border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent);
    font-size: 12.5px;
  }
  .dab-restart-confirm[data-active-warn="true"] {
    border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent);
  }
  .dab-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .dab-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .dab-section-title {
    margin: 0;
    font-size: 14px;
    font-weight: 500;
  }
  .dab-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 13px 14px;
    border-radius: var(--dsw-radius-xl);
    background: var(--dsw-alias-settings-card-fill);
    border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  }
  .dab-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .dab-row-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .dab-host-name {
    font-size: 14px;
    font-weight: 500;
  }
  .dab-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 10px;
  }
  .dab-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .dab-field > span:has(> input) {
    box-sizing: border-box;
    width: 100%;
  }
  .dab-input-grow {
    box-sizing: border-box;
    flex: 1 1 auto;
    min-width: 0;
  }
  .dab-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--dsw-alias-label-secondary);
  }
  .dab-textarea {
    box-sizing: border-box;
    width: 100%;
    padding: 6px 10px;
    border-radius: var(--dsw-radius-md);
    border: 0.5px solid var(--dsw-alias-border-l4);
    background: var(--dsw-alias-bg-layer-1);
    color: var(--dsw-alias-label-primary);
    color-scheme: inherit;
    font-size: 12.5px;
    line-height: 20px;
    outline: none;
  }
  .dab-textarea:focus {
    border-color: var(--dsw-alias-state-business-primary);
  }
  .dab-textarea {
    min-height: 62px;
    resize: vertical;
    font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
    font-size: 12px;
  }
  .dab-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .dab-btn-danger {
    --dsh-button-outline-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent);
    color: var(--dsw-alias-state-error-primary);
  }
  @media (hover: hover) {
    .dab-btn-danger:hover:not(:disabled) {
      background: var(--dsw-alias-interactive-bg-hover-danger);
    }
  }
  .dab-link-btn {
    background: none;
    border: none;
    padding: 0;
    color: var(--dsw-alias-link);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    text-align: left;
  }
  @media (hover: hover) {
    .dab-link-btn:hover {
      text-decoration: underline dotted;
      text-underline-offset: 3px;
    }
  }
  .dab-oauth-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .dab-oauth-open-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--dsw-radius-sm);
    background: var(--dsw-alias-button-primary-fill);
    color: var(--dsw-alias-label-primary-foreground);
    font-size: 12px;
    line-height: 18px;
    font-weight: 500;
    text-decoration: none;
  }
  @media (hover: hover) {
    .dab-oauth-open-link:hover {
      background: var(--dsw-alias-button-primary-hover);
    }
  }
  .dab-oauth-link {
    color: var(--dsw-alias-link);
    font-size: 12px;
    font-weight: 500;
    text-decoration: none;
    word-break: break-all;
  }
  @media (hover: hover) {
    .dab-oauth-link:hover {
      text-decoration: underline dotted;
      text-underline-offset: 3px;
    }
  }
  .dab-picker-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 250px;
    overflow-y: auto;
    padding: 2px 0;
  }
  .dab-picker-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border-radius: var(--dsw-radius-md);
    border: 0.5px solid var(--dsw-alias-border-l2);
    background: var(--dsw-alias-bg-layer-1);
  }
  @media (hover: hover) {
    .dab-picker-row:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
  }
  .dab-picker-meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1 1 auto;
  }
  .dab-dir-browser {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--dsw-radius-lg);
    border: 0.5px solid var(--dsw-alias-border-l2);
    background: var(--dsw-alias-bg-module-platform);
  }
  .dab-dir-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 220px;
    overflow-y: auto;
  }
  .dab-dir-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 8px;
    border-radius: var(--dsw-radius-sm);
  }
  @media (hover: hover) {
    .dab-dir-item:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
  }
  .dab-dir-name-btn {
    flex: 1 1 auto;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    text-align: left;
    background: none;
    border: none;
    padding: 2px 0;
    color: var(--dsw-alias-label-primary);
    font-size: 12.5px;
    cursor: pointer;
  }
  .dab-dir-icon {
    flex: none;
    color: var(--dsw-alias-label-secondary);
  }
  .dab-dir-name-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dab-host-icon {
    flex: none;
    opacity: 0.9;
  }
  .dab-muted {
    font-size: 12px;
    color: var(--dsw-alias-label-tertiary);
  }
  .dab-advanced {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-top: 8px;
    border-top: 1px dashed var(--dsw-alias-border-l2);
  }

  /* --- Unified Directory Modal (hosted inside native ui-primitives Modal) --- */
  .dab-dir-modal.dab-dir-modal {
    width: min(680px, 100%);
    max-height: min(580px, calc(100dvh - 32px));
    padding: 0;
    gap: 0;
    color: var(--dsw-alias-label-primary);
    font-size: 13px;
    --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
    --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  }
  .dab-dir-modal-scope {
    display: contents;
  }
  .dab-modal-header {
    display: flex;
    flex-direction: column;
    gap: 10px;
    flex: none;
    padding: 16px 20px 12px;
    border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  }
  .dab-modal-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .dab-modal-title {
    margin: 0;
    font-size: 16px;
    line-height: 24px;
    font-weight: 500;
    color: var(--dsw-alias-label-primary);
  }
  .dab-modal-close {
    width: 28px;
    padding: 0;
    color: var(--dsw-alias-label-secondary);
  }
  .dab-host-tabs {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .dab-host-tab:not([aria-selected='true']) {
    box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3);
  }
  .dab-host-tab:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .dab-crumb-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
  }
  .dab-crumbs {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .dab-crumb-btn {
    background: none;
    border: none;
    padding: 2px 5px;
    border-radius: var(--dsw-radius-xs);
    color: var(--dsw-alias-label-secondary);
    font-size: 12.5px;
    line-height: 18px;
    cursor: pointer;
    white-space: nowrap;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (hover: hover) {
    .dab-crumb-btn:hover {
      background: var(--dsw-alias-interactive-bg-hover);
      color: var(--dsw-alias-label-primary);
    }
  }
  .dab-crumb-btn-cur {
    color: var(--dsw-alias-label-primary);
    font-weight: 500;
  }
  .dab-modal-body {
    flex: 1 1 auto;
    min-height: 220px;
    overflow-y: auto;
    padding: 12px 20px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .dab-new-folder-form {
    padding-bottom: 6px;
  }
  .dab-modal-dir-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border-radius: var(--dsw-radius-sm);
  }
  @media (hover: hover) {
    .dab-modal-dir-row:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    .dab-modal-dir-row .dab-row-open-btn {
      opacity: 0;
      transition: opacity 0.1s ease;
    }
    .dab-modal-dir-row:hover .dab-row-open-btn,
    .dab-modal-dir-row:focus-within .dab-row-open-btn {
      opacity: 1;
    }
  }
  .dab-modal-footer {
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex: none;
    padding: 12px 20px 14px;
    border-top: 0.5px solid var(--dsw-alias-border-l3);
  }
  .dab-compact-checkbox {
    font-size: 12.5px;
    line-height: 18px;
    color: var(--dsw-alias-label-secondary);
  }

  .dab-device-code {
    font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
    font-size: 18px;
    font-weight: 500;
    letter-spacing: 2px;
    color: var(--dsw-alias-label-primary);
    user-select: all;
  }
  .dab-model-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .dab-model-chips button:disabled {
    cursor: not-allowed;
    opacity: 0.45;
  }
  .dab-btw-dock {
    box-sizing: border-box;
    width: calc(100% - var(--dsh-composer-side-clearance, 16px) * 2 - var(--dsh-composer-dock-inset, 8px) * 2);
    max-width: calc(var(--dsh-composer-card-max-width, 768px) - var(--dsh-composer-dock-inset, 8px) * 2);
    margin: 0 auto calc(0px - var(--dsh-composer-stack-gap, 8px) - 2px);
    padding: 0 var(--dsh-composer-dock-inset, 8px);
    flex: none;
  }
  .dab-btw-dock-panel {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 6px 10px 8px;
    border-radius: var(--dsw-radius-md) var(--dsw-radius-md) 0 0;
    background: var(--dsw-alias-bg-module-platform);
    border: 0.5px solid var(--dsw-alias-border-l2);
    border-bottom: none;
    font-size: 12px;
    color: var(--dsw-alias-label-secondary);
  }
  .dab-btw-dock-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .dab-btw-dock-msg {
    font-size: 11.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 200px;
  }
  .dab-btw-dock-msg-ok {
    color: var(--dsw-alias-state-success-primary);
  }
  .dab-btw-dock-msg-err {
    color: var(--dsw-alias-state-error-primary);
  }
  .dab-btw-dock-actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }

  /* --- External Agent Tool Rows (1:1 parity with DSH ui-tool ToolRow) --- */
  .dab-tool-root {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .dab-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  .dab-tool-leading {
    flex-shrink: 0;
  }
  .dab-tool-title {
    font-weight: 400;
  }
  .dab-tool-sep {
    flex: none;
    width: 2px;
    height: 2px;
    border-radius: 50%;
    corner-shape: round;
    margin: 0 8px;
    background: var(--dsw-alias-label-caption);
  }
  .dab-tool-summary {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--dsh-content-font-size-secondary, 13px);
    line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  }
  .dab-tool-summary-error {
    color: var(--dsw-alias-state-error-primary);
  }
  .dab-tool-file-link {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    margin: 0;
    padding: 0;
    border: none;
    background: none;
    font: inherit;
    text-align: left;
    font-size: var(--dsh-content-font-size-secondary, 13px);
    line-height: calc(24px + var(--dsh-content-font-delta, 0px));
    color: inherit;
    text-decoration: underline dotted;
    text-decoration-color: currentColor;
    text-decoration-thickness: 1px;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .dab-tool-suffix {
    flex: none;
    margin-left: 4px;
    white-space: nowrap;
    font-size: var(--dsh-content-font-size-secondary, 13px);
    line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  }
  .dab-tool-diff-stat {
    margin-left: 10px;
    font-family: var(--ds-font-family-code);
    font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 2px);
    transform: translateY(0.5px);
  }
  .dab-tool-row[aria-expanded='true'] .dab-tool-diff-added {
    color: var(--dsw-alias-state-success-primary);
  }
  .dab-tool-row[aria-expanded='true'] .dab-tool-diff-removed {
    color: var(--dsw-alias-state-error-primary);
  }
  @media (hover: hover) {
    .dab-tool-row:hover .dab-tool-diff-added {
      color: var(--dsw-alias-state-success-primary);
    }
    .dab-tool-row:hover .dab-tool-diff-removed {
      color: var(--dsw-alias-state-error-primary);
    }
  }
  .dab-tool-exit-badge {
    flex: none;
    margin-left: 8px;
    gap: 5px;
  }
  .dab-tool-exit-dot {
    flex: none;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    corner-shape: round;
    background: var(--dsw-alias-state-error-primary);
  }
  .dab-tool-body-wrap {
    display: flex;
    flex-direction: column;
  }
  .dab-tool-body-block {
    margin: 4px 0 4px 4px;
  }
  .dab-tool-terminal-body {
    --dsl-terminal-font: var(--dsw-font-markdown-code-block-small);
    --dsl-terminal-line-height: 18px;
    --dsl-terminal-output-max-height: 224px;
    --dsl-terminal-command-whitespace: pre-wrap;
    border: 0.5px solid var(--dsw-alias-border-l1);
  }
  .dab-tool-io-card {
    display: flex;
    flex-direction: column;
    margin: 4px 0 4px 4px;
    border: 0.5px solid var(--dsw-alias-border-l1);
    border-radius: var(--dsw-radius-lg);
    background: var(--dsw-alias-markdown-code-block);
    font: var(--dsw-font-markdown-code-block-small);
  }
  .dab-tool-io-section {
    display: grid;
    grid-template-columns: max-content 1fr;
    column-gap: 14px;
    align-items: baseline;
    padding: 12px 16px;
    max-height: 150px;
    overflow-y: auto;
  }
  .dab-tool-io-label {
    position: sticky;
    top: 0;
    align-self: start;
    color: var(--dsw-alias-label-caption);
  }
  .dab-tool-io-divider {
    flex: none;
    height: 0.5px;
    background: var(--dsw-alias-border-l2);
  }
  .dab-tool-io-text {
    min-width: 0;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--dsw-alias-label-secondary);
  }
  .dab-tool-io-text[data-error] {
    color: var(--dsw-alias-state-error-primary);
  }
  .dab-subagent-summary {
    display: grid;
    justify-items: start;
    gap: 6px;
    padding: 8px 12px;
    border: 0.5px solid var(--dsw-alias-border-l1);
    border-radius: var(--dsw-radius-lg);
  }
  .dab-subagent-summary + .dab-subagent-summary {
    margin-top: 4px;
  }
  .dab-subagent-summary-fields {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 12px;
    margin: 0;
    font-size: 12px;
    color: var(--dsw-alias-label-secondary);
  }
  .dab-subagent-summary-fields dt {
    color: var(--dsw-alias-label-tertiary);
  }
  .dab-subagent-summary-fields dd {
    margin: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .dab-subagent-summary-fields [data-error] {
    color: var(--dsw-alias-state-error-primary);
  }
  .dab-tool-subagent-btn {
    flex: none;
    height: 22px;
    padding: 0 8px;
    font-size: 12px;
    white-space: nowrap;
  }

  /* --- Turn-Tail ChangedFiles Card (1:1 parity with DSH ui-deliverables) --- */
  .dab-cf-card {
    --changes-fill: var(--dsw-alias-card-fill);
    --changes-hover: var(--dsw-alias-card-fill-hover);
    display: flex;
    flex-direction: column;
    min-width: 0;
    margin-top: 4px;
    overflow: hidden;
    border: 0.5px solid var(--dsw-alias-border-l2);
    border-radius: var(--dsw-radius-lg);
    background: var(--dsw-alias-bg-layer-1);
    color: var(--dsw-alias-label-primary);
  }
  .dab-cf-card[data-single='true'] {
    border-color: var(--dsw-alias-border-l1);
  }
  .dab-cf-header {
    display: flex;
    align-items: center;
    gap: 10px;
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    height: 60px;
    margin: 0;
    padding: 8px 10px;
    border: 0;
    background: var(--changes-fill);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 120ms ease;
  }
  .dab-cf-header:focus-visible {
    background: var(--changes-hover);
    outline: none;
    box-shadow: inset 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  }
  @media (hover: hover) {
    .dab-cf-header:hover:not(:disabled) {
      background: var(--changes-hover);
    }
  }
  .dab-cf-tile {
    display: grid;
    flex: none;
    place-items: center;
    box-sizing: border-box;
    width: 40px;
    height: 40px;
    border: 0.5px solid var(--dsw-alias-border-l1);
    border-radius: 10px;
    background: var(--dsw-alias-card-tile-fill);
  }
  .dab-cf-titles {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .dab-cf-title {
    overflow: hidden;
    font-size: 13px;
    font-weight: 500;
    line-height: 20px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dab-cf-stat {
    display: inline-flex;
    font-size: 10px;
    line-height: 16px;
    color: var(--dsw-alias-label-tertiary);
  }
  .dab-cf-stat-counts {
    display: inline-flex;
    gap: 6px;
    font-family: var(--ds-font-family-code);
  }
  .dab-cf-preview-hint {
    display: none;
  }
  .dab-cf-header:focus-visible .dab-cf-stat-counts {
    display: none;
  }
  .dab-cf-header:focus-visible .dab-cf-preview-hint {
    display: inline;
  }
  @media (hover: hover) {
    .dab-cf-header:hover .dab-cf-stat-counts {
      display: none;
    }
    .dab-cf-header:hover .dab-cf-preview-hint {
      display: inline;
    }
  }
  .dab-cf-added {
    color: var(--dsw-alias-state-success-primary);
  }
  .dab-cf-deleted {
    color: var(--dsw-alias-state-error-primary);
  }
  .dab-cf-list {
    margin: 0;
    padding: 0;
    list-style: none;
    border-top: 0.5px solid var(--dsw-alias-border-l2);
  }
  .dab-cf-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    min-height: 24px;
    margin: 0;
    padding: 7px 18px 7px 14px;
    border: 0;
    background: transparent;
    color: var(--dsw-alias-label-tertiary);
    cursor: pointer;
    font-family: var(--ds-font-family-code);
    font-size: 11px;
    line-height: 18px;
    text-align: left;
  }
  .dab-cf-row:focus-visible {
    background: var(--dsw-alias-interactive-bg-hover);
    outline: none;
    box-shadow: inset 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  }
  @media (hover: hover) {
    .dab-cf-row:hover:not(:disabled) {
      background: var(--dsw-alias-interactive-bg-hover);
    }
  }
  .dab-cf-path {
    min-width: 0;
    overflow: hidden;
    font-family: var(--dsw-font-family);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dab-cf-counts {
    display: inline-flex;
    flex: none;
    gap: 6px;
    white-space: nowrap;
    color: var(--dsw-alias-label-tertiary);
  }
  .dab-cf-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    gap: 4px;
    box-sizing: border-box;
    width: 100%;
    margin: 0;
    padding: 10px 18px 10px 14px;
    border: 0;
    background: transparent;
    color: var(--dsw-alias-label-tertiary);
    cursor: pointer;
    font: inherit;
    font-size: 12px;
    line-height: 18px;
    text-align: left;
  }
  @media (hover: hover) {
    .dab-cf-toggle:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
  }
  .dab-cf-toggle svg {
    flex: none;
    width: 14px;
    height: 14px;
  }
  @media (pointer: coarse) {
    .dab-cf-row,
    .dab-cf-toggle {
      min-height: 44px;
    }
  }
  .dab-cf-preview {
    max-height: 100%;
    overflow: hidden;
  }
  .dab-cf-preview-path {
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    color: var(--dsw-alias-label-tertiary);
    font-family: var(--ds-font-family-code);
    font-size: 12px;
    line-height: 20px;
    white-space: nowrap;
  }
  .dab-cf-preview [data-diff-note='metadata'],
  .dab-cf-preview [data-diff-hunk-header] {
    display: none;
  }

  /* --- Shared FileDiff & Right Sidebar ReviewTab / RemoteFileTab --- */
  .dab-diff-root {
    --diff-empty-fill: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 50%, transparent);
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    width: 100%;
    min-height: 0;
    color: var(--dsw-alias-label-primary);
  }
  .dab-review-root,
  .dab-rfile-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    color: var(--dsw-alias-label-primary);
  }
  .dab-diff-header,
  .dab-rfile-header {
    display: flex;
    flex: 0 0 auto;
    gap: 6px;
    align-items: center;
    box-sizing: border-box;
    height: 38px;
    padding: 0 6px 0 8px;
    border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  }
  .dab-rfile-header {
    padding-left: 16px;
  }
  .dab-rfile-path {
    flex: 1 1 auto;
    min-width: 0;
    margin-right: 8px;
  }
  .dab-rfile-host {
    flex: none;
    font-size: 11px;
    color: var(--dsw-alias-label-tertiary);
    white-space: nowrap;
  }
  .dab-sidebar-title-icon {
    flex: none;
  }
  .dab-diff-status {
    display: flex;
    gap: 12px;
    align-items: center;
    margin: 0;
    padding: 16px;
    font-size: 13px;
    color: var(--dsw-alias-label-secondary);
  }
  .dab-diff-body,
  .dab-rfile-body {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-height: 0;
    overflow: auto;
    padding: 8px 0 16px;
    font: var(--dsw-font-markdown-code-block);
  }
  .dab-diff-columns {
    display: grid;
    flex: 1 1 auto;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    min-height: 0;
  }
  .dab-diff-column,
  .dab-diff-body[data-review-view='unified']:not([data-review-wrap]),
  .dab-rfile-body:not([data-rfile-wrap]) {
    display: grid;
    grid-template-columns: minmax(max-content, 100%);
    align-content: start;
  }
  .dab-diff-column {
    min-width: 0;
    overflow-x: scroll;
    overscroll-behavior: none;
  }
  .dab-diff-column + .dab-diff-column {
    border-left: 0.5px solid var(--dsw-alias-border-l3);
  }
  .dab-diff-side-line {
    display: grid;
    grid-template-columns: 3.5em max-content;
    box-sizing: border-box;
    min-width: 100%;
    width: max-content;
    min-height: 22px;
    line-height: 22px;
    white-space: pre;
  }
  .dab-diff-note {
    margin: 0;
    padding: 4px 16px 8px;
    font: var(--dsw-font-xs-13);
    color: var(--dsw-alias-label-tertiary);
  }
  .dab-diff-hunk {
    margin-bottom: 8px;
  }
  .dab-diff-hunk-header {
    padding: 4px 16px;
    color: var(--dsw-alias-label-tertiary);
    white-space: pre;
  }
  .dab-diff-line {
    display: grid;
    grid-template-columns: 3.5em 3.5em 1.2em minmax(0, 1fr);
    box-sizing: border-box;
    min-height: 22px;
    line-height: 22px;
    white-space: pre;
  }
  .dab-rfile-line {
    display: grid;
    grid-template-columns: 4em minmax(0, 1fr);
    box-sizing: border-box;
    min-height: 22px;
    line-height: 22px;
    white-space: pre;
  }
  .dab-rfile-line-target {
    background: var(--dsw-alias-interactive-bg-hover-accent);
  }
  .dab-diff-split-line {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    min-height: 22px;
    line-height: 22px;
    white-space: pre;
  }
  .dab-diff-cell {
    display: grid;
    grid-template-columns: 3.5em minmax(0, 1fr);
    box-sizing: border-box;
    min-width: 0;
  }
  .dab-diff-cell + .dab-diff-cell {
    border-left: 0.5px solid var(--dsw-alias-border-l3);
  }
  .dab-diff-number {
    padding-right: 8px;
    color: var(--dsw-alias-label-tertiary);
    text-align: right;
    user-select: none;
  }
  .dab-diff-sign {
    text-align: center;
    user-select: none;
  }
  .dab-diff-text {
    padding-right: 16px;
  }
  .dab-diff-body[data-review-wrap] .dab-diff-line,
  .dab-diff-body[data-review-wrap] .dab-diff-split-line,
  .dab-rfile-body[data-rfile-wrap] .dab-rfile-line {
    white-space: pre-wrap;
  }
  .dab-diff-body[data-review-wrap] .dab-diff-text,
  .dab-rfile-body[data-rfile-wrap] .dab-diff-text {
    overflow-wrap: anywhere;
  }
  .dab-diff-add {
    --diff-gutter-fill: var(--dsw-alias-file-diff-added-gutter);
    --diff-marker: var(--dsw-alias-file-diff-added-marker);
    background: var(--dsw-alias-file-diff-added-bg);
  }
  .dab-diff-del {
    --diff-gutter-fill: var(--dsw-alias-file-diff-deleted-gutter);
    --diff-marker: var(--dsw-alias-file-diff-deleted-marker);
    background: var(--dsw-alias-file-diff-deleted-bg);
  }
  .dab-diff-add .dab-diff-number,
  .dab-diff-del .dab-diff-number {
    background: var(--diff-gutter-fill);
    color: var(--diff-marker);
  }
  .dab-diff-add .dab-diff-number:first-child,
  .dab-diff-del .dab-diff-number:first-child {
    box-shadow: inset 3px 0 0 var(--diff-marker);
  }
  .dab-diff-add .dab-diff-sign,
  .dab-diff-del .dab-diff-sign {
    color: var(--diff-marker);
  }
  .dab-diff-context .dab-diff-text {
    color: var(--dsw-alias-label-secondary);
  }
  .dab-diff-empty {
    background: var(--diff-empty-fill);
  }
  .dab-review-selector {
    flex: 0 1 auto;
    min-width: 0;
  }
  .dab-review-selector-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dab-review-selector-btn {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    box-sizing: border-box;
    max-width: 100%;
    height: 28px;
    padding: 0 6px 0 8px;
    border: 0;
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: var(--dsw-alias-label-primary);
    cursor: pointer;
    font: inherit;
    font-size: 12px;
    line-height: 20px;
  }
  .dab-review-selector-btn[aria-expanded='true'] {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  @media (hover: hover) {
    .dab-review-selector-btn:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
  }
  .dab-review-selector-btn svg {
    display: block;
    flex: none;
  }
  .dab-review-menu-item {
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    min-width: 0;
  }
  .dab-review-menu-path {
    min-width: 0;
    overflow: hidden;
    line-height: 20px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dab-review-menu-counts,
  .dab-review-counts {
    display: inline-flex;
    flex: none;
    gap: 6px;
    align-items: center;
    font-family: var(--ds-font-family-code);
    font-size: 12px;
    line-height: 20px;
    color: var(--dsw-alias-label-tertiary);
  }
  .dab-review-counts {
    min-width: 0;
    margin-right: auto;
  }
  .dab-review-tools {
    display: inline-flex;
    flex: none;
    gap: 2px;
    align-items: center;
    margin-left: auto;
  }
  .dab-review-tool {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 6px;
    border: 0;
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: var(--dsw-alias-label-secondary);
    cursor: pointer;
  }
  .dab-review-tool svg {
    width: 15px;
    height: 15px;
  }
  @media (hover: hover) {
    .dab-review-tool:hover:not(:disabled) {
      color: var(--dsw-alias-label-primary);
      background: var(--dsw-alias-interactive-bg-hover);
    }
  }
  .dab-review-tool[aria-pressed='true'] .dab-review-compare-icon {
    transform: rotate(90deg);
  }
  .dab-review-tool:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .dab-mount-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .dab-settings-modal .dab-header {
    justify-content: flex-end;
    padding-bottom: 0;
    border: 0;
  }
  .dab-settings-page .dab-header {
    align-items: center;
  }
  .dab-card.dab-list {
    padding: 0;
    gap: 0;
  }
  .dab-list-item {
    padding: 10px 14px;
  }
  .dab-list-item + .dab-list-item,
  .dab-mount-row + .dab-mount-row {
    border-top: 0.5px solid var(--dsw-alias-border-l2);
  }
  .dab-list-item > .dab-actions,
  .dab-list-item > .dab-row-left,
  .dab-list-item > .dab-inline-form,
  .dab-list-item > .dab-oauth-box,
  .dab-list-item > .dab-dir-browser,
  .dab-list-item > .dab-model-chips {
    margin-top: 6px;
  }
  .dab-engine-settings-row,
  .dab-inline-form {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .dab-engine-settings-row {
    flex-wrap: wrap;
  }
  .dab-account-label {
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dab-probe-passive,
  .dab-restart-note {
    margin-top: 6px;
  }
  .dab-engine-settings-row .dab-toggle-label {
    flex: 0 0 auto;
    min-width: 116px;
    white-space: nowrap;
  }
  .dab-engine-settings-row .dab-menu-select {
    min-width: 0;
    max-width: min(100%, 240px);
  }
  .dab-menu-select-trigger {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-width: 0;
    height: 28px;
    padding: 0 10px;
    border: 0.5px solid var(--dsw-alias-border-l3);
    border-radius: var(--dsw-radius-sm);
    background: var(--dsw-alias-bg-module-platform);
    color: var(--dsw-alias-label-primary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .dab-menu-select-trigger span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dab-menu-select-trigger svg {
    flex: none;
  }
  .dab-menu-select-trigger:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  @media (hover: hover) {
    .dab-menu-select-trigger:hover:not(:disabled) {
      background: var(--dsw-alias-interactive-bg-hover);
    }
  }
  .dab-engine-settings-row .dab-link-btn {
    margin-inline-start: auto;
    flex-shrink: 0;
  }
  .dab-inline-form > .dab-field,
  .dab-inline-form > .dab-input-grow {
    flex: 1 1 auto;
    min-width: 0;
  }
  .dab-inline-form > button {
    flex-shrink: 0;
    align-self: flex-end;
  }
  .dab-toggle-label {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    user-select: none;
  }
  .dab-settings-disclosure {
    align-self: start;
    font-weight: 500;
  }
  .dab-advanced > [hidden],
  .dab-host-mounts > [hidden] {
    display: none;
  }
  .dab-host-mounts > .dab-mount-list {
    margin-top: 6px;
    gap: 4px;
  }
  .dab-host-mounts .dab-dir-browser,
  .dab-advanced .dab-dir-browser {
    border: 0;
    padding: 0;
  }
  .dab-mount-row {
    padding: 5px 0;
  }
  .dab-mount-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .dab-probe-ok,
  .dab-probe-error {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .dab-probe-ok {
    color: var(--dsw-alias-state-success-primary);
  }
  .dab-probe-error {
    margin-top: 6px;
    color: var(--dsw-alias-state-error-primary);
    overflow-wrap: anywhere;
  }
  .dab-warning {
    color: var(--dsw-alias-state-warn-label);
  }
  .dab-quota-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 8px;
    padding: 8px 10px;
    border-radius: var(--dsw-radius-md);
    background: var(--dsw-alias-bg-layer-1);
    border: 0.5px solid var(--dsw-alias-border-l2);
  }
  .dab-quota-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .dab-quota-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .dab-quota-refresh-btn.dab-quota-refresh-btn {
    min-width: 24px;
    width: 24px;
    height: 24px;
    padding: 0;
  }
  .dab-quota-groups {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .dab-quota-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .dab-quota-group-label {
    font-size: 11.5px;
    font-weight: 500;
    color: var(--dsw-alias-label-secondary);
  }
  .dab-quota-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(168px, 1fr));
    gap: 8px 14px;
  }
  .dab-quota-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .dab-quota-item-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    line-height: 16px;
  }
  .dab-quota-window-label {
    color: var(--dsw-alias-label-secondary);
    white-space: nowrap;
  }
  .dab-quota-pct {
    font-size: 12px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--dsw-alias-label-primary);
    white-space: nowrap;
  }
  .dab-quota-pct[data-level='warn'] {
    color: var(--dsw-alias-state-warn-label);
  }
  .dab-quota-pct[data-level='low'] {
    color: var(--dsw-alias-state-error-primary);
  }
  .dab-quota-track {
    position: relative;
    width: 100%;
    height: 4px;
    border-radius: var(--dsw-radius-xs);
    background: var(--dsw-alias-border-l2);
    overflow: hidden;
  }
  .dab-quota-fill {
    height: 100%;
    border-radius: var(--dsw-radius-xs);
    background: var(--dsw-alias-state-business-primary);
    transition: width 0.2s ease;
  }
  .dab-quota-fill[data-level='warn'] {
    background: var(--dsw-alias-state-warn-primary);
  }
  .dab-quota-fill[data-level='low'] {
    background: var(--dsw-alias-state-error-primary);
  }
  .dab-quota-reset {
    font-size: 11px;
    line-height: 15px;
    color: var(--dsw-alias-label-tertiary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dab-quota-status {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 6px;
    font-size: 12px;
    color: var(--dsw-alias-label-tertiary);
  }
  .dab-menu-select-trigger:focus-visible,
  .dab-crumb-btn:focus-visible,
  .dab-dir-name-btn:focus-visible,
  .dab-link-btn:focus-visible,
  .dab-oauth-open-link:focus-visible,
  .dab-oauth-link:focus-visible,
  .dab-review-selector-btn:focus-visible,
  .dab-review-tool:focus-visible {
    outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    outline-offset: 1px;
  }
`;

let styleUsers = 0;
let styleElement = null;

function acquireStyle() {
  if (typeof document === 'undefined') return () => {};
  if (!styleElement) {
    styleElement = document.createElement('style');
    styleElement.dataset.plugin = 'dsh-agent-bridge';
    styleElement.dataset.pluginCss = STYLE_ID;
    styleElement.textContent = CSS;
    document.head.appendChild(styleElement);
  }
  styleUsers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseStyle();
  };
}

function releaseStyle() {
  if (styleUsers === 0 || --styleUsers > 0) return;
  styleElement?.remove();
  styleElement = null;
}

module.exports = { STYLE_ID, CSS, acquireStyle, releaseStyle };
