import { createGroupRoute } from './http.ts'
import { PLUGIN_ID } from './shared.ts'
import { createGroupStorage, defaultStorageFilePath } from './storage.ts'

export const name = PLUGIN_ID

/**
 * Host entry for dsh-self-maintained-plugins.
 *
 * Mounts an owner-only JSON persistence route whenever `webServer` is present.
 * Strictly read/write isolated to `~/.dsh/plugins-data/dsh-self-maintained-plugins/`
 * and never modifies cordis configuration or any other plugin's runtime state.
 */
export function apply(ctx: any): void {
  const profileName = ctx.get?.('profileContext')?.name
  const storage = createGroupStorage(defaultStorageFilePath(profileName))

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scope: any) => {
      scope.effect(
        () => scope.webServer.register(createGroupRoute(storage)),
        `${PLUGIN_ID}: http-route`,
      )
    })
  }
}
