import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { mock } from 'node:test';
import { BridgeStore } from '../../src/store.js';
import { HostRunner } from '../../src/host-runner.js';
import { MCP_TOOLS } from '../../src/mcp-tools.js';
import { NativeAutomationBridge } from '../../src/native-automation-bridge.js';
import { prepareMainChatAttachments } from '../../src/attachments-bridge.js';
import { AuthManager } from '../../src/auth-manager.js';
import { MountManager } from '../../src/mount-manager.js';
import { CommandsBridge } from '../../src/commands-bridge.js';
import { SubagentBridge } from '../../src/subagent-bridge.js';
import {
  isAutoApprovePermission,
  isFailClosedNoPrompt,
  mapToAcpMode,
  mapToCodexPolicy,
  readSessionPermissions,
  resolveAcpModeForAgent,
} from '../../src/permission-bridge.js';
import { buildAcpToolEvent, buildCodexToolEvent, createTurnToolTracker } from '../../src/tool-trajectory.js';
import { DEFAULT_ANTIGRAVITY_MODELS } from '../../src/drivers/acp-client.js';
import { DEFAULT_CODEX_MODELS } from '../../src/drivers/codex-client.js';
import {
  AntigravityDriver,
  buildGroupedCatalog,
  extractAcpAskQuestions,
  mapAcpQuestionsToDsh,
  formatDshAnswersForAcp,
  formatQuestionsAsMarkdownFallback,
} from '../../src/drivers/antigravity.js';
import { CodexDriver } from '../../src/drivers/codex.js';
import { apply as applyPlugin } from '../../src/index.js';

export async function run({ test, tmpRoot, REPO_ROOT, mountTestPlugin }) {
  await test('PermissionBridge maps all DSH presets and Plan Mode accurately', () => {
    assert.equal(mapToAcpMode({ planActive: true, preset: 'danger-full-access' }), 'plan');
    assert.equal(mapToAcpMode({ planActive: false, preset: 'read-only' }), 'plan');
    assert.equal(mapToAcpMode({ planActive: false, sandbox: 'read-only' }), 'plan');
    assert.equal(mapToAcpMode({ planActive: false, preset: 'workspace-write' }), 'accept-edits');
    assert.equal(mapToAcpMode({ planActive: false, preset: 'danger-full-access' }), 'auto');
    assert.equal(mapToAcpMode({ planActive: false, preset: 'auto' }), 'auto');
    assert.equal(mapToAcpMode({}), 'accept-edits');

    assert.deepEqual(mapToCodexPolicy({ planActive: true }), { sandbox: 'read-only', approvalPolicy: 'on-request' });
    assert.deepEqual(mapToCodexPolicy({ preset: 'danger-full-access' }), { sandbox: 'danger-full-access', approvalPolicy: 'never' });

    const mockCtx = {
      planMode: { selectedActive: (s) => s._plan },
      permissionPresets: {
        current: (s) => s._preset,
        permissionState: (s) => ({
          preset: s._preset,
          sandbox: s._sandbox,
          approval: s._approval ?? (s._preset === 'danger-full-access' ? 'never' : 'ask'),
        }),
      },
      get(k) { return this[k]; },
    };

    assert.equal(resolveAcpModeForAgent(mockCtx, { session: { _plan: false, _preset: 'workspace-write', _sandbox: 'workspace-write' } }).mode, 'accept-edits');
    assert.equal(resolveAcpModeForAgent(mockCtx, { session: { _plan: true, _preset: 'workspace-write', _sandbox: 'workspace-write' } }).mode, 'plan');
    assert.equal(resolveAcpModeForAgent(mockCtx, { session: { _plan: false, _preset: 'danger-full-access', _sandbox: 'danger-full-access' } }).mode, 'auto');
    assert.equal(resolveAcpModeForAgent(mockCtx, { session: { _plan: false, _preset: 'danger-full-access', _sandbox: 'danger-full-access', _approval: 'ask' } }).mode, 'accept-edits');
    assert.deepEqual(readSessionPermissions(null, null), { planActive: false, preset: null, sandbox: null, approval: null });

    // Real Cordis Context throws when reading uninjected service getters directly
    // (e.g. `ctx.planMode` after `ctx.get('planMode')` returns undefined); optional
    // lookups must stay on `ctx.get(...)` and never trip fail-closed Plan Mode.
    const strictCordisCtx = {
      get(name) {
        if (name === 'permissionPresets') {
          return {
            current: () => 'danger-full-access',
            permissionState: () => ({ preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never' }),
          };
        }
        return undefined;
      },
      get planMode() {
        throw new Error('cannot get property "planMode" without inject');
      },
      get permissionPresets() {
        throw new Error('cannot get property "permissionPresets" without inject');
      },
    };
    const cordisPerm = resolveAcpModeForAgent(strictCordisCtx, { session: { log: [] } });
    assert.equal(cordisPerm.planActive, false);
    assert.equal(cordisPerm.preset, 'danger-full-access');
    assert.equal(cordisPerm.mode, 'auto');
  });

  await test('Host plugin apply() registers the adapter and API routes and syncs blank sessions', async () => {
    const dataDir = path.join(tmpRoot, 'host-plugin-test');
    const registeredRoutes = new Map();
    const eventListeners = new Map();
    let registeredAdapter = null;
    let registeredProviders = null;

    const registeredCmds = new Map();
    const origFollowup = () => {};
    const fakeAgent = {
      id: 'sess-blank',
      session: { id: 'sess-blank', header: { cwd: tmpRoot } },
      _model: { provider: 'deepseek', model: 'deepseek-chat' },
      followup: origFollowup,
      model: {
        current() { return fakeAgent._model; },
        select(sel) { fakeAgent._model = sel; },
      },
      ctx: {
        commands: {
          find(_agent, name) { return name === 'plan' ? { name: 'plan' } : undefined; },
          register(def) {
            registeredCmds.set(def.name, def);
            return () => registeredCmds.delete(def.name);
          },
        },
      },
    };
    let activePreset = 'standard';

    const mockCtx = {
      logger: { info() {}, warn() {}, error() {} },
      llm: {
        registerAdapter(providers, adapter) {
          registeredProviders = providers;
          registeredAdapter = adapter;
          return () => {};
        },
        async listModels() {
          return [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }];
        },
      },
      agents: {
        get(id) { return id === fakeAgent.id ? fakeAgent : undefined; },
        turnBoundaryOf() { return { openTurnStartSeq: null, lastTurn: 0 }; },
      },
      agentPresets: {
        presetForSession() { return activePreset; },
        list() { return [{ id: 'standard' }, { id: 'chat' }]; },
        async select(_agent, presetId) { activePreset = presetId; },
      },
      connection: {
        fetch: {
          register(route) {
            registeredRoutes.set(route.path, route);
            return () => registeredRoutes.delete(route.path);
          },
        },
      },
      get(key) { return this[key]; },
      inject(deps, cb) {
        if (deps.every((d) => this[d])) cb(this);
      },
      effect(fn) { fn(); return () => {}; },
      on(ev, fn) {
        if (!eventListeners.has(ev)) eventListeners.set(ev, []);
        eventListeners.get(ev).push(fn);
      },
      emit() {},
    };

    applyPlugin(mockCtx, { dataDir });

    assert.deepEqual(registeredProviders, ['antigravity', 'codex']);
    assert.ok(registeredAdapter);
    assert.equal(registeredRoutes.size, 27);
    assert.ok(registeredRoutes.has('/api/agent-bridge/files/read'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/hosts/quota'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/state'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/runtime/reclaim'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/runtime/restart'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/ssh/hosts'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/hosts/list-dirs'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/hosts/mkdir'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/hosts/migrate-remote-auth'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/auth/start'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/auth/submit'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/auth/logout'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/mounts/add'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/mounts/reattach'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/mounts/remove'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/events'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/btw/events'));
    // Legacy self-built BTW sidebar APIs are retired in v1.5
    assert.equal(registeredRoutes.has('/api/agent-bridge/btw/state'), false);
    assert.equal(registeredRoutes.has('/api/agent-bridge/btw/config'), false);
    assert.equal(registeredRoutes.has('/api/agent-bridge/btw/ask'), false);
    assert.equal(registeredRoutes.has('/api/agent-bridge/btw/stop'), false);
    assert.equal(registeredRoutes.has('/api/agent-bridge/btw/clear'), false);
    assert.ok(registeredRoutes.has('/api/agent-bridge/btw-node/info'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/btw-node/extract'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/btw-node/send-back'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/btw-node/spawn'));
    assert.ok(registeredRoutes.has('/api/agent-bridge/btw-node/promote-link'));

    // Verify lightweight SSE event stream on /events and compatibility alias /btw/events
    for (const ssePath of ['/api/agent-bridge/events', '/api/agent-bridge/btw/events']) {
      const sseAc = new AbortController();
      const sseRes = await registeredRoutes.get(ssePath).fetch(
        new Request(`http://dsh.internal${ssePath}?sessionId=sess-blank`, { signal: sseAc.signal })
      );
      assert.equal(sseRes.status, 200);
      assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
      const sseReader = sseRes.body.getReader();
      const firstChunk = await sseReader.read();
      assert.equal(firstChunk.done, false);
      assert.match(new TextDecoder().decode(firstChunk.value), /: connected/);
      sseAc.abort();
      await sseReader.cancel().catch(() => {});
    }

    // Test GET /api/agent-bridge/state
    const stateRes = await registeredRoutes.get('/api/agent-bridge/state').fetch(new Request('http://dsh.internal/api/agent-bridge/state'));
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.ok, true);
    assert.equal(stateJson.state.engines.antigravity.models.length, buildGroupedCatalog(DEFAULT_ANTIGRAVITY_MODELS).length);
    assert.equal(stateJson.state.engines.codex.implemented, true);
    assert.equal(stateJson.state.engines.codex.models.length, DEFAULT_CODEX_MODELS.length);
    assert.equal(stateJson.state.hosts[0].id, 'local');
    assert.deepEqual(stateJson.state.ui, { showSidebarEntry: false });
    const postSettings = registeredRoutes.get('/api/agent-bridge/settings').fetch;
    for (const showSidebarEntry of [true, false]) {
      const response = await postSettings(new Request('http://dsh.internal/api/agent-bridge/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ui: { showSidebarEntry } }),
      }));
      assert.equal(response.status, 200);
      assert.equal((await response.json()).state.ui.showSidebarEntry, showSidebarEntry);
      assert.equal(new BridgeStore({ dataDir }).getConfig().ui.showSidebarEntry, showSidebarEntry);
    }

    // Creating an ordinary Standard-mode session leaves followup unwrapped (lazy /btw guard)
    // and registers ZERO extra commands when subagents are not supported/enabled
    for (const fn of eventListeners.get('agent/created') || []) fn({ agent: fakeAgent });
    assert.equal(fakeAgent.followup, origFollowup, 'ordinary sessions must not wrap agent.followup eagerly');
    assert.equal(registeredCmds.size, 0);
    assert.equal(fakeAgent._model.provider, 'deepseek');

    // Selecting antigravity model inside standard mode keeps standard preset and binds AG commands dynamically
    fakeAgent._model = { provider: 'antigravity', model: 'gemini-4-neon', reasoningEffort: 'high' };
    for (const fn of eventListeners.get('session/event') || []) {
      fn(fakeAgent.session, { type: 'model/selection', data: { provider: 'antigravity', model: 'gemini-4-neon' } });
    }
    assert.equal(activePreset, 'standard');
    assert.ok(registeredCmds.has('compact'));
    assert.ok(registeredCmds.has('boost'));
    assert.equal(registeredCmds.has('plan'), false);

    // Switching to Codex drops Antigravity commands while keeping Codex /compact
    fakeAgent._model = { provider: 'codex', model: 'gpt-6.2-sol', reasoningEffort: 'low' };
    for (const fn of eventListeners.get('session/event') || []) {
      fn(fakeAgent.session, { type: 'model/selection', data: { provider: 'codex', model: 'gpt-6.2-sol' } });
    }
    assert.ok(registeredCmds.has('compact'));
    assert.equal(registeredCmds.has('boost'), false);

    // Switching back to DeepSeek removes all external commands cleanly
    fakeAgent._model = { provider: 'deepseek', model: 'deepseek-chat' };
    for (const fn of eventListeners.get('session/event') || []) {
      fn(fakeAgent.session, { type: 'model/selection', data: { provider: 'deepseek', model: 'deepseek-chat' } });
    }
    assert.equal(registeredCmds.size, 0);

    // External model inside standard preset is NOT blocked by preset guard (proceeds to auth check)
    const prepared = await registeredAdapter.prepareCall('antigravity', 'gemini-4-neon');
    assert.equal(prepared.model.reasoning.efforts.length, 4);
    const chunks = [];
    for await (const c of prepared.stream({
      sessionId: 'sess-blank',
      model: 'gemini-4-neon',
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: 'hello' }],
    })) {
      chunks.push(c);
    }
    assert.equal(chunks[chunks.length - 1].reason.kind, 'error');
    assert.equal(chunks[chunks.length - 1].reason.failure.code, 'INVALID_REQUEST');
    assert.match(chunks[chunks.length - 1].reason.failure.message, /not signed in/i);

    const preparedCodex = await registeredAdapter.prepareCall('codex', 'gpt-6.2-sol');
    const codexChunks = [];
    for await (const c of preparedCodex.stream({
      sessionId: 'sess-blank',
      model: 'gpt-6.2-sol',
      reasoningEffort: 'low',
      messages: [{ role: 'user', content: 'hello' }],
    })) {
      codexChunks.push(c);
    }
    assert.equal(codexChunks[codexChunks.length - 1].reason.kind, 'error');
    assert.equal(codexChunks[codexChunks.length - 1].reason.failure.code, 'INVALID_REQUEST');
    assert.match(codexChunks[codexChunks.length - 1].reason.failure.message, /not signed in/i);
  });

  await test('CommandsBridge registers per-agent scoped /btw, /compact, Antigravity commands, and dynamic updates', async () => {
    const dataDir = path.join(tmpRoot, 'cmd-bridge-test');
    const store = new BridgeStore({ dataDir });
    const registered = new Map();
    const steered = [];
    const openedSubagents = [];
    let btwSpawnCalls = 0;
    let compactCalls = 0;
    let codexCompactCalls = 0;

    const fakeAgDriver = {
      providerId: 'antigravity',
      isEnabled: () => true,
      async runCompact({ instructions }) {
        compactCalls++;
        return { text: `COMPACTED: ${instructions || 'default'}` };
      },
    };
    const fakeCodexDriver = {
      providerId: 'codex',
      isEnabled: () => true,
      async runCompact({ instructions }) {
        codexCompactCalls++;
        return { text: `CODEX_COMPACTED: ${instructions || 'default'}` };
      },
    };

    let canBtw = true;
    const fakeSubagentBridge = {
      canSpawnNativeBtw: () => canBtw,
      async spawnBtwNode(parentSid, opts) {
        btwSpawnCalls++;
        return {
          parentSessionId: parentSid,
          childId: `btw-child-${btwSpawnCalls}`,
          label: `[BTW] ${opts.question}`,
          target: opts.target || 'antigravity',
          model: 'gemini-4-neon',
          mode: 'continuable',
        };
      },
    };

    let activeModel = { provider: 'deepseek-account', model: 'deepseek-chat' };
    const fakeAgent = {
      id: 'sess-cmd',
      session: { id: 'sess-cmd' },
      model: { current: () => activeModel },
      steer(msg) { steered.push(msg); },
      ctx: {
        inject(deps, cb) {
          if (deps.includes('commands')) {
            const effects = [];
            cb({
              commands: {
                find(_agent, name) { return name === 'plan' ? { name: 'plan' } : undefined; },
                register(def) {
                  registered.set(def.name, def);
                  return () => registered.delete(def.name);
                },
              },
              effect(fn) {
                const cleanup = fn();
                if (typeof cleanup === 'function') effects.push(cleanup);
              },
            });
            return () => {
              for (const fn of effects) fn();
            };
          }
        },
      },
    };

    const bridge = new CommandsBridge({
      ctx: {},
      store,
      drivers: [fakeAgDriver, fakeCodexDriver],
      subagentBridge: fakeSubagentBridge,
      onOpenSubagent: (ev) => openedSubagents.push(ev),
    });

    // 1. Native model with cross-engine subagents OFF -> ZERO commands registered
    canBtw = false;
    bridge.syncAgent(fakeAgent);
    assert.equal(registered.size, 0);

    // 2. Native model with subagents ON -> binds only /btw and /btw-back (never /compact, /goal, or ACP commands)
    canBtw = true;
    bridge.syncAgent(fakeAgent);
    assert.deepEqual([...registered.keys()].sort(), ['btw', 'btw-back']);

    // 3. Codex model -> binds /compact (+ /btw) without Antigravity command clutter, preserving native /plan
    activeModel = { provider: 'codex', model: 'gpt-6.2-sol' };
    bridge.syncAgent(fakeAgent);
    assert.deepEqual([...registered.keys()].sort(), ['btw', 'btw-back', 'compact']);
    const cxComp = await registered.get('compact').handler({ agent: fakeAgent, rawInput: 'short' });
    assert.equal(cxComp.text, 'CODEX_COMPACTED: short');
    assert.equal(codexCompactCalls, 1);

    // 4. Antigravity model -> binds /btw, /compact, /goal, /grill-me, /learn, /boost, etc.
    activeModel = { provider: 'antigravity', model: 'gemini-4-neon' };
    bridge.syncAgent(fakeAgent);
    assert.ok(registered.has('btw'));
    assert.ok(registered.has('compact'));
    assert.ok(registered.has('goal'));
    assert.ok(registered.has('grill-me'));
    assert.ok(registered.has('learn'));
    assert.ok(registered.has('boost'));
    assert.equal(registered.has('plan'), false); // preserves DSH native /plan

    // Test /btw empty error + native [BTW] node spawn + onOpenSubagent callback
    const btwEmpty = await registered.get('btw').handler({ agent: fakeAgent, rawInput: '   ' });
    assert.equal(btwEmpty.kind, 'error');
    const btwOk = await registered.get('btw').handler({ agent: fakeAgent, rawInput: 'what is x?' });
    assert.equal(btwOk.kind, 'success');
    assert.match(btwOk.text, /Opened side conversation/i);
    assert.equal(btwSpawnCalls, 1);
    assert.equal(openedSubagents.length, 1);
    assert.equal(openedSubagents[0].childId, 'btw-child-1');

    // Test /compact routes to Antigravity (not Codex)
    const compOk = await registered.get('compact').handler({ agent: fakeAgent, rawInput: 'keep formulas' });
    assert.equal(compOk.kind, 'success');
    assert.equal(compOk.text, 'COMPACTED: keep formulas');
    assert.equal(compactCalls, 1);

    // Test turn-based command (/grill-me) steers user message directly
    const gmRes = registered.get('grill-me').handler({ agent: fakeAgent, rawInput: 'design auth', attachments: [] });
    assert.equal(gmRes.kind, 'success');
    assert.equal(steered.length, 1);
    assert.equal(steered[0].content[0].text, '/grill-me design auth');

    // Test dynamic available_commands_update adds new custom skill command on Antigravity
    bridge.updateAdvertisedCommands([
      { name: 'custom-physics-skill', description: 'Run physics workflow' },
      { name: 'plan', description: 'Should stay reserved' },
    ]);
    assert.ok(registered.has('custom-physics-skill'));
    assert.equal(registered.has('plan'), false);

    // 5. Switching back to native model drops all external commands and keeps only /btw and /btw-back
    activeModel = { provider: 'deepseek-account', model: 'deepseek-chat' };
    bridge.syncAgent(fakeAgent);
    assert.deepEqual([...registered.keys()].sort(), ['btw', 'btw-back']);

    // Dynamic available_commands_update must NOT promote a native-model agent to Antigravity commands
    bridge.updateAdvertisedCommands([
      { name: 'another-acp-skill', description: 'Should not appear on native model' },
    ]);
    assert.deepEqual([...registered.keys()].sort(), ['btw', 'btw-back']);

    // BTW child sessions do not receive /btw
    fakeSubagentBridge.isBtwChild = (id) => id === 'sess-cmd';
    bridge.syncAgent(fakeAgent);
    assert.equal(registered.size, 0);
    bridge.dispose();
  });

  await test('Native DSH userQuestions.ask bridge for Antigravity ask_question & Codex requestUserInput', async () => {
    // 1. Pure schema mapping & formatting helpers (strict DSH questionSchema compatibility)
    const rawFromJson = extractAcpAskQuestions({
      name: 'ask_question',
      rawInput: {
        questions: JSON.stringify([
          {
            id: 'dup',
            question: '选择目标范围',
            options: ['(Recommended) 方案 A', '方案 B'],
            is_multi_select: false,
          },
          {
            id: 'dup',
            question: '需要额外开启哪些项？',
            options: [{ label: '日志', description: '输出详细日志' }, { label: '备份' }],
            is_multi_select: true,
          },
        ]),
      },
    });
    assert.equal(rawFromJson.length, 2);
    const mapped = mapAcpQuestionsToDsh(rawFromJson);
    assert.equal(mapped.length, 2);
    assert.equal(mapped[0].id, 'dup');
    assert.equal(mapped[1].id, 'dup-2'); // duplicate ID deduped
    assert.equal('multiSelect' in mapped[0], false);
    assert.equal(mapped[1].multiSelect, true);
    assert.deepEqual(mapped[0].options, [{ label: '(Recommended) 方案 A' }, { label: '方案 B' }]);
    assert.deepEqual(mapped[1].options, [{ label: '日志', description: '输出详细日志' }, { label: '备份' }]);

    const formattedMulti = formatDshAnswersForAcp(mapped, {
      answers: [
        { id: 'dup', selected: ['(Recommended) 方案 A'] },
        { id: 'dup-2', selected: ['日志', '备份'], custom: '保留7天' },
      ],
    });
    assert.match(formattedMulti, /Q1.*\(Recommended\) 方案 A/);
    assert.match(formattedMulti, /Q2.*日志；备份；保留7天/);

    const formattedSingle = formatDshAnswersForAcp([mapped[0]], {
      answers: [{ id: 'dup', selected: ['方案 B'] }],
    });
    assert.equal(formattedSingle, '方案 B');

    // Tool trajectory classifies ask_question cleanly with question text instead of "Run ask_question"
    const askToolEv = buildAcpToolEvent({
      toolCallId: 'call-ask-1',
      name: 'ask_question',
      status: 'running',
      rawInput: { questions: rawFromJson },
    });
    assert.equal(askToolEv.label, '向用户提问');
    assert.match(askToolEv.target, /选择目标范围 \(\+1\)/);

    // 2. End-to-end AntigravityDriver.stream() paused-turn ask_question -> native DSH userQuestions.ask -> resume prompt
    const dataDir = path.join(tmpRoot, 'ask-question-bridge');
    const store = new BridgeStore({ dataDir });
    const fakeAuth = { isAuthorizedForRun: () => true };
    const fakeMount = {
      resolveRouteForCwd: () => ({ ok: true, isRemote: false, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' }),
    };

    const askCalls = [];
    const promptHistory = [];
    const fakeAgent = {
      id: 'sess-ask-1',
      session: { id: 'sess-ask-1', header: { cwd: tmpRoot, origin: 'user' } },
    };
    const subAgent = {
      id: 'sess-ask-sub',
      session: { id: 'sess-ask-sub', header: { cwd: tmpRoot, origin: 'subagent' } },
    };

    const driver = new AntigravityDriver({
      ctx: {
        agents: { get: (id) => (id === 'sess-ask-1' ? fakeAgent : (id === 'sess-ask-sub' ? subAgent : undefined)) },
        agentPresets: { presetForSession: () => 'external-agent' },
        userQuestions: {
          async ask(req) {
            askCalls.push(req);
            return {
              answers: [
                { id: req.questions[0].id, selected: ['(Recommended) 方案 A'] },
                { id: req.questions[1].id, selected: ['日志'], custom: '优先速度' },
              ],
            };
          },
        },
        get(k) { return this[k]; },
      },
      store,
      hostRunner: {},
      authManager: fakeAuth,
      mountManager: fakeMount,
    });

    let listener = null;
    const fakeClient = {
      isAlive: () => true,
      async ensureStarted() {},
      async newSession() { return { sessionId: 'acp-ask-1' }; },
      async setModel() {},
      async setMode() { return { ok: true, appliedMode: 'default' }; },
      setUpdateListener(_sid, fn) { listener = fn; },
      async prompt(_sid, blocks) {
        const txt = blocks[0]?.text || '';
        promptHistory.push(txt);
        if (promptHistory.length === 1) {
          // Round 1: agy acp emits uncompleted ask_question tool_call and ends prompt turn
          listener?.({ sessionUpdate: 'usage_update', used: 100, size: 1048576 });
          listener?.({
            sessionUpdate: 'tool_call',
            toolCallId: 'call-ask-live',
            name: 'ask_question',
            status: 'in_progress',
            rawInput: { questions: rawFromJson },
          });
          return {
            stopReason: 'end_turn',
            usage: { inputTokens: 100, cachedReadTokens: 70, cachedWriteTokens: 30, outputTokens: 20, thoughtTokens: 5, totalTokens: 120 },
          };
        }
        // Round 2: agy acp receives the user's native popup answers, marks ask_question completed, and replies
        listener?.({ sessionUpdate: 'usage_update', used: 210, size: 1048576 });
        listener?.({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-ask-live',
          name: 'ask_question',
          status: 'completed',
        });
        listener?.({
          sessionUpdate: 'agent_message_chunk',
          content: { text: '已按你的选择执行方案 A。' },
        });
        return {
          stopReason: 'end_turn',
          usage: { inputTokens: 150, cachedReadTokens: 100, cachedWriteTokens: 25, outputTokens: 30, thoughtTokens: 7, totalTokens: 180 },
        };
      },
    };
    driver.clients.set('local', fakeClient);

    const chunks = [];
    for await (const c of driver.stream({
      sessionId: 'sess-ask-1',
      model: 'gemini-4-neon',
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: '帮我规划重构' }],
    })) {
      chunks.push(c);
    }
    assert.equal(askCalls.length, 1);
    assert.equal(askCalls[0].agent, fakeAgent);
    assert.equal(askCalls[0].questions.length, 2);
    assert.equal(promptHistory.length, 2);
    assert.match(promptHistory[1], /\(Recommended\) 方案 A/);
    assert.match(promptHistory[1], /优先速度/);
    assert.equal(chunks.some((c) => c.type === 'text-delta' && c.text.includes('已按你的选择执行方案 A')), true);
    const usages = chunks.filter((c) => c.type === 'usage').map((c) => c.usage);
    assert.deepEqual(usages, [{
      inputTokens: 21, cacheReadTokens: 143, cacheWriteTokens: 46, outputTokens: 50, reasoningTokens: 12, totalTokens: 260,
    }]);
    const { inputTokens, cacheReadTokens, cacheWriteTokens } = usages[0];
    assert.equal(inputTokens + cacheReadTokens + cacheWriteTokens, 210);

    // 3. Subagent fallback: never calls userQuestions.ask on origin==='subagent'; renders readable Markdown instead
    promptHistory.length = 0;
    askCalls.length = 0;
    const subChunks = [];
    for await (const c of driver.stream({
      sessionId: 'sess-ask-sub',
      model: 'gemini-4-neon',
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: '子代理提问测试' }],
    })) {
      subChunks.push(c);
    }
    assert.equal(askCalls.length, 0);
    assert.equal(promptHistory.length, 1);
    const subText = subChunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
    assert.match(subText, /选择目标范围/);
    assert.match(subText, /方案 A/);
    assert.equal(formatQuestionsAsMarkdownFallback([mapped[0]]).includes('1. (Recommended) 方案 A'), true);

    // 4. Codex item/tool/requestUserInput strictly obeys DSH schema (supports multiSelect & free-text without fake options)
    const cxAskCalls = [];
    const cxDriver = new CodexDriver({
      ctx: {
        agents: { get: (id) => (id === 'sess-cx-q' ? fakeAgent : (id === 'sess-cx-sub' ? subAgent : undefined)) },
        userQuestions: {
          async ask(req) {
            cxAskCalls.push(req);
            return {
              answers: [
                { id: 'q1', selected: ['opt1'] },
                { id: 'q2', selected: [], custom: 'free text' },
              ],
            };
          },
        },
        get(k) { return this[k]; },
      },
      store,
      hostRunner: {},
      authManager: fakeAuth,
      mountManager: fakeMount,
    });
    cxDriver.activeTurns.set('t-cx-q', { dshSessionId: 'sess-cx-q', hostLabel: 'Local' });
    const cxRes = await cxDriver._handleServerRequest('Local', 'item/tool/requestUserInput', {
      threadId: 't-cx-q',
      questions: [
        { id: 'q1', question: 'Pick one', options: [{ label: 'opt1', description: '' }], multi_select: true },
        { id: 'q2', question: 'Any note?' },
      ],
    });
    assert.equal(cxAskCalls.length, 1);
    assert.equal(cxAskCalls[0].questions[0].multiSelect, true);
    assert.equal('description' in cxAskCalls[0].questions[0].options[0], false);
    assert.equal('options' in cxAskCalls[0].questions[1], false); // free-text question omits options
    assert.deepEqual(cxRes.answers, {
      q1: { answers: ['opt1'] },
      q2: { answers: ['free text'] },
    });

    // Subagent Codex session skips userQuestions.ask safely
    cxDriver.activeTurns.set('t-cx-sub', { dshSessionId: 'sess-cx-sub', hostLabel: 'Local' });
    const cxSubRes = await cxDriver._handleServerRequest('Local', 'item/tool/requestUserInput', {
      threadId: 't-cx-sub',
      questions: [{ id: 'q1', question: 'ignored' }],
    });
    assert.deepEqual(cxSubRes, { answers: {} });
    assert.equal(cxAskCalls.length, 1);
  });

  await test('Batch 2: Cordis unload closes all SSE streams and settles independent services after a cleanup failure', async () => {
    let subagents;
    let auth;
    const calls = new Set();
    const heartbeats = new Set();
    let releaseCancel;
    const cancelGate = new Promise((resolve) => { releaseCancel = resolve; });
    const getCapabilities = SubagentBridge.prototype.getCapabilities;
    const getAuthStatus = AuthManager.prototype.getAuthStatus;
    const disposeCommands = CommandsBridge.prototype.dispose;
    const set = globalThis.setInterval;
    const clear = globalThis.clearInterval;
    const mocks = [
      mock.method(SubagentBridge.prototype, 'getCapabilities', function () {
        subagents = this;
        return getCapabilities.call(this);
      }),
      mock.method(AuthManager.prototype, 'getAuthStatus', function (...args) {
        auth = this;
        return getAuthStatus.apply(this, args);
      }),
      mock.method(CommandsBridge.prototype, 'dispose', function () {
        calls.add('commands');
        return disposeCommands.call(this);
      }),
      mock.method(AntigravityDriver.prototype, 'disposeAll', () => {
        calls.add('antigravity');
        throw new Error('simulated ACP cleanup failure');
      }),
      mock.method(CodexDriver.prototype, 'disposeAll', () => { calls.add('codex'); }),
      mock.method(globalThis, 'setInterval', (fn, ms, ...args) => {
        const timer = set(fn, ms, ...args);
        if (ms === 20000) heartbeats.add(timer);
        return timer;
      }),
      mock.method(globalThis, 'clearInterval', (timer) => {
        heartbeats.delete(timer);
        return clear(timer);
      }),
    ];
    const plugin = mountTestPlugin(path.join(tmpRoot, 'dispose-plugin'), {
      overrides: { llm: { registerAdapter: () => () => { throw new Error('adapter cleanup failure'); } } },
    });
    const readers = [];
    try {
      await plugin.request('state');
      await subagents.ensureListening();
      const server = subagents.server;
      const runtimeFile = subagents.store.getBridgeRuntimeFile();
      assert.equal(fs.existsSync(runtimeFile), true);
      auth.flows.set('mock-flow', {
        loginId: 'mock-login',
        codexClient: {
          async cancelLogin(id) { assert.equal(id, 'mock-login'); calls.add('cancel'); await cancelGate; },
          async dispose() { calls.add('auth-child'); },
        },
      });
      for (let i = 0; i < 2; i++) {
        const reader = (await plugin.request('events')).body.getReader();
        readers.push(reader);
        assert.match(new TextDecoder().decode((await reader.read()).value), /connected/);
      }
      assert.equal(heartbeats.size, 2);
      let settled = false;
      const disposing = plugin.dispose().then(() => { settled = true; });
      for (const reader of readers) assert.equal((await reader.read()).done, true);
      assert.equal(heartbeats.size, 0);
      assert.equal(settled, false);
      assert.ok(calls.has('cancel'));
      releaseCancel();
      await disposing;
      assert.deepEqual(calls, new Set(['commands', 'antigravity', 'codex', 'cancel', 'auth-child']));
      assert.equal(auth.flows.size, 0);
      assert.equal(server.listening, false);
      assert.equal(fs.existsSync(runtimeFile), false);
      assert.equal((await plugin.request('events')).status, 503);
    } finally {
      releaseCancel();
      for (const reader of readers) await reader.cancel();
      await plugin.cleanup();
      for (const method of mocks) method.mock.restore();
    }
  });

  await test('v2.0.1: Real Cordis ctx.get, custom permission presets, isolated agent.ctx planMode, and error safety', async () => {
      // 1. Throwing getters on Cordis ctx + unknown preset resolve error must NEVER fabricate Plan Mode
      const warnings = [];
      const strictCtx = {
        logger: () => ({ warn: (m) => warnings.push(m) }),
        get(name) {
          if (name === 'permissionPresets') {
            return {
              current: () => 'permissive-full',
              permissionState: () => ({ preset: 'permissive-full', sandbox: 'danger-full-access', approval: 'never' }),
              resolve: () => { throw new Error('unknown preset'); },
            };
          }
          return undefined;
        },
        get planMode() { throw new Error('cannot get property "planMode" without inject'); },
        get permissionPresets() { throw new Error('cannot get property "permissionPresets" without inject'); },
      };
      const customFull = resolveAcpModeForAgent(strictCtx, { session: { log: [] } });
      assert.equal(customFull.planActive, false);
      assert.equal(customFull.preset, 'permissive-full');
      assert.equal(customFull.mode, 'auto');
      assert.deepEqual(mapToCodexPolicy(customFull), { sandbox: 'danger-full-access', approvalPolicy: 'never' });

      // 2. When permissionPresets.resolve throws and sandbox/approval are missing, fail safe to accept-edits (NOT plan)
      const brokenResolveCtx = {
        logger: () => ({ warn: (m) => warnings.push(m) }),
        get(name) {
          if (name === 'permissionPresets') {
            return {
              current: () => 'custom-alias',
              resolve: () => { throw new Error('unknown preset'); },
            };
          }
          return undefined;
        },
      };
      const fallbackSafe = resolveAcpModeForAgent(brokenResolveCtx, { session: { log: [] } });
      assert.equal(fallbackSafe.planActive, false);
      assert.equal(fallbackSafe.sandbox, 'workspace-write');
      assert.equal(fallbackSafe.approval, 'ask');
      assert.equal(fallbackSafe.mode, 'accept-edits');
      assert.ok(warnings.some((w) => /resolve\(custom-alias\) failed/.test(w)));

      // 3. Isolated `planMode` mounted on `agent.ctx` is respected
      const isolatedAgent = {
        session: { log: [] },
        ctx: {
          get(name) {
            if (name === 'planMode') return { selectedActive: () => true };
            return undefined;
          },
        },
      };
      const isolatedPlan = resolveAcpModeForAgent(strictCtx, isolatedAgent);
      assert.equal(isolatedPlan.planActive, true);
      assert.equal(isolatedPlan.mode, 'plan');
    });

    await test('v2.0.1: Antigravity MCP dsh_list_targets & dsh_spawn_subagent do not crash when automation bridge is mounted', async () => {
      const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'v201-ag-mcp') });
      const mountManager = new MountManager({ store });
      const agent = { id: 'sess-ag-mcp', session: { header: { cwd: tmpRoot }, log: [] } };
      const ctx = {
        agents: new Map([[agent.id, agent]]),
        get(name) {
          if (name === 'permissionPresets') {
            return {
              current: () => 'danger-full-access',
              permissionState: () => ({ preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never' }),
            };
          }
          return undefined;
        },
      };
      const bridge = new SubagentBridge({ ctx, store });
      try {
        assert.ok(bridge.automation, 'SubagentBridge always mounts NativeAutomationBridge instance');
        const ag = new AntigravityDriver({
          ctx,
          store,
          hostRunner: {},
          authManager: { isAuthorizedForRun: () => true },
          mountManager,
          subagentBridge: bridge,
          logger: { info() {}, warn() {}, error() {} },
        });
        ag.activeTurns.set('acp-mcp-1', { dshSessionId: agent.id, hostId: 'local', hostLabel: 'Local', signal: null });
        const opts = [
          { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
          { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
        ];

        for (const name of ['mcp_dsh-subagents_dsh_list_targets', 'mcp_dsh-subagents_dsh_spawn_subagent', 'dsh-subagents/dsh_list_targets']) {
          const outcome = await ag._handlePermission('Local', {
            sessionId: 'acp-mcp-1',
            toolCall: { toolCallId: `tc-${name}`, name, rawInput: { toolSummary: 'List targets' } },
            options: opts,
          });
          assert.deepEqual(outcome, { outcome: 'selected', optionId: 'allow' }, `Expected auto-approve for ${name}`);
        }
      } finally {
        await bridge.dispose();
      }
    });

    await test('v2.0.1: Approval contract, bilingual intent.display, concurrent FIFO queue, closeOpenBlocks, and abort vs cancel vs error', async () => {
      const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'v201-approvals') });
      const mountManager = new MountManager({ store });
      const agent = { id: 'sess-approval-q', session: { header: { cwd: tmpRoot }, log: [] } };
      let inFlight = 0;
      let maxConcurrent = 0;
      const askedRequests = [];
      const warnings = [];
      let askImpl = null;
      const ctx = {
        agents: new Map([[agent.id, agent]]),
        get(name) {
          if (name === 'permissionPresets') {
            return {
              current: () => 'workspace-write',
              permissionState: () => ({ preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' }),
            };
          }
          if (name === 'userQuestions') {
            return {
              async ask(req) {
                inFlight += 1;
                maxConcurrent = Math.max(maxConcurrent, inFlight);
                askedRequests.push(req);
                try {
                  return await askImpl(req);
                } finally {
                  inFlight -= 1;
                }
              },
            };
          }
          return undefined;
        },
      };

      const ag = new AntigravityDriver({
        ctx,
        store,
        hostRunner: {},
        authManager: { isAuthorizedForRun: () => true },
        mountManager,
        logger: { info() {}, warn: (m) => warnings.push(m), error() {} },
      });
      const cx = new CodexDriver({
        ctx,
        store,
        hostRunner: {},
        authManager: { isAuthorizedForRun: () => true },
        mountManager,
        logger: { info() {}, warn: (m) => warnings.push(m), error() {} },
      });

      let closedBlocks = 0;
      const ac = new AbortController();
      ag.activeTurns.set('acp-q-1', {
        dshSessionId: agent.id,
        hostId: 'local',
        hostLabel: 'Local',
        signal: ac.signal,
        closeOpenBlocks: () => { closedBlocks += 1; },
      });
      cx.activeTurns.set('cx-q-1', {
        dshSessionId: agent.id,
        hostId: 'local',
        hostLabel: 'Local',
        signal: ac.signal,
        closeOpenBlocks: () => { closedBlocks += 1; },
      });

      const opts = [
        { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
        { optionId: 'always', kind: 'allow_always', name: 'Always' },
        { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      ];

      // 1. Concurrent approvals serialize strictly FIFO and call closeOpenBlocks()
      const gates = [];
      askImpl = () => new Promise((resolve) => {
        gates.push(resolve);
      });
      const p1 = ag._handlePermission('Local', {
        sessionId: 'acp-q-1',
        toolCall: { name: 'run_command', rawInput: { CommandLine: 'echo PAR_1', Cwd: tmpRoot, WaitMsBeforeAsync: 5000 } },
        options: opts,
      });
      const p2 = ag._handlePermission('Local', {
        sessionId: 'acp-q-1',
        toolCall: { name: 'run_command', rawInput: { CommandLine: 'echo PAR_2', Cwd: tmpRoot } },
        options: opts,
      });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(gates.length, 1, 'Second concurrent approval must wait until first settles');
      assert.equal(maxConcurrent, 1);

      // Verify compact detail (no WaitMsBeforeAsync JSON dump) & bilingual display contract
      const q1 = askedRequests[0].questions[0];
      assert.equal(q1.id, 'acp-permission');
      assert.equal(q1.intent.kind, 'approval');
      assert.equal(q1.intent.always, undefined, 'DSH 0.3 approval intent uses remember, not always');
      assert.deepEqual(q1.intent.remember, { approve: 'Always', reject: 'Never' });
      assert.deepEqual(q1.options.map((o) => o.label), ['Allow', 'Deny', 'Always', 'Never']);
      assert.equal(q1.intent.subject.name, 'Local · run_command');
      assert.ok(q1.intent.display.question.en && q1.intent.display.question.zh);
      assert.ok(q1.intent.display.detail.en.includes('echo PAR_1'));
      assert.equal(q1.intent.display.detail.en.includes('WaitMsBeforeAsync'), false);
      assert.equal(q1.options.some((o) => o.label === o.description), false);

      gates[0]({ answers: [{ id: 'acp-permission', selected: ['Allow'] }] });
      assert.deepEqual(await p1, { outcome: 'selected', optionId: 'allow' });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(gates.length, 2, 'Second approval opens right after first settles');
      gates[1]({ answers: [{ id: 'acp-permission', selected: ['Always'] }] });
      assert.deepEqual(await p2, { outcome: 'selected', optionId: 'always' });
      assert.equal(maxConcurrent, 1);
      assert.equal(closedBlocks, 2);

      // 2. ASK_ABORTED / signal.aborted returns cancelled (ACP) and cancel (Codex) — NOT user deny
      askImpl = async () => { throw Object.assign(new Error('Aborted'), { code: 'ASK_ABORTED' }); };
      assert.deepEqual(
        await ag._handlePermission('Local', { sessionId: 'acp-q-1', toolCall: { name: 'run_command', rawInput: { CommandLine: 'echo STOP' } }, options: opts }),
        { outcome: 'cancelled' },
      );
      assert.deepEqual(
        await cx._handleServerRequest('Local', 'item/commandExecution/requestApproval', { threadId: 'cx-q-1', command: 'echo STOP' }),
        { decision: 'cancel' },
      );

      // 3. ASK_CANCELLED (user dismissed) -> deny / decline
      askImpl = async () => { throw Object.assign(new Error('Dismissed'), { code: 'ASK_CANCELLED' }); };
      assert.deepEqual(
        await ag._handlePermission('Local', { sessionId: 'acp-q-1', toolCall: { name: 'run_command', rawInput: { CommandLine: 'echo DISMISS' } }, options: opts }),
        { outcome: 'selected', optionId: 'deny' },
      );
      assert.deepEqual(
        await cx._handleServerRequest('Local', 'item/commandExecution/requestApproval', { threadId: 'cx-q-1', command: 'echo DISMISS' }),
        { decision: 'decline' },
      );

      // 4. Unexpected error logs a warning and fails closed as cancelled (ACP) / cancel (Codex)
      askImpl = async () => { throw new Error('Schema validation failed'); };
      assert.deepEqual(
        await ag._handlePermission('Local', { sessionId: 'acp-q-1', toolCall: { name: 'run_command', rawInput: { CommandLine: 'echo ERR' } }, options: opts }),
        { outcome: 'cancelled' },
      );
      assert.deepEqual(
        await cx._handleServerRequest('Local', 'item/commandExecution/requestApproval', { threadId: 'cx-q-1', command: 'echo ERR' }),
        { decision: 'cancel' },
      );
      assert.ok(warnings.some((w) => /Schema validation failed/.test(w)));
    });

    await test('v2.0.1: Codex read-only allows user-approved commands while blocking fileChange, and /plan off exits without steering LLM', async () => {
      const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'v201-codex-ro-plan') });
      const mountManager = new MountManager({ store });
      const agent = { id: 'sess-ro-1', session: { header: { cwd: tmpRoot }, log: [] } };
      const asked = [];
      const ctx = {
        agents: new Map([[agent.id, agent]]),
        get(name) {
          if (name === 'permissionPresets') {
            return {
              current: () => 'read-only',
              permissionState: () => ({ preset: 'read-only', sandbox: 'read-only', approval: 'ask' }),
            };
          }
          if (name === 'userQuestions') {
            return {
              async ask(req) {
                asked.push(req);
                return { answers: [{ id: req.questions[0].id, selected: ['Allow'] }] };
              },
            };
          }
          return undefined;
        },
      };
      const cx = new CodexDriver({
        ctx,
        store,
        hostRunner: {},
        authManager: { isAuthorizedForRun: () => true },
        mountManager,
        logger: { info() {}, warn() {}, error() {} },
      });
      cx.activeTurns.set('cx-ro-1', { dshSessionId: agent.id, hostId: 'local', hostLabel: 'Local', signal: null });

      // File changes are strictly auto-declined in read-only without prompting
      assert.deepEqual(
        await cx._handleServerRequest('Local', 'item/fileChange/requestApproval', { threadId: 'cx-ro-1', grantRoot: tmpRoot }),
        { decision: 'decline' },
      );
      assert.equal(asked.length, 0);

      // Commands in read-only prompt via approval card (without Always option) so pure reads can run
      assert.deepEqual(
        await cx._handleServerRequest('Local', 'item/commandExecution/requestApproval', { threadId: 'cx-ro-1', command: 'Get-Content sample.txt' }),
        { decision: 'accept' },
      );
      assert.equal(asked.length, 1);
      assert.equal(asked[0].questions[0].intent.remember, undefined);
      assert.equal(asked[0].questions[0].intent.always, undefined);
      assert.equal(asked[0].questions[0].options.length, 2);

      // `/plan off` exits plan mode cleanly via driver.exitPlanMode without waking the LLM via steer()
      const steered = [];
      let exitCalls = 0;
      const registered = new Map();
      const fakeAg = {
        providerId: 'antigravity',
        isEnabled: () => true,
        exitPlanMode: async () => { exitCalls += 1; return { ok: true }; },
      };
      const fakeAgent = {
        id: 'sess-plan-off',
        session: { id: 'sess-plan-off' },
        model: { current: () => ({ provider: 'antigravity' }) },
        steer: (msg) => steered.push(msg),
        ctx: {
          commands: {
            find: () => null,
            register(spec) { registered.set(spec.name, spec); return () => registered.delete(spec.name); },
          },
        },
      };
      const cb = new CommandsBridge({ ctx, store, drivers: [fakeAg] });
      cb.syncAgent(fakeAgent, store.getPresetId());
      const offRes = await registered.get('plan').handler({ agent: fakeAgent, rawInput: 'off', attachments: [] });
      assert.equal(offRes.kind, 'success');
      assert.equal(exitCalls, 1);
      assert.equal(steered.length, 0, '/plan off must not steer a fake turn into the LLM');
      cb.dispose();
    });

    await test('v2.0.1: Tool trajectory parses ACP exit codes, deduplicates Codex failed stdout/error, and finalizes interrupted running rows', async () => {
      // 1. ACP run_command with "Command exited with code 1." promotes status -> failed & sets exitCode: 1
      const acpFail = buildAcpToolEvent({
        toolCallId: 'tc-exit-1',
        name: 'run_command',
        status: 'completed',
        rawInput: { CommandLine: 'exit 1' },
        content: [{ type: 'text', text: 'Created At: ...\nCommand exited with code 1.\n\nNo output from the command.' }],
      });
      assert.equal(acpFail.exitCode, 1);
      assert.equal(acpFail.status, 'failed');

      // 2. Codex failed command with aggregatedOutput does not clone output into error
      const cxFail = buildCodexToolEvent({
        id: 'exec-1',
        type: 'commandExecution',
        command: 'pwsh -Command "echo hi; exit 1"',
        status: 'failed',
        exitCode: 1,
        aggregatedOutput: 'hi\n',
      }, 'completed');
      assert.equal(cxFail.status, 'failed');
      assert.equal(cxFail.exitCode, 1);
      assert.equal(cxFail.output, 'hi');
      assert.equal(cxFail.error, '');

      // 3. createTurnToolTracker.finalizeRunning closes uncompleted running tool rows
      const emitted = [];
      const tracker = createTurnToolTracker({ id: 'sess-track' }, {
        engine: 'codex',
        hostLabel: 'Local',
        appendPluginRecord: (_s, type, data) => emitted.push({ type, data }),
      });
      tracker.emit({ callId: 'c1', name: 'command', category: 'command', label: '运行命令', target: 'sleep 15', status: 'running', exitCode: null, input: 'sleep 15', output: '', error: '' });
      assert.equal(emitted.length, 1);
      assert.equal(emitted[0].data.phase, 'start');
      assert.equal(tracker.finalizeRunning('Interrupted'), 1);
      assert.equal(emitted.length, 2);
      assert.equal(emitted[1].data.phase, 'end');
      assert.equal(emitted[1].data.status, 'failed');
      assert.equal(emitted[1].data.error, 'Interrupted');
    });

    await test('v2.0.1: Settings/host saves defer disposal during active turns, rename skips disposal, and probes persist across restart', async () => {
      const dataDir = path.join(tmpRoot, 'v201-lifecycle');
      const routes = new Map();
      const events = new Map();
      const cleanups = [];
      const mockCtx = {
        on(name, fn) {
          if (!events.has(name)) events.set(name, []);
          events.get(name).push(fn);
        },
        emit() {},
        inject(deps, fn) {
          if (Array.isArray(deps) && deps.includes('connection')) fn(mockCtx);
        },
        effect(fn) {
          const d = fn();
          if (typeof d === 'function') cleanups.push(d);
        },
        get() { return undefined; },
        agents: new Map(),
        agentPresets: {
          register() {},
          presetForSession: () => 'external-agent',
        },
        llm: { registerAdapter: () => () => {} },
        connection: {
          fetch: {
            register(defOrPath, maybeHandler) {
              if (typeof defOrPath === 'string') routes.set(defOrPath, maybeHandler);
              else routes.set(defOrPath.path, defOrPath.fetch || defOrPath.handler);
              return () => {};
            },
          },
        },
      };
      applyPlugin(mockCtx, { dataDir });
      try {

      // 1. Persisted probes survive store reload
      const s1 = new BridgeStore({ dataDir });
      s1.upsertHost({ id: 'srv-1', type: 'ssh', name: 'Server 1', sshTarget: 'srv-1' });
      s1.setHostProbe('srv-1', 'antigravity', { ok: true, reachable: true, cliPath: '/usr/bin/agy', cliVersion: '1.0', platform: 'linux/x64' });
      const s2 = new BridgeStore({ dataDir });
      assert.equal(s2.getHostProbe('srv-1', 'antigravity')?.ok, true);
      assert.equal(s2.getHostProbe('srv-1', 'antigravity')?.cliPath, '/usr/bin/agy');

      // 2. Host rename (non-launch field) & active-turn settings toggle never kill running turns
      const post = async (route, body) => {
        const res = await routes.get(`/api/agent-bridge/${route}`)(
          new Request(`http://dsh.internal/api/agent-bridge/${route}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        );
        return res.json();
      };
      // Create an SSH host via API and verify renaming it returns ok without deferredRestart
      const added = await post('hosts/save', { type: 'ssh', name: 'Box A', sshTarget: 'box-a' });
      assert.equal(added.ok, true);
      const renamed = await post('hosts/save', { ...added.host, name: 'Box A Renamed', platform: 'linux/x64' });
      assert.equal(renamed.ok, true);
      assert.equal(renamed.deferredRestart, undefined);

      // 3. Direct driver deferIfBusy behavior: active turn survives disposeAll({ deferIfBusy: true }) and recycles on drain
      const store2 = new BridgeStore({ dataDir: path.join(tmpRoot, 'v201-defer-driver') });
      let disposedCount = 0;
      const cxDriver = new CodexDriver({
        ctx: {},
        store: store2,
        hostRunner: {},
        authManager: { isAuthorizedForRun: () => true },
        mountManager: new MountManager({ store: store2 }),
      });
      cxDriver.clients.set('local', { dispose: async () => { disposedCount += 1; } });
      cxDriver.activeTurns.set('t-busy', { dshSessionId: 's-busy', hostId: 'local', hostLabel: 'Local' });
      const deferRes = await cxDriver.disposeAll({ deferIfBusy: true });
      assert.equal(deferRes.deferred, true);
      assert.deepEqual(deferRes.deferredHosts, ['local']);
      assert.equal(disposedCount, 0, 'Active turn must NOT be killed mid-flight');
      assert.equal(cxDriver.pendingDisposeHosts.has('local'), true);
      // Once turn finishes, disposeHost disposes immediately
      cxDriver.activeTurns.delete('t-busy');
      const nowRes = await cxDriver.disposeHost('local', { deferIfBusy: true });
      assert.equal(nowRes.disposed, true);
      assert.equal(disposedCount, 1);
      } finally {
        for (const fn of cleanups.reverse()) await fn();
      }
    });

    await test('Origin permissions: a `[BTW]` child takes its origin conversation preset, and so does a standalone fork of it', async () => {
      const dataDir = path.join(tmpRoot, 'promoted-permissions');
      const originSessionId = 'origin-main-1';
      // The side thread's durable record, i.e. what `getBtwChildMeta` falls back to once it is not live.
      new BridgeStore({ dataDir }).setLink('btw-child-1', {
        engine: 'codex',
        hostId: 'local',
        threadId: 'cx-btw-1',
        parentSessionId: originSessionId,
        role: 'btw',
        model: 'gpt-6.2-sol',
      });
      const routes = new Map();
      const events = new Map();
      const cleanups = [];
      const applied = [];
      const known = ['read-only', 'workspace-write', 'danger-full-access'];
      // Same surface as DSH `permissionPresets`: `current` yields `custom` when no preset matches.
      const resolve = (preset) => {
        if (!known.includes(preset)) throw new Error(`permission: unknown preset "${preset}"`);
        return {};
      };
      const mockCtx = {
        on(name, fn) {
          if (!events.has(name)) events.set(name, []);
          events.get(name).push(fn);
        },
        emit() {},
        inject(deps, fn) {
          if (Array.isArray(deps) && deps.includes('connection')) fn(mockCtx);
        },
        effect(fn) {
          const d = fn();
          if (typeof d === 'function') cleanups.push(d);
        },
        get(name) {
          if (name !== 'permissionPresets') return undefined;
          return {
            current: (session) => session.preset ?? 'custom',
            resolve,
            catalog: () => ({ defaultPreset: 'workspace-write' }),
            set: (session, preset) => {
              resolve(preset);
              applied.push(`${session.id}:${preset}`);
              session.preset = preset;
            },
          };
        },
        agents: new Map(),
        agentPresets: { register() {}, presetForSession: () => 'external-agent' },
        llm: { registerAdapter: () => () => {} },
        connection: {
          fetch: {
            register(defOrPath, maybeHandler) {
              if (typeof defOrPath === 'string') routes.set(defOrPath, maybeHandler);
              else routes.set(defOrPath.path, defOrPath.fetch || defOrPath.handler);
              return () => {};
            },
          },
        },
      };
      applyPlugin(mockCtx, { dataDir });
      try {
        const agentOf = (id, preset, header = {}) => ({
          id,
          session: { id, preset, header: { cwd: tmpRoot, origin: 'user', parentSession: 'btw-child-1', ...header } },
        });
        const fireCreated = async (agent) => {
          for (const fn of events.get('agent/created') || []) fn({ agent });
          await new Promise((r) => setTimeout(r, 20));
        };

        // 0. A `[BTW]` child continues its origin conversation with the preset that conversation runs at that
        //    moment. DSH has already delegated the sandbox to the child; the hook adds the preset with the
        //    approval policy that goes with it.
        const btwChild = () => agentOf('btw-child-1', 'danger-full-access', { origin: 'subagent', parentSession: undefined });
        mockCtx.agents.set(originSessionId, agentOf(originSessionId, 'workspace-write', { parentSession: undefined }));
        await fireCreated(btwChild());
        assert.deepEqual(applied, ['btw-child-1:workspace-write']);

        applied.length = 0;
        mockCtx.agents.set(originSessionId, agentOf(originSessionId, 'danger-full-access', { parentSession: undefined }));
        await fireCreated(btwChild());
        assert.deepEqual(applied, ['btw-child-1:danger-full-access']);

        // 1. The fork inherits the side thread's `read-only` record; the origin conversation runs full access
        applied.length = 0;
        await fireCreated(agentOf('forked-1', 'read-only'));
        assert.deepEqual(applied, ['forked-1:danger-full-access']);

        // 2. Origin conversation not loaded, or on knobs matching no preset → profile default
        applied.length = 0;
        mockCtx.agents.delete(originSessionId);
        await fireCreated(agentOf('forked-2', 'read-only'));
        mockCtx.agents.set(originSessionId, agentOf(originSessionId, 'custom', { parentSession: undefined }));
        await fireCreated(agentOf('forked-3', 'read-only'));
        assert.deepEqual(applied, ['forked-2:workspace-write', 'forked-3:workspace-write']);

        // 3. The plugin's own "转为独立会话" button posts promote-link after forking
        applied.length = 0;
        mockCtx.agents.set(originSessionId, agentOf(originSessionId, 'danger-full-access', { parentSession: undefined }));
        const viaRoute = agentOf('forked-4', 'read-only');
        mockCtx.agents.set('forked-4', viaRoute);
        const promoted = await routes.get('/api/agent-bridge/btw-node/promote-link')(
          new Request('http://dsh.internal/api/agent-bridge/btw-node/promote-link', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ newSessionId: 'forked-4', sourceSessionId: 'btw-child-1', title: 'from btw' }),
          }),
        );
        assert.equal((await promoted.json()).ok, true);
        assert.deepEqual(applied, ['forked-4:danger-full-access']);

        // 4. Forks of anything but a `[BTW]` child keep the permission record they inherited
        applied.length = 0;
        await fireCreated(agentOf('forked-5', 'read-only', { parentSession: 'some-other-session' }));
        assert.deepEqual(applied, []);
      } finally {
        for (const fn of cleanups.reverse()) await fn();
      }
    });

    await test('v2.0.1: Client approval card adapter, directory modal Tab/crumbs/Local Up, inline account, and restart unavailable note', async () => {
      const clientBundle = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
      let loadedPlugin = null;
      const origWindow = globalThis.window;
      const origDocument = globalThis.document;
      try {
        globalThis.window = {
          __ModuleLoader__: { load(def) { loadedPlugin = def; } },
          addEventListener() {},
          removeEventListener() {},
        };
        globalThis.document = {
          head: { appendChild() {} },
          createElement: () => ({ dataset: {}, remove() {} }),
        };
        eval(clientBundle);
        assert.ok(loadedPlugin, 'Client bundle loads via __ModuleLoader__');
        const mod = loadedPlugin.factory((name) => {
          if (name === 'react') {
            return {
              Fragment: Symbol.for('react.fragment'),
              useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
              useEffect: () => {},
              useCallback: (fn) => fn,
              useMemo: (fn) => fn(),
              useRef: (v) => ({ current: v }),
            };
          }
          if (name === 'react-dom') return { createPortal: (node) => node };
          if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
          if (name === '@deepseek-ai/dsh-client-ui-primitives') {
            return new Proxy({
              languageForPath: () => 'typescript',
              useCodeHighlighter: () => () => undefined,
              useClipboardCopy: () => ({ copied: false, onCopy() {} }),
              writeClipboard: async () => true,
            }, {
              get(target, prop) {
                return prop in target ? target[prop] : Symbol.for('mock-primitive:' + String(prop));
              },
            });
          }
          if (name === '@deepseek-ai/dsh-client-store') {
            return {
              createSnapshotStore: (init) => ({ getSnapshot: () => init, subscribe: () => () => {}, set() {}, update() {} }),
              defineStore: (spec) => spec,
            };
          }
          throw new Error('Unexpected module: ' + name);
        });

        const slots = new Map();
        const mockCtx = {
          effect() {},
          get(name) {
            if (name === 'locale') {
              return { resolveText: (obj) => obj?.zh || obj?.en || '' };
            }
            return undefined;
          },
          slots: {
            inject(name, fn) { fn(); },
            register(meta, comp) {
              slots.set(meta.name, { meta, comp });
              return () => slots.delete(meta.name);
            },
          },
          inject(deps, fn) {
          if (Array.isArray(deps) && deps.includes('connection')) fn(mockCtx);
        },
        };
        mod.apply(mockCtx);

        // 1. Native `conversation.composer` approval adapter delegates to `conversation.approval.card`
        const composer = slots.get('conversation.composer');
        assert.ok(composer, 'conversation.composer approval adapter must be registered');
        assert.equal(composer.meta.priority, -1);
        const pendingApproval = {
          key: 'req-1',
          kind: 'question',
          questions: [{
            id: 'acp-permission',
            question: 'Allow running this command on Local?',
            detail: 'echo hi',
            intent: {
              kind: 'approval',
              approve: 'Allow',
              reject: 'Deny',
              remember: { approve: 'Always', reject: 'Never' },
              subject: { name: 'Local · run_command' },
              display: {
                question: { en: 'Allow running this command on Local?', zh: '允许在 Local 运行该命令？' },
                detail: { en: 'echo hi', zh: 'echo hi' },
                approve: { en: 'Allow once', zh: '允许一次' },
              },
            },
          }],
          snapshot: () => ({ channel: 'live', closed: false }),
          answer: (payload) => payload,
        };
        const matched = composer.meta.select({ pendingInteraction: pendingApproval });
        assert.ok(matched);
        const injected = composer.meta.inject();
        let factoryCall = null;
        composer.comp({
          matched,
          ...injected,
          renderFactorySlot: (slotName, props) => { factoryCall = { slotName, props }; return factoryCall; },
        });
        assert.equal(factoryCall.slotName, 'conversation.approval.card');
        assert.equal(factoryCall.props.title, '允许在 Local 运行该命令？');
        assert.equal(factoryCall.props.description, 'echo hi');
        assert.equal(factoryCall.props.subject.name, 'Local · run_command');
        assert.equal(factoryCall.props.allowLabel, undefined, 'when remember is shown, let DSH 0.3 ApprovalCard render native Allow instead of Allow once');
        assert.deepEqual(factoryCall.props.onAllow(), { answers: [{ id: 'acp-permission', selected: ['Allow'] }] });
        assert.deepEqual(factoryCall.props.onReject(), { answers: [{ id: 'acp-permission', selected: ['Deny'] }] });
        assert.equal(factoryCall.props.onAlways, undefined);
        assert.deepEqual(factoryCall.props.remember.onAllow(), { answers: [{ id: 'acp-permission', selected: ['Always'] }] });
        assert.deepEqual(factoryCall.props.remember.onReject(), { answers: [{ id: 'acp-permission', selected: ['Never'] }] });

        // Without `remember` (e.g. Codex read-only), `allowLabel` is preserved and `remember` is omitted
        const noAlwaysPending = {
          ...pendingApproval,
          key: 'q-readonly-1',
          questions: [{
            ...pendingApproval.questions[0],
            intent: { ...pendingApproval.questions[0].intent, remember: undefined },
          }],
        };
        let readonlyFactoryCall = null;
        composer.comp({
          matched: composer.meta.select({ pendingInteraction: noAlwaysPending }),
          ...injected,
          renderFactorySlot: (slotName, props) => { readonlyFactoryCall = { slotName, props }; return readonlyFactoryCall; },
        });
        assert.equal(readonlyFactoryCall.props.allowLabel, '允许一次');
        assert.equal(readonlyFactoryCall.props.remember, undefined);

        // Non-bridge questions are ignored so DSH's own QuestionFlow handles them
        assert.equal(composer.meta.select({
          pendingInteraction: { kind: 'question', questions: [{ id: 'other-q', intent: { kind: 'approval' } }] },
        }), null);

        // 2. Tool row preserves target command even when failed with error
        const toolView = slots.get('conversation.chat.node').comp;
        const failedTree = toolView({
          node: {
            data: {
              callId: 't-err',
              name: 'command',
              category: 'command',
              target: 'cmd /c exit 1',
              status: 'failed',
              exitCode: 1,
              error: 'some stderr line',
            },
          },
        });
        const flatText = JSON.stringify(failedTree);
        assert.ok(flatText.includes('cmd /c exit 1'), 'Collapsed failed tool row must preserve command target');
      } finally {
        globalThis.window = origWindow;
        globalThis.document = origDocument;
      }
    });

  await test('L2 audit: strict Cordis Proxy safety, live model catalog persistence/refresh, and font-weight <= 500', async () => {
    // 1. Strict Cordis Proxy that throws on any un-injected direct property access
    const makeStrictCtx = (services = {}) => new Proxy({
      get: (name) => services[name],
      emit: () => {},
      logger: { info() {}, warn() {}, error() {} },
    }, {
      get(target, prop) {
        if (prop in target) return target[prop];
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      },
    });
    const strictCtx = makeStrictCtx({});

    // prepareMainChatAttachments must not throw when optional `attachments` service is absent
    const prep = await prepareMainChatAttachments({
      ctx: strictCtx,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    });
    assert.equal(prep.promptText, 'hello');

    // SubagentBridge helper methods must not throw on strict Cordis Proxy when optional services are absent
    const catDir = path.join(tmpRoot, 'catalog-and-cordis');
    const store = new BridgeStore({ dataDir: catDir });
    const runner = new HostRunner({ store });
    const auth = new AuthManager({ store, hostRunner: runner });
    const mounts = new MountManager({ store, hostRunner: runner });
    const subBridge = new SubagentBridge({ ctx: strictCtx, store, hostRunner: runner, mountManager: mounts });
    assert.equal(subBridge._getSubagentsService(), null);
    assert.deepEqual((await subBridge._listStandardPresets()).all, []);
    assert.deepEqual(await subBridge._listNativeDshModels(), []);

    // 2. Live model catalog persistence & refreshCatalog() for both Antigravity and Codex
    const emitted = [];
    const driverCtx = { emit: (ev, p) => emitted.push([ev, p]) };
    const authYes = { isAuthorizedForRun: () => true };

    const agDriver = new AntigravityDriver({
      ctx: driverCtx, store, hostRunner: runner, authManager: authYes, mountManager: mounts,
    });
    let closedProbeId = null;
    agDriver._getClient = async () => ({
      newSession: async () => ({
        sessionId: 'probe-sess-1',
        models: {
          availableModels: [
            { modelId: 'gemini-5-alpha-high', name: 'Gemini 5 Alpha (High)' },
            { modelId: 'gemini-5-alpha-low', name: 'Gemini 5 Alpha (Low)' },
          ],
        },
      }),
      closeSession: async (sid) => { closedProbeId = sid; },
    });
    const agRef = await agDriver.refreshCatalog({ force: true });
    assert.equal(agRef.refreshed, true);
    assert.equal(agRef.count, 1);
    assert.equal(closedProbeId, 'probe-sess-1', 'Antigravity probe must close its ephemeral ACP session');
    assert.ok(emitted.some(([ev, p]) => ev === 'llm/models-updated' && p === 'antigravity'));

    const cxDriver = new CodexDriver({
      ctx: driverCtx, store, hostRunner: runner, authManager: authYes, mountManager: mounts,
    });
    cxDriver._getClient = async () => ({
      listModels: async () => ({
        data: [
          { id: 'gpt-7-test', displayName: 'GPT-7-Test', supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high' },
        ],
      }),
    });
    const cxRef = await cxDriver.refreshCatalog({ force: true });
    assert.equal(cxRef.refreshed, true);
    assert.equal(cxRef.count, 1);
    assert.ok(emitted.some(([ev, p]) => ev === 'llm/models-updated' && p === 'codex'));

    // Fresh store & drivers after cold restart must load persisted live catalogs immediately
    const reloadedStore = new BridgeStore({ dataDir: catDir });
    const reloadedAg = new AntigravityDriver({
      ctx: driverCtx, store: reloadedStore, hostRunner: runner, authManager: authYes, mountManager: mounts,
    });
    const reloadedCx = new CodexDriver({
      ctx: driverCtx, store: reloadedStore, hostRunner: runner, authManager: authYes, mountManager: mounts,
    });
    assert.deepEqual(reloadedAg.getGroupedCatalog().map((g) => g.id), ['gemini-5-alpha']);
    assert.deepEqual(reloadedCx.getGroupedCatalog().map((g) => g.id), ['gpt-7-test']);

    // 3. Stylesheet font-weight <= 500 guard
    const stylesSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'modules', 'styles.cjs'), 'utf8');
    assert.doesNotMatch(stylesSrc, /font-weight:\s*(?:600|700|800|900|bold)\b/i, 'styles.cjs font-weight must be <= 500');

    // 4. Regression test for ExternalChangesReviewTabTitle (must destructure `{ tab } = useTabInfo()` and parse `tab.contentId`)
    const toolRowsSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'modules', 'tool-rows.cjs'), 'utf8');
    assert.match(toolRowsSrc, /function ExternalChangesReviewTabTitle[\s\S]*?const\s*\{\s*tab\s*\}\s*=\s*useTabInfo\(\)/);
    assert.match(toolRowsSrc, /function ExternalChangesReviewTabTitle[\s\S]*?parseChangesReviewAddress\(tab\?\.contentId\)/);
    let activeLoc = 'zh';
    const locListeners = new Set();
    const bundle = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
    let spec;
    new Function('window', 'document', bundle)({ __ModuleLoader__: { load: (s) => { spec = s; } } }, undefined);
    const reactStub = {
      Fragment: Symbol('Fragment'),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useEffect: () => {},
      useLayoutEffect: () => {},
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useRef: (init) => ({ current: init }),
      useId: () => 'id-1',
      useSyncExternalStore: (sub, getSnap) => getSnap(),
    };
    const js = (type, props) => ({ type, props });
    const VERIFIED_UI_PRIMITIVES_EXPORTS = new Set([
      'Button', 'Checkbox', 'DiffBlock', 'DisclosureRow', 'FileTypeIcon', 'HoverCard',
      'IconApiOutlineRegular', 'IconBranchOutlineRegular', 'IconBrowseOutlineRegular',
      'IconCheckCircleOutlineRegular', 'IconCheckOutlineRegular', 'IconChecklistOutlineRegular',
      'IconChevronDownOutlineRegular', 'IconChevronUpOutlineRegular', 'IconClockOutlineRegular',
      'IconCloseCircleFillRegular', 'IconCloseOutlineRegular', 'IconCodeOutlineRegular',
      'IconCompareSplitOutlineRegular', 'IconCopyOutlineRegular', 'IconCordisPluginOutlineRegular',
      'IconEditOutlineRegular', 'IconFolderCloseRegular', 'IconFolderOpenOutlineRegular',
      'IconGlobeOutlineRegular', 'IconInspectOutlineRegular', 'IconNowrapFillRegular',
      'IconPlusOutlineRegular', 'IconQuestionOutlineRegular', 'IconRefreshOutlineRegular',
      'IconSearchOutlineRegular', 'IconSparkleRegular', 'IconUsersOutlineRegular', 'IconWrapFillRegular',
      'Input', 'Menu', 'Modal', 'PathLabel', 'Pill', 'ReadBlock', 'SearchBlock', 'Switch', 'Tag',
      'TerminalBlock', 'TextShimmer', 'Tooltip', 'WebBlock', 'languageForPath', 'useClipboardCopy',
      'useCodeHighlighter', 'writeClipboard',
    ]);
    const liveUiPrimitivesDir = path.join(REPO_ROOT, '.local', 'deepseek-harness', 'packages', 'client', 'ui-primitives', 'src');
    let allowedUiExports = VERIFIED_UI_PRIMITIVES_EXPORTS;
    if (fs.existsSync(path.join(liveUiPrimitivesDir, 'index.ts'))) {
      const liveExports = new Set();
      for (const rel of ['index.ts', path.join('icons', 'index.tsx')]) {
        const src = fs.readFileSync(path.join(liveUiPrimitivesDir, rel), 'utf8');
        for (const m of src.matchAll(/export\s*\{([^}]+)\}/g)) {
          for (const part of m[1].split(',')) {
            if (/^\s*type\s/.test(part)) continue;
            const sym = part.trim().split(/\s+as\s+/).pop().trim();
            if (sym) liveExports.add(sym);
          }
        }
        for (const m of src.matchAll(/export\s+(?:const|function)\s+([A-Za-z_$][\w$]*)/g)) {
          liveExports.add(m[1]);
        }
      }
      for (const sym of VERIFIED_UI_PRIMITIVES_EXPORTS) {
        assert.ok(liveExports.has(sym), `Offline ui-primitives snapshot symbol missing in DSH source: ${sym}`);
      }
      allowedUiExports = liveExports;
    }
    const clientModulesDir = path.join(REPO_ROOT, 'src', 'client', 'modules');
    for (const file of fs.readdirSync(clientModulesDir).filter((f) => f.endsWith('.cjs'))) {
      const src = fs.readFileSync(path.join(clientModulesDir, file), 'utf8');
      for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\(['"]@deepseek-ai\/dsh-client-ui-primitives['"]\)/g)) {
        for (const part of m[1].split(',')) {
          const sym = part.trim().split(/\s*:\s*/)[0].trim();
          if (sym) {
            assert.ok(allowedUiExports.has(sym), `${file} imports unknown ui-primitives symbol: ${sym}`);
            assert.ok(VERIFIED_UI_PRIMITIVES_EXPORTS.has(sym), `${file} uses ui-primitives symbol absent from CI snapshot: ${sym}`);
          }
        }
      }
    }
    const primStub = new Proxy(
      { languageForPath: () => 'js', useCodeHighlighter: () => () => undefined, useClipboardCopy: () => ({ copied: false, onCopy() {} }), writeClipboard: async () => true },
      {
        get: (t, p) => {
          if (typeof p === 'symbol' || p === '__esModule' || p === 'then' || p === 'default') return t[p];
          if (p in t) return t[p];
          if (allowedUiExports.has(String(p))) return Symbol.for('p:' + String(p));
          throw new Error(`Unknown @deepseek-ai/dsh-client-ui-primitives export: ${String(p)}`);
        },
      }
    );
    assert.throws(() => primStub.NonExistentIcon999, /Unknown @deepseek-ai\/dsh-client-ui-primitives export/);
    assert.ok(Buffer.byteLength(JSON.stringify(MCP_TOOLS), 'utf8') < 32768, 'MCP_TOOLS schema payload must stay under 32 KiB');
    const storeStub = { createSnapshotStore: (v) => ({ getSnapshot: () => v, subscribe: () => () => {}, set() {}, update() {} }), defineStore: (s) => s };
    const clientMod = spec.factory((id) => {
      if (id === 'react') return reactStub;
      if (id === 'react/jsx-runtime') return { jsx: js, jsxs: js };
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return primStub;
      if (id === '@deepseek-ai/dsh-client-store') return storeStub;
      throw new Error('unexpected ' + id);
    });
    let titleComp = null;
    const cleanups = [];
    const tabCtx = {
      effect: (fn) => { const d = fn(); if (typeof d === 'function') cleanups.push(d); },
      on: () => {},
      slots: {
        inject: (_name, fn) => fn(),
        register: (meta, comp) => {
          if (meta.name === 'sidebar.right.pane.tab.title' && meta.key === 'dsh-multi-agent:changes-review') titleComp = comp;
          return () => {};
        },
      },
      inject: (deps, fn) => {
        if (deps.includes('sidebarRightTabs')) {
          fn({ ...tabCtx, sidebarRightTabs: { register: () => () => {} } });
        } else if (deps.includes('locale')) {
          fn({
            ...tabCtx,
            locale: {
              getSnapshot: () => ({ active: activeLoc }),
              subscribe: (l) => { locListeners.add(l); return () => locListeners.delete(l); },
              register: () => () => {},
              bind: () => (k) => k,
            },
          });
        }
      },
    };
    try {
      clientMod.apply(tabCtx);
      assert.ok(titleComp, 'changes-review tab title component must register');
      const useTabInfo = () => ({ tab: { contentId: 'dsh-resource://agent-bridge-changes/session/s1/3', title: 'fallback' } });
      const zhOut = titleComp({ useTabInfo });
      assert.equal(zhOut.props.children, '第 3 轮改动');
      activeLoc = 'en';
      for (const l of locListeners) l();
      const enOut = titleComp({ useTabInfo });
      assert.equal(enOut.props.children, 'Review · turn 3');
    } finally {
      for (const fn of cleanups) fn();
    }
  });

  await test('v0.1.2 Cut 1: Subagent (origin=subagent) & workspace-write+never fail closed without auto-approving or hanging', async () => {
    assert.equal(isAutoApprovePermission({ sandbox: 'danger-full-access', approval: 'never' }), true);
    assert.equal(isAutoApprovePermission({ sandbox: 'workspace-write', approval: 'never' }), false);
    assert.equal(isAutoApprovePermission({ preset: 'workspace-write', approval: 'never' }), false);
    assert.equal(isFailClosedNoPrompt({ sandbox: 'workspace-write', approval: 'never' }), true);
    assert.equal(isFailClosedNoPrompt({ sandbox: 'read-only', approval: 'never' }), true);
    assert.equal(isFailClosedNoPrompt({ sandbox: 'danger-full-access', approval: 'never' }), false);
    assert.deepEqual(mapToCodexPolicy({ sandbox: 'read-only', approval: 'never' }), { sandbox: 'read-only', approvalPolicy: 'never' });

    const dataDir = path.join(tmpRoot, 'v012-cut1-subagent');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();
    const mountManager = new MountManager({ store, hostRunner });
    let askCalls = 0;
    let currentPerm = { preset: 'custom', sandbox: 'workspace-write', approval: 'never' };
    const subAgent = {
      id: 'child-sub-1',
      session: { id: 'child-sub-1', header: { cwd: tmpRoot, origin: 'subagent' } },
    };
    const ctx = {
      agents: new Map([[subAgent.id, subAgent]]),
      get(name) {
        if (name === 'userQuestions') return { ask: async () => { askCalls += 1; return { answers: [] }; } };
        if (name === 'permissionPresets') return { permissionState: () => currentPerm };
        if (name === 'planMode') return { selectedActive: () => false };
        return undefined;
      },
    };

    // 1. Codex subagent with workspace-write + never must decline out-of-scope command & fileChange without asking
    const cx = new CodexDriver({ ctx, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager, logger: { info() {}, warn() {}, error() {} } });
    cx.activeTurns.set('thr-sub-1', { dshSessionId: subAgent.id, hostId: 'local', hostLabel: 'Local' });
    assert.deepEqual(
      await cx._handleServerRequest('Local', 'item/commandExecution/requestApproval', { threadId: 'thr-sub-1', command: 'rm -rf /outside' }),
      { decision: 'decline' }
    );
    assert.deepEqual(
      await cx._handleServerRequest('Local', 'item/fileChange/requestApproval', { threadId: 'thr-sub-1', grantRoot: '/outside' }),
      { decision: 'decline' }
    );
    assert.equal(askCalls, 0, 'Subagent workspace-write+never must never invoke ctx.userQuestions.ask');

    // Full-access delegated subagent still inherits auto-approve
    currentPerm = { preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never' };
    assert.deepEqual(
      await cx._handleServerRequest('Local', 'item/commandExecution/requestApproval', { threadId: 'thr-sub-1', command: 'echo ok' }),
      { decision: 'accept' }
    );

    // 2. Antigravity subagent fails closed on out-of-scope commands without hanging, while allowing read-only tools
    currentPerm = { preset: 'custom', sandbox: 'workspace-write', approval: 'never' };
    const ag = new AntigravityDriver({ ctx, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager, logger: { info() {}, warn() {}, error() {} } });
    ag.activeTurns.set('acp-sub-1', { dshSessionId: subAgent.id, hostId: 'local', hostLabel: 'Local' });
    const opts = [
      { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'reject_once', kind: 'reject_once', name: 'Reject' },
    ];
    assert.deepEqual(
      await ag._handlePermission('Local', { sessionId: 'acp-sub-1', toolCall: { name: 'run_command', rawInput: { command: 'curl example.test' } }, options: opts }),
      { outcome: 'selected', optionId: 'reject_once' }
    );
    assert.deepEqual(
      await ag._handlePermission('Local', { sessionId: 'acp-sub-1', toolCall: { name: 'read_file', rawInput: { path: 'README.md' } }, options: opts }),
      { outcome: 'selected', optionId: 'allow_once' }
    );
    assert.equal(askCalls, 0, 'Antigravity subagent must never hang on ctx.userQuestions.ask');

    // 3. Automation bridge also fails closed for subagent writes in Standard mode
    store.updateSettings({ automation: { enabled: true } });
    const autoBridge = new NativeAutomationBridge({ ctx, store, subagentBridge: { isBtwChild: () => false }, logger: { info() {}, warn() {}, error() {} } });
    await assert.rejects(
      autoBridge._approveWrite(subAgent.id, 'start background job', 'echo hi'),
      /禁止交互审批/
    );
    assert.equal(askCalls, 0);
  });
}
