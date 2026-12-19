# @gufch3/dsh-multi-agent

[简体中文](./README.md) | English

**Across machines and engines, still authentic DeepSeek Harness.**

Run **Antigravity** (Gemini / Claude / GPT) and **OpenAI Codex** directly inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) across local and SSH hosts, with native DSH visuals and controls throughout.

## Highlights

### Any Host, Ready to Go
- **Local and SSH in one place**: Import `~/.ssh/config` or add SSH targets manually, then browse and mount local and remote workspaces from the same directory picker.
- **Isolated sign-in and live quotas**: Credentials stay isolated per host and engine. View real-time Antigravity and Codex remaining quotas and reset countdowns right inside each local or SSH host card.

### Multi-Engine Collaboration, Not Just Model Switching
- **Switch models mid-conversation**: Move freely between Antigravity, Codex, and DeepSeek in the same thread—visible history carries over while each engine keeps its own thread handle.
- **Event-driven cross-engine subagents**: Delegate background tasks across engines and hosts without polling loops; DSH wakes the parent automatically as each child finishes.
- **`/btw` side questions**: Run `/btw <question>` (or `/btw @codex <question>`) in the right sidebar without waking the main conversation. A side question takes the main conversation's permissions, so under full access it reads and writes directly; then insert back, send back, or promote to a standalone session.

### Authentic Native DSH Experience
- **Zero runtime dependencies, native UI**: Built with `dependencies: {}` and DSH `0.3+` UI primitives and theme tokens—Light/Dark themes, English/Simplified Chinese, and narrow viewports work seamlessly.
- **Complete native workflow**: Image and file attachments, collapsed changed-files cards with right-sidebar diff review, right-sidebar local and SSH file previews, learned context windows, native approval and question cards, and real read-only Codex `/plan` mode.
- **Quiet defaults**: Leaves your existing default preset and model untouched. Schedules/jobs (`dsh_schedule` / `dsh_job`), left-sidebar entry, and host self-restart are all opt-in.

## Screenshots

| Settings, SSH Hosts & Live Dual-Engine Quotas | Unified Local / SSH Workspace Picker |
| :---: | :---: |
| ![Settings, SSH Hosts & Live Dual-Engine Quotas](./assets/screenshot-settings.png) | ![Unified Local / SSH Workspace Picker](./assets/screenshot-directory.png) |

| Native Changed-Files Card & Right-Sidebar Diff Review | Event-Driven Cross-Engine Subagents & `/btw` Side Thread |
| :---: | :---: |
| ![Native Changed-Files Card & Right-Sidebar Diff Review](./assets/screenshot-diff-review.png) | ![Event-Driven Cross-Engine Subagents & /btw Side Thread](./assets/screenshot-subagent-btw.png) |

## Installation

Replace `<profile>` with the active DSH Web or Desktop profile (for example, `web`):

```sh
# Install from npm
dsh plugin --profile <profile> add @gufch3/dsh-multi-agent
```

```sh
# Or install the latest prebuilt GitHub Release tarball
dsh plugin --profile <profile> add https://github.com/gufch3/dsh-multi-agent/releases/latest/download/dsh-multi-agent.tgz
```

You can also search for `@gufch3/dsh-multi-agent` in `dshmarket` ([DSH Plugin Market](https://github.com/dsh-market/dsh-market)).

## Quick Start

1. Open **Settings → External Agents**, enable your installed engine(s), and choose default models and reasoning efforts (model lists refresh automatically from the CLI).
2. Under **Hosts**, open Local or add an SSH host, click **Test**, and sign in (Codex supports browser OAuth, device code, and API key). Live quota meters appear below each signed-in engine.
3. Click **Add workspace**, pick a local or SSH folder, and select an Antigravity or Codex model directly in **Standard** mode.

## Requirements

- Node.js `^24.22.3 || >=26.13.1` and DSH `>=0.3.0-rc.1 <0.4.0`.
- `agy` or `codex` CLI installed on the local or SSH host that runs the engine.
- OpenSSH client on the DSH host and POSIX `sh` + `base64` on SSH hosts (`python3` is also required on SSH hosts for remote subagents/automation and Antigravity quota lookups).

## Security, Troubleshooting & Uninstall

External CLIs run as the local DSH user or remote SSH user, with DSH permission presets mapped directly to underlying policies; unattended subagents fail closed on out-of-scope write approvals. See [SECURITY.md](./SECURITY.md) for isolation and security details.

| Symptom | What to check |
| --- | --- |
| SSH key prompts for a passphrase | Load the key in `ssh-agent` accessible to the DSH host process. |
| `agy` / `codex` not found | Confirm the CLI runs on that host; set the full CLI path on the host card if non-interactive SSH uses a different `PATH`. |
| Codex sign-in port 1455 in use | Free port 1455, paste the callback URL when prompted, or use device-code sign-in. |
| Quota lookup fails | Check the host card's proxy settings and click the refresh icon; SSH Antigravity quotas require `python3` on the remote host. |
| SSH port forwarding disabled | The main conversation falls back cleanly; remote subagent and automation tools that rely on the tunnel are unavailable. |

**Uninstall**: While active, cancel plugin-created schedules/jobs, sign out on host cards, and remove SSH mounts, then run `dsh plugin remove @gufch3/dsh-multi-agent` (or remove via the market). To clear remaining data, delete `dataDir` (default `~/.dsh/plugins-data/dsh-multi-agent/`) and `~/.dsh-agent-bridge/auth/clients/<id>/` on SSH hosts.

## Development

```sh
npm run build:client
npm run check:client
npm test
npm pack
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for architecture and PR checks, and [CHANGELOG.md](./CHANGELOG.md) for release history.
