export const sourceId = 'dsh-bdpan:drive'

// The injected child, not this plugin's main fiber, owns the registration.
// Cordis tears it down on either plugin's unload and recreates it on re-enable.
export function optionalService(ctx: any, key: string, register: (service: any) => (() => void) | undefined): void {
  ctx.inject?.([key], (scope: any) => {
    scope.effect(() => {
      try {
        return register(scope.get?.(key) ?? scope[key]) ?? (() => {})
      } catch {
        // A conflicting/older third-party registry must not disable the tools or settings.
        scope.logger?.warn?.(`dsh-bdpan: ${key} registration unavailable`)
        return () => {}
      }
    })
  })
}
