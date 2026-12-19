import { createDetailSlotComponents, registerDetailSlots } from './detail-slots.tsx'
import { mountDomOrganizer } from './dom-organizer.ts'
import { en, LOCALE_NS, resolveMessages, zh } from './locales.ts'
import { PLUGIN_ID } from './shared.ts'
import { createSelfMaintainedStore } from './store.ts'
import { mountPluginStyles } from './styles.ts'

export const name = PLUGIN_ID
export const inject = ['slots', 'locale']

export { createDetailSlotComponents, mountDomOrganizer, createSelfMaintainedStore }

/**
 * Browser entry for dsh-self-maintained-plugins.
 *
 * - Registers localized dictionaries (`zh`, `en`).
 * - Mounts native-styled CSS and a non-destructive DOM organizer for the Installed Plugins list.
 * - Registers official `plugins.detail.badge` and `plugins.detail.actions` slots for bundle detail pages.
 * - Cleans up 100% of DOM additions, listeners, styles, and slot registrations on disable/HMR.
 */
export function apply(ctx: any): void {
  if (ctx.locale?.register) {
    ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), `${PLUGIN_ID}: dictionaries`)
  }

  const store = createSelfMaintainedStore()
  ctx.effect(() => () => { store.dispose() }, `${PLUGIN_ID}: store`)

  const getActiveLanguage = (): string | undefined => {
    try {
      const snap = ctx.locale?.getSnapshot?.()
      return typeof snap?.active === 'string' ? snap.active : undefined
    } catch {
      return undefined
    }
  }

  if (typeof document !== 'undefined') {
    ctx.effect(() => mountPluginStyles(document), `${PLUGIN_ID}: styles`)
    const organizer = mountDomOrganizer({
      doc: document,
      store,
      getMessages: () => resolveMessages(getActiveLanguage()),
    })
    ctx.effect(() => () => { organizer.dispose() }, `${PLUGIN_ID}: dom-organizer`)

    if (typeof ctx.locale?.subscribe === 'function') {
      ctx.effect(() => ctx.locale.subscribe(() => { organizer.sync() }), `${PLUGIN_ID}: locale-sync`)
    }
  }

  registerDetailSlots(ctx, store)
}
