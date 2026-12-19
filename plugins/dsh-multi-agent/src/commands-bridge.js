import crypto from 'node:crypto';
import { parseBtwCommandInput } from './subagent-bridge.js';

const COMMAND_NAME_RE = /^[a-z][a-z0-9_-]*$/u;

// DSH built-in commands that should remain handled by DSH itself
const RESERVED_DSH_COMMANDS = new Set([
  'permission',
  'export',
  'feedback',
]);

// Curated default Antigravity slash commands available immediately even before the first ACP turn
export const DEFAULT_ANTIGRAVITY_SLASH_COMMANDS = [
  {
    name: 'plan',
    description: 'Plan an implementation before editing (use `/plan off` to exit)',
    hint: '[task or off]',
    onlyIfMissing: true,
  },
  {
    name: 'goal',
    description: 'Keep iterating autonomously until the goal is fully achieved (Antigravity /goal)',
    hint: '<goal>',
  },
  {
    name: 'grill-me',
    description: 'Align on design decisions through an interactive interview',
    hint: '[topic]',
  },
  {
    name: 'learn',
    description: 'Distill recent lessons into reusable skills or rules',
    hint: '[topic]',
  },
  {
    name: 'boost',
    description: 'Deep thinking, multi-perspective planning, and strict verification',
    hint: '<task>',
  },
  {
    name: 'schedule',
    description: 'Create a recurring schedule or one-shot timer',
    hint: '<schedule>',
  },
  {
    name: 'browser',
    description: 'Delegate web browsing and interactive page tasks to the browser subagent',
    hint: '<web task>',
  },
  {
    name: 'teamwork',
    description: 'Coordinate multiple agents on a large project',
    hint: '<project goal>',
  },
  {
    name: 'swarm',
    description: 'Launch a multi-agent swarm collaborating on a shared message board',
    hint: '<goal>',
  },
  {
    name: 'run-workflow',
    description: 'Write and execute a workflow script orchestrating parallel subagents',
    hint: '<workflow task>',
  },
];

function createUserMessageObject(text, attachments = []) {
  const content = [];
  if (Array.isArray(attachments) && attachments.length > 0) {
    content.push(...attachments);
  }
  if (text) {
    content.push({ type: 'text', text });
  }
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze(content),
    source: Object.freeze({ kind: 'user' }),
  });
}

function normalizeAdvertisedCommands(list = []) {
  const byName = new Map();
  for (const c of DEFAULT_ANTIGRAVITY_SLASH_COMMANDS) {
    byName.set(c.name, { ...c });
  }
  for (const raw of list || []) {
    const name = typeof raw?.name === 'string' ? raw.name.trim().toLowerCase() : '';
    if (!name || !COMMAND_NAME_RE.test(name)) continue;
    if (name === 'compact' || name === 'btw' || RESERVED_DSH_COMMANDS.has(name)) continue;
    const desc = typeof raw?.description === 'string' && raw.description.trim()
      ? raw.description.trim()
      : `Run Antigravity /${name} command`;
    const existing = byName.get(name);
    if (!existing) {
      byName.set(name, {
        name,
        description: desc.length > 140 ? `${desc.slice(0, 139)}…` : desc,
        hint: '[optional instructions]',
      });
    }
  }
  return [...byName.values()];
}

/**
 * Manages per-agent scoped slash commands dynamically by active model provider.
 *
 * Uses DSH's `agent.ctx` scoped command layer (child of the preset layer) so:
 *  - When the active model is Antigravity, external `/compact` (shadowing native)
 *    plus Antigravity ACP commands (`/boost`, `/swarm`, `/grill-me`, etc.) are bound;
 *  - When the active model is Codex, external `/compact` (shadowing native) and a
 *    `onlyIfMissing` `/plan` fallback are bound without Antigravity command clutter;
 *  - When switched back to a native DSH model (e.g. DeepSeek), all external commands
 *    are disposed immediately so native `/compact`, `/goal`, and `/plan` take over;
 *  - `/btw` and `/btw-back` are bound only when cross-engine subagents are enabled
 *    and the session is not itself a `[BTW]` child.
 */
export class CommandsBridge {
  constructor({ ctx, store, driver = null, drivers = null, onOpenSubagent = null, subagentBridge = null, logger = console }) {
    this.ctx = ctx;
    this.store = store;
    this.onOpenSubagent = typeof onOpenSubagent === 'function' ? onOpenSubagent : null;
    this.subagentBridge = subagentBridge;
    this.logger = logger;

    this.driversByProvider = new Map();
    const list = Array.isArray(drivers) ? drivers : (driver ? [driver] : []);
    for (const d of list) {
      if (d?.providerId) this.driversByProvider.set(d.providerId, d);
    }
    this.driver = driver || this.driversByProvider.get('antigravity') || list[0] || null;

    this.boundAgents = new Map(); // agent -> { dispose, signature }
    this.dynamicCommands = normalizeAdvertisedCommands([]);
  }

  _anyDriverEnabled() {
    for (const d of this.driversByProvider.values()) {
      if (d?.isEnabled?.()) return true;
    }
    return Boolean(this.driver?.isEnabled?.());
  }

  _resolveAgentProvider(agent) {
    const modelProvider = String(agent?.model?.current?.()?.provider || '').trim();
    if (modelProvider) return modelProvider;
    const sid = String(agent?.id || agent?.session?.id || '').trim();
    const linkEngine = sid ? String(this.store?.getLink?.(sid)?.engine || '').trim() : '';
    return linkEngine;
  }

  _resolveDriverForCompact(agent) {
    const pick = (id) => {
      if (!id) return null;
      const d = this.driversByProvider.get(id);
      return d && d.isEnabled?.() && typeof d.runCompact === 'function' ? d : null;
    };
    const curProvider = agent?.model?.current?.()?.provider;
    const fromModel = pick(curProvider);
    if (fromModel) return fromModel;

    const sid = agent?.id || agent?.session?.id;
    const linkEngine = sid ? this.store?.getLink?.(sid)?.engine : null;
    const fromLink = pick(linkEngine);
    if (fromLink) return fromLink;

    for (const d of this.driversByProvider.values()) {
      if (d?.isEnabled?.() && typeof d.runCompact === 'function') return d;
    }
    return this.driver;
  }

  _buildCommandSpecs({
    includeBtw = true,
    includeCompact = false,
    includeAntigravityCommands = false,
    includeCodexPlanFallback = false,
  } = {}) {
    const specs = [];
    if (includeBtw) {
      specs.push(
        {
          definitionId: 'dsh-agent-bridge:btw',
          name: 'btw',
          description: 'Open a [BTW] side conversation in the right sidebar inheriting this conversation’s permissions (supports @codex, @deepseek, @gemini, and @host)',
          input: { hint: '[@codex/@deepseek/@gemini] [@host] <question>' },
          onlyIfMissing: true,
          handler: async ({ agent, rawInput }) => {
            const raw = String(rawInput || '').trim();
            const sid = String(agent?.id || agent?.session?.id || '');
            if (!raw) {
              return {
                kind: 'error',
                text: 'Usage: /btw [@codex | @deepseek | @gemini] [@host] <question> (opens a [BTW] side conversation in the right sidebar without modifying main history; inherits this conversation’s permissions).',
              };
            }

            if (!this.subagentBridge?.canSpawnNativeBtw?.() || !sid) {
              return {
                kind: 'error',
                text: 'Native DSH subagent sessions are unavailable in this environment; cannot create a [BTW] side conversation.',
              };
            }

            const parsed = parseBtwCommandInput(raw, {
              hosts: this.store?.getHosts?.() || [],
              mounts: this.store?.getMounts?.() || [],
            });
            if (!parsed.question) {
              return { kind: 'error', text: 'Usage: /btw [@codex | @deepseek | @gemini] [@host] <question>' };
            }
            try {
              const res = await this.subagentBridge.spawnBtwNode(sid, {
                question: parsed.question,
                target: parsed.target,
                explicitTarget: parsed.explicitTarget,
                host: parsed.host || '',
                workspace: parsed.workspace || '',
              });
              try {
                this.onOpenSubagent?.({
                  sessionId: sid,
                  parentSessionId: sid,
                  childId: res.childId,
                  label: res.label,
                  target: res.target,
                  mode: res.mode || 'continuable',
                });
              } catch {}
              const engineName = res.target === 'codex'
                ? 'Codex'
                : res.target === 'antigravity'
                  ? 'Antigravity'
                  : 'DeepSeek';
              const hostNote = res.isCrossHost && res.hostLabel ? ` @ ${res.hostLabel}` : '';
              return {
                kind: 'success',
                text: `Opened side conversation "${res.label}" (${engineName}${hostNote} · ${res.model}) in the right sidebar.`,
              };
            } catch (err) {
              return { kind: 'error', text: err?.message || String(err) };
            }
          },
        },
        {
          definitionId: 'dsh-agent-bridge:btw-back',
          name: 'btw-back',
          description: 'Send the latest [BTW] side conversation answer back to the main conversation',
          input: { hint: '[optional follow-up note for main thread]' },
          onlyIfMissing: true,
          handler: async ({ agent, rawInput }) => {
            const sid = String(agent?.id || agent?.session?.id || '');
            if (!this.subagentBridge || !sid) {
              return { kind: 'error', text: 'Native [BTW] side conversations are unavailable in this environment.' };
            }
            const latest = this.subagentBridge.getLatestBtwNodeForParent(sid);
            if (!latest?.childId) {
              return { kind: 'error', text: 'No [BTW] side conversation exists in this thread yet. Start one with `/btw <question>`.' };
            }
            try {
              const res = await this.subagentBridge.sendBtwNodeToParent({
                childId: latest.childId,
                parentSessionId: sid,
                note: String(rawInput || '').trim(),
              });
              return {
                kind: 'success',
                text: `Sent summary from "${res.label}" back to the current conversation.`,
              };
            } catch (err) {
              return { kind: 'error', text: err?.message || String(err) };
            }
          },
        },
      );
    }

    if (includeCompact) {
      // DSH ships its own `/compact` (command-compact); only register ours when that row is not mounted.
      specs.push({
        definitionId: 'dsh-agent-bridge:compact',
        name: 'compact',
        description: 'Compact the current external agent (Antigravity / Codex) conversation context',
        input: { hint: '[optional focus to preserve]' },
        onlyIfMissing: true,
        handler: async ({ agent, rawInput, signal }) => {
          try {
            const targetDriver = this._resolveDriverForCompact(agent);
            if (!targetDriver || typeof targetDriver.runCompact !== 'function') {
              return { kind: 'error', text: 'No enabled external agent engine supports /compact.' };
            }
            const res = await targetDriver.runCompact({
              agent,
              instructions: String(rawInput || '').trim(),
              signal,
            });
            return { kind: 'success', text: res.text };
          } catch (err) {
            return { kind: 'error', text: err?.message || String(err) };
          }
        },
      });
    }

    const extraCommands = includeAntigravityCommands
      ? this.dynamicCommands
      : (includeCodexPlanFallback
          ? this.dynamicCommands.filter((c) => c.name === 'plan')
          : []);

    for (const cmd of extraCommands) {
      specs.push({
        definitionId: `dsh-agent-bridge:acp:${cmd.name}`,
        name: cmd.name,
        description: cmd.description,
        input: { hint: cmd.hint || '[optional instructions]', attachments: true },
        onlyIfMissing: Boolean(cmd.onlyIfMissing),
        handler: ({ agent, rawInput, attachments }) => {
          const arg = String(rawInput || '').trim();
          const curProvider = agent?.model?.current?.()?.provider || this.store?.getLink?.(agent?.id || agent?.session?.id)?.engine || '';

          // Handle `/plan` cleanly across Antigravity & Codex without deadlocking or waking the LLM on `/plan off`
          if (cmd.name === 'plan') {
            const cxDriver = this.driversByProvider.get('codex');
            const applyPlanState = async (active) => {
              const planSvc = (typeof agent?.ctx?.get === 'function' ? agent.ctx.get('planMode') : agent?.ctx?.planMode)
                || (typeof this.ctx?.get === 'function' ? this.ctx.get('planMode') : this.ctx?.planMode);
              try {
                if (typeof planSvc?.set === 'function') { await planSvc.set(agent, active); return true; }
                const fn = active ? planSvc?.enable : (planSvc?.disable || planSvc?.exit);
                if (typeof fn === 'function') { await fn.call(planSvc, agent); return true; }
              } catch {}
              try { agent?.session?.append?.('plan/mode', { active }); } catch {}
              return false;
            };
            if (/^(off|exit|cancel|stop|disable)$/i.test(arg)) {
              return (async () => {
                await applyPlanState(false);
                cxDriver?.setLocalPlanMode?.(agent, false);
                const agDriver = this.driversByProvider.get('antigravity') || this.driver;
                if (curProvider === 'antigravity' && typeof agDriver?.exitPlanMode === 'function') {
                  try { await agDriver.exitPlanMode(agent); } catch {}
                }
                return { kind: 'success', text: 'Exited plan mode.' };
              })();
            }
            if (curProvider === 'codex') {
              const hasPayload = Boolean(arg) || (Array.isArray(attachments) && attachments.length > 0);
              if (hasPayload && typeof agent?.steer !== 'function') {
                return { kind: 'error', text: 'This session does not support sending /plan.' };
              }
              return (async () => {
                if (!(await applyPlanState(true))) cxDriver?.setLocalPlanMode?.(agent, true);
                if (!hasPayload) return { kind: 'success', text: 'Plan mode on. Use /plan off to leave.' };
                const planPrompt = arg
                  ? `[Plan mode] Draft a clear, concrete step-by-step plan before making edits:\n\n${arg}`
                  : '[Plan mode] Draft a clear, concrete step-by-step plan before making any edits.';
                agent.steer(createUserMessageObject(planPrompt, attachments));
                return { kind: 'success', text: arg ? `Plan mode on. Sent planning request: ${arg}` : 'Plan mode on. Sent planning request.' };
              })();
            }
          }

          const line = arg ? `/${cmd.name} ${arg}` : `/${cmd.name}`;
          if (typeof agent?.steer !== 'function') {
            return { kind: 'error', text: `This session does not support sending /${cmd.name}.` };
          }
          agent.steer(createUserMessageObject(line, attachments));
          return { kind: 'success', text: `Sent ${line}` };
        },
      });
    }

    return specs;
  }

  updateAdvertisedCommands(availableCommands) {
    if (!Array.isArray(availableCommands) || availableCommands.length === 0) return;
    const next = normalizeAdvertisedCommands(availableCommands);
    const prevSig = this.dynamicCommands.map((c) => c.name).sort().join(',');
    const nextSig = next.map((c) => c.name).sort().join(',');
    if (prevSig === nextSig) return;
    this.dynamicCommands = next;
    // Re-sync already bound Antigravity sessions so newly discovered skills/commands appear in `/` popup
    for (const [agent, entry] of [...this.boundAgents.entries()]) {
      if (entry?.mode === 'antigravity') {
        this.syncAgent(agent, { force: true });
      }
    }
  }

  _registerOnAgent(agent, specOptions = {}) {
    const agentCtx = agent?.ctx;
    if (!agentCtx) return null;

    const specs = this._buildCommandSpecs(specOptions);
    if (specs.length === 0) return null;
    const disposers = [];

    const registerAll = (cmdService, target) => {
      for (const spec of specs) {
        if (spec.onlyIfMissing && typeof cmdService.find === 'function' && cmdService.find(agent, spec.name)) {
          continue;
        }
        try {
          const { onlyIfMissing: _unused, ...cleanSpec } = spec;
          const d = cmdService.register(cleanSpec);
          if (typeof d === 'function') target.push(d);
        } catch (err) {
          this.logger?.warn?.(`[dsh-agent-bridge] failed to register scoped command /${spec.name}: ${err?.message || err}`);
        }
      }
    };

    if (typeof agentCtx.inject === 'function') {
      const injectDispose = agentCtx.inject(['commands'], (cmdCtx) => {
        const localDisposers = [];
        registerAll(cmdCtx.commands, localDisposers);
        cmdCtx.effect(() => () => {
          for (const d of localDisposers.reverse()) {
            try { d(); } catch {}
          }
        }, 'dsh-agent-bridge: scoped slash commands');
      });
      if (typeof injectDispose === 'function') {
        disposers.push(injectDispose);
      } else if (injectDispose && typeof injectDispose.dispose === 'function') {
        disposers.push(() => injectDispose.dispose());
      }
    } else if (agentCtx.commands && typeof agentCtx.commands.register === 'function') {
      registerAll(agentCtx.commands, disposers);
    }

    return () => {
      for (const d of disposers.reverse()) {
        try { d(); } catch {}
      }
    };
  }

  syncAgent(agent, optionsOrLegacyPreset = undefined, maybeOptions = undefined) {
    if (!agent) return;
    const opts = (optionsOrLegacyPreset && typeof optionsOrLegacyPreset === 'object')
      ? optionsOrLegacyPreset
      : (maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {});
    const force = Boolean(opts.force);

    const sid = String(agent.id || agent.session?.id || '');
    const anyEnabled = this._anyDriverEnabled();
    const isBtwChild = Boolean(sid && this.subagentBridge?.isBtwChild?.(sid));
    const provider = this._resolveAgentProvider(agent);
    const activeDriver = provider ? this.driversByProvider.get(provider) : null;
    const isActiveExternal = Boolean(activeDriver && activeDriver.isEnabled?.());
    const includeBtw = Boolean(anyEnabled && !isBtwChild && this.subagentBridge?.canSpawnNativeBtw?.());
    const includeCompact = isActiveExternal;
    const includeAntigravityCommands = isActiveExternal && provider === 'antigravity';
    const includeCodexPlanFallback = isActiveExternal && provider === 'codex';

    const mode = includeAntigravityCommands
      ? 'antigravity'
      : includeCodexPlanFallback
        ? 'codex'
        : includeCompact
          ? 'external'
          : includeBtw
            ? 'btw-only'
            : 'none';

    const existing = this.boundAgents.get(agent);
    const sig = mode === 'antigravity'
      ? `antigravity:btw=${includeBtw ? 1 : 0}:${this.dynamicCommands.map((c) => c.name).sort().join(',')}`
      : `${mode}:btw=${includeBtw ? 1 : 0}`;

    if (mode === 'none') {
      if (existing) {
        try { existing.dispose(); } catch {}
        this.boundAgents.delete(agent);
      }
      return;
    }

    if (existing && !force && existing.signature === sig) {
      return;
    }
    if (existing) {
      try { existing.dispose(); } catch {}
      this.boundAgents.delete(agent);
    }

    const dispose = this._registerOnAgent(agent, {
      includeBtw,
      includeCompact,
      includeAntigravityCommands,
      includeCodexPlanFallback,
    });
    if (dispose) {
      this.boundAgents.set(agent, { dispose, signature: sig, mode });
    }
  }

  unbindAgent(agent) {
    const existing = this.boundAgents.get(agent);
    if (existing) {
      try { existing.dispose(); } catch {}
      this.boundAgents.delete(agent);
    }
  }

  dispose() {
    for (const [, entry] of this.boundAgents) {
      try { entry.dispose(); } catch {}
    }
    this.boundAgents.clear();
  }
}
