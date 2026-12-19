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
