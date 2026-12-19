import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MCP_TOOLS } from './mcp-tools.js';
import { resolveDshHome } from './store.js';

const CORDIS_ORIGINAL = Symbol.for('cordis.original');

/**
 * Built-in DSH harness / official core tools that overlap with external CLI
 * capabilities (Antigravity / Codex) or represent internal harness plumbing.
 * These are excluded when bridging custom DSH plugin tools via MCP.
 */
const BUILTIN_EXCLUDED_TOOLS = new Set([
  // Own bridge tools (already exposed via dedicated subagent/automation bridges)
  ...MCP_TOOLS.map((t) => String(t.name || '').toLowerCase()),
  // Core filesystem, shell, search, web & interaction tools
  'bash',
  'read',
  'write',
  'edit',
  'apply_patch',
  'read_image',
  'glob',
  'grep',
  'web_search',
  'web_fetch',
  'ask_user_question',
  'skill',
  // Native subagent, workflow, planning, goal & todo tools
  'subagent',
  'subagent_fork',
  'list_agents',
  'send_message',
  'wait_agent',
  'list_subagent_models',
  'workflow',
  'todo_write',
  'create_goal',
  'get_goal',
  'update_goal',
  'exit_plan_mode',
  // Harness management, worktree, presentation, PTC & tool-manager meta tools
  'present',
  'cordis_inspect',
  'plugin_manager',
  'plugin_market',
  'enter_worktree',
  'exit_worktree',
  'run_code',
  'tool_manager_search',
  'tool_manager_enable',
]);

const BUILTIN_EXCLUDED_PREFIXES = [
  'terminal_',
  'user_terminal_',
  'timeline_',
  'team_task_',
  'document_',
  'schedule_',
  'job_',
];

const EXCLUDED_OWNER_MODULES = new Set([
  'dsh-multi-agent',
  '@gufch3/dsh-multi-agent',
  'dsh-tool-manager',
]);

const VALID_MCP_TOOL_NAME_RE = /^[A-Za-z0-9_.-]{1,128}$/;

function isBuiltinOrExcludedModule(moduleName) {
  const mod = String(moduleName || '').trim();
  if (!mod) return false;
  if (mod.startsWith('@deepseek-ai/') || mod.startsWith('cordis:')) return true;
  if (EXCLUDED_OWNER_MODULES.has(mod)) return true;
  return false;
}

function isExcludedToolName(rawName) {
  const name = String(rawName || '').trim();
  if (!name || !VALID_MCP_TOOL_NAME_RE.test(name)) return true;
  const lower = name.toLowerCase();
  if (BUILTIN_EXCLUDED_TOOLS.has(lower)) return true;
  for (const prefix of BUILTIN_EXCLUDED_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  return false;
}

function normalizeInputSchema(rawParameters) {
  let cloned = null;
  if (rawParameters && typeof rawParameters === 'object' && !Array.isArray(rawParameters)) {
    try {
      cloned = JSON.parse(JSON.stringify(rawParameters));
    } catch {
      cloned = null;
    }
  }
  if (!cloned || typeof cloned !== 'object' || Array.isArray(cloned)) {
    return { type: 'object', properties: {} };
  }
  if (!cloned.type) {
    cloned.type = 'object';
  }
  if (cloned.type === 'object' && (!cloned.properties || typeof cloned.properties !== 'object' || Array.isArray(cloned.properties))) {
    cloned.properties = {};
  }
  return cloned;
}

function extractTextFromContentBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) return '';
  const parts = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n').trim();
}

function formatToolExecutionOutcome(toolName, outcome) {
  if (!outcome || typeof outcome !== 'object') {
    return { ok: true, result: outcome ?? null };
  }
  if (outcome.isError === true) {
    const contentText = extractTextFromContentBlocks(outcome.content);
    const errMsg = outcome.error?.message || contentText || `${toolName} failed`;
    return {
      ok: false,
      error: errMsg,
      ...(outcome.error?.info?.code ? { code: outcome.error.info.code } : {}),
    };
  }
  if (Object.hasOwn(outcome, 'value') && outcome.value !== undefined) {
    const val = outcome.value;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.hasOwn(val, 'ok') ? val : { ok: true, ...val };
    }
    return { ok: true, value: val };
  }
  const text = extractTextFromContentBlocks(outcome.content);
  if (text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.hasOwn(parsed, 'ok') ? parsed : { ok: true, ...parsed };
      }
    } catch {}
    return { ok: true, text };
  }
  return { ok: true, content: outcome.content || [] };
}

function pickLocalizedTitle(rawTitle, fallback) {
  if (!rawTitle) return fallback;
  if (typeof rawTitle === 'string') return rawTitle.trim() || fallback;
  if (typeof rawTitle === 'object') {
    for (const key of ['zh', 'zh-CN', 'en', 'en-US']) {
      if (typeof rawTitle[key] === 'string' && rawTitle[key].trim()) {
        return rawTitle[key].trim();
      }
    }
    for (const val of Object.values(rawTitle)) {
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
  }
  return fallback;
}

function extractModuleTokens(moduleName) {
  const clean = String(moduleName || '')
    .trim()
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/^dsh[-_]/, '')
    .replace(/[-_]local$/, '')
    .replace(/[-_]plugin$/, '');
  const parts = clean.split(/[-_]+/).filter((p) => p.length >= 2 && p !== 'better' && p !== 'deepseek' && p !== 'workbench');
  const tokens = new Set(parts);
  if (clean.length >= 2) tokens.add(clean.replace(/-/g, '_'));
  return [...tokens];
}

/**
 * Dynamically bridges selected custom DSH plugin tools (`ctx.tools`) to external
 * agents (Antigravity ACP & Codex app-server) through the existing loopback MCP bridge.
 *
 * Key invariants:
 * - Opt-in via `store.getPluginToolsConfig()` (`enabled` + explicit `selectedPlugins`).
 * - Groups tools by their owning DSH plugin using:
 *   1. Reversible live Cordis `ToolsService` ownership observer (`register`/`include`);
 *   2. Optional read-only `dsh-tool-manager/index-cache.json` ownership map (for plugins loaded earlier);
 *   3. Active non-builtin `ctx.loader.entries()` stem matching;
 *   4. Fallback `other` bucket so no custom tool is ever unselectable.
 * - Watches DSH `tools/change` events so disabling/enabling a selected plugin in DSH
 *   immediately blocks execution and triggers a graceful driver recycle (`disposeAll`)
 *   to sync Antigravity/Codex's MCP tool list on the next turn.
 */
export class PluginToolsBridge {
  constructor({ ctx, store, logger = console, onToolsChanged = null } = {}) {
    this.ctx = ctx;
    this.store = store;
    this.logger = logger;
    this.onToolsChanged = typeof onToolsChanged === 'function' ? onToolsChanged : null;
    this._disposed = false;
    this._lastSignature = '';
    this._debounceTimer = null;
    this._unsubscribe = null;

    // Live ownership tracking (Layer 1)
    this._observerInstalled = false;
    this._rawTools = null;
    this._origRegisterDesc = undefined;
    this._origIncludeDesc = undefined;
    this._liveRegisteredOwners = new Map(); // toolName -> Map<symbol, { moduleName, entryId }>
    this._liveIncludedOwners = new Map(); // symbol -> { moduleName, entryId, registry }
    this._readingIncludes = false;

    // Optional tool-manager index-cache mtime cache (Layer 2)
    this._tmCacheMtimeMs = -1;
    this._tmToolToModule = new Map(); // toolName -> moduleName
  }

  /**
   * An optional host service by name, or null when the host does not provide
   * it. None of these services are listed in `inject`, so a strict Cordis
   * context throws on a direct property read; both lookup paths are guarded
   * and the bridge degrades to "unavailable" instead of failing its callers.
   */
  _optionalService(name) {
    if (!this.ctx) return null;
    if (typeof this.ctx.get === 'function') {
      try {
        const svc = this.ctx.get(name);
        if (svc) return svc;
      } catch {}
    }
    try {
      return this.ctx[name] || null;
    } catch {
      return null;
    }
  }

  _getToolsService() {
    return this._optionalService('tools');
  }

  _getLoader() {
    return this._optionalService('loader');
  }

  _getPluginPackages() {
    return this._optionalService('pluginPackages');
  }

  _locateCallerOwner(callerCtx) {
    const fiber = callerCtx?.fiber;
    const loader = this._getLoader();
    let entryId = '';
    if (loader && typeof loader.locate === 'function' && fiber) {
      try {
        entryId = String(loader.locate(fiber) || '');
      } catch {}
    }
    if (!entryId && typeof fiber?.entry?.id === 'string') {
      entryId = fiber.entry.id;
    }
    let moduleName = '';
    if (entryId && loader && typeof loader.entries === 'function') {
      try {
        for (const entry of loader.entries()) {
          if (entry?.id === entryId && typeof entry?.options?.name === 'string') {
            moduleName = entry.options.name;
            break;
          }
        }
      } catch {}
    }
    if (!moduleName && typeof fiber?.entry?.options?.name === 'string') {
      moduleName = fiber.entry.options.name;
    }
    if (!moduleName) return null;
    return { entryId: entryId || moduleName, moduleName };
  }

  _installOwnershipObserver() {
    if (this._observerInstalled || this._disposed) return;
    const toolsSvc = this._getToolsService();
    if (!toolsSvc) return;
    const target = toolsSvc[CORDIS_ORIGINAL] ?? toolsSvc;
    if (!target || typeof target !== 'object') return;
    this._rawTools = target;
    this._observerInstalled = true;
    const bridge = this;

    if (typeof target.register === 'function') {
      this._origRegisterDesc = Object.getOwnPropertyDescriptor(target, 'register');
      const origRegister = target.register;
      Object.defineProperty(target, 'register', {
        configurable: true,
        writable: true,
        enumerable: this._origRegisterDesc?.enumerable ?? false,
        value: function observedRegister(tool) {
          const callerCtx = this?.ctx;
          const origDispose = origRegister.call(this, tool);
          if (bridge._disposed || !tool?.name) return origDispose;
          const owner = bridge._locateCallerOwner(callerCtx);
          if (!owner) return origDispose;
          const toolName = String(tool.name).trim();
          const token = Symbol(toolName);
          let map = bridge._liveRegisteredOwners.get(toolName);
          if (!map) {
            map = new Map();
            bridge._liveRegisteredOwners.set(toolName, map);
          }
          map.set(token, owner);
          let cleaned = false;
          return () => {
            if (!cleaned) {
              cleaned = true;
              const cur = bridge._liveRegisteredOwners.get(toolName);
              if (cur) {
                cur.delete(token);
                if (cur.size === 0) bridge._liveRegisteredOwners.delete(toolName);
              }
            }
            return typeof origDispose === 'function' ? origDispose() : undefined;
          };
        },
      });
    }

    if (typeof target.include === 'function') {
      this._origIncludeDesc = Object.getOwnPropertyDescriptor(target, 'include');
      const origInclude = target.include;
      Object.defineProperty(target, 'include', {
        configurable: true,
        writable: true,
        enumerable: this._origIncludeDesc?.enumerable ?? false,
        value: function observedInclude(registry) {
          const callerCtx = this?.ctx;
          const origDispose = origInclude.call(this, registry);
          if (bridge._disposed || !registry || typeof registry.getAll !== 'function') return origDispose;
          const owner = bridge._locateCallerOwner(callerCtx);
          if (!owner) return origDispose;
          const token = Symbol(owner.moduleName);
          bridge._liveIncludedOwners.set(token, { ...owner, registry });
          let cleaned = false;
          return () => {
            if (!cleaned) {
              cleaned = true;
              bridge._liveIncludedOwners.delete(token);
            }
            return typeof origDispose === 'function' ? origDispose() : undefined;
          };
        },
      });
    }
  }

  _restoreOwnershipObserver() {
    if (!this._observerInstalled || !this._rawTools) return;
    const target = this._rawTools;
    try {
      if (this._origRegisterDesc) {
        Object.defineProperty(target, 'register', this._origRegisterDesc);
      }
      if (this._origIncludeDesc) {
        Object.defineProperty(target, 'include', this._origIncludeDesc);
      }
    } catch {}
    this._observerInstalled = false;
    this._rawTools = null;
    this._origRegisterDesc = undefined;
    this._origIncludeDesc = undefined;
    this._liveRegisteredOwners.clear();
    this._liveIncludedOwners.clear();
  }

  _getLiveObservedToolOwnerMap() {
    const out = new Map();
    for (const [toolName, tokenMap] of this._liveRegisteredOwners.entries()) {
      const last = [...tokenMap.values()].at(-1);
      if (last?.moduleName) out.set(toolName, last.moduleName);
    }
    if (!this._readingIncludes && this._liveIncludedOwners.size > 0) {
      this._readingIncludes = true;
      try {
        for (const entry of this._liveIncludedOwners.values()) {
          try {
            const defs = entry.registry.getAll?.() || [];
            for (const def of defs) {
              const name = String(def?.name || '').trim();
              if (name && !out.has(name)) {
                out.set(name, entry.moduleName);
              }
            }
          } catch {}
        }
      } finally {
        this._readingIncludes = false;
      }
    }
    return out;
  }

  _getToolManagerCacheOwnerMap() {
    try {
      const cachePath = path.join(resolveDshHome(), 'plugins-data', 'dsh-tool-manager', 'index-cache.json');
      const stat = fs.statSync(cachePath);
      if (stat.mtimeMs !== this._tmCacheMtimeMs) {
        const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        const nextMap = new Map();
        const entries = parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
        for (const rec of Object.values(entries)) {
          const mod = typeof rec?.moduleName === 'string' ? rec.moduleName.trim() : '';
          if (!mod || !Array.isArray(rec?.toolNames)) continue;
          for (const t of rec.toolNames) {
            const name = String(t || '').trim();
            if (name) nextMap.set(name, mod);
          }
        }
        this._tmToolToModule = nextMap;
        this._tmCacheMtimeMs = stat.mtimeMs;
      }
    } catch {
      // Optional cache absent or unreadable — fall through cleanly
    }
    return this._tmToolToModule;
  }

  _listActiveCustomLoaderEntries() {
    const loader = this._getLoader();
    if (!loader || typeof loader.entries !== 'function') return [];
    const byModule = new Map();
    try {
      for (const entry of loader.entries()) {
        if (!entry || entry.disabled === true) continue;
        const mod = typeof entry?.options?.name === 'string' ? entry.options.name.trim() : '';
        if (!mod || isBuiltinOrExcludedModule(mod)) continue;
        if (!byModule.has(mod)) {
          byModule.set(mod, {
            moduleName: mod,
            baseUrl: typeof entry?.parent?.tree?.ctx?.baseUrl === 'string' ? entry.parent.tree.ctx.baseUrl : '',
          });
        }
      }
    } catch {}
    return [...byModule.values()];
  }

  _resolvePluginMeta(moduleName, loaderEntriesByModule) {
    if (moduleName === 'other') {
      return {
        id: 'other',
        displayName: '其他插件工具',
        localizedTitle: { zh: '其他插件工具', en: 'Other plugin tools' },
      };
    }
    const pkgSvc = this._getPluginPackages();
    const info = loaderEntriesByModule.get(moduleName);
    let localizedTitle = null;
    if (pkgSvc && typeof pkgSvc.metaOf === 'function') {
      try {
        const meta = pkgSvc.metaOf(moduleName, info?.baseUrl || '');
        if (meta?.title) localizedTitle = meta.title;
      } catch {}
    }
    return {
      id: moduleName,
      displayName: pickLocalizedTitle(localizedTitle, moduleName),
      ...(localizedTitle && typeof localizedTitle === 'object' ? { localizedTitle } : {}),
    };
  }

  _resolveOwnerForTool(toolName, liveMap, tmMap, customEntries) {
    if (liveMap.has(toolName)) return liveMap.get(toolName);
    if (tmMap.has(toolName)) return tmMap.get(toolName);

    // Heuristic stem matching against active non-builtin loader entries
    const lowerTool = toolName.toLowerCase();
    const toolPrefix = lowerTool.split('_')[0];
    let bestMod = '';
    let bestScore = 0;
    for (const entry of customEntries) {
      const tokens = extractModuleTokens(entry.moduleName);
      for (const tok of tokens) {
        if (lowerTool === tok || lowerTool.startsWith(`${tok}_`)) {
          const score = tok.length + 10;
          if (score > bestScore) {
            bestScore = score;
            bestMod = entry.moduleName;
          }
        } else if (toolPrefix && toolPrefix.length >= 3 && tok === toolPrefix) {
          const score = tok.length + 5;
          if (score > bestScore) {
            bestScore = score;
            bestMod = entry.moduleName;
          }
        }
      }
    }
    return bestMod || 'other';
  }

  isEnabled() {
    if (this._disposed) return false;
    return this.store?.getPluginToolsConfig?.().enabled === true;
  }

  getSelectedPlugins() {
    return this.store?.getPluginToolsConfig?.().selectedPlugins || [];
  }

  getCapabilities() {
    const toolsSvc = this._getToolsService();
    return {
      pluginTools: Boolean(toolsSvc && typeof toolsSvc.getAll === 'function'),
    };
  }

  /**
   * Discover all currently registered custom DSH plugin tools along with their owning plugin.
   */
  _discoverCustomTools() {
    const toolsSvc = this._getToolsService();
    if (!toolsSvc || typeof toolsSvc.getAll !== 'function') {
      return { entries: [], plugins: [] };
    }
    let all = [];
    try {
      all = toolsSvc.getAll() || [];
    } catch {
      return { entries: [], plugins: [] };
    }

    const liveMap = this._getLiveObservedToolOwnerMap();
    const tmMap = this._getToolManagerCacheOwnerMap();
    const customEntries = this._listActiveCustomLoaderEntries();
    const loaderByModule = new Map(customEntries.map((e) => [e.moduleName, e]));

    const seen = new Set();
    const entries = [];
    const grouped = new Map(); // pluginId -> { meta, toolNames: [] }

    for (const def of all) {
      if (!def || typeof def !== 'object') continue;
      const name = String(def.name || '').trim();
      if (!name || seen.has(name) || isExcludedToolName(name)) continue;
      if (typeof def.execute !== 'function') continue;

      const ownerModule = this._resolveOwnerForTool(name, liveMap, tmMap, customEntries);
      if (isBuiltinOrExcludedModule(ownerModule)) continue;

      seen.add(name);
      entries.push({ def, name, pluginId: ownerModule });

      let bucket = grouped.get(ownerModule);
      if (!bucket) {
        const meta = this._resolvePluginMeta(ownerModule, loaderByModule);
        bucket = { ...meta, toolNames: [] };
        grouped.set(ownerModule, bucket);
      }
      bucket.toolNames.push(name);
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    const plugins = [...grouped.values()]
      .map((p) => ({
        ...p,
        toolNames: [...p.toolNames].sort(),
      }))
      .sort((a, b) => {
        if (a.id === 'other' && b.id !== 'other') return 1;
        if (b.id === 'other' && a.id !== 'other') return -1;
        return a.id.localeCompare(b.id);
      });

    return { entries, plugins };
  }

  listAvailablePlugins() {
    return this._discoverCustomTools().plugins;
  }

  listAvailableToolDefinitions() {
    return this._discoverCustomTools().entries.map((e) => e.def);
  }

  listSelectedToolDefinitions() {
    if (!this.isEnabled()) return [];
    const selectedSet = new Set(this.getSelectedPlugins());
    if (selectedSet.size === 0) return [];
    const { entries } = this._discoverCustomTools();
    return entries.filter((e) => selectedSet.has(e.pluginId)).map((e) => e.def);
  }

  getEnabledMcpTools() {
    return this.listSelectedToolDefinitions().map((def) => ({
      name: String(def.name).trim(),
      description: typeof def.description === 'string' ? def.description : '',
      inputSchema: normalizeInputSchema(def.parameters),
      _pluginTool: true,
    }));
  }

  getAvailableToolNames() {
    return this.listAvailableToolDefinitions().map((d) => String(d.name).trim());
  }

  getBridgedToolNamesSet() {
    if (!this.isEnabled()) return new Set();
    return new Set(this.listSelectedToolDefinitions().map((d) => String(d.name).trim()));
  }

  computeSignature() {
    if (!this.isEnabled()) return '';
    const tools = this.getEnabledMcpTools();
    if (tools.length === 0) return '';
    const raw = JSON.stringify(tools.map((t) => [t.name, t.description, t.inputSchema]));
    return crypto.createHash('sha256').update(raw).digest('hex');
  }

  startWatching() {
    if (this._disposed) return;
    this._installOwnershipObserver();
    if (this._unsubscribe) return;
    this._lastSignature = this.computeSignature();
    if (typeof this.ctx?.on !== 'function') return;

    const handleChange = () => {
      if (this._disposed) return;
      if (this._debounceTimer) clearTimeout(this._debounceTimer);
      this._debounceTimer = setTimeout(() => {
        this._debounceTimer = null;
        if (this._disposed) return;
        const nextSig = this.computeSignature();
        const prevSig = this._lastSignature;
        this._lastSignature = nextSig;
        if (this.isEnabled() && nextSig !== prevSig) {
          this.logger?.info?.('[dsh-agent-bridge] Bridged DSH plugin tools changed; recycling external agent sessions to sync MCP tools.');
          try {
            const ret = this.onToolsChanged?.({ prevSignature: prevSig, nextSignature: nextSig });
            if (ret && typeof ret.catch === 'function') {
              ret.catch((err) => {
                this.logger?.warn?.('[dsh-agent-bridge] Plugin tools sync recycle warning:', err?.message || err);
              });
            }
          } catch (err) {
            this.logger?.warn?.('[dsh-agent-bridge] Plugin tools sync recycle warning:', err?.message || err);
          }
        }
      }, 150);
      this._debounceTimer.unref?.();
    };

    try {
      const dispose = this.ctx.on('tools/change', handleChange);
      this._unsubscribe = typeof dispose === 'function' ? dispose : () => {};
    } catch (err) {
      this.logger?.warn?.('[dsh-agent-bridge] Failed to subscribe to tools/change:', err?.message || err);
    }
  }

  refreshSignature() {
    this._lastSignature = this.computeSignature();
  }

  async executePluginTool(parentSessionId, toolName, rawArgs = {}, { signal } = {}) {
    if (!this.isEnabled()) {
      return { ok: false, error: `Plugin tool bridging is disabled: ${toolName}` };
    }
    const name = String(toolName || '').trim();
    if (!name || isExcludedToolName(name)) {
      return { ok: false, error: `Plugin tool not permitted for bridging: ${name}` };
    }

    const selectedDefs = this.listSelectedToolDefinitions();
    const def = selectedDefs.find((d) => String(d.name).trim() === name);
    if (!def) {
      return { ok: false, error: `Plugin tool is not selected for bridging or disabled in DSH: ${name}` };
    }

    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const toolsSvc = this._getToolsService();
    const effectiveSignal = signal || new AbortController().signal;
    const agent = parentSessionId ? (this.ctx?.agents?.get?.(parentSessionId) || undefined) : undefined;

    if (toolsSvc && typeof toolsSvc.execute === 'function') {
      let scopedAgent = agent;
      if (scopedAgent && typeof toolsSvc.get === 'function') {
        try {
          if (!toolsSvc.get(name, scopedAgent)) {
            // Tool may be hidden for native agent scope (e.g. by dsh-tool-manager) while still
            // registered globally; execute via unscoped host lookup so the bridged call works.
            scopedAgent = undefined;
          }
        } catch {
          scopedAgent = undefined;
        }
      }
      const callId = `mcp_plugin_${crypto.randomBytes(6).toString('hex')}`;
      const batch = await toolsSvc.execute({
        calls: [{ id: callId, name, arguments: args }],
        signal: effectiveSignal,
        ...(scopedAgent ? { agent: scopedAgent } : {}),
      });
      const entry = Array.isArray(batch?.results) ? batch.results[0] : null;
      if (!entry) {
        return { ok: false, error: `No execution result returned for ${name}` };
      }
      return formatToolExecutionOutcome(name, entry.result);
    }

    // Fallback when running against a lightweight ToolsService mock without `execute()`
    const rawResult = await def.execute(args, {
      callId: `mcp_plugin_${crypto.randomBytes(6).toString('hex')}`,
      name,
      arguments: args,
      agent,
      signal: effectiveSignal,
      deferContext: () => {},
      concludeTurn: () => {},
    });
    if (rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult)) {
      return Object.hasOwn(rawResult, 'ok') ? rawResult : { ok: true, ...rawResult };
    }
    return { ok: true, value: rawResult ?? null };
  }

  dispose() {
    this._disposed = true;
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
    try {
      this._unsubscribe?.();
    } catch {}
    this._unsubscribe = null;
    this._restoreOwnershipObserver();
  }
}

export { isExcludedToolName, normalizeInputSchema };
