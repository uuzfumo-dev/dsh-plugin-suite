/**
 * Persistent 0600 storage for multi-account Gmail OAuth tokens and plugin settings.
 * Default location: ~/.dsh/plugins-data/dsh-gmail/accounts.json
 */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { GmailAccountSummary, GmailScopeMode } from '../shared/types.ts'

export interface StoredGmailAccount {
  email: string
  displayName?: string
  accessToken: string
  refreshToken: string
  tokenType: string
  expiresAt: number
  scopes: string[]
  scopeMode: GmailScopeMode
  status: 'connected' | 'expired' | 'error'
  addedAt: number
  lastUsedAt?: number
  lastError?: string
}

export interface StoredGmailData {
  version: 1
  oauth: {
    clientId: string
    clientSecret: string
    redirectPort?: number
  }
  settings: {
    proxyUrl: string
    scopeMode: GmailScopeMode
    defaultMaxBodyChars: number
  }
  defaultAccount: string | null
  accounts: Record<string, StoredGmailAccount>
}

export const DEFAULT_MAX_BODY_CHARS = 16_000

export function defaultDataDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, '.dsh', 'plugins-data', 'dsh-gmail')
}

function emptyData(): StoredGmailData {
  return {
    version: 1,
    oauth: {
      clientId: '',
      clientSecret: '',
    },
    settings: {
      proxyUrl: '',
      scopeMode: 'full',
      defaultMaxBodyChars: DEFAULT_MAX_BODY_CHARS,
    },
    defaultAccount: null,
    accounts: {},
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function maskClientId(clientId: string): string {
  const trimmed = clientId.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 16) return `${trimmed.slice(0, 4)}…`
  return `${trimmed.slice(0, 10)}…${trimmed.slice(-12)}`
}

export function toAccountSummary(account: StoredGmailAccount, defaultAccount: string | null): GmailAccountSummary {
  return {
    email: account.email,
    displayName: account.displayName,
    isDefault: defaultAccount === account.email,
    scopeMode: account.scopeMode,
    scopes: [...account.scopes],
    status: account.status,
    expiresAt: account.expiresAt,
    addedAt: account.addedAt,
    lastUsedAt: account.lastUsedAt,
    lastError: account.lastError,
  }
}

export class GmailStore {
  readonly dataDir: string
  readonly filePath: string
  readonly attachmentsDir: string
  private cache: StoredGmailData | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(dataDir: string = defaultDataDir()) {
    this.dataDir = dataDir
    this.filePath = path.join(dataDir, 'accounts.json')
    this.attachmentsDir = path.join(dataDir, 'attachments')
  }

  private async ensureDirs(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 })
    await fs.chmod(this.dataDir, 0o700).catch(() => {})
    await fs.mkdir(this.attachmentsDir, { recursive: true, mode: 0o700 })
    await fs.chmod(this.attachmentsDir, 0o700).catch(() => {})
  }

  async load(): Promise<StoredGmailData> {
    if (this.cache) return this.cache
    try {
      const raw = await fs.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<StoredGmailData>
      const base = emptyData()
      const accounts: Record<string, StoredGmailAccount> = {}
      if (parsed.accounts && typeof parsed.accounts === 'object') {
        for (const [k, v] of Object.entries(parsed.accounts)) {
          if (v && typeof v === 'object' && typeof v.email === 'string') {
            const key = normalizeEmail(v.email || k)
            accounts[key] = {
              email: key,
              displayName: typeof v.displayName === 'string' ? v.displayName : undefined,
              accessToken: typeof v.accessToken === 'string' ? v.accessToken : '',
              refreshToken: typeof v.refreshToken === 'string' ? v.refreshToken : '',
              tokenType: typeof v.tokenType === 'string' ? v.tokenType : 'Bearer',
              expiresAt: typeof v.expiresAt === 'number' ? v.expiresAt : 0,
              scopes: Array.isArray(v.scopes) ? v.scopes.filter((s): s is string => typeof s === 'string') : [],
              scopeMode: v.scopeMode === 'modify' ? 'modify' : 'full',
              status: v.status === 'expired' || v.status === 'error' ? v.status : 'connected',
              addedAt: typeof v.addedAt === 'number' ? v.addedAt : Date.now(),
              lastUsedAt: typeof v.lastUsedAt === 'number' ? v.lastUsedAt : undefined,
              lastError: typeof v.lastError === 'string' ? v.lastError : undefined,
            }
          }
        }
      }
      const defaultAccount = typeof parsed.defaultAccount === 'string' && accounts[normalizeEmail(parsed.defaultAccount)]
        ? normalizeEmail(parsed.defaultAccount)
        : Object.keys(accounts)[0] ?? null

      this.cache = {
        version: 1,
        oauth: {
          clientId: typeof parsed.oauth?.clientId === 'string' ? parsed.oauth.clientId : base.oauth.clientId,
          clientSecret: typeof parsed.oauth?.clientSecret === 'string' ? parsed.oauth.clientSecret : base.oauth.clientSecret,
          redirectPort: typeof parsed.oauth?.redirectPort === 'number' ? parsed.oauth.redirectPort : undefined,
        },
        settings: {
          proxyUrl: typeof parsed.settings?.proxyUrl === 'string' ? parsed.settings.proxyUrl : base.settings.proxyUrl,
          scopeMode: parsed.settings?.scopeMode === 'modify' ? 'modify' : 'full',
          defaultMaxBodyChars: typeof parsed.settings?.defaultMaxBodyChars === 'number' && parsed.settings.defaultMaxBodyChars >= 1000
            ? Math.min(200_000, Math.floor(parsed.settings.defaultMaxBodyChars))
            : DEFAULT_MAX_BODY_CHARS,
        },
        defaultAccount,
        accounts,
      }
      return this.cache
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.cache = emptyData()
        return this.cache
      }
      throw error
    }
  }

  private async persist(data: StoredGmailData): Promise<void> {
    const serialized = `${JSON.stringify(data, null, 2)}\n`
    this.writeChain = this.writeChain.then(async () => {
      await this.ensureDirs()
      const tmpPath = `${this.filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`
      await fs.writeFile(tmpPath, serialized, { mode: 0o600, encoding: 'utf8' })
      await fs.chmod(tmpPath, 0o600).catch(() => {})
      await fs.rename(tmpPath, this.filePath)
      await fs.chmod(this.filePath, 0o600).catch(() => {})
    })
    return this.writeChain
  }

  async update(mutator: (draft: StoredGmailData) => void | Promise<void>): Promise<StoredGmailData> {
    const data = await this.load()
    await mutator(data)
    // Ensure defaultAccount remains consistent.
    const emails = Object.keys(data.accounts)
    if (emails.length === 0) {
      data.defaultAccount = null
    } else if (!data.defaultAccount || !data.accounts[data.defaultAccount]) {
      data.defaultAccount = emails[0]
    }
    this.cache = data
    await this.persist(data)
    return data
  }

  async listAccounts(): Promise<GmailAccountSummary[]> {
    const data = await this.load()
    return Object.values(data.accounts)
      .sort((a, b) => {
        if (a.email === data.defaultAccount) return -1
        if (b.email === data.defaultAccount) return 1
        return a.addedAt - b.addedAt
      })
      .map(acc => toAccountSummary(acc, data.defaultAccount))
  }

  async resolveAccount(requested?: string): Promise<StoredGmailAccount> {
    const data = await this.load()
    const emails = Object.keys(data.accounts)
    if (emails.length === 0) {
      throw new Error('No Gmail account connected. Please open Settings → Gmail to connect an account.')
    }
    if (requested && requested.trim() !== '') {
      const key = normalizeEmail(requested)
      const exact = data.accounts[key]
      if (exact) return exact
      // Allow prefix match before @ if unambiguous
      const prefixMatches = Object.values(data.accounts).filter(acc => acc.email.startsWith(key))
      if (prefixMatches.length === 1) return prefixMatches[0]
      throw new Error(`Gmail account "${requested}" not found. Connected accounts: ${emails.join(', ')}`)
    }
    const fallback = data.defaultAccount ? data.accounts[data.defaultAccount] : data.accounts[emails[0]]
    if (!fallback) {
      throw new Error('Default Gmail account is unavailable. Please reconnect in Settings → Gmail.')
    }
    return fallback
  }

  async upsertAccount(account: StoredGmailAccount, setAsDefault = false): Promise<GmailAccountSummary> {
    const email = normalizeEmail(account.email)
    const normalized: StoredGmailAccount = { ...account, email }
    const data = await this.update(draft => {
      const existing = draft.accounts[email]
      draft.accounts[email] = {
        ...existing,
        ...normalized,
        refreshToken: normalized.refreshToken || existing?.refreshToken || '',
        addedAt: existing?.addedAt ?? normalized.addedAt,
      }
      if (setAsDefault || !draft.defaultAccount) {
        draft.defaultAccount = email
      }
    })
    return toAccountSummary(data.accounts[email], data.defaultAccount)
  }

  async setDefaultAccount(email: string): Promise<void> {
    const key = normalizeEmail(email)
    await this.update(draft => {
      if (!draft.accounts[key]) {
        throw new Error(`Gmail account "${email}" is not connected`)
      }
      draft.defaultAccount = key
    })
  }

  async removeAccount(email: string): Promise<boolean> {
    const key = normalizeEmail(email)
    let removed = false
    await this.update(draft => {
      if (draft.accounts[key]) {
        delete draft.accounts[key]
        removed = true
        if (draft.defaultAccount === key) {
          draft.defaultAccount = Object.keys(draft.accounts)[0] ?? null
        }
      }
    })
    return removed
  }

  async updateOAuthAndSettings(patch: {
    clientId?: string
    clientSecret?: string
    proxyUrl?: string
    scopeMode?: GmailScopeMode
    defaultMaxBodyChars?: number
  }): Promise<StoredGmailData> {
    return this.update(draft => {
      if (typeof patch.clientId === 'string') draft.oauth.clientId = patch.clientId.trim()
      if (typeof patch.clientSecret === 'string') draft.oauth.clientSecret = patch.clientSecret.trim()
      if (typeof patch.proxyUrl === 'string') draft.settings.proxyUrl = patch.proxyUrl.trim()
      if (patch.scopeMode === 'full' || patch.scopeMode === 'modify') {
        draft.settings.scopeMode = patch.scopeMode
      }
      if (typeof patch.defaultMaxBodyChars === 'number' && Number.isFinite(patch.defaultMaxBodyChars)) {
        draft.settings.defaultMaxBodyChars = Math.max(1000, Math.min(200_000, Math.floor(patch.defaultMaxBodyChars)))
      }
    })
  }

  async markAccountStatus(
    email: string,
    status: 'connected' | 'expired' | 'error',
    lastError?: string,
  ): Promise<void> {
    const key = normalizeEmail(email)
    await this.update(draft => {
      const acc = draft.accounts[key]
      if (!acc) return
      acc.status = status
      acc.lastError = lastError
    })
  }
}
