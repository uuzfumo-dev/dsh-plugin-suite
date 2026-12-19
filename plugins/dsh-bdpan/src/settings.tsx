import * as React from 'react'
import type { Scope, State } from './protocol.ts'
import { messages, type Translate } from './settings-locale.ts'
import { settingsSession, validCode, waiting, type Request, type View } from './settings-session.ts'

const id = 'dsh-bdpan'
const namespace = 'dsh-bdpan.settings'
const styles = `
.bdpan-settings {color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.55;overflow-wrap:anywhere;min-width:0;accent-color:var(--dsw-alias-brand-primary)}
.bdpan-settings :is(section,.stack) {display:flex;flex-direction:column;gap:10px;min-width:0}
.bdpan-settings section {padding:16px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.bdpan-settings section:first-of-type {border:0;padding-top:0}
.bdpan-settings h3 {margin:0;font-size:15px;font-weight:600}
.bdpan-settings .row {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bdpan-settings .between {justify-content:space-between}
.bdpan-settings p {margin:0;color:var(--dsw-alias-label-secondary);font-size:13px}
.bdpan-settings .notice {white-space:pre-line;color:inherit}
.bdpan-settings .box {background:var(--dsw-alias-bg-layer-2);border-radius:10px;padding:14px}
.bdpan-settings .danger {color:var(--dsw-alias-state-error-primary)}
.bdpan-settings .status {display:inline-flex;align-items:center;gap:7px}
.bdpan-settings .status:before {content:'';width:8px;height:8px;flex:none;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}
.bdpan-settings .connected:before {background:var(--dsw-alias-state-success-primary)}
.bdpan-settings .signedOut:before {background:var(--dsw-alias-state-idle-primary)}
.bdpan-settings :is(button,a,input,select) {font:inherit;color:inherit;min-width:0;max-width:100%;box-sizing:border-box;min-height:34px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:4px 10px}
.bdpan-settings :is(button,a,select) {cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center}
.bdpan-settings :is(button,a):hover {border-color:var(--dsw-alias-brand-primary)}
.bdpan-settings :is(button,a).primary {background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-base);padding-inline:14px}
.bdpan-settings :disabled {opacity:.5;cursor:not-allowed}
.bdpan-settings :focus-visible {outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.bdpan-settings input:not([type=checkbox]),.bdpan-settings progress {width:100%}
.bdpan-settings progress {height:6px;display:block}
.bdpan-settings input[type=checkbox] {min-height:0;flex:none;width:16px;height:16px;margin:3px 0}
.bdpan-settings label.row {align-items:flex-start;flex-wrap:nowrap}
.bdpan-settings code {font-size:13px;user-select:text}
@media(pointer:coarse){.bdpan-settings :is(input,select){font-size:16px}}
`

type Props = { t: Translate }
type ActionProps = Props & { run: (request: Request) => void; busy: boolean }

function Copy({ t, text, label }: Props & { text: string; label: string }) {
  const [result, setResult] = React.useState<'manual' | 'copied'>()
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setResult('copied')
    } catch { setResult('manual') }
  }
  return <>
    <button type="button" onClick={copy}>{label}</button>
    {result && <span role="status">{t(result)}</span>}
    {result === 'manual' && <input readOnly aria-label={label} value={text} onFocus={e => e.currentTarget.select()} />}
  </>
}

function Authorization({ t, state, busy, run, paused, checking }: ActionProps & {
  state: State; paused?: boolean; checking: boolean
}) {
  return <div className="stack box">
    <p>{t(state.url ? 'trusted' : 'noLink')}</p>
    {state.url && <div className="row">
      <a className="primary" href={state.url} target="_blank" rel="noopener noreferrer">{t('open')}</a>
      <Copy t={t} text={state.url} label={t('copy')} />
    </div>}
    <p role="status">{t(paused ? 'paused' : 'polling')}</p>
    <div className="row">
      <button type="button" disabled={busy} onClick={() => run({ action: 'check' })}>{t('check')}</button>
      <button type="button" disabled={busy && !checking} onClick={() => run({ action: 'cancel' })}>{t('stop')}</button>
    </div>
    <p>{t('stopHint')}</p>
  </div>
}

type EditorProps = ActionProps & { state: State; close: () => void }
function Confirm({ t, run, close, state, login }: EditorProps & { login: boolean }) {
  const [consent, setConsent] = React.useState(false)
  return <div className="stack box">
    {login ? <>
      <p>{t('access')}</p>
      <p className="notice">{t('notice')}</p>
      <label className="row"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{t('consent')}</label>
    </> : <p className="notice">{t(state.scope === 'system' ? 'systemLogout' : 'privateLogout')}</p>}
    <div className="row">
      <button type="button" className={login ? 'primary' : 'danger'} disabled={login && !consent}
        onClick={() => run({ action: login ? 'login' : 'logout', confirmed: true })}>
        {t(login ? 'getLink' : 'confirmLogout')}
      </button>
      <button type="button" onClick={close}>{t('cancel')}</button>
    </div>
  </div>
}

function Configure({ t, state, close, run, busy }: EditorProps) {
  const [path, setPath] = React.useState(state.path)
  const [scope, setScope] = React.useState(state.scope)
  const [trust, setTrust] = React.useState(false)
  return <div className="stack box">
    <label className="stack">{t('path')}
      <input autoComplete="off" spellCheck={false} value={path} placeholder={t('autoPath')}
        onChange={e => { setPath(e.target.value); setTrust(false) }} />
    </label>
    <label className="stack">{t('configuration')}
      <select value={scope} onChange={e => { setScope(e.target.value as Scope); setTrust(false) }}>
        <option value="private">{t('private')}</option>
        <option value="system">{t('system')}</option>
      </select>
    </label>
    <p>{t(scope === 'system' ? 'systemHint' : 'privateHint')}</p>
    <p>{t('change')}</p>
    <label className="row"><input type="checkbox" checked={trust} onChange={e => setTrust(e.target.checked)} />{t('confirmPath')}</label>
    <div className="row">
      <button type="button" disabled={busy || !trust || (path === state.path && scope === state.scope)} className="primary"
        onClick={() => run({ action: 'configure', path, scope, confirmed: true })}>{t('save')}</button>
      <button type="button" onClick={close}>{t('cancel')}</button>
    </div>
  </div>
}

function Secret({ t, busy, run, pwdRef }: ActionProps & { pwdRef?: string }) {
  const input = React.useRef<HTMLInputElement>(null)
  const [valid, setValid] = React.useState(false)
  function submit() {
    const field = input.current
    if (!field || !validCode(field.value)) return
    const pwd = field.value
    field.value = ''
    setValid(false)
    run({ action: 'secret', pwd })
  }
  return <section>
    <h3>{t('secret')}</h3>
    <p>{t('secretHelp')}</p>
    {pwdRef && <div className="stack box">
      <code role="status">{pwdRef}</code>
      <p>{t('expires')}</p>
      <div className="row"><Copy text={pwdRef} label={t('copyRef')} t={t} /></div>
    </div>}
    <div className="row">
      <label><input ref={input} aria-label={t('secret')} type="password" size={8} autoComplete="off" disabled={busy}
        onChange={e => setValid(validCode(e.target.value))}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit() }} /></label>
      <button type="button" disabled={busy || !valid} onClick={submit}>{t('generate')}</button>
    </div>
  </section>
}

function bytes(n: number) {
  const i = Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10))
  return `${Number((n / 1024 ** i).toFixed(2))} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`
}

function Settings({ t }: Props) {
  const [view, setView] = React.useState<View>({ busy: 'status' })
  const [edit, setEdit] = React.useState<'login' | 'logout' | 'configure'>()
  const session = React.useRef<ReturnType<typeof settingsSession> | null>(null)
  React.useEffect(() => {
    const current = session.current = settingsSession(setView)
    void current.run({ action: 'status' })
    return () => { current.dispose(); session.current = null }
  }, [])
  async function run(request: Request) {
    const configuring = request.action === 'configure'
    if (!configuring) setEdit(undefined)
    const ok = await session.current?.run(request)
    if (configuring && ok) setEdit(undefined)
  }
  const { state, failed, detail, paused } = view
  const busy = !!view.busy
  const action = { t, run, busy, close: () => setEdit(undefined) }
  const pending = waiting(state)
  const stale = failed === 'offline' || failed === 'denied' || failed === 'failed'
  const online = state?.status === 'connected'
  const setup = state?.status === 'missing' || state?.status === 'incompatible'
  return <div className="bdpan-settings">
    <style>{styles}</style>
    <section>
      <div className="row between">
        <h3>{t('account')}</h3>
        {!pending && <button type="button" disabled={busy || !!edit} onClick={() => run({ action: 'status' })}>{t('refresh')}</button>}
      </div>
      {failed && <div role="alert" className="danger">{t(failed)}{detail && <p>{detail}</p>}</div>}
      {busy && !pending && <div role="status">{t(view.busy === 'status' ? 'loading' : 'working')}<progress aria-label={t('working')} /></div>}
      {state && <>
        <div className="row" role="status">
          {stale && !pending && <span>{t('stale')}</span>}
          <strong className={`status ${state.status}`}>{t(state.status)}</strong>
          {online && <span>{state.account}</span>}
          <span>· {t(state.scope)}</span>
        </div>
        <p>{t(state.scope === 'system' ? 'systemHint' : 'privateHint')}</p>
        {online && state.quota && <div>
          <p>{t('quota')}　{bytes(state.quota.used)} / {bytes(state.quota.total)}</p>
          {state.quota.total > 0 && <progress value={state.quota.used} max={state.quota.total} aria-label={t('quota')} />}
        </div>}
        {online && !state.quota && <p>{t('noQuota')}</p>}
        {state.message && <p>{state.message}</p>}
        {setup ? <p>{t('fixCLI')}</p> : !pending && (state.status === 'network' || state.status === 'error') && <p>{t('retry')}</p>}
        {pending ? <Authorization {...action} state={state} paused={paused} checking={view.busy === 'check'} /> :
          edit === 'login' || edit === 'logout' ? <Confirm {...action} state={state} login={edit === 'login'} /> :
          !setup && !edit && !stale && <div className="row">
            {online ? <button type="button" disabled={busy} onClick={() => setEdit('logout')}>{t('logout')}</button> : <>
              {(state.status === 'signedOut' || state.status === 'expired') &&
                <button type="button" disabled={busy} className="primary" onClick={() => setEdit('login')}>{t('login')}</button>}
              <button type="button" disabled={busy} onClick={() => run({ action: 'check' })}>{t('recover')}</button>
            </>}
          </div>}
        {!setup && <p>{t('clues')}</p>}
      </>}
    </section>
    {state && <section>
      <div className="row between">
        <h3>{t('configuration')}</h3>
        {!edit && !pending && !stale && <button type="button" disabled={busy} onClick={() => setEdit('configure')}>{t('edit')}</button>}
      </div>
      <code>{state.binary || state.path || 'bdpan (PATH)'} {state.version}</code>
      {edit === 'configure' && <Configure {...action} state={state} />}
    </section>}
    {online && !edit && !stale && <Secret key={state.context} {...action} pwdRef={state.pwdRef} />}
  </div>
}

function Icon({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 19a5 5 0 0 1-.7-9.95A7 7 0 0 1 19 10a4.55 4.55 0 0 1-1 9H6Zm3-5 3-3 3 3m-3-3v8" />
  </svg>
}

export function mountSettings(ctx: any): void {
  ctx.effect(() => ctx.locale.register(namespace, messages))
  const t: Translate = ctx.locale.bind(namespace)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id, order: 110, label: () => t('title'), locale: namespace,
  }, Settings))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id }, Icon))
}
