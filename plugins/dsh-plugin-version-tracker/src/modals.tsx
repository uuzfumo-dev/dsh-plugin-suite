import * as React from 'react'
import { Button, Input, Modal, SegmentedControl, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LocaleKey } from './locales.ts'
import {
  effectivePackageName,
  isCommitLike,
  shortSha,
  type GithubTrackMode,
  type IndexPreviewPlugin,
  type InstalledBundleSnapshot,
  type MarketIndexInfo,
  type TrackedItemInput,
  type TrackedPlugin,
  type TrackerSettings,
  type TrackerSourceKind,
} from './shared.ts'
import type { TrackerStore } from './store.ts'

export type TranslateFn = (key: LocaleKey, params?: Record<string, string>) => string

interface AddEditModalProps {
  readonly open: boolean
  readonly editingItem?: TrackedPlugin
  readonly configuredIndexes: readonly MarketIndexInfo[]
  readonly installedBundles: readonly InstalledBundleSnapshot[]
  readonly store: TrackerStore
  readonly t: TranslateFn
  readonly onClose: () => void
}

export function AddEditTrackerModal({
  open,
  editingItem,
  configuredIndexes,
  installedBundles,
  store,
  t,
  onClose,
}: AddEditModalProps): React.ReactNode {
  const [kind, setKind] = React.useState<TrackerSourceKind>('npm')
  const [indexUrl, setIndexUrl] = React.useState('')
  const [indexPluginName, setIndexPluginName] = React.useState('')
  const [npmPackage, setNpmPackage] = React.useState('')
  const [registry, setRegistry] = React.useState('')
  const [distTag, setDistTag] = React.useState('')
  const [repoUrl, setRepoUrl] = React.useState('')
  const [githubMode, setGithubMode] = React.useState<GithubTrackMode>('auto')
  const [branch, setBranch] = React.useState('')
  const [subpath, setSubpath] = React.useState('')
  const [packageName, setPackageName] = React.useState('')
  const [localVersionOverride, setLocalVersionOverride] = React.useState('')
  const [label, setLabel] = React.useState('')
  const [notes, setNotes] = React.useState('')
  const [checkOnSave, setCheckOnSave] = React.useState(true)

  const [previewLoading, setPreviewLoading] = React.useState(false)
  const [previewPlugins, setPreviewPlugins] = React.useState<readonly IndexPreviewPlugin[]>([])
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string>()

  React.useEffect(() => {
    if (!open) return
    setError(undefined)
    setPreviewPlugins([])
    if (editingItem) {
      setKind(editingItem.kind)
      setIndexUrl(editingItem.indexUrl ?? '')
      setIndexPluginName(editingItem.indexPluginName ?? '')
      setNpmPackage(editingItem.npmPackage ?? '')
      setRegistry(editingItem.registry ?? '')
      setDistTag(editingItem.distTag ?? '')
      setRepoUrl(editingItem.repoUrl ?? '')
      setGithubMode(editingItem.githubMode ?? 'auto')
      setBranch(editingItem.branch ?? '')
      setSubpath(editingItem.subpath ?? '')
      setPackageName(editingItem.packageName ?? '')
      setLocalVersionOverride(editingItem.localVersionOverride ?? '')
      setLabel(editingItem.label ?? '')
      setNotes(editingItem.notes ?? '')
      setCheckOnSave(true)
    } else {
      setKind(configuredIndexes.length > 0 ? 'index' : 'npm')
      setIndexUrl(configuredIndexes[0]?.url ?? '')
      setIndexPluginName('')
      setNpmPackage('')
      setRegistry('')
      setDistTag('')
      setRepoUrl('')
      setGithubMode('auto')
      setBranch('')
      setSubpath('')
      setPackageName('')
      setLocalVersionOverride('')
      setLabel('')
      setNotes('')
      setCheckOnSave(true)
    }
  }, [open, editingItem, configuredIndexes])

  const handleLoadIndex = async () => {
    if (!indexUrl.trim()) return
    setPreviewLoading(true)
    setError(undefined)
    try {
      const res = await store.previewIndex(indexUrl.trim())
      setPreviewPlugins(res.plugins)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    setError(undefined)
    try {
      const input: TrackedItemInput = {
        kind,
        label: label.trim() || undefined,
        packageName: packageName.trim() || undefined,
        localVersionOverride: localVersionOverride.trim() || undefined,
        notes: notes.trim() || undefined,
        ...(kind === 'index'
          ? { indexUrl: indexUrl.trim(), indexPluginName: indexPluginName.trim() }
          : kind === 'npm'
            ? {
              npmPackage: npmPackage.trim(),
              registry: registry.trim() || undefined,
              distTag: distTag.trim() || undefined,
            }
            : {
              repoUrl: repoUrl.trim(),
              githubMode,
              branch: branch.trim() || undefined,
              subpath: subpath.trim() || undefined,
            }),
      }
      if (editingItem) {
        await store.updateItem(editingItem.id, input, checkOnSave)
      } else {
        await store.addItem(input, checkOnSave)
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const thirdPartyInstalled = React.useMemo(
    () => installedBundles.filter((b) => b.installed && !b.official),
    [installedBundles],
  )

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editingItem ? t('modalEditTitle') : t('modalAddTitle')}
      closeLabel={t('actionClose')}
      footer={
        <div className="dsh-vt-modal-footer">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t('actionCancel')}
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} disabled={saving}>
            {saving ? t('actionSaving') : t('actionSave')}
          </Button>
        </div>
      }
    >
      <div className="dsh-vt-form">
        {error && <div className="dsh-vt-banner dsh-vt-banner-error">{error}</div>}

        <div className="dsh-vt-field">
          <span className="dsh-vt-label">{t('fieldSourceKind')}</span>
          <SegmentedControl
            id="dsh-vt-kind"
            value={kind}
            onChange={(next) => {
              setKind(next)
              setError(undefined)
            }}
            label={t('fieldSourceKind')}
            disabled={saving}
            options={[
              { value: 'index', label: t('sourceIndex') },
              { value: 'npm', label: t('sourceNpm') },
              { value: 'github', label: t('sourceGithub') },
            ]}
          />
        </div>

        {kind === 'index' && (
          <>
            {configuredIndexes.length > 0 && (
              <div className="dsh-vt-field">
                <label className="dsh-vt-label" htmlFor="dsh-vt-configured-idx">{t('fieldIndexQuickPick')}</label>
                <select
                  id="dsh-vt-configured-idx"
                  className="dsh-vt-select"
                  value={configuredIndexes.some((x) => x.url === indexUrl) ? indexUrl : ''}
                  onChange={(e) => {
                    if (e.target.value) setIndexUrl(e.target.value)
                  }}
                >
                  <option value="">--</option>
                  {configuredIndexes.map((idx) => (
                    <option key={idx.url} value={idx.url}>
                      {idx.title ? `${idx.title} (${idx.url})` : idx.url}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="dsh-vt-field">
              <label className="dsh-vt-label" htmlFor="dsh-vt-index-url">{t('fieldIndexUrl')}</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <Input
                    id="dsh-vt-index-url"
                    value={indexUrl}
                    onChange={(e) => setIndexUrl(e.target.value)}
                    placeholder={t('fieldIndexUrlPlaceholder')}
                  />
                </div>
                <Button
                  variant="outline"
                  onClick={() => void handleLoadIndex()}
                  disabled={previewLoading || !indexUrl.trim()}
                >
                  {previewLoading ? t('fieldLoadingIndex') : t('fieldLoadIndex')}
                </Button>
              </div>
            </div>

            {previewPlugins.length > 0 && (
              <div className="dsh-vt-field">
                <select
                  className="dsh-vt-select"
                  value={indexPluginName}
                  onChange={(e) => {
                    const chosen = previewPlugins.find((p) => p.name === e.target.value)
                    if (chosen) {
                      setIndexPluginName(chosen.name)
                      setPackageName(chosen.name)
                      if (!label.trim()) setLabel(chosen.title)
                    }
                  }}
                >
                  <option value="">-- {previewPlugins.length} --</option>
                  {previewPlugins.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.title !== p.name ? `${p.title} (${p.name})` : p.name}
                      {p.latestVersion ? ` · v${p.latestVersion}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="dsh-vt-field">
              <label className="dsh-vt-label" htmlFor="dsh-vt-index-pkg">{t('fieldIndexPlugin')}</label>
              <Input
                id="dsh-vt-index-pkg"
                value={indexPluginName}
                onChange={(e) => setIndexPluginName(e.target.value)}
                placeholder={t('fieldIndexPluginPlaceholder')}
              />
            </div>
          </>
        )}

        {kind === 'npm' && (
          <>
            <div className="dsh-vt-field">
              <label className="dsh-vt-label" htmlFor="dsh-vt-npm-pkg">{t('fieldNpmPackage')}</label>
              <Input
                id="dsh-vt-npm-pkg"
                value={npmPackage}
                onChange={(e) => setNpmPackage(e.target.value)}
                placeholder={t('fieldNpmPackagePlaceholder')}
                list="dsh-vt-installed-pkgs"
              />
              <datalist id="dsh-vt-installed-pkgs">
                {thirdPartyInstalled.map((b) => (
                  <option key={b.name} value={b.name} />
                ))}
              </datalist>
            </div>
            <div className="dsh-vt-field-row">
              <div className="dsh-vt-field">
                <label className="dsh-vt-label" htmlFor="dsh-vt-npm-reg">{t('fieldNpmRegistry')}</label>
                <Input
                  id="dsh-vt-npm-reg"
                  value={registry}
                  onChange={(e) => setRegistry(e.target.value)}
                  placeholder={t('fieldNpmRegistryPlaceholder')}
                />
              </div>
              <div className="dsh-vt-field">
                <label className="dsh-vt-label" htmlFor="dsh-vt-npm-tag">{t('fieldNpmDistTag')}</label>
                <Input
                  id="dsh-vt-npm-tag"
                  value={distTag}
                  onChange={(e) => setDistTag(e.target.value)}
                  placeholder={t('fieldNpmDistTagPlaceholder')}
                />
              </div>
            </div>
          </>
        )}

        {kind === 'github' && (
          <>
            <div className="dsh-vt-field">
              <label className="dsh-vt-label" htmlFor="dsh-vt-gh-url">{t('fieldGithubUrl')}</label>
              <Input
                id="dsh-vt-gh-url"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder={t('fieldGithubUrlPlaceholder')}
              />
            </div>
            <div className="dsh-vt-field">
              <label className="dsh-vt-label" htmlFor="dsh-vt-gh-mode">{t('fieldGithubMode')}</label>
              <select
                id="dsh-vt-gh-mode"
                className="dsh-vt-select"
                value={githubMode}
                onChange={(e) => setGithubMode(e.target.value as GithubTrackMode)}
              >
                <option value="auto">{t('modeAuto')}</option>
                <option value="release">{t('modeRelease')}</option>
                <option value="tag">{t('modeTag')}</option>
                <option value="commit">{t('modeCommit')}</option>
                <option value="package-json">{t('modePackageJson')}</option>
              </select>
            </div>
            <div className="dsh-vt-field-row">
              <div className="dsh-vt-field">
                <label className="dsh-vt-label" htmlFor="dsh-vt-gh-branch">{t('fieldBranch')}</label>
                <Input
                  id="dsh-vt-gh-branch"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder={t('fieldBranchPlaceholder')}
                />
              </div>
              <div className="dsh-vt-field">
                <label className="dsh-vt-label" htmlFor="dsh-vt-gh-subpath">{t('fieldSubpath')}</label>
                <Input
                  id="dsh-vt-gh-subpath"
                  value={subpath}
                  onChange={(e) => setSubpath(e.target.value)}
                  placeholder={t('fieldSubpathPlaceholder')}
                />
              </div>
            </div>
          </>
        )}

        <div className="dsh-vt-field-row">
          <div className="dsh-vt-field">
            <label className="dsh-vt-label" htmlFor="dsh-vt-linked-pkg">{t('fieldLinkedPackage')}</label>
            <Input
              id="dsh-vt-linked-pkg"
              value={packageName}
              onChange={(e) => setPackageName(e.target.value)}
              placeholder={t('fieldLinkedPackagePlaceholder')}
              list="dsh-vt-installed-pkgs-all"
            />
            <datalist id="dsh-vt-installed-pkgs-all">
              {thirdPartyInstalled.map((b) => (
                <option key={b.name} value={b.name} />
              ))}
            </datalist>
          </div>
          <div className="dsh-vt-field">
            <label className="dsh-vt-label" htmlFor="dsh-vt-manual-ver">{t('fieldManualLocalVersion')}</label>
            <Input
              id="dsh-vt-manual-ver"
              value={localVersionOverride}
              onChange={(e) => setLocalVersionOverride(e.target.value)}
              placeholder={t('fieldManualLocalVersionPlaceholder')}
              list="dsh-vt-remote-versions-edit"
            />
            {editingItem?.lastResult?.availableVersions && editingItem.lastResult.availableVersions.length > 0 && (
              <datalist id="dsh-vt-remote-versions-edit">
                {editingItem.lastResult.availableVersions.map((v) => (
                  <option key={`${v.version}-${v.commit ?? ''}`} value={v.version} />
                ))}
              </datalist>
            )}
          </div>
        </div>
        <span className="dsh-vt-hint">{t('fieldManualLocalVersionHint')}</span>

        <div className="dsh-vt-field-row">
          <div className="dsh-vt-field">
            <label className="dsh-vt-label" htmlFor="dsh-vt-label">{t('fieldLabel')}</label>
            <Input
              id="dsh-vt-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t('fieldLabelPlaceholder')}
            />
          </div>
          <div className="dsh-vt-field">
            <label className="dsh-vt-label" htmlFor="dsh-vt-notes">{t('fieldNotes')}</label>
            <Input
              id="dsh-vt-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t('fieldNotesPlaceholder')}
            />
          </div>
        </div>

        <div className="dsh-vt-switch-row">
          <span className="dsh-vt-label">{t('checkOnSave')}</span>
          <Switch checked={checkOnSave} onChange={setCheckOnSave} label={t('checkOnSave')} />
        </div>
      </div>
    </Modal>
  )
}

interface ImportModalProps {
  readonly open: boolean
  readonly installedBundles: readonly InstalledBundleSnapshot[]
  readonly configuredIndexes: readonly MarketIndexInfo[]
  readonly trackedItems: readonly TrackedPlugin[]
  readonly store: TrackerStore
  readonly t: TranslateFn
  readonly onClose: () => void
}

export function ImportTrackerModal({
  open,
  installedBundles,
  configuredIndexes,
  trackedItems,
  store,
  t,
  onClose,
}: ImportModalProps): React.ReactNode {
  const [mode, setMode] = React.useState<'installed' | 'index'>('installed')
  const [selectedInstalled, setSelectedInstalled] = React.useState<Set<string>>(new Set())
  const [indexUrl, setIndexUrl] = React.useState('')
  const [indexPlugins, setIndexPlugins] = React.useState<readonly IndexPreviewPlugin[]>([])
  const [onlyInstalled, setOnlyInstalled] = React.useState(false)
  const [selectedIndexPkgs, setSelectedIndexPkgs] = React.useState<Set<string>>(new Set())
  const [loadingIndex, setLoadingIndex] = React.useState(false)
  const [importing, setImporting] = React.useState(false)
  const [error, setError] = React.useState<string>()

  const trackedPkgNames = React.useMemo(() => {
    const set = new Set<string>()
    for (const item of trackedItems) {
      const pkg = effectivePackageName(item)
      if (pkg) set.add(pkg)
    }
    return set
  }, [trackedItems])

  const importableInstalled = React.useMemo(() => {
    return installedBundles
      .filter((b) => b.installed && !b.official)
      .filter((b) => b.sourceType === 'registry' || b.sourceType === 'git' || Boolean(b.detectedRepoUrl))
  }, [installedBundles])

  React.useEffect(() => {
    if (!open) return
    setError(undefined)
    setIndexUrl(configuredIndexes[0]?.url ?? '')
    setIndexPlugins([])
    setSelectedIndexPkgs(new Set())
    setSelectedInstalled(
      new Set(importableInstalled.filter((b) => !trackedPkgNames.has(b.name)).map((b) => b.name)),
    )
  }, [open, configuredIndexes, importableInstalled, trackedPkgNames])

  const visibleIndexPlugins = React.useMemo(
    () => (onlyInstalled ? indexPlugins.filter((p) => p.installed) : indexPlugins),
    [indexPlugins, onlyInstalled],
  )

  const handleLoadIndex = async () => {
    if (!indexUrl.trim()) return
    setLoadingIndex(true)
    setError(undefined)
    try {
      const res = await store.previewIndex(indexUrl.trim())
      setIndexPlugins(res.plugins)
      setSelectedIndexPkgs(
        new Set(res.plugins.filter((p) => p.installed && !p.alreadyTracked).map((p) => p.name)),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingIndex(false)
    }
  }

  const handleImport = async () => {
    setImporting(true)
    setError(undefined)
    try {
      const inputs: TrackedItemInput[] = []
      if (mode === 'installed') {
        for (const b of importableInstalled) {
          if (!selectedInstalled.has(b.name)) continue
          if (b.detectedRepoUrl) {
            inputs.push({
              kind: 'github',
              repoUrl: b.detectedRepoUrl,
              packageName: b.name,
              label: b.title || b.name,
              githubMode: b.pinnedCommit ? 'commit' : 'auto',
            })
          } else {
            inputs.push({
              kind: 'npm',
              npmPackage: b.name,
              packageName: b.name,
              label: b.title || b.name,
            })
          }
        }
      } else {
        for (const p of indexPlugins) {
          if (!selectedIndexPkgs.has(p.name)) continue
          inputs.push({
            kind: 'index',
            indexUrl: indexUrl.trim(),
            indexPluginName: p.name,
            packageName: p.name,
            label: p.title || p.name,
          })
        }
      }

      if (inputs.length === 0) return
      const res = await store.importItems(inputs, true)
      store.setNotice(
        t('importResultToast', { added: String(res.added), skipped: String(res.skipped) }),
      )
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const selectedCount = mode === 'installed' ? selectedInstalled.size : selectedIndexPkgs.size

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('modalImportTitle')}
      closeLabel={t('actionClose')}
      footer={
        <div className="dsh-vt-modal-footer">
          <Button variant="ghost" onClick={onClose} disabled={importing}>
            {t('actionCancel')}
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleImport()}
            disabled={importing || selectedCount === 0}
          >
            {importing ? t('importImporting') : t('importConfirm', { count: String(selectedCount) })}
          </Button>
        </div>
      }
    >
      <div className="dsh-vt-form">
        {error && <div className="dsh-vt-banner dsh-vt-banner-error">{error}</div>}

        <SegmentedControl
          id="dsh-vt-import-mode"
          value={mode}
          onChange={(next) => {
            setMode(next)
            setError(undefined)
          }}
          label={t('modalImportTitle')}
          options={[
            { value: 'installed', label: t('importTabInstalled') },
            { value: 'index', label: t('importTabIndex') },
          ]}
        />

        {mode === 'installed' ? (
          importableInstalled.length === 0 ? (
            <div className="dsh-vt-hint">{t('importInstalledEmpty')}</div>
          ) : (
            <div className="dsh-vt-import-list">
              {importableInstalled.map((b) => {
                const already = trackedPkgNames.has(b.name)
                const checked = selectedInstalled.has(b.name)
                return (
                  <label
                    key={b.name}
                    className={`dsh-vt-import-row${already ? ' dsh-vt-import-row-disabled' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={already}
                      onChange={() => {
                        const next = new Set(selectedInstalled)
                        if (next.has(b.name)) next.delete(b.name)
                        else next.add(b.name)
                        setSelectedInstalled(next)
                      }}
                    />
                    <div className="dsh-vt-import-body">
                      <div className="dsh-vt-import-title">
                        <span>{b.title || b.name}</span>
                        <Tag tone={b.detectedRepoUrl ? 'info' : 'neutral'}>
                          {b.detectedRepoUrl ? t('sourceGithub') : t('sourceNpm')}
                        </Tag>
                        {b.version && <Tag tone="outline">v{b.version}</Tag>}
                        {already && <Tag tone="success">{t('alreadyTrackedTag')}</Tag>}
                      </div>
                      <span className="dsh-vt-hint dsh-vt-mono">
                        {b.detectedRepoUrl ?? b.name}
                      </span>
                    </div>
                  </label>
                )
              })}
            </div>
          )
        ) : (
          <>
            {configuredIndexes.length > 0 && (
              <select
                className="dsh-vt-select"
                value={configuredIndexes.some((x) => x.url === indexUrl) ? indexUrl : ''}
                onChange={(e) => {
                  if (e.target.value) setIndexUrl(e.target.value)
                }}
              >
                <option value="">-- {t('fieldIndexQuickPick')} --</option>
                {configuredIndexes.map((idx) => (
                  <option key={idx.url} value={idx.url}>
                    {idx.title ? `${idx.title} (${idx.url})` : idx.url}
                  </option>
                ))}
              </select>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 1 }}>
                <Input
                  value={indexUrl}
                  onChange={(e) => setIndexUrl(e.target.value)}
                  placeholder={t('fieldIndexUrlPlaceholder')}
                />
              </div>
              <Button
                variant="outline"
                onClick={() => void handleLoadIndex()}
                disabled={loadingIndex || !indexUrl.trim()}
              >
                {loadingIndex ? t('fieldLoadingIndex') : t('fieldLoadIndex')}
              </Button>
            </div>

            {indexPlugins.length > 0 && (
              <>
                <div className="dsh-vt-switch-row">
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setSelectedIndexPkgs(
                          new Set(visibleIndexPlugins.filter((p) => !p.alreadyTracked).map((p) => p.name)),
                        )
                      }
                    >
                      {t('importSelectAll')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setSelectedIndexPkgs(new Set())}>
                      {t('importClearSelection')}
                    </Button>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="dsh-vt-label">{t('importOnlyInstalled')}</span>
                    <Switch checked={onlyInstalled} onChange={setOnlyInstalled} label={t('importOnlyInstalled')} />
                  </div>
                </div>
                <div className="dsh-vt-import-list">
                  {visibleIndexPlugins.map((p) => {
                    const checked = selectedIndexPkgs.has(p.name)
                    return (
                      <label
                        key={p.name}
                        className={`dsh-vt-import-row${p.alreadyTracked ? ' dsh-vt-import-row-disabled' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={p.alreadyTracked}
                          onChange={() => {
                            const next = new Set(selectedIndexPkgs)
                            if (next.has(p.name)) next.delete(p.name)
                            else next.add(p.name)
                            setSelectedIndexPkgs(next)
                          }}
                        />
                        <div className="dsh-vt-import-body">
                          <div className="dsh-vt-import-title">
                            <span>{p.title}</span>
                            {p.latestVersion && <Tag tone="outline">v{p.latestVersion}</Tag>}
                            {p.installed && <Tag tone="info">{t('installedTag')}</Tag>}
                            {p.alreadyTracked && <Tag tone="success">{t('alreadyTrackedTag')}</Tag>}
                          </div>
                          <span className="dsh-vt-hint dsh-vt-mono">{p.name}</span>
                        </div>
                      </label>
                    )
                  })}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

interface SettingsModalProps {
  readonly open: boolean
  readonly settings: TrackerSettings
  readonly hasGithubToken: boolean
  readonly githubTokenHint?: string
  readonly store: TrackerStore
  readonly t: TranslateFn
  readonly onClose: () => void
}

export function SettingsTrackerModal({
  open,
  settings,
  hasGithubToken,
  githubTokenHint,
  store,
  t,
  onClose,
}: SettingsModalProps): React.ReactNode {
  const [interval, setIntervalValue] = React.useState(0)
  const [defaultRegistry, setDefaultRegistry] = React.useState('')
  const [includePrerelease, setIncludePrerelease] = React.useState(false)
  const [tokenInput, setTokenInput] = React.useState('')
  const [clearTokenRequested, setClearTokenRequested] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string>()

  React.useEffect(() => {
    if (!open) return
    setError(undefined)
    setIntervalValue(settings.autoCheckIntervalMinutes)
    setDefaultRegistry(settings.defaultRegistry)
    setIncludePrerelease(settings.includePrerelease)
    setTokenInput('')
    setClearTokenRequested(false)
  }, [open, settings])

  const handleSave = async () => {
    setSaving(true)
    setError(undefined)
    try {
      const patch: Partial<TrackerSettings> & { githubToken?: string | null } = {
        autoCheckIntervalMinutes: interval,
        defaultRegistry: defaultRegistry.trim(),
        includePrerelease,
      }
      if (clearTokenRequested) {
        patch.githubToken = null
      } else if (tokenInput.trim()) {
        patch.githubToken = tokenInput.trim()
      }
      await store.updateSettings(patch)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('modalSettingsTitle')}
      closeLabel={t('actionClose')}
      footer={
        <div className="dsh-vt-modal-footer">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t('actionCancel')}
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} disabled={saving}>
            {saving ? t('actionSaving') : t('actionSave')}
          </Button>
        </div>
      }
    >
      <div className="dsh-vt-form">
        {error && <div className="dsh-vt-banner dsh-vt-banner-error">{error}</div>}

        <div className="dsh-vt-field">
          <label className="dsh-vt-label" htmlFor="dsh-vt-interval">{t('fieldAutoInterval')}</label>
          <select
            id="dsh-vt-interval"
            className="dsh-vt-select"
            value={String(interval)}
            onChange={(e) => setIntervalValue(Number(e.target.value))}
          >
            <option value="0">{t('intervalOff')}</option>
            <option value="60">{t('interval1h')}</option>
            <option value="360">{t('interval6h')}</option>
            <option value="720">{t('interval12h')}</option>
            <option value="1440">{t('interval24h')}</option>
          </select>
        </div>

        <div className="dsh-vt-field">
          <label className="dsh-vt-label" htmlFor="dsh-vt-def-reg">{t('fieldDefaultRegistry')}</label>
          <select
            id="dsh-vt-def-reg"
            className="dsh-vt-select"
            value={
              defaultRegistry === '' || defaultRegistry === 'https://registry.npmjs.org/' || defaultRegistry === 'https://registry.npmmirror.com/'
                ? defaultRegistry
                : '__custom__'
            }
            onChange={(e) => {
              if (e.target.value !== '__custom__') setDefaultRegistry(e.target.value)
            }}
          >
            <option value="">{t('registryAuto')}</option>
            <option value="https://registry.npmjs.org/">{t('registryNpm')}</option>
            <option value="https://registry.npmmirror.com/">{t('registryNpmmirror')}</option>
            {defaultRegistry !== ''
              && defaultRegistry !== 'https://registry.npmjs.org/'
              && defaultRegistry !== 'https://registry.npmmirror.com/' && (
              <option value="__custom__">{defaultRegistry}</option>
            )}
          </select>
          <Input
            value={defaultRegistry}
            onChange={(e) => setDefaultRegistry(e.target.value)}
            placeholder={t('fieldNpmRegistryPlaceholder')}
          />
        </div>

        <div className="dsh-vt-switch-row">
          <span className="dsh-vt-label">{t('fieldIncludePrerelease')}</span>
          <Switch
            checked={includePrerelease}
            onChange={setIncludePrerelease}
            label={t('fieldIncludePrerelease')}
          />
        </div>

        <div className="dsh-vt-field">
          <label className="dsh-vt-label" htmlFor="dsh-vt-gh-token">{t('fieldGithubToken')}</label>
          {hasGithubToken && !clearTokenRequested && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span className="dsh-vt-hint">
                {t('tokenConfigured')} <code className="dsh-vt-mono">{githubTokenHint ?? '••••••••'}</code>
              </span>
              <Button variant="outline" size="sm" onClick={() => setClearTokenRequested(true)}>
                {t('clearToken')}
              </Button>
            </div>
          )}
          <Input
            id="dsh-vt-gh-token"
            type="password"
            value={tokenInput}
            onChange={(e) => {
              setTokenInput(e.target.value)
              if (e.target.value) setClearTokenRequested(false)
            }}
            placeholder={t('fieldGithubTokenPlaceholder')}
            autoComplete="off"
          />
          <span className="dsh-vt-hint">{t('fieldGithubTokenHint')}</span>
        </div>
      </div>
    </Modal>
  )
}

interface LocalVersionPickerModalProps {
  readonly open: boolean
  readonly item: TrackedPlugin | undefined
  readonly installedBundles: readonly InstalledBundleSnapshot[]
  readonly store: TrackerStore
  readonly t: TranslateFn
  readonly onClose: () => void
}

function formatOptionDate(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function LocalVersionPickerModal({
  open,
  item,
  installedBundles,
  store,
  t,
  onClose,
}: LocalVersionPickerModalProps): React.ReactNode {
  const [value, setValue] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string>()

  React.useEffect(() => {
    if (!open || !item) return
    setError(undefined)
    setValue(item.localVersionOverride ?? '')
  }, [open, item])

  const remoteVersions = item?.lastResult?.availableVersions ?? []
  const remoteLatestValue = React.useMemo(() => {
    if (!item?.lastResult || item.lastResult.status !== 'ok') return undefined
    if (item.kind === 'github' && item.githubMode === 'commit') {
      return item.lastResult.latestCommit ? shortSha(item.lastResult.latestCommit) : item.lastResult.latestVersion
    }
    return item.lastResult.latestVersion
  }, [item])

  const thirdPartyInstalled = React.useMemo(
    () => installedBundles.filter((b) => b.installed && !b.official && (b.version || b.pinnedCommit)),
    [installedBundles],
  )

  const handleSave = async (nextVal: string | null) => {
    if (!item) return
    setSaving(true)
    setError(undefined)
    try {
      await store.setLocalVersion(item.id, nextVal)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open && Boolean(item)}
      onClose={onClose}
      title={item ? `${t('modalPickLocalTitle')} · ${item.label}` : t('modalPickLocalTitle')}
      closeLabel={t('actionClose')}
      footer={
        <div className="dsh-vt-modal-footer">
          {item?.localVersionOverride && (
            <Button
              variant="ghost"
              onClick={() => void handleSave(null)}
              disabled={saving}
            >
              {t('actionClearManualVersion')}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t('actionCancel')}
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSave(value.trim() || null)}
            disabled={saving}
          >
            {saving ? t('actionSaving') : t('actionSave')}
          </Button>
        </div>
      }
    >
      <div className="dsh-vt-form">
        {error && <div className="dsh-vt-banner dsh-vt-banner-error">{error}</div>}

        <span className="dsh-vt-hint">{t('fieldManualLocalVersionHint')}</span>

        {remoteVersions.length > 0 ? (
          <div className="dsh-vt-field">
            <label className="dsh-vt-label" htmlFor="dsh-vt-pick-remote">{t('fieldPickFromRemoteVersions')}</label>
            <select
              id="dsh-vt-pick-remote"
              className="dsh-vt-select"
              value={remoteVersions.some((v) => v.version === value || (v.commit && v.commit === value)) ? value : ''}
              onChange={(e) => {
                if (e.target.value) setValue(e.target.value)
              }}
            >
              <option value="">{t('fieldPickFromRemotePlaceholder')}</option>
              {remoteVersions.map((opt) => {
                const displayVer = isCommitLike(opt.version) ? `#${shortSha(opt.version)}` : `v${opt.version}`
                const dt = formatOptionDate(opt.publishedAt)
                const extra = [dt, opt.label].filter(Boolean).join(' · ')
                return (
                  <option key={`${opt.version}-${opt.commit ?? ''}`} value={opt.version}>
                    {extra ? `${displayVer} (${extra})` : displayVer}
                  </option>
                )
              })}
            </select>
          </div>
        ) : (
          <div className="dsh-vt-banner dsh-vt-banner-info">{t('noRemoteVersionsYet')}</div>
        )}

        {thirdPartyInstalled.length > 0 && (
          <div className="dsh-vt-field">
            <label className="dsh-vt-label" htmlFor="dsh-vt-pick-installed">{t('fieldPickFromInstalled')}</label>
            <select
              id="dsh-vt-pick-installed"
              className="dsh-vt-select"
              value=""
              onChange={(e) => {
                if (e.target.value) setValue(e.target.value)
              }}
            >
              <option value="">{t('fieldPickFromInstalledPlaceholder')}</option>
              {thirdPartyInstalled.map((b) => {
                const verVal = b.pinnedCommit ? shortSha(b.pinnedCommit) : (b.version ?? '')
                const verDisp = b.version
                  ? `v${b.version}${b.pinnedCommit ? ` #${shortSha(b.pinnedCommit)}` : ''}`
                  : `#${shortSha(b.pinnedCommit)}`
                return (
                  <option key={b.name} value={verVal}>
                    {b.title && b.title !== b.name ? `${b.title} (${b.name})` : b.name} · {verDisp}
                  </option>
                )
              })}
            </select>
          </div>
        )}

        <div className="dsh-vt-field">
          <label className="dsh-vt-label" htmlFor="dsh-vt-pick-manual-input">{t('fieldManualLocalVersion')}</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1 }}>
              <Input
                id="dsh-vt-pick-manual-input"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={t('fieldManualLocalVersionPlaceholder')}
              />
            </div>
            {remoteLatestValue && (
              <Button
                variant="outline"
                onClick={() => setValue(remoteLatestValue)}
                disabled={saving}
              >
                {t('actionSyncToRemote')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
