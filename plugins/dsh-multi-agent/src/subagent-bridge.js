import fs from 'node:fs';
import crypto from 'node:crypto';
import { selectMcpTools, validateMcpToolArgs } from './mcp-tools.js';
import { NativeAutomationBridge } from './native-automation-bridge.js';
import { PluginToolsBridge } from './plugin-tools-bridge.js';
import { resolveAcpModeForAgent } from './permission-bridge.js';
import { startHostClient } from './drivers/driver-runtime.js';
import {
  LOCAL_MCP_BRIDGE_SCRIPT,
  REMOTE_MCP_BRIDGE_FILENAME,
  REMOTE_PYTHON_MCP_BRIDGE_SOURCE,
  buildAcpMcpServersSpec,
  buildCodexMcpConfigSpec,
} from './subagent/mcp-scripts.js';
import {
  allocateRemoteTunnelPort,
  closeLoopbackServer,
  ensureLoopbackServerListening,
  handleBridgeHttpRequest,
  issueHostToken,
  issueSessionToken,
  removeLocalRuntimeFile,
  resolveRuntimeFilePath,
  verifyAuthHeader,
  writeLocalRuntimeFile,
} from './subagent/rpc-transport.js';
import {
  buildParentContextSnapshot,
  createBridgeUserMessage,
  extractSessionTurns,
  extractTextFromContentBlocks,
  formatBtwBackMessage,
  installParentBtwSettlementGuard,
  makeBtwLabel,
  makeSubagentLabel,
  parseBtwCommandInput,
  readChildSessionTurns,
  sanitizeSubagentName,
} from './subagent/btw-helpers.js';
import {
  buildAvailableHostsList,
  buildRouteOverrideEntry,
  getSessionRouteOverride,
  resolveRouteForSession,
  resolveSpawnRoute,
} from './subagent/route-helpers.js';

export {
  LOCAL_MCP_BRIDGE_SCRIPT,
  REMOTE_MCP_BRIDGE_FILENAME,
  REMOTE_PYTHON_MCP_BRIDGE_SOURCE,
  startHostClient,
  extractTextFromContentBlocks,
  parseBtwCommandInput,
  makeBtwLabel,
  extractSessionTurns,
  buildParentContextSnapshot,
  formatBtwBackMessage,
  sanitizeSubagentName,
};

const DEFAULT_WAIT_TIMEOUT_MS = 90 * 1000;
const MAX_WAIT_TIMEOUT_MS = 120 * 1000;

/**
 * Bridges external agents (Antigravity ACP & Codex app-server) to DSH's native
 * `ctx.subagents` runtime so a Gemini or Codex main conversation can spawn real,
 * inspectable DSH child conversations (Codex, Antigravity, or DSH native DeepSeek)
 * that appear in DSH's native header Subagent Directory (`dsh-client-ui-subagent`).
 */
export class SubagentBridge {
  constructor({
    ctx,
    store,
    authManager,
    mountManager,
    antigravity,
    codex,
    onPluginToolsChanged = null,
    logger = console,
  }) {
    this.ctx = ctx;
    this.store = store;
    this.authManager = authManager;
    this.mountManager = mountManager;
    this.antigravity = antigravity;
    this.codex = codex;
    this.logger = logger;

    this.token = crypto.randomBytes(24).toString('hex');
    this.instanceNonce = crypto.randomBytes(12).toString('hex');
    this._disposed = false;
    this._localRuntimeWritten = false;
    this.server = null;
    this.port = 0;
    this.listenPromise = null;

    this.managedChildIds = new Set(); // childIds created by this bridge (protects from blank-session sync)
    this.childLabels = new Map(); // childId -> initial durable display label
    this.sessionRouteOverrides = new Map(); // sessionId -> { hostId, mountId, cwd, label, mountTitle, isRemote }
    this.activations = new Map(); // childId -> record
    this.btwNodes = new Map(); // childId -> BTW child metadata
    this.promotedSessions = new Map(); // newStandaloneId -> { sourceSessionId, sourceLink, sourceBtwMeta, sourceRouteOverride, createdAt }
    this.guardedParents = new WeakMap(); // parentAgent -> restore()
    this.guardedParentRestorers = new Map(); // parentSessionId -> restore()
    this.remotePorts = new Map(); // `${hostId}:${engine}` -> allocated remote loopback port
    this.lastRegisteredParentByHostEngine = new Map(); // `${hostId}:${engine}` -> dshSessionId
    this.automation = new NativeAutomationBridge({
      ctx,
      store,
      subagentBridge: this,
      logger,
    });
    this.pluginTools = new PluginToolsBridge({
      ctx,
      store,
      logger,
      onToolsChanged: onPluginToolsChanged,
    });
  }

  /**
   * Suppress DSH's automatic `subagent-settled` / `subagent-report` wakeups on
   * the parent agent ONLY when the sender is a `[BTW]` child node.
   * This guarantees multi-turn follow-ups inside a right-sidebar `[BTW]` tab
   * never pollute or trigger turns in the main conversation unless the user
   * explicitly clicks "填入原对话" / "直接发回" or runs `/btw-back`.
   * Normal (non-BTW) subagents are completely unaffected.
   */
  installParentBtwSettlementGuard(parentAgent) {
    installParentBtwSettlementGuard({
      parentAgent,
      guardedParents: this.guardedParents,
      guardedParentRestorers: this.guardedParentRestorers,
      isBtwChild: (senderId) => this.isBtwChild(senderId),
    });
  }

  getRemoteMcpBridgeSource() {
    return REMOTE_PYTHON_MCP_BRIDGE_SOURCE;
  }

  isEnabled() {
    const cfg = typeof this.store?.getSubagentsConfig === 'function'
      ? this.store.getSubagentsConfig()
      : { enabled: true };
    return cfg.enabled !== false;
  }

  getCapabilities() {
    return {
      subagents: Boolean(this._getSubagentsService()?.getProvider?.('spawn')),
      ...this.automation.getCapabilities(),
      ...this.pluginTools.getCapabilities(),
    };
  }

  getEnabledMcpTools() {
    if (this._disposed) return [];
    const supported = this.getCapabilities();
    const automation = this.store?.getAutomationConfig?.().enabled === true;
    const base = selectMcpTools({
      subagents: this.isEnabled() && supported.subagents,
      schedule: automation && supported.schedule,
      jobs: automation && supported.jobs,
    });
    const pluginTools = this.pluginTools?.getEnabledMcpTools?.() || [];
    return pluginTools.length > 0 ? [...base, ...pluginTools] : base;
  }

  getBridgedPluginToolNames() {
    if (this._disposed) return new Set();
    return this.pluginTools?.getBridgedToolNamesSet?.() || new Set();
  }

  hasEnabledMcpTools() {
    return this.getEnabledMcpTools().length > 0;
  }

  canSpawnNativeBtw() {
    const svc = this._getSubagentsService();
    return Boolean(this.isEnabled() && svc && typeof svc.startActivation === 'function' && svc.getProvider?.('spawn'));
  }

  _anyExternalEngineEnabled() {
    return Boolean(this.codex?.isEnabled?.() || this.antigravity?.isEnabled?.());
  }

  _resolveConfiguredMaxDepth(subagentsSvc = this._getSubagentsService()) {
    if (!subagentsSvc || typeof subagentsSvc.resolveMaxDepth !== 'function') {
      return 1;
    }
    try {
      const raw = subagentsSvc.resolveMaxDepth();
      if (raw === undefined || raw === null) return undefined;
      const n = Number(raw);
      return Number.isInteger(n) && n >= 0 ? n : 1;
    } catch (err) {
      this.logger?.warn?.(`[dsh-agent-bridge] subagents.resolveMaxDepth() failed: ${err?.message || err}`);
      return 1;
    }
  }

  _isAtMaxDelegationDepth(agent, sessionId) {
    const maxDepth = this._resolveConfiguredMaxDepth();
    if (maxDepth === undefined) return false;
    if (maxDepth === 0) return true;
    const headerDepth = Number(agent?.session?.header?.delegationDepth);
    const runtimeDepth = Number(agent?.options?.subagentDepth);
    const knownMax = Math.max(
      Number.isFinite(headerDepth) && headerDepth > 0 ? headerDepth : 0,
      Number.isFinite(runtimeDepth) && runtimeDepth > 0 ? runtimeDepth : 0
    );
    const effectiveDepth = knownMax > 0
      ? knownMax
      : (this.isChildSession(agent, sessionId) ? 1 : 0);
    return effectiveDepth >= maxDepth;
  }

  _isNativeBridgeGloballyEligible() {
    if (this._disposed || !this.canSpawnNativeBtw() || !this._anyExternalEngineEnabled()) {
      return false;
    }
    const maxDepth = this._resolveConfiguredMaxDepth();
    return maxDepth === undefined || maxDepth > 0;
  }

  _isEligibleForNativeTools(scope) {
    if (!this._isNativeBridgeGloballyEligible()) {
      return false;
    }
    if (scope === undefined) return true;
    const agent = scope?.agent ?? scope;
    const provider = String(scope?.modelSelection?.provider || agent?.model?.current?.()?.provider || '').trim();
    if (provider && this._getExternalProviders().has(provider)) {
      return false;
    }
    const sid = String(agent?.id || agent?.session?.id || '').trim();
    if (sid && this.isBtwChild(sid)) {
      return false;
    }
    if (this._isAtMaxDelegationDepth(agent, sid)) {
      return false;
    }
    return true;
  }

  /**
   * Expose the 5 cross-engine/cross-host subagent tools on DSH's native `ctx.tools`
   * registry via DSH 0.3 `tools.include()` per-scope lookup so native presets
   * (`standard`, `ptc`, `minimal`, `cordis`, etc.) have the exact same delegation
   * capabilities as external MCP callers (`codex` / `antigravity`).
   *
   * Per-scope filtering guarantees:
   *  - external providers (`codex`, `antigravity`) never receive duplicate schemas;
   *  - toggling `subagents.enabled` or engine toggles takes effect immediately;
   *  - `[BTW]` branches and agents at/beyond `maxDepth` (including `maxDepth=0`) do not see them;
   *  - `dsh_schedule` / `dsh_job` are intentionally omitted so native preset tool
   *    budgets stay untouched.
   */
  registerNativeTools(toolsService) {
    if (!toolsService || (typeof toolsService.include !== 'function' && typeof toolsService.register !== 'function')) {
      return { definitions: new Map(), dispose: () => {} };
    }
    const nativeToolSpecs = selectMcpTools({ subagents: true, schedule: false, jobs: false });
    const disposers = [];
    const definitions = new Map();

    const toLosslessJson = (value) => JSON.parse(JSON.stringify(value));
    const isConcurrencySafeByName = (toolName) => toolName !== 'dsh_send_subagent_message';

    for (const tool of nativeToolSpecs) {
      const parameters = toLosslessJson(tool.inputSchema);
      const definition = {
        name: tool.name,
        description: tool.description,
        parameters,
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        isConcurrencySafe: () => isConcurrencySafeByName(tool.name),
        execute: async (args, exec) => {
          const signal = exec?.signal || null;
          signal?.throwIfAborted?.();
          const parent = exec?.agent || null;
          const parentSessionId = String(parent?.id || parent?.session?.id || '').trim();
          if (!parentSessionId) {
            throw new Error(`${tool.name} requires a calling agent`);
          }
          const normalizedArgs = args === undefined || args === null ? {} : args;
          if (!validateMcpToolArgs(tool, normalizedArgs)) {
            throw new Error(`Invalid arguments for ${tool.name}`);
          }
          let result;
          if (tool.name === 'dsh_list_targets') {
            result = await this.listTargets(parentSessionId);
          } else if (tool.name === 'dsh_spawn_subagent') {
            result = await this.spawnSubagent(parentSessionId, normalizedArgs, { signal });
          } else if (tool.name === 'dsh_wait_subagent') {
            result = await this.waitSubagents(parentSessionId, normalizedArgs, { signal });
          } else if (tool.name === 'dsh_send_subagent_message') {
            result = await this.sendSubagentMessage(parentSessionId, normalizedArgs, { signal });
          } else if (tool.name === 'dsh_list_subagents') {
            result = this.listSubagents(parentSessionId);
          } else {
            throw new Error(`Unsupported bridge tool: ${tool.name}`);
          }
          signal?.throwIfAborted?.();
          if (result && result.ok === false) {
            const detail = result.error || result.diagnostic || `${tool.name} failed`;
            const suffix = result.childId ? ` (childId=${result.childId})` : '';
            throw new Error(`${detail}${suffix}`);
          }
          return toLosslessJson(result && typeof result === 'object' ? result : { ok: true, value: result ?? null });
        },
      };
      definitions.set(tool.name, definition);
    }

    const allDefs = [...definitions.values()];
    if (typeof toolsService.include === 'function') {
      const scopedRegistry = {
        get: (name, scope) => {
          if (!this._isEligibleForNativeTools(scope)) return undefined;
          return definitions.get(name);
        },
        getAll: (scope) => {
          if (!this._isEligibleForNativeTools(scope)) return [];
          return allDefs;
        },
      };
      try {
        const unregister = toolsService.include(scopedRegistry);
        if (typeof unregister === 'function') disposers.push(unregister);
      } catch (err) {
        this.logger?.warn?.(`[dsh-agent-bridge] failed to include native bridge tool registry: ${err?.message || err}`);
      }
    } else {
      for (const definition of allDefs) {
        try {
          const unregister = toolsService.register(definition);
          if (typeof unregister === 'function') disposers.push(unregister);
        } catch (err) {
          this.logger?.warn?.(`[dsh-agent-bridge] failed to register native tool ${definition.name}: ${err?.message || err}`);
        }
      }
    }

    return {
      definitions,
      dispose: () => {
        for (const fn of disposers.splice(0).reverse()) {
          try { fn(); } catch {}
        }
        definitions.clear();
      },
    };
  }

  getNativeToolPromptGuidance() {
    return (
      'Use `dsh_list_targets` and `dsh_spawn_subagent` to delegate tasks to external agent engines '
      + '(`codex`, `antigravity`), local DSH models (`dsh`), or configured SSH remote hosts '
      + '(`host`, `workspace`, or `cwd`). A child with `host`/`workspace` already executes directly '
      + 'inside that host and cwd, so write local commands/paths without telling it to `ssh` there. '
      + 'Children start asynchronously (`wait=false`) and DSH automatically wakes this conversation '
      + 'when each finishes — do not poll; inspect or follow up with `dsh_list_subagents` / '
      + '`dsh_send_subagent_message` (or native `list_agents` / `send_message`).'
    );
  }

  _findOwnedActivation(parentSessionId, idOrName) {
    const pid = String(parentSessionId || '').trim();
    const key = String(idOrName || '').trim();
    if (!pid || !key) return null;
    const direct = this.activations.get(key);
    if (direct && direct.parentSessionId === pid) return direct;
    for (const rec of this.activations.values()) {
      if (rec.parentSessionId === pid && rec.name === key) return rec;
    }
    return null;
  }

  isManagedChild(sessionId) {
    return Boolean(sessionId && this.managedChildIds.has(String(sessionId)));
  }

  getManagedChildLabel(sessionId) {
    const sid = String(sessionId || '');
    if (!sid) return '';
    return this.childLabels.get(sid) || this.activations.get(sid)?.label || this.btwNodes.get(sid)?.label || '';
  }

  getSessionRouteOverride(sessionId) {
    return getSessionRouteOverride({
      sessionId,
      sessionRouteOverrides: this.sessionRouteOverrides,
      store: this.store,
    });
  }

  /**
   * Resolve the effective execution route (host + cwd) for a DSH session.
   * Respects cross-host subagent / promoted-session route overrides first
   * (both live in-memory and persisted in `store.links`), falling back to
   * `mountManager.resolveRouteForCwd(rawCwd)` for standard same-host sessions.
   */
  resolveRouteForSession(dshSessionId, rawCwd) {
    return resolveRouteForSession({
      dshSessionId,
      rawCwd,
      sessionRouteOverrides: this.sessionRouteOverrides,
      promotedSessions: this.promotedSessions,
      store: this.store,
      mountManager: this.mountManager,
    });
  }

  isBtwChild(sessionId) {
    const sid = String(sessionId || '');
    if (!sid) return false;
    if (this.btwNodes.has(sid)) return true;
    try {
      return this.store?.getLink?.(sid)?.role === 'btw';
    } catch {
      return false;
    }
  }

  getBtwChildMeta(sessionId) {
    const sid = String(sessionId || '');
    if (!sid) return null;
    const live = this.btwNodes.get(sid);
    if (live) return live;
    try {
      const link = this.store?.getLink?.(sid);
      if (link && link.role === 'btw') {
        return {
          childId: sid,
          parentSessionId: String(link.parentSessionId || ''),
          target: link.engine === 'codex' ? 'codex' : link.engine === 'antigravity' ? 'antigravity' : 'dsh',
          provider: link.engine || '',
          model: link.model || '',
          label: link.btwLabel || '[BTW]',
          question: link.btwQuestion || '',
          forkedFromParentThread: Boolean(link.forkedFromParentThread),
          parentContextText: '',
          syncedParentMsgCount: Number(link.syncedParentMsgCount || 0),
        };
      }
    } catch {}
    return null;
  }

  registerPromotedSession(newSessionId, info = {}) {
    const sid = String(newSessionId || '');
    if (!sid) return;
    this.promotedSessions.set(sid, {
      ...info,
      createdAt: Date.now(),
    });
  }

  getPromotedSession(newSessionId) {
    return this.promotedSessions.get(String(newSessionId || '')) || null;
  }

  consumePromotedSession(newSessionId) {
    const sid = String(newSessionId || '');
    const rec = this.promotedSessions.get(sid) || null;
    if (rec) this.promotedSessions.delete(sid);
    return rec;
  }

  isChildSession(agent, sessionId) {
    if (this.isManagedChild(sessionId) || this.isBtwChild(sessionId)) return true;
    const origin = agent?.session?.header?.origin;
    if (origin === 'subagent') return true;
    const depth = Number(agent?.session?.header?.delegationDepth ?? agent?.options?.subagentDepth ?? 0);
    return depth > 0;
  }

  getRemoteTunnelPort(hostId, engine = 'antigravity', { rotate = false } = {}) {
    return allocateRemoteTunnelPort(this.remotePorts, this.token, hostId, engine, { rotate });
  }

  rotateRemoteTunnelPort(hostId, engine = 'antigravity') {
    return this.getRemoteTunnelPort(hostId, engine, { rotate: true });
  }

  _getRuntimeFilePath() {
    return resolveRuntimeFilePath(this.store);
  }

  _writeLocalRuntimeFile() {
    if (this._disposed || this.port <= 0) return '';
    const runtimeFile = this._getRuntimeFilePath();
    const ok = writeLocalRuntimeFile({
      runtimeFile,
      url: this.getLocalUrl(),
      token: this.token,
      instanceNonce: this.instanceNonce,
      logger: this.logger,
    });
    if (ok) this._localRuntimeWritten = true;
    return runtimeFile;
  }

  _ensureLocalRuntimeFile() {
    const runtimeFile = this._getRuntimeFilePath();
    if (!this._localRuntimeWritten || !fs.existsSync(runtimeFile)) {
      return this._writeLocalRuntimeFile();
    }
    return runtimeFile;
  }

  _removeLocalRuntimeFile() {
    const runtimeFile = this._getRuntimeFilePath();
    this._localRuntimeWritten = false;
    removeLocalRuntimeFile({ runtimeFile, instanceNonce: this.instanceNonce });
  }

  issueHostToken(hostId) {
    return issueHostToken(this.token, hostId);
  }

  getRemoteBridgeRuntime(hostId, engine = 'antigravity') {
    if (!hostId || hostId === 'local' || this.port <= 0) return null;
    const remotePort = this.getRemoteTunnelPort(hostId, engine);
    if (!remotePort) return null;
    return {
      url: `http://127.0.0.1:${remotePort}`,
      token: this.issueHostToken(hostId),
    };
  }

  issueSessionToken(parentSessionId, hostId = 'local') {
    return issueSessionToken(this.token, parentSessionId, hostId);
  }

  _verifyAuthHeader(authHeader) {
    return verifyAuthHeader(this.token, authHeader);
  }

  _resolveSharedMcpParentSession({ parentEngine = '', hostId = 'local', action = '', args = {} } = {}) {
    const engine = String(parentEngine || '').trim().toLowerCase();
    const hid = String(hostId || 'local').trim() || 'local';

    if (!engine || engine === 'antigravity') {
      const fromAg = this.antigravity?.resolveActiveToolParentSession?.({ hostId: hid, action, args });
      if (fromAg) return fromAg;
    }
    if (!engine || engine === 'codex') {
      const activeCodex = this.codex?.activeTurns;
      if (activeCodex instanceof Map && activeCodex.size > 0) {
        const matches = [...activeCodex.values()]
          .filter(
            (t) =>
              (!hid || !t.hostId || t.hostId === hid) &&
              t.dshSessionId &&
              !t.signal?.aborted &&
              !this.isChildSession(null, t.dshSessionId)
          )
          .map((t) => String(t.dshSessionId));
        const unique = [...new Set(matches)];
        if (unique.length === 1) return unique[0];
        if (unique.length > 1) return '';
      }
    }

    // Only allow `lastRegisteredParentByHostEngine` fallback for mock drivers in unit tests
    // that do not expose a live `activeTurns` Map. Real drivers fail closed so a cancelled
    // session's in-flight MCP call can never be misattributed to a different session.
    const targetIsAg = !engine || engine === 'antigravity';
    const targetIsCx = !engine || engine === 'codex';
    const hasRealActiveTracker =
      (targetIsAg && this.antigravity?.activeTurns instanceof Map) ||
      (targetIsCx && this.codex?.activeTurns instanceof Map);
    if (!hasRealActiveTracker) {
      const candidate =
        this.lastRegisteredParentByHostEngine.get(`${hid}:${engine || 'antigravity'}`) ||
        this.lastRegisteredParentByHostEngine.get(`${hid}:antigravity`) ||
        '';
      if (candidate) {
        const liveAgent = this.ctx?.agents?.get?.(candidate);
        if (liveAgent && !this.isChildSession(liveAgent, candidate)) {
          return candidate;
        }
      }
    }
    return '';
  }

  async _resolveSharedMcpParentSessionAsync({ parentEngine = '', hostId = 'local', action = '', args = {} } = {}) {
    const syncHit = this._resolveSharedMcpParentSession({ parentEngine, hostId, action, args });
    if (syncHit) return syncHit;

    const engine = String(parentEngine || '').trim().toLowerCase();
    const hid = String(hostId || 'local').trim() || 'local';
    if ((!engine || engine === 'antigravity') && typeof this.antigravity?.waitForActiveToolParentSession === 'function') {
      const asyncHit = await this.antigravity.waitForActiveToolParentSession({
        hostId: hid,
        action,
        args,
        timeoutMs: 350,
      });
      if (asyncHit) return asyncHit;
    }
    return '';
  }

  ensureListening() {
    return ensureLoopbackServerListening(this);
  }

  getLocalUrl() {
    return this.port > 0 ? `http://127.0.0.1:${this.port}` : '';
  }

  async getAcpMcpServers({ host, dshSessionId, agent, parentEngine = 'antigravity', authDir = '' } = {}) {
    if (!this.hasEnabledMcpTools()) return [];
    if (!dshSessionId || this.isChildSession(agent, dshSessionId)) return [];

    try {
      await this.ensureListening();
    } catch (err) {
      this.logger?.warn?.('[dsh-agent-bridge] Failed to start SubagentBridge loopback server:', err);
      return [];
    }

    if (!this.hasEnabledMcpTools()) return [];
    const hostId = String(host?.id || 'local');
    this.lastRegisteredParentByHostEngine.set(`${hostId}:${parentEngine}`, String(dshSessionId));
    return buildAcpMcpServersSpec({
      host,
      parentEngine,
      hostId,
      authDir,
      ensureLocalRuntimeFile: () => this._ensureLocalRuntimeFile(),
    });
  }

  async getCodexMcpConfig({ host, dshSessionId, agent, parentEngine = 'codex', authDir = '' } = {}) {
    if (!this.hasEnabledMcpTools()) return null;
    if (!dshSessionId || this.isChildSession(agent, dshSessionId)) return null;

    try {
      await this.ensureListening();
    } catch {
      return null;
    }

    if (!this.hasEnabledMcpTools()) return null;
    const hostId = String(host?.id || 'local');
    return buildCodexMcpConfigSpec({
      host,
      dshSessionId,
      parentEngine,
      hostId,
      authDir,
      sessionToken: this.issueSessionToken(dshSessionId, hostId),
      ensureLocalRuntimeFile: () => this._ensureLocalRuntimeFile(),
    });
  }

  _handleHttpRequest(req, res) {
    return handleBridgeHttpRequest(this, req, res);
  }

  _getCtxService(name) {
    return typeof this.ctx?.get === 'function' ? this.ctx.get(name) : this.ctx?.[name];
  }

  _getSubagentsService() {
    return this._getCtxService('subagents') ?? null;
  }

  _getExternalProviders() {
    return new Set(['antigravity', 'codex']);
  }

  async _listStandardPresets() {
    const preferredExtId = this.store.getPresetId();
    const presetsSvc = this._getCtxService('agentPresets');
    let list = [];
    if (typeof presetsSvc?.list === 'function') {
      try {
        const raw = await presetsSvc.list();
        if (Array.isArray(raw)) list = raw;
        else if (raw && typeof raw[Symbol.iterator] === 'function') list = [...raw];
      } catch {}
    }
    const nonRetired = list.filter((p) => p?.id && p.id !== 'external-agent');
    const codingPresets = nonRetired.filter((p) => p.id !== 'chat');
    const standard = codingPresets.length > 0 ? codingPresets : nonRetired;
    const defaultStandard = standard.find((p) => p.id === 'standard')
      || standard.find((p) => p.id === 'default')
      || standard[0]
      || null;
    // External CLI children (Codex / Antigravity) bring their own CLI tools and do not need DSH
    // local file/shell/skill plugins: prefer DSH's lightweight built-in `chat` preset (or any
    // explicitly configured existing preset), falling back to `defaultStandard` if absent.
    const extPreset = (preferredExtId && list.find((p) => p?.id === preferredExtId))
      || list.find((p) => p?.id === 'chat')
      || defaultStandard;
    const extId = extPreset?.id || preferredExtId || 'chat';
    return { extId, all: list, standard, defaultStandard };
  }

  async _listNativeDshModels() {
    const ext = this._getExternalProviders();
    const llm = this._getCtxService('llm');
    if (!llm || typeof llm.listModels !== 'function') return [];
    const out = [];

    // DSH LlmRuntime requires listing registered providers first, then querying listModels(providerId).
    if (typeof llm.listProviders === 'function') {
      try {
        const providers = llm.listProviders() || [];
        for (const p of providers) {
          const pid = typeof p === 'string' ? p : p?.id;
          if (!pid || ext.has(pid)) continue;
          try {
            const models = await llm.listModels(pid);
            if (Array.isArray(models)) {
              for (const m of models) {
                if (m?.provider && !ext.has(m.provider)) out.push(m);
              }
            }
          } catch {}
        }
        return out;
      } catch {}
    }

    // Fallback for test mocks where listModels() returns all models without a provider arg
    try {
      const all = await llm.listModels();
      if (Array.isArray(all)) {
        return all.filter((m) => m?.provider && !ext.has(m.provider));
      }
    } catch {}
    return out;
  }

  _buildAvailableHostsList(currentHostId, { spawnAvailable, codexEnabled, agEnabled, hasNativeModels }) {
    return buildAvailableHostsList({
      currentHostId,
      store: this.store,
      authManager: this.authManager,
      spawnAvailable,
      codexEnabled,
      agEnabled,
      hasNativeModels,
    });
  }

  _resolveSpawnRoute(parentRoute, args = {}) {
    return resolveSpawnRoute({
      parentRoute,
      args,
      store: this.store,
      mountManager: this.mountManager,
      workspaceRegistry: this._getCtxService('workspaceRegistry') ?? this.mountManager?.workspaceRegistry,
    });
  }

  _formatNativeTargetTag(picked) {
    if (!picked) return 'DSH';
    const provider = String(picked.provider || '').trim();
    const id = String(picked.id || '').trim();
    if (/deepseek/i.test(provider) || /^deepseek/i.test(id)) {
      return 'DeepSeek';
    }
    const name = String(picked.name || '').trim();
    if (name) return name;
    const llm = this._getCtxService('llm');
    try {
      const providers = typeof llm?.listProviders === 'function' ? llm.listProviders() || [] : [];
      const info = providers.find((p) => (typeof p === 'string' ? p : p?.id) === provider);
      if (info && typeof info === 'object' && typeof info.name === 'string' && info.name.trim()) {
        return info.name.trim();
      }
    } catch {}
    return id || provider || 'DSH';
  }

  _resolveNativeModelPolicy(nativeModels, { ignoreAllowed = false } = {}) {
    const ext = this._getExternalProviders();
    const selSvc = this._getCtxService('subagentModelSelection');
    let allowedRoutes;
    let settingsError = '';
    if (!ignoreAllowed && typeof selSvc?.allowedRoutes === 'function') {
      try {
        allowedRoutes = selSvc.allowedRoutes();
      } catch (err) {
        settingsError = err?.message || String(err);
        allowedRoutes = [];
      }
    }
    let defaultRoute;
    if (typeof selSvc?.defaultRoute === 'function') {
      try {
        defaultRoute = selSvc.defaultRoute();
      } catch {}
    }

    let restricted = Array.isArray(allowedRoutes);
    let pool = restricted
      ? nativeModels.filter((m) => allowedRoutes.some((r) => r?.provider === m.provider && r?.model === m.id))
      : nativeModels;

    let defaultPicked = null;
    if (defaultRoute?.provider && defaultRoute?.model && !ext.has(defaultRoute.provider)) {
      defaultPicked = pool.find((m) => m.provider === defaultRoute.provider && m.id === defaultRoute.model) || null;
      // When DSH model selection is OFF (`allowedRoutes() === undefined`) but a default subagent route
      // is explicitly pinned, enforce that pinned default so callers cannot override it arbitrarily.
      if (!ignoreAllowed && !restricted && defaultPicked) {
        restricted = true;
        pool = [defaultPicked];
      }
    }
    if (!defaultPicked && !restricted) {
      const defSel = this._getCtxService('agentDefaultModel')?.currentSelection?.();
      if (defSel?.provider && !ext.has(defSel.provider)) {
        defaultPicked = pool.find((m) => m.provider === defSel.provider && m.id === defSel.model) || null;
      }
    }
    if (!defaultPicked && pool.length > 0) {
      defaultPicked = restricted
        ? pool[0]
        : (pool.find((m) => /deepseek-chat/i.test(m.id))
          || pool.find((m) => /deepseek/i.test(m.provider))
          || pool[0]);
    }

    return { pool, restricted, defaultPicked, settingsError };
  }

  _matchNativeModel(pool, reqModel, { exactOnly = false } = {}) {
    const req = String(reqModel || '').trim().toLowerCase();
    if (!req) return null;
    const exact = pool.find((m) => String(m.id || '').toLowerCase() === req)
      || pool.find((m) => `${String(m.provider || '').toLowerCase()}/${String(m.id || '').toLowerCase()}` === req)
      || pool.find((m) => String(m.name || '').toLowerCase() === req)
      || null;
    if (exact || exactOnly) return exact;
    return pool.find((m) => String(m.id || '').toLowerCase().includes(req))
      || pool.find((m) => String(m.name || '').toLowerCase().includes(req))
      || pool.find((m) => String(m.provider || '').toLowerCase().includes(req))
      || null;
  }

  async listTargets(parentSessionId) {
    const parent = parentSessionId ? this.ctx?.agents?.get?.(parentSessionId) : null;
    const rawCwd = parent?.session?.header?.cwd || '';
    const route = rawCwd
      ? this.resolveRouteForSession(parentSessionId, rawCwd)
      : { ok: true, isRemote: false, hostId: 'local', host: this.store.getLocalHost(), cwd: '', label: 'Local' };

    const host = route.ok ? route.host : this.store.getLocalHost();
    const { extId, standard, defaultStandard } = await this._listStandardPresets();
    const nativeModels = await this._listNativeDshModels();
    const nativePolicy = this._resolveNativeModelPolicy(nativeModels);
    const subagentsSvc = this._getSubagentsService();
    const configuredMaxDepth = this._resolveConfiguredMaxDepth(subagentsSvc);
    const depthBlocked = this._isAtMaxDelegationDepth(parent, parentSessionId);
    const spawnAvailable = Boolean(subagentsSvc && subagentsSvc.getProvider?.('spawn')) && !depthBlocked;
    const spawnUnavailableReason = depthBlocked
      ? `Delegation depth limit reached (maxDepth=${configuredMaxDepth})`
      : 'DSH ctx.subagents spawn provider unavailable';

    const targets = [];

    // 1. Codex
    const codexEnabled = Boolean(this.codex?.isEnabled?.());
    const codexAuthed = Boolean(host && this.authManager?.isAuthorizedForRun?.(host, 'codex'));
    targets.push({
      target: 'codex',
      available: spawnAvailable && codexEnabled && codexAuthed,
      reason: !spawnAvailable
        ? spawnUnavailableReason
        : !codexEnabled
          ? 'Codex engine disabled in settings'
          : !codexAuthed
            ? `Codex not logged in on host ${route.label || host?.name || 'Local'}`
            : 'ready',
      hostExecution: route.isRemote ? `remote SSH (${route.label}, cwd=${route.cwd})` : `local (${route.cwd || 'workspace'})`,
      preset: extId,
      defaultModel: this.codex?.getDefaultSelection?.()?.model || 'gpt-6.2-sol',
      defaultEffort: this.codex?.getDefaultSelection?.()?.reasoningEffort || 'low',
      models: codexEnabled ? ((this.codex?.getVisibleCatalog?.() || this.codex?.getGroupedCatalog?.()) || []).map((m) => m.id) : [],
    });

    // 2. DSH native (DeepSeek / configured DSH providers, respecting subagentModelSelection)
    targets.push({
      target: 'dsh',
      available: spawnAvailable && nativePolicy.pool.length > 0 && !nativePolicy.settingsError,
      reason: !spawnAvailable
        ? spawnUnavailableReason
        : nativePolicy.settingsError
          ? nativePolicy.settingsError
          : nativePolicy.pool.length === 0
            ? (nativePolicy.restricted
                ? 'No allowed DSH native models match subagentModelSelection settings'
                : 'No DSH native LLM models (e.g. DeepSeek) currently configured')
            : 'ready',
      hostExecution: route.isRemote
        ? 'local DSH host (NOTE: parent workspace is a remote SSH mount, so DSH native tools cannot read remote SSH files directly — use target="dsh" for text analysis, summarization, translation, or second opinions; use target="codex" or target="antigravity" for remote files/commands!)'
        : `local (${route.cwd || 'workspace'}) with full native DSH tools`,
      defaultPreset: defaultStandard?.id || null,
      defaultModel: nativePolicy.defaultPicked
        ? { provider: nativePolicy.defaultPicked.provider, model: nativePolicy.defaultPicked.id, name: nativePolicy.defaultPicked.name || nativePolicy.defaultPicked.id }
        : null,
      presets: standard.map((p) => ({ id: p.id, name: p.name || p.id })),
      models: nativePolicy.pool.map((m) => ({ provider: m.provider, model: m.id, name: m.name || m.id })),
    });

    // 3. Antigravity
    const agEnabled = Boolean(this.antigravity?.isEnabled?.());
    const agAuthed = Boolean(host && this.authManager?.isAuthorizedForRun?.(host, 'antigravity'));
    targets.push({
      target: 'antigravity',
      available: spawnAvailable && agEnabled && agAuthed,
      reason: !spawnAvailable
        ? spawnUnavailableReason
        : !agEnabled
          ? 'Antigravity engine disabled in settings'
          : !agAuthed
            ? `Antigravity not logged in on host ${route.label || host?.name || 'Local'}`
            : 'ready',
      hostExecution: route.isRemote ? `remote SSH (${route.label}, cwd=${route.cwd})` : `local (${route.cwd || 'workspace'})`,
      preset: extId,
      defaultModel: this.antigravity?.getDefaultSelection?.()?.model || 'gemini-4-neon',
      defaultEffort: this.antigravity?.getDefaultSelection?.()?.reasoningEffort || 'high',
      models: agEnabled ? ((this.antigravity?.getVisibleCatalog?.() || this.antigravity?.getGroupedCatalog?.()) || []).map((m) => m.id) : [],
    });

    const availableHosts = this._buildAvailableHostsList(route.hostId || host?.id || 'local', {
      spawnAvailable,
      codexEnabled,
      agEnabled,
      hasNativeModels: nativePolicy.pool.length > 0 && !nativePolicy.settingsError,
    });
    const hasOtherHost = availableHosts.some((h) => !h.isCurrent);

    return {
      ok: true,
      parentSessionId: parentSessionId || null,
      workspace: {
        isRemote: Boolean(route.isRemote),
        hostId: route.hostId || host?.id || 'local',
        hostLabel: route.label || host?.name || 'Local',
        cwd: route.cwd || rawCwd || '',
      },
      targets,
      availableHosts,
      ...(hasOtherHost
        ? {
            crossHostHint:
              "To spawn a cross-host child conversation directly under this conversation's Tasks tree on another machine, pass workspace='<mount title or mountId>' or host='<hostName or hostId>' (plus optional cwd) to dsh_spawn_subagent with target='codex' or target='antigravity'.",
          }
        : {}),
    };
  }

  async _resolveTargetSpec(target, args, route, { ignoreAllowed = false } = {}) {
    const { extId, standard, defaultStandard } = await this._listStandardPresets();
    const host = route.host;

    if (target === 'codex') {
      if (!this.codex?.isEnabled?.()) {
        throw new Error('Codex 引擎未启用，请先在「设置 → 外部 Agent」中开启 Codex。');
      }
      if (!this.authManager?.isAuthorizedForRun?.(host, 'codex')) {
        throw new Error(`主机「${route.label}」尚未登录 Codex，请先在「设置 → 外部 Agent」完成登录。`);
      }
      const def = this.codex.getDefaultSelection();
      const sel = this.codex.resolveCodexModelSelection(
        (typeof args.model === 'string' && args.model.trim()) || def.model,
        (typeof args.reasoning_effort === 'string' && args.reasoning_effort.trim()) || def.reasoningEffort
      );
      return {
        agentPreset: extId,
        displayTag: 'Codex',
        agentOptions: {
          provider: 'codex',
          model: sel.model,
          ...(sel.effort ? { reasoningEffort: sel.effort } : {}),
        },
      };
    }

    if (target === 'antigravity') {
      if (!this.antigravity?.isEnabled?.()) {
        throw new Error('Antigravity 引擎未启用，请先在「设置 → 外部 Agent」中开启 Antigravity。');
      }
      if (!this.authManager?.isAuthorizedForRun?.(host, 'antigravity')) {
        throw new Error(`主机「${route.label}」尚未登录 Antigravity，请先在「设置 → 外部 Agent」完成登录。`);
      }
      const def = this.antigravity.getDefaultSelection();
      const sel = this.antigravity.resolveAcpModelSelection(
        (typeof args.model === 'string' && args.model.trim()) || def.model,
        (typeof args.reasoning_effort === 'string' && args.reasoning_effort.trim()) || def.reasoningEffort
      );
      const resolvedModel = String(sel?.baseModel || sel?.baseModelId || sel?.compositeModelId || def.model || '').trim();
      if (!resolvedModel) {
        throw new Error('无法解析 Antigravity 目标模型，请检查模型名称后重试。');
      }
      return {
        agentPreset: extId,
        displayTag: 'Antigravity',
        agentOptions: {
          provider: 'antigravity',
          model: resolvedModel,
          ...(sel?.thoughtLevel ? { reasoningEffort: sel.thoughtLevel } : {}),
        },
      };
    }

    // target === 'dsh' (DSH native standard preset, respecting subagentModelSelection)
    const nativeModels = await this._listNativeDshModels();
    if (nativeModels.length === 0) {
      throw new Error('当前 DSH 中未发现可用的原生模型（如 DeepSeek），请先在 DSH「账号与余额 / 模型」中完成登录或配置。');
    }

    const policy = this._resolveNativeModelPolicy(nativeModels, { ignoreAllowed });
    if (policy.settingsError) {
      throw new Error(`DSH 子模型设置无效：${policy.settingsError}`);
    }
    if (policy.pool.length === 0) {
      throw new Error('当前 DSH 子模型白名单（subagentModelSelection）中没有可用的原生模型，请在 DSH 子智能体设置中检查允许的模型列表。');
    }

    const reqModel = typeof args.model === 'string' ? args.model.trim() : '';
    let picked = null;
    if (reqModel) {
      picked = this._matchNativeModel(policy.pool, reqModel, { exactOnly: policy.restricted });
      if (!picked && policy.restricted) {
        const allowedList = policy.pool.map((m) => `${m.provider}/${m.id}`).join(', ');
        throw new Error(`模型「${reqModel}」不在 DSH 子智能体允许的模型列表中（允许：${allowedList}）。`);
      }
    }
    if (!picked) {
      picked = policy.defaultPicked || policy.pool[0];
    }

    const reqPreset = typeof args.preset === 'string' ? args.preset.trim() : '';
    let agentPreset = defaultStandard?.id || undefined;
    if (reqPreset) {
      const matched = standard.find((p) => p.id === reqPreset);
      if (matched) agentPreset = matched.id;
    }

    const effort = typeof args.reasoning_effort === 'string' && args.reasoning_effort.trim()
      ? args.reasoning_effort.trim()
      : undefined;

    return {
      agentPreset,
      displayTag: this._formatNativeTargetTag(picked),
      agentOptions: {
        provider: picked.provider,
        model: picked.id,
        // Explicitly clear inherited external reasoningEffort unless requested
        reasoningEffort: effort,
      },
    };
  }

  async spawnSubagent(parentSessionId, args = {}, { signal = null } = {}) {
    const requestStartedAt = Date.now();
    signal?.throwIfAborted?.();
    if (!this.isEnabled()) {
      throw new Error('跨引擎子对话桥接已在「设置 → 外部 Agent」中关闭。');
    }
    const parent = parentSessionId ? this.ctx?.agents?.get?.(parentSessionId) : null;
    if (!parent) {
      throw new Error(`未找到活跃的父会话：${parentSessionId || '(空)'}`);
    }

    if (resolveAcpModeForAgent(this.ctx, parent).mode === 'plan') {
      throw new Error('当前会话处于 Plan / 只读模式，无法创建子对话。');
    }
    const subagentsSvc = this._getSubagentsService();
    if (!subagentsSvc || !subagentsSvc.getProvider?.('spawn')) {
      throw new Error('当前 DSH 实例未启用原生 subagents (spawn) 服务。');
    }
    const rawTarget = String(args.target || '').trim().toLowerCase();
    const target = rawTarget === 'deepseek' ? 'dsh' : rawTarget;
    if (target !== 'codex' && target !== 'dsh' && target !== 'antigravity') {
      throw new Error(`不支持的 target：${rawTarget}（仅支持 'codex'、'dsh' 或 'antigravity'）`);
    }

    const prompt = String(args.prompt || '').trim();
    if (!prompt) {
      throw new Error('缺少 prompt 参数');
    }

    const rawCwd = parent.session?.header?.cwd || '';
    const parentRoute = this.resolveRouteForSession(parentSessionId, rawCwd);
    if (!parentRoute.ok) {
      throw new Error(parentRoute.reason);
    }

    const route = this._resolveSpawnRoute(parentRoute, args);
    if (target === 'dsh' && route.isRemote && (args.host || args.hostId || args.workspace || args.mount)) {
      throw new Error(
        `DSH 原生引擎（DeepSeek）仅在 DSH 宿主本机运行，不支持跨 SSH 主机执行；要在远端主机「${route.label}」上运行子对话，请使用 target="codex" 或 target="antigravity"。`
      );
    }

    if (this.isBtwChild(parentSessionId)) {
      throw new Error('旁问会话不允许继续创建子对话。');
    }
    const maxDepth = this._resolveConfiguredMaxDepth(subagentsSvc);
    if (this._isAtMaxDelegationDepth(parent, parentSessionId)) {
      throw new Error(`当前子对话委派深度已达上限（maxDepth=${maxDepth}），无法继续创建子对话。`);
    }

    const { agentPreset, agentOptions, displayTag } = await this._resolveTargetSpec(target, args, route);
    const hostBadge = route.isCrossHost ? (route.label || route.hostId) : '';
    const label = makeSubagentLabel(target, args.label, prompt, hostBadge, displayTag);
    const cleanName = sanitizeSubagentName(args.name);
    const childId = crypto.randomUUID();
    const ac = new AbortController();

    const routeOverrideEntry = buildRouteOverrideEntry(route);

    this.managedChildIds.add(childId);
    this.childLabels.set(childId, label);
    if (routeOverrideEntry) {
      this.sessionRouteOverrides.set(childId, routeOverrideEntry);
    }

    const shouldWait = args.wait === true;
    const delivery = shouldWait ? 'caller' : 'parent';
    const localCwdOverride = route.isOverride && !route.isRemote && route.cwd ? route.cwd : '';
    const childPromptText = route.isCrossHost && route.isRemote
      ? `[Execution context: your shell and file tools are already running directly on host "${route.label || route.hostId}" in "${route.cwd || '/'}". Run commands and access files directly there; do not run ssh to "${route.label || route.hostId}".]\n\n${prompt}`
      : prompt;
    const onStartAbort = () => {
      try { ac.abort(signal?.reason); } catch {}
    };
    if (signal) {
      if (signal.aborted) {
        this.managedChildIds.delete(childId);
        this.childLabels.delete(childId);
        this.sessionRouteOverrides.delete(childId);
        signal.throwIfAborted();
      }
      signal.addEventListener('abort', onStartAbort, { once: true });
    }
    let activation;
    try {
      activation = await subagentsSvc.startActivation({
        provider: 'spawn',
        childId,
        label,
        ...(cleanName ? { name: cleanName } : {}),
        ...(localCwdOverride ? { cwd: localCwdOverride } : {}),
        prompt: [{ type: 'text', text: childPromptText }],
        parent,
        ...(agentPreset ? { agentPreset } : {}),
        agentOptions,
        ...(maxDepth !== undefined ? { maxDepth } : {}),
        delivery,
        signal: ac.signal,
      });
    } catch (err) {
      this.managedChildIds.delete(childId);
      this.childLabels.delete(childId);
      this.sessionRouteOverrides.delete(childId);
      throw err;
    } finally {
      if (signal) signal.removeEventListener('abort', onStartAbort);
    }

    const actualChildId = activation.childId || childId;
    if (actualChildId !== childId) {
      this.managedChildIds.add(actualChildId);
      this.childLabels.set(actualChildId, label);
      this.childLabels.delete(childId);
      if (routeOverrideEntry) {
        this.sessionRouteOverrides.set(actualChildId, routeOverrideEntry);
        this.sessionRouteOverrides.delete(childId);
      }
    }

    const record = {
      childId: actualChildId,
      parentSessionId: String(parent.id || parentSessionId),
      name: activation.name || cleanName || actualChildId,
      label,
      delivery,
      target,
      preset: agentPreset || '',
      provider: agentOptions.provider,
      model: agentOptions.model,
      reasoningEffort: agentOptions.reasoningEffort || '',
      hostId: route.hostId,
      hostLabel: route.label || route.hostId,
      cwd: route.cwd || '',
      isRemote: Boolean(route.isRemote),
      isCrossHost: Boolean(route.isCrossHost),
      mountTitle: route.mount?.title || '',
      status: 'running',
      stopReason: null,
      output: '',
      diagnostic: '',
      startedAt: new Date().toISOString(),
      startedAtMs: Date.now(),
      finishedAt: null,
      durationMs: 0,
      resultCollectedByCaller: false,
      timeoutWakeupArmed: false,
      activeWaiters: 0,
      activation,
      abortController: ac,
    };

    record.settledPromise = Promise.resolve(activation.result).then(
      (res) => {
        record.stopReason = res?.stopReason || 'completed';
        record.status = record.stopReason === 'completed' ? 'completed' : record.stopReason;
        record.output = extractTextFromContentBlocks(res?.output);
        record.diagnostic =
          res?.diagnostic ||
          res?.error?.message ||
          (record.stopReason === 'error' ? (res?.message || '子对话执行失败（底层未返回详细诊断）') : '');
        record.finishedAt = new Date().toISOString();
        record.durationMs = Date.now() - record.startedAtMs;
        return record;
      },
      (err) => {
        record.stopReason = 'error';
        record.status = 'error';
        record.diagnostic = err?.message || String(err);
        record.finishedAt = new Date().toISOString();
        record.durationMs = Date.now() - record.startedAtMs;
        return record;
      }
    );

    this.activations.set(record.childId, record);

    const routeSummary = {
      hostId: record.hostId,
      hostLabel: record.hostLabel,
      cwd: record.cwd,
      isRemote: record.isRemote,
      isCrossHost: record.isCrossHost,
    };
    if (!shouldWait) {
      return {
        ok: true,
        status: 'running',
        delivery: 'parent',
        autoNotify: true,
        childId: record.childId,
        name: record.name,
        label: record.label,
        target: record.target,
        provider: record.provider,
        model: record.model,
        ...routeSummary,
        message:
          'Started child conversation in DSH Tasks & Subagent directory. When it finishes, DSH will automatically deliver the result and wake this conversation. Do NOT poll with dsh_wait_subagent; continue other work or end your turn now to wait for completion.',
      };
    }

    const timeoutSec = Number(args.timeout_seconds);
    const timeoutMs = Number.isFinite(timeoutSec) && timeoutSec > 0
      ? Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(50, Math.round(timeoutSec * 1000)))
      : DEFAULT_WAIT_TIMEOUT_MS;
    const remainingMs = Math.max(0, requestStartedAt + timeoutMs - Date.now());

    let waitTimer = null;
    let onWaitAbort = null;
    const racers = [
      record.settledPromise.then((r) => ({ timedOut: false, aborted: false, rec: r })),
      new Promise((resolve) => {
        waitTimer = setTimeout(() => resolve({ timedOut: true, aborted: false, rec: record }), remainingMs);
        waitTimer.unref?.();
      }),
    ];
    if (signal) {
      racers.push(new Promise((resolve) => {
        if (signal.aborted) {
          resolve({ timedOut: false, aborted: true, rec: record });
          return;
        }
        onWaitAbort = () => resolve({ timedOut: false, aborted: true, rec: record });
        signal.addEventListener('abort', onWaitAbort, { once: true });
      }));
    }
    const settled = remainingMs <= 0
      ? { timedOut: true, aborted: Boolean(signal?.aborted), rec: record }
      : await Promise.race(racers);
    if (waitTimer) clearTimeout(waitTimer);
    if (signal && onWaitAbort) signal.removeEventListener('abort', onWaitAbort);

    if (settled.aborted) {
      if (record.status === 'running') this._armTimeoutWakeup(record);
      signal?.throwIfAborted?.();
      throw new Error('Aborted');
    }

    if (settled.timedOut) {
      this._armTimeoutWakeup(record);
      return {
        ok: true,
        status: 'running',
        stillRunning: true,
        timedOutWaiting: true,
        delivery: record.delivery,
        autoNotify: true,
        childId: record.childId,
        name: record.name,
        label: record.label,
        target: record.target,
        provider: record.provider,
        model: record.model,
        ...routeSummary,
        message: `Sync wait window (${Math.round(timeoutMs / 1000)}s) elapsed while the child is still running in the background. DSH will automatically deliver its result and wake this conversation once it finishes; do NOT poll with dsh_wait_subagent—continue other work or end your turn.`,
      };
    }

    record.resultCollectedByCaller = true;
    return {
      ok: record.stopReason === 'completed',
      status: record.status,
      stopReason: record.stopReason,
      delivery: record.delivery,
      childId: record.childId,
      name: record.name,
      label: record.label,
      target: record.target,
      provider: record.provider,
      model: record.model,
      ...routeSummary,
      durationMs: record.durationMs,
      output: record.output || '（子对话未返回文本输出）',
      ...(record.diagnostic ? { diagnostic: record.diagnostic } : {}),
    };
  }

  /**
   * Fallback automatic wakeup for `wait=true` (`delivery: 'caller'`) children
   * whose sync wait window timed out: delivers one `subagent-settled` notice to
   * the parent once settled unless the caller already collected the result via
   * `dsh_wait_subagent`. Never fires for `delivery: 'parent'` (owned by DSH) or
   * `/btw` children.
   */
  _armTimeoutWakeup(record) {
    if (!record || record.timeoutWakeupArmed || record.delivery === 'parent') return;
    if (this.isBtwChild(record.childId)) return;
    record.timeoutWakeupArmed = true;
    void record.settledPromise.then((rec) => {
      if (this._disposed || rec.resultCollectedByCaller || (rec.activeWaiters || 0) > 0 || this.isBtwChild(rec.childId)) return;
      const parent = this.ctx?.agents?.get?.(rec.parentSessionId);
      if (!parent) return;
      const stopReason = rec.stopReason || (rec.status === 'completed' ? 'completed' : 'error');
      const statusText = stopReason === 'completed' ? 'completed' : (stopReason || rec.status || 'finished');
      const body = rec.output
        || (rec.diagnostic ? `Error: ${rec.diagnostic}` : '(Subagent finished with no text output)');
      const text = `Subagent "${rec.name || rec.label || rec.childId}" (${rec.label || rec.target}) ${statusText}:\n\n${body}`;
      const summary = `${rec.name || rec.label || rec.childId}: ${String(rec.output || rec.diagnostic || statusText).replace(/\s+/g, ' ').trim()}`.slice(0, 160);
      const msg = {
        id: crypto.randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
        source: {
          kind: 'subagent-settled',
          form: 'notice',
          stopReason,
          summary,
          senderSessionId: rec.childId,
        },
      };
      try {
        if (parent.status === 'idle' && typeof parent.followup === 'function') {
          parent.followup(msg);
        } else if (typeof parent.steer === 'function') {
          parent.steer(msg);
        } else if (typeof parent.followup === 'function') {
          parent.followup(msg);
        }
      } catch (err) {
        this.logger?.warn?.(`[dsh-agent-bridge] timeout fallback wakeup failed for ${rec.childId}:`, err);
      }
    });
  }

  async waitSubagents(parentSessionId, args = {}, { signal = null } = {}) {
    signal?.throwIfAborted?.();
    const ids = Array.isArray(args.child_ids)
      ? args.child_ids.map((x) => String(x || '').trim()).filter(Boolean)
      : (typeof args.child_id === 'string' && args.child_id.trim() ? [args.child_id.trim()] : []);

    if (ids.length === 0) {
      throw new Error('请提供至少一个 child_ids');
    }

    const pid = String(parentSessionId || '').trim();
    if (!pid) {
      throw new Error('缺少父会话标识，无法等待子对话');
    }

    const timeoutSec = Number(args.timeout_seconds);
    const timeoutMs = Number.isFinite(timeoutSec) && timeoutSec > 0
      ? Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(50, Math.round(timeoutSec * 1000)))
      : DEFAULT_WAIT_TIMEOUT_MS;

    const entries = ids.map((cid) => {
      const rec = this._findOwnedActivation(pid, cid);
      return rec ? { cid, rec } : { cid, rec: null };
    });

    // Wait concurrently across all still-running children under one shared deadline
    // so a slow first child never blocks collecting faster concurrent siblings.
    const runningRecords = entries
      .map((e) => e.rec)
      .filter((rec) => rec && rec.status === 'running');
    for (const rec of runningRecords) {
      rec.activeWaiters = (rec.activeWaiters || 0) + 1;
    }
    try {
      if (runningRecords.length > 0 && timeoutMs > 0) {
        let timer = null;
        let onAbort = null;
        const racers = [
          Promise.allSettled(runningRecords.map((rec) => rec.settledPromise)),
          new Promise((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
            timer.unref?.();
          }),
        ];
        if (signal) {
          racers.push(new Promise((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            onAbort = () => resolve();
            signal.addEventListener('abort', onAbort, { once: true });
          }));
        }
        try {
          await Promise.race(racers);
        } finally {
          if (timer) clearTimeout(timer);
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        }
        if (signal?.aborted) {
          for (const rec of runningRecords) {
            if (rec.status === 'running' && rec.delivery !== 'parent') {
              this._armTimeoutWakeup(rec);
            }
          }
          signal.throwIfAborted();
        }
      }
      for (const { rec } of entries) {
        if (rec && rec.status !== 'running') {
          rec.resultCollectedByCaller = true;
        }
      }
    } finally {
      for (const rec of runningRecords) {
        rec.activeWaiters = Math.max(0, (rec.activeWaiters || 1) - 1);
      }
    }

    const results = [];
    for (const { cid, rec } of entries) {
      if (!rec) {
        results.push({ childId: cid, ok: false, error: '未找到属于当前会话的子对话' });
        continue;
      }
      if (rec.status !== 'running') {
        rec.resultCollectedByCaller = true;
      } else if (rec.delivery !== 'parent') {
        this._armTimeoutWakeup(rec);
      }
      results.push({
        childId: rec.childId,
        name: rec.name,
        label: rec.label,
        delivery: rec.delivery || 'caller',
        target: rec.target,
        provider: rec.provider,
        model: rec.model,
        hostId: rec.hostId || '',
        hostLabel: rec.hostLabel || '',
        cwd: rec.cwd || '',
        isRemote: Boolean(rec.isRemote),
        isCrossHost: Boolean(rec.isCrossHost),
        status: rec.status,
        stopReason: rec.stopReason,
        durationMs: rec.durationMs,
        output: rec.output || '',
        ...(rec.diagnostic ? { diagnostic: rec.diagnostic } : {}),
      });
    }

    const stillRunning = results.some((r) => r.status === 'running');
    return {
      ok: true,
      stillRunning,
      ...(stillRunning
        ? {
            autoNotify: true,
            message: `Wait window (≤${Math.round(timeoutMs / 1000)}s) ended with child conversation(s) still running in the background. DSH will automatically wake this conversation when they finish; do NOT poll dsh_wait_subagent in a loop—end your turn if no other work remains.`,
          }
        : {}),
      results,
    };
  }

  async sendSubagentMessage(parentSessionId, args = {}, { signal = null } = {}) {
    signal?.throwIfAborted?.();
    const parent = parentSessionId ? this.ctx?.agents?.get?.(parentSessionId) : null;
    if (!parent) {
      throw new Error(`未找到活跃的父会话：${parentSessionId || '(空)'}`);
    }
    if (resolveAcpModeForAgent(this.ctx, parent).mode === 'plan') {
      throw new Error('当前会话处于 Plan / 只读模式，无法向子对话发送消息。');
    }
    const subagentsSvc = this._getSubagentsService();
    if (!subagentsSvc || typeof subagentsSvc.sendMessage !== 'function') {
      throw new Error('当前 DSH 实例不支持向子对话发送消息。');
    }
    const rawTargetId = String(args.child_id || '').trim();
    const message = String(args.message || '').trim();
    if (!rawTargetId || !message) {
      throw new Error('缺少 child_id 或 message 参数');
    }
    const ac = new AbortController();
    const onAbort = () => {
      try { ac.abort(signal?.reason); } catch {}
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      let childId = rawTargetId;
      let rec = this.activations.get(childId);
      if (rec) {
        if (rec.parentSessionId !== String(parentSessionId)) {
          throw new Error('目标子对话不属于当前父会话');
        }
      } else {
        rec = this._findOwnedActivation(parentSessionId, rawTargetId);
        if (rec) {
          childId = rec.childId;
        } else {
          if (typeof subagentsSvc.resolveName === 'function') {
            try {
              const resolved = await subagentsSvc.resolveName(parent, rawTargetId, ac.signal);
              if (resolved) {
                childId = String(resolved);
                rec = this.activations.get(childId) || null;
                if (rec && rec.parentSessionId !== String(parentSessionId)) {
                  throw new Error('目标子对话不属于当前父会话');
                }
              }
            } catch (resolveErr) {
              if (signal?.aborted) throw resolveErr;
              if (resolveErr?.message === '目标子对话不属于当前父会话') throw resolveErr;
            }
          }
          if (!rec) {
            const childAgent = this.ctx?.agents?.get?.(childId);
            const childParent = String(childAgent?.session?.header?.parentSession || '');
            if (!childParent || childParent !== String(parentSessionId)) {
              throw new Error('未找到属于当前父会话的目标子对话');
            }
          }
        }
      }

      const isBtw = this.isBtwChild(childId);
      if (rec && !isBtw && rec.status === 'running' && rec.delivery !== 'parent') {
        this._armTimeoutWakeup(rec);
      }

      const messageId = await subagentsSvc.sendMessage(
        parent,
        childId,
        [{ type: 'text', text: message }],
        { signal: ac.signal }
      );
      const autoNotify = !isBtw;
      return {
        ok: true,
        childId,
        ...(rec?.name ? { name: rec.name } : {}),
        messageId: messageId || null,
        autoNotify,
        message: autoNotify
          ? 'Follow-up message delivered to the child conversation in the background. DSH will automatically notify this conversation when the child finishes; do not poll with dsh_wait_subagent.'
          : 'Follow-up message delivered to the side-question (/btw) child conversation; its result is not auto-delivered to the main conversation.',
      };
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  listSubagents(parentSessionId) {
    const pid = String(parentSessionId || '').trim();
    if (!pid) {
      return { ok: false, error: '缺少父会话标识' };
    }
    const items = [];
    for (const rec of this.activations.values()) {
      if (rec.parentSessionId !== pid) continue;
      items.push({
        childId: rec.childId,
        name: rec.name,
        label: rec.label,
        kind: rec.kind || 'subagent',
        target: rec.target,
        provider: rec.provider,
        model: rec.model,
        hostId: rec.hostId || '',
        hostLabel: rec.hostLabel || '',
        cwd: rec.cwd || '',
        isRemote: Boolean(rec.isRemote),
        isCrossHost: Boolean(rec.isCrossHost),
        status: rec.status,
        stopReason: rec.stopReason,
        startedAt: rec.startedAt,
        finishedAt: rec.finishedAt,
        durationMs: rec.durationMs,
        outputPreview: rec.output ? rec.output.slice(0, 240) : '',
        ...(rec.diagnostic ? { diagnostic: rec.diagnostic } : {}),
      });
    }
    return { ok: true, count: items.length, subagents: items };
  }

  /**
   * Spawn a fresh native DSH `[BTW]` child session under `parentSessionId`.
   * Returns immediately once the activation starts so the main chat is never blocked
   * while the `[BTW]` node streams live in DSH's right sidebar `subagentchat` tab and
   * appears in `dsh-better-sidebar`'s `任务管理` tree graph.
   */
  async spawnBtwNode(parentSessionId, {
    question = '',
    target = '',
    explicitTarget = false,
    model = '',
    reasoningEffort = '',
    host = '',
    workspace = '',
    cwd = '',
  } = {}) {
    if (!this.canSpawnNativeBtw()) {
      throw new Error('当前 DSH 实例未启用原生 subagents (spawn) 服务。');
    }
    const cleanQuestion = String(question || '').trim();
    if (!cleanQuestion) {
      throw new Error('请输入要旁路提问的内容');
    }
    const parent = parentSessionId ? this.ctx?.agents?.get?.(parentSessionId) : null;
    if (!parent) {
      throw new Error(`未找到活跃的父会话：${parentSessionId || '(空)'}`);
    }

    const rawCwd = parent.session?.header?.cwd || '';
    const parentRoute = this.resolveRouteForSession(parentSessionId, rawCwd);
    if (!parentRoute.ok) {
      throw new Error(parentRoute.reason);
    }
    const route = this._resolveSpawnRoute(parentRoute, { host, workspace, cwd });

    // Resolve target engine + model/effort:
    //   1. Explicit `@codex` / `@deepseek` / `@gemini`
    //   2. Saved BTW config preference (only when user didn't pick an explicit target)
    //   3. Follow parent conversation's active engine/model/effort
    //   4. First enabled+authed external engine, or DSH native
    const savedBtw = typeof this.store?.getBtwConfig === 'function' ? this.store.getBtwConfig() : null;
    const curModel = parent.model?.current?.() || null;
    let resolvedTarget = String(target || '').trim().toLowerCase();
    if (resolvedTarget === 'deepseek') resolvedTarget = 'dsh';
    let resolvedModel = String(model || '').trim();
    let resolvedEffort = String(reasoningEffort || '').trim();

    if (!resolvedTarget) {
      if (savedBtw?.provider === 'codex' || savedBtw?.provider === 'antigravity' || savedBtw?.provider === 'dsh') {
        resolvedTarget = savedBtw.provider;
        if (!resolvedModel && savedBtw.model) resolvedModel = savedBtw.model;
        if (!resolvedEffort && savedBtw.effort) resolvedEffort = savedBtw.effort;
      } else if (curModel?.provider === 'codex' || curModel?.provider === 'antigravity') {
        resolvedTarget = curModel.provider;
        if (!resolvedModel && savedBtw?.model && !savedBtw?.provider) {
          resolvedModel = savedBtw.model;
        } else if (!resolvedModel && curModel.model) {
          resolvedModel = curModel.model;
        }
        if (!resolvedEffort && savedBtw?.effort && !savedBtw?.provider) {
          resolvedEffort = savedBtw.effort;
        } else if (!resolvedEffort && curModel.reasoningEffort) {
          resolvedEffort = curModel.reasoningEffort;
        }
      } else {
        const nativeCur = curModel?.provider && !this._getExternalProviders().has(curModel.provider) && !route.isRemote
          ? await this._listNativeDshModels()
          : [];
        if (nativeCur.length > 0) {
          resolvedTarget = 'dsh';
          if (!resolvedModel && curModel.model) resolvedModel = curModel.model;
          if (!resolvedEffort && curModel.reasoningEffort) resolvedEffort = curModel.reasoningEffort;
        } else {
          const parentLink = this.store?.getLink?.(String(parent.id || parentSessionId));
          if (parentLink?.engine === 'codex' && this.codex?.isEnabled?.()) {
            resolvedTarget = 'codex';
          } else if (parentLink?.engine === 'antigravity' && this.antigravity?.isEnabled?.()) {
            resolvedTarget = 'antigravity';
          } else if (this.antigravity?.isEnabled?.() && this.authManager?.isAuthorizedForRun?.(route.host, 'antigravity')) {
            resolvedTarget = 'antigravity';
          } else if (this.codex?.isEnabled?.() && this.authManager?.isAuthorizedForRun?.(route.host, 'codex')) {
            resolvedTarget = 'codex';
          } else {
            resolvedTarget = 'dsh';
          }
        }
      }
    }

    if (resolvedTarget === 'dsh' && route.isRemote && (host || workspace)) {
      throw new Error(
        `DSH 原生引擎（DeepSeek）不支持跨 SSH 主机执行；要在远端主机「${route.label}」上旁路提问，请改用 /btw @codex @${route.label} 或 /btw @gemini @${route.label}。`
      );
    }

    const { agentPreset, agentOptions, displayTag } = await this._resolveTargetSpec(
      resolvedTarget,
      { model: resolvedModel, reasoning_effort: resolvedEffort },
      route,
      { ignoreAllowed: true }
    );

    const parentSnap = buildParentContextSnapshot(parent, { maxChars: 14000, startIndex: 0 });
    const hostBadge = route.isCrossHost ? (route.label || route.hostId) : '';
    const btwTargetTag = resolvedTarget === 'antigravity' ? 'Gemini' : displayTag;
    const label = makeBtwLabel({
      target: resolvedTarget,
      explicitTarget: Boolean(explicitTarget),
      question: cleanQuestion,
      hostBadge,
      targetTag: btwTargetTag,
    });
    const childId = crypto.randomUUID();
    const ac = new AbortController();
    const subagentsSvc = this._getSubagentsService();
    const configuredMaxDepth = this._resolveConfiguredMaxDepth(subagentsSvc);
    const maxDepth = configuredMaxDepth === undefined ? undefined : Math.max(1, configuredMaxDepth);

    const routeOverrideEntry = buildRouteOverrideEntry(route);

    const btwMeta = {
      childId,
      parentSessionId: String(parent.id || parentSessionId),
      target: resolvedTarget,
      provider: agentOptions.provider,
      model: agentOptions.model,
      reasoningEffort: agentOptions.reasoningEffort || '',
      hostId: route.hostId,
      hostLabel: route.label || route.hostId,
      cwd: route.cwd || '',
      isRemote: Boolean(route.isRemote),
      isCrossHost: Boolean(route.isCrossHost),
      label,
      question: cleanQuestion,
      parentContextText: parentSnap.text,
      syncedParentMsgCount: parentSnap.totalTurns,
      injectedContext: false,
      forkedFromParentThread: false,
      createdAt: new Date().toISOString(),
      createdAtMs: Date.now(),
    };

    this.managedChildIds.add(childId);
    this.childLabels.set(childId, label);
    this.btwNodes.set(childId, btwMeta);
    if (routeOverrideEntry) {
      this.sessionRouteOverrides.set(childId, routeOverrideEntry);
    }
    this.installParentBtwSettlementGuard(parent);

    const localBtwCwdOverride = route.isOverride && !route.isRemote && route.cwd ? route.cwd : '';
    let activation;
    try {
      activation = await subagentsSvc.startActivation({
        provider: 'spawn',
        childId,
        label,
        ...(localBtwCwdOverride ? { cwd: localBtwCwdOverride } : {}),
        prompt: [{ type: 'text', text: cleanQuestion }],
        parent,
        ...(agentPreset ? { agentPreset } : {}),
        agentOptions,
        maxDepth,
        delivery: 'caller',
        signal: ac.signal,
      });
    } catch (err) {
      this.managedChildIds.delete(childId);
      this.childLabels.delete(childId);
      this.btwNodes.delete(childId);
      this.sessionRouteOverrides.delete(childId);
      throw err;
    }

    const actualChildId = activation.childId || childId;
    if (actualChildId !== childId) {
      this.managedChildIds.add(actualChildId);
      this.childLabels.set(actualChildId, label);
      this.childLabels.delete(childId);
      btwMeta.childId = actualChildId;
      this.btwNodes.set(actualChildId, btwMeta);
      this.btwNodes.delete(childId);
      if (routeOverrideEntry) {
        this.sessionRouteOverrides.set(actualChildId, routeOverrideEntry);
        this.sessionRouteOverrides.delete(childId);
      }
    }

    const record = {
      childId: actualChildId,
      parentSessionId: String(parent.id || parentSessionId),
      name: activation.name || actualChildId,
      label,
      kind: 'btw',
      question: cleanQuestion,
      target: resolvedTarget,
      preset: agentPreset || '',
      provider: agentOptions.provider,
      model: agentOptions.model,
      reasoningEffort: agentOptions.reasoningEffort || '',
      hostId: route.hostId,
      hostLabel: route.label || route.hostId,
      cwd: route.cwd || '',
      isRemote: Boolean(route.isRemote),
      isCrossHost: Boolean(route.isCrossHost),
      mountTitle: route.mount?.title || '',
      status: 'running',
      stopReason: null,
      output: '',
      diagnostic: '',
      startedAt: btwMeta.createdAt,
      startedAtMs: btwMeta.createdAtMs,
      finishedAt: null,
      durationMs: 0,
      activation,
      abortController: ac,
    };

    record.settledPromise = Promise.resolve(activation.result).then(
      (res) => {
        record.stopReason = res?.stopReason || 'completed';
        record.status = record.stopReason === 'completed' ? 'completed' : record.stopReason;
        const out = extractTextFromContentBlocks(res?.output);
        if (out) record.output = out;
        record.diagnostic = res?.diagnostic || '';
        record.finishedAt = new Date().toISOString();
        record.durationMs = Date.now() - record.startedAtMs;
        return record;
      },
      (err) => {
        record.stopReason = 'error';
        record.status = 'error';
        record.diagnostic = err?.message || String(err);
        record.finishedAt = new Date().toISOString();
        record.durationMs = Date.now() - record.startedAtMs;
        return record;
      }
    );

    this.activations.set(actualChildId, record);

    return {
      ok: true,
      childId: actualChildId,
      parentSessionId: record.parentSessionId,
      label: record.label,
      target: record.target,
      provider: record.provider,
      model: record.model,
      reasoningEffort: record.reasoningEffort,
      hostId: record.hostId,
      hostLabel: record.hostLabel,
      cwd: record.cwd,
      isRemote: record.isRemote,
      isCrossHost: record.isCrossHost,
      mode: 'continuable',
      record,
    };
  }

  _readChildSessionTurns(childId) {
    return readChildSessionTurns({
      childId,
      agents: this.ctx?.agents,
      sessionPersistence: this._getCtxService('sessionPersistence'),
      activations: this.activations,
    });
  }

  async getBtwNodeInfo(childId) {
    const cid = String(childId || '').trim();
    if (!cid) return { ok: true, isBtw: false, childId: '' };

    const meta = this.getBtwChildMeta(cid);
    const rec = this.activations.get(cid) || null;
    const { turns, header, running } = await this._readChildSessionTurns(cid);

    const rawTitle = String(meta?.label || rec?.label || header?.title || '').trim();
    const isBtw = Boolean(meta || rec?.kind === 'btw' || (header?.origin === 'subagent' && /^\[BTW\b/i.test(rawTitle)));
    const parentSessionId = String(meta?.parentSessionId || rec?.parentSessionId || header?.parentSession || '');
    const hasAssistantTurn = turns.some((t) => t.role === 'assistant') || Boolean(rec?.output);

    return {
      ok: true,
      isBtw,
      childId: cid,
      parentSessionId,
      label: rawTitle || '[BTW]',
      target: meta?.target || rec?.target || '',
      provider: meta?.provider || rec?.provider || '',
      model: meta?.model || rec?.model || '',
      running: Boolean(running || rec?.status === 'running'),
      hasAnswer: hasAssistantTurn,
      turnsCount: turns.length,
    };
  }

  getLatestBtwNodeForParent(parentSessionId) {
    const pid = String(parentSessionId || '').trim();
    if (!pid) return null;
    let best = null;
    for (const rec of this.activations.values()) {
      if (rec.parentSessionId !== pid || rec.kind !== 'btw') continue;
      if (!best || (rec.startedAtMs || 0) >= (best.startedAtMs || 0)) {
        best = rec;
      }
    }
    if (best) return best;
    for (const meta of this.btwNodes.values()) {
      if (meta.parentSessionId !== pid) continue;
      if (!best || (meta.createdAtMs || 0) >= (best.createdAtMs || 0)) {
        best = meta;
      }
    }
    return best;
  }

  async extractBtwNodeSummary(childId, { mode = 'latest', note = '' } = {}) {
    const cid = String(childId || '').trim();
    if (!cid) throw new Error('缺少 childId');

    const meta = this.getBtwChildMeta(cid);
    const rec = this.activations.get(cid) || null;
    const { turns, header, running } = await this._readChildSessionTurns(cid);

    const parentSessionId = String(meta?.parentSessionId || rec?.parentSessionId || header?.parentSession || '');
    const label = String(meta?.label || rec?.label || header?.title || '[BTW] 旁路对话').trim();
    const text = formatBtwBackMessage({
      label,
      turns,
      fallbackQuestion: meta?.question || rec?.question || '',
      fallbackAnswer: rec?.output || '',
      note,
      mode: mode === 'full' ? 'full' : 'latest',
    });

    const hasAssistant = turns.some((t) => t.role === 'assistant') || Boolean(rec?.output);
    return {
      ok: true,
      childId: cid,
      parentSessionId,
      label,
      target: meta?.target || rec?.target || '',
      provider: meta?.provider || rec?.provider || '',
      model: meta?.model || rec?.model || '',
      running: Boolean(running || rec?.status === 'running'),
      hasAnswer: hasAssistant,
      turnsCount: turns.length,
      text,
    };
  }

  async sendBtwNodeToParent({ childId, parentSessionId = '', mode = 'latest', note = '' } = {}) {
    const summary = await this.extractBtwNodeSummary(childId, { mode, note });
    const pid = String(parentSessionId || summary.parentSessionId || '').trim();
    if (!pid) {
      throw new Error('无法定位原主对话（parentSessionId 缺失）');
    }

    let parentAgent = this.ctx?.agents?.get?.(pid) || null;
    if (!parentAgent) {
      const controller = this._getCtxService('sessionController');
      if (typeof controller?.resolveAgent === 'function') {
        try {
          const resolved = await controller.resolveAgent(pid);
          if (resolved?.agent) parentAgent = resolved.agent;
        } catch {}
      }
    }
    if (!parentAgent) {
      throw new Error('原主对话当前未加载，请先切回原对话再发送。');
    }

    const msg = createBridgeUserMessage(summary.text);
    if (typeof parentAgent.followup === 'function') {
      parentAgent.followup(msg);
    } else if (typeof parentAgent.steer === 'function') {
      parentAgent.steer(msg);
    } else {
      throw new Error('原主对话不支持接收回传消息');
    }

    return {
      ok: true,
      childId: summary.childId,
      parentSessionId: pid,
      label: summary.label,
      messageId: msg.id,
      text: summary.text,
      preview: summary.text.slice(0, 140),
    };
  }

  cleanupParent(parentSessionId) {
    const pid = String(parentSessionId || '');
    if (!pid) return;
    const restore = this.guardedParentRestorers.get(pid);
    if (restore) {
      try { restore(); } catch {}
      this.guardedParentRestorers.delete(pid);
    }
    for (const [k, v] of [...this.lastRegisteredParentByHostEngine.entries()]) {
      if (v === pid) this.lastRegisteredParentByHostEngine.delete(k);
    }
    for (const [cid, rec] of [...this.activations.entries()]) {
      if (rec.parentSessionId === pid && rec.status !== 'running') {
        this.activations.delete(cid);
      }
    }
    for (const [cid, meta] of [...this.btwNodes.entries()]) {
      if (meta.parentSessionId === pid) {
        const rec = this.activations.get(cid);
        if (!rec || rec.status !== 'running') {
          this.btwNodes.delete(cid);
        }
      }
    }
  }

  async dispose() {
    this._disposed = true;
    try { this.automation?.dispose?.(); } catch {}
    try { this.pluginTools?.dispose?.(); } catch {}
    for (const restore of [...this.guardedParentRestorers.values()]) {
      try { restore(); } catch {}
    }
    this.guardedParentRestorers.clear();
    this.lastRegisteredParentByHostEngine.clear();
    for (const rec of this.activations.values()) {
      try { rec.abortController?.abort(); } catch {}
    }
    this.activations.clear();
    this.btwNodes.clear();
    this.promotedSessions.clear();
    this.managedChildIds.clear();
    this.childLabels.clear();
    this.sessionRouteOverrides.clear();
    this.remotePorts.clear();
    this._removeLocalRuntimeFile();
    const srv = this.server;
    this.server = null;
    this.port = 0;
    this.listenPromise = null;
    await closeLoopbackServer(srv);
  }
}
