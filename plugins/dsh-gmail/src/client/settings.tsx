/**
 * DSH Settings section (`settings.section` / `settings.section.icon`) for `dsh-gmail`.
 * Configures Google OAuth credentials (manual or credentials.json import), proxy URL,
 * scope mode, body truncation limit, multi-account OAuth login (loopback + manual code fallback),
 * default account switching, connection test, and account removal.
 */
import * as React from 'react'
import { GMAIL_LOCALE_NAMESPACE, gmailMessages } from '../shared/locale.ts'
import type { GmailScopeMode, GmailSettingsState } from '../shared/types.ts'
import { gmailApi } from './api.ts'
import type { DshClientContext } from './types.ts'

const SETTINGS_ID = 'dsh-gmail'

function GmailSettingsPanel() {
  const [state, setState] = React.useState<GmailSettingsState | null>(null)
  const [clientId, setClientId] = React.useState('')
  const [clientSecret, setClientSecret] = React.useState('')
  const [proxyUrl, setProxyUrl] = React.useState('')
  const [scopeMode, setScopeMode] = React.useState<GmailScopeMode>('full')
  const [defaultMaxBodyChars, setDefaultMaxBodyChars] = React.useState(16000)
  const [manualCode, setManualCode] = React.useState('')
  const [credentialsPaste, setCredentialsPaste] = React.useState('')
  const [showImport, setShowImport] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [notice, setNotice] = React.useState<string>()
  const [error, setError] = React.useState<string>()
  const [testResult, setTestResult] = React.useState<string>()

  const loadState = React.useCallback(async (syncForm = false) => {
    try {
      const next = await gmailApi.getSettings()
      setState(next)
      if (syncForm) {
        setProxyUrl(next.proxyUrl)
        setScopeMode(next.scopeMode)
        setDefaultMaxBodyChars(next.defaultMaxBodyChars)
      }
      setError(undefined)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  React.useEffect(() => {
    void loadState(true)
  }, [loadState])

  // Poll while an OAuth loopback session is pending so account list refreshes automatically.
  React.useEffect(() => {
    if (!state?.pendingAuth) return
    const timer = setInterval(() => {
      void loadState(false)
    }, 2500)
    return () => clearInterval(timer)
  }, [state?.pendingAuth, loadState])

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await gmailApi.saveSettings({
        clientId: clientId.trim() || undefined,
        clientSecret: clientSecret.trim() || undefined,
        proxyUrl,
        scopeMode,
        defaultMaxBodyChars,
      })
      setState(next)
      setClientId('')
      setClientSecret('')
      setNotice('配置已保存到本机 0600 凭据存储 / Configuration saved.')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleImportJson() {
    if (!credentialsPaste.trim()) return
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await gmailApi.importCredentials(credentialsPaste)
      setState(next)
      setCredentialsPaste('')
      setShowImport(false)
      setNotice('已成功导入 Google credentials.json！')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0]
    if (!file) return
    const text = await file.text()
    setCredentialsPaste(text)
    e.currentTarget.value = ''
  }

  async function handleStartOAuth() {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const started = await gmailApi.startOAuth({ scopeMode })
      setState(started.stateSnapshot)
      window.open(started.authUrl, '_blank', 'noopener,noreferrer')
      setNotice('已在新标签页打开 Google 授权页；授权完成后本页会自动更新。若在远程 SSH 环境，可粘贴回调 URL 或授权码手动完成。')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleCompleteManual() {
    if (!manualCode.trim()) return
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const res = await gmailApi.completeOAuth({ codeOrUrl: manualCode.trim() })
      setState(res.stateSnapshot)
      setManualCode('')
      setNotice(`已连接账号：${res.account.email}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleCancelOAuth() {
    setBusy(true)
    try {
      const next = await gmailApi.cancelOAuth()
      setState(next)
    } finally {
      setBusy(false)
    }
  }

  async function handleSetDefault(email: string) {
    setBusy(true)
    setError(undefined)
    try {
      const next = await gmailApi.setDefaultAccount(email)
      setState(next)
      setNotice(`已将 ${email} 设为默认账号`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleRemoveAccount(email: string) {
    setBusy(true)
    setError(undefined)
    try {
      const next = await gmailApi.removeAccount(email)
      setState(next)
      setNotice(`已移除账号：${email}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleTestAccount(email?: string) {
    setBusy(true)
    setError(undefined)
    setTestResult(undefined)
    try {
      const res = await gmailApi.testAccount(email)
      if (res.ok) {
        setTestResult(`✓ 连通正常：${res.account}（共 ${res.messagesTotal ?? '?'} 封邮件，${res.threadsTotal ?? '?'} 个会话${res.proxyUsed ? `，经由代理 ${res.proxyUsed}` : ''}）`)
      } else {
        setError(`连通检测失败：${res.error ?? 'Unknown error'}`)
      }
      await loadState(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dsh-gmail-settings">
      {error && (
        <div role="alert" style={{ color: 'var(--dsw-alias-state-error-primary, #d93025)', fontSize: 13 }}>
          {error}
        </div>
      )}
      {notice && (
        <div role="status" style={{ color: 'var(--dsw-alias-state-success-primary, #188038)', fontSize: 13 }}>
          {notice}
        </div>
      )}
      {testResult && (
        <div role="status" className="box" style={{ fontSize: 12.5 }}>
          {testResult}
        </div>
      )}

      {/* Multi-Account Section */}
      <section>
        <div className="row between">
          <h3>已连接 Gmail 账号 / Connected Accounts</h3>
          <div className="row">
            <button type="button" className="dsh-gmail-btn sm" disabled={busy} onClick={() => loadState(false)}>
              刷新状态
            </button>
            <button
              type="button"
              className="dsh-gmail-btn primary sm"
              disabled={busy || !state?.hasClientId}
              onClick={handleStartOAuth}
            >
              + 添加 Gmail 账号
            </button>
          </div>
        </div>
        <p>
          支持绑定多个 Gmail 账号并在右侧栏自由切换；Agent 工具省略 account 参数时自动使用默认账号。
          Agent 是否允许写操作完全由当前会话权限预设实时控制（danger-full-access 直接放行 / auto 审批放行 / 其余只读）。
        </p>

        {state?.pendingAuth && (
          <div className="box">
            <strong>等待 Google OAuth 授权完成…</strong>
            <p>回调地址：<code>{state.pendingAuth.redirectUri}</code></p>
            <div className="row">
              <a
                className="dsh-gmail-btn primary sm"
                href={state.pendingAuth.authUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{ textDecoration: 'none' }}
              >
                重新打开 Google 授权页
              </a>
              <button type="button" className="dsh-gmail-btn sm" onClick={handleCancelOAuth}>
                取消本次授权
              </button>
            </div>
            <div className="row" style={{ marginTop: 4 }}>
              <input
                className="dsh-gmail-input"
                style={{ flex: 1 }}
                value={manualCode}
                onChange={e => setManualCode(e.currentTarget.value)}
                placeholder="远程 SSH 兜底：粘贴完整回调 URL 或授权码 code"
              />
              <button
                type="button"
                className="dsh-gmail-btn sm"
                disabled={busy || !manualCode.trim()}
                onClick={handleCompleteManual}
              >
                手动完成
              </button>
            </div>
          </div>
        )}

        {state && state.accounts.length === 0 && (
          <div className="box">
            <p>尚未连接任何 Gmail 账号。请先在下方配置 Google Cloud OAuth Client ID/Secret，再点击「添加 Gmail 账号」。</p>
          </div>
        )}

        {state?.accounts.map(acc => (
          <div key={acc.email} className="acc-card">
            <div style={{ minWidth: 0 }}>
              <div className="row">
                <strong>{acc.email}</strong>
                {acc.isDefault && <span className="dsh-gmail-count">默认</span>}
                <span className="dsh-gmail-chip" style={{ cursor: 'default' }}>
                  {acc.status === 'connected' ? '● 已连接' : acc.status === 'expired' ? '● 需重连' : '● 异常'}
                </span>
                <span style={{ fontSize: 11.5, opacity: 0.7 }}>
                  Scope: {acc.scopeMode === 'full' ? '全功能(含永久删除)' : '标准(仅回收站)'}
                </span>
              </div>
              {acc.lastError && (
                <p style={{ color: 'var(--dsw-alias-state-error-primary, #d93025)', marginTop: 4 }}>
                  {acc.lastError}
                </p>
              )}
            </div>
            <div className="row">
              {!acc.isDefault && (
                <button type="button" className="dsh-gmail-btn sm" disabled={busy} onClick={() => handleSetDefault(acc.email)}>
                  设为默认
                </button>
              )}
              <button type="button" className="dsh-gmail-btn sm" disabled={busy} onClick={() => handleTestAccount(acc.email)}>
                检测连通
              </button>
              <button type="button" className="dsh-gmail-btn sm danger" disabled={busy} onClick={() => handleRemoveAccount(acc.email)}>
                注销移除
              </button>
            </div>
          </div>
        ))}
      </section>

      {/* OAuth & Proxy Settings Section */}
      <section>
        <div className="row between">
          <h3>OAuth 凭据与代理设置 / OAuth & Proxy</h3>
          <button type="button" className="dsh-gmail-btn sm" onClick={() => setShowImport(v => !v)}>
            {showImport ? '收起导入' : '导入 credentials.json'}
          </button>
        </div>

        {showImport && (
          <div className="box">
            <p>上传或粘贴从 Google Cloud Console 下载的 OAuth Desktop App <code>credentials.json</code>：</p>
            <input type="file" accept=".json,application/json" onChange={handleFileUpload} />
            <textarea
              className="dsh-gmail-textarea"
              rows={5}
              value={credentialsPaste}
              onChange={e => setCredentialsPaste(e.currentTarget.value)}
              placeholder='{"installed":{"client_id":"...","client_secret":"..."}}'
            />
            <div className="row">
              <button type="button" className="dsh-gmail-btn primary sm" disabled={busy || !credentialsPaste.trim()} onClick={handleImportJson}>
                解析并保存
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSaveConfig} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="dsh-gmail-field">
            <label>
              Google OAuth Client ID
              {state?.hasClientId ? `（当前已保存：${state.clientIdPreview}，留空保持不变）` : '（必填）'}
            </label>
            <input
              className="dsh-gmail-input"
              value={clientId}
              onChange={e => setClientId(e.currentTarget.value)}
              placeholder={state?.hasClientId ? '留空保持当前 Client ID' : 'xxxx.apps.googleusercontent.com'}
              autoComplete="off"
              spellCheck={false}
            />
          </div>

          <div className="dsh-gmail-field">
            <label>
              Google OAuth Client Secret
              {state?.hasClientSecret ? '（当前已加密保存于 0600 文件，留空保持不变）' : '（Desktop App 建议填写）'}
            </label>
            <input
              className="dsh-gmail-input"
              type="password"
              value={clientSecret}
              onChange={e => setClientSecret(e.currentTarget.value)}
              placeholder={state?.hasClientSecret ? '••••••••（留空保持不变）' : 'GOCSPX-...'}
              autoComplete="off"
            />
          </div>

          <div className="dsh-gmail-field">
            <label>
              HTTP(S) 代理地址（留空自动读取环境变量{state?.envProxyDetected ? `：已检测到 ${state.envProxyDetected}` : ''}）
            </label>
            <input
              className="dsh-gmail-input"
              value={proxyUrl}
              onChange={e => setProxyUrl(e.currentTarget.value)}
              placeholder="http://127.0.0.1:7890"
              spellCheck={false}
            />
          </div>

          <div className="row">
            <div className="dsh-gmail-field" style={{ flex: '1 1 200px' }}>
              <label>OAuth Scope 级别（新增账号时生效）</label>
              <select
                className="dsh-gmail-select"
                value={scopeMode}
                onChange={e => setScopeMode(e.currentTarget.value === 'modify' ? 'modify' : 'full')}
              >
                <option value="full">全功能（mail.google.com，支持永久删除）</option>
                <option value="modify">标准修改（gmail.modify，仅支持回收站）</option>
              </select>
            </div>
            <div className="dsh-gmail-field" style={{ flex: '1 1 160px' }}>
              <label>Agent 单封正文默认上限（字符）</label>
              <input
                className="dsh-gmail-input"
                type="number"
                min={1000}
                max={200000}
                value={defaultMaxBodyChars}
                onChange={e => setDefaultMaxBodyChars(Number(e.currentTarget.value) || 16000)}
              />
            </div>
          </div>

          <div className="row">
            <button type="submit" className="dsh-gmail-btn primary" disabled={busy}>
              保存配置
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}

function GmailSettingsIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M4 7l8 6 8-6" />
    </svg>
  )
}

export function mountGmailSettings(ctx: DshClientContext): void {
  const locale = ctx.get('locale')
  if (locale?.register) {
    ctx.effect(
      () => locale.register!(GMAIL_LOCALE_NAMESPACE, gmailMessages as unknown as Record<string, Record<string, string>>),
      'dsh-gmail: locale',
    )
  }
  const t = locale?.bind ? locale.bind(GMAIL_LOCALE_NAMESPACE) : () => 'Gmail'

  ctx.effect(
    () => ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: SETTINGS_ID,
      order: 115,
      label: () => t('settings.title'),
      locale: GMAIL_LOCALE_NAMESPACE,
    }, GmailSettingsPanel)),
    'dsh-gmail: settings section',
  )

  ctx.effect(
    () => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
      name: 'settings.section.icon',
      id: SETTINGS_ID,
    }, GmailSettingsIcon)),
    'dsh-gmail: settings icon',
  )
}
