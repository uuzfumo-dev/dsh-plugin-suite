import { randomUUID } from 'node:crypto'
import type { RunResult } from './runner'

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
}

export function payload(result: RunResult) {
  const body = record(result.data)
  return { ...body, ...record(body.data) }
}

const sensitive = /token|cookie|password|secret|^(?:pwd|user_code|device_code|auth_code|authorization|auth_url|authorization_url|verification_url|pending_login|pending_authorization)$/i

function scrubString(text: string, pwd?: string) {
  return (pwd ? text.replaceAll(pwd, '[redacted]') : text)
    .replace(/https:\/\/(?:pan\.baidu\.com\/xpan\/oauth|openapi\.baidu\.com\/oauth|passport\.baidu\.com\/)[^\s"']*/gi, '[authorization]')
    .replace(/((?:access_token|refresh_token|authorization|cookie|pwd|password|提取码)\s*[=:：]\s*)(?:Bearer\s+)?[^\s&"']+/gi, '$1[redacted]')
}

export function sanitized(result: RunResult, pwd?: string): RunResult {
  return JSON.parse(JSON.stringify(result, (key, value) => {
    if (sensitive.test(key)) return undefined
    if (typeof value === 'string') return scrubString(value, pwd)
    return value
  }))
}

// Opaque, single-use handles. No tokens, codes or large result files on disk.
type Item<T> = { value: T; deadline: number }
class Handles<T> {
  private items = new Map<string, Item<T>>()
  constructor(private limit: number) {}
  clear() { this.items.clear() }
  prune() {
    for (const [key, item] of this.items) if (item.deadline <= Date.now()) this.items.delete(key)
  }
  issue(value: T, deadline = Date.now() + 300_000) {
    this.prune()
    if (this.items.size >= this.limit) this.items.delete(this.items.keys().next().value!)
    const key = randomUUID()
    this.items.set(key, { value, deadline })
    return key
  }
  take(key: string, validate?: (value: T) => void) {
    const item = this.items.get(key)
    if (!item || item.deadline <= Date.now()) {
      this.items.delete(key)
      throw new Error('临时引用已过期或无效 / Expired or invalid reference')
    }
    validate?.(item.value)
    this.items.delete(key)
    return item
  }
}

type Page = { owner: string; rest: string; format: 'json' | 'text'; status: RunResult['status']; exitCode: number | null; taskId?: string }
const pageSize = 12000

export class Transient {
  readonly passwords = new Handles<string>(20)
  private readonly pages = new Handles<Page>(6)
  clear() { this.pages.clear(); this.passwords.clear() }
  prune() { this.pages.prune(); this.passwords.prune() }
  start(result: RunResult, owner: string) {
    const { status, data, exitCode, errors, taskId } = result
    const format = typeof data === 'string' && !errors.length ? 'text' : 'json'
    const rest = format === 'text' ? data as string : JSON.stringify({data, errors})
    if (rest.length <= pageSize) return result
    const page: Page = { owner, rest, format, status, exitCode }
    if (taskId !== undefined) page.taskId = taskId
    return this.slice(page)
  }
  next(cursor: string, owner: string) {
    const { value, deadline } = this.pages.take(cursor, page => {
      if (owner !== page.owner) throw new Error('会话或账号不匹配 / Session or account mismatch')
    })
    return this.slice(value, deadline)
  }
  private slice(page: Page, deadline?: number) {
    const { owner, rest, ...meta } = page
    const end = /[\uD800-\uDBFF]/.test(rest.charAt(pageSize - 1)) ? pageSize - 1 : pageSize
    const cursor = rest.length > end ? this.pages.issue({ ...page, rest: rest.slice(end) }, deadline) : undefined
    return { ...meta, chunk: rest.slice(0, end), ...(cursor ? { cursor } : {}) }
  }
}
