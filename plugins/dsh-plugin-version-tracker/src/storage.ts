import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  createEmptyState,
  DEFAULT_SETTINGS,
  MAX_ITEMS,
  PLUGIN_ID,
  type PersistedTrackerState,
  type TrackedPlugin,
  type TrackerSettings,
} from './shared.ts'

function sanitizeProfileName(profileName: string | undefined): string {
  const cleaned = (profileName ?? 'default').replace(/[^A-Za-z0-9._-]/g, '_')
  return cleaned || 'default'
}

export function defaultDataDir(): string {
  return join(homedir(), '.dsh', 'plugins-data', PLUGIN_ID)
}

export function defaultStateFilePath(profileName?: string): string {
  return join(defaultDataDir(), `${sanitizeProfileName(profileName)}.json`)
}

export function defaultSecretsFilePath(profileName?: string): string {
  return join(defaultDataDir(), `${sanitizeProfileName(profileName)}.secrets.json`)
}

export interface TrackerSecrets {
  readonly githubToken?: string
}

export function maskSecretToken(token: string | undefined): string | undefined {
  if (!token) return undefined
  const trimmed = token.trim()
  if (!trimmed) return undefined
  if (trimmed.length <= 8) return '••••••••'
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`
}

function normalizeSettings(raw: unknown): TrackerSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS }
  const obj = raw as Record<string, unknown>
  const interval = typeof obj.autoCheckIntervalMinutes === 'number' && Number.isFinite(obj.autoCheckIntervalMinutes)
    ? Math.max(0, Math.min(10080, Math.round(obj.autoCheckIntervalMinutes)))
    : DEFAULT_SETTINGS.autoCheckIntervalMinutes
  const defaultRegistry = typeof obj.defaultRegistry === 'string' ? obj.defaultRegistry.trim() : ''
  const includePrerelease = Boolean(obj.includePrerelease)
  return {
    autoCheckIntervalMinutes: interval,
    defaultRegistry,
    includePrerelease,
  }
}

function normalizeState(raw: unknown): PersistedTrackerState {
  if (!raw || typeof raw !== 'object') return createEmptyState()
  const obj = raw as Record<string, unknown>
  const items: TrackedPlugin[] = Array.isArray(obj.items)
    ? (obj.items.filter((x): x is TrackedPlugin => Boolean(x && typeof x === 'object' && typeof (x as any).id === 'string' && typeof (x as any).kind === 'string'))).slice(0, MAX_ITEMS)
    : []
  return {
    version: 1,
    items,
    settings: normalizeSettings(obj.settings),
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
  }
}

async function writeAtomicJson(filePath: string, data: unknown, mode?: number): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  const payload = `${JSON.stringify(data, null, 2)}\n`
  try {
    await writeFile(tmpPath, payload, mode ? { encoding: 'utf8', mode } : 'utf8')
    await rename(tmpPath, filePath)
  } catch (err) {
    try {
      await unlink(tmpPath)
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

export interface TrackerStorage {
  readState(): Promise<PersistedTrackerState>
  updateState(updater: (current: PersistedTrackerState) => PersistedTrackerState): Promise<PersistedTrackerState>
  readSecrets(): Promise<TrackerSecrets>
  writeSecrets(secrets: TrackerSecrets): Promise<void>
}

export function createTrackerStorage(stateFilePath: string, secretsFilePath: string): TrackerStorage {
  let queue: Promise<unknown> = Promise.resolve()

  const readStateRaw = async (): Promise<PersistedTrackerState> => {
    try {
      const content = await readFile(stateFilePath, 'utf8')
      return normalizeState(JSON.parse(content))
    } catch (err: any) {
      if (err && (err.code === 'ENOENT' || err.name === 'SyntaxError')) {
        return createEmptyState()
      }
      throw err
    }
  }

  const readSecretsRaw = async (): Promise<TrackerSecrets> => {
    try {
      const content = await readFile(secretsFilePath, 'utf8')
      const parsed = JSON.parse(content)
      if (!parsed || typeof parsed !== 'object') return {}
      const token = typeof parsed.githubToken === 'string' && parsed.githubToken.trim()
        ? parsed.githubToken.trim()
        : undefined
      return token ? { githubToken: token } : {}
    } catch (err: any) {
      if (err && (err.code === 'ENOENT' || err.name === 'SyntaxError')) {
        return {}
      }
      throw err
    }
  }

  return {
    async readState(): Promise<PersistedTrackerState> {
      return await readStateRaw()
    },

    async updateState(updater: (current: PersistedTrackerState) => PersistedTrackerState): Promise<PersistedTrackerState> {
      const next = queue.then(async () => {
        const current = await readStateRaw()
        const updated = normalizeState({
          ...updater(current),
          version: 1,
          updatedAt: new Date().toISOString(),
        })
        await writeAtomicJson(stateFilePath, updated)
        return updated
      })
      queue = next.catch(() => undefined)
      return await next
    },

    async readSecrets(): Promise<TrackerSecrets> {
      return await readSecretsRaw()
    },

    async writeSecrets(secrets: TrackerSecrets): Promise<void> {
      const next = queue.then(async () => {
        const clean: TrackerSecrets = secrets.githubToken?.trim()
          ? { githubToken: secrets.githubToken.trim() }
          : {}
        await writeAtomicJson(secretsFilePath, clean, 0o600)
      })
      queue = next.catch(() => undefined)
      await next
    },
  }
}
