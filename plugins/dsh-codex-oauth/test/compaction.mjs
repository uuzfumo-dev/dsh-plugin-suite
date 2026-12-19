import assert from 'node:assert/strict';
import test from 'node:test';
import { responsesRequest } from '../lib/responses-request.js';

test('only compaction may supply an internal maxTokens budget', async () => {
  const binding = { model: 'fixture', info: {} };
  const options = { messages: [], maxTokens: 512 };
  await assert.rejects(responsesRequest(options, binding), /maxTokens/);
  const { body } = await responsesRequest({ ...options, purpose: 'compaction' }, binding);
  assert.deepEqual(body, { model: 'fixture', input: [], store: false, stream: true });
});
