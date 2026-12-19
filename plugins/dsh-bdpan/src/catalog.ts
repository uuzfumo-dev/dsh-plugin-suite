import snapshot from './help.json' with { type: 'json' }
import { catalog, globals, version, type Flag } from './catalog-spec.ts'

export const commands: string[] = Object.keys(catalog)
const pages: Record<string, string> = snapshot.pages

function lookup(command: string) {
  if (typeof command !== 'string' || !Object.hasOwn(catalog, command)) {
    throw new Error('未知命令，使用 bdpan_help 查看已审查的命令路径。')
  }
  return catalog[command]
}

export function rawHelp(command: string): string {
  if (command !== '') lookup(command)
  return pages[command]
}

const link = 'https://pan.baidu.com/s/1Example'
const examples: Record<string, [string[], Record<string, unknown>?]> = {
  aippt: [['城市花园', '春天', '1-10', '默认', '工作汇报', '绿色'], { channel: 'unknown' }],
  cp: [['notes.md', 'archive']], download: [['notes.md', './notes.md']],
  'get-content': [['12345678901234567'], { 'page-start': 1, 'page-end': 3 }],
  'get-content-result': [['TASK_ID']], help: [['transfer', 'select']], install: [[version]],
  ls: [['/'], { order: 'time', desc: true, limit: 20 }], mkdir: [['archive']],
  mv: [['notes.md', 'archive']], rename: [['notes.md', 'draft.md']], rm: [['obsolete.md']],
  search: [['会议'], { category: 4, 'page-size': 10 }],
  'search-content': [['预算'], { 'file-types': ['pdf', 'docx'] }],
  share: [['notes.md'], { period: 1 }], transfer: [[link], { dir: 'archive' }],
  'transfer list': [[link], { page: 1 }], 'transfer select': [[link], { fsid: ['123', '456'] }],
  upload: [['./notes.md', 'notes.md']],
}

const guide = `bdpan ${version} · 调用 bdpan_help({"command":"transfer select"}) 查看详情。
bdpan 的 command 为完整命令路径，args 为有序字符串数组；options 用长选项名（无 --），布尔值和整数按类型传入。fsid 保持十进制字符串；fsid、file-types 选项可用字符串数组或逗号分隔。
不要拼接 Shell 或将选项混入 args。全局参数和帮助开关由 Host 管理，不接受 Agent 设置。登录仅由用户在设置页完成；写入、分享、注销和程序变更等须用户确认（会话为完全权限模式时直接放行），force 不能跳过插件确认。补全脚本仅生成，不执行。`

const pwdGuide = '含提取码的分享：请用户在设置页创建临时引用，并传入工具顶级 pwdRef；不要传 pwd、-p 或带提取码的链接。仅使用不带跟踪参数的 HTTPS 百度网盘分享链接。'

export function help(command = ''): string {
  const body = rawHelp(command).trimEnd()
  if (!command) {
    const policies = Object.entries(globals).map(([name, flag]) => `--${name}：${flag.policy}`)
    return [guide, pwdGuide, '示例：bdpan({"command":"ls","args":["/"],"options":{"limit":20}})',
      `下级命令：${commands.filter(name => name.includes(' ')).join('、')}`,
      `全局策略：--help/-h、--version/-v 由 Host 负责；${policies.join('；')}。`, body].join('\n\n')
  }
  const { risk, flags, inherited } = lookup(command)
  const [args, options] = examples[command] ?? [[]]
  const notes = [guide, `示例：bdpan(${JSON.stringify({ command, args, options })})`]
  if (risk) notes.push(`影响：${risk}。`)
  if (flags.pwd || inherited.pwd) notes.push(pwdGuide)
  if (command === 'get-content') notes.push('注意：3.9.0 对 Excel 分页的正文和选项说明矛盾，尚未验证，请勿依赖。')
  if (command === 'login') notes.push('Agent 调用仅引导至设置，旧授权参数已停用；切勿要求用户粘贴凭据。')
  notes.push(`原始 CLI 帮助（示例不是插件调用语法）：\n${body}`)
  return notes.join('\n\n')
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

function argument(value: unknown, empty = false): asserts value is string {
  check(typeof value === 'string' && (empty && value === '' || value.trim().length > 0)
    && !/^\s*-|[\u0000-\u001f\u007f-\u009f]/u.test(value), '需要非空字符串，不能以 - 开头或含控制字符。')
}

function fsid(value: string) {
  check(/^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n, 'fsid 必须是正十进制 ID 字符串。')
}

function remote(path: string, allowRoot = false) {
  const parts = path.split('/')
  check(!/^(?:[a-z][\w+.-]*:\/|\/\/)/i.test(path) && !path.includes('\\') && !parts.includes('..'),
    '请指定网盘路径，不能使用 URL、反斜杠或 .. 分量。')
  check(allowRoot || parts.some(part => part && part !== '.'), '该命令不能以网盘根目录为对象。')
}

function shareLink(value: string) {
  // A narrow grammar also excludes embedded credentials, encoded query names and redirects.
  check(/^https:\/\/(?:pan|yun)\.baidu\.com\/(?:s\/[A-Za-z0-9_-]+\/?|share\/init\?surl=[A-Za-z0-9_-]+|share\/link\?(?:shareid=\d+&uk=\d+|uk=\d+&shareid=\d+))$/.test(value),
    '仅接受 HTTPS 百度网盘分享链接（/s/、/share/init 或 /share/link）。移除提取码和跟踪参数，使用 pwdRef。')
}

function option(name: string, flag: Flag, value: unknown): string[] {
  const key = `--${name}`
  if (flag.values) check(flag.values.some(v => v === value), `${key} 仅支持 ${flag.values.join('、')}。`)
  switch (flag.kind) {
    case 'bool':
      check(typeof value === 'boolean', `${key} 必须是布尔值。`)
      return value ? [key] : []
    case 'int':
      check(typeof value === 'number' && Number.isSafeInteger(value) && value >= (flag.min ?? 0)
        && value <= (flag.max ?? Number.MAX_SAFE_INTEGER), `${key} 必须是允许范围内的整数。`)
      return [key, String(value)]
    case 'strings':
    case 'stringArray': {
      const items: string[] = []
      for (const item of Array.isArray(value) ? value : [value]) {
        argument(item)
        for (const part of item.split(',')) {
          const token = part.trim()
          if (name === 'fsid') fsid(token)
          else check(/^[a-zA-Z0-9]+$/.test(token), 'file-types 需要不含点号的文件后缀。')
          items.push(token)
        }
      }
      check(items.length, `${key} 不能为空。`)
      return flag.kind === 'strings' ? [key, items.join(',')] : items.flatMap(item => [key, item])
    }
    case 'string':
      argument(value, name === 'source-dir')
      if (name === 'pwd') check(/^[a-zA-Z0-9]{4}$/.test(value), '提取码应为 4 位字母或数字。')
      if (name === 'dir-fsid') fsid(value)
      if (['dir', 'source-dir', 'transfer-dir'].includes(name)) remote(value, true)
      return [key, value]
  }
}

const pptChoices = [
  ['1-10', '11-20', '21-30', '31-40', '40+'],
  ['默认', '创意趣味', '年终总结', '卡通手绘', '扁平简约', '文艺清新', '中国风', '企业商务', '未来科技', '文化艺术'],
  ['默认', '晚会表彰', '传统节日', '婚姻爱情', '生日祝福', '医学科普', '建筑报告', '工作总结', '年终总结', '工作汇报'],
  ['默认', '绿色', '蓝色', '紫色', '橙色', '黄色', '红色', '黑色', '白色'],
]

/** Build argv only. The Host resolves pwdRef, enforces permissions and obtains consent. */
export function prepare(command: string, args: string[], options: Record<string, unknown>): {
  argv: string[]; risk: string | null; text: boolean
} {
  const spec = lookup(command)
  check(Array.isArray(args), 'args 必须是字符串数组。')
  check(options && typeof options === 'object' && !Array.isArray(options)
    && [null, Object.prototype].includes(Object.getPrototypeOf(options)), 'options 必须是选项对象。')
  const slots = spec.signature.split(' ').filter(Boolean)
  const min = slots.filter(slot => slot.startsWith('<')).length
  const max = command === 'help' ? 2 : command === 'get-content' ? 5 : spec.signature.includes('...') ? Infinity : slots.length
  check(args.length >= min && args.length <= max, `位置参数数量不符：${command} ${spec.signature}${command === 'get-content' ? '（最多 5 个）' : ''}`)
  for (const value of args) argument(value)
  const flags = { ...spec.flags, ...spec.inherited }
  const argv = [...command.split(' '), ...args]
  for (const [name, value] of Object.entries(options)) {
    check(Object.hasOwn(flags, name), '该命令不接受此选项。请用 bdpan_help 查看局部参数；全局及旧授权参数未开放。')
    argv.push(...option(name, flags[name], value))
  }

  let risk = spec.risk
  switch (command) {
    case 'help':
      if (args.length) {
        check(args.every(part => !part.includes(' ')), '请按层级拆分帮助命令路径。')
        lookup(args.join(' '))
      }
      break
    case 'ls': if (args.length) remote(args[0], true); break
    case 'search': check(!options['dir-only'] || !options['no-dir'], 'dir-only 和 no-dir 互斥。'); break
    case 'search-content': check(!options.dir || !options['dir-fsid'], 'dir 和 dir-fsid 互斥。'); break
    case 'get-content': {
      args.forEach(fsid)
      const start = options['page-start'], end = options['page-end']
      if (start || end) check(args.length === 1, '指定页码仅支持单个文件。')
      if (typeof start === 'number' && typeof end === 'number') check(start <= end, '结束页不能早于起始页。')
      break
    }
    case 'cp': case 'mv': remote(args[0]); remote(args[1], true); break
    case 'rename':
      remote(args[0]); remote(args[1])
      check(!args[1].includes('/'), '新名称不能包含路径分隔符。')
      break
    case 'mkdir': case 'rm': case 'share':
      for (const path of args) remote(path)
      if (command === 'share' && options.period === 0) risk += '（永久有效）'
      break
    case 'upload':
      remote(args[1])
      if (options.overwrite) risk = '上传并覆盖网盘同名文件，原内容可能丢失'
      break
    case 'download':
      if (/^https?:/i.test(args[0])) {
        shareLink(args[0])
        risk += '，且会将分享内容转存至网盘'
      } else {
        remote(args[0], true)
        check(!options.pwd && !options['transfer-dir'], '只有下载分享链接时可使用 pwdRef 或 transfer-dir。')
      }
      break
    case 'transfer': case 'transfer list': case 'transfer select':
      shareLink(args[0])
      if (command === 'transfer select') check(Object.hasOwn(options, 'fsid'), 'transfer select 必须指定 fsid。')
      break
    case 'aippt':
      args.slice(2).forEach((value, i) => check(pptChoices[i].includes(value), `不支持的 ${slots[i + 2]}，请查看 bdpan_help。`))
      break
    case 'install':
      if (args.length) check(/^v?\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(args[0]), '需要明确的版本号，例如 3.9.0。')
      break
  }
  return { argv, risk, text: spec.text }
}
