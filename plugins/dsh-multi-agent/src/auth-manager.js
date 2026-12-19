import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { AUTH_MANAGED_MARKER, buildSshBaseArgs, inspectLocalAuthDir, killProcessTree, shellQuote } from './host-runner.js';
import { CodexAppServerClient } from './drivers/codex-client.js';

const FLOW_TTL_MS = 10 * 60 * 1000;
const URL_WAIT_TIMEOUT_MS = 25000;
const SUBMIT_WAIT_TIMEOUT_MS = 35000;

export function extractCodexRedirectUri(authUrl) {
  try {
    const outer = new URL(String(authUrl || ''));
    const raw = outer.searchParams.get('redirect_uri') || 'http://127.0.0.1:1455/auth/callback';
    const r = new URL(raw);
    if (r.protocol !== 'http:' || (r.hostname !== '127.0.0.1' && r.hostname !== 'localhost')) {
      return 'http://127.0.0.1:1455/auth/callback';
    }
    const port = r.port || '1455';
    return `http://127.0.0.1:${port}${r.pathname || '/auth/callback'}`;
  } catch {
    return 'http://127.0.0.1:1455/auth/callback';
  }
}

/**
 * Strictly validate a user-pasted Codex OAuth callback URL and rebuild a safe
 * loopback-only replay URL targeting the exact `127.0.0.1:<port>/auth/callback`
 * owned by the active `codex app-server` process (SSRF-proof).
 */
export function buildCodexCallbackReplayUrl(redirectUri, pastedInput, expectedState = undefined) {
  const trimmed = String(pastedInput || '').trim();
  if (!trimmed) throw new Error('请粘贴浏览器跳转后的回调 URL（http://127.0.0.1:1455/auth/callback?...）');
  if (/[\r\n\0]/.test(trimmed)) throw new Error('回调内容不能包含换行符');

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('回调 URL 格式不正确，请复制浏览器地址栏中的完整 http://127.0.0.1:1455/auth/callback?... 链接');
  }

  if (!matchesOAuthState(parsed, expectedState)) throw new Error('授权状态缺失或不匹配，请重新发起登录。');
  const code = parsed.searchParams.get('code');
  const errParam = parsed.searchParams.get('error');
  if (!code && !errParam) {
    throw new Error('回调 URL 中缺少 code 参数，请确认复制了完整的授权回调地址');
  }

  const base = new URL(redirectUri || 'http://127.0.0.1:1455/auth/callback');
  if (base.protocol !== 'http:' || (base.hostname !== '127.0.0.1' && base.hostname !== 'localhost')) {
    throw new Error('无效的本地回调目标');
  }
  const target = new URL(`http://127.0.0.1:${base.port || '1455'}${base.pathname || '/auth/callback'}`);
  for (const [k, v] of parsed.searchParams.entries()) {
    target.searchParams.append(k, v);
  }
  return target.toString();
}

function matchesOAuthState(url, expectedState) {
  if (expectedState === undefined) return true;
  if (expectedState === null || expectedState === '') return false;
  const states = url.searchParams.getAll('state');
  return states.length === 1 && states[0] === expectedState;
}

function getOAuthState(authUrl) {
  try {
    return new URL(authUrl).searchParams.get('state');
  } catch {
    return null;
  }
}

async function waitForLoginCompletion(flow, timeoutMs, error) {
  let timer;
  try {
    return await Promise.race([
      flow.completionPromise,
      new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, error }), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function replayLocalLoopbackCallback(targetUrl, maxRedirects = 3) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const port = Number(u.port || 1455);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: `${u.pathname}${u.search}`,
        method: 'GET',
        timeout: 15000,
      },
      (res) => {
        const statusCode = res.statusCode || 0;
        const location = res.headers?.location;
        let body = '';
        res.on('data', (c) => {
          body += c.toString('utf8');
          if (body.length > 4096) body = body.slice(0, 4096);
        });
        res.on('end', () => {
          // Codex's local OAuth server returns 302 -> /success and waits for /success
          // to be fetched before shutting down and emitting `account/login/completed`.
          if (statusCode >= 300 && statusCode < 400 && location && maxRedirects > 0) {
            try {
              const nextUrl = new URL(location, `http://127.0.0.1:${port}`);
              if (
                nextUrl.protocol === 'http:' &&
                (nextUrl.hostname === '127.0.0.1' || nextUrl.hostname === 'localhost') &&
                Number(nextUrl.port || 80) === port
              ) {
                nextUrl.hostname = '127.0.0.1';
                replayLocalLoopbackCallback(nextUrl.toString(), maxRedirects - 1)
                  .then(resolve, reject);
                return;
              }
            } catch {}
          }
          resolve({ statusCode, body });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('向本机 Codex 回调端口转发超时'));
    });
    req.on('error', (err) => {
      reject(new Error(`无法连接本机 Codex 回调端口 (${port})：${err?.message || err}`));
    });
    req.end();
  });
}

export function buildRemoteLoopbackReplayArgs(host) {
  const sshArgs = buildSshBaseArgs(host);
  const script = [
    'IFS= read -r URL;',
    'if command -v curl >/dev/null 2>&1; then',
    "  curl -sSL --max-redirs 3 --noproxy '*' --max-time 15 -w '\\nHTTP_STATUS:%{http_code}' \"$URL\";",
    'elif command -v python3 >/dev/null 2>&1; then',
    "  python3 -c 'import os,sys,urllib.request; [os.environ.pop(k,None) for k in list(os.environ) if k.lower().endswith(\"proxy\")]; r=urllib.request.urlopen(sys.argv[1], timeout=15); print(r.read().decode(\"utf-8\",\"ignore\")); print(\"HTTP_STATUS:\"+str(r.status))' \"$URL\";",
    'elif command -v wget >/dev/null 2>&1; then',
    '  wget --no-proxy -qO- --timeout=15 "$URL"; echo ""; echo "HTTP_STATUS:200";',
    'else',
    '  echo "NO_HTTP_CLIENT" >&2; exit 127;',
    'fi',
  ].join(' ');
  return [...sshArgs, script];
}

function replayRemoteLoopbackCallback(host, targetUrl) {
  return new Promise((resolve, reject) => {
    const args = buildRemoteLoopbackReplayArgs(host);
    const proc = spawn('ssh', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (c) => {
      if (stdout.length < 8192) stdout += c.toString('utf8');
    });
    proc.stderr?.on('data', (c) => {
      if (stderr.length < 8192) stderr += c.toString('utf8');
    });
    const timer = setTimeout(() => {
      killProcessTree(proc);
      reject(new Error(`向远端主机「${host.name}」转发 OAuth 回调超时`));
    }, 20000);
    proc.once('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`SSH 转发回调失败：${err?.message || err}`));
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      const statusMatch = stdout.match(/HTTP_STATUS:(\d{3})/);
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
      const body = stdout.replace(/\r?\n?HTTP_STATUS:\d{3}\s*$/, '').trim();
      if (code === 0 && (statusCode === 0 || (statusCode >= 200 && statusCode < 400))) {
        resolve({ statusCode: statusCode || 200, body });
      } else {
        const detail = (stderr.trim() || body).slice(-240);
        reject(
          new Error(
            `远端回调转发失败 (exit ${code}${statusCode ? `, HTTP ${statusCode}` : ''})${detail ? `：${detail}` : ''}`
          )
        );
      }
    });
    try {
      proc.stdin.end(`${targetUrl}\n`);
    } catch (err) {
      clearTimeout(timer);
      killProcessTree(proc);
      reject(new Error(`向 SSH 写入回调 URL 失败：${err?.message || err}`));
    }
  });
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Best-effort temporary loopback relay on the DSH host (`127.0.0.1:<port>`) for
 * remote SSH Codex OAuth flows. When the user completes ChatGPT login in a
 * desktop browser on the DSH machine, OpenAI redirects to `127.0.0.1:1455`,
 * this relay catches the callback and forwards it over SSH to the remote host's
 * `codex app-server` automatically — zero copy/paste required!
 */
function startLocalSshCallbackRelay({ host, flow, logger }) {
  return new Promise((resolve) => {
    let port = 1455;
    let expectedPath = '/auth/callback';
    const expectedState = getOAuthState(flow.authUrl);
    try {
      const r = new URL(flow.redirectUri || 'http://127.0.0.1:1455/auth/callback');
      port = Number(r.port || 1455);
      expectedPath = r.pathname || '/auth/callback';
    } catch {
      resolve(null);
      return;
    }

    let handled = false;
    const server = http.createServer(async (req, res) => {
      res.setHeader('connection', 'close');
      const acceptLang = String(req.headers?.['accept-language'] || '').toLowerCase();
      const isZh = /\bzh\b|^zh[-_]/.test(acceptLang);
      const htmlLang = isZh ? 'zh-CN' : 'en';
      try {
        const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        if (reqUrl.pathname !== expectedPath) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        if (!matchesOAuthState(reqUrl, expectedState)) {
          res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
          res.end(
            isZh
              ? `<html lang="${htmlLang}"><body style="font-family:system-ui,sans-serif;padding:32px"><h3>授权状态不匹配</h3><p>请返回 DeepSeek Harness 重新发起登录。</p></body></html>`
              : `<html lang="${htmlLang}"><body style="font-family:system-ui,sans-serif;padding:32px"><h3>OAuth state mismatch</h3><p>Please return to DeepSeek Harness and start sign-in again.</p></body></html>`
          );
          return;
        }
        if (handled) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(
            isZh
              ? `<html lang="${htmlLang}"><body style="font-family:system-ui,sans-serif;padding:32px"><h3>正在完成 ${escapeHtml(host.name)} 的 Codex 授权</h3><p>您可以关闭此标签页并返回 DeepSeek Harness。</p></body></html>`
              : `<html lang="${htmlLang}"><body style="font-family:system-ui,sans-serif;padding:32px"><h3>Completing Codex authorization for ${escapeHtml(host.name)}</h3><p>You can close this tab and return to DeepSeek Harness.</p></body></html>`
          );
          return;
        }
        handled = true;

        const targetUrl = buildCodexCallbackReplayUrl(flow.redirectUri, reqUrl.toString(), expectedState);
        await replayRemoteLoopbackCallback(host, targetUrl);
        const result = await waitForLoginCompletion(
          flow,
          20000,
          isZh ? '等待远端 Codex 完成认证超时' : 'Timed out waiting for remote Codex authentication'
        );

        if (result?.ok) {
          const acctZh = result.auth?.account ? `（${escapeHtml(result.auth.account)}）` : '';
          const acctEn = result.auth?.account ? ` (${escapeHtml(result.auth.account)})` : '';
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(
            isZh
              ? `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><title>Codex 授权成功</title></head>` +
                `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:64px auto;padding:24px;line-height:1.6">` +
                `<h2 style="color:#15803d;margin-top:0">远端主机「${escapeHtml(host.name)}」Codex 授权成功${acctZh}</h2>` +
                `<p>隔离凭证已写入远端 <code>CODEX_HOME</code>，您可以直接关闭此标签页并返回 DeepSeek Harness。</p>` +
                `</body></html>`
              : `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><title>Codex Authorization Complete</title></head>` +
                `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:64px auto;padding:24px;line-height:1.6">` +
                `<h2 style="color:#15803d;margin-top:0">Codex authorized on "${escapeHtml(host.name)}"${acctEn}</h2>` +
                `<p>Isolated credentials have been saved to remote <code>CODEX_HOME</code>. You may close this tab and return to DeepSeek Harness.</p>` +
                `</body></html>`
          );
        } else {
          res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
          res.end(
            isZh
              ? `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><title>Codex 授权失败</title></head>` +
                `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:64px auto;padding:24px;line-height:1.6">` +
                `<h2 style="color:#b91c1c;margin-top:0">远端主机「${escapeHtml(host.name)}」Codex 授权未完成</h2>` +
                `<p>${escapeHtml(result?.error || '请返回 DeepSeek Harness 重试')}</p>` +
                `</body></html>`
              : `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><title>Codex Authorization Failed</title></head>` +
                `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:64px auto;padding:24px;line-height:1.6">` +
                `<h2 style="color:#b91c1c;margin-top:0">Codex authorization failed on "${escapeHtml(host.name)}"</h2>` +
                `<p>${escapeHtml(result?.error || 'Please return to DeepSeek Harness and try again.')}</p>` +
                `</body></html>`
          );
        }
      } catch (err) {
        handled = false;
        logger?.warn?.('[dsh-agent-bridge] SSH Codex local relay error:', err);
        res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
        res.end(
          isZh
            ? `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><title>回调转发失败</title></head>` +
              `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:64px auto;padding:24px;line-height:1.6">` +
              `<h2 style="color:#b91c1c;margin-top:0">远端回调转发失败</h2>` +
              `<p>${escapeHtml(err?.message || String(err))}</p>` +
              `<p>您也可以复制地址栏中的完整 URL，粘贴回 DeepSeek Harness 设置页手动提交。</p>` +
              `</body></html>`
            : `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><title>Callback Relay Failed</title></head>` +
              `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:64px auto;padding:24px;line-height:1.6">` +
              `<h2 style="color:#b91c1c;margin-top:0">Remote callback relay failed</h2>` +
              `<p>${escapeHtml(err?.message || String(err))}</p>` +
              `<p>You can copy the full URL from your browser address bar and paste it into DeepSeek Harness settings manually.</p>` +
              `</body></html>`
        );
      }
    });

    server.once('error', () => {
      resolve(null);
    });
    server.listen(port, '127.0.0.1', () => {
      server.unref?.();
      resolve(server);
    });
  });
}

export function extractOAuthUrl(text) {
  if (!text) return null;
  const googleMatch = text.match(/https:\/\/accounts\.google\.com\/[^\s"'<>]+/i);
  if (googleMatch) return googleMatch[0].replace(/[).,;]+$/, '');
  const genericMatch = text.match(/https:\/\/[^\s"'<>]+oauth[^\s"'<>]*/i);
  if (genericMatch) return genericMatch[0].replace(/[).,;]+$/, '');
  const anyHttps = text.match(/https:\/\/[^\s"'<>]{20,}/i);
  if (anyHttps) return anyHttps[0].replace(/[).,;]+$/, '');
  return null;
}

export function extractAccountEmail(text) {
  if (!text) return null;
  const m = text.match(/\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/);
  if (!m) return null;
  const email = m[1];
  // Avoid matching example/client_id domains
  if (email.endsWith('.apps.googleusercontent.com') || email.endsWith('.gserviceaccount.com')) {
    return null;
  }
  return email;
}

function canonicalizeLocalPath(p) {
  const abs = path.resolve(String(p || ''));
  try {
    if (fs.existsSync(abs)) {
      return fs.realpathSync(abs);
    }
    const parent = path.dirname(abs);
    if (fs.existsSync(parent)) {
      return path.join(fs.realpathSync(parent), path.basename(abs));
    }
  } catch {}
  return abs;
}

function isStrictSubpath(targetPath, rootPath) {
  if (!targetPath || !rootPath) return false;
  const canonTarget = canonicalizeLocalPath(targetPath);
  const canonRoot = canonicalizeLocalPath(rootPath);
  const rel = path.relative(canonRoot, canonTarget);
  return Boolean(rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function writeLocalManagedMarker(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const markerFile = path.join(dirPath, AUTH_MANAGED_MARKER);
    if (!fs.existsSync(markerFile)) {
      fs.writeFileSync(markerFile, 'managedBy=dsh-agent-bridge\n', 'utf8');
    }
  } catch {}
}

/**
 * Only allow recursive removal on logout for local directories strictly inside
 * this plugin's managed `authRoot`, OR strictly inside a configured `extraManagedRoot`
 * (custom `localCacheRoot`) that carries our `.dsh-bridge-auth-managed` marker.
 * Never recursively delete external/custom/shared directories (e.g. ~/.gemini or ~/.codex).
 */
export function isSafeRemovableLocalAuthDir(authDir, authRoot, { extraManagedRoot = '' } = {}) {
  if (!authDir || !authRoot) return false;
  try {
    const stat = fs.existsSync(authDir) ? fs.lstatSync(authDir) : null;
    if (stat?.isSymbolicLink()) return false;
  } catch {
    return false;
  }
  if (isStrictSubpath(authDir, authRoot)) {
    return true;
  }
  if (extraManagedRoot && isStrictSubpath(authDir, extraManagedRoot)) {
    try {
      return fs.existsSync(path.join(authDir, AUTH_MANAGED_MARKER));
    } catch {
      return false;
    }
  }
  return false;
}

function hasNonMarkerFiles(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return false;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name === AUTH_MANAGED_MARKER) continue;
      if (ent.isFile() || ent.isSymbolicLink()) return true;
      if (ent.isDirectory()) stack.push(path.join(cur, ent.name));
    }
  }
  return false;
}

/**
 * Safely copy an existing local engine auth/cache directory to a new target path.
 * Never deletes the source directory (keeps it as a backup) and refuses to overwrite
 * an already-populated target directory so switching back and forth is lossless.
 */
export function migrateLocalAuthDirectory(sourceDir, targetDir, { markManaged = true, logger = console } = {}) {
  const src = path.resolve(String(sourceDir || ''));
  const dst = path.resolve(String(targetDir || ''));
  const norm = (p) => (process.platform === 'win32' ? canonicalizeLocalPath(p).toLowerCase() : canonicalizeLocalPath(p));
  const normSrc = norm(src);
  const normDst = norm(dst);

  if (!src || !dst || normSrc === normDst) {
    return { ok: true, skipped: true, reason: 'same_path', from: src, to: dst, copiedFiles: 0, copiedBytes: 0, warnings: [] };
  }

  const sep = process.platform === 'win32' ? '\\' : '/';
  if (normDst.startsWith(normSrc + sep) || normSrc.startsWith(normDst + sep)) {
    throw new Error(`目标目录与原目录不能互相嵌套：${src} -> ${dst}`);
  }

  if (!fs.existsSync(src) || !hasNonMarkerFiles(src)) {
    fs.mkdirSync(dst, { recursive: true });
    if (markManaged) writeLocalManagedMarker(dst);
    return { ok: true, skipped: true, reason: 'source_empty', from: src, to: dst, copiedFiles: 0, copiedBytes: 0, warnings: [] };
  }

  if (fs.existsSync(dst) && hasNonMarkerFiles(dst)) {
    if (markManaged && !fs.existsSync(path.join(dst, AUTH_MANAGED_MARKER))) {
      // Do not stamp managed marker onto a pre-existing user directory we didn't populate
    }
    return { ok: true, skipped: true, reason: 'target_non_empty', from: src, to: dst, copiedFiles: 0, copiedBytes: 0, warnings: [] };
  }

  fs.mkdirSync(dst, { recursive: true });
  let copiedFiles = 0;
  let copiedBytes = 0;
  const warnings = [];

  const walkCopy = (curSrc, curDst) => {
    let entries = [];
    try {
      entries = fs.readdirSync(curSrc, { withFileTypes: true });
    } catch (err) {
      warnings.push(`跳过不可读目录 ${curSrc}: ${err?.message || err}`);
      return;
    }
    for (const ent of entries) {
      if (ent.name === AUTH_MANAGED_MARKER) continue;
      const fromPath = path.join(curSrc, ent.name);
      const toPath = path.join(curDst, ent.name);
      try {
        if (ent.isDirectory()) {
          fs.mkdirSync(toPath, { recursive: true });
          walkCopy(fromPath, toPath);
        } else if (ent.isFile()) {
          fs.copyFileSync(fromPath, toPath);
          copiedFiles++;
          try {
            copiedBytes += fs.statSync(toPath).size;
          } catch {}
        } else if (ent.isSymbolicLink()) {
          const linkTarget = fs.readlinkSync(fromPath);
          try {
            fs.symlinkSync(linkTarget, toPath);
            copiedFiles++;
          } catch (symErr) {
            warnings.push(`跳过符号链接 ${fromPath}: ${symErr?.message || symErr}`);
          }
        }
      } catch (err) {
        warnings.push(`跳过文件 ${path.relative(src, fromPath)}: ${err?.message || err}`);
        logger?.warn?.(`[dsh-agent-bridge] migrate skip ${fromPath}: ${err?.message || err}`);
      }
    }
  };

  walkCopy(src, dst);
  if (markManaged) writeLocalManagedMarker(dst);
  return {
    ok: true,
    skipped: false,
    reason: 'copied',
    from: src,
    to: dst,
    copiedFiles,
    copiedBytes,
    warnings,
  };
}

async function removeDirWithRetry(dirPath, attempts = 5) {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 200 * (i + 1)));
    }
  }
}

export class AuthManager {
  constructor({ store, hostRunner, logger = console }) {
    this.store = store;
    this.hostRunner = hostRunner;
    this.logger = logger;
    this.disposed = false;
    this.pendingLoginStarts = new Set();
    this.pendingCleanups = new Set();
    this.flows = new Map(); // flowId -> flowState
  }

  getActiveFlow(hostId, engine = 'antigravity') {
    for (const flow of this.flows.values()) {
      if (flow.hostId === hostId && flow.engine === engine && !flow.finished) {
        return {
          flowId: flow.id,
          hostId: flow.hostId,
          engine: flow.engine,
          kind: flow.kind || 'oauth_callback',
          authUrl: flow.authUrl || null,
          verificationUrl: flow.verificationUrl || null,
          userCode: flow.userCode || null,
          loginId: flow.loginId || null,
          localRelayActive: Boolean(flow.localRelay),
          error: flow.error || null,
          startedAt: flow.startedAt,
        };
      }
    }
    return null;
  }

  getAuthStatus(host, engine = 'antigravity') {
    const rec = this.store.getAuthRecord(host.id, engine);
    const authDir = this.store.getAuthDirForHost(host, engine);
    const activeFlow = this.getActiveFlow(host.id, engine);
    const localInfo = host.type === 'local' ? inspectLocalAuthDir(authDir) : null;
    return {
      hostId: host.id,
      engine,
      status: activeFlow ? 'pending' : rec.status,
      loggedIn: rec.status === 'logged_in',
      account: rec.account,
      loggedInAt: rec.loggedInAt,
      loggedOutAt: rec.loggedOutAt,
      authDir,
      hasIsolatedFiles: localInfo ? localInfo.fileCount > 0 : null,
      activeFlow,
    };
  }

  isAuthorizedForRun(host, engine = 'antigravity') {
    const rec = this.store.getAuthRecord(host.id, engine);
    return rec.status === 'logged_in';
  }

  _cleanupFlow(flowId, { kill = true } = {}) {
    const flow = this.flows.get(flowId);
    if (!flow) return;
    this.flows.delete(flowId);
    flow.finished = true;
    if (flow.ttlTimer) clearTimeout(flow.ttlTimer);
    if (kill) flow.resolveCompletion?.({ ok: false, error: '登录已取消' });
    const tasks = [];
    if (flow.localRelay) {
      const relay = flow.localRelay;
      flow.localRelay = null;
      tasks.push(new Promise((resolve) => {
        relay.close(resolve);
        if (kill) relay.closeAllConnections?.();
      }));
    }
    if (flow.codexClient) {
      const client = flow.codexClient;
      flow.codexClient = null;
      tasks.push((async () => {
        try {
          if (kill && flow.loginId) await client.cancelLogin(flow.loginId);
        } finally {
          await client.dispose();
        }
      })());
    }
    if (kill && flow.proc && flow.proc.exitCode === null && flow.proc.signalCode === null && flow.proc.pid) {
      tasks.push(new Promise((resolve) => {
        flow.proc.once('close', resolve);
        killProcessTree(flow.proc);
      }));
    }
    const cleanup = Promise.allSettled(tasks).then(() => this.pendingCleanups.delete(cleanup));
    this.pendingCleanups.add(cleanup);
    return cleanup;
  }

  cancelFlowsForHost(hostId, engine = 'antigravity') {
    for (const [id, flow] of [...this.flows.entries()]) {
      if (flow.hostId === hostId && flow.engine === engine) {
        this._cleanupFlow(id, { kill: true });
      }
    }
  }

  cancelLogin(flowId) {
    if (!this.flows.has(flowId)) return false;
    this._cleanupFlow(flowId, { kill: true });
    return true;
  }

  async _startCodexLogin(host, { method = 'oauth', apiKey = '', onAuthChanged = null } = {}) {
    const hostId = host.id;
    const engine = 'codex';
    this.cancelFlowsForHost(hostId, engine);

    const authDir = this.store.getAuthDirForHost(host, engine);
    if (host.type === 'local') {
      fs.mkdirSync(authDir, { recursive: true });
      const customRoot = this.store.getStorageConfig?.().localCacheRoot
        ? this.store.getStorageConfig().effectiveLocalCacheRoot
        : '';
      if (isStrictSubpath(authDir, this.store.authRoot) || (customRoot && isStrictSubpath(authDir, customRoot))) {
        writeLocalManagedMarker(authDir);
      }
    }

    const engineConfig = this.store.getEngineConfig(engine);
    const spec = this.hostRunner.buildCodexSpawnSpec({
      host,
      engineConfig,
      authDir,
      subcommand: ['app-server'],
    });
    const client = new CodexAppServerClient({
      command: spec.command,
      args: spec.args,
      env: spec.env,
      label: `codex-login:${host.name}`,
      logger: this.logger,
    });

    const formatCodexAccount = (accRes) => {
      const acc = accRes?.account;
      if (!acc) return null;
      if (acc.type === 'chatgpt') {
        const plan = acc.planType ? ` (${acc.planType})` : '';
        return acc.email ? `${acc.email}${plan}` : `ChatGPT${plan}`;
      }
      if (acc.type === 'apiKey') return 'OpenAI API Key';
      return acc.email || acc.type || null;
    };

    // Fast path: API Key login (completes synchronously)
    if (method === 'apiKey') {
      const cleanKey = String(apiKey || '').trim();
      if (!cleanKey) {
        throw new Error('请输入 OpenAI API Key');
      }
      try {
        await client.ensureStarted();
        if (this.disposed) throw new Error('AuthManager disposed');
        await client.startLogin({ type: 'apiKey', apiKey: cleanKey });
        const accRes = await client.readAccount().catch(() => null);
        if (this.disposed) throw new Error('AuthManager disposed');
        const account = formatCodexAccount(accRes) || 'OpenAI API Key';
        const updated = this.store.setAuthRecord(hostId, engine, {
          status: 'logged_in',
          account,
          loggedInAt: new Date().toISOString(),
          loggedOutAt: null,
        });
        if (typeof onAuthChanged === 'function') {
          try { await onAuthChanged(hostId, engine, 'logged_in'); } catch {}
        }
        return {
          completed: true,
          kind: 'api_key',
          hostId,
          engine,
          auth: updated,
        };
      } finally {
        await client.dispose();
      }
    }

    const isDevice = method === 'device';
    let startRes;
    try {
      await client.ensureStarted();
      if (this.disposed) throw new Error('AuthManager disposed');
      startRes = await client.startLogin(isDevice ? { type: 'chatgptDeviceCode' } : { type: 'chatgpt' });
    } catch (err) {
      await client.dispose();
      throw err;
    }

    if (isDevice) {
      if (!startRes?.verificationUrl || !startRes?.userCode || !startRes?.loginId) {
        await client.dispose();
        throw new Error(`Codex Device Auth 未返回验证码：${JSON.stringify(startRes || {})}`);
      }
    } else if (!startRes?.authUrl || !startRes?.loginId) {
      await client.dispose();
      throw new Error(`Codex ChatGPT OAuth 未返回授权链接：${JSON.stringify(startRes || {})}`);
    }

    const flowId = `auth-${crypto.randomBytes(8).toString('hex')}`;
    let resolveCompletion;
    const completionPromise = new Promise((resolve) => {
      resolveCompletion = resolve;
    });

    const flow = {
      id: flowId,
      hostId,
      engine,
      kind: isDevice ? 'device_code' : 'chatgpt_oauth',
      authDir,
      codexClient: client,
      loginId: startRes.loginId,
      verificationUrl: isDevice ? startRes.verificationUrl : null,
      userCode: isDevice ? startRes.userCode : null,
      authUrl: isDevice ? startRes.verificationUrl : startRes.authUrl,
      redirectUri: isDevice ? null : extractCodexRedirectUri(startRes.authUrl),
      localRelay: null,
      error: null,
      startedAt: new Date().toISOString(),
      finished: false,
      completionPromise,
      resolveCompletion,
      ttlTimer: null,
    };

    if (!this.disposed && !isDevice && host.type === 'ssh') {
      flow.localRelay = await startLocalSshCallbackRelay({
        host,
        flow,
        logger: this.logger,
      });
    }

    this.flows.set(flowId, flow);
    if (this.disposed) {
      await this._cleanupFlow(flowId);
      throw new Error('AuthManager disposed');
    }

    flow.ttlTimer = setTimeout(() => {
      flow.resolveCompletion?.({ ok: false, error: '登录超时已过期' });
      this._cleanupFlow(flowId, { kill: true });
    }, FLOW_TTL_MS);
    flow.ttlTimer.unref?.();

    // Listen for automatic server-side completion notification once OAuth or device code completes
    client.notificationListener = (notifMethod, params) => {
      if (notifMethod !== 'account/login/completed') return;
      if (params?.loginId && params.loginId !== flow.loginId) return;
      if (flow.finished) return;

      if (params?.success) {
        (async () => {
          try {
            const accRes = await client.readAccount().catch(() => null);
            if (flow.finished || this.disposed) return;
            const account = formatCodexAccount(accRes) || 'ChatGPT';
            const updated = this.store.setAuthRecord(hostId, engine, {
              status: 'logged_in',
              account,
              loggedInAt: new Date().toISOString(),
              loggedOutAt: null,
            });
            this._cleanupFlow(flowId, { kill: false });
            if (typeof onAuthChanged === 'function') {
              try { await onAuthChanged(hostId, engine, 'logged_in'); } catch {}
            }
            flow.resolveCompletion?.({ ok: true, auth: updated });
          } catch (err) {
            this.logger?.warn?.('[dsh-agent-bridge] Codex login completion finalize error:', err);
            this._cleanupFlow(flowId, { kill: false });
            flow.resolveCompletion?.({ ok: false, error: err?.message || String(err) });
          }
        })();
      } else {
        flow.error = params?.error || (isDevice ? 'Codex 设备码授权未成功，请重试' : 'Codex 浏览器授权未成功，请重试');
        this._cleanupFlow(flowId, { kill: false });
        flow.resolveCompletion?.({ ok: false, error: flow.error });
      }
    };

    return {
      flowId,
      hostId,
      engine,
      kind: flow.kind,
      verificationUrl: flow.verificationUrl,
      userCode: flow.userCode,
      authUrl: flow.authUrl,
      loginId: flow.loginId,
      localRelayActive: Boolean(flow.localRelay),
      authDir,
      startedAt: flow.startedAt,
    };
  }

  async startLogin(hostId, engine = 'antigravity', options = {}) {
    if (this.disposed) throw new Error('AuthManager disposed');
    const host = this.store.getHost(hostId);
    if (!host) throw new Error(`未知主机：${hostId}`);
    if (engine === 'codex') {
      const start = this._startCodexLogin(host, options);
      this.pendingLoginStarts.add(start);
      try {
        return await start;
      } finally {
        this.pendingLoginStarts.delete(start);
      }
    }
    if (engine !== 'antigravity') {
      throw new Error(`不支持的引擎：${engine}`);
    }

    this.cancelFlowsForHost(hostId, engine);

    const authDir = this.store.getAuthDirForHost(host, engine);
    if (host.type === 'local') {
      fs.mkdirSync(authDir, { recursive: true });
      const customRoot = this.store.getStorageConfig?.().localCacheRoot
        ? this.store.getStorageConfig().effectiveLocalCacheRoot
        : '';
      if (isStrictSubpath(authDir, this.store.authRoot) || (customRoot && isStrictSubpath(authDir, customRoot))) {
        writeLocalManagedMarker(authDir);
      }
    }

    const engineConfig = this.store.getEngineConfig(engine);
    const spec = this.hostRunner.buildAcpSpawnSpec({
      host,
      engineConfig,
      authDir,
      engine,
      login: true,
    });

    const proc = spawn(spec.command, spec.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: spec.env,
      windowsHide: true,
    });

    const flowId = `auth-${crypto.randomBytes(8).toString('hex')}`;
    const flow = {
      id: flowId,
      hostId,
      engine,
      authDir,
      proc,
      stdout: '',
      stderr: '',
      authUrl: null,
      startedAt: new Date().toISOString(),
      finished: false,
      exitCode: null,
      exitSignal: null,
      exitWaiters: [],
      ttlTimer: null,
    };

    flow.ttlTimer = setTimeout(() => {
      this._cleanupFlow(flowId, { kill: true });
    }, FLOW_TTL_MS);
    flow.ttlTimer.unref?.();

    this.flows.set(flowId, flow);

    const notifyExit = (code, signal, err) => {
      flow.finished = true;
      flow.exitCode = code;
      flow.exitSignal = signal;
      flow.spawnError = err || null;
      const waiters = flow.exitWaiters.splice(0);
      for (const resolve of waiters) resolve({ code, signal, err });
    };

    proc.once('exit', (code, signal) => notifyExit(code, signal, null));
    proc.once('error', (err) => notifyExit(-1, null, err));

    const urlResult = await new Promise((resolve, reject) => {
      let settled = false;
      const finishOk = (url) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        flow.authUrl = url;
        resolve(url);
      };
      const finishErr = (msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this._cleanupFlow(flowId, { kill: true });
        reject(new Error(msg));
      };

      const checkOutput = () => {
        const combined = `${flow.stdout}\n${flow.stderr}`;
        const url = extractOAuthUrl(combined);
        if (url) finishOk(url);
      };

      proc.stdout?.on('data', (chunk) => {
        flow.stdout += chunk.toString('utf8');
        if (flow.stdout.length > 65536) flow.stdout = flow.stdout.slice(-32768);
        checkOutput();
      });
      proc.stderr?.on('data', (chunk) => {
        flow.stderr += chunk.toString('utf8');
        if (flow.stderr.length > 65536) flow.stderr = flow.stderr.slice(-32768);
        checkOutput();
      });

      proc.once('exit', (code) => {
        if (!settled) {
          const detail = `${flow.stderr}\n${flow.stdout}`.trim().slice(-500);
          finishErr(`登录进程提前退出 (code=${code})${detail ? `：${detail}` : ''}`);
        }
      });
      proc.once('error', (err) => {
        if (!settled) {
          finishErr(`启动登录进程失败：${err?.message || String(err)}`);
        }
      });

      const timer = setTimeout(() => {
        const detail = `${flow.stderr}\n${flow.stdout}`.trim().slice(-400);
        finishErr(`等待 OAuth 授权链接超时（${URL_WAIT_TIMEOUT_MS / 1000}s）${detail ? `：${detail}` : ''}`);
      }, URL_WAIT_TIMEOUT_MS);
    });

    return {
      flowId,
      hostId,
      engine,
      authUrl: urlResult,
      authDir,
      startedAt: flow.startedAt,
    };
  }

  async submitLogin(flowId, codeOrUrl, onAuthChanged = null) {
    const flow = this.flows.get(flowId);
    if (!flow) {
      throw new Error('登录会话不存在或已过期，请重新点击「登录」发起新的授权链接。');
    }

    // Codex ChatGPT OAuth callback replay (for SSH remote hosts or mobile browsers)
    if (flow.kind === 'chatgpt_oauth') {
      const host = this.store.getHost(flow.hostId);
      if (!host) throw new Error(`未知主机：${flow.hostId}`);
      const targetUrl = buildCodexCallbackReplayUrl(flow.redirectUri, codeOrUrl, getOAuthState(flow.authUrl));
      if (host.type === 'local') {
        await replayLocalLoopbackCallback(targetUrl);
      } else {
        await replayRemoteLoopbackCallback(host, targetUrl);
      }

      const result = await waitForLoginCompletion(flow, 25000, '等待 Codex 校验回调超时，请重试');
      if (!result?.ok) {
        throw new Error(result?.error || 'Codex 登录未完成，请重新发起登录');
      }
      if (typeof onAuthChanged === 'function') {
        try { await onAuthChanged(flow.hostId, flow.engine, 'logged_in'); } catch {}
      }
      return {
        ok: true,
        hostId: flow.hostId,
        engine: flow.engine,
        auth: result.auth || this.store.getAuthRecord(flow.hostId, flow.engine),
      };
    }

    if (flow.finished || flow.proc.exitCode !== null) {
      const detail = `${flow.stderr}\n${flow.stdout}`.trim().slice(-400);
      this._cleanupFlow(flowId, { kill: false });
      throw new Error(`登录进程已提前结束${detail ? `：${detail}` : ''}，请重新发起登录。`);
    }

    const trimmed = String(codeOrUrl || '').trim();
    if (!trimmed) {
      throw new Error('请粘贴完整的回调 URL 或授权码');
    }
    if (/[\r\n]/.test(trimmed)) {
      throw new Error('回调内容不能包含换行符');
    }

    const beforeLen = flow.stdout.length + flow.stderr.length;
    try {
      flow.proc.stdin.write(`${trimmed}\n`);
    } catch (err) {
      this._cleanupFlow(flowId, { kill: true });
      throw new Error(`写入授权码失败：${err?.message || String(err)}`);
    }

    const exitRes = await new Promise((resolve) => {
      if (flow.finished) {
        resolve({ code: flow.exitCode, signal: flow.exitSignal, err: flow.spawnError, timedOut: false });
        return;
      }
      const timer = setTimeout(() => {
        resolve({ code: -1, signal: null, err: null, timedOut: true });
      }, SUBMIT_WAIT_TIMEOUT_MS);
      flow.exitWaiters.push((info) => {
        clearTimeout(timer);
        resolve({ ...info, timedOut: false });
      });
    });

    const combined = `${flow.stdout}\n${flow.stderr}`.trim();
    const recent = combined.slice(Math.max(0, beforeLen - 120)).trim();

    if (exitRes.timedOut) {
      this._cleanupFlow(flowId, { kill: true });
      throw new Error(`等待 CLI 完成授权确认超时（${SUBMIT_WAIT_TIMEOUT_MS / 1000}s），请检查代理或网络连通性。${recent ? `\n输出：${recent.slice(-300)}` : ''}`);
    }

    this._cleanupFlow(flowId, { kill: false });

    if (exitRes.code !== 0) {
      throw new Error(`登录未成功 (exit=${exitRes.code})${recent ? `：${recent.slice(-400)}` : ''}`);
    }

    const account = extractAccountEmail(combined);
    const updated = this.store.setAuthRecord(flow.hostId, flow.engine, {
      status: 'logged_in',
      account,
      loggedInAt: new Date().toISOString(),
      loggedOutAt: null,
    });

    if (typeof onAuthChanged === 'function') {
      try {
        await onAuthChanged(flow.hostId, flow.engine, 'logged_in');
      } catch (err) {
        this.logger?.warn?.('[dsh-agent-bridge] onAuthChanged hook error:', err);
      }
    }

    return {
      ok: true,
      hostId: flow.hostId,
      engine: flow.engine,
      auth: updated,
      output: recent.slice(-400),
    };
  }

  async logout(hostId, engine = 'antigravity', onDisposeClient = null) {
    const host = this.store.getHost(hostId);
    if (!host) throw new Error(`未知主机：${hostId}`);

    this.cancelFlowsForHost(hostId, engine);

    if (typeof onDisposeClient === 'function') {
      try {
        await onDisposeClient(hostId, engine);
      } catch (err) {
        this.logger?.warn?.('[dsh-agent-bridge] dispose client during logout failed:', err);
      }
    }

    const authDir = this.store.getAuthDirForHost(host, engine);
    let cleanupWarning = null;

    if (host.type === 'local') {
      // Strictly remove only managed isolated directories inside `store.authRoot`
      // or managed subdirs inside a configured `localCacheRoot` (with `.dsh-bridge-auth-managed`);
      // never recursively delete external/custom directories (e.g. ~/.gemini or user paths).
      const storageCfg = this.store.getStorageConfig?.();
      const extraManagedRoot = storageCfg?.localCacheRoot ? storageCfg.effectiveLocalCacheRoot : '';
      if (isSafeRemovableLocalAuthDir(authDir, this.store.authRoot, { extraManagedRoot })) {
        try {
          await removeDirWithRetry(authDir);
        } catch (err) {
          cleanupWarning = `清理本机隔离目录部分失败：${err?.message || err}`;
        }
      } else {
        cleanupWarning = `已保留外部/自定义凭证目录（仅自动清理受管隔离目录）：${authDir}`;
      }
    } else {
      const remoteRes = await this.hostRunner.removeRemoteAuthDir({
        host,
        remoteAuthDir: authDir,
      });
      if (!remoteRes.ok) {
        cleanupWarning = remoteRes.error;
      }
    }

    const updated = this.store.setAuthRecord(hostId, engine, {
      status: 'logged_out',
      account: null,
      loggedOutAt: new Date().toISOString(),
    });

    this.store.deleteLinksForHost(hostId, engine);

    return {
      ok: true,
      hostId,
      engine,
      auth: updated,
      warning: cleanupWarning,
    };
  }

  async dispose() {
    this.disposed = true;
    for (const id of [...this.flows.keys()]) {
      this._cleanupFlow(id, { kill: true });
    }
    await Promise.allSettled([...this.pendingLoginStarts, ...this.pendingCleanups]);
  }
}
