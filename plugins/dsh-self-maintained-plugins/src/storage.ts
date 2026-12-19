import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  applyMove,
  normalizePackageList,
  PLUGIN_ID,
  sanitizeProfileName,
  type GroupState,
  type GroupTarget,
} from './shared.ts'

interface PersistedFile {
  version: 1
  packages: string[]
  updatedAt: number
}

export interface GroupStorage {
  readonly filePath: string
  read(): Promise<GroupState>
  move(packageName: string, target: GroupTarget): Promise<GroupState>
  set(packages: readonly string[]): Promise<GroupState>
}

export function defaultStorageFilePath(profileName?: string): string {
  const safeProfile = sanitizeProfileName(profileName)
  return join(homedir(), '.dsh', 'plugins-data', PLUGIN_ID, `${safeProfile}.json`)
}

/**
 * File-backed persistence for the self-maintained plugin group list.
 * Never touches cordis.yml, cordis.patch.yml, or any other plugin's state.
 */
export function createGroupStorage(filePath: string): GroupStorage {
  let writeChain: Promise<unknown> = Promise.resolve()

  async function readFromDisk(): Promise<GroupState> {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PersistedFile> | null
      if (!parsed || typeof parsed !== 'object') {
        return { packages: [], initialized: false, updatedAt: 0 }
      }
      const packages = normalizePackageList(parsed.packages)
      const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
        ? parsed.updatedAt
        : 0
      return { packages, initialized: true, updatedAt }
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'ENOENT') {
        return { packages: [], initialized: false, updatedAt: 0 }
      }
      return { packages: [], initialized: false, updatedAt: 0 }
    }
  }

  async function writeToDisk(packages: readonly string[]): Promise<GroupState> {
    const normalized = normalizePackageList(packages)
    const updatedAt = Date.now()
    const payload: PersistedFile = {
      version: 1,
      packages: normalized,
      updatedAt,
    }
    const dir = dirname(filePath)
    await mkdir(dir, { recursive: true })
    const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`
    try {
      await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
      await rename(tmpPath, filePath)
    } catch (error) {
      await unlink(tmpPath).catch(() => {})
      throw error
    }
    return { packages: normalized, initialized: true, updatedAt }
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = writeChain.then(task, task)
    writeChain = run.then(() => {}, () => {})
    return run
  }

  return {
    filePath,
    read() {
      return enqueue(() => readFromDisk())
    },
    move(packageName: string, target: GroupTarget) {
      return enqueue(async () => {
        const current = await readFromDisk()
        const next = applyMove(current.packages, packageName, target)
        return writeToDisk(next)
      })
    },
    set(packages: readonly string[]) {
      return enqueue(() => writeToDisk(packages))
    },
  }
}
