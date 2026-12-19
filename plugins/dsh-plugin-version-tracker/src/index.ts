import { createTrackerHostService } from './host-service.ts'
import { createTrackerRoute } from './http.ts'
import { PLUGIN_ID } from './shared.ts'
import { createTrackerStorage, defaultSecretsFilePath, defaultStateFilePath } from './storage.ts'

export const name = PLUGIN_ID

/**
 * Host entry for dsh-plugin-version-tracker.
 *
 * Mounts an owner-only JSON API route on `webServer` to persist tracked plugins
 * under `~/.dsh/plugins-data/dsh-plugin-version-tracker/`, query version updates
 * from DSH market indexes, npm registries, and GitHub repositories, and compare
 * against installed bundles reported by `pluginManager`.
 */
export function apply(ctx: any): void {
  const profileName = ctx.get?.('profileContext')?.name
  const storage = createTrackerStorage(
    defaultStateFilePath(profileName),
    defaultSecretsFilePath(profileName),
  )

  const service = createTrackerHostService(storage, {
    getPluginManager: () => ctx.get?.('pluginManager'),
    getPluginMarket: () => ctx.get?.('pluginMarket'),
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => service.startAutoCheckTimer(), `${PLUGIN_ID}: auto-check-timer`)
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scope: any) => {
      scope.effect(
        () => scope.webServer.register(createTrackerRoute(service)),
        `${PLUGIN_ID}: http-route`,
      )
    })
  }
}
