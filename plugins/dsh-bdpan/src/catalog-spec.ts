// Reviewed independently of the CLI output: refreshing help must never grant new capabilities.
export const version = '3.9.0'

export interface Flag {
  kind: 'bool' | 'string' | 'int' | 'strings' | 'stringArray'
  short?: string
  min?: number
  max?: number
  values?: readonly (number | string)[]
}
export type Flags = Record<string, Flag>

const bool: Flag = { kind: 'bool' }
const str: Flag = { kind: 'string' }
const integer = (min: number, max = Number.MAX_SAFE_INTEGER): Flag => ({ kind: 'int', min, max })
const force: Flag = { kind: 'bool', short: 'f' }
const pwd: Flag = { kind: 'string', short: 'p' }
const dir: Flag = { kind: 'string', short: 'd' }
export const helpFlag: Flag = { kind: 'bool', short: 'h' }
export const versionFlag: Flag = { kind: 'bool', short: 'v' }

// Host-held metadata stays unset unless explicitly needed by the authorization flow.
export const globals: Record<string, Flag & { policy: string }> = {
  agentname: { ...str, policy: 'Host，默认不传' },
  'anonymous-id': { ...str, policy: 'Host，不传' },
  'auth-confirmed': { ...bool, policy: '仅用户在设置页明确同意后由 Host 传入' },
  'auth-flow': { ...str, policy: 'Host 授权流程' },
  'config-path': { ...str, policy: 'Host，绑定当前授权范围' },
  json: { ...bool, policy: 'Host，按命令选择输出格式' },
  'no-check-update': { ...bool, policy: 'Host，关闭自动检查' },
  'session-id': { ...str, policy: 'Host，不传' },
  'session-input': { ...str, policy: 'Host，不传' },
  'skill-name': { ...str, policy: 'Host，仅授权流程使用兼容声明' },
  'skill-version': { ...str, policy: 'Host，仅授权流程使用兼容声明' },
  traceid: { ...str, policy: 'Host，不传' },
  uid: { ...str, policy: 'Host，不传' },
}

export interface Entry {
  signature: string
  risk: string | null
  flags: Flags
  inherited: Flags
  text: boolean
}

function entry(signature: string, risk: string | null, flags: Flags = {}, inherited: Flags = {}, text = false): Entry {
  return { signature, risk, flags, inherited, text }
}

const completion = entry('', null, { 'no-descriptions': bool }, {}, true)
export const catalog: Record<string, Entry> = {
  aippt: entry('<主题> [标题] [页数] [style] [scene] [color]', '将主题与参数发给 AI 服务生成 PPT 大纲，可能消耗权益', { channel: str }),
  completion: entry('', null, {}, {}, true),
  'completion bash': completion,
  'completion fish': completion,
  'completion powershell': completion,
  'completion zsh': completion,
  cp: entry('<source> <dest-dir>', '复制到网盘目标目录'),
  download: entry('<remote> <local>', '写入本地文件或目录，可能覆盖已有文件', { pwd, 'transfer-dir': { ...str, short: 't' } }),
  'get-content': entry('<fsid> [fsid...]', null, { 'page-start': integer(1), 'page-end': integer(1) }),
  'get-content-result': entry('<taskid>', null),
  help: entry('[command]', null, {}, {}, true),
  install: entry('[version]', '安装 CLI 到本机版本目录', { force }),
  login: entry('', '只能由用户在设置页阅读安全须知并授权'),
  logout: entry('', '清除当前配置的登录信息，共用系统配置时也会影响其他使用者'),
  ls: entry('[path]', null, { desc: bool, folder: bool, limit: integer(1), order: { ...str, values: ['name', 'time', 'size'] }, start: integer(0) }),
  mkdir: entry('<path>', '在网盘创建目录'),
  mv: entry('<source> <dest-dir>', '移动网盘文件或目录，原路径将失效'),
  quota: entry('', null),
  rename: entry('<path> <new-name>', '重命名网盘文件或目录，原路径将失效'),
  rm: entry('<path> [path...]', '删除网盘文件或整个目录（含子项）', { force }),
  search: entry('<query>', null, { category: integer(1, 7), 'dir-only': bool, 'no-dir': bool, page: integer(1), 'page-size': integer(1, 50) }),
  'search-content': entry('<query>', null, { dir: str, 'dir-fsid': str, 'file-types': { kind: 'strings' }, 'page-size': integer(1, 50) }),
  share: entry('<path> [path...]', '创建对外分享链接，可能产生付费接口费用', { period: { kind: 'int', short: 'd', values: [0, 1, 7, 30] } }),
  transfer: entry('<分享链接>', '将分享内容转存到网盘', { dir, pwd }),
  'transfer list': entry('<分享链接>', null, { page: integer(1), 'page-size': integer(1, 100), 'source-dir': str }, { pwd }),
  'transfer select': entry('<分享链接>', '将选中的分享文件或目录转存到网盘', { dir, fsid: { kind: 'stringArray' } }, { pwd }),
  update: entry('', '检查并更新本机 CLI', { force }),
  'update apply': entry('', '应用已下载的 CLI 更新', {}, { force }),
  'update check': entry('', null, {}, { force }),
  'update list': entry('', null, {}, { force }),
  'update rollback': entry('', '将本机 CLI 回滚到上一版本', {}, { force }),
  upload: entry('<local> <remote>', '将本地文件或整个目录上传至网盘', { overwrite: bool }),
  version: entry('', null, { check: bool }),
  vip: entry('', null),
  whoami: entry('', null),
}
