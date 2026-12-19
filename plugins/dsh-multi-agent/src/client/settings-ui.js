// GENERATED FILE — DO NOT EDIT DIRECTLY.
// Source modules: src/client/modules/*.cjs
// Rebuild with:   node scripts/build-client.mjs

window.__ModuleLoader__.load({
  id: "dsh-multi-agent",
  factory: (hostRequire) => {
    const __modules = Object.create(null);
    const __cache = Object.create(null);

    function __resolveLocalId(id) {
      if (typeof id !== 'string' || !id.startsWith('./')) return null;
      if (__modules[id]) return id;
      if (!id.endsWith('.cjs') && __modules[id + '.cjs']) return id + '.cjs';
      return null;
    }

    function __localRequire(id) {
      const localId = __resolveLocalId(id);
      if (!localId) return hostRequire(id);
      if (__cache[localId]) return __cache[localId].exports;
      const mod = { exports: {} };
      __cache[localId] = mod;
      __modules[localId](__localRequire, mod, mod.exports);
      return mod.exports;
    }

    // --- module: ./file-paths.cjs ---
    __modules["./file-paths.cjs"] = function (require, module, exports) {
      'use strict';

      function normalizeDisplayPath(value, isRemote = false) {
        return !isRemote && typeof value === 'string' && /^\/[a-z]:[\\/]/i.test(value)
          ? value.slice(1).replace(/\\/g, '/')
          : value;
      }

      function parseFileLinkUrl(rawUrl) {
        if (typeof rawUrl !== 'string' || /[\0\r\n]/.test(rawUrl)) return null;
        const match = rawUrl.match(/^file:\/\/(?:localhost)?(\/[^#?]*)(?:#(.*))?$/i);
        if (!match) return null;
        let decoded;
        try { decoded = decodeURIComponent(match[1]); } catch { return null; }
        if (/[\0\r\n]/.test(decoded) || /^[\\/]{2}/.test(decoded)) return null;

        let prefix = '/';
        if (/^\/[a-z]:[\\/]/i.test(decoded)) {
          if (decoded.slice(3).includes(':')) return null;
          prefix = decoded[1].toUpperCase() + ':/';
          decoded = decoded.slice(3).replace(/\\/g, '/');
        }
        const parts = [];
        for (const part of decoded.split('/')) {
          if (part === '..') parts.pop();
          else if (part && part !== '.') parts.push(part);
        }

        let lineStart = null;
        let lineEnd = null;
        if (match[2] !== undefined) {
          const fragment = match[2].match(/^L(\d+)(?:C(\d+))?(?:-L(\d+)(?:C(\d+))?)?$/);
          if (!fragment) return null;
          const valid = fragment.slice(1).every((part) => {
            const value = Number(part);
            return part === undefined || (Number.isSafeInteger(value) && value > 0);
          });
          if (!valid) return null;
          lineStart = Number(fragment[1]);
          lineEnd = fragment[3] === undefined ? null : Number(fragment[3]);
          if (lineEnd !== null && lineEnd < lineStart) return null;
        }
        return { path: prefix + parts.join('/'), lineStart, lineEnd };
      }

      module.exports = { normalizeDisplayPath, parseFileLinkUrl };
    };

    // --- module: ./file-preview.cjs ---
    __modules["./file-preview.cjs"] = function (require, module, exports) {
      'use strict';

      const React = require('react');
      const { Fragment, useCallback, useEffect, useMemo, useRef, useState } = React;
      const { jsx, jsxs } = require('react/jsx-runtime');
      const {
        Button,
        FileTypeIcon,
        IconCheckOutlineRegular,
        IconCopyOutlineRegular,
        IconNowrapFillRegular,
        IconRefreshOutlineRegular,
        IconWrapFillRegular,
        PathLabel,
        Tooltip,
        languageForPath,
        useClipboardCopy,
        useCodeHighlighter,
      } = require('@deepseek-ai/dsh-client-ui-primitives');
      const { apiCall, basenameOfPath } = require('./api.cjs');
      const { useBridgeI18n } = require('./i18n.cjs');
      const { parseFileLinkUrl } = require('./file-paths.cjs');

      const REMOTE_FILE_TAB_ID = 'dsh-multi-agent:remote-file';
      const REMOTE_FILE_TAB_KIND = 'agent-bridge-remote-file';
      const REMOTE_FILE_PREFIX = 'dsh-resource://agent-bridge-remote-file/session/';
      const LOCAL_FILE_PREFIX = 'dsh-resource://file/session/';

      function isWindowsStylePath(value) {
        return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\');
      }

      function isAbsoluteWorkspacePath(filePath) {
        return filePath.startsWith('/') || isWindowsStylePath(filePath);
      }

      function encodeAddressSegment(segment) {
        return encodeURIComponent(segment).replace(/%3A/gi, ':');
      }

      function encodeAddressPath(filePath) {
        return filePath.split('/').map(encodeAddressSegment).join('/');
      }

      function relativizeToCwd(filePath, cwd) {
        if (!filePath || !cwd) return filePath || '';
        const normFile = String(filePath).replace(/\\/g, '/');
        const normRoot = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '');
        if (!normRoot) return normFile;
        if (isWindowsStylePath(normRoot)) {
          const lowerFile = normFile.toLowerCase();
          const lowerRoot = normRoot.toLowerCase();
          if (lowerFile.startsWith(lowerRoot + '/')) return normFile.slice(normRoot.length + 1);
          return normFile;
        }
        if (normFile.startsWith(normRoot + '/')) return normFile.slice(normRoot.length + 1);
        return normFile;
      }

      function localFileAddress(sessionId, cwd, filePath) {
        const normalized = String(filePath || '').replace(/\\/g, '/');
        if (!isAbsoluteWorkspacePath(normalized)) {
          const clean = normalized.replace(/^(?:\.\/)+/, '');
          return LOCAL_FILE_PREFIX + encodeAddressSegment(sessionId) + '/' + encodeAddressPath(clean);
        }
        const relative = relativizeToCwd(normalized, cwd);
        const target = relative !== normalized ? relative : normalized;
        return LOCAL_FILE_PREFIX + encodeAddressSegment(sessionId) + '/' + encodeAddressPath(target);
      }

      function remoteFileAddress(sessionId, filePath) {
        const normalized = String(filePath || '').replace(/\\/g, '/');
        return REMOTE_FILE_PREFIX + encodeAddressSegment(sessionId) + '/' + encodeAddressPath(normalized);
      }

      function parseRemoteFileAddress(address) {
        if (typeof address !== 'string' || !address.startsWith(REMOTE_FILE_PREFIX)) return undefined;
        const end = address.search(/[?#]/);
        const body = address.slice(REMOTE_FILE_PREFIX.length, end === -1 ? undefined : end);
        const slash = body.indexOf('/');
        if (slash <= 0 || slash === body.length - 1) return undefined;
        try {
          const sessionId = decodeURIComponent(body.slice(0, slash));
          const segments = body.slice(slash + 1).split('/').map(decodeURIComponent);
          const path = segments.join('/');
          if (!sessionId || !path) return undefined;
          return { sessionId, path };
        } catch {
          return undefined;
        }
      }

      function buildDiffLabels(t) {
        return {
          codeLabel: t('code.label'),
          wrapLabel: t('code.wrap'),
          unwrapLabel: t('code.unwrap'),
          copy: t('common.copy'),
          copied: t('common.copied'),
          collapse: t('common.collapse'),
          collapseAria: t('code.collapseAria'),
          expand: (hidden) => t('code.expand', { hidden }),
          expandAria: (hidden) => t('code.expandAria', { hidden }),
        };
      }

      function buildReadLabels(t) {
        return { ...buildDiffLabels(t), window: (shown, total) => t('code.window', { shown, total }) };
      }

      function buildTerminalLabels(t) {
        return {
          commandLine: (line) => t('terminal.commandLine', { line }),
          signal: (signal) => t('terminal.signal', { signal }),
          exitCode: (code) => t('tool.exit', { code }),
          noExitCode: t('terminal.noExitCode'),
          running: t('tool.statusRunning'),
          failed: t('tool.statusFailed'),
          done: t('tool.statusCompleted'),
          copy: t('common.copy'),
          copied: t('common.copied'),
          noOutput: t('terminal.noOutput'),
          collapseAria: t('code.collapseAria'),
          collapse: t('common.collapse'),
          expandAria: (hidden) => t('code.expandAria', { hidden }),
          expand: (hidden) => t('code.expand', { hidden }),
        };
      }

      function openLocalOrRemoteFile({ file, openFile, openRemoteFile }) {
        if (!file?.path) return;
        if (file.isRemote) {
          openRemoteFile?.(file);
        } else if (typeof openFile === 'function') {
          openFile(file.path, file.lineStart ? { line: file.lineStart } : undefined);
        }
      }

      function createFileLinkInterceptor({ onOpenRemoteFile } = {}) {
        const scopes = new WeakMap();
        const scopeOf = (element) => element?.closest?.('[data-conversation-scroll]') || element?.closest?.('[data-chat-flow]');
        let remoteHandler = onOpenRemoteFile || null;

        return {
          setRemoteHandler(handler) {
            remoteHandler = handler || null;
          },
          openRemote(file) {
            remoteHandler?.(file);
          },
          track(element, context) {
            const scope = scopeOf(element);
            if (!scope) return;
            const markers = scopes.get(scope) || new Set();
            scopes.set(scope, markers);
            markers.add(context);
            return () => markers.delete(context);
          },
          onClick(event) {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey) return;
            const anchor = (event.target?.nodeType === 1 ? event.target : event.target?.parentElement)?.closest?.('a[href]');
            const href = anchor?.getAttribute('href');
            const scope = scopeOf(anchor);
            if (!scope || !/^file:/i.test(href || '')) return;
            event.preventDefault();
            event.stopPropagation();
            const ref = parseFileLinkUrl(href);
            let context;
            for (let current = scope; current && !context; current = scopeOf(current.parentElement)) {
              context = Array.from(scopes.get(current) || []).at(-1);
            }
            if (!ref || !context) return;
            openLocalOrRemoteFile({
              file: { ...ref, sessionId: context.sessionId, isRemote: context.isRemote },
              openFile: context.openFile,
              openRemoteFile: remoteHandler,
            });
          },
        };
      }

      function remoteFileTabDefinition() {
        return {
          id: REMOTE_FILE_TAB_ID,
          kind: REMOTE_FILE_TAB_KIND,
          patterns: ['dsh-resource://agent-bridge-remote-file/**'],
          priority: 'extension',
          canOpen: (address) => parseRemoteFileAddress(address) !== undefined,
          title: (address) => {
            const parsed = parseRemoteFileAddress(address);
            return parsed ? (basenameOfPath(parsed.path) || parsed.path) : address;
          },
        };
      }

      function RemoteFileTabTitle({ useTabInfo }) {
        const { tab } = useTabInfo();
        return jsxs(Fragment, {
          children: [
            jsx(FileTypeIcon, { path: tab.title, size: 16, className: 'dab-sidebar-title-icon' }),
            tab.title,
          ],
        });
      }

      function RemoteFileTab({ useTabInfo }) {
        const { t } = useBridgeI18n();
        const { tab } = useTabInfo();
        const { navigation, signal } = tab;
        const parsed = useMemo(() => parseRemoteFileAddress(tab.contentId), [tab.contentId]);
        const targetLine = typeof navigation?.params?.line === 'number' && navigation.params.line >= 1
          ? navigation.params.line
          : undefined;
        const [wrap, setWrap] = useState(false);
        const [reloadNonce, setReloadNonce] = useState(0);
        const [result, setResult] = useState(null);
        const [markedLine, setMarkedLine] = useState(null);
        const bodyRef = useRef(null);
        const scrolledRevisionRef = useRef(-1);

        const reload = useCallback(() => {
          setResult(null);
          setReloadNonce((n) => n + 1);
        }, []);

        useEffect(() => {
          if (typeof tab.actions?.bindCommands !== 'function') return;
          return tab.actions.bindCommands({ refresh: reload });
        }, [tab.actions, reload]);

        useEffect(() => {
          if (!parsed?.path || !parsed?.sessionId) {
            setResult({ errorKey: 'preview.error.request' });
            return;
          }
          const controller = new AbortController();
          const onTabAbort = () => controller.abort();
          signal?.addEventListener?.('abort', onTabAbort, { once: true });
          setResult(null);
          void apiCall('files/read', {
            sessionId: parsed.sessionId,
            path: parsed.path,
            ...(targetLine ? { lineStart: targetLine } : {}),
          }, { signal: controller.signal }).then(
            (data) => { if (!controller.signal.aborted) setResult(data); },
            (error) => { if (!controller.signal.aborted) setResult({ error: error.message }); },
          );
          return () => {
            controller.abort();
            signal?.removeEventListener?.('abort', onTabAbort);
          };
        }, [parsed?.sessionId, parsed?.path, targetLine, reloadNonce, signal]);

        const filePath = result?.path || parsed?.path || '';
        const displayPath = result?.displayPath || filePath || t('preview.title');
        const content = result?.content || '';
        const rawLines = useMemo(
          () => (content ? content.replace(/\r?\n$/, '').split(/\r?\n/) : []),
          [content]
        );
        const firstLine = result?.firstLine ?? 1;
        const lines = useMemo(
          () => rawLines.map((text, index) => ({ number: firstLine + index, text })),
          [rawLines, firstLine]
        );
        const highlighter = useCodeHighlighter(languageForPath(filePath));
        const highlighted = useMemo(
          () => (lines.length ? highlighter(lines.map((line) => line.text).join('\n')) : undefined),
          [lines, highlighter]
        );
        const copy = useClipboardCopy(filePath);

        useEffect(() => {
          if (!targetLine || !lines.length || !bodyRef.current) return;
          const rev = navigation?.revision ?? 0;
          if (scrolledRevisionRef.current === rev) return;
          const row = bodyRef.current.querySelector('[data-line-number="' + targetLine + '"]');
          if (!row) return;
          scrolledRevisionRef.current = rev;
          row.scrollIntoView?.({ block: 'center' });
          setMarkedLine(targetLine);
          const timer = setTimeout(() => setMarkedLine((prev) => (prev === targetLine ? null : prev)), 2200);
          return () => clearTimeout(timer);
        }, [targetLine, lines.length, navigation?.revision]);

        const errorMessage = result?.error || (result?.errorKey && t(result.errorKey));
        const lineOutOfRange = Boolean(
          result?.ok && !result.binary && targetLine
          && (targetLine < firstLine || targetLine > (lines.length ? firstLine + lines.length - 1 : 0))
        );

        return jsxs('div', {
          className: 'dab-rfile-root',
          'data-agent-bridge-remote-file': filePath,
          children: [
            jsxs('div', {
              className: 'dab-rfile-header',
              children: [
                jsx('div', {
                  className: 'dab-rfile-path',
                  children: jsx(PathLabel, { path: displayPath }),
                }),
                result?.hostLabel && jsx('span', { className: 'dab-rfile-host', children: result.hostLabel }),
                jsxs('span', {
                  className: 'dab-review-tools',
                  children: [
                    jsx(Tooltip, {
                      label: t(wrap ? 'review.nowrap' : 'review.wrap'),
                      side: 'bottom',
                      delayMs: 500,
                      children: jsx('button', {
                        type: 'button',
                        className: 'dab-review-tool',
                        'aria-pressed': wrap,
                        'aria-label': t('review.wrapAria'),
                        onClick: () => setWrap((v) => !v),
                        children: wrap ? jsx(IconNowrapFillRegular, {}) : jsx(IconWrapFillRegular, {}),
                      }),
                    }),
                    jsx(Tooltip, {
                      label: t(copy.copied ? 'common.copied' : 'preview.copyPath'),
                      side: 'bottom',
                      delayMs: 500,
                      children: jsx('button', {
                        type: 'button',
                        className: 'dab-review-tool',
                        disabled: !filePath,
                        'aria-label': t('preview.copyPath'),
                        onClick: copy.onCopy,
                        children: copy.copied ? jsx(IconCheckOutlineRegular, {}) : jsx(IconCopyOutlineRegular, {}),
                      }),
                    }),
                    jsx(Tooltip, {
                      label: t('common.refresh'),
                      side: 'bottom',
                      delayMs: 500,
                      children: jsx('button', {
                        type: 'button',
                        className: 'dab-review-tool',
                        'aria-label': t('common.refresh'),
                        onClick: reload,
                        children: jsx(IconRefreshOutlineRegular, {}),
                      }),
                    }),
                  ],
                }),
              ],
            }),
            !result && jsx('p', { className: 'dab-diff-status', role: 'status', children: t('preview.loading') }),
            errorMessage && jsxs('div', {
              className: 'dab-diff-status',
              children: [
                jsx('span', { children: errorMessage }),
                jsx(Button, { size: 'sm', onClick: reload, children: t('preview.retry') }),
              ],
            }),
            result?.binary && jsx('p', { className: 'dab-diff-status', children: t('preview.binary') }),
            result?.ok && !result.binary && !lines.length && firstLine === 1 && jsx('p', {
              className: 'dab-diff-status',
              children: t('preview.empty'),
            }),
            result?.ok && !result.binary && lines.length > 0 && jsxs('div', {
              ref: bodyRef,
              className: 'dab-rfile-body',
              'data-rfile-wrap': wrap || undefined,
              children: [
                result.truncated && jsx('p', { className: 'dab-diff-note', children: t('preview.truncated') }),
                lineOutOfRange && jsx('p', {
                  className: 'dab-diff-note',
                  children: t('preview.lineUnavailable', { line: targetLine }),
                }),
                lines.map((line, index) => {
                  const spans = highlighted?.[index];
                  return jsxs('div', {
                    className: 'dab-rfile-line' + (markedLine === line.number ? ' dab-rfile-line-target' : ''),
                    'data-line-number': line.number,
                    children: [
                      jsx('span', { className: 'dab-diff-number', children: line.number }),
                      jsx('span', {
                        className: 'dab-diff-text',
                        children: spans === undefined
                          ? line.text
                          : spans.map((span, spanIdx) => jsx('span', { style: span.style, children: span.text }, spanIdx)),
                      }),
                    ],
                  }, line.number);
                }),
              ],
            }),
          ],
        });
      }

      module.exports = {
        REMOTE_FILE_TAB_ID,
        REMOTE_FILE_TAB_KIND,
        localFileAddress,
        relativizeToCwd,
        remoteFileAddress,
        parseRemoteFileAddress,
        remoteFileTabDefinition,
        RemoteFileTabTitle,
        RemoteFileTab,
        buildDiffLabels,
        buildReadLabels,
        buildTerminalLabels,
        openLocalOrRemoteFile,
        createFileLinkInterceptor,
      };
    };

    // --- module: ./styles.cjs ---
    __modules["./styles.cjs"] = function (require, module, exports) {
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
    };

    // --- module: ./api.cjs ---
    __modules["./api.cjs"] = function (require, module, exports) {
      "use strict";

      const { localizedError } = require("./i18n.cjs");

      async function apiCall(endpoint, body, options) {
        const url = 'api/agent-bridge/' + endpoint.replace(/^\/+/, '');
        const baseHeaders = body === undefined ? {} : { 'content-type': 'application/json' };
        const extraHeaders = options?.headers && typeof options.headers === 'object' ? options.headers : {};
        const init = {
          method: body === undefined ? 'GET' : 'POST',
          credentials: 'same-origin',
          headers: { ...baseHeaders, ...extraHeaders },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(options?.signal ? { signal: options.signal } : {}),
        };
        const res = await fetch(url, init);
        let data = null;
        try {
          data = await res.json();
        } catch {
          throw localizedError('api.invalidResponse', { status: res.status });
        }
        if (!res.ok || !data?.ok) {
          if (data?.errorKey) throw localizedError(data.errorKey, data.errorParams);
          if (data?.error) throw new Error(data.error);
          throw localizedError('api.requestFailed', { status: res.status });
        }
        return data;
      }

      function splitProxyAndExtraEnv(envObj) {
        const env = envObj && typeof envObj === 'object' ? envObj : {};
        const proxyUrl = env.HTTPS_PROXY || env.HTTP_PROXY || '';
        const extraLines = [];
        for (const [k, v] of Object.entries(env)) {
          if (k === 'HTTP_PROXY' || k === 'HTTPS_PROXY' || k === 'NO_PROXY') continue;
          extraLines.push(k + '=' + v);
        }
        return {
          proxyUrl,
          noProxy: env.NO_PROXY || '',
          extraEnvText: extraLines.join('\n'),
        };
      }

      function mergeProxyAndExtraEnv(proxyUrl, noProxy, extraEnvText) {
        const out = {};
        for (const line of String(extraEnvText || '').split(/\r?\n/)) {
          const t = line.trim();
          if (!t || t.startsWith('#')) continue;
          const eq = t.indexOf('=');
          if (eq <= 0) continue;
          const k = t.slice(0, eq).trim();
          const v = t.slice(eq + 1).trim();
          if (k && v) out[k] = v;
        }
        const p = String(proxyUrl || '').trim();
        if (p) {
          out.HTTP_PROXY = p;
          out.HTTPS_PROXY = p;
          out.NO_PROXY = String(noProxy || '').trim() || 'localhost,127.0.0.1,::1';
        }
        return out;
      }

      async function copyToClipboard(text) {
        const { writeClipboard } = require('@deepseek-ai/dsh-client-ui-primitives');
        const ok = await writeClipboard(text);
        if (!ok) throw localizedError('common.copyFailed');
        return true;
      }

      function buildPosixCrumbs(posixPath) {
        const clean = String(posixPath || '/').trim() || '/';
        if (clean === '/') return [{ name: '/', path: '/' }];
        const parts = clean.split('/').filter(Boolean);
        const crumbs = [{ name: '/', path: '/' }];
        let acc = '';
        for (const seg of parts) {
          acc += '/' + seg;
          crumbs.push({ name: seg, path: acc });
        }
        return crumbs;
      }

      function basenameOfPath(p) {
        if (!p) return '';
        const trimmed = String(p).replace(/[\\/]+$/, '');
        if (!trimmed) return p;
        const parts = trimmed.split(/[\\/]/);
        return parts[parts.length - 1] || trimmed;
      }

      const LOCAL_VIRTUAL_ROOT = '__DRIVES__';

      function isDirectoryPickerUnavailableError(err) {
        const msg = String(err?.message || err || '');
        return /directory-picker\/unavailable|needs the browse capability|serves\s+["']?native["']?/i.test(msg);
      }

      module.exports = {
        apiCall,
        splitProxyAndExtraEnv,
        mergeProxyAndExtraEnv,
        copyToClipboard,
        buildPosixCrumbs,
        basenameOfPath,
        LOCAL_VIRTUAL_ROOT,
        isDirectoryPickerUnavailableError,
      };
    };

    // --- module: ./i18n.cjs ---
    __modules["./i18n.cjs"] = function (require, module, exports) {
      'use strict';

      const React = require('react');
      const { useState, useEffect } = React;

      const I18N_NAMESPACE = 'dsh-multi-agent';

      const ZH_DICT = {
        'nav.title': '外部 Agent',
        'common.cancel': '取消',
        'common.close': '关闭',
        'common.refresh': '刷新',
        'common.save': '保存',
        'common.saving': '保存中…',
        'common.create': '创建',
        'common.select': '选中',
        'common.open': '打开',
        'common.opening': '打开中…',
        'common.home': '主目录',
        'common.parentDir': '上一级',
        'common.goUp': '返回上一级',
        'common.jump': '跳转',
        'common.editPath': '编辑路径',
        'common.browse': '浏览',
        'common.loading': '读取中…',
        'common.local': '本机',
        'common.thisPc': '此电脑',
        'common.systemPicker': '系统选择',
        'common.systemPickerTitle': '使用系统原生文件夹窗口选择',
        'common.showHidden': '显示隐藏目录',
        'common.hiddenDirs': '隐藏目录',
        'common.newFolder': '新建文件夹',
        'common.newFolderPlaceholder': '新文件夹名称',

        // Tool rows
        'tool.defaultLabel': '工具调用',
        'tool.sectionCommand': '命令',
        'tool.sectionInput': '输入',
        'tool.sectionOutput': '输出',
        'tool.sectionError': '错误',
        'tool.statusRunning': '运行中',
        'tool.statusFailed': '失败',
        'tool.statusCompleted': '已完成',
        'tool.openSubagent': '打开子对话',
        'tool.subagent.name': '子对话',
        'tool.subagent.model': '目标与模型',
        'tool.subagent.status': '状态',
        'tool.subagent.delivery': '结果投递',
        'tool.subagent.delivery.parent': '返回父对话',
        'tool.subagent.delivery.caller': '返回调用方',
        'tool.subagent.autoNotify': '完成后自动通知',
        'tool.subagent.noAutoNotify': '完成后不自动通知',
        'tool.search.paths': '{shown} 个路径',
        'tool.search.pathsTruncated': '显示 {shown} / 共 {total} 个路径',
        'tool.search.matches': '{shown} 处匹配 · {files} 个文件',
        'tool.search.matchesTruncated': '显示 {shown} / 共 {total} 处匹配 · {files} 个文件',
        'tool.search.noResults': '无结果',
        'tool.search.collapse': '收起结果',
        'tool.search.expand': '展开其余 {hidden} 行',
        'tool.web.sourcesTruncated': '来源列表已截断',
        'tool.web.http': 'HTTP',
        'tool.web.contentTruncated': '网页内容已截断',
        'tool.web.footnotes': '脚注',

        // BTW native action dock
        'btw.branchBadge': '旁问',
        'btw.branchHint': '可将结论填入原对话、直接发回或转为独立会话',
        'btw.insertToMain': '填入原对话',
        'btw.insertToMainTitle': '将旁问结论填入原对话输入框，发送前可编辑',
        'btw.sendToMain': '直接发回',
        'btw.sendToMainTitle': '将旁问结论发回原对话并继续讨论',
        'btw.promote': '转为独立会话',
        'btw.promoteTitle': '带着当前上下文新建一条独立主对话',
        'btw.working': '处理中…',

        // Directory modal
        'dirModal.title': '选择工作区目录',
        'dirModal.addSsh': '添加 SSH 主机',
        'dirModal.localPathPlaceholder': '输入本机绝对路径，例如 D:\\workspace',
        'dirModal.remotePathPlaceholder': '输入远端路径，例如 /home/user/project',
        'dirModal.loadingLocal': '正在读取本机目录…',
        'dirModal.loadingRemote': '正在通过 SSH 读取 {host} 目录…',
        'dirModal.emptyLocal': '当前目录下没有子文件夹，可直接点击右下角「打开」添加当前目录。',
        'dirModal.emptyRemote': '当前远端目录下没有子文件夹，可直接点击右下角「挂载并打开」。',
        'dirModal.mountAndOpen': '挂载并打开',
        'dirModal.mounting': '挂载中…',
        'dirModal.workspaceName': '工作区名称',

        // Remote browser defaults
        'remoteBrowser.empty': '当前远端目录下没有子文件夹。',
        'remoteBrowser.loading': '正在通过 SSH 读取远端目录…',

        // Host workspace mounts
        'mounts.count': '工作区（{count}）',
        'mounts.addBtn': '+ 挂载',
        'mounts.displayName': '工作区名称（可选）',
        'mounts.pathPlaceholder': '输入远端绝对路径（如 /home/user/project 或 ~/work）',
        'mounts.submitBtn': '挂载到工作区',
        'mounts.notInSidebar': '未在侧栏',
        'mounts.anchorMissing': '锚点目录缺失',
        'mounts.reattach': '重新挂载',
        'mounts.reattaching': '重挂中…',
        'mounts.remove': '卸载',
        'mounts.confirmRemove': '确认卸载',
        'mounts.localAnchorLabel': '本地锚点：',

        // Settings header & major headings
        'settings.restartDsh': '重启 DSH',
        'settings.confirmRestart': '确认重启',
        'settings.restarting': '正在重启…',
        'settings.sectionEngines': '引擎与模型',
        'settings.sectionHosts': '主机',
        'settings.addSshHost': '+ 添加 SSH 主机',

        'host.sshConfig': '从本机 ~/.ssh/config 选择远端主机',
        'host.rescan': '重新扫描',
        'host.filter': '筛选主机',
        'host.filterPlaceholder': '输入别名或 IP 快速搜索…',
        'host.remoteProxy': '远端 HTTP 代理（可选）',
        'host.proxyPlaceholder': '留空直连，或如 http://127.0.0.1:1080',
        'host.missingSshConfig': '未找到 ~/.ssh/config，可手动添加。',
        'host.noMatches': '没有匹配的 SSH 主机。',
        'host.added': '已添加',
        'host.adding': '添加中…',
        'host.add': '添加',
        'host.manual': '▸ 手动输入 SSH 地址',
        'host.hideManual': '▾ 收起手动输入',
        'host.hideGit': '隐藏 Git 主机',
        'host.target': 'SSH 地址（user@host 或别名）',
        'host.targetPlaceholder': '例如：ubuntu@10.0.0.12',
        'host.optionalName': '显示名（可选）',
        'host.useTargetName': '留空使用 SSH 地址',
        'host.agCli': 'Antigravity CLI 路径（可选）',
        'host.autoDetect': '留空自动检测',
        'host.remoteLoginDir': '远端独立登录目录（可选）',
        'host.useSeparateDir': '留空使用独立登录目录',
        'host.addAndProbe': '添加并探测',
        'host.name': '显示名称',
        'host.namePlaceholder': '主机显示名',
        'host.osIcon': '系统图标',
        'host.detect': '自动检测',
        'host.proxy': 'HTTP 代理（可选）',
        'host.cxCli': 'Codex CLI 路径（可选）',
        'host.noProxy': 'NO_PROXY（可选）',
        'host.agLoginDir': 'Antigravity 独立登录目录（可选）',
        'host.cxLoginDir': 'Codex 独立登录目录（可选）',
        'host.useLocalRoot': '留空跟随本机缓存根目录',
        'host.env': '环境变量（每行 KEY=VALUE）',
        'host.jumpHost': '跳板 {host}',
        'host.showGit': '显示 Git 主机（{count}）',
        'host.edit': '主机设置 · {host}',
        'host.settings': '主机设置',
        'host.remove': '移除',
        'host.confirmRemove': '确认移除',
        'host.removed': '已移除主机及其工作区挂载',
        'host.legacyStorage': '旧版共享路径',
        'host.upgradeStorage': '升级登录存储',
        'host.upgradeHint': '将现有登录数据复制到独立目录，保留旧目录。',
        'host.upgraded': '已升级登录存储',
        'host.localAgCli': 'Antigravity CLI 路径（可选）',
        'host.probe': '探测',
        'host.probing': '探测中…',
        'host.probeOk': '探测通过',
        'host.probeFailed': '探测失败',
        'host.cliNotFound': '未检测到本地 CLI',
        'common.copy': '复制',
        'common.copied': '已复制',
        'common.copyFailed': '复制失败',
        'common.expand': '展开',
        'common.collapse': '收起',
        'auth.loggedIn': '已登录',
        'auth.loggedOut': '未登录',
        'auth.logoutDone': '已退出登录',
        'auth.logoutWarning': '已退出登录 · {detail}',
        'auth.pending': '等待授权',
        'auth.manage': '管理登录',
        'auth.login': '登录',
        'auth.relogin': '重新登录',
        'auth.logout': '退出登录',
        'auth.confirmLogout': '确认退出登录',
        'auth.browserOauth': '浏览器 OAuth',
        'auth.deviceCode': '设备码',
        'auth.copyCode': '复制授权码',
        'auth.copyLink': '复制链接',
        'auth.securitySettings': 'ChatGPT 安全设置',
        'auth.openPage': '打开授权页',
        'auth.openAndSignIn': '1. 打开授权页并登录。',
        'auth.deviceSteps': '在 ChatGPT 安全设置启用设备码登录，再打开授权页输入设备码。',
        'auth.pasteCallback': '2. 粘贴跳转后的完整回调 URL。',
        'auth.pasteCode': '2. 粘贴回调 URL 或授权码。',
        'auth.autoCallback': '2. 登录会自动完成。在其他设备上登录时，请粘贴完整回调 URL。',
        'auth.callbackUrl': '回调 URL',
        'auth.callbackOrCode': '回调 URL 或授权码',
        'auth.submit': '完成登录',
        'auth.codexCompleted': '{host} 的 Codex 已登录',
        'settings.defaultModel': '{engine} 默认模型',
        'settings.effort': '{engine} 思考强度',
        'settings.modelCount': '模型 {visible}/{total}',
        'settings.keepModel': '至少保留一个可见模型',
        'settings.showAllModels': '全部显示',
        'settings.saved': '已保存',
        'settings.savedDeferred': '已保存，将在当前运行中的任务结束后生效',
        'settings.native': '跨引擎子对话',
        'settings.nativeHint': '允许引擎创建和管理跨引擎子对话。',
        'settings.nativeUnavailable': '当前配置未提供原生子对话服务。',
        'settings.automation': '自动化',
        'settings.automationHint': '允许引擎管理定时任务和后台任务。',
        'settings.pluginTools': '插件工具桥接',
        'settings.pluginToolsHint': '将选中的 DSH 自定义插件工具通过 MCP 桥接给外部引擎；在 DSH 启停插件时自动同步。',
        'settings.pluginToolsUnavailable': '当前配置未提供 DSH 工具注册服务。',
        'settings.pluginToolsSummary': '已选 {selected}/{total} 插件',
        'settings.pluginToolsSummaryWithTools': '已选 {selected}/{total} 插件 · {tools} 工具',
        'settings.pluginToolsEmpty': '当前未检测到可桥接的 DSH 自定义插件工具。',
        'settings.pluginToolsSelectHint': '点击下方插件即可选择额外桥接其工具。',
        'settings.pluginToolsSelectAll': '全选',
        'settings.pluginToolsClear': '清空',
        'settings.pluginToolsInactive': '{name}（已停用）',
        'settings.pluginToolsInactiveHint': '该插件当前未在 DSH 中启用；重新启用后会自动同步，点击可移除选择。',
        'settings.refreshFailed': '刷新失败：{detail}',
        'settings.noSshHosts': '尚未添加 SSH 主机。',
        'settings.advanced': '高级设置',
        'settings.storage': '本机缓存与独立登录根目录',
        'settings.restoreDefault': '恢复默认',
        'settings.copyStorage': '复制登录数据与缓存到新目录（保留原目录）',
        'settings.cliPaths': '默认 CLI 路径',
        'settings.sidebarEntry': '在左侧导航栏显示快捷入口',
        'settings.maintenance': '诊断与维护',
        'settings.version': '版本 {version}',
        'settings.dataDir': '数据目录',
        'settings.reclaim': '释放空闲进程',
        'settings.reclaimed': '已释放空闲进程',
        'settings.restartWarning': '重启期间连接会暂时中断。',
        'settings.restartActive': '重启会中断 {count} 个正在运行的任务。',
        'settings.restartSending': '正在请求重启…',
        'settings.restartWaiting': '正在等待 DSH 重启…',
        'settings.restartTimeout': '等待 DSH 重启超时，请手动刷新页面。',
        'settings.restartUnavailable.tty': '交互式终端启动暂不支持页面内自动重启，请在终端手动重启 DSH。',
        'settings.restartUnavailable.electron': '桌面版不支持进程内自动重启，请退出并重新打开应用。',
        'settings.restartUnavailable.systemd': '当前由 systemd 托管，请使用 systemctl restart 重启服务。',
        'settings.restartUnavailable.container': '容器环境中请通过容器管理器重启 DSH。',
        'settings.restartUnavailable.supervisor': '当前由进程管理器托管，请通过进程管理器重启 DSH。',
        'settings.restartUnavailable.debugger': '检测到附加的调试器，已禁用页面内自动重启。',
        'settings.restartUnavailable.missing_entrypoint': '无法定位 DSH 启动入口脚本，请手动重启。',
        'effort.minimal': '极低',
        'effort.low': '低',
        'effort.medium': '中',
        'effort.high': '高',
        'effort.xhigh': '极高',
        'effort.max': '最高',
        'effort.ultra': '极致',
        'mounts.remotePath': '远端目录',
        'mounts.added': '已挂载工作区',
        'mounts.reattached': '已重新挂载工作区',
        'mounts.removed': '已卸载工作区',
        'mounts.anchorKept': '已卸载工作区，保留了本地锚点目录。',
        'dirModal.missingAnchor': '挂载成功，但未返回本地锚点路径。',
        'dirModal.root': '根目录',
        'api.storageControl': '缓存目录路径包含非法控制字符。',
        'api.storageDiskRoot': '请选择磁盘根目录下的子目录。',
        'api.storageHomeRoot': '请选择用户主目录下的子目录。',
        'api.activeTurnsMigrate': '当前有外部 Agent 任务正在运行，请待其结束后再迁移本地缓存目录。',
        'api.invalidResponse': '接口返回了无效响应（HTTP {status}）。',
        'api.requestFailed': '请求失败（HTTP {status}）。',
        'btw.promotedTitle': '独立旁问会话',
        'btw.emptyAnswer': '暂无可回传的旁问结论',
        'btw.inserted': '已填入原对话输入框',
        'btw.copiedAnswer': '已复制结论，可粘贴到原对话',
        'btw.sentBack': '已直接发回原对话',
        'btw.forkUnavailable': '当前 DSH 版本不支持创建独立会话',
        'btw.promoted': '已打开独立会话',
        'tool.cat.command': '运行命令',
        'tool.cat.read': '读取文件',
        'tool.cat.image': '读取图片',
        'tool.cat.edit': '编辑文件',
        'tool.cat.write': '写入文件',
        'tool.cat.search': '搜索',
        'tool.cat.glob': '查找文件',
        'tool.cat.web': '网页查询',
        'tool.cat.mcp': 'MCP 工具',
        'tool.cat.subagent': '子对话',
        'tool.cat.spawn': '创建子对话',
        'tool.cat.wait': '等待子对话',
        'tool.cat.message': '向子对话发消息',
        'tool.cat.targets': '查询可用目标',
        'tool.cat.children': '查询子对话',
        'tool.cat.schedule': '定时任务',
        'tool.cat.job': '后台任务',
        'tool.cat.ask': '向用户提问',
        'tool.exit': '退出码 {code}',
        'terminal.commandLine': '命令第 {line} 行',
        'terminal.signal': '信号 {signal}',
        'terminal.noExitCode': '无退出码',
        'terminal.noOutput': '无输出',
        'changes.title': '已编辑 {count} 个文件',
        'changes.singleTitle': '已编辑 {name}',
        'changes.added': '+{count}',
        'changes.deleted': '-{count}',
        'changes.preview': '在侧边栏预览',
        'changes.openReview': '在侧边栏查看本轮改动',
        'changes.viewDiff': '查看 {name} 的改动',
        'changes.all': '全部 {count} 个文件',
        'changes.expandAria': '展开全部 {count} 个改动文件',
        'changes.collapse': '收起',
        'changes.collapseAria': '收起改动文件列表',
        'review.title': '第 {turn} 轮改动',
        'review.selectFile': '选择要查看的文件',
        'review.split': '切换为左右对比',
        'review.unified': '切换为单栏对比',
        'review.splitAria': '左右对比',
        'review.wrap': '开启自动换行',
        'review.nowrap': '关闭自动换行',
        'review.wrapAria': '自动换行',
        'review.openFile': '在侧边栏打开整个文件',
        'review.openFileAria': '在侧边栏打开 {name}',
        'diff.missing': '这轮改动的内容已不可用',
        'diff.created': '本轮新建的文件',
        'diff.deleted': '本轮删除的文件',
        'diff.unchanged': '两侧内容相同',
        'diff.truncated': '仅显示部分改动。',
        'diff.truncatedCount': '只显示前 {count} 行',
        'code.label': '代码',
        'code.wrap': '自动换行',
        'code.unwrap': '取消自动换行',
        'code.collapseAria': '收起代码行',
        'code.expand': '展开 {hidden} 行',
        'code.expandAria': '展开隐藏的 {hidden} 行代码',
        'code.window': '显示 {shown} 行，共 {total} 行',
        'preview.title': '文件预览',
        'preview.copyPath': '复制路径',
        'preview.retry': '重试',
        'preview.loading': '正在读取文件…',
        'preview.binary': '二进制文件无法预览。',
        'preview.truncated': '仅显示文件开头的内容。',
        'preview.empty': '文件为空。',
        'preview.lineUnavailable': '预览中没有第 {line} 行。',
        'preview.error.origin': '远程文件请求来自未经信任的来源。',
        'preview.error.request': '文件路径或行号无效。',
        'preview.error.workspace': '当前会话的工作区不可用。',
        'preview.error.outside': '文件位于工作区之外。',
        'preview.error.missing': '找不到可预览的文件。',
        'preview.error.read': '无法读取文件。',
        'tool.action.spawn': '启动子代理',
        'tool.action.wait': '等待子代理完成',
        'tool.action.message': '向子代理发消息',
        'tool.action.targets': '查询可用目标',
        'tool.action.children': '查询运行中子代理',
        'tool.action.scheduleManage': '管理定时任务',
        'tool.action.scheduleCreate': '创建定时任务',
        'tool.action.scheduleList': '查询定时任务',
        'tool.action.scheduleUpdate': '更新定时任务',
        'tool.action.schedulePause': '暂停定时任务',
        'tool.action.scheduleResume': '恢复定时任务',
        'tool.action.scheduleDelete': '删除定时任务',
        'tool.action.scheduleRun': '立即触发定时任务',
        'tool.action.jobManage': '管理后台任务',
        'tool.action.jobStart': '启动后台监控',
        'tool.action.jobList': '查询后台任务',
        'tool.action.jobOutput': '读取后台输出',
        'tool.action.jobStop': '停止后台任务',
        'quota.group.codex': 'Codex',
        'quota.group.gemini': 'Gemini',
        'quota.group.thirdParty': 'Claude / GPT',
        'quota.window.5h': '5 小时',
        'quota.window.weekly': '周限额',
        'quota.window.custom': '限额',
        'quota.remaining': '剩余 {percent}%',
        'quota.usedTooltip': '已用 {used}% · 剩余 {remaining}%',
        'quota.resetIn': '{time}后重置',
        'quota.resetSoon': '即将重置',
        'quota.resetAtTooltip': '重置时间：{time}',
        'quota.resetCredits': '{count} 次重置',
        'quota.resetCreditsTitle': '账号有 {count} 次可用额度重置',
        'quota.creditsUnlimited': '无限额度',
        'quota.creditsBalance': '余额 {balance}',
        'quota.refresh': '刷新额度',
        'quota.loading': '正在读取额度…',
        'quota.unavailable': '暂无额度信息',
        'quota.failed': '读取额度失败',
        'quota.stale': '缓存',
        'quota.durationDaysHours': '{days}天{hours}小时',
        'quota.durationDays': '{days}天',
        'quota.durationHoursMins': '{hours}小时{mins}分',
        'quota.durationHours': '{hours}小时',
        'quota.durationMins': '{mins}分钟',
        'quota.durationLessMin': '不到 1 分钟',
      };

      const EN_DICT = {
        'nav.title': 'External Agents',
        'common.cancel': 'Cancel',
        'common.close': 'Close',
        'common.refresh': 'Refresh',
        'common.save': 'Save',
        'common.saving': 'Saving…',
        'common.create': 'Create',
        'common.select': 'Select',
        'common.open': 'Open',
        'common.opening': 'Opening…',
        'common.home': 'Home',
        'common.parentDir': 'Up',
        'common.goUp': 'Go to parent directory',
        'common.jump': 'Go',
        'common.editPath': 'Edit path',
        'common.browse': 'Browse',
        'common.loading': 'Loading…',
        'common.local': 'Local',
        'common.thisPc': 'This PC',
        'common.systemPicker': 'System picker',
        'common.systemPickerTitle': 'Choose directory with OS native dialog',
        'common.showHidden': 'Show hidden folders',
        'common.hiddenDirs': 'Hidden',
        'common.newFolder': 'New folder',
        'common.newFolderPlaceholder': 'New folder name',

        // Tool rows
        'tool.defaultLabel': 'Tool call',
        'tool.sectionCommand': 'Command',
        'tool.sectionInput': 'Input',
        'tool.sectionOutput': 'Output',
        'tool.sectionError': 'Error',
        'tool.statusRunning': 'Running',
        'tool.statusFailed': 'Failed',
        'tool.statusCompleted': 'Completed',
        'tool.openSubagent': 'Open child conversation',
        'tool.subagent.name': 'Child conversation',
        'tool.subagent.model': 'Target and model',
        'tool.subagent.status': 'Status',
        'tool.subagent.delivery': 'Result delivery',
        'tool.subagent.delivery.parent': 'Return to parent',
        'tool.subagent.delivery.caller': 'Return to caller',
        'tool.subagent.autoNotify': 'Notify automatically on completion',
        'tool.subagent.noAutoNotify': 'No automatic notification on completion',
        'tool.search.paths': 'Paths shown: {shown}',
        'tool.search.pathsTruncated': 'Showing {shown} of {total} paths',
        'tool.search.matches': 'Matches: {shown} · Files: {files}',
        'tool.search.matchesTruncated': 'Showing {shown} of {total} matches · Files: {files}',
        'tool.search.noResults': 'No results',
        'tool.search.collapse': 'Collapse results',
        'tool.search.expand': 'Show {hidden} more rows',
        'tool.web.sourcesTruncated': 'Source list truncated',
        'tool.web.http': 'HTTP',
        'tool.web.contentTruncated': 'Page content truncated',
        'tool.web.footnotes': 'Footnotes',

        // BTW native action dock
        'btw.branchBadge': 'Side conversation',
        'btw.branchHint': 'Insert the answer, send it back, or open a standalone conversation',
        'btw.insertToMain': 'Insert into main',
        'btw.insertToMainTitle': 'Insert the side conversation answer into the original draft',
        'btw.sendToMain': 'Send to main',
        'btw.sendToMainTitle': 'Send the side conversation answer to the original thread',
        'btw.promote': 'Promote to standalone',
        'btw.promoteTitle': 'Create a new standalone session with this context',
        'btw.working': 'Working…',

        // Directory modal
        'dirModal.title': 'Select Workspace Directory',
        'dirModal.addSsh': 'Add SSH Host',
        'dirModal.localPathPlaceholder': 'Enter local absolute path, e.g. D:\\workspace',
        'dirModal.remotePathPlaceholder': 'Enter remote path, e.g. /home/user/project',
        'dirModal.loadingLocal': 'Reading local directory…',
        'dirModal.loadingRemote': 'Reading {host} directory over SSH…',
        'dirModal.emptyLocal': 'No subfolders here. Click "Open" below to add this folder.',
        'dirModal.emptyRemote': 'No subfolders here. Click "Mount & Open" below to mount this path.',
        'dirModal.mountAndOpen': 'Mount & Open',
        'dirModal.mounting': 'Mounting…',
        'dirModal.workspaceName': 'Workspace name',

        // Remote browser defaults
        'remoteBrowser.empty': 'No subfolders in this remote directory.',
        'remoteBrowser.loading': 'Reading remote directory over SSH…',

        // Host workspace mounts
        'mounts.count': 'Workspaces ({count})',
        'mounts.addBtn': '+ Mount',
        'mounts.displayName': 'Workspace name (optional)',
        'mounts.pathPlaceholder': 'Remote absolute path (e.g. /home/user/project or ~/work)',
        'mounts.submitBtn': 'Mount workspace',
        'mounts.notInSidebar': 'Not in sidebar',
        'mounts.anchorMissing': 'Anchor missing',
        'mounts.reattach': 'Reattach',
        'mounts.reattaching': 'Reattaching…',
        'mounts.remove': 'Unmount',
        'mounts.confirmRemove': 'Confirm unmount',
        'mounts.localAnchorLabel': 'Local anchor: ',

        // Settings header & major headings
        'settings.restartDsh': 'Restart DSH',
        'settings.confirmRestart': 'Confirm restart',
        'settings.restarting': 'Restarting…',
        'settings.sectionEngines': 'Engines and models',
        'settings.sectionHosts': 'Hosts',
        'settings.addSshHost': '+ Add SSH Host',

        'host.sshConfig': 'Choose from ~/.ssh/config',
        'host.rescan': 'Rescan',
        'host.filter': 'Filter hosts',
        'host.filterPlaceholder': 'Search by alias or IP',
        'host.remoteProxy': 'Remote HTTP proxy (optional)',
        'host.proxyPlaceholder': 'Optional, e.g. http://127.0.0.1:1080',
        'host.missingSshConfig': 'No ~/.ssh/config found. Enter an SSH address below.',
        'host.noMatches': 'No matching SSH hosts.',
        'host.added': 'Added',
        'host.adding': 'Adding…',
        'host.add': 'Add',
        'host.manual': '▸ Enter SSH address',
        'host.hideManual': '▾ Hide manual entry',
        'host.hideGit': 'Hide Git hosts',
        'host.target': 'SSH address (user@host or alias)',
        'host.targetPlaceholder': 'e.g. ubuntu@10.0.0.12',
        'host.optionalName': 'Display name (optional)',
        'host.useTargetName': 'Defaults to the SSH address',
        'host.agCli': 'Antigravity CLI path (optional)',
        'host.autoDetect': 'Auto-detect if blank',
        'host.remoteLoginDir': 'Remote sign-in folder (optional)',
        'host.useSeparateDir': 'Leave blank to use a separate sign-in folder',
        'host.addAndProbe': 'Add and test',
        'host.name': 'Display name',
        'host.namePlaceholder': 'Host display name',
        'host.osIcon': 'System icon',
        'host.detect': 'Auto-detect',
        'host.proxy': 'HTTP proxy (optional)',
        'host.cxCli': 'Codex CLI path (optional)',
        'host.noProxy': 'NO_PROXY (optional)',
        'host.agLoginDir': 'Antigravity sign-in folder (optional)',
        'host.cxLoginDir': 'Codex sign-in folder (optional)',
        'host.useLocalRoot': 'Defaults to the local cache root',
        'host.env': 'Extra environment variables (one KEY=VALUE per line)',
        'host.jumpHost': 'Jump host {host}',
        'host.showGit': 'Show Git hosts ({count})',
        'host.edit': 'Host settings · {host}',
        'host.settings': 'Host settings',
        'host.remove': 'Remove',
        'host.confirmRemove': 'Confirm removal',
        'host.removed': 'Host and its workspace mounts removed',
        'host.legacyStorage': 'Legacy shared folder',
        'host.upgradeStorage': 'Upgrade sign-in storage',
        'host.upgradeHint': 'Copy existing sign-in data to a separate folder and keep the original.',
        'host.upgraded': 'Sign-in storage upgraded',
        'host.localAgCli': 'Antigravity CLI path (optional)',
        'host.probe': 'Test',
        'host.probing': 'Testing…',
        'host.probeOk': 'Test passed',
        'host.probeFailed': 'Test failed',
        'host.cliNotFound': 'CLI not detected locally',
        'common.copy': 'Copy',
        'common.copied': 'Copied',
        'common.copyFailed': 'Could not copy to clipboard',
        'common.expand': 'Expand',
        'common.collapse': 'Collapse',
        'auth.loggedIn': 'Signed in',
        'auth.loggedOut': 'Signed out',
        'auth.logoutDone': 'Signed out',
        'auth.logoutWarning': 'Signed out · {detail}',
        'auth.pending': 'Awaiting authorization',
        'auth.manage': 'Manage sign-in',
        'auth.login': 'Sign in',
        'auth.relogin': 'Sign in again',
        'auth.logout': 'Sign out',
        'auth.confirmLogout': 'Confirm sign-out',
        'auth.browserOauth': 'Browser OAuth',
        'auth.deviceCode': 'Device code',
        'auth.copyCode': 'Copy code',
        'auth.copyLink': 'Copy link',
        'auth.securitySettings': 'ChatGPT security settings',
        'auth.openPage': 'Open authorization page',
        'auth.openAndSignIn': '1. Open the authorization page and sign in.',
        'auth.deviceSteps': 'Enable device code sign-in in ChatGPT security settings, then enter the code on the authorization page.',
        'auth.pasteCallback': '2. Paste the full callback URL after the redirect.',
        'auth.pasteCode': '2. Paste the callback URL or authorization code.',
        'auth.autoCallback': '2. Sign-in completes automatically. If using another device, paste the full callback URL.',
        'auth.callbackUrl': 'Callback URL',
        'auth.callbackOrCode': 'Callback URL or authorization code',
        'auth.submit': 'Finish sign-in',
        'auth.codexCompleted': 'Codex signed in on {host}',
        'settings.defaultModel': 'Default model for {engine}',
        'settings.effort': 'Reasoning effort for {engine}',
        'settings.modelCount': 'Models {visible}/{total}',
        'settings.keepModel': 'Keep at least one model visible',
        'settings.showAllModels': 'Show all',
        'settings.saved': 'Saved',
        'settings.savedDeferred': 'Saved — applies after active tasks finish',
        'settings.native': 'Cross-engine child conversations',
        'settings.nativeHint': 'Let engines create and manage cross-engine child conversations.',
        'settings.nativeUnavailable': 'Native child conversations are unavailable in this profile.',
        'settings.automation': 'Automation',
        'settings.automationHint': 'Let engines manage schedules and background jobs.',
        'settings.pluginTools': 'Plugin tool bridge',
        'settings.pluginToolsHint': 'Bridge selected DSH custom plugin tools to external engines via MCP; syncs automatically when plugins are enabled or disabled.',
        'settings.pluginToolsUnavailable': 'DSH tool registry service is unavailable in this profile.',
        'settings.pluginToolsSummary': 'Plugins {selected}/{total}',
        'settings.pluginToolsSummaryWithTools': 'Plugins {selected}/{total} · {tools} tools',
        'settings.pluginToolsEmpty': 'No bridgeable DSH custom plugin tools detected.',
        'settings.pluginToolsSelectHint': 'Select plugins below to bridge their tools.',
        'settings.pluginToolsSelectAll': 'Select all',
        'settings.pluginToolsClear': 'Clear',
        'settings.pluginToolsInactive': '{name} (disabled)',
        'settings.pluginToolsInactiveHint': 'This plugin is currently disabled in DSH; re-enabling it syncs automatically, or click to deselect.',
        'settings.refreshFailed': 'Refresh failed: {detail}',
        'settings.noSshHosts': 'No SSH hosts yet.',
        'settings.advanced': 'Advanced settings',
        'settings.storage': 'Local cache and sign-in root',
        'settings.restoreDefault': 'Restore default',
        'settings.copyStorage': 'Copy sign-in data and cache to the new folder and keep the original',
        'settings.cliPaths': 'Default CLI paths',
        'settings.sidebarEntry': 'Show shortcut in the left sidebar',
        'settings.maintenance': 'Diagnostics and maintenance',
        'settings.version': 'Version {version}',
        'settings.dataDir': 'Data directory',
        'settings.reclaim': 'Release idle processes',
        'settings.reclaimed': 'Idle process cleanup completed',
        'settings.restartWarning': 'The connection will briefly drop during restart.',
        'settings.restartActive': 'Restarting will interrupt {count} active turns.',
        'settings.restartSending': 'Requesting restart…',
        'settings.restartWaiting': 'Waiting for DSH to restart…',
        'settings.restartTimeout': 'Timed out waiting for DSH. Refresh the page manually.',
        'settings.restartUnavailable.tty': 'In-app restart is unavailable in an interactive terminal; restart DSH from the terminal.',
        'settings.restartUnavailable.electron': 'In-app restart is unavailable in the desktop app; quit and reopen the app.',
        'settings.restartUnavailable.systemd': 'Managed by systemd; restart DSH with systemctl restart.',
        'settings.restartUnavailable.container': 'Running in a container; restart DSH via your container manager.',
        'settings.restartUnavailable.supervisor': 'Managed by a process supervisor; restart DSH through your supervisor.',
        'settings.restartUnavailable.debugger': 'In-app restart is disabled while a debugger is attached.',
        'settings.restartUnavailable.missing_entrypoint': 'Could not locate the DSH startup entrypoint; restart manually.',
        'effort.minimal': 'Minimal',
        'effort.low': 'Low',
        'effort.medium': 'Medium',
        'effort.high': 'High',
        'effort.xhigh': 'Extra high',
        'effort.max': 'Maximum',
        'effort.ultra': 'Ultra',
        'mounts.remotePath': 'Remote directory',
        'mounts.added': 'Workspace mounted',
        'mounts.reattached': 'Workspace reattached',
        'mounts.removed': 'Workspace unmounted',
        'mounts.anchorKept': 'Workspace unmounted. The local anchor directory was kept.',
        'dirModal.missingAnchor': 'The workspace mounted without a local anchor path.',
        'dirModal.root': 'Root',
        'api.storageControl': 'The cache path contains invalid control characters.',
        'api.storageDiskRoot': 'Choose a subfolder of the drive root.',
        'api.storageHomeRoot': 'Choose a subfolder of the home directory.',
        'api.activeTurnsMigrate': 'Wait for active external agent tasks to finish before migrating the local cache directory.',
        'api.invalidResponse': 'The API returned an invalid response (HTTP {status}).',
        'api.requestFailed': 'Request failed (HTTP {status}).',
        'btw.promotedTitle': 'Standalone side conversation',
        'btw.emptyAnswer': 'No side conversation answer to send back yet',
        'btw.inserted': 'Inserted into the original conversation draft',
        'btw.copiedAnswer': 'Answer copied. Paste it into the original conversation.',
        'btw.sentBack': 'Sent to the original conversation',
        'btw.forkUnavailable': 'This DSH version does not support creating a standalone session',
        'btw.promoted': 'Standalone session opened',
        'tool.cat.command': 'Run command',
        'tool.cat.read': 'Read file',
        'tool.cat.image': 'Read image',
        'tool.cat.edit': 'Edit file',
        'tool.cat.write': 'Write file',
        'tool.cat.search': 'Search',
        'tool.cat.glob': 'Find files',
        'tool.cat.web': 'Web lookup',
        'tool.cat.mcp': 'MCP tool',
        'tool.cat.subagent': 'Child conversation',
        'tool.cat.spawn': 'Start child conversation',
        'tool.cat.wait': 'Wait for child conversation',
        'tool.cat.message': 'Message child conversation',
        'tool.cat.targets': 'List available targets',
        'tool.cat.children': 'List child conversations',
        'tool.cat.schedule': 'Schedule',
        'tool.cat.job': 'Background job',
        'tool.cat.ask': 'Ask user',
        'tool.exit': 'Exit {code}',
        'terminal.commandLine': 'Command line {line}',
        'terminal.signal': 'Signal {signal}',
        'terminal.noExitCode': 'No exit code',
        'terminal.noOutput': 'No output',
        'changes.title': 'Edited {count} files',
        'changes.singleTitle': 'Edited {name}',
        'changes.added': '+{count}',
        'changes.deleted': '-{count}',
        'changes.preview': 'Preview in sidebar',
        'changes.openReview': 'Review this turn\'s changes in the sidebar',
        'changes.viewDiff': 'View changes to {name}',
        'changes.all': 'All {count} files',
        'changes.expandAria': 'Show all {count} changed files',
        'changes.collapse': 'Collapse',
        'changes.collapseAria': 'Collapse changed files',
        'review.title': 'Review · turn {turn}',
        'review.selectFile': 'Choose the file to review',
        'review.split': 'Switch to split view',
        'review.unified': 'Switch to unified view',
        'review.splitAria': 'Split view',
        'review.wrap': 'Enable line wrap',
        'review.nowrap': 'Disable line wrap',
        'review.wrapAria': 'Line wrap',
        'review.openFile': 'Open the whole file in the sidebar',
        'review.openFileAria': 'Open {name} in sidebar',
        'diff.missing': 'The contents of this turn\'s changes are no longer available',
        'diff.created': 'Created in this turn',
        'diff.deleted': 'Deleted in this turn',
        'diff.unchanged': 'Both sides hold the same lines',
        'diff.truncated': 'Showing part of the diff.',
        'diff.truncatedCount': 'Showing the first {count} lines',
        'code.label': 'Code',
        'code.wrap': 'Wrap lines',
        'code.unwrap': 'Unwrap lines',
        'code.collapseAria': 'Collapse code lines',
        'code.expand': 'Show {hidden} more lines',
        'code.expandAria': 'Show {hidden} hidden code lines',
        'code.window': 'Showing {shown} of {total} lines',
        'preview.title': 'File preview',
        'preview.copyPath': 'Copy path',
        'preview.retry': 'Retry',
        'preview.loading': 'Reading file...',
        'preview.binary': 'Binary file preview is unavailable.',
        'preview.truncated': 'Showing the beginning of the file.',
        'preview.empty': 'This file is empty.',
        'preview.lineUnavailable': 'Line {line} is outside this preview.',
        'preview.error.origin': 'The remote file request came from an untrusted origin.',
        'preview.error.request': 'The file path or line number is invalid.',
        'preview.error.workspace': 'This session has no available workspace.',
        'preview.error.outside': 'This file is outside the workspace.',
        'preview.error.missing': 'No previewable file was found.',
        'preview.error.read': 'Could not read the file.',
        'tool.action.spawn': 'Start child conversation',
        'tool.action.wait': 'Wait for child conversation',
        'tool.action.message': 'Message child conversation',
        'tool.action.targets': 'List available targets',
        'tool.action.children': 'List running child conversations',
        'tool.action.scheduleManage': 'Manage schedules',
        'tool.action.scheduleCreate': 'Create schedule',
        'tool.action.scheduleList': 'List schedules',
        'tool.action.scheduleUpdate': 'Update schedule',
        'tool.action.schedulePause': 'Pause schedule',
        'tool.action.scheduleResume': 'Resume schedule',
        'tool.action.scheduleDelete': 'Delete schedule',
        'tool.action.scheduleRun': 'Run schedule now',
        'tool.action.jobManage': 'Manage background jobs',
        'tool.action.jobStart': 'Start background job',
        'tool.action.jobList': 'List background jobs',
        'tool.action.jobOutput': 'Read job output',
        'tool.action.jobStop': 'Stop background job',
        'quota.group.codex': 'Codex',
        'quota.group.gemini': 'Gemini',
        'quota.group.thirdParty': 'Claude / GPT',
        'quota.window.5h': '5h',
        'quota.window.weekly': 'Weekly',
        'quota.window.custom': 'Limit',
        'quota.remaining': '{percent}% left',
        'quota.usedTooltip': '{used}% used · {remaining}% left',
        'quota.resetIn': 'Resets in {time}',
        'quota.resetSoon': 'Resets soon',
        'quota.resetAtTooltip': 'Resets at {time}',
        'quota.resetCredits': '{count} resets',
        'quota.resetCreditsTitle': '{count} rate-limit reset credit(s) available',
        'quota.creditsUnlimited': 'Unlimited',
        'quota.creditsBalance': 'Credits {balance}',
        'quota.refresh': 'Refresh quota',
        'quota.loading': 'Loading quota...',
        'quota.unavailable': 'Quota unavailable',
        'quota.failed': 'Failed to load quota',
        'quota.stale': 'Stale',
        'quota.durationDaysHours': '{days}d {hours}h',
        'quota.durationDays': '{days}d',
        'quota.durationHoursMins': '{hours}h {mins}m',
        'quota.durationHours': '{hours}h',
        'quota.durationMins': '{mins}m',
        'quota.durationLessMin': '<1m',
      };

      let localeRuntime = null;
      let boundTranslator = null;
      let localRevision = 0;
      const localListeners = new Set();

      function notifyListeners() {
        localRevision += 1;
        for (const fn of [...localListeners]) {
          try { fn(); } catch {}
        }
      }

      function interpolate(template, params) {
        let out = String(template || '');
        if (!params || typeof params !== 'object') return out;
        for (const [k, v] of Object.entries(params)) {
          out = out.split(`{${k}}`).join(String(v ?? ''));
        }
        return out;
      }

      function detectBrowserLocale() {
        try {
          const lang = String(
            (typeof navigator !== 'undefined' && (navigator.language || navigator.languages?.[0])) || 'en'
          ).toLowerCase();
          return lang.startsWith('zh') ? 'zh' : 'en';
        } catch {
          return 'en';
        }
      }

      function getActiveLocale() {
        if (!localeRuntime) return detectBrowserLocale();
        try {
          const snap = localeRuntime.getSnapshot?.() ?? localeRuntime.getLocale?.();
          const active = typeof snap === 'string' ? snap : snap?.active;
          return typeof active === 'string' && active.trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
        } catch {
          return 'en';
        }
      }

      /**
       * Bind to DSH's native `ctx.locale` service (registering bilingual `zh`/`en`
       * dictionaries into namespace `dsh-agent-bridge`). Returns an idempotent disposer.
       */
      function attachLocaleService(service) {
        if (!service || typeof service !== 'object') return () => {};
        const disposers = [];
        if (typeof service.register === 'function') {
          try {
            const dZh = service.register(I18N_NAMESPACE, 'zh', ZH_DICT);
            if (typeof dZh === 'function') disposers.push(dZh);
          } catch {}
          try {
            const dEn = service.register(I18N_NAMESPACE, 'en', EN_DICT);
            if (typeof dEn === 'function') disposers.push(dEn);
          } catch {}
        }
        localeRuntime = service;
        try {
          boundTranslator = service.bind?.(I18N_NAMESPACE) || null;
        } catch {
          boundTranslator = null;
        }
        if (typeof service.subscribe === 'function') {
          try {
            const unsub = service.subscribe(() => notifyListeners());
            if (typeof unsub === 'function') disposers.push(unsub);
          } catch {}
        }
        notifyListeners();

        let disposed = false;
        return () => {
          if (disposed) return;
          disposed = true;
          for (const fn of disposers) {
            try { fn(); } catch {}
          }
          if (localeRuntime === service) {
            localeRuntime = null;
            boundTranslator = null;
            notifyListeners();
          }
        };
      }

      function t(key, params) {
        if (typeof boundTranslator === 'function') {
          try {
            const resolved = boundTranslator(key, params);
            if (typeof resolved === 'string' && resolved && resolved !== key) {
              return resolved;
            }
          } catch {}
        }
        const active = getActiveLocale();
        const dict = active.startsWith('zh') ? ZH_DICT : EN_DICT;
        const tpl = Object.prototype.hasOwnProperty.call(dict, key)
          ? dict[key]
          : (Object.prototype.hasOwnProperty.call(EN_DICT, key) ? EN_DICT[key] : key);
        return interpolate(tpl, params);
      }

      // Earlier JSONL entries stored these built-in labels as display text.
      const builtinDefaultToolLabels = new Set([
        ZH_DICT['tool.defaultLabel'], EN_DICT['tool.defaultLabel'],
        '定时任务', '后台监控', '子代理', '运行命令', '读取图片', '读取', '编辑', '写入',
        '搜索文件内容', '查找文件', '网页搜索', '网页获取', '向用户提问', 'MCP 工具',
      ]);

      function isBuiltinDefaultToolLabel(label) {
        return builtinDefaultToolLabels.has(label);
      }

      // Earlier JSONL entries stored these native action descriptions as display text.
      const legacyToolActions = new Map(Object.entries(ZH_DICT)
        .filter(([key]) => key.startsWith('tool.action.'))
        .map(([key, value]) => [value, key]));

      function translateLegacyToolTarget(target) {
        const separator = target.indexOf(' · ');
        const head = separator < 0 ? target : target.slice(0, separator);
        const key = legacyToolActions.get(head);
        return key ? t(key) + (separator < 0 ? '' : target.slice(separator)) : target;
      }

      function localizedError(key, params) {
        return Object.assign(new Error(t(key, params)), { key, params });
      }

      function translateMessage(message) {
        if (message?.key) return t(message.key, message.params);
        return message?.message || String(message ?? '');
      }

      function useBridgeI18n() {
        const [, setTick] = useState(localRevision);
        useEffect(() => {
          const onChange = () => setTick((n) => n + 1);
          localListeners.add(onChange);
          return () => {
            localListeners.delete(onChange);
          };
        }, []);
        const locale = getActiveLocale();
        return { t, locale, isZh: locale.startsWith('zh') };
      }

      module.exports = {
        I18N_NAMESPACE,
        ZH_DICT,
        EN_DICT,
        attachLocaleService,
        getActiveLocale,
        t,
        localizedError,
        translateMessage,
        isBuiltinDefaultToolLabel,
        translateLegacyToolTarget,
        useBridgeI18n,
      };
    };

    // --- module: ./icons.cjs ---
    __modules["./icons.cjs"] = function (require, module, exports) {
      'use strict';

      const jsx = require('react/jsx-runtime');

      function ExternalAgentIcon({ size = 16 }) {
        return jsx.jsxs('svg', {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          children: [
            jsx.jsx('rect', { x: 2, y: 2.5, width: 12, height: 4.5, rx: 1.5 }),
            jsx.jsx('rect', { x: 2, y: 9, width: 12, height: 4.5, rx: 1.5 }),
            jsx.jsx('circle', { cx: 4.5, cy: 4.75, r: 0.7, fill: 'currentColor', stroke: 'none' }),
            jsx.jsx('circle', { cx: 4.5, cy: 11.25, r: 0.7, fill: 'currentColor', stroke: 'none' }),
          ],
        });
      }

      function classifyOsPlatform(platform, hostType) {
        const raw = String(platform || '').trim().toLowerCase();
        if (/win32|windows|cygwin|msys|mingw/.test(raw)) return 'windows';
        if (/darwin|macos|mac\b|osx|apple/.test(raw)) return 'apple';
        if (/linux|ubuntu|debian|centos|fedora|arch|alpine|rhel|gnu/.test(raw)) return 'linux';
        if (hostType === 'local' && typeof navigator !== 'undefined') {
          const nav = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '').toLowerCase();
          if (nav.includes('win')) return 'windows';
          if (nav.includes('mac') || nav.includes('darwin')) return 'apple';
          if (nav.includes('linux')) return 'linux';
        }
        return 'server';
      }

      function OsIcon({ platform, hostType, size = 13.5, className = 'dab-host-icon' }) {
        const kind = classifyOsPlatform(platform, hostType);
        const baseProps = {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          className,
          'aria-hidden': 'true',
          'data-os-icon': kind,
          style: { flexShrink: 0, display: 'inline-block' },
        };

        if (kind === 'windows') {
          return jsx.jsxs('svg', {
            ...baseProps,
            fill: 'currentColor',
            children: [
              jsx.jsx('rect', { x: 1.75, y: 1.75, width: 5.5, height: 5.5, rx: 0.65 }),
              jsx.jsx('rect', { x: 8.75, y: 1.75, width: 5.5, height: 5.5, rx: 0.65 }),
              jsx.jsx('rect', { x: 1.75, y: 8.75, width: 5.5, height: 5.5, rx: 0.65 }),
              jsx.jsx('rect', { x: 8.75, y: 8.75, width: 5.5, height: 5.5, rx: 0.65 }),
            ],
          });
        }

        if (kind === 'apple') {
          return jsx.jsxs('svg', {
            ...baseProps,
            fill: 'currentColor',
            children: [
              jsx.jsx('path', {
                d: 'M10.15 1.35c-.72.08-1.56.52-2.04 1.12-.44.52-.82 1.32-.68 2.1.8.04 1.62-.42 2.08-1.02.44-.56.78-1.36.64-2.2Z',
              }),
              jsx.jsx('path', {
                d: 'M12.68 8.38c-.02-1.66 1.36-2.46 1.42-2.5-.78-1.14-1.98-1.3-2.4-1.32-1.02-.1-2 .6-2.52.6-.52 0-1.32-.58-2.18-.56-1.12.02-2.16.66-2.74 1.66-1.18 2.04-.3 5.06.84 6.72.56.82 1.22 1.72 2.1 1.68.84-.04 1.16-.54 2.18-.54s1.3.54 2.2.52c.9-.02 1.48-.82 2.02-1.64.64-.94.9-1.84.92-1.88-.02-.02-1.82-.7-1.84-2.74Z',
              }),
            ],
          });
        }

        if (kind === 'linux') {
          return jsx.jsx('svg', {
            ...baseProps,
            fill: 'currentColor',
            children: jsx.jsx('path', {
              fillRule: 'evenodd',
              clipRule: 'evenodd',
              d: 'M8 1.3C9.7 1.3 10.6 2.5 10.5 4.2C10.45 4.8 10.6 5.3 11.1 5.9C12.3 7.2 13.4 9.1 13.0 10.4C12.75 11.1 12.1 11.1 11.6 10.5C11.55 11.7 11.2 12.6 10.5 13.1C11.3 13.3 12.1 13.7 12.1 14.25C12.1 14.65 11.4 14.8 10.3 14.75C9.4 14.7 8.8 14.4 8.5 13.85C8.18 13.92 7.82 13.92 7.5 13.85C7.2 14.4 6.6 14.7 5.7 14.75C4.6 14.8 3.9 14.65 3.9 14.25C3.9 13.7 4.7 13.3 5.5 13.1C4.8 12.6 4.45 11.7 4.4 10.5C3.9 11.1 3.25 11.1 3.0 10.4C2.6 9.1 3.7 7.2 4.9 5.9C5.4 5.3 5.55 4.8 5.5 4.2C5.4 2.5 6.3 1.3 8 1.3ZM8 6.65C6.55 6.65 5.6 8.0 5.6 9.9C5.6 11.6 6.6 12.65 8 12.65C9.4 12.65 10.4 11.6 10.4 9.9C10.4 8.0 9.45 6.65 8 6.65ZM7.0 2.9A0.55 0.55 0 1 0 7.0 4.0A0.55 0.55 0 1 0 7.0 2.9ZM9.0 2.9A0.55 0.55 0 1 0 9.0 4.0A0.55 0.55 0 1 0 9.0 2.9ZM8 4.3L9.15 4.9L8 5.55L6.85 4.9Z',
            }),
          });
        }

        return jsx.jsxs('svg', {
          ...baseProps,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.45,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          children: [
            jsx.jsx('rect', { x: 1.75, y: 2.5, width: 12.5, height: 11, rx: 2 }),
            jsx.jsx('polyline', { points: '4.75,6.25 7.25,8.25 4.75,10.25' }),
            jsx.jsx('line', { x1: 8.75, y1: 10.25, x2: 11.25, y2: 10.25 }),
          ],
        });
      }

      function DriveOutlineIcon({ size = 15, className = 'dab-dir-icon' }) {
        return jsx.jsxs('svg', {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.35,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          className,
          'aria-hidden': 'true',
          children: [
            jsx.jsx('rect', { x: 2, y: 4, width: 12, height: 8, rx: 1.75 }),
            jsx.jsx('line', { x1: 2, y1: 9.25, x2: 14, y2: 9.25 }),
            jsx.jsx('circle', { cx: 11.5, cy: 10.65, r: 0.65, fill: 'currentColor', stroke: 'none' }),
          ],
        });
      }

      module.exports = {
        ExternalAgentIcon,
        classifyOsPlatform,
        OsIcon,
        DriveOutlineIcon,
      };
    };

    // --- module: ./native-menu-select.cjs ---
    __modules["./native-menu-select.cjs"] = function (require, module, exports) {
      'use strict';

      const { useEffect, useState } = require('react');
      const { jsx, jsxs } = require('react/jsx-runtime');
      const { IconChevronDownOutlineRegular, Menu } = require('@deepseek-ai/dsh-client-ui-primitives');

      function NativeMenuSelect({ label, items, selectedId, disabled, onSelect }) {
        const [open, setOpen] = useState(false);
        useEffect(() => {
          if (disabled) setOpen(false);
        }, [disabled]);
        const expanded = open && !disabled;
        return jsx(Menu, {
          className: 'dab-menu-select',
          open: expanded,
          onClose: () => setOpen(false),
          portal: true,
          align: 'end',
          dense: true,
          autoFocus: true,
          items,
          selectedId,
          onSelect: (id) => {
            setOpen(false);
            if (id !== selectedId) onSelect(id);
          },
          anchor: jsxs('button', {
            type: 'button',
            className: 'dab-menu-select-trigger',
            disabled,
            'aria-label': label,
            'aria-haspopup': 'menu',
            'aria-expanded': expanded,
            onClick: () => setOpen((value) => !value),
            children: [
              jsx('span', { children: items.find((item) => item.id === selectedId)?.label }),
              jsx(IconChevronDownOutlineRegular, { size: 12 }),
            ],
          }),
        });
      }

      module.exports = { NativeMenuSelect };
    };

    // --- module: ./hosts-ui.cjs ---
    __modules["./hosts-ui.cjs"] = function (require, module, exports) {
      "use strict";

      const React = require('react');
      const jsx = require('react/jsx-runtime');
      const { useState, useMemo, useEffect } = React;
      const {
        Button,
        Checkbox,
        IconCheckCircleOutlineRegular,
        IconChevronDownOutlineRegular,
        IconCloseCircleFillRegular,
        IconRefreshOutlineRegular,
        Input,
        Menu,
        Tag,
        Tooltip,
      } = require('@deepseek-ai/dsh-client-ui-primitives');
      const { copyToClipboard, splitProxyAndExtraEnv, mergeProxyAndExtraEnv } = require('./api.cjs');
      const { classifyOsPlatform, OsIcon } = require('./icons.cjs');

      const { HostMountsInline } = require('./mounts-section.cjs');
      const { NativeMenuSelect } = require('./native-menu-select.cjs');
      const { useBridgeI18n } = require('./i18n.cjs');

      function SshHostPicker({ sshConfig, defaultProxy, busyKey, onQuickAdd, onManualAdd, onRefreshSsh, onCancel }) {
        const { t } = useBridgeI18n();
        const [query, setQuery] = useState('');
        const [showGit, setShowGit] = useState(false);
        const [proxyUrl, setProxyUrl] = useState(defaultProxy === '[redacted]' ? '' : (defaultProxy || ''));
        const [manualMode, setManualMode] = useState(false);
        const [manualTarget, setManualTarget] = useState('');
        const [manualName, setManualName] = useState('');
        const [showAdvanced, setShowAdvanced] = useState(false);
        const [cliPath, setCliPath] = useState('');
        const [remoteAuthDir, setRemoteAuthDir] = useState('');

        const allHosts = sshConfig?.hosts || [];
        const gitCount = useMemo(() => allHosts.filter((h) => h.isGitHost).length, [allHosts]);
        const filtered = useMemo(() => {
          const q = query.trim().toLowerCase();
          return allHosts.filter((h) => {
            if (!showGit && h.isGitHost) return false;
            if (!q) return true;
            return (
              h.alias.toLowerCase().includes(q) ||
              (h.hostName || '').toLowerCase().includes(q) ||
              (h.user || '').toLowerCase().includes(q) ||
              (h.endpoint || '').toLowerCase().includes(q)
            );
          });
        }, [allHosts, showGit, query]);

        const buildEnvFromProxy = () => {
          const proxy = proxyUrl.trim();
          return mergeProxyAndExtraEnv(proxy === '[redacted]' ? '' : proxy, '', '');
        };

        const handleManualSubmit = (e) => {
          e.preventDefault();
          const target = manualTarget.trim();
          if (!target) return;
          onManualAdd({
            type: 'ssh',
            name: manualName.trim() || target,
            sshTarget: target,
            cliPaths: { antigravity: cliPath.trim() },
            remoteAuthDir: remoteAuthDir.trim(),
            env: buildEnvFromProxy(),
          });
        };

        return jsx.jsxs('div', {
          className: 'dab-card',
          'data-ssh-picker': 'true',
          style: { borderStyle: 'dashed' },
          children: [
            jsx.jsxs('div', {
              className: 'dab-row',
              children: [
                jsx.jsxs('div', {
                  children: [
                    jsx.jsx('div', { className: 'dab-host-name', children: t('host.sshConfig') }),
                  ],
                }),
                jsx.jsxs('div', {
                  className: 'dab-actions',
                  children: [
                    jsx.jsx(Button, {
                      size: 'sm',
                      variant: 'outline',
                      disabled: Boolean(busyKey),
                      onClick: onRefreshSsh,
                      children: t('host.rescan'),
                    }),
                    jsx.jsx(Button, {
                      size: 'sm',
                      variant: 'outline',
                      disabled: Boolean(busyKey),
                      onClick: onCancel,
                      children: t('common.close'),
                    }),
                  ],
                }),
              ],
            }),

            jsx.jsxs('div', {
              className: 'dab-grid',
              children: [
                jsx.jsxs('label', {
                  className: 'dab-field',
                  children: [
                    jsx.jsx('span', { className: 'dab-label', children: t('host.filter') }),
                    jsx.jsx(Input, {
                      value: query,
                      onChange: (e) => setQuery(e.target.value),
                      placeholder: t('host.filterPlaceholder'),
                    }),
                  ],
                }),
                jsx.jsxs('label', {
                  className: 'dab-field',
                  children: [
                    jsx.jsx('span', { className: 'dab-label', children: t('host.remoteProxy') }),
                    jsx.jsx(Input, {
                      className: 'dab-mono',
                      value: proxyUrl,
                      onChange: (e) => setProxyUrl(e.target.value),
                      placeholder: t('host.proxyPlaceholder'),
                    }),
                  ],
                }),
              ],
            }),

            !sshConfig?.exists
              ? jsx.jsx('div', {
                  className: 'dab-muted',
                  children: t('host.missingSshConfig'),
                })
              : filtered.length === 0
                ? jsx.jsx('div', {
                    className: 'dab-muted',
                    children: t('host.noMatches'),
                  })
                : jsx.jsx('div', {
                    className: 'dab-picker-list',
                    children: filtered.map((h) =>
                      jsx.jsxs('div', {
                        className: 'dab-picker-row',
                        'data-ssh-candidate': h.alias,
                        children: [
                          jsx.jsxs('div', {
                            className: 'dab-picker-meta',
                            children: [
                              jsx.jsxs('div', {
                                className: 'dab-row-left',
                                children: [
                                  jsx.jsx('span', { style: { fontWeight: 600 }, children: h.alias }),
                                  h.proxyJump && jsx.jsx(Tag, { tone: 'neutral', children: t('host.jumpHost', { host: h.proxyJump }) }),
                                  h.isGitHost && jsx.jsx(Tag, { tone: 'neutral', children: 'Git' }),
                                ],
                              }),
                              jsx.jsx('span', {
                                className: 'dab-muted dab-mono',
                                children: h.endpoint || h.alias,
                              }),
                            ],
                          }),
                          h.alreadyAdded
                            ? jsx.jsx(Tag, { tone: 'success', children: t('host.added') })
                            : jsx.jsx(Button, {
                                size: 'sm',
                                variant: 'primary',
                                disabled: Boolean(busyKey),
                                onClick: () => onQuickAdd({
                                  type: 'ssh',
                                  name: h.alias,
                                  sshTarget: h.alias,
                                  cliPaths: { antigravity: '' },
                                  remoteAuthDir: '',
                                  env: buildEnvFromProxy(),
                                }),
                                children: busyKey === 'add-host:' + h.alias ? t('host.adding') : t('host.add'),
                              }),
                        ],
                      }, h.alias)
                    ),
                  }),

            jsx.jsxs('div', {
              className: 'dab-row',
              children: [
                jsx.jsx('button', {
                  type: 'button',
                  className: 'dab-link-btn',
                  onClick: () => setManualMode((v) => !v),
                  children: manualMode ? t('host.hideManual') : t('host.manual'),
                }),
                gitCount > 0 && jsx.jsx('button', {
                  type: 'button',
                  className: 'dab-link-btn',
                  onClick: () => setShowGit((v) => !v),
                  children: showGit ? t('host.hideGit') : t('host.showGit', { count: gitCount }),
                }),
              ],
            }),

            manualMode && jsx.jsxs('form', {
              className: 'dab-advanced',
              onSubmit: handleManualSubmit,
              children: [
                jsx.jsxs('div', {
                  className: 'dab-grid',
                  children: [
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', { className: 'dab-label', children: t('host.target') }),
                        jsx.jsx(Input, {
                          className: 'dab-mono',
                          required: true,
                          value: manualTarget,
                          onChange: (e) => setManualTarget(e.target.value),
                          placeholder: t('host.targetPlaceholder'),
                        }),
                      ],
                    }),
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', { className: 'dab-label', children: t('host.optionalName') }),
                        jsx.jsx(Input, {
                          value: manualName,
                          onChange: (e) => setManualName(e.target.value),
                          placeholder: t('host.useTargetName'),
                        }),
                      ],
                    }),
                  ],
                }),
                jsx.jsx('button', {
                  type: 'button',
                  className: 'dab-link-btn',
                  onClick: () => setShowAdvanced((v) => !v),
                  children: showAdvanced ? '▾ ' + t('settings.advanced') : '▸ ' + t('settings.advanced'),
                }),
                showAdvanced && jsx.jsxs('div', {
                  className: 'dab-grid',
                  children: [
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', { className: 'dab-label', children: t('host.agCli') }),
                        jsx.jsx(Input, {
                          className: 'dab-mono',
                          value: cliPath,
                          onChange: (e) => setCliPath(e.target.value),
                          placeholder: t('host.autoDetect'),
                        }),
                      ],
                    }),
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', { className: 'dab-label', children: t('host.remoteLoginDir') }),
                        jsx.jsx(Input, {
                          className: 'dab-mono',
                          value: remoteAuthDir,
                          onChange: (e) => setRemoteAuthDir(e.target.value),
                          placeholder: t('host.useSeparateDir'),
                        }),
                      ],
                    }),
                  ],
                }),
                jsx.jsx('div', {
                  className: 'dab-actions',
                  children: jsx.jsx(Button, {
                    type: 'submit',
                    size: 'sm',
                    variant: 'primary',
                    disabled: Boolean(busyKey) || !manualTarget.trim(),
                    children: t('host.addAndProbe'),
                  }),
                }),
              ],
            }),
          ],
        });
      }

      function HostEditorForm({ initialHost, busy, onSave, onCancel }) {
        const { t } = useBridgeI18n();
        const isLocal = initialHost?.type === 'local';
        const initialEnv = useMemo(() => splitProxyAndExtraEnv(initialHost?.env), [initialHost]);
        const [name, setName] = useState(initialHost?.name || '');
        const [sshTarget, setSshTarget] = useState(initialHost?.sshTarget || '');
        const [platform, setPlatform] = useState(() => {
          const k = classifyOsPlatform(initialHost?.platform, 'ssh');
          return k === 'apple' ? 'darwin' : k === 'linux' ? 'linux' : '';
        });
        const [proxyUrl, setProxyUrl] = useState(initialEnv.proxyUrl);
        const [noProxy, setNoProxy] = useState(initialEnv.noProxy);
        const [extraEnvText, setExtraEnvText] = useState(initialEnv.extraEnvText);
        const [cliPath, setCliPath] = useState(initialHost?.cliPaths?.antigravity || '');
        const [codexCliPath, setCodexCliPath] = useState(initialHost?.cliPaths?.codex || '');
        const initAgAuthDir = initialHost?.authDirs?.antigravity || (isLocal ? (initialHost?.authDir || '') : (initialHost?.remoteAuthDir || ''));
        const initCxAuthDir = initialHost?.authDirs?.codex || '';
        const [agAuthDir, setAgAuthDir] = useState(initAgAuthDir);
        const [cxAuthDir, setCxAuthDir] = useState(initCxAuthDir);
        const [migrateDirs, setMigrateDirs] = useState(true);
        const [showAdvanced, setShowAdvanced] = useState(
          Boolean(cliPath || codexCliPath || agAuthDir || cxAuthDir || initialEnv.extraEnvText)
        );
        const authDirsChanged = agAuthDir.trim() !== initAgAuthDir.trim() || cxAuthDir.trim() !== initCxAuthDir.trim();

        const handleSubmit = (e) => {
          e.preventDefault();
          const env = mergeProxyAndExtraEnv(proxyUrl, noProxy, extraEnvText);
          if (proxyUrl === initialEnv.proxyUrl) {
            for (const key of ['HTTP_PROXY', 'HTTPS_PROXY']) {
              if (Object.hasOwn(initialHost.env || {}, key)) env[key] = initialHost.env[key];
              else delete env[key];
            }
            if (noProxy === initialEnv.noProxy && !initialEnv.noProxy) delete env.NO_PROXY;
          }
          const payload = {
            id: initialHost.id,
            type: isLocal ? 'local' : 'ssh',
            name: name.trim() || (isLocal ? 'Local' : sshTarget.trim()),
            cliPaths: {
              antigravity: cliPath.trim(),
              codex: codexCliPath.trim(),
            },
            authDirs: {
              antigravity: agAuthDir.trim(),
              codex: cxAuthDir.trim(),
            },
            env,
          };
          if (isLocal) {
            payload.authDir = '';
            if (authDirsChanged) {
              payload.migrateStorage = migrateDirs;
            }
          } else {
            payload.sshTarget = sshTarget.trim();
            payload.remoteAuthDir = '';
            payload.platform = platform;
          }
          onSave(payload);
        };

        return jsx.jsxs('form', {
          className: 'dab-card',
          onSubmit: handleSubmit,
          style: { borderStyle: 'dashed' },
          children: [
            jsx.jsx('div', {
              className: 'dab-host-name',
              children: t('host.edit', { host: initialHost.name }),
            }),
            jsx.jsxs('div', {
              className: 'dab-grid',
              children: [
                jsx.jsxs('label', {
                  className: 'dab-field',
                  children: [
                    jsx.jsx('span', { className: 'dab-label', children: t('host.name') }),
                    jsx.jsx(Input, {
                      value: name,
                      onChange: (e) => setName(e.target.value),
                      placeholder: isLocal ? t('common.local') : t('host.namePlaceholder'),
                    }),
                  ],
                }),
                !isLocal && jsx.jsxs('label', {
                  className: 'dab-field',
                  children: [
                    jsx.jsx('span', { className: 'dab-label', children: t('host.target') }),
                    jsx.jsx(Input, {
                      className: 'dab-mono',
                      required: true,
                      value: sshTarget,
                      onChange: (e) => setSshTarget(e.target.value),
                    }),
                  ],
                }),
                !isLocal && jsx.jsxs('div', {
                  className: 'dab-field',
                  children: [
                    jsx.jsx('span', { className: 'dab-label', children: t('host.osIcon') }),
                    jsx.jsx(NativeMenuSelect, {
                      label: t('host.osIcon'), selectedId: platform || 'auto', disabled: busy,
                      onSelect: (id) => setPlatform(id === 'auto' ? '' : id),
                      items: [
                        { id: 'auto', label: t('host.detect') },
                        { id: 'linux', label: 'Linux' },
                        { id: 'darwin', label: 'macOS' },
                      ],
                    }),
                  ],
                }),
                jsx.jsxs('label', {
                  className: 'dab-field',
                  children: [
                    jsx.jsx('span', { className: 'dab-label', children: t('host.proxy') }),
                    jsx.jsx(Input, {
                      className: 'dab-mono',
                      value: proxyUrl,
                      onChange: (e) => setProxyUrl(e.target.value),
                      placeholder: t('host.proxyPlaceholder'),
                    }),
                  ],
                }),
              ],
            }),

            jsx.jsx('button', {
              type: 'button',
              className: 'dab-link-btn',
              onClick: () => setShowAdvanced((v) => !v),
              children: showAdvanced
                ? '▾ ' + t('settings.advanced')
                : '▸ ' + t('settings.advanced'),
            }),

            showAdvanced && jsx.jsxs('div', {
              className: 'dab-advanced',
              children: [
                jsx.jsxs('div', {
                  className: 'dab-grid',
                  children: [
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', { className: 'dab-label', children: t('host.localAgCli') }),
                        jsx.jsx(Input, {
                          className: 'dab-mono',
                          value: cliPath,
                          onChange: (e) => setCliPath(e.target.value),
                          placeholder: t('host.autoDetect'),
                        }),
                      ],
                    }),
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', { className: 'dab-label', children: t('host.cxCli') }),
                        jsx.jsx(Input, {
                          className: 'dab-mono',
                          value: codexCliPath,
                          onChange: (e) => setCodexCliPath(e.target.value),
                          placeholder: t('host.autoDetect'),
                        }),
                      ],
                    }),
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', { className: 'dab-label', children: t('host.noProxy') }),
                        jsx.jsx(Input, {
                          className: 'dab-mono',
                          value: noProxy,
                          onChange: (e) => setNoProxy(e.target.value),
                          placeholder: 'localhost,127.0.0.1,::1',
                        }),
                      ],
                    }),
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', {
                          className: 'dab-label',
                          children: t('host.agLoginDir'),
                        }),
                        jsx.jsx(Input, {
                          className: 'dab-mono',
                          value: agAuthDir,
                          onChange: (e) => setAgAuthDir(e.target.value),
                          placeholder: isLocal
                            ? (initialHost.auth?.antigravity?.authDir || t('host.useLocalRoot'))
                            : (initialHost.remoteAuth?.antigravity?.currentDir || initialHost.auth?.antigravity?.authDir || ''),
                        }),
                      ],
                    }),
                    jsx.jsxs('label', {
                      className: 'dab-field',
                      children: [
                        jsx.jsx('span', {
                          className: 'dab-label',
                          children: t('host.cxLoginDir'),
                        }),
                        jsx.jsx(Input, {
                          className: 'dab-mono',
                          value: cxAuthDir,
                          onChange: (e) => setCxAuthDir(e.target.value),
                          placeholder: isLocal
                            ? (initialHost.auth?.codex?.authDir || t('host.useLocalRoot'))
                            : (initialHost.remoteAuth?.codex?.currentDir || initialHost.auth?.codex?.authDir || ''),
                        }),
                      ],
                    }),
                  ],
                }),
                isLocal && authDirsChanged && jsx.jsx(Checkbox, {
                  checked: migrateDirs,
                  label: t('settings.copyStorage'),
                  onChange: setMigrateDirs,
                }),
                jsx.jsxs('label', {
                  className: 'dab-field',
                  children: [
                    jsx.jsx('span', { className: 'dab-label', children: t('host.env') }),
                    jsx.jsx('textarea', {
                      className: 'dab-textarea',
                      value: extraEnvText,
                      onChange: (e) => setExtraEnvText(e.target.value),
                      placeholder: 'CUSTOM_VAR=value',
                    }),
                  ],
                }),
              ],
            }),

            jsx.jsxs('div', {
              className: 'dab-actions',
              children: [
                jsx.jsx(Button, {
                  type: 'submit',
                  size: 'sm',
                  variant: 'primary',
                  disabled: busy,
                  children: t('common.save'),
                }),
                jsx.jsx(Button, {
                  size: 'sm',
                  variant: 'outline',
                  disabled: busy,
                  onClick: onCancel,
                  children: t('common.cancel'),
                }),
              ],
            }),
          ],
        });
      }

      const { jsx: h, jsxs: hs } = jsx;
      const ENGINES = { antigravity: 'Antigravity', codex: 'Codex' };

      function hostButton(label, onClick, { tone = '', ...props } = {}) {
        return h(Button, {
          type: 'button',
          size: 'sm',
          variant: tone === 'primary' ? 'primary' : 'outline',
          className: tone === 'danger' ? 'dab-btn-danger' : undefined,
          children: label,
          onClick,
          ...props,
        });
      }

      function AuthFlow({ flow, id, host, busy, onSubmitLogin, onCancelLogin, onNotify }) {
        const { t } = useBridgeI18n();
        const [code, setCode] = useState('');
        const device = flow.kind === 'device_code';
        const autoCallback = id === 'codex' && (host.type === 'local' || flow.localRelayActive);
        const url = flow.verificationUrl || flow.authUrl;
        const callbackLabel = t(id === 'codex' ? 'auth.callbackUrl' : 'auth.callbackOrCode');
        const copy = async () => {
          try {
            await copyToClipboard(device ? flow.userCode : url);
            onNotify('ok', 'common.copied');
          } catch {
            onNotify('err', 'common.copyFailed');
          }
        };
        return hs('div', {
          className: 'dab-oauth-box',
          [device ? 'data-codex-device-flow' : id === 'codex' ? 'data-codex-oauth-flow' : 'data-oauth-flow']: flow.flowId,
          children: [
            h('div', { className: 'dab-muted', children: t(device ? 'auth.deviceSteps' : 'auth.openAndSignIn') }),
            hs('div', {
              className: 'dab-actions',
              children: [
                device && h('code', { className: 'dab-device-code', 'data-codex-user-code': '1', children: flow.userCode }),
                h('a', {
                  className: 'dab-oauth-open-link', href: url, target: '_blank', rel: 'noopener noreferrer',
                  children: t('auth.openPage'),
                }),
                hostButton(t(device ? 'auth.copyCode' : 'auth.copyLink'), copy),
                device && h('a', {
                  href: 'https://chatgpt.com/#settings/Security', target: '_blank', rel: 'noopener noreferrer',
                  className: 'dab-oauth-link', children: t('auth.securitySettings'),
                }),
                device && hostButton(t('common.cancel'), () => onCancelLogin(host.id, id, flow.flowId), { disabled: busy }),
              ],
            }),
            !device && h('div', {
              className: 'dab-muted',
              children: t(autoCallback ? 'auth.autoCallback' : id === 'codex' ? 'auth.pasteCallback' : 'auth.pasteCode'),
            }),
            !device && hs('form', {
              className: 'dab-inline-form',
              onSubmit: (event) => {
                event.preventDefault();
                if (!busy && code.trim()) return onSubmitLogin(host.id, id, flow.flowId, code.trim());
              },
              children: [
                h(Input, {
                  className: 'dab-input-grow dab-mono', value: code, disabled: busy,
                  placeholder: callbackLabel, 'aria-label': callbackLabel, onChange: (e) => setCode(e.target.value),
                }),
                hostButton(t('auth.submit'), undefined, {
                  type: 'submit', tone: 'primary', disabled: busy || !code.trim(),
                }),
                hostButton(t('common.cancel'), () => onCancelLogin(host.id, id, flow.flowId), { disabled: busy }),
              ],
            }),
          ],
        });
      }

      function formatQuotaDuration(ms, t) {
        if (!Number.isFinite(ms) || ms <= 0) return '';
        const totalMins = Math.floor(ms / 60000);
        if (totalMins < 1) return t('quota.durationLessMin');
        const days = Math.floor(totalMins / 1440);
        const hours = Math.floor((totalMins % 1440) / 60);
        const mins = totalMins % 60;
        if (days > 0) {
          return hours > 0
            ? t('quota.durationDaysHours', { days, hours })
            : t('quota.durationDays', { days });
        }
        if (hours > 0) {
          return mins > 0
            ? t('quota.durationHoursMins', { hours, mins })
            : t('quota.durationHours', { hours });
        }
        return t('quota.durationMins', { mins });
      }

      function formatExactResetTime(iso, locale) {
        if (!iso) return '';
        const ms = Date.parse(iso);
        if (!Number.isFinite(ms)) return '';
        try {
          return new Intl.DateTimeFormat(locale || undefined, {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          }).format(new Date(ms));
        } catch {
          return iso;
        }
      }

      function quotaLevel(remainingPercent) {
        const n = Number(remainingPercent);
        if (!Number.isFinite(n)) return 'ok';
        if (n <= 10) return 'low';
        if (n <= 30) return 'warn';
        return 'ok';
      }

      function HostEngineQuota({ hostId, engineId, quota, loading, busy, onRefreshQuota }) {
        const { t, locale } = useBridgeI18n();
        const refreshBtn = h(Tooltip, {
          label: t('quota.refresh'),
          side: 'top',
          delayMs: 250,
          portal: true,
          disabled: busy || loading,
          children: h(Button, {
            type: 'button',
            size: 'sm',
            variant: 'ghost',
            className: 'dab-quota-refresh-btn',
            disabled: busy || loading,
            'aria-label': t('quota.refresh'),
            'data-quota-refresh': hostId + ':' + engineId,
            onClick: () => onRefreshQuota?.(hostId, engineId, { force: true }),
            children: h(IconRefreshOutlineRegular, { size: 13 }),
          }),
        });

        if (loading && (!quota || quota.status !== 'ok')) {
          return hs('div', {
            className: 'dab-quota-status',
            'data-host-quota-loading': hostId + ':' + engineId,
            children: [h('span', { children: t('quota.loading') })],
          });
        }
        if (quota?.status === 'unauthenticated') return null;
        if (!quota) {
          return hs('div', {
            className: 'dab-quota-status',
            'data-host-quota': hostId + ':' + engineId,
            'data-quota-status': 'idle',
            children: [
              h('span', { children: t('quota.refresh') }),
              refreshBtn,
            ],
          });
        }

        if (quota.status !== 'ok' || !Array.isArray(quota.groups) || quota.groups.length === 0) {
          const label = quota.status === 'error' ? t('quota.failed') : t('quota.unavailable');
          return hs('div', {
            className: 'dab-quota-status',
            'data-host-quota': hostId + ':' + engineId,
            'data-quota-status': quota.status || 'unavailable',
            children: [
              h('span', { title: quota.error || undefined, children: label }),
              refreshBtn,
            ],
          });
        }

        const showGroupLabels = quota.groups.length > 1 || quota.groups.some((g) => g.id !== 'codex');
        const resetCredits = Number(quota.credits?.resetCreditsAvailable || 0);
        const creditsBalance = quota.credits?.hasCredits && !quota.credits?.unlimited && quota.credits?.balance && quota.credits.balance !== '0'
          ? quota.credits.balance
          : '';
        const nowMs = Date.now();

        return hs('div', {
          className: 'dab-quota-box',
          'data-host-quota': hostId + ':' + engineId,
          'data-quota-status': 'ok',
          children: [
            hs('div', {
              className: 'dab-quota-head',
              children: [
                hs('div', {
                  className: 'dab-quota-meta',
                  children: [
                    quota.plan && h(Tag, { tone: 'neutral', children: quota.plan }),
                    quota.credits?.unlimited && h(Tag, { tone: 'success', children: t('quota.creditsUnlimited') }),
                    creditsBalance && h(Tag, { tone: 'neutral', children: t('quota.creditsBalance', { balance: creditsBalance }) }),
                    resetCredits > 0 && h(Tooltip, {
                      label: t('quota.resetCreditsTitle', { count: resetCredits }),
                      side: 'top',
                      delayMs: 200,
                      portal: true,
                      children: h('span', {
                        children: h(Tag, { tone: 'success', children: t('quota.resetCredits', { count: resetCredits }) }),
                      }),
                    }),
                    quota.stale && h(Tooltip, {
                      label: quota.error || t('quota.failed'),
                      side: 'top',
                      delayMs: 200,
                      portal: true,
                      children: h('span', {
                        children: h(Tag, { tone: 'warning', children: t('quota.stale') }),
                      }),
                    }),
                  ],
                }),
                refreshBtn,
              ],
            }),
            h('div', {
              className: 'dab-quota-groups',
              children: quota.groups.map((group) => {
                const groupTitle = group.labelKey ? t(group.labelKey) : (group.label || group.id);
                return hs('div', {
                  className: 'dab-quota-group',
                  'data-quota-group': group.id,
                  children: [
                    showGroupLabels && h('div', { className: 'dab-quota-group-label', children: groupTitle }),
                    h('div', {
                      className: 'dab-quota-grid',
                      children: (group.windows || []).map((win) => {
                        const rawRem = Number(win.remainingPercent);
                        const rem = Number.isFinite(rawRem) ? Math.max(0, Math.min(100, Math.round(rawRem))) : 0;
                        const rawUsed = Number(win.usedPercent);
                        const used = Number.isFinite(rawUsed) ? Math.max(0, Math.min(100, Math.round(rawUsed))) : (100 - rem);
                        const level = quotaLevel(rem);
                        const winLabel = t('quota.window.' + (win.windowKind || 'custom'));
                        const resetMs = win.resetAt ? Date.parse(win.resetAt) : NaN;
                        const deltaMs = Number.isFinite(resetMs) ? (resetMs - nowMs) : NaN;
                        const resetText = Number.isFinite(deltaMs)
                          ? (deltaMs <= 0 ? t('quota.resetSoon') : t('quota.resetIn', { time: formatQuotaDuration(deltaMs, t) }))
                          : '';
                        const exactReset = win.resetAt ? formatExactResetTime(win.resetAt, locale) : '';
                        const itemTooltip = [
                          t('quota.usedTooltip', { used, remaining: rem }),
                          exactReset ? t('quota.resetAtTooltip', { time: exactReset }) : '',
                        ].filter(Boolean).join(' · ');
                        return hs('div', {
                          className: 'dab-quota-item',
                          'data-quota-window': win.id,
                          title: itemTooltip,
                          children: [
                            hs('div', {
                              className: 'dab-quota-item-top',
                              children: [
                                h('span', { className: 'dab-quota-window-label', children: winLabel }),
                                h('span', { className: 'dab-quota-pct', 'data-level': level, children: t('quota.remaining', { percent: rem }) }),
                              ],
                            }),
                            h('div', {
                              className: 'dab-quota-track',
                              role: 'progressbar',
                              'aria-valuenow': rem,
                              'aria-valuemin': 0,
                              'aria-valuemax': 100,
                              'aria-label': (showGroupLabels ? groupTitle + ' ' : '') + winLabel,
                              children: h('div', {
                                className: 'dab-quota-fill',
                                'data-level': level,
                                style: { width: rem + '%' },
                              }),
                            }),
                            resetText && h('div', { className: 'dab-quota-reset', children: resetText }),
                          ],
                        }, win.id);
                      }),
                    }),
                  ],
                }, group.id);
              }),
            }),
          ],
        });
      }

      function HostEngine({ id, host, busyKey, quotaLoading, onRefreshQuota, onTest, onStartLogin, onSubmitLogin, onCancelLogin, onLogout, onNotify }) {
        const { t } = useBridgeI18n();
        const [showLogin, setShowLogin] = useState(false);
        const [confirmLogout, setConfirmLogout] = useState(false);
        const [keyDraft, setKeyDraft] = useState(null);
        const auth = host.auth?.[id] || {};
        const flow = auth.activeFlow;
        const probe = host.lastProbes?.[id] || (id === 'antigravity' ? host.lastProbe : null);
        const busy = Boolean(busyKey);
        const isCodex = id === 'codex';
        useEffect(() => {
          if (busy || flow) setShowLogin(false);
        }, [busy, flow]);
        const resetLogin = () => {
          setShowLogin(false);
          setKeyDraft(null);
          setConfirmLogout(false);
        };
        const start = async (opts) => {
          if (await onStartLogin(host.id, id, opts)) resetLogin();
        };
        const loginLabel = t(auth.loggedIn ? 'auth.manage' : 'auth.login');
        const loginItems = isCodex ? [
          { id: 'oauth', label: t('auth.browserOauth') },
          { id: 'device', label: h('span', { title: t('auth.deviceSteps'), children: t('auth.deviceCode') }) },
          { id: 'apiKey', label: 'API Key' },
        ] : [{ id: 'relogin', label: t('auth.relogin') }];
        if (auth.loggedIn) loginItems.push({ id: 'logout', label: t('auth.logout'), danger: true });
        const chooseLoginAction = (action) => {
          resetLogin();
          switch (action) {
            case 'logout': return setConfirmLogout(true);
            case 'apiKey': return setKeyDraft('');
            case 'relogin': return start();
            default: return start({ method: action });
          }
        };

        return hs('div', {
          className: 'dab-list-item', 'data-host-engine': host.id + ':' + id,
          children: [
            hs('div', {
              className: 'dab-row',
              children: [
                hs('div', {
                  className: 'dab-row-left',
                  children: [
                    h('strong', { children: ENGINES[id] }),
                    probe?.ok && h('span', {
                      className: 'dab-probe-ok', role: 'img', 'aria-label': t('host.probeOk'),
                      title: [probe.cliPath, probe.cliVersion].filter(Boolean).join(' · ') || t('host.probeOk'),
                      children: h(IconCheckCircleOutlineRegular, { size: 14 }),
                    }),
                    h('span', {
                      className: 'dab-muted dab-account-label',
                      title: auth.account || undefined,
                      children: flow
                        ? t('auth.pending')
                        : (auth.loggedIn
                            ? (auth.account ? t('auth.loggedIn') + ' · ' + auth.account : t('auth.loggedIn'))
                            : t('auth.loggedOut')),
                    }),
                  ],
                }),
                hs('div', {
                  className: 'dab-actions',
                  children: [
                    hostButton(t(busyKey === 'test:' + host.id + ':' + id ? 'host.probing' : 'host.probe'), () => onTest(host.id, id), { disabled: busy }),
                    !flow && (isCodex || auth.loggedIn
                      ? h(Menu, {
                          open: showLogin && !busy,
                          onClose: () => setShowLogin(false),
                          items: loginItems,
                          onSelect: chooseLoginAction,
                          portal: true, align: 'end', dense: true, autoFocus: true,
                          anchor: hostButton(hs('span', {
                            className: 'dab-row-left',
                            children: [
                              loginLabel,
                              h(IconChevronDownOutlineRegular, { size: 12 }),
                            ],
                          }), () => {
                            resetLogin();
                            setShowLogin(!showLogin);
                          }, {
                            disabled: busy, tone: auth.loggedIn ? '' : 'primary',
                            'aria-haspopup': 'menu', 'aria-expanded': showLogin && !busy,
                          }),
                        })
                      : hostButton(loginLabel, () => start(), { disabled: busy, tone: 'primary' })),
                  ],
                }),
              ],
            }),
            probe && !probe.ok && (
              probe.passive && probe.reachable !== false && !probe.cliPath
                ? h('div', {
                    className: 'dab-muted dab-probe-passive',
                    role: 'status',
                    title: probe.error || undefined,
                    children: t('host.cliNotFound'),
                  })
                : hs('div', {
                    className: 'dab-probe-error', role: 'status',
                    children: [h(IconCloseCircleFillRegular, { size: 14 }), [t('host.probeFailed'), probe.error, probe.cliPath].filter(Boolean).join(' · ')],
                  })
            ),
            auth.loggedIn && confirmLogout && !flow && hs('div', {
              className: 'dab-actions',
              children: [
                hostButton(t('auth.confirmLogout'), async () => {
                  if (await onLogout(host.id, id)) resetLogin();
                }, { disabled: busy, tone: 'danger' }),
                hostButton(t('common.cancel'), () => setConfirmLogout(false)),
              ],
            }),
            keyDraft !== null && !flow && hs('form', {
              className: 'dab-inline-form',
              onSubmit: (event) => {
                event.preventDefault();
                if (!busy && keyDraft.trim()) return start({ method: 'apiKey', apiKey: keyDraft.trim() });
              },
              children: [
                h(Input, {
                  type: 'password', className: 'dab-input-grow dab-mono', value: keyDraft, disabled: busy,
                  'aria-label': 'OpenAI API Key', placeholder: 'sk-…', onChange: (e) => setKeyDraft(e.target.value),
                }),
                hostButton(t('auth.login'), undefined, {
                  type: 'submit', disabled: busy || !keyDraft.trim(), tone: 'primary',
                }),
              ],
            }),
            flow && h(AuthFlow, { flow, id, host, busy, onSubmitLogin, onCancelLogin, onNotify }, flow.flowId),
            auth.loggedIn && !flow && h(HostEngineQuota, {
              hostId: host.id,
              engineId: id,
              quota: host.quotas?.[id] || null,
              loading: Boolean(quotaLoading?.has?.(host.id + ':' + id)),
              busy,
              onRefreshQuota,
            }),
          ],
        });
      }

      function HostCard({
        host, mounts, enginesEnabled, busyKey, quotaLoading, onRefreshQuota, onExpandHost,
        onSaveEdit, onDelete, onMigrateRemoteAuth, onAddMount, onReattachMount, onRemoveMount, ...engineActions
      }) {
        const { t } = useBridgeI18n();
        const [expanded, setExpanded] = useState(null);
        const [editing, setEditing] = useState(false);
        const [confirmDelete, setConfirmDelete] = useState(false);
        const ssh = host.type === 'ssh';
        const engines = Object.keys(ENGINES).filter((id) => enginesEnabled?.[id]?.enabled || host.auth?.[id]?.activeFlow);
        const canMigrate = ssh && Object.values(host.remoteAuth || {}).some((engine) => engine?.canMigrate);
        const brokenMount = mounts.some((mount) => !mount.inSidebar || !mount.anchorExists);
        const healthy = ssh && !canMigrate && !brokenMount && engines.length > 0 && engines.every((id) =>
          host.auth?.[id]?.loggedIn && !host.auth[id].activeFlow &&
          (host.lastProbes?.[id] || (id === 'antigravity' ? host.lastProbe : null))?.ok
        );
        const open = !ssh || (expanded ?? !healthy);
        const busy = Boolean(busyKey);
        const name = !ssh && host.name === 'Local' ? t('common.local') : host.name;
        const agLoggedIn = Boolean(host.auth?.antigravity?.loggedIn);
        const codexLoggedIn = Boolean(host.auth?.codex?.loggedIn);

        useEffect(() => {
          if (open) onExpandHost?.(host.id);
        }, [open, host.id, agLoggedIn, codexLoggedIn, onExpandHost]);

        if (editing) {
          return h(HostEditorForm, {
            initialHost: host, busy,
            onSave: async (payload) => {
              if (await onSaveEdit(payload)) setEditing(false);
            },
            onCancel: () => setEditing(false),
          });
        }

        return hs('div', {
          className: 'dab-card dab-list', 'data-host-card': host.id,
          children: [
            hs('div', {
              className: 'dab-list-item dab-row',
              children: [
                hs('div', {
                  className: 'dab-row-left', title: ssh ? host.sshTarget : undefined,
                  children: [
                    h(OsIcon, { platform: host.platform, hostType: host.type, size: 14 }),
                    h('strong', { children: name }),
                    !open && healthy && engines.map((id) => hs('span', {
                      className: 'dab-row-left dab-muted',
                      children: [ENGINES[id], h(IconCheckCircleOutlineRegular, { size: 13 })],
                    }, id)),
                    !open && h('span', { className: 'dab-muted', children: t('mounts.count', { count: mounts.length }) }),
                  ],
                }),
                hs('div', {
                  className: 'dab-actions',
                  children: [
                    open && hostButton(t('host.settings'), () => setEditing(true), { disabled: busy }),
                    open && ssh && (confirmDelete
                      ? hs('span', {
                          className: 'dab-actions',
                          children: [
                            hostButton(t('host.confirmRemove'), () => onDelete(host.id), { disabled: busy, tone: 'danger' }),
                            hostButton(t('common.cancel'), () => setConfirmDelete(false)),
                          ],
                        })
                      : hostButton(t('host.remove'), () => setConfirmDelete(true), { disabled: busy, tone: 'danger' })),
                    ssh && hostButton(t(open ? 'common.collapse' : 'common.expand') + (open ? ' ▴' : ' ▾'), () => {
                      setConfirmDelete(false);
                      const nextOpen = !open;
                      setExpanded(nextOpen);
                      if (nextOpen) onExpandHost?.(host.id);
                    }, { 'aria-expanded': open, disabled: busy }),
                  ],
                }),
              ],
            }),
            open && canMigrate && hs('div', {
              className: 'dab-list-item dab-row', 'data-remote-auth-migrate': host.id,
              children: [
                h('span', { className: 'dab-warning', title: t('host.upgradeHint'), children: t('host.legacyStorage') }),
                hostButton(t('host.upgradeStorage'), () => onMigrateRemoteAuth(host.id), { disabled: busy, 'data-host-migrate-remote-auth': host.id }),
              ],
            }),
            open && engines.map((id) => h(HostEngine, { id, host, busyKey, quotaLoading, onRefreshQuota, ...engineActions }, id)),
            open && ssh && h(HostMountsInline, {
              host, mounts, busyKey, onAddMount, onRemoveMount,
              onReattachMount: (id) => {
                setExpanded(true);
                return onReattachMount(id);
              },
            }),
          ],
        });
      }

      module.exports = { SshHostPicker, HostEditorForm, HostCard };
    };

    // --- module: ./remote-browser.cjs ---
    __modules["./remote-browser.cjs"] = function (require, module, exports) {
      'use strict';

      const React = require('react');
      const jsx = require('react/jsx-runtime');
      const { useState, useCallback, useRef, useEffect } = React;
      const { Button, IconFolderCloseRegular } = require('@deepseek-ai/dsh-client-ui-primitives');
      const { apiCall } = require('./api.cjs');
      const { useBridgeI18n } = require('./i18n.cjs');

      /**
       * Shared abortable, sequence-guarded SSH remote directory listing hook.
       * Reused by both `UnifiedDirectoryFlow` (workspace "+" picker) and
       * `HostMountsInline` (SSH host workspace list) so stale SSH responses
       * can never overwrite newer host/path navigations.
       */
      function useRemoteDirListing({ onPlatformDetected, onListingLoaded } = {}) {
        const [listing, setListing] = useState(null);
        const [loading, setLoading] = useState(false);
        const [error, setError] = useState('');
        const abortRef = useRef(null);
        const seqRef = useRef(0);
        const onPlatformRef = useRef(onPlatformDetected);
        const onLoadedRef = useRef(onListingLoaded);
        onPlatformRef.current = onPlatformDetected;
        onLoadedRef.current = onListingLoaded;

        const abort = useCallback(() => {
          abortRef.current?.abort();
          abortRef.current = null;
          seqRef.current += 1;
        }, []);

        const reset = useCallback(() => {
          abort();
          setListing(null);
          setLoading(false);
          setError('');
        }, [abort]);

        useEffect(() => () => {
          abortRef.current?.abort();
        }, []);

        const loadDir = useCallback(async (hostId, targetPath = '~', showHidden = false, { guardFn } = {}) => {
          if (!hostId) return null;
          abortRef.current?.abort();
          const ctrl = new AbortController();
          abortRef.current = ctrl;
          const seq = ++seqRef.current;
          setLoading(true);
          setError('');
          try {
            const data = await apiCall(
              'hosts/list-dirs',
              {
                hostId,
                remotePath: targetPath || '~',
                showHidden: Boolean(showHidden),
              },
              { signal: ctrl.signal }
            );
            if (ctrl.signal.aborted || seq !== seqRef.current || (guardFn && !guardFn())) {
              return null;
            }
            const next = data?.listing ? { ...data.listing, _hostId: hostId } : null;
            setListing(next);
            if (next?.platform && typeof onPlatformRef.current === 'function') {
              onPlatformRef.current(hostId, next.platform);
            }
            if (next && typeof onLoadedRef.current === 'function') {
              onLoadedRef.current(hostId, next);
            }
            return next;
          } catch (err) {
            if (ctrl.signal.aborted || seq !== seqRef.current || (guardFn && !guardFn())) {
              return null;
            }
            setError(err);
            return null;
          } finally {
            if (!ctrl.signal.aborted && seq === seqRef.current) {
              setLoading(false);
            }
          }
        }, []);

        return {
          listing,
          loading,
          error,
          setError,
          loadDir,
          abort,
          reset,
        };
      }

      /**
       * Shared POSIX breadcrumb trail used by remote directory browsers.
       */
      function PosixBreadcrumbBar({
        crumbs,
        disabled,
        buttonClassName = 'dab-link-btn dab-mono',
        currentClassName = '',
        buttonStyle,
        onSelect,
      }) {
        const items = Array.isArray(crumbs) ? crumbs : [];
        return items.map((c, idx) =>
          jsx.jsxs(
            React.Fragment,
            {
              children: [
                idx > 0 && jsx.jsx('span', { className: 'dab-muted', children: '/' }),
                jsx.jsx('button', {
                  type: 'button',
                  className:
                    buttonClassName +
                    (currentClassName && idx === items.length - 1 ? ' ' + currentClassName : ''),
                  style: buttonStyle,
                  disabled: Boolean(disabled),
                  title: c.path,
                  onClick: () => onSelect?.(c.path),
                  children: c.name,
                }),
              ],
            },
            c.path
          )
        );
      }

      /**
       * Shared monochrome SSH remote directory row list.
       */
      function RemoteDirList({
        dirs,
        emptyText,
        actionLabel,
        actionPrimary = false,
        actionExtraClass = '',
        rowClassName = 'dab-dir-item',
        iconSize = 14,
        disabled = false,
        onNavigate,
        onAction,
      }) {
        const { t } = useBridgeI18n();
        const list = Array.isArray(dirs) ? dirs : [];
        if (list.length === 0) {
          return jsx.jsx('div', {
            className: 'dab-muted',
            children: emptyText || t('remoteBrowser.empty'),
          });
        }
        return list.map((dir) =>
          jsx.jsxs(
            'div',
            {
              className: rowClassName,
              children: [
                jsx.jsxs('button', {
                  type: 'button',
                  className: 'dab-dir-name-btn',
                  title: dir.path,
                  disabled: Boolean(disabled),
                  onClick: () => onNavigate?.(dir),
                  children: [
                    jsx.jsx(IconFolderCloseRegular, { size: iconSize, className: 'dab-dir-icon' }),
                    jsx.jsx('span', { className: 'dab-dir-name-text', children: dir.name }),
                  ],
                }),
                jsx.jsx(Button, {
                  size: 'sm',
                  variant: actionPrimary ? 'primary' : 'outline',
                  className: actionExtraClass || undefined,
                  disabled: Boolean(disabled),
                  onClick: () => onAction?.(dir),
                  children: actionLabel || t('common.select'),
                }),
              ],
            },
            dir.path
          )
        );
      }

      module.exports = {
        useRemoteDirListing,
        PosixBreadcrumbBar,
        RemoteDirList,
      };
    };

    // --- module: ./mounts-section.cjs ---
    __modules["./mounts-section.cjs"] = function (require, module, exports) {
      'use strict';

      const { useState, useEffect, useRef } = require('react');
      const { jsx, jsxs } = require('react/jsx-runtime');
      const {
        Button, Checkbox, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, Input,
      } = require('@deepseek-ai/dsh-client-ui-primitives');
      const { buildPosixCrumbs } = require('./api.cjs');
      const { useBridgeI18n, translateMessage } = require('./i18n.cjs');
      const { useRemoteDirListing, PosixBreadcrumbBar, RemoteDirList } = require('./remote-browser.cjs');

      function button(label, onClick, props = {}) {
        const { tone = '', ...attributes } = props;
        return jsx(Button, {
          size: 'sm',
          variant: tone === 'primary' ? 'primary' : 'outline',
          className: tone === 'danger' ? 'dab-btn-danger' : undefined,
          children: label,
          onClick,
          ...attributes,
        });
      }

      function MountForm({ host, busy, onAddMount, onCancel }) {
        const { t } = useBridgeI18n();
        const [path, setPath] = useState('~');
        const [title, setTitle] = useState('');
        const [hidden, setHidden] = useState(false);
        const { listing, loading, error, loadDir } = useRemoteDirListing({
          onListingLoaded: (_, next) => setPath(next.currentPath || '~'),
        });
        const browse = (target, showHidden = hidden) => loadDir(host.id, target, showHidden);
        useEffect(() => {
          void loadDir(host.id);
        }, [host.id, loadDir]);

        return jsxs('form', {
          className: 'dab-mount-form',
          onSubmit: async (event) => {
            event.preventDefault();
            if (!path.trim() || busy || loading) return;
            if (await onAddMount({ hostId: host.id, remotePath: path.trim(), title: title.trim() })) onCancel();
          },
          children: [
            jsxs('div', {
              className: 'dab-inline-form',
              children: [
                jsx(Input, {
                  className: 'dab-input-grow dab-mono', 'data-mount-path-input': '1', value: path, disabled: busy,
                  'aria-label': t('mounts.remotePath'), placeholder: t('mounts.pathPlaceholder'),
                  onChange: (event) => setPath(event.target.value),
                }),
                button(t('common.browse'), () => browse(path.trim() || '~'), { disabled: busy || loading }),
              ],
            }),
            jsxs('div', {
              className: 'dab-dir-browser',
              children: [
                jsxs('div', {
                  className: 'dab-row',
                  children: [
                    jsx('div', {
                      className: 'dab-row-left',
                      children: jsx(PosixBreadcrumbBar, {
                        crumbs: buildPosixCrumbs(listing?.currentPath), disabled: busy || loading, onSelect: browse,
                      }),
                    }),
                    jsxs('div', {
                      className: 'dab-actions',
                      children: [
                        jsx(Checkbox, {
                          checked: hidden,
                          disabled: busy || loading,
                          label: t('common.hiddenDirs'),
                          onChange: (checked) => {
                            setHidden(checked);
                            void browse(listing?.currentPath || '~', checked);
                          },
                        }),
                        listing?.parentPath && button(t('common.parentDir'), () => browse(listing.parentPath), { disabled: busy || loading }),
                      ],
                    }),
                  ],
                }),
                error && jsx('div', { role: 'alert', children: translateMessage(error) }),
                loading ? jsx('span', { children: t('remoteBrowser.loading') }) : jsx('div', {
                  className: 'dab-dir-list',
                  children: jsx(RemoteDirList, {
                    dirs: listing?.dirs, disabled: busy,
                    onNavigate: (dir) => browse(dir.path), onAction: (dir) => setPath(dir.path),
                  }),
                }),
              ],
            }),
            jsxs('div', {
              className: 'dab-inline-form',
              children: [
                jsx(Input, {
                  className: 'dab-input-grow', value: title, disabled: busy,
                  'aria-label': t('mounts.displayName'), placeholder: t('mounts.displayName'),
                  onChange: (event) => setTitle(event.target.value),
                }),
                jsx(Button, {
                  size: 'sm', variant: 'primary', type: 'submit', 'data-mount-submit-btn': '1',
                  disabled: busy || loading || !path.trim(), children: t('mounts.submitBtn'),
                }),
                button(t('common.cancel'), onCancel, { disabled: busy }),
              ],
            }),
          ],
        });
      }

      function HostMountsInline({ host, mounts, busyKey, onAddMount, onReattachMount, onRemoveMount }) {
        const { t } = useBridgeI18n();
        const broken = new Set(mounts.filter((mount) => !mount.inSidebar || !mount.anchorExists).map((mount) => mount.id));
        const previousBroken = useRef(broken);
        const [open, setOpen] = useState(broken.size > 0);
        const [adding, setAdding] = useState(false);
        const [confirm, setConfirm] = useState('');
        useEffect(() => {
          if ([...broken].some((id) => !previousBroken.current.has(id))) setOpen(true);
          previousBroken.current = broken;
        });
        const busy = Boolean(busyKey);
        return jsxs('div', {
          className: 'dab-list-item dab-host-mounts', 'data-host-mounts': host.id,
          children: [
            jsxs(Button, {
              size: 'sm', className: 'dab-settings-disclosure', 'aria-expanded': open,
              onClick: () => setOpen((value) => !value),
              children: [t('mounts.count', { count: mounts.length }), jsx(open ? IconChevronUpOutlineRegular : IconChevronDownOutlineRegular, { size: 12 })],
            }),
            jsxs('div', {
              className: 'dab-mount-list', hidden: !open,
              children: [
                ...mounts.map((mount) => {
                  const needsReattach = !mount.inSidebar || !mount.anchorExists;
                  return jsxs('div', {
                    className: 'dab-mount-row dab-row', 'data-mount-card': mount.id,
                    children: [
                      jsxs('div', {
                        title: mount.localAnchor ? t('mounts.localAnchorLabel') + mount.localAnchor : undefined,
                        children: [
                          jsx('strong', { children: mount.title || mount.id }),
                          jsx('div', { className: 'dab-muted dab-mono', children: mount.remotePath }),
                          needsReattach && jsx('div', {
                            className: 'dab-warning',
                            children: !mount.anchorExists
                              ? t('mounts.anchorMissing') + (mount.localAnchor ? ' · ' + mount.localAnchor : '')
                              : t('mounts.notInSidebar'),
                          }),
                        ],
                      }),
                      jsxs('div', {
                        className: 'dab-actions',
                        children: [
                          needsReattach && button(t(busyKey === 'mount-reattach:' + mount.id ? 'mounts.reattaching' : 'mounts.reattach'),
                            () => onReattachMount(mount.id), { disabled: busy, tone: 'primary', 'data-mount-reattach': mount.id }),
                          confirm === mount.id
                            ? button(t('mounts.confirmRemove'), async () => {
                                if (await onRemoveMount(mount.id)) setConfirm('');
                              }, { disabled: busy, tone: 'danger', 'data-mount-remove-confirm': mount.id })
                            : button(t('mounts.remove'), () => setConfirm(mount.id), { disabled: busy, 'data-mount-remove': mount.id }),
                          confirm === mount.id && button(t('common.cancel'), () => setConfirm('')),
                        ],
                      }),
                    ],
                  }, mount.id);
                }),
                adding
                  ? jsx(MountForm, { host, busy, onAddMount, onCancel: () => setAdding(false) })
                  : jsx('div', {
                      children: button(t('mounts.addBtn'), () => setAdding(true), {
                        disabled: busy, 'data-mount-add-toggle': '1',
                      }),
                    }),
              ],
            }),
          ],
        });
      }

      module.exports = { HostMountsInline };
    };

    // --- module: ./settings-section.cjs ---
    __modules["./settings-section.cjs"] = function (require, module, exports) {
      'use strict';

      const React = require('react');
      const { jsx, jsxs } = require('react/jsx-runtime');
      const { useState, useEffect, useCallback, useRef } = React;
      const {
        Button,
        Checkbox,
        IconCheckCircleOutlineRegular,
        IconChevronDownOutlineRegular,
        IconChevronUpOutlineRegular,
        IconCloseCircleFillRegular,
        IconFolderCloseRegular,
        Input,
        Pill,
        Switch,
      } = require('@deepseek-ai/dsh-client-ui-primitives');
      const { apiCall, copyToClipboard } = require('./api.cjs');
      const { DriveOutlineIcon } = require('./icons.cjs');
      const { SshHostPicker, HostCard } = require('./hosts-ui.cjs');
      const { NativeMenuSelect } = require('./native-menu-select.cjs');
      const { useBridgeI18n, translateMessage } = require('./i18n.cjs');

      const ENGINES = { antigravity: 'Antigravity', codex: 'Codex' };
      const EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
      let triedLocalProbes = false;
      let settingsBusyKey = '';
      const settingsViews = new Set();
      let pendingPatch = null;
      let inFlightPatch = null;
      let autosaveTask = null;
      let autosaveSidebar = null;

      function publishMutation(key, next, succeeded = false) {
        settingsBusyKey = key;
        for (const view of settingsViews) view.syncMutation(key, next, succeeded);
      }

      function mergeSettingsPatch(base, patch) {
        if (!patch) return base;
        const merged = { ...base };
        for (const [key, value] of Object.entries(patch)) {
          merged[key] = value && typeof value === 'object' && !Array.isArray(value)
            ? mergeSettingsPatch(base?.[key], value)
            : value;
        }
        return merged;
      }

      function optimisticState(base) {
        return base && mergeSettingsPatch(mergeSettingsPatch(base, inFlightPatch), pendingPatch);
      }

      function publishAutosave(update) {
        for (const view of settingsViews) view.syncAutosave(update);
      }

      function enqueueAutosave(patch, sidebar) {
        pendingPatch = mergeSettingsPatch(pendingPatch, patch);
        if (sidebar) autosaveSidebar = sidebar;
        const starting = !autosaveTask;
        if (starting) {
          autosaveTask = Promise.resolve().then(async () => {
            let saved = true;
            let deferredRestart = false;
            while (pendingPatch) {
              inFlightPatch = pendingPatch;
              pendingPatch = null;
              let next;
              let error;
              try {
                const response = await apiCall('settings', inFlightPatch);
                if (response?.deferredRestart) deferredRestart = true;
                next = response.state ?? (await apiCall('state')).state;
              } catch (err) {
                saved = false;
                error = err;
                // The write may have reached the server even if the response was lost.
                try { next = (await apiCall('state')).state; } catch {}
              }
              inFlightPatch = null;
              publishAutosave({ next, error });
              // Turning off the shortcut can unmount the view that started the save.
              if (autosaveSidebar) {
                const preference = next?.ui?.showSidebarEntry;
                if (typeof preference === 'boolean') autosaveSidebar.confirmed = preference;
                const visible = pendingPatch?.ui?.showSidebarEntry ?? autosaveSidebar.confirmed;
                if (typeof visible === 'boolean') autosaveSidebar.apply(visible);
              }
            }
            autosaveSidebar = null;
            autosaveTask = null;
            publishAutosave({ saved, deferredRestart });
          });
        }
        publishAutosave({ starting });
        sidebar?.apply(patch.ui.showSidebarEntry);
      }

      function button(children, onClick, { tone = '', ...props } = {}) {
        return jsx(Button, {
          size: 'sm',
          variant: tone === 'primary' ? 'primary' : 'outline',
          className: tone === 'danger' ? 'dab-btn-danger' : undefined,
          onClick,
          children,
          ...props,
        });
      }

      function Toggle({ label, checked, onChange, disabled, title }) {
        return jsxs('label', {
          className: 'dab-toggle-label', title,
          children: [
            jsx(Switch, { checked, onChange, label, disabled, title }),
            jsx('span', { children: label }),
          ],
        });
      }

      function EngineSettings({ id, engine, save, busy }) {
        const { t } = useBridgeI18n();
        const [expanded, setExpanded] = useState(false);
        const models = engine.models || [];
        const hidden = new Set(engine.hiddenModels || []);
        const visible = models.filter((model) => !hidden.has(model.id));
        const selected = visible.find((model) => model.id === engine.defaultModel) || visible[0];
        const disabled = busy || !engine.enabled;
        const efforts = selected?.efforts || [];
        const defaultEffort = selected?.defaultEffort || efforts[0]?.id || '';
        const selectModel = (id) => {
          const model = visible.find((item) => item.id === id);
          save({ defaultModel: id, defaultEffort: model?.defaultEffort || model?.efforts?.[0]?.id || '' });
        };

        return jsxs('div', {
          className: 'dab-list-item',
          children: [
            jsxs('div', {
              className: 'dab-engine-settings-row',
              children: [
                jsx(Toggle, { label: ENGINES[id], checked: Boolean(engine.enabled), disabled: busy, onChange: (enabled) => save({ enabled }) }),
                visible.length > 0 && jsx(NativeMenuSelect, {
                  label: t('settings.defaultModel', { engine: ENGINES[id] }),
                  selectedId: selected?.id, disabled,
                  onSelect: selectModel,
                  items: visible.map((model) => ({ id: model.id, label: model.name })),
                }),
                efforts.length > 0 && jsx(NativeMenuSelect, {
                  label: t('settings.effort', { engine: ENGINES[id] }),
                  selectedId: efforts.some((effort) => effort.id === engine.defaultEffort) ? engine.defaultEffort : defaultEffort,
                  disabled,
                  onSelect: (defaultEffort) => save({ defaultEffort }),
                  items: efforts.map((effort) => ({
                    id: effort.id, label: EFFORTS.has(effort.id) ? t('effort.' + effort.id) : effort.name,
                  })),
                }),
                models.length > 0 && jsx('button', {
                  type: 'button', className: 'dab-link-btn', 'aria-expanded': expanded,
                  onClick: () => setExpanded(!expanded),
                  children: t('settings.modelCount', { visible: visible.length, total: models.length }) + (expanded ? ' ▴' : ' ▾'),
                }),
              ],
            }),
            expanded && jsxs('div', {
              className: 'dab-model-chips', 'data-model-visibility': id,
              children: [
                ...models.map((model) => {
                  const checked = !hidden.has(model.id);
                  const lastVisible = checked && visible.length <= 1;
                  return jsxs(Pill, {
                    active: checked,
                    'aria-pressed': checked,
                    disabled: disabled || lastVisible,
                    title: lastVisible ? t('settings.keepModel') : undefined,
                    onClick: () => save((current) => {
                      const next = new Set(current.hiddenModels || []);
                      if (!next.has(model.id)) next.add(model.id);
                      else next.delete(model.id);
                      const firstVisible = current.models.find((item) => !next.has(item.id));
                      if (!firstVisible) return;
                      const patch = { hiddenModels: [...next] };
                      if (next.has(current.defaultModel)) {
                        patch.defaultModel = firstVisible.id;
                        patch.defaultEffort = firstVisible.defaultEffort || '';
                      }
                      return patch;
                    }),
                    children: [checked && jsx(IconCheckCircleOutlineRegular, { size: 12 }), model.name],
                  }, model.id);
                }),
                visible.length < models.length && button(t('settings.showAllModels'), () => save({ hiddenModels: [] }), { disabled }),
              ],
            }),
          ],
        });
      }

      function PluginToolsSettings({ pluginTools, busy, save }) {
        const { t, locale } = useBridgeI18n();
        const [expanded, setExpanded] = useState(
          () => pluginTools?.enabled === true && (!Array.isArray(pluginTools?.selectedPlugins) || pluginTools.selectedPlugins.length === 0)
        );
        const supported = pluginTools?.dshSupported !== false;
        const enabled = pluginTools?.enabled === true;
        const available = Array.isArray(pluginTools?.availablePlugins) ? pluginTools.availablePlugins : [];
        const selectedList = Array.isArray(pluginTools?.selectedPlugins) ? pluginTools.selectedPlugins : [];
        const selectedSet = new Set(selectedList);
        const availableIds = new Set(available.map((p) => p.id));
        const inactiveSelected = selectedList.filter((id) => !availableIds.has(id));
        const activeSelected = available.filter((p) => selectedSet.has(p.id));
        const activeToolCount = activeSelected.reduce((sum, p) => sum + (Array.isArray(p.toolNames) ? p.toolNames.length : 0), 0);
        const disabled = busy || !supported;
        const showChips = expanded;
        const isEn = String(locale || '').toLowerCase().startsWith('en');

        const resolveLabel = (plugin) => {
          const loc = plugin?.localizedTitle;
          if (loc && typeof loc === 'object') {
            const picked = isEn ? (loc.en || loc['en-US'] || loc.zh) : (loc.zh || loc['zh-CN'] || loc.en);
            if (typeof picked === 'string' && picked.trim()) return picked.trim();
          }
          return plugin?.displayName || plugin?.id || '';
        };

        const togglePlugin = (pluginId) => {
          const next = new Set(selectedList);
          if (next.has(pluginId)) next.delete(pluginId);
          else next.add(pluginId);
          save({ selectedPlugins: [...next] });
        };

        const selectAll = () => {
          const next = new Set(selectedList);
          for (const p of available) next.add(p.id);
          save({ selectedPlugins: [...next] });
        };

        const clearAll = () => {
          save({ selectedPlugins: [] });
        };

        const summaryLabel = activeToolCount > 0
          ? t('settings.pluginToolsSummaryWithTools', {
            selected: activeSelected.length,
            total: available.length,
            tools: activeToolCount,
          })
          : t('settings.pluginToolsSummary', {
            selected: activeSelected.length,
            total: available.length,
          });

        return jsxs('div', {
          className: 'dab-list-item', 'data-plugin-tools-bridge-card': '1',
          children: [
            jsxs('div', {
              className: 'dab-engine-settings-row',
              children: [
                jsx(Toggle, {
                  label: t('settings.pluginTools'),
                  title: supported ? t('settings.pluginToolsHint') : t('settings.pluginToolsUnavailable'),
                  disabled,
                  checked: enabled,
                  onChange: (nextEnabled) => {
                    if (nextEnabled && selectedList.length === 0) setExpanded(true);
                    save({ enabled: nextEnabled });
                  },
                }),
                supported && (available.length > 0 || inactiveSelected.length > 0) && jsx('button', {
                  type: 'button', className: 'dab-link-btn', 'aria-expanded': showChips,
                  onClick: () => setExpanded(!showChips),
                  children: summaryLabel + (showChips ? ' ▴' : ' ▾'),
                }),
                supported && available.length === 0 && inactiveSelected.length === 0 && jsx('span', {
                  className: 'dab-muted',
                  children: t('settings.pluginToolsEmpty'),
                }),
              ],
            }),
            supported && showChips && jsxs('div', {
              className: 'dab-model-chips', 'data-plugin-tools-selector': '1',
              children: [
                ...available.map((plugin) => {
                  const checked = selectedSet.has(plugin.id);
                  const toolList = Array.isArray(plugin.toolNames) ? plugin.toolNames : [];
                  const label = resolveLabel(plugin);
                  const title = `${plugin.id} (${toolList.length}): ${toolList.join(', ')}`;
                  return jsxs(Pill, {
                    active: checked,
                    'aria-pressed': checked,
                    disabled,
                    title,
                    onClick: () => togglePlugin(plugin.id),
                    children: [
                      checked && jsx(IconCheckCircleOutlineRegular, { size: 12 }),
                      `${label} (${toolList.length})`,
                    ],
                  }, plugin.id);
                }),
                ...inactiveSelected.map((id) => jsxs(Pill, {
                  active: false,
                  'aria-pressed': true,
                  disabled,
                  title: t('settings.pluginToolsInactiveHint'),
                  onClick: () => togglePlugin(id),
                  children: [t('settings.pluginToolsInactive', { name: id })],
                }, 'inactive:' + id)),
                available.length > 0 && activeSelected.length < available.length && button(
                  t('settings.pluginToolsSelectAll'), selectAll, { disabled }
                ),
                selectedList.length > 0 && button(
                  t('settings.pluginToolsClear'), clearAll, { disabled }
                ),
              ],
            }),
            supported && enabled && activeSelected.length === 0 && available.length > 0 && jsx('div', {
              className: 'dab-muted', style: { marginTop: 6 },
              children: t('settings.pluginToolsSelectHint'),
            }),
          ],
        });
      }

      function CliPathField({ label, value, disabled, save }) {
        const { t } = useBridgeI18n();
        const [draft, setDraft] = useState(null);
        return jsxs('form', {
          className: 'dab-inline-form',
          onSubmit: async (event) => {
            event.preventDefault();
            if (draft !== null && !disabled && draft.trim() !== value && await save(draft.trim())) setDraft(null);
          },
          children: [
            jsxs('label', {
              className: 'dab-field',
              children: [
                jsx('span', { className: 'dab-label', children: label }),
                jsx(Input, {
                  className: 'dab-mono', value: draft ?? value, disabled,
                  onChange: (e) => setDraft(e.target.value), placeholder: t('host.autoDetect'),
                }),
              ],
            }),
            jsx(Button, {
              type: 'submit', size: 'sm', variant: 'outline', disabled: disabled || draft === null || draft.trim() === value,
              children: t('common.save'),
            }),
          ],
        });
      }

      function LocalStorageSettings({ storage, busy, save }) {
        const { t } = useBridgeI18n();
        const [draft, setDraft] = useState(null);
        const [migrateStorage, setMigrateStorage] = useState(true);
        const [browsing, setBrowsing] = useState(false);
        const [listing, setListing] = useState(null);
        const [loading, setLoading] = useState(false);
        const [error, setError] = useState('');
        const [preview, setPreview] = useState(null);
        const previewAbortRef = useRef(null);
        const cacheRoot = draft ?? storage.localCacheRoot;
        const candidate = cacheRoot.trim();
        const changed = candidate !== storage.localCacheRoot;
        const effectiveBase = storage.effectiveLocalCacheRoot;
        const currentPreview = preview?.path === candidate && preview.base === effectiveBase ? preview : null;

        const runPreview = useCallback(async (targetCandidate, base) => {
          previewAbortRef.current?.abort();
          const controller = new AbortController();
          previewAbortRef.current = controller;
          const { signal } = controller;
          try {
            const result = await apiCall('settings', {
              previewStorage: true, storage: { localCacheRoot: targetCandidate },
            }, { signal });
            if (!signal.aborted) setPreview({ path: targetCandidate, base, pathChanged: result.pathChanged });
          } catch (err) {
            if (!signal.aborted) setPreview({ path: targetCandidate, base, error: err });
          }
        }, []);

        useEffect(() => {
          if (!changed) {
            previewAbortRef.current?.abort();
            return;
          }
          const timer = setTimeout(() => {
            void runPreview(candidate, effectiveBase);
          }, 120);
          return () => {
            clearTimeout(timer);
            previewAbortRef.current?.abort();
          };
        }, [candidate, changed, effectiveBase, runPreview]);
        const loadDirectory = async (localPath) => {
          setLoading(true);
          setError('');
          try {
            const response = await apiCall('hosts/list-dirs', { hostId: 'local', localPath, showHidden: false });
            setListing(response.listing);
          } catch (err) {
            setError(err);
          } finally {
            setLoading(false);
          }
        };
        const select = (path) => {
          if (path.trim() !== candidate) setPreview(null);
          setDraft(path);
          setBrowsing(false);
        };

        return jsxs('div', {
          className: 'dab-list-item', 'data-storage-card': '1',
          children: [
            jsxs('label', {
              className: 'dab-field',
              children: [
                jsx('span', { className: 'dab-label', children: t('settings.storage') }),
                jsx(Input, {
                  className: 'dab-mono', value: cacheRoot, disabled: busy,
                  placeholder: storage.defaultLocalAuthRoot, title: storage.effectiveLocalCacheRoot,
                  onChange: (e) => {
                    setDraft(e.target.value);
                    if (e.target.value.trim() !== candidate) setPreview(null);
                  },
                  onBlur: () => {
                    if (changed && !currentPreview) void runPreview(candidate, effectiveBase);
                  },
                }),
              ],
            }),
            jsxs('div', {
              className: 'dab-actions',
              children: [
                button(browsing ? t('common.close') : t('common.browse'), () => {
                  setBrowsing(!browsing);
                  if (!browsing) void loadDirectory(cacheRoot.trim() || storage.effectiveLocalCacheRoot);
                }, { disabled: busy, 'aria-expanded': browsing }),
                cacheRoot.trim() && button(t('settings.restoreDefault'), () => select(''), { disabled: busy }),
                button(t('common.save'), async () => {
                  if (await save({ storage: { localCacheRoot: candidate }, migrateStorage })) {
                    setDraft(null);
                    setBrowsing(false);
                  }
                }, { disabled: busy || !changed || !currentPreview || Boolean(currentPreview.error) }),
              ],
            }),
            changed && currentPreview?.error && jsxs('div', {
              role: 'alert',
              className: 'dab-probe-error',
              'data-storage-error': '1',
              children: [jsx(IconCloseCircleFillRegular, { size: 14 }), translateMessage(currentPreview.error)],
            }),
            changed && currentPreview?.pathChanged && jsx(Checkbox, {
              checked: migrateStorage,
              disabled: busy,
              label: t('settings.copyStorage'),
              onChange: setMigrateStorage,
            }),
            browsing && jsxs('div', {
              className: 'dab-dir-browser',
              children: [
                jsxs('div', {
                  className: 'dab-row',
                  children: [
                    jsx('span', { className: 'dab-mono', children: listing?.isVirtualRoot ? t('common.thisPc') : listing?.currentPath }),
                    jsxs('div', {
                      className: 'dab-actions',
                      children: [
                        listing?.parentPath && button(t('common.parentDir'), () => loadDirectory(listing.parentPath), { disabled: loading || busy }),
                        listing?.currentPath && !listing.isVirtualRoot && button(t('common.select'), () => select(listing.currentPath), { disabled: loading || busy }),
                      ],
                    }),
                  ],
                }),
                error && jsx('div', { role: 'alert', children: translateMessage(error) }),
                loading ? jsx('span', { children: t('common.loading') }) : jsx('div', {
                  className: 'dab-dir-list',
                  children: (listing?.entries || []).map((ent) => jsxs('div', {
                    className: 'dab-dir-item',
                    children: [
                      jsxs('button', {
                        type: 'button', className: 'dab-dir-name-btn', title: ent.path, disabled: busy,
                        onClick: () => loadDirectory(ent.path),
                        children: [
                          jsx(ent.isDrive ? DriveOutlineIcon : IconFolderCloseRegular, { size: 14, className: 'dab-dir-icon' }),
                          jsx('span', { className: 'dab-dir-name-text', children: ent.name }),
                        ],
                      }),
                      !ent.isDrive && button(t('common.select'), () => select(ent.path), { disabled: busy }),
                    ],
                  }, ent.path)),
                }),
              ],
            }),
          ],
        });
      }

      function Maintenance({ state, busy, runAction, notify, loadState }) {
        const { t } = useBridgeI18n();
        const [confirm, setConfirm] = useState(false);
        const [restartStatus, setRestartStatus] = useState('');
        const restartController = useRef(null);
        useEffect(() => () => restartController.current?.abort(), []);

        const restartInfo = state.runtime?.restart || {};
        const restartSupported = restartInfo.supported === true;
        const restartReason = typeof restartInfo.reason === 'string' ? restartInfo.reason : '';
        const restartUnavailableKey = !restartSupported && restartReason && restartReason !== 'disabled'
          ? 'settings.restartUnavailable.' + restartReason
          : '';
        const activeTurns = Math.max(
          Number(state.runtime?.activeAgentTurns || 0),
          (state.runtime?.activeClients || []).reduce((sum, client) => sum + Number(client?.activeTurns || 0), 0),
        );
        const restart = () => runAction('restart-host', async () => {
          setConfirm(false);
          setRestartStatus('settings.restartSending');
          const controller = new AbortController();
          const { signal } = controller;
          restartController.current = controller;
          try {
            const result = await apiCall('runtime/restart', { confirm: true }, {
              headers: { 'x-dsh-bridge-restart': '1' }, signal,
            });
            const expectedOldBootId = result.bootId || state.runtime?.bootId;
            setRestartStatus('settings.restartWaiting');
            for (let attempt = 0; attempt < 40 && !signal.aborted; attempt += 1) {
              await new Promise((resolve) => {
                const finish = () => {
                  clearTimeout(timer);
                  signal.removeEventListener('abort', finish);
                  resolve();
                };
                const timer = setTimeout(finish, 1500);
                signal.addEventListener('abort', finish, { once: true });
              });
              if (signal.aborted) return;
              try {
                const probe = await apiCall('state', undefined, { signal });
                const nextBootId = probe.state?.runtime?.bootId;
                if (nextBootId && nextBootId !== expectedOldBootId && !signal.aborted) {
                  window.location.reload();
                  return;
                }
              } catch {
                // The server may be offline while it restarts.
              }
            }
            if (!signal.aborted) notify('err', 'settings.restartTimeout');
          } catch (err) {
            if (!signal.aborted) throw err;
          } finally {
            setRestartStatus('');
          }
        });

        return jsxs('div', {
          className: 'dab-list-item', 'data-maintenance': '1',
          children: [
            jsx('strong', { children: t('settings.maintenance') }),
            jsxs('div', {
              className: 'dab-row-left',
              children: [
                jsx('span', { children: t('settings.version', { version: state.version }) }),
                jsx('span', { className: 'dab-muted', children: t('settings.dataDir') }),
                jsx('code', { className: 'dab-mono', children: state.dataDir }),
                button(t('common.copy'), async () => {
                  try {
                    await copyToClipboard(state.dataDir);
                    notify('ok', 'common.copied');
                  } catch {
                    notify('err', 'common.copyFailed');
                  }
                }, { disabled: !state.dataDir }),
              ],
            }),
            jsxs('div', {
              className: 'dab-actions',
              children: [
                button(t('settings.reclaim'), () => runAction('reclaim', () => apiCall('runtime/reclaim', {}), 'settings.reclaimed'), { disabled: busy }),
                restartSupported && button(t('settings.restartDsh'), async () => {
                  if (!confirm) await loadState(true);
                  setConfirm(!confirm);
                }, {
                  disabled: busy || state.runtime.restart.restarting, 'data-host-restart-btn': '1', 'aria-expanded': confirm,
                }),
              ],
            }),
            restartSupported && confirm && jsxs('div', {
              className: 'dab-restart-confirm', 'data-host-restart-confirm': '1', 'data-active-warn': String(activeTurns > 0),
              children: [
                activeTurns > 0 ? t('settings.restartActive', { count: activeTurns }) : t('settings.restartWarning'),
                jsxs('div', {
                  className: 'dab-actions',
                  children: [
                    button(t('settings.confirmRestart'), restart, { tone: 'danger', disabled: busy }),
                    button(t('common.cancel'), () => setConfirm(false)),
                  ],
                }),
              ],
            }),
            restartUnavailableKey && jsx('div', {
              className: 'dab-muted dab-restart-note',
              'data-host-restart-reason': restartReason,
              children: t(restartUnavailableKey) !== restartUnavailableKey
                ? t(restartUnavailableKey)
                : (restartInfo.message || ''),
            }),
            restartStatus && jsx('span', { role: 'status', children: t(restartStatus) }),
          ],
        });
      }

      function ExternalAgentsSection({ variant = 'modal', onSidebarPreference }) {
        const { t } = useBridgeI18n();
        const [state, setState] = useState(null);
        const [loading, setLoading] = useState(true);
        const [busyKey, setBusyKey] = useState(settingsBusyKey);
        const [saving, setSaving] = useState(Boolean(autosaveTask));
        const [saved, setSaved] = useState(false);
        const [savedDeferred, setSavedDeferred] = useState(false);
        const [banner, setBanner] = useState(null);
        const [addingHost, setAddingHost] = useState(false);
        const [advancedOpen, setAdvancedOpen] = useState(false);
        const [quotaLoading, setQuotaLoading] = useState(() => new Map());
        const active = useRef(false);
        const reading = useRef(false);
        const requestId = useRef(0);
        const confirmed = useRef(null);
        const pendingCodexHosts = useRef(new Set());
        const autoQuotaFetchedKeys = useRef(new Set());
        const quotaSeq = useRef(new Map());

        const notify = useCallback((kind, key, params) => setBanner({ kind, message: { key, params } }), []);
        const notifyError = useCallback((err) => {
          setBanner({ kind: 'err', message: err });
        }, []);
        const applyState = useCallback((next) => {
          confirmed.current = next;
          const pending = new Set();
          for (const host of next.hosts || []) {
            const auth = host.auth?.codex;
            if (auth?.activeFlow && !auth.loggedIn) pending.add(host.id);
            else if (auth?.loggedIn && pendingCodexHosts.current.has(host.id)) {
              notify('ok', 'auth.codexCompleted', { host: host.name });
            }
          }
          pendingCodexHosts.current = pending;
          const visible = optimisticState(next);
          setState(visible);
          if (typeof visible?.ui?.showSidebarEntry === 'boolean') onSidebarPreference?.(visible.ui.showSidebarEntry);
        }, [notify, onSidebarPreference]);

        const invalidateClientQuota = useCallback((hostId = '', engine = '') => {
          const cleanHost = String(hostId || '').trim();
          const cleanEngine = String(engine || '').trim();
          const enginesToClear = cleanEngine ? [cleanEngine] : Object.keys(ENGINES);
          if (cleanHost) {
            for (const eng of enginesToClear) {
              const key = cleanHost + ':' + eng;
              quotaSeq.current.set(key, (quotaSeq.current.get(key) || 0) + 1);
              autoQuotaFetchedKeys.current.delete(key);
            }
            return;
          }
          for (const key of [...quotaSeq.current.keys()]) {
            quotaSeq.current.set(key, (quotaSeq.current.get(key) || 0) + 1);
          }
          autoQuotaFetchedKeys.current.clear();
        }, []);

        const refreshHostQuota = useCallback(async (hostId, engine = '', { force = false } = {}) => {
          if (!active.current) return null;
          const cleanHostId = String(hostId || '').trim();
          if (!cleanHostId) return null;
          const targetEngines = engine
            ? [engine]
            : Object.keys(ENGINES).filter((id) => {
                const cur = confirmed.current;
                const hostObj = cur?.hosts?.find((h) => h.id === cleanHostId);
                return cur?.engines?.[id]?.enabled && hostObj?.auth?.[id]?.loggedIn;
              });
          if (targetEngines.length === 0) return null;
          const keys = targetEngines.map((id) => cleanHostId + ':' + id);
          const reqSeqs = new Map();
          for (const k of keys) {
            const nextSeq = (quotaSeq.current.get(k) || 0) + 1;
            quotaSeq.current.set(k, nextSeq);
            reqSeqs.set(k, nextSeq);
          }
          setQuotaLoading((prev) => {
            const next = new Map(prev);
            for (const k of keys) next.set(k, (next.get(k) || 0) + 1);
            return next;
          });
          try {
            const payload = { hostId: cleanHostId, force: Boolean(force) };
            if (engine) payload.engine = engine;
            const res = await apiCall('hosts/quota', payload);
            if (active.current && res?.quotas && confirmed.current) {
              const cur = confirmed.current;
              let changed = false;
              const nextHosts = (cur.hosts || []).map((hostObj) => {
                if (hostObj.id !== cleanHostId) return hostObj;
                const nextQuotas = { ...(hostObj.quotas || {}) };
                for (const eng of targetEngines) {
                  const k = cleanHostId + ':' + eng;
                  if (quotaSeq.current.get(k) !== reqSeqs.get(k)) continue;
                  if (!cur.engines?.[eng]?.enabled || !hostObj.auth?.[eng]?.loggedIn) {
                    if (nextQuotas[eng] !== null && nextQuotas[eng] !== undefined) {
                      nextQuotas[eng] = null;
                      changed = true;
                    }
                    continue;
                  }
                  if (Object.hasOwn(res.quotas, eng)) {
                    nextQuotas[eng] = res.quotas[eng];
                    changed = true;
                  }
                }
                return changed ? { ...hostObj, quotas: nextQuotas } : hostObj;
              });
              if (changed) {
                const nextConfirmed = { ...cur, hosts: nextHosts };
                confirmed.current = nextConfirmed;
                setState(optimisticState(nextConfirmed));
              }
            }
            return res;
          } catch {
            return null;
          } finally {
            if (active.current) {
              setQuotaLoading((prev) => {
                const next = new Map(prev);
                for (const k of keys) {
                  const count = (next.get(k) || 1) - 1;
                  if (count <= 0) next.delete(k);
                  else next.set(k, count);
                }
                return next;
              });
            }
          }
        }, []);

        const triggerAutoQuotaIfNeeded = useCallback((stateObj, hostId) => {
          const hostObj = stateObj?.hosts?.find((h) => h.id === hostId);
          if (!hostObj) return;
          const missing = Object.keys(ENGINES).filter((id) => {
            const k = hostId + ':' + id;
            return (
              !autoQuotaFetchedKeys.current.has(k) &&
              stateObj?.engines?.[id]?.enabled &&
              hostObj.auth?.[id]?.loggedIn &&
              !hostObj.quotas?.[id]
            );
          });
          if (missing.length === 0) return;
          for (const id of missing) autoQuotaFetchedKeys.current.add(hostId + ':' + id);
          void refreshHostQuota(hostId, missing.length === 1 ? missing[0] : '', { force: false });
        }, [refreshHostQuota]);

        const handleExpandHost = useCallback((hid) => {
          triggerAutoQuotaIfNeeded(confirmed.current, hid);
        }, [triggerAutoQuotaIfNeeded]);

        const loadState = useCallback(async (silent = false, { refreshModels = false } = {}) => {
          if (settingsBusyKey || (silent && reading.current)) return;
          const id = ++requestId.current;
          reading.current = true;
          const isCurrent = () => active.current && requestId.current === id;
          if (!silent) setLoading(true);
          try {
            const data = await apiCall('state', undefined, refreshModels ? { headers: { 'X-DSH-Refresh-Models': '1' } } : undefined);
            if (!isCurrent()) return;
            applyState(data.state);
            const local = data.state.hosts?.find((host) => host.id === 'local');
            if (local) {
              triggerAutoQuotaIfNeeded(data.state, local.id);
            }
            if (triedLocalProbes || !local || local.lastProbe || Object.values(local.lastProbes || {}).some(Boolean)) return;
            const enabled = Object.keys(ENGINES).filter((engine) => data.state.engines?.[engine]?.enabled);
            if (!enabled.length) return;
            triedLocalProbes = true;
            setLoading(false);
            await Promise.allSettled(enabled.map((engine) => apiCall('hosts/test', { hostId: local.id, engine, passive: true })));
            if (isCurrent()) {
              const refreshed = await apiCall('state');
              if (isCurrent()) applyState(refreshed.state);
            }
          } catch (err) {
            if (isCurrent() && !silent) notify('err', 'settings.refreshFailed', { detail: translateMessage(err) });
          } finally {
            if (requestId.current === id) reading.current = false;
            if (isCurrent()) setLoading(false);
          }
        }, [applyState, notify, triggerAutoQuotaIfNeeded]);

        useEffect(() => {
          active.current = true;
          const finishRead = () => {
            requestId.current++;
            reading.current = false;
            setLoading(false);
          };
          const syncMutation = (key, next, succeeded) => {
            setBusyKey(key);
            if (key) {
              if (confirmed.current) finishRead();
              setSaved(false);
            }
            if (next) {
              finishRead();
              applyState(next);
            } else if (succeeded) {
              finishRead();
              void loadState(true);
            }
          };
          const syncAutosave = ({ next, error, saved = false, deferredRestart = false, starting }) => {
            if (next || error) finishRead();
            if (next) applyState(next);
            else setState(optimisticState(confirmed.current));
            if (starting) {
              setBanner(null);
              setSavedDeferred(false);
            }
            if (error) notifyError(error);
            setSaving(Boolean(autosaveTask));
            setSaved(saved && !settingsBusyKey);
            if (saved && !settingsBusyKey && deferredRestart) setSavedDeferred(true);
          };
          const view = { syncMutation, syncAutosave };
          settingsViews.add(view);
          void loadState();
          return () => {
            settingsViews.delete(view);
            active.current = false;
            requestId.current += 1;
            reading.current = false;
          };
        }, [applyState, loadState, notifyError]);

        const hasPendingCodexFlow = state?.hosts?.some((host) => host.auth?.codex?.activeFlow);
        useEffect(() => {
          if (!hasPendingCodexFlow) return;
          const timer = setInterval(() => loadState(true), 2500);
          return () => clearInterval(timer);
        }, [hasPendingCodexFlow, loadState]);

        const runAction = async (key, fn, success) => {
          if (settingsBusyKey) return false;
          publishMutation(key);
          setBanner(null);
          let next;
          let succeeded = false;
          try {
            // Let queued lightweight writes settle before starting a heavy mutation.
            await autosaveTask;
            const res = await fn();
            next = res?.state;
            succeeded = true;
            if (active.current && success) {
              const message = typeof success === 'function' ? success(res) : { key: success };
              if (message) setBanner({ kind: message.kind || 'ok', message });
            }
            return res || true;
          } catch (err) {
            if (active.current) notifyError(err);
            return false;
          } finally {
            publishMutation('', next, succeeded);
          }
        };
        const busy = Boolean(busyKey);
        const post = (key, endpoint, payload, success) => runAction(key, () => apiCall(endpoint, payload), success);
        const saveSettings = (patch) => {
          if (settingsBusyKey) return;
          const sidebar = typeof patch.ui?.showSidebarEntry === 'boolean' && onSidebarPreference
            ? { apply: onSidebarPreference, confirmed: confirmed.current?.ui?.showSidebarEntry }
            : null;
          enqueueAutosave(patch, sidebar);
        };
        const enginePatch = (id, update) => {
          const patch = typeof update === 'function' ? update(optimisticState(confirmed.current).engines[id]) : update;
          if (patch) saveSettings({ engines: { [id]: patch } });
        };
        const hosts = state?.hosts || [];
        const local = hosts.find((host) => host.type === 'local');
        const addHost = (payload) => runAction('add-host:' + payload.sshTarget, async () => {
          const result = await apiCall('hosts/save', payload);
          if (active.current && result.state) applyState(result.state);
          if (active.current) setAddingHost(false);
          const engine = Object.keys(ENGINES).find((key) => state.engines?.[key]?.enabled);
          if (!engine || !result.host?.id) return result;
          try {
            return await apiCall('hosts/test', { hostId: result.host.id, engine });
          } catch (err) {
            if (active.current) notifyError(err);
            return result;
          }
        });

        return jsxs('div', {
          className: 'dab-root dab-settings-' + variant, 'data-settings-section': 'external-agents',
          children: [
            jsxs('div', {
              className: 'dab-header',
              children: [
                variant === 'page' && jsx('h2', { className: 'dab-title', children: t('nav.title') }),
                jsxs('div', {
                  className: 'dab-header-actions',
                  children: [
                    jsx('span', {
                      role: 'status', className: 'dab-muted',
                      children: saving
                        ? t('common.saving')
                        : loading
                          ? t('common.loading')
                          : saved
                            ? t(savedDeferred ? 'settings.savedDeferred' : 'settings.saved')
                            : '',
                    }),
                    button(t('common.refresh'), async () => {
                      await loadState(false, { refreshModels: true });
                      if (!active.current) return;
                      const cur = confirmed.current;
                      const localHost = cur?.hosts?.find((h) => h.id === 'local');
                      if (localHost) void refreshHostQuota(localHost.id, '', { force: true });
                    }, { disabled: busy || loading }),
                  ],
                }),
              ],
            }),
            banner && jsxs('div', {
              className: 'dab-banner dab-banner-' + banner.kind, role: banner.kind === 'err' ? 'alert' : 'status',
              children: [
                translateMessage(banner.message),
                button(t('common.close'), () => setBanner(null)),
              ],
            }),
            state && jsxs('section', {
              className: 'dab-section',
              children: [
                jsx('h3', { className: 'dab-section-title', children: t('settings.sectionEngines') }),
                jsxs('div', {
                  className: 'dab-card dab-list',
                  children: [
                    ...Object.keys(ENGINES).filter((id) => state.engines?.[id]).map((id) => jsx(EngineSettings, {
                      id, engine: state.engines[id], busy, save: (patch) => enginePatch(id, patch),
                    }, id)),
                    jsx('div', {
                      className: 'dab-list-item', 'data-subagent-bridge-card': '1',
                      children: jsx(Toggle, {
                        label: t('settings.native'),
                        title: t(state.subagents?.dshSupported === false ? 'settings.nativeUnavailable' : 'settings.nativeHint'),
                        disabled: busy,
                        checked: state.subagents?.enabled !== false,
                        onChange: (enabled) => saveSettings({ subagents: { enabled } }),
                      }),
                    }),
                    jsx('div', {
                      className: 'dab-list-item', 'data-automation-bridge-card': '1',
                      children: jsx(Toggle, {
                        label: t('settings.automation'),
                        title: t('settings.automationHint'),
                        disabled: busy,
                        checked: state.automation?.enabled === true,
                        onChange: (enabled) => saveSettings({ automation: { enabled } }),
                      }),
                    }),
                    jsx(PluginToolsSettings, {
                      pluginTools: state.pluginTools,
                      busy,
                      save: (patch) => saveSettings({ pluginTools: patch }),
                    }),
                  ],
                }),
              ],
            }),
            state && jsxs('section', {
              className: 'dab-section',
              children: [
                jsxs('div', {
                  className: 'dab-section-head',
                  children: [
                    jsx('h3', { className: 'dab-section-title', children: t('settings.sectionHosts') }),
                    !addingHost && button(t('settings.addSshHost'), () => setAddingHost(true), { disabled: busy }),
                  ],
                }),
                addingHost && jsx(SshHostPicker, {
                  sshConfig: state.sshConfig, defaultProxy: [local?.env?.HTTPS_PROXY, local?.env?.HTTP_PROXY].find((value) => value && value !== '[redacted]'),
                  busyKey, onQuickAdd: addHost, onManualAdd: addHost,
                  onRefreshSsh: () => loadState(true), onCancel: () => setAddingHost(false),
                }),
                !hosts.some((host) => host.type === 'ssh') && !addingHost && jsx('div', {
                  className: 'dab-muted', children: t('settings.noSshHosts'),
                }),
                ...hosts.map((host) => jsx(HostCard, {
                  host, busyKey, quotaLoading, enginesEnabled: state.engines,
                  onRefreshQuota: refreshHostQuota,
                  onExpandHost: handleExpandHost,
                  mounts: (state.mounts || []).filter((mount) => mount.hostId === host.id),
                  onNotify: notify,
                  onTest: (hostId, engine) => post('test:' + hostId + ':' + engine, 'hosts/test', { hostId, engine }),
                  onStartLogin: (hostId, engine, opts = {}) => {
                    invalidateClientQuota(hostId, engine);
                    return post(
                      'auth-start:' + hostId + ':' + engine, 'auth/start', { hostId, engine, ...opts },
                      (res) => res.flow?.completed ? { key: 'auth.loggedIn' } : null,
                    );
                  },
                  onSubmitLogin: (hostId, engine, flowId, codeOrUrl) => {
                    invalidateClientQuota(hostId, engine);
                    return post(
                      'auth-submit:' + hostId + ':' + engine, 'auth/submit', { flowId, codeOrUrl }, 'auth.loggedIn',
                    );
                  },
                  onCancelLogin: (hostId, engine, flowId) => post('auth-cancel:' + hostId + ':' + engine, 'auth/cancel', { hostId, engine, flowId }),
                  onLogout: (hostId, engine) => {
                    invalidateClientQuota(hostId, engine);
                    return post(
                      'auth-logout:' + hostId + ':' + engine, 'auth/logout', { hostId, engine },
                      (res) => res.result?.warning
                        ? { kind: 'warn', key: 'auth.logoutWarning', params: { detail: res.result.warning } }
                        : { key: 'auth.logoutDone' },
                    );
                  },
                  onSaveEdit: (payload) => {
                    invalidateClientQuota(host.id);
                    return post(
                      'save-host:' + host.id, 'hosts/save', payload,
                      (res) => ({ key: res?.deferredRestart ? 'settings.savedDeferred' : 'settings.saved' }),
                    );
                  },
                  onDelete: (hostId) => {
                    invalidateClientQuota(hostId);
                    return post('delete-host:' + hostId, 'hosts/delete', { hostId, force: true }, 'host.removed');
                  },
                  onMigrateRemoteAuth: (hostId) => {
                    invalidateClientQuota(hostId);
                    return post(
                      'migrate-remote-auth:' + hostId, 'hosts/migrate-remote-auth', { hostId, copyExisting: true }, 'host.upgraded',
                    );
                  },
                  onAddMount: (payload) => post('mount-add', 'mounts/add', payload, 'mounts.added'),
                  onReattachMount: (mountId) => post('mount-reattach:' + mountId, 'mounts/reattach', { mountId }, 'mounts.reattached'),
                  onRemoveMount: (mountId) => post(
                    'mount-remove:' + mountId, 'mounts/remove', { mountId },
                    (res) => res.result?.warning
                      ? { kind: 'warn', key: 'mounts.anchorKept' }
                      : { key: 'mounts.removed' },
                  ),
                }, host.id)),
              ],
            }),
            state && jsxs('div', {
              className: 'dab-advanced', 'data-advanced-settings': '1',
              children: [
                jsxs(Button, {
                  size: 'sm', className: 'dab-settings-disclosure', 'aria-expanded': advancedOpen,
                  onClick: () => setAdvancedOpen((value) => !value),
                  children: [t('settings.advanced'), jsx(advancedOpen ? IconChevronUpOutlineRegular : IconChevronDownOutlineRegular, { size: 12 })],
                }),
                jsxs('div', {
                  className: 'dab-card dab-list', hidden: !advancedOpen,
                  children: [
                    state.storage && jsx(LocalStorageSettings, {
                      storage: state.storage, busy,
                      save: (patch) => {
                        invalidateClientQuota('local');
                        return post('save-storage', 'settings', patch, 'settings.saved');
                      },
                    }),
                    jsxs('div', {
                      className: 'dab-list-item',
                      children: [
                        jsx('strong', { children: t('settings.cliPaths') }),
                        ...Object.keys(ENGINES).filter((id) => state.engines?.[id]).map((id) => jsx(CliPathField, {
                          label: ENGINES[id], value: state.engines[id].defaultCliPath || '', disabled: busy,
                          save: (defaultCliPath) => post(
                            'save-cli:' + id, 'settings', { engines: { [id]: { defaultCliPath } } }, 'settings.saved',
                          ),
                        }, id)),
                      ],
                    }),
                    jsx('div', {
                      className: 'dab-list-item',
                      children: jsx(Toggle, {
                        label: t('settings.sidebarEntry'), checked: state.ui?.showSidebarEntry === true, disabled: busy,
                        onChange: (showSidebarEntry) => saveSettings({ ui: { showSidebarEntry } }),
                      }),
                    }),
                    jsx(Maintenance, { state, busy, runAction, notify, loadState }),
                  ],
                }),
              ],
            }),
          ],
        });
      }

      module.exports = { ExternalAgentsSection };
    };

    // --- module: ./directory-modal.cjs ---
    __modules["./directory-modal.cjs"] = function (require, module, exports) {
      "use strict";

      const React = require("react");
      const jsx = require("react/jsx-runtime");
      const { useState, useEffect, useCallback, useMemo, useRef } = React;
      const {
        Button,
        Checkbox,
        IconCloseOutlineRegular,
        IconFolderCloseRegular,
        IconFolderOpenOutlineRegular,
        IconPlusOutlineRegular,
        Input,
        Modal,
        Pill,
      } = require("@deepseek-ai/dsh-client-ui-primitives");
      const {
        apiCall,
        buildPosixCrumbs,
        basenameOfPath,
        LOCAL_VIRTUAL_ROOT,
        isDirectoryPickerUnavailableError,
      } = require("./api.cjs");
      const { OsIcon, DriveOutlineIcon } = require("./icons.cjs");
      const { SshHostPicker } = require("./hosts-ui.cjs");
      const { useRemoteDirListing, RemoteDirList } = require("./remote-browser.cjs");
      const { useBridgeI18n, localizedError, translateMessage } = require("./i18n.cjs");

      /**
       * Unified Local + Remote SSH directory picker registered into DSH's native
       * `sidebar.workspaces.directoryFlow` / `conversation.hero.workspace.directoryFlow` /
       * `workspace.picker.directoryFlow` slots.
       */
      function UnifiedDirectoryFlow(props) {
        const {
          open,
          busy,
          onPicked,
          onCancel,
          listDirectory,
          createDirectory,
          hasNativeDesktopPicker,
          pickNativeDirectory,
        } = props;
        const { t } = useBridgeI18n();
        const [bridgeState, setBridgeState] = useState(null);
        const [activeTab, setActiveTab] = useState('local'); // 'local' | hostId | '__add_ssh__'
        const [loading, setLoading] = useState(false);
        const [submitting, setSubmitting] = useState(false);
        const [error, setError] = useState('');
        const [showHidden, setShowHidden] = useState(false);

        // Local directory state
        const [localListing, setLocalListing] = useState(null);
        const [creatingFolder, setCreatingFolder] = useState(false);
        const [newFolderName, setNewFolderName] = useState('');

        // Remote directory state (shared race-safe SSH browser hook)
        const [remoteTitleDraft, setRemoteTitleDraft] = useState('');

        // Path editing bar
        const [editingPath, setEditingPath] = useState(false);
        const [pathDraft, setPathDraft] = useState('');

        // SSH picker busy key
        const [pickerBusyKey, setPickerBusyKey] = useState('');
        const abortRef = useRef(null);
        const activeTabRef = useRef('local');
        const useBridgeLocalRef = useRef(Boolean(hasNativeDesktopPicker));

        const remoteBrowser = useRemoteDirListing({
          onPlatformDetected: (hostId, platform) => {
            setBridgeState((prev) => {
              if (!prev || !Array.isArray(prev.hosts)) return prev;
              let changed = false;
              const hosts = prev.hosts.map((h) => {
                if (h.id === hostId && h.platform !== platform) {
                  changed = true;
                  return { ...h, platform };
                }
                return h;
              });
              return changed ? { ...prev, hosts } : prev;
            });
          },
          onListingLoaded: () => {
            setEditingPath(false);
          },
        });
        const remoteListing = remoteBrowser.listing;

        const localHost = useMemo(
          () => (bridgeState?.hosts || []).find((h) => h.id === 'local') || null,
          [bridgeState]
        );
        const sshHosts = useMemo(
          () => (bridgeState?.hosts || []).filter((h) => h.type === 'ssh'),
          [bridgeState]
        );
        const activeRemoteHost = useMemo(
          () => sshHosts.find((h) => h.id === activeTab) || null,
          [sshHosts, activeTab]
        );
        const localDefaultProxy = useMemo(() => {
          return [localHost?.env?.HTTPS_PROXY, localHost?.env?.HTTP_PROXY].find((value) => value && value !== '[redacted]') || '';
        }, [localHost]);

        const loadBridgeState = useCallback(async () => {
          try {
            const data = await apiCall('state');
            setBridgeState(data.state);
            return data.state;
          } catch {
            return null;
          }
        }, []);

        const loadLocalDirViaBridge = useCallback(async (targetPath, signal) => {
          const data = await apiCall('hosts/list-dirs', {
            hostId: 'local',
            localPath: targetPath || '',
            showHidden: true,
          }, { signal });
          if (signal?.aborted) return null;
          return data.listing;
        }, []);

        const loadLocalDir = useCallback(async (targetPath) => {
          abortRef.current?.abort();
          const ctrl = new AbortController();
          abortRef.current = ctrl;
          setLoading(true);
          setError('');
          try {
            let res;
            const forceBridge =
              useBridgeLocalRef.current ||
              typeof listDirectory !== 'function' ||
              targetPath === LOCAL_VIRTUAL_ROOT;
            if (forceBridge) {
              res = await loadLocalDirViaBridge(targetPath, ctrl.signal);
            } else {
              try {
                res = await listDirectory(targetPath || undefined, ctrl.signal);
              } catch (err) {
                if (ctrl.signal.aborted || activeTabRef.current !== 'local') return;
                if (isDirectoryPickerUnavailableError(err)) {
                  useBridgeLocalRef.current = true;
                  res = await loadLocalDirViaBridge(targetPath, ctrl.signal);
                } else {
                  throw err;
                }
              }
            }
            if (ctrl.signal.aborted || activeTabRef.current !== 'local' || !res) return;
            setLocalListing(res);
            setEditingPath(false);
          } catch (err) {
            if (ctrl.signal.aborted || activeTabRef.current !== 'local') return;
            setError(err);
          } finally {
            if (!ctrl.signal.aborted && activeTabRef.current === 'local') setLoading(false);
          }
        }, [listDirectory, loadLocalDirViaBridge]);

        const loadRemoteDir = useCallback((hostId, targetPath, hidden) => {
          setError('');
          return remoteBrowser.loadDir(hostId, targetPath, hidden, {
            guardFn: () => activeTabRef.current === hostId,
          });
        }, [remoteBrowser.loadDir]);

        // Reset & load when modal opens
        useEffect(() => {
          if (!open) {
            abortRef.current?.abort();
            remoteBrowser.abort();
            return;
          }
          let cancelled = false;
          let platformRefreshTimer = null;
          useBridgeLocalRef.current = Boolean(hasNativeDesktopPicker);
          setError('');
          remoteBrowser.setError('');
          setEditingPath(false);
          setCreatingFolder(false);
          setNewFolderName('');
          setRemoteTitleDraft('');
          activeTabRef.current = 'local';
          setActiveTab('local');
          void loadBridgeState().then((st) => {
            if (cancelled || !st) return;
            const missingPlatform = (st.hosts || []).some((h) => h.type === 'ssh' && !h.platform);
            if (missingPlatform) {
              platformRefreshTimer = setTimeout(() => {
                if (!cancelled) void loadBridgeState();
              }, 1800);
            }
          });
          loadLocalDir(undefined);
          return () => {
            cancelled = true;
            if (platformRefreshTimer) clearTimeout(platformRefreshTimer);
          };
        }, [open, hasNativeDesktopPicker, loadBridgeState, loadLocalDir, remoteBrowser.abort, remoteBrowser.setError]);

        const switchTab = (nextTab) => {
          abortRef.current?.abort();
          remoteBrowser.abort();
          activeTabRef.current = nextTab;
          setActiveTab(nextTab);
          setError('');
          remoteBrowser.setError('');
          setEditingPath(false);
          setCreatingFolder(false);
          setRemoteTitleDraft('');
          if (nextTab === 'local') {
            setLoading(false);
            if (!localListing) loadLocalDir(undefined);
          } else if (nextTab !== '__add_ssh__') {
            remoteBrowser.reset();
            loadRemoteDir(nextTab, '~', showHidden);
          } else {
            setLoading(false);
          }
        };

        const handlePathSubmit = (e) => {
          e.preventDefault();
          const target = pathDraft.trim();
          if (!target) return;
          if (activeTab === 'local') {
            loadLocalDir(target);
          } else if (activeRemoteHost) {
            loadRemoteDir(activeRemoteHost.id, target, showHidden);
          }
        };

        const handleCreateLocalFolder = async (e) => {
          e.preventDefault();
          const name = newFolderName.trim();
          if (!name || !localListing?.path || localListing?.isVirtualRoot || localListing.path === LOCAL_VIRTUAL_ROOT) return;
          setSubmitting(true);
          setError('');
          try {
            let createdPath = '';
            if (useBridgeLocalRef.current || typeof createDirectory !== 'function') {
              const data = await apiCall('hosts/mkdir', {
                hostId: 'local',
                parentPath: localListing.path,
                name,
              });
              createdPath = data.createdPath || '';
            } else {
              try {
                createdPath = await createDirectory(localListing.path, name);
              } catch (err) {
                if (isDirectoryPickerUnavailableError(err)) {
                  useBridgeLocalRef.current = true;
                  const data = await apiCall('hosts/mkdir', {
                    hostId: 'local',
                    parentPath: localListing.path,
                    name,
                  });
                  createdPath = data.createdPath || '';
                } else {
                  throw err;
                }
              }
            }
            setCreatingFolder(false);
            setNewFolderName('');
            await loadLocalDir(createdPath || localListing.path);
          } catch (err) {
            setError(err);
          } finally {
            setSubmitting(false);
          }
        };

        const handlePickNativeLocal = async () => {
          if (typeof pickNativeDirectory !== 'function' || busy || submitting) return;
          setSubmitting(true);
          setError('');
          try {
            const picked = await pickNativeDirectory();
            if (typeof picked === 'string' && picked.trim()) {
              onPicked?.(picked.trim());
            }
          } catch (err) {
            setError(err);
          } finally {
            setSubmitting(false);
          }
        };

        const handleOpenLocal = (targetPath) => {
          const p = targetPath || localListing?.path;
          if (!p || p === LOCAL_VIRTUAL_ROOT || busy || submitting) return;
          onPicked?.(p);
        };

        const handleMountAndOpenRemote = async (targetRemotePath, customTitle) => {
          if (!activeRemoteHost || !targetRemotePath || busy || submitting) return;
          if (remoteListing?._hostId && remoteListing._hostId !== activeRemoteHost.id) return;
          setSubmitting(true);
          setError('');
          try {
            const title = String(customTitle !== undefined ? customTitle : remoteTitleDraft).trim()
              || (activeRemoteHost.name + ' · ' + (basenameOfPath(targetRemotePath) || 'root'));
            const data = await apiCall('mounts/add', {
              hostId: activeRemoteHost.id,
              remotePath: targetRemotePath,
              title,
            });
            if (data?.state) setBridgeState(data.state);
            const anchor = data?.mount?.localAnchor;
            if (!anchor) throw localizedError('dirModal.missingAnchor');
            onPicked?.(anchor);
          } catch (err) {
            setError(err);
          } finally {
            setSubmitting(false);
          }
        };

        const handleQuickAddSshInDialog = async (payload) => {
          const key = 'add-host:' + (payload.sshTarget || 'new');
          setPickerBusyKey(key);
          setError('');
          try {
            const saved = await apiCall('hosts/save', payload);
            if (saved?.state) setBridgeState(saved.state);
            const newHostId = saved?.host?.id;
            if (newHostId) {
              // Switch straight to browsing the newly added host
              remoteBrowser.reset();
              activeTabRef.current = newHostId;
              setActiveTab(newHostId);
              await loadRemoteDir(newHostId, '~', showHidden);
            }
          } catch (err) {
            setError(err);
          } finally {
            setPickerBusyKey('');
          }
        };

        if (!open) return null;

        const isLocalTab = activeTab === 'local';
        const isAddSshTab = activeTab === '__add_ssh__';
        const isLoading = isLocalTab ? loading : remoteBrowser.loading;
        const displayError = error || (!isLocalTab && !isAddSshTab ? remoteBrowser.error : '');
        const isLocalVirtualRoot = Boolean(isLocalTab && (localListing?.isVirtualRoot || localListing?.path === LOCAL_VIRTUAL_ROOT));
        const currentPath = isLocalTab ? (localListing?.path || '') : (remoteListing?.currentPath || '');
        const crumbs = isLocalTab
          ? (localListing?.crumbs || [])
          : buildPosixCrumbs(remoteListing?.currentPath || '/');
        const localEntries = (localListing?.entries || []).filter((e) => showHidden || !e.hidden);
        const remoteEntries = remoteListing?.dirs || [];
        const currentBaseName = isLocalVirtualRoot ? '' : basenameOfPath(currentPath);
        const isBusy = Boolean(busy || submitting);
        const derivedLocalParent = !isLocalVirtualRoot
          ? (localListing?.parentPath
              || (crumbs.length >= 2 ? crumbs[crumbs.length - 2].path : '')
              || (/^[A-Za-z]:[\\/]?$/.test(currentPath) ? LOCAL_VIRTUAL_ROOT : ''))
          : '';
        const activeParentPath = isLocalTab ? derivedLocalParent : remoteListing?.parentPath;

        return jsx.jsx(Modal, {
          open,
          onClose: () => {
            if (!isBusy) onCancel?.();
          },
          title: t('dirModal.title'),
          className: 'dab-dir-modal',
          headless: true,
          children: jsx.jsxs('div', {
            className: 'dab-dir-modal-scope',
            'data-unified-directory-dialog': 'true',
            onKeyDown: (e) => {
              if (e.key !== 'Escape') return;
              if (editingPath) {
                e.stopPropagation();
                setEditingPath(false);
              } else if (creatingFolder) {
                e.stopPropagation();
                setCreatingFolder(false);
                setNewFolderName('');
              }
            },
            children: [
              // Modal Header + Host Tabs + Breadcrumbs
              jsx.jsxs('div', {
                className: 'dab-modal-header',
                children: [
                  jsx.jsxs('div', {
                    className: 'dab-modal-title-row',
                    children: [
                      jsx.jsx('h2', { id: 'dab-dir-modal-title', className: 'dab-modal-title', children: t('dirModal.title') }),
                      jsx.jsx(Button, {
                        variant: 'ghost',
                        size: 'sm',
                        className: 'dab-modal-close',
                        'aria-label': t('common.close'),
                        disabled: isBusy,
                        onClick: () => onCancel?.(),
                        children: jsx.jsx(IconCloseOutlineRegular, { size: 14 }),
                      }),
                    ],
                  }),

                  jsx.jsxs('div', {
                    className: 'dab-host-tabs',
                    role: 'tablist',
                    'aria-label': t('dirModal.title'),
                    'data-dialog-host-tabs': 'true',
                    onKeyDown: (e) => {
                      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                      const tabIds = ['local', ...sshHosts.map((h) => h.id), '__add_ssh__'];
                      const idx = tabIds.indexOf(activeTab);
                      if (idx < 0 || tabIds.length <= 1) return;
                      e.preventDefault();
                      const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabIds.length) % tabIds.length;
                      switchTab(tabIds[nextIdx]);
                    },
                    children: [
                      jsx.jsxs(Pill, {
                        active: isLocalTab,
                        role: 'tab',
                        'aria-selected': isLocalTab,
                        className: 'dab-host-tab',
                        'data-host-tab': 'local',
                        'data-modal-autofocus': '',
                        disabled: isBusy,
                        onClick: () => switchTab('local'),
                        children: [
                          jsx.jsx(OsIcon, {
                            platform: localHost?.platform || localListing?.platform,
                            hostType: 'local',
                            size: 13.5,
                          }),
                          jsx.jsx('span', { children: t('common.local') }),
                        ],
                      }),
                      sshHosts.map((h) =>
                        jsx.jsxs(Pill, {
                          active: activeTab === h.id,
                          role: 'tab',
                          'aria-selected': activeTab === h.id,
                          className: 'dab-host-tab',
                          'data-host-tab': h.id,
                          disabled: isBusy,
                          onClick: () => switchTab(h.id),
                          children: [
                            jsx.jsx(OsIcon, {
                              platform: h.platform || h.lastProbe?.platform || h.lastProbes?.codex?.platform,
                              hostType: 'ssh',
                              size: 13.5,
                            }),
                            jsx.jsx('span', { children: h.name }),
                          ],
                        }, h.id)
                      ),
                      jsx.jsxs(Pill, {
                        active: isAddSshTab,
                        role: 'tab',
                        'aria-selected': isAddSshTab,
                        className: 'dab-host-tab',
                        'data-host-tab': '__add_ssh__',
                        disabled: isBusy,
                        onClick: () => switchTab('__add_ssh__'),
                        children: [
                          jsx.jsx(IconPlusOutlineRegular, { size: 12.5 }),
                          jsx.jsx('span', { children: t('dirModal.addSsh') }),
                        ],
                      }),
                    ],
                  }),

                  !isAddSshTab && (editingPath
                    ? jsx.jsxs('form', {
                        className: 'dab-crumb-bar',
                        onSubmit: handlePathSubmit,
                        children: [
                          jsx.jsx(Input, {
                            className: 'dab-input-grow dab-mono',
                            autoFocus: true,
                            value: pathDraft,
                            onChange: (e) => setPathDraft(e.target.value),
                            placeholder: isLocalTab ? t('dirModal.localPathPlaceholder') : t('dirModal.remotePathPlaceholder'),
                          }),
                          jsx.jsx(Button, {
                            type: 'submit',
                            size: 'sm',
                            variant: 'primary',
                            disabled: isBusy || isLoading,
                            children: t('common.jump'),
                          }),
                          jsx.jsx(Button, {
                            size: 'sm',
                            variant: 'outline',
                            disabled: isBusy,
                            onClick: () => setEditingPath(false),
                            children: t('common.cancel'),
                          }),
                        ],
                      })
                    : jsx.jsxs('div', {
                        className: 'dab-crumb-bar',
                        children: [
                          jsx.jsx(Button, {
                            size: 'sm',
                            variant: 'outline',
                            disabled: isBusy || isLoading || (!isLocalTab && !activeRemoteHost),
                            onClick: () => isLocalTab
                              ? loadLocalDir(localListing?.home)
                              : (activeRemoteHost && loadRemoteDir(activeRemoteHost.id, '~', showHidden)),
                            children: t('common.home'),
                          }),
                          activeParentPath && activeParentPath !== currentPath && jsx.jsx(Button, {
                            size: 'sm',
                            variant: 'outline',
                            title: t('common.goUp'),
                            'aria-label': t('common.goUp'),
                            disabled: isBusy || isLoading || (!isLocalTab && !activeRemoteHost),
                            onClick: () => isLocalTab
                              ? loadLocalDir(activeParentPath)
                              : (activeRemoteHost && loadRemoteDir(activeRemoteHost.id, activeParentPath, showHidden)),
                            children: '↑',
                          }),
                          jsx.jsx('div', {
                            className: 'dab-crumbs',
                            children: crumbs.map((c, idx) =>
                              jsx.jsxs(React.Fragment, {
                                children: [
                                  idx > 0 && crumbs[idx - 1]?.path !== '/' && crumbs[idx - 1]?.name !== '/' && jsx.jsx('span', { className: 'dab-muted', children: '/' }),
                                  jsx.jsx('button', {
                                    type: 'button',
                                    className: 'dab-crumb-btn' + (idx === crumbs.length - 1 ? ' dab-crumb-btn-cur' : ''),
                                    disabled: isBusy || isLoading || (!isLocalTab && !activeRemoteHost),
                                    title: c.path === LOCAL_VIRTUAL_ROOT ? t('common.thisPc') : c.path,
                                    onClick: () => isLocalTab
                                      ? loadLocalDir(c.path)
                                      : (activeRemoteHost && loadRemoteDir(activeRemoteHost.id, c.path, showHidden)),
                                    children: c.path === LOCAL_VIRTUAL_ROOT ? t('common.thisPc') : c.name,
                                  }),
                                ],
                              }, c.path)
                            ),
                          }),
                          isLocalTab && hasNativeDesktopPicker && typeof pickNativeDirectory === 'function' && jsx.jsx(Button, {
                            size: 'sm',
                            variant: 'outline',
                            icon: jsx.jsx(IconFolderOpenOutlineRegular, { size: 14 }),
                            title: t('common.systemPickerTitle'),
                            disabled: isBusy,
                            onClick: () => void handlePickNativeLocal(),
                            children: t('common.systemPicker'),
                          }),
                          jsx.jsx(Button, {
                            size: 'sm',
                            variant: 'outline',
                            disabled: isBusy || isLoading,
                            onClick: () => {
                              setPathDraft(isLocalVirtualRoot ? '' : currentPath);
                              setEditingPath(true);
                            },
                            children: t('common.editPath'),
                          }),
                        ],
                      })),
                ],
              }),

              // Modal Body
              jsx.jsxs('div', {
                className: 'dab-modal-body',
                children: [
                  displayError && jsx.jsx('div', {
                    role: 'alert',
                    className: 'dab-banner dab-banner-err',
                    children: translateMessage(displayError),
                  }),

                  isAddSshTab
                    ? jsx.jsx(SshHostPicker, {
                        sshConfig: bridgeState?.sshConfig,
                        defaultProxy: localDefaultProxy,
                        busyKey: pickerBusyKey,
                        onQuickAdd: handleQuickAddSshInDialog,
                        onManualAdd: handleQuickAddSshInDialog,
                        onRefreshSsh: () => loadBridgeState(),
                        onCancel: () => switchTab('local'),
                      })
                    : isLoading
                      ? jsx.jsx('div', {
                          className: 'dab-muted',
                          children: isLocalTab
                            ? t('dirModal.loadingLocal')
                            : t('dirModal.loadingRemote', { host: activeRemoteHost?.name || '' }),
                        })
                      : isLocalTab
                        ? jsx.jsxs(React.Fragment, {
                            children: [
                              creatingFolder && !isLocalVirtualRoot && jsx.jsxs('form', {
                                className: 'dab-row dab-new-folder-form',
                                onSubmit: handleCreateLocalFolder,
                                children: [
                                  jsx.jsx(Input, {
                                    className: 'dab-input-grow',
                                    autoFocus: true,
                                    value: newFolderName,
                                    onChange: (e) => setNewFolderName(e.target.value),
                                    placeholder: t('common.newFolderPlaceholder'),
                                  }),
                                  jsx.jsx(Button, {
                                    type: 'submit',
                                    size: 'sm',
                                    variant: 'primary',
                                    disabled: isBusy || !newFolderName.trim(),
                                    children: t('common.create'),
                                  }),
                                  jsx.jsx(Button, {
                                    size: 'sm',
                                    variant: 'outline',
                                    onClick: () => {
                                      setCreatingFolder(false);
                                      setNewFolderName('');
                                    },
                                    children: t('common.cancel'),
                                  }),
                                ],
                              }),
                              localEntries.length === 0
                                ? jsx.jsx('div', { className: 'dab-muted', children: t('dirModal.emptyLocal') })
                                : localEntries.map((ent) =>
                                    jsx.jsxs('div', {
                                      className: 'dab-modal-dir-row',
                                      children: [
                                        jsx.jsxs('button', {
                                          type: 'button',
                                          className: 'dab-dir-name-btn',
                                          title: ent.path,
                                          onClick: () => loadLocalDir(ent.path),
                                          children: [
                                            ent.isDrive
                                              ? jsx.jsx(DriveOutlineIcon, { size: 15 })
                                              : jsx.jsx(IconFolderCloseRegular, { size: 15, className: 'dab-dir-icon' }),
                                            jsx.jsx('span', { className: 'dab-dir-name-text', children: ent.name }),
                                          ],
                                        }),
                                        jsx.jsx(Button, {
                                          size: 'sm',
                                          variant: 'outline',
                                          className: 'dab-row-open-btn',
                                          disabled: isBusy,
                                          onClick: () => handleOpenLocal(ent.path),
                                          children: t('common.open'),
                                        }),
                                      ],
                                    }, ent.path)
                                  ),
                            ],
                          })
                        : jsx.jsx(RemoteDirList, {
                            dirs: remoteEntries,
                            emptyText: t('dirModal.emptyRemote'),
                            actionLabel: t('dirModal.mountAndOpen'),
                            actionPrimary: true,
                            actionExtraClass: 'dab-row-open-btn',
                            rowClassName: 'dab-modal-dir-row',
                            iconSize: 15,
                            disabled: isBusy || !activeRemoteHost,
                            onNavigate: (d) => activeRemoteHost && loadRemoteDir(activeRemoteHost.id, d.path, showHidden),
                            onAction: (d) => activeRemoteHost && handleMountAndOpenRemote(d.path, activeRemoteHost.name + ' · ' + d.name),
                          }),
                ],
              }),

              // Modal Footer
              !isAddSshTab && jsx.jsxs('div', {
                className: 'dab-modal-footer',
                children: [
                  !isLocalTab && activeRemoteHost && jsx.jsxs('div', {
                    className: 'dab-row',
                    children: [
                      jsx.jsx('span', { className: 'dab-label dab-nowrap', children: t('dirModal.workspaceName') }),
                      jsx.jsx(Input, {
                        className: 'dab-input-grow',
                        value: remoteTitleDraft,
                        onChange: (e) => setRemoteTitleDraft(e.target.value),
                        placeholder: activeRemoteHost.name + ' · ' + (currentBaseName || t('dirModal.root')),
                      }),
                    ],
                  }),
                  jsx.jsxs('div', {
                    className: 'dab-row',
                    children: [
                      jsx.jsxs('div', {
                        className: 'dab-actions',
                        children: [
                          jsx.jsx(Checkbox, {
                            checked: showHidden,
                            label: t('common.showHidden'),
                            className: 'dab-compact-checkbox',
                            onChange: (next) => {
                              setShowHidden(next);
                              if (!isLocalTab && activeRemoteHost && currentPath) {
                                loadRemoteDir(activeRemoteHost.id, currentPath, next);
                              }
                            },
                          }),
                          isLocalTab && !isLocalVirtualRoot && jsx.jsx(Button, {
                            size: 'sm',
                            variant: 'outline',
                            disabled: isBusy || !currentPath,
                            onClick: () => setCreatingFolder((v) => !v),
                            children: t('common.newFolder'),
                          }),
                        ],
                      }),
                      jsx.jsxs('div', {
                        className: 'dab-actions',
                        children: [
                          jsx.jsx(Button, {
                            size: 'sm',
                            variant: 'outline',
                            disabled: isBusy,
                            onClick: () => onCancel?.(),
                            children: t('common.cancel'),
                          }),
                          jsx.jsx(Button, {
                            size: 'sm',
                            variant: 'primary',
                            disabled: isBusy || isLoading || !currentPath || isLocalVirtualRoot,
                            onClick: () => isLocalTab
                              ? handleOpenLocal(currentPath)
                              : handleMountAndOpenRemote(currentPath),
                            children: submitting
                              ? (isLocalTab ? t('common.opening') : t('dirModal.mounting'))
                              : (isLocalTab
                                  ? (t('common.open') + (currentBaseName ? ' "' + currentBaseName + '"' : ''))
                                  : (t('dirModal.mountAndOpen') + (currentBaseName ? ' "' + currentBaseName + '"' : ''))),
                          }),
                        ],
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
        });
      }

      module.exports = { UnifiedDirectoryFlow };
    };

    // --- module: ./btw-dock.cjs ---
    __modules["./btw-dock.cjs"] = function (require, module, exports) {
      'use strict';

      const React = require('react');
      const jsx = require('react/jsx-runtime');
      const { useState, useEffect, useCallback, useMemo, useRef } = React;
      const { Button, Tag } = require('@deepseek-ai/dsh-client-ui-primitives');
      const { apiCall, copyToClipboard } = require('./api.cjs');
      const { t, useBridgeI18n, localizedError, translateMessage } = require('./i18n.cjs');

      const SUBAGENT_CHAT_KIND = 'subagentchat';
      const SUBAGENT_CHAT_PREFIX = 'dsh-resource://subagentchat/session/';

      function buildSubagentChatAddress(parentSessionId, childSessionId, mode = 'continuable') {
        const query = new URLSearchParams({
          parent: String(parentSessionId || ''),
          mode: String(mode || 'continuable'),
        });
        return SUBAGENT_CHAT_PREFIX + encodeURIComponent(String(childSessionId || '')) + '?' + query.toString();
      }

      function insertTextIntoSessionDraft(ctx, sessions, targetSessionId, text) {
        if (!targetSessionId || !text) return false;
        try {
          const actx = sessions?.scope?.(targetSessionId);
          const conversation = ctx?.get?.('conversation');
          if (!actx || !conversation?.input?.for) return false;
          const input = conversation.input.for(actx);
          if (!input || typeof input.setDraft !== 'function') return false;
          const snap = input.state?.getSnapshot?.() || {};
          if (snap.phase === 'adjudicating' || snap.phase === 'submitting') return false;
          const curDraft = typeof snap.draft === 'string' ? snap.draft : '';
          const sep = curDraft.trim() ? '\n\n' : '';
          const payload = curDraft ? (curDraft + sep + text) : text;
          input.setDraft(payload);
          return true;
        } catch {
          return false;
        }
      }

      function stripBtwPrefixTitle(rawTitle) {
        const clean = String(rawTitle || '').replace(/^\[BTW[^\]]*\]\s*/i, '').trim();
        return clean || t('btw.promotedTitle');
      }

      /**
       * Lightweight client for v1.3+ native DSH `[BTW]` subagent nodes:
       * - Listens to `/api/agent-bridge/events` SSE for `open_subagent` notifications
       *   so `/btw` automatically focuses the native `subagentchat` tab in the right sidebar;
       * - Exposes `btw-node/*` helper actions for `BtwNodeActionDock`.
       */
      function createBtwNodeClient({ onOpenSubagentRequest } = {}) {
        const listeners = new Set();
        const knownBtwNodeIds = new Set();
        let eventSource = null;
        let reconnectTimer = null;
        let disposed = false;

        const notify = () => {
          for (const fn of listeners) {
            try { fn(); } catch {}
          }
        };

        const connectEvents = () => {
          if (disposed || typeof EventSource === 'undefined') return;
          if (eventSource) return;
          try {
            const es = new EventSource('api/agent-bridge/events');
            eventSource = es;
            es.onmessage = (ev) => {
              if (!ev?.data) return;
              let payload;
              try {
                payload = JSON.parse(ev.data);
              } catch {
                return;
              }
              if ((payload?.type === 'open-subagent' || payload?.type === 'open_subagent') && payload.childId) {
                knownBtwNodeIds.add(String(payload.childId));
                notify();
                try {
                  onOpenSubagentRequest?.({
                    parentSessionId: String(payload.parentSessionId || payload.sessionId || ''),
                    childId: String(payload.childId),
                    label: String(payload.label || ''),
                    target: String(payload.target || ''),
                    mode: String(payload.mode || 'continuable'),
                  });
                } catch {}
              }
            };
            es.onerror = () => {
              try { es.close(); } catch {}
              if (eventSource === es) eventSource = null;
              if (!disposed && !reconnectTimer) {
                reconnectTimer = setTimeout(() => {
                  reconnectTimer = null;
                  connectEvents();
                }, 3000);
              }
            };
          } catch {}
        };

        connectEvents();

        return {
          subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
          },
          isKnownBtwNode(childId) {
            return Boolean(childId && knownBtwNodeIds.has(String(childId)));
          },
          markKnownBtwNode(childId) {
            if (!childId) return;
            const cid = String(childId);
            if (!knownBtwNodeIds.has(cid)) {
              knownBtwNodeIds.add(cid);
              notify();
            }
          },
          async getBtwNodeInfo(childId) {
            if (!childId) return { ok: true, isBtw: false };
            return apiCall('btw-node/info?childId=' + encodeURIComponent(String(childId)));
          },
          async extractBtwNode(childId, { mode = 'latest', note = '' } = {}) {
            return apiCall('btw-node/extract', { childId, mode, note });
          },
          async sendBackBtwNode(childId, { parentSessionId = '', mode = 'latest', note = '' } = {}) {
            return apiCall('btw-node/send-back', { childId, parentSessionId, mode, note });
          },
          dispose() {
            disposed = true;
            if (reconnectTimer) {
              clearTimeout(reconnectTimer);
              reconnectTimer = null;
            }
            if (eventSource) {
              try { eventSource.close(); } catch {}
              eventSource = null;
            }
            listeners.clear();
          },
        };
      }

      /**
       * Lightweight native dock rendered right above the composer ONLY inside `[BTW]`
       * native DSH child conversations (`subagentchat` tabs or focused BTW subagents).
       */
      function BtwNodeActionDock({ sessionId, ctx, sessions, btwClient }) {
        const { t } = useBridgeI18n();
        const [listSnap, setListSnap] = useState(() => sessions?.list?.getSnapshot?.() || { byId: {} });
        const [remoteInfo, setRemoteInfo] = useState(null);
        const [busyAction, setBusyAction] = useState('');
        const [feedback, setFeedback] = useState(null);
        const toastTimer = useRef(null);
        const toastMounted = useRef(false);
        useEffect(() => {
          toastMounted.current = true;
          return () => {
            toastMounted.current = false;
            clearTimeout(toastTimer.current);
          };
        }, []);
        const checkedRef = useRef('');

        useEffect(() => {
          if (!sessions?.list?.subscribe) return;
          const sync = () => {
            try {
              setListSnap(sessions.list.getSnapshot() || { byId: {} });
            } catch {}
          };
          sync();
          return sessions.list.subscribe(sync);
        }, [sessions]);

        useEffect(() => {
          if (!btwClient?.subscribe) return;
          return btwClient.subscribe(() => {
            setRemoteInfo((prev) => (prev ? { ...prev } : prev));
          });
        }, [btwClient]);

        const summary = sessionId ? listSnap?.byId?.[sessionId] : null;
        const subagentAddr = useMemo(() => {
          if (!sessionId || !sessions?.subagentAddress) return undefined;
          try {
            return sessions.subagentAddress(sessionId);
          } catch {
            return undefined;
          }
        }, [sessions, sessionId, listSnap]);

        const isSubagentSession = Boolean(subagentAddr || summary?.origin === 'subagent');
        const titleLooksBtw = /^\[BTW\b/i.test(String(summary?.displayTitle || ''));
        const knownLocalBtw = Boolean(sessionId && btwClient?.isKnownBtwNode?.(sessionId));

        useEffect(() => {
          if (!sessionId || !isSubagentSession) {
            setRemoteInfo(null);
            return;
          }
          if (checkedRef.current === sessionId) return;
          checkedRef.current = sessionId;
          let cancelled = false;
          btwClient?.getBtwNodeInfo?.(sessionId)
            .then((info) => {
              if (cancelled) return;
              setRemoteInfo(info || null);
              if (info?.isBtw) btwClient?.markKnownBtwNode?.(sessionId);
            })
            .catch(() => {});
          return () => { cancelled = true; };
        }, [sessionId, isSubagentSession, btwClient]);

        const isBtwNode = Boolean(
          isSubagentSession && (knownLocalBtw || titleLooksBtw || remoteInfo?.isBtw)
        );

        const showToast = useCallback((kind, message) => {
          if (!toastMounted.current) return;
          clearTimeout(toastTimer.current);
          setFeedback({ kind, message });
          toastTimer.current = setTimeout(() => setFeedback(null), 3200);
        }, []);
        const feedbackText = feedback ? translateMessage(feedback.message) : '';

        const parentSessionId = String(
          subagentAddr?.parentSessionId || summary?.parentId || remoteInfo?.parentSessionId || ''
        );
        const isRunning = Boolean(summary?.running);

        const handleFillParent = useCallback(async () => {
          if (!sessionId || busyAction) return;
          setBusyAction('fill');
          setFeedback(null);
          try {
            const res = await btwClient.extractBtwNode(sessionId, { mode: 'latest' });
            const targetParent = parentSessionId || res?.parentSessionId || '';
            const text = String(res?.text || '').trim();
            if (!text) throw localizedError('btw.emptyAnswer');
            const inserted = targetParent ? insertTextIntoSessionDraft(ctx, sessions, targetParent, text) : false;
            if (inserted) {
              showToast('ok', { key: 'btw.inserted' });
            } else {
              await copyToClipboard(text);
              showToast('ok', { key: 'btw.copiedAnswer' });
            }
          } catch (err) {
            showToast('err', err);
          } finally {
            setBusyAction('');
          }
        }, [sessionId, busyAction, btwClient, parentSessionId, ctx, sessions, showToast]);

        const handleSendBack = useCallback(async () => {
          if (!sessionId || busyAction) return;
          setBusyAction('send');
          setFeedback(null);
          try {
            await btwClient.sendBackBtwNode(sessionId, {
              parentSessionId,
              mode: 'latest',
            });
            showToast('ok', { key: 'btw.sentBack' });
          } catch (err) {
            showToast('err', err);
          } finally {
            setBusyAction('');
          }
        }, [sessionId, busyAction, btwClient, parentSessionId, showToast]);

        const handlePromote = useCallback(async () => {
          if (!sessionId || busyAction || isRunning) return;
          if (typeof sessions?.fork !== 'function') {
            showToast('err', { key: 'btw.forkUnavailable' });
            return;
          }
          setBusyAction('promote');
          setFeedback(null);
          try {
            const newId = await sessions.fork({ sessionId, increaseTitle: true });
            const cleanTitle = stripBtwPrefixTitle(summary?.displayTitle || remoteInfo?.label);
            try {
              await apiCall('btw-node/promote-link', {
                newSessionId: newId,
                sourceSessionId: sessionId,
                title: cleanTitle,
              });
            } catch {}
            try {
              const binding = sessions.binding?.(newId);
              if (binding?.session?.rename && cleanTitle) {
                await binding.session.rename(cleanTitle);
              }
            } catch {}
            const wsNav = ctx?.get?.('uiWorkspace');
            if (typeof wsNav?.openSession === 'function') {
              wsNav.openSession(newId);
            }
            showToast('ok', { key: 'btw.promoted' });
          } catch (err) {
            showToast('err', err);
          } finally {
            setBusyAction('');
          }
        }, [sessionId, busyAction, isRunning, sessions, summary, remoteInfo, ctx, showToast]);

        if (!isBtwNode) return null;

        return jsx.jsx('div', {
          className: 'dab-btw-dock',
          'data-dab-btw-dock': '1',
          'data-btw-child-id': sessionId,
          children: jsx.jsxs('div', {
            className: 'dab-btw-dock-panel',
            children: [
              jsx.jsxs('div', {
                className: 'dab-btw-dock-left',
                children: [
                  jsx.jsx(Tag, { tone: 'neutral', children: t('btw.branchBadge') }),
                  feedback && jsx.jsx('span', {
                    role: feedback.kind === 'err' ? 'alert' : 'status',
                    'aria-live': 'polite',
                    className: 'dab-btw-dock-msg ' + (feedback.kind === 'ok' ? 'dab-btw-dock-msg-ok' : 'dab-btw-dock-msg-err'),
                    title: feedbackText,
                    children: feedbackText,
                  }),
                ],
              }),
              jsx.jsxs('div', {
                className: 'dab-btw-dock-actions',
                children: [
                  jsx.jsx(Button, {
                    size: 'sm',
                    variant: 'primary',
                    'data-dab-btw-fill': '1',
                    disabled: Boolean(busyAction) || isRunning,
                    title: t('btw.insertToMainTitle'),
                    onClick: () => void handleFillParent(),
                    children: busyAction === 'fill' ? t('btw.working') : t('btw.insertToMain'),
                  }),
                  jsx.jsx(Button, {
                    size: 'sm',
                    variant: 'outline',
                    'data-dab-btw-sendback': '1',
                    disabled: Boolean(busyAction) || isRunning,
                    title: t('btw.sendToMainTitle'),
                    onClick: () => void handleSendBack(),
                    children: busyAction === 'send' ? t('btw.working') : t('btw.sendToMain'),
                  }),
                  jsx.jsx(Button, {
                    size: 'sm',
                    variant: 'outline',
                    'data-dab-btw-promote': '1',
                    disabled: Boolean(busyAction) || isRunning,
                    title: t('btw.promoteTitle'),
                    onClick: () => void handlePromote(),
                    children: busyAction === 'promote' ? t('btw.working') : t('btw.promote'),
                  }),
                ],
              }),
            ],
          }),
        });
      }

      module.exports = {
        SUBAGENT_CHAT_KIND,
        SUBAGENT_CHAT_PREFIX,
        buildSubagentChatAddress,
        insertTextIntoSessionDraft,
        stripBtwPrefixTitle,
        createBtwNodeClient,
        BtwNodeActionDock,
      };
    };

    // --- module: ./tool-rows.cjs ---
    __modules["./tool-rows.cjs"] = function (require, module, exports) {
      'use strict';

      const React = require('react');
      const { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } = React;
      const { jsx, jsxs } = require('react/jsx-runtime');
      const { createSnapshotStore, defineStore } = require('@deepseek-ai/dsh-client-store');
      const {
        Button,
        DiffBlock,
        DisclosureRow,
        FileTypeIcon,
        HoverCard,
        IconApiOutlineRegular,
        IconBrowseOutlineRegular,
        IconChecklistOutlineRegular,
        IconChevronDownOutlineRegular,
        IconChevronUpOutlineRegular,
        IconClockOutlineRegular,
        IconCodeOutlineRegular,
        IconCompareSplitOutlineRegular,
        IconCordisPluginOutlineRegular,
        IconEditOutlineRegular,
        IconFolderCloseRegular,
        IconGlobeOutlineRegular,
        IconInspectOutlineRegular,
        IconNowrapFillRegular,
        IconQuestionOutlineRegular,
        IconSearchOutlineRegular,
        IconSparkleRegular,
        IconUsersOutlineRegular,
        IconWrapFillRegular,
        Menu,
        PathLabel,
        ReadBlock,
        SearchBlock,
        Tag,
        TerminalBlock,
        TextShimmer,
        Tooltip,
        WebBlock,
        languageForPath,
        useCodeHighlighter,
      } = require('@deepseek-ai/dsh-client-ui-primitives');
      const { basenameOfPath } = require('./api.cjs');
      const { useBridgeI18n, isBuiltinDefaultToolLabel, translateLegacyToolTarget } = require('./i18n.cjs');
      const { normalizeDisplayPath } = require('./file-paths.cjs');
      const {
        buildDiffLabels,
        buildReadLabels,
        buildTerminalLabels,
        localFileAddress,
        openLocalOrRemoteFile,
        relativizeToCwd,
        remoteFileAddress,
      } = require('./file-preview.cjs');

      const EXT_TOOL_EVENT_TYPE = 'plugin:agent-bridge/tool';
      const EXT_TOOL_NODE_KIND = 'ext-tool-call';

      const CHANGES_REVIEW_TAB_ID = 'dsh-multi-agent:changes-review';
      const CHANGES_REVIEW_TAB_KIND = 'agent-bridge-changes-review';
      const CHANGES_REVIEW_PREFIX = 'dsh-resource://agent-bridge-changes/session/';

      const COLLAPSED_ROWS = 4;
      const MAX_RENDERED_LINES = 5000;
      const GROUPED_NUM = new Intl.NumberFormat('en-US');

      function mergeExternalToolState(prev, event) {
        const d = event?.data && typeof event.data === 'object' ? event.data : {};
        const nextStatus = d.status || prev?.status || 'running';
        const terminalPrev = prev && (prev.status === 'completed' || prev.status === 'failed');
        const status = terminalPrev && nextStatus === 'running' ? prev.status : nextStatus;
        return {
          callId: String(d.callId || prev?.callId || ''),
          seq: prev?.seq ?? event?.seq ?? 0,
          engine: d.engine || prev?.engine || 'external',
          hostLabel: d.hostLabel || prev?.hostLabel || '',
          sessionId: d.sessionId || prev?.sessionId || '',
          isRemote: d.isRemote !== undefined ? Boolean(d.isRemote) : Boolean(prev?.isRemote),
          name: d.name || prev?.name || 'tool',
          category: d.category || prev?.category || 'tool',
          label: d.label || prev?.label || '',
          target: d.target || prev?.target || '',
          status,
          exitCode: typeof d.exitCode === 'number' ? d.exitCode : (prev?.exitCode ?? null),
          input: d.input || prev?.input || '',
          output: d.output || prev?.output || '',
          error: d.error || prev?.error || '',
          diffs: d.diffs ?? prev?.diffs ?? [],
        };
      }

      const TOOL_CATEGORIES = new Set(['command', 'read', 'edit', 'write', 'search', 'glob', 'web', 'mcp', 'subagent', 'spawn', 'message', 'wait']);
      const MCP_ACTIONS = {
        dsh_spawn_subagent: 'spawn',
        dsh_wait_subagent: 'wait',
        dsh_send_subagent_message: 'message',
        dsh_list_targets: 'targets',
        dsh_list_subagents: 'children',
        dsh_schedule: 'schedule',
        dsh_job: 'job',
      };
      const NATIVE_ACTION_CATEGORIES = new Set(Object.values(MCP_ACTIONS));
      const FILE_LINK_CATEGORIES = new Set(['read', 'edit', 'write']);
      const TOOL_NAMES = {
        command: /^(run_command|commandexecution|command|bash|pwsh|shell|terminal)$/,
        read: /^(read|read_file|view_file|view_file_outline|view_code_item)$/,
        edit: /^(edit|edit_file|replace_file_content|multi_replace_file_content|file_?change|apply_patch)$/,
        write: /^(write|write_file|write_to_file)$/,
        search: /^(search|grep|grep_search|ripgrep|codebase_search)$/,
        glob: /^(find_by_name|list_dir|glob|ls)$/,
        web: /^(search_web|web_?search|read_url_content|web_?fetch)$/,
        subagent: /^(collabagenttoolcall|invoke_subagent|subagent)$/,
        mcp: /^(mcp[_/].+|mcptoolcall|[a-z0-9_-]+\/[a-z0-9_.-]+)$/,
      };

      function resolveToolCategory(data) {
        const name = String(data.name || '').toLowerCase().trim();
        const mcp = name.match(/(?:^|[_/.-])(dsh_[a-z_]+)$/)?.[1];
        if (mcp && Object.hasOwn(MCP_ACTIONS, mcp)) return MCP_ACTIONS[mcp];
        if (/^(ask_question|ask_user_question|request_user_input)$/.test(name)) return 'ask';
        if (/^image_?view$/.test(name)) return 'image';
        if (TOOL_CATEGORIES.has(data.category)) return data.category;
        return Object.entries(TOOL_NAMES).find(([, pattern]) => pattern.test(name))?.[0];
      }

      function renderToolCategoryIcon(category) {
        switch (category) {
          case 'command': return jsx(IconApiOutlineRegular, {});
          case 'read':
          case 'image': return jsx(IconBrowseOutlineRegular, {});
          case 'edit':
          case 'write': return jsx(IconEditOutlineRegular, {});
          case 'search': return jsx(IconSearchOutlineRegular, {});
          case 'glob': return jsx(IconFolderCloseRegular, {});
          case 'web': return jsx(IconGlobeOutlineRegular, {});
          case 'subagent':
          case 'spawn':
          case 'wait':
          case 'message':
          case 'children': return jsx(IconUsersOutlineRegular, {});
          case 'mcp':
          case 'targets': return jsx(IconCordisPluginOutlineRegular, {});
          case 'schedule':
          case 'job': return jsx(IconClockOutlineRegular, {});
          case 'ask': return jsx(IconQuestionOutlineRegular, {});
          case 'todo': return jsx(IconChecklistOutlineRegular, {});
          default: return jsx(IconSparkleRegular, {});
        }
      }

      const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/m;

      function diffOpeningLine(diff) {
        const match = diff?.unifiedDiff?.match(HUNK_RE);
        return Number(match?.[3]) || null;
      }

      function splitContentLines(text) {
        if (!text) return [];
        return String(text).replace(/\r?\n$/, '').split(/\r?\n/);
      }

      function parseUnifiedDiffToHunks(diff) {
        const { unifiedDiff, oldText, newText } = diff || {};
        if (unifiedDiff) {
          const hunks = [];
          let current = null;
          let remaining = null;
          const flush = () => {
            if (current && current.lines.length > 0) hunks.push(current);
            current = null;
            remaining = null;
          };
          for (const line of String(unifiedDiff).split(/\r?\n/)) {
            const header = line.match(HUNK_RE);
            if (header) {
              flush();
              const oldStart = Number(header[1]);
              const oldLines = header[2] !== undefined ? Number(header[2]) : 1;
              const newStart = Number(header[3]);
              const newLines = header[4] !== undefined ? Number(header[4]) : 1;
              current = { oldStart, oldLines, newStart, newLines, lines: [] };
              remaining = [oldLines, newLines];
            } else if (current && remaining && (remaining[0] > 0 || remaining[1] > 0)) {
              const prefix = line[0];
              if (prefix === ' ' || prefix === '-' || prefix === '+') {
                current.lines.push(line);
                if (prefix === ' ' || prefix === '-') remaining[0] = Math.max(0, remaining[0] - 1);
                if (prefix === ' ' || prefix === '+') remaining[1] = Math.max(0, remaining[1] - 1);
              }
            }
          }
          flush();
          return hunks;
        }
        if (typeof oldText === 'string' || typeof newText === 'string') {
          const removed = oldText ? splitContentLines(oldText) : [];
          const added = newText ? splitContentLines(newText) : [];
          if (!removed.length && !added.length) return [];
          return [{
            oldStart: removed.length ? 1 : 0,
            oldLines: removed.length,
            newStart: added.length ? 1 : 0,
            newLines: added.length,
            lines: [
              ...removed.map((line) => '-' + line),
              ...added.map((line) => '+' + line),
            ],
          }];
        }
        return [];
      }

      function unifiedDiffToDiffBlocks(diff) {
        const { path, unifiedDiff, oldText, newText } = diff;
        if (!unifiedDiff) {
          return typeof newText === 'string' || typeof oldText === 'string'
            ? [{ path, oldText: oldText ?? null, newText: newText ?? '' }]
            : [];
        }
        const blocks = [];
        let remaining = null;
        let oldLines = [];
        let newLines = [];
        const join = (lines) => (lines.length ? lines.join('\n') + '\n' : '');
        const save = () => {
          if (oldLines.length || newLines.length) {
            blocks.push({ path, oldText: join(oldLines), newText: join(newLines) });
          }
          oldLines = [];
          newLines = [];
        };
        for (const line of unifiedDiff.split(/\r?\n/)) {
          const header = line.match(HUNK_RE);
          if (header) {
            save();
            remaining = [Number(header[2] ?? 1), Number(header[4] ?? 1)];
          } else if (remaining && (remaining[0] > 0 || remaining[1] > 0)) {
            if (line[0] === ' ' || line[0] === '-') { oldLines.push(line.slice(1)); remaining[0]--; }
            if (line[0] === ' ' || line[0] === '+') { newLines.push(line.slice(1)); remaining[1]--; }
          }
        }
        save();
        return blocks;
      }

      function countDiffs(diffs) {
        return diffs.reduce(
          (sum, diff) => ({
            added: sum.added + (diff.added || 0),
            removed: sum.removed + (diff.removed || 0),
          }),
          { added: 0, removed: 0 }
        );
      }

      function normalizedDiffs(data) {
        return (data.diffs || []).map((diff) => ({
          ...diff,
          path: normalizeDisplayPath(diff.path, data.isRemote),
          oldPath: normalizeDisplayPath(diff.oldPath, data.isRemote),
        }));
      }

      function selectTurnFileNodes(nodes) {
        return nodes.filter(
          (node) => node?.kind === EXT_TOOL_NODE_KIND
            && node.data?.status === 'completed'
            && !(typeof node.data?.exitCode === 'number' && node.data.exitCode !== 0)
            && node.data?.diffs?.length
        );
      }

      function groupChangedFiles(nodes, sessionId, cwd) {
        const files = new Map();
        for (const node of nodes) {
          if (node?.kind !== EXT_TOOL_NODE_KIND) continue;
          const data = node.data;
          for (const diff of normalizedDiffs(data)) {
            const lineStart = diffOpeningLine(diff);
            const hunks = parseUnifiedDiffToHunks(diff);
            const added = diff.added || 0;
            const deleted = diff.removed || 0;
            const existing = files.get(diff.path);
            if (existing) {
              existing.diffs.push(diff);
              existing.hunks.push(...hunks);
              existing.added += added;
              existing.deleted += deleted;
              existing.lineStart ||= lineStart;
              if (diff.truncated) existing.truncated = true;
            } else {
              const display = relativizeToCwd(diff.path, cwd) || diff.path;
              files.set(diff.path, {
                path: diff.path,
                display,
                basename: basenameOfPath(diff.path) || diff.path,
                lineStart,
                sessionId: sessionId || data.sessionId || '',
                isRemote: Boolean(data.isRemote),
                added,
                deleted,
                truncated: Boolean(diff.truncated),
                hunks,
                diffs: [diff],
              });
            }
          }
        }
        return [...files.values()].map((file) => {
          const firstDiff = file.diffs[0];
          const hasOld = file.hunks.some((h) => h.oldLines > 0) || (firstDiff && firstDiff.oldText !== null && firstDiff.oldText !== undefined && firstDiff.oldText !== '');
          const hasNew = file.hunks.some((h) => h.newLines > 0) || (firstDiff && firstDiff.newText !== '');
          return {
            ...file,
            before: file.hunks.length > 0 ? hasOld : true,
            after: file.hunks.length > 0 ? hasNew : true,
          };
        });
      }

      function changesReviewAddress({ sessionId, turn }) {
        return CHANGES_REVIEW_PREFIX + encodeURIComponent(String(sessionId || '')) + '/' + String(turn);
      }

      function parseChangesReviewAddress(address) {
        if (typeof address !== 'string' || !address.startsWith(CHANGES_REVIEW_PREFIX)) return undefined;
        const parts = address.slice(CHANGES_REVIEW_PREFIX.length).split('/');
        if (parts.length !== 2) return undefined;
        const [rawSessionId, rawTurn] = parts;
        if (!rawSessionId || !/^[1-9]\d*$/.test(rawTurn)) return undefined;
        try {
          return { sessionId: decodeURIComponent(rawSessionId), turn: Number(rawTurn) };
        } catch {
          return undefined;
        }
      }

      function changesReviewTabDefinition(t) {
        return {
          id: CHANGES_REVIEW_TAB_ID,
          kind: CHANGES_REVIEW_TAB_KIND,
          patterns: ['dsh-resource://agent-bridge-changes/**'],
          priority: 'extension',
          canOpen: (address) => parseChangesReviewAddress(address) !== undefined,
          title: (address) => {
            const parsed = parseChangesReviewAddress(address);
            return parsed ? t('review.title', { turn: String(parsed.turn) }) : address;
          },
        };
      }

      function createReviewStore() {
        return defineStore({
          init: () => ({ byTab: {} }),
          actions: {
            navigated: (draft, tabId, revision, index) => {
              const tab = draft.byTab[tabId];
              if (tab === undefined) {
                draft.byTab[tabId] = { index, split: true, wrap: false, navigated: revision };
              } else {
                tab.index = index;
                tab.navigated = revision;
              }
            },
            selected: (draft, tabId, index) => {
              if (draft.byTab[tabId]) draft.byTab[tabId].index = index;
            },
            toggledSplit: (draft, tabId) => {
              if (draft.byTab[tabId]) draft.byTab[tabId].split = !draft.byTab[tabId].split;
            },
            toggledWrap: (draft, tabId) => {
              if (draft.byTab[tabId]) draft.byTab[tabId].wrap = !draft.byTab[tabId].wrap;
            },
            forget: (draft, tabId) => {
              const next = {};
              for (const [id, value] of Object.entries(draft.byTab)) {
                if (id !== tabId) next[id] = value;
              }
              draft.byTab = next;
            },
          },
        });
      }

      function turnChangesKey(sessionId, turn) {
        return String(sessionId || '') + '\0' + String(turn);
      }

      function summarySignature(summary) {
        if (!summary) return '';
        return [
          summary.cwd || '',
          summary.isRemote ? '1' : '0',
          ...summary.files.map((file) => [
            file.path, file.display, file.added, file.deleted, file.hunks.length, file.truncated ? '1' : '0',
          ].join(':')),
        ].join('|');
      }

      function createTurnChangesRegistry() {
        const state = createSnapshotStore({});
        const signatures = new Map();
        const nodesByTurn = new Map();

        function commit(sessionId, turn, summary) {
          if (!sessionId || !Number.isSafeInteger(turn) || turn < 1) return;
          const key = turnChangesKey(sessionId, turn);
          const sig = summarySignature(summary);
          if (signatures.get(key) === sig) return;
          signatures.set(key, sig);
          state.update((draft) => {
            if (summary && summary.files.length > 0) draft[key] = summary;
            else delete draft[key];
          });
        }

        return {
          state,
          recordTurn(sessionId, turn, files, { cwd, isRemote } = {}) {
            if (!sessionId || !Number.isSafeInteger(turn) || turn < 1) return;
            const totals = files.reduce(
              (sum, file) => ({ added: sum.added + file.added, deleted: sum.deleted + file.deleted }),
              { added: 0, deleted: 0 }
            );
            commit(sessionId, turn, files.length > 0 ? {
              sessionId,
              turn,
              cwd: cwd || '',
              isRemote: Boolean(isRemote),
              files,
              total: files.length,
              added: totals.added,
              deleted: totals.deleted,
            } : null);
          },
          recordNode(node) {
            const data = node?.data;
            const turn = node?.location?.turn;
            const sessionId = data?.sessionId;
            if (!sessionId || !Number.isSafeInteger(turn) || turn < 1) return;
            if (!selectTurnFileNodes([node]).length) return;
            const key = turnChangesKey(sessionId, turn);
            let bucket = nodesByTurn.get(key);
            if (!bucket) {
              bucket = new Map();
              nodesByTurn.set(key, bucket);
            }
            bucket.set(data.callId || String(node.anchorSeq), node);
            const existing = state.getSnapshot()[key];
            const files = groupChangedFiles([...bucket.values()], sessionId, existing?.cwd);
            this.recordTurn(sessionId, turn, files, {
              cwd: existing?.cwd,
              isRemote: Boolean(data.isRemote || existing?.isRemote),
            });
          },
          reset() {
            signatures.clear();
            nodesByTurn.clear();
            state.set({});
          },
        };
      }

      // =========================================================================
      // Shared FileDiff (1:1 parity with @deepseek-ai/dsh-client-ui-deliverables)
      // =========================================================================

      function hunkRows(hunk) {
        let oldNo = hunk.oldStart;
        let newNo = hunk.newStart;
        return hunk.lines.map((line) => {
          const text = line.slice(1);
          if (line[0] === '+') return { kind: 'add', old: undefined, new: newNo++, text };
          if (line[0] === '-') return { kind: 'del', old: oldNo++, new: undefined, text };
          return { kind: 'context', old: oldNo++, new: newNo++, text };
        });
      }

      function splitRows(hunk) {
        const rows = [];
        let dels = [];
        let adds = [];
        const flush = () => {
          for (let at = 0; at < Math.max(dels.length, adds.length); at += 1) {
            const left = dels[at];
            const right = adds[at];
            rows.push({ ...(left !== undefined ? { left } : {}), ...(right !== undefined ? { right } : {}) });
          }
          dels = [];
          adds = [];
        };
        for (const row of hunkRows(hunk)) {
          if (row.kind === 'del') dels.push({ no: row.old, text: row.text, kind: 'del' });
          else if (row.kind === 'add') adds.push({ no: row.new, text: row.text, kind: 'add' });
          else {
            flush();
            rows.push({
              left: { no: row.old, text: row.text, kind: 'context' },
              right: { no: row.new, text: row.text, kind: 'context' },
            });
          }
        }
        flush();
        return rows;
      }

      function renderedHunks(hunks) {
        let budget = MAX_RENDERED_LINES;
        const kept = [];
        for (const hunk of hunks) {
          if (budget === 0) return { hunks: kept, truncated: true };
          kept.push(hunk.lines.length <= budget ? hunk : { ...hunk, lines: hunk.lines.slice(0, budget) });
          budget -= Math.min(budget, hunk.lines.length);
        }
        return { hunks: kept, truncated: hunks.some((hunk, at) => kept[at] !== hunk) };
      }

      function highlightedSide(rows, side, highlighter) {
        const source = [];
        for (const row of rows) {
          const no = row[side];
          if (no !== undefined) source.push({ no, text: row.text });
        }
        if (!source.length) return new Map();
        const highlighted = highlighter(source.map((line) => line.text).join('\n'));
        if (!highlighted) return undefined;
        return new Map(source.map((line, index) => [line.no, highlighted[index] ?? []]));
      }

      function hunkHighlights(hunk, highlighter) {
        const rows = hunkRows(hunk);
        return {
          old: highlightedSide(rows, 'old', highlighter),
          new: highlightedSide(rows, 'new', highlighter),
        };
      }

      function hunkHeaderText(hunk) {
        return '@@ -' + hunk.oldStart + ',' + hunk.oldLines + ' +' + hunk.newStart + ',' + hunk.newLines + ' @@';
      }

      function splitRowKind(row) {
        return row.left?.kind === 'del' ? 'del' : (row.right?.kind === 'add' ? 'add' : 'context');
      }

      function DiffText({ text, spans }) {
        return jsx('span', {
          className: 'dab-diff-text',
          'data-diff-code': spans === undefined ? undefined : '',
          children: spans === undefined
            ? text
            : spans.map((span, index) => jsx('span', { style: span.style, children: span.text }, index)),
        });
      }

      function SplitColumns({ hunks, highlights }) {
        const paired = useMemo(
          () => hunks.map((hunk) => ({ header: hunkHeaderText(hunk), rows: splitRows(hunk) })),
          [hunks]
        );
        const columns = useRef({ left: null, right: null });
        const offsets = useRef({ left: { scrollLeft: 0, scrollTop: 0 }, right: { scrollLeft: 0, scrollTop: 0 } });
        const follow = (side) => (event) => {
          const peer = side === 'left' ? 'right' : 'left';
          const other = columns.current[peer];
          if (!other) return;
          for (const axis of ['scrollLeft', 'scrollTop']) {
            const value = event.currentTarget[axis];
            if (offsets.current[side][axis] === value) continue;
            offsets.current[side][axis] = value;
            other[axis] = value;
            offsets.current[peer][axis] = other[axis];
          }
        };
        return jsx('div', {
          className: 'dab-diff-columns',
          children: ['left', 'right'].map((side) => jsx('div', {
            className: 'dab-diff-column',
            'data-diff-side': side,
            ref: (element) => { columns.current[side] = element; },
            onScroll: follow(side),
            children: paired.map((hunk, position) => jsxs('section', {
              className: 'dab-diff-hunk',
              children: [
                jsx('div', { className: 'dab-diff-hunk-header', 'data-diff-hunk-header': '', children: hunk.header }),
                hunk.rows.map((row, at) => {
                  const cell = row[side];
                  const spans = cell === undefined
                    ? undefined
                    : highlights[position]?.[side === 'left' ? 'old' : 'new']?.get(cell.no);
                  return jsxs('div', {
                    className: 'dab-diff-side-line ' + (cell === undefined ? 'dab-diff-empty' : 'dab-diff-' + cell.kind),
                    'data-diff-line': splitRowKind(row),
                    children: [
                      jsx('span', { className: 'dab-diff-number', children: cell?.no ?? '' }),
                      jsx(DiffText, { text: cell?.text ?? '', spans }),
                    ],
                  }, at);
                }),
              ],
            }, position)),
          }, side)),
        });
      }

      function FileDiff({ file, split, wrap, t }) {
        const { hunks, truncated } = useMemo(() => renderedHunks(file?.hunks || []), [file?.hunks]);
        const highlighter = useCodeHighlighter(languageForPath(file?.path || ''));
        const highlights = useMemo(() => hunks.map((hunk) => hunkHighlights(hunk, highlighter)), [hunks, highlighter]);
        if (!file) return jsx('p', { className: 'dab-diff-status', children: t('diff.missing') });
        const hasAdditions = hunks.some((hunk) => hunk.lines.some((line) => line.startsWith('+')));
        const hasDeletions = hunks.some((hunk) => hunk.lines.some((line) => line.startsWith('-')));
        const oneSided = hasAdditions !== hasDeletions;
        const effectiveSplit = Boolean(split) && !oneSided;
        const noteKey = !file.before ? 'diff.created' : (!file.after ? 'diff.deleted' : (!hunks.length ? 'diff.unchanged' : null));

        return jsxs('div', {
          className: 'dab-diff-body',
          'data-review-view': effectiveSplit ? 'split' : 'unified',
          'data-review-wrap': wrap || undefined,
          children: [
            noteKey && jsx('p', {
              className: 'dab-diff-note',
              'data-diff-note': hunks.length === 0 ? 'empty' : 'metadata',
              children: t(noteKey),
            }),
            file.truncated && jsx('p', { className: 'dab-diff-note', children: t('diff.truncated') }),
            truncated && jsx('p', {
              className: 'dab-diff-note',
              'data-diff-truncated': '',
              children: t('diff.truncatedCount', { count: String(MAX_RENDERED_LINES) }),
            }),
            effectiveSplit && !wrap
              ? jsx(SplitColumns, { hunks, highlights })
              : hunks.map((hunk, position) => {
                const highlighted = highlights[position];
                return jsxs('section', {
                  className: 'dab-diff-hunk',
                  children: [
                    jsx('div', { className: 'dab-diff-hunk-header', 'data-diff-hunk-header': '', children: hunkHeaderText(hunk) }),
                    effectiveSplit
                      ? splitRows(hunk).map((row, at) => jsxs('div', {
                        className: 'dab-diff-split-line',
                        'data-diff-line': splitRowKind(row),
                        children: [
                          jsxs('span', {
                            className: 'dab-diff-cell ' + (row.left === undefined ? 'dab-diff-empty' : 'dab-diff-' + row.left.kind),
                            children: [
                              jsx('span', { className: 'dab-diff-number', children: row.left?.no ?? '' }),
                              jsx(DiffText, {
                                text: row.left?.text ?? '',
                                spans: row.left === undefined ? undefined : highlighted?.old?.get(row.left.no),
                              }),
                            ],
                          }),
                          jsxs('span', {
                            className: 'dab-diff-cell ' + (row.right === undefined ? 'dab-diff-empty' : 'dab-diff-' + row.right.kind),
                            children: [
                              jsx('span', { className: 'dab-diff-number', children: row.right?.no ?? '' }),
                              jsx(DiffText, {
                                text: row.right?.text ?? '',
                                spans: row.right === undefined ? undefined : highlighted?.new?.get(row.right.no),
                              }),
                            ],
                          }),
                        ],
                      }, at))
                      : hunkRows(hunk).map((row, at) => jsxs('div', {
                        className: 'dab-diff-line dab-diff-' + row.kind,
                        'data-diff-line': row.kind,
                        children: [
                          jsx('span', { className: 'dab-diff-number', children: row.old ?? '' }),
                          jsx('span', { className: 'dab-diff-number', children: row.new ?? '' }),
                          jsx('span', {
                            className: 'dab-diff-sign',
                            children: row.kind === 'add' ? '+' : (row.kind === 'del' ? '-' : ' '),
                          }),
                          jsx(DiffText, {
                            text: row.text,
                            spans: row.kind === 'add' ? highlighted?.new?.get(row.new) : highlighted?.old?.get(row.old),
                          }),
                        ],
                      }, at)),
                  ],
                }, position);
              }),
          ],
        });
      }

      // =========================================================================
      // Turn-Tail Compact ChangedFiles Card (60px collapsed + HoverCard preview)
      // =========================================================================

      function DiffCounts({ added, deleted, t }) {
        return jsxs(Fragment, {
          children: [
            jsx('span', { className: 'dab-cf-added', children: t('changes.added', { count: GROUPED_NUM.format(added) }) }),
            jsx('span', { className: 'dab-cf-deleted', children: t('changes.deleted', { count: GROUPED_NUM.format(deleted) }) }),
          ],
        });
      }

      function ChangedFileHoverPreview({ file, t }) {
        return jsxs('div', {
          className: 'dab-diff-root dab-cf-preview',
          'data-changes-hover-preview': '',
          children: [
            jsx('div', {
              className: 'dab-diff-header',
              children: jsx(PathLabel, { path: file.display || file.path, className: 'dab-cf-preview-path' }),
            }),
            jsx(FileDiff, { file, split: false, wrap: false, t }),
          ],
        });
      }

      const EMPTY_TURN_NODES = [];

      function sameTurnNodes(left, right) {
        return left.length === right.length && left.every((node, index) => node === right[index]);
      }

      function selectTurnDiffNodes(snapshot, turnNumber) {
        const keys = snapshot?.locations?.getTurn?.(turnNumber);
        if (!keys || !keys.length) return EMPTY_TURN_NODES;
        const selected = selectTurnFileNodes(keys.map((key) => snapshot?.nodes?.get?.(key)));
        return selected.length ? selected : EMPTY_TURN_NODES;
      }

      function selectSessionLinkMeta(snapshot, fallbackSessionId) {
        let sessionId = fallbackSessionId || '';
        let isRemote = false;
        const values = snapshot?.nodes?.values?.();
        if (values) {
          for (const node of values) {
            if (node?.kind !== EXT_TOOL_NODE_KIND) continue;
            if (!sessionId && node.data?.sessionId) sessionId = node.data.sessionId;
            if (node.data?.isRemote === true) isRemote = true;
            if (sessionId && isRemote) break;
          }
        }
        return sessionId + '\0' + (isRemote ? '1' : '0');
      }

      function ExternalTurnTailView({
        turn,
        openFile,
        sessionId,
        useChat,
        useSessions,
        fileLinks,
        turnChanges,
        openChangesReview,
      }) {
        const { t } = useBridgeI18n();
        const cardRef = useRef(null);
        const marker = useRef(null);
        const pathDescId = useId();
        const [expanded, setExpanded] = useState(false);

        const turnNumber = turn?.turn ?? turn;
        const currentNodes = useChat((snapshot) => selectTurnDiffNodes(snapshot, turnNumber), sameTurnNodes);
        const metaKey = useChat((snapshot) => selectSessionLinkMeta(snapshot, sessionId));
        const sep = metaKey.indexOf('\0');
        const trackedSessionId = sep >= 0 ? metaKey.slice(0, sep) : (sessionId || '');
        const isRemote = sep >= 0 && metaKey.slice(sep + 1) === '1';
        const cwd = typeof useSessions === 'function'
          ? useSessions((sessions) => sessions?.byId?.[trackedSessionId]?.cwd)
          : undefined;

        const hasNativeDeliverables = Boolean(turn?.data?.get?.('deliverables')?.changes);
        const files = useMemo(
          () => (hasNativeDeliverables ? [] : groupChangedFiles(currentNodes, trackedSessionId || sessionId, cwd)),
          [hasNativeDeliverables, currentNodes, trackedSessionId, sessionId, cwd]
        );

        useEffect(
          () => fileLinks?.track(marker.current, { sessionId: trackedSessionId, openFile, isRemote }),
          [fileLinks, openFile, trackedSessionId, isRemote]
        );

        useEffect(() => {
          if (!turnChanges || !trackedSessionId || !Number.isSafeInteger(turnNumber) || turnNumber < 1) return;
          if (files.length > 0) {
            turnChanges.recordTurn(trackedSessionId, turnNumber, files, { cwd, isRemote });
          }
        }, [turnChanges, trackedSessionId, turnNumber, files, cwd, isRemote]);

        const hiddenMarker = jsx('span', { ref: marker, hidden: true });
        if (!files.length) return hiddenMarker;

        const totalAdded = files.reduce((sum, f) => sum + f.added, 0);
        const totalDeleted = files.reduce((sum, f) => sum + f.deleted, 0);
        const singleFile = files.length === 1 ? files[0] : undefined;
        const foldable = files.length > COLLAPSED_ROWS;
        const rows = foldable && !expanded ? files.slice(0, COLLAPSED_ROWS) : files;

        const openReview = (index) => {
          if (!trackedSessionId || !Number.isSafeInteger(turnNumber)) return;
          turnChanges?.recordTurn(trackedSessionId, turnNumber, files, { cwd, isRemote });
          openChangesReview?.({ sessionId: trackedSessionId, turn: turnNumber }, index);
        };

        const header = jsxs('button', {
          type: 'button',
          className: 'dab-cf-header',
          'aria-label': singleFile ? t('changes.viewDiff', { name: singleFile.display }) : t('changes.openReview'),
          'aria-describedby': singleFile ? pathDescId : undefined,
          onClick: () => openReview(0),
          children: [
            jsx('span', {
              className: 'dab-cf-tile',
              children: singleFile
                ? jsx(FileTypeIcon, { path: singleFile.path, size: 20 })
                : jsx(FileTypeIcon, { kind: 'code', size: 20 }),
            }),
            jsxs('span', {
              className: 'dab-cf-titles',
              children: [
                jsx('span', {
                  className: 'dab-cf-title',
                  children: singleFile
                    ? t('changes.singleTitle', { name: singleFile.basename })
                    : t('changes.title', { count: String(files.length) }),
                }),
                jsxs('span', {
                  className: 'dab-cf-stat',
                  children: [
                    jsx('span', {
                      className: 'dab-cf-stat-counts',
                      children: jsx(DiffCounts, { added: totalAdded, deleted: totalDeleted, t }),
                    }),
                    jsx('span', { className: 'dab-cf-preview-hint', children: t('changes.preview') }),
                  ],
                }),
              ],
            }),
          ],
        });

        return jsxs(Fragment, {
          children: [
            hiddenMarker,
            jsxs('div', {
              ref: cardRef,
              className: 'dab-cf-card',
              'data-changed-files': '',
              'data-single': singleFile ? 'true' : undefined,
              children: [
                singleFile
                  ? jsxs(Fragment, {
                    children: [
                      jsx(HoverCard, {
                        variant: 'preview',
                        widthAnchorRef: cardRef,
                        openDelayMs: 500,
                        anchor: header,
                        content: jsx(ChangedFileHoverPreview, { file: singleFile, t }),
                      }),
                      jsx('span', { id: pathDescId, hidden: true, children: singleFile.path }),
                    ],
                  })
                  : header,
                !singleFile && jsx('ul', {
                  className: 'dab-cf-list',
                  children: rows.map((file, index) => jsxs('li', {
                    children: [
                      jsx(HoverCard, {
                        variant: 'preview',
                        widthAnchorRef: cardRef,
                        openDelayMs: 500,
                        content: jsx(ChangedFileHoverPreview, { file, t }),
                        anchor: jsxs('button', {
                          type: 'button',
                          className: 'dab-cf-row',
                          'aria-label': t('changes.viewDiff', { name: file.display }),
                          'aria-describedby': pathDescId + '-' + index,
                          onClick: () => openReview(index),
                          children: [
                            jsx('span', { className: 'dab-cf-path', children: file.display }),
                            jsx('span', {
                              className: 'dab-cf-counts',
                              children: jsx(DiffCounts, { added: file.added, deleted: file.deleted, t }),
                            }),
                          ],
                        }),
                      }),
                      jsx('span', { id: pathDescId + '-' + index, hidden: true, children: file.path }),
                    ],
                  }, file.path)),
                }),
                foldable && jsxs('button', {
                  type: 'button',
                  className: 'dab-cf-toggle',
                  'aria-expanded': expanded,
                  'aria-label': t(expanded ? 'changes.collapseAria' : 'changes.expandAria', { count: String(files.length) }),
                  onClick: () => setExpanded((value) => !value),
                  children: [
                    jsx('span', { children: t(expanded ? 'changes.collapse' : 'changes.all', { count: String(files.length) }) }),
                    expanded ? jsx(IconChevronUpOutlineRegular, {}) : jsx(IconChevronDownOutlineRegular, {}),
                  ],
                }),
              ],
            }),
          ],
        });
      }

      // =========================================================================
      // Right Sidebar Changes Review Tab (1:1 parity with native ReviewTab)
      // =========================================================================

      function navigatedIndex(params) {
        const index = params?.index;
        return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : undefined;
      }

      function ExternalChangesReviewTab({
        useTabInfo,
        sessionId,
        useSessions,
        useStore,
        actions,
        useTurnChanges,
      }) {
        const { t } = useBridgeI18n();
        const { tab } = useTabInfo();
        const { navigation, signal } = tab;
        const coordinates = useMemo(() => parseChangesReviewAddress(tab.contentId), [tab.contentId]);
        const targetSessionId = coordinates?.sessionId || sessionId;
        const targetTurn = coordinates?.turn;
        const cwd = typeof useSessions === 'function'
          ? useSessions((sessions) => sessions?.byId?.[targetSessionId]?.cwd)
          : undefined;
        const summary = useTurnChanges((map) => (
          coordinates ? map[turnChangesKey(coordinates.sessionId, coordinates.turn)] : undefined
        ));
        const tabState = useStore((store) => store.byTab[tab.id]);
        const [menuOpen, setMenuOpen] = useState(false);

        useEffect(() => {
          if (tabState?.navigated === navigation?.revision) return;
          actions.navigated(tab.id, navigation?.revision ?? 0, navigatedIndex(navigation?.params) ?? tabState?.index ?? 0);
        }, [tabState, navigation?.revision, navigation?.params, actions, tab.id]);

        useEffect(() => {
          if (!signal) return;
          const forget = () => actions.forget(tab.id);
          signal.addEventListener('abort', forget, { once: true });
          return () => signal.removeEventListener('abort', forget);
        }, [signal, actions, tab.id]);

        const files = summary?.files || [];
        const index = tabState !== undefined && files[tabState.index] !== undefined ? tabState.index : 0;
        const file = files[index];
        const split = tabState?.split !== false;
        const wrap = tabState?.wrap === true;

        const openWholeFile = () => {
          if (!file) return;
          const lineOpts = file.lineStart ? { params: { line: file.lineStart } } : undefined;
          if (file.isRemote) {
            tab.actions.openResource(remoteFileAddress(targetSessionId, file.path), lineOpts);
          } else {
            tab.actions.openResource(localFileAddress(targetSessionId, cwd || summary?.cwd, file.path), lineOpts);
          }
        };

        return jsxs('div', {
          className: 'dab-diff-root dab-review-root',
          'data-changes-review': '',
          'data-review-state': file ? 'ready' : 'missing',
          children: [
            jsxs('div', {
              className: 'dab-diff-header',
              children: [
                !file
                  ? jsx('span', {
                    className: 'dab-review-selector-label',
                    children: targetTurn ? t('review.title', { turn: String(targetTurn) }) : tab.title,
                  })
                  : jsx(Menu, {
                    className: 'dab-review-selector',
                    open: menuOpen,
                    autoFocus: true,
                    portal: true,
                    align: 'start',
                    dense: true,
                    onClose: () => setMenuOpen(false),
                    anchor: jsxs('button', {
                      type: 'button',
                      className: 'dab-review-selector-btn',
                      'aria-haspopup': 'menu',
                      'aria-expanded': menuOpen,
                      'aria-label': t('review.selectFile'),
                      title: file.display,
                      'data-review-file': file.path,
                      onClick: () => setMenuOpen((value) => !value),
                      children: [
                        jsx(PathLabel, { path: file.display }),
                        jsx(IconChevronDownOutlineRegular, { size: 12 }),
                      ],
                    }),
                    items: files.map((entry, at) => ({
                      id: String(at),
                      label: jsxs('span', {
                        className: 'dab-review-menu-item',
                        children: [
                          jsx('span', { className: 'dab-review-menu-path', children: entry.display }),
                          jsx('span', {
                            className: 'dab-review-menu-counts',
                            children: jsx(DiffCounts, { added: entry.added, deleted: entry.deleted, t }),
                          }),
                        ],
                      }),
                    })),
                    selectedId: String(index),
                    onSelect: (id) => {
                      actions.selected(tab.id, Number(id));
                      setMenuOpen(false);
                    },
                  }),
                file && jsx('span', {
                  className: 'dab-review-counts',
                  children: jsx(DiffCounts, { added: file.added, deleted: file.deleted, t }),
                }),
                jsxs('span', {
                  className: 'dab-review-tools',
                  children: [
                    jsx(Tooltip, {
                      label: t(split ? 'review.unified' : 'review.split'),
                      side: 'bottom',
                      delayMs: 500,
                      children: jsx('button', {
                        type: 'button',
                        className: 'dab-review-tool',
                        'aria-pressed': split,
                        'aria-label': t('review.splitAria'),
                        'data-review-tool': 'split',
                        onClick: () => actions.toggledSplit(tab.id),
                        children: jsx(IconCompareSplitOutlineRegular, { className: 'dab-review-compare-icon' }),
                      }),
                    }),
                    jsx(Tooltip, {
                      label: t(wrap ? 'review.nowrap' : 'review.wrap'),
                      side: 'bottom',
                      delayMs: 500,
                      children: jsx('button', {
                        type: 'button',
                        className: 'dab-review-tool',
                        'aria-pressed': wrap,
                        'aria-label': t('review.wrapAria'),
                        'data-review-tool': 'wrap',
                        onClick: () => actions.toggledWrap(tab.id),
                        children: wrap ? jsx(IconNowrapFillRegular, {}) : jsx(IconWrapFillRegular, {}),
                      }),
                    }),
                    file && jsx(Tooltip, {
                      label: t('review.openFile'),
                      side: 'bottom',
                      delayMs: 500,
                      children: jsx('button', {
                        type: 'button',
                        className: 'dab-review-tool',
                        'aria-label': t('review.openFileAria', { name: file.display }),
                        'data-review-tool': 'open-file',
                        onClick: openWholeFile,
                        children: jsx(IconInspectOutlineRegular, {}),
                      }),
                    }),
                  ],
                }),
              ],
            }),
            file
              ? jsx(FileDiff, { file, split, wrap, t })
              : jsx('p', { className: 'dab-diff-status', children: t('diff.missing') }),
          ],
        });
      }

      // =========================================================================
      // Collapsed Drawer External Tool Call Row (1:1 parity with native ToolRow)
      // =========================================================================

      function parseReadOutputLines(output) {
        const raw = splitContentLines(output);
        if (!raw.length) return [];
        const numbered = raw.every((line) => /^\s*\d+(?:[:\t|]|(?:\s*\u2192))/.test(line));
        if (numbered) {
          return raw.map((line, index) => {
            const m = line.match(/^\s*(\d+)(?:[:\t|]\s?|\s*\u2192\s?)(.*)$/);
            return { number: m ? Number(m[1]) : index + 1, text: m ? m[2] : line };
          });
        }
        return raw.map((text, index) => ({ number: index + 1, text }));
      }

      function parseToolJson(value) {
        if (typeof value !== 'string') return value;
        try {
          return JSON.parse(value);
        } catch {
          return null;
        }
      }

      function parseToolResult(output) {
        const result = parseToolJson(output);
        const content = result?.content;
        const text = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' ? content[0].text : undefined;
        const inner = result?.structuredContent ?? parseToolJson(text);
        if (inner && typeof inner === 'object') return result.isError ? { ...inner, isError: true } : inner;
        if (typeof text === 'string') return result.isError ? { error: text, isError: true } : { output: text };
        return result;
      }

      function looksLikePath(text) {
        const path = text.replace(/^[a-z]:(?=[/\\])/i, '');
        return !/[:<>|?*"\u0000-\u001f]/.test(path)
          && /[/\\]|\.[\w-]+$|^[A-Z][A-Z0-9_-]+$/.test(path);
      }

      function parseSearchToolOutput(output) {
        const result = parseToolJson(output);
        const paths = Array.isArray(result) ? result : result?.paths;
        if (Array.isArray(paths) && !result?.error && result?.ok !== false
          && paths.every((path) => typeof path === 'string' && path.trim())) {
          const total = Number.isSafeInteger(result?.total) && result.total >= paths.length ? result.total : paths.length;
          return { kind: 'paths', paths, total, truncated: result?.truncated === true || total > paths.length };
        }
        if (typeof output !== 'string' || !output.trim() || result !== null || /^\s*[\[{]/.test(output)) return null;

        const lines = splitContentLines(output).filter((line) => line.trim() !== '');
        if (!lines.length) return null;
        const files = new Map();
        for (const line of lines) {
          const match = line.match(/^(.+?):([1-9]\d*)(?::(.*))?$/);
          const lineNumber = Number(match?.[2]);
          if (!match || !Number.isSafeInteger(lineNumber) || (!looksLikePath(match[1]) && !/^[\w-]+$/.test(match[1]))) break;
          const path = match[1];
          if (!files.has(path)) files.set(path, { path, matches: [] });
          files.get(path).matches.push({ lineNumber, line: match[3] ?? '' });
        }
        const total = [...files.values()].reduce((count, file) => count + file.matches.length, 0);
        if (total === lines.length) return { kind: 'matches', files: [...files.values()], total, truncated: false };
        const pathLines = lines.map((line) => line.trim());
        if (!total && pathLines.every(looksLikePath)) {
          return { kind: 'paths', paths: pathLines, total: pathLines.length, truncated: false };
        }
        return null;
      }

      function parseWebToolOutput(output) {
        const result = parseToolResult(output);
        if (!result || result.isError || result.error || result.ok === false) return null;
        const { answer, sources, url, statusCode, truncated } = result;
        if (typeof url === 'string' && url.trim() && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599) {
          return { kind: 'fetch', url, statusCode, truncated: truncated === true };
        }
        if ((sources !== undefined ? Array.isArray(sources) : typeof answer === 'string')
          && (answer === undefined || typeof answer === 'string')
          && (sources ?? []).every((source) => typeof source?.url === 'string' && source.url.trim()
            && ['title', 'snippet', 'publishedAt'].every((key) => source[key] == null || typeof source[key] === 'string'))) {
          return { kind: 'search', answer, sources: sources ?? [], truncated: truncated === true };
        }
        return null;
      }

      function buildSearchLabels(t) {
        return {
          pathsSummary: (shown, total, truncated) => t(truncated ? 'tool.search.pathsTruncated' : 'tool.search.paths', { shown, total }),
          matchesSummary: (shown, total, files, truncated) => t(truncated ? 'tool.search.matchesTruncated' : 'tool.search.matches', { shown, total, files }),
          noResults: t('tool.search.noResults'),
          copy: t('common.copy'),
          copied: t('common.copied'),
          collapseAria: t('tool.search.collapse'),
          expandAria: (hidden) => t('tool.search.expand', { hidden }),
          collapse: t('tool.search.collapse'),
          expand: (hidden) => t('tool.search.expand', { hidden }),
        };
      }

      function buildWebLabels(t) {
        return {
          noResults: t('tool.search.noResults'),
          sourcesTruncated: t('tool.web.sourcesTruncated'),
          http: t('tool.web.http'),
          contentTruncated: t('tool.web.contentTruncated'),
          markdown: {
            code: { copyLabel: t('common.copy'), copiedLabel: t('common.copied') },
            footnotes: t('tool.web.footnotes'),
          },
        };
      }

      function firstText(...values) {
        return values.find((value) => typeof value === 'string' && value.trim());
      }

      function parseSubagentToolResult(data) {
        const input = parseToolJson(data.input);
        const result = parseToolResult(data.output);
        const inputIds = Array.isArray(input?.child_ids) ? input.child_ids.filter((id) => firstText(id)) : [];
        const results = Array.isArray(result?.results) ? result.results : [];
        const entries = results.length ? results : inputIds.length > 1 ? inputIds.map((childId) => ({ ...result, childId })) : [result];
        return entries.map((entry, index) => {
          const childId = firstText(entry?.childId, entry?.child_id, input?.child_id, input?.childId, inputIds[index])?.trim();
          const name = firstText(entry?.label, entry?.name, input?.label, input?.name);
          const model = [...new Set([
            firstText(entry?.target, input?.target), firstText(entry?.provider, input?.provider), firstText(entry?.model, input?.model),
          ].filter(Boolean))].join(' / ');
          const error = firstText(entry?.diagnostic, entry?.error?.message, entry?.error, data.error);
          return {
            childId, name, model, error,
            status: firstText(entry?.status) || (entry?.ok === false || entry?.isError || error ? 'error' : undefined),
            delivery: firstText(entry?.delivery),
            autoNotify: entry?.autoNotify ?? (entry?.status === 'running' ? result?.autoNotify : undefined),
            output: firstText(entry?.output, typeof entry?.autoNotify !== 'boolean' ? entry?.message : undefined,
              typeof data.output === 'string' && result == null && (childId || name || model) ? data.output : undefined),
          };
        }).filter((entry) => Object.values(entry).some((value) => value !== undefined && value !== ''))
          .map((entry) => ({ ...entry, status: entry.status || data.status }));
      }

      function subagentButton(t, childId, parentSessionId, openSubagent) {
        if (!childId || typeof openSubagent !== 'function') return null;
        return jsx(Button, {
          size: 'sm',
          className: 'dab-tool-subagent-btn',
          onClick: (event) => {
            event.stopPropagation();
            openSubagent({ parentSessionId, childId });
          },
          children: t('tool.openSubagent'),
        });
      }

      function SubagentSummary({ entry, action, t }) {
        const { childId, name, model, status, delivery, autoNotify, output, error } = entry;
        const statusKey = { running: 'tool.statusRunning', completed: 'tool.statusCompleted', failed: 'tool.statusFailed', error: 'tool.statusFailed' };
        const note = autoNotify === true ? t('tool.subagent.autoNotify') : autoNotify === false ? t('tool.subagent.noAutoNotify') : '';
        const deliveryText = delivery === 'parent' || delivery === 'caller' ? t('tool.subagent.delivery.' + delivery) : delivery;
        const rows = [
          ['tool.subagent.name', name || childId],
          ['tool.subagent.model', model],
          ['tool.subagent.status', status && (Object.hasOwn(statusKey, status) ? t(statusKey[status]) : status)],
          ['tool.subagent.delivery', [deliveryText, note].filter(Boolean).join(' · ')],
          ['tool.sectionOutput', output?.length > 600 ? output.slice(0, 599) + '…' : output],
          ['tool.sectionError', error],
        ];
        return jsxs('div', {
          className: 'dab-subagent-summary',
          children: [
            jsx('dl', {
              className: 'dab-subagent-summary-fields',
              children: rows.filter(([, value]) => value).map(([label, value]) => jsxs(Fragment, {
                children: [
                  jsx('dt', { children: t(label) }),
                  jsx('dd', { 'data-error': label === 'tool.sectionError' || undefined, children: value }),
                ],
              }, label)),
            }),
            action,
          ],
        });
      }

      function ExternalToolNodeView({ node, cwd, openFile, openSubagent, sessionId, fileLinks, useDisclosure }) {
        const { t } = useBridgeI18n();
        const data = node?.data || {};
        const nativeDisclosure = typeof useDisclosure === 'function' ? useDisclosure() : null;
        const [localOpen, setLocalOpen] = useState(false);
        const expanded = nativeDisclosure ? nativeDisclosure.expanded : localOpen;
        const toggleExpand = useCallback(() => {
          if (nativeDisclosure) nativeDisclosure.toggle();
          else setLocalOpen((v) => !v);
        }, [nativeDisclosure]);

        const isRunning = data.status === 'running';
        const isError = data.status === 'failed' || (typeof data.exitCode === 'number' && data.exitCode !== 0);
        const category = resolveToolCategory(data);
        const isSubagent = category === 'spawn' || category === 'message' || category === 'wait';
        const subagents = useMemo(
          () => isSubagent ? parseSubagentToolResult(data) : [],
          [isSubagent, data.input, data.output, data.error, data.status],
        );
        const parentSessionId = sessionId || data.sessionId;
        const rawTarget = NATIVE_ACTION_CATEGORIES.has(category) && typeof data.target === 'string'
          ? translateLegacyToolTarget(data.target)
          : normalizeDisplayPath(data.target, data.isRemote);
        const displayTarget = FILE_LINK_CATEGORIES.has(category) && rawTarget
          ? (relativizeToCwd(rawTarget, cwd) || rawTarget)
          : rawTarget;

        const files = useMemo(
          () => groupChangedFiles([node], sessionId || data.sessionId, cwd),
          [node, sessionId, data.sessionId, cwd]
        );
        const diffs = useMemo(() => files.flatMap((file) => file.diffs), [files]);
        const diffBlocks = useMemo(
          () => files.flatMap((file) => file.diffs.flatMap((diff) => unifiedDiffToDiffBlocks({ ...diff, path: file.display }))),
          [files]
        );
        const diffStats = useMemo(() => (diffs.length ? countDiffs(diffs) : null), [diffs]);
        const diffLabels = useMemo(() => buildDiffLabels(t), [t]);
        const readLabels = useMemo(() => buildReadLabels(t), [t]);
        const terminalLabels = useMemo(() => buildTerminalLabels(t), [t]);

        const hasExitBadge = typeof data.exitCode === 'number' && data.exitCode !== 0;
        const summaryText = displayTarget
          || (isError && !hasExitBadge && data.error ? data.error.replace(/\s+/g, ' ').trim() : '')
          || data.name
          || '';
        const hasDetails = Boolean(data.input || data.output || data.error || data.hostLabel || diffBlocks.length);
        const open = expanded && hasDetails;
        const customLabel = isBuiltinDefaultToolLabel(data.label) ? '' : data.label;
        const labelText = category ? t('tool.cat.' + category) : (customLabel || t('tool.defaultLabel'));
        const statusText = isRunning
          ? t('tool.statusRunning')
          : (isError ? t('tool.statusFailed') : null);

        const canClickFileSummary = Boolean(
          !isRunning && !isError && !hasExitBadge && FILE_LINK_CATEGORIES.has(category) && rawTarget
          && (data.isRemote ? fileLinks?.openRemote : typeof openFile === 'function')
        );
        const targetLine = files[0]?.lineStart || null;
        const onSummaryFileClick = useCallback((event) => {
          event.stopPropagation();
          openLocalOrRemoteFile({
            file: {
              path: rawTarget,
              lineStart: targetLine,
              sessionId: sessionId || data.sessionId,
              isRemote: Boolean(data.isRemote),
            },
            openFile,
            openRemoteFile: (f) => fileLinks?.openRemote(f),
          });
        }, [rawTarget, targetLine, sessionId, data.sessionId, data.isRemote, openFile, fileLinks]);
        const onSummaryLinkKeyDown = useCallback((event) => {
          if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
        }, []);

        const readLines = useMemo(
          () => (open && !diffBlocks.length && category === 'read' && data.output && !isError
            ? parseReadOutputLines(data.output)
            : []),
          [open, diffBlocks.length, category, data.output, isError]
        );
        const resultCard = useMemo(() => {
          if (!open || isRunning || isError || data.error || !data.output) return null;
          if (category === 'search' || category === 'glob') {
            const result = parseSearchToolOutput(data.output);
            if (result) return jsx(SearchBlock, { ...result, labels: buildSearchLabels(t), className: 'dab-tool-body-block' });
          } else if (category === 'web') {
            const result = parseWebToolOutput(data.output);
            if (result) return jsx(WebBlock, { ...result, labels: buildWebLabels(t), className: 'dab-tool-body-block' });
          }
          return null;
        }, [open, isRunning, isError, data.error, data.output, category, t]);

        const collapsedContent = summaryText !== '' && jsxs(Fragment, {
          children: [
            jsx('span', { className: 'dab-tool-sep', 'data-shimmer-decoration': '', 'aria-hidden': 'true' }),
            canClickFileSummary
              ? jsx('button', {
                type: 'button',
                className: 'dab-tool-file-link',
                title: rawTarget,
                onClick: onSummaryFileClick,
                onKeyDown: onSummaryLinkKeyDown,
                children: jsx(TextShimmer, { children: summaryText }),
              })
              : jsx('span', {
                className: 'dab-tool-summary' + (isError && !hasExitBadge ? ' dab-tool-summary-error' : ''),
                title: rawTarget || summaryText,
                children: jsx(TextShimmer, { children: summaryText }),
              }),
            hasExitBadge && jsxs(Tag, {
              tone: 'neutral',
              className: 'dab-tool-exit-badge',
              children: [
                jsx('span', { className: 'dab-tool-exit-dot', 'aria-hidden': 'true' }),
                t('tool.exit', { code: data.exitCode }),
              ],
            }),
            diffStats && !isError && jsxs(TextShimmer, {
              className: 'dab-tool-suffix dab-tool-diff-stat',
              children: [
                jsx('span', { className: 'dab-tool-diff-added', children: '+' + diffStats.added }),
                ' ',
                jsx('span', { className: 'dab-tool-diff-removed', children: '-' + diffStats.removed }),
              ],
            }),
          ],
        });

        let expandedBody = null;
        if (open) {
          if (diffBlocks.length > 0) {
            expandedBody = jsxs('div', {
              className: 'dab-tool-body-wrap',
              children: [
                jsx(DiffBlock, {
                  diffs: diffBlocks,
                  labels: diffLabels,
                  maxLines: 9,
                  className: 'dab-tool-body-block',
                }),
                diffs.some((diff) => diff.truncated) && jsx('p', {
                  className: 'dab-diff-note',
                  children: t('diff.truncated'),
                }),
                isError && (data.error || data.output) && jsx('div', {
                  className: 'dab-tool-io-card',
                  children: jsxs('div', {
                    className: 'dab-tool-io-section',
                    children: [
                      jsx('span', { className: 'dab-tool-io-label', children: t('tool.sectionError') }),
                      jsx('span', { className: 'dab-tool-io-text', 'data-error': '', children: data.error || data.output }),
                    ],
                  }),
                }),
              ],
            });
          } else if (category === 'command' && (data.input || rawTarget)) {
            expandedBody = jsx('div', {
              className: 'dab-tool-body-wrap',
              children: jsx(TerminalBlock, {
                command: data.input || rawTarget,
                output: data.output || data.error || undefined,
                exitCode: typeof data.exitCode === 'number' ? data.exitCode : undefined,
                running: isRunning,
                runStateDot: false,
                maxLines: Infinity,
                labels: terminalLabels,
                className: 'dab-tool-body-block dab-tool-terminal-body',
              }),
            });
          } else if (readLines.length > 0) {
            expandedBody = jsx('div', {
              className: 'dab-tool-body-wrap',
              children: jsx(ReadBlock, {
                label: displayTarget || rawTarget,
                lines: readLines,
                totalLines: readLines.length,
                maxLines: 12,
                lang: languageForPath(rawTarget || ''),
                labels: readLabels,
                className: 'dab-tool-body-block',
              }),
            });
          } else if (subagents.length) {
            expandedBody = jsx('div', {
              className: 'dab-tool-body-wrap',
              children: subagents.map((entry, index) => jsx(SubagentSummary, {
                entry, t,
                action: subagents.length > 1 ? subagentButton(t, entry.childId, parentSessionId, openSubagent) : null,
              }, index)),
            });
          } else if (resultCard) {
            expandedBody = jsx('div', { className: 'dab-tool-body-wrap', children: resultCard });
          } else {
            const inputText = data.input || rawTarget || '';
            const outText = data.output || '';
            const errText = data.error || '';
            expandedBody = jsx('div', {
              className: 'dab-tool-body-wrap',
              children: jsxs('div', {
                className: 'dab-tool-io-card',
                children: [
                  inputText && jsxs('div', {
                    className: 'dab-tool-io-section',
                    children: [
                      jsx('span', {
                        className: 'dab-tool-io-label',
                        children: category === 'command' ? t('tool.sectionCommand') : t('tool.sectionInput'),
                      }),
                      jsx('span', { className: 'dab-tool-io-text', children: inputText }),
                    ],
                  }),
                  inputText && (outText || errText) && jsx('span', { className: 'dab-tool-io-divider', 'aria-hidden': 'true' }),
                  outText && jsxs('div', {
                    className: 'dab-tool-io-section',
                    children: [
                      jsx('span', { className: 'dab-tool-io-label', children: t('tool.sectionOutput') }),
                      jsx('span', { className: 'dab-tool-io-text', children: outText }),
                    ],
                  }),
                  outText && errText && jsx('span', { className: 'dab-tool-io-divider', 'aria-hidden': 'true' }),
                  errText && jsxs('div', {
                    className: 'dab-tool-io-section',
                    children: [
                      jsx('span', { className: 'dab-tool-io-label', children: t('tool.sectionError') }),
                      jsx('span', { className: 'dab-tool-io-text', 'data-error': '', children: errText }),
                    ],
                  }),
                ],
              }),
            });
          }
        }

        return jsxs('div', {
          className: 'dab-tool-root',
          'data-ext-tool-call': data.callId || '',
          'data-ext-tool-status': data.status || 'running',
          children: [
            statusText && jsx('span', { className: 'dab-sr-only', children: statusText }),
            jsx(DisclosureRow, {
              rowClassName: 'dab-tool-row',
              leadingClassName: 'dab-tool-leading',
              titleClassName: 'dab-tool-title',
              icon: renderToolCategoryIcon(category),
              title: labelText,
              running: isRunning,
              open,
              expandable: hasDetails,
              expandOnRowClick: true,
              keepContentWhenOpen: true,
              onToggle: toggleExpand,
              collapsedContent,
              headerAccessory: subagents.length === 1 ? subagentButton(t, subagents[0].childId, parentSessionId, openSubagent) : null,
              children: expandedBody,
            }),
          ],
        });
      }

      function ExternalChangesReviewTabTitle({ useTabInfo }) {
        const { t } = useBridgeI18n();
        const { tab } = useTabInfo();
        const parsed = parseChangesReviewAddress(tab?.contentId);
        const label = parsed?.turn ? t('review.title', { turn: String(parsed.turn) }) : (tab?.title || '');
        return jsx(Fragment, { children: label });
      }

      module.exports = {
        EXT_TOOL_EVENT_TYPE,
        EXT_TOOL_NODE_KIND,
        CHANGES_REVIEW_TAB_ID,
        CHANGES_REVIEW_TAB_KIND,
        changesReviewAddress,
        parseChangesReviewAddress,
        changesReviewTabDefinition,
        createReviewStore,
        createTurnChangesRegistry,
        mergeExternalToolState,
        parseUnifiedDiffToHunks,
        unifiedDiffToDiffBlocks,
        diffOpeningLine,
        groupChangedFiles,
        selectTurnFileNodes,
        selectTurnDiffNodes,
        selectSessionLinkMeta,
        FileDiff,
        ExternalTurnTailView,
        ExternalChangesReviewTab,
        ExternalChangesReviewTabTitle,
        ExternalToolNodeView,
      };
    };

    // --- module: ./entry.cjs ---
    __modules["./entry.cjs"] = function (require, module, exports) {
      'use strict';

      const jsx = require('react/jsx-runtime');
      const { acquireStyle } = require('./styles.cjs');
      const { apiCall } = require('./api.cjs');
      const { attachLocaleService, t } = require('./i18n.cjs');
      const { ExternalAgentIcon } = require('./icons.cjs');
      const { ExternalAgentsSection } = require('./settings-section.cjs');
      const { UnifiedDirectoryFlow } = require('./directory-modal.cjs');
      const {
        REMOTE_FILE_TAB_ID,
        remoteFileAddress,
        remoteFileTabDefinition,
        RemoteFileTabTitle,
        RemoteFileTab,
        createFileLinkInterceptor,
      } = require('./file-preview.cjs');
      const {
        SUBAGENT_CHAT_KIND,
        buildSubagentChatAddress,
        createBtwNodeClient,
        BtwNodeActionDock,
      } = require('./btw-dock.cjs');
      const {
        EXT_TOOL_EVENT_TYPE,
        EXT_TOOL_NODE_KIND,
        CHANGES_REVIEW_TAB_ID,
        changesReviewAddress,
        changesReviewTabDefinition,
        createReviewStore,
        createTurnChangesRegistry,
        mergeExternalToolState,
        ExternalToolNodeView,
        ExternalTurnTailView,
        ExternalChangesReviewTab,
        ExternalChangesReviewTabTitle,
      } = require('./tool-rows.cjs');

      const PANEL_ID = 'external-agents';

      const BRIDGE_APPROVAL_IDS = new Set([
        'acp-permission',
        'codex-cmd-approval',
        'codex-file-approval',
        'bridge-automation-permission',
      ]);

      function selectBridgeApproval(pending) {
        if (pending?.kind !== 'question' || !Array.isArray(pending.questions) || pending.questions.length !== 1) {
          return null;
        }
        const item = pending.questions[0];
        if (!item || !BRIDGE_APPROVAL_IDS.has(item.id) || item.intent?.kind !== 'approval') {
          return null;
        }
        return { pending, item, intent: item.intent };
      }

      function BridgeApprovalCard({ matched, resolveText, renderFactorySlot }) {
        const { pending, item, intent } = matched;
        const remember = intent.remember && typeof intent.remember === 'object' && intent.remember.approve && intent.remember.reject
          ? intent.remember
          : null;
        const answer = (label) => pending.answer({ answers: [{ id: item.id, selected: [label] }] });
        const title = intent.display?.question
          ? resolveText(intent.display.question)
          : item.question;
        const description = item.detail !== undefined
          ? (intent.display?.detail ? resolveText(intent.display.detail) : item.detail)
          : undefined;
        // When `remember` is shown, let DSH 0.3 ApprovalCard render its native localized Allow label
        // instead of overriding with Allow-once while the Remember checkbox grants Always.
        const allowLabel = !remember && intent.display?.approve
          ? resolveText(intent.display.approve)
          : undefined;

        return renderFactorySlot('conversation.approval.card', {
          requestKey: pending.key,
          title,
          ...(description !== undefined ? { description } : {}),
          ...(intent.subject !== undefined ? { subject: intent.subject } : {}),
          ...(allowLabel !== undefined ? { allowLabel } : {}),
          canAnswer: () => {
            try {
              const snap = pending.snapshot?.();
              if (!snap) return true;
              return snap.channel !== 'none' && !snap.closed;
            } catch {
              return true;
            }
          },
          onAllow: () => answer(intent.approve),
          onReject: () => answer(intent.reject),
          ...(remember
            ? {
                remember: {
                  onAllow: () => answer(remember.approve),
                  onReject: () => answer(remember.reject),
                },
              }
            : {}),
        });
      }

      function ExternalAgentsMainView({ onSidebarPreference }) {
        return jsx.jsx('div', {
          className: 'dab-main-view',
          'data-main-view': PANEL_ID,
          children: jsx.jsx('div', {
            className: 'dab-main-view-inner',
            children: jsx.jsx(ExternalAgentsSection, { variant: 'page', onSidebarPreference }),
          }),
        });
      }

      const inject = ['slots'];

      function apply(ctx) {
        ctx.effect(() => acquireStyle(), 'dsh-agent-bridge: styles');
        let officialSidebarCtrl = null;
        const turnChanges = createTurnChangesRegistry();
        ctx.effect(() => () => turnChanges.reset(), 'dsh-agent-bridge: turn changes');
        if (typeof ctx.on === 'function') {
          ctx.on('connection/reset', () => turnChanges.reset());
        }

        const openRemoteFile = (file) => {
          if (!file?.sessionId || !file?.path || typeof officialSidebarCtrl?.openResource !== 'function') return;
          officialSidebarCtrl.openResource(
            remoteFileAddress(file.sessionId, file.path),
            file.lineStart ? { params: { line: file.lineStart } } : undefined
          );
        };
        const openChangesReview = (coordinates, index = 0) => {
          if (!coordinates?.sessionId || !coordinates?.turn || typeof officialSidebarCtrl?.openResource !== 'function') return;
          officialSidebarCtrl.openResource(changesReviewAddress(coordinates), { params: { index } });
        };

        const fileLinks = createFileLinkInterceptor({ onOpenRemoteFile: openRemoteFile });
        ctx.effect(() => {
          if (typeof document === 'undefined') return;
          document.addEventListener?.('click', fileLinks.onClick, true);
          return () => document.removeEventListener?.('click', fileLinks.onClick, true);
        }, 'dsh-agent-bridge: chat file links');

        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
          {
            name: 'conversation.chat.turnTail',
            id: 'dsh-multi-agent-turn-tail',
            order: 20,
            inject: () => ({ fileLinks, turnChanges, openChangesReview }),
          },
          ExternalTurnTailView
        ));

        // Bind to DSH native `ctx.locale` when mounted so language toggles in
        // General Settings immediately switch our plugin's UI between zh & en.
        ctx.inject(['locale'], (locCtx) => {
          locCtx.effect(
            () => attachLocaleService(locCtx.locale),
            'dsh-agent-bridge: native locale dictionaries'
          );
        });

        let sidebarDisposers = [];
        let disposed = false;
        let preferenceUpdated = false;
        const disposeSlot = (registration) => {
          try {
            if (typeof registration === 'function') registration();
            else registration?.dispose?.();
          } catch {}
        };
        const registerDynamicSlot = (slotName, meta, component) => {
          let active = true;
          let unregister = null;
          const scope = ctx.slots.inject(slotName, (slotCtx) => {
            if (!active) return;
            unregister = (slotCtx?.slots || ctx.slots).register(meta, component);
          });
          return () => {
            if (!active) return;
            active = false;
            disposeSlot(unregister);
            if (scope !== unregister) disposeSlot(scope);
          };
        };
        const removeSidebar = () => {
          for (const dispose of sidebarDisposers.splice(0).reverse()) dispose();
        };
        const applySidebar = (enabled) => {
          if (disposed || enabled === (sidebarDisposers.length > 0)) return;
          if (!enabled) {
            removeSidebar();
            return;
          }
          sidebarDisposers = [
            registerDynamicSlot('main',
              { name: 'main', key: PANEL_ID },
              () => jsx.jsx(ExternalAgentsMainView, { onSidebarPreference }),
            ),
            registerDynamicSlot('sidebar.panellist',
              { name: 'sidebar.panellist', id: PANEL_ID, order: 35, label: () => t('nav.title') },
              ExternalAgentIcon,
            ),
          ];
        };
        const onSidebarPreference = (enabled) => {
          preferenceUpdated = true;
          applySidebar(enabled);
        };

        ctx.effect(() => {
          const controller = new AbortController();
          void apiCall('state', undefined, { signal: controller.signal }).then(({ state }) => {
            if (!preferenceUpdated) applySidebar(state?.ui?.showSidebarEntry === true);
          }).catch(() => {});
          return () => {
            disposed = true;
            controller.abort();
            removeSidebar();
          };
        }, 'dsh-agent-bridge: sidebar preference');

        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: PANEL_ID,
              order: 35,
              label: () => t('nav.title'),
            },
            () => jsx.jsx(ExternalAgentsSection, { variant: 'modal', onSidebarPreference })
          )
        );

        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register(
            {
              name: 'settings.section.icon',
              id: PANEL_ID,
            },
            ExternalAgentIcon
          )
        );

        // Register native monochrome chat rows for external Agent tool calls.
        ctx.inject(['uiConversation'], (convCtx) => {
          const matchExtTool = (event) => {
            const cid = event?.data?.callId;
            if (!cid) return null;
            return {
              id: String(cid),
              role: event?.data?.phase === 'start' ? 'start' : 'update',
            };
          };
          convCtx.effect(
            () =>
              convCtx.uiConversation.events.register({
                kind: EXT_TOOL_NODE_KIND,
                target: 'chat',
                match: {
                  [EXT_TOOL_EVENT_TYPE]: matchExtTool,
                },
                start: (_context, match) => mergeExternalToolState(null, match.event),
                update: (context, match) => mergeExternalToolState(context.state, match.event),
                publication: () => 'immediate',
                buildViewNode: (context) => {
                  const current = context.current?.get?.('chat');
                  let state = context.state;
                  if (!state && Array.isArray(context.matches) && context.matches.length > 0) {
                    for (const m of context.matches) {
                      state = mergeExternalToolState(state, m.event);
                    }
                  }
                  if (!state || !state.callId) return current ?? null;
                  const anchorSeq = context.start?.event?.seq ?? state.seq ?? context.matches?.[0]?.event?.seq ?? 0;
                  const location = context.start?.location ?? context.matches?.[0]?.location ?? { kind: 'unresolved' };
                  if (
                    current &&
                    current.data === state &&
                    current.anchorSeq === anchorSeq &&
                    current.location === location
                  ) {
                    return current;
                  }
                  const viewNode = {
                    key: context.key,
                    kind: EXT_TOOL_NODE_KIND,
                    id: context.id,
                    target: 'chat',
                    anchorSeq,
                    location,
                    visibility: 'visible',
                    data: state,
                  };
                  queueMicrotask(() => turnChanges.recordNode(viewNode));
                  return viewNode;
                },
              }),
            'dsh-agent-bridge: ext-tool conversation node'
          );
        });

        // Render external agent permission approvals via DSH's native `conversation.approval.card`
        // (same official pattern used by `@deepseek-ai/dsh-cua`) instead of generic `QuestionFlow`.
        ctx.slots.inject('conversation.composer', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer',
              priority: -1,
              select: ({ pendingInteraction }) => selectBridgeApproval(pendingInteraction),
              inject: () => ({
                resolveText: (text) => {
                  if (!text) return '';
                  if (typeof text === 'string') return text;
                  try {
                    const locSvc = typeof ctx.get === 'function' ? ctx.get('locale') : ctx.locale;
                    if (typeof locSvc?.resolveText === 'function') {
                      return locSvc.resolveText(text);
                    }
                  } catch {}
                  return text.en || text.zh || Object.values(text)[0] || '';
                },
              }),
            },
            BridgeApprovalCard
          )
        );

        // Enhance native workspace "+" directory picker with unified Local + Remote SSH tabs
        ctx.inject(['uiWorkspace'], (wsCtx) => {
          const injected = () => {
            const desktopPicker = typeof globalThis !== 'undefined' ? globalThis.__DSH_DIRECTORY_PICKER__ : undefined;
            const hasNativeDesktopPicker = Boolean(desktopPicker && typeof desktopPicker.pick === 'function');
            return {
              listDirectory: (p, signal) => wsCtx.uiWorkspace.listDirectory(p, signal),
              createDirectory: (p, name) => wsCtx.uiWorkspace.createDirectory(p, name),
              hasNativeDesktopPicker,
              pickNativeDirectory: hasNativeDesktopPicker ? () => desktopPicker.pick() : null,
            };
          };
          const registerFlow = (slotName) =>
            wsCtx.slots.inject(slotName, () =>
              wsCtx.slots.register(
                { name: slotName, priority: -10, inject: injected },
                UnifiedDirectoryFlow
              )
            );
          registerFlow('sidebar.workspaces.directoryFlow');
          registerFlow('conversation.hero.workspace.directoryFlow');
          registerFlow('workspace.picker.directoryFlow');
        });

        // Native `[BTW]` subagent tab auto-opener
        let sessionsSvc = null;

        const pendingSidebarOpens = new Set();
        let sidebarOpenerDisposed = false;
        ctx.effect(() => () => {
          sidebarOpenerDisposed = true;
          for (const cancel of pendingSidebarOpens) cancel();
        }, 'dsh-agent-bridge: cancel pending subagent opens');

        const openSubagentInRightSidebar = ({ parentSessionId, childId, mode = 'continuable' } = {}) => {
          if (sidebarOpenerDisposed || !parentSessionId || !childId) return;
          const addr = buildSubagentChatAddress(parentSessionId, childId, mode);
          const open = () => {
            if (sidebarOpenerDisposed) return;
            if (typeof officialSidebarCtrl?.openResource === 'function') {
              try {
                officialSidebarCtrl.openResource(addr, { kind: SUBAGENT_CHAT_KIND });
                if (officialSidebarCtrl.isExpanded?.() === false) officialSidebarCtrl.toggleExpanded?.();
                return;
              } catch {}
            }
            try {
              const target = { parentSessionId, childSessionId: childId, mode };
              const workspace = ctx.get?.('uiWorkspace');
              if (typeof workspace?.openSession === 'function') workspace.openSession(target);
            } catch {}
          };
          const isReady = () => {
            try {
              const row = sessionsSvc?.list?.getSnapshot?.()?.byId?.[childId];
              if (!row) return false;
              const subLabel = row.projectionValues !== undefined
                ? row.projectionValues?.subagent?.label?.trim?.()
                : row.displayTitle?.trim?.();
              return Boolean(subLabel && subLabel !== childId);
            } catch {
              return false;
            }
          };
          const refresh = () => {
            try { sessionsSvc?.refresh?.()?.catch?.(() => {}); } catch {}
            try { sessionsSvc?.refreshProjections?.(childId)?.catch?.(() => {}); } catch {}
            try { sessionsSvc?.refreshProjections?.(parentSessionId)?.catch?.(() => {}); } catch {}
          };

          refresh();
          if (!sessionsSvc || isReady()) {
            open();
            return;
          }
          let unsubscribe;
          let pollTimer;
          let timeout;
          const cancel = () => {
            if (!pendingSidebarOpens.delete(cancel)) return false;
            clearTimeout(timeout);
            clearInterval(pollTimer);
            try { unsubscribe?.(); } catch {}
            return true;
          };
          const finish = () => {
            if (cancel()) open();
          };
          const check = () => {
            if (isReady()) finish();
          };
          pendingSidebarOpens.add(cancel);
          pollTimer = setInterval(() => {
            refresh();
            check();
          }, 180);
          timeout = setTimeout(finish, 2500);
          try {
            unsubscribe = sessionsSvc.list?.subscribe?.(check);
            if (!pendingSidebarOpens.has(cancel)) unsubscribe?.();
          } catch {}
        };

        ctx.slots.inject('conversation.chat.node', () =>
          ctx.slots.register(
            {
              name: 'conversation.chat.node',
              key: EXT_TOOL_NODE_KIND,
              inject: () => ({ fileLinks, openSubagent: openSubagentInRightSidebar }),
            },
            ExternalToolNodeView
          )
        );

        const btwClient = createBtwNodeClient({
          onOpenSubagentRequest: (info) => openSubagentInRightSidebar(info),
        });
        ctx.effect(() => () => btwClient.dispose(), 'dsh-agent-bridge: btw node event stream');

        ctx.inject(['sessions'], (sessCtx) => {
          sessionsSvc = sessCtx.sessions;
          sessCtx.slots.inject('conversation.input.dock', () =>
            sessCtx.slots.register(
              {
                name: 'conversation.input.dock',
                id: 'dsh-agent-bridge-btw-actions',
                order: 5,
                inject: (sessionId) => ({
                  sessionId,
                  ctx: sessCtx,
                  sessions: sessCtx.sessions,
                  btwClient,
                }),
              },
              BtwNodeActionDock
            )
          );
          sessCtx.effect(() => () => {
            if (sessionsSvc === sessCtx.sessions) sessionsSvc = null;
          }, 'dsh-agent-bridge: sessions binding');
        });

        // Observe right sidebar controller to open subagent, changes-review, and remote-file tabs
        ctx.inject(['sidebarRight'], (srCtx) => {
          officialSidebarCtrl = srCtx.sidebarRight;
          srCtx.effect(() => () => {
            if (officialSidebarCtrl === srCtx.sidebarRight) officialSidebarCtrl = null;
          }, 'dsh-agent-bridge: sidebarRight controller');
        });

        // Register native right-sidebar tab types (changes review + SSH remote file preview)
        ctx.inject(['sidebarRightTabs'], (tabsCtx) => {
          tabsCtx.effect(
            () => tabsCtx.sidebarRightTabs.register(changesReviewTabDefinition(t)),
            'dsh-agent-bridge: changes-review tab type'
          );
          tabsCtx.effect(
            () => tabsCtx.slots.inject('sidebar.right.pane.tab', () => tabsCtx.slots.register(
              {
                name: 'sidebar.right.pane.tab',
                key: CHANGES_REVIEW_TAB_ID,
                store: createReviewStore(),
                inject: () => ({ hooks: { turnChanges: turnChanges.state } }),
              },
              ExternalChangesReviewTab
            )),
            'dsh-agent-bridge: changes-review tab body'
          );
          tabsCtx.effect(
            () => tabsCtx.slots.inject('sidebar.right.pane.tab.title', () => tabsCtx.slots.register(
              {
                name: 'sidebar.right.pane.tab.title',
                key: CHANGES_REVIEW_TAB_ID,
              },
              ExternalChangesReviewTabTitle
            )),
            'dsh-agent-bridge: changes-review tab title'
          );
          tabsCtx.effect(
            () => tabsCtx.sidebarRightTabs.register(remoteFileTabDefinition()),
            'dsh-agent-bridge: remote-file tab type'
          );
          tabsCtx.effect(
            () => tabsCtx.slots.inject('sidebar.right.pane.tab', () => tabsCtx.slots.register(
              {
                name: 'sidebar.right.pane.tab',
                key: REMOTE_FILE_TAB_ID,
              },
              RemoteFileTab
            )),
            'dsh-agent-bridge: remote-file tab body'
          );
          tabsCtx.effect(
            () => tabsCtx.slots.inject('sidebar.right.pane.tab.title', () => tabsCtx.slots.register(
              {
                name: 'sidebar.right.pane.tab.title',
                key: REMOTE_FILE_TAB_ID,
              },
              RemoteFileTabTitle
            )),
            'dsh-agent-bridge: remote-file tab title'
          );
        });
      }

      module.exports = { inject, apply };
    };

    const entry = __localRequire('./entry.cjs');
    const exports = {};
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
    exports.inject = entry.inject;
    exports.apply = entry.apply;
    return exports;
  },
});
