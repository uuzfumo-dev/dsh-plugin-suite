/**
 * Host entry point for `dsh-gmail` (Cordis plugin).
 * Mounts 22 permission-guarded Gmail Agent tools and owner-only HTTP endpoints
 * for the right-sidebar Gmail tab and Settings UI.
 */
import { GmailAuthManager } from './host/auth.ts'
import { GmailClient } from './host/gmail-client.ts'
import { createGmailHttpRoutes } from './host/http.ts'
import type { DshPermissionContextLike } from './host/permission-guard.ts'
import { ProxyFetchClient } from './host/proxy.ts'
import { defaultDataDir, GmailStore } from './host/store.ts'
import { registerGmailTools, type DshToolsContextLike } from './host/tools.ts'
import { findNextGmailRef } from './shared/ref-format.ts'

export const inject = ['tools']

export interface GmailPluginConfig {
  readonly dataDir?: string
}

interface HostContext extends DshToolsContextLike, DshPermissionContextLike {
  inject(deps: readonly string[], callback: (scope: any) => void): void
}

function warnDeclined(scope: any, message: string): void {
  try {
    const logger = typeof scope?.logger === 'function' ? scope.logger('dsh-gmail') : scope?.logger
    if (typeof logger?.warn === 'function') {
      logger.warn(message)
      return
    }
  } catch {
    // Fall back to console warning if Cordis logger is unavailable.
  }
  console.warn(`[dsh-gmail] ${message}`)
}

export function apply(ctx: HostContext, config: GmailPluginConfig = {}): void {
  const dataDir = typeof config.dataDir === 'string' && config.dataDir.trim()
    ? config.dataDir.trim()
    : defaultDataDir()

  const store = new GmailStore(dataDir)
  const httpClient = new ProxyFetchClient()
  const auth = new GmailAuthManager(store, httpClient)
  const client = new GmailClient(store, auth, httpClient)

  ctx.effect(() => {
    const pruneTimer = setInterval(() => auth.pruneExpiredPending(), 60_000)
    pruneTimer.unref?.()
    return () => {
      clearInterval(pruneTimer)
      auth.dispose()
      httpClient.dispose()
    }
  }, 'dsh-gmail: lifecycle')

  // Register all 22 Agent tools (works even in headless/CLI profiles without WebServer).
  const registeredToolNames = registerGmailTools(ctx, store, client)

  // Optional collaborative integration with `dsh-tool-manager` (protocol V1, zero hard dependency).
  ctx.inject(['toolManager'], (scope: any) => {
    const manager = scope?.toolManager
    if (
      manager?.protocolVersion !== 1 ||
      !Array.isArray(manager.capabilities) ||
      !manager.capabilities.includes('syncTextMatcher') ||
      !manager.capabilities.includes('registrationResult') ||
      typeof manager.tryRegisterContribution !== 'function'
    ) {
      return
    }
    try {
      const result = manager.tryRegisterContribution({
        protocolVersion: 1,
        displayName: 'Gmail',
        aliases: ['gmail', '邮箱'],
        description: 'Multi-account Gmail search, reading, sending, drafts, labels, filters, and attachments.',
        toolNames: registeredToolNames,
        matchMessage: ({ text }: { text: string }) =>
          typeof text === 'string' && text.includes('[gmail:') && findNextGmailRef(text) !== undefined,
      })
      if (!result?.ok) {
        warnDeclined(scope, `toolManager contribution declined: ${result?.code ?? 'unknown'}`)
        return
      }
      if (typeof result.dispose === 'function' && typeof scope.effect === 'function') {
        scope.effect(() => result.dispose, 'dsh-gmail: toolManager contribution')
      }
    } catch {
      warnDeclined(scope, 'toolManager contribution registration unavailable')
    }
  })

  // Mount owner-only HTTP API whenever WebServer is present.
  ctx.inject(['webServer'], (scope: any) => {
    const routes = createGmailHttpRoutes({ ctx, store, auth, client })
    for (const route of routes) {
      scope.effect(
        () => scope.webServer.register(route),
        `dsh-gmail: http ${route.path}`,
      )
    }
  })
}
