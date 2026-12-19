import { mountSettings } from './settings'
import { mountCluesDisplay, mountClueTokens, mountMentionSource } from './clues-client'

export const inject = ['slots', 'locale']
export function apply(ctx: any) {
  mountSettings(ctx)
  mountCluesDisplay(ctx)
  mountClueTokens(ctx)
  mountMentionSource(ctx)
}
