import crypto from 'node:crypto';
import { PLUGIN_VERSION } from './version.js';
import path from 'node:path';
import {
  BridgeStore,
  redactHostEnv,
  expandHome,
  normalizeHiddenModels,
  resolveDataDir,
  validateLocalCacheRoot,
} from './store.js';
import { HostRunner } from './host-runner.js';
import { AuthManager, migrateLocalAuthDirectory } from './auth-manager.js';
import { MountManager } from './mount-manager.js';
import { listSshConfigHosts } from './ssh-config.js';
import { CommandsBridge } from './commands-bridge.js';
import { SubagentBridge } from './subagent-bridge.js';
import { AntigravityDriver, ANTIGRAVITY_PROVIDER_ID } from './drivers/antigravity.js';
import { CodexDriver, CODEX_PROVIDER_ID } from './drivers/codex.js';
import { QuotaManager } from './quota-manager.js';
import { primeAppendPluginRecord } from './tool-trajectory.js';
import {
  detectHostRestartCapability,
  isRestartScheduled,
  isSameOriginOrTrustedProxy,
  scheduleHostRestart,
  validateRestartRequest,
} from './host-restart.js';

export const name = 'dsh-multi-agent';
export const inject = ['llm', 'agents', 'agentPresets'];

const API_PREFIX = '/api/agent-bridge';

function jsonResponse(payload, status = 200, extraHeaders = null) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(extraHeaders || {}),
    },
  });
}

const MAX_JSON_BODY_BYTES = 256 * 1024;

async function readJsonBody(request, maxBytes = MAX_JSON_BODY_BYTES) {
  const contentLength = Number(request?.headers?.get?.('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw Object.assign(new Error('Request body exceeds 256 KiB limit'), { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  }
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw Object.assign(new Error('Request body exceeds 256 KiB limit'), { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  }
  if (!text || !text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw Object.assign(new Error('请求体不是合法的 JSON'), { status: 400, code: 'INVALID_JSON' });
  }
}

function filePreviewError(key, status) {
  return jsonResponse({ ok: false, errorKey: 'preview.error.' + key }, status);
}

class MultiDriverLlmAdapter {
  constructor(drivers) {
    this.driversByProvider = new Map();
    for (const d of drivers) {
      this.driversByProvider.set(d.providerId, d);
    }
  }

  getDriver(provider) {
    return this.driversByProvider.get(provider) || null;
  }

  providerInfo(provider) {
    const driver = this.getDriver(provider);
    return driver ? driver.providerInfo(provider) : { id: provider, name: provider };
  }

  providerRetryPolicy() {
    return undefined;
  }

  imageRequestPricing() {
    return undefined;
  }

  imageRequestTarget(_provider, _model, image) {
    return {
      width: Math.max(1, Math.min(Number(image?.width || 2048), 2048)),
      height: Math.max(1, Math.min(Number(image?.height || 2048), 2048)),
      maxBytes: Math.max(1, Math.min(Number(image?.bytes || 4 * 1024 * 1024), 4 * 1024 * 1024)),
    };
  }

  resolveImageSpec(_provider, _model, image) {
    return image;
  }

  async listModels(provider) {
    const driver = this.getDriver(provider);
    return driver ? driver.listModels(provider) : [];
  }

  async resolveModel(provider, model, signal) {
    const driver = this.getDriver(provider);
    if (!driver) {
      return { provider, id: model, name: model, inputModalities: ['text'] };
    }
    return driver.resolveModel(model, signal);
  }

  async prepareCall(provider, model, signal) {
    const driver = this.getDriver(provider);
    const resolved = await this.resolveModel(provider, model, signal);
    return {
      model: resolved,
      stream: (options) => {
        if (!driver) {
          return (async function* () {
            yield {
              type: 'finish',
              reason: {
                kind: 'error',
                failure: { code: 'INVALID_REQUEST', message: `未注册的外部 Agent 驱动：${provider}` },
              },
            };
          })();
        }
        return driver.stream(options);
      },
    };
  }
}

export function createApply({
  detectRestartCapability = detectHostRestartCapability,
  scheduleRestart = scheduleHostRestart,
} = {}) {
  return (ctx, config) => mountPlugin(ctx, config, { detectRestartCapability, scheduleRestart });
}

export const apply = createApply();

function mountPlugin(ctx, config = {}, { detectRestartCapability, scheduleRestart }) {
  const logger = ctx.logger ?? console;
  const bootId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  primeAppendPluginRecord(ctx, logger);
  const dataDir = resolveDataDir(config);
  const store = new BridgeStore({
    dataDir,
    presetId: config?.presetId,
    logger,
  });
  const hostRunner = new HostRunner({ logger });
  const authManager = new AuthManager({ store, hostRunner, logger });
  const mountManager = new MountManager({
    store,
    hostRunner,
    workspaceRegistry: ctx.get?.('workspaceRegistry') ?? null,
    logger,
  });

  // Bind workspaceRegistry reactively whenever it is mounted
  ctx.inject(['workspaceRegistry'], (wsCtx) => {
    mountManager.setWorkspaceRegistry(wsCtx.workspaceRegistry);
    wsCtx.effect(() => () => {
      mountManager.setWorkspaceRegistry(null);
    }, 'dsh-agent-bridge: workspaceRegistry binding');
  });

  const antigravity = new AntigravityDriver({
    ctx,
    store,
    hostRunner,
    authManager,
    mountManager,
    logger,
  });
  const codex = new CodexDriver({
    ctx,
    store,
    hostRunner,
    authManager,
    mountManager,
    logger,
  });
  const subagentBridge = new SubagentBridge({
    ctx,
    store,
    authManager,
    mountManager,
    antigravity,
    codex,
    onPluginToolsChanged: async () => {
      const results = await Promise.allSettled(
        activeDrivers.map((d) => d.disposeAll({ deferIfBusy: true }))
      );
      for (const r of results) {
        if (r.status === 'rejected') {
          logger?.warn?.('[dsh-agent-bridge] pluginTools sync dispose warning:', r.reason);
        }
      }
    },
    logger,
  });
  antigravity.subagentBridge = subagentBridge;
  codex.subagentBridge = subagentBridge;
  const quotaManager = new QuotaManager({
    store,
    hostRunner,
    authManager,
    antigravity,
    codex,
    logger,
  });
  codex.onRateLimitsUpdate = (hostId, params) => {
    quotaManager.ingestCodexNotification(hostId, params);
  };
  antigravity.onRateLimited = (hostId) => {
    quotaManager.clearHost(hostId, 'antigravity');
  };
  const uiEventListeners = new Set();
  const closeEventStreams = new Set();
  let serviceDisposal;
  const emitUiEvent = (ev) => {
    for (const fn of uiEventListeners) {
      try { fn(ev); } catch {}
    }
  };
  const emitOpenSubagent = ({ sessionId, parentSessionId, childId, label = '', target = '', mode = 'continuable' } = {}) => {
    const sid = String(sessionId || parentSessionId || '').trim();
    const cid = String(childId || '').trim();
    if (!sid || !cid) return;
    emitUiEvent({
      type: 'open-subagent',
      sessionId: sid,
      parentSessionId: String(parentSessionId || sid),
      childId: cid,
      label: String(label || ''),
      target: String(target || ''),
      mode: String(mode || 'continuable'),
      at: new Date().toISOString(),
    });
  };
  const activeDrivers = [antigravity, codex];
  const driversByEngine = new Map([
    [ANTIGRAVITY_PROVIDER_ID, antigravity],
    [CODEX_PROVIDER_ID, codex],
  ]);
  const commandsBridge = new CommandsBridge({
    ctx,
    store,
    drivers: activeDrivers,
    onOpenSubagent: emitOpenSubagent,
    subagentBridge,
    logger,
  });
  antigravity.onAvailableCommands = (cmds) => {
    commandsBridge.updateAdvertisedCommands(cmds);
  };

  const externalProviders = new Set(activeDrivers.map((d) => d.providerId));
  const adapter = new MultiDriverLlmAdapter(activeDrivers);

  const disposeHostForEngine = async (hostId, engine = null, options = {}) => {
    if (engine && driversByEngine.has(engine)) {
      const res = await driversByEngine.get(engine).disposeHost(hostId, options);
      return { deferred: Boolean(res?.deferred) };
    }
    const results = await Promise.allSettled(activeDrivers.map((d) => d.disposeHost(hostId, options)));
    const deferred = results.some((r) => r.status === 'fulfilled' && Boolean(r.value?.deferred));
    return { deferred };
  };

  const unregisterAdapter = ctx.llm.registerAdapter([...externalProviders], adapter);
  const settleCleanup = async (tasks) => {
    const results = await Promise.allSettled(tasks.map((task) => Promise.resolve().then(task)));
    for (const result of results) {
      if (result.status === 'rejected') logger?.warn?.('[dsh-agent-bridge] cleanup failed:', result.reason);
    }
  };
  const disposeServices = () => {
    serviceDisposal ??= settleCleanup([
      ...closeEventStreams,
      () => quotaManager.dispose(),
      () => commandsBridge.dispose(),
      () => authManager.dispose(),
      () => subagentBridge.dispose(),
      ...activeDrivers.map((driver) => () => driver.disposeAll()),
    ]);
    return serviceDisposal;
  };
  ctx.effect(() => () => settleCleanup([unregisterAdapter, disposeServices]), 'dsh-agent-bridge: lifecycle');

  // Register the 5 cross-engine/cross-host subagent tools on DSH's native `ctx.tools`
  // so native presets (`standard`, `ptc`, `minimal`, `cordis`, etc.) can delegate to
  // local and SSH remote `codex` / `antigravity` (and `dsh`) on equal footing.
  let nativeSpawnToolDef = null;
  ctx.inject(['tools'], (toolsCtx) => {
    const reg = subagentBridge.registerNativeTools(toolsCtx.tools);
    nativeSpawnToolDef = reg.definitions.get('dsh_spawn_subagent') || null;
    subagentBridge.pluginTools.startWatching();
    toolsCtx.effect(() => () => {
      if (nativeSpawnToolDef === reg.definitions.get('dsh_spawn_subagent')) {
        nativeSpawnToolDef = null;
      }
      reg.dispose();
    }, 'dsh-agent-bridge: native subagent tools');
  });

  ctx.inject(['tools', 'systemPrompt'], (spCtx) => {
    if (typeof spCtx.systemPrompt?.section !== 'function') return;
    const order = typeof spCtx.systemPrompt.getSectionOrder === 'function'
      ? spCtx.systemPrompt.getSectionOrder('TOOL_SUBAGENT')
      : 2800;
    const disposeSection = spCtx.systemPrompt.section({
      name: 'plugin:dsh-multi-agent:subagents',
      order,
      interpolate: false,
      text: (context) => {
        if (!nativeSpawnToolDef) return '';
        try {
          const resolved = typeof spCtx.tools.registered === 'function'
            ? spCtx.tools.registered('dsh_spawn_subagent', context?.scope)
            : spCtx.tools.get('dsh_spawn_subagent', context?.scope);
          return resolved === nativeSpawnToolDef
            ? subagentBridge.getNativeToolPromptGuidance()
            : '';
        } catch {
          return '';
        }
      },
    });
    if (typeof disposeSection === 'function') {
      spCtx.effect(() => disposeSection, 'dsh-agent-bridge: native subagent prompt');
    }
  });

  // A `[BTW]` side thread, and a standalone session forked from it, take the permission preset of the
  // conversation the side thread was opened from (DSH native `permissionPresets`); an unloaded origin or a
  // `custom` preset falls back to the profile default.
  const inheritOriginPermissions = (agent, btwMeta) => {
    try {
      const permSvc = typeof ctx?.get === 'function' ? ctx.get('permissionPresets') : ctx?.permissionPresets;
      if (typeof permSvc?.set !== 'function') return;
      const originId = String(btwMeta?.parentSessionId || '').trim();
      const origin = originId ? ctx.agents?.get?.(originId) : null;
      const originPreset = origin?.session ? permSvc.current(origin.session) : '';
      const selectable = (name) => {
        try {
          permSvc.resolve(name);
          return true;
        } catch {
          return false;
        }
      };
      permSvc.set(agent.session, selectable(originPreset) ? originPreset : permSvc.catalog().defaultPreset);
    } catch (permErr) {
      logger?.warn?.(`[dsh-agent-bridge] failed to inherit the origin permissions for ${agent?.id}: ${permErr?.message || permErr}`);
    }
  };

  ctx.on('agent/created', (ev) => {
    try {
      const agent = ev?.agent || ev;
      if (!agent?.session) return;
      const sid = String(agent.id || agent.session.id || '');
      commandsBridge.syncAgent(agent);

      // 1. Immediately stamp the durable session title for managed subagents & `[BTW]` children
      //    so right-sidebar tabs and `任务管理` nodes show readable labels instead of raw UUIDs;
      //    for DSH-native (`target === 'dsh'`) `[BTW]` children, inject parent conversation snapshot
      //    as a collapsed plugin context message before turn 1 claims input.
      const btwMeta = sid ? subagentBridge.getBtwChildMeta(sid) : null;
      const managedLabel = sid ? (btwMeta?.label || subagentBridge.getManagedChildLabel(sid)) : '';
      if (managedLabel) {
        try {
          ctx.get?.('sessionTitle')?.rename?.(agent.session, managedLabel);
        } catch {}
      }
      if (btwMeta) {
        // Lazily guard the origin parent agent only when a `[BTW]` child actually exists,
        // leaving ordinary Standard-mode sessions completely untouched.
        const parentAgent = btwMeta.parentSessionId ? ctx.agents?.get?.(btwMeta.parentSessionId) : null;
        if (parentAgent && parentAgent.session?.header?.origin !== 'subagent') {
          subagentBridge.installParentBtwSettlementGuard(parentAgent);
        }
        // A side thread continues the origin conversation with the same permissions. DSH already delegates
        // the sandbox to a child session; this adds that conversation's preset with its approval policy.
        // Plan mode is not carried over: nothing inside a side thread can switch it off again.
        inheritOriginPermissions(agent, btwMeta);
        if (btwMeta.target === 'dsh' && !btwMeta.injectedContext && typeof agent.inject === 'function') {
          btwMeta.injectedContext = true;
          const envelopeParts = [
            '这是一条旁路快问（/btw）分支对话，用于临时答疑与查证，不会写入主对话历史。',
            '本分支的权限与主对话一致。请结合当前工作区与下方主对话摘要，用清晰易读的 Markdown 直接回答用户的问题。',
          ];
          if (btwMeta.parentContextText) {
            envelopeParts.push(`<current_conversation_context>\n${btwMeta.parentContextText}\n</current_conversation_context>`);
          }
          try {
            agent.inject(Object.freeze({
              id: crypto.randomUUID(),
              role: 'user',
              content: Object.freeze([{ type: 'text', text: envelopeParts.join('\n\n') }]),
              source: Object.freeze({ kind: 'plugin:dsh-agent-bridge' }),
            }));
          } catch (injErr) {
            logger?.warn?.(`[dsh-agent-bridge] failed to inject BTW context into DSH child ${sid}: ${injErr?.message || injErr}`);
          }
        }
      }

      // 2. For top-level standalone sessions forked (`session.fork`) from a `[BTW]` or managed child,
      //    record promotion continuity so Codex (`thread/fork`) / Antigravity (seed history) seamlessly
      //    inherit context and lift read-only restrictions on the first standalone turn.
      const origin = agent.session.header?.origin;
      const parentSessionId = agent.session.header?.parentSession ? String(agent.session.header.parentSession) : '';
      if (sid && origin !== 'subagent' && parentSessionId) {
        const srcLink = store.getLink(parentSessionId);
        const srcBtw = subagentBridge.getBtwChildMeta(parentSessionId);
        const srcRouteOverride = subagentBridge.getSessionRouteOverride(parentSessionId);
        if (srcLink || srcBtw || srcRouteOverride) {
          subagentBridge.registerPromotedSession(sid, {
            sourceSessionId: parentSessionId,
            sourceLink: srcLink || null,
            sourceBtwMeta: srcBtw || null,
            sourceRouteOverride: srcRouteOverride || null,
          });
          if (srcBtw) inheritOriginPermissions(agent, srcBtw);
          // Ensure the promoted standalone session carries the source child's provider/model
          const srcProvider = srcBtw?.provider || srcLink?.engine || '';
          const srcModel = srcBtw?.model || srcLink?.model || '';
          const srcEffort = srcBtw?.reasoningEffort || srcLink?.effort || srcLink?.thoughtLevel || '';
          const curModel = agent.model?.current?.();
          if (srcProvider && srcModel && (curModel?.provider !== srcProvider || curModel?.model !== srcModel)) {
            try {
              agent.model?.select?.({
                provider: srcProvider,
                model: srcModel,
                ...(srcEffort ? { reasoningEffort: srcEffort } : {}),
              });
            } catch {}
          }
        }
      }
    } catch {}
  });

  ctx.on('agent/disposed', (ev) => {
    try {
      const agent = ev?.agent || ev;
      if (agent) {
        commandsBridge.unbindAgent(agent);
        const sid = agent.id || agent.session?.id;
        if (sid) {
          subagentBridge.cleanupParent(sid);
        }
      }
    } catch {}
  });

  ctx.on('agent-preset/selected', (sessionOrId) => {
    try {
      const sid = typeof sessionOrId === 'string' ? sessionOrId : sessionOrId?.id;
      const agent = sid ? ctx.agents.get(sid) : undefined;
      if (agent) commandsBridge.syncAgent(agent);
    } catch {}
  });

  // Dynamically re-bind slash commands whenever the user switches models mid-session
  // (e.g. DeepSeek <-> Codex <-> Antigravity inside Standard mode).
  ctx.on('session/event', (session, event) => {
    try {
      if (event?.type !== 'model/selection') return;
      const sid = session?.id ? String(session.id) : '';
      const agent = sid ? ctx.agents?.get?.(sid) : undefined;
      if (agent) commandsBridge.syncAgent(agent);
    } catch {}
  });

  // --- Authenticated Management API (via ctx.connection.fetch.register) ---
  const lastProbes = new Map(); // `${hostId}:${engine}` -> probe result
  const platformProbeInFlight = new Map(); // hostId -> lastAttemptMs

  const scheduleRemotePlatformProbe = (host) => {
    if (!host || host.type !== 'ssh' || host.platform) return;
    const lastAttempt = platformProbeInFlight.get(host.id) || 0;
    if (Date.now() - lastAttempt < 60_000) return;
    platformProbeInFlight.set(host.id, Date.now());
    void hostRunner
      .probeRemotePlatform({ host, timeoutMs: 6000 })
      .then((detected) => {
        if (detected && !serviceDisposal) {
          store.updateHostPlatform(host.id, detected);
        }
      })
      .catch(() => {});
  };

  const readSshCandidates = () => {
    try {
      const info = listSshConfigHosts();
      const addedTargets = new Set(
        store
          .getHosts()
          .filter((h) => h.type === 'ssh' && h.sshTarget)
          .map((h) => h.sshTarget.toLowerCase())
      );
      return {
        configPath: info.configPath,
        exists: info.exists,
        hosts: info.hosts.map((h) => ({
          ...h,
          alreadyAdded: addedTargets.has(h.alias.toLowerCase()),
        })),
      };
    } catch {
      return { configPath: '', exists: false, hosts: [] };
    }
  };

  const getRestartCapability = () => config.enableHostRestart === true
    ? detectRestartCapability()
    : { supported: false, reason: 'disabled', message: '插件配置未启用 DSH 进程重启。' };

  const buildUiState = () => {
    const cfg = store.getConfig();
    const localPlatform = `${process.platform}/${process.arch}`;
    const hosts = store.getHosts().map((host) => {
      const agProbe = lastProbes.get(`${host.id}:antigravity`) || store.getHostProbe(host.id, 'antigravity') || null;
      const cxProbe = lastProbes.get(`${host.id}:codex`) || store.getHostProbe(host.id, 'codex') || null;
      const effectivePlatform = host.type === 'local'
        ? (host.platform || localPlatform)
        : (host.platform || agProbe?.platform || cxProbe?.platform || '');
      if (host.type === 'ssh' && !effectivePlatform) {
        scheduleRemotePlatformProbe(host);
      }
      return {
        ...host,
        env: redactHostEnv(host.env),
        platform: effectivePlatform,
        auth: {
          antigravity: authManager.getAuthStatus(host, 'antigravity'),
          codex: authManager.getAuthStatus(host, 'codex'),
        },
        remoteAuth: host.type === 'ssh'
          ? {
              antigravity: store.getRemoteAuthMigrationInfo(host, 'antigravity'),
              codex: store.getRemoteAuthMigrationInfo(host, 'codex'),
            }
          : null,
        lastProbe: agProbe,
        lastProbes: {
          antigravity: agProbe,
          codex: cxProbe,
        },
        quotas: quotaManager.getHostQuotas(host.id),
      };
    });

    const activeClients = [
      ...(antigravity.getRuntimeStatus?.().activeClients || []),
      ...(codex.getRuntimeStatus?.().activeClients || []),
    ];
    const activeTurnSessionIds = new Set();
    let anonymousActiveTurns = 0;
    for (const d of activeDrivers) {
      if (d?.activeTurns instanceof Map) {
        for (const t of d.activeTurns.values()) {
          if (t?.signal?.aborted) continue;
          const sid = String(t?.dshSessionId || '').trim();
          if (sid) activeTurnSessionIds.add(sid);
          else anonymousActiveTurns++;
        }
      }
    }
    try {
      const agentsObj = ctx.agents;
      const agentIter = typeof agentsObj?.values === 'function'
        ? agentsObj.values()
        : (typeof agentsObj?.list === 'function' ? agentsObj.list() : []);
      for (const agent of agentIter || []) {
        if (!agent) continue;
        let isBusy = agent.status === 'running' || Boolean(agent.running);
        if (!isBusy && agent.session && typeof agentsObj?.turnBoundaryOf === 'function') {
          try {
            const b = agentsObj.turnBoundaryOf(agent.session);
            if (b && b.openTurnStartSeq !== null && b.openTurnStartSeq !== undefined) {
              isBusy = true;
            }
          } catch {}
        }
        if (isBusy) {
          const sid = String(agent.id || agent.session?.id || '').trim();
          if (sid) activeTurnSessionIds.add(sid);
          else anonymousActiveTurns++;
        }
      }
    } catch {}
    const activeAgentTurns = activeTurnSessionIds.size + anonymousActiveTurns;
    const restartCap = getRestartCapability();
    const capabilities = subagentBridge.getCapabilities();

    return {
      version: PLUGIN_VERSION,
      dataDir: store.dataDir,
      ui: cfg.ui,
      presetId: store.getPresetId(),
      subagents: {
        ...store.getSubagentsConfig(),
        dshSupported: capabilities.subagents,
      },
      automation: store.getAutomationConfig(),
      pluginTools: {
        ...store.getPluginToolsConfig(),
        dshSupported: capabilities.pluginTools,
        availablePlugins: subagentBridge.pluginTools.listAvailablePlugins(),
        availableTools: subagentBridge.pluginTools.getAvailableToolNames(),
        bridgedToolCount: subagentBridge.pluginTools.getEnabledMcpTools().length,
      },
      capabilities,
      lifecycle: store.getLifecycleConfig(),
      storage: store.getStorageConfig(),
      runtime: {
        bootId,
        startedAt,
        pid: process.pid,
        activeAgentTurns,
        restart: {
          ...restartCap,
          restarting: isRestartScheduled(),
        },
        activeClients,
      },
      engines: {
        antigravity: {
          ...cfg.engines.antigravity,
          implemented: true,
          models: antigravity.getGroupedCatalog().map((g) => ({
            id: g.id,
            name: g.name,
            efforts: g.efforts || [],
            defaultEffort: g.defaultEffort || '',
          })),
        },
        codex: {
          ...cfg.engines.codex,
          implemented: true,
          models: codex.getGroupedCatalog().map((g) => ({
            id: g.id,
            name: g.name,
            efforts: g.efforts || [],
            defaultEffort: g.defaultEffort || '',
          })),
        },
      },
      hosts,
      sshConfig: readSshCandidates(),
      mounts: mountManager.listMountsWithStatus(),
    };
  };

  const refreshEngineCatalogs = async ({
    engines = ['antigravity', 'codex'],
    hostId = 'local',
    force = false,
    maxAgeMs = 5 * 60 * 1000,
    timeoutMs = 10000,
  } = {}) => {
    const drivers = { antigravity, codex };
    const targets = [...new Set(engines)].map((id) => drivers[id]).filter((d) => typeof d?.refreshCatalog === 'function');
    if (targets.length === 0) return;
    let timer = null;
    try {
      await Promise.race([
        Promise.allSettled(targets.map((d) => d.refreshCatalog({ hostId, force, maxAgeMs }))),
        new Promise((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  ctx.effect(() => {
    const bootTimer = setTimeout(() => {
      void refreshEngineCatalogs({ force: false, maxAgeMs: 60 * 60 * 1000, timeoutMs: 15000 }).catch(() => {});
    }, 2500);
    bootTimer.unref?.();
    const periodicTimer = setInterval(() => {
      void refreshEngineCatalogs({ force: false, maxAgeMs: 5 * 60 * 60 * 1000, timeoutMs: 15000 }).catch(() => {});
    }, 6 * 60 * 60 * 1000);
    periodicTimer.unref?.();
    return () => {
      clearTimeout(bootTimer);
      clearInterval(periodicTimer);
    };
  }, 'dsh-agent-bridge: live model catalog refresh');

  const routes = [
    {
      path: API_PREFIX + '/files/read',
      methods: ['POST'],
      handler: async (request) => {
        if (!isSameOriginOrTrustedProxy(request)) return filePreviewError('origin', 403);
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
          return filePreviewError('request', 415);
        }
        let body;
        try { body = await readJsonBody(request); } catch (err) {
          return filePreviewError('request', err?.status === 413 ? 413 : 400);
        }
        const { sessionId, path: remotePath, lineStart, lineEnd } = body;
        const validLine = (line) => line === undefined || (Number.isSafeInteger(line) && line > 0);
        if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(sessionId)
          || typeof remotePath !== 'string' || !remotePath.trim() || /[\0\r\n]/.test(remotePath) || /^[\\/]{2}/.test(remotePath)
          || !validLine(lineStart) || !validLine(lineEnd) || (lineEnd !== undefined && (!lineStart || lineEnd < lineStart))) {
          return filePreviewError('request', 400);
        }
        let sessionCwd = ctx.agents?.get?.(sessionId)?.session?.header?.cwd;
        if (!sessionCwd) {
          const persistence = typeof ctx?.get === 'function' ? ctx.get('sessionPersistence') : ctx?.sessionPersistence;
          try {
            const stored = typeof persistence?.stat === 'function'
              ? await persistence.stat(sessionId)
              : null;
            sessionCwd = stored?.header?.cwd;
          } catch {}
        }
        if (!sessionCwd) return filePreviewError('workspace', 404);
        const route = subagentBridge.resolveRouteForSession(sessionId, sessionCwd);
        if (!route?.ok || !route.isRemote || route.host?.type !== 'ssh') return filePreviewError('workspace', 403);
        const link = store.getLink(sessionId);
        if (!link || link.hostId !== route.hostId || link.cwd !== route.cwd
          || (link.mountId && link.mountId !== route.mount?.id)) return filePreviewError('workspace', 403);
        try {
          const preview = await hostRunner.readRemoteFile({ host: route.host, rootCwd: route.cwd, remotePath });
          return jsonResponse({
            ok: true, isRemote: true, hostLabel: route.label, path: remotePath, displayPath: remotePath,
            ...preview, lineStart: lineStart ?? null, lineEnd: lineEnd ?? null,
          });
        } catch (error) {
          if (error?.code === 'OUTSIDE_WORKSPACE') return filePreviewError('outside', 403);
          if (error?.code === 'ROOT_NOT_FOUND') return filePreviewError('workspace', 404);
          if (error?.code === 'NOT_FOUND') return filePreviewError('missing', 404);
          return filePreviewError('read', 502);
        }
      },
    },
    {
      path: `${API_PREFIX}/state`,
      methods: ['GET'],
      handler: async (request) => {
        const wantRefresh = request?.headers?.get?.('x-dsh-refresh-models') === '1'
          || (typeof request?.url === 'string' && new URL(request.url, 'http://dsh.internal').searchParams.get('refreshModels') === '1');
        if (wantRefresh) {
          await refreshEngineCatalogs({ force: true, timeoutMs: 10000 });
        }
        return jsonResponse({ ok: true, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/runtime/reclaim`,
      methods: ['POST'],
      handler: async () => {
        const [agRes, cxRes] = await Promise.all([
          antigravity.sweepIdle({ force: true }),
          codex.sweepIdle({ force: true }),
        ]);
        return jsonResponse({
          ok: true,
          reclaimed: { antigravity: agRes, codex: cxRes },
          state: buildUiState(),
        });
      },
    },
    {
      path: `${API_PREFIX}/runtime/restart`,
      methods: ['POST'],
      handler: async (request) => {
        const cap = getRestartCapability();
        if (cap.reason === 'disabled') {
          return jsonResponse({ ok: false, error: cap.message, reason: cap.reason }, 403);
        }
        const reqCheck = validateRestartRequest(request);
        if (!reqCheck.ok) {
          return jsonResponse({ ok: false, error: reqCheck.error }, reqCheck.status || 403);
        }
        if (!cap.supported) {
          return jsonResponse({ ok: false, error: cap.message, reason: cap.reason }, 400);
        }
        const body = await readJsonBody(request);
        if (body?.confirm !== true) {
          return jsonResponse({ ok: false, error: '重启 DSH 需要显式确认（confirm: true）' }, 400);
        }
        const result = scheduleRestart({
          dataDir: store.dataDir,
          logger,
          onBeforeExit: disposeServices,
        });
        return jsonResponse(
          {
            ok: true,
            bootId,
            ...result,
          },
          202,
          { connection: 'close' }
        );
      },
    },
    {
      path: `${API_PREFIX}/ssh/hosts`,
      methods: ['GET'],
      handler: async () => jsonResponse({ ok: true, sshConfig: readSshCandidates() }),
    },
    {
      path: `${API_PREFIX}/hosts/list-dirs`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const hostId = String(body.hostId || '').trim();
        const host = store.getHost(hostId);
        if (!host) return jsonResponse({ ok: false, error: `未知主机：${hostId}` }, 404);
        if (host.type === 'local') {
          const listing = hostRunner.listLocalDirectories({
            localPath: String(body.localPath ?? body.remotePath ?? '').trim(),
            showHidden: Boolean(body.showHidden),
          });
          if (!listing.ok) return jsonResponse({ ok: false, error: listing.error }, 400);
          return jsonResponse({ ok: true, listing });
        }
        const listing = await hostRunner.listRemoteDirectories({
          host,
          remotePath: String(body.remotePath || '').trim(),
          showHidden: Boolean(body.showHidden),
        });
        if (!listing.ok) return jsonResponse({ ok: false, error: listing.error }, 400);
        if (listing.platform) {
          store.updateHostPlatform(host.id, listing.platform);
        }
        return jsonResponse({ ok: true, listing });
      },
    },
    {
      path: `${API_PREFIX}/hosts/mkdir`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const hostId = String(body.hostId || 'local').trim();
        const host = store.getHost(hostId);
        if (!host) return jsonResponse({ ok: false, error: `未知主机：${hostId}` }, 404);
        if (host.type !== 'local') {
          return jsonResponse({ ok: false, error: '当前仅支持在本机创建目录' }, 400);
        }
        const res = hostRunner.createLocalDirectory({
          parentPath: String(body.parentPath || '').trim(),
          name: String(body.name || '').trim(),
        });
        if (!res.ok) return jsonResponse({ ok: false, error: res.error }, 400);
        return jsonResponse({ ok: true, createdPath: res.createdPath });
      },
    },
    {
      path: `${API_PREFIX}/settings`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const prevAntigravity = { ...store.getEngineConfig('antigravity') };
        const prevCodex = { ...store.getEngineConfig('codex') };
        const prevSubagents = store.getSubagentsConfig();
        const prevAutomation = store.getAutomationConfig();
        const prevPluginTools = store.getPluginToolsConfig();
        const prevStorage = store.getStorageConfig();

        const requestedRoot = body.storage?.localCacheRoot;
        const normPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
        const rootChanged = (resolved) =>
          normPath(resolved || prevStorage.defaultLocalAuthRoot) !== normPath(prevStorage.effectiveLocalCacheRoot);
        if (body.previewStorage === true) {
          const check = validateLocalCacheRoot(requestedRoot);
          return check.ok
            ? jsonResponse({ ok: true, pathChanged: rootChanged(check.resolved) })
            : jsonResponse({ ok: false, error: check.error, errorKey: check.errorKey }, 400);
        }

        // 1. Validate hiddenModels so each engine keeps at least 1 visible model,
        //    and auto-adjust defaultModel if the user hid the current default.
        const validateEngineHiddenModels = (engineId, driver, prevCfg) => {
          const engPatch = body?.engines?.[engineId];
          if (!engPatch || !Array.isArray(engPatch.hiddenModels)) return null;
          const allCatalog = driver.getGroupedCatalog();
          const cleaned = normalizeHiddenModels(engPatch.hiddenModels);
          const hiddenSet = new Set(cleaned);
          const visible = allCatalog.filter((g) => !hiddenSet.has(g.id));
          if (allCatalog.length > 0 && visible.length === 0) {
            return `${driver.displayName} 至少需要保留 1 个可见模型，不能全部隐藏。`;
          }
          engPatch.hiddenModels = cleaned;
          const reqDefault = typeof engPatch.defaultModel === 'string' && engPatch.defaultModel.trim()
            ? engPatch.defaultModel.trim()
            : prevCfg.defaultModel;
          if (visible.length > 0 && hiddenSet.has(reqDefault)) {
            engPatch.defaultModel = visible[0].id;
            engPatch.defaultEffort = visible[0].defaultEffort || '';
          }
          return null;
        };

        const agHiddenErr = validateEngineHiddenModels('antigravity', antigravity, prevAntigravity);
        if (agHiddenErr) return jsonResponse({ ok: false, error: agHiddenErr }, 400);
        const cxHiddenErr = validateEngineHiddenModels('codex', codex, prevCodex);
        if (cxHiddenErr) return jsonResponse({ ok: false, error: cxHiddenErr }, 400);

        // 2. Validate & optionally migrate local cache root before persisting settings
        const migrations = [];
        let storageRootChanged = false;
        if (typeof requestedRoot === 'string') {
          const check = validateLocalCacheRoot(requestedRoot);
          if (!check.ok) {
            return jsonResponse({ ok: false, error: check.error, errorKey: check.errorKey }, 400);
          }
          const nextEffectiveRoot = check.resolved || prevStorage.defaultLocalAuthRoot;
          storageRootChanged = rootChanged(check.resolved);
          if (storageRootChanged) {
            const localHost = store.getLocalHost();
            const prevDirs = {
              antigravity: store.getAuthDirForHost(localHost, 'antigravity'),
              codex: store.getAuthDirForHost(localHost, 'codex'),
            };
            const hasPerEngineOverride = (eng) => Boolean(
              (localHost?.authDirs?.[eng] && String(localHost.authDirs[eng]).trim()) ||
              (eng === 'antigravity' && localHost?.authDir && String(localHost.authDir).trim())
            );
            const nextDirs = {
              antigravity: hasPerEngineOverride('antigravity')
                ? prevDirs.antigravity
                : path.join(nextEffectiveRoot, 'antigravity'),
              codex: hasPerEngineOverride('codex')
                ? prevDirs.codex
                : path.join(nextEffectiveRoot, 'codex'),
            };

            if (activeDrivers.some((d) => d.hasActiveTurnsForHost?.('local'))) {
              return jsonResponse(
                {
                  ok: false,
                  errorKey: 'api.activeTurnsMigrate',
                  error: 'Wait for active external agent tasks to finish before migrating the local cache directory.',
                },
                409
              );
            }
            authManager.cancelFlowsForHost('local', 'antigravity');
            authManager.cancelFlowsForHost('local', 'codex');
            await disposeHostForEngine('local', null);

            const migrateExisting = body.migrateStorage !== false;
            if (migrateExisting) {
              for (const eng of ['antigravity', 'codex']) {
                if (normPath(prevDirs[eng]) === normPath(nextDirs[eng])) continue;
                try {
                  const res = migrateLocalAuthDirectory(prevDirs[eng], nextDirs[eng], {
                    markManaged: true,
                    logger,
                  });
                  migrations.push({ engine: eng, ...res });
                } catch (migErr) {
                  return jsonResponse(
                    { ok: false, error: `迁移 ${eng} 本机目录失败：${migErr?.message || migErr}` },
                    400
                  );
                }
              }
            }
          }
        }

        store.updateSettings(body);
        if (storageRootChanged) {
          quotaManager.clearHost('local');
        }
        const nextAntigravity = store.getEngineConfig('antigravity');
        const nextCodex = store.getEngineConfig('codex');
        const nextSubagents = store.getSubagentsConfig();

        const sameList = (a = [], b = []) =>
          a.length === b.length && a.every((v, i) => v === b[i]);
        const agHiddenChanged = !sameList(prevAntigravity.hiddenModels || [], nextAntigravity.hiddenModels || []);
        const cxHiddenChanged = !sameList(prevCodex.hiddenModels || [], nextCodex.hiddenModels || []);

        let enabledChanged = false;
        let deferredRestart = false;
        const disposeDriverSafely = async (driver) => {
          const res = await driver.disposeAll({ deferIfBusy: true });
          if (res?.deferred) deferredRestart = true;
        };
        const nextPluginTools = store.getPluginToolsConfig();
        const pluginToolsChanged =
          prevPluginTools.enabled !== nextPluginTools.enabled ||
          !sameList(prevPluginTools.selectedPlugins || [], nextPluginTools.selectedPlugins || []);
        if (
          prevSubagents.enabled !== nextSubagents.enabled ||
          prevAutomation.enabled !== store.getAutomationConfig().enabled ||
          pluginToolsChanged
        ) {
          enabledChanged = true;
          subagentBridge.pluginTools.refreshSignature();
          const resList = await Promise.allSettled(activeDrivers.map((d) => disposeDriverSafely(d)));
          for (const r of resList) {
            if (r.status === 'rejected') logger?.warn?.('[dsh-agent-bridge] settings dispose warning:', r.reason);
          }
        }
        if (prevAntigravity.enabled !== nextAntigravity.enabled) {
          enabledChanged = true;
          ctx.emit?.('llm/models-updated', ANTIGRAVITY_PROVIDER_ID);
          if (!nextAntigravity.enabled) {
            await disposeDriverSafely(antigravity);
          }
        } else if (agHiddenChanged) {
          ctx.emit?.('llm/models-updated', ANTIGRAVITY_PROVIDER_ID);
        }
        if (prevAntigravity.defaultCliPath !== nextAntigravity.defaultCliPath) {
          await disposeDriverSafely(antigravity);
        }

        if (prevCodex.enabled !== nextCodex.enabled) {
          enabledChanged = true;
          ctx.emit?.('llm/models-updated', CODEX_PROVIDER_ID);
          if (!nextCodex.enabled) {
            await disposeDriverSafely(codex);
          }
        } else if (cxHiddenChanged) {
          ctx.emit?.('llm/models-updated', CODEX_PROVIDER_ID);
        }
        if (prevCodex.defaultCliPath !== nextCodex.defaultCliPath) {
          await disposeDriverSafely(codex);
        }

        if (enabledChanged) {
          try { ctx.emit?.('tools/change'); } catch {}
          try {
            const list = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : [];
            for (const a of list) commandsBridge.syncAgent(a);
          } catch {}
        }

        // Keep DSH agent-default-model synced when requested and default provider matches
        if (body.syncDefaultModel !== false) {
          try {
            const defSvc = ctx.get?.('agentDefaultModel');
            const cur = defSvc?.currentSelection?.();
            if (cur?.provider === ANTIGRAVITY_PROVIDER_ID && nextAntigravity.enabled && typeof defSvc?.saveSelection === 'function') {
              await defSvc.saveSelection({
                provider: ANTIGRAVITY_PROVIDER_ID,
                model: nextAntigravity.defaultModel || 'gemini-4-neon',
                reasoningEffort: nextAntigravity.defaultEffort || 'high',
              });
            } else if (cur?.provider === CODEX_PROVIDER_ID && nextCodex.enabled && typeof defSvc?.saveSelection === 'function') {
              await defSvc.saveSelection({
                provider: CODEX_PROVIDER_ID,
                model: nextCodex.defaultModel || 'gpt-6.2-sol',
                reasoningEffort: nextCodex.defaultEffort || 'low',
              });
            }
          } catch {}
        }

        return jsonResponse({
          ok: true,
          ...(deferredRestart ? { deferredRestart: true } : {}),
          ...(migrations.length > 0 ? { migrations } : {}),
          state: buildUiState(),
        });
      },
    },
    {
      path: `${API_PREFIX}/hosts/save`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const isLocalSave = body.id === 'local' || body.type === 'local';
        const prevHostSnapshot = isLocalSave
          ? JSON.parse(JSON.stringify(store.getLocalHost()))
          : (body.id ? JSON.parse(JSON.stringify(store.getHost(String(body.id).trim()) || null)) : null);
        const migrations = [];

        if (isLocalSave && body.migrateStorage === true) {
          const prevHost = store.getLocalHost();
          const prevDirs = {
            antigravity: store.getAuthDirForHost(prevHost, 'antigravity'),
            codex: store.getAuthDirForHost(prevHost, 'codex'),
          };
          const storageCfg = store.getStorageConfig();
          const resolveNextDir = (eng) => {
            const explicit = typeof body.authDirs?.[eng] === 'string' && body.authDirs[eng].trim()
              ? body.authDirs[eng].trim()
              : (eng === 'antigravity' && typeof body.authDir === 'string' && body.authDir.trim()
                  ? body.authDir.trim()
                  : '');
            if (explicit) return path.resolve(expandHome(explicit));
            return path.join(storageCfg.effectiveLocalCacheRoot, eng);
          };
          const nextDirs = {
            antigravity: resolveNextDir('antigravity'),
            codex: resolveNextDir('codex'),
          };
          const normPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
          const changedEngines = ['antigravity', 'codex'].filter((eng) => normPath(prevDirs[eng]) !== normPath(nextDirs[eng]));
          if (changedEngines.length > 0) {
            if (activeDrivers.some((d) => d.hasActiveTurnsForHost?.('local'))) {
              return jsonResponse(
                {
                  ok: false,
                  errorKey: 'api.activeTurnsMigrate',
                  error: 'Wait for active external agent tasks to finish before migrating the local cache directory.',
                },
                409
              );
            }
            for (const eng of changedEngines) authManager.cancelFlowsForHost('local', eng);
            await disposeHostForEngine('local', null);
            for (const eng of changedEngines) {
              try {
                // Only mark managed if target falls inside default authRoot or configured localCacheRoot
                const isExplicitCustom = Boolean(
                  (typeof body.authDirs?.[eng] === 'string' && body.authDirs[eng].trim()) ||
                  (eng === 'antigravity' && typeof body.authDir === 'string' && body.authDir.trim())
                );
                const res = migrateLocalAuthDirectory(prevDirs[eng], nextDirs[eng], {
                  markManaged: !isExplicitCustom,
                  logger,
                });
                migrations.push({ engine: eng, ...res });
              } catch (migErr) {
                return jsonResponse(
                  { ok: false, error: `迁移 ${eng} 目录失败：${migErr?.message || migErr}` },
                  400
                );
              }
            }
          }
        }

        const saved = store.upsertHost(body);
        const stableJson = (v) => JSON.stringify(v ?? null);
        const sameEnv = (a = {}, b = {}) => {
          const ka = Object.keys(a || {}).sort();
          const kb = Object.keys(b || {}).sort();
          return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
        };
        let deferredRestart = false;
        if (prevHostSnapshot) {
          const sharedLaunchChanged =
            (prevHostSnapshot.sshTarget || '') !== (saved.sshTarget || '') ||
            stableJson(prevHostSnapshot.sshArgs || []) !== stableJson(saved.sshArgs || []) ||
            (prevHostSnapshot.remoteAuthDir || '') !== (saved.remoteAuthDir || '') ||
            (prevHostSnapshot.remoteAuthScope || '') !== (saved.remoteAuthScope || '') ||
            !sameEnv(prevHostSnapshot.env, saved.env);
          const agLaunchChanged = sharedLaunchChanged ||
            (prevHostSnapshot.cliPaths?.antigravity || '') !== (saved.cliPaths?.antigravity || '') ||
            (prevHostSnapshot.authDirs?.antigravity || '') !== (saved.authDirs?.antigravity || '') ||
            (prevHostSnapshot.authDir || '') !== (saved.authDir || '');
          const cxLaunchChanged = sharedLaunchChanged ||
            (prevHostSnapshot.cliPaths?.codex || '') !== (saved.cliPaths?.codex || '') ||
            (prevHostSnapshot.authDirs?.codex || '') !== (saved.authDirs?.codex || '');

          if (agLaunchChanged && cxLaunchChanged) {
            const res = await disposeHostForEngine(saved.id, null, { deferIfBusy: true });
            if (res?.deferred) deferredRestart = true;
            lastProbes.delete(`${saved.id}:antigravity`);
            lastProbes.delete(`${saved.id}:codex`);
            store.setHostProbe(saved.id, 'antigravity', null);
            store.setHostProbe(saved.id, 'codex', null);
            quotaManager.clearHost(saved.id);
          } else if (agLaunchChanged) {
            const res = await disposeHostForEngine(saved.id, 'antigravity', { deferIfBusy: true });
            if (res?.deferred) deferredRestart = true;
            lastProbes.delete(`${saved.id}:antigravity`);
            store.setHostProbe(saved.id, 'antigravity', null);
            quotaManager.clearHost(saved.id, 'antigravity');
          } else if (cxLaunchChanged) {
            const res = await disposeHostForEngine(saved.id, 'codex', { deferIfBusy: true });
            if (res?.deferred) deferredRestart = true;
            lastProbes.delete(`${saved.id}:codex`);
            store.setHostProbe(saved.id, 'codex', null);
            quotaManager.clearHost(saved.id, 'codex');
          }
        }
        return jsonResponse({
          ok: true,
          host: { ...saved, env: redactHostEnv(saved.env) },
          ...(deferredRestart ? { deferredRestart: true } : {}),
          ...(migrations.length > 0 ? { migrations } : {}),
          state: buildUiState(),
        });
      },
    },
    {
      path: `${API_PREFIX}/hosts/delete`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const hostId = String(body.hostId || '').trim();
        if (!hostId) return jsonResponse({ ok: false, error: '缺少 hostId' }, 400);
        const existingMounts = store.getMounts().filter((m) => m.hostId === hostId);
        if (existingMounts.length > 0 && !body.force) {
          return jsonResponse(
            { ok: false, error: `该主机下仍有 ${existingMounts.length} 个已挂载目录，请先卸载目录或确认强制删除。` },
            400
          );
        }
        await mountManager.removeMountsForHost(hostId);
        authManager.cancelFlowsForHost(hostId, 'antigravity');
        authManager.cancelFlowsForHost(hostId, 'codex');
        await disposeHostForEngine(hostId, null);
        lastProbes.delete(`${hostId}:antigravity`);
        lastProbes.delete(`${hostId}:codex`);
        quotaManager.clearHost(hostId);
        store.deleteHost(hostId);
        return jsonResponse({ ok: true, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/hosts/test`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const hostId = String(body.hostId || 'local').trim();
        const engine = String(body.engine || 'antigravity').trim();
        const host = store.getHost(hostId);
        if (!host) return jsonResponse({ ok: false, error: `未知主机：${hostId}` }, 404);
        const authDir = store.getAuthDirForHost(host, engine);
        const probe = await hostRunner.testHost({
          host,
          engineConfig: store.getEngineConfig(engine),
          authDir,
          legacyAuthDir: host.type === 'ssh' ? store.getLegacyRemoteAuthDir(engine) : '',
          engine,
        });
        probe.checkedAt = new Date().toISOString();
        if (body.passive === true) probe.passive = true;
        lastProbes.set(`${host.id}:${engine}`, probe);
        if (probe.ok) {
          store.setHostProbe(host.id, engine, probe);
        } else {
          store.setHostProbe(host.id, engine, null);
        }
        if (probe.reachable && probe.platform && host.type === 'ssh') {
          store.updateHostPlatform(host.id, probe.platform);
        }
        if (probe.ok && !body.passive) {
          if (host.type === 'local') {
            await refreshEngineCatalogs({ engines: [engine], hostId: host.id, force: true, timeoutMs: 8000 });
          } else {
            void refreshEngineCatalogs({ engines: [engine], hostId: host.id, force: true, timeoutMs: 10000 }).catch(() => {});
          }
        }
        if (probe.ok && !body.passive && authManager.isAuthorizedForRun(host, engine)) {
          void quotaManager.refreshHostEngine(host, engine, { force: true }).catch(() => {});
        }
        return jsonResponse({ ok: true, probe, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/hosts/quota`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const hostId = String(body.hostId || 'local').trim();
        if (body.engine !== undefined && body.engine !== null && typeof body.engine !== 'string') {
          return jsonResponse({ ok: false, error: 'Invalid engine parameter' }, 400);
        }
        const engineRaw = typeof body.engine === 'string' ? body.engine.trim() : '';
        if (engineRaw && engineRaw !== 'antigravity' && engineRaw !== 'codex') {
          return jsonResponse({ ok: false, error: `Unsupported engine: ${engineRaw}` }, 400);
        }
        const host = store.getHost(hostId);
        if (!host) return jsonResponse({ ok: false, error: `未知主机：${hostId}` }, 404);
        const force = body.force === true;
        let quotas;
        if (engineRaw) {
          const engineEnabled = Boolean(store.getEngineConfig(engineRaw)?.enabled);
          quotas = {
            ...quotaManager.getHostQuotas(host.id),
            [engineRaw]: engineEnabled
              ? await quotaManager.refreshHostEngine(host, engineRaw, { force })
              : quotaManager.getCached(host.id, engineRaw),
          };
        } else {
          quotas = await quotaManager.refreshHost(host, { force });
        }
        return jsonResponse({ ok: true, hostId: host.id, quotas, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/hosts/migrate-remote-auth`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const hostId = String(body.hostId || '').trim();
        if (!hostId) return jsonResponse({ ok: false, error: '缺少 hostId' }, 400);
        const host = store.getHost(hostId);
        if (!host) return jsonResponse({ ok: false, error: `未知主机：${hostId}` }, 404);
        if (host.type !== 'ssh') {
          return jsonResponse({ ok: false, error: '仅远端 SSH 主机需要执行远端隔离路径迁移' }, 400);
        }

        const requestedEngines = Array.isArray(body.engines) && body.engines.length > 0
          ? body.engines.map((e) => String(e || '').trim()).filter((e) => e === 'antigravity' || e === 'codex')
          : ['antigravity', 'codex'];
        const copyExisting = body.copyExisting !== false;

        authManager.cancelFlowsForHost(hostId, 'antigravity');
        authManager.cancelFlowsForHost(hostId, 'codex');
        await disposeHostForEngine(hostId, null);

        const migrator = typeof config?._migrateRemoteAuthDir === 'function'
          ? config._migrateRemoteAuthDir
          : (opts) => hostRunner.migrateRemoteAuthDir(opts);

        const results = [];
        for (const eng of requestedEngines) {
          const info = store.getRemoteAuthMigrationInfo(host, eng);
          if (!info.canMigrate) {
            results.push({
              engine: eng,
              ok: true,
              status: info.customOverride ? 'custom_override' : 'already_isolated',
              copied: false,
              fileCount: 0,
              sourceDir: info.legacyDir,
              targetDir: info.currentDir,
            });
            continue;
          }
          if (!copyExisting) {
            results.push({
              engine: eng,
              ok: true,
              status: 'switched_without_copy',
              copied: false,
              fileCount: 0,
              sourceDir: info.legacyDir,
              targetDir: info.isolatedDir,
            });
            continue;
          }
          const mig = await migrator({
            host,
            sourceDir: info.legacyDir,
            targetDir: info.isolatedDir,
          });
          if (!mig?.ok) {
            return jsonResponse(
              { ok: false, error: `迁移 ${eng} 远端目录失败：${mig?.error || '未知错误'}` },
              400
            );
          }
          results.push({ engine: eng, ...mig });
        }

        store.setHostRemoteAuthScope(host.id, 'isolated');
        quotaManager.clearHost(host.id);
        return jsonResponse({
          ok: true,
          hostId: host.id,
          results,
          state: buildUiState(),
        });
      },
    },
    {
      path: `${API_PREFIX}/auth/start`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const hostId = String(body.hostId || 'local').trim();
        const engine = String(body.engine || 'antigravity').trim();
        const method = String(body.method || 'oauth').trim();
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey : '';
        const flow = await authManager.startLogin(hostId, engine, {
          method,
          apiKey,
          onAuthChanged: async (hid, eng) => {
            await disposeHostForEngine(hid, eng);
            quotaManager.clearHost(hid, eng);
            void refreshEngineCatalogs({ engines: [eng], hostId: hid, force: true, timeoutMs: 10000 }).catch(() => {});
            const h = store.getHost(hid);
            if (h) void quotaManager.refreshHostEngine(h, eng, { force: true }).catch(() => {});
          },
        });
        return jsonResponse({ ok: true, flow, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/auth/submit`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const flowId = String(body.flowId || '').trim();
        const codeOrUrl = String(body.codeOrUrl || '').trim();
        const result = await authManager.submitLogin(flowId, codeOrUrl, async (hostId, engine) => {
          await disposeHostForEngine(hostId, engine);
          quotaManager.clearHost(hostId, engine);
          void refreshEngineCatalogs({ engines: [engine], hostId, force: true, timeoutMs: 10000 }).catch(() => {});
          const h = store.getHost(hostId);
          if (h) void quotaManager.refreshHostEngine(h, engine, { force: true }).catch(() => {});
        });
        return jsonResponse({ ok: true, result, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/auth/cancel`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const flowId = String(body.flowId || '').trim();
        const hostId = String(body.hostId || '').trim();
        if (flowId) authManager.cancelLogin(flowId);
        else if (hostId) authManager.cancelFlowsForHost(hostId, String(body.engine || 'antigravity'));
        return jsonResponse({ ok: true, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/auth/logout`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const hostId = String(body.hostId || 'local').trim();
        const engine = String(body.engine || 'antigravity').trim();
        const result = await authManager.logout(hostId, engine, async (hid, eng) => {
          await disposeHostForEngine(hid, eng);
          quotaManager.clearHost(hid, eng);
        });
        quotaManager.clearHost(hostId, engine);
        return jsonResponse({ ok: true, result, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/mounts/add`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const mount = await mountManager.addMount({
          hostId: String(body.hostId || '').trim(),
          remotePath: String(body.remotePath || '').trim(),
          title: String(body.title || '').trim(),
        });
        return jsonResponse({ ok: true, mount, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/mounts/remove`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const mountId = String(body.mountId || '').trim();
        if (!mountId) return jsonResponse({ ok: false, error: '缺少 mountId' }, 400);
        const result = await mountManager.removeMount(mountId);
        return jsonResponse({ ok: result.ok, result, state: buildUiState() }, result.ok ? 200 : 404);
      },
    },
    {
      path: `${API_PREFIX}/mounts/reattach`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const mountId = String(body.mountId || '').trim();
        if (!mountId) return jsonResponse({ ok: false, error: '缺少 mountId' }, 400);
        const mount = await mountManager.reattachMount(mountId);
        return jsonResponse({ ok: true, mount, state: buildUiState() });
      },
    },
    {
      path: `${API_PREFIX}/events`,
      methods: ['GET'],
      handler: async (request) => {
        if (serviceDisposal) return jsonResponse({ ok: false, error: 'Bridge is shutting down' }, 503);
        const url = new URL(request.url, 'http://localhost');
        const filterSessionId = String(url.searchParams.get('sessionId') || '').trim();
        const encoder = new TextEncoder();
        let cleanup = () => {};

        const stream = new ReadableStream({
          start(controller) {
            let closed = false;
            const safeEnqueue = (chunk) => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(chunk));
              } catch {
                closeStream();
              }
            };
            const closeStream = () => {
              if (closed) return;
              closed = true;
              cleanup();
              try { controller.close(); } catch {}
            };

            const onEvent = (ev) => {
              if (filterSessionId && ev.sessionId && ev.sessionId !== filterSessionId) return;
              safeEnqueue(`data: ${JSON.stringify(ev)}\n\n`);
            };
            uiEventListeners.add(onEvent);
            const heartbeat = setInterval(() => {
              safeEnqueue(': ping\n\n');
            }, 20000);
            if (typeof heartbeat.unref === 'function') heartbeat.unref();

            const onAbort = () => closeStream();
            cleanup = () => {
              closed = true;
              clearInterval(heartbeat);
              uiEventListeners.delete(onEvent);
              closeEventStreams.delete(closeStream);
              request.signal?.removeEventListener('abort', onAbort);
            };
            closeEventStreams.add(closeStream);
            if (request.signal?.aborted) {
              closeStream();
              return;
            }
            request.signal?.addEventListener('abort', onAbort, { once: true });

            safeEnqueue(': connected\n\n');
          },
          cancel() {
            cleanup();
          },
        });

        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          },
        });
      },
    },
    {
      path: `${API_PREFIX}/btw/events`,
      methods: ['GET'],
      handler: async (request) => {
        // Compatibility alias for browser tabs that stay open across upgrade until refresh
        const eventsRoute = routes.find((r) => r.path === `${API_PREFIX}/events`);
        return eventsRoute.handler(request);
      },
    },
    {
      path: `${API_PREFIX}/btw-node/info`,
      methods: ['GET'],
      handler: async (request) => {
        const url = new URL(request.url, 'http://localhost');
        const childId = String(url.searchParams.get('childId') || '').trim();
        if (!childId) return jsonResponse({ ok: true, isBtw: false, childId: '' });
        const info = await subagentBridge.getBtwNodeInfo(childId);
        return jsonResponse(info);
      },
    },
    {
      path: `${API_PREFIX}/btw-node/extract`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const childId = String(body.childId || '').trim();
        if (!childId) return jsonResponse({ ok: false, error: '缺少 childId' }, 400);
        const mode = body.mode === 'full' ? 'full' : 'latest';
        const note = typeof body.note === 'string' ? body.note : '';
        const summary = await subagentBridge.extractBtwNodeSummary(childId, { mode, note });
        return jsonResponse(summary);
      },
    },
    {
      path: `${API_PREFIX}/btw-node/send-back`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const childId = String(body.childId || '').trim();
        if (!childId) return jsonResponse({ ok: false, error: '缺少 childId' }, 400);
        const parentSessionId = String(body.parentSessionId || '').trim();
        const mode = body.mode === 'full' ? 'full' : 'latest';
        const note = typeof body.note === 'string' ? body.note : '';
        const res = await subagentBridge.sendBtwNodeToParent({ childId, parentSessionId, mode, note });
        return jsonResponse(res);
      },
    },
    {
      path: `${API_PREFIX}/btw-node/spawn`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const parentSessionId = String(body.parentSessionId || body.sessionId || '').trim();
        const question = String(body.question || '').trim();
        if (!parentSessionId) return jsonResponse({ ok: false, error: '缺少 parentSessionId' }, 400);
        if (!question) return jsonResponse({ ok: false, error: '请输入要提问的内容' }, 400);
        const target = typeof body.target === 'string' ? body.target.trim() : '';
        const res = await subagentBridge.spawnBtwNode(parentSessionId, {
          question,
          target,
          explicitTarget: Boolean(target),
          model: typeof body.model === 'string' ? body.model.trim() : '',
          reasoningEffort: typeof body.reasoningEffort === 'string' ? body.reasoningEffort.trim() : '',
          host: typeof body.host === 'string' ? body.host.trim() : '',
          workspace: typeof body.workspace === 'string' ? body.workspace.trim() : '',
          cwd: typeof body.cwd === 'string' ? body.cwd.trim() : '',
        });
        emitOpenSubagent({
          sessionId: parentSessionId,
          parentSessionId: res.parentSessionId,
          childId: res.childId,
          label: res.label,
          target: res.target,
          mode: res.mode,
        });
        return jsonResponse({
          ok: true,
          childId: res.childId,
          parentSessionId: res.parentSessionId,
          label: res.label,
          target: res.target,
          provider: res.provider,
          model: res.model,
          mode: res.mode,
        });
      },
    },
    {
      path: `${API_PREFIX}/btw-node/promote-link`,
      methods: ['POST'],
      handler: async (request) => {
        const body = await readJsonBody(request);
        const newSessionId = String(body.newSessionId || '').trim();
        const sourceSessionId = String(body.sourceSessionId || '').trim();
        const cleanTitle = typeof body.title === 'string' ? body.title.trim() : '';
        if (!newSessionId || !sourceSessionId) {
          return jsonResponse({ ok: false, error: '缺少 newSessionId 或 sourceSessionId' }, 400);
        }
        const srcLink = store.getLink(sourceSessionId);
        const srcBtw = subagentBridge.getBtwChildMeta(sourceSessionId);
        const srcRouteOverride = subagentBridge.getSessionRouteOverride(sourceSessionId);
        subagentBridge.registerPromotedSession(newSessionId, {
          sourceSessionId,
          sourceLink: srcLink || null,
          sourceBtwMeta: srcBtw || null,
          sourceRouteOverride: srcRouteOverride || null,
        });

        const newAgent = ctx.agents?.get?.(newSessionId);
        if (newAgent?.session) {
          if (cleanTitle) {
            try {
              ctx.get?.('sessionTitle')?.rename?.(newAgent.session, cleanTitle);
            } catch {}
          }
          if (srcBtw) inheritOriginPermissions(newAgent, srcBtw);
          const srcProvider = srcBtw?.provider || srcLink?.engine || '';
          const srcModel = srcBtw?.model || srcLink?.model || '';
          const srcEffort = srcBtw?.reasoningEffort || srcLink?.effort || srcLink?.thoughtLevel || '';
          const curModel = newAgent.model?.current?.();
          if (srcProvider && srcModel && (curModel?.provider !== srcProvider || curModel?.model !== srcModel)) {
            try {
              newAgent.model?.select?.({
                provider: srcProvider,
                model: srcModel,
                ...(srcEffort ? { reasoningEffort: srcEffort } : {}),
              });
            } catch {}
          }
        }
        return jsonResponse({
          ok: true,
          newSessionId,
          sourceSessionId,
          linked: Boolean(srcLink || srcBtw),
        });
      },
    },
  ];

  ctx.inject(['connection'], (connCtx) => {
    for (const r of routes) {
      connCtx.effect(
        () =>
          connCtx.connection.fetch.register({
            path: r.path,
            methods: r.methods,
            requestBody: 'buffered',
            fetch: async (request) => {
              if (request.method === 'POST' && !r.path.endsWith('/files/read') && !r.path.endsWith('/runtime/restart')) {
                if (!isSameOriginOrTrustedProxy(request)) {
                  return jsonResponse({ ok: false, error: 'Cross-origin request rejected' }, 403);
                }
                const ct = request.headers?.get?.('content-type') || '';
                if (ct && !/^application\/json(?:\s*;|$)/i.test(ct)) {
                  return jsonResponse({ ok: false, error: 'Unsupported Content-Type; expected application/json' }, 415);
                }
              }
              try {
                return await r.handler(request);
              } catch (err) {
                const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 400;
                logger?.warn?.(`[dsh-agent-bridge] API ${r.path} error:`, err);
                return jsonResponse({ ok: false, error: err?.message || String(err) }, status);
              }
            },
          }),
        `dsh-agent-bridge: ${r.path}`
      );
    }
  });

  logger?.info?.(
    `[dsh-multi-agent] v${PLUGIN_VERSION} mounted (dataDir=${store.dataDir}, preset=${store.getPresetId()}, hosts=${store.getHosts().length}, mounts=${store.getMounts().length})`
  );
}
