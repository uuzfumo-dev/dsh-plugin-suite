import * as React from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { LOCALE_NS, type LocaleKey } from './locales.ts'
import type { SelfMaintainedStore } from './store.ts'

export interface PluginPackageRef {
  readonly name: string
  readonly official: boolean
}

export type PluginsSubject =
  | { readonly kind: 'bundle'; readonly pkg: PluginPackageRef }
  | { readonly kind: 'row'; readonly pkg: PluginPackageRef }
  | { readonly kind: 'item'; readonly id: string }

interface DetailSlotProps {
  readonly subject: PluginsSubject
  readonly t: (key: LocaleKey, params?: Record<string, string>) => string
}

function MoveIcon({ toInstalled }: { readonly toInstalled: boolean }): React.ReactNode {
  return React.createElement(
    'svg',
    { viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', 'aria-hidden': 'true' },
    React.createElement('path', {
      d: toInstalled
        ? 'M8 13V5.5M8 5.5L5.25 8.25M8 5.5l2.75 2.75M3 3h10'
        : 'M8 3v7.5M8 10.5L5.25 7.75M8 10.5l2.75-2.75M3 13h10',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}

/**
 * Create React components for DSH's official `plugins.detail.badge` and
 * `plugins.detail.actions` slots so users can also see status and move
 * non-official bundles between "已安装插件" and "自维护插件" on detail pages.
 */
export function createDetailSlotComponents(store: SelfMaintainedStore) {
  function SelfMaintainedDetailBadge({ subject, t }: DetailSlotProps): React.ReactNode {
    const maintained = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    if (subject.kind !== 'bundle' || subject.pkg.official) return null
    if (!maintained.has(subject.pkg.name)) return null
    return React.createElement(Tag, { tone: 'info' }, t('selfMaintainedBadge'))
  }

  function SelfMaintainedDetailAction({ subject, t }: DetailSlotProps): React.ReactNode {
    const maintained = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    if (subject.kind !== 'bundle' || subject.pkg.official) return null
    const isSelf = maintained.has(subject.pkg.name)
    const label = t(isSelf ? 'moveToInstalled' : 'moveToSelfMaintained')
    return React.createElement(
      Button,
      {
        variant: 'outline',
        size: 'sm',
        icon: React.createElement(MoveIcon, { toInstalled: isSelf }),
        'aria-label': label,
        onClick: () => {
          store.move(subject.pkg.name, isSelf ? 'installed' : 'self-maintained')
        },
      },
      label,
    )
  }

  return {
    SelfMaintainedDetailBadge,
    SelfMaintainedDetailAction,
  }
}

export function registerDetailSlots(ctx: any, store: SelfMaintainedStore): void {
  if (!ctx?.slots?.inject || !ctx?.slots?.register) return
  const { SelfMaintainedDetailBadge, SelfMaintainedDetailAction } = createDetailSlotComponents(store)

  ctx.slots.inject('plugins.detail.badge', () => ctx.slots.register({
    name: 'plugins.detail.badge',
    id: 'dsh-self-maintained-plugins.badge',
    locale: LOCALE_NS,
  }, SelfMaintainedDetailBadge))

  ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
    name: 'plugins.detail.actions',
    id: 'dsh-self-maintained-plugins.move',
    locale: LOCALE_NS,
  }, SelfMaintainedDetailAction))
}
