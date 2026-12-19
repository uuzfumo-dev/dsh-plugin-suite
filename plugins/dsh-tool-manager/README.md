# `dsh-tool-manager` — Plugin Tool Manager for DeepSeek Harness

A pure external DeepSeek Harness (`^0.3.0-rc.2`) plugin (Host + Web Client) that manages low-frequency plugins' Agent tools on demand without disabling the plugins themselves.

## Key Features

- **Manage without disabling**: Selected plugins stay enabled (right-sidebar panels, Settings UI, OAuth flows, click-to-quote chips, background tasks all remain online), while their Agent tools and tool guidance are hidden from model context by default via `agent.ctx.tools.restrict()`.
- **Zero proxy execution**: No proxy call tool exists. Once activated in a session, tools are exposed directly as real `ToolDefinition`s and executed through DSH host `ctx.tools.execute()`, preserving approvals, permission presets, guards, audits, execution hosts, cancellation, and UI presentation 100%.
- **`@` mention pre-step direct activation**: Selecting a managed plugin from the `@` completion menu inserts a structured plugin chip (`[dsh-plugin:<pluginId> | <displayName>]`, clipboard `@<displayName>`). Host synchronously unlocks all tools of that plugin during `agent/inbox/claimed` before `ToolStep.capture()` runs, so Step 1 can invoke them immediately. Plain-text `@word` and email addresses never trigger accidental activation.
- **Optional collaborative custom-reference sync (`ctx.toolManager`)**: Plugins can optionally inject `toolManager` and call `registerContribution({ displayName, aliases, description, toolNames, matchMessage })` with zero hard dependency.
- **2 permanent meta-tools**: `tool_manager_search` (concurrency-safe read-only search without dumping full parameter schemas) and `tool_manager_enable` (group activation at owning-plugin granularity), plus a minimal per-session system prompt section that emits empty text (0 tokens) when no unactivated managed plugins remain.
- **Session isolation, resume persistence & Subagent policy**: Activations persist per session in `$DSH_HOME/plugins-data/dsh-tool-manager/` (zero intrusion into DSH session logs). Subagent inheritance is off by default and toggleable in Settings.

## Collaborative extension point (protocol V1)

The service is optional. Types are available via `import type { ToolManagerService } from 'dsh-tool-manager/protocol'` if desired. Do not import the Host implementation.

```ts
ctx.inject(['toolManager'], (scope: any) => {
  const manager = scope.toolManager
  if (manager?.protocolVersion !== 1 || !manager.capabilities.includes('syncTextMatcher')) return
  const result = manager.tryRegisterContribution({
    protocolVersion: 1,
    displayName: 'Gmail',
    aliases: ['gmail', '邮箱'],
    matchMessage: ({ text }: { text: string }) => findNextGmailRef(text) !== undefined,
  })
  if (!result.ok) console.warn('Tool contribution declined:', result.code)
})
```

- `protocolVersion` is independent of the plugin and DSH versions. V1 capabilities: `metadata`, `toolHints`, `syncTextMatcher`, `registrationResult`. Unknown optional fields are ignored. Unsupported versions are rejected, never silently downgraded.
- `tryRegisterContribution` returns `{ ok: true, entryId, dispose }` or `{ ok: false, code }` (see [types](./protocol.d.ts)). The legacy `registerContribution` returns a disposer or, on rejection, warns and returns a no-op. Unversioned inputs remain accepted, including Gmail's existing text matcher. **Migration:** neither API supplies `agent` or `message` anymore. V1 must omit `pluginId`; a legacy ID must equal the actual caller's loader entry ID. An unidentifiable caller cannot register.
- The callback receives only a frozen `{ text }` (the full user text). Return a synchronous boolean. Use trusted, pure parsers only. Thrown errors, invalid results (including Promises) and interrupted JS count as failures; three consecutive failures disable just that matcher until re-registration. Synchronous JS gets up to 3 ms per call, within a 5 ms best-effort matching budget per message. Unvisited matchers are skipped when the budget expires. Explicit entry-ID chips and manual activation remain available. Node VM timeouts are **not** a security sandbox or a deadline for native I/O, asynchronous work, or the whole agent step.
- Entry IDs isolate registrations and chips. Ambiguous discovery names cannot choose an instance. **Ownership is incremental**: an observed DSH registration or inclusion overrides conflicting `toolNames` and automatic cache hints for other entries. A dynamic inclusion is sampled again on catalog reads and restrictions are reconciled at message claim. Only actual observations enter new observer/probe cache records. A name with no current evidence remains an unverified hint, including after disposal; user-configured manual mappings are separate. No prefix rules, external ownership lists or inferred identities. Tool visibility is not execution authorization.

## Scope Boundary

`agent.ctx.tools.restrict()` covers all inherited tools registered via `ctx.tools.register()` / `ctx.tools.include()` under both Native and PTC roots. Tools registered directly on an individual `agent.ctx` own layer are outside DSH's `restrict()` scope.

## Build & Test

```bash
npm install
npm run check
```
