import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AcpProcessClient } from '../../src/drivers/acp-client.js';
import { CodexAppServerClient } from '../../src/drivers/codex-client.js';
import { normalizeAntigravityTurnUsage } from '../../src/drivers/antigravity.js';
import { extractCodexContextWindow, normalizeCodexTokenUsage } from '../../src/drivers/codex.js';
import { buildAcpToolEvent, buildCodexToolEvent, createTurnToolTracker } from '../../src/tool-trajectory.js';

function readTranscriptLines(repoRoot, filename) {
  const fullPath = path.join(repoRoot, 'test', 'fixtures', 'transcripts', filename);
  return fs.readFileSync(fullPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export async function run({ test, REPO_ROOT }) {
  await test('Transcript replay: ACP minimal turn fixture decodes thought, tool lifecycle, text, and usage', () => {
    const lines = readTranscriptLines(REPO_ROOT, 'acp-minimal-turn.jsonl');
    assert.ok(lines.length >= 5);

    const client = new AcpProcessClient({ command: 'noop', args: [], label: 'replay-acp' });
    const updates = [];
    client.setUpdateListener('acp-sess-demo', (update) => updates.push(update));
    for (const line of lines) {
      client._handleLine(line);
    }

    assert.equal(updates.length, lines.length);
    const thoughts = updates
      .filter((u) => u.sessionUpdate === 'agent_thought_chunk')
      .map((u) => u.content?.text || '')
      .join('');
    const text = updates
      .filter((u) => u.sessionUpdate === 'agent_message_chunk')
      .map((u) => u.content?.text || '')
      .join('');
    assert.equal(thoughts, 'Checking package version.');
    assert.equal(text, 'Version is 1.0.0.');

    const records = [];
    const fakeSession = { id: 'demo-session' };
    const tracker = createTurnToolTracker(fakeSession, {
      appendPluginRecord: (_sess, type, data) => records.push({ type, data }),
      engine: 'antigravity',
    });
    assert.equal(tracker.canAppend, true);
    for (const update of updates) {
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        const evt = buildAcpToolEvent(update);
        assert.ok(evt);
        tracker.emit(evt);
      }
    }
    assert.equal(records.length, 2);
    assert.equal(records[0].data.status, 'running');
    assert.equal(records[1].data.status, 'completed');
    assert.equal(records[1].data.callId, 'call-demo-1');

    const latestUsageUpdate = updates.findLast((u) => u.sessionUpdate === 'usage_update');
    assert.equal(latestUsageUpdate.size, 1048576);
    const normalized = normalizeAntigravityTurnUsage({ latestUsageUpdate });
    assert.equal(normalized.inputTokens, 12500);
    assert.equal(normalized.totalTokens, 12500);
  });

  await test('Transcript replay: Codex minimal turn fixture decodes deltas, command item, usage, and completion', () => {
    const lines = readTranscriptLines(REPO_ROOT, 'codex-minimal-turn.jsonl');
    assert.ok(lines.length >= 7);

    const client = new CodexAppServerClient({ command: 'noop', args: [], label: 'replay-codex' });
    const events = [];
    client.setThreadListener('thr-demo-1', (method, params) => events.push({ method, params }));
    for (const line of lines) {
      client._handleLine(line);
    }

    assert.equal(events.length, lines.length);
    assert.equal(events[0].method, 'turn/started');
    assert.equal(events.at(-1).method, 'turn/completed');
    assert.equal(events.at(-1).params.turn.status, 'completed');

    const reasoning = events
      .filter((e) => e.method === 'item/reasoning/summaryTextDelta')
      .map((e) => e.params.delta)
      .join('');
    const outputDelta = events
      .filter((e) => e.method === 'item/commandExecution/outputDelta')
      .map((e) => e.params.delta)
      .join('');
    const text = events
      .filter((e) => e.method === 'item/agentMessage/delta')
      .map((e) => e.params.delta)
      .join('');
    assert.equal(reasoning, 'Inspecting repo status.');
    assert.equal(outputDelta, ' M README.md\n');
    assert.equal(text, 'Working tree has 1 modified file.');

    const startedItem = events.find((e) => e.method === 'item/started')?.params?.item;
    const completedItem = events.find((e) => e.method === 'item/completed')?.params?.item;
    const startedEvt = buildCodexToolEvent(startedItem, 'started');
    const completedEvt = buildCodexToolEvent(completedItem, 'completed');
    assert.equal(startedEvt.status, 'running');
    assert.equal(completedEvt.status, 'completed');
    assert.equal(completedEvt.exitCode, 0);

    const usageParams = events.find((e) => e.method === 'thread/tokenUsage/updated')?.params;
    assert.equal(extractCodexContextWindow(usageParams.tokenUsage), 400000);
    const usage = normalizeCodexTokenUsage(usageParams.tokenUsage);
    assert.equal(usage.inputTokens, 5000);
    assert.equal(usage.cacheReadTokens, 3000);
    assert.equal(usage.outputTokens, 120);
    assert.equal(usage.reasoningTokens, 40);
    assert.equal(usage.totalTokens, 8120);
  });
}
