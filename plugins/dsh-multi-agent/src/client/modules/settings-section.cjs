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
