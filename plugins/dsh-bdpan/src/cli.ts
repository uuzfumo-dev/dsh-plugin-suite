import { createHash } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { locate, run } from './runner'
import { payload } from './results'
import { rawHelp } from './catalog'
import type { Scope, State } from './protocol'
import type { Access } from './paths'

export type Settings = { path: string; scope: Scope }
export const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)

export function profileData() {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const profile = process.env.DSH_PROFILE_DIR || process.env.DSH_PROFILE || 'default'
  return resolve(home, 'data', 'bdpan', digest(profile))
}

export class Cli {
  constructor(readonly config: Settings, readonly directory = profileData(), private invoke = run, private find = locate) {}

  private async flags() {
    const flags = ['--no-check-update']
    if (this.config.scope === 'system') return flags
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const dir = await lstat(this.directory)
    if (!dir.isDirectory() || (process.platform !== 'win32' && (dir.mode & 0o077 || dir.uid !== process.getuid?.()))) {
      throw new Error('独立配置目录不安全 / Insecure configuration directory')
    }
    const path = join(this.directory, 'config.json')
    const file = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('拒绝配置链接 / Unsafe configuration link')
    return [...flags, '--config-path', path]
  }

  async call(binary: string, argv: string[], signal: AbortSignal, text = false, access?: Access, timeoutMs = 15_000) {
    signal.throwIfAborted()
    const flags = await this.flags()
    if (!text) flags.push('--json')
    const command = argv.includes('--help') ? 'help' : argv[0] === 'update' && argv[1] && !argv[1].startsWith('-') ? `update ${argv[1]}` : argv[0]
    return this.invoke(binary, [...argv, ...flags], { signal, timeoutMs, access, command })
  }

  async inspect(signal: AbortSignal): Promise<State> {
    const state: State = { ...this.config, status: 'missing' }
    try { state.binary = await this.find(state.path || undefined) } catch { return state }
    state.status = 'error'
    const result = await this.call(state.binary, ['version'], signal)
    const { version } = payload(result)
    if (result.status !== 'ok' || typeof version !== 'string') return state
    state.version = version.slice(0, 48)
    state.status = version === '3.9.0' ? 'signedOut' : 'incompatible'
    return state
  }

  async liveHelp(binary: string, command: string, signal: AbortSignal) {
    if (command && !/^[a-z][a-z0-9-]*(?: [a-z][a-z0-9-]*){0,3}$/.test(command)) throw new Error('Invalid command')
    const args = command ? command.split(' ') : []
    const result = await this.call(binary, [...args, '--help'], signal, true)
    return result.status === 'ok' && typeof result.data === 'string' ? result.data.replaceAll('\r\n', '\n') : ''
  }

  async match(binary: string, command: string, signal: AbortSignal) {
    const actual = await this.liveHelp(binary, command, signal)
    if (!actual || actual.trimEnd() !== rawHelp(command).trimEnd()) {
      throw new Error(`CLI 帮助有变化，已停止执行 / CLI drift: bdpan_help ${command}`)
    }
  }
}
