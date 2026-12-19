import { sourceId } from './clues-shared.ts'

// Matches bdpan's canonical `bdpan:/...` reference spelling without matching
// double-slash URLs (`bdpan://...`) or prefixed identifiers/URLs (`mybdpan:/...`,
// `https://example.com/bdpan:/...`). CJK characters and punctuation are allowed
// immediately before `bdpan:/`.
const BDPAN_REF_RE = /(?<![\w.:/-])bdpan:\/(?!\/)/

export function hasBdpanRef(text: string): boolean {
  return typeof text === 'string' && text.includes('bdpan:/') && BDPAN_REF_RE.test(text)
}

interface ClueSourceMatcherLike {
  matchesSourceReference?(targetSourceId: string, text: string): boolean
}

function warnDeclined(scope: any, message: string): void {
  try {
    const logger = typeof scope?.logger === 'function' ? scope.logger('dsh-bdpan') : scope?.logger
    if (typeof logger?.warn === 'function') {
      logger.warn(message)
      return
    }
  } catch {
    // Fall back to console warning if Cordis logger is unavailable.
  }
  console.warn(`[dsh-bdpan] ${message}`)
}

export function mountToolManager(ctx: any, toolNames: readonly string[]): void {
  let activeClues: ClueSourceMatcherLike | undefined

  ctx.inject?.(['betterSidebarClues'], (scope: any) => {
    const clues = scope?.betterSidebarClues ?? scope?.get?.('betterSidebarClues')
    if (typeof clues?.matchesSourceReference !== 'function') return
    activeClues = clues
    if (typeof scope?.effect === 'function') {
      scope.effect(() => () => {
        if (activeClues === clues) activeClues = undefined
      }, 'dsh-bdpan: toolManager clue matcher')
    }
  })

  ctx.inject?.(['toolManager'], (scope: any) => {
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
        displayName: '百度网盘',
        aliases: ['bdpan', '百度网盘', 'Baidu Netdisk', '网盘'],
        description: 'Baidu Netdisk file search, reading, upload, download, management, and sharing via local bdpan CLI.',
        toolNames: [...toolNames],
        matchMessage: ({ text }: { text: string }) => {
          if (hasBdpanRef(text)) return true
          if (typeof text !== 'string' || !text.includes('[[dsh-clue')) return false
          try {
            return activeClues?.matchesSourceReference?.(sourceId, text) === true
          } catch {
            return false
          }
        },
      })
      if (!result?.ok) {
        warnDeclined(scope, `toolManager contribution declined: ${result?.code ?? 'unknown'}`)
        return
      }
      if (typeof result.dispose === 'function' && typeof scope.effect === 'function') {
        scope.effect(() => result.dispose, 'dsh-bdpan: toolManager contribution')
      }
    } catch {
      warnDeclined(scope, 'toolManager contribution registration unavailable')
    }
  })
}
