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
