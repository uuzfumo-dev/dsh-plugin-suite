/**
 * Google OAuth 2.0 (PKCE) authentication, loopback/webserver callback handling,
 * manual code paste fallback, and single-flight per-account token refresh.
 */
import * as crypto from 'node:crypto'
import * as http from 'node:http'
import type { GmailAccountSummary, GmailScopeMode, GmailSettingsState } from '../shared/types.ts'
import { detectEnvProxy, normalizeProxyUrl, ProxyFetchClient } from './proxy.ts'
import { GmailStore, maskClientId, normalizeEmail, type StoredGmailAccount } from './store.ts'

export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
export const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'
export const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo'
export const GMAIL_PROFILE_ENDPOINT = 'https://gmail.googleapis.com/gmail/v1/users/me/profile'

const AUTH_SESSION_TTL_MS = 10 * 60 * 1000
const REFRESH_SAFETY_WINDOW_MS = 5 * 60 * 1000

export function scopesForMode(mode: GmailScopeMode): readonly string[] {
  if (mode === 'modify') {
    return [
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.settings.basic',
      'https://www.googleapis.com/auth/userinfo.email',
    ]
  }
  return [
    'https://mail.google.com/',
    'https://www.googleapis.com/auth/gmail.settings.basic',
    'https://www.googleapis.com/auth/userinfo.email',
  ]
}

export interface ParsedGoogleCredentialsJson {
  clientId: string
  clientSecret: string
  redirectUris: string[]
}

export function parseGoogleCredentialsJson(raw: string): ParsedGoogleCredentialsJson {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Invalid credentials.json: not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid credentials.json: expected an object')
  }
  const obj = parsed as Record<string, unknown>
  const section = (obj.installed ?? obj.web ?? obj) as Record<string, unknown>
  const clientId = typeof section.client_id === 'string' ? section.client_id.trim() : ''
  const clientSecret = typeof section.client_secret === 'string' ? section.client_secret.trim() : ''
  const redirectUris = Array.isArray(section.redirect_uris)
    ? section.redirect_uris.filter((v): v is string => typeof v === 'string')
    : []
  if (!clientId) {
    throw new Error('Invalid credentials.json: missing client_id')
  }
  return { clientId, clientSecret, redirectUris }
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function generatePkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(crypto.randomBytes(48))
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

export function extractAuthCodeFromInput(input: string): { code: string; state?: string } {
  const trimmed = input.trim()
  if (!trimmed) throw new Error('Authorization code or callback URL is empty')
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed)
    const err = url.searchParams.get('error')
    if (err) {
      throw new Error(`Google OAuth returned error: ${err}`)
    }
    const code = url.searchParams.get('code')?.trim()
    if (!code) throw new Error('Callback URL does not contain a "code" query parameter')
    const state = url.searchParams.get('state')?.trim() || undefined
    return { code, state }
  }
  // Also allow raw query string like "state=...&code=..."
  if (trimmed.includes('code=')) {
    const params = new URLSearchParams(trimmed.replace(/^\?/, ''))
    const code = params.get('code')?.trim()
    if (code) {
      return { code, state: params.get('state')?.trim() || undefined }
    }
  }
  return { code: trimmed }
}

interface PendingAuthSession {
  state: string
  codeVerifier: string
  redirectUri: string
  authUrl: string
  scopeMode: GmailScopeMode
  scopes: readonly string[]
  createdAt: number
  expiresAt: number
  mode: 'loopback' | 'webserver'
  server?: http.Server
  timer?: ReturnType<typeof setTimeout>
}

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  token_type?: string
  error?: string
  error_description?: string
}

export interface GmailAuthOptions {
  tokenEndpoint?: string
  revokeEndpoint?: string
  userInfoEndpoint?: string
  profileEndpoint?: string
  now?: () => number
  enableLoopbackServer?: boolean
}

export class GmailAuthManager {
  private readonly store: GmailStore
  private readonly httpClient: ProxyFetchClient
  private readonly tokenEndpoint: string
  private readonly revokeEndpoint: string
  private readonly userInfoEndpoint: string
  private readonly profileEndpoint: string
  private readonly now: () => number
  private readonly enableLoopbackServer: boolean
  private pending: PendingAuthSession | null = null
  private readonly refreshInFlight = new Map<string, Promise<string>>()

  constructor(store: GmailStore, httpClient: ProxyFetchClient, options: GmailAuthOptions = {}) {
    this.store = store
    this.httpClient = httpClient
    this.tokenEndpoint = options.tokenEndpoint ?? GOOGLE_TOKEN_ENDPOINT
    this.revokeEndpoint = options.revokeEndpoint ?? GOOGLE_REVOKE_ENDPOINT
    this.userInfoEndpoint = options.userInfoEndpoint ?? GOOGLE_USERINFO_ENDPOINT
    this.profileEndpoint = options.profileEndpoint ?? GMAIL_PROFILE_ENDPOINT
    this.now = options.now ?? (() => Date.now())
    this.enableLoopbackServer = options.enableLoopbackServer ?? true
  }

  async getSettingsState(): Promise<GmailSettingsState> {
    this.pruneExpiredPending()
    const data = await this.store.load()
    const accounts = await this.store.listAccounts()
    return {
      hasClientId: data.oauth.clientId.length > 0,
      hasClientSecret: data.oauth.clientSecret.length > 0,
      clientIdPreview: maskClientId(data.oauth.clientId),
      proxyUrl: data.settings.proxyUrl,
      envProxyDetected: detectEnvProxy(),
      scopeMode: data.settings.scopeMode,
      defaultMaxBodyChars: data.settings.defaultMaxBodyChars,
      defaultAccount: data.defaultAccount,
      accounts,
      pendingAuth: this.pending
        ? {
            state: this.pending.state,
            authUrl: this.pending.authUrl,
            redirectUri: this.pending.redirectUri,
            expiresAt: this.pending.expiresAt,
            mode: this.pending.mode,
          }
        : null,
    }
  }

  pruneExpiredPending(): void {
    if (this.pending && this.pending.expiresAt <= this.now()) {
      this.cancelPendingAuth()
    }
  }

  cancelPendingAuth(): void {
    const current = this.pending
    this.pending = null
    if (!current) return
    if (current.timer) clearTimeout(current.timer)
    if (current.server) {
      try {
        current.server.close()
      } catch {
        // Ignore close errors.
      }
    }
  }

  async startOAuth(options?: {
    scopeMode?: GmailScopeMode
    webCallbackOrigin?: string
    useWebServerCallback?: boolean
  }): Promise<{ state: string; authUrl: string; redirectUri: string; expiresAt: number; mode: 'loopback' | 'webserver' }> {
    const data = await this.store.load()
    if (!data.oauth.clientId) {
      throw new Error('Google OAuth Client ID is not configured. Save your Client ID first.')
    }

    this.cancelPendingAuth()

    const scopeMode: GmailScopeMode = options?.scopeMode ?? data.settings.scopeMode
    const scopes = scopesForMode(scopeMode)
    const state = base64Url(crypto.randomBytes(24))
    const pkce = generatePkce()
    const createdAt = this.now()
    const expiresAt = createdAt + AUTH_SESSION_TTL_MS

    let redirectUri = ''
    let mode: 'loopback' | 'webserver' = 'loopback'
    let loopbackServer: http.Server | undefined

    if (options?.useWebServerCallback && options.webCallbackOrigin) {
      mode = 'webserver'
      redirectUri = `${options.webCallbackOrigin.replace(/\/$/, '')}/api/dsh-gmail/oauth/callback`
    } else if (this.enableLoopbackServer) {
      const bound = await this.startLoopbackServer(state, data.oauth.redirectPort)
      loopbackServer = bound.server
      redirectUri = bound.redirectUri
      mode = 'loopback'
    } else {
      redirectUri = 'http://127.0.0.1/oauth/callback'
      mode = 'loopback'
    }

    const params = new URLSearchParams({
      client_id: data.oauth.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      state,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'true',
    })

    const authUrl = `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`
    const timer = setTimeout(() => {
      if (this.pending?.state === state) {
        this.cancelPendingAuth()
      }
    }, AUTH_SESSION_TTL_MS)
    timer.unref?.()

    this.pending = {
      state,
      codeVerifier: pkce.verifier,
      redirectUri,
      authUrl,
      scopeMode,
      scopes,
      createdAt,
      expiresAt,
      mode,
      server: loopbackServer,
      timer,
    }

    return { state, authUrl, redirectUri, expiresAt, mode }
  }

  private startLoopbackServer(expectedState: string, preferredPort?: number): Promise<{ server: http.Server; redirectUri: string }> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (reqUrl.pathname !== '/oauth/callback') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Not found')
          return
        }
        const errorParam = reqUrl.searchParams.get('error')
        const code = reqUrl.searchParams.get('code')
        const state = reqUrl.searchParams.get('state')

        if (errorParam) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(renderCallbackHtml(false, `Google 授权被取消或失败：${errorParam}`))
          return
        }
        if (!code || !state || state !== expectedState) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(renderCallbackHtml(false, '无效的回调参数或 state 不匹配，请返回 DSH 重试。'))
          return
        }

        void this.completeOAuth({ code, state })
          .then(account => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(renderCallbackHtml(true, `已成功连接 Gmail 账号：${account.email}。现在可以关闭此页面并返回 DSH。`))
          })
          .catch(err => {
            res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' })
            const msg = err instanceof Error ? err.message : String(err)
            res.end(renderCallbackHtml(false, `换取 Token 失败：${msg}`))
          })
      })

      server.once('error', reject)
      server.listen(preferredPort ?? 0, '127.0.0.1', () => {
        server.removeListener('error', reject)
        const address = server.address()
        if (!address || typeof address === 'string') {
          server.close()
          reject(new Error('Failed to bind loopback OAuth callback port'))
          return
        }
        resolve({
          server,
          redirectUri: `http://127.0.0.1:${address.port}/oauth/callback`,
        })
      })
    })
  }

  async completeOAuth(input: { code?: string; state?: string; codeOrUrl?: string }): Promise<GmailAccountSummary> {
    this.pruneExpiredPending()
    const pending = this.pending
    if (!pending) {
      throw new Error('No active OAuth session. Click "Add Gmail Account" to start authorization again.')
    }

    let code = (input.code ?? '').trim()
    let state = (input.state ?? '').trim() || undefined
    if (!code && input.codeOrUrl) {
      const extracted = extractAuthCodeFromInput(input.codeOrUrl)
      code = extracted.code
      if (!state && extracted.state) state = extracted.state
    }
    if (!code) {
      throw new Error('Missing authorization code')
    }
    if (state && state !== pending.state) {
      throw new Error('OAuth state mismatch. Please restart authorization.')
    }

    const data = await this.store.load()
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: data.oauth.clientId,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.codeVerifier,
    })
    if (data.oauth.clientSecret) {
      form.set('client_secret', data.oauth.clientSecret)
    }

    const tokenRes = await this.httpClient.fetch(
      this.tokenEndpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      },
      data.settings.proxyUrl,
    )

    const tokenJson = (await tokenRes.json().catch(() => ({}))) as TokenResponse
    if (!tokenRes.ok || !tokenJson.access_token) {
      const detail = tokenJson.error_description || tokenJson.error || `HTTP ${tokenRes.status}`
      throw new Error(`OAuth token exchange failed: ${detail}`)
    }

    const identity = await this.fetchAccountIdentity(tokenJson.access_token, data.settings.proxyUrl)
    const grantedScopes = typeof tokenJson.scope === 'string' && tokenJson.scope.trim()
      ? tokenJson.scope.trim().split(/\s+/)
      : [...pending.scopes]
    const expiresInSec = typeof tokenJson.expires_in === 'number' && tokenJson.expires_in > 0
      ? tokenJson.expires_in
      : 3600

    const stored: StoredGmailAccount = {
      email: normalizeEmail(identity.email),
      displayName: identity.displayName,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token ?? '',
      tokenType: tokenJson.token_type || 'Bearer',
      expiresAt: this.now() + expiresInSec * 1000,
      scopes: grantedScopes,
      scopeMode: grantedScopes.includes('https://mail.google.com/') ? 'full' : 'modify',
      status: 'connected',
      addedAt: this.now(),
      lastUsedAt: this.now(),
      lastError: undefined,
    }

    const summary = await this.store.upsertAccount(stored)
    this.cancelPendingAuth()
    return summary
  }

  private async fetchAccountIdentity(
    accessToken: string,
    proxyUrl: string,
  ): Promise<{ email: string; displayName?: string }> {
    // Prefer Gmail profile endpoint (works even if userinfo scope is missing).
    try {
      const profileRes = await this.httpClient.fetch(
        this.profileEndpoint,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        proxyUrl,
      )
      if (profileRes.ok) {
        const profile = (await profileRes.json()) as { emailAddress?: string }
        if (profile.emailAddress) {
          let displayName: string | undefined
          try {
            const uiRes = await this.httpClient.fetch(
              this.userInfoEndpoint,
              { headers: { Authorization: `Bearer ${accessToken}` } },
              proxyUrl,
            )
            if (uiRes.ok) {
              const ui = (await uiRes.json()) as { name?: string }
              if (ui.name) displayName = ui.name
            }
          } catch {
            // Optional displayName lookup.
          }
          return { email: profile.emailAddress, displayName }
        }
      }
    } catch {
      // Fall back to userinfo below.
    }

    const uiRes = await this.httpClient.fetch(
      this.userInfoEndpoint,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      proxyUrl,
    )
    if (!uiRes.ok) {
      throw new Error(`Failed to resolve Gmail account identity (HTTP ${uiRes.status})`)
    }
    const ui = (await uiRes.json()) as { email?: string; name?: string }
    if (!ui.email) {
      throw new Error('Google userinfo did not return an email address')
    }
    return { email: ui.email, displayName: ui.name }
  }

  /**
   * Return a valid access token for the resolved account.
   * Refreshes automatically when expiring within 5 minutes, using a per-account
   * single-flight promise lock so concurrent API calls never trigger duplicate refreshes.
   */
  async getValidAccessToken(requestedAccount?: string, forceRefresh = false): Promise<{
    account: StoredGmailAccount
    accessToken: string
  }> {
    const account = await this.store.resolveAccount(requestedAccount)
    const now = this.now()
    if (!forceRefresh && account.accessToken && account.expiresAt - now > REFRESH_SAFETY_WINDOW_MS) {
      return { account, accessToken: account.accessToken }
    }

    const token = await this.refreshAccessToken(account.email)
    const updated = await this.store.resolveAccount(account.email)
    return { account: updated, accessToken: token }
  }

  async refreshAccessToken(email: string): Promise<string> {
    const key = normalizeEmail(email)
    const existing = this.refreshInFlight.get(key)
    if (existing) return existing

    const task = this.doRefresh(key).finally(() => {
      if (this.refreshInFlight.get(key) === task) {
        this.refreshInFlight.delete(key)
      }
    })
    this.refreshInFlight.set(key, task)
    return task
  }

  private async doRefresh(email: string): Promise<string> {
    const data = await this.store.load()
    const account = data.accounts[email]
    if (!account) {
      throw new Error(`Gmail account "${email}" not found`)
    }
    if (!account.refreshToken) {
      await this.store.markAccountStatus(email, 'expired', 'Missing refresh token; please reconnect.')
      throw new Error(`Gmail account "${email}" has no refresh token. Please reconnect in Settings → Gmail.`)
    }
    if (!data.oauth.clientId) {
      throw new Error('Google OAuth Client ID is not configured')
    }

    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: account.refreshToken,
      client_id: data.oauth.clientId,
    })
    if (data.oauth.clientSecret) {
      form.set('client_secret', data.oauth.clientSecret)
    }

    const res = await this.httpClient.fetch(
      this.tokenEndpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      },
      data.settings.proxyUrl,
    )

    const json = (await res.json().catch(() => ({}))) as TokenResponse
    if (!res.ok || !json.access_token) {
      const errCode = json.error || `HTTP ${res.status}`
      const detail = json.error_description || errCode
      const isRevoked = errCode === 'invalid_grant' || res.status === 400 || res.status === 401
      await this.store.markAccountStatus(
        email,
        isRevoked ? 'expired' : 'error',
        isRevoked
          ? `Authorization expired (${detail}). If your Google Cloud OAuth app is in Testing mode, refresh tokens expire after 7 days — please reconnect.`
          : `Token refresh failed: ${detail}`,
      )
      throw new Error(`Failed to refresh Gmail token for ${email}: ${detail}`)
    }

    const expiresInSec = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 3600
    await this.store.update(draft => {
      const target = draft.accounts[email]
      if (!target) return
      target.accessToken = json.access_token!
      if (json.refresh_token) target.refreshToken = json.refresh_token
      target.expiresAt = this.now() + expiresInSec * 1000
      target.status = 'connected'
      target.lastError = undefined
      target.lastUsedAt = this.now()
    })
    return json.access_token
  }

  async revokeAndRemoveAccount(email: string): Promise<boolean> {
    const key = normalizeEmail(email)
    const data = await this.store.load()
    const account = data.accounts[key]
    if (account) {
      const tokenToRevoke = account.refreshToken || account.accessToken
      if (tokenToRevoke) {
        try {
          await this.httpClient.fetch(
            this.revokeEndpoint,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ token: tokenToRevoke }).toString(),
            },
            data.settings.proxyUrl,
          )
        } catch {
          // Best-effort remote revoke; always remove local credentials.
        }
      }
    }
    return this.store.removeAccount(key)
  }

  async testConnection(requestedAccount?: string): Promise<{
    ok: boolean
    account?: string
    messagesTotal?: number
    threadsTotal?: number
    proxyUsed: string
    error?: string
  }> {
    const data = await this.store.load()
    const proxyUsed = this.httpClient.resolveProxyUrl(data.settings.proxyUrl)
    try {
      const { account, accessToken } = await this.getValidAccessToken(requestedAccount)
      const res = await this.httpClient.fetch(
        this.profileEndpoint,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        data.settings.proxyUrl,
      )
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        return { ok: false, account: account.email, proxyUsed, error: `HTTP ${res.status}: ${text.slice(0, 200)}` }
      }
      const profile = (await res.json()) as { emailAddress?: string; messagesTotal?: number; threadsTotal?: number }
      await this.store.markAccountStatus(account.email, 'connected', undefined)
      return {
        ok: true,
        account: profile.emailAddress ?? account.email,
        messagesTotal: profile.messagesTotal,
        threadsTotal: profile.threadsTotal,
        proxyUsed,
      }
    } catch (err) {
      return {
        ok: false,
        proxyUsed,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  validateProxyInput(proxyUrl: string): string {
    return normalizeProxyUrl(proxyUrl)
  }

  dispose(): void {
    this.cancelPendingAuth()
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function renderCallbackHtml(ok: boolean, message: string): string {
  const title = ok ? 'Gmail 授权成功' : 'Gmail 授权失败'
  const color = ok ? '#188038' : '#d93025'
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8f9fa; color: #202124; }
    .card { max-width: 440px; background: #fff; border-radius: 12px; padding: 28px 32px; box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
    h1 { margin: 0 0 12px; font-size: 20px; color: ${color}; }
    p { margin: 0; font-size: 14px; line-height: 1.6; color: #3c4043; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`
}
