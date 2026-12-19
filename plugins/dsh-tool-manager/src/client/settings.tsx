/**
 * DSH Settings UI section (`settings.section` / `settings.section.icon`) for `dsh-tool-manager` (FR-1.2).
 *
 * Features:
 * - Bilingual UI (`zh` / `en`) integrated with DSH `ctx.locale`.
 * - Global Subagent inheritance policy toggle (default OFF).
 * - Manage/unmanage plugin checkboxes with inline "Indexing tools…" feedback on probe.
 * - Expandable tool list with discovery sources (`live` / `collab` / `cached` / `manual`).
 * - Custom `@` alias editor & collaboration status badge ("Custom reference sync" vs "@ & search only").
 * - Re-index tools button & manual tool names fallback editor.
 * - Explicit DSH scope boundary notice (FR-2.4).
 */
import * as React from 'react'
import {
  formatMessage,
  TOOL_MANAGER_LOCALE_NAMESPACE,
  toolManagerMessages,
  type ToolManagerLocaleKey,
} from '../shared/locale.ts'
import type {
  LocalizedText,
  ManagedPluginView,
  ToolDiscoverySource,
  ToolManagerStateSnapshot,
} from '../shared/types.ts'
import { toolManagerApi } from './api.ts'
import type { DshClientContext, DshLocaleService } from './types.ts'

const SETTINGS_SECTION_ID = 'dsh-tool-manager'

type FilterTab = 'recommended' | 'managed' | 'all'

interface SettingsPanelProps {
  readonly t?: (key: string, params?: Record<string, string | number>) => string
  readonly locale?: DshLocaleService
}

function splitListInput(raw: string): string[] {
  return [...new Set(
    raw
      .split(/[\n,，;；\s]+/)
      .map(s => s.trim())
      .filter(Boolean),
  )]
}

function resolveDisplayText(
  locale: DshLocaleService | undefined,
  localized: LocalizedText | undefined,
  fallback: string,
): string {
  if (!localized) return fallback
  if (locale?.resolveText) {
    try {
      const resolved = locale.resolveText(localized)
      if (typeof resolved === 'string' && resolved.trim()) return resolved.trim()
    } catch {
      // fall through
    }
  }
  return fallback
}

function DefaultPluginGlyph() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M9 9h6M9 13h6M9 17h4" />
    </svg>
  )
}

function ToolManagerSettingsPanel({ t: injectedT, locale }: SettingsPanelProps) {
  const t = React.useCallback((key: ToolManagerLocaleKey, params?: Record<string, string | number>): string => {
    if (injectedT) {
      const rendered = injectedT(key, params)
      if (rendered && rendered !== key) return rendered
    }
    const lang = locale?.getLocale?.()?.toLowerCase().startsWith('en') ? 'en' : 'zh'
    const dict = toolManagerMessages[lang]
    return formatMessage(dict[key] ?? toolManagerMessages.en[key] ?? key, params)
  }, [injectedT, locale])

  const [snapshot, setSnapshot] = React.useState<ToolManagerStateSnapshot | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [busyGlobal, setBusyGlobal] = React.useState(false)
  const [busyPlugins, setBusyPlugins] = React.useState<Record<string, boolean>>({})
  const [indexingPlugins, setIndexingPlugins] = React.useState<Record<string, boolean>>({})
  const [search, setSearch] = React.useState('')
  const [filterTab, setFilterTab] = React.useState<FilterTab>('recommended')
  const [expandedTools, setExpandedTools] = React.useState<Record<string, boolean>>({})
  const [editingAliases, setEditingAliases] = React.useState<Record<string, string>>({})
  const [editingManualTools, setEditingManualTools] = React.useState<Record<string, string>>({})
  const [notice, setNotice] = React.useState<string>()
  const [error, setError] = React.useState<string>()

  const loadState = React.useCallback(async () => {
    try {
      const data = await toolManagerApi.getState()
      setSnapshot(data)
      setError(undefined)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void loadState()
  }, [loadState])

  async function handleToggleSubagentInherit(checked: boolean) {
    setBusyGlobal(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await toolManagerApi.updatePolicy(checked)
      setSnapshot(next)
      setNotice(t('settings.noticeSaved'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyGlobal(false)
    }
  }

  async function handleToggleManaged(plugin: ManagedPluginView, nextManaged: boolean) {
    const id = plugin.pluginId
    const willProbe = nextManaged && plugin.enabled && !plugin.liveObserved && plugin.toolCount === 0
    setBusyPlugins(prev => ({ ...prev, [id]: true }))
    if (willProbe) {
      setIndexingPlugins(prev => ({ ...prev, [id]: true }))
    }
    setError(undefined)
    setNotice(undefined)

    try {
      const res = await toolManagerApi.setPluginManaged(id, nextManaged, true)
      setSnapshot(res.snapshot)
      const displayName = resolveDisplayText(locale, plugin.localizedTitle, plugin.displayName)
      if (res.reindex) {
        if (res.reindex.ok) {
          setNotice(t('settings.noticeReindexed', { name: displayName, count: res.reindex.toolNames.length }))
        } else {
          setError(t('settings.noticeReindexFallback', { name: displayName }))
          setEditingManualTools(prev => ({ ...prev, [id]: plugin.manualTools.join(', ') }))
        }
      } else {
        setNotice(t('settings.noticeSaved'))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyPlugins(prev => ({ ...prev, [id]: false }))
      setIndexingPlugins(prev => ({ ...prev, [id]: false }))
    }
  }

  async function handleReindex(plugin: ManagedPluginView) {
    const id = plugin.pluginId
    setBusyPlugins(prev => ({ ...prev, [id]: true }))
    setIndexingPlugins(prev => ({ ...prev, [id]: true }))
    setError(undefined)
    setNotice(undefined)
    try {
      const res = await toolManagerApi.reindexPlugin(id)
      setSnapshot(res.snapshot)
      const displayName = resolveDisplayText(locale, plugin.localizedTitle, plugin.displayName)
      if (res.ok) {
        setNotice(t('settings.noticeReindexed', { name: displayName, count: res.toolNames.length }))
      } else {
        setError(t('settings.noticeReindexFallback', { name: displayName }))
        setEditingManualTools(prev => ({ ...prev, [id]: plugin.manualTools.join(', ') }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyPlugins(prev => ({ ...prev, [id]: false }))
      setIndexingPlugins(prev => ({ ...prev, [id]: false }))
    }
  }

  async function handleSaveAliases(pluginId: string) {
    const raw = editingAliases[pluginId] ?? ''
    setBusyPlugins(prev => ({ ...prev, [pluginId]: true }))
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await toolManagerApi.updateAliases(pluginId, splitListInput(raw))
      setSnapshot(next)
      setEditingAliases(prev => {
        const copy = { ...prev }
        delete copy[pluginId]
        return copy
      })
      setNotice(t('settings.noticeSaved'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyPlugins(prev => ({ ...prev, [pluginId]: false }))
    }
  }

  async function handleSaveManualTools(pluginId: string) {
    const raw = editingManualTools[pluginId] ?? ''
    setBusyPlugins(prev => ({ ...prev, [pluginId]: true }))
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await toolManagerApi.updateManualTools(pluginId, splitListInput(raw))
      setSnapshot(next)
      setEditingManualTools(prev => {
        const copy = { ...prev }
        delete copy[pluginId]
        return copy
      })
      setNotice(t('settings.noticeSaved'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyPlugins(prev => ({ ...prev, [pluginId]: false }))
    }
  }

  const sourceLabel = (src: ToolDiscoverySource): string => {
    switch (src) {
      case 'live': return t('settings.source.live')
      case 'contribution': return t('settings.source.contribution')
      case 'cache': return t('settings.source.cache')
      case 'manual': return t('settings.source.manual')
    }
  }

  const filteredPlugins = React.useMemo(() => {
    if (!snapshot) return []
    const needle = search.trim().toLowerCase()
    return snapshot.plugins.filter(plugin => {
      if (filterTab === 'managed' && !plugin.managed) return false
      if (filterTab === 'recommended' && !plugin.managed && plugin.isBuiltin && plugin.toolCount === 0) {
        return false
      }
      if (!needle) return true
      const title = resolveDisplayText(locale, plugin.localizedTitle, plugin.displayName).toLowerCase()
      const desc = resolveDisplayText(locale, plugin.localizedDescription, plugin.description).toLowerCase()
      return (
        title.includes(needle)
        || desc.includes(needle)
        || plugin.pluginId.toLowerCase().includes(needle)
        || plugin.moduleName.toLowerCase().includes(needle)
        || plugin.aliases.some(a => a.toLowerCase().includes(needle))
        || plugin.tools.some(tool => tool.name.toLowerCase().includes(needle))
      )
    })
  }, [snapshot, filterTab, search, locale])

  return (
    <div className="dsh-tm-settings">
      {/* Header */}
      <div className="dsh-tm-row between">
        <div>
          <h3>{t('settings.title')}</h3>
          <p style={{ marginTop: 4 }}>{t('settings.subtitle')}</p>
        </div>
        <button type="button" className="dsh-tm-btn sm" disabled={loading || busyGlobal} onClick={() => void loadState()}>
          {t('settings.refresh')}
        </button>
      </div>

      {/* Stats */}
      {snapshot && (
        <div className="dsh-tm-row">
          <span className="dsh-tm-badge brand">
            {t('settings.statsManaged', { count: snapshot.stats.managedCount })}
          </span>
          <span className="dsh-tm-badge">
            {t('settings.statsTools', { count: snapshot.stats.managedToolsCount })}
          </span>
          <span className="dsh-tm-badge">
            {t('settings.statsSessions', { count: snapshot.stats.activeSessionsCount })}
          </span>
        </div>
      )}

      {error && (
        <div role="alert" className="dsh-tm-notice err">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="dsh-tm-notice ok">
          {notice}
        </div>
      )}

      {/* Global Subagent Policy */}
      <section className="dsh-tm-card">
        <div className="dsh-tm-policy">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <strong>{t('settings.subagentInheritLabel')}</strong>
            <p>{t('settings.subagentInheritDesc')}</p>
          </div>
          <label className="dsh-tm-switch">
            <input
              type="checkbox"
              disabled={!snapshot || busyGlobal}
              checked={snapshot?.subagentInheritParentActivations === true}
              onChange={e => void handleToggleSubagentInherit(e.currentTarget.checked)}
            />
          </label>
        </div>
      </section>

      {/* Search & Filter */}
      <div className="dsh-tm-row between">
        <div className="dsh-tm-row">
          <button
            type="button"
            className={`dsh-tm-btn sm${filterTab === 'recommended' ? ' active-tab' : ''}`}
            onClick={() => setFilterTab('recommended')}
          >
            {t('settings.filterRecommended')}
          </button>
          <button
            type="button"
            className={`dsh-tm-btn sm${filterTab === 'managed' ? ' active-tab' : ''}`}
            onClick={() => setFilterTab('managed')}
          >
            {t('settings.filterManaged')}
          </button>
          <button
            type="button"
            className={`dsh-tm-btn sm${filterTab === 'all' ? ' active-tab' : ''}`}
            onClick={() => setFilterTab('all')}
          >
            {t('settings.filterAll')}
          </button>
        </div>
        <div style={{ flex: '1 1 220px', maxWidth: 320 }}>
          <input
            className="dsh-tm-input"
            value={search}
            onChange={e => setSearch(e.currentTarget.value)}
            placeholder={t('settings.searchPlaceholder')}
          />
        </div>
      </div>

      {/* Plugin List */}
      {!loading && filteredPlugins.length === 0 && (
        <div className="dsh-tm-card">
          <p>{t('settings.emptyList')}</p>
        </div>
      )}

      {filteredPlugins.map(plugin => {
        const id = plugin.pluginId
        const isBusy = busyPlugins[id] === true
        const isIndexing = indexingPlugins[id] === true || plugin.indexing
        const isExpanded = expandedTools[id] === true
        const isEditingAlias = Object.prototype.hasOwnProperty.call(editingAliases, id)
        const isEditingManual = Object.prototype.hasOwnProperty.call(editingManualTools, id)
        const displayTitle = resolveDisplayText(locale, plugin.localizedTitle, plugin.displayName)
        const displayDesc = resolveDisplayText(locale, plugin.localizedDescription, plugin.description)

        return (
          <article key={id} className={`dsh-tm-card${plugin.managed ? ' managed' : ''}`}>
            <div className="dsh-tm-row between" style={{ alignItems: 'flex-start' }}>
              <div className="dsh-tm-row" style={{ alignItems: 'flex-start', flex: 1, minWidth: 0 }}>
                <label className="dsh-tm-switch" style={{ marginTop: 3 }}>
                  <input
                    type="checkbox"
                    checked={plugin.managed}
                    disabled={isBusy}
                    onChange={e => void handleToggleManaged(plugin, e.currentTarget.checked)}
                  />
                </label>

                <span className="dsh-tm-plugin-icon">
                  {plugin.icon ? (
                    <img src={plugin.icon} alt="" style={{ width: 20, height: 20, borderRadius: 4 }} />
                  ) : (
                    <DefaultPluginGlyph />
                  )}
                </span>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 0 }}>
                  <div className="dsh-tm-row">
                    <strong>{displayTitle}</strong>
                    <span className="dsh-tm-mono">{plugin.moduleName}</span>
                    {plugin.pluginId !== plugin.moduleName && (
                      <span className="dsh-tm-mono">({plugin.pluginId})</span>
                    )}
                    {plugin.managed && <span className="dsh-tm-badge brand">{t('settings.managedBadge')}</span>}
                    {plugin.fiberPhase === 'failed' ? (
                      <span className="dsh-tm-badge danger">{t('settings.failed')}</span>
                    ) : plugin.enabled ? (
                      <span className="dsh-tm-badge success">{t('settings.enabled')}</span>
                    ) : (
                      <span className="dsh-tm-badge">{t('settings.disabled')}</span>
                    )}
                    {plugin.hasCustomRefMatcher ? (
                      <span className="dsh-tm-badge success">{t('settings.collabBadge')}</span>
                    ) : (
                      <span className="dsh-tm-badge">{t('settings.basicBadge')}</span>
                    )}
                    {isIndexing && (
                      <span className="dsh-tm-badge warn">{t('settings.indexing')}</span>
                    )}
                  </div>

                  {displayDesc && <p>{displayDesc}</p>}

                  <div className="dsh-tm-row" style={{ marginTop: 2 }}>
                    <span className="dsh-tm-badge">
                      {plugin.toolCount > 0
                        ? t('settings.toolsCount', { count: plugin.toolCount })
                        : t('settings.noToolsYet')}
                    </span>
                    {plugin.aliases.map(alias => (
                      <span key={alias} className="dsh-tm-badge">
                        @{alias}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* Per-plugin actions */}
              <div className="dsh-tm-row">
                {plugin.toolCount > 0 && (
                  <button
                    type="button"
                    className="dsh-tm-btn sm"
                    onClick={() => setExpandedTools(prev => ({ ...prev, [id]: !prev[id] }))}
                  >
                    {isExpanded ? t('settings.collapseTools') : t('settings.expandTools')}
                  </button>
                )}
                <button
                  type="button"
                  className="dsh-tm-btn sm"
                  disabled={isBusy || !plugin.enabled}
                  onClick={() => void handleReindex(plugin)}
                >
                  {isIndexing ? t('settings.indexing') : t('settings.reindex')}
                </button>
                <button
                  type="button"
                  className="dsh-tm-btn sm"
                  disabled={isBusy}
                  onClick={() => {
                    if (isEditingAlias) {
                      setEditingAliases(prev => {
                        const copy = { ...prev }
                        delete copy[id]
                        return copy
                      })
                    } else {
                      setEditingAliases(prev => ({ ...prev, [id]: plugin.customAliases.join(', ') }))
                    }
                  }}
                >
                  {t('settings.editAliases')}
                </button>
                <button
                  type="button"
                  className="dsh-tm-btn sm"
                  disabled={isBusy}
                  onClick={() => {
                    if (isEditingManual) {
                      setEditingManualTools(prev => {
                        const copy = { ...prev }
                        delete copy[id]
                        return copy
                      })
                    } else {
                      setEditingManualTools(prev => ({ ...prev, [id]: plugin.manualTools.join(', ') }))
                    }
                  }}
                >
                  {t('settings.manualTools')}
                </button>
              </div>
            </div>

            {plugin.lastIndexError && (
              <div className="dsh-tm-notice err">
                {plugin.lastIndexError}
              </div>
            )}

            {/* Expandable Tools List */}
            {isExpanded && plugin.tools.length > 0 && (
              <div className="dsh-tm-tools-list">
                {plugin.tools.map(tool => (
                  <div key={tool.name} className="dsh-tm-tool-item">
                    <span className="dsh-tm-tool-name">{tool.name}</span>
                    {tool.summary && (
                      <span className="dsh-tm-tool-summary" title={tool.summary}>
                        {tool.summary}
                      </span>
                    )}
                    <span className="dsh-tm-row" style={{ gap: 4 }}>
                      {tool.sources.map(src => (
                        <span key={src} className="dsh-tm-badge">
                          {sourceLabel(src)}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Inline Custom Alias Editor */}
            {isEditingAlias && (
              <div className="dsh-tm-subform">
                <label style={{ fontWeight: 500 }}>{t('settings.aliasesLabel')}</label>
                {plugin.contributedAliases.length > 0 && (
                  <p>
                    {t('settings.contributedAliasesHint', { aliases: plugin.contributedAliases.join(', ') })}
                  </p>
                )}
                <input
                  className="dsh-tm-input"
                  value={editingAliases[id] ?? ''}
                  onChange={e => setEditingAliases(prev => ({ ...prev, [id]: e.currentTarget.value }))}
                  placeholder={t('settings.aliasesPlaceholder')}
                />
                <div className="dsh-tm-row">
                  <button
                    type="button"
                    className="dsh-tm-btn primary sm"
                    disabled={isBusy}
                    onClick={() => void handleSaveAliases(id)}
                  >
                    {t('settings.saveAliases')}
                  </button>
                  <button
                    type="button"
                    className="dsh-tm-btn sm"
                    onClick={() => setEditingAliases(prev => {
                      const copy = { ...prev }
                      delete copy[id]
                      return copy
                    })}
                  >
                    {t('settings.cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* Inline Manual Tool Names Fallback Editor */}
            {isEditingManual && (
              <div className="dsh-tm-subform">
                <label style={{ fontWeight: 500 }}>{t('settings.manualToolsLabel')}</label>
                <p>{t('settings.manualToolsHint')}</p>
                <textarea
                  className="dsh-tm-textarea"
                  rows={3}
                  value={editingManualTools[id] ?? ''}
                  onChange={e => setEditingManualTools(prev => ({ ...prev, [id]: e.currentTarget.value }))}
                  placeholder={t('settings.manualToolsPlaceholder')}
                />
                <div className="dsh-tm-row">
                  <button
                    type="button"
                    className="dsh-tm-btn primary sm"
                    disabled={isBusy}
                    onClick={() => void handleSaveManualTools(id)}
                  >
                    {t('settings.saveManualTools')}
                  </button>
                  <button
                    type="button"
                    className="dsh-tm-btn sm"
                    onClick={() => setEditingManualTools(prev => {
                      const copy = { ...prev }
                      delete copy[id]
                      return copy
                    })}
                  >
                    {t('settings.cancel')}
                  </button>
                </div>
              </div>
            )}
          </article>
        )
      })}

      {/* Scope Boundary Notice (FR-2.4) */}
      <section className="dsh-tm-notice info">
        <strong>{t('settings.scopeBoundaryTitle')}</strong>
        <p style={{ marginTop: 4 }}>{t('settings.scopeBoundaryBody')}</p>
      </section>
    </div>
  )
}

function ToolManagerSettingsIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="4" y1="7" x2="20" y2="7" />
      <circle cx="9" cy="7" r="2.2" fill="var(--dsw-alias-bg-base, #fff)" />
      <line x1="4" y1="13" x2="20" y2="13" />
      <circle cx="15" cy="13" r="2.2" fill="currentColor" />
      <line x1="4" y1="19" x2="14" y2="19" />
      <path d="M16.5 18.2l1.6 1.6 3-3" />
    </svg>
  )
}

export function mountToolManagerSettings(ctx: DshClientContext): void {
  const locale = ctx.get('locale')
  if (locale?.register) {
    ctx.effect(
      () => locale.register!(
        TOOL_MANAGER_LOCALE_NAMESPACE,
        toolManagerMessages as unknown as Record<string, Record<string, string>>,
      ),
      'dsh-tool-manager: locale',
    )
  }
  const t = locale?.bind
    ? locale.bind(TOOL_MANAGER_LOCALE_NAMESPACE)
    : () => 'Plugin Tool Manager'

  ctx.effect(
    () => ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: SETTINGS_SECTION_ID,
      order: 118,
      label: () => t('settings.title'),
      locale: TOOL_MANAGER_LOCALE_NAMESPACE,
      inject: () => ({ locale: ctx.get('locale') }),
    }, ToolManagerSettingsPanel)),
    'dsh-tool-manager: settings section',
  )

  ctx.effect(
    () => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
      name: 'settings.section.icon',
      id: SETTINGS_SECTION_ID,
    }, ToolManagerSettingsIcon)),
    'dsh-tool-manager: settings icon',
  )
}
