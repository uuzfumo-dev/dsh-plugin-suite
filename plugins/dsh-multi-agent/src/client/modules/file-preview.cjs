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
