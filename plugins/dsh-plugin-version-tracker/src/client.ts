import { registerDetailSlots } from './detail-slots.tsx'
import { en, zh } from './locales.ts'
import { LOCALE_NS, PLUGIN_ID } from './shared.ts'
import { createTrackerStore } from './store.ts'
import { mountTrackerStyles } from './styles.ts'
import { createTrackerTabComponent } from './TrackerTab.tsx'

export const name = PLUGIN_ID
export const inject = ['slots', 'locale']

/**
 * Browser entry for dsh-plugin-version-tracker.
 *
 * - Registers localized dictionaries (`zh`, `en`).
 * - Mounts native-token CSS styles and cleans them up on disable/HMR.
 * - Contributes a dedicated "版本追踪 / Version Tracker" tab via `plugins.tab`.
 * - Contributes update status badge & section on tracked bundle detail pages.
 */
export function apply(ctx: any): void {
  if (ctx.locale?.register) {
    ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), `${PLUGIN_ID}: dictionaries`)
  }

  if (typeof document !== 'undefined') {
    ctx.effect(() => mountTrackerStyles(document), `${PLUGIN_ID}: styles`)
  }

  const store = createTrackerStore()
  ctx.effect(() => () => { store.dispose() }, `${PLUGIN_ID}: store`)

  // Refresh installed bundle comparison whenever DSH installs/updates/removes plugins or changes indexes
  if (typeof ctx.inject === 'function') {
    ctx.inject(['remote'], (scope: any) => {
      scope.effect(() => {
        const disposers: (() => void)[] = []
        if (typeof scope.remote?.$on === 'function') {
          disposers.push(scope.remote.$on('plugin-manager/changed', () => { void store.refresh() }))
          disposers.push(scope.remote.$on('plugin-market/changed', () => { void store.refresh() }))
        }
        return () => {
          for (const off of disposers) {
            try { off() } catch { /* ignore */ }
          }
        }
      }, `${PLUGIN_ID}: remote-invalidation`)
    })
  }

  const t = typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(LOCALE_NS) : (k: keyof typeof zh) => zh[k]
  const TrackerTab = createTrackerTabComponent(store)

  if (ctx.slots?.inject && ctx.slots?.register) {
    ctx.slots.inject('plugins.tab', () =>
      ctx.slots.register(
        {
          name: 'plugins.tab',
          id: 'version-tracker',
          order: 60,
          label: () => t('tabTitle'),
          locale: LOCALE_NS,
        },
        TrackerTab,
      ),
    )
  }

  registerDetailSlots(ctx, store)
}
