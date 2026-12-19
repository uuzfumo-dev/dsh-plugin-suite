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
