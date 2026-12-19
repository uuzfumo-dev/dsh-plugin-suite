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
