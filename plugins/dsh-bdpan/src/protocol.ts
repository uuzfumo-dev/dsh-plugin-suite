export type Scope = 'private' | 'system'
export interface State {
  context?: string // opaque, scoped to the loaded configuration and current identity
  path: string // 用户配置，空表示在 PATH 中查找
  scope: Scope
  binary?: string
  version?: string
  status: 'missing' | 'incompatible' | 'signedOut' | 'waiting' | 'expired' | 'network' | 'connected' | 'error'
  pending?: boolean // 领取遇网络错误也可继续检查
  account?: string // 已脱敏
  quota?: { used: number; total: number } // bytes
  url?: string // 仅 login 响应
  pwdRef?: string // 仅 secret 响应，5 分钟、单次使用
  message?: string
}
