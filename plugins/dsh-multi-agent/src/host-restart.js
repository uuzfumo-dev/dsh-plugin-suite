import { spawn } from 'node:child_process';
import fs from 'node:fs';
import inspector from 'node:inspector';
import path from 'node:path';

export const RESTART_HEADER_NAME = 'x-dsh-bridge-restart';
export const RESTART_HEADER_VALUE = '1';

const PROXY_FORWARD_HEADERS = [
  'forwarded',
  'x-forwarded-for',
  'x-real-ip',
  'x-forwarded-host',
];

let restartScheduled = false;

export function isRestartScheduled() {
  return restartScheduled;
}

function normalizePort(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return 0;
  return n;
}

/**
 * Parse authority string like `127.0.0.1:3080`, `[::1]:3080`, `myhost.ts.net:8444`, or `localhost`.
 */
export function parseHostAuthority(raw, defaultScheme = '') {
  const text = String(raw || '').trim().toLowerCase();
  if (!text) return null;
  // Reject whitespace, slashes, credentials, or multiple hosts
  if (/[\s/@\\,]/.test(text)) return null;

  let hostname = '';
  let port = '';

  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close <= 1) return null;
    hostname = text.slice(1, close);
    const rest = text.slice(close + 1);
    if (rest) {
      if (!rest.startsWith(':')) return null;
      const p = normalizePort(rest.slice(1));
      if (!p) return null;
      port = String(p);
    }
  } else {
    const firstColon = text.indexOf(':');
    const lastColon = text.lastIndexOf(':');
    if (firstColon !== lastColon) {
      // Bare IPv6 address without brackets (e.g. ::1)
      hostname = text;
    } else if (firstColon > 0) {
      hostname = text.slice(0, firstColon);
      const p = normalizePort(text.slice(firstColon + 1));
      if (!p) return null;
      port = String(p);
    } else if (firstColon === 0) {
      return null;
    } else {
      hostname = text;
    }
  }

  if (!hostname) return null;

  // Strip scheme-default port when comparing against URL origins
  const scheme = String(defaultScheme || '').toLowerCase();
  if ((scheme === 'http:' && port === '80') || (scheme === 'https:' && port === '443')) {
    port = '';
  }

  const hostDisplay = hostname.includes(':') ? `[${hostname}]` : hostname;
  const authority = port ? `${hostDisplay}:${port}` : hostDisplay;
  return { authority, hostname, port };
}

export function isLoopbackHostname(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0:0:0:0:0:0:0:1' ||
    h.endsWith('.localhost')
  );
}

/**
 * Parse DSH Web CLI arguments (`--port`, `--host`, `--trusted-host`, `--public-url`).
 */
export function parseDshCliArgs(argv = process.argv, env = process.env) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  let listenPort = 0;
  let bindHost = '127.0.0.1';
  const trustedAuthorities = new Set();
  const trustedHostnames = new Set();
  const trustedHosts = new Set();
  const publicOrigins = new Set();

  const addTrustedHost = (raw) => {
    const parsed = parseHostAuthority(raw);
    if (!parsed) return;
    trustedHosts.add(parsed.authority);
    if (parsed.port) {
      trustedAuthorities.add(parsed.authority);
    } else {
      trustedHostnames.add(parsed.hostname);
      trustedAuthorities.add(parsed.authority);
    }
  };

  const addPublicUrl = (raw) => {
    try {
      const u = new URL(String(raw || '').trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      const parsed = parseHostAuthority(u.host, u.protocol);
      if (!parsed) return;
      publicOrigins.add(u.origin);
      trustedAuthorities.add(parsed.authority);
      if (!parsed.port) trustedHostnames.add(parsed.hostname);
    } catch {}
  };

  const takeValue = (i, flagWithEq) => {
    if (flagWithEq !== null) return { val: flagWithEq, nextIndex: i };
    if (i + 1 < args.length) return { val: String(args[i + 1] ?? ''), nextIndex: i + 1 };
    return { val: '', nextIndex: i };
  };

  for (let i = 0; i < args.length; i++) {
    const token = String(args[i] ?? '');
    let flag = token;
    let eqVal = null;
    const eqIdx = token.indexOf('=');
    if (eqIdx > 0 && token.startsWith('-')) {
      flag = token.slice(0, eqIdx);
      eqVal = token.slice(eqIdx + 1);
    }

    if (flag === '--port' || flag === '-p') {
      const { val, nextIndex } = takeValue(i, eqVal);
      i = nextIndex;
      const p = normalizePort(val);
      if (p) listenPort = p;
    } else if (flag === '--host' || flag === '-H') {
      const { val, nextIndex } = takeValue(i, eqVal);
      i = nextIndex;
      if (val.trim()) bindHost = val.trim();
    } else if (flag === '--trusted-host') {
      const { val, nextIndex } = takeValue(i, eqVal);
      i = nextIndex;
      addTrustedHost(val);
    } else if (flag === '--public-url') {
      const { val, nextIndex } = takeValue(i, eqVal);
      i = nextIndex;
      addPublicUrl(val);
    }
  }

  if (!listenPort) {
    listenPort = normalizePort(env?.DSH_PORT) || normalizePort(env?.PORT) || 3080;
  }

  return {
    listenPort,
    bindHost,
    trustedAuthorities,
    trustedHostnames,
    trustedHosts,
    publicOrigins,
  };
}

function defaultReadParentComm(ppid) {
  if (process.platform !== 'linux') return '';
  if (!Number.isInteger(ppid) || ppid <= 0) return '';
  try {
    return fs.readFileSync(`/proc/${ppid}/comm`, 'utf8').trim();
  } catch {
    return '';
  }
}

function hasDebugFlag(list) {
  return (list || []).some((arg) => /^--(inspect|debug)(-brk|-wait)?(=|$)/.test(String(arg || '').trim()));
}

function hasDebugNodeOptions(nodeOptions) {
  return /(?:^|\s)--(inspect|debug)(-brk|-wait)?(?:=|\s|$)/.test(String(nodeOptions || ''));
}

/**
 * Guardrail 2a — Environment anti-suicide check.
 * Disables in-process restart under Electron Desktop, Node inspector/debugger,
 * systemd-supervised main processes (2-signal check), or missing script entrypoint.
 */
export function detectHostRestartCapability({
  versions = process.versions,
  execPath = process.execPath,
  argv = process.argv,
  execArgv = process.execArgv,
  env = process.env,
  pid = process.pid,
  ppid = process.ppid,
  isTTY = Boolean(process.stdin?.isTTY),
  platform = process.platform,
  inspectorUrl = undefined,
  readParentComm = defaultReadParentComm,
  fileExists = fs.existsSync,
} = {}) {
  const execBase = path.basename(String(execPath || ''));

  // 1. Electron Desktop app
  if (versions?.electron || /deepseek[\s_-]*harness/i.test(execBase)) {
    return {
      supported: false,
      reason: 'electron',
      message: 'In-app restart is unavailable in the desktop app; quit and reopen the app.',
    };
  }

  // 2. Active Node debugger / inspector
  const liveInspector = inspectorUrl !== undefined ? inspectorUrl : (() => {
    try {
      return inspector.url();
    } catch {
      return undefined;
    }
  })();
  if (liveInspector || hasDebugFlag(execArgv) || hasDebugNodeOptions(env?.NODE_OPTIONS)) {
    return {
      supported: false,
      reason: 'debugger',
      message: 'In-app restart is disabled while a Node debugger (--inspect/--debug) is attached.',
    };
  }

  // 3. systemd supervised service (two-signal check so interactive shells inheriting INVOCATION_ID aren't falsely blocked)
  const hasSystemdEnv = Boolean(env?.INVOCATION_ID || env?.JOURNAL_STREAM);
  if (platform !== 'win32' && hasSystemdEnv) {
    const parentComm = String(readParentComm?.(ppid) || '').trim();
    if (ppid === 1 || parentComm === 'systemd') {
      return {
        supported: false,
        reason: 'systemd',
        message: 'Managed by systemd; restart DSH with systemctl restart.',
      };
    }
  }

  if (pid === 1 || fileExists('/.dockerenv')) {
    return { supported: false, reason: 'container', message: 'Running in a container; restart DSH via your container manager.' };
  }
  const supervisorVars = ['PM2_HOME', 'pm_id', 'LAUNCH_JOB_LABEL', 'NODEMON'];
  if (platform === 'win32') {
    supervisorVars.push('SERVICE_NAME', 'SERVICE_ID', 'WINSW_SERVICE_ID', 'WINSW_SERVICE_NAME', 'NSSM_SERVICE_NAME');
  }
  const windowsServiceSession = platform === 'win32' && /^services$/i.test(env?.SESSIONNAME || '');
  if (windowsServiceSession || supervisorVars.some((key) => Boolean(env?.[key]))) {
    return { supported: false, reason: 'supervisor', message: 'Managed by a process supervisor; restart DSH through your supervisor.' };
  }
  if (isTTY && !env?.DSH_BRIDGE_ALLOW_TTY_RESTART) {
    return { supported: false, reason: 'tty', message: 'In-app restart is unavailable in an interactive terminal; restart DSH from the terminal.' };
  }

  // 4. Valid script entrypoint
  const entry = Array.isArray(argv) ? String(argv[1] || '').trim() : '';
  if (!entry || entry.startsWith('-') || !fileExists(entry)) {
    return {
      supported: false,
      reason: 'missing_entrypoint',
      message: 'Could not locate the DSH startup entrypoint; restart manually.',
    };
  }

  const cli = parseDshCliArgs(argv, env);
  return {
    supported: true,
    reason: 'ok',
    message: '',
    listenPort: cli.listenPort,
    bindHost: cli.bindHost,
  };
}

function getHeaderCaseInsensitive(request, name) {
  const headers = request?.headers;
  if (!headers) return '';
  if (typeof headers.get === 'function') {
    return String(headers.get(name) ?? '').trim();
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return String(Array.isArray(v) ? v[0] : (v ?? '')).trim();
    }
  }
  return '';
}

function extractForwardedHost(request) {
  const xfh = getHeaderCaseInsensitive(request, 'x-forwarded-host');
  if (xfh) {
    return xfh.split(',')[0].trim();
  }
  const fwd = getHeaderCaseInsensitive(request, 'forwarded');
  if (fwd) {
    const first = fwd.split(',')[0];
    const m = first.match(/(?:^|;)\s*host=([^;\s]+)/i);
    if (m) return m[1].replace(/^"|"$/g, '').trim();
  }
  return '';
}

function isDeclaredTrustedHost(auth, cliInfo, origin) {
  if (!auth || !cliInfo) return false;
  if (origin) {
    return cliInfo.publicOrigins.has(origin.origin) || [...cliInfo.trustedHosts].some((entry) => {
      const declared = parseHostAuthority(entry, origin.protocol);
      return sameAuthority(auth, declared) || (declared?.hostname === auth.hostname && !parseHostAuthority(entry).port);
    });
  }
  if (cliInfo.trustedAuthorities?.has(auth.authority)) return true;
  if (cliInfo.trustedHostnames?.has(auth.hostname)) return true;
  return false;
}

function sameAuthority(a, b) {
  if (!a || !b) return false;
  return a.hostname === b.hostname && a.port === b.port;
}

export function isSameOriginOrTrustedProxy(request, { argv = process.argv, env = process.env } = {}) {
  const has = (name) => request?.headers?.has?.(name)
    ?? Object.keys(request?.headers || {}).some((key) => key.toLowerCase() === name);
  const header = (name) => getHeaderCaseInsensitive(request, name);
  if (has('sec-fetch-site') && !/^(same-origin|none)$/i.test(header('sec-fetch-site'))) return false;
  if (!has('origin')) return true;

  let origin;
  let url;
  try {
    if (!/^https?:\/\/[^/?#\\]+$/i.test(header('origin'))) return false;
    origin = new URL(header('origin'));
    if (origin.username || origin.password || header('origin').includes('@')) return false;
    url = new URL(request.url);
  } catch { return false; }

  const synthetic = url.hostname === 'dsh.internal';
  const originAuth = parseHostAuthority(origin.host, origin.protocol);
  const host = parseHostAuthority(header('host') || (synthetic ? '' : url.host), origin.protocol);
  if (!originAuth || !host || host.hostname === 'dsh.internal' || originAuth.hostname === 'dsh.internal') return false;
  const matchesHost = (raw) => sameAuthority(originAuth, parseHostAuthority(raw, origin.protocol));
  const matchesProto = (raw) => raw.toLowerCase() + ':' === origin.protocol;
  if (has('x-forwarded-host') && !matchesHost(header('x-forwarded-host'))) return false;
  if (has('x-forwarded-proto') && !matchesProto(header('x-forwarded-proto'))) return false;
  if (has('forwarded')) {
    const members = new Map();
    for (const value of header('forwarded').split(';')) {
      const pair = value.trim().match(/^(by|for|host|proto)=("[^",;\\\s]+"|[^",;\\\s=]+)$/i);
      if (!pair || members.has(pair[1].toLowerCase())) return false;
      members.set(pair[1].toLowerCase(), pair[2].replace(/^"|"$/g, ''));
    }
    if (members.has('host') && !matchesHost(members.get('host'))) return false;
    if (members.has('proto') && !matchesProto(members.get('proto'))) return false;
  }

  const sameHost = sameAuthority(originAuth, host);
  const loopback = isLoopbackHostname(host.hostname);
  const hasProxyHeaders = has('x-forwarded-proto') || PROXY_FORWARD_HEADERS.some(has);
  if (sameHost && loopback && !hasProxyHeaders && (origin.protocol === 'http:' || (!synthetic && url.protocol === 'https:'))) {
    return true;
  }
  return (sameHost || loopback) && isDeclaredTrustedHost(originAuth, parseDshCliArgs(argv, env), origin);
}

/**
 * Guardrail 2b — HTTP request security fence.
 * Blocks cross-site requests, missing custom header, mismatched Origin/Host,
 * and untrusted proxy forwarding headers while permitting same-origin loopback
 * and explicitly declared `--trusted-host` / `--public-url` (e.g. Tailscale Serve).
 */
export function validateRestartRequest(request, { argv = process.argv, env = process.env } = {}) {
  const secFetchSite = getHeaderCaseInsensitive(request, 'sec-fetch-site').toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      ok: false,
      status: 403,
      error: '已拒绝跨站重启请求（sec-fetch-site: cross-site）',
    };
  }

  const customHeader = getHeaderCaseInsensitive(request, RESTART_HEADER_NAME);
  if (customHeader !== RESTART_HEADER_VALUE) {
    return {
      ok: false,
      status: 403,
      error: `缺少安全确认请求头（${RESTART_HEADER_NAME}: ${RESTART_HEADER_VALUE}）`,
    };
  }

  const cliInfo = parseDshCliArgs(argv, env);
  const hasProxyHeaders = PROXY_FORWARD_HEADERS.some((h) => Boolean(getHeaderCaseInsensitive(request, h)));

  let urlHost = '';
  let urlProtocol = '';
  try {
    if (request?.url) {
      const parsedUrl = new URL(request.url, 'http://localhost');
      urlHost = parsedUrl.host;
      urlProtocol = parsedUrl.protocol;
    }
  } catch {}

  const hostHeader = getHeaderCaseInsensitive(request, 'host');
  const originHeader = getHeaderCaseInsensitive(request, 'origin');
  let originUrl = null;
  let originAuth = null;

  if (originHeader) {
    if (originHeader.toLowerCase() === 'null') {
      return { ok: false, status: 403, error: '已拒绝空 Origin（Origin: null）的重启请求' };
    }
    try {
      originUrl = new URL(originHeader);
      if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
        return { ok: false, status: 403, error: `不支持的 Origin 协议：${originUrl.protocol}` };
      }
      originAuth = parseHostAuthority(originUrl.host, originUrl.protocol);
      if (!originAuth) {
        return { ok: false, status: 403, error: '无法解析 Origin 请求头' };
      }
    } catch {
      return { ok: false, status: 403, error: 'Origin 请求头格式无效' };
    }
  }

  const effectiveScheme = originUrl?.protocol || urlProtocol || '';
  const hostAuth = parseHostAuthority(hostHeader || urlHost, effectiveScheme);
  if (!hostAuth) {
    return { ok: false, status: 403, error: '缺少合法的 Host 请求头' };
  }

  const fwdHostRaw = extractForwardedHost(request);
  const fwdHostAuth = fwdHostRaw ? parseHostAuthority(fwdHostRaw, effectiveScheme) : null;

  if (originAuth) {
    // Path 1: Exact same-origin with Host header (direct loopback OR proxy preserving trusted Host)
    if (sameAuthority(originAuth, hostAuth)) {
      if (isDeclaredTrustedHost(hostAuth, cliInfo)) {
        return { ok: true };
      }
      if (isLoopbackHostname(hostAuth.hostname)) {
        if (hasProxyHeaders) {
          return {
            ok: false,
            status: 403,
            error: '本机回环请求包含未受信任的代理转发头，已拒绝重启',
          };
        }
        return { ok: true };
      }
      return {
        ok: false,
        status: 403,
        error: `主机 ${hostAuth.authority} 未在 --trusted-host / --public-url 中声明，已拒绝重启`,
      };
    }

    // Path 2: Trusted reverse proxy (e.g. Tailscale Serve) rewrote Host to loopback while browser Origin is a declared trusted host
    if (isLoopbackHostname(hostAuth.hostname) && isDeclaredTrustedHost(originAuth, cliInfo)) {
      if (!fwdHostAuth || sameAuthority(originAuth, fwdHostAuth)) {
        return { ok: true };
      }
      return {
        ok: false,
        status: 403,
        error: `Origin (${originAuth.authority}) 与代理转发主机 (${fwdHostAuth.authority}) 不一致`,
      };
    }

    return {
      ok: false,
      status: 403,
      error: `Origin (${originAuth.authority}) 与当前服务主机 (${hostAuth.authority}) 不同源，已拒绝重启`,
    };
  }

  // No Origin header (e.g., local curl/CLI tool with explicit custom header + confirm)
  if (isDeclaredTrustedHost(hostAuth, cliInfo)) {
    return { ok: true };
  }
  if (isLoopbackHostname(hostAuth.hostname)) {
    if (hasProxyHeaders) {
      if (fwdHostAuth && isDeclaredTrustedHost(fwdHostAuth, cliInfo)) {
        return { ok: true };
      }
      return {
        ok: false,
        status: 403,
        error: '检测到未受信任的代理转发头，已拒绝无 Origin 的重启请求',
      };
    }
    return { ok: true };
  }

  return {
    ok: false,
    status: 403,
    error: `主机 ${hostAuth.authority} 未受信任，已拒绝重启`,
  };
}

export function escapePowerShellSingleQuoted(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

/**
 * Build the respawn command invocation used inside the detached helper.
 * On Windows, wraps with hidden PowerShell so the replacement Node process inherits a hidden
 * console (preventing child CLI processes from flashing visible CMD popup windows).
 */
export function buildRespawnInvocation(launch, platform = process.platform) {
  const execPath = String(launch?.execPath || process.execPath);
  const args = Array.isArray(launch?.args) ? launch.args.map(String) : [];

  if (platform === 'win32') {
    const psCmd = '& ' + [execPath, ...args].map(escapePowerShellSingleQuoted).join(' ');
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psCmd],
      detached: false,
      windowsHide: true,
    };
  }

  return {
    command: execPath,
    args,
    detached: true,
    windowsHide: false,
  };
}

/**
 * Build self-contained Node.js source for the detached restart helper process.
 */
export function buildRestartHelperSource({
  oldPid,
  launch,
  listenPort,
  bindHost = '127.0.0.1',
  logFile,
  outputLogFile = '',
  platform = process.platform,
}) {
  const invocation = buildRespawnInvocation(launch, platform);
  const host = bindHost.replace(/^\[|\]$/g, '');
  const probeHost = host === '::' ? '::1' : host === '0.0.0.0' ? '127.0.0.1' : host;
  const resolvedOutLog = String(
    outputLogFile || (logFile ? path.join(path.dirname(String(logFile)), 'host-restart-output.log') : '')
  );
  const cfg = {
    oldPid: Number(oldPid) || 0,
    cwd: String(launch?.cwd || process.cwd()),
    invocation,
    listenPort: normalizePort(listenPort) || 3080,
    probeHost,
    logFile: String(logFile || ''),
    outputLogFile: resolvedOutLog,
  };

  return `
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CFG = ${JSON.stringify(cfg)};

function log(msg) {
  if (!CFG.logFile) return;
  try {
    fs.mkdirSync(path.dirname(CFG.logFile), { recursive: true });
    fs.appendFileSync(CFG.logFile, '[' + new Date().toISOString() + '] ' + msg + '\\n', 'utf8');
  } catch {}
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isPidAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function probePort(host, port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let settled = false;
    const done = (up) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      resolve(up);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

(async () => {
  log('helper started (oldPid=' + CFG.oldPid + ', listenPort=' + CFG.listenPort + ', probeHost=' + CFG.probeHost + ')');

  // 1. Wait up to 30s for old port to close and old PID to exit
  const waitDeadline = Date.now() + 30000;
  let portClosedAt = 0;
  while (Date.now() < waitDeadline) {
    const portUp = await probePort(CFG.probeHost, CFG.listenPort, 400);
    const pidUp = isPidAlive(CFG.oldPid);
    if (!portUp) {
      if (!portClosedAt) portClosedAt = Date.now();
      if (!pidUp || Date.now() - portClosedAt >= 3000) {
        break;
      }
    } else {
      portClosedAt = 0;
    }
    await sleep(250);
  }
  await sleep(400);

  log('port released (oldPidAlive=' + isPidAlive(CFG.oldPid) + '), spawning replacement');

  let outFd = 'ignore';
  let openedFd = null;
  if (CFG.outputLogFile) {
    try {
      fs.mkdirSync(path.dirname(CFG.outputLogFile), { recursive: true });
      openedFd = fs.openSync(CFG.outputLogFile, 'w');
      outFd = openedFd;
    } catch {
      try {
        openedFd = fs.openSync(CFG.outputLogFile, 'a');
        outFd = openedFd;
      } catch {}
    }
  }

  let child;
  try {
    child = spawn(CFG.invocation.command, CFG.invocation.args, {
      cwd: CFG.cwd,
      detached: Boolean(CFG.invocation.detached),
      stdio: ['ignore', outFd, outFd],
      env: process.env,
      windowsHide: Boolean(CFG.invocation.windowsHide),
    });
  } catch (err) {
    log('spawn failed: ' + (err && err.message ? err.message : String(err)));
    if (openedFd !== null) { try { fs.closeSync(openedFd); } catch {} }
    process.exit(1);
  }

  if (openedFd !== null) {
    try { fs.closeSync(openedFd); } catch {}
  }

  let childExited = false;
  let childExitInfo = '';
  child.once('error', (err) => {
    childExited = true;
    childExitInfo = 'error: ' + (err && err.message ? err.message : String(err));
  });
  child.once('exit', (code, signal) => {
    childExited = true;
    childExitInfo = 'code=' + code + ' signal=' + signal;
  });
  child.unref();
  log('replacement spawned (wrapperPid=' + (child.pid || 0) + ')');

  // 2. Confirm replacement listens continuously for 3s (max 90s)
  const upDeadline = Date.now() + 90000;
  let upSince = 0;
  while (Date.now() < upDeadline) {
    if (childExited) {
      log('replacement exited before becoming healthy (' + childExitInfo + ')');
      process.exit(1);
    }
    const up = await probePort(CFG.probeHost, CFG.listenPort, 500);
    if (up) {
      if (!upSince) upSince = Date.now();
      if (Date.now() - upSince >= 3000) {
        log('replacement healthy on ' + CFG.probeHost + ':' + CFG.listenPort + ', helper exiting');
        process.exit(0);
      }
    } else {
      upSince = 0;
    }
    await sleep(500);
  }

  log('timed out waiting for replacement health check');
  process.exit(1);
})().catch((err) => {
  log('helper fatal: ' + (err && err.stack ? err.stack : String(err)));
  process.exit(1);
});
`.trim();
}

/**
 * Schedule a self-contained DSH host restart:
 * 1. Spawns a detached Node helper that waits for the real local listening port to close
 *    and relaunches the exact DSH CLI command (via hidden PowerShell on Windows).
 * 2. After a short delay (so the HTTP 202 response flushes cleanly), runs best-effort
 *    plugin cleanup and triggers DSH's graceful SIGTERM shutdown.
 */
export function scheduleHostRestart({
  dataDir,
  onBeforeExit = null,
  logger = console,
  delayMs = 350,
} = {}) {
  const cap = detectHostRestartCapability();
  if (!cap.supported) {
    throw new Error(cap.message || `当前环境不支持重启（${cap.reason}）`);
  }
  if (restartScheduled) {
    return {
      ok: true,
      alreadyScheduled: true,
      pid: process.pid,
      listenPort: cap.listenPort,
    };
  }

  const runtimeDir = path.join(String(dataDir || process.cwd()), 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const logFile = path.join(runtimeDir, 'host-restart.log');

  const safeExecArgv = (process.execArgv || []).filter(
    (a) => !/^--(inspect|debug)(-brk|-wait)?(=|$)/.test(String(a || ''))
  );
  const launch = {
    execPath: process.execPath,
    args: [...safeExecArgv, ...process.argv.slice(1)],
    cwd: process.cwd(),
  };

  const helperSource = buildRestartHelperSource({
    oldPid: process.pid,
    launch,
    listenPort: cap.listenPort,
    bindHost: cap.bindHost,
    logFile,
    platform: process.platform,
  });

  const helper = spawn(process.execPath, ['-e', helperSource], {
    cwd: process.cwd(),
    detached: true,
    stdio: 'ignore',
    env: process.env,
    windowsHide: true,
  });
  helper.unref();

  restartScheduled = true;
  logger?.info?.(
    `[dsh-agent-bridge] host restart scheduled (pid=${process.pid}, helperPid=${helper.pid || 0}, listenPort=${cap.listenPort}, log=${logFile})`
  );

  const timer = setTimeout(async () => {
    try {
      if (typeof onBeforeExit === 'function') {
        await Promise.race([
          Promise.resolve(onBeforeExit()).catch((err) => {
            logger?.warn?.('[dsh-agent-bridge] pre-restart cleanup warning:', err?.message || err);
          }),
          new Promise((r) => setTimeout(r, 2500)),
        ]);
      }
    } catch {}

    // Fallback hard exit in case DSH's graceful shutdown stalls
    const failsafe = setTimeout(() => {
      process.exit(0);
    }, 6500);
    failsafe.unref?.();

    try {
      if (process.platform === 'win32') {
        // On Windows, process.kill(pid, 'SIGTERM') calls TerminateProcess (bypasses JS listeners!).
        // Emit 'SIGTERM' in-process to run DSH's graceful createProcessShutdown().
        if (process.listenerCount('SIGTERM') > 0) {
          process.emit('SIGTERM');
        } else {
          process.exit(0);
        }
      } else {
        process.kill(process.pid, 'SIGTERM');
      }
    } catch {
      process.exit(0);
    }
  }, Math.max(100, Number(delayMs) || 350));
  timer.unref?.();

  return {
    ok: true,
    alreadyScheduled: false,
    pid: process.pid,
    helperPid: helper.pid || 0,
    listenPort: cap.listenPort,
    logFile,
  };
}
