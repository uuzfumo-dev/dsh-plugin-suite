import { setTimeout as sleep } from "node:timers/promises";
import { LlmError } from "@deepseek-ai/dsh-llm";
import { getCredential } from "./auth.js";
import { activeRegistration } from "./store.js";

// Only failures known to occur before dispatch may replay a POST indefinitely.
// In particular ECONNRESET, read timeouts and TLS errors do not prove this.
const CONNECT_ERRORS = new Set([
  "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "EHOSTDOWN",
  "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT",
]);

function connectionFailure(error, readOnly) {
  if (error instanceof AggregateError) return error.errors.length > 0 && error.errors.every(item => connectionFailure(item, readOnly));
  if (readOnly && ["ECONNRESET", "UND_ERR_SOCKET", "ETIMEDOUT"].includes(error?.code)) return true;
  if (error?.code === "ECONNRESET") return error.message?.includes("before secure TLS connection was established");
  if (error?.code) return CONNECT_ERRORS.has(error.code) || (error.code === "ETIMEDOUT" && error.syscall === "connect");
  return error?.cause ? connectionFailure(error.cause, readOnly) : false;
}

export function accountBinding(document) {
  const account = activeRegistration(document);
  return { clientId: document?.activeClientId, subject: account?.subject, generation: document?.generation ?? 0 };
}

function checkAccount(document, binding) {
  const current = accountBinding(document);
  if (current.clientId !== binding.clientId || current.subject !== binding.subject || current.generation !== binding.generation) {
    throw new LlmError("ChatGPT account changed during request recovery", "ABORTED");
  }
}

function refreshable(error) {
  return error.code === "AUTH" && error.failure?.status === 401
    && (!error.providerCode || ["invalid_token", "token_expired", "access_token_expired", "expired_token"].includes(error.providerCode));
}

// Poll the store so a CLI login in another process can resume a Web request.
// Only a single reauthorization of the original identity may cross generations.
async function waitForLogin(store, binding, options, previousAccess) {
  const { signal, wait = sleep } = options;
  options.onRecovery?.({ kind: "login" });
  for (;;) {
    signal.throwIfAborted();
    const document = await store.readDocument();
    const current = accountBinding(document);
    const account = activeRegistration(document);
    if (current.clientId === binding.clientId && current.subject === binding.subject &&
        current.generation === binding.generation + 1 && account?.access && account.access !== previousAccess &&
        account.scopes.includes("chatgpt.tokens.use.direct")) {
      binding.generation = current.generation;
      return;
    }
    checkAccount(document, binding);
    await wait(3000, undefined, { signal });
  }
}

// The caller consumes a successful stream *outside* this function. Never
// restart an SSE reader or a tool call. All sleeps are outside the auth lock.
export async function authorizedRequest(store, binding, options, send) {
  const { signal, wait = sleep, recover = false, onRecovery } = options;
  let attempt = 0, rejectedAccess, refreshed = false, waiting = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      checkAccount(await store.readDocument(), binding);
      let credential;
      try {
        credential = await getCredential(store, { ...options, clientId: binding.clientId, generation: binding.generation, rejectedAccess });
        rejectedAccess = undefined;
        checkAccount(await store.readDocument(), binding);
        signal?.throwIfAborted();
        return await send(credential);
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        // A catalog GET can still require a rotating OAuth POST first.
        const readOnly = Boolean(options.readOnly && credential);
        const disconnected = error.code === "TRANSPORT" && connectionFailure(error.cause, readOnly);
        if (recover && (disconnected || (readOnly && error.code === "TIMEOUT"))) {
          const delay = Math.min(5000 * 2 ** Math.min(attempt, 4), 60000);
          waiting = true;
          onRecovery?.({ kind: "network", attempt: ++attempt, delay });
          await wait(delay, undefined, { signal });
          continue;
        }
        if (credential && refreshable(error)) {
          if (!refreshed && credential.refresh && !(credential.earliestRefreshAt > (options.now?.() ?? Date.now()))) {
            rejectedAccess = credential.access;
            refreshed = true;
            continue;
          }
        } else if (error.loginGeneration === binding.generation || error.loginGeneration === binding.generation + 1) {
          // Only a definitive token-endpoint denial increments the generation.
          binding.generation = error.loginGeneration;
        } else {
          throw error;
        }
        if (!recover || !binding.subject) throw error;
        waiting = true;
        await waitForLogin(store, binding, options, credential?.access);
        rejectedAccess = undefined;
        refreshed = false;
        attempt = 0;
      }
    }
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    throw error;
  } finally {
    if (waiting) onRecovery?.(undefined);
  }
}
