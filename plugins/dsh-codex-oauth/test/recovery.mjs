import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Context } from "@deepseek-ai/cordis";
import { LlmRuntime } from "@deepseek-ai/dsh-llm";
import { createCodexAdapter } from "../lib/adapter.js";
import { CodexCredentialStore, OPENAI_CODEX_PROVIDER as provider, clearTokens } from "../lib/store.js";

const model = "fixture";
const now = 1_800_000_000_000;
const account = {
  clientId: "local-test", subject: "user", issuer: "https://auth.openai.com",
  access: "original", refresh: "rotate-me", expires: now + 3600000, idToken: "test-id",
  scopes: ["chatgpt.tokens.use.direct", "offline_access"],
};
const catalog = () => Response.json({ models: [{ slug: model, visibility: "list" }] });
const rotated = () => Response.json({ access_token: "fresh", refresh_token: "next", expires_in: 3600, token_type: "Bearer" });
const reject = (status = 401, code = "invalid_token") => Response.json({ error: { code } }, { status });
const offline = (code = "ECONNREFUSED") => { throw new TypeError("fetch failed", { cause: Object.assign(new Error(), { code }) }); };
const stream = () => {
  const event = { type: "response.completed", response: { output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] } };
  return new Response("data: " + JSON.stringify(event) + "\n\n", { headers: { "Content-Type": "text/event-stream" } });
};

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "codex-recovery-"));
  const store = new CodexCredentialStore(join(dir, "fixture.json"));
  await store.modify(provider, () => ({ ...account, ...overrides }));
  const calls = [], waits = [], events = [];
  const options = {
    now: () => now, onRecovery: event => events.push(event),
    wait: async ms => { waits.push(ms); assert.ok(waits.length < 15, "unexpected retry loop"); },
    fetch: async (url, init) => {
      const target = new URL(url).pathname.split("/").at(-1);
      calls.push(target);
      if (handlers[target]) return handlers[target](init);
      throw new Error("Unexpected request to " + target);
    },
  };
  const handlers = { models: catalog, token: rotated, responses: stream };
  const adapter = createCodexAdapter(store, undefined, options);
  t.after(async () => { adapter.dispose(); await rm(dir, { recursive: true, force: true }); });
  const run = async signal => {
    const result = await Array.fromAsync(adapter.stream({ provider, model, messages: [], signal }));
    assert.equal(result.at(-1).type, "finish");
  };
  return { adapter, store, options, calls, waits, events, handlers, run };
}

test("connection loss waits past DSH's budget then sends the same request", async t => {
  const { handlers, waits, events, adapter, run } = await fixture(t);
  const payloads = new Set();
  handlers.responses = ({ body }) => {
    payloads.add(body);
    return waits.length < 7 ? offline() : stream();
  };
  await run();
  assert.deepEqual(waits, [5000, 10000, 20000, 40000, 60000, 60000, 60000]);
  assert.equal(payloads.size, 1);
  assert.equal(adapter.recoveryStatus(), undefined);
  assert.deepEqual(events.at(-1), { kind: "network", attempt: 7, delay: 60000 });
});

test("catalog and OAuth recovery release the store lock and preserve credentials", async t => {
  const { handlers, options, calls, store, run } = await fixture(t, { expires: now - 1 });
  handlers.token = () => calls.length === 1 ? offline("EAI_AGAIN") : rotated();
  handlers.models = () => calls.length === 3 ? offline("UND_ERR_CONNECT_TIMEOUT") : catalog();
  options.wait = async () => {
    const saved = await store.transaction(doc => doc.registrations[0]);
    assert.equal(saved.refresh, calls.length === 1 ? "rotate-me" : "next");
  };
  await run();
  assert.deepEqual(calls, ["token", "token", "models", "models", "responses"]);
});

for (const target of ["models", "responses"]) {
  test(target + " 401 refreshes once even before expiry", async t => {
    const { handlers, store, calls, run } = await fixture(t);
    handlers[target] = ({ headers }) => headers.get("authorization") === "Bearer original"
      ? reject() : target === "models" ? catalog() : stream();
    await run();
    assert.equal(calls.filter(x => x === "token").length, 1);
    assert.equal((await store.read(provider)).refresh, "next");
  });
}

test("concurrent 401s share the rotated credential", async t => {
  const { handlers, calls, run } = await fixture(t);
  const both = Promise.withResolvers();
  let count = 0;
  handlers.responses = async ({ headers }) => {
    if (headers.get("authorization") !== "Bearer original") return stream();
    if (++count === 2) both.resolve();
    await both.promise;
    return reject();
  };
  await Promise.all([run(), run()]);
  assert.equal(calls.filter(x => x === "token").length, 1);
});

test("auth rejection during a network outage retains the refresh intent", async t => {
  const { handlers, calls, run } = await fixture(t);
  handlers.responses = ({ headers }) => headers.get("authorization") === "Bearer original" ? reject() : stream();
  handlers.token = () => calls.length === 3 ? offline() : rotated();
  await run();
  assert.deepEqual(calls, ["models", "responses", "token", "token", "responses"]);
});

for (const revoked of [false, true]) {
  test((revoked ? "confirmed invalid_grant" : "second 401") + " pauses until same-account login", async t => {
    const { handlers, options, store, adapter, calls, run } = await fixture(t);
    if (revoked) handlers.token = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    handlers.responses = ({ headers }) => headers.get("authorization") === "Bearer reauthorized" ? stream() : reject();
    options.wait = async ms => {
      assert.equal(ms, 3000);
      assert.equal(adapter.recoveryStatus().kind, "login");
      assert.equal((await store.read(provider))?.access, revoked ? undefined : "fresh");
      await store.transaction(doc => {
        clearTokens(doc.registrations[0]);
        Object.assign(doc.registrations[0], account, { access: "reauthorized" });
        doc.generation++;
      });
    };
    await run();
    assert.equal(calls.filter(x => x === "token").length, 1);
    assert.equal(adapter.recoveryStatus(), undefined);
  });
}

test("temporary gateway errors cannot discard the login even with invalid_grant in JSON", async t => {
  const { handlers, store, run } = await fixture(t, { expires: now - 1 });
  handlers.token = () => reject(502, "invalid_grant");
  await assert.rejects(run(), { code: "SERVER" });
  assert.equal((await store.read(provider)).refresh, "rotate-me");
});

for (const [status, code, expected] of [[403, "forbidden", "AUTH"], [401, "chatpass_v2_scope_not_authorized", "AUTH"],
  [429, "subscription_sharing_usage_limit_exceeded", "ACCOUNT_QUOTA_EXCEEDED"], [429, "rate_limit", "RATE_LIMIT"]]) {
  test(code + " does not loop or rotate", async t => {
    const { handlers, calls, run } = await fixture(t);
    handlers.responses = () => reject(status, code);
    await assert.rejects(run(), { code: expected });
    assert.deepEqual(calls, ["models", "responses"]);
  });
}

for (const stop of ["cancel", "dispose", "switch"]) {
  test(stop + " interrupts a real backoff during model discovery", async t => {
    const { handlers, options, adapter, store, calls, run } = await fixture(t);
    delete options.wait;
    handlers.models = () => offline();
    const controller = new AbortController();
    const waiting = Promise.withResolvers();
    options.onRecovery = waiting.resolve;
    const stopped = assert.rejects(run(controller.signal), err => err.code === "ABORTED" || err.name === "AbortError");
    await waiting.promise;
    if (stop === "cancel") controller.abort();
    if (stop === "dispose") adapter.dispose();
    if (stop === "switch") await store.modify(provider, () => ({ ...account, clientId: "new", subject: "other" }));
    await stopped;
    assert.deepEqual(calls, ["models"]);
    assert.equal(adapter.recoveryStatus(), undefined);
  });
}

test("lost stream and ambiguous socket resets are not replayed inside the adapter", async t => {
  const { handlers, calls, run } = await fixture(t);
  handlers.responses = () => new Response('data: {"type":"response.created"}\n\n', { headers: { "Content-Type": "text/event-stream" } });
  await assert.rejects(run(), { code: "TRANSPORT" });
  handlers.responses = () => offline("ECONNRESET");
  await assert.rejects(run(), { code: "TRANSPORT" });
  assert.deepEqual(calls, ["models", "responses", "responses"]);
});

test("manual model listing never parks a settings request", async t => {
  const { handlers, adapter, waits } = await fixture(t);
  handlers.models = () => offline();
  await assert.rejects(adapter.listModels(provider), { code: "TRANSPORT" });
  assert.deepEqual(waits, []);
});

test("another process switching the account during login cannot receive the prompt", async t => {
  const { handlers, store, calls, options, run } = await fixture(t);
  handlers.responses = () => reject();
  options.wait = async () => {
    const external = new CodexCredentialStore(store.filename);
    await external.modify(provider, () => ({ ...account, clientId: "other", subject: "other" }));
  };
  await assert.rejects(run(), { code: "ABORTED" });
  assert.deepEqual(calls, ["models", "responses", "token", "responses"]);
});

test("model lookup resets recover but uncertain token rotation is not replayed", async t => {
  const { handlers, calls, store, waits, run } = await fixture(t);
  handlers.models = () => calls.length === 1 ? offline("ECONNRESET") : catalog();
  handlers.responses = () => reject();
  handlers.token = () => offline("ECONNRESET");
  await assert.rejects(run(), { code: "TRANSPORT" });
  assert.deepEqual(calls, ["models", "models", "responses", "token"]);
  assert.deepEqual(waits, [5000]);
  assert.equal((await store.read(provider)).refresh, "rotate-me");
});

test("provider refresh floor is respected and a paused login can be cancelled", async t => {
  const { handlers, calls, options, run } = await fixture(t, { earliestRefreshAt: now + 600000 });
  const controller = new AbortController();
  handlers.responses = () => reject();
  options.wait = async () => controller.abort();
  await assert.rejects(run(controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, ["models", "responses"]);
});

test("DSH runtime recovers a prepared call without exposing extra stream chunks", async t => {
  const { handlers, adapter, calls, waits } = await fixture(t);
  const llm = new LlmRuntime(new Context());
  const dispose = llm.registerAdapter([provider], adapter);
  t.after(() => dispose());
  handlers.models = () => calls.length === 1 ? offline("UND_ERR_CONNECT_TIMEOUT") : catalog();
  handlers.responses = () => calls.length === 3 ? offline() : stream();
  const prepared = await llm.prepareCall({ provider, model });
  const result = await Array.fromAsync(prepared.stream({ ...prepared.config, messages: [] }));
  assert.deepEqual(result.map(chunk => chunk.type), ["block-start", "text-delta", "block-end", "finish"]);
  assert.deepEqual(waits, [5000, 5000]);
});

test("stream reader rejection surfaces as TRANSPORT for DSH without a second POST", async t => {
  const { handlers, calls, run } = await fixture(t);
  handlers.responses = () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError("terminated")); },
  }), { headers: { "Content-Type": "text/event-stream" } });
  await assert.rejects(run(), { code: "TRANSPORT" });
  assert.deepEqual(calls, ["models", "responses"]);
});

test("expired login without a refresh token waits for reauthorization", async t => {
  const { handlers, options, store, calls, run } = await fixture(t, { refresh: undefined, expires: now - 1 });
  options.wait = async ms => {
    assert.equal(ms, 3000);
    await store.transaction(doc => {
      Object.assign(doc.registrations[0], account, { access: "renewed" });
      doc.generation++;
    });
  };
  handlers.responses = ({ headers }) => {
    assert.equal(headers.get("authorization"), "Bearer renewed");
    return stream();
  };
  await run();
  assert.deepEqual(calls, ["models", "responses"]);
});
