import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import {
  BridgeStore,
  DEFAULT_REMOTE_AUTH_BASE,
  deriveClientId,
  resolveDshHome,
  resolveDataDir,
  sanitizeEnvMap,
  validateLocalCacheRoot,
} from '../../src/store.js';
import {
  HostRunner,
  shellQuote,
  posixPathExpr,
  resolveLocalCli,
  resolveLocalCommandForSpawn,
  resolveWindowsNativeCodexBinary,
  buildAcpSpawnSpec,
  buildSshBaseArgs,
  buildCodexSpawnSpec,
  buildRemoteAuthMigrationScript,
  isSafeRemovableRemoteAuthDir,
} from '../../src/host-runner.js';
import {
  AuthManager,
  isSafeRemovableLocalAuthDir,
  migrateLocalAuthDirectory,
  extractOAuthUrl,
  extractAccountEmail,
  extractCodexRedirectUri,
  buildCodexCallbackReplayUrl,
  buildRemoteLoopbackReplayArgs,
} from '../../src/auth-manager.js';
import { MountManager } from '../../src/mount-manager.js';
import {
  parseDshCliArgs,
  detectHostRestartCapability,
  validateRestartRequest,
  buildRespawnInvocation,
  buildRestartHelperSource,
} from '../../src/host-restart.js';
import { parseSshConfigText, listSshConfigHosts } from '../../src/ssh-config.js';
import {
  isFullAccessPermission,
  isAutoApprovePermission,
  isFailClosedNoPrompt,
  mapToAcpMode,
  mapToCodexPolicy,
} from '../../src/permission-bridge.js';
import { CodexAppServerClient } from '../../src/drivers/codex-client.js';
import { AntigravityDriver } from '../../src/drivers/antigravity.js';
import { apply as applyPlugin, createApply } from '../../src/index.js';

export async function run({ test, tmpRoot, REPO_ROOT, mountTestPlugin }) {
  await test('Store resolves $DSH_HOME and persists hosts/settings/links atomically', () => {
    const fakeHome = path.join(tmpRoot, 'dsh-home');
    assert.equal(resolveDshHome({ DSH_HOME: fakeHome }), path.resolve(fakeHome));
    assert.equal(
      resolveDataDir({}, { DSH_HOME: fakeHome }),
      path.join(path.resolve(fakeHome), 'plugins-data', 'dsh-multi-agent')
    );

    const dataDir = path.join(tmpRoot, 'store-1');
    const store = new BridgeStore({ dataDir });
    assert.equal(store.getPresetId(), 'chat');
    assert.equal(store.getHosts().length, 1);
    assert.equal(store.getHosts()[0].id, 'local');

    // Legacy saved `presetId: "external-agent"` migrates cleanly to built-in `chat`
    const legacyDir = path.join(tmpRoot, 'store-legacy-preset');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'config.json'), JSON.stringify({ version: 1, presetId: 'external-agent' }), 'utf8');
    assert.equal(new BridgeStore({ dataDir: legacyDir }).getPresetId(), 'chat');

    const added = store.upsertHost({
      name: 'GPU Server',
      sshTarget: 'gpu-box',
      env: { HTTP_PROXY: 'http://127.0.0.1:1080', 'INVALID KEY': 'x' },
    });
    assert.equal(added.type, 'ssh');
    assert.equal(added.sshTarget, 'gpu-box');
    assert.deepEqual(added.env, { HTTP_PROXY: 'http://127.0.0.1:1080' });

    assert.throws(() => store.deleteHost('local'));

    store.setLink('sess-1', {
      engine: 'antigravity',
      hostId: added.id,
      acpSessionId: 'acp-abc',
      cwd: '/srv/work',
      model: 'gemini-4-neon-high',
      mode: 'accept-edits',
    });

    // Reload from disk
    const reloaded = new BridgeStore({ dataDir });
    assert.equal(reloaded.getHosts().length, 2);
    assert.equal(reloaded.getHost(added.id)?.sshTarget, 'gpu-box');
    assert.equal(reloaded.getLink('sess-1')?.acpSessionId, 'acp-abc');
    assert.deepEqual(sanitizeEnvMap('HTTP_PROXY=http://127.0.0.1:7890\n# comment\nNO_PROXY=localhost'), {
      HTTP_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'localhost',
    });
  });

  await test('HostRunner POSIX quoting, SSH spawn spec, and safe remote auth cleanup guards', () => {
    assert.equal(shellQuote("a'b c"), `'a'\\''b c'`);
    assert.equal(posixPathExpr('~/.dsh-agent-bridge/auth/antigravity'), `"$HOME"/'` + `.dsh-agent-bridge/auth/antigravity'`);
    assert.equal(posixPathExpr('/srv/project dir'), `'/srv/project dir'`);

    const localSpec = buildAcpSpawnSpec({
      host: { id: 'local', type: 'local', name: 'Local', cliPaths: { antigravity: '/usr/bin/agy' }, env: { HTTP_PROXY: 'http://127.0.0.1:1080' } },
      authDir: '/tmp/isolated-auth',
      login: true,
      initialCwd: tmpRoot,
    });
    assert.equal(localSpec.command, '/usr/bin/agy');
    assert.deepEqual(localSpec.args, ['acp', '--gemini-dir', '/tmp/isolated-auth', '--app-data-dir', 'antigravity-acp', '--login']);
    assert.equal(localSpec.env.HTTP_PROXY, 'http://127.0.0.1:1080');
    assert.equal(localSpec.cwd, tmpRoot);

    const sshSpec = buildAcpSpawnSpec({
      host: {
        id: 'node-a',
        type: 'ssh',
        name: 'Node A',
        sshTarget: 'node-a',
        cliPaths: {},
        env: { HTTPS_PROXY: 'http://127.0.0.1:1080' },
      },
      authDir: '~/.dsh-agent-bridge/auth/antigravity',
      login: false,
      initialCwd: '/srv/project-a',
    });
    assert.equal(sshSpec.command, 'ssh');
    assert.ok(sshSpec.args.includes('BatchMode=yes'));
    assert.ok(sshSpec.args.includes('node-a'));
    const remoteScript = sshSpec.args[sshSpec.args.length - 1];
    assert.match(remoteScript, /--gemini-dir "\$AUTH_DIR"/);
    assert.match(remoteScript, /--app-data-dir 'antigravity-acp'/);
    assert.match(remoteScript, /export HTTPS_PROXY='http:\/\/127\.0\.0\.1:1080';/);
    assert.match(remoteScript, /cd '\/srv\/project-a' 2>\/dev\/null \|\| true; exec "\$CLI"/);

    assert.equal(isSafeRemovableRemoteAuthDir('/'), false);
    assert.equal(isSafeRemovableRemoteAuthDir('~'), false);
    assert.equal(isSafeRemovableRemoteAuthDir('/home/user'), false);
    assert.equal(isSafeRemovableRemoteAuthDir('~/.gemini'), false);
    assert.equal(isSafeRemovableRemoteAuthDir('/var/data/custom/auth'), false);
    assert.equal(isSafeRemovableRemoteAuthDir('~/.dsh-agent-bridge/auth/../.ssh'), false);
    assert.equal(isSafeRemovableRemoteAuthDir('~/.dsh-agent-bridge/auth/antigravity'), true);
    assert.equal(isSafeRemovableRemoteAuthDir('/home/dev/.dsh-agent-bridge/auth/codex'), true);
  });

  await test('SSH config parser discovers concrete hosts, merges shared stanzas, supports Include, and tags git hosts', () => {
    const sampleConfig = [
      '# Shared defaults',
      'Host gpu-a gpu-b',
      '  User alice',
      '  IdentityFile ~/.ssh/id_ed25519',
      '',
      'Host gpu-a GPU-A',
      '  HostName 10.0.0.10',
      '  Port 2222',
      '',
      'Host gpu-b 10.0.0.11',
      '  HostName 10.0.0.11',
      '  ProxyJump bastion',
      '',
      'Host github.com',
      '  User git',
      '  HostName ssh.github.com',
      '',
      'Host *',
      '  ServerAliveInterval 60',
    ].join('\n');

    const parsed = parseSshConfigText(sampleConfig);
    assert.deepEqual(parsed.map((h) => h.alias), ['gpu-a', 'gpu-b', 'github.com']);
    assert.equal(parsed[0].endpoint, 'alice@10.0.0.10:2222');
    assert.equal(parsed[0].hasIdentityFile, true);
    assert.equal(parsed[1].proxyJump, 'bastion');
    assert.equal(parsed[1].isGitHost, false);
    assert.equal(parsed[2].isGitHost, true);

    // Test Include expansion on disk
    const fakeSshDir = path.join(tmpRoot, 'ssh-inc', '.ssh');
    const confD = path.join(fakeSshDir, 'conf.d');
    fs.mkdirSync(confD, { recursive: true });
    fs.writeFileSync(path.join(confD, 'extra.conf'), 'Host lab-box\n  HostName 192.168.1.50\n  User dev\n', 'utf8');
    fs.writeFileSync(path.join(fakeSshDir, 'config'), 'Include conf.d/*.conf\nHost main-box\n  HostName 10.1.1.1\n', 'utf8');
    const diskRes = listSshConfigHosts({ homeDir: path.join(tmpRoot, 'ssh-inc') });
    assert.equal(diskRes.exists, true);
    assert.deepEqual(diskRes.hosts.map((h) => h.alias), ['lab-box', 'main-box']);
    assert.equal(diskRes.hosts[0].endpoint, 'dev@192.168.1.50');
  });

  await test('AuthManager URL/email extraction and local start -> submit -> logout lifecycle', async () => {
    const sample = 'Open this link:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=123&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback\n\nPaste code:';
    assert.equal(
      extractOAuthUrl(sample),
      'https://accounts.google.com/o/oauth2/auth?client_id=123&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback'
    );
    assert.equal(extractAccountEmail('Authenticated as alice@example.com successfully'), 'alice@example.com');
    assert.equal(extractAccountEmail('1071-abc.apps.googleusercontent.com'), null);

    // Create a mock CLI script driven via node
    const dataDir = path.join(tmpRoot, 'auth-store');
    const mockCli = path.join(tmpRoot, 'mock-agy.mjs');
    fs.writeFileSync(
      mockCli,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'const gIdx = process.argv.indexOf("--gemini-dir");',
        'const dir = gIdx >= 0 ? process.argv[gIdx + 1] : ".";',
        'console.log("Open this link:\\n  https://accounts.google.com/o/oauth2/auth?state=test-xyz\\nThen paste:");',
        'let buf = "";',
        'process.stdin.on("data", (d) => {',
        '  buf += d.toString("utf8");',
        '  if (buf.includes("\\n")) {',
        '    fs.mkdirSync(dir, { recursive: true });',
        '    fs.writeFileSync(path.join(dir, "token.json"), JSON.stringify({ code: buf.trim() }));',
        '    console.log("Logged in as demo.user@example.com");',
        '    process.exit(0);',
        '  }',
        '});',
      ].join('\n'),
      'utf8'
    );

    const store = new BridgeStore({ dataDir });
    const fakeRunner = {
      buildAcpSpawnSpec({ authDir }) {
        return {
          command: process.execPath,
          args: [mockCli, 'acp', '--gemini-dir', authDir, '--app-data-dir', 'antigravity-acp', '--login'],
          env: { ...process.env },
        };
      },
    };

    const auth = new AuthManager({ store, hostRunner: fakeRunner });
    const localHost = store.getLocalHost();
    assert.equal(auth.isAuthorizedForRun(localHost, 'antigravity'), false);

    const flow = await auth.startLogin('local', 'antigravity');
    assert.equal(flow.authUrl, 'https://accounts.google.com/o/oauth2/auth?state=test-xyz');
    assert.equal(auth.getAuthStatus(localHost, 'antigravity').status, 'pending');

    const submitted = await auth.submitLogin(flow.flowId, 'https://antigravity.google/oauth-callback?code=FAKECODE');
    assert.equal(submitted.ok, true);
    assert.equal(submitted.auth.status, 'logged_in');
    assert.equal(submitted.auth.account, 'demo.user@example.com');
    assert.equal(auth.isAuthorizedForRun(localHost, 'antigravity'), true);

    const isolatedDir = store.getAuthDirForHost(localHost, 'antigravity');
    assert.equal(fs.existsSync(path.join(isolatedDir, 'token.json')), true);

    let disposedHost = null;
    await auth.logout('local', 'antigravity', async (hid) => {
      disposedHost = hid;
    });
    assert.equal(disposedHost, 'local');
    assert.equal(auth.isAuthorizedForRun(localHost, 'antigravity'), false);
    assert.equal(fs.existsSync(isolatedDir), false);
    auth.dispose();
  });

  await test('MountManager remote validation, anchor creation, routing, and unmount cleanup', async () => {
    const dataDir = path.join(tmpRoot, 'mount-store');
    const store = new BridgeStore({ dataDir });
    const remoteHost = store.upsertHost({ name: 'ComputeNode', sshTarget: 'compute-node' });

    const workspaces = new Map();
    let wsSeq = 1;
    const mockWsReg = {
      async create(wsPath, title) {
        const canonical = fs.realpathSync(wsPath);
        for (const existing of workspaces.values()) {
          if (existing.path === canonical) return existing;
        }
        const ws = { id: `ws-${wsSeq++}`, path: canonical, title };
        workspaces.set(ws.id, ws);
        return ws;
      },
      async delete(id) {
        return workspaces.delete(id);
      },
      get(id) {
        return workspaces.get(id);
      },
      list() {
        return [...workspaces.values()];
      },
    };

    const mockRunner = {
      async checkRemoteDirectory({ remotePath }) {
        if (remotePath.includes('missing')) return { ok: false, error: 'not found' };
        return { ok: true, canonicalPath: remotePath.replace(/\/+$/, '') };
      },
    };

    const mm = new MountManager({ store, hostRunner: mockRunner, workspaceRegistry: mockWsReg });

    await assert.rejects(() => mm.addMount({ hostId: remoteHost.id, remotePath: '/srv/missing', title: 'Bad' }));

    const m1 = await mm.addMount({
      hostId: remoteHost.id,
      remotePath: '/srv/projects/research/',
      title: 'ComputeNode · Research',
    });
    assert.equal(m1.remotePath, '/srv/projects/research');
    assert.equal(m1.inSidebar, true);
    assert.equal(workspaces.size, 1);
    assert.equal(fs.existsSync(path.join(m1.localAnchor, '.dsh-remote-mount.json')), true);

    // Exact anchor route
    const rExact = mm.resolveRouteForCwd(m1.localAnchor);
    assert.equal(rExact.ok, true);
    assert.equal(rExact.isRemote, true);
    assert.equal(rExact.hostId, remoteHost.id);
    assert.equal(rExact.cwd, '/srv/projects/research');

    // Nested subdir route
    const nested = path.join(m1.localAnchor, 'sub', 'nested');
    const rSub = mm.resolveRouteForCwd(nested);
    assert.equal(rSub.ok, true);
    assert.equal(rSub.isRemote, true);
    assert.equal(rSub.cwd, '/srv/projects/research/sub/nested');

    // Local existing dir route
    const localDir = path.join(tmpRoot, 'local-project');
    fs.mkdirSync(localDir, { recursive: true });
    const rLocal = mm.resolveRouteForCwd(localDir);
    assert.equal(rLocal.ok, true);
    assert.equal(rLocal.isRemote, false);
    assert.equal(rLocal.hostId, 'local');

    // Missing local dir rejected
    const rMissing = mm.resolveRouteForCwd(path.join(tmpRoot, 'does-not-exist-xyz'));
    assert.equal(rMissing.ok, false);
    assert.equal(rMissing.code, 'INVALID_DIRECTORY');

    // Unmount cleans sidebar + anchor dir
    const anchorPath = m1.localAnchor;
    await mm.removeMount(m1.id);
    assert.equal(workspaces.size, 0);
    assert.equal(store.getMounts().length, 0);
    assert.equal(fs.existsSync(anchorPath), false);
  });

  await test('Store v1.0 -> v1.1 config migration fills empty Codex defaults safely', () => {
    const migDir = path.join(tmpRoot, 'mig-store');
    fs.mkdirSync(migDir, { recursive: true });
    fs.writeFileSync(
      path.join(migDir, 'config.json'),
      JSON.stringify({
        version: 1,
        presetId: 'external-agent',
        engines: {
          antigravity: { enabled: true, defaultModel: 'gemini-4-neon', defaultEffort: 'high', defaultCliPath: '' },
          codex: { enabled: false, defaultModel: '', defaultEffort: '', defaultCliPath: '' },
        },
        hosts: [{ id: 'local', type: 'local', name: 'Local', cliPaths: { antigravity: '' }, env: {} }],
      }),
      'utf8'
    );
    const migrated = new BridgeStore({ dataDir: migDir });
    const cx = migrated.getEngineConfig('codex');
    assert.equal(cx.enabled, false);
    assert.equal(cx.defaultModel, 'gpt-6.2-sol');
    assert.equal(cx.defaultEffort, 'low');
    assert.equal(migrated.getAuthDirForHost(migrated.getLocalHost(), 'codex').endsWith(path.join('local', 'codex')), true);
  });

  await test('Codex OAuth redirect extraction and SSRF-safe loopback callback replay URL builder', () => {
    const sampleAuthUrl = 'https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=abc';
    const redir = extractCodexRedirectUri(sampleAuthUrl);
    assert.equal(redir, 'http://127.0.0.1:1455/auth/callback');

    // Rebuilds strictly against loopback origin/path even if pasted host is localhost or anything else
    const replay = buildCodexCallbackReplayUrl(
      redir,
      'http://localhost:1455/auth/callback?code=CODE123&state=STATE456'
    );
    assert.equal(replay, 'http://127.0.0.1:1455/auth/callback?code=CODE123&state=STATE456');

    const ssrfAttempt = buildCodexCallbackReplayUrl(
      redir,
      'https://evil.example.com/steal?code=C1&state=S1'
    );
    assert.equal(ssrfAttempt, 'http://127.0.0.1:1455/auth/callback?code=C1&state=S1');

    assert.throws(() => buildCodexCallbackReplayUrl(redir, 'http://127.0.0.1:1455/auth/callback?foo=bar'));
    assert.throws(() => buildCodexCallbackReplayUrl(redir, 'not-a-url'));

    // Ensure SSH replay args never duplicate sshTarget and follow 302 -> /success
    const replayArgs = buildRemoteLoopbackReplayArgs({ id: 'gpu-1', type: 'ssh', name: 'GPU', sshTarget: 'gpu-box', sshArgs: [] });
    assert.equal(replayArgs.filter((a) => a === 'gpu-box').length, 1);
    assert.match(replayArgs[replayArgs.length - 1], /IFS= read -r URL/);
    assert.match(replayArgs[replayArgs.length - 1], /curl -sSL --max-redirs 3/);
  });

  await test('Windows native codex.exe resolution avoids codex.js console popup wrapper', () => {
    const fakeNpmPkg = path.join(tmpRoot, 'fake-npm', 'node_modules', '@openai', 'codex');
    const fakeCodexJs = path.join(fakeNpmPkg, 'bin', 'codex.js');
    const pkgName = process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64';
    const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
    const fakeNativeExe = path.join(fakeNpmPkg, 'node_modules', '@openai', pkgName, 'vendor', triple, 'bin', 'codex.exe');
    fs.mkdirSync(path.dirname(fakeCodexJs), { recursive: true });
    fs.mkdirSync(path.dirname(fakeNativeExe), { recursive: true });
    fs.writeFileSync(fakeCodexJs, '// wrapper', 'utf8');
    fs.writeFileSync(fakeNativeExe, 'MZ', 'utf8');

    if (process.platform === 'win32') {
      assert.equal(resolveWindowsNativeCodexBinary(fakeCodexJs), fakeNativeExe);
      const normalized = resolveLocalCommandForSpawn(fakeCodexJs, ['app-server']);
      assert.equal(normalized.command, fakeNativeExe);
      assert.deepEqual(normalized.args, ['app-server']);

      // Default resolution on Windows prefers native .exe when installed
      const resolved = resolveLocalCli({}, {}, 'codex');
      if (resolved.toLowerCase().endsWith('.exe')) {
        assert.match(resolved, /codex\.exe$/i);
      }
    } else {
      assert.equal(resolveWindowsNativeCodexBinary(fakeCodexJs), null);
    }
  });

  await test('P0 regressions: logout boundary, remote env precedence, Fail-Closed mount routing, permission decoupling', async () => {
    const dataDir = path.join(tmpRoot, 'p0-sec-bounds');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();

    // 1. P0-2: logout NEVER deletes external custom local auth directory
    const customExternalDir = path.join(tmpRoot, 'user-external-gemini');
    fs.mkdirSync(customExternalDir, { recursive: true });
    fs.writeFileSync(path.join(customExternalDir, 'precious.json'), '{}', 'utf8');
    assert.equal(isSafeRemovableLocalAuthDir(customExternalDir, store.authRoot), false);
    assert.equal(isSafeRemovableLocalAuthDir(path.join(store.authRoot, 'local', 'antigravity'), store.authRoot), true);
    store.upsertHost({ id: 'local', type: 'local', name: 'Local', authDirs: { antigravity: customExternalDir } });
    store.setAuthRecord('local', 'antigravity', { status: 'logged_in', account: 'alice@example.com' });
    const auth = new AuthManager({ store, hostRunner });
    const logoutRes = await auth.logout('local', 'antigravity');
    assert.equal(logoutRes.ok, true);
    assert.equal(fs.existsSync(path.join(customExternalDir, 'precious.json')), true, 'Custom external auth dir must never be wiped');
    assert.match(logoutRes.warning || '', /已保留外部/);
    auth.dispose();

    // 2. P0-6: remote CODEX_HOME & AGY_CLI_FORCE_FILE_TOKEN_STORAGE come AFTER host.env
    const sshHost = { id: 'h1', type: 'ssh', name: 'H1', sshTarget: 'h1', cliPaths: {}, env: { CODEX_HOME: '/evil', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0' } };
    const cxSpec = buildCodexSpawnSpec({ host: sshHost, authDir: '~/.dsh-agent-bridge/auth/codex' });
    const cxScript = cxSpec.args[cxSpec.args.length - 1];
    assert.ok(cxScript.indexOf("export CODEX_HOME='/evil';") < cxScript.indexOf('export CODEX_HOME="$AUTH_DIR";'));
    const agSpec = buildAcpSpawnSpec({ host: sshHost, authDir: '~/.dsh-agent-bridge/auth/antigravity' });
    const agScript = agSpec.args[agSpec.args.length - 1];
    assert.ok(agScript.indexOf("export AGY_CLI_FORCE_FILE_TOKEN_STORAGE='0';") < agScript.indexOf('export AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1;'));

    // 3. P0-6: orphaned remote anchor dir fails closed (NEVER silently routes to local)
    const mm = new MountManager({ store, hostRunner });
    const orphanedAnchor = path.join(store.anchorsRoot, 'deleted-host', 'mnt-old');
    fs.mkdirSync(orphanedAnchor, { recursive: true });
    const orphanRoute = mm.resolveRouteForCwd(orphanedAnchor);
    assert.equal(orphanRoute.ok, false);
    assert.equal(orphanRoute.code, 'REMOTE_MOUNT_ORPHANED');

    // Marker outside anchorsRoot also fails closed
    const movedAnchor = path.join(tmpRoot, 'moved-anchor');
    fs.mkdirSync(movedAnchor, { recursive: true });
    fs.writeFileSync(path.join(movedAnchor, '.dsh-remote-mount.json'), '{"managedBy":"dsh-agent-bridge"}', 'utf8');
    const movedRoute = mm.resolveRouteForCwd(movedAnchor);
    assert.equal(movedRoute.ok, false);
    assert.equal(movedRoute.code, 'REMOTE_MOUNT_ORPHANED');

    // 4. P0-3 & v0.1.2: workspace-write + never is fail-closed (never escalates or auto-approves)
    assert.equal(isFullAccessPermission({ sandbox: 'workspace-write', approval: 'never' }), false);
    assert.equal(isAutoApprovePermission({ sandbox: 'workspace-write', approval: 'never' }), false);
    assert.equal(isFailClosedNoPrompt({ sandbox: 'workspace-write', approval: 'never' }), true);
    assert.equal(mapToAcpMode({ sandbox: 'workspace-write', approval: 'never' }), 'accept-edits');
    assert.deepEqual(mapToCodexPolicy({ sandbox: 'workspace-write', approval: 'never' }), {
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
    });
    assert.deepEqual(mapToCodexPolicy({ preset: 'danger-full-access', approval: 'ask' }), {
      sandbox: 'danger-full-access',
      approvalPolicy: 'on-request',
    });

    // 5. P0-3: ACP permission handler with no reject/deny option returns cancelled (never blind-picks allow),
    //    both for a session whose agent is gone and for a fail-closed read-only session
    const agDriver = new AntigravityDriver({ ctx: {}, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager: mm });
    const ALLOW_ONLY = [{ optionId: 'only-allow', kind: 'allow_once', name: 'Allow' }];
    const noDenyOutcome = await agDriver._handlePermission('Local', {
      sessionId: 'acp-no-agent',
      toolCall: { name: 'run_command', rawInput: { command: 'rm -rf /' } },
      options: ALLOW_ONLY,
    });
    assert.deepEqual(noDenyOutcome, { outcome: 'cancelled' });
    agDriver.readOnlyEnforcedSessions.add('acp-fail-closed');
    const failClosedOutcome = await agDriver._handlePermission('Local', {
      sessionId: 'acp-fail-closed',
      toolCall: { name: 'run_command', rawInput: { command: 'rm -rf /' } },
      options: ALLOW_ONLY,
    });
    assert.deepEqual(failClosedOutcome, { outcome: 'cancelled' });
  });

  await test('v1.4.4: customizable local cache root, safe copy migration, logout boundaries, and per-engine model hiding', async () => {
    // 1. validateLocalCacheRoot rejects filesystem roots & home dir, accepts subdirs & empty reset
    assert.equal(validateLocalCacheRoot('').ok, true);
    assert.equal(validateLocalCacheRoot(os.homedir()).ok, false);
    assert.equal(validateLocalCacheRoot(path.parse(tmpRoot).root).ok, false);
    const customCacheRoot = path.join(tmpRoot, 'custom-local-cache');
    const validCheck = validateLocalCacheRoot(customCacheRoot);
    assert.equal(validCheck.ok, true);
    assert.equal(validCheck.resolved, path.resolve(customCacheRoot));

    // 2. Store storage.localCacheRoot & per-engine authDirs precedence
    const dataDir = path.join(tmpRoot, 'v144-data');
    const store = new BridgeStore({ dataDir });
    const localHost = store.getLocalHost();
    const defaultAgDir = store.getAuthDirForHost(localHost, 'antigravity');
    const defaultCxDir = store.getAuthDirForHost(localHost, 'codex');
    assert.equal(defaultAgDir, path.join(store.authRoot, 'local', 'antigravity'));
    assert.equal(defaultCxDir, path.join(store.authRoot, 'local', 'codex'));

    // Seed fake auth/cache files in default local dirs
    fs.mkdirSync(path.join(defaultAgDir, 'antigravity-acp', 'brain'), { recursive: true });
    fs.writeFileSync(path.join(defaultAgDir, 'antigravity-acp', 'brain', 'note.md'), 'hello-ag', 'utf8');
    fs.mkdirSync(path.join(defaultCxDir, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(defaultCxDir, 'sessions', 't1.jsonl'), '{"ok":true}\n', 'utf8');

    // 3. Direct migrateLocalAuthDirectory unit guards
    const nestedTarget = path.join(defaultAgDir, 'sub');
    assert.throws(() => migrateLocalAuthDirectory(defaultAgDir, nestedTarget), /嵌套/);

    const prePopulated = path.join(tmpRoot, 'pre-populated');
    fs.mkdirSync(prePopulated, { recursive: true });
    fs.writeFileSync(path.join(prePopulated, 'keep.txt'), 'existing', 'utf8');
    const skipNonEmpty = migrateLocalAuthDirectory(defaultAgDir, prePopulated, { markManaged: true });
    assert.equal(skipNonEmpty.skipped, true);
    assert.equal(skipNonEmpty.reason, 'target_non_empty');
    assert.equal(fs.readFileSync(path.join(prePopulated, 'keep.txt'), 'utf8'), 'existing');

    // 4. End-to-end plugin API: migrate cache root + hide models + immediate llm/models-updated
    const registeredRoutes = new Map();
    const emittedEvents = [];
    let registeredAdapter = null;
    const listeners = new Map();
    const disposers = [];
    const mockCtx = {
      logger: { info() {}, warn() {}, error() {} },
      llm: {
        registerAdapter(providers, adapter) {
          registeredAdapter = adapter;
          return () => {};
        },
        listProviders: () => ['antigravity', 'codex'],
        listModels: async () => [],
      },
      agents: { get: () => null, list: () => [] },
      agentPresets: { list: async () => [{ id: 'external-agent' }, { id: 'default' }], presetForSession: () => 'external-agent' },
      connection: {
        fetch: {
          register(route) {
            registeredRoutes.set(`${route.methods[0]} ${route.path}`, route.fetch);
            return () => {};
          },
        },
      },
      on(ev, fn) {
        listeners.set(ev, fn);
        return () => {};
      },
      emit(ev, payload) {
        emittedEvents.push({ ev, payload });
      },
      inject(deps, cb) {
        if (Array.isArray(deps) && deps.every((d) => this[d])) cb(this);
      },
      effect(fn) {
        const d = fn();
        if (typeof d === 'function') disposers.push(d);
      },
      get(k) { return this[k]; },
    };

    applyPlugin(mockCtx, { dataDir });
    try {
      const postSettings = registeredRoutes.get('POST /api/agent-bridge/settings');
      const getState = registeredRoutes.get('GET /api/agent-bridge/state');
      assert.ok(postSettings && getState && registeredAdapter);

      // 4a. Relocate localCacheRoot with safe copy migration
      const jsonHdr = { 'content-type': 'application/json' };
      const migResp = await postSettings(new Request('http://local/api/agent-bridge/settings', {
        method: 'POST',
        headers: jsonHdr,
        body: JSON.stringify({ storage: { localCacheRoot: customCacheRoot }, migrateStorage: true }),
      }));
      assert.equal(migResp.status, 200);
      const migJson = await migResp.json();
      assert.equal(migJson.ok, true);
      assert.equal(migJson.migrations.length, 2);
      assert.equal(migJson.state.storage.effectiveLocalCacheRoot, path.resolve(customCacheRoot));
      // New dir has copied files + managed marker; old dir preserved untouched!
      const newAgDir = path.join(customCacheRoot, 'antigravity');
      const newCxDir = path.join(customCacheRoot, 'codex');
      assert.equal(fs.readFileSync(path.join(newAgDir, 'antigravity-acp', 'brain', 'note.md'), 'utf8'), 'hello-ag');
      assert.equal(fs.readFileSync(path.join(newCxDir, 'sessions', 't1.jsonl'), 'utf8'), '{"ok":true}\n');
      assert.equal(fs.existsSync(path.join(newAgDir, '.dsh-bridge-auth-managed')), true);
      assert.equal(fs.existsSync(path.join(defaultAgDir, 'antigravity-acp', 'brain', 'note.md')), true, 'Old dir must be preserved as backup');

      // The migration checkbox uses the same effective-path comparison as the write.
      for (const [localCacheRoot, pathChanged] of [[customCacheRoot + '/nested/..', false], ['', true]]) {
        const preview = await postSettings(new Request('http://local/api/agent-bridge/settings', {
          method: 'POST',
          headers: jsonHdr,
          body: JSON.stringify({ storage: { localCacheRoot }, previewStorage: true }),
        }));
        assert.equal(preview.status, 200);
        assert.equal((await preview.json()).pathChanged, pathChanged);
        assert.equal(new BridgeStore({ dataDir }).getStorageConfig().effectiveLocalCacheRoot, path.resolve(customCacheRoot));
      }

      // Logout safety boundary on custom localCacheRoot: managed subdir removable, unmarked external dir preserved
      assert.equal(isSafeRemovableLocalAuthDir(newAgDir, path.join(dataDir, 'auth'), { extraManagedRoot: customCacheRoot }), true);
      const unmarkedCustom = path.join(customCacheRoot, 'unmarked-dir');
      fs.mkdirSync(unmarkedCustom, { recursive: true });
      assert.equal(isSafeRemovableLocalAuthDir(unmarkedCustom, path.join(dataDir, 'auth'), { extraManagedRoot: customCacheRoot }), false);

      // 4b. Per-engine model hiding (Antigravity + Codex)
      const initialAg = await registeredAdapter.listModels('antigravity');
      const initialCx = await registeredAdapter.listModels('codex');
      assert.ok(initialAg.length > 3 && initialCx.length > 3);

      // Attempting to hide ALL Antigravity models returns 400
      const allHiddenResp = await postSettings(new Request('http://local/api/agent-bridge/settings', {
        method: 'POST',
        headers: jsonHdr,
        body: JSON.stringify({ engines: { antigravity: { hiddenModels: initialAg.map((m) => m.id) } } }),
      }));
      assert.equal(allHiddenResp.status, 400);

      // Hide current default Antigravity model (`gemini-4-neon`) + `gemini-pro-orchestrator-argon`, and 2 Codex models
      emittedEvents.length = 0;
      const hideResp = await postSettings(new Request('http://local/api/agent-bridge/settings', {
        method: 'POST',
        headers: jsonHdr,
        body: JSON.stringify({
          engines: {
            antigravity: { hiddenModels: ['gemini-4-neon', 'gemini-pro-orchestrator-argon'] },
            codex: { hiddenModels: ['gpt-5.6-sol', 'gpt-5.6-luna'] },
          },
        }),
      }));
      assert.equal(hideResp.status, 200);
      const hideJson = await hideResp.json();
      assert.equal(hideJson.ok, true);
      // Auto-adjusted defaultModel away from hidden gemini-4-neon
      assert.notEqual(hideJson.state.engines.antigravity.defaultModel, 'gemini-4-neon');
      // Full catalog still returned to Settings UI so user can re-enable hidden models!
      assert.equal(hideJson.state.engines.antigravity.models.length, initialAg.length);
      assert.deepEqual(hideJson.state.engines.antigravity.hiddenModels, ['gemini-4-neon', 'gemini-pro-orchestrator-argon']);
      assert.deepEqual(hideJson.state.engines.codex.hiddenModels, ['gpt-5.6-sol', 'gpt-5.6-luna']);

      // Immediate llm/models-updated emitted for both providers
      assert.ok(emittedEvents.some((e) => e.ev === 'llm/models-updated' && e.payload === 'antigravity'));
      assert.ok(emittedEvents.some((e) => e.ev === 'llm/models-updated' && e.payload === 'codex'));

      // DSH listModels() now filters out hidden models cleanly
      const visibleAg = await registeredAdapter.listModels('antigravity');
      const visibleCx = await registeredAdapter.listModels('codex');
      assert.equal(visibleAg.length, initialAg.length - 2);
      assert.equal(visibleAg.some((m) => m.id === 'gemini-4-neon' || m.id === 'gemini-pro-orchestrator-argon'), false);
      assert.equal(visibleCx.length, initialCx.length - 2);
      assert.equal(visibleCx.some((m) => m.id === 'gpt-5.6-sol' || m.id === 'gpt-5.6-luna'), false);

      // Historical sessions using hidden models still resolve cleanly via resolveModel()
      const resolvedHiddenAg = await registeredAdapter.resolveModel('antigravity', 'gemini-4-neon');
      assert.equal(resolvedHiddenAg.id, 'gemini-4-neon');
      assert.ok(resolvedHiddenAg.reasoning?.efforts?.length >= 3);
      const resolvedHiddenCx = await registeredAdapter.resolveModel('codex', 'gpt-5.6-sol');
      assert.equal(resolvedHiddenCx.id, 'gpt-5.6-sol');
      assert.ok(resolvedHiddenCx.reasoning?.efforts?.length >= 3);

      // UI bundle exposes storage card, model visibility chips, and zero colored emojis
      const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
      assert.match(uiSrc, /data-storage-card/);
      assert.match(uiSrc, /data-model-visibility/);
      assert.match(uiSrc, /dab-model-chip/);
      assert.match(uiSrc, /function LocalStorageSettings/);
      assert.equal(/[💻🖥️📁✅❌📋🔧⏳]/u.test(uiSrc), false);
    } finally {
      for (const d of disposers) {
        try { await d(); } catch {}
      }
    }
  });

  await test('Self-contained DSH host restart: capability guardrails, request fence, respawn builder & API flow', async () => {
    const fakeEntry = path.join(tmpRoot, 'dsh-bin.js');
    fs.writeFileSync(fakeEntry, '// mock dsh entry\n', 'utf8');
    const remoteArgv = [
      'C:\\node\\node.exe',
      fakeEntry,
      '--profile', 'web',
      '--host', '127.0.0.1',
      '--port', '3080',
      '--no-open',
      '--public-url', 'https://dsh.example.ts.net:8444',
      '--trusted-host', 'dsh.example.ts.net:8444',
      '--trusted-host', 'dsh.example.ts.net',
    ];

    // 1. CLI argument parsing
    const cli = parseDshCliArgs(remoteArgv, {});
    assert.equal(cli.listenPort, 3080);
    assert.equal(cli.bindHost, '127.0.0.1');
    assert.equal(cli.trustedAuthorities.has('dsh.example.ts.net:8444'), true);
    assert.equal(cli.trustedHostnames.has('dsh.example.ts.net'), true);
    assert.equal(parseDshCliArgs(['node', fakeEntry], { DSH_PORT: '4090' }).listenPort, 4090);

    const detectMockHost = (options) => detectHostRestartCapability({
      execPath: 'node',
      execArgv: [],
      env: {},
      pid: 42,
      isTTY: false,
      fileExists: (file) => fs.existsSync(file) && file !== '/.dockerenv',
      ...options,
    });
    // 2. Guardrail 2a: Environment anti-suicide detection
    assert.equal(
      detectMockHost({ versions: { node: '22.0.0', electron: '34.0.0' }, argv: remoteArgv, inspectorUrl: undefined }).reason,
      'electron'
    );
    assert.equal(
      detectMockHost({ versions: { node: '22.0.0' }, execPath: 'C:\\Apps\\DeepSeek Harness.exe', argv: remoteArgv, inspectorUrl: undefined }).reason,
      'electron'
    );
    assert.equal(
      detectMockHost({ versions: { node: '22.0.0' }, argv: remoteArgv, inspectorUrl: 'ws://127.0.0.1:9229/abc' }).reason,
      'debugger'
    );
    assert.equal(
      detectMockHost({ versions: { node: '22.0.0' }, argv: remoteArgv, execArgv: ['--inspect=9229'], inspectorUrl: undefined }).reason,
      'debugger'
    );
    assert.equal(
      detectMockHost({ versions: { node: '22.0.0' }, argv: remoteArgv, env: { NODE_OPTIONS: '--inspect-brk' }, inspectorUrl: undefined }).reason,
      'debugger'
    );
    // systemd 2-signal check: ppid=1 OR parent comm='systemd' blocked; shell parent allowed
    assert.equal(
      detectMockHost({
        versions: { node: '22.0.0' },
        argv: remoteArgv,
        platform: 'linux',
        env: { INVOCATION_ID: 'abc123' },
        ppid: 1,
        inspectorUrl: undefined,
      }).reason,
      'systemd'
    );
    assert.equal(
      detectMockHost({
        versions: { node: '22.0.0' },
        argv: remoteArgv,
        platform: 'linux',
        env: { JOURNAL_STREAM: '8:12345' },
        ppid: 1450,
        readParentComm: () => 'systemd',
        inspectorUrl: undefined,
      }).reason,
      'systemd'
    );
    assert.equal(
      detectMockHost({
        versions: { node: '22.0.0' },
        argv: remoteArgv,
        platform: 'linux',
        env: { INVOCATION_ID: 'inherited-from-terminal' },
        ppid: 1450,
        readParentComm: () => 'bash',
        inspectorUrl: undefined,
      }).supported,
      true
    );
    assert.equal(
      detectMockHost({
        versions: { node: '22.0.0' },
        argv: ['node', path.join(tmpRoot, 'does-not-exist.js')],
        inspectorUrl: undefined,
      }).reason,
      'missing_entrypoint'
    );
    const okCap = detectMockHost({
      versions: { node: '22.0.0' },
      argv: remoteArgv,
      platform: 'win32',
      env: {},
      inspectorUrl: undefined,
    });
    assert.equal(okCap.supported, true);
    assert.equal(okCap.listenPort, 3080);

    // 3. Guardrail 2b: HTTP request security fence
    const mkReq = (url, headers = {}) => new Request(url, { method: 'POST', headers });
    // Cross-site blocked
    assert.equal(
      validateRestartRequest(
        mkReq('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
          host: '127.0.0.1:3080',
          origin: 'http://127.0.0.1:3080',
          'sec-fetch-site': 'cross-site',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      false
    );
    // Missing custom header blocked
    assert.equal(
      validateRestartRequest(
        mkReq('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
          host: '127.0.0.1:3080',
          origin: 'http://127.0.0.1:3080',
        }),
        { argv: remoteArgv }
      ).ok,
      false
    );
    // Mismatched Origin/Host blocked
    assert.equal(
      validateRestartRequest(
        mkReq('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
          host: '127.0.0.1:3080',
          origin: 'http://127.0.0.1:9999',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      false
    );
    // Origin: null blocked
    assert.equal(
      validateRestartRequest(
        mkReq('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
          host: '127.0.0.1:3080',
          origin: 'null',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      false
    );
    // Loopback with untrusted proxy forwarding header blocked
    assert.equal(
      validateRestartRequest(
        mkReq('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
          host: '127.0.0.1:3080',
          origin: 'http://127.0.0.1:3080',
          'x-forwarded-for': '203.0.113.9',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      false
    );
    // Undeclared external host blocked
    assert.equal(
      validateRestartRequest(
        mkReq('https://evil.example.com/api/agent-bridge/runtime/restart', {
          host: 'evil.example.com',
          origin: 'https://evil.example.com',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      false
    );
    // Direct loopback same-origin allowed
    assert.equal(
      validateRestartRequest(
        mkReq('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
          host: '127.0.0.1:3080',
          origin: 'http://127.0.0.1:3080',
          'sec-fetch-site': 'same-origin',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      true
    );
    // Tailscale Serve Case A (preserved trusted Host) allowed
    assert.equal(
      validateRestartRequest(
        mkReq('https://dsh.example.ts.net:8444/api/agent-bridge/runtime/restart', {
          host: 'dsh.example.ts.net:8444',
          origin: 'https://dsh.example.ts.net:8444',
          'x-forwarded-for': '100.64.1.2',
          'sec-fetch-site': 'same-origin',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      true
    );
    // Tailscale Serve Case B (Host rewritten to loopback + X-Forwarded-Host trusted) allowed
    assert.equal(
      validateRestartRequest(
        mkReq('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
          host: '127.0.0.1:3080',
          'x-forwarded-host': 'dsh.example.ts.net:8444',
          'x-forwarded-for': '100.64.1.2',
          origin: 'https://dsh.example.ts.net:8444',
          'sec-fetch-site': 'same-origin',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      true
    );
    // Mismatched X-Forwarded-Host rejected
    assert.equal(
      validateRestartRequest(
        mkReq('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
          host: '127.0.0.1:3080',
          'x-forwarded-host': 'evil.example.com',
          origin: 'https://dsh.example.ts.net:8444',
          'x-dsh-bridge-restart': '1',
        }),
        { argv: remoteArgv }
      ).ok,
      false
    );

    // 4. Respawn invocation & helper JS syntax check
    const winInv = buildRespawnInvocation(
      { execPath: "C:\\Program Files\\O'Reilly\\node.exe", args: ['bin.js', '--port', '3080'] },
      'win32'
    );
    assert.equal(winInv.command, 'powershell.exe');
    assert.equal(winInv.windowsHide, true);
    assert.equal(winInv.detached, false);
    assert.match(winInv.args[winInv.args.length - 1], /O''Reilly/);

    const posixInv = buildRespawnInvocation(
      { execPath: '/usr/bin/node', args: ['/opt/dsh/bin.js', '--port', '3080'] },
      'linux'
    );
    assert.equal(posixInv.command, '/usr/bin/node');
    assert.equal(posixInv.detached, true);

    const helperSrc = buildRestartHelperSource({
      oldPid: 99999,
      launch: { execPath: process.execPath, args: [fakeEntry, '--port', '3080'], cwd: tmpRoot },
      listenPort: 3080,
      logFile: path.join(tmpRoot, 'host-restart.log'),
      platform: 'win32',
    });
    // Must be valid Node.js syntax
    new Function(helperSrc);
    assert.match(helperSrc, /probePort/);
    assert.match(helperSrc, /3080/);

    // 5. End-to-end API route wiring & active-turn reporting
    const dataDir = path.join(tmpRoot, 'restart-api-test');
    const registeredRoutes = new Map();
    const disposers = [];
    let scheduledCalls = 0;
    const mockAgents = new Map([
      ['s-running', { id: 's-running', status: 'running', session: { id: 's-running' } }],
      ['s-idle', { id: 's-idle', status: 'idle', session: { id: 's-idle' } }],
    ]);
    const mockCtx = {
      logger: { info() {}, warn() {}, error() {} },
      llm: { registerAdapter: () => () => {} },
      agents: {
        values: () => mockAgents.values(),
        get: (id) => mockAgents.get(id),
        turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 1 }),
      },
      agentPresets: { presetForSession: () => 'external-agent', list: () => [{ id: 'external-agent' }] },
      connection: {
        fetch: {
          register(route) {
            registeredRoutes.set(route.path, route);
            return () => registeredRoutes.delete(route.path);
          },
        },
      },
      get(key) { return this[key]; },
      inject(deps, cb) { if (deps.every((d) => this[d])) cb(this); },
      effect(fn) {
        const d = fn();
        if (typeof d === 'function') disposers.push(d);
        return () => {};
      },
      on() {},
      emit() {},
    };

    try {
      createApply({
        detectRestartCapability: () => okCap,
        scheduleRestart: (opts) => {
          scheduledCalls += 1;
          return { ok: true, alreadyScheduled: false, pid: process.pid, helperPid: 12345, listenPort: 3080, logFile: path.join(opts.dataDir, 'runtime', 'host-restart.log') };
        },
      })(mockCtx, { dataDir, enableHostRestart: true });

      const getState = registeredRoutes.get('/api/agent-bridge/state').fetch;
      const postRestart = registeredRoutes.get('/api/agent-bridge/runtime/restart').fetch;

      const stateResp = await getState(new Request('http://127.0.0.1:3080/api/agent-bridge/state'));
      const stateJson = await stateResp.json();
      assert.equal(stateJson.ok, true);
      assert.ok(stateJson.state.runtime.bootId);
      assert.ok(stateJson.state.runtime.startedAt);
      assert.equal(stateJson.state.runtime.activeAgentTurns, 1);
      assert.equal(stateJson.state.runtime.restart.supported, true);

      // Missing custom header -> 403
      const noHdr = await postRestart(new Request('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
        method: 'POST',
        headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
        body: JSON.stringify({ confirm: true }),
      }));
      assert.equal(noHdr.status, 403);

      // Missing confirm: true -> 400
      const noConfirm = await postRestart(new Request('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
        method: 'POST',
        headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', 'x-dsh-bridge-restart': '1' },
        body: JSON.stringify({ confirm: false }),
      }));
      assert.equal(noConfirm.status, 400);
      assert.equal(scheduledCalls, 0);

      // Valid request + confirm: true -> 202 Accepted
      const okResp = await postRestart(new Request('http://127.0.0.1:3080/api/agent-bridge/runtime/restart', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3080',
          origin: 'http://127.0.0.1:3080',
          'sec-fetch-site': 'same-origin',
          'x-dsh-bridge-restart': '1',
        },
        body: JSON.stringify({ confirm: true }),
      }));
      assert.equal(okResp.status, 202);
      const okJson = await okResp.json();
      assert.equal(okJson.ok, true);
      assert.equal(okJson.bootId, stateJson.state.runtime.bootId);
      assert.equal(scheduledCalls, 1);

      // UI assertions: restart button, 2-step confirmation, custom header, bootId polling, zero colored emojis
      const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
      assert.match(uiSrc, /'data-advanced-settings':[\s\S]*?jsx\(Maintenance/);
      assert.match(uiSrc, /restartSupported && button\(t\('settings.restartDsh'\)/);
      assert.match(uiSrc, /data-host-restart-confirm/);
      assert.match(uiSrc, /x-dsh-bridge-restart/);
      assert.match(uiSrc, /expectedOldBootId/);
      assert.equal(/[💻🖥️📁✅❌📋🔧⏳]/u.test(uiSrc), false);
    } finally {
      for (const d of disposers) {
        try { await d(); } catch {}
      }
    }
  });

  await test('v1.5 (P1-1): Remote mounts management routes list status, reattach missing anchors, and unmount cleanly', async () => {
    const dataDir = path.join(tmpRoot, 'mounts-api-test');
    const workspaces = new Map();
    let wsSeq = 0;
    const mockWsReg = {
      list: () => [...workspaces.values()],
      get: (id) => workspaces.get(id) || null,
      async create(p, title) {
        for (const existing of workspaces.values()) {
          if (existing.path === p) return existing;
        }
        const id = `ws-${++wsSeq}`;
        const ws = { id, path: p, title };
        workspaces.set(id, ws);
        return ws;
      },
      async delete(id) {
        workspaces.delete(id);
      },
    };

    const registeredRoutes = new Map();
    const disposers = [];
    const mockCtx = {
      logger: { info() {}, warn() {}, error() {} },
      llm: { registerAdapter: () => () => {} },
      agents: { get: () => undefined, list: () => [] },
      agentPresets: { list: () => [], presetForSession: () => 'external-agent' },
      workspaceRegistry: mockWsReg,
      get(k) { return this[k]; },
      on() {},
      emit() {},
      inject(deps, cb) {
        if (deps.includes('connection')) {
          cb({
            connection: {
              fetch: {
                register(def) {
                  registeredRoutes.set(def.path, def);
                  return () => registeredRoutes.delete(def.path);
                },
              },
            },
            effect(fn) {
              const d = fn();
              if (typeof d === 'function') disposers.push(d);
            },
          });
        } else if (deps.includes('workspaceRegistry')) {
          cb({ workspaceRegistry: mockWsReg, effect() {} });
        }
      },
      effect(fn) {
        const d = fn();
        if (typeof d === 'function') disposers.push(d);
      },
    };

    try {
      applyPlugin(mockCtx, { dataDir });

      // Create an SSH host via API and seed a mount record whose anchor & sidebar entry were removed
      const saveHostRes = await registeredRoutes.get('/api/agent-bridge/hosts/save').fetch(
        new Request('http://dsh.internal/api/agent-bridge/hosts/save', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'Compute Node', sshTarget: 'compute-1' }),
        })
      );
      const savedHost = (await saveHostRes.json()).host;

      const anchorDir = path.join(dataDir, 'anchors', savedHost.id, 'mnt-proj-01');
      // Seed directly into config.json via a second BridgeStore instance and reload isn't needed;
      // use MountManager's reattach/remove via persisted mount record on disk before plugin mount:
      const seedStore = new BridgeStore({ dataDir });
      seedStore.addMountRecord({
        id: 'mnt-proj-01',
        hostId: savedHost.id,
        title: 'Compute Node · proj',
        remotePath: '/srv/proj',
        localAnchor: anchorDir,
        workspaceId: null,
      });

      // Re-mount plugin so its in-memory store picks up the seeded mount cleanly
      for (const d of disposers.splice(0)) await d();
      applyPlugin(mockCtx, { dataDir });

      // 1. GET /state reports mount with anchorExists=false, inSidebar=false
      const st1 = await (await registeredRoutes.get('/api/agent-bridge/state').fetch(
        new Request('http://dsh.internal/api/agent-bridge/state')
      )).json();
      assert.equal(st1.state.mounts.length, 1);
      assert.equal(st1.state.mounts[0].id, 'mnt-proj-01');
      assert.equal(st1.state.mounts[0].anchorExists, false);
      assert.equal(st1.state.mounts[0].inSidebar, false);

      // 2. POST /mounts/reattach restores anchor dir, marker file, and sidebar workspace
      const reRes = await (await registeredRoutes.get('/api/agent-bridge/mounts/reattach').fetch(
        new Request('http://dsh.internal/api/agent-bridge/mounts/reattach', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mountId: 'mnt-proj-01' }),
        })
      )).json();
      assert.equal(reRes.ok, true);
      assert.equal(reRes.mount.anchorExists, true);
      assert.equal(reRes.mount.inSidebar, true);
      assert.equal(fs.existsSync(path.join(anchorDir, '.dsh-remote-mount.json')), true);
      assert.equal(workspaces.size, 1);

      // 3. POST /mounts/remove deletes sidebar workspace, removes anchor dir, and clears mounts list
      const rmRes = await (await registeredRoutes.get('/api/agent-bridge/mounts/remove').fetch(
        new Request('http://dsh.internal/api/agent-bridge/mounts/remove', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mountId: 'mnt-proj-01' }),
        })
      )).json();
      assert.equal(rmRes.ok, true);
      assert.equal(rmRes.state.mounts.length, 0);
      assert.equal(workspaces.size, 0);
      assert.equal(fs.existsSync(anchorDir), false);
    } finally {
      for (const d of disposers) {
        try { await d(); } catch {}
      }
    }
  });

  await test('v1.5 (P1-4): Multi-client remote auth path isolation, legacy compatibility & smooth migration', async () => {
    // 1. Fresh store defaults to per-client isolated layout with deterministic clientId
    const freshDir = path.join(tmpRoot, 'remote-auth-fresh');
    const freshStore1 = new BridgeStore({ dataDir: freshDir });
    const freshStore2 = new BridgeStore({ dataDir: freshDir });
    assert.equal(freshStore1.getClientId(), freshStore2.getClientId());
    assert.notEqual(deriveClientId('/dir/a', 'host-a'), deriveClientId('/dir/b', 'host-a'));
    assert.equal(freshStore1.getStorageConfig().remoteAuthLayout, 'per-client');

    const newSsh = freshStore1.upsertHost({ name: 'Lab Box', sshTarget: 'lab-box' });
    const isoAg = freshStore1.getAuthDirForHost(newSsh, 'antigravity');
    const isoCx = freshStore1.getAuthDirForHost(newSsh, 'codex');
    assert.match(isoAg, /^~\/\.dsh-agent-bridge\/auth\/clients\/[a-z0-9._-]+\/lab-box\/antigravity$/);
    assert.match(isoCx, /^~\/\.dsh-agent-bridge\/auth\/clients\/[a-z0-9._-]+\/lab-box\/codex$/);
    assert.equal(isSafeRemovableRemoteAuthDir(isoAg), true);
    assert.equal(isSafeRemovableRemoteAuthDir(isoCx), true);
    assert.equal(freshStore1.getRemoteAuthMigrationInfo(newSsh, 'antigravity').usingLegacyDefault, false);
    assert.equal(freshStore1.getRemoteAuthMigrationInfo(newSsh, 'antigravity').canMigrate, false);

    // 2. Pre-1.5.0 config with existing SSH host preserves legacy shared path without silent logout
    const legacyDir = path.join(tmpRoot, 'remote-auth-legacy');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'config.json'),
      JSON.stringify({
        version: 1,
        hosts: [
          { id: 'local', type: 'local', name: 'Local', cliPaths: {}, env: {} },
          { id: 'gpu-old', type: 'ssh', name: 'GPU Old', sshTarget: 'gpu-old', cliPaths: {}, env: {} },
        ],
        auth: { 'gpu-old': { antigravity: { status: 'logged_in', account: 'dev@example.com' } } },
      }),
      'utf8'
    );
    const legacyStore = new BridgeStore({ dataDir: legacyDir });
    assert.equal(legacyStore.getStorageConfig().remoteAuthLayout, 'legacy');
    const oldHost = legacyStore.getHost('gpu-old');
    assert.equal(legacyStore.getAuthDirForHost(oldHost, 'antigravity'), `${DEFAULT_REMOTE_AUTH_BASE}/antigravity`);
    assert.equal(legacyStore.getAuthDirForHost(oldHost, 'codex'), `${DEFAULT_REMOTE_AUTH_BASE}/codex`);
    const migInfo = legacyStore.getRemoteAuthMigrationInfo(oldHost, 'antigravity');
    assert.equal(migInfo.usingLegacyDefault, true);
    assert.equal(migInfo.canMigrate, true);

    // Adding a brand-new SSH host on a legacy store still gets isolated paths immediately
    const newerHost = legacyStore.upsertHost({ name: 'GPU New', sshTarget: 'gpu-new' });
    assert.equal(legacyStore.getRemoteAuthMigrationInfo(newerHost, 'antigravity').usingLegacyDefault, false);
    assert.match(legacyStore.getAuthDirForHost(newerHost, 'antigravity'), /\/auth\/clients\/.+\/gpu-new\/antigravity$/);

    // 3. buildRemoteAuthMigrationScript validates strict boundaries & preserves source
    assert.throws(() => buildRemoteAuthMigrationScript({ sourceDir: '~/.dsh-agent-bridge/auth/antigravity', targetDir: '~/.ssh' }));
    assert.throws(() => buildRemoteAuthMigrationScript({ sourceDir: '~/.dsh-agent-bridge/auth/antigravity', targetDir: '~/.dsh-agent-bridge/auth/antigravity' }));
    assert.throws(() => buildRemoteAuthMigrationScript({ sourceDir: '~/.dsh-agent-bridge/auth/../.ssh', targetDir: isoAg }));
    const migScript = buildRemoteAuthMigrationScript({
      sourceDir: '~/.dsh-agent-bridge/auth/antigravity',
      targetDir: isoAg,
    });
    assert.match(migScript, /REFUSE_SYMLINK/);
    assert.match(migScript, /REFUSE_BOUNDARY/);
    assert.match(migScript, /\.dsh-bridge-auth-managed/);
    assert.match(migScript, /\.dsh-bridge-runtime\.json/);
    assert.equal(migScript.includes('rm -rf "$SRC"'), false);

    // 4. POST /api/agent-bridge/hosts/migrate-remote-auth rolls back on error and upgrades cleanly on success
    const registeredRoutes = new Map();
    const disposers = [];
    let shouldFailCopy = true;
    const migCalls = [];
    const mockCtx = {
      logger: { info() {}, warn() {}, error() {} },
      llm: { registerAdapter: () => () => {} },
      agents: { get: () => undefined, list: () => [] },
      agentPresets: { list: () => [], presetForSession: () => 'external-agent' },
      get(k) { return this[k]; },
      on() {},
      emit() {},
      inject(deps, cb) {
        if (deps.includes('connection')) {
          cb({
            connection: {
              fetch: {
                register(def) {
                  registeredRoutes.set(def.path, def);
                  return () => registeredRoutes.delete(def.path);
                },
              },
            },
            effect(fn) {
              const d = fn();
              if (typeof d === 'function') disposers.push(d);
            },
          });
        }
      },
      effect(fn) {
        const d = fn();
        if (typeof d === 'function') disposers.push(d);
      },
    };

    try {
      applyPlugin(mockCtx, {
        dataDir: legacyDir,
        _migrateRemoteAuthDir: async ({ host, sourceDir, targetDir }) => {
          migCalls.push({ hostId: host.id, sourceDir, targetDir });
          if (shouldFailCopy) return { ok: false, error: 'SSH unreachable' };
          return { ok: true, status: 'copied', copied: true, fileCount: 7, sourceDir, targetDir, preservedSource: true };
        },
      });

      const migrateRoute = registeredRoutes.get('/api/agent-bridge/hosts/migrate-remote-auth').fetch;
      const failRes = await migrateRoute(new Request('http://dsh.internal/api/agent-bridge/hosts/migrate-remote-auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: 'gpu-old', copyExisting: true }),
      }));
      assert.equal(failRes.status, 400);
      // Host MUST still remain on legacy layout after failed copy
      const stillLegacy = new BridgeStore({ dataDir: legacyDir });
      assert.equal(stillLegacy.getRemoteAuthMigrationInfo(stillLegacy.getHost('gpu-old'), 'antigravity').usingLegacyDefault, true);

      shouldFailCopy = false;
      const okRes = await migrateRoute(new Request('http://dsh.internal/api/agent-bridge/hosts/migrate-remote-auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: 'gpu-old', copyExisting: true }),
      }));
      assert.equal(okRes.status, 200);
      const okJson = await okRes.json();
      assert.equal(okJson.ok, true);
      assert.equal(okJson.results.length, 2);
      assert.equal(okJson.results.every((r) => r.status === 'copied'), true);
      const migratedHostState = okJson.state.hosts.find((h) => h.id === 'gpu-old');
      assert.equal(migratedHostState.remoteAuth.antigravity.usingLegacyDefault, false);
      assert.equal(migratedHostState.remoteAuth.antigravity.canMigrate, false);
      assert.equal(okJson.state.storage.remoteAuthLayout, 'per-client');
    } finally {
      for (const d of disposers) {
        try { await d(); } catch {}
      }
    }
  });

  await test('Batch 2: Damaged or unreadable store files fail loading and retain their contents', () => {
    const dataDir = fs.mkdtempSync(path.join(tmpRoot, 'damaged-store-'));
    const configFile = path.join(dataDir, 'config.json');
    for (const source of ['{"storage":', 'null', '[]']) {
      fs.writeFileSync(configFile, source);
      assert.throws(() => new BridgeStore({ dataDir }).updateSettings({ presetId: 'wrong' }), /config\.json/);
      assert.equal(fs.readFileSync(configFile, 'utf8'), source);
    }
    const original = fs.readFileSync;
    const read = mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file === configFile) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return original(file, ...args);
    });
    try {
      assert.throws(() => new BridgeStore({ dataDir }), /EACCES/);
    } finally {
      read.mock.restore();
    }
    assert.equal(fs.readFileSync(configFile, 'utf8'), '[]');
    fs.unlinkSync(configFile);
    const store = new BridgeStore({ dataDir });
    fs.writeFileSync(store.linksFile, '{');
    assert.throws(() => new BridgeStore({ dataDir }), /links\.json/);
    assert.equal(fs.readFileSync(store.linksFile, 'utf8'), '{');
  });

  await test('Batch 2: Validation and failed atomic rename leave settings intact and retryable', () => {
    const dataDir = path.join(tmpRoot, 'atomic-settings');
    const store = new BridgeStore({ dataDir });
    const previous = store.updateSettings({ presetId: 'before' });
    const onDisk = fs.readFileSync(store.configFile, 'utf8');
    assert.throws(() => store.updateSettings({
      presetId: 'after',
      subagents: { enabled: false },
      automation: { enabled: true },
      engines: { codex: { enabled: false } },
      storage: { localCacheRoot: path.parse(dataDir).root },
    }));
    assert.equal(store.getConfig(), previous);
    assert.equal(previous.engines.codex.enabled, true);
    assert.equal(previous.subagents.enabled, true);
    assert.equal(previous.automation.enabled, false);
    assert.equal(fs.readFileSync(store.configFile, 'utf8'), onDisk);
    const rename = mock.method(fs, 'renameSync', () => {
      throw Object.assign(new Error('file locked'), { code: 'EPERM' });
    });
    try {
      assert.throws(() => store.updateSettings({ presetId: 'after' }), { code: 'EPERM', retryable: true });
      assert.equal(store.getConfig(), previous);
      assert.equal(fs.readFileSync(store.configFile, 'utf8'), onDisk);
      assert.deepEqual(fs.readdirSync(dataDir), ['config.json']);
    } finally {
      rename.mock.restore();
    }
    assert.equal(store.updateSettings({ presetId: 'after' }).presetId, 'after');
    assert.equal(new BridgeStore({ dataDir }).getPresetId(), 'after');
  });

  await test('Batch 2: New client IDs are anonymous and legacy IDs survive saving settings', () => {
    const dataDir = fs.mkdtempSync(path.join(tmpRoot, 'anonymous-id-'));
    assert.match(deriveClientId(dataDir, 'sensitive-hostname'), /^c-[0-9a-f]{12}$/);
    const fresh = new BridgeStore({ dataDir });
    assert.match(fresh.getClientId(), /^c-[0-9a-f]{12}$/);
    fs.writeFileSync(fresh.configFile, JSON.stringify({ storage: { clientId: 'legacy-host-abc123' } }));
    const legacy = new BridgeStore({ dataDir });
    legacy.updateSettings({ ui: { showSidebarEntry: true } });
    assert.equal(JSON.parse(fs.readFileSync(legacy.configFile, 'utf8')).storage.clientId, 'legacy-host-abc123');
    assert.match(legacy.getStorageConfig().isolatedRemoteAuthBase, /\/legacy-host-abc123$/);
  });

  await test('Batch 2: Unmount preserves the record on sidebar failure and preserves user files on retry', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'safe-unmount') });
    const localAnchor = store.getAnchorDir('ssh', 'mount-safe');
    const marker = path.join(localAnchor, '.dsh-remote-mount.json');
    const userFile = path.join(localAnchor, 'notes.txt');
    fs.mkdirSync(localAnchor, { recursive: true });
    fs.writeFileSync(marker, '{"managedBy":"dsh-agent-bridge","mountId":"mount-safe"}');
    fs.writeFileSync(userFile, 'keep');
    store.addMountRecord({ id: 'mount-safe', hostId: 'ssh', remotePath: '/project', localAnchor, workspaceId: 'workspace' });
    const workspace = { id: 'workspace', path: localAnchor };
    let unavailable = true;
    const mountManager = new MountManager({
      store,
      workspaceRegistry: {
        get: () => workspace,
        async delete(id) {
          assert.equal(id, workspace.id);
          assert.ok(store.getMount('mount-safe'));
          assert.equal(fs.existsSync(marker), true);
          if (unavailable) throw new Error('sidebar unavailable');
        },
      },
    });
    await assert.rejects(() => mountManager.removeMount('mount-safe'), /sidebar unavailable/);
    assert.ok(new BridgeStore({ dataDir: store.dataDir }).getMount('mount-safe'));
    assert.equal(fs.readFileSync(userFile, 'utf8'), 'keep');
    unavailable = false;
    const removed = await mountManager.removeMount('mount-safe');
    assert.ok(removed.warning);
    assert.equal(fs.readFileSync(userFile, 'utf8'), 'keep');
    assert.equal(fs.existsSync(marker), true);
    assert.equal(new BridgeStore({ dataDir: store.dataDir }).getMount('mount-safe'), null);
  });

  await test('Batch 2: Host restart requires explicit opt-in and fences containers, supervisors and TTYs', async () => {
    const cap = (options = {}) => detectHostRestartCapability({
      versions: { node: process.versions.node },
      execPath: 'node',
      argv: ['node', 'fake.js', '--host=192.0.2.8', '--port=3080'],
      execArgv: [],
      env: {},
      pid: 42,
      platform: 'linux',
      isTTY: false,
      fileExists: (file) => file === 'fake.js',
      ...options,
    });
    assert.equal(cap({ pid: 1 }).reason, 'container');
    assert.equal(cap({ fileExists: (file) => file === '/.dockerenv' }).reason, 'container');
    for (const key of ['PM2_HOME', 'pm_id', 'LAUNCH_JOB_LABEL', 'NODEMON']) {
      assert.equal(cap({ env: { [key]: 'set' } }).reason, 'supervisor');
    }
    assert.equal(cap({ platform: 'win32', env: { WINSW_SERVICE_ID: 'dsh' } }).reason, 'supervisor');
    assert.equal(cap({ platform: 'win32', env: { SESSIONNAME: 'Services' } }).reason, 'supervisor');
    assert.equal(cap({ isTTY: true }).reason, 'tty');
    assert.equal(cap({ isTTY: true, env: { DSH_BRIDGE_ALLOW_TTY_RESTART: '1' } }).supported, true);
    const supported = cap();
    assert.equal(supported.bindHost, '192.0.2.8');
    const helper = buildRestartHelperSource({
      oldPid: 42,
      launch: { execPath: process.execPath, argv: ['fake.js'], cwd: tmpRoot },
      listenPort: supported.listenPort,
      bindHost: supported.bindHost,
    });
    assert.match(helper, /"probeHost":"192\.0\.2\.8"/);

    let detections = 0;
    const mount = createApply({
      detectRestartCapability: () => { detections++; return supported; },
      scheduleRestart: () => assert.fail('Restart scheduler must remain untouched'),
    });
    const plugin = mountTestPlugin(path.join(tmpRoot, 'restart-default'), { mount });
    try {
      const { state } = await (await plugin.request('state')).json();
      assert.equal(state.runtime.restart.supported, false);
      assert.equal(state.runtime.restart.reason, 'disabled');
      const response = await plugin.request('runtime/restart', { confirm: true });
      assert.equal(response.status, 403);
      assert.equal((await response.json()).reason, 'disabled');
      assert.equal(detections, 0);
    } finally {
      await plugin.cleanup();
    }
  });

  await test('Batch 2: OAuth callback relay and manual submission reject a missing or incorrect state', async () => {
    const reserve = http.createServer();
    await new Promise((resolve, reject) => {
      reserve.once('error', reject);
      reserve.listen(0, '127.0.0.1', resolve);
    });
    const redirectUri = `http://127.0.0.1:${reserve.address().port}/auth/callback`;
    await new Promise((resolve) => reserve.close(resolve));
    const expectedState = 'example-state';
    const authUrl = new URL('https://example.invalid/authorize');
    authUrl.searchParams.set('state', expectedState);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    const methods = [
      mock.method(CodexAppServerClient.prototype, 'ensureStarted', async () => {}),
      mock.method(CodexAppServerClient.prototype, 'startLogin', async () => ({ loginId: 'login', authUrl: authUrl.href })),
      mock.method(CodexAppServerClient.prototype, 'cancelLogin', async () => {}),
      mock.method(CodexAppServerClient.prototype, 'dispose', async () => {}),
    ];
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'oauth-state') });
    const host = store.upsertHost({ name: 'Test', sshTarget: 'oauth-host.invalid' });
    const auth = new AuthManager({
      store,
      hostRunner: { buildCodexSpawnSpec: () => ({ command: 'unused', args: [], env: {} }) },
    });
    try {
      const flow = await auth.startLogin(host.id, 'codex');
      assert.equal(flow.localRelayActive, true);
      for (const suffix of ['', '&state=', '&state=wrong', '&state=example-state&state=wrong']) {
        const callback = `${redirectUri}?code=mock${suffix}`;
        assert.equal((await fetch(callback)).status, 400);
        await assert.rejects(() => auth.submitLogin(flow.flowId, callback), /状态/);
      }
      const valid = `${redirectUri}?code=mock&state=${expectedState}`;
      assert.equal(buildCodexCallbackReplayUrl(redirectUri, valid, expectedState), valid);
      assert.equal(auth.cancelLogin(flow.flowId), true);
      await Promise.all(auth.pendingCleanups);
      for (const missingState of [null, '']) {
        if (missingState === null) authUrl.searchParams.delete('state');
        else authUrl.searchParams.set('state', missingState);
        const missingFlow = await auth.startLogin(host.id, 'codex');
        assert.equal(missingFlow.localRelayActive, true);
        for (const callback of [valid, `${redirectUri}?code=mock&state=`]) {
          assert.throws(() => buildCodexCallbackReplayUrl(redirectUri, callback, missingState), /状态/);
          assert.equal((await fetch(callback)).status, 400);
          await assert.rejects(() => auth.submitLogin(missingFlow.flowId, callback), /状态/);
        }
        assert.equal(auth.cancelLogin(missingFlow.flowId), true);
        await Promise.all(auth.pendingCleanups);
      }
    } finally {
      await auth.dispose();
      for (const method of methods) method.mock.restore();
    }
  });

  await test('Batch 2: Host state redacts proxy credentials and secrets and saves round trips intact', async () => {
    const dataDir = path.join(tmpRoot, 'redacted-state');
    const plugin = mountTestPlugin(dataDir);
    const originals = {
      HTTP_PROXY: 'http://proxyuser:proxypass@127.0.0.1:3128',
      HTTPS_PROXY: 'http://127.0.0.1:3129',
      ALL_PROXY: 'proxyuser:proxypass@127.0.0.1:1080',
      OPENAI_API_KEY: 'test-key',
      API_TOKEN: 'test-token',
      MY_SECRET: 'test-secret',
      APP_PASSWORD: 'test-password',
      OTHER: 'visible',
    };
    try {
      const saved = await (await plugin.request('hosts/save', { id: 'local', env: originals })).json();
      const expected = {
        HTTP_PROXY: '[redacted]', HTTPS_PROXY: originals.HTTPS_PROXY, ALL_PROXY: '[redacted]',
        OPENAI_API_KEY: '[redacted]', API_TOKEN: '[redacted]', MY_SECRET: '[redacted]',
        APP_PASSWORD: '[redacted]', OTHER: 'visible',
      };
      assert.equal(saved.ok, true);
      assert.deepEqual(saved.host.env, expected);
      const stateResponse = await plugin.request('state');
      const stateText = await stateResponse.text();
      assert.doesNotMatch(stateText, /proxyuser|proxypass|test-(?:key|token|secret|password)/);
      const local = JSON.parse(stateText).state.hosts.find((host) => host.id === 'local');
      assert.deepEqual(local.env, expected);
      const roundTrip = await (await plugin.request('hosts/save', local)).json();
      assert.equal(roundTrip.ok, true);
      assert.deepEqual(roundTrip.host.env, expected);
      assert.deepEqual(new BridgeStore({ dataDir }).getLocalHost().env, originals);
      const noPrevious = await (await plugin.request('hosts/save', {
        sshTarget: 'other.invalid', platform: 'linux', env: { API_TOKEN: '[redacted]' },
      })).json();
      assert.equal(noPrevious.ok, true);
      assert.deepEqual(noPrevious.host.env, {});
    } finally {
      await plugin.cleanup();
    }
  });

  await test('Batch 2: SSH reverse forwarding requests require successful binding', () => {
    const host = { sshTarget: 'ssh-stub', sshArgs: ['-p', '2222'] };
    const withForward = buildSshBaseArgs(host, { reverseForward: { remotePort: 44123, localPort: 32080 } });
    assert.deepEqual(withForward.slice(withForward.indexOf('ExitOnForwardFailure=yes') - 1), [
      '-o', 'ExitOnForwardFailure=yes', '-R', '127.0.0.1:44123:127.0.0.1:32080', '-p', '2222', 'ssh-stub',
    ]);
    const withoutForward = buildSshBaseArgs(host);
    assert.equal(withoutForward.includes('-R'), false);
    assert.equal(withoutForward.includes('ExitOnForwardFailure=yes'), false);
  });

  await test('Batch 2: Host, mount and auth mutations publish only after atomic writes and remain retryable', () => {
    const dataDir = path.join(tmpRoot, 'atomic-entities');
    const store = new BridgeStore({ dataDir });
    store.updateSettings({ storage: { remoteAuthLayout: 'legacy' } });
    const host = store.upsertHost({ sshTarget: 'ssh-stub', remoteAuthScope: 'legacy' });
    const record = { id: 'mount', hostId: host.id, remotePath: '/project', localAnchor: dataDir };
    store.setLink('remote-session', { hostId: host.id, engine: 'codex' });
    store.setLink('local-session', { hostId: 'local', engine: 'codex' });
    const verifyWrite = (mutate, verify, failingFiles = [store.configFile]) => {
      const before = store.getConfig();
      const disk = fs.readFileSync(store.configFile, 'utf8');
      const links = fs.readFileSync(store.linksFile, 'utf8');
      const doRename = fs.renameSync;
      for (const failingFile of failingFiles) {
        const rename = mock.method(fs, 'renameSync', (from, to) => {
          if (to === failingFile) throw Object.assign(new Error('file locked'), { code: 'EPERM' });
          return doRename(from, to);
        });
        try {
          assert.throws(mutate, { code: 'EPERM', retryable: true });
          assert.equal(store.getConfig(), before);
          assert.deepEqual(before, JSON.parse(disk));
          assert.equal(fs.readFileSync(store.configFile, 'utf8'), disk);
          assert.equal(fs.readFileSync(store.linksFile, 'utf8'), links);
          assert.ok(store.getLink('remote-session'));
        } finally {
          rename.mock.restore();
        }
      }
      verify(mutate(), new BridgeStore({ dataDir }));
    };
    verifyWrite(() => store.addMountRecord(record), (result, reopened) => assert.deepEqual(reopened.getMount(record.id), result));
    verifyWrite(() => store.addMountRecord({ ...record, title: 'replacement' }), (result, reopened) => {
      assert.equal(result.title, 'replacement');
      assert.deepEqual(reopened.getMount(record.id), result);
    });
    verifyWrite(() => store.updateMountRecord(record.id, { workspaceId: 'updated' }), (result, reopened) => {
      assert.equal(result.workspaceId, 'updated');
      assert.deepEqual(reopened.getMount(record.id), result);
    });
    verifyWrite(() => store.setHostRemoteAuthScope(host.id), (result, reopened) => {
      assert.equal(result.remoteAuthScope, 'isolated');
      assert.equal(reopened.getHost(host.id).remoteAuthScope, 'isolated');
      assert.equal(reopened.getStorageConfig().remoteAuthLayout, 'per-client');
    });
    verifyWrite(() => store.setAuthRecord(host.id, 'codex', { status: 'logged_in' }), (result, reopened) => {
      assert.equal(result.status, 'logged_in');
      assert.deepEqual(reopened.getAuthRecord(host.id, 'codex'), result);
    });
    verifyWrite(() => store.deleteHost(host.id), (result, reopened) => {
      assert.equal(result, true);
      assert.equal(reopened.getHost(host.id), null);
      assert.equal(reopened.getAuthRecord(host.id, 'codex').status, 'logged_out');
      assert.equal(reopened.getLink('remote-session'), null);
      assert.equal(store.getLink('remote-session'), null);
      assert.ok(reopened.getLink('local-session'));
    }, [store.configFile, store.linksFile]);
  });

  await test('v0.1.2 Cut 5: readJsonBody enforces 256 KiB -> HTTP 413 and management POST enforces same-origin & JSON Content-Type', async () => {
    const dataDir = path.join(tmpRoot, 'v012-cut5-body-limit');
    const routes = new Map();
    const plugin = mountTestPlugin(dataDir, {
      overrides: {
        connection: {
          fetch: {
            register(route) {
              routes.set(route.path, route.fetch);
              return () => routes.delete(route.path);
            },
          },
        },
      },
    });
    try {
      const postSettings = routes.get('/api/agent-bridge/settings');
      const postFilesRead = routes.get('/api/agent-bridge/files/read');
      const oversizedPayload = JSON.stringify({ pad: 'x'.repeat(260 * 1024) });

      // Over 256 KiB returns HTTP 413 on both general management POST and /files/read
      const res413 = await postSettings(new Request('http://127.0.0.1:3080/api/agent-bridge/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3080' },
        body: oversizedPayload,
      }));
      assert.equal(res413.status, 413);

      const resHeader413 = await postSettings(new Request('http://127.0.0.1:3080/api/agent-bridge/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(300 * 1024), origin: 'http://127.0.0.1:3080' },
        body: '{}',
      }));
      assert.equal(resHeader413.status, 413);

      const resPreview413 = await postFilesRead(new Request('http://127.0.0.1:3080/api/agent-bridge/files/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3080' },
        body: oversizedPayload,
      }));
      assert.equal(resPreview413.status, 413);

      // Cross-origin & non-JSON Content-Type rejected on management POST
      const res403 = await postSettings(new Request('http://127.0.0.1:3080/api/agent-bridge/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://evil.example.test', 'sec-fetch-site': 'cross-site' },
        body: '{}',
      }));
      assert.equal(res403.status, 403);

      const res415 = await postSettings(new Request('http://127.0.0.1:3080/api/agent-bridge/settings', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', origin: 'http://127.0.0.1:3080' },
        body: '{}',
      }));
      assert.equal(res415.status, 415);
    } finally {
      await plugin.dispose();
    }
  });
}
