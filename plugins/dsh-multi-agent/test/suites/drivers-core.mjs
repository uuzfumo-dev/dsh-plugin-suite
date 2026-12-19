import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { mock } from 'node:test';
import { BridgeStore } from '../../src/store.js';
import {
  HostRunner,
  resolveLocalNodeBinary,
  buildAcpSpawnSpec,
  buildCodexSpawnSpec,
} from '../../src/host-runner.js';
import { prepareMainChatAttachments, sanitizeAttachmentFilename, buildRemoteAttachmentSyncScript } from '../../src/attachments-bridge.js';
import { AuthManager } from '../../src/auth-manager.js';
import { MountManager } from '../../src/mount-manager.js';
import { CommandsBridge } from '../../src/commands-bridge.js';
import { SubagentBridge } from '../../src/subagent-bridge.js';
import { isFullAccessPermission, mapToCodexPolicy } from '../../src/permission-bridge.js';
import {
  EXTERNAL_TOOL_EVENT_TYPE,
  buildAcpToolEvent,
  buildCodexToolEvent,
  createTurnToolTracker,
} from '../../src/tool-trajectory.js';
import { AcpProcessClient, DEFAULT_ANTIGRAVITY_MODELS } from '../../src/drivers/acp-client.js';
import { CodexAppServerClient, DEFAULT_CODEX_MODELS } from '../../src/drivers/codex-client.js';
import {
  AntigravityDriver,
  buildGroupedCatalog,
  classifyAntigravityError,
  inferAntigravityContextWindow,
  normalizeAntigravityTurnUsage,
  createContextWindowReporter,
  uncachedPromptTokens,
  formatToolTrajectoryEntry,
  extractCommittedUserTurnHashes,
  extractPriorUserTurnHashes,
  isConversationRewound,
  extractLatestUserPrompt,
  extractPurposeTitle,
  neutralizeSlashCommandsForBtw,
  isReadOnlyBtwToolCall,
} from '../../src/drivers/antigravity.js';
import {
  CodexDriver,
  normalizeCodexCatalog,
  inferCodexContextWindow,
  extractCodexContextWindow,
  normalizeCodexTokenUsage,
  buildCodexSandboxPolicy,
  formatCodexItemTrajectory,
} from '../../src/drivers/codex.js';
import {
  buildAgentTranscriptSnapshot,
  extractAgentTranscriptEntries,
  extractPriorMessagesTranscript,
} from '../../src/drivers/driver-runtime.js';

export async function run({ test, tmpRoot, REPO_ROOT }) {
  await test('Request context learns changed windows immediately for the selected provider and model', async () => {
    const resolved = { provider: 'codex', id: 'model-a', context: { contextWindow: 200000 } };
    const previous = { provider: 'codex', model: 'model-a', contextWindow: '240000', systemPromptUpdate: 'in-history', reasoningEffort: 'high' };
    const records = [];
    const report = createContextWindowReporter({
      requestContext: () => previous,
      append(...args) {
        records.push(args);
        return Promise.reject(new Error('test append failure'));
      },
    }, resolved, 'low');
    for (const size of [240000, '0', '-1', Infinity, NaN, 'invalid', '260000.4', 260000, 270000]) report(size);
    assert.deepEqual(records, [
      ['request/context', { ...previous, contextWindow: 260000 }],
      ['request/context', { ...previous, contextWindow: 270000 }],
    ]);
    await new Promise(setImmediate);
    for (const [fallback, context] of [[' medium ', { reasoningEffort: 'medium' }], [' ', {}]]) {
      const fresh = createContextWindowReporter({
        append(...args) { records.push(args); },
      }, { ...resolved, context: { contextWindow: '200000' } }, fallback);
      const before = records.length;
      for (const size of ['200000', 0, -1, '250000.6', 250001]) fresh(size);
      assert.deepEqual(records.splice(before), [
        ['request/context', { provider: 'codex', model: 'model-a', contextWindow: 250001, ...context }],
      ]);
    }
    for (const mismatch of [{ provider: 'antigravity' }, { model: 'model-b' }]) {
      const other = createContextWindowReporter({
        requestContext: () => ({ ...previous, ...mismatch }),
        append(...args) { records.push(args); throw new Error('test synchronous failure'); },
      }, resolved);
      other(200000);
      other(240000);
      assert.deepEqual(records.pop(), ['request/context', { provider: 'codex', model: 'model-a', contextWindow: 240000 }]);
    }
    assert.doesNotThrow(() => createContextWindowReporter(null, resolved)(240000));
    assert.equal(uncachedPromptTokens(300, 600, 100, 120, 1170, 50), 300);
    assert.equal(uncachedPromptTokens(1000, 600, 100, 120, 1170, 50), 300);
    assert.equal(uncachedPromptTokens(300, 600, 100, 120, 1120, 50), 300);
    assert.deepEqual(normalizeCodexTokenUsage({ last: {
      inputTokens: 300, cachedInputTokens: 600, cacheWriteInputTokens: 100,
      outputTokens: 120, reasoningOutputTokens: 50, totalTokens: 1170,
    } }), { inputTokens: 300, cacheReadTokens: 600, cacheWriteTokens: 100, outputTokens: 120, reasoningTokens: 50, totalTokens: 1170 });
  });

  await test('Both drivers learn context on Turn 1 and stream links according to the execution route', async () => {
    for (const engine of ['antigravity', 'codex']) {
      const isAcp = engine === 'antigravity';
      const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'preview-driver-' + engine) });
      const model = isAcp ? 'gemini-4-neon' : 'gpt-6.2-sol';
      const cwd = '/workspace/demo';
      for (const isRemote of [false, true]) {
        const sessionId = 'driver-' + engine + (isRemote ? '-remote' : '-local');
        const records = [];
        const selection = { provider: engine, model };
        const reasoningEffort = 'medium';
        const previous = isRemote ? undefined : {
          ...selection, contextWindow: 200000, systemPromptUpdate: 'in-history', reasoningEffort: 'high',
        };
        const session = {
          header: { cwd },
          requestContext: () => previous,
          append: (type, data) => records.push({ type, data }),
          appendPluginRecord: (type, data) => records.push({ type, data }),
        };
        const route = { ok: true, host: store.getLocalHost(), hostId: 'local', cwd, label: 'Demo', isRemote };
        const Driver = isAcp ? AntigravityDriver : CodexDriver;
        const driver = new Driver({
          ctx: { agents: new Map([[sessionId, { session }]]),
            agentPresets: { presetForSession: () => store.getPresetId() } },
          logger: { warn() {} },
          store,
          authManager: { isAuthorizedForRun: () => true },
          mountManager: { resolveRouteForCwd: () => route },
        });
        const record = () => records.filter((item) => item.type === 'request/context');
        const learned = { type: 'request/context', data: {
          ...(previous ?? { ...selection, reasoningEffort }), contextWindow: 220000,
        } };
        const parts = ['[source](file:///workspace/', 'demo/a.ts#L1C3)', ' [outside](file:///elsewhere/b.ts) [unfinished'];
        const full = parts.join('');
        const usage = { inputTokens: 2, outputTokens: 5, totalTokens: 7 };
        let listen;
        if (isAcp) {
          driver._ensureAcpSession = async () => ({
            acpSessionId: 'engine-session', sel: { baseModel: model },
            client: {
              setUpdateListener(_id, handler) { listen = handler; },
              async prompt() {
                listen({ sessionUpdate: 'usage_update', size: 220000 });
                listen({ sessionUpdate: 'usage_update', size: 220000 });
                assert.deepEqual(record(), [learned]);
                listen({ sessionUpdate: 'tool_call', toolCallId: 'tool-demo', name: 'write_file', status: 'completed',
                  rawInput: { path: cwd + '/a.ts', content: 'new\n' } });
                for (const text of parts) listen({ sessionUpdate: 'agent_message_chunk', content: { text } });
                return { stopReason: 'end_turn', usage: {
                  ...usage, cachedReadTokens: 4, thoughtTokens: 1, totalTokens: 12,
                } };
              },
            },
          });
        } else {
          driver._ensureCodexThread = async () => ({
            threadId: 'engine-session', sel: { model }, threadState: { model: 'old-model', usageModel: 'old-model' },
            client: {
              setThreadListener(_id, handler) {
                listen = handler;
                handler?.('thread/tokenUsage/updated', { tokenUsage: { modelContextWindow: 230000, last: usage } });
              },
              async startTurn() {
                listen('thread/tokenUsage/updated', { tokenUsage: { modelContextWindow: 230000 } });
                assert.deepEqual(record(), []);
                listen('thread/tokenUsage/updated', { tokenUsage: { modelContextWindow: 220000, last: usage } });
                assert.deepEqual(record(), [learned]);
                listen('item/completed', { item: { type: 'fileChange', id: 'tool-demo', changes: [{ path: cwd + '/a.ts', newText: 'new\n' }] } });
                for (const delta of parts) listen('item/agentMessage/delta', { delta });
                listen('item/completed', { item: { type: 'agentMessage', text: full } });
                listen('turn/completed', { turn: { status: 'completed' } });
                return { turn: { id: 'turn-1' } };
              },
            },
          });
        }
        const chunks = [];
        for await (const chunk of driver.stream({ sessionId, model, reasoningEffort, messages: [{ role: 'user', content: 'Run fixtures' }] })) chunks.push(chunk);
        assert.equal(chunks.at(-1).reason.kind, 'stop', chunks.at(-1).reason.failure?.message);
        const text = isRemote
          ? '[source](file:///workspace/demo/a.ts#L1C3) `outside` [unfinished'
          : '[source](./a.ts#L1) [outside](/elsewhere/b.ts) [unfinished';
        assert.equal(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text).join(''), text);
        assert.equal(chunks.find((chunk) => chunk.type === 'block-end' && chunk.block.type === 'text').block.text, text);
        assert.equal(chunks.find((chunk) => chunk.type === 'usage').usage.inputTokens, 2);
        assert.deepEqual(records.map((item) => item.type), ['request/context', EXTERNAL_TOOL_EVENT_TYPE]);
        const payload = records.at(-1).data;
        assert.deepEqual([payload.sessionId, payload.isRemote, payload.hostLabel], [sessionId, isRemote, route.label]);
        assert.equal(payload.diffs[0].added, 1);
      }
    }
  });

  await test('AntigravityDriver catalog aggregation, reasoning efforts, and deterministic tool trajectory', async () => {
    const groups = buildGroupedCatalog(DEFAULT_ANTIGRAVITY_MODELS);
    assert.equal(groups.length, 8);
    assert.equal(groups.some((g) => g.id === 'gemini-4-argon'), false);

    const neon = groups.find((g) => g.id === 'gemini-4-neon');
    assert.ok(neon);
    assert.deepEqual(neon.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(neon.efforts.map((e) => e.name), ['Low', 'Medium', 'High', 'XHigh']);
    assert.equal(neon.defaultEffort, 'high');

    const singleEffort = buildGroupedCatalog([{ modelId: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' }]);
    assert.equal(singleEffort.length, 1);
    assert.equal(singleEffort[0].id, 'gpt-oss-120b-medium');
    assert.equal(singleEffort[0].efforts, null);

    // Deterministic tool trajectory formatting (clean, emoji-free)
    const lineRun = formatToolTrajectoryEntry({
      name: 'run_command',
      status: 'running',
      rawInput: { command: 'pytest -q tests/' },
    });
    assert.equal(lineRun, '运行命令 · pytest -q tests/ …');

    const lineFail = formatToolTrajectoryEntry({
      kind: 'edit',
      status: 'failed',
      locations: [{ path: '/srv/app/main.py', line: 42 }],
      error: { message: 'Permission denied on /srv/app/main.py' },
    });
    assert.ok(lineFail.includes('编辑 · /srv/app/main.py:42 [失败]'));
    assert.ok(lineFail.includes('> error: Permission denied on /srv/app/main.py'));

    // Prompt extraction ignores runtime-context
    const prompt = extractLatestUserPrompt([
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer' },
      { role: 'user', source: { kind: 'runtime-context' }, content: 'system note' },
      { role: 'user', content: [{ type: 'text', text: 'check README' }, { type: 'file', attachment: { path: '/tmp/a.txt' } }] },
    ]);
    assert.equal(prompt, 'check README\n\n[Attached file: /tmp/a.txt]');

    // Session title parser unwraps DSH JSON message-array payloads cleanly
    assert.equal(
      extractPurposeTitle([
        { role: 'user', content: 'Generate the session title\n[{"seq":8,"text":"请只读运行 hostname 和 pwd"}]' },
      ], 'Codex 对话'),
      '请只读运行 hostname 和 pwd'
    );
  });

  await test('AntigravityDriver asks for a `[BTW]` side session in its origin conversation and neutralizes slash commands', async () => {
    const dataDir = path.join(tmpRoot, 'btw-driver-test');
    const store = new BridgeStore({ dataDir });
    const fakeAuth = { isAuthorizedForRun: () => true };
    const fakeMount = {
      resolveRouteForCwd: () => ({ ok: true, isRemote: false, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' }),
    };

    // The side session carries its origin conversation's permissions (workspace-write here)
    const permissions = () => [
      { type: 'permission/preset', data: { preset: 'workspace-write' } },
      { type: 'approval/policy', data: { policy: 'ask' } },
    ];
    const origin = { id: 'dsh-origin-1', session: { id: 'dsh-origin-1', header: { cwd: tmpRoot, origin: 'user' }, log: permissions() } };
    const side = (id, parentSession) => ({
      id,
      session: { id, header: { cwd: tmpRoot, origin: 'subagent', parentSession }, log: permissions() },
    });
    const agents = new Map([
      ['dsh-origin-1', origin],
      ['dsh-side-1', side('dsh-side-1', 'dsh-origin-1')],
      ['dsh-side-2', side('dsh-side-2', 'dsh-origin-gone')],
    ]);
    const asked = [];
    const driver = new AntigravityDriver({
      ctx: {
        agents: { get: (id) => agents.get(id) || null },
        userQuestions: {
          async ask(request) {
            asked.push(request);
            return { answers: [{ selected: ['Allow'] }] };
          },
        },
        get(k) { return this[k]; },
      },
      store,
      hostRunner: {},
      authManager: fakeAuth,
      mountManager: fakeMount,
    });
    const OPTIONS = [
      { optionId: 'allow_once', kind: 'allow_once', name: 'Allow' },
      { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' },
    ];
    const permission = (sessionId, name) => driver._handlePermission('Local', { sessionId, toolCall: { name }, options: OPTIONS });

    // Legacy runBtw method is retired
    assert.equal(typeof driver.runBtw, 'undefined');
    driver.activeTurns.set('side-acp-1', { dshSessionId: 'dsh-side-1', hostId: 'local', hostLabel: 'Local' });
    driver.activeTurns.set('side-acp-2', { dshSessionId: 'dsh-side-2', hostId: 'local', hostLabel: 'Local' });
    driver.btwSideSessions.add('side-acp-1');
    driver.btwSideSessions.add('side-acp-2');

    // Reading never nags; a command is asked in the origin conversation, and the card says where it came from
    assert.equal((await permission('side-acp-1', 'read_file')).optionId, 'allow_once');
    assert.equal(asked.length, 0);
    assert.equal((await permission('side-acp-1', 'run_command')).optionId, 'allow_once');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].agent, origin);
    assert.match(asked[0].questions[0].detail, /\/btw side thread/);

    // No origin conversation loaded → nothing can be asked, so the command is denied
    assert.equal((await permission('side-acp-2', 'run_command')).optionId, 'reject_once');
    assert.equal(asked.length, 1);

    // Read-only tool classifier & slash-command neutralization
    assert.equal(isReadOnlyBtwToolCall({ name: 'read_file' }), true);
    assert.equal(isReadOnlyBtwToolCall({ name: 'grep_search' }), true);
    assert.equal(isReadOnlyBtwToolCall({ name: 'edit_file' }), false);
    assert.equal(isReadOnlyBtwToolCall({ name: 'run_command' }), false);
    assert.equal(isReadOnlyBtwToolCall({ kind: 'execute' }), false);

    const sanitized = neutralizeSlashCommandsForBtw(
      '比较 `/plan` 和 /swarm，不要破坏 /plan/notes.md 或 /home/user/plan 或 https://a.b/plan',
      [{ name: 'my-skill' }]
    );
    assert.equal(sanitized.includes('`/\u200Bplan`'), true);
    assert.equal(sanitized.includes('/\u200Bswarm'), true);
    assert.equal(sanitized.includes('/plan/notes.md'), true);
    assert.equal(sanitized.includes('/home/user/plan'), true);
    assert.equal(sanitized.includes('https://a.b/plan'), true);
    assert.equal(neutralizeSlashCommandsForBtw('测试 /my-skill 调用', [{ name: 'my-skill' }]), '测试 /\u200Bmy-skill 调用');
  });

  await test('Codex spawn spec, catalog normalization, sandbox policies, and trajectory formatting', () => {
    // Local .js CLI path invokes process.execPath directly with isolated CODEX_HOME
    const localSpec = buildCodexSpawnSpec({
      host: { id: 'local', type: 'local', name: 'Local', cliPaths: { codex: '/opt/codex/bin/codex.js' }, env: { HTTPS_PROXY: 'http://127.0.0.1:7890' } },
      authDir: '/tmp/isolated-codex',
    });
    assert.equal(localSpec.command, process.execPath);
    assert.deepEqual(localSpec.args, ['/opt/codex/bin/codex.js', '-c', 'cli_auth_credentials_store="file"', 'app-server']);
    assert.equal(localSpec.env.CODEX_HOME, '/tmp/isolated-codex');
    assert.equal(localSpec.env.HTTPS_PROXY, 'http://127.0.0.1:7890');

    // Remote SSH spec exports CODEX_HOME safely without touching ~/.codex
    const sshSpec = buildCodexSpawnSpec({
      host: { id: 'gpu-1', type: 'ssh', name: 'GPU 1', sshTarget: 'gpu-1', cliPaths: {}, env: {} },
      authDir: '~/.dsh-agent-bridge/auth/codex',
    });
    assert.equal(sshSpec.command, 'ssh');
    const remoteScript = sshSpec.args[sshSpec.args.length - 1];
    assert.match(remoteScript, /export CODEX_HOME="\$AUTH_DIR"/);
    assert.match(remoteScript, /exec "\$CLI" '-c' 'cli_auth_credentials_store="file"' 'app-server'/);

    // Catalog normalization
    const cat = normalizeCodexCatalog(DEFAULT_CODEX_MODELS);
    assert.equal(cat.length, DEFAULT_CODEX_MODELS.length);
    const sol = cat.find((m) => m.id === 'gpt-6.2-sol');
    assert.ok(sol);
    assert.equal(sol.defaultEffort, 'low');
    assert.ok(sol.efforts.some((e) => e.id === 'xhigh' && e.name === 'XHigh'));
    assert.ok(sol.efforts.some((e) => e.id === 'ultra' && e.name === 'Ultra'));

    // Sandbox policies
    assert.deepEqual(buildCodexSandboxPolicy('read-only'), { type: 'readOnly', networkAccess: false });
    assert.deepEqual(buildCodexSandboxPolicy('workspace-write'), { type: 'workspaceWrite', writableRoots: [], networkAccess: false });
    assert.deepEqual(buildCodexSandboxPolicy('danger-full-access'), { type: 'dangerFullAccess' });

    // Trajectory formatting (clean, emoji-free)
    assert.equal(
      formatCodexItemTrajectory({ type: 'commandExecution', command: 'npm test', status: 'completed', exitCode: 0 }, 'completed'),
      '运行命令 · npm test'
    );
    assert.equal(
      formatCodexItemTrajectory({ type: 'fileChange', changes: [{ path: 'src/a.js' }, { path: 'src/b.js' }], status: 'inProgress' }, 'started'),
      '编辑 · src/a.js, src/b.js …'
    );
  });

  await test('CodexDriver stream, approvals, cold-restart thread/resume, /compact, and native thread/fork /btw', async () => {
    const dataDir = path.join(tmpRoot, 'codex-driver-test');
    const store = new BridgeStore({ dataDir });
    const fakeAuth = { isAuthorizedForRun: () => true };
    const fakeMount = {
      resolveRouteForCwd: () => ({ ok: true, isRemote: false, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' }),
    };

    const calls = [];
    const listeners = new Map();
    const deletedThreads = [];
    let threadSeq = 0;

    const fakeClient = {
      isAlive: () => true,
      async ensureStarted() {},
      setThreadListener(tid, fn) {
        if (fn) listeners.set(tid, fn);
        else listeners.delete(tid);
      },
      async startThread(opts) {
        threadSeq++;
        calls.push({ op: 'startThread', opts });
        return { thread: { id: `cx-thread-${threadSeq}` } };
      },
      async resumeThread(opts) {
        calls.push({ op: 'resumeThread', opts });
        return { thread: { id: opts.threadId } };
      },
      async forkThread(opts) {
        threadSeq++;
        calls.push({ op: 'forkThread', opts });
        return { thread: { id: `cx-fork-${threadSeq}` } };
      },
      async compactThread(tid) {
        calls.push({ op: 'compactThread', tid });
        setTimeout(() => {
          listeners.get(tid)?.('item/completed', { item: { id: 'cmp-1', type: 'contextCompaction', status: 'completed' } });
          listeners.get(tid)?.('turn/completed', { turn: { id: 'cmp-turn', status: 'completed' } });
        }, 5);
        return {};
      },
      async deleteThread(tid) {
        deletedThreads.push(tid);
      },
      async interruptTurn(tid, turnId) {
        calls.push({ op: 'interruptTurn', tid, turnId });
      },
      async startTurn(opts) {
        calls.push({ op: 'startTurn', opts });
        const tid = opts.threadId;
        const turnId = `turn-${calls.length}`;
        setTimeout(() => {
          const emit = listeners.get(tid);
          emit?.('turn/started', { turn: { id: turnId } });
          emit?.('item/reasoning/summaryTextDelta', { delta: 'Checking workspace...' });
          emit?.('item/started', { item: { id: 'it-1', type: 'commandExecution', command: 'ls -la', status: 'inProgress' } });
          emit?.('item/completed', { item: { id: 'it-1', type: 'commandExecution', command: 'ls -la', status: 'completed', exitCode: 0 } });
          emit?.('item/agentMessage/delta', { itemId: 'msg-1', delta: 'Checking ' });
          emit?.('item/agentMessage/delta', { itemId: 'msg-1', delta: 'files.' });
          emit?.('item/completed', { item: { type: 'agentMessage', id: 'msg-1', text: 'Checking files.' } });
          emit?.('item/completed', { item: { type: 'agentMessage', id: 'msg-2', text: 'Done.' } });
          emit?.('item/agentMessage/delta', { itemId: 'msg-3', delta: '# Result\n\n' });
          emit?.('item/agentMessage/delta', { itemId: 'msg-3', delta: 'Codex reply OK' });
          emit?.('thread/tokenUsage/updated', {
            tokenUsage: { last: { inputTokens: 1000, cachedInputTokens: 600, outputTokens: 120, totalTokens: 1120 } },
          });
          emit?.('turn/completed', { turn: { id: turnId, status: 'completed' } });
        }, 5);
        return { turn: { id: turnId } };
      },
    };

    const fakeAgent = {
      id: 'dsh-cx-1',
      session: { id: 'dsh-cx-1', header: { cwd: tmpRoot }, messages: () => [{ role: 'user', content: 'run ls' }] },
      model: { current: () => ({ provider: 'codex', model: 'gpt-6.2-sol', reasoningEffort: 'medium' }) },
    };

    let askCount = 0;
    const agents = new Map([['dsh-cx-1', fakeAgent]]);
    const mockCtx = {
      agents: { get: (id) => agents.get(id) || null },
      agentPresets: { presetForSession: () => 'external-agent' },
      userQuestions: {
        async ask() {
          askCount++;
          return { answers: [{ selected: ['Allow'] }] };
        },
      },
      get(k) { return this[k]; },
    };

    const driver = new CodexDriver({
      ctx: mockCtx,
      store,
      hostRunner: {},
      authManager: fakeAuth,
      mountManager: fakeMount,
    });
    driver.clients.set('local', fakeClient);

    // 1. Main stream creates thread, streams reasoning + tool trajectory + text + usage, persists link
    const chunks = [];
    for await (const c of driver.stream({
      sessionId: 'dsh-cx-1',
      model: 'gpt-6.2-sol',
      reasoningEffort: 'medium',
      messages: [{ role: 'user', content: 'run ls' }],
    })) {
      chunks.push(c);
    }
    assert.equal(chunks.some((c) => c.type === 'reasoning-delta' && c.text.includes('Checking workspace')), true);
    assert.equal(chunks.some((c) => c.type === 'reasoning-delta' && c.text.includes('ls -la')), true);
    assert.equal(chunks.some((c) => c.type === 'text-delta' && c.text === 'Codex reply OK'), true);
    const textBlocks = chunks.filter((c) => c.type === 'block-end' && c.block.type === 'text');
    assert.deepEqual(textBlocks.map((c) => c.block.text), ['Checking files.', 'Done.', '# Result\n\nCodex reply OK']);
    const finish = chunks[chunks.length - 1];
    assert.equal(finish.type, 'finish');
    assert.equal(finish.reason.kind, 'stop');
    const usageEvt = chunks.find((c) => c.type === 'usage');
    assert.equal(usageEvt?.usage?.cacheReadTokens, 600);
    assert.equal(store.getLink('dsh-cx-1')?.engine, 'codex');
    assert.equal(store.getLink('dsh-cx-1')?.threadId, 'cx-thread-1');

    // 2. Approval request on main thread routes through userQuestions
    driver.activeTurns.set('cx-thread-1', { dshSessionId: 'dsh-cx-1', hostLabel: 'Local' });
    const mainApproval = await driver._handleServerRequest('Local', 'item/commandExecution/requestApproval', {
      threadId: 'cx-thread-1',
      command: 'git status',
      reason: 'inspect repo',
    });
    driver.activeTurns.delete('cx-thread-1');
    assert.equal(mainApproval.decision, 'accept');
    assert.equal(askCount, 1);

    // 3. `[BTW]` side thread (`btwSideThreads`): DSH forbids a child session from raising a card, so each
    //    of its requests is asked in the origin conversation. The side thread carries that conversation's
    //    permissions, read-only here. Legacy runBtw is retired.
    assert.equal(typeof driver.runBtw, 'undefined');
    const permissions = (preset, approval) => [
      { type: 'permission/preset', data: { preset } },
      { type: 'approval/policy', data: { policy: approval } },
    ];
    const sideThread = (n, parentSessionId, [preset, approval] = ['read-only', 'ask']) => {
      agents.set(`dsh-cx-btw-${n}`, {
        id: `dsh-cx-btw-${n}`,
        session: { id: `dsh-cx-btw-${n}`, header: { cwd: tmpRoot, origin: 'subagent', parentSession: parentSessionId }, log: permissions(preset, approval) },
      });
      store.setLink(`dsh-cx-btw-${n}`, { engine: 'codex', hostId: 'local', threadId: `cx-btw-side-${n}`, parentSessionId, role: 'btw' });
      driver.btwSideThreads.add(`cx-btw-side-${n}`);
      driver.activeTurns.set(`cx-btw-side-${n}`, { dshSessionId: `dsh-cx-btw-${n}`, hostLabel: 'Local' });
      return `cx-btw-side-${n}`;
    };
    const request = (threadId, method, params) => driver._handleServerRequest('Local', method, { threadId, ...params });
    const COMMAND = { command: 'Get-Content hello.txt', reason: 'read the file the user asked about' };
    const PATCH = { changes: [{ path: 'foo.txt' }] };
    const QUESTION = { questions: [{ id: 'q1', question: 'Which file?', options: ['a.txt', 'b.txt'] }] };
    const asked = [];
    askCount = 0;
    const reply = (makeAnswers) => {
      mockCtx.userQuestions.ask = async (askRequest) => {
        askCount++;
        asked.push(askRequest);
        return { answers: makeAnswers(askRequest) };
      };
    };

    // Read-only: a patch is declined without asking. A read command is asked in the origin conversation, and
    // its card names the side thread without offering "Always" or promising that the sandbox blocks writes
    // (the Codex sandbox does not enforce read-only on every platform).
    const readOnlySide = sideThread(1, 'dsh-cx-1');
    assert.equal((await request(readOnlySide, 'item/fileChange/requestApproval', PATCH)).decision, 'decline');
    reply(() => [{ selected: ['Allow'] }]);
    assert.equal((await request(readOnlySide, 'item/commandExecution/requestApproval', COMMAND)).decision, 'accept');
    assert.equal(asked[0].agent, fakeAgent);
    assert.match(asked[0].questions[0].detail, /Get-Content hello\.txt[\s\S]*\/btw side thread/);
    assert.doesNotMatch(asked[0].questions[0].detail, /Read-only sandbox active/);
    assert.equal(asked[0].questions[0].options.some((o) => o.label === 'Always'), false);

    // A denial in the origin conversation declines the command
    reply(() => [{ selected: ['Deny'] }]);
    assert.equal((await request(readOnlySide, 'execCommandApproval', { command: 'Remove-Item hello.txt' })).decision, 'decline');
    assert.equal(askCount, 2);

    // Workspace-write: a patch and a question are asked in the origin conversation as well
    const writeSide = sideThread(4, 'dsh-cx-1', ['workspace-write', 'ask']);
    reply(({ questions }) => (questions[0].id === 'q1' ? [{ id: 'q1', selected: ['a.txt'] }] : [{ selected: ['Allow'] }]));
    assert.equal((await request(writeSide, 'item/fileChange/requestApproval', PATCH)).decision, 'accept');
    assert.deepEqual((await request(writeSide, 'item/tool/requestUserInput', QUESTION)).answers, { q1: { answers: ['a.txt'] } });
    assert.deepEqual(asked.slice(2).map((askRequest) => askRequest.agent), [fakeAgent, fakeAgent]);
    assert.equal(askCount, 4);

    // No ordinary origin conversation to ask (not loaded, or itself a subagent) → fail closed without prompting
    for (const [n, parentSessionId] of [[2, 'dsh-cx-gone'], [3, 'dsh-cx-btw-1']]) {
      const orphan = sideThread(n, parentSessionId);
      assert.equal((await request(orphan, 'item/commandExecution/requestApproval', COMMAND)).decision, 'decline');
      assert.equal((await request(orphan, 'item/fileChange/requestApproval', PATCH)).decision, 'decline');
      assert.deepEqual((await request(orphan, 'item/tool/requestUserInput', QUESTION)).answers, {});
    }

    // Full access, like its origin conversation: nothing is asked
    reply(() => [{ selected: ['Deny'] }]);
    const fullSide = sideThread(5, 'dsh-cx-1', ['danger-full-access', 'never']);
    assert.equal((await request(fullSide, 'item/commandExecution/requestApproval', COMMAND)).decision, 'accept');
    assert.equal((await request(fullSide, 'item/fileChange/requestApproval', PATCH)).decision, 'accept');
    assert.equal(askCount, 4);

    driver.activeTurns.clear();
    driver.btwSideThreads.clear();

    // 4. Native /compact calls thread/compact/start
    const cmpRes = await driver.runCompact({ agent: fakeAgent });
    assert.match(cmpRes.text, /Compacted Codex.*context/i);
    assert.equal(calls.some((c) => c.op === 'compactThread' && c.tid === 'cx-thread-1'), true);

    // 5. Cold restart resumes existing thread via thread/resume
    driver.loadedInProc.clear();
    for await (const _c of driver.stream({
      sessionId: 'dsh-cx-1',
      model: 'gpt-6.2-sol',
      reasoningEffort: 'low',
      messages: [
        { role: 'user', content: 'run ls' },
        { role: 'assistant', content: 'Codex reply OK' },
        { role: 'user', content: 'after restart' },
      ],
    })) {}
    assert.equal(calls.some((c) => c.op === 'resumeThread' && c.opts.threadId === 'cx-thread-1'), true);
  });

  // v0.1.1 Batch 1 regression coverage for the DSH token meter.
  await test('v0.1.1 Batch 1: Antigravity context windows and projected turn usage', async () => {
    const model = 'claude-opus-5-5';
    assert.equal(inferAntigravityContextWindow(model), 200000);
    assert.equal(inferAntigravityContextWindow('Claude-opus-1000K'), 1000000);
    assert.equal(inferAntigravityContextWindow('claude-opus_1m_preview'), 1000000);
    assert.equal(inferAntigravityContextWindow('claude-opus-1max'), 200000);
    assert.equal(inferAntigravityContextWindow('gpt-5'), 400000);
    assert.equal(inferAntigravityContextWindow('gemini-4-neon', '900000.4'), 900000);
    const invalidCounts = [NaN, Infinity, -Infinity, -1, 0, 0.4, 'bad'];
    for (const count of invalidCounts) {
      assert.equal(inferAntigravityContextWindow(model, count), 200000);
      assert.equal(normalizeAntigravityTurnUsage({ latestUsageUpdate: { used: count } }), null);
    }
    const catalog = buildGroupedCatalog([
      { modelId: 'gemini-test-low' },
      { modelId: 'gemini-test-high', contextWindow: 0.4, inputTokenLimit: '900000.4' },
      { modelId: 'gpt-oss-test-medium', context_window: 120000 },
      { modelId: 'claude-test', maxInputTokens: 180000 },
    ]);
    assert.deepEqual(catalog.map(({ id, contextWindow }) => [id, contextWindow]), [
      ['gemini-test', 900000], ['gpt-oss-test-medium', 120000], ['claude-test', 180000],
    ]);
    const mixedModels = [
      { modelId: 'gemini-4-neon', name: 'Gemini Neon', contextWindow: '960000' },
      { modelId: 'gemini-4-neon-low', contextWindow: 900000 },
      { modelId: 'gemini-4-neon-high' },
    ];
    const [grouped] = buildGroupedCatalog(mixedModels);
    assert.deepEqual(buildGroupedCatalog([...mixedModels].reverse()), [grouped]);
    assert.equal(grouped.name, 'Gemini Neon');
    assert.equal(grouped.contextWindow, 960000);
    assert.equal(grouped.defaultEffort, 'high');
    assert.deepEqual(grouped.efforts.map(({ id }) => id), ['low', 'high']);
    assert.equal(grouped.compositeByEffort.get('low'), 'gemini-4-neon-low');
    assert.equal(buildGroupedCatalog(mixedModels.slice(0, 2))[0].id, 'gemini-4-neon');

    const billed = { inputTokens: 37844581, cachedReadTokens: 37087690, outputTokens: 133484 };
    const usageUpdate = { sessionUpdate: 'usage_update', used: 185000, size: 1048576 };
    const aggUsage = {
      inputTokens: billed.inputTokens - billed.cachedReadTokens,
      cacheReadTokens: billed.cachedReadTokens,
      outputTokens: billed.outputTokens,
    };
    const projected = normalizeAntigravityTurnUsage({ aggUsage, latestUsageUpdate: usageUpdate });
    const pressure = projected.inputTokens + (projected.cacheReadTokens ?? 0) + (projected.cacheWriteTokens ?? 0);
    assert.equal(pressure, 185000);
    assert.equal(Math.round(projected.cacheReadTokens / pressure * 100), 98);
    assert.equal(projected.outputTokens, 133484);
    assert.equal(projected.totalTokens, 318484);
    assert.deepEqual(normalizeAntigravityTurnUsage({ latestUsageUpdate: usageUpdate }), {
      inputTokens: 185000, outputTokens: 0, totalTokens: 185000,
    });
    assert.deepEqual(normalizeAntigravityTurnUsage({
      aggUsage: { inputTokens: 2, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 5, reasoningTokens: 1 },
      latestUsageUpdate: { used: 100 },
    }), { inputTokens: 20, outputTokens: 2, cacheReadTokens: 30, cacheWriteTokens: 50, reasoningTokens: 1, totalTokens: 102 });
    const malformedUsage = {
      inputTokens: Infinity, outputTokens: '20.6', cacheReadTokens: 'bad',
      cacheWriteTokens: 7.6, reasoningTokens: -Infinity, totalTokens: NaN,
    };
    assert.deepEqual(normalizeAntigravityTurnUsage({ aggUsage: malformedUsage }), {
      inputTokens: 0, outputTokens: 21, cacheWriteTokens: 8,
    });
    assert.deepEqual(normalizeAntigravityTurnUsage({
      aggUsage: malformedUsage, latestUsageUpdate: { used: '35.6' },
    }), { inputTokens: 0, outputTokens: 21, cacheWriteTokens: 36, totalTokens: 57 });

    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'batch-1-antigravity') });
    const events = [];
    const route = { ok: true, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' };
    const driver = new AntigravityDriver({
      ctx: { emit(...args) { events.push(args); throw new Error('Broken models-updated subscriber'); } },
      store,
      authManager: { isAuthorizedForRun: () => true },
      mountManager: { resolveRouteForCwd: () => route },
    });
    let listener;
    let sessionCount = 0;
    let createdModels;
    const appliedModels = [];
    let usageUpdates = [{ ...usageUpdate, size: 900000 }];
    let responseUsage = billed;
    driver.clients.set('local', {
      isAlive: () => true,
      async ensureStarted() {},
      async newSession() { return { sessionId: `acp-batch-1-${++sessionCount}`, models: createdModels }; },
      async setModel(_sessionId, compositeModel) { appliedModels.push(compositeModel); },
      async setMode(_sessionId, mode) { return { ok: true, appliedMode: mode }; },
      setUpdateListener(_sessionId, fn) { listener = fn; },
      async prompt() {
        for (const update of usageUpdates) listener(update);
        return { stopReason: 'end_turn', usage: responseUsage };
      },
    });
    const windowFor = async (id) => (await driver.resolveModel(id)).context.contextWindow;
    const sessionId = 'batch-1-antigravity';
    const history = [];
    const streamUsage = async (selectedModel) => {
      const chunks = [];
      const user = { role: 'user', content: 'Test token usage' };
      for await (const chunk of driver.stream({
        sessionId, model: selectedModel, messages: [...history, user],
      })) chunks.push(chunk);
      assert.equal(chunks.at(-1)?.reason?.kind, 'stop', chunks.at(-1)?.reason?.failure?.message);
      history.push(user, { role: 'assistant', content: 'Usage reported' });
      return chunks.filter((chunk) => chunk.type === 'usage');
    };

    assert.equal(await windowFor(model), 200000);
    assert.equal(await windowFor('gemini-4-neon'), 1048576);
    assert.equal(await windowFor('gpt-oss-120b'), 128000);
    assert.deepEqual(await streamUsage('gemini-4-neon-high'), [{ type: 'usage', usage: projected }]);
    assert.equal(await windowFor(model), 200000);
    assert.deepEqual(events.splice(0), [['llm/models-updated', 'antigravity']]);

    usageUpdates = [usageUpdate, { ...usageUpdate, used: 0, size: 1000000 },
      ...invalidCounts.map((value) => ({ ...usageUpdate, used: value, size: value }))];
    assert.deepEqual(await streamUsage(`${model}-high`), [{ type: 'usage', usage: projected }]);
    assert.deepEqual(appliedModels, ['gemini-4-neon-high', `${model}-high`]);
    assert.equal(sessionCount, 1);
    assert.equal(await windowFor('gemini-4-neon'), 900000);
    assert.equal(await windowFor(model), 1000000);
    assert.equal(await windowFor(`${model}-low`), 1000000);
    assert.deepEqual(events, [['llm/models-updated', 'antigravity'], ['llm/models-updated', 'antigravity']]);

    usageUpdates = [];
    responseUsage = { ...billed, totalTokens: billed.inputTokens + billed.outputTokens };
    assert.deepEqual(await streamUsage(`${model}-high`), [
      { type: 'usage', usage: { ...aggUsage, totalTokens: responseUsage.totalTokens } },
    ]);

    for (const inputTokens of [1000, 300]) {
      responseUsage = { inputTokens, cachedReadTokens: 600, cachedWriteTokens: 100, outputTokens: 120, totalTokens: 1120 };
      const [chunk] = await streamUsage(`${model}-high`);
      assert.deepEqual(chunk.usage, {
        inputTokens: 300, cacheReadTokens: 600, cacheWriteTokens: 100, outputTokens: 120, totalTokens: 1120,
      });
      assert.equal(chunk.usage.inputTokens + chunk.usage.cacheReadTokens + chunk.usage.cacheWriteTokens, 1000);
    }
    responseUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    assert.deepEqual(await streamUsage(`${model}-high`), []);
    responseUsage = {
      inputTokens: '20.6', cachedReadTokens: -20, cachedWriteTokens: 'bad',
      outputTokens: Infinity, thoughtTokens: 1.6, totalTokens: NaN,
    };
    assert.deepEqual(await streamUsage(`${model}-high`), [{
      type: 'usage', usage: { inputTokens: 21, outputTokens: 0, reasoningTokens: 2 },
    }]);

    usageUpdates = [{ ...usageUpdate, used: 185000, size: 1000000 }];
    responseUsage = { inputTokens: 0, cachedReadTokens: billed.cachedReadTokens, outputTokens: 20 };
    assert.deepEqual(await streamUsage(`${model}-high`), [{
      type: 'usage', usage: { inputTokens: 0, cacheReadTokens: 185000, outputTokens: 20, totalTokens: 185020 },
    }]);
    responseUsage = { inputTokens: 185000, cachedWriteTokens: 185000, thoughtTokens: 0.4, totalTokens: 185000 };
    assert.deepEqual(await streamUsage(`${model}-high`), [{
      type: 'usage', usage: { inputTokens: 0, cacheWriteTokens: 185000, outputTokens: 0, totalTokens: 185000 },
    }]);
    assert.equal(events.length, 2);

    usageUpdates = [{ ...usageUpdate, used: 5000, size: 950000 },
      ...invalidCounts.map((value) => ({ ...usageUpdate, used: value, size: value }))];
    const compact = await driver.runCompact({ agent: { id: sessionId } });
    assert.match(compact.text, /5\.0K \/ 950\.0K tokens/);
    assert.equal(await windowFor(model), 950000);
    assert.equal(await windowFor('gemini-4-neon'), 900000);
    assert.deepEqual(events.slice(2), [['llm/models-updated', 'antigravity']]);

    events.length = 0;
    for (const [index, availableModels] of [mixedModels, [...mixedModels].reverse()].entries()) {
      const id = `default-model-${index}`;
      createdModels = { currentModelId: 'gemini-4-neon', availableModels };
      const { sel } = await driver._ensureAcpSession(route, id, undefined, 'low', 'default');
      assert.equal(sel.thoughtLevel, 'low');
      assert.equal(store.getLink(id).thoughtLevel, sel.thoughtLevel);
    }
    assert.deepEqual(events, [['llm/models-updated', 'antigravity']]);
  });

  await test('v0.1.1 Batch 1: Codex context windows and per-step usage precedence', async () => {
    const model = 'gpt-6.2-sol';
    assert.equal(inferCodexContextWindow('O4-mini'), 200000);
    assert.equal(inferCodexContextWindow(model), 400000);
    assert.equal(inferCodexContextWindow(model, '320000.6'), 320001);
    assert.equal(extractCodexContextWindow({ model_context_window: 272000.4 }), 272000);
    for (const count of [NaN, Infinity, -Infinity, -1, 0, 0.4, 'bad']) {
      assert.equal(inferCodexContextWindow(model, count), 400000);
      assert.equal(extractCodexContextWindow({ context_window: count }), null);
      assert.equal(extractCodexContextWindow({ modelContextWindow: count, context_window: '272000' }), 272000);
    }
    assert.deepEqual(normalizeCodexCatalog([
      { id: model, contextWindow: 320000.4 },
      { model: 'o3', contextWindow: 0.4, modelContextWindow: -1, maxContextTokens: '160000' },
    ]).map(({ id, contextWindow }) => [id, contextWindow]), [[model, 320000], ['o3', 160000]]);

    const last = { inputTokens: 1000, cachedInputTokens: 600, cacheWriteInputTokens: 100, outputTokens: 120, totalTokens: 1120 };
    const total = { inputTokens: 20000, cachedInputTokens: 5000, outputTokens: 600, totalTokens: 20600 };
    const zeroLast = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, totalTokens: 0 };
    const perStep = { inputTokens: 300, cacheReadTokens: 600, cacheWriteTokens: 100, outputTokens: 120, totalTokens: 1120 };
    const cumulative = { inputTokens: 15000, cacheReadTokens: 5000, outputTokens: 600, totalTokens: 20600 };
    for (const inputTokens of [last.inputTokens, perStep.inputTokens]) {
      const usage = normalizeCodexTokenUsage({ last: { ...last, inputTokens }, total });
      assert.deepEqual(usage, perStep);
      assert.equal(usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens, 1000);
    }
    assert.deepEqual(normalizeCodexTokenUsage({
      last: { inputTokens: 1000, cacheWriteInputTokens: 1000, totalTokens: 1000 },
    }), { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1000, totalTokens: 1000 });
    assert.deepEqual(normalizeCodexTokenUsage({ last: zeroLast, total }), cumulative);
    assert.equal(normalizeCodexTokenUsage({ total }, { preferLastOnly: true }), null);
    const malformedUsage = {
      inputTokens: NaN, cachedInputTokens: 'bad', cacheWriteInputTokens: -Infinity,
      outputTokens: Infinity, reasoningOutputTokens: 0.4, totalTokens: -1,
    };
    assert.equal(normalizeCodexTokenUsage({ last: zeroLast, total: zeroLast }), null);
    assert.equal(normalizeCodexTokenUsage({ last: malformedUsage, total: malformedUsage }), null);
    assert.deepEqual(normalizeCodexTokenUsage({ last: malformedUsage, total }), cumulative);
    assert.deepEqual(normalizeCodexTokenUsage({
      last: { inputTokens: '100.6', cachedInputTokens: -20, cacheWriteInputTokens: 10.4, outputTokens: 5.6 },
    }), { inputTokens: 91, cacheWriteTokens: 10, outputTokens: 6, totalTokens: 107 });
    assert.deepEqual(normalizeCodexTokenUsage({ last: { reasoningOutputTokens: 12.6 }, total }), {
      inputTokens: 0, outputTokens: 0, reasoningTokens: 13,
    });

    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'batch-1-codex') });
    const events = [];
    const driver = new CodexDriver({
      ctx: { emit: (...args) => events.push(args) },
      store,
      authManager: { isAuthorizedForRun: () => true },
      mountManager: {
        resolveRouteForCwd: () => ({ ok: true, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' }),
      },
    });
    const windowFor = async (id = model) => (await driver.resolveModel(id)).context.contextWindow;
    const catalog = DEFAULT_CODEX_MODELS.map((entry) => entry.id === model ? { ...entry, contextWindow: 320000 } : entry);
    assert.equal(await windowFor(), 400000);
    driver._refreshCatalog(catalog);
    assert.equal(await windowFor(), 320000);
    assert.deepEqual(events.splice(0), [['llm/models-updated', 'codex']]);

    let listener;
    let usageUpdates;
    let compactUpdates;
    let turnStatus = 'completed';
    let abortController;
    let threadCount = 0;
    const startedModels = [];
    const interruptedTurns = [];
    driver.clients.set('local', {
      isAlive: () => true,
      async ensureStarted() {},
      async startThread({ model }) { return { thread: { id: `codex-batch-1-${++threadCount}` }, model }; },
      setThreadListener(_threadId, fn) { listener = fn; },
      async startTurn({ model }) {
        startedModels.push(model);
        for (const tokenUsage of usageUpdates) listener('thread/tokenUsage/updated', { tokenUsage });
        abortController?.abort();
        listener('turn/completed', { turn: { status: turnStatus } });
        return { turn: { id: 'batch-1-turn' } };
      },
      async interruptTurn(...ids) { interruptedTurns.push(ids); },
      async compactThread() {
        for (const tokenUsage of compactUpdates) listener('thread/tokenUsage/updated', { tokenUsage });
        listener('item/completed', { item: { type: 'contextCompaction' } });
      },
    });
    const sessionId = 'batch-1-codex';
    const history = new Map();
    const streamUsage = async ({ selectedModel = model, id = sessionId, finish = 'stop' } = {}) => {
      const prior = history.get(id) || [];
      const messages = [...prior, { role: 'user', content: 'Test token usage' }];
      const chunks = [];
      for await (const chunk of driver.stream({
        sessionId: id, model: selectedModel, signal: abortController?.signal, messages,
      })) chunks.push(chunk);
      assert.equal(chunks.at(-1)?.reason?.kind, finish, chunks.at(-1)?.reason?.failure?.message);
      if (finish === 'stop') history.set(id, [...messages, { role: 'assistant', content: 'Usage reported' }]);
      return chunks.filter((chunk) => chunk.type === 'usage');
    };
    usageUpdates = [{ total }, { modelContextWindow: 272000, last, total }, { total }];
    assert.deepEqual(await streamUsage(), [{ type: 'usage', usage: perStep }]);
    assert.equal(await windowFor(), 272000);
    assert.deepEqual(events.splice(0), [['llm/models-updated', 'codex']]);

    usageUpdates = [{ last: zeroLast, total }];
    abortController = new AbortController();
    turnStatus = 'interrupted';
    assert.deepEqual(await streamUsage({ finish: 'aborted' }), []);
    assert.deepEqual(interruptedTurns, [['codex-batch-1-1', 'batch-1-turn']]);
    abortController = undefined;
    turnStatus = 'failed';
    assert.deepEqual(await streamUsage({ finish: 'error' }), []);
    assert.deepEqual(await streamUsage({ id: 'batch-1-failed-first-turn', finish: 'error' }), []);
    turnStatus = 'completed';
    assert.deepEqual(await streamUsage(), []);
    for (const emptyUsage of [zeroLast, malformedUsage]) {
      usageUpdates = [{ last: emptyUsage, total: emptyUsage }];
      assert.deepEqual(await streamUsage(), []);
    }
    for (const trailing of [{ last: zeroLast, total }, { last: zeroLast }]) {
      usageUpdates = [{ total }, { modelContextWindow: 272000, last, total }, trailing];
      assert.deepEqual(await streamUsage(), [{ type: 'usage', usage: perStep }]);
    }
    assert.deepEqual(events, []);

    const o3Agent = { id: sessionId, model: { current: () => ({ model: 'o3' }) } };
    const compactLast = { inputTokens: 4200, outputTokens: 100, totalTokens: 4300 };
    compactUpdates = [{ last: compactLast, total }, { last: zeroLast, total }, { modelContextWindow: 260000 }];
    const compact = await driver.runCompact({ agent: o3Agent });
    assert.match(compact.text, /~4\.3K tokens remaining/);
    assert.equal(await windowFor(), 260000);
    assert.equal(await windowFor('o3'), 200000);
    assert.deepEqual(events.splice(0), [['llm/models-updated', 'codex']]);

    usageUpdates = [
      { last: zeroLast, total, modelContextWindow: 260000 },
      { last, total, modelContextWindow: 190000 },
      { last: zeroLast, total, modelContextWindow: 260000 },
    ];
    assert.deepEqual(await streamUsage({ selectedModel: 'o3' }), [{ type: 'usage', usage: perStep }]);
    assert.equal(startedModels.at(-1), 'o3');
    assert.equal(store.getLink(sessionId).threadId, 'codex-batch-1-1');
    assert.equal(await windowFor(), 260000);
    assert.equal(await windowFor('o3'), 190000);
    assert.deepEqual(events.splice(0), [['llm/models-updated', 'codex']]);
    compactUpdates = [{ last: compactLast, modelContextWindow: 180000 }];
    await driver.runCompact({ agent: { id: sessionId, model: { current: () => ({ model }) } } });
    assert.equal(await windowFor(), 260000);
    assert.equal(await windowFor('o3'), 180000);

    usageUpdates = [{ total }];
    assert.deepEqual(await streamUsage({ id: 'batch-1-total-only' }), [{ type: 'usage', usage: cumulative }]);
    assert.deepEqual(await streamUsage({ id: 'batch-1-total-only' }), []);
  });

  await test('ACP permission auto-approve (Full Access + safe read-only), mode fallback, and deduplicated native tool events', async () => {
    // 1. AcpProcessClient.setMode degrades `auto` -> `accept-edits` when server lacks `auto`
    const rpcLog = [];
    const fakeAcpClient = new AcpProcessClient({ command: 'noop', args: [], label: 'test-remote', logger: { warn() {} } });
    fakeAcpClient.availableModeIds = new Set(['default', 'accept-edits', 'plan']);
    fakeAcpClient.request = async (method, params) => {
      rpcLog.push({ method, params });
      if (params?.modeId === 'auto') throw new Error('Auto mode is not available');
      return {};
    };
    const modeRes = await fakeAcpClient.setMode('acp-s1', 'auto', { fallbackModeId: 'accept-edits' });
    assert.equal(modeRes.ok, true);
    assert.equal(modeRes.appliedMode, 'accept-edits');
    assert.equal(modeRes.degraded, true);
    assert.deepEqual(rpcLog.map((r) => r.params.modeId), ['accept-edits']);

    // 2. AntigravityDriver._handlePermission honors Full Access (auto-approves run_command with zero prompts)
    //    and in Standard Mode auto-approves read-only tools while prompting for run_command
    let currentPreset = 'danger-full-access';
    let askCount = 0;
    const mockAgent = { id: 'sess-perm', session: { id: 'sess-perm', header: { cwd: tmpRoot }, log: [] } };
    const mockCtx = {
      agents: new Map([['sess-perm', mockAgent]]),
      permissionPresets: {
        current: () => currentPreset,
        permissionState: () => currentPreset === 'danger-full-access'
          ? { preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never' }
          : { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' },
      },
      userQuestions: {
        async ask() {
          askCount++;
          return { answers: [{ selected: ['Allow'] }] };
        },
      },
      get(k) { return this[k]; },
    };
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'perm-store') });
    const agDriver = new AntigravityDriver({
      ctx: mockCtx,
      store,
      hostRunner: new HostRunner(),
      authManager: { isAuthorizedForRun: () => true },
      mountManager: { resolveRouteForCwd: () => ({ ok: true, isRemote: true, hostId: 'remote', host: { id: 'remote', type: 'ssh', name: 'Remote' }, cwd: '/srv/app', label: 'Remote' }) },
      logger: { info() {}, warn() {}, error() {} },
    });
    agDriver.activeTurns.set('acp-perm-1', { dshSessionId: 'sess-perm', hostLabel: 'Remote', signal: null });
    const permOpts = [
      { optionId: 'opt-allow', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'opt-always', kind: 'allow_always', name: 'Allow always' },
      { optionId: 'opt-deny', kind: 'reject_once', name: 'Reject' },
    ];

    // Full Access -> auto-approves run_command with allow_once (never allow_always so later downgrades apply), ZERO userQuestions
    assert.equal(isFullAccessPermission({ preset: 'danger-full-access' }), true);
    const fullOutcome = await agDriver._handlePermission('Remote', {
      sessionId: 'acp-perm-1',
      toolCall: { name: 'run_command', rawInput: { command: 'rm -rf tmp_build' } },
      options: [permOpts[1], permOpts[0], permOpts[2]], // intentionally list allow_always first to test strict kind matching
    });
    assert.deepEqual(fullOutcome, { outcome: 'selected', optionId: 'opt-allow' });
    assert.equal(askCount, 0);

    // Standard Mode -> auto-approves read_file (ZERO prompts), prompts for run_command (1 prompt)
    currentPreset = 'workspace-write';
    const roOutcome = await agDriver._handlePermission('Remote', {
      sessionId: 'acp-perm-1',
      toolCall: { name: 'read_file', rawInput: { path: '/srv/app/README.md' } },
      options: permOpts,
    });
    assert.deepEqual(roOutcome, { outcome: 'selected', optionId: 'opt-allow' });
    assert.equal(askCount, 0);

    const cmdOutcome = await agDriver._handlePermission('Remote', {
      sessionId: 'acp-perm-1',
      toolCall: { name: 'run_command', rawInput: { command: 'ls -la' } },
      options: permOpts,
    });
    assert.deepEqual(cmdOutcome, { outcome: 'selected', optionId: 'opt-allow' });
    assert.equal(askCount, 1);

    // 3. CodexDriver._handleServerRequest also honors Full Access without asking (using per-action `accept` so downgrades apply)
    currentPreset = 'danger-full-access';
    const cxDriver = new CodexDriver({
      ctx: mockCtx,
      store,
      hostRunner: new HostRunner(),
      authManager: { isAuthorizedForRun: () => true },
      mountManager: { resolveRouteForCwd: () => ({ ok: true, isRemote: false, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' }) },
      logger: { info() {}, warn() {}, error() {} },
    });
    cxDriver.activeTurns.set('cx-t-full', { dshSessionId: 'sess-perm', hostLabel: 'Remote', signal: null });
    const cxAuto = await cxDriver._handleServerRequest('Remote', 'item/commandExecution/requestApproval', {
      threadId: 'cx-t-full',
      command: 'pytest -q',
    });
    assert.deepEqual(cxAuto, { decision: 'accept' });
    assert.equal(askCount, 1);

    // 4. Structured tool tracker writes ignorable plugin records via appendPluginRecord
    //    and deduplicates running -> pending -> running -> completed into 1 start + 1 end
    assert.match(EXTERNAL_TOOL_EVENT_TYPE, /^plugin:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u);
    const pkgManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.ok(pkgManifest.peerDependencies?.['@deepseek-ai/dsh-session'], 'package.json must declare @deepseek-ai/dsh-session in peerDependencies for DSH linked-plugin singleton routing');

    // Fail-safe: without appendPluginRecord, never call raw session.append() (would omit ignorable: true)
    let rawAppendCalled = 0;
    const rawOnlySession = { append: () => { rawAppendCalled++; } };
    const failSafeTracker = createTurnToolTracker(rawOnlySession, { engine: 'antigravity', appendPluginRecord: null });
    assert.equal(failSafeTracker.canAppend, false);
    assert.equal(failSafeTracker.emit(buildAcpToolEvent({ toolCallId: 'tc-safe', name: 'read_file', status: 'running' })), false);
    assert.equal(rawAppendCalled, 0);

    const appended = [];
    const mockSession = { id: 'sess-mock' };
    const tracker = createTurnToolTracker(mockSession, {
      engine: 'antigravity',
      hostLabel: 'Remote',
      isRemote: true,
      appendPluginRecord: (sess, type, data) => {
        assert.equal(sess, mockSession);
        appended.push({ type, data, ignorable: true });
      },
    });
    assert.equal(tracker.canAppend, true);
    assert.equal(tracker.emit(buildAcpToolEvent({ toolCallId: 'tc-1', name: 'mcp_dsh-subagents_dsh_list_targets', title: 'Run mcp_dsh-subagents_dsh_list_targets', status: 'running' })), true);
    assert.equal(tracker.emit(buildAcpToolEvent({ toolCallId: 'tc-1', name: 'mcp_dsh-subagents_dsh_list_targets', title: 'Run mcp_dsh-subagents_dsh_list_targets', status: 'pending' })), true);
    assert.equal(tracker.emit(buildAcpToolEvent({ toolCallId: 'tc-1', name: 'mcp_dsh-subagents_dsh_list_targets', title: 'Run mcp_dsh-subagents_dsh_list_targets', status: 'running' })), true);
    assert.equal(tracker.emit(buildAcpToolEvent({ toolCallId: 'tc-1', name: 'mcp_dsh-subagents_dsh_list_targets', title: 'Run mcp_dsh-subagents_dsh_list_targets', status: 'completed', rawOutput: 'ok' })), true);
    assert.equal(appended.length, 2, 'Should deduplicate 4 noisy ACP notifications into exactly 1 start + 1 end');
    assert.equal(appended[0].type, EXTERNAL_TOOL_EVENT_TYPE);
    assert.equal(appended[0].ignorable, true);
    assert.equal(appended[0].data.phase, 'start');
    assert.equal(appended[0].data.category, 'subagent');
    assert.equal(appended[0].data.label, '子代理');
    assert.equal(appended[0].data.target, '查询可用目标');
    assert.equal(appended[1].data.phase, 'end');
    assert.equal(appended[1].data.status, 'completed');
    assert.equal(appended[1].data.output, 'ok');

    // Codex item normalization
    const cxEv = buildCodexToolEvent({ id: 'cmd-9', type: 'commandExecution', command: 'git status', status: 'completed', exitCode: 0, aggregatedOutput: 'clean' }, 'completed');
    assert.equal(cxEv.category, 'command');
    assert.equal(cxEv.label, '运行命令');
    assert.equal(cxEv.target, 'git status');
    assert.equal(cxEv.output, 'clean');
  });

  await test('P0 regressions: Antigravity baseModel, fixed-signature MCP cache stability, session auth & wait slice cap', async () => {
    const dataDir = path.join(tmpRoot, 'p0-mcp-cache');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();
    const authManager = { isAuthorizedForRun: () => true };
    const mountManager = new MountManager({ store, hostRunner });
    const realAg = new AntigravityDriver({ ctx: {}, store, hostRunner, authManager, mountManager, logger: { info() {}, warn() {}, error() {} } });
    const realCx = new CodexDriver({ ctx: {}, store, hostRunner, authManager, mountManager, logger: { info() {}, warn() {}, error() {} } });

    const parent1 = { id: 'p-sess-1', session: { id: 'p-sess-1', header: { cwd: tmpRoot, delegationDepth: 0 } } };
    const parent2 = { id: 'p-sess-2', session: { id: 'p-sess-2', header: { cwd: tmpRoot, delegationDepth: 0 } } };
    const agentsMap = new Map([['p-sess-1', parent1], ['p-sess-2', parent2]]);
    const mockCtx = {
      agents: { get: (id) => agentsMap.get(id) },
      agentPresets: { list: async () => [{ id: 'external-agent' }, { id: 'default' }] },
      subagents: {
        getProvider: (n) => (n === 'spawn' ? {} : null),
        resolveMaxDepth: () => 2,
      },
      get(k) { return this[k]; },
    };

    const bridge1 = new SubagentBridge({ ctx: mockCtx, store, authManager, mountManager, antigravity: realAg, codex: realCx, logger: { info() {}, warn() {}, error() {} } });
    const bridge2 = new SubagentBridge({ ctx: mockCtx, store, authManager, mountManager, antigravity: realAg, codex: realCx, logger: { info() {}, warn() {}, error() {} } });
    realAg.subagentBridge = bridge1;

    try {
      // 1. Real AntigravityDriver.resolveAcpModelSelection -> _resolveTargetSpec returns concrete model IDs
      const route = { ok: true, isRemote: false, host: store.getLocalHost(), hostId: 'local', label: 'Local', cwd: tmpRoot };
      const opusSpec = await bridge1._resolveTargetSpec('antigravity', { model: 'claude-opus-5-5', reasoning_effort: 'high' }, route);
      assert.equal(opusSpec.agentOptions.provider, 'antigravity');
      assert.equal(opusSpec.agentOptions.model, 'claude-opus-5-5');
      assert.equal(opusSpec.agentOptions.reasoningEffort, 'high');

      const carbonSpec = await bridge1._resolveTargetSpec('antigravity', { model: 'gemini-4-carbon', reasoning_effort: 'high' }, route);
      assert.equal(carbonSpec.agentOptions.model, 'gemini-4-carbon');
      assert.equal(carbonSpec.agentOptions.reasoningEffort, 'high');

      // 2. Fixed-signature ACP MCP spec is byte-identical across sessions and across restarts (zero prompt-cache busting)
      const specA = await bridge1.getAcpMcpServers({ host: store.getLocalHost(), dshSessionId: 'p-sess-1', agent: parent1 });
      const specB = await bridge1.getAcpMcpServers({ host: store.getLocalHost(), dshSessionId: 'p-sess-2', agent: parent2 });
      const specAfterRestart = await bridge2.getAcpMcpServers({ host: store.getLocalHost(), dshSessionId: 'p-sess-1', agent: parent1 });
      assert.deepEqual(specA, specB, 'ACP MCP spec must be identical across sessions');
      assert.deepEqual(specA, specAfterRestart, 'ACP MCP spec must stay byte-identical across DSH restarts');
      const envNames = specA[0].env.map((e) => e.name);
      assert.ok(envNames.includes('DSH_BRIDGE_RUNTIME_FILE'));
      assert.equal(envNames.includes('DSH_BRIDGE_URL'), false);
      assert.equal(envNames.includes('DSH_BRIDGE_TOKEN'), false);
      assert.equal(envNames.includes('DSH_PARENT_SESSION_ID'), false);

      // 3. Electron execPath falls back to native node binary
      const resolvedNode = resolveLocalNodeBinary({
        execPath: 'C:\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe',
        versions: { electron: '35.0.0' },
        platform: 'win32',
        env: { DSH_HOME: tmpRoot, PATH: '' },
        existsSync: (p) => p.endsWith('node.exe') && p.includes('dsh-primary-runtime'),
      });
      assert.match(resolvedNode, /node\.exe$/i);
      assert.equal(/DeepSeek Harness/i.test(resolvedNode), false);

      // 4. Session-bound HMAC token rejects forged parentSessionId & empty parentSessionId
      const tok1 = bridge1.issueSessionToken('p-sess-1', 'local');
      const v1 = bridge1._verifyAuthHeader(`Bearer ${tok1}`);
      assert.equal(v1.ok, true);
      assert.equal(v1.kind, 'session');
      assert.equal(v1.boundParentSessionId, 'p-sess-1');
      assert.equal(bridge1._verifyAuthHeader(`Bearer ${tok1}x`).ok, false);
      assert.equal(bridge1.listSubagents('').ok, false);

      // 5. Concurrent ACP tool_call attribution resolves the exact parent session
      realAg.activeTurns.set('acp-s1', { dshSessionId: 'p-sess-1', hostId: 'local', hostLabel: 'Local', signal: null });
      realAg.activeTurns.set('acp-s2', { dshSessionId: 'p-sess-2', hostId: 'local', hostLabel: 'Local', signal: null });
      assert.equal(realAg.resolveActiveToolParentSession({ hostId: 'local', action: 'dsh_list_targets', args: {} }), '');
      realAg._recordMcpToolCall({ acpSessionId: 'acp-s2', dshSessionId: 'p-sess-2', hostId: 'local', action: 'dsh_spawn_subagent', rawInput: { target: 'codex', prompt: 'hi' } });
      assert.equal(
        realAg.resolveActiveToolParentSession({ hostId: 'local', action: 'dsh_spawn_subagent', args: { target: 'codex', prompt: 'hi' } }),
        'p-sess-2'
      );

      // 6. Codex MCP config carries session-bound token
      const cxMcp = await bridge1.getCodexMcpConfig({ host: store.getLocalHost(), dshSessionId: 'p-sess-1', agent: parent1 });
      assert.ok(cxMcp.mcp_servers['dsh-subagents'].env.DSH_BRIDGE_TOKEN.startsWith('v1.'));
      assert.ok(cxMcp.mcp_servers['dsh-subagents'].env.DSH_BRIDGE_RUNTIME_FILE);
    } finally {
      await bridge1.dispose();
      await bridge2.dispose();
      await realAg.disposeAll();
      await realCx.disposeAll();
    }
  });

  await test('P0 regressions: Codex crash unblocks threadListeners, forkThread forwards config, 30m idle reclamation, dark CSS & picker guard', async () => {
    // 1. P0-4 & P0-8: CodexAppServerClient crash notifies threadListeners & forkThread forwards config
    const fakeCodex = path.join(tmpRoot, 'fake-codex-crash.mjs');
    fs.writeFileSync(
      fakeCodex,
      [
        'import readline from "node:readline";',
        'const rl = readline.createInterface({ input: process.stdin });',
        'rl.on("line", (line) => {',
        '  const m = JSON.parse(line);',
        '  if (m.method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { ok: true } }) + "\\n");',
        '  else if (m.method === "thread/fork") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { thread: { id: "t-forked" }, echoedConfig: m.params.config || null } }) + "\\n");',
        '  else if (m.method === "crash/now") process.exit(2);',
        '});',
      ].join('\n'),
      'utf8'
    );
    const client = new CodexAppServerClient({ command: process.execPath, args: [fakeCodex], label: 'test-cx' });
    await client.ensureStarted();
    const forkRes = await client.forkThread({
      threadId: 't-src',
      config: { mcp_servers: { 'dsh-subagents': { command: 'node' } } },
    });
    assert.deepEqual(forkRes.echoedConfig, { mcp_servers: { 'dsh-subagents': { command: 'node' } } });

    const fatalErrPromise = new Promise((resolve) => {
      client.setThreadListener('t-active', (method, params) => {
        if (method === 'error' && params?.willRetry === false) resolve(params.error?.message || '');
      });
    });
    client.notify('crash/now', {});
    const fatalMsg = await Promise.race([
      fatalErrPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('threadListener hung after Codex exit')), 4000)),
    ]);
    assert.match(fatalMsg, /进程退出/);
    await client.dispose();

    // 2. 30-min idle reclamation (Antigravity + Codex): reclaims idle sessions/hosts, spares active turns
    const dataDir = path.join(tmpRoot, 'idle-reclaim');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();
    const ag = new AntigravityDriver({ ctx: {}, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager: { resolveRouteForCwd: () => ({ ok: true }) } });
    const closedAcpSessions = [];
    let disposedAgLocal = false;
    let disposedAgBusy = false;
    ag.clients.set('local', {
      isAlive: () => true,
      setUpdateListener() {},
      async closeSession(sid) { closedAcpSessions.push(sid); },
      async dispose() { disposedAgLocal = true; },
    });
    ag.clients.set('busy-host', {
      isAlive: () => true,
      setUpdateListener() {},
      async closeSession(sid) { closedAcpSessions.push(sid); },
      async dispose() { disposedAgBusy = true; },
    });
    const t0 = 1_700_000_000_000;
    ag.loadedInProc.add('local:acp-idle-1');
    ag.loadedInProc.add('busy-host:acp-running');
    ag.sessionLastActiveAt.set('local:acp-idle-1', t0);
    ag.sessionLastActiveAt.set('busy-host:acp-running', t0);
    ag.hostLastActiveAt.set('local', t0);
    ag.hostLastActiveAt.set('busy-host', t0);
    ag.activeTurns.set('acp-running', { dshSessionId: 's-run', hostId: 'busy-host', hostLabel: 'Busy', signal: null });

    // At +31m: idle session closed via `session/close`, host not yet at 35m
    const sweep31 = await ag.sweepIdle({ now: t0 + 31 * 60 * 1000 });
    assert.equal(sweep31.closedSessions, 1);
    assert.deepEqual(closedAcpSessions, ['acp-idle-1']);
    assert.equal(disposedAgLocal, false);

    // At +36m: idle local host disposed; busy-host untouched
    const sweep36 = await ag.sweepIdle({ now: t0 + 36 * 60 * 1000 });
    assert.deepEqual(sweep36.disposedHosts, ['local']);
    assert.equal(disposedAgLocal, true);
    assert.equal(disposedAgBusy, false);
    await ag.disposeAll();

    // 3. P0-5 & P0-9: Frontend CSS dark-mode tokens (zero hardcoded colors) & directory picker race guards
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
    const stylesSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'modules', 'styles.cjs'), 'utf8');
    assert.equal(uiSrc.includes('--dsw-alias-brand-primary-new-colorprimary-new-color'), false);
    assert.doesNotMatch(stylesSrc, /#[0-9a-fA-F]{3,8}\b/, 'styles.cjs must not hardcode hex colors');
    assert.doesNotMatch(stylesSrc, /\brgba?\s*\(/i, 'styles.cjs must not hardcode rgb()/rgba() colors');
    assert.doesNotMatch(stylesSrc, /(?:color|background|border[^:]*)\s*:[^;]*\b(?:white|black)\b/i, 'styles.cjs must not hardcode white/black color literals');
    assert.match(stylesSrc, /--dsw-alias-settings-card-fill/);
    assert.match(stylesSrc, /--dsw-alias-label-primary-foreground/);
    assert.match(uiSrc, /useRemoteDirListing/);
    assert.match(uiSrc, /seqRef/);
    assert.match(uiSrc, /activeTabRef/);
    assert.match(uiSrc, /publishMutation/);
  });

  await test('v1.6 P1-B: Main-conversation image & attachment pass-through (Antigravity + Codex, local + SSH sync)', async () => {
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'v16-att-store') });
    const hostRunner = new HostRunner();
    const mountManager = new MountManager({ store, hostRunner });
    const fakeAuth = { isAuthorizedForRun: () => true };

    // 1. Filename sanitization & remote SSH sync script safety
    const safeName = sanitizeAttachmentFilename('../../etc/passwd\n.txt', 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789');
    assert.equal(safeName.startsWith('abcdef01_'), true);
    assert.equal(safeName.includes('..') || safeName.includes('/'), false);

    const syncScript = buildRemoteAttachmentSyncScript({
      remoteAuthDir: '~/.dsh-agent-bridge/auth/clients/c1/h1/antigravity',
      sessionSlug: 'sess_123',
      safeFilename: safeName,
    });
    assert.match(syncScript, /umask 077/);
    assert.match(syncScript, /find "\$ATTACH_ROOT" -type f -mmin \+1440 -delete/);
    assert.match(syncScript, /if \[ -L "\$TARGET" \]/);

    // 2. prepareMainChatAttachments handles images, local files, remote SSH file sync, and image-only turns
    const samplePng = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const localAttachFile = path.join(tmpRoot, 'notes-sample.txt');
    fs.writeFileSync(localAttachFile, 'hello-attachment-content', 'utf8');

    const mockAttachments = {
      async readImageRequest(ref) {
        return {
          data: new Uint8Array(samplePng),
          mediaType: ref.mediaType || 'image/png',
          width: 320,
          height: 240,
          bytes: samplePng.length,
        };
      },
      fileHostPath(ref) {
        return ref.attachmentId === 'sha256:1111111122222222333333334444444455555555666666667777777788888888'
          ? localAttachFile
          : undefined;
      },
    };
    const mockCtx = { attachments: mockAttachments, get(k) { return this[k]; } };

    // Local image-only + file attachment
    const localPrepared = await prepareMainChatAttachments({
      ctx: mockCtx,
      route: { ok: true, isRemote: false, hostId: 'local', host: store.getLocalHost(), label: 'Local', cwd: tmpRoot },
      dshSessionId: 'sess-att-local',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', attachment: { attachmentId: 'sha256:aaaa', name: 'shot.png', mediaType: 'image/png', width: 320, height: 240, bytes: samplePng.length } },
            { type: 'file', attachment: { attachmentId: 'sha256:1111111122222222333333334444444455555555666666667777777788888888', name: 'notes-sample.txt', bytes: 24 } },
          ],
        },
      ],
    });
    assert.equal(localPrepared.images.length, 1);
    assert.equal(localPrepared.images[0].mimeType, 'image/png');
    assert.equal(localPrepared.images[0].data, samplePng.toString('base64'));
    assert.match(localPrepared.promptText, /notes-sample\.txt/);
    assert.ok(localPrepared.promptText.includes(localAttachFile));

    // Remote SSH file sync streams exact bytes and injects remote path
    const syncedCalls = [];
    const remotePrepared = await prepareMainChatAttachments({
      ctx: mockCtx,
      route: { ok: true, isRemote: true, hostId: 'gpu-1', host: { id: 'gpu-1', type: 'ssh', name: 'GPU', sshTarget: 'gpu' }, label: 'GPU', cwd: '/srv/work' },
      dshSessionId: 'sess-att-remote',
      authDir: '~/.dsh-agent-bridge/auth/clients/c1/gpu-1/codex',
      syncRemoteFile: async (req) => {
        syncedCalls.push(req);
        return `/home/user/.dsh-agent-bridge/auth/clients/c1/gpu-1/codex/attachments/${req.sessionSlug}/${req.safeFilename}`;
      },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '分析附件' },
            { type: 'file', attachment: { attachmentId: 'sha256:1111111122222222333333334444444455555555666666667777777788888888', name: 'notes-sample.txt', bytes: 24 } },
          ],
        },
      ],
    });
    assert.equal(syncedCalls.length, 1);
    assert.equal(syncedCalls[0].buffer.toString('utf8'), 'hello-attachment-content');
    assert.match(remotePrepared.promptText, /synced read-only copy on remote host "GPU"/);
    assert.match(remotePrepared.promptText, /attachments\/sess-att-remote\/11111111_notes-sample\.txt/);

    // 3. AntigravityDriver advertises image modality & forwards ACP image blocks in stream()
    const agAgent = { id: 'sess-ag-img', session: { id: 'sess-ag-img', header: { cwd: tmpRoot, origin: 'user' } } };
    const agDriver = new AntigravityDriver({
      ctx: {
        agents: new Map([['sess-ag-img', agAgent]]),
        agentPresets: { presetForSession: () => 'external-agent' },
        attachments: mockAttachments,
        get(k) { return this[k]; },
      },
      store,
      hostRunner,
      authManager: fakeAuth,
      mountManager,
      logger: { info() {}, warn() {}, error() {} },
    });
    const agModels = await agDriver.listModels();
    assert.ok(agModels.every((m) => Array.isArray(m.inputModalities) && m.inputModalities.includes('image')));
    const resolvedAg = await agDriver.resolveModel('gemini-4-neon');
    assert.deepEqual(resolvedAg.inputModalities, ['text', 'image']);

    let capturedAcpBlocks = null;
    let agListener = null;
    agDriver.clients.set('local', {
      isAlive: () => true,
      async ensureStarted() {},
      async newSession() { return { sessionId: 'acp-img-1' }; },
      async setModel() {},
      async setMode() { return { ok: true, appliedMode: 'default' }; },
      setUpdateListener(_sid, fn) { agListener = fn; },
      async prompt(_sid, blocks) {
        capturedAcpBlocks = blocks;
        agListener?.({ sessionUpdate: 'agent_message_chunk', content: { text: '收到图片' } });
        return { stopReason: 'end_turn' };
      },
    });
    for await (const _c of agDriver.stream({
      sessionId: 'sess-ag-img',
      model: 'gemini-4-neon',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', attachment: { attachmentId: 'sha256:bbbb', name: 'ui.png', mediaType: 'image/png', width: 100, height: 100, bytes: samplePng.length } },
          ],
        },
      ],
    })) {}
    assert.equal(capturedAcpBlocks.length, 2);
    assert.equal(capturedAcpBlocks[0].type, 'text');
    assert.equal(capturedAcpBlocks[1].type, 'image');
    assert.equal(capturedAcpBlocks[1].mimeType, 'image/png');
    assert.equal(capturedAcpBlocks[1].data, samplePng.toString('base64'));

    // 4. CodexDriver forwards data-URL image blocks in stream()
    const cxAgent = { id: 'sess-cx-img', session: { id: 'sess-cx-img', header: { cwd: tmpRoot, origin: 'user' } } };
    const cxDriver = new CodexDriver({
      ctx: {
        agents: new Map([['sess-cx-img', cxAgent]]),
        agentPresets: { presetForSession: () => 'external-agent' },
        attachments: mockAttachments,
        get(k) { return this[k]; },
      },
      store,
      hostRunner,
      authManager: fakeAuth,
      mountManager,
      logger: { info() {}, warn() {}, error() {} },
    });
    let capturedCxInput = null;
    let cxListener = null;
    cxDriver.clients.set('local', {
      isAlive: () => true,
      async ensureStarted() {},
      async listModels() { return []; },
      async startThread() { return { thread: { id: 'thr-img-1' } }; },
      setThreadListener(_tid, fn) { cxListener = fn; },
      async startTurn(req) {
        capturedCxInput = req.input;
        setImmediate(() => {
          cxListener?.('item/agentMessage/delta', { delta: '已看图' });
          cxListener?.('turn/completed', { turn: { status: 'completed' } });
        });
        return { turn: { id: 'turn-1' } };
      },
    });
    for await (const _c of cxDriver.stream({
      sessionId: 'sess-cx-img',
      model: 'gpt-6.2-sol',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '看看这张图' },
            { type: 'image', attachment: { attachmentId: 'sha256:cccc', name: 'plot.png', mediaType: 'image/png', width: 100, height: 100, bytes: samplePng.length } },
          ],
        },
      ],
    })) {}
    assert.equal(capturedCxInput.length, 2);
    assert.equal(capturedCxInput[0].type, 'text');
    assert.equal(capturedCxInput[1].type, 'image');
    assert.equal(capturedCxInput[1].url, `data:image/png;base64,${samplePng.toString('base64')}`);
  });

  for (const { engine, Driver, Client, build } of [
    { engine: 'antigravity', Driver: AntigravityDriver, Client: AcpProcessClient, build: buildAcpSpawnSpec },
    { engine: 'codex', Driver: CodexDriver, Client: CodexAppServerClient, build: buildCodexSpawnSpec },
  ]) {
    const isAcp = engine === 'antigravity';
    const makeDriver = async (caseName, failures) => {
      const store = new BridgeStore({ dataDir: path.join(tmpRoot, `${engine}-${caseName}`) });
      store.updateSettings({ automation: { enabled: true } });
      const host = store.upsertHost({ sshTarget: 'ssh-stub' });
      const warnings = [];
      const logger = { warn: (...args) => warnings.push(args.join(' ')) };
      const bridge = new SubagentBridge({ store, logger });
      const specs = [];
      const builderName = isAcp ? 'buildAcpSpawnSpec' : 'buildCodexSpawnSpec';
      const hostRunner = {
        [builderName](options) {
          const spec = build(options);
          specs.push({ options, spec });
          return spec;
        },
      };
      const driver = new Driver({ store, hostRunner, subagentBridge: bridge, logger });
      await bridge.ensureListening();
      const started = [];
      const disposed = [];
      const live = new WeakSet();
      const methods = [
        mock.method(Client.prototype, 'isAlive', function () { return live.has(this); }),
        mock.method(Client.prototype, 'dispose', async function () { disposed.push(this); live.delete(this); }),
        mock.method(Client.prototype, 'ensureStarted', async function () {
          if (live.has(this)) return;
          const failure = failures[started.length];
          started.push(this);
          if (failure) throw new Error(failure);
          live.add(this);
        }),
      ];
      return {
        driver, store, bridge, host, specs, warnings, started, disposed, methods, live,
        async cleanup() {
          try {
            await driver.disposeAll();
            await bridge.dispose();
          } finally {
            for (const method of methods) method.mock.restore();
          }
        },
      };
    };

    await test(`Batch 2: ${engine} disposes dead clients and rebuilds using the latest startup configuration`, async () => {
      const setup = await makeDriver('dead-client', []);
      const { driver, host, bridge, store, specs, started, disposed, live } = setup;
      try {
        const first = await driver._getClient(host, '/project');
        const otherHostPort = bridge.getRemoteTunnelPort('another-host', engine);
        const nextPort = bridge.rotateRemoteTunnelPort(host.id, engine);
        assert.notEqual(nextPort, specs[0].options.sshReverseForward.remotePort);
        assert.notEqual(nextPort, otherHostPort);
        live.delete(first);
        driver.loadedInProc.add(`${host.id}:old-session`);
        store.upsertHost({ ...host, sshTarget: 'updated-ssh-stub' });

        const [next, concurrent] = await Promise.all([
          driver._getClient(host, '/project'),
          driver._getClient(host, '/project'),
        ]);
        assert.notEqual(next, first);
        assert.equal(next, concurrent);
        assert.equal(driver.clients.get(host.id), next);
        assert.deepEqual(started, [first, next]);
        assert.deepEqual(disposed, [first]);
        assert.equal(driver.loadedInProc.size, 0);
        assert.equal(specs[1].options.sshReverseForward.remotePort, nextPort);
        assert.ok(specs[1].spec.args.includes('updated-ssh-stub'));
      } finally {
        await setup.cleanup();
      }
    });

    await test(`Batch 2: ${engine} rotates a failed SSH forwarding port and preserves bridge isolation`, async () => {
      const setup = await makeDriver('rotate-port', ['Warning: remote port forwarding failed for listen port']);
      const { driver, host, bridge, specs, started, disposed, warnings } = setup;
      try {
        const client = await driver._getClient(host, '/project');
        assert.deepEqual(disposed, [started[0]]);
        assert.equal(started[1], client);
        assert.equal(started.length, 2);
        assert.equal(client.remoteMcpAvailable, true);
        assert.deepEqual(warnings, []);
        const ports = specs.map(({ options: { sshReverseForward } }) => sshReverseForward.remotePort);
        assert.notEqual(ports[0], ports[1]);
        assert.equal(bridge.getRemoteTunnelPort(host.id, engine), ports[1]);
        for (const [i, { options, spec }] of specs.entries()) {
          assert.ok(ports[i] >= 43200 && ports[i] <= 48899);
          assert.ok(spec.args.includes('ExitOnForwardFailure=yes'));
          assert.ok(spec.args.includes(`127.0.0.1:${ports[i]}:127.0.0.1:${bridge.port}`));
          assert.equal(options.remoteBridgeRuntime.url, `http://127.0.0.1:${ports[i]}`);
          assert.match(options.remoteBridgeRuntime.token, /^v1h\./);
        }
      } finally {
        await setup.cleanup();
      }
    });

    await test(`Batch 2: ${engine} starts and reuses a remote client without bridge MCP when SSH forwarding is denied`, async () => {
      const setup = await makeDriver('no-forwarding', [
        'remote port forwarding failed', isAcp ? 'administratively prohibited' : 'TCP forwarding is disabled',
      ]);
      const { driver, host, bridge, specs, started, disposed, warnings, methods } = setup;
      const sessions = [];
      if (isAcp) {
        methods.push(mock.method(Client.prototype, 'newSession', async (_cwd, mcpServers) => {
          sessions.push(mcpServers);
          return { sessionId: 'acp-test' };
        }));
        methods.push(mock.method(Client.prototype, 'setModel', async () => {}));
        methods.push(mock.method(Client.prototype, 'setMode', async () => ({ ok: true, appliedMode: 'accept-edits' })));
      } else {
        methods.push(mock.method(Client.prototype, 'startThread', async ({ config }) => {
          sessions.push(config.mcp_servers);
          return { thread: { id: 'codex-test' } };
        }));
        methods.push(mock.method(Client.prototype, 'listModels', async () => ({})));
      }
      const configureMcp = mock.method(bridge, isAcp ? 'getAcpMcpServers' : 'getCodexMcpConfig', async () => {
        assert.fail('The driver must skip MCP configuration without the reverse tunnel');
      });
      methods.push(configureMcp);
      try {
        const route = { host, hostId: host.id, isRemote: true, cwd: '/project' };
        const run = (id) => isAcp
          ? driver._ensureAcpSession(route, id, 'gemini-4-neon', 'high', 'accept-edits')
          : driver._ensureCodexThread(route, id, 'gpt-6.2-sol', 'low', { sandbox: 'workspace-write', approvalPolicy: 'on-request' });
        const first = await run('first');
        const second = await run('second');
        assert.equal(first.client, started[2]);
        assert.equal(second.client, first.client);
        assert.equal(first.client.remoteMcpAvailable, false);
        assert.equal(started.length, 3);
        assert.deepEqual(disposed, started.slice(0, 2));
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /without bridge MCP tools/);
        assert.equal(configureMcp.mock.callCount(), 0);
        assert.deepEqual(sessions, isAcp ? [[], []] : [{}, {}]);
        const { options, spec } = specs[2];
        assert.equal(options.sshReverseForward, undefined);
        assert.equal(options.remoteMcpBridgeSource, undefined);
        assert.equal(options.remoteBridgeRuntime, undefined);
        assert.equal(spec.args.includes('-R'), false);
        assert.doesNotMatch(spec.args.at(-1), /dsh-mcp-bridge\.py|dsh-bridge-runtime\.json|v1h\./);
        assert.doesNotMatch(warnings[0], /v1h\./);
      } finally {
        await setup.cleanup();
      }
    });
  }

  await test('v0.1.2 Cut 2: Cross-engine Codex -> Antigravity -> Codex switching seeds history and retains per-engine links', async () => {
    const dataDir = path.join(tmpRoot, 'v012-cut2-cross-engine');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();
    const mountManager = new MountManager({ store, hostRunner });
    const sessionId = 'sess-cross-1';
    const agent = {
      id: sessionId,
      session: { id: sessionId, header: { cwd: tmpRoot } },
    };
    const ctx = {
      agents: new Map([[sessionId, agent]]),
      agentPresets: { presetForSession: () => store.getPresetId() },
      get() { return undefined; },
    };

    // Historical flat link (without byEngine) stays readable
    store.links['legacy-sid'] = { engine: 'codex', hostId: 'local', threadId: 'legacy-thr', cwd: tmpRoot };
    assert.equal(store.getLink('legacy-sid', 'codex')?.threadId, 'legacy-thr');
    assert.equal(store.getLink('legacy-sid', 'antigravity'), null);

    // Fake Codex & Antigravity clients tracking start/resume/prompt calls
    let codexStarts = 0;
    let codexResumes = 0;
    const codexPrompts = [];
    const fakeCodexClient = {
      isAlive: () => true,
      remoteMcpAvailable: false,
      _catalogRefreshed: true,
      _listeners: new Map(),
      setThreadListener(tid, fn) { if (fn) this._listeners.set(tid, fn); else this._listeners.delete(tid); },
      async startThread() { codexStarts += 1; return { thread: { id: `thr-${codexStarts}` }, model: 'gpt-6.2-sol' }; },
      async resumeThread({ threadId }) { codexResumes += 1; return { thread: { id: threadId }, model: 'gpt-6.2-sol' }; },
      async startTurn({ threadId, input }) {
        codexPrompts.push(input[0].text);
        const listener = this._listeners.get(threadId);
        setTimeout(() => {
          listener?.('item/agentMessage/delta', { delta: `codex-reply-${codexPrompts.length}` });
          listener?.('turn/completed', { turn: { status: 'completed' } });
        }, 5);
        return { turn: { id: `turn-${codexPrompts.length}` } };
      },
      async interruptTurn() {},
    };

    let acpNews = 0;
    let acpLoads = 0;
    const acpPrompts = [];
    const fakeAcpClient = {
      isAlive: () => true,
      remoteMcpAvailable: false,
      _listeners: new Map(),
      getStderrCursor: () => 0,
      getStderrSince: () => '',
      setUpdateListener(sid, fn) { if (fn) this._listeners.set(sid, fn); else this._listeners.delete(sid); },
      async newSession() { acpNews += 1; return { sessionId: `acp-${acpNews}`, modes: { currentModeId: 'accept-edits' } }; },
      async loadSession(sid) { acpLoads += 1; return { sessionId: sid }; },
      async setModel() {},
      async setMode(_sid, mode) { return { ok: true, appliedMode: mode }; },
      async prompt(sid, blocks) {
        acpPrompts.push(blocks[0].text);
        const listener = this._listeners.get(sid);
        listener?.({ sessionUpdate: 'agent_message_chunk', content: { text: `ag-reply-${acpPrompts.length}` } });
        return { stopReason: 'end_turn' };
      },
    };

    const cx = new CodexDriver({ ctx, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager, logger: { info() {}, warn() {}, error() {} } });
    const ag = new AntigravityDriver({ ctx, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager, logger: { info() {}, warn() {}, error() {} } });
    cx._getClient = async () => fakeCodexClient;
    ag._getClient = async () => fakeAcpClient;

    const drain = async (gen) => { const evs = []; for await (const e of gen) evs.push(e); return evs; };

    // Turn 1: Codex creates thr-1 (no prior history -> raw prompt)
    await drain(cx.stream({ sessionId, model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'Turn 1 question' }] }));
    assert.equal(codexStarts, 1);
    assert.equal(store.getLink(sessionId)?.engine, 'codex');
    assert.equal(store.getLink(sessionId, 'codex')?.threadId, 'thr-1');

    // Turn 2: Switch to Antigravity -> creates acp-1, seeds Turn 1 history, preserves byEngine.codex
    await drain(ag.stream({
      sessionId,
      model: 'gemini-4-neon',
      messages: [
        { role: 'user', content: 'Turn 1 question' },
        { role: 'assistant', content: 'codex-reply-1' },
        { role: 'user', content: 'Turn 2 on Antigravity' },
      ],
    }));
    assert.equal(acpNews, 1);
    assert.match(acpPrompts[0], /<inherited_conversation_history>[\s\S]*Turn 1 question[\s\S]*codex-reply-1/);
    assert.doesNotMatch(acpPrompts[0], /旁路\/分支对话转为独立主对话/);
    assert.equal(store.getLink(sessionId)?.engine, 'antigravity');
    assert.equal(store.getLink(sessionId, 'antigravity')?.acpSessionId, 'acp-1');
    assert.equal(store.getLink(sessionId, 'codex')?.threadId, 'thr-1', 'Switching to Antigravity must preserve Codex threadId');
    assert.equal(store.getLink(sessionId, 'codex').syncedUserTurns.count, 1);
    assert.equal(store.getLink(sessionId, 'antigravity').syncedUserTurns.count, 2);

    // Turn 3: Switch back to Codex -> reuses thr-1 (no new thread!) and seeds Turn 2 context
    await drain(cx.stream({
      sessionId,
      model: 'gpt-6.2-sol',
      messages: [
        { role: 'user', content: 'Turn 1 question' },
        { role: 'assistant', content: 'codex-reply-1' },
        { role: 'user', content: 'Turn 2 on Antigravity' },
        { role: 'assistant', content: 'ag-reply-1' },
        { role: 'user', content: 'Turn 3 back on Codex' },
      ],
    }));
    assert.equal(codexStarts, 1, 'Switching back to Codex must reuse original thr-1 instead of creating a new thread');
    assert.equal(codexResumes, 0);
    assert.match(codexPrompts[1], /<inherited_conversation_history>[\s\S]*ag-reply-1/);
    assert.equal(store.getLink(sessionId, 'antigravity')?.acpSessionId, 'acp-1', 'Switching back to Codex must preserve Antigravity acpSessionId');
    const reloaded = new BridgeStore({ dataDir });
    assert.equal(reloaded.getLink(sessionId).syncedUserTurns.count, 3);
    assert.equal(reloaded.getLink(sessionId).byEngine.codex.syncedUserTurns.count, 3);
    assert.equal(reloaded.getLink(sessionId, 'antigravity').syncedUserTurns.count, 2);

    // deleteLinksForHost with specific engine removes only that engine slot while preserving the other
    assert.equal(store.deleteLinksForHost('local', 'codex'), true);
    assert.equal(store.getLink(sessionId, 'codex'), null);
    assert.equal(store.getLink(sessionId, 'antigravity')?.acpSessionId, 'acp-1');
    assert.equal(store.getLink(sessionId)?.engine, 'antigravity');
  });

  await test('TASK-21.2 Cut 3: Codex streams bounded command tails and clears throttle timers', async () => {
    const sessionId = 'codex-live-output';
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, sessionId) });
    const records = [];
    const session = { header: { cwd: tmpRoot }, appendPluginRecord: (_type, data) => records.push(data) };
    const ctx = {
      agents: new Map([[sessionId, { session }]]),
      agentPresets: { presetForSession: () => store.getPresetId() },
      get() {},
    };
    const driver = new CodexDriver({
      ctx, store, authManager: { isAuthorizedForRun: () => true },
      mountManager: { resolveRouteForCwd: () => ({ ok: true, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' }) },
    });
    let listener;
    let onTurn;
    let nextThread = 0;
    driver._getClient = async () => client;
    const client = {
      async startThread() { return { thread: { id: `live-${++nextThread}` } }; },
      setThreadListener(_id, fn) { listener = fn; },
      async startTurn({ threadId }) {
        const turnId = 'live-turn';
        listener('turn/started', { turn: { id: turnId } });
        await onTurn({
          start(itemId) {
            listener('item/started', { item: { id: itemId, type: 'commandExecution', command: 'echo stream' } });
          },
          delta(itemId, delta) {
            listener('item/commandExecution/outputDelta', { itemId, delta, threadId, turnId });
          },
          complete(itemId, aggregatedOutput) {
            listener('item/completed', { item: { id: itemId, type: 'commandExecution', command: 'echo stream', aggregatedOutput } });
          },
          finish(status = 'completed') { listener('turn/completed', { turn: { id: turnId, status } }); },
        });
        return { turn: { id: turnId } };
      },
    };
    const run = async (kind) => {
      let reason;
      for await (const event of driver.stream({
        sessionId, messages: [{ role: 'user', content: 'Run command' }],
      })) {
        if (event.type === 'finish') reason = event.reason;
      }
      assert.equal(reason?.kind, kind, reason?.failure?.message);
      assert.equal(listener, null);
    };

    const pending = new Set();
    const cleared = new Set();
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const setMock = mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => {
      const timer = realSetTimeout(() => {
        pending.delete(timer);
        fn(...args);
      }, delay);
      if (delay <= 200) pending.add(timer);
      return timer;
    });
    const clearMock = mock.method(globalThis, 'clearTimeout', (timer) => {
      if (pending.delete(timer)) cleared.add(timer);
      realClearTimeout(timer);
    });

    try {
      const cap = 64 * 1024;
      onTurn = async ({ start, delta, complete, finish }) => {
        start('aggregate');
        delta('aggregate', 'a'.repeat(cap));
        assert.equal(records.at(-1).output, 'a'.repeat(cap));
        assert.equal(records.at(-1).status, 'running');
        assert.equal(records.at(-1).target, 'echo stream');
        assert.equal(records.at(-1).label, '运行命令');
        delta('aggregate', 'b'.repeat(cap + 9));
        delta('aggregate', 'tail');
        assert.equal(records.length, 2);
        assert.equal(pending.size, 1);
        assert.equal([...pending][0].hasRef(), false);
        await new Promise((resolve) => realSetTimeout(resolve, 225));
        assert.equal(records.at(-1).output, 'b'.repeat(cap - 4) + 'tail');

        delta('aggregate', 'hidden by final aggregate');
        const aggregateTimer = [...pending][0];
        complete('aggregate', 'final aggregate');
        assert.equal(records.at(-1).output, 'final aggregate');
        assert.equal(cleared.has(aggregateTimer), true);

        start('fallback');
        delta('fallback', '界'.repeat(22000) + '!');
        delta('fallback', ' latest');
        const fallbackTimer = [...pending][0];
        complete('fallback', '');
        const final = records.at(-1);
        assert.equal(final.callId, 'fallback');
        assert.equal(final.status, 'completed');
        assert.ok(Buffer.byteLength(final.output) <= cap);
        assert.match(final.output, /^界+! latest$/);
        assert.equal(cleared.has(fallbackTimer), true);
        finish();
      };
      await run('stop');

      for (const [status, kind] of [['completed', 'stop'], ['interrupted', 'aborted'], ['failed', 'error']]) {
        let timer;
        onTurn = async ({ start, delta, finish }) => {
          start('unfinished');
          delta('unfinished', 'first');
          delta('unfinished', 'second');
          [timer] = pending;
          finish(status);
        };
        await run(kind);
        assert.ok(timer && cleared.has(timer), `Turn ${status} must cancel its pending timer`);
        assert.equal(pending.size, 0);
        assert.equal(records.at(-1).output, 'firstsecond');
      }
    } finally {
      for (const timer of pending) realClearTimeout(timer);
      setMock.mock.restore();
      clearMock.mock.restore();
    }
  });

  await test('TASK-21.2 Cut 3: Antigravity streams output through partial and output-free ACP updates', async () => {
    const sessionId = 'agy-live-output';
    const store = new BridgeStore({ dataDir: path.join(tmpRoot, sessionId) });
    const records = [];
    const session = { header: { cwd: tmpRoot }, appendPluginRecord: (_type, data) => records.push(data) };
    const driver = new AntigravityDriver({
      ctx: {
        agents: new Map([[sessionId, { session }]]),
        agentPresets: { presetForSession: () => store.getPresetId() },
        get() {},
      },
      store, authManager: { isAuthorizedForRun: () => true },
      mountManager: { resolveRouteForCwd: () => ({ ok: true, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' }) },
    });
    let listener;
    driver._getClient = async () => ({
      async newSession() { return { sessionId: 'live-acp' }; },
      async setModel() {},
      async setMode(_id, mode) { return { ok: true, appliedMode: mode }; },
      setUpdateListener(_id, fn) { listener = fn; },
      async prompt() {
        const toolCallId = 'command';
        const update = (fields = {}) => listener({ sessionUpdate: 'tool_call_update', toolCallId, ...fields });
        listener({ sessionUpdate: 'tool_call', toolCallId, name: 'run_command', status: 'in_progress' });
        update({ status: 'in_progress', rawOutput: { stdout: 'first\n' } });
        assert.equal(records.at(-1).output, 'first\n');
        assert.equal(records.at(-1).status, 'running');

        update({ rawOutput: 'first\nsecond\n' });
        update({ content: [{ type: 'content', content: { type: 'text', text: 'third' } }] });
        update({ status: 'in_progress', rawInput: { command: 'echo stream' } });
        assert.equal(records.at(-1).output, 'first\n');
        await new Promise((resolve) => setTimeout(resolve, 225));
        assert.equal(records.at(-1).output, 'first\nsecond\nthird');

        update({ rawOutput: 'y'.repeat(64 * 1024 + 1) + ' end' });
        update({ status: 'completed' });
        assert.equal(records.at(-1).output, 'y'.repeat(64 * 1024 - 4) + ' end');
        assert.equal(records.at(-1).status, 'completed');
        return { stopReason: 'end_turn' };
      },
    });
    let reason;
    for await (const event of driver.stream({
      sessionId, model: 'gemini-4-neon', messages: [{ role: 'user', content: 'Run command' }],
    })) {
      if (event.type === 'finish') reason = event.reason;
    }
    assert.equal(reason?.kind, 'stop', reason?.failure?.message);
    assert.equal(listener, null);
  });

  await test('TASK-21.2 Cut 4: user turn fingerprints filter synthetic input and compare bounded overlapping history', () => {
    const user = (content, kind) => ({ role: 'user', content, ...(kind ? { source: { kind } } : {}) });
    const messages = Array.from({ length: 66 }, (_, i) => user(`Turn ${i + 1}`));
    const recorded = extractCommittedUserTurnHashes(messages);
    assert.equal(recorded.count, 66);
    assert.equal(recorded.tailHashes.length, 64);
    assert.ok(recorded.tailHashes.every((hash) => /^[a-f0-9]{12}$/.test(hash)));
    for (const kind of ['subagent-settled', 'schedule', 'tool-jobs', 'webhook', 'agent-instructions', 'system', 'plugin', 'plugin:extension', 'runtime-context', 'compact-checkpoint']) {
      assert.deepEqual(extractPriorUserTurnHashes([...messages, user('synthetic', kind)]), recorded);
    }
    const extended = [...messages, user('Another prior turn'), user('Incoming', 'user')];
    assert.equal(isConversationRewound(recorded, extractPriorUserTurnHashes(extended)), false);
    extended[3] = user('Edited in overlapping history');
    assert.equal(isConversationRewound(recorded, extractPriorUserTurnHashes(extended)), true);
    assert.deepEqual(extractCommittedUserTurnHashes([user(' one\r\ntwo ')]),
      extractCommittedUserTurnHashes([user([{ type: 'text', text: 'one\ntwo' }])]));
    const attachments = (...names) => extractCommittedUserTurnHashes([
      user(names.map((name) => ({ type: 'file', attachment: { name } }))),
    ]);
    assert.notDeepEqual(attachments('a.txt'), attachments('b.txt'));
    assert.notDeepEqual(attachments('a.txt'), attachments('a.txt', 'a.txt'));
  });

  for (const engine of ['codex', 'antigravity']) {
    await test(`TASK-21.2 Cut 4: ${engine} reuses normal, wakeup, compacted and legacy sessions and reseeds rewound histories`, async () => {
      const isCodex = engine === 'codex';
      const handle = isCodex ? 'threadId' : 'acpSessionId';
      const model = isCodex ? 'gpt-6.2-sol' : 'gemini-4-neon';
      const sessionId = `rewind-${engine}`;
      const store = new BridgeStore({ dataDir: path.join(tmpRoot, sessionId) });
      const agent = { id: sessionId, session: { header: { cwd: tmpRoot } } };
      const ctx = {
        agents: new Map([[sessionId, agent]]),
        agentPresets: { presetForSession: () => store.getPresetId() },
        get() {},
      };
      const Driver = isCodex ? CodexDriver : AntigravityDriver;
      const driver = new Driver({
        ctx, store, authManager: { isAuthorizedForRun: () => true },
        mountManager: { resolveRouteForCwd: () => ({ ok: true, hostId: 'local', host: store.getLocalHost(), cwd: tmpRoot, label: 'Local' }) },
      });
      const listeners = new Map();
      const prompts = [];
      const loaded = [];
      const compacted = [];
      const closed = [];
      let starts = 0;
      let cancelled = false;
      const setListener = (id, fn) => fn ? listeners.set(id, fn) : listeners.delete(id);
      const client = isCodex ? {
        setThreadListener: setListener,
        async startThread() { return { thread: { id: `new-${++starts}` } }; },
        async resumeThread({ threadId }) { loaded.push(threadId); return { thread: { id: threadId } }; },
        async startTurn({ threadId, input }) {
          prompts.push({ id: threadId, text: input[0].text });
          listeners.get(threadId)('turn/completed', { turn: { status: cancelled ? 'interrupted' : 'completed' } });
        },
        async compactThread(id) {
          compacted.push(id);
          listeners.get(id)('item/completed', { item: { type: 'contextCompaction' } });
        },
      } : {
        setUpdateListener: setListener,
        async newSession() { return { sessionId: `new-${++starts}` }; },
        async loadSession(id) { loaded.push(id); return { sessionId: id }; },
        async closeSession(id) { closed.push(id); },
        async setModel() {},
        async setMode(_id, mode) { return { ok: true, appliedMode: mode }; },
        async prompt(id, input) {
          if (input[0].text === '/compact') compacted.push(id);
          else prompts.push({ id, text: input[0].text });
          return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
        },
      };
      driver._getClient = async () => client;
      const run = async (messages, expectedId) => {
        let reason;
        for await (const event of driver.stream({ sessionId, model, messages })) {
          if (event.type === 'finish') reason = event.reason;
        }
        assert.equal(reason?.kind, cancelled ? 'aborted' : 'stop', reason?.failure?.message);
        assert.equal(prompts.at(-1)?.id, expectedId);
        assert.equal(store.getLink(sessionId, engine)[handle], expectedId);
        assert.equal(listeners.size, 0);
        return prompts.at(-1).text;
      };
      const user = (content) => ({ role: 'user', source: { kind: 'user' }, content });
      const assistant = (content) => ({ role: 'assistant', content });
      const turn1 = user('Turn 1 original');
      const turn2 = user('Turn 2 original');
      const turn3 = user('Turn 3 original');
      const history1 = [turn1, assistant('Reply 1')];
      const history2 = [...history1, turn2, assistant('Reply 2')];
      const wakeup = { role: 'user', source: { kind: 'subagent-settled' }, content: 'Subagent finished' };
      const historyWithWakeup = [...history2, wakeup, assistant('Wakeup reply')];

      store.setLink(sessionId, { engine, hostId: 'local', cwd: tmpRoot, [handle]: 'legacy' });
      assert.equal(store.getLink(sessionId).syncedUserTurns, undefined);
      await run([turn1], 'legacy');
      assert.deepEqual(loaded, ['legacy']);
      await run([...history1, turn2], 'legacy');
      await run([...history2, wakeup], 'legacy');
      const fingerprint = store.getLink(sessionId).syncedUserTurns;
      assert.equal(fingerprint.count, 2);
      await driver.runCompact({ agent });
      assert.deepEqual(compacted, ['legacy']);
      assert.deepEqual(store.getLink(sessionId).syncedUserTurns, fingerprint);
      await run([...historyWithWakeup, turn3], 'legacy');
      assert.equal(starts, 0);
      assert.equal(store.getLink(sessionId).syncedUserTurns.count, 3);

      const editedTurn2 = user('Turn 2 edited');
      let prompt = await run([...history1, editedTurn2], 'new-1');
      assert.match(prompt, /<inherited_conversation_history>[\s\S]*Turn 1 original[\s\S]*Reply 1[\s\S]*<\/inherited_conversation_history>[\s\S]*Turn 2 edited/);
      assert.doesNotMatch(prompt, /Turn 2 original|Turn 3 original|Wakeup reply/);
      assert.equal(driver.loadedInProc.has('local:legacy'), false);
      assert.equal(store.getLink(sessionId).byEngine[engine].syncedUserTurns.count, 2);

      const editedHistory = [user('Turn 1 edited in place'), history1[1], editedTurn2, assistant('New reply 2')];
      prompt = await run([...editedHistory, turn3], 'new-2');
      assert.match(prompt, /<inherited_conversation_history>[\s\S]*Turn 1 edited in place[\s\S]*Turn 2 edited/);
      assert.doesNotMatch(prompt, /Turn 1 original/);
      assert.equal(starts, 2);
      if (!isCodex) assert.deepEqual(closed, ['legacy', 'new-1']);

      cancelled = true;
      await run([...editedHistory, turn3, assistant('Reply 3'), user('Cancelled turn')], 'new-2');
      assert.equal(store.getLink(sessionId).syncedUserTurns.count, 3);
      assert.doesNotMatch(fs.readFileSync(store.linksFile, 'utf8'), /Turn 1 edited|Turn 2 edited|Cancelled turn/);
    });
  }

  await test('v0.1.2 Cut 3: Codex /plan enforces real read-only plan state with and without host planMode service', async () => {
    const dataDir = path.join(tmpRoot, 'v012-cut3-codex-plan');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();
    const mountManager = new MountManager({ store, hostRunner });

    // Case A: Host provides DSH 0.2.2-rc.5 planMode.set(agent, boolean)
    let planActive = false;
    const planSetCalls = [];
    const steered = [];
    const registered = new Map();
    const ctxWithPlan = {
      get(name) {
        if (name === 'planMode') return { selectedActive: () => planActive, set: (_a, v) => { planActive = v; planSetCalls.push(v); return 'committed'; } };
        return undefined;
      },
    };
    const cxA = new CodexDriver({ ctx: ctxWithPlan, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager });
    const agentA = {
      id: 'sess-cx-plan-a',
      session: { id: 'sess-cx-plan-a', log: [] },
      model: { current: () => ({ provider: 'codex' }) },
      steer: (msg) => steered.push({ msg, planActiveAtSteer: planActive }),
      ctx: {
        commands: {
          find: () => null,
          register(spec) { registered.set(spec.name, spec); return () => registered.delete(spec.name); },
        },
      },
    };
    const cbA = new CommandsBridge({ ctx: ctxWithPlan, store, drivers: [cxA] });
    cbA.syncAgent(agentA, store.getPresetId());
    const resOn = await registered.get('plan').handler({ agent: agentA, rawInput: 'audit module', attachments: [] });
    assert.equal(resOn.kind, 'success');
    assert.deepEqual(planSetCalls, [true]);
    assert.equal(steered.length, 1);
    assert.equal(steered[0].planActiveAtSteer, true, 'planMode must be enabled BEFORE steering Codex');
    assert.deepEqual(mapToCodexPolicy(cxA._readEffectivePermissions(agentA)), { sandbox: 'read-only', approvalPolicy: 'on-request' });
    const resOff = await registered.get('plan').handler({ agent: agentA, rawInput: 'off', attachments: [] });
    assert.equal(resOff.kind, 'success');
    assert.deepEqual(planSetCalls, [true, false]);
    assert.equal(steered.length, 1, '/plan off must not steer');
    cbA.dispose();

    // Case B: Preset without planMode service (external-agent preset) uses session.append + driver fallback
    const steeredB = [];
    const registeredB = new Map();
    const logB = [];
    const ctxNoPlan = { get: () => undefined };
    const cxB = new CodexDriver({ ctx: ctxNoPlan, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager });
    const agentB = {
      id: 'sess-cx-plan-b',
      session: { id: 'sess-cx-plan-b', log: logB, append: (type, data) => logB.push({ type, data }) },
      model: { current: () => ({ provider: 'codex' }) },
      steer: (msg) => steeredB.push(msg),
      ctx: {
        commands: {
          find: () => null,
          register(spec) { registeredB.set(spec.name, spec); return () => registeredB.delete(spec.name); },
        },
      },
    };
    const cbB = new CommandsBridge({ ctx: ctxNoPlan, store, drivers: [cxB] });
    cbB.syncAgent(agentB, store.getPresetId());
    const bareRes = await registeredB.get('plan').handler({ agent: agentB, rawInput: '', attachments: [] });
    assert.equal(bareRes.kind, 'success');
    assert.equal(steeredB.length, 0, 'Bare /plan enables plan mode without waking the LLM');
    assert.equal(cxB._readEffectivePermissions(agentB).planActive, true);
    assert.deepEqual(mapToCodexPolicy(cxB._readEffectivePermissions(agentB)), { sandbox: 'read-only', approvalPolicy: 'on-request' });
    await registeredB.get('plan').handler({ agent: agentB, rawInput: 'off', attachments: [] });
    assert.equal(cxB._readEffectivePermissions(agentB).planActive, false);
    cbB.dispose();
  });

  await test('v0.1.2 Cut 4: Codex spawn & login enforce file credentials store and strip inherited OPENAI_API_KEY', async () => {
    const prevKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-inherited-host-key';
    try {
      const localHost = { id: 'local', type: 'local', name: 'Local', cliPaths: { codex: '/opt/codex/bin/codex.js' }, env: {} };
      const specNoOverride = buildCodexSpawnSpec({ host: localHost, authDir: '/tmp/cx-auth' });
      assert.deepEqual(specNoOverride.args.slice(1, 4), ['-c', 'cli_auth_credentials_store="file"', 'app-server']);
      assert.equal(specNoOverride.env.OPENAI_API_KEY, undefined, 'Inherited OPENAI_API_KEY must be stripped by default');

      const hostWithExplicit = { ...localHost, env: { OPENAI_API_KEY: 'sk-explicit-host-env' } };
      const specWithOverride = buildCodexSpawnSpec({ host: hostWithExplicit, authDir: '/tmp/cx-auth' });
      assert.equal(specWithOverride.env.OPENAI_API_KEY, 'sk-explicit-host-env', 'Explicit host.env OPENAI_API_KEY must be preserved');

      // CodexAppServerClient must NOT resurrect stripped OPENAI_API_KEY from process.env
      const probeScript = path.join(tmpRoot, 'codex-env-probe.mjs');
      fs.writeFileSync(
        probeScript,
        [
          'import readline from "node:readline";',
          'const rl = readline.createInterface({ input: process.stdin });',
          'rl.on("line", (line) => {',
          '  const m = JSON.parse(line);',
          '  if (m.id !== undefined) {',
          '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { hasKey: Object.prototype.hasOwnProperty.call(process.env, "OPENAI_API_KEY"), key: process.env.OPENAI_API_KEY ?? null } }) + "\\n");',
          '  }',
          '});',
        ].join('\n'),
        'utf8'
      );
      const client = new CodexAppServerClient({ command: process.execPath, args: [probeScript], env: specNoOverride.env, label: 'env-probe' });
      try {
        const initRes = await client.ensureStarted();
        assert.equal(initRes.hasKey, false, 'Spawned Codex child process must not inherit host OPENAI_API_KEY');
      } finally {
        await client.dispose();
      }

      // AuthManager._startCodexLogin passes through buildCodexSpawnSpec with file credential store flag
      const capturedSpecs = [];
      const store = new BridgeStore({ dataDir: path.join(tmpRoot, 'v012-cut4-login') });
      const realRunner = new HostRunner();
      const spies = [
        mock.method(CodexAppServerClient.prototype, 'ensureStarted', async function () { capturedSpecs.push({ args: this.args, env: this.env }); }),
        mock.method(CodexAppServerClient.prototype, 'startLogin', async () => ({})),
        mock.method(CodexAppServerClient.prototype, 'readAccount', async () => ({ account: { type: 'apiKey' } })),
        mock.method(CodexAppServerClient.prototype, 'dispose', async () => {}),
      ];
      const auth = new AuthManager({ store, hostRunner: realRunner });
      try {
        await auth.startLogin('local', 'codex', { method: 'apiKey', apiKey: 'sk-test-123' });
        assert.equal(capturedSpecs.length, 1);
        assert.ok(capturedSpecs[0].args.includes('-c') && capturedSpecs[0].args.includes('cli_auth_credentials_store="file"'));
        assert.equal(capturedSpecs[0].env.OPENAI_API_KEY, undefined);
      } finally {
        await auth.dispose();
        for (const s of spies) s.mock.restore();
      }
    } finally {
      if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevKey;
    }
  });

  await test('v0.1.2 Cut 6: Antigravity classifies 429/403 from RPC/stderr without matching assistant body or auto-cancelling', async () => {
    assert.equal(classifyAntigravityError(new Error('ordinary network reset'), ''), null);
    const c429 = classifyAntigravityError(new Error('Prompt failed'), 'grpc status 429 RESOURCE_EXHAUSTED: quota exceeded');
    assert.equal(c429?.code, 'RATE_LIMIT');
    assert.match(c429?.message || '', /RESOURCE_EXHAUSTED/);
    const c403 = classifyAntigravityError(Object.assign(new Error('Request rejected'), { rpcError: { code: 403, message: 'TOS_VIOLATION' } }), '');
    assert.equal(c403?.code, 'AUTH');
    assert.match(c403?.message || '', /TOS_VIOLATION/);

    const dataDir = path.join(tmpRoot, 'v012-cut6-ag-errors');
    const store = new BridgeStore({ dataDir });
    const hostRunner = new HostRunner();
    const mountManager = new MountManager({ store, hostRunner });
    const sessionId = 'sess-ag-err';
    const agent = { id: sessionId, session: { id: sessionId, header: { cwd: tmpRoot } } };
    const ctx = {
      agents: new Map([[sessionId, agent]]),
      agentPresets: { presetForSession: () => store.getPresetId() },
      get() { return undefined; },
    };

    let cancelCalls = 0;
    let mode = 'body-mentions-codes';
    const fakeClient = {
      isAlive: () => true,
      remoteMcpAvailable: false,
      stderrTail: [],
      _stderrTotal: 0,
      _listeners: new Map(),
      pushStderr(text) { this.stderrTail.push(text); this._stderrTotal += 1; },
      getStderrCursor() { return this._stderrTotal; },
      getStderrSince(cursor = 0) {
        const added = this._stderrTotal - cursor;
        return added > 0 ? this.stderrTail.slice(-added).join('') : '';
      },
      notify(method) { if (method === 'session/cancel') cancelCalls += 1; },
      setUpdateListener(sid, fn) { if (fn) this._listeners.set(sid, fn); else this._listeners.delete(sid); },
      async newSession() { return { sessionId: 'acp-err-1', modes: { currentModeId: 'accept-edits' } }; },
      async loadSession(sid) { return { sessionId: sid }; },
      async setModel() {},
      async setMode(_sid, m) { return { ok: true, appliedMode: m }; },
      async prompt(sid) {
        if (mode === 'body-mentions-codes') {
          this._listeners.get(sid)?.({
            sessionUpdate: 'agent_message_chunk',
            content: { text: 'Troubleshooting guide: 429 RESOURCE_EXHAUSTED and 403 TOS_VIOLATION explained.' },
          });
          return { stopReason: 'end_turn' };
        }
        if (mode === 'fail-429') {
          this.pushStderr('ERROR status=429 RESOURCE_EXHAUSTED model capacity exhausted\n');
          throw new Error('Upstream RPC failure');
        }
        if (mode === 'fail-403') {
          this.pushStderr('ERROR status=403 TOS_VIOLATION account restricted\n');
          throw new Error('Access denied');
        }
        throw new Error('Generic socket hang up');
      },
    };

    const ag = new AntigravityDriver({ ctx, store, hostRunner, authManager: { isAuthorizedForRun: () => true }, mountManager, logger: { info() {}, warn() {}, error() {} } });
    ag._getClient = async () => fakeClient;
    const limited = [];
    ag.onRateLimited = (hostId) => limited.push(hostId);
    const drainFinish = async () => {
      let finish = null;
      for await (const ev of ag.stream({ sessionId, model: 'gemini-4-neon', messages: [{ role: 'user', content: 'hi' }] })) {
        if (ev.type === 'finish') finish = ev;
      }
      return finish;
    };

    // 1. Assistant prose discussing 429/403 must complete normally with zero session/cancel
    mode = 'body-mentions-codes';
    const okFinish = await drainFinish();
    assert.equal(okFinish?.reason?.kind, 'stop');
    assert.equal(cancelCalls, 0);

    // 2. 429 stderr on failed prompt -> RATE_LIMIT with clear hint, zero auto session/cancel,
    //    and the quota hook fires once for the host that was actually used
    mode = 'fail-429';
    const f429 = await drainFinish();
    assert.equal(f429?.reason?.kind, 'error');
    assert.equal(f429?.reason?.failure?.code, 'RATE_LIMIT');
    assert.match(f429?.reason?.failure?.message || '', /429/);
    assert.equal(cancelCalls, 0);
    assert.deepEqual(limited, ['local']);

    // 3. 403 TOS_VIOLATION stderr -> AUTH with clear hint, zero auto session/cancel
    mode = 'fail-403';
    const f403 = await drainFinish();
    assert.equal(f403?.reason?.kind, 'error');
    assert.equal(f403?.reason?.failure?.code, 'AUTH');
    assert.match(f403?.reason?.failure?.message || '', /403/);
    assert.equal(cancelCalls, 0);

    // 4. Subsequent unrelated error does NOT inherit stale 403 stderr from prior turn
    mode = 'fail-generic';
    const fGeneric = await drainFinish();
    assert.equal(fGeneric?.reason?.kind, 'error');
    assert.equal(fGeneric?.reason?.failure?.code, 'TRANSPORT');
    // Only the 429 fired the quota hook; 403 and transport errors must not
    assert.deepEqual(limited, ['local']);
  });

  await test('Transcript helpers: one shared extraction for /btw context sync and promoted-session seeds', async () => {
    const u = (text, extra = {}) => ({ role: 'user', content: [{ type: 'text', text }], ...extra });
    const a = (text) => ({ role: 'assistant', content: [{ type: 'text', text }] });

    // 1. session.messages() is preferred; runtime-context and textless records are dropped, long text is clipped
    const fromMessages = extractAgentTranscriptEntries({
      session: {
        messages: () => [u('first question'), a('  '), { role: 'user', source: { kind: 'runtime-context' }, content: 'cwd: /tmp' }, a('x'.repeat(5000))],
        log: [{ type: 'user/message', data: u('from log') }],
      },
    }, 100);
    assert.deepEqual(fromMessages, ['[User]\nfirst question', `[Assistant]\n${'x'.repeat(100)}`]);

    // 2. Without messages() the event log is scanned; a record without a role takes it from the event
    const fromLog = extractAgentTranscriptEntries({
      session: {
        log: [
          { type: 'permission/preset', data: { preset: 'read-only' } },
          { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'hello' }] } } },
          { type: 'user/message', data: { role: 'user', content: 'plain string' } },
          { type: 'user/message' },
        ],
      },
    });
    assert.deepEqual(fromLog, ['[Assistant]\nhello', '[User]\nplain string']);
    assert.deepEqual(extractAgentTranscriptEntries({ session: {} }), []);

    // 3. Snapshot keeps the newest entries that fit, honours startIndex, and reports the total
    const agent = { session: { messages: () => [u('q1'), a('a1'), u('q2'), a('a2')] } };
    assert.deepEqual(buildAgentTranscriptSnapshot(agent, 1000, 0), {
      text: '[User]\nq1\n\n[Assistant]\na1\n\n[User]\nq2\n\n[Assistant]\na2',
      totalEntries: 4,
    });
    assert.deepEqual(buildAgentTranscriptSnapshot(agent, 24, 2), { text: '[Assistant]\na2', totalEntries: 4 });
    assert.deepEqual(buildAgentTranscriptSnapshot(agent, 24, 4), { text: '', totalEntries: 4 });
    // A single oversized entry is still kept rather than yielding nothing
    assert.equal(buildAgentTranscriptSnapshot({ session: { messages: () => [u('x'.repeat(50))] } }, 10, 0).text, `[User]\n${'x'.repeat(50)}`);

    // 4. Prior-message seed stops before the latest user turn and skips plugin-sourced records
    assert.equal(extractPriorMessagesTranscript([u('q1'), a('a1'), u('q2')]), '[User]\nq1\n\n[Assistant]\na1');
    assert.equal(extractPriorMessagesTranscript([u('q1'), { ...a('injected'), source: { kind: 'plugin:dsh-agent-bridge' } }, u('q2')]), '[User]\nq1');
    assert.equal(extractPriorMessagesTranscript([u('q1')]), '');
    assert.equal(extractPriorMessagesTranscript([]), '');
  });
}
