import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import {
  extractAuthCodeFromInput,
  GmailAuthManager,
  parseGoogleCredentialsJson,
} from '../src/host/auth.ts'
import { GmailClient } from '../src/host/gmail-client.ts'
import { encodeBase64Url } from '../src/host/mime.ts'
import { ProxyFetchClient } from '../src/host/proxy.ts'
import { GmailStore } from '../src/host/store.ts'

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  })
}

describe('GmailStore, GmailAuthManager, and GmailClient', () => {
  it('persists multi-account data with 0600 file permissions and supports default switching', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-gmail-test-'))
    try {
      const store = new GmailStore(tmpDir)
      await store.updateOAuthAndSettings({
        clientId: '12345.apps.googleusercontent.com',
        clientSecret: 'secret-xyz',
        proxyUrl: 'http://127.0.0.1:7890',
      })
      await store.upsertAccount({
        email: 'Alice@Gmail.com',
        accessToken: 'tok-1',
        refreshToken: 'ref-1',
        tokenType: 'Bearer',
        expiresAt: Date.now() + 3600_000,
        scopes: ['https://mail.google.com/'],
        scopeMode: 'full',
        status: 'connected',
        addedAt: 1000,
      })
      await store.upsertAccount({
        email: 'bob@gmail.com',
        accessToken: 'tok-2',
        refreshToken: 'ref-2',
        tokenType: 'Bearer',
        expiresAt: Date.now() + 3600_000,
        scopes: ['https://mail.google.com/'],
        scopeMode: 'full',
        status: 'connected',
        addedAt: 2000,
      })

      const stat = await fs.stat(store.filePath)
      assert.equal(stat.mode & 0o777, 0o600)

      const defaultAcc = await store.resolveAccount()
      assert.equal(defaultAcc.email, 'alice@gmail.com')

      await store.setDefaultAccount('bob@gmail.com')
      const reloaded = new GmailStore(tmpDir)
      assert.equal((await reloaded.resolveAccount()).email, 'bob@gmail.com')
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('parses credentials.json and extracts auth codes from callback URLs', () => {
    const parsed = parseGoogleCredentialsJson(JSON.stringify({
      installed: {
        client_id: 'abc.apps.googleusercontent.com',
        client_secret: 'sec-123',
        redirect_uris: ['http://localhost'],
      },
    }))
    assert.equal(parsed.clientId, 'abc.apps.googleusercontent.com')
    assert.equal(parsed.clientSecret, 'sec-123')

    const fromUrl = extractAuthCodeFromInput('http://127.0.0.1:54321/oauth/callback?state=st-1&code=4%2F0AX4Xf')
    assert.equal(fromUrl.code, '4/0AX4Xf')
    assert.equal(fromUrl.state, 'st-1')
  })

  it('deduplicates concurrent token refreshes (single-flight) and retries 429/401 in GmailClient', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-gmail-auth-'))
    try {
      let refreshCount = 0
      let searchAttempts = 0
      let nowMs = 1_000_000

      const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url === 'https://mock.oauth/token') {
          const bodyStr = String(init?.body ?? '')
          if (bodyStr.includes('grant_type=authorization_code')) {
            return jsonResponse({
              access_token: 'initial-token',
              refresh_token: 'refresh-token-1',
              expires_in: 60, // expires soon
              scope: 'https://mail.google.com/ https://www.googleapis.com/auth/userinfo.email',
            })
          }
          if (bodyStr.includes('grant_type=refresh_token')) {
            refreshCount++
            await new Promise(r => setTimeout(r, 20))
            return jsonResponse({
              access_token: `refreshed-token-${refreshCount}`,
              expires_in: 3600,
            })
          }
        }
        if (url.endsWith('/profile')) {
          return jsonResponse({ emailAddress: 'tester@gmail.com', messagesTotal: 42, threadsTotal: 12, historyId: '999' })
        }
        if (url.includes('/threads?')) {
          searchAttempts++
          if (searchAttempts === 1) {
            return jsonResponse({ error: { message: 'Rate limited' } }, 429)
          }
          return jsonResponse({ threads: [{ id: 't-1' }], resultSizeEstimate: 1 })
        }
        if (url.includes('/threads/t-1')) {
          return jsonResponse({
            id: 't-1',
            messages: [
              {
                id: 'm-1',
                threadId: 't-1',
                labelIds: ['INBOX', 'UNREAD'],
                snippet: 'Hello world',
                internalDate: String(nowMs),
                payload: {
                  mimeType: 'text/plain',
                  headers: [
                    { name: 'From', value: 'Sender <sender@example.com>' },
                    { name: 'To', value: 'tester@gmail.com' },
                    { name: 'Subject', value: 'Test Mail' },
                  ],
                  body: { data: encodeBase64Url('Body text here') },
                },
              },
            ],
          })
        }
        if (url.endsWith('/messages/send')) {
          return jsonResponse({ id: 'sent-1', threadId: 't-1', labelIds: ['SENT'] })
        }
        return jsonResponse({ error: { message: `Unhandled URL ${url}` } }, 404)
      }

      const store = new GmailStore(tmpDir)
      await store.updateOAuthAndSettings({
        clientId: 'cid-test',
        clientSecret: 'csec-test',
      })

      const proxyClient = new ProxyFetchClient({ fetchImpl: mockFetch as any, env: {} })
      const auth = new GmailAuthManager(store, proxyClient, {
        tokenEndpoint: 'https://mock.oauth/token',
        profileEndpoint: 'https://mock.gmail/profile',
        now: () => nowMs,
        enableLoopbackServer: false,
      })

      // 1. OAuth start + complete
      const started = await auth.startOAuth()
      assert.match(started.authUrl, /code_challenge=/)
      const acc = await auth.completeOAuth({ code: 'auth-code-123', state: started.state })
      assert.equal(acc.email, 'tester@gmail.com')

      // 2. Concurrent getValidAccessToken triggers single refresh (expires in 60s < 5min window)
      const [t1, t2, t3] = await Promise.all([
        auth.getValidAccessToken(),
        auth.getValidAccessToken(),
        auth.getValidAccessToken(),
      ])
      assert.equal(refreshCount, 1)
      assert.equal(t1.accessToken, 'refreshed-token-1')
      assert.equal(t2.accessToken, 'refreshed-token-1')
      assert.equal(t3.accessToken, 'refreshed-token-1')

      // 3. GmailClient search retries 429 and returns parsed thread summary
      const client = new GmailClient(store, auth, proxyClient, {
        apiBase: 'https://mock.gmail',
        retryDelayMs: () => 1,
      })
      const searchRes = await client.searchThreads({ q: 'is:unread' })
      assert.equal(searchAttempts, 2)
      assert.equal(searchRes.threads.length, 1)
      assert.equal(searchRes.threads[0].subject, 'Test Mail')
      assert.equal(searchRes.threads[0].isUnread, true)

      // 4. Send message
      const sent = await client.sendMessage({
        to: 'dest@example.com',
        subject: '你好',
        textBody: 'Hi',
      })
      assert.equal(sent.id, 'sent-1')

      auth.dispose()
      proxyClient.dispose()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
