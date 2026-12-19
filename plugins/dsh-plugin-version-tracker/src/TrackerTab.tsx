import * as React from 'react'
import { Button, Input, Pill, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  CopyIcon,
  EditIcon,
  ExternalLinkIcon,
  ImportIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
} from './icons.tsx'
import {
  AddEditTrackerModal,
  ImportTrackerModal,
  LocalVersionPickerModal,
  SettingsTrackerModal,
  type TranslateFn,
} from './modals.tsx'
import {
  effectivePackageName,
  evaluateVersionStatus,
  isCommitLike,
  shortSha,
  type InstalledBundleSnapshot,
  type TrackedPlugin,
  type TrackerSourceKind,
  type VersionStatus,
} from './shared.ts'
import type { TrackerStore } from './store.ts'

export interface PluginTabInstall {
  readonly spec: string
  readonly registry?: string
  readonly title: string
  readonly version: string
}

export interface PluginTabUpdate {
  readonly packageName: string
  readonly version: string
  readonly spec: string
}

export interface PluginTabOwnerProps {
  readonly install: (target: PluginTabInstall) => void
  readonly update: (target: PluginTabUpdate) => void
  readonly openPackage: (packageName: string) => void
  readonly page: string | undefined
  readonly openPage: (page: string) => void
  readonly closePage: () => void
  readonly t: TranslateFn
}

type StatusFilter = 'all' | 'update-available' | 'up-to-date' | 'not-installed' | 'error'
type SourceFilter = 'all' | TrackerSourceKind

function statusTone(status: VersionStatus): TagTone {
  switch (status) {
    case 'update-available': return 'warning'
    case 'up-to-date': return 'success'
    case 'local-newer': return 'info'
    case 'not-installed': return 'neutral'
    case 'error': return 'danger'
    default: return 'outline'
  }
}

function statusLabel(status: VersionStatus, t: TranslateFn): string {
  switch (status) {
    case 'update-available': return t('statusUpdateAvailable')
    case 'up-to-date': return t('statusUpToDate')
    case 'local-newer': return t('statusLocalNewer')
    case 'not-installed': return t('statusNotInstalled')
    case 'error': return t('statusError')
    default: return t('statusUnchecked')
  }
}

function sourceLabel(kind: TrackerSourceKind, t: TranslateFn): string {
  if (kind === 'index') return t('sourceIndex')
  if (kind === 'npm') return t('sourceNpm')
  return t('sourceGithub')
}

function formatDateShort(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatSourceSummary(item: TrackedPlugin): string {
  if (item.kind === 'npm') {
    const tag = item.distTag ? `@${item.distTag}` : ''
    const reg = item.registry ? ` · ${item.registry.replace(/^https?:\/\//, '').replace(/\/$/, '')}` : ''
    return `${item.npmPackage ?? ''}${tag}${reg}`
  }
  if (item.kind === 'github') {
    const base = item.owner && item.repo ? `${item.owner}/${item.repo}` : (item.repoUrl ?? '')
    const branch = item.branch ? `#${item.branch}` : ''
    const sub = item.subpath ? `/${item.subpath}` : ''
    return `${base}${branch}${sub} · ${item.githubMode ?? 'auto'}`
  }
  const shortUrl = (item.indexUrl ?? '').replace(/^https?:\/\//, '').replace(/^git\+https?:\/\//, '')
  return `${item.indexPluginName ?? ''} ← ${shortUrl}`
}

function formatVersionToken(val: string | undefined): string {
  if (!val) return ''
  const trimmed = val.trim()
  if (isCommitLike(trimmed)) return `#${shortSha(trimmed.replace(/^#/, ''))}`
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed : `v${trimmed}`
}

function formatLocalVersion(
  item: TrackedPlugin,
  bundle: InstalledBundleSnapshot | undefined,
  t: TranslateFn,
): string {
  if (item.localVersionOverride?.trim()) {
    return formatVersionToken(item.localVersionOverride)
  }
  if (!bundle || !bundle.installed) return t('notInstalledShort')
  const ver = bundle.version ? formatVersionToken(bundle.version) : ''
  const sha = bundle.pinnedCommit ? ` #${shortSha(bundle.pinnedCommit)}` : ''
  return `${ver}${sha}`.trim() || 'installed'
}

function remoteBaselineValue(item: TrackedPlugin): string | undefined {
  const res = item.lastResult
  if (!res || res.status !== 'ok') return undefined
  if (item.kind === 'github' && item.githubMode === 'commit') {
    return res.latestCommit ? shortSha(res.latestCommit) : res.latestVersion
  }
  return res.latestVersion
}

export function createTrackerTabComponent(store: TrackerStore) {
  return function VersionTrackerTab({
    install,
    update,
    openPackage,
    page,
    openPage,
    closePage,
    t,
  }: PluginTabOwnerProps): React.ReactNode {
    const snap = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    const [search, setSearch] = React.useState('')
    const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all')
    const [sourceFilter, setSourceFilter] = React.useState<SourceFilter>('all')

    const [addEditOpen, setAddEditOpen] = React.useState(false)
    const [editingItem, setEditingItem] = React.useState<TrackedPlugin | undefined>()
    const [pickerItemId, setPickerItemId] = React.useState<string | null>(null)
    const [importOpen, setImportOpen] = React.useState(false)
    const [settingsOpen, setSettingsOpen] = React.useState(false)
    const [copiedId, setCopiedId] = React.useState<string | null>(null)

    const pickerItem = React.useMemo(
      () => (pickerItemId ? snap.items.find((it) => it.id === pickerItemId) : undefined),
      [pickerItemId, snap.items],
    )

    const markSyncedToRemote = async (item: TrackedPlugin) => {
      const targetVer = remoteBaselineValue(item)
      if (!targetVer) return
      await store.setLocalVersion(item.id, targetVer)
      store.setNotice(
        t('markedSyncedToast', { name: item.label, version: formatVersionToken(targetVer) }),
      )
    }

    const copyText = (key: string, text: string) => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text)
        setCopiedId(key)
        setTimeout(() => {
          setCopiedId((cur) => (cur === key ? null : cur))
        }, 1800)
      }
    }

    const enriched = React.useMemo(() => {
      return snap.items.map((item) => {
        const pkgName = effectivePackageName(item)
        const bundle = store.getBundleByName(pkgName)
        const status = evaluateVersionStatus(item, bundle)
        return { item, pkgName, bundle, status }
      })
    }, [snap.items, snap.installedBundles])

    const counts = React.useMemo(() => {
      let updateAvailable = 0
      let upToDate = 0
      let notInstalled = 0
      let errorCount = 0
      for (const row of enriched) {
        if (row.status === 'update-available') updateAvailable++
        else if (row.status === 'up-to-date' || row.status === 'local-newer') upToDate++
        else if (row.status === 'not-installed') notInstalled++
        else if (row.status === 'error') errorCount++
      }
      return { all: enriched.length, updateAvailable, upToDate, notInstalled, errorCount }
    }, [enriched])

    const filtered = React.useMemo(() => {
      const q = search.trim().toLowerCase()
      return enriched.filter((row) => {
        if (statusFilter === 'update-available' && row.status !== 'update-available') return false
        if (statusFilter === 'up-to-date' && row.status !== 'up-to-date' && row.status !== 'local-newer') return false
        if (statusFilter === 'not-installed' && row.status !== 'not-installed') return false
        if (statusFilter === 'error' && row.status !== 'error') return false
        if (sourceFilter !== 'all' && row.item.kind !== sourceFilter) return false
        if (q) {
          const hay = [
            row.item.label,
            row.pkgName,
            row.item.npmPackage,
            row.item.repoUrl,
            row.item.indexUrl,
            row.item.notes,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
    }, [enriched, statusFilter, sourceFilter, search])

    const triggerPrimaryAction = (
      item: TrackedPlugin,
      bundle: InstalledBundleSnapshot | undefined,
      status: VersionStatus,
    ) => {
      const res = item.lastResult
      if (!res || res.status !== 'ok') return

      if (status === 'not-installed' && res.installSpec && res.latestVersion) {
        install({
          spec: res.installSpec,
          ...(res.installRegistry ? { registry: res.installRegistry } : {}),
          title: item.label,
          version: res.latestVersion,
        })
        return
      }

      if (status === 'update-available' && bundle?.installed) {
        if (bundle.update === 'git' && res.sourceKind === 'git' && res.installSpec && res.latestVersion) {
          update({
            packageName: bundle.name,
            version: res.latestVersion,
            spec: res.installSpec,
          })
          return
        }
        if (bundle.update === 'registry') {
          openPackage(bundle.name)
          return
        }
        if (res.releaseUrl) {
          window.open(res.releaseUrl, '_blank', 'noopener,noreferrer')
        }
      }
    }

    const renderPrimaryActionButton = (
      item: TrackedPlugin,
      bundle: InstalledBundleSnapshot | undefined,
      status: VersionStatus,
    ): React.ReactNode => {
      const res = item.lastResult
      if (!res || res.status !== 'ok') return null

      if (status === 'not-installed' && res.installSpec && res.latestVersion) {
        return (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPickerItemId(item.id)}
            >
              {t('actionPickLocalVersion')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => triggerPrimaryAction(item, bundle, status)}
            >
              {t('actionInstall')}
            </Button>
          </>
        )
      }

      if (status === 'update-available') {
        const canMarkSynced = Boolean(item.localVersionOverride) || !bundle?.installed || bundle.sourceType === 'link'
        if (bundle?.installed && bundle.update === 'git' && res.sourceKind === 'git' && res.installSpec && res.latestVersion && !item.localVersionOverride) {
          return (
            <Button
              variant="primary"
              size="sm"
              onClick={() => triggerPrimaryAction(item, bundle, status)}
            >
              {t('actionUpdate')}
            </Button>
          )
        }
        if (bundle?.installed && bundle.update === 'registry' && !item.localVersionOverride) {
          return (
            <Button
              variant="primary"
              size="sm"
              onClick={() => triggerPrimaryAction(item, bundle, status)}
            >
              {t('actionGoUpdate')}
            </Button>
          )
        }
        return (
          <>
            {canMarkSynced && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => void markSyncedToRemote(item)}
              >
                {t('actionMarkSynced')}
              </Button>
            )}
            {res.releaseUrl && (
              <Button
                variant="outline"
                size="sm"
                icon={<ExternalLinkIcon />}
                onClick={() => window.open(res.releaseUrl, '_blank', 'noopener,noreferrer')}
              >
                {t('actionOpenRemote')}
              </Button>
            )}
          </>
        )
      }

      return null
    }

    // Sub-page view when user clicks an item title or "详情"
    if (page) {
      const found = enriched.find((r) => r.item.id === page)
      if (!found) {
        return (
          <div className="dsh-vt-section">
            <div className="dsh-vt-empty">
              <p className="dsh-vt-empty-desc">{t('emptyFiltered')}</p>
              <Button variant="outline" size="sm" onClick={closePage}>
                {t('actionClose')}
              </Button>
            </div>
          </div>
        )
      }

      const { item, pkgName, bundle, status } = found
      const res = item.lastResult
      const isChecking = snap.checkingIds.has(item.id)

      return (
        <div className="dsh-vt-section">
          <div className="dsh-vt-detail-card">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div className="dsh-vt-card-head">
                <span style={{ fontSize: 16, fontWeight: 600 }}>{item.label}</span>
                <Tag tone="info">{sourceLabel(item.kind, t)}</Tag>
                <Tag tone={statusTone(status)}>{statusLabel(status, t)}</Tag>
                {item.localVersionOverride && <Tag tone="info">{t('manualVersionBadge')}</Tag>}
                {bundle?.sourceType === 'link' && <Tag tone="neutral">{t('localLinkBadge')}</Tag>}
              </div>
              <div className="dsh-vt-actions">
                {renderPrimaryActionButton(item, bundle, status)}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPickerItemId(item.id)}
                >
                  {t('actionPickLocalVersion')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  icon={<RefreshIcon spin={isChecking} />}
                  disabled={isChecking}
                  onClick={() => void store.checkItem(item.id)}
                >
                  {isChecking ? t('actionChecking') : t('actionCheck')}
                </Button>
                {bundle?.installed && (
                  <Button variant="outline" size="sm" onClick={() => openPackage(bundle.name)}>
                    {t('actionOpenInstalled')}
                  </Button>
                )}
                {res?.releaseUrl && (
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<ExternalLinkIcon />}
                    onClick={() => window.open(res.releaseUrl, '_blank', 'noopener,noreferrer')}
                  >
                    {t('actionOpenRemote')}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<EditIcon />}
                  onClick={() => {
                    setEditingItem(item)
                    setAddEditOpen(true)
                  }}
                >
                  {t('actionEdit')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<TrashIcon />}
                  onClick={() => {
                    if (window.confirm(t('deleteConfirm', { name: item.label }))) {
                      void store.removeItem(item.id).then(() => closePage())
                    }
                  }}
                >
                  {t('actionDelete')}
                </Button>
              </div>
            </div>

            <div className="dsh-vt-meta">
              {pkgName && <span className="dsh-vt-mono">{pkgName}</span>}
              <span>{formatSourceSummary(item)}</span>
              {item.lastCheckedAt && (
                <span>{t('checkedAtPrefix')} {formatDateShort(item.lastCheckedAt)}</span>
              )}
            </div>

            {res?.status === 'error' && res.error && (
              <div className="dsh-vt-banner dsh-vt-banner-error">{res.error}</div>
            )}

            <div className="dsh-vt-detail-grid">
              <div className="dsh-vt-detail-stat">
                <span className="dsh-vt-label">
                  {item.localVersionOverride ? t('localVersionManual') : t('localVersion')}
                </span>
                <span className="dsh-vt-mono" style={{ fontSize: 14, fontWeight: 600 }}>
                  {formatLocalVersion(item, bundle, t)}
                </span>
                {bundle?.source && <span className="dsh-vt-hint dsh-vt-mono">{bundle.source}</span>}
              </div>
              <div className="dsh-vt-detail-stat">
                <span className="dsh-vt-label">{t('remoteVersion')}</span>
                <span className="dsh-vt-mono" style={{ fontSize: 14, fontWeight: 600 }}>
                  {res?.latestVersion ? formatVersionToken(res.latestVersion) : '--'}
                  {res?.latestCommit && !isCommitLike(res.latestVersion) ? ` #${shortSha(res.latestCommit)}` : ''}
                </span>
                {res?.publishedAt && (
                  <span className="dsh-vt-hint">
                    {t('publishedAtPrefix')} {formatDateShort(res.publishedAt)}
                  </span>
                )}
              </div>
            </div>

            {res?.extraVersions && Object.keys(res.extraVersions).length > 0 && (
              <div className="dsh-vt-field">
                <span className="dsh-vt-label">{t('detailSignalsTitle')}</span>
                <div className="dsh-vt-pill-group">
                  {res.extraVersions.release && <Tag tone="info">Release: v{res.extraVersions.release}</Tag>}
                  {res.extraVersions.tag && <Tag tone="outline">Tag: v{res.extraVersions.tag}</Tag>}
                  {res.extraVersions.packageJson && <Tag tone="neutral">package.json: v{res.extraVersions.packageJson}</Tag>}
                  {res.extraVersions.commitShort && <Tag tone="outline">Commit: #{res.extraVersions.commitShort}</Tag>}
                </div>
              </div>
            )}

            {res?.releaseNotes && (
              <div className="dsh-vt-field">
                <span className="dsh-vt-label">{t('detailReleaseNotes')}</span>
                <pre className="dsh-vt-detail-notes">{res.releaseNotes}</pre>
              </div>
            )}

            {res?.installSpec && (
              <div className="dsh-vt-field">
                <span className="dsh-vt-label">{t('detailInstallSpec')}</span>
                <div className="dsh-vt-code-row">
                  <span>{res.installSpec}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<CopyIcon />}
                    onClick={() => copyText(item.id, res.installSpec!)}
                  >
                    {copiedId === item.id ? t('actionCopied') : t('actionCopySpec')}
                  </Button>
                </div>
              </div>
            )}

            {bundle?.sourceType === 'link' && status === 'update-available' && (
              <div className="dsh-vt-banner dsh-vt-banner-info">{t('detailLocalLinkTip')}</div>
            )}
            {bundle?.update === 'registry' && status === 'update-available' && (
              <div className="dsh-vt-banner dsh-vt-banner-info">{t('detailRegistryUpdateTip')}</div>
            )}
            {item.notes && (
              <div className="dsh-vt-field">
                <span className="dsh-vt-label">{t('fieldNotes')}</span>
                <div className="dsh-vt-hint">{item.notes}</div>
              </div>
            )}
          </div>

          <AddEditTrackerModal
            open={addEditOpen}
            editingItem={editingItem}
            configuredIndexes={snap.configuredIndexes}
            installedBundles={snap.installedBundles}
            store={store}
            t={t}
            onClose={() => {
              setAddEditOpen(false)
              setEditingItem(undefined)
            }}
          />

          <LocalVersionPickerModal
            open={Boolean(pickerItem)}
            item={pickerItem}
            installedBundles={snap.installedBundles}
            store={store}
            t={t}
            onClose={() => setPickerItemId(null)}
          />
        </div>
      )
    }

    // Main tab view
    return (
      <div className="dsh-vt-section">
        <div className="dsh-vt-toolbar">
          <div className="dsh-vt-search">
            <Input
              icon={<SearchIcon />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('searchPlaceholder')}
            />
          </div>
          <div className="dsh-vt-actions">
            <Button
              variant="outline"
              size="sm"
              icon={<RefreshIcon spin={snap.checkingAll} />}
              disabled={snap.checkingAll || snap.items.length === 0}
              onClick={() => void store.checkAll()}
            >
              {snap.checkingAll ? t('checkingAll') : t('checkAll')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<ImportIcon />}
              onClick={() => setImportOpen(true)}
            >
              {t('importBtn')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<SettingsIcon />}
              onClick={() => setSettingsOpen(true)}
            >
              {t('settingsBtn')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<PlusIcon />}
              onClick={() => {
                setEditingItem(undefined)
                setAddEditOpen(true)
              }}
            >
              {t('addTracker')}
            </Button>
          </div>
        </div>

        <div className="dsh-vt-filters">
          <div className="dsh-vt-pill-group">
            <Pill active={statusFilter === 'all'} onClick={() => setStatusFilter('all')}>
              {t('filterAll')} ({counts.all})
            </Pill>
            <Pill active={statusFilter === 'update-available'} onClick={() => setStatusFilter('update-available')}>
              {t('filterUpdate')} ({counts.updateAvailable})
            </Pill>
            <Pill active={statusFilter === 'up-to-date'} onClick={() => setStatusFilter('up-to-date')}>
              {t('filterUpToDate')} ({counts.upToDate})
            </Pill>
            <Pill active={statusFilter === 'not-installed'} onClick={() => setStatusFilter('not-installed')}>
              {t('filterNotInstalled')} ({counts.notInstalled})
            </Pill>
            {counts.errorCount > 0 && (
              <Pill active={statusFilter === 'error'} onClick={() => setStatusFilter('error')}>
                {t('filterError')} ({counts.errorCount})
              </Pill>
            )}
          </div>

          <div className="dsh-vt-pill-group">
            <Pill active={sourceFilter === 'all'} onClick={() => setSourceFilter('all')}>
              {t('sourceAll')}
            </Pill>
            <Pill active={sourceFilter === 'index'} onClick={() => setSourceFilter('index')}>
              {t('sourceIndex')}
            </Pill>
            <Pill active={sourceFilter === 'npm'} onClick={() => setSourceFilter('npm')}>
              {t('sourceNpm')}
            </Pill>
            <Pill active={sourceFilter === 'github'} onClick={() => setSourceFilter('github')}>
              {t('sourceGithub')}
            </Pill>
          </div>
        </div>

        {snap.error && (
          <div className="dsh-vt-banner dsh-vt-banner-error">
            <span>{snap.error}</span>
            <Button variant="ghost" size="sm" onClick={() => store.clearMessages()}>
              {t('actionClose')}
            </Button>
          </div>
        )}

        {snap.notice && (
          <div className="dsh-vt-banner dsh-vt-banner-info">
            <span>{snap.notice}</span>
            <Button variant="ghost" size="sm" onClick={() => store.clearMessages()}>
              {t('actionClose')}
            </Button>
          </div>
        )}

        {snap.items.length === 0 ? (
          <div className="dsh-vt-empty">
            <h3 className="dsh-vt-empty-title">{t('emptyTitle')}</h3>
            <p className="dsh-vt-empty-desc">{t('emptyDesc')}</p>
            <div className="dsh-vt-actions">
              <Button
                variant="primary"
                size="sm"
                icon={<PlusIcon />}
                onClick={() => {
                  setEditingItem(undefined)
                  setAddEditOpen(true)
                }}
              >
                {t('addTracker')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                icon={<ImportIcon />}
                onClick={() => setImportOpen(true)}
              >
                {t('importBtn')}
              </Button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="dsh-vt-empty">
            <p className="dsh-vt-empty-desc">{t('emptyFiltered')}</p>
          </div>
        ) : (
          <ul className="dsh-vt-cards">
            {filtered.map(({ item, bundle, status }) => {
              const res = item.lastResult
              const isChecking = snap.checkingIds.has(item.id)
              return (
                <li
                  key={item.id}
                  className={`dsh-vt-card${status === 'update-available' ? ' dsh-vt-card-update' : ''}`}
                >
                  <div className="dsh-vt-card-main">
                    <div className="dsh-vt-card-head">
                      <button
                        type="button"
                        className="dsh-vt-title-btn"
                        onClick={() => openPage(item.id)}
                      >
                        {item.label}
                      </button>
                      <Tag tone="info">{sourceLabel(item.kind, t)}</Tag>
                      <Tag tone={statusTone(status)}>{statusLabel(status, t)}</Tag>
                      {item.localVersionOverride && <Tag tone="info">{t('manualVersionBadge')}</Tag>}
                      {bundle?.sourceType === 'link' && <Tag tone="neutral">{t('localLinkBadge')}</Tag>}
                    </div>

                    <div className="dsh-vt-versions">
                      <button
                        type="button"
                        className={`dsh-vt-ver-chip dsh-vt-ver-chip-btn${item.localVersionOverride ? ' dsh-vt-ver-chip-manual' : ''}`}
                        title={t('clickToPickLocalVersion')}
                        onClick={() => setPickerItemId(item.id)}
                      >
                        {item.localVersionOverride ? t('localVersionManual') : t('localVersion')}:{' '}
                        {formatLocalVersion(item, bundle, t)}
                      </button>
                      <span className="dsh-vt-arrow">→</span>
                      <span
                        className={`dsh-vt-ver-chip${status === 'update-available' ? ' dsh-vt-ver-chip-new' : ''}`}
                      >
                        {t('remoteVersion')}:{' '}
                        {res?.status === 'ok' && res.latestVersion
                          ? `${formatVersionToken(res.latestVersion)}${res.latestCommit && !isCommitLike(res.latestVersion) && item.kind === 'github' ? ` #${shortSha(res.latestCommit)}` : ''}`
                          : '--'}
                      </span>
                      {res?.publishedAt && (
                        <span className="dsh-vt-hint">
                          {t('publishedAtPrefix')} {formatDateShort(res.publishedAt)}
                        </span>
                      )}
                    </div>

                    {res?.status === 'error' && res.error && (
                      <div className="dsh-vt-error-inline">{res.error}</div>
                    )}

                    <div className="dsh-vt-meta">
                      <span className="dsh-vt-mono">{formatSourceSummary(item)}</span>
                      <span>
                        {item.lastCheckedAt
                          ? `${t('checkedAtPrefix')} ${formatDateShort(item.lastCheckedAt)}`
                          : t('neverChecked')}
                      </span>
                      {item.notes && <span>· {item.notes}</span>}
                    </div>
                  </div>

                  <div className="dsh-vt-card-actions">
                    {renderPrimaryActionButton(item, bundle, status)}
                    <Button
                      variant="outline"
                      size="sm"
                      icon={<RefreshIcon spin={isChecking} />}
                      disabled={isChecking || snap.checkingAll}
                      onClick={() => void store.checkItem(item.id)}
                      title={t('actionCheck')}
                    >
                      {isChecking ? t('actionChecking') : t('actionCheck')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => openPage(item.id)}>
                      {t('actionDetails')}
                    </Button>
                    {res?.releaseUrl && (
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<ExternalLinkIcon />}
                        aria-label={t('actionOpenRemote')}
                        title={t('actionOpenRemote')}
                        onClick={() => window.open(res.releaseUrl, '_blank', 'noopener,noreferrer')}
                      />
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<EditIcon />}
                      aria-label={t('actionEdit')}
                      title={t('actionEdit')}
                      onClick={() => {
                        setEditingItem(item)
                        setAddEditOpen(true)
                      }}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<TrashIcon />}
                      aria-label={t('actionDelete')}
                      title={t('actionDelete')}
                      onClick={() => {
                        if (window.confirm(t('deleteConfirm', { name: item.label }))) {
                          void store.removeItem(item.id)
                        }
                      }}
                    />
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        <AddEditTrackerModal
          open={addEditOpen}
          editingItem={editingItem}
          configuredIndexes={snap.configuredIndexes}
          installedBundles={snap.installedBundles}
          store={store}
          t={t}
          onClose={() => {
            setAddEditOpen(false)
            setEditingItem(undefined)
          }}
        />

        <ImportTrackerModal
          open={importOpen}
          installedBundles={snap.installedBundles}
          configuredIndexes={snap.configuredIndexes}
          trackedItems={snap.items}
          store={store}
          t={t}
          onClose={() => setImportOpen(false)}
        />

        <SettingsTrackerModal
          open={settingsOpen}
          settings={snap.settings}
          hasGithubToken={snap.hasGithubToken}
          githubTokenHint={snap.githubTokenHint}
          store={store}
          t={t}
          onClose={() => setSettingsOpen(false)}
        />

        <LocalVersionPickerModal
          open={Boolean(pickerItem)}
          item={pickerItem}
          installedBundles={snap.installedBundles}
          store={store}
          t={t}
          onClose={() => setPickerItemId(null)}
        />
      </div>
    )
  }
}
