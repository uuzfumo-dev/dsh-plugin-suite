# Protocol Transcript Fixtures

Sanitized NDJSON (`.jsonl`) wire-frame recordings used by `test/suites/protocol-transcripts.mjs` to catch protocol drift across external CLI versions without spawning real agent binaries.

## Format

- One JSON-RPC 2.0 frame per line (`.jsonl`), UTF-8, LF line endings.
- Prefer minimal, focused transcripts covering one turn or one regression shape (e.g., reasoning delta, tool call + exit code, text delta, token usage / context window update).
- Naming convention: `<engine>-<scenario>.jsonl` (for example `acp-minimal-turn.jsonl`, `codex-minimal-turn.jsonl`, and future `dsh-sdk-*.jsonl`).

## Sanitization Rules (Mandatory)

Every fixture committed here is checked by the repository privacy test (`checkRepositoryPrivacy`) and `audit_plugin.py`:

1. Replace local/remote home paths with `/home/dev/demo-project` (never real usernames or Windows `C:\Users\<real>` paths).
2. Replace emails with `*@example.com` and hostnames/URLs with `example.com` or `127.0.0.1` (never `.ts.net` private domains or real SSH aliases).
3. Strip all tokens, cookies, OAuth codes, API keys, `v1.` / `v1h.` HMAC signatures, and real account IDs.
4. Keep session/thread/turn/call IDs deterministic and synthetic (`acp-sess-demo`, `thr-demo-1`, `turn-demo-1`).
