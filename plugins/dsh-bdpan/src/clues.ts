import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { currentClueError, loadClueError, profileDirOf, type Category } from './clues-error.ts'
import { optionalService, sourceId } from './clues-shared.ts'

export interface Drive {
  account(signal?: AbortSignal): Promise<string>
  query(account: string, command: string, args: string[], options: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
}

type Row = Record<string, unknown>
type Locator = { account: string; fsid: string; path: string; directory: boolean }
type Context = { signal?: AbortSignal }
type Page = { limit?: number; cursor?: string; scope?: unknown }
const file = `${sourceId}.file`
const directory = `${sourceId}.directory`
const formats = ['text/plain', 'text/markdown']
const missing = '网盘资源已失效或发生变化，请重新定位。'
const denied = '请在设置中确认百度网盘授权及账号，再刷新线索。'
const invalid = '无法识别百度网盘线索或返回格式。'
const parseFailed = '文档解析失败，请确认权限或重新定位。'
// Baidu's document parsing quota (pages per day) and request throttling.
const quota = /40108|20012/
const noAccess = /20013|-33\b|-9\b/
// bdpan 3.9.0 is confined to its application directory and rejects every other
// path ("路径超出授权目录范围"). Clues show application-relative paths, so the
// directory is learned from the root listing and re-attached to each ls path.
const appDirectory = '/apps/bdpan'

// Every failure carries a fixed category; the Sidebar keeps a ClueError's own
// message and maps a Node code, but hides the text of any other throw.
function fail(message = invalid, code?: string, category: Category = 'failed'): never {
  const ClueError = currentClueError()
  if (ClueError) throw Object.assign(new ClueError(code === 'ENOENT' ? 'not-found' : code === 'EACCES' ? 'permission-denied' : category, message), { code })
  throw Object.assign(new Error(message), { code, category })
}

// The CLI's per-file reason is already scrubbed of credentials; drop links too.
function documentFailure(reason: unknown): never {
  const detail = typeof reason === 'string' ? reason.replace(/https?:\/\/\S+/gi, '[链接]').trim().slice(0, 160) : ''
  return fail(detail ? `文档解析失败：${detail}` : parseFailed, undefined, quota.test(detail) ? 'rate-limited' : noAccess.test(detail) ? 'permission-denied' : 'failed')
}

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function id(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value)
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) fail()
  return value
}

// The directory every root entry lives in, or undefined when the listing does
// not agree (empty page, missing names, mixed roots): then the default stands.
function directoryOf(items: unknown[]): string | undefined {
  let root: string | undefined
  for (const raw of items) {
    const data = fields(raw)
    const name = data.server_filename ?? data.filename ?? data.file_name ?? data.name
    const path = data.path ?? data.file_path ?? data.filepath
    if (typeof name !== 'string' || !name || typeof path !== 'string' || !path.endsWith(`/${name}`)) return undefined
    const dir = path.slice(0, path.length - name.length - 1)
    if (root !== undefined && root !== dir) return undefined
    root = dir
  }
  return root
}

// A CLI entry, with embedded file/locator objects flattened onto it.
function fields(raw: unknown): Row {
  const item = row(raw)
  return { ...item, ...row(item.file), ...row(item.locator) }
}

function relative(value: string, root: string) {
  return root && value.startsWith(`${root}/`) ? value.slice(root.length) : value
}

// Canonical application-relative paths are display / validation hints, never identity.
function pathOf(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096 || /[\\\x00-\x1f\x7f]/.test(value)
    || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(value)) fail()
  const path = value.replace(/^\//, '').replace(/\/$/, '')
  if (!path || path.split('/').some(p => !p || p === '.' || p === '..')) fail()
  return '/' + path
}

function normalizeLocator(raw: unknown): Locator {
  const { account, fsid, path, directory } = row(raw)
  if (typeof account !== 'string' || !/^[a-f0-9]{24}$/.test(account) || typeof directory !== 'boolean') fail()
  return { account, fsid: id(fsid), path: pathOf(path), directory }
}

function candidate(account: string, raw: unknown, parent?: string, root = appDirectory) {
  const item = row(raw)
  const data = fields(raw)
  const name = data.server_filename ?? data.filename ?? data.file_name ?? data.name
  const value = data.path ?? data.file_path ?? data.filepath
    ?? (typeof item.locator === 'string' && item.locator.startsWith('/') ? item.locator : undefined)
  const parentPath = data.parent_path ?? data.parentPath
  const path = typeof value === 'string'
    ? pathOf(relative(value, root))
    : parent !== undefined && typeof name === 'string' ? pathOf(`${parent}/${name}`)
    : typeof parentPath === 'string' && typeof name === 'string'
      ? pathOf([relative(parentPath, root).replace(/^\/+|\/+$/g, ''), name].filter(Boolean).join('/'))
      : fail()
  const title = path.slice(path.lastIndexOf('/') + 1)
  if (parent !== undefined && path !== `${parent}/${title}`) fail()
  const flag = data.isdir ?? data.is_dir ?? data.isDir
  const isDir = flag === 1 || flag === true || flag === '1' || data.type === 'directory' || data.type === 'folder'
  const locator = normalizeLocator({ account, path, fsid: data.fsid ?? data.fs_id ?? data.fsId ?? data.to_fs_id, directory: isDir })
  const size = typeof data.size === 'string' && /^\d+$/.test(data.size) ? Number(data.size) : data.size
  const info = typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 ? { path, sizeBytes: size } : { path }
  return { sourceId, typeId: isDir ? directory : file, title: isDir ? `${title}/` : title, locator, info,
    subtitle: `bdpan:${path}${isDir ? '/' : ''}`.slice(0, 500) }
}

function rows(data: unknown): unknown[] {
  const r = row(data)
  const items = Array.isArray(data) ? data : r.list ?? r.files ?? r.items ?? r.results ?? r.hits ?? r.snippets
  if (!Array.isArray(items)) fail()
  return items
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function body(text: string, path: string, offset = 0, partial = false) {
  const bytes = Buffer.from(text)
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length || (bytes[offset] & 0xc0) === 0x80) fail()
  let end = Math.min(offset + 64 * 1024, bytes.length)
  while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--
  const page = bytes.toString('utf8', offset, end)
  return { format: /\.md$/i.test(path) ? 'text/markdown' : 'text/plain', fetchedAt: new Date().toISOString(),
    revision: hash(text), text: page, data: page, freshness: 'live',
    ...(end < bytes.length ? { limited: true, nextOffset: end } : partial ? { limited: true } : {}) }
}

// A request has one account, one deadline and no shared content cache. Drive also
// checks the expected account at the CLI boundary, including every task poll.
function request(drive: Drive, account: string, signal: AbortSignal) {
  let directory = appDirectory

  async function query(command: string, args: string[], options: Row = {}) {
    signal.throwIfAborted()
    const raw = await drive.query(account, command, args, options, signal).catch(() => {
      signal.throwIfAborted()
      fail('网盘读取失败，请检查登录、权限和资源状态。')
    })
    signal.throwIfAborted()
    return row(raw).data ?? raw
  }

  async function page(input: Page, mode: 'ls' | 'search' | 'search-content', target: string) {
    const limit = Math.min(input.limit ?? 30, mode === 'ls' ? 1000 : 50)
    if (!Number.isInteger(limit) || limit < 1) fail()
    const key = hash(JSON.stringify([account, mode, target, limit]))
    const cursor = input.cursor
    const index = cursor === undefined ? 0 : Number(cursor.split(':')[1])
    if (!Number.isSafeInteger(index) || index < 0 || index > 1e8 || (cursor !== undefined && cursor !== `${key}:${index}`)) fail()
    const data = mode === 'ls'
      ? await query(mode, target ? [directory + target] : [], { start: index, limit })
      : await query(mode, [target], { 'page-size': limit, ...(mode === 'search' ? { page: index + 1 } : {}) })
    const raw = rows(data)
    if (mode === 'ls' && !target) directory = directoryOf(raw) ?? directory
    // bdpan 3.9.0 answers an empty directory with the directory's own entry
    // instead of an empty list; that is never a child.
    const self = mode === 'ls' && target ? directory + target : undefined
    const entries = raw.filter(item => self === undefined || fields(item).path !== self)
    const seen = new Set<string>()
    const items = entries.map(item => candidate(account, item, mode === 'ls' ? target : undefined, directory))
      .filter(({ locator }) => !seen.has(locator.fsid) && seen.add(locator.fsid))
    // Content search returns fragments, not a pageable set. Never persist excerpts in titles.
    if (mode === 'search-content') return { items, limited: true }
    const meta = row(data)
    const more = meta.has_more ?? meta.hasMore ?? meta.hasmore
    const count = entries.length
    const next = index + (mode === 'ls' ? count : 1)
    const hasMore = more === undefined ? count >= limit : more === 1 || more === true || more === '1'
    return { items, ...(hasMore && count ? { nextCursor: `${key}:${next}` } : {}) }
  }

  // ls accepts paths, not IDs. Never trust an old path to identify a directory
  // or metadata-only file; re-find it in its parent and check the exact fsid.
  async function locate(path: string, expected?: Locator) {
    const parent = path.slice(0, path.lastIndexOf('/'))
    let cursor: string | undefined
    do {
      const result = await page({ limit: 1000, cursor }, 'ls', parent)
      const hit = result.items.find(item => item.locator.path === path)
      if (hit) {
        if (expected && (hit.locator.fsid !== expected.fsid || hit.locator.directory !== expected.directory)) break
        return hit
      }
      cursor = 'nextCursor' in result ? result.nextCursor : undefined
    } while (cursor)
    fail(missing, 'ENOENT')
  }

  async function document(ref: Locator, offset?: number) {
    let data = await query('get-content', [ref.fsid])
    let task: string | undefined
    for (let attempt = 0; ; attempt++) {
      const envelope = row(data)
      // bdpan 3.9.0 wraps its JSON: get-content → { code, data: [file], error }
      // and get-content-result → { code, data: { task_id, status, files: [file] }, error }.
      // Older shapes put the task id, status or file list on the envelope itself.
      const inner = row(envelope.data)
      const list = [data, envelope.files, envelope.results, envelope.items, envelope.list,
        envelope.data, inner.files, inner.results, inner.items, inner.list].find(Array.isArray)
      const result = list ? row(list[0]) : { ...inner, ...row(envelope.result ?? data) }
      const returned = result.fsid ?? result.fs_id ?? result.fsId ?? inner.fsid ?? envelope.fsid ?? envelope.fs_id
      if (returned !== undefined && id(returned) !== ref.fsid) fail(missing, 'ENOENT')
      const status = result.status ?? inner.status ?? envelope.status
      if (status === 'failed' || result.error || result.success === false) documentFailure(result.error ?? inner.error ?? envelope.error)
      const text = result.content ?? result.text ?? inner.content ?? envelope.content
      if (status !== 'running' && typeof text === 'string' && (text || !result.url && !inner.url && !envelope.url && !result.taskid && !envelope.taskid)) {
        return body(text, ref.path, offset, status === 'partial' || envelope.status === 'partial' || result.truncated === true)
      }
      // Long documents may yield a temporary signed URL. Do not follow or disclose it.
      if (result.url || inner.url || envelope.url) fail('正文过长，线索不会自动下载。', undefined, 'unsupported')
      const value = result.taskid ?? result.task_id ?? inner.taskid ?? inner.task_id ?? envelope.taskid ?? envelope.task_id ?? task
      const token = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
      if (typeof token !== 'string' || !/^[\w][\w.:-]{0,255}$/.test(token) || task && task !== token) fail()
      if (attempt >= 10) fail('文档仍在解析，请稍后刷新。', undefined, 'timeout')
      task = token
      if (attempt) await delay(Math.min(attempt * 500, 3000), undefined, { signal })
      data = await query('get-content-result', [task])
    }
  }

  return { page, locate, document }
}

function source(drive: Drive, lifetime: AbortSignal) {
  async function run<T>(ctx: Context, expected: string | undefined, action: (api: ReturnType<typeof request>) => Promise<T>) {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(45_000), ...(ctx.signal ? [ctx.signal] : [])])
    signal.throwIfAborted()
    const account = await drive.account(signal).catch(() => { signal.throwIfAborted(); fail(denied, 'EACCES') })
    signal.throwIfAborted()
    if (!/^[a-f0-9]{24}$/.test(account) || expected !== undefined && account !== expected) fail(denied, 'EACCES')
    const result = await action(request(drive, account, signal))
    signal.throwIfAborted()
    return result
  }

  return {
    descriptor: { sourceId, pluginId: 'dsh-bdpan', name: '百度网盘', order: 50, transport: 'cli', types: [file, directory],
      capabilities: { resolve: true, list: true, search: true, read: true, edit: false, portable: false } },
    types: [file, directory].map(typeId => ({ typeId, sourceId, formats: typeId === file ? formats : ['text/plain'],
      capabilities: { read: true, edit: false, concurrency: 'none' } })),
    operations: {
      normalizeLocator,
      locatorKey(raw: unknown) {
        const ref = normalizeLocator(raw)
        return `${ref.account}:${ref.fsid}`
      },
      async resolve(input: { text?: string; locator?: unknown; explicit?: boolean }, ctx: Context) {
        if (input.locator !== undefined && input.explicit) {
          const ref = normalizeLocator(input.locator)
          return run(ctx, ref.account, api => api.locate(ref.path, ref))
        }
        if (!input.text?.startsWith('bdpan:/')) return undefined
        const path = pathOf(input.text.slice(6))
        return run(ctx, undefined, api => api.locate(path))
      },
      async list(input: Page, ctx: Context) {
        const scope = row(input.scope)
        const ref = scope.locator === undefined ? undefined : normalizeLocator(scope.locator)
        if (ref && !ref.directory) fail()
        const path = ref?.path ?? (!scope.path || scope.path === '/' ? '' : pathOf(scope.path))
        return run(ctx, ref?.account, async api => {
          if (ref) await api.locate(path, ref)
          return api.page(input, 'ls', path)
        })
      },
      async search(input: Page & { query: string }, ctx: Context) {
        const q = input.query.trim()
        // Better Sidebar 0.35 routes custom schemes to search (not resolve).
        if (q.startsWith('bdpan:/')) {
          const path = q === 'bdpan:/' ? '' : pathOf(q.slice(6))
          if (q.endsWith('/')) return run(ctx, undefined, api => api.page(input, 'ls', path))
          return run(ctx, undefined, async api => ({ items: [await api.locate(path)] }))
        }
        const content = q.startsWith('bdpan:content:')
        const keyword = content ? q.slice('bdpan:content:'.length).trim() : q
        if (!keyword || /[\\/\x00-\x1f\x7f]|^(-|bdpan:|\w+:\/\/)/i.test(keyword)) return { items: [] }
        return run(ctx, undefined, api => api.page(input, content ? 'search-content' : 'search', keyword))
      },
      async read(input: { locator: unknown; typeId: string; offset?: number }, ctx: Context) {
        const ref = normalizeLocator(input.locator)
        if (input.typeId !== (ref.directory ? directory : file)) fail()
        return run(ctx, ref.account, async api => {
          if (!ref.directory && /\.(txt|md|docx?|pdf|pptx?|xlsx?)$/i.test(ref.path)) return api.document(ref, input.offset)
          const { info } = await api.locate(ref.path, ref)
          if (!ref.directory) {
            const size = info.sizeBytes === undefined ? '' : `\n${info.sizeBytes} B`
            return body(`bdpan:${ref.path}${size}\nfsid: ${ref.fsid}\n仅显示元信息，不自动下载。`, '', input.offset)
          }
          const listing = await api.page({ limit: 100 }, 'ls', ref.path)
          await api.locate(ref.path, ref)
          const lines = listing.items.map(({ locator }) => `bdpan:${locator.path}${locator.directory ? '/' : ''}`)
          const limited = 'nextCursor' in listing && !!listing.nextCursor
          return body([`在线索中搜索 bdpan:${ref.path}/ 可浏览${limited ? '全部' : ''}目录项。`, ...lines].join('\n'), '', input.offset, limited)
        })
      },
    },
  }
}

export function mountClues(ctx: any, drive: Drive): Promise<void> {
  const ready = loadClueError(profileDirOf(ctx))
  optionalService(ctx, 'betterSidebarClues', service => {
    if (typeof service?.registerSource !== 'function') return
    const lifetime = new AbortController()
    const dispose = service.registerSource(source(drive, lifetime.signal))
    return () => { lifetime.abort(); dispose?.() }
  })
  return ready
}
