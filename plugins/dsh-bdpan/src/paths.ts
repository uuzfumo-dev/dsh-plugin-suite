import type { Stats } from 'node:fs'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

/** Host facts only. An absent Session, policy or process sandbox is NOT a grant. */
export interface Access {
  mode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  workspaceRoot?: string
  additionalWritableRoots?: readonly string[]
  protectedPaths?: readonly string[]
  signal?: AbortSignal
  /** Bound to the same snapshot returned by sandboxPolicy.resolve({ session }). */
  confine?: (argv: readonly string[], signal?: AbortSignal) => Promise<{
    argv: string[]
    enforcement: 'full' | 'partial'
  }>
}

function within(root: string, target: string): boolean {
  const suffix = relative(root, target)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`)
}

// Also protect the physical target when a host configuration path contains a
// directory link. A credential file may not have been created yet.
async function physical(path: string): Promise<string> {
  try { return await realpath(path) } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || path === dirname(path)) throw err
    return join(await physical(dirname(path)), basename(path))
  }
}

function checkSpelling(path: string) {
  if (!path?.trim() || /[\x00-\x1f\x7f]/.test(path) || path.startsWith('-') || /^~(?:[/\\]|$)/.test(path)
    || /^[/\\]{2}/.test(path) || path.split(/[/\\]/).includes('..')) {
    throw new Error('本地路径不安全：请使用绝对路径或会话目录下的路径，不要使用 ..、~ 或 UNC 路径')
  }
  // No alternate data streams, drive-relative paths, devices or Win32 aliases.
  if (process.platform === 'win32') {
    const local = path.replace(/^[a-z]:[/\\]/i, '')
    if (/^[/\\]/.test(local) || /[:*?"<>|]/.test(local) || local.split(/[/\\]/).some(part =>
      part !== '.' && (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)))) {
      throw new Error('不支持该 Windows 本地路径')
    }
  } else if (path.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new Error('请勿将链接或非本机路径用作本地文件路径')
  }
}

// lstat every component, including dangling links. realpath alone cannot tell a
// missing download target from a dangling link which a later open would follow.
async function inspect(path: string, allowMissing: boolean) {
  let current = parse(path).root
  let info = await lstat(current)
  for (const component of path.slice(current.length).split(sep).filter(Boolean)) {
    if (!info.isDirectory()) throw new Error('本地路径的父级不是目录')
    current = join(current, component)
    try {
      info = await lstat(current)
    } catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (info.isSymbolicLink()) throw new Error('本地路径不能包含符号链接')
  }
  if (await realpath(path) !== path) throw new Error('本地路径不是规范的实际路径')
  return info
}

// bdpan can recursively read a source or overwrite files under a destination.
// Bound work and refuse unknown entries rather than skipping the unverified tail.
async function checkTree(path: string, info: Stats, signal?: AbortSignal) {
  const stack: string[] = []
  let remaining = 50_000
  function check(file: string, stat: typeof info) {
    if (stat.isDirectory()) stack.push(file)
    else if (!stat.isFile() || stat.nlink !== 1) throw new Error('不允许符号链接、硬链接或特殊文件')
  }
  check(path, info)
  while (stack.length) {
    const dir = stack.pop()!
    for await (const entry of await opendir(dir)) {
      signal?.throwIfAborted()
      if (--remaining < 0) throw new Error('目录过大，无法验证全部文件，请选择较小的子目录')
      const file = join(dir, entry.name)
      check(file, await lstat(file))
    }
  }
}

function checkPolicy(command: string, access: Access) {
  if (['install', 'update', 'update apply', 'update rollback'].includes(command)) {
    if (access.mode !== 'danger-full-access') throw new Error('安装或更新 CLI 需要 danger-full-access 文件权限')
    return
  }
  if (command !== 'upload' && command !== 'download') return
  if (!access.workspaceRoot || !isAbsolute(access.workspaceRoot)
    || !['read-only', 'workspace-write', 'danger-full-access'].includes(access.mode ?? '')) {
    throw new Error('无法验证本机会话的文件权限，已拒绝传输')
  }
  if (command === 'download' && access.mode === 'read-only') throw new Error('read-only 会话不允许下载文件')
}

/** Called after command/option validation, before approval and again before spawn. */
export async function protectPaths(command: string, args: string[], options: Record<string, unknown>, access: Access): Promise<void> {
  checkPolicy(command, access)
  if (command !== 'upload' && command !== 'download') return
  access.signal?.throwIfAborted()
  if (args.length !== 2) throw new Error('需要本地路径和网盘路径')
  const upload = command === 'upload'
  const index = upload ? 0 : 1
  const local = args[index]
  checkSpelling(local)
  const roots = [access.workspaceRoot!]
  if (access.mode === 'workspace-write') roots.push(...(access.additionalWritableRoots ?? []))
  for (const root of roots) {
    checkSpelling(root)
    if (!isAbsolute(root) || !(await inspect(resolve(root), false))?.isDirectory()) throw new Error('无效的会话文件权限根目录')
  }
  const path = resolve(roots[0], local)
  if (access.mode !== 'danger-full-access' && !roots.some(root => within(root, path))) {
    throw new Error('本地路径超出会话允许的目录')
  }
  const protectedPaths = [join(homedir(), '.config', 'bdpan'), join(homedir(), '.bdpan'), ...(access.protectedPaths ?? [])]
  if (process.platform !== 'win32') protectedPaths.push('/proc', '/sys', '/dev')
  for (const secret of protectedPaths) {
    const overlaps = (value: string) => within(value, path) || within(path, value)
    if (!isAbsolute(secret) || overlaps(secret) || overlaps(await physical(secret))) {
      throw new Error('禁止传输或覆盖受保护的文件、目录及其父目录')
    }
  }
  const info = await inspect(path, !upload)
  if (info?.isFile() && /[/\\]$/.test(local)) throw new Error('本地文件路径不能以目录分隔符结尾')
  if (upload && info?.isFile() && /(?:\/|^\.|\/\.)$/.test(args[1])) throw new Error('单文件上传需要完整的远端文件名，不能以 / 结尾')
  if (upload && info?.isDirectory() && options.overwrite) throw new Error('--overwrite 仅可用于单文件上传')
  if (info) await checkTree(path, info, access.signal)
  access.signal?.throwIfAborted()
  args[index] = path + (/[/\\]$/.test(local) ? sep : '')
}

/** Local transfer subprocesses must be confined even after preflight succeeds:
 * a remote directory's children are unknown, and the local tree can change. */
export async function confinedArgv(command: string, argv: string[], access: Access, signal: AbortSignal) {
  checkPolicy(command, access)
  if ((command !== 'upload' && command !== 'download') || access.mode === 'danger-full-access') return argv
  const aborted = Promise.withResolvers<never>()
  const cancel = () => aborted.reject(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const wrapped = await Promise.race([aborted.promise, Promise.resolve().then(() => access.confine?.(argv, signal))])
    if (!wrapped || wrapped.enforcement !== 'full' || !wrapped.argv[0] || wrapped.argv[0] === argv[0]) {
      throw new Error('无法取得完整的 DSH 进程沙箱，已拒绝传输')
    }
    return wrapped.argv
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
