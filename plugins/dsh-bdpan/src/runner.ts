import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { confinedArgv, type Access } from './paths.ts'

export interface RunResult {
  status: 'ok' | 'error' | 'partial' | 'timeout' | 'cancelled'
  data: unknown
  errors: unknown[]
  exitCode: number | null
  taskId?: string
}

const windows = process.platform === 'win32'
const name = windows ? 'bdpan.exe' : 'bdpan'

// Never ask a shell (or Windows' current-directory search) to find the CLI.
// Validate the canonical executable and its actual parent chain, not a link.
async function executable(candidate: string, explicit: boolean) {
  if (!isAbsolute(candidate) || /[\x00-\x1f\x7f]/.test(candidate) || /^[/\\]{2}/.test(candidate)
    || (windows && !/^[a-z]:[/\\]/i.test(candidate)) || basename(candidate) !== name) {
    throw new Error(`请指定 ${name} 的绝对路径`)
  }
  const file = await realpath(candidate)
  if (basename(file) !== name) throw new Error(`链接目标不是 ${name}`)
  const info = await stat(file)
  if (!info.isFile()) throw new Error(`${name} 不是常规文件`)
  const cwd = process.cwd()
  if (!explicit && (dirname(file) === cwd || (cwd !== homedir() && file.startsWith(cwd + sep)) || file.startsWith(resolve(tmpdir()) + sep)
    || file.split(sep).includes('node_modules'))) throw new Error('不可信的 PATH 目录')
  if (!windows) {
    const uid = process.geteuid!()
    const root = parse(file).root
    let dir = root
    let privateParent = false
    for (const part of file.slice(root.length).split(sep)) {
      dir = join(dir, part)
      const s = dir === file ? info : await stat(dir)
      // A user-private subdirectory beneath a sticky temp root can only be
      // selected explicitly. A shared executable is never accepted.
      const sticky = explicit && dir !== file && s.uid === 0 && Boolean(s.mode & 0o1000) && dirname(file) !== dir
      if ((s.uid !== uid && s.uid !== 0) || (!sticky && ((s.mode & 0o002) || (!privateParent && (s.mode & 0o020))))) {
        throw new Error('bdpan 或其上级目录归属或写入权限不安全')
      }
      if (s.uid === uid && !(s.mode & 0o077)) privateParent = true
    }
    if (info.mode & 0o6022) throw new Error('bdpan 可执行文件权限不安全')
  } else if (!explicit) {
    // POSIX mode bits don't establish Windows ACLs. Only auto-select managed locations.
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
    if (!roots.some(root => root && file.toLowerCase().startsWith(resolve(root).toLowerCase() + sep))) {
      throw new Error('请在设置中指定受信任的 bdpan.exe')
    }
  }
  await access(file, constants.X_OK)
  return file
}

export async function locate(path?: string): Promise<string> {
  if (path) return executable(path, true)
  for (const dir of new Set((process.env.PATH ?? '').split(delimiter))) {
    if (!isAbsolute(dir) || resolve(dir) === process.cwd()) continue
    try { return await executable(join(dir, name), false) } catch { /* try the next independent PATH entry */ }
  }
  throw new Error(`PATH 中未找到可信且可执行的 ${name}，请在设置中指定绝对路径`)
}

// Node >=22 exposes the original numeric token to the JSON reviver. Never try
// to recover rounded IDs from Number, nor edit number-like text inside content.
function parseOutput(raw: string): unknown {
  try {
    return JSON.parse(raw, (key, value, context?: { source?: string }) => {
      if (typeof value === 'number' && ((Number.isInteger(value) && !Number.isSafeInteger(value))
        || !Number.isFinite(value) || /^(fs|task)_?id$/i.test(key))) return context?.source ?? String(value)
      if (Array.isArray(value) && /^fs_?ids$/i.test(key)) return value.map(v => typeof v === 'number' ? String(v) : v)
      return value
    })
  } catch { return raw }
}

type Row = Record<string, unknown>
const object = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value)
const statusOf = (row: Row) => typeof row.status === 'string' ? row.status.toLowerCase() : ''

function failure(row: Row): boolean {
  return row.success === false || row.ok === false || ['failed', 'error', 'failure'].includes(statusOf(row))
    || (Boolean(row.error) && row.error !== '0')
    || [row.errno, row.error_code, row.errcode].some(code => Boolean(code) && code !== '0')
    || (typeof row.code === 'number' && row.code !== 0 && row.code !== 200)
}

function result(stdout: string, stderr: string, exitCode: number | null, reason?: string): RunResult {
  const data = parseOutput(stdout)
  const errors: unknown[] = []
  let taskId: string | undefined
  let partial = false
  let successes = 0
  const recordTask = (row: Row) => {
    const id = row.taskid ?? row.task_id ?? row.taskId
    if (typeof id === 'number' || (typeof id === 'string' && id)) taskId ??= String(id)
  }
  // Only inspect known envelope fields: nested document text is opaque.
  function inspect(value: unknown, depth = 0) {
    if (depth > 4) return
    if (Array.isArray(value)) {
      for (const item of value) {
        if (!object(item)) continue
        recordTask(item)
        if (failure(item)) errors.push(item)
        else successes++
      }
    } else if (object(value)) {
      recordTask(value)
      const before = errors.length
      if (statusOf(value) === 'partial' || value.partial === true) partial = true
      if (typeof value.success_count === 'number' && value.success_count > 0) successes++
      for (const field of ['errors', 'failures']) {
        const issues = value[field]
        if (Array.isArray(issues)) for (const issue of issues) errors.push(issue)
      }
      for (const field of ['data', 'result', 'results', 'items', 'list', 'files']) inspect(value[field], depth + 1)
      if (before === errors.length && failure(value)) errors.push(value)
    }
  }
  inspect(data)
  partial ||= errors.length > 0 && successes > 0
  if (reason) errors.push(reason)
  if (stderr.trim() && (exitCode !== 0 || reason)) errors.push(parseOutput(stderr))
  if (exitCode !== 0 && !errors.length) errors.push(`bdpan 退出码: ${exitCode}`)
  const status = partial ? 'partial' : errors.length || exitCode !== 0 ? 'error' : 'ok'
  return { status, data, errors, exitCode, ...(taskId ? { taskId } : {}) }
}

const maxBytes = 16 * 1024 * 1024

function execute([file, ...args]: string[], signal: AbortSignal): Promise<RunResult> {
  return new Promise((done) => {
    signal.throwIfAborted()
    const child = spawn(file, args, {
      shell: false, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let size = 0
    let reason: string | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    function kill(how: NodeJS.Signals) {
      if (!child.pid) return
      try {
        if (windows) child.kill(how)
        else process.kill(-child.pid, how) // include descendants still holding the pipes
      } catch { /* process group already exited */ }
    }
    function stop() {
      if (killTimer) return
      kill('SIGTERM')
      killTimer = setTimeout(() => kill('SIGKILL'), 500)
    }
    const collect = (output: Buffer[]) => (chunk: Buffer) => {
      size += chunk.byteLength
      if (size <= maxBytes) output.push(chunk)
      else {
        reason = 'bdpan 输出超过 16 MiB，请缩小请求范围'
        stop()
      }
    }
    child.stdout.on('data', collect(stdout))
    child.stderr.on('data', collect(stderr))
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('error', error => { reason = error.message; stop() })
    }
    child.on('error', error => { reason = error.message })
    signal.addEventListener('abort', stop, { once: true })
    child.once('close', (code, killedBy) => {
      signal.removeEventListener('abort', stop)
      if (killTimer) {
        clearTimeout(killTimer)
        kill('SIGKILL')
      }
      const exitCode = child.pid ? code : null
      if (reason || signal.aborted) {
        done({ status: 'error', data: null, errors: reason ? [reason] : [], exitCode })
      } else {
        done(result(Buffer.concat(stdout).toString(), Buffer.concat(stderr).toString(), exitCode,
          killedBy ? `bdpan 收到信号: ${killedBy}` : undefined))
      }
    })
  })
}

interface RunOptions {
  signal?: AbortSignal
  timeoutMs?: number
  access?: Access
  command?: string
}

export async function run(binary: string, argv: string[], opts: RunOptions = {}): Promise<RunResult> {
  const controller = new AbortController()
  const signals = [controller.signal, opts.signal, opts.access?.signal].filter(s => s !== undefined)
  const signal = AbortSignal.any(signals)
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000)
  let output: RunResult
  try {
    signal.throwIfAborted()
    if (!isAbsolute(binary)) throw new Error('bdpan 需要绝对路径')
    const command = opts.command ?? (argv.includes('--help') ? 'help'
      : argv[0] === 'update' && argv[1] && !argv[1].startsWith('-') ? `update ${argv[1]}` : argv[0])
    const wrapped = await confinedArgv(command, [binary, ...argv], opts.access ?? {}, signal)
    output = await execute(wrapped, signal)
  } catch (error) {
    output = { status: 'error', data: null, errors: [error instanceof Error ? error.message : String(error)], exitCode: null }
  } finally {
    clearTimeout(timeout)
  }
  if (!signal.aborted) return output
  const expired = signal.reason === controller.signal.reason
  return { status: expired ? 'timeout' : 'cancelled', data: null, errors: [expired ? 'bdpan 执行超时' : 'bdpan 已取消'], exitCode: output.exitCode }
}
