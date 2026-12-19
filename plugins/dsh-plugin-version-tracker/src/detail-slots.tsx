import * as React from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ExternalLinkIcon, RefreshIcon } from './icons.tsx'
import type { TranslateFn } from './modals.tsx'
import { isCommitLike, LOCALE_NS, shortSha } from './shared.ts'
import type { TrackerStore } from './store.ts'

export interface PluginPackageRef {
  readonly name: string
  readonly version?: string
  readonly official: boolean
}

export type PluginsSubject =
  | { readonly kind: 'bundle'; readonly pkg: PluginPackageRef }
  | { readonly kind: 'row'; readonly pkg: PluginPackageRef }
  | { readonly kind: 'item'; readonly id: string }

interface DetailSlotProps {
  readonly subject: PluginsSubject
  readonly t: TranslateFn
}

export function createDetailSlotComponents(store: TrackerStore) {
  function TrackerUpdateBadge({ subject, t }: DetailSlotProps): React.ReactNode {
    React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    if (subject.kind !== 'bundle') return null
    const matches = store.findItemsForPackage(subject.pkg.name)
    const updateMatch = matches.find((m) => m.status === 'update-available' && m.item.lastResult?.latestVersion)
    if (!updateMatch) return null
    const ver = updateMatch.item.lastResult!.latestVersion!
    return (
      <Tag tone="warning">
        {t('detailUpdateBadge', { version: isCommitLike(ver) ? `#${shortSha(ver)}` : ver })}
      </Tag>
    )
  }

  function TrackerDetailSection({ subject, t }: DetailSlotProps): React.ReactNode {
    const snap = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    if (subject.kind !== 'bundle') return null
    const matches = store.findItemsForPackage(subject.pkg.name)
    if (matches.length === 0) return null

    return (
      <section className="dsh-vt-plugin-detail-section">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong style={{ fontSize: 14 }}>{t('detailSectionTitle')}</strong>
          <Tag tone="info">{t('detailTrackedBadge')}</Tag>
        </div>
        {matches.map(({ item, status }) => {
          const res = item.lastResult
          const isChecking = snap.checkingIds.has(item.id)
          return (
            <div
              key={item.id}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <Tag tone={status === 'update-available' ? 'warning' : status === 'up-to-date' ? 'success' : status === 'error' ? 'danger' : 'outline'}>
                  {status === 'update-available'
                    ? t('statusUpdateAvailable')
                    : status === 'up-to-date'
                      ? t('statusUpToDate')
                      : status === 'local-newer'
                        ? t('statusLocalNewer')
                        : status === 'error'
                          ? t('statusError')
                          : t('statusUnchecked')}
                </Tag>
                <span className="dsh-vt-mono">
                  {res?.status === 'ok' && res.latestVersion
                    ? `${t('remoteVersion')}: v${res.latestVersion}${res.latestCommit ? ` #${shortSha(res.latestCommit)}` : ''}`
                    : res?.error ?? t('neverChecked')}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Button
                  variant="outline"
                  size="sm"
                  icon={<RefreshIcon spin={isChecking} />}
                  disabled={isChecking}
                  onClick={() => void store.checkItem(item.id)}
                >
                  {isChecking ? t('actionChecking') : t('actionCheck')}
                </Button>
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
              </div>
            </div>
          )
        })}
      </section>
    )
  }

  return { TrackerUpdateBadge, TrackerDetailSection }
}

export function registerDetailSlots(ctx: any, store: TrackerStore): void {
  if (!ctx?.slots?.inject || !ctx?.slots?.register) return
  const { TrackerUpdateBadge, TrackerDetailSection } = createDetailSlotComponents(store)

  ctx.slots.inject('plugins.detail.badge', () =>
    ctx.slots.register(
      {
        name: 'plugins.detail.badge',
        id: 'dsh-plugin-version-tracker.badge',
        locale: LOCALE_NS,
      },
      TrackerUpdateBadge,
    ),
  )

  ctx.slots.inject('plugins.detail.section', () =>
    ctx.slots.register(
      {
        name: 'plugins.detail.section',
        id: 'dsh-plugin-version-tracker.section',
        locale: LOCALE_NS,
      },
      TrackerDetailSection,
    ),
  )
}
