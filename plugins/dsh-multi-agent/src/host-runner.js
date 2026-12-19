import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { expandHome, sanitizeEnvMap } from './store.js';

export const APP_DATA_DIR_NAME = 'antigravity-acp';
export const AUTH_MANAGED_MARKER = '.dsh-bridge-auth-managed';
export const REMOTE_RUNTIME_FILENAME = '.dsh-bridge-runtime.json';
export const MAX_PREVIEW_BYTES = 131072;

export function decodeFilePreview(bytes, size, maxBytes = MAX_PREVIEW_BYTES) {
  const truncated = size > maxBytes;
  if (bytes.subarray(0, 8192).includes(0)) return { binary: true, truncated, size, totalLines: 0 };
  const decoder = new StringDecoder('utf8');
  const content = decoder.write(bytes.subarray(0, maxBytes)) + (truncated ? '' : decoder.end());
  const totalLines = content ? content.split('\n').length - Number(content.endsWith('\n')) : 0;
  return { binary: false, truncated, size, totalLines, content };
}

export function isElectronExecutable(binPath, { execPath = process.execPath, versions = process.versions } = {}) {
  const clean = String(binPath || '').trim();
  if (!clean) return false;
  if (/deepseek\s+harness|electron/i.test(path.basename(clean))) return true;
  if (Boolean(versions?.electron) && execPath && path.resolve(clean).toLowerCase() === path.resolve(String(execPath)).toLowerCase()) {
    return true;
  }
  return false;
}

/**
 * Resolve a lightweight native `node` binary for spawning local stdio MCP helpers.
 * Under Electron (e.g. DSH Desktop), `process.execPath` points to the heavy Electron
 * executable (`DeepSeek Harness.exe`), inflating each tiny MCP script to ~100 MB WS.
 * Prefer a native `node` runtime when available, falling back to `process.execPath`.
 */
export function resolveLocalNodeBinary({ env = process.env, execPath = process.execPath, versions = process.versions, platform = process.platform, homeDir = os.homedir(), existsSync = fs.existsSync } = {}) {
  const isElectron = Boolean(versions?.electron) || /deepseek\s+harness|electron/i.test(path.basename(String(execPath || '')));
  if (!isElectron && execPath) return execPath;

  const candidates = [];
  const dshHome = env?.DSH_HOME ? expandHome(env.DSH_HOME) : path.join(homeDir, '.dsh');
  const binName = platform === 'win32' ? 'node.exe' : 'node';

  candidates.push(
    path.join(dshHome, 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'node', 'bin', binName)
  );

  const pathVar = String(env?.PATH || env?.Path || '');
  const delim = platform === 'win32' ? ';' : ':';
  for (const dir of pathVar.split(delim)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (!clean) continue;
    candidates.push(path.join(clean, binName));
  }

  if (platform === 'win32') {
    candidates.push(
      path.join(env?.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
      path.join(env?.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local'), 'Programs', 'nodejs', 'node.exe')
    );
  } else {
    candidates.push('/usr/local/bin/node', '/usr/bin/node');
  }

  for (const c of candidates) {
    try {
      if (c && existsSync(c)) return c;
    } catch {}
  }
  return execPath;
}

/**
 * POSIX single-quote escaping. Safe for arbitrary user-supplied values.
 */
export function shellQuote(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
}

/**
 * Converts a POSIX path that may start with `~` into a shell expression that
 * expands `$HOME` safely without evaluating any other characters.
 */
export function posixPathExpr(rawPath) {
  const p = String(rawPath || '').trim();
  if (!p) throw new Error('Path must not be empty');
  if (/[\r\n\0]/.test(p)) throw new Error('Path contains invalid control characters');
  if (p === '~') return '"$HOME"';
  if (p.startsWith('~/')) {
    const rest = p.slice(2);
    return rest ? `"$HOME"/${shellQuote(rest)}` : '"$HOME"';
  }
  return shellQuote(p);
}

/**
 * On Windows, npm's `@openai/codex/bin/codex.js` wrapper spawns the underlying
 * Rust `codex.exe` with `{ stdio: "inherit" }` and WITHOUT `windowsHide: true`,
 * causing a blank console/cmd window to pop up whenever Codex runs in background.
 * Resolving the vendored native `codex.exe` directly lets us spawn it with
 * `windowsHide: true` (zero console popup + faster startup).
 */
export function resolveWindowsNativeCodexBinary(fromCodexJsPath = '') {
  if (process.platform !== 'win32') return null;
  const isArm64 = process.arch === 'arm64';
  const pkgName = isArm64 ? 'codex-win32-arm64' : 'codex-win32-x64';
  const triple = isArm64 ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const candidates = [];

  if (fromCodexJsPath) {
    const pkgRoot = path.resolve(path.dirname(fromCodexJsPath), '..');
    candidates.push(
      path.join(pkgRoot, 'node_modules', '@openai', pkgName, 'vendor', triple, 'bin', 'codex.exe'),
      path.join(pkgRoot, '..', pkgName, 'vendor', triple, 'bin', 'codex.exe'),
      path.join(pkgRoot, 'vendor', triple, 'bin', 'codex.exe')
    );
  } else {
    const home = os.homedir();
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const npmModules = path.join(appData, 'npm', 'node_modules');
    candidates.push(
      path.join(npmModules, '@openai', 'codex', 'node_modules', '@openai', pkgName, 'vendor', triple, 'bin', 'codex.exe'),
      path.join(npmModules, '@openai', pkgName, 'vendor', triple, 'bin', 'codex.exe'),
      path.join(npmModules, '@openai', 'codex', 'vendor', triple, 'bin', 'codex.exe'),
      path.join(localAppData, 'Programs', 'Codex', 'codex.exe')
    );
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  return null;
}

/**
 * Resolve the local CLI binary path for a given engine without hardcoding personal dirs.
 */
export function resolveLocalCli(host = {}, engineConfig = {}, engine = 'antigravity') {
  const hostOverride = host?.cliPaths?.[engine];
  if (typeof hostOverride === 'string' && hostOverride.trim()) {
    return expandHome(hostOverride.trim());
  }
  const engineDefault = engineConfig?.defaultCliPath;
  if (typeof engineDefault === 'string' && engineDefault.trim()) {
    return expandHome(engineDefault.trim());
  }

  if (engine === 'antigravity') {
    const home = os.homedir();
    const candidates = process.platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe'),
          path.join(home, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
        ]
      : [
          path.join(home, '.local', 'bin', 'agy'),
          path.join(home, '.antigravity', 'bin', 'agy'),
        ];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {}
    }
    return 'agy';
  }

  if (engine === 'codex') {
    if (process.platform === 'win32') {
      const nativeExe = resolveWindowsNativeCodexBinary();
      if (nativeExe) return nativeExe;
    }
    const home = os.homedir();
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const candidates = process.platform === 'win32'
      ? [
          path.join(localAppData, 'Programs', 'Codex', 'codex.exe'),
          path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'),
          path.join(appData, 'npm', 'codex.cmd'),
        ]
      : [
          path.join(home, '.local', 'bin', 'codex'),
          path.join(home, '.npm-global', 'bin', 'codex'),
          '/usr/local/bin/codex',
        ];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {}
    }
    return 'codex';
  }

  return engine;
}

/**
 * Normalize a resolved local CLI binary + args for cross-platform `child_process.spawn`
 * without `shell: true` (handles Windows `.js` npm entrypoints and `.cmd` shims cleanly).
 */
export function resolveLocalCommandForSpawn(cliPath, cliArgs = []) {
  const args = Array.isArray(cliArgs) ? cliArgs.map(String) : [];
  const lower = String(cliPath || '').toLowerCase();
  if (process.platform === 'win32' && /[\\/]codex\.js$/i.test(lower)) {
    const nativeExe = resolveWindowsNativeCodexBinary(cliPath);
    if (nativeExe) {
      return { command: nativeExe, args };
    }
  }
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return { command: process.execPath, args: [cliPath, ...args] };
  }
  if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat') || cliPath === 'codex')) {
    return { command: 'cmd.exe', args: ['/d', '/s', '/c', cliPath, ...args] };
  }
  return { command: cliPath, args };
}

export function buildSshBaseArgs(host, { reverseForward = null } = {}) {
  const target = String(host?.sshTarget || '').trim();
  if (!target) throw new Error('SSH host is missing sshTarget');
  const args = [
    '-T',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
  ];
  if (
    reverseForward &&
    Number.isInteger(reverseForward.remotePort) &&
    reverseForward.remotePort > 0 &&
    Number.isInteger(reverseForward.localPort) &&
    reverseForward.localPort > 0
  ) {
    args.push(
      '-o', 'ExitOnForwardFailure=yes',
      '-R', `127.0.0.1:${reverseForward.remotePort}:127.0.0.1:${reverseForward.localPort}`
    );
  }
  if (Array.isArray(host.sshArgs)) {
    for (const a of host.sshArgs) {
      const s = String(a || '').trim();
      if (s && !/[\r\n\0]/.test(s)) args.push(s);
    }
  }
  args.push(target);
  return args;
}

function buildRemoteMcpStageSnippet(remoteMcpBridgeSource, filename = 'dsh-mcp-bridge.py') {
  if (!remoteMcpBridgeSource || typeof remoteMcpBridgeSource !== 'string') return '';
  const b64 = Buffer.from(remoteMcpBridgeSource, 'utf8').toString('base64');
  const qName = shellQuote(filename);
  return `(umask 077 && printf '%s' ${shellQuote(b64)} | base64 -d > "$AUTH_DIR"/${qName}.tmp.$$ && chmod 700 "$AUTH_DIR"/${qName}.tmp.$$ && mv -f "$AUTH_DIR"/${qName}.tmp.$$ "$AUTH_DIR"/${qName}) || true;`;
}

function buildRemoteRuntimeStageSnippet(remoteBridgeRuntime, filename = REMOTE_RUNTIME_FILENAME) {
  if (!remoteBridgeRuntime || typeof remoteBridgeRuntime !== 'object') return '';
  const payload = JSON.stringify({
    url: String(remoteBridgeRuntime.url || ''),
    token: String(remoteBridgeRuntime.token || ''),
    updatedAt: new Date().toISOString(),
  });
  const b64 = Buffer.from(payload, 'utf8').toString('base64');
  const qName = shellQuote(filename);
  return `(umask 077 && printf '%s' ${shellQuote(b64)} | base64 -d > "$AUTH_DIR"/${qName}.tmp.$$ && chmod 600 "$AUTH_DIR"/${qName}.tmp.$$ && mv -f "$AUTH_DIR"/${qName}.tmp.$$ "$AUTH_DIR"/${qName}) || true;`;
}

function buildRemoteAuthMarkerSnippet(authDir) {
  if (!isSafeRemovableRemoteAuthDir(authDir)) return '';
  const qMarker = shellQuote(AUTH_MANAGED_MARKER);
  return `printf 'managedBy=dsh-agent-bridge\\n' > "$AUTH_DIR"/${qMarker} 2>/dev/null || true;`;
}

function buildRemoteEnvPrefix(envMap) {
  const sanitized = sanitizeEnvMap(envMap);
  const parts = [];
  for (const [k, v] of Object.entries(sanitized)) {
    parts.push(`export ${k}=${shellQuote(v)};`);
  }
  return parts.join(' ');
}

function buildRemoteCliResolutionSnippet(host, engineConfig, engine = 'antigravity') {
  const configured = (host?.cliPaths?.[engine] || engineConfig?.defaultCliPath || '').trim();
  if (configured) {
    return `CLI=${posixPathExpr(configured)};`;
  }
  const binName = engine === 'antigravity' ? 'agy' : engine;
  return [
    'export PATH="$HOME/.local/bin:$HOME/.antigravity/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:/usr/local/bin:$PATH";',
    `CLI=$(command -v ${shellQuote(binName)} 2>/dev/null || true);`,
    `if [ -z "$CLI" ] && [ -x "$HOME/.local/bin/${binName}" ]; then CLI="$HOME/.local/bin/${binName}"; fi;`,
    `if [ -z "$CLI" ] && [ -x "$HOME/.antigravity/bin/${binName}" ]; then CLI="$HOME/.antigravity/bin/${binName}"; fi;`,
    `if [ -z "$CLI" ] && [ -d "$HOME/.nvm/versions/node" ]; then for d in "$HOME"/.nvm/versions/node/*/bin; do if [ -x "$d/${binName}" ]; then export PATH="$d:$PATH"; CLI="$d/${binName}"; break; fi; done; fi;`,
  ].join(' ');
}

/**
 * Build a unified { command, args, env } spawn specification for `agy acp` (normal or `--login`).
 */
export function buildAcpSpawnSpec({
  host,
  engineConfig = {},
  authDir,
  engine = 'antigravity',
  login = false,
  extraArgs = [],
  sshReverseForward = null,
  remoteMcpBridgeSource = '',
  remoteBridgeRuntime = null,
  initialCwd = '',
}) {
  if (!host) throw new Error('Host is required');
  if (!authDir) throw new Error('Isolated authDir is required');

  const safeExtra = Array.isArray(extraArgs) ? extraArgs.map(String) : [];
  const cleanInitialCwd = typeof initialCwd === 'string' ? initialCwd.trim() : '';

  if (host.type === 'local') {
    const command = resolveLocalCli(host, engineConfig, engine);
    const args = [
      'acp',
      '--gemini-dir', authDir,
      '--app-data-dir', APP_DATA_DIR_NAME,
      ...(login ? ['--login'] : []),
      ...safeExtra,
    ];
    const env = {
      ...process.env,
      ...sanitizeEnvMap(host.env),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    };
    let cwd;
    if (cleanInitialCwd) {
      try {
        if (fs.statSync(cleanInitialCwd).isDirectory()) cwd = cleanInitialCwd;
      } catch {}
    }
    return { command, args, env, ...(cwd ? { cwd } : {}) };
  }

  // SSH remote host
  const authExpr = posixPathExpr(authDir);
  const envPrefix = buildRemoteEnvPrefix(host.env);
  const cliSnippet = buildRemoteCliResolutionSnippet(host, engineConfig, engine);
  const mcpStageSnippet = buildRemoteMcpStageSnippet(remoteMcpBridgeSource);
  const runtimeStageSnippet = buildRemoteRuntimeStageSnippet(remoteBridgeRuntime);
  const markerSnippet = buildRemoteAuthMarkerSnippet(authDir);
  const cdSnippet =
    cleanInitialCwd && (cleanInitialCwd.startsWith('/') || cleanInitialCwd === '~' || cleanInitialCwd.startsWith('~/'))
      ? `cd ${posixPathExpr(cleanInitialCwd)} 2>/dev/null || true;`
      : '';
  const extraCmd = [
    'acp',
    '--gemini-dir', '"$AUTH_DIR"',
    '--app-data-dir', shellQuote(APP_DATA_DIR_NAME),
    ...(login ? ['--login'] : []),
    ...safeExtra.map(shellQuote),
  ].join(' ');

  const remoteScript = [
    `AUTH_DIR=${authExpr};`,
    'mkdir -p "$AUTH_DIR" || exit 1;',
    markerSnippet,
    mcpStageSnippet,
    runtimeStageSnippet,
    envPrefix,
    'export AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1;',
    cliSnippet,
    'if [ -z "$CLI" ]; then echo "CLI_NOT_FOUND: agy not found in PATH or ~/.local/bin" >&2; exit 127; fi;',
    cdSnippet,
    `exec "$CLI" ${extraCmd}`,
  ].filter(Boolean).join(' ');

  return {
    command: 'ssh',
    args: [...buildSshBaseArgs(host, { reverseForward: sshReverseForward }), remoteScript],
    env: { ...process.env },
  };
}

/**
 * Build a unified { command, args, env } spawn specification for `codex app-server`
 * (or custom subcommand) with strict `CODEX_HOME` credential isolation.
 */
export function buildCodexSpawnSpec({
  host,
  engineConfig = {},
  authDir,
  subcommand = ['app-server'],
  sshReverseForward = null,
  remoteMcpBridgeSource = '',
  remoteBridgeRuntime = null,
}) {
  if (!host) throw new Error('Host is required');
  if (!authDir) throw new Error('Isolated CODEX_HOME authDir is required');

  const rawArgs = Array.isArray(subcommand) ? subcommand.map(String) : ['app-server'];
  const cliArgs = ['-c', 'cli_auth_credentials_store="file"', ...rawArgs];

  if (host.type === 'local') {
    const resolved = resolveLocalCli(host, engineConfig, 'codex');
    const normalized = resolveLocalCommandForSpawn(resolved, cliArgs);
    const hostEnv = sanitizeEnvMap(host.env);
    const env = {
      ...process.env,
      ...hostEnv,
      CODEX_HOME: authDir,
    };
    const hasExplicitOpenAiKey = Object.keys(hostEnv).some((k) => k.toUpperCase() === 'OPENAI_API_KEY');
    if (!hasExplicitOpenAiKey) {
      for (const k of Object.keys(env)) {
        if (k.toUpperCase() === 'OPENAI_API_KEY') delete env[k];
      }
    }
    return {
      command: normalized.command,
      args: normalized.args,
      env,
      resolvedCli: resolved,
    };
  }

  // SSH remote host
  const authExpr = posixPathExpr(authDir);
  const envPrefix = buildRemoteEnvPrefix(host.env);
  const cliSnippet = buildRemoteCliResolutionSnippet(host, engineConfig, 'codex');
  const mcpStageSnippet = buildRemoteMcpStageSnippet(remoteMcpBridgeSource);
  const runtimeStageSnippet = buildRemoteRuntimeStageSnippet(remoteBridgeRuntime);
  const markerSnippet = buildRemoteAuthMarkerSnippet(authDir);
  const quotedArgs = cliArgs.map(shellQuote).join(' ');

  const remoteScript = [
    `AUTH_DIR=${authExpr};`,
    'mkdir -p "$AUTH_DIR" || exit 1;',
    markerSnippet,
    mcpStageSnippet,
    runtimeStageSnippet,
    envPrefix,
    'export CODEX_HOME="$AUTH_DIR";',
    cliSnippet,
    'if [ -z "$CLI" ]; then echo "CLI_NOT_FOUND: codex not found in PATH or ~/.local/bin or nvm" >&2; exit 127; fi;',
    `exec "$CLI" ${quotedArgs}`,
  ].filter(Boolean).join(' ');

  return {
    command: 'ssh',
    args: [...buildSshBaseArgs(host, { reverseForward: sshReverseForward }), remoteScript],
    env: { ...process.env },
  };
}

export function killProcessTree(proc) {
  if (!proc) return;
  try { proc.stdin?.end?.(); } catch {}
  if (proc.exitCode !== null || proc.killed) return;
  try { proc.kill('SIGTERM'); } catch {}
  if (process.platform === 'win32' && proc.pid) {
    setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
          killer.unref();
        } catch {}
      }
    }, 350).unref?.();
  } else {
    setTimeout(() => {
      if (proc.exitCode === null) {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }, 800).unref?.();
  }
}

export function runCommandCapture(command, args, { env = process.env, timeoutMs = 15000, maxStdoutBytes = 32768, stdinText = null } = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    let stdoutBytes = 0;
    let stdoutOverflow = false;
    let stderr = '';
    let settled = false;
    let timer;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ stdout: Buffer.concat(chunks, stdoutBytes).toString('utf8'), stdoutOverflow, stderr, ...result });
    };

    const hasStdin = typeof stdinText === 'string';
    let proc;
    try {
      proc = spawn(command, args, {
        stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        env,
        windowsHide: true,
      });
    } catch (err) {
      finish({ code: -1, stderr: err?.message || String(err), timedOut: false, spawnError: err });
      return;
    }
    if (hasStdin && proc.stdin) {
      proc.stdin.on('error', () => {});
      try {
        proc.stdin.end(stdinText, 'utf8');
      } catch {}
    }

    proc.stdout?.on('data', (d) => {
      const retained = Math.min(d.length, Math.max(0, maxStdoutBytes - stdoutBytes));
      if (retained) chunks.push(d.subarray(0, retained));
      stdoutBytes += retained;
      if (retained < d.length) stdoutOverflow = true;
    });
    proc.stderr?.on('data', (d) => {
      if (stderr.length < 32768) stderr += d.toString('utf8');
    });

    timer = timeoutMs > 0
      ? setTimeout(() => {
          killProcessTree(proc);
          finish({ code: -1, stderr: `${stderr}\nCommand timed out after ${timeoutMs}ms`.trim(), timedOut: true });
        }, timeoutMs)
      : null;
    timer?.unref?.();

    let spawnError;
    proc.once('error', (err) => { spawnError = err; });
    proc.once('close', (code, signal) => {
      finish({
        code: code ?? -1, signal, timedOut: false,
        ...(spawnError ? { stderr: spawnError.message, spawnError } : {}),
      });
    });
  });
}

export function inspectLocalAuthDir(authDir) {
  const result = { exists: false, fileCount: 0, sampleFiles: [] };
  if (!authDir || !fs.existsSync(authDir)) return result;
  result.exists = true;
  const walk = (dir, depth = 0) => {
    if (depth > 4 || result.fileCount > 50) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        result.fileCount++;
        if (result.sampleFiles.length < 8) {
          result.sampleFiles.push(path.relative(authDir, full));
        }
      }
    }
  };
  walk(authDir);
  return result;
}

export function isSafeRemovableRemoteAuthDir(remoteAuthDir) {
  const p = String(remoteAuthDir || '').trim().replace(/\/+$/, '');
  if (!p || /[\r\n\0;|&$`*?\[\]]/.test(p)) return false;
  if (p === '/' || p === '~' || p === '.' || p === '..') return false;
  const parts = p.split('/').filter(Boolean);
  if (parts.some((seg) => seg === '.' || seg === '..')) return false;
  // Strictly restrict recursive deletion to bridge-managed `.dsh-agent-bridge/auth/<subpath>` directories
  // so custom or shared remote directories (e.g. ~/.gemini, ~/.codex, /var/data/...) can never be wiped.
  const idx = parts.lastIndexOf('.dsh-agent-bridge');
  if (idx < 0) return false;
  if (parts[idx + 1] !== 'auth') return false;
  return parts.length >= idx + 3;
}

/**
 * Build a POSIX shell script that safely copies remote isolated credentials from
 * a legacy shared path (`~/.dsh-agent-bridge/auth/<engine>`) to a per-client
 * isolated path (`~/.dsh-agent-bridge/auth/clients/<clientId>/<hostId>/<engine>`).
 * Preserves the source directory untouched so other DSH clients keep working.
 */
export function buildRemoteAuthMigrationScript({ sourceDir, targetDir }) {
  const cleanSrc = String(sourceDir || '').trim().replace(/\/+$/, '');
  const cleanDst = String(targetDir || '').trim().replace(/\/+$/, '');
  if (!cleanSrc || !cleanDst) {
    throw new Error('迁移源目录和目标目录不能为空');
  }
  const isValidPosix = (p) =>
    (p.startsWith('/') || p.startsWith('~/')) &&
    !/[\r\n\0;|&$`*?\[\]]/.test(p) &&
    !p.split('/').some((seg) => seg === '.' || seg === '..');
  if (!isValidPosix(cleanSrc)) {
    throw new Error(`非法远端源目录路径：${cleanSrc}`);
  }
  if (!isValidPosix(cleanDst) || !isSafeRemovableRemoteAuthDir(cleanDst)) {
    throw new Error(`远端迁移目标必须位于受管 .dsh-agent-bridge/auth/ 子目录内：${cleanDst}`);
  }
  if (cleanSrc === cleanDst || cleanDst.startsWith(`${cleanSrc}/`) || cleanSrc.startsWith(`${cleanDst}/`)) {
    throw new Error('远端源目录与目标目录相同或存在包含关系，已拒绝迁移');
  }

  const srcExpr = posixPathExpr(cleanSrc);
  const dstExpr = posixPathExpr(cleanDst);
  const qMarker = shellQuote(AUTH_MANAGED_MARKER);
  const qRuntime = shellQuote(REMOTE_RUNTIME_FILENAME);

  return [
    `SRC=${srcExpr};`,
    `DST=${dstExpr};`,
    'if [ -L "$SRC" ] || [ -L "$DST" ]; then echo "REFUSE_SYMLINK" >&2; exit 43; fi;',
    'mkdir -p "$DST" || exit 1;',
    'REAL_DST=$(cd "$DST" 2>/dev/null && pwd -P);',
    'case "$REAL_DST" in */.dsh-agent-bridge/auth/*) ;; *) echo "REFUSE_BOUNDARY" >&2; exit 44;; esac;',
    `EXISTING=$(find "$DST" -mindepth 1 -maxdepth 2 ! -name ${qMarker} ! -name ${qRuntime} 2>/dev/null | head -n 1);`,
    'if [ -n "$EXISTING" ]; then',
    `  printf 'managedBy=dsh-agent-bridge\\n' > "$DST"/${qMarker} 2>/dev/null || true;`,
    `  CNT=$(find "$DST" -type f ! -name ${qMarker} ! -name ${qRuntime} 2>/dev/null | wc -l | tr -d " ");`,
    '  echo "DSH_MIGRATE_STATUS=target_non_empty";',
    '  echo "DSH_MIGRATE_FILES=$CNT";',
    '  exit 0;',
    'fi;',
    'if [ ! -d "$SRC" ]; then',
    `  printf 'managedBy=dsh-agent-bridge\\n' > "$DST"/${qMarker} 2>/dev/null || true;`,
    '  echo "DSH_MIGRATE_STATUS=source_empty";',
    '  echo "DSH_MIGRATE_FILES=0";',
    '  exit 0;',
    'fi;',
    `SRC_HAS=$(find "$SRC" -mindepth 1 -maxdepth 2 ! -name ${qMarker} ! -name ${qRuntime} 2>/dev/null | head -n 1);`,
    'if [ -z "$SRC_HAS" ]; then',
    `  printf 'managedBy=dsh-agent-bridge\\n' > "$DST"/${qMarker} 2>/dev/null || true;`,
    '  echo "DSH_MIGRATE_STATUS=source_empty";',
    '  echo "DSH_MIGRATE_FILES=0";',
    '  exit 0;',
    'fi;',
    '(cp -a "$SRC"/. "$DST"/ 2>/dev/null || cp -Rp "$SRC"/. "$DST"/) || exit 45;',
    `rm -f "$DST"/${qRuntime} 2>/dev/null || true;`,
    `printf 'managedBy=dsh-agent-bridge\\n' > "$DST"/${qMarker} 2>/dev/null || true;`,
    `CNT=$(find "$DST" -type f ! -name ${qMarker} ! -name ${qRuntime} 2>/dev/null | wc -l | tr -d " ");`,
    'echo "DSH_MIGRATE_STATUS=copied";',
    'echo "DSH_MIGRATE_FILES=$CNT";',
  ].join(' ');
}

export const WINDOWS_DRIVES_VIRTUAL_ROOT = '__DRIVES__';

const WINDOWS_SYSTEM_HIDDEN_DIRS = new Set([
  '$recycle.bin',
  '$winreagent',
  '$sysreset',
  'system volume information',
  'recovery',
  'config.msi',
  'msocache',
  'documents and settings',
  'perflogs',
]);

function isLocalDirHidden(name, platform = process.platform) {
  if (!name) return false;
  if (name.startsWith('.')) return true;
  if (platform === 'win32') {
    const lower = name.toLowerCase();
    if (lower.startsWith('$') || WINDOWS_SYSTEM_HIDDEN_DIRS.has(lower)) return true;
  }
  return false;
}

export function buildLocalCrumbs(targetPath, platform = process.platform) {
  if (platform === 'win32') {
    if (targetPath === WINDOWS_DRIVES_VIRTUAL_ROOT) {
      return [{ name: '此电脑', path: WINDOWS_DRIVES_VIRTUAL_ROOT }];
    }
    const normalized = path.win32.resolve(targetPath);
    const root = path.win32.parse(normalized).root; // e.g. 'D:\\' or '\\\\srv\\share\\'
    const crumbs = [{ name: '此电脑', path: WINDOWS_DRIVES_VIRTUAL_ROOT }];
    if (root) {
      const rootLabel = root.replace(/[\\/]+$/, '') || root;
      crumbs.push({ name: rootLabel, path: root });
      const rest = normalized.slice(root.length).replace(/^[\\/]+|[\\/]+$/g, '');
      if (rest) {
        let acc = root;
        for (const seg of rest.split(/[\\/]+/).filter(Boolean)) {
          acc = path.win32.join(acc, seg);
          crumbs.push({ name: seg, path: acc });
        }
      }
    }
    return crumbs;
  }

  const normalized = path.posix.resolve(targetPath || '/');
  const crumbs = [{ name: '/', path: '/' }];
  const parts = normalized.split('/').filter(Boolean);
  let acc = '';
  for (const seg of parts) {
    acc += `/${seg}`;
    crumbs.push({ name: seg, path: acc });
  }
  return crumbs;
}

export function listWindowsDriveRoots() {
  const drives = [];
  for (let code = 65; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    const root = `${letter}:\\`;
    try {
      if (fs.existsSync(root)) {
        drives.push({ name: `${letter}:`, path: root, hidden: false, isDrive: true });
      }
    } catch {}
  }
  return drives;
}

export class HostRunner {
  constructor({ logger = console } = {}) {
    this.logger = logger;
  }

  async readRemoteFile({ host, rootCwd, remotePath, maxBytes = MAX_PREVIEW_BYTES, timeoutMs = 15000 }) {
    if (host?.type !== 'ssh') throw new Error('SSH host required');
    if (typeof remotePath !== 'string' || !remotePath.trim() || /[\0\r\n]/.test(remotePath)
      || /^[\\/]{2}/.test(remotePath)) throw new Error('Invalid remote path');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_PREVIEW_BYTES) {
      throw new RangeError('Invalid preview byte limit');
    }
    const limit = maxBytes + 1;
    const script = `
CDPATH=
export CDPATH
ROOT=${posixPathExpr(rootCwd)}
case "$ROOT" in /*) ;; *) ROOT=./$ROOT ;; esac
physical_dir() { (cd -P "$1" && pwd -P && printf .); }
ROOT_REAL=$(physical_dir "$ROOT") || exit 40
ROOT_REAL=\${ROOT_REAL%??}
TARGET=${shellQuote(remotePath)}
case "$TARGET" in /*) ;; *) TARGET=\${ROOT_REAL%/}/$TARGET ;; esac
DIR=\${TARGET%/*}
NAME=\${TARGET##*/}
[ -n "$NAME" ] && [ "$NAME" != . ] && [ "$NAME" != .. ] || exit 42
DIR_REAL=$(physical_dir "\${DIR:-/}") || exit 42
DIR_REAL=\${DIR_REAL%??}
TARGET_REAL=\${DIR_REAL%/}/$NAME
case "$TARGET_REAL" in "\${ROOT_REAL%/}"/*) ;; *) exit 41 ;; esac
[ ! -L "$TARGET_REAL" ] && [ -f "$TARGET_REAL" ] || exit 42
exec 3<"$TARGET_REAL" || exit 42
FD=/proc/$$/fd/3
if [ -e "$FD" ]; then
  OPEN_PATH=$(readlink -- "$FD" && printf .) || exit 41
  [ -f "$FD" ] && [ "\${OPEN_PATH%??}" = "$TARGET_REAL" ] || exit 41
  SIZE=$(stat -Lc %s -- "$FD") || exit 43
else
  FD=/dev/fd/3
  [ ! -L "$TARGET_REAL" ] && [ -f "$TARGET_REAL" ] && [ "$TARGET_REAL" -ef "$FD" ] || exit 41
  OPEN_DIR=$(physical_dir "$DIR_REAL") && [ "\${OPEN_DIR%??}" = "$DIR_REAL" ] || exit 41
  SIZE=$(stat -Lf %z "$FD") || exit 43
fi
printf 'DSH_FILE_V1 %s\\n' "$SIZE"
head -c ${limit} <&3 | base64
`;
    const encodedLimit = 4 * Math.ceil(limit / 3);
    const result = await runCommandCapture('ssh', [...buildSshBaseArgs(host), 'sh -c ' + shellQuote(script)], {
      timeoutMs,
      maxStdoutBytes: encodedLimit + 2 * Math.ceil(encodedLimit / 76) + Math.min(4096, Math.max(64, limit)),
    });
    const errors = { 40: 'ROOT_NOT_FOUND', 41: 'OUTSIDE_WORKSPACE', 42: 'NOT_FOUND' };
    const code = errors[result.code];
    if (code) throw Object.assign(new Error(code), { code });
    if (result.code !== 0 || result.stdoutOverflow) throw new Error('Remote file read failed');

    const match = result.stdout.match(/(?:^|\r?\n)DSH_FILE_V1 (0|[1-9]\d*)\r?\n([A-Za-z0-9+/=\r\n]*)$/);
    if (!match) throw new Error('Invalid remote preview response');
    const size = Number(match[1]);
    const encoded = match[2].replace(/[\r\n]/g, '');
    const bytes = Buffer.from(encoded, 'base64');
    if (!Number.isSafeInteger(size) || bytes.length !== Math.min(size, limit)
      || bytes.toString('base64') !== encoded) throw new Error('Invalid remote preview response');
    return decodeFilePreview(bytes, size, maxBytes);
  }

  async fetchRemoteAntigravityQuota({ host, authDir, timeoutMs = 25000 }) {
    if (host?.type !== 'ssh') throw new Error('SSH host required');
    const cleanAuthDir = String(authDir || '').trim();
    if (!cleanAuthDir || /[\0\r\n]/.test(cleanAuthDir)) {
      throw new Error('Invalid remote auth directory');
    }
    const ALLOWED_REMOTE_QUOTA_ENV = new Set([
      'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
      'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
      'SSL_CERT_FILE', 'SSL_CERT_DIR',
    ]);
    const rawEnv = sanitizeEnvMap(host.env);
    const safeEnv = {};
    for (const [k, v] of Object.entries(rawEnv)) {
      if (!ALLOWED_REMOTE_QUOTA_ENV.has(k)) continue;
      if (typeof v !== 'string' || v.includes('\0')) continue;
      safeEnv[k] = v;
    }
    const cfgJson = JSON.stringify({
      authDir: cleanAuthDir,
      appDataDir: APP_DATA_DIR_NAME,
      env: safeEnv,
    });
    const pyScript = [
      'import datetime, json, os, pathlib, sys, urllib.error, urllib.request',
      `CFG = json.loads(${JSON.stringify(cfgJson)})`,
      'for k, v in (CFG.get("env") or {}).items():',
      '    os.environ[str(k)] = str(v)',
      'auth_dir = os.path.expanduser(CFG["authDir"])',
      'app_dir = CFG["appDataDir"]',
      'tok = None',
      'for fname in ("antigravity-oauth-token", "acp_token.json"):',
      '    p = pathlib.Path(auth_dir) / app_dir / fname',
      '    if not p.is_file(): continue',
      '    try:',
      '        raw = json.loads(p.read_text("utf-8"))',
      '        t = raw.get("token") if isinstance(raw.get("token"), dict) else raw',
      '        at = str(t.get("access_token") or t.get("accessToken") or "").strip()',
      '        if at:',
      '            tok = {"access_token": at, "expiry": str(t.get("expiry") or t.get("expires_at") or "")}',
      '            break',
      '    except Exception:',
      '        pass',
      'def emit(obj):',
      '    sys.stdout.write("\\nDSH_QUOTA_V1 " + json.dumps(obj, ensure_ascii=False) + "\\n")',
      '    sys.exit(0)',
      'if not tok:',
      '    emit({"ok": False, "unauthenticated": True})',
      'exp = tok.get("expiry") or ""',
      'if exp:',
      '    try:',
      '        dt = datetime.datetime.fromisoformat(exp.replace("Z", "+00:00"))',
      '        if dt <= datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=60):',
      '            emit({"ok": False, "needsRefresh": True})',
      '    except Exception:',
      '        pass',
      'ua = "antigravity/hub/2.24.0"',
      'ep = "https://daily-cloudcode-pa.googleapis.com"',
      'class NoRedirect(urllib.request.HTTPRedirectHandler):',
      '    def redirect_request(self, req, fp, code, msg, headers, newurl):',
      '        return None',
      'opener = urllib.request.build_opener(NoRedirect)',
      'def post_json(path_str, body):',
      '    req = urllib.request.Request(',
      '        ep + path_str,',
      '        data=json.dumps(body).encode("utf-8"),',
      '        headers={"Authorization": "Bearer " + tok["access_token"], "Content-Type": "application/json", "User-Agent": ua},',
      '        method="POST",',
      '    )',
      '    try:',
      '        with opener.open(req, timeout=15) as resp:',
      '            txt = resp.read(524288).decode("utf-8", "replace")',
      '            return resp.status, (json.loads(txt) if txt.strip() else {})',
      '    except urllib.error.HTTPError as e:',
      '        return e.code, {}',
      '    except Exception as e:',
      '        return -1, {"error": str(e)[:180]}',
      'st_lc, res_lc = post_json("/v1internal:loadCodeAssist", {"metadata": {"ideType": "ANTIGRAVITY"}})',
      'if st_lc == 401:',
      '    emit({"ok": False, "needsRefresh": True})',
      'if st_lc == -1:',
      '    emit({"ok": False, "error": str((res_lc or {}).get("error") or "Network error reaching Cloud Code API")})',
      'proj = res_lc.get("cloudaicompanionProject") if isinstance(res_lc, dict) else None',
      'tier = {}',
      'if isinstance(res_lc, dict):',
      '    if isinstance(res_lc.get("paidTier"), dict): tier["paidTier"] = {"name": res_lc["paidTier"].get("name", "")}',
      '    if isinstance(res_lc.get("currentTier"), dict): tier["currentTier"] = {"name": res_lc["currentTier"].get("name", "")}',
      'body = {"project": proj} if isinstance(proj, str) and proj else {}',
      'st_q, res_q = post_json("/v1internal:retrieveUserQuotaSummary", body)',
      'if st_q == 401:',
      '    emit({"ok": False, "needsRefresh": True})',
      'if st_q == -1:',
      '    emit({"ok": False, "error": str((res_q or {}).get("error") or "Network error reaching Cloud Code API")})',
      'if st_q < 200 or st_q >= 300:',
      '    emit({"ok": False, "error": f"Cloud Code quota API returned HTTP {st_q}"})',
      'avail = None',
      'groups = res_q.get("groups") if isinstance(res_q, dict) else None',
      'has_gem = isinstance(groups, list) and any("gemini" in str(g.get("displayName", "")).lower() or any("gemini" in str(b.get("bucketId", "")).lower() for b in (g.get("buckets") or [])) for g in groups if isinstance(g, dict))',
      'if not has_gem:',
      '    st_m, res_m = post_json("/v1internal:fetchAvailableModels", body)',
      '    if 200 <= st_m < 300 and isinstance(res_m, dict) and isinstance(res_m.get("models"), dict):',
      '        avail = {"models": {k: {"quotaInfo": v.get("quotaInfo"), "isInternal": v.get("isInternal")} for k, v in res_m["models"].items() if isinstance(v, dict) and k.lower().startswith("gemini-")}}',
      'emit({"ok": True, "loadCodeAssist": tier, "summary": res_q, "availableModels": avail})',
    ].join('\n') + '\n';

    const remoteCmd = "if command -v python3 >/dev/null 2>&1; then exec python3 -; else printf '\\n%s\\n' 'DSH_QUOTA_V1 {\"ok\":false,\"error\":\"python3 not found on remote host\"}'; fi";
    const result = await runCommandCapture(
      'ssh',
      [...buildSshBaseArgs(host), 'sh -c ' + shellQuote(remoteCmd)],
      { timeoutMs, maxStdoutBytes: 600 * 1024, stdinText: pyScript }
    );
    if (result.stdoutOverflow) {
      return { ok: false, error: 'Remote quota response exceeded size limit' };
    }
    const match = result.stdout.match(/(?:^|\r?\n)DSH_QUOTA_V1 (\{[^\r\n]*\})(?:\r?\n|$)/);
    if (!match) {
      return {
        ok: false,
        error: result.timedOut
          ? 'Remote quota query timed out'
          : (result.stderr?.trim()?.slice(0, 200) || `Invalid remote quota response (exit ${result.code})`),
      };
    }
    try {
      return JSON.parse(match[1]);
    } catch {
      return { ok: false, error: 'Failed to parse remote quota payload' };
    }
  }

  buildAcpSpawnSpec(params) {
    return buildAcpSpawnSpec(params);
  }

  buildCodexSpawnSpec(params) {
    return buildCodexSpawnSpec(params);
  }

  async testHost({ host, engineConfig = {}, authDir, legacyAuthDir = '', engine = 'antigravity', timeoutMs = 15000 }) {
    if (!host) throw new Error('Host is required');
    const binLabel = engine === 'codex' ? 'codex' : 'agy';

    if (host.type === 'local') {
      const cli = resolveLocalCli(host, engineConfig, engine);
      const env = { ...process.env, ...sanitizeEnvMap(host.env) };
      const verSpec = resolveLocalCommandForSpawn(cli, ['--version']);
      let res = await runCommandCapture(verSpec.command, verSpec.args, { env, timeoutMs });
      if (res.code !== 0) {
        const fallbackArgs = engine === 'codex' ? ['app-server', '--help'] : ['acp', '--help'];
        const helpSpec = resolveLocalCommandForSpawn(cli, fallbackArgs);
        const helpRes = await runCommandCapture(helpSpec.command, helpSpec.args, { env, timeoutMs });
        if (helpRes.code === 0) res = helpRes;
      }
      const cliFound = res.code === 0;
      const versionLine = (res.stdout || res.stderr || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean) || '';
      const dirInfo = inspectLocalAuthDir(authDir);
      return {
        ok: cliFound,
        reachable: true,
        hostId: host.id,
        engine,
        type: 'local',
        platform: `${process.platform}/${process.arch}`,
        hostname: os.hostname(),
        cliPath: cli,
        cliFound,
        cliVersion: cliFound ? versionLine.slice(0, 120) : '',
        authDir,
        hasIsolatedFiles: dirInfo.fileCount > 0,
        error: cliFound ? null : (res.stderr || res.stdout || `无法执行 ${cli}`).trim().slice(0, 400),
      };
    }

    // Remote SSH probe in a single round-trip
    const authExpr = posixPathExpr(authDir);
    const checkLegacy = Boolean(legacyAuthDir && legacyAuthDir.trim() && legacyAuthDir.trim() !== authDir);
    const legacyExpr = checkLegacy ? posixPathExpr(legacyAuthDir.trim()) : '';
    const envPrefix = buildRemoteEnvPrefix(host.env);
    const cliSnippet = buildRemoteCliResolutionSnippet(host, engineConfig, engine);
    const fallbackHelp = engine === 'codex' ? 'app-server --help' : 'acp --help';
    const probeScript = [
      envPrefix,
      cliSnippet,
      `AUTH_DIR=${authExpr};`,
      checkLegacy ? `LEGACY_DIR=${legacyExpr};` : '',
      'echo "DSH_OS=$(uname -s 2>/dev/null || echo unknown)/$(uname -m 2>/dev/null || echo unknown)";',
      'echo "DSH_HOST=$(hostname 2>/dev/null || echo remote)";',
      'echo "DSH_HOME=$HOME";',
      'echo "DSH_CLI=$CLI";',
      `if [ -n "$CLI" ]; then VER=$("$CLI" --version 2>/dev/null | head -n 1 || "$CLI" ${fallbackHelp} 2>/dev/null | head -n 1 || true); echo "DSH_VER=$VER"; else echo "DSH_VER="; fi;`,
      'if [ -d "$AUTH_DIR" ]; then CNT=$(find "$AUTH_DIR" -maxdepth 4 -type f 2>/dev/null | head -n 5 | wc -l | tr -d " "); echo "DSH_AUTH_COUNT=$CNT"; else echo "DSH_AUTH_COUNT=0"; fi;',
      checkLegacy
        ? 'if [ -d "$LEGACY_DIR" ]; then LCNT=$(find "$LEGACY_DIR" -maxdepth 4 -type f 2>/dev/null | head -n 5 | wc -l | tr -d " "); echo "DSH_LEGACY_AUTH_COUNT=$LCNT"; else echo "DSH_LEGACY_AUTH_COUNT=0"; fi;'
        : '',
    ].filter(Boolean).join(' ');

    const res = await runCommandCapture('ssh', [...buildSshBaseArgs(host), probeScript], { timeoutMs });
    if (res.code !== 0) {
      return {
        ok: false,
        reachable: false,
        hostId: host.id,
        engine,
        type: 'ssh',
        sshTarget: host.sshTarget,
        cliFound: false,
        cliPath: '',
        cliVersion: '',
        authDir,
        hasIsolatedFiles: false,
        error: (res.stderr || res.stdout || `SSH 连接失败 (exit ${res.code})`).trim().slice(0, 500),
      };
    }

    const kv = {};
    for (const line of res.stdout.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0 && line.startsWith('DSH_')) {
        kv[line.slice(0, idx)] = line.slice(idx + 1).trim();
      }
    }

    const cliFound = Boolean(kv.DSH_CLI);
    const authCount = Number(kv.DSH_AUTH_COUNT || 0);
    const legacyAuthCount = Number(kv.DSH_LEGACY_AUTH_COUNT || 0);
    return {
      ok: cliFound,
      reachable: true,
      hostId: host.id,
      engine,
      type: 'ssh',
      sshTarget: host.sshTarget,
      platform: kv.DSH_OS || 'linux',
      hostname: kv.DSH_HOST || host.sshTarget,
      remoteHome: kv.DSH_HOME || '',
      cliPath: kv.DSH_CLI || '',
      cliFound,
      cliVersion: (kv.DSH_VER || '').slice(0, 120),
      authDir,
      hasIsolatedFiles: authCount > 0,
      ...(checkLegacy ? { legacyAuthDir: legacyAuthDir.trim(), legacyHasIsolatedFiles: legacyAuthCount > 0 } : {}),
      error: cliFound ? null : `SSH 已连通，但未在远端 PATH 或 ~/.local/bin 找到 ${binLabel}，请填写远端 CLI 路径。`,
    };
  }

  async checkRemoteDirectory({ host, remotePath, timeoutMs = 15000 }) {
    if (!host || host.type !== 'ssh') {
      return { ok: false, error: '仅支持对远端 SSH 主机执行目录校验' };
    }
    const raw = String(remotePath || '').trim();
    if (!raw || (!raw.startsWith('/') && raw !== '~' && !raw.startsWith('~/'))) {
      return { ok: false, error: '远端目录必须是绝对路径（以 / 或 ~/ 开头）' };
    }

    const targetExpr = posixPathExpr(raw);
    const script = `TARGET=${targetExpr}; if [ -d "$TARGET" ]; then cd "$TARGET" && pwd -P; else echo "DIR_NOT_FOUND" >&2; exit 42; fi`;
    const res = await runCommandCapture('ssh', [...buildSshBaseArgs(host), script], { timeoutMs });
    if (res.code === 42) {
      return { ok: false, error: `远端主机 ${host.name} 上不存在目录：${raw}` };
    }
    if (res.code !== 0) {
      return { ok: false, error: (res.stderr || res.stdout || `SSH 校验目录失败 (exit ${res.code})`).trim().slice(0, 400) };
    }
    const canonical = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || raw;
    return { ok: true, canonicalPath: canonical };
  }

  /**
   * List subdirectories of a local directory for interactive folder browsing
   * (especially used on DSH Desktop where built-in `directoryPicker` serves `"native"`
   * instead of `"browse"`, and for phone/remote browsers connected to Desktop via dsh-pocket).
   */
  listLocalDirectories({ localPath = '', showHidden = false } = {}) {
    const home = os.homedir();
    const raw = String(localPath || '').trim();
    const plat = `${process.platform}/${process.arch}`;

    if (process.platform === 'win32' && raw === WINDOWS_DRIVES_VIRTUAL_ROOT) {
      const drives = listWindowsDriveRoots();
      return {
        ok: true,
        isVirtualRoot: true,
        path: WINDOWS_DRIVES_VIRTUAL_ROOT,
        currentPath: WINDOWS_DRIVES_VIRTUAL_ROOT,
        home,
        parentPath: null,
        platform: plat,
        crumbs: buildLocalCrumbs(WINDOWS_DRIVES_VIRTUAL_ROOT, 'win32'),
        entries: drives,
        dirs: drives,
        truncated: false,
      };
    }

    let resolved;
    try {
      const target = !raw || raw === '~' ? home : expandHome(raw, home);
      resolved = path.resolve(target);
    } catch (err) {
      return { ok: false, error: `无效的本机目录路径：${raw || '(empty)'}` };
    }

    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch (err) {
      return { ok: false, error: `本机目录不存在或无法访问：${resolved}` };
    }
    if (!stat.isDirectory()) {
      return { ok: false, error: `目标不是目录：${resolved}` };
    }

    let dirents;
    try {
      dirents = fs.readdirSync(resolved, { withFileTypes: true });
    } catch (err) {
      return { ok: false, error: `无法读取目录 ${resolved}：${err?.message || err}` };
    }

    const collected = [];
    for (const ent of dirents) {
      const name = ent.name;
      if (!name || name === '.' || name === '..') continue;
      const full = path.join(resolved, name);
      let isDir = false;
      try {
        if (ent.isDirectory()) {
          isDir = true;
        } else if (ent.isSymbolicLink()) {
          isDir = fs.statSync(full).isDirectory();
        }
      } catch {
        continue;
      }
      if (!isDir) continue;
      const hidden = isLocalDirHidden(name, process.platform);
      if (!showHidden && hidden) continue;
      collected.push({ name, path: full, hidden });
    }

    collected.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    const truncated = collected.length > 300;
    const entries = truncated ? collected.slice(0, 300) : collected;

    let parentPath = null;
    if (process.platform === 'win32') {
      const root = path.win32.parse(resolved).root;
      if (resolved.toLowerCase() === root.toLowerCase()) {
        parentPath = WINDOWS_DRIVES_VIRTUAL_ROOT;
      } else {
        parentPath = path.win32.dirname(resolved);
      }
    } else {
      parentPath = resolved === '/' ? null : path.posix.dirname(resolved);
    }

    return {
      ok: true,
      isVirtualRoot: false,
      path: resolved,
      currentPath: resolved,
      home,
      parentPath,
      platform: plat,
      crumbs: buildLocalCrumbs(resolved, process.platform),
      entries,
      dirs: entries,
      truncated,
    };
  }

  createLocalDirectory({ parentPath = '', name = '' } = {}) {
    const rawParent = String(parentPath || '').trim();
    const cleanName = String(name || '').trim();
    if (!rawParent || rawParent === WINDOWS_DRIVES_VIRTUAL_ROOT) {
      return { ok: false, error: '请先进入具体磁盘或目录后再新建文件夹' };
    }
    if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/\r\n\0:*?"<>|]/.test(cleanName)) {
      return { ok: false, error: '文件夹名称包含非法字符' };
    }
    const resolvedParent = path.resolve(expandHome(rawParent));
    try {
      if (!fs.statSync(resolvedParent).isDirectory()) {
        return { ok: false, error: `父路径不是目录：${resolvedParent}` };
      }
    } catch {
      return { ok: false, error: `父目录不存在或无法访问：${resolvedParent}` };
    }
    const target = path.join(resolvedParent, cleanName);
    if (fs.existsSync(target)) {
      return { ok: false, error: `目录已存在：${cleanName}` };
    }
    try {
      fs.mkdirSync(target, { recursive: false });
      return { ok: true, createdPath: target };
    } catch (err) {
      return { ok: false, error: `创建目录失败：${err?.message || err}` };
    }
  }

  async probeRemotePlatform({ host, timeoutMs = 8000 } = {}) {
    if (!host || host.type !== 'ssh') return '';
    const script = 'echo "DSH_OS=$(uname -s 2>/dev/null || echo unknown)/$(uname -m 2>/dev/null || echo unknown)"';
    const res = await runCommandCapture('ssh', [...buildSshBaseArgs(host), script], { timeoutMs });
    if (res.code !== 0) return '';
    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.startsWith('DSH_OS=')) {
        const val = line.slice(7).trim();
        if (val && !/^unknown(\/unknown)?$/i.test(val)) return val;
      }
    }
    return '';
  }

  /**
   * List subdirectories of a remote directory over SSH for interactive folder browsing.
   * Defaults to remote `$HOME` when `remotePath` is empty.
   */
  async listRemoteDirectories({ host, remotePath = '', showHidden = false, timeoutMs = 15000 }) {
    if (!host || host.type !== 'ssh') {
      return { ok: false, error: '仅支持浏览远端 SSH 主机目录' };
    }
    const raw = String(remotePath || '').trim() || '~';
    if (!raw.startsWith('/') && raw !== '~' && !raw.startsWith('~/')) {
      return { ok: false, error: '远端目录必须是绝对路径（以 / 或 ~/ 开头）' };
    }
    const targetExpr = posixPathExpr(raw);
    const hiddenFlag = showHidden ? '1' : '0';
    const script = [
      `TARGET=${targetExpr};`,
      'echo "DSH_OS=$(uname -s 2>/dev/null || echo unknown)/$(uname -m 2>/dev/null || echo unknown)";',
      'if [ ! -d "$TARGET" ]; then echo "DIR_NOT_FOUND" >&2; exit 42; fi;',
      'cd "$TARGET" || exit 42;',
      'CUR=$(pwd -P);',
      'echo "DSH_CUR=$CUR";',
      'echo "DSH_HOME=$HOME";',
      `SHOW_HIDDEN=${hiddenFlag};`,
      'for entry in "$CUR"/* "$CUR"/.[!.]* "$CUR"/..?*; do',
      '  [ -d "$entry" ] || continue;',
      '  name=$(basename "$entry");',
      '  if [ "$SHOW_HIDDEN" = "0" ]; then case "$name" in .*) continue;; esac; fi;',
      '  printf "DSH_DIR=%s\\n" "$name";',
      'done | head -n 120',
    ].join(' ');

    const res = await runCommandCapture('ssh', [...buildSshBaseArgs(host), script], { timeoutMs });
    if (res.code === 42) {
      return { ok: false, error: `远端目录不存在或无法访问：${raw}` };
    }
    if (res.code !== 0) {
      return { ok: false, error: (res.stderr || res.stdout || `SSH 列出目录失败 (exit ${res.code})`).trim().slice(0, 400) };
    }

    let currentPath = raw;
    let remoteHome = '';
    let platform = '';
    const names = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.startsWith('DSH_CUR=')) currentPath = line.slice(8).trim();
      else if (line.startsWith('DSH_HOME=')) remoteHome = line.slice(9).trim();
      else if (line.startsWith('DSH_OS=')) {
        const val = line.slice(7).trim();
        if (val && !/^unknown(\/unknown)?$/i.test(val)) platform = val;
      } else if (line.startsWith('DSH_DIR=')) {
        const name = line.slice(8).trim();
        if (name && name !== '.' && name !== '..') names.push(name);
      }
    }

    names.sort((a, b) => a.localeCompare(b));
    const parentPath = currentPath === '/' ? null : (path.posix.dirname(currentPath) || '/');
    const dirs = names.map((name) => ({
      name,
      path: currentPath === '/' ? `/${name}` : `${currentPath}/${name}`,
    }));

    return {
      ok: true,
      currentPath,
      parentPath,
      remoteHome,
      platform,
      dirs,
    };
  }

  async removeRemoteAuthDir({ host, remoteAuthDir, timeoutMs = 15000 }) {
    if (!host || host.type !== 'ssh') return { ok: false, error: 'Not an SSH host' };
    if (!isSafeRemovableRemoteAuthDir(remoteAuthDir)) {
      return {
        ok: false,
        preserved: true,
        error: `已保留外部/自定义远端凭证目录（仅自动清理受管 .dsh-agent-bridge/auth/ 目录）：${remoteAuthDir}`,
      };
    }
    const expr = posixPathExpr(remoteAuthDir);
    const qMarker = shellQuote(AUTH_MANAGED_MARKER);
    const script = [
      `TARGET=${expr};`,
      'if [ ! -e "$TARGET" ]; then exit 0; fi;',
      'if [ -L "$TARGET" ]; then echo "REFUSE_SYMLINK" >&2; exit 43; fi;',
      'REAL=$(cd "$TARGET" 2>/dev/null && pwd -P);',
      'case "$REAL" in */.dsh-agent-bridge/auth/*) ;; *) echo "REFUSE_BOUNDARY" >&2; exit 44;; esac;',
      `if [ ! -f "$TARGET"/${qMarker} ]; then case "$REAL" in */.dsh-agent-bridge/auth/antigravity|*/.dsh-agent-bridge/auth/codex) ;; *) echo "REFUSE_UNMANAGED" >&2; exit 44;; esac; fi;`,
      'rm -rf "$TARGET"',
    ].join(' ');
    const res = await runCommandCapture('ssh', [...buildSshBaseArgs(host), script], { timeoutMs });
    if (res.code === 43 || res.code === 44) {
      return { ok: false, preserved: true, error: `拒绝清理非受管或符号链接远端目录：${remoteAuthDir}` };
    }
    if (res.code !== 0) {
      return { ok: false, error: (res.stderr || res.stdout || `清理远端目录失败 (exit ${res.code})`).trim() };
    }
    return { ok: true };
  }

  async migrateRemoteAuthDir({ host, sourceDir, targetDir, timeoutMs = 30000 }) {
    if (!host || host.type !== 'ssh') {
      return { ok: false, error: '仅支持对远端 SSH 主机迁移隔离目录' };
    }
    let script;
    try {
      script = buildRemoteAuthMigrationScript({ sourceDir, targetDir });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
    const res = await runCommandCapture('ssh', [...buildSshBaseArgs(host), script], { timeoutMs });
    if (res.code === 43 || res.code === 44) {
      return { ok: false, error: `安全边界拦截：拒绝操作符号链接或非受管目录（${targetDir}）` };
    }
    if (res.code !== 0) {
      return {
        ok: false,
        error: (res.stderr || res.stdout || `远端目录迁移失败 (exit ${res.code})`).trim().slice(0, 400),
      };
    }
    const kv = {};
    for (const line of res.stdout.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0 && line.startsWith('DSH_MIGRATE_')) {
        kv[line.slice(0, idx)] = line.slice(idx + 1).trim();
      }
    }
    const status = kv.DSH_MIGRATE_STATUS || 'copied';
    const fileCount = Number(kv.DSH_MIGRATE_FILES || 0);
    return {
      ok: true,
      status,
      copied: status === 'copied',
      fileCount,
      sourceDir,
      targetDir,
      preservedSource: true,
    };
  }
}
