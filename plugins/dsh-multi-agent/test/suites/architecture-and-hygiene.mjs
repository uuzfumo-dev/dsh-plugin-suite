import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REMOTE_PYTHON_MCP_BRIDGE_SOURCE } from '../../src/subagent-bridge.js';
import { ENGINE_CAPABILITIES, getEngineCapabilities } from '../../src/drivers/capabilities.js';
import { AcpProcessClient } from '../../src/drivers/acp-client.js';
import { CodexAppServerClient } from '../../src/drivers/codex-client.js';
import { AntigravityDriver } from '../../src/drivers/antigravity.js';
import { CodexDriver } from '../../src/drivers/codex.js';
import { PLUGIN_VERSION } from '../../src/version.js';

export async function run({ test, tmpRoot, REPO_ROOT, checkRepositoryPrivacy, mountTestPlugin }) {
  await test('Repository files pass privacy checks', checkRepositoryPrivacy);

  await test('Client source keeps all Han and emoji copy in the locale module', () => {
    const modules = path.join(REPO_ROOT, 'src', 'client', 'modules');
    for (const file of fs.readdirSync(modules)) {
      if (!file.endsWith('.cjs') || file === 'i18n.cjs') continue;
      assert.doesNotMatch(fs.readFileSync(path.join(modules, file), 'utf8'),
        /[\p{Script=Han}\p{Emoji_Presentation}\p{Extended_Pictographic}]/u, file);
    }
    const bundle = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
    assert.doesNotMatch(bundle, /plugin:agent-bridge\/file-refs|dab-file-ref|diff-snapshot/);
  });

  await test('Batch 1: Client code has no hardcoded CJK or colored emoji outside the locale dictionaries', () => {
    const directory = path.join(REPO_ROOT, 'src', 'client', 'modules');
    for (const filename of fs.readdirSync(directory).filter((file) => file.endsWith('.cjs'))) {
      if (filename === 'i18n.cjs') continue;
      const source = fs.readFileSync(path.join(directory, filename), 'utf8');
      for (const [line, content] of source.split('\n').entries()) {
        assert.doesNotMatch(content, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}\uFE0F\u20E3]/u,
          filename + ':' + (line + 1));
      }
    }
  });

  await test('Batch 2: Package version drives server state, startup logs and engine handshakes', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.equal(PLUGIN_VERSION, manifest.version);
    assert.equal(new AcpProcessClient({}).clientInfo.version, manifest.version);
    assert.equal(new CodexAppServerClient({}).clientInfo.version, manifest.version);
    assert.ok(REMOTE_PYTHON_MCP_BRIDGE_SOURCE.includes(`"version": "${manifest.version}"`));
    const messages = [];
    const plugin = mountTestPlugin(path.join(tmpRoot, 'plugin-version'), {
      overrides: { logger: { info: (message) => messages.push(message), warn() {} } },
    });
    try {
      const { state } = await (await plugin.request('state')).json();
      assert.equal(state.version, manifest.version);
      assert.ok(messages.some((message) => message.includes(`v${manifest.version} mounted`)));
      // No tools registry service in this context: the plugin-tools bridge is unsupported.
      assert.deepEqual(state.capabilities, { subagents: false, schedule: false, jobs: true, pluginTools: false });
      assert.deepEqual(state.automation, { enabled: false });
    } finally {
      await plugin.cleanup();
    }
  });

  await test('Architecture guard: drivers stay decoupled from antigravity.js and subagent-bridge.js, and expose frozen capabilities', () => {
    const driversDir = path.join(REPO_ROOT, 'src', 'drivers');
    const driverFiles = fs.readdirSync(driversDir).filter((f) => f.endsWith('.js')).sort();
    const importRe = /(?:^|\n)\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

    for (const file of driverFiles) {
      const src = fs.readFileSync(path.join(driversDir, file), 'utf8');
      const specifiers = [];
      for (const m of src.matchAll(importRe)) {
        specifiers.push(m[1] || m[2]);
      }
      for (const spec of specifiers) {
        assert.doesNotMatch(
          spec,
          /(?:^|\/)subagent-bridge(?:\.js)?$/,
          `src/drivers/${file} must not import subagent-bridge.js (found ${spec})`
        );
        assert.doesNotMatch(
          spec,
          /(?:^|\/)subagent\//,
          `src/drivers/${file} must not import src/subagent/* (found ${spec})`
        );
        if (file !== 'antigravity.js') {
          assert.doesNotMatch(
            spec,
            /(?:^|\/)antigravity(?:\.js)?$/,
            `src/drivers/${file} must not import antigravity.js (found ${spec})`
          );
        }
      }
    }

    assert.ok(Object.isFrozen(ENGINE_CAPABILITIES));
    for (const key of ['antigravity', 'codex', 'dsh-remote']) {
      const cap = getEngineCapabilities(key);
      assert.ok(cap && Object.isFrozen(cap), `capability entry "${key}" must exist and be frozen`);
      assert.equal(cap.steer, false, `${key}.steer must honestly reflect DSH LlmAdapter seam`);
    }
    assert.equal(ENGINE_CAPABILITIES['dsh-remote'].localSupported, false);
    assert.equal(ENGINE_CAPABILITIES['dsh-remote'].processModel, 'one-per-session');
    assert.equal(ENGINE_CAPABILITIES['dsh-remote'].cancelMode, 'kill-and-resume');
    assert.equal(getEngineCapabilities('unknown-engine'), null);

    const agDriver = new AntigravityDriver({ store: null });
    const cxDriver = new CodexDriver({ store: null });
    assert.equal(agDriver.capabilities, ENGINE_CAPABILITIES.antigravity);
    assert.equal(cxDriver.capabilities, ENGINE_CAPABILITIES.codex);
  });
}
