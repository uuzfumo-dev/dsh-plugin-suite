import { createCodexAdapter } from "./adapter.js";
import { CodexCredentialStore, OPENAI_CODEX_PROVIDER, authPath } from "./store.js";
import { registerWebAuth } from "./web-auth.js";
import { registerQuotaUi } from "./quota-ui.js";
export { login, logout, status } from "./auth.js";

export const name = "llm-codex-oauth";
export const inject = ["llm"];

export { OPENAI_CODEX_PROVIDER, CodexCredentialStore, authPath, createCodexAdapter };

export function apply(ctx) {
  const credentials = new CodexCredentialStore();
  const adapter = createCodexAdapter(credentials, () => ctx.get?.("attachments"), {
    onRecovery: (state) => ctx.logger?.warn?.(state.kind === "login"
      ? "Codex request paused. Sign in again to the same account to resume."
      : `Codex connection unavailable. Retry ${state.attempt} in ${state.delay / 1000}s.`),
    mapHostPath: (path) => ctx.get?.("fs")?.processPathFromHostPath(path),
    onModelsChanged: () => ctx.emit?.("llm/adapters-updated"),
  });
  ctx.llm.registerAdapter(
    [OPENAI_CODEX_PROVIDER],
    adapter,
  );
  ctx.effect?.(() => () => adapter.dispose());
  registerWebAuth(ctx, credentials, { adapter });
  registerQuotaUi(ctx, adapter);
}
