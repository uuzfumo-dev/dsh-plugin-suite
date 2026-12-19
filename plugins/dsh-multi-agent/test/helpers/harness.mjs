import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply as applyPlugin } from '../../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

const exampleUsers = new Set(['user', 'alice', 'bob', 'ubuntu', 'dev', 'yourname', 'example', 'runner', 'test']);
const exampleEmailDomains = new Set(['example.com', 'example.org', 'example.net', 'users.noreply.github.com', 'localhost']);
const personalHomePath = /(?:\b[a-z]:[\\/]+users[\\/]+|\/(?:users|home)\/)([\p{L}\p{N}_.-]+(?: +[\p{L}\p{N}_.-]+(?=[\\/]))?)/giu;
const emailAddress = /[a-z0-9.!#$%&'*+\x2f=?^_`{|}~%-]+@((?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*|localhost)(?![a-z0-9-]|\.[a-z0-9])/gi;

export function findPrivacyIssue(content, privatePatterns = []) {
  if (/\b(?:tail[0-9a-f]{4,}|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?!example\b)[a-z0-9-]+)\.ts\.net\b/i.test(content)) {
    return 'private Tailscale domain';
  }
  for (const [, user] of content.matchAll(personalHomePath)) {
    if (!exampleUsers.has(user.toLowerCase())) return 'non-example home directory';
  }
  for (const [, domain] of content.matchAll(emailAddress)) {
    if (!exampleEmailDomains.has(domain.toLowerCase())) return 'non-example email domain';
  }
  const index = privatePatterns.findIndex((pattern) => pattern.test(content));
  return index === -1 ? null : `local pattern #${index + 1}`;
}

export function checkRepositoryPrivacy() {
  const privatePatterns = (process.env.DSH_BRIDGE_FORBIDDEN_PATTERNS || '')
    .split(',')
    .map((pattern) => pattern.trim())
    .filter(Boolean)
    .map((pattern, index) => {
      try {
        return new RegExp(pattern, 'i');
      } catch {
        throw new Error(`Invalid DSH_BRIDGE_FORBIDDEN_PATTERNS entry #${index + 1}`);
      }
    });
  const files = execFileSync('git', ['ls-files', '-z', '--deduplicate', '--cached', '--others', '--exclude-standard'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).split('\0').filter(Boolean);

  for (const [index, file] of files.entries()) {
    if (file.split('/').some((part) => part === '.git' || part === 'node_modules')) continue;
    const fullPath = path.join(REPO_ROOT, file);
    const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
    if (!stat) continue; // A tracked file may have been removed from the working tree.
    const pathIssue = findPrivacyIssue(file, privatePatterns);
    if (pathIssue) {
      throw new Error(`Repository privacy check failed (${pathIssue}) in the path of entry #${index + 1}`);
    }
    if (/\.(?:png|jpe?g|webp|gif|ico)$/i.test(file)) continue;
    const content = stat.isSymbolicLink() ? fs.readlinkSync(fullPath) : fs.readFileSync(fullPath, 'utf8');
    const contentIssue = findPrivacyIssue(content, privatePatterns);
    if (contentIssue) throw new Error(`Repository privacy check failed (${contentIssue}) in ${file}`);
  }
}

export function mountTestPlugin(dataDir, { mount = applyPlugin, config, overrides = {} } = {}) {
  const routes = new Map();
  const disposers = new Map();
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    llm: { registerAdapter: () => () => {} },
    agents: new Map(),
    agentPresets: { list: () => [] },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route.fetch);
          return () => routes.delete(route.path);
        },
      },
    },
    get(key) { return this[key]; },
    inject(deps, callback) { if (deps.every((key) => this[key])) callback(this); },
    effect(callback, label) {
      const dispose = callback();
      if (typeof dispose === 'function') disposers.set(label, dispose);
    },
    on() {},
    emit() {},
    ...overrides,
  };
  mount(ctx, { dataDir, ...config });
  return {
    request(endpoint, body) {
      const apiPath = `/api/agent-bridge/${endpoint}`;
      const url = `http://127.0.0.1:3080${apiPath}`;
      return routes.get(apiPath)(new Request(url, body === undefined ? {} : {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3080', 'x-dsh-bridge-restart': '1' },
        body: JSON.stringify(body),
      }));
    },
    dispose: () => disposers.get('dsh-agent-bridge: lifecycle')(),
    async cleanup() {
      await Promise.allSettled([...disposers.values()].map((dispose) => Promise.resolve().then(dispose)));
    },
  };
}

export function bridgeRpc(bridge, body, token = bridge.token, signal) {
  return fetch(`${bridge.getLocalUrl()}/rpc`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

export function createSmokeHarness() {
  const tmpRoot = fs.mkdtempSync(path.join(process.env.DSH_BRIDGE_SMOKE_TMP || os.tmpdir(), 'dsh-agent-bridge-test-'));
  let passed = 0;
  const failures = [];

  // A failing test is recorded and the run continues, so one run shows every broken test.
  async function test(name, fn) {
    try {
      await fn();
    } catch (err) {
      failures.push(name);
      console.log(`  FAIL  ${name}`);
      console.log(`${String(err?.stack || err).trimEnd()}`.split('\n').map((line) => `        ${line}`).join('\n'));
      return;
    }
    passed++;
    console.log(`  PASS  ${name}`);
  }

  return {
    REPO_ROOT,
    tmpRoot,
    test,
    checkRepositoryPrivacy,
    mountTestPlugin,
    bridgeRpc,
    getPassed: () => passed,
    getFailed: () => failures,
    cleanup() {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
}
