import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// The fixed categories this source fails with (a subset of the Sidebar's vocabulary).
export type Category = 'permission-denied' | 'not-found' | 'invalid-request' | 'rate-limited' | 'timeout' | 'unsupported' | 'failed'

// Better Sidebar keeps the category and message of its own ClueError class and
// replaces every other throw with a fixed "clue source ... failed". Identity is
// instanceof-based, so the class must come from the Sidebar package that is
// actually mounted.
// The profile directory, where the Sidebar is installed, is the one place it
// resolves from; without it, plain errors carrying a Node code still normalize.
// Host-only: the browser bundle must never import this file.
export const SIDEBAR_PACKAGES = ['dsh-better-sidebar'] as const

let clueError: any

export function currentClueError(): any {
  return clueError
}

/**
 * The active profile's directory, or undefined without the optional `pluginPackages`
 * service (bare launches, tests). `ctx.baseDir` does not exist on a Cordis Context:
 * reading it through the context proxy throws "cannot get property baseDir without inject".
 */
export function profileDirOf(ctx: any): string | undefined {
  const packages = typeof ctx?.get === 'function' ? ctx.get('pluginPackages') : undefined
  const dir = packages?.resolution?.profileDir
  return typeof dir === 'string' && dir ? dir : undefined
}

/**
 * The Sidebar's public `clues` module installed in `baseDir`, preferring the
 * locally maintained package; undefined when neither spelling is installed.
 */
export function resolveClueErrorModule(baseDir: unknown): string | undefined {
  if (typeof baseDir !== 'string' || !baseDir) return undefined
  const require = createRequire(join(baseDir, 'package.json'))
  for (const name of SIDEBAR_PACKAGES) {
 	try {
      return require.resolve(`${name}/clues`)
    } catch {
      // Not installed under this spelling: try the next one.
    }
  }
  return undefined
}

export async function loadClueError(baseDir: unknown): Promise<void> {
  if (clueError) return
  const path = resolveClueErrorModule(baseDir)
  if (path === undefined) return
  try {
    clueError = (await import(pathToFileURL(path).href)).ClueError ?? clueError
  } catch {
    // Not loadable: failures keep their Node code and fall back to "failed".
  }
}
