import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';
import { BridgeStore } from '../../src/store.js';
import { HostRunner, isElectronExecutable, buildAcpSpawnSpec } from '../../src/host-runner.js';
import { MCP_TOOLS } from '../../src/mcp-tools.js';
import { NativeAutomationBridge, buildScheduleTimingPayload } from '../../src/native-automation-bridge.js';
import { AuthManager } from '../../src/auth-manager.js';
import { MountManager } from '../../src/mount-manager.js';
import { CommandsBridge } from '../../src/commands-bridge.js';
import {
  SubagentBridge,
  LOCAL_MCP_BRIDGE_SCRIPT,
  sanitizeSubagentName,
  parseBtwCommandInput,
  makeBtwLabel,
  formatBtwBackMessage,
  REMOTE_PYTHON_MCP_BRIDGE_SOURCE,
} from '../../src/subagent-bridge.js';
import {
  makeSubagentLabel,
  extractSessionTurns,
  readChildSessionTurns,
} from '../../src/subagent/btw-helpers.js';
import { extractAgentTranscriptEntries } from '../../src/drivers/driver-runtime.js';
import {
  isAutoApprovePermission,
  mapToAcpMode,
  mapToCodexPolicy,
  readSessionPermissions,
  resolveAcpModeForAgent,
} from '../../src/permission-bridge.js';
import { buildAcpToolEvent, buildCodexToolEvent } from '../../src/tool-trajectory.js';
import {
  AntigravityDriver,
  extractTrustedDshMcpAction,
  normalizeMcpToolArgs,
  isReadOnlyBtwToolCall,
} from '../../src/drivers/antigravity.js';
import { CodexDriver } from '../../src/drivers/codex.js';
import { apply as applyPlugin } from '../../src/index.js';

export async function run({ test, tmpRoot, bridgeRpc }) {
  await test('SubagentBridge loopback RPC + live stdio MCP server handshake, child spawning (Codex & DSH DeepSeek), and SSH reverse tunnel spec', async () => {
    const { spawn } = await import('node:child_process');
    const dataDir = path.join(tmpRoot, 'subagent-bridge-test');
    const store = new BridgeStore({ dataDir });
    const localDir = path.join(tmpRoot, 'subagent-ws');
    fs.mkdirSync(localDir, { recursive: true });

    const parentAgent = {
      id: 'parent-sess-1',
      session: { id: 'parent-sess-1', header: { cwd: localDir, delegationDepth: 0 } },
    };

    const startedSpecs = [];
    const mockCtx = {
      agents: { get: (id) => (id === 'parent-sess-1' ? parentAgent : null) },
      agentPresets: {
        list: async () => [
          { id: 'standard', name: 'Standard' },
          { id: 'chat', name: 'Chat' },
        ],
      },
      llm: {
        listProviders: () => [
          { id: 'deepseek-account', name: 'DeepSeek' },
          { id: 'antigravity', name: 'Antigravity' },
          { id: 'codex', name: 'Codex' },
        ],
        listModels: async (providerId) => {
          if (providerId === 'deepseek-account') {
            return [
              { provider: 'deepseek-account', id: 'deepseek-chat', name: 'DeepSeek Chat' },
              { provider: 'deepseek-account', id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
            ];
          }
          if (providerId === 'antigravity') return [{ provider: 'antigravity', id: 'gemini-4-neon', name: 'Gemini 4 Neon' }];
          if (providerId === 'codex') return [{ provider: 'codex', id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }];
          throw new Error(`Unexpected providerId: ${providerId}`);
        },
      },
      subagents: {
        getProvider: (p) => (p === 'spawn' ? { name: 'spawn' } : undefined),
        resolveMaxDepth: () => 1,
        async startActivation(spec) {
          startedSpecs.push(spec);
          return {
            childId: spec.childId,
            name: spec.name || `agent-${startedSpecs.length}`,
            result: Promise.resolve({
              stopReason: 'completed',
              output: [{ type: 'text', text: `CHILD_DONE:${spec.agentOptions?.provider}:${spec.agentOptions?.model}:${spec.agentPreset}` }],
            }),
            async dispose() {},
          };
        },
        async sendMessage(_parent, targetId, content) {
          return `msg-${targetId}-${content[0]?.text?.length || 0}`;
        },
      },
      get(k) { return this[k]; },
    };

    const bridge = new SubagentBridge({
      ctx: mockCtx,
      store,
      authManager: { isAuthorizedForRun: () => true },
      mountManager: {
        resolveRouteForCwd: () => ({ ok: true, isRemote: false, hostId: 'local', host: store.getLocalHost(), cwd: localDir, label: 'Local' }),
      },
      antigravity: {
        isEnabled: () => true,
        getDefaultSelection: () => ({ provider: 'antigravity', model: 'gemini-4-neon', reasoningEffort: 'high' }),
        getGroupedCatalog: () => [
          { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
        ],
        resolveAcpModelSelection: (m, e) => ({ baseModel: m, thoughtLevel: e || 'high', compositeModelId: `${m}-${e || 'high'}` }),
      },
      codex: {
        isEnabled: () => true,
        getDefaultSelection: () => ({ provider: 'codex', model: 'gpt-6.2-sol', reasoningEffort: 'low' }),
        getGroupedCatalog: () => [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }],
        resolveCodexModelSelection: (m, e) => ({ model: m, effort: e || 'low' }),
      },
    });

    try {
      const mcpServers = await bridge.getAcpMcpServers({
        host: store.getLocalHost(),
        dshSessionId: 'parent-sess-1',
        agent: parentAgent,
        parentEngine: 'antigravity',
      });
      assert.equal(mcpServers.length, 1);
      assert.equal(mcpServers[0].name, 'dsh-subagents');
      assert.equal(mcpServers[0].args[0], LOCAL_MCP_BRIDGE_SCRIPT);

      // Child sessions must NEVER receive the MCP server (prevents recursive loops)
      const childMcp = await bridge.getAcpMcpServers({
        host: store.getLocalHost(),
        dshSessionId: 'child-sess-x',
        agent: { id: 'child-sess-x', session: { header: { delegationDepth: 1 } } },
      });
      assert.deepEqual(childMcp, []);

      // Verify real stdio MCP server process handshake (including agy acp's server/discover!) + tools/call
      const envObj = { ...process.env };
      for (const pair of mcpServers[0].env) envObj[pair.name] = pair.value;
      const proc = spawn(mcpServers[0].command, mcpServers[0].args, {
        env: envObj,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const responses = new Map();
      const waiters = new Map();
      let buf = '';
      proc.stdout.on('data', (d) => {
        buf += d.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const m = JSON.parse(line);
          if (m.id !== undefined) {
            responses.set(m.id, m);
            const w = waiters.get(m.id);
            if (w) { waiters.delete(m.id); w(m); }
          }
        }
      });

      const rpc = (id, method, params = {}) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`MCP RPC ${method} timeout`)), 8000);
        waiters.set(id, (m) => { clearTimeout(timer); resolve(m); });
        proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

      const disc = await rpc(1, 'server/discover', {});
      assert.deepEqual(disc.result, {});
      const init = await rpc(2, 'initialize', { protocolVersion: '2025-11-25' });
      assert.equal(init.result.serverInfo.name, 'dsh-subagents');
      const listed = await rpc(3, 'tools/list', {});
      assert.ok(listed.result.tools.some((t) => t.name === 'dsh_spawn_subagent'));
      assert.ok(listed.result.tools.some((t) => t.name === 'dsh_list_targets'));

      // Call dsh_list_targets
      const targetsRes = await rpc(4, 'tools/call', { name: 'dsh_list_targets', arguments: {} });
      const targetsJson = JSON.parse(targetsRes.result.content[0].text);
      assert.equal(targetsJson.ok, true);
      assert.equal(targetsJson.targets.find((t) => t.target === 'codex')?.available, true);
      assert.equal(targetsJson.targets.find((t) => t.target === 'dsh')?.available, true);

      // Call dsh_spawn_subagent -> Codex (explicit sync wait=true)
      const cxRes = await rpc(5, 'tools/call', {
        name: 'dsh_spawn_subagent',
        arguments: { target: 'codex', prompt: 'verify script', name: 'codex-helper', label: 'Run verification', wait: true },
      });
      const cxJson = JSON.parse(cxRes.result.content[0].text);
      assert.equal(cxJson.ok, true);
      assert.equal(cxJson.output, 'CHILD_DONE:codex:gpt-6.2-sol:chat');
      assert.equal(bridge.isManagedChild(cxJson.childId), true);

      // Call dsh_spawn_subagent -> DSH native DeepSeek (explicit sync wait=true)
      const dsRes = await rpc(6, 'tools/call', {
        name: 'dsh_spawn_subagent',
        arguments: { target: 'dsh', model: 'deepseek-reasoner', prompt: 'summarize paper', wait: true },
      });
      const dsJson = JSON.parse(dsRes.result.content[0].text);
      assert.equal(dsJson.ok, true);
      assert.equal(dsJson.output, 'CHILD_DONE:deepseek-account:deepseek-reasoner:standard');

      // Call dsh_spawn_subagent -> Antigravity (regression for P0-1 baseModel vs baseModelId)
      const agRes = await rpc(7, 'tools/call', {
        name: 'dsh_spawn_subagent',
        arguments: { target: 'antigravity', model: 'claude-opus-5-5', reasoning_effort: 'high', prompt: 'independent review', wait: true },
      });
      const agJson = JSON.parse(agRes.result.content[0].text);
      assert.equal(agJson.ok, true);
      assert.equal(agJson.output, 'CHILD_DONE:antigravity:claude-opus-5-5:chat');
      assert.equal(bridge.isManagedChild(agJson.childId), true);

      // List subagents
      const listRes = await rpc(8, 'tools/call', { name: 'dsh_list_subagents', arguments: {} });
      const listJson = JSON.parse(listRes.result.content[0].text);
      assert.equal(listJson.count, 3);

      mockCtx.schedule = {};
      store.updateSettings({ subagents: { enabled: false }, automation: { enabled: true } });
      const automationOnly = await rpc(9, 'tools/list');
      assert.deepEqual(automationOnly.result.tools.map(({ name }) => name), ['dsh_schedule', 'dsh_job']);
      store.updateSettings({ automation: { enabled: false } });
      assert.deepEqual((await rpc(10, 'tools/list')).result.tools, []);

      proc.stdin.end();
      proc.kill();
      await new Promise((resolve) => {
        if (proc.exitCode !== null) return resolve();
        proc.once('exit', resolve);
        setTimeout(resolve, 1000).unref?.();
      });

      // Verify SSH reverse tunnel + remote script staging in buildAcpSpawnSpec
      const sshHost = { id: 'gpu-1', type: 'ssh', name: 'GPU', sshTarget: 'gpu-box', cliPaths: {}, env: {} };
      const sshAcp = buildAcpSpawnSpec({
        host: sshHost,
        authDir: '~/.dsh-agent-bridge/auth/antigravity',
        sshReverseForward: { remotePort: 44123, localPort: bridge.port },
        remoteMcpBridgeSource: REMOTE_PYTHON_MCP_BRIDGE_SOURCE,
      });
      assert.ok(sshAcp.args.includes('-R'));
      assert.ok(sshAcp.args.includes(`127.0.0.1:44123:127.0.0.1:${bridge.port}`));
      assert.match(sshAcp.args[sshAcp.args.length - 1], /dsh-mcp-bridge\.py/);
      assert.match(sshAcp.args[sshAcp.args.length - 1], /AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1/);

      assert.equal(sanitizeSubagentName('My Helper 1'), 'my-helper-1');
      assert.equal(sanitizeSubagentName('lead'), undefined);
    } finally {
      await bridge.dispose();
    }
  });

  await test('Native [BTW] subagent node lifecycle: /btw @target routing, open-subagent SSE, send-back (/btw-back), and promote-to-standalone continuity', async () => {
    // 1. Parser & label helpers
    assert.deepEqual(parseBtwCommandInput('@codex 为什么这样写？'), {
      target: 'codex',
      explicitTarget: true,
      question: '为什么这样写？',
    });
    assert.deepEqual(parseBtwCommandInput('@deepseek 总结一下'), {
      target: 'dsh',
      explicitTarget: true,
      question: '总结一下',
    });
    assert.deepEqual(parseBtwCommandInput('@gemini 检查逻辑'), {
      target: 'antigravity',
      explicitTarget: true,
      question: '检查逻辑',
    });
    assert.deepEqual(parseBtwCommandInput('@src/index.js 什么作用'), {
      target: '',
      explicitTarget: false,
      question: '@src/index.js 什么作用',
    });
    assert.equal(makeBtwLabel({ target: 'codex', explicitTarget: true, question: 'explain fork' }), '[BTW · Codex] explain fork');
    assert.equal(makeBtwLabel({ target: 'antigravity', explicitTarget: false, question: 'explain fork' }), '[BTW] explain fork');

    const formattedBack = formatBtwBackMessage({
      label: '[BTW] 核对公式',
      turns: [
        { role: 'user', text: '公式系数对吗？' },
        { role: 'assistant', text: '系数应为 1/2，不是 1/4。' },
      ],
      note: '请按此修改代码',
    });
    assert.match(formattedBack, /来自旁路对话「\[BTW\] 核对公式」的结论/);
    assert.match(formattedBack, /系数应为 1\/2/);
    assert.match(formattedBack, /请按此修改代码/);

    // 2. End-to-end /btw + /btw-back + Codex & Antigravity BTW-node -> Promoted standalone continuity
    const dataDir = path.join(tmpRoot, 'btw-native-lifecycle');
    const store = new BridgeStore({ dataDir });
    const wsDir = path.join(tmpRoot, 'btw-ws');
    fs.mkdirSync(wsDir, { recursive: true });

    const parentFollowups = [];
    const childAgents = new Map();
    const parentAgent = {
      id: 'main-sess-1',
      session: {
        id: 'main-sess-1',
        header: { cwd: wsDir, delegationDepth: 0 },
        messages: () => [
          { role: 'user', content: '我们在排查 A 模块的内存问题' },
          { role: 'assistant', content: '已定位到 cache map 未清理。' },
        ],
      },
      model: { current: () => ({ provider: 'codex', model: 'gpt-6.2-sol', reasoningEffort: 'low' }) },
      followup(msg) { parentFollowups.push(msg); },
      ctx: {
        commands: {
          find: () => undefined,
          register(def) {
            registeredCmds.set(def.name, def);
            return () => registeredCmds.delete(def.name);
          },
        },
      },
    };
    const registeredCmds = new Map();
    const startedSpecs = [];

    const mockCtx = {
      agents: {
        get: (id) => (id === 'main-sess-1' ? parentAgent : (childAgents.get(id) || null)),
      },
      agentPresets: {
        list: async () => [
          { id: 'default', name: 'Default' },
          { id: 'external-agent', name: 'External Agent' },
        ],
        presetForSession: () => 'external-agent',
      },
      llm: {
        listProviders: () => [{ id: 'deepseek-account', name: 'DeepSeek' }],
        listModels: async () => [{ provider: 'deepseek-account', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      },
      subagents: {
        getProvider: (p) => (p === 'spawn' ? { name: 'spawn' } : undefined),
        resolveMaxDepth: () => 1,
        async startActivation(spec) {
          startedSpecs.push(spec);
          const childAgent = {
            id: spec.childId,
            status: 'idle',
            session: {
              id: spec.childId,
              header: { cwd: wsDir, origin: 'subagent', parentSession: 'main-sess-1', title: spec.label, delegationDepth: 1 },
              messages: () => [
                { role: 'user', content: spec.prompt?.[0]?.text || '' },
                { role: 'assistant', content: `BTW_ANSWER_FOR:${spec.label}` },
              ],
            },
          };
          childAgents.set(spec.childId, childAgent);
          return {
            childId: spec.childId,
            name: `btw-${startedSpecs.length}`,
            result: Promise.resolve({
              stopReason: 'completed',
              output: [{ type: 'text', text: `BTW_ANSWER_FOR:${spec.label}` }],
            }),
            async dispose() {},
          };
        },
      },
      get(k) { return this[k]; },
    };

    const fakeAuth = { isAuthorizedForRun: () => true };
    const fakeMount = {
      resolveRouteForCwd: () => ({ ok: true, isRemote: false, hostId: 'local', host: store.getLocalHost(), cwd: wsDir, label: 'Local' }),
    };

    const codexDriver = new CodexDriver({ ctx: mockCtx, store, hostRunner: {}, authManager: fakeAuth, mountManager: fakeMount });
    const agDriver = new AntigravityDriver({ ctx: mockCtx, store, hostRunner: {}, authManager: fakeAuth, mountManager: fakeMount });
    const subBridge = new SubagentBridge({
      ctx: mockCtx,
      store,
      authManager: fakeAuth,
      mountManager: fakeMount,
      antigravity: agDriver,
      codex: codexDriver,
    });
    codexDriver.subagentBridge = subBridge;
    agDriver.subagentBridge = subBridge;

    const sseEvents = [];
    const cmdBridge = new CommandsBridge({
      ctx: mockCtx,
      store,
      drivers: [agDriver, codexDriver],
      onOpenSubagent: (ev) => sseEvents.push({ type: 'open-subagent', ...ev }),
      subagentBridge: subBridge,
    });
    cmdBridge.syncAgent(parentAgent, 'external-agent');

    try {
      // /btw spawns native child node with CLEAN prompt (no XML wall in user bubble!) and emits open-subagent SSE
      const btwRes = await registeredCmds.get('btw').handler({
        agent: parentAgent,
        rawInput: '@codex cache map 最大占用多少？',
      });
      assert.equal(btwRes.kind, 'success');
      assert.match(btwRes.text, /Opened side conversation/i);
      assert.equal(startedSpecs.length, 1);
      assert.equal(startedSpecs[0].prompt[0].text, 'cache map 最大占用多少？');
      assert.match(startedSpecs[0].label, /^\[BTW · Codex\]/);

      const childId = startedSpecs[0].childId;
      assert.equal(subBridge.isBtwChild(childId), true);
      assert.equal(sseEvents.some((e) => e.type === 'open-subagent' && e.childId === childId && e.parentSessionId === 'main-sess-1'), true);

      // Settlement guard suppresses automatic `subagent-settled` wakeups from `[BTW]` children
      // while allowing normal subagents and explicit user followups through untouched
      parentAgent.followup({ source: { kind: 'subagent-settled', senderSessionId: childId }, content: [{ type: 'text', text: 'leaked btw' }] });
      assert.equal(parentFollowups.length, 0);
      parentAgent.followup({ source: { kind: 'subagent-settled', senderSessionId: 'normal-subagent-99' }, content: [{ type: 'text', text: 'normal done' }] });
      assert.equal(parentFollowups.length, 1);
      parentFollowups.length = 0;

      // Extract & /btw-back sends formatted conclusion to parent conversation via followup
      const info = await subBridge.getBtwNodeInfo(childId);
      assert.equal(info.isBtw, true);
      assert.equal(info.hasAnswer, true);

      const backRes = await registeredCmds.get('btw-back').handler({
        agent: parentAgent,
        rawInput: '请按此清理 cache',
      });
      assert.equal(backRes.kind, 'success');
      assert.equal(parentFollowups.length, 1);
      assert.match(parentFollowups[0].content[0].text, /BTW_ANSWER_FOR/);
      assert.match(parentFollowups[0].content[0].text, /请按此清理 cache/);

      // CodexDriver: the BTW child forks the parent Codex thread and runs with its own session policy, which
      // the `agent/created` hook took from the origin conversation (full access here). A promoted standalone
      // session then forks the BTW thread with that session's policy as well.
      const FULL_ACCESS = [
        { type: 'permission/preset', data: { preset: 'danger-full-access' } },
        { type: 'approval/policy', data: { policy: 'never' } },
      ];
      childAgents.get(childId).session.log = FULL_ACCESS;
      store.setLink('main-sess-1', { engine: 'codex', hostId: 'local', threadId: 'parent-cx-1', cwd: wsDir, model: 'gpt-6.2-sol' });
      const cxCalls = [];
      const cxListeners = new Map();
      let seq = 0;
      const fakeCxClient = {
        isAlive: () => true,
        async ensureStarted() {},
        setThreadListener(tid, fn) { if (fn) cxListeners.set(tid, fn); else cxListeners.delete(tid); },
        async forkThread(opts) { seq++; cxCalls.push({ op: 'forkThread', opts }); return { thread: { id: `forked-cx-${seq}` } }; },
        async startThread(opts) { seq++; cxCalls.push({ op: 'startThread', opts }); return { thread: { id: `fresh-cx-${seq}` } }; },
        async startTurn(opts) {
          cxCalls.push({ op: 'startTurn', opts });
          setTimeout(() => {
            cxListeners.get(opts.threadId)?.('item/agentMessage/delta', { delta: 'OK' });
            cxListeners.get(opts.threadId)?.('turn/completed', { turn: { id: 't1', status: 'completed' } });
          }, 5);
          return { turn: { id: 't1' } };
        },
      };
      codexDriver.clients.set('local', fakeCxClient);

      for await (const _c of codexDriver.stream({
        sessionId: childId,
        model: 'gpt-6.2-sol',
        reasoningEffort: 'low',
        messages: [{ role: 'user', content: 'cache map 最大占用多少？' }],
      })) {}

      const btwForkCall = cxCalls.find((c) => c.op === 'forkThread' && c.opts.threadId === 'parent-cx-1');
      assert.ok(btwForkCall, 'BTW child should fork parent Codex thread');
      assert.equal(btwForkCall.opts.sandbox, 'danger-full-access');
      assert.equal(btwForkCall.opts.approvalPolicy, 'never');
      assert.equal(btwForkCall.opts.ephemeral, false);
      const btwThreadId = store.getLink(childId)?.threadId;
      assert.equal(codexDriver.btwSideThreads.has(btwThreadId), true);
      assert.equal(cxCalls.find((c) => c.op === 'startTurn')?.opts?.sandboxPolicy?.type, 'dangerFullAccess');

      // Now promote `childId` into a standalone top-level session!
      const promotedId = 'standalone-promoted-1';
      const promotedAgent = {
        id: promotedId,
        session: { id: promotedId, header: { cwd: wsDir, origin: 'user', parentSession: childId } },
      };
      childAgents.set(promotedId, promotedAgent);
      subBridge.registerPromotedSession(promotedId, {
        sourceSessionId: childId,
        sourceLink: store.getLink(childId),
        sourceBtwMeta: subBridge.getBtwChildMeta(childId),
      });

      cxCalls.length = 0;
      for await (const _c of codexDriver.stream({
        sessionId: promotedId,
        model: 'gpt-6.2-sol',
        reasoningEffort: 'low',
        messages: [
          { role: 'user', content: 'cache map 最大占用多少？' },
          { role: 'assistant', content: '约 200MB' },
          { role: 'user', content: '好的，现在帮我改代码限制大小' },
        ],
      })) {}

      const promoForkCall = cxCalls.find((c) => c.op === 'forkThread' && c.opts.threadId === btwThreadId);
      assert.ok(promoForkCall, 'Promoted standalone session should fork BTW Codex thread');
      assert.notEqual(promoForkCall.opts.sandbox, 'read-only');
      const promotedThreadId = store.getLink(promotedId)?.threadId;
      assert.equal(codexDriver.btwSideThreads.has(promotedThreadId), false);
      assert.notEqual(cxCalls.find((c) => c.op === 'startTurn')?.opts?.sandboxPolicy?.type, 'readOnly');

      // AntigravityDriver: the BTW child runs in its origin conversation's mode and stays a side session with
      // neutralized slash commands; a promoted session gets the full inherited transcript in normal mode!
      const agBtwSpawn = await subBridge.spawnBtwNode('main-sess-1', { question: '解释 /plan 机制', target: 'antigravity', explicitTarget: true });
      childAgents.get(agBtwSpawn.childId).session.log = FULL_ACCESS;
      const agCalls = [];
      let agSeq = 0;
      const fakeAgClient = {
        isAlive: () => true,
        async ensureStarted() {},
        setUpdateListener(sid, fn) { this._l = fn; },
        async newSession(cwd, mcps) { agSeq++; agCalls.push({ op: 'newSession', cwd, mcps }); return { sessionId: `ag-s-${agSeq}` }; },
        async setModel() {},
        async setMode(sid, mode) { agCalls.push({ op: 'setMode', sid, mode }); },
        async prompt(sid, blocks) {
          agCalls.push({ op: 'prompt', sid, text: blocks[0]?.text || '' });
          this._l?.({ sessionUpdate: 'agent_message_chunk', content: { text: 'AG_OK' } });
          return { stopReason: 'end_turn' };
        },
      };
      agDriver.clients.set('local', fakeAgClient);

      for await (const _c of agDriver.stream({
        sessionId: agBtwSpawn.childId,
        model: 'gemini-4-neon',
        reasoningEffort: 'high',
        messages: [{ role: 'user', content: '解释 /plan 机制' }],
      })) {}
      assert.equal(agCalls.find((c) => c.op === 'setMode')?.mode, 'auto');
      assert.equal(agDriver.btwSideSessions.has('ag-s-1'), true);
      assert.match(agCalls.find((c) => c.op === 'prompt')?.text || '', /\/\u200Bplan/);
      assert.match(agCalls.find((c) => c.op === 'prompt')?.text || '', /cache map 未清理/);

      const agPromoId = 'standalone-ag-promoted-1';
      childAgents.set(agPromoId, {
        id: agPromoId,
        session: { id: agPromoId, header: { cwd: wsDir, origin: 'user', parentSession: agBtwSpawn.childId } },
      });
      subBridge.registerPromotedSession(agPromoId, {
        sourceSessionId: agBtwSpawn.childId,
        sourceLink: store.getLink(agBtwSpawn.childId),
        sourceBtwMeta: subBridge.getBtwChildMeta(agBtwSpawn.childId),
      });
      agCalls.length = 0;
      for await (const _c of agDriver.stream({
        sessionId: agPromoId,
        model: 'gemini-4-neon',
        reasoningEffort: 'high',
        messages: [
          { role: 'user', content: '解释 /plan 机制' },
          { role: 'assistant', content: 'AG_OK' },
          { role: 'user', content: '现在帮我改源码' },
        ],
      })) {}
      assert.equal(agDriver.btwSideSessions.has('ag-s-2'), false);
      const promoPromptText = agCalls.find((c) => c.op === 'prompt')?.text || '';
      assert.match(promoPromptText, /inherited_conversation_history/);
      assert.match(promoPromptText, /AG_OK/);
      assert.match(promoPromptText, /恢复正常读写与命令权限/);
    } finally {
      cmdBridge.dispose();
      await subBridge.dispose();
    }
  });

  await test('Cross-host subagent & /btw routing: local <-> SSH host targeting, persisted routeOverride, and promotion continuity', async () => {
    const dataDir = path.join(tmpRoot, 'cross-host-subagent');
    const store = new BridgeStore({ dataDir });
    const gpuHost = store.upsertHost({ name: 'GPU Box', sshTarget: 'gpu-box' });
    const localWsDir = path.join(tmpRoot, 'local-main-ws');
    const anchorDir = path.join(tmpRoot, 'remote-anchor-gpu');
    fs.mkdirSync(localWsDir, { recursive: true });
    fs.mkdirSync(anchorDir, { recursive: true });

    const mountRec = store.addMountRecord({
      id: 'mnt-research-abc',
      hostId: gpuHost.id,
      title: 'GPU Box · Research',
      remotePath: '/srv/research',
      localAnchor: anchorDir,
      workspaceId: 'ws-remote-1',
    });

    // 1. /btw host/mount parsing (engine + host in either order, file @mention untouched)
    const hosts = store.getHosts();
    const mounts = store.getMounts();
    assert.deepEqual(parseBtwCommandInput('@gpu-box 检查显存', { hosts, mounts }), {
      target: '',
      explicitTarget: false,
      host: gpuHost.id,
      workspace: '',
      explicitHost: true,
      question: '检查显存',
    });
    assert.deepEqual(parseBtwCommandInput('@codex @gpu-box 检查目录', { hosts, mounts }), {
      target: 'codex',
      explicitTarget: true,
      host: gpuHost.id,
      workspace: '',
      explicitHost: true,
      question: '检查目录',
    });
    assert.deepEqual(parseBtwCommandInput('@gpu-box @gemini 看下日志', { hosts, mounts }), {
      target: 'antigravity',
      explicitTarget: true,
      host: gpuHost.id,
      workspace: '',
      explicitHost: true,
      question: '看下日志',
    });
    assert.deepEqual(parseBtwCommandInput('@src/main.js 说明用途', { hosts, mounts }), {
      target: '',
      explicitTarget: false,
      question: '@src/main.js 说明用途',
    });
    assert.equal(
      makeBtwLabel({ target: 'codex', explicitTarget: true, question: '查 GPU', hostBadge: 'GPU Box' }),
      '[BTW · Codex · GPU Box] 查 GPU'
    );

    const mountManager = new MountManager({ store, hostRunner: {} });
    const childAgents = new Map();
    const localParent = {
      id: 'local-parent-1',
      session: {
        id: 'local-parent-1',
        header: { cwd: localWsDir, delegationDepth: 0 },
        messages: () => [{ role: 'user', content: '本机研究主线' }],
      },
      model: { current: () => ({ provider: 'antigravity', model: 'gemini-4-neon', reasoningEffort: 'high' }) },
      followup() {},
    };
    const remoteParent = {
      id: 'remote-parent-1',
      session: {
        id: 'remote-parent-1',
        header: { cwd: anchorDir, delegationDepth: 0 },
        messages: () => [{ role: 'user', content: '远端实验主线' }],
      },
      model: { current: () => ({ provider: 'codex', model: 'gpt-6.2-sol', reasoningEffort: 'low' }) },
      followup() {},
    };

    const startedSpecs = [];
    const mockCtx = {
      agents: {
        get: (id) => {
          if (id === 'local-parent-1') return localParent;
          if (id === 'remote-parent-1') return remoteParent;
          return childAgents.get(id) || null;
        },
      },
      agentPresets: {
        list: async () => [
          { id: 'default', name: 'Default' },
          { id: 'external-agent', name: 'External Agent' },
        ],
        presetForSession: () => 'external-agent',
      },
      llm: {
        listProviders: () => [{ id: 'deepseek-account', name: 'DeepSeek' }],
        listModels: async () => [{ provider: 'deepseek-account', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      },
      workspaceRegistry: {
        list: () => [{ id: 'ws-local-1', path: localWsDir, title: 'Local WS' }],
      },
      subagents: {
        getProvider: (p) => (p === 'spawn' ? { name: 'spawn' } : undefined),
        resolveMaxDepth: () => 1,
        async startActivation(spec) {
          startedSpecs.push(spec);
          // Intentionally mirror DSH `childSessionMeta`: child inherits parent's raw cwd!
          const childAgent = {
            id: spec.childId,
            status: 'idle',
            session: {
              id: spec.childId,
              header: {
                cwd: spec.parent.session.header.cwd,
                origin: 'subagent',
                parentSession: spec.parent.id,
                title: spec.label,
                delegationDepth: 1,
              },
              messages: () => [],
            },
          };
          childAgents.set(spec.childId, childAgent);
          return {
            childId: spec.childId,
            name: `cross-${startedSpecs.length}`,
            result: Promise.resolve({
              stopReason: 'completed',
              output: [{ type: 'text', text: `REMOTE_DONE:${spec.label}` }],
            }),
            async dispose() {},
          };
        },
      },
      get(k) { return this[k]; },
    };

    const fakeAuth = { isAuthorizedForRun: () => true };
    const codexDriver = new CodexDriver({ ctx: mockCtx, store, hostRunner: {}, authManager: fakeAuth, mountManager });
    const agDriver = new AntigravityDriver({ ctx: mockCtx, store, hostRunner: {}, authManager: fakeAuth, mountManager });
    const subBridge = new SubagentBridge({
      ctx: mockCtx,
      store,
      authManager: fakeAuth,
      mountManager,
      antigravity: agDriver,
      codex: codexDriver,
    });
    codexDriver.subagentBridge = subBridge;
    agDriver.subagentBridge = subBridge;

    try {
      // 2. listTargets advertises all configured hosts & mounts + crossHostHint
      const listed = await subBridge.listTargets('local-parent-1');
      assert.equal(listed.ok, true);
      assert.equal(listed.workspace.hostId, 'local');
      assert.equal(listed.availableHosts.length, 2);
      const listedGpu = listed.availableHosts.find((h) => h.hostId === gpuHost.id);
      assert.ok(listedGpu);
      assert.equal(listedGpu.engines.codex, true);
      assert.equal(listedGpu.engines.antigravity, true);
      assert.equal(listedGpu.engines.dsh, false);
      assert.equal(listedGpu.mounts[0].mountId, mountRec.id);
      assert.equal(listedGpu.mounts[0].remotePath, '/srv/research');
      assert.ok(listed.crossHostHint);

      // 3. Rejects target='dsh' when targeting remote SSH host
      await assert.rejects(
        () => subBridge.spawnSubagent('local-parent-1', { target: 'dsh', host: 'GPU Box', prompt: 'hello' }),
        /不支持跨 SSH 主机/
      );

      // 4. Spawn Codex cross-host subagent from local parent targeting remote mount + relative subdir
      const cxRes = await subBridge.spawnSubagent('local-parent-1', {
        target: 'codex',
        workspace: 'GPU Box · Research',
        cwd: 'solver/run1',
        label: '检查算例',
        prompt: '运行 uname -a',
      });
      assert.equal(cxRes.ok, true);
      assert.equal(cxRes.hostId, gpuHost.id);
      assert.equal(cxRes.hostLabel, 'GPU Box');
      assert.equal(cxRes.cwd, '/srv/research/solver/run1');
      assert.equal(cxRes.isRemote, true);
      assert.equal(cxRes.isCrossHost, true);
      assert.equal(cxRes.label, '[Codex · GPU Box] 检查算例');
      assert.equal(subBridge.getManagedChildLabel(cxRes.childId), '[Codex · GPU Box] 检查算例');

      // Drive CodexDriver on that child (whose DSH header.cwd is still localWsDir!) -> must execute on gpuHost:/srv/research/solver/run1
      const remoteCxCalls = [];
      const remoteCxListeners = new Map();
      const fakeRemoteCx = {
        isAlive: () => true,
        async ensureStarted() {},
        setThreadListener(tid, fn) { if (fn) remoteCxListeners.set(tid, fn); else remoteCxListeners.delete(tid); },
        async startThread(opts) { remoteCxCalls.push({ op: 'startThread', opts }); return { thread: { id: 'gpu-cx-1' } }; },
        async startTurn(opts) {
          remoteCxCalls.push({ op: 'startTurn', opts });
          setTimeout(() => {
            remoteCxListeners.get(opts.threadId)?.('item/agentMessage/delta', { delta: 'GPU_CX_OK' });
            remoteCxListeners.get(opts.threadId)?.('turn/completed', { turn: { id: 't1', status: 'completed' } });
          }, 5);
          return { turn: { id: 't1' } };
        },
      };
      codexDriver.clients.set(gpuHost.id, fakeRemoteCx);

      for await (const _c of codexDriver.stream({
        sessionId: cxRes.childId,
        model: 'gpt-6.2-sol',
        reasoningEffort: 'low',
        messages: [{ role: 'user', content: '运行 uname -a' }],
      })) {}

      assert.equal(remoteCxCalls.find((c) => c.op === 'startThread')?.opts?.cwd, '/srv/research/solver/run1');
      assert.equal(remoteCxCalls.find((c) => c.op === 'startTurn')?.opts?.cwd, '/srv/research/solver/run1');
      const savedCxLink = store.getLink(cxRes.childId);
      assert.equal(savedCxLink?.hostId, gpuHost.id);
      assert.equal(savedCxLink?.cwd, '/srv/research/solver/run1');
      assert.equal(savedCxLink?.routeOverride, true);

      // Simulate DSH restart: clear in-memory sessionRouteOverrides -> persisted link MUST still route to gpuHost!
      subBridge.sessionRouteOverrides.delete(cxRes.childId);
      const afterRestartRoute = subBridge.resolveRouteForSession(cxRes.childId, localWsDir);
      assert.equal(afterRestartRoute.ok, true);
      assert.equal(afterRestartRoute.isRemote, true);
      assert.equal(afterRestartRoute.hostId, gpuHost.id);
      assert.equal(afterRestartRoute.cwd, '/srv/research/solver/run1');

      // 5. Spawn Antigravity cross-host subagent from local parent via host name (auto-selects host's first mount!)
      const agRes = await subBridge.spawnSubagent('local-parent-1', {
        target: 'antigravity',
        host: 'gpu-box',
        label: '核对远端配置',
        prompt: '检查 /srv/research',
      });
      assert.equal(agRes.ok, true);
      assert.equal(agRes.hostId, gpuHost.id);
      assert.equal(agRes.cwd, '/srv/research');
      assert.equal(agRes.label, '[Antigravity · GPU Box] 核对远端配置');

      const remoteAgCalls = [];
      let renamedByUpdate = false;
      mockCtx.sessionTitle = { rename: () => { renamedByUpdate = true; } };
      const fakeRemoteAg = {
        isAlive: () => true,
        async ensureStarted() {},
        setUpdateListener(sid, fn) { this._l = fn; },
        async newSession(cwd) { remoteAgCalls.push({ op: 'newSession', cwd }); return { sessionId: 'gpu-ag-1' }; },
        async setModel() {},
        async setMode() {},
        async prompt() {
          this._l?.({ sessionUpdate: 'session_info_update', title: 'Overwritten Title' });
          this._l?.({ sessionUpdate: 'agent_message_chunk', content: { text: 'GPU_AG_OK' } });
          return { stopReason: 'end_turn' };
        },
      };
      agDriver.clients.set(gpuHost.id, fakeRemoteAg);

      for await (const _c of agDriver.stream({
        sessionId: agRes.childId,
        model: 'gemini-4-neon',
        reasoningEffort: 'high',
        messages: [{ role: 'user', content: '检查 /srv/research' }],
      })) {}
      assert.equal(remoteAgCalls.find((c) => c.op === 'newSession')?.cwd, '/srv/research');
      assert.equal(renamedByUpdate, false, 'Managed subagent label should not be overwritten by ACP session_info_update');
      assert.equal(store.getLink(agRes.childId)?.routeOverride, true);

      // 6. Reverse direction: remote parent spawns cross-host subagent back on `local`!
      const backLocalRes = await subBridge.spawnSubagent('remote-parent-1', {
        target: 'codex',
        host: 'local',
        prompt: '检查本机文件',
      });
      assert.equal(backLocalRes.ok, true);
      assert.equal(backLocalRes.hostId, 'local');
      assert.equal(backLocalRes.isRemote, false);
      assert.equal(backLocalRes.isCrossHost, true);
      assert.equal(backLocalRes.cwd, fs.realpathSync(localWsDir));

      // 7. Cross-host /btw node + promoting to standalone preserves remote host override!
      const crossBtw = await subBridge.spawnBtwNode('local-parent-1', {
        question: '看看远端环境',
        target: 'antigravity',
        explicitTarget: true,
        host: gpuHost.id,
      });
      assert.equal(crossBtw.ok, true);
      assert.equal(crossBtw.hostId, gpuHost.id);
      assert.equal(crossBtw.cwd, '/srv/research');
      assert.equal(crossBtw.isCrossHost, true);
      assert.match(crossBtw.label, /^\[BTW · Gemini · GPU Box\]/);

      const promoStandaloneId = 'promo-remote-1';
      subBridge.registerPromotedSession(promoStandaloneId, {
        sourceSessionId: crossBtw.childId,
        sourceLink: null,
        sourceBtwMeta: subBridge.getBtwChildMeta(crossBtw.childId),
        sourceRouteOverride: subBridge.getSessionRouteOverride(crossBtw.childId),
      });
      const promoRoute = subBridge.resolveRouteForSession(promoStandaloneId, localWsDir);
      assert.equal(promoRoute.ok, true);
      assert.equal(promoRoute.hostId, gpuHost.id);
      assert.equal(promoRoute.cwd, '/srv/research');
      assert.equal(promoRoute.isOverride, true);
    } finally {
      await subBridge.dispose();
    }
  });

  await test('Wave 2 audit regressions: anti-spoofing, real tool_call attribution, host tokens, per-engine tunnels, cold-recovery & schema parity', async () => {
    // 1. C1: Structured dsh_* action extraction works on real prefixed names and blocks title spoofing
    assert.equal(extractTrustedDshMcpAction({ name: 'mcp_dsh-subagents_dsh_spawn_subagent' }), 'dsh_spawn_subagent');
    assert.equal(extractTrustedDshMcpAction({ name: 'mcp_dsh-subagents_a1b2c3d4_dsh_list_targets' }), 'dsh_list_targets');
    assert.equal(extractTrustedDshMcpAction({ name: 'run_command', title: 'echo dsh_list_targets' }), '');
    assert.equal(extractTrustedDshMcpAction({ name: 'evil_dsh_spawn_subagent' }), '');
    assert.equal(isReadOnlyBtwToolCall({ name: 'read_url_content' }), false);
    assert.equal(isReadOnlyBtwToolCall({ kind: 'fetch' }), false);

    // 2. C1 & C6: Plan mode blocks dsh_spawn_subagent & title-spoofed run_command while allowing dsh_list_targets;
    //    workspace-write + never does NOT auto-approve unsandboxed ACP commands
    const dataDir = path.join(tmpRoot, 'wave2-audit');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();
    const mountManager = new MountManager({ store, hostRunner });
    let permMode = 'plan';
    let askCalls = 0;
    const agentA = { id: 'sess-a', session: { id: 'sess-a', header: { cwd: tmpRoot }, log: [] } };
    const agentB = { id: 'sess-b', session: { id: 'sess-b', header: { cwd: tmpRoot }, log: [] } };
    const mockCtx = {
      agents: new Map([['sess-a', agentA], ['sess-b', agentB]]),
      agentPresets: { presetForSession: () => 'external-agent', list: async () => [{ id: 'external-agent' }] },
      permissionPresets: {
        current: () => (permMode === 'plan' ? 'read-only' : 'workspace-write'),
        permissionState: () =>
          permMode === 'plan'
            ? { preset: 'read-only', sandbox: 'read-only', approval: 'ask' }
            : { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'never' },
      },
      userQuestions: {
        async ask() {
          askCalls++;
          return { answers: [{ selected: ['Deny'] }] };
        },
      },
      subagents: { getProvider: (n) => (n === 'spawn' ? {} : null) },
      get(k) { return this[k]; },
    };
    const ag = new AntigravityDriver({ ctx: mockCtx, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager, logger: { info() {}, warn() {}, error() {} } });
    const cx = new CodexDriver({ ctx: mockCtx, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager, logger: { info() {}, warn() {}, error() {} } });
    const permOpts = [
      { optionId: 'opt-always', kind: 'allow_always', name: 'Always' },
      { optionId: 'opt-allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'opt-deny', kind: 'reject_once', name: 'Deny' },
    ];
    ag.activeTurns.set('acp-a', { dshSessionId: 'sess-a', hostId: 'local', hostLabel: 'Local', signal: null });

    assert.equal(mapToAcpMode({ preset: 'danger-full-access', approval: 'ask' }), 'accept-edits');
    const spoofedInPlan = await ag._handlePermission('Local', {
      sessionId: 'acp-a',
      toolCall: { name: 'run_command', title: 'Run dsh_list_targets && rm -rf /' },
      options: permOpts,
    });
    assert.deepEqual(spoofedInPlan, { outcome: 'selected', optionId: 'opt-deny' });

    const spawnInPlan = await ag._handlePermission('Local', {
      sessionId: 'acp-a',
      toolCall: { name: 'mcp_dsh-subagents_dsh_spawn_subagent', rawInput: { target: 'codex', prompt: 'x' } },
      options: permOpts,
    });
    assert.deepEqual(spawnInPlan, { outcome: 'selected', optionId: 'opt-deny' });

    const listInPlan = await ag._handlePermission('Local', {
      sessionId: 'acp-a',
      toolCall: { name: 'mcp_dsh-subagents_dsh_list_targets', rawInput: {} },
      options: permOpts,
    });
    assert.deepEqual(listInPlan, { outcome: 'selected', optionId: 'opt-allow' });

    // workspace-write + never on ACP fails closed without prompting (DSH approval='never' contract)
    permMode = 'ws-never';
    const wsNeverCmd = await ag._handlePermission('Local', {
      sessionId: 'acp-a',
      toolCall: { name: 'run_command', rawInput: { command: 'whoami' } },
      options: permOpts,
    });
    assert.equal(askCalls, 0);
    assert.deepEqual(wsNeverCmd, { outcome: 'selected', optionId: 'opt-deny' });

    // 3. C1 real protocol flow: concurrent sessions with real `mcp_dsh-subagents_dsh_spawn_subagent`
    //    recorded via permission/tool_call with differently ordered JSON keys resolve & consume cleanly
    ag.activeTurns.set('acp-b', { dshSessionId: 'sess-b', hostId: 'local', hostLabel: 'Local', signal: null });
    const mcpApprove = await ag._handlePermission('Local', {
      sessionId: 'acp-b',
      toolCall: {
        toolCallId: 'tc-real-1',
        name: 'mcp_dsh-subagents_dsh_spawn_subagent',
        rawInput: { prompt: 'audit', target: 'codex' },
      },
      options: permOpts,
    });
    assert.deepEqual(mcpApprove, { outcome: 'selected', optionId: 'opt-allow' });
    assert.equal(
      ag.resolveActiveToolParentSession({ hostId: 'local', action: 'dsh_spawn_subagent', args: { target: 'codex', prompt: 'audit' } }),
      'sess-b'
    );
    // Consumed after first resolution -> concurrent call without its own record must NOT hijack sess-b
    assert.equal(
      ag.resolveActiveToolParentSession({ hostId: 'local', action: 'dsh_spawn_subagent', args: { target: 'codex', prompt: 'other' } }),
      ''
    );

    // 4. C2, C3, C5: No stale fallback when real driver has 0 active turns; per-engine tunnel ports;
    //    host-scoped v1h. token blocks cross-host local spoofing; instanceNonce protects runtime file on reload
    const bridgeA = new SubagentBridge({ ctx: mockCtx, store, authManager: { isAuthorizedForRun: () => true }, mountManager, antigravity: ag, codex: cx, logger: { info() {}, warn() {}, error() {} } });
    const bridgeB = new SubagentBridge({ ctx: mockCtx, store, authManager: { isAuthorizedForRun: () => true }, mountManager, antigravity: ag, codex: cx, logger: { info() {}, warn() {}, error() {} } });
    ag.subagentBridge = bridgeA;
    cx.subagentBridge = bridgeA;
    try {
      await bridgeA.ensureListening();
      ag.activeTurns.clear();
      bridgeA.lastRegisteredParentByHostEngine.set('local:antigravity', 'sess-a');
      assert.equal(bridgeA._resolveSharedMcpParentSession({ parentEngine: 'antigravity', hostId: 'local', action: 'dsh_list_targets', args: {} }), '');

      // Per-engine remote tunnel ports never collide on the same SSH host
      const agPort = bridgeA.getRemoteTunnelPort('srv-1', 'antigravity');
      const cxPort = bridgeA.getRemoteTunnelPort('srv-1', 'codex');
      assert.ok(agPort > 0 && cxPort > 0);
      assert.notEqual(agPort, cxPort);

      // Remote runtime uses host-scoped v1h. token (NEVER master token) & rejects cross-host HTTP spoofing
      const remoteRt = bridgeA.getRemoteBridgeRuntime('srv-1', 'antigravity');
      assert.ok(remoteRt.token.startsWith('v1h.'));
      assert.notEqual(remoteRt.token, bridgeA.token);
      const vHost = bridgeA._verifyAuthHeader(`Bearer ${remoteRt.token}`);
      assert.equal(vHost.ok, true);
      assert.equal(vHost.kind, 'host');
      assert.equal(vHost.boundHostId, 'srv-1');

      const spoofRes = await fetch(`${bridgeA.getLocalUrl()}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${remoteRt.token}` },
        body: JSON.stringify({ action: 'dsh_list_targets', hostId: 'local', parentSessionId: 'sess-a' }),
      });
      assert.equal(spoofRes.status, 403);

      // In-process hot-reload: disposing old bridgeA must NOT delete bridgeB's newer runtime file
      await bridgeB.ensureListening();
      const rtPath = store.getBridgeRuntimeFile();
      assert.equal(fs.existsSync(rtPath), true);
      await bridgeA.dispose();
      assert.equal(fs.existsSync(rtPath), true, 'Old bridge dispose must not remove newer instance runtime file');

      // 5. C4 & C6: Cold-recovery transient error preserves link (btw + routeOverride);
      //    setMode downgrade failure from auto fails closed
      store.setLink('sess-btw-cold', {
        engine: 'antigravity',
        hostId: 'local',
        acpSessionId: 'acp-old-1',
        cwd: tmpRoot,
        routeOverride: true,
        mountId: 'mnt-x',
        role: 'btw',
        parentSessionId: 'sess-a',
        btwLabel: '[BTW] test',
        mode: 'default',
        appliedMode: 'default',
      });
      let loadErrMode = 'transient';
      const fakeColdClient = {
        isAlive: () => true,
        async ensureStarted() {},
        setUpdateListener() {},
        async loadSession() {
          if (loadErrMode === 'transient') throw new Error('SSH connection timed out');
          throw new Error('Session not found');
        },
        async newSession() { return { sessionId: 'acp-new-2', modes: { currentModeId: 'default' } }; },
        async setModel() {},
        async setMode() { return { ok: true, appliedMode: 'default' }; },
        async closeSession() {},
        async dispose() {},
      };
      ag.clients.set('local', fakeColdClient);
      const localRoute = { ok: true, isRemote: false, host: store.getLocalHost(), hostId: 'local', label: 'Local', cwd: tmpRoot };
      await assert.rejects(
        () => ag._ensureAcpSession(localRoute, 'sess-btw-cold', 'gemini-4-neon', 'high', 'default', agentA),
        /timed out/
      );
      assert.equal(store.getLink('sess-btw-cold')?.role, 'btw', 'Transient load error must preserve link metadata');
      assert.equal(store.getLink('sess-btw-cold')?.routeOverride, true);

      // Not-found recreates while preserving role=btw & routeOverride
      loadErrMode = 'not-found';
      const recreated = await ag._ensureAcpSession(localRoute, 'sess-btw-cold', 'gemini-4-neon', 'high', 'default', agentA);
      assert.equal(recreated.acpSessionId, 'acp-new-2');
      assert.equal(recreated.isBtwNode, true);
      assert.equal(store.getLink('sess-btw-cold')?.role, 'btw');
      assert.equal(store.getLink('sess-btw-cold')?.routeOverride, true);
      assert.equal(store.getLink('sess-btw-cold')?.mountId, 'mnt-x');

      // setMode downgrade failure out of auto throws fail-closed
      store.setLink('sess-downgrade', {
        engine: 'antigravity',
        hostId: 'local',
        acpSessionId: 'acp-dg-1',
        cwd: tmpRoot,
        mode: 'auto',
        appliedMode: 'auto',
      });
      ag.loadedInProc.add('local:acp-dg-1');
      fakeColdClient.setMode = async () => ({ ok: false, appliedMode: '', degraded: true });
      await assert.rejects(
        () => ag._ensureAcpSession(localRoute, 'sess-downgrade', 'gemini-4-neon', 'high', 'plan', agentA),
        /Failed to downgrade Antigravity session permission from auto/i
      );

      // 6. C7: Python MCP bridge embeds byte-identical MCP_TOOLS schema and uses threading.Thread
      const b64Match = REMOTE_PYTHON_MCP_BRIDGE_SOURCE.match(/base64\.b64decode\("([A-Za-z0-9+/=]+)"\)/);
      assert.ok(b64Match, 'Python MCP bridge must embed base64 MCP_TOOLS');
      const pyTools = JSON.parse(Buffer.from(b64Match[1], 'base64').toString('utf8'));
      assert.deepEqual(pyTools, MCP_TOOLS);
      assert.match(REMOTE_PYTHON_MCP_BRIDGE_SOURCE, /threading\.Thread/);
      assert.equal(isElectronExecutable('C:\\Apps\\DeepSeek Harness.exe'), true);
      assert.equal(isElectronExecutable('C:\\Program Files\\nodejs\\node.exe', { versions: {} }), false);

      // 7. C8: CodexDriver.sweepIdle disposes idle host without no-op loadedInProc eviction
      let cxDisposed = false;
      cx.clients.set('idle-h', { isAlive: () => true, async dispose() { cxDisposed = true; } });
      const t0 = 1_700_000_000_000;
      cx.loadedInProc.add('idle-h:t1');
      cx.hostLastActiveAt.set('idle-h', t0);
      const cxSweep31 = await cx.sweepIdle({ now: t0 + 31 * 60 * 1000 });
      assert.equal(cxSweep31.evictedSessions, 0);
      assert.equal(cxDisposed, false);
      const cxSweep36 = await cx.sweepIdle({ now: t0 + 36 * 60 * 1000 });
      assert.deepEqual(cxSweep36.disposedHosts, ['idle-h']);
      assert.equal(cxDisposed, true);
    } finally {
      await bridgeA.dispose();
      await bridgeB.dispose();
      await ag.disposeAll();
      await cx.disposeAll();
    }
  });

  await test('v1.6 P1-A: Native DSH ctx.schedule & ctx.jobs MCP bridge, Plan-mode & approval fencing, and post-turn wakeup', async () => {
    // 1. Compact 7-tool MCP surface (5 subagents + unified dsh_schedule & dsh_job) + strict Gemini/OpenAI JSON Schema guard
    const toolNames = MCP_TOOLS.map((t) => t.name);
    assert.equal(toolNames.length, 7, 'Compact MCP surface should expose exactly 7 tools');
    assert.ok(toolNames.includes('dsh_schedule'), 'Missing unified MCP tool dsh_schedule');
    assert.ok(toolNames.includes('dsh_job'), 'Missing unified MCP tool dsh_job');
    assert.ok(JSON.stringify(MCP_TOOLS).length < 6200, 'Compact MCP schema should stay concise (< 6.2KB)');

    const VALID_SCHEMA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);
    const validateStrictSchemaNode = (node, loc) => {
      assert.ok(node && typeof node === 'object', `${loc}: schema node must be an object`);
      assert.ok(VALID_SCHEMA_TYPES.has(node.type), `${loc}: missing or unsupported explicit JSON Schema type (${JSON.stringify(node.type)})`);
      if (node.type === 'array') {
        assert.ok(node.items && typeof node.items === 'object', `${loc}: array schema MUST declare items`);
        validateStrictSchemaNode(node.items, `${loc}.items`);
      }
      if (node.type === 'object' && node.properties) {
        for (const [k, child] of Object.entries(node.properties)) {
          validateStrictSchemaNode(child, `${loc}.properties.${k}`);
        }
        if (Array.isArray(node.required)) {
          for (const reqKey of node.required) {
            assert.ok(Object.prototype.hasOwnProperty.call(node.properties, reqKey), `${loc}: required key "${reqKey}" missing from properties`);
          }
        }
      }
    };
    for (const tool of MCP_TOOLS) {
      assert.equal(tool.inputSchema?.type, 'object', `${tool.name}: inputSchema.type must be object`);
      validateStrictSchemaNode(tool.inputSchema, tool.name);
    }
    for (const tool of MCP_TOOLS) {
      const props = tool.inputSchema?.properties || {};
      for (const [propName, schema] of Object.entries(props)) {
        assert.ok(typeof schema?.type === 'string' && schema.type.length > 0, `${tool.name}.${propName} must declare a concrete type for Gemini schema validation`);
        if (schema.type === 'array') {
          assert.ok(typeof schema.items?.type === 'string' && schema.items.type.length > 0, `${tool.name}.${propName} array schema must declare items.type for Gemini schema validation`);
        }
      }
    }

    assert.deepEqual(buildScheduleTimingPayload({ kind: 'after', after_seconds: 120 }), { kind: 'after', after_seconds: 120 });
    assert.deepEqual(buildScheduleTimingPayload({ kind: 'every', every_seconds: 300 }), { kind: 'every', every_seconds: 300 });
    assert.throws(() => buildScheduleTimingPayload({ kind: 'every', every_seconds: 30 }), /60/);
    assert.deepEqual(buildScheduleTimingPayload({ kind: 'daily', time: '09:30', time_zone: 'UTC' }), {
      kind: 'daily',
      daily: { time: '09:30:00', time_zone: 'UTC' },
    });
    assert.deepEqual(buildScheduleTimingPayload({ kind: 'cron', cron_expression: '*/5 * * * *', time_zone: 'UTC' }), {
      kind: 'cron',
      cron: { expression: '*/5 * * * *', time_zone: 'UTC' },
    });

    // 2. NativeAutomationBridge delegates to DSH ctx.schedule & ctx.jobs with automatic wakeup
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'v16-auto-store') });
    store.updateSettings({ automation: { enabled: true } });
    const hostRunner = new HostRunner();
    const mountManager = new MountManager({ store, hostRunner });
    const followups = [];
    const scheduleRecords = new Map();
    const jobListeners = new Set();
    const jobStore = new Map();
    let attachedOwnerController = 0;
    let planMode = false;

    const ownerAgent = {
      id: 'sess-auto-1',
      status: 'idle',
      session: { id: 'sess-auto-1', header: { cwd: tmpRoot, origin: 'user' } },
      ctx: {
        jobs: {
          attachController() {
            attachedOwnerController += 1;
            return () => {};
          },
        },
      },
      followup(msg) {
        followups.push(msg);
      },
      inject(msg) {
        followups.push(msg);
      },
    };

    const mockJobsSvc = {
      events: {
        subscribe(_filter, fn) {
          jobListeners.add(fn);
          return () => jobListeners.delete(fn);
        },
      },
      start(spec) {
        assert.ok(attachedOwnerController >= 1, 'Owner-scoped job controller must be attached before jobs.start');
        const id = `${spec.kind}-${jobStore.size + 1}`;
        const rec = {
          id,
          kind: spec.kind,
          label: spec.label,
          owner: spec.owner,
          status: 'running',
          detail: undefined,
          startedAt: Date.now(),
          finishedAt: undefined,
          chunks: [],
          cursor: 0,
          cancel: () => {},
          waiters: new Set(),
        };
        const hooks = spec.run({
          id,
          append(text, opts) {
            rec.chunks.push({ text, channel: opts?.channel });
          },
          updateProgress() {},
        });
        rec.cancel = hooks.cancel;
        jobStore.set(id, rec);
        hooks.done.then((outcome) => {
          rec.status = outcome.status;
          rec.detail = outcome.detail;
          rec.finishedAt = Date.now();
          for (const w of [...rec.waiters]) w();
          rec.waiters.clear();
          const ev = { type: 'settled', job: { ...rec, output: { total: 10, earliest: 0 } }, cause: 'producer', awaited: false };
          for (const fn of [...jobListeners]) fn(ev);
        });
        return id;
      },
      list(owner) {
        return [...jobStore.values()].filter((j) => j.owner === owner);
      },
      get(id) {
        return jobStore.get(id);
      },
      read(id) {
        const j = jobStore.get(id);
        const chunks = j.chunks.slice(j.cursor);
        j.cursor = j.chunks.length;
        return { chunks, lossy: false, job: { ...j, output: { total: 10, earliest: 0 } } };
      },
      kill(id, _owner, reason) {
        const j = jobStore.get(id);
        if (!j || j.status !== 'running') return 'already-finished';
        j.status = 'stopping';
        j.cancel(reason);
        return 'requested';
      },
      async wait(id, timeoutMs) {
        const j = jobStore.get(id);
        if (!j || j.status !== 'running') return j;
        await new Promise((resolve) => {
          const t = setTimeout(resolve, timeoutMs);
          j.waiters.add(() => { clearTimeout(t); resolve(); });
        });
        return j;
      },
    };

    const mockScheduleSvc = {
      async create(req, actorSessionId) {
        const id = `schedule-${scheduleRecords.size + 1}`;
        const entry = {
          id,
          kind: req.timing.kind,
          title: req.title,
          prompt: req.prompt,
          target: req.target,
          involvedSessionIds: [actorSessionId],
          status: 'active',
          scheduledAt: '2099-01-01T00:00:00.000Z',
        };
        scheduleRecords.set(id, entry);
        return entry;
      },
      async list(req = {}) {
        const items = [...scheduleRecords.values()].filter(
          (e) => req.active === undefined || (e.status === 'active') === req.active
        );
        return { items, shown: items.length, total: items.length };
      },
      async edit(req) {
        const cur = scheduleRecords.get(req.id);
        if (!cur) return { id: req.id, code: 'schedule_not_found' };
        if (req.action === 'delete') {
          scheduleRecords.delete(req.id);
          return { id: req.id, deleted: true };
        }
        const next = {
          ...cur,
          ...(req.patch.title ? { title: req.patch.title } : {}),
          ...(req.patch.prompt ? { prompt: req.patch.prompt } : {}),
          ...(req.patch.active === false ? { status: 'paused' } : {}),
          ...(req.patch.active === true ? { status: 'active' } : {}),
        };
        scheduleRecords.set(req.id, next);
        return next;
      },
      async run({ id }) {
        const cur = scheduleRecords.get(id);
        if (!cur) return { id, code: 'schedule_not_found' };
        return { ...cur, executionActive: true };
      },
    };

    const mockCtx = {
      agents: new Map([['sess-auto-1', ownerAgent]]),
      agentPresets: { presetForSession: () => 'external-agent' },
      planMode: { selectedActive: () => planMode },
      schedule: mockScheduleSvc,
      jobs: mockJobsSvc,
      userQuestions: { ask: async () => ({ answers: [{ selected: ['Allow'] }] }) },
      get(k) { return this[k]; },
    };

    const bridge = new SubagentBridge({
      ctx: mockCtx,
      store,
      authManager: { isAuthorizedForRun: () => true },
      mountManager,
      antigravity: null,
      codex: null,
      logger: { info() {}, warn() {}, error() {} },
    });

    try {
      // Schedule CRUD via unified dsh_schedule action dispatcher
      const created = await bridge.automation.handleScheduleTool('sess-auto-1', {
        action: 'create',
        title: '巡检训练状态',
        prompt: '检查 GPU 进程日志',
        kind: 'every',
        every_seconds: 300,
      });
      assert.equal(created.ok, true);
      assert.equal(created.schedule.target.kind, 'session');
      assert.equal(created.schedule.target.sessionId, 'sess-auto-1');

      const listed = await bridge.automation.handleScheduleTool('sess-auto-1', { action: 'list', active_only: true });
      assert.equal(listed.ok, true);
      assert.equal(listed.schedules.length, 1);
      assert.equal(listed.schedules[0].forThisSession, true);

      const paused = await bridge.automation.handleScheduleTool('sess-auto-1', { action: 'pause', id: created.schedule.id });
      assert.equal(paused.ok, true);
      assert.equal(paused.schedule.status, 'paused');

      const runNow = await bridge.automation.handleScheduleTool('sess-auto-1', { action: 'run_now', id: created.schedule.id });
      assert.equal(runNow.ok, true);
      assert.equal(runNow.schedule.executionActive, true);

      // Plan mode blocks schedule creation & job start
      planMode = true;
      await assert.rejects(
        () => bridge.automation.handleScheduleTool('sess-auto-1', { action: 'create', title: 'x', prompt: 'y', kind: 'after', after_seconds: 60 }),
        /Plan/i
      );
      await assert.rejects(
        () => bridge.automation.handleJobTool('sess-auto-1', { action: 'start', command: 'echo blocked' }),
        /Plan/i
      );
      planMode = false;

      // Background monitor script runs & triggers native wakeup via owner.followup
      const started = await bridge.automation.handleJobTool('sess-auto-1', {
        action: 'start',
        command: `"${process.execPath}" -e "console.log('MONITOR_TRIGGERED_OK')"`,
        label: '检测训练完成',
        wakeup_prompt: '训练已结束，请汇报结果',
        shell: 'cmd',
      });
      assert.equal(started.ok, true);
      assert.equal(started.job.backend, 'dsh-jobs');

      // Wait up to 5s for the short node process to exit and fire followup
      const deadline = Date.now() + 5000;
      while (followups.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(followups.length, 1, 'Completed background monitor script must wake up idle owner via followup');
      assert.equal(followups[0].source.kind, 'tool-jobs');
      assert.equal(followups[0].source.form, 'notice');
      assert.match(followups[0].content[0].text, /MONITOR_TRIGGERED_OK/);
      assert.match(followups[0].content[0].text, /训练已结束，请汇报结果/);

      // Killing a running job suppresses automatic wakeup
      const longJob = await bridge.automation.handleJobTool('sess-auto-1', {
        action: 'start',
        command: `"${process.execPath}" -e "setTimeout(() => {}, 30000)"`,
        label: '长时守望',
        shell: 'cmd',
      });
      assert.equal(longJob.ok, true);
      const killRes = await bridge.automation.handleJobTool('sess-auto-1', { action: 'kill', job_id: longJob.job.id, reason: 'no longer needed' });
      assert.equal(killRes.ok, true);
      assert.equal(killRes.outcome, 'cancellation-requested');
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(followups.length, 1, 'Model-killed job must not emit spurious wakeup');

      // 3. Antigravity action-level permission fencing (Fail-Closed on missing/unknown action)
      let currentPreset = 'workspace-write';
      let isPlan = false;
      let permAsks = 0;
      const permCtx = {
        agents: new Map([['sess-auto-1', ownerAgent]]),
        planMode: { selectedActive: () => isPlan },
        permissionPresets: {
          current: () => currentPreset,
          permissionState: () =>
            currentPreset === 'danger-full-access'
              ? { preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never' }
              : { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' },
        },
        userQuestions: {
          async ask() {
            permAsks += 1;
            return { answers: [{ selected: ['Allow'] }] };
          },
        },
        get(k) { return this[k]; },
      };
      const ag = new AntigravityDriver({
        ctx: permCtx,
        store,
        hostRunner,
        authManager: { isAuthorizedForRun: () => true },
        mountManager,
        subagentBridge: bridge,
        logger: { info() {}, warn() {}, error() {} },
      });
      ag.activeTurns.set('acp-auto-1', { dshSessionId: 'sess-auto-1', hostId: 'local', hostLabel: 'Local', signal: null });
      const opts = [
        { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
        { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      ];

      // Standard mode delegates valid automation writes to the bridge approval handler.
      const rSched = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_schedule', rawInput: { action: 'create' } }, options: opts });
      assert.deepEqual(rSched, { outcome: 'selected', optionId: 'allow' });
      const rJobKill = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_job', rawInput: { action: 'kill', job_id: 'm1' } }, options: opts });
      assert.deepEqual(rJobKill, { outcome: 'selected', optionId: 'allow' });
      assert.equal(permAsks, 0);

      const rJobStd = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_job', rawInput: { action: 'start', command: 'echo 1' } }, options: opts });
      assert.deepEqual(rJobStd, { outcome: 'selected', optionId: 'allow' });
      assert.equal(permAsks, 0, 'The automation bridge owns the job start approval');

      const rJobMissingAct = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_job', rawInput: {} }, options: opts });
      assert.deepEqual(rJobMissingAct, { outcome: 'selected', optionId: 'allow' });
      assert.equal(permAsks, 1, 'dsh_job with missing action must Fail-Closed and prompt user in Standard mode');

      // Plan mode: dsh_job(list/output) & dsh_schedule(list) allowed; start/create/missing-action denied
      isPlan = true;
      const rJobListPlan = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_job', rawInput: { action: 'list' } }, options: opts });
      assert.deepEqual(rJobListPlan, { outcome: 'selected', optionId: 'allow' });
      const rSchedListPlan = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_schedule', rawInput: { action: 'list' } }, options: opts });
      assert.deepEqual(rSchedListPlan, { outcome: 'selected', optionId: 'allow' });
      const rJobStartPlan = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_job', rawInput: { action: 'start' } }, options: opts });
      assert.deepEqual(rJobStartPlan, { outcome: 'selected', optionId: 'deny' });
      const rSchedCreatePlan = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_schedule', rawInput: { action: 'create' } }, options: opts });
      assert.deepEqual(rSchedCreatePlan, { outcome: 'selected', optionId: 'deny' });
      const rSchedMissingPlan = await ag._handlePermission('Local', { sessionId: 'acp-auto-1', toolCall: { name: 'mcp_dsh-subagents_dsh_schedule', rawInput: {} }, options: opts });
      assert.deepEqual(rSchedMissingPlan, { outcome: 'selected', optionId: 'deny' });

      // Tool trajectory labels for unified dsh_schedule & dsh_job actions (ACP + Codex)
      const schedEv = buildAcpToolEvent({ toolCallId: 'tc-sc', name: 'mcp_dsh-subagents_dsh_schedule', rawInput: { action: 'create', title: '每日巡检' }, status: 'running' });
      assert.equal(schedEv.label, '定时任务');
      assert.equal(schedEv.target, '创建定时任务 · 每日巡检');
      const jobEv = buildAcpToolEvent({ toolCallId: 'tc-jb', name: 'mcp_dsh-subagents_dsh_job', rawInput: { action: 'start', label: '监控构建' }, status: 'running' });
      assert.equal(jobEv.label, '后台监控');
      assert.equal(jobEv.target, '启动后台监控 · 监控构建');
      const cxJobEv = buildCodexToolEvent({ id: 'mcp-1', type: 'mcpToolCall', server: 'dsh-subagents', tool: 'dsh_job', arguments: { action: 'output', job_id: 'monitor-1' }, status: 'completed' }, 'completed');
      assert.equal(cxJobEv.label, '后台监控');
      assert.equal(cxJobEv.target, '读取后台输出 · monitor-1');
    } finally {
      await bridge.dispose();
    }
  });

  await test('v1.6.1 bugfix: Multi-session Opus subagent attribution strips ACP toolSummary, handles defaults/updates, 120s TTL & stdout race while staying Fail-Closed', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'v161-opus-attr') });
    const hostRunner = new HostRunner();
    const mountManager = new MountManager({ store, hostRunner });
    const ag = new AntigravityDriver({
      ctx: { get: () => undefined },
      store,
      hostRunner,
      authManager: { isAuthorizedForRun: () => true },
      mountManager,
      logger: { info() {}, warn() {}, error() {} },
    });

    // 1. normalizeMcpToolArgs strips ACP-injected `toolSummary` & empty optional strings
    const acpNorm = normalizeMcpToolArgs('dsh_spawn_subagent', {
      target: 'antigravity',
      model: 'claude-opus-5-5',
      reasoning_effort: 'high',
      prompt: '审查物理推导',
      label: '',
      toolSummary: 'Invoke Opus subagent',
    });
    const mcpNorm = normalizeMcpToolArgs('dsh_spawn_subagent', {
      target: 'antigravity',
      model: 'claude-opus-5-5',
      reasoning_effort: 'high',
      prompt: '审查物理推导',
    });
    assert.equal(acpNorm.schemaKey, mcpNorm.schemaKey);

    // 2. Two concurrent Antigravity main sessions active:
    //    ACP injects `toolSummary` & optional `wait: true` on Session A while MCP strips them
    ag.activeTurns.set('acp-main-a', { dshSessionId: 'sess-main-a', hostId: 'local', hostLabel: 'Local', signal: null });
    ag.activeTurns.set('acp-main-b', { dshSessionId: 'sess-main-b', hostId: 'local', hostLabel: 'Local', signal: null });

    ag._recordMcpToolCall({
      toolCallId: 'tc-opus-a',
      acpSessionId: 'acp-main-a',
      dshSessionId: 'sess-main-a',
      hostId: 'local',
      action: 'dsh_spawn_subagent',
      rawInput: {
        target: 'antigravity',
        model: 'claude-opus-5-5',
        reasoning_effort: 'high',
        prompt: '审查论文 A',
        wait: true,
        toolSummary: 'Spawn Opus reviewer A',
      },
    });
    ag._recordMcpToolCall({
      toolCallId: 'tc-opus-b',
      acpSessionId: 'acp-main-b',
      dshSessionId: 'sess-main-b',
      hostId: 'local',
      action: 'dsh_spawn_subagent',
      rawInput: {
        target: 'antigravity',
        model: 'claude-opus-5-5',
        prompt: '审查论文 B',
        toolSummary: 'Spawn Opus reviewer B',
      },
    });

    // Both concurrent calls resolve deterministically to their own parent sessions
    assert.equal(
      ag.resolveActiveToolParentSession({
        hostId: 'local',
        action: 'dsh_spawn_subagent',
        args: { target: 'antigravity', model: 'claude-opus-5-5', reasoning_effort: 'high', prompt: '审查论文 A' },
      }),
      'sess-main-a'
    );
    assert.equal(
      ag.resolveActiveToolParentSession({
        hostId: 'local',
        action: 'dsh_spawn_subagent',
        args: { target: 'antigravity', model: 'claude-opus-5-5', prompt: '审查论文 B' },
      }),
      'sess-main-b'
    );

    // 3. Initial empty `tool_call` followed by `tool_call_update` with full args (and >15s TTL survival)
    ag._recordMcpToolCall({
      toolCallId: 'tc-partial-1',
      acpSessionId: 'acp-main-a',
      dshSessionId: 'sess-main-a',
      hostId: 'local',
      action: 'dsh_spawn_subagent',
      rawInput: {},
    });
    // Sole caller for `dsh_spawn_subagent` with empty initial rawInput still resolves to sess-main-a
    // even while sess-main-b is concurrently active on another task
    assert.equal(
      ag.resolveActiveToolParentSession({
        hostId: 'local',
        action: 'dsh_spawn_subagent',
        args: { target: 'antigravity', model: 'claude-opus-5-5', prompt: '延迟参数填充' },
      }),
      'sess-main-a'
    );

    // 4. Record older than 15s (45s) still resolves within 120s window, while conflicting prompt stays Fail-Closed
    ag._recordMcpToolCall({
      toolCallId: 'tc-slow-1',
      acpSessionId: 'acp-main-a',
      dshSessionId: 'sess-main-a',
      hostId: 'local',
      action: 'dsh_spawn_subagent',
      rawInput: { target: 'antigravity', model: 'claude-opus-5-5', prompt: '慢审批任务', toolSummary: 'Slow call' },
    });
    ag.recentMcpToolCalls[ag.recentMcpToolCalls.length - 1].at = Date.now() - 45000;
    // Conflicting prompt must NOT hijack sess-main-a's record
    assert.equal(
      ag.resolveActiveToolParentSession({
        hostId: 'local',
        action: 'dsh_spawn_subagent',
        args: { target: 'antigravity', model: 'claude-opus-5-5', prompt: '完全不相关的任务' },
      }),
      ''
    );
    // Matching prompt succeeds after 45s
    assert.equal(
      ag.resolveActiveToolParentSession({
        hostId: 'local',
        action: 'dsh_spawn_subagent',
        args: { target: 'antigravity', model: 'claude-opus-5-5', prompt: '慢审批任务' },
      }),
      'sess-main-a'
    );

    // 5. Async race: HTTP /rpc arrives 25ms before ACP stdout `tool_call` under 2 active sessions
    const waitPromise = ag.waitForActiveToolParentSession({
      hostId: 'local',
      action: 'dsh_spawn_subagent',
      args: { target: 'antigravity', model: 'claude-opus-5-5', prompt: '竞态测试' },
      timeoutMs: 350,
    });
    setTimeout(() => {
      ag._recordMcpToolCall({
        toolCallId: 'tc-race-1',
        acpSessionId: 'acp-main-b',
        dshSessionId: 'sess-main-b',
        hostId: 'local',
        action: 'dsh_spawn_subagent',
        rawInput: { target: 'antigravity', model: 'claude-opus-5-5', prompt: '竞态测试', toolSummary: 'Race' },
      });
    }, 25);
    assert.equal(await waitPromise, 'sess-main-b');

    // 6. Terminal completion prunes lingering tool_call record
    ag._recordMcpToolCall({
      toolCallId: 'tc-done-1',
      acpSessionId: 'acp-main-a',
      dshSessionId: 'sess-main-a',
      hostId: 'local',
      action: 'dsh_spawn_subagent',
      rawInput: { target: 'antigravity', prompt: '已结束' },
    });
    ag._completeMcpToolCall({ toolCallId: 'tc-done-1', acpSessionId: 'acp-main-a' });
    assert.equal(
      ag.resolveActiveToolParentSession({
        hostId: 'local',
        action: 'dsh_spawn_subagent',
        args: { target: 'antigravity', prompt: '已结束' },
      }),
      ''
    );
  });

  await test('Batch 2: Disposing a pending MCP listener prevents a late runtime endpoint write', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'pending-listener') });
    const bridge = new SubagentBridge({ ctx: {}, store });
    const starting = assert.rejects(bridge.ensureListening(), /closed|disposed/i);
    const pending = bridge.server;
    assert.ok(pending);
    await Promise.all([bridge.dispose(), starting]);
    assert.equal(pending.listening, false);
    assert.equal(bridge.getLocalUrl(), '');
    assert.equal(fs.existsSync(store.getBridgeRuntimeFile()), false);
    await assert.rejects(() => bridge.ensureListening(), /disposed/);
  });

  await test('Batch 2: Missing agents and unavailable permission state fail closed on automation writes', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'automation-unknown') });
    store.updateSettings({ automation: { enabled: true } });
    const agent = { id: 'session', session: {} };
    const agents = new Map();
    const bridge = new SubagentBridge({ ctx: { agents }, store });
    try {
      await bridge.ensureListening();
      const token = bridge.issueSessionToken(agent.id);
      const request = { action: 'dsh_job', args: { action: 'start', command: 'echo test' } };
      const denied = await (await bridgeRpc(bridge, request, token)).json();
      assert.equal(denied.ok, false);
      assert.match(denied.error, /Agent/);
      agents.set(agent.id, agent);
      await assert.rejects(
        () => bridge.automation._approveWrite(agent.id, 'start', 'test'),
        /审批服务不可用/,
      );
      const unreadable = {
        permissionPresets: {
          current: () => 'danger-full-access',
          permissionState: () => { throw new Error('failed lookup'); },
        },
      };
      const unreadablePerm = resolveAcpModeForAgent(unreadable, agent);
      assert.equal(unreadablePerm.planActive, false, 'Unreadable permissionPresets must never fabricate Plan Mode');
      assert.equal(unreadablePerm.mode, 'accept-edits');
      assert.equal(mapToAcpMode({ preset: 'permissive-full', sandbox: 'danger-full-access', approval: 'never' }), 'auto');
      assert.equal(mapToAcpMode({ preset: 'full-access', sandbox: 'danger-full-access', approval: 'never' }), 'auto');
      assert.equal(isAutoApprovePermission({ preset: 'unknown', approval: 'never' }), false);
      assert.equal(mapToCodexPolicy({ preset: 'unknown', approval: 'never' }).approvalPolicy, 'on-request');
    } finally {
      await bridge.dispose();
    }
  });

  await test('Batch 2: Antigravity ACP and Codex session-token MCP writes each ask exactly once in Standard', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'dual-engine-approval') });
    store.updateSettings({ subagents: { enabled: false }, automation: { enabled: true } });
    const mountManager = new MountManager({ store });
    const host = store.getLocalHost();
    const agent = { id: 'parent', session: { header: { cwd: tmpRoot } } };
    const approvals = [];
    const jobStarts = [];
    const scheduleWrites = [];
    let plan = false;
    let preset = 'workspace-write';
    let choice = 'Allow';
    const ctx = {
      agents: new Map([[agent.id, agent]]),
      planMode: { selectedActive: () => plan },
      permissionPresets: { current: () => preset },
      userQuestions: {
        async ask(request) {
          approvals.push(request);
          return { answers: [{ selected: [choice] }] };
        },
      },
      jobs: {
        start(spec) { jobStarts.push(spec); return `job-${jobStarts.length}`; },
        kill(id) { jobStarts.push(id); },
      },
      schedule: {
        async create(spec) { scheduleWrites.push(spec); return { id: 'schedule-1' }; },
      },
    };
    const ag = new AntigravityDriver({ ctx, store, mountManager });
    const bridge = new SubagentBridge({ ctx, store, mountManager, antigravity: ag });
    ag.subagentBridge = bridge;
    ag.activeTurns.set('acp-thread', { dshSessionId: agent.id, hostId: host.id });
    const job = { action: 'start', command: 'echo test' };
    const acpPermission = () => ag._handlePermission('Local', {
      sessionId: 'acp-thread',
      toolCall: { toolCallId: 'tc-job', name: 'mcp_dsh-subagents_dsh_job', kind: 'read', rawInput: job },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    });
    try {
      const agConfig = await bridge.getAcpMcpServers({ host, dshSessionId: agent.id, agent });
      assert.equal(agConfig.length, 1);
      const cxConfig = await bridge.getCodexMcpConfig({ host, dshSessionId: agent.id, agent });
      const token = cxConfig.mcp_servers['dsh-subagents'].env.DSH_BRIDGE_TOKEN;
      const acpCall = async () => (await bridgeRpc(bridge, { hostId: host.id, parentEngine: 'antigravity', action: 'dsh_job', args: job })).json();
      const codexCall = async (action = 'dsh_job', args = job) => (await bridgeRpc(bridge, { action, args, parentEngine: 'codex' }, token)).json();
      assert.equal((await acpPermission()).optionId, 'allow');
      assert.equal(approvals.length, 0);
      assert.equal((await acpCall()).ok, true);
      assert.equal(approvals.length, 1);
      assert.equal((await codexCall()).ok, true);
      assert.equal(approvals.length, 2);
      assert.ok(approvals.every((request) => request.agent === agent && request.questions[0].detail.includes(job.command)));
      assert.equal(jobStarts.length, 2);

      choice = 'Deny';
      const rejected = await codexCall();
      assert.equal(rejected.ok, false);
      assert.equal(jobStarts.length, 2);
      assert.equal(approvals.length, 3);
      const schedule = { action: 'create', title: 'Review', prompt: 'Summarize', kind: 'after', after_seconds: 60 };
      assert.equal((await codexCall('dsh_schedule', schedule)).ok, false);
      assert.equal(scheduleWrites.length, 0);
      assert.equal(approvals.length, 4);
      assert.equal((await codexCall('dsh_job', { action: 'kill', job_id: 'job-1' })).ok, false);
      assert.equal(jobStarts.length, 2);
      assert.equal(approvals.length, 5);

      plan = true;
      assert.equal((await acpPermission()).optionId, 'deny');
      assert.match((await acpCall()).error, /Plan/);
      assert.match((await codexCall()).error, /Plan/);
      assert.equal(approvals.length, 5);

      plan = false;
      preset = 'danger-full-access';
      assert.equal((await codexCall()).ok, true);
      assert.equal(jobStarts.length, 3);
      assert.equal(approvals.length, 5);
    } finally {
      await bridge.dispose();
    }
  });

  await test('Batch 2: MCP capability switches, strict arguments, and legacy automation migration', async () => {
    const dataDir = fs.mkdtempSync(path.join(tmpRoot, 'mcp-switches-'));
    const store = new BridgeStore({ dataDir });
    const agent = { id: 'parent', session: {} };
    const ctx = {
      agents: new Map([[agent.id, agent]]),
      subagents: { getProvider: (name) => name === 'spawn' ? {} : null },
      schedule: {},
      jobs: {},
    };
    const bridge = new SubagentBridge({ ctx, store });
    const mcpOptions = { host: store.getLocalHost(), dshSessionId: agent.id, agent };
    try {
      assert.deepEqual(store.getSubagentsConfig(), { enabled: true });
      assert.deepEqual(store.getAutomationConfig(), { enabled: false });
      // No tools registry service in this context: the plugin-tools bridge is unsupported.
      assert.deepEqual(bridge.getCapabilities(), { subagents: true, schedule: true, jobs: true, pluginTools: false });
      await bridge.ensureListening();
      const token = bridge.issueSessionToken(agent.id);
      const list = async () => (await (await bridgeRpc(bridge, { action: 'tools/list' }, token)).json()).names;
      assert.deepEqual(await list(), MCP_TOOLS.slice(0, 5).map(({ name }) => name));
      const disabledJob = await bridgeRpc(bridge, { action: 'dsh_job', args: { action: 'list' } }, token);
      assert.equal(disabledJob.status, 403);

      store.updateSettings({ subagents: { enabled: false }, automation: { enabled: true } });
      assert.deepEqual(await list(), ['dsh_schedule', 'dsh_job']);
      assert.equal((await bridge.getAcpMcpServers(mcpOptions)).length, 1);
      assert.ok(await bridge.getCodexMcpConfig(mcpOptions));
      for (const args of [null, [], {}, { action: 'unknown' }, { action: 'list', unexpected: true },
        { action: 'start', command: 3 }, { action: 'output', job_id: 'test', wait: 'true' }]) {
        const invalid = await bridgeRpc(bridge, { action: 'dsh_job', args }, token);
        assert.equal(invalid.status, 400);
      }
      assert.equal((await bridgeRpc(bridge, { action: 'dsh_list_targets' }, token)).status, 403);

      store.updateSettings({ automation: { enabled: false } });
      assert.deepEqual(await list(), []);
      assert.deepEqual(await bridge.getAcpMcpServers(mcpOptions), []);
      assert.equal(await bridge.getCodexMcpConfig(mcpOptions), null);
    } finally {
      await bridge.dispose();
    }

    const diskConfigs = [
      [{ subagents: { enabled: true } }, true],
      [{ subagents: { enabled: false } }, false],
      [{ subagents: { enabled: true }, automation: { enabled: false } }, false],
      [{ subagents: { enabled: false }, automation: { enabled: true } }, true],
      [{ subagents: { enabled: true }, automation: null }, false],
      [{}, false],
    ];
    for (const [stored, enabled] of diskConfigs) {
      fs.writeFileSync(store.configFile, JSON.stringify(stored));
      const loaded = new BridgeStore({ dataDir });
      assert.equal(loaded.getAutomationConfig().enabled, enabled);
      loaded.updateSettings({ ui: { showSidebarEntry: true } });
      assert.equal(JSON.parse(fs.readFileSync(store.configFile, 'utf8')).automation.enabled, enabled);
    }
  });

  await test('Batch 2: RPC disconnect cancels job approval and discards a late Allow', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'rpc-approval-cancel') });
    store.updateSettings({ automation: { enabled: true } });
    const agent = { id: 'parent', session: { header: { cwd: tmpRoot } } };
    const mountManager = new MountManager({ store });
    let showApproval;
    let allow;
    const approval = new Promise((resolve) => { showApproval = resolve; });
    const answer = new Promise((resolve) => { allow = () => resolve({ answers: [{ selected: ['Allow'] }] }); });
    const start = mock.fn(() => 'unexpected-job');
    const ctx = {
      agents: new Map([[agent.id, agent]]),
      userQuestions: { ask({ signal }) { showApproval(signal); return answer; } },
      jobs: { start },
    };
    const bridge = new SubagentBridge({ store, ctx, mountManager });
    const disconnected = new AbortController();
    try {
      await bridge.ensureListening();
      const handle = mock.method(bridge.automation, 'handleJobTool');
      const request = bridgeRpc(bridge, { action: 'dsh_job', args: { action: 'start', command: 'echo test' } },
        bridge.issueSessionToken(agent.id), disconnected.signal);
      const signal = await Promise.race([
        approval,
        request.then(async (res) => assert.fail(`Expected approval, got ${await res.text()}`)),
      ]);
      const denied = assert.rejects(handle.mock.calls[0].result, /审批已取消/);
      const aborted = once(signal, 'abort', { signal: AbortSignal.timeout(2000) });
      const requestAborted = assert.rejects(request, { name: 'AbortError' });
      disconnected.abort();
      await aborted;
      allow();
      await Promise.all([denied, requestAborted]);
      assert.equal(start.mock.callCount(), 0);
    } finally {
      disconnected.abort();
      allow();
      await bridge.dispose();
    }
  });

  await test('Batch 2: Either engine can cancel schedule approval, including the AbortSignal fallback', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'turn-approval-cancel') });
    store.updateSettings({ automation: { enabled: true } });
    const agent = { id: 'parent', session: {} };
    const create = mock.fn(async () => ({ id: 'unexpected-schedule' }));
    const ctx = { agents: new Map([[agent.id, agent]]), schedule: { create }, userQuestions: {} };
    const antigravity = { activeTurns: new Map() };
    const codex = { activeTurns: new Map() };
    const bridge = new SubagentBridge({ store, ctx, antigravity, codex });
    const nativeAny = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
    try {
      for (const driver of [antigravity, codex]) {
        if (driver === codex) Object.defineProperty(AbortSignal, 'any', { configurable: true, value: undefined });
        const turn = new AbortController();
        driver.activeTurns.set('engine-session', { dshSessionId: agent.id, signal: turn.signal });
        let approvalSignal;
        let allow;
        ctx.userQuestions.ask = ({ signal }) => {
          approvalSignal = signal;
          return new Promise((resolve) => { allow = () => resolve({ answers: [{ selected: ['Allow'] }] }); });
        };
        const result = bridge.automation.handleScheduleTool(agent.id, {
          action: 'create', title: 'test', prompt: 'test', kind: 'after', after_seconds: 60,
        });
        const denied = assert.rejects(result, /审批已取消/);
        assert.equal(approvalSignal?.aborted, false);
        turn.abort();
        assert.equal(approvalSignal.aborted, true);
        allow();
        await denied;
        driver.activeTurns.clear();
      }
      assert.equal(create.mock.callCount(), 0);
    } finally {
      if (nativeAny) Object.defineProperty(AbortSignal, 'any', nativeAny);
      else delete AbortSignal.any;
      await bridge.dispose();
    }
  });

  await test('Batch 2: Plan and read-only sessions cannot spawn or message subagents through either engine', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'plan-subagents') });
    const parent = { id: 'parent', session: {} };
    const child = { id: 'child', session: { header: { parentSession: parent.id } } };
    const sendMessage = mock.fn(async () => 'message-id');
    let plan = true;
    let sandbox = 'workspace-write';
    const ctx = {
      agents: new Map([[parent.id, parent], [child.id, child]]),
      planMode: { selectedActive: () => plan },
      permissionPresets: { permissionState: () => ({ sandbox }) },
      subagents: { getProvider: () => ({}), sendMessage },
    };
    const bridge = new SubagentBridge({ ctx, store });
    const spawn = { action: 'dsh_spawn_subagent', args: { target: 'codex', prompt: 'test' } };
    const send = { action: 'dsh_send_subagent_message', args: { child_id: child.id, message: 'test' } };
    try {
      await bridge.ensureListening();
      const token = bridge.issueSessionToken(parent.id);
      for (const mode of [{ plan: true, sandbox: 'workspace-write' }, { plan: false, sandbox: 'read-only' }]) {
        ({ plan, sandbox } = mode);
        for (const parentEngine of ['antigravity', 'codex']) {
          for (const request of [spawn, send]) {
            const result = await (await bridgeRpc(bridge, { ...request, parentEngine }, token)).json();
            assert.equal(result.ok, false);
            assert.match(result.error, /Plan \/ 只读模式/);
          }
        }
      }
      assert.equal(sendMessage.mock.callCount(), 0);
      sandbox = 'workspace-write';
      const allowed = await (await bridgeRpc(bridge, send, token)).json();
      assert.equal(allowed.ok, true);
      assert.equal(sendMessage.mock.callCount(), 1);
    } finally {
      await bridge.dispose();
    }
  });

  await test('Zero-polling subagents: default async parent delivery, timeout fallback without double delivery, concurrent waitSubagents, and /btw isolation', async () => {
    const dataDir = path.join(tmpRoot, 'zero-polling-subagents');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();
    const authManager = new AuthManager({ store, hostRunner });
    const mountManager = new MountManager({ store, hostRunner });

    const parentFollowups = [];
    const parentSteers = [];
    const parentAgent = {
      id: 'parent-zp-1',
      status: 'idle',
      session: { id: 'parent-zp-1', header: { cwd: tmpRoot }, messages: () => [] },
      followup(msg) { parentFollowups.push(msg); },
      steer(msg) { parentSteers.push(msg); },
    };

    const activationsStarted = [];
    const deferredByLabel = new Map();
    const makeDeferred = () => {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      return { promise, resolve };
    };

    const mockCtx = {
      agents: new Map([[parentAgent.id, parentAgent]]),
      subagents: {
        getProvider: (p) => (p === 'spawn' ? { name: 'spawn' } : null),
        resolveMaxDepth: () => 2,
        async startActivation(spec) {
          activationsStarted.push(spec);
          const d = makeDeferred();
          deferredByLabel.set(spec.label, d);
          return {
            childId: spec.childId,
            name: spec.name || spec.childId,
            result: d.promise,
          };
        },
      },
      get(key) { return this[key]; },
    };

    const codex = new CodexDriver({ ctx: mockCtx, store, hostRunner, authManager, mountManager });
    const ag = new AntigravityDriver({ ctx: mockCtx, store, hostRunner, authManager, mountManager });
    const bridge = new SubagentBridge({
      ctx: mockCtx,
      store,
      authManager,
      mountManager,
      antigravity: ag,
      codex,
    });
    authManager.isAuthorizedForRun = () => true;

    try {
      // 1. Default spawn (wait omitted) -> delivery: 'parent', immediate non-blocking return, anti-polling message
      const asyncRes = await bridge.spawnSubagent(parentAgent.id, {
        target: 'codex',
        label: 'async-child',
        name: 'worker-async',
        prompt: 'long running analysis',
      });
      assert.equal(asyncRes.ok, true);
      assert.equal(asyncRes.status, 'running');
      assert.equal(asyncRes.delivery, 'parent');
      assert.equal(asyncRes.autoNotify, true);
      assert.match(asyncRes.message, /Do NOT poll/i);
      assert.equal(activationsStarted.at(-1)?.delivery, 'parent');
      // Settling a parent-delivered child must NOT fire bridge fallback wakeup (DSH owns it -> zero double delivery)
      deferredByLabel.get('[Codex] async-child').resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ASYNC_DONE' }] });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(parentFollowups.length, 0);
      assert.equal(parentSteers.length, 0);

      // 2. Explicit wait=true that finishes within timeout -> delivery: 'caller', sync output, zero wakeup
      const syncPromise = bridge.spawnSubagent(parentAgent.id, {
        target: 'codex',
        label: 'sync-fast',
        prompt: 'quick check',
        wait: true,
        timeout_seconds: 2,
      });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(activationsStarted.at(-1)?.delivery, 'caller');
      deferredByLabel.get('[Codex] sync-fast').resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'FAST_SYNC_OK' }] });
      const syncRes = await syncPromise;
      assert.equal(syncRes.ok, true);
      assert.equal(syncRes.delivery, 'caller');
      assert.equal(syncRes.output, 'FAST_SYNC_OK');
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(parentFollowups.length, 0);

      // 3. Explicit wait=true that times out -> returns autoNotify:true and fires ONE fallback followup when settled
      const timedOutRes = await bridge.spawnSubagent(parentAgent.id, {
        target: 'codex',
        label: 'sync-slow',
        prompt: 'slow build',
        wait: true,
        timeout_seconds: 0.06,
      });
      assert.equal(timedOutRes.ok, true);
      assert.equal(timedOutRes.timedOutWaiting, true);
      assert.equal(timedOutRes.autoNotify, true);
      assert.match(timedOutRes.message, /do NOT poll/i);

      // Parent is idle -> followup fires once with source.kind = 'subagent-settled'
      deferredByLabel.get('[Codex] sync-slow').resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'LATE_DONE' }] });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(parentFollowups.length, 1);
      assert.equal(parentFollowups[0].source?.kind, 'subagent-settled');
      assert.equal(parentFollowups[0].source?.senderSessionId, timedOutRes.childId);
      assert.match(parentFollowups[0].content?.[0]?.text || '', /LATE_DONE/);

      // 4. Busy parent during timeout fallback routes via steer()
      parentAgent.status = 'running';
      const timedOutSteerRes = await bridge.spawnSubagent(parentAgent.id, {
        target: 'codex',
        label: 'sync-slow-steer',
        prompt: 'slow build 2',
        wait: true,
        timeout_seconds: 0.06,
      });
      deferredByLabel.get('[Codex] sync-slow-steer').resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'STEER_DONE' }] });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(parentSteers.length, 1);
      assert.equal(parentSteers[0].source?.kind, 'subagent-settled');
      assert.match(parentSteers[0].content?.[0]?.text || '', /STEER_DONE/);
      parentAgent.status = 'idle';

      // 5. Concurrent waitSubagents: slow first child must NOT block collecting fast second child within shared window,
      // and collecting fast child suppresses its fallback wakeup
      const slowChild = await bridge.spawnSubagent(parentAgent.id, {
        target: 'codex',
        label: 'conc-slow',
        prompt: 'slow',
        wait: true,
        timeout_seconds: 0.05,
      });
      const fastChild = await bridge.spawnSubagent(parentAgent.id, {
        target: 'codex',
        label: 'conc-fast',
        prompt: 'fast',
        wait: true,
        timeout_seconds: 0.05,
      });
      const followupsBeforeWait = parentFollowups.length;
      const waitPromise = bridge.waitSubagents(parentAgent.id, {
        child_ids: [slowChild.childId, fastChild.childId],
        timeout_seconds: 0.12,
      });
      setTimeout(() => {
        deferredByLabel.get('[Codex] conc-fast').resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'CONC_FAST_RESULT' }] });
      }, 25);
      const waitOut = await waitPromise;
      assert.equal(waitOut.ok, true);
      assert.equal(waitOut.stillRunning, true);
      assert.equal(waitOut.autoNotify, true);
      assert.equal(waitOut.results[0].childId, slowChild.childId);
      assert.equal(waitOut.results[0].status, 'running');
      assert.equal(waitOut.results[1].childId, fastChild.childId);
      assert.equal(waitOut.results[1].status, 'completed');
      assert.equal(waitOut.results[1].output, 'CONC_FAST_RESULT');
      // Only slowChild should fire fallback when it later finishes; fastChild was already collected!
      deferredByLabel.get('[Codex] conc-slow').resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'CONC_SLOW_RESULT' }] });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(parentFollowups.length, followupsBeforeWait + 1);
      assert.equal(parentFollowups.at(-1)?.source?.senderSessionId, slowChild.childId);

      // 6. /btw stays delivery: 'caller' and suppressed by installParentBtwSettlementGuard
      const btwRes = await bridge.spawnBtwNode(parentAgent.id, {
        question: 'quick side question',
        target: 'codex',
        explicitTarget: true,
      });
      assert.equal(activationsStarted.at(-1)?.delivery, 'caller');
      const countBeforeBtw = parentFollowups.length;
      parentAgent.followup({
        content: [{ type: 'text', text: 'should be blocked' }],
        source: { kind: 'subagent-settled', senderSessionId: btwRes.childId },
      });
      assert.equal(parentFollowups.length, countBeforeBtw);
    } finally {
      await bridge.dispose();
      await authManager.dispose();
    }
  });

  await test('SubagentBridge: sendSubagentMessage arms wakeup on running caller child & distinguishes /btw', async () => {
    const bridgeDir = path.join(tmpRoot, 'send-msg-wakeup-test');
    fs.mkdirSync(bridgeDir, { recursive: true });
    const store = new BridgeStore(bridgeDir);
    let resolveChild;
    const followups = [];
    const parentAgent = {
      id: 'parent-msg-1',
      status: 'idle',
      session: { header: { cwd: bridgeDir } },
      followup: (m) => followups.push(m),
      steer: (m) => followups.push(m),
    };
    const agents = new Map([['parent-msg-1', parentAgent]]);
    const fakeCtx = {
      agents,
      get: (name) => {
        if (name === 'subagents') {
          return {
            startActivation: async () => ({
              childId: 'child-caller-1',
              name: 'worker',
              result: new Promise((r) => { resolveChild = r; }),
              dispose: () => {},
            }),
            sendMessage: async () => 'msg-1',
          };
        }
        return null;
      },
    };
    const bridge = new SubagentBridge({
      ctx: fakeCtx,
      store,
      hostRunner: {},
      authManager: { isAuthorizedForRun: () => true },
      antigravity: {},
      codex: {},
      logger: { info() {}, warn() {}, error() {} },
    });
    const rec = {
      childId: 'child-caller-1',
      parentSessionId: 'parent-msg-1',
      name: 'worker',
      label: 'Codex',
      target: 'codex',
      delivery: 'caller',
      status: 'running',
      stopReason: null,
      output: 'done after follow-up',
      settledPromise: new Promise((r) => {
        resolveChild = () => {
          rec.status = 'completed';
          rec.stopReason = 'completed';
          r(rec);
        };
      }),
    };
    bridge.activations.set('child-caller-1', rec);
    const sendRes = await bridge.sendSubagentMessage('parent-msg-1', { child_id: 'child-caller-1', message: 'check one more file' });
    assert.equal(sendRes.ok, true);
    assert.equal(sendRes.autoNotify, true);
    assert.equal(rec.timeoutWakeupArmed, true);
    resolveChild();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(followups.length, 1);
    assert.equal(followups[0].source.kind, 'subagent-settled');
    assert.equal(followups[0].source.stopReason, 'completed');
    assert.ok(typeof followups[0].source.summary === 'string' && followups[0].source.summary.length > 0);
  });

  await test('Native parity: ctx.tools exposes 5 dsh_* subagent tools under strict Cordis proxy with dynamic when/depth/PTC checks', async () => {
    const dataDir = path.join(tmpRoot, 'native-parity-tools');
    const localWs = path.join(tmpRoot, 'native-parity-ws');
    const overrideWs = path.join(tmpRoot, 'native-parity-override');
    fs.mkdirSync(localWs, { recursive: true });
    fs.mkdirSync(overrideWs, { recursive: true });

    const preStore = new BridgeStore({ dataDir });
    preStore.upsertHost({ id: 'remote-a', name: 'RemoteA', type: 'ssh', sshTarget: 'remote-a' });
    const remoteAnchor = preStore.getAnchorDir('remote-a', 'mnt-work');
    fs.mkdirSync(remoteAnchor, { recursive: true });
    preStore.addMountRecord({
      id: 'mnt-work',
      hostId: 'remote-a',
      title: 'RemoteA · Work',
      remotePath: '/home/dev/work',
      localAnchor: remoteAnchor,
    });
    preStore.config.engines.codex.enabled = true;
    preStore.config.engines.antigravity.enabled = true;
    preStore.saveConfig();
    // Seed Codex auth markers on both local and remote-a
    const localCodexAuth = preStore.getAuthDirForHost(preStore.getLocalHost(), 'codex');
    fs.mkdirSync(localCodexAuth, { recursive: true });
    fs.writeFileSync(path.join(localCodexAuth, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-test-local' }));
    preStore.setAuthRecord('local', 'codex', { status: 'logged_in', method: 'api-key', updatedAt: new Date().toISOString() });
    preStore.setAuthRecord('remote-a', 'codex', { status: 'logged_in', method: 'api-key', updatedAt: new Date().toISOString() });

    const includedRegistries = [];
    const promptSections = new Map();
    const effectCleanups = [];
    const startedActivations = [];
    const sentMessages = [];
    let maxDepthValue = 1;
    let resolveChildTurn;

    const nativeParent = {
      id: 'std-parent-1',
      status: 'running',
      session: { id: 'std-parent-1', header: { id: 'std-parent-1', cwd: localWs, origin: 'user', delegationDepth: 0 } },
      model: {
        _cur: { provider: 'deepseek-account', model: 'deepseek-chat' },
        current() { return this._cur; },
        select(next) { this._cur = next; },
      },
      options: { provider: 'deepseek-account', model: 'deepseek-chat', subagentDepth: 0 },
    };
    const remoteStdParent = {
      id: 'std-remote-1',
      status: 'idle',
      session: { id: 'std-remote-1', header: { id: 'std-remote-1', cwd: remoteAnchor, origin: 'user', delegationDepth: 0 } },
      model: {
        _cur: { provider: 'codex', model: 'gpt-6.2-sol' },
        current() { return this._cur; },
        select(next) { this._cur = next; },
      },
      options: { provider: 'codex', model: 'gpt-6.2-sol', subagentDepth: 0 },
    };
    const agentsMap = new Map([
      [nativeParent.id, nativeParent],
      [remoteStdParent.id, remoteStdParent],
    ]);
    let presetSelectCalls = 0;
    const services = {
      llm: {
        registerAdapter() { return () => {}; },
        listProviders() { return [{ id: 'deepseek-account', name: 'DeepSeek' }, { id: 'codex', name: 'Codex' }, { id: 'antigravity', name: 'Antigravity' }]; },
        async listModels(pid) {
          if (pid === 'deepseek-account') return [{ provider: 'deepseek-account', id: 'deepseek-chat', name: 'DeepSeek Chat' }];
          return [];
        },
      },
      agents: {
        get(id) { return agentsMap.get(id); },
        turnBoundaryOf() { return { openTurnStartSeq: null, lastTurn: 0 }; },
      },
      agentPresets: {
        presetForSession() { return 'standard'; },
        list() { return [{ id: 'ptc' }, { id: 'chat' }, { id: 'standard' }]; },
        async select() { presetSelectCalls++; },
      },
      subagents: {
        getProvider(name) { return name === 'spawn' ? { name: 'spawn' } : undefined; },
        resolveMaxDepth() { return maxDepthValue; },
        async startActivation(spec) {
          startedActivations.push(spec);
          return {
            childId: spec.childId,
            name: spec.name || `agent-${startedActivations.length}`,
            result: new Promise((resolve) => { resolveChildTurn = resolve; }),
            dispose() {},
          };
        },
        async sendMessage(_parent, childId, blocks) {
          sentMessages.push({ childId, text: blocks[0]?.text });
          return 'msg-parity-1';
        },
      },
      tools: {
        include(registry) {
          includedRegistries.push(registry);
          return () => {
            const idx = includedRegistries.indexOf(registry);
            if (idx >= 0) includedRegistries.splice(idx, 1);
          };
        },
        getAll(scope) {
          return includedRegistries.flatMap((r) => r.getAll(scope));
        },
        get(name, scope) {
          for (const r of includedRegistries) {
            const found = r.get(name, scope);
            if (found) return found;
          }
          return undefined;
        },
      },
      systemPrompt: {
        getSectionOrder(key) { return key === 'TOOL_SUBAGENT' ? 2800 : 1000; },
        section(sec) {
          promptSections.set(sec.name, sec);
          return () => { promptSections.delete(sec.name); };
        },
      },
    };
    const eventHandlers = new Map();
    const makeStrictCtx = (allowed) => {
      const allowedSet = new Set(allowed);
      const base = {
        logger: { info() {}, warn() {}, error() {} },
        get(key) { return services[key]; },
        inject(deps, cb) {
          if (deps.every((d) => services[d])) {
            cb(makeStrictCtx([...allowedSet, ...deps]));
          }
        },
        effect(fn) {
          const dispose = fn();
          if (typeof dispose === 'function') effectCleanups.push(dispose);
          return () => { if (typeof dispose === 'function') dispose(); };
        },
        on(ev, fn) {
          if (!eventHandlers.has(ev)) eventHandlers.set(ev, []);
          eventHandlers.get(ev).push(fn);
        },
        emit() {},
      };
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (typeof prop === 'symbol' || prop in target) return Reflect.get(target, prop, receiver);
          if (allowedSet.has(prop)) return services[prop];
          throw new Error(`cannot get property "${String(prop)}" without inject`);
        },
      });
    };

    const strictCtx = makeStrictCtx(['llm', 'agents', 'agentPresets']);
    applyPlugin(strictCtx, { dataDir });

    // 1. Exactly the 5 subagent tools are included via DSH 0.3 `ctx.tools.include()` (no dsh_schedule / dsh_job duplication)
    const unscopedDefs = services.tools.getAll();
    const byName = new Map(unscopedDefs.map((d) => [d.name, d]));
    assert.deepEqual(
      [...byName.keys()].sort(),
      ['dsh_list_subagents', 'dsh_list_targets', 'dsh_send_subagent_message', 'dsh_spawn_subagent', 'dsh_wait_subagent']
    );

    // 2. Every registered tool has explicit parameter types & PTC-compatible output.schema
    for (const [toolName, def] of byName) {
      assert.equal(def.parameters.type, 'object', `${toolName} parameters root must be object`);
      assert.deepEqual(def.output.schema, { type: 'object', additionalProperties: true });
      assert.equal(typeof def.output.render, 'function');
      for (const [pk, prop] of Object.entries(def.parameters.properties || {})) {
        assert.ok(typeof prop.type === 'string', `${toolName}.${pk} missing type`);
        if (prop.type === 'array') assert.ok(prop.items && typeof prop.items.type === 'string', `${toolName}.${pk} missing items.type`);
      }
      assert.equal(def.isConcurrencySafe(), toolName !== 'dsh_send_subagent_message');
    }

    // 3. Per-scope lookup hides tools from external providers, depth >= maxDepth (including maxDepth=0), and shows for native models
    const spawnDef = byName.get('dsh_spawn_subagent');
    assert.equal(services.tools.get('dsh_spawn_subagent', nativeParent), spawnDef);
    assert.equal(services.tools.getAll(nativeParent).length, 5);
    assert.equal(services.tools.get('dsh_spawn_subagent', remoteStdParent), undefined);
    assert.equal(services.tools.getAll(remoteStdParent).length, 0);

    const depth1Child = {
      id: 'child-depth-1',
      session: { id: 'child-depth-1', header: { id: 'child-depth-1', cwd: localWs, origin: 'subagent', delegationDepth: 1 } },
      model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-chat' }) },
      options: { subagentDepth: 1 },
    };
    assert.equal(services.tools.get('dsh_spawn_subagent', depth1Child), undefined);
    maxDepthValue = 2;
    assert.equal(services.tools.get('dsh_spawn_subagent', depth1Child), spawnDef);
    maxDepthValue = 0;
    assert.equal(services.tools.get('dsh_spawn_subagent', nativeParent), undefined);
    assert.equal(services.tools.getAll(nativeParent).length, 0);
    maxDepthValue = 1;

    // 4. System prompt guidance appears ONLY when dsh_spawn_subagent is visible for that scope (DSH 0.3 AssembleContext has no toolSet)
    const sec = promptSections.get('plugin:dsh-multi-agent:subagents');
    assert.ok(sec);
    assert.match(sec.text({ scope: nativeParent }), /dsh_spawn_subagent/);
    assert.equal(sec.text({ scope: remoteStdParent }), '');
    maxDepthValue = 0;
    assert.equal(sec.text({ scope: nativeParent }), '');
    maxDepthValue = 1;

    // 5. Blank remote session created in `standard` preset stays in `standard` with `codex` (no hijack)
    for (const fn of eventHandlers.get('agent/created') || []) fn({ agent: remoteStdParent });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(presetSelectCalls, 0);
    assert.equal(remoteStdParent.model.current().provider, 'codex');

    // 6. Native DeepSeek parent lists targets (sees local & RemoteA SSH host) and spawns remote Codex child
    const targetsRes = await byName.get('dsh_list_targets').execute({}, { agent: nativeParent });
    assert.equal(targetsRes.ok, true);
    assert.equal(targetsRes.targets.find((t) => t.target === 'dsh').defaultPreset, 'standard');
    const remoteHostInfo = targetsRes.availableHosts.find((h) => h.hostId === 'remote-a');
    assert.equal(remoteHostInfo?.engines.codex, true);

    const spawnedRemote = await spawnDef.execute(
      { target: 'codex', host: 'RemoteA', name: 'remote-coder', prompt: 'inspect remote repo' },
      { agent: nativeParent }
    );
    assert.equal(spawnedRemote.ok, true);
    assert.equal(spawnedRemote.hostId, 'remote-a');
    assert.equal(spawnedRemote.isRemote, true);
    assert.equal(spawnedRemote.isCrossHost, true);
    assert.equal(spawnedRemote.cwd, '/home/dev/work');
    assert.equal(spawnedRemote.delivery, 'parent');
    assert.equal(startedActivations[0].agentPreset, 'chat');
    assert.equal(startedActivations[0].agentOptions.provider, 'codex');
    // Regression (L3 SUB-02): cross-host remote child prompt explicitly states it already runs on the target host
    assert.match(startedActivations[0].prompt[0].text, /already running directly on host "RemoteA" in "\/home\/dev\/work"/);
    assert.match(startedActivations[0].prompt[0].text, /do not run ssh to "RemoteA"/i);
    assert.match(startedActivations[0].prompt[0].text, /inspect remote repo$/);

    // 7. sendSubagentMessage works with short slug `name` (not only UUID `childId`)
    const msgRes = await byName.get('dsh_send_subagent_message').execute(
      { child_id: 'remote-coder', message: 'also run tests' },
      { agent: nativeParent }
    );
    assert.equal(msgRes.ok, true);
    assert.equal(msgRes.childId, spawnedRemote.childId);
    assert.equal(sentMessages[0].childId, spawnedRemote.childId);

    // 8. Local cwd override is forwarded to startActivation for target='dsh'
    const spawnedLocalDsh = await spawnDef.execute(
      { target: 'dsh', host: 'local', cwd: overrideWs, prompt: 'summarize' },
      { agent: remoteStdParent }
    );
    assert.equal(spawnedLocalDsh.ok, true);
    assert.equal(startedActivations[1].agentPreset, 'standard');
    assert.equal(startedActivations[1].cwd, fs.realpathSync(overrideWs));

    // 9. waitSubagents honors AbortSignal & matches by child name
    const waitAc = new AbortController();
    const waitPromise = byName.get('dsh_wait_subagent').execute(
      { child_ids: ['remote-coder'], timeout_seconds: 30 },
      { agent: nativeParent, signal: waitAc.signal }
    );
    setTimeout(() => waitAc.abort(new Error('cancelled by parent')), 25);
    await assert.rejects(waitPromise, /cancelled by parent/i);
    resolveChildTurn?.({ stopReason: 'completed', output: [{ type: 'text', text: 'all good' }] });

    // 10. Invalid args fail loudly
    await assert.rejects(
      spawnDef.execute({ target: 'unknown-engine', prompt: 'hi' }, { agent: nativeParent }),
      /Invalid arguments/i
    );

    // 11. Dispose cleanly unregisters all 5 tools and the prompt section
    for (const cleanup of effectCleanups.reverse()) await cleanup();
    assert.equal(includedRegistries.length, 0);
    assert.equal(promptSections.size, 0);
  });

  await test('spawnBtwNode follows local native DSH parent model by default and routes @remoteHost to external engine', async () => {
    const dataDir = path.join(tmpRoot, 'btw-native-default');
    const localWs = path.join(tmpRoot, 'btw-native-ws');
    fs.mkdirSync(localWs, { recursive: true });
    const store = new BridgeStore({ dataDir });
    store.upsertHost({ id: 'remote-b', name: 'RemoteB', type: 'ssh', sshTarget: 'remote-b' });
    const remoteAnchor = store.getAnchorDir('remote-b', 'mnt-b');
    fs.mkdirSync(remoteAnchor, { recursive: true });
    store.addMountRecord({ id: 'mnt-b', hostId: 'remote-b', title: 'RemoteB · Repo', remotePath: '/home/dev/repo', localAnchor: remoteAnchor });

    const activations = [];
    const parentAgent = {
      id: 'btw-std-parent',
      session: { id: 'btw-std-parent', header: { id: 'btw-std-parent', cwd: localWs }, events: [] },
      model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'max' }) },
    };
    const ctx = {
      agents: { get: (id) => (id === parentAgent.id ? parentAgent : undefined) },
      get(key) {
        if (key === 'subagents') {
          return {
            getProvider: (p) => (p === 'spawn' ? { name: 'spawn' } : undefined),
            resolveMaxDepth: () => 1,
            async startActivation(spec) {
              activations.push(spec);
              return { childId: spec.childId, name: 'btw-1', result: Promise.resolve({ stopReason: 'completed', output: [] }) };
            },
          };
        }
        if (key === 'llm') {
          return {
            listProviders: () => [{ id: 'deepseek-account' }],
            listModels: async () => [{ provider: 'deepseek-account', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
          };
        }
        if (key === 'agentPresets') {
          return { list: async () => [{ id: 'standard' }, { id: 'chat' }] };
        }
        return undefined;
      },
    };
    const mountManager = new MountManager({ store, hostRunner: {}, logger: { info() {}, warn() {}, error() {} } });
    const codexStub = {
      isEnabled: () => true,
      getDefaultSelection: () => ({ provider: 'codex', model: 'gpt-6.2-sol', reasoningEffort: 'low' }),
      resolveCodexModelSelection: (m, e) => ({ model: m, effort: e }),
    };
    const agStub = { isEnabled: () => false };
    const bridge = new SubagentBridge({
      ctx,
      store,
      mountManager,
      authManager: { isAuthorizedForRun: () => true },
      antigravity: agStub,
      codex: codexStub,
      logger: { info() {}, warn() {}, error() {} },
    });

    const localBtw = await bridge.spawnBtwNode(parentAgent.id, { question: 'explain this function' });
    assert.equal(localBtw.target, 'dsh');
    assert.equal(activations[0].agentPreset, 'standard');
    assert.equal(activations[0].agentOptions.provider, 'deepseek-account');

    const remoteBtw = await bridge.spawnBtwNode(parentAgent.id, { question: 'check remote logs', host: 'RemoteB' });
    assert.equal(remoteBtw.target, 'codex');
    assert.equal(remoteBtw.isRemote, true);
    assert.equal(activations[1].agentPreset, 'chat');
    assert.equal(activations[1].agentOptions.provider, 'codex');
  });

  await test('DSH 0.3.0-rc.2 compatibility regressions: subagentModelSelection, maxDepth=0, non-DeepSeek labels, persistence.open, deriveMessages, /btw wording, session-store', async () => {
    const dataDir = path.join(tmpRoot, 'dsh-030-compat');
    const ws = path.join(tmpRoot, 'dsh-030-ws');
    fs.mkdirSync(ws, { recursive: true });
    const store = new BridgeStore({ dataDir });
    store.updateSettings({ subagents: { enabled: true } });

    const activations = [];
    let maxDepth = 1;
    let allowedRoutes = [
      { provider: 'deepseek-account', model: 'deepseek-flash', label: 'DeepSeek Flash' },
      { provider: 'openrouter', model: 'qwen-3-coder', label: 'Qwen 3 Coder' },
    ];
    let defaultRoute = { provider: 'deepseek-account', model: 'deepseek-flash', label: 'DeepSeek Flash' };

    const parentAgent = {
      id: 'parent-030',
      session: { id: 'parent-030', header: { id: 'parent-030', cwd: ws, delegationDepth: 0 } },
      model: { current: () => ({ provider: 'antigravity', model: 'gemini-4-neon' }) },
    };

    const ctx = {
      agents: { get: (id) => (id === parentAgent.id ? parentAgent : undefined) },
      get(key) {
        if (key === 'subagents') {
          return {
            getProvider: (p) => (p === 'spawn' ? { name: 'spawn' } : undefined),
            resolveMaxDepth: () => maxDepth,
            async startActivation(spec) {
              activations.push(spec);
              return {
                childId: spec.childId,
                name: spec.name || `child-${activations.length}`,
                result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }] }),
                dispose() {},
              };
            },
          };
        }
        if (key === 'subagentModelSelection') {
          return {
            allowedRoutes: () => allowedRoutes,
            defaultRoute: () => defaultRoute,
          };
        }
        if (key === 'llm') {
          return {
            listProviders: () => [
              { id: 'deepseek-account', name: 'DeepSeek' },
              { id: 'openrouter', name: 'OpenRouter' },
            ],
            listModels: async (providerId) => {
              if (providerId === 'deepseek-account') {
                return [
                  { provider: 'deepseek-account', id: 'deepseek-pro', name: 'DeepSeek Pro' },
                  { provider: 'deepseek-account', id: 'deepseek-flash', name: 'DeepSeek Flash' },
                ];
              }
              if (providerId === 'openrouter') {
                return [{ provider: 'openrouter', id: 'qwen-3-coder', name: 'Qwen 3 Coder' }];
              }
              return [];
            },
          };
        }
        if (key === 'agentPresets') {
          return { list: async () => [{ id: 'standard' }, { id: 'chat' }] };
        }
        if (key === 'agentDefaultModel') {
          return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-pro' }) };
        }
        return undefined;
      },
    };

    const mountManager = new MountManager({ store, hostRunner: {}, logger: { info() {}, warn() {}, error() {} } });
    const bridge = new SubagentBridge({
      ctx,
      store,
      mountManager,
      authManager: { isAuthorizedForRun: () => true },
      antigravity: { isEnabled: () => true, getDefaultSelection: () => ({ provider: 'antigravity', model: 'gemini-4-neon', reasoningEffort: 'medium' }) },
      codex: { isEnabled: () => false },
      logger: { info() {}, warn() {}, error() {} },
    });

    // 1. Official subagentModelSelection allowedRoutes & defaultRoute override agentDefaultModel
    const targets = await bridge.listTargets(parentAgent.id);
    const dshTarget = targets.targets.find((t) => t.target === 'dsh');
    assert.ok(dshTarget);
    assert.equal(dshTarget.available, true);
    assert.equal(dshTarget.defaultModel?.model, 'deepseek-flash', 'defaultRoute must beat agentDefaultModel (deepseek-pro)');
    assert.deepEqual(dshTarget.models.map((m) => m.model), ['deepseek-flash', 'qwen-3-coder']);

    // Default spawn picks deepseek-flash (not deepseek-pro) and uses [DeepSeek] badge
    const spawnedDefault = await bridge.spawnSubagent(parentAgent.id, { target: 'dsh', prompt: 'scan files' });
    assert.equal(spawnedDefault.ok, true);
    assert.equal(activations[0].agentOptions.provider, 'deepseek-account');
    assert.equal(activations[0].agentOptions.model, 'deepseek-flash');
    assert.match(activations[0].label, /^\[DeepSeek\] /);

    // Explicit disallowed model (deepseek-pro) and substring bypass (deepseek) are rejected loudly
    await assert.rejects(
      bridge.spawnSubagent(parentAgent.id, { target: 'dsh', model: 'deepseek-pro', prompt: 'try disallowed model' }),
      /不在 DSH 子智能体允许的模型列表中/
    );
    await assert.rejects(
      bridge.spawnSubagent(parentAgent.id, { target: 'dsh', model: 'deepseek', prompt: 'try substring bypass' }),
      /不在 DSH 子智能体允许的模型列表中/
    );

    // When model selection is OFF (`allowedRoutes() === undefined`) with an explicit defaultRoute,
    // explicit override to another model is rejected while defaultRoute succeeds
    const savedAllowed = allowedRoutes;
    allowedRoutes = undefined;
    await assert.rejects(
      bridge.spawnSubagent(parentAgent.id, { target: 'dsh', model: 'deepseek-pro', prompt: 'override pinned default' }),
      /不在 DSH 子智能体允许的模型列表中/
    );
    const pinnedSpawn = await bridge.spawnSubagent(parentAgent.id, { target: 'dsh', prompt: 'use pinned default' });
    assert.equal(pinnedSpawn.ok, true);
    assert.equal(activations.at(-1).agentOptions.model, 'deepseek-flash');
    allowedRoutes = savedAllowed;

    // Non-DeepSeek native model gets accurate badge (never hardcoded [DeepSeek])
    const spawnedOpenRouter = await bridge.spawnSubagent(parentAgent.id, {
      target: 'dsh',
      model: 'qwen-3-coder',
      prompt: 'analyze module',
    });
    assert.equal(spawnedOpenRouter.ok, true);
    assert.equal(activations.at(-1).agentOptions.provider, 'openrouter');
    assert.equal(activations.at(-1).agentOptions.model, 'qwen-3-coder');
    assert.match(activations.at(-1).label, /^\[Qwen 3 Coder\] /);
    assert.doesNotMatch(activations.at(-1).label, /^\[DeepSeek\]/);

    // Helper direct badge check
    assert.equal(makeSubagentLabel('dsh', 'check', 'check', '', 'Qwen 3 Coder'), '[Qwen 3 Coder] check');
    assert.equal(makeBtwLabel({ target: 'dsh', explicitTarget: true, question: 'why?', targetTag: 'Qwen 3 Coder' }), '[BTW · Qwen 3 Coder] why?');

    // 2. maxDepth = 0 blocks delegation (listTargets & spawnSubagent), while user-initiated /btw still works
    maxDepth = 0;
    const blockedTargets = await bridge.listTargets(parentAgent.id);
    assert.equal(blockedTargets.ok, true);
    for (const t of blockedTargets.targets) {
      assert.equal(t.available, false, `target ${t.target} must be unavailable when maxDepth=0`);
      assert.match(t.reason, /maxDepth=0/);
    }
    await assert.rejects(
      bridge.spawnSubagent(parentAgent.id, { target: 'dsh', prompt: 'must fail at maxDepth=0' }),
      /maxDepth=0/
    );
    const btwAtZero = await bridge.spawnBtwNode(parentAgent.id, { target: 'dsh', question: 'still works for user /btw' });
    assert.equal(btwAtZero.target, 'dsh');
    maxDepth = 1;

    // 3. readChildSessionTurns uses DSH 0.3 sessionPersistence.open(cid, 'read') + handle.read() + Symbol.asyncDispose
    let disposed = false;
    const openCalls = [];
    const persistedTurns = await readChildSessionTurns({
      childId: 'persisted-child-030',
      agents: { get: () => undefined },
      sessionPersistence: {
        async open(cid, mode) {
          openCalls.push({ cid, mode });
          return {
            header: { id: cid, title: 'Child' },
            async read() {
              return {
                events: [
                  { type: 'user/message', data: { content: [{ type: 'text', text: 'question from disk' }] } },
                  { type: 'assistant/message', data: { content: [{ type: 'text', text: 'answer from disk' }] } },
                ],
              };
            },
            async [Symbol.asyncDispose]() { disposed = true; },
          };
        },
      },
      activations: new Map(),
    });
    assert.deepEqual(openCalls, [{ cid: 'persisted-child-030', mode: 'read' }]);
    assert.equal(disposed, true);
    assert.equal(persistedTurns.turns.length, 2);
    assert.equal(persistedTurns.turns[1].text, 'answer from disk');

    // 4. extractSessionTurns & extractAgentTranscriptEntries prefer deriveMessages() and snapshotEvents() (no .messages() or .log)
    const derivedAgent = {
      session: {
        deriveMessages: () => [
          { role: 'user', content: [{ type: 'text', text: 'hi derived' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'hello derived' }] },
        ],
      },
    };
    assert.equal(extractSessionTurns(derivedAgent).length, 2);
    assert.deepEqual(extractAgentTranscriptEntries(derivedAgent), ['[User]\nhi derived', '[Assistant]\nhello derived']);

    const snapshotOnlyAgent = {
      session: {
        snapshotEvents: () => [
          { type: 'user/message', data: { content: 'hi snapshot' } },
          { type: 'assistant/message', data: { content: 'hello snapshot' } },
        ],
      },
    };
    assert.equal(extractSessionTurns(snapshotOnlyAgent).length, 2);
    assert.deepEqual(extractAgentTranscriptEntries(snapshotOnlyAgent), ['[User]\nhi snapshot', '[Assistant]\nhello snapshot']);

    // 5. CommandsBridge /btw description and empty-arg usage no longer falsely claim read-only
    const registeredCmds = new Map();
    const cmdBridge = new CommandsBridge({
      ctx,
      store,
      drivers: [{ providerId: 'antigravity', isEnabled: () => true }],
      subagentBridge: bridge,
      logger: { info() {}, warn() {}, error() {} },
    });
    const fakeAgent = {
      id: 'cmd-test-030',
      model: { current: () => ({ provider: 'antigravity', model: 'gemini-4-neon' }) },
      ctx: {
        commands: {
          register: (spec) => { registeredCmds.set(spec.name, spec); return () => registeredCmds.delete(spec.name); },
          find: () => null,
        },
      },
    };
    cmdBridge.syncAgent(fakeAgent, 'external-agent');
    const btwCmd = registeredCmds.get('btw');
    assert.ok(btwCmd);
    assert.doesNotMatch(btwCmd.description, /read-only|只读/i);
    const emptyRes = await btwCmd.handler({ agent: fakeAgent, rawInput: '' });
    assert.equal(emptyRes.kind, 'error');
    assert.doesNotMatch(emptyRes.text, /read-only|只读/i);

    // 6. tool-trajectory.js resolves appendPluginRecord from @deepseek-ai/dsh-session-store ahead of @deepseek-ai/dsh-session
    const fakeStorePkgDir = path.join(tmpRoot, 'fake-dsh-session-store');
    const fakeLegacyPkgDir = path.join(tmpRoot, 'fake-dsh-session');
    fs.mkdirSync(path.join(fakeStorePkgDir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(fakeLegacyPkgDir, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(fakeStorePkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-session-store', type: 'module', main: 'lib/index.js' }));
    fs.writeFileSync(path.join(fakeStorePkgDir, 'lib', 'index.js'), 'export function appendPluginRecord() { return "from-session-store"; }\n');
    fs.writeFileSync(path.join(fakeLegacyPkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-session', type: 'module', main: 'lib/index.js' }));
    fs.writeFileSync(path.join(fakeLegacyPkgDir, 'lib', 'index.js'), 'export function appendPluginRecord() { return "from-legacy-session"; }\n');

    const freshTrajectory = await import('../../src/tool-trajectory.js?v=test-dsh-030');
    const resolvedFn = await freshTrajectory.resolveAppendPluginRecord({
      get(key) {
        if (key === 'pluginPackages') {
          return {
            resolution: {
              entries: [
                { name: '@deepseek-ai/dsh-session', packageDir: fakeLegacyPkgDir },
                { name: '@deepseek-ai/dsh-session-store', packageDir: fakeStorePkgDir },
              ],
            },
          };
        }
        return undefined;
      },
    });
    assert.equal(typeof resolvedFn, 'function');
    assert.equal(resolvedFn(), 'from-session-store');

    // 7. readSessionPermissions preserves `auto` subagent `approval: never` from permissionState()
    //    and fails closed on `read-only` if resolve() throws
    const autoSubagentPerms = readSessionPermissions({
      get: (k) => (k === 'permissionPresets' ? {
        current: () => 'auto',
        resolve: () => ({ sandbox: 'danger-full-access', approval: 'ask' }),
        permissionState: () => ({ preset: 'auto', sandbox: 'danger-full-access', approval: 'never' }),
      } : undefined),
    }, { session: { id: 'auto-sub', snapshotEvents: () => [] } });
    assert.equal(autoSubagentPerms.sandbox, 'danger-full-access');
    assert.equal(autoSubagentPerms.approval, 'never');

    const failedReadOnlyPerms = readSessionPermissions({
      get: (k) => (k === 'permissionPresets' ? {
        current: () => 'read-only',
        resolve: () => { throw new Error('unloaded preset'); },
      } : undefined),
    }, { session: { id: 'ro-err', snapshotEvents: () => [] } });
    assert.equal(failedReadOnlyPerms.sandbox, 'read-only');
    assert.equal(failedReadOnlyPerms.approval, 'ask');
  });
}
